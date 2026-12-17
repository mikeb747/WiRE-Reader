import { WdfDataType, WdfDataUnits, type WdfFile } from './types';
import type { SpectralTargetUnit } from './parser';

const HC_EV_CM = 1.239841984e-4; // h*c in eV·cm
const DEG_TO_RAD = Math.PI / 180;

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
  errorRows: GratingCalErrorRow[];
  uniqueSteps: number[];
  /** Detector optical centre pixel inferred from error rows (e.g. 517 for Centrus 1040px CCD) */
  inferredCentrePixel: number;
  /** Detector pixel pitch in mm inferred from error rows (e.g. 0.026 mm for Centrus CCD) */
  inferredPixelWidthMm: number;
  /** RMS discrepancy (cm^-1) between forward model and recorded Error column across errorRows */
  fitVerificationRmsDiff: number | null;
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

  const solvedStep = solveMotorStepForCenterWavenumber(centerWn, cal);
  if (!Number.isFinite(solvedStep)) {
    return {
      centerWavenumberCm1: centerWn,
      motorStep: null,
      stepSource: 'unavailable',
      isCalibratable: false,
    };
  }

  // When this spectrum matches one of the recorded calibration sweep steps (within ±2.5 steps),
  // use the exact integer motor step recorded in CalInfo.txt so peaks match the error table directly.
  if (cal.uniqueSteps.length > 0) {
    let nearestStep = cal.uniqueSteps[0];
    let nearestDist = Math.abs(nearestStep - solvedStep);
    for (let i = 1; i < cal.uniqueSteps.length; i++) {
      const d = Math.abs(cal.uniqueSteps[i] - solvedStep);
      if (d < nearestDist) {
        nearestDist = d;
        nearestStep = cal.uniqueSteps[i];
      }
    }
    if (nearestDist <= 2.5) {
      return {
        centerWavenumberCm1: centerWn,
        motorStep: nearestStep,
        stepSource: 'calInfoStep',
        isCalibratable: true,
      };
    }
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

function normalizeCalibrationPrefix(fileName: string): string {
  return fileName
    .replace(/\.(wdf|txt)$/i, '')
    .replace(/_[0-9a-f]{8}$/i, '')
    .replace(/_(GratingCalData|CalInfo|CalData)$/i, '')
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
 * Parse a single non-comment `.lns` line: `<absWavenumberCm1> [<expectedIntensity>]`.
 */
function parseLnsRow(trimmed: string): CalibrationLineEntry | null {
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

  for (let iter = 0; iter < 12; iter++) {
    const err = evalLensPoly(dp, c) - targetPCorr;
    if (Math.abs(err) < 1e-10) break;
    const deriv =
      c[1] + dp * (2 * c[2] + dp * (3 * c[3] + dp * (4 * c[4] + dp * 5 * c[5])));
    if (!Number.isFinite(deriv) || Math.abs(deriv) < 1e-12) break;
    dp -= err / deriv;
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

  // 1. Direct match against a recorded motor step in CalInfo.txt Error data (within ±2.5 steps)
  if (calInfo.uniqueSteps.length > 0 && Number.isFinite(motorStep)) {
    let nearestStep = calInfo.uniqueSteps[0];
    let nearestDist = Math.abs(nearestStep - motorStep);
    for (let i = 1; i < calInfo.uniqueSteps.length; i++) {
      const d = Math.abs(calInfo.uniqueSteps[i] - motorStep);
      if (d < nearestDist) {
        nearestDist = d;
        nearestStep = calInfo.uniqueSteps[i];
      }
    }
    if (nearestDist <= 2.5) {
      return {
        tracked: true,
        stepRows: calInfo.errorRows.filter((r) => r.step === nearestStep),
      };
    }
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

