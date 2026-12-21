import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseRegistry, summarizeRegistry } from '../registry';
import { parseWdf, WdfDataType, WdfDataUnits, WdfMeasurementType, WdfScanType, type WdfFile } from './wdf';
import {
  buildSystemSignOffReport,
  CCD_FWHM_TARGET,
  classifyCcdFwhmSample,
  formatSignOffReportCsv,
  formatSignOffReportText,
  selectDefaultSystemRegistry,
  type SignOffRegistryInput,
  type SignOffSampleInput,
} from './signoffReport';

function makeMockWdf(opts: {
  title?: string;
  laserWavelengthNm?: number;
  laserName?: string;
}): WdfFile {
  const title = opts.title ?? '';
  const wl = opts.laserWavelengthNm ?? null;
  const wn = wl ? 1e7 / wl : 0;
  return {
    byteLength: 1024,
    header: {
      signature: 'WDF1',
      version: 1,
      headerSize: 512,
      flags: 0,
      flagNames: [],
      uuid: '00000000-0000-0000-0000-000000000000',
      ntracks: 0,
      status: 0,
      pointsPerSpectrum: 2,
      capacity: 1,
      spectraCollected: 1,
      accumulations: 1,
      yListCount: 0,
      xListCount: 2,
      originCount: 0,
      applicationName: 'WiRE',
      applicationVersion: '5.5.0.0',
      applicationVersionParts: [5, 5, 0, 0],
      scanType: WdfScanType.Static,
      scanTypeName: 'Static',
      measurementType: WdfMeasurementType.Single,
      measurementTypeName: 'Single',
      timeStart: null,
      timeEnd: null,
      spectralUnits: WdfDataUnits.RamanShift,
      spectralUnitsName: 'Raman Shift',
      laserWavenumber: wn,
      laserWavelengthNm: wl,
      operator: 'tester',
      title,
    },
    summary: {
      title,
      operator: 'tester',
      instrumentType: 'inVia',
      application: 'WiRE 5.5',
      measurementType: 'Single',
      scanType: 'Static',
      completionStatus: 'Complete',
      acquisitionStart: null,
      acquisitionEnd: null,
      scanDurationMs: null,
      laserName: opts.laserName ?? null,
      laserWavenumberCm1: wl ? wn : null,
      laserWavelengthNm: wl,
      grating: null,
      objective: null,
      objectiveMagnification: null,
      ndTransmissionPercent: null,
      laserPowerMw: null,
      effectiveLaserPowerMw: null,
      exposureTimeMs: null,
      accumulations: 1,
      slitOpening: null,
      slitBeamCentre: null,
      xBinning: null,
      yBinning: null,
      cosmicRayRemoval: null,
      centreWavenumber: null,
      xAxisMin: 500,
      xAxisMax: 520,
      xAxisUnits: 'Raman Shift',
      xAxisSymbol: 'cm⁻¹',
      intensityUnits: 'Counts',
      pointsPerSpectrum: 2,
      spectraCollected: 1,
      peakX: 520,
      peakIntensity: 100,
      stagePosition: null,
      poduleTemperature: null,
      ccdSerialNumber: null,
      ccdFirmwareVersion: null,
      spectrometerSerialNumber: null,
      originalFilePath: null,
      comment: null,
    },
    xAxis: null,
    yAxis: null,
    backgroundXAxis: null,
    spectra: new Float32Array([10, 100]),
    origins: [],
    comment: null,
    mapArea: null,
    maps: [],
    whiteLightImage: null,
    propertySets: {},
    measurementScript: null,
    blocks: [],
    warnings: [],
  };
}

function makeRegistryInput(id: string, fileName: string, regText: string): SignOffRegistryInput {
  const parsed = parseRegistry(regText, { sourceName: fileName });
  const summary = summarizeRegistry(parsed);
  return { id, fileName, folderName: 'TestSystem', parsed, summary };
}

function buildSyntheticSystemReg(opts: {
  serial?: string;
  laser532Mif?: number;
  useAkdmMifOverride?: number;
  includeInGaAs?: boolean;
  inGaAsArea?: { left: number; centre: number; right: number };
  inGaAsRoPos?: number;
  inGaAsReadDirX2?: number;
}): string {
  const serial = opts.serial ?? 'TS1234';
  const mif = opts.laser532Mif ?? 800;
  const lines: string[] = [
    'Windows Registry Editor Version 5.00',
    '',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\GeneralProperties\\Instrument Serial Number]',
    '"__type__"=dword:00000008',
    `"__value__"="${serial}"`,
    '',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\GeneralProperties\\WiRE2 Version]',
    '"__type__"=dword:00000008',
    '"__value__"="5.6.0"',
    '',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\GeneralProperties\\Instrument type]',
    '"__type__"=dword:00000003',
    '"__value__"=dword:00000000',
    '',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\Laser Collection\\_nitems]',
    '"__type__"=dword:00000003',
    '"__value__"=dword:00000001',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\Laser Collection\\_key0]',
    '"__type__"=dword:00000008',
    '"__value__"="laser0"',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\Laser Collection\\laser0\\LaserName]',
    '"__type__"=dword:00000008',
    '"__value__"="532 nm edge"',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\Laser Collection\\laser0\\LaserWavenumber]',
    '"__type__"=dword:00000005',
    '"__value__"="18793.5"',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\Laser Collection\\laser0\\MaxPower]',
    '"__type__"=dword:00000005',
    '"__value__"="50"',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\Laser Collection\\laser0\\MIF]',
    '"__type__"=dword:00000005',
    `"__value__"="${mif}"`,
  ];

  if (opts.useAkdmMifOverride !== undefined) {
    lines.push(
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\areakeys\\0\\Laser Name]',
      '"__type__"=dword:00000008',
      '"__value__"="laser0"',
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\akdm\\MIF\\props\\0]',
      '"__type__"=dword:00000005',
      `"__value__"="${opts.useAkdmMifOverride}"`,
    );
  }

  // Always include primary Centrus CCD detector (detID = 1) with typical 18, 517, 1032 area
  lines.push(
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\detectors\\_k0]',
    '"__type__"=dword:00000003',
    '"__value__"=dword:00000001',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\detectors\\_i0]',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\detectors\\_i0\\DisplayName]',
    '"__type__"=dword:00000008',
    '"__value__"="Master: Renishaw Centrus 1A2B3C"',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\detectors\\_i0\\Enabled]',
    '"__type__"=dword:0000000b',
    '"__value__"=dword:ffffffff',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\Params\\0\\ID]',
    '"__type__"=dword:00000003',
    '"__value__"=dword:00000001',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\Params\\0\\Name]',
    '"__type__"=dword:00000008',
    '"__value__"="Renishaw Centrus 1A2B3C"',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\Params\\0\\wPix]',
    '"__type__"=dword:00000003',
    '"__value__"=dword:00000410',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\Params\\0\\hPix]',
    '"__type__"=dword:00000003',
    '"__value__"=dword:00000100',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\Params\\0\\roPos]',
    '"__type__"=dword:00000003',
    '"__value__"=dword:00000001',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\0\\Area Key\\detID]',
    '"__type__"=dword:00000003',
    '"__value__"=dword:00000001',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\0\\Area Key\\Laser Name]',
    '"__type__"=dword:00000008',
    '"__value__"="laser0"',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\0\\Area Key\\Grating Name]',
    '"__type__"=dword:00000008',
    '"__value__"="grating0"',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\0\\Areas\\0\\left]',
    '"__type__"=dword:00000003',
    '"__value__"=dword:00000012',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\0\\Areas\\0\\centre]',
    '"__type__"=dword:00000003',
    '"__value__"=dword:00000205',
    '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\0\\Areas\\0\\right]',
    '"__type__"=dword:00000003',
    '"__value__"=dword:00000408',
  );

  if (opts.includeInGaAs) {
    const area = opts.inGaAsArea ?? { left: 1, centre: 256, right: 512 };
    const roPos = opts.inGaAsRoPos ?? 1;
    const readDirX2 = opts.inGaAsReadDirX2 ?? 0;
    const hex = (n: number) => n.toString(16).padStart(8, '0');

    lines.push(
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\detectors\\_k1]',
      '"__type__"=dword:00000003',
      '"__value__"=dword:00000002',
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\detectors\\_i1]',
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\detectors\\_i1\\DisplayName]',
      '"__type__"=dword:00000008',
      '"__value__"="Slave: Renishaw InGaAs Array"',
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\detectors\\_i1\\Enabled]',
      '"__type__"=dword:0000000b',
      '"__value__"=dword:ffffffff',
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\Params\\1\\ID]',
      '"__type__"=dword:00000003',
      '"__value__"=dword:00000002',
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\Params\\1\\Name]',
      '"__type__"=dword:00000008',
      '"__value__"="Renishaw InGaAs 512"',
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\Params\\1\\wPix]',
      '"__type__"=dword:00000003',
      '"__value__"=dword:00000200',
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\Params\\1\\hPix]',
      '"__type__"=dword:00000003',
      '"__value__"=dword:00000001',
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\Params\\1\\roPos]',
      '"__type__"=dword:00000003',
      `"__value__"=dword:${hex(roPos)}`,
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\Params\\1\\readDirX2]',
      '"__type__"=dword:00000003',
      `"__value__"=dword:${hex(readDirX2)}`,
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\1\\Area Key\\detID]',
      '"__type__"=dword:00000003',
      '"__value__"=dword:00000002',
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\1\\Area Key\\Laser Name]',
      '"__type__"=dword:00000008',
      '"__value__"="laser0"',
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\1\\Area Key\\Grating Name]',
      '"__type__"=dword:00000008',
      '"__value__"="grating1"',
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\1\\Areas\\0\\left]',
      '"__type__"=dword:00000003',
      `"__value__"=dword:${hex(area.left)}`,
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\1\\Areas\\0\\centre]',
      '"__type__"=dword:00000003',
      `"__value__"=dword:${hex(area.centre)}`,
      '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Renishaw\\WiRE2\\Systems\\System0\\CCD\\1\\Areas\\0\\right]',
      '"__type__"=dword:00000003',
      `"__value__"=dword:${hex(area.right)}`,
    );
  }

  return lines.join('\r\n');
}

test('StreamLine MIF check flags default 800 as FAIL and calibrated non-800 (and akdm override) as PASS', () => {
  const slSample: SignOffSampleInput = {
    id: 'sl-1',
    fileName: '532nm_1800_StreamLine_image_acquisition.wdf',
    wdf: makeMockWdf({ title: 'StreamLine image acquisition', laserWavelengthNm: 532.04 }),
  };

  // Case 1: Factory default MIF = 800 -> FAIL
  const regBad = makeRegistryInput(
    'reg-bad',
    'TS1234_20261101_sys.rrg',
    buildSyntheticSystemReg({ laser532Mif: 800 }),
  );
  const reportFail = buildSystemSignOffReport({
    samples: [slSample],
    registryFiles: [regBad],
    generatedAtIso: '2026-11-01T10:00:00.000Z',
  });
  const mifFailCheck = reportFail.checks.find((c) => c.id === 'streamline-mif');
  assert.ok(mifFailCheck);
  assert.equal(mifFailCheck.status, 'fail');
  assert.equal(reportFail.overallStatus, 'fail');
  assert.equal(reportFail.streamLineScans.length, 1);
  assert.equal(reportFail.streamLineScans[0].status, 'fail');
  assert.match(mifFailCheck.findings[0].message, /default MIF = 800/i);

  // Case 2: Calibrated MIF = 632.5 -> PASS
  const regGood = makeRegistryInput(
    'reg-good',
    'TS1234_20261102_sys.rrg',
    buildSyntheticSystemReg({ laser532Mif: 632.5 }),
  );
  const reportPass = buildSystemSignOffReport({
    samples: [slSample],
    registryFiles: [regGood],
    generatedAtIso: '2026-11-02T10:00:00.000Z',
  });
  const mifPassCheck = reportPass.checks.find((c) => c.id === 'streamline-mif');
  assert.ok(mifPassCheck);
  assert.equal(mifPassCheck.status, 'pass');
  assert.equal(reportPass.streamLineScans[0].status, 'pass');

  // Case 3: Laser MIF is 800, but akdm\MIF\props override is calibrated (715.2) -> PASS
  const regAkdm = makeRegistryInput(
    'reg-akdm',
    'TS1234_20261103_sys.rrg',
    buildSyntheticSystemReg({ laser532Mif: 800, useAkdmMifOverride: 715.2 }),
  );
  const reportAkdm = buildSystemSignOffReport({
    samples: [slSample],
    registryFiles: [regAkdm],
  });
  const mifAkdmCheck = reportAkdm.checks.find((c) => c.id === 'streamline-mif');
  assert.ok(mifAkdmCheck);
  assert.equal(mifAkdmCheck.status, 'pass');

  // Case 4: No StreamLine scans -> SKIPPED, while still exposing laserMifRows
  const normalSample: SignOffSampleInput = {
    id: 's-1',
    fileName: '532nm_1800_520scan.wdf',
    wdf: makeMockWdf({ title: 'Silicon 520 scan', laserWavelengthNm: 532 }),
  };
  const reportSkipped = buildSystemSignOffReport({
    samples: [normalSample],
    registryFiles: [regBad],
  });
  const mifSkipped = reportSkipped.checks.find((c) => c.id === 'streamline-mif');
  assert.ok(mifSkipped);
  assert.equal(mifSkipped.status, 'skipped');
  assert.equal(reportSkipped.laserMifRows.length, 1);
  assert.equal(reportSkipped.laserMifRows[0].isDefaultMif, true);
});

test('InGaAs detector checks catch misconfigured area (10, 256, 510) and backwards readout (roPos=0) without false-flagging Centrus', () => {
  const regBadInGaAs = makeRegistryInput(
    'reg-ingaas-bad',
    'TS1234_20261105_sys.rrg',
    buildSyntheticSystemReg({
      laser532Mif: 640,
      includeInGaAs: true,
      inGaAsArea: { left: 10, centre: 256, right: 510 },
      inGaAsRoPos: 0,
      inGaAsReadDirX2: 1,
    }),
  );

  const reportBad = buildSystemSignOffReport({
    samples: [],
    registryFiles: [regBadInGaAs],
    generatedAtIso: '2026-11-05T12:00:00.000Z',
  });

  assert.equal(reportBad.inGaAsDetected, true);
  assert.equal(reportBad.detectorRows.length, 2);

  // Centrus detector (detID=1, area 18, 517, 1032) must NOT be flagged as InGaAs
  const centrus = reportBad.detectorRows.find((d) => !d.isInGaAs);
  const ingaas = reportBad.detectorRows.find((d) => d.isInGaAs);
  assert.ok(centrus);
  assert.ok(ingaas);
  assert.equal(centrus.areaStatus, 'skipped');
  assert.equal(centrus.readoutStatus, 'pass');
  assert.equal(ingaas.areaStatus, 'fail');
  assert.equal(ingaas.readoutStatus, 'fail');
  assert.equal(ingaas.areas[0].isKnownBadInGaAsArea, true);

  const areaCheck = reportBad.checks.find((c) => c.id === 'ingaas-ccd-area');
  const readoutCheck = reportBad.checks.find((c) => c.id === 'ingaas-readout-direction');
  assert.equal(areaCheck?.status, 'fail');
  assert.match(areaCheck?.findings[0].message ?? '', /10, 256, 510/);
  assert.equal(readoutCheck?.status, 'fail');
  assert.match(readoutCheck?.findings[0].message ?? '', /backwards/i);
  assert.equal(reportBad.overallStatus, 'fail');

  // Now test properly configured InGaAs: area 1, 256, 512 and roPos = 1 -> PASS
  const regGoodInGaAs = makeRegistryInput(
    'reg-ingaas-good',
    'TS1234_20261106_sys.rrg',
    buildSyntheticSystemReg({
      laser532Mif: 640,
      includeInGaAs: true,
      inGaAsArea: { left: 1, centre: 256, right: 512 },
      inGaAsRoPos: 1,
    }),
  );
  const reportGood = buildSystemSignOffReport({
    samples: [],
    registryFiles: [regGoodInGaAs],
  });
  assert.equal(reportGood.checks.find((c) => c.id === 'ingaas-ccd-area')?.status, 'pass');
  assert.equal(reportGood.checks.find((c) => c.id === 'ingaas-readout-direction')?.status, 'pass');
  assert.equal(reportGood.overallStatus, 'pass');
});

test('selectDefaultSystemRegistry prefers most recent _sys.rrg and skips _usr.rrg files', () => {
  const olderSys = makeRegistryInput(
    'sys-old',
    'G77Y36_20261001_sys.rrg',
    buildSyntheticSystemReg({ serial: 'G77Y36', laser532Mif: 800 }),
  );
  const newerSys = makeRegistryInput(
    'sys-new',
    'G77Y36_20261007_sys.rrg',
    buildSyntheticSystemReg({ serial: 'G77Y36', laser532Mif: 650 }),
  );
  const userRrg = makeRegistryInput(
    'usr-newest',
    'G77Y36_20261014_usr.rrg',
    [
      'Windows Registry Editor Version 5.00',
      '',
      '[HKEY_CURRENT_USER\\Software\\Renishaw\\WiRE\\UserPrefs]',
      '"Theme"="Light"',
    ].join('\r\n'),
  );

  const selected = selectDefaultSystemRegistry([olderSys, userRrg, newerSys]);
  assert.equal(selected?.id, 'sys-new');

  const explicit = selectDefaultSystemRegistry([olderSys, userRrg, newerSys], 'sys-old');
  assert.equal(explicit?.id, 'sys-old');
});

test('Evaluates real bundled F8UE48 registry + StreamLine WDF scan and formats text/CSV exports', () => {
  const wdfPath = path.resolve(
    'public/assets/aistudio/532nm_1800_StreamLine_image_acquisition_fba7f15f.txt',
  );
  const regPath = path.resolve('public/assets/aistudio/F8UE48_20260407_sys_719b89e1.txt');
  const wdfBytes = new Uint8Array(fs.readFileSync(wdfPath));
  const regBytes = new Uint8Array(fs.readFileSync(regPath));

  const wdf = parseWdf(wdfBytes);
  const parsed = parseRegistry(regBytes, { sourceName: 'F8UE48_20260407_sys.reg' });
  const summary = summarizeRegistry(parsed);

  const report = buildSystemSignOffReport({
    samples: [
      {
        id: 'sl-real',
        fileName: '532nm_1800_StreamLine_image_acquisition.wdf',
        wdf,
      },
    ],
    registryFiles: [
      {
        id: 'reg-f8ue48',
        fileName: 'F8UE48_20260407_sys.reg',
        parsed,
        summary,
      },
    ],
    generatedAtIso: '2026-12-01T00:00:00.000Z',
  });

  // F8UE48 has 532 nm edge with MIF = 800 -> StreamLine MIF check MUST fail
  const mifCheck = report.checks.find((c) => c.id === 'streamline-mif');
  assert.equal(mifCheck?.status, 'fail');
  assert.equal(report.inGaAsDetected, false);
  assert.equal(report.checks.find((c) => c.id === 'ingaas-ccd-area')?.status, 'skipped');
  assert.equal(report.checks.find((c) => c.id === 'ingaas-readout-direction')?.status, 'skipped');

  const text = formatSignOffReportText(report);
  assert.match(text, /RENISHAW WiRE SYSTEM SIGN-OFF QA REPORT/);
  assert.match(text, /F8UE48/);
  assert.match(text, /ACTION REQUIRED/);

  const csv = formatSignOffReportCsv(report);
  assert.match(csv, /^SystemSerial,RegistryFile,Category,Priority,Check,Status,Summary,Findings/);
  assert.match(csv, /StreamLine MIF Calibration,FAIL/);
});

function makeGaussianWdf(opts: { title?: string; fwhmPx: number; centerPx?: number; n?: number }): WdfFile {
  const n = opts.n ?? 200;
  const center = opts.centerPx ?? 100;
  const sigma = opts.fwhmPx / (2 * Math.sqrt(2 * Math.log(2)));
  const spectra = new Float32Array(n);
  const xValues = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    xValues[i] = i - center;
    const dx = i - center;
    spectra[i] = 1000 + 50000 * Math.exp(-(dx * dx) / (2 * sigma * sigma));
  }
  const base = makeMockWdf({ title: opts.title ?? '', laserWavelengthNm: 532 });
  return {
    ...base,
    header: {
      ...base.header,
      pointsPerSpectrum: n,
      xListCount: n,
      spectraCollected: 1,
    },
    xAxis: {
      dataType: WdfDataType.Spectral,
      dataTypeName: 'Spectral',
      units: WdfDataUnits.Wavenumber,
      unitsName: 'Absolute Wavenumber',
      unitsSymbol: 'cm⁻¹',
      values: xValues,
    },
    spectra,
  };
}

test('classifyCcdFwhmSample matches CCD and 1st lens variants with spaces, underscores, hyphens, and centre/center spelling', () => {
  const cases: Array<[string, string, 'left' | 'centre' | 'right' | null]> = [
    ['CCD Left.wdf', '', 'left'],
    ['CCD_Left.wdf', '', 'left'],
    ['CCD-left.wdf', '', 'left'],
    ['CCD Centre.wdf', '', 'centre'],
    ['CCD_Center.wdf', '', 'centre'],
    ['CCD-center.wdf', '', 'centre'],
    ['CCD Right.wdf', '', 'right'],
    ['CCD_Right.wdf', '', 'right'],
    ['1st lens left.wdf', '', 'left'],
    ['1st_lens_left.wdf', '', 'left'],
    ['1st lens centre.wdf', '', 'centre'],
    ['1st_lens_center.wdf', '', 'centre'],
    ['1st-lens-right.wdf', '', 'right'],
    ['CCDLeft.wdf', '', 'left'],
    ['CCDCentre.wdf', '', 'centre'],
    ['CCDCenter.wdf', '', 'centre'],
    ['CCDRight.wdf', '', 'right'],
    ['532nm_1st_lens_right.wdf', '', 'right'],
    ['2400_scan_01.wdf', '1st_lens_centre', 'centre'],
    ['532nm_si_520.wdf', 'Silicon 520 cm-1', null],
    ['532nm_1800_StreamLine.wdf', 'StreamLine image acquisition', null],
  ];
  for (const [fileName, title, expected] of cases) {
    assert.equal(
      classifyCcdFwhmSample({ fileName, wdf: makeMockWdf({ title }) }),
      expected,
      `Expected ${fileName} (title="${title}") -> ${expected}`,
    );
  }

  // Bare Left/Centre/Right names match only inside an "Extra Data" folder
  const extraFolder = 'C3EX03_VIRSA/Internal data/Extra Data';
  assert.equal(
    classifyCcdFwhmSample({ fileName: 'Left.wdf', folderName: extraFolder, wdf: makeMockWdf({}) }),
    'left',
  );
  assert.equal(
    classifyCcdFwhmSample({ fileName: 'Centre.wdf', folderName: extraFolder, wdf: makeMockWdf({}) }),
    'centre',
  );
  assert.equal(
    classifyCcdFwhmSample({ fileName: 'Center.wdf', folderName: extraFolder, wdf: makeMockWdf({}) }),
    'centre',
  );
  assert.equal(
    classifyCcdFwhmSample({ fileName: 'Right.wdf', folderName: extraFolder, wdf: makeMockWdf({}) }),
    'right',
  );
  assert.equal(
    classifyCcdFwhmSample({ fileName: 'Left.wdf', folderName: 'Customer data', wdf: makeMockWdf({}) }),
    null,
  );
});

test('CCD line FWHM check warns when Extra Data folder is loaded without any matching scans', () => {
  const report = buildSystemSignOffReport({
    samples: [
      {
        id: 'ed-other',
        fileName: '532nm_misc_check.wdf',
        folderName: 'C3EX03/Internal data/Extra Data',
        wdf: makeMockWdf({ title: 'Misc check' }),
      },
    ],
    registryFiles: [],
  });
  const check = report.checks.find((c) => c.id === 'ccd-line-fwhm');
  assert.ok(check);
  assert.equal(check.status, 'warn');
  assert.deepEqual(report.ccdFwhmMissingPositions, ['left', 'centre', 'right']);
  assert.match(check.summary, /Extra Data/i);
});

test('CCD line FWHM check enforces < 4.0 threshold and flags missing positions', () => {
  const passSamples: SignOffSampleInput[] = [
    { id: 'l', fileName: 'CCD_Left.wdf', wdf: makeGaussianWdf({ fwhmPx: 3.1, centerPx: 30 }) },
    { id: 'c', fileName: 'CCD Center.wdf', wdf: makeGaussianWdf({ fwhmPx: 3.5, centerPx: 100 }) },
    { id: 'r', fileName: 'CCD-Right.wdf', wdf: makeGaussianWdf({ fwhmPx: 3.8, centerPx: 170 }) },
  ];
  const passReport = buildSystemSignOffReport({ samples: passSamples, registryFiles: [] });
  const passCheck = passReport.checks.find((c) => c.id === 'ccd-line-fwhm');
  assert.ok(passCheck);
  assert.equal(passCheck.status, 'pass');
  assert.equal(passReport.ccdFwhmRows.length, 3);
  assert.equal(passReport.ccdFwhmMissingPositions.length, 0);
  for (const row of passReport.ccdFwhmRows) {
    assert.ok(row.fwhm !== null && row.fwhm < CCD_FWHM_TARGET);
    assert.equal(row.status, 'pass');
  }

  // Partial set (missing Right) -> warn
  const partialReport = buildSystemSignOffReport({
    samples: passSamples.slice(0, 2),
    registryFiles: [],
  });
  const partialCheck = partialReport.checks.find((c) => c.id === 'ccd-line-fwhm');
  assert.equal(partialCheck?.status, 'warn');
  assert.deepEqual(partialReport.ccdFwhmMissingPositions, ['right']);

  // Any scan >= 4.0 -> fail
  const failReport = buildSystemSignOffReport({
    samples: [
      passSamples[0],
      passSamples[1],
      { id: 'r-bad', fileName: '1st_lens_right.wdf', wdf: makeGaussianWdf({ fwhmPx: 4.5, centerPx: 170 }) },
    ],
    registryFiles: [],
  });
  const failCheck = failReport.checks.find((c) => c.id === 'ccd-line-fwhm');
  assert.equal(failCheck?.status, 'fail');
  assert.equal(failReport.overallStatus, 'fail');
  assert.equal(failReport.ccdFwhmRows.find((r) => r.position === 'right')?.status, 'fail');
});

test('Evaluates real 1st lens left/centre/right WDF scans against FWHM < 4.0 target', () => {
  const dir = path.resolve('System/C3EX03_VIRSA1025-04_GMBH DEMO/Internal data/Extra Data');
  const names = ['1st lens left.wdf', '1st lens centre.wdf', '1st lens right.wdf'];
  const samples: SignOffSampleInput[] = names.map((fileName, idx) => ({
    id: `lens-${idx}`,
    fileName,
    wdf: parseWdf(new Uint8Array(fs.readFileSync(path.join(dir, fileName)))),
  }));

  const report = buildSystemSignOffReport({
    samples,
    registryFiles: [],
    generatedAtIso: '2026-12-20T00:00:00.000Z',
  });

  const check = report.checks.find((c) => c.id === 'ccd-line-fwhm');
  assert.ok(check);
  assert.equal(check.status, 'fail');
  assert.equal(report.ccdFwhmRows.length, 3);
  assert.equal(report.ccdFwhmMissingPositions.length, 0);

  const left = report.ccdFwhmRows.find((r) => r.position === 'left')!;
  const centre = report.ccdFwhmRows.find((r) => r.position === 'centre')!;
  const right = report.ccdFwhmRows.find((r) => r.position === 'right')!;
  assert.equal(left.status, 'fail');
  assert.ok(left.fwhm !== null && left.fwhm > 4.2 && left.fwhm < 4.5);
  assert.equal(centre.status, 'pass');
  assert.ok(centre.fwhm !== null && centre.fwhm > 3.6 && centre.fwhm < 3.9);
  assert.equal(right.status, 'pass');
  assert.ok(right.fwhm !== null && right.fwhm > 3.7 && right.fwhm < 4.0);

  const text = formatSignOffReportText(report);
  assert.match(text, /CCD LINE FWHM CHECK \(TARGET < 4\.0\)/);
  assert.match(text, /1st lens left\.wdf/);
  assert.match(text, /1st lens centre\.wdf/);
  assert.match(text, /1st lens right\.wdf/);

  const csv = formatSignOffReportCsv(report);
  assert.match(csv, /CCD Line FWHM \(< 4\.0\),FAIL/);
});

