import { useEffect, useRef, useState } from 'react';
import { Trash2, X } from 'lucide-react';
import type { CanvasCursor, CanvasPin, CanvasPoint, CanvasStroke } from '@partyvibe/shared';
import { useUpdateDraft } from '../store/updateDrafts';

export type DrawTool = 'off' | 'pen' | 'laser' | 'pin';

interface ChatCanvasOverlayProps {
  globalWorktreeId: string | null;
  tool: DrawTool;
  color: string;
  hidden: boolean;
  strokes: CanvasStroke[];
  cursors: CanvasCursor[];
  pins: CanvasPin[];
  onCommitStroke: (stroke: Omit<CanvasStroke, 'authorId' | 'authorHandle'>) => void;
  onMoveCursor: (x: number, y: number) => void;
  onAddPin: (x: number, y: number, text: string) => void;
  onDeletePin: (pinId: string) => void;
}

function buildSvgPath(points: CanvasPoint[], width: number): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const p = points[0]!;
    const px = p.x * width;
    return `M ${px} ${p.y} L ${px + 0.5} ${p.y + 0.5}`;
  }
  let d = `M ${points[0]!.x * width} ${points[0]!.y}`;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const mx = ((prev.x + curr.x) / 2) * width;
    const my = (prev.y + curr.y) / 2;
    d += ` Q ${prev.x * width} ${prev.y} ${mx} ${my}`;
  }
  const last = points[points.length - 1]!;
  d += ` L ${last.x * width} ${last.y}`;
  return d;
}

export function ChatCanvasOverlay({
  globalWorktreeId,
  tool,
  color,
  hidden,
  strokes,
  cursors,
  pins,
  onCommitStroke,
  onMoveCursor,
  onAddPin,
  onDeletePin,
}: ChatCanvasOverlayProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [boxWidth, setBoxWidth] = useState(800);
  const [draftPoints, setDraftPoints] = useState<CanvasPoint[] | null>(null);
  const [draftPin, setDraftPin] = useState<CanvasPoint | null>(null);
  const [draftPinText, setDraftPinText] = useState('');
  useUpdateDraft('canvas', Boolean(draftPinText || draftPoints?.length));
  const [openPinId, setOpenPinId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const lastCursorSentRef = useRef(0);

  useEffect(() => {
    if (hidden) return;
    const el = containerRef.current;
    if (!el) return;
    const update = () => setBoxWidth(el.clientWidth || 800);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hidden]);

  const hasEphemeral =
    strokes.some((s) => s.mode === 'laser') || cursors.length > 0;
  useEffect(() => {
    if (!hasEphemeral) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [hasEphemeral]);

  const toPoint = (e: React.PointerEvent<HTMLDivElement>): CanvasPoint => {
    const rect = containerRef.current!.getBoundingClientRect();
    const x = Math.max(0.02, Math.min(0.96, (e.clientX - rect.left) / (rect.width || 1)));
    const y = Math.max(8, e.clientY - rect.top);
    return { x, y };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!globalWorktreeId || tool === 'off') return;
    if ((e.target as HTMLElement).closest('[data-pin-ui="true"]')) return;

    const pt = toPoint(e);
    if (tool === 'pin') {
      setOpenPinId(null);
      setDraftPin(pt);
      setDraftPinText('');
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    setDraftPoints([pt]);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (tool === 'off' || tool === 'pin' || !globalWorktreeId) return;
    const pt = toPoint(e);
    const ts = Date.now();
    if (ts - lastCursorSentRef.current > 55) {
      lastCursorSentRef.current = ts;
      onMoveCursor(pt.x, pt.y);
    }
    if (draftPoints) {
      setDraftPoints((prev) => (prev ? [...prev, pt] : [pt]));
    }
  };

  const handlePointerUp = () => {
    if (
      !draftPoints ||
      draftPoints.length === 0 ||
      !globalWorktreeId ||
      (tool !== 'pen' && tool !== 'laser')
    ) {
      setDraftPoints(null);
      return;
    }
    onCommitStroke({
      id: `stk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      worktreeId: globalWorktreeId,
      color,
      width: tool === 'laser' ? 3.5 : 2.5,
      mode: tool,
      points: draftPoints,
      createdAt: Date.now(),
    });
    setDraftPoints(null);
  };

  if (hidden) return null;

  const visibleStrokes = strokes.filter(
    (s) => s.mode === 'pen' || now - s.createdAt < 4500,
  );
  const activeCursors = cursors.filter((c) => now - c.ts < 5000);

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      className={`absolute inset-0 z-20 min-h-full select-none ${
        tool === 'off'
          ? 'pointer-events-none'
          : tool === 'pin'
            ? 'pointer-events-auto cursor-cell'
            : 'pointer-events-auto cursor-crosshair'
      }`}
    >
      <svg className="pointer-events-none h-full w-full overflow-visible">
        {visibleStrokes.map((s) => {
          const isLaser = s.mode === 'laser';
          const age = now - s.createdAt;
          const opacity = isLaser ? Math.max(0, 1 - age / 4500) : 0.92;
          return (
            <path
              key={s.id}
              d={buildSvgPath(s.points, boxWidth)}
              fill="none"
              stroke={s.color}
              strokeWidth={s.width}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={opacity}
            />
          );
        })}

        {draftPoints && draftPoints.length > 0 && (
          <path
            d={buildSvgPath(draftPoints, boxWidth)}
            fill="none"
            stroke={color}
            strokeWidth={tool === 'laser' ? 3.5 : 2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={0.95}
          />
        )}
      </svg>

      {/* Figma-style spatial pin comments (always interactive) */}
      {pins.map((pin) => {
        const isOpen = openPinId === pin.id;
        const leftPx = pin.x * boxWidth;
        const alignRight = pin.x > 0.62;
        return (
          <div
            key={pin.id}
            data-pin-ui="true"
            style={{ left: `${leftPx}px`, top: `${pin.y}px` }}
            className="pointer-events-auto absolute -translate-x-1/2 -translate-y-full"
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setOpenPinId(isOpen ? null : pin.id);
              }}
              style={{ backgroundColor: pin.authorColor }}
              className="flex h-7 w-7 items-center justify-center rounded-full rounded-bl-sm text-[12px] font-bold text-white shadow-lg ring-2 ring-[var(--bg-canvas)] transition-transform duration-150 hover:scale-110"
              title={`${pin.authorHandle}: ${pin.text}`}
            >
              {pin.authorHandle.slice(0, 1).toUpperCase()}
            </button>

            {isOpen && (
              <div
                className={`absolute top-8 z-30 w-64 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3 text-[13px] shadow-2xl ${
                  alignRight ? 'right-0' : 'left-0'
                }`}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span
                    className="truncate font-semibold text-[12px]"
                    style={{ color: pin.authorColor }}
                  >
                    {pin.authorHandle}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeletePin(pin.id);
                        setOpenPinId(null);
                      }}
                      className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--sem-del)]"
                      title="Удалить комментарий"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenPinId(null);
                      }}
                      className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <p className="leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap">
                  {pin.text}
                </p>
              </div>
            )}
          </div>
        );
      })}

      {/* Draft new pin composer */}
      {draftPin && (
        <form
          data-pin-ui="true"
          style={{
            left: `${draftPin.x * boxWidth}px`,
            top: `${draftPin.y}px`,
          }}
          onSubmit={(e) => {
            e.preventDefault();
            if (draftPinText.trim()) {
              onAddPin(draftPin.x, draftPin.y, draftPinText);
            }
            setDraftPin(null);
            setDraftPinText('');
          }}
          className={`pointer-events-auto absolute z-30 flex w-64 flex-col gap-2 rounded-lg border border-[var(--accent)] bg-[var(--bg-elevated)] p-2.5 shadow-2xl ${
            draftPin.x > 0.62 ? '-translate-x-full' : ''
          }`}
        >
          <input
            type="text"
            value={draftPinText}
            onChange={(e) => setDraftPinText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setDraftPin(null);
                setDraftPinText('');
              }
            }}
            placeholder="Комментарий в эту точку..."
            autoFocus
            className="w-full rounded bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => {
                setDraftPin(null);
                setDraftPinText('');
              }}
              className="rounded px-2 py-1 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={!draftPinText.trim()}
              className="rounded bg-[var(--accent)] px-2.5 py-1 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-40"
            >
              Поставить
            </button>
          </div>
        </form>
      )}

      {/* Live friend cursors */}
      {activeCursors.map((c) => (
        <div
          key={c.userId}
          style={{
            transform: `translate(${c.x * boxWidth}px, ${c.y}px)`,
          }}
          className="pointer-events-none absolute top-0 left-0 flex items-center gap-1 transition-transform duration-75 ease-out"
        >
          <span
            className="h-2.5 w-2.5 rounded-full ring-2 ring-[var(--bg-canvas)]"
            style={{ backgroundColor: c.color }}
          />
          <span
            className="rounded px-1.5 py-0.5 text-[11px] font-medium text-white"
            style={{ backgroundColor: c.color }}
          >
            {c.handle.split('#')[0]}
          </span>
        </div>
      ))}
    </div>
  );
}
