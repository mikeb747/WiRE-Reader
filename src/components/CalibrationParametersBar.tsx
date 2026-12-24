import {
  DEFAULT_CALIBRATION_WEIGHTING_AXES,
  type CalibrationParameterSource,
  type CalibrationWeightingAxes,
} from '../lib/wdf';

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
  weightedAxes?: CalibrationWeightingAxes;
  onChangeWeightedAxes?: (axes: CalibrationWeightingAxes) => void;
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
  weightedAxes = DEFAULT_CALIBRATION_WEIGHTING_AXES,
  onChangeWeightedAxes,
  rmsDeviation,
  weightedRmsDeviation,
  sourceDetail,
  error,
}: CalibrationParametersBarProps) {
  const selectedReg =
    registryOptions.find((r) => r.id === selectedRegistryId) ?? registryOptions[0] ?? null;
  const isRegistryActive = effectiveSource === 'registry';
  const isWeightedActive = effectiveSource === 'scansWeighted';

  const registryButtonLabel = selectedReg
    ? selectedReg.isLatest
      ? 'Latest .reg'
      : '.reg Version'
    : 'Latest .reg';

  const handleToggleWeightedAxis = (axis: 'weightY' | 'weightX') => {
    if (!hasCalLines || !onChangeWeightedAxes) return;
    const next: CalibrationWeightingAxes = {
      ...weightedAxes,
      [axis]: !weightedAxes[axis],
    };
    onChangeWeightedAxes(next);
    if (!isWeightedActive) {
      onSelectSource('scansWeighted');
    }
  };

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
          ? `Fit weighted model using selected Y (peak count) and/or X (range line density) weighting from scan peaks + ${calLinesFileName}`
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

          {hasCalLines && onChangeWeightedAxes && (
            <div
              role="group"
              aria-label="Weighted calibration axes"
              data-testid="cal-weighted-axes-group"
              className={`inline-flex items-center gap-2.5 px-2.5 py-0.5 rounded border text-[11px] transition-colors ${
                isWeightedActive
                  ? 'border-violet-300 bg-violet-50/70 text-violet-950'
                  : 'border-slate-200 bg-slate-50/60 text-slate-600'
              }`}
            >
              <span className="font-semibold text-[10px] uppercase tracking-wide whitespace-nowrap">
                Weight:
              </span>
              <label
                title="Y weighting (1 / N_band): balance peaks detected in more scans so heavily repeated peaks don't skew the calibration"
                className="inline-flex items-center gap-1 cursor-pointer select-none whitespace-nowrap"
              >
                <input
                  type="checkbox"
                  data-testid="cal-weight-axis-y"
                  checked={weightedAxes.weightY}
                  onChange={() => handleToggleWeightedAxis('weightY')}
                  className="h-3.5 w-3.5 rounded border-slate-300 accent-violet-600 cursor-pointer"
                />
                <span className="font-medium">Y</span>
                <span className="text-[10px] text-slate-500">(Peak count)</span>
              </label>
              <label
                title="X weighting (1 / X_density): balance line density across the spectral range so clustered lines at one end don't skew the calibration"
                className="inline-flex items-center gap-1 cursor-pointer select-none whitespace-nowrap"
              >
                <input
                  type="checkbox"
                  data-testid="cal-weight-axis-x"
                  checked={weightedAxes.weightX}
                  onChange={() => handleToggleWeightedAxis('weightX')}
                  className="h-3.5 w-3.5 rounded border-slate-300 accent-violet-600 cursor-pointer"
                />
                <span className="font-medium">X</span>
                <span className="text-[10px] text-slate-500">(Line density)</span>
              </label>
            </div>
          )}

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
