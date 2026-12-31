import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Check, SendHorizontal, X } from 'lucide-react';
import {
  computeQuotePopoverPosition,
  formatSelectionQuoteMessage,
  normalizeSelectedText,
  type QuotePopoverPosition,
} from '../utils/selectionQuote';

const POPOVER_WIDTH = 348;
const POPOVER_ESTIMATED_HEIGHT = 96;
const INTERACTIVE_SELECTOR = 'button, input, textarea, select, [contenteditable="true"]';

export interface SelectionQuotePopoverProps {
  containerRef: RefObject<HTMLElement | null>;
  scrollContainerRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  canSend: boolean;
  sendLabel?: string;
  onInsertToComposer: (formattedMessage: string) => void;
  onSendNow: (formattedMessage: string) => void | Promise<void>;
}

interface ActiveQuoteSelection {
  text: string;
  position: QuotePopoverPosition;
}

function isInsideInteractiveElement(node: Node | null, root: HTMLElement): boolean {
  let current: Node | null = node;
  while (current && current !== root) {
    if (current instanceof HTMLElement && current.matches(INTERACTIVE_SELECTOR)) {
      return true;
    }
    current = current.parentNode;
  }
  return false;
}

export function SelectionQuotePopover({
  containerRef,
  scrollContainerRef,
  enabled,
  canSend,
  sendLabel = 'Отправить',
  onInsertToComposer,
  onSendNow,
}: SelectionQuotePopoverProps) {
  const [selectionState, setSelectionState] = useState<ActiveQuoteSelection | null>(null);
  const [comment, setComment] = useState('');
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const dismiss = useCallback((clearDomSelection = false) => {
    setSelectionState(null);
    setComment('');
    if (clearDomSelection) {
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // ignore selection clearing errors
      }
    }
  }, []);

  const captureCurrentSelection = useCallback(() => {
    if (!enabled) return;
    const root = containerRef.current;
    if (!root) return;

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      if (!popoverRef.current?.contains(document.activeElement)) {
        setSelectionState(null);
        setComment('');
      }
      return;
    }

    if (
      !root.contains(sel.anchorNode) ||
      !root.contains(sel.focusNode) ||
      isInsideInteractiveElement(sel.anchorNode, root) ||
      isInsideInteractiveElement(sel.focusNode, root)
    ) {
      return;
    }

    const normalized = normalizeSelectedText(sel.toString());
    if (!normalized) return;

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    const position = computeQuotePopoverPosition(
      {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      },
      { width: window.innerWidth, height: window.innerHeight },
      { width: POPOVER_WIDTH, height: POPOVER_ESTIMATED_HEIGHT },
    );

    setSelectionState((prev) => {
      if (prev && prev.text === normalized) {
        return { text: normalized, position };
      }
      setComment('');
      return { text: normalized, position };
    });
  }, [enabled, containerRef]);

  useEffect(() => {
    if (!enabled) {
      setSelectionState(null);
      setComment('');
    }
  }, [enabled]);

  // Capture selection after mouseup or keyboard selection (Shift+Arrows)
  useEffect(() => {
    if (!enabled) return;

    let rafId: number | null = null;
    const scheduleCapture = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        captureCurrentSelection();
      });
    };

    const onMouseUp = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && popoverRef.current?.contains(target)) return;
      scheduleCapture();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (!e.shiftKey) return;
      if (popoverRef.current?.contains(document.activeElement)) return;
      scheduleCapture();
    };

    const onSelectionChange = () => {
      const sel = window.getSelection();
      if ((!sel || sel.isCollapsed) && !popoverRef.current?.contains(document.activeElement)) {
        setSelectionState(null);
        setComment('');
      }
    };

    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [enabled, captureCurrentSelection]);

  // Dismiss on outside click, Escape, or scroll of message list
  useEffect(() => {
    if (!selectionState) return;

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && popoverRef.current?.contains(target)) return;
      if (target && containerRef.current?.contains(target)) {
        // Clicking inside messages starts a new selection or clears it; dismiss current popover
        setSelectionState(null);
        setComment('');
        return;
      }
      dismiss(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        dismiss(false);
      }
    };

    const scrollEl = scrollContainerRef.current;
    const onScroll = () => dismiss(false);

    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    scrollEl?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
      scrollEl?.removeEventListener('scroll', onScroll);
    };
  }, [selectionState, containerRef, scrollContainerRef, dismiss]);

  if (!enabled || !selectionState) {
    return null;
  }

  const handleInsert = () => {
    const formatted = formatSelectionQuoteMessage(selectionState.text, comment);
    if (!formatted) return;
    dismiss(true);
    onInsertToComposer(formatted);
  };

  const handleSend = () => {
    if (!canSend) return;
    const formatted = formatSelectionQuoteMessage(selectionState.text, comment);
    if (!formatted) return;
    dismiss(true);
    void onSendNow(formatted);
  };

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Цитировать выделенный текст"
      style={{
        left: selectionState.position.left,
        top: selectionState.position.top,
        width: POPOVER_WIDTH,
      }}
      onMouseDown={(e) => {
        // Keep browser text selection alive when clicking buttons (so Ctrl+C still works until action)
        if ((e.target as HTMLElement | null)?.tagName !== 'INPUT') {
          e.preventDefault();
        }
      }}
      className="fixed z-50 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-2.5 text-[var(--text-primary)] shadow-2xl"
    >
      {/* Selected quote preview */}
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 border-l-2 border-[var(--accent)] pl-2.5 text-[12px] leading-snug text-[var(--text-secondary)] line-clamp-2">
          {selectionState.text}
        </div>
        <button
          type="button"
          onClick={() => dismiss(false)}
          aria-label="Закрыть поповер цитирования"
          title="Закрыть (Esc)"
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="size-3.5" />
        </button>
      </div>

      {/* Comment input & actions */}
      <div className="flex items-center gap-1.5">
        <input
          ref={inputRef}
          type="text"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              dismiss(false);
              return;
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.ctrlKey || e.metaKey) {
                handleSend();
              } else {
                handleInsert();
              }
            }
          }}
          placeholder="Добавьте комментарий (необязательно)..."
          className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
        />
        <button
          type="button"
          onClick={handleInsert}
          aria-label="Вставить цитату в композер"
          title="Вставить в композер (Enter)"
          className="flex size-7 shrink-0 items-center justify-center rounded-md bg-[var(--accent)] text-[var(--accent-fg)] transition-colors duration-150 hover:bg-[var(--accent-hover)]"
        >
          <Check className="size-3.5" />
        </button>
        <button
          type="button"
          disabled={!canSend}
          onClick={handleSend}
          aria-label={`${sendLabel} сейчас`}
          title={`${sendLabel} (Ctrl+Enter)`}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-hover)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:border-[var(--border-strong)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <SendHorizontal className="size-3" />
          <span>{sendLabel}</span>
        </button>
      </div>
    </div>,
    document.body,
  );
}
