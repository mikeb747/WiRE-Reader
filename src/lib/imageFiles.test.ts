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

function buildMinimalPngHeader(
  width: number,
  height: number,
  bitDepthPerChannel = 8,
  colorType = 6,
): Uint8Array {
  const buf = new Uint8Array(33);
  // 8-byte PNG signature
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(buf.buffer);
  view.setUint32(8, 13, false); // IHDR length
  buf.set([0x49, 0x48, 0x44, 0x52], 12); // 'IHDR'
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  buf[24] = bitDepthPerChannel;
  buf[25] = colorType;
  return buf;
}

describe('imageFiles', () => {
  it('recognizes .bmp, .jpg, .jpeg, and .png extensions case-insensitively', () => {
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
    assert.deepEqual(getImageTypeFromFileName('diagram.PNG'), {
      format: 'PNG',
      mimeType: 'image/png',
    });
    assert.equal(isSupportedImageFileName('diagram.png'), true);
    assert.equal(isSupportedImageFileName('spectrum.wdf'), false);
    assert.equal(isSupportedImageFileName('animation.gif'), false);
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

  it('parses PNG dimensions and color depth from IHDR chunk', () => {
    const pngRgba = buildMinimalPngHeader(1920, 1080, 8, 6);
    assert.deepEqual(detectImageTypeFromBytes(pngRgba), {
      format: 'PNG',
      mimeType: 'image/png',
    });
    assert.deepEqual(parseImageHeader(pngRgba, 'camera_snapshot.png'), {
      format: 'PNG',
      mimeType: 'image/png',
      width: 1920,
      height: 1080,
      bitDepth: 32,
    });

    const pngRgb = buildMinimalPngHeader(800, 600, 8, 2);
    assert.deepEqual(parseImageHeader(pngRgb), {
      format: 'PNG',
      mimeType: 'image/png',
      width: 800,
      height: 600,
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
