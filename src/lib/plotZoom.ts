import type { GratingCalErrorRow } from './wdf/gratingCal';

export interface PlotBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PlotDomain2D {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export interface SvgPoint {
  x: number;
  y: number;
}

export interface ClampedDragZoomResult {
  mode: 'none' | 'x' | 'y' | 'xy';
  xRange: [number, number] | null;
  yRange: [number, number] | null;
  clampedStart: SvgPoint;
  clampedEnd: SvgPoint;
  dxPx: number;
  dyPx: number;
}

export interface DragOverlayRect {
  mode: 'none' | 'x' | 'y' | 'xy';
  x: number;
  y: number;
  width: number;
  height: number;
}

export function clampToPlotBox(pt: SvgPoint, box: PlotBox): SvgPoint {
  const right = box.left + Math.max(1, box.width);
  const bottom = box.top + Math.max(1, box.height);
  return {
    x: Math.max(box.left, Math.min(right, pt.x)),
    y: Math.max(box.top, Math.min(bottom, pt.y)),
  };
}

export function unmapSvgX(svgX: number, box: PlotBox, domain: PlotDomain2D): number {
  const safeW = Math.max(1e-9, box.width);
  return domain.xMin + ((svgX - box.left) / safeW) * (domain.xMax - domain.xMin);
}

export function unmapSvgY(svgY: number, box: PlotBox, domain: PlotDomain2D): number {
  const safeH = Math.max(1e-9, box.height);
  return domain.yMin + (1 - (svgY - box.top) / safeH) * (domain.yMax - domain.yMin);
}

/**
 * Compute a 2D (X and/or Y) zoom selection from a crosshair drag that may start or end
 * outside the inner plot frame. Out-of-bounds endpoints snap cleanly to the nearest
 * plot axis edge (e.g. starting left of X=0 snaps X1 to 0).
 */
export function computeClampedDragZoom(
  startSvg: SvgPoint,
  endSvg: SvgPoint,
  box: PlotBox,
  domain: PlotDomain2D,
  minDragPx = 8,
): ClampedDragZoomResult {
  const clampedStart = clampToPlotBox(startSvg, box);
  const clampedEnd = clampToPlotBox(endSvg, box);

  const dxPx = Math.abs(clampedEnd.x - clampedStart.x);
  const dyPx = Math.abs(clampedEnd.y - clampedStart.y);

  const zoomX = dxPx >= minDragPx;
  const zoomY = dyPx >= minDragPx;

  let xRange: [number, number] | null = null;
  let yRange: [number, number] | null = null;

  if (zoomX) {
    const x1 = unmapSvgX(Math.min(clampedStart.x, clampedEnd.x), box, domain);
    const x2 = unmapSvgX(Math.max(clampedStart.x, clampedEnd.x), box, domain);
    if (Number.isFinite(x1) && Number.isFinite(x2) && x2 > x1) {
      xRange = [x1, x2];
    }
  }

  if (zoomY) {
    // SVG Y grows downward, so larger SVG Y maps to smaller data Y (y1)
    const y1 = unmapSvgY(Math.max(clampedStart.y, clampedEnd.y), box, domain);
    const y2 = unmapSvgY(Math.min(clampedStart.y, clampedEnd.y), box, domain);
    if (Number.isFinite(y1) && Number.isFinite(y2) && y2 > y1) {
      yRange = [y1, y2];
    }
  }

  const mode: ClampedDragZoomResult['mode'] =
    xRange && yRange ? 'xy' : xRange ? 'x' : yRange ? 'y' : 'none';

  return {
    mode,
    xRange,
    yRange,
    clampedStart,
    clampedEnd,
    dxPx,
    dyPx,
  };
}

/**
 * Compute the visual SVG selection rectangle while dragging a 2D zoom box.
 * Uses a 2D box when both axes exceed the preview threshold, or a full-height /
 * full-width band when dragging purely along one axis.
 */
export function computeDragOverlayRect(
  startSvg: SvgPoint,
  currSvg: SvgPoint,
  box: PlotBox,
  previewThresholdPx = 4,
): DragOverlayRect {
  const s = clampToPlotBox(startSvg, box);
  const c = clampToPlotBox(currSvg, box);
  const dx = Math.abs(c.x - s.x);
  const dy = Math.abs(c.y - s.y);

  const hasX = dx >= previewThresholdPx;
  const hasY = dy >= previewThresholdPx;

  if (hasX && hasY) {
    return {
      mode: 'xy',
      x: Math.min(s.x, c.x),
      y: Math.min(s.y, c.y),
      width: dx,
      height: dy,
    };
  }
  if (hasX) {
    return {
      mode: 'x',
      x: Math.min(s.x, c.x),
      y: box.top,
      width: dx,
      height: box.height,
    };
  }
  if (hasY) {
    return {
      mode: 'y',
      x: box.left,
      y: Math.min(s.y, c.y),
      width: box.width,
      height: dy,
    };
  }
  return { mode: 'none', x: s.x, y: s.y, width: 0, height: 0 };
}

export interface OutlierBoxRect {
  active: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Compute an exact 2D marquee rectangle clamped to the plot box for drag-selecting
 * a group of scatter plot points in Remove Outliers mode.
 */
export function computeOutlierBoxRect(
  startSvg: SvgPoint,
  currSvg: SvgPoint,
  box: PlotBox,
  minDragPx = 6,
): OutlierBoxRect {
  const s = clampToPlotBox(startSvg, box);
  const c = clampToPlotBox(currSvg, box);
  const dx = Math.abs(c.x - s.x);
  const dy = Math.abs(c.y - s.y);
  const active = Math.max(dx, dy) >= minDragPx;
  return {
    active,
    x: Math.min(s.x, c.x),
    y: Math.min(s.y, c.y),
    width: dx,
    height: dy,
  };
}

/**
 * Return the keys of all points whose SVG coordinates fall inside the given marquee rectangle.
 */
export function selectPointKeysInBox<T extends { key: string; sx: number; sy: number }>(
  points: readonly T[],
  rect: OutlierBoxRect,
  hitPadPx = 3,
): string[] {
  if (!rect.active) return [];
  const xMin = rect.x - hitPadPx;
  const xMax = rect.x + rect.width + hitPadPx;
  const yMin = rect.y - hitPadPx;
  const yMax = rect.y + rect.height + hitPadPx;
  const matched: string[] = [];
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (
      Number.isFinite(pt.sx) &&
      Number.isFinite(pt.sy) &&
      pt.sx >= xMin &&
      pt.sx <= xMax &&
      pt.sy >= yMin &&
      pt.sy <= yMax
    ) {
      matched.push(pt.key);
    }
  }
  return matched;
}

/**
 * Deterministic key for identifying an individual calibration error point across renders
 * even when live parameter tuning recalculates `errorCm1` in place.
 */
export function getCalErrorRowKey(row: GratingCalErrorRow, index: number): string {
  return `${index}:${row.step}:${row.lineCm1.toFixed(4)}:${row.pixel.toFixed(3)}`;
}

export interface OutlierFilteredCalMetrics {
  totalCount: number;
  includedCount: number;
  excludedCount: number;
  rmsCm1: number | null;
  equalBandRmsCm1: number | null;
  meanErrorCm1: number | null;
  minErrorCm1: number | null;
  maxErrorCm1: number | null;
  uniqueBandCount: number;
  uniqueStepCount: number;
}

/**
 * Recompute calibration error scatter RMS and summary metrics after excluding
 * user-selected outlier points.
 */
export function computeOutlierFilteredCalMetrics(
  rows: readonly GratingCalErrorRow[],
  excludedKeys: ReadonlySet<string>,
): OutlierFilteredCalMetrics {
  let includedCount = 0;
  let sumSq = 0;
  let sumErr = 0;
  let minError = Infinity;
  let maxError = -Infinity;
  const bands = new Map<string, { sumSq: number; count: number }>();
  const steps = new Set<number>();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (excludedKeys.has(getCalErrorRowKey(row, i))) continue;
    includedCount += 1;
    sumSq += row.errorCm1 * row.errorCm1;
    sumErr += row.errorCm1;
    if (row.errorCm1 < minError) minError = row.errorCm1;
    if (row.errorCm1 > maxError) maxError = row.errorCm1;

    const bandKey = row.lineCm1.toFixed(3);
    const existing = bands.get(bandKey);
    if (existing) {
      existing.sumSq += row.errorCm1 * row.errorCm1;
      existing.count += 1;
    } else {
      bands.set(bandKey, { sumSq: row.errorCm1 * row.errorCm1, count: 1 });
    }
    steps.add(row.step);
  }

  let equalBandRmsCm1: number | null = null;
  if (bands.size > 0) {
    let bandMeanSqSum = 0;
    for (const entry of bands.values()) {
      bandMeanSqSum += entry.sumSq / entry.count;
    }
    equalBandRmsCm1 = Math.sqrt(bandMeanSqSum / bands.size);
  }

  return {
    totalCount: rows.length,
    includedCount,
    excludedCount: rows.length - includedCount,
    rmsCm1: includedCount > 0 ? Math.sqrt(sumSq / includedCount) : null,
    equalBandRmsCm1,
    meanErrorCm1: includedCount > 0 ? sumErr / includedCount : null,
    minErrorCm1: includedCount > 0 ? minError : null,
    maxErrorCm1: includedCount > 0 ? maxError : null,
    uniqueBandCount: bands.size,
    uniqueStepCount: steps.size,
  };
}
