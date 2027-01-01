import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Maximize2,
  RefreshCw,
  WifiOff,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { formatFileSize } from '../utils/imageAttachments';

export interface LightboxMediaItem {
  id: string;
  kind: 'image' | 'video';
  name: string;
  caption?: string;
  sizeBytes?: number;
  src?: string;
  previewSrc?: string;
  loadSrc?: () => Promise<{ src: string; name?: string; sizeBytes?: number }>;
  onOpenLocal?: () => void;
  offline?: boolean;
}

interface MediaLightboxModalProps {
  items: LightboxMediaItem[];
  initialIndex: number;
  onClose: () => void;
}

export function MediaLightboxModal({
  items,
  initialIndex,
  onClose,
}: MediaLightboxModalProps) {
  const [index, setIndex] = useState(() =>
    Math.min(Math.max(0, initialIndex), Math.max(0, items.length - 1)),
  );
  const [zoom, setZoom] = useState(1);
  const [loadedSrcById, setLoadedSrcById] = useState<Record<string, string>>({});
  const [loadedMetaById, setLoadedMetaById] = useState<
    Record<string, { name?: string; sizeBytes?: number }>
  >({});
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [errorById, setErrorById] = useState<Record<string, string>>({});

  const item = items[index];
  const hasMultiple = items.length > 1;
  const resolvedSrc = item ? (item.src ?? loadedSrcById[item.id] ?? null) : null;
  const displaySrc = resolvedSrc ?? item?.previewSrc ?? null;
  const displayName = (item && loadedMetaById[item.id]?.name) || item?.name || 'Медиа';
  const displaySize = (item && loadedMetaById[item.id]?.sizeBytes) ?? item?.sizeBytes;
  const currentError = item ? errorById[item.id] : undefined;
  const isLoading = Boolean(item && loadingId === item.id);

  const itemId = item?.id;
  const itemSrc = item?.src;
  const itemOffline = item?.offline;
  const hasLoadSrc = Boolean(item?.loadSrc);
  const loadedSrcByIdRef = useRef(loadedSrcById);
  loadedSrcByIdRef.current = loadedSrcById;
  const itemLoadSrcRef = useRef(item?.loadSrc);
  itemLoadSrcRef.current = item?.loadSrc;

  // Trigger on-demand loading when opening a remote Party media item
  useEffect(() => {
    const loadSrc = itemLoadSrcRef.current;
    if (!itemId || itemSrc || loadedSrcByIdRef.current[itemId] || !loadSrc || itemOffline) return;
    let cancelled = false;
    setLoadingId(itemId);
    setErrorById((prev) => {
      if (!prev[itemId]) return prev;
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
    void loadSrc()
      .then((res) => {
        if (cancelled) return;
        setLoadedSrcById((prev) => ({ ...prev, [itemId]: res.src }));
        if (res.name || res.sizeBytes !== undefined) {
          setLoadedMetaById((prev) => ({
            ...prev,
            [itemId]: { name: res.name, sizeBytes: res.sizeBytes },
          }));
        }
      })
      .catch(() => {
        if (cancelled) return;
        setErrorById((prev) => ({
          ...prev,
          [itemId]: 'Не удалось загрузить медиафайл. Попробуйте ещё раз.',
        }));
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingId((prev) => (prev === itemId ? null : prev));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [itemId, itemSrc, itemOffline, hasLoadSrc]);

  // Reset zoom when switching slides
  useEffect(() => {
    setZoom(1);
  }, [index]);

  // Keyboard shortcuts: Esc, ArrowLeft, ArrowRight, +, -, 0
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft' && hasMultiple) {
        e.preventDefault();
        setIndex((i) => (i - 1 + items.length) % items.length);
      } else if (e.key === 'ArrowRight' && hasMultiple) {
        e.preventDefault();
        setIndex((i) => (i + 1) % items.length);
      } else if (item?.kind === 'image' && (e.key === '+' || e.key === '=')) {
        e.preventDefault();
        setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))));
      } else if (item?.kind === 'image' && e.key === '-') {
        e.preventDefault();
        setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))));
      } else if (item?.kind === 'image' && e.key === '0') {
        e.preventDefault();
        setZoom(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasMultiple, items.length, item?.kind, onClose]);

  if (!item) return null;

  const handleDownload = () => {
    const href = resolvedSrc ?? item.previewSrc;
    if (!href) return;
    const a = document.createElement('a');
    a.href = href;
    a.download = displayName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleRetry = () => {
    if (!item.loadSrc || item.offline) return;
    setErrorById((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    setLoadingId(item.id);
    void item
      .loadSrc()
      .then((res) => {
        setLoadedSrcById((prev) => ({ ...prev, [item.id]: res.src }));
        if (res.name || res.sizeBytes !== undefined) {
          setLoadedMetaById((prev) => ({
            ...prev,
            [item.id]: { name: res.name, sizeBytes: res.sizeBytes },
          }));
        }
      })
      .catch(() => {
        setErrorById((prev) => ({
          ...prev,
          [item.id]: 'Не удалось загрузить медиафайл. Попробуйте ещё раз.',
        }));
      })
      .finally(() => {
        setLoadingId((prev) => (prev === item.id ? null : prev));
      });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={item.kind === 'video' ? 'Просмотр видео' : 'Просмотр изображения'}
      onClick={onClose}
      className="fixed inset-0 z-50 flex flex-col bg-black/85 backdrop-blur-[3px]"
    >
      {/* Top toolbar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-black/50 px-4 py-2.5 text-[13px] text-white/90"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="truncate font-medium">{displayName}</span>
          {displaySize !== undefined && (
            <span className="shrink-0 text-[12px] tabular text-white/60">
              {formatFileSize(displaySize)}
            </span>
          )}
          {hasMultiple && (
            <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[11.5px] tabular text-white/75">
              {index + 1} / {items.length}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {item.kind === 'image' && displaySrc && (
            <>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                className="rounded-md p-1.5 text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                title="Уменьшить (-)"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                className="min-w-[46px] rounded-md px-1.5 py-1 text-center text-[12px] tabular text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                title="По размеру экрана (0)"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))}
                className="rounded-md p-1.5 text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                title="Увеличить (+)"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => (z === 1 ? 2 : 1))}
                className="rounded-md p-1.5 text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                title={zoom === 1 ? 'Приблизить 200%' : 'По экрану'}
              >
                <Maximize2 className="h-4 w-4" />
              </button>
            </>
          )}

          {item.onOpenLocal && (
            <button
              type="button"
              onClick={() => item.onOpenLocal?.()}
              className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12.5px] text-white/85 transition-colors hover:bg-white/10 hover:text-white"
              title="Открыть файл в системе"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>Открыть</span>
            </button>
          )}

          {(resolvedSrc || item.previewSrc) && (
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12.5px] text-white/85 transition-colors hover:bg-white/10 hover:text-white"
              title="Скачать файл"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Скачать</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть просмотр"
            className="ml-1 rounded-full bg-white/10 p-1.5 text-white transition-colors hover:bg-white/20"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Main viewport */}
      <div
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-6"
        onWheel={(e) => {
          if (item.kind !== 'image' || !displaySrc) return;
          e.preventDefault();
          const delta = e.deltaY < 0 ? 0.15 : -0.15;
          setZoom((z) => Math.min(4, Math.max(0.5, Number((z + delta).toFixed(2)))));
        }}
      >
        {hasMultiple && (
          <>
            <button
              type="button"
              aria-label="Предыдущее медиа"
              onClick={(e) => {
                e.stopPropagation();
                setIndex((i) => (i - 1 + items.length) % items.length);
              }}
              className="fixed top-1/2 left-4 z-10 -translate-y-1/2 rounded-full bg-black/60 p-2.5 text-white/90 transition-colors hover:bg-black/80 hover:text-white"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              aria-label="Следующее медиа"
              onClick={(e) => {
                e.stopPropagation();
                setIndex((i) => (i + 1) % items.length);
              }}
              className="fixed top-1/2 right-4 z-10 -translate-y-1/2 rounded-full bg-black/60 p-2.5 text-white/90 transition-colors hover:bg-black/80 hover:text-white"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </>
        )}

        <div onClick={(e) => e.stopPropagation()} className="flex flex-col items-center justify-center">
          {item.offline && !displaySrc ? (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-white/15 bg-black/60 px-6 py-5 text-center text-white/80">
              <WifiOff className="h-7 w-7 text-white/60" />
              <div className="text-[14px] font-medium">Владелец офлайн</div>
              <div className="text-[12.5px] text-white/60">
                Медиафайл недоступен, пока владелец worktree не в сети.
              </div>
            </div>
          ) : currentError && !displaySrc ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-white/15 bg-black/60 px-6 py-5 text-center text-white/85">
              <div className="text-[13.5px] text-[var(--sem-del)]">{currentError}</div>
              {item.loadSrc && !item.offline && (
                <button
                  type="button"
                  onClick={handleRetry}
                  className="inline-flex items-center gap-1.5 rounded-md bg-white/15 px-3 py-1.5 text-[12.5px] hover:bg-white/25"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Повторить
                </button>
              )}
            </div>
          ) : item.kind === 'video' ? (
            resolvedSrc ? (
              <video
                key={resolvedSrc}
                src={resolvedSrc}
                controls
                autoPlay
                playsInline
                className="max-h-[82vh] max-w-[88vw] rounded-lg border border-white/15 bg-black shadow-2xl"
              />
            ) : (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-white/15 bg-black/60 px-6 py-5 text-white/80">
                <RefreshCw className="h-6 w-6 animate-spin text-[var(--accent)]" />
                <div className="text-[13px]">Загрузка видео…</div>
              </div>
            )
          ) : displaySrc ? (
            <div className="relative flex items-center justify-center">
              <img
                src={displaySrc}
                alt={item.caption || displayName}
                onDoubleClick={() => setZoom((z) => (z === 1 ? 2 : 1))}
                style={{
                  transform: `scale(${zoom})`,
                  transformOrigin: 'center center',
                }}
                className="max-h-[82vh] max-w-[88vw] rounded-lg border border-white/15 object-contain shadow-2xl transition-transform duration-150"
              />
              {isLoading && (
                <div className="absolute right-3 bottom-3 inline-flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-[11.5px] text-white/80">
                  <RefreshCw className="h-3 w-3 animate-spin" />
                  Загрузка оригинала…
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-white/15 bg-black/60 px-6 py-5 text-white/80">
              <RefreshCw className="h-6 w-6 animate-spin text-[var(--accent)]" />
              <div className="text-[13px]">Загрузка изображения…</div>
            </div>
          )}
        </div>
      </div>

      {/* Caption footer */}
      {item.caption && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="shrink-0 border-t border-white/10 bg-black/50 px-4 py-2 text-center text-[13px] text-white/85"
        >
          {item.caption}
        </div>
      )}
    </div>
  );
}
