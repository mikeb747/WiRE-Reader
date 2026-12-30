import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Download,
  FilterX,
  GitCompare,
  RefreshCw,
  RotateCcw,
  Ruler,
  SlidersHorizontal,
  Table2,
  Wrench,
  X,
} from 'lucide-react';
import {
  computeCalInfoErrorScatterStats,
  computePerBandCalibrationSummary,
  computeXPositionDensityProfile,
  evaluateCalInfoWithOverrides,
  fitExtendedChromaticModel,
  formatCalibrationParamDecimal,
  formatCalibrationWeightingAxesLabel,
  lookupXDensityAt,
  mapRelativeDensityToColor,
  refitGratingCalInfoWithoutOutliers,
  resolveCalibrationLaserWavenumber,
  type BuiltCalInfoMethod,
  type CalibrationFitObjective,
  type CalibrationLinesFile,
  type CalibrationParameterOverrides,
  type GratingCalErrorRow,
  type GratingCalInfo,
  type PerBandCalibrationSummaryRow,
} from '../lib/wdf';
import {
  clampToPlotBox,
  computeClampedDragZoom,
  computeDragOverlayRect,
  computeOutlierBoxRect,
  computeOutlierFilteredCalMetrics,
  getCalErrorRowKey,
  selectPointKeysInBox,
  type PlotBox,
} from '../lib/plotZoom';

export type ScatterXAxisUnit = 'wavenumber' | 'ramanShift';

type BandSortKey =
  | 'lineCm1'
  | 'foundCount'
  | 'missingCount'
  | 'detectionRatePct'
  | 'meanErrorCm1'
  | 'rmsErrorCm1'
  | 'maxAbsErrorCm1';

interface CalInfoScatterPlotProps {
  calInfo: GratingCalInfo;
  fileName: string;
  /** Optional reference .lns file for Expected / Missing per-band detection analysis */
  linesFile?: CalibrationLinesFile | null;
  /** Optional detector pixel range [minPixel, maxPixel] from the companion WDF */
  pixelRange?: [number, number] | null;
  /** Excitation laser wavenumber (cm^-1) resolved from the WDF filename / header for Raman Shift X-axis */
  laserWavenumberCm1?: number | null;
  /** Excitation laser wavelength (nm) corresponding to laserWavenumberCm1 */
  laserWavelengthNm?: number | null;
  /** Active grating motor step when embedded alongside a GratingCalData spectrum */
  activeMotorStep?: number | null;
  /** Jump callback when the user clicks a point on the scatter plot */
  onSelectMotorStep?: (motorStep: number) => void;
  /** Standalone full-panel view (e.g. when clicking a CAL file in Explorer) */
  standalone?: boolean;
  /** Omit outer padding wrapper when parent container already provides standalone spacing */
  noOuterPadding?: boolean;
  /** Optional navigation back to the active spectrum view in standalone mode */
  onBackToSpectrum?: () => void;
  /** Allow collapsing when embedded below the spectrum chart */
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  /** True when synthesized from GratingCalData WDF / .lns rather than uploaded */
  isBuilt?: boolean;
  buildMethod?: BuiltCalInfoMethod;
  /** Optional badge label when buildMethod === 'registry' (e.g. 'Latest .reg' or specific .reg filename) */
  registryBadgeLabel?: string;
  /** Export the active CalInfo (or live-tuned override) as a downloadable Renishaw *_CalInfo.txt file */
  onDownloadCalInfo?: (calInfoOverride?: GratingCalInfo) => void;
  /** Optional callback invoked when parameters are recalculated without excluded outliers (or reset to null) */
  onRecalculatedCalInfo?: (recalculated: GratingCalInfo | null) => void;
}

const DEFAULT_WIDTH = 960;
const MARGIN_TOP = 14;
const MARGIN_RIGHT = 18;
const MARGIN_BOTTOM = 40;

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
  return ticks.length > 0 ? ticks : [min, max];
}

function formatErrorTick(val: number): string {
  if (Math.abs(val) < 1e-9) return '0';
  if (Math.abs(val) >= 1) return Number(val.toFixed(2)).toString();
  return Number(val.toFixed(3)).toString();
}

function formatCalParam(val: number, minDecimals = 0): string {
  if (!Number.isFinite(val)) return '—';
  return formatCalibrationParamDecimal(val, { minDecimals, maxDecimals: 18 });
}

function formatSignedError(val: number): string {
  if (!Number.isFinite(val)) return '—';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(3)}`;
}

export function CalInfoScatterPlot({
  calInfo,
  fileName,
  linesFile = null,
  pixelRange = null,
  laserWavenumberCm1 = null,
  laserWavelengthNm = null,
  activeMotorStep = null,
  onSelectMotorStep,
  standalone = false,
  noOuterPadding = false,
  onBackToSpectrum,
  collapsible = false,
  defaultCollapsed = false,
  isBuilt = false,
  buildMethod,
  registryBadgeLabel,
  onDownloadCalInfo,
  onRecalculatedCalInfo,
}: CalInfoScatterPlotProps) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [showParams, setShowParams] = useState(standalone);
  const [showTuner, setShowTuner] = useState(false);
  const [showBandSummary, setShowBandSummary] = useState(false);
  const [bandFilterMissingOnly, setBandFilterMissingOnly] = useState(false);
  const [bandSortKey, setBandSortKey] = useState<BandSortKey>('lineCm1');
  const [bandSortDir, setBandSortDir] = useState<'asc' | 'desc'>('asc');
  const [paramOverrides, setParamOverrides] = useState<CalibrationParameterOverrides>({});
  const [tunerDrafts, setTunerDrafts] = useState<Record<string, string>>({});
  const [showXDensity, setShowXDensity] = useState(true);
  const [xAxisUnit, setXAxisUnit] = useState<ScatterXAxisUnit>('wavenumber');
  const [zoomRange, setZoomRange] = useState<[number, number] | null>(null);
  const [yZoomRange, setYZoomRange] = useState<[number, number] | null>(null);
  const [dragSelection, setDragSelection] = useState<{
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
    startClientX: number;
    startClientY: number;
  } | null>(null);
  const [removeOutliersMode, setRemoveOutliersMode] = useState(false);
  const [excludedPointKeys, setExcludedPointKeys] = useState<Set<string>>(() => new Set());
  const [recalculatedCalInfo, setRecalculatedCalInfo] = useState<GratingCalInfo | null>(null);
  const [recalcDirty, setRecalcDirty] = useState(false);
  const [recalcError, setRecalcError] = useState<string | null>(null);
  const [fitObjective, setFitObjective] = useState<CalibrationFitObjective>(() =>
    calInfo.weightingAxes != null || calInfo.weightedRmsDeviation != null
      ? calInfo.weightingAxes?.weightX === false && calInfo.weightingAxes?.weightY !== false
        ? 'equal-band'
        : 'balanced'
      : 'rms',
  );
  const [showChromaticCompare, setShowChromaticCompare] = useState(false);
  const [chromaticViewMode, setChromaticViewMode] = useState<'standard' | 'overlay' | 'extended'>(
    'overlay',
  );
  const [selectedPointKey, setSelectedPointKey] = useState<string | null>(null);
  const [hoveredRow, setHoveredRow] = useState<{ row: GratingCalErrorRow; key: string } | null>(null);
  const [hoveredPlotX, setHoveredPlotX] = useState<number | null>(null);
  const [chartWidth, setChartWidth] = useState(DEFAULT_WIDTH);

  const svgUid = useId().replace(/:/g, '');
  const clipPathId = `calinfo-scatter-clip-${svgUid}`;
  const densityGradientId = `calinfo-xdensity-grad-${svgUid}`;

  const plotContainerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  // Reset live parameter overrides, outlier exclusions, and recalculated fit whenever the underlying CalInfo or file changes
  useEffect(() => {
    setParamOverrides({});
    setTunerDrafts({});
    setExcludedPointKeys(new Set());
    setRecalculatedCalInfo(null);
    setRecalcDirty(false);
    setRecalcError(null);
    setSelectedPointKey(null);
    onRecalculatedCalInfo?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calInfo, fileName]);

  const workingBaseCalInfo = recalculatedCalInfo ?? calInfo;

  const evaluatedCal = useMemo(
    () => evaluateCalInfoWithOverrides(workingBaseCalInfo, paramOverrides),
    [workingBaseCalInfo, paramOverrides],
  );
  const activeCalInfo = evaluatedCal.calInfo;

  const resolvedLaser = useMemo(() => {
    if (laserWavenumberCm1 !== null && Number.isFinite(laserWavenumberCm1) && laserWavenumberCm1 > 0) {
      return {
        wavenumberCm1: laserWavenumberCm1,
        wavelengthNm:
          laserWavelengthNm !== null && Number.isFinite(laserWavelengthNm) && laserWavelengthNm > 0
            ? laserWavelengthNm
            : 1e7 / laserWavenumberCm1,
      };
    }
    const fallback = resolveCalibrationLaserWavenumber({
      calInfo: activeCalInfo,
      calInfoFileName: fileName,
    });
    return fallback
      ? { wavenumberCm1: fallback.wavenumberCm1, wavelengthNm: fallback.wavelengthNm }
      : null;
  }, [laserWavenumberCm1, laserWavelengthNm, activeCalInfo, fileName]);

  const effectiveXAxisUnit: ScatterXAxisUnit =
    xAxisUnit === 'ramanShift' && resolvedLaser ? 'ramanShift' : 'wavenumber';

  const getRowX = (row: GratingCalErrorRow): number =>
    effectiveXAxisUnit === 'ramanShift' && resolvedLaser
      ? resolvedLaser.wavenumberCm1 - row.lineCm1
      : row.lineCm1;

  // Reset zoom & hover when switching CalInfo files or X-axis units
  useEffect(() => {
    setZoomRange(null);
    setYZoomRange(null);
    setHoveredRow(null);
    setHoveredPlotX(null);
    setDragSelection(null);
    setSelectedPointKey(null);
  }, [calInfo, fileName, effectiveXAxisUnit]);

  useEffect(() => {
    const el = plotContainerRef.current;
    if (!el || collapsed) return;
    const updateWidth = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w >= 320) setChartWidth(w);
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, [collapsed]);

  const indexedErrorRows = useMemo(
    () =>
      activeCalInfo.errorRows.map((row, index) => ({
        row,
        index,
        key: getCalErrorRowKey(row, index),
      })),
    [activeCalInfo.errorRows],
  );

  const outlierMetrics = useMemo(
    () => computeOutlierFilteredCalMetrics(activeCalInfo.errorRows, excludedPointKeys),
    [activeCalInfo.errorRows, excludedPointKeys],
  );
  const hasExcludedOutliers = outlierMetrics.excludedCount > 0;

  const excludedIndices = useMemo(() => {
    const out = new Set<number>();
    for (const item of indexedErrorRows) {
      if (excludedPointKeys.has(item.key)) {
        out.add(item.index);
      }
    }
    return out;
  }, [indexedErrorRows, excludedPointKeys]);

  // Optional 11-parameter Extended Chromatic Model F(1/λ²) computed lazily only when toggled open
  const extendedChromatic = useMemo(() => {
    if (!showChromaticCompare) return null;
    try {
      return fitExtendedChromaticModel(activeCalInfo, excludedIndices);
    } catch {
      return null;
    }
  }, [showChromaticCompare, activeCalInfo, excludedIndices]);

  const effectiveChromaticMode: 'standard' | 'overlay' | 'extended' =
    showChromaticCompare && extendedChromatic ? chromaticViewMode : 'standard';

  const outlierFilteredCalInfo = useMemo<GratingCalInfo>(() => {
    if (!hasExcludedOutliers) return activeCalInfo;
    const filteredRows = indexedErrorRows
      .filter((item) => !excludedPointKeys.has(item.key))
      .map((item) => item.row);
    return {
      ...activeCalInfo,
      errorRows: filteredRows,
      rmsDeviation: outlierMetrics.rmsCm1,
      equalBandRmsDeviation: outlierMetrics.equalBandRmsCm1,
    };
  }, [activeCalInfo, hasExcludedOutliers, indexedErrorRows, excludedPointKeys, outlierMetrics]);

  // Summary error distribution metrics for the active standard 10-param WiRE model
  const activeSpreadStats = useMemo(() => {
    const rows = outlierFilteredCalInfo.errorRows;
    if (rows.length === 0) return { meanAbs: null, maxAbs: null, maxBandMean: null };
    let sumAbs = 0;
    let maxAbs = 0;
    const byBand = new Map<string, number[]>();
    for (let i = 0; i < rows.length; i++) {
      const e = rows[i].errorCm1;
      const ae = Math.abs(e);
      sumAbs += ae;
      if (ae > maxAbs) maxAbs = ae;
      const k = rows[i].lineCm1.toFixed(2);
      const list = byBand.get(k);
      if (list) list.push(e);
      else byBand.set(k, [e]);
    }
    let maxBandMean = 0;
    for (const list of byBand.values()) {
      let s = 0;
      for (let i = 0; i < list.length; i++) s += list[i];
      const m = Math.abs(s / list.length);
      if (m > maxBandMean) maxBandMean = m;
    }
    return { meanAbs: sumAbs / rows.length, maxAbs, maxBandMean };
  }, [outlierFilteredCalInfo.errorRows]);

  const originalStats = useMemo(() => computeCalInfoErrorScatterStats(calInfo), [calInfo]);
  const stats = useMemo(() => computeCalInfoErrorScatterStats(activeCalInfo), [activeCalInfo]);

  const perBandSummary = useMemo(
    () =>
      computePerBandCalibrationSummary(outlierFilteredCalInfo, {
        linesFile,
        pixelMin: pixelRange?.[0],
        pixelMax: pixelRange?.[1],
        laserWavenumberCm1: resolvedLaser?.wavenumberCm1 ?? null,
      }),
    [outlierFilteredCalInfo, linesFile, pixelRange, resolvedLaser],
  );

  const perBandTotals = useMemo(() => {
    let totalFound = 0;
    let totalExpected = 0;
    let totalMissing = 0;
    let bandsWithMissing = 0;
    let completelyMissingBands = 0;
    for (const row of perBandSummary) {
      totalFound += row.foundCount;
      totalExpected += row.expectedCount;
      totalMissing += row.missingCount;
      if (row.missingCount > 0) bandsWithMissing += 1;
      if (row.foundCount === 0 && row.expectedCount > 0) completelyMissingBands += 1;
    }
    return {
      bandCount: perBandSummary.length,
      totalFound,
      totalExpected,
      totalMissing,
      bandsWithMissing,
      completelyMissingBands,
    };
  }, [perBandSummary]);

  const sortedBandRows = useMemo(() => {
    const base = bandFilterMissingOnly
      ? perBandSummary.filter((r) => r.missingCount > 0)
      : perBandSummary;
    const mult = bandSortDir === 'asc' ? 1 : -1;
    const getVal = (r: PerBandCalibrationSummaryRow): number => {
      switch (bandSortKey) {
        case 'lineCm1':
          return effectiveXAxisUnit === 'ramanShift' && r.ramanShiftCm1 !== null
            ? r.ramanShiftCm1
            : r.lineCm1;
        case 'foundCount':
          return r.foundCount;
        case 'missingCount':
          return r.missingCount;
        case 'detectionRatePct':
          return r.detectionRatePct ?? -1;
        case 'meanErrorCm1':
          return r.meanErrorCm1 ?? (bandSortDir === 'asc' ? Infinity : -Infinity);
        case 'rmsErrorCm1':
          return r.rmsErrorCm1 ?? (bandSortDir === 'asc' ? Infinity : -Infinity);
        case 'maxAbsErrorCm1':
          return r.maxAbsErrorCm1 ?? (bandSortDir === 'asc' ? Infinity : -Infinity);
      }
    };
    return [...base].sort((a, b) => {
      const av = getVal(a);
      const bv = getVal(b);
      if (av !== bv) return (av - bv) * mult;
      return a.lineCm1 - b.lineCm1;
    });
  }, [perBandSummary, bandFilterMissingOnly, bandSortKey, bandSortDir, effectiveXAxisUnit]);

  const toggleBandSort = (key: BandSortKey) => {
    if (bandSortKey === key) {
      setBandSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setBandSortKey(key);
      setBandSortDir(key === 'lineCm1' || key === 'detectionRatePct' ? 'asc' : 'desc');
    }
  };

  const chartHeight = standalone ? 420 : 310;

  // Full X/Y domain across all points in CalInfo.txt in the active X-axis unit
  const fullDomain = useMemo(() => {
    if (!stats) {
      return { xMin: 0, xMax: 1, yMin: -1, yMax: 1 };
    }
    let minX = stats.minLineCm1;
    let maxX = stats.maxLineCm1;
    if (effectiveXAxisUnit === 'ramanShift' && resolvedLaser) {
      const s1 = resolvedLaser.wavenumberCm1 - stats.maxLineCm1;
      const s2 = resolvedLaser.wavenumberCm1 - stats.minLineCm1;
      minX = Math.min(s1, s2);
      maxX = Math.max(s1, s2);
    }
    const xSpan = Math.max(10, maxX - minX);
    const xPad = xSpan * 0.04;
    let rawYMin = Math.min(0, stats.minErrorCm1);
    let rawYMax = Math.max(0, stats.maxErrorCm1);
    if (effectiveChromaticMode === 'extended' && extendedChromatic) {
      rawYMin = 0;
      rawYMax = 0;
      for (let i = 0; i < extendedChromatic.errorRows.length; i++) {
        if (excludedIndices.has(i)) continue;
        const e = extendedChromatic.errorRows[i].errorCm1;
        if (e < rawYMin) rawYMin = e;
        if (e > rawYMax) rawYMax = e;
      }
    }
    const ySpan = Math.max(0.05, rawYMax - rawYMin);
    const yPad = ySpan * 0.14;
    return {
      xMin: minX - xPad,
      xMax: maxX + xPad,
      yMin: rawYMin - yPad,
      yMax: rawYMax + yPad,
    };
  }, [stats, effectiveXAxisUnit, resolvedLaser, effectiveChromaticMode, extendedChromatic, excludedIndices]);

  // Rolling 10%-window unique-X density profile computed strictly over the full calibration X-axis range
  // (independent of Y values, point multiplicity, zoom window, and mouse movement)
  const densityProfile = useMemo(() => {
    if (activeCalInfo.errorRows.length === 0) {
      return computeXPositionDensityProfile([], fullDomain.xMin, fullDomain.xMax);
    }
    const xValues = activeCalInfo.errorRows.map((row) =>
      effectiveXAxisUnit === 'ramanShift' && resolvedLaser
        ? resolvedLaser.wavenumberCm1 - row.lineCm1
        : row.lineCm1,
    );
    return computeXPositionDensityProfile(xValues, fullDomain.xMin, fullDomain.xMax);
  }, [activeCalInfo.errorRows, fullDomain.xMin, fullDomain.xMax, effectiveXAxisUnit, resolvedLaser]);

  const heatmapGradientStops = useMemo(() => {
    if (!densityProfile.enabled) return [];
    return densityProfile.samples.map((s) => ({
      offsetPct: (s.fraction * 100).toFixed(2),
      color: mapRelativeDensityToColor(s.relativeDensity).color,
    }));
  }, [densityProfile]);

  const isHeatmapActive = showXDensity && densityProfile.enabled && heatmapGradientStops.length > 0;

  const visibleIndexedRows = useMemo(() => {
    if (!zoomRange) return indexedErrorRows;
    const [zMin, zMax] = zoomRange;
    return indexedErrorRows.filter(({ row: r }) => {
      const x =
        effectiveXAxisUnit === 'ramanShift' && resolvedLaser
          ? resolvedLaser.wavenumberCm1 - r.lineCm1
          : r.lineCm1;
      return x >= zMin && x <= zMax;
    });
  }, [indexedErrorRows, zoomRange, effectiveXAxisUnit, resolvedLaser]);

  const viewDomain = useMemo(() => {
    const xMin = zoomRange ? Math.min(zoomRange[0], zoomRange[1]) : fullDomain.xMin;
    const xMax = zoomRange ? Math.max(zoomRange[0], zoomRange[1]) : fullDomain.xMax;

    let yMin = fullDomain.yMin;
    let yMax = fullDomain.yMax;
    if (yZoomRange) {
      yMin = Math.min(yZoomRange[0], yZoomRange[1]);
      yMax = Math.max(yZoomRange[0], yZoomRange[1]);
      if (yMax <= yMin) yMax = yMin + 0.05;
    } else if (zoomRange) {
      let localMin = 0;
      let localMax = 0;
      if (visibleIndexedRows.length > 0) {
        for (const { row: r } of visibleIndexedRows) {
          if (r.errorCm1 < localMin) localMin = r.errorCm1;
          if (r.errorCm1 > localMax) localMax = r.errorCm1;
        }
      } else {
        localMin = fullDomain.yMin;
        localMax = fullDomain.yMax;
      }
      const ySpan = Math.max(0.04, localMax - localMin);
      const yPad = ySpan * 0.14;
      yMin = localMin - yPad;
      yMax = localMax + yPad;
    }

    return {
      xMin,
      xMax: xMax <= xMin ? xMin + 1 : xMax,
      yMin,
      yMax,
    };
  }, [fullDomain, visibleIndexedRows, zoomRange, yZoomRange]);

  const yTicks = useMemo(
    () => niceTicks(viewDomain.yMin, viewDomain.yMax, standalone ? 7 : 5),
    [viewDomain.yMin, viewDomain.yMax, standalone],
  );

  const marginLeft = useMemo(() => {
    let maxChars = 4;
    for (const t of yTicks) {
      const len = formatErrorTick(t).length;
      if (len > maxChars) maxChars = len;
    }
    return Math.max(54, Math.ceil(maxChars * 6.8 + 30));
  }, [yTicks]);

  const plotW = Math.max(120, chartWidth - marginLeft - MARGIN_RIGHT);
  const plotH = Math.max(120, chartHeight - MARGIN_TOP - MARGIN_BOTTOM);

  const xTicks = useMemo(
    () => niceTicks(viewDomain.xMin, viewDomain.xMax, Math.max(4, Math.min(9, Math.floor(plotW / 115)))),
    [viewDomain.xMin, viewDomain.xMax, plotW],
  );

  const mapX = (x: number) =>
    marginLeft + ((x - viewDomain.xMin) / Math.max(1e-9, viewDomain.xMax - viewDomain.xMin)) * plotW;

  const mapY = (y: number) =>
    MARGIN_TOP +
    plotH -
    ((y - viewDomain.yMin) / Math.max(1e-9, viewDomain.yMax - viewDomain.yMin)) * plotH;

  const invX = (svgX: number) =>
    viewDomain.xMin + ((svgX - marginLeft) / Math.max(1, plotW)) * (viewDomain.xMax - viewDomain.xMin);

  // Batch red 'x' cross markers into a single SVG path for instant rendering at any point count,
  // while separating active-step markers (blue) and excluded outlier markers (muted dashed).
  const { baseCrossPath, extendedCrossPath, activeStepPoints, excludedPoints } = useMemo(() => {
    const parts: string[] = [];
    const extParts: string[] = [];
    const activePts: Array<{ row: GratingCalErrorRow; key: string; sx: number; sy: number }> = [];
    const exclPts: Array<{ row: GratingCalErrorRow; key: string; sx: number; sy: number }> = [];
    const arm = 3.2;

    for (const { row, index, key } of visibleIndexedRows) {
      const sx = mapX(getRowX(row));
      const sy = mapY(row.errorCm1);
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;

      if (excludedPointKeys.has(key)) {
        exclPts.push({ row, key, sx, sy });
        continue;
      }

      if (effectiveChromaticMode !== 'standard' && extendedChromatic) {
        const extRow = extendedChromatic.errorRows[index];
        if (extRow) {
          const esy = mapY(extRow.errorCm1);
          if (Number.isFinite(esy)) {
            extParts.push(
              `M${(sx - arm).toFixed(1)} ${(esy - arm).toFixed(1)}L${(sx + arm).toFixed(1)} ${(esy + arm).toFixed(1)}M${(sx - arm).toFixed(1)} ${(esy + arm).toFixed(1)}L${(sx + arm).toFixed(1)} ${(esy - arm).toFixed(1)}`,
            );
          }
        }
      }

      const isActiveStep =
        activeMotorStep !== null &&
        Number.isFinite(activeMotorStep) &&
        Math.abs(row.step - activeMotorStep) <= 2.5;

      if (isActiveStep) {
        activePts.push({ row, key, sx, sy });
      } else {
        const x1 = (sx - arm).toFixed(1);
        const x2 = (sx + arm).toFixed(1);
        const y1 = (sy - arm).toFixed(1);
        const y2 = (sy + arm).toFixed(1);
        parts.push(`M${x1} ${y1}L${x2} ${y2}M${x1} ${y2}L${x2} ${y1}`);
      }
    }

    return {
      baseCrossPath: parts.join(''),
      extendedCrossPath: extParts.join(''),
      activeStepPoints: activePts,
      excludedPoints: exclPts,
    };
  }, [
    visibleIndexedRows,
    excludedPointKeys,
    activeMotorStep,
    viewDomain,
    plotW,
    plotH,
    marginLeft,
    effectiveXAxisUnit,
    resolvedLaser,
    effectiveChromaticMode,
    extendedChromatic,
  ]);

  const selectedPoint = useMemo(() => {
    if (!selectedPointKey) return null;
    const match = indexedErrorRows.find((item) => item.key === selectedPointKey);
    if (!match) return null;
    return {
      ...match,
      sx: mapX(getRowX(match.row)),
      sy: mapY(match.row.errorCm1),
      isExcluded: excludedPointKeys.has(match.key),
    };
  }, [selectedPointKey, indexedErrorRows, excludedPointKeys, viewDomain, plotW, plotH, marginLeft, effectiveXAxisUnit, resolvedLaser]);

  const togglePointOutlier = (key: string) => {
    setExcludedPointKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
    setRecalcError(null);
    if (recalculatedCalInfo) {
      setRecalcDirty(true);
    }
  };

  const handleRecalculateWithoutOutliers = (objectiveOverride?: CalibrationFitObjective) => {
    const nextObjective = objectiveOverride ?? fitObjective;
    if (objectiveOverride) {
      setFitObjective(objectiveOverride);
    }
    try {
      const weighting =
        nextObjective === 'balanced' || nextObjective === 'equal-band'
          ? 'weighted'
          : 'unweighted';
      const weightingAxes =
        nextObjective === 'equal-band'
          ? { weightX: false, weightY: true }
          : nextObjective === 'balanced'
            ? { weightX: true, weightY: true }
            : undefined;
      const result = refitGratingCalInfoWithoutOutliers(calInfo, excludedIndices, {
        objective: nextObjective,
        weighting,
        weightingAxes,
      });
      setRecalculatedCalInfo(result.calInfo);
      setParamOverrides({});
      setTunerDrafts({});
      setRecalcDirty(false);
      setRecalcError(null);
      setSelectedPointKey(null);
      onRecalculatedCalInfo?.(result.calInfo);
    } catch (err) {
      setRecalcError(
        err instanceof Error ? err.message : 'Unable to recalculate parameters without excluded points.',
      );
    }
  };

  const handleResetRefitOnly = () => {
    setRecalculatedCalInfo(null);
    setRecalcDirty(false);
    setRecalcError(null);
    setParamOverrides({});
    setTunerDrafts({});
    onRecalculatedCalInfo?.(null);
  };

  const handleRestoreAllOutliers = () => {
    setExcludedPointKeys(new Set());
    setRecalculatedCalInfo(null);
    setRecalcDirty(false);
    setRecalcError(null);
    setParamOverrides({});
    setTunerDrafts({});
    setSelectedPointKey(null);
    onRecalculatedCalInfo?.(null);
  };

  const plotBox: PlotBox = {
    left: marginLeft,
    top: MARGIN_TOP,
    width: plotW,
    height: plotH,
  };

  const visibleSvgPoints = useMemo(
    () =>
      visibleIndexedRows.map((item) => ({
        key: item.key,
        row: item.row,
        sx: mapX(getRowX(item.row)),
        sy: mapY(item.row.errorCm1),
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleIndexedRows, viewDomain, plotW, plotH, marginLeft, effectiveXAxisUnit, resolvedLaser],
  );

  const outlierDragPreview = useMemo(() => {
    if (!dragSelection || !removeOutliersMode) return null;
    const rect = computeOutlierBoxRect(
      { x: dragSelection.startX, y: dragSelection.startY },
      { x: dragSelection.currentX, y: dragSelection.currentY },
      plotBox,
      6,
    );
    if (!rect.active) return null;
    const matchedKeys = selectPointKeysInBox(visibleSvgPoints, rect, 3);
    const matchedSet = new Set(matchedKeys);
    const willRestore =
      matchedKeys.length > 0 && matchedKeys.every((key) => excludedPointKeys.has(key));
    return {
      rect,
      matchedKeys,
      matchedSet,
      willRestore,
    };
  }, [dragSelection, removeOutliersMode, plotBox.left, plotBox.top, plotBox.width, plotBox.height, visibleSvgPoints, excludedPointKeys]);

  const getSvgCoords = (e: React.PointerEvent<SVGSVGElement>): { x: number; y: number } | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((e.clientX - rect.left) / rect.width) * chartWidth,
      y: ((e.clientY - rect.top) / rect.height) * chartHeight,
    };
  };

  const findNearestPoint = (
    svgX: number,
    svgY: number,
  ): { row: GratingCalErrorRow; key: string } | null => {
    if (
      svgX < marginLeft - 10 ||
      svgX > marginLeft + plotW + 10 ||
      svgY < MARGIN_TOP - 10 ||
      svgY > MARGIN_TOP + plotH + 10
    ) {
      return null;
    }
    let best: { row: GratingCalErrorRow; key: string } | null = null;
    let bestDistSq = 28 * 28; // 28px magnetic hover radius
    for (const item of visibleIndexedRows) {
      const dx = mapX(getRowX(item.row)) - svgX;
      const dy = mapY(item.row.errorCm1) - svgY;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        best = { row: item.row, key: item.key };
      }
    }
    return best;
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const coords = getSvgCoords(e);
    if (!coords) return;
    const clamped = clampToPlotBox(coords, plotBox);
    if (dragSelection) {
      setDragSelection((prev) =>
        prev ? { ...prev, currentX: clamped.x, currentY: clamped.y } : null,
      );
      return;
    }
    setHoveredRow(findNearestPoint(coords.x, coords.y));
    if (
      coords.x >= marginLeft &&
      coords.x <= marginLeft + plotW &&
      coords.y >= MARGIN_TOP &&
      coords.y <= MARGIN_TOP + plotH
    ) {
      setHoveredPlotX(invX(coords.x));
    } else {
      setHoveredPlotX(null);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const coords = getSvgCoords(e);
    if (!coords) return;
    const clamped = clampToPlotBox(coords, plotBox);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
    setDragSelection({
      startX: clamped.x,
      startY: clamped.y,
      currentX: clamped.x,
      currentY: clamped.y,
      startClientX: e.clientX,
      startClientY: e.clientY,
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
    const coords = getSvgCoords(e);
    const clientMovedPx = Math.max(
      Math.abs(e.clientX - dragSelection.startClientX),
      Math.abs(e.clientY - dragSelection.startClientY),
    );
    const endPoint = coords
      ? clampToPlotBox(coords, plotBox)
      : { x: dragSelection.currentX, y: dragSelection.currentY };

    if (removeOutliersMode) {
      const boxRect =
        clientMovedPx >= 8
          ? computeOutlierBoxRect(
              { x: dragSelection.startX, y: dragSelection.startY },
              endPoint,
              plotBox,
              6,
            )
          : { active: false, x: 0, y: 0, width: 0, height: 0 };

      if (boxRect.active) {
        const matchedKeys = selectPointKeysInBox(visibleSvgPoints, boxRect, 3);
        if (matchedKeys.length > 0) {
          const allAlreadyExcluded = matchedKeys.every((key) => excludedPointKeys.has(key));
          setExcludedPointKeys((prev) => {
            const next = new Set(prev);
            for (const key of matchedKeys) {
              if (allAlreadyExcluded) {
                next.delete(key);
              } else {
                next.add(key);
              }
            }
            return next;
          });
          setRecalcError(null);
          if (recalculatedCalInfo) {
            setRecalcDirty(true);
          }
        }
        setSelectedPointKey(null);
      } else if (coords) {
        const clicked = findNearestPoint(coords.x, coords.y);
        if (clicked) {
          setSelectedPointKey((prev) => (prev === clicked.key ? null : clicked.key));
        } else {
          setSelectedPointKey(null);
        }
      }
    } else {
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
        if (result.xRange && result.xRange[1] - result.xRange[0] > 1) {
          setZoomRange(result.xRange);
        }
        if (result.yRange && result.yRange[1] - result.yRange[0] > 1e-4) {
          setYZoomRange(result.yRange);
        }
        setSelectedPointKey(null);
      } else if (coords) {
        const clicked = findNearestPoint(coords.x, coords.y);
        if (clicked) {
          if (!onSelectMotorStep) {
            setSelectedPointKey((prev) => (prev === clicked.key ? null : clicked.key));
          } else {
            onSelectMotorStep(clicked.row.step);
          }
        } else {
          setSelectedPointKey(null);
        }
      }
    }

    setDragSelection(null);
  };

  const originalBaseRmsValue = calInfo.rmsDeviation ?? originalStats?.computedRmsCm1 ?? null;
  const baseRmsValue = activeCalInfo.rmsDeviation ?? stats?.computedRmsCm1 ?? null;
  const rmsValue = hasExcludedOutliers ? outlierMetrics.rmsCm1 : baseRmsValue;
  const outlierDeltaRms =
    hasExcludedOutliers && originalBaseRmsValue !== null && rmsValue !== null
      ? rmsValue - originalBaseRmsValue
      : null;
  const zeroY = mapY(0);
  const showZeroLine = zeroY >= MARGIN_TOP && zeroY <= MARGIN_TOP + plotH;
  const plusRmsY = rmsValue !== null ? mapY(rmsValue) : null;
  const minusRmsY = rmsValue !== null ? mapY(-rmsValue) : null;
  const extPlusRmsY =
    effectiveChromaticMode !== 'standard' && extendedChromatic
      ? mapY(extendedChromatic.rmsDeviation)
      : null;
  const extMinusRmsY =
    effectiveChromaticMode !== 'standard' && extendedChromatic
      ? mapY(-extendedChromatic.rmsDeviation)
      : null;

  const hoveredSvg = hoveredRow
    ? { x: mapX(getRowX(hoveredRow.row)), y: mapY(hoveredRow.row.errorCm1) }
    : null;

  const hoveredDensity =
    isHeatmapActive && hoveredPlotX !== null
      ? lookupXDensityAt(densityProfile, hoveredPlotX)
      : null;

  const wrapperClass = standalone && !noOuterPadding ? 'p-4 lg:p-6 space-y-4 max-w-6xl mx-auto' : '';

  return (
    <div className={wrapperClass}>
      <section
        data-testid="calinfo-error-scatter"
        aria-label="Calibration Error Scatter Plot"
        className="bg-white border border-slate-200 rounded overflow-hidden"
      >
        {/* Header Bar */}
        <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {collapsible && !standalone && (
              <button
                type="button"
                onClick={() => setCollapsed((prev) => !prev)}
                aria-expanded={!collapsed}
                aria-label={collapsed ? 'Expand calibration error scatter plot' : 'Collapse calibration error scatter plot'}
                className="p-0.5 rounded text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 cursor-pointer transition-colors"
              >
                {collapsed ? (
                  <ChevronRight className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-4 h-4" aria-hidden="true" />
                )}
              </button>
            )}

            <Ruler className="w-3.5 h-3.5 text-indigo-600 shrink-0" aria-hidden="true" />
            <h2 className="text-xs font-semibold text-slate-800 uppercase tracking-wider whitespace-nowrap">
              Calibration Error Scatter Plot
            </h2>
            <span
              data-testid="calinfo-scatter-filename"
              title={fileName}
              className="font-mono text-[11px] font-medium px-1.5 py-0.5 rounded bg-white border border-indigo-200 text-indigo-900 truncate max-w-[240px]"
            >
              {fileName}
            </span>
            {isBuilt && (
              <span
                data-testid="calinfo-scatter-built-tag"
                title={
                  calInfo.sourceDetail ??
                  (buildMethod === 'scansWeighted'
                    ? 'Weighted Levenberg-Marquardt fit from GratingCalData scans and .lns (balanced by band count and dispersion)'
                    : buildMethod === 'scansAndLines'
                      ? 'Unweighted Levenberg-Marquardt fit from GratingCalData scans and .lns'
                      : buildMethod === 'registry'
                        ? 'Calibration parameters read from the latest loaded .reg / .rrg file'
                        : 'Calibration parameters read from embedded GratingCalData WDF blocks')
                }
                className={`font-mono text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded border whitespace-nowrap ${
                  buildMethod === 'scansWeighted'
                    ? 'border-violet-300 bg-violet-50 text-violet-800'
                    : buildMethod === 'registry'
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                      : 'border-teal-300 bg-teal-50 text-teal-800'
                }`}
              >
                {buildMethod === 'scansWeighted'
                  ? calInfo.weightingAxes
                    ? `Scans + .lns · Weighted (${formatCalibrationWeightingAxesLabel(calInfo.weightingAxes)})`
                    : 'Scans + .lns · Weighted'
                  : buildMethod === 'scansAndLines'
                    ? 'Scans + .lns · Unweighted'
                    : buildMethod === 'registry'
                      ? (registryBadgeLabel ?? 'Latest .reg')
                      : '.wdf File'}
              </span>
            )}
            {calInfo.laserName && (
              <span className="font-mono text-[11px] text-slate-600 whitespace-nowrap">
                {calInfo.laserName}
              </span>
            )}
            <span className="font-mono text-[11px] text-slate-500 whitespace-nowrap">
              {calInfo.gratingName ?? `${calInfo.grooveDensity} l/mm`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
            {stats && (
              <span
                data-testid="calinfo-scatter-summary"
                className="font-mono text-[11px] tabular-nums text-slate-600 whitespace-nowrap"
              >
                {hasExcludedOutliers
                  ? `${outlierMetrics.includedCount.toLocaleString()}/${stats.pointCount.toLocaleString()} pts`
                  : `${stats.pointCount.toLocaleString()} pts`}{' '}
                · {hasExcludedOutliers ? outlierMetrics.uniqueBandCount : stats.uniqueBandCount} bands ·{' '}
                {hasExcludedOutliers ? outlierMetrics.uniqueStepCount : stats.uniqueStepCount} steps
                {rmsValue !== null && (
                  <>
                    {' · '}
                    <strong
                      data-testid="calinfo-scatter-rms"
                      className={`font-semibold ${hasExcludedOutliers ? 'text-emerald-700' : 'text-slate-900'}`}
                    >
                      RMS {rmsValue.toFixed(4)} cm⁻¹
                    </strong>
                  </>
                )}
              </span>
            )}

            {/* Scatter Plot X-Axis Unit Selector (Abs. cm^-1 / Raman Shift) */}
            <div
              role="group"
              aria-label="Scatter plot X-axis unit"
              data-testid="calinfo-scatter-xaxis-toggle"
              className="inline-flex rounded border border-slate-200 bg-slate-100/80 p-0.5"
            >
              <button
                type="button"
                data-testid="scatter-unit-wavenumber"
                onClick={() => setXAxisUnit('wavenumber')}
                aria-pressed={effectiveXAxisUnit === 'wavenumber'}
                className={`px-2 py-0.5 text-[11px] font-medium rounded-xs whitespace-nowrap transition-colors cursor-pointer ${
                  effectiveXAxisUnit === 'wavenumber'
                    ? 'bg-white text-blue-600 border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900 border border-transparent'
                }`}
              >
                Abs. cm⁻¹
              </button>
              <button
                type="button"
                data-testid="scatter-unit-ramanShift"
                disabled={!resolvedLaser}
                onClick={() => setXAxisUnit('ramanShift')}
                aria-pressed={effectiveXAxisUnit === 'ramanShift'}
                title={
                  resolvedLaser
                    ? `Display X-axis as Raman Shift using ${Number(resolvedLaser.wavelengthNm.toFixed(2))} nm (${resolvedLaser.wavenumberCm1.toFixed(2)} cm⁻¹)`
                    : 'Laser wavelength/wavenumber could not be determined'
                }
                className={`px-2 py-0.5 text-[11px] font-medium rounded-xs whitespace-nowrap transition-colors ${
                  !resolvedLaser
                    ? 'text-slate-400 border border-transparent cursor-not-allowed opacity-60'
                    : effectiveXAxisUnit === 'ramanShift'
                      ? 'bg-white text-blue-600 border border-slate-200 cursor-pointer'
                      : 'text-slate-600 hover:text-slate-900 border border-transparent cursor-pointer'
                }`}
              >
                Raman Shift
              </button>
            </div>

            <label
              className={`inline-flex items-center gap-1.5 px-2 py-1 rounded border text-[11px] font-medium select-none whitespace-nowrap transition-colors ${
                !densityProfile.enabled
                  ? 'bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed'
                  : showXDensity
                    ? 'bg-sky-50/70 border-sky-300 text-slate-800 cursor-pointer'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer'
              }`}
              title={
                densityProfile.enabled
                  ? 'Show subtle background heatmap of unique calibration X-position density (10% rolling window)'
                  : 'Requires at least 2 unique calibration X positions to calculate X-axis density'
              }
            >
              <input
                type="checkbox"
                data-testid="toggle-x-density"
                checked={showXDensity && densityProfile.enabled}
                disabled={!densityProfile.enabled}
                onChange={(e) => setShowXDensity(e.target.checked)}
                className="accent-indigo-600 rounded-xs cursor-pointer disabled:cursor-not-allowed"
              />
              <span>Show X Density</span>
            </label>

            <button
              type="button"
              data-testid="toggle-remove-outliers"
              onClick={() => {
                setRemoveOutliersMode((prev) => {
                  const next = !prev;
                  if (!next) setSelectedPointKey(null);
                  return next;
                });
              }}
              aria-pressed={removeOutliersMode}
              disabled={activeCalInfo.errorRows.length === 0}
              title="Click plot points to remove or restore outliers from the RMS calculation"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                removeOutliersMode
                  ? 'bg-rose-50 border-rose-300 text-rose-900'
                  : hasExcludedOutliers
                    ? 'bg-rose-50/70 border-rose-300 text-rose-800 hover:bg-rose-100/70'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <FilterX className="w-3 h-3" aria-hidden="true" />
              <span>
                Remove Outliers{hasExcludedOutliers ? ` (${outlierMetrics.excludedCount})` : ''}
              </span>
            </button>

            <button
              type="button"
              data-testid="toggle-chromatic-compare"
              onClick={() => setShowChromaticCompare((prev) => !prev)}
              aria-pressed={showChromaticCompare}
              disabled={activeCalInfo.errorRows.length < 12}
              title="Compare the standard 10-parameter WiRE F(step) model against the optional 11-parameter Extended Chromatic F(1/λ²) model"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                showChromaticCompare
                  ? 'bg-emerald-50 border-emerald-400 text-emerald-900'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <GitCompare className="w-3 h-3" aria-hidden="true" />
              <span>Chromatic Model</span>
            </button>

            <button
              type="button"
              data-testid="toggle-param-tuner"
              onClick={() => setShowTuner((prev) => !prev)}
              aria-pressed={showTuner}
              title="Interactively adjust optical calibration parameters and preview RMS and residuals live"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors ${
                showTuner
                  ? 'bg-amber-50 border-amber-300 text-amber-900'
                  : evaluatedCal.isModified
                    ? 'bg-amber-50/70 border-amber-300 text-amber-800 hover:bg-amber-100/70'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Wrench className="w-3 h-3" aria-hidden="true" />
              <span>{evaluatedCal.isModified ? 'Tune (Live)' : 'Tune'}</span>
            </button>

            <button
              type="button"
              data-testid="toggle-band-summary"
              onClick={() => setShowBandSummary((prev) => !prev)}
              aria-pressed={showBandSummary}
              disabled={perBandSummary.length === 0}
              title="Inspect per-band residual errors and Found vs Missing sweep counts"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                showBandSummary
                  ? 'bg-blue-50 border-blue-300 text-blue-900'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Table2 className="w-3 h-3" aria-hidden="true" />
              <span>
                Bands{perBandSummary.length > 0 ? ` (${perBandSummary.length})` : ''}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setShowParams((prev) => !prev)}
              aria-pressed={showParams}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors ${
                showParams
                  ? 'bg-indigo-50 border-indigo-300 text-indigo-900'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-3 h-3" aria-hidden="true" />
              <span>Parameters</span>
            </button>

            {onDownloadCalInfo && (
              <button
                type="button"
                data-testid="download-calinfo-scatter-btn"
                onClick={() =>
                  onDownloadCalInfo(
                    evaluatedCal.isModified || hasExcludedOutliers || recalculatedCalInfo !== null
                      ? outlierFilteredCalInfo
                      : undefined,
                  )
                }
                title={
                  evaluatedCal.isModified || hasExcludedOutliers || recalculatedCalInfo !== null
                    ? `Download ${fileName} with current adjustments`
                    : `Download ${fileName}`
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-700 cursor-pointer whitespace-nowrap transition-colors"
              >
                <Download className="w-3 h-3" aria-hidden="true" />
                <span>Download .txt</span>
              </button>
            )}

            {standalone && onBackToSpectrum && (
              <button
                type="button"
                onClick={onBackToSpectrum}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-700 cursor-pointer whitespace-nowrap transition-colors"
              >
                <ArrowLeft className="w-3 h-3" aria-hidden="true" />
                <span>Spectrum View</span>
              </button>
            )}
          </div>
        </div>

        {!collapsed && (
          <>
            {/* Interactive Parameter Tuner Panel (Live RMS & Scatter Preview) */}
            {showTuner && (
              <div
                data-testid="calinfo-param-tuner"
                className="px-4 py-3 bg-amber-50/40 border-b border-amber-200/80 space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-700">
                      Interactive Optical Parameter Tuner
                    </span>
                    <span
                      data-testid="tuner-live-rms"
                      className="font-mono tabular-nums text-[11px] text-slate-700 flex flex-wrap items-center gap-1.5"
                    >
                      <span>
                        Base RMS:{' '}
                        <strong className="font-semibold text-slate-900">
                          {evaluatedCal.baseRmsDeviation !== null
                            ? `${evaluatedCal.baseRmsDeviation.toFixed(4)}`
                            : '—'}
                        </strong>
                      </span>
                      <span className="text-slate-400">→</span>
                      <span>
                        Live RMS:{' '}
                        <strong
                          className={`font-semibold ${
                            !evaluatedCal.isModified
                              ? 'text-slate-900'
                              : evaluatedCal.deltaRmsCm1 !== null && evaluatedCal.deltaRmsCm1 < -1e-4
                                ? 'text-emerald-700'
                                : 'text-amber-900'
                          }`}
                        >
                          {evaluatedCal.rmsDeviation !== null
                            ? `${evaluatedCal.rmsDeviation.toFixed(4)} cm⁻¹`
                            : '—'}
                        </strong>
                      </span>
                      {evaluatedCal.isModified && evaluatedCal.deltaRmsCm1 !== null && (
                        <span
                          className={`px-1.5 py-0.5 rounded font-semibold text-[10px] ${
                            evaluatedCal.deltaRmsCm1 < -1e-4
                              ? 'bg-emerald-100 text-emerald-800'
                              : evaluatedCal.deltaRmsCm1 > 1e-4
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          Δ {evaluatedCal.deltaRmsCm1 >= 0 ? '+' : ''}
                          {evaluatedCal.deltaRmsCm1.toFixed(4)} cm⁻¹
                        </span>
                      )}
                    </span>
                  </div>

                  <button
                    type="button"
                    data-testid="tuner-reset-btn"
                    disabled={!evaluatedCal.isModified}
                    onClick={() => {
                      setParamOverrides({});
                      setTunerDrafts({});
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-700 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <RotateCcw className="w-3 h-3" aria-hidden="true" />
                    <span>Reset to base</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                  {(
                    [
                      {
                        key: 'zeroOffsetDeg' as const,
                        label: 'Zero Offset (°)',
                        base: workingBaseCalInfo.zeroOffsetDeg,
                        value: activeCalInfo.zeroOffsetDeg,
                        min: workingBaseCalInfo.zeroOffsetDeg - 0.15,
                        max: workingBaseCalInfo.zeroOffsetDeg + 0.15,
                        step: 0.0005,
                        digits: 5,
                      },
                      {
                        key: 'includedAngleDeg' as const,
                        label: 'Included Angle (°)',
                        base: workingBaseCalInfo.includedAngleDeg,
                        value: activeCalInfo.includedAngleDeg,
                        min: workingBaseCalInfo.includedAngleDeg - 1.5,
                        max: workingBaseCalInfo.includedAngleDeg + 1.5,
                        step: 0.005,
                        digits: 4,
                      },
                      {
                        key: 'focalLengthMm' as const,
                        label: 'Focal Length (mm)',
                        base: workingBaseCalInfo.focalLengthMm,
                        value: activeCalInfo.focalLengthMm,
                        min: Math.max(10, workingBaseCalInfo.focalLengthMm - 10),
                        max: workingBaseCalInfo.focalLengthMm + 10,
                        step: 0.05,
                        digits: 2,
                      },
                      {
                        key: 'focalLengthCorrection' as const,
                        label: 'Focal Correction',
                        base: workingBaseCalInfo.focalLengthCorrection,
                        value: activeCalInfo.focalLengthCorrection,
                        min: workingBaseCalInfo.focalLengthCorrection - 0.001,
                        max: workingBaseCalInfo.focalLengthCorrection + 0.001,
                        step: 0.000005,
                        digits: 6,
                      },
                      {
                        key: 'lensCorrection0' as const,
                        label: 'Lens 0th Order (c₀)',
                        base: workingBaseCalInfo.lensCorrection[0],
                        value: activeCalInfo.lensCorrection[0],
                        min: workingBaseCalInfo.lensCorrection[0] - 25,
                        max: workingBaseCalInfo.lensCorrection[0] + 25,
                        step: 0.05,
                        digits: 3,
                      },
                    ] as const
                  ).map((param) => {
                    const changed = Math.abs(param.value - param.base) > 1e-22;
                    const draftText = tunerDrafts[param.key];
                    const inputDisplay =
                      draftText !== undefined
                        ? draftText
                        : formatCalParam(param.value, param.digits);
                    return (
                      <div
                        key={param.key}
                        className={`p-2 rounded border bg-white space-y-1.5 min-w-0 ${
                          changed ? 'border-amber-300' : 'border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5 min-w-0">
                          <label
                            htmlFor={`tuner-${param.key}-${svgUid}`}
                            className="text-[11px] font-medium text-slate-700 whitespace-nowrap"
                          >
                            {param.label}
                          </label>
                          {changed && (
                            <span className="text-[10px] font-mono tabular-nums text-amber-700 font-medium whitespace-nowrap">
                              {param.value - param.base >= 0 ? '+' : ''}
                              {formatCalParam(param.value - param.base, Math.min(param.digits, 6))}
                            </span>
                          )}
                        </div>
                        <input
                          type="text"
                          inputMode="decimal"
                          aria-label={`${param.label} value`}
                          data-testid={`tuner-input-${param.key}`}
                          value={inputDisplay}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setTunerDrafts((prev) => ({ ...prev, [param.key]: raw }));
                            const trimmed = raw.trim();
                            if (trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.') {
                              return;
                            }
                            const parsed = Number(trimmed);
                            if (Number.isFinite(parsed)) {
                              setParamOverrides((prev) => ({
                                ...prev,
                                [param.key]: parsed,
                              }));
                            }
                          }}
                          onBlur={() => {
                            setTunerDrafts((prev) => {
                              if (!(param.key in prev)) return prev;
                              const next = { ...prev };
                              delete next[param.key];
                              return next;
                            });
                          }}
                          className="w-full px-2 py-0.5 rounded border border-slate-200 bg-slate-50/70 text-[11px] font-mono tabular-nums text-right text-slate-900 focus:outline-none focus:bg-white focus:border-amber-500"
                        />
                        <input
                          id={`tuner-${param.key}-${svgUid}`}
                          type="range"
                          data-testid={`tuner-slider-${param.key}`}
                          min={param.min}
                          max={param.max}
                          step={param.step}
                          value={Math.max(param.min, Math.min(param.max, param.value))}
                          onChange={(e) => {
                            const nextVal = Number(e.target.value);
                            if (Number.isFinite(nextVal)) {
                              setTunerDrafts((prev) => {
                                if (!(param.key in prev)) return prev;
                                const next = { ...prev };
                                delete next[param.key];
                                return next;
                              });
                              setParamOverrides((prev) => ({
                                ...prev,
                                [param.key]: nextVal,
                              }));
                            }
                          }}
                          className="w-full accent-amber-600 cursor-pointer"
                        />
                        <div className="text-[10px] font-mono tabular-nums text-slate-400 truncate" title={formatCalParam(param.base, param.digits)}>
                          Base {formatCalParam(param.base, param.digits)}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* High-precision (up to 18 decimal places) Lens 1st–5th Order inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 pt-1 border-t border-amber-200/60">
                  {(
                    [
                      { key: 'lensCorrection1' as const, label: 'Lens 1st Order (c₁)', idx: 1 },
                      { key: 'lensCorrection2' as const, label: 'Lens 2nd Order (c₂)', idx: 2 },
                      { key: 'lensCorrection3' as const, label: 'Lens 3rd Order (c₃)', idx: 3 },
                      { key: 'lensCorrection4' as const, label: 'Lens 4th Order (c₄)', idx: 4 },
                      { key: 'lensCorrection5' as const, label: 'Lens 5th Order (c₅)', idx: 5 },
                    ] as const
                  ).map((param) => {
                    const base = workingBaseCalInfo.lensCorrection[param.idx];
                    const value = activeCalInfo.lensCorrection[param.idx];
                    const changed = Math.abs(value - base) > 1e-22;
                    const draftText = tunerDrafts[param.key];
                    const inputDisplay =
                      draftText !== undefined ? draftText : formatCalParam(value, 0);
                    return (
                      <div
                        key={param.key}
                        className={`p-2 rounded border bg-white space-y-1 min-w-0 ${
                          changed ? 'border-amber-300' : 'border-slate-200'
                        }`}
                      >
                        <label
                          htmlFor={`tuner-input-${param.key}-${svgUid}`}
                          className="block text-[11px] font-medium text-slate-700 whitespace-nowrap"
                        >
                          {param.label}
                        </label>
                        <input
                          id={`tuner-input-${param.key}-${svgUid}`}
                          type="text"
                          inputMode="decimal"
                          aria-label={`${param.label} value`}
                          data-testid={`tuner-input-${param.key}`}
                          value={inputDisplay}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setTunerDrafts((prev) => ({ ...prev, [param.key]: raw }));
                            const trimmed = raw.trim();
                            if (trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.') {
                              return;
                            }
                            const parsed = Number(trimmed);
                            if (Number.isFinite(parsed)) {
                              setParamOverrides((prev) => ({
                                ...prev,
                                [param.key]: parsed,
                              }));
                            }
                          }}
                          onBlur={() => {
                            setTunerDrafts((prev) => {
                              if (!(param.key in prev)) return prev;
                              const next = { ...prev };
                              delete next[param.key];
                              return next;
                            });
                          }}
                          className="w-full px-2 py-0.5 rounded border border-slate-200 bg-slate-50/70 text-[11px] font-mono tabular-nums text-right text-slate-900 focus:outline-none focus:bg-white focus:border-amber-500"
                        />
                        <div
                          className="text-[10px] font-mono tabular-nums text-slate-400 truncate"
                          title={`Base ${formatCalParam(base, 0)}`}
                        >
                          Base {formatCalParam(base, 0)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Optional WiRE-style Calibration Parameters Panel */}
            {showParams && (
              <div
                data-testid="calinfo-parameters-panel"
                className="px-4 py-3 bg-slate-50/60 border-b border-slate-200 text-xs"
              >
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {/* Column 1: Spectrometer Calibration Parameters */}
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                      Calibration Parameters
                    </div>
                    <dl className="space-y-1 font-mono tabular-nums text-[11px]">
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 font-sans shrink-0">Offset (deg)</dt>
                        <dd
                          data-testid="calparam-zero-offset"
                          className="text-slate-900 text-right break-all"
                        >
                          {formatCalParam(activeCalInfo.zeroOffsetDeg, 6)}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 font-sans shrink-0">Motor step size</dt>
                        <dd className="text-slate-900 text-right break-all">
                          {formatCalParam(activeCalInfo.motorStepSizeStepsPerDeg, 2)}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 font-sans shrink-0">Included angle (deg)</dt>
                        <dd className="text-slate-900 text-right break-all">
                          {formatCalParam(activeCalInfo.includedAngleDeg, 4)}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 font-sans shrink-0">Focal length (mm)</dt>
                        <dd className="text-slate-900 text-right break-all">
                          {formatCalParam(activeCalInfo.focalLengthMm, 2)}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 font-sans shrink-0">Focal correction</dt>
                        <dd
                          data-testid="calparam-focal-correction"
                          className="text-slate-900 text-right break-all"
                        >
                          {formatCalParam(activeCalInfo.focalLengthCorrection, 6)}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2 pt-1 border-t border-slate-200/80">
                        <dt className="text-slate-800 font-sans font-semibold">
                          RMS Deviation
                          {recalculatedCalInfo && !recalcDirty
                            ? ' (Refitted)'
                            : hasExcludedOutliers
                              ? ' (Filtered)'
                              : ''}
                        </dt>
                        <dd className="text-slate-900 font-semibold">
                          {rmsValue !== null ? `${rmsValue.toFixed(4)} cm⁻¹` : '—'}
                          {hasExcludedOutliers && originalBaseRmsValue !== null && (
                            <span className="ml-1 font-normal text-slate-400">
                              (base {originalBaseRmsValue.toFixed(4)})
                            </span>
                          )}
                        </dd>
                      </div>
                      {activeCalInfo.weightedRmsDeviation != null && !hasExcludedOutliers && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-violet-700 font-sans font-medium">Weighted RMS</dt>
                          <dd className="text-violet-900 font-semibold">
                            {activeCalInfo.weightedRmsDeviation.toFixed(4)} cm⁻¹
                          </dd>
                        </div>
                      )}
                      {(hasExcludedOutliers
                        ? outlierMetrics.equalBandRmsCm1
                        : activeCalInfo.equalBandRmsDeviation) != null && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-slate-500 font-sans">Equal-Band RMS</dt>
                          <dd className="text-slate-800">
                            {(hasExcludedOutliers
                              ? outlierMetrics.equalBandRmsCm1!
                              : activeCalInfo.equalBandRmsDeviation!
                            ).toFixed(4)}{' '}
                            cm⁻¹
                          </dd>
                        </div>
                      )}
                      {activeSpreadStats.maxBandMean !== null && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-slate-500 font-sans">Max Band Mean</dt>
                          <dd className="text-slate-800">
                            {activeSpreadStats.maxBandMean.toFixed(4)} cm⁻¹
                          </dd>
                        </div>
                      )}
                      {activeSpreadStats.maxAbs !== null && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-slate-500 font-sans">Max |Error|</dt>
                          <dd className="text-slate-800">
                            {activeSpreadStats.maxAbs.toFixed(4)} cm⁻¹
                          </dd>
                        </div>
                      )}
                    </dl>

                    {activeCalInfo.errorRows.length >= 10 && (
                      <div className="mt-2 pt-2 border-t border-slate-200/80">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                          10-Param Fit Goal
                        </div>
                        <div
                          role="group"
                          aria-label="Standard 10-parameter fit objective"
                          data-testid="fit-objective-group"
                          className="inline-flex rounded border border-slate-200 bg-white p-0.5"
                        >
                          {(
                            [
                              ['rms', 'Min RMS', 'Classic unweighted least squares (matches WiRE)'],
                              ['equal-band', 'Equal Band', 'Y-weighted (1/N_band) to minimize Equal-Band RMS'],
                              ['balanced', 'Balanced', 'X+Y weighted to pull sparse range ends & worst band means closest to 0'],
                            ] as const
                          ).map(([key, label, tip]) => (
                            <button
                              key={key}
                              type="button"
                              data-testid={`fit-objective-${key}`}
                              onClick={() => handleRecalculateWithoutOutliers(key)}
                              aria-pressed={fitObjective === key}
                              title={tip}
                              className={`px-2 py-0.5 text-[10.5px] font-medium rounded-xs whitespace-nowrap transition-colors cursor-pointer ${
                                fitObjective === key
                                  ? 'bg-indigo-600 text-white'
                                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Column 2: Lens Correction Polynomial (up to 18 decimal places) */}
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                      Lens Correction Parameters
                    </div>
                    <dl className="space-y-1 font-mono tabular-nums text-[11px]">
                      {[
                        'Zero order',
                        'First order',
                        'Second order',
                        'Third order',
                        'Fourth order',
                        'Fifth order',
                      ].map((label, idx) => {
                        const coeff = activeCalInfo.lensCorrection[idx];
                        const formatted = formatCalParam(coeff, 0);
                        return (
                          <div key={label} className="flex justify-between gap-2">
                            <dt className="text-slate-500 font-sans shrink-0">{label}</dt>
                            <dd
                              data-testid={`calparam-lens-${idx}`}
                              title={
                                Number.isFinite(coeff) && coeff !== 0
                                  ? `${formatted} (${coeff.toExponential(6).replace('e', 'E')})`
                                  : formatted
                              }
                              className="text-slate-900 text-right break-all"
                            >
                              {formatted}
                            </dd>
                          </div>
                        );
                      })}
                    </dl>
                  </div>

                  {/* Column 3: Associated Information */}
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                      Calibration Metadata
                    </div>
                    <dl className="space-y-1 font-mono tabular-nums text-[11px]">
                      {activeCalInfo.sourceDetail && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-slate-500 font-sans shrink-0">Parameter Source</dt>
                          <dd className="text-slate-900 truncate" title={activeCalInfo.sourceDetail}>
                            {activeCalInfo.sourceDetail}
                          </dd>
                        </div>
                      )}
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 font-sans">Date / Time</dt>
                        <dd className="text-slate-900 truncate">{activeCalInfo.dateTime ?? '—'}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 font-sans">Instrument / Camera</dt>
                        <dd className="text-slate-900 truncate">
                          {[activeCalInfo.instrumentSerial, activeCalInfo.cameraSerial]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 font-sans">Sweep Range</dt>
                        <dd className="text-slate-900">
                          {activeCalInfo.wavenumberStart !== null &&
                          activeCalInfo.wavenumberEnd !== null
                            ? `${activeCalInfo.wavenumberStart}–${activeCalInfo.wavenumberEnd} cm⁻¹${activeCalInfo.wavenumberStep ? ` (Δ${activeCalInfo.wavenumberStep})` : ''}`
                            : '—'}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 font-sans">Slit / Order</dt>
                        <dd className="text-slate-900">
                          {activeCalInfo.slitWidth !== null ? `${activeCalInfo.slitWidth} µm` : '—'}{' '}
                          · Order {activeCalInfo.spectralOrder}
                        </dd>
                      </div>
                      {stats && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-slate-500 font-sans">Error Min / Max</dt>
                          <dd className="text-slate-900">
                            {hasExcludedOutliers &&
                            outlierMetrics.minErrorCm1 !== null &&
                            outlierMetrics.maxErrorCm1 !== null
                              ? `${formatSignedError(outlierMetrics.minErrorCm1)} / ${formatSignedError(outlierMetrics.maxErrorCm1)} cm⁻¹`
                              : `${formatSignedError(stats.minErrorCm1)} / ${formatSignedError(stats.maxErrorCm1)} cm⁻¹`}
                          </dd>
                        </div>
                      )}
                      {activeCalInfo.linesFile && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-slate-500 font-sans shrink-0">Lines File</dt>
                          <dd
                            className="text-slate-700 truncate"
                            title={activeCalInfo.linesFile}
                          >
                            {activeCalInfo.linesFile.split(/[\\/]/).pop()}
                          </dd>
                        </div>
                      )}
                    </dl>
                  </div>
                </div>
              </div>
            )}

            {/* Per-Band Error & Found vs Missing Summary Table */}
            {showBandSummary && perBandSummary.length > 0 && (
              <div
                data-testid="calinfo-band-summary"
                className="border-b border-slate-200 bg-white text-xs"
              >
                <div className="px-4 py-2 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-700">
                      Per-Band Detection &amp; Residual Summary
                    </span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-600">
                      <strong className="font-semibold text-slate-900">
                        {perBandTotals.bandCount}
                      </strong>{' '}
                      bands · Found{' '}
                      <strong className="font-semibold text-blue-700">
                        {perBandTotals.totalFound}
                      </strong>{' '}
                      / {perBandTotals.totalExpected} expected
                      {perBandTotals.totalMissing > 0 && (
                        <>
                          {' · '}
                          <strong className="font-semibold text-rose-700">
                            {perBandTotals.totalMissing} missing
                          </strong>{' '}
                          across {perBandTotals.bandsWithMissing}{' '}
                          {perBandTotals.bandsWithMissing === 1 ? 'band' : 'bands'}
                        </>
                      )}
                    </span>
                  </div>

                  {perBandTotals.bandsWithMissing > 0 && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 select-none cursor-pointer">
                      <input
                        type="checkbox"
                        data-testid="band-summary-missing-only"
                        checked={bandFilterMissingOnly}
                        onChange={(e) => setBandFilterMissingOnly(e.target.checked)}
                        className="rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                      />
                      <span>Missing only ({perBandTotals.bandsWithMissing})</span>
                    </label>
                  )}
                </div>

                <div className="max-h-64 overflow-auto">
                  <table className="w-full text-left border-collapse">
                    <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      <tr>
                        {(
                          [
                            {
                              key: 'lineCm1' as const,
                              label:
                                effectiveXAxisUnit === 'ramanShift'
                                  ? 'Band (Shift cm⁻¹)'
                                  : 'Band (Abs. cm⁻¹)',
                              align: 'left',
                            },
                            { key: 'foundCount' as const, label: 'Found / Exp', align: 'right' },
                            { key: 'missingCount' as const, label: 'Missing', align: 'right' },
                            { key: 'detectionRatePct' as const, label: 'Rate', align: 'right' },
                            { key: 'meanErrorCm1' as const, label: 'Mean Err', align: 'right' },
                            { key: 'rmsErrorCm1' as const, label: 'Band RMS', align: 'right' },
                            { key: 'maxAbsErrorCm1' as const, label: 'Max |Err|', align: 'right' },
                          ] as const
                        ).map((col) => {
                          const active = bandSortKey === col.key;
                          return (
                            <th
                              key={col.key}
                              className={`px-3 py-1.5 whitespace-nowrap ${
                                col.align === 'right' ? 'text-right' : 'text-left'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => toggleBandSort(col.key)}
                                className={`inline-flex items-center gap-0.5 hover:text-slate-900 cursor-pointer ${
                                  active ? 'text-slate-900' : ''
                                }`}
                              >
                                <span>{col.label}</span>
                                {active &&
                                  (bandSortDir === 'asc' ? (
                                    <ArrowUp className="w-2.5 h-2.5" aria-hidden="true" />
                                  ) : (
                                    <ArrowDown className="w-2.5 h-2.5" aria-hidden="true" />
                                  ))}
                              </button>
                            </th>
                          );
                        })}
                        {onSelectMotorStep && (
                          <th className="px-3 py-1.5 text-right whitespace-nowrap">Inspect</th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono tabular-nums text-[11px]">
                      {sortedBandRows.map((row) => {
                        const rate = row.detectionRatePct;
                        const rateTone =
                          row.foundCount === 0
                            ? 'bg-rose-50 border-rose-200 text-rose-700'
                            : row.missingCount > 0
                              ? 'bg-amber-50 border-amber-200 text-amber-800'
                              : 'bg-blue-50 border-blue-200 text-blue-700';
                        const highRms =
                          row.rmsErrorCm1 !== null &&
                          rmsValue !== null &&
                          row.rmsErrorCm1 > rmsValue * 1.25;
                        const displayBand =
                          effectiveXAxisUnit === 'ramanShift' && row.ramanShiftCm1 !== null
                            ? row.ramanShiftCm1
                            : row.lineCm1;

                        return (
                          <tr
                            key={row.lineCm1}
                            data-testid="band-summary-row"
                            className="hover:bg-slate-50/90 transition-colors"
                          >
                            <td className="px-3 py-1.5 text-slate-900 font-medium whitespace-nowrap">
                              {displayBand.toFixed(2)}
                              {effectiveXAxisUnit === 'ramanShift' && row.ramanShiftCm1 !== null && (
                                <span className="ml-1.5 text-[10px] text-slate-400 font-normal">
                                  ({row.lineCm1.toFixed(1)})
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-1.5 text-right text-slate-700 whitespace-nowrap">
                              <span className="font-semibold text-slate-900">{row.foundCount}</span>
                              <span className="text-slate-400"> / {row.expectedCount}</span>
                            </td>
                            <td className="px-3 py-1.5 text-right whitespace-nowrap">
                              {row.missingCount > 0 ? (
                                <span className="font-semibold text-rose-700">
                                  {row.missingCount}
                                </span>
                              ) : (
                                <span className="text-slate-400">0</span>
                              )}
                            </td>
                            <td className="px-3 py-1.5 text-right whitespace-nowrap">
                              <span
                                className={`inline-block px-1.5 py-0.5 rounded border text-[10px] font-semibold ${rateTone}`}
                              >
                                {rate !== null ? `${Math.round(rate)}%` : '—'}
                              </span>
                            </td>
                            <td className="px-3 py-1.5 text-right text-slate-700 whitespace-nowrap">
                              {row.meanErrorCm1 !== null ? formatSignedError(row.meanErrorCm1) : '—'}
                            </td>
                            <td
                              className={`px-3 py-1.5 text-right whitespace-nowrap ${
                                highRms ? 'text-rose-700 font-semibold' : 'text-slate-900'
                              }`}
                            >
                              {row.rmsErrorCm1 !== null ? row.rmsErrorCm1.toFixed(4) : '—'}
                            </td>
                            <td className="px-3 py-1.5 text-right text-slate-700 whitespace-nowrap">
                              {row.maxAbsErrorCm1 !== null ? row.maxAbsErrorCm1.toFixed(3) : '—'}
                            </td>
                            {onSelectMotorStep && (
                              <td className="px-3 py-1.5 text-right whitespace-nowrap">
                                <div className="inline-flex items-center justify-end gap-1 font-sans">
                                  {row.worstErrorStep !== null && (
                                    <button
                                      type="button"
                                      data-testid="band-jump-worst"
                                      onClick={() => onSelectMotorStep(row.worstErrorStep!)}
                                      title={`Jump to step ${row.worstErrorStep} (worst error ${formatSignedError(row.worstErrorCm1 ?? 0)} cm⁻¹)`}
                                      className="px-1.5 py-0.5 rounded border border-slate-200 bg-white hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-[10px] font-medium text-slate-700 cursor-pointer transition-colors"
                                    >
                                      Worst
                                    </button>
                                  )}
                                  {row.firstMissingStep !== null && (
                                    <button
                                      type="button"
                                      data-testid="band-jump-missing"
                                      onClick={() => onSelectMotorStep(row.firstMissingStep!)}
                                      title={`Jump to step ${row.firstMissingStep} (first missing step for ${row.lineCm1.toFixed(2)} cm⁻¹)`}
                                      className="px-1.5 py-0.5 rounded border border-rose-200 bg-rose-50/70 hover:bg-rose-100 text-[10px] font-medium text-rose-700 cursor-pointer transition-colors"
                                    >
                                      Missing
                                    </button>
                                  )}
                                </div>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeCalInfo.errorRows.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No Error data points were recorded in this calibration file.
              </div>
            ) : (
              <>
                {/* Remove Outliers Status, Batch Recalculate & Adjusted RMS Bar */}
                {(removeOutliersMode || hasExcludedOutliers || recalculatedCalInfo !== null) && (
                  <div
                    data-testid="outlier-mode-bar"
                    className="px-3 py-1.5 bg-rose-50/70 border-b border-rose-200/80 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="inline-flex items-center gap-1 font-semibold text-rose-900">
                        <FilterX className="w-3.5 h-3.5 text-rose-600" aria-hidden="true" />
                        <span>Remove Outliers</span>
                      </span>
                      {hasExcludedOutliers ? (
                        <span
                          data-testid="outlier-rms-comparison"
                          className="font-mono tabular-nums text-[11px] text-slate-700 flex flex-wrap items-center gap-1.5"
                        >
                          <span className="font-sans text-rose-800 font-medium">
                            {outlierMetrics.excludedCount}{' '}
                            {outlierMetrics.excludedCount === 1 ? 'point' : 'points'} excluded
                          </span>
                          <span className="text-slate-300">|</span>
                          <span>
                            Base RMS:{' '}
                            <strong className="font-semibold text-slate-800">
                              {originalBaseRmsValue !== null ? originalBaseRmsValue.toFixed(4) : '—'}
                            </strong>
                          </span>
                          <span className="text-slate-400">→</span>
                          <span>
                            {recalculatedCalInfo && !recalcDirty ? 'Refitted RMS: ' : 'Adjusted RMS: '}
                            <strong
                              data-testid="outlier-adjusted-rms"
                              className="font-semibold text-emerald-700"
                            >
                              {rmsValue !== null ? `${rmsValue.toFixed(4)} cm⁻¹` : '—'}
                            </strong>
                          </span>
                          {outlierDeltaRms !== null && (
                            <span
                              className={`px-1.5 py-0.5 rounded font-semibold text-[10px] ${
                                outlierDeltaRms < -1e-5
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : outlierDeltaRms > 1e-5
                                    ? 'bg-rose-100 text-rose-800'
                                    : 'bg-slate-200 text-slate-700'
                              }`}
                            >
                              Δ {outlierDeltaRms >= 0 ? '+' : ''}
                              {outlierDeltaRms.toFixed(4)} cm⁻¹
                            </span>
                          )}
                          {recalculatedCalInfo && !recalcDirty && (
                            <span
                              data-testid="outlier-refitted-badge"
                              className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 font-sans font-semibold text-[10px]"
                            >
                              Parameters Recalculated
                            </span>
                          )}
                        </span>
                      ) : (
                        <span className="text-[11px] text-rose-800">
                          Click a point or drag a box across the plot to exclude a group of points from RMS.
                        </span>
                      )}
                      {recalcError && (
                        <span
                          data-testid="outlier-recalc-error"
                          className="text-[11px] font-medium text-rose-700"
                        >
                          {recalcError}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {hasExcludedOutliers && (!recalculatedCalInfo || recalcDirty) && (
                          <button
                          type="button"
                          data-testid="recalculate-without-outliers-btn"
                          disabled={outlierMetrics.includedCount < 10}
                          onClick={() => handleRecalculateWithoutOutliers()}
                          title={
                            outlierMetrics.includedCount < 10
                              ? 'At least 10 non-excluded points are required to recalculate parameters'
                              : `Re-run 6-step calibration fit using only the ${outlierMetrics.includedCount} included points`
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                        >
                          <RefreshCw className="w-3 h-3" aria-hidden="true" />
                          <span>Recalculate Parameters</span>
                        </button>
                      )}
                      {recalculatedCalInfo && (
                        <button
                          type="button"
                          data-testid="reset-refit-btn"
                          onClick={handleResetRefitOnly}
                          title="Revert recalculated parameters back to original fit while keeping excluded points"
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-indigo-200 bg-white hover:bg-indigo-50 text-[11px] font-medium text-indigo-800 cursor-pointer transition-colors"
                        >
                          <span>Reset Fit</span>
                        </button>
                      )}
                      {(hasExcludedOutliers || recalculatedCalInfo) && (
                        <button
                          type="button"
                          data-testid="restore-all-outliers-btn"
                          onClick={handleRestoreAllOutliers}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-rose-300 bg-white hover:bg-rose-50 text-[11px] font-medium text-rose-800 cursor-pointer transition-colors"
                        >
                          <RotateCcw className="w-3 h-3" aria-hidden="true" />
                          <span>Restore All</span>
                        </button>
                      )}
                      {removeOutliersMode && (
                        <button
                          type="button"
                          onClick={() => {
                            setRemoveOutliersMode(false);
                            setSelectedPointKey(null);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-700 cursor-pointer transition-colors"
                        >
                          <span>Done</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Optional Extended Chromatic Model F(1/λ²) Comparison Strip */}
                {showChromaticCompare && extendedChromatic && (
                  <div
                    data-testid="chromatic-compare-bar"
                    className="px-3 py-2 bg-emerald-50/75 border-b border-emerald-200/80 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="inline-flex items-center gap-1 font-semibold text-emerald-950">
                        <GitCompare className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                        <span>Extended Chromatic Model (11p · F(1/λ²))</span>
                      </span>

                      <div
                        role="group"
                        aria-label="Chromatic comparison view mode"
                        className="inline-flex rounded border border-emerald-300/80 bg-white p-0.5"
                      >
                        {(
                          [
                            ['standard', 'Standard (10p)'],
                            ['overlay', 'Overlay'],
                            ['extended', 'Extended (11p)'],
                          ] as const
                        ).map(([mode, label]) => (
                          <button
                            key={mode}
                            type="button"
                            data-testid={`chromatic-mode-${mode}`}
                            onClick={() => setChromaticViewMode(mode)}
                            aria-pressed={chromaticViewMode === mode}
                            className={`px-2 py-0.5 text-[10.5px] font-medium rounded-xs whitespace-nowrap transition-colors cursor-pointer ${
                              chromaticViewMode === mode
                                ? 'bg-emerald-600 text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <span className="font-mono tabular-nums text-[11px] text-slate-700 flex flex-wrap items-center gap-1.5">
                        <span>
                          Standard:{' '}
                          <strong className="font-semibold text-slate-800">
                            {extendedChromatic.baselineRmsDeviation !== null
                              ? `${extendedChromatic.baselineRmsDeviation.toFixed(4)} cm⁻¹`
                              : '—'}
                          </strong>
                          {extendedChromatic.baselineMaxBandMeanErrorCm1 !== null && (
                            <span className="text-slate-500">
                              {' '}
                              (max band {extendedChromatic.baselineMaxBandMeanErrorCm1.toFixed(3)})
                            </span>
                          )}
                        </span>
                        <span className="text-slate-400">→</span>
                        <span>
                          Extended:{' '}
                          <strong
                            data-testid="chromatic-extended-rms"
                            className="font-semibold text-emerald-800"
                          >
                            {extendedChromatic.rmsDeviation.toFixed(4)} cm⁻¹
                          </strong>
                          <span className="text-slate-500">
                            {' '}
                            (max band {extendedChromatic.maxBandMeanErrorCm1.toFixed(3)})
                          </span>
                        </span>
                        {extendedChromatic.rmsImprovementPct !== null && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 font-semibold text-[10px]">
                            {extendedChromatic.rmsImprovementPct >= 0 ? '−' : '+'}
                            {Math.abs(extendedChromatic.rmsImprovementPct).toFixed(1)}% RMS
                          </span>
                        )}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] font-mono tabular-nums text-emerald-900/90">
                      <span>
                        F₀={extendedChromatic.focalLengthMm.toFixed(2)} mm · ΔF/F{' '}
                        {extendedChromatic.focalShiftMinPct >= 0 ? '+' : ''}
                        {extendedChromatic.focalShiftMinPct.toFixed(2)}% to{' '}
                        {extendedChromatic.focalShiftMaxPct >= 0 ? '+' : ''}
                        {extendedChromatic.focalShiftMaxPct.toFixed(2)}%
                      </span>
                      <span className="font-sans text-emerald-800/80">
                        Comparison only — Download .txt uses standard 10 WiRE params
                      </span>
                    </div>
                  </div>
                )}

                {/* Live Hover Readout & Legend Strip */}
                <div className="px-3 py-1.5 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="font-mono tabular-nums text-slate-700 flex flex-wrap items-center gap-x-4 gap-y-1">
                    {hoveredRow ? (
                      <>
                        {effectiveXAxisUnit === 'ramanShift' && resolvedLaser ? (
                          <span>
                            <span className="text-slate-500 mr-1">Shift:</span>
                            <strong className="font-semibold text-slate-900">
                              {(resolvedLaser.wavenumberCm1 - hoveredRow.row.lineCm1).toFixed(2)} cm⁻¹
                            </strong>
                            <span className="text-slate-400 ml-1">
                              ({hoveredRow.row.lineCm1.toFixed(2)} Abs.)
                            </span>
                          </span>
                        ) : (
                          <span>
                            <span className="text-slate-500 mr-1">Band:</span>
                            <strong className="font-semibold text-slate-900">
                              {hoveredRow.row.lineCm1.toFixed(2)} cm⁻¹
                            </strong>
                          </span>
                        )}
                        <span>
                          <span className="text-slate-500 mr-1">
                            {effectiveChromaticMode === 'standard' ? 'Error:' : 'Std:'}
                          </span>
                          <strong
                            className={`font-semibold ${
                              Math.abs(hoveredRow.row.errorCm1) <= (rmsValue ?? 0.25)
                                ? 'text-slate-900'
                                : 'text-red-700'
                            }`}
                          >
                            {formatSignedError(hoveredRow.row.errorCm1)} cm⁻¹
                          </strong>
                        </span>
                        {effectiveChromaticMode !== 'standard' &&
                          extendedChromatic && (() => {
                            const matchItem = indexedErrorRows.find((it) => it.key === hoveredRow.key);
                            const extRow = matchItem
                              ? extendedChromatic.errorRows[matchItem.index]
                              : null;
                            if (!extRow) return null;
                            return (
                              <span>
                                <span className="text-emerald-700 mr-1">Ext:</span>
                                <strong className="font-semibold text-emerald-800">
                                  {formatSignedError(extRow.errorCm1)} cm⁻¹
                                </strong>
                              </span>
                            );
                          })()}
                        <span>
                          <span className="text-slate-500 mr-1">Pixel:</span>
                          <span className="text-slate-800">{hoveredRow.row.pixel.toFixed(2)}</span>
                        </span>
                        <span>
                          <span className="text-slate-500 mr-1">Step:</span>
                          <span className="text-slate-800">{hoveredRow.row.step.toLocaleString()}</span>
                        </span>
                        {excludedPointKeys.has(hoveredRow.key) && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 font-sans text-[10px] font-medium">
                            Excluded
                          </span>
                        )}
                      </>
                    ) : hoveredDensity ? null : (
                      <span className="text-slate-500 font-sans">
                        {removeOutliersMode ? (
                          'Drag a box to exclude a group of points · Click a point to remove or restore from RMS'
                        ) : (
                          <>
                            Hover any point for exact {effectiveXAxisUnit === 'ramanShift' ? 'Shift' : 'Band'} / Error / Pixel / Step · Drag to zoom X &amp; Y
                            {onSelectMotorStep
                              ? ' · Click a point to jump to that step'
                              : ' · Click a point to remove from RMS'}
                          </>
                        )}
                      </span>
                    )}

                    {hoveredDensity && (
                      <span
                        data-testid="calinfo-density-hover"
                        className={`inline-flex items-center gap-1.5 text-[11px] ${
                          hoveredRow ? 'pl-3 border-l border-slate-300' : ''
                        }`}
                      >
                        <span className="text-slate-500 font-sans">X Density</span>
                        <span className="text-slate-600">
                          [{Math.round(hoveredDensity.windowStart).toLocaleString()}–
                          {Math.round(hoveredDensity.windowEnd).toLocaleString()} cm⁻¹]:
                        </span>
                        <strong className="font-semibold text-slate-900">
                          {hoveredDensity.uniqueCount} unique
                        </strong>
                        <span className="text-slate-500">
                          / {densityProfile.expectedAverage.toFixed(1)} avg
                        </span>
                        <strong
                          className={`font-semibold ${
                            hoveredDensity.relativeDensity < 0.85
                              ? 'text-blue-700'
                              : hoveredDensity.relativeDensity > 1.15
                                ? 'text-rose-700'
                                : 'text-slate-700'
                          }`}
                        >
                          ({Math.round(hoveredDensity.relativePercent)}%)
                        </strong>
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-slate-600 shrink-0">
                    {effectiveXAxisUnit === 'ramanShift' && resolvedLaser && (
                      <span
                        data-testid="calinfo-scatter-laser-badge"
                        className="text-indigo-700 font-medium tabular-nums"
                      >
                        Laser {Number(resolvedLaser.wavelengthNm.toFixed(2))} nm ({resolvedLaser.wavenumberCm1.toFixed(1)} cm⁻¹)
                      </span>
                    )}
                    {isHeatmapActive && (
                      <span
                        data-testid="calinfo-xdensity-legend"
                        className="inline-flex items-center gap-1.5 font-sans text-[11px] text-slate-600"
                        title={`10% rolling window (${Math.round(densityProfile.windowWidth)} cm⁻¹) across ${densityProfile.totalUniqueCount} unique X positions (avg ${densityProfile.expectedAverage.toFixed(1)}/window)`}
                      >
                        <span className="inline-flex items-center gap-1">
                          <span
                            className="inline-block w-2.5 h-2.5 rounded-xs border border-blue-300/80"
                            style={{ backgroundColor: mapRelativeDensityToColor(0).color }}
                            aria-hidden="true"
                          />
                          <span>Below avg</span>
                        </span>
                        <span
                          className="inline-block w-10 h-2 rounded-xs border border-slate-200"
                          style={{
                            background: `linear-gradient(to right, ${mapRelativeDensityToColor(0).color}, rgb(255, 255, 255), ${mapRelativeDensityToColor(2.2).color})`,
                          }}
                          aria-hidden="true"
                        />
                        <span className="inline-flex items-center gap-1">
                          <span
                            className="inline-block w-2.5 h-2.5 rounded-xs border border-slate-300 bg-white"
                            aria-hidden="true"
                          />
                          <span>Avg</span>
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span
                            className="inline-block w-2.5 h-2.5 rounded-xs border border-rose-300/80"
                            style={{ backgroundColor: mapRelativeDensityToColor(2.2).color }}
                            aria-hidden="true"
                          />
                          <span>Above avg</span>
                        </span>
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1">
                      <span className="text-red-600 font-bold leading-none">×</span>
                      <span>Calibration points</span>
                    </span>
                    {hasExcludedOutliers && (
                      <span className="inline-flex items-center gap-1 text-slate-500">
                        <span className="font-bold leading-none">×</span>
                        <span>Excluded ({outlierMetrics.excludedCount})</span>
                      </span>
                    )}
                    {activeStepPoints.length > 0 && (
                      <span className="inline-flex items-center gap-1 text-blue-700 font-medium">
                        <span className="font-bold leading-none">×</span>
                        <span>Active step ({activeStepPoints.length})</span>
                      </span>
                    )}
                    {(zoomRange || yZoomRange) && (
                      <span className="tabular-nums text-blue-600">
                        {zoomRange ? `X: ${zoomRange[0].toFixed(0)}–${zoomRange[1].toFixed(0)} cm⁻¹` : null}
                        {zoomRange && yZoomRange ? ' · ' : null}
                        {yZoomRange
                          ? `Y: ${formatErrorTick(yZoomRange[0])}–${formatErrorTick(yZoomRange[1])}`
                          : null}
                      </span>
                    )}
                  </div>
                </div>

                {/* Responsive SVG Scatter Plot */}
                <div className="p-2">
                  <div ref={plotContainerRef} className="relative w-full">
                    {(zoomRange || yZoomRange) && (
                      <button
                        type="button"
                        data-testid="calinfo-scatter-reset-zoom"
                        onPointerDown={(e) => e.stopPropagation()}
                        onPointerUp={(e) => e.stopPropagation()}
                        onClick={() => {
                          setZoomRange(null);
                          setYZoomRange(null);
                        }}
                        style={{ top: MARGIN_TOP + 6, right: MARGIN_RIGHT + 8 }}
                        className="absolute z-10 inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-300 bg-white/95 hover:bg-slate-50 text-xs font-medium text-slate-700 shadow-xs cursor-pointer whitespace-nowrap transition-colors"
                      >
                        <RotateCcw className="w-3 h-3" aria-hidden="true" />
                        <span>Reset Zoom</span>
                      </button>
                    )}

                    {/* Interactive Clicked Point Popover (Remove / Restore from RMS) */}
                    {selectedPoint && (() => {
                      const popW = 224;
                      const popH = onSelectMotorStep ? 132 : 104;
                      const preferRight = selectedPoint.sx + 14 + popW <= chartWidth - 6;
                      const leftPx = preferRight
                        ? Math.max(6, selectedPoint.sx + 14)
                        : Math.max(6, selectedPoint.sx - popW - 14);
                      const topPx = Math.max(
                        6,
                        Math.min(chartHeight - popH - 6, selectedPoint.sy - popH * 0.45),
                      );
                      return (
                        <div
                          data-testid="outlier-point-popover"
                          onPointerDown={(e) => e.stopPropagation()}
                          onPointerUp={(e) => e.stopPropagation()}
                          style={{ left: leftPx, top: topPx, width: popW }}
                          className="absolute z-20 rounded border border-slate-300 bg-white/98 shadow-md p-2.5 text-xs space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-1.5">
                            <span className="font-semibold text-slate-800 text-[11px] uppercase tracking-wider">
                              {selectedPoint.isExcluded ? 'Excluded Outlier' : 'Calibration Point'}
                            </span>
                            <button
                              type="button"
                              aria-label="Close point menu"
                              onClick={() => setSelectedPointKey(null)}
                              className="p-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>

                          <div className="grid grid-cols-2 gap-x-2 gap-y-1 font-mono tabular-nums text-[11px]">
                            <span className="text-slate-500 font-sans">
                              {effectiveXAxisUnit === 'ramanShift' ? 'Shift' : 'Band'}
                            </span>
                            <span className="text-right text-slate-900 font-medium">
                              {getRowX(selectedPoint.row).toFixed(2)} cm⁻¹
                            </span>
                            <span className="text-slate-500 font-sans">Error</span>
                            <span className="text-right font-semibold text-red-700">
                              {formatSignedError(selectedPoint.row.errorCm1)} cm⁻¹
                            </span>
                            <span className="text-slate-500 font-sans">Pixel / Step</span>
                            <span className="text-right text-slate-700">
                              {selectedPoint.row.pixel.toFixed(1)} · {selectedPoint.row.step}
                            </span>
                          </div>

                          <div className="flex flex-col gap-1.5 pt-1">
                            {selectedPoint.isExcluded ? (
                              <button
                                type="button"
                                data-testid="popover-restore-to-rms"
                                onClick={() => {
                                  togglePointOutlier(selectedPoint.key);
                                  setSelectedPointKey(null);
                                }}
                                className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-medium cursor-pointer transition-colors"
                              >
                                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                                <span>Restore to RMS</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                data-testid="popover-remove-from-rms"
                                onClick={() => {
                                  togglePointOutlier(selectedPoint.key);
                                  setSelectedPointKey(null);
                                }}
                                className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-medium cursor-pointer transition-colors"
                              >
                                <FilterX className="w-3 h-3" aria-hidden="true" />
                                <span>Remove from RMS</span>
                              </button>
                            )}

                            {onSelectMotorStep && (
                              <button
                                type="button"
                                onClick={() => {
                                  onSelectMotorStep(selectedPoint.row.step);
                                  setSelectedPointKey(null);
                                }}
                                className="w-full inline-flex items-center justify-center px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-medium cursor-pointer transition-colors"
                              >
                                Jump to Step {selectedPoint.row.step}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    <svg
                      ref={svgRef}
                      width={chartWidth}
                      height={chartHeight}
                      viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                      className="w-full h-auto block select-none cursor-crosshair"
                      role="img"
                      aria-label={`Calibration Error Scatter Plot for ${fileName}: ${calInfo.errorRows.length} points`}
                      onPointerMove={handlePointerMove}
                      onPointerDown={handlePointerDown}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={() => setDragSelection(null)}
                      onPointerLeave={(e) => {
                        setHoveredRow(null);
                        setHoveredPlotX(null);
                        if (e.buttons === 0 && dragSelection !== null) {
                          setDragSelection(null);
                        }
                      }}
                    >
                      <defs>
                        <clipPath id={clipPathId}>
                          <rect x={marginLeft} y={MARGIN_TOP} width={plotW} height={plotH} />
                        </clipPath>
                        {isHeatmapActive && (
                          <linearGradient
                            id={densityGradientId}
                            gradientUnits="userSpaceOnUse"
                            x1={mapX(densityProfile.domainMin)}
                            y1="0"
                            x2={mapX(densityProfile.domainMax)}
                            y2="0"
                          >
                            {heatmapGradientStops.map((stop, idx) => (
                              <stop
                                key={idx}
                                offset={`${stop.offsetPct}%`}
                                stopColor={stop.color}
                              />
                            ))}
                          </linearGradient>
                        )}
                      </defs>

                      {/* Crisp white plot background */}
                      <rect
                        x={marginLeft}
                        y={MARGIN_TOP}
                        width={plotW}
                        height={plotH}
                        fill="#FFFFFF"
                      />

                      {/* X-Axis Unique-Position Density Background Heatmap (clipped to plotting area, behind gridlines & points) */}
                      {isHeatmapActive && (
                        <g clipPath={`url(#${clipPathId})`}>
                          <rect
                            data-testid="calinfo-xdensity-heatmap"
                            x={marginLeft}
                            y={MARGIN_TOP}
                            width={plotW}
                            height={plotH}
                            fill={`url(#${densityGradientId})`}
                          />
                        </g>
                      )}

                      {/* Subtle Horizontal Gridlines + Y-axis ticks */}
                      {yTicks.map((tick) => {
                        const y = mapY(tick);
                        if (y < MARGIN_TOP - 1 || y > MARGIN_TOP + plotH + 1) return null;
                        return (
                          <g key={`y-${tick}`}>
                            <line
                              x1={marginLeft}
                              y1={y}
                              x2={marginLeft + plotW}
                              y2={y}
                              stroke={isHeatmapActive ? '#CBD5E1' : '#F1F5F9'}
                              strokeOpacity={isHeatmapActive ? 0.5 : 1}
                              strokeWidth="1"
                            />
                            <line
                              x1={marginLeft - 4}
                              y1={y}
                              x2={marginLeft}
                              y2={y}
                              stroke="#64748B"
                              strokeWidth="1"
                            />
                            <text
                              x={marginLeft - 8}
                              y={y + 3.5}
                              textAnchor="end"
                              fontSize="11"
                              fontFamily="var(--font-mono)"
                              fill="#475569"
                            >
                              {formatErrorTick(tick)}
                            </text>
                          </g>
                        );
                      })}

                      {/* Subtle Vertical Gridlines + X-axis ticks */}
                      {xTicks.map((tick) => {
                        const x = mapX(tick);
                        if (x < marginLeft - 1 || x > marginLeft + plotW + 1) return null;
                        return (
                          <g key={`x-${tick}`}>
                            <line
                              x1={x}
                              y1={MARGIN_TOP}
                              x2={x}
                              y2={MARGIN_TOP + plotH}
                              stroke={isHeatmapActive ? '#CBD5E1' : '#F1F5F9'}
                              strokeOpacity={isHeatmapActive ? 0.5 : 1}
                              strokeWidth="1"
                            />
                            <line
                              x1={x}
                              y1={MARGIN_TOP + plotH}
                              x2={x}
                              y2={MARGIN_TOP + plotH + 4}
                              stroke="#64748B"
                              strokeWidth="1"
                            />
                            <text
                              x={x}
                              y={MARGIN_TOP + plotH + 16}
                              textAnchor="middle"
                              fontSize="11"
                              fontFamily="var(--font-mono)"
                              fill="#475569"
                            >
                              {Math.round(tick).toString()}
                            </text>
                          </g>
                        );
                      })}

                      {/* Crisp plot frame drawn over heatmap & gridlines */}
                      <rect
                        x={marginLeft}
                        y={MARGIN_TOP}
                        width={plotW}
                        height={plotH}
                        fill="none"
                        stroke="#CBD5E1"
                        strokeWidth="1"
                      />

                      <g clipPath={`url(#${clipPathId})`}>
                        {/* ±RMS subtle dashed guide lines */}
                        {plusRmsY !== null &&
                          plusRmsY >= MARGIN_TOP + 6 &&
                          plusRmsY <= MARGIN_TOP + plotH - 6 && (
                            <g>
                              <line
                                x1={marginLeft}
                                y1={plusRmsY}
                                x2={marginLeft + plotW}
                                y2={plusRmsY}
                                stroke="#94A3B8"
                                strokeWidth="1"
                                strokeDasharray="4 4"
                                opacity="0.65"
                              />
                              <text
                                x={marginLeft + plotW - 6}
                                y={plusRmsY - 3}
                                textAnchor="end"
                                fontSize="9.5"
                                fontFamily="var(--font-mono)"
                                fill="#64748B"
                              >
                                +RMS
                              </text>
                            </g>
                          )}
                        {minusRmsY !== null &&
                          minusRmsY >= MARGIN_TOP + 6 &&
                          minusRmsY <= MARGIN_TOP + plotH - 6 && (
                            <g>
                              <line
                                x1={marginLeft}
                                y1={minusRmsY}
                                x2={marginLeft + plotW}
                                y2={minusRmsY}
                                stroke="#94A3B8"
                                strokeWidth="1"
                                strokeDasharray="4 4"
                                opacity="0.65"
                              />
                              <text
                                x={marginLeft + plotW - 6}
                                y={minusRmsY + 10}
                                textAnchor="end"
                                fontSize="9.5"
                                fontFamily="var(--font-mono)"
                                fill="#64748B"
                              >
                                −RMS
                              </text>
                            </g>
                          )}

                        {/* Extended Chromatic Model ±RMS guide lines */}
                        {extPlusRmsY !== null &&
                          extPlusRmsY >= MARGIN_TOP + 6 &&
                          extPlusRmsY <= MARGIN_TOP + plotH - 6 && (
                            <line
                              x1={marginLeft}
                              y1={extPlusRmsY}
                              x2={marginLeft + plotW}
                              y2={extPlusRmsY}
                              stroke="#059669"
                              strokeWidth="1"
                              strokeDasharray="3 3"
                              opacity="0.7"
                            />
                          )}
                        {extMinusRmsY !== null &&
                          extMinusRmsY >= MARGIN_TOP + 6 &&
                          extMinusRmsY <= MARGIN_TOP + plotH - 6 && (
                            <line
                              x1={marginLeft}
                              y1={extMinusRmsY}
                              x2={marginLeft + plotW}
                              y2={extMinusRmsY}
                              stroke="#059669"
                              strokeWidth="1"
                              strokeDasharray="3 3"
                              opacity="0.7"
                            />
                          )}

                        {/* Zero-error solid horizontal reference line (matching WiRE X Calibration) */}
                        {showZeroLine && (
                          <line
                            x1={marginLeft}
                            y1={zeroY}
                            x2={marginLeft + plotW}
                            y2={zeroY}
                            stroke="#334155"
                            strokeWidth="1"
                          />
                        )}

                        {/* All calibration error points rendered as crisp red × crosses (muted slate behind overlay) */}
                        {baseCrossPath && effectiveChromaticMode !== 'extended' && (
                          <path
                            data-testid="calinfo-scatter-points"
                            d={baseCrossPath}
                            fill="none"
                            stroke={effectiveChromaticMode === 'overlay' ? '#64748B' : '#DC2626'}
                            strokeOpacity={effectiveChromaticMode === 'overlay' ? 0.36 : 1}
                            strokeWidth={effectiveChromaticMode === 'overlay' ? '1.1' : '1.25'}
                            strokeLinecap="round"
                          />
                        )}

                        {/* Optional Extended Chromatic Model F(1/λ²) residuals rendered in crisp emerald × crosses */}
                        {extendedCrossPath && effectiveChromaticMode !== 'standard' && (
                          <path
                            data-testid="calinfo-scatter-extended-points"
                            d={extendedCrossPath}
                            fill="none"
                            stroke="#059669"
                            strokeWidth="1.35"
                            strokeLinecap="round"
                          />
                        )}

                        {/* Excluded outlier points rendered as muted gray dashed hollow markers */}
                        {excludedPoints.map(({ key, sx, sy }) => (
                          <g key={`excl-${key}`} data-excluded-outlier="true" opacity="0.72">
                            <circle
                              cx={sx}
                              cy={sy}
                              r="5"
                              fill="#F8FAFC"
                              fillOpacity="0.85"
                              stroke="#94A3B8"
                              strokeWidth="1"
                              strokeDasharray="2 1.5"
                            />
                            <path
                              d={`M${(sx - 2.6).toFixed(1)} ${(sy - 2.6).toFixed(1)}L${(sx + 2.6).toFixed(1)} ${(sy + 2.6).toFixed(1)}M${(sx - 2.6).toFixed(1)} ${(sy + 2.6).toFixed(1)}L${(sx + 2.6).toFixed(1)} ${(sy - 2.6).toFixed(1)}`}
                              fill="none"
                              stroke="#94A3B8"
                              strokeWidth="1.2"
                              strokeLinecap="round"
                            />
                          </g>
                        ))}

                        {/* Active scan step points highlighted in blue */}
                        {activeStepPoints.map(({ row, key, sx, sy }) => (
                          <g key={`active-${key}`}>
                            <circle cx={sx} cy={sy} r="5.5" fill="#2563EB" fillOpacity="0.14" />
                            <path
                              d={`M${(sx - 3.8).toFixed(1)} ${(sy - 3.8).toFixed(1)}L${(sx + 3.8).toFixed(1)} ${(sy + 3.8).toFixed(1)}M${(sx - 3.8).toFixed(1)} ${(sy + 3.8).toFixed(1)}L${(sx + 3.8).toFixed(1)} ${(sy - 3.8).toFixed(1)}`}
                              fill="none"
                              stroke="#2563EB"
                              strokeWidth="1.8"
                              strokeLinecap="round"
                            />
                          </g>
                        ))}

                        {/* Selected point focus ring (while Remove from RMS popover is open) */}
                        {selectedPoint && (
                          <g pointerEvents="none">
                            <circle
                              cx={selectedPoint.sx}
                              cy={selectedPoint.sy}
                              r="7.5"
                              fill={selectedPoint.isExcluded ? '#10B981' : '#E11D48'}
                              fillOpacity="0.14"
                              stroke={selectedPoint.isExcluded ? '#059669' : '#E11D48'}
                              strokeWidth="1.8"
                            />
                          </g>
                        )}

                        {/* Hover focus crosshair and ring */}
                        {hoveredSvg && (
                          <g pointerEvents="none">
                            <line
                              x1={hoveredSvg.x}
                              y1={MARGIN_TOP}
                              x2={hoveredSvg.x}
                              y2={MARGIN_TOP + plotH}
                              stroke="#64748B"
                              strokeWidth="1"
                              strokeDasharray="3 3"
                              opacity="0.7"
                            />
                            <line
                              x1={marginLeft}
                              y1={hoveredSvg.y}
                              x2={marginLeft + plotW}
                              y2={hoveredSvg.y}
                              stroke="#64748B"
                              strokeWidth="1"
                              strokeDasharray="3 3"
                              opacity="0.7"
                            />
                            <circle
                              cx={hoveredSvg.x}
                              cy={hoveredSvg.y}
                              r="6"
                              fill="none"
                              stroke="#0F172A"
                              strokeWidth="1.5"
                            />
                          </g>
                        )}

                        {/* Drag-to-select Outlier Box (Remove Outliers mode) OR Drag-to-zoom 2D selection highlight */}
                        {removeOutliersMode && outlierDragPreview ? (
                          <g pointerEvents="none">
                            {visibleSvgPoints
                              .filter((pt) => outlierDragPreview.matchedSet.has(pt.key))
                              .map((pt) => (
                                <circle
                                  key={`box-hit-${pt.key}`}
                                  cx={pt.sx}
                                  cy={pt.sy}
                                  r="5.5"
                                  fill={outlierDragPreview.willRestore ? '#10B981' : '#E11D48'}
                                  fillOpacity="0.22"
                                  stroke={outlierDragPreview.willRestore ? '#059669' : '#E11D48'}
                                  strokeWidth="1.4"
                                />
                              ))}
                            <rect
                              data-testid="calinfo-outlier-selection"
                              data-matched-count={outlierDragPreview.matchedKeys.length}
                              x={outlierDragPreview.rect.x}
                              y={outlierDragPreview.rect.y}
                              width={outlierDragPreview.rect.width}
                              height={outlierDragPreview.rect.height}
                              fill={outlierDragPreview.willRestore ? '#10B981' : '#E11D48'}
                              fillOpacity="0.12"
                              stroke={outlierDragPreview.willRestore ? '#059669' : '#E11D48'}
                              strokeWidth="1.25"
                              strokeDasharray="4 2"
                            />
                            {(() => {
                              const count = outlierDragPreview.matchedKeys.length;
                              const label =
                                count === 0
                                  ? '0 pts'
                                  : outlierDragPreview.willRestore
                                    ? `Restore ${count} ${count === 1 ? 'pt' : 'pts'}`
                                    : `Exclude ${count} ${count === 1 ? 'pt' : 'pts'}`;
                              const badgeW = Math.max(54, label.length * 6.4 + 12);
                              const badgeX = Math.min(
                                marginLeft + plotW - badgeW - 4,
                                Math.max(marginLeft + 4, outlierDragPreview.rect.x + 4),
                              );
                              const badgeY =
                                outlierDragPreview.rect.y >= MARGIN_TOP + 22
                                  ? outlierDragPreview.rect.y - 20
                                  : outlierDragPreview.rect.y + 4;
                              return (
                                <g>
                                  <rect
                                    x={badgeX}
                                    y={badgeY}
                                    width={badgeW}
                                    height={16}
                                    rx={3}
                                    fill={outlierDragPreview.willRestore ? '#059669' : '#BE123C'}
                                  />
                                  <text
                                    x={badgeX + badgeW / 2}
                                    y={badgeY + 11.5}
                                    textAnchor="middle"
                                    fontSize="10"
                                    fontWeight="600"
                                    fontFamily="var(--font-mono)"
                                    fill="#FFFFFF"
                                  >
                                    {label}
                                  </text>
                                </g>
                              );
                            })()}
                          </g>
                        ) : (
                          dragSelection &&
                          !removeOutliersMode &&
                          (() => {
                            const overlay = computeDragOverlayRect(
                              { x: dragSelection.startX, y: dragSelection.startY },
                              { x: dragSelection.currentX, y: dragSelection.currentY },
                              plotBox,
                              4,
                            );
                            if (overlay.mode === 'none') return null;
                            return (
                              <rect
                                data-testid="calinfo-zoom-selection"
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
                          })()
                        )}
                      </g>

                      {/* Axis Titles */}
                      <text
                        data-testid="calinfo-scatter-xaxis-title"
                        x={marginLeft + plotW / 2}
                        y={chartHeight - 6}
                        textAnchor="middle"
                        fontSize="12"
                        fontWeight="500"
                        fill="#334155"
                      >
                        {effectiveXAxisUnit === 'ramanShift'
                          ? 'Calibration Band Raman Shift (cm⁻¹)'
                          : 'Calibration Band Wavenumber (cm⁻¹)'}
                      </text>
                      <text
                        x={14}
                        y={MARGIN_TOP + plotH / 2}
                        textAnchor="middle"
                        fontSize="12"
                        fontWeight="500"
                        fill="#334155"
                        transform={`rotate(-90, 14, ${MARGIN_TOP + plotH / 2})`}
                      >
                        Error (cm⁻¹)
                      </text>
                    </svg>
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}
