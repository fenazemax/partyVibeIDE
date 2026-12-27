export interface TerminalKeyEventLike {
  type: string;
  key: string;
  code?: string;
  keyCode: number;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing?: boolean;
  getModifierState?: (key: string) => boolean;
}

export type TerminalKeyAction =
  | { action: 'paste' }
  | { action: 'copy' }
  | { action: 'input'; data: string }
  | { action: 'pass' };

function isKeyCodeMatch(ev: TerminalKeyEventLike, code: string, letter: string): boolean {
  return ev.code === code || ev.key.toLowerCase() === letter;
}

/**
 * Classifies xterm keyboard events to ensure reliable clipboard copy/paste
 * (Ctrl+V / Ctrl+Shift+V / Cmd+V / Shift+Insert, across EN/RU layouts)
 * and third-level / layout-specific symbols (such as `#`, `@`, `|`, `~`, `[`, `]`)
 * that xterm.js 5.5 can drop in Chromium/Electron.
 */
export function classifyTerminalKeyEvent(
  ev: TerminalKeyEventLike,
  opts: { isMac: boolean; hasSelection: boolean; readOnly?: boolean },
): TerminalKeyAction {
  if (ev.type !== 'keydown') return { action: 'pass' };

  const { isMac, hasSelection, readOnly = false } = opts;

  // Copy shortcuts (Ctrl+Shift+C, Ctrl+C with active selection, Ctrl+Insert, Cmd+C)
  if (hasSelection) {
    if (
      !isMac &&
      ev.ctrlKey &&
      !ev.altKey &&
      !ev.metaKey &&
      (isKeyCodeMatch(ev, 'KeyC', 'c') || ev.code === 'Insert' || ev.key === 'Insert')
    ) {
      return { action: 'copy' };
    }
    if (
      isMac &&
      ev.metaKey &&
      !ev.ctrlKey &&
      !ev.altKey &&
      isKeyCodeMatch(ev, 'KeyC', 'c')
    ) {
      return { action: 'copy' };
    }
  }

  if (readOnly) return { action: 'pass' };

  // Paste shortcuts (Ctrl+V, Ctrl+Shift+V, Cmd+V, Cmd+Shift+V, Shift+Insert)
  if (!isMac && ev.ctrlKey && !ev.altKey && !ev.metaKey && isKeyCodeMatch(ev, 'KeyV', 'v')) {
    return { action: 'paste' };
  }
  if (isMac && ev.metaKey && !ev.ctrlKey && !ev.altKey && isKeyCodeMatch(ev, 'KeyV', 'v')) {
    return { action: 'paste' };
  }
  if (
    ev.shiftKey &&
    !ev.ctrlKey &&
    !ev.altKey &&
    !ev.metaKey &&
    (ev.code === 'Insert' || ev.key === 'Insert')
  ) {
    return { action: 'paste' };
  }

  // Skip IME composition and dead keys
  if (
    ev.isComposing ||
    ev.keyCode === 229 ||
    ev.key === 'Dead' ||
    ev.key === 'Process' ||
    ev.key === 'Unidentified'
  ) {
    return { action: 'pass' };
  }

  if (ev.key.length === 1) {
    const isAltGraph = Boolean(ev.getModifierState?.('AltGraph'));
    // Windows/Linux AltGr or Ctrl+Alt producing a non-alphanumeric symbol (e.g. #, @, |, \, ~, [, ])
    if (
      !isMac &&
      !ev.metaKey &&
      (isAltGraph || (ev.ctrlKey && ev.altKey && !/^[a-zA-Z0-9]$/.test(ev.key)))
    ) {
      return { action: 'input', data: ev.key };
    }
    // macOS Option+key producing a printable character (e.g. Option+3 -> # on UK/Russian layouts)
    if (isMac && ev.altKey && !ev.ctrlKey && !ev.metaKey) {
      return { action: 'input', data: ev.key };
    }
    // Non-modifier printable character whose keyCode < 48 (excluding Space), which xterm skips in keydown
    if (!ev.ctrlKey && !ev.altKey && !ev.metaKey && ev.key !== ' ' && ev.keyCode < 48) {
      return { action: 'input', data: ev.key };
    }
  }

  return { action: 'pass' };
}
