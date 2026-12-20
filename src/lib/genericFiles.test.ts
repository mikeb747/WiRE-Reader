import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildLoadedTextFile,
  buildLoadedUnparsedFile,
  decodeGenericTextBytes,
  extractFileExtension,
  extractHttpUrls,
  isViewableTextFileName,
  normalizeTextLines,
  tokenizeTextWithUrls,
} from './genericFiles';

describe('genericFiles helpers', () => {
  it('extracts uppercase extensions and identifies viewable text file names', () => {
    assert.equal(extractFileExtension('CountryTarget.txt'), 'TXT');
    assert.equal(extractFileExtension('VIRSA Minor Deviation Record.xml.xlsm'), 'XLSM');
    assert.equal(extractFileExtension('README'), 'FILE');

    assert.equal(isViewableTextFileName('CountryTarget.txt'), true);
    assert.equal(isViewableTextFileName('notes.LOG'), true);
    assert.equal(isViewableTextFileName('532nm_2400_C.xlsm'), false);
    assert.equal(isViewableTextFileName('report.pdf'), false);
  });

  it('decodes UTF-8, UTF-8 BOM, and UTF-16LE BOM text bytes accurately', () => {
    const utf8 = new TextEncoder().encode('Hello Renishaw\r\n');
    assert.equal(decodeGenericTextBytes(utf8), 'Hello Renishaw\r\n');

    const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]);
    assert.equal(decodeGenericTextBytes(utf8Bom), 'Hello Renishaw\r\n');

    // UTF-16LE BOM + "Hi"
    const utf16le = new Uint8Array([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00]);
    assert.equal(decodeGenericTextBytes(utf16le), 'Hi');
  });

  it('tokenizes HTTP(S) URLs safely and strips trailing punctuation', () => {
    const tokens = tokenizeTextWithUrls(
      'See https://renishawplc.sharepoint.com/sites/SPDID/EMEA/Germany, or (https://example.com/a(1)).',
    );
    const urls = tokens.filter((t) => t.type === 'url').map((t) => t.value);
    assert.deepEqual(urls, [
      'https://renishawplc.sharepoint.com/sites/SPDID/EMEA/Germany',
      'https://example.com/a(1)',
    ]);

    // Non-http schemes are never tokenized as clickable URLs
    const jsTokens = tokenizeTextWithUrls('javascript:alert(1) ftp://example.com');
    assert.equal(jsTokens.some((t) => t.type === 'url'), false);
  });

  it('parses the attached CountryTarget.txt fixture cleanly with extracted SharePoint URL', () => {
    const fixturePath = path.resolve(
      process.cwd(),
      'public/assets/aistudio/CountryTarget_779ce1c3.txt',
    );
    const bytes = new Uint8Array(fs.readFileSync(fixturePath));
    const loaded = buildLoadedTextFile({
      id: 'txt-1',
      fileName: 'CountryTarget.txt',
      folderName: 'C3EX03_VIRSA1025-04_GMBH DEMO',
      sourceLabel: 'C3EX03_VIRSA1025-04_GMBH DEMO/CountryTarget.txt',
      bytes,
    });

    assert.equal(loaded.kind, 'text');
    assert.equal(loaded.extension, 'TXT');
    assert.equal(loaded.lineCount, 1);
    assert.deepEqual(loaded.extractedUrls, [
      'https://renishawplc.sharepoint.com/sites/SPDID/EMEA/Germany',
    ]);
    assert.deepEqual(normalizeTextLines(loaded.textContent ?? ''), [
      'https://renishawplc.sharepoint.com/sites/SPDID/EMEA/Germany',
    ]);
    assert.deepEqual(extractHttpUrls(loaded.textContent ?? ''), [
      'https://renishawplc.sharepoint.com/sites/SPDID/EMEA/Germany',
    ]);
  });

  it('builds unparsed file descriptors for unsupported formats like .xlsm', () => {
    const xlsm = buildLoadedUnparsedFile({
      id: 'other-1',
      fileName: '532nm_2400_C.xlsm',
      folderName: 'C3EX03_VIRSA1025-04_GMBH DEMO/Internal data/Digital Test Sheets',
      sourceLabel: 'C3EX03_VIRSA1025-04_GMBH DEMO/Internal data/Digital Test Sheets/532nm_2400_C.xlsm',
      byteLength: 245760,
    });
    assert.equal(xlsm.kind, 'unparsed');
    assert.equal(xlsm.extension, 'XLSM');
    assert.equal(xlsm.textContent, null);
    assert.equal(xlsm.lineCount, 0);
    assert.deepEqual(xlsm.extractedUrls, []);
  });
});
