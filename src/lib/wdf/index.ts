export * from './types';
export { parsePsetBlock, parsePsetBlockWithEnd, filetimeToIso, KNOWN_PSET_KEYS } from './pset';
export {
  parseWdf,
  parseWdfFile,
  getSpectrum,
  convertXAxis,
  computeSignalToBaselineMap,
  detectPeaks,
  subtractBaseline,
  autoSubtractBaseline,
  wdfToCsv,
  type SpectralTargetUnit,
  type IntegrationMode,
  type ComputedIntegrationMap,
} from './parser';
export {
  parseArithmeticExpression,
  evaluateArithmeticAst,
  computeSpectrumArithmetic,
  type ArithmeticOperator,
  type ArithmeticExprNode,
  type ParsedArithmeticExpression,
  type SpectrumArithmeticInput,
  type SpectrumArithmeticResult,
} from './arithmetic';
export {
  smoothSpectrumSavitzkyGolay,
  autoSmoothSpectrum,
  type SmoothOptions,
  type AutoSmoothResult,
} from './smoothing';
export {
  fitPeakCurve,
  fitGaussianPeak,
  estimatePeakWidthAndBaseline,
  samplePeakCurve,
  sampleGaussianPeakCurve,
  interpolateAxisAtPixel,
  findPixelAtAxisValue,
  CURVE_FIT_MODEL_NAMES,
  type CurveFitMethod,
  type ResolvedCurveFitModel,
  type CurveFitOptions,
  type RenishawWireFitParams,
  type CurveFitResult,
  type GaussianPeakFit,
  type PeakWidthBaselineEstimate,
  type SampledCurvePoint,
} from './curveFit';
export {
  parseWhiteLightExif,
  isSpatialMap2D,
  buildSpatialGrid2D,
  sampleColormapRgb,
  getColormapCssGradient,
  MAP_COLORMAPS,
  type WhiteLightSpatialMeta,
  type SpatialCell2D,
  type SpatialGrid2D,
  type MapColormapId,
  type MapColormapDef,
} from './spatialMap';
export {
  isGratingCalInfoText,
  hasGratingCalInfoSignature,
  parseGratingCalInfo,
  computeAbsWavenumberAtPixel,
  solveMotorStepForCenterWavenumber,
  isPixelAxisWdf,
  resolveSpectrumGratingPosition,
  convertPixelsWithGratingCal,
  matchCalInfoToWdf,
  type GratingCalErrorRow,
  type GratingCalInfo,
  type SpectrumGratingPosition,
  type GratingCalCandidate,
} from './gratingCal';


