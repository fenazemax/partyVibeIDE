import { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, Volume2, VolumeX, X } from 'lucide-react';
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
  const [menuPos, setMenuPos] = useState<AudioContextMenuPosition | null>(null);
  const [pos, setPos] = useState({ x: 24, y: 24 }); // offset from bottom-right
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null,
  );

  const closeMenu = useCallback(() => setMenuPos(null), []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    streamManager.applyAudioSettings(video);
    void video.play().catch(() => {});
  }, [stream]);

  useEffect(() => {
    streamManager.applyAudioSettings(videoRef.current);
  }, [streamVolume, streamMuted]);

  const isEffectivelyMuted = streamMuted || streamVolume === 0;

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
