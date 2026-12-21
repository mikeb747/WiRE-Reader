import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LoadedSample } from '../components/Sidebar';
import type { LoadedImageFile } from './imageFiles';
import {
  buildExplorerTree,
  collectVisibleTreeSampleIds,
  isFolderNodeExpanded,
  isFolderOrDescendant,
  normalizeFolderPath,
} from './explorerTree.ts';

function fakeSample(id: string, folderName: string | null, visible = false): LoadedSample {
  return {
    id,
    fileName: `${id}.wdf`,
    folderName,
    sourceLabel: folderName ? `${folderName}/${id}.wdf` : `${id}.wdf`,
    bytes: new Uint8Array(0),
    wdf: {} as LoadedSample['wdf'],
    visible,
    color: '#2563eb',
  };
}

function fakeImage(id: string, folderName: string | null): LoadedImageFile {
  return {
    id,
    fileName: `${id}.jpg`,
    folderName,
    sourceLabel: folderName ? `${folderName}/${id}.jpg` : `${id}.jpg`,
    format: 'JPEG',
    mimeType: 'image/jpeg',
    byteLength: 1024,
    width: 640,
    height: 480,
    bitDepth: 24,
    objectUrl: `blob:${id}`,
  };
}

describe('explorerTree', () => {
  it('builds a nested single-segment folder tree with folder-only parents expanded and file-holding folders collapsed', () => {
    const root = 'C3EX03_VIRSA1025-04_GMBH DEMO';
    const tree = buildExplorerTree({
      samples: [
        fakeSample('s532', `${root}/Customer data/532 nm_532 grating`, true),
        fakeSample('s785', `${root}/Customer data/785 nm_785 grating`, false),
        fakeSample('extra', `${root}/Internal data/Extra Data`, false),
      ],
      registryFiles: [],
      calInfoFiles: [],
      calLinesFiles: [],
      imageFiles: [fakeImage('pic1', `${root}/Customer data/System Pictures`)],
    });

    assert.equal(tree.rootFolders.length, 1);
    const sysNode = tree.rootFolders[0];
    assert.equal(sysNode.name, root);
    assert.equal(sysNode.fullPath, root);
    assert.equal(sysNode.hasDirectFiles, false);
    assert.equal(sysNode.defaultExpanded, true);
    assert.equal(sysNode.totalSamples, 3);
    assert.equal(sysNode.visibleSamples, 1);
    assert.equal(sysNode.totalImages, 1);
    assert.equal(sysNode.totalFileCount, 4);

    assert.deepEqual(
      sysNode.subfolders.map((f) => f.name),
      ['Customer data', 'Internal data'],
    );

    const customer = sysNode.subfolders[0];
    assert.equal(customer.fullPath, `${root}/Customer data`);
    assert.equal(customer.defaultExpanded, true);
    assert.equal(customer.hasDirectFiles, false);
    assert.deepEqual(
      customer.subfolders.map((f) => ({
        name: f.name,
        defaultExpanded: f.defaultExpanded,
        hasDirectFiles: f.hasDirectFiles,
      })),
      [
        { name: '532 nm_532 grating', defaultExpanded: false, hasDirectFiles: true },
        { name: '785 nm_785 grating', defaultExpanded: false, hasDirectFiles: true },
        { name: 'System Pictures', defaultExpanded: false, hasDirectFiles: true },
      ],
    );

    const internal = sysNode.subfolders[1];
    assert.equal(internal.defaultExpanded, true);
    assert.equal(internal.subfolders[0].name, 'Extra Data');
    assert.equal(internal.subfolders[0].defaultExpanded, false);
  });

  it('keeps parent folders with subfolders expanded even when they also hold direct files like CountryTarget.txt', () => {
    const tree = buildExplorerTree({
      samples: [
        fakeSample('rootFile', 'SystemA'),
        fakeSample('nestedFile', 'SystemA/Subfolder'),
      ],
      registryFiles: [],
      calInfoFiles: [],
      calLinesFiles: [],
      imageFiles: [],
      genericFiles: [
        {
          id: 'txt-1',
          fileName: 'CountryTarget.txt',
          folderName: 'SystemA',
          sourceLabel: 'SystemA/CountryTarget.txt',
          extension: 'TXT',
          kind: 'text',
          byteLength: 61,
          textContent: 'https://renishawplc.sharepoint.com/sites/SPDID/EMEA/Germany\r\n',
          lineCount: 1,
          extractedUrls: ['https://renishawplc.sharepoint.com/sites/SPDID/EMEA/Germany'],
        },
        {
          id: 'xlsm-1',
          fileName: '532nm_2400_C.xlsm',
          folderName: 'SystemA/Digital Test Sheets',
          sourceLabel: 'SystemA/Digital Test Sheets/532nm_2400_C.xlsm',
          extension: 'XLSM',
          kind: 'unparsed',
          byteLength: 102400,
          textContent: null,
          lineCount: 0,
          extractedUrls: [],
        },
      ],
    });

    const sysA = tree.rootFolders[0];
    assert.equal(sysA.hasDirectFiles, true);
    assert.equal(sysA.defaultExpanded, true);
    assert.equal(sysA.totalSamples, 2);
    assert.equal(sysA.totalTextFiles, 1);
    assert.equal(sysA.totalOtherFiles, 1);
    assert.equal(sysA.totalFileCount, 4);

    // Leaf folder holding only an unparsed .xlsm starts collapsed
    const testSheets = sysA.subfolders.find((f) => f.name === 'Digital Test Sheets');
    assert.ok(testSheets);
    assert.equal(testSheets.defaultExpanded, false);
    assert.equal(testSheets.totalOtherFiles, 1);
  });

  it('respects explicit user expansion overrides and forceExpandAll', () => {
    const tree = buildExplorerTree({
      samples: [
        fakeSample('standalone', null),
        fakeSample('a', 'Root/Parent/LeafA'),
        fakeSample('b', 'Root/Parent/LeafB'),
      ],
      registryFiles: [],
      calInfoFiles: [],
      calLinesFiles: [],
      imageFiles: [],
    });

    // Initially LeafA and LeafB are collapsed so only standalone sample is visible
    assert.deepEqual(collectVisibleTreeSampleIds(tree, {}, false), ['standalone']);

    // Expanding LeafA reveals 'a'
    assert.deepEqual(
      collectVisibleTreeSampleIds(tree, { 'Root/Parent/LeafA': true }, false),
      ['standalone', 'a'],
    );

    // Collapsing Parent hides its children even if LeafA is overridden true
    assert.deepEqual(
      collectVisibleTreeSampleIds(
        tree,
        { 'Root/Parent': false, 'Root/Parent/LeafA': true },
        false,
      ),
      ['standalone'],
    );

    // Force expand (e.g. active search filter) reveals everything
    assert.deepEqual(collectVisibleTreeSampleIds(tree, { Root: false }, true), [
      'standalone',
      'a',
      'b',
    ]);

    assert.equal(isFolderNodeExpanded(tree.rootFolders[0], { Root: false }, false), false);
    assert.equal(isFolderNodeExpanded(tree.rootFolders[0], { Root: false }, true), true);
  });

  it('matches exact folder paths and descendants cleanly without prefix false positives', () => {
    assert.equal(normalizeFolderPath('\\Root\\Customer data/'), 'Root/Customer data');
    assert.equal(isFolderOrDescendant('Root/Customer data', 'Root'), true);
    assert.equal(isFolderOrDescendant('Root/Customer data/532 nm', 'Root/Customer data'), true);
    assert.equal(isFolderOrDescendant('Root/Customer data', 'Root/Customer data'), true);
    assert.equal(isFolderOrDescendant('Root/Customer data 2', 'Root/Customer data'), false);
    assert.equal(isFolderOrDescendant(null, 'Root'), false);
  });

  it('tracks directFileCount excluding subfolders and sorts Latest .rrg files to the top', () => {
    const fakeReg = (id: string, fileName: string, folderName: string, lastModified: number) => ({
      id,
      fileName,
      folderName,
      sourceLabel: `${folderName}/${fileName}`,
      bytes: new Uint8Array(0),
      parsed: {} as never,
      summary: {} as never,
      lastModified,
    });

    const tree = buildExplorerTree({
      samples: [fakeSample('s1', 'Root/Customer data/532 nm')],
      registryFiles: [
        fakeReg('r07', 'C3EX03_20260107_sys.rrg', 'Root/Customer data/Reg Backup', new Date(2026, 0, 7).getTime()),
        fakeReg('r28', 'C3EX03_20260128_sys.rrg', 'Root/Customer data/Reg Backup', new Date(2026, 0, 28).getTime()),
        fakeReg('r13', 'C3EX03_20260113_sys.rrg', 'Root/Customer data/Reg Backup', new Date(2026, 0, 13).getTime()),
      ],
      calInfoFiles: [],
      calLinesFiles: [],
      imageFiles: [],
    });

    const root = tree.rootFolders[0];
    assert.equal(root.directFileCount, 0);
    assert.equal(root.totalFileCount, 4);

    const customer = root.subfolders[0];
    assert.equal(customer.directFileCount, 0);

    const regBackup = customer.subfolders.find((f) => f.name === 'Reg Backup');
    assert.ok(regBackup);
    assert.equal(regBackup.directFileCount, 3);
    assert.deepEqual(
      regBackup.registries.map((r) => r.id),
      ['r28', 'r13', 'r07'],
    );
  });
});

