import { WdfDataType, WdfDataUnits, type WdfFile } from './types';
import { getSpectrum, type SpectralTargetUnit } from './parser';
import { computeXPositionDensityProfile, lookupXDensityAt } from './xDensity';
import type {
  GratingCalibrationTrack,
  GratingRecord,
  RegistryAnalysisSummary,
} from '../../registry/types';

const HC_EV_CM = 1.239841984e-4; // h*c in eV·cm
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/** Common Renishaw CCD / InGaAs detector pixel widths in mm */
const STANDARD_PIXEL_PITCHES_MM = [0.026, 0.025, 0.024, 0.020, 0.016, 0.015, 0.0135];

export interface GratingCalErrorRow {
  lineCm1: number;
  pixel: number;
  step: number;
  errorCm1: number;
}

export interface GratingCalInfo {
  sourceName: string;
  operator: string | null;
  dateTime: string | null;
  instrumentSerial: string | null;
  cameraSerial: string | null;
  softwareVersion: string | null;
  laserName: string | null;
  gratingName: string | null;
  grooveDensity: number;
  spectralOrder: number;
  slitWidth: number | null;
  wavenumberStart: number | null;
  wavenumberEnd: number | null;
  wavenumberStep: number | null;
  linesFile: string | null;
  zeroOffsetDeg: number;
  motorStepSizeStepsPerDeg: number;
  includedAngleDeg: number;
  focalLengthMm: number;
  focalLengthCorrection: number;
  lensCorrection: [number, number, number, number, number, number];
  rmsDeviation: number | null;
  /** Weighted RMS (cm^-1) when fitted with X/Y balancing weights */
  weightedRmsDeviation?: number | null;
  /** Active X/Y weighting axes when fitted with the Weighted model */
  weightingAxes?: CalibrationWeightingAxes | null;
  /** Equal-weight-per-calibration-band RMS (cm^-1) across all bands present in errorRows */
  equalBandRmsDeviation?: number | null;
  /** Human-readable description of the active calibration parameter source / track */
  sourceDetail?: string | null;
  errorRows: GratingCalErrorRow[];
  uniqueSteps: number[];
  /** Detector optical centre pixel inferred from error rows (e.g. 517 for Centrus 1040px CCD) */
  inferredCentrePixel: number;
  /** Detector pixel pitch in mm inferred from error rows (e.g. 0.026 mm for Centrus CCD) */
  inferredPixelWidthMm: number;
  /** RMS discrepancy (cm^-1) between forward model and recorded Error column across errorRows */
  fitVerificationRmsDiff: number | null;
  /** Peak-to-line matching parameters & diagnostics used to align .lns lines with WDF peaks */
  peakLineMatch?: PeakLineMatchSummary | null;
}

export interface CalibrationWeightingAxes {
  /** Balance by spectral X-range line density so dense clusters at one end don't skew the fit. */
  weightX: boolean;
  /** Balance by peak detection count (1 / N_band) so peaks found in more scans don't skew the fit. */
  weightY: boolean;
}

export const DEFAULT_CALIBRATION_WEIGHTING_AXES: CalibrationWeightingAxes = {
  weightX: true,
  weightY: true,
};

/**
 * Format active calibration weighting axes for UI badges and descriptions.
 */
export function formatCalibrationWeightingAxesLabel(axes: CalibrationWeightingAxes): string {
  if (axes.weightX && axes.weightY) return 'X + Y';
  if (axes.weightY) return 'Y';
  if (axes.weightX) return 'X';
  return 'None';
}

/**
 * Compute normalized per-point least-squares weights for calibration fitting:
 *
 * - `weightY`: divides by the number of scans in which each calibration peak (`lineCm1`) was
 *   detected (`1 / N_band`), preventing heavily-detected peaks from dominating the fit.
 * - `weightX`: divides by the local rolling-window unique-line density across the spectral X range
 *   (`1 / relativeXDensity`), preventing dense clusters of lines at one end of the range from
 *   skewing the calibration toward that end.
 *
 * Either or both axes may be enabled; weights are normalized so their mean is 1.0.
 */
export function computeCalibrationPointWeights(
  rows: ReadonlyArray<{ lineCm1: number }>,
  axes: CalibrationWeightingAxes,
): number[] {
  const n = rows.length;
  if (n === 0) return [];
  if (!axes.weightX && !axes.weightY) {
    return new Array<number>(n).fill(1);
  }

  let bandCounts: Map<string, number> | null = null;
  if (axes.weightY) {
    bandCounts = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      const k = rows[i].lineCm1.toFixed(2);
      bandCounts.set(k, (bandCounts.get(k) ?? 0) + 1);
    }
  }

  let xProfile: ReturnType<typeof computeXPositionDensityProfile> | null = null;
  if (axes.weightX) {
    let minBand = Infinity;
    let maxBand = -Infinity;
    const bandWns = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const wn = rows[i].lineCm1;
      bandWns[i] = wn;
      if (wn < minBand) minBand = wn;
      if (wn > maxBand) maxBand = wn;
    }
    if (Number.isFinite(minBand) && Number.isFinite(maxBand) && maxBand > minBand) {
      xProfile = computeXPositionDensityProfile(bandWns, minBand, maxBand);
    }
  }

  const rawWeights = new Array<number>(n);
  let sumW = 0;
  for (let i = 0; i < n; i++) {
    const wn = rows[i].lineCm1;
    let w = 1;
    if (axes.weightY && bandCounts) {
      const count = bandCounts.get(wn.toFixed(2)) ?? 1;
      w /= Math.max(1, count);
    }
    if (axes.weightX && xProfile?.enabled) {
      const sample = lookupXDensityAt(xProfile, wn);
      const relDensity =
        sample && Number.isFinite(sample.relativeDensity) && sample.relativeDensity > 0
          ? Math.max(0.15, sample.relativeDensity)
          : 1;
      w /= relDensity;
    }
    rawWeights[i] = w;
    sumW += w;
  }

  const meanW = sumW / n;
  return meanW > 0 ? rawWeights.map((w) => w / meanW) : new Array<number>(n).fill(1);
}

export interface SpectrumGratingPosition {
  centerWavenumberCm1: number | null;
  motorStep: number | null;
  stepSource: 'calInfoStep' | 'solvedFromCenterWn' | 'unavailable';
  isCalibratable: boolean;
}

export interface GratingCalCandidate {
  id: string;
  fileName: string;
  folderName: string | null;
  calInfo: GratingCalInfo;
  /** True when synthesized from a GratingCalData WDF (and optional .lns) rather than uploaded from disk */
  isBuilt?: boolean;
  /** WDF sample ID this built CalInfo was synthesized from */
  sourceWdfId?: string;
}

/**
 * Decode raw bytes of a text file (UTF-8, UTF-8 BOM, UTF-16LE BOM, UTF-16BE BOM)
 * into a JS string with any leading BOM stripped.
 */
export function decodeCalInfoTextBytes(bytes: Uint8Array): string {
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2)).replace(/^\uFEFF/, '');
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    // Swap bytes to decode UTF-16BE portably across all JS runtimes
    const len = bytes.byteLength - 2;
    const swapped = new Uint8Array(len);
    for (let i = 0; i + 1 < len; i += 2) {
      swapped[i] = bytes[2 + i + 1];
      swapped[i + 1] = bytes[2 + i];
    }
    return new TextDecoder('utf-16le').decode(swapped).replace(/^\uFEFF/, '');
  }
  const slice =
    bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? bytes.subarray(3)
      : bytes;
  return new TextDecoder('utf-8').decode(slice).replace(/^\uFEFF/, '');
}

const CAL_INFO_FIRST_LINE_RE = /^\/\/\s*calibration\s+associated\s+information\b/i;
const CAL_INFO_PARAMS_LINE_RE = /^\/\/\s*resulting\s+calibration\s+parameters\b/i;

function getFirstNonEmptyLine(text: string): string {
  const cleaned = text.replace(/^\uFEFF/, '');
  const lines = cleaned.split(/\r?\n/);
  for (let i = 0; i < Math.min(lines.length, 10); i++) {
    const trimmed = lines[i].trim();
    if (trimmed.length > 0) return trimmed;
  }
  return '';
}

/**
 * Detect whether decoded text is a Renishaw WiRE grating calibration info (`.txt`) file
 * purely from its content, regardless of filename.
 */
export function isGratingCalInfoText(text: string, fileName?: string): boolean {
  if (fileName && !/\.txt$/i.test(fileName)) return false;
  const head = text.slice(0, 4096);
  const firstLine = getFirstNonEmptyLine(head);
  if (CAL_INFO_FIRST_LINE_RE.test(firstLine)) {
    return true;
  }
  if (/\/\/\s*Resulting\s+calibration\s+parameters/i.test(head)) return true;
  if (
    /\/\/\s*Calibration\s+associated\s+information/i.test(head) &&
    (/\/\/\s*Zero\s+offset/i.test(head) ||
      /\/\/\s*Grating\s+groove\s+density/i.test(head) ||
      /\/\/\s*Error\s+data/i.test(head))
  ) {
    return true;
  }
  return false;
}

/**
 * Fast header signature check on raw bytes so single-file and folder imports recognize
 * any Renishaw grating calibration `.txt` file strictly from its content (even when renamed),
 * without decoding large unrelated binary files.
 */
export function hasGratingCalInfoSignature(bytes: Uint8Array, fileName?: string): boolean {
  if (fileName && !/\.txt$/i.test(fileName)) return false;
  if (bytes.byteLength < 28) return false;

  const inspectLen = Math.min(bytes.byteLength, 512);
  const headSlice = bytes.subarray(0, inspectLen);
  const isUtf16Le = headSlice.byteLength >= 2 && headSlice[0] === 0xff && headSlice[1] === 0xfe;
  const isUtf16Be = headSlice.byteLength >= 2 && headSlice[0] === 0xfe && headSlice[1] === 0xff;

  let headText = '';
  if (isUtf16Le || isUtf16Be) {
    // Ensure even byte length when slicing UTF-16 preview
    const evenLen = headSlice.byteLength - (headSlice.byteLength % 2);
    headText = decodeCalInfoTextBytes(headSlice.subarray(0, evenLen));
  } else {
    const start =
      headSlice.byteLength >= 3 &&
      headSlice[0] === 0xef &&
      headSlice[1] === 0xbb &&
      headSlice[2] === 0xbf
        ? 3
        : 0;
    let ascii = '';
    for (let i = start; i < headSlice.byteLength; i++) {
      const b = headSlice[i];
      if (b === 0) return false;
      ascii += String.fromCharCode(b);
    }
    headText = ascii;
  }

  const firstLine = getFirstNonEmptyLine(headText);
  return (
    CAL_INFO_FIRST_LINE_RE.test(firstLine) ||
    CAL_INFO_PARAMS_LINE_RE.test(firstLine) ||
    /\/\/\s*Calibration\s+associated\s+information/i.test(headText) ||
    /\/\/\s*Resulting\s+calibration\s+parameters/i.test(headText)
  );
}

/**
 * Evaluate the 5th-order Renishaw lens distortion polynomial on `(pixel - centrePixel)`.
 */
function evalLensPoly(
  dp: number,
  c: readonly [number, number, number, number, number, number],
): number {
  return c[0] + dp * (c[1] + dp * (c[2] + dp * (c[3] + dp * (c[4] + dp * c[5]))));
}

/**
 * Core Renishaw Czerny-Turner spectrometer dispersion equation.
 *
 * Verified to <= 0.003 cm^-1 against WiRE `WARA` / `XCAL` and `*_CalInfo.txt` error tables:
 *   theta   = step * (pi / (180 * stepsPerDeg)) - zeroOffsetRad
 *   p_corr  = sum_{k=0..5} c_k * (pixel - centrePixel)^k
 *   F_eff   = focalLengthMm + focalLengthCorrection * step
 *   beta    = atan((-pixelWidthMm * p_corr) / F_eff)
 *   wn_abs  = (10 * grooveDensity * spectralOrder) / (sin(theta + phi/2) + sin(theta - phi/2 + beta))
 */
export function computeAbsWavenumberAtPixel(
  pixel: number,
  motorStep: number,
  cal: Pick<
    GratingCalInfo,
    | 'grooveDensity'
    | 'spectralOrder'
    | 'zeroOffsetDeg'
    | 'motorStepSizeStepsPerDeg'
    | 'includedAngleDeg'
    | 'focalLengthMm'
    | 'focalLengthCorrection'
    | 'lensCorrection'
    | 'inferredCentrePixel'
    | 'inferredPixelWidthMm'
  >,
  overrides?: { centrePixel?: number; pixelWidthMm?: number },
): number {
  const zeroRad = cal.zeroOffsetDeg * DEG_TO_RAD;
  const stepRad = DEG_TO_RAD / cal.motorStepSizeStepsPerDeg;
  const phiRad = cal.includedAngleDeg * DEG_TO_RAD;
  const theta = motorStep * stepRad - zeroRad;

  const centre = overrides?.centrePixel ?? cal.inferredCentrePixel;
  const pitch = overrides?.pixelWidthMm ?? cal.inferredPixelWidthMm;
  const dp = pixel - centre;
  const pCorr = evalLensPoly(dp, cal.lensCorrection);
  const fEff = cal.focalLengthMm + cal.focalLengthCorrection * motorStep;

  if (!Number.isFinite(fEff) || Math.abs(fEff) < 1e-6) return NaN;
  const beta = Math.atan((-pitch * pCorr) / fEff);
  const sinSum = Math.sin(theta + phiRad / 2) + Math.sin(theta - phiRad / 2 + beta);
  if (!Number.isFinite(sinSum) || Math.abs(sinSum) < 1e-12) return NaN;

  return (10 * cal.grooveDensity * cal.spectralOrder) / sinSum;
}

/**
 * Invert the Renishaw grating equation to find the grating motor step that places
 * `centerWavenumberCm1` at the optical centre pixel (`centrePixel`).
 */
export function solveMotorStepForCenterWavenumber(
  centerWavenumberCm1: number,
  cal: Pick<
    GratingCalInfo,
    | 'grooveDensity'
    | 'spectralOrder'
    | 'zeroOffsetDeg'
    | 'motorStepSizeStepsPerDeg'
    | 'includedAngleDeg'
    | 'focalLengthMm'
    | 'focalLengthCorrection'
    | 'lensCorrection'
    | 'inferredCentrePixel'
    | 'inferredPixelWidthMm'
  >,
  overrides?: { centrePixel?: number; pixelWidthMm?: number },
): number {
  if (!Number.isFinite(centerWavenumberCm1) || centerWavenumberCm1 <= 0) return NaN;

  const zeroRad = cal.zeroOffsetDeg * DEG_TO_RAD;
  const stepRad = DEG_TO_RAD / cal.motorStepSizeStepsPerDeg;
  const phiRad = cal.includedAngleDeg * DEG_TO_RAD;
  const centre = overrides?.centrePixel ?? cal.inferredCentrePixel;

  const sinTheta0 =
    (10 * cal.grooveDensity * cal.spectralOrder) /
    (centerWavenumberCm1 * 2 * Math.cos(phiRad / 2));
  const clamped = Math.max(-0.999999, Math.min(0.999999, sinTheta0));
  let step = (Math.asin(clamped) + zeroRad) / stepRad;

  for (let iter = 0; iter < 10; iter++) {
    const wn = computeAbsWavenumberAtPixel(centre, step, cal, overrides);
    if (!Number.isFinite(wn)) break;
    const err = wn - centerWavenumberCm1;
    if (Math.abs(err) < 1e-9) break;
    const wnPlus = computeAbsWavenumberAtPixel(centre, step + 1, cal, overrides);
    const deriv = wnPlus - wn;
    if (!Number.isFinite(deriv) || Math.abs(deriv) < 1e-12) break;
    step -= err / deriv;
  }

  return step;
}

/**
 * Infer exact `(centrePixel, pixelWidthMm)` from the `Error data` table inside `CalInfo.txt`,
 * because Renishaw `CalInfo.txt` records the fitted optical constants and 486 measured calibration
 * rows without explicitly printing detector pixel pitch or centre pixel.
 */
function inferDetectorGeometryFromRows(
  baseCal: Omit<GratingCalInfo, 'inferredCentrePixel' | 'inferredPixelWidthMm' | 'fitVerificationRmsDiff'>,
): { centrePixel: number; pixelWidthMm: number; rmsDiff: number | null } {
  const rows = baseCal.errorRows;
  if (rows.length < 4) {
    return { centrePixel: 517, pixelWidthMm: 0.026, rmsDiff: null };
  }

  const zeroRad = baseCal.zeroOffsetDeg * DEG_TO_RAD;
  const stepRad = DEG_TO_RAD / baseCal.motorStepSizeStepsPerDeg;
  const phiRad = baseCal.includedAngleDeg * DEG_TO_RAD;
  const [c0, c1] = baseCal.lensCorrection;

  // Estimate pixel range to establish reasonable search bounds for centrePixel
  let maxPix = 0;
  for (const r of rows) {
    if (r.pixel > maxPix) maxPix = r.pixel;
  }
  const fallbackCentre = maxPix > 600 ? 517 : maxPix > 300 ? 256 : Math.round(maxPix / 2);

  // Precompute exact target beta for each row from (lineCm1 + errorCm1)
  const samples: Array<{ row: GratingCalErrorRow; tanBeta: number; fEff: number }> = [];
  for (const row of rows) {
    const wnTarget = row.lineCm1 + row.errorCm1;
    if (wnTarget <= 0) continue;
    const th = row.step * stepRad - zeroRad;
    const sinBetaDiff =
      (10 * baseCal.grooveDensity * baseCal.spectralOrder) / wnTarget - Math.sin(th + phiRad / 2);
    if (Math.abs(sinBetaDiff) >= 0.999999) continue;
    const beta = Math.asin(sinBetaDiff) - (th - phiRad / 2);
    const fEff = baseCal.focalLengthMm + baseCal.focalLengthCorrection * row.step;
    if (!Number.isFinite(beta) || !Number.isFinite(fEff) || Math.abs(fEff) < 1e-3) continue;
    samples.push({ row, tanBeta: Math.tan(beta), fEff });
  }

  if (samples.length < 4) {
    return { centrePixel: fallbackCentre, pixelWidthMm: 0.026, rmsDiff: null };
  }

  const evalRms = (centre: number, pitch: number): number => {
    let sse = 0;
    const tmp = { ...baseCal, inferredCentrePixel: centre, inferredPixelWidthMm: pitch };
    for (const r of rows) {
      const wn = computeAbsWavenumberAtPixel(r.pixel, r.step, tmp);
      if (!Number.isFinite(wn)) return Infinity;
      const diff = wn - r.lineCm1 - r.errorCm1;
      sse += diff * diff;
    }
    return Math.sqrt(sse / rows.length);
  };

  // Estimate centre pixel directly from near-zero-beta rows for each candidate pitch, then refine
  let bestRms = Infinity;
  let bestCentre = fallbackCentre;
  let bestPitch = 0.026;

  // Also add an unconstrained pitch estimate derived from linear regression of (-fEff * tanBeta) vs pixel
  const candidatePitches = [...STANDARD_PIXEL_PITCHES_MM];
  {
    let sumP = 0;
    let sumY = 0;
    for (const s of samples) {
      sumP += s.row.pixel;
      sumY += -s.fEff * s.tanBeta;
    }
    const meanP = sumP / samples.length;
    const meanY = sumY / samples.length;
    let cov = 0;
    let varP = 0;
    for (const s of samples) {
      const dp = s.row.pixel - meanP;
      const dy = -s.fEff * s.tanBeta - meanY;
      cov += dp * dy;
      varP += dp * dp;
    }
    if (varP > 1e-6 && Math.abs(c1) > 0.1) {
      const estPitch = Math.abs(cov / (varP * c1));
      if (estPitch > 0.005 && estPitch < 0.1) {
        candidatePitches.push(estPitch);
      }
    }
  }

  for (const pitch of candidatePitches) {
    // Estimate centrePixel from rows closest to beta = 0
    const nearZero = [...samples]
      .sort((a, b) => Math.abs(a.tanBeta) - Math.abs(b.tanBeta))
      .slice(0, Math.min(20, samples.length));

    let centreSum = 0;
    for (const s of nearZero) {
      const pCorrEst = (-s.fEff * s.tanBeta) / pitch;
      const dpEst = Math.abs(c1) > 0.1 ? (pCorrEst - c0) / c1 : pCorrEst - c0;
      centreSum += s.row.pixel - dpEst;
    }
    const estCentre = centreSum / nearZero.length;

    // Fine coordinate search around estCentre (±3 px in 0.25 px steps, then ±0.25 in 0.05 px steps)
    let localBestC = estCentre;
    let localBestRms = evalRms(estCentre, pitch);

    const roundedHalf = Math.round(estCentre * 2) / 2;
    const roundedInt = Math.round(estCentre);
    const probes = [roundedInt, roundedHalf];
    for (let delta = -3; delta <= 3; delta += 0.25) {
      probes.push(roundedHalf + delta);
    }
    for (const cTry of probes) {
      const rms = evalRms(cTry, pitch);
      if (rms < localBestRms) {
        localBestRms = rms;
        localBestC = cTry;
      }
    }

    // Fine refine ±0.25 px
    const refineBase = localBestC;
    for (let delta = -0.25; delta <= 0.251; delta += 0.05) {
      const cTry = refineBase + delta;
      const rms = evalRms(cTry, pitch);
      if (rms < localBestRms) {
        localBestRms = rms;
        localBestC = cTry;
      }
    }

    // Prefer clean integer/half-integer centre pixel if within 0.005 cm^-1 of optimum
    const nearestInt = Math.round(localBestC);
    if (Math.abs(localBestC - nearestInt) <= 0.15) {
      const intRms = evalRms(nearestInt, pitch);
      if (intRms <= localBestRms + 0.005) {
        localBestC = nearestInt;
        localBestRms = intRms;
      }
    }

    // Prefer standard nominal pixel pitch when within 0.01 cm^-1 of free estimate
    const isStandard = STANDARD_PIXEL_PITCHES_MM.includes(pitch);
    const threshold = isStandard ? bestRms + 0.01 : bestRms - 0.01;
    if (localBestRms < threshold) {
      bestRms = localBestRms;
      bestCentre = Math.round(localBestC * 100) / 100;
      bestPitch = pitch;
    }
  }

  return {
    centrePixel: bestCentre,
    pixelWidthMm: bestPitch,
    rmsDiff: Number.isFinite(bestRms) ? bestRms : null,
  };
}

/**
 * Parse a Renishaw WiRE `*_CalInfo.txt` file into structured optical calibration parameters
 * and measured calibration error rows.
 */
export function parseGratingCalInfo(text: string, sourceName = 'CalInfo.txt'): GratingCalInfo {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);

  let operator: string | null = null;
  let dateTime: string | null = null;
  let instrumentSerial: string | null = null;
  let cameraSerial: string | null = null;
  let softwareVersion: string | null = null;
  let laserName: string | null = null;
  let gratingName: string | null = null;
  let grooveDensity: number | null = null;
  let spectralOrder = 1;
  let slitWidth: number | null = null;
  let wavenumberStart: number | null = null;
  let wavenumberEnd: number | null = null;
  let wavenumberStep: number | null = null;
  let linesFile: string | null = null;

  let zeroOffsetDeg: number | null = null;
  let motorStepSizeStepsPerDeg: number | null = null;
  let includedAngleDeg: number | null = null;
  let focalLengthMm: number | null = null;
  let focalLengthCorrection = 0;
  const lensCorrection: [number, number, number, number, number, number] = [0, 1, 0, 0, 0, 0];
  let rmsDeviation: number | null = null;

  const errorRows: GratingCalErrorRow[] = [];

  let section: 'none' | 'info' | 'params' | 'errors' = 'none';
  let seenInfoLine = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (/^\/\/\s*Calibration associated information/i.test(trimmed)) {
      section = 'info';
      continue;
    }
    if (/^\/\/\s*Resulting calibration parameters/i.test(trimmed)) {
      section = 'params';
      continue;
    }
    if (/^\/\/\s*Error data/i.test(trimmed)) {
      section = 'errors';
      continue;
    }
    if (/^\/\/\s*Line\s+Pixel\s+Step\s+Error/i.test(trimmed)) {
      section = 'errors';
      continue;
    }
    if (trimmed.startsWith('//')) {
      continue;
    }

    if (section === 'errors') {
      const parts = trimmed.split(/\s+/).map(Number);
      if (parts.length >= 4 && parts.every((v) => Number.isFinite(v))) {
        errorRows.push({
          lineCm1: parts[0],
          pixel: parts[1],
          step: parts[2],
          errorCm1: parts[3],
        });
      }
      continue;
    }

    // Split "value // comment" (be careful not to split Windows paths containing no "//")
    const commentIdx = rawLine.indexOf('//');
    const valuePart = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).trim();
    const commentPart = (commentIdx >= 0 ? rawLine.slice(commentIdx + 2) : '').trim();

    if (section === 'info') {
      if (!commentPart && !seenInfoLine && valuePart) {
        operator = valuePart;
        seenInfoLine = true;
        continue;
      }
      seenInfoLine = true;
      const lower = commentPart.toLowerCase();
      if (lower.includes('operator')) operator = valuePart || null;
      else if (lower.includes('local date') || lower.includes('date and time')) dateTime = valuePart || null;
      else if (lower.includes('instrument serial')) instrumentSerial = valuePart || null;
      else if (lower.includes('camera serial') || lower.includes('detector serial')) cameraSerial = valuePart || null;
      else if (lower.includes('software version')) softwareVersion = valuePart || null;
      else if (lower.includes('laser name')) laserName = valuePart || null;
      else if (lower.includes('grating name')) gratingName = valuePart || null;
      else if (lower.includes('groove density')) {
        const n = Number(valuePart);
        if (Number.isFinite(n) && n > 0) grooveDensity = n;
      } else if (lower.includes('spectral order')) {
        const n = Number(valuePart);
        if (Number.isFinite(n) && n > 0) spectralOrder = n;
      } else if (lower.includes('slit width')) {
        const n = Number(valuePart);
        if (Number.isFinite(n)) slitWidth = n;
      } else if (lower.includes('wavenumber start')) {
        const n = Number(valuePart);
        if (Number.isFinite(n)) wavenumberStart = n;
      } else if (lower.includes('wavenumber end')) {
        const n = Number(valuePart);
        if (Number.isFinite(n)) wavenumberEnd = n;
      } else if (lower.includes('wavenumber step')) {
        const n = Number(valuePart);
        if (Number.isFinite(n)) wavenumberStep = n;
      } else if (lower.includes('lines file')) {
        linesFile = valuePart || null;
      }
    } else if (section === 'params') {
      const num = Number(valuePart);
      if (!Number.isFinite(num)) continue;
      const lower = commentPart.toLowerCase();
      if (lower.includes('zero offset')) zeroOffsetDeg = num;
      else if (lower.includes('motor step size') || lower.includes('step size')) motorStepSizeStepsPerDeg = num;
      else if (lower.includes('included angle')) includedAngleDeg = num;
      else if (lower.includes('focal length correction')) focalLengthCorrection = num;
      else if (lower.includes('focal length')) focalLengthMm = num;
      else if (lower.includes('0th order')) lensCorrection[0] = num;
      else if (lower.includes('1st order')) lensCorrection[1] = num;
      else if (lower.includes('2nd order')) lensCorrection[2] = num;
      else if (lower.includes('3rd order')) lensCorrection[3] = num;
      else if (lower.includes('4th order')) lensCorrection[4] = num;
      else if (lower.includes('5th order')) lensCorrection[5] = num;
      else if (lower.includes('rms deviation')) rmsDeviation = num;
    }
  }

  // Fallback: extract groove density from Grating name (e.g. "2400 l/mm (vis)") if missing
  if (grooveDensity === null && gratingName) {
    const m = gratingName.match(/(\d{3,4})\s*l\/mm/i);
    if (m) grooveDensity = Number(m[1]);
  }

  if (
    grooveDensity === null ||
    zeroOffsetDeg === null ||
    motorStepSizeStepsPerDeg === null ||
    includedAngleDeg === null ||
    focalLengthMm === null
  ) {
    throw new Error(
      `Incomplete Renishaw CalInfo file "${sourceName}": missing required grating calibration parameters.`,
    );
  }

  const uniqueSteps = Array.from(new Set(errorRows.map((r) => r.step))).sort((a, b) => a - b);

  const partial = {
    sourceName,
    operator,
    dateTime,
    instrumentSerial,
    cameraSerial,
    softwareVersion,
    laserName,
    gratingName,
    grooveDensity,
    spectralOrder,
    slitWidth,
    wavenumberStart,
    wavenumberEnd,
    wavenumberStep,
    linesFile,
    zeroOffsetDeg,
    motorStepSizeStepsPerDeg,
    includedAngleDeg,
    focalLengthMm,
    focalLengthCorrection,
    lensCorrection,
    rmsDeviation,
    errorRows,
    uniqueSteps,
  };

  const geom = inferDetectorGeometryFromRows(partial);

  return {
    ...partial,
    inferredCentrePixel: geom.centrePixel,
    inferredPixelWidthMm: geom.pixelWidthMm,
    fitVerificationRmsDiff: geom.rmsDiff,
  };
}

/**
 * Returns true if the WDF file's X-axis is uncalibrated (Arbitrary / CCD Pixel coordinates)
 * and therefore eligible for pixel-to-wavenumber conversion using a `CalInfo.txt` file.
 */
export function isPixelAxisWdf(wdf: WdfFile): boolean {
  if (!wdf.xAxis) return false;
  return (
    wdf.xAxis.units === WdfDataUnits.Arbitrary ||
    wdf.xAxis.units === WdfDataUnits.Pixels ||
    wdf.xAxis.dataType === WdfDataType.Arbitrary
  );
}

/**
 * Resolve the active spectrum's centre wavenumber and grating motor step so we can
 * convert its CCD pixel axis into calibrated `Abs. cm^-1`.
 */
function findNearestCalInfoStep(
  uniqueSteps: readonly number[],
  motorStep: number,
): { step: number; dist: number; matched: boolean } | null {
  if (uniqueSteps.length === 0 || !Number.isFinite(motorStep)) return null;
  let nearestIdx = 0;
  let nearestDist = Math.abs(uniqueSteps[0] - motorStep);
  for (let i = 1; i < uniqueSteps.length; i++) {
    const d = Math.abs(uniqueSteps[i] - motorStep);
    if (d < nearestDist) {
      nearestDist = d;
      nearestIdx = i;
    }
  }
  const nearestStep = uniqueSteps[nearestIdx];
  let localGap = 100;
  if (uniqueSteps.length >= 2) {
    const leftGap =
      nearestIdx > 0 ? Math.abs(nearestStep - uniqueSteps[nearestIdx - 1]) : Infinity;
    const rightGap =
      nearestIdx + 1 < uniqueSteps.length
        ? Math.abs(uniqueSteps[nearestIdx + 1] - nearestStep)
        : Infinity;
    const minNeighborGap = Math.min(leftGap, rightGap);
    if (Number.isFinite(minNeighborGap) && minNeighborGap > 0) {
      localGap = minNeighborGap;
    }
  }
  // Allow moderate step drift when evaluating alternate .reg / tuned parameters without crossing into adjacent sweep frames
  const tolerance = Math.max(2.5, Math.min(35, localGap * 0.35));
  return {
    step: nearestStep,
    dist: nearestDist,
    matched: nearestDist <= tolerance,
  };
}

const cachedWdfScanHardwareSteps = new WeakMap<WdfFile, Map<number, number>>();

/**
 * Extract the exact hardware grating motor step recorded in the WDF `XCAL` block for each
 * calibration sweep spectrum index, when present.
 */
function resolveWdfScanHardwareSteps(wdf: WdfFile): Map<number, number> {
  const existing = cachedWdfScanHardwareSteps.get(wdf);
  if (existing) return existing;

  const map = new Map<number, number>();
  const triples = readEmbeddedXcalTriples(wdf);
  if (!triples || triples.length === 0) {
    cachedWdfScanHardwareSteps.set(wdf, map);
    return map;
  }

  const centerOrigin = wdf.origins.find(
    (o) =>
      /^CenterWaveNo/i.test(o.label) ||
      (o.dataType === WdfDataType.Spectral && o.units === WdfDataUnits.Wavenumber),
  );
  if (!centerOrigin) {
    cachedWdfScanHardwareSteps.set(wdf, map);
    return map;
  }

  const collectOrigin = wdf.origins.find((o) => /^CollectType/i.test(o.label));
  const hasType1 = Boolean(
    collectOrigin && collectOrigin.values.some((v) => Number(v) === 1),
  );

  const sweepScans: Array<{ index: number; centerWn: number }> = [];
  const totalSpectra = Math.min(wdf.header.spectraCollected, centerOrigin.values.length);
  for (let s = 0; s < totalSpectra; s++) {
    const cwn = Number(centerOrigin.values[s]);
    if (!Number.isFinite(cwn) || cwn <= 0) continue;
    if (hasType1 && collectOrigin && Number(collectOrigin.values[s]) === 0) continue;
    sweepScans.push({ index: s, centerWn: cwn });
  }

  // Unique XCAL steps preserving recorded sweep order
  const orderedSteps: number[] = [];
  const seenSteps = new Set<number>();
  for (const t of triples) {
    const st = Math.round(t.step);
    if (!seenSteps.has(st)) {
      seenSteps.add(st);
      orderedSteps.push(st);
    }
  }

  if (sweepScans.length > 0 && orderedSteps.length === sweepScans.length) {
    const wnAsc = sweepScans[sweepScans.length - 1].centerWn >= sweepScans[0].centerWn;
    const stepAsc = orderedSteps[orderedSteps.length - 1] >= orderedSteps[0];
    const alignedSteps = wnAsc === stepAsc ? orderedSteps : [...orderedSteps].reverse();
    for (let i = 0; i < sweepScans.length; i++) {
      map.set(sweepScans[i].index, alignedSteps[i]);
    }
  }

  cachedWdfScanHardwareSteps.set(wdf, map);
  return map;
}

export function resolveSpectrumGratingPosition(
  wdf: WdfFile,
  spectrumIndex: number,
  cal: GratingCalInfo,
): SpectrumGratingPosition {
  const centerOrigin = wdf.origins.find(
    (o) =>
      /^CenterWaveNo/i.test(o.label) ||
      (o.dataType === WdfDataType.Spectral && o.units === WdfDataUnits.Wavenumber),
  );

  let centerWn: number | null = null;
  if (centerOrigin && spectrumIndex >= 0 && spectrumIndex < centerOrigin.values.length) {
    const raw = centerOrigin.values[spectrumIndex];
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      centerWn = raw;
    } else if (typeof raw === 'number' && raw === 0) {
      // Explicit 0 cm^-1 sentinel (e.g. empty dark/end frame in GratingCalData)
      return {
        centerWavenumberCm1: null,
        motorStep: null,
        stepSource: 'unavailable',
        isCalibratable: false,
      };
    }
  }

  // Fallback for single-spectrum pixel WDFs without an ORGN CenterWaveNo. list
  if (centerWn === null && wdf.summary.centreWavenumber && wdf.summary.centreWavenumber > 0) {
    centerWn = wdf.summary.centreWavenumber;
  }

  if (centerWn === null) {
    return {
      centerWavenumberCm1: null,
      motorStep: null,
      stepSource: 'unavailable',
      isCalibratable: false,
    };
  }

  // Prefer the exact recorded hardware motor step from the WDF XCAL block when present
  const hwSteps = resolveWdfScanHardwareSteps(wdf);
  const recordedHwStep = hwSteps.get(spectrumIndex);
  if (recordedHwStep !== undefined && Number.isFinite(recordedHwStep)) {
    const matchedCalStep = findNearestCalInfoStep(cal.uniqueSteps, recordedHwStep);
    return {
      centerWavenumberCm1: centerWn,
      motorStep: matchedCalStep && matchedCalStep.dist <= 2.5 ? matchedCalStep.step : recordedHwStep,
      stepSource: 'calInfoStep',
      isCalibratable: true,
    };
  }

  const solvedStep = solveMotorStepForCenterWavenumber(centerWn, cal);
  if (!Number.isFinite(solvedStep)) {
    return {
      centerWavenumberCm1: centerWn,
      motorStep: null,
      stepSource: 'unavailable',
      isCalibratable: false,
    };
  }

  // When this spectrum matches one of the recorded calibration sweep steps,
  // use the exact integer motor step recorded in CalInfo.txt so peaks match the error table directly.
  const matchedCalStep = findNearestCalInfoStep(cal.uniqueSteps, solvedStep);
  if (matchedCalStep?.matched) {
    return {
      centerWavenumberCm1: centerWn,
      motorStep: matchedCalStep.step,
      stepSource: 'calInfoStep',
      isCalibratable: true,
    };
  }

  return {
    centerWavenumberCm1: centerWn,
    motorStep: solvedStep,
    stepSource: 'solvedFromCenterWn',
    isCalibratable: true,
  };
}

/**
 * Convert a CCD pixel array into calibrated `Abs. cm^-1` (or derived spectral units: nm, eV, Raman shift)
 * using the Renishaw Czerny-Turner model from `CalInfo.txt`.
 */
export function convertPixelsWithGratingCal(
  pixels: ArrayLike<number>,
  motorStep: number,
  cal: GratingCalInfo,
  targetUnit: Exclude<SpectralTargetUnit, 'native'>,
  laserWavenumberCm1 = 0,
): { values: Float64Array; label: string; symbol: string } {
  const n = pixels.length;
  const out = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const absWn = computeAbsWavenumberAtPixel(pixels[i], motorStep, cal);
    if (!Number.isFinite(absWn) || absWn <= 0) {
      out[i] = 0;
      continue;
    }
    switch (targetUnit) {
      case 'wavenumber':
        out[i] = absWn;
        break;
      case 'nanometre':
        out[i] = 1e7 / absWn;
        break;
      case 'electronVolt':
        out[i] = absWn * HC_EV_CM;
        break;
      case 'ramanShift':
        out[i] = laserWavenumberCm1 > 0 ? laserWavenumberCm1 - absWn : absWn;
        break;
    }
  }

  const labels: Record<Exclude<SpectralTargetUnit, 'native'>, { label: string; symbol: string }> = {
    ramanShift:
      laserWavenumberCm1 > 0
        ? { label: 'Raman Shift', symbol: 'cm⁻¹' }
        : { label: 'Absolute Wavenumber', symbol: 'cm⁻¹' },
    wavenumber: { label: 'Absolute Wavenumber', symbol: 'cm⁻¹' },
    nanometre: { label: 'Wavelength', symbol: 'nm' },
    electronVolt: { label: 'Photon Energy', symbol: 'eV' },
  };

  return { values: out, ...labels[targetUnit] };
}

const GRATING_CAL_DATA_FILENAME_RE =
  /(?:^|[\s_-])(?:grating[\s_-]*)?(?:calibration|cal)[\s_-]*data(?=$|[\s_.-])/i;

const CAL_FILENAME_SUFFIX_RE =
  /(?:[\s_-]+|^)(?:grating[\s_-]*)?(?:calibration[\s_-]*data|cal[\s_-]*data|calinfo)$/i;

function normalizeCalibrationPrefix(fileName: string): string {
  return fileName
    .replace(/\.(wdf|txt)$/i, '')
    .replace(/_[0-9a-f]{8}$/i, '')
    .replace(CAL_FILENAME_SUFFIX_RE, '')
    .toLowerCase();
}

function normalizeLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.trim().replace(/\s+/g, ' ').toLowerCase();
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Automatically pick the best matching loaded grating calibration (`.txt`) file for a WDF sample,
 * relying primarily on content metadata (laser, grating, lines file, wavenumber sweep) so renamed
 * `.txt` files match accurately.
 */
export function matchCalInfoToWdf(
  wdf: WdfFile,
  sampleFileName: string,
  sampleFolderName: string | null,
  calCandidates: GratingCalCandidate[],
): string | null {
  if (calCandidates.length === 0) return null;

  const wxda = wdf.propertySets['WXDA'];
  const wdfLaser = normalizeLabel(typeof wxda?.['LaserName'] === 'string' ? wxda['LaserName'] : null);
  const wdfGrating = normalizeLabel(typeof wxda?.['GratingName'] === 'string' ? wxda['GratingName'] : null);
  const wdfLinesFile = normalizeLabel(typeof wxda?.['LinesFile'] === 'string' ? wxda['LinesFile'] : null);
  const wdfLinesBase = wdfLinesFile ? extractBaseName(wdfLinesFile) : null;
  const wdfStartWn = typeof wxda?.['StartWavenumber'] === 'number' ? wxda['StartWavenumber'] : null;
  const wdfEndWn = typeof wxda?.['EndWavenumber'] === 'number' ? wxda['EndWavenumber'] : null;
  const samplePrefix = normalizeCalibrationPrefix(sampleFileName);
  const sampleLaserToken = extractWavelengthToken(wdfLaser) ?? extractWavelengthToken(sampleFileName);
  const sampleGratingToken = extractGratingToken(wdfGrating) ?? extractGratingToken(sampleFileName);

  let bestId: string | null = null;
  let bestScore = -1;

  for (const cand of calCandidates) {
    const cal = cand.calInfo;
    let score = 0;

    const calLaser = normalizeLabel(cal.laserName);
    const calGrating = normalizeLabel(cal.gratingName);
    const calLinesFile = normalizeLabel(cal.linesFile);
    const calLinesBase = calLinesFile ? extractBaseName(calLinesFile) : null;

    if (wdfLaser && calLaser && calLaser === wdfLaser) {
      score += 60;
    } else if (
      sampleLaserToken &&
      extractWavelengthToken(cal.laserName) === sampleLaserToken
    ) {
      score += 35;
    }

    if (wdfGrating && calGrating && calGrating === wdfGrating) {
      score += 40;
    } else if (
      sampleGratingToken &&
      (String(cal.grooveDensity) === sampleGratingToken ||
        extractGratingToken(cal.gratingName) === sampleGratingToken)
    ) {
      score += 25;
    }

    if (wdfLinesFile && calLinesFile && calLinesFile === wdfLinesFile) {
      score += 50;
    } else if (wdfLinesBase && calLinesBase && calLinesBase === wdfLinesBase) {
      score += 45;
    }

    if (wdfStartWn !== null && cal.wavenumberStart !== null && Math.abs(wdfStartWn - cal.wavenumberStart) < 1) {
      score += 20;
    }
    if (wdfEndWn !== null && cal.wavenumberEnd !== null && Math.abs(wdfEndWn - cal.wavenumberEnd) < 1) {
      score += 20;
    }
    const calPrefix = normalizeCalibrationPrefix(cand.fileName);
    if (samplePrefix && calPrefix && samplePrefix === calPrefix) {
      score += 50;
    }
    if (sampleFolderName && cand.folderName && sampleFolderName === cand.folderName) {
      score += 15;
    }
    if (calCandidates.length === 1) {
      score += 5;
    }

    // Prefer genuine uploaded CalInfo.txt files over auto-built CalInfos when both match
    if (!cand.isBuilt && score > 0) {
      score += 25;
    }

    if (score > bestScore) {
      bestScore = score;
      bestId = cand.id;
    }
  }

  return bestScore > 0 ? bestId : calCandidates[0].id;
}

export interface CalInfoErrorScatterStats {
  pointCount: number;
  uniqueBandCount: number;
  uniqueStepCount: number;
  minLineCm1: number;
  maxLineCm1: number;
  minErrorCm1: number;
  maxErrorCm1: number;
  meanErrorCm1: number;
  computedRmsCm1: number;
  maxAbsErrorCm1: number;
}

/**
 * Compute summary statistics and axis extents across all recorded Error data rows
 * in a Renishaw grating calibration info file for scatter plotting.
 */
export function computeCalInfoErrorScatterStats(
  calInfo: GratingCalInfo,
): CalInfoErrorScatterStats | null {
  const rows = calInfo.errorRows;
  if (rows.length === 0) return null;

  let minLine = Infinity;
  let maxLine = -Infinity;
  let minErr = Infinity;
  let maxErr = -Infinity;
  let maxAbsErr = 0;
  let sumErr = 0;
  let sumSqErr = 0;
  const bandKeys = new Set<string>();
  const stepKeys = new Set<number>();

  for (const row of rows) {
    if (row.lineCm1 < minLine) minLine = row.lineCm1;
    if (row.lineCm1 > maxLine) maxLine = row.lineCm1;
    if (row.errorCm1 < minErr) minErr = row.errorCm1;
    if (row.errorCm1 > maxErr) maxErr = row.errorCm1;
    const absErr = Math.abs(row.errorCm1);
    if (absErr > maxAbsErr) maxAbsErr = absErr;
    sumErr += row.errorCm1;
    sumSqErr += row.errorCm1 * row.errorCm1;
    bandKeys.add(row.lineCm1.toFixed(2));
    stepKeys.add(row.step);
  }

  return {
    pointCount: rows.length,
    uniqueBandCount: bandKeys.size,
    uniqueStepCount: stepKeys.size,
    minLineCm1: minLine,
    maxLineCm1: maxLine,
    minErrorCm1: minErr,
    maxErrorCm1: maxErr,
    meanErrorCm1: sumErr / rows.length,
    computedRmsCm1: Math.sqrt(sumSqErr / rows.length),
    maxAbsErrorCm1: maxAbsErr,
  };
}

/**
 * Find the spectrum index inside a `GratingCalData` WDF that corresponds to a given
 * calibration motor step (used when clicking a scatter point to jump to that scan).
 */
export function findSpectrumIndexForMotorStep(
  wdf: WdfFile,
  calInfo: GratingCalInfo,
  targetStep: number,
): number | null {
  if (!Number.isFinite(targetStep)) return null;
  const total = Math.max(1, wdf.header.spectraCollected);
  let bestIdx: number | null = null;
  let bestDiff = Infinity;

  for (let i = 0; i < total; i++) {
    const pos = resolveSpectrumGratingPosition(wdf, i, calInfo);
    if (!pos.isCalibratable || pos.motorStep === null) continue;
    const diff = Math.abs(pos.motorStep - targetStep);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
      if (diff <= 0.5) break;
    }
  }

  return bestIdx !== null && bestDiff <= 10 ? bestIdx : null;
}

export interface ResolvedCalibrationLaser {
  wavelengthNm: number;
  wavenumberCm1: number;
  source: 'wdfHeader' | 'wdfFileName' | 'wxdaLaserName' | 'calInfoLaserName' | 'calInfoFileName';
}

/**
 * Parse a laser wavelength (150–3000 nm) or absolute laser wavenumber (>3000–60000 cm^-1)
 * from the first standalone numeric token in a filename or laser label.
 */
function parseFirstLaserNumber(
  text: string | null | undefined,
): { wavelengthNm: number; wavenumberCm1: number } | null {
  if (!text) return null;
  const base = text.replace(/\\/g, '/').split('/').pop() ?? text;

  const parseValue = (val: number): { wavelengthNm: number; wavenumberCm1: number } | null => {
    if (!Number.isFinite(val) || val <= 0) return null;
    if (val >= 150 && val <= 3000) {
      return { wavelengthNm: val, wavenumberCm1: 1e7 / val };
    }
    if (val > 3000 && val <= 60000) {
      return { wavelengthNm: 1e7 / val, wavenumberCm1: val };
    }
    return null;
  };

  // Prefer the first standalone numeric token (not embedded inside an alphanumeric serial like H23456)
  const standaloneRe = /(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)/gi;
  let match: RegExpExecArray | null;
  while ((match = standaloneRe.exec(base)) !== null) {
    const parsed = parseValue(Number(match[1]));
    if (parsed) return parsed;
  }

  // Fallback: first numeric token anywhere in the string
  const anyRe = /(\d+(?:\.\d+)?)/g;
  while ((match = anyRe.exec(base)) !== null) {
    const parsed = parseValue(Number(match[1]));
    if (parsed) return parsed;
  }

  return null;
}

/**
 * Resolve the excitation laser wavenumber (cm^-1) and wavelength (nm) for grating calibration
 * files (`*_GratingCalData.wdf` and `*_CalInfo.txt`) so Raman Shift X-axes can be displayed even
 * when `wdf.header.laserWavenumber === 0`.
 *
 * Priority:
 *  1. WDF binary header `laserWavenumber` (when > 0)
 *  2. First number in the WDF filename (e.g. `660nm_1500_GratingCalData.wdf` -> 660 nm)
 *  3. WDF `WXDA.LaserName` (e.g. `660  P2-HiRes`)
 *  4. `CalInfo.txt` `laserName`
 *  5. First number in the `CalInfo.txt` filename
 */
export function resolveCalibrationLaserWavenumber(options: {
  wdf?: WdfFile | null;
  wdfFileName?: string | null;
  calInfo?: GratingCalInfo | null;
  calInfoFileName?: string | null;
}): ResolvedCalibrationLaser | null {
  const { wdf, wdfFileName, calInfo, calInfoFileName } = options;

  if (wdf && Number.isFinite(wdf.header.laserWavenumber) && wdf.header.laserWavenumber > 0) {
    return {
      wavenumberCm1: wdf.header.laserWavenumber,
      wavelengthNm: 1e7 / wdf.header.laserWavenumber,
      source: 'wdfHeader',
    };
  }

  const fromWdfName = parseFirstLaserNumber(wdfFileName);
  if (fromWdfName) {
    return { ...fromWdfName, source: 'wdfFileName' };
  }

  const wxdaLaser =
    typeof wdf?.propertySets['WXDA']?.['LaserName'] === 'string'
      ? (wdf.propertySets['WXDA']['LaserName'] as string)
      : null;
  const fromWxda = parseFirstLaserNumber(wxdaLaser);
  if (fromWxda) {
    return { ...fromWxda, source: 'wxdaLaserName' };
  }

  const fromCalLaser = parseFirstLaserNumber(calInfo?.laserName);
  if (fromCalLaser) {
    return { ...fromCalLaser, source: 'calInfoLaserName' };
  }

  const fromCalName = parseFirstLaserNumber(calInfoFileName);
  if (fromCalName) {
    return { ...fromCalName, source: 'calInfoFileName' };
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* Renishaw Calibration Lines (.lns) Support                                  */
/* -------------------------------------------------------------------------- */

export interface CalibrationLineEntry {
  /** Expected emission lamp peak position in Absolute Wavenumber (cm^-1). */
  wavenumberCm1: number;
  /** Optional expected relative peak intensity from column 2 of the .lns file. */
  expectedIntensity: number | null;
}

export interface CalibrationLinesFile {
  sourceName: string;
  /** Sorted ascending by wavenumberCm1. */
  lines: CalibrationLineEntry[];
  minWavenumberCm1: number;
  maxWavenumberCm1: number;
}

export interface CalibrationLinesCandidate {
  id: string;
  fileName: string;
  folderName: string | null;
  linesFile: CalibrationLinesFile;
}

export type CalibrationLineDetectionStatus = 'found' | 'missing' | 'untracked';

export interface ProjectedCalibrationLine {
  wavenumberCm1: number;
  expectedIntensity: number | null;
  /** Line position projected into the active plot X-axis coordinate system. */
  displayX: number;
  /**
   * Calibration detection status for the active motor step when matched against `CalInfo.txt`:
   * - `'found'`: recorded in `CalInfo.txt` Error data at this grating step
   * - `'missing'`: expected in this calibration sweep step but not detected in `CalInfo.txt`
   * - `'untracked'`: no `CalInfo.txt` sweep step applies (fallback dark green reference line)
   */
  detectionStatus: CalibrationLineDetectionStatus;
  /** Matched `CalInfo.txt` error table row when `detectionStatus === 'found'`. */
  matchedErrorRow: GratingCalErrorRow | null;
}

/**
 * Return a stable lookup key for a calibration line entry based on its wavenumber (cm^-1).
 */
export function getCalibrationLineKey(wavenumberCm1: number): string {
  return wavenumberCm1.toFixed(6);
}

/**
 * Return a copy of `linesFile` with any disabled line keys excluded and min/max recomputed.
 */
export function filterActiveCalibrationLines(
  linesFile: CalibrationLinesFile,
  disabledKeys?: ReadonlySet<string> | readonly string[] | null,
): CalibrationLinesFile {
  if (!disabledKeys) return linesFile;
  const disabledSet = disabledKeys instanceof Set ? disabledKeys : new Set(disabledKeys);
  if (disabledSet.size === 0) return linesFile;

  const activeLines = linesFile.lines.filter(
    (entry) => !disabledSet.has(getCalibrationLineKey(entry.wavenumberCm1)),
  );
  if (activeLines.length === 0) {
    return {
      ...linesFile,
      lines: [],
      minWavenumberCm1: 0,
      maxWavenumberCm1: 0,
    };
  }
  return {
    ...linesFile,
    lines: activeLines,
    minWavenumberCm1: activeLines[0].wavenumberCm1,
    maxWavenumberCm1: activeLines[activeLines.length - 1].wavenumberCm1,
  };
}

/**
 * Parse a single non-comment `.lns` line: `<absWavenumberCm1> [<expectedIntensity>]`.
 */
export function parseLnsRow(trimmed: string): CalibrationLineEntry | null {
  const parts = trimmed.split(/[\t,\s]+/).filter(Boolean);
  if (parts.length < 1 || parts.length > 2) return null;
  const wn = Number(parts[0]);
  if (!Number.isFinite(wn) || wn < 1000 || wn > 50000) return null;
  let intensity: number | null = null;
  if (parts.length === 2) {
    const rawInt = Number(parts[1]);
    if (!Number.isFinite(rawInt) || rawInt < 0) return null;
    intensity = rawInt;
  }
  return { wavenumberCm1: wn, expectedIntensity: intensity };
}

/**
 * Detect whether decoded text is a Renishaw WiRE calibration lines (`.lns`) file.
 * `.lns` files list expected emission lamp peak positions as whitespace/tab-separated
 * `<Abs. cm^-1> <expected intensity>` rows (e.g. Neon, Xenon, Argon, Mercury).
 */
export function isCalibrationLinesText(text: string, fileName?: string): boolean {
  if (!text || isGratingCalInfoText(text)) return false;
  const cleaned = text.replace(/^\uFEFF/, '');
  if (/^\s*(Windows Registry Editor|REGEDIT4|WDF1)/i.test(cleaned)) return false;

  const lines = cleaned.split(/\r?\n/);
  let validRows = 0;
  let invalidRows = 0;

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith(';')) {
      continue;
    }
    const row = parseLnsRow(trimmed);
    if (row) {
      validRows += 1;
    } else {
      invalidRows += 1;
      if (invalidRows > 0) return false;
    }
  }

  const isLnsExt = Boolean(fileName && /\.lns$/i.test(fileName));
  return isLnsExt ? validRows >= 1 : validRows >= 2;
}

/**
 * Fast header sniff on raw bytes so folder imports recognize `.lns` files (including
 * `.lns` renamed to `.txt`) without decoding large binary files.
 */
export function hasCalibrationLinesSignature(bytes: Uint8Array, fileName?: string): boolean {
  if (bytes.byteLength < 5) return false;
  if (hasGratingCalInfoSignature(bytes)) return false;

  const inspectLen = Math.min(bytes.byteLength, 512);
  const start =
    bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  let ascii = '';
  for (let i = start; i < inspectLen; i++) {
    const b = bytes[i];
    if (b === 0) return false;
    ascii += String.fromCharCode(b);
  }
  if (/^\s*(Windows Registry Editor|REGEDIT4|WDF1|<\?xml|<)/i.test(ascii)) return false;

  const rawLines = ascii.split(/\r?\n/);
  // If we truncated mid-file, drop the last partial line before validating
  const completeLines = bytes.byteLength > inspectLen ? rawLines.slice(0, -1) : rawLines;
  let validRows = 0;
  for (const raw of completeLines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith(';')) {
      continue;
    }
    if (!parseLnsRow(trimmed)) return false;
    validRows += 1;
  }

  const isLnsExt = Boolean(fileName && /\.lns$/i.test(fileName));
  return isLnsExt ? validRows >= 1 : validRows >= 2;
}

/**
 * Parse a Renishaw calibration lines (`.lns`) text file into sorted expected peak entries.
 */
export function parseCalibrationLines(text: string, sourceName = 'lines.lns'): CalibrationLinesFile {
  const rawLines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const entries: CalibrationLineEntry[] = [];

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith(';')) {
      continue;
    }
    const row = parseLnsRow(trimmed);
    if (!row) {
      throw new Error(`Invalid calibration line entry in "${sourceName}": "${trimmed}"`);
    }
    entries.push(row);
  }

  if (entries.length === 0) {
    throw new Error(`Calibration lines file "${sourceName}" contains no valid wavenumber entries.`);
  }

  entries.sort((a, b) => a.wavenumberCm1 - b.wavenumberCm1);

  return {
    sourceName,
    lines: entries,
    minWavenumberCm1: entries[0].wavenumberCm1,
    maxWavenumberCm1: entries[entries.length - 1].wavenumberCm1,
  };
}

/**
 * Invert the Renishaw Czerny-Turner grating equation at a fixed grating `motorStep`
 * to compute the exact CCD pixel position corresponding to a given `absWavenumberCm1`.
 */
export function solvePixelForAbsWavenumber(
  absWavenumberCm1: number,
  motorStep: number,
  cal: Pick<
    GratingCalInfo,
    | 'grooveDensity'
    | 'spectralOrder'
    | 'zeroOffsetDeg'
    | 'motorStepSizeStepsPerDeg'
    | 'includedAngleDeg'
    | 'focalLengthMm'
    | 'focalLengthCorrection'
    | 'lensCorrection'
    | 'inferredCentrePixel'
    | 'inferredPixelWidthMm'
  >,
  overrides?: { centrePixel?: number; pixelWidthMm?: number },
): number {
  if (!Number.isFinite(absWavenumberCm1) || absWavenumberCm1 <= 0) return NaN;

  const zeroRad = cal.zeroOffsetDeg * DEG_TO_RAD;
  const stepRad = DEG_TO_RAD / cal.motorStepSizeStepsPerDeg;
  const phiRad = cal.includedAngleDeg * DEG_TO_RAD;
  const theta = motorStep * stepRad - zeroRad;

  const sinSum = (10 * cal.grooveDensity * cal.spectralOrder) / absWavenumberCm1;
  const sinExit = sinSum - Math.sin(theta + phiRad / 2);
  if (!Number.isFinite(sinExit) || Math.abs(sinExit) >= 0.999999) return NaN;

  const beta = Math.asin(sinExit) - (theta - phiRad / 2);
  if (!Number.isFinite(beta) || Math.abs(beta) >= Math.PI / 2 - 1e-4) return NaN;

  const fEff = cal.focalLengthMm + cal.focalLengthCorrection * motorStep;
  const centre = overrides?.centrePixel ?? cal.inferredCentrePixel;
  const pitch = overrides?.pixelWidthMm ?? cal.inferredPixelWidthMm;
  if (!Number.isFinite(fEff) || Math.abs(fEff) < 1e-6 || !Number.isFinite(pitch) || pitch <= 0) {
    return NaN;
  }

  const targetPCorr = (-fEff * Math.tan(beta)) / pitch;
  const c = cal.lensCorrection;
  let dp = Math.abs(c[1]) > 1e-6 ? (targetPCorr - c[0]) / c[1] : targetPCorr - c[0];

  for (let iter = 0; iter < 16; iter++) {
    const err = evalLensPoly(dp, c) - targetPCorr;
    if (Math.abs(err) < 1e-10) break;
    const deriv =
      c[1] + dp * (2 * c[2] + dp * (3 * c[3] + dp * (4 * c[4] + dp * 5 * c[5])));
    if (!Number.isFinite(deriv) || Math.abs(deriv) < 1e-12) return NaN;
    const step = err / deriv;
    dp -= step;
    if (!Number.isFinite(dp) || Math.abs(dp) > 1e6) return NaN;
  }

  const finalErr = evalLensPoly(dp, c) - targetPCorr;
  if (!Number.isFinite(dp) || !Number.isFinite(finalErr) || Math.abs(finalErr) > 1e-3) {
    return NaN;
  }

  return centre + dp;
}

/**
 * Tolerance (in cm^-1) when matching `.lns` wavenumbers (up to 6 decimal places) against
 * `CalInfo.txt` Error data `Line` entries (rounded to 2 decimal places).
 */
const CAL_LINE_MATCH_TOLERANCE_CM1 = 0.05;

function resolveTrackedCalibrationStep(
  calInfo: GratingCalInfo,
  motorStep: number,
  centerWavenumberCm1?: number | null,
): { tracked: boolean; stepRows: GratingCalErrorRow[] } {
  if (calInfo.errorRows.length === 0) {
    return { tracked: false, stepRows: [] };
  }

  // 1. Direct match against a recorded motor step in CalInfo.txt Error data
  const nearestMatch = findNearestCalInfoStep(calInfo.uniqueSteps, motorStep);
  if (nearestMatch?.matched) {
    return {
      tracked: true,
      stepRows: calInfo.errorRows.filter((r) => r.step === nearestMatch.step),
    };
  }

  // 2. Check if this scan's centre wavenumber lies on the CalInfo sweep grid
  //    (covers sweep steps where 0 peaks were detected, so Error data omitted that step)
  if (
    typeof centerWavenumberCm1 === 'number' &&
    Number.isFinite(centerWavenumberCm1) &&
    calInfo.wavenumberStart !== null &&
    calInfo.wavenumberEnd !== null &&
    calInfo.wavenumberStep !== null &&
    calInfo.wavenumberStep > 0
  ) {
    const sweepLo = Math.min(calInfo.wavenumberStart, calInfo.wavenumberEnd) - 1;
    const sweepHi = Math.max(calInfo.wavenumberStart, calInfo.wavenumberEnd) + 1;
    if (centerWavenumberCm1 >= sweepLo && centerWavenumberCm1 <= sweepHi) {
      const stepIdx = Math.round((centerWavenumberCm1 - calInfo.wavenumberStart) / calInfo.wavenumberStep);
      const gridWn = calInfo.wavenumberStart + stepIdx * calInfo.wavenumberStep;
      if (Math.abs(centerWavenumberCm1 - gridWn) <= 1.0) {
        return { tracked: true, stepRows: [] };
      }
    }
  }

  return { tracked: false, stepRows: [] };
}

function findMatchingCalInfoRow(
  stepRows: GratingCalErrorRow[],
  wavenumberCm1: number,
): GratingCalErrorRow | null {
  let best: GratingCalErrorRow | null = null;
  let bestDiff = CAL_LINE_MATCH_TOLERANCE_CM1;
  for (const row of stepRows) {
    const diff = Math.abs(row.lineCm1 - wavenumberCm1);
    if (diff <= bestDiff) {
      bestDiff = diff;
      best = row;
    }
  }
  return best;
}

/**
 * Project expected peak lines from a `.lns` file into the active spectrum plot X-axis
 * coordinates, returning only lines that fall within `[xRange.min, xRange.max]`.
 *
 * When a `CalInfo.txt` file and active grating step are supplied and correspond to a
 * calibration sweep step, each line is also classified as `'found'` (present in `CalInfo`
 * `Error data` for that step) or `'missing'` (absent for that step).
 */
export function projectCalibrationLinesForDisplay(
  linesFile: CalibrationLinesFile,
  targetUnit: SpectralTargetUnit,
  xRange: { min: number; max: number },
  options?: {
    gratingCal?: {
      calInfo: GratingCalInfo;
      motorStep: number;
      stepSource?: SpectrumGratingPosition['stepSource'];
      centerWavenumberCm1?: number | null;
    } | null;
    laserWavenumberCm1?: number;
  },
): ProjectedCalibrationLine[] {
  const lo = Math.min(xRange.min, xRange.max);
  const hi = Math.max(xRange.min, xRange.max);
  const gratingCal = options?.gratingCal ?? null;
  const laserWn = options?.laserWavenumberCm1 ?? 0;

  const stepTracking = gratingCal
    ? resolveTrackedCalibrationStep(
        gratingCal.calInfo,
        gratingCal.motorStep,
        gratingCal.centerWavenumberCm1,
      )
    : { tracked: false, stepRows: [] as GratingCalErrorRow[] };

  const projected: ProjectedCalibrationLine[] = [];

  for (const entry of linesFile.lines) {
    const wn = entry.wavenumberCm1;
    let displayX = NaN;

    switch (targetUnit) {
      case 'wavenumber':
        displayX = wn;
        break;
      case 'nanometre':
        displayX = wn > 0 ? 1e7 / wn : NaN;
        break;
      case 'electronVolt':
        displayX = wn * HC_EV_CM;
        break;
      case 'ramanShift':
        displayX = laserWn > 0 ? laserWn - wn : wn;
        break;
      case 'native':
        if (gratingCal) {
          displayX = solvePixelForAbsWavenumber(wn, gratingCal.motorStep, gratingCal.calInfo);
        }
        break;
    }

    if (Number.isFinite(displayX) && displayX >= lo && displayX <= hi) {
      let detectionStatus: CalibrationLineDetectionStatus = 'untracked';
      let matchedErrorRow: GratingCalErrorRow | null = null;
      if (stepTracking.tracked) {
        matchedErrorRow = findMatchingCalInfoRow(stepTracking.stepRows, wn);
        detectionStatus = matchedErrorRow ? 'found' : 'missing';
      }

      projected.push({
        wavenumberCm1: wn,
        expectedIntensity: entry.expectedIntensity,
        displayX,
        detectionStatus,
        matchedErrorRow,
      });
    }
  }

  return projected;
}

function extractBaseName(pathOrName: string): string {
  const parts = pathOrName.replace(/\\/g, '/').split('/');
  return (parts[parts.length - 1] ?? pathOrName)
    .replace(/\.(lns|txt)$/i, '')
    .replace(/_[0-9a-f]{8}$/i, '')
    .toLowerCase();
}

function extractWavelengthToken(text: string | null | undefined): string | null {
  if (!text) return null;
  const m = text.match(
    /(?:^|[^0-9])(325|355|405|442|457|473|488|514|515|532|561|633|638|647|660|785|808|830|1064)(?:\s*nm|[^0-9]|$)/i,
  );
  return m ? m[1] : null;
}

function extractGratingToken(text: string | null | undefined): string | null {
  if (!text) return null;
  const m = text.match(/(?:^|[^0-9])(300|600|830|1200|1500|1800|2400|3000|3600)(?:\s*l\/mm|[^0-9]|$)/i);
  return m ? m[1] : null;
}

/**
 * Automatically choose the best matching loaded `.lns` file for a `GratingCalData` WDF sample.
 */
export function matchLinesFileToWdf(
  wdf: WdfFile,
  sampleFileName: string,
  sampleFolderName: string | null,
  calInfo: GratingCalInfo | null,
  candidates: CalibrationLinesCandidate[],
): string | null {
  if (candidates.length === 0) return null;

  const wxda = wdf.propertySets['WXDA'];
  const wdfLinesBase =
    typeof wxda?.['LinesFile'] === 'string' && wxda['LinesFile'].trim()
      ? extractBaseName(wxda['LinesFile'])
      : null;
  const calLinesBase = calInfo?.linesFile ? extractBaseName(calInfo.linesFile) : null;

  const wdfLaserToken =
    extractWavelengthToken(typeof wxda?.['LaserName'] === 'string' ? wxda['LaserName'] : null) ??
    extractWavelengthToken(calInfo?.laserName) ??
    extractWavelengthToken(sampleFileName);

  const wdfGratingToken =
    (calInfo?.grooveDensity ? String(calInfo.grooveDensity) : null) ??
    extractGratingToken(typeof wxda?.['GratingName'] === 'string' ? wxda['GratingName'] : null) ??
    extractGratingToken(sampleFileName);

  // Determine the WDF's overall wavenumber sweep range (with ±1000 cm^-1 CCD half-window padding)
  let sweepMin: number | null = calInfo?.wavenumberStart ?? null;
  let sweepMax: number | null = calInfo?.wavenumberEnd ?? null;
  const centerOrigin = wdf.origins.find((o) => /^CenterWaveNo/i.test(o.label));
  if (centerOrigin) {
    let minC = Infinity;
    let maxC = -Infinity;
    for (const v of centerOrigin.values) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        if (v < minC) minC = v;
        if (v > maxC) maxC = v;
      }
    }
    if (Number.isFinite(minC) && Number.isFinite(maxC)) {
      sweepMin = sweepMin !== null ? Math.min(sweepMin, minC) : minC;
      sweepMax = sweepMax !== null ? Math.max(sweepMax, maxC) : maxC;
    }
  }

  let bestId: string | null = null;
  let bestScore = -1;

  for (const cand of candidates) {
    let score = 0;
    const candBase = extractBaseName(cand.fileName);

    if (calLinesBase && candBase === calLinesBase) score += 100;
    if (wdfLinesBase && candBase === wdfLinesBase) score += 100;

    const candLaser = extractWavelengthToken(cand.fileName);
    if (wdfLaserToken && candLaser && wdfLaserToken === candLaser) {
      score += 45;
    }
    const candGrating = extractGratingToken(cand.fileName);
    if (wdfGratingToken && candGrating && wdfGratingToken === candGrating) {
      score += 30;
    }

    if (sweepMin !== null && sweepMax !== null) {
      const padMin = sweepMin - 1200;
      const padMax = sweepMax + 1200;
      let overlapping = 0;
      for (const line of cand.linesFile.lines) {
        if (line.wavenumberCm1 >= padMin && line.wavenumberCm1 <= padMax) {
          overlapping += 1;
        }
      }
      if (overlapping > 0) {
        score += 40 + Math.min(25, overlapping * 3);
      }
    }

    if (sampleFolderName && cand.folderName && sampleFolderName === cand.folderName) {
      score += 15;
    }
    if (candidates.length === 1) {
      score += 5;
    }

    if (score > bestScore) {
      bestScore = score;
      bestId = cand.id;
    }
  }

  return bestScore > 0 ? bestId : candidates[0].id;
}

/* -------------------------------------------------------------------------- */
/* GratingCalData Detection, Synthetic CalInfo Builder & CalInfo.txt Exporter */
/* -------------------------------------------------------------------------- */

export type CalibrationParameterSource =
  | 'calInfo'
  | 'registry'
  | 'wdf'
  | 'scansUnweighted'
  | 'scansWeighted';

export type BuiltCalInfoMethod = 'wdfEmbedded' | 'scansAndLines' | 'scansWeighted' | 'registry';

export interface BuiltGratingCalInfoResult {
  calInfo: GratingCalInfo;
  fileName: string;
  method: BuiltCalInfoMethod;
  matchedPeaks: number;
  scansUsed: number;
  peakLineMatch?: PeakLineMatchSummary | null;
}

/**
 * Identify whether a WDF file is a Renishaw grating calibration sweep
 * (`GratingCalData.wdf`, `CalData.wdf`, `Calibration Data.wdf`, `CalibrationData.wdf`),
 * checking filename, WDF comment/title, and pixel-axis calibration property blocks (`WXDA`, `XCAL`, `WARA`).
 */
export function isGratingCalDataWdf(wdf: WdfFile, fileName?: string | null): boolean {
  if (fileName && GRATING_CAL_DATA_FILENAME_RE.test(fileName)) return true;
  if (wdf.summary.comment && /grating\s+calibration/i.test(wdf.summary.comment)) return true;
  if (wdf.header.title && /wavenumber\s+calibration\s+results/i.test(wdf.header.title)) return true;
  if (
    isPixelAxisWdf(wdf) &&
    (Boolean(wdf.propertySets['WXDA']) ||
      Boolean(wdf.propertySets['XCAL']) ||
      Boolean(wdf.propertySets['WARA']))
  ) {
    return true;
  }
  return false;
}

/**
 * Derive a clean Renishaw `*_CalInfo.txt` filename corresponding to a calibration data WDF file
 * (`GratingCalData.wdf`, `CalData.wdf`, `Calibration Data.wdf`, `CalibrationData.wdf`).
 */
export function deriveBuiltCalInfoFileName(wdfFileName: string): string {
  const cleaned = wdfFileName
    .replace(/\.(wdf|txt)$/i, '')
    .replace(/_[0-9a-f]{8}$/i, '')
    .replace(/\.wdf$/i, '')
    .replace(CAL_FILENAME_SUFFIX_RE, '')
    .trim();
  return `${cleaned || 'Grating'}_CalInfo.txt`;
}

interface EmbeddedWaraParams {
  zeroOffsetDeg: number;
  motorStepSizeStepsPerDeg: number;
  includedAngleDeg: number;
  focalLengthMm: number;
  focalLengthCorrection: number;
  lensCorrection: [number, number, number, number, number, number];
}

function readEmbeddedWaraParams(wdf: WdfFile): EmbeddedWaraParams | null {
  const wara = wdf.propertySets['WARA'];
  if (!wara || typeof wara !== 'object') return null;

  // Locate the nested calibration parameter object (typically stored at key "0x0191")
  let bag: Record<string, unknown> | null = null;
  const candidate0191 = wara['0x0191'];
  if (candidate0191 && typeof candidate0191 === 'object' && !Array.isArray(candidate0191)) {
    bag = candidate0191 as Record<string, unknown>;
  } else {
    for (const val of Object.values(wara)) {
      if (
        val &&
        typeof val === 'object' &&
        !Array.isArray(val) &&
        typeof (val as Record<string, unknown>)['FocalLength'] === 'number' &&
        typeof (val as Record<string, unknown>)['IncludedAngle'] === 'number'
      ) {
        bag = val as Record<string, unknown>;
        break;
      }
    }
  }
  if (!bag) return null;

  const focalLengthMm = Number(bag['FocalLength']);
  const focalLengthCorrection = Number(bag['FocalLengthCorrection'] ?? 0);
  const stepRad = Number(bag['GratingStepSize']);
  const includedAngleRad = Number(bag['IncludedAngle']);
  const zeroOffsetRad = Number(bag['ZeroOffset'] ?? 0);

  if (
    !Number.isFinite(focalLengthMm) ||
    focalLengthMm <= 10 ||
    !Number.isFinite(stepRad) ||
    Math.abs(stepRad) < 1e-12 ||
    !Number.isFinite(includedAngleRad)
  ) {
    return null;
  }

  const lensCorrection: [number, number, number, number, number, number] = [
    Number.isFinite(Number(bag['LensCorrection0'])) ? Number(bag['LensCorrection0']) : 0,
    Number.isFinite(Number(bag['LensCorrection1'])) ? Number(bag['LensCorrection1']) : 1,
    Number.isFinite(Number(bag['LensCorrection2'])) ? Number(bag['LensCorrection2']) : 0,
    Number.isFinite(Number(bag['LensCorrection3'])) ? Number(bag['LensCorrection3']) : 0,
    Number.isFinite(Number(bag['LensCorrection4'])) ? Number(bag['LensCorrection4']) : 0,
    Number.isFinite(Number(bag['LensCorrection5'])) ? Number(bag['LensCorrection5']) : 0,
  ];

  // WiRE stores angles in radians and GratingStepSize in radians/step
  const includedAngleDeg = Math.abs(includedAngleRad) <= Math.PI ? includedAngleRad * RAD_TO_DEG : includedAngleRad;
  const zeroOffsetDeg = zeroOffsetRad * RAD_TO_DEG;
  const motorStepSizeStepsPerDeg = Math.abs(stepRad) < 1 ? DEG_TO_RAD / stepRad : stepRad;

  return {
    zeroOffsetDeg,
    motorStepSizeStepsPerDeg,
    includedAngleDeg,
    focalLengthMm,
    focalLengthCorrection: Number.isFinite(focalLengthCorrection) ? focalLengthCorrection : 0,
    lensCorrection,
  };
}

function readEmbeddedXcalTriples(
  wdf: WdfFile,
): Array<{ lineCm1: number; pixel: number; step: number }> | null {
  const xcal = wdf.propertySets['XCAL'];
  if (!xcal || typeof xcal !== 'object') return null;

  const linesRaw = xcal['AnalysisType'] ?? xcal['0x01a4'];
  const pixelsRaw = xcal['0x01a5'];
  const stepsRaw = xcal['0x01a6'];

  if (!Array.isArray(linesRaw) || !Array.isArray(pixelsRaw) || !Array.isArray(stepsRaw)) {
    return null;
  }
  const n = Math.min(linesRaw.length, pixelsRaw.length, stepsRaw.length);
  if (n < 4) return null;

  const triples: Array<{ lineCm1: number; pixel: number; step: number }> = [];
  for (let i = 0; i < n; i++) {
    const lineCm1 = Number(linesRaw[i]);
    const pixel = Number(pixelsRaw[i]);
    const step = Number(stepsRaw[i]);
    if (Number.isFinite(lineCm1) && lineCm1 > 0 && Number.isFinite(pixel) && Number.isFinite(step)) {
      triples.push({ lineCm1, pixel, step });
    }
  }
  return triples.length >= 4 ? triples : null;
}

/**
 * Returns true if the WDF contains both embedded WiRE calibration parameters (`WARA`)
 * and calibration peak triples (`XCAL`).
 */
export function hasEmbeddedWdfGratingCal(wdf: WdfFile): boolean {
  return readEmbeddedWaraParams(wdf) !== null && readEmbeddedXcalTriples(wdf) !== null;
}

function extractGrooveDensityFromWdf(wdf: WdfFile, wdfFileName?: string | null): number {
  const wxda = wdf.propertySets['WXDA'];
  const waraProps =
    wdf.propertySets['WARA']?.['Properties'] &&
    typeof wdf.propertySets['WARA']?.['Properties'] === 'object'
      ? (wdf.propertySets['WARA']['Properties'] as Record<string, unknown>)
      : null;

  const candidates = [
    typeof wxda?.['GratingName'] === 'string' ? wxda['GratingName'] : null,
    typeof waraProps?.['GratingName'] === 'string' ? (waraProps['GratingName'] as string) : null,
    wdf.summary.grating,
    wdfFileName ?? null,
  ];

  for (const text of candidates) {
    const tok = extractGratingToken(text);
    if (tok) {
      const n = Number(tok);
      if (Number.isFinite(n) && n >= 100 && n <= 4800) return n;
    }
  }
  return 1800;
}

function extractCalMetadataFromWdf(
  wdf: WdfFile,
  wdfFileName: string,
  linesFile?: CalibrationLinesFile | null,
  overrides?: { instrumentSerial?: string | null; cameraSerial?: string | null },
) {
  const wxda = wdf.propertySets['WXDA'];
  const wara = wdf.propertySets['WARA'];
  const waraProps =
    wara?.['Properties'] && typeof wara['Properties'] === 'object'
      ? (wara['Properties'] as Record<string, unknown>)
      : null;

  const grooveDensity = extractGrooveDensityFromWdf(wdf, wdfFileName);
  const gratingName =
    (typeof wxda?.['GratingName'] === 'string' && wxda['GratingName'].trim()) ||
    (typeof waraProps?.['GratingName'] === 'string' && (waraProps['GratingName'] as string).trim()) ||
    `${grooveDensity} l/mm`;

  const laserFromFile = parseFirstLaserNumber(wdfFileName);
  const laserName =
    (typeof wxda?.['LaserName'] === 'string' && wxda['LaserName'].trim()) ||
    (typeof waraProps?.['LaserName'] === 'string' && (waraProps['LaserName'] as string).trim()) ||
    (laserFromFile ? `${Number(laserFromFile.wavelengthNm.toFixed(1))} nm` : null);

  const operator =
    (typeof wxda?.['Operator'] === 'string' && wxda['Operator'].trim()) ||
    (typeof wara?.['Operator'] === 'string' && wara['Operator'].trim()) ||
    wdf.summary.operator ||
    null;

  const softwareVersion =
    (typeof wara?.['SoftwareVersion'] === 'string' && wara['SoftwareVersion'].trim()) ||
    wdf.summary.application ||
    null;

  let dateTime: string | null = null;
  const rawTs =
    (typeof wara?.['Timestamp'] === 'string' && wara['Timestamp']) ||
    (typeof wxda?.['Timestamp'] === 'string' && wxda['Timestamp']) ||
    null;
  if (rawTs) {
    const d = new Date(rawTs);
    if (!Number.isNaN(d.getTime())) {
      const dd = String(d.getUTCDate()).padStart(2, '0');
      const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
      const yyyy = d.getUTCFullYear();
      const hh = String(d.getUTCHours()).padStart(2, '0');
      const min = String(d.getUTCMinutes()).padStart(2, '0');
      dateTime = `${dd}/${mm}/${yyyy}, ${hh}:${min}`;
    }
  }

  let wavenumberStart =
    typeof wxda?.['StartWavenumber'] === 'number' && Number.isFinite(wxda['StartWavenumber'])
      ? wxda['StartWavenumber']
      : null;
  let wavenumberEnd =
    typeof wxda?.['EndWavenumber'] === 'number' && Number.isFinite(wxda['EndWavenumber'])
      ? wxda['EndWavenumber']
      : null;
  let wavenumberStep =
    typeof wxda?.['WavenumberStep'] === 'number' && Number.isFinite(wxda['WavenumberStep'])
      ? wxda['WavenumberStep']
      : null;

  // Infer sweep range from ORGN CenterWaveNo. if WXDA metadata is missing
  if (wavenumberStart === null || wavenumberEnd === null || wavenumberStep === null) {
    const centerOrigin = wdf.origins.find((o) => /^CenterWaveNo/i.test(o.label));
    const collectOrigin = wdf.origins.find((o) => /^CollectType/i.test(o.label));
    if (centerOrigin) {
      const vals: number[] = [];
      for (let i = 0; i < centerOrigin.values.length; i++) {
        const v = Number(centerOrigin.values[i]);
        const ct = collectOrigin ? Number(collectOrigin.values[i]) : 1;
        if (Number.isFinite(v) && v > 0 && ct !== 0) vals.push(v);
      }
      if (vals.length >= 2) {
        vals.sort((a, b) => a - b);
        if (wavenumberStart === null) wavenumberStart = vals[0];
        if (wavenumberEnd === null) wavenumberEnd = vals[vals.length - 1];
        if (wavenumberStep === null) {
          const diffs: number[] = [];
          for (let i = 1; i < vals.length; i++) {
            const d = vals[i] - vals[i - 1];
            if (d > 0.1) diffs.push(d);
          }
          if (diffs.length > 0) {
            diffs.sort((a, b) => a - b);
            wavenumberStep = Math.round(diffs[Math.floor(diffs.length / 2)]);
          }
        }
      }
    }
  }

  const linesFilePath =
    linesFile?.sourceName ||
    (typeof wxda?.['LinesFile'] === 'string' && wxda['LinesFile'].trim()) ||
    null;

  return {
    operator,
    dateTime,
    instrumentSerial: overrides?.instrumentSerial ?? wdf.summary.spectrometerSerialNumber ?? null,
    cameraSerial: overrides?.cameraSerial ?? wdf.summary.ccdSerialNumber ?? null,
    softwareVersion,
    laserName,
    gratingName,
    grooveDensity,
    spectralOrder: 1,
    slitWidth: null as number | null,
    wavenumberStart,
    wavenumberEnd,
    wavenumberStep,
    linesFile: linesFilePath,
  };
}

/**
 * Reconstruct an exact Renishaw `GratingCalInfo` from embedded `WARA` (CalibrationOptimisation)
 * and `XCAL` (CalibrationResults) blocks inside a `*_GratingCalData.wdf` file.
 */
export function buildCalInfoFromWdfEmbedded(
  wdf: WdfFile,
  options?: {
    wdfFileName?: string;
    linesFile?: CalibrationLinesFile | null;
    instrumentSerial?: string | null;
    cameraSerial?: string | null;
  },
): BuiltGratingCalInfoResult | null {
  const wara = readEmbeddedWaraParams(wdf);
  const triples = readEmbeddedXcalTriples(wdf);
  if (!wara || !triples) return null;

  const wdfFileName = options?.wdfFileName || 'GratingCalData.wdf';
  const builtFileName = deriveBuiltCalInfoFileName(wdfFileName);
  const meta = extractCalMetadataFromWdf(wdf, wdfFileName, options?.linesFile, {
    instrumentSerial: options?.instrumentSerial,
    cameraSerial: options?.cameraSerial,
  });

  // Infer exact detector centre pixel & pixel pitch by minimizing RMS(wnPred - lineCm1)
  const xAxisMax =
    wdf.xAxis && wdf.xAxis.values.length > 0
      ? wdf.xAxis.values[wdf.xAxis.values.length - 1]
      : Math.max(...triples.map((t) => t.pixel));
  const midGuess = xAxisMax > 600 ? Math.round(xAxisMax / 2) : Math.round(xAxisMax / 2);

  let bestRms = Infinity;
  let bestCentre = xAxisMax > 600 ? 517 : Math.round(xAxisMax / 2);
  let bestPitch = 0.026;

  const evalRms = (centre: number, pitch: number): number => {
    const tmp = {
      grooveDensity: meta.grooveDensity,
      spectralOrder: meta.spectralOrder,
      ...wara,
      inferredCentrePixel: centre,
      inferredPixelWidthMm: pitch,
    };
    let sse = 0;
    for (let i = 0; i < triples.length; i++) {
      const wn = computeAbsWavenumberAtPixel(triples[i].pixel, triples[i].step, tmp);
      if (!Number.isFinite(wn)) return Infinity;
      const diff = wn - triples[i].lineCm1;
      sse += diff * diff;
    }
    return Math.sqrt(sse / triples.length);
  };

  for (const pitch of STANDARD_PIXEL_PITCHES_MM) {
    let localC = midGuess;
    let localRms = Infinity;
    for (let c = midGuess - 32; c <= midGuess + 32; c += 1) {
      const r = evalRms(c, pitch);
      if (r < localRms) {
        localRms = r;
        localC = c;
      }
    }
    const refineCenter = localC;
    for (let c = refineCenter - 1; c <= refineCenter + 1.001; c += 0.1) {
      const r = evalRms(c, pitch);
      if (r < localRms) {
        localRms = r;
        localC = c;
      }
    }
    const nearestInt = Math.round(localC);
    if (Math.abs(localC - nearestInt) <= 0.15) {
      const intRms = evalRms(nearestInt, pitch);
      if (intRms <= localRms + 0.005) {
        localC = nearestInt;
        localRms = intRms;
      }
    }
    if (localRms < bestRms) {
      bestRms = localRms;
      bestCentre = Math.round(localC * 100) / 100;
      bestPitch = pitch;
    }
  }

  const model = {
    grooveDensity: meta.grooveDensity,
    spectralOrder: meta.spectralOrder,
    ...wara,
    inferredCentrePixel: bestCentre,
    inferredPixelWidthMm: bestPitch,
  };

  let sse = 0;
  const errorRows: GratingCalErrorRow[] = triples.map((t) => {
    const wnPred = computeAbsWavenumberAtPixel(t.pixel, t.step, model);
    const err = Number.isFinite(wnPred) ? wnPred - t.lineCm1 : 0;
    sse += err * err;
    return {
      lineCm1: Math.round(t.lineCm1 * 100) / 100,
      pixel: Math.round(t.pixel * 100) / 100,
      step: Math.round(t.step),
      errorCm1: Math.round(err * 1000) / 1000,
    };
  });

  const rmsDeviation = Math.sqrt(sse / Math.max(1, errorRows.length));
  const equalBandRmsDeviation = computeEqualBandRms(errorRows);
  const uniqueSteps = Array.from(new Set(errorRows.map((r) => r.step))).sort((a, b) => a - b);

  return {
    fileName: builtFileName,
    method: 'wdfEmbedded',
    matchedPeaks: errorRows.length,
    scansUsed: uniqueSteps.length,
    calInfo: {
      sourceName: builtFileName,
      ...meta,
      ...wara,
      rmsDeviation,
      equalBandRmsDeviation,
      sourceDetail: 'Embedded WARA + XCAL parameters inside WDF',
      errorRows,
      uniqueSteps,
      inferredCentrePixel: bestCentre,
      inferredPixelWidthMm: bestPitch,
      fitVerificationRmsDiff: 0,
    },
  };
}

function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivotRow][col])) pivotRow = r;
    }
    if (Math.abs(M[pivotRow][col]) < 1e-18) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const pivot = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= pivot;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
    }
  }
  return M.map((row) => row[n]);
}

interface DetectedScanPeak {
  pixel: number;
  intensity: number;
}

/**
 * 5-point Gauss-Newton Gaussian peak centroid refined from the 3-point log-Gaussian estimate.
 * Matches Renishaw WiRE XCAL sub-pixel peak positions to ~0.0015 px mean error.
 */
function fitGaussianPeak5Point(
  y: Float32Array,
  xPix: Float32Array,
  pkI: number,
  bg: number,
  fallbackDelta: number,
): number {
  const stepPix = xPix[pkI + 1] - xPix[pkI];
  if (pkI < 2 || pkI + 2 >= y.length || !Number.isFinite(stepPix) || Math.abs(stepPix) < 1e-9) {
    return xPix[pkI] + fallbackDelta * stepPix;
  }

  const xs = new Float64Array(5);
  const ys = new Float64Array(5);
  for (let o = -2; o <= 2; o++) {
    xs[o + 2] = (xPix[pkI + o] - xPix[pkI]) / stepPix;
    ys[o + 2] = Math.max(0, y[pkI + o] - bg);
  }

  const yL = Math.max(1e-6, ys[1]);
  const y0 = Math.max(1e-6, ys[2]);
  const yR = Math.max(1e-6, ys[3]);
  const lL = Math.log(yL);
  const l0 = Math.log(y0);
  const lR = Math.log(yR);
  const den = lL - 2 * l0 + lR;

  let mu = fallbackDelta;
  let inv2s2 = Math.max(0.1, Math.min(4.0, Math.abs(den) > 1e-9 ? -0.5 * den : 0.6));
  let A = y0 * Math.exp(inv2s2 * mu * mu);

  for (let iter = 0; iter < 8; iter++) {
    let j00 = 0;
    let j01 = 0;
    let j02 = 0;
    let j11 = 0;
    let j12 = 0;
    let j22 = 0;
    let g0 = 0;
    let g1 = 0;
    let g2 = 0;
    for (let k = 0; k < 5; k++) {
      const dx = xs[k] - mu;
      const e = Math.exp(-inv2s2 * dx * dx);
      const pred = A * e;
      const r = pred - ys[k];
      const dA = e;
      const dMu = pred * (2 * inv2s2 * dx);
      const dK = -pred * dx * dx;
      j00 += dA * dA;
      j01 += dA * dMu;
      j02 += dA * dK;
      j11 += dMu * dMu;
      j12 += dMu * dK;
      j22 += dK * dK;
      g0 += dA * r;
      g1 += dMu * r;
      g2 += dK * r;
    }

    const lam = 1e-6;
    const M = [
      [j00 + lam * (j00 + 1), j01, j02, -g0],
      [j01, j11 + lam * (j11 + 1), j12, -g1],
      [j02, j12, j22 + lam * (j22 + 1), -g2],
    ];
    let ok = true;
    for (let c = 0; c < 3; c++) {
      let piv = c;
      for (let r = c + 1; r < 3; r++) {
        if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      }
      if (Math.abs(M[piv][c]) < 1e-24) {
        ok = false;
        break;
      }
      if (piv !== c) [M[c], M[piv]] = [M[piv], M[c]];
      const diag = M[c][c];
      for (let k = c; k <= 3; k++) M[c][k] /= diag;
      for (let r = 0; r < 3; r++) {
        if (r === c) continue;
        const f = M[r][c];
        for (let k = c; k <= 3; k++) M[r][k] -= f * M[c][k];
      }
    }
    if (!ok) break;
    const nA = A + M[0][3];
    const nMu = mu + M[1][3];
    const nK = inv2s2 + M[2][3];
    if (Number.isFinite(nMu) && Math.abs(nMu) <= 0.75 && nA > 0 && nK > 0.05 && nK < 10) {
      A = nA;
      mu = nMu;
      inv2s2 = nK;
      if (Math.abs(M[1][3]) < 1e-6) break;
    } else {
      break;
    }
  }

  return xPix[pkI] + Math.max(-0.5, Math.min(0.5, mu)) * stepPix;
}

/**
 * Detect emission lamp peaks in a single calibration CCD scan using 5-point Gauss-Newton
 * Gaussian sub-pixel centroiding above the local ±3 px foot baseline (matches WiRE XCAL centroids to ~0.0015 px).
 */
function detectCalibrationScanPeaks(y: Float32Array, xPix: Float32Array): DetectedScanPeak[] {
  const n = Math.min(y.length, xPix.length);
  if (n < 10) return [];

  const sorted = Array.from(y.subarray(0, n)).sort((a, b) => a - b);
  const med = sorted[Math.floor(n * 0.5)];
  const absDevs = sorted.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
  const mad = Math.max(1e-6, absDevs[Math.floor(n * 0.5)] * 1.4826);
  const absThreshold = med + Math.max(8 * mad, 30);
  const minProminence = Math.max(6 * mad, 20);

  const peaks: DetectedScanPeak[] = [];
  for (let i = 3; i < n - 3; i++) {
    const v = y[i];
    if (v <= absThreshold) continue;
    if (v >= y[i - 1] && v > y[i + 1] && v >= y[i - 2] && v >= y[i + 2]) {
      const bgL = y[Math.max(0, i - 10)];
      const bgR = y[Math.min(n - 1, i + 10)];
      if (v - Math.min(bgL, bgR) < minProminence) continue;

      const base = Math.min(y[i - 3], y[i + 3], med);
      const yL = Math.max(1e-6, y[i - 1] - base);
      const y0 = Math.max(1e-6, v - base);
      const yR = Math.max(1e-6, y[i + 1] - base);
      const lL = Math.log(yL);
      const l0 = Math.log(y0);
      const lR = Math.log(yR);
      const denom = lL - 2 * l0 + lR;
      const fallbackDelta =
        Math.abs(denom) > 1e-9
          ? Math.max(-0.5, Math.min(0.5, (0.5 * (lL - lR)) / denom))
          : 0;
      const fittedPixel = fitGaussianPeak5Point(y, xPix, i, base, fallbackDelta);
      peaks.push({ pixel: fittedPixel, intensity: v });
    }
  }
  return peaks;
}

function computeEqualBandRms(rows: GratingCalErrorRow[]): number | null {
  if (rows.length === 0) return null;
  const byBand = new Map<string, { sumSq: number; count: number }>();
  for (const r of rows) {
    const k = r.lineCm1.toFixed(2);
    const prev = byBand.get(k);
    if (prev) {
      prev.sumSq += r.errorCm1 * r.errorCm1;
      prev.count += 1;
    } else {
      byBand.set(k, { sumSq: r.errorCm1 * r.errorCm1, count: 1 });
    }
  }
  if (byBand.size === 0) return null;
  let meanBandMse = 0;
  for (const b of byBand.values()) {
    meanBandMse += b.sumSq / b.count;
  }
  return Math.sqrt(meanBandMse / byBand.size);
}

type OpticalCalModelLike = Pick<
  GratingCalInfo,
  | 'grooveDensity'
  | 'spectralOrder'
  | 'zeroOffsetDeg'
  | 'motorStepSizeStepsPerDeg'
  | 'includedAngleDeg'
  | 'focalLengthMm'
  | 'focalLengthCorrection'
  | 'lensCorrection'
  | 'inferredCentrePixel'
  | 'inferredPixelWidthMm'
>;

export interface CalibrationScanPeaksInput {
  centerWn: number;
  step: number;
  peaks: Array<{ pixel: number; intensity: number }>;
}

export interface AffineLineMatchDiagnostics {
  /** Pixel-space linear scale (s < 1 = squashed, s > 1 = stretched) */
  pixelScale: number;
  /** Pixel-space uniform offset at CCD centre */
  pixelOffset: number;
  /** Sweep-dependent offset drift from low to high wavenumber end (pixels) */
  rangeOffsetSlope: number;
  /** Sweep-dependent scale drift from low to high wavenumber end */
  rangeScaleSlope: number;
  /** Wavenumber-space global linear scale (a < 1 = squashed, a > 1 = stretched) */
  wnScale: number;
  /** Wavenumber-space global offset at sweep midpoint (cm^-1) */
  wnOffset: number;
  /** Which global alignment model achieved best consensus */
  alignmentMode: 'identity' | 'wavenumberAffine' | 'pixelAffine' | 'bilinear';
}

export interface PeakLineMatchOptions {
  /** Search range radius (±px) around each predicted .lns peak (default: 8) */
  searchRangePx?: number;
  /** Optional manual wavenumber offset (cm^-1) around sweep midpoint */
  offsetCm1?: number | null;
  /** Optional manual wavenumber scale factor around sweep midpoint (1.0 = unstretched) */
  scaleFactor?: number | null;
}

export interface PeakLineMatchSummary {
  /** Search range radius (±px) used when matching detected peaks to .lns lines */
  searchRangePx: number;
  /** Wavenumber offset (cm^-1) applied around sweep midpoint */
  offsetCm1: number;
  /** Wavenumber scale factor applied around sweep midpoint (<1 squashed, >1 stretched) */
  scaleFactor: number;
  /** Equivalent CCD pixel offset at detector centre */
  pixelOffset: number;
  /** Equivalent CCD pixel scale factor */
  pixelScale: number;
  /** Number of matched (line, peak, step) pairs */
  matchedPeaks: number;
  /** Number of unique calibration sweep scans containing matched peaks */
  scansUsed: number;
  /** Alignment model selected during matching */
  alignmentMode: AffineLineMatchDiagnostics['alignmentMode'];
  /** True when user supplied custom search range, offset, or scale factor values */
  isManualOverride: boolean;
}

export interface AffineLineMatchResult {
  pairs: Array<{ lineCm1: number; pixel: number; step: number }>;
  diagnostics: AffineLineMatchDiagnostics;
}

/**
 * Robustly match detected emission lamp peaks across `GratingCalData` scans to expected `.lns`
 * calibration lines even when peaks are uniformly offset from centre (e.g. all lines +10 cm^-1
 * out), squashed (left end +ve, right end -ve), stretched (left end -ve, right end +ve), or
 * affected by combined offset + range/CCD scale distortion.
 *
 * Evaluates identity, global wavenumber-space affine (`obsWn = wnMid + a*(line - wnMid) + b`),
 * global CCD pixel-space affine (`obsPx = ccdMid + s*(predPx - ccdMid) + d`), and a 4-parameter
 * bilinear polish (`obsPx - c = d0 + d1*u + (s0 + s1*u)*(predPx - c)`), returning one-to-one
 * matched raw `(lineCm1, pixel, step)` triples without mutating peak positions.
 */
export function matchScanPeaksToLinesAffine(
  scans: readonly CalibrationScanPeaksInput[],
  linesFile: CalibrationLinesFile,
  model: OpticalCalModelLike,
  options: {
    xMinPix: number;
    xMaxPix: number;
    edgeMargin?: number;
    tolPx?: number;
    manualWnOffset?: number | null;
    manualWnScale?: number | null;
  },
): AffineLineMatchResult {
  const { xMinPix, xMaxPix } = options;
  const ccdSpan = Math.max(64, xMaxPix - xMinPix);
  const ccdMid = 0.5 * (xMinPix + xMaxPix);
  const edgeMargin = options.edgeMargin ?? Math.max(8, Math.round(ccdSpan * 0.008));
  const tolPx =
    options.tolPx !== undefined && Number.isFinite(options.tolPx) && options.tolPx > 0
      ? options.tolPx
      : 8;
  const maxOffsetPx = ccdSpan * 0.38;

  const defaultDiagnostics: AffineLineMatchDiagnostics = {
    pixelScale: 1,
    pixelOffset: 0,
    rangeOffsetSlope: 0,
    rangeScaleSlope: 0,
    wnScale: 1,
    wnOffset: 0,
    alignmentMode: 'identity',
  };

  if (scans.length === 0 || linesFile.lines.length === 0) {
    return { pairs: [], diagnostics: defaultDiagnostics };
  }

  // Sweep wavenumber midpoint and half-span for range-wide squash/stretch modeling
  let wnMin = Infinity;
  let wnMax = -Infinity;
  for (const sc of scans) {
    if (Number.isFinite(sc.centerWn)) {
      if (sc.centerWn < wnMin) wnMin = sc.centerWn;
      if (sc.centerWn > wnMax) wnMax = sc.centerWn;
    }
  }
  const wnMid = Number.isFinite(wnMin) && Number.isFinite(wnMax) ? 0.5 * (wnMin + wnMax) : 0;
  const wnHalfSpan =
    Number.isFinite(wnMin) && Number.isFinite(wnMax) && wnMax > wnMin
      ? 0.5 * (wnMax - wnMin)
      : 1000;

  interface PrecomputedPeak {
    pixel: number;
    intensity: number;
    obsWn: number;
    weight: number;
  }

  interface PrecomputedLine {
    lineCm1: number;
    predPx: number;
  }

  interface PrecomputedScan {
    step: number;
    centerWn: number;
    u: number;
    peaks: PrecomputedPeak[];
    lines: PrecomputedLine[];
    scanWnLo: number;
    scanWnHi: number;
    scanWnSpan: number;
  }

  const preScans: PrecomputedScan[] = [];
  const scanWnSpans: number[] = [];

  for (const sc of scans) {
    if (!Number.isFinite(sc.step)) continue;
    const wnAtLo = computeAbsWavenumberAtPixel(xMinPix, sc.step, model);
    const wnAtHi = computeAbsWavenumberAtPixel(xMaxPix, sc.step, model);
    if (!Number.isFinite(wnAtLo) || !Number.isFinite(wnAtHi)) continue;
    const scanWnLo = Math.min(wnAtLo, wnAtHi);
    const scanWnHi = Math.max(wnAtLo, wnAtHi);
    const scanWnSpan = Math.max(10, scanWnHi - scanWnLo);
    scanWnSpans.push(scanWnSpan);

    // Keep top 18 strongest interior peaks per scan to prevent noise spikes from flooding voting
    const sortedPeaks = [...sc.peaks]
      .filter((pk) => pk.pixel >= xMinPix + edgeMargin * 0.5 && pk.pixel <= xMaxPix - edgeMargin * 0.5)
      .sort((a, b) => b.intensity - a.intensity)
      .slice(0, 18)
      .sort((a, b) => a.pixel - b.pixel);

    const peaks: PrecomputedPeak[] = [];
    for (const pk of sortedPeaks) {
      const obsWn = computeAbsWavenumberAtPixel(pk.pixel, sc.step, model);
      if (!Number.isFinite(obsWn)) continue;
      peaks.push({
        pixel: pk.pixel,
        intensity: pk.intensity,
        obsWn,
        weight: Math.log1p(Math.max(1, pk.intensity)),
      });
    }
    if (peaks.length === 0) continue;

    // Predict pixel locations of .lns lines within an expanded window around the CCD
    const expandedPxLo = xMinPix - maxOffsetPx;
    const expandedPxHi = xMaxPix + maxOffsetPx;
    const expandedWnMargin = Math.max(250, scanWnSpan * 0.75);
    const lines: PrecomputedLine[] = [];
    for (const entry of linesFile.lines) {
      if (
        entry.wavenumberCm1 < scanWnLo - expandedWnMargin ||
        entry.wavenumberCm1 > scanWnHi + expandedWnMargin
      ) {
        continue;
      }
      const predPx = solvePixelForAbsWavenumber(entry.wavenumberCm1, sc.step, model);
      if (Number.isFinite(predPx) && predPx >= expandedPxLo && predPx <= expandedPxHi) {
        lines.push({ lineCm1: entry.wavenumberCm1, predPx });
      }
    }
    if (lines.length === 0) continue;

    const u = wnMax > wnMin ? (sc.centerWn - wnMid) / wnHalfSpan : 0;
    preScans.push({
      step: sc.step,
      centerWn: sc.centerWn,
      u,
      peaks,
      lines,
      scanWnLo,
      scanWnHi,
      scanWnSpan,
    });
  }

  if (preScans.length === 0) {
    return { pairs: [], diagnostics: defaultDiagnostics };
  }

  scanWnSpans.sort((a, b) => a - b);
  const medianScanWnSpan = scanWnSpans[Math.floor(scanWnSpans.length / 2)] ?? 500;
  const maxOffsetWn = Math.max(150, medianScanWnSpan * 0.45);

  interface MatchedEdge {
    lineCm1: number;
    pixel: number;
    step: number;
    predPx: number;
    obsWn: number;
    u: number;
    residPx: number;
  }

  interface MatchEval {
    matches: MatchedEdge[];
    score: number;
    rmsPx: number;
  }

  const innerLo = xMinPix + edgeMargin * 0.5;
  const innerHi = xMaxPix - edgeMargin * 0.5;

  const evaluateWarp = (
    predictObsPx: (scan: PrecomputedScan, line: PrecomputedLine) => number,
    matchTolPx: number,
    identityPenalty: number,
  ): MatchEval => {
    const matches: MatchedEdge[] = [];
    let sumSq = 0;

    for (const sc of preScans) {
      const candidates: Array<{
        lineIdx: number;
        peakIdx: number;
        dist: number;
        wPx: number;
      }> = [];

      for (let li = 0; li < sc.lines.length; li++) {
        const line = sc.lines[li];
        const wPx = predictObsPx(sc, line);
        if (!Number.isFinite(wPx) || wPx < innerLo - matchTolPx || wPx > innerHi + matchTolPx) {
          continue;
        }
        for (let pi = 0; pi < sc.peaks.length; pi++) {
          const dist = Math.abs(sc.peaks[pi].pixel - wPx);
          if (dist <= matchTolPx) {
            candidates.push({ lineIdx: li, peakIdx: pi, dist, wPx });
          }
        }
      }

      if (candidates.length === 0) continue;
      candidates.sort((a, b) => a.dist - b.dist);

      const usedLines = new Uint8Array(sc.lines.length);
      const usedPeaks = new Uint8Array(sc.peaks.length);
      for (const cand of candidates) {
        if (usedLines[cand.lineIdx] || usedPeaks[cand.peakIdx]) continue;
        usedLines[cand.lineIdx] = 1;
        usedPeaks[cand.peakIdx] = 1;
        const line = sc.lines[cand.lineIdx];
        const pk = sc.peaks[cand.peakIdx];
        const resid = pk.pixel - cand.wPx;
        sumSq += resid * resid;
        matches.push({
          lineCm1: line.lineCm1,
          pixel: pk.pixel,
          step: sc.step,
          predPx: line.predPx,
          obsWn: pk.obsWn,
          u: sc.u,
          residPx: resid,
        });
      }
    }

    const n = matches.length;
    const rmsPx = n > 0 ? Math.sqrt(sumSq / n) : Infinity;
    const score =
      n * 100 - (sumSq / Math.max(1, matchTolPx * matchTolPx)) * 8 - identityPenalty;
    return { matches, score, rmsPx };
  };

  // Weighted/trimmed 1D linear regression y = slope * x + intercept
  const fitLine1D = (xs: number[], ys: number[]): { slope: number; intercept: number } | null => {
    const n = xs.length;
    if (n < 2) return null;
    let sumX = 0;
    let sumY = 0;
    let sumXX = 0;
    let sumXY = 0;
    for (let i = 0; i < n; i++) {
      sumX += xs[i];
      sumY += ys[i];
      sumXX += xs[i] * xs[i];
      sumXY += xs[i] * ys[i];
    }
    const denom = n * sumXX - sumX * sumX;
    if (!Number.isFinite(denom) || Math.abs(denom) < 1e-12) return null;
    const slope = (n * sumXY - sumX * sumY) / denom;
    const intercept = (sumY - slope * sumX) / n;
    if (!Number.isFinite(slope) || !Number.isFinite(intercept)) return null;
    return { slope, intercept };
  };

  const predictFromWnAffine = (a: number, b: number) => (sc: PrecomputedScan, line: PrecomputedLine) => {
    const targetObsWn = wnMid + a * (line.lineCm1 - wnMid) + b;
    return solvePixelForAbsWavenumber(targetObsWn, sc.step, model);
  };

  // Manual override shortcut: directly apply user-specified offset (cm^-1) and scale factor
  const hasManualOffset =
    options.manualWnOffset !== undefined &&
    options.manualWnOffset !== null &&
    Number.isFinite(options.manualWnOffset);
  const hasManualScale =
    options.manualWnScale !== undefined &&
    options.manualWnScale !== null &&
    Number.isFinite(options.manualWnScale) &&
    options.manualWnScale > 0;
  if (hasManualOffset || hasManualScale) {
    const manualA = hasManualScale ? options.manualWnScale! : 1;
    const manualB = hasManualOffset ? options.manualWnOffset! : 0;
    const manualEval = evaluateWarp(predictFromWnAffine(manualA, manualB), tolPx, 0);
    let pxScale = 1;
    let pxOffset = 0;
    if (manualEval.matches.length >= 3) {
      const pxFit = fitLine1D(
        manualEval.matches.map((m) => m.predPx - ccdMid),
        manualEval.matches.map((m) => m.pixel - ccdMid),
      );
      if (pxFit) {
        pxScale = pxFit.slope;
        pxOffset = pxFit.intercept;
      }
    }
    return {
      pairs: manualEval.matches.map((m) => ({
        lineCm1: m.lineCm1,
        pixel: m.pixel,
        step: m.step,
      })),
      diagnostics: {
        pixelScale: pxScale,
        pixelOffset: pxOffset,
        rangeOffsetSlope: 0,
        rangeScaleSlope: 0,
        wnScale: manualA,
        wnOffset: manualB,
        alignmentMode: 'wavenumberAffine',
      },
    };
  }

  // 1. Identity baseline (a = 1, b = 0, s = 1, d = 0)
  const identityEval = evaluateWarp((_sc, line) => line.predPx, tolPx, 0);

  // 2. Family A: Global Wavenumber-Space Affine Warp: obsWn = wnMid + a * (lineCm1 - wnMid) + b
  const wnCandidates: Array<{ a: number; b: number }> = [{ a: 1, b: 0 }];

  // 2a. Pure wavenumber offset histogram (a = 1)
  const wnOffsetBins = new Map<number, { count: number; sum: number }>();
  for (const sc of preScans) {
    for (const line of sc.lines) {
      for (const pk of sc.peaks) {
        const diff = pk.obsWn - line.lineCm1;
        if (Math.abs(diff) > maxOffsetWn) continue;
        const bin = Math.round(diff / 2.0);
        for (let db = -1; db <= 1; db++) {
          const k = bin + db;
          const prev = wnOffsetBins.get(k);
          if (prev) {
            prev.count += 1;
            prev.sum += diff;
          } else {
            wnOffsetBins.set(k, { count: 1, sum: diff });
          }
        }
      }
    }
  }
  const topWnOffsets = Array.from(wnOffsetBins.values())
    .sort((x, y) => y.count - x.count)
    .slice(0, 12);
  for (const bin of topWnOffsets) {
    wnCandidates.push({ a: 1, b: bin.sum / bin.count });
  }

  // 2b. Pairwise wavenumber (a, b) accumulator (within-scan AND cross-scan for range-wide squash/stretch)
  const wnPairBins = new Map<string, { score: number; sumA: number; sumB: number; count: number }>();
  const addWnPairVote = (a: number, b: number, weight: number) => {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return;
    if (a < 0.8 || a > 1.25 || Math.abs(b) > maxOffsetWn) return;
    const aBin = Math.round((a - 1) / 0.0025);
    const bBin = Math.round(b / 3.0);
    const key = `${aBin}:${bBin}`;
    const prev = wnPairBins.get(key);
    if (prev) {
      prev.score += weight;
      prev.sumA += a;
      prev.sumB += b;
      prev.count += 1;
    } else {
      wnPairBins.set(key, { score: weight, sumA: a, sumB: b, count: 1 });
    }
  };

  // Within-scan wavenumber pairs
  for (const sc of preScans) {
    if (sc.peaks.length < 2 || sc.lines.length < 2) continue;
    const topPks = sc.peaks.slice(0, 10);
    for (let i = 0; i < sc.lines.length; i++) {
      for (let j = i + 1; j < sc.lines.length; j++) {
        const l1 = sc.lines[i].lineCm1;
        const l2 = sc.lines[j].lineCm1;
        const dl = l2 - l1;
        if (Math.abs(dl) < 25) continue;
        for (let p = 0; p < topPks.length; p++) {
          for (let q = p + 1; q < topPks.length; q++) {
            const o1 = topPks[p].obsWn;
            const o2 = topPks[q].obsWn;
            // Respect ordering (either both ascending or both descending)
            const aAsc = (o2 - o1) / dl;
            if (aAsc >= 0.8 && aAsc <= 1.25) {
              const bAsc = 0.5 * (o1 - wnMid - aAsc * (l1 - wnMid) + (o2 - wnMid - aAsc * (l2 - wnMid)));
              addWnPairVote(aAsc, bAsc, 1);
            }
            const aDesc = (o1 - o2) / dl;
            if (aDesc >= 0.8 && aDesc <= 1.25) {
              const bDesc =
                0.5 * (o2 - wnMid - aDesc * (l1 - wnMid) + (o1 - wnMid - aDesc * (l2 - wnMid)));
              addWnPairVote(aDesc, bDesc, 1);
            }
          }
        }
      }
    }
  }

  // Cross-scan wavenumber pairs (captures range-wide squash/stretch even with 1 peak per scan)
  const sampledObs: Array<{ obsWn: number; linesNear: number[] }> = [];
  const stride = Math.max(1, Math.floor(preScans.length / 18));
  for (let idx = 0; idx < preScans.length; idx += stride) {
    const sc = preScans[idx];
    const strongest = [...sc.peaks].sort((x, y) => y.intensity - x.intensity).slice(0, 2);
    const nearbyLines = sc.lines.map((l) => l.lineCm1);
    for (const pk of strongest) {
      sampledObs.push({ obsWn: pk.obsWn, linesNear: nearbyLines });
    }
  }
  for (let i = 0; i < sampledObs.length; i++) {
    for (let j = i + 1; j < sampledObs.length; j++) {
      const o1 = sampledObs[i].obsWn;
      const o2 = sampledObs[j].obsWn;
      if (Math.abs(o2 - o1) < 120) continue;
      for (const l1 of sampledObs[i].linesNear) {
        if (Math.abs(o1 - l1) > maxOffsetWn) continue;
        for (const l2 of sampledObs[j].linesNear) {
          if (Math.abs(o2 - l2) > maxOffsetWn) continue;
          const dl = l2 - l1;
          if (Math.abs(dl) < 120) continue;
          const a = (o2 - o1) / dl;
          if (a < 0.85 || a > 1.18) continue;
          const b = 0.5 * (o1 - wnMid - a * (l1 - wnMid) + (o2 - wnMid - a * (l2 - wnMid)));
          addWnPairVote(a, b, 1);
        }
      }
    }
  }

  const topWnPairs = Array.from(wnPairBins.values())
    .sort((x, y) => y.score - x.score)
    .slice(0, 24);
  for (const bin of topWnPairs) {
    wnCandidates.push({ a: bin.sumA / bin.count, b: bin.sumB / bin.count });
  }

  let bestWnA = 1;
  let bestWnB = 0;
  let bestWnEval = identityEval;
  for (const cand of wnCandidates) {
    const penalty = Math.abs(cand.a - 1) * 30 + Math.abs(cand.b) * 0.02;
    const ev = evaluateWarp(predictFromWnAffine(cand.a, cand.b), tolPx, penalty);
    if (ev.score > bestWnEval.score) {
      bestWnEval = ev;
      bestWnA = cand.a;
      bestWnB = cand.b;
    }
  }

  // Refine winning wavenumber affine transform via 3 iterations of OLS
  for (let iter = 0; iter < 3; iter++) {
    if (bestWnEval.matches.length < 3) break;
    const xs = bestWnEval.matches.map((m) => m.lineCm1 - wnMid);
    const ys = bestWnEval.matches.map((m) => m.obsWn - wnMid);
    const fit = fitLine1D(xs, ys);
    if (!fit || fit.slope < 0.78 || fit.slope > 1.28 || Math.abs(fit.intercept) > maxOffsetWn * 1.2) {
      break;
    }
    const penalty = Math.abs(fit.slope - 1) * 30 + Math.abs(fit.intercept) * 0.02;
    const ev = evaluateWarp(predictFromWnAffine(fit.slope, fit.intercept), tolPx, penalty);
    if (ev.score >= bestWnEval.score - 0.5) {
      bestWnA = fit.slope;
      bestWnB = fit.intercept;
      bestWnEval = ev;
    } else {
      break;
    }
  }

  // 3. Family B: Global CCD Pixel-Space Affine Warp: obsPx = ccdMid + s * (predPx - ccdMid) + d
  const pxCandidates: Array<{ s: number; d: number }> = [{ s: 1, d: 0 }];

  // 3a. Pure pixel offset histogram (s = 1)
  const pxOffsetBins = new Map<number, { count: number; sum: number }>();
  for (const sc of preScans) {
    for (const line of sc.lines) {
      for (const pk of sc.peaks) {
        const diff = pk.pixel - line.predPx;
        if (Math.abs(diff) > maxOffsetPx) continue;
        const bin = Math.round(diff / 3.0);
        for (let db = -1; db <= 1; db++) {
          const k = bin + db;
          const prev = pxOffsetBins.get(k);
          if (prev) {
            prev.count += 1;
            prev.sum += diff;
          } else {
            pxOffsetBins.set(k, { count: 1, sum: diff });
          }
        }
      }
    }
  }
  const topPxOffsets = Array.from(pxOffsetBins.values())
    .sort((x, y) => y.count - x.count)
    .slice(0, 12);
  for (const bin of topPxOffsets) {
    pxCandidates.push({ s: 1, d: bin.sum / bin.count });
  }

  // 3b. Pairwise CCD pixel (s, d) accumulator (captures per-CCD squash/stretch + offset)
  const pxPairBins = new Map<string, { score: number; sumS: number; sumD: number; count: number }>();
  for (const sc of preScans) {
    if (sc.peaks.length < 2 || sc.lines.length < 2) continue;
    const topPks = sc.peaks.slice(0, 10);
    for (let i = 0; i < sc.lines.length; i++) {
      for (let j = i + 1; j < sc.lines.length; j++) {
        const l1 = sc.lines[i].predPx;
        const l2 = sc.lines[j].predPx;
        const dl = l2 - l1;
        if (Math.abs(dl) < 35) continue;
        for (let p = 0; p < topPks.length; p++) {
          for (let q = p + 1; q < topPks.length; q++) {
            const p1 = topPks[p].pixel;
            const p2 = topPks[q].pixel;
            const dp = dl > 0 ? p2 - p1 : p1 - p2;
            const s = dp / Math.abs(dl);
            if (s < 0.65 || s > 1.45) continue;
            const pa = dl > 0 ? p1 : p2;
            const pb = dl > 0 ? p2 : p1;
            const d = 0.5 * (pa - ccdMid - s * (l1 - ccdMid) + (pb - ccdMid - s * (l2 - ccdMid)));
            if (Math.abs(d) > maxOffsetPx) continue;
            const sBin = Math.round(s / 0.015);
            const dBin = Math.round(d / 4.0);
            const key = `${sBin}:${dBin}`;
            const prev = pxPairBins.get(key);
            if (prev) {
              prev.score += 1;
              prev.sumS += s;
              prev.sumD += d;
              prev.count += 1;
            } else {
              pxPairBins.set(key, { score: 1, sumS: s, sumD: d, count: 1 });
            }
          }
        }
      }
    }
  }
  const topPxPairs = Array.from(pxPairBins.values())
    .sort((x, y) => y.score - x.score)
    .slice(0, 24);
  for (const bin of topPxPairs) {
    pxCandidates.push({ s: bin.sumS / bin.count, d: bin.sumD / bin.count });
  }

  const predictFromPxAffine = (s: number, d: number) => (_sc: PrecomputedScan, line: PrecomputedLine) =>
    ccdMid + s * (line.predPx - ccdMid) + d;

  let bestPxS = 1;
  let bestPxD = 0;
  let bestPxEval = identityEval;
  for (const cand of pxCandidates) {
    const penalty = Math.abs(cand.s - 1) * 4 + Math.abs(cand.d) * 0.02;
    const ev = evaluateWarp(predictFromPxAffine(cand.s, cand.d), tolPx, penalty);
    if (ev.score > bestPxEval.score) {
      bestPxEval = ev;
      bestPxS = cand.s;
      bestPxD = cand.d;
    }
  }

  // Refine winning pixel affine transform via 3 iterations of OLS
  for (let iter = 0; iter < 3; iter++) {
    if (bestPxEval.matches.length < 3) break;
    const xs = bestPxEval.matches.map((m) => m.predPx - ccdMid);
    const ys = bestPxEval.matches.map((m) => m.pixel - ccdMid);
    const fit = fitLine1D(xs, ys);
    if (!fit || fit.slope < 0.65 || fit.slope > 1.45 || Math.abs(fit.intercept) > maxOffsetPx * 1.2) {
      break;
    }
    const penalty = Math.abs(fit.slope - 1) * 4 + Math.abs(fit.intercept) * 0.02;
    const ev = evaluateWarp(predictFromPxAffine(fit.slope, fit.intercept), tolPx, penalty);
    if (ev.score >= bestPxEval.score - 0.5) {
      bestPxS = fit.slope;
      bestPxD = fit.intercept;
      bestPxEval = ev;
    } else {
      break;
    }
  }

  // 4. Pick the overall winner across Identity, Wavenumber Affine, and Pixel Affine
  let winnerEval = identityEval;
  let alignmentMode: AffineLineMatchDiagnostics['alignmentMode'] = 'identity';
  if (bestWnEval.score > winnerEval.score) {
    winnerEval = bestWnEval;
    alignmentMode = 'wavenumberAffine';
  }
  if (bestPxEval.score > winnerEval.score) {
    winnerEval = bestPxEval;
    alignmentMode = 'pixelAffine';
  }

  // 5. Optional 4-parameter bilinear polish: obsPx - ccdMid = d0 + d1*u + (s0 + s1*u)*(predPx - ccdMid)
  //    Simultaneously handles combined uniform offset + CCD squash/stretch + sweep-range squash/stretch.
  let finalD0 = alignmentMode === 'pixelAffine' ? bestPxD : 0;
  let finalD1 = 0;
  let finalS0 = alignmentMode === 'pixelAffine' ? bestPxS : 1;
  let finalS1 = 0;

  const distinctU = new Set(winnerEval.matches.map((m) => m.u.toFixed(3)));
  if (winnerEval.matches.length >= 12 && distinctU.size >= 3) {
    let currentBilinear = winnerEval;
    for (let iter = 0; iter < 2; iter++) {
      const mList = currentBilinear.matches;
      const ATA = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
      const ATb = [0, 0, 0, 0];
      for (const m of mList) {
        const dp = m.predPx - ccdMid;
        const y = m.pixel - ccdMid;
        const f = [1, m.u, dp, m.u * dp];
        for (let a = 0; a < 4; a++) {
          ATb[a] += f[a] * y;
          for (let b = 0; b < 4; b++) {
            ATA[a][b] += f[a] * f[b];
          }
        }
      }
      // Small ridge regularization for numerical stability
      ATA[1][1] += 1e-4;
      ATA[3][3] += 1e-4;
      const coeff = solveLinearSystem(ATA, ATb);
      if (!coeff) break;
      const [d0, d1, s0, s1] = coeff;
      if (
        !Number.isFinite(d0) ||
        !Number.isFinite(d1) ||
        !Number.isFinite(s0) ||
        !Number.isFinite(s1) ||
        s0 < 0.65 ||
        s0 > 1.45 ||
        Math.abs(s1) > 0.35 ||
        Math.abs(d0) > maxOffsetPx * 1.2 ||
        Math.abs(d1) > maxOffsetPx * 1.2
      ) {
        break;
      }
      const penalty =
        Math.abs(s0 - 1) * 4 +
        Math.abs(s1) * 8 +
        Math.abs(d0) * 0.02 +
        Math.abs(d1) * 0.04;
      const ev = evaluateWarp(
        (sc, line) => ccdMid + d0 + d1 * sc.u + (s0 + s1 * sc.u) * (line.predPx - ccdMid),
        tolPx,
        penalty,
      );
      if (ev.score > currentBilinear.score + 5) {
        currentBilinear = ev;
        finalD0 = d0;
        finalD1 = d1;
        finalS0 = s0;
        finalS1 = s1;
        alignmentMode = 'bilinear';
      } else {
        break;
      }
    }
    winnerEval = currentBilinear;
  }

  // Compute summary pixel & wavenumber diagnostics from the final winning matches
  let diagWnScale = bestWnA;
  let diagWnOffset = bestWnB;
  if (winnerEval.matches.length >= 3) {
    const wnFit = fitLine1D(
      winnerEval.matches.map((m) => m.lineCm1 - wnMid),
      winnerEval.matches.map((m) => m.obsWn - wnMid),
    );
    if (wnFit) {
      diagWnScale = wnFit.slope;
      diagWnOffset = wnFit.intercept;
    }
    if (alignmentMode !== 'bilinear') {
      const pxFit = fitLine1D(
        winnerEval.matches.map((m) => m.predPx - ccdMid),
        winnerEval.matches.map((m) => m.pixel - ccdMid),
      );
      if (pxFit) {
        finalS0 = pxFit.slope;
        finalD0 = pxFit.intercept;
      }
    }
  }

  return {
    pairs: winnerEval.matches.map((m) => ({
      lineCm1: m.lineCm1,
      pixel: m.pixel,
      step: m.step,
    })),
    diagnostics: {
      pixelScale: finalS0,
      pixelOffset: finalD0,
      rangeOffsetSlope: finalD1,
      rangeScaleSlope: finalS1,
      wnScale: diagWnScale,
      wnOffset: diagWnOffset,
      alignmentMode,
    },
  };
}

const cachedWdfCalibrationScans = new WeakMap<
  WdfFile,
  Array<{ index: number; centerWn: number; hardwareStep: number | null; peaks: DetectedScanPeak[] }>
>();

function extractWdfCalibrationScans(
  wdf: WdfFile,
): Array<{ index: number; centerWn: number; hardwareStep: number | null; peaks: DetectedScanPeak[] }> {
  const existing = cachedWdfCalibrationScans.get(wdf);
  if (existing) return existing;
  if (!wdf.xAxis || wdf.xAxis.values.length < 16) return [];

  const centerOrigin = wdf.origins.find(
    (o) =>
      /^CenterWaveNo/i.test(o.label) ||
      (o.dataType === WdfDataType.Spectral && o.units === WdfDataUnits.Wavenumber),
  );
  if (!centerOrigin) return [];

  const collectOrigin = wdf.origins.find((o) => /^CollectType/i.test(o.label));
  const hasType1 = Boolean(
    collectOrigin && collectOrigin.values.some((v) => Number(v) === 1),
  );

  const hwSteps = resolveWdfScanHardwareSteps(wdf);
  const xVals = wdf.xAxis.values;
  const scans: Array<{
    index: number;
    centerWn: number;
    hardwareStep: number | null;
    peaks: DetectedScanPeak[];
  }> = [];
  const totalSpectra = Math.min(wdf.header.spectraCollected, centerOrigin.values.length);
  for (let s = 0; s < totalSpectra; s++) {
    const cwn = Number(centerOrigin.values[s]);
    if (!Number.isFinite(cwn) || cwn <= 0) continue;
    if (hasType1 && collectOrigin && Number(collectOrigin.values[s]) === 0) continue;
    const y = getSpectrum(wdf, s);
    const peaks = detectCalibrationScanPeaks(y, xVals);
    if (peaks.length > 0) {
      scans.push({ index: s, centerWn: cwn, hardwareStep: hwSteps.get(s) ?? null, peaks });
    }
  }
  cachedWdfCalibrationScans.set(wdf, scans);
  return scans;
}

/**
 * Evaluate the Search Range, Offset (cm^-1), and Scale Factor used to match `.lns` lines
 * against the detected emission peaks in a calibration WDF under a given optical model.
 */
export function analyzeWdfPeakLineMatch(
  wdf: WdfFile,
  linesFile: CalibrationLinesFile,
  model: OpticalCalModelLike,
  options?: PeakLineMatchOptions,
): { pairs: Array<{ lineCm1: number; pixel: number; step: number }>; summary: PeakLineMatchSummary } | null {
  if (!wdf.xAxis || wdf.xAxis.values.length < 16) return null;
  const scans = extractWdfCalibrationScans(wdf);
  if (scans.length === 0) return null;

  const xVals = wdf.xAxis.values;
  const xMinPix = xVals[0];
  const xMaxPix = xVals[xVals.length - 1];
  const edgeMargin = Math.max(8, Math.round(xVals.length * 0.008));
  const searchRangePx =
    options?.searchRangePx !== undefined &&
    Number.isFinite(options.searchRangePx) &&
    options.searchRangePx > 0
      ? options.searchRangePx
      : 8;

  const scanInputs: CalibrationScanPeaksInput[] = [];
  for (const sc of scans) {
    const step =
      sc.hardwareStep !== null
        ? sc.hardwareStep
        : Math.round(solveMotorStepForCenterWavenumber(sc.centerWn, model));
    if (!Number.isFinite(step)) continue;
    scanInputs.push({ centerWn: sc.centerWn, step, peaks: sc.peaks });
  }
  if (scanInputs.length === 0) return null;

  const hasManual = Boolean(
    (options?.searchRangePx !== undefined &&
      Number.isFinite(options.searchRangePx) &&
      Math.abs(options.searchRangePx - 8) > 1e-6) ||
      (options?.offsetCm1 !== undefined && options.offsetCm1 !== null && Number.isFinite(options.offsetCm1)) ||
      (options?.scaleFactor !== undefined && options.scaleFactor !== null && Number.isFinite(options.scaleFactor)),
  );

  const result = matchScanPeaksToLinesAffine(scanInputs, linesFile, model, {
    xMinPix,
    xMaxPix,
    edgeMargin,
    tolPx: searchRangePx,
    manualWnOffset: options?.offsetCm1 ?? null,
    manualWnScale: options?.scaleFactor ?? null,
  });

  const uniqueSteps = new Set(result.pairs.map((p) => p.step));
  return {
    pairs: result.pairs,
    summary: {
      searchRangePx,
      offsetCm1: result.diagnostics.wnOffset,
      scaleFactor: result.diagnostics.wnScale,
      pixelOffset: result.diagnostics.pixelOffset,
      pixelScale: result.diagnostics.pixelScale,
      matchedPeaks: result.pairs.length,
      scansUsed: uniqueSteps.size,
      alignmentMode: result.diagnostics.alignmentMode,
      isManualOverride: hasManual,
    },
  };
}

/**
 * Build a full Renishaw `GratingCalInfo` purely from the raw CCD scans inside a
 * `*_GratingCalData.wdf` (or `CalData.wdf` / `Calibration Data.wdf` / `CalibrationData.wdf`)
 * file and the expected emission peak positions in a `.lns` file,
 * using sub-pixel peak detection and damped Levenberg-Marquardt Czerny-Turner optimization.
 *
 * Supports both `'unweighted'` (standard cm^-1 SSE, matching WiRE) and `'weighted'`
 * (independently toggleable `Y` peak-count balancing and `X` spectral-range line-density balancing).
 */
export function buildCalInfoFromWdfScansAndLines(
  wdf: WdfFile,
  linesFile: CalibrationLinesFile,
  options?: {
    wdfFileName?: string;
    instrumentSerial?: string | null;
    cameraSerial?: string | null;
    weighting?: 'unweighted' | 'weighted';
    weightingAxes?: CalibrationWeightingAxes;
    peakMatch?: PeakLineMatchOptions;
  },
): BuiltGratingCalInfoResult {
  if (linesFile.lines.length === 0) {
    throw new Error('No enabled calibration lines remain in the selected .lns file.');
  }
  if (!wdf.xAxis || wdf.xAxis.values.length < 16) {
    throw new Error('WDF file does not contain a valid CCD pixel X-axis for grating calibration.');
  }

  const centerOrigin = wdf.origins.find(
    (o) =>
      /^CenterWaveNo/i.test(o.label) ||
      (o.dataType === WdfDataType.Spectral && o.units === WdfDataUnits.Wavenumber),
  );
  if (!centerOrigin) {
    throw new Error('WDF file has no CenterWaveNo. origin list needed to build grating calibration.');
  }

  const xVals = wdf.xAxis.values;
  const xMinPix = xVals[0];
  const xMaxPix = xVals[xVals.length - 1];
  const edgeMargin = Math.max(8, Math.round(xVals.length * 0.008));

  const scans = extractWdfCalibrationScans(wdf);

  if (scans.length < 2) {
    throw new Error('Not enough calibration sweep scans with detected peaks to build CalInfo.');
  }

  const wdfFileName = options?.wdfFileName || 'GratingCalData.wdf';
  const builtFileName = deriveBuiltCalInfoFileName(wdfFileName);
  const meta = extractCalMetadataFromWdf(wdf, wdfFileName, linesFile, {
    instrumentSerial: options?.instrumentSerial,
    cameraSerial: options?.cameraSerial,
  });

  const isWideCcd = xMaxPix > 600;
  const centrePixel = isWideCcd ? 517 : Math.round((xMinPix + xMaxPix) / 2);
  const pixelWidthMm = isWideCcd ? 0.026 : 0.025;
  const grooveDensity = meta.grooveDensity;
  const spectralOrder = meta.spectralOrder;

  const embeddedWara = readEmbeddedWaraParams(wdf);
  const motorStepSizeStepsPerDeg = embeddedWara?.motorStepSizeStepsPerDeg ?? -1316;

  // Parameter vector: [zeroOffsetDeg, includedAngleDeg, focalLengthMm, focalLengthCorrection, c0, c1, c2, c3, c4, c5]
  const makeModel = (p: number[]) => ({
    grooveDensity,
    spectralOrder,
    zeroOffsetDeg: p[0],
    motorStepSizeStepsPerDeg,
    includedAngleDeg: p[1],
    focalLengthMm: p[2],
    focalLengthCorrection: p[3],
    lensCorrection: [p[4], p[5], p[6], p[7], p[8], p[9]] as [
      number,
      number,
      number,
      number,
      number,
      number,
    ],
    inferredCentrePixel: centrePixel,
    inferredPixelWidthMm: pixelWidthMm,
  });

  const matchScanPeaksToLines = (
    params: number[],
    tolPx: number,
  ): Array<{ lineCm1: number; pixel: number; step: number }> => {
    const model = makeModel(params);
    const matched: Array<{ lineCm1: number; pixel: number; step: number }> = [];

    const hasHardwareSteps = scans.some((sc) => sc.hardwareStep !== null);
    for (const sc of scans) {
      const step =
        sc.hardwareStep !== null
          ? sc.hardwareStep
          : Math.round(solveMotorStepForCenterWavenumber(sc.centerWn, model));
      if (!Number.isFinite(step)) continue;
      void hasHardwareSteps;
      for (const entry of linesFile.lines) {
        const predPx = solvePixelForAbsWavenumber(entry.wavenumberCm1, step, model);
        if (
          !Number.isFinite(predPx) ||
          predPx < xMinPix + edgeMargin ||
          predPx > xMaxPix - edgeMargin
        ) {
          continue;
        }
        let bestPeak: DetectedScanPeak | null = null;
        let bestDist = tolPx;
        for (const pk of sc.peaks) {
          const d = Math.abs(pk.pixel - predPx);
          if (d < bestDist) {
            bestDist = d;
            bestPeak = pk;
          }
        }
        if (bestPeak) {
          matched.push({
            lineCm1: entry.wavenumberCm1,
            pixel: bestPeak.pixel,
            step,
          });
        }
      }
    }
    return matched;
  };

  // Candidate nominal Renishaw spectrometer geometries (Virsa ~205mm/37.7°, inVia ~250mm/20°, plus embedded WARA if present)
  const initGuesses: number[][] = [];
  if (embeddedWara) {
    initGuesses.push([
      embeddedWara.zeroOffsetDeg,
      embeddedWara.includedAngleDeg,
      embeddedWara.focalLengthMm,
      embeddedWara.focalLengthCorrection,
      ...embeddedWara.lensCorrection,
    ]);
  }
  initGuesses.push(
    [0, 37.7, 205, 0, 0, 1, 0, 0, 0, 0],
    [0, 20.0, 250, 0, 0, 1, 0, 0, 0, 0],
    [0, 37.7, 250, 0, 0, 1, 0, 0, 0, 0],
    [0, 20.0, 205, 0, 0, 1, 0, 0, 0, 0],
  );

  const filterInlierPairs = (
    rawPairs: Array<{ lineCm1: number; pixel: number; step: number }>,
    candParams: number[],
    minCutoffCm1: number,
    maxCutoffCm1: number,
  ): Array<{ lineCm1: number; pixel: number; step: number }> => {
    if (rawPairs.length < 10) return rawPairs;
    const mod = makeModel(candParams);
    const errs = rawPairs.map((r) =>
      Math.abs(computeAbsWavenumberAtPixel(r.pixel, r.step, mod) - r.lineCm1),
    );
    const finiteSorted = errs.filter((e) => Number.isFinite(e)).sort((a, b) => a - b);
    if (finiteSorted.length === 0) return rawPairs;
    const med = finiteSorted[Math.floor(finiteSorted.length * 0.5)];
    const cutoff = Math.max(minCutoffCm1, Math.min(maxCutoffCm1, med * 3.5 + minCutoffCm1 * 0.5));
    const kept = rawPairs.filter((_, i) => Number.isFinite(errs[i]) && errs[i] <= cutoff);
    return kept.length >= 10 ? kept : rawPairs;
  };

  const requestedSearchRangePx =
    options?.peakMatch?.searchRangePx !== undefined &&
    Number.isFinite(options.peakMatch.searchRangePx) &&
    options.peakMatch.searchRangePx > 0
      ? options.peakMatch.searchRangePx
      : 8;
  const requestedOffsetCm1 =
    options?.peakMatch?.offsetCm1 !== undefined &&
    options.peakMatch.offsetCm1 !== null &&
    Number.isFinite(options.peakMatch.offsetCm1)
      ? options.peakMatch.offsetCm1
      : null;
  const requestedScaleFactor =
    options?.peakMatch?.scaleFactor !== undefined &&
    options.peakMatch.scaleFactor !== null &&
    Number.isFinite(options.peakMatch.scaleFactor) &&
    options.peakMatch.scaleFactor > 0
      ? options.peakMatch.scaleFactor
      : null;
  const hasManualPeakMatch = Boolean(
    (options?.peakMatch?.searchRangePx !== undefined &&
      Number.isFinite(options.peakMatch.searchRangePx) &&
      Math.abs(options.peakMatch.searchRangePx - 8) > 1e-6) ||
      requestedOffsetCm1 !== null ||
      requestedScaleFactor !== null,
  );

  const matchScanPeaksAffineWithDiag = (
    params: number[],
    tolPx: number,
    useManualAffine = false,
  ): AffineLineMatchResult => {
    const model = makeModel(params);
    const scanInputs: CalibrationScanPeaksInput[] = [];
    for (const sc of scans) {
      const step =
        sc.hardwareStep !== null
          ? sc.hardwareStep
          : Math.round(solveMotorStepForCenterWavenumber(sc.centerWn, model));
      if (!Number.isFinite(step)) continue;
      scanInputs.push({ centerWn: sc.centerWn, step, peaks: sc.peaks });
    }
    return matchScanPeaksToLinesAffine(scanInputs, linesFile, model, {
      xMinPix,
      xMaxPix,
      edgeMargin,
      tolPx,
      manualWnOffset: useManualAffine ? requestedOffsetCm1 : null,
      manualWnScale: useManualAffine ? requestedScaleFactor : null,
    });
  };

  const matchScanPeaksAffine = (
    params: number[],
    tolPx: number,
  ): Array<{ lineCm1: number; pixel: number; step: number }> =>
    matchScanPeaksAffineWithDiag(params, tolPx, false).pairs;

  let bestParams = initGuesses[0];
  let bestInitScore = -1;
  let bestInitCount = 0;
  let startsTightlyAligned = false;
  let winningInitMatch: AffineLineMatchResult | null = null;

  for (const guess of initGuesses) {
    const tightPairs =
      requestedOffsetCm1 !== null || requestedScaleFactor !== null
        ? []
        : matchScanPeaksToLines(guess, Math.min(4, requestedSearchRangePx));
    const affineRes = matchScanPeaksAffineWithDiag(
      guess,
      requestedSearchRangePx,
      requestedOffsetCm1 !== null || requestedScaleFactor !== null,
    );
    const affinePairs = affineRes.pairs;
    let tightBonus = 0;
    let isTight = false;
    if (tightPairs.length >= 16 && tightPairs.length >= affinePairs.length * 0.75) {
      const mod = makeModel(guess);
      const errs = tightPairs
        .map((r) => Math.abs(computeAbsWavenumberAtPixel(r.pixel, r.step, mod) - r.lineCm1))
        .filter((e) => Number.isFinite(e))
        .sort((a, b) => a - b);
      const med = errs.length > 0 ? errs[Math.floor(errs.length * 0.5)] : Infinity;
      if (med < 2.0) {
        tightBonus = tightPairs.length * 4;
        isTight = true;
      }
    }
    const distortionPenalty =
      Math.abs(affineRes.diagnostics.pixelScale - 1) * 80 +
      Math.abs(affineRes.diagnostics.pixelOffset) * 0.15;
    const score = tightBonus + affinePairs.length - distortionPenalty;
    if (score > bestInitScore) {
      bestInitScore = score;
      bestInitCount = Math.max(tightPairs.length, affinePairs.length);
      bestParams = [...guess];
      startsTightlyAligned = isTight;
      winningInitMatch = affineRes;
    }
  }

  if (bestInitCount < 8) {
    throw new Error(
      `Only matched ${bestInitCount} peaks between "${wdfFileName}" and "${linesFile.sourceName}". Ensure the .lns file matches this laser and grating.`,
    );
  }

  // High-precision central finite-difference steps spanning 18 orders of magnitude
  const fdSteps = [1e-6, 1e-4, 1e-3, 1e-8, 1e-4, 1e-6, 1e-9, 1e-11, 1e-14, 1e-17];

  const weighting = options?.weighting ?? 'unweighted';
  const effectiveWeightingAxes: CalibrationWeightingAxes | null =
    weighting === 'weighted'
      ? {
          weightX: options?.weightingAxes?.weightX ?? DEFAULT_CALIBRATION_WEIGHTING_AXES.weightX,
          weightY: options?.weightingAxes?.weightY ?? DEFAULT_CALIBRATION_WEIGHTING_AXES.weightY,
        }
      : null;
  const hasActiveWeighting = Boolean(
    effectiveWeightingAxes && (effectiveWeightingAxes.weightX || effectiveWeightingAxes.weightY),
  );
  const hasHardwareSteps = scans.some((sc) => sc.hardwareStep !== null);
  const useManualAffine = requestedOffsetCm1 !== null || requestedScaleFactor !== null;

  const computeBalancedFitWeights = (
    fitPairs: Array<{ lineCm1: number; pixel: number; step: number }>,
  ): number[] | undefined => {
    if (!hasActiveWeighting || !effectiveWeightingAxes) return undefined;
    return computeCalibrationPointWeights(fitPairs, effectiveWeightingAxes);
  };

  interface LmFitOptions {
    weights?: number[];
    fdOverride?: Record<number, number>;
    softPriors?: Record<number, { target: number; weight: number }>;
    relTol?: number;
  }

  /**
   * Diagonal-scaled Levenberg-Marquardt optimizer using central finite differences so parameters
   * ranging from focal length (~200 mm) down to 5th-order lens correction (~1e-15) solve accurately.
   */
  const runLmFit = (
    startParams: number[],
    fitPairs: Array<{ lineCm1: number; pixel: number; step: number }>,
    activeIndices: number[],
    maxIterations = 45,
    fitOpts?: LmFitOptions,
  ): { params: number[]; rms: number } => {
    let p = [...startParams];
    const m = activeIndices.length;
    const weights = fitOpts?.weights;
    const fdOverride = fitOpts?.fdOverride;
    const softPriors = fitOpts?.softPriors;
    const relTol = fitOpts?.relTol ?? 1e-12;
    let lambda = 1e-3;
    const totalWeight = weights
      ? weights.reduce((acc, w) => acc + w, 0)
      : Math.max(1, fitPairs.length);

    const evalObj = (cand: number[]): { obj: number; sse: number } => {
      const mod = makeModel(cand);
      let sse = 0;
      for (let i = 0; i < fitPairs.length; i++) {
        const err =
          computeAbsWavenumberAtPixel(fitPairs[i].pixel, fitPairs[i].step, mod) -
          fitPairs[i].lineCm1;
        if (!Number.isFinite(err)) return { obj: Infinity, sse: Infinity };
        const w = weights ? weights[i] : 1;
        sse += w * err * err;
      }
      let obj = sse;
      if (softPriors) {
        for (const key of Object.keys(softPriors)) {
          const idx = Number(key);
          const pr = softPriors[idx];
          const diff = cand[idx] - pr.target;
          obj += pr.weight * diff * diff;
        }
      }
      return { obj, sse };
    };

    let current = evalObj(p);
    for (let iter = 0; iter < maxIterations; iter++) {
      const JTJ = Array.from({ length: m }, () => new Array<number>(m).fill(0));
      const JTr = new Array<number>(m).fill(0);
      const baseMod = makeModel(p);

      for (let i = 0; i < fitPairs.length; i++) {
        const r = fitPairs[i];
        const f0 = computeAbsWavenumberAtPixel(r.pixel, r.step, baseMod) - r.lineCm1;
        if (!Number.isFinite(f0)) continue;
        const w = weights ? weights[i] : 1;
        const J = new Array<number>(m).fill(0);
        for (let a = 0; a < m; a++) {
          const idx = activeIndices[a];
          const h = fdOverride?.[idx] ?? fdSteps[idx];
          const pPlus = [...p];
          pPlus[idx] += h;
          const pMinus = [...p];
          pMinus[idx] -= h;
          const fPlus = computeAbsWavenumberAtPixel(r.pixel, r.step, makeModel(pPlus)) - r.lineCm1;
          const fMinus = computeAbsWavenumberAtPixel(r.pixel, r.step, makeModel(pMinus)) - r.lineCm1;
          J[a] = Number.isFinite(fPlus) && Number.isFinite(fMinus) ? (fPlus - fMinus) / (2 * h) : 0;
        }
        for (let a = 0; a < m; a++) {
          JTr[a] += w * J[a] * f0;
          for (let b = a; b < m; b++) {
            JTJ[a][b] += w * J[a] * J[b];
          }
        }
      }

      if (softPriors) {
        for (let a = 0; a < m; a++) {
          const pr = softPriors[activeIndices[a]];
          if (pr) {
            JTJ[a][a] += pr.weight;
            JTr[a] += pr.weight * (p[activeIndices[a]] - pr.target);
          }
        }
      }

      // Marquardt diagonal scaling so Jacobian columns across 18 orders of magnitude are well-conditioned
      const colScale = new Array<number>(m).fill(1);
      for (let a = 0; a < m; a++) {
        for (let b = 0; b < a; b++) JTJ[a][b] = JTJ[b][a];
        colScale[a] = Math.sqrt(Math.max(JTJ[a][a], 1e-30));
      }

      const normA = Array.from({ length: m }, (_, a) =>
        Array.from({ length: m }, (_, b) => {
          const val = JTJ[a][b] / (colScale[a] * colScale[b]);
          return a === b ? val + lambda : val;
        }),
      );
      const normB = JTr.map((v, a) => -v / colScale[a]);

      const normDelta = solveLinearSystem(normA, normB);
      if (!normDelta) {
        lambda *= 10;
        continue;
      }

      const nextP = [...p];
      for (let a = 0; a < m; a++) {
        nextP[activeIndices[a]] += normDelta[a] / colScale[a];
      }
      // Keep physical bounds valid during optimization
      if (
        nextP[2] < 40 ||
        nextP[2] > 1000 ||
        nextP[1] < 2 ||
        nextP[1] > 80 ||
        Math.abs(nextP[0]) > 15
      ) {
        lambda *= 10;
        continue;
      }

      const next = evalObj(nextP);
      if (next.obj < current.obj) {
        const relImprove = (current.obj - next.obj) / Math.max(current.obj, 1e-18);
        p = nextP;
        current = next;
        lambda = Math.max(1e-12, lambda * 0.3);
        if (relImprove < relTol) break;
      } else {
        lambda *= 10;
        if (lambda > 1e12) break;
      }
    }

    return { params: p, rms: Math.sqrt(current.sse / Math.max(1e-9, totalWeight)) };
  };

  // Gauge-fixing soft anchors prevent collinear drift along the exact (F <-> c1) and (zeroOffset <-> c0)
  // flat valleys while leaving RMS accuracy untouched (< 0.0001 cm^-1) and matching WiRE physical parameter values.
  const gaugeSoftPriors: Record<number, { target: number; weight: number }> = {
    4: { target: 0, weight: 1e-2 },
    5: { target: 1, weight: 50 },
  };

  const matchWithFallback = (
    candParams: number[],
    directTolPx: number,
    minCutoffCm1: number,
    maxCutoffCm1: number,
    minExpectedCount: number,
  ): Array<{ lineCm1: number; pixel: number; step: number }> => {
    if (useManualAffine) {
      const manualRes = matchScanPeaksAffineWithDiag(candParams, requestedSearchRangePx, true);
      return filterInlierPairs(manualRes.pairs, candParams, minCutoffCm1, maxCutoffCm1);
    }
    const direct = filterInlierPairs(
      matchScanPeaksToLines(candParams, directTolPx),
      candParams,
      minCutoffCm1,
      maxCutoffCm1,
    );
    if (direct.length >= minExpectedCount) {
      return direct;
    }
    const affinePairs = matchScanPeaksAffine(candParams, Math.max(directTolPx, requestedSearchRangePx));
    return filterInlierPairs(affinePairs, candParams, minCutoffCm1, maxCutoffCm1);
  };

  // Renishaw WiRE 6-step staged calibration optimization:
  //   Step 1: Zero Offset for all matched points
  //   Step 2: Add Included Angle
  //   Step 3: Add Focal Length & Focal Correction
  //   Step 4: Add 0th–5th order Lens Correction
  //   Step 5: High-precision Zero Offset
  //   Step 6: All 10 terms simultaneously
  let params = [...bestParams];
  let pairs: Array<{ lineCm1: number; pixel: number; step: number }> =
    winningInitMatch && winningInitMatch.pairs.length >= 8
      ? winningInitMatch.pairs
      : matchScanPeaksAffine(params, requestedSearchRangePx);

  if (pairs.length >= 8) {
    // Step 1: Zero Offset for all matched points
    params = runLmFit(params, pairs, [0], 45).params;

    // Step 2: Offset + Included angle (hold matched pairs steady before focal length is fitted)
    params = runLmFit(params, pairs, [0, 1], 50).params;

    // Step 3: Offset + Included angle + Focal length & Focal correction
    const step3Weights = computeBalancedFitWeights(pairs);
    params = runLmFit(params, pairs, [0, 1, 2, 3], 60, { weights: step3Weights }).params;

    // Now that linear optical geometry has converged (~0.5 cm^-1), re-match and remove false peak pairs
    pairs = matchWithFallback(
      params,
      Math.max(5, Math.min(requestedSearchRangePx, 10)),
      1.5,
      5.0,
      Math.max(14, pairs.length * 0.75),
    );
    // Polish Step 3 on cleaned inliers so Step 4 lens polynomial starts from a clean baseline
    if (pairs.length >= 12) {
      const step3CleanWeights = computeBalancedFitWeights(pairs);
      params = runLmFit(params, pairs, [0, 1, 2, 3], 40, { weights: step3CleanWeights }).params;
    }
  }

  if (pairs.length >= 14) {
    // Step 4: 0th–5th order lens correction
    const step4Weights = computeBalancedFitWeights(pairs);
    params = runLmFit(params, pairs, [4, 5, 6, 7, 8, 9], 65, {
      weights: step4Weights,
      softPriors: gaugeSoftPriors,
    }).params;

    // Step 5: High-precision zero offset
    const step5Weights = computeBalancedFitWeights(pairs);
    params = runLmFit(params, pairs, [0], 45, {
      weights: step5Weights,
      fdOverride: { 0: 1e-8 },
      relTol: 1e-14,
    }).params;

    // Final tight re-match (captures edge peaks now aligned to sub-pixel accuracy)
    const finalTolPx = hasManualPeakMatch ? requestedSearchRangePx : 4;
    pairs = matchWithFallback(params, finalTolPx, 1.0, 3.0, Math.max(14, pairs.length * 0.75));

    // Step 6: All 10 terms simultaneously
    const step6Weights = computeBalancedFitWeights(pairs);
    params = runLmFit(params, pairs, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 90, {
      weights: step6Weights,
      softPriors: gaugeSoftPriors,
      relTol: 1e-13,
    }).params;

    // For WDFs without embedded XCAL hardware steps, synchronize synthetic steps to the final model
    if (!hasHardwareSteps) {
      const syncedPairs = matchWithFallback(
        params,
        finalTolPx,
        1.2,
        3.5,
        Math.max(14, pairs.length * 0.75),
      );
      if (syncedPairs.length >= 14) {
        pairs = syncedPairs;
        const syncWeights = computeBalancedFitWeights(pairs);
        params = runLmFit(params, pairs, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 40, {
          weights: syncWeights,
          softPriors: gaugeSoftPriors,
          relTol: 1e-13,
        }).params;
      }
    }
  }

  // Final evaluation & sort by (step ascending, lineCm1 ascending)
  const finalModel = makeModel(params);
  let sse = 0;
  let weightedSse = 0;
  let weightedSum = 0;
  const weightForFinal = computeBalancedFitWeights(pairs) ?? null;

  const errorRows: GratingCalErrorRow[] = pairs
    .map((r, idx) => {
      const wnPred = computeAbsWavenumberAtPixel(r.pixel, r.step, finalModel);
      const err = Number.isFinite(wnPred) ? wnPred - r.lineCm1 : 0;
      if (weightForFinal) {
        weightedSse += weightForFinal[idx] * err * err;
        weightedSum += weightForFinal[idx];
      }
      return {
        lineCm1: Math.round(r.lineCm1 * 100) / 100,
        pixel: Math.round(r.pixel * 100) / 100,
        step: Math.round(r.step),
        errorCm1: Math.round(err * 1000) / 1000,
      };
    })
    .sort((a, b) => (a.step !== b.step ? a.step - b.step : a.lineCm1 - b.lineCm1));

  for (const row of errorRows) {
    sse += row.errorCm1 * row.errorCm1;
  }
  const rmsDeviation = Math.sqrt(sse / Math.max(1, errorRows.length));
  const weightedRmsDeviation =
    weightForFinal && weightedSum > 0 ? Math.sqrt(weightedSse / weightedSum) : null;
  const equalBandRmsDeviation = computeEqualBandRms(errorRows);
  const uniqueSteps = Array.from(new Set(errorRows.map((r) => r.step))).sort((a, b) => a - b);

  // Measure final alignment diagnostics against the converged optical model
  const finalMatchDiag = matchScanPeaksAffineWithDiag(
    params,
    requestedSearchRangePx,
    useManualAffine,
  );
  const peakLineMatch: PeakLineMatchSummary = {
    searchRangePx: requestedSearchRangePx,
    offsetCm1: finalMatchDiag.diagnostics.wnOffset,
    scaleFactor: finalMatchDiag.diagnostics.wnScale,
    pixelOffset: finalMatchDiag.diagnostics.pixelOffset,
    pixelScale: finalMatchDiag.diagnostics.pixelScale,
    matchedPeaks: errorRows.length,
    scansUsed: uniqueSteps.length,
    alignmentMode: finalMatchDiag.diagnostics.alignmentMode,
    isManualOverride: hasManualPeakMatch,
  };

  const weightedSourceDetail = !effectiveWeightingAxes
    ? 'Unweighted cm⁻¹ least-squares (Scans + .lns)'
    : effectiveWeightingAxes.weightX && effectiveWeightingAxes.weightY
      ? 'Weighted fit (Y + X): equal peak count (Y) & equal spectral-range line density (X)'
      : effectiveWeightingAxes.weightY
        ? 'Weighted fit (Y): equal peak count (1 / N_band per peak)'
        : effectiveWeightingAxes.weightX
          ? 'Weighted fit (X): equal spectral-range line density (1 / X_density)'
          : 'Weighted fit (no axes ticked — uniform weights)';

  return {
    fileName: builtFileName,
    method: weighting === 'weighted' ? 'scansWeighted' : 'scansAndLines',
    matchedPeaks: errorRows.length,
    scansUsed: uniqueSteps.length,
    peakLineMatch,
    calInfo: {
      sourceName: builtFileName,
      ...meta,
      zeroOffsetDeg: params[0],
      motorStepSizeStepsPerDeg,
      includedAngleDeg: params[1],
      focalLengthMm: params[2],
      focalLengthCorrection: params[3],
      lensCorrection: [params[4], params[5], params[6], params[7], params[8], params[9]],
      rmsDeviation,
      weightedRmsDeviation,
      weightingAxes: effectiveWeightingAxes,
      equalBandRmsDeviation,
      sourceDetail: weightedSourceDetail,
      errorRows,
      uniqueSteps,
      inferredCentrePixel: centrePixel,
      inferredPixelWidthMm: pixelWidthMm,
      fitVerificationRmsDiff: 0,
      peakLineMatch,
    },
  };
}

/**
 * Unified CalInfo builder when no external `*_CalInfo.txt` file is present.
 *
 * - `mode: 'auto'` (default): Uses embedded WDF `WARA`+`XCAL` for exact WiRE parity when present
 *   and consistent with any loaded `.lns` file; otherwise solves directly from raw scans + `.lns`.
 * - `mode: 'scans'`: Always detects peaks across raw scans in the WDF and fits against `.lns` (unweighted).
 * - `mode: 'scansWeighted'`: Same as `'scans'`, weighted by Y (peak count) and/or X (spectral-range line density).
 * - `mode: 'embedded'`: Only extracts embedded `WARA`+`XCAL` blocks.
 */
export function buildCalInfoFromWdf(
  wdf: WdfFile,
  options: {
    wdfFileName: string;
    linesFile?: CalibrationLinesFile | null;
    mode?: 'auto' | 'embedded' | 'scans' | 'scansWeighted';
    weightingAxes?: CalibrationWeightingAxes;
    instrumentSerial?: string | null;
    cameraSerial?: string | null;
  },
): BuiltGratingCalInfoResult | null {
  const mode = options.mode ?? 'auto';
  const linesFile = options.linesFile ?? null;

  if (mode === 'scans' || mode === 'scansWeighted') {
    if (!linesFile) return null;
    return buildCalInfoFromWdfScansAndLines(wdf, linesFile, {
      ...options,
      weighting: mode === 'scansWeighted' ? 'weighted' : 'unweighted',
      weightingAxes: options.weightingAxes,
    });
  }

  if (mode === 'embedded') {
    return buildCalInfoFromWdfEmbedded(wdf, options);
  }

  // Auto mode: check embedded WARA+XCAL first
  const embedded = buildCalInfoFromWdfEmbedded(wdf, options);
  if (embedded) {
    if (!linesFile) return embedded;
    // Verify embedded XCAL lines overlap the provided .lns file (>= 60% match); if not, refit from scans + .lns
    const uniqueXcalLines = Array.from(new Set(embedded.calInfo.errorRows.map((r) => r.lineCm1)));
    let matchedCount = 0;
    for (const wn of uniqueXcalLines) {
      if (linesFile.lines.some((l) => Math.abs(l.wavenumberCm1 - wn) <= 0.15)) {
        matchedCount += 1;
      }
    }
    if (uniqueXcalLines.length > 0 && matchedCount / uniqueXcalLines.length >= 0.6) {
      return embedded;
    }
    try {
      return buildCalInfoFromWdfScansAndLines(wdf, linesFile, options);
    } catch {
      return embedded;
    }
  }

  if (linesFile) {
    return buildCalInfoFromWdfScansAndLines(wdf, linesFile, options);
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* Latest Registry (.reg / .rrg) Grating Calibration Parameter Extractor      */
/* -------------------------------------------------------------------------- */

export interface RegistryCalibrationSourceCandidate {
  id: string;
  fileName: string;
  folderName: string | null;
  summary: RegistryAnalysisSummary;
}

function parseRegistryFilenameDateStamp(fileName: string): number | null {
  const m = fileName.match(/(?:^|[^0-9])(19\d{2}|20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:[^0-9]|$)/);
  if (!m) return null;
  return Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]);
}

function registryHasCalibratableGrating(summary: RegistryAnalysisSummary): boolean {
  return summary.gratings.some((g) =>
    g.calibrations.some(
      (c) =>
        c.focalLength0 !== null &&
        Number.isFinite(c.focalLength0) &&
        c.focalLength0 > 10 &&
        c.includeAngle !== null &&
        Number.isFinite(c.includeAngle),
    ),
  );
}

function registryHasMatchingGroove(summary: RegistryAnalysisSummary, targetGroove: number): boolean {
  return summary.gratings.some((g) => {
    const nameTok = extractGratingToken(g.gratingName);
    if (nameTok && Number(nameTok) === targetGroove) return true;
    return g.calibrations.some((c) => c.grooveDensity === targetGroove);
  });
}

function registryHasCalibratedTrack(summary: RegistryAnalysisSummary): boolean {
  return summary.gratings.some((g) =>
    g.calibrations.some((c) => c.calibrationStatus === 1 && c.focalLength0 !== null),
  );
}

/**
 * Return all loaded `.reg` / `.rrg` files containing calibratable grating parameters,
 * sorted newest-first (date stamp, timestamp, calibrated status, `_sys` tie-breaker).
 */
export function listCalibrationRegistries<T extends RegistryCalibrationSourceCandidate>(
  registryFiles: readonly T[],
  options?: {
    wdf?: WdfFile | null;
    wdfFileName?: string | null;
    calInfo?: GratingCalInfo | null;
  },
): {
  registries: T[];
  latestRegistry: T | null;
} {
  const valid = registryFiles.filter((r) => registryHasCalibratableGrating(r.summary));
  if (valid.length === 0) {
    return { registries: [], latestRegistry: null };
  }

  const rankCandidate = (r: T): [number, number, number, number] => {
    const fnDate = parseRegistryFilenameDateStamp(r.fileName) ?? 0;
    const tsMs = r.summary.metadata.lastCollectionTimestamp
      ? Date.parse(r.summary.metadata.lastCollectionTimestamp) || 0
      : 0;
    const isCalibrated = registryHasCalibratedTrack(r.summary) ? 1 : 0;
    const isSys = /_sys\.(rrg|reg)$/i.test(r.fileName) ? 1 : 0;
    return [fnDate, tsMs, isCalibrated, isSys];
  };

  const compareDesc = (a: T, b: T): number => {
    const ra = rankCandidate(a);
    const rb = rankCandidate(b);
    for (let k = 0; k < ra.length; k++) {
      if (ra[k] !== rb[k]) return rb[k] - ra[k];
    }
    return a.fileName.localeCompare(b.fileName, undefined, { numeric: true, sensitivity: 'base' });
  };

  const sorted = [...valid].sort(compareDesc);

  let preferredPool = sorted;
  const targetSerial =
    options?.wdf?.summary.spectrometerSerialNumber?.trim().toLowerCase() ||
    options?.calInfo?.instrumentSerial?.trim().toLowerCase() ||
    null;
  if (targetSerial) {
    const serialMatches = preferredPool.filter(
      (r) => r.summary.metadata.instrumentSerialNumber?.trim().toLowerCase() === targetSerial,
    );
    if (serialMatches.length > 0) {
      preferredPool = serialMatches;
    }
  }

  const targetGroove = options?.wdf
    ? extractGrooveDensityFromWdf(options.wdf, options.wdfFileName)
    : options?.calInfo?.grooveDensity ?? null;
  if (targetGroove !== null) {
    const grooveMatches = preferredPool.filter((r) =>
      registryHasMatchingGroove(r.summary, targetGroove),
    );
    if (grooveMatches.length > 0) {
      preferredPool = grooveMatches;
    }
  }

  const latestRegistry = preferredPool[0] ?? sorted[0] ?? null;
  return { registries: sorted, latestRegistry };
}

/**
 * Select the latest loaded system `.reg` / `.rrg` file containing grating calibration parameters
 * for a given `GratingCalData` WDF file.
 *
 * Prioritizes:
 *  1. Matching spectrometer serial number (if present on both WDF and registry)
 *  2. Registries containing a grating with matching groove density (so mixed demo registries don't mismatch)
 *  3. Most recent date stamp (`YYYYMMDD` in `.reg`/`.rrg` filename, then `lastCollectionTimestamp`),
 *     breaking ties in favor of `_sys` calibrated registries.
 */
export function selectLatestCalibrationRegistry<T extends RegistryCalibrationSourceCandidate>(
  registryFiles: readonly T[],
  wdf?: WdfFile | null,
  wdfFileName?: string | null,
): T | null {
  return listCalibrationRegistries(registryFiles, { wdf, wdfFileName }).latestRegistry;
}

function selectBestRegistryTrackForTarget(
  summary: RegistryAnalysisSummary,
  target: {
    grooveDensity: number;
    laserStr: string;
    gratingStr: string;
    fallbackFileName?: string;
  },
): { grating: GratingRecord; track: GratingCalibrationTrack } | null {
  const targetGroove = target.grooveDensity;
  const targetLaserTok =
    extractWavelengthToken(target.laserStr) ?? extractWavelengthToken(target.fallbackFileName);
  const targetModeHint = /hires/i.test(target.laserStr)
    ? 'hires'
    : /hisens/i.test(target.laserStr)
      ? 'hisens'
      : null;

  let bestPair: { grating: GratingRecord; track: GratingCalibrationTrack } | null = null;
  let bestScore = -1;

  for (const grating of summary.gratings) {
    const gratingNameTok = extractGratingToken(grating.gratingName);
    for (const track of grating.calibrations) {
      if (
        track.focalLength0 === null ||
        !Number.isFinite(track.focalLength0) ||
        track.focalLength0 <= 10 ||
        track.includeAngle === null ||
        !Number.isFinite(track.includeAngle)
      ) {
        continue;
      }
      let score = 0;
      const trackGroove = track.grooveDensity ?? (gratingNameTok ? Number(gratingNameTok) : null);
      if (trackGroove === targetGroove) score += 80;
      if (
        grating.gratingName &&
        normalizeLabel(grating.gratingName) === normalizeLabel(target.gratingStr)
      ) {
        score += 30;
      }
      const trackLaserStr = track.laserName ?? track.laserKey ?? '';
      const trackLaserTok = extractWavelengthToken(trackLaserStr);
      if (targetLaserTok && trackLaserTok && targetLaserTok === trackLaserTok) {
        score += 55;
      }
      if (targetModeHint) {
        if (targetModeHint === 'hires' && /hires/i.test(trackLaserStr)) score += 20;
        if (targetModeHint === 'hisens' && /hisens/i.test(trackLaserStr)) score += 20;
      }
      if (track.calibrationStatus === 1) score += 35;
      if (track.focalLength1 !== null && track.focalLength1 !== 0) score += 8;
      if (
        track.lensDistortion &&
        (track.lensDistortion[0] !== 0 || track.lensDistortion[2] !== 0)
      ) {
        score += 8;
      }

      if (score > bestScore) {
        bestScore = score;
        bestPair = { grating, track };
      }
    }
  }

  return bestPair;
}

function selectBestRegistryTrackForWdf(
  summary: RegistryAnalysisSummary,
  wdf: WdfFile,
  wdfFileName: string,
): { grating: GratingRecord; track: GratingCalibrationTrack } | null {
  const wxda = wdf.propertySets['WXDA'];
  const wdfLaserStr =
    typeof wxda?.['LaserName'] === 'string' && wxda['LaserName'].trim()
      ? wxda['LaserName']
      : wdfFileName;
  const wdfGratingStr =
    typeof wxda?.['GratingName'] === 'string' && wxda['GratingName'].trim()
      ? wxda['GratingName']
      : wdfFileName;
  return selectBestRegistryTrackForTarget(summary, {
    grooveDensity: extractGrooveDensityFromWdf(wdf, wdfFileName),
    laserStr: wdfLaserStr,
    gratingStr: wdfGratingStr,
    fallbackFileName: wdfFileName,
  });
}

/**
 * Evaluate the grating calibration parameters from a selected `.reg` / `.rrg` registry file
 * directly against an existing `CalInfo.txt` file's `(lineCm1, pixel, step)` observations,
 * even when no companion `GratingCalData.wdf` is loaded.
 */
export function buildCalInfoFromRegistryForCalInfo(
  registryFile: RegistryCalibrationSourceCandidate,
  baseCalInfo: GratingCalInfo,
  baseFileName?: string,
): BuiltGratingCalInfoResult | null {
  const matched = selectBestRegistryTrackForTarget(registryFile.summary, {
    grooveDensity: baseCalInfo.grooveDensity,
    laserStr: baseCalInfo.laserName ?? baseFileName ?? baseCalInfo.sourceName,
    gratingStr: baseCalInfo.gratingName ?? `${baseCalInfo.grooveDensity} l/mm`,
    fallbackFileName: baseFileName ?? baseCalInfo.sourceName,
  });
  if (!matched) return null;

  const { grating, track } = matched;
  const grooveDensity = track.grooveDensity ?? baseCalInfo.grooveDensity;
  const spectralOrder =
    track.gratingOrder && track.gratingOrder > 0
      ? track.gratingOrder
      : baseCalInfo.spectralOrder;
  const focalLengthMm = track.focalLength0!;
  const focalLengthCorrection = track.focalLength1 ?? 0;

  const rawAngle = track.includeAngle!;
  const includedAngleDeg = Math.abs(rawAngle) <= Math.PI ? rawAngle * RAD_TO_DEG : rawAngle;
  const rawZero = track.zeroOffset ?? 0;
  const zeroOffsetDeg = Math.abs(rawZero) <= Math.PI ? rawZero * RAD_TO_DEG : rawZero;

  const motorStepSizeStepsPerDeg =
    grating.stepSize !== null && Number.isFinite(grating.stepSize) && Math.abs(grating.stepSize) > 1
      ? grating.stepSize
      : baseCalInfo.motorStepSizeStepsPerDeg;

  const lensCorrection: [number, number, number, number, number, number] = track.lensDistortion
    ? [
        track.lensDistortion[0],
        track.lensDistortion[1],
        track.lensDistortion[2],
        track.lensDistortion[3],
        track.lensDistortion[4],
        track.lensDistortion[5],
      ]
    : [0, 1, 0, 0, 0, 0];

  const model: GratingCalInfo = {
    ...baseCalInfo,
    sourceName: registryFile.fileName,
    instrumentSerial:
      registryFile.summary.metadata.instrumentSerialNumber ?? baseCalInfo.instrumentSerial,
    laserName: track.laserName ?? baseCalInfo.laserName,
    gratingName: grating.gratingName ?? baseCalInfo.gratingName,
    grooveDensity,
    spectralOrder,
    zeroOffsetDeg,
    motorStepSizeStepsPerDeg,
    includedAngleDeg,
    focalLengthMm,
    focalLengthCorrection,
    lensCorrection,
  };

  let sse = 0;
  const errorRows: GratingCalErrorRow[] = baseCalInfo.errorRows
    .map((row) => {
      const wnPred = computeAbsWavenumberAtPixel(row.pixel, row.step, model);
      const err = Number.isFinite(wnPred) ? wnPred - row.lineCm1 : 0;
      return {
        lineCm1: row.lineCm1,
        pixel: row.pixel,
        step: row.step,
        errorCm1: Math.round(err * 1000) / 1000,
      };
    })
    .sort((a, b) => (a.step !== b.step ? a.step - b.step : a.lineCm1 - b.lineCm1));

  for (const r of errorRows) sse += r.errorCm1 * r.errorCm1;
  const rmsDeviation = errorRows.length > 0 ? Math.sqrt(sse / errorRows.length) : null;
  const equalBandRmsDeviation = computeEqualBandRms(errorRows);
  const uniqueSteps = Array.from(new Set(errorRows.map((r) => r.step))).sort((a, b) => a - b);

  const trackLabelParts = [
    registryFile.fileName,
    track.laserName || track.laserKey || null,
    grating.gratingName || `${grooveDensity} l/mm`,
    track.calibrationStatus === 0 ? 'uncalibrated default' : null,
  ].filter(Boolean);

  return {
    fileName: baseFileName ?? baseCalInfo.sourceName,
    method: 'registry',
    matchedPeaks: errorRows.length,
    scansUsed: uniqueSteps.length,
    calInfo: {
      ...model,
      rmsDeviation,
      weightedRmsDeviation: null,
      equalBandRmsDeviation,
      sourceDetail: trackLabelParts.join(' · '),
      errorRows,
      uniqueSteps,
      fitVerificationRmsDiff: 0,
    },
  };
}

/**
 * Build a `GratingCalInfo` using the grating calibration parameters stored in a Renishaw
 * `.reg` / `.rrg` registry file, evaluated against the active `GratingCalData.wdf` peaks
 * (`XCAL` triples when present, or raw scan peaks matched to `.lns` via affine alignment otherwise).
 */
export function buildCalInfoFromRegistry(
  registryFile: RegistryCalibrationSourceCandidate,
  wdf: WdfFile,
  options?: {
    wdfFileName?: string;
    linesFile?: CalibrationLinesFile | null;
  },
): BuiltGratingCalInfoResult | null {
  const wdfFileName = options?.wdfFileName || 'GratingCalData.wdf';
  const matched = selectBestRegistryTrackForWdf(registryFile.summary, wdf, wdfFileName);
  if (!matched) return null;

  const { grating, track } = matched;
  const meta = extractCalMetadataFromWdf(wdf, wdfFileName, options?.linesFile, {
    instrumentSerial: registryFile.summary.metadata.instrumentSerialNumber,
  });

  const grooveDensity = track.grooveDensity ?? meta.grooveDensity;
  const spectralOrder = track.gratingOrder && track.gratingOrder > 0 ? track.gratingOrder : 1;
  const focalLengthMm = track.focalLength0!;
  const focalLengthCorrection = track.focalLength1 ?? 0;

  // Registry stores Grating Include Angle and Grating ZeroOffset in radians
  const rawAngle = track.includeAngle!;
  const includedAngleDeg = Math.abs(rawAngle) <= Math.PI ? rawAngle * RAD_TO_DEG : rawAngle;
  const rawZero = track.zeroOffset ?? 0;
  const zeroOffsetDeg = Math.abs(rawZero) <= Math.PI ? rawZero * RAD_TO_DEG : rawZero;

  const embeddedWara = readEmbeddedWaraParams(wdf);
  const motorStepSizeStepsPerDeg =
    grating.stepSize !== null && Number.isFinite(grating.stepSize) && Math.abs(grating.stepSize) > 1
      ? grating.stepSize
      : embeddedWara?.motorStepSizeStepsPerDeg ?? -1316;

  const lensCorrection: [number, number, number, number, number, number] = track.lensDistortion
    ? [
        track.lensDistortion[0],
        track.lensDistortion[1],
        track.lensDistortion[2],
        track.lensDistortion[3],
        track.lensDistortion[4],
        track.lensDistortion[5],
      ]
    : [0, 1, 0, 0, 0, 0];

  const xMaxPix =
    wdf.xAxis && wdf.xAxis.values.length > 0 ? wdf.xAxis.values[wdf.xAxis.values.length - 1] : 1040;
  const isWideCcd = xMaxPix > 600;
  const centrePixel = isWideCcd ? 517 : Math.round(xMaxPix / 2);
  const pixelWidthMm = isWideCcd ? 0.026 : 0.025;

  const model = {
    grooveDensity,
    spectralOrder,
    zeroOffsetDeg,
    motorStepSizeStepsPerDeg,
    includedAngleDeg,
    focalLengthMm,
    focalLengthCorrection,
    lensCorrection,
    inferredCentrePixel: centrePixel,
    inferredPixelWidthMm: pixelWidthMm,
  };

  // Evaluate registry parameters on WDF XCAL triples if present; otherwise match raw scan peaks to .lns
  let triples = readEmbeddedXcalTriples(wdf);
  if (!triples && options?.linesFile && wdf.xAxis && wdf.xAxis.values.length >= 16) {
    const centerOrigin = wdf.origins.find(
      (o) =>
        /^CenterWaveNo/i.test(o.label) ||
        (o.dataType === WdfDataType.Spectral && o.units === WdfDataUnits.Wavenumber),
    );
    const collectOrigin = wdf.origins.find((o) => /^CollectType/i.test(o.label));
    const hasType1 = Boolean(
      collectOrigin && collectOrigin.values.some((v) => Number(v) === 1),
    );
    if (centerOrigin) {
      const xVals = wdf.xAxis.values;
      const edgeMargin = Math.max(8, Math.round(xVals.length * 0.008));
      const scanInputs: CalibrationScanPeaksInput[] = [];
      const totalSpectra = Math.min(wdf.header.spectraCollected, centerOrigin.values.length);
      for (let s = 0; s < totalSpectra; s++) {
        const cwn = Number(centerOrigin.values[s]);
        if (!Number.isFinite(cwn) || cwn <= 0) continue;
        if (hasType1 && collectOrigin && Number(collectOrigin.values[s]) === 0) continue;
        const step = Math.round(solveMotorStepForCenterWavenumber(cwn, model));
        if (!Number.isFinite(step)) continue;
        const peaks = detectCalibrationScanPeaks(getSpectrum(wdf, s), xVals);
        if (peaks.length > 0) {
          scanInputs.push({ centerWn: cwn, step, peaks });
        }
      }
      if (scanInputs.length > 0) {
        const affineResult = matchScanPeaksToLinesAffine(scanInputs, options.linesFile, model, {
          xMinPix: xVals[0],
          xMaxPix: xVals[xVals.length - 1],
          edgeMargin,
          tolPx: 8,
        });
        if (affineResult.pairs.length >= 4) {
          triples = affineResult.pairs;
        }
      }
    }
  }

  let sse = 0;
  const errorRows: GratingCalErrorRow[] = (triples ?? [])
    .map((t) => {
      const wnPred = computeAbsWavenumberAtPixel(t.pixel, t.step, model);
      const err = Number.isFinite(wnPred) ? wnPred - t.lineCm1 : 0;
      return {
        lineCm1: Math.round(t.lineCm1 * 100) / 100,
        pixel: Math.round(t.pixel * 100) / 100,
        step: Math.round(t.step),
        errorCm1: Math.round(err * 1000) / 1000,
      };
    })
    .sort((a, b) => (a.step !== b.step ? a.step - b.step : a.lineCm1 - b.lineCm1));

  for (const r of errorRows) sse += r.errorCm1 * r.errorCm1;
  const rmsDeviation = errorRows.length > 0 ? Math.sqrt(sse / errorRows.length) : null;
  const equalBandRmsDeviation = computeEqualBandRms(errorRows);
  const uniqueSteps = Array.from(new Set(errorRows.map((r) => r.step))).sort((a, b) => a - b);

  const trackLabelParts = [
    registryFile.fileName,
    track.laserName || track.laserKey || null,
    grating.gratingName || `${grooveDensity} l/mm`,
    track.calibrationStatus === 0 ? 'uncalibrated default' : null,
  ].filter(Boolean);

  const builtFileName = deriveBuiltCalInfoFileName(wdfFileName);

  return {
    fileName: builtFileName,
    method: 'registry',
    matchedPeaks: errorRows.length,
    scansUsed: uniqueSteps.length,
    calInfo: {
      sourceName: registryFile.fileName,
      ...meta,
      instrumentSerial:
        registryFile.summary.metadata.instrumentSerialNumber ?? meta.instrumentSerial,
      laserName: track.laserName ?? meta.laserName,
      gratingName: grating.gratingName ?? meta.gratingName,
      grooveDensity,
      spectralOrder,
      zeroOffsetDeg,
      motorStepSizeStepsPerDeg,
      includedAngleDeg,
      focalLengthMm,
      focalLengthCorrection,
      lensCorrection,
      rmsDeviation,
      equalBandRmsDeviation,
      sourceDetail: trackLabelParts.join(' · '),
      errorRows,
      uniqueSteps,
      inferredCentrePixel: centrePixel,
      inferredPixelWidthMm: pixelWidthMm,
      fitVerificationRmsDiff: 0,
    },
  };
}

/**
 * Format a calibration parameter value in fixed decimal notation with up to 18 decimal places
 * (matching Renishaw WiRE `Calibration Info.txt` precision, e.g. `-0.000000000000006656`).
 */
export function formatCalibrationParamDecimal(
  val: number,
  options?: { minDecimals?: number; maxDecimals?: number; sigDigits?: number },
): string {
  if (!Number.isFinite(val)) return '—';
  const minDecimals = Math.max(0, Math.min(18, options?.minDecimals ?? 0));
  const maxDecimals = Math.max(minDecimals, Math.min(18, options?.maxDecimals ?? 18));
  const sigDigits = Math.max(4, Math.min(15, options?.sigDigits ?? 12));
  if (val === 0) {
    return minDecimals > 0 ? `0.${'0'.repeat(minDecimals)}` : '0';
  }
  // Round to clean significant digits first to eliminate IEEE-754 binary64 tail artifacts (e.g. 37.746699999999997)
  const cleanNum = Number(val.toPrecision(sigDigits));
  const sign = cleanNum < 0 ? '-' : '';
  const absStr = Math.abs(cleanNum).toString();
  let intPart = '0';
  let fracPart = '';
  if (absStr.includes('e') || absStr.includes('E')) {
    const [mantissa, expStr] = absStr.split(/[eE]/);
    const exp = Number(expStr);
    const [mInt, mFrac = ''] = mantissa.split('.');
    const digits = mInt + mFrac;
    const decimalPos = mInt.length + exp;
    if (decimalPos <= 0) {
      intPart = '0';
      fracPart = '0'.repeat(-decimalPos) + digits;
    } else if (decimalPos >= digits.length) {
      intPart = digits + '0'.repeat(decimalPos - digits.length);
      fracPart = '';
    } else {
      intPart = digits.slice(0, decimalPos);
      fracPart = digits.slice(decimalPos);
    }
  } else {
    const [iPart, fPart = ''] = absStr.split('.');
    intPart = iPart;
    fracPart = fPart;
  }

  // Clamp fractional digits to maxDecimals (with proper rounding if longer)
  if (fracPart.length > maxDecimals) {
    const fixed = Math.abs(cleanNum).toFixed(maxDecimals);
    const [fInt, fFrac = ''] = fixed.split('.');
    intPart = fInt;
    fracPart = fFrac;
  }
  let trimmedFrac = fracPart.replace(/0+$/, '');
  if (trimmedFrac.length < minDecimals) {
    trimmedFrac = trimmedFrac.padEnd(minDecimals, '0');
  }
  const isZero = intPart === '0' && /^0*$/.test(trimmedFrac);
  const finalSign = isZero ? '' : sign;
  return trimmedFrac.length > 0 ? `${finalSign}${intPart}.${trimmedFrac}` : `${finalSign}${intPart}`;
}

/**
 * Format any `GratingCalInfo` (built or loaded) as an authentic Renishaw WiRE `*_CalInfo.txt` file
 * preserving up to 18 decimal places so it can be saved to disk and re-imported seamlessly.
 */
export function formatGratingCalInfoText(cal: GratingCalInfo): string {
  const padField = (val: string, comment: string) => `${val.padEnd(32, ' ')} // ${comment}`;
  const fmtParam = (v: number, minDecimals: number, maxDecimals = 18) =>
    formatCalibrationParamDecimal(v, { minDecimals, maxDecimals });

  const out: string[] = [
    '// Calibration associated information',
    cal.operator ?? 'Unknown',
    padField(cal.dateTime ?? new Date().toLocaleString('en-GB'), 'Local date and time'),
    padField(cal.instrumentSerial ?? 'Unknown', 'Instrument serial number'),
    padField(cal.cameraSerial ?? 'Unknown', 'Camera serial number'),
    padField(cal.softwareVersion ?? 'Built from WDF', 'Calibration application software version'),
    padField(cal.laserName ?? 'Unknown', 'Laser name'),
    padField(cal.gratingName ?? `${cal.grooveDensity} l/mm`, 'Grating name'),
    padField(String(cal.grooveDensity), 'Grating groove density (lines / mm)'),
    padField(String(cal.spectralOrder), 'Grating spectral order'),
    padField(cal.slitWidth !== null ? String(cal.slitWidth) : '20', 'Slit width'),
    padField(cal.wavenumberStart !== null ? String(cal.wavenumberStart) : '0', 'Wavenumber start'),
    padField(cal.wavenumberEnd !== null ? String(cal.wavenumberEnd) : '0', 'Wavenumber end'),
    padField(cal.wavenumberStep !== null ? String(cal.wavenumberStep) : '0', 'Wavenumber step'),
    padField(cal.linesFile ?? 'Unknown', 'Lines file'),
    '',
    '// Resulting calibration parameters',
    padField(fmtParam(cal.zeroOffsetDeg, 6, 18), 'Zero offset (degrees)'),
    padField(fmtParam(cal.motorStepSizeStepsPerDeg, 2, 18), 'Grating motor step size (steps per degree)'),
    padField(fmtParam(cal.includedAngleDeg, 4, 18), 'Grating included angle (degrees)'),
    padField(fmtParam(cal.focalLengthMm, 2, 18), 'Focal length (mm)'),
    padField(fmtParam(cal.focalLengthCorrection, 8, 18), 'Focal length correction term'),
    padField(fmtParam(cal.lensCorrection[0], 6, 18), 'Lens correction 0th order term'),
    padField(fmtParam(cal.lensCorrection[1], 6, 18), 'Lens correction 1st order term'),
    padField(fmtParam(cal.lensCorrection[2], 6, 18), 'Lens correction 2nd order term'),
    padField(fmtParam(cal.lensCorrection[3], 6, 18), 'Lens correction 3rd order term'),
    padField(fmtParam(cal.lensCorrection[4], 6, 18), 'Lens correction 4th order term'),
    padField(fmtParam(cal.lensCorrection[5], 6, 18), 'Lens correction 5th order term'),
    padField((cal.rmsDeviation ?? 0).toFixed(4), 'RMS deviation of fit'),
    '//',
    '// Error data',
    `${'//Line'.padEnd(30, ' ')}${'Pixel'.padEnd(30, ' ')}${'Step'.padEnd(30, ' ')}Error`,
  ];

  for (const row of cal.errorRows) {
    out.push(
      `${row.lineCm1.toFixed(2).padEnd(30, ' ')}${row.pixel.toFixed(2).padEnd(30, ' ')}${String(Math.round(row.step)).padEnd(30, ' ')}${row.errorCm1.toFixed(2)}`,
    );
  }

  return `${out.join('\r\n')}\r\n`;
}

/* -------------------------------------------------------------------------- */
/* Per-Band Found vs Missing Summary & Live Interactive Parameter Evaluation  */
/* -------------------------------------------------------------------------- */

export interface PerBandCalibrationSummaryRow {
  lineCm1: number;
  /** Optional Raman shift (cm^-1) when laserWavenumberCm1 is provided */
  ramanShiftCm1: number | null;
  /** Expected relative lamp intensity from .lns file if available */
  expectedIntensity: number | null;
  /** True when this calibration band is listed in the loaded .lns file */
  inLinesFile: boolean;
  /** Number of sweep steps where this band was found in CalInfo errorRows */
  foundCount: number;
  /** Number of sweep steps where the optical model predicts this band falls on the CCD */
  expectedCount: number;
  /** Number of sweep steps where this band was expected on-CCD but not found */
  missingCount: number;
  /** Percentage of expected sweep steps where the band was found (0..100) */
  detectionRatePct: number | null;
  meanErrorCm1: number | null;
  rmsErrorCm1: number | null;
  maxAbsErrorCm1: number | null;
  /** Motor step with the largest absolute residual error for this band */
  worstErrorStep: number | null;
  /** Signed error (cm^-1) at worstErrorStep */
  worstErrorCm1: number | null;
  /** First sweep motor step where this band was expected on-CCD but missing */
  firstMissingStep: number | null;
}

export interface ComputePerBandSummaryOptions {
  linesFile?: CalibrationLinesFile | null;
  pixelMin?: number;
  pixelMax?: number;
  laserWavenumberCm1?: number | null;
}

/**
 * Summarize per-band residual errors and Found vs Missing counts across all calibration
 * sweep steps by combining `calInfo.errorRows` with an optional `.lns` reference lines file.
 */
export function computePerBandCalibrationSummary(
  calInfo: GratingCalInfo,
  options?: ComputePerBandSummaryOptions,
): PerBandCalibrationSummaryRow[] {
  const rows = calInfo.errorRows;
  const linesEntries = options?.linesFile?.lines ?? [];
  if (rows.length === 0 && linesEntries.length === 0) return [];

  // Infer CCD pixel window bounds for expected-on-detector checks
  let inferredMaxPx = 0;
  for (const r of rows) {
    if (r.pixel > inferredMaxPx) inferredMaxPx = r.pixel;
  }
  const hasExplicitRange =
    typeof options?.pixelMin === 'number' &&
    typeof options?.pixelMax === 'number' &&
    Number.isFinite(options.pixelMin) &&
    Number.isFinite(options.pixelMax) &&
    options.pixelMax > options.pixelMin;

  const rawPxMin = hasExplicitRange ? options!.pixelMin! : 0;
  const rawPxMax = hasExplicitRange
    ? options!.pixelMax!
    : inferredMaxPx > 600
      ? 1040
      : inferredMaxPx > 300
        ? 512
        : Math.max(1040, Math.ceil(inferredMaxPx + 10));
  const edgeMargin = Math.max(6, Math.round((rawPxMax - rawPxMin) * 0.008));
  const innerPxMin = rawPxMin + edgeMargin;
  const innerPxMax = rawPxMax - edgeMargin;

  // Group errorRows by calibration band wavenumber (within 0.15 cm^-1 tolerance)
  interface BandBucket {
    lineCm1: number;
    expectedIntensity: number | null;
    inLinesFile: boolean;
    rows: GratingCalErrorRow[];
  }
  const buckets: BandBucket[] = [];

  for (const row of rows) {
    let match: BandBucket | null = null;
    for (const b of buckets) {
      if (Math.abs(b.lineCm1 - row.lineCm1) <= 0.15) {
        match = b;
        break;
      }
    }
    if (match) {
      match.rows.push(row);
    } else {
      buckets.push({
        lineCm1: row.lineCm1,
        expectedIntensity: null,
        inLinesFile: false,
        rows: [row],
      });
    }
  }

  // Merge .lns reference lines (matching existing bands within 0.25 cm^-1, or adding missing bands)
  for (const entry of linesEntries) {
    let match: BandBucket | null = null;
    let bestDist = 0.251;
    for (const b of buckets) {
      const d = Math.abs(b.lineCm1 - entry.wavenumberCm1);
      if (d < bestDist) {
        bestDist = d;
        match = b;
      }
    }
    if (match) {
      match.inLinesFile = true;
      if (match.expectedIntensity === null) {
        match.expectedIntensity = entry.expectedIntensity;
      }
    } else {
      buckets.push({
        lineCm1: entry.wavenumberCm1,
        expectedIntensity: entry.expectedIntensity,
        inLinesFile: true,
        rows: [],
      });
    }
  }

  const laserWn =
    typeof options?.laserWavenumberCm1 === 'number' &&
    Number.isFinite(options.laserWavenumberCm1) &&
    options.laserWavenumberCm1 > 0
      ? options.laserWavenumberCm1
      : null;

  const uniqueSteps = calInfo.uniqueSteps;
  const summary: PerBandCalibrationSummaryRow[] = [];

  for (const bucket of buckets) {
    const foundStepSet = new Set<number>();
    let sumErr = 0;
    let sumSqErr = 0;
    let maxAbsErr = -1;
    let worstStep: number | null = null;
    let worstErr: number | null = null;

    for (const r of bucket.rows) {
      foundStepSet.add(r.step);
      sumErr += r.errorCm1;
      sumSqErr += r.errorCm1 * r.errorCm1;
      const absErr = Math.abs(r.errorCm1);
      if (absErr > maxAbsErr) {
        maxAbsErr = absErr;
        worstStep = r.step;
        worstErr = r.errorCm1;
      }
    }

    const foundCount = bucket.rows.length;
    let expectedCount = 0;
    let missingCount = 0;
    let firstMissingStep: number | null = null;

    for (const step of uniqueSteps) {
      const wasFound = foundStepSet.has(step);
      if (wasFound) {
        expectedCount += 1;
        continue;
      }
      const predPx = solvePixelForAbsWavenumber(bucket.lineCm1, step, calInfo);
      if (Number.isFinite(predPx) && predPx >= innerPxMin && predPx <= innerPxMax) {
        expectedCount += 1;
        missingCount += 1;
        if (firstMissingStep === null) {
          firstMissingStep = step;
        }
      }
    }

    // Ensure foundCount never exceeds expectedCount (e.g. if uniqueSteps was empty)
    if (expectedCount < foundCount) {
      expectedCount = foundCount;
    }

    // Skip .lns reference lines that never fall inside the sweep range at all
    if (foundCount === 0 && expectedCount === 0) {
      continue;
    }

    const detectionRatePct =
      expectedCount > 0 ? Math.min(100, (foundCount / expectedCount) * 100) : null;

    summary.push({
      lineCm1: Math.round(bucket.lineCm1 * 100) / 100,
      ramanShiftCm1: laserWn !== null ? Math.round((laserWn - bucket.lineCm1) * 100) / 100 : null,
      expectedIntensity: bucket.expectedIntensity,
      inLinesFile: bucket.inLinesFile,
      foundCount,
      expectedCount,
      missingCount,
      detectionRatePct,
      meanErrorCm1: foundCount > 0 ? sumErr / foundCount : null,
      rmsErrorCm1: foundCount > 0 ? Math.sqrt(sumSqErr / foundCount) : null,
      maxAbsErrorCm1: foundCount > 0 ? maxAbsErr : null,
      worstErrorStep: worstStep,
      worstErrorCm1: worstErr,
      firstMissingStep,
    });
  }

  summary.sort((a, b) => a.lineCm1 - b.lineCm1);
  return summary;
}

export interface CalibrationParameterOverrides {
  zeroOffsetDeg?: number;
  includedAngleDeg?: number;
  focalLengthMm?: number;
  focalLengthCorrection?: number;
  lensCorrection0?: number;
  lensCorrection1?: number;
  lensCorrection2?: number;
  lensCorrection3?: number;
  lensCorrection4?: number;
  lensCorrection5?: number;
}

export interface EvaluatedCalInfoResult {
  calInfo: GratingCalInfo;
  rmsDeviation: number | null;
  baseRmsDeviation: number | null;
  deltaRmsCm1: number | null;
  isModified: boolean;
}

/**
 * Re-evaluate a `GratingCalInfo` dataset under live optical parameter overrides
 * (Zero Offset, Included Angle, Focal Length, Focal Correction, Lens 0th–5th Order)
 * for instant interactive scatter-plot & RMS preview.
 */
export function evaluateCalInfoWithOverrides(
  calInfo: GratingCalInfo,
  overrides: CalibrationParameterOverrides | null | undefined,
): EvaluatedCalInfoResult {
  const computeRms = (rows: GratingCalErrorRow[]): number | null => {
    if (rows.length === 0) return null;
    let sse = 0;
    for (const r of rows) sse += r.errorCm1 * r.errorCm1;
    return Math.sqrt(sse / rows.length);
  };

  const baseRmsDeviation = calInfo.rmsDeviation ?? computeRms(calInfo.errorRows);

  if (!overrides) {
    return {
      calInfo,
      rmsDeviation: baseRmsDeviation,
      baseRmsDeviation,
      deltaRmsCm1: 0,
      isModified: false,
    };
  }

  const pick = (v: number | undefined, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;

  const nextZeroOffset = pick(overrides.zeroOffsetDeg, calInfo.zeroOffsetDeg);
  const nextIncludedAngle = pick(overrides.includedAngleDeg, calInfo.includedAngleDeg);
  const nextFocalLength = pick(overrides.focalLengthMm, calInfo.focalLengthMm);
  const nextFocalCorr = pick(overrides.focalLengthCorrection, calInfo.focalLengthCorrection);
  const nextLens: [number, number, number, number, number, number] = [
    pick(overrides.lensCorrection0, calInfo.lensCorrection[0]),
    pick(overrides.lensCorrection1, calInfo.lensCorrection[1]),
    pick(overrides.lensCorrection2, calInfo.lensCorrection[2]),
    pick(overrides.lensCorrection3, calInfo.lensCorrection[3]),
    pick(overrides.lensCorrection4, calInfo.lensCorrection[4]),
    pick(overrides.lensCorrection5, calInfo.lensCorrection[5]),
  ];

  const isModified =
    Math.abs(nextZeroOffset - calInfo.zeroOffsetDeg) > 1e-22 ||
    Math.abs(nextIncludedAngle - calInfo.includedAngleDeg) > 1e-22 ||
    Math.abs(nextFocalLength - calInfo.focalLengthMm) > 1e-22 ||
    Math.abs(nextFocalCorr - calInfo.focalLengthCorrection) > 1e-22 ||
    nextLens.some((v, idx) => Math.abs(v - calInfo.lensCorrection[idx]) > 1e-22);

  if (!isModified) {
    return {
      calInfo,
      rmsDeviation: baseRmsDeviation,
      baseRmsDeviation,
      deltaRmsCm1: 0,
      isModified: false,
    };
  }

  const overriddenModel: GratingCalInfo = {
    ...calInfo,
    zeroOffsetDeg: nextZeroOffset,
    includedAngleDeg: nextIncludedAngle,
    focalLengthMm: nextFocalLength,
    focalLengthCorrection: nextFocalCorr,
    lensCorrection: nextLens,
  };

  let sse = 0;
  const nextRows: GratingCalErrorRow[] = calInfo.errorRows.map((row) => {
    const basePred = computeAbsWavenumberAtPixel(row.pixel, row.step, calInfo);
    const nextPred = computeAbsWavenumberAtPixel(row.pixel, row.step, overriddenModel);
    const nextErr =
      Number.isFinite(basePred) && Number.isFinite(nextPred)
        ? row.errorCm1 + (nextPred - basePred)
        : Number.isFinite(nextPred)
          ? nextPred - row.lineCm1
          : row.errorCm1;
    sse += nextErr * nextErr;
    return {
      lineCm1: row.lineCm1,
      pixel: row.pixel,
      step: row.step,
      errorCm1: Math.round(nextErr * 10000) / 10000,
    };
  });

  const nextRms = nextRows.length > 0 ? Math.sqrt(sse / nextRows.length) : null;
  const nextEqualBandRms = computeEqualBandRms(nextRows);
  const deltaRmsCm1 =
    nextRms !== null && baseRmsDeviation !== null ? nextRms - baseRmsDeviation : null;

  return {
    calInfo: {
      ...overriddenModel,
      rmsDeviation: nextRms,
      weightedRmsDeviation: null,
      equalBandRmsDeviation: nextEqualBandRms,
      sourceDetail: calInfo.sourceDetail
        ? `${calInfo.sourceDetail} · Live Tuned`
        : 'Live Tuned Parameters',
      errorRows: nextRows,
    },
    rmsDeviation: nextRms,
    baseRmsDeviation,
    deltaRmsCm1,
    isModified: true,
  };
}

export type CalibrationFitObjective = 'rms' | 'equal-band' | 'balanced';

export interface RefitWithoutOutliersOptions {
  /** 'weighted' balances by Y (peak count) and/or X (spectral-range line density); 'unweighted' minimizes cm^-1 RMS directly. */
  weighting?: 'unweighted' | 'weighted';
  /** Independent X and Y weighting toggles when `weighting === 'weighted'`. */
  weightingAxes?: CalibrationWeightingAxes;
  /**
   * Optimization objective for the standard 10-parameter WiRE model:
   * - 'rms': standard least squares (minimizes overall RMS cm^-1, matching WiRE)
   * - 'equal-band': Y-balanced (1 / N_band) weighting (minimizes Equal-Band RMS across unique lines)
   * - 'balanced': X+Y balanced weighting (pulls sparse range ends & worst band means closest to 0)
   */
  objective?: CalibrationFitObjective;
}

export interface RefitWithoutOutliersResult {
  calInfo: GratingCalInfo;
  includedCount: number;
  excludedCount: number;
  baseRmsDeviation: number | null;
  rmsDeviation: number | null;
  weightedRmsDeviation: number | null;
  equalBandRmsDeviation: number | null;
  objective: CalibrationFitObjective;
  meanAbsErrorCm1: number | null;
  maxAbsErrorCm1: number | null;
  maxBandMeanErrorCm1: number | null;
}

export interface ExtendedChromaticFocalSample {
  wavenumberCm1: number;
  wavelengthNm: number;
  focalLengthMm: number;
  deltaFocalMm: number;
  deltaFocalPct: number;
}

export interface ExtendedChromaticModelResult {
  model: 'cauchy-quadratic';
  parameterCount: 11;
  zeroOffsetDeg: number;
  motorStepSizeStepsPerDeg: number;
  includedAngleDeg: number;
  focalLengthMm: number;
  focalChromaticLinearMm: number;
  focalChromaticQuadMm: number;
  referenceWavenumberCm1: number;
  lensCorrection: [number, number, number, number, number, number];
  inferredCentrePixel: number;
  inferredPixelWidthMm: number;
  errorRows: GratingCalErrorRow[];
  includedCount: number;
  excludedCount: number;
  baselineRmsDeviation: number | null;
  baselineEqualBandRmsDeviation: number | null;
  baselineMeanAbsErrorCm1: number | null;
  baselineMaxAbsErrorCm1: number | null;
  baselineMaxBandMeanErrorCm1: number | null;
  rmsDeviation: number;
  equalBandRmsDeviation: number | null;
  meanAbsErrorCm1: number;
  maxAbsErrorCm1: number;
  maxBandMeanErrorCm1: number;
  rmsImprovementCm1: number | null;
  rmsImprovementPct: number | null;
  focalShiftMinPct: number;
  focalShiftMaxPct: number;
  focalShiftSamples: ExtendedChromaticFocalSample[];
}

/**
 * Recalculate all 10 grating optical calibration parameters (Zero Offset, Included Angle,
 * Focal Length, Focal Correction, and 0th–5th order Lens Correction) using Renishaw WiRE's
 * 6-step Levenberg-Marquardt optimization on ONLY the non-excluded calibration error rows.
 *
 * Preserves the exact row ordering and `(lineCm1, pixel, step)` coordinates of `calInfo.errorRows`
 * so excluded outlier point keys remain stable for inspection, restoration, or further exclusion,
 * while updating every row's residual (`errorCm1`) and computing RMS strictly over included rows.
 */
function computeErrorDistributionStats(rows: readonly GratingCalErrorRow[]): {
  rms: number | null;
  equalBandRms: number | null;
  meanAbs: number | null;
  maxAbs: number | null;
  maxBandMean: number | null;
} {
  if (rows.length === 0) {
    return { rms: null, equalBandRms: null, meanAbs: null, maxAbs: null, maxBandMean: null };
  }
  let sse = 0;
  let sumAbs = 0;
  let maxAbs = 0;
  const byBand = new Map<string, number[]>();
  for (let i = 0; i < rows.length; i++) {
    const e = rows[i].errorCm1;
    sse += e * e;
    const ae = Math.abs(e);
    sumAbs += ae;
    if (ae > maxAbs) maxAbs = ae;
    const key = rows[i].lineCm1.toFixed(2);
    const list = byBand.get(key);
    if (list) list.push(e);
    else byBand.set(key, [e]);
  }
  let maxBandMean = 0;
  for (const list of byBand.values()) {
    let s = 0;
    for (let i = 0; i < list.length; i++) s += list[i];
    const m = Math.abs(s / list.length);
    if (m > maxBandMean) maxBandMean = m;
  }
  return {
    rms: Math.sqrt(sse / rows.length),
    equalBandRms: computeEqualBandRms([...rows]),
    meanAbs: sumAbs / rows.length,
    maxAbs,
    maxBandMean,
  };
}

export function refitGratingCalInfoWithoutOutliers(
  calInfo: GratingCalInfo,
  excludedIndices: ReadonlySet<number>,
  options?: RefitWithoutOutliersOptions,
): RefitWithoutOutliersResult {
  const totalRows = calInfo.errorRows.length;
  const includedRows: GratingCalErrorRow[] = [];
  for (let i = 0; i < totalRows; i++) {
    if (!excludedIndices.has(i)) {
      includedRows.push(calInfo.errorRows[i]);
    }
  }
  const includedCount = includedRows.length;
  const excludedCount = totalRows - includedCount;

  if (includedCount < 10) {
    throw new Error(
      `At least 10 non-excluded points are required to recalculate calibration parameters (${includedCount} remaining).`,
    );
  }

  const objective: CalibrationFitObjective =
    options?.objective ??
    (options?.weighting === 'weighted'
      ? options?.weightingAxes?.weightX === false && options?.weightingAxes?.weightY !== false
        ? 'equal-band'
        : 'balanced'
      : options?.weighting === 'unweighted'
        ? 'rms'
        : calInfo.weightingAxes != null || calInfo.weightedRmsDeviation != null
          ? calInfo.weightingAxes?.weightX === false && calInfo.weightingAxes?.weightY !== false
            ? 'equal-band'
            : 'balanced'
          : 'rms');

  const weighting: 'unweighted' | 'weighted' =
    options?.objective != null
      ? options.objective === 'balanced' || options.objective === 'equal-band'
        ? 'weighted'
        : 'unweighted'
      : options?.weighting ??
        (calInfo.weightingAxes != null || calInfo.weightedRmsDeviation != null
          ? 'weighted'
          : 'unweighted');
  const effectiveWeightingAxes: CalibrationWeightingAxes | null =
    weighting === 'weighted'
      ? options?.objective === 'equal-band'
        ? { weightX: false, weightY: true }
        : options?.objective === 'balanced'
          ? { weightX: true, weightY: true }
          : {
              weightX:
                options?.weightingAxes?.weightX ??
                calInfo.weightingAxes?.weightX ??
                DEFAULT_CALIBRATION_WEIGHTING_AXES.weightX,
              weightY:
                options?.weightingAxes?.weightY ??
                calInfo.weightingAxes?.weightY ??
                DEFAULT_CALIBRATION_WEIGHTING_AXES.weightY,
            }
      : null;
  const hasActiveWeighting = Boolean(
    effectiveWeightingAxes && (effectiveWeightingAxes.weightX || effectiveWeightingAxes.weightY),
  );

  const baseRmsDeviation =
    calInfo.rmsDeviation ??
    (totalRows > 0
      ? Math.sqrt(
          calInfo.errorRows.reduce((acc, r) => acc + r.errorCm1 * r.errorCm1, 0) / totalRows,
        )
      : null);

  const makeModel = (p: number[]): GratingCalInfo => ({
    ...calInfo,
    zeroOffsetDeg: p[0],
    includedAngleDeg: p[1],
    focalLengthMm: p[2],
    focalLengthCorrection: p[3],
    lensCorrection: [p[4], p[5], p[6], p[7], p[8], p[9]],
  });

  const fdSteps = [1e-6, 1e-4, 1e-3, 1e-8, 1e-4, 1e-6, 1e-9, 1e-11, 1e-14, 1e-17];

  const computeBalancedWeights = (
    fitRows: readonly GratingCalErrorRow[],
  ): number[] | undefined => {
    if (!hasActiveWeighting || !effectiveWeightingAxes) return undefined;
    return computeCalibrationPointWeights(fitRows, effectiveWeightingAxes);
  };

  const runLmStage = (
    startParams: number[],
    activeIndices: number[],
    maxIterations: number,
    stageOpts?: {
      weights?: number[];
      fdOverride?: Record<number, number>;
      softPriors?: Record<number, { target: number; weight: number }>;
      relTol?: number;
    },
  ): number[] => {
    let p = [...startParams];
    const m = activeIndices.length;
    const weights = stageOpts?.weights;
    const fdOverride = stageOpts?.fdOverride;
    const softPriors = stageOpts?.softPriors;
    const relTol = stageOpts?.relTol ?? 1e-12;
    let lambda = 1e-3;

    const evalObj = (cand: number[]): { obj: number; sse: number } => {
      const mod = makeModel(cand);
      let sse = 0;
      for (let i = 0; i < includedRows.length; i++) {
        const r = includedRows[i];
        const err = computeAbsWavenumberAtPixel(r.pixel, r.step, mod) - r.lineCm1;
        if (!Number.isFinite(err)) return { obj: Infinity, sse: Infinity };
        const w = weights ? weights[i] : 1;
        sse += w * err * err;
      }
      let obj = sse;
      if (softPriors) {
        for (const key of Object.keys(softPriors)) {
          const idx = Number(key);
          const pr = softPriors[idx];
          const diff = cand[idx] - pr.target;
          obj += pr.weight * diff * diff;
        }
      }
      return { obj, sse };
    };

    let current = evalObj(p);
    for (let iter = 0; iter < maxIterations; iter++) {
      const JTJ = Array.from({ length: m }, () => new Array<number>(m).fill(0));
      const JTr = new Array<number>(m).fill(0);
      const baseMod = makeModel(p);

      for (let i = 0; i < includedRows.length; i++) {
        const r = includedRows[i];
        const f0 = computeAbsWavenumberAtPixel(r.pixel, r.step, baseMod) - r.lineCm1;
        if (!Number.isFinite(f0)) continue;
        const w = weights ? weights[i] : 1;
        const J = new Array<number>(m).fill(0);
        for (let a = 0; a < m; a++) {
          const idx = activeIndices[a];
          const h = fdOverride?.[idx] ?? fdSteps[idx];
          const pPlus = [...p];
          pPlus[idx] += h;
          const pMinus = [...p];
          pMinus[idx] -= h;
          const fPlus = computeAbsWavenumberAtPixel(r.pixel, r.step, makeModel(pPlus)) - r.lineCm1;
          const fMinus = computeAbsWavenumberAtPixel(r.pixel, r.step, makeModel(pMinus)) - r.lineCm1;
          J[a] = Number.isFinite(fPlus) && Number.isFinite(fMinus) ? (fPlus - fMinus) / (2 * h) : 0;
        }
        for (let a = 0; a < m; a++) {
          JTr[a] += w * J[a] * f0;
          for (let b = a; b < m; b++) {
            JTJ[a][b] += w * J[a] * J[b];
          }
        }
      }

      if (softPriors) {
        for (let a = 0; a < m; a++) {
          const pr = softPriors[activeIndices[a]];
          if (pr) {
            JTJ[a][a] += pr.weight;
            JTr[a] += pr.weight * (p[activeIndices[a]] - pr.target);
          }
        }
      }

      const colScale = new Array<number>(m).fill(1);
      for (let a = 0; a < m; a++) {
        for (let b = 0; b < a; b++) JTJ[a][b] = JTJ[b][a];
        colScale[a] = Math.sqrt(Math.max(JTJ[a][a], 1e-30));
      }

      const normA = Array.from({ length: m }, (_, a) =>
        Array.from({ length: m }, (_, b) => {
          const val = JTJ[a][b] / (colScale[a] * colScale[b]);
          return a === b ? val + lambda : val;
        }),
      );
      const normB = JTr.map((v, a) => -v / colScale[a]);

      const normDelta = solveLinearSystem(normA, normB);
      if (!normDelta) {
        lambda *= 10;
        continue;
      }

      const nextP = [...p];
      for (let a = 0; a < m; a++) {
        nextP[activeIndices[a]] += normDelta[a] / colScale[a];
      }
      if (
        nextP[2] < 40 ||
        nextP[2] > 1000 ||
        nextP[1] < 2 ||
        nextP[1] > 80 ||
        Math.abs(nextP[0]) > 15
      ) {
        lambda *= 10;
        continue;
      }

      const next = evalObj(nextP);
      if (next.obj < current.obj) {
        const relImprove = (current.obj - next.obj) / Math.max(current.obj, 1e-18);
        p = nextP;
        current = next;
        lambda = Math.max(1e-12, lambda * 0.3);
        if (relImprove < relTol) break;
      } else {
        lambda *= 10;
        if (lambda > 1e12) break;
      }
    }
    return p;
  };

  // Gauge-fixing soft priors prevent collinear drift along (F <-> c1) and (zeroOffset <-> c0)
  const gaugeSoftPriors: Record<number, { target: number; weight: number }> = {
    4: { target: 0, weight: 1e-2 },
    5: { target: 1, weight: 50 },
  };

  let params = [
    calInfo.zeroOffsetDeg,
    calInfo.includedAngleDeg,
    calInfo.focalLengthMm,
    calInfo.focalLengthCorrection,
    calInfo.lensCorrection[0],
    calInfo.lensCorrection[1],
    calInfo.lensCorrection[2],
    calInfo.lensCorrection[3],
    calInfo.lensCorrection[4],
    calInfo.lensCorrection[5],
  ];

  const fitWeights = computeBalancedWeights(includedRows);

  // WiRE 6-step staged optimization strictly over includedRows
  params = runLmStage(params, [0], 40, { weights: fitWeights });
  params = runLmStage(params, [0, 1], 45, { weights: fitWeights });
  params = runLmStage(params, [0, 1, 2, 3], 55, { weights: fitWeights });
  params = runLmStage(params, [4, 5, 6, 7, 8, 9], 60, {
    weights: fitWeights,
    softPriors: gaugeSoftPriors,
  });
  params = runLmStage(params, [0], 45, {
    weights: fitWeights,
    fdOverride: { 0: 1e-8 },
    relTol: 1e-14,
  });

  const finalWeights = fitWeights;
  params = runLmStage(params, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 85, {
    weights: finalWeights,
    softPriors: gaugeSoftPriors,
    relTol: 1e-13,
  });

  const refitModel = makeModel(params);

  let includedSse = 0;
  let weightedSse = 0;
  let weightedSum = 0;
  let includedCursor = 0;
  const updatedIncludedRows: GratingCalErrorRow[] = [];

  const updatedAllRows: GratingCalErrorRow[] = calInfo.errorRows.map((row, index) => {
    const pred = computeAbsWavenumberAtPixel(row.pixel, row.step, refitModel);
    const err = Number.isFinite(pred) ? pred - row.lineCm1 : row.errorCm1;
    const roundedErr = Math.round(err * 10000) / 10000;
    const nextRow: GratingCalErrorRow = {
      lineCm1: row.lineCm1,
      pixel: row.pixel,
      step: row.step,
      errorCm1: roundedErr,
    };
    if (!excludedIndices.has(index)) {
      includedSse += err * err;
      if (finalWeights) {
        const w = finalWeights[includedCursor] ?? 1;
        weightedSse += w * err * err;
        weightedSum += w;
      }
      includedCursor += 1;
      updatedIncludedRows.push(nextRow);
    }
    return nextRow;
  });

  const rmsDeviation = Math.sqrt(includedSse / Math.max(1, includedCount));
  const weightedRmsDeviation =
    finalWeights && weightedSum > 0 ? Math.sqrt(weightedSse / weightedSum) : null;
  const distStats = computeErrorDistributionStats(updatedIncludedRows);

  const methodTag =
    objective === 'equal-band'
      ? 'Equal-Band (Y) 6-step fit'
      : effectiveWeightingAxes && hasActiveWeighting
        ? `Weighted (${formatCalibrationWeightingAxesLabel(effectiveWeightingAxes)}) 6-step fit`
        : '6-step fit';
  const sourceDetail =
    excludedCount > 0
      ? `Recalculated without ${excludedCount} excluded ${excludedCount === 1 ? 'point' : 'points'} (${methodTag})`
      : `Recalculated (${methodTag})`;

  const refittedCalInfo: GratingCalInfo = {
    ...refitModel,
    rmsDeviation,
    weightedRmsDeviation,
    weightingAxes: effectiveWeightingAxes,
    equalBandRmsDeviation: distStats.equalBandRms,
    sourceDetail,
    errorRows: updatedAllRows,
  };

  return {
    calInfo: refittedCalInfo,
    includedCount,
    excludedCount,
    baseRmsDeviation,
    rmsDeviation,
    weightedRmsDeviation,
    equalBandRmsDeviation: distStats.equalBandRms,
    objective,
    meanAbsErrorCm1: distStats.meanAbs,
    maxAbsErrorCm1: distStats.maxAbs,
    maxBandMeanErrorCm1: distStats.maxBandMean,
  };
}

/**
 * Forward dispersion equation for the optional 11-parameter Extended Chromatic Model.
 *
 * Keeps the exact Renishaw Czerny-Turner grating equation and 5th-order lens polynomial,
 * replacing the linear motor-step focal-length term `F0 + F1 * step` with a per-pixel
 * Cauchy refractive-index dispersion curve:
 *   u       = (nu_px / 10000)^2 - (nu_ref / 10000)^2   // (1 / lambda_um)^2 centered at nu_ref
 *   F_eff   = F0 + F1 * u + F2 * u^2
 *
 * Evaluated with 3 fixed-point iterations (converges to < 1e-10 cm^-1).
 */
export function computeExtendedChromaticAbsWavenumberAtPixel(
  pixel: number,
  motorStep: number,
  model: Pick<
    ExtendedChromaticModelResult,
    | 'zeroOffsetDeg'
    | 'motorStepSizeStepsPerDeg'
    | 'includedAngleDeg'
    | 'focalLengthMm'
    | 'focalChromaticLinearMm'
    | 'focalChromaticQuadMm'
    | 'referenceWavenumberCm1'
    | 'lensCorrection'
    | 'inferredCentrePixel'
    | 'inferredPixelWidthMm'
  >,
  grooveDensity: number,
  spectralOrder: number,
): number {
  const zeroRad = model.zeroOffsetDeg * DEG_TO_RAD;
  const stepRad = DEG_TO_RAD / model.motorStepSizeStepsPerDeg;
  const phiRad = model.includedAngleDeg * DEG_TO_RAD;
  const theta = motorStep * stepRad - zeroRad;
  const sinIn = Math.sin(theta + phiRad / 2);
  const gTerm = 10 * grooveDensity * spectralOrder;
  const dp = pixel - model.inferredCentrePixel;
  const pCorr = evalLensPoly(dp, model.lensCorrection);
  const yMm = -model.inferredPixelWidthMm * pCorr;
  const uRef = Math.pow(model.referenceWavenumberCm1 / 10000, 2);

  // Initial wavenumber estimate at center pixel
  const sinCenter = 2 * Math.sin(theta) * Math.cos(phiRad / 2);
  if (!Number.isFinite(sinCenter) || Math.abs(sinCenter) < 1e-12) return NaN;
  let wn = gTerm / sinCenter;

  for (let it = 0; it < 3; it++) {
    const u = Math.pow(wn / 10000, 2) - uRef;
    const fEff =
      model.focalLengthMm +
      model.focalChromaticLinearMm * u +
      model.focalChromaticQuadMm * u * u;
    if (!Number.isFinite(fEff) || Math.abs(fEff) < 1e-6) return NaN;
    const beta = Math.atan(yMm / fEff);
    const sinSum = sinIn + Math.sin(theta - phiRad / 2 + beta);
    if (!Number.isFinite(sinSum) || Math.abs(sinSum) < 1e-12) return NaN;
    wn = gTerm / sinSum;
  }
  return wn;
}

/**
 * Fit the optional 11-parameter Extended Chromatic Model (`F_eff(λ) = F0 + F1/λ² + F2/λ⁴`)
 * for side-by-side diagnostic comparison against the standard 10-parameter WiRE model.
 *
 * Does NOT mutate `calInfo` and is strictly for in-app comparison (standard WiRE exports
 * remain on the 10-parameter `F0 + F1 * step` model).
 */
export function fitExtendedChromaticModel(
  calInfo: GratingCalInfo,
  excludedIndices?: ReadonlySet<number>,
): ExtendedChromaticModelResult | null {
  const totalRows = calInfo.errorRows.length;
  const excluded = excludedIndices ?? new Set<number>();
  const includedRows: GratingCalErrorRow[] = [];
  for (let i = 0; i < totalRows; i++) {
    if (!excluded.has(i)) {
      includedRows.push(calInfo.errorRows[i]);
    }
  }
  const includedCount = includedRows.length;
  const excludedCount = totalRows - includedCount;
  if (includedCount < 12) return null;

  const groove = calInfo.grooveDensity;
  const order = calInfo.spectralOrder;
  const stepSize = calInfo.motorStepSizeStepsPerDeg;
  const centre = calInfo.inferredCentrePixel;
  const pitch = calInfo.inferredPixelWidthMm;
  const gTerm = 10 * groove * order;

  const minWn = includedRows.reduce((m, r) => Math.min(m, r.lineCm1), Infinity);
  const maxWn = includedRows.reduce((m, r) => Math.max(m, r.lineCm1), -Infinity);
  const refWn = includedRows.reduce((s, r) => s + r.lineCm1, 0) / includedCount;
  const uRef = Math.pow(refWn / 10000, 2);
  const meanStep = includedRows.reduce((s, r) => s + r.step, 0) / includedCount;

  // Parameter vector in well-conditioned normalized coordinates:
  // [zeroOffsetDeg, includedAngleDeg, f0Mm, f1MmPerU, f2MmPerU2, c0n, c1n, c2n, c3n, c4n, c5n]
  // where dp = (pixel - centre)/500 and pCorr = 500 * sum ckn * dp^k
  const f0Init = Math.max(
    40,
    Math.min(1000, calInfo.focalLengthMm + calInfo.focalLengthCorrection * meanStep),
  );
  const cInit = calInfo.lensCorrection.map((v, k) => (v * Math.pow(500, k)) / 500);
  let p = [calInfo.zeroOffsetDeg, calInfo.includedAngleDeg, f0Init, 0, 0, ...cInit];

  const evalNormalized = (cand: number[], pixel: number, step: number): number => {
    const zeroRad = cand[0] * DEG_TO_RAD;
    const phiRad = cand[1] * DEG_TO_RAD;
    const theta = step * (DEG_TO_RAD / stepSize) - zeroRad;
    const sinIn = Math.sin(theta + phiRad / 2);
    const sinCenter = 2 * Math.sin(theta) * Math.cos(phiRad / 2);
    if (!Number.isFinite(sinCenter) || Math.abs(sinCenter) < 1e-12) return NaN;

    const dp = (pixel - centre) / 500;
    let pc = 0;
    for (let k = 10; k >= 5; k--) pc = pc * dp + cand[k];
    const yMm = -pitch * pc * 500;

    let wn = gTerm / sinCenter;
    for (let it = 0; it < 3; it++) {
      const u = Math.pow(wn / 10000, 2) - uRef;
      const fEff = cand[2] + cand[3] * u + cand[4] * u * u;
      if (!Number.isFinite(fEff) || Math.abs(fEff) < 1e-6) return NaN;
      const beta = Math.atan(yMm / fEff);
      const sinSum = sinIn + Math.sin(theta - phiRad / 2 + beta);
      if (!Number.isFinite(sinSum) || Math.abs(sinSum) < 1e-12) return NaN;
      wn = gTerm / sinSum;
    }
    return wn;
  };

  // Run a 2-stage normalized LM: first converge the chromatic focal curve + geometry cleanly,
  // using scale-aware finite-difference steps so zero-initialized F1/F2 never hit cancellation.
  const extFdSteps = [
    1e-6, // zeroOffsetDeg
    1e-4, // includedAngleDeg
    1e-3, // F0 (mm)
    1e-4, // F1 (mm / u)
    1e-4, // F2 (mm / u^2)
    1e-6, // c0n
    1e-6, // c1n
    1e-6, // c2n
    1e-6, // c3n
    1e-6, // c4n
    1e-6, // c5n
  ];

  // Gentle gauge priors keep c0 near 0 px and c1 near 1 so F0 remains close to physical focal length (~200 mm)
  // while leaving RMS virtually indistinguishable from the unregularized optimum.
  const runExtLm = (
    startP: number[],
    activeIndices: number[],
    maxIterations: number,
    wC0: number,
    wC1: number,
  ): number[] => {
    let curP = [...startP];
    const ma = activeIndices.length;
    const evalObj = (cand: number[]): { obj: number; sse: number } => {
      let sse = 0;
      for (let i = 0; i < includedRows.length; i++) {
        const r = includedRows[i];
        const e = evalNormalized(cand, r.pixel, r.step) - r.lineCm1;
        if (!Number.isFinite(e)) return { obj: Infinity, sse: Infinity };
        sse += e * e;
      }
      const pen = wC0 * Math.pow(cand[5] * 500, 2) + wC1 * Math.pow(cand[6] - 1, 2);
      return { obj: sse + pen, sse };
    };

    let cur = evalObj(curP);
    let lambda = 1e-3;
    for (let iter = 0; iter < maxIterations; iter++) {
      const JTJ = Array.from({ length: ma }, () => new Array<number>(ma).fill(0));
      const JTr = new Array<number>(ma).fill(0);

      for (let i = 0; i < includedRows.length; i++) {
        const r = includedRows[i];
        const f0 = evalNormalized(curP, r.pixel, r.step) - r.lineCm1;
        if (!Number.isFinite(f0)) continue;
        const J = new Array<number>(ma);
        for (let a = 0; a < ma; a++) {
          const idx = activeIndices[a];
          const h = Math.max(extFdSteps[idx], Math.abs(curP[idx]) * 1e-6);
          const pp = [...curP];
          const pm = [...curP];
          pp[idx] += h;
          pm[idx] -= h;
          const fp = evalNormalized(pp, r.pixel, r.step);
          const fm = evalNormalized(pm, r.pixel, r.step);
          J[a] = Number.isFinite(fp) && Number.isFinite(fm) ? (fp - fm) / (2 * h) : 0;
        }
        for (let a = 0; a < ma; a++) {
          JTr[a] += J[a] * f0;
          for (let b = a; b < ma; b++) JTJ[a][b] += J[a] * J[b];
        }
      }

      for (let a = 0; a < ma; a++) {
        const idx = activeIndices[a];
        if (idx === 5 && wC0 > 0) {
          JTJ[a][a] += wC0 * 250000;
          JTr[a] += wC0 * 250000 * curP[5];
        } else if (idx === 6 && wC1 > 0) {
          JTJ[a][a] += wC1;
          JTr[a] += wC1 * (curP[6] - 1);
        }
      }

      const colScale = new Array<number>(ma);
      for (let a = 0; a < ma; a++) {
        for (let b = 0; b < a; b++) JTJ[a][b] = JTJ[b][a];
        colScale[a] = Math.sqrt(Math.max(JTJ[a][a], 1e-30));
      }

      const normA = Array.from({ length: ma }, (_, a) =>
        Array.from(
          { length: ma },
          (_, b) => JTJ[a][b] / (colScale[a] * colScale[b]) + (a === b ? lambda : 0),
        ),
      );
      const normB = JTr.map((v, a) => -v / colScale[a]);
      const normDelta = solveLinearSystem(normA, normB);
      if (!normDelta) {
        lambda *= 10;
        continue;
      }

      const nextP = [...curP];
      for (let a = 0; a < ma; a++) {
        nextP[activeIndices[a]] += normDelta[a] / colScale[a];
      }
      if (
        nextP[2] < 40 ||
        nextP[2] > 1000 ||
        nextP[1] < 2 ||
        nextP[1] > 80 ||
        Math.abs(nextP[0]) > 15
      ) {
        lambda *= 10;
        continue;
      }

      const next = evalObj(nextP);
      if (next.obj < cur.obj) {
        const rel = (cur.obj - next.obj) / Math.max(cur.obj, 1e-18);
        curP = nextP;
        cur = next;
        lambda = Math.max(1e-12, lambda * 0.3);
        if (rel < 1e-13) break;
      } else {
        lambda *= 10;
        if (lambda > 1e14) break;
      }
    }
    return curP;
  };

  // Stage 1: Fit chromatic focal length terms F0, F1, F2 (holding lens shape steady)
  p = runExtLm(p, [0, 1, 2, 3, 4], 45, 0, 0);
  // Stage 2: Joint 11-parameter fit with very light gauge prior on c0/c1 so F0 stays physical without biasing RMS
  p = runExtLm(p, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90, 1e-5, 0.25);

  const lensCorrection: [number, number, number, number, number, number] = [
    p[5] * 500,
    p[6],
    p[7] / 500,
    p[8] / (500 * 500),
    p[9] / (500 * 500 * 500),
    p[10] / (500 * 500 * 500 * 500),
  ];

  const baseModel: ExtendedChromaticModelResult = {
    model: 'cauchy-quadratic',
    parameterCount: 11,
    zeroOffsetDeg: p[0],
    motorStepSizeStepsPerDeg: stepSize,
    includedAngleDeg: p[1],
    focalLengthMm: p[2],
    focalChromaticLinearMm: p[3],
    focalChromaticQuadMm: p[4],
    referenceWavenumberCm1: refWn,
    lensCorrection,
    inferredCentrePixel: centre,
    inferredPixelWidthMm: pitch,
    errorRows: [],
    includedCount,
    excludedCount,
    baselineRmsDeviation: null,
    baselineEqualBandRmsDeviation: null,
    baselineMeanAbsErrorCm1: null,
    baselineMaxAbsErrorCm1: null,
    baselineMaxBandMeanErrorCm1: null,
    rmsDeviation: 0,
    equalBandRmsDeviation: null,
    meanAbsErrorCm1: 0,
    maxAbsErrorCm1: 0,
    maxBandMeanErrorCm1: 0,
    rmsImprovementCm1: null,
    rmsImprovementPct: null,
    focalShiftMinPct: 0,
    focalShiftMaxPct: 0,
    focalShiftSamples: [],
  };

  const baselineIncludedRows: GratingCalErrorRow[] = [];
  const extIncludedRows: GratingCalErrorRow[] = [];
  const extAllRows: GratingCalErrorRow[] = calInfo.errorRows.map((row, index) => {
    const pred = computeExtendedChromaticAbsWavenumberAtPixel(
      row.pixel,
      row.step,
      baseModel,
      groove,
      order,
    );
    const err = Number.isFinite(pred) ? pred - row.lineCm1 : row.errorCm1;
    const rounded = Math.round(err * 10000) / 10000;
    const nextRow: GratingCalErrorRow = {
      lineCm1: row.lineCm1,
      pixel: row.pixel,
      step: row.step,
      errorCm1: rounded,
    };
    if (!excluded.has(index)) {
      baselineIncludedRows.push(row);
      extIncludedRows.push(nextRow);
    }
    return nextRow;
  });

  const baseStats = computeErrorDistributionStats(baselineIncludedRows);
  const extStats = computeErrorDistributionStats(extIncludedRows);
  const extRms = extStats.rms ?? 0;
  const rmsImprovementCm1 = baseStats.rms !== null ? extRms - baseStats.rms : null;
  const rmsImprovementPct =
    baseStats.rms !== null && baseStats.rms > 1e-9
      ? ((baseStats.rms - extRms) / baseStats.rms) * 100
      : null;

  // Sample focal length variation across the calibration sweep
  const sampleCount = 5;
  const focalShiftSamples: ExtendedChromaticFocalSample[] = [];
  let focalShiftMinPct = 0;
  let focalShiftMaxPct = 0;
  for (let s = 0; s < sampleCount; s++) {
    const frac = sampleCount > 1 ? s / (sampleCount - 1) : 0.5;
    const wn = minWn + (maxWn - minWn) * frac;
    const u = Math.pow(wn / 10000, 2) - uRef;
    const focalLengthMm = p[2] + p[3] * u + p[4] * u * u;
    const deltaFocalMm = focalLengthMm - p[2];
    const deltaFocalPct = p[2] !== 0 ? (deltaFocalMm / p[2]) * 100 : 0;
    if (s === 0 || deltaFocalPct < focalShiftMinPct) focalShiftMinPct = deltaFocalPct;
    if (s === 0 || deltaFocalPct > focalShiftMaxPct) focalShiftMaxPct = deltaFocalPct;
    focalShiftSamples.push({
      wavenumberCm1: wn,
      wavelengthNm: wn > 0 ? 1e7 / wn : 0,
      focalLengthMm,
      deltaFocalMm,
      deltaFocalPct,
    });
  }

  return {
    ...baseModel,
    errorRows: extAllRows,
    baselineRmsDeviation: baseStats.rms,
    baselineEqualBandRmsDeviation: baseStats.equalBandRms,
    baselineMeanAbsErrorCm1: baseStats.meanAbs,
    baselineMaxAbsErrorCm1: baseStats.maxAbs,
    baselineMaxBandMeanErrorCm1: baseStats.maxBandMean,
    rmsDeviation: extRms,
    equalBandRmsDeviation: extStats.equalBandRms,
    meanAbsErrorCm1: extStats.meanAbs ?? 0,
    maxAbsErrorCm1: extStats.maxAbs ?? 0,
    maxBandMeanErrorCm1: extStats.maxBandMean ?? 0,
    rmsImprovementCm1,
    rmsImprovementPct,
    focalShiftMinPct,
    focalShiftMaxPct,
    focalShiftSamples,
  };
}




