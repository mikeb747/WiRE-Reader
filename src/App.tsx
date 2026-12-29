import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, FolderOpen, Loader2, Upload, X } from 'lucide-react';
import { BlockMapView } from './components/BlockMapView';
import { CalLinesEditorView } from './components/CalLinesEditorView';
import { GenericFileView } from './components/GenericFileView';
import { ImageView } from './components/ImageView';
import { InstrumentView } from './components/InstrumentView';
import { OfflineIndicator } from './components/PWAInstallButton';
import { RegistryView } from './components/RegistryView';
import { ReportView } from './components/ReportView';
import { StandaloneCalInfoView } from './components/StandaloneCalInfoView';
import {
  Sidebar,
  TRACE_COLOR_PALETTE,
  type ExplorerSelectionKind,
  type LoadedCalInfoFile,
  type LoadedCalibrationLinesFile,
  type LoadedGenericFile,
  type LoadedImageFile,
  type LoadedRegistryFile,
  type LoadedSample,
} from './components/Sidebar';
import { SpectrumView, type BaselineStrength, type SmoothStrength } from './components/SpectrumView';
import { TopBar, type ActiveTab } from './components/TopBar';
import { DEFAULT_SYSTEM_FILES } from 'virtual:aistudio-default-system';
import { isFolderOrDescendant } from './lib/explorerTree';
import { findLightSealPair, stripWdfExtension } from './lib/format';
import {
  MAX_INLINE_TEXT_PREVIEW_BYTES,
  buildLoadedTextFile,
  buildLoadedUnparsedFile,
  decodeGenericTextBytes,
  isViewableTextFileName,
} from './lib/genericFiles';
import { detectSupportedImage, getImageTypeFromFileName, parseImageHeader } from './lib/imageFiles';
import { findMostRecentRrgIds, parseRrgBackupMeta } from './lib/registryBackup';
import {
  buildCalInfoFromWdf,
  decodeCalInfoTextBytes,
  filterActiveCalibrationLines,
  formatGratingCalInfoText,
  getCalibrationLineKey,
  hasCalibrationLinesSignature,
  hasGratingCalInfoSignature,
  isCalibrationLinesText,
  isGratingCalDataWdf,
  isGratingCalInfoText,
  isPixelAxisWdf,
  matchCalInfoToWdf,
  matchLinesFileToWdf,
  parseCalibrationLines,
  parseGratingCalInfo,
  parseWdf,
  resolveCalibrationLaserWavenumber,
  type SpectralTargetUnit,
  type WdfFile,
} from './lib/wdf';
import {
  parseRegistry,
  summarizeRegistry,
  type ParsedRegistry,
  type RegistryAnalysisSummary,
} from './registry';

const IS_PWA_BUILD = import.meta.env.VITE_PWA_BUILD === 'true';

interface IncomingFile {
  file: File;
  folderName: string | null;
}

interface IngestionProgress {
  phase: 'scanning' | 'processing' | 'finalizing';
  processed: number;
  total: number;
  currentFile: string;
  spectraCount: number;
  registryCount: number;
  calInfoCount: number;
  calLinesCount: number;
  imageCount: number;
  otherFilesCount: number;
  skippedCount: number;
}

function yieldToPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        window.setTimeout(resolve, 0);
      });
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function triggerDownload(content: string, fileName: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function extractFolderFromPath(relPath: string | undefined | null): string | null {
  if (!relPath) return null;
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const lastSlash = normalized.lastIndexOf('/');
  if (lastSlash <= 0) return null;
  return normalized.slice(0, lastSlash);
}

/**
 * Recursively collect File objects and their relative subfolder paths when a directory is dropped.
 */
async function extractFilesFromDataTransfer(dataTransfer: DataTransfer): Promise<{
  files: IncomingFile[];
  fromDirectory: boolean;
}> {
  const items = dataTransfer.items;
  if (!items || items.length === 0) {
    return {
      files: Array.from(dataTransfer.files).map((file) => ({
        file,
        folderName: extractFolderFromPath(file.webkitRelativePath),
      })),
      fromDirectory: false,
    };
  }

  const entries: FileSystemEntry[] = [];
  let hasDirectory = false;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
    if (entry) {
      if (entry.isDirectory) hasDirectory = true;
      entries.push(entry);
    }
  }

  if (entries.length === 0 || !hasDirectory) {
    return {
      files: Array.from(dataTransfer.files).map((file) => ({
        file,
        folderName: extractFolderFromPath(file.webkitRelativePath),
      })),
      fromDirectory: false,
    };
  }

  const collected: IncomingFile[] = [];

  async function walkEntry(entry: FileSystemEntry, parentFolder: string | null): Promise<void> {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      const file = await new Promise<File | null>((resolve) => {
        fileEntry.file(
          (f) => resolve(f),
          () => resolve(null),
        );
      });
      if (file) {
        const fromFullPath = extractFolderFromPath(entry.fullPath);
        collected.push({
          file,
          folderName: fromFullPath ?? parentFolder,
        });
      }
    } else if (entry.isDirectory) {
      const nextFolder = parentFolder ? `${parentFolder}/${entry.name}` : entry.name;
      const dirReader = (entry as FileSystemDirectoryEntry).createReader();
      const readAllEntries = async (): Promise<FileSystemEntry[]> => {
        const all: FileSystemEntry[] = [];
        while (true) {
          const batch = await new Promise<FileSystemEntry[]>((resolve) => {
            dirReader.readEntries(
              (res) => resolve(res),
              () => resolve([]),
            );
          });
          if (batch.length === 0) break;
          all.push(...batch);
        }
        return all;
      };
      const children = await readAllEntries();
      for (const child of children) {
        await walkEntry(child, nextFolder);
      }
    }
  }

  for (const entry of entries) {
    await walkEntry(entry, null);
  }
  return { files: collected, fromDirectory: true };
}

function hasWdf1Magic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 16 &&
    bytes[0] === 0x57 && // 'W'
    bytes[1] === 0x44 && // 'D'
    bytes[2] === 0x46 && // 'F'
    bytes[3] === 0x31 // '1'
  );
}

function isRegistryFileName(fileName: string): boolean {
  return /\.(reg|rrg)$/i.test(fileName);
}

/**
 * Lightweight header check so renamed `.txt` Windows Registry exports (UTF-16LE/BE or UTF-8)
 * are recognized as registry files when opened directly, without decoding the full buffer twice.
 */
function hasRegistryHeaderSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  const sampleLen = Math.min(bytes.byteLength, 128);
  const slice = bytes.subarray(0, sampleLen);

  let prefixText = '';
  if (slice[0] === 0xff && slice[1] === 0xfe) {
    // UTF-16LE with BOM
    const chars: string[] = [];
    for (let i = 2; i + 1 < slice.length; i += 2) {
      chars.push(String.fromCharCode(slice[i] | (slice[i + 1] << 8)));
    }
    prefixText = chars.join('');
  } else if (
    slice.length >= 10 &&
    slice[0] === 0xef &&
    slice[1] === 0xbf &&
    slice[2] === 0xbd &&
    slice[3] === 0xef &&
    slice[4] === 0xbf &&
    slice[5] === 0xbd
  ) {
    // UTF-16LE whose FF FE BOM was replaced with two UTF-8 U+FFFD sequences
    const chars: string[] = [];
    for (let i = 6; i + 1 < slice.length; i += 2) {
      chars.push(String.fromCharCode(slice[i] | (slice[i + 1] << 8)));
    }
    prefixText = chars.join('');
  } else if (slice[0] === 0xfe && slice[1] === 0xff) {
    // UTF-16BE with BOM
    const chars: string[] = [];
    for (let i = 2; i + 1 < slice.length; i += 2) {
      chars.push(String.fromCharCode((slice[i] << 8) | slice[i + 1]));
    }
    prefixText = chars.join('');
  } else {
    const start =
      slice.length >= 3 && slice[0] === 0xef && slice[1] === 0xbb && slice[2] === 0xbf ? 3 : 0;
    const chars: string[] = [];
    for (let i = start; i < slice.length; i++) {
      if (slice[i] !== 0) chars.push(String.fromCharCode(slice[i]));
    }
    prefixText = chars.join('');
  }

  const trimmed = prefixText.trimStart();
  return (
    /^Windows Registry Editor Version\s+\d/i.test(trimmed) ||
    /^REGEDIT4\b/i.test(trimmed) ||
    /^\[HKEY_/i.test(trimmed)
  );
}

function parseRegistryBytes(
  bytes: Uint8Array,
  sourceName: string,
): { parsed: ParsedRegistry; summary: RegistryAnalysisSummary } {
  const parsed = parseRegistry(bytes, { sourceName });
  const summary = summarizeRegistry(parsed);
  return { parsed, summary };
}

export default function App() {
  const [samples, setSamples] = useState<LoadedSample[]>([]);
  const [registryFiles, setRegistryFiles] = useState<LoadedRegistryFile[]>([]);
  const [calInfoFiles, setCalInfoFiles] = useState<LoadedCalInfoFile[]>([]);
  const [calLinesFiles, setCalLinesFiles] = useState<LoadedCalibrationLinesFile[]>([]);
  const [imageFiles, setImageFiles] = useState<LoadedImageFile[]>([]);
  const [genericFiles, setGenericFiles] = useState<LoadedGenericFile[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedRegistryId, setSelectedRegistryId] = useState<string | null>(null);
  const [selectedCalInfoId, setSelectedCalInfoId] = useState<string | null>(null);
  const [selectedCalLinesId, setSelectedCalLinesId] = useState<string | null>(null);
  const [selectedImageId, setSelectedImageId] = useState<string | null>(null);
  const [selectedGenericFileId, setSelectedGenericFileId] = useState<string | null>(null);
  const [reportRegistryOverrideId, setReportRegistryOverrideId] = useState<string | null>(null);
  const [explorerSelectionKind, setExplorerSelectionKind] = useState<ExplorerSelectionKind>('wdf');
  const [activeTab, setActiveTab] = useState<ActiveTab>('spectrum');
  const [targetUnit, setTargetUnit] = useState<SpectralTargetUnit>('native');
  const [baselineEnabled, setBaselineEnabled] = useState(false);
  const [baselineStrength, setBaselineStrength] = useState<BaselineStrength>('auto');
  const [smoothEnabled, setSmoothEnabled] = useState(false);
  const [smoothStrength, setSmoothStrength] = useState<SmoothStrength>('auto');
  const [unnormalizedOverlayKey, setUnnormalizedOverlayKey] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isLoadingSamples, setIsLoadingSamples] = useState(!IS_PWA_BUILD);
  const [defaultSystemProgress, setDefaultSystemProgress] = useState<{
    completed: number;
    total: number;
    phase: 'downloading' | 'parsing';
  } | null>(null);
  const [ingestionProgress, setIngestionProgress] = useState<IngestionProgress | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const registryFileInputRef = useRef<HTMLInputElement | null>(null);
  const calInfoFileInputRef = useRef<HTMLInputElement | null>(null);
  const calLinesFileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const defaultSystemAbortRef = useRef<AbortController | null>(null);
  const nextColorIndexRef = useRef<number>(0);
  const autoBuildAttemptedKeysRef = useRef<Set<string>>(new Set());
  const dismissedBuiltWdfIdsRef = useRef<Set<string>>(new Set());
  const activeImageUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const urlSet = activeImageUrlsRef.current;
    return () => {
      for (const url of urlSet) {
        URL.revokeObjectURL(url);
      }
      urlSet.clear();
    };
  }, []);

  const allocateColor = useCallback(() => {
    const color = TRACE_COLOR_PALETTE[nextColorIndexRef.current % TRACE_COLOR_PALETTE.length];
    nextColorIndexRef.current += 1;
    return color;
  }, []);

  const handleSkipDefaultSystem = useCallback(() => {
    defaultSystemAbortRef.current?.abort();
    defaultSystemAbortRef.current = null;
    setDefaultSystemProgress(null);
    setIsLoadingSamples(false);
  }, []);

  // Load default System/ folder only in AI Studio mode (excluded in GitHub PWA builds)
  useEffect(() => {
    if (IS_PWA_BUILD || DEFAULT_SYSTEM_FILES.length === 0) {
      setIsLoadingSamples(false);
      return;
    }

    let cancelled = false;
    const masterAbort = new AbortController();
    defaultSystemAbortRef.current = masterAbort;

    const fetchBytesWithTimeout = async (
      url: string,
      fileName: string,
      timeoutMs = 12000,
    ): Promise<Uint8Array | null> => {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (cancelled || masterAbort.signal.aborted) return null;
        const reqAbort = new AbortController();
        const onMasterAbort = () => reqAbort.abort();
        masterAbort.signal.addEventListener('abort', onMasterAbort, { once: true });
        const timer = window.setTimeout(() => reqAbort.abort(), timeoutMs);
        try {
          const res = await fetch(url, { signal: reqAbort.signal });
          if (!res.ok) return null;
          const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
          if (contentType.includes('text/html') && !/\.html?$/i.test(fileName)) {
            return null;
          }
          const buf = await res.arrayBuffer();
          return new Uint8Array(buf);
        } catch (err) {
          if (cancelled || masterAbort.signal.aborted) return null;
          if (attempt === 1) {
            console.error(`Failed to fetch default system file ${fileName}:`, err);
            return null;
          }
        } finally {
          window.clearTimeout(timer);
          masterAbort.signal.removeEventListener('abort', onMasterAbort);
        }
      }
      return null;
    };

    async function loadDefaultSystem() {
      const loadedSamples: LoadedSample[] = [];
      const loadedRegs: LoadedRegistryFile[] = [];
      const loadedCalInfos: LoadedCalInfoFile[] = [];
      const loadedCalLines: LoadedCalibrationLinesFile[] = [];
      const loadedImages: LoadedImageFile[] = [];
      const loadedGenericFiles: LoadedGenericFile[] = [];
      const createdUrls: string[] = [];

      try {
        const utf8Decoder = new TextDecoder('utf-8');

        // Images are registered directly via entry.url and loaded lazily when viewed;
        // unparsed binaries (e.g. .xlsm) are listed without downloading at startup.
        const shouldFetchOnStartup = (fileName: string): boolean =>
          /\.(wdf|reg|rrg|lns)$/i.test(fileName) || isViewableTextFileName(fileName);

        const fetchedBytes: Array<Uint8Array | null> = new Array(DEFAULT_SYSTEM_FILES.length).fill(null);
        const fetchIndices: number[] = [];
        for (let i = 0; i < DEFAULT_SYSTEM_FILES.length; i++) {
          if (shouldFetchOnStartup(DEFAULT_SYSTEM_FILES[i].fileName)) {
            fetchIndices.push(i);
          }
        }

        if (!cancelled) {
          setDefaultSystemProgress({
            completed: 0,
            total: fetchIndices.length,
            phase: 'downloading',
          });
        }

        const CONCURRENCY = 6;
        let cursor = 0;
        let completedFetches = 0;

        async function worker() {
          while (!cancelled && !masterAbort.signal.aborted) {
            const listPos = cursor;
            cursor += 1;
            if (listPos >= fetchIndices.length) break;
            const idx = fetchIndices[listPos];
            const entry = DEFAULT_SYSTEM_FILES[idx];
            const data = await fetchBytesWithTimeout(entry.url, entry.fileName);
            fetchedBytes[idx] = data;
            completedFetches += 1;
            if (!cancelled && !masterAbort.signal.aborted) {
              setDefaultSystemProgress({
                completed: completedFetches,
                total: fetchIndices.length,
                phase: 'downloading',
              });
            }
          }
        }

        await Promise.all(
          Array.from({ length: Math.min(CONCURRENCY, fetchIndices.length) }, () => worker()),
        );
        if (cancelled || masterAbort.signal.aborted) return;

        setDefaultSystemProgress({
          completed: 0,
          total: DEFAULT_SYSTEM_FILES.length,
          phase: 'parsing',
        });

        let lastYieldAt = performance.now();

        for (let i = 0; i < DEFAULT_SYSTEM_FILES.length; i++) {
          if (cancelled || masterAbort.signal.aborted) break;
          const entry = DEFAULT_SYSTEM_FILES[i];
          const bytes = fetchedBytes[i];

          if (!bytes) {
            const lazyImageType = getImageTypeFromFileName(entry.fileName);
            if (lazyImageType) {
              loadedImages.push({
                id: `sys-img-${i}`,
                fileName: entry.fileName,
                folderName: entry.folderName || null,
                sourceLabel: entry.relativePath,
                format: lazyImageType.format,
                mimeType: lazyImageType.mimeType,
                byteLength: entry.byteLength,
                width: null,
                height: null,
                bitDepth: null,
                objectUrl: entry.url,
              });
            } else if (!shouldFetchOnStartup(entry.fileName)) {
              loadedGenericFiles.push(
                buildLoadedUnparsedFile({
                  id: `sys-other-${i}`,
                  fileName: entry.fileName,
                  folderName: entry.folderName || null,
                  sourceLabel: entry.relativePath,
                  byteLength: entry.byteLength,
                  downloadUrl: entry.url,
                }),
              );
            }
            continue;
          }

          try {
            const isWdf = hasWdf1Magic(bytes);
            const isReg = !isWdf && (isRegistryFileName(entry.fileName) || hasRegistryHeaderSignature(bytes));
            let isCalInfo = !isWdf && !isReg && hasGratingCalInfoSignature(bytes, entry.fileName);
            if (!isWdf && !isReg && !isCalInfo && /\.txt$/i.test(entry.fileName)) {
              const previewText = decodeCalInfoTextBytes(
                bytes.subarray(0, Math.min(bytes.byteLength, 4096)),
              );
              isCalInfo = isGratingCalInfoText(previewText, entry.fileName);
            }
            let isCalLines = !isWdf && !isReg && !isCalInfo && hasCalibrationLinesSignature(bytes, entry.fileName);
            if (!isWdf && !isReg && !isCalInfo && !isCalLines && /\.(lns|txt)$/i.test(entry.fileName)) {
              isCalLines = isCalibrationLinesText(utf8Decoder.decode(bytes), entry.fileName);
            }
            const imageInfo =
              !isWdf && !isReg && !isCalInfo && !isCalLines
                ? parseImageHeader(bytes, entry.fileName)
                : null;

            if (isWdf) {
              const wdf = parseWdf(bytes);
              loadedSamples.push({
                id: `sys-wdf-${i}`,
                fileName: entry.fileName,
                folderName: entry.folderName || null,
                sourceLabel: entry.relativePath,
                bytes,
                wdf,
                visible: false,
                color: TRACE_COLOR_PALETTE[loadedSamples.length % TRACE_COLOR_PALETTE.length],
              });
            } else if (isReg) {
              const { parsed, summary } = parseRegistryBytes(bytes, entry.fileName);
              const rrgMeta = parseRrgBackupMeta(entry.fileName);
              const demoLastModified = rrgMeta
                ? new Date(
                    Number(rrgMeta.dateFormatted.slice(0, 4)),
                    Number(rrgMeta.dateFormatted.slice(5, 7)) - 1,
                    Number(rrgMeta.dateFormatted.slice(8, 10)),
                  ).getTime()
                : entry.lastModified;
              loadedRegs.push({
                id: `sys-reg-${i}`,
                fileName: entry.fileName,
                folderName: entry.folderName || null,
                sourceLabel: entry.relativePath,
                bytes,
                parsed,
                summary,
                lastModified: demoLastModified,
                lastModifiedHasTime: !rrgMeta && Number.isFinite(entry.lastModified) && entry.lastModified > 0,
              });
            } else if (isCalInfo) {
              const calInfo = parseGratingCalInfo(decodeCalInfoTextBytes(bytes), entry.fileName);
              loadedCalInfos.push({
                id: `sys-cal-${i}`,
                fileName: entry.fileName,
                folderName: entry.folderName || null,
                sourceLabel: entry.relativePath,
                calInfo,
              });
            } else if (isCalLines) {
              const rawText = decodeGenericTextBytes(bytes);
              const linesFile = parseCalibrationLines(rawText, entry.fileName);
              loadedCalLines.push({
                id: `sys-lns-${i}`,
                fileName: entry.fileName,
                folderName: entry.folderName || null,
                sourceLabel: entry.relativePath,
                linesFile,
                rawText,
                byteLength: entry.byteLength || bytes.byteLength,
              });
            } else if (imageInfo) {
              const blob = new Blob([bytes.slice()], { type: imageInfo.mimeType });
              const objectUrl = URL.createObjectURL(blob);
              createdUrls.push(objectUrl);
              loadedImages.push({
                id: `sys-img-${i}`,
                fileName: entry.fileName,
                folderName: entry.folderName || null,
                sourceLabel: entry.relativePath,
                format: imageInfo.format,
                mimeType: imageInfo.mimeType,
                byteLength: bytes.byteLength,
                width: imageInfo.width,
                height: imageInfo.height,
                bitDepth: imageInfo.bitDepth,
                objectUrl,
              });
            } else if (isViewableTextFileName(entry.fileName)) {
              loadedGenericFiles.push(
                buildLoadedTextFile({
                  id: `sys-txt-${i}`,
                  fileName: entry.fileName,
                  folderName: entry.folderName || null,
                  sourceLabel: entry.relativePath,
                  bytes,
                  totalByteLength: entry.byteLength || bytes.byteLength,
                  downloadUrl: entry.url,
                }),
              );
            } else {
              loadedGenericFiles.push(
                buildLoadedUnparsedFile({
                  id: `sys-other-${i}`,
                  fileName: entry.fileName,
                  folderName: entry.folderName || null,
                  sourceLabel: entry.relativePath,
                  byteLength: entry.byteLength || bytes.byteLength,
                  downloadUrl: entry.url,
                }),
              );
            }
          } catch (err) {
            console.error(`Failed to parse default system file ${entry.relativePath}:`, err);
          }

          if (performance.now() - lastYieldAt > 40) {
            setDefaultSystemProgress({
              completed: i + 1,
              total: DEFAULT_SYSTEM_FILES.length,
              phase: 'parsing',
            });
            await new Promise((resolve) => window.setTimeout(resolve, 0));
            lastYieldAt = performance.now();
          }
        }

        if (cancelled || masterAbort.signal.aborted) {
          for (const url of createdUrls) URL.revokeObjectURL(url);
          return;
        }

        for (const url of createdUrls) {
          activeImageUrlsRef.current.add(url);
        }

        // Show a clean representative initial spectrum (preferring 520 cm-1 Si scan if available)
        if (loadedSamples.length > 0) {
          const preferredIdx = loadedSamples.findIndex((s) => /520\s*cm-1/i.test(s.fileName));
          const activeIdx = preferredIdx >= 0 ? preferredIdx : 0;
          loadedSamples[activeIdx] = { ...loadedSamples[activeIdx], visible: true };
          setSelectedId(loadedSamples[activeIdx].id);
        }

        if (loadedRegs.length > 0) {
          const mostRecentMap = findMostRecentRrgIds(loadedRegs);
          const preferredSysReg =
            loadedRegs.find((r) => mostRecentMap.get(r.id)?.kind === 'sys') ??
            loadedRegs.find((r) => /_sys\.(rrg|reg)$/i.test(r.fileName)) ??
            loadedRegs[0];
          setSelectedRegistryId(preferredSysReg.id);
        }

        if (loadedCalInfos.length > 0) {
          setSelectedCalInfoId(loadedCalInfos[0].id);
        }
        if (loadedImages.length > 0) {
          setSelectedImageId(loadedImages[0].id);
        }
        if (loadedGenericFiles.length > 0) {
          setSelectedGenericFileId(loadedGenericFiles[0].id);
        }

        nextColorIndexRef.current = loadedSamples.length;
        setSamples(loadedSamples);
        setRegistryFiles(loadedRegs);
        setCalInfoFiles(loadedCalInfos);
        setCalLinesFiles(loadedCalLines);
        setImageFiles(loadedImages);
        setGenericFiles(loadedGenericFiles);
      } catch (err) {
        console.error('Unexpected error while loading default Renishaw demo system:', err);
      } finally {
        if (defaultSystemAbortRef.current === masterAbort) {
          defaultSystemAbortRef.current = null;
        }
        if (!cancelled) {
          setDefaultSystemProgress(null);
          setIsLoadingSamples(false);
        }
      }
    }

    void loadDefaultSystem();
    return () => {
      cancelled = true;
      masterAbort.abort();
    };
  }, []);

  const ingestFiles = useCallback(
    async (incoming: IncomingFile[], isDirectoryBatch = false, forceRegistryMode = false) => {
      if (incoming.length === 0) {
        setIngestionProgress(null);
        return;
      }
      setErrorMessage(null);
      const newlyLoaded: LoadedSample[] = [];
      const newlyLoadedRegistries: LoadedRegistryFile[] = [];
      const newlyLoadedCalInfos: LoadedCalInfoFile[] = [];
      const newlyLoadedCalLines: LoadedCalibrationLinesFile[] = [];
      const newlyLoadedImages: LoadedImageFile[] = [];
      const newlyLoadedGenericFiles: LoadedGenericFile[] = [];
      const errors: string[] = [];
      let skippedCount = 0;

      // Sort by folder path, then file name for predictable folder grouping
      const ordered = [...incoming].sort((a, b) => {
        const folderCmp = (a.folderName ?? '').localeCompare(b.folderName ?? '');
        if (folderCmp !== 0) return folderCmp;
        return a.file.name.localeCompare(b.file.name);
      });

      const totalFiles = ordered.length;
      setIngestionProgress({
        phase: 'processing',
        processed: 0,
        total: totalFiles,
        currentFile: ordered[0]?.file.name ?? '',
        spectraCount: 0,
        registryCount: 0,
        calInfoCount: 0,
        calLinesCount: 0,
        imageCount: 0,
        otherFilesCount: 0,
        skippedCount: 0,
      });
      // Allow browser to paint the loading overlay immediately before heavy parsing begins
      await yieldToPaint();

      let lastYieldTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const utf8Decoder = new TextDecoder('utf-8');

      try {
        for (let i = 0; i < ordered.length; i++) {
          const { file, folderName } = ordered[i];
          const displayPath = folderName ? `${folderName}/${file.name}` : file.name;

          if (file.name.startsWith('.')) {
            skippedCount += 1;
          } else {
            try {
              const resolvedFolder = isDirectoryBatch ? folderName || 'Imported Folder' : null;
              let bytes: Uint8Array | null = null;
              let isWdf = false;
              let isReg = forceRegistryMode || isRegistryFileName(file.name);
              let isCalInfo = false;
              let isCalLines = false;
              let isImage = false;
              let isTextFile = false;

              // In folder batches, sniff only the first 512 bytes first so large unparsed binaries
              // (e.g. .xlsm, .pdf, archives) are added to the Explorer immediately without reading full buffers.
              if (isDirectoryBatch && !isReg && !file.name.toLowerCase().endsWith('.wdf')) {
                const headBuf = await file.slice(0, 512).arrayBuffer();
                const headBytes = new Uint8Array(headBuf);
                isWdf = hasWdf1Magic(headBytes);
                isReg = !isWdf && hasRegistryHeaderSignature(headBytes);
                isCalInfo = !isWdf && !isReg && hasGratingCalInfoSignature(headBytes, file.name);
                isCalLines =
                  !isWdf && !isReg && !isCalInfo && hasCalibrationLinesSignature(headBytes, file.name);
                isImage =
                  !isWdf &&
                  !isReg &&
                  !isCalInfo &&
                  !isCalLines &&
                  detectSupportedImage(headBytes, file.name) !== null;

                if (isWdf || isReg || isCalInfo || isCalLines || isImage) {
                  bytes = new Uint8Array(await file.arrayBuffer());
                } else if (isViewableTextFileName(file.name)) {
                  const sliceLen = Math.min(file.size, MAX_INLINE_TEXT_PREVIEW_BYTES + 1);
                  bytes = new Uint8Array(await file.slice(0, sliceLen).arrayBuffer());
                  if (/\.txt$/i.test(file.name)) {
                    const previewText = decodeCalInfoTextBytes(
                      bytes.subarray(0, Math.min(bytes.byteLength, 4096)),
                    );
                    if (isGratingCalInfoText(previewText, file.name)) {
                      isCalInfo = true;
                      if (file.size > bytes.byteLength) {
                        bytes = new Uint8Array(await file.arrayBuffer());
                      }
                    } else if (isCalibrationLinesText(utf8Decoder.decode(bytes), file.name)) {
                      isCalLines = true;
                      if (file.size > bytes.byteLength) {
                        bytes = new Uint8Array(await file.arrayBuffer());
                      }
                    }
                  }
                  if (!isCalInfo && !isCalLines) {
                    isTextFile = true;
                  }
                } else {
                  newlyLoadedGenericFiles.push(
                    buildLoadedUnparsedFile({
                      id: `other-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                      fileName: file.name,
                      folderName: resolvedFolder,
                      sourceLabel: displayPath,
                      byteLength: file.size,
                      downloadBlob: file,
                    }),
                  );
                }
              } else {
                // For direct file picks / drops, sniff first 512 bytes if not a known binary/text type
                const isKnownParseExt =
                  /\.(wdf|reg|rrg|lns|bmp|jpe?g|png)$/i.test(file.name) ||
                  isViewableTextFileName(file.name);
                if (!isKnownParseExt && !forceRegistryMode && file.size > MAX_INLINE_TEXT_PREVIEW_BYTES) {
                  const headBytes = new Uint8Array(await file.slice(0, 512).arrayBuffer());
                  isWdf = hasWdf1Magic(headBytes);
                  isReg = !isWdf && hasRegistryHeaderSignature(headBytes);
                  isImage = !isWdf && !isReg && detectSupportedImage(headBytes, file.name) !== null;
                  if (isWdf || isReg || isImage) {
                    bytes = new Uint8Array(await file.arrayBuffer());
                  } else {
                    newlyLoadedGenericFiles.push(
                      buildLoadedUnparsedFile({
                        id: `other-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                        fileName: file.name,
                        folderName: resolvedFolder,
                        sourceLabel: displayPath,
                        byteLength: file.size,
                        downloadBlob: file,
                      }),
                    );
                  }
                } else {
                  bytes = new Uint8Array(await file.arrayBuffer());
                  isWdf = hasWdf1Magic(bytes);
                  isReg = isReg || (!isWdf && hasRegistryHeaderSignature(bytes));
                  isCalInfo = !isWdf && !isReg && hasGratingCalInfoSignature(bytes, file.name);
                  if (!isWdf && !isReg && !isCalInfo && /\.txt$/i.test(file.name)) {
                    const previewText = decodeCalInfoTextBytes(
                      bytes.subarray(0, Math.min(bytes.byteLength, 4096)),
                    );
                    isCalInfo = isGratingCalInfoText(previewText, file.name);
                  }
                  if (!isWdf && !isReg && !isCalInfo) {
                    isCalLines = hasCalibrationLinesSignature(bytes, file.name);
                    if (!isCalLines && /\.(lns|txt)$/i.test(file.name)) {
                      const fullPreview = utf8Decoder.decode(bytes);
                      isCalLines = isCalibrationLinesText(fullPreview, file.name);
                    }
                  }
                  if (!isWdf && !isReg && !isCalInfo && !isCalLines) {
                    isImage = detectSupportedImage(bytes, file.name) !== null;
                  }
                  if (!isWdf && !isReg && !isCalInfo && !isCalLines && !isImage) {
                    isTextFile = isViewableTextFileName(file.name);
                  }
                }
              }

              if (bytes) {
                if (isImage && !isWdf && !isReg && !isCalInfo && !isCalLines) {
                  const headerInfo = parseImageHeader(bytes, file.name);
                  if (headerInfo) {
                    const blob = new Blob([file], { type: headerInfo.mimeType });
                    const objectUrl = URL.createObjectURL(blob);
                    activeImageUrlsRef.current.add(objectUrl);
                    newlyLoadedImages.push({
                      id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                      fileName: file.name,
                      folderName: resolvedFolder,
                      sourceLabel: displayPath,
                      format: headerInfo.format,
                      mimeType: headerInfo.mimeType,
                      byteLength: bytes.byteLength,
                      width: headerInfo.width,
                      height: headerInfo.height,
                      bitDepth: headerInfo.bitDepth,
                      objectUrl,
                    });
                  } else {
                    newlyLoadedGenericFiles.push(
                      buildLoadedUnparsedFile({
                        id: `other-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                        fileName: file.name,
                        folderName: resolvedFolder,
                        sourceLabel: displayPath,
                        byteLength: file.size,
                        downloadBlob: file,
                      }),
                    );
                  }
                } else if (isCalInfo && !isWdf && !isReg) {
                  const text = decodeCalInfoTextBytes(bytes);
                  const calInfo = parseGratingCalInfo(text, file.name);
                  newlyLoadedCalInfos.push({
                    id: `cal-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                    fileName: file.name,
                    folderName: resolvedFolder,
                    sourceLabel: isDirectoryBatch ? 'Folder import' : 'Uploaded CalInfo',
                    calInfo,
                  });
                } else if (isCalLines && !isWdf && !isReg) {
                  const text = decodeGenericTextBytes(bytes);
                  const linesFile = parseCalibrationLines(text, file.name);
                  newlyLoadedCalLines.push({
                    id: `lns-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                    fileName: file.name,
                    folderName: resolvedFolder,
                    sourceLabel: isDirectoryBatch ? 'Folder import' : 'Uploaded Lines (.lns)',
                    linesFile,
                    rawText: text,
                    byteLength: file.size || bytes.byteLength,
                  });
                } else if (isReg && !isWdf) {
                  const { parsed, summary } = parseRegistryBytes(bytes, file.name);
                  const hasValidMtime =
                    typeof file.lastModified === 'number' &&
                    Number.isFinite(file.lastModified) &&
                    file.lastModified > 0;
                  newlyLoadedRegistries.push({
                    id: `reg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                    fileName: file.name,
                    folderName: resolvedFolder,
                    sourceLabel: isDirectoryBatch ? 'Folder import' : 'Uploaded registry',
                    bytes,
                    parsed,
                    summary,
                    lastModified: hasValidMtime ? file.lastModified : null,
                    lastModifiedHasTime: hasValidMtime,
                  });
                } else if (isTextFile && !isWdf) {
                  newlyLoadedGenericFiles.push(
                    buildLoadedTextFile({
                      id: `txt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                      fileName: file.name,
                      folderName: resolvedFolder,
                      sourceLabel: displayPath,
                      bytes,
                      totalByteLength: file.size,
                      downloadBlob: file,
                    }),
                  );
                } else if (!isWdf) {
                  if (file.name.toLowerCase().endsWith('.wdf')) {
                    errors.push(`${stripWdfExtension(file.name)}: Invalid WDF1 header signature`);
                  } else {
                    newlyLoadedGenericFiles.push(
                      buildLoadedUnparsedFile({
                        id: `other-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                        fileName: file.name,
                        folderName: resolvedFolder,
                        sourceLabel: displayPath,
                        byteLength: file.size,
                        downloadBlob: file,
                      }),
                    );
                  }
                } else {
                  const wdf = parseWdf(bytes);

                  newlyLoaded.push({
                    id: `upload-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                    fileName: file.name,
                    folderName: resolvedFolder,
                    sourceLabel: isDirectoryBatch ? 'Folder import' : 'Uploaded',
                    bytes,
                    wdf,
                    // Folder-loaded files start unchecked inside collapsed folders; user ticks the folder or files to view
                    visible: !isDirectoryBatch,
                    color: allocateColor(),
                  });
                }
              }
            } catch (err) {
              errors.push(
                `${stripWdfExtension(file.name)}: ${err instanceof Error ? err.message : 'Unable to parse file'}`,
              );
            }
          }

          const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
          if (i === ordered.length - 1 || now - lastYieldTime >= 32) {
            setIngestionProgress({
              phase: 'processing',
              processed: i + 1,
              total: totalFiles,
              currentFile: displayPath,
              spectraCount: newlyLoaded.length,
              registryCount: newlyLoadedRegistries.length,
              calInfoCount: newlyLoadedCalInfos.length,
              calLinesCount: newlyLoadedCalLines.length,
              imageCount: newlyLoadedImages.length,
              otherFilesCount: newlyLoadedGenericFiles.length,
              skippedCount,
            });
            await yieldToPaint();
            lastYieldTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
          }
        }

        setIngestionProgress({
          phase: 'finalizing',
          processed: totalFiles,
          total: totalFiles,
          currentFile: 'Preparing Explorer and views…',
          spectraCount: newlyLoaded.length,
          registryCount: newlyLoadedRegistries.length,
          calInfoCount: newlyLoadedCalInfos.length,
          calLinesCount: newlyLoadedCalLines.length,
          imageCount: newlyLoadedImages.length,
          otherFilesCount: newlyLoadedGenericFiles.length,
          skippedCount,
        });

        if (newlyLoaded.length > 0) {
          setSamples((prev) => {
            if (!isDirectoryBatch && newlyLoaded.length === 1 && prev.filter((s) => s.visible).length <= 1) {
              return [
                ...newlyLoaded,
                ...prev.map((s) => ({ ...s, visible: false })),
              ];
            }
            if (isDirectoryBatch) {
              return [...prev, ...newlyLoaded];
            }
            return [...newlyLoaded, ...prev];
          });
          setSelectedId((prevSelected) => prevSelected ?? newlyLoaded[0].id);
          if (!isDirectoryBatch) {
            setSelectedId(newlyLoaded[0].id);
            setExplorerSelectionKind('wdf');
          }
        }

        if (newlyLoadedCalInfos.length > 0) {
          setCalInfoFiles((prev) =>
            isDirectoryBatch ? [...prev, ...newlyLoadedCalInfos] : [...newlyLoadedCalInfos, ...prev],
          );
          setSelectedCalInfoId((prevSelected) =>
            !isDirectoryBatch || !prevSelected ? newlyLoadedCalInfos[0].id : prevSelected,
          );
          const currentActiveSample =
            samples.find((s) => s.id === selectedId) ?? samples[0] ?? null;
          const activeIsPixelAxis =
            currentActiveSample !== null && isPixelAxisWdf(currentActiveSample.wdf);
          if (
            !isDirectoryBatch &&
            newlyLoaded.length === 0 &&
            newlyLoadedRegistries.length === 0 &&
            newlyLoadedCalLines.length === 0 &&
            !activeIsPixelAxis
          ) {
            setSelectedCalInfoId(newlyLoadedCalInfos[0].id);
            setExplorerSelectionKind('calInfo');
            setActiveTab('spectrum');
            setIsFullscreen(false);
          }
        }

        if (newlyLoadedCalLines.length > 0) {
          setCalLinesFiles((prev) =>
            isDirectoryBatch ? [...prev, ...newlyLoadedCalLines] : [...newlyLoadedCalLines, ...prev],
          );
          setSelectedCalLinesId((prevSelected) =>
            !isDirectoryBatch || !prevSelected ? newlyLoadedCalLines[0].id : prevSelected,
          );
          const currentActiveSample =
            samples.find((s) => s.id === selectedId) ?? samples[0] ?? null;
          const activeIsPixelAxis =
            currentActiveSample !== null && isPixelAxisWdf(currentActiveSample.wdf);
          if (
            !isDirectoryBatch &&
            newlyLoaded.length === 0 &&
            newlyLoadedRegistries.length === 0 &&
            newlyLoadedCalInfos.length === 0 &&
            !activeIsPixelAxis
          ) {
            setSelectedCalLinesId(newlyLoadedCalLines[0].id);
            setExplorerSelectionKind('calLines');
            setActiveTab('spectrum');
            setIsFullscreen(false);
          }
        }

        if (newlyLoadedRegistries.length > 0) {
          setRegistryFiles((prev) =>
            isDirectoryBatch ? [...prev, ...newlyLoadedRegistries] : [...newlyLoadedRegistries, ...prev],
          );
          setSelectedRegistryId((prevSelected) =>
            !isDirectoryBatch || !prevSelected ? newlyLoadedRegistries[0].id : prevSelected,
          );
          if (
            !isDirectoryBatch &&
            newlyLoaded.length === 0 &&
            newlyLoadedCalInfos.length === 0 &&
            newlyLoadedCalLines.length === 0
          ) {
            setSelectedRegistryId(newlyLoadedRegistries[0].id);
            setExplorerSelectionKind('registry');
            setActiveTab('registry');
            setIsFullscreen(false);
          }
        }

        if (newlyLoadedImages.length > 0) {
          setImageFiles((prev) =>
            isDirectoryBatch ? [...prev, ...newlyLoadedImages] : [...newlyLoadedImages, ...prev],
          );
          setSelectedImageId((prevSelected) =>
            !isDirectoryBatch || !prevSelected ? newlyLoadedImages[0].id : prevSelected,
          );
          if (
            !isDirectoryBatch &&
            newlyLoaded.length === 0 &&
            newlyLoadedRegistries.length === 0 &&
            newlyLoadedCalInfos.length === 0 &&
            newlyLoadedCalLines.length === 0
          ) {
            setSelectedImageId(newlyLoadedImages[0].id);
            setExplorerSelectionKind('image');
            setActiveTab('spectrum');
            setIsFullscreen(false);
          }
        }

        if (newlyLoadedGenericFiles.length > 0) {
          setGenericFiles((prev) =>
            isDirectoryBatch
              ? [...prev, ...newlyLoadedGenericFiles]
              : [...newlyLoadedGenericFiles, ...prev],
          );
          setSelectedGenericFileId((prevSelected) =>
            !isDirectoryBatch || !prevSelected ? newlyLoadedGenericFiles[0].id : prevSelected,
          );
          if (
            !isDirectoryBatch &&
            newlyLoaded.length === 0 &&
            newlyLoadedRegistries.length === 0 &&
            newlyLoadedCalInfos.length === 0 &&
            newlyLoadedCalLines.length === 0 &&
            newlyLoadedImages.length === 0
          ) {
            setSelectedGenericFileId(newlyLoadedGenericFiles[0].id);
            setExplorerSelectionKind('generic');
            setActiveTab('spectrum');
            setIsFullscreen(false);
          }
        }

        if (
          newlyLoaded.length === 0 &&
          newlyLoadedRegistries.length === 0 &&
          newlyLoadedCalInfos.length === 0 &&
          newlyLoadedCalLines.length === 0 &&
          newlyLoadedImages.length === 0 &&
          newlyLoadedGenericFiles.length === 0 &&
          isDirectoryBatch &&
          errors.length === 0
        ) {
          setErrorMessage('No files were found in the selected folder.');
        }

        if (errors.length > 0) {
          setErrorMessage(errors.slice(0, 4).join(' · '));
        }

        // Wait for React to commit and paint the updated Explorer & views before dismissing the overlay
        await yieldToPaint();
        await yieldToPaint();
      } finally {
        setIngestionProgress(null);
      }
    },
    [allocateColor, samples, selectedId],
  );

  const activeSample = samples.find((s) => s.id === selectedId) ?? samples[0] ?? null;
  const activeRegistryFile =
    registryFiles.find((r) => r.id === selectedRegistryId) ?? registryFiles[0] ?? null;
  const activeCalInfoFile =
    calInfoFiles.find((c) => c.id === selectedCalInfoId) ?? calInfoFiles[0] ?? null;
  const activeCalLinesFile =
    calLinesFiles.find((l) => l.id === selectedCalLinesId) ?? calLinesFiles[0] ?? null;
  const activeImageFile =
    imageFiles.find((img) => img.id === selectedImageId) ?? imageFiles[0] ?? null;
  const activeGenericFile =
    genericFiles.find((gf) => gf.id === selectedGenericFileId) ?? genericFiles[0] ?? null;

  const effectiveCalLinesFiles = useMemo<LoadedCalibrationLinesFile[]>(
    () =>
      calLinesFiles.map((lns) => {
        const disabledLineKeys = lns.disabledLineKeys ?? [];
        const totalLineCount = lns.linesFile.lines.length;
        if (disabledLineKeys.length === 0) {
          return { ...lns, disabledLineKeys: undefined, totalLineCount };
        }
        return {
          ...lns,
          linesFile: filterActiveCalibrationLines(lns.linesFile, disabledLineKeys),
          disabledLineKeys,
          totalLineCount,
        };
      }),
    [calLinesFiles],
  );

  // Automatically synthesize CalInfo when a GratingCalData WDF is loaded without a matching uploaded CalInfo.txt
  useEffect(() => {
    const uploadedCals = calInfoFiles.filter((c) => !c.isBuilt);
    const sampleIds = new Set(samples.map((s) => s.id));

    const hasRealMatchForSample = (sample: LoadedSample): boolean => {
      if (uploadedCals.length === 0) return false;
      const sampleLaser = resolveCalibrationLaserWavenumber({
        wdf: sample.wdf,
        wdfFileName: sample.fileName,
      });
      const sampleWxda = sample.wdf.propertySets['WXDA'];
      const sampleGratingStr =
        typeof sampleWxda?.['GratingName'] === 'string'
          ? sampleWxda['GratingName']
          : sample.fileName;
      const sampleGratingMatch = sampleGratingStr.match(/(?:^|[^0-9])(300|600|830|1200|1500|1800|2400|3000|3600)(?:\s*l\/mm|[^0-9]|$)/i);
      const sampleGroove = sampleGratingMatch ? Number(sampleGratingMatch[1]) : null;
      const sampleStart = typeof sampleWxda?.['StartWavenumber'] === 'number' ? sampleWxda['StartWavenumber'] : null;
      const sampleEnd = typeof sampleWxda?.['EndWavenumber'] === 'number' ? sampleWxda['EndWavenumber'] : null;

      return uploadedCals.some((c) => {
        const calLaser = resolveCalibrationLaserWavenumber({
          calInfo: c.calInfo,
          calInfoFileName: c.fileName,
        });
        const laserMatches =
          sampleLaser &&
          calLaser &&
          Math.abs(sampleLaser.wavelengthNm - calLaser.wavelengthNm) <= 3;
        const grooveMatches = sampleGroove !== null && c.calInfo.grooveDensity === sampleGroove;
        const sweepMatches =
          sampleStart !== null &&
          sampleEnd !== null &&
          c.calInfo.wavenumberStart !== null &&
          c.calInfo.wavenumberEnd !== null &&
          Math.abs(sampleStart - c.calInfo.wavenumberStart) <= 2 &&
          Math.abs(sampleEnd - c.calInfo.wavenumberEnd) <= 2;
        if (sweepMatches) return true;
        if (laserMatches && grooveMatches) return true;
        if (
          sample.folderName &&
          c.folderName &&
          sample.folderName === c.folderName &&
          (laserMatches || grooveMatches)
        ) {
          return true;
        }
        return false;
      });
    };

    // Prune built CalInfos whose source WDF was unloaded or now has a real uploaded CalInfo.txt
    const staleBuiltIds = new Set<string>();
    for (const c of calInfoFiles) {
      if (!c.isBuilt || !c.sourceWdfId) continue;
      if (!sampleIds.has(c.sourceWdfId)) {
        staleBuiltIds.add(c.id);
        continue;
      }
      const srcSample = samples.find((s) => s.id === c.sourceWdfId);
      if (srcSample && hasRealMatchForSample(srcSample)) {
        staleBuiltIds.add(c.id);
      }
    }

    const toAdd: LoadedCalInfoFile[] = [];
    const defaultInstrumentSerial = activeRegistryFile?.summary.metadata.instrumentSerialNumber ?? null;

    for (const sample of samples) {
      if (!isGratingCalDataWdf(sample.wdf, sample.fileName)) continue;
      if (dismissedBuiltWdfIdsRef.current.has(sample.id)) continue;
      if (hasRealMatchForSample(sample)) continue;

      const existingBuilt = calInfoFiles.find(
        (c) => c.isBuilt && c.sourceWdfId === sample.id && !staleBuiltIds.has(c.id),
      );
      if (existingBuilt) continue;

      const matchedLnsId =
        effectiveCalLinesFiles.length > 0
          ? matchLinesFileToWdf(
              sample.wdf,
              sample.fileName,
              sample.folderName,
              null,
              effectiveCalLinesFiles,
            )
          : null;
      const matchedLns = effectiveCalLinesFiles.find((l) => l.id === matchedLnsId) ?? null;

      const disabledKeyPart = matchedLns?.disabledLineKeys
        ? matchedLns.disabledLineKeys.slice().sort().join(',')
        : '';
      const attemptKey = `${sample.id}:${matchedLns?.id ?? 'none'}:${disabledKeyPart}`;
      if (autoBuildAttemptedKeysRef.current.has(attemptKey)) continue;
      autoBuildAttemptedKeysRef.current.add(attemptKey);

      try {
        const built = buildCalInfoFromWdf(sample.wdf, {
          wdfFileName: sample.fileName,
          linesFile: matchedLns?.linesFile ?? null,
          mode: 'auto',
          instrumentSerial: defaultInstrumentSerial,
        });
        if (built) {
          toAdd.push({
            id: `cal-built-${sample.id}`,
            fileName: built.fileName,
            folderName: sample.folderName,
            sourceLabel:
              built.method === 'scansAndLines'
                ? 'Built from scans + .lns'
                : 'Built from WDF',
            calInfo: built.calInfo,
            isBuilt: true,
            buildMethod: built.method,
            sourceWdfId: sample.id,
          });
        }
      } catch {
        // Non-fatal: user can load a matching .lns or CalInfo.txt later
      }
    }

    if (staleBuiltIds.size > 0 || toAdd.length > 0) {
      setCalInfoFiles((prev) => {
        const filtered = prev.filter((c) => !staleBuiltIds.has(c.id));
        const existingIds = new Set(filtered.map((c) => c.id));
        const uniqueNew = toAdd.filter((c) => !existingIds.has(c.id));
        return [...filtered, ...uniqueNew];
      });
    }
  }, [samples, effectiveCalLinesFiles, calInfoFiles, activeRegistryFile]);

  const handleBuildCalInfoForSample = useCallback(
    (
      sampleId: string,
      linesFileId: string | null,
      mode: 'auto' | 'scans' | 'scansWeighted' = 'scans',
    ): string | null => {
      const sample = samples.find((s) => s.id === sampleId);
      if (!sample) return null;
      const linesEntry = linesFileId
        ? effectiveCalLinesFiles.find((l) => l.id === linesFileId) ?? null
        : null;

      try {
        setErrorMessage(null);
        const built = buildCalInfoFromWdf(sample.wdf, {
          wdfFileName: sample.fileName,
          linesFile: linesEntry?.linesFile ?? null,
          mode,
          instrumentSerial: activeRegistryFile?.summary.metadata.instrumentSerialNumber ?? null,
        });
        if (!built) {
          setErrorMessage(
            'Load a matching .lns calibration lines file to build a CalInfo.txt from the scans.',
          );
          return null;
        }

        dismissedBuiltWdfIdsRef.current.delete(sample.id);
        const builtId = `cal-built-${sample.id}`;
        const entry: LoadedCalInfoFile = {
          id: builtId,
          fileName: built.fileName,
          folderName: sample.folderName,
          sourceLabel:
            built.method === 'scansWeighted'
              ? `Weighted fit (${built.scansUsed} scans + .lns)`
              : built.method === 'scansAndLines'
                ? `Unweighted fit (${built.scansUsed} scans + .lns)`
                : 'Built from WDF',
          calInfo: built.calInfo,
          isBuilt: true,
          buildMethod: built.method,
          sourceWdfId: sample.id,
        };

        setCalInfoFiles((prev) => {
          const idx = prev.findIndex((c) => c.id === builtId);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = entry;
            return next;
          }
          return [...prev, entry];
        });
        return builtId;
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'Unable to build CalInfo from the loaded scans and .lns file.',
        );
        return null;
      }
    },
    [samples, effectiveCalLinesFiles, activeRegistryFile],
  );

  const handleDownloadCalInfo = useCallback((calFile: LoadedCalInfoFile) => {
    const txt = formatGratingCalInfoText(calFile.calInfo);
    const safeName = /\.txt$/i.test(calFile.fileName)
      ? calFile.fileName
      : `${calFile.fileName}.txt`;
    triggerDownload(txt, safeName, 'text/plain;charset=utf-8');
  }, []);

  const handleSelectSample = (id: string) => {
    setSelectedId(id);
    setExplorerSelectionKind('wdf');
    const clickedSample = samples.find((s) => s.id === id) ?? null;
    const lightSealPair = clickedSample ? findLightSealPair(clickedSample, samples) : null;
    if (lightSealPair && clickedSample) {
      const pairAlreadyVisible = clickedSample.visible && lightSealPair.visible;
      if (!pairAlreadyVisible) {
        setUnnormalizedOverlayKey((prev) => prev + 1);
      }
      setSamples((prev) => {
        const visibleList = prev.filter((s) => s.visible);
        if (visibleList.length <= 1) {
          return prev.map((s) => ({
            ...s,
            visible: s.id === id || s.id === lightSealPair.id,
          }));
        }
        return prev.map((s) =>
          s.id === id || s.id === lightSealPair.id ? { ...s, visible: true } : s,
        );
      });
    } else {
      setSamples((prev) => {
        const visibleList = prev.filter((s) => s.visible);
        if (visibleList.length <= 1) {
          return prev.map((s) => ({ ...s, visible: s.id === id }));
        }
        return prev.map((s) => (s.id === id ? { ...s, visible: true } : s));
      });
    }
    if (activeTab === 'registry' || activeTab === 'report') {
      setActiveTab('spectrum');
    }
    setErrorMessage(null);
  };

  const handleSelectRegistryFile = (id: string) => {
    setSelectedRegistryId(id);
    setExplorerSelectionKind('registry');
    const clickedReg = registryFiles.find((r) => r.id === id);
    if (activeTab === 'report' && clickedReg?.summary.activeSystemRoot) {
      setReportRegistryOverrideId(id);
    } else {
      setActiveTab('registry');
    }
    setIsFullscreen(false);
    setErrorMessage(null);
  };

  const handleSelectCalInfoFile = (id: string) => {
    setSelectedCalInfoId(id);
    setExplorerSelectionKind('calInfo');
    setActiveTab('spectrum');
    setIsFullscreen(false);
    setErrorMessage(null);
  };

  const handleSelectCalLinesFile = (id: string) => {
    setSelectedCalLinesId(id);
    setExplorerSelectionKind('calLines');
    setActiveTab('spectrum');
    setIsFullscreen(false);
    setErrorMessage(null);
  };

  const handleToggleCalLineKey = useCallback((fileId: string, lineKey: string) => {
    setCalLinesFiles((prev) =>
      prev.map((lns) => {
        if (lns.id !== fileId) return lns;
        const curr = new Set(lns.disabledLineKeys ?? []);
        if (curr.has(lineKey)) {
          curr.delete(lineKey);
        } else {
          curr.add(lineKey);
        }
        const nextDisabled = Array.from(curr);
        return {
          ...lns,
          disabledLineKeys: nextDisabled.length > 0 ? nextDisabled : undefined,
        };
      }),
    );
  }, []);

  const handleSetAllCalLineKeysDisabled = useCallback((fileId: string, disabled: boolean) => {
    setCalLinesFiles((prev) =>
      prev.map((lns) => {
        if (lns.id !== fileId) return lns;
        if (!disabled) {
          return { ...lns, disabledLineKeys: undefined };
        }
        const allKeys = Array.from(
          new Set(lns.linesFile.lines.map((entry) => getCalibrationLineKey(entry.wavenumberCm1))),
        );
        return {
          ...lns,
          disabledLineKeys: allKeys.length > 0 ? allKeys : undefined,
        };
      }),
    );
  }, []);

  const handleSelectImageFile = (id: string) => {
    setSelectedImageId(id);
    setExplorerSelectionKind('image');
    setActiveTab('spectrum');
    setIsFullscreen(false);
    setErrorMessage(null);
  };

  const handleSelectGenericFile = (id: string) => {
    setSelectedGenericFileId(id);
    setExplorerSelectionKind('generic');
    setActiveTab('spectrum');
    setIsFullscreen(false);
    setErrorMessage(null);
  };

  const handleImageDimensionsResolved = useCallback(
    (id: string, width: number, height: number) => {
      setImageFiles((prev) =>
        prev.map((img) =>
          img.id === id && (img.width !== width || img.height !== height)
            ? { ...img, width, height }
            : img,
        ),
      );
    },
    [],
  );

  const handleToggleSampleVisible = (id: string) => {
    setSamples((prev) =>
      prev.map((s) => (s.id === id ? { ...s, visible: !s.visible } : s)),
    );
  };

  const handleUnloadSample = (id: string) => {
    setSamples((prev) => {
      const remaining = prev.filter((s) => s.id !== id);
      if (selectedId === id) {
        setSelectedId(remaining[0]?.id ?? null);
      }
      return remaining;
    });
  };

  const handleUnloadSamples = (ids: string[]) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    setSamples((prev) => {
      const remaining = prev.filter((s) => !idSet.has(s.id));
      if (selectedId && idSet.has(selectedId)) {
        setSelectedId(remaining[0]?.id ?? null);
      }
      return remaining;
    });
  };

  const handleUnloadRegistryFile = (id: string) => {
    setRegistryFiles((prev) => {
      const remaining = prev.filter((r) => r.id !== id);
      if (selectedRegistryId === id) {
        setSelectedRegistryId(remaining[0]?.id ?? null);
      }
      if (reportRegistryOverrideId === id) {
        setReportRegistryOverrideId(null);
      }
      if (remaining.length === 0 && explorerSelectionKind === 'registry' && samples.length > 0) {
        setExplorerSelectionKind('wdf');
      }
      return remaining;
    });
  };

  const handleUnloadCalInfoFile = (id: string) => {
    setCalInfoFiles((prev) => {
      const target = prev.find((c) => c.id === id);
      if (target?.isBuilt && target.sourceWdfId) {
        dismissedBuiltWdfIdsRef.current.add(target.sourceWdfId);
      }
      const remaining = prev.filter((c) => c.id !== id);
      if (selectedCalInfoId === id) {
        setSelectedCalInfoId(remaining[0]?.id ?? null);
      }
      if (remaining.length === 0 && explorerSelectionKind === 'calInfo' && samples.length > 0) {
        setExplorerSelectionKind('wdf');
      }
      return remaining;
    });
  };

  const handleUnloadCalLinesFile = (id: string) => {
    setCalLinesFiles((prev) => {
      const remaining = prev.filter((c) => c.id !== id);
      if (selectedCalLinesId === id) {
        setSelectedCalLinesId(remaining[0]?.id ?? null);
      }
      if (remaining.length === 0 && explorerSelectionKind === 'calLines') {
        setExplorerSelectionKind(
          samples.length > 0 ? 'wdf' : calInfoFiles.length > 0 ? 'calInfo' : 'wdf',
        );
      }
      return remaining;
    });
  };

  const handleUnloadImageFile = (id: string) => {
    setImageFiles((prev) => {
      const target = prev.find((img) => img.id === id);
      if (target) {
        if (target.objectUrl.startsWith('blob:')) {
          URL.revokeObjectURL(target.objectUrl);
        }
        activeImageUrlsRef.current.delete(target.objectUrl);
      }
      const remaining = prev.filter((img) => img.id !== id);
      if (selectedImageId === id) {
        setSelectedImageId(remaining[0]?.id ?? null);
      }
      if (remaining.length === 0 && explorerSelectionKind === 'image') {
        setIsFullscreen(false);
        setExplorerSelectionKind(samples.length > 0 ? 'wdf' : calInfoFiles.length > 0 ? 'calInfo' : 'wdf');
      }
      return remaining;
    });
  };

  const handleUnloadGenericFile = (id: string) => {
    setGenericFiles((prev) => {
      const remaining = prev.filter((gf) => gf.id !== id);
      if (selectedGenericFileId === id) {
        setSelectedGenericFileId(remaining[0]?.id ?? null);
      }
      if (remaining.length === 0 && explorerSelectionKind === 'generic') {
        setExplorerSelectionKind(
          samples.length > 0 ? 'wdf' : imageFiles.length > 0 ? 'image' : 'wdf',
        );
      }
      return remaining;
    });
  };

  const handleSetSamplesVisible = (ids: string[], visible: boolean) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    setSamples((prev) =>
      prev.map((s) => (idSet.has(s.id) ? { ...s, visible } : s)),
    );
    if (visible) {
      setSelectedId((curr) => curr ?? ids[0]);
    }
  };

  const handleUnloadFolder = (folderPath: string) => {
    setSamples((prev) => {
      const remaining = prev.filter((s) => !isFolderOrDescendant(s.folderName, folderPath));
      if (selectedId && !remaining.some((s) => s.id === selectedId)) {
        setSelectedId(remaining[0]?.id ?? null);
      }
      return remaining;
    });
    setRegistryFiles((prev) => {
      const remaining = prev.filter((r) => !isFolderOrDescendant(r.folderName, folderPath));
      if (selectedRegistryId && !remaining.some((r) => r.id === selectedRegistryId)) {
        setSelectedRegistryId(remaining[0]?.id ?? null);
      }
      if (reportRegistryOverrideId && !remaining.some((r) => r.id === reportRegistryOverrideId)) {
        setReportRegistryOverrideId(null);
      }
      return remaining;
    });
    setCalInfoFiles((prev) => {
      const remaining = prev.filter((c) => !isFolderOrDescendant(c.folderName, folderPath));
      if (selectedCalInfoId && !remaining.some((c) => c.id === selectedCalInfoId)) {
        setSelectedCalInfoId(remaining[0]?.id ?? null);
      }
      if (remaining.length === 0 && explorerSelectionKind === 'calInfo') {
        setExplorerSelectionKind('wdf');
      }
      return remaining;
    });
    setCalLinesFiles((prev) => {
      const remaining = prev.filter((c) => !isFolderOrDescendant(c.folderName, folderPath));
      if (selectedCalLinesId && !remaining.some((c) => c.id === selectedCalLinesId)) {
        setSelectedCalLinesId(remaining[0]?.id ?? null);
      }
      if (remaining.length === 0 && explorerSelectionKind === 'calLines') {
        setExplorerSelectionKind('wdf');
      }
      return remaining;
    });
    setImageFiles((prev) => {
      const removed = prev.filter((img) => isFolderOrDescendant(img.folderName, folderPath));
      for (const img of removed) {
        if (img.objectUrl.startsWith('blob:')) {
          URL.revokeObjectURL(img.objectUrl);
        }
        activeImageUrlsRef.current.delete(img.objectUrl);
      }
      const remaining = prev.filter((img) => !isFolderOrDescendant(img.folderName, folderPath));
      if (selectedImageId && !remaining.some((img) => img.id === selectedImageId)) {
        setSelectedImageId(remaining[0]?.id ?? null);
      }
      if (remaining.length === 0 && explorerSelectionKind === 'image') {
        setIsFullscreen(false);
        setExplorerSelectionKind('wdf');
      }
      return remaining;
    });
    setGenericFiles((prev) => {
      const remaining = prev.filter((gf) => !isFolderOrDescendant(gf.folderName, folderPath));
      if (selectedGenericFileId && !remaining.some((gf) => gf.id === selectedGenericFileId)) {
        setSelectedGenericFileId(remaining[0]?.id ?? null);
      }
      if (remaining.length === 0 && explorerSelectionKind === 'generic') {
        setExplorerSelectionKind('wdf');
      }
      return remaining;
    });
  };

  const handleSetAllVisible = (visible: boolean) => {
    setSamples((prev) => {
      if (visible) {
        return prev.map((s) => ({ ...s, visible: true }));
      }
      const keepId = selectedId ?? prev[0]?.id ?? null;
      return prev.map((s) => ({ ...s, visible: s.id === keepId }));
    });
  };

  const handleChangeSampleColor = (id: string, color: string) => {
    setSamples((prev) => prev.map((s) => (s.id === id ? { ...s, color } : s)));
  };

  const handleCreateDerivedSample = useCallback(
    ({ fileName, wdf, formulaLabel }: { fileName: string; wdf: WdfFile; formulaLabel: string }) => {
      const id = `calc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const newSample: LoadedSample = {
        id,
        fileName,
        folderName: null,
        sourceLabel: formulaLabel,
        bytes: new Uint8Array(0),
        wdf,
        visible: true,
        color: allocateColor(),
      };
      setSamples((prev) => {
        const visibleCount = prev.filter((s) => s.visible).length;
        if (visibleCount <= 1) {
          return [newSample, ...prev.map((s) => ({ ...s, visible: false }))];
        }
        return [newSample, ...prev];
      });
      setSelectedId(id);
      setExplorerSelectionKind('wdf');
      setErrorMessage(null);
    },
    [allocateColor],
  );

  // Ensure PWA build can never display hidden demo-only tabs
  const effectiveTab: ActiveTab =
    IS_PWA_BUILD && activeTab === 'blocks' ? 'spectrum' : activeTab;

  const showCalLinesMain =
    effectiveTab === 'spectrum' &&
    Boolean(activeCalLinesFile) &&
    (explorerSelectionKind === 'calLines' ||
      (!activeSample && !activeCalInfoFile && !activeImageFile && !activeGenericFile));

  const showImageMain =
    effectiveTab === 'spectrum' &&
    Boolean(activeImageFile) &&
    (explorerSelectionKind === 'image' ||
      (!activeSample &&
        !activeCalInfoFile &&
        explorerSelectionKind !== 'generic' &&
        explorerSelectionKind !== 'calLines'));

  const showGenericMain =
    effectiveTab === 'spectrum' &&
    Boolean(activeGenericFile) &&
    (explorerSelectionKind === 'generic' ||
      (!activeSample && !activeCalInfoFile && !activeImageFile && !activeCalLinesFile));

  const showChartFullscreen =
    isFullscreen && effectiveTab === 'spectrum' && (Boolean(activeSample) || showImageMain);

  useEffect(() => {
    if (!showChartFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showChartFullscreen]);

  const handleSelectTab = (tab: ActiveTab) => {
    setActiveTab(tab);
    if (tab !== 'spectrum') {
      setIsFullscreen(false);
    }
    if (tab === 'registry' && registryFiles.length > 0) {
      setExplorerSelectionKind('registry');
    } else if (tab !== 'registry' && samples.length > 0) {
      setExplorerSelectionKind('wdf');
    }
  };

  return (
    <div
      className="min-h-screen lg:h-screen flex flex-col bg-slate-50 text-slate-900"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingFile(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingFile(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingFile(false);
        const dt = e.dataTransfer;
        setIngestionProgress({
          phase: 'scanning',
          processed: 0,
          total: 0,
          currentFile: 'Scanning dropped files and subfolders…',
          spectraCount: 0,
          registryCount: 0,
          calInfoCount: 0,
          calLinesCount: 0,
          imageCount: 0,
          otherFilesCount: 0,
          skippedCount: 0,
        });
        void (async () => {
          try {
            const { files, fromDirectory } = await extractFilesFromDataTransfer(dt);
            await ingestFiles(files, fromDirectory);
          } catch (err) {
            setIngestionProgress(null);
            setErrorMessage(
              err instanceof Error ? err.message : 'Unable to read dropped files or folder.',
            );
          }
        })();
      }}
    >
      {/* Standard Multi-File Picker (.wdf spectra, .lns line lists, CalInfo.txt, .reg/.rrg registries, and .bmp/.jpg/.png images) */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".wdf,.reg,.rrg,.txt,.lns,.bmp,.jpg,.jpeg,.png,*/*"
        className="hidden"
        aria-label="Upload Renishaw WDF, Registry, or Image file"
        onChange={(e) => {
          const files = e.target.files
            ? Array.from(e.target.files).map((file) => ({ file, folderName: null }))
            : [];
          void ingestFiles(files, false);
          e.target.value = '';
        }}
      />

      {/* Dedicated Registry File Picker (.reg / .rrg) */}
      <input
        ref={registryFileInputRef}
        type="file"
        multiple
        accept=".reg,.rrg"
        className="hidden"
        aria-label="Upload Windows or Renishaw WiRE Registry file"
        onChange={(e) => {
          const files = e.target.files
            ? Array.from(e.target.files).map((file) => ({ file, folderName: null }))
            : [];
          void ingestFiles(files, false, true);
          e.target.value = '';
        }}
      />

      {/* Dedicated Grating Calibration File Picker (*_CalInfo.txt) */}
      <input
        ref={calInfoFileInputRef}
        type="file"
        multiple
        accept=".txt,*/*"
        className="hidden"
        aria-label="Upload Renishaw Grating CalInfo file"
        onChange={(e) => {
          const files = e.target.files
            ? Array.from(e.target.files).map((file) => ({ file, folderName: null }))
            : [];
          void ingestFiles(files, false);
          e.target.value = '';
        }}
      />

      {/* Dedicated Calibration Lines File Picker (.lns / .txt) */}
      <input
        ref={calLinesFileInputRef}
        type="file"
        multiple
        accept=".lns,.txt,*/*"
        className="hidden"
        aria-label="Upload Renishaw calibration lines (.lns) file"
        onChange={(e) => {
          const files = e.target.files
            ? Array.from(e.target.files).map((file) => ({ file, folderName: null }))
            : [];
          void ingestFiles(files, false);
          e.target.value = '';
        }}
      />

      {/* Directory Picker (loads .wdf spectra and .reg / .rrg registry files in the chosen folder & subfolders) */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        // @ts-expect-error non-standard webkitdirectory attribute supported by Chromium, Firefox, Safari
        webkitdirectory=""
        directory=""
        className="hidden"
        aria-label="Upload Renishaw WDF or Registry folder"
        onChange={(e) => {
          const files = e.target.files
            ? Array.from(e.target.files).map((file) => ({
                file,
                folderName: extractFolderFromPath(file.webkitRelativePath),
              }))
            : [];
          void ingestFiles(files, true);
          e.target.value = '';
        }}
      />

      <TopBar
        activeTab={effectiveTab}
        onSelectTab={handleSelectTab}
        isPwaBuild={IS_PWA_BUILD}
      />

      {errorMessage && (
        <div
          role="alert"
          className="bg-red-50 border-b border-red-200 px-4 lg:px-6 py-2.5 flex items-center justify-between gap-3 text-xs text-red-800"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" aria-hidden="true" />
            <span className="truncate">{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            aria-label="Dismiss error"
            className="text-red-600 hover:text-red-900 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="flex-1 flex flex-col lg:flex-row min-h-0">
        {!showChartFullscreen && (
          <Sidebar
            samples={samples}
            registryFiles={registryFiles}
            calInfoFiles={calInfoFiles}
            calLinesFiles={calLinesFiles}
            imageFiles={imageFiles}
            genericFiles={genericFiles}
            selectedId={activeSample?.id ?? null}
            selectedRegistryId={activeRegistryFile?.id ?? null}
            selectedCalInfoId={activeCalInfoFile?.id ?? null}
            selectedCalLinesId={activeCalLinesFile?.id ?? null}
            selectedImageId={activeImageFile?.id ?? null}
            selectedGenericFileId={activeGenericFile?.id ?? null}
            activeSelectionKind={explorerSelectionKind}
            onSelectSample={handleSelectSample}
            onSelectRegistryFile={handleSelectRegistryFile}
            onSelectCalInfoFile={handleSelectCalInfoFile}
            onSelectCalLinesFile={handleSelectCalLinesFile}
            onSelectImageFile={handleSelectImageFile}
            onSelectGenericFile={handleSelectGenericFile}
            onToggleSampleVisible={handleToggleSampleVisible}
            onSetSamplesVisible={handleSetSamplesVisible}
            onUnloadSample={handleUnloadSample}
            onUnloadSamples={handleUnloadSamples}
            onUnloadRegistryFile={handleUnloadRegistryFile}
            onUnloadCalInfoFile={handleUnloadCalInfoFile}
            onUnloadCalLinesFile={handleUnloadCalLinesFile}
            onUnloadImageFile={handleUnloadImageFile}
            onUnloadGenericFile={handleUnloadGenericFile}
            onUnloadFolder={handleUnloadFolder}
            onSetAllVisible={handleSetAllVisible}
            onChangeSampleColor={handleChangeSampleColor}
            onOpenFileClick={() => fileInputRef.current?.click()}
            onOpenFolderClick={() => folderInputRef.current?.click()}
            isDraggingFile={isDraggingFile}
          />
        )}

        <main
          className={`flex-1 min-w-0 bg-slate-50 ${
            showChartFullscreen || showImageMain || showGenericMain || showCalLinesMain
              ? 'flex flex-col overflow-hidden'
              : 'lg:overflow-y-auto'
          }`}
        >
          {isLoadingSamples ? (
            <div className="p-8 max-w-md space-y-3">
              <div className="flex items-center gap-2 text-sm text-slate-700 font-medium">
                <Loader2 className="w-4 h-4 animate-spin text-blue-600 shrink-0" aria-hidden="true" />
                <span>
                  {defaultSystemProgress?.phase === 'parsing'
                    ? 'Parsing default Renishaw demo system…'
                    : 'Loading default Renishaw demo system…'}
                </span>
              </div>
              {defaultSystemProgress && defaultSystemProgress.total > 0 && (
                <div className="space-y-1.5">
                  <div className="h-1.5 w-full rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-150"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round((defaultSystemProgress.completed / defaultSystemProgress.total) * 100),
                        )}%`,
                      }}
                    />
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-500">
                    {defaultSystemProgress.completed} / {defaultSystemProgress.total} files
                  </div>
                </div>
              )}
              <div>
                <button
                  type="button"
                  onClick={handleSkipDefaultSystem}
                  className="px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer transition-colors"
                >
                  Skip demo files
                </button>
              </div>
            </div>
          ) : effectiveTab === 'registry' ? (
            <RegistryView
              samples={samples}
              activeSampleId={activeSample?.id ?? null}
              registryFiles={registryFiles}
              activeRegistryId={activeRegistryFile?.id ?? null}
              onSelectRegistryFile={handleSelectRegistryFile}
              onOpenRegistryFileClick={() => registryFileInputRef.current?.click()}
              onSelectSampleInSpectrum={(id) => {
                handleSelectSample(id);
                setActiveTab('spectrum');
              }}
            />
          ) : effectiveTab === 'report' ? (
            <ReportView
              samples={samples}
              registryFiles={registryFiles}
              selectedReportRegistryId={reportRegistryOverrideId}
              onSelectReportRegistryId={(id) => setReportRegistryOverrideId(id)}
              onSelectSampleInSpectrum={(id) => {
                handleSelectSample(id);
                setActiveTab('spectrum');
              }}
              onOpenRegistryFileClick={() => registryFileInputRef.current?.click()}
              onOpenFolderClick={() => folderInputRef.current?.click()}
            />
          ) : showImageMain && activeImageFile ? (
            <div className={`flex-1 min-h-0 flex flex-col ${showChartFullscreen ? 'p-2' : 'p-3'}`}>
              <ImageView
                image={activeImageFile}
                allImages={imageFiles}
                onSelectImage={handleSelectImageFile}
                onImageDimensionsResolved={handleImageDimensionsResolved}
                onBackToSpectrum={
                  activeSample
                    ? () => {
                        setIsFullscreen(false);
                        setExplorerSelectionKind('wdf');
                      }
                    : undefined
                }
                isFullscreen={showChartFullscreen}
                onToggleFullscreen={() => setIsFullscreen((prev) => !prev)}
              />
            </div>
          ) : showCalLinesMain && activeCalLinesFile ? (
            <div className="flex-1 min-h-0 flex flex-col p-3">
              <CalLinesEditorView
                file={activeCalLinesFile}
                allCalLinesFiles={calLinesFiles}
                onSelectFile={handleSelectCalLinesFile}
                onToggleLineKey={handleToggleCalLineKey}
                onSetAllLinesDisabled={handleSetAllCalLineKeysDisabled}
                onBackToSpectrum={
                  activeSample
                    ? () => {
                        setIsFullscreen(false);
                        setExplorerSelectionKind('wdf');
                      }
                    : undefined
                }
              />
            </div>
          ) : showGenericMain && activeGenericFile ? (
            <div className="flex-1 min-h-0 flex flex-col p-3">
              <GenericFileView
                file={activeGenericFile}
                allTextFiles={genericFiles.filter((gf) => gf.kind === 'text')}
                onSelectFile={handleSelectGenericFile}
                onBackToSpectrum={
                  activeSample
                    ? () => {
                        setIsFullscreen(false);
                        setExplorerSelectionKind('wdf');
                      }
                    : undefined
                }
              />
            </div>
          ) : effectiveTab === 'spectrum' &&
            activeCalInfoFile &&
            (explorerSelectionKind === 'calInfo' || !activeSample) ? (
            <StandaloneCalInfoView
              calInfoFile={activeCalInfoFile}
              allCalInfoFiles={calInfoFiles}
              registryFiles={registryFiles}
              samples={samples}
              calLinesFiles={effectiveCalLinesFiles}
              onDownloadCalInfo={handleDownloadCalInfo}
              onBackToSpectrum={activeSample ? () => setExplorerSelectionKind('wdf') : undefined}
            />
          ) : !activeSample ? (
            <div className="p-8 max-w-xl mx-auto mt-8">
              <div className="bg-white border border-slate-200 rounded p-8 text-center space-y-4">
                <div className="space-y-1.5">
                  <h1 className="text-base font-semibold text-slate-900">
                    Open Renishaw Spectra or Registry Exports
                  </h1>
                  <p className="text-xs text-slate-500">
                    Load <span className="font-mono">.wdf</span> Raman spectra,{' '}
                    <span className="font-mono">.reg</span> / <span className="font-mono">.rrg</span>{' '}
                    WiRE registry exports, open a folder with subfolders, or drag and drop files anywhere onto this window.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium cursor-pointer transition-colors"
                  >
                    <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Open Files</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => folderInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium cursor-pointer transition-colors"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
                    <span>Open Folder</span>
                  </button>
                </div>
              </div>
            </div>
          ) : effectiveTab === 'spectrum' ? (
            <SpectrumView
              samples={samples}
              activeSampleId={activeSample.id}
              wdf={activeSample.wdf}
              fileName={activeSample.fileName}
              calInfoFiles={calInfoFiles}
              registryFiles={registryFiles}
              onOpenCalInfoClick={() => calInfoFileInputRef.current?.click()}
              onBuildCalInfo={handleBuildCalInfoForSample}
              onDownloadCalInfo={handleDownloadCalInfo}
              calLinesFiles={effectiveCalLinesFiles}
              onOpenCalLinesClick={() => calLinesFileInputRef.current?.click()}
              onSelectCalLinesFile={handleSelectCalLinesFile}
              targetUnit={targetUnit}
              onChangeTargetUnit={setTargetUnit}
              baselineEnabled={baselineEnabled}
              onToggleBaseline={() => setBaselineEnabled((prev) => !prev)}
              baselineStrength={baselineStrength}
              onChangeBaselineStrength={setBaselineStrength}
              smoothEnabled={smoothEnabled}
              onToggleSmooth={() => setSmoothEnabled((prev) => !prev)}
              smoothStrength={smoothStrength}
              onChangeSmoothStrength={setSmoothStrength}
              onToggleSampleVisible={handleToggleSampleVisible}
              onSetAllVisible={handleSetAllVisible}
              onChangeSampleColor={handleChangeSampleColor}
              onCreateDerivedSample={handleCreateDerivedSample}
              unnormalizedOverlayKey={unnormalizedOverlayKey}
              isFullscreen={showChartFullscreen}
              onToggleFullscreen={() => setIsFullscreen((prev) => !prev)}
            />
          ) : effectiveTab === 'instrument' ? (
            <InstrumentView wdf={activeSample.wdf} rawBytes={activeSample.bytes} />
          ) : (
            <BlockMapView wdf={activeSample.wdf} rawBytes={activeSample.bytes} />
          )}
        </main>
      </div>
      <OfflineIndicator />

      {/* Full-viewport Loading & Analysis Overlay while files/folders are being parsed */}
      {ingestionProgress && (
        <div
          role="status"
          aria-live="polite"
          aria-busy="true"
          data-testid="ingestion-loading-overlay"
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-md shadow-xl overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center gap-2.5">
              <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <h2 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
                  {ingestionProgress.phase === 'scanning'
                    ? 'Scanning Folder Contents'
                    : ingestionProgress.phase === 'finalizing'
                      ? 'Preparing Workspace'
                      : 'Loading & Analysing Files'}
                </h2>
              </div>
              {ingestionProgress.total > 0 && (
                <span className="text-xs font-mono font-semibold tabular-nums text-blue-700 shrink-0">
                  {Math.round((ingestionProgress.processed / ingestionProgress.total) * 100)}%
                </span>
              )}
            </div>

            <div className="p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums">
                <span className="text-slate-700 font-medium">
                  {ingestionProgress.total > 0
                    ? `${ingestionProgress.processed.toLocaleString()} / ${ingestionProgress.total.toLocaleString()} files`
                    : 'Discovering subfolders…'}
                </span>
                <span className="text-[11px] text-slate-500">
                  {ingestionProgress.phase === 'finalizing' ? 'Almost ready' : 'Please wait'}
                </span>
              </div>

              <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden border border-slate-200/80">
                {ingestionProgress.total > 0 ? (
                  <div
                    className="h-full bg-blue-600 transition-[width] duration-150 ease-out"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.max(2, (ingestionProgress.processed / ingestionProgress.total) * 100),
                      ).toFixed(1)}%`,
                    }}
                  />
                ) : (
                  <div className="h-full w-1/3 bg-blue-600 animate-pulse rounded-full" />
                )}
              </div>

              <div
                className="text-[11px] font-mono text-slate-600 bg-slate-50 border border-slate-200/80 rounded px-2.5 py-1.5 truncate"
                title={ingestionProgress.currentFile}
              >
                {ingestionProgress.currentFile || 'Reading files…'}
              </div>

              {ingestionProgress.total > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
                  <span>
                    Spectra:{' '}
                    <span className="font-semibold text-slate-800">
                      {ingestionProgress.spectraCount}
                    </span>
                  </span>
                  <span>
                    Registries:{' '}
                    <span className="font-semibold text-slate-800">
                      {ingestionProgress.registryCount}
                    </span>
                  </span>
                  {ingestionProgress.calInfoCount > 0 && (
                    <span>
                      CalInfo:{' '}
                      <span className="font-semibold text-slate-800">
                        {ingestionProgress.calInfoCount}
                      </span>
                    </span>
                  )}
                  {ingestionProgress.calLinesCount > 0 && (
                    <span>
                      Lines (.lns):{' '}
                      <span className="font-semibold text-slate-800">
                        {ingestionProgress.calLinesCount}
                      </span>
                    </span>
                  )}
                  {ingestionProgress.imageCount > 0 && (
                    <span>
                      Images:{' '}
                      <span className="font-semibold text-slate-800">
                        {ingestionProgress.imageCount}
                      </span>
                    </span>
                  )}
                  {ingestionProgress.otherFilesCount > 0 && (
                    <span>
                      Other files:{' '}
                      <span className="font-semibold text-slate-800">
                        {ingestionProgress.otherFilesCount}
                      </span>
                    </span>
                  )}
                  {ingestionProgress.skippedCount > 0 && (
                    <span>
                      Hidden skipped:{' '}
                      <span className="font-semibold text-slate-700">
                        {ingestionProgress.skippedCount}
                      </span>
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
