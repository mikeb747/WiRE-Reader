import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Download,
  RotateCcw,
  Ruler,
  SlidersHorizontal,
  Table2,
  Wrench,
} from 'lucide-react';
import {
  computeCalInfoErrorScatterStats,
  computePerBandCalibrationSummary,
  computeXPositionDensityProfile,
  evaluateCalInfoWithOverrides,
  lookupXDensityAt,
  mapRelativeDensityToColor,
  resolveCalibrationLaserWavenumber,
  type BuiltCalInfoMethod,
  type CalibrationLinesFile,
  type CalibrationParameterOverrides,
  type GratingCalErrorRow,
  type GratingCalInfo,
  type PerBandCalibrationSummaryRow,
} from '../lib/wdf';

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

function formatSciOrFixed(val: number, digits = 6): string {
  if (!Number.isFinite(val)) return '—';
  if (val === 0) return '0';
  const abs = Math.abs(val);
  if (abs >= 1e-3 && abs < 1e4) {
    return val.toFixed(digits).replace(/\.?0+$/, (m) => (m.startsWith('.') ? '' : m));
  }
  return val.toExponential(5).replace('e', 'E');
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
}: CalInfoScatterPlotProps) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [showParams, setShowParams] = useState(standalone);
  const [showTuner, setShowTuner] = useState(false);
  const [showBandSummary, setShowBandSummary] = useState(false);
  const [bandFilterMissingOnly, setBandFilterMissingOnly] = useState(false);
  const [bandSortKey, setBandSortKey] = useState<BandSortKey>('lineCm1');
  const [bandSortDir, setBandSortDir] = useState<'asc' | 'desc'>('asc');
  const [paramOverrides, setParamOverrides] = useState<CalibrationParameterOverrides>({});
  const [showXDensity, setShowXDensity] = useState(true);
  const [xAxisUnit, setXAxisUnit] = useState<ScatterXAxisUnit>('wavenumber');
  const [zoomRange, setZoomRange] = useState<[number, number] | null>(null);
  const [dragStartSvgX, setDragStartSvgX] = useState<number | null>(null);
  const [dragCurrSvgX, setDragCurrSvgX] = useState<number | null>(null);
  const [hoveredRow, setHoveredRow] = useState<GratingCalErrorRow | null>(null);
  const [hoveredPlotX, setHoveredPlotX] = useState<number | null>(null);
  const [chartWidth, setChartWidth] = useState(DEFAULT_WIDTH);

  const svgUid = useId().replace(/:/g, '');
  const clipPathId = `calinfo-scatter-clip-${svgUid}`;
  const densityGradientId = `calinfo-xdensity-grad-${svgUid}`;

  const plotContainerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  // Reset live parameter overrides whenever the underlying CalInfo or file changes
  useEffect(() => {
    setParamOverrides({});
  }, [calInfo, fileName]);

  const evaluatedCal = useMemo(
    () => evaluateCalInfoWithOverrides(calInfo, paramOverrides),
    [calInfo, paramOverrides],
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
    setHoveredRow(null);
    setHoveredPlotX(null);
    setDragStartSvgX(null);
    setDragCurrSvgX(null);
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

  const stats = useMemo(() => computeCalInfoErrorScatterStats(activeCalInfo), [activeCalInfo]);

  const perBandSummary = useMemo(
    () =>
      computePerBandCalibrationSummary(activeCalInfo, {
        linesFile,
        pixelMin: pixelRange?.[0],
        pixelMax: pixelRange?.[1],
        laserWavenumberCm1: resolvedLaser?.wavenumberCm1 ?? null,
      }),
    [activeCalInfo, linesFile, pixelRange, resolvedLaser],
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
    const rawYMin = Math.min(0, stats.minErrorCm1);
    const rawYMax = Math.max(0, stats.maxErrorCm1);
    const ySpan = Math.max(0.05, rawYMax - rawYMin);
    const yPad = ySpan * 0.14;
    return {
      xMin: minX - xPad,
      xMax: maxX + xPad,
      yMin: rawYMin - yPad,
      yMax: rawYMax + yPad,
    };
  }, [stats, effectiveXAxisUnit, resolvedLaser]);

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

  const visibleRows = useMemo(() => {
    if (!zoomRange) return activeCalInfo.errorRows;
    const [zMin, zMax] = zoomRange;
    return activeCalInfo.errorRows.filter((r) => {
      const x =
        effectiveXAxisUnit === 'ramanShift' && resolvedLaser
          ? resolvedLaser.wavenumberCm1 - r.lineCm1
          : r.lineCm1;
      return x >= zMin && x <= zMax;
    });
  }, [activeCalInfo.errorRows, zoomRange, effectiveXAxisUnit, resolvedLaser]);

  const viewDomain = useMemo(() => {
    if (!zoomRange) return fullDomain;
    const [zMin, zMax] = zoomRange;
    let yMin = 0;
    let yMax = 0;
    if (visibleRows.length > 0) {
      for (const r of visibleRows) {
        if (r.errorCm1 < yMin) yMin = r.errorCm1;
        if (r.errorCm1 > yMax) yMax = r.errorCm1;
      }
    } else {
      yMin = fullDomain.yMin;
      yMax = fullDomain.yMax;
    }
    const ySpan = Math.max(0.04, yMax - yMin);
    const yPad = ySpan * 0.14;
    return {
      xMin: zMin,
      xMax: zMax,
      yMin: yMin - yPad,
      yMax: yMax + yPad,
    };
  }, [fullDomain, visibleRows, zoomRange]);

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
  // while separating active-step markers so they draw cleanly on top in blue.
  const { baseCrossPath, activeStepPoints } = useMemo(() => {
    const parts: string[] = [];
    const activePts: Array<{ row: GratingCalErrorRow; sx: number; sy: number }> = [];
    const arm = 3.2;

    for (const row of visibleRows) {
      const sx = mapX(getRowX(row));
      const sy = mapY(row.errorCm1);
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;

      const isActiveStep =
        activeMotorStep !== null &&
        Number.isFinite(activeMotorStep) &&
        Math.abs(row.step - activeMotorStep) <= 2.5;

      if (isActiveStep) {
        activePts.push({ row, sx, sy });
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
      activeStepPoints: activePts,
    };
  }, [visibleRows, activeMotorStep, viewDomain, plotW, plotH, marginLeft, effectiveXAxisUnit, resolvedLaser]);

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

  const findNearestPoint = (svgX: number, svgY: number): GratingCalErrorRow | null => {
    if (
      svgX < marginLeft - 10 ||
      svgX > marginLeft + plotW + 10 ||
      svgY < MARGIN_TOP - 10 ||
      svgY > MARGIN_TOP + plotH + 10
    ) {
      return null;
    }
    let best: GratingCalErrorRow | null = null;
    let bestDistSq = 28 * 28; // 28px magnetic hover radius
    for (const row of visibleRows) {
      const dx = mapX(getRowX(row)) - svgX;
      const dy = mapY(row.errorCm1) - svgY;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        best = row;
      }
    }
    return best;
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const coords = getSvgCoords(e);
    if (!coords) return;
    if (dragStartSvgX !== null) {
      const clampedX = Math.max(marginLeft, Math.min(marginLeft + plotW, coords.x));
      setDragCurrSvgX(clampedX);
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
    if (
      coords.x >= marginLeft &&
      coords.x <= marginLeft + plotW &&
      coords.y >= MARGIN_TOP &&
      coords.y <= MARGIN_TOP + plotH
    ) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragStartSvgX(coords.x);
      setDragCurrSvgX(coords.x);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (dragStartSvgX === null) return;
    const coords = getSvgCoords(e);
    const endX = coords
      ? Math.max(marginLeft, Math.min(marginLeft + plotW, coords.x))
      : (dragCurrSvgX ?? dragStartSvgX);
    const deltaPx = Math.abs(endX - dragStartSvgX);

    if (deltaPx >= 10) {
      const x1 = invX(Math.min(dragStartSvgX, endX));
      const x2 = invX(Math.max(dragStartSvgX, endX));
      if (x2 - x1 > 1) {
        setZoomRange([x1, x2]);
      }
    } else if (onSelectMotorStep && coords) {
      const clicked = findNearestPoint(coords.x, coords.y);
      if (clicked) {
        onSelectMotorStep(clicked.step);
      }
    }

    setDragStartSvgX(null);
    setDragCurrSvgX(null);
  };

  const rmsValue = activeCalInfo.rmsDeviation ?? stats?.computedRmsCm1 ?? null;
  const zeroY = mapY(0);
  const showZeroLine = zeroY >= MARGIN_TOP && zeroY <= MARGIN_TOP + plotH;
  const plusRmsY = rmsValue !== null ? mapY(rmsValue) : null;
  const minusRmsY = rmsValue !== null ? mapY(-rmsValue) : null;

  const hoveredSvg = hoveredRow
    ? { x: mapX(getRowX(hoveredRow)), y: mapY(hoveredRow.errorCm1) }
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
                  ? 'Scans + .lns · Weighted'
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
                {stats.pointCount.toLocaleString()} pts · {stats.uniqueBandCount} bands ·{' '}
                {stats.uniqueStepCount} steps
                {rmsValue !== null && (
                  <>
                    {' · '}
                    <strong className="font-semibold text-slate-900">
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
                  onDownloadCalInfo(evaluatedCal.isModified ? activeCalInfo : undefined)
                }
                title={
                  evaluatedCal.isModified
                    ? `Download ${fileName} with live-tuned parameters`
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
                    onClick={() => setParamOverrides({})}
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
                        base: calInfo.zeroOffsetDeg,
                        value: activeCalInfo.zeroOffsetDeg,
                        min: calInfo.zeroOffsetDeg - 0.15,
                        max: calInfo.zeroOffsetDeg + 0.15,
                        step: 0.0005,
                        digits: 5,
                      },
                      {
                        key: 'includedAngleDeg' as const,
                        label: 'Included Angle (°)',
                        base: calInfo.includedAngleDeg,
                        value: activeCalInfo.includedAngleDeg,
                        min: calInfo.includedAngleDeg - 1.5,
                        max: calInfo.includedAngleDeg + 1.5,
                        step: 0.005,
                        digits: 4,
                      },
                      {
                        key: 'focalLengthMm' as const,
                        label: 'Focal Length (mm)',
                        base: calInfo.focalLengthMm,
                        value: activeCalInfo.focalLengthMm,
                        min: Math.max(10, calInfo.focalLengthMm - 10),
                        max: calInfo.focalLengthMm + 10,
                        step: 0.05,
                        digits: 2,
                      },
                      {
                        key: 'focalLengthCorrection' as const,
                        label: 'Focal Correction',
                        base: calInfo.focalLengthCorrection,
                        value: activeCalInfo.focalLengthCorrection,
                        min: calInfo.focalLengthCorrection - 0.001,
                        max: calInfo.focalLengthCorrection + 0.001,
                        step: 0.000005,
                        digits: 6,
                      },
                      {
                        key: 'lensCorrection0' as const,
                        label: 'Lens 0th Order (c₀)',
                        base: calInfo.lensCorrection[0],
                        value: activeCalInfo.lensCorrection[0],
                        min: calInfo.lensCorrection[0] - 25,
                        max: calInfo.lensCorrection[0] + 25,
                        step: 0.05,
                        digits: 3,
                      },
                    ] as const
                  ).map((param) => {
                    const changed = Math.abs(param.value - param.base) > 1e-12;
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
                              {(param.value - param.base).toFixed(param.digits)}
                            </span>
                          )}
                        </div>
                        <input
                          type="number"
                          aria-label={`${param.label} value`}
                          data-testid={`tuner-input-${param.key}`}
                          step={param.step}
                          value={Number(param.value.toFixed(param.digits))}
                          onChange={(e) => {
                            const parsed = Number(e.target.value);
                            if (Number.isFinite(parsed)) {
                              setParamOverrides((prev) => ({
                                ...prev,
                                [param.key]: parsed,
                              }));
                            }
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
                              setParamOverrides((prev) => ({
                                ...prev,
                                [param.key]: nextVal,
                              }));
                            }
                          }}
                          className="w-full accent-amber-600 cursor-pointer"
                        />
                        <div className="text-[10px] font-mono tabular-nums text-slate-400">
                          Base {param.base.toFixed(param.digits)}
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
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                      Calibration Parameters
                    </div>
                    <dl className="space-y-1 font-mono tabular-nums text-[11px]">
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 font-sans">Offset (deg)</dt>
                        <dd className="text-slate-900">{activeCalInfo.zeroOffsetDeg.toFixed(6)}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 font-sans">Motor step size</dt>
                        <dd className="text-slate-900">
                          {activeCalInfo.motorStepSizeStepsPerDeg.toFixed(2)}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 font-sans">Included angle (deg)</dt>
                        <dd className="text-slate-900">
                          {activeCalInfo.includedAngleDeg.toFixed(4)}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 font-sans">Focal length (mm)</dt>
                        <dd className="text-slate-900">{activeCalInfo.focalLengthMm.toFixed(2)}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 font-sans">Focal correction</dt>
                        <dd className="text-slate-900">
                          {formatSciOrFixed(activeCalInfo.focalLengthCorrection, 8)}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2 pt-1 border-t border-slate-200/80">
                        <dt className="text-slate-800 font-sans font-semibold">RMS Deviation</dt>
                        <dd className="text-slate-900 font-semibold">
                          {rmsValue !== null ? `${rmsValue.toFixed(4)} cm⁻¹` : '—'}
                        </dd>
                      </div>
                      {activeCalInfo.weightedRmsDeviation != null && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-violet-700 font-sans font-medium">Weighted RMS</dt>
                          <dd className="text-violet-900 font-semibold">
                            {activeCalInfo.weightedRmsDeviation.toFixed(4)} cm⁻¹
                          </dd>
                        </div>
                      )}
                      {activeCalInfo.equalBandRmsDeviation != null && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-slate-500 font-sans">Equal-Band RMS</dt>
                          <dd className="text-slate-800">
                            {activeCalInfo.equalBandRmsDeviation.toFixed(4)} cm⁻¹
                          </dd>
                        </div>
                      )}
                    </dl>
                  </div>

                  {/* Column 2: Lens Correction Polynomial */}
                  <div>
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
                      ].map((label, idx) => (
                        <div key={label} className="flex justify-between gap-2">
                          <dt className="text-slate-500 font-sans">{label}</dt>
                          <dd className="text-slate-900">
                            {formatSciOrFixed(activeCalInfo.lensCorrection[idx], 6)}
                          </dd>
                        </div>
                      ))}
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
                            {formatSignedError(stats.minErrorCm1)} /{' '}
                            {formatSignedError(stats.maxErrorCm1)} cm⁻¹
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
                {/* Live Hover Readout & Legend Strip */}
                <div className="px-3 py-1.5 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="font-mono tabular-nums text-slate-700 flex flex-wrap items-center gap-x-4 gap-y-1">
                    {hoveredRow ? (
                      <>
                        {effectiveXAxisUnit === 'ramanShift' && resolvedLaser ? (
                          <span>
                            <span className="text-slate-500 mr-1">Shift:</span>
                            <strong className="font-semibold text-slate-900">
                              {(resolvedLaser.wavenumberCm1 - hoveredRow.lineCm1).toFixed(2)} cm⁻¹
                            </strong>
                            <span className="text-slate-400 ml-1">
                              ({hoveredRow.lineCm1.toFixed(2)} Abs.)
                            </span>
                          </span>
                        ) : (
                          <span>
                            <span className="text-slate-500 mr-1">Band:</span>
                            <strong className="font-semibold text-slate-900">
                              {hoveredRow.lineCm1.toFixed(2)} cm⁻¹
                            </strong>
                          </span>
                        )}
                        <span>
                          <span className="text-slate-500 mr-1">Error:</span>
                          <strong
                            className={`font-semibold ${
                              Math.abs(hoveredRow.errorCm1) <= (rmsValue ?? 0.25)
                                ? 'text-slate-900'
                                : 'text-red-700'
                            }`}
                          >
                            {formatSignedError(hoveredRow.errorCm1)} cm⁻¹
                          </strong>
                        </span>
                        <span>
                          <span className="text-slate-500 mr-1">Pixel:</span>
                          <span className="text-slate-800">{hoveredRow.pixel.toFixed(2)}</span>
                        </span>
                        <span>
                          <span className="text-slate-500 mr-1">Step:</span>
                          <span className="text-slate-800">{hoveredRow.step.toLocaleString()}</span>
                        </span>
                      </>
                    ) : hoveredDensity ? null : (
                      <span className="text-slate-500 font-sans">
                        Hover any point for exact {effectiveXAxisUnit === 'ramanShift' ? 'Shift' : 'Band'} / Error / Pixel / Step · Drag horizontally to zoom X range
                        {onSelectMotorStep ? ' · Click a point to jump to that step' : ''}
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
                    {activeStepPoints.length > 0 && (
                      <span className="inline-flex items-center gap-1 text-blue-700 font-medium">
                        <span className="font-bold leading-none">×</span>
                        <span>Active step ({activeStepPoints.length})</span>
                      </span>
                    )}
                    {zoomRange && (
                      <span className="tabular-nums text-blue-600">
                        Zoom: {zoomRange[0].toFixed(0)}–{zoomRange[1].toFixed(0)} cm⁻¹
                      </span>
                    )}
                  </div>
                </div>

                {/* Responsive SVG Scatter Plot */}
                <div className="p-2">
                  <div ref={plotContainerRef} className="relative w-full">
                    {zoomRange && (
                      <button
                        type="button"
                        data-testid="calinfo-scatter-reset-zoom"
                        onPointerDown={(e) => e.stopPropagation()}
                        onPointerUp={(e) => e.stopPropagation()}
                        onClick={() => setZoomRange(null)}
                        style={{ top: MARGIN_TOP + 6, right: MARGIN_RIGHT + 8 }}
                        className="absolute z-10 inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-300 bg-white/95 hover:bg-slate-50 text-xs font-medium text-slate-700 shadow-xs cursor-pointer whitespace-nowrap transition-colors"
                      >
                        <RotateCcw className="w-3 h-3" aria-hidden="true" />
                        <span>Reset Zoom</span>
                      </button>
                    )}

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
                      onPointerLeave={() => {
                        setHoveredRow(null);
                        setHoveredPlotX(null);
                        if (dragStartSvgX !== null) {
                          setDragStartSvgX(null);
                          setDragCurrSvgX(null);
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
                              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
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
                              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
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
                                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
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
                                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                                fill="#64748B"
                              >
                                −RMS
                              </text>
                            </g>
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

                        {/* All calibration error points rendered as crisp red × crosses */}
                        {baseCrossPath && (
                          <path
                            data-testid="calinfo-scatter-points"
                            d={baseCrossPath}
                            fill="none"
                            stroke="#DC2626"
                            strokeWidth="1.25"
                            strokeLinecap="round"
                          />
                        )}

                        {/* Active scan step points highlighted in blue */}
                        {activeStepPoints.map(({ row, sx, sy }, idx) => (
                          <g key={`active-${row.step}-${row.lineCm1}-${idx}`}>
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

                        {/* Drag-to-zoom selection highlight */}
                        {dragStartSvgX !== null &&
                          dragCurrSvgX !== null &&
                          Math.abs(dragCurrSvgX - dragStartSvgX) >= 4 && (
                            <rect
                              x={Math.min(dragStartSvgX, dragCurrSvgX)}
                              y={MARGIN_TOP}
                              width={Math.abs(dragCurrSvgX - dragStartSvgX)}
                              height={plotH}
                              fill="#2563EB"
                              fillOpacity="0.12"
                              stroke="#2563EB"
                              strokeWidth="1"
                              strokeDasharray="3 2"
                            />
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
