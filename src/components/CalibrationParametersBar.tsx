import type { CalibrationParameterSource } from '../lib/wdf';

export interface CalibrationRegistryOption {
  id: string;
  fileName: string;
  isLatest: boolean;
}

interface CalibrationParametersBarProps {
  effectiveSource: CalibrationParameterSource | null;
  onSelectSource: (source: CalibrationParameterSource) => void;
  hasCalInfo: boolean;
  calInfoFileName?: string | null;
  registryOptions: CalibrationRegistryOption[];
  selectedRegistryId: string | null;
  onSelectRegistryId: (registryId: string) => void;
  hasRegistryCal: boolean;
  hasEmbeddedWdf: boolean;
  hasCalLines: boolean;
  calLinesFileName?: string | null;
  rmsDeviation?: number | null;
  weightedRmsDeviation?: number | null;
  sourceDetail?: string | null;
  error?: string | null;
}

export function CalibrationParametersBar({
  effectiveSource,
  onSelectSource,
  hasCalInfo,
  calInfoFileName,
  registryOptions,
  selectedRegistryId,
  onSelectRegistryId,
  hasRegistryCal,
  hasEmbeddedWdf,
  hasCalLines,
  calLinesFileName,
  rmsDeviation,
  weightedRmsDeviation,
  sourceDetail,
  error,
}: CalibrationParametersBarProps) {
  const selectedReg =
    registryOptions.find((r) => r.id === selectedRegistryId) ?? registryOptions[0] ?? null;
  const isRegistryActive = effectiveSource === 'registry';

  const registryButtonLabel = selectedReg
    ? selectedReg.isLatest
      ? 'Latest .reg'
      : '.reg Version'
    : 'Latest .reg';

  const sourceOptions = [
    {
      id: 'calInfo' as const,
      label: 'CalInfo.txt',
      available: hasCalInfo,
      tooltip:
        hasCalInfo && calInfoFileName
          ? `Use parameters saved in ${calInfoFileName}`
          : 'Load a *_CalInfo.txt file to enable',
    },
    {
      id: 'registry' as const,
      label: registryButtonLabel,
      available: hasRegistryCal,
      tooltip: selectedReg
        ? `Use grating calibration parameters from ${selectedReg.fileName}`
        : 'Load a Renishaw .reg / .rrg file with grating calibration parameters to enable',
    },
    {
      id: 'wdf' as const,
      label: '.wdf File',
      available: hasEmbeddedWdf,
      tooltip: hasEmbeddedWdf
        ? 'Use calibration parameters embedded inside this .wdf file (WARA + XCAL)'
        : 'No companion .wdf file with embedded WARA + XCAL calibration parameters',
    },
    {
      id: 'scansUnweighted' as const,
      label: 'Scans + .lns (Unweighted)',
      available: hasCalLines,
      tooltip:
        hasCalLines && calLinesFileName
          ? `Fit unweighted cm⁻¹ least-squares model from scan peaks + ${calLinesFileName}`
          : 'Load a matching GratingCalData .wdf and .lns file to fit from scans',
    },
    {
      id: 'scansWeighted' as const,
      label: 'Scans + .lns (Weighted)',
      available: hasCalLines,
      tooltip:
        hasCalLines && calLinesFileName
          ? `Fit band-count & dispersion-weighted model (1 / [N_band · (cm⁻¹/px)²]) from scan peaks + ${calLinesFileName}`
          : 'Load a matching GratingCalData .wdf and .lns file to fit weighted model from scans',
    },
  ];

  return (
    <div
      data-testid="cal-param-source-bar"
      className="bg-white border border-slate-200 rounded px-4 py-2 space-y-1.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 min-w-0">
          <span className="text-[11px] font-semibold text-slate-700 whitespace-nowrap">
            Calibration Parameters:
          </span>

          <div
            role="group"
            aria-label="Calibration parameter source"
            data-testid="cal-param-source-selector"
            className="inline-flex flex-wrap items-center rounded border border-indigo-200/90 bg-white overflow-hidden divide-x divide-indigo-100"
          >
            {sourceOptions.map((opt) => {
              const isActive = effectiveSource === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`cal-source-${opt.id}`}
                  aria-pressed={isActive}
                  disabled={!opt.available}
                  title={opt.tooltip}
                  onClick={() => onSelectSource(opt.id)}
                  className={`px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                    !opt.available
                      ? 'text-slate-400 bg-slate-50/70 cursor-not-allowed'
                      : isActive
                        ? 'bg-indigo-600 text-white cursor-pointer'
                        : 'text-slate-700 hover:bg-indigo-50 hover:text-indigo-900 cursor-pointer'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {registryOptions.length > 0 && selectedReg && (
            <label className="inline-flex items-center gap-1.5 min-w-0">
              <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap">
                .reg version:
              </span>
              <select
                data-testid="cal-registry-select"
                aria-label="Select registry version for calibration parameters"
                value={selectedReg.id}
                onChange={(e) => {
                  const nextId = e.target.value;
                  onSelectRegistryId(nextId);
                  onSelectSource('registry');
                }}
                title="Choose which loaded .reg / .rrg file supplies calibration parameters"
                className={`max-w-[260px] px-2 py-0.5 rounded border text-[11px] font-mono truncate cursor-pointer transition-colors focus:outline-none focus:ring-1 focus:ring-indigo-500 ${
                  isRegistryActive
                    ? 'border-indigo-300 bg-indigo-50/70 text-indigo-950 font-medium'
                    : 'border-slate-300 bg-white text-slate-700 hover:border-slate-400'
                }`}
              >
                {registryOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.fileName}
                    {opt.isLatest ? ' (Latest)' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {rmsDeviation !== null && rmsDeviation !== undefined && (
          <span
            data-testid="cal-param-bar-rms"
            className="font-mono text-[11px] tabular-nums text-slate-700 whitespace-nowrap shrink-0"
          >
            RMS{' '}
            <strong className="font-semibold text-slate-900">
              {rmsDeviation.toFixed(4)} cm⁻¹
            </strong>
            {weightedRmsDeviation != null && (
              <>
                {' · W-RMS '}
                <strong className="font-semibold text-violet-800">
                  {weightedRmsDeviation.toFixed(4)} cm⁻¹
                </strong>
              </>
            )}
          </span>
        )}
      </div>

      {error ? (
        <div
          data-testid="cal-source-error"
          className="font-mono text-[11px] text-rose-700"
        >
          {error}
        </div>
      ) : sourceDetail ? (
        <div
          data-testid="cal-source-detail"
          className="font-mono text-[11px] text-slate-500 truncate"
          title={sourceDetail}
        >
          {sourceDetail}
        </div>
      ) : null}
    </div>
  );
}
