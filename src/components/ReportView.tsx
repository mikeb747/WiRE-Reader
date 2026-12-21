import { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  MinusCircle,
  Upload,
} from 'lucide-react';
import type { LoadedRegistryFile, LoadedSample } from './Sidebar';
import {
  CCD_FWHM_TARGET,
  DEFAULT_WIRE_MIF,
  EXPECTED_INGAAS_AREA,
  buildSystemSignOffReport,
  formatSignOffReportCsv,
  formatSignOffReportText,
  type SignOffCheckResult,
  type SignOffCheckStatus,
} from '../lib/signoffReport';
import { stripWdfExtension } from '../lib/format';
import { findMostRecentRrgIds } from '../lib/registryBackup';

interface ReportViewProps {
  samples: LoadedSample[];
  registryFiles: LoadedRegistryFile[];
  selectedReportRegistryId: string | null;
  onSelectReportRegistryId: (id: string) => void;
  onSelectSampleInSpectrum: (id: string) => void;
  onOpenRegistryFileClick: () => void;
  onOpenFolderClick: () => void;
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

function StatusBadge({ status, labelOverride }: { status: SignOffCheckStatus; labelOverride?: string }) {
  if (status === 'pass') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-emerald-200 bg-emerald-50 text-emerald-700 text-[11px] font-mono font-semibold uppercase tracking-wide whitespace-nowrap">
        <CheckCircle2 className="w-3 h-3 shrink-0" aria-hidden="true" />
        {labelOverride ?? 'Pass'}
      </span>
    );
  }
  if (status === 'fail') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-red-200 bg-red-50 text-red-700 text-[11px] font-mono font-semibold uppercase tracking-wide whitespace-nowrap">
        <AlertCircle className="w-3 h-3 shrink-0" aria-hidden="true" />
        {labelOverride ?? 'Fail'}
      </span>
    );
  }
  if (status === 'warn') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-200 bg-amber-50 text-amber-800 text-[11px] font-mono font-semibold uppercase tracking-wide whitespace-nowrap">
        <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
        {labelOverride ?? 'Warning'}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-slate-100 text-slate-600 text-[11px] font-mono font-medium uppercase tracking-wide whitespace-nowrap">
      <MinusCircle className="w-3 h-3 shrink-0" aria-hidden="true" />
      {labelOverride ?? 'N/A'}
    </span>
  );
}

function FindingsList({ check }: { check: SignOffCheckResult }) {
  if (check.findings.length === 0) return null;
  return (
    <ul className="mt-2.5 space-y-1.5">
      {check.findings.map((finding, idx) => {
        const tone =
          finding.severity === 'error'
            ? 'border-red-200 bg-red-50/70 text-red-900'
            : finding.severity === 'warning'
              ? 'border-amber-200 bg-amber-50/70 text-amber-900'
              : 'border-slate-200 bg-slate-50 text-slate-700';
        return (
          <li key={`${check.id}-f-${idx}`} className={`rounded border px-3 py-2 text-xs ${tone}`}>
            <p className="font-medium leading-snug">{finding.message}</p>
            {finding.evidence && finding.evidence.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-mono opacity-90">
                {finding.evidence.map((ev, eIdx) => (
                  <span key={`${check.id}-f-${idx}-e-${eIdx}`}>
                    <span className="text-slate-500">{ev.label}:</span>{' '}
                    <span className="font-semibold">{ev.actual ?? '—'}</span>
                    {ev.expected !== undefined && ev.expected !== null && (
                      <span className="text-slate-600"> (expected {String(ev.expected)})</span>
                    )}
                  </span>
                ))}
              </div>
            )}
            {finding.sectionPath && (
              <p className="mt-1 text-[10px] font-mono text-slate-500 break-all">
                {finding.sectionPath}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function ReportView({
  samples,
  registryFiles,
  selectedReportRegistryId,
  onSelectReportRegistryId,
  onSelectSampleInSpectrum,
  onOpenRegistryFileClick,
  onOpenFolderClick,
}: ReportViewProps) {
  const [copied, setCopied] = useState(false);

  const systemRegistries = useMemo(
    () => registryFiles.filter((r) => r.summary.activeSystemRoot !== null),
    [registryFiles],
  );

  const mostRecentRrgIds = useMemo(() => findMostRecentRrgIds(registryFiles), [registryFiles]);

  const report = useMemo(
    () =>
      buildSystemSignOffReport({
        samples,
        registryFiles,
        selectedRegistryId: selectedReportRegistryId,
      }),
    [samples, registryFiles, selectedReportRegistryId],
  );

  const streamLineCheck = report.checks.find((c) => c.id === 'streamline-mif')!;
  const inGaAsAreaCheck = report.checks.find((c) => c.id === 'ingaas-ccd-area')!;
  const inGaAsReadoutCheck = report.checks.find((c) => c.id === 'ingaas-readout-direction')!;
  const ccdFwhmCheck = report.checks.find((c) => c.id === 'ccd-line-fwhm')!;
  const secondaryChecks = report.checks.filter(
    (c) =>
      c.id !== 'streamline-mif' &&
      c.id !== 'ingaas-ccd-area' &&
      c.id !== 'ingaas-readout-direction' &&
      c.id !== 'ccd-line-fwhm',
  );

  const handleCopyReport = async () => {
    const text = formatSignOffReportText(report);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback: download text if clipboard API is unavailable in sandboxed iframe
      const serialSlug = report.systemSerialNumber || 'system';
      triggerDownload(text, `${serialSlug}_signoff_report.txt`, 'text/plain;charset=utf-8');
    }
  };

  const handleExportCsv = () => {
    const csv = formatSignOffReportCsv(report);
    const serialSlug = report.systemSerialNumber || 'system';
    triggerDownload(csv, `${serialSlug}_signoff_report.csv`, 'text/csv;charset=utf-8');
  };

  const verdictStyle =
    report.overallStatus === 'fail'
      ? {
          wrap: 'bg-red-50 border-red-200 text-red-950',
          icon: <AlertCircle className="w-5 h-5 text-red-600 shrink-0" aria-hidden="true" />,
          heading: `Action Required — ${report.failedCount} check${report.failedCount === 1 ? '' : 's'} failed`,
          sub: 'Resolve the flagged WiRE settings before system sign-off and packing.',
        }
      : report.overallStatus === 'warn'
        ? {
            wrap: 'bg-amber-50 border-amber-200 text-amber-950',
            icon: <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" aria-hidden="true" />,
            heading: `Review Warnings — ${report.warnedCount} warning${report.warnedCount === 1 ? '' : 's'}`,
            sub: 'No hard failures detected, but one or more items need manual confirmation.',
          }
        : report.overallStatus === 'pass'
          ? {
              wrap: 'bg-emerald-50 border-emerald-200 text-emerald-950',
              icon: <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" aria-hidden="true" />,
              heading: 'Ready for Sign-Off',
              sub: `All ${report.passedCount} active verification check${report.passedCount === 1 ? '' : 's'} passed.`,
            }
          : {
              wrap: 'bg-white border-slate-200 text-slate-900',
              icon: <ClipboardCheck className="w-5 h-5 text-slate-500 shrink-0" aria-hidden="true" />,
              heading: 'Load System Files to Generate Sign-Off Report',
              sub: 'Open a system folder or load a _sys.rrg / .reg export alongside your .wdf test scans.',
            };

  return (
    <div className="p-4 lg:p-6 max-w-6xl mx-auto space-y-5">
      {/* Page Header & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold text-slate-900 tracking-tight">
            System Sign-Off QA Report
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Automated pre-packing check of WiRE registry settings against loaded test scans.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {systemRegistries.length > 0 && (
            <label className="flex items-center gap-1.5 text-xs text-slate-600">
              <span className="font-medium whitespace-nowrap">System Registry:</span>
              <select
                aria-label="Target system registry for QA report"
                value={report.registryFile?.id ?? ''}
                onChange={(e) => onSelectReportRegistryId(e.target.value)}
                className="h-8 max-w-[260px] rounded border border-slate-300 bg-white px-2 text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 cursor-pointer"
              >
                {systemRegistries.map((reg) => {
                  const isNewest = mostRecentRrgIds.has(reg.id);
                  const serial = reg.summary.metadata.instrumentSerialNumber;
                  return (
                    <option key={reg.id} value={reg.id}>
                      {reg.fileName}
                      {serial ? ` (${serial})` : ''}
                      {isNewest ? ' ★ Latest' : ''}
                    </option>
                  );
                })}
              </select>
            </label>
          )}

          <button
            type="button"
            onClick={handleCopyReport}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 transition-colors cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                <span className="text-emerald-700">Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                <span>Copy Summary</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* Overall Verdict Banner */}
      <section
        data-testid="signoff-verdict-banner"
        className={`rounded-md border p-4 ${verdictStyle.wrap}`}
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="mt-0.5">{verdictStyle.icon}</div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold leading-snug">{verdictStyle.heading}</h2>
              <p className="text-xs opacity-85 mt-0.5">{verdictStyle.sub}</p>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono opacity-90">
                <span>
                  Serial:{' '}
                  <strong className="font-semibold">
                    {report.systemSerialNumber ?? '—'}
                  </strong>
                </span>
                <span>
                  Family:{' '}
                  <strong className="font-semibold">{report.instrumentFamily}</strong>
                </span>
                {report.wireVersion && (
                  <span>
                    WiRE: <strong className="font-semibold">{report.wireVersion}</strong>
                  </span>
                )}
                <span>
                  Scans: <strong className="font-semibold">{report.totalWdfCount}</strong>
                </span>
                <span>
                  Registries: <strong className="font-semibold">{report.totalRegistryCount}</strong>
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-2 shrink-0">
            <div className="rounded bg-white/80 border border-emerald-200/80 px-2.5 py-1.5 text-center">
              <div className="text-base font-mono font-semibold tabular-nums text-emerald-700">
                {report.passedCount}
              </div>
              <div className="text-[10px] uppercase tracking-wider text-slate-500">Pass</div>
            </div>
            <div className="rounded bg-white/80 border border-red-200/80 px-2.5 py-1.5 text-center">
              <div className="text-base font-mono font-semibold tabular-nums text-red-700">
                {report.failedCount}
              </div>
              <div className="text-[10px] uppercase tracking-wider text-slate-500">Fail</div>
            </div>
            <div className="rounded bg-white/80 border border-amber-200/80 px-2.5 py-1.5 text-center">
              <div className="text-base font-mono font-semibold tabular-nums text-amber-700">
                {report.warnedCount}
              </div>
              <div className="text-[10px] uppercase tracking-wider text-slate-500">Warn</div>
            </div>
            <div className="rounded bg-white/80 border border-slate-200 px-2.5 py-1.5 text-center">
              <div className="text-base font-mono font-semibold tabular-nums text-slate-600">
                {report.skippedCount}
              </div>
              <div className="text-[10px] uppercase tracking-wider text-slate-500">N/A</div>
            </div>
          </div>
        </div>

        {!report.registryFile && (
          <div className="mt-3 pt-3 border-t border-slate-200/80 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onOpenFolderClick}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium cursor-pointer transition-colors"
            >
              <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Open System Folder</span>
            </button>
            <button
              type="button"
              onClick={onOpenRegistryFileClick}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium cursor-pointer transition-colors"
            >
              <Upload className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
              <span>Load _sys.rrg / .reg</span>
            </button>
          </div>
        )}
      </section>

      {/* SECTION 1: StreamLine MIF Calibration Verification */}
      <section
        data-testid="report-streamline-section"
        className="bg-white border border-slate-200 rounded-md overflow-hidden"
      >
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
              1. StreamLine MIF Calibration Check
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              When any loaded <span className="font-mono">.wdf</span> scan contains &ldquo;Streamline&rdquo; in its name or title, the matching laser&rsquo;s MIF must be calibrated away from default{' '}
              <span className="font-mono font-semibold text-slate-700">{DEFAULT_WIRE_MIF}</span>.
            </p>
          </div>
          <StatusBadge status={streamLineCheck.status} />
        </div>

        <div className="p-4 space-y-4">
          <p className="text-xs text-slate-700">{streamLineCheck.summary}</p>
          <FindingsList check={streamLineCheck} />

          {/* StreamLine Scans Table */}
          {report.streamLineScans.length > 0 && (
            <div>
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
                Detected StreamLine Scans ({report.streamLineScans.length})
              </h3>
              <div className="overflow-x-auto border border-slate-200 rounded">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                      <th className="py-2 px-3">Scan File</th>
                      <th className="py-2 px-3">Laser</th>
                      <th className="py-2 px-3">Matched Registry Laser(s)</th>
                      <th className="py-2 px-3">MIF Value</th>
                      <th className="py-2 px-3 text-right">Result</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.streamLineScans.map((scan) => (
                      <tr key={scan.sampleId} className="hover:bg-slate-50/70">
                        <td className="py-2 px-3 font-mono text-slate-800">
                          <button
                            type="button"
                            onClick={() => onSelectSampleInSpectrum(scan.sampleId)}
                            className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 hover:underline text-left cursor-pointer"
                            title="Inspect scan in Spectrum view"
                          >
                            <span>{stripWdfExtension(scan.fileName)}</span>
                            <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                          </button>
                        </td>
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {scan.detectedWavelengthNm ? `${scan.detectedWavelengthNm} nm` : '—'}
                        </td>
                        <td className="py-2 px-3 text-slate-700">
                          {scan.matchedLasers.length > 0 ? (
                            <div className="space-y-0.5">
                              {scan.matchedLasers.map((l) => (
                                <div key={`${scan.sampleId}-${l.laserKey}`} className="font-mono text-[11px]">
                                  {l.laserName}{' '}
                                  <span className="text-slate-400">({l.laserKey})</span>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <span className="text-slate-400 italic">No match</span>
                          )}
                        </td>
                        <td className="py-2 px-3 font-mono tabular-nums">
                          {scan.matchedLasers.length > 0 ? (
                            <div className="space-y-0.5">
                              {scan.matchedLasers.map((l) => (
                                <div
                                  key={`${scan.sampleId}-${l.laserKey}-mif`}
                                  className={
                                    l.isDefaultMif || l.mif === null
                                      ? 'font-semibold text-red-700'
                                      : 'font-semibold text-emerald-700'
                                  }
                                >
                                  {l.mif !== null ? l.mif : 'Missing'}
                                  {l.isDefaultMif ? ' (default)' : ''}
                                </div>
                              ))}
                            </div>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right">
                          <StatusBadge status={scan.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Configured Lasers MIF Overview */}
          {report.laserMifRows.length > 0 && (
            <div>
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
                All Configured Lasers — MIF Settings ({report.laserMifRows.length})
              </h3>
              <div className="overflow-x-auto border border-slate-200 rounded">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                      <th className="py-2 px-3">Key</th>
                      <th className="py-2 px-3">Laser Name</th>
                      <th className="py-2 px-3">Wavelength</th>
                      <th className="py-2 px-3">MIF</th>
                      <th className="py-2 px-3">StreamLine Scan</th>
                      <th className="py-2 px-3 text-right">MIF State</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.laserMifRows.map((row) => {
                      const stateLabel =
                        row.mif === null
                          ? 'Missing'
                          : row.isDefaultMif
                            ? `Default (${DEFAULT_WIRE_MIF})`
                            : 'Calibrated';
                      const stateStatus: SignOffCheckStatus =
                        row.mif === null || row.isDefaultMif
                          ? row.hasStreamLineScan
                            ? 'fail'
                            : 'skipped'
                          : 'pass';

                      return (
                        <tr
                          key={row.laserKey}
                          className={
                            row.hasStreamLineScan && (row.isDefaultMif || row.mif === null)
                              ? 'bg-red-50/60'
                              : 'hover:bg-slate-50/70'
                          }
                        >
                          <td className="py-2 px-3 font-mono text-slate-500">{row.laserKey}</td>
                          <td className="py-2 px-3 font-medium text-slate-800">{row.laserName}</td>
                          <td className="py-2 px-3 font-mono tabular-nums text-slate-700">
                            {row.wavelengthNm ? `${row.wavelengthNm} nm` : '—'}
                          </td>
                          <td
                            className={`py-2 px-3 font-mono tabular-nums font-semibold ${
                              row.isDefaultMif || row.mif === null
                                ? row.hasStreamLineScan
                                  ? 'text-red-700'
                                  : 'text-slate-600'
                                : 'text-emerald-700'
                            }`}
                          >
                            {row.mif !== null ? row.mif : '—'}
                          </td>
                          <td className="py-2 px-3 text-slate-600">
                            {row.hasStreamLineScan ? (
                              <span className="font-medium text-blue-700">Present</span>
                            ) : (
                              <span className="text-slate-400">None loaded</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <StatusBadge status={stateStatus} labelOverride={stateLabel} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* SECTION 2: InGaAs Detector CCD Area & Readout Direction */}
      <section
        data-testid="report-ingaas-section"
        className="bg-white border border-slate-200 rounded-md overflow-hidden"
      >
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
              2. InGaAs Detector Area &amp; Readout Direction
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              When an InGaAs detector is configured, verifies CCD areas are set to{' '}
              <span className="font-mono font-semibold text-slate-700">
                {EXPECTED_INGAAS_AREA.left}, {EXPECTED_INGAAS_AREA.centre}, {EXPECTED_INGAAS_AREA.right}
              </span>{' '}
              (not <span className="font-mono">10, 256, 510</span>) and readout direction is not reversed (
              <span className="font-mono">roPos = 1</span>).
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <StatusBadge
              status={inGaAsAreaCheck.status}
              labelOverride={
                inGaAsAreaCheck.status === 'skipped' ? 'No InGaAs' : `Area: ${inGaAsAreaCheck.status}`
              }
            />
            {report.inGaAsDetected && (
              <StatusBadge
                status={inGaAsReadoutCheck.status}
                labelOverride={`Readout: ${inGaAsReadoutCheck.status}`}
              />
            )}
          </div>
        </div>

        <div className="p-4 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="rounded border border-slate-200 p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-800">{inGaAsAreaCheck.title}</h3>
                <StatusBadge status={inGaAsAreaCheck.status} />
              </div>
              <p className="text-xs text-slate-600 mt-1.5">{inGaAsAreaCheck.summary}</p>
              <FindingsList check={inGaAsAreaCheck} />
            </div>

            <div className="rounded border border-slate-200 p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-800">{inGaAsReadoutCheck.title}</h3>
                <StatusBadge status={inGaAsReadoutCheck.status} />
              </div>
              <p className="text-xs text-slate-600 mt-1.5">{inGaAsReadoutCheck.summary}</p>
              <FindingsList check={inGaAsReadoutCheck} />
            </div>
          </div>

          {/* All Configured Detectors & Areas Table */}
          {report.detectorRows.length > 0 && (
            <div>
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
                Configured Detectors &amp; CCD Areas ({report.detectorRows.length})
              </h3>
              <div className="space-y-3">
                {report.detectorRows.map((det) => (
                  <div
                    key={`${det.detectorKey}-${det.detectorId ?? 'x'}`}
                    className={`rounded border overflow-hidden ${
                      det.isInGaAs && (det.areaStatus === 'fail' || det.readoutStatus === 'fail')
                        ? 'border-red-200'
                        : 'border-slate-200'
                    }`}
                  >
                    <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="font-semibold text-slate-900">{det.detectorName}</span>
                        {det.isInGaAs && (
                          <span className="px-1.5 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-700 font-mono text-[10px] font-semibold uppercase">
                            InGaAs
                          </span>
                        )}
                        <span className="font-mono text-[11px] text-slate-500">
                          ID {det.detectorId ?? '—'}
                          {det.widthPixels && det.heightPixels
                            ? ` · ${det.widthPixels}×${det.heightPixels} px`
                            : ''}
                          {det.operatingTemperatureC !== null
                            ? ` · ${det.operatingTemperatureC} °C`
                            : ''}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 font-mono text-[11px]">
                        <span className="text-slate-500">
                          Readout:{' '}
                          <strong
                            className={
                              det.readoutPositiveDirn === 0
                                ? 'text-red-700'
                                : det.readoutPositiveDirn === 1
                                  ? 'text-emerald-700'
                                  : 'text-slate-700'
                            }
                          >
                            {det.readoutPositiveDirn === 1
                              ? 'Positive (roPos=1)'
                              : det.readoutPositiveDirn === 0
                                ? 'BACKWARDS (roPos=0)'
                                : 'Not recorded'}
                          </strong>
                          {det.readoutFromX2 !== null ? ` · X2=${det.readoutFromX2}` : ''}
                        </span>
                      </div>
                    </div>

                    {det.areas.length > 0 ? (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-white border-b border-slate-100 text-[11px] font-semibold text-slate-500">
                              <th className="py-1.5 px-3">CCD Area Path</th>
                              <th className="py-1.5 px-3">Laser / Grating</th>
                              <th className="py-1.5 px-3">Left, Centre, Right</th>
                              <th className="py-1.5 px-3">Top – Bottom</th>
                              <th className="py-1.5 px-3 text-right">Check</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {det.areas.map((area) => {
                              const areaRowStatus: SignOffCheckStatus = det.isInGaAs
                                ? area.isExpectedInGaAsArea
                                  ? 'pass'
                                  : 'fail'
                                : 'skipped';
                              const areaLabel = det.isInGaAs
                                ? area.isExpectedInGaAsArea
                                  ? '1, 256, 512 OK'
                                  : area.isKnownBadInGaAsArea
                                    ? 'Bad Default (10, 256, 510)'
                                    : 'Mismatch'
                                : 'Standard CCD';
                              return (
                                <tr
                                  key={area.sectionPath}
                                  className={
                                    det.isInGaAs && !area.isExpectedInGaAsArea
                                      ? 'bg-red-50/70'
                                      : 'hover:bg-slate-50/50'
                                  }
                                >
                                  <td className="py-1.5 px-3 font-mono text-[11px] text-slate-600">
                                    CCD\{area.areaIndex}\Areas\{area.subAreaIndex}
                                  </td>
                                  <td className="py-1.5 px-3 font-mono text-[11px] text-slate-700">
                                    {[area.laserKey, area.gratingName].filter(Boolean).join(' / ') || '—'}
                                  </td>
                                  <td
                                    className={`py-1.5 px-3 font-mono tabular-nums font-semibold ${
                                      det.isInGaAs
                                        ? area.isExpectedInGaAsArea
                                          ? 'text-emerald-700'
                                          : 'text-red-700'
                                        : 'text-slate-800'
                                    }`}
                                  >
                                    {area.left ?? '—'}, {area.centre ?? '—'}, {area.right ?? '—'}
                                  </td>
                                  <td className="py-1.5 px-3 font-mono tabular-nums text-slate-500">
                                    {area.top !== null || area.bottom !== null
                                      ? `${area.top ?? '—'} – ${area.bottom ?? '—'}`
                                      : '—'}
                                  </td>
                                  <td className="py-1.5 px-3 text-right">
                                    <StatusBadge status={areaRowStatus} labelOverride={areaLabel} />
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="px-3 py-2 text-xs text-slate-500">
                        No CCD area entries recorded for this detector.
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* SECTION 3: CCD Line FWHM Check (Left / Centre / Right) */}
      <section
        data-testid="report-ccd-fwhm-section"
        className="bg-white border border-slate-200 rounded-md overflow-hidden"
      >
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
              3. CCD Line FWHM Check (Left / Centre / Right)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Expected in <span className="font-mono">Extra Data</span> as &ldquo;CCD Left / Centre / Right&rdquo; or &ldquo;1st lens left / centre / right&rdquo; (spaces, underscores, or hyphens). Target FWHM: under{' '}
              <span className="font-mono font-semibold text-slate-700">
                {CCD_FWHM_TARGET.toFixed(1)}
              </span>
              .
            </p>
          </div>
          <StatusBadge status={ccdFwhmCheck.status} />
        </div>

        <div className="p-4 space-y-4">
          <p className="text-xs text-slate-700">{ccdFwhmCheck.summary}</p>
          <FindingsList check={ccdFwhmCheck} />

          {report.ccdFwhmRows.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 rounded">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                    <th className="py-2 px-3">Position</th>
                    <th className="py-2 px-3">Scan File</th>
                    <th className="py-2 px-3">Peak X</th>
                    <th className="py-2 px-3">Fit Model</th>
                    <th className="py-2 px-3">FWHM</th>
                    <th className="py-2 px-3">Target</th>
                    <th className="py-2 px-3 text-right">Result</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.ccdFwhmRows.map((row) => (
                    <tr
                      key={row.sampleId}
                      className={
                        row.status === 'fail' ? 'bg-red-50/60' : 'hover:bg-slate-50/70'
                      }
                    >
                      <td className="py-2 px-3 font-medium text-slate-800 whitespace-nowrap">
                        {row.positionLabel}
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-800">
                        <button
                          type="button"
                          onClick={() => onSelectSampleInSpectrum(row.sampleId)}
                          className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 hover:underline text-left cursor-pointer"
                          title="Inspect scan in Spectrum view"
                        >
                          <span>{stripWdfExtension(row.fileName)}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                        </button>
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {row.peakX !== null ? row.peakX.toFixed(2) : '—'}
                      </td>
                      <td className="py-2 px-3 text-slate-600 whitespace-nowrap">
                        {row.fitModel ?? '—'}
                        {row.rSquared !== null && (
                          <span className="ml-1.5 font-mono text-[10px] text-slate-400">
                            (R² {row.rSquared.toFixed(3)})
                          </span>
                        )}
                      </td>
                      <td
                        className={`py-2 px-3 font-mono tabular-nums font-semibold whitespace-nowrap ${
                          row.fwhm === null
                            ? 'text-amber-700'
                            : row.status === 'pass'
                              ? 'text-emerald-700'
                              : 'text-red-700'
                        }`}
                      >
                        {row.fwhm !== null ? row.fwhm.toFixed(2) : '—'}
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        &lt; {row.target.toFixed(1)}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <StatusBadge status={row.status} />
                      </td>
                    </tr>
                  ))}
                  {report.ccdFwhmMissingPositions.map((pos) => (
                    <tr key={`missing-${pos}`} className="bg-amber-50/40">
                      <td className="py-2 px-3 font-medium text-amber-800 whitespace-nowrap">
                        {pos === 'left' ? 'Left' : pos === 'centre' ? 'Centre' : 'Right'}
                      </td>
                      <td className="py-2 px-3 text-amber-700 italic" colSpan={5}>
                        No matching scan loaded
                      </td>
                      <td className="py-2 px-3 text-right">
                        <StatusBadge status="warn" labelOverride="Missing" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* SECTION 4: Calibration & Registry QA Checks */}
      <section
        data-testid="report-registry-qa-section"
        className="bg-white border border-slate-200 rounded-md overflow-hidden"
      >
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
              4. System Calibration &amp; Registry Checks
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Supporting commissioning checks from the selected system registry.
            </p>
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            {secondaryChecks.length} check{secondaryChecks.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="divide-y divide-slate-100">
          {secondaryChecks.map((check) => (
            <div key={check.id} className="p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                    {check.category}
                  </span>
                  <h3 className="text-xs font-semibold text-slate-900">{check.title}</h3>
                </div>
                <StatusBadge status={check.status} />
              </div>
              <p className="text-xs text-slate-600 mt-1">{check.summary}</p>
              <FindingsList check={check} />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
