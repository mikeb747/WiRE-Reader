import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findMostRecentRrgIds,
  formatRrgModifiedDate,
  parseRrgBackupMeta,
  sortRegistryFilesForExplorer,
} from './registryBackup';

test('parseRrgBackupMeta parses <Serial>_YYYYMMDD_sys.rrg, _usr.rrg, and _use.rrg filenames', () => {
  const sys = parseRrgBackupMeta('AJ4F17_20250813_sys.rrg');
  assert.deepEqual(sys, {
    serialNumber: 'AJ4F17',
    dateStamp: 20250813,
    dateFormatted: '2025-08-13',
    kind: 'sys',
  });

  const usr = parseRrgBackupMeta('G42K00_20261019_usr.rrg');
  assert.deepEqual(usr, {
    serialNumber: 'G42K00',
    dateStamp: 20261019,
    dateFormatted: '2026-10-19',
    kind: 'usr',
  });

  const use = parseRrgBackupMeta('AJ4F17_20260407_use.RRG');
  assert.deepEqual(use, {
    serialNumber: 'AJ4F17',
    dateStamp: 20260407,
    dateFormatted: '2026-04-07',
    kind: 'usr',
  });

  // Plain .reg files and invalid calendar dates are ignored
  assert.equal(parseRrgBackupMeta('ANJ351_AGENZIA_inVia.reg'), null);
  assert.equal(parseRrgBackupMeta('AJ4F17_20251345_sys.rrg'), null);
});

test('findMostRecentRrgIds highlights the newest sys and usr backups per folder independently', () => {
  const files = [
    { id: 'f1', fileName: 'AJ4F17_20240110_sys.rrg', folderName: 'SystemA/Backups' },
    { id: 'f2', fileName: 'AJ4F17_20250813_sys.rrg', folderName: 'SystemA/Backups' },
    { id: 'f3', fileName: 'AJ4F17_20250305_sys.rrg', folderName: 'SystemA/Backups' },
    { id: 'f4', fileName: 'AJ4F17_20240110_usr.rrg', folderName: 'SystemA/Backups' },
    { id: 'f5', fileName: 'AJ4F17_20250813_usr.rrg', folderName: 'SystemA/Backups' },
    // Different folder with older latest backup
    { id: 'f6', fileName: 'AJ4F17_20231101_sys.rrg', folderName: 'SystemA/Archive' },
    { id: 'f7', fileName: 'AJ4F17_20240220_sys.rrg', folderName: 'SystemA/Archive' },
  ];

  const winners = findMostRecentRrgIds(files);
  assert.equal(winners.has('f1'), false);
  assert.equal(winners.has('f2'), true);
  assert.equal(winners.has('f3'), false);
  assert.equal(winners.has('f4'), false);
  assert.equal(winners.has('f5'), true);
  assert.equal(winners.has('f6'), false);
  assert.equal(winners.has('f7'), true);
});

test('findMostRecentRrgIds supports undated .rrg files using lastModified', () => {
  const older = new Date(2026, 0, 7, 10, 0).getTime();
  const newer = new Date(2026, 0, 28, 15, 30).getTime();
  const files = [
    { id: 'u1', fileName: 'backup_old.rrg', folderName: 'Reg Backup', lastModified: older },
    { id: 'u2', fileName: 'backup_new.rrg', folderName: 'Reg Backup', lastModified: newer },
  ];

  const winners = findMostRecentRrgIds(files);
  assert.equal(winners.has('u1'), false);
  assert.equal(winners.has('u2'), true);
});

test('formatRrgModifiedDate formats timestamp with or without time and ignores .reg files', () => {
  const ts = new Date(2026, 0, 28, 14, 5).getTime();
  assert.equal(
    formatRrgModifiedDate({ fileName: 'C3EX03_20260128_sys.rrg', lastModified: ts, lastModifiedHasTime: true }),
    '2026-01-28 14:05',
  );
  assert.equal(
    formatRrgModifiedDate({ fileName: 'C3EX03_20260128_sys.rrg', lastModified: ts, lastModifiedHasTime: false }),
    '2026-01-28',
  );
  assert.equal(
    formatRrgModifiedDate({ fileName: 'C3EX03_20260128_sys.rrg', lastModified: null }),
    '2026-01-28',
  );
  assert.equal(
    formatRrgModifiedDate({ fileName: 'system.reg', lastModified: ts, lastModifiedHasTime: true }),
    null,
  );
});

test('sortRegistryFilesForExplorer places Latest .rrg files at the top, newest to oldest', () => {
  const files = [
    { id: 's07', fileName: 'C3EX03_20260107_sys.rrg', folderName: 'Reg Backup', lastModified: new Date(2026, 0, 7).getTime() },
    { id: 'u07', fileName: 'C3EX03_20260107_usr.rrg', folderName: 'Reg Backup', lastModified: new Date(2026, 0, 7).getTime() },
    { id: 's13', fileName: 'C3EX03_20260113_sys.rrg', folderName: 'Reg Backup', lastModified: new Date(2026, 0, 13).getTime() },
    { id: 'u13', fileName: 'C3EX03_20260113_usr.rrg', folderName: 'Reg Backup', lastModified: new Date(2026, 0, 13).getTime() },
    { id: 's28', fileName: 'C3EX03_20260128_sys.rrg', folderName: 'Reg Backup', lastModified: new Date(2026, 0, 28).getTime() },
    { id: 'u28', fileName: 'C3EX03_20260128_usr.rrg', folderName: 'Reg Backup', lastModified: new Date(2026, 0, 28).getTime() },
    { id: 'reg1', fileName: 'legacy.reg', folderName: 'Reg Backup', lastModified: new Date(2026, 1, 1).getTime() },
  ];

  const sorted = sortRegistryFilesForExplorer(files);
  assert.deepEqual(
    sorted.map((f) => f.id),
    ['s28', 'u28', 's13', 'u13', 's07', 'u07', 'reg1'],
  );
});

