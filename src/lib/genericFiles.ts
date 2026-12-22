export type GenericFileKind = 'text' | 'unparsed';

export interface LoadedGenericFile {
  id: string;
  fileName: string;
  folderName: string | null;
  sourceLabel: string;
  /** Uppercase file extension without leading dot (e.g. "TXT", "XLSM", or "FILE"). */
  extension: string;
  kind: GenericFileKind;
  byteLength: number;
  /** Decoded text content when `kind === 'text'`, otherwise null. */
  textContent: string | null;
  /** True when a very large text file was truncated for responsive preview. */
  isTruncated?: boolean;
  lineCount: number;
  /** Validated http(s) URLs found in textContent (e.g. SharePoint links in CountryTarget.txt). */
  extractedUrls: string[];
  /** Optional Blob reference (for user-uploaded files) to support zero-copy downloads. */
  downloadBlob?: Blob;
  /** Optional URL (for bundled System/ files) to support lazy downloads without startup fetch. */
  downloadUrl?: string;
}

const VIEWABLE_TEXT_EXTENSIONS = new Set([
  'txt',
  'lns',
  'log',
  'md',
  'csv',
  'tsv',
  'ini',
  'cfg',
  'conf',
  'json',
  'xml',
  'yml',
  'yaml',
]);

/** Max bytes decoded into memory for inline text viewing (2 MiB). */
export const MAX_INLINE_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;

/**
 * Extract normalized uppercase extension badge (e.g. "CountryTarget.txt" -> "TXT",
 * "VIRSA Minor Deviation Record.xml.xlsm" -> "XLSM", "README" -> "FILE").
 */
export function extractFileExtension(fileName: string): string {
  const base = fileName.trim();
  const lastDot = base.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === base.length - 1) return 'FILE';
  const ext = base.slice(lastDot + 1).trim();
  if (!ext || ext.length > 10) return 'FILE';
  return ext.toUpperCase();
}

/**
 * Return true if the file name has a plain-text extension that can be quickly viewed in the app.
 */
export function isViewableTextFileName(fileName: string): boolean {
  const ext = extractFileExtension(fileName).toLowerCase();
  return VIEWABLE_TEXT_EXTENSIONS.has(ext);
}

/**
 * Decode raw text bytes supporting UTF-16LE BOM, UTF-16BE BOM, UTF-8 BOM, and plain UTF-8.
 */
export function decodeGenericTextBytes(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return '';

  // UTF-16LE BOM (FF FE)
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  // UTF-16BE BOM (FE FF)
  if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  // UTF-8 BOM (EF BB BF)
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }

  return new TextDecoder('utf-8').decode(bytes);
}

export interface TextLineToken {
  type: 'text' | 'url';
  value: string;
}

const URL_CANDIDATE_REGEX = /https?:\/\/[^\s<>"'`]+/gi;

function sanitizeUrlCandidate(raw: string): { url: string; trailing: string } {
  let url = raw;
  let trailing = '';
  // Strip common sentence-ending punctuation while preserving balanced parentheses in URLs
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (last === '.' || last === ',' || last === ';' || last === '!' || last === '?') {
      trailing = last + trailing;
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const openCount = (url.match(/\(/g) ?? []).length;
      const closeCount = (url.match(/\)/g) ?? []).length;
      if (closeCount > openCount) {
        trailing = last + trailing;
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return { url, trailing };
}

function isSafeHttpUrl(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Split a single line of text into plain text segments and validated HTTP(S) URL tokens
 * for safe React link rendering without raw HTML injection.
 */
export function tokenizeTextWithUrls(line: string): TextLineToken[] {
  if (!line) return [];
  const tokens: TextLineToken[] = [];
  URL_CANDIDATE_REGEX.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = URL_CANDIDATE_REGEX.exec(line)) !== null) {
    const matchStart = match.index;
    const rawMatch = match[0];
    if (matchStart > lastIndex) {
      tokens.push({ type: 'text', value: line.slice(lastIndex, matchStart) });
    }
    const { url, trailing } = sanitizeUrlCandidate(rawMatch);
    if (isSafeHttpUrl(url)) {
      tokens.push({ type: 'url', value: url });
      if (trailing) {
        tokens.push({ type: 'text', value: trailing });
      }
    } else {
      tokens.push({ type: 'text', value: rawMatch });
    }
    lastIndex = matchStart + rawMatch.length;
  }

  if (lastIndex < line.length) {
    tokens.push({ type: 'text', value: line.slice(lastIndex) });
  }

  return tokens;
}

/**
 * Extract unique validated HTTP(S) URLs from a text document in order of first appearance.
 */
export function extractHttpUrls(text: string): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const token of tokenizeTextWithUrls(text)) {
    if (token.type === 'url' && !seen.has(token.value)) {
      seen.add(token.value);
      urls.push(token.value);
    }
  }
  return urls;
}

/**
 * Normalize CRLF/CR line endings and count lines cleanly.
 */
export function normalizeTextLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  // Drop a single trailing newline so a 1-line file ending in \r\n reports 1 line, not 2
  const trimmedTrailing = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  if (!trimmedTrailing) return [];
  return trimmedTrailing.split('\n');
}

export function buildLoadedTextFile(params: {
  id: string;
  fileName: string;
  folderName: string | null;
  sourceLabel: string;
  bytes: Uint8Array;
  totalByteLength?: number;
  downloadBlob?: Blob;
  downloadUrl?: string;
}): LoadedGenericFile {
  const totalBytes = params.totalByteLength ?? params.bytes.byteLength;
  const isTruncated =
    params.bytes.byteLength > MAX_INLINE_TEXT_PREVIEW_BYTES ||
    totalBytes > MAX_INLINE_TEXT_PREVIEW_BYTES;
  const previewBytes =
    params.bytes.byteLength > MAX_INLINE_TEXT_PREVIEW_BYTES
      ? params.bytes.subarray(0, MAX_INLINE_TEXT_PREVIEW_BYTES)
      : params.bytes;
  const textContent = decodeGenericTextBytes(previewBytes);
  const lines = normalizeTextLines(textContent);

  return {
    id: params.id,
    fileName: params.fileName,
    folderName: params.folderName,
    sourceLabel: params.sourceLabel,
    extension: extractFileExtension(params.fileName),
    kind: 'text',
    byteLength: totalBytes,
    textContent,
    isTruncated,
    lineCount: lines.length,
    extractedUrls: extractHttpUrls(textContent),
    downloadBlob: params.downloadBlob,
    downloadUrl: params.downloadUrl,
  };
}

export function buildLoadedUnparsedFile(params: {
  id: string;
  fileName: string;
  folderName: string | null;
  sourceLabel: string;
  byteLength: number;
  downloadBlob?: Blob;
  downloadUrl?: string;
}): LoadedGenericFile {
  return {
    id: params.id,
    fileName: params.fileName,
    folderName: params.folderName,
    sourceLabel: params.sourceLabel,
    extension: extractFileExtension(params.fileName),
    kind: 'unparsed',
    byteLength: params.byteLength,
    textContent: null,
    lineCount: 0,
    extractedUrls: [],
    downloadBlob: params.downloadBlob,
    downloadUrl: params.downloadUrl,
  };
}

export function formatGenericByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
