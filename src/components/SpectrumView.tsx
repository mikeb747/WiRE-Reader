import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calculator,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Download,
  Layers,
  Maximize2,
  Minimize2,
  RotateCcw,
  Rows3,
  Ruler,
  SlidersHorizontal,
  Trash2,
  Upload,
  Waves,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  analyzeWdfPeakLineMatch,
  autoSmoothSpectrum,
  autoSubtractBaseline,
  buildCalInfoFromRegistry,
  buildCalInfoFromWdfEmbedded,
  buildCalInfoFromWdfScansAndLines,
  convertPixelsWithGratingCal,
  convertXAxis,
  DEFAULT_CALIBRATION_WEIGHTING_AXES,
  detectPeaks,
  findSpectrumIndexForMotorStep,
  fitPeakCurve,
  formatCalibrationWeightingAxesLabel,
  getSpectrum,
  hasEmbeddedWdfGratingCal,
  interpolateAxisAtPixel,
  isGratingCalDataWdf,
  isPixelAxisWdf,
  isSpatialMap2D,
  listCalibrationRegistries,
  matchCalInfoToWdf,
  matchLinesFileToWdf,
  projectCalibrationLinesForDisplay,
  resolveCalibrationLaserWavenumber,
  resolveSpectrumGratingPosition,
  samplePeakCurve,
  smoothSpectrumSavitzkyGolay,
  subtractBaseline,
  WdfDataUnits,
  type AutoBaselineResult,
  type AutoSmoothResult,
  type CalibrationParameterSource,
  type CalibrationWeightingAxes,
  type CurveFitMethod,
  type CurveFitResult,
  type GratingCalInfo,
  type PeakLineMatchOptions,
  type PeakLineMatchSummary,
  type ProjectedCalibrationLine,
  type SpectralTargetUnit,
  type WdfFile,
  type WdfPeak,
} from '../lib/wdf';
import {
  classifyLightSealScan,
  computeExtendedSteelScaling,
  formatExposureTime,
  FIVE_POS_PEAK_X_MAX,
  FIVE_POS_PEAK_X_MIN,
  findPeakIndexInRange,
  formatPowerSummary,
  isExtendedSteelScan,
  isFivePosScan,
  stripWdfExtension,
} from '../lib/format';
import {
  clampToPlotBox,
  computeClampedDragZoom,
  computeDragOverlayRect,
  type PlotBox,
} from '../lib/plotZoom';
import { CCD_FWHM_TARGET, classifyCcdFwhmSample } from '../lib/signoffReport';
import { CalInfoScatterPlot } from './CalInfoScatterPlot';
import {
  CalibrationParametersBar,
  type CalibrationRegistryOption,
} from './CalibrationParametersBar';
import { DataArithmeticModal } from './DataArithmeticModal';
import { ScanMapChart, type ActiveIntegrationWindow } from './ScanMapChart';
import { SpatialMapOverlay } from './SpatialMapOverlay';
import type {
  LoadedCalInfoFile,
  LoadedCalibrationLinesFile,
  LoadedRegistryFile,
  LoadedSample,
} from './Sidebar';
import { TraceColorPicker } from './TraceColorPicker';

export type BaselineStrength = 'auto' | 'gentle' | 'standard' | 'aggressive';
export type SmoothStrength = 'auto' | 'light' | 'medium' | 'strong' | 'veryStrong';

const MANUAL_BASELINE_LAMBDA: Record<Exclude<BaselineStrength, 'auto'>, number> = {
  gentle: 1e6,
  standard: 1e5,
  aggressive: 1e4,
};

const MANUAL_SMOOTH_CONFIG: Record<
  Exclude<SmoothStrength, 'auto'>,
  { windowSize: number; polyOrder: number; label: string }
> = {
  light: { windowSize: 7, polyOrder: 3, label: 'Light (7 pts)' },
  medium: { windowSize: 15, polyOrder: 3, label: 'Medium (15 pts)' },
  strong: { windowSize: 25, polyOrder: 3, label: 'Strong (25 pts)' },
  veryStrong: { windowSize: 41, polyOrder: 2, label: 'Very Strong (41 pts)' },
};

const CURVE_FIT_METHOD_OPTIONS: Array<{ value: CurveFitMethod; label: string }> = [
  { value: 'renishawWire', label: 'Renishaw WiRE' },
  { value: 'auto', label: 'Auto (Adaptive)' },
  { value: 'gaussian3', label: '3-pt Gaussian (Sharp)' },
  { value: 'gaussian5', label: '5-pt Gaussian (Medium)' },
  { value: 'gaussian7', label: '7-pt Gaussian (Wide)' },
  { value: 'lorentzian', label: 'Lorentzian (Broad/Raman)' },
  { value: 'parabolic', label: 'Parabolic (Fast)' },
];

interface SpectrumViewProps {
  samples: LoadedSample[];
  activeSampleId: string;
  wdf: WdfFile;
  fileName: string;
  calInfoFiles?: LoadedCalInfoFile[];
  registryFiles?: LoadedRegistryFile[];
  onOpenCalInfoClick?: () => void;
  onBuildCalInfo?: (
    sampleId: string,
    linesFileId: string | null,
    mode?: 'auto' | 'scans' | 'scansWeighted',
  ) => string | null;
  onDownloadCalInfo?: (calFile: LoadedCalInfoFile) => void;
  calLinesFiles?: LoadedCalibrationLinesFile[];
  onOpenCalLinesClick?: () => void;
  onSelectCalLinesFile?: (id: string) => void;
  targetUnit: SpectralTargetUnit;
  onChangeTargetUnit: (unit: SpectralTargetUnit) => void;
  baselineEnabled: boolean;
  onToggleBaseline: () => void;
  baselineStrength: BaselineStrength;
  onChangeBaselineStrength: (strength: BaselineStrength) => void;
  smoothEnabled: boolean;
  onToggleSmooth: () => void;
  smoothStrength: SmoothStrength;
  onChangeSmoothStrength: (strength: SmoothStrength) => void;
  onToggleSampleVisible: (id: string) => void;
  onSetAllVisible: (visible: boolean) => void;
  onChangeSampleColor: (id: string, color: string) => void;
  onCreateDerivedSample?: (result: { fileName: string; wdf: WdfFile; formulaLabel: string }) => void;
  unnormalizedOverlayKey?: number;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
}

const STANDARD_UNIT_OPTIONS: Array<{ id: Exclude<SpectralTargetUnit, 'native'>; label: string }> = [
  { id: 'ramanShift', label: 'Raman Shift' },
  { id: 'wavenumber', label: 'Abs. cm⁻¹' },
  { id: 'nanometre', label: 'Wavelength nm' },
  { id: 'electronVolt', label: 'Energy eV' },
];

function wdfUnitToTargetUnit(unit: WdfDataUnits | undefined): Exclude<SpectralTargetUnit, 'native'> | null {
  switch (unit) {
    case WdfDataUnits.RamanShift:
      return 'ramanShift';
    case WdfDataUnits.Wavenumber:
      return 'wavenumber';
    case WdfDataUnits.Nanometre:
      return 'nanometre';
    case WdfDataUnits.ElectronVolt:
      return 'electronVolt';
    default:
      return null;
  }
}

const DEFAULT_CHART_WIDTH = 960;
const DEFAULT_CHART_HEIGHT = 400;
const MARGIN_TOP = 8;
const MARGIN_RIGHT = 8;
const MARGIN_BOTTOM = 38;

function niceTicks(min: number, max: number, count: number): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return [min];
  const rawStep = (max - min) / Math.max(count - 1, 1);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const niceStep = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const start = Math.ceil(min / niceStep) * niceStep;
  const ticks: number[] = [];
  for (let v = start; v <= max + niceStep * 1e-6; v += niceStep) {
    ticks.push(Object.is(v, -0) ? 0 : Number(v.toPrecision(10)));
  }
  return ticks;
}

function formatTick(val: number, step: number): string {
  if (Math.abs(val) < 1e-9) return '0';
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
  if (decimals === 0) {
    return Math.round(val).toLocaleString();
  }
  return val.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function formatRangeInputNumber(val: number): string {
  if (!Number.isFinite(val)) return '';
  const rounded = Math.abs(val) < 1e-6 ? 0 : Number(val.toFixed(1));
  return String(rounded);
}

interface FwhmSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  fwhmPx: number;
  fwhmCal: number;
}

interface ComputedCurveFit {
  fit: CurveFitResult;
  xPeakCalibrated: number;
  yPeakDisplay: number;
  fwhmCalibrated: number | null;
  fwhmSegment?: FwhmSegment;
  samples: Array<{ pixel: number; x: number; y: number }>;
  windowPoints: Array<{ pixel: number; x: number; y: number }>;
  wireBaselineSegment?: { x1: number; y1: number; x2: number; y2: number };
  zoomMinX: number;
  zoomMaxX: number;
}

interface ComputedTrace {
  id: string;
  fileName: string;
  title: string;
  color: string;
  isCcdFwhmScan: boolean;
  isFivePosScan: boolean;
  points: Array<{ x: number; y: number; rawY: number; baselineY: number; origIdx: number }>;
  workingY: Float64Array;
  xs: Float64Array;
  scaleMin: number;
  scaleSpan: number;
  isNormalized: boolean;
  label: string;
  symbol: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  meanY: number;
  peak: { x: number; y: number; origIdx: number } | null;
  peaks: WdfPeak[];
  peakFit: ComputedCurveFit | null;
  autoBaselineProfile?: AutoBaselineResult['profile'];
  autoBaselineLambda?: number;
  smoothWindowSize?: number;
  autoSmoothProfile?: AutoSmoothResult['profile'];
}

const WARM_TRACE_COLORS = new Set(['#ea580c', '#dc2626', '#e11d48', '#d97706', '#9a3412', '#f97316']);

function getCurveFitStrokeColor(traceColor: string): string {
  return WARM_TRACE_COLORS.has(traceColor.toLowerCase()) ? '#0D9488' : '#EA580C';
}

function buildComputedCurveFit(
  workingY: Float64Array,
  xs: Float64Array,
  peakIdx: number,
  normalize: boolean,
  scaleMin: number,
  scaleSpan: number,
  method: CurveFitMethod,
  precomputedFit?: CurveFitResult,
  regionRange?: [number, number] | null,
): ComputedCurveFit | null {
  const n = workingY.length;
  if (n === 0 || peakIdx < 0 || peakIdx >= n) return null;

  const fit =
    precomputedFit ??
    fitPeakCurve(workingY, peakIdx, method, {
      xValues: xs,
      regionStart: regionRange ? regionRange[0] : undefined,
      regionEnd: regionRange ? regionRange[1] : undefined,
    });
  const toDisplayY = (v: number) => (normalize ? ((v - scaleMin) / scaleSpan) * 100 : v);
  const xPeakCalibrated = fit.wireFit
    ? fit.wireFit.centre
    : interpolateAxisAtPixel(xs, fit.xPeak);
  const yPeakDisplay = toDisplayY(fit.yPeak);

  let fwhmCalibrated: number | null = null;
  if (fit.wireFit) {
    fwhmCalibrated = fit.wireFit.width;
  } else if (fit.fwhm !== null && n >= 2) {
    const lo = Math.max(0, peakIdx - 1);
    const hi = Math.min(n - 1, peakIdx + 1);
    const stepX = Math.abs(xs[hi] - xs[lo]) / Math.max(1, hi - lo);
    if (Number.isFinite(stepX) && stepX > 0) {
      fwhmCalibrated = fit.fwhm * stepX;
    }
  }

  const samples = fit.isFallback
    ? []
    : samplePeakCurve(fit, n, fit.renderHalfSpan, 0.05).map((pt) => ({
        pixel: pt.pixel,
        x: interpolateAxisAtPixel(xs, pt.pixel),
        y: toDisplayY(pt.intensity),
      }));

  let wireBaselineSegment: ComputedCurveFit['wireBaselineSegment'];
  if (fit.wireFit && !fit.isFallback) {
    const { regionStart, regionEnd, evaluateBaselineAtX } = fit.wireFit;
    wireBaselineSegment = {
      x1: regionStart,
      y1: toDisplayY(evaluateBaselineAtX(regionStart)),
      x2: regionEnd,
      y2: toDisplayY(evaluateBaselineAtX(regionEnd)),
    };
  }

  const windowPoints: Array<{ pixel: number; x: number; y: number }> = [];
  const winStart = Math.max(0, peakIdx - fit.halfWindow);
  const winEnd = Math.min(n - 1, peakIdx + fit.halfWindow);
  for (let i = winStart; i <= winEnd; i++) {
    windowPoints.push({
      pixel: i,
      x: xs[i],
      y: toDisplayY(workingY[i]),
    });
  }

  const zoomHalfPx = Math.min(60, Math.max(10, Math.ceil(3.5 * (fit.fwhm ?? fit.rawFwhm))));
  const zoomLoIdx = Math.max(0, peakIdx - zoomHalfPx);
  const zoomHiIdx = Math.min(n - 1, peakIdx + zoomHalfPx);
  const zoomMinX = Math.min(xs[zoomLoIdx], xs[zoomHiIdx]);
  const zoomMaxX = Math.max(xs[zoomLoIdx], xs[zoomHiIdx]);

  let fwhmSegment: FwhmSegment | undefined;
  if (!fit.isFallback && fit.fwhm !== null && Number.isFinite(fit.fwhm) && fit.fwhm > 0) {
    if (fit.wireFit) {
      const { centre, width, height, evaluateBaselineAtX } = fit.wireFit;
      if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
        const x1 = centre - width * 0.5;
        const x2 = centre + width * 0.5;
        fwhmSegment = {
          x1,
          y1: toDisplayY(evaluateBaselineAtX(x1) + height * 0.5),
          x2,
          y2: toDisplayY(evaluateBaselineAtX(x2) + height * 0.5),
          fwhmPx: fit.fwhm,
          fwhmCal: width,
        };
      }
    } else if (fwhmCalibrated !== null && Number.isFinite(fwhmCalibrated) && fwhmCalibrated > 0) {
      const x1 = xPeakCalibrated - fwhmCalibrated * 0.5;
      const x2 = xPeakCalibrated + fwhmCalibrated * 0.5;
      const halfY = toDisplayY(fit.baseline + (fit.yPeak - fit.baseline) * 0.5);
      fwhmSegment = {
        x1,
        y1: halfY,
        x2,
        y2: halfY,
        fwhmPx: fit.fwhm,
        fwhmCal: fwhmCalibrated,
      };
    }
  }

  return {
    fit,
    xPeakCalibrated,
    yPeakDisplay,
    fwhmCalibrated,
    fwhmSegment,
    samples,
    windowPoints,
    wireBaselineSegment,
    zoomMinX,
    zoomMaxX,
  };
}

interface PickedPeakEntry {
  id: string;
  sampleId: string;
  spectrumIndex: number;
  origIdx: number;
}

interface ResolvedPickedPeak {
  entry: PickedPeakEntry;
  trace: ComputedTrace;
  point: ComputedTrace['points'][number];
}

function buildTrace(
  sampleId: string,
  fileName: string,
  wdf: WdfFile,
  color: string,
  spectrumIndex: number,
  targetUnit: SpectralTargetUnit,
  sortAscending: boolean,
  smoothEnabled: boolean,
  smoothStrength: SmoothStrength,
  baselineEnabled: boolean,
  baselineStrength: BaselineStrength,
  normalize: boolean,
  curveFitEnabled: boolean,
  curveFitMethod: CurveFitMethod,
  gratingCal?: { calInfo: GratingCalInfo; motorStep: number; laserWavenumberCm1?: number } | null,
  folderName?: string | null,
  yDivisor = 1,
): ComputedTrace | null {
  if (!wdf.xAxis) return null;

  let converted: { values: Float64Array; label: string; symbol: string };
  if (isPixelAxisWdf(wdf)) {
    if (targetUnit !== 'native' && gratingCal) {
      const effectiveLaserWn =
        wdf.header.laserWavenumber > 0
          ? wdf.header.laserWavenumber
          : (gratingCal.laserWavenumberCm1 ?? 0);
      converted = convertPixelsWithGratingCal(
        wdf.xAxis.values,
        gratingCal.motorStep,
        gratingCal.calInfo,
        targetUnit,
        effectiveLaserWn,
      );
    } else {
      const wxdaLabel =
        typeof wdf.propertySets['WXDA']?.['XListLabel'] === 'string'
          ? (wdf.propertySets['WXDA']['XListLabel'] as string)
          : null;
      const base = convertXAxis(wdf.xAxis, wdf.header.laserWavenumber, 'native');
      converted = {
        values: base.values,
        label: wxdaLabel || base.label,
        symbol: wxdaLabel && /pixel/i.test(wxdaLabel) ? 'px' : base.symbol,
      };
    }
  } else {
    converted = convertXAxis(wdf.xAxis, wdf.header.laserWavenumber, targetUnit);
  }

  const yRaw = getSpectrum(wdf, spectrumIndex);
  const n = Math.min(converted.values.length, yRaw.length);
  if (n === 0) return null;

  // Build ordered index array so smoothing and AsLS run sequentially along the plotted X direction
  const safeDivisor = Number.isFinite(yDivisor) && yDivisor > 0 ? yDivisor : 1;
  const order: Array<{ x: number; rawY: number; origIdx: number }> = [];
  for (let i = 0; i < n; i++) {
    order.push({ x: converted.values[i], rawY: yRaw[i] / safeDivisor, origIdx: i });
  }
  if (sortAscending) {
    order.sort((a, b) => a.x - b.x);
  }

  const orderedRawY = new Float64Array(order.length);
  for (let i = 0; i < order.length; i++) orderedRawY[i] = order[i].rawY;

  let denoisedY: Float64Array = orderedRawY;
  let smoothWindowSize: number | undefined;
  let autoSmoothProfile: AutoSmoothResult['profile'] | undefined;

  if (smoothEnabled) {
    if (smoothStrength === 'auto') {
      const res = autoSmoothSpectrum(orderedRawY);
      denoisedY = res.smoothed;
      smoothWindowSize = res.windowSize;
      autoSmoothProfile = res.profile;
    } else {
      const cfg = MANUAL_SMOOTH_CONFIG[smoothStrength];
      denoisedY = smoothSpectrumSavitzkyGolay(orderedRawY, {
        windowSize: cfg.windowSize,
        polyOrder: cfg.polyOrder,
      });
      smoothWindowSize = cfg.windowSize;
    }
  }

  let baselineArr: Float64Array;
  let workingY: Float64Array;
  let autoBaselineProfile: AutoBaselineResult['profile'] | undefined;
  let autoBaselineLambda: number | undefined;

  if (baselineEnabled) {
    if (baselineStrength === 'auto') {
      const res = autoSubtractBaseline(denoisedY);
      baselineArr = res.baseline;
      workingY = res.corrected;
      autoBaselineProfile = res.profile;
      autoBaselineLambda = res.lambda;
    } else {
      const lambda = MANUAL_BASELINE_LAMBDA[baselineStrength];
      const res = subtractBaseline(denoisedY, { lambda, p: 0.005, iterations: 10 });
      baselineArr = res.baseline;
      workingY = res.corrected;
    }
  } else {
    baselineArr = new Float64Array(order.length);
    workingY = denoisedY;
  }

  // Locate primary discrete maximum on workingY before normalization so Curve Fit runs on true intensities
  let minV = Infinity;
  let maxV = -Infinity;
  let rawPeakIdx = 0;
  for (let i = 0; i < workingY.length; i++) {
    const v = workingY[i];
    if (v < minV) minV = v;
    if (v > maxV) {
      maxV = v;
      rawPeakIdx = i;
    }
  }

  const rawXs = new Float64Array(order.length);
  for (let i = 0; i < order.length; i++) {
    rawXs[i] = order[i].x;
  }

  const isFivePos = isFivePosScan(fileName);
  const fivePosRawPeaks = isFivePos ? detectPeaks(rawXs, workingY, 5, 16) : [];
  const fivePosTargetIdx = isFivePos
    ? findPeakIndexInRange(rawXs, workingY, fivePosRawPeaks, FIVE_POS_PEAK_X_MIN, FIVE_POS_PEAK_X_MAX)
    : -1;
  const fitTargetIdx = fivePosTargetIdx >= 0 ? fivePosTargetIdx : rawPeakIdx;

  const primaryFitRaw = fitPeakCurve(workingY, fitTargetIdx, curveFitMethod, { xValues: rawXs });

  // Optional 0-100% normalization: when Curve Fit is ON, normalize both discrete data and fitted curve
  // relative to fitted yPeak so the fitted peak crest equals 100%.
  let scaleMin = 0;
  let scaleSpan = 1;
  if (normalize) {
    scaleMin = baselineEnabled ? 0 : minV;
    const referencePeak = curveFitEnabled ? primaryFitRaw.yPeak : maxV;
    const candidateSpan = referencePeak - scaleMin;
    scaleSpan = candidateSpan > 1e-9 ? candidateSpan : Math.max(maxV - scaleMin, 1);
  }

  const points: ComputedTrace['points'] = [];
  const xs = new Float64Array(order.length);
  const ys = new Float64Array(order.length);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let sumY = 0;
  let peakIdx = 0;

  for (let i = 0; i < order.length; i++) {
    const x = order[i].x;
    const rawVal = order[i].rawY;
    const baseVal = baselineArr[i];
    const y = normalize ? ((workingY[i] - scaleMin) / scaleSpan) * 100 : workingY[i];
    const dispRawY = normalize ? ((rawVal - scaleMin) / scaleSpan) * 100 : rawVal;
    const dispBaseY = normalize ? ((baseVal - scaleMin) / scaleSpan) * 100 : baseVal;

    points.push({ x, y, rawY: dispRawY, baselineY: dispBaseY, origIdx: order[i].origIdx });
    xs[i] = x;
    ys[i] = y;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) {
      maxY = y;
      peakIdx = i;
    }
    sumY += y;
  }

  const peakFit = buildComputedCurveFit(
    workingY,
    xs,
    fitTargetIdx,
    normalize,
    scaleMin,
    scaleSpan,
    curveFitMethod,
    primaryFitRaw,
  );
  const peaks = detectPeaks(xs, ys, 5, 16);

  const cleanName = stripWdfExtension(fileName);
  const cleanTitle = stripWdfExtension(wdf.header.title || cleanName);

  return {
    id: sampleId,
    fileName: cleanName,
    title: cleanTitle,
    color,
    isCcdFwhmScan: classifyCcdFwhmSample({ fileName, wdf, folderName }) !== null,
    isFivePosScan: isFivePos,
    points,
    workingY,
    xs,
    scaleMin,
    scaleSpan,
    isNormalized: normalize,
    label: converted.label,
    symbol: converted.symbol,
    minX,
    maxX,
    minY,
    maxY,
    meanY: points.length > 0 ? sumY / points.length : 0,
    peak: points[peakIdx] ? { x: points[peakIdx].x, y: points[peakIdx].y, origIdx: points[peakIdx].origIdx } : null,
    peaks,
    peakFit,
    autoBaselineProfile,
    autoBaselineLambda,
    smoothWindowSize,
    autoSmoothProfile,
  };
}

function findNearestPoint(
  points: ComputedTrace['points'],
  dataX: number,
): ComputedTrace['points'][number] | null {
  if (points.length === 0) return null;
  let best = points[0];
  let bestDist = Math.abs(points[0].x - dataX);
  for (let i = 1; i < points.length; i++) {
    const d = Math.abs(points[i].x - dataX);
    if (d < bestDist) {
      bestDist = d;
      best = points[i];
    }
  }
  return best;
}

function findLocalPeakPoint(
  points: ComputedTrace['points'],
  dataX: number,
  windowHalfWidthX: number,
): ComputedTrace['points'][number] | null {
  if (points.length === 0) return null;
  let nearestIdx = 0;
  let nearestDist = Math.abs(points[0].x - dataX);
  for (let i = 1; i < points.length; i++) {
    const d = Math.abs(points[i].x - dataX);
    if (d < nearestDist) {
      nearestDist = d;
      nearestIdx = i;
    }
  }

  // Gather candidate indices within ±windowHalfWidthX (at least ±3 samples around click)
  let startIdx = nearestIdx;
  while (startIdx > 0 && (Math.abs(points[startIdx - 1].x - dataX) <= windowHalfWidthX || nearestIdx - startIdx < 3)) {
    startIdx--;
  }
  let endIdx = nearestIdx;
  while (
    endIdx < points.length - 1 &&
    (Math.abs(points[endIdx + 1].x - dataX) <= windowHalfWidthX || endIdx - nearestIdx < 3)
  ) {
    endIdx++;
  }

  let bestIdx = nearestIdx;
  let bestY = points[nearestIdx].y;
  for (let i = startIdx; i <= endIdx; i++) {
    if (points[i].y > bestY) {
      bestY = points[i].y;
      bestIdx = i;
    }
  }
  return points[bestIdx];
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function formatCompactArea(area: number): string {
  const abs = Math.abs(area);
  if (abs >= 1e6 || (abs > 0 && abs < 1e-2)) {
    return area.toExponential(2);
  }
  return area.toLocaleString(undefined, { maximumFractionDigits: 1 });
}

export function SpectrumView({
  samples,
  activeSampleId,
  wdf,
  fileName,
  calInfoFiles = [],
  registryFiles = [],
  onOpenCalInfoClick,
  onDownloadCalInfo,
  calLinesFiles = [],
  onOpenCalLinesClick,
  onSelectCalLinesFile,
  targetUnit,
  onChangeTargetUnit,
  baselineEnabled,
  onToggleBaseline,
  baselineStrength,
  onChangeBaselineStrength,
  smoothEnabled,
  onToggleSmooth,
  smoothStrength,
  onChangeSmoothStrength,
  onToggleSampleVisible,
  onSetAllVisible,
  onChangeSampleColor,
  onCreateDerivedSample,
  unnormalizedOverlayKey = 0,
  isFullscreen = false,
  onToggleFullscreen,
}: SpectrumViewProps) {
  const [spectrumIndex, setSpectrumIndex] = useState(0);
  const [calInfoOverrideBySample, setCalInfoOverrideBySample] = useState<Record<string, string>>({});
  const [calParamSourceBySample, setCalParamSourceBySample] = useState<
    Record<string, CalibrationParameterSource>
  >({});
  const [calWeightedAxesBySample, setCalWeightedAxesBySample] = useState<
    Record<string, CalibrationWeightingAxes>
  >({});
  const [calRegistryOverrideBySample, setCalRegistryOverrideBySample] = useState<
    Record<string, string>
  >({});
  const [calLinesOverrideBySample, setCalLinesOverrideBySample] = useState<Record<string, string>>({});
  const [peakMatchOverrideBySample, setPeakMatchOverrideBySample] = useState<
    Record<string, PeakLineMatchOptions>
  >({});
  const [peakSearchRangeInput, setPeakSearchRangeInput] = useState('8');
  const [peakOffsetInput, setPeakOffsetInput] = useState('0.00');
  const [peakScaleFactorInput, setPeakScaleFactorInput] = useState('1.00000');
  const [recalculatedCalByKey, setRecalculatedCalByKey] = useState<Record<string, GratingCalInfo>>({});
  const scansFitCacheRef = useRef<
    Map<string, { file: LoadedCalInfoFile | null; error: string | null }>
  >(new Map());
  const [showCalLines, setShowCalLines] = useState(true);
  const [showPeaks, setShowPeaks] = useState(true);
  const [showFwhm, setShowFwhm] = useState(false);
  const [curveFitEnabled, setCurveFitEnabled] = useState(true);
  const [curveFitMethod, setCurveFitMethod] = useState<CurveFitMethod>('renishawWire');
  const [sortAscending, setSortAscending] = useState(true);
  const [showFittedBaseline, setShowFittedBaseline] = useState(false);
  const [normalizeOverlay, setNormalizeOverlay] = useState(false);
  const [autoOffset, setAutoOffset] = useState(false);

  useEffect(() => {
    if (!unnormalizedOverlayKey) return;
    setNormalizeOverlay(false);
    setAutoOffset(false);
  }, [unnormalizedOverlayKey]);
  const [arithmeticModalOpen, setArithmeticModalOpen] = useState(false);
  const [zoomRange, setZoomRange] = useState<[number, number] | null>(null);
  const [yZoomRange, setYZoomRange] = useState<[number, number] | null>(null);
  const [dragSelection, setDragSelection] = useState<{
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
    startClientX: number;
    startClientY: number;
    startedInsidePlot: boolean;
  } | null>(null);
  const [hoverDataX, setHoverDataX] = useState<number | null>(null);
  const [hoverSvgY, setHoverSvgY] = useState<number | null>(null);
  const [peakPickingMode, setPeakPickingMode] = useState(false);
  const [snapToLocalPeak, setSnapToLocalPeak] = useState(true);
  const [pickedPeaks, setPickedPeaks] = useState<PickedPeakEntry[]>([]);
  const [showAllGratingTools, setShowAllGratingTools] = useState(false);
  const [divideByLaserPower, setDivideByLaserPower] = useState(false);
  const [divideByScanTime, setDivideByScanTime] = useState(false);
  const [extendedSteelX1Input, setExtendedSteelX1Input] = useState('50');
  const [extendedSteelX2Input, setExtendedSteelX2Input] = useState('');
  const [integrationWindow, setIntegrationWindow] = useState<ActiveIntegrationWindow | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const plotAreaRef = useRef<HTMLDivElement | null>(null);
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({
    width: DEFAULT_CHART_WIDTH,
    height: DEFAULT_CHART_HEIGHT,
  });

  const visibleSamples = useMemo(() => {
    return samples.filter((s) => s.visible);
  }, [samples]);

  const isMultiOverlay = visibleSamples.length > 1;
  const allVisible = samples.length > 1 && visibleSamples.length === samples.length;

  useEffect(() => {
    const el = plotAreaRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const nextW = Math.max(360, Math.floor(rect.width));
      const nextH = isFullscreen
        ? Math.max(240, Math.floor(rect.height))
        : Math.round(Math.min(460, Math.max(340, nextW * 0.40)));
      setContainerSize((prev) =>
        prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH },
      );
    };

    updateSize();
    const raf = window.requestAnimationFrame(updateSize);
    if (typeof ResizeObserver === 'undefined') {
      return () => window.cancelAnimationFrame(raf);
    }
    const ro = new ResizeObserver(() => updateSize());
    ro.observe(el);
    return () => {
      window.cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [isFullscreen, visibleSamples.length]);

  useEffect(() => {
    setSpectrumIndex(0);
  }, [wdf]);

  // White-light optical image URL (if embedded in WHTL block)
  const whiteLightUrl = useMemo(() => {
    if (!wdf.whiteLightImage) return null;
    const copy = new Uint8Array(wdf.whiteLightImage.bytes.byteLength);
    copy.set(wdf.whiteLightImage.bytes);
    const blob = new Blob([copy], { type: wdf.whiteLightImage.mimeType });
    return URL.createObjectURL(blob);
  }, [wdf.whiteLightImage]);

  useEffect(() => {
    return () => {
      if (whiteLightUrl) URL.revokeObjectURL(whiteLightUrl);
    };
  }, [whiteLightUrl]);

  const isActivePixelAxis = useMemo(() => isPixelAxisWdf(wdf), [wdf]);
  const isActiveGratingCalData = useMemo(
    () => isGratingCalDataWdf(wdf, fileName),
    [wdf, fileName],
  );
  const activeSampleObj = useMemo(
    () => samples.find((s) => s.id === activeSampleId) ?? null,
    [samples, activeSampleId],
  );
  const isActiveCcdFwhmScan = useMemo(
    () =>
      classifyCcdFwhmSample({
        fileName,
        wdf,
        folderName: activeSampleObj?.folderName ?? null,
      }) !== null,
    [fileName, wdf, activeSampleObj],
  );

  const isActiveLightSealScan = useMemo(
    () => classifyLightSealScan(fileName, wdf.header.title) !== null,
    [fileName, wdf.header.title],
  );

  // Per-scan-type display defaults:
  // - GratingCalData: disable Curve Fit, Peak labels, and FWHM overlay, clear Scan Integration window.
  // - CCD / 1st lens Left/Centre/Right: enable Curve Fit & FWHM half-peak width overlay, hide Peak labels.
  // - LightSeal Lights On/Off: disable Curve Fit, Peak labels, and FWHM so flat baseline comparison stays legible.
  // Restores previous standard-spectrum preferences when returning to normal Raman scans.
  const preSpecialScanPrefsRef = useRef<{
    curveFitEnabled: boolean;
    showPeaks: boolean;
    showFwhm: boolean;
  } | null>(null);
  const prevScanModeRef = useRef<'normal' | 'gratingCal' | 'ccdFwhm' | 'lightSeal'>('normal');

  useEffect(() => {
    const nextMode: 'normal' | 'gratingCal' | 'ccdFwhm' | 'lightSeal' = isActiveGratingCalData
      ? 'gratingCal'
      : isActiveCcdFwhmScan
        ? 'ccdFwhm'
        : isActiveLightSealScan
          ? 'lightSeal'
          : 'normal';
    const prevMode = prevScanModeRef.current;

    if (nextMode === prevMode) return;
    if (prevMode === 'normal') {
      preSpecialScanPrefsRef.current = { curveFitEnabled, showPeaks, showFwhm };
    }
    prevScanModeRef.current = nextMode;

    if (nextMode === 'gratingCal') {
      setCurveFitEnabled(false);
      setShowPeaks(false);
      setShowFwhm(false);
      setIntegrationWindow(null);
    } else if (nextMode === 'ccdFwhm') {
      setCurveFitEnabled(true);
      setShowPeaks(false);
      setShowFwhm(true);
    } else if (nextMode === 'lightSeal') {
      setCurveFitEnabled(false);
      setShowPeaks(false);
      setShowFwhm(false);
    } else if (preSpecialScanPrefsRef.current) {
      setCurveFitEnabled(preSpecialScanPrefsRef.current.curveFitEnabled);
      setShowPeaks(preSpecialScanPrefsRef.current.showPeaks);
      setShowFwhm(preSpecialScanPrefsRef.current.showFwhm);
      preSpecialScanPrefsRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActiveGratingCalData, isActiveCcdFwhmScan, isActiveLightSealScan, activeSampleId]);

  const uploadedCalInfoFiles = useMemo(
    () => calInfoFiles.filter((c) => !c.isBuilt),
    [calInfoFiles],
  );

  // Source 1: Uploaded *_CalInfo.txt file
  const uploadedCalInfoFile = useMemo<LoadedCalInfoFile | null>(() => {
    if (uploadedCalInfoFiles.length === 0) return null;
    const overrideId = calInfoOverrideBySample[activeSampleId];
    if (overrideId) {
      const found = uploadedCalInfoFiles.find((c) => c.id === overrideId);
      if (found) return found;
    }
    const matchedId = matchCalInfoToWdf(
      wdf,
      fileName,
      activeSampleObj?.folderName ?? null,
      uploadedCalInfoFiles,
    );
    return uploadedCalInfoFiles.find((c) => c.id === matchedId) ?? uploadedCalInfoFiles[0] ?? null;
  }, [uploadedCalInfoFiles, calInfoOverrideBySample, activeSampleId, wdf, fileName, activeSampleObj]);

  // Source 3: Embedded WARA + XCAL parameters inside the WDF file
  const embeddedWdfCalInfo = useMemo<LoadedCalInfoFile | null>(() => {
    if (!isActivePixelAxis || !hasEmbeddedWdfGratingCal(wdf)) return null;
    const built = buildCalInfoFromWdfEmbedded(wdf, { wdfFileName: fileName });
    if (!built) return null;
    return {
      id: `wdf-cal:${activeSampleId}`,
      fileName: built.fileName,
      folderName: activeSampleObj?.folderName ?? null,
      sourceLabel: `${fileName} (embedded WDF)`,
      calInfo: built.calInfo,
      isBuilt: true,
      buildMethod: 'wdfEmbedded',
      sourceWdfId: activeSampleId,
    };
  }, [isActivePixelAxis, wdf, fileName, activeSampleId, activeSampleObj]);

  // Resolve active .lns file without circular dependency on activeCalInfoFile
  const activeCalLinesFile = useMemo<LoadedCalibrationLinesFile | null>(() => {
    if (calLinesFiles.length === 0) return null;
    const overrideId = calLinesOverrideBySample[activeSampleId];
    if (overrideId) {
      const found = calLinesFiles.find((l) => l.id === overrideId);
      if (found) return found;
    }
    const hintCalInfo = uploadedCalInfoFile?.calInfo ?? embeddedWdfCalInfo?.calInfo ?? null;
    const matchedId = matchLinesFileToWdf(
      wdf,
      fileName,
      activeSampleObj?.folderName ?? null,
      hintCalInfo,
      calLinesFiles,
    );
    return calLinesFiles.find((l) => l.id === matchedId) ?? calLinesFiles[0] ?? null;
  }, [
    calLinesFiles,
    calLinesOverrideBySample,
    activeSampleId,
    wdf,
    fileName,
    activeSampleObj,
    uploadedCalInfoFile,
    embeddedWdfCalInfo,
  ]);

  // Source 2: Loaded system .reg / .rrg files containing calibratable grating parameters (defaults to latest, user-selectable via dropdown)
  const { registries: calibratableRegistries, latestRegistry: latestRegistryCandidate } = useMemo(
    () =>
      isActivePixelAxis
        ? listCalibrationRegistries(registryFiles, { wdf, wdfFileName: fileName })
        : { registries: [] as LoadedRegistryFile[], latestRegistry: null },
    [isActivePixelAxis, registryFiles, wdf, fileName],
  );

  const selectedRegistryCandidate = useMemo(() => {
    if (!isActivePixelAxis) return null;
    const overrideId = calRegistryOverrideBySample[activeSampleId];
    if (overrideId) {
      const found = calibratableRegistries.find((r) => r.id === overrideId);
      if (found) return found;
    }
    return latestRegistryCandidate ?? calibratableRegistries[0] ?? null;
  }, [
    isActivePixelAxis,
    calRegistryOverrideBySample,
    activeSampleId,
    calibratableRegistries,
    latestRegistryCandidate,
  ]);

  const calRegistryOptions = useMemo<CalibrationRegistryOption[]>(
    () =>
      calibratableRegistries.map((r) => ({
        id: r.id,
        fileName: r.fileName,
        isLatest: latestRegistryCandidate?.id === r.id,
      })),
    [calibratableRegistries, latestRegistryCandidate],
  );

  const registryCalInfo = useMemo<LoadedCalInfoFile | null>(() => {
    if (!isActivePixelAxis || !selectedRegistryCandidate) return null;
    const built = buildCalInfoFromRegistry(selectedRegistryCandidate, wdf, {
      wdfFileName: fileName,
      linesFile: activeCalLinesFile?.linesFile ?? null,
    });
    if (!built) return null;
    return {
      id: `reg-cal:${activeSampleId}:${selectedRegistryCandidate.id}`,
      fileName: built.fileName,
      folderName: selectedRegistryCandidate.folderName,
      sourceLabel: selectedRegistryCandidate.fileName,
      calInfo: built.calInfo,
      isBuilt: true,
      buildMethod: 'registry',
      sourceWdfId: activeSampleId,
    };
  }, [
    isActivePixelAxis,
    selectedRegistryCandidate,
    wdf,
    fileName,
    activeCalLinesFile,
    activeSampleId,
  ]);

  // Auto-select best available parameter source when the user hasn't picked one for this sample
  const autoCalParamSource = useMemo<CalibrationParameterSource | null>(() => {
    if (!isActivePixelAxis) return null;
    if (
      uploadedCalInfoFile &&
      (!embeddedWdfCalInfo ||
        uploadedCalInfoFile.calInfo.grooveDensity === embeddedWdfCalInfo.calInfo.grooveDensity)
    ) {
      return 'calInfo';
    }
    if (embeddedWdfCalInfo) return 'wdf';
    if (activeCalLinesFile) return 'scansUnweighted';
    if (registryCalInfo) return 'registry';
    if (uploadedCalInfoFile) return 'calInfo';
    return null;
  }, [
    isActivePixelAxis,
    uploadedCalInfoFile,
    embeddedWdfCalInfo,
    activeCalLinesFile,
    registryCalInfo,
  ]);

  const isCalParamSourceAvailable = (src: CalibrationParameterSource): boolean => {
    switch (src) {
      case 'calInfo':
        return Boolean(uploadedCalInfoFile);
      case 'registry':
        return Boolean(registryCalInfo);
      case 'wdf':
        return Boolean(embeddedWdfCalInfo);
      case 'scansUnweighted':
      case 'scansWeighted':
        return Boolean(activeCalLinesFile);
    }
  };

  const userChosenCalSource = calParamSourceBySample[activeSampleId] ?? null;
  const effectiveCalParamSource: CalibrationParameterSource | null =
    userChosenCalSource && isCalParamSourceAvailable(userChosenCalSource)
      ? userChosenCalSource
      : autoCalParamSource;

  const activeWeightedAxes: CalibrationWeightingAxes =
    calWeightedAxesBySample[activeSampleId] ?? DEFAULT_CALIBRATION_WEIGHTING_AXES;

  const activePeakMatchOverride = peakMatchOverrideBySample[activeSampleId];
  const peakMatchKeyPart = activePeakMatchOverride
    ? `${activePeakMatchOverride.searchRangePx ?? 'auto'}:${activePeakMatchOverride.offsetCm1 ?? 'auto'}:${activePeakMatchOverride.scaleFactor ?? 'auto'}`
    : 'auto';

  // Sources 4 & 5: Calculated from WDF scans + .lns (Unweighted or X/Y Weighted), computed lazily & cached
  const activeScansFitResult = useMemo<{ file: LoadedCalInfoFile | null; error: string | null }>(() => {
    if (
      !isActivePixelAxis ||
      !activeCalLinesFile ||
      (effectiveCalParamSource !== 'scansUnweighted' && effectiveCalParamSource !== 'scansWeighted')
    ) {
      return { file: null, error: null };
    }
    const weighting = effectiveCalParamSource === 'scansWeighted' ? 'weighted' : 'unweighted';
    const axesKeyPart =
      weighting === 'weighted'
        ? `${activeWeightedAxes.weightY ? 'Y' : ''}${activeWeightedAxes.weightX ? 'X' : ''}` || 'none'
        : 'u';
    const disabledKeyPart = activeCalLinesFile.disabledLineKeys
      ? activeCalLinesFile.disabledLineKeys.slice().sort().join(',')
      : '';
    const cacheKey = `${activeSampleId}:${activeCalLinesFile.id}:${weighting}:${axesKeyPart}:${peakMatchKeyPart}:${disabledKeyPart}`;
    const cached = scansFitCacheRef.current.get(cacheKey);
    if (cached) return cached;

    try {
      const built = buildCalInfoFromWdfScansAndLines(wdf, activeCalLinesFile.linesFile, {
        wdfFileName: fileName,
        weighting,
        weightingAxes: weighting === 'weighted' ? activeWeightedAxes : undefined,
        peakMatch: activePeakMatchOverride,
      });
      const entry = {
        file: {
          id: `scans-cal:${cacheKey}`,
          fileName: built.fileName,
          folderName: activeSampleObj?.folderName ?? null,
          sourceLabel:
            weighting === 'weighted'
              ? `${fileName} + ${activeCalLinesFile.fileName} (weighted ${formatCalibrationWeightingAxesLabel(activeWeightedAxes)})`
              : `${fileName} + ${activeCalLinesFile.fileName} (unweighted)`,
          calInfo: built.calInfo,
          isBuilt: true,
          buildMethod: built.method,
          sourceWdfId: activeSampleId,
        } satisfies LoadedCalInfoFile,
        error: null,
      };
      scansFitCacheRef.current.set(cacheKey, entry);
      return entry;
    } catch (err) {
      const entry = {
        file: null,
        error: err instanceof Error ? err.message : 'Unable to fit calibration from scans + .lns.',
      };
      scansFitCacheRef.current.set(cacheKey, entry);
      return entry;
    }
  }, [
    isActivePixelAxis,
    activeCalLinesFile,
    effectiveCalParamSource,
    activeSampleId,
    wdf,
    fileName,
    activeSampleObj,
    activeWeightedAxes,
    activePeakMatchOverride,
    peakMatchKeyPart,
  ]);

  const baseActiveCalInfoFile = useMemo<LoadedCalInfoFile | null>(() => {
    if (!isActivePixelAxis) return null;
    switch (effectiveCalParamSource) {
      case 'calInfo':
        return uploadedCalInfoFile;
      case 'registry':
        return registryCalInfo;
      case 'wdf':
        return embeddedWdfCalInfo;
      case 'scansUnweighted':
      case 'scansWeighted':
        return activeScansFitResult.file;
      default:
        return null;
    }
  }, [
    isActivePixelAxis,
    effectiveCalParamSource,
    uploadedCalInfoFile,
    registryCalInfo,
    embeddedWdfCalInfo,
    activeScansFitResult,
  ]);

  const activeCalInfoFile = useMemo<LoadedCalInfoFile | null>(() => {
    if (!baseActiveCalInfoFile) return null;
    const recalc = recalculatedCalByKey[baseActiveCalInfoFile.id];
    return recalc ? { ...baseActiveCalInfoFile, calInfo: recalc } : baseActiveCalInfoFile;
  }, [baseActiveCalInfoFile, recalculatedCalByKey]);

  // Compute Search Range, Offset, and Scale Factor used to match .lns lines to peaks in the calibration WDF
  const activePeakLineMatch = useMemo<PeakLineMatchSummary | null>(() => {
    if (isMultiOverlay || !isActivePixelAxis || !activeCalLinesFile) return null;
    if (activeCalLinesFile.linesFile.lines.length === 0) return null;
    if (
      (effectiveCalParamSource === 'scansUnweighted' || effectiveCalParamSource === 'scansWeighted') &&
      activeScansFitResult.file?.calInfo.peakLineMatch
    ) {
      return activeScansFitResult.file.calInfo.peakLineMatch;
    }
    if (!activeCalInfoFile) return null;
    const analysis = analyzeWdfPeakLineMatch(
      wdf,
      activeCalLinesFile.linesFile,
      activeCalInfoFile.calInfo,
      activePeakMatchOverride,
    );
    return analysis?.summary ?? null;
  }, [
    isMultiOverlay,
    isActivePixelAxis,
    activeCalLinesFile,
    effectiveCalParamSource,
    activeScansFitResult.file,
    activeCalInfoFile,
    wdf,
    activePeakMatchOverride,
  ]);

  const hasManualPeakMatchOverride = Boolean(
    activePeakMatchOverride &&
      (activePeakMatchOverride.searchRangePx !== undefined ||
        activePeakMatchOverride.offsetCm1 !== undefined ||
        activePeakMatchOverride.scaleFactor !== undefined),
  );

  // Sync Search range, Offset, and Scale factor text boxes with the active match values
  useEffect(() => {
    if (!activePeakLineMatch) {
      setPeakSearchRangeInput(
        activePeakMatchOverride?.searchRangePx !== undefined
          ? String(Number(activePeakMatchOverride.searchRangePx.toFixed(2)))
          : '8',
      );
      setPeakOffsetInput(
        activePeakMatchOverride?.offsetCm1 !== undefined && activePeakMatchOverride.offsetCm1 !== null
          ? activePeakMatchOverride.offsetCm1.toFixed(2)
          : '0.00',
      );
      setPeakScaleFactorInput(
        activePeakMatchOverride?.scaleFactor !== undefined && activePeakMatchOverride.scaleFactor !== null
          ? activePeakMatchOverride.scaleFactor.toFixed(5)
          : '1.00000',
      );
      return;
    }
    setPeakSearchRangeInput(String(Number(activePeakLineMatch.searchRangePx.toFixed(2))));
    const roundedOffset = Math.abs(activePeakLineMatch.offsetCm1) < 0.005 ? 0 : activePeakLineMatch.offsetCm1;
    setPeakOffsetInput(roundedOffset.toFixed(2));
    setPeakScaleFactorInput(activePeakLineMatch.scaleFactor.toFixed(5));
  }, [activePeakLineMatch, activePeakMatchOverride, activeSampleId]);

  const applyPeakMatchField = (
    field: 'searchRangePx' | 'offsetCm1' | 'scaleFactor',
    rawValue: string,
  ) => {
    const trimmed = rawValue.trim();
    if (trimmed === '') {
      // Clearing a field reverts that field to automatic detection
      setPeakMatchOverrideBySample((prev) => {
        const cur = { ...(prev[activeSampleId] ?? {}) };
        delete cur[field];
        if (
          cur.searchRangePx === undefined &&
          cur.offsetCm1 === undefined &&
          cur.scaleFactor === undefined
        ) {
          const next = { ...prev };
          delete next[activeSampleId];
          return next;
        }
        return { ...prev, [activeSampleId]: cur };
      });
      return;
    }

    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      // Revert invalid entry back to active value
      if (activePeakLineMatch) {
        setPeakSearchRangeInput(String(Number(activePeakLineMatch.searchRangePx.toFixed(2))));
        const roundedOffset = Math.abs(activePeakLineMatch.offsetCm1) < 0.005 ? 0 : activePeakLineMatch.offsetCm1;
        setPeakOffsetInput(roundedOffset.toFixed(2));
        setPeakScaleFactorInput(activePeakLineMatch.scaleFactor.toFixed(5));
      }
      return;
    }

    if (field === 'searchRangePx' && (parsed <= 0 || parsed > 200)) {
      if (activePeakLineMatch) {
        setPeakSearchRangeInput(String(Number(activePeakLineMatch.searchRangePx.toFixed(2))));
      }
      return;
    }
    if (field === 'scaleFactor' && (parsed < 0.5 || parsed > 1.5)) {
      if (activePeakLineMatch) {
        setPeakScaleFactorInput(activePeakLineMatch.scaleFactor.toFixed(5));
      }
      return;
    }

    setPeakMatchOverrideBySample((prev) => ({
      ...prev,
      [activeSampleId]: {
        ...(prev[activeSampleId] ?? {}),
        [field]: parsed,
      },
    }));
  };

  const resetPeakMatchOverrides = () => {
    setPeakMatchOverrideBySample((prev) => {
      if (!prev[activeSampleId]) return prev;
      const next = { ...prev };
      delete next[activeSampleId];
      return next;
    });
  };

  const activeGratingPosition = useMemo(() => {
    if (!isActivePixelAxis || !activeCalInfoFile) return null;
    return resolveSpectrumGratingPosition(wdf, spectrumIndex, activeCalInfoFile.calInfo);
  }, [isActivePixelAxis, activeCalInfoFile, wdf, spectrumIndex]);

  const canConvertPixelAxis = Boolean(
    isActivePixelAxis &&
      activeCalInfoFile &&
      activeGratingPosition?.isCalibratable &&
      activeGratingPosition.motorStep !== null,
  );

  const activePixelNativeLabel = useMemo(() => {
    const wxdaLabel =
      typeof wdf.propertySets['WXDA']?.['XListLabel'] === 'string'
        ? (wdf.propertySets['WXDA']['XListLabel'] as string)
        : null;
    return wxdaLabel || wdf.xAxis?.unitsName || 'Arbitrary';
  }, [wdf]);

  // Reset zoom when stepping across spectra with changing grating centre wavenumbers or changing CalInfo
  useEffect(() => {
    if (isActivePixelAxis) {
      setZoomRange(null);
      setYZoomRange(null);
      setHoverDataX(null);
    }
  }, [isActivePixelAxis, spectrumIndex, activeCalInfoFile?.id]);

  // Automatically default X-axis to Abs. cm^-1 when opening/calibrating a GratingCalData WDF,
  // and restore native unit when switching back to a standard Raman spectrum.
  const autoSwitchedAbsKeyRef = useRef<string | null>(null);
  const didAutoSwitchToAbsRef = useRef<boolean>(false);

  useEffect(() => {
    if (!isMultiOverlay && isActiveGratingCalData) {
      if (canConvertPixelAxis && activeCalInfoFile) {
        const key = `${activeSampleId}:${activeCalInfoFile.id}`;
        if (autoSwitchedAbsKeyRef.current !== key) {
          autoSwitchedAbsKeyRef.current = key;
          if (targetUnit === 'native') {
            didAutoSwitchToAbsRef.current = true;
            onChangeTargetUnit('wavenumber');
          }
        }
      }
    } else {
      autoSwitchedAbsKeyRef.current = null;
      if (didAutoSwitchToAbsRef.current && targetUnit === 'wavenumber') {
        didAutoSwitchToAbsRef.current = false;
        onChangeTargetUnit('native');
      }
    }
  }, [
    isMultiOverlay,
    isActiveGratingCalData,
    canConvertPixelAxis,
    activeSampleId,
    activeCalInfoFile,
    targetUnit,
    onChangeTargetUnit,
  ]);

  const resolvedCalLaser = useMemo(
    () =>
      resolveCalibrationLaserWavenumber({
        wdf,
        wdfFileName: fileName,
        calInfo: activeCalInfoFile?.calInfo ?? null,
        calInfoFileName: activeCalInfoFile?.fileName ?? null,
      }),
    [wdf, fileName, activeCalInfoFile],
  );

  const effectiveLaserWavenumber =
    wdf.header.laserWavenumber > 0
      ? wdf.header.laserWavenumber
      : (resolvedCalLaser?.wavenumberCm1 ?? 0);

  const effectiveUnit: SpectralTargetUnit = useMemo(() => {
    if (!isMultiOverlay && isActivePixelAxis) {
      if (!canConvertPixelAxis) return 'native';
      if (targetUnit === 'ramanShift' && !(effectiveLaserWavenumber > 0)) return 'wavenumber';
      return targetUnit;
    }
    if (!isMultiOverlay || targetUnit !== 'native') return targetUnit;
    const distinctUnits = new Set(visibleSamples.map((s) => s.wdf.xAxis?.units));
    return distinctUnits.size > 1 ? 'ramanShift' : 'native';
  }, [
    isMultiOverlay,
    isActivePixelAxis,
    canConvertPixelAxis,
    targetUnit,
    effectiveLaserWavenumber,
    visibleSamples,
  ]);

  const isActiveExtendedSteel = useMemo(
    () => isExtendedSteelScan(fileName, wdf.header.title),
    [fileName, wdf.header.title],
  );

  // Reset Extended Steel Y-axis scaling toggles when switching away from extended steel scans
  useEffect(() => {
    if (!isActiveExtendedSteel) {
      setDivideByLaserPower(false);
      setDivideByScanTime(false);
    }
  }, [isActiveExtendedSteel]);

  const extendedSteelScaling = useMemo(
    () =>
      computeExtendedSteelScaling(wdf.summary, {
        divideByLaserPower: !isMultiOverlay && isActiveExtendedSteel && divideByLaserPower,
        divideByScanTime: !isMultiOverlay && isActiveExtendedSteel && divideByScanTime,
      }),
    [wdf.summary, isMultiOverlay, isActiveExtendedSteel, divideByLaserPower, divideByScanTime],
  );

  const defaultZoomRange = useMemo<[number, number] | null>(() => {
    if (isMultiOverlay || !wdf.xAxis) return null;
    if (!isActiveExtendedSteel) return null;
    const isActiveRamanShiftAxis =
      effectiveUnit === 'ramanShift' ||
      (effectiveUnit === 'native' && wdf.xAxis.units === WdfDataUnits.RamanShift);
    if (!isActiveRamanShiftAxis) return null;
    const converted = convertXAxis(wdf.xAxis, effectiveLaserWavenumber, 'ramanShift');
    if (converted.values.length === 0) return null;
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < converted.values.length; i++) {
      const v = converted.values[i];
      if (!Number.isFinite(v)) continue;
      if (v < minX) minX = v;
      if (v > maxX) maxX = v;
    }
    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return null;
    if (minX < 50 && maxX > 50) {
      return [50, maxX];
    }
    return null;
  }, [isMultiOverlay, wdf, isActiveExtendedSteel, effectiveUnit, effectiveLaserWavenumber]);

  useEffect(() => {
    setZoomRange(defaultZoomRange);
    setYZoomRange(null);
    setHoverDataX(null);
  }, [wdf, defaultZoomRange, targetUnit, sortAscending, visibleSamples.length, baselineEnabled]);

  useEffect(() => {
    setYZoomRange(null);
  }, [normalizeOverlay, autoOffset, divideByLaserPower, divideByScanTime]);

  const powerSummary = useMemo(
    () => formatPowerSummary(wdf.summary),
    [wdf.summary],
  );
  const exposureLabel = useMemo(
    () => formatExposureTime(wdf.summary.exposureTimeMs, wdf.summary.accumulations),
    [wdf.summary.exposureTimeMs, wdf.summary.accumulations],
  );

  const sharedNativeUnit = useMemo(() => {
    if (visibleSamples.length === 0) return null;
    const distinctUnits = new Set(visibleSamples.map((s) => s.wdf.xAxis?.units));
    if (distinctUnits.size !== 1) return null;
    const [onlyUnit] = Array.from(distinctUnits);
    return wdfUnitToTargetUnit(onlyUnit);
  }, [visibleSamples]);

  const traces = useMemo<ComputedTrace[]>(() => {
    const list: ComputedTrace[] = [];
    for (const sample of visibleSamples) {
      const sampleSpecIdx = sample.id === activeSampleId ? spectrumIndex : 0;
      let gratingCalForSample: {
        calInfo: GratingCalInfo;
        motorStep: number;
        laserWavenumberCm1: number;
      } | null = null;
      if (
        isPixelAxisWdf(sample.wdf) &&
        (sample.id === activeSampleId ? Boolean(activeCalInfoFile) : calInfoFiles.length > 0)
      ) {
        const sampleCalFile =
          sample.id === activeSampleId
            ? activeCalInfoFile
            : (() => {
                const overrideId = calInfoOverrideBySample[sample.id];
                if (overrideId) {
                  const found = calInfoFiles.find((c) => c.id === overrideId);
                  if (found) return found;
                }
                const mid = matchCalInfoToWdf(
                  sample.wdf,
                  sample.fileName,
                  sample.folderName,
                  calInfoFiles,
                );
                return calInfoFiles.find((c) => c.id === mid) ?? null;
              })();
        if (sampleCalFile) {
          const pos = resolveSpectrumGratingPosition(sample.wdf, sampleSpecIdx, sampleCalFile.calInfo);
          if (pos.isCalibratable && pos.motorStep !== null) {
            const sampleLaser = resolveCalibrationLaserWavenumber({
              wdf: sample.wdf,
              wdfFileName: sample.fileName,
              calInfo: sampleCalFile.calInfo,
              calInfoFileName: sampleCalFile.fileName,
            });
            gratingCalForSample = {
              calInfo: sampleCalFile.calInfo,
              motorStep: pos.motorStep,
              laserWavenumberCm1: sampleLaser?.wavenumberCm1 ?? 0,
            };
          }
        }
      }

      const sampleDivisor =
        !isMultiOverlay && isActiveExtendedSteel && sample.id === activeSampleId
          ? extendedSteelScaling.divisor
          : 1;

      const trace = buildTrace(
        sample.id,
        sample.fileName,
        sample.wdf,
        sample.color,
        sampleSpecIdx,
        effectiveUnit,
        sortAscending,
        smoothEnabled,
        smoothStrength,
        baselineEnabled,
        baselineStrength,
        normalizeOverlay,
        curveFitEnabled,
        curveFitMethod,
        gratingCalForSample,
        sample.folderName,
        sampleDivisor,
      );
      if (trace) list.push(trace);
    }
    return list;
  }, [
    visibleSamples,
    activeSampleId,
    spectrumIndex,
    calInfoFiles,
    activeCalInfoFile,
    calInfoOverrideBySample,
    effectiveUnit,
    sortAscending,
    smoothEnabled,
    smoothStrength,
    baselineEnabled,
    baselineStrength,
    normalizeOverlay,
    curveFitEnabled,
    curveFitMethod,
    isMultiOverlay,
    isActiveExtendedSteel,
    extendedSteelScaling.divisor,
  ]);

  const primaryTrace = traces.find((t) => t.id === activeSampleId) ?? traces[0] ?? null;

  // Keep Extended Steel X1 / X2 toolbar inputs synchronized with active zoomRange (or full range)
  useEffect(() => {
    if (isMultiOverlay || !isActiveExtendedSteel || !primaryTrace) return;
    if (zoomRange) {
      const lo = Math.min(zoomRange[0], zoomRange[1]);
      const hi = Math.max(zoomRange[0], zoomRange[1]);
      setExtendedSteelX1Input(formatRangeInputNumber(lo));
      setExtendedSteelX2Input(formatRangeInputNumber(hi));
    } else {
      setExtendedSteelX1Input(formatRangeInputNumber(primaryTrace.minX));
      setExtendedSteelX2Input(formatRangeInputNumber(primaryTrace.maxX));
    }
  }, [isMultiOverlay, isActiveExtendedSteel, primaryTrace?.id, primaryTrace?.minX, primaryTrace?.maxX, zoomRange]);

  const applyExtendedSteelRangeInputs = (rawX1: string, rawX2: string, revertIfInvalid: boolean) => {
    const x1 = Number(rawX1.trim());
    const x2 = Number(rawX2.trim());
    if (
      rawX1.trim() !== '' &&
      rawX2.trim() !== '' &&
      Number.isFinite(x1) &&
      Number.isFinite(x2) &&
      x2 > x1 + 1e-6
    ) {
      setZoomRange([x1, x2]);
      return;
    }
    if (revertIfInvalid && primaryTrace) {
      if (zoomRange) {
        setExtendedSteelX1Input(formatRangeInputNumber(Math.min(zoomRange[0], zoomRange[1])));
        setExtendedSteelX2Input(formatRangeInputNumber(Math.max(zoomRange[0], zoomRange[1])));
      } else {
        setExtendedSteelX1Input(formatRangeInputNumber(primaryTrace.minX));
        setExtendedSteelX2Input(formatRangeInputNumber(primaryTrace.maxX));
      }
    }
  };
  const isAutoOffsetActive = isMultiOverlay && autoOffset;

  // Resolve the active Gaussian curve fit for each trace (uses primary global peak fit, or fits
  // the highest visible peak when the user zooms into a region that excludes the global peak).
  const activeTraceFits = useMemo(() => {
    const map = new Map<string, ComputedCurveFit>();
    if (!curveFitEnabled) return map;
    const zMin = zoomRange ? Math.min(zoomRange[0], zoomRange[1]) : null;
    const zMax = zoomRange ? Math.max(zoomRange[0], zoomRange[1]) : null;

    for (const tr of traces) {
      if (!tr.peakFit) continue;
      // In Renishaw WiRE mode, zooming into a region behaves like WiRE's Fit Limited Region
      const shouldRefitZoomedWire =
        curveFitMethod === 'renishawWire' && zMin !== null && zMax !== null;
      if (
        !shouldRefitZoomedWire &&
        (zMin === null ||
          zMax === null ||
          (tr.peakFit.xPeakCalibrated >= zMin && tr.peakFit.xPeakCalibrated <= zMax))
      ) {
        map.set(tr.id, tr.peakFit);
        continue;
      }
      // Fit the target peak within the zoomed window (preferring 515–525 on 5-pos scans when visible)
      let bestIdx = -1;
      if (
        tr.isFivePosScan &&
        zMin !== null &&
        zMax !== null &&
        zMin <= FIVE_POS_PEAK_X_MAX &&
        zMax >= FIVE_POS_PEAK_X_MIN
      ) {
        const winMin = Math.max(zMin, FIVE_POS_PEAK_X_MIN);
        const winMax = Math.min(zMax, FIVE_POS_PEAK_X_MAX);
        bestIdx = findPeakIndexInRange(tr.xs, tr.workingY, tr.peaks, winMin, winMax);
      }
      if (bestIdx < 0) {
        let bestVal = -Infinity;
        for (let i = 0; i < tr.xs.length; i++) {
          const x = tr.xs[i];
          if (x >= zMin! && x <= zMax! && tr.workingY[i] > bestVal) {
            bestVal = tr.workingY[i];
            bestIdx = i;
          }
        }
      }
      if (bestIdx >= 0) {
        const localFit = buildComputedCurveFit(
          tr.workingY,
          tr.xs,
          bestIdx,
          tr.isNormalized,
          tr.scaleMin,
          tr.scaleSpan,
          curveFitMethod,
          undefined,
          shouldRefitZoomedWire ? [zMin!, zMax!] : null,
        );
        if (localFit) map.set(tr.id, localFit);
      } else {
        map.set(tr.id, tr.peakFit);
      }
    }
    return map;
  }, [traces, curveFitEnabled, curveFitMethod, zoomRange]);

  const primaryCurveFit = primaryTrace ? (activeTraceFits.get(primaryTrace.id) ?? null) : null;

  const handleToggleAutoOffset = () => {
    if (!isMultiOverlay && samples.length >= 2) {
      onSetAllVisible(true);
      setAutoOffset(true);
    } else {
      setAutoOffset((prev) => !prev);
    }
  };

  // Compute adaptive non-overlapping Y-axis offsets so stacked traces match Explorer order (top to bottom)
  const { traceYOffsets, traceBaselineGuides, viewDomain } = useMemo(() => {
    const offsets = new Map<string, number>();
    const baselineGuides = new Map<string, number>();

    if (traces.length === 0) {
      return {
        traceYOffsets: offsets,
        traceBaselineGuides: baselineGuides,
        viewDomain: { xMin: 0, xMax: 1, yMin: 0, yMax: 1 },
      };
    }

    let globalMinX = Infinity;
    let globalMaxX = -Infinity;
    for (const tr of traces) {
      if (tr.minX < globalMinX) globalMinX = tr.minX;
      if (tr.maxX > globalMaxX) globalMaxX = tr.maxX;
    }
    const xMin = zoomRange ? Math.min(zoomRange[0], zoomRange[1]) : globalMinX;
    const xMax = zoomRange ? Math.max(zoomRange[0], zoomRange[1]) : globalMaxX;

    if (isAutoOffsetActive) {
      const localRanges = traces.map((tr) => {
        let minV = Infinity;
        let maxV = -Infinity;
        for (let i = 0; i < tr.points.length; i++) {
          const p = tr.points[i];
          if (p.x >= xMin && p.x <= xMax) {
            if (p.y < minV) minV = p.y;
            if (p.y > maxV) maxV = p.y;
          }
        }
        if (!Number.isFinite(minV) || !Number.isFinite(maxV)) {
          minV = tr.minY;
          maxV = tr.maxY;
        }
        return { id: tr.id, minV, maxV, span: Math.max(0, maxV - minV) };
      });

      const positiveSpans = localRanges.map((r) => r.span).filter((s) => s > 0);
      const maxSpan = positiveSpans.length > 0 ? Math.max(...positiveSpans) : 1;
      const medSpan = positiveSpans.length > 0 ? computeMedian(positiveSpans) : 1;
      const laneGap = Math.max(medSpan * 0.16, maxSpan * 0.06, 1);

      let runningTopY = 0;
      for (let i = localRanges.length - 1; i >= 0; i--) {
        const r = localRanges[i];
        if (i === localRanges.length - 1) {
          offsets.set(r.id, 0);
          baselineGuides.set(r.id, r.minV);
          runningTopY = r.maxV;
        } else {
          const targetBase = runningTopY + laneGap;
          const offset = targetBase - r.minV;
          offsets.set(r.id, offset);
          baselineGuides.set(r.id, targetBase);
          runningTopY = r.maxV + offset;
        }
      }
    }

    let yMin = Infinity;
    let yMax = -Infinity;
    let found = false;
    for (const tr of traces) {
      const yOffset = isAutoOffsetActive ? (offsets.get(tr.id) ?? 0) : 0;
      for (let i = 0; i < tr.points.length; i++) {
        const p = tr.points[i];
        if (p.x >= xMin && p.x <= xMax) {
          found = true;
          const shiftedY = p.y + yOffset;
          if (shiftedY < yMin) yMin = shiftedY;
          if (shiftedY > yMax) yMax = shiftedY;
          if (!isMultiOverlay && (baselineEnabled || smoothEnabled) && showFittedBaseline) {
            if (p.rawY < yMin) yMin = p.rawY;
            if (p.rawY > yMax) yMax = p.rawY;
            if (baselineEnabled) {
              if (p.baselineY < yMin) yMin = p.baselineY;
              if (p.baselineY > yMax) yMax = p.baselineY;
            }
          }
        }
      }
      if (curveFitEnabled) {
        const fit = activeTraceFits.get(tr.id);
        if (fit && fit.xPeakCalibrated >= xMin && fit.xPeakCalibrated <= xMax) {
          const crestY = fit.yPeakDisplay + yOffset;
          if (Number.isFinite(crestY)) {
            if (crestY > yMax) yMax = crestY;
            if (crestY < yMin) yMin = crestY;
          }
        }
      }
    }
    if (!found) {
      yMin = traces[0].minY;
      yMax = traces[0].maxY;
    }
    const hasCalLinesBand = Boolean(!isMultiOverlay && isActivePixelAxis && showCalLines && activeCalLinesFile);
    const ySpan = yMax - yMin;
    const yPad = ySpan * 0.08 || 1;
    const yTopPad = hasCalLinesBand ? Math.max(ySpan * 0.22, yPad) : yPad;
    const resolvedYMin = yZoomRange ? Math.min(yZoomRange[0], yZoomRange[1]) : yMin - yPad * 0.35;
    const resolvedYMax = yZoomRange
      ? Math.max(yZoomRange[0], yZoomRange[1]) === Math.min(yZoomRange[0], yZoomRange[1])
        ? Math.min(yZoomRange[0], yZoomRange[1]) + 1
        : Math.max(yZoomRange[0], yZoomRange[1])
      : yMax + yTopPad;
    return {
      traceYOffsets: offsets,
      traceBaselineGuides: baselineGuides,
      viewDomain: {
        xMin,
        xMax: xMax === xMin ? xMin + 1 : xMax,
        yMin: resolvedYMin,
        yMax: resolvedYMax,
      },
    };
  }, [
    traces,
    zoomRange,
    yZoomRange,
    isMultiOverlay,
    isActivePixelAxis,
    showCalLines,
    activeCalLinesFile,
    isAutoOffsetActive,
    baselineEnabled,
    smoothEnabled,
    showFittedBaseline,
    curveFitEnabled,
    activeTraceFits,
  ]);

  const getTraceYOffset = (traceId: string) =>
    isAutoOffsetActive ? (traceYOffsets.get(traceId) ?? 0) : 0;

  const projectedCalLines = useMemo<ProjectedCalibrationLine[]>(() => {
    if (
      isMultiOverlay ||
      !isActivePixelAxis ||
      !showCalLines ||
      !activeCalLinesFile ||
      activeCalLinesFile.linesFile.lines.length === 0
    ) {
      return [];
    }
    const gratingCal =
      canConvertPixelAxis && activeCalInfoFile && activeGratingPosition?.motorStep !== null
        ? {
            calInfo: activeCalInfoFile.calInfo,
            motorStep: activeGratingPosition!.motorStep!,
            stepSource: activeGratingPosition!.stepSource,
            centerWavenumberCm1: activeGratingPosition!.centerWavenumberCm1,
          }
        : null;
    return projectCalibrationLinesForDisplay(
      activeCalLinesFile.linesFile,
      effectiveUnit,
      { min: viewDomain.xMin, max: viewDomain.xMax },
      {
        gratingCal,
        laserWavenumberCm1: effectiveLaserWavenumber,
      },
    );
  }, [
    isMultiOverlay,
    isActivePixelAxis,
    showCalLines,
    activeCalLinesFile,
    canConvertPixelAxis,
    activeCalInfoFile,
    activeGratingPosition,
    effectiveUnit,
    viewDomain.xMin,
    viewDomain.xMax,
    effectiveLaserWavenumber,
  ]);

  const calLineDetectionSummary = useMemo(() => {
    let found = 0;
    let missing = 0;
    for (const line of projectedCalLines) {
      if (line.detectionStatus === 'found') found += 1;
      else if (line.detectionStatus === 'missing') missing += 1;
    }
    return {
      found,
      missing,
      tracked: found + missing > 0,
    };
  }, [projectedCalLines]);

  const xTicks = useMemo(() => niceTicks(viewDomain.xMin, viewDomain.xMax, 7), [viewDomain.xMin, viewDomain.xMax]);
  const yTicks = useMemo(() => niceTicks(viewDomain.yMin, viewDomain.yMax, 6), [viewDomain.yMin, viewDomain.yMax]);
  const xStep = xTicks.length >= 2 ? Math.abs(xTicks[1] - xTicks[0]) : 1;
  const yStep = yTicks.length >= 2 ? Math.abs(yTicks[1] - yTicks[0]) : 1;

  const maxYTickChars = useMemo(() => {
    let maxLen = 2;
    for (const tick of yTicks) {
      const len = formatTick(tick, yStep).length;
      if (len > maxLen) maxLen = len;
    }
    return maxLen;
  }, [yTicks, yStep]);

  const chartWidth = containerSize.width;
  const chartHeight = containerSize.height;
  const margin = {
    top: MARGIN_TOP,
    right: MARGIN_RIGHT,
    bottom: MARGIN_BOTTOM,
    left: Math.max(46, Math.ceil(22 + maxYTickChars * 6.8 + 8)),
  };
  const plotW = Math.max(180, chartWidth - margin.left - margin.right);
  const plotH = Math.max(140, chartHeight - margin.top - margin.bottom);

  const mapX = (x: number) =>
    margin.left + ((x - viewDomain.xMin) / (viewDomain.xMax - viewDomain.xMin)) * plotW;
  const mapY = (y: number) =>
    margin.top + (1 - (y - viewDomain.yMin) / (viewDomain.yMax - viewDomain.yMin)) * plotH;
  const unmapX = (px: number) =>
    viewDomain.xMin + ((px - margin.left) / plotW) * (viewDomain.xMax - viewDomain.xMin);

  const tracePaths = useMemo(() => {
    const buildPath = (
      pts: ComputedTrace['points'],
      getY: (p: ComputedTrace['points'][number]) => number,
    ) => {
      const cmds: string[] = [];
      let started = false;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const inRange = p.x >= viewDomain.xMin && p.x <= viewDomain.xMax;
        const prevInRange = i > 0 && pts[i - 1].x >= viewDomain.xMin && pts[i - 1].x <= viewDomain.xMax;
        const nextInRange = i + 1 < pts.length && pts[i + 1].x >= viewDomain.xMin && pts[i + 1].x <= viewDomain.xMax;
        if (!inRange && !prevInRange && !nextInRange) continue;
        const sx = mapX(p.x).toFixed(2);
        const sy = mapY(getY(p)).toFixed(2);
        cmds.push(started ? `L${sx},${sy}` : `M${sx},${sy}`);
        started = true;
      }
      return cmds.join(' ');
    };

    return traces.map((tr) => {
      const yOffset = isAutoOffsetActive ? (traceYOffsets.get(tr.id) ?? 0) : 0;
      const mainD = buildPath(tr.points, (p) => p.y + yOffset);
      const rawD =
        !isMultiOverlay && (baselineEnabled || smoothEnabled) && showFittedBaseline
          ? buildPath(tr.points, (p) => p.rawY)
          : '';
      const baseD =
        !isMultiOverlay && baselineEnabled && showFittedBaseline ? buildPath(tr.points, (p) => p.baselineY) : '';

      let areaD = '';
      if (!isMultiOverlay && mainD) {
        const visible = tr.points.filter((p) => p.x >= viewDomain.xMin && p.x <= viewDomain.xMax);
        if (visible.length >= 2) {
          const firstX = mapX(visible[0].x).toFixed(2);
          const lastX = mapX(visible[visible.length - 1].x).toFixed(2);
          const baseY = (margin.top + plotH).toFixed(2);
          areaD = `${mainD} L${lastX},${baseY} L${firstX},${baseY} Z`;
        }
      }

      let fitD = '';
      let fitColor = getCurveFitStrokeColor(tr.color);
      let fitOverlay: {
        fit: ComputedCurveFit;
        markerX: number;
        apexY: number;
        color: string;
        showWindowDots: boolean;
        wireBaselineCoords: { x1: number; y1: number; x2: number; y2: number } | null;
      } | null = null;

      if (curveFitEnabled) {
        const computedFit = activeTraceFits.get(tr.id);
        if (computedFit) {
          fitColor = getCurveFitStrokeColor(tr.color);
          if (!computedFit.fit.isFallback && computedFit.samples.length >= 2) {
            const fitCmds: string[] = [];
            let started = false;
            for (let i = 0; i < computedFit.samples.length; i++) {
              const sp = computedFit.samples[i];
              if (sp.x < viewDomain.xMin || sp.x > viewDomain.xMax) continue;
              const sx = mapX(sp.x).toFixed(2);
              const sy = mapY(sp.y + yOffset).toFixed(2);
              fitCmds.push(started ? `L${sx},${sy}` : `M${sx},${sy}`);
              started = true;
            }
            fitD = fitCmds.join(' ');
          }

          if (
            computedFit.xPeakCalibrated >= viewDomain.xMin &&
            computedFit.xPeakCalibrated <= viewDomain.xMax
          ) {
            const firstWin = computedFit.windowPoints[0];
            const lastWin = computedFit.windowPoints[computedFit.windowPoints.length - 1];
            const windowScreenSpan =
              firstWin && lastWin ? Math.abs(mapX(lastWin.x) - mapX(firstWin.x)) : 0;
            const avgPixelSpacing =
              computedFit.windowPoints.length >= 2
                ? windowScreenSpan / (computedFit.windowPoints.length - 1)
                : 0;

            let wireBaselineCoords: { x1: number; y1: number; x2: number; y2: number } | null = null;
            if (computedFit.wireBaselineSegment && computedFit.fit.wireFit) {
              const bx1 = Math.max(viewDomain.xMin, computedFit.wireBaselineSegment.x1);
              const bx2 = Math.min(viewDomain.xMax, computedFit.wireBaselineSegment.x2);
              if (bx2 > bx1) {
                const toDisp = (v: number) =>
                  tr.isNormalized ? ((v - tr.scaleMin) / tr.scaleSpan) * 100 : v;
                const by1 = toDisp(computedFit.fit.wireFit.evaluateBaselineAtX(bx1));
                const by2 = toDisp(computedFit.fit.wireFit.evaluateBaselineAtX(bx2));
                wireBaselineCoords = {
                  x1: mapX(bx1),
                  y1: mapY(by1 + yOffset),
                  x2: mapX(bx2),
                  y2: mapY(by2 + yOffset),
                };
              }
            }

            fitOverlay = {
              fit: computedFit,
              markerX: mapX(computedFit.xPeakCalibrated),
              apexY: mapY(computedFit.yPeakDisplay + yOffset),
              color: fitColor,
              showWindowDots: windowScreenSpan >= 24 && avgPixelSpacing >= 6,
              wireBaselineCoords,
            };
          }
        }
      }

      let fwhmOverlay: {
        x1Px: number;
        y1Px: number;
        x2Px: number;
        y2Px: number;
        midX: number;
        midY: number;
        fwhmPx: number;
        fwhmCal: number;
        xLeftCal: number;
        xRightCal: number;
        isPass: boolean | null;
        stroke: string;
        bg: string;
        border: string;
        text: string;
        label: string;
        placeRight: boolean;
        boxX: number;
        boxY: number;
        boxW: number;
        boxH: number;
      } | null = null;

      if (showFwhm) {
        // Prefer the active fitted curve's half-peak segment; fall back to raw peak interpolation if Curve Fit is OFF.
        let seg: FwhmSegment | null = null;
        if (curveFitEnabled) {
          const activeFit = activeTraceFits.get(tr.id);
          if (activeFit?.fwhmSegment) {
            seg = activeFit.fwhmSegment;
          }
        }
        if (!seg && tr.peak && tr.points.length >= 3) {
          // Locate dominant peak index inside tr.points
          let pIdx = 0;
          for (let i = 1; i < tr.points.length; i++) {
            if (tr.points[i].y > tr.points[pIdx].y) pIdx = i;
          }
          const baseY = tr.minY;
          const halfY = baseY + (tr.points[pIdx].y - baseY) * 0.5;
          let xLeft = tr.points[pIdx].x;
          for (let i = pIdx; i > 0; i--) {
            const yCurr = tr.points[i].y;
            const yPrev = tr.points[i - 1].y;
            if (yPrev <= halfY && yCurr > yPrev) {
              const t = (halfY - yPrev) / (yCurr - yPrev);
              xLeft = tr.points[i - 1].x + t * (tr.points[i].x - tr.points[i - 1].x);
              break;
            }
          }
          let xRight = tr.points[pIdx].x;
          for (let i = pIdx; i < tr.points.length - 1; i++) {
            const yCurr = tr.points[i].y;
            const yNext = tr.points[i + 1].y;
            if (yNext <= halfY && yCurr > yNext) {
              const t = (halfY - yCurr) / (yNext - yCurr);
              xRight = tr.points[i].x + t * (tr.points[i + 1].x - tr.points[i].x);
              break;
            }
          }
          const widthCal = Math.abs(xRight - xLeft);
          if (widthCal > 0 && Number.isFinite(widthCal)) {
            const avgStep = Math.abs(tr.maxX - tr.minX) / Math.max(1, tr.points.length - 1);
            const widthPx = avgStep > 0 ? widthCal / avgStep : widthCal;
            seg = {
              x1: Math.min(xLeft, xRight),
              y1: halfY,
              x2: Math.max(xLeft, xRight),
              y2: halfY,
              fwhmPx: widthPx,
              fwhmCal: widthCal,
            };
          }
        }

        if (seg && seg.x2 >= viewDomain.xMin && seg.x1 <= viewDomain.xMax) {
          const x1Px = mapX(seg.x1);
          const x2Px = mapX(seg.x2);
          const y1Px = mapY(seg.y1 + yOffset);
          const y2Px = mapY(seg.y2 + yOffset);
          const leftPx = Math.min(x1Px, x2Px);
          const rightPx = Math.max(x1Px, x2Px);
          const midX = (leftPx + rightPx) * 0.5;
          const midY = (y1Px + y2Px) * 0.5;

          const isPass = tr.isCcdFwhmScan ? seg.fwhmPx < CCD_FWHM_TARGET : null;
          const stroke = isPass === null ? fitColor : isPass ? '#059669' : '#DC2626';
          const bg = isPass === null ? '#FFF7ED' : isPass ? '#ECFDF5' : '#FEF2F2';
          const border = isPass === null ? '#FDBA74' : isPass ? '#A7F3D0' : '#FECACA';
          const text = isPass === null ? '#9A3412' : isPass ? '#065F46' : '#991B1B';

          const displayVal = tr.isCcdFwhmScan ? seg.fwhmPx : seg.fwhmCal;
          const valDecimals = !tr.isCcdFwhmScan && effectiveUnit === 'electronVolt' ? 4 : 2;
          const label = `FWHM ${displayVal.toFixed(valDecimals)}`;
          const boxW = Math.max(66, label.length * 6.8 + 12);
          const boxH = 19;
          const gap = 14;
          const placeRight = midX < margin.left + plotW * 0.5;
          const desiredBoxX = placeRight ? rightPx + gap : leftPx - gap - boxW;
          const boxX = Math.min(
            Math.max(desiredBoxX, margin.left + 4),
            margin.left + plotW - boxW - 4,
          );
          const boxY = Math.min(
            Math.max(midY - boxH * 0.5, margin.top + 4),
            margin.top + plotH - boxH - 4,
          );

          fwhmOverlay = {
            x1Px: leftPx,
            y1Px: x1Px <= x2Px ? y1Px : y2Px,
            x2Px: rightPx,
            y2Px: x1Px <= x2Px ? y2Px : y1Px,
            midX,
            midY,
            fwhmPx: seg.fwhmPx,
            fwhmCal: seg.fwhmCal,
            xLeftCal: seg.x1,
            xRightCal: seg.x2,
            isPass,
            stroke,
            bg,
            border,
            text,
            label,
            placeRight,
            boxX,
            boxY,
            boxW,
            boxH,
          };
        }
      }

      return { trace: tr, mainD, rawD, baseD, areaD, fitD, fitOverlay, fwhmOverlay, yOffset };
    });
  }, [
    traces,
    viewDomain,
    isMultiOverlay,
    isAutoOffsetActive,
    traceYOffsets,
    baselineEnabled,
    smoothEnabled,
    showFittedBaseline,
    curveFitEnabled,
    showFwhm,
    effectiveUnit,
    activeTraceFits,
    margin.left,
    margin.top,
    plotW,
    plotH,
  ]);

  const getSvgCoords = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const ctm = svg.getScreenCTM();
    if (ctm) {
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const transformed = pt.matrixTransform(ctm.inverse());
      if (Number.isFinite(transformed.x) && Number.isFinite(transformed.y)) {
        return { x: transformed.x, y: transformed.y };
      }
    }
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((clientX - rect.left) / rect.width) * chartWidth,
      y: ((clientY - rect.top) / rect.height) * chartHeight,
    };
  };

  // Pick candidate trace & point for a given plot coordinate in Peak Picking mode
  const findPickCandidate = (
    dataX: number,
    svgY: number | null,
  ): { trace: ComputedTrace; point: ComputedTrace['points'][number] } | null => {
    if (traces.length === 0) return null;
    const windowHalfX = Math.abs(viewDomain.xMax - viewDomain.xMin) * 0.025;
    let best: { trace: ComputedTrace; point: ComputedTrace['points'][number]; dy: number } | null = null;

    for (const tr of traces) {
      const pt = snapToLocalPeak
        ? findLocalPeakPoint(tr.points, dataX, windowHalfX)
        : findNearestPoint(tr.points, dataX);
      if (!pt) continue;
      const dy = svgY !== null ? Math.abs(mapY(pt.y + getTraceYOffset(tr.id)) - svgY) : 0;
      if (!best || dy < best.dy) {
        best = { trace: tr, point: pt, dy };
      }
    }
    return best ? { trace: best.trace, point: best.point } : null;
  };

  const togglePickedPeakAt = (trace: ComputedTrace, origIdx: number) => {
    const specIdx = trace.id === activeSampleId ? spectrumIndex : 0;
    setPickedPeaks((prev) => {
      const existing = prev.find(
        (p) => p.sampleId === trace.id && p.spectrumIndex === specIdx && p.origIdx === origIdx,
      );
      if (existing) {
        return prev.filter((p) => p.id !== existing.id);
      }
      return [
        ...prev,
        {
          id: `${trace.id}-${specIdx}-${origIdx}`,
          sampleId: trace.id,
          spectrumIndex: specIdx,
          origIdx,
        },
      ];
    });
  };

  const removePickedPeak = (id: string) => {
    setPickedPeaks((prev) => prev.filter((p) => p.id !== id));
  };

  const clearVisiblePickedPeaks = () => {
    const visibleIds = new Set(traces.map((t) => t.id));
    setPickedPeaks((prev) => prev.filter((p) => !visibleIds.has(p.sampleId)));
  };

  const plotBox: PlotBox = {
    left: margin.left,
    top: margin.top,
    width: plotW,
    height: plotH,
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (traces.length === 0) return;
    const coords = getSvgCoords(e.clientX, e.clientY);
    if (!coords) return;

    const clamped = clampToPlotBox(coords, plotBox);
    if (dragSelection) {
      setDragSelection((prev) =>
        prev ? { ...prev, currentX: clamped.x, currentY: clamped.y } : null,
      );
    }

    setHoverDataX(unmapX(clamped.x));
    setHoverSvgY(clamped.y);
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || traces.length === 0) return;
    const coords = getSvgCoords(e.clientX, e.clientY);
    if (!coords) return;
    const startedInsidePlot =
      coords.x >= margin.left &&
      coords.x <= margin.left + plotW &&
      coords.y >= margin.top &&
      coords.y <= margin.top + plotH;
    const clamped = clampToPlotBox(coords, plotBox);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without an active pointer
    }
    setDragSelection({
      startX: clamped.x,
      startY: clamped.y,
      currentX: clamped.x,
      currentY: clamped.y,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startedInsidePlot,
    });
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragSelection) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic events
    }
    const coords = getSvgCoords(e.clientX, e.clientY);
    const clientMovedPx = Math.max(
      Math.abs(e.clientX - dragSelection.startClientX),
      Math.abs(e.clientY - dragSelection.startClientY),
    );
    const endPoint = coords
      ? clampToPlotBox(coords, plotBox)
      : { x: dragSelection.currentX, y: dragSelection.currentY };

    const result =
      clientMovedPx >= 8
        ? computeClampedDragZoom(
            { x: dragSelection.startX, y: dragSelection.startY },
            endPoint,
            plotBox,
            viewDomain,
            8,
          )
        : { mode: 'none' as const, xRange: null, yRange: null, clampedStart: endPoint, clampedEnd: endPoint, dxPx: 0, dyPx: 0 };

    if (result.mode !== 'none') {
      if (result.xRange) {
        setZoomRange(result.xRange);
      }
      if (result.yRange) {
        setYZoomRange(result.yRange);
      }
    } else if (
      peakPickingMode &&
      dragSelection.startedInsidePlot &&
      result.dxPx < 8 &&
      result.dyPx < 8
    ) {
      const clickDataX = unmapX(dragSelection.startX);
      const candidate = findPickCandidate(clickDataX, dragSelection.startY);
      if (candidate) {
        togglePickedPeakAt(candidate.trace, candidate.point.origIdx);
      }
    }
    setDragSelection(null);
  };

  const hoveredMatches = useMemo(() => {
    if (hoverDataX === null) return [];
    return traces
      .map((tr) => {
        const pt = findNearestPoint(tr.points, hoverDataX);
        if (!pt) return null;
        return { trace: tr, point: pt };
      })
      .filter((m): m is { trace: ComputedTrace; point: ComputedTrace['points'][number] } => m !== null);
  }, [traces, hoverDataX]);

  const hoverPickCandidate = useMemo(() => {
    if (!peakPickingMode || hoverDataX === null) return null;
    return findPickCandidate(hoverDataX, hoverSvgY);
  }, [peakPickingMode, hoverDataX, hoverSvgY, traces, snapToLocalPeak, viewDomain]);

  // Resolve stored picked peak entries onto currently visible traces so X-unit & baseline changes update automatically
  const resolvedPickedPeaks = useMemo<ResolvedPickedPeak[]>(() => {
    const traceMap = new Map(traces.map((t) => [t.id, t]));
    const list: ResolvedPickedPeak[] = [];
    for (const entry of pickedPeaks) {
      const tr = traceMap.get(entry.sampleId);
      if (!tr) continue;
      const expectedSpecIdx = tr.id === activeSampleId ? spectrumIndex : 0;
      if (entry.spectrumIndex !== expectedSpecIdx) continue;
      const pt = tr.points.find((p) => p.origIdx === entry.origIdx);
      if (!pt) continue;
      list.push({ entry, trace: tr, point: pt });
    }
    list.sort((a, b) => a.point.x - b.point.x);
    return list;
  }, [pickedPeaks, traces, activeSampleId, spectrumIndex]);

  // Compute side-placed summary cards for 5-pos scans with a curve-fitted peak between 515–525
  const fivePosCardsLayout = useMemo(() => {
    if (!curveFitEnabled) return [];
    const xDecimals = effectiveUnit === 'electronVolt' ? 4 : 2;
    const fwhmDecimals = effectiveUnit === 'electronVolt' ? 5 : 2;
    const placedBoxes: Array<{ left: number; right: number; top: number; bottom: number }> = [];
    const cards: Array<{
      trace: ComputedTrace;
      fit: ComputedCurveFit;
      accentColor: string;
      anchorX: number;
      anchorY: number;
      boxX: number;
      boxY: number;
      boxW: number;
      boxH: number;
      leaderX: number;
      leaderY: number;
      xValue: string;
      fwhmValue: string;
      intensityValue: string;
      tooltip: string;
    }> = [];

    for (const tp of tracePaths) {
      const tr = tp.trace;
      const overlay = tp.fitOverlay;
      if (!tr.isFivePosScan || !overlay) continue;
      const fit = overlay.fit;
      if (
        fit.xPeakCalibrated < FIVE_POS_PEAK_X_MIN ||
        fit.xPeakCalibrated > FIVE_POS_PEAK_X_MAX
      ) {
        continue;
      }
      if (yZoomRange) {
        const shiftedApexY = fit.yPeakDisplay + tp.yOffset;
        if (shiftedApexY < viewDomain.yMin || shiftedApexY > viewDomain.yMax) {
          continue;
        }
      }

      const unitSuffix = tr.symbol ? ` ${tr.symbol}` : '';
      const xValue = `${fit.xPeakCalibrated.toFixed(xDecimals)}${unitSuffix}`;
      const fwhmValue =
        fit.fwhmCalibrated !== null
          ? `${fit.fwhmCalibrated.toFixed(fwhmDecimals)}${unitSuffix}`
          : fit.fit.fwhm !== null
            ? `${fit.fit.fwhm.toFixed(2)} px`
            : '—';
      const intensityValue = normalizeOverlay
        ? `${fit.yPeakDisplay.toFixed(1)}%`
        : fit.yPeakDisplay.toLocaleString(undefined, { maximumFractionDigits: 1 });

      const longestValueLen = Math.max(xValue.length, fwhmValue.length, intensityValue.length);
      const boxW = Math.max(150, 62 + longestValueLen * 6.5 + 14);
      const boxH = 58;
      const gap = 16;

      const anchorX = overlay.markerX;
      const anchorY = overlay.apexY;
      const spaceRight = margin.left + plotW - anchorX - 4;
      const spaceLeft = anchorX - margin.left - 4;
      const placeRight =
        spaceRight >= boxW + gap || (spaceRight >= spaceLeft && spaceLeft < boxW + gap);

      const rawBoxX = placeRight ? anchorX + gap : anchorX - gap - boxW;
      const boxX = Math.max(margin.left + 4, Math.min(margin.left + plotW - boxW - 4, rawBoxX));
      let boxY = Math.max(
        margin.top + 6,
        Math.min(margin.top + plotH - boxH - 6, anchorY - 4),
      );

      for (let attempt = 0; attempt < 8; attempt++) {
        const collides = placedBoxes.some(
          (b) =>
            !(
              boxX + boxW + 3 < b.left ||
              boxX - 3 > b.right ||
              boxY + boxH + 3 < b.top ||
              boxY - 3 > b.bottom
            ),
        );
        if (!collides) break;
        const shiftedDown = boxY + boxH + 6;
        if (shiftedDown + boxH <= margin.top + plotH - 4) {
          boxY = shiftedDown;
        } else {
          const shiftedUp = boxY - (boxH + 6);
          if (shiftedUp >= margin.top + 4) {
            boxY = shiftedUp;
          } else {
            break;
          }
        }
      }

      placedBoxes.push({ left: boxX, right: boxX + boxW, top: boxY, bottom: boxY + boxH });

      const leaderX = placeRight ? boxX : boxX + boxW;
      const leaderY = Math.max(boxY + 10, Math.min(boxY + boxH - 10, anchorY));
      const accentColor = isMultiOverlay ? tr.color : overlay.color;
      const tooltip = `${tr.fileName} (${fit.fit.modelLabel}): X = ${xValue}, FWHM = ${fwhmValue}, Peak Intensity = ${intensityValue}${
        normalizeOverlay ? '' : ` ${wdf.header.spectralUnitsName.toLowerCase()}`
      }`;

      cards.push({
        trace: tr,
        fit,
        accentColor,
        anchorX,
        anchorY,
        boxX,
        boxY,
        boxW,
        boxH,
        leaderX,
        leaderY,
        xValue,
        fwhmValue,
        intensityValue,
        tooltip,
      });
    }

    return cards;
  }, [
    curveFitEnabled,
    effectiveUnit,
    tracePaths,
    yZoomRange,
    viewDomain.yMin,
    viewDomain.yMax,
    normalizeOverlay,
    margin.left,
    margin.top,
    plotW,
    plotH,
    isMultiOverlay,
    wdf.header.spectralUnitsName,
  ]);

  // Compute non-overlapping SVG label coordinates for visible picked peak annotations
  const pickedAnnotationsLayout = useMemo(() => {
    const visible = resolvedPickedPeaks.filter(
      (item) => item.point.x >= viewDomain.xMin && item.point.x <= viewDomain.xMax,
    );
    const xDecimals = effectiveUnit === 'electronVolt' ? 4 : 2;
    const placedBoxes: Array<{ left: number; right: number; top: number; bottom: number }> = [];

    return visible.map((item) => {
      const px = mapX(item.point.x);
      const py = mapY(item.point.y + getTraceYOffset(item.trace.id));
      const xLabel = item.trace.symbol
        ? `${item.point.x.toFixed(xDecimals)} ${item.trace.symbol}`
        : item.point.x.toFixed(xDecimals);
      const yLabel = normalizeOverlay
        ? `${item.point.y.toFixed(1)}%`
        : `${item.point.y.toLocaleString(undefined, { maximumFractionDigits: 1 })} cts`;
      const maxChars = Math.max(xLabel.length, yLabel.length);
      const boxW = Math.max(76, maxChars * 6.4 + 14);
      const boxH = 30;

      const minCenterX = margin.left + boxW / 2 + 4;
      const maxCenterX = margin.left + plotW - boxW / 2 - 4;
      let boxCenterX = Math.max(minCenterX, Math.min(maxCenterX, px));
      let boxTop = py - boxH - 14;
      let sideAnchor: 'bottom' | 'left' | 'right' | 'top' = 'bottom';

      // When a tall peak apex is near the top edge, place the annotation cleanly to the side so the apex stays unobstructed
      if (boxTop < margin.top + 4) {
        boxTop = Math.max(margin.top + 6, Math.min(margin.top + plotH - boxH - 4, py - boxH / 2 + 6));
        const rightCenter = px + boxW / 2 + 16;
        const leftCenter = px - boxW / 2 - 16;
        if (rightCenter <= maxCenterX) {
          boxCenterX = rightCenter;
          sideAnchor = 'left';
        } else {
          boxCenterX = Math.max(minCenterX, leftCenter);
          sideAnchor = 'right';
        }
      }

      const boxLeft = boxCenterX - boxW / 2;
      const boxRight = boxCenterX + boxW / 2;

      for (let attempt = 0; attempt < 6; attempt++) {
        const collides = placedBoxes.some(
          (b) => !(boxRight + 3 < b.left || boxLeft - 3 > b.right || boxTop + boxH + 3 < b.top || boxTop - 3 > b.bottom),
        );
        if (!collides) break;
        const shiftedUp = boxTop - (boxH + 5);
        if (shiftedUp >= margin.top + 4) {
          boxTop = shiftedUp;
        } else {
          const shiftedDown = boxTop + (boxH + 5);
          if (shiftedDown + boxH <= margin.top + plotH - 4) {
            boxTop = shiftedDown;
          } else {
            break;
          }
        }
      }

      placedBoxes.push({ left: boxLeft, right: boxRight, top: boxTop, bottom: boxTop + boxH });

      let leaderEndX = boxCenterX;
      let leaderEndY = boxTop + boxH;
      if (sideAnchor === 'left') {
        leaderEndX = boxLeft;
        leaderEndY = boxTop + boxH / 2;
      } else if (sideAnchor === 'right') {
        leaderEndX = boxRight;
        leaderEndY = boxTop + boxH / 2;
      } else if (boxTop > py) {
        leaderEndY = boxTop;
      }

      return {
        ...item,
        px,
        py,
        xLabel,
        yLabel,
        boxW,
        boxH,
        boxLeft,
        boxTop,
        boxCenterX,
        leaderEndX,
        leaderEndY,
      };
    });
  }, [
    resolvedPickedPeaks,
    viewDomain,
    effectiveUnit,
    isMultiOverlay,
    normalizeOverlay,
    isAutoOffsetActive,
    traceYOffsets,
    margin.left,
    margin.top,
    plotW,
    plotH,
  ]);

  const totalSpectra = Math.max(1, Math.floor(wdf.spectra.length / Math.max(1, wdf.header.pointsPerSpectrum)));

  // Project active integration window bounds into the currently displayed X-axis unit
  const shadedIntegrationRange = useMemo(() => {
    if (!integrationWindow || isMultiOverlay || !wdf.xAxis) return null;
    let x1 = integrationWindow.fromX;
    let x2 = integrationWindow.toX;

    if (integrationWindow.xListUnit !== null && effectiveUnit !== 'native') {
      const dummyAxis = {
        dataType: wdf.xAxis.dataType,
        dataTypeName: wdf.xAxis.dataTypeName,
        units: integrationWindow.xListUnit,
        unitsName: '',
        unitsSymbol: '',
        values: new Float32Array([x1, x2]),
      };
      const converted = convertXAxis(dummyAxis, wdf.header.laserWavenumber, effectiveUnit);
      x1 = converted.values[0];
      x2 = converted.values[1];
    } else if (
      integrationWindow.xListUnit !== null &&
      effectiveUnit === 'native' &&
      integrationWindow.xListUnit !== wdf.xAxis.units
    ) {
      const nativeTarget = wdfUnitToTargetUnit(wdf.xAxis.units);
      if (nativeTarget) {
        const dummyAxis = {
          dataType: wdf.xAxis.dataType,
          dataTypeName: wdf.xAxis.dataTypeName,
          units: integrationWindow.xListUnit,
          unitsName: '',
          unitsSymbol: '',
          values: new Float32Array([x1, x2]),
        };
        const converted = convertXAxis(dummyAxis, wdf.header.laserWavenumber, nativeTarget);
        x1 = converted.values[0];
        x2 = converted.values[1];
      }
    }

    const lo = Math.min(x1, x2);
    const hi = Math.max(x1, x2);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return null;
    if (hi < viewDomain.xMin || lo > viewDomain.xMax) return null;

    return {
      lo,
      hi,
      label: integrationWindow.label,
    };
  }, [integrationWindow, isMultiOverlay, wdf, effectiveUnit, viewDomain.xMin, viewDomain.xMax]);

  const has2dSpatialMap = useMemo(() => isSpatialMap2D(wdf), [wdf]);

  const combinedPeaks = useMemo(() => {
    const rows: Array<{ trace: ComputedTrace; peak: WdfPeak }> = [];
    for (const tr of traces) {
      for (const pk of tr.peaks) {
        rows.push({ trace: tr, peak: pk });
      }
    }
    rows.sort((a, b) => b.peak.intensity - a.peak.intensity);
    return rows;
  }, [traces]);

  // Quantitative Statistics for the active spectrum over the current view domain
  const activeStats = useMemo(() => {
    if (!primaryTrace) return null;
    const primarySample = samples.find((s) => s.id === primaryTrace.id) ?? null;
    const activeWdf = primarySample?.wdf ?? wdf;

    const inView = primaryTrace.points.filter(
      (p) => p.x >= viewDomain.xMin && p.x <= viewDomain.xMax,
    );
    const pts = inView.length >= 3 ? inView : primaryTrace.points;
    if (pts.length === 0) return null;

    let minY = Infinity;
    let maxY = -Infinity;
    let sumY = 0;
    let peakPt = pts[0];

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) {
        maxY = p.y;
        peakPt = p;
      }
      sumY += p.y;
    }

    const meanY = sumY / pts.length;
    const yValues = pts.map((p) => p.y);
    const sortedY = [...yValues].sort((a, b) => a - b);
    const medianY = computeMedian(sortedY);

    // Lower quartile median approximates the baseline floor away from Raman bands
    const lowerQuartileCount = Math.max(1, Math.floor(sortedY.length * 0.25));
    const baselineFloor = baselineEnabled
      ? 0
      : computeMedian(sortedY.slice(0, lowerQuartileCount));

    // Robust high-frequency noise sigma via 2nd-order finite difference MAD:
    // d2[i] = (y[i+1] - 2*y[i] + y[i-1]) / sqrt(6) cancels constant & linear baseline drift
    const sqrt6 = Math.sqrt(6);
    const d2: number[] = [];
    for (let i = 1; i < pts.length - 1; i++) {
      d2.push((pts[i + 1].y - 2 * pts[i].y + pts[i - 1].y) / sqrt6);
    }
    let noiseSigma: number | null = null;
    if (d2.length >= 3) {
      const medD2 = computeMedian(d2);
      const absDev = d2.map((v) => Math.abs(v - medD2));
      const mad = computeMedian(absDev);
      const sigma = 1.4826 * mad;
      if (sigma > 0) {
        noiseSigma = sigma;
      }
    }
    if (noiseSigma === null && lowerQuartileCount >= 2) {
      const lowSlice = sortedY.slice(0, lowerQuartileCount);
      const lowMean = lowSlice.reduce((a, b) => a + b, 0) / lowSlice.length;
      const variance =
        lowSlice.reduce((acc, v) => acc + (v - lowMean) * (v - lowMean), 0) /
        Math.max(1, lowSlice.length - 1);
      const sd = Math.sqrt(variance);
      if (sd > 0) noiseSigma = sd;
    }

    const signalAmplitude = Math.max(0, maxY - baselineFloor);
    const snr = noiseSigma && noiseSigma > 0 ? signalAmplitude / noiseSigma : null;
    const snrDb = snr !== null && snr > 0 ? 20 * Math.log10(snr) : null;

    // Max intensity wavelength in nanometres (computed via CalInfo for pixel-axis WDFs, or convertXAxis otherwise)
    let peakWavelengthNm: number | null = null;
    if (activeWdf.xAxis && peakPt.origIdx >= 0 && peakPt.origIdx < activeWdf.xAxis.values.length) {
      if (isPixelAxisWdf(activeWdf)) {
        if (
          activeCalInfoFile &&
          activeGratingPosition?.isCalibratable &&
          activeGratingPosition.motorStep !== null
        ) {
          const nmAxis = convertPixelsWithGratingCal(
            activeWdf.xAxis.values,
            activeGratingPosition.motorStep,
            activeCalInfoFile.calInfo,
            'nanometre',
          );
          const val = nmAxis.values[peakPt.origIdx];
          if (Number.isFinite(val) && val > 0) {
            peakWavelengthNm = val;
          }
        }
      } else {
        const nmAxis = convertXAxis(activeWdf.xAxis, activeWdf.header.laserWavenumber, 'nanometre');
        const val = nmAxis.values[peakPt.origIdx];
        if (Number.isFinite(val) && val > 0) {
          peakWavelengthNm = val;
        }
      }
    }

    // Trapezoidal integrated area above baseline floor
    let integratedArea = 0;
    for (let i = 1; i < pts.length; i++) {
      const dx = Math.abs(pts[i].x - pts[i - 1].x);
      const avgHeight = 0.5 * (pts[i - 1].y + pts[i].y) - baselineFloor;
      integratedArea += avgHeight * dx;
    }

    // Dominant peak FWHM from detected local maxima
    const matchedPeak =
      primaryTrace.peaks.find((pk) => Math.abs(pk.x - peakPt.x) < 1e-3) ??
      primaryTrace.peaks[0] ??
      null;

    return {
      pointCount: pts.length,
      peakX: peakPt.x,
      peakY: maxY,
      peakWavelengthNm,
      minY,
      meanY,
      medianY,
      baselineFloor,
      dynamicRange: maxY - minY,
      noiseSigma,
      snr,
      snrDb,
      integratedArea,
      dominantFwhm: matchedPeak?.fwhm ?? null,
    };
  }, [
    primaryTrace,
    samples,
    wdf,
    viewDomain.xMin,
    viewDomain.xMax,
    baselineEnabled,
    activeCalInfoFile,
    activeGratingPosition,
  ]);

  if (visibleSamples.length === 0) {
    return (
      <div className="p-6 max-w-[1400px]">
        <div className="bg-white border border-slate-200 rounded p-8 text-center space-y-3">
          <h1 className="text-base font-semibold text-slate-900">
            No spectra selected for plotting
          </h1>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Tick a folder or individual file in <strong>Explorer</strong> on the left to plot one or more spectra.
          </p>
          {samples.length > 0 && (
            <button
              type="button"
              onClick={() => onSetAllVisible(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium cursor-pointer transition-colors"
            >
              Show All ({samples.length})
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!primaryTrace) {
    return (
      <div className="p-6 text-sm text-slate-600">
        No spectral X-axis (XLST) block found in this file.
      </div>
    );
  }

  const displayFileName = stripWdfExtension(fileName);

  const activeSpectralUnitLabel =
    !isMultiOverlay && isActiveExtendedSteel && extendedSteelScaling.unitSuffix
      ? `${wdf.header.spectralUnitsName} ${extendedSteelScaling.unitSuffix}`
      : wdf.header.spectralUnitsName;

  const yAxisTitle = normalizeOverlay
    ? isAutoOffsetActive
      ? 'Normalized Intensity (Auto-Offset, %)'
      : 'Normalized Intensity (%)'
    : baselineEnabled
      ? isAutoOffsetActive
        ? `Baseline-Corrected Intensity (Auto-Offset · ${activeSpectralUnitLabel})`
        : `Baseline-Corrected Intensity (${activeSpectralUnitLabel})`
      : isAutoOffsetActive
        ? `Intensity (Auto-Offset · ${activeSpectralUnitLabel})`
        : `Intensity (${activeSpectralUnitLabel})`;

  return (
    <div
      className={
        isFullscreen
          ? 'h-full flex flex-col px-1.5 py-1.5 sm:px-2 sm:py-2 space-y-1.5 max-w-none'
          : 'px-2.5 py-2.5 sm:px-3 sm:py-3 space-y-4 max-w-none'
      }
    >
      {/* Header & Controls Bar */}
      <div className={`space-y-2.5 border-b border-slate-200 ${isFullscreen ? 'pb-2 shrink-0' : 'pb-3'}`}>
        {!isFullscreen && (
          <div className="min-w-0">
            <h1 className="text-lg font-semibold text-slate-900 tracking-tight truncate">
              {isMultiOverlay
                ? `Overlay Comparison (${traces.length} spectra)`
                : primaryTrace.title || displayFileName}
            </h1>
            <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
              {isMultiOverlay ? (
                <>
                  Comparing {traces.map((t) => t.fileName).join(' · ')} · Axis: {primaryTrace.label}
                  {smoothEnabled ? ` · Denoised (${primaryTrace.smoothWindowSize ?? 15} pts)` : ''}
                  {baselineEnabled ? ` · AsLS Baseline (${baselineStrength})` : ''}
                  {isAutoOffsetActive ? ' · Auto-Offset (Stacked)' : ''}
                </>
              ) : (
                <>
                  {primaryTrace.fileName} · {primaryTrace.points.length.toLocaleString()} points ·{' '}
                  {wdf.summary.laserWavenumberCm1
                    ? `Laser ${wdf.summary.laserWavenumberCm1.toFixed(2)} cm⁻¹ (${wdf.summary.laserWavelengthNm?.toFixed(2)} nm)`
                    : resolvedCalLaser
                      ? `Laser ${resolvedCalLaser.wavenumberCm1.toFixed(2)} cm⁻¹ (${Number(resolvedCalLaser.wavelengthNm.toFixed(2))} nm)`
                      : 'Laser wavenumber not specified'}
                  {smoothEnabled ? ` · Denoised (${primaryTrace.smoothWindowSize ?? 15} pts)` : ''}
                  {baselineEnabled ? ` · AsLS Baseline (${baselineStrength})` : ''}
                </>
              )}
            </p>
          </div>
        )}

        {/* Unit Selector, Remove Noise, Baseline Correction, Overlay Mode, Plot Toggles & Fullscreen */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="X-axis spectral units"
              className="inline-flex flex-wrap rounded border border-slate-200 bg-slate-100/80 p-0.5"
            >
              {STANDARD_UNIT_OPTIONS.map((opt) => {
                const isNativeOption = sharedNativeUnit === opt.id;
                const disabledForPixelAxis =
                  !isMultiOverlay &&
                  isActivePixelAxis &&
                  (!canConvertPixelAxis ||
                    (opt.id === 'ramanShift' && !(effectiveLaserWavenumber > 0)));
                const active =
                  !disabledForPixelAxis &&
                  (effectiveUnit === opt.id || (effectiveUnit === 'native' && isNativeOption));
                const disabledTitle =
                  disabledForPixelAxis && opt.id === 'ramanShift' && canConvertPixelAxis
                    ? 'Laser wavelength/wavenumber could not be determined from file header or filename'
                    : disabledForPixelAxis && !activeCalInfoFile
                      ? 'Load a matching *_CalInfo.txt file to convert pixel coordinates to Abs. cm⁻¹ or Raman Shift'
                      : disabledForPixelAxis
                        ? 'Current spectrum has no recorded grating centre wavenumber (0 cm⁻¹)'
                        : undefined;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabledForPixelAxis}
                    title={disabledTitle}
                    onClick={() => onChangeTargetUnit(isNativeOption ? 'native' : opt.id)}
                    aria-pressed={active}
                    className={`px-2.5 py-1 text-xs font-medium rounded-sm whitespace-nowrap transition-colors ${
                      disabledForPixelAxis
                        ? 'text-slate-400 border border-transparent cursor-not-allowed opacity-60'
                        : active
                          ? 'bg-white text-blue-600 border border-slate-200 cursor-pointer'
                          : 'text-slate-600 hover:text-slate-900 border border-transparent cursor-pointer'
                    }`}
                  >
                    {isNativeOption ? `${opt.label} (Native)` : opt.label}
                  </button>
                );
              })}
              {!isMultiOverlay && sharedNativeUnit === null && (
                <button
                  type="button"
                  onClick={() => onChangeTargetUnit('native')}
                  aria-pressed={effectiveUnit === 'native'}
                  className={`px-2.5 py-1 text-xs font-medium rounded-sm whitespace-nowrap transition-colors cursor-pointer ${
                    effectiveUnit === 'native'
                      ? 'bg-white text-blue-600 border border-slate-200'
                      : 'text-slate-600 hover:text-slate-900 border border-transparent'
                  }`}
                >
                  {isActivePixelAxis ? `${activePixelNativeLabel} (Native)` : `${primaryTrace.label} (Native)`}
                </button>
              )}
            </div>

            {/* Remove Noise (Savitzky-Golay Smoothing) Toggle + Strength */}
            {(!isActiveGratingCalData || isMultiOverlay || showAllGratingTools) && (
              <>
                <button
                  type="button"
                  onClick={onToggleSmooth}
                  aria-pressed={smoothEnabled}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    smoothEnabled
                      ? 'bg-blue-600 border-blue-600 text-white'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
                  }`}
                  title="Apply Savitzky-Golay smoothing to reduce high-frequency spectral noise while preserving peaks and steep edges"
                >
                  <Waves className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Remove Noise</span>
                </button>

                {smoothEnabled && (
                  <select
                    aria-label="Noise removal strength"
                    value={smoothStrength}
                    onChange={(e) => onChangeSmoothStrength(e.target.value as SmoothStrength)}
                    className="px-2 py-1.5 rounded border border-slate-200 bg-white text-xs text-slate-700 focus:outline-none focus:border-blue-600 cursor-pointer"
                  >
                    <option value="auto">
                      {primaryTrace.smoothWindowSize
                        ? `Auto (${primaryTrace.smoothWindowSize} pts)`
                        : 'Auto (Detected)'}
                    </option>
                    <option value="light">{MANUAL_SMOOTH_CONFIG.light.label}</option>
                    <option value="medium">{MANUAL_SMOOTH_CONFIG.medium.label}</option>
                    <option value="strong">{MANUAL_SMOOTH_CONFIG.strong.label}</option>
                    <option value="veryStrong">{MANUAL_SMOOTH_CONFIG.veryStrong.label}</option>
                  </select>
                )}

                {/* Auto-Baseline Toggle + Adaptive / Manual Mode */}
                <button
                  type="button"
                  onClick={onToggleBaseline}
                  aria-pressed={baselineEnabled}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    baselineEnabled
                      ? 'bg-blue-600 border-blue-600 text-white'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
                  }`}
                  title="Automatically detect spectral background & fluorescence and adjust the baseline to reveal subtle Raman features"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Auto-Baseline</span>
                </button>

                {baselineEnabled && (
                  <select
                    aria-label="Baseline mode"
                    value={baselineStrength}
                    onChange={(e) => onChangeBaselineStrength(e.target.value as BaselineStrength)}
                    className="px-2 py-1.5 rounded border border-slate-200 bg-white text-xs text-slate-700 focus:outline-none focus:border-blue-600 cursor-pointer"
                  >
                    <option value="auto">
                      {primaryTrace.autoBaselineProfile
                        ? `Auto (${primaryTrace.autoBaselineProfile})`
                        : 'Auto (Detected)'}
                    </option>
                    <option value="gentle">Gentle (λ=10⁶)</option>
                    <option value="standard">Standard (λ=10⁵)</option>
                    <option value="aggressive">Aggressive (λ=10⁴)</option>
                  </select>
                )}

                {/* Overlay Comparison Toggle */}
                <button
                  type="button"
                  onClick={() => onSetAllVisible(!allVisible && !isMultiOverlay)}
                  disabled={samples.length < 2}
                  aria-pressed={isMultiOverlay}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-xs font-medium whitespace-nowrap transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    isMultiOverlay
                      ? 'bg-blue-600 border-blue-600 text-white'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
                  }`}
                  title="Overlay two or more loaded WDF spectra on the same chart"
                >
                  <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{isMultiOverlay ? `Overlay (${traces.length})` : 'Overlay Mode'}</span>
                </button>

                {/* Auto-Offset Stacked Spectra Toggle */}
                <button
                  type="button"
                  onClick={handleToggleAutoOffset}
                  disabled={samples.length < 2}
                  aria-pressed={isAutoOffsetActive}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-xs font-medium whitespace-nowrap transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    isAutoOffsetActive
                      ? 'bg-blue-600 border-blue-600 text-white'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
                  }`}
                  title="Vertically stack multiple selected spectra along the Y-axis so individual Raman features do not overlap"
                >
                  <Rows3 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Auto-Offset</span>
                </button>
              </>
            )}

            {/* Interactive Peak Picking Toggle */}
            <button
              type="button"
              onClick={() => setPeakPickingMode((prev) => !prev)}
              aria-pressed={peakPickingMode}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                peakPickingMode
                  ? 'bg-blue-600 border-blue-600 text-white'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
              }`}
              title="Click on the spectrum to annotate specific Raman peaks with their exact X position and intensity"
            >
              <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {resolvedPickedPeaks.length > 0
                  ? `Peak Picking (${resolvedPickedPeaks.length})`
                  : 'Peak Picking'}
              </span>
            </button>

            {/* Data Arithmetic Modal Trigger */}
            {onCreateDerivedSample && (!isActiveGratingCalData || isMultiOverlay || showAllGratingTools) && (
              <button
                type="button"
                onClick={() => setArithmeticModalOpen(true)}
                disabled={samples.length === 0}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:border-slate-300 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                title="Apply mathematical expressions (+, −, ×, ÷) to 1 or 2 selected datasets"
              >
                <Calculator className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Data Arithmetic</span>
              </button>
            )}

            {/* Simplified GratingCalData Mode: reveal Raman processing tools on demand */}
            {!isMultiOverlay && isActiveGratingCalData && (
              <button
                type="button"
                data-testid="toggle-grating-more-tools"
                aria-expanded={showAllGratingTools}
                onClick={() => setShowAllGratingTools((prev) => !prev)}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded border text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  showAllGratingTools
                    ? 'bg-slate-100 border-slate-300 text-slate-800 hover:bg-slate-200/70'
                    : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
                title={
                  showAllGratingTools
                    ? 'Hide Raman processing tools to keep the GratingCalData toolbar focused'
                    : 'Show additional Raman processing tools (Noise, Baseline, Curve Fit, Overlay, Arithmetic)'
                }
              >
                <SlidersHorizontal className="w-3 h-3" aria-hidden="true" />
                <span>{showAllGratingTools ? 'Fewer tools' : 'More tools'}</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {peakPickingMode && (
              <label
                className="inline-flex items-center gap-1.5 text-xs text-slate-700 select-none cursor-pointer whitespace-nowrap"
                title="Automatically snap clicks to the highest local peak near the cursor"
              >
                <input
                  type="checkbox"
                  checked={snapToLocalPeak}
                  onChange={(e) => setSnapToLocalPeak(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span>Snap to peak</span>
              </label>
            )}

            {resolvedPickedPeaks.length > 0 && (
              <button
                type="button"
                onClick={clearVisiblePickedPeaks}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer whitespace-nowrap"
                title="Remove all manually annotated peaks from the current view"
              >
                <Trash2 className="w-3 h-3" aria-hidden="true" />
                <span>Clear Picks ({resolvedPickedPeaks.length})</span>
              </button>
            )}

            {(baselineEnabled || smoothEnabled) && !isMultiOverlay && (
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 select-none cursor-pointer whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={showFittedBaseline}
                  onChange={(e) => setShowFittedBaseline(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span>{baselineEnabled ? 'Show raw & baseline' : 'Show raw trace'}</span>
              </label>
            )}

            {(!isActiveGratingCalData || isMultiOverlay || showAllGratingTools) && (
              <>
                {/* Adaptive Curve Fit Toggle Switch (default ON) + Fit Method Selector */}
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={curveFitEnabled}
                    onClick={() => setCurveFitEnabled((prev) => !prev)}
                    className={`inline-flex items-center gap-2 px-2.5 py-1 rounded border text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      curveFitEnabled
                        ? 'bg-orange-50 border-orange-300 text-orange-900 hover:bg-orange-100/80'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
                    }`}
                    title="Toggle adaptive sub-pixel peak curve fit overlay"
                  >
                    <span
                      aria-hidden="true"
                      className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                        curveFitEnabled ? 'bg-orange-600' : 'bg-slate-300'
                      }`}
                    >
                      <span
                        className={`inline-block h-3 w-3 rounded-full bg-white shadow-xs transition-transform ${
                          curveFitEnabled ? 'translate-x-3.5' : 'translate-x-0.5'
                        }`}
                      />
                    </span>
                    <span>Curve Fit</span>
                  </button>

                  {curveFitEnabled && (
                    <select
                      aria-label="Curve fit method"
                      data-testid="curve-fit-method-select"
                      value={curveFitMethod}
                      onChange={(e) => setCurveFitMethod(e.target.value as CurveFitMethod)}
                      className="px-2 py-1 rounded border border-orange-200 bg-white text-xs text-slate-700 focus:outline-none focus:border-orange-500 cursor-pointer"
                      title="Select curve fitting model (Auto adapts to peak FWHM)"
                    >
                      {CURVE_FIT_METHOD_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <label
                  className="inline-flex items-center gap-1.5 text-xs text-slate-700 select-none cursor-pointer whitespace-nowrap"
                  title={
                    curveFitEnabled
                      ? 'Normalize discrete data and fitted curve relative to fitted peak crest (100%)'
                      : 'Normalize intensity to 0–100%'
                  }
                >
                  <input
                    type="checkbox"
                    checked={normalizeOverlay}
                    onChange={(e) => setNormalizeOverlay(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span>Normalize (%)</span>
                </label>

                <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 select-none cursor-pointer whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={showPeaks}
                    onChange={(e) => setShowPeaks(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span>Peak labels</span>
                </label>

                <label
                  className="inline-flex items-center gap-1.5 text-xs text-slate-700 select-none cursor-pointer whitespace-nowrap"
                  title="Show Full Width at Half Maximum (line width at half peak height) directly on the plot"
                >
                  <input
                    type="checkbox"
                    checked={showFwhm}
                    onChange={(e) => setShowFwhm(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span>FWHM</span>
                </label>
              </>
            )}

            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 select-none cursor-pointer whitespace-nowrap">
              <input
                type="checkbox"
                checked={sortAscending}
                onChange={(e) => setSortAscending(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span>Sort X ascending</span>
            </label>

            {onToggleFullscreen && (
              <button
                type="button"
                onClick={onToggleFullscreen}
                aria-pressed={isFullscreen}
                title={isFullscreen ? 'Exit Fullscreen (Esc)' : 'Expand chart to cover the entire application area'}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  isFullscreen
                    ? 'bg-slate-900 border-slate-900 text-white hover:bg-slate-800'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50 hover:border-slate-400'
                }`}
              >
                {isFullscreen ? (
                  <>
                    <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Exit Fullscreen</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Fullscreen</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {/* Extended Steel Toolbar (X1/X2 zoom bounds + Laser power & Scan time Y-axis normalization) */}
        {!isMultiOverlay && isActiveExtendedSteel && (
          <div
            data-testid="extended-steel-toolbar"
            className="px-3 py-1.5 rounded border border-slate-200 bg-slate-50/90 text-xs flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 whitespace-nowrap">
                <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600 shrink-0" aria-hidden="true" />
                <span>Extended Steel</span>
              </span>

              <div className="flex items-center gap-2">
                <label className="inline-flex items-center gap-1.5 text-slate-600 whitespace-nowrap">
                  <span className="font-medium text-slate-700">X1</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label="Extended Steel X1 start"
                    data-testid="extended-steel-x1"
                    value={extendedSteelX1Input}
                    onChange={(e) => {
                      const next = e.target.value;
                      setExtendedSteelX1Input(next);
                      applyExtendedSteelRangeInputs(next, extendedSteelX2Input, false);
                    }}
                    onBlur={() =>
                      applyExtendedSteelRangeInputs(extendedSteelX1Input, extendedSteelX2Input, true)
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        applyExtendedSteelRangeInputs(
                          extendedSteelX1Input,
                          extendedSteelX2Input,
                          true,
                        );
                      }
                    }}
                    className="w-20 px-2 py-0.5 rounded border border-slate-300 bg-white font-mono text-xs tabular-nums text-slate-900 focus:outline-none focus:border-blue-500"
                  />
                </label>

                <label className="inline-flex items-center gap-1.5 text-slate-600 whitespace-nowrap">
                  <span className="font-medium text-slate-700">X2</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label="Extended Steel X2 end"
                    data-testid="extended-steel-x2"
                    value={extendedSteelX2Input}
                    onChange={(e) => {
                      const next = e.target.value;
                      setExtendedSteelX2Input(next);
                      applyExtendedSteelRangeInputs(extendedSteelX1Input, next, false);
                    }}
                    onBlur={() =>
                      applyExtendedSteelRangeInputs(extendedSteelX1Input, extendedSteelX2Input, true)
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        applyExtendedSteelRangeInputs(
                          extendedSteelX1Input,
                          extendedSteelX2Input,
                          true,
                        );
                      }
                    }}
                    className="w-20 px-2 py-0.5 rounded border border-slate-300 bg-white font-mono text-xs tabular-nums text-slate-900 focus:outline-none focus:border-blue-500"
                  />
                </label>

                {primaryTrace.symbol && (
                  <span className="font-mono text-[11px] text-slate-500">{primaryTrace.symbol}</span>
                )}
              </div>

              <span className="hidden sm:inline-block h-4 w-px bg-slate-200" aria-hidden="true" />

              <label
                className={`inline-flex items-center gap-1.5 select-none whitespace-nowrap ${
                  extendedSteelScaling.laserPowerMw === null
                    ? 'text-slate-400 cursor-not-allowed'
                    : 'text-slate-700 cursor-pointer'
                }`}
                title={
                  extendedSteelScaling.laserPowerMw !== null
                    ? `Divide intensity by effective laser power (${Number(extendedSteelScaling.laserPowerMw.toFixed(2))} mW)`
                    : 'Laser power not recorded in this scan'
                }
              >
                <input
                  type="checkbox"
                  data-testid="extended-steel-div-power"
                  checked={divideByLaserPower && extendedSteelScaling.laserPowerMw !== null}
                  disabled={extendedSteelScaling.laserPowerMw === null}
                  onChange={(e) => setDivideByLaserPower(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 disabled:opacity-50"
                />
                <span>Divide by Laser power</span>
                {extendedSteelScaling.laserPowerMw !== null && (
                  <span className="font-mono text-[11px] tabular-nums text-slate-500">
                    ({Number(extendedSteelScaling.laserPowerMw.toFixed(2))} mW)
                  </span>
                )}
              </label>

              <label
                className={`inline-flex items-center gap-1.5 select-none whitespace-nowrap ${
                  extendedSteelScaling.scanTimeSec === null
                    ? 'text-slate-400 cursor-not-allowed'
                    : 'text-slate-700 cursor-pointer'
                }`}
                title={
                  extendedSteelScaling.scanTimeSec !== null
                    ? `Divide intensity by total scan time: exposure (${Number(((wdf.summary.exposureTimeMs ?? 0) / 1000).toFixed(3))} s) × accumulations (${Math.max(1, wdf.summary.accumulations || 1)}) = ${Number(extendedSteelScaling.scanTimeSec.toFixed(3))} s`
                    : 'Exposure time not recorded in this scan'
                }
              >
                <input
                  type="checkbox"
                  data-testid="extended-steel-div-time"
                  checked={divideByScanTime && extendedSteelScaling.scanTimeSec !== null}
                  disabled={extendedSteelScaling.scanTimeSec === null}
                  onChange={(e) => setDivideByScanTime(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 disabled:opacity-50"
                />
                <span>Divide by Scan time</span>
                {extendedSteelScaling.scanTimeSec !== null && (
                  <span className="font-mono text-[11px] tabular-nums text-slate-500">
                    ({Number(extendedSteelScaling.scanTimeSec.toFixed(2))} s)
                  </span>
                )}
              </label>
            </div>
          </div>
        )}

        {/* Grating Calibration Bar (shown when viewing an Arbitrary / pixel-axis WDF such as GratingCalData) */}
        {!isMultiOverlay && isActivePixelAxis && (
          <div
            data-testid="grating-cal-bar"
            className={`px-3 py-1.5 rounded border text-xs ${
              activeCalInfoFile
                ? 'bg-indigo-50/60 border-indigo-200 text-slate-800'
                : 'bg-amber-50/70 border-amber-200 text-amber-950'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
                <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 whitespace-nowrap">
                  <Ruler
                    className={`w-3.5 h-3.5 shrink-0 ${
                      activeCalInfoFile ? 'text-indigo-600' : 'text-amber-600'
                    }`}
                    aria-hidden="true"
                  />
                  <span>Grating X-Calibration</span>
                </span>

                {activeCalInfoFile ? (
                  <>
                    {effectiveCalParamSource === 'calInfo' && uploadedCalInfoFiles.length > 1 ? (
                      <select
                        aria-label="Select CalInfo calibration file"
                        value={activeCalInfoFile.id}
                        onChange={(e) =>
                          setCalInfoOverrideBySample((prev) => ({
                            ...prev,
                            [activeSampleId]: e.target.value,
                          }))
                        }
                        className="max-w-[210px] px-2 py-0.5 rounded border border-indigo-200 bg-white text-xs font-mono text-slate-800 focus:outline-none focus:border-indigo-500 cursor-pointer"
                      >
                        {uploadedCalInfoFiles.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.fileName}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span
                        data-testid="active-calinfo-name"
                        title={
                          effectiveCalParamSource === 'registry' && latestRegistryCandidate
                            ? latestRegistryCandidate.fileName
                            : activeCalInfoFile.fileName
                        }
                        className="max-w-[210px] truncate font-mono text-[11px] font-medium px-1.5 py-0.5 rounded bg-white border border-indigo-200 text-indigo-900"
                      >
                        {effectiveCalParamSource === 'registry' && latestRegistryCandidate
                          ? latestRegistryCandidate.fileName
                          : activeCalInfoFile.fileName}
                      </span>
                    )}

                    <span
                      data-testid="active-calinfo-summary"
                      className="font-mono text-[11px] tabular-nums text-slate-600 whitespace-nowrap"
                    >
                      {activeCalInfoFile.calInfo.grooveDensity} l/mm · Offset{' '}
                      {activeCalInfoFile.calInfo.zeroOffsetDeg.toFixed(6)}° · Angle{' '}
                      {activeCalInfoFile.calInfo.includedAngleDeg.toFixed(4)}° · F=
                      {activeCalInfoFile.calInfo.focalLengthMm.toFixed(2)} mm
                      {activeCalInfoFile.calInfo.rmsDeviation !== null
                        ? ` · RMS ${activeCalInfoFile.calInfo.rmsDeviation.toFixed(4)} cm⁻¹`
                        : ''}
                      {activeCalInfoFile.calInfo.weightedRmsDeviation != null
                        ? ` · W-RMS ${activeCalInfoFile.calInfo.weightedRmsDeviation.toFixed(4)} cm⁻¹`
                        : ''}
                    </span>

                    {activeGratingPosition?.isCalibratable && activeGratingPosition.centerWavenumberCm1 !== null ? (
                      <span
                        data-testid="active-calinfo-position"
                        className="font-mono text-[11px] tabular-nums text-indigo-900 font-medium whitespace-nowrap"
                      >
                        Centre: {activeGratingPosition.centerWavenumberCm1.toLocaleString(undefined, { maximumFractionDigits: 2 })} cm⁻¹ · Step:{' '}
                        {Math.round(activeGratingPosition.motorStep!).toLocaleString()}
                      </span>
                    ) : (
                      <span className="font-mono text-[11px] text-amber-800">
                        Spectrum #{spectrumIndex + 1} has no grating centre wavenumber (0 cm⁻¹) — showing native pixels
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-xs text-amber-900">
                    X-axis is uncalibrated ({activePixelNativeLabel}). Load a matching{' '}
                    <span className="font-mono">*_CalInfo.txt</span>,{' '}
                    <span className="font-mono">.reg/.rrg</span>, or{' '}
                    <span className="font-mono">.lns</span> file to convert to{' '}
                    <span className="font-mono font-semibold">Abs. cm⁻¹</span>.
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {canConvertPixelAxis && effectiveUnit === 'native' && (
                  <button
                    type="button"
                    data-testid="switch-to-abs-wn-btn"
                    onClick={() => onChangeTargetUnit('wavenumber')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors"
                  >
                    Convert to Abs. cm⁻¹
                  </button>
                )}
                {activeCalInfoFile && onDownloadCalInfo && (
                  <button
                    type="button"
                    data-testid="download-calinfo-bar-btn"
                    onClick={() => onDownloadCalInfo(activeCalInfoFile)}
                    title={`Download ${activeCalInfoFile.fileName} using currently selected calibration parameters`}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-indigo-200 bg-white hover:bg-indigo-50 text-indigo-800 text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors"
                  >
                    <Download className="w-3 h-3" aria-hidden="true" />
                    <span>Save CalInfo.txt</span>
                  </button>
                )}
                {onOpenCalInfoClick && (
                  <button
                    type="button"
                    data-testid="load-calinfo-btn"
                    onClick={onOpenCalInfoClick}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors ${
                      activeCalInfoFile
                        ? 'border-indigo-200 bg-white hover:bg-indigo-50 text-indigo-800'
                        : 'border-amber-300 bg-white hover:bg-amber-100/70 text-amber-950'
                    }`}
                  >
                    <Upload className="w-3 h-3" aria-hidden="true" />
                    <span>{uploadedCalInfoFile ? 'Load CalInfo' : 'Load CalInfo (.txt)'}</span>
                  </button>
                )}
                {!activeCalLinesFile && onOpenCalLinesClick && (
                  <button
                    type="button"
                    data-testid="load-lns-btn"
                    onClick={onOpenCalLinesClick}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-300 bg-white hover:bg-emerald-50 text-emerald-900 text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors"
                    title="Load a Renishaw .lns file to overlay expected emission peak positions and fit calibration models from scans"
                  >
                    <Crosshair className="w-3 h-3 text-emerald-700" aria-hidden="true" />
                    <span>Load .lns</span>
                  </button>
                )}
              </div>
            </div>

            {activeCalLinesFile && (
              <div
                data-testid="cal-lines-row"
                className={`mt-1.5 pt-1.5 border-t flex flex-wrap items-center justify-between gap-2 ${
                  activeCalInfoFile ? 'border-indigo-200/70' : 'border-amber-200/80'
                }`}
              >
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
                  <label className="inline-flex items-center gap-1.5 font-semibold text-slate-800 cursor-pointer select-none whitespace-nowrap">
                    <input
                      type="checkbox"
                      data-testid="toggle-lns-lines"
                      checked={showCalLines}
                      onChange={(e) => setShowCalLines(e.target.checked)}
                      className="accent-blue-600 rounded-xs cursor-pointer"
                    />
                    {!calLineDetectionSummary.tracked && (
                      <span
                        className="inline-block w-4 border-t-2 border-dotted border-green-800"
                        aria-hidden="true"
                      />
                    )}
                    <span>Expected Peaks (.lns)</span>
                  </label>

                  {calLinesFiles.length > 1 ? (
                    <select
                      aria-label="Select calibration lines (.lns) file"
                      data-testid="select-lns-file"
                      value={activeCalLinesFile.id}
                      onChange={(e) =>
                        setCalLinesOverrideBySample((prev) => ({
                          ...prev,
                          [activeSampleId]: e.target.value,
                        }))
                      }
                      className="max-w-[230px] px-2 py-0.5 rounded border border-emerald-300 bg-white text-xs font-mono text-emerald-950 focus:outline-none focus:border-emerald-600 cursor-pointer"
                    >
                      {calLinesFiles.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.fileName}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span
                      data-testid="active-lns-name"
                      title={activeCalLinesFile.fileName}
                      className="max-w-[220px] truncate font-mono text-[11px] font-medium px-1.5 py-0.5 rounded bg-white border border-slate-300 text-slate-800"
                    >
                      {activeCalLinesFile.fileName}
                    </span>
                  )}

                  {effectiveUnit === 'native' && !canConvertPixelAxis ? (
                    <span className="font-mono text-[11px] text-amber-800">
                      Load a matching *_CalInfo.txt to project .lns lines onto pixels
                    </span>
                  ) : (
                    <>
                      <span
                        data-testid="lns-in-view-count"
                        className={`font-mono text-[11px] tabular-nums whitespace-nowrap ${
                          projectedCalLines.length > 0 ? 'text-slate-700 font-medium' : 'text-slate-600'
                        }`}
                      >
                        {activeCalLinesFile.linesFile.lines.length === 0
                          ? `No active lines${
                              (activeCalLinesFile.disabledLineKeys?.length ?? 0) > 0
                                ? ` · ${activeCalLinesFile.disabledLineKeys!.length} disabled`
                                : ''
                            }`
                          : `${
                              showCalLines
                                ? `${projectedCalLines.length} / ${activeCalLinesFile.linesFile.lines.length} in scan`
                                : `${activeCalLinesFile.linesFile.lines.length} lines (hidden)`
                            } · ${activeCalLinesFile.linesFile.minWavenumberCm1.toFixed(0)}–${activeCalLinesFile.linesFile.maxWavenumberCm1.toFixed(0)} cm⁻¹${
                              (activeCalLinesFile.disabledLineKeys?.length ?? 0) > 0
                                ? ` · ${activeCalLinesFile.disabledLineKeys!.length} disabled`
                                : ''
                            }`}
                      </span>

                      {showCalLines && calLineDetectionSummary.tracked && (
                        <span
                          data-testid="lns-detection-summary"
                          className="inline-flex items-center gap-2.5 font-mono text-[11px] tabular-nums whitespace-nowrap"
                        >
                          <span className="inline-flex items-center gap-1 font-semibold text-blue-700">
                            <span
                              className="inline-block w-3.5 border-t-2 border-dotted border-blue-600"
                              aria-hidden="true"
                            />
                            <span>{calLineDetectionSummary.found} Found</span>
                          </span>
                          <span className="inline-flex items-center gap-1 font-semibold text-red-700">
                            <span
                              className="inline-block w-3.5 border-t-2 border-dotted border-red-600"
                              aria-hidden="true"
                            />
                            <span>{calLineDetectionSummary.missing} Missing</span>
                          </span>
                        </span>
                      )}
                    </>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {onSelectCalLinesFile && (
                    <button
                      type="button"
                      data-testid="edit-lns-lines-btn"
                      onClick={() => onSelectCalLinesFile(activeCalLinesFile.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors"
                      title="Open .lns file to enable or disable individual calibration lines"
                    >
                      <span>Edit Lines</span>
                    </button>
                  )}
                  {onOpenCalLinesClick && (
                    <button
                      type="button"
                      data-testid="load-lns-btn"
                      onClick={onOpenCalLinesClick}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-300 bg-white hover:bg-emerald-50 text-emerald-900 text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors"
                    >
                      <Upload className="w-3 h-3 text-emerald-700" aria-hidden="true" />
                      <span>Load .lns</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Peak Matching (.lns -> WDF Peaks) Search Range, Offset & Scale Factor Controls */}
            {activeCalLinesFile && (activePeakLineMatch || hasManualPeakMatchOverride) && (
              <div
                data-testid="lns-peak-match-controls"
                className={`mt-1.5 pt-1.5 border-t flex flex-wrap items-center justify-between gap-2 ${
                  activeCalInfoFile ? 'border-indigo-200/70' : 'border-amber-200/80'
                }`}
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <span className="text-[11px] font-semibold text-slate-700 whitespace-nowrap">
                    Peak Matching (.lns):
                  </span>

                  <label
                    className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 whitespace-nowrap"
                    title="Search range tolerance (±px) around each predicted .lns peak position"
                  >
                    <span className="font-medium text-slate-700">Search range</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label="Search range (px)"
                      data-testid="lns-search-range-input"
                      value={peakSearchRangeInput}
                      onChange={(e) => setPeakSearchRangeInput(e.target.value)}
                      onBlur={() => applyPeakMatchField('searchRangePx', peakSearchRangeInput)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          applyPeakMatchField('searchRangePx', peakSearchRangeInput);
                          (e.currentTarget as HTMLInputElement).blur();
                        }
                      }}
                      className="w-16 px-1.5 py-0.5 rounded border border-indigo-200 bg-white font-mono text-[11px] tabular-nums text-slate-900 focus:outline-none focus:border-indigo-500"
                    />
                    <span className="font-mono text-[10px] text-slate-500">±px</span>
                  </label>

                  <label
                    className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 whitespace-nowrap"
                    title="Wavenumber offset (cm⁻¹) applied to align .lns lines to peaks in this calibration file"
                  >
                    <span className="font-medium text-slate-700">Offset</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label="Offset (cm⁻¹)"
                      data-testid="lns-offset-input"
                      value={peakOffsetInput}
                      onChange={(e) => setPeakOffsetInput(e.target.value)}
                      onBlur={() => applyPeakMatchField('offsetCm1', peakOffsetInput)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          applyPeakMatchField('offsetCm1', peakOffsetInput);
                          (e.currentTarget as HTMLInputElement).blur();
                        }
                      }}
                      className="w-20 px-1.5 py-0.5 rounded border border-indigo-200 bg-white font-mono text-[11px] tabular-nums text-slate-900 focus:outline-none focus:border-indigo-500"
                    />
                    <span className="font-mono text-[10px] text-slate-500">cm⁻¹</span>
                  </label>

                  <label
                    className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 whitespace-nowrap"
                    title="Scale factor around sweep midpoint used to match .lns lines (<1 squashed, >1 stretched)"
                  >
                    <span className="font-medium text-slate-700">Scale factor</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label="Scale factor"
                      data-testid="lns-scale-factor-input"
                      value={peakScaleFactorInput}
                      onChange={(e) => setPeakScaleFactorInput(e.target.value)}
                      onBlur={() => applyPeakMatchField('scaleFactor', peakScaleFactorInput)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          applyPeakMatchField('scaleFactor', peakScaleFactorInput);
                          (e.currentTarget as HTMLInputElement).blur();
                        }
                      }}
                      className="w-20 px-1.5 py-0.5 rounded border border-indigo-200 bg-white font-mono text-[11px] tabular-nums text-slate-900 focus:outline-none focus:border-indigo-500"
                    />
                  </label>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {activePeakLineMatch && (
                    <span
                      data-testid="lns-peak-match-summary"
                      className="font-mono text-[11px] tabular-nums text-slate-600 whitespace-nowrap"
                    >
                      <strong className="font-semibold text-slate-800">
                        {activePeakLineMatch.matchedPeaks}
                      </strong>{' '}
                      matched ({activePeakLineMatch.scansUsed} scans) ·{' '}
                      <span
                        className={
                          hasManualPeakMatchOverride
                            ? 'text-amber-700 font-semibold'
                            : 'text-indigo-700 font-medium'
                        }
                      >
                        {hasManualPeakMatchOverride ? 'Manual' : 'Auto'}
                      </span>
                    </span>
                  )}
                  {hasManualPeakMatchOverride && (
                    <button
                      type="button"
                      data-testid="lns-peak-match-reset"
                      onClick={resetPeakMatchOverrides}
                      title="Reset Search range, Offset, and Scale factor back to automatic detection"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-indigo-200 bg-white hover:bg-indigo-50 text-[11px] font-medium text-indigo-800 cursor-pointer whitespace-nowrap transition-colors"
                    >
                      <RotateCcw className="w-3 h-3" aria-hidden="true" />
                      <span>Auto</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Main Spectrum Plot Card */}
      <div
        className={`bg-white border border-slate-200 rounded ${
          isFullscreen ? 'flex-1 flex flex-col min-h-0' : ''
        }`}
      >
        {/* Overlay Sample Selector Strip */}
        {isMultiOverlay && (
          <div className="px-4 py-2.5 bg-slate-50/90 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Overlaid Spectra
              </span>
              {visibleSamples.map((sample) => {
                const cleanSampleName = stripWdfExtension(sample.fileName);
                return (
                  <div
                    key={sample.id}
                    className="inline-flex items-center gap-1.5 text-xs text-slate-800 select-none"
                  >
                    <input
                      type="checkbox"
                      checked={sample.visible}
                      aria-label={`Overlay ${cleanSampleName}`}
                      onChange={() => onToggleSampleVisible(sample.id)}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                    />
                    <TraceColorPicker
                      color={sample.color}
                      fileName={cleanSampleName}
                      size="sm"
                      onChange={(newColor) => onChangeSampleColor(sample.id, newColor)}
                    />
                    <span
                      onClick={() => onToggleSampleVisible(sample.id)}
                      className="font-mono text-[11px] truncate max-w-[230px] cursor-pointer"
                      title={cleanSampleName}
                    >
                      {cleanSampleName}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Adaptive Curve Fit Readout Badge */}
        {curveFitEnabled && primaryCurveFit && (
          <div
            data-testid="curve-fit-badge"
            className="px-3 py-1.5 bg-orange-50/70 border-b border-orange-200/80 flex items-start justify-between gap-3 text-xs"
          >
            <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums text-slate-800">
              <span
                data-testid="curve-fit-model-label"
                className="inline-flex items-center gap-1.5 font-sans font-semibold text-orange-900"
              >
                <span
                  className="w-2.5 h-0.5 inline-block rounded-full"
                  style={{ backgroundColor: getCurveFitStrokeColor(primaryTrace.color) }}
                  aria-hidden="true"
                />
                <span>
                  {primaryCurveFit.fit.isFallback
                    ? `${primaryCurveFit.fit.modelLabel} (Fallback)`
                    : primaryCurveFit.fit.modelLabel}
                </span>
              </span>

              <span title="Fitted sub-pixel peak position in pixels and active X-axis unit">
                <span className="text-slate-500 mr-1">x_peak:</span>
                <strong className="font-semibold text-slate-900">
                  {primaryCurveFit.fit.xPeak.toFixed(2)} px
                </strong>
                <span className="text-slate-600 ml-1.5">
                  ({primaryCurveFit.xPeakCalibrated.toFixed(effectiveUnit === 'electronVolt' ? 4 : 2)}
                  {primaryTrace.symbol ? ` ${primaryTrace.symbol}` : ''})
                </span>
              </span>

              <span title="Fitted peak intensity at x_peak (crest equals 100% when normalized)">
                <span className="text-slate-500 mr-1">Peak Intensity:</span>
                <strong className="font-semibold text-slate-900">
                  {normalizeOverlay
                    ? `${primaryCurveFit.yPeakDisplay.toFixed(1)}%`
                    : `${primaryCurveFit.yPeakDisplay.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${wdf.header.spectralUnitsName.toLowerCase()}`}
                </strong>
              </span>

              <span title="Full Width at Half Maximum in detector pixels and calibrated X-axis units">
                <span className="text-slate-500 mr-1">FWHM:</span>
                <strong className="font-semibold text-orange-800">
                  {primaryCurveFit.fit.fwhm !== null
                    ? `${primaryCurveFit.fit.fwhm.toFixed(2)} px`
                    : '—'}
                </strong>
                {primaryCurveFit.fwhmCalibrated !== null && (
                  <span className="text-slate-600 ml-1.5">
                    ({primaryCurveFit.fwhmCalibrated.toFixed(effectiveUnit === 'electronVolt' ? 5 : 2)}
                    {primaryTrace.symbol ? ` ${primaryTrace.symbol}` : ''})
                  </span>
                )}
              </span>

              {primaryCurveFit.fit.wireFit && (
                <>
                  <span title="Mixed Pseudo-Voigt peak height above the fitted linear baseline">
                    <span className="text-slate-500 mr-1">Height:</span>
                    <strong className="font-semibold text-slate-900">
                      {primaryCurveFit.fit.wireFit.height.toLocaleString(undefined, { maximumFractionDigits: 1 })}
                    </strong>
                  </span>

                  <span title="Renishaw WiRE Mixed curve Gaussian percentage (remainder is Lorentzian)">
                    <span className="text-slate-500 mr-1">% Gaussian:</span>
                    <strong className="font-semibold text-slate-900" data-testid="wire-pct-gaussian">
                      {primaryCurveFit.fit.wireFit.percentGaussian.toFixed(1)}%
                    </strong>
                  </span>

                  <span title="Analytical integrated area of the fitted Mixed peak above baseline">
                    <span className="text-slate-500 mr-1">Area:</span>
                    <strong className="font-semibold text-slate-900" data-testid="wire-area">
                      {primaryCurveFit.fit.wireFit.area.toLocaleString(undefined, { maximumFractionDigits: 1 })}
                    </strong>
                  </span>

                  <span
                    title={`Floating linear baseline: Offset = ${primaryCurveFit.fit.wireFit.baselineOffset.toFixed(3)}, Slope = ${primaryCurveFit.fit.wireFit.baselineSlope.toFixed(5)} | R² = ${primaryCurveFit.fit.wireFit.rSquared.toFixed(5)} | ChiSq = ${primaryCurveFit.fit.wireFit.chiSq.toExponential(2)}`}
                    className="text-slate-600"
                  >
                    <span className="text-slate-500 mr-1">Baseline:</span>
                    <span>
                      {primaryCurveFit.fit.wireFit.baselineSlope >= 0 ? '+' : ''}
                      {primaryCurveFit.fit.wireFit.baselineSlope.toFixed(4)}x
                      {primaryCurveFit.fit.wireFit.baselineOffset >= 0 ? ' + ' : ' − '}
                      {Math.abs(primaryCurveFit.fit.wireFit.baselineOffset).toFixed(1)}
                    </span>
                  </span>
                </>
              )}
            </div>

            {primaryCurveFit.zoomMaxX > primaryCurveFit.zoomMinX && (
              <button
                type="button"
                onClick={() => {
                  setZoomRange([primaryCurveFit.zoomMinX, primaryCurveFit.zoomMaxX]);
                  setYZoomRange(null);
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-orange-300 bg-white/90 hover:bg-orange-100/70 text-[11px] font-sans font-medium text-orange-900 cursor-pointer whitespace-nowrap transition-colors"
                title="Zoom X-axis onto the fitted peak region to inspect sub-pixel alignment to baseline"
              >
                <ZoomIn className="w-3 h-3" aria-hidden="true" />
                <span>Zoom to Fit</span>
              </button>
            )}
          </div>
        )}

        {/* Live Crosshair Readout Bar */}
        <div className="px-3 py-1.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="font-mono tabular-nums text-slate-700 flex flex-wrap items-center gap-x-5 gap-y-1">
            {peakPickingMode && hoverPickCandidate ? (
              <>
                <span className="font-sans font-medium text-blue-700">Click to annotate:</span>
                <span>
                  <span className="text-slate-500 mr-1.5">{primaryTrace.label}:</span>
                  <strong className="font-semibold text-slate-900">
                    {hoverPickCandidate.point.x.toFixed(effectiveUnit === 'electronVolt' ? 4 : 2)}{' '}
                    {primaryTrace.symbol}
                  </strong>
                </span>
                <span>
                  <span className="text-slate-500 mr-1.5">
                    {baselineEnabled ? 'Corrected:' : 'Intensity:'}
                  </span>
                  <strong className="font-semibold text-slate-900">
                    {normalizeOverlay
                      ? `${hoverPickCandidate.point.y.toFixed(1)}%`
                      : `${hoverPickCandidate.point.y.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${wdf.header.spectralUnitsName.toLowerCase()}`}
                  </strong>
                </span>
                {isMultiOverlay && (
                  <span className="inline-flex items-center gap-1.5 text-slate-600">
                    <span
                      className="w-2 h-2 rounded-xs shrink-0 inline-block"
                      style={{ backgroundColor: hoverPickCandidate.trace.color }}
                    />
                    <span className="truncate max-w-[140px]">{hoverPickCandidate.trace.fileName}</span>
                  </span>
                )}
              </>
            ) : hoveredMatches.length > 0 ? (
              isMultiOverlay ? (
                <>
                  <span className="text-slate-500">
                    {primaryTrace.label}:{' '}
                    <strong className="font-semibold text-slate-900">
                      {hoverDataX?.toFixed(2)} {primaryTrace.symbol}
                    </strong>
                  </span>
                  {hoveredMatches.map(({ trace, point }) => (
                    <span key={trace.id} className="inline-flex items-center gap-1.5">
                      <span
                        className="w-2 h-2 rounded-xs shrink-0 inline-block"
                        style={{ backgroundColor: trace.color }}
                      />
                      <span className="text-slate-500 truncate max-w-[140px]">{trace.fileName}:</span>
                      <strong className="font-semibold text-slate-900">
                        {normalizeOverlay
                          ? `${point.y.toFixed(1)}%`
                          : point.y.toLocaleString(undefined, { maximumFractionDigits: 1 })}
                      </strong>
                    </span>
                  ))}
                </>
              ) : (
                <>
                  <span>
                    <span className="text-slate-500 mr-1.5">{primaryTrace.label}:</span>
                    <strong className="font-semibold text-slate-900">
                      {hoveredMatches[0].point.x.toFixed(2)} {primaryTrace.symbol}
                    </strong>
                  </span>
                  <span>
                    <span className="text-slate-500 mr-1.5">
                      {baselineEnabled ? 'Corrected:' : smoothEnabled ? 'Smoothed:' : 'Intensity:'}
                    </span>
                    <strong className="font-semibold text-slate-900">
                      {normalizeOverlay
                        ? `${hoveredMatches[0].point.y.toFixed(1)}%`
                        : `${hoveredMatches[0].point.y.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${wdf.header.spectralUnitsName.toLowerCase()}`}
                    </strong>
                  </span>
                  {smoothEnabled && !baselineEnabled && (
                    <span className="text-slate-500">
                      Raw:{' '}
                      <span className="text-slate-700 font-medium">
                        {hoveredMatches[0].point.rawY.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                      </span>
                    </span>
                  )}
                  {baselineEnabled && (
                    <span className="text-slate-500">
                      Baseline:{' '}
                      <span className="text-amber-700 font-medium">
                        {hoveredMatches[0].point.baselineY.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                      </span>
                    </span>
                  )}
                  <span className="text-slate-500">Pixel #{hoveredMatches[0].point.origIdx}</span>
                </>
              )
            ) : peakPickingMode ? (
              <span className="text-blue-700 font-sans font-medium">
                Peak Picking active · Click anywhere on the spectrum to annotate a peak · Click a label to remove · Drag to zoom
              </span>
            ) : (
              <span className="text-slate-500">
                Hover plot to inspect exact coordinates · Drag across plot to zoom X &amp; Y (snaps to axis edges)
              </span>
            )}
          </div>

          <div className="flex items-center gap-4 text-[11px] font-mono">
            {(baselineEnabled || smoothEnabled) && !isMultiOverlay && showFittedBaseline && (
              <div className="flex items-center gap-3 text-slate-600">
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-0.5 inline-block" style={{ backgroundColor: primaryTrace.color }} />
                  <span>{baselineEnabled ? 'Corrected' : 'Smoothed'}</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-0.5 bg-slate-400 inline-block" />
                  <span>Raw</span>
                </span>
                {baselineEnabled && (
                  <span className="inline-flex items-center gap-1">
                    <span className="w-3 h-0.5 border-t border-dashed border-amber-600 inline-block" />
                    <span>AsLS Baseline</span>
                  </span>
                )}
              </div>
            )}
            {(zoomRange || yZoomRange) && (
              <span data-testid="spectrum-zoom-readout" className="tabular-nums text-blue-600">
                {zoomRange
                  ? `X: ${viewDomain.xMin.toFixed(1)}–${viewDomain.xMax.toFixed(1)} ${primaryTrace.symbol}`
                  : null}
                {zoomRange && yZoomRange ? ' · ' : null}
                {yZoomRange
                  ? `Y: ${formatTick(viewDomain.yMin, yStep)}–${formatTick(viewDomain.yMax, yStep)}`
                  : null}
              </span>
            )}
          </div>
        </div>

        {/* SVG Raman Plot */}
        <div
          className={
            isFullscreen
              ? 'flex-1 min-h-0 p-1 flex flex-col'
              : 'p-1'
          }
        >
          <div
            ref={plotAreaRef}
            className={
              isFullscreen
                ? 'relative flex-1 min-h-0 w-full overflow-hidden'
                : 'relative w-full'
            }
          >
            {(zoomRange || yZoomRange) && (
              <button
                type="button"
                data-floating-reset-zoom="true"
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setZoomRange(null);
                  setYZoomRange(null);
                }}
                style={{ top: margin.top + 8, right: margin.right + 10 }}
                className="absolute z-10 inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-300 bg-white/95 hover:bg-slate-50 text-xs font-medium text-slate-700 shadow-xs cursor-pointer whitespace-nowrap transition-colors"
                title="Reset X and Y zoom to full spectral range"
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                <span>Reset Zoom</span>
              </button>
            )}

            <svg
              ref={svgRef}
              width={isFullscreen ? undefined : chartWidth}
              height={isFullscreen ? undefined : chartHeight}
              viewBox={`0 0 ${chartWidth} ${chartHeight}`}
              preserveAspectRatio="none"
              className={
                isFullscreen
                  ? 'absolute inset-0 w-full h-full select-none cursor-crosshair block'
                  : 'w-full h-auto select-none cursor-crosshair block'
              }
              role="img"
              aria-label={
                isMultiOverlay
                  ? `Overlaid Raman spectra plot comparing ${traces.length} files`
                  : `Raman spectrum plot of ${primaryTrace.title || displayFileName}`
              }
              onPointerMove={handlePointerMove}
              onPointerDown={handlePointerDown}
              onPointerUp={handlePointerUp}
              onPointerCancel={() => setDragSelection(null)}
              onPointerLeave={(e) => {
                setHoverDataX(null);
                setHoverSvgY(null);
                if (e.buttons === 0) {
                  setDragSelection(null);
                }
              }}
            >
              <defs>
                <linearGradient id="spectrumFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={primaryTrace.color} stopOpacity="0.14" />
                  <stop offset="100%" stopColor={primaryTrace.color} stopOpacity="0.01" />
                </linearGradient>
                <clipPath id="plotClip">
                  <rect x={margin.left} y={margin.top} width={plotW} height={plotH} />
                </clipPath>
              </defs>

              {/* Plot Background */}
              <rect
                x={margin.left}
                y={margin.top}
                width={plotW}
                height={plotH}
                fill="#FFFFFF"
                stroke="#E2E8F0"
                strokeWidth="1"
              />

              {/* Horizontal Gridlines & Y Ticks */}
              {yTicks.map((tick) => {
                const py = mapY(tick);
                if (py < margin.top - 1 || py > margin.top + plotH + 1) return null;
                return (
                  <g key={`y-${tick}`}>
                    <line
                      x1={margin.left}
                      y1={py}
                      x2={margin.left + plotW}
                      y2={py}
                      stroke="#F1F5F9"
                      strokeWidth="1"
                    />
                    <line
                      x1={margin.left - 4}
                      y1={py}
                      x2={margin.left}
                      y2={py}
                      stroke="#94A3B8"
                      strokeWidth="1"
                    />
                    <text
                      x={margin.left - 7}
                      y={py + 3.5}
                      textAnchor="end"
                      fontSize="11"
                      fontFamily="var(--font-mono)"
                      fill="#475569"
                    >
                      {formatTick(tick, yStep)}
                    </text>
                  </g>
                );
              })}

              {/* Vertical Gridlines & X Ticks */}
              {xTicks.map((tick) => {
                const px = mapX(tick);
                if (px < margin.left - 1 || px > margin.left + plotW + 1) return null;
                const nearRightEdge = px > margin.left + plotW - 24;
                const nearLeftEdge = px < margin.left + 24;
                const textAnchor = nearRightEdge ? 'end' : nearLeftEdge ? 'start' : 'middle';
                const textX = nearRightEdge
                  ? Math.min(px, margin.left + plotW)
                  : nearLeftEdge
                    ? Math.max(px, margin.left)
                    : px;
                return (
                  <g key={`x-${tick}`}>
                    <line
                      x1={px}
                      y1={margin.top}
                      x2={px}
                      y2={margin.top + plotH}
                      stroke="#F1F5F9"
                      strokeWidth="1"
                    />
                    <line
                      x1={px}
                      y1={margin.top + plotH}
                      x2={px}
                      y2={margin.top + plotH + 4}
                      stroke="#94A3B8"
                      strokeWidth="1"
                    />
                    <text
                      x={textX}
                      y={margin.top + plotH + 16}
                      textAnchor={textAnchor}
                      fontSize="11"
                      fontFamily="var(--font-mono)"
                      fill="#475569"
                    >
                      {formatTick(tick, xStep)}
                    </text>
                  </g>
                );
              })}

              {/* Clipped Data Layer */}
              <g clipPath="url(#plotClip)">
                {/* Shaded Integration Window (when viewing a multi-scan MAP / Area Under Curve) */}
                {shadedIntegrationRange && (() => {
                  const xLeft = mapX(shadedIntegrationRange.lo);
                  const xRight = mapX(shadedIntegrationRange.hi);
                  const boxX = Math.min(xLeft, xRight);
                  const boxW = Math.max(1, Math.abs(xRight - xLeft));
                  return (
                    <g data-testid="integration-window-band" pointerEvents="none">
                      <rect
                        x={boxX}
                        y={margin.top}
                        width={boxW}
                        height={plotH}
                        fill="#2563EB"
                        fillOpacity="0.07"
                      />
                      <line
                        x1={xLeft}
                        y1={margin.top}
                        x2={xLeft}
                        y2={margin.top + plotH}
                        stroke="#2563EB"
                        strokeOpacity="0.45"
                        strokeWidth="1"
                        strokeDasharray="4 3"
                      />
                      <line
                        x1={xRight}
                        y1={margin.top}
                        x2={xRight}
                        y2={margin.top + plotH}
                        stroke="#2563EB"
                        strokeOpacity="0.45"
                        strokeWidth="1"
                        strokeDasharray="4 3"
                      />
                      {(() => {
                        const labelText = `Map: ${shadedIntegrationRange.label}`;
                        const approxW = labelText.length * 6.2 + 8;
                        const fitsRight = boxX + boxW + 6 + approxW <= margin.left + plotW - 4;
                        const fitsLeft = boxX - 6 - approxW >= margin.left + 4;
                        const labelX = fitsRight
                          ? boxX + boxW + 6
                          : fitsLeft
                            ? boxX - 6
                            : boxX + boxW / 2;
                        const anchor = fitsRight ? 'start' : fitsLeft ? 'end' : 'middle';
                        const labelY =
                          projectedCalLines.length > 0
                            ? margin.top + plotH - 8
                            : fitsRight || fitsLeft
                              ? margin.top + 14
                              : margin.top + plotH - 6;
                        return (
                          <text
                            x={labelX}
                            y={labelY}
                            textAnchor={anchor}
                            fontSize="10"
                            fontFamily="var(--font-mono)"
                            fontWeight="500"
                            fill="#1D4ED8"
                            stroke="#FFFFFF"
                            strokeWidth="3"
                            paintOrder="stroke"
                          >
                            {labelText}
                          </text>
                        );
                      })()}
                    </g>
                  );
                })()}

                {/* Expected Calibration Peak Lines (.lns) — Blue (Found), Red (Missing), or Dark Green (Untracked) dotted vertical lines */}
                {projectedCalLines.length > 0 && (() => {
                  const rowLastRight = [-Infinity, -Infinity, -Infinity];
                  const items = projectedCalLines
                    .map((line) => ({ line, px: mapX(line.displayX) }))
                    .sort((a, b) => a.px - b.px);
                  const rowPitch = calLineDetectionSummary.tracked ? 23 : 12;

                  return (
                    <g data-testid="lns-expected-lines-layer">
                      {items.map(({ line, px }, idx) => {
                        const isFound = line.detectionStatus === 'found';
                        const isMissing = line.detectionStatus === 'missing';
                        const strokeColor = isFound
                          ? '#2563EB'
                          : isMissing
                            ? '#DC2626'
                            : '#166534';
                        const textColor = isFound
                          ? '#1D4ED8'
                          : isMissing
                            ? '#B91C1C'
                            : '#14532D';
                        const statusText = isFound ? 'Found' : isMissing ? 'Missing' : null;

                        const labelText =
                          effectiveUnit === 'ramanShift'
                            ? line.displayX.toFixed(1)
                            : line.wavenumberCm1.toFixed(1);
                        const widestChars = Math.max(labelText.length, statusText ? statusText.length : 0);
                        const halfW = Math.max(24, widestChars * 3.2);
                        const labelX = Math.min(
                          Math.max(px, margin.left + halfW + 2),
                          margin.left + plotW - halfW - 2,
                        );

                        let rowIdx = -1;
                        for (let r = 0; r < rowLastRight.length; r++) {
                          if (labelX - halfW >= rowLastRight[r] + 4) {
                            rowIdx = r;
                            rowLastRight[r] = labelX + halfW;
                            break;
                          }
                        }

                        const labelY = margin.top + 11 + (rowIdx >= 0 ? rowIdx * rowPitch : 0);
                        const stepNum =
                          line.matchedErrorRow?.step ??
                          (activeGratingPosition?.motorStep !== null && activeGratingPosition?.motorStep !== undefined
                            ? Math.round(activeGratingPosition.motorStep)
                            : null);

                        const posSummary =
                          effectiveUnit === 'ramanShift'
                            ? `${line.displayX.toFixed(2)} cm⁻¹ Raman Shift (${line.wavenumberCm1.toFixed(2)} Abs. cm⁻¹)`
                            : `${line.wavenumberCm1.toFixed(2)} cm⁻¹`;

                        let tooltipText: string;
                        if (isFound && line.matchedErrorRow) {
                          const errSign = line.matchedErrorRow.errorCm1 >= 0 ? '+' : '';
                          tooltipText = `Found at step ${line.matchedErrorRow.step}: ${posSummary} (Pixel ${line.matchedErrorRow.pixel.toFixed(2)}, Error ${errSign}${line.matchedErrorRow.errorCm1.toFixed(3)} cm⁻¹)`;
                        } else if (isMissing) {
                          tooltipText =
                            stepNum !== null
                              ? `Missing in CalInfo at step ${stepNum}: expected ${posSummary}`
                              : `Missing in CalInfo: expected ${posSummary}`;
                          if (line.expectedIntensity !== null) {
                            tooltipText += ` (Expected intensity: ${line.expectedIntensity.toLocaleString()})`;
                          }
                        } else {
                          tooltipText =
                            line.expectedIntensity !== null
                              ? `Expected .lns peak: ${posSummary} (Expected intensity: ${line.expectedIntensity.toLocaleString()})`
                              : `Expected .lns peak: ${posSummary}`;
                        }

                        return (
                          <g
                            key={`lns-${line.wavenumberCm1}-${idx}`}
                            data-lns-line={line.wavenumberCm1.toFixed(2)}
                            data-lns-status={line.detectionStatus}
                          >
                            <title>{tooltipText}</title>
                            <line
                              x1={px}
                              y1={margin.top}
                              x2={px}
                              y2={margin.top + plotH}
                              stroke={strokeColor}
                              strokeWidth={isFound || isMissing ? '1.6' : '1.5'}
                              strokeDasharray="2 3"
                              strokeOpacity="0.92"
                            />
                            {rowIdx >= 0 && (
                              <text
                                x={labelX}
                                y={labelY}
                                textAnchor="middle"
                                fontSize="9.5"
                                fontFamily="var(--font-mono)"
                                fontWeight="600"
                                fill={textColor}
                                stroke="#FFFFFF"
                                strokeWidth="3"
                                paintOrder="stroke"
                              >
                                <tspan x={labelX} dy="0">
                                  {labelText}
                                </tspan>
                                {statusText && (
                                  <tspan x={labelX} dy="10" fontSize="8.8" fontWeight="700">
                                    {statusText}
                                  </tspan>
                                )}
                              </text>
                            )}
                          </g>
                        );
                      })}
                    </g>
                  );
                })()}

                {/* Zero reference line when baseline correction is active */}
                {baselineEnabled && viewDomain.yMin < 0 && viewDomain.yMax > 0 && (
                  <line
                    x1={margin.left}
                    y1={mapY(0)}
                    x2={margin.left + plotW}
                    y2={mapY(0)}
                    stroke="#CBD5E1"
                    strokeWidth="1"
                  />
                )}

                {/* Stacked Lane Baseline Guides & Inline Labels (Auto-Offset mode) */}
                {isAutoOffsetActive &&
                  traces.map((tr) => {
                    const guideY = traceBaselineGuides.get(tr.id);
                    if (guideY === undefined) return null;
                    const py = mapY(guideY);
                    const xSpan = Math.max(1e-9, viewDomain.xMax - viewDomain.xMin);
                    const leftGap = Math.max(0, tr.minX - viewDomain.xMin) / xSpan;
                    const rightGap = Math.max(0, viewDomain.xMax - tr.maxX) / xSpan;
                    let placeOnLeft = leftGap > rightGap + 0.03;
                    if (Math.abs(leftGap - rightGap) <= 0.03) {
                      const leftCut = viewDomain.xMin + xSpan * 0.25;
                      const rightCut = viewDomain.xMax - xSpan * 0.25;
                      let leftPeak = -Infinity;
                      let rightPeak = -Infinity;
                      for (let i = 0; i < tr.points.length; i++) {
                        const pt = tr.points[i];
                        if (pt.x >= viewDomain.xMin && pt.x <= leftCut && pt.y > leftPeak) leftPeak = pt.y;
                        if (pt.x >= rightCut && pt.x <= viewDomain.xMax && pt.y > rightPeak) rightPeak = pt.y;
                      }
                      placeOnLeft = leftPeak < rightPeak;
                    }
                    return (
                      <g key={`offset-lane-${tr.id}`} data-offset-lane={tr.id} pointerEvents="none">
                        <line
                          x1={margin.left}
                          y1={py}
                          x2={margin.left + plotW}
                          y2={py}
                          stroke={tr.color}
                          strokeWidth="1"
                          strokeOpacity="0.22"
                          strokeDasharray="4 4"
                        />
                        <text
                          x={placeOnLeft ? margin.left + 8 : margin.left + plotW - 8}
                          y={Math.max(margin.top + 12, py - 5)}
                          textAnchor={placeOnLeft ? 'start' : 'end'}
                          fontSize="10"
                          fontFamily="var(--font-mono)"
                          fontWeight="600"
                          fill={tr.color}
                          stroke="#FFFFFF"
                          strokeWidth="3"
                          paintOrder="stroke"
                        >
                          {tr.fileName}
                        </text>
                      </g>
                    );
                  })}

                {/* Traces */}
                {tracePaths.map(({ trace, mainD, rawD, baseD, areaD, fitD, fitOverlay, fwhmOverlay, yOffset }) => (
                  <g key={trace.id} data-trace-id={trace.id}>
                    {rawD && (
                      <path
                        d={rawD}
                        fill="none"
                        stroke="#94A3B8"
                        strokeWidth="1.2"
                        strokeOpacity="0.7"
                        strokeLinejoin="round"
                      />
                    )}
                    {baseD && (
                      <path
                        d={baseD}
                        fill="none"
                        stroke="#D97706"
                        strokeWidth="1.5"
                        strokeDasharray="5 3"
                        strokeLinejoin="round"
                      />
                    )}
                    {areaD && <path d={areaD} fill="url(#spectrumFill)" />}
                    {mainD && (
                      <path
                        d={mainD}
                        fill="none"
                        stroke={trace.color}
                        strokeWidth={isMultiOverlay ? '1.6' : '1.5'}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                    )}

                    {/* Adaptive Curve Fit Overlay & Sub-Pixel Peak Marker */}
                    {curveFitEnabled && fitOverlay && (
                      <g data-curve-fit-group={trace.id}>
                        <title>
                          {`${fitOverlay.fit.fit.modelLabel} (${trace.fileName}): x_peak = ${fitOverlay.fit.fit.xPeak.toFixed(2)} px (${fitOverlay.fit.xPeakCalibrated.toFixed(effectiveUnit === 'electronVolt' ? 4 : 2)}${trace.symbol ? ` ${trace.symbol}` : ''}), Intensity = ${
                            normalizeOverlay
                              ? `${fitOverlay.fit.yPeakDisplay.toFixed(1)}%`
                              : fitOverlay.fit.yPeakDisplay.toLocaleString(undefined, { maximumFractionDigits: 1 })
                          }, FWHM = ${
                            fitOverlay.fit.fit.fwhm !== null
                              ? `${fitOverlay.fit.fit.fwhm.toFixed(2)} px${
                                  fitOverlay.fit.fwhmCalibrated !== null
                                    ? ` (${fitOverlay.fit.fwhmCalibrated.toFixed(effectiveUnit === 'electronVolt' ? 5 : 2)}${trace.symbol ? ` ${trace.symbol}` : ''})`
                                    : ''
                                }`
                              : 'fallback'
                          }`}
                        </title>

                        {/* Vertical dashed peak center marker at xPeak */}
                        <line
                          data-curve-fit-marker={trace.id}
                          x1={fitOverlay.markerX}
                          y1={margin.top}
                          x2={fitOverlay.markerX}
                          y2={margin.top + plotH}
                          stroke={fitOverlay.color}
                          strokeWidth="1.25"
                          strokeOpacity="0.78"
                          strokeDasharray="4 3"
                          pointerEvents="none"
                        />

                        {/* Renishaw WiRE floating linear baseline under the fitted peak */}
                        {fitOverlay.wireBaselineCoords && (
                          <line
                            data-curve-fit-wire-baseline={trace.id}
                            x1={fitOverlay.wireBaselineCoords.x1}
                            y1={fitOverlay.wireBaselineCoords.y1}
                            x2={fitOverlay.wireBaselineCoords.x2}
                            y2={fitOverlay.wireBaselineCoords.y2}
                            stroke="#2563EB"
                            strokeWidth="1.25"
                            strokeOpacity="0.8"
                            strokeDasharray="5 3"
                            pointerEvents="none"
                          />
                        )}

                        {/* Discrete fit-window pixel sample dots when zoomed close enough to distinguish pixels */}
                        {fitOverlay.showWindowDots &&
                          fitOverlay.fit.windowPoints.map((wp) => (
                            <circle
                              key={`fit-px-${wp.pixel}`}
                              cx={mapX(wp.x)}
                              cy={mapY(wp.y + yOffset)}
                              r="3"
                              fill="#FFFFFF"
                              stroke={trace.color}
                              strokeWidth="1.5"
                              pointerEvents="none"
                            />
                          ))}

                        {/* Smooth 0.05-pixel sampled fitted curve spanning down to baseline */}
                        {fitD && (
                          <path
                            data-curve-fit-path={trace.id}
                            d={fitD}
                            fill="none"
                            stroke={fitOverlay.color}
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            pointerEvents="none"
                          />
                        )}

                        {/* Sub-pixel peak crest crosshair marker at (xPeak, yPeak) */}
                        <line
                          x1={fitOverlay.markerX - 6}
                          y1={fitOverlay.apexY}
                          x2={fitOverlay.markerX + 6}
                          y2={fitOverlay.apexY}
                          stroke={fitOverlay.color}
                          strokeWidth="1.5"
                          pointerEvents="none"
                        />
                        <circle
                          cx={fitOverlay.markerX}
                          cy={fitOverlay.apexY}
                          r="3.5"
                          fill={fitOverlay.color}
                          stroke="#FFFFFF"
                          strokeWidth="1.4"
                        />
                      </g>
                    )}

                    {/* FWHM (Half-Peak Width) Measurement Overlay */}
                    {fwhmOverlay && (
                      <g data-fwhm-overlay={trace.id} pointerEvents="none">
                        <title>
                          {`${trace.fileName} FWHM = ${fwhmOverlay.fwhmPx.toFixed(2)} px${
                            !trace.isCcdFwhmScan
                              ? ` (${fwhmOverlay.fwhmCal.toFixed(effectiveUnit === 'electronVolt' ? 4 : 2)}${trace.symbol ? ` ${trace.symbol}` : ''})`
                              : fwhmOverlay.isPass !== null
                                ? ` · Target < ${CCD_FWHM_TARGET.toFixed(1)} (${fwhmOverlay.isPass ? 'Pass' : 'Fail'})`
                                : ''
                          } · Half-height span [${fwhmOverlay.xLeftCal.toFixed(2)}, ${fwhmOverlay.xRightCal.toFixed(2)}]`}
                        </title>

                        {/* Leader line from half-height bracket to callout pill */}
                        <line
                          x1={
                            fwhmOverlay.placeRight
                              ? fwhmOverlay.x2Px + (fwhmOverlay.x2Px - fwhmOverlay.x1Px < 24 ? 8 : 0)
                              : fwhmOverlay.x1Px - (fwhmOverlay.x2Px - fwhmOverlay.x1Px < 24 ? 8 : 0)
                          }
                          y1={fwhmOverlay.placeRight ? fwhmOverlay.y2Px : fwhmOverlay.y1Px}
                          x2={fwhmOverlay.placeRight ? fwhmOverlay.boxX : fwhmOverlay.boxX + fwhmOverlay.boxW}
                          y2={fwhmOverlay.boxY + fwhmOverlay.boxH * 0.5}
                          stroke={fwhmOverlay.stroke}
                          strokeWidth="1"
                          strokeDasharray="2.5 2"
                          strokeOpacity="0.8"
                        />

                        {/* Left and right end-cap vertical ticks */}
                        <line
                          x1={fwhmOverlay.x1Px}
                          y1={fwhmOverlay.y1Px - 5}
                          x2={fwhmOverlay.x1Px}
                          y2={fwhmOverlay.y1Px + 5}
                          stroke={fwhmOverlay.stroke}
                          strokeWidth="1.6"
                        />
                        <line
                          x1={fwhmOverlay.x2Px}
                          y1={fwhmOverlay.y2Px - 5}
                          x2={fwhmOverlay.x2Px}
                          y2={fwhmOverlay.y2Px + 5}
                          stroke={fwhmOverlay.stroke}
                          strokeWidth="1.6"
                        />

                        {/* Half-peak width connecting bar */}
                        <line
                          x1={fwhmOverlay.x1Px}
                          y1={fwhmOverlay.y1Px}
                          x2={fwhmOverlay.x2Px}
                          y2={fwhmOverlay.y2Px}
                          stroke={fwhmOverlay.stroke}
                          strokeWidth="2.2"
                        />

                        {/* Crisp white-haloed endpoint dots at exact half-peak crossings */}
                        <circle
                          cx={fwhmOverlay.x1Px}
                          cy={fwhmOverlay.y1Px}
                          r="2.6"
                          fill={fwhmOverlay.stroke}
                          stroke="#FFFFFF"
                          strokeWidth="1.1"
                        />
                        <circle
                          cx={fwhmOverlay.x2Px}
                          cy={fwhmOverlay.y2Px}
                          r="2.6"
                          fill={fwhmOverlay.stroke}
                          stroke="#FFFFFF"
                          strokeWidth="1.1"
                        />

                        {/* Subtle inward caliper arrows when span is narrow on zoomed-out view */}
                        {fwhmOverlay.x2Px - fwhmOverlay.x1Px < 24 && (
                          <>
                            <path
                              d={`M${fwhmOverlay.x1Px - 7},${fwhmOverlay.y1Px} L${fwhmOverlay.x1Px - 1.5},${fwhmOverlay.y1Px} M${fwhmOverlay.x1Px - 4},${fwhmOverlay.y1Px - 2.5} L${fwhmOverlay.x1Px - 1.5},${fwhmOverlay.y1Px} L${fwhmOverlay.x1Px - 4},${fwhmOverlay.y1Px + 2.5}`}
                              fill="none"
                              stroke={fwhmOverlay.stroke}
                              strokeWidth="1.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                            <path
                              d={`M${fwhmOverlay.x2Px + 7},${fwhmOverlay.y2Px} L${fwhmOverlay.x2Px + 1.5},${fwhmOverlay.y2Px} M${fwhmOverlay.x2Px + 4},${fwhmOverlay.y2Px - 2.5} L${fwhmOverlay.x2Px + 1.5},${fwhmOverlay.y2Px} L${fwhmOverlay.x2Px + 4},${fwhmOverlay.y2Px + 2.5}`}
                              fill="none"
                              stroke={fwhmOverlay.stroke}
                              strokeWidth="1.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </>
                        )}

                        {/* Callout badge showing FWHM value */}
                        <rect
                          x={fwhmOverlay.boxX}
                          y={fwhmOverlay.boxY}
                          width={fwhmOverlay.boxW}
                          height={fwhmOverlay.boxH}
                          rx="3"
                          fill={fwhmOverlay.bg}
                          stroke={fwhmOverlay.border}
                          strokeWidth="1"
                        />
                        <text
                          x={fwhmOverlay.boxX + fwhmOverlay.boxW * 0.5}
                          y={fwhmOverlay.boxY + fwhmOverlay.boxH * 0.5 + 3.5}
                          textAnchor="middle"
                          fontSize="10.5"
                          fontFamily="var(--font-mono)"
                          fontWeight="600"
                          fill={fwhmOverlay.text}
                        >
                          {fwhmOverlay.label}
                        </text>
                      </g>
                    )}
                  </g>
                ))}

                {/* Drag-to-Zoom 2D Selection Overlay */}
                {dragSelection && (() => {
                  const overlay = computeDragOverlayRect(
                    { x: dragSelection.startX, y: dragSelection.startY },
                    { x: dragSelection.currentX, y: dragSelection.currentY },
                    plotBox,
                    4,
                  );
                  if (overlay.mode === 'none') return null;
                  return (
                    <rect
                      data-testid="spectrum-zoom-selection"
                      data-zoom-mode={overlay.mode}
                      x={overlay.x}
                      y={overlay.y}
                      width={overlay.width}
                      height={overlay.height}
                      fill="#2563EB"
                      fillOpacity="0.12"
                      stroke="#2563EB"
                      strokeWidth="1"
                      strokeDasharray={overlay.mode === 'xy' ? undefined : '3 2'}
                    />
                  );
                })()}

                {/* Peak Callouts */}
                {showPeaks &&
                  traces.map((tr) =>
                    tr.peaks
                      .filter((p) => {
                        if (p.x < viewDomain.xMin || p.x > viewDomain.xMax) return false;
                        if (yZoomRange) {
                          const shiftedY = p.intensity + getTraceYOffset(tr.id);
                          if (shiftedY < viewDomain.yMin || shiftedY > viewDomain.yMax) return false;
                        }
                        return true;
                      })
                      .map((pk) => {
                        const px = mapX(pk.x);
                        const py = mapY(pk.intensity + getTraceYOffset(tr.id));
                        // Suppress simple auto-label when user has already placed a detailed annotation
                        // or when a 5-pos curve-fit side card covers this 515–525 peak
                        const coveredByPicked = pickedAnnotationsLayout.some(
                          (ann) => ann.trace.id === tr.id && Math.abs(ann.px - px) < 22,
                        );
                        const coveredByFivePosCard = fivePosCardsLayout.some(
                          (card) =>
                            card.trace.id === tr.id &&
                            ((pk.x >= FIVE_POS_PEAK_X_MIN && pk.x <= FIVE_POS_PEAK_X_MAX) ||
                              Math.abs(card.anchorX - px) < 18),
                        );
                        if (coveredByPicked || coveredByFivePosCard) return null;
                        const labelY = Math.max(margin.top + 14, py - 10);
                        const labelText = pk.x.toFixed(1);
                        const halfLabelPx = Math.max(20, labelText.length * 3.4);
                        const labelX = Math.min(
                          Math.max(px, margin.left + halfLabelPx),
                          margin.left + plotW - halfLabelPx,
                        );
                        return (
                          <g key={`${tr.id}-pk-${pk.index}`}>
                            <line
                              x1={px}
                              y1={py}
                              x2={px}
                              y2={labelY + 3}
                              stroke="#94A3B8"
                              strokeWidth="1"
                              strokeDasharray="2 2"
                            />
                            <circle cx={px} cy={py} r="3" fill="#FFFFFF" stroke={tr.color} strokeWidth="1.5" />
                            <text
                              x={labelX}
                              y={labelY}
                              textAnchor="middle"
                              fontSize="10.5"
                              fontFamily="var(--font-mono)"
                              fontWeight="500"
                              fill={isMultiOverlay ? tr.color : '#0F172A'}
                              stroke="#FFFFFF"
                              strokeWidth="3"
                              paintOrder="stroke"
                            >
                              {labelText}
                            </text>
                          </g>
                        );
                      }),
                  )}

                {/* Side Peak Summary Cards for 5-pos scans (fitted peak in 515–525 X range) */}
                {fivePosCardsLayout.map((card) => (
                  <g
                    key={`five-pos-card-${card.trace.id}`}
                    data-testid={`five-pos-card-${card.trace.id}`}
                    data-five-pos-card="true"
                    pointerEvents="none"
                  >
                    <title>{card.tooltip}</title>
                    <line
                      x1={card.anchorX}
                      y1={card.anchorY}
                      x2={card.leaderX}
                      y2={card.leaderY}
                      stroke={card.accentColor}
                      strokeWidth="1.2"
                      strokeDasharray="3 2"
                      strokeOpacity="0.85"
                    />
                    <rect
                      x={card.boxX}
                      y={card.boxY}
                      width={card.boxW}
                      height={card.boxH}
                      rx="4"
                      fill="#FFFFFF"
                      fillOpacity="0.97"
                      stroke="#CBD5E1"
                      strokeWidth="1"
                    />
                    <rect
                      x={card.boxX}
                      y={card.boxY}
                      width="3.5"
                      height={card.boxH}
                      rx="2"
                      fill={card.accentColor}
                    />
                    <text
                      x={card.boxX + 10}
                      y={card.boxY + 16}
                      fontSize="10"
                      fontFamily="var(--font-sans)"
                      fontWeight="500"
                      fill="#64748B"
                    >
                      X
                    </text>
                    <text
                      x={card.boxX + card.boxW - 9}
                      y={card.boxY + 16}
                      textAnchor="end"
                      fontSize="10.5"
                      fontFamily="var(--font-mono)"
                      fontWeight="600"
                      fill="#0F172A"
                    >
                      {card.xValue}
                    </text>
                    <text
                      x={card.boxX + 10}
                      y={card.boxY + 33}
                      fontSize="10"
                      fontFamily="var(--font-sans)"
                      fontWeight="500"
                      fill="#64748B"
                    >
                      FWHM
                    </text>
                    <text
                      x={card.boxX + card.boxW - 9}
                      y={card.boxY + 33}
                      textAnchor="end"
                      fontSize="10.5"
                      fontFamily="var(--font-mono)"
                      fontWeight="600"
                      fill="#0F172A"
                    >
                      {card.fwhmValue}
                    </text>
                    <text
                      x={card.boxX + 10}
                      y={card.boxY + 50}
                      fontSize="10"
                      fontFamily="var(--font-sans)"
                      fontWeight="500"
                      fill="#64748B"
                    >
                      Intensity
                    </text>
                    <text
                      x={card.boxX + card.boxW - 9}
                      y={card.boxY + 50}
                      textAnchor="end"
                      fontSize="10.5"
                      fontFamily="var(--font-mono)"
                      fontWeight="600"
                      fill="#0F172A"
                    >
                      {card.intensityValue}
                    </text>
                  </g>
                ))}

                {/* User-Picked Peak Annotations */}
                {pickedAnnotationsLayout.map((ann) => (
                  <g
                    key={ann.entry.id}
                    data-picked-peak={ann.entry.id}
                    className="cursor-pointer"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      removePickedPeak(ann.entry.id);
                    }}
                  >
                    <title>{`Annotated peak: ${ann.xLabel} (${ann.yLabel}) — Click label to remove`}</title>
                    <line
                      x1={ann.px}
                      y1={ann.py}
                      x2={ann.leaderEndX}
                      y2={ann.leaderEndY}
                      stroke={ann.trace.color}
                      strokeWidth="1.25"
                      strokeDasharray="3 2"
                    />
                    <circle
                      cx={ann.px}
                      cy={ann.py}
                      r="4.2"
                      fill={ann.trace.color}
                      stroke="#FFFFFF"
                      strokeWidth="1.6"
                    />
                    <rect
                      x={ann.boxLeft}
                      y={ann.boxTop}
                      width={ann.boxW}
                      height={ann.boxH}
                      rx="3"
                      fill="#FFFFFF"
                      fillOpacity="0.96"
                      stroke={ann.trace.color}
                      strokeWidth="1.2"
                    />
                    <text
                      x={ann.boxCenterX}
                      y={ann.boxTop + 12}
                      textAnchor="middle"
                      fontSize="10"
                      fontFamily="var(--font-mono)"
                      fontWeight="600"
                      fill="#0F172A"
                    >
                      {ann.xLabel}
                    </text>
                    <text
                      x={ann.boxCenterX}
                      y={ann.boxTop + 24}
                      textAnchor="middle"
                      fontSize="9.5"
                      fontFamily="var(--font-mono)"
                      fontWeight="500"
                      fill="#475569"
                    >
                      {ann.yLabel}
                    </text>
                  </g>
                ))}

                {/* Crosshair Lines & Snap Dots */}
                {hoverDataX !== null && hoveredMatches.length > 0 && (
                  <g pointerEvents="none">
                    <line
                      x1={mapX(
                        peakPickingMode && hoverPickCandidate
                          ? hoverPickCandidate.point.x
                          : isMultiOverlay
                            ? hoverDataX
                            : hoveredMatches[0].point.x,
                      )}
                      y1={margin.top}
                      x2={mapX(
                        peakPickingMode && hoverPickCandidate
                          ? hoverPickCandidate.point.x
                          : isMultiOverlay
                            ? hoverDataX
                            : hoveredMatches[0].point.x,
                      )}
                      y2={margin.top + plotH}
                      stroke={peakPickingMode ? '#2563EB' : '#64748B'}
                      strokeWidth="1"
                      strokeDasharray="3 3"
                    />
                    {(!isMultiOverlay || (peakPickingMode && hoverPickCandidate)) && (
                      <line
                        x1={margin.left}
                        y1={mapY(
                          peakPickingMode && hoverPickCandidate
                            ? hoverPickCandidate.point.y + getTraceYOffset(hoverPickCandidate.trace.id)
                            : hoveredMatches[0].point.y + getTraceYOffset(hoveredMatches[0].trace.id),
                        )}
                        x2={margin.left + plotW}
                        y2={mapY(
                          peakPickingMode && hoverPickCandidate
                            ? hoverPickCandidate.point.y + getTraceYOffset(hoverPickCandidate.trace.id)
                            : hoveredMatches[0].point.y + getTraceYOffset(hoveredMatches[0].trace.id),
                        )}
                        stroke={peakPickingMode ? '#2563EB' : '#64748B'}
                        strokeWidth="1"
                        strokeDasharray="3 3"
                      />
                    )}
                    {peakPickingMode && hoverPickCandidate ? (
                      <g>
                        <circle
                          cx={mapX(hoverPickCandidate.point.x)}
                          cy={mapY(hoverPickCandidate.point.y + getTraceYOffset(hoverPickCandidate.trace.id))}
                          r="7"
                          fill="none"
                          stroke={hoverPickCandidate.trace.color}
                          strokeWidth="1.5"
                          strokeDasharray="2 2"
                        />
                        <circle
                          cx={mapX(hoverPickCandidate.point.x)}
                          cy={mapY(hoverPickCandidate.point.y + getTraceYOffset(hoverPickCandidate.trace.id))}
                          r="3.5"
                          fill={hoverPickCandidate.trace.color}
                          stroke="#FFFFFF"
                          strokeWidth="1.5"
                        />
                      </g>
                    ) : (
                      hoveredMatches.map(({ trace, point }) => (
                        <circle
                          key={`snap-${trace.id}`}
                          cx={mapX(point.x)}
                          cy={mapY(point.y + getTraceYOffset(trace.id))}
                          r="4"
                          fill={trace.color}
                          stroke="#FFFFFF"
                          strokeWidth="1.5"
                        />
                      ))
                    )}
                  </g>
                )}
              </g>

              {/* Axis Titles */}
              <text
                x={margin.left + plotW / 2}
                y={chartHeight - 5}
                textAnchor="middle"
                fontSize="12"
                fontWeight="500"
                fill="#334155"
              >
                {primaryTrace.label} {primaryTrace.symbol ? `(${primaryTrace.symbol})` : ''}
              </text>
              <text
                x={12}
                y={margin.top + plotH / 2}
                textAnchor="middle"
                fontSize="12"
                fontWeight="500"
                fill="#334155"
                transform={`rotate(-90, 12, ${margin.top + plotH / 2})`}
              >
                {yAxisTitle}
              </text>
            </svg>
          </div>
        </div>
        {!isMultiOverlay && (
          <div
            data-testid="spectrum-acquisition-bar"
            className="px-3 py-1.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center gap-x-6 gap-y-1 text-xs"
          >
            <div className="flex items-center gap-1.5">
              <span className="text-slate-500">Power:</span>
              <strong
                className="font-mono font-semibold tabular-nums text-slate-900"
                data-testid="spectrum-power-value"
              >
                {powerSummary.primary}
              </strong>
              {powerSummary.detail && (
                <span className="font-mono tabular-nums text-slate-500">
                  ({powerSummary.detail})
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-slate-500">Exposure Time:</span>
              <strong
                className="font-mono font-semibold tabular-nums text-slate-900"
                data-testid="spectrum-exposure-value"
                title={
                  wdf.summary.exposureTimeMs !== null
                    ? `${wdf.summary.exposureTimeMs.toLocaleString()} ms${wdf.summary.accumulations > 1 ? ` × ${wdf.summary.accumulations} accumulations` : ''}`
                    : undefined
                }
              >
                {exposureLabel}
              </strong>
            </div>
          </div>
        )}
      </div>

      {/* Multi-Spectrum Scrubber (placed directly below main spectrum plot for immediate access) */}
      {!isMultiOverlay && totalSpectra > 1 && (
        <div className="bg-white border border-slate-200 rounded px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex-1">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
              <label htmlFor="spectrum-scrubber" className="text-xs font-medium text-slate-700">
                Spectrum Index:{' '}
                <span className="font-mono tabular-nums text-slate-900">
                  {spectrumIndex + 1} / {totalSpectra.toLocaleString()}
                </span>
                {activeGratingPosition?.centerWavenumberCm1 !== null &&
                  activeGratingPosition?.centerWavenumberCm1 !== undefined && (
                    <span className="ml-2 font-mono tabular-nums text-indigo-700">
                      · Centre {activeGratingPosition.centerWavenumberCm1.toLocaleString(undefined, { maximumFractionDigits: 2 })} cm⁻¹
                    </span>
                  )}
              </label>

              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  disabled={spectrumIndex <= 0}
                  onClick={() => setSpectrumIndex((prev) => Math.max(0, prev - 1))}
                  aria-label="Previous spectrum"
                  className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Prev</span>
                </button>
                <button
                  type="button"
                  disabled={spectrumIndex >= totalSpectra - 1}
                  onClick={() => setSpectrumIndex((prev) => Math.min(totalSpectra - 1, prev + 1))}
                  aria-label="Next spectrum"
                  className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
            <input
              id="spectrum-scrubber"
              type="range"
              min={0}
              max={totalSpectra - 1}
              value={spectrumIndex}
              onChange={(e) => setSpectrumIndex(Number(e.target.value))}
              className="w-full accent-blue-600"
            />
          </div>
        </div>
      )}

      {/* Calibration Parameter Source Selector (positioned below Spectrum Index and directly above Calibration Error Scatter Plot) */}
      {!isFullscreen && !isMultiOverlay && isActivePixelAxis && (
        <CalibrationParametersBar
          effectiveSource={effectiveCalParamSource}
          onSelectSource={(src) =>
            setCalParamSourceBySample((prev) => ({
              ...prev,
              [activeSampleId]: src,
            }))
          }
          hasCalInfo={Boolean(uploadedCalInfoFile)}
          calInfoFileName={uploadedCalInfoFile?.fileName ?? null}
          registryOptions={calRegistryOptions}
          selectedRegistryId={selectedRegistryCandidate?.id ?? null}
          onSelectRegistryId={(regId) =>
            setCalRegistryOverrideBySample((prev) => ({
              ...prev,
              [activeSampleId]: regId,
            }))
          }
          hasRegistryCal={Boolean(registryCalInfo)}
          hasEmbeddedWdf={Boolean(embeddedWdfCalInfo)}
          hasCalLines={Boolean(activeCalLinesFile)}
          calLinesFileName={activeCalLinesFile?.fileName ?? null}
          weightedAxes={activeWeightedAxes}
          onChangeWeightedAxes={(nextAxes) =>
            setCalWeightedAxesBySample((prev) => ({
              ...prev,
              [activeSampleId]: nextAxes,
            }))
          }
          rmsDeviation={activeCalInfoFile?.calInfo.rmsDeviation}
          weightedRmsDeviation={activeCalInfoFile?.calInfo.weightedRmsDeviation}
          sourceDetail={activeCalInfoFile?.calInfo.sourceDetail ?? null}
          error={activeScansFitResult.error}
        />
      )}

      {/* Grating Calibration Error Scatter Plot (Line cm^-1 vs Error cm^-1 for all CalInfo rows) */}
      {!isFullscreen &&
        !isMultiOverlay &&
        isActivePixelAxis &&
        baseActiveCalInfoFile &&
        baseActiveCalInfoFile.calInfo.errorRows.length > 0 && (
          <CalInfoScatterPlot
            calInfo={baseActiveCalInfoFile.calInfo}
            fileName={baseActiveCalInfoFile.fileName}
            linesFile={activeCalLinesFile?.linesFile ?? null}
            pixelRange={
              wdf.xAxis && wdf.xAxis.values.length >= 2
                ? [wdf.xAxis.values[0], wdf.xAxis.values[wdf.xAxis.values.length - 1]]
                : null
            }
            isBuilt={baseActiveCalInfoFile.isBuilt}
            buildMethod={baseActiveCalInfoFile.buildMethod}
            registryBadgeLabel={
              selectedRegistryCandidate
                ? latestRegistryCandidate?.id === selectedRegistryCandidate.id
                  ? 'Latest .reg'
                  : selectedRegistryCandidate.fileName
                : undefined
            }
            onRecalculatedCalInfo={(nextCal) => {
              const key = baseActiveCalInfoFile.id;
              setRecalculatedCalByKey((prev) => {
                if (!nextCal) {
                  if (!(key in prev)) return prev;
                  const next = { ...prev };
                  delete next[key];
                  return next;
                }
                return { ...prev, [key]: nextCal };
              });
            }}
            onDownloadCalInfo={
              onDownloadCalInfo
                ? (overrideCal) =>
                    onDownloadCalInfo(
                      overrideCal
                        ? { ...baseActiveCalInfoFile, calInfo: overrideCal }
                        : (activeCalInfoFile ?? baseActiveCalInfoFile),
                    )
                : undefined
            }
            laserWavenumberCm1={resolvedCalLaser?.wavenumberCm1 ?? null}
            laserWavelengthNm={resolvedCalLaser?.wavelengthNm ?? null}
            activeMotorStep={activeGratingPosition?.motorStep ?? null}
            onSelectMotorStep={(step) => {
              const targetIdx = findSpectrumIndexForMotorStep(
                wdf,
                (activeCalInfoFile ?? baseActiveCalInfoFile).calInfo,
                step,
              );
              if (targetIdx !== null) {
                setSpectrumIndex(targetIdx);
              }
            }}
            collapsible
          />
        )}

      {/* 2D Raman Spatial Map + White-Light Optical Overlay */}
      {!isFullscreen && !isMultiOverlay && has2dSpatialMap && (
        <SpatialMapOverlay
          wdf={wdf}
          fileName={fileName}
          whiteLightUrl={whiteLightUrl}
          spectrumIndex={spectrumIndex}
          totalSpectra={totalSpectra}
          targetUnit={effectiveUnit}
          onSelectSpectrum={setSpectrumIndex}
          onIntegrationWindowChange={setIntegrationWindow}
        />
      )}

      {/* 1D Scan Integration / Series Plot (hidden for GratingCalData calibration sweeps) */}
      {!isFullscreen &&
        !isMultiOverlay &&
        !has2dSpatialMap &&
        !isActiveGratingCalData &&
        (wdf.maps.length > 0 || totalSpectra > 1) && (
          <ScanMapChart
            wdf={wdf}
            fileName={fileName}
            traceColor={primaryTrace.color}
            spectrumIndex={spectrumIndex}
            totalSpectra={totalSpectra}
            targetUnit={effectiveUnit}
            onSelectSpectrum={setSpectrumIndex}
            onIntegrationWindowChange={setIntegrationWindow}
          />
        )}

      {/* Statistics Panel & Detected Peaks (hidden during Fullscreen chart mode) */}
      {!isFullscreen && (
        <>
          {activeStats && (
            <section
              aria-label="Statistics"
              className="bg-white border border-slate-200 rounded overflow-hidden"
            >
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <h2 className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
                    Statistics
                  </h2>
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-600 truncate">
                    <span
                      className="w-2 h-2 rounded-xs shrink-0 inline-block"
                      style={{ backgroundColor: primaryTrace.color }}
                    />
                    <span className="truncate">{primaryTrace.fileName}</span>
                  </span>
                </div>
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  {zoomRange || yZoomRange ? 'Zoomed range' : 'Full range'} · {activeStats.pointCount.toLocaleString()} pts
                  {baselineEnabled ? ` · AsLS (${baselineStrength})` : ''}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border-b border-slate-200">
                <div className="p-3.5">
                  <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                    Peak Position
                  </div>
                  <div
                    className="mt-1 text-sm font-mono font-semibold tabular-nums"
                    style={{ color: primaryTrace.color }}
                  >
                    {activeStats.peakX.toFixed(2)} {primaryTrace.symbol}
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
                    Active axis ({primaryTrace.label})
                  </div>
                </div>

                <div className="p-3.5">
                  <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                    Peak Wavelength
                  </div>
                  <div className="mt-1 text-sm font-mono font-semibold tabular-nums text-slate-900">
                    {activeStats.peakWavelengthNm !== null
                      ? `${activeStats.peakWavelengthNm.toFixed(2)} nm`
                      : '—'}
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
                    Max intensity wavelength
                  </div>
                </div>

                <div className="p-3.5">
                  <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                    Signal-to-Noise (Est.)
                  </div>
                  <div className="mt-1 text-sm font-mono font-semibold tabular-nums text-slate-900">
                    {activeStats.snr !== null
                      ? `${activeStats.snr >= 100 ? Math.round(activeStats.snr).toLocaleString() : activeStats.snr.toFixed(1)} : 1`
                      : '—'}
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
                    {activeStats.snrDb !== null && activeStats.noiseSigma !== null
                      ? `${activeStats.snrDb.toFixed(1)} dB · σ = ${activeStats.noiseSigma.toFixed(1)}`
                      : '2nd-diff MAD estimate'}
                  </div>
                </div>

                <div className="p-3.5">
                  <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                    Peak Intensity
                  </div>
                  <div className="mt-1 text-sm font-mono font-semibold tabular-nums text-slate-900">
                    {normalizeOverlay
                      ? `${activeStats.peakY.toFixed(1)}%`
                      : activeStats.peakY.toLocaleString(undefined, { maximumFractionDigits: 1 })}
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
                    Range:{' '}
                    {normalizeOverlay
                      ? `${activeStats.dynamicRange.toFixed(1)}%`
                      : activeStats.dynamicRange.toLocaleString(undefined, { maximumFractionDigits: 1 })}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
                <div className="p-3.5">
                  <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                    Dominant FWHM
                  </div>
                  <div className="mt-1 text-sm font-mono font-semibold tabular-nums text-slate-900">
                    {activeStats.dominantFwhm !== null
                      ? `${activeStats.dominantFwhm.toFixed(effectiveUnit === 'electronVolt' ? 5 : 2)} ${primaryTrace.symbol}`
                      : '—'}
                  </div>
                </div>

                <div className="p-3.5">
                  <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                    Baseline / Mean
                  </div>
                  <div className="mt-1 text-sm font-mono font-semibold tabular-nums text-slate-900">
                    {(() => {
                      const fmt = (v: number) => {
                        const s = v.toFixed(1);
                        return s === '-0.0' ? '0.0' : s;
                      };
                      const suffix = normalizeOverlay ? '%' : '';
                      return `${fmt(activeStats.baselineFloor)}${suffix} / ${fmt(activeStats.meanY)}${suffix}`;
                    })()}
                  </div>
                </div>

                <div className="p-3.5">
                  <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                    Integrated Area
                  </div>
                  <div className="mt-1 text-sm font-mono font-semibold tabular-nums text-slate-900">
                    {formatCompactArea(activeStats.integratedArea)}
                  </div>
                </div>

                <div className="p-3.5">
                  <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                    X Range
                  </div>
                  <div className="mt-1 text-sm font-mono font-semibold tabular-nums text-slate-900">
                    {viewDomain.xMin.toFixed(1)} – {viewDomain.xMax.toFixed(1)}
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* User-Annotated Peaks Table (shown whenever peaks are picked) */}
          {resolvedPickedPeaks.length > 0 && (
            <section
              aria-label="Annotated Peaks"
              className="bg-white border border-slate-200 rounded overflow-hidden"
            >
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
                    Annotated Peaks ({resolvedPickedPeaks.length})
                  </h2>
                  <span className="text-[11px] font-mono text-slate-500">
                    {primaryTrace.label} ({primaryTrace.symbol || 'a.u.'})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={clearVisiblePickedPeaks}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-100 text-[11px] font-medium text-slate-600 cursor-pointer transition-colors"
                >
                  <Trash2 className="w-3 h-3" aria-hidden="true" />
                  <span>Clear All</span>
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 bg-white">
                      <th className="py-2 px-4 font-medium">#</th>
                      {isMultiOverlay && <th className="py-2 px-4 font-medium">Sample</th>}
                      <th className="py-2 px-4 font-medium">Position ({primaryTrace.symbol || 'X'})</th>
                      <th className="py-2 px-4 font-medium text-right">
                        {normalizeOverlay
                          ? 'Intensity (%)'
                          : `Intensity (${wdf.header.spectralUnitsName})`}
                      </th>
                      <th className="py-2 px-4 font-medium text-right">Pixel Index</th>
                      <th className="py-2 px-4 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    {resolvedPickedPeaks.map(({ entry, trace, point }, idx) => (
                      <tr key={entry.id} className="hover:bg-slate-50">
                        <td className="py-2 px-4 text-slate-500">P{idx + 1}</td>
                        {isMultiOverlay && (
                          <td className="py-2 px-4 font-sans text-slate-800">
                            <span className="inline-flex items-center gap-1.5">
                              <span
                                className="w-2.5 h-2.5 rounded-xs shrink-0 inline-block"
                                style={{ backgroundColor: trace.color }}
                              />
                              <span className="truncate max-w-[190px]">{trace.fileName}</span>
                            </span>
                          </td>
                        )}
                        <td className="py-2 px-4 font-semibold" style={{ color: trace.color }}>
                          {point.x.toFixed(effectiveUnit === 'electronVolt' ? 4 : 2)}
                        </td>
                        <td className="py-2 px-4 text-right text-slate-900">
                          {normalizeOverlay
                            ? `${point.y.toFixed(1)}%`
                            : point.y.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                        </td>
                        <td className="py-2 px-4 text-right text-slate-500">{point.origIdx}</td>
                        <td className="py-2 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => removePickedPeak(entry.id)}
                            aria-label={`Remove annotated peak at ${point.x.toFixed(2)}`}
                            className="inline-flex items-center justify-center p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer transition-colors"
                          >
                            <X className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Detected Peaks Table + Optional Standalone White-Light Image (for non-2D spectra) */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className={`${whiteLightUrl && !isMultiOverlay && !has2dSpatialMap ? 'lg:col-span-2' : 'lg:col-span-3'} bg-white border border-slate-200 rounded`}>
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
              Detected Local Maxima ({combinedPeaks.length})
            </h2>
            <span className="text-[11px] font-mono text-slate-500">
              {primaryTrace.label} ({primaryTrace.symbol || 'a.u.'})
              {baselineEnabled ? ' · Baseline corrected' : ''}
            </span>
          </div>
          {combinedPeaks.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 bg-white">
                    <th className="py-2 px-4 font-medium">Rank</th>
                    {isMultiOverlay && <th className="py-2 px-4 font-medium">Sample</th>}
                    <th className="py-2 px-4 font-medium">Position ({primaryTrace.symbol || 'X'})</th>
                    <th
                      className="py-2 px-4 font-medium text-right"
                      title="Full Width at Half Maximum (line width at 50% of peak intensity)"
                    >
                      FWHM ({primaryTrace.symbol || 'X'})
                    </th>
                    <th className="py-2 px-4 font-medium text-right">
                      {normalizeOverlay
                        ? 'Intensity (%)'
                        : `Intensity (${wdf.header.spectralUnitsName})`}
                    </th>
                    <th className="py-2 px-4 font-medium text-right">Rel. Intensity</th>
                    <th className="py-2 px-4 font-medium text-right">Index</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                  {combinedPeaks.map(({ trace, peak: pk }, idx) => (
                    <tr key={`${trace.id}-${pk.index}`} className="hover:bg-slate-50">
                      <td className="py-2 px-4 text-slate-500">#{idx + 1}</td>
                      {isMultiOverlay && (
                        <td className="py-2 px-4 font-sans text-slate-800">
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className="w-2.5 h-2.5 rounded-xs shrink-0 inline-block"
                              style={{ backgroundColor: trace.color }}
                            />
                            <span className="truncate max-w-[190px]">{trace.fileName}</span>
                          </span>
                        </td>
                      )}
                      <td className="py-2 px-4 font-semibold text-slate-900">{pk.x.toFixed(2)}</td>
                      <td className="py-2 px-4 text-right font-medium" style={{ color: trace.color }}>
                        {pk.fwhm !== null
                          ? pk.fwhm.toFixed(effectiveUnit === 'electronVolt' ? 5 : 2)
                          : '—'}
                      </td>
                      <td className="py-2 px-4 text-right text-slate-800">
                        {normalizeOverlay
                          ? `${pk.intensity.toFixed(1)}%`
                          : pk.intensity.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                      </td>
                      <td className="py-2 px-4 text-right text-slate-600">
                        {trace.maxY > 0 ? `${((pk.intensity / trace.maxY) * 100).toFixed(1)}%` : '—'}
                      </td>
                      <td className="py-2 px-4 text-right text-slate-500">{pk.index}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="p-4 text-xs text-slate-500">No prominent local peaks detected above baseline.</p>
          )}
        </div>

        {whiteLightUrl && !isMultiOverlay && !has2dSpatialMap && wdf.whiteLightImage && (
          <div className="bg-white border border-slate-200 rounded overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
                White-Light Image (WHTL)
              </h2>
              <span className="text-[11px] font-mono text-slate-500">{wdf.whiteLightImage.mimeType}</span>
            </div>
            <div className="p-3 bg-slate-100 flex items-center justify-center">
              <img
                src={whiteLightUrl}
                alt="Embedded Renishaw white-light optical micrograph"
                className="max-h-56 w-auto rounded border border-slate-200"
              />
            </div>
          </div>
        )}
          </div>
        </>
      )}

      {arithmeticModalOpen && onCreateDerivedSample && (
        <DataArithmeticModal
          samples={samples}
          activeSampleId={activeSampleId}
          onClose={() => setArithmeticModalOpen(false)}
          onCreateSample={onCreateDerivedSample}
        />
      )}
    </div>
  );
}
