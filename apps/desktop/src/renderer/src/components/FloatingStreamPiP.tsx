import { useEffect, useRef, useState } from 'react';
import { Maximize2, Volume2, VolumeX, X } from 'lucide-react';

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
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [muted, setMuted] = useState(false);
  const [pos, setPos] = useState({ x: 24, y: 24 }); // offset from bottom-right
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null,
  );

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.srcObject = stream;
      void videoRef.current.play().catch(() => {});
    }
  }, [stream]);

  return (
    <div
      style={{ right: `${pos.x}px`, bottom: `${pos.y}px` }}
      className="fixed z-40 w-[380px] overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[#0b0c0a] shadow-2xl"
    >
      <div
        onPointerDown={(e) => {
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
        className="flex cursor-move items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] px-3 py-1.5 text-[12px]"
      >
        <span className="truncate font-medium text-[var(--text-primary)]">{title}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            title={muted ? 'Включить звук' : 'Выключить звук'}
          >
            {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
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
        muted={muted}
        className="aspect-video w-full bg-black object-contain"
      />
    </div>
  );
}
