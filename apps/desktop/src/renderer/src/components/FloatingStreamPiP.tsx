import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, Maximize, Maximize2, Volume2, VolumeX, X } from 'lucide-react';
import { streamManager } from '../services/streamManager';
import { streamPopout } from '../services/streamPopout';
import { useAdeStore } from '../store/adeStore';
import {
  clampPipRect,
  defaultPipRect,
  normalizeAspectRatio,
  PIP_DEFAULT_ASPECT,
  resizePipRect,
  type PipRect,
  type PipResizeHandle,
} from '../utils/streamPipGeometry';
import { AudioContextMenu, type AudioContextMenuPosition } from './AudioContextMenu';
import { StreamDisplayMenu } from './StreamDisplayMenu';

const PIP_STORAGE_KEY = 'partyvibe:streamPipRect:v1';

interface FloatingStreamPiPProps {
  stream: MediaStream;
  title: string;
  onExpandToTab: () => void;
  onClose: () => void;
}

function getViewport() {
  return {
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 720,
  };
}

function loadInitialPipRect(): PipRect {
  const viewport = getViewport();
  try {
    const raw = window.localStorage.getItem(PIP_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PipRect>;
      if (
        typeof parsed.left === 'number' &&
        typeof parsed.top === 'number' &&
        typeof parsed.width === 'number' &&
        typeof parsed.height === 'number'
      ) {
        return clampPipRect(parsed as PipRect, viewport, PIP_DEFAULT_ASPECT);
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return defaultPipRect(viewport, PIP_DEFAULT_ASPECT);
}

const RESIZE_HANDLES: Array<{ handle: PipResizeHandle; className: string }> = [
  { handle: 'n', className: 'top-0 left-2 right-2 h-1.5 cursor-ns-resize' },
  { handle: 's', className: 'bottom-0 left-2 right-2 h-1.5 cursor-ns-resize' },
  { handle: 'w', className: 'top-2 bottom-2 left-0 w-1.5 cursor-ew-resize' },
  { handle: 'e', className: 'top-2 bottom-2 right-0 w-1.5 cursor-ew-resize' },
  { handle: 'nw', className: 'top-0 left-0 h-3 w-3 cursor-nwse-resize' },
  { handle: 'ne', className: 'top-0 right-0 h-3 w-3 cursor-nesw-resize' },
  { handle: 'sw', className: 'bottom-0 left-0 h-3 w-3 cursor-nesw-resize' },
  { handle: 'se', className: 'bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize' },
];

export function FloatingStreamPiP({
  stream,
  title,
  onExpandToTab,
  onClose,
}: FloatingStreamPiPProps) {
  const { streamVolume, streamMuted, setStreamVolume, toggleStreamMute } = useAdeStore();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [poppedOut, setPoppedOut] = useState(() => streamPopout.isOpen());
  const [menuPos, setMenuPos] = useState<AudioContextMenuPosition | null>(null);
  const [aspectRatio, setAspectRatio] = useState<number>(PIP_DEFAULT_ASPECT);
  const [rect, setRect] = useState<PipRect>(() => loadInitialPipRect());

  const dragRef = useRef<{
    startX: number;
    startY: number;
    origin: PipRect;
  } | null>(null);

  const resizeRef = useRef<{
    handle: PipResizeHandle;
    startX: number;
    startY: number;
    origin: PipRect;
  } | null>(null);

  const closeMenu = useCallback(() => setMenuPos(null), []);

  useEffect(() => {
    return streamPopout.subscribe((open) => setPoppedOut(open));
  }, []);

  useEffect(() => {
    if (poppedOut) {
      streamPopout.updateStream(stream, title);
    }
  }, [stream, title, poppedOut]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || poppedOut) return;
    video.srcObject = stream;
    streamManager.applyAudioSettings(video);
    void video.play().catch(() => {});
  }, [stream, poppedOut]);

  useEffect(() => {
    streamManager.applyAudioSettings(videoRef.current);
  }, [streamVolume, streamMuted]);

  // Persist PiP rect and keep it clamped when IDE window resizes
  useEffect(() => {
    try {
      window.localStorage.setItem(PIP_STORAGE_KEY, JSON.stringify(rect));
    } catch {
      // Ignore storage quota errors
    }
  }, [rect]);

  useEffect(() => {
    const onResize = () => {
      setRect((prev) => clampPipRect(prev, getViewport(), aspectRatio));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [aspectRatio]);

  useEffect(() => {
    return () => {
      streamPopout.close();
    };
  }, []);

  const handleOpenFullscreen = (displayId?: number) => {
    streamPopout.open({ stream, title, displayId, fullscreen: true });
  };

  const handlePopoutWindowed = () => {
    streamPopout.open({ stream, title, fullscreen: false });
  };

  const isEffectivelyMuted = streamMuted || streamVolume === 0;

  if (poppedOut) {
    return (
      <div className="fixed right-6 bottom-6 z-40 flex items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-rail)] px-3 py-2 text-[12.5px] shadow-xl">
        <span className="max-w-[180px] truncate text-[var(--text-primary)]">{title}</span>
        <button
          type="button"
          onClick={() => streamPopout.focus()}
          className="rounded border border-[var(--border-strong)] px-2 py-0.5 text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          Показать окно
        </button>
        <button
          type="button"
          onClick={() => streamPopout.close()}
          className="rounded px-2 py-0.5 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
        >
          В PiP
        </button>
        <button
          type="button"
          onClick={() => {
            streamPopout.close();
            onClose();
          }}
          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
          title="Закрыть стрим"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  return (
    <>
      <div
        style={{
          left: `${rect.left}px`,
          top: `${rect.top}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`,
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenuPos({ x: e.clientX, y: e.clientY });
        }}
        className="fixed z-40 flex flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] shadow-2xl select-none"
      >
        {/* 8-way resize hit zones preserving video aspect ratio */}
        {RESIZE_HANDLES.map(({ handle, className }) => (
          <div
            key={handle}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              resizeRef.current = {
                handle,
                startX: e.clientX,
                startY: e.clientY,
                origin: rect,
              };
            }}
            onPointerMove={(e) => {
              if (!resizeRef.current || resizeRef.current.handle !== handle) return;
              const dx = e.clientX - resizeRef.current.startX;
              const dy = e.clientY - resizeRef.current.startY;
              setRect(
                resizePipRect(
                  resizeRef.current.origin,
                  handle,
                  dx,
                  dy,
                  getViewport(),
                  aspectRatio,
                ),
              );
            }}
            onPointerUp={() => {
              resizeRef.current = null;
            }}
            onPointerCancel={() => {
              resizeRef.current = null;
            }}
            className={`absolute z-20 ${className}`}
          />
        ))}

        <div
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            if ((e.target as HTMLElement).closest('button')) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            dragRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              origin: rect,
            };
          }}
          onPointerMove={(e) => {
            if (!dragRef.current) return;
            const dx = e.clientX - dragRef.current.startX;
            const dy = e.clientY - dragRef.current.startY;
            setRect(
              clampPipRect(
                {
                  ...dragRef.current.origin,
                  left: dragRef.current.origin.left + dx,
                  top: dragRef.current.origin.top + dy,
                },
                getViewport(),
                aspectRatio,
              ),
            );
          }}
          onPointerUp={() => {
            dragRef.current = null;
          }}
          onPointerCancel={() => {
            dragRef.current = null;
          }}
          className="flex h-9 shrink-0 cursor-move items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] px-3 text-[13px]"
        >
          <span className="min-w-0 truncate font-medium text-[var(--text-primary)]">{title}</span>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={toggleStreamMute}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setMenuPos({ x: e.clientX, y: e.clientY });
              }}
              className={`inline-flex items-center gap-1 rounded px-1.5 py-1 transition-colors duration-150 hover:bg-[var(--bg-hover)] ${
                isEffectivelyMuted ? 'text-[var(--sem-del)]' : 'text-[var(--text-secondary)]'
              }`}
              title={
                isEffectivelyMuted
                  ? 'Включить звук (ПКМ для громкости)'
                  : `Выключить звук · ${streamVolume}% (ПКМ для громкости)`
              }
            >
              {isEffectivelyMuted ? (
                <VolumeX className="h-3.5 w-3.5" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
              {!isEffectivelyMuted && streamVolume !== 100 && (
                <span className="tabular font-mono-code text-[11px] text-[var(--text-muted)]">
                  {streamVolume}%
                </span>
              )}
            </button>
            <StreamDisplayMenu
              onSelectDisplay={(displayId, fs) => handleOpenFullscreen(fs ? displayId : undefined)}
              onOpenWindowed={handlePopoutWindowed}
            />
            <button
              type="button"
              onClick={handlePopoutWindowed}
              className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="Вынести в отдельное окно"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => handleOpenFullscreen()}
              className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="На весь экран (или двойной клик по видео)"
            >
              <Maximize className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onExpandToTab}
              className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              title="Открыть во вкладке Стрим"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
              title="Закрыть стрим"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="relative min-h-0 flex-1 bg-black">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            controls={false}
            disablePictureInPicture
            muted={streamMuted}
            onDoubleClick={() => handleOpenFullscreen()}
            onPause={(e) => {
              if (stream.active && !poppedOut) {
                void e.currentTarget.play().catch(() => {});
              }
            }}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              if (v.videoWidth > 0 && v.videoHeight > 0) {
                const nextAspect = normalizeAspectRatio(v.videoWidth / v.videoHeight);
                setAspectRatio(nextAspect);
                setRect((prev) => clampPipRect(prev, getViewport(), nextAspect));
              }
              streamManager.applyAudioSettings(v);
              void v.play().catch(() => {});
            }}
            className="h-full w-full bg-black object-contain"
          />
          {/* Subtle bottom-right resize grip indicator */}
          <svg
            aria-hidden="true"
            viewBox="0 0 12 12"
            className="pointer-events-none absolute right-1 bottom-1 h-2.5 w-2.5 text-white/35"
          >
            <path d="M11 3L3 11M11 7L7 11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </div>
      </div>

      <AudioContextMenu
        open={menuPos !== null}
        position={menuPos}
        title={title}
        volume={streamVolume}
        muted={streamMuted}
        onVolumeChange={setStreamVolume}
        onToggleMute={toggleStreamMute}
        onClose={closeMenu}
      />
    </>
  );
}
