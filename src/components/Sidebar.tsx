import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Crosshair,
  Eye,
  EyeOff,
  File as FileIcon,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  GripVertical,
  Image as ImageIcon,
  Ruler,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  collectAvailableExplorerLasers,
  filterExplorerFiles,
  type ExplorerFileTypeFilter,
} from '../lib/explorerFilter';
import {
  buildExplorerTree,
  collectVisibleTreeSampleIds,
  isFolderNodeExpanded,
  isFolderOrDescendant,
  type ExplorerFolderNode,
} from '../lib/explorerTree';
import { stripWdfExtension } from '../lib/format';
import { formatGenericByteSize, type LoadedGenericFile } from '../lib/genericFiles';
import { formatImageByteSize, type LoadedImageFile } from '../lib/imageFiles';
import {
  findMostRecentRrgIds,
  formatRrgModifiedDate,
  isRrgFileName,
} from '../lib/registryBackup';
import type { BuiltCalInfoMethod, CalibrationLinesFile, GratingCalInfo, WdfFile } from '../lib/wdf';
import type { ParsedRegistry, RegistryAnalysisSummary } from '../registry';
import { TRACE_COLOR_PALETTE, TraceColorPicker } from './TraceColorPicker';

export { TRACE_COLOR_PALETTE, type LoadedGenericFile, type LoadedImageFile };

export interface LoadedSample {
  id: string;
  fileName: string;
  folderName: string | null;
  sourceLabel: string;
  bytes: Uint8Array;
  wdf: WdfFile;
  visible: boolean;
  color: string;
}

export interface LoadedRegistryFile {
  id: string;
  fileName: string;
  folderName: string | null;
  sourceLabel: string;
  bytes: Uint8Array;
  parsed: ParsedRegistry;
  summary: RegistryAnalysisSummary;
  /** File modified timestamp in Unix epoch ms (from File.lastModified or system manifest). */
  lastModified?: number | null;
  /** True when `lastModified` includes real clock time (user-selected files); false for date-only fallback. */
  lastModifiedHasTime?: boolean;
}

export interface LoadedCalInfoFile {
  id: string;
  fileName: string;
  folderName: string | null;
  sourceLabel: string;
  calInfo: GratingCalInfo;
  isBuilt?: boolean;
  buildMethod?: BuiltCalInfoMethod;
  sourceWdfId?: string;
}

export interface LoadedCalibrationLinesFile {
  id: string;
  fileName: string;
  folderName: string | null;
  sourceLabel: string;
  linesFile: CalibrationLinesFile;
  rawText?: string;
  byteLength?: number;
  disabledLineKeys?: string[];
  totalLineCount?: number;
}

export type ExplorerSelectionKind = 'wdf' | 'registry' | 'calInfo' | 'calLines' | 'image' | 'generic';

interface SidebarProps {
  samples: LoadedSample[];
  registryFiles: LoadedRegistryFile[];
  calInfoFiles?: LoadedCalInfoFile[];
  calLinesFiles?: LoadedCalibrationLinesFile[];
  imageFiles?: LoadedImageFile[];
  genericFiles?: LoadedGenericFile[];
  selectedId: string | null;
  selectedRegistryId: string | null;
  selectedCalInfoId?: string | null;
  selectedCalLinesId?: string | null;
  selectedImageId?: string | null;
  selectedGenericFileId?: string | null;
  activeSelectionKind: ExplorerSelectionKind;
  onSelectSample: (id: string) => void;
  onSelectRegistryFile: (id: string) => void;
  onSelectCalInfoFile?: (id: string) => void;
  onSelectCalLinesFile?: (id: string) => void;
  onSelectImageFile?: (id: string) => void;
  onSelectGenericFile?: (id: string) => void;
  onToggleSampleVisible: (id: string) => void;
  onSetSamplesVisible: (ids: string[], visible: boolean) => void;
  onUnloadSample: (id: string) => void;
  onUnloadSamples: (ids: string[]) => void;
  onUnloadRegistryFile: (id: string) => void;
  onUnloadCalInfoFile?: (id: string) => void;
  onUnloadCalLinesFile?: (id: string) => void;
  onUnloadImageFile?: (id: string) => void;
  onUnloadGenericFile?: (id: string) => void;
  onUnloadFolder: (folderName: string) => void;
  onSetAllVisible: (visible: boolean) => void;
  onChangeSampleColor: (id: string, color: string) => void;
  onOpenFileClick: () => void;
  onOpenFolderClick: () => void;
  isDraggingFile: boolean;
}

type PendingUnload =
  | { type: 'file'; id: string; label: string }
  | { type: 'registry'; id: string; label: string }
  | { type: 'calInfo'; id: string; label: string }
  | { type: 'calLines'; id: string; label: string }
  | { type: 'image'; id: string; label: string }
  | { type: 'generic'; id: string; label: string }
  | { type: 'folder'; folderName: string; fileCount: number }
  | { type: 'batch'; ids: string[] };

const DEFAULT_SIDEBAR_WIDTH = 320;
const MIN_SIDEBAR_WIDTH = 256;
const MAX_SIDEBAR_WIDTH = 680;

function formatTimestamp(iso: string | null): string {
  if (!iso) return '—';
  return iso.replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
}

function formatPowerMw(mw: number): string {
  return `${Number(mw.toFixed(2))} mW`;
}

function formatCalibrationStateLabel(state: RegistryAnalysisSummary['calibration']['state']): string {
  switch (state) {
    case 'calibrated':
      return 'Calibrated';
    case 'partial':
      return 'Partial';
    case 'uncalibrated':
      return 'Uncalibrated';
    default:
      return 'Unknown';
  }
}

export function Sidebar({
  samples,
  registryFiles,
  calInfoFiles = [],
  calLinesFiles = [],
  imageFiles = [],
  genericFiles = [],
  selectedId,
  selectedRegistryId,
  selectedCalInfoId = null,
  selectedCalLinesId = null,
  selectedImageId = null,
  selectedGenericFileId = null,
  activeSelectionKind,
  onSelectSample,
  onSelectRegistryFile,
  onSelectCalInfoFile,
  onSelectCalLinesFile,
  onSelectImageFile,
  onSelectGenericFile,
  onToggleSampleVisible,
  onSetSamplesVisible,
  onUnloadSample,
  onUnloadSamples,
  onUnloadRegistryFile,
  onUnloadCalInfoFile,
  onUnloadCalLinesFile,
  onUnloadImageFile,
  onUnloadGenericFile,
  onUnloadFolder,
  onSetAllVisible,
  onChangeSampleColor,
  onOpenFileClick,
  onOpenFolderClick,
  isDraggingFile,
}: SidebarProps) {
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [laserExpanded, setLaserExpanded] = useState(false);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [multiSelectedIds, setMultiSelectedIds] = useState<string[]>([]);
  const [selectionAnchorId, setSelectionAnchorId] = useState<string | null>(null);
  const [pendingUnload, setPendingUnload] = useState<PendingUnload | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState<number>(DEFAULT_SIDEBAR_WIDTH);
  const [isResizingWidth, setIsResizingWidth] = useState(false);
  const [explorerQuery, setExplorerQuery] = useState('');
  const [explorerTypeFilter, setExplorerTypeFilter] = useState<ExplorerFileTypeFilter>('all');
  const [explorerLaserFilter, setExplorerLaserFilter] = useState<string>('all');

  const active = samples.find((s) => s.id === selectedId) ?? null;
  const activeRegistry = registryFiles.find((r) => r.id === selectedRegistryId) ?? null;
  const activeCalInfo = calInfoFiles.find((c) => c.id === selectedCalInfoId) ?? null;
  const activeCalLines = calLinesFiles.find((l) => l.id === selectedCalLinesId) ?? null;
  const activeImage = imageFiles.find((img) => img.id === selectedImageId) ?? null;
  const activeGenericFile = genericFiles.find((gf) => gf.id === selectedGenericFileId) ?? null;
  const showRegistrySummary = activeSelectionKind === 'registry' && activeRegistry !== null;
  const showCalInfoSummary = activeSelectionKind === 'calInfo' && activeCalInfo !== null;
  const showCalLinesSummary = activeSelectionKind === 'calLines' && activeCalLines !== null;
  const showImageSummary = activeSelectionKind === 'image' && activeImage !== null;
  const showGenericSummary = activeSelectionKind === 'generic' && activeGenericFile !== null;
  const summary = active?.wdf.summary ?? null;
  const visibleCount = samples.filter((s) => s.visible).length;
  const allVisible = samples.length > 0 && visibleCount === samples.length;
  const textFileCount = genericFiles.filter((gf) => gf.kind === 'text').length;
  const otherFileCount = genericFiles.filter((gf) => gf.kind === 'unparsed').length;
  const totalLoadedCount =
    samples.length +
    registryFiles.length +
    calInfoFiles.length +
    calLinesFiles.length +
    imageFiles.length +
    genericFiles.length;

  const availableLasers = useMemo(
    () =>
      collectAvailableExplorerLasers({
        samples,
        registryFiles,
        calInfoFiles,
        calLinesFiles,
        imageFiles,
        genericFiles,
      }),
    [samples, registryFiles, calInfoFiles, calLinesFiles, imageFiles, genericFiles],
  );

  const effectiveLaserFilter =
    explorerLaserFilter === 'all' || availableLasers.includes(explorerLaserFilter)
      ? explorerLaserFilter
      : 'all';

  const filteredExplorer = useMemo(
    () =>
      filterExplorerFiles(
        { samples, registryFiles, calInfoFiles, calLinesFiles, imageFiles, genericFiles },
        {
          query: explorerQuery,
          fileType: explorerTypeFilter,
          laser: effectiveLaserFilter,
        },
      ),
    [
      samples,
      registryFiles,
      calInfoFiles,
      calLinesFiles,
      imageFiles,
      genericFiles,
      explorerQuery,
      explorerTypeFilter,
      effectiveLaserFilter,
    ],
  );

  const resetExplorerFilters = () => {
    setExplorerQuery('');
    setExplorerTypeFilter('all');
    setExplorerLaserFilter('all');
  };

  // Prune any unloaded sample IDs from multi-selection automatically
  const activeMultiSelectedIds = useMemo(() => {
    const validIds = new Set(samples.map((s) => s.id));
    return multiSelectedIds.filter((id) => validIds.has(id));
  }, [multiSelectedIds, samples]);

  const multiSelectedSet = useMemo(() => new Set(activeMultiSelectedIds), [activeMultiSelectedIds]);
  const isMultiSelectActive = activeMultiSelectedIds.length > 1;

  useEffect(() => {
    if (!pendingUnload && !isMultiSelectActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingUnload) {
          setPendingUnload(null);
        } else if (isMultiSelectActive) {
          setMultiSelectedIds([]);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingUnload, isMultiSelectActive]);

  // Build hierarchical single-segment folder tree (parent folders start expanded; leaf folders start collapsed)
  const explorerTree = useMemo(
    () =>
      buildExplorerTree({
        samples: filteredExplorer.samples,
        registryFiles: filteredExplorer.registryFiles,
        calInfoFiles: filteredExplorer.calInfoFiles,
        calLinesFiles: filteredExplorer.calLinesFiles,
        imageFiles: filteredExplorer.imageFiles,
        genericFiles: filteredExplorer.genericFiles,
      }),
    [filteredExplorer],
  );

  // Identify the most recent dated .rrg backup (<Serial>_YYYYMMDD_sys.rrg / _use.rrg) per folder
  const mostRecentRrgMap = useMemo(() => findMostRecentRrgIds(registryFiles), [registryFiles]);

  // Visual top-to-bottom order of currently displayed WDF rows for Shift+Click range selection
  const orderedVisibleFileIds = useMemo(
    () =>
      collectVisibleTreeSampleIds(explorerTree, expandedFolders, filteredExplorer.isFilterActive),
    [explorerTree, expandedFolders, filteredExplorer.isFilterActive],
  );

  const selectedBatchSamples = useMemo(
    () => samples.filter((s) => multiSelectedSet.has(s.id)),
    [samples, multiSelectedSet],
  );
  const anySelectedHidden = selectedBatchSamples.some((s) => !s.visible);
  const anySelectedVisible = selectedBatchSamples.some((s) => s.visible);

  const toggleFolderExpanded = (folderPath: string, defaultExpanded: boolean) => {
    setExpandedFolders((prev) => {
      const current = Object.prototype.hasOwnProperty.call(prev, folderPath)
        ? prev[folderPath]
        : defaultExpanded;
      return {
        ...prev,
        [folderPath]: !current,
      };
    });
  };

  const handleRowClick = (sampleId: string, e: React.MouseEvent) => {
    if (e.shiftKey) {
      e.preventDefault();
      const anchor = selectionAnchorId ?? selectedId ?? orderedVisibleFileIds[0] ?? sampleId;
      const anchorIdx = orderedVisibleFileIds.indexOf(anchor);
      const targetIdx = orderedVisibleFileIds.indexOf(sampleId);
      if (anchorIdx !== -1 && targetIdx !== -1) {
        const start = Math.min(anchorIdx, targetIdx);
        const end = Math.max(anchorIdx, targetIdx);
        const range = orderedVisibleFileIds.slice(start, end + 1);
        if (e.ctrlKey || e.metaKey) {
          setMultiSelectedIds((prev) => Array.from(new Set([...prev, ...range])));
        } else {
          setMultiSelectedIds(range);
        }
      } else {
        setMultiSelectedIds([sampleId]);
      }
      if (!selectionAnchorId) {
        setSelectionAnchorId(anchor);
      }
      return;
    }

    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setMultiSelectedIds((prev) => {
        const base = prev.length > 0 ? prev : selectedId ? [selectedId] : [];
        const exists = base.includes(sampleId);
        const next = exists ? base.filter((id) => id !== sampleId) : [...base, sampleId];
        return next;
      });
      setSelectionAnchorId(sampleId);
      return;
    }

    // Standard single click clears multi-selection and activates the clicked file
    setMultiSelectedIds([sampleId]);
    setSelectionAnchorId(sampleId);
    onSelectSample(sampleId);
  };

  const handleConfirmUnload = () => {
    if (!pendingUnload) return;
    if (pendingUnload.type === 'file') {
      onUnloadSample(pendingUnload.id);
      setMultiSelectedIds((prev) => prev.filter((id) => id !== pendingUnload.id));
    } else if (pendingUnload.type === 'registry') {
      onUnloadRegistryFile(pendingUnload.id);
    } else if (pendingUnload.type === 'calInfo') {
      onUnloadCalInfoFile?.(pendingUnload.id);
    } else if (pendingUnload.type === 'calLines') {
      onUnloadCalLinesFile?.(pendingUnload.id);
    } else if (pendingUnload.type === 'image') {
      onUnloadImageFile?.(pendingUnload.id);
    } else if (pendingUnload.type === 'generic') {
      onUnloadGenericFile?.(pendingUnload.id);
    } else if (pendingUnload.type === 'batch') {
      onUnloadSamples(pendingUnload.ids);
      setMultiSelectedIds([]);
      setSelectionAnchorId(null);
    } else {
      onUnloadFolder(pendingUnload.folderName);
      setExpandedFolders((prev) => {
        const next: Record<string, boolean> = {};
        for (const [key, val] of Object.entries(prev)) {
          if (!isFolderOrDescendant(key, pendingUnload.folderName)) {
            next[key] = val;
          }
        }
        return next;
      });
    }
    setPendingUnload(null);
  };

  // Drag handle: expand/shrink left panel horizontally
  const handleStartWidthResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    setIsResizingWidth(true);

    const onMove = (ev: PointerEvent) => {
      const next = Math.max(
        MIN_SIDEBAR_WIDTH,
        Math.min(MAX_SIDEBAR_WIDTH, startWidth + (ev.clientX - startX)),
      );
      setSidebarWidth(next);
    };

    const onUp = () => {
      setIsResizingWidth(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const summaryRows: Array<{ label: string; value: string; mono?: boolean }> = summary
    ? [
        { label: 'Instrument', value: summary.instrumentType ?? 'Renishaw Raman' },
        { label: 'Software', value: summary.application, mono: true },
        { label: 'Operator', value: summary.operator || '—' },
        { label: 'Scan Mode', value: `${summary.measurementType} · ${summary.scanType}` },
        {
          label: 'Laser',
          value: summary.laserName
            ? `${summary.laserName}${summary.laserWavelengthNm ? ` (${summary.laserWavelengthNm.toFixed(2)} nm)` : ''}`
            : summary.laserWavelengthNm
              ? `${summary.laserWavelengthNm.toFixed(2)} nm`
              : '—',
          mono: true,
        },
        { label: 'Grating', value: summary.grating ?? '—' },
        {
          label: 'Objective',
          value: summary.objective ?? (summary.objectiveMagnification ? `${summary.objectiveMagnification}x` : '—'),
        },
        {
          label: 'Exposure',
          value:
            summary.exposureTimeMs !== null
              ? `${summary.exposureTimeMs.toLocaleString()} ms × ${summary.accumulations}`
              : `${summary.accumulations} accum`,
          mono: true,
        },
        {
          label: 'ND Filter',
          value: summary.ndTransmissionPercent !== null ? `${summary.ndTransmissionPercent}%` : '—',
          mono: true,
        },
        {
          label: 'Power',
          value:
            summary.effectiveLaserPowerMw !== null
              ? formatPowerMw(summary.effectiveLaserPowerMw)
              : '—',
          mono: true,
        },
        {
          label: 'Slit Opening',
          value:
            summary.slitOpening || summary.slitBeamCentre
              ? `${summary.slitOpening ?? '—'} (centre ${summary.slitBeamCentre ?? '—'})`
              : '—',
          mono: true,
        },
        {
          label: 'Stage XYZ',
          value: summary.stagePosition
            ? `${summary.stagePosition.x}, ${summary.stagePosition.y}, ${summary.stagePosition.z} µm`
            : '—',
          mono: true,
        },
        {
          label: 'Binning',
          value:
            summary.xBinning !== null && summary.yBinning !== null
              ? `X=${summary.xBinning}, Y=${summary.yBinning}`
              : '—',
          mono: true,
        },
        {
          label: 'Duration',
          value: summary.scanDurationMs !== null ? `${summary.scanDurationMs.toLocaleString()} ms` : '—',
          mono: true,
        },
        { label: 'Captured', value: formatTimestamp(summary.acquisitionStart), mono: true },
        {
          label: 'Hardware IDs',
          value:
            [
              summary.spectrometerSerialNumber ? `Spec ${summary.spectrometerSerialNumber}` : null,
              summary.ccdSerialNumber ? `CCD ${summary.ccdSerialNumber}` : null,
            ]
              .filter(Boolean)
              .join(' · ') || '—',
          mono: true,
        },
      ]
    : [];

  const registrySummaryRows: Array<{ label: string; value: string; mono?: boolean }> = activeRegistry
    ? [
        { label: 'File', value: activeRegistry.fileName, mono: true },
        {
          label: 'Family',
          value:
            activeRegistry.summary.metadata.instrumentFamily === 'unknown'
              ? 'Unknown'
              : activeRegistry.summary.metadata.instrumentFamily,
        },
        {
          label: 'Serial',
          value: activeRegistry.summary.metadata.instrumentSerialNumber ?? '—',
          mono: true,
        },
        {
          label: 'WiRE',
          value: activeRegistry.summary.metadata.wireVersion ?? '—',
          mono: true,
        },
        {
          label: 'Calibration',
          value: formatCalibrationStateLabel(activeRegistry.summary.calibration.state),
        },
        {
          label: 'Tracks',
          value: `${activeRegistry.summary.calibration.calibratedTrackCount}/${activeRegistry.summary.calibration.totalTrackCount} calibrated`,
          mono: true,
        },
        {
          label: 'Hardware',
          value: `${activeRegistry.summary.lasers.length}L · ${activeRegistry.summary.gratings.length}G · ${activeRegistry.summary.detectors.length}D · ${activeRegistry.summary.motors.length}M`,
          mono: true,
        },
        {
          label: 'Encoding',
          value: `${activeRegistry.parsed.encoding} (${activeRegistry.parsed.formatVersion})`,
          mono: true,
        },
        {
          label: 'Diagnostics',
          value: `${activeRegistry.parsed.stats.errorCount} err · ${activeRegistry.parsed.stats.warningCount} warn`,
          mono: true,
        },
      ]
    : [];

  const calInfoSummaryRows: Array<{ label: string; value: string; mono?: boolean }> = activeCalInfo
    ? [
        { label: 'File', value: activeCalInfo.fileName, mono: true },
        { label: 'Laser', value: activeCalInfo.calInfo.laserName ?? '—', mono: true },
        {
          label: 'Grating',
          value: activeCalInfo.calInfo.gratingName ?? `${activeCalInfo.calInfo.grooveDensity} l/mm`,
        },
        {
          label: 'RMS Deviation',
          value:
            activeCalInfo.calInfo.rmsDeviation !== null
              ? `${activeCalInfo.calInfo.rmsDeviation.toFixed(4)} cm⁻¹`
              : '—',
          mono: true,
        },
        {
          label: 'Error Points',
          value: `${activeCalInfo.calInfo.errorRows.length.toLocaleString()} pts (${activeCalInfo.calInfo.uniqueSteps.length} steps)`,
          mono: true,
        },
        {
          label: 'Focal Length',
          value: `${activeCalInfo.calInfo.focalLengthMm.toFixed(2)} mm`,
          mono: true,
        },
        { label: 'Date / Time', value: activeCalInfo.calInfo.dateTime ?? '—', mono: true },
      ]
    : [];

  const calLinesSummaryRows: Array<{ label: string; value: string; mono?: boolean }> = activeCalLines
    ? (() => {
        const total = activeCalLines.totalLineCount ?? activeCalLines.linesFile.lines.length;
        const disabledCount = activeCalLines.disabledLineKeys?.length ?? 0;
        const enabled = Math.max(0, total - disabledCount);
        const rangeLabel =
          activeCalLines.linesFile.lines.length > 0 && disabledCount < total
            ? `${activeCalLines.linesFile.minWavenumberCm1.toFixed(1)}–${activeCalLines.linesFile.maxWavenumberCm1.toFixed(1)} cm⁻¹`
            : 'No active lines';
        return [
          { label: 'File', value: activeCalLines.fileName, mono: true },
          { label: 'Type', value: 'Calibration Lines (.lns)', mono: true },
          {
            label: 'Expected Lines',
            value:
              disabledCount > 0
                ? `${enabled.toLocaleString()} / ${total.toLocaleString()} active (${disabledCount} disabled)`
                : `${total.toLocaleString()} peaks`,
            mono: true,
          },
          {
            label: 'Range',
            value: rangeLabel,
            mono: true,
          },
          ...(typeof activeCalLines.byteLength === 'number'
            ? [{ label: 'File Size', value: formatGenericByteSize(activeCalLines.byteLength), mono: true }]
            : []),
          { label: 'Folder', value: activeCalLines.folderName ?? 'Standalone' },
        ];
      })()
    : [];

  const imageSummaryRows: Array<{ label: string; value: string; mono?: boolean }> = activeImage
    ? [
        { label: 'File', value: activeImage.fileName, mono: true },
        { label: 'Format', value: activeImage.format, mono: true },
        {
          label: 'Dimensions',
          value:
            activeImage.width && activeImage.height
              ? `${activeImage.width} × ${activeImage.height} px`
              : '—',
          mono: true,
        },
        {
          label: 'Color Depth',
          value: activeImage.bitDepth ? `${activeImage.bitDepth}-bit` : '—',
          mono: true,
        },
        { label: 'File Size', value: formatImageByteSize(activeImage.byteLength), mono: true },
        { label: 'Folder', value: activeImage.folderName ?? 'Standalone' },
      ]
    : [];

  const genericSummaryRows: Array<{ label: string; value: string; mono?: boolean }> = activeGenericFile
    ? [
        { label: 'File', value: activeGenericFile.fileName, mono: true },
        { label: 'Type', value: activeGenericFile.extension, mono: true },
        {
          label: 'Status',
          value:
            activeGenericFile.kind === 'text'
              ? `${activeGenericFile.lineCount} ${activeGenericFile.lineCount === 1 ? 'line' : 'lines'}`
              : 'Not parsed yet',
          mono: activeGenericFile.kind === 'text',
        },
        ...(activeGenericFile.extractedUrls.length > 0
          ? [
              {
                label: 'Links',
                value: `${activeGenericFile.extractedUrls.length} detected`,
                mono: true,
              },
            ]
          : []),
        { label: 'File Size', value: formatGenericByteSize(activeGenericFile.byteLength), mono: true },
        { label: 'Folder', value: activeGenericFile.folderName ?? 'Standalone' },
      ]
    : [];

  const renderSampleRow = (sample: LoadedSample) => {
    const isSelected = activeSelectionKind === 'wdf' && sample.id === selectedId;
    const isInMultiSelection = isMultiSelectActive && multiSelectedSet.has(sample.id);
    const displayName = stripWdfExtension(sample.fileName);
    return (
      <div
        key={sample.id}
        role="option"
        aria-selected={isInMultiSelection || isSelected}
        onClick={(e) => handleRowClick(sample.id, e)}
        className={`w-full text-left px-2 py-1 rounded border transition-colors cursor-pointer select-none group/row ${
          isInMultiSelection
            ? 'bg-blue-50 border-blue-500 ring-1 ring-blue-500/30 text-slate-900'
            : isSelected
              ? 'bg-blue-50/70 border-blue-600 text-slate-900'
              : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
        }`}
      >
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <input
              type="checkbox"
              checked={sample.visible}
              aria-label={`Plot ${displayName} on spectrum viewer`}
              title="Tick to view this file on the spectrum chart"
              onClick={(e) => e.stopPropagation()}
              onChange={() => onToggleSampleVisible(sample.id)}
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer shrink-0"
            />

            <TraceColorPicker
              color={sample.color}
              fileName={displayName}
              onChange={(newColor) => onChangeSampleColor(sample.id, newColor)}
            />

            <span
              className={`text-xs leading-5 truncate ${
                isSelected ? 'font-semibold text-slate-900' : 'font-medium text-slate-800'
              }`}
              title={displayName}
            >
              {displayName}
            </span>
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPendingUnload({ type: 'file', id: sample.id, label: displayName });
            }}
            aria-label={`Unload ${displayName}`}
            title={`Unload ${displayName}`}
            className="p-0.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  };

  const renderRegistryRow = (reg: LoadedRegistryFile) => {
    const isSelected = activeSelectionKind === 'registry' && reg.id === selectedRegistryId;
    const extMatch = reg.fileName.match(/\.(reg|rrg)$/i);
    const extLabel = extMatch ? extMatch[1].toUpperCase() : 'REG';
    const isRrg = isRrgFileName(reg.fileName);
    const mostRecentInfo = mostRecentRrgMap.get(reg.id) ?? null;
    const isMostRecentRrg = mostRecentInfo !== null;
    const modifiedDateLabel = isRrg ? formatRrgModifiedDate(reg) : null;
    const rowTitle = mostRecentInfo
      ? `${reg.fileName} — Most recent ${mostRecentInfo.kind === 'other' ? 'registry' : mostRecentInfo.kind} backup (${modifiedDateLabel ?? mostRecentInfo.dateFormatted})`
      : modifiedDateLabel
        ? `${reg.fileName} — Modified ${modifiedDateLabel}`
        : reg.fileName;

    return (
      <div
        key={reg.id}
        role="option"
        data-explorer-registry-id={reg.id}
        data-most-recent-rrg={isMostRecentRrg ? 'true' : undefined}
        aria-selected={isSelected}
        onClick={() => {
          setMultiSelectedIds([]);
          onSelectRegistryFile(reg.id);
        }}
        className={`w-full text-left px-2 py-1 rounded border transition-colors cursor-pointer select-none group/row ${
          isMostRecentRrg
            ? isSelected
              ? 'bg-emerald-100/80 border-blue-600 text-slate-900'
              : 'bg-emerald-50 border-emerald-300 text-slate-800 hover:bg-emerald-100/70 hover:border-emerald-400'
            : isSelected
              ? 'bg-blue-50/70 border-blue-600 text-slate-900'
              : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
        }`}
      >
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <FileCode2
              className={`w-3.5 h-3.5 shrink-0 ${
                isSelected
                  ? 'text-blue-600'
                  : isMostRecentRrg
                    ? 'text-emerald-600'
                    : 'text-slate-500'
              }`}
              aria-hidden="true"
            />
            <span
              className={`text-xs leading-5 truncate ${
                isSelected ? 'font-semibold text-slate-900' : 'font-medium text-slate-800'
              }`}
              title={rowTitle}
            >
              {reg.fileName}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <span
              className={`font-mono text-[10px] font-medium border px-1 rounded-xs ${
                isMostRecentRrg
                  ? 'text-emerald-800 border-emerald-300 bg-emerald-100/80'
                  : 'text-slate-500 border-slate-200 bg-slate-50'
              }`}
            >
              {extLabel}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setPendingUnload({ type: 'registry', id: reg.id, label: reg.fileName });
              }}
              aria-label={`Unload ${reg.fileName}`}
              title={`Unload ${reg.fileName}`}
              className="p-0.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {isRrg && (modifiedDateLabel || isMostRecentRrg) && (
          <div
            data-testid="rrg-modified-line"
            className="pl-[22px] mt-0.5 text-[11px] leading-4 font-mono tabular-nums text-slate-600 truncate"
          >
            {modifiedDateLabel}
            {isMostRecentRrg && (
              <span
                className={
                  modifiedDateLabel
                    ? 'ml-1 font-medium text-slate-700'
                    : 'font-medium text-slate-700'
                }
              >
                (Latest)
              </span>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderCalInfoRow = (cal: LoadedCalInfoFile) => {
    const info = cal.calInfo;
    const isSelected = activeSelectionKind === 'calInfo' && cal.id === selectedCalInfoId;
    const tooltip = [
      cal.fileName,
      cal.isBuilt
        ? cal.buildMethod === 'scansAndLines'
          ? 'Built from GratingCalData scans + .lns'
          : 'Built from embedded WDF calibration'
        : null,
      info.laserName ? `Laser: ${info.laserName}` : null,
      info.gratingName ? `Grating: ${info.gratingName}` : `${info.grooveDensity} l/mm`,
      info.rmsDeviation !== null ? `RMS: ${info.rmsDeviation.toFixed(4)} cm⁻¹` : null,
      `${info.errorRows.length} error pts — Click to open Calibration Error Scatter Plot`,
    ]
      .filter(Boolean)
      .join(' · ');

    return (
      <div
        key={cal.id}
        role="option"
        aria-selected={isSelected}
        data-explorer-calinfo-id={cal.id}
        data-built-calinfo={cal.isBuilt ? 'true' : undefined}
        onClick={() => {
          setMultiSelectedIds([]);
          onSelectCalInfoFile?.(cal.id);
        }}
        className={`w-full text-left px-2 py-1 rounded border transition-colors cursor-pointer select-none ${
          isSelected
            ? 'bg-indigo-100/80 border-blue-600 text-slate-900'
            : 'bg-indigo-50/50 border-indigo-200/80 text-slate-800 hover:bg-indigo-100/60 hover:border-indigo-300'
        }`}
      >
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <Ruler
              className={`w-3.5 h-3.5 shrink-0 ${isSelected ? 'text-blue-600' : 'text-indigo-600'}`}
              aria-hidden="true"
            />
            <span
              className={`text-xs leading-5 truncate ${
                isSelected ? 'font-semibold text-slate-900' : 'font-medium text-slate-800'
              }`}
              title={tooltip}
            >
              {cal.fileName}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <span
              title={
                cal.isBuilt
                  ? cal.buildMethod === 'scansAndLines'
                    ? 'CalInfo built from GratingCalData scans + .lns'
                    : 'CalInfo built from GratingCalData WDF'
                  : 'Loaded CalInfo.txt'
              }
              className={`font-mono text-[10px] font-medium border px-1 rounded-xs ${
                cal.isBuilt
                  ? 'text-teal-800 border-teal-300 bg-teal-50'
                  : 'text-indigo-700 border-indigo-200 bg-white'
              }`}
            >
              {cal.isBuilt ? 'BUILT' : 'CAL'}
            </span>
            {onUnloadCalInfoFile && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPendingUnload({ type: 'calInfo', id: cal.id, label: cal.fileName });
                }}
                aria-label={`Unload ${cal.fileName}`}
                title={`Unload ${cal.fileName}`}
                className="p-0.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderCalLinesRow = (lns: LoadedCalibrationLinesFile) => {
    const isSelected = activeSelectionKind === 'calLines' && lns.id === selectedCalLinesId;
    const lf = lns.linesFile;
    const total = lns.totalLineCount ?? lf.lines.length;
    const disabledCount = lns.disabledLineKeys?.length ?? 0;
    const enabled = Math.max(0, total - disabledCount);
    const tooltip =
      disabledCount > 0
        ? `${lns.fileName} · ${enabled}/${total} expected peaks enabled (${disabledCount} disabled) · Click to manage rows`
        : `${lns.fileName} · ${total} expected peaks (${lf.minWavenumberCm1.toFixed(1)}–${lf.maxWavenumberCm1.toFixed(1)} cm⁻¹) · Click to manage rows`;

    return (
      <div
        key={lns.id}
        role="option"
        aria-selected={isSelected}
        data-explorer-callines-id={lns.id}
        onClick={() => {
          setMultiSelectedIds([]);
          onSelectCalLinesFile?.(lns.id);
        }}
        className={`w-full text-left px-2 py-1 rounded border transition-colors cursor-pointer select-none ${
          isSelected
            ? 'bg-emerald-50 border-blue-600 text-slate-900'
            : 'bg-emerald-50/50 border-emerald-200/80 text-slate-800 hover:bg-emerald-50 hover:border-emerald-300'
        }`}
      >
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <Crosshair
              className={`w-3.5 h-3.5 shrink-0 ${isSelected ? 'text-blue-600' : 'text-emerald-700'}`}
              aria-hidden="true"
            />
            <span
              className={`text-xs leading-5 truncate ${
                isSelected ? 'font-semibold text-slate-900' : 'font-medium text-slate-800'
              }`}
              title={tooltip}
            >
              {lns.fileName}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {disabledCount > 0 && (
              <span
                className="font-mono tabular-nums text-[10px] font-medium px-1 rounded-xs text-amber-800 border border-amber-200 bg-amber-50"
                title={`${enabled} enabled, ${disabledCount} disabled`}
              >
                {enabled}/{total}
              </span>
            )}
            <span className="font-mono text-[10px] font-medium border px-1 rounded-xs text-emerald-800 border-emerald-300 bg-white">
              LNS
            </span>
            {onUnloadCalLinesFile && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPendingUnload({ type: 'calLines', id: lns.id, label: lns.fileName });
                }}
                aria-label={`Unload ${lns.fileName}`}
                title={`Unload ${lns.fileName}`}
                className="p-0.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderImageRow = (img: LoadedImageFile) => {
    const isSelected = activeSelectionKind === 'image' && img.id === selectedImageId;
    const extBadge = img.format === 'BMP' ? 'BMP' : img.format === 'PNG' ? 'PNG' : 'JPG';
    const tooltip = [
      img.fileName,
      img.format,
      img.width && img.height ? `${img.width}×${img.height} px` : null,
      formatImageByteSize(img.byteLength),
      'Click to view image in main window',
    ]
      .filter(Boolean)
      .join(' · ');

    return (
      <div
        key={img.id}
        role="option"
        aria-selected={isSelected}
        data-explorer-image-id={img.id}
        onClick={() => {
          setMultiSelectedIds([]);
          onSelectImageFile?.(img.id);
        }}
        className={`w-full text-left px-2 py-1 rounded border transition-colors cursor-pointer select-none ${
          isSelected
            ? 'bg-amber-50/90 border-blue-600 text-slate-900'
            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
        }`}
      >
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <ImageIcon
              className={`w-3.5 h-3.5 shrink-0 ${isSelected ? 'text-blue-600' : 'text-amber-600'}`}
              aria-hidden="true"
            />
            <span
              className={`text-xs leading-5 truncate ${
                isSelected ? 'font-semibold text-slate-900' : 'font-medium text-slate-800'
              }`}
              title={tooltip}
            >
              {img.fileName}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <span className="font-mono text-[10px] font-medium border px-1 rounded-xs text-amber-800 border-amber-200 bg-amber-50/70">
              {extBadge}
            </span>
            {onUnloadImageFile && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPendingUnload({ type: 'image', id: img.id, label: img.fileName });
                }}
                aria-label={`Unload ${img.fileName}`}
                title={`Unload ${img.fileName}`}
                className="p-0.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderGenericFileRow = (gf: LoadedGenericFile) => {
    const isSelected = activeSelectionKind === 'generic' && gf.id === selectedGenericFileId;
    const isText = gf.kind === 'text';
    const isSpreadsheet =
      gf.extension === 'XLSM' || gf.extension === 'XLSX' || gf.extension === 'XLS';
    const RowIcon = isText ? FileText : isSpreadsheet ? FileSpreadsheet : FileIcon;
    const tooltip = [
      gf.fileName,
      gf.extension,
      formatGenericByteSize(gf.byteLength),
      isText
        ? `${gf.lineCount} ${gf.lineCount === 1 ? 'line' : 'lines'} · Click to open`
        : 'Preview not supported yet · Click for details & download',
    ].join(' · ');

    return (
      <div
        key={gf.id}
        role="option"
        aria-selected={isSelected}
        data-explorer-generic-id={gf.id}
        data-explorer-generic-kind={gf.kind}
        onClick={() => {
          setMultiSelectedIds([]);
          onSelectGenericFile?.(gf.id);
        }}
        className={`w-full text-left px-2 py-1 rounded border transition-colors cursor-pointer select-none ${
          isSelected
            ? isText
              ? 'bg-sky-50/90 border-blue-600 text-slate-900'
              : 'bg-slate-100 border-blue-600 text-slate-900'
            : isText
              ? 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
              : 'bg-slate-50/50 border-slate-200/80 text-slate-600 hover:bg-slate-50 hover:border-slate-300'
        }`}
      >
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <RowIcon
              className={`w-3.5 h-3.5 shrink-0 ${
                isSelected
                  ? 'text-blue-600'
                  : isText
                    ? 'text-sky-600'
                    : isSpreadsheet
                      ? 'text-emerald-600/80'
                      : 'text-slate-400'
              }`}
              aria-hidden="true"
            />
            <span
              className={`text-xs leading-5 truncate ${
                isSelected
                  ? 'font-semibold text-slate-900'
                  : isText
                    ? 'font-medium text-slate-800'
                    : 'font-normal text-slate-600'
              }`}
              title={tooltip}
            >
              {gf.fileName}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <span
              className={`font-mono text-[10px] font-medium border px-1 rounded-xs ${
                isText
                  ? 'text-sky-800 border-sky-200 bg-sky-50/70'
                  : 'text-slate-600 border-slate-200 bg-slate-100/80'
              }`}
            >
              {gf.extension}
            </span>
            {onUnloadGenericFile && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPendingUnload({ type: 'generic', id: gf.id, label: gf.fileName });
                }}
                aria-label={`Unload ${gf.fileName}`}
                title={`Unload ${gf.fileName}`}
                className="p-0.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderFolderNode = (node: ExplorerFolderNode) => {
    const isExpanded = isFolderNodeExpanded(
      node,
      expandedFolders,
      filteredExplorer.isFilterActive,
    );

    const directSampleCount = node.samples.length;
    const directVisibleSampleCount = node.samples.filter((s) => s.visible).length;
    const directRegistryCount = node.registries.length;
    const directCalInfoCount = node.calInfos.length;
    const directCalLinesCount = node.calLines.length;
    const directImageCount = node.images.length;
    const directTextFileCount = node.genericFiles.filter((f) => f.kind === 'text').length;
    const directOtherFileCount = node.genericFiles.filter((f) => f.kind === 'unparsed').length;

    const countParts: string[] = [];
    if (directSampleCount > 0) countParts.push(`${directVisibleSampleCount}/${directSampleCount}`);
    if (directRegistryCount > 0) countParts.push(`${directRegistryCount} reg`);
    if (directCalInfoCount > 0) countParts.push(`${directCalInfoCount} cal`);
    if (directCalLinesCount > 0) countParts.push(`${directCalLinesCount} lns`);
    if (directImageCount > 0) countParts.push(`${directImageCount} img`);
    if (directTextFileCount > 0) countParts.push(`${directTextFileCount} txt`);
    if (directOtherFileCount > 0) {
      countParts.push(
        directOtherFileCount === 1 ? '1 file' : `${directOtherFileCount} files`,
      );
    }

    const fullCountSummary = countParts.join(' · ');
    const compactCountLabel =
      countParts.length > 2 ? `${node.directFileCount} files` : fullCountSummary;

    return (
      <div
        key={node.fullPath}
        data-explorer-folder-path={node.fullPath}
        data-explorer-folder-depth={node.depth}
        className="select-none"
      >
        <div
          onClick={() => toggleFolderExpanded(node.fullPath, node.defaultExpanded)}
          role="button"
          tabIndex={0}
          aria-expanded={isExpanded}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggleFolderExpanded(node.fullPath, node.defaultExpanded);
            }
          }}
          className={`px-1.5 py-1 rounded flex items-center justify-between gap-1.5 transition-colors cursor-pointer ${
            node.depth === 0
              ? 'bg-slate-50/90 hover:bg-slate-100/90 border border-slate-200/80'
              : 'hover:bg-slate-100/80'
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <span className="text-slate-400 shrink-0">
              {isExpanded ? (
                <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </span>

            {isExpanded ? (
              <FolderOpen className="w-3.5 h-3.5 text-blue-600 shrink-0" aria-hidden="true" />
            ) : (
              <Folder className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
            )}

            <span
              className={`text-xs leading-5 truncate ${
                node.depth === 0 ? 'font-semibold text-slate-900' : 'font-medium text-slate-800'
              }`}
              title={node.fullPath}
            >
              {node.name}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {node.directFileCount > 0 && (
              <span
                data-testid="folder-direct-count"
                className="text-[10px] font-mono tabular-nums text-slate-500 whitespace-nowrap"
                title={fullCountSummary}
              >
                {compactCountLabel}
              </span>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setPendingUnload({
                  type: 'folder',
                  folderName: node.fullPath,
                  fileCount: node.totalFileCount,
                });
              }}
              aria-label={`Unload folder ${node.name}`}
              title={`Unload folder ${node.fullPath} and all its files`}
              className="p-0.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {isExpanded && (
          <div className="ml-px pl-0.5 border-l border-slate-200/90 mt-0.5 space-y-0.5">
            {node.subfolders.map((child) => renderFolderNode(child))}
            {node.samples.map((sample) => renderSampleRow(sample))}
            {node.registries.map((reg) => renderRegistryRow(reg))}
            {node.calInfos.map((cal) => renderCalInfoRow(cal))}
            {node.calLines.map((lns) => renderCalLinesRow(lns))}
            {node.images.map((img) => renderImageRow(img))}
            {node.genericFiles.map((gf) => renderGenericFileRow(gf))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className={`relative flex shrink-0 w-full lg:w-[var(--sidebar-w)] lg:h-full ${
        isResizingWidth ? 'select-none' : ''
      }`}
      style={{ '--sidebar-w': `${sidebarWidth}px` } as CSSProperties}
    >
      <aside
        data-testid="app-sidebar"
        className="w-full lg:h-full bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col min-w-0 lg:overflow-hidden"
      >
        {/* Explorer Section (flex-1 so only the Tree View scrolls, pinning Summary to bottom) */}
        <section className="flex-1 min-h-0 flex flex-col pt-3 px-3 pb-2.5">
          <div className="shrink-0 flex items-center justify-between gap-2 mb-2">
            <div className="flex items-baseline gap-2 min-w-0 flex-1 overflow-hidden">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 whitespace-nowrap shrink-0">
                Explorer
              </h2>
              <span
                className="text-[11px] font-mono tabular-nums text-slate-500 truncate min-w-0"
                title={[
                  samples.length > 0 ? `${visibleCount}/${samples.length} spectra shown` : '0 spectra',
                  registryFiles.length > 0 ? `${registryFiles.length} reg` : null,
                  calInfoFiles.length > 0 ? `${calInfoFiles.length} cal` : null,
                  calLinesFiles.length > 0 ? `${calLinesFiles.length} lns` : null,
                  imageFiles.length > 0 ? `${imageFiles.length} img` : null,
                  textFileCount > 0 ? `${textFileCount} txt` : null,
                  otherFileCount > 0 ? `${otherFileCount} other` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              >
                {samples.length > 0
                  ? totalLoadedCount > samples.length
                    ? `${visibleCount}/${samples.length} · ${totalLoadedCount} files`
                    : `${visibleCount}/${samples.length} shown`
                  : totalLoadedCount > 0
                    ? `${totalLoadedCount} ${totalLoadedCount === 1 ? 'file' : 'files'}`
                    : '0 files'}
              </span>
            </div>

            {samples.length > 1 && (
              <button
                type="button"
                onClick={() => onSetAllVisible(!allVisible)}
                className="text-[11px] font-medium text-blue-600 hover:text-blue-700 cursor-pointer whitespace-nowrap shrink-0"
              >
                {allVisible ? 'Isolate Active' : 'Show All'}
              </button>
            )}
          </div>

          {/* Compact Explorer Filter Bar (Search + File Type + Laser) */}
          {totalLoadedCount > 0 && (
            <div data-testid="explorer-filter-bar" className="shrink-0 mb-2 space-y-1.5">
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1 min-w-0">
                  <Search
                    className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    data-testid="explorer-search-input"
                    value={explorerQuery}
                    onChange={(e) => setExplorerQuery(e.target.value)}
                    placeholder="Filter files, folders, serial…"
                    aria-label="Filter Explorer files"
                    className="w-full pl-7 pr-6 py-1 rounded border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-blue-400 focus:outline-none text-[11px] text-slate-800 placeholder:text-slate-400"
                  />
                  {explorerQuery && (
                    <button
                      type="button"
                      onClick={() => setExplorerQuery('')}
                      aria-label="Clear search query"
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-3 h-3" aria-hidden="true" />
                    </button>
                  )}
                </div>

                {availableLasers.length > 0 && (
                  <select
                    data-testid="explorer-laser-filter"
                    aria-label="Filter Explorer by laser"
                    value={effectiveLaserFilter}
                    onChange={(e) => setExplorerLaserFilter(e.target.value)}
                    className={`w-[104px] shrink-0 px-1.5 py-1 rounded border text-[11px] font-mono cursor-pointer focus:outline-none focus:border-blue-400 ${
                      effectiveLaserFilter !== 'all'
                        ? 'border-indigo-300 bg-indigo-50 text-indigo-900 font-medium'
                        : 'border-slate-200 bg-slate-50/70 text-slate-700'
                    }`}
                  >
                    <option value="all">All lasers</option>
                    {availableLasers.map((laser) => (
                      <option key={laser} value={laser}>
                        {laser}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="flex items-center justify-between gap-1 flex-wrap">
                <div
                  role="group"
                  aria-label="Filter Explorer by file type"
                  data-testid="explorer-type-filter"
                  className="inline-flex flex-wrap items-center rounded border border-slate-200 bg-slate-50/80 p-0.5 gap-0.5"
                >
                  {(
                    [
                      { id: 'all', label: 'All', count: totalLoadedCount },
                      { id: 'wdf', label: 'WDF', count: samples.length },
                      { id: 'reg', label: 'REG', count: registryFiles.length },
                      { id: 'cal', label: 'CAL', count: calInfoFiles.length },
                      { id: 'lns', label: 'LNS', count: calLinesFiles.length },
                      { id: 'img', label: 'IMG', count: imageFiles.length },
                      { id: 'txt', label: 'TXT', count: textFileCount },
                      { id: 'other', label: 'Other', count: otherFileCount },
                    ] as const
                  )
                    .filter((opt) => opt.id === 'all' || opt.count > 0)
                    .map((opt) => {
                      const activeType = explorerTypeFilter === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`explorer-type-${opt.id}`}
                          aria-pressed={activeType}
                          onClick={() => setExplorerTypeFilter(opt.id)}
                          className={`px-1.5 py-0.5 rounded-xs text-[10px] font-mono font-medium transition-colors cursor-pointer ${
                            activeType
                              ? 'bg-white text-blue-700 border border-slate-200 shadow-2xs'
                              : 'text-slate-600 hover:text-slate-900 border border-transparent'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                </div>

                {filteredExplorer.isFilterActive && (
                  <button
                    type="button"
                    data-testid="explorer-clear-filters"
                    onClick={resetExplorerFilters}
                    className="text-[10px] font-mono text-blue-600 hover:text-blue-800 cursor-pointer whitespace-nowrap"
                  >
                    {filteredExplorer.totalMatched}/{totalLoadedCount} · Reset
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Batch Action Bar when multiple files are selected via Shift+Click or Ctrl/Cmd+Click */}
          {isMultiSelectActive && (
            <div
              role="toolbar"
              aria-label="Batch selection actions"
              className="shrink-0 mb-2 px-2 py-1.5 rounded border border-blue-200 bg-blue-50/80 flex items-center justify-between gap-1.5"
            >
              <span className="text-[11px] font-mono font-semibold tabular-nums text-blue-800 whitespace-nowrap">
                {activeMultiSelectedIds.length} selected
              </span>
              <div className="flex items-center gap-1">
                {anySelectedHidden && (
                  <button
                    type="button"
                    onClick={() => onSetSamplesVisible(activeMultiSelectedIds, true)}
                    title="Show all selected files on the spectrum chart"
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-700 cursor-pointer whitespace-nowrap"
                  >
                    <Eye className="w-3 h-3 text-blue-600" aria-hidden="true" />
                    <span>Show</span>
                  </button>
                )}
                {anySelectedVisible && (
                  <button
                    type="button"
                    onClick={() => onSetSamplesVisible(activeMultiSelectedIds, false)}
                    title="Hide all selected files from the spectrum chart"
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-700 cursor-pointer whitespace-nowrap"
                  >
                    <EyeOff className="w-3 h-3 text-slate-500" aria-hidden="true" />
                    <span>Hide</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setPendingUnload({ type: 'batch', ids: activeMultiSelectedIds })
                  }
                  title="Unload all selected files"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-red-200 bg-white hover:bg-red-50 text-[11px] font-medium text-red-700 cursor-pointer whitespace-nowrap"
                >
                  <Trash2 className="w-3 h-3" aria-hidden="true" />
                  <span>Unload</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMultiSelectedIds([])}
                  aria-label="Clear multi-selection"
                  title="Clear selection (Esc)"
                  className="p-0.5 rounded text-blue-600 hover:bg-blue-100 cursor-pointer"
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          {/* Independently Scrollable Hierarchical Tree View */}
          <div
            data-testid="explorer-tree-scroll"
            className="flex-1 min-h-0 overflow-y-auto pr-0.5 space-y-1 max-h-[55vh] lg:max-h-none"
            role="listbox"
            aria-multiselectable="true"
            aria-label="Explorer"
          >
            {totalLoadedCount === 0 ? (
              <div className="py-4 px-3 rounded border border-dashed border-slate-200 bg-slate-50/70 text-center text-xs text-slate-500">
                No files loaded yet. Open .wdf, .reg/.rrg, .lns, or .bmp/.jpg/.png files below.
              </div>
            ) : filteredExplorer.totalMatched === 0 ? (
              <div
                data-testid="explorer-empty-filter"
                className="py-4 px-3 rounded border border-dashed border-slate-200 bg-slate-50/70 text-center text-xs text-slate-500 space-y-1.5"
              >
                <div>No files match the current filter.</div>
                <button
                  type="button"
                  onClick={resetExplorerFilters}
                  className="text-blue-600 hover:text-blue-700 font-medium cursor-pointer"
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <>
                {/* Standalone WDF Spectra */}
                {explorerTree.ungroupedSamples.map((sample) => renderSampleRow(sample))}

                {/* Standalone Registry Files (.reg / .rrg) */}
                {explorerTree.ungroupedRegistries.map((reg) => renderRegistryRow(reg))}

                {/* Standalone Grating Calibration Files (*_CalInfo.txt) */}
                {explorerTree.ungroupedCalInfos.map((cal) => renderCalInfoRow(cal))}

                {/* Standalone Calibration Line Reference Files (.lns) */}
                {explorerTree.ungroupedCalLines.map((lns) => renderCalLinesRow(lns))}

                {/* Standalone System / Microscope Images (.bmp / .jpg / .jpeg / .png) */}
                {explorerTree.ungroupedImages.map((img) => renderImageRow(img))}

                {/* Standalone Text & Other Unparsed Files */}
                {explorerTree.ungroupedGenericFiles.map((gf) => renderGenericFileRow(gf))}

                {/* Hierarchical Folder Tree */}
                {explorerTree.rootFolders.map((folderNode) => renderFolderNode(folderNode))}
              </>
            )}
          </div>

          {/* File & Directory Loader Controls */}
          <div className="shrink-0 mt-2.5 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={onOpenFileClick}
              className={`px-2 py-1.5 rounded border border-dashed text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                isDraggingFile
                  ? 'border-blue-600 bg-blue-50 text-blue-700 font-medium'
                  : 'border-slate-300 bg-slate-50 text-slate-700 hover:border-slate-400 hover:text-slate-900'
              }`}
              title="Open Renishaw .wdf spectra, .reg/.rrg registry files, CalInfo/.lns files, or .bmp/.jpg/.png images"
            >
              <Upload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Open Files</span>
            </button>

            <button
              type="button"
              onClick={onOpenFolderClick}
              className={`px-2 py-1.5 rounded border border-dashed text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                isDraggingFile
                  ? 'border-blue-600 bg-blue-50 text-blue-700 font-medium'
                  : 'border-slate-300 bg-slate-50 text-slate-700 hover:border-slate-400 hover:text-slate-900'
              }`}
              title="Select a folder and load all .wdf spectra, .reg/.rrg registries, calibration files, and .bmp/.jpg/.png images inside it"
            >
              <FolderOpen className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Open Folder</span>
            </button>
          </div>
        </section>

        {/* Bottom-Docked Collapsible Summary (starts at bottom; expands upward on click) */}
        <section
          data-testid="sidebar-summary-section"
          className="shrink-0 border-t border-slate-200 bg-white flex flex-col max-h-[50%]"
        >
          <button
            type="button"
            data-testid="sidebar-summary-toggle"
            onClick={() => setSummaryExpanded((prev) => !prev)}
            aria-expanded={summaryExpanded}
            className={`shrink-0 w-full px-3 py-2.5 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
              summaryExpanded
                ? 'bg-slate-50/80 border-b border-slate-200/80 hover:bg-slate-100/80'
                : 'hover:bg-slate-50'
            }`}
          >
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
              {summaryExpanded ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
              )}
              <span>Summary</span>
            </span>
            {showRegistrySummary && activeRegistry ? (
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                {activeRegistry.parsed.stats.sectionCount.toLocaleString()} keys
              </span>
            ) : showCalInfoSummary && activeCalInfo ? (
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                {activeCalInfo.calInfo.errorRows.length.toLocaleString()} pts
              </span>
            ) : showCalLinesSummary && activeCalLines ? (
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                {activeCalLines.linesFile.lines.length.toLocaleString()} lines
              </span>
            ) : showImageSummary && activeImage ? (
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                {activeImage.width && activeImage.height
                  ? `${activeImage.width}×${activeImage.height}`
                  : activeImage.format}
              </span>
            ) : showGenericSummary && activeGenericFile ? (
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                {activeGenericFile.kind === 'text'
                  ? `${activeGenericFile.lineCount} ${activeGenericFile.lineCount === 1 ? 'line' : 'lines'}`
                  : activeGenericFile.extension}
              </span>
            ) : active ? (
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                {active.wdf.blocks.length} blocks
              </span>
            ) : null}
          </button>

          {summaryExpanded && (
            <div className="px-3 pb-3 pt-1 overflow-y-auto flex-1 min-h-0">
              {showRegistrySummary && activeRegistry ? (
                <dl className="divide-y divide-slate-100 text-xs">
                  {registrySummaryRows.map((row) => (
                    <div key={row.label} className="py-1.5 flex items-baseline justify-between gap-3">
                      <dt className="text-slate-500 shrink-0">{row.label}</dt>
                      <dd
                        className={`text-slate-900 text-right truncate ${
                          row.mono ? 'font-mono tabular-nums text-[11px]' : 'font-medium'
                        }`}
                        title={row.value}
                      >
                        {row.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : showCalInfoSummary && activeCalInfo ? (
                <dl className="divide-y divide-slate-100 text-xs">
                  {calInfoSummaryRows.map((row) => (
                    <div key={row.label} className="py-1.5 flex items-baseline justify-between gap-3">
                      <dt className="text-slate-500 shrink-0">{row.label}</dt>
                      <dd
                        className={`text-slate-900 text-right truncate ${
                          row.mono ? 'font-mono tabular-nums text-[11px]' : 'font-medium'
                        }`}
                        title={row.value}
                      >
                        {row.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : showCalLinesSummary && activeCalLines ? (
                <dl className="divide-y divide-slate-100 text-xs">
                  {calLinesSummaryRows.map((row) => (
                    <div key={row.label} className="py-1.5 flex items-baseline justify-between gap-3">
                      <dt className="text-slate-500 shrink-0">{row.label}</dt>
                      <dd
                        className={`text-slate-900 text-right truncate ${
                          row.mono ? 'font-mono tabular-nums text-[11px]' : 'font-medium'
                        }`}
                        title={row.value}
                      >
                        {row.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : showImageSummary && activeImage ? (
                <dl className="divide-y divide-slate-100 text-xs">
                  {imageSummaryRows.map((row) => (
                    <div key={row.label} className="py-1.5 flex items-baseline justify-between gap-3">
                      <dt className="text-slate-500 shrink-0">{row.label}</dt>
                      <dd
                        className={`text-slate-900 text-right truncate ${
                          row.mono ? 'font-mono tabular-nums text-[11px]' : 'font-medium'
                        }`}
                        title={row.value}
                      >
                        {row.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : showGenericSummary && activeGenericFile ? (
                <dl className="divide-y divide-slate-100 text-xs">
                  {genericSummaryRows.map((row) => (
                    <div key={row.label} className="py-1.5 flex items-baseline justify-between gap-3">
                      <dt className="text-slate-500 shrink-0">{row.label}</dt>
                      <dd
                        className={`text-slate-900 text-right truncate ${
                          row.mono ? 'font-mono tabular-nums text-[11px]' : 'font-medium'
                        }`}
                        title={row.value}
                      >
                        {row.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : summary ? (
                <dl className="divide-y divide-slate-100 text-xs">
                  {summaryRows.map((row) => {
                    if (row.label === 'Laser') {
                      const hasLaserMetrics =
                        summary.laserWavelengthNm !== null || summary.laserWavenumberCm1 !== null;
                      return (
                        <div key={row.label} className="py-1">
                          <button
                            type="button"
                            onClick={() => setLaserExpanded((prev) => !prev)}
                            aria-expanded={laserExpanded}
                            className="w-full py-0.5 flex items-baseline justify-between gap-2 text-left group cursor-pointer rounded hover:bg-slate-50 -mx-1 px-1 transition-colors"
                            title="Click to show exact laser wavelength (nm) and absolute wavenumber (cm⁻¹)"
                          >
                            <dt className="text-slate-500 group-hover:text-blue-600 shrink-0 inline-flex items-center gap-1 transition-colors">
                              {laserExpanded ? (
                                <ChevronDown className="w-3 h-3 text-blue-600 shrink-0" aria-hidden="true" />
                              ) : (
                                <ChevronRight className="w-3 h-3 text-slate-400 group-hover:text-blue-600 shrink-0" aria-hidden="true" />
                              )}
                              <span>{row.label}</span>
                            </dt>
                            <dd
                              className="text-blue-600 group-hover:text-blue-700 text-right truncate font-mono tabular-nums text-[11px] font-medium"
                              title={row.value}
                            >
                              {row.value}
                            </dd>
                          </button>
                          {laserExpanded && (
                            <div className="mt-1.5 mb-1 ml-3.5 pl-2.5 pr-2 py-2 rounded border border-slate-200 bg-slate-50 space-y-1 text-[11px]">
                              {hasLaserMetrics ? (
                                <>
                                  <div className="flex items-baseline justify-between gap-2">
                                    <span className="text-slate-500">Wavelength</span>
                                    <span className="font-mono tabular-nums font-semibold text-slate-900">
                                      {summary.laserWavelengthNm !== null
                                        ? `${summary.laserWavelengthNm.toFixed(4)} nm`
                                        : '—'}
                                    </span>
                                  </div>
                                  <div className="flex items-baseline justify-between gap-2">
                                    <span className="text-slate-500">Absolute cm⁻¹</span>
                                    <span className="font-mono tabular-nums font-semibold text-slate-900">
                                      {summary.laserWavenumberCm1 !== null
                                        ? `${summary.laserWavenumberCm1.toLocaleString(undefined, {
                                            minimumFractionDigits: 2,
                                            maximumFractionDigits: 2,
                                          })} cm⁻¹`
                                        : '—'}
                                    </span>
                                  </div>
                                </>
                              ) : (
                                <div className="text-slate-500">Laser calibration value not recorded.</div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    }
                    return (
                      <div key={row.label} className="py-1.5 flex items-baseline justify-between gap-3">
                        <dt className="text-slate-500 shrink-0">{row.label}</dt>
                        <dd
                          className={`text-slate-900 text-right truncate ${
                            row.mono ? 'font-mono tabular-nums text-[11px]' : 'font-medium'
                          }`}
                          title={row.value}
                        >
                          {row.value}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              ) : (
                <p className="text-xs text-slate-500">Select or open a file to inspect parameters.</p>
              )}
            </div>
          )}
        </section>
      </aside>

      {/* Right-Edge Horizontal Drag Handle to expand left panel right (Desktop) */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Drag to resize left panel width"
        title="Drag right to expand the left panel (double-click to reset)"
        onPointerDown={handleStartWidthResize}
        onDoubleClick={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
        className={`hidden lg:flex absolute top-0 bottom-0 -right-1.5 w-3 z-20 cursor-col-resize items-center justify-center group ${
          isResizingWidth ? 'bg-blue-500/15' : 'hover:bg-blue-500/10'
        }`}
      >
        <div
          className={`w-3.5 h-10 rounded flex items-center justify-center transition-colors ${
            isResizingWidth
              ? 'bg-blue-600 text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-400 group-hover:border-blue-500 group-hover:text-blue-600 shadow-2xs'
          }`}
        >
          <GripVertical className="w-3 h-3" aria-hidden="true" />
        </div>
      </div>

      {/* Unload Confirmation Modal */}
      {pendingUnload && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="unload-confirm-title"
          aria-describedby="unload-confirm-desc"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="w-full max-w-sm rounded border border-slate-200 bg-white p-5 shadow-xl space-y-3">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
              <h3 id="unload-confirm-title" className="text-sm font-semibold text-slate-900">
                {pendingUnload.type === 'folder'
                  ? 'Unload Folder'
                  : pendingUnload.type === 'batch'
                    ? 'Unload Selected Files'
                    : pendingUnload.type === 'registry'
                      ? 'Unload Registry File'
                      : pendingUnload.type === 'calInfo'
                        ? 'Unload Calibration File'
                        : pendingUnload.type === 'calLines'
                          ? 'Unload Lines File'
                          : pendingUnload.type === 'image'
                            ? 'Unload Image'
                            : 'Unload File'}
              </h3>
              <button
                type="button"
                onClick={() => setPendingUnload(null)}
                aria-label="Close confirmation dialog"
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div id="unload-confirm-desc" className="space-y-1.5 text-xs text-slate-700">
              {pendingUnload.type === 'folder' ? (
                <>
                  <p>Are you sure you want to unload the folder including all its files?</p>
                  <p className="font-mono text-[11px] text-slate-500 truncate" title={pendingUnload.folderName}>
                    {pendingUnload.folderName} ({pendingUnload.fileCount}{' '}
                    {pendingUnload.fileCount === 1 ? 'file' : 'files'})
                  </p>
                </>
              ) : pendingUnload.type === 'batch' ? (
                <p>
                  Are you sure you want to unload{' '}
                  <span className="font-mono font-semibold text-slate-900">
                    {pendingUnload.ids.length} selected files
                  </span>
                  ?
                </p>
              ) : (
                <p>
                  Are you sure you want to unload{' '}
                  <span className="font-mono font-semibold text-slate-900">{pendingUnload.label}</span>?
                </p>
              )}
            </div>

            <div className="pt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingUnload(null)}
                className="px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmUnload}
                className="px-3 py-1.5 rounded bg-red-600 hover:bg-red-700 text-white text-xs font-medium cursor-pointer"
              >
                Unload
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
