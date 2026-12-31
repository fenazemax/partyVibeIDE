import { useEffect, useId, useRef } from 'react';
import { AlertTriangle, HelpCircle, X } from 'lucide-react';
import { useAdeStore } from '../store/adeStore';

export function ConfirmDialog() {
  const confirmDialog = useAdeStore((s) => s.confirmDialog);
  const resolveConfirmDialog = useAdeStore((s) => s.resolveConfirmDialog);

  const titleId = useId();
  const descId = useId();
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!confirmDialog) return;
    // Default focus on the safe Cancel button for destructive/confirm dialogs.
    const raf = requestAnimationFrame(() => {
      cancelBtnRef.current?.focus();
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        resolveConfirmDialog(false);
        return;
      }
      if (e.key === 'Tab') {
        const focusables = [cancelBtnRef.current, confirmBtnRef.current].filter(
          (el): el is HTMLButtonElement => Boolean(el),
        );
        if (focusables.length === 2) {
          const active = document.activeElement;
          if (e.shiftKey && active === focusables[0]) {
            e.preventDefault();
            focusables[1]!.focus();
          } else if (!e.shiftKey && active === focusables[1]) {
            e.preventDefault();
            focusables[0]!.focus();
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [confirmDialog, resolveConfirmDialog]);

  if (!confirmDialog) return null;

  const isDanger = confirmDialog.variant === 'danger';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          resolveConfirmDialog(false);
        }
      }}
    >
      <div
        role={isDanger ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="w-full max-w-[440px] overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl"
      >
        <div className="flex items-start gap-3 px-5 pt-5 pb-4">
          <div
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
              isDanger
                ? 'border-[var(--sem-del)]/35 bg-[var(--sem-del)]/12 text-[var(--sem-del)]'
                : 'border-[var(--accent)]/35 bg-[var(--accent)]/12 text-[var(--accent)]'
            }`}
          >
            {isDanger ? (
              <AlertTriangle className="h-4.5 w-4.5" />
            ) : (
              <HelpCircle className="h-4.5 w-4.5" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <h2
                id={titleId}
                className="text-[15px] font-semibold leading-snug text-[var(--text-primary)]"
              >
                {confirmDialog.title}
              </h2>
              <button
                type="button"
                onClick={() => resolveConfirmDialog(false)}
                className="-mt-1 -mr-1 rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                aria-label="Закрыть"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div id={descId} className="mt-2 space-y-2.5 text-[13px] leading-relaxed text-[var(--text-secondary)]">
              {confirmDialog.path && (
                <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono-code text-[11.5px] break-all text-[var(--text-primary)]">
                  {confirmDialog.path}
                </div>
              )}
              {confirmDialog.description && (
                <p className="whitespace-pre-line">{confirmDialog.description}</p>
              )}
              {confirmDialog.warning && (
                <div className="rounded-md border border-[var(--sem-warn)]/35 bg-[var(--sem-warn)]/10 px-2.5 py-2 text-[12px] text-[var(--sem-warn)]">
                  {confirmDialog.warning}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-hairline)] bg-[var(--bg-rail)]/60 px-5 py-3">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={() => resolveConfirmDialog(false)}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/60"
          >
            {confirmDialog.cancelLabel ?? 'Отмена'}
          </button>
          <button
            ref={confirmBtnRef}
            type="button"
            onClick={() => resolveConfirmDialog(true)}
            className={`rounded-lg px-3.5 py-1.5 text-[13px] font-medium text-white transition-colors focus:outline-none focus:ring-2 ${
              isDanger
                ? 'bg-[var(--sem-del)] hover:brightness-110 focus:ring-[var(--sem-del)]/60'
                : 'bg-[var(--accent)] hover:bg-[var(--accent-hover)] focus:ring-[var(--accent)]/60'
            }`}
          >
            {confirmDialog.confirmLabel ?? 'Подтвердить'}
          </button>
        </div>
      </div>
    </div>
  );
}
