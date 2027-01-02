/**
 * Shared flat control styles for PartyVibeIDE product UI (see DESIGN.md).
 *
 * Resting: transparent background, no border, text-secondary.
 * Hover: bg-hover, text-primary (no border).
 * Selected/Active: theme accent text/icon, no card background or border.
 * Keyboard focus: visible accent ring.
 */

export const FLAT_FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/70';

export const FLAT_BUTTON_BASE =
  `inline-flex items-center justify-center rounded-md bg-transparent transition-colors duration-150 ${FLAT_FOCUS_RING}`;

export function flatControlState(active = false): string {
  return active
    ? 'bg-transparent text-[var(--accent)] hover:bg-[var(--bg-hover)]'
    : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]';
}

export function flatToolbarButton(active = false): string {
  return `${FLAT_BUTTON_BASE} h-7 gap-1.5 px-2 text-[12px] font-medium disabled:opacity-40 ${flatControlState(active)}`;
}

export function flatIconButton(active = false): string {
  return `${FLAT_BUTTON_BASE} h-7 w-7 disabled:opacity-40 ${flatControlState(active)}`;
}

export function flatTabButton(active = false): string {
  return `${FLAT_BUTTON_BASE} gap-1.5 px-2.5 py-1 text-[12.5px] font-medium disabled:cursor-not-allowed disabled:opacity-40 ${flatControlState(active)}`;
}

export const FLAT_TABLIST = 'inline-flex items-center gap-0.5';

export const FLAT_TOOLBAR_SELECT =
  `h-7 rounded-md bg-transparent px-2 text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 ${FLAT_FOCUS_RING}`;

export function flatListRow(active = false): string {
  return `rounded-md bg-transparent transition-colors duration-150 ${FLAT_FOCUS_RING} ${flatControlState(active)}`;
}
