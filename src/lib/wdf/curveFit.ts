/**
 * Zero-dependency adaptive sub-pixel peak curve fitting algorithms for Raman spectroscopy.
 *
 * Supports automatic peak-width estimation, dynamic flanking baseline calculation,
 * six mathematical models (Renishaw WiRE Mixed Pseudo-Voigt + linear baseline,
 * 3-pt Gaussian, 5-pt Gaussian, 7-pt Gaussian, Lorentzian, and Parabolic),
 * plus dynamic baseline-tapering curve sampling at 0.05-pixel intervals.
 */

export type CurveFitMethod =
  | 'auto'
  | 'renishawWire'
  | 'gaussian3'
  | 'gaussian5'
  | 'gaussian7'
  | 'lorentzian'
  | 'parabolic';

export type ResolvedCurveFitModel =
  | 'renishawWire'
  | 'gaussian3'
  | 'gaussian5'
  | 'gaussian7'
  | 'lorentzian'
  | 'parabolic';

export interface CurveFitOptions {
  /**
   * Optional calibrated X-axis values matching `intensities`.
   * Used by the Renishaw WiRE model to fit directly in spectral X units (e.g. cm⁻¹, nm, eV)
   * with a floating linear polynomial baseline.
   */
  xValues?: ArrayLike<number>;
  /** Optional inclusive lower X-axis (or pixel) bound for limited-region fitting. */
  regionStart?: number;
  /** Optional inclusive upper X-axis (or pixel) bound for limited-region fitting. */
  regionEnd?: number;
  /** Maximum Levenberg-Marquardt iterations for Renishaw WiRE fit (default: 400). */
  maxIterations?: number;
  /** Relative SSE convergence tolerance for Levenberg-Marquardt (default: 1e-10). */
  tolerance?: number;
}

export interface RenishawWireFitParams {
  /** Fitted curve centre in calibrated X units (or pixel units if no xValues provided). */
  centre: number;
  /** Fitted Full Width at Half Maximum in calibrated X units (or pixel units). */
  width: number;
  /** Fitted peak height above the linear baseline at `centre`. */
  height: number;
  /** Gaussian fraction as a percentage in [0, 100]; remaining fraction is Lorentzian. */
  percentGaussian: number;
  /** Analytical integrated area of the Mixed Pseudo-Voigt peak above baseline. */
  area: number;
  /** Linear polynomial baseline Offset (b0) in B(x) = baselineOffset + baselineSlope * x. */
  baselineOffset: number;
  /** Linear polynomial baseline Slope (b1) in B(x) = baselineOffset + baselineSlope * x. */
  baselineSlope: number;
  /** Height-normalized reduced chi-squared over the fitted region. */
  chiSq: number;
  /** Coefficient of determination (R²) over the fitted region. */
  rSquared: number;
  /** Number of Levenberg-Marquardt iterations executed. */
  iterations: number;
  /** Inclusive fit region start in calibrated X units (or pixel units). */
  regionStart: number;
  /** Inclusive fit region end in calibrated X units (or pixel units). */
  regionEnd: number;
  /** Evaluates the complete Renishaw WiRE model (Mixed peak + linear baseline) at X. */
  evaluateAtX: (x: number) => number;
  /** Evaluates the linear baseline B(x) = baselineOffset + baselineSlope * x at X. */
  evaluateBaselineAtX: (x: number) => number;
}

export interface CurveFitResult {
  /** Requested method ('auto' or explicit model). */
  requestedMethod: CurveFitMethod;
  /** Resolved mathematical model used for fitting. */
  model: ResolvedCurveFitModel;
  /** Human-readable model label (e.g. "Auto: 3-pt Gaussian" or "Renishaw WiRE"). */
  modelLabel: string;
  /** Integer index of the detected local maximum passed into fitPeakCurve. */
  peakIndex: number;
  /** Half-width in pixels of the fitting window [-halfWindow .. +halfWindow]. */
  halfWindow: number;
  /** Rough first-pass peak width in pixels, clamped to [2, 40]. */
  rawFwhm: number;
  /** Fitted sub-pixel peak center in pixel index coordinates (or raw peakIndex on fallback). */
  xPeak: number;
  /** Fitted peak intensity including local baseline B_base (or raw peak intensity on fallback). */
  yPeak: number;
  /** Full Width at Half Maximum in pixels, or null on fallback. */
  fwhm: number | null;
  /** Estimated local dark/background baseline B_base from dynamic flanking windows (or linear baseline at peak). */
  baseline: number;
  /** Dynamic render half-span in pixels: max(10, ceil(3.5 * fwhm)). */
  renderHalfSpan: number;
  /** Fitted quadratic coefficients (log-parabola for Gaussian, 1/y for Lorentzian, raw for Parabolic). */
  a: number;
  b: number;
  c: number;
  /** True when the fit failed validity checks and safely fell back to raw integer peak values. */
  isFallback: boolean;
  /** Rich Renishaw WiRE Mixed Pseudo-Voigt + linear baseline parameters (populated when model === 'renishawWire'). */
  wireFit?: RenishawWireFitParams;
  /** Evaluates the fitted peak curve at pixel coordinate x. */
  evaluate: (x: number) => number;
}

/** Backwards-compatible alias for Gaussian peak fit results. */
export type GaussianPeakFit = CurveFitResult;

export interface SampledCurvePoint {
  /** Fractional pixel coordinate. */
  pixel: number;
  /** Evaluated intensity at this fractional pixel. */
  intensity: number;
}

export interface PeakWidthBaselineEstimate {
  rawFwhm: number;
  baseline: number;
  localMin: number;
}

export const CURVE_FIT_MODEL_NAMES: Record<ResolvedCurveFitModel, string> = {
  renishawWire: 'Renishaw WiRE',
  gaussian3: '3-pt Gaussian',
  gaussian5: '5-pt Gaussian',
  gaussian7: '7-pt Gaussian',
  lorentzian: 'Lorentzian',
  parabolic: 'Parabolic',
};

function formatModelLabel(
  requestedMethod: CurveFitMethod,
  model: ResolvedCurveFitModel,
  isFallback: boolean,
): string {
  const baseName = CURVE_FIT_MODEL_NAMES[model];
  if (isFallback) {
    return requestedMethod === 'auto' ? `Auto: ${baseName} (Fallback)` : `${baseName} (Fallback)`;
  }
  return requestedMethod === 'auto' ? `Auto: ${baseName}` : baseName;
}

/**
 * Two-pass adaptive peak-width and dynamic baseline estimator:
 * 1. Walks left/right from `peakIndex` to half-height above the minimum in a ±25 px window
 *    to obtain `rawFWHM` clamped to [2, 40] pixels.
 * 2. Averages outer flanking windows at ±[round(2.5 * rawFWHM), round(2.5 * rawFWHM) + 4]
 *    (clamped to array bounds) to compute refined local baseline `B_base`.
 */
export function estimatePeakWidthAndBaseline(
  intensities: ArrayLike<number>,
  peakIndex: number,
): PeakWidthBaselineEstimate {
  const n = intensities.length;
  if (n === 0 || peakIndex < 0 || peakIndex >= n) {
    return { rawFwhm: 2, baseline: 0, localMin: 0 };
  }

  const peakVal = Number.isFinite(intensities[peakIndex]) ? intensities[peakIndex] : 0;
  const searchLeft = Math.max(0, peakIndex - 25);
  const searchRight = Math.min(n - 1, peakIndex + 25);

  let localMin = peakVal;
  for (let i = searchLeft; i <= searchRight; i++) {
    const v = intensities[i];
    if (Number.isFinite(v) && v < localMin) {
      localMin = v;
    }
  }

  const halfTarget = localMin + 0.5 * (peakVal - localMin);

  // Walk left to half-maximum with linear sub-pixel crossing interpolation
  let xLeft = searchLeft;
  for (let i = peakIndex - 1; i >= searchLeft; i--) {
    const v = intensities[i];
    if (!Number.isFinite(v)) continue;
    if (v <= halfTarget) {
      const vNext = intensities[i + 1];
      const denom = vNext - v;
      xLeft = Math.abs(denom) > 1e-12 ? i + (halfTarget - v) / denom : i;
      break;
    }
  }

  // Walk right to half-maximum with linear sub-pixel crossing interpolation
  let xRight = searchRight;
  for (let i = peakIndex + 1; i <= searchRight; i++) {
    const v = intensities[i];
    if (!Number.isFinite(v)) continue;
    if (v <= halfTarget) {
      const vPrev = intensities[i - 1];
      const denom = vPrev - v;
      xRight = Math.abs(denom) > 1e-12 ? i - (halfTarget - v) / denom : i;
      break;
    }
  }

  const measuredWidth = xRight - xLeft;
  const rawFwhm = Math.max(2, Math.min(40, Number.isFinite(measuredWidth) ? measuredWidth : 2));

  // Second pass: refined baseline from dynamic flanking windows
  const flankOffset = Math.round(2.5 * rawFwhm);
  let flankSum = 0;
  let flankCount = 0;

  const leftRawStart = peakIndex - flankOffset - 4;
  const leftRawEnd = peakIndex - flankOffset;
  if (leftRawEnd >= 0) {
    const ls = Math.max(0, leftRawStart);
    const le = Math.min(n - 1, leftRawEnd);
    for (let i = ls; i <= le; i++) {
      const v = intensities[i];
      if (Number.isFinite(v)) {
        flankSum += v;
        flankCount++;
      }
    }
  }

  const rightRawStart = peakIndex + flankOffset;
  const rightRawEnd = peakIndex + flankOffset + 4;
  if (rightRawStart <= n - 1) {
    const rs = Math.max(0, rightRawStart);
    const re = Math.min(n - 1, rightRawEnd);
    for (let i = rs; i <= re; i++) {
      const v = intensities[i];
      if (Number.isFinite(v)) {
        flankSum += v;
        flankCount++;
      }
    }
  }

  const baseline = flankCount > 0 ? flankSum / flankCount : localMin;
  return { rawFwhm, baseline, localMin };
}

/**
 * Solves weighted least-squares quadratic `z(dx) = a*dx^2 + b*dx + c`
 * over a symmetric integer grid `dx = -M .. +M` (`values.length === 2*M + 1`).
 */
function fitWeightedQuadratic(
  values: number[],
  weights: number[],
  halfWindow: number,
): { a: number; b: number; c: number } | null {
  const m = halfWindow;
  const len = 2 * m + 1;

  let w0 = 0;
  let w1 = 0;
  let w2 = 0;
  let w3 = 0;
  let w4 = 0;
  let r0 = 0;
  let r1 = 0;
  let r2 = 0;

  for (let k = 0; k < len; k++) {
    const x = k - m;
    const x2 = x * x;
    const w = weights[k];
    const v = values[k];
    w0 += w;
    w1 += w * x;
    w2 += w * x2;
    w3 += w * x2 * x;
    w4 += w * x2 * x2;
    r0 += w * v;
    r1 += w * x * v;
    r2 += w * x2 * v;
  }

  // Solve symmetric 3x3 normal equations:
  // [ w4 w3 w2 ] [ a ]   [ r2 ]
  // [ w3 w2 w1 ] [ b ] = [ r1 ]
  // [ w2 w1 w0 ] [ c ]   [ r0 ]
  const m00 = w4;
  const m01 = w3;
  const m02 = w2;
  const m10 = w3;
  const m11 = w2;
  const m12 = w1;
  const m20 = w2;
  const m21 = w1;
  const m22 = w0;

  const det =
    m00 * (m11 * m22 - m12 * m21) -
    m01 * (m10 * m22 - m12 * m20) +
    m02 * (m10 * m21 - m11 * m20);

  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) {
    return null;
  }

  const detA =
    r2 * (m11 * m22 - m12 * m21) -
    m01 * (r1 * m22 - m12 * r0) +
    m02 * (r1 * m21 - m11 * r0);
  const detB =
    m00 * (r1 * m22 - m12 * r0) -
    r2 * (m10 * m22 - m12 * m20) +
    m02 * (m10 * r0 - r1 * m20);
  const detC =
    m00 * (m11 * r0 - r1 * m21) -
    m01 * (m10 * r0 - r1 * m20) +
    r2 * (m10 * m21 - m11 * m20);

  return {
    a: detA / det,
    b: detB / det,
    c: detC / det,
  };
}

/**
 * Solves a small dense linear system A*x = b via Gaussian elimination with partial pivoting.
 */
function solveSmallLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxVal) {
        maxVal = v;
        pivot = r;
      }
    }
    if (!Number.isFinite(maxVal) || maxVal < 1e-18) {
      return null;
    }
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const diag = M[col][col];
    for (let c = col; c <= n; c++) {
      M[col][c] /= diag;
    }
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }
  const sol = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(M[i][n])) return null;
    sol[i] = M[i][n];
  }
  return sol;
}

/**
 * Maps a calibrated spectral X value back to its fractional pixel coordinate
 * on a monotonic (ascending or descending) X-axis array.
 */
export function findPixelAtAxisValue(
  xValues: ArrayLike<number>,
  targetX: number,
  hintPixel?: number,
): number {
  const n = xValues.length;
  if (n <= 1) return 0;
  const ascending = xValues[n - 1] >= xValues[0];

  // Fast local check around hintPixel if supplied
  if (hintPixel !== undefined && Number.isFinite(hintPixel)) {
    const h = Math.max(0, Math.min(n - 2, Math.floor(hintPixel)));
    for (let i = Math.max(0, h - 3); i <= Math.min(n - 2, h + 3); i++) {
      const x0 = xValues[i];
      const x1 = xValues[i + 1];
      if ((ascending && targetX >= x0 && targetX <= x1) || (!ascending && targetX <= x0 && targetX >= x1)) {
        const d = x1 - x0;
        return Math.abs(d) > 1e-15 ? i + (targetX - x0) / d : i;
      }
    }
  }

  // Clamp/extrapolate outside array endpoints
  if ((ascending && targetX <= xValues[0]) || (!ascending && targetX >= xValues[0])) {
    const d = xValues[1] - xValues[0];
    return Math.abs(d) > 1e-15 ? (targetX - xValues[0]) / d : 0;
  }
  if ((ascending && targetX >= xValues[n - 1]) || (!ascending && targetX <= xValues[n - 1])) {
    const d = xValues[n - 1] - xValues[n - 2];
    return Math.abs(d) > 1e-15 ? n - 1 + (targetX - xValues[n - 1]) / d : n - 1;
  }

  // Binary search for bracketing interval
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    const xm = xValues[mid];
    if ((ascending && xm <= targetX) || (!ascending && xm >= targetX)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const x0 = xValues[lo];
  const x1 = xValues[hi];
  const d = x1 - x0;
  return Math.abs(d) > 1e-15 ? lo + (targetX - x0) / d : lo;
}

/**
 * Fits a Renishaw WiRE Mixed (Pseudo-Voigt) peak + floating linear polynomial baseline:
 *   y(x) = (b0 + b1*x) + H * [ g * exp(-ln(2) * u^2) + (1 - g) / (1 + u^2) ]
 * where u = (x - centre) / (width / 2), g = percentGaussian / 100 in [0, 1],
 * using active-set projected Levenberg-Marquardt with exact analytical Jacobians.
 */
function fitRenishawWireCurve(
  intensities: ArrayLike<number>,
  peakIndex: number,
  requestedMethod: CurveFitMethod,
  rawFwhm: number,
  bBase: number,
  options?: CurveFitOptions,
): CurveFitResult {
  const n = intensities.length;
  const hasCalibratedX = options?.xValues !== undefined && options.xValues.length === n;
  const xArr: ArrayLike<number> = hasCalibratedX
    ? options!.xValues!
    : Array.from({ length: n }, (_, i) => i);

  const loStepIdx = Math.max(0, peakIndex - 1);
  const hiStepIdx = Math.min(n - 1, peakIndex + 1);
  const localStepX =
    n >= 2
      ? Math.abs(xArr[hiStepIdx] - xArr[loStepIdx]) / Math.max(1, hiStepIdx - loStepIdx)
      : 1;
  if (!Number.isFinite(localStepX) || localStepX <= 1e-15) {
    return buildFallbackFit(intensities, peakIndex, requestedMethod, 'renishawWire', 15, rawFwhm, bBase);
  }

  // Determine fit region indices (explicit FitLimitedRegion or adaptive ±[15..40] px window)
  const fitIndices: number[] = [];
  if (
    options?.regionStart !== undefined &&
    options?.regionEnd !== undefined &&
    Number.isFinite(options.regionStart) &&
    Number.isFinite(options.regionEnd)
  ) {
    const rMin = Math.min(options.regionStart, options.regionEnd);
    const rMax = Math.max(options.regionStart, options.regionEnd);
    for (let i = 0; i < n; i++) {
      const xi = xArr[i];
      const yi = intensities[i];
      if (Number.isFinite(xi) && Number.isFinite(yi) && xi >= rMin && xi <= rMax) {
        fitIndices.push(i);
      }
    }
  }

  if (fitIndices.length < 7) {
    fitIndices.length = 0;
    const autoHalf = Math.min(40, Math.max(15, Math.round(5 * rawFwhm)));
    const startIdx = Math.max(0, peakIndex - autoHalf);
    const endIdx = Math.min(n - 1, peakIndex + autoHalf);
    for (let i = startIdx; i <= endIdx; i++) {
      if (Number.isFinite(xArr[i]) && Number.isFinite(intensities[i])) {
        fitIndices.push(i);
      }
    }
  }

  const m = fitIndices.length;
  const firstIdx = m > 0 ? fitIndices[0] : peakIndex;
  const lastIdx = m > 0 ? fitIndices[m - 1] : peakIndex;
  const halfWindow = Math.max(peakIndex - firstIdx, lastIdx - peakIndex, 1);

  if (m < 7 || !Number.isFinite(xArr[peakIndex]) || !Number.isFinite(intensities[peakIndex])) {
    return buildFallbackFit(intensities, peakIndex, requestedMethod, 'renishawWire', halfWindow, rawFwhm, bBase);
  }

  // Shift X around peakIndex for rock-solid numerical conditioning of linear baseline & Jacobian
  const xRef = xArr[peakIndex];
  const ux = new Float64Array(m);
  const fy = new Float64Array(m);
  let yMean = 0;
  let peakLocal = -1;
  let minUx = Infinity;
  let maxUx = -Infinity;
  for (let k = 0; k < m; k++) {
    const idx = fitIndices[k];
    const shifted = xArr[idx] - xRef;
    ux[k] = shifted;
    fy[k] = intensities[idx];
    yMean += fy[k];
    if (idx === peakIndex) peakLocal = k;
    if (shifted < minUx) minUx = shifted;
    if (shifted > maxUx) maxUx = shifted;
  }
  yMean /= m;

  // Reject flat signals early
  let sst = 0;
  for (let k = 0; k < m; k++) {
    const dy = fy[k] - yMean;
    sst += dy * dy;
  }
  if (!Number.isFinite(sst) || sst <= 1e-12) {
    return buildFallbackFit(intensities, peakIndex, requestedMethod, 'renishawWire', halfWindow, rawFwhm, bBase);
  }

  // Estimate initial linear baseline from the outer edge samples of the fit region
  const edgeK = Math.min(3, Math.max(1, Math.floor(m / 6)));
  let lx = 0;
  let ly = 0;
  let rx = 0;
  let ry = 0;
  for (let k = 0; k < edgeK; k++) {
    lx += ux[k];
    ly += fy[k];
    rx += ux[m - 1 - k];
    ry += fy[m - 1 - k];
  }
  lx /= edgeK;
  ly /= edgeK;
  rx /= edgeK;
  ry /= edgeK;
  const initB1 = Math.abs(rx - lx) > 1e-12 ? (ry - ly) / (rx - lx) : 0;
  const initB0 = ly - initB1 * lx;

  const initHeight = intensities[peakIndex] - initB0;
  if (!Number.isFinite(initHeight) || initHeight <= 1e-6) {
    return buildFallbackFit(intensities, peakIndex, requestedMethod, 'renishawWire', halfWindow, rawFwhm, bBase);
  }

  // Estimate initial sub-pixel centre & FWHM in shifted X units
  let initX0 = 0;
  if (peakIndex > 0 && peakIndex < n - 1) {
    const ym1 = Math.max(1e-6, intensities[peakIndex - 1] - (initB0 + initB1 * (xArr[peakIndex - 1] - xRef)));
    const y0 = Math.max(1e-6, initHeight);
    const yp1 = Math.max(1e-6, intensities[peakIndex + 1] - (initB0 + initB1 * (xArr[peakIndex + 1] - xRef)));
    const lm1 = Math.log(ym1);
    const l0 = Math.log(y0);
    const lp1 = Math.log(yp1);
    const denom = lm1 - 2 * l0 + lp1;
    if (Number.isFinite(denom) && denom < -1e-6) {
      const dxPx = Math.max(-0.5, Math.min(0.5, (lm1 - lp1) / (2 * denom)));
      const xStepSigned = (xArr[peakIndex + 1] - xArr[peakIndex - 1]) / 2;
      initX0 = dxPx * xStepSigned;
    }
  }

  let initWidth = Math.max(localStepX * 0.5, rawFwhm * localStepX);
  if (peakLocal >= 0) {
    const halfTarget = initB0 + 0.5 * initHeight;
    let xL = ux[0];
    let xR = ux[m - 1];
    for (let k = peakLocal - 1; k >= 0; k--) {
      if (fy[k] <= halfTarget) {
        const denom = fy[k + 1] - fy[k];
        const frac = Math.abs(denom) > 1e-12 ? (halfTarget - fy[k]) / denom : 0;
        xL = ux[k] + frac * (ux[k + 1] - ux[k]);
        break;
      }
    }
    for (let k = peakLocal + 1; k < m; k++) {
      if (fy[k] <= halfTarget) {
        const denom = fy[k - 1] - fy[k];
        const frac = Math.abs(denom) > 1e-12 ? (halfTarget - fy[k]) / denom : 0;
        xR = ux[k] + frac * (ux[k - 1] - ux[k]);
        break;
      }
    }
    const estW = Math.abs(xR - xL);
    if (Number.isFinite(estW) && estW > localStepX * 0.25) {
      initWidth = estW;
    }
  }

  const ln2 = Math.LN2;
  const regionSpanX = Math.max(localStepX * 4, maxUx - minUx);
  const maxShiftX = Math.min(regionSpanX * 0.45, Math.max(localStepX * 3, initWidth * 2));
  const minWidthX = localStepX * 0.1;
  const maxWidthX = regionSpanX * 2.5;
  const maxIterations = Math.max(10, Math.min(1000, Math.round(options?.maxIterations ?? 400)));
  const relTol = Math.max(1e-14, options?.tolerance ?? 1e-10);

  const evalCost = (p: readonly number[]): number => {
    const px0 = p[0];
    const pH = p[1];
    const pW = p[2];
    const pg = p[3];
    const pb0 = p[4];
    const pb1 = p[5];
    const invHW = 2 / pW;
    let sse = 0;
    for (let k = 0; k < m; k++) {
      const xk = ux[k];
      const u = (xk - px0) * invHW;
      const u2 = u * u;
      const G = Math.exp(-ln2 * u2);
      const L = 1 / (1 + u2);
      const yhat = pH * (pg * G + (1 - pg) * L) + pb0 + pb1 * xk;
      const r = fy[k] - yhat;
      sse += r * r;
    }
    return sse;
  };

  let params = [initX0, initHeight, initWidth, 0.5, initB0, initB1];
  let cost = evalCost(params);
  let lambda = 1e-3;
  let iterations = 0;
  const J = new Float64Array(6);

  for (let iter = 0; iter < maxIterations; iter++) {
    iterations = iter + 1;
    const [px0, pH, pW, pg, pb0, pb1] = params;
    const invHW = 2 / pW;
    const invW = 1 / pW;

    const JtJ: number[][] = [
      [0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0],
    ];
    const Jtr = [0, 0, 0, 0, 0, 0];

    for (let k = 0; k < m; k++) {
      const xk = ux[k];
      const u = (xk - px0) * invHW;
      const u2 = u * u;
      const G = Math.exp(-ln2 * u2);
      const L = 1 / (1 + u2);
      const P = pg * G + (1 - pg) * L;
      const yhat = pH * P + pb0 + pb1 * xk;
      const r = fy[k] - yhat;

      const dPdu = -2 * u * (pg * ln2 * G + (1 - pg) * L * L);
      J[0] = pH * dPdu * (-invHW); // d/dx0
      J[1] = P; // d/dH
      J[2] = pH * dPdu * (-u * invW); // d/dW
      J[3] = pH * (G - L); // d/dg
      J[4] = 1; // d/db0
      J[5] = xk; // d/db1

      for (let i = 0; i < 6; i++) {
        const ji = J[i];
        Jtr[i] += ji * r;
        for (let j = i; j < 6; j++) {
          JtJ[i][j] += ji * J[j];
        }
      }
    }
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < i; j++) {
        JtJ[i][j] = JtJ[j][i];
      }
    }

    // Active-set projection for box-constrained g in [0, 1] so boundary fits converge rapidly
    const lockG = (pg <= 1e-12 && Jtr[3] <= 0) || (pg >= 1 - 1e-12 && Jtr[3] >= 0);
    if (lockG) {
      for (let i = 0; i < 6; i++) {
        JtJ[3][i] = 0;
        JtJ[i][3] = 0;
      }
      JtJ[3][3] = 1;
      Jtr[3] = 0;
    }

    let accepted = false;
    for (let attempt = 0; attempt < 12; attempt++) {
      const A = JtJ.map((row, i) =>
        row.map((v, j) => (i === j ? v + lambda * Math.max(v, 1e-12) : v)),
      );
      const delta = solveSmallLinearSystem(A, Jtr);
      if (!delta) {
        lambda = Math.min(1e12, lambda * 10);
        continue;
      }

      const cand = [
        Math.max(-maxShiftX, Math.min(maxShiftX, px0 + delta[0])),
        Math.max(1e-6, pH + delta[1]),
        Math.max(minWidthX, Math.min(maxWidthX, pW + delta[2])),
        Math.max(0, Math.min(1, pg + delta[3])),
        pb0 + delta[4],
        pb1 + delta[5],
      ];

      const candCost = evalCost(cand);
      if (Number.isFinite(candCost) && candCost < cost) {
        const relImprove = (cost - candCost) / Math.max(cost, 1e-15);
        let maxParamStep = 0;
        for (let i = 0; i < 6; i++) {
          const stepRel = Math.abs(cand[i] - params[i]) / (1 + Math.abs(params[i]));
          if (stepRel > maxParamStep) maxParamStep = stepRel;
        }
        params = cand;
        cost = candCost;
        lambda = Math.max(1e-12, lambda * 0.3);
        accepted = true;
        if (relImprove < relTol || maxParamStep < 1e-11 || cost < 1e-14) {
          iter = maxIterations;
        }
        break;
      } else {
        lambda = Math.min(1e12, lambda * 5);
      }
    }

    if (!accepted) {
      break;
    }
  }

  const [fx0, fH, fW, fg, fb0, fb1] = params;
  const centre = xRef + fx0;
  const baselineOffset = fb0 - fb1 * xRef;
  const baselineSlope = fb1;
  const baselineAtPeak = baselineOffset + baselineSlope * centre;
  const yPeak = fH + baselineAtPeak;
  const rSquared = Math.max(0, 1 - cost / sst);

  if (
    !Number.isFinite(centre) ||
    !Number.isFinite(fH) ||
    !Number.isFinite(fW) ||
    !Number.isFinite(yPeak) ||
    fH <= 1e-6 ||
    fW <= 0 ||
    rSquared < 0.2
  ) {
    return buildFallbackFit(intensities, peakIndex, requestedMethod, 'renishawWire', halfWindow, rawFwhm, bBase);
  }

  const percentGaussian = fg * 100;
  // Exact analytical area of Mixed Pseudo-Voigt: g*(H*W*sqrt(pi/ln2)/2) + (1-g)*(H*W*pi/2)
  const area = fH * fW * (fg * (Math.sqrt(Math.PI / ln2) / 2) + (1 - fg) * (Math.PI / 2));
  const dof = Math.max(1, m - 6);
  const chiSq = cost / (dof * fH * fH);

  const xPeakPx = hasCalibratedX ? findPixelAtAxisValue(xArr, centre, peakIndex) : centre;
  const fwhmPx = fW / localStepX;

  if (!Number.isFinite(xPeakPx) || !Number.isFinite(fwhmPx) || fwhmPx <= 0) {
    return buildFallbackFit(intensities, peakIndex, requestedMethod, 'renishawWire', halfWindow, rawFwhm, bBase);
  }

  const regionStartX = Math.min(xArr[firstIdx], xArr[lastIdx]);
  const regionEndX = Math.max(xArr[firstIdx], xArr[lastIdx]);
  const invHalfWidth = 2 / fW;

  const evaluateBaselineAtX = (x: number): number => baselineOffset + baselineSlope * x;
  const evaluateAtX = (x: number): number => {
    const u = (x - centre) * invHalfWidth;
    const u2 = u * u;
    const G = Math.exp(-ln2 * u2);
    const L = 1 / (1 + u2);
    return fH * (fg * G + (1 - fg) * L) + baselineOffset + baselineSlope * x;
  };

  const renderHalfSpan = Math.max(10, Math.ceil(3.5 * fwhmPx), halfWindow);

  const wireFit: RenishawWireFitParams = {
    centre,
    width: fW,
    height: fH,
    percentGaussian,
    area,
    baselineOffset,
    baselineSlope,
    chiSq,
    rSquared,
    iterations,
    regionStart: regionStartX,
    regionEnd: regionEndX,
    evaluateAtX,
    evaluateBaselineAtX,
  };

  return {
    requestedMethod,
    model: 'renishawWire',
    modelLabel: formatModelLabel(requestedMethod, 'renishawWire', false),
    peakIndex,
    halfWindow,
    rawFwhm,
    xPeak: xPeakPx,
    yPeak,
    fwhm: fwhmPx,
    baseline: baselineAtPeak,
    renderHalfSpan,
    a: -ln2 / (fwhmPx * fwhmPx * 0.25),
    b: 0,
    c: Math.log(Math.max(1e-6, fH)),
    isFallback: false,
    wireFit,
    evaluate: (pixel: number) => {
      const x = hasCalibratedX ? interpolateAxisAtPixel(xArr, pixel) : pixel;
      return evaluateAtX(x);
    },
  };
}

function buildFallbackFit(
  intensities: ArrayLike<number>,
  peakIndex: number,
  requestedMethod: CurveFitMethod,
  model: ResolvedCurveFitModel,
  halfWindow: number,
  rawFwhm: number,
  baseline: number,
): CurveFitResult {
  const n = intensities.length;
  const clampedIdx = n > 0 ? Math.max(0, Math.min(n - 1, Math.round(peakIndex))) : 0;
  const rawPeak = n > 0 && Number.isFinite(intensities[clampedIdx]) ? intensities[clampedIdx] : 0;
  const renderHalfSpan = Math.max(10, Math.ceil(3.5 * rawFwhm));

  return {
    requestedMethod,
    model,
    modelLabel: formatModelLabel(requestedMethod, model, true),
    peakIndex: clampedIdx,
    halfWindow,
    rawFwhm,
    xPeak: clampedIdx,
    yPeak: rawPeak,
    fwhm: null,
    baseline,
    renderHalfSpan,
    a: 0,
    b: 0,
    c: 0,
    isFallback: true,
    evaluate: (x: number) => {
      if (n === 0) return 0;
      if (x <= 0) return intensities[0];
      if (x >= n - 1) return intensities[n - 1];
      const lo = Math.floor(x);
      const hi = Math.min(n - 1, lo + 1);
      const frac = x - lo;
      return intensities[lo] + (intensities[hi] - intensities[lo]) * frac;
    },
  };
}

/**
 * Fits a sub-pixel spectral peak curve around `peakIndex` using either adaptive model
 * selection (`'auto'`) or an explicit mathematical model (`'renishawWire'`, `'gaussian3'`,
 * `'gaussian5'`, `'gaussian7'`, `'lorentzian'`, `'parabolic'`).
 */
export function fitPeakCurve(
  intensities: ArrayLike<number>,
  peakIndex: number,
  method: CurveFitMethod = 'auto',
  options?: CurveFitOptions,
): CurveFitResult {
  const n = intensities.length;
  if (n === 0 || !Number.isInteger(peakIndex) || peakIndex < 0 || peakIndex >= n) {
    const defaultModel: ResolvedCurveFitModel = method === 'auto' ? 'gaussian5' : method;
    return buildFallbackFit(intensities, Number.isFinite(peakIndex) ? peakIndex : 0, method, defaultModel, 2, 2, 0);
  }

  const { rawFwhm, baseline: bBase } = estimatePeakWidthAndBaseline(intensities, peakIndex);

  if (method === 'renishawWire') {
    return fitRenishawWireCurve(intensities, peakIndex, method, rawFwhm, bBase, options);
  }

  let model: ResolvedCurveFitModel;
  let halfWindow: number;

  if (method === 'auto') {
    if (rawFwhm < 4) {
      model = 'gaussian3';
      halfWindow = 1;
    } else if (rawFwhm <= 9) {
      model = 'gaussian5';
      halfWindow = 2;
    } else {
      model = 'lorentzian';
      halfWindow = Math.min(15, Math.max(3, Math.round(0.6 * rawFwhm)));
    }
  } else {
    model = method;
    if (method === 'gaussian3' || method === 'parabolic') {
      halfWindow = 1;
    } else if (method === 'gaussian5') {
      halfWindow = 2;
    } else if (method === 'gaussian7') {
      halfWindow = 3;
    } else {
      halfWindow = Math.min(15, Math.max(3, Math.round(0.6 * rawFwhm)));
    }
  }

  // Shrink Lorentzian halfWindow only if peak sits near array edge, while keeping >= 2 if possible
  const maxAvailableHalf = Math.min(peakIndex, n - 1 - peakIndex);
  if (model === 'lorentzian' && halfWindow > maxAvailableHalf) {
    halfWindow = maxAvailableHalf;
  }

  if (halfWindow < 1 || peakIndex - halfWindow < 0 || peakIndex + halfWindow >= n) {
    return buildFallbackFit(intensities, peakIndex, method, model, halfWindow, rawFwhm, bBase);
  }

  // Extract window intensities & validate finiteness
  const windowLen = 2 * halfWindow + 1;
  const rawWindow = new Array<number>(windowLen);
  for (let k = 0; k < windowLen; k++) {
    const v = intensities[peakIndex - halfWindow + k];
    if (!Number.isFinite(v)) {
      return buildFallbackFit(intensities, peakIndex, method, model, halfWindow, rawFwhm, bBase);
    }
    rawWindow[k] = v;
  }

  if (model === 'gaussian3' || model === 'gaussian5' || model === 'gaussian7') {
    const logVals = rawWindow.map((v) => Math.log(Math.max(1e-6, v - bBase)));
    let a: number;
    let b: number;
    let c: number;

    if (model === 'gaussian3') {
      // Exact 3-point log-parabola on dx = -1, 0, +1
      const [lM1, l0, lP1] = logVals;
      a = (lM1 - 2 * l0 + lP1) / 2;
      b = (lP1 - lM1) / 2;
      c = l0;
    } else if (model === 'gaussian5') {
      // Exact 5-point least-squares log-parabola on dx = -2, -1, 0, +1, +2
      const [lM2, lM1, l0, lP1, lP2] = logVals;
      a = (2 * lM2 - lM1 - 2 * l0 - lP1 + 2 * lP2) / 14;
      b = (-2 * lM2 - lM1 + lP1 + 2 * lP2) / 10;
      c = (-3 * lM2 + 12 * lM1 + 17 * l0 + 12 * lP1 - 3 * lP2) / 35;
    } else {
      // Exact 7-point least-squares log-parabola on dx = -3, -2, -1, 0, +1, +2, +3
      const [lM3, lM2, lM1, l0, lP1, lP2, lP3] = logVals;
      a = (5 * lM3 - 3 * lM1 - 4 * l0 - 3 * lP1 + 5 * lP3) / 84;
      b = (-3 * lM3 - 2 * lM2 - lM1 + lP1 + 2 * lP2 + 3 * lP3) / 28;
      c = (-2 * lM3 + 3 * lM2 + 6 * lM1 + 7 * l0 + 6 * lP1 + 3 * lP2 - 2 * lP3) / 21;
    }

    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || a >= -1e-6) {
      return buildFallbackFit(intensities, peakIndex, method, model, halfWindow, rawFwhm, bBase);
    }

    const dxPeak = -b / (2 * a);
    if (!Number.isFinite(dxPeak) || Math.abs(dxPeak) > 1.5) {
      return buildFallbackFit(intensities, peakIndex, method, model, halfWindow, rawFwhm, bBase);
    }

    const xPeak = peakIndex + dxPeak;
    const yPeak = Math.exp(c - (b * b) / (4 * a)) + bBase;
    const fwhm = 2 * Math.sqrt(-Math.log(2) / a);

    if (!Number.isFinite(xPeak) || !Number.isFinite(yPeak) || !Number.isFinite(fwhm) || fwhm <= 0) {
      return buildFallbackFit(intensities, peakIndex, method, model, halfWindow, rawFwhm, bBase);
    }

    const renderHalfSpan = Math.max(10, Math.ceil(3.5 * fwhm));
    return {
      requestedMethod: method,
      model,
      modelLabel: formatModelLabel(method, model, false),
      peakIndex,
      halfWindow,
      rawFwhm,
      xPeak,
      yPeak,
      fwhm,
      baseline: bBase,
      renderHalfSpan,
      a,
      b,
      c,
      isFallback: false,
      evaluate: (x: number) => {
        const dx = x - peakIndex;
        return Math.exp(a * dx * dx + b * dx + c) + bBase;
      },
    };
  }

  if (model === 'lorentzian') {
    const yVals = rawWindow.map((v) => Math.max(1e-6, v - bBase));
    const maxY = Math.max(...yVals, 1e-6);
    const zVals = yVals.map((y) => 1 / y);
    // Gauss-Markov variance weights for Z = 1/y under intensity-space error: w_i ∝ y_i^4
    const weights = yVals.map((y) => {
      const r = y / maxY;
      return Math.max(1e-12, r * r * r * r);
    });
    const quad = fitWeightedQuadratic(zVals, weights, halfWindow);
    if (!quad) {
      return buildFallbackFit(intensities, peakIndex, method, model, halfWindow, rawFwhm, bBase);
    }
    const { a, b, c } = quad;

    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || a <= 1e-12) {
      return buildFallbackFit(intensities, peakIndex, method, model, halfWindow, rawFwhm, bBase);
    }

    const dxPeak = -b / (2 * a);
    const maxAllowedShift = Math.max(1.5, halfWindow * 0.6);
    if (!Number.isFinite(dxPeak) || Math.abs(dxPeak) > maxAllowedShift) {
      return buildFallbackFit(intensities, peakIndex, method, model, halfWindow, rawFwhm, bBase);
    }

    const zMin = c - (b * b) / (4 * a);
    if (!Number.isFinite(zMin) || zMin <= 1e-12) {
      return buildFallbackFit(intensities, peakIndex, method, model, halfWindow, rawFwhm, bBase);
    }

    const xPeak = peakIndex + dxPeak;
    const yPeak = 1 / Math.max(1e-6, zMin) + bBase;
    const fwhm = 2 * Math.sqrt(Math.max(0, zMin / a));

    if (!Number.isFinite(xPeak) || !Number.isFinite(yPeak) || !Number.isFinite(fwhm) || fwhm <= 0) {
      return buildFallbackFit(intensities, peakIndex, method, model, halfWindow, rawFwhm, bBase);
    }

    const renderHalfSpan = Math.max(10, Math.ceil(3.5 * fwhm));
    return {
      requestedMethod: method,
      model,
      modelLabel: formatModelLabel(method, model, false),
      peakIndex,
      halfWindow,
      rawFwhm,
      xPeak,
      yPeak,
      fwhm,
      baseline: bBase,
      renderHalfSpan,
      a,
      b,
      c,
      isFallback: false,
      evaluate: (x: number) => {
        const dx = x - peakIndex;
        const denom = a * dx * dx + b * dx + c;
        return 1 / Math.max(1e-12, denom) + bBase;
      },
    };
  }

  // Parabolic model: 3-point quadratic fit directly to raw_i across dx = -1, 0, +1
  const [rawM1, raw0, rawP1] = rawWindow;
  const a = (rawM1 - 2 * raw0 + rawP1) / 2;
  const b = (rawP1 - rawM1) / 2;
  const c = raw0;

  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || a >= -1e-6) {
    return buildFallbackFit(intensities, peakIndex, method, model, halfWindow, rawFwhm, bBase);
  }

  const dxPeak = -b / (2 * a);
  if (!Number.isFinite(dxPeak) || Math.abs(dxPeak) > 1.5) {
    return buildFallbackFit(intensities, peakIndex, method, model, halfWindow, rawFwhm, bBase);
  }

  const xPeak = peakIndex + dxPeak;
  const yPeak = c - (b * b) / (4 * a);
  const amplitude = Math.max(1e-6, yPeak - bBase);
  const fwhm = 2 * Math.sqrt(Math.max(0, (-0.5 * amplitude) / a));

  if (!Number.isFinite(xPeak) || !Number.isFinite(yPeak) || !Number.isFinite(fwhm) || fwhm <= 0) {
    return buildFallbackFit(intensities, peakIndex, method, model, halfWindow, rawFwhm, bBase);
  }

  const renderHalfSpan = Math.max(10, Math.ceil(3.5 * fwhm));
  return {
    requestedMethod: method,
    model,
    modelLabel: formatModelLabel(method, model, false),
    peakIndex,
    halfWindow,
    rawFwhm,
    xPeak,
    yPeak,
    fwhm,
    baseline: bBase,
    renderHalfSpan,
    a,
    b,
    c,
    isFallback: false,
    evaluate: (x: number) => {
      const dx = x - peakIndex;
      const val = a * dx * dx + b * dx + c;
      // Clamp cleanly at the local baseline so the rendered parabolic dome tapers into B_base
      return Math.max(bBase, val);
    },
  };
}

/**
 * Convenience wrapper for 5-point Gaussian log-parabola peak fitting.
 */
export function fitGaussianPeak(
  intensities: ArrayLike<number>,
  peakIndex: number,
): GaussianPeakFit {
  return fitPeakCurve(intensities, peakIndex, 'gaussian5');
}

/**
 * Samples a fitted peak curve across [peakIndex - renderHalfSpan, peakIndex + renderHalfSpan]
 * (clamped to [0, totalPoints - 1]) at fixed pixel intervals (default 0.05 px).
 */
export function samplePeakCurve(
  fit: CurveFitResult,
  totalPoints: number,
  halfSpan?: number,
  step = 0.05,
): SampledCurvePoint[] {
  if (totalPoints <= 0 || step <= 0) return [];
  const effectiveHalfSpan = halfSpan ?? fit.renderHalfSpan;
  const startPx = Math.max(0, fit.peakIndex - effectiveHalfSpan);
  const endPx = Math.min(totalPoints - 1, fit.peakIndex + effectiveHalfSpan);
  if (endPx < startPx) return [];

  const steps = Math.round((endPx - startPx) / step);
  const points: SampledCurvePoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const pixel = i === steps ? endPx : startPx + i * step;
    const intensity = fit.evaluate(pixel);
    if (Number.isFinite(intensity)) {
      points.push({ pixel, intensity });
    }
  }
  return points;
}

/** Backwards-compatible alias for sampling fitted curves. */
export const sampleGaussianPeakCurve = samplePeakCurve;

/**
 * Linearly interpolates a calibrated spectral X-axis array at a fractional pixel coordinate.
 */
export function interpolateAxisAtPixel(xValues: ArrayLike<number>, pixel: number): number {
  const n = xValues.length;
  if (n === 0) return 0;
  if (n === 1) return xValues[0];
  if (pixel <= 0) {
    return xValues[0] + (xValues[1] - xValues[0]) * pixel;
  }
  if (pixel >= n - 1) {
    return xValues[n - 1] + (xValues[n - 1] - xValues[n - 2]) * (pixel - (n - 1));
  }
  const lo = Math.floor(pixel);
  const hi = Math.min(n - 1, lo + 1);
  const frac = pixel - lo;
  return xValues[lo] + (xValues[hi] - xValues[lo]) * frac;
}
