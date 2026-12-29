import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildCalInfoFromRegistry,
  buildCalInfoFromRegistryForCalInfo,
  buildCalInfoFromWdfEmbedded,
  buildCalInfoFromWdfScansAndLines,
  isPixelAxisWdf,
  listCalibrationRegistries,
  matchCalInfoToWdf,
  matchLinesFileToWdf,
  DEFAULT_CALIBRATION_WEIGHTING_AXES,
  formatCalibrationWeightingAxesLabel,
  resolveCalibrationLaserWavenumber,
  type CalibrationParameterSource,
  type CalibrationWeightingAxes,
  type GratingCalInfo,
} from '../lib/wdf';
import {
  CalibrationParametersBar,
  type CalibrationRegistryOption,
} from './CalibrationParametersBar';
import { CalInfoScatterPlot } from './CalInfoScatterPlot';
import type {
  LoadedCalInfoFile,
  LoadedCalibrationLinesFile,
  LoadedRegistryFile,
  LoadedSample,
} from './Sidebar';

interface StandaloneCalInfoViewProps {
  calInfoFile: LoadedCalInfoFile;
  allCalInfoFiles: LoadedCalInfoFile[];
  registryFiles: LoadedRegistryFile[];
  samples: LoadedSample[];
  calLinesFiles: LoadedCalibrationLinesFile[];
  onDownloadCalInfo: (calFile: LoadedCalInfoFile) => void;
  onBackToSpectrum?: () => void;
}

export function StandaloneCalInfoView({
  calInfoFile,
  allCalInfoFiles,
  registryFiles,
  samples,
  calLinesFiles,
  onDownloadCalInfo,
  onBackToSpectrum,
}: StandaloneCalInfoViewProps) {
  const [selectedSource, setSelectedSource] = useState<CalibrationParameterSource>('calInfo');
  const [selectedRegistryId, setSelectedRegistryId] = useState<string | null>(null);
  const [weightedAxes, setWeightedAxes] = useState<CalibrationWeightingAxes>(
    DEFAULT_CALIBRATION_WEIGHTING_AXES,
  );
  const [recalculatedCal, setRecalculatedCal] = useState<GratingCalInfo | null>(null);
  const scansFitCacheRef = useRef<
    Map<string, { file: LoadedCalInfoFile | null; error: string | null }>
  >(new Map());

  // Reset source back to CalInfo.txt whenever the user switches to a different CalInfo file
  useEffect(() => {
    setSelectedSource('calInfo');
    setSelectedRegistryId(null);
    setRecalculatedCal(null);
  }, [calInfoFile.id]);

  const matchedWdfSample = useMemo(
    () =>
      samples.find(
        (s) =>
          isPixelAxisWdf(s.wdf) &&
          matchCalInfoToWdf(s.wdf, s.fileName, s.folderName, allCalInfoFiles) === calInfoFile.id,
      ) ?? null,
    [samples, allCalInfoFiles, calInfoFile.id],
  );

  const matchedLinesFile = useMemo(() => {
    if (!matchedWdfSample) return null;
    const matchedId = matchLinesFileToWdf(
      matchedWdfSample.wdf,
      matchedWdfSample.fileName,
      matchedWdfSample.folderName,
      calInfoFile.calInfo,
      calLinesFiles,
    );
    return matchedId ? (calLinesFiles.find((l) => l.id === matchedId) ?? null) : null;
  }, [matchedWdfSample, calInfoFile.calInfo, calLinesFiles]);

  const { registries: calibratableRegistries, latestRegistry } = useMemo(
    () =>
      listCalibrationRegistries(registryFiles, {
        wdf: matchedWdfSample?.wdf ?? null,
        wdfFileName: matchedWdfSample?.fileName ?? null,
        calInfo: calInfoFile.calInfo,
      }),
    [registryFiles, matchedWdfSample, calInfoFile.calInfo],
  );

  const activeRegistryCandidate = useMemo(() => {
    if (selectedRegistryId) {
      const found = calibratableRegistries.find((r) => r.id === selectedRegistryId);
      if (found) return found;
    }
    return latestRegistry ?? calibratableRegistries[0] ?? null;
  }, [calibratableRegistries, selectedRegistryId, latestRegistry]);

  const registryOptions = useMemo<CalibrationRegistryOption[]>(
    () =>
      calibratableRegistries.map((r) => ({
        id: r.id,
        fileName: r.fileName,
        isLatest: latestRegistry?.id === r.id,
      })),
    [calibratableRegistries, latestRegistry],
  );

  const registryCalInfo = useMemo<LoadedCalInfoFile | null>(() => {
    if (!activeRegistryCandidate) return null;
    const built =
      calInfoFile.calInfo.errorRows.length > 0
        ? buildCalInfoFromRegistryForCalInfo(
            activeRegistryCandidate,
            calInfoFile.calInfo,
            calInfoFile.fileName,
          )
        : matchedWdfSample
          ? buildCalInfoFromRegistry(activeRegistryCandidate, matchedWdfSample.wdf, {
              wdfFileName: matchedWdfSample.fileName,
              linesFile: matchedLinesFile?.linesFile ?? null,
            })
          : null;
    if (!built) return null;
    return {
      id: `standalone-reg:${calInfoFile.id}:${activeRegistryCandidate.id}`,
      fileName: built.fileName,
      folderName: activeRegistryCandidate.folderName,
      sourceLabel: activeRegistryCandidate.fileName,
      calInfo: built.calInfo,
      isBuilt: true,
      buildMethod: 'registry',
    };
  }, [activeRegistryCandidate, calInfoFile, matchedWdfSample, matchedLinesFile]);

  const embeddedWdfCalInfo = useMemo<LoadedCalInfoFile | null>(() => {
    if (!matchedWdfSample) return null;
    const built = buildCalInfoFromWdfEmbedded(matchedWdfSample.wdf, {
      wdfFileName: matchedWdfSample.fileName,
      linesFile: matchedLinesFile?.linesFile ?? null,
    });
    if (!built) return null;
    return {
      id: `standalone-wdf:${matchedWdfSample.id}`,
      fileName: built.fileName,
      folderName: matchedWdfSample.folderName,
      sourceLabel: matchedWdfSample.fileName,
      calInfo: built.calInfo,
      isBuilt: true,
      buildMethod: 'wdfEmbedded',
      sourceWdfId: matchedWdfSample.id,
    };
  }, [matchedWdfSample, matchedLinesFile]);

  const isSourceAvailable = (src: CalibrationParameterSource): boolean => {
    switch (src) {
      case 'calInfo':
        return true;
      case 'registry':
        return Boolean(registryCalInfo);
      case 'wdf':
        return Boolean(embeddedWdfCalInfo);
      case 'scansUnweighted':
      case 'scansWeighted':
        return Boolean(matchedWdfSample && matchedLinesFile);
    }
  };

  const effectiveSource: CalibrationParameterSource = isSourceAvailable(selectedSource)
    ? selectedSource
    : 'calInfo';

  const scansFitResult = useMemo<{ file: LoadedCalInfoFile | null; error: string | null }>(() => {
    if (
      !matchedWdfSample ||
      !matchedLinesFile ||
      (effectiveSource !== 'scansUnweighted' && effectiveSource !== 'scansWeighted')
    ) {
      return { file: null, error: null };
    }
    const weighting = effectiveSource === 'scansWeighted' ? 'weighted' : 'unweighted';
    const axesKey =
      weighting === 'weighted'
        ? `${weightedAxes.weightY ? 'Y' : ''}${weightedAxes.weightX ? 'X' : ''}` || 'none'
        : 'u';
    const disabledKeyPart = matchedLinesFile.disabledLineKeys
      ? matchedLinesFile.disabledLineKeys.slice().sort().join(',')
      : '';
    const cacheKey = `${matchedWdfSample.id}:${matchedLinesFile.id}:${weighting}:${axesKey}:${disabledKeyPart}`;
    const cached = scansFitCacheRef.current.get(cacheKey);
    if (cached) return cached;

    try {
      const built = buildCalInfoFromWdfScansAndLines(
        matchedWdfSample.wdf,
        matchedLinesFile.linesFile,
        {
          wdfFileName: matchedWdfSample.fileName,
          weighting,
          weightingAxes: weighting === 'weighted' ? weightedAxes : undefined,
        },
      );
      const entry = {
        file: {
          id: `standalone-scans:${cacheKey}`,
          fileName: built.fileName,
          folderName: matchedWdfSample.folderName,
          sourceLabel:
            weighting === 'weighted'
              ? `${matchedWdfSample.fileName} + ${matchedLinesFile.fileName} (weighted ${formatCalibrationWeightingAxesLabel(weightedAxes)})`
              : `${matchedWdfSample.fileName} + ${matchedLinesFile.fileName} (unweighted)`,
          calInfo: built.calInfo,
          isBuilt: true,
          buildMethod: built.method,
          sourceWdfId: matchedWdfSample.id,
        } satisfies LoadedCalInfoFile,
        error: null,
      };
      scansFitCacheRef.current.set(cacheKey, entry);
      return entry;
    } catch (err) {
      const entry = {
        file: null,
        error: err instanceof Error ? err.message : 'Unable to fit calibration from scans + .lns.',
      };
      scansFitCacheRef.current.set(cacheKey, entry);
      return entry;
    }
  }, [matchedWdfSample, matchedLinesFile, effectiveSource, weightedAxes]);

  const displayedCalFile: LoadedCalInfoFile = useMemo(() => {
    if (effectiveSource === 'registry' && registryCalInfo) return registryCalInfo;
    if (effectiveSource === 'wdf' && embeddedWdfCalInfo) return embeddedWdfCalInfo;
    if (
      (effectiveSource === 'scansUnweighted' || effectiveSource === 'scansWeighted') &&
      scansFitResult.file
    ) {
      return scansFitResult.file;
    }
    return calInfoFile;
  }, [effectiveSource, registryCalInfo, embeddedWdfCalInfo, scansFitResult.file, calInfoFile]);

  const standaloneLaser = useMemo(
    () =>
      resolveCalibrationLaserWavenumber({
        wdf: matchedWdfSample?.wdf ?? null,
        wdfFileName: matchedWdfSample?.fileName ?? null,
        calInfo: displayedCalFile.calInfo,
        calInfoFileName: displayedCalFile.fileName,
      }),
    [matchedWdfSample, displayedCalFile],
  );

  const selectedRegOption =
    registryOptions.find((r) => r.id === activeRegistryCandidate?.id) ?? null;

  const effectiveStandaloneCal = recalculatedCal ?? displayedCalFile.calInfo;

  return (
    <div className="p-4 lg:p-6 space-y-4 max-w-6xl mx-auto">
      <CalibrationParametersBar
        effectiveSource={effectiveSource}
        onSelectSource={(src) => setSelectedSource(src)}
        hasCalInfo
        calInfoFileName={calInfoFile.fileName}
        registryOptions={registryOptions}
        selectedRegistryId={activeRegistryCandidate?.id ?? null}
        onSelectRegistryId={(id) => setSelectedRegistryId(id)}
        hasRegistryCal={Boolean(registryCalInfo)}
        hasEmbeddedWdf={Boolean(embeddedWdfCalInfo)}
        hasCalLines={Boolean(matchedWdfSample && matchedLinesFile)}
        calLinesFileName={matchedLinesFile?.fileName ?? null}
        weightedAxes={weightedAxes}
        onChangeWeightedAxes={(nextAxes) => {
          setWeightedAxes(nextAxes);
          setRecalculatedCal(null);
        }}
        rmsDeviation={effectiveStandaloneCal.rmsDeviation}
        weightedRmsDeviation={effectiveStandaloneCal.weightedRmsDeviation}
        sourceDetail={
          effectiveStandaloneCal.sourceDetail ??
          (effectiveSource === 'calInfo' ? `Saved in ${calInfoFile.fileName}` : null)
        }
        error={scansFitResult.error}
      />

      <CalInfoScatterPlot
        standalone
        noOuterPadding
        calInfo={displayedCalFile.calInfo}
        fileName={displayedCalFile.fileName}
        linesFile={matchedLinesFile?.linesFile ?? null}
        pixelRange={
          matchedWdfSample?.wdf.xAxis && matchedWdfSample.wdf.xAxis.values.length >= 2
            ? [
                matchedWdfSample.wdf.xAxis.values[0],
                matchedWdfSample.wdf.xAxis.values[matchedWdfSample.wdf.xAxis.values.length - 1],
              ]
            : null
        }
        isBuilt={displayedCalFile.isBuilt}
        buildMethod={displayedCalFile.buildMethod}
        registryBadgeLabel={
          selectedRegOption
            ? selectedRegOption.isLatest
              ? 'Latest .reg'
              : selectedRegOption.fileName
            : undefined
        }
        onRecalculatedCalInfo={setRecalculatedCal}
        onDownloadCalInfo={(overrideCal?: GratingCalInfo) =>
          onDownloadCalInfo(
            overrideCal ? { ...displayedCalFile, calInfo: overrideCal } : displayedCalFile,
          )
        }
        laserWavenumberCm1={standaloneLaser?.wavenumberCm1 ?? null}
        laserWavelengthNm={standaloneLaser?.wavelengthNm ?? null}
        onBackToSpectrum={onBackToSpectrum}
      />
    </div>
  );
}
