/**
 * Pure X-axis unique-position rolling-window density calculation and diverging
 * colour mapping for the Calibration Error Scatter Plot background heatmap.
 *
 * Strictly ignores Y values and duplicate X occurrences: whether 1, 80, or 800
 * calibration points share the same X position, that position counts once.
 */

export interface XDensitySample {
  /** Normalized position across the full domain in [0, 1] (0%, 1%, ..., 100%). */
  fraction: number;
  /** X coordinate at this sample position. */
  x: number;
  /** Start of the 10%-width rolling window (shifted inward at domain edges). */
  windowStart: number;
  /** End of the 10%-width rolling window (shifted inward at domain edges). */
  windowEnd: number;
  /** Number of unique X positions falling inside [windowStart, windowEnd]. */
  uniqueCount: number;
  /** Ratio `uniqueCount / expectedAverage` (1.0 = 100% average density). */
  relativeDensity: number;
  /** Percentage `relativeDensity * 100`. */
  relativePercent: number;
}

export interface XDensityProfile {
  /** False when there are fewer than 2 unique X positions or an invalid domain. */
  enabled: boolean;
  /** Full X-axis domain minimum used for rolling window computation. */
  domainMin: number;
  /** Full X-axis domain maximum used for rolling window computation. */
  domainMax: number;
  /** Rolling window width (`0.10 * (domainMax - domainMin)`). */
  windowWidth: number;
  /** Total count of deduplicated unique X positions across the dataset. */
  totalUniqueCount: number;
  /** Expected average unique X positions per 10% window (`totalUniqueCount * 0.10`). */
  expectedAverage: number;
  /** Sorted ascending array of unique X positions. */
  uniquePositions: number[];
  /** 101 samples at 1% increments (0% through 100%) across [domainMin, domainMax]. */
  samples: XDensitySample[];
}

export interface XDensityColorStop {
  /** CSS rgb(...) colour string pre-blended onto white for clean, subtle rendering. */
  color: string;
  /** Visual tint intensity in [0, 1]. */
  intensity: number;
}

const DEFAULT_WINDOW_FRACTION = 0.1;
const DEFAULT_STEP_COUNT = 100; // 1% increments -> 101 sample positions (0..100)
const DEDUPE_SCALE = 1e4; // 0.0001 cm^-1 deduplication tolerance for floating-point transforms
const BOUNDARY_EPS = 1e-9;

/**
 * Deduplicate and sort X positions ascending, completely independent of Y values
 * and multiplicity (1, 80, or 800 stacked points at the same X count as 1).
 */
export function extractUniqueSortedXPositions(xValues: readonly number[]): number[] {
  if (xValues.length === 0) return [];
  const seen = new Map<number, number>();
  for (let i = 0; i < xValues.length; i++) {
    const x = xValues[i];
    if (!Number.isFinite(x)) continue;
    const key = Math.round(x * DEDUPE_SCALE);
    if (!seen.has(key)) {
      seen.set(key, x);
    }
  }
  const unique = Array.from(seen.values());
  unique.sort((a, b) => a - b);
  return unique;
}

/**
 * Compute the rolling-window unique-X density profile across the full X-axis range.
 *
 * - Window width is always 10% of `(domainMax - domainMin)`.
 * - Evaluated at 1% increments (101 positions from 0% to 100%).
 * - Near domain boundaries, the window shifts inward so it always maintains its full 10% width.
 * - Uses a two-pointer sliding window in O(U log U + 101) time.
 */
export function computeXPositionDensityProfile(
  xValues: readonly number[],
  domainMin: number,
  domainMax: number,
  options?: {
    windowFraction?: number;
    stepCount?: number;
  },
): XDensityProfile {
  const uniquePositions = extractUniqueSortedXPositions(xValues);
  const totalUniqueCount = uniquePositions.length;
  const windowFraction = options?.windowFraction ?? DEFAULT_WINDOW_FRACTION;
  const stepCount = Math.max(1, Math.round(options?.stepCount ?? DEFAULT_STEP_COUNT));

  const domainRange = domainMax - domainMin;
  if (
    totalUniqueCount < 2 ||
    !Number.isFinite(domainMin) ||
    !Number.isFinite(domainMax) ||
    !Number.isFinite(domainRange) ||
    domainRange <= 0 ||
    windowFraction <= 0 ||
    windowFraction > 1
  ) {
    return {
      enabled: false,
      domainMin: Number.isFinite(domainMin) ? domainMin : 0,
      domainMax: Number.isFinite(domainMax) ? domainMax : 0,
      windowWidth: 0,
      totalUniqueCount,
      expectedAverage: totalUniqueCount * windowFraction,
      uniquePositions,
      samples: [],
    };
  }

  const windowWidth = domainRange * windowFraction;
  const halfWindow = windowWidth * 0.5;
  const expectedAverage = totalUniqueCount * windowFraction;

  const samples: XDensitySample[] = new Array(stepCount + 1);
  let left = 0;
  let right = 0;

  for (let i = 0; i <= stepCount; i++) {
    const fraction = i / stepCount;
    const x = domainMin + fraction * domainRange;

    let windowStart = x - halfWindow;
    let windowEnd = x + halfWindow;
    if (windowStart < domainMin) {
      windowStart = domainMin;
      windowEnd = domainMin + windowWidth;
    } else if (windowEnd > domainMax) {
      windowEnd = domainMax;
      windowStart = domainMax - windowWidth;
    }

    // Both windowStart and windowEnd are monotonically non-decreasing across i = 0..stepCount
    while (left < totalUniqueCount && uniquePositions[left] < windowStart - BOUNDARY_EPS) {
      left++;
    }
    while (right < totalUniqueCount && uniquePositions[right] <= windowEnd + BOUNDARY_EPS) {
      right++;
    }

    const uniqueCount = Math.max(0, right - left);
    const relativeDensity = expectedAverage > 0 ? uniqueCount / expectedAverage : 0;

    samples[i] = {
      fraction,
      x,
      windowStart,
      windowEnd,
      uniqueCount,
      relativeDensity,
      relativePercent: relativeDensity * 100,
    };
  }

  return {
    enabled: true,
    domainMin,
    domainMax,
    windowWidth,
    totalUniqueCount,
    expectedAverage,
    uniquePositions,
    samples,
  };
}

/**
 * O(1) lookup of the nearest precomputed rolling-window density sample for a given X value.
 */
export function lookupXDensityAt(
  profile: XDensityProfile,
  x: number,
): XDensitySample | null {
  if (!profile.enabled || profile.samples.length === 0 || !Number.isFinite(x)) {
    return null;
  }
  const range = profile.domainMax - profile.domainMin;
  if (range <= 0) return profile.samples[0];
  const frac = Math.max(0, Math.min(1, (x - profile.domainMin) / range));
  const idx = Math.round(frac * (profile.samples.length - 1));
  return profile.samples[idx] ?? null;
}

/**
 * Map a relative density ratio (centred at 1.0 = 100%) to a subtle diverging background
 * colour pre-blended onto crisp white (#FFFFFF) at ~15–25% peak visual intensity:
 *
 * - Very low density (0.0 / 0%):   Light blue
 * - Below average (0.5 / 50%):     Pale blue
 * - Average density (1.0 / 100%):  Neutral white (#FFFFFF)
 * - Above average (1.5 / 150%):    Pale pink
 * - Very high density (>= 2.2):    Soft red / pink
 */
export function mapRelativeDensityToColor(relativeDensity: number): XDensityColorStop {
  if (!Number.isFinite(relativeDensity)) {
    return { color: 'rgb(255, 255, 255)', intensity: 0 };
  }

  // Peak tint alpha kept subtle (~23%) so red × markers, ±RMS lines, and gridlines remain sharp
  const MAX_BLUE_ALPHA = 0.23;
  const MAX_RED_ALPHA = 0.23;

  if (relativeDensity < 1) {
    // Deviation below average: 1.0 -> 0, 0.0 -> 1
    const t = Math.max(0, Math.min(1, 1 - relativeDensity));
    const alpha = t * MAX_BLUE_ALPHA;
    // Target cool light blue: rgb(59, 130, 246) blended over white (255, 255, 255)
    const r = Math.round(255 + (59 - 255) * alpha);
    const g = Math.round(255 + (130 - 255) * alpha);
    const b = Math.round(255 + (246 - 255) * alpha);
    return { color: `rgb(${r}, ${g}, ${b})`, intensity: alpha };
  }

  if (relativeDensity > 1) {
    // Deviation above average: 1.0 -> 0, >= 2.2 (220%+) -> 1
    const t = Math.max(0, Math.min(1, (relativeDensity - 1) / 1.2));
    const alpha = t * MAX_RED_ALPHA;
    // Target soft rose/red: rgb(239, 68, 88) blended over white (255, 255, 255)
    const r = Math.round(255 + (239 - 255) * alpha);
    const g = Math.round(255 + (68 - 255) * alpha);
    const b = Math.round(255 + (88 - 255) * alpha);
    return { color: `rgb(${r}, ${g}, ${b})`, intensity: alpha };
  }

  return { color: 'rgb(255, 255, 255)', intensity: 0 };
}
