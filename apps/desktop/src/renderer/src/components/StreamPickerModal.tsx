import { useEffect, useState } from 'react';
import { Monitor, Radio, RefreshCw, Volume2, X } from 'lucide-react';
import type { DesktopCaptureSource, StreamQuality } from '@partyvibe/shared';

interface StreamPickerModalProps {
  onSelect: (opts: {
    sourceId: string;
    title: string;
    quality: StreamQuality;
    hasAudio: boolean;
  }) => void;
  onClose: () => void;
}

export function StreamPickerModal({ onSelect, onClose }: StreamPickerModalProps) {
  const [sources, setSources] = useState<DesktopCaptureSource[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [quality, setQuality] = useState<StreamQuality>('720p30');
  const [hasAudio, setHasAudio] = useState(true);
  const [loading, setLoading] = useState(true);

  const loadSources = async () => {
    setLoading(true);
    try {
      const list = await window.partyvibe.desktopListSources();
      setSources(list);
      if (list[0]) setSelectedId(list[0].id);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSources();
  }, []);

  const selected = sources.find((s) => s.id === selectedId);

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[82vh] w-full max-w-2xl flex-col rounded-xl border border-[var(--border-strong)] bg-[var(--bg-rail)] p-5 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
              Стрим окна или экрана
            </h2>
            <p className="text-[13px] text-[var(--text-secondary)]">
              Выбери окно (Godot, игру, браузер или экран) для прямой P2P-трансляции друзьям
            </p>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void loadSources()}
              className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              title="Обновить список окон"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-3 gap-3 overflow-y-auto pr-1">
          {sources.map((src) => {
            const active = src.id === selectedId;
            return (
              <button
                key={src.id}
                type="button"
                onClick={() => setSelectedId(src.id)}
                className={`flex flex-col overflow-hidden rounded-lg border text-left transition-colors duration-150 ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--bg-elevated)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="aspect-video w-full overflow-hidden bg-black">
                  <img
                    src={src.thumbnailDataUrl}
                    alt={src.name}
                    className="h-full w-full object-contain"
                  />
                </div>
                <div className="flex items-center gap-1.5 px-2.5 py-2 text-[12px] text-[var(--text-primary)]">
                  {src.isScreen && <Monitor className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                  <span className="truncate">{src.name}</span>
                </div>
              </button>
            );
          })}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-4">
          <div className="flex items-center gap-4">
            <div
              role="tablist"
              className="inline-flex rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5 text-[12px]"
            >
              <button
                type="button"
                onClick={() => setQuality('720p30')}
                className={`rounded px-2.5 py-1 font-medium ${
                  quality === '720p30'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                720p · 30fps
              </button>
              <button
                type="button"
                onClick={() => setQuality('1080p60')}
                className={`rounded px-2.5 py-1 font-medium ${
                  quality === '1080p60'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                1080p · 60fps
              </button>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={hasAudio}
                onChange={(e) => setHasAudio(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <Volume2 className="h-3.5 w-3.5" />
              <span>Со звуком</span>
            </label>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-3.5 py-1.5 text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              Отмена
            </button>
            <button
              type="button"
              disabled={!selected}
              onClick={() => {
                if (!selected) return;
                onSelect({
                  sourceId: selected.id,
                  title: selected.name,
                  quality,
                  hasAudio,
                });
              }}
              className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-4 py-1.5 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-40"
            >
              <Radio className="h-3.5 w-3.5" />
              Начать стрим
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
