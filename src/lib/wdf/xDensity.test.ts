import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  computeXPositionDensityProfile,
  extractUniqueSortedXPositions,
  lookupXDensityAt,
  mapRelativeDensityToColor,
  parseGratingCalInfo,
} from './index.ts';

const CAL_INFO_660_PATH = path.resolve('public/assets/aistudio/660nm_1500_CalInfo_92c2f7b8.txt');

test('extractUniqueSortedXPositions deduplicates stacked points (1, 80, or 800 at same X) and sorts ascending', () => {
  const stacked: number[] = [];
  for (let i = 0; i < 800; i++) stacked.push(14000.25);
  for (let i = 0; i < 80; i++) stacked.push(12000.5);
  stacked.push(11500.0, 14000.25000001, Number.NaN, Infinity);

  const unique = extractUniqueSortedXPositions(stacked);
  assert.deepEqual(unique, [11500.0, 12000.5, 14000.25]);
});

test('computeXPositionDensityProfile uses 10% rolling window in 1% steps, shifts inward at edges, and matches expected percentages', () => {
  // 23 unique bands spanning [11050, 15300] (range = 4250, 10% window = 425, expected avg = 2.3)
  // Place a gap near the left (0 bands), single band, cluster of 5 bands in the middle
  const uniqueBands = [
    11600,
    12100,
    12400,
    12900,
    13000,
    13050,
    13100,
    13150,
    13200,
    13500,
    13600,
    13700,
    13800,
    13900,
    14000,
    14100,
    14200,
    14300,
    14400,
    14500,
    14600,
    14700,
    15100,
  ];
  assert.equal(uniqueBands.length, 23);

  // Repeat band 13100 500 times to verify multiplicity has zero effect
  const withManyDuplicates = [...uniqueBands, ...new Array(500).fill(13100)];

  const profilePlain = computeXPositionDensityProfile(uniqueBands, 11050, 15300);
  const profileDupes = computeXPositionDensityProfile(withManyDuplicates, 11050, 15300);

  assert.equal(profilePlain.enabled, true);
  assert.equal(profilePlain.totalUniqueCount, 23);
  assert.ok(Math.abs(profilePlain.windowWidth - 425) < 1e-9);
  assert.ok(Math.abs(profilePlain.expectedAverage - 2.3) < 1e-9);
  assert.equal(profilePlain.samples.length, 101);

  // Every sample must be identical regardless of 500 duplicate points at x=13100
  for (let i = 0; i < profilePlain.samples.length; i++) {
    assert.equal(profileDupes.samples[i].uniqueCount, profilePlain.samples[i].uniqueCount);
    assert.equal(profileDupes.samples[i].relativeDensity, profilePlain.samples[i].relativeDensity);
  }

  // Every single window (including near 0% and 100%) must maintain full 10% width (425 cm^-1)
  // and stay strictly within [11050, 15300]
  for (const s of profilePlain.samples) {
    assert.ok(s.windowStart >= 11050 - 1e-9, `windowStart ${s.windowStart} < 11050`);
    assert.ok(s.windowEnd <= 15300 + 1e-9, `windowEnd ${s.windowEnd} > 15300`);
    assert.ok(
      Math.abs(s.windowEnd - s.windowStart - 425) < 1e-6,
      `Window width must remain 425 everywhere, got ${s.windowEnd - s.windowStart}`,
    );
  }

  // Left edge (x=11050, window [11050, 11475]) has 0 bands -> 0%
  assert.equal(profilePlain.samples[0].windowStart, 11050);
  assert.equal(profilePlain.samples[0].windowEnd, 11475);
  assert.equal(profilePlain.samples[0].uniqueCount, 0);
  assert.equal(Math.round(profilePlain.samples[0].relativePercent), 0);

  // Right edge (x=15300, window [14875, 15300]) has 1 band (15100) -> ~43%
  const last = profilePlain.samples[100];
  assert.equal(last.windowStart, 14875);
  assert.equal(last.windowEnd, 15300);
  assert.equal(last.uniqueCount, 1);
  assert.equal(Math.round(last.relativePercent), 43);

  // Cluster around x=13050 ([12837.5, 13262.5]) contains 6 bands (12900..13200) -> ~261%
  const clusterSample = lookupXDensityAt(profilePlain, 13050);
  assert.ok(clusterSample && clusterSample.uniqueCount >= 5);
  assert.ok(clusterSample.relativeDensity > 2.0);
});

test('computeXPositionDensityProfile handles edge cases gracefully (empty, single unique X, invalid domain)', () => {
  const empty = computeXPositionDensityProfile([], 11000, 15000);
  assert.equal(empty.enabled, false);
  assert.equal(empty.samples.length, 0);
  assert.equal(lookupXDensityAt(empty, 13000), null);

  // 100 points all sharing one single X value -> only 1 unique X position -> gracefully disabled
  const singleBand = computeXPositionDensityProfile(new Array(100).fill(12500), 12000, 13000);
  assert.equal(singleBand.enabled, false);
  assert.equal(singleBand.totalUniqueCount, 1);
  assert.equal(singleBand.samples.length, 0);

  // Degenerate zero-width domain -> gracefully disabled
  const badDomain = computeXPositionDensityProfile([12000, 13000], 12500, 12500);
  assert.equal(badDomain.enabled, false);
});

test('mapRelativeDensityToColor creates a subtle diverging scale centred at 1.0 (white)', () => {
  const avg = mapRelativeDensityToColor(1.0);
  assert.equal(avg.color, 'rgb(255, 255, 255)');
  assert.equal(avg.intensity, 0);

  const low = mapRelativeDensityToColor(0.0);
  const below = mapRelativeDensityToColor(0.5);
  const above = mapRelativeDensityToColor(1.5);
  const high = mapRelativeDensityToColor(2.4);

  // Intensity stays subtle (<= 25%) and increases with distance from 1.0
  assert.ok(low.intensity > below.intensity && below.intensity > 0);
  assert.ok(low.intensity <= 0.25);
  assert.ok(high.intensity > above.intensity && above.intensity > 0);
  assert.ok(high.intensity <= 0.25);

  // Below average has stronger blue than red; above average has stronger red than blue
  const parseRgb = (s: string) => s.match(/\d+/g)!.map(Number);
  const [lr, , lb] = parseRgb(low.color);
  const [hr, , hb] = parseRgb(high.color);
  assert.ok(lb > lr, `Expected blue tint for low density, got ${low.color}`);
  assert.ok(hr > hb, `Expected pink/red tint for high density, got ${high.color}`);
});

test('real 660nm_1500_CalInfo.txt produces valid 23-band rolling density profile in both Abs. cm^-1 and Raman Shift', () => {
  const cal = parseGratingCalInfo(fs.readFileSync(CAL_INFO_660_PATH, 'utf8'), '660nm_1500_CalInfo.txt');
  const absXs = cal.errorRows.map((r) => r.lineCm1);
  const minX = Math.min(...absXs);
  const maxX = Math.max(...absXs);
  const pad = (maxX - minX) * 0.04;

  const absProfile = computeXPositionDensityProfile(absXs, minX - pad, maxX + pad);
  assert.equal(absProfile.enabled, true);
  assert.equal(absProfile.totalUniqueCount, 23);
  assert.ok(Math.abs(absProfile.expectedAverage - 2.3) < 1e-9);
  assert.equal(absProfile.samples.length, 101);
  assert.ok(absProfile.samples.some((s) => s.relativeDensity < 0.9), 'Expected sparse regions');
  assert.ok(absProfile.samples.some((s) => s.relativeDensity > 1.2), 'Expected denser regions');

  // Mirroring into Raman Shift (laser - wn) reverses the profile identically
  const laserWn = 1e7 / 660;
  const shiftXs = absXs.map((wn) => laserWn - wn);
  const sMin = laserWn - (maxX + pad);
  const sMax = laserWn - (minX - pad);
  const shiftProfile = computeXPositionDensityProfile(shiftXs, sMin, sMax);
  assert.equal(shiftProfile.totalUniqueCount, 23);
  for (let i = 0; i <= 100; i++) {
    assert.equal(
      shiftProfile.samples[i].uniqueCount,
      absProfile.samples[100 - i].uniqueCount,
      `Raman shift density at step ${i} should mirror Abs. cm^-1 step ${100 - i}`,
    );
  }
});
