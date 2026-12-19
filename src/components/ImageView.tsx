import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  Moon,
  RotateCcw,
  RotateCw,
  Sun,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { formatImageByteSize, type LoadedImageFile } from '../lib/imageFiles';

interface ImageViewProps {
  image: LoadedImageFile;
  allImages: LoadedImageFile[];
  onSelectImage: (id: string) => void;
  onImageDimensionsResolved?: (id: string, width: number, height: number) => void;
  onBackToSpectrum?: () => void;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 16;

export const ImageView: React.FC<ImageViewProps> = ({
  image,
  allImages,
  onSelectImage,
  onImageDimensionsResolved,
  onBackToSpectrum,
  isFullscreen = false,
  onToggleFullscreen,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);

  const [fitMode, setFitMode] = useState<'fit' | 'manual'>('fit');
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [rotation, setRotation] = useState<number>(0);
  const [darkBackdrop, setDarkBackdrop] = useState<boolean>(false);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(
    image.width && image.height ? { width: image.width, height: image.height } : null,
  );
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 800,
    height: 520,
  });
  const [loadError, setLoadError] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const dragStartRef = useRef<{
    clientX: number;
    clientY: number;
    panX: number;
    panY: number;
  } | null>(null);

  const currentIndex = useMemo(
    () => allImages.findIndex((item) => item.id === image.id),
    [allImages, image.id],
  );
  const hasMultipleImages = allImages.length > 1;

  // Reset transform & error state whenever switching to another image
  useEffect(() => {
    setFitMode('fit');
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setRotation(0);
    setLoadError(false);
    setNaturalSize(
      image.width && image.height ? { width: image.width, height: image.height } : null,
    );
  }, [image.id, image.width, image.height]);

  // Track stage viewport size so "Fit" scale is exact across window/fullscreen resizes
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitScale = useMemo(() => {
    if (!naturalSize || naturalSize.width <= 0 || naturalSize.height <= 0) return 1;
    const isQuarterTurn = Math.abs(rotation) % 180 === 90;
    const effectiveW = isQuarterTurn ? naturalSize.height : naturalSize.width;
    const effectiveH = isQuarterTurn ? naturalSize.width : naturalSize.height;
    const padX = 48;
    const padY = 48;
    const availW = Math.max(120, stageSize.width - padX);
    const availH = Math.max(120, stageSize.height - padY);
    const scale = Math.min(availW / effectiveW, availH / effectiveH, 1);
    return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, scale));
  }, [naturalSize, rotation, stageSize]);

  const effectiveZoom = fitMode === 'fit' ? fitScale : zoom;
  const zoomPercent = Math.round(effectiveZoom * 100);

  const applyZoom = useCallback(
    (nextScale: number) => {
      const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextScale));
      setFitMode('manual');
      setZoom(clamped);
    },
    [],
  );

  const handleZoomIn = useCallback(() => {
    applyZoom(effectiveZoom * 1.25);
  }, [applyZoom, effectiveZoom]);

  const handleZoomOut = useCallback(() => {
    applyZoom(effectiveZoom / 1.25);
  }, [applyZoom, effectiveZoom]);

  const handleFit = useCallback(() => {
    setFitMode('fit');
    setPan({ x: 0, y: 0 });
  }, []);

  const handleActualSize = useCallback(() => {
    setFitMode('manual');
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const handleRotate = useCallback(() => {
    setRotation((prev) => (prev + 90) % 360);
  }, []);

  const handleReset = useCallback(() => {
    setFitMode('fit');
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setRotation(0);
  }, []);

  const handlePrevImage = useCallback(() => {
    if (!hasMultipleImages || currentIndex < 0) return;
    const nextIdx = (currentIndex - 1 + allImages.length) % allImages.length;
    onSelectImage(allImages[nextIdx].id);
  }, [allImages, currentIndex, hasMultipleImages, onSelectImage]);

  const handleNextImage = useCallback(() => {
    if (!hasMultipleImages || currentIndex < 0) return;
    const nextIdx = (currentIndex + 1) % allImages.length;
    onSelectImage(allImages[nextIdx].id);
  }, [allImages, currentIndex, hasMultipleImages, onSelectImage]);

  // Keyboard shortcuts for fast inspection (Left/Right image nav, +/- zoom, 0 fit, R rotate)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowLeft' && hasMultipleImages) {
        e.preventDefault();
        handlePrevImage();
      } else if (e.key === 'ArrowRight' && hasMultipleImages) {
        e.preventDefault();
        handleNextImage();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        handleZoomIn();
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        handleZoomOut();
      } else if (e.key === '0') {
        e.preventDefault();
        handleFit();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        handleRotate();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasMultipleImages, handlePrevImage, handleNextImage, handleZoomIn, handleZoomOut, handleFit, handleRotate]);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    applyZoom(effectiveZoom * factor);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || loadError) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      panX: pan.x,
      panY: pan.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging || !dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.clientX;
    const dy = e.clientY - dragStartRef.current.clientY;
    setPan({
      x: dragStartRef.current.panX + dx,
      y: dragStartRef.current.panY + dy,
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setIsDragging(false);
    dragStartRef.current = null;
  };

  const handleDownload = () => {
    const a = document.createElement('a');
    a.href = image.objectUrl;
    a.download = image.fileName;
    a.click();
  };

  const displayWidth = naturalSize?.width ?? image.width;
  const displayHeight = naturalSize?.height ?? image.height;
  const metaParts = [
    image.format,
    displayWidth && displayHeight ? `${displayWidth} × ${displayHeight} px` : null,
    image.bitDepth ? `${image.bitDepth}-bit` : null,
    formatImageByteSize(image.byteLength),
    image.folderName ? `Folder: ${image.folderName}` : null,
  ].filter(Boolean);

  return (
    <div
      data-testid="image-viewer"
      className="flex flex-col h-full min-h-0 bg-white border border-slate-200 rounded-md overflow-hidden"
    >
      {/* Top Instrument Header & Controls */}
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
            <ImageIcon className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h2
                  className="text-xs font-semibold text-slate-900 truncate"
                  title={image.sourceLabel}
                >
                  {image.fileName}
                </h2>
                {hasMultipleImages && currentIndex >= 0 && (
                  <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                    {currentIndex + 1} / {allImages.length}
                  </span>
                )}
              </div>
              <p className="text-[11px] font-mono tabular-nums text-slate-500 truncate">
                {metaParts.join(' · ')}
              </p>
            </div>
          </div>
        </div>

        {/* Viewing Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          {hasMultipleImages && (
            <div className="inline-flex items-center border border-slate-200 rounded bg-white overflow-hidden">
              <button
                type="button"
                onClick={handlePrevImage}
                className="p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer border-r border-slate-200"
                title="Previous image (Left Arrow)"
                aria-label="Previous image"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleNextImage}
                className="p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
                title="Next image (Right Arrow)"
                aria-label="Next image"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="inline-flex items-center border border-slate-200 rounded bg-white overflow-hidden">
            <button
              type="button"
              onClick={handleZoomOut}
              className="p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer border-r border-slate-200"
              title="Zoom out (-)"
              aria-label="Zoom out"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span
              data-testid="image-zoom-readout"
              className="px-2 py-0.5 text-[11px] font-mono tabular-nums text-slate-700 min-w-[3.4rem] text-center select-none"
            >
              {zoomPercent}%
            </span>
            <button
              type="button"
              onClick={handleZoomIn}
              className="p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer border-l border-slate-200"
              title="Zoom in (+)"
              aria-label="Zoom in"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="inline-flex items-center border border-slate-200 rounded bg-white overflow-hidden">
            <button
              type="button"
              onClick={handleFit}
              className={`px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer border-r border-slate-200 ${
                fitMode === 'fit'
                  ? 'bg-blue-50 text-blue-700 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
              title="Fit image to window (0)"
            >
              Fit
            </button>
            <button
              type="button"
              onClick={handleActualSize}
              className={`px-2 py-1 text-[11px] font-mono tabular-nums transition-colors cursor-pointer ${
                fitMode === 'manual' && Math.abs(zoom - 1) < 0.01
                  ? 'bg-blue-50 text-blue-700 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
              title="Actual 1:1 pixel size"
            >
              100%
            </button>
          </div>

          <button
            type="button"
            onClick={handleRotate}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
            title="Rotate 90° clockwise (R)"
            aria-label="Rotate 90 degrees"
          >
            <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
            {rotation > 0 && <span className="font-mono tabular-nums">{rotation}°</span>}
          </button>

          <button
            type="button"
            onClick={() => setDarkBackdrop((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium border rounded transition-colors cursor-pointer ${
              darkBackdrop
                ? 'bg-slate-800 border-slate-700 text-slate-100 hover:bg-slate-700'
                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
            }`}
            title={darkBackdrop ? 'Switch to light canvas backdrop' : 'Switch to dark canvas backdrop'}
            aria-label="Toggle canvas backdrop"
          >
            {darkBackdrop ? (
              <Sun className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <Moon className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{darkBackdrop ? 'Dark' : 'Light'}</span>
          </button>

          <button
            type="button"
            onClick={handleReset}
            className="p-1 text-slate-600 bg-white border border-slate-200 rounded hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
            title="Reset zoom, pan, and rotation"
            aria-label="Reset view"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
            title={`Download ${image.fileName}`}
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Save</span>
          </button>

          {onToggleFullscreen && (
            <button
              type="button"
              onClick={onToggleFullscreen}
              className="p-1 text-slate-600 bg-white border border-slate-200 rounded hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
              title={isFullscreen ? 'Exit fullscreen (Esc)' : 'Expand image to fullscreen'}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            >
              {isFullscreen ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Main Interactive Image Stage */}
      <div
        ref={stageRef}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={() => (fitMode === 'fit' ? handleActualSize() : handleFit())}
        className={`relative flex-1 min-h-0 overflow-hidden select-none flex items-center justify-center ${
          darkBackdrop ? 'bg-slate-950' : 'bg-slate-100/90'
        } ${isDragging ? 'cursor-grabbing' : 'cursor-grab'}`}
      >
        {loadError ? (
          <div className="max-w-sm text-center px-5 py-4 rounded-md border border-slate-200 bg-white shadow-xs">
            <ImageIcon className="w-7 h-7 text-slate-400 mx-auto mb-2" aria-hidden="true" />
            <div className="text-xs font-semibold text-slate-900">Unable to display image</div>
            <p className="text-[11px] text-slate-500 mt-1">
              This {image.format} file could not be decoded by the browser. You can still download
              the original file using the Save button above.
            </p>
          </div>
        ) : (
          <img
            src={image.objectUrl}
            alt={image.fileName}
            draggable={false}
            onLoad={(e) => {
              const imgEl = e.currentTarget;
              if (imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
                setNaturalSize({ width: imgEl.naturalWidth, height: imgEl.naturalHeight });
                if (
                  onImageDimensionsResolved &&
                  (image.width !== imgEl.naturalWidth || image.height !== imgEl.naturalHeight)
                ) {
                  onImageDimensionsResolved(image.id, imgEl.naturalWidth, imgEl.naturalHeight);
                }
              }
            }}
            onError={() => setLoadError(true)}
            className={`max-w-none shadow-sm transition-transform duration-75 ${
              effectiveZoom >= 3 ? '[image-rendering:pixelated]' : ''
            } ${darkBackdrop ? 'ring-1 ring-white/15' : 'ring-1 ring-slate-300/80 bg-white'}`}
            style={{
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${effectiveZoom}) rotate(${rotation}deg)`,
              transformOrigin: 'center center',
            }}
          />
        )}

        {/* Subtle bottom-left interaction hint */}
        {!loadError && (
          <div
            className={`pointer-events-none absolute bottom-2.5 left-3 px-2 py-0.5 rounded text-[10px] font-mono ${
              darkBackdrop
                ? 'bg-slate-900/80 text-slate-300 border border-slate-700/80'
                : 'bg-white/85 text-slate-500 border border-slate-200/90'
            }`}
          >
            Scroll to zoom · Drag to pan · Double-click Fit / 100%
          </div>
        )}
      </div>

      {/* Bottom Filmstrip Strip when 2+ images are loaded */}
      {hasMultipleImages && (
        <div className="shrink-0 border-t border-slate-200 bg-slate-50/80 px-3 py-2 overflow-x-auto">
          <div className="flex items-center gap-2">
            {allImages.map((item) => {
              const isSelected = item.id === image.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectImage(item.id)}
                  title={item.sourceLabel}
                  className={`group flex items-center gap-2 pr-2.5 pl-1 py-1 rounded border text-left transition-colors cursor-pointer shrink-0 max-w-[200px] ${
                    isSelected
                      ? 'bg-blue-50 border-blue-600 text-slate-900'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
                  }`}
                >
                  <div className="w-9 h-7 rounded-xs overflow-hidden bg-slate-100 border border-slate-200 shrink-0 flex items-center justify-center">
                    <img
                      src={item.objectUrl}
                      alt=""
                      loading="lazy"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="min-w-0">
                    <div
                      className={`text-[11px] truncate ${
                        isSelected ? 'font-semibold text-slate-900' : 'font-medium text-slate-800'
                      }`}
                    >
                      {item.fileName}
                    </div>
                    <div className="text-[10px] font-mono tabular-nums text-slate-500">
                      {item.format}
                      {item.width && item.height ? ` · ${item.width}×${item.height}` : ''}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
