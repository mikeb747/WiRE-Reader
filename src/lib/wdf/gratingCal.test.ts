import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  analyzeWdfPeakLineMatch,
  buildCalInfoFromRegistry,
  buildCalInfoFromRegistryForCalInfo,
  buildCalInfoFromWdf,
  buildCalInfoFromWdfScansAndLines,
  listCalibrationRegistries,
  matchScanPeaksToLinesAffine,
  computeAbsWavenumberAtPixel,
  computeCalInfoErrorScatterStats,
  computeCalibrationPointWeights,
  computePerBandCalibrationSummary,
  convertPixelsWithGratingCal,
  decodeCalInfoTextBytes,
  deriveBuiltCalInfoFileName,
  detectPeaks,
  evaluateCalInfoWithOverrides,
  filterActiveCalibrationLines,
  fitExtendedChromaticModel,
  findSpectrumIndexForMotorStep,
  formatCalibrationParamDecimal,
  formatCalibrationWeightingAxesLabel,
  formatGratingCalInfoText,
  computeExtendedChromaticAbsWavenumberAtPixel,
  getCalibrationLineKey,
  getSpectrum,
  hasCalibrationLinesSignature,
  hasEmbeddedWdfGratingCal,
  hasGratingCalInfoSignature,
  isCalibrationLinesText,
  isGratingCalDataWdf,
  isGratingCalInfoText,
  isPixelAxisWdf,
  matchCalInfoToWdf,
  matchLinesFileToWdf,
  parseCalibrationLines,
  parseGratingCalInfo,
  parseWdf,
  projectCalibrationLinesForDisplay,
  refitGratingCalInfoWithoutOutliers,
  resolveCalibrationLaserWavenumber,
  resolveSpectrumGratingPosition,
  selectLatestCalibrationRegistry,
  solveMotorStepForCenterWavenumber,
  solvePixelForAbsWavenumber,
} from './index.ts';
import { parseRegistry, summarizeRegistry } from '../../registry/index.ts';

const CAL_INFO_PATH = path.resolve('public/assets/aistudio/405nm_2400_CalInfo_e6fd5b43.txt');
const CAL_INFO_532_PATH = path.resolve('public/assets/aistudio/532nm_2400_CalInfo_31c177af.txt');
const CAL_INFO_660_PATH = path.resolve('public/assets/aistudio/660nm_1500_CalInfo_92c2f7b8.txt');
const CAL_INFO_785_PATH = path.resolve('public/assets/aistudio/785nm_1500_CalInfo_3e704db2.txt');
const GRATING_CAL_WDF_PATH = path.resolve(
  'public/assets/aistudio/405nm_2400_GratingCalData_b178f2fe.txt',
);
const GRATING_CAL_660_WDF_PATH = path.resolve(
  'public/assets/aistudio/660nm_1500_GratingCalData.wdf_27ab3b39.txt',
);
const LNS_532_PATH = path.resolve('public/assets/aistudio/Virsa_532nm_2400_624d841b.txt');
const LNS_660_PATH = path.resolve('public/assets/aistudio/Virsa_660_1500.lns_246e0cce.txt');
const LNS_785_PATH = path.resolve('public/assets/aistudio/Virsa_785nm_1500_02e1f898.txt');
const REG_VIRSA_2025_PATH = path.resolve('public/assets/aistudio/AJ4F17_20250813_sys_47160748.txt');
const REG_INVIA_PATH = path.resolve('public/assets/aistudio/ANJ351_AGENZIA_inVia_7988e490.txt');
const REG_INVIA_2026_PATH = path.resolve('public/assets/aistudio/F8UE48_20260407_sys_719b89e1.txt');
const GRATING_CAL_600_WDF_PATH = path.resolve(
  'public/assets/aistudio/600nm_1500_CalData.wdf_7246c982.txt',
);
const LNS_660_NEWER_PATH = path.resolve(
  'public/assets/aistudio/Virsa_660_1500_-_newer.lns_9785a004.txt',
);
const CAL_INFO_WIRE_REF_PATH = path.resolve(
  'public/assets/aistudio/Calibration_Info_5366e232.txt',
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

test('parseCalibrationLines detects and parses real Renishaw .lns files (532nm & 785nm) and rejects non-lns files', () => {
  const bytes532 = fs.readFileSync(LNS_532_PATH);
  const text532 = bytes532.toString('utf8');
  assert.equal(hasCalibrationLinesSignature(new Uint8Array(bytes532), 'Virsa_532nm_2400.txt'), true);
  assert.equal(isCalibrationLinesText(text532, 'Virsa_532nm_2400.txt'), true);
  assert.equal(isGratingCalInfoText(text532), false);

  const lns532 = parseCalibrationLines(text532, 'Virsa_532nm_2400.lns');
  assert.equal(lns532.lines.length, 16);
  assert.equal(lns532.minWavenumberCm1, 14887.5);
  assert.equal(lns532.maxWavenumberCm1, 18874.37);
  assert.equal(lns532.lines[0].expectedIntensity, 12158);
  assert.equal(lns532.lines[8].wavenumberCm1, 17086.75);
  assert.equal(lns532.lines[8].expectedIntensity, 110408);

  // 785nm file is stored descending in the source file; parser normalizes ascending
  const bytes785 = fs.readFileSync(LNS_785_PATH);
  const text785 = bytes785.toString('utf8');
  assert.equal(hasCalibrationLinesSignature(new Uint8Array(bytes785), 'Virsa_785nm_1500.txt'), true);
  assert.equal(isCalibrationLinesText(text785, 'Virsa_785nm_1500.txt'), true);

  const lns785 = parseCalibrationLines(text785, 'Virsa_785nm_1500.lns');
  assert.equal(lns785.lines.length, 17);
  assert.equal(lns785.minWavenumberCm1, 9467.538503);
  assert.equal(lns785.maxWavenumberCm1, 13097.39618);
  assert.equal(lns785.lines[lns785.lines.length - 1].expectedIntensity, 50710);

  // Reject CalInfo.txt, WDF binary, and Windows Registry files
  const calBytes = fs.readFileSync(CAL_INFO_PATH);
  assert.equal(hasCalibrationLinesSignature(new Uint8Array(calBytes), '405nm_2400_CalInfo.txt'), false);
  assert.equal(isCalibrationLinesText(calBytes.toString('utf8')), false);

  const wdfBytes = fs.readFileSync(GRATING_CAL_WDF_PATH);
  assert.equal(hasCalibrationLinesSignature(new Uint8Array(wdfBytes.subarray(0, 512))), false);
  assert.equal(isCalibrationLinesText('Windows Registry Editor Version 5.00\r\n[HKEY_LOCAL_MACHINE]\r\n'), false);
});

test('solvePixelForAbsWavenumber and projectCalibrationLinesForDisplay accurately map .lns peaks onto GratingCalData scans', () => {
  const cal = parseGratingCalInfo(fs.readFileSync(CAL_INFO_PATH, 'utf8'), '405nm_2400_CalInfo.txt');
  const wdfBuf = fs.readFileSync(GRATING_CAL_WDF_PATH);
  const wdf = parseWdf(
    wdfBuf.buffer.slice(wdfBuf.byteOffset, wdfBuf.byteOffset + wdfBuf.byteLength),
  );

  // Round-trip accuracy of solvePixelForAbsWavenumber across every CalInfo error row (< 1e-6 px)
  for (const row of cal.errorRows) {
    const wn = computeAbsWavenumberAtPixel(row.pixel, row.step, cal);
    const recoveredPixel = solvePixelForAbsWavenumber(wn, row.step, cal);
    assert.ok(
      Math.abs(recoveredPixel - row.pixel) < 1e-6,
      `Round-trip pixel mismatch at step=${row.step}, pixel=${row.pixel}: got ${recoveredPixel}`,
    );
  }

  // Build a Xenon .lns file from the unique calibration lines in 405nm_2400_CalInfo
  const uniqueLines = Array.from(new Set(cal.errorRows.map((r) => r.lineCm1))).sort((a, b) => a - b);
  const xenonLnsText = uniqueLines.map((wn) => `${wn.toFixed(2)}\t10000`).join('\n');
  const xenonLns = parseCalibrationLines(xenonLnsText, 'Virsa_405_2400_Xenon_20647-24516-3.lns');

  // Spectrum 0 (Centre = 21407.65678 cm^-1)
  const pos0 = resolveSpectrumGratingPosition(wdf, 0, cal);
  assert.ok(pos0.isCalibratable && pos0.motorStep !== null);
  const absAxis0 = convertPixelsWithGratingCal(wdf.xAxis!.values, pos0.motorStep!, cal, 'wavenumber');
  const xMin0 = Math.min(absAxis0.values[0], absAxis0.values[absAxis0.values.length - 1]);
  const xMax0 = Math.max(absAxis0.values[0], absAxis0.values[absAxis0.values.length - 1]);

  // Project into Abs. cm^-1
  const projectedWn = projectCalibrationLinesForDisplay(xenonLns, 'wavenumber', { min: xMin0, max: xMax0 });
  assert.ok(projectedWn.length >= 6, `Expected >= 6 Xenon lines in Spectrum 0, got ${projectedWn.length}`);
  assert.ok(
    projectedWn.some((p) => Math.abs(p.wavenumberCm1 - 21407.66) < 0.05),
    'Expected 21407.66 cm^-1 line in Spectrum 0',
  );

  // Project the exact same lines into native CCD pixel coordinates via CalInfo inverse solver
  const projectedPx = projectCalibrationLinesForDisplay(
    xenonLns,
    'native',
    { min: 2, max: 1040 },
    { gratingCal: { calInfo: cal, motorStep: pos0.motorStep! } },
  );
  assert.equal(projectedPx.length, projectedWn.length);
  const centreLinePx = projectedPx.find((p) => Math.abs(p.wavenumberCm1 - 21407.66) < 0.05);
  assert.ok(centreLinePx);
  assert.ok(
    Math.abs(centreLinePx.displayX - 517) < 0.1,
    `Expected 21407.66 cm^-1 to project to centre pixel ~517, got ${centreLinePx.displayX}`,
  );

  // Project into Wavelength (nm)
  const projectedNm = projectCalibrationLinesForDisplay(xenonLns, 'nanometre', {
    min: 1e7 / xMax0,
    max: 1e7 / xMin0,
  });
  assert.equal(projectedNm.length, projectedWn.length);

  // Auto-matching prefers the exact CalInfo.linesFile match over 532nm & 785nm .lns files
  const lns532 = parseCalibrationLines(fs.readFileSync(LNS_532_PATH, 'utf8'), 'Virsa_532nm_2400.lns');
  const lns785 = parseCalibrationLines(fs.readFileSync(LNS_785_PATH, 'utf8'), 'Virsa_785nm_1500.lns');
  const bestId = matchLinesFileToWdf(wdf, '405nm_2400_GratingCalData.txt', null, cal, [
    { id: 'lns-532', fileName: 'Virsa_532nm_2400.txt', folderName: null, linesFile: lns532 },
    { id: 'lns-785', fileName: 'Virsa_785nm_1500.txt', folderName: null, linesFile: lns785 },
    { id: 'lns-405', fileName: 'Virsa_405_2400_Xenon_20647-24516-3.lns', folderName: null, linesFile: xenonLns },
  ]);
  assert.equal(bestId, 'lns-405');
});

test('projectCalibrationLinesForDisplay classifies Found, Missing, and Untracked lines across 405nm, 532nm, and 785nm CalInfo steps', () => {
  const cal405 = parseGratingCalInfo(fs.readFileSync(CAL_INFO_PATH, 'utf8'), '405nm_2400_CalInfo.txt');
  const wdfBuf = fs.readFileSync(GRATING_CAL_WDF_PATH);
  const wdf = parseWdf(
    wdfBuf.buffer.slice(wdfBuf.byteOffset, wdfBuf.byteOffset + wdfBuf.byteLength),
  );

  const uniqueLines405 = Array.from(new Set(cal405.errorRows.map((r) => r.lineCm1))).sort((a, b) => a - b);
  const xenonLns = parseCalibrationLines(
    uniqueLines405.map((wn) => `${wn.toFixed(2)}\t10000`).join('\n'),
    'Virsa_405_2400_Xenon_20647-24516-3.lns',
  );

  // 1. Spectrum 0 (reference peak at 21407.66 cm^-1, not a calibration sweep step) -> all lines stay 'untracked'
  const pos0 = resolveSpectrumGratingPosition(wdf, 0, cal405);
  assert.equal(pos0.stepSource, 'solvedFromCenterWn');
  const abs0 = convertPixelsWithGratingCal(wdf.xAxis!.values, pos0.motorStep!, cal405, 'wavenumber');
  const proj0 = projectCalibrationLinesForDisplay(
    xenonLns,
    'wavenumber',
    { min: Math.min(abs0.values[0], abs0.values[abs0.values.length - 1]), max: Math.max(abs0.values[0], abs0.values[abs0.values.length - 1]) },
    {
      gratingCal: {
        calInfo: cal405,
        motorStep: pos0.motorStep!,
        stepSource: pos0.stepSource,
        centerWavenumberCm1: pos0.centerWavenumberCm1,
      },
    },
  );
  assert.ok(proj0.length >= 6);
  assert.ok(proj0.every((p) => p.detectionStatus === 'untracked' && p.matchedErrorRow === null));

  // 2. Step -46155 vs next step -45917: 22481.38 cm^-1 is Found at -46155 and Missing at -45917
  const stepIdx46155 = cal405.uniqueSteps.indexOf(-46155);
  const stepIdx45917 = cal405.uniqueSteps.indexOf(-45917);
  assert.ok(stepIdx46155 >= 0 && stepIdx45917 >= 0);

  const specIdx46155 = stepIdx46155 + 1; // index 0 is reference spectrum
  const specIdx45917 = stepIdx45917 + 1;

  const posFoundStep = resolveSpectrumGratingPosition(wdf, specIdx46155, cal405);
  assert.equal(posFoundStep.motorStep, -46155);
  const absFound = convertPixelsWithGratingCal(wdf.xAxis!.values, posFoundStep.motorStep!, cal405, 'wavenumber');
  const projFoundStep = projectCalibrationLinesForDisplay(
    xenonLns,
    'wavenumber',
    { min: Math.min(absFound.values[0], absFound.values[absFound.values.length - 1]), max: Math.max(absFound.values[0], absFound.values[absFound.values.length - 1]) },
    {
      gratingCal: {
        calInfo: cal405,
        motorStep: posFoundStep.motorStep!,
        stepSource: posFoundStep.stepSource,
        centerWavenumberCm1: posFoundStep.centerWavenumberCm1,
      },
    },
  );
  const line22481Found = projFoundStep.find((p) => Math.abs(p.wavenumberCm1 - 22481.38) < 0.05);
  assert.ok(line22481Found);
  assert.equal(line22481Found.detectionStatus, 'found');
  assert.ok(line22481Found.matchedErrorRow && Math.abs(line22481Found.matchedErrorRow.pixel - 674.75) < 0.1);

  const posMissingStep = resolveSpectrumGratingPosition(wdf, specIdx45917, cal405);
  assert.equal(posMissingStep.motorStep, -45917);
  const absMissing = convertPixelsWithGratingCal(wdf.xAxis!.values, posMissingStep.motorStep!, cal405, 'wavenumber');
  const projMissingWn = projectCalibrationLinesForDisplay(
    xenonLns,
    'wavenumber',
    { min: Math.min(absMissing.values[0], absMissing.values[absMissing.values.length - 1]), max: Math.max(absMissing.values[0], absMissing.values[absMissing.values.length - 1]) },
    {
      gratingCal: {
        calInfo: cal405,
        motorStep: posMissingStep.motorStep!,
        stepSource: posMissingStep.stepSource,
        centerWavenumberCm1: posMissingStep.centerWavenumberCm1,
      },
    },
  );
  const line22481Missing = projMissingWn.find((p) => Math.abs(p.wavenumberCm1 - 22481.38) < 0.05);
  const line22217Found = projMissingWn.find((p) => Math.abs(p.wavenumberCm1 - 22217.39) < 0.05);
  assert.ok(line22481Missing && line22217Found);
  assert.equal(line22481Missing.detectionStatus, 'missing');
  assert.equal(line22481Missing.matchedErrorRow, null);
  assert.equal(line22217Found.detectionStatus, 'found');
  assert.ok(line22217Found.matchedErrorRow !== null);

  // Same classification holds in native CCD pixel coordinates
  const projMissingPx = projectCalibrationLinesForDisplay(
    xenonLns,
    'native',
    { min: 2, max: 1040 },
    {
      gratingCal: {
        calInfo: cal405,
        motorStep: posMissingStep.motorStep!,
        stepSource: posMissingStep.stepSource,
        centerWavenumberCm1: posMissingStep.centerWavenumberCm1,
      },
    },
  );
  assert.equal(
    projMissingPx.find((p) => Math.abs(p.wavenumberCm1 - 22481.38) < 0.05)?.detectionStatus,
    'missing',
  );
  assert.equal(
    projMissingPx.find((p) => Math.abs(p.wavenumberCm1 - 22217.39) < 0.05)?.detectionStatus,
    'found',
  );

  // 3. Sweep-grid step with 0 recorded error rows (e.g. 26575 cm^-1) marks any in-view lines as 'missing'
  const emptySweepStep = solveMotorStepForCenterWavenumber(26575, cal405);
  const synthLns = parseCalibrationLines('26575.00\t1000\n26600.00\t500\n', 'synth.lns');
  const projEmptySweep = projectCalibrationLinesForDisplay(
    synthLns,
    'wavenumber',
    { min: 25800, max: 27300 },
    {
      gratingCal: {
        calInfo: cal405,
        motorStep: emptySweepStep,
        stepSource: 'solvedFromCenterWn',
        centerWavenumberCm1: 26575,
      },
    },
  );
  assert.equal(projEmptySweep.length, 2);
  assert.ok(projEmptySweep.every((p) => p.detectionStatus === 'missing'));

  // 4. Real 532nm_2400_CalInfo + Virsa_532nm_2400.lns: faint line 18403.84 Found at -58754, Missing at -58549
  const cal532 = parseGratingCalInfo(fs.readFileSync(CAL_INFO_532_PATH, 'utf8'), '532nm_2400_CalInfo.txt');
  const lns532 = parseCalibrationLines(fs.readFileSync(LNS_532_PATH, 'utf8'), 'Virsa_532nm_2400.lns');
  assert.ok(cal532.errorRows.length > 100);
  assert.ok(cal532.fitVerificationRmsDiff !== null && cal532.fitVerificationRmsDiff < 0.05);

  const proj532Found = projectCalibrationLinesForDisplay(
    lns532,
    'native',
    { min: 1, max: 1040 },
    { gratingCal: { calInfo: cal532, motorStep: -58754 } },
  );
  const proj532Missing = projectCalibrationLinesForDisplay(
    lns532,
    'native',
    { min: 1, max: 1040 },
    { gratingCal: { calInfo: cal532, motorStep: -58549 } },
  );
  assert.equal(
    proj532Found.find((p) => Math.abs(p.wavenumberCm1 - 18403.84) < 0.05)?.detectionStatus,
    'found',
  );
  assert.equal(
    proj532Missing.find((p) => Math.abs(p.wavenumberCm1 - 18403.84) < 0.05)?.detectionStatus,
    'missing',
  );

  // 5. Real 785nm_1500_CalInfo + Virsa_785nm_1500.lns: 6-decimal .lns wavenumbers match 2-decimal CalInfo entries
  const cal785 = parseGratingCalInfo(fs.readFileSync(CAL_INFO_785_PATH, 'utf8'), '785nm_1500_CalInfo.txt');
  const lns785 = parseCalibrationLines(fs.readFileSync(LNS_785_PATH, 'utf8'), 'Virsa_785nm_1500.lns');
  assert.ok(cal785.errorRows.length > 100);
  assert.ok(cal785.fitVerificationRmsDiff !== null && cal785.fitVerificationRmsDiff < 0.05);

  const firstStep785 = cal785.uniqueSteps[0];
  const proj785First = projectCalibrationLinesForDisplay(
    lns785,
    'native',
    { min: 1, max: 1040 },
    { gratingCal: { calInfo: cal785, motorStep: firstStep785 } },
  );
  assert.ok(proj785First.some((p) => p.detectionStatus === 'found'));
  const lowLine785 = proj785First.find((p) => Math.abs(p.wavenumberCm1 - 9467.538503) < 0.01);
  if (lowLine785 && cal785.errorRows.some((r) => r.step === firstStep785 && Math.abs(r.lineCm1 - 9467.54) < 0.01)) {
    assert.equal(lowLine785.detectionStatus, 'found');
  }
});

test('content-based detection identifies renamed CalInfo .txt files (UTF-8, UTF-16LE, no-space header) and rejects non-txt files', () => {
  const raw660 = fs.readFileSync(CAL_INFO_660_PATH);
  const text660 = raw660.toString('utf8');

  // Arbitrary .txt filenames (including typos like calinfi.txt or unrelated names) are detected strictly by content
  assert.equal(hasGratingCalInfoSignature(new Uint8Array(raw660), '660nm_1500_calinfi.txt'), true);
  assert.equal(hasGratingCalInfoSignature(new Uint8Array(raw660), 'completely_renamed.TXT'), true);
  assert.equal(isGratingCalInfoText(text660, 'completely_renamed.txt'), true);

  // Variant first line without space after // and lowercase
  const variantText = text660.replace(
    '// Calibration associated information',
    '//calibration associated information',
  );
  const variantUtf8 = new TextEncoder().encode(variantText);
  assert.equal(hasGratingCalInfoSignature(variantUtf8, 'notes.txt'), true);
  assert.equal(isGratingCalInfoText(variantText, 'notes.txt'), true);

  // UTF-8 BOM and UTF-16LE BOM variants
  const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...variantUtf8]);
  assert.equal(hasGratingCalInfoSignature(utf8Bom, 'bom_utf8.txt'), true);
  assert.equal(decodeCalInfoTextBytes(utf8Bom).startsWith('//calibration associated information'), true);

  const utf16LeBuf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(variantText, 'utf16le')]);
  const utf16LeBytes = new Uint8Array(utf16LeBuf);
  assert.equal(hasGratingCalInfoSignature(utf16LeBytes, 'bom_utf16.txt'), true);
  assert.equal(
    decodeCalInfoTextBytes(utf16LeBytes).startsWith('//calibration associated information'),
    true,
  );

  // Non-.txt filename or unrelated .txt content is rejected
  assert.equal(hasGratingCalInfoSignature(new Uint8Array(raw660), 'renamed.csv'), false);
  assert.equal(isGratingCalInfoText(text660, 'renamed.csv'), false);
  assert.equal(hasGratingCalInfoSignature(new TextEncoder().encode('Hello world\n1 2 3\n'), 'notes.txt'), false);
});

test('660nm_1500 dataset: renamed CalInfo auto-matches 660nm WDF + .lns and computes scatter stats & step lookup', () => {
  const cal660Text = fs.readFileSync(CAL_INFO_660_PATH, 'utf8');
  const cal660 = parseGratingCalInfo(cal660Text, 'unrelated_filename.txt');
  assert.equal(cal660.laserName, '660  P2-HiRes');
  assert.equal(cal660.gratingName, '1500 l/mm (vis)');
  assert.equal(cal660.grooveDensity, 1500);
  assert.equal(cal660.rmsDeviation, 0.0834);
  assert.equal(cal660.errorRows.length, 647);
  assert.ok(cal660.fitVerificationRmsDiff !== null && cal660.fitVerificationRmsDiff < 0.02);

  const cal405 = parseGratingCalInfo(fs.readFileSync(CAL_INFO_PATH, 'utf8'), '405nm_2400_CalInfo.txt');
  const wdfBuf = fs.readFileSync(GRATING_CAL_660_WDF_PATH);
  const wdf660 = parseWdf(
    wdfBuf.buffer.slice(wdfBuf.byteOffset, wdfBuf.byteOffset + wdfBuf.byteLength),
  );
  assert.equal(isPixelAxisWdf(wdf660), true);

  // Even when renamed to an unrelated filename, content metadata matches cal660 over cal405
  const matchedCalId = matchCalInfoToWdf(wdf660, '660nm_1500_GratingCalData.wdf', null, [
    { id: 'cal-405', fileName: '405nm_2400_CalInfo.txt', folderName: null, calInfo: cal405 },
    { id: 'cal-660', fileName: 'unrelated_filename.txt', folderName: null, calInfo: cal660 },
  ]);
  assert.equal(matchedCalId, 'cal-660');

  // Virsa_660_1500.lns parses cleanly and auto-matches 660nm WDF over 532nm & 785nm .lns files
  const lns532 = parseCalibrationLines(fs.readFileSync(LNS_532_PATH, 'utf8'), 'Virsa_532nm_2400.lns');
  const lns660 = parseCalibrationLines(fs.readFileSync(LNS_660_PATH, 'utf8'), 'Virsa_660_1500.lns');
  const lns785 = parseCalibrationLines(fs.readFileSync(LNS_785_PATH, 'utf8'), 'Virsa_785nm_1500.lns');
  assert.equal(lns660.lines.length, 23);

  const matchedLnsId = matchLinesFileToWdf(wdf660, '660nm_1500_GratingCalData.wdf', null, cal660, [
    { id: 'lns-532', fileName: 'Virsa_532nm_2400.lns', folderName: null, linesFile: lns532 },
    { id: 'lns-785', fileName: 'Virsa_785nm_1500.lns', folderName: null, linesFile: lns785 },
    { id: 'lns-660', fileName: 'Virsa_660_1500.lns', folderName: null, linesFile: lns660 },
  ]);
  assert.equal(matchedLnsId, 'lns-660');

  // Calibration error scatter statistics match recorded Error data
  const scatterStats = computeCalInfoErrorScatterStats(cal660);
  assert.ok(scatterStats);
  assert.equal(scatterStats.pointCount, 647);
  assert.equal(scatterStats.uniqueStepCount, cal660.uniqueSteps.length);
  assert.ok(scatterStats.uniqueBandCount >= 20);
  assert.ok(Math.abs(scatterStats.minLineCm1 - 11211.39) < 0.01);
  assert.ok(Math.abs(scatterStats.computedRmsCm1 - 0.0834) < 0.005);

  // Clicking a scatter point maps back to the matching spectrum index in 660nm GratingCalData WDF
  const targetStep = cal660.uniqueSteps[10];
  const specIdx = findSpectrumIndexForMotorStep(wdf660, cal660, targetStep);
  assert.ok(specIdx !== null);
  const resolved = resolveSpectrumGratingPosition(wdf660, specIdx!, cal660);
  assert.equal(resolved.motorStep, targetStep);
});

test('resolveCalibrationLaserWavenumber extracts laser from first number in WDF filename and enables Raman Shift for GratingCalData', () => {
  const cal660 = parseGratingCalInfo(fs.readFileSync(CAL_INFO_660_PATH, 'utf8'), '660nm_1500_CalInfo.txt');
  const wdf660Buf = fs.readFileSync(GRATING_CAL_660_WDF_PATH);
  const wdf660 = parseWdf(
    wdf660Buf.buffer.slice(wdf660Buf.byteOffset, wdf660Buf.byteOffset + wdf660Buf.byteLength),
  );
  assert.equal(wdf660.header.laserWavenumber, 0);

  // 1. First number in WDF filename (wavelength in nm -> 1e7 / nm)
  const laser660 = resolveCalibrationLaserWavenumber({
    wdf: wdf660,
    wdfFileName: '660nm_1500_GratingCalData.wdf',
    calInfo: cal660,
  });
  assert.ok(laser660);
  assert.equal(laser660.source, 'wdfFileName');
  assert.equal(laser660.wavelengthNm, 660);
  assert.ok(Math.abs(laser660.wavenumberCm1 - 1e7 / 660) < 1e-6);

  // 2. First number as decimal wavelength (514.5 nm) or direct wavenumber (15151.5 cm^-1) or after serial prefix
  const laser514 = resolveCalibrationLaserWavenumber({ wdfFileName: '514.5nm_1800_GratingCalData.wdf' });
  assert.ok(laser514 && laser514.wavelengthNm === 514.5);

  const laserDirectWn = resolveCalibrationLaserWavenumber({ wdfFileName: '15151.5_1500_GratingCalData.wdf' });
  assert.ok(laserDirectWn && Math.abs(laserDirectWn.wavenumberCm1 - 15151.5) < 1e-6);

  const laserAfterSerial = resolveCalibrationLaserWavenumber({
    wdfFileName: 'H23456_405nm_2400_GratingCalData.wdf',
  });
  assert.ok(laserAfterSerial && laserAfterSerial.wavelengthNm === 405);

  // 3. Standalone renamed CalInfo falls back to calInfo.laserName cleanly
  const standaloneLaser = resolveCalibrationLaserWavenumber({
    calInfo: cal660,
    calInfoFileName: 'totally_different_name.txt',
  });
  assert.ok(standaloneLaser);
  assert.equal(standaloneLaser.source, 'calInfoLaserName');
  assert.equal(standaloneLaser.wavelengthNm, 660);

  // 4. Raman Shift conversion on 660nm GratingCalData spectrum + .lns projection
  const pos20 = resolveSpectrumGratingPosition(wdf660, 20, cal660);
  assert.ok(pos20.isCalibratable && pos20.motorStep !== null);
  const absAxis = convertPixelsWithGratingCal(wdf660.xAxis!.values, pos20.motorStep!, cal660, 'wavenumber');
  const shiftAxis = convertPixelsWithGratingCal(
    wdf660.xAxis!.values,
    pos20.motorStep!,
    cal660,
    'ramanShift',
    laser660.wavenumberCm1,
  );
  assert.equal(shiftAxis.label, 'Raman Shift');
  assert.equal(shiftAxis.symbol, 'cm⁻¹');
  assert.ok(
    Math.abs(shiftAxis.values[500] - (laser660.wavenumberCm1 - absAxis.values[500])) < 1e-6,
  );

  // .lns lines project to matching Raman Shift positions
  const lns660 = parseCalibrationLines(fs.readFileSync(LNS_660_PATH, 'utf8'), 'Virsa_660_1500.lns');
  const shiftMin = Math.min(shiftAxis.values[0], shiftAxis.values[shiftAxis.values.length - 1]);
  const shiftMax = Math.max(shiftAxis.values[0], shiftAxis.values[shiftAxis.values.length - 1]);
  const projShift = projectCalibrationLinesForDisplay(
    lns660,
    'ramanShift',
    { min: shiftMin, max: shiftMax },
    {
      gratingCal: {
        calInfo: cal660,
        motorStep: pos20.motorStep!,
        stepSource: pos20.stepSource,
        centerWavenumberCm1: pos20.centerWavenumberCm1,
      },
      laserWavenumberCm1: laser660.wavenumberCm1,
    },
  );
  assert.ok(projShift.length >= 3, `Expected >= 3 .lns lines in Raman Shift view, got ${projShift.length}`);
  for (const p of projShift) {
    assert.ok(Math.abs(p.displayX - (laser660.wavenumberCm1 - p.wavenumberCm1)) < 1e-6);
  }
});

test('isGratingCalDataWdf identifies GratingCalData WDFs and excludes standard Raman spectra', () => {
  const wdf660Buf = fs.readFileSync(GRATING_CAL_660_WDF_PATH);
  const wdf660 = parseWdf(
    wdf660Buf.buffer.slice(wdf660Buf.byteOffset, wdf660Buf.byteOffset + wdf660Buf.byteLength),
  );
  const wdf405Buf = fs.readFileSync(GRATING_CAL_WDF_PATH);
  const wdf405 = parseWdf(
    wdf405Buf.buffer.slice(wdf405Buf.byteOffset, wdf405Buf.byteOffset + wdf405Buf.byteLength),
  );

  assert.equal(isGratingCalDataWdf(wdf660, '660nm_1500_GratingCalData.wdf'), true);
  assert.equal(isGratingCalDataWdf(wdf405, 'renamed_sweep.wdf'), true);
  assert.equal(deriveBuiltCalInfoFileName('660nm_1500_GratingCalData.wdf_27ab3b39.txt'), '660nm_1500_CalInfo.txt');
  assert.equal(deriveBuiltCalInfoFileName('405nm_2400_GratingCalData.wdf'), '405nm_2400_CalInfo.txt');

  // Standard Raman spectrum WDF should not be classified as GratingCalData
  const stdSamplePath = path.resolve('public/samples/532nm_1800_520scan.wdf');
  if (fs.existsSync(stdSamplePath)) {
    const stdBuf = fs.readFileSync(stdSamplePath);
    const stdWdf = parseWdf(
      stdBuf.buffer.slice(stdBuf.byteOffset, stdBuf.byteOffset + stdBuf.byteLength),
    );
    assert.equal(isGratingCalDataWdf(stdWdf, '532nm_1800_520scan.wdf'), false);
  }
});

test('buildCalInfoFromWdf embedded mode reproduces real 660nm and 405nm CalInfo.txt files accurately', () => {
  const real660 = parseGratingCalInfo(fs.readFileSync(CAL_INFO_660_PATH, 'utf8'), '660nm_1500_CalInfo.txt');
  const wdf660Buf = fs.readFileSync(GRATING_CAL_660_WDF_PATH);
  const wdf660 = parseWdf(
    wdf660Buf.buffer.slice(wdf660Buf.byteOffset, wdf660Buf.byteOffset + wdf660Buf.byteLength),
  );
  assert.equal(hasEmbeddedWdfGratingCal(wdf660), true);

  const built660 = buildCalInfoFromWdf(wdf660, {
    wdfFileName: '660nm_1500_GratingCalData.wdf',
    mode: 'embedded',
  });
  assert.ok(built660);
  assert.equal(built660.method, 'wdfEmbedded');
  assert.equal(built660.fileName, '660nm_1500_CalInfo.txt');
  assert.equal(built660.calInfo.errorRows.length, real660.errorRows.length);
  assert.equal(built660.calInfo.inferredCentrePixel, 517);
  assert.equal(built660.calInfo.inferredPixelWidthMm, 0.026);
  assert.ok(
    built660.calInfo.rmsDeviation !== null &&
      real660.rmsDeviation !== null &&
      Math.abs(built660.calInfo.rmsDeviation - real660.rmsDeviation) < 0.002,
    `Expected 660nm RMS ~${real660.rmsDeviation}, got ${built660.calInfo.rmsDeviation}`,
  );
  for (let i = 0; i < real660.errorRows.length; i++) {
    assert.ok(
      Math.abs(built660.calInfo.errorRows[i].errorCm1 - real660.errorRows[i].errorCm1) < 0.015,
      `Row ${i} error mismatch: built=${built660.calInfo.errorRows[i].errorCm1} vs real=${real660.errorRows[i].errorCm1}`,
    );
  }

  const real405 = parseGratingCalInfo(fs.readFileSync(CAL_INFO_PATH, 'utf8'), '405nm_2400_CalInfo.txt');
  const wdf405Buf = fs.readFileSync(GRATING_CAL_WDF_PATH);
  const wdf405 = parseWdf(
    wdf405Buf.buffer.slice(wdf405Buf.byteOffset, wdf405Buf.byteOffset + wdf405Buf.byteLength),
  );
  const built405 = buildCalInfoFromWdf(wdf405, {
    wdfFileName: '405nm_2400_GratingCalData.wdf',
    mode: 'embedded',
  });
  assert.ok(built405);
  assert.equal(built405.calInfo.errorRows.length, real405.errorRows.length);
  assert.ok(
    built405.calInfo.rmsDeviation !== null &&
      real405.rmsDeviation !== null &&
      Math.abs(built405.calInfo.rmsDeviation - real405.rmsDeviation) < 0.002,
    `Expected 405nm RMS ~${real405.rmsDeviation}, got ${built405.calInfo.rmsDeviation}`,
  );
});

test('buildCalInfoFromWdf scans mode builds accurate CalInfo from raw scans + .lns even when WARA/XCAL are absent', () => {
  const real660 = parseGratingCalInfo(fs.readFileSync(CAL_INFO_660_PATH, 'utf8'), '660nm_1500_CalInfo.txt');
  const lns660 = parseCalibrationLines(fs.readFileSync(LNS_660_PATH, 'utf8'), 'Virsa_660_1500.lns');
  const wdf660Buf = fs.readFileSync(GRATING_CAL_660_WDF_PATH);
  const wdf660 = parseWdf(
    wdf660Buf.buffer.slice(wdf660Buf.byteOffset, wdf660Buf.byteOffset + wdf660Buf.byteLength),
  );

  // Strip WARA & XCAL completely to verify pure scan peak detection + LM optimization
  const strippedWdf = {
    ...wdf660,
    propertySets: Object.fromEntries(
      Object.entries(wdf660.propertySets).filter(([k]) => k !== 'WARA' && k !== 'XCAL'),
    ),
  };
  assert.equal(hasEmbeddedWdfGratingCal(strippedWdf), false);

  const builtFromUnstripped = buildCalInfoFromWdf(wdf660, {
    wdfFileName: '660nm_1500_GratingCalData.wdf',
    linesFile: lns660,
    mode: 'scans',
  });
  assert.ok(builtFromUnstripped);
  assert.equal(builtFromUnstripped.method, 'scansAndLines');
  assert.ok(
    builtFromUnstripped.matchedPeaks >= 600,
    `Expected >= 600 matched peaks on unstripped WDF, got ${builtFromUnstripped.matchedPeaks}`,
  );
  assert.ok(
    builtFromUnstripped.calInfo.rmsDeviation !== null && builtFromUnstripped.calInfo.rmsDeviation < 0.2,
    `Expected unstripped scans+.lns RMS < 0.2 cm^-1, got ${builtFromUnstripped.calInfo.rmsDeviation}`,
  );
  assert.ok(
    Math.abs(builtFromUnstripped.calInfo.focalLengthMm - real660.focalLengthMm) < 5,
    `Expected focal length near ${real660.focalLengthMm}, got ${builtFromUnstripped.calInfo.focalLengthMm}`,
  );

  const built = buildCalInfoFromWdf(strippedWdf, {
    wdfFileName: '660nm_1500_GratingCalData.wdf',
    linesFile: lns660,
    mode: 'auto',
  });
  assert.ok(built);
  assert.equal(built.method, 'scansAndLines');
  assert.equal(built.fileName, '660nm_1500_CalInfo.txt');
  assert.ok(built.matchedPeaks >= 600, `Expected >= 600 matched peaks, got ${built.matchedPeaks}`);
  assert.ok(
    built.calInfo.rmsDeviation !== null && built.calInfo.rmsDeviation < 0.25,
    `Expected scans+.lns RMS < 0.25 cm^-1, got ${built.calInfo.rmsDeviation}`,
  );

  // Compare converted Abs. cm^-1 axis on a mid-sweep scan against real CalInfo.txt
  const posBuilt = resolveSpectrumGratingPosition(strippedWdf, 25, built.calInfo);
  const posReal = resolveSpectrumGratingPosition(wdf660, 25, real660);
  assert.ok(posBuilt.isCalibratable && posBuilt.motorStep !== null);
  assert.ok(posReal.isCalibratable && posReal.motorStep !== null);
  const axisBuilt = convertPixelsWithGratingCal(strippedWdf.xAxis!.values, posBuilt.motorStep!, built.calInfo, 'wavenumber');
  const axisReal = convertPixelsWithGratingCal(wdf660.xAxis!.values, posReal.motorStep!, real660, 'wavenumber');
  const midDiff = Math.abs(axisBuilt.values[517] - axisReal.values[517]);
  assert.ok(midDiff < 0.6, `Expected mid-pixel Abs. cm^-1 within 0.6 cm^-1 of real CalInfo, got ${midDiff.toFixed(4)}`);

  // Round-trip formatGratingCalInfoText -> isGratingCalInfoText -> parseGratingCalInfo
  const exportedText = formatGratingCalInfoText(built.calInfo);
  assert.equal(isGratingCalInfoText(exportedText, built.fileName), true);
  const reparsed = parseGratingCalInfo(exportedText, built.fileName);
  assert.equal(reparsed.errorRows.length, built.calInfo.errorRows.length);
  assert.equal(reparsed.grooveDensity, built.calInfo.grooveDensity);
  assert.ok(
    reparsed.rmsDeviation !== null &&
      Math.abs(reparsed.rmsDeviation - built.calInfo.rmsDeviation!) < 0.002,
  );
  assert.ok(
    Math.abs(reparsed.focalLengthMm - built.calInfo.focalLengthMm) < 0.02,
  );
});

test('registry parameter source extracts full optical parameters, picks latest matching .reg/.rrg, and builds GratingCalInfo', () => {
  const parseRegSummary = (filePath: string) => {
    const raw = fs.readFileSync(filePath);
    const parsed = parseRegistry(new Uint8Array(raw));
    return summarizeRegistry(parsed);
  };

  const virsaSummary = parseRegSummary(REG_VIRSA_2025_PATH);
  const inviaSummary = parseRegSummary(REG_INVIA_PATH);
  const invia2026Summary = parseRegSummary(REG_INVIA_2026_PATH);

  // Verify extractGratings populates focalLength1, 6-element lensDistortion, and resolved laserName
  const virsa1500 = virsaSummary.gratings.find((g) => /1500/.test(g.gratingName ?? ''));
  assert.ok(virsa1500, 'Expected 1500 l/mm grating in AJ4F17_20250813_sys.rrg');
  const calibratedTrack = virsa1500.calibrations.find((c) => c.calibrationStatus === 1);
  assert.ok(calibratedTrack, 'Expected calibrated track in Virsa 1500 grating');
  assert.ok(calibratedTrack.focalLength0 !== null && calibratedTrack.focalLength0 > 180);
  assert.ok(calibratedTrack.focalLength1 !== null);
  assert.ok(calibratedTrack.lensDistortion !== null && calibratedTrack.lensDistortion.length === 6);
  assert.ok(calibratedTrack.laserName && /nm|785|532|660|405|hires|hisens/i.test(calibratedTrack.laserName));

  const wdf660Buf = fs.readFileSync(GRATING_CAL_660_WDF_PATH);
  const wdf660 = parseWdf(
    wdf660Buf.buffer.slice(wdf660Buf.byteOffset, wdf660Buf.byteOffset + wdf660Buf.byteLength),
  );

  // Latest matching registry selection: prefers Virsa 1500 l/mm over newer inVia 1800 l/mm, and picks newer date when same groove
  const selected = selectLatestCalibrationRegistry(
    [
      { id: 'reg-invia-old', fileName: 'ANJ351_AGENZIA_inVia.reg', folderName: null, summary: inviaSummary },
      { id: 'reg-virsa-older', fileName: 'AJ4F17_20240101_sys.rrg', folderName: null, summary: virsaSummary },
      { id: 'reg-virsa-latest', fileName: 'AJ4F17_20250813_sys.rrg', folderName: null, summary: virsaSummary },
      { id: 'reg-invia-2026', fileName: 'F8UE48_20260407_sys.reg', folderName: null, summary: invia2026Summary },
    ],
    wdf660,
    '660nm_1500_GratingCalData.wdf',
  );
  assert.ok(selected);
  assert.equal(selected.id, 'reg-virsa-latest');

  // Build GratingCalInfo from registry and verify radian->degree conversion & error evaluation
  const builtReg = buildCalInfoFromRegistry(selected, wdf660, {
    wdfFileName: '660nm_1500_GratingCalData.wdf',
  });
  assert.ok(builtReg);
  assert.equal(builtReg.method, 'registry');
  assert.equal(builtReg.calInfo.grooveDensity, 1500);
  // Registry stores Grating Include Angle in radians (~0.664 rad -> ~38.06 deg)
  assert.ok(
    builtReg.calInfo.includedAngleDeg > 25 && builtReg.calInfo.includedAngleDeg < 45,
    `Expected includedAngleDeg in degrees (~38°), got ${builtReg.calInfo.includedAngleDeg}`,
  );
  assert.ok(
    Math.abs(builtReg.calInfo.zeroOffsetDeg) < 2,
    `Expected zeroOffsetDeg in degrees near 0°, got ${builtReg.calInfo.zeroOffsetDeg}`,
  );
  assert.ok(builtReg.calInfo.focalLengthMm > 180 && builtReg.calInfo.focalLengthMm < 230);
  assert.equal(builtReg.calInfo.lensCorrection.length, 6);
  assert.ok(builtReg.calInfo.errorRows.length > 500);
  assert.ok(builtReg.calInfo.rmsDeviation !== null && Number.isFinite(builtReg.calInfo.rmsDeviation));
  assert.ok(builtReg.calInfo.sourceDetail?.includes('AJ4F17_20250813_sys.rrg'));
});

test('weighted scans+.lns model compensates for band count and dispersion scaling and differs from unweighted model', () => {
  const lns660 = parseCalibrationLines(fs.readFileSync(LNS_660_PATH, 'utf8'), 'Virsa_660_1500.lns');
  const wdf660Buf = fs.readFileSync(GRATING_CAL_660_WDF_PATH);
  const wdf660 = parseWdf(
    wdf660Buf.buffer.slice(wdf660Buf.byteOffset, wdf660Buf.byteOffset + wdf660Buf.byteLength),
  );

  const unweighted = buildCalInfoFromWdfScansAndLines(wdf660, lns660, {
    wdfFileName: '660nm_1500_GratingCalData.wdf',
    weighting: 'unweighted',
  });
  const weighted = buildCalInfoFromWdfScansAndLines(wdf660, lns660, {
    wdfFileName: '660nm_1500_GratingCalData.wdf',
    weighting: 'weighted',
  });

  assert.equal(unweighted.method, 'scansAndLines');
  assert.equal(weighted.method, 'scansWeighted');
  assert.ok(unweighted.matchedPeaks >= 600);
  assert.ok(weighted.matchedPeaks >= 600);

  assert.ok(
    unweighted.calInfo.rmsDeviation !== null && unweighted.calInfo.rmsDeviation < 0.2,
    `Expected unweighted RMS < 0.2 cm^-1, got ${unweighted.calInfo.rmsDeviation}`,
  );
  assert.ok(
    weighted.calInfo.rmsDeviation !== null && weighted.calInfo.rmsDeviation < 0.25,
    `Expected weighted model raw RMS < 0.25 cm^-1, got ${weighted.calInfo.rmsDeviation}`,
  );
  assert.ok(
    weighted.calInfo.weightedRmsDeviation !== null &&
      weighted.calInfo.weightedRmsDeviation !== undefined &&
      weighted.calInfo.weightedRmsDeviation < 0.2,
    `Expected weighted RMS < 0.2 cm^-1, got ${weighted.calInfo.weightedRmsDeviation}`,
  );
  assert.ok(
    weighted.calInfo.equalBandRmsDeviation !== null &&
      weighted.calInfo.equalBandRmsDeviation !== undefined,
  );
  assert.equal(unweighted.calInfo.weightedRmsDeviation, null);

  // Weighted fit should produce measurably distinct optical parameters from the unweighted fit
  const paramDiff =
    Math.abs(weighted.calInfo.focalLengthMm - unweighted.calInfo.focalLengthMm) +
    Math.abs(weighted.calInfo.includedAngleDeg - unweighted.calInfo.includedAngleDeg) +
    Math.abs(weighted.calInfo.lensCorrection[0] - unweighted.calInfo.lensCorrection[0]);
  assert.ok(
    paramDiff > 1e-5,
    `Expected weighted and unweighted models to yield distinct parameters, diff=${paramDiff}`,
  );

  // Unified buildCalInfoFromWdf mode: 'scansWeighted' delegates cleanly
  const viaUnified = buildCalInfoFromWdf(wdf660, {
    wdfFileName: '660nm_1500_GratingCalData.wdf',
    linesFile: lns660,
    mode: 'scansWeighted',
  });
  assert.ok(viaUnified);
  assert.equal(viaUnified.method, 'scansWeighted');
  assert.equal(viaUnified.calInfo.rmsDeviation, weighted.calInfo.rmsDeviation);
});

test('computePerBandCalibrationSummary calculates Found, Expected, Missing counts and per-band RMS accurately', () => {
  const cal660 = parseGratingCalInfo(fs.readFileSync(CAL_INFO_660_PATH, 'utf8'), '660nm_1500_CalInfo.txt');
  const lns660 = parseCalibrationLines(fs.readFileSync(LNS_660_PATH, 'utf8'), 'Virsa_660_1500.lns');

  const summary = computePerBandCalibrationSummary(cal660, {
    linesFile: lns660,
    pixelMin: 0,
    pixelMax: 1039,
    laserWavenumberCm1: 1e7 / 660,
  });

  assert.ok(summary.length >= 23, `Expected at least 23 calibration bands, got ${summary.length}`);
  const totalFound = summary.reduce((acc, row) => acc + row.foundCount, 0);
  assert.equal(totalFound, cal660.errorRows.length, 'Total found across bands must match CalInfo errorRows');

  for (const row of summary) {
    assert.ok(row.expectedCount >= row.foundCount, `expectedCount (${row.expectedCount}) >= foundCount (${row.foundCount})`);
    assert.equal(row.expectedCount - row.foundCount, row.missingCount);
    assert.ok(row.ramanShiftCm1 !== null && Number.isFinite(row.ramanShiftCm1));
    if (row.foundCount > 0) {
      assert.ok(row.rmsErrorCm1 !== null && Number.isFinite(row.rmsErrorCm1));
      assert.ok(row.worstErrorStep !== null);
    }
    if (row.missingCount > 0) {
      assert.ok(row.firstMissingStep !== null);
    }
  }

  // Inject a synthetic .lns band right in the middle of the sweep that is never found in errorRows
  const syntheticLns = {
    ...lns660,
    lines: [...lns660.lines, { wavenumberCm1: 13200.0, expectedIntensity: 5000 }].sort(
      (a, b) => a.wavenumberCm1 - b.wavenumberCm1,
    ),
  };
  const summaryWithMissing = computePerBandCalibrationSummary(cal660, {
    linesFile: syntheticLns,
    pixelMin: 0,
    pixelMax: 1039,
  });
  const missingBand = summaryWithMissing.find((r) => Math.abs(r.lineCm1 - 13200) < 0.01);
  assert.ok(missingBand, 'Synthetic completely missing .lns band should appear in summary');
  assert.equal(missingBand.foundCount, 0);
  assert.ok(missingBand.expectedCount > 0);
  assert.equal(missingBand.missingCount, missingBand.expectedCount);
  assert.equal(missingBand.detectionRatePct, 0);
  assert.ok(missingBand.firstMissingStep !== null);
  assert.equal(missingBand.rmsErrorCm1, null);
});

test('evaluateCalInfoWithOverrides preserves exact base RMS with empty overrides and updates residuals live', () => {
  const cal660 = parseGratingCalInfo(fs.readFileSync(CAL_INFO_660_PATH, 'utf8'), '660nm_1500_CalInfo.txt');

  const unchanged = evaluateCalInfoWithOverrides(cal660, {});
  assert.equal(unchanged.isModified, false);
  assert.equal(unchanged.deltaRmsCm1, 0);
  assert.equal(unchanged.calInfo, cal660);

  // Perturbing focal length by +2 mm should increase RMS noticeably and recompute every error row
  const perturbed = evaluateCalInfoWithOverrides(cal660, {
    focalLengthMm: cal660.focalLengthMm + 2.0,
  });
  assert.equal(perturbed.isModified, true);
  assert.equal(perturbed.calInfo.focalLengthMm, cal660.focalLengthMm + 2.0);
  assert.equal(perturbed.calInfo.errorRows.length, cal660.errorRows.length);
  assert.ok(perturbed.rmsDeviation !== null && perturbed.baseRmsDeviation !== null);
  assert.ok(
    perturbed.rmsDeviation > perturbed.baseRmsDeviation + 0.5,
    `Expected +2mm focal length shift to raise RMS > base+0.5, got ${perturbed.rmsDeviation} vs ${perturbed.baseRmsDeviation}`,
  );
  assert.ok(perturbed.deltaRmsCm1 !== null && perturbed.deltaRmsCm1 > 0.5);

  // Perturbing zeroOffsetDeg by +0.02 deg should shift all residuals systematically
  const shiftedZero = evaluateCalInfoWithOverrides(cal660, {
    zeroOffsetDeg: cal660.zeroOffsetDeg + 0.02,
  });
  assert.equal(shiftedZero.isModified, true);
  assert.ok(shiftedZero.rmsDeviation !== null && shiftedZero.rmsDeviation > shiftedZero.baseRmsDeviation! + 1);
});

test('matchScanPeaksToLinesAffine matches peaks under uniform offset (+10 cm^-1), squashed, stretched, and combined distortions', () => {
  const cal = parseGratingCalInfo(fs.readFileSync(CAL_INFO_PATH, 'utf8'), '405nm_2400_CalInfo.txt');
  const uniqueLines = Array.from(new Set(cal.errorRows.map((r) => r.lineCm1))).sort((a, b) => a - b);
  const lns = parseCalibrationLines(
    uniqueLines.map((wn) => `${wn.toFixed(2)}\t10000`).join('\n'),
    'test_405_xenon.lns',
  );

  // Build synthetic sweep scans from the true 405nm model with controlled distortions
  const sweepCenters = [20600, 21000, 21400, 21800, 22200, 22600, 23000, 23400, 23800, 24200];
  const wnMid = 0.5 * (sweepCenters[0] + sweepCenters[sweepCenters.length - 1]);
  const ccdMid = 520;

  const generateDistortedScans = (opts: {
    wnOffset?: number;
    wnScale?: number;
    pixelScale?: number;
    pixelOffset?: number;
  }) => {
    const scans = [];
    const expectedMatches = new Map<string, number>();
    for (const cwn of sweepCenters) {
      const step = Math.round(solveMotorStepForCenterWavenumber(cwn, cal));
      const peaks: Array<{ pixel: number; intensity: number }> = [];
      for (const entry of lns.lines) {
        const warpedWn = wnMid + (opts.wnScale ?? 1) * (entry.wavenumberCm1 - wnMid) + (opts.wnOffset ?? 0);
        const basePx = solvePixelForAbsWavenumber(warpedWn, step, cal);
        if (!Number.isFinite(basePx)) continue;
        const obsPx = ccdMid + (opts.pixelScale ?? 1) * (basePx - ccdMid) + (opts.pixelOffset ?? 0);
        if (obsPx >= 20 && obsPx <= 1020) {
          peaks.push({ pixel: obsPx, intensity: 12000 });
          expectedMatches.set(`${step}:${entry.wavenumberCm1.toFixed(2)}`, obsPx);
        }
      }
      // Inject a couple of spurious noise peaks to verify one-to-one robustness
      peaks.push({ pixel: 95, intensity: 2500 }, { pixel: 945, intensity: 2500 });
      scans.push({ centerWn: cwn, step, peaks });
    }
    return { scans, expectedMatches };
  };

  const verifyMatches = (
    label: string,
    result: ReturnType<typeof matchScanPeaksToLinesAffine>,
    expected: Map<string, number>,
  ) => {
    assert.ok(
      result.pairs.length >= Math.floor(expected.size * 0.9),
      `${label}: expected at least 90% of ${expected.size} peaks matched, got ${result.pairs.length}`,
    );
    let exactCount = 0;
    for (const pair of result.pairs) {
      const expPx = expected.get(`${pair.step}:${pair.lineCm1.toFixed(2)}`);
      if (expPx !== undefined && Math.abs(pair.pixel - expPx) < 0.05) {
        exactCount += 1;
      }
    }
    assert.ok(
      exactCount >= Math.floor(expected.size * 0.9),
      `${label}: expected >=90% exact peak-to-line matches (${expected.size}), got ${exactCount}`,
    );
  };

  // Case 1: Uniform +10 cm^-1 offset (all lines +10 cm^-1 out from centre)
  const offset10 = generateDistortedScans({ wnOffset: 10 });
  const resOffset10 = matchScanPeaksToLinesAffine(offset10.scans, lns, cal, {
    xMinPix: 0,
    xMaxPix: 1039,
    tolPx: 6,
  });
  verifyMatches('Uniform +10 cm^-1 offset', resOffset10, offset10.expectedMatches);
  assert.ok(Math.abs(resOffset10.diagnostics.wnOffset - 10) < 1.0);

  // Case 2: Large -35 cm^-1 uniform offset (way beyond old naive ±12 px tolerance)
  const offsetNeg35 = generateDistortedScans({ wnOffset: -35 });
  const resOffsetNeg35 = matchScanPeaksToLinesAffine(offsetNeg35.scans, lns, cal, {
    xMinPix: 0,
    xMaxPix: 1039,
    tolPx: 6,
  });
  verifyMatches('Uniform -35 cm^-1 offset', resOffsetNeg35, offsetNeg35.expectedMatches);
  assert.ok(Math.abs(resOffsetNeg35.diagnostics.wnOffset - -35) < 1.5);

  // Case 3: Squashed across range (low end +ve, high end -ve -> wnScale < 1)
  const squashedRange = generateDistortedScans({ wnScale: 0.988 });
  const resSquashedRange = matchScanPeaksToLinesAffine(squashedRange.scans, lns, cal, {
    xMinPix: 0,
    xMaxPix: 1039,
    tolPx: 6,
  });
  verifyMatches('Squashed across range', resSquashedRange, squashedRange.expectedMatches);
  assert.ok(resSquashedRange.diagnostics.wnScale < 0.995);

  // Case 4: Stretched across range (low end -ve, high end +ve -> wnScale > 1)
  const stretchedRange = generateDistortedScans({ wnScale: 1.012 });
  const resStretchedRange = matchScanPeaksToLinesAffine(stretchedRange.scans, lns, cal, {
    xMinPix: 0,
    xMaxPix: 1039,
    tolPx: 6,
  });
  verifyMatches('Stretched across range', resStretchedRange, stretchedRange.expectedMatches);
  assert.ok(resStretchedRange.diagnostics.wnScale > 1.005);

  // Case 5: Squashed across CCD (left end +ve, right end -ve -> pixelScale = 0.88)
  const squashedCcd = generateDistortedScans({ pixelScale: 0.88 });
  const resSquashedCcd = matchScanPeaksToLinesAffine(squashedCcd.scans, lns, cal, {
    xMinPix: 0,
    xMaxPix: 1039,
    tolPx: 6,
  });
  verifyMatches('Squashed CCD (0.88x)', resSquashedCcd, squashedCcd.expectedMatches);
  assert.ok(Math.abs(resSquashedCcd.diagnostics.pixelScale - 0.88) < 0.02);

  // Case 6: Stretched across CCD (left end -ve, right end +ve -> pixelScale = 1.12) + offset (+28 px)
  const stretchedCombined = generateDistortedScans({ pixelScale: 1.12, pixelOffset: 28 });
  const resStretchedCombined = matchScanPeaksToLinesAffine(stretchedCombined.scans, lns, cal, {
    xMinPix: 0,
    xMaxPix: 1039,
    tolPx: 6,
  });
  verifyMatches('Stretched CCD (1.12x) + 28px offset', resStretchedCombined, stretchedCombined.expectedMatches);
  assert.ok(Math.abs(resStretchedCombined.diagnostics.pixelScale - 1.12) < 0.02);
  assert.ok(Math.abs(resStretchedCombined.diagnostics.pixelOffset - 28) < 2.0);
});

test('listCalibrationRegistries and buildCalInfoFromRegistryForCalInfo allow evaluating alternate .reg versions on CalInfo.txt', () => {
  const cal660 = parseGratingCalInfo(fs.readFileSync(CAL_INFO_660_PATH, 'utf8'), '660nm_1500_CalInfo.txt');
  const reg1Bytes = fs.readFileSync(REG_VIRSA_2025_PATH);
  const reg2Bytes = fs.readFileSync(REG_INVIA_2026_PATH);

  const reg1 = {
    id: 'reg-virsa-2025',
    fileName: 'AJ4F17_20250813_sys.rrg',
    folderName: 'Reg Backup',
    summary: summarizeRegistry(parseRegistry(new Uint8Array(reg1Bytes), { sourceName: 'AJ4F17_20250813_sys.rrg' })),
  };
  const reg2 = {
    id: 'reg-invia-2026',
    fileName: 'F8UE48_20260407_sys.rrg',
    folderName: 'Reg Backup',
    summary: summarizeRegistry(parseRegistry(new Uint8Array(reg2Bytes), { sourceName: 'F8UE48_20260407_sys.rrg' })),
  };

  const listed = listCalibrationRegistries([reg1, reg2], { calInfo: cal660 });
  assert.equal(listed.registries.length, 2);
  assert.equal(listed.registries[0].id, 'reg-invia-2026'); // sorted newest-first

  const evalReg1 = buildCalInfoFromRegistryForCalInfo(reg1, cal660, '660nm_1500_CalInfo.txt');
  assert.ok(evalReg1 !== null);
  assert.equal(evalReg1.method, 'registry');
  assert.equal(evalReg1.calInfo.errorRows.length, cal660.errorRows.length);
  assert.ok(evalReg1.calInfo.sourceDetail?.includes('AJ4F17_20250813_sys.rrg'));
  assert.ok(evalReg1.calInfo.rmsDeviation !== null && Number.isFinite(evalReg1.calInfo.rmsDeviation));
});

test('isGratingCalDataWdf and deriveBuiltCalInfoFileName recognize CalData, Calibration Data, and CalibrationData variants', () => {
  const stdBytes = fs.readFileSync(
    path.resolve('public/assets/aistudio/532nm_1800_520scan_62354700.txt'),
  );
  const stdWdf = parseWdf(
    stdBytes.buffer.slice(stdBytes.byteOffset, stdBytes.byteOffset + stdBytes.byteLength),
  );

  for (const name of [
    'GratingCalData.wdf',
    '660nm_1500_GratingCalData.wdf',
    'CalData.wdf',
    '660nm_1500_CalData.wdf',
    'Calibration Data.wdf',
    '660nm_1500_Calibration Data.wdf',
    'CalibrationData.wdf',
    '660nm_1500_CalibrationData.wdf',
  ]) {
    assert.equal(isGratingCalDataWdf(stdWdf, name), true, `Expected "${name}" to match`);
  }

  assert.equal(isGratingCalDataWdf(stdWdf, '532nm_1800_520scan.wdf'), false);
  assert.equal(isGratingCalDataWdf(stdWdf, '660nm_1500_Extended_Steel.wdf'), false);

  assert.equal(deriveBuiltCalInfoFileName('660nm_1500_CalData.wdf'), '660nm_1500_CalInfo.txt');
  assert.equal(deriveBuiltCalInfoFileName('660nm_1500_Calibration Data.wdf'), '660nm_1500_CalInfo.txt');
  assert.equal(deriveBuiltCalInfoFileName('660nm_1500_CalibrationData.wdf'), '660nm_1500_CalInfo.txt');
  assert.equal(deriveBuiltCalInfoFileName('CalData.wdf'), 'Grating_CalInfo.txt');
});

test('analyzeWdfPeakLineMatch and buildCalInfoFromWdfScansAndLines report and respect Search range, Offset, and Scale factor', () => {
  const wdfBytes = fs.readFileSync(GRATING_CAL_660_WDF_PATH);
  const wdf = parseWdf(
    wdfBytes.buffer.slice(wdfBytes.byteOffset, wdfBytes.byteOffset + wdfBytes.byteLength),
  );
  const lns = parseCalibrationLines(fs.readFileSync(LNS_660_PATH, 'utf8'), 'Virsa_660_1500.lns');
  const cal = parseGratingCalInfo(fs.readFileSync(CAL_INFO_660_PATH, 'utf8'), '660nm_1500_CalInfo.txt');

  const autoAnalysis = analyzeWdfPeakLineMatch(wdf, lns, cal);
  assert.ok(autoAnalysis !== null);
  assert.equal(autoAnalysis.summary.searchRangePx, 8);
  assert.equal(autoAnalysis.summary.isManualOverride, false);
  assert.ok(autoAnalysis.summary.matchedPeaks > 300);
  assert.ok(Math.abs(autoAnalysis.summary.offsetCm1) < 2.0);
  assert.ok(Math.abs(autoAnalysis.summary.scaleFactor - 1) < 0.01);

  const manualAnalysis = analyzeWdfPeakLineMatch(wdf, lns, cal, {
    searchRangePx: 12,
    offsetCm1: 0.5,
    scaleFactor: 1.0001,
  });
  assert.ok(manualAnalysis !== null);
  assert.equal(manualAnalysis.summary.searchRangePx, 12);
  assert.equal(manualAnalysis.summary.offsetCm1, 0.5);
  assert.equal(manualAnalysis.summary.scaleFactor, 1.0001);
  assert.equal(manualAnalysis.summary.isManualOverride, true);
  assert.ok(manualAnalysis.summary.matchedPeaks > 200);

  const built = buildCalInfoFromWdfScansAndLines(wdf, lns, {
    wdfFileName: '660nm_1500_Calibration Data.wdf',
    peakMatch: { searchRangePx: 10 },
  });
  assert.ok(built.peakLineMatch);
  assert.equal(built.peakLineMatch.searchRangePx, 10);
  assert.equal(built.calInfo.peakLineMatch?.searchRangePx, 10);
  assert.ok(Number.isFinite(built.peakLineMatch.offsetCm1));
  assert.ok(Number.isFinite(built.peakLineMatch.scaleFactor));
});

test('600nm_1500_CalData + newer .lns achieves WiRE-grade ~0.077 RMS, optimizes Offset on both Unweighted & Weighted, and marks all 5 Scan-56 peaks Found', () => {
  const wdfBytes = fs.readFileSync(GRATING_CAL_600_WDF_PATH);
  const wdf = parseWdf(
    wdfBytes.buffer.slice(wdfBytes.byteOffset, wdfBytes.byteOffset + wdfBytes.byteLength),
  );
  const lns = parseCalibrationLines(
    fs.readFileSync(LNS_660_NEWER_PATH, 'utf8'),
    'Virsa_660_1500 - newer.lns',
  );
  const refCal = parseGratingCalInfo(
    fs.readFileSync(CAL_INFO_WIRE_REF_PATH, 'utf8'),
    'Calibration Info.txt',
  );

  const unweighted = buildCalInfoFromWdfScansAndLines(wdf, lns, {
    wdfFileName: '600nm_1500_CalData.wdf',
    weighting: 'unweighted',
  });
  const weighted = buildCalInfoFromWdfScansAndLines(wdf, lns, {
    wdfFileName: '600nm_1500_CalData.wdf',
    weighting: 'weighted',
  });

  // WiRE-grade RMS (~0.077 cm^-1) and full matched peak count
  assert.ok(
    unweighted.calInfo.rmsDeviation !== null && unweighted.calInfo.rmsDeviation < 0.085,
    `Expected unweighted RMS < 0.085 cm^-1, got ${unweighted.calInfo.rmsDeviation}`,
  );
  assert.ok(
    weighted.calInfo.rmsDeviation !== null && weighted.calInfo.rmsDeviation < 0.095,
    `Expected weighted RMS < 0.095 cm^-1, got ${weighted.calInfo.rmsDeviation}`,
  );
  assert.ok(unweighted.matchedPeaks >= 480, `Expected >= 480 matched peaks, got ${unweighted.matchedPeaks}`);
  assert.ok(weighted.matchedPeaks >= 480, `Expected >= 480 matched peaks, got ${weighted.matchedPeaks}`);

  // Both Unweighted and Weighted must optimize zeroOffsetDeg away from 0
  assert.ok(
    Math.abs(unweighted.calInfo.zeroOffsetDeg) > 1e-4,
    `Expected non-zero unweighted zeroOffsetDeg, got ${unweighted.calInfo.zeroOffsetDeg}`,
  );
  assert.ok(
    Math.abs(weighted.calInfo.zeroOffsetDeg) > 1e-4,
    `Expected non-zero weighted zeroOffsetDeg, got ${weighted.calInfo.zeroOffsetDeg}`,
  );

  // Physical focal length & included angle match WiRE reference closely
  assert.ok(Math.abs(unweighted.calInfo.focalLengthMm - refCal.focalLengthMm) < 2.0);
  assert.ok(Math.abs(unweighted.calInfo.includedAngleDeg - refCal.includedAngleDeg) < 0.05);

  // Scan index 55 (UI Spectrum Index 56, Centre 13,450 cm^-1, hardware step -47518): all 5 peaks Found, 0 Missing
  for (const cal of [unweighted.calInfo, weighted.calInfo, refCal]) {
    const pos = resolveSpectrumGratingPosition(wdf, 55, cal);
    assert.equal(pos.isCalibratable, true);
    assert.equal(pos.motorStep, -47518);
    const projected = projectCalibrationLinesForDisplay(
      lns,
      'wavenumber',
      { min: 13080, max: 14240 },
      {
        gratingCal: {
          calInfo: cal,
          motorStep: pos.motorStep!,
          stepSource: pos.stepSource,
          centerWavenumberCm1: pos.centerWavenumberCm1,
        },
        laserWavenumberCm1: 16666.67,
      },
    );
    assert.equal(projected.length, 5);
    assert.equal(
      projected.filter((p) => p.detectionStatus === 'found').length,
      5,
      'Expected all 5 peaks on Scan 56 to be Found',
    );
    assert.equal(
      projected.filter((p) => p.detectionStatus === 'missing').length,
      0,
      'Expected 0 Missing peaks on Scan 56',
    );
  }
});

test('18-decimal calibration parameters format, export, round-trip, and evaluate without precision loss', () => {
  const refCal = parseGratingCalInfo(
    fs.readFileSync(CAL_INFO_WIRE_REF_PATH, 'utf8'),
    'Calibration Info.txt',
  );

  assert.equal(
    formatCalibrationParamDecimal(refCal.lensCorrection[4], { maxDecimals: 18 }),
    '0.0000000000010359',
  );
  assert.equal(
    formatCalibrationParamDecimal(refCal.lensCorrection[5], { maxDecimals: 18 }),
    '-0.000000000000006656',
  );
  assert.equal(
    formatCalibrationParamDecimal(1e-18, { maxDecimals: 18 }),
    '0.000000000000000001',
  );

  const exported = formatGratingCalInfoText(refCal);
  assert.ok(exported.includes('0.0000000000010359'));
  assert.ok(exported.includes('-0.000000000000006656'));

  const reparsed = parseGratingCalInfo(exported, 'roundtrip_CalInfo.txt');
  assert.equal(reparsed.lensCorrection[4], refCal.lensCorrection[4]);
  assert.equal(reparsed.lensCorrection[5], refCal.lensCorrection[5]);

  // Tuner evaluation recognizes 18-decimal overrides on c4 and c5
  const tuned = evaluateCalInfoWithOverrides(refCal, {
    lensCorrection5: -0.0000000000000075,
  });
  assert.equal(tuned.isModified, true);
  assert.equal(tuned.calInfo.lensCorrection[5], -0.0000000000000075);
});

test('refitGratingCalInfoWithoutOutliers recalculates all 10 optical parameters without excluded outliers and lowers RMS', () => {
  const refCal = parseGratingCalInfo(
    fs.readFileSync(CAL_INFO_WIRE_REF_PATH, 'utf8'),
    'Calibration Info.txt',
  );

  // Exclude the 25 highest-|error| points as outliers
  const ranked = refCal.errorRows
    .map((row, index) => ({ index, absErr: Math.abs(row.errorCm1) }))
    .sort((a, b) => b.absErr - a.absErr);
  const excludedIndices = new Set(ranked.slice(0, 25).map((r) => r.index));

  const res = refitGratingCalInfoWithoutOutliers(refCal, excludedIndices);
  assert.equal(res.excludedCount, 25);
  assert.equal(res.includedCount, refCal.errorRows.length - 25);
  assert.equal(res.calInfo.errorRows.length, refCal.errorRows.length);

  // Refitted RMS on included points must be meaningfully tighter than base RMS
  assert.ok(
    res.rmsDeviation !== null &&
      res.baseRmsDeviation !== null &&
      res.rmsDeviation < res.baseRmsDeviation - 0.005,
    `Expected refitted RMS (${res.rmsDeviation}) < base RMS (${res.baseRmsDeviation}) - 0.005`,
  );

  // Parameters actually updated from the refit and remain physically realistic
  assert.notEqual(res.calInfo.zeroOffsetDeg, refCal.zeroOffsetDeg);
  assert.notEqual(res.calInfo.includedAngleDeg, refCal.includedAngleDeg);
  assert.ok(Math.abs(res.calInfo.focalLengthMm - refCal.focalLengthMm) < 5);

  // Row coordinates remain identical so excluded point keys stay stable
  for (let i = 0; i < refCal.errorRows.length; i++) {
    assert.equal(res.calInfo.errorRows[i].lineCm1, refCal.errorRows[i].lineCm1);
    assert.equal(res.calInfo.errorRows[i].pixel, refCal.errorRows[i].pixel);
    assert.equal(res.calInfo.errorRows[i].step, refCal.errorRows[i].step);
  }

  // Guard when too few points remain
  const tooManyExcluded = new Set(
    refCal.errorRows.slice(0, refCal.errorRows.length - 5).map((_, idx) => idx),
  );
  assert.throws(
    () => refitGratingCalInfoWithoutOutliers(refCal, tooManyExcluded),
    /At least 10 non-excluded points/,
  );
});

test('computeCalibrationPointWeights balances Y (peak count), X (spectral-range density), or both', () => {
  // Synthetic dataset:
  // - Dense low-wavenumber cluster: 11000, 11040, 11080, 11120, 11160 (5 lines in 160 cm^-1)
  //   with band 11000 detected 20 times and the others detected 4 times each
  // - Sparse high-wavenumber end: 15000 detected 4 times
  const rows: Array<{ lineCm1: number }> = [];
  for (let i = 0; i < 20; i++) rows.push({ lineCm1: 11000 });
  for (const wn of [11040, 11080, 11120, 11160, 15000]) {
    for (let i = 0; i < 4; i++) rows.push({ lineCm1: wn });
  }

  // 1. Neither axis -> uniform weights of 1.0
  const none = computeCalibrationPointWeights(rows, { weightX: false, weightY: false });
  assert.ok(none.every((w) => w === 1));

  // 2. Y only -> total weight per band is equalized regardless of detection count (20 vs 4)
  const yOnly = computeCalibrationPointWeights(rows, { weightX: false, weightY: true });
  const meanY = yOnly.reduce((a, b) => a + b, 0) / yOnly.length;
  assert.ok(Math.abs(meanY - 1) < 1e-9);
  const sumBand11000 = yOnly.slice(0, 20).reduce((a, b) => a + b, 0);
  const sumBand15000 = yOnly.slice(rows.length - 4).reduce((a, b) => a + b, 0);
  assert.ok(
    Math.abs(sumBand11000 - sumBand15000) < 1e-9,
    `Expected equal total Y-weight for 20-count band (${sumBand11000}) and 4-count band (${sumBand15000})`,
  );

  // 3. X only -> sparse high-end line receives higher per-point weight than dense low-end cluster
  const xOnly = computeCalibrationPointWeights(rows, { weightX: true, weightY: false });
  const meanX = xOnly.reduce((a, b) => a + b, 0) / xOnly.length;
  assert.ok(Math.abs(meanX - 1) < 1e-9);
  const densePointW = xOnly[20]; // 11040 (4 counts, dense cluster)
  const sparsePointW = xOnly[rows.length - 1]; // 15000 (4 counts, sparse end)
  assert.ok(
    sparsePointW > densePointW * 2,
    `Expected sparse-end weight (${sparsePointW}) > 2x dense-cluster weight (${densePointW})`,
  );

  // 4. Both X + Y -> combines band-count balancing AND X-density balancing
  const both = computeCalibrationPointWeights(rows, { weightX: true, weightY: true });
  const meanBoth = both.reduce((a, b) => a + b, 0) / both.length;
  assert.ok(Math.abs(meanBoth - 1) < 1e-9);
  const sum11000Both = both.slice(0, 20).reduce((a, b) => a + b, 0);
  const sum11040Both = both.slice(20, 24).reduce((a, b) => a + b, 0);
  const sum15000Both = both.slice(rows.length - 4).reduce((a, b) => a + b, 0);
  // Within the same dense cluster, 20-count band and 4-count band have near-identical total weight
  assert.ok(Math.abs(sum11000Both - sum11040Both) / sum11040Both < 0.05);
  // Sparse end has significantly higher total band weight than any single band in the dense cluster
  assert.ok(sum15000Both > sum11040Both * 2);

  // Label formatting helper
  assert.equal(formatCalibrationWeightingAxesLabel({ weightX: true, weightY: true }), 'X + Y');
  assert.equal(formatCalibrationWeightingAxesLabel({ weightX: false, weightY: true }), 'Y');
  assert.equal(formatCalibrationWeightingAxesLabel({ weightX: true, weightY: false }), 'X');
  assert.equal(formatCalibrationWeightingAxesLabel({ weightX: false, weightY: false }), 'None');
});

test('Weighted calibration model supports Y-only, X-only, and X+Y modes independently on real 660nm calibration data', () => {
  const lns660 = parseCalibrationLines(fs.readFileSync(LNS_660_PATH, 'utf8'), 'Virsa_660_1500.lns');
  const wdf660Buf = fs.readFileSync(GRATING_CAL_660_WDF_PATH);
  const wdf660 = parseWdf(
    wdf660Buf.buffer.slice(wdf660Buf.byteOffset, wdf660Buf.byteOffset + wdf660Buf.byteLength),
  );

  const fitY = buildCalInfoFromWdfScansAndLines(wdf660, lns660, {
    wdfFileName: '660nm_1500_GratingCalData.wdf',
    weighting: 'weighted',
    weightingAxes: { weightX: false, weightY: true },
  });
  const fitX = buildCalInfoFromWdfScansAndLines(wdf660, lns660, {
    wdfFileName: '660nm_1500_GratingCalData.wdf',
    weighting: 'weighted',
    weightingAxes: { weightX: true, weightY: false },
  });
  const fitXY = buildCalInfoFromWdfScansAndLines(wdf660, lns660, {
    wdfFileName: '660nm_1500_GratingCalData.wdf',
    weighting: 'weighted',
    weightingAxes: { weightX: true, weightY: true },
  });

  for (const [label, res] of [
    ['Y-only', fitY],
    ['X-only', fitX],
    ['X+Y', fitXY],
  ] as const) {
    assert.equal(res.method, 'scansWeighted');
    assert.ok(
      res.calInfo.rmsDeviation !== null && res.calInfo.rmsDeviation < 0.25,
      `Expected ${label} RMS < 0.25 cm^-1, got ${res.calInfo.rmsDeviation}`,
    );
    assert.ok(
      res.calInfo.weightedRmsDeviation !== null &&
        res.calInfo.weightedRmsDeviation !== undefined &&
        res.calInfo.weightedRmsDeviation < 0.25,
      `Expected ${label} weighted RMS < 0.25 cm^-1, got ${res.calInfo.weightedRmsDeviation}`,
    );
  }

  assert.deepEqual(fitY.calInfo.weightingAxes, { weightX: false, weightY: true });
  assert.deepEqual(fitX.calInfo.weightingAxes, { weightX: true, weightY: false });
  assert.deepEqual(fitXY.calInfo.weightingAxes, { weightX: true, weightY: true });
  assert.match(fitY.calInfo.sourceDetail ?? '', /Weighted fit \(Y\)/);
  assert.match(fitX.calInfo.sourceDetail ?? '', /Weighted fit \(X\)/);
  assert.match(fitXY.calInfo.sourceDetail ?? '', /Weighted fit \(Y \+ X\)/);

  // X-only, Y-only, and X+Y should yield distinct fitted optical parameters
  const diffXYvsY =
    Math.abs(fitXY.calInfo.focalLengthMm - fitY.calInfo.focalLengthMm) +
    Math.abs(fitXY.calInfo.includedAngleDeg - fitY.calInfo.includedAngleDeg) +
    Math.abs(fitXY.calInfo.zeroOffsetDeg - fitY.calInfo.zeroOffsetDeg);
  const diffXYvsX =
    Math.abs(fitXY.calInfo.focalLengthMm - fitX.calInfo.focalLengthMm) +
    Math.abs(fitXY.calInfo.includedAngleDeg - fitX.calInfo.includedAngleDeg) +
    Math.abs(fitXY.calInfo.zeroOffsetDeg - fitX.calInfo.zeroOffsetDeg);
  assert.ok(diffXYvsY > 1e-6, `Expected X+Y to differ from Y-only, diff=${diffXYvsY}`);
  assert.ok(diffXYvsX > 1e-6, `Expected X+Y to differ from X-only, diff=${diffXYvsX}`);

  // Outlier refit preserves the active weightingAxes
  const refitXOnly = refitGratingCalInfoWithoutOutliers(fitX.calInfo, new Set([0, 1, 2]));
  assert.deepEqual(refitXOnly.calInfo.weightingAxes, { weightX: true, weightY: false });
  assert.match(refitXOnly.calInfo.sourceDetail ?? '', /Weighted \(X\)/);
});

test('filterActiveCalibrationLines disables selected .lns rows and excludes them from GratingCalData fits', () => {
  const lns660 = parseCalibrationLines(fs.readFileSync(LNS_660_PATH, 'utf8'), 'Virsa_660_1500.lns');
  const wdf660Buf = fs.readFileSync(GRATING_CAL_660_WDF_PATH);
  const wdf660 = parseWdf(
    wdf660Buf.buffer.slice(wdf660Buf.byteOffset, wdf660Buf.byteOffset + wdf660Buf.byteLength),
  );

  // No disabled keys returns the same object
  assert.equal(filterActiveCalibrationLines(lns660, []), lns660);

  // Disable first and last lines -> count drops by 2 and min/max update cleanly
  const firstKey = getCalibrationLineKey(lns660.lines[0].wavenumberCm1);
  const lastKey = getCalibrationLineKey(lns660.lines[lns660.lines.length - 1].wavenumberCm1);
  const filtered = filterActiveCalibrationLines(lns660, [firstKey, lastKey]);

  assert.equal(filtered.lines.length, lns660.lines.length - 2);
  assert.equal(filtered.minWavenumberCm1, lns660.lines[1].wavenumberCm1);
  assert.equal(filtered.maxWavenumberCm1, lns660.lines[lns660.lines.length - 2].wavenumberCm1);

  const disabledFirstWn = lns660.lines[0].wavenumberCm1;
  const disabledLastWn = lns660.lines[lns660.lines.length - 1].wavenumberCm1;

  const fullFit = buildCalInfoFromWdfScansAndLines(wdf660, lns660, {
    wdfFileName: '660nm_1500_GratingCalData.wdf',
    weighting: 'unweighted',
  });
  const filteredFit = buildCalInfoFromWdfScansAndLines(wdf660, filtered, {
    wdfFileName: '660nm_1500_GratingCalData.wdf',
    weighting: 'unweighted',
  });

  assert.ok(filteredFit.calInfo.errorRows.length < fullFit.calInfo.errorRows.length);
  assert.ok(
    filteredFit.calInfo.errorRows.every(
      (r) =>
        Math.abs(r.lineCm1 - disabledFirstWn) > 1e-4 &&
        Math.abs(r.lineCm1 - disabledLastWn) > 1e-4,
    ),
    'Disabled .lns lines must be excluded from fitted errorRows',
  );

  // Disabling all lines yields empty linesFile and throws cleanly on fit
  const allKeys = lns660.lines.map((l) => getCalibrationLineKey(l.wavenumberCm1));
  const emptyFiltered = filterActiveCalibrationLines(lns660, allKeys);
  assert.equal(emptyFiltered.lines.length, 0);
  assert.equal(emptyFiltered.minWavenumberCm1, 0);
  assert.equal(emptyFiltered.maxWavenumberCm1, 0);

  assert.throws(
    () =>
      buildCalInfoFromWdfScansAndLines(wdf660, emptyFiltered, {
        wdfFileName: '660nm_1500_GratingCalData.wdf',
        weighting: 'unweighted',
      }),
    /No enabled calibration lines remain/i,
  );
});

test('refitGratingCalInfoWithoutOutliers supports rms, equal-band, and balanced 10-parameter objectives on 532nm 1500', () => {
  const cal532Path = path.resolve(
    'public/assets/aistudio/532nm_1500_removed_outliers_8bedcaa0.txt',
  );
  const cal532 = parseGratingCalInfo(fs.readFileSync(cal532Path, 'utf8'), '532nm_1500.txt');

  const rmsFit = refitGratingCalInfoWithoutOutliers(cal532, new Set(), { objective: 'rms' });
  const eqBandFit = refitGratingCalInfoWithoutOutliers(cal532, new Set(), {
    objective: 'equal-band',
  });
  const balancedFit = refitGratingCalInfoWithoutOutliers(cal532, new Set(), {
    objective: 'balanced',
  });

  // Min RMS matches WiRE (~0.469 cm^-1)
  assert.ok(rmsFit.rmsDeviation! < 0.471, `Expected rms < 0.471, got ${rmsFit.rmsDeviation}`);
  assert.ok(rmsFit.rmsDeviation! <= eqBandFit.rmsDeviation!);
  assert.ok(rmsFit.rmsDeviation! <= balancedFit.rmsDeviation!);

  // Equal-Band minimizes equal-weight-per-line RMS
  assert.ok(
    eqBandFit.equalBandRmsDeviation! < rmsFit.equalBandRmsDeviation!,
    `Expected equal-band EqBand RMS (${eqBandFit.equalBandRmsDeviation}) < rms EqBand RMS (${rmsFit.equalBandRmsDeviation})`,
  );

  // Balanced (X+Y) slashes worst band mean & max |error| substantially across the full sweep
  assert.ok(
    balancedFit.maxBandMeanErrorCm1! < rmsFit.maxBandMeanErrorCm1! * 0.7,
    `Expected balanced maxBandMean (${balancedFit.maxBandMeanErrorCm1}) << rms maxBandMean (${rmsFit.maxBandMeanErrorCm1})`,
  );
  assert.ok(
    balancedFit.maxAbsErrorCm1! < rmsFit.maxAbsErrorCm1! * 0.85,
    `Expected balanced maxAbs (${balancedFit.maxAbsErrorCm1}) < rms maxAbs (${rmsFit.maxAbsErrorCm1})`,
  );
});

test('fitExtendedChromaticModel slashes residual RMS on wide-range 532nm 1500 without mutating standard CalInfo', () => {
  const cal532Path = path.resolve(
    'public/assets/aistudio/532nm_1500_removed_outliers_8bedcaa0.txt',
  );
  const cal532 = parseGratingCalInfo(fs.readFileSync(cal532Path, 'utf8'), '532nm_1500.txt');
  const origFocal = cal532.focalLengthMm;
  const origFirstErr = cal532.errorRows[0].errorCm1;

  const ext = fitExtendedChromaticModel(cal532);
  assert.ok(ext !== null);
  assert.equal(ext.parameterCount, 11);
  assert.equal(ext.model, 'cauchy-quadratic');
  assert.ok(ext.rmsDeviation < 0.21, `Expected all-point extended RMS < 0.21, got ${ext.rmsDeviation}`);
  assert.ok(ext.rmsImprovementPct! > 55, `Expected >55% RMS reduction, got ${ext.rmsImprovementPct}`);

  // Forward helper agrees with stored residual rows
  const row0 = cal532.errorRows[0];
  const pred0 =
    computeExtendedChromaticAbsWavenumberAtPixel(
      row0.pixel,
      row0.step,
      ext,
      cal532.grooveDensity,
      cal532.spectralOrder,
    ) - row0.lineCm1;
  assert.ok(Math.abs(pred0 - ext.errorRows[0].errorCm1) < 1e-3);

  // Removing the 6 glaring mis-picks (|err| >= 0.8 cm^-1) drops RMS below 0.10 cm^-1
  const outlierIdx = new Set<number>();
  ext.errorRows.forEach((r, i) => {
    if (Math.abs(r.errorCm1) >= 0.8) outlierIdx.add(i);
  });
  const extClean = fitExtendedChromaticModel(cal532, outlierIdx);
  assert.ok(extClean !== null);
  assert.ok(
    extClean.rmsDeviation < 0.10,
    `Expected clean extended RMS < 0.10, got ${extClean.rmsDeviation}`,
  );

  // Original standard CalInfo must remain completely untouched
  assert.equal(cal532.focalLengthMm, origFocal);
  assert.equal(cal532.errorRows[0].errorCm1, origFirstErr);
});




