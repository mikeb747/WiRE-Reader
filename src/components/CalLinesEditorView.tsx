import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crosshair,
  Download,
  Square,
} from 'lucide-react';
import { formatGenericByteSize } from '../lib/genericFiles';
import {
  getCalibrationLineKey,
  parseLnsRow,
  type CalibrationLineEntry,
} from '../lib/wdf';
import type { LoadedCalibrationLinesFile } from './Sidebar';

interface CalLinesEditorViewProps {
  file: LoadedCalibrationLinesFile;
  allCalLinesFiles: LoadedCalibrationLinesFile[];
  onSelectFile: (id: string) => void;
  onToggleLineKey: (fileId: string, lineKey: string) => void;
  onSetAllLinesDisabled: (fileId: string, disabled: boolean) => void;
  onBackToSpectrum?: () => void;
}

type ParsedDisplayRow =
  | {
      kind: 'data';
      lineNumber: number;
      rawLine: string;
      entry: CalibrationLineEntry;
      lineKey: string;
    }
  | {
      kind: 'comment';
      lineNumber: number;
      rawLine: string;
    };

export const CalLinesEditorView: React.FC<CalLinesEditorViewProps> = ({
  file,
  allCalLinesFiles,
  onSelectFile,
  onToggleLineKey,
  onSetAllLinesDisabled,
  onBackToSpectrum,
}) => {
  const [copiedText, setCopiedText] = useState(false);

  const fileIndex = useMemo(
    () => allCalLinesFiles.findIndex((item) => item.id === file.id),
    [allCalLinesFiles, file.id],
  );
  const hasMultipleFiles = allCalLinesFiles.length > 1 && fileIndex >= 0;

  const disabledSet = useMemo(
    () => new Set(file.disabledLineKeys ?? []),
    [file.disabledLineKeys],
  );

  const rows = useMemo<ParsedDisplayRow[]>(() => {
    const rawText =
      file.rawText ??
      file.linesFile.lines
        .map((entry) =>
          entry.expectedIntensity !== null
            ? `${entry.wavenumberCm1}\t${entry.expectedIntensity}`
            : String(entry.wavenumberCm1),
        )
        .join('\n');

    const cleaned = rawText.replace(/^\uFEFF/, '');
    const split = cleaned.split(/\r?\n/);
    // Trim a single trailing empty line caused by final newline in file
    if (split.length > 1 && split[split.length - 1] === '') {
      split.pop();
    }

    return split.map((rawLine, idx) => {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith(';')) {
        return {
          kind: 'comment' as const,
          lineNumber: idx + 1,
          rawLine,
        };
      }
      const entry = parseLnsRow(trimmed);
      if (!entry) {
        return {
          kind: 'comment' as const,
          lineNumber: idx + 1,
          rawLine,
        };
      }
      return {
        kind: 'data' as const,
        lineNumber: idx + 1,
        rawLine,
        entry,
        lineKey: getCalibrationLineKey(entry.wavenumberCm1),
      };
    });
  }, [file.rawText, file.linesFile.lines]);

  const dataRows = useMemo(
    () => rows.filter((r): r is Extract<ParsedDisplayRow, { kind: 'data' }> => r.kind === 'data'),
    [rows],
  );

  const totalCount = dataRows.length;
  const disabledCount = useMemo(
    () => dataRows.filter((r) => disabledSet.has(r.lineKey)).length,
    [dataRows, disabledSet],
  );
  const enabledCount = totalCount - disabledCount;
  const allEnabled = totalCount > 0 && disabledCount === 0;
  const allDisabled = totalCount > 0 && enabledCount === 0;

  const activeTextForExport = useMemo(() => {
    if (disabledCount === 0 && file.rawText !== undefined) {
      return file.rawText;
    }
    return rows
      .filter((r) => r.kind === 'comment' || !disabledSet.has(r.lineKey))
      .map((r) => r.rawLine)
      .join('\n');
  }, [disabledCount, file.rawText, rows, disabledSet]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeTextForExport);
      setCopiedText(true);
      window.setTimeout(() => setCopiedText(false), 1800);
    } catch {
      // Clipboard API unavailable in restricted context
    }
  };

  const handleDownload = () => {
    const downloadName =
      disabledCount > 0
        ? file.fileName.replace(/(\.[^.]+)$/, '_active$1')
        : file.fileName;
    const blob = new Blob([activeTextForExport], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = downloadName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const metaParts = [
    'LNS',
    typeof file.byteLength === 'number' ? formatGenericByteSize(file.byteLength) : null,
    `${enabledCount} / ${totalCount} active`,
    file.folderName ? `Folder: ${file.folderName}` : null,
  ].filter(Boolean);

  return (
    <div
      data-testid="cal-lines-editor-view"
      className="flex flex-col h-full min-h-0 bg-white border border-slate-200 rounded-md overflow-hidden"
    >
      {/* Top Header & Controls */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-200 bg-slate-50/70">
        <div className="flex items-center gap-2.5 min-w-0">
          {onBackToSpectrum && (
            <button
              type="button"
              onClick={onBackToSpectrum}
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-50 hover:border-slate-300 transition-colors cursor-pointer shrink-0"
              title="Return to Spectrum View"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              Spectrum
            </button>
          )}
          <div className="flex items-center gap-1.5 min-w-0">
            <Crosshair className="w-4 h-4 shrink-0 text-emerald-700" aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h2
                  className="text-xs font-semibold text-slate-900 truncate"
                  title={file.sourceLabel}
                >
                  {file.fileName}
                </h2>
                {hasMultipleFiles && (
                  <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                    {fileIndex + 1} / {allCalLinesFiles.length}
                  </span>
                )}
              </div>
              <p className="text-[11px] font-mono tabular-nums text-slate-500 truncate">
                {metaParts.join(' · ')}
              </p>
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-1.5">
          {hasMultipleFiles && (
            <div className="inline-flex items-center border border-slate-200 rounded bg-white overflow-hidden">
              <button
                type="button"
                onClick={() => {
                  const prevIdx = (fileIndex - 1 + allCalLinesFiles.length) % allCalLinesFiles.length;
                  onSelectFile(allCalLinesFiles[prevIdx].id);
                }}
                className="p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer border-r border-slate-200"
                title="Previous .lns file"
                aria-label="Previous .lns file"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  const nextIdx = (fileIndex + 1) % allCalLinesFiles.length;
                  onSelectFile(allCalLinesFiles[nextIdx].id);
                }}
                className="p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
                title="Next .lns file"
                aria-label="Next .lns file"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <button
            type="button"
            data-testid="lns-select-all-btn"
            onClick={() => onSetAllLinesDisabled(file.id, false)}
            disabled={allEnabled || totalCount === 0}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 hover:text-slate-900 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            title="Enable all calibration lines"
          >
            <CheckSquare className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
            <span>Select All</span>
          </button>

          <button
            type="button"
            data-testid="lns-deselect-all-btn"
            onClick={() => onSetAllLinesDisabled(file.id, true)}
            disabled={allDisabled || totalCount === 0}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 hover:text-slate-900 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            title="Disable all calibration lines"
          >
            <Square className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
            <span>Deselect All</span>
          </button>

          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
            title={disabledCount > 0 ? 'Copy active lines only' : 'Copy file contents to clipboard'}
          >
            {copiedText ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                <span className="text-emerald-700">Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{disabledCount > 0 ? 'Copy Active' : 'Copy'}</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
            title={disabledCount > 0 ? 'Download active lines only' : `Download ${file.fileName}`}
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{disabledCount > 0 ? 'Save Active' : 'Save'}</span>
          </button>
        </div>
      </div>

      {/* Info Banner */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-emerald-100 bg-emerald-50/50 text-[11px] text-slate-700">
        <span>
          Uncheck rows to disable lines so they are excluded from{' '}
          <span className="font-mono font-medium text-slate-900">GratingCalData.wdf</span> peak matching, overlays, and calibration fitting.
        </span>
        <div className="flex items-center gap-2 font-mono tabular-nums shrink-0">
          <span
            data-testid="lns-editor-enabled-count"
            className="px-1.5 py-0.5 rounded-xs border border-emerald-200 bg-white text-emerald-800 font-semibold"
          >
            {enabledCount} / {totalCount} enabled
          </span>
          {disabledCount > 0 && (
            <span
              data-testid="lns-editor-disabled-count"
              className="px-1.5 py-0.5 rounded-xs border border-amber-200 bg-amber-50 text-amber-800 font-semibold"
            >
              {disabledCount} disabled
            </span>
          )}
        </div>
      </div>

      {/* Interactive Lines Table */}
      <div className="flex-1 min-h-0 overflow-auto bg-white">
        {rows.length === 0 ? (
          <div className="p-6 text-xs text-slate-500 font-mono">
            This calibration lines file is empty.
          </div>
        ) : (
          <table className="w-full text-xs border-collapse font-mono tabular-nums">
            <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-slate-500 font-sans">
              <tr>
                <th className="w-10 py-1.5 px-3 text-center">
                  <input
                    type="checkbox"
                    aria-label="Toggle all calibration lines"
                    data-testid="lns-header-checkbox"
                    checked={allEnabled}
                    ref={(el) => {
                      if (el) {
                        el.indeterminate = !allEnabled && !allDisabled;
                      }
                    }}
                    onChange={(e) => onSetAllLinesDisabled(file.id, !e.target.checked)}
                    className="accent-blue-600 rounded-xs cursor-pointer"
                  />
                </th>
                <th className="w-14 py-1.5 px-2 text-right font-medium">Line</th>
                <th className="py-1.5 px-3 text-right font-medium">Wavenumber (cm⁻¹)</th>
                <th className="py-1.5 px-3 text-right font-medium">Expected Intensity</th>
                <th className="w-28 py-1.5 px-3 text-right font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row) => {
                if (row.kind === 'comment') {
                  return (
                    <tr key={`c-${row.lineNumber}`} className="bg-slate-50/40 text-slate-400">
                      <td className="py-1 px-3 text-center select-none" />
                      <td className="py-1 px-2 text-right text-[11px] select-none border-r border-slate-200/70">
                        {row.lineNumber}
                      </td>
                      <td colSpan={3} className="py-1 px-3 text-left whitespace-pre text-[11px]">
                        {row.rawLine || '\u00A0'}
                      </td>
                    </tr>
                  );
                }

                const isDisabled = disabledSet.has(row.lineKey);
                const isEnabled = !isDisabled;

                return (
                  <tr
                    key={`d-${row.lineNumber}-${row.lineKey}`}
                    data-testid={`lns-row-${row.lineKey}`}
                    data-line-enabled={isEnabled ? 'true' : 'false'}
                    onClick={() => onToggleLineKey(file.id, row.lineKey)}
                    className={`cursor-pointer transition-colors ${
                      isDisabled
                        ? 'bg-slate-50/80 text-slate-400 hover:bg-slate-100/80'
                        : 'text-slate-800 hover:bg-emerald-50/40'
                    }`}
                  >
                    <td
                      className="py-1.5 px-3 text-center"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        data-testid={`lns-row-checkbox-${row.lineKey}`}
                        aria-label={`Include calibration line ${row.entry.wavenumberCm1} cm⁻¹`}
                        checked={isEnabled}
                        onChange={() => onToggleLineKey(file.id, row.lineKey)}
                        className="accent-blue-600 rounded-xs cursor-pointer"
                      />
                    </td>
                    <td className="py-1.5 px-2 text-right text-[11px] text-slate-400 select-none border-r border-slate-200/70">
                      {row.lineNumber}
                    </td>
                    <td
                      className={`py-1.5 px-3 text-right ${
                        isDisabled ? 'line-through decoration-slate-400' : 'font-medium text-slate-900'
                      }`}
                    >
                      {row.entry.wavenumberCm1}
                    </td>
                    <td
                      className={`py-1.5 px-3 text-right ${
                        isDisabled ? 'line-through decoration-slate-400' : 'text-slate-700'
                      }`}
                    >
                      {row.entry.expectedIntensity !== null
                        ? row.entry.expectedIntensity.toLocaleString()
                        : '—'}
                    </td>
                    <td className="py-1.5 px-3 text-right font-sans">
                      {isDisabled ? (
                        <span className="inline-block text-[10px] font-medium px-1.5 py-0.5 rounded-xs border border-amber-200 bg-amber-50 text-amber-800">
                          Disabled
                        </span>
                      ) : (
                        <span className="inline-block text-[10px] font-medium px-1.5 py-0.5 rounded-xs border border-emerald-200 bg-emerald-50 text-emerald-800">
                          Active
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {allDisabled && (
        <div className="shrink-0 border-t border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-800">
          All calibration lines are currently disabled. Enable at least one line to overlay expected peaks or fit <span className="font-mono font-medium">GratingCalData.wdf</span>.
        </div>
      )}
    </div>
  );
};
