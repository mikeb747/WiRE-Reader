/**
 * Strip a trailing `.wdf` extension (case-insensitive) for clean UI display.
 */
export function stripWdfExtension(name: string): string {
  return name.replace(/\.wdf$/i, '');
}

const EXTENDED_STEEL_SUFFIX_RE = /extended[\s_-]*steel$/i;

/**
 * Returns true if the scan filename or title ends with `extendedsteel`,
 * `extended steel`, `extended_steel`, or `extended-steel` (case-insensitive,
 * ignoring a trailing `.wdf` extension and surrounding whitespace).
 */
export function isExtendedSteelScan(fileName: string, title?: string | null): boolean {
  const candidates = [fileName, title];
  for (const raw of candidates) {
    if (!raw) continue;
    const cleaned = stripWdfExtension(raw).trim();
    if (EXTENDED_STEEL_SUFFIX_RE.test(cleaned)) return true;
  }
  return false;
}

const FIVE_POS_SCAN_RE = /(?:^|[^0-9])5[\s_]?pos/i;

export const FIVE_POS_PEAK_X_MIN = 515;
export const FIVE_POS_PEAK_X_MAX = 525;

/**
 * Returns true if the scan filename contains "5 pos", "5_pos", or "5Pos"
 * anywhere in the filename (case-insensitive, ignoring trailing `.wdf`).
 */
export function isFivePosScan(fileName: string): boolean {
  if (!fileName) return false;
  return FIVE_POS_SCAN_RE.test(stripWdfExtension(fileName));
}

/**
 * Find the peak index within `[xMin, xMax]` (default 515–525) in a spectrum.
 * Prefers the highest detected local peak in that window, falling back to the
 * maximum finite Y sample in `[xMin, xMax]` if no local peak was detected.
 */
export function findPeakIndexInRange(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  detectedPeaks: ReadonlyArray<{ index: number; x: number; intensity: number }>,
  xMin = FIVE_POS_PEAK_X_MIN,
  xMax = FIVE_POS_PEAK_X_MAX,
): number {
  let bestPeakIdx = -1;
  let bestPeakVal = -Infinity;
  for (const pk of detectedPeaks) {
    if (pk.x >= xMin && pk.x <= xMax && pk.intensity > bestPeakVal) {
      bestPeakVal = pk.intensity;
      bestPeakIdx = pk.index;
    }
  }
  if (bestPeakIdx >= 0) return bestPeakIdx;

  let bestIdx = -1;
  let bestVal = -Infinity;
  const n = Math.min(xs.length, ys.length);
  for (let i = 0; i < n; i++) {
    const x = xs[i];
    const y = ys[i];
    if (x >= xMin && x <= xMax && Number.isFinite(y) && y > bestVal) {
      bestVal = y;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Format exposure time in ms into a compact, readable spectroscopy label
 * (e.g. `10 ms`, `1 s`, `1.5 s`, `30 s`), appending `× N` when accumulations > 1.
 */
export function formatExposureTime(
  exposureTimeMs: number | null | undefined,
  accumulations?: number | null,
): string {
  if (exposureTimeMs === null || exposureTimeMs === undefined || !Number.isFinite(exposureTimeMs)) {
    return accumulations && accumulations > 1 ? `${accumulations} accum` : '—';
  }
  const timeStr =
    exposureTimeMs >= 1000
      ? `${Number((exposureTimeMs / 1000).toFixed(exposureTimeMs % 1000 === 0 ? 0 : 2))} s`
      : `${Number(exposureTimeMs.toFixed(2))} ms`;
  return accumulations && accumulations > 1 ? `${timeStr} × ${accumulations}` : timeStr;
}

/**
 * Format laser power summary into a primary effective value and optional
 * ND-attenuation detail string (e.g. `0.48 mW` and `9.75% of 4.97 mW`).
 */
export function formatPowerSummary(summary: {
  effectiveLaserPowerMw: number | null;
  laserPowerMw: number | null;
  ndTransmissionPercent: number | null;
}): { primary: string; detail: string | null } {
  const fmtMw = (mw: number) => `${Number(mw.toFixed(2))} mW`;
  const effective = summary.effectiveLaserPowerMw;
  const raw = summary.laserPowerMw;
  const nd = summary.ndTransmissionPercent;

  if (effective !== null && Number.isFinite(effective)) {
    const showDetail =
      nd !== null &&
      Number.isFinite(nd) &&
      nd < 100 &&
      raw !== null &&
      Number.isFinite(raw) &&
      raw > 0;
    return {
      primary: fmtMw(effective),
      detail: showDetail ? `${Number(nd.toFixed(2))}% of ${fmtMw(raw)}` : null,
    };
  }

  if (raw !== null && Number.isFinite(raw)) {
    const showNd = nd !== null && Number.isFinite(nd) && nd < 100;
    return {
      primary: fmtMw(raw),
      detail: showNd ? `ND ${Number(nd.toFixed(2))}%` : null,
    };
  }

  return { primary: '—', detail: null };
}

export type LightSealState = 'on' | 'off';

const LIGHT_SEAL_RE =
  /(?:^|[\s_-])light[\s_-]*seal[\s_-]*lights[\s_-]*(on|off)(?:[\s_-]*\d+)?$/i;

const EXTRA_DATA_FOLDER_SEGMENT_RE = /^extra[\s_-]*data$/i;

function hasExtraDataSegment(folderName?: string | null): boolean {
  if (!folderName) return false;
  return folderName
    .split(/[\\/]+/)
    .some((segment) => EXTRA_DATA_FOLDER_SEGMENT_RE.test(segment.trim()));
}

/**
 * Classify a LightSeal room-lights scan as `'on'` or `'off'` (or `null` if unrelated).
 * Matches naming variants such as `Lightseal_Lights On`, `LightSeal_LightsOn`,
 * `Light Seal Lights On`, `LightSealLightsOn`, `LightSeal-LightsOn`, and `Light seal_Lights off`
 * (case-insensitive, ignoring trailing `.wdf` and optional trailing scan numbers in titles).
 */
export function classifyLightSealScan(
  fileName: string,
  title?: string | null,
): LightSealState | null {
  const candidates = [fileName, title];
  for (const raw of candidates) {
    if (!raw) continue;
    const cleaned = stripWdfExtension(raw).trim();
    const match = LIGHT_SEAL_RE.exec(cleaned);
    if (match) {
      return match[1].toLowerCase() === 'on' ? 'on' : 'off';
    }
  }
  return null;
}

/**
 * Find the matching opposite LightSeal scan (Lights On <-> Lights Off) for `clicked`.
 * Prefers a match in the exact same folder, then falls back to another `Extra Data`
 * folder if `clicked` itself lives in `Extra Data`.
 */
export function findLightSealPair<
  T extends {
    id: string;
    fileName: string;
    folderName?: string | null;
    wdf?: { header: { title: string } };
  },
>(clicked: T, allSamples: readonly T[]): T | null {
  const state = classifyLightSealScan(clicked.fileName, clicked.wdf?.header.title);
  if (!state) return null;
  const opposite: LightSealState = state === 'on' ? 'off' : 'on';
  const clickedFolder = clicked.folderName ?? '';

  const isOpposite = (candidate: T): boolean =>
    candidate.id !== clicked.id &&
    classifyLightSealScan(candidate.fileName, candidate.wdf?.header.title) === opposite;

  const sameFolderMatch = allSamples.find(
    (candidate) => isOpposite(candidate) && (candidate.folderName ?? '') === clickedFolder,
  );
  if (sameFolderMatch) return sameFolderMatch;

  if (hasExtraDataSegment(clicked.folderName)) {
    return (
      allSamples.find(
        (candidate) => isOpposite(candidate) && hasExtraDataSegment(candidate.folderName),
      ) ?? null
    );
  }

  return null;
}

export interface ExtendedSteelScalingResult {
  /** Effective laser power in mW used for division (falls back to raw laserPowerMw when > 0). */
  laserPowerMw: number | null;
  /** Total scan time in seconds: (exposureTimeMs / 1000) * accumulations. */
  scanTimeSec: number | null;
  /** Combined positive Y-axis divisor (1 when no scaling is active or divisor unavailable). */
  divisor: number;
  /** True when power division is both requested and has a valid > 0 power value. */
  powerApplied: boolean;
  /** True when scan-time division is both requested and has a valid > 0 scan time value. */
  scanTimeApplied: boolean;
  /** Unit suffix such as '', '/ mW', '/ s', or '/ (mW·s)'. */
  unitSuffix: string;
}

/**
 * Compute Y-axis scaling divisor and unit label for Extended Steel scans:
 * - Laser power: effectiveLaserPowerMw (or laserPowerMw) in mW
 * - Scan time: (exposureTimeMs / 1000) * accumulations in seconds
 */
export function computeExtendedSteelScaling(
  summary: {
    effectiveLaserPowerMw: number | null;
    laserPowerMw: number | null;
    exposureTimeMs: number | null;
    accumulations: number;
  },
  options: {
    divideByLaserPower: boolean;
    divideByScanTime: boolean;
  },
): ExtendedSteelScalingResult {
  const laserPowerMw =
    summary.effectiveLaserPowerMw !== null &&
    Number.isFinite(summary.effectiveLaserPowerMw) &&
    summary.effectiveLaserPowerMw > 0
      ? summary.effectiveLaserPowerMw
      : summary.laserPowerMw !== null &&
          Number.isFinite(summary.laserPowerMw) &&
          summary.laserPowerMw > 0
        ? summary.laserPowerMw
        : null;

  const accumulations =
    Number.isFinite(summary.accumulations) && summary.accumulations > 0
      ? summary.accumulations
      : 1;
  const scanTimeSec =
    summary.exposureTimeMs !== null &&
    Number.isFinite(summary.exposureTimeMs) &&
    summary.exposureTimeMs > 0
      ? (summary.exposureTimeMs / 1000) * accumulations
      : null;

  const powerApplied = Boolean(options.divideByLaserPower && laserPowerMw !== null);
  const scanTimeApplied = Boolean(options.divideByScanTime && scanTimeSec !== null);

  let divisor = 1;
  if (powerApplied && laserPowerMw !== null) divisor *= laserPowerMw;
  if (scanTimeApplied && scanTimeSec !== null) divisor *= scanTimeSec;

  const unitSuffix =
    powerApplied && scanTimeApplied
      ? '/ (mW·s)'
      : powerApplied
        ? '/ mW'
        : scanTimeApplied
          ? '/ s'
          : '';

  return {
    laserPowerMw,
    scanTimeSec,
    divisor,
    powerApplied,
    scanTimeApplied,
    unitSuffix,
  };
}



