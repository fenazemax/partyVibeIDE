import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, Maximize, Maximize2, Volume2, VolumeX, X } from 'lucide-react';
import { streamManager } from '../services/streamManager';
import { useAdeStore } from '../store/adeStore';
import { AudioContextMenu, type AudioContextMenuPosition } from './AudioContextMenu';

interface FloatingStreamPiPProps {
  stream: MediaStream;
  title: string;
  onExpandToTab: () => void;
  onClose: () => void;
}

export function FloatingStreamPiP({
  stream,
  title,
  onExpandToTab,
  onClose,
}: FloatingStreamPiPProps) {
  const { streamVolume, streamMuted, setStreamVolume, toggleStreamMute } = useAdeStore();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const popoutWinRef = useRef<Window | null>(null);
  const popoutVideoRef = useRef<HTMLVideoElement | null>(null);
  const [poppedOut, setPoppedOut] = useState(false);
  const [menuPos, setMenuPos] = useState<AudioContextMenuPosition | null>(null);
  const [pos, setPos] = useState({ x: 24, y: 24 }); // offset from bottom-right
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null,
  );

  const closeMenu = useCallback(() => setMenuPos(null), []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || poppedOut) return;
    video.srcObject = stream;
    streamManager.applyAudioSettings(video);
    void video.play().catch(() => {});
  }, [stream, poppedOut]);

  useEffect(() => {
    if (popoutVideoRef.current) {
      popoutVideoRef.current.srcObject = stream;
      streamManager.applyAudioSettings(popoutVideoRef.current);
      void popoutVideoRef.current.play().catch(() => {});
    }
  }, [stream]);

  useEffect(() => {
    streamManager.applyAudioSettings(videoRef.current);
    streamManager.applyAudioSettings(popoutVideoRef.current);
  }, [streamVolume, streamMuted]);

  useEffect(() => {
    return () => {
      if (popoutWinRef.current && !popoutWinRef.current.closed) {
        popoutWinRef.current.close();
      }
      popoutWinRef.current = null;
      popoutVideoRef.current = null;
    };
  }, []);

  const handleFullscreen = () => {
    const target = poppedOut ? popoutVideoRef.current : videoRef.current;
    if (!target) return;
    void target.requestFullscreen?.().catch(() => {});
  };

  const handlePopout = () => {
    if (popoutWinRef.current && !popoutWinRef.current.closed) {
      popoutWinRef.current.focus();
      return;
    }
    const win = window.open(
      'about:blank',
      'partyvibe-stream-popout',
      'width=960,height=540,resizable=yes',
    );
    if (!win) {
      // Fallback to native browser Picture-in-Picture if popup blocked
      void videoRef.current?.requestPictureInPicture?.().catch(() => {});
      return;
    }
    popoutWinRef.current = win;
    const doc = win.document;
    doc.title = `${title} · PartyVibe Stream`;
    doc.body.style.cssText =
      'margin:0;background:#000;overflow:hidden;display:flex;flex-direction:column;height:100vh;width:100vw;font-family:system-ui,sans-serif;color:#f3f1ea;';

    const bar = doc.createElement('div');
    bar.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 12px;background:#141513;border-bottom:1px solid rgba(255,255,255,0.1);font-size:13px;flex-shrink:0;';

    const label = doc.createElement('span');
    label.textContent = title;
    label.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500;';

    const actions = doc.createElement('div');
    actions.style.cssText = 'display:flex;align-items:center;gap:6px;flex-shrink:0;';

    const fsBtn = doc.createElement('button');
    fsBtn.type = 'button';
    fsBtn.textContent = 'На весь экран';
    fsBtn.style.cssText =
      'background:#262824;color:#f3f1ea;border:1px solid rgba(255,255,255,0.16);border-radius:6px;padding:4px 10px;font-size:12px;cursor:pointer;';

    const backBtn = doc.createElement('button');
    backBtn.type = 'button';
    backBtn.textContent = 'Вернуть в PiP';
    backBtn.style.cssText =
      'background:transparent;color:#b8b4aa;border:1px solid rgba(255,255,255,0.14);border-radius:6px;padding:4px 10px;font-size:12px;cursor:pointer;';

    actions.appendChild(fsBtn);
    actions.appendChild(backBtn);
    bar.appendChild(label);
    bar.appendChild(actions);

    const video = doc.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.controls = false;
    video.style.cssText = 'flex:1;width:100%;height:100%;object-fit:contain;background:#000;min-height:0;';
    video.srcObject = stream;
    streamManager.applyAudioSettings(video);

    const toggleFs = () => {
      if (doc.fullscreenElement) {
        void doc.exitFullscreen?.().catch(() => {});
      } else {
        void video.requestFullscreen?.().catch(() => {});
      }
    };
    fsBtn.addEventListener('click', toggleFs);
    video.addEventListener('dblclick', toggleFs);
    backBtn.addEventListener('click', () => win.close());

    doc.body.appendChild(bar);
    doc.body.appendChild(video);
    void video.play().catch(() => {});

    popoutVideoRef.current = video;
    setPoppedOut(true);

    win.addEventListener('beforeunload', () => {
      popoutWinRef.current = null;
      popoutVideoRef.current = null;
      setPoppedOut(false);
    });
  };

  const isEffectivelyMuted = streamMuted || streamVolume === 0;

  if (poppedOut) {
    return (
      <div
        style={{ right: `${pos.x}px`, bottom: `${pos.y}px` }}
        className="fixed z-40 flex items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-rail)] px-3 py-2 text-[12.5px] shadow-xl"
      >
        <span className="max-w-[180px] truncate text-[var(--text-primary)]">{title}</span>
        <button
          type="button"
          onClick={() => popoutWinRef.current?.focus()}
          className="rounded border border-[var(--border-strong)] px-2 py-0.5 text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          Показать окно
        </button>
        <button
          type="button"
          onClick={() => popoutWinRef.current?.close()}
          className="rounded px-2 py-0.5 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
        >
          В PiP
        </button>
        <button
          type="button"
          onClick={() => {
            popoutWinRef.current?.close();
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
        style={{ right: `${pos.x}px`, bottom: `${pos.y}px` }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenuPos({ x: e.clientX, y: e.clientY });
        }}
        className="fixed z-40 w-[380px] overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[#0b0c0a] shadow-2xl"
      >
        <div
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            dragRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              origX: pos.x,
              origY: pos.y,
            };
          }}
          onPointerMove={(e) => {
            if (!dragRef.current) return;
            const dx = dragRef.current.startX - e.clientX;
            const dy = dragRef.current.startY - e.clientY;
            setPos({
              x: Math.max(12, dragRef.current.origX + dx),
              y: Math.max(12, dragRef.current.origY + dy),
            });
          }}
          onPointerUp={() => {
            dragRef.current = null;
          }}
          className="flex cursor-move items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] px-3 py-2 text-[13px]"
        >
          <span className="truncate font-medium text-[var(--text-primary)]">{title}</span>
          <div className="flex items-center gap-1">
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
            <button
              type="button"
              onClick={handlePopout}
              className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="Вынести в отдельное окно (можно перенести на другой монитор)"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleFullscreen}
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

        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={streamMuted}
          onDoubleClick={handleFullscreen}
          onLoadedMetadata={(e) => {
            streamManager.applyAudioSettings(e.currentTarget);
            void e.currentTarget.play().catch(() => {});
          }}
          className="aspect-video w-full bg-black object-contain"
        />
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
