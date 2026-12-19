import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  detectImageTypeFromBytes,
  detectSupportedImage,
  formatImageByteSize,
  getImageTypeFromFileName,
  isSupportedImageFileName,
  parseImageHeader,
} from './imageFiles.ts';

function buildMinimalBmp(width: number, height: number, bpp = 24): Uint8Array {
  const buf = new Uint8Array(54);
  const view = new DataView(buf.buffer);
  buf[0] = 0x42; // 'B'
  buf[1] = 0x4d; // 'M'
  view.setUint32(2, 54, true); // file size
  view.setUint32(10, 54, true); // pixel data offset
  view.setUint32(14, 40, true); // BITMAPINFOHEADER
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true); // planes
  view.setUint16(28, bpp, true);
  return buf;
}

function buildMinimalJpegHeader(width: number, height: number, components = 3): Uint8Array {
  // SOI + APP0 (16 bytes) + SOF0 (11 bytes) + EOI
  const bytes = [
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x10, // APP0, length 16
    0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, // SOF0, length 11
    0x08, // 8-bit sample precision
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    components,
    0x01, 0x11, 0x00,
    0xff, 0xd9, // EOI
  ];
  return new Uint8Array(bytes);
}

describe('imageFiles', () => {
  it('recognizes .bmp, .jpg, and .jpeg extensions case-insensitively', () => {
    assert.deepEqual(getImageTypeFromFileName('capture.bmp'), {
      format: 'BMP',
      mimeType: 'image/bmp',
    });
    assert.deepEqual(getImageTypeFromFileName('Microscope_01.JPG'), {
      format: 'JPEG',
      mimeType: 'image/jpeg',
    });
    assert.deepEqual(getImageTypeFromFileName('white_light.JPEG'), {
      format: 'JPEG',
      mimeType: 'image/jpeg',
    });
    assert.equal(isSupportedImageFileName('spectrum.wdf'), false);
    assert.equal(isSupportedImageFileName('diagram.png'), false);
  });

  it('parses standard bottom-up and top-down BMP headers', () => {
    const bmp = buildMinimalBmp(640, 480, 24);
    const info = parseImageHeader(bmp, 'camera.bmp');
    assert.deepEqual(info, {
      format: 'BMP',
      mimeType: 'image/bmp',
      width: 640,
      height: 480,
      bitDepth: 24,
    });

    // Top-down BMPs store negative height in BITMAPINFOHEADER
    const topDown = buildMinimalBmp(1280, -720, 32);
    const topDownInfo = parseImageHeader(topDown);
    assert.deepEqual(topDownInfo, {
      format: 'BMP',
      mimeType: 'image/bmp',
      width: 1280,
      height: 720,
      bitDepth: 32,
    });
  });

  it('parses JPEG dimensions and color depth from SOF0 segment', () => {
    const jpeg = buildMinimalJpegHeader(1024, 768, 3);
    assert.deepEqual(detectImageTypeFromBytes(jpeg), {
      format: 'JPEG',
      mimeType: 'image/jpeg',
    });
    const info = parseImageHeader(jpeg, 'whitelight.jpg');
    assert.deepEqual(info, {
      format: 'JPEG',
      mimeType: 'image/jpeg',
      width: 1024,
      height: 768,
      bitDepth: 24,
    });
  });

  it('rejects non-image binary buffers without supported extensions', () => {
    const wdfMagic = new Uint8Array([0x57, 0x44, 0x46, 0x31, 0x00, 0x00, 0x00, 0x00]);
    assert.equal(detectSupportedImage(wdfMagic, 'sample.wdf'), null);
    assert.equal(parseImageHeader(wdfMagic, 'notes.txt'), null);
  });

  it('formats byte sizes cleanly', () => {
    assert.equal(formatImageByteSize(512), '512 B');
    assert.equal(formatImageByteSize(2048), '2.0 KB');
    assert.equal(formatImageByteSize(153_600), '150 KB');
    assert.equal(formatImageByteSize(2_621_440), '2.50 MB');
  });
});
