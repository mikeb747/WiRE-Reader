export type SupportedImageFormat = 'BMP' | 'JPEG' | 'PNG';
export type SupportedImageMimeType = 'image/bmp' | 'image/jpeg' | 'image/png';

export interface LoadedImageFile {
  id: string;
  fileName: string;
  folderName: string | null;
  sourceLabel: string;
  format: SupportedImageFormat;
  mimeType: SupportedImageMimeType;
  byteLength: number;
  width: number | null;
  height: number | null;
  bitDepth: number | null;
  objectUrl: string;
}

export interface DetectedImageType {
  format: SupportedImageFormat;
  mimeType: SupportedImageMimeType;
}

export interface ImageHeaderInfo extends DetectedImageType {
  width: number | null;
  height: number | null;
  bitDepth: number | null;
}

const BMP_EXTENSION_RE = /\.bmp$/i;
const JPEG_EXTENSION_RE = /\.jpe?g$/i;
const PNG_EXTENSION_RE = /\.png$/i;

export function getImageTypeFromFileName(fileName: string): DetectedImageType | null {
  if (BMP_EXTENSION_RE.test(fileName)) {
    return { format: 'BMP', mimeType: 'image/bmp' };
  }
  if (JPEG_EXTENSION_RE.test(fileName)) {
    return { format: 'JPEG', mimeType: 'image/jpeg' };
  }
  if (PNG_EXTENSION_RE.test(fileName)) {
    return { format: 'PNG', mimeType: 'image/png' };
  }
  return null;
}

export function isSupportedImageFileName(fileName: string): boolean {
  return getImageTypeFromFileName(fileName) !== null;
}

export function detectImageTypeFromBytes(bytes: Uint8Array): DetectedImageType | null {
  // BMP signature: ASCII "BM" (0x42, 0x4D) + at least 14-byte file header
  if (bytes.length >= 14 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return { format: 'BMP', mimeType: 'image/bmp' };
  }
  // JPEG SOI + marker prefix: 0xFF 0xD8 0xFF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { format: 'JPEG', mimeType: 'image/jpeg' };
  }
  // PNG 8-byte signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { format: 'PNG', mimeType: 'image/png' };
  }
  return null;
}

export function detectSupportedImage(
  bytes: Uint8Array,
  fileName?: string,
): DetectedImageType | null {
  const byBytes = detectImageTypeFromBytes(bytes);
  if (byBytes) return byBytes;
  if (fileName) {
    return getImageTypeFromFileName(fileName);
  }
  return null;
}

export function parseBmpDimensions(
  bytes: Uint8Array,
): { width: number | null; height: number | null; bitDepth: number | null } {
  if (bytes.length < 26 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) {
    return { width: null, height: null, bitDepth: null };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dibHeaderSize = view.getUint32(14, true);

  // BITMAPCOREHEADER (OS/2 1.x): 12 bytes, uint16 width/height/bpp
  if (dibHeaderSize === 12 && bytes.length >= 26) {
    const width = view.getUint16(18, true);
    const height = view.getUint16(20, true);
    const bitDepth = view.getUint16(24, true);
    return {
      width: width > 0 ? width : null,
      height: height > 0 ? height : null,
      bitDepth: bitDepth > 0 ? bitDepth : null,
    };
  }

  // BITMAPINFOHEADER (40+) / BITMAPV4 / BITMAPV5: int32 width/height, uint16 bpp at offset 28
  if (dibHeaderSize >= 40 && bytes.length >= 30) {
    const rawWidth = view.getInt32(18, true);
    const rawHeight = view.getInt32(22, true);
    const bitDepth = view.getUint16(28, true);
    const width = Math.abs(rawWidth);
    const height = Math.abs(rawHeight);
    return {
      width: width > 0 ? width : null,
      height: height > 0 ? height : null,
      bitDepth: bitDepth > 0 ? bitDepth : null,
    };
  }

  return { width: null, height: null, bitDepth: null };
}

function isJpegSofMarker(marker: number): boolean {
  // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15 (excludes DHT=0xC4, JPG=0xC8, DAC=0xCC)
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 &&
    marker !== 0xc8 &&
    marker !== 0xcc
  );
}

export function parseJpegDimensions(
  bytes: Uint8Array,
): { width: number | null; height: number | null; bitDepth: number | null } {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { width: null, height: null, bitDepth: null };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;

  while (offset + 1 < bytes.length) {
    // Advance to next 0xFF marker prefix
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    // Skip fill bytes (0xFF padding)
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) break;

    const marker = bytes[offset];
    offset += 1;

    // Standalone markers without length field
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      if (marker === 0xd9) break; // EOI
      continue;
    }

    // SOS (Start of Scan): compressed entropy-coded data follows; no SOF after this
    if (marker === 0xda) break;

    if (offset + 2 > bytes.length) break;
    const segmentLength = view.getUint16(offset, false);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) break;

    if (isJpegSofMarker(marker) && segmentLength >= 8) {
      const precision = bytes[offset + 2];
      const height = view.getUint16(offset + 3, false);
      const width = view.getUint16(offset + 5, false);
      const components = bytes[offset + 7];
      const bitDepth = precision > 0 && components > 0 ? precision * components : null;
      return {
        width: width > 0 ? width : null,
        height: height > 0 ? height : null,
        bitDepth,
      };
    }

    offset += segmentLength;
  }

  return { width: null, height: null, bitDepth: null };
}

export function parsePngDimensions(
  bytes: Uint8Array,
): { width: number | null; height: number | null; bitDepth: number | null } {
  if (
    bytes.length < 26 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return { width: null, height: null, bitDepth: null };
  }

  // First chunk at offset 12..15 must be ASCII 'IHDR'
  if (
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return { width: null, height: null, bitDepth: null };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  const bitDepthPerChannel = bytes[24];
  const colorType = bytes[25];

  let bitDepth: number | null = null;
  if (bitDepthPerChannel > 0) {
    switch (colorType) {
      case 0: // Grayscale
      case 3: // Indexed palette
        bitDepth = bitDepthPerChannel;
        break;
      case 2: // Truecolor RGB
        bitDepth = bitDepthPerChannel * 3;
        break;
      case 4: // Grayscale + Alpha
        bitDepth = bitDepthPerChannel * 2;
        break;
      case 6: // Truecolor RGBA
        bitDepth = bitDepthPerChannel * 4;
        break;
      default:
        bitDepth = bitDepthPerChannel;
    }
  }

  return {
    width: width > 0 ? width : null,
    height: height > 0 ? height : null,
    bitDepth,
  };
}

export function parseImageHeader(bytes: Uint8Array, fileName?: string): ImageHeaderInfo | null {
  const detected = detectSupportedImage(bytes, fileName);
  if (!detected) return null;

  const dims =
    detected.format === 'BMP'
      ? parseBmpDimensions(bytes)
      : detected.format === 'PNG'
        ? parsePngDimensions(bytes)
        : parseJpegDimensions(bytes);

  return {
    ...detected,
    ...dims,
  };
}

export function formatImageByteSize(byteLength: number): string {
  if (!Number.isFinite(byteLength) || byteLength < 0) return '0 B';
  if (byteLength < 1024) return `${Math.round(byteLength)} B`;
  const kb = byteLength / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb < 10 ? 2 : 1)} MB`;
}
