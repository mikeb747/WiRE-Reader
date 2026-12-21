/**
 * System Sign-Off QA Report Engine
 *
 * Pure TypeScript checks that cross-reference loaded Renishaw `.wdf` scans
 * against the active Renishaw WiRE system registry (`.rrg` / `.reg`) before
 * final test sign-off and packing:
 *
 *   1. StreamLine MIF Verification — if any loaded `.wdf` scan has "Streamline"
 *      in its filename or title, confirm the corresponding laser's MIF value is
 *      calibrated away from the factory default (800).
 *   2. InGaAs Detector CCD Area Check — if an InGaAs detector is configured,
 *      confirm its CCD area is set to `1, 256, 512` (left, centre, right) rather
 *      than the misconfigured `10, 256, 510` default.
 *   3. InGaAs Detector Readout Direction Check — if an InGaAs detector is
 *      configured, confirm `roPos` / `ReadoutPositiveDirn` is not set backwards (0).
 *   4. CCD Line FWHM Check — for loaded "CCD Left/Centre/Right" or
 *      "1st lens left/centre/right" scans (spaces, underscores, or hyphens),
 *      fit the dominant line FWHM and verify it is under 4.0.
 *   5. System Calibration & Laser Registry Checks — surface grating calibration
 *      status, dark-current timestamp, and applicable WiRE/Virsa registry rules.
 */

import {
  evaluateRuleSuite,
  evaluateVirsaRules,
  virsaDefaultWavenumberRule,
  virsaLaserMinPowerRule,
  virsaSerialFolderMatchRule,
  type DetectorAreaRecord,
  type DetectorRecord,
  type LaserCalibrationRecord,
  type ParsedRegistry,
  type RegistryAnalysisSummary,
  type RuleResult,
} from '../registry';
import { fitPeakCurve, getSpectrum, interpolateAxisAtPixel, type WdfFile } from './wdf';
import { parseRrgBackupMeta } from './registryBackup';

export const DEFAULT_WIRE_MIF = 800;

export const CCD_FWHM_TARGET = 4.0;

export const EXPECTED_INGAAS_AREA = {
  left: 1,
  centre: 256,
  right: 512,
} as const;

export const KNOWN_BAD_INGAAS_AREA = {
  left: 10,
  centre: 256,
  right: 510,
} as const;

const STANDARD_RAMAN_WAVELENGTHS_NM = [
  244, 266, 325, 355, 405, 442, 457, 473, 488, 514, 532, 633, 638, 660, 785, 830, 1064,
] as const;

export type SignOffCheckStatus = 'pass' | 'fail' | 'warn' | 'skipped';

export interface SignOffEvidence {
  readonly label: string;
  readonly actual?: string | number | boolean | null;
  readonly expected?: string | number | boolean | null;
  readonly sectionPath?: string;
}

export interface SignOffFinding {
  readonly severity: 'error' | 'warning' | 'info';
  readonly message: string;
  readonly sectionPath?: string;
  readonly evidence?: readonly SignOffEvidence[];
}

export interface SignOffCheckResult {
  readonly id: string;
  readonly title: string;
  readonly category: 'StreamLine' | 'Detector' | 'Optics' | 'Calibration' | 'Registry';
  readonly priority: 'critical' | 'standard';
  readonly status: SignOffCheckStatus;
  readonly summary: string;
  readonly findings: readonly SignOffFinding[];
}

export interface StreamLineScanMatch {
  readonly sampleId: string;
  readonly fileName: string;
  readonly title: string;
  readonly detectedWavelengthNm: number | null;
  readonly matchedLasers: ReadonlyArray<{
    readonly laserKey: string;
    readonly laserName: string;
    readonly mif: number | null;
    readonly isDefaultMif: boolean;
    readonly sectionPath: string;
  }>;
  readonly status: SignOffCheckStatus;
  readonly note: string;
}

export interface LaserMifOverviewRow {
  readonly laserKey: string;
  readonly laserName: string;
  readonly wavelengthNm: string | null;
  readonly mif: number | null;
  readonly isDefaultMif: boolean;
  readonly hasStreamLineScan: boolean;
  readonly sectionPath: string;
}

export interface DetectorAreaSignOffRow {
  readonly detectorKey: string;
  readonly detectorName: string;
  readonly detectorId: number | null;
  readonly isInGaAs: boolean;
  readonly areaIndex: string;
  readonly subAreaIndex: string;
  readonly laserKey: string | null;
  readonly gratingName: string | null;
  readonly left: number | null;
  readonly centre: number | null;
  readonly right: number | null;
  readonly top: number | null;
  readonly bottom: number | null;
  readonly isExpectedInGaAsArea: boolean;
  readonly isKnownBadInGaAsArea: boolean;
  readonly sectionPath: string;
}

export interface DetectorSignOffRow {
  readonly detectorKey: string;
  readonly detectorName: string;
  readonly detectorId: number | null;
  readonly isInGaAs: boolean;
  readonly widthPixels: number | null;
  readonly heightPixels: number | null;
  readonly operatingTemperatureC: number | null;
  readonly readoutPositiveDirn: number | null;
  readonly readoutFromX2: number | null;
  readonly readoutYAxis: number | null;
  readonly readoutStatus: SignOffCheckStatus;
  readonly areaStatus: SignOffCheckStatus;
  readonly areas: readonly DetectorAreaSignOffRow[];
}

export interface SignOffSampleInput {
  readonly id: string;
  readonly fileName: string;
  readonly folderName?: string | null;
  readonly wdf: WdfFile;
}

export interface SignOffRegistryInput {
  readonly id: string;
  readonly fileName: string;
  readonly folderName?: string | null;
  readonly parsed: ParsedRegistry;
  readonly summary: RegistryAnalysisSummary;
}

export type CcdFwhmPosition = 'left' | 'centre' | 'right';

export interface CcdFwhmRow {
  readonly sampleId: string;
  readonly fileName: string;
  readonly title: string;
  readonly position: CcdFwhmPosition;
  readonly positionLabel: 'Left' | 'Centre' | 'Right';
  readonly detectedWavelengthNm: number | null;
  readonly peakPixel: number | null;
  readonly peakX: number | null;
  readonly xAxisUnits: string | null;
  readonly fwhm: number | null;
  readonly target: number;
  readonly rSquared: number | null;
  readonly fitModel: string | null;
  readonly status: SignOffCheckStatus;
  readonly note: string;
}

export interface SystemSignOffReport {
  readonly generatedAtIso: string;
  readonly registryFile: SignOffRegistryInput | null;
  readonly systemSerialNumber: string | null;
  readonly instrumentFamily: string;
  readonly wireVersion: string | null;
  readonly systemMifFallback: number | null;
  readonly overallStatus: SignOffCheckStatus;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly warnedCount: number;
  readonly skippedCount: number;
  readonly checks: readonly SignOffCheckResult[];
  readonly streamLineScans: readonly StreamLineScanMatch[];
  readonly laserMifRows: readonly LaserMifOverviewRow[];
  readonly detectorRows: readonly DetectorSignOffRow[];
  readonly inGaAsDetected: boolean;
  readonly ccdFwhmRows: readonly CcdFwhmRow[];
  readonly ccdFwhmMissingPositions: readonly CcdFwhmPosition[];
  readonly totalWdfCount: number;
  readonly totalRegistryCount: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseDatedSysStamp(fileName: string): { dateStamp: number; isSys: boolean } | null {
  const rrgMeta = parseRrgBackupMeta(fileName);
  if (rrgMeta) {
    return { dateStamp: rrgMeta.dateStamp, isSys: rrgMeta.kind === 'sys' };
  }
  const regMatch = fileName.trim().match(/^.+?_(\d{4})(\d{2})(\d{2})_(sys|usr|use)\.reg$/i);
  if (regMatch) {
    const [, yStr, mStr, dStr, kindRaw] = regMatch;
    const dateStamp = Number(yStr) * 10000 + Number(mStr) * 100 + Number(dStr);
    return { dateStamp, isSys: kindRaw.toLowerCase() === 'sys' };
  }
  return null;
}

/**
 * Selects the best system registry file (containing `HKLM\...\Systems\System0`)
 * for QA sign-off evaluation:
 *   1. If `explicitRegistryId` matches a loaded system registry, use it.
 *   2. Otherwise, pick the most recent dated `_sys.rrg` / `_sys.reg` system file.
 *   3. Otherwise, pick the first loaded system registry.
 */
export function selectDefaultSystemRegistry<T extends SignOffRegistryInput>(
  registryFiles: readonly T[],
  explicitRegistryId?: string | null,
): T | null {
  const systemRegistries = registryFiles.filter((r) => r.summary.activeSystemRoot !== null);
  if (systemRegistries.length === 0) {
    return null;
  }

  if (explicitRegistryId) {
    const exact = systemRegistries.find((r) => r.id === explicitRegistryId);
    if (exact) return exact;
  }

  let bestDated: { file: T; dateStamp: number; isSys: boolean } | null = null;
  for (const reg of systemRegistries) {
    const dated = parseDatedSysStamp(reg.fileName);
    if (!dated) continue;
    if (
      !bestDated ||
      (dated.isSys && !bestDated.isSys) ||
      (dated.isSys === bestDated.isSys && dated.dateStamp > bestDated.dateStamp)
    ) {
      bestDated = { file: reg, dateStamp: dated.dateStamp, isSys: dated.isSys };
    }
  }

  return bestDated?.file ?? systemRegistries[0];
}

export function isStreamLineScan(sample: Pick<SignOffSampleInput, 'fileName' | 'wdf'>): boolean {
  const title = sample.wdf.header.title ?? '';
  return /streamline/i.test(sample.fileName) || /streamline/i.test(title);
}

function snapToNominalWavelength(rawNm: number): number {
  let closest: number = Math.round(rawNm);
  let minDiff = Infinity;
  for (const std of STANDARD_RAMAN_WAVELENGTHS_NM) {
    const diff = Math.abs(rawNm - std);
    if (diff < minDiff) {
      minDiff = diff;
      closest = std;
    }
  }
  return minDiff <= 12 ? closest : Math.round(rawNm);
}

export function inferSampleWavelengthNm(
  sample: Pick<SignOffSampleInput, 'fileName' | 'wdf'>,
): number | null {
  const rawWdfNm = sample.wdf.summary.laserWavelengthNm ?? sample.wdf.header.laserWavelengthNm;
  if (typeof rawWdfNm === 'number' && Number.isFinite(rawWdfNm) && rawWdfNm >= 200 && rawWdfNm <= 2000) {
    return snapToNominalWavelength(rawWdfNm);
  }

  const sources = [sample.wdf.summary.laserName ?? '', sample.fileName, sample.wdf.header.title ?? ''];
  for (const text of sources) {
    const nmMatch = /\b(\d{3,4})\s*nm\b/i.exec(text);
    if (nmMatch) {
      const parsed = Number.parseInt(nmMatch[1], 10);
      if (parsed >= 200 && parsed <= 2000) {
        return snapToNominalWavelength(parsed);
      }
    }
  }

  for (const text of sources) {
    const bareMatch = /(?:^|[^0-9])(325|355|405|442|457|473|488|514|532|633|638|660|785|830|1064)(?:[^0-9]|$)/.exec(
      text,
    );
    if (bareMatch) {
      return Number.parseInt(bareMatch[1], 10);
    }
  }

  return null;
}

function parseLaserWavelengthNumeric(laser: LaserCalibrationRecord): number | null {
  if (laser.wavelengthNm) {
    const n = Number.parseInt(laser.wavelengthNm, 10);
    if (Number.isFinite(n) && n >= 200 && n <= 2000) {
      return snapToNominalWavelength(n);
    }
  }
  if (laser.wavenumber !== null && Number.isFinite(laser.wavenumber) && laser.wavenumber > 1000) {
    const wl = 1e7 / laser.wavenumber;
    if (wl >= 200 && wl <= 2000) {
      return snapToNominalWavelength(wl);
    }
  }
  return null;
}

function isDefaultMifValue(mif: number | null): boolean {
  if (mif === null || !Number.isFinite(mif)) return false;
  return Math.abs(mif - DEFAULT_WIRE_MIF) < 1e-6;
}

function formatMifNumber(mif: number | null): string {
  if (mif === null || !Number.isFinite(mif)) return 'Missing';
  return Number.isInteger(mif) ? String(mif) : Number(mif.toFixed(4)).toString();
}

function formatAreaTriple(area: Pick<DetectorAreaRecord, 'left' | 'centre' | 'right'>): string {
  const l = area.left ?? '—';
  const c = area.centre ?? '—';
  const r = area.right ?? '—';
  return `${l}, ${c}, ${r}`;
}

// ---------------------------------------------------------------------------
// 1. StreamLine MIF Verification
// ---------------------------------------------------------------------------

function evaluateStreamLineMif(
  samples: readonly SignOffSampleInput[],
  summary: RegistryAnalysisSummary | null,
): {
  check: SignOffCheckResult;
  streamLineScans: StreamLineScanMatch[];
  laserMifRows: LaserMifOverviewRow[];
} {
  const slSamples = samples.filter(isStreamLineScan);
  const lasers = summary?.lasers ?? [];
  const systemFallbackMif = summary?.metadata.microscopeImagingFactor ?? null;

  const streamLineWavelengths = new Set<number>();
  for (const s of slSamples) {
    const wl = inferSampleWavelengthNm(s);
    if (wl !== null) streamLineWavelengths.add(wl);
  }

  const laserMifRows: LaserMifOverviewRow[] = lasers.map((laser) => {
    const effectiveMif = laser.mif ?? systemFallbackMif;
    const wlNum = parseLaserWavelengthNumeric(laser);
    return {
      laserKey: laser.key,
      laserName: laser.laserName || laser.key,
      wavelengthNm: laser.wavelengthNm ?? (wlNum !== null ? String(wlNum) : null),
      mif: effectiveMif,
      isDefaultMif: isDefaultMifValue(effectiveMif),
      hasStreamLineScan: wlNum !== null && streamLineWavelengths.has(wlNum),
      sectionPath: `${laser.sectionPath}\\MIF`,
    };
  });

  if (slSamples.length === 0) {
    const defaultCount = laserMifRows.filter((l) => l.isDefaultMif).length;
    const note =
      summary === null
        ? 'No StreamLine .wdf scans detected in the loaded files.'
        : defaultCount > 0
          ? `No StreamLine .wdf scans loaded. (${defaultCount} of ${laserMifRows.length} configured laser(s) currently have default MIF = ${DEFAULT_WIRE_MIF}.)`
          : `No StreamLine .wdf scans loaded. All ${laserMifRows.length} configured laser(s) have non-default MIF values.`;

    return {
      check: {
        id: 'streamline-mif',
        title: 'StreamLine MIF Calibration',
        category: 'StreamLine',
        priority: 'critical',
        status: 'skipped',
        summary: note,
        findings: [],
      },
      streamLineScans: [],
      laserMifRows,
    };
  }

  if (!summary) {
    const streamLineScans: StreamLineScanMatch[] = slSamples.map((sample) => {
      const wl = inferSampleWavelengthNm(sample);
      return {
        sampleId: sample.id,
        fileName: sample.fileName,
        title: sample.wdf.header.title ?? '',
        detectedWavelengthNm: wl,
        matchedLasers: [],
        status: 'warn',
        note: 'System registry (.rrg / .reg) not loaded — cannot verify MIF.',
      };
    });

    return {
      check: {
        id: 'streamline-mif',
        title: 'StreamLine MIF Calibration',
        category: 'StreamLine',
        priority: 'critical',
        status: 'warn',
        summary: `${slSamples.length} StreamLine scan(s) detected, but no system registry (.rrg / .reg) is loaded to verify MIF.`,
        findings: [
          {
            severity: 'warning',
            message:
              'Load the system registry export (<Serial>_YYYYMMDD_sys.rrg) to verify that MIF is calibrated away from 800.',
          },
        ],
      },
      streamLineScans,
      laserMifRows,
    };
  }

  const streamLineScans: StreamLineScanMatch[] = [];
  const findings: SignOffFinding[] = [];
  const seenFindingKeys = new Set<string>();
  let hasFail = false;
  let hasWarn = false;

  for (const sample of slSamples) {
    const wl = inferSampleWavelengthNm(sample);
    const matchingLasers =
      wl !== null
        ? lasers.filter((laser) => {
            const lWl = parseLaserWavelengthNumeric(laser);
            return lWl !== null && Math.abs(lWl - wl) <= 12;
          })
        : [];

    if (wl === null) {
      hasWarn = true;
      streamLineScans.push({
        sampleId: sample.id,
        fileName: sample.fileName,
        title: sample.wdf.header.title ?? '',
        detectedWavelengthNm: null,
        matchedLasers: [],
        status: 'warn',
        note: 'Could not determine laser wavelength from StreamLine scan metadata or filename.',
      });
      findings.push({
        severity: 'warning',
        message: `StreamLine scan "${sample.fileName}" has no identifiable laser wavelength to match against the registry.`,
      });
      continue;
    }

    if (matchingLasers.length === 0) {
      hasWarn = true;
      streamLineScans.push({
        sampleId: sample.id,
        fileName: sample.fileName,
        title: sample.wdf.header.title ?? '',
        detectedWavelengthNm: wl,
        matchedLasers: [],
        status: 'warn',
        note: `No ${wl} nm laser found in the selected system registry.`,
      });
      const fk = `missing-laser-${wl}`;
      if (!seenFindingKeys.has(fk)) {
        seenFindingKeys.add(fk);
        findings.push({
          severity: 'warning',
          message: `StreamLine scan "${sample.fileName}" uses ${wl} nm, but no ${wl} nm laser exists in the selected registry.`,
          evidence: [{ label: 'Scan Wavelength', actual: `${wl} nm` }],
        });
      }
      continue;
    }

    const matchedLaserDetails = matchingLasers.map((laser) => {
      const effectiveMif = laser.mif ?? systemFallbackMif;
      return {
        laserKey: laser.key,
        laserName: laser.laserName || laser.key,
        mif: effectiveMif,
        isDefaultMif: isDefaultMifValue(effectiveMif),
        sectionPath: `${laser.sectionPath}\\MIF`,
      };
    });

    const badLasers = matchedLaserDetails.filter(
      (l) => l.mif === null || !Number.isFinite(l.mif) || l.mif <= 0 || l.isDefaultMif,
    );

    if (badLasers.length > 0) {
      hasFail = true;
      const summaryParts = badLasers.map(
        (l) => `${l.laserName} (${l.laserKey}): MIF = ${formatMifNumber(l.mif)}`,
      );
      streamLineScans.push({
        sampleId: sample.id,
        fileName: sample.fileName,
        title: sample.wdf.header.title ?? '',
        detectedWavelengthNm: wl,
        matchedLasers: matchedLaserDetails,
        status: 'fail',
        note: `MIF not calibrated (still default ${DEFAULT_WIRE_MIF} or missing): ${summaryParts.join(', ')}`,
      });

      for (const bad of badLasers) {
        const fk = `bad-mif-${bad.laserKey}`;
        if (!seenFindingKeys.has(fk)) {
          seenFindingKeys.add(fk);
          findings.push({
            severity: 'error',
            sectionPath: bad.sectionPath,
            message: bad.isDefaultMif
              ? `StreamLine scan detected for ${wl} nm, but ${bad.laserName} (${bad.laserKey}) still has factory default MIF = ${DEFAULT_WIRE_MIF}.`
              : `StreamLine scan detected for ${wl} nm, but ${bad.laserName} (${bad.laserKey}) has missing or invalid MIF (${formatMifNumber(bad.mif)}).`,
            evidence: [
              {
                label: `${bad.laserKey} MIF`,
                actual: formatMifNumber(bad.mif),
                expected: `Calibrated value != ${DEFAULT_WIRE_MIF}`,
                sectionPath: bad.sectionPath,
              },
              {
                label: 'Triggering StreamLine Scan',
                actual: sample.fileName,
              },
            ],
          });
        }
      }
    } else {
      const summaryParts = matchedLaserDetails.map(
        (l) => `${l.laserName}: MIF = ${formatMifNumber(l.mif)}`,
      );
      streamLineScans.push({
        sampleId: sample.id,
        fileName: sample.fileName,
        title: sample.wdf.header.title ?? '',
        detectedWavelengthNm: wl,
        matchedLasers: matchedLaserDetails,
        status: 'pass',
        note: `Calibrated (${summaryParts.join(', ')})`,
      });
    }
  }

  const status: SignOffCheckStatus = hasFail ? 'fail' : hasWarn ? 'warn' : 'pass';
  const checkSummary = hasFail
    ? `One or more lasers with StreamLine scans still have MIF set to factory default (${DEFAULT_WIRE_MIF}) or missing.`
    : hasWarn
      ? `StreamLine scan(s) detected, but laser matching could not be fully verified against this registry.`
      : `All ${slSamples.length} StreamLine scan(s) match lasers with calibrated MIF values (not default ${DEFAULT_WIRE_MIF}).`;

  return {
    check: {
      id: 'streamline-mif',
      title: 'StreamLine MIF Calibration',
      category: 'StreamLine',
      priority: 'critical',
      status,
      summary: checkSummary,
      findings,
    },
    streamLineScans,
    laserMifRows,
  };
}

// ---------------------------------------------------------------------------
// 2. InGaAs Detector CCD Area & Readout Direction Checks
// ---------------------------------------------------------------------------

function buildDetectorSignOffRow(det: DetectorRecord): DetectorSignOffRow {
  const detectorName = det.displayName || det.identifier || det.key;

  const areas: DetectorAreaSignOffRow[] = det.areas.map((area) => {
    const isExpected =
      area.left === EXPECTED_INGAAS_AREA.left &&
      area.centre === EXPECTED_INGAAS_AREA.centre &&
      area.right === EXPECTED_INGAAS_AREA.right;
    const isKnownBad =
      area.left === KNOWN_BAD_INGAAS_AREA.left &&
      area.centre === KNOWN_BAD_INGAAS_AREA.centre &&
      area.right === KNOWN_BAD_INGAAS_AREA.right;

    return {
      detectorKey: det.key,
      detectorName,
      detectorId: det.detectorId,
      isInGaAs: det.isInGaAs,
      areaIndex: area.areaIndex,
      subAreaIndex: area.subAreaIndex,
      laserKey: area.laserKey,
      gratingName: area.gratingName,
      left: area.left,
      centre: area.centre,
      right: area.right,
      top: area.top,
      bottom: area.bottom,
      isExpectedInGaAsArea: isExpected,
      isKnownBadInGaAsArea: isKnownBad,
      sectionPath: area.sectionPath,
    };
  });

  let readoutStatus: SignOffCheckStatus = 'skipped';
  if (det.readoutPositiveDirn === 0) {
    readoutStatus = 'fail';
  } else if (det.readoutPositiveDirn === 1) {
    readoutStatus = 'pass';
  } else if (det.isInGaAs) {
    readoutStatus = 'warn';
  }

  let areaStatus: SignOffCheckStatus = 'skipped';
  if (det.isInGaAs) {
    if (areas.length === 0) {
      areaStatus = 'warn';
    } else if (areas.every((a) => a.isExpectedInGaAsArea)) {
      areaStatus = 'pass';
    } else {
      areaStatus = 'fail';
    }
  }

  return {
    detectorKey: det.key,
    detectorName,
    detectorId: det.detectorId,
    isInGaAs: det.isInGaAs,
    widthPixels: det.widthPixels,
    heightPixels: det.heightPixels,
    operatingTemperatureC: det.operatingTemperatureC,
    readoutPositiveDirn: det.readoutPositiveDirn,
    readoutFromX2: det.readoutFromX2,
    readoutYAxis: det.readoutYAxis,
    readoutStatus,
    areaStatus,
    areas,
  };
}

function evaluateInGaAsChecks(summary: RegistryAnalysisSummary | null): {
  areaCheck: SignOffCheckResult;
  readoutCheck: SignOffCheckResult;
  detectorRows: DetectorSignOffRow[];
  inGaAsDetected: boolean;
} {
  if (!summary) {
    return {
      areaCheck: {
        id: 'ingaas-ccd-area',
        title: 'InGaAs Detector CCD Area (1, 256, 512)',
        category: 'Detector',
        priority: 'critical',
        status: 'skipped',
        summary: 'Load a system registry (.rrg / .reg) to inspect detector configuration and CCD areas.',
        findings: [],
      },
      readoutCheck: {
        id: 'ingaas-readout-direction',
        title: 'InGaAs Detector Readout Direction',
        category: 'Detector',
        priority: 'critical',
        status: 'skipped',
        summary: 'Load a system registry (.rrg / .reg) to inspect detector readout direction.',
        findings: [],
      },
      detectorRows: [],
      inGaAsDetected: false,
    };
  }

  const detectorRows = summary.detectors.map(buildDetectorSignOffRow);
  const inGaAsRows = detectorRows.filter((d) => d.isInGaAs);
  const inGaAsDetected = inGaAsRows.length > 0;

  if (!inGaAsDetected) {
    const detNames =
      detectorRows.length > 0
        ? detectorRows.map((d) => d.detectorName).join(', ')
        : 'none detected';
    return {
      areaCheck: {
        id: 'ingaas-ccd-area',
        title: 'InGaAs Detector CCD Area (1, 256, 512)',
        category: 'Detector',
        priority: 'critical',
        status: 'skipped',
        summary: `No InGaAs detector configured on this system (detectors found: ${detNames}).`,
        findings: [],
      },
      readoutCheck: {
        id: 'ingaas-readout-direction',
        title: 'InGaAs Detector Readout Direction',
        category: 'Detector',
        priority: 'critical',
        status: 'skipped',
        summary: `No InGaAs detector configured on this system (detectors found: ${detNames}).`,
        findings: [],
      },
      detectorRows,
      inGaAsDetected: false,
    };
  }

  // Evaluate CCD Areas for every InGaAs detector
  const areaFindings: SignOffFinding[] = [];
  let areaFail = false;
  let areaWarn = false;
  let totalInGaAsAreas = 0;

  for (const det of inGaAsRows) {
    if (det.areas.length === 0) {
      areaWarn = true;
      areaFindings.push({
        severity: 'warning',
        message: `InGaAs detector "${det.detectorName}" (detID ${det.detectorId ?? '?'}) has no CCD area entries under CCD\\<n>\\Areas.`,
      });
      continue;
    }

    for (const area of det.areas) {
      totalInGaAsAreas += 1;
      if (!area.isExpectedInGaAsArea) {
        areaFail = true;
        const contextLabel = [area.laserKey, area.gratingName].filter(Boolean).join(' / ');
        const contextSuffix = contextLabel ? ` [${contextLabel}]` : '';
        const badDefaultNote = area.isKnownBadInGaAsArea
          ? ' (matches known misconfigured 10, 256, 510 setting)'
          : '';
        areaFindings.push({
          severity: 'error',
          sectionPath: area.sectionPath,
          message: `InGaAs "${det.detectorName}" CCD\\${area.areaIndex}\\Areas\\${area.subAreaIndex}${contextSuffix} is set to ${formatAreaTriple(area)}${badDefaultNote}; expected 1, 256, 512.`,
          evidence: [
            {
              label: 'Left, Centre, Right',
              actual: formatAreaTriple(area),
              expected: '1, 256, 512',
              sectionPath: area.sectionPath,
            },
          ],
        });
      }
    }
  }

  const areaStatus: SignOffCheckStatus = areaFail ? 'fail' : areaWarn ? 'warn' : 'pass';
  const areaCheck: SignOffCheckResult = {
    id: 'ingaas-ccd-area',
    title: 'InGaAs Detector CCD Area (1, 256, 512)',
    category: 'Detector',
    priority: 'critical',
    status: areaStatus,
    summary: areaFail
      ? `InGaAs CCD area mismatch detected — expected Left=1, Centre=256, Right=512 (not 10, 256, 510).`
      : areaWarn
        ? `InGaAs detector detected, but CCD area entries could not be found in the registry.`
        : `All ${totalInGaAsAreas} InGaAs CCD area(s) are correctly configured as 1, 256, 512.`,
    findings: areaFindings,
  };

  // Evaluate Readout Direction for every InGaAs detector
  const readoutFindings: SignOffFinding[] = [];
  let readoutFail = false;
  let readoutWarn = false;

  for (const det of inGaAsRows) {
    if (det.readoutPositiveDirn === 0) {
      readoutFail = true;
      readoutFindings.push({
        severity: 'error',
        message: `InGaAs detector "${det.detectorName}" readout direction is set backwards (roPos / ReadoutPositiveDirn = 0; expected 1).`,
        evidence: [
          {
            label: 'ReadoutPositiveDirn (roPos)',
            actual: det.readoutPositiveDirn,
            expected: 1,
          },
          ...(det.readoutFromX2 !== null
            ? [{ label: 'Readout from X2 (readDirX2)', actual: det.readoutFromX2 }]
            : []),
        ],
      });
    } else if (det.readoutPositiveDirn === null) {
      readoutWarn = true;
      readoutFindings.push({
        severity: 'warning',
        message: `InGaAs detector "${det.detectorName}" has no roPos / ReadoutPositiveDirn parameter recorded in CCD\\Params.`,
      });
    }
  }

  const readoutStatus: SignOffCheckStatus = readoutFail ? 'fail' : readoutWarn ? 'warn' : 'pass';
  const readoutCheck: SignOffCheckResult = {
    id: 'ingaas-readout-direction',
    title: 'InGaAs Detector Readout Direction',
    category: 'Detector',
    priority: 'critical',
    status: readoutStatus,
    summary: readoutFail
      ? `InGaAs detector readout direction is set backwards (roPos = 0).`
      : readoutWarn
        ? `InGaAs detector readout direction parameter (roPos) was not found in the registry.`
        : `All ${inGaAsRows.length} InGaAs detector(s) have normal positive readout direction (roPos = 1).`,
    findings: readoutFindings,
  };

  return { areaCheck, readoutCheck, detectorRows, inGaAsDetected };
}

// ---------------------------------------------------------------------------
// 3. CCD Left / Centre / Right (1st Lens) Line FWHM Verification
// ---------------------------------------------------------------------------

const CCD_FWHM_POSITION_ORDER: Record<CcdFwhmPosition, number> = {
  left: 0,
  centre: 1,
  right: 2,
};

const CCD_FWHM_POSITION_LABELS: Record<CcdFwhmPosition, 'Left' | 'Centre' | 'Right'> = {
  left: 'Left',
  centre: 'Centre',
  right: 'Right',
};

const CCD_FWHM_MATCH_RE =
  /(?:^|\b)(?:ccd|1st\s*lens|first\s*lens)\s*(?:[a-z0-9]+\s+){0,2}(left|centre|center|right)\b/i;

const CCD_FWHM_EXTRA_DATA_BARE_RE = /^(?:\d{3,4}\s*nm\s+)?(left|centre|center|right)$/i;

const EXTRA_DATA_SEGMENT_RE = /^extra[\s_-]*data$/i;

export function isExtraDataFolder(folderName?: string | null): boolean {
  if (!folderName) return false;
  return folderName
    .split(/[\\/]+/)
    .some((segment) => EXTRA_DATA_SEGMENT_RE.test(segment.trim()));
}

function normalizeMatchText(raw: string): string {
  return raw
    .replace(/\.wdf$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function classifyCcdFwhmSample(
  sample: Pick<SignOffSampleInput, 'fileName' | 'wdf' | 'folderName'>,
): CcdFwhmPosition | null {
  const candidates = [sample.fileName, sample.wdf.header.title ?? ''];
  const inExtraData = isExtraDataFolder(sample.folderName);

  for (const raw of candidates) {
    if (!raw) continue;
    const normalized = normalizeMatchText(raw);
    const match =
      CCD_FWHM_MATCH_RE.exec(normalized) ??
      (inExtraData ? CCD_FWHM_EXTRA_DATA_BARE_RE.exec(normalized) : null);
    if (match) {
      const token = match[1].toLowerCase();
      if (token === 'left') return 'left';
      if (token === 'right') return 'right';
      return 'centre';
    }
  }
  return null;
}

function measureDominantLineFwhm(wdf: WdfFile): {
  peakPixel: number | null;
  peakX: number | null;
  xAxisUnits: string | null;
  fwhm: number | null;
  rSquared: number | null;
  fitModel: string | null;
  errorNote: string | null;
} {
  const xAxisUnits = wdf.xAxis?.unitsName ?? null;
  if (wdf.header.spectraCollected < 1 || wdf.header.pointsPerSpectrum < 3) {
    return {
      peakPixel: null,
      peakX: null,
      xAxisUnits,
      fwhm: null,
      rSquared: null,
      fitModel: null,
      errorNote: 'Spectrum contains fewer than 3 data points.',
    };
  }

  const intensities = getSpectrum(wdf, 0);
  if (!intensities || intensities.length < 3) {
    return {
      peakPixel: null,
      peakX: null,
      xAxisUnits,
      fwhm: null,
      rSquared: null,
      fitModel: null,
      errorNote: 'Unable to read spectrum intensities.',
    };
  }

  let peakIdx = 0;
  let maxVal = intensities[0];
  let minVal = intensities[0];
  for (let i = 1; i < intensities.length; i += 1) {
    const v = intensities[i];
    if (!Number.isFinite(v)) continue;
    if (!Number.isFinite(maxVal) || v > maxVal) {
      maxVal = v;
      peakIdx = i;
    }
    if (!Number.isFinite(minVal) || v < minVal) {
      minVal = v;
    }
  }

  if (!Number.isFinite(maxVal) || !Number.isFinite(minVal) || maxVal - minVal <= 0) {
    return {
      peakPixel: null,
      peakX: null,
      xAxisUnits,
      fwhm: null,
      rSquared: null,
      fitModel: null,
      errorNote: 'Spectrum is flat — no peak detected.',
    };
  }

  const xValues = wdf.xAxis?.values;
  const fitOpts = xValues && xValues.length === intensities.length ? { xValues } : undefined;

  let fit = fitPeakCurve(intensities, peakIdx, 'renishawWire', fitOpts);
  if (fit.isFallback || fit.fwhm === null || !Number.isFinite(fit.fwhm)) {
    const fallbackFit = fitPeakCurve(intensities, peakIdx, 'auto', fitOpts);
    if (!fallbackFit.isFallback && fallbackFit.fwhm !== null && Number.isFinite(fallbackFit.fwhm)) {
      fit = fallbackFit;
    }
  }

  if (fit.isFallback || fit.fwhm === null || !Number.isFinite(fit.fwhm) || fit.fwhm <= 0) {
    return {
      peakPixel: peakIdx,
      peakX: xValues && xValues.length === intensities.length ? interpolateAxisAtPixel(xValues, peakIdx) : peakIdx,
      xAxisUnits,
      fwhm: null,
      rSquared: null,
      fitModel: fit.modelLabel,
      errorNote: 'Could not obtain a valid curve fit for the dominant line.',
    };
  }

  const peakX =
    xValues && xValues.length === intensities.length
      ? interpolateAxisAtPixel(xValues, fit.xPeak)
      : fit.xPeak;

  return {
    peakPixel: fit.xPeak,
    peakX,
    xAxisUnits,
    fwhm: fit.fwhm,
    rSquared: fit.wireFit?.rSquared ?? null,
    fitModel: fit.modelLabel,
    errorNote: null,
  };
}

function evaluateCcdFwhmCheck(samples: readonly SignOffSampleInput[]): {
  check: SignOffCheckResult;
  rows: CcdFwhmRow[];
  missingPositions: CcdFwhmPosition[];
} {
  const hasExtraDataFolder = samples.some((s) => isExtraDataFolder(s.folderName));
  const matched: Array<{ sample: SignOffSampleInput; position: CcdFwhmPosition }> = [];
  for (const sample of samples) {
    const position = classifyCcdFwhmSample(sample);
    if (position) {
      matched.push({ sample, position });
    }
  }

  if (matched.length === 0) {
    if (hasExtraDataFolder) {
      return {
        check: {
          id: 'ccd-line-fwhm',
          title: `CCD Line FWHM (< ${CCD_FWHM_TARGET.toFixed(1)})`,
          category: 'Optics',
          priority: 'critical',
          status: 'warn',
          summary:
            '"Extra Data" folder is loaded, but no CCD Left / Centre / Right (or 1st lens) .wdf scans were found.',
          findings: [
            {
              severity: 'warning',
              message:
                'Expected CCD Left, CCD Centre, and CCD Right (or 1st lens left/centre/right) .wdf scans in the "Extra Data" folder.',
            },
          ],
        },
        rows: [],
        missingPositions: ['left', 'centre', 'right'],
      };
    }

    return {
      check: {
        id: 'ccd-line-fwhm',
        title: `CCD Line FWHM (< ${CCD_FWHM_TARGET.toFixed(1)})`,
        category: 'Optics',
        priority: 'critical',
        status: 'skipped',
        summary: 'No CCD Left / Centre / Right (or 1st lens) .wdf scans loaded.',
        findings: [],
      },
      rows: [],
      missingPositions: ['left', 'centre', 'right'],
    };
  }

  matched.sort((a, b) => {
    const posDiff = CCD_FWHM_POSITION_ORDER[a.position] - CCD_FWHM_POSITION_ORDER[b.position];
    if (posDiff !== 0) return posDiff;
    return a.sample.fileName.localeCompare(b.sample.fileName);
  });

  const rows: CcdFwhmRow[] = [];
  const findings: SignOffFinding[] = [];
  const foundPositions = new Set<CcdFwhmPosition>();
  let hasFail = false;
  let hasWarn = false;

  for (const { sample, position } of matched) {
    foundPositions.add(position);
    const positionLabel = CCD_FWHM_POSITION_LABELS[position];
    const measured = measureDominantLineFwhm(sample.wdf);
    const detectedWavelengthNm = inferSampleWavelengthNm(sample);

    if (measured.fwhm === null) {
      hasWarn = true;
      rows.push({
        sampleId: sample.id,
        fileName: sample.fileName,
        title: sample.wdf.header.title ?? '',
        position,
        positionLabel,
        detectedWavelengthNm,
        peakPixel: measured.peakPixel,
        peakX: measured.peakX,
        xAxisUnits: measured.xAxisUnits,
        fwhm: null,
        target: CCD_FWHM_TARGET,
        rSquared: null,
        fitModel: measured.fitModel,
        status: 'warn',
        note: measured.errorNote ?? 'Peak FWHM could not be measured.',
      });
      findings.push({
        severity: 'warning',
        message: `CCD ${positionLabel} scan "${sample.fileName}": ${measured.errorNote ?? 'could not fit dominant line FWHM.'}`,
      });
      continue;
    }

    const passed = measured.fwhm < CCD_FWHM_TARGET;
    const status: SignOffCheckStatus = passed ? 'pass' : 'fail';
    if (!passed) {
      hasFail = true;
      findings.push({
        severity: 'error',
        message: `CCD ${positionLabel} scan "${sample.fileName}" has FWHM = ${measured.fwhm.toFixed(2)} (must be under ${CCD_FWHM_TARGET.toFixed(1)}).`,
        evidence: [
          {
            label: 'Measured FWHM',
            actual: measured.fwhm.toFixed(2),
            expected: `< ${CCD_FWHM_TARGET.toFixed(1)}`,
          },
          ...(measured.peakX !== null
            ? [{ label: 'Peak X', actual: measured.peakX.toFixed(2) }]
            : []),
        ],
      });
    }

    rows.push({
      sampleId: sample.id,
      fileName: sample.fileName,
      title: sample.wdf.header.title ?? '',
      position,
      positionLabel,
      detectedWavelengthNm,
      peakPixel: measured.peakPixel,
      peakX: measured.peakX,
      xAxisUnits: measured.xAxisUnits,
      fwhm: measured.fwhm,
      target: CCD_FWHM_TARGET,
      rSquared: measured.rSquared,
      fitModel: measured.fitModel,
      status,
      note: passed
        ? `Within target (< ${CCD_FWHM_TARGET.toFixed(1)})`
        : `Exceeds target of < ${CCD_FWHM_TARGET.toFixed(1)}`,
    });
  }

  const allPositions: readonly CcdFwhmPosition[] = ['left', 'centre', 'right'];
  const missingPositions = allPositions.filter((p) => !foundPositions.has(p));
  if (missingPositions.length > 0) {
    hasWarn = true;
    const missingLabels = missingPositions.map((p) => CCD_FWHM_POSITION_LABELS[p]).join(', ');
    findings.push({
      severity: 'warning',
      message: hasExtraDataFolder
        ? `Missing CCD position scan(s) in "Extra Data": ${missingLabels}.`
        : `Missing CCD position scan(s): ${missingLabels}.`,
    });
  }

  const failCount = rows.filter((r) => r.status === 'fail').length;
  const passCount = rows.filter((r) => r.status === 'pass').length;
  const status: SignOffCheckStatus = hasFail ? 'fail' : hasWarn ? 'warn' : 'pass';
  const summary = hasFail
    ? `${failCount} of ${rows.length} CCD line scan(s) exceed the FWHM < ${CCD_FWHM_TARGET.toFixed(1)} target.`
    : missingPositions.length > 0
      ? `${passCount} of ${rows.length} loaded CCD line scan(s) pass FWHM < ${CCD_FWHM_TARGET.toFixed(1)}; missing ${missingPositions.map((p) => CCD_FWHM_POSITION_LABELS[p]).join(', ')}.`
      : hasWarn
        ? `All measurable CCD line scans pass FWHM < ${CCD_FWHM_TARGET.toFixed(1)}, but one or more scans could not be fitted.`
        : `All ${rows.length} CCD line scan(s) (Left, Centre, Right) have FWHM under ${CCD_FWHM_TARGET.toFixed(1)}.`;

  return {
    check: {
      id: 'ccd-line-fwhm',
      title: `CCD Line FWHM (< ${CCD_FWHM_TARGET.toFixed(1)})`,
      category: 'Optics',
      priority: 'critical',
      status,
      summary,
      findings,
    },
    rows,
    missingPositions,
  };
}

// ---------------------------------------------------------------------------
// 4. System Calibration & Registry QA Rules
// ---------------------------------------------------------------------------

function evaluateCalibrationCheck(summary: RegistryAnalysisSummary | null): SignOffCheckResult {
  if (!summary) {
    return {
      id: 'system-calibration-state',
      title: 'Grating Calibration & Dark Current State',
      category: 'Calibration',
      priority: 'standard',
      status: 'skipped',
      summary: 'No system registry loaded.',
      findings: [],
    };
  }

  const cal = summary.calibration;
  if (cal.state === 'calibrated') {
    const detail =
      cal.totalTrackCount > 0
        ? `All ${cal.calibratedTrackCount} grating calibration track(s) are calibrated (Status = 1).`
        : 'Dark current calibration timestamp recorded.';
    return {
      id: 'system-calibration-state',
      title: 'Grating Calibration & Dark Current State',
      category: 'Calibration',
      priority: 'standard',
      status: 'pass',
      summary: detail,
      findings: [],
    };
  }

  if (cal.state === 'partial') {
    return {
      id: 'system-calibration-state',
      title: 'Grating Calibration & Dark Current State',
      category: 'Calibration',
      priority: 'standard',
      status: 'warn',
      summary: `${cal.calibratedTrackCount} of ${cal.totalTrackCount} grating track(s) calibrated; ${cal.uncalibratedTrackCount} still at factory/uncalibrated status.`,
      findings: [
        {
          severity: 'warning',
          message: `${cal.uncalibratedTrackCount} grating calibration track(s) have Calibration Status != 1.`,
          evidence: [
            { label: 'Calibrated tracks', actual: cal.calibratedTrackCount, expected: cal.totalTrackCount },
          ],
        },
      ],
    };
  }

  if (cal.state === 'uncalibrated') {
    return {
      id: 'system-calibration-state',
      title: 'Grating Calibration & Dark Current State',
      category: 'Calibration',
      priority: 'standard',
      status: 'fail',
      summary: `System appears uncalibrated: 0 of ${cal.totalTrackCount} grating track(s) calibrated.`,
      findings: [
        {
          severity: 'error',
          message: `All ${cal.uncalibratedTrackCount} grating calibration track(s) are still uncalibrated (Calibration Status != 1).`,
        },
      ],
    };
  }

  return {
    id: 'system-calibration-state',
    title: 'Grating Calibration & Dark Current State',
    category: 'Calibration',
    priority: 'standard',
    status: 'skipped',
    summary: 'No grating calibration tracks found in this registry.',
    findings: [],
  };
}

function mapRuleResultToSignOffCheck(rule: RuleResult): SignOffCheckResult {
  return {
    id: `rule-${rule.ruleId}`,
    title: rule.name,
    category: 'Registry',
    priority: 'standard',
    status: rule.status,
    summary: rule.summary,
    findings: rule.findings.map((f) => ({
      severity: f.severity,
      message: f.message,
      sectionPath: f.sectionPath,
      evidence: f.evidence?.map((e) => ({
        label: e.label,
        actual: e.actual,
        expected: e.expected,
        sectionPath: e.sectionPath,
      })),
    })),
  };
}

function evaluateRegistryQaRules(registryFile: SignOffRegistryInput | null): SignOffCheckResult[] {
  if (!registryFile || !registryFile.summary.activeSystemRoot) {
    return [];
  }

  const { parsed, summary, folderName, fileName } = registryFile;
  const rootFolder = folderName ? folderName.split(/[\\/]/)[0] : null;
  const sourceFolderName = fileName ? null : rootFolder;

  if (summary.metadata.instrumentFamily === 'Virsa') {
    const suite = evaluateVirsaRules(parsed, {
      summary,
      sourceFolderName,
      sourceFileName: fileName,
    });
    return suite.results.map(mapRuleResultToSignOffCheck);
  }

  // For inVia / other WiRE systems, apply the universal non-Virsa-specific checks
  const suite = evaluateRuleSuite(parsed, {
    summary,
    sourceFolderName,
    sourceFileName: fileName,
    rules: [virsaDefaultWavenumberRule, virsaLaserMinPowerRule, virsaSerialFolderMatchRule],
  });
  return suite.results.map(mapRuleResultToSignOffCheck);
}

// ---------------------------------------------------------------------------
// Public Report Builder & Exporters
// ---------------------------------------------------------------------------

export interface BuildSystemSignOffReportOptions {
  readonly samples: readonly SignOffSampleInput[];
  readonly registryFiles: readonly SignOffRegistryInput[];
  /** Optional explicit registry ID override; defaults to newest system registry. */
  readonly selectedRegistryId?: string | null;
  /** Optional ISO timestamp override (useful for deterministic tests). */
  readonly generatedAtIso?: string;
}

export function buildSystemSignOffReport(
  options: BuildSystemSignOffReportOptions,
): SystemSignOffReport {
  const registryFile = selectDefaultSystemRegistry(
    options.registryFiles,
    options.selectedRegistryId,
  );
  const summary = registryFile?.summary ?? null;

  const streamLineEval = evaluateStreamLineMif(options.samples, summary);
  const inGaAsEval = evaluateInGaAsChecks(summary);
  const ccdFwhmEval = evaluateCcdFwhmCheck(options.samples);
  const calibrationCheck = evaluateCalibrationCheck(summary);
  const registryRuleChecks = evaluateRegistryQaRules(registryFile);

  const checks: SignOffCheckResult[] = [
    streamLineEval.check,
    inGaAsEval.areaCheck,
    inGaAsEval.readoutCheck,
    ccdFwhmEval.check,
    calibrationCheck,
    ...registryRuleChecks,
  ];

  let passedCount = 0;
  let failedCount = 0;
  let warnedCount = 0;
  let skippedCount = 0;

  for (const c of checks) {
    if (c.status === 'pass') passedCount += 1;
    else if (c.status === 'fail') failedCount += 1;
    else if (c.status === 'warn') warnedCount += 1;
    else skippedCount += 1;
  }

  let overallStatus: SignOffCheckStatus = 'pass';
  if (failedCount > 0) {
    overallStatus = 'fail';
  } else if (warnedCount > 0) {
    overallStatus = 'warn';
  } else if (passedCount === 0) {
    overallStatus = 'skipped';
  }

  return {
    generatedAtIso: options.generatedAtIso ?? new Date().toISOString(),
    registryFile,
    systemSerialNumber: summary?.metadata.instrumentSerialNumber ?? null,
    instrumentFamily: summary?.metadata.instrumentFamily ?? 'unknown',
    wireVersion: summary?.metadata.wireVersion ?? null,
    systemMifFallback: summary?.metadata.microscopeImagingFactor ?? null,
    overallStatus,
    passedCount,
    failedCount,
    warnedCount,
    skippedCount,
    checks,
    streamLineScans: streamLineEval.streamLineScans,
    laserMifRows: streamLineEval.laserMifRows,
    detectorRows: inGaAsEval.detectorRows,
    inGaAsDetected: inGaAsEval.inGaAsDetected,
    ccdFwhmRows: ccdFwhmEval.rows,
    ccdFwhmMissingPositions: ccdFwhmEval.missingPositions,
    totalWdfCount: options.samples.length,
    totalRegistryCount: options.registryFiles.length,
  };
}

export function formatSignOffReportText(report: SystemSignOffReport): string {
  const verdict =
    report.overallStatus === 'fail'
      ? `ACTION REQUIRED (${report.failedCount} failed, ${report.warnedCount} warning)`
      : report.overallStatus === 'warn'
        ? `REVIEW WARNINGS (${report.warnedCount} warning)`
        : report.overallStatus === 'pass'
          ? `READY FOR SIGN-OFF (${report.passedCount} passed)`
          : 'INCOMPLETE (no system registry or checks evaluated)';

  const lines: string[] = [
    'RENISHAW WiRE SYSTEM SIGN-OFF QA REPORT',
    '=======================================',
    `Verdict:          ${verdict}`,
    `System Serial:    ${report.systemSerialNumber ?? 'Unknown'}`,
    `Instrument:       ${report.instrumentFamily}${report.wireVersion ? ` (WiRE ${report.wireVersion})` : ''}`,
    `Registry File:    ${report.registryFile?.fileName ?? 'None loaded'}`,
    `Loaded Files:     ${report.totalWdfCount} WDF scan(s), ${report.totalRegistryCount} registry file(s)`,
    `Generated:        ${report.generatedAtIso}`,
    '',
    'CHECK SUMMARY',
    '-------------',
  ];

  for (const check of report.checks) {
    const tag = check.status.toUpperCase().padEnd(7, ' ');
    lines.push(`[${tag}] ${check.title}: ${check.summary}`);
    for (const f of check.findings) {
      lines.push(`          - (${f.severity.toUpperCase()}) ${f.message}`);
    }
  }

  if (report.streamLineScans.length > 0) {
    lines.push('', 'STREAMLINE MIF VERIFICATION', '---------------------------');
    for (const scan of report.streamLineScans) {
      const wl = scan.detectedWavelengthNm ? `${scan.detectedWavelengthNm} nm` : 'unknown nm';
      lines.push(`[${scan.status.toUpperCase()}] ${scan.fileName} (${wl}) -> ${scan.note}`);
    }
  }

  if (report.detectorRows.length > 0) {
    lines.push('', 'DETECTORS & CCD AREAS', '---------------------');
    for (const det of report.detectorRows) {
      const roText =
        det.readoutPositiveDirn === 1
          ? 'Positive (roPos=1)'
          : det.readoutPositiveDirn === 0
            ? 'BACKWARDS (roPos=0)'
            : 'Unknown';
      lines.push(
        `- ${det.detectorName}${det.isInGaAs ? ' [InGaAs]' : ''} | Readout: ${roText} | Areas: ${det.areas.length}`,
      );
      for (const a of det.areas) {
        const ctx = [a.laserKey, a.gratingName].filter(Boolean).join(' / ');
        lines.push(
          `    CCD\\${a.areaIndex}\\Areas\\${a.subAreaIndex}${ctx ? ` (${ctx})` : ''}: Left=${a.left ?? '?'}, Centre=${a.centre ?? '?'}, Right=${a.right ?? '?'}`,
        );
      }
    }
  }

  if (report.ccdFwhmRows.length > 0) {
    lines.push('', `CCD LINE FWHM CHECK (TARGET < ${CCD_FWHM_TARGET.toFixed(1)})`, '-----------------------------------');
    for (const row of report.ccdFwhmRows) {
      const fwhmText = row.fwhm !== null ? row.fwhm.toFixed(2) : 'N/A';
      lines.push(
        `[${row.status.toUpperCase()}] ${row.positionLabel.padEnd(6, ' ')} | ${row.fileName} | FWHM: ${fwhmText} (target < ${row.target.toFixed(1)})`,
      );
    }
    if (report.ccdFwhmMissingPositions.length > 0) {
      const missing = report.ccdFwhmMissingPositions
        .map((p) => CCD_FWHM_POSITION_LABELS[p])
        .join(', ');
      lines.push(`Missing positions: ${missing}`);
    }
  }

  return lines.join('\n');
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function formatSignOffReportCsv(report: SystemSignOffReport): string {
  const headers = [
    'SystemSerial',
    'RegistryFile',
    'Category',
    'Priority',
    'Check',
    'Status',
    'Summary',
    'Findings',
  ];

  const rows = report.checks.map((c) => [
    report.systemSerialNumber ?? '',
    report.registryFile?.fileName ?? '',
    c.category,
    c.priority,
    c.title,
    c.status.toUpperCase(),
    c.summary,
    c.findings.map((f) => f.message).join(' | '),
  ]);

  return [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');
}
