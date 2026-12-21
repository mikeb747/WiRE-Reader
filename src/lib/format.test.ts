import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyLightSealScan,
  computeExtendedSteelScaling,
  findLightSealPair,
  formatExposureTime,
  formatPowerSummary,
  isExtendedSteelScan,
  stripWdfExtension,
} from './format';

test('stripWdfExtension removes trailing .wdf case-insensitively', () => {
  assert.equal(stripWdfExtension('sample.wdf'), 'sample');
  assert.equal(stripWdfExtension('sample.WDF'), 'sample');
  assert.equal(stripWdfExtension('sample.txt'), 'sample.txt');
});

test('isExtendedSteelScan matches extendedsteel, extended steel, extended_steel, extended-steel', () => {
  assert.equal(isExtendedSteelScan('532nm_2400_C_HiSens_extended steel.wdf'), true);
  assert.equal(isExtendedSteelScan('785nm_1500_GP_HiSens_extended_steel.wdf'), true);
  assert.equal(isExtendedSteelScan('532nm_extendedsteel.WDF'), true);
  assert.equal(isExtendedSteelScan('532nm_extended-steel'), true);
  assert.equal(isExtendedSteelScan('scan.wdf', '532nm_2400_C_HiSens_Extended Steel  '), true);
  assert.equal(isExtendedSteelScan('532nm_2400_C_HiSens_extended WL.wdf'), false);
  assert.equal(isExtendedSteelScan('extended steel_extra.wdf'), false);
  assert.equal(isExtendedSteelScan('532nm_2400_C_5 pos of si_520 cm-1.wdf'), false);
});

test('formatExposureTime formats ms, s, fractional s, and accumulations', () => {
  assert.equal(formatExposureTime(10, 1), '10 ms');
  assert.equal(formatExposureTime(250, 1), '250 ms');
  assert.equal(formatExposureTime(1000, 1), '1 s');
  assert.equal(formatExposureTime(1500, 1), '1.5 s');
  assert.equal(formatExposureTime(30000, 1), '30 s');
  assert.equal(formatExposureTime(10000, 3), '10 s × 3');
  assert.equal(formatExposureTime(null, 1), '—');
  assert.equal(formatExposureTime(null, 4), '4 accum');
});

test('formatPowerSummary formats effective power and ND attenuation detail', () => {
  assert.deepEqual(
    formatPowerSummary({
      effectiveLaserPowerMw: 0.48,
      laserPowerMw: 4.9725,
      ndTransmissionPercent: 9.75,
    }),
    { primary: '0.48 mW', detail: '9.75% of 4.97 mW' },
  );
  assert.deepEqual(
    formatPowerSummary({
      effectiveLaserPowerMw: 74,
      laserPowerMw: 74,
      ndTransmissionPercent: 100,
    }),
    { primary: '74 mW', detail: null },
  );
  assert.deepEqual(
    formatPowerSummary({
      effectiveLaserPowerMw: 0,
      laserPowerMw: 0,
      ndTransmissionPercent: 0,
    }),
    { primary: '0 mW', detail: null },
  );
  assert.deepEqual(
    formatPowerSummary({
      effectiveLaserPowerMw: null,
      laserPowerMw: 5,
      ndTransmissionPercent: 10,
    }),
    { primary: '5 mW', detail: 'ND 10%' },
  );
  assert.deepEqual(
    formatPowerSummary({
      effectiveLaserPowerMw: null,
      laserPowerMw: null,
      ndTransmissionPercent: null,
    }),
    { primary: '—', detail: null },
  );
});

test('classifyLightSealScan matches all LightSeal Lights On/Off naming variants', () => {
  assert.equal(classifyLightSealScan('Lightseal_Lights On.wdf'), 'on');
  assert.equal(classifyLightSealScan('LightSeal_LightsOn.wdf'), 'on');
  assert.equal(classifyLightSealScan('Light Seal Lights On.wdf'), 'on');
  assert.equal(classifyLightSealScan('LightSealLightsOn.wdf'), 'on');
  assert.equal(classifyLightSealScan('LightSeal-LightsOn.wdf'), 'on');
  assert.equal(classifyLightSealScan('scan.wdf', 'LightSeal-LightsOn 1'), 'on');
  assert.equal(classifyLightSealScan('532nm_LightSeal_LightsOn.wdf'), 'on');

  assert.equal(classifyLightSealScan('Light seal_Lights off.wdf'), 'off');
  assert.equal(classifyLightSealScan('LightSeal_LightsOff.wdf'), 'off');
  assert.equal(classifyLightSealScan('Light Seal Lights Off.wdf'), 'off');
  assert.equal(classifyLightSealScan('LightSealLightsOff.wdf'), 'off');
  assert.equal(classifyLightSealScan('LightSeal-LightsOff.WDF'), 'off');

  assert.equal(classifyLightSealScan('532nm_2400_C_HiSens_white light.wdf'), null);
  assert.equal(classifyLightSealScan('532nm_2400_C_HiSens_extended steel.wdf'), null);
});

test('findLightSealPair pairs opposite states in the same folder first, then Extra Data', () => {
  const sys1On = { id: 's1-on', fileName: 'LightSeal-LightsOn.wdf', folderName: 'Sys1/Internal data/Extra Data' };
  const sys1Off = { id: 's1-off', fileName: 'Light seal_Lights off.wdf', folderName: 'Sys1/Internal data/Extra Data' };
  const sys2On = { id: 's2-on', fileName: 'LightSealLightsOn.wdf', folderName: 'Sys2/Internal data/Extra Data' };
  const sys2Off = { id: 's2-off', fileName: 'LightSeal_LightsOff.wdf', folderName: 'Sys2/Internal data/Extra Data' };
  const other = { id: 'other', fileName: '532nm_520.wdf', folderName: 'Sys1/Customer data' };

  const all = [sys1On, sys1Off, sys2On, sys2Off, other];
  assert.equal(findLightSealPair(sys1On, all)?.id, 's1-off');
  assert.equal(findLightSealPair(sys1Off, all)?.id, 's1-on');
  assert.equal(findLightSealPair(sys2On, all)?.id, 's2-off');
  assert.equal(findLightSealPair(other, all), null);
  assert.equal(findLightSealPair(sys1On, [sys1On, sys2Off])?.id, 's2-off');
});

test('computeExtendedSteelScaling computes power, scan time (exposure * accumulations), and combined divisors', () => {
  const summary532 = {
    effectiveLaserPowerMw: 0.48,
    laserPowerMw: 4.9725,
    exposureTimeMs: 30000,
    accumulations: 1,
  };

  assert.deepEqual(
    computeExtendedSteelScaling(summary532, { divideByLaserPower: false, divideByScanTime: false }),
    {
      laserPowerMw: 0.48,
      scanTimeSec: 30,
      divisor: 1,
      powerApplied: false,
      scanTimeApplied: false,
      unitSuffix: '',
    },
  );

  assert.deepEqual(
    computeExtendedSteelScaling(summary532, { divideByLaserPower: true, divideByScanTime: false }),
    {
      laserPowerMw: 0.48,
      scanTimeSec: 30,
      divisor: 0.48,
      powerApplied: true,
      scanTimeApplied: false,
      unitSuffix: '/ mW',
    },
  );

  const multiAccum = {
    effectiveLaserPowerMw: 74,
    laserPowerMw: 74,
    exposureTimeMs: 2500,
    accumulations: 4,
  };
  const both = computeExtendedSteelScaling(multiAccum, {
    divideByLaserPower: true,
    divideByScanTime: true,
  });
  assert.equal(both.laserPowerMw, 74);
  assert.equal(both.scanTimeSec, 10);
  assert.equal(both.divisor, 740);
  assert.equal(both.unitSuffix, '/ (mW·s)');

  const missing = computeExtendedSteelScaling(
    { effectiveLaserPowerMw: 0, laserPowerMw: 0, exposureTimeMs: null, accumulations: 1 },
    { divideByLaserPower: true, divideByScanTime: true },
  );
  assert.equal(missing.laserPowerMw, null);
  assert.equal(missing.scanTimeSec, null);
  assert.equal(missing.divisor, 1);
  assert.equal(missing.powerApplied, false);
  assert.equal(missing.scanTimeApplied, false);
  assert.equal(missing.unitSuffix, '');
});


