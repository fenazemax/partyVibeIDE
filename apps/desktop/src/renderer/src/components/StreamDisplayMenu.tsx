import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Maximize, Monitor } from 'lucide-react';
import type { StreamDisplayInfo } from '../../../preload/stream-window';

interface StreamDisplayMenuProps {
  onSelectDisplay: (displayId: number, fullscreen: boolean) => void;
  onOpenWindowed: () => void;
  buttonClassName?: string;
}

export function StreamDisplayMenu({
  onSelectDisplay,
  onOpenWindowed,
  buttonClassName,
}: StreamDisplayMenuProps) {
  const [displays, setDisplays] = useState<StreamDisplayInfo[]>([]);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const loadDisplays = () => {
    void window.partyvibe
      ?.listStreamDisplays?.()
      .then((list) => setDisplays(list))
      .catch(() => {});
  };

  useEffect(() => {
    loadDisplays();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (displays.length <= 1) return null;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          if (!open) loadDisplays();
          setOpen((v) => !v);
        }}
        className={
          buttonClassName ??
          'rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
        }
        title="Открыть стрим на другом мониторе"
      >
        <Monitor className="h-3.5 w-3.5" />
      </button>

      {open && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-full right-0 z-50 mt-1 w-60 overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--bg-rail)] p-1 shadow-2xl"
        >
          <div className="px-2 py-1 text-[11px] font-medium text-[var(--text-muted)]">
            Фуллскрин на мониторе
          </div>
          {displays.map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => {
                setOpen(false);
                onSelectDisplay(d.id, true);
              }}
              className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <Monitor className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                <div className="min-w-0">
                  <div className="truncate font-medium">
                    {d.label}
                    {d.isPrimary ? ' · основной' : ''}
                  </div>
                  <div className="text-[11px] tabular text-[var(--text-muted)]">
                    {d.bounds.width}×{d.bounds.height}
                  </div>
                </div>
              </div>
              <Maximize className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            </button>
          ))}
          <div className="my-1 h-px bg-[var(--border-hairline)]" />
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onOpenWindowed();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
            <span>Вынести отдельным окном</span>
          </button>
        </div>
      )}
    </div>
  );
}
