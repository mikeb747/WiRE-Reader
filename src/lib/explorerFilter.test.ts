import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  canonicalizeLaserNm,
  collectAvailableExplorerLasers,
  extractLaserLabelsFromText,
  filterExplorerFiles,
} from './explorerFilter.ts';
import { parseCalibrationLines, parseGratingCalInfo, parseWdf } from './wdf/index.ts';
import { parseRegistry, summarizeRegistry } from '../registry/index.ts';
import type {
  LoadedCalInfoFile,
  LoadedCalibrationLinesFile,
  LoadedRegistryFile,
  LoadedSample,
} from '../components/Sidebar';

test('canonicalizeLaserNm and extractLaserLabelsFromText recognize standard Raman lasers cleanly', () => {
  assert.equal(canonicalizeLaserNm(532.04), '532 nm');
  assert.equal(canonicalizeLaserNm(784.88), '785 nm');
  assert.equal(canonicalizeLaserNm(514.52), '514.5 nm');
  assert.equal(canonicalizeLaserNm(99999), null);

  assert.deepEqual(extractLaserLabelsFromText('660nm_1500_GratingCalData.wdf'), ['660 nm']);
  assert.deepEqual(extractLaserLabelsFromText('Virsa_660_1500.lns'), ['660 nm']);
  assert.deepEqual(extractLaserLabelsFromText('405-2400 P1 HiRes'), ['405 nm']);
  assert.deepEqual(extractLaserLabelsFromText('random_notes.txt'), []);
});

test('filterExplorerFiles filters multi-system WDF, REG, CAL, and LNS files by type, laser, and search query', () => {
  const wdf660Raw = fs.readFileSync(
    path.resolve('public/assets/aistudio/660nm_1500_GratingCalData.wdf_27ab3b39.txt'),
  );
  const wdf405Raw = fs.readFileSync(
    path.resolve('public/assets/aistudio/405nm_2400_GratingCalData_b178f2fe.txt'),
  );
  const cal660Text = fs.readFileSync(
    path.resolve('public/assets/aistudio/660nm_1500_CalInfo_92c2f7b8.txt'),
    'utf8',
  );
  const lns660Text = fs.readFileSync(
    path.resolve('public/assets/aistudio/Virsa_660_1500.lns_246e0cce.txt'),
    'utf8',
  );
  const regRaw = fs.readFileSync(
    path.resolve('public/assets/aistudio/AJ4F17_20250813_sys_47160748.txt'),
  );

  const wdf660 = parseWdf(
    wdf660Raw.buffer.slice(wdf660Raw.byteOffset, wdf660Raw.byteOffset + wdf660Raw.byteLength),
  );
  const wdf405 = parseWdf(
    wdf405Raw.buffer.slice(wdf405Raw.byteOffset, wdf405Raw.byteOffset + wdf405Raw.byteLength),
  );
  const parsedReg = parseRegistry(new Uint8Array(regRaw));

  const samples: LoadedSample[] = [
    {
      id: 'wdf-660',
      fileName: '660nm_1500_GratingCalData.wdf',
      folderName: 'SystemA',
      sourceLabel: 'SystemA/660nm_1500_GratingCalData.wdf',
      bytes: new Uint8Array(wdf660Raw),
      wdf: wdf660,
      visible: true,
      color: '#2563eb',
    },
    {
      id: 'wdf-405',
      fileName: '405nm_2400_GratingCalData.wdf',
      folderName: 'SystemB',
      sourceLabel: 'SystemB/405nm_2400_GratingCalData.wdf',
      bytes: new Uint8Array(wdf405Raw),
      wdf: wdf405,
      visible: false,
      color: '#ea580c',
    },
  ];
  const registryFiles: LoadedRegistryFile[] = [
    {
      id: 'reg-1',
      fileName: 'AJ4F17_20250813_sys.rrg',
      folderName: 'SystemA',
      sourceLabel: 'SystemA/AJ4F17_20250813_sys.rrg',
      bytes: new Uint8Array(regRaw),
      parsed: parsedReg,
      summary: summarizeRegistry(parsedReg),
    },
  ];
  const calInfoFiles: LoadedCalInfoFile[] = [
    {
      id: 'cal-660',
      fileName: '660nm_1500_CalInfo.txt',
      folderName: 'SystemA',
      sourceLabel: 'SystemA/660nm_1500_CalInfo.txt',
      calInfo: parseGratingCalInfo(cal660Text, '660nm_1500_CalInfo.txt'),
    },
  ];
  const calLinesFiles: LoadedCalibrationLinesFile[] = [
    {
      id: 'lns-660',
      fileName: 'Virsa_660_1500.lns',
      folderName: 'SystemA',
      sourceLabel: 'SystemA/Virsa_660_1500.lns',
      linesFile: parseCalibrationLines(lns660Text, 'Virsa_660_1500.lns'),
    },
  ];

  const imageFiles = [
    {
      id: 'img-1',
      fileName: '660nm_BeamSpot.bmp',
      folderName: 'SystemA',
      sourceLabel: 'SystemA/660nm_BeamSpot.bmp',
      format: 'BMP' as const,
      mimeType: 'image/bmp' as const,
      byteLength: 921_654,
      width: 640,
      height: 480,
      bitDepth: 24,
      objectUrl: 'blob:test-bmp',
    },
    {
      id: 'img-2',
      fileName: 'WhiteLight_Objective.jpg',
      folderName: 'SystemB',
      sourceLabel: 'SystemB/WhiteLight_Objective.jpg',
      format: 'JPEG' as const,
      mimeType: 'image/jpeg' as const,
      byteLength: 145_200,
      width: 1280,
      height: 960,
      bitDepth: 24,
      objectUrl: 'blob:test-jpg',
    },
  ];

  const input = { samples, registryFiles, calInfoFiles, calLinesFiles, imageFiles };

  const availableLasers = collectAvailableExplorerLasers(input);
  assert.ok(availableLasers.includes('405 nm'));
  assert.ok(availableLasers.includes('660 nm'));
  assert.ok(availableLasers.includes('785 nm'));

  // Filter by laser = 660 nm -> keeps 660 WDF, 660 CalInfo, 660 LNS, 660 BMP, excludes 405 WDF & WhiteLight JPG
  const only660 = filterExplorerFiles(input, { query: '', fileType: 'all', laser: '660 nm' });
  assert.equal(only660.isFilterActive, true);
  assert.deepEqual(
    only660.samples.map((s) => s.id),
    ['wdf-660'],
  );
  assert.deepEqual(
    only660.calInfoFiles.map((c) => c.id),
    ['cal-660'],
  );
  assert.deepEqual(
    only660.calLinesFiles.map((l) => l.id),
    ['lns-660'],
  );
  assert.deepEqual(
    only660.imageFiles.map((i) => i.id),
    ['img-1'],
  );

  // Filter by fileType = 'cal' -> returns only CalInfo
  const onlyCal = filterExplorerFiles(input, { query: '', fileType: 'cal', laser: 'all' });
  assert.equal(onlyCal.samples.length, 0);
  assert.equal(onlyCal.registryFiles.length, 0);
  assert.equal(onlyCal.calInfoFiles.length, 1);
  assert.equal(onlyCal.calLinesFiles.length, 0);
  assert.equal(onlyCal.imageFiles.length, 0);

  // Filter by fileType = 'img' -> returns only images
  const onlyImg = filterExplorerFiles(input, { query: '', fileType: 'img', laser: 'all' });
  assert.equal(onlyImg.samples.length, 0);
  assert.deepEqual(
    onlyImg.imageFiles.map((i) => i.id),
    ['img-1', 'img-2'],
  );

  // Query by format or filename
  const byImgQuery = filterExplorerFiles(input, { query: 'systemb jpeg', fileType: 'all', laser: 'all' });
  assert.deepEqual(
    byImgQuery.imageFiles.map((i) => i.id),
    ['img-2'],
  );

  // Multi-token query matches folder + serial/grating
  const byQuery = filterExplorerFiles(input, { query: 'systemb 2400', fileType: 'all', laser: 'all' });
  assert.deepEqual(
    byQuery.samples.map((s) => s.id),
    ['wdf-405'],
  );
  assert.equal(byQuery.totalMatched, 1);
});
