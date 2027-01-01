import { Check, Loader2, Send, X } from 'lucide-react';

interface VoiceRecordingBarProps {
  mode: 'recording' | 'processing';
  elapsedMs: number;
  maxDurationMs?: number;
  bars: number[];
  statusText?: string;
  confirmLabel?: string;
  confirmVariant?: 'check' | 'send';
  compact?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function formatVoiceDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function VoiceRecordingBar({
  mode,
  elapsedMs,
  maxDurationMs,
  bars,
  statusText,
  confirmLabel = 'Готово',
  confirmVariant = 'check',
  compact = false,
  onCancel,
  onConfirm,
}: VoiceRecordingBarProps) {
  if (mode === 'processing') {
    return (
      <div
        className={`flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] ${
          compact ? 'px-2.5 py-1.5' : 'px-3 py-2'
        }`}
        role="status"
        aria-live="polite"
      >
        <div className="flex min-w-0 items-center gap-2 text-[13px] text-[var(--text-secondary)]">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
          <span className="truncate">{statusText || 'Расшифровка…'}</span>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md px-2 py-1 text-[12px] text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          Скрыть
        </button>
      </div>
    );
  }

  return (
    <div
      className={`flex items-center gap-2.5 rounded-lg border border-[var(--sem-del)]/40 bg-[var(--bg-canvas)] ${
        compact ? 'px-2.5 py-1.5' : 'px-3 py-2'
      }`}
      role="region"
      aria-label="Запись голоса"
    >
      <div className="flex shrink-0 items-center gap-2">
        <span
          className="h-2 w-2 rounded-full bg-[var(--sem-del)] motion-safe:animate-pulse"
          aria-hidden="true"
        />
        <span className="text-[12px] font-medium text-[var(--text-primary)] tabular-nums">
          {formatVoiceDuration(elapsedMs)}
          {maxDurationMs ? (
            <span className="text-[var(--text-muted)]">
              {' / '}
              {formatVoiceDuration(maxDurationMs)}
            </span>
          ) : null}
        </span>
      </div>

      <div
        className="flex h-6 min-w-0 flex-1 items-center gap-[2px] overflow-hidden"
        aria-hidden="true"
      >
        {bars.map((val, idx) => {
          const pct = Math.max(14, Math.min(100, Math.round(val * 100)));
          return (
            <span
              key={idx}
              style={{ height: `${pct}%` }}
              className="flex-1 rounded-full bg-[var(--accent)]/80 transition-[height] duration-75 motion-reduce:transition-none"
            />
          );
        })}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          title="Отменить запись (Esc)"
          aria-label="Отменить запись"
        >
          <X className="h-3.5 w-3.5" />
          {!compact && <span>Отмена</span>}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-[12px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)]"
          title={`${confirmLabel} (Enter)`}
          aria-label={confirmLabel}
        >
          {confirmVariant === 'send' ? (
            <Send className="h-3 w-3" />
          ) : (
            <Check className="h-3.5 w-3.5" />
          )}
          <span>{confirmLabel}</span>
        </button>
      </div>
    </div>
  );
}
