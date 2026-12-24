import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeClampedDragZoom,
  computeDragOverlayRect,
  computeOutlierBoxRect,
  computeOutlierFilteredCalMetrics,
  getCalErrorRowKey,
  selectPointKeysInBox,
  type PlotBox,
  type PlotDomain2D,
} from './plotZoom';
import type { GratingCalErrorRow } from './wdf/gratingCal';

const BOX: PlotBox = { left: 60, top: 20, width: 800, height: 400 };
const DOMAIN: PlotDomain2D = { xMin: 0, xMax: 4000, yMin: 0, yMax: 1000 };

describe('computeClampedDragZoom', () => {
  it('snaps X1 to axis minimum (0) when drag starts left of plot frame', () => {
    // Drag starts at svgX=10 (inside left margin, left of plotBox.left=60 -> snaps to 0)
    // and ends at svgX=460 (halfway across 800px -> x=2000), svgY=120..320 (y=750..250)
    const res = computeClampedDragZoom(
      { x: 10, y: 120 },
      { x: 460, y: 320 },
      BOX,
      DOMAIN,
    );
    assert.equal(res.mode, 'xy');
    assert.ok(res.xRange);
    assert.ok(res.yRange);
    assert.equal(res.xRange[0], 0);
    assert.equal(res.xRange[1], 2000);
    assert.equal(res.yRange[0], 250);
    assert.equal(res.yRange[1], 750);
  });

  it('snaps X2 to axis maximum and Y bounds to plot edges when dragging beyond borders', () => {
    const res = computeClampedDragZoom(
      { x: 460, y: -15 },
      { x: 950, y: 500 },
      BOX,
      DOMAIN,
    );
    assert.equal(res.mode, 'xy');
    assert.deepEqual(res.xRange, [2000, 4000]);
    assert.deepEqual(res.yRange, [0, 1000]);
  });

  it('supports X-only zoom when vertical drag is below threshold', () => {
    const res = computeClampedDragZoom(
      { x: 160, y: 200 },
      { x: 360, y: 204 },
      BOX,
      DOMAIN,
    );
    assert.equal(res.mode, 'x');
    assert.deepEqual(res.xRange, [500, 1500]);
    assert.equal(res.yRange, null);
  });

  it('supports Y-only zoom when horizontal drag is below threshold', () => {
    const res = computeClampedDragZoom(
      { x: 300, y: 120 },
      { x: 303, y: 320 },
      BOX,
      DOMAIN,
    );
    assert.equal(res.mode, 'y');
    assert.equal(res.xRange, null);
    assert.deepEqual(res.yRange, [250, 750]);
  });

  it('returns mode=none when both drag deltas are below threshold', () => {
    const res = computeClampedDragZoom(
      { x: 100, y: 100 },
      { x: 104, y: 103 },
      BOX,
      DOMAIN,
    );
    assert.equal(res.mode, 'none');
    assert.equal(res.xRange, null);
    assert.equal(res.yRange, null);
  });
});

describe('computeDragOverlayRect', () => {
  it('draws clamped 2D rectangle when dragging diagonally from outside left edge', () => {
    const rect = computeDragOverlayRect({ x: 12, y: 80 }, { x: 260, y: 280 }, BOX);
    assert.equal(rect.mode, 'xy');
    assert.equal(rect.x, 60);
    assert.equal(rect.y, 80);
    assert.equal(rect.width, 200);
    assert.equal(rect.height, 200);
  });

  it('draws full-height band when dragging strictly horizontally', () => {
    const rect = computeDragOverlayRect({ x: 100, y: 200 }, { x: 250, y: 201 }, BOX);
    assert.equal(rect.mode, 'x');
    assert.equal(rect.y, BOX.top);
    assert.equal(rect.height, BOX.height);
  });
});

describe('computeOutlierFilteredCalMetrics', () => {
  const sampleRows: GratingCalErrorRow[] = [
    { lineCm1: 12000, pixel: 500, step: -50000, errorCm1: 0.1 },
    { lineCm1: 12000, pixel: 510, step: -50100, errorCm1: -0.1 },
    { lineCm1: 13000, pixel: 520, step: -50200, errorCm1: 0.1 },
    { lineCm1: 13000, pixel: 530, step: -50300, errorCm1: 2.5 }, // outlier
  ];

  it('computes full RMS when no outliers are excluded', () => {
    const m = computeOutlierFilteredCalMetrics(sampleRows, new Set());
    assert.equal(m.includedCount, 4);
    assert.equal(m.excludedCount, 0);
    const expectedRms = Math.sqrt((0.01 + 0.01 + 0.01 + 6.25) / 4);
    assert.ok(m.rmsCm1 !== null && Math.abs(m.rmsCm1 - expectedRms) < 1e-9);
  });

  it('drops RMS cleanly when outlier point is excluded', () => {
    const outlierKey = getCalErrorRowKey(sampleRows[3], 3);
    const m = computeOutlierFilteredCalMetrics(sampleRows, new Set([outlierKey]));
    assert.equal(m.includedCount, 3);
    assert.equal(m.excludedCount, 1);
    assert.ok(m.rmsCm1 !== null && Math.abs(m.rmsCm1 - 0.1) < 1e-9);
    assert.ok(m.equalBandRmsCm1 !== null && Math.abs(m.equalBandRmsCm1 - 0.1) < 1e-9);
    assert.equal(m.maxErrorCm1, 0.1);
  });

  it('handles all points excluded gracefully with null RMS', () => {
    const allKeys = new Set(sampleRows.map((r, i) => getCalErrorRowKey(r, i)));
    const m = computeOutlierFilteredCalMetrics(sampleRows, allKeys);
    assert.equal(m.includedCount, 0);
    assert.equal(m.excludedCount, 4);
    assert.equal(m.rmsCm1, null);
    assert.equal(m.equalBandRmsCm1, null);
  });
});

describe('computeOutlierBoxRect & selectPointKeysInBox', () => {
  it('selects all points falling inside a clamped 2D marquee box in one drag', () => {
    const rect = computeOutlierBoxRect({ x: 10, y: 10 }, { x: 260, y: 160 }, BOX);
    assert.equal(rect.active, true);
    assert.equal(rect.x, 60);
    assert.equal(rect.y, 20);
    assert.equal(rect.width, 200);
    assert.equal(rect.height, 140);

    const pts = [
      { key: 'a', sx: 80, sy: 40 },
      { key: 'b', sx: 255, sy: 158 },
      { key: 'c', sx: 262, sy: 100 }, // within 3px hitPad
      { key: 'd', sx: 400, sy: 50 }, // outside X
      { key: 'e', sx: 150, sy: 250 }, // outside Y
    ];
    assert.deepEqual(selectPointKeysInBox(pts, rect), ['a', 'b', 'c']);
  });

  it('ignores tiny click-sized drags below threshold', () => {
    const rect = computeOutlierBoxRect({ x: 120, y: 120 }, { x: 123, y: 124 }, BOX, 6);
    assert.equal(rect.active, false);
    assert.deepEqual(selectPointKeysInBox([{ key: 'a', sx: 121, sy: 122 }], rect), []);
  });
});
