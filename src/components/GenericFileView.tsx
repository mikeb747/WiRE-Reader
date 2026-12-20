import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  File as FileIcon,
  FileSpreadsheet,
  FileText,
  WrapText,
} from 'lucide-react';
import {
  formatGenericByteSize,
  normalizeTextLines,
  tokenizeTextWithUrls,
  type LoadedGenericFile,
} from '../lib/genericFiles';

interface GenericFileViewProps {
  file: LoadedGenericFile;
  allTextFiles: LoadedGenericFile[];
  onSelectFile: (id: string) => void;
  onBackToSpectrum?: () => void;
}

function isSpreadsheetExt(ext: string): boolean {
  return ext === 'XLSM' || ext === 'XLSX' || ext === 'XLS' || ext === 'CSV';
}

export const GenericFileView: React.FC<GenericFileViewProps> = ({
  file,
  allTextFiles,
  onSelectFile,
  onBackToSpectrum,
}) => {
  const [wrapLines, setWrapLines] = useState(true);
  const [copiedText, setCopiedText] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const lines = useMemo(
    () => (file.kind === 'text' && file.textContent !== null ? normalizeTextLines(file.textContent) : []),
    [file.kind, file.textContent],
  );

  const textFileIndex = useMemo(
    () => (file.kind === 'text' ? allTextFiles.findIndex((item) => item.id === file.id) : -1),
    [allTextFiles, file.id, file.kind],
  );
  const hasMultipleTextFiles = file.kind === 'text' && allTextFiles.length > 1 && textFileIndex >= 0;

  const handleCopyText = async () => {
    if (file.textContent === null) return;
    try {
      await navigator.clipboard.writeText(file.textContent);
      setCopiedText(true);
      window.setTimeout(() => setCopiedText(false), 1800);
    } catch {
      // Clipboard API unavailable in restricted context
    }
  };

  const handleCopyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      window.setTimeout(() => setCopiedUrl((curr) => (curr === url ? null : curr)), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  const handleDownload = () => {
    if (file.downloadBlob) {
      const url = URL.createObjectURL(file.downloadBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }
    if (file.downloadUrl) {
      const a = document.createElement('a');
      a.href = file.downloadUrl;
      a.download = file.fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return;
    }
    if (file.textContent !== null) {
      const blob = new Blob([file.textContent], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  };

  const canDownload = Boolean(file.downloadBlob || file.downloadUrl || file.textContent !== null);

  const metaParts = [
    file.extension,
    formatGenericByteSize(file.byteLength),
    file.kind === 'text' ? `${file.lineCount} ${file.lineCount === 1 ? 'line' : 'lines'}` : 'Not parsed yet',
    file.folderName ? `Folder: ${file.folderName}` : null,
  ].filter(Boolean);

  const HeaderIcon =
    file.kind === 'text'
      ? FileText
      : isSpreadsheetExt(file.extension)
        ? FileSpreadsheet
        : FileIcon;

  return (
    <div
      data-testid={file.kind === 'text' ? 'text-file-viewer' : 'unparsed-file-viewer'}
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
            <HeaderIcon
              className={`w-4 h-4 shrink-0 ${
                file.kind === 'text'
                  ? 'text-sky-600'
                  : isSpreadsheetExt(file.extension)
                    ? 'text-emerald-600'
                    : 'text-slate-500'
              }`}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h2
                  className="text-xs font-semibold text-slate-900 truncate"
                  title={file.sourceLabel}
                >
                  {file.fileName}
                </h2>
                {hasMultipleTextFiles && (
                  <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                    {textFileIndex + 1} / {allTextFiles.length}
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
          {hasMultipleTextFiles && (
            <div className="inline-flex items-center border border-slate-200 rounded bg-white overflow-hidden">
              <button
                type="button"
                onClick={() => {
                  const prevIdx = (textFileIndex - 1 + allTextFiles.length) % allTextFiles.length;
                  onSelectFile(allTextFiles[prevIdx].id);
                }}
                className="p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer border-r border-slate-200"
                title="Previous text file"
                aria-label="Previous text file"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  const nextIdx = (textFileIndex + 1) % allTextFiles.length;
                  onSelectFile(allTextFiles[nextIdx].id);
                }}
                className="p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
                title="Next text file"
                aria-label="Next text file"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {file.kind === 'text' && file.extractedUrls.length > 0 && (
            <a
              href={file.extractedUrls[0]}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="text-viewer-open-link"
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-white bg-blue-600 hover:bg-blue-700 rounded transition-colors cursor-pointer"
              title={`Open ${file.extractedUrls[0]} in a new tab`}
            >
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Open Link</span>
            </a>
          )}

          {file.kind === 'text' && (
            <>
              <button
                type="button"
                onClick={() => setWrapLines((v) => !v)}
                aria-pressed={wrapLines}
                className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium border rounded transition-colors cursor-pointer ${
                  wrapLines
                    ? 'bg-blue-50 border-blue-200 text-blue-700'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
                title="Toggle line wrapping"
              >
                <WrapText className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Wrap</span>
              </button>

              <button
                type="button"
                onClick={handleCopyText}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
                title="Copy file contents to clipboard"
              >
                {copiedText ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                    <span className="text-emerald-700">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </>
          )}

          {canDownload && (
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
              title={`Download ${file.fileName}`}
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Save</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      {file.kind === 'text' ? (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Quick-access links strip when URLs are detected (e.g. CountryTarget.txt) */}
          {file.extractedUrls.length > 0 && (
            <div className="shrink-0 border-b border-sky-100 bg-sky-50/60 px-3 py-2 space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-sky-800">
                {file.extractedUrls.length === 1 ? 'Detected Link' : `Detected Links (${file.extractedUrls.length})`}
              </div>
              <div className="space-y-1">
                {file.extractedUrls.map((url) => (
                  <div
                    key={url}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-sky-200/80 bg-white"
                  >
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-mono text-blue-600 hover:text-blue-800 hover:underline truncate min-w-0"
                      title={url}
                    >
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{url}</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => handleCopyUrl(url)}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[10px] font-medium text-slate-600 shrink-0 cursor-pointer"
                      title="Copy URL"
                    >
                      {copiedUrl === url ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-600" aria-hidden="true" />
                          <span className="text-emerald-700">Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" aria-hidden="true" />
                          <span>Copy URL</span>
                        </>
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Monospace Line-Numbered Text View */}
          <div className="flex-1 min-h-0 overflow-auto bg-white">
            {lines.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 font-mono">
                This text file is empty (0 bytes).
              </div>
            ) : (
              <div className="py-2 font-mono text-xs leading-6 text-slate-800">
                {lines.map((line, idx) => {
                  const tokens = tokenizeTextWithUrls(line);
                  return (
                    <div
                      key={idx}
                      className="flex hover:bg-slate-50/90 px-3"
                    >
                      <span
                        className="select-none text-right pr-3 mr-3 border-r border-slate-200/80 text-[11px] tabular-nums text-slate-400 shrink-0"
                        style={{ minWidth: `${Math.max(2, String(lines.length).length) + 1}ch` }}
                      >
                        {idx + 1}
                      </span>
                      <span
                        className={`min-w-0 flex-1 ${
                          wrapLines ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'
                        }`}
                      >
                        {tokens.length === 0 ? (
                          '\u00A0'
                        ) : (
                          tokens.map((tok, tIdx) =>
                            tok.type === 'url' ? (
                              <a
                                key={tIdx}
                                href={tok.value}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-blue-600 hover:text-blue-800 underline underline-offset-2"
                              >
                                {tok.value}
                              </a>
                            ) : (
                              <React.Fragment key={tIdx}>{tok.value}</React.Fragment>
                            ),
                          )
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {file.isTruncated && (
            <div className="shrink-0 border-t border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-800">
              Showing the first 2 MB of this file for quick viewing. Use <span className="font-semibold">Save</span> above to download the full file.
            </div>
          )}
        </div>
      ) : (
        /* Unparsed / Unsupported Binary File Reference Card */
        <div className="flex-1 min-h-0 overflow-auto bg-slate-50/70 flex items-center justify-center p-6">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-md shadow-2xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-start gap-3">
              <div className="w-10 h-10 rounded border border-slate-200 bg-slate-50 flex items-center justify-center shrink-0">
                <HeaderIcon
                  className={`w-5 h-5 ${
                    isSpreadsheetExt(file.extension) ? 'text-emerald-600' : 'text-slate-500'
                  }`}
                  aria-hidden="true"
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-semibold text-slate-900 break-all">
                    {file.fileName}
                  </h3>
                  <span className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded-xs border border-slate-200 bg-slate-100 text-slate-700 shrink-0">
                    {file.extension}
                  </span>
                </div>
                <p className="text-xs text-slate-600 mt-1">
                  Preview isn&apos;t supported for <span className="font-mono">.{file.extension.toLowerCase()}</span>{' '}
                  files yet. It remains visible in your Explorer folder tree and can be downloaded to open locally.
                </p>
              </div>
            </div>

            <dl className="divide-y divide-slate-100 px-5 py-2 text-xs">
              <div className="py-2 flex items-baseline justify-between gap-4">
                <dt className="text-slate-500 shrink-0">File Type</dt>
                <dd className="font-mono text-slate-900 text-right">{file.extension}</dd>
              </div>
              <div className="py-2 flex items-baseline justify-between gap-4">
                <dt className="text-slate-500 shrink-0">File Size</dt>
                <dd className="font-mono tabular-nums text-slate-900 text-right">
                  {formatGenericByteSize(file.byteLength)}
                </dd>
              </div>
              <div className="py-2 flex items-baseline justify-between gap-4">
                <dt className="text-slate-500 shrink-0">Folder</dt>
                <dd className="font-mono text-[11px] text-slate-700 text-right break-words">
                  {file.folderName ?? 'Standalone'}
                </dd>
              </div>
            </dl>

            {canDownload && (
              <div className="px-5 py-3 bg-slate-50/70 border-t border-slate-100 flex items-center justify-end">
                <button
                  type="button"
                  onClick={handleDownload}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Download {file.fileName}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
