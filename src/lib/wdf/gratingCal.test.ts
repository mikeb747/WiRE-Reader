import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  computeAbsWavenumberAtPixel,
  convertPixelsWithGratingCal,
  detectPeaks,
  getSpectrum,
  hasGratingCalInfoSignature,
  isGratingCalInfoText,
  isPixelAxisWdf,
  matchCalInfoToWdf,
  parseGratingCalInfo,
  parseWdf,
  resolveSpectrumGratingPosition,
  solveMotorStepForCenterWavenumber,
} from './index.ts';

const CAL_INFO_PATH = path.resolve('public/assets/aistudio/405nm_2400_CalInfo_e6fd5b43.txt');
const GRATING_CAL_WDF_PATH = path.resolve(
  'public/assets/aistudio/405nm_2400_GratingCalData_b178f2fe.txt',
);

test('parseGratingCalInfo parses 405nm_2400_CalInfo.txt metadata, optical parameters, and 486 error rows', () => {
  const rawBytes = fs.readFileSync(CAL_INFO_PATH);
  const text = rawBytes.toString('utf8');

  assert.equal(hasGratingCalInfoSignature(new Uint8Array(rawBytes)), true);
  assert.equal(isGratingCalInfoText(text), true);

  const cal = parseGratingCalInfo(text, '405nm_2400_CalInfo.txt');

  assert.equal(cal.operator, 'Ramantest');
  assert.equal(cal.dateTime, '15/12/2026, 09:32');
  assert.equal(cal.instrumentSerial, 'H23456');
  assert.equal(cal.cameraSerial, '5EHX62');
  assert.equal(cal.laserName, '405-2400 P1 HiRes');
  assert.equal(cal.gratingName, '2400 l/mm (vis)');
  assert.equal(cal.grooveDensity, 2400);
  assert.equal(cal.spectralOrder, 1);
  assert.equal(cal.slitWidth, 20);
  assert.equal(cal.wavenumberStart, 19675);
  assert.equal(cal.wavenumberEnd, 26575);
  assert.equal(cal.wavenumberStep, 100);
  assert.equal(cal.zeroOffsetDeg, 0.010594);
  assert.equal(cal.motorStepSizeStepsPerDeg, -1316);
  assert.equal(cal.includedAngleDeg, 37.6728);
  assert.equal(cal.focalLengthMm, 208.32);
  assert.equal(cal.focalLengthCorrection, 0.0001963);
  assert.equal(cal.rmsDeviation, 0.6185);
  assert.equal(cal.errorRows.length, 486);
  assert.equal(cal.uniqueSteps.length, 69);

  // Auto-inferred Centrus 1040px CCD detector geometry from error rows
  assert.equal(cal.inferredPixelWidthMm, 0.026);
  assert.equal(cal.inferredCentrePixel, 517);
  assert.ok(cal.fitVerificationRmsDiff !== null && cal.fitVerificationRmsDiff < 0.02);
});

test('Renishaw Czerny-Turner dispersion equation reproduces all 486 CalInfo error rows within <= 0.04 cm^-1', () => {
  const text = fs.readFileSync(CAL_INFO_PATH, 'utf8');
  const cal = parseGratingCalInfo(text, '405nm_2400_CalInfo.txt');

  let sseResidual = 0;
  let maxErrDiscrepancy = 0;
  for (const row of cal.errorRows) {
    const computed = computeAbsWavenumberAtPixel(row.pixel, row.step, cal);
    const residual = computed - row.lineCm1;
    sseResidual += residual * residual;
    const discrepancy = Math.abs(residual - row.errorCm1);
    if (discrepancy > maxErrDiscrepancy) maxErrDiscrepancy = discrepancy;
  }

  const rmsResidual = Math.sqrt(sseResidual / cal.errorRows.length);
  assert.ok(
    Math.abs(rmsResidual - 0.6185) < 0.002,
    `Expected RMS deviation ~0.6185 cm^-1, got ${rmsResidual.toFixed(6)}`,
  );
  assert.ok(
    maxErrDiscrepancy < 0.04,
    `Expected max error discrepancy < 0.04 cm^-1, got ${maxErrDiscrepancy.toFixed(5)}`,
  );
});

test('converts real 405nm_2400_GratingCalData WDF spectra from Arbitrary pixels to exact Abs. cm^-1', () => {
  const calText = fs.readFileSync(CAL_INFO_PATH, 'utf8');
  const cal = parseGratingCalInfo(calText, '405nm_2400_CalInfo.txt');

  const wdfBuf = fs.readFileSync(GRATING_CAL_WDF_PATH);
  const wdf = parseWdf(
    wdfBuf.buffer.slice(wdfBuf.byteOffset, wdfBuf.byteOffset + wdfBuf.byteLength),
  );

  assert.equal(isPixelAxisWdf(wdf), true);
  assert.equal(wdf.header.spectraCollected, 71);
  assert.equal(wdf.header.pointsPerSpectrum, 1039);

  // Verify ExposureS origin now decodes as numeric seconds rather than FILETIME dates
  const expOrigin = wdf.origins.find((o) => o.label === 'ExposureS');
  assert.ok(expOrigin);
  assert.equal(typeof expOrigin.values[0], 'number');

  // Auto-match chooses the 405nm_2400 CalInfo
  const matchedId = matchCalInfoToWdf(wdf, '405nm_2400_GratingCalData.txt', null, [
    { id: 'cal-1', fileName: '405nm_2400_CalInfo.txt', folderName: null, calInfo: cal },
  ]);
  assert.equal(matchedId, 'cal-1');

  // Spectrum 0: reference Xenon spectrum centred on 21407.65678 cm^-1 -> main peak must land near 21407.66 cm^-1
  const pos0 = resolveSpectrumGratingPosition(wdf, 0, cal);
  assert.equal(pos0.isCalibratable, true);
  assert.equal(pos0.stepSource, 'solvedFromCenterWn');
  assert.ok(pos0.motorStep !== null);

  const absAxis0 = convertPixelsWithGratingCal(wdf.xAxis!.values, pos0.motorStep!, cal, 'wavenumber');
  const y0 = getSpectrum(wdf, 0);
  const peaks0 = detectPeaks(absAxis0.values, y0, 5, 12);
  const strongest0 = [...peaks0].sort((a, b) => b.intensity - a.intensity)[0];
  assert.ok(strongest0, 'Expected prominent Xenon emission peak in spectrum 0');
  assert.ok(
    Math.abs(strongest0.x - 21407.66) < 2.0,
    `Expected spectrum 0 main peak near 21407.66 cm^-1, got ${strongest0.x.toFixed(2)}`,
  );

  // Spectrum 2 (sweep index 1, CenterWaveNo = 19775 -> step -52504): strongest peak is Xenon 20802.91 cm^-1
  const pos2 = resolveSpectrumGratingPosition(wdf, 2, cal);
  assert.equal(pos2.isCalibratable, true);
  assert.equal(pos2.stepSource, 'calInfoStep');
  assert.equal(pos2.motorStep, -52504);

  const absAxis2 = convertPixelsWithGratingCal(wdf.xAxis!.values, pos2.motorStep!, cal, 'wavenumber');
  const y2 = getSpectrum(wdf, 2);
  const peaks2 = detectPeaks(absAxis2.values, y2, 5, 12);
  const strongest2 = [...peaks2].sort((a, b) => b.intensity - a.intensity)[0];
  assert.ok(strongest2);
  assert.ok(
    Math.abs(strongest2.x - 20802.91) < 2.0,
    `Expected spectrum 2 main peak near 20802.91 cm^-1, got ${strongest2.x.toFixed(2)}`,
  );

  // Wavelength (nm) conversion from the same CalInfo produces consistent 1e7 / wn
  const nmAxis2 = convertPixelsWithGratingCal(wdf.xAxis!.values, pos2.motorStep!, cal, 'nanometre');
  assert.ok(Math.abs(nmAxis2.values[0] - 1e7 / absAxis2.values[0]) < 1e-6);

  // Spectrum 70 (trailing empty sentinel with CenterWaveNo = 0) is cleanly flagged non-calibratable
  const pos70 = resolveSpectrumGratingPosition(wdf, 70, cal);
  assert.equal(pos70.isCalibratable, false);
  assert.equal(pos70.motorStep, null);

  // Direct step solver matches all 69 sweep steps within <= 1.5 steps
  const centerOrigin = wdf.origins.find((o) => o.label === 'CenterWaveNo.')!;
  for (let i = 1; i <= 69; i++) {
    const cw = centerOrigin.values[i] as number;
    const solved = solveMotorStepForCenterWavenumber(cw, cal);
    const actual = cal.uniqueSteps[i - 1];
    assert.ok(
      Math.abs(solved - actual) <= 1.5,
      `Spectrum ${i} (cw=${cw}): solved=${solved.toFixed(2)} vs actual=${actual}`,
    );
  }
});
