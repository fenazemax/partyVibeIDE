/**
 * Detects terminal attention signals (BEL, OSC 9, OSC 777, OSC 99) and
 * idle-after-active-output transitions for agent PTY terminals (#116).
 */

export interface PtyAttentionEvent {
  reason: 'signal' | 'idle' | 'exit';
  title?: string;
  body?: string;
  exitCode?: number;
}

export interface PtyAttentionDetectorOptions {
  /** Minimum ms between consecutive attention notifications (anti-spam). */
  debounceMs?: number;
  /** Silence duration after active output before emitting an idle notification. */
  idleDelayMs?: number;
  /** Minimum bytes of output since last notification before idle timer arms. */
  minOutputBytesForIdle?: number;
  now?: () => number;
  onAttention: (event: PtyAttentionEvent) => void;
}

// Match OSC 9 (iTerm2/ConEmu/Claude), OSC 777 (rxvt/notify), OSC 99 (kitty)
// Terminated by BEL (\x07) or ST (\x1b\\).
// eslint-disable-next-line no-control-regex
const OSC_NOTIFY_RE = /\x1B\](?:9;([^\x07\x1B]*)|777;notify;([^;\x07\x1B]*);([^\x07\x1B]*)|99;[^;\x07\x1B]*;([^\x07\x1B]*))(?:\x07|\x1B\\)/g;
// Strip other OSC sequences so their BEL terminators are not mistaken for standalone BEL alerts.
// eslint-disable-next-line no-control-regex
const OTHER_OSC_RE = /\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g;

export function parsePtyAttentionSignal(chunk: string): { title?: string; body?: string } | null {
  if (!chunk) return null;
  OSC_NOTIFY_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = OSC_NOTIFY_RE.exec(chunk)) !== null) {
    const osc9 = match[1]?.trim();
    const osc777Title = match[2]?.trim();
    const osc777Body = match[3]?.trim();
    const osc99 = match[4]?.trim();
    if (osc777Title || osc777Body) {
      return {
        ...(osc777Title ? { title: osc777Title } : {}),
        ...(osc777Body ? { body: osc777Body } : {}),
      };
    }
    if (osc9) return { body: osc9 };
    if (osc99) return { body: osc99 };
    return {};
  }
  // Remove non-notification OSC sequences (e.g. OSC 0 window title terminated by BEL)
  // before checking for a standalone BEL (\x07).
  const withoutOsc = chunk.replace(OTHER_OSC_RE, '');
  if (withoutOsc.includes('\x07')) {
    return {};
  }
  return null;
}

export class PtyAttentionDetector {
  private readonly debounceMs: number;
  private readonly idleDelayMs: number;
  private readonly minOutputBytesForIdle: number;
  private readonly now: () => number;
  private readonly onAttention: (event: PtyAttentionEvent) => void;
  private lastNotifiedAt = 0;
  private bytesSinceLastNotify = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options: PtyAttentionDetectorOptions) {
    this.debounceMs = options.debounceMs ?? 4_000;
    this.idleDelayMs = options.idleDelayMs ?? 8_000;
    this.minOutputBytesForIdle = options.minOutputBytesForIdle ?? 512;
    this.now = options.now ?? (() => Date.now());
    this.onAttention = options.onAttention;
  }

  feed(chunk: string): void {
    if (this.disposed || !chunk) return;
    const signal = parsePtyAttentionSignal(chunk);
    if (signal) {
      this.clearIdleTimer();
      this.bytesSinceLastNotify = 0;
      this.emitDebounced({ reason: 'signal', ...signal });
      return;
    }

    this.bytesSinceLastNotify += chunk.length;
    if (this.bytesSinceLastNotify >= this.minOutputBytesForIdle) {
      this.clearIdleTimer();
      this.idleTimer = setTimeout(() => {
        this.idleTimer = null;
        if (this.disposed) return;
        this.bytesSinceLastNotify = 0;
        this.emitDebounced({ reason: 'idle' });
      }, this.idleDelayMs);
    }
  }

  markUserInput(): void {
    if (this.disposed) return;
    this.clearIdleTimer();
    this.bytesSinceLastNotify = 0;
  }

  notifyExit(exitCode: number): void {
    if (this.disposed) return;
    this.clearIdleTimer();
    this.bytesSinceLastNotify = 0;
    this.lastNotifiedAt = this.now();
    this.onAttention({ reason: 'exit', exitCode });
  }

  dispose(): void {
    this.disposed = true;
    this.clearIdleTimer();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private emitDebounced(event: PtyAttentionEvent): void {
    const ts = this.now();
    if (this.lastNotifiedAt > 0 && ts - this.lastNotifiedAt < this.debounceMs) {
      return;
    }
    this.lastNotifiedAt = ts;
    this.onAttention(event);
  }
}
