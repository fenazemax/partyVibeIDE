import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Eraser,
  Eye,
  EyeOff,
  MessageSquarePlus,
  MousePointer2,
  Pencil,
  Sparkles,
  X,
} from 'lucide-react';
import type { RemoteWorktree } from '@partyvibe/shared';
import type { DrawTool } from './ChatCanvasOverlay';
import { PredictionMiniPill } from './PredictionWidget';
import { UserAvatar } from './UserAvatar';

const CANVAS_COLORS = ['#e85d2a', '#f3f1ea', '#38c172', '#d9a036'];

const ACTIVITY_LABELS: Record<string, string> = {
  chat: 'смотрит чат',
  diff: 'смотрит Diff',
  files: 'смотрит файлы',
  stream: 'смотрит стрим',
  drawing: 'рисует на холсте',
};

interface CanvasToolPopoverProps {
  drawTool: DrawTool;
  drawColor: string;
  hideDrawings: boolean;
  strokesCount: number;
  liveWatchers: RemoteWorktree['watchers'];
  canClear: boolean;
  onSelectTool: (tool: DrawTool) => void;
  onSelectColor: (color: string) => void;
  onToggleHidden: () => void;
  onClear: () => void;
}

export function CanvasToolPopover({
  drawTool,
  drawColor,
  hideDrawings,
  strokesCount,
  liveWatchers,
  canClear,
  onSelectTool,
  onSelectColor,
  onToggleHidden,
  onClear,
}: CanvasToolPopoverProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const updatePos = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos({
      top: rect.bottom + 6,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 232)),
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    updatePos();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !popoverRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener('resize', updatePos);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, updatePos]);

  // Escape while drawing (when popover is closed) returns to Cursor.
  useEffect(() => {
    if (drawTool === 'off' || open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      onSelectTool('off');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawTool, open, onSelectTool]);

  const activeToolIcon =
    drawTool === 'pen' ? (
      <Pencil className="h-4 w-4" style={{ color: drawColor }} />
    ) : drawTool === 'laser' ? (
      <Sparkles className="h-4 w-4" style={{ color: drawColor }} />
    ) : drawTool === 'pin' ? (
      <MessageSquarePlus className="h-4 w-4 text-[var(--accent)]" />
    ) : hideDrawings ? (
      <EyeOff className="h-4 w-4 text-[var(--text-muted)]" />
    ) : (
      <Pencil className="h-4 w-4 text-[var(--accent)]" />
    );

  const activeToolLabel =
    drawTool === 'pen'
      ? 'Кисть'
      : drawTool === 'laser'
        ? 'Лазер'
        : drawTool === 'pin'
          ? 'Коммент'
          : hideDrawings
            ? 'Холст скрыт'
            : 'Холст';

  const handlePickTool = (next: DrawTool) => {
    onSelectTool(next);
    if (next === 'off' || next === 'pin') {
      setOpen(false);
    }
  };

  return (
    <>
      <div className="pointer-events-none absolute top-3 left-4 z-20 flex items-center">
        <div
          className={`pointer-events-auto inline-flex items-center overflow-hidden rounded-lg border-[1.5px] border-[var(--accent)] backdrop-blur-sm transition-colors duration-150 ${
            drawTool !== 'off'
              ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] shadow-md'
              : 'bg-[var(--bg-rail)]/90 text-[var(--text-primary)] shadow-sm hover:bg-[var(--accent-soft)]'
          }`}
        >
          <button
            ref={triggerRef}
            type="button"
            aria-expanded={open}
            aria-haspopup="dialog"
            aria-label="Инструменты холста"
            title={`Инструменты холста (${activeToolLabel})`}
            onClick={() => setOpen((v) => !v)}
            className={`inline-flex h-8 items-center justify-center text-[12px] font-medium ${
              drawTool !== 'off' ? 'gap-1.5 px-2.5' : 'w-8'
            }`}
          >
            {activeToolIcon}
            {drawTool !== 'off' && <span>{activeToolLabel}</span>}
          </button>

          {drawTool !== 'off' && (
            <button
              type="button"
              onClick={() => onSelectTool('off')}
              title="Вернуться к курсору (Esc)"
              aria-label="Вернуться к курсору"
              className="inline-flex h-8 items-center justify-center border-l border-[var(--accent)]/40 px-2 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="pointer-events-none absolute top-3 right-4 z-20 flex items-center gap-2">
        <div className="pointer-events-auto flex items-center gap-2">
          <PredictionMiniPill />

          {liveWatchers.length > 0 && (
            <div className="flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-rail)]/90 px-2 py-1 shadow-sm backdrop-blur-sm">
              <div className="flex -space-x-1.5">
                {liveWatchers.slice(0, 5).map((w) => (
                  <UserAvatar
                    key={w.id}
                    username={w.username}
                    avatarColor={w.avatarColor}
                    avatarUrl={w.avatarUrl}
                    size="xs"
                    ring
                    title={`${w.handle} · ${ACTIVITY_LABELS[w.activity] ?? 'смотрит'}`}
                  />
                ))}
              </div>
              {liveWatchers.length > 5 && (
                <span className="tabular text-[11px] text-[var(--text-muted)]">
                  +{liveWatchers.length - 5}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {open &&
        pos &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="Инструменты холста"
            style={{ top: pos.top, left: pos.left, width: 224 }}
            className="fixed z-50 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-rail)] p-2.5 text-[12.5px] text-[var(--text-primary)] shadow-2xl"
          >
            <div className="mb-2 grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => handlePickTool('off')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-left transition-colors ${
                  drawTool === 'off'
                    ? 'bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)] ring-1 ring-[var(--accent)]/50'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <MousePointer2 className="h-3.5 w-3.5 shrink-0" />
                <span>Курсор</span>
              </button>
              <button
                type="button"
                onClick={() => handlePickTool('pen')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-left transition-colors ${
                  drawTool === 'pen'
                    ? 'bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)] ring-1 ring-[var(--accent)]/50'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Pencil className="h-3.5 w-3.5 shrink-0" />
                <span>Кисть</span>
              </button>
              <button
                type="button"
                onClick={() => handlePickTool('laser')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-left transition-colors ${
                  drawTool === 'laser'
                    ? 'bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)] ring-1 ring-[var(--accent)]/50'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                <span>Лазер</span>
              </button>
              <button
                type="button"
                onClick={() => handlePickTool('pin')}
                title="Тыкни в любое место чата, чтобы оставить пин-комментарий (как в Figma)"
                className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-left transition-colors ${
                  drawTool === 'pin'
                    ? 'bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)] ring-1 ring-[var(--accent)]/50'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <MessageSquarePlus className="h-3.5 w-3.5 shrink-0" />
                <span>Коммент</span>
              </button>
            </div>

            <div className="mb-2 flex items-center justify-between border-y border-[var(--border-hairline)] py-2">
              <span className="text-[11.5px] text-[var(--text-muted)]">Цвет</span>
              <div className="flex items-center gap-2">
                {CANVAS_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => onSelectColor(c)}
                    aria-label={`Цвет ${c}`}
                    style={{ backgroundColor: c }}
                    className={`h-4 w-4 rounded-full transition-transform duration-150 ${
                      drawColor === c
                        ? 'scale-125 ring-2 ring-white/85'
                        : 'opacity-70 hover:opacity-100'
                    }`}
                  />
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-1">
              <button
                type="button"
                onClick={onToggleHidden}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[12px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title={hideDrawings ? 'Показать рисунки' : 'Скрыть рисунки'}
              >
                {hideDrawings ? (
                  <EyeOff className="h-3.5 w-3.5" />
                ) : (
                  <Eye className="h-3.5 w-3.5" />
                )}
                <span>{hideDrawings ? 'Скрыто' : 'Холст'}</span>
              </button>

              {strokesCount > 0 && canClear && (
                <button
                  type="button"
                  onClick={() => {
                    onClear();
                    setOpen(false);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[12px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
                  title="Очистить все рисунки"
                >
                  <Eraser className="h-3.5 w-3.5" />
                  <span>Очистить</span>
                </button>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
