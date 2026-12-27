import type { RemoteTerminalSnapshot } from '@partyvibe/shared';

export type RemoteTerminalStreamEvent =
  | { type: 'snapshot'; worktreeId: string; terminal: RemoteTerminalSnapshot | null }
  | { type: 'state'; worktreeId: string; terminal: RemoteTerminalSnapshot; hasSnapshot: boolean }
  | { type: 'output'; worktreeId: string; sessionId: string; data: string; seq?: number }
  | { type: 'clear'; worktreeId: string };

type StreamListener = (event: RemoteTerminalStreamEvent) => void;

const listenersByWorktree = new Map<string, Set<StreamListener>>();

export function subscribeRemoteTerminalStream(
  worktreeId: string,
  listener: StreamListener,
): () => void {
  let set = listenersByWorktree.get(worktreeId);
  if (!set) {
    set = new Set();
    listenersByWorktree.set(worktreeId, set);
  }
  set.add(listener);
  return () => {
    const current = listenersByWorktree.get(worktreeId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listenersByWorktree.delete(worktreeId);
  };
}

export function emitRemoteTerminalStreamEvent(event: RemoteTerminalStreamEvent): void {
  const set = listenersByWorktree.get(event.worktreeId);
  if (!set) return;
  for (const listener of set) {
    listener(event);
  }
}

export interface TerminalTarget {
  readonly cols: number;
  readonly rows: number;
  reset(): void;
  resize(cols: number, rows: number): void;
  write(data: string): void;
}

/**
 * Applies snapshots, state updates, and incremental output chunks to a
 * spectator Terminal instance without string-overlap heuristics or needless
 * term.reset() calls on live streams.
 */
export class RemoteTerminalPlayer {
  private sessionId = '';
  private cols: number | undefined;
  private rows: number | undefined;
  private appliedSeq: number | undefined;
  private initialized = false;

  constructor(private readonly term: TerminalTarget) {}

  get currentCols(): number | undefined {
    return this.cols;
  }

  get currentRows(): number | undefined {
    return this.rows;
  }

  applySnapshot(terminal: RemoteTerminalSnapshot | null | undefined): boolean {
    if (!terminal) {
      this.clear();
      return true;
    }
    const sameSession = this.initialized && this.sessionId === terminal.sessionId;
    const sameSize = this.cols === terminal.cols && this.rows === terminal.rows;
    if (
      sameSession &&
      sameSize &&
      terminal.seq !== undefined &&
      this.appliedSeq !== undefined &&
      this.appliedSeq >= terminal.seq
    ) {
      return false;
    }
    this.term.reset();
    if (terminal.cols && terminal.rows) {
      this.term.resize(terminal.cols, terminal.rows);
    }
    if (terminal.data) {
      this.term.write(terminal.data);
    }
    this.sessionId = terminal.sessionId;
    this.cols = terminal.cols;
    this.rows = terminal.rows;
    this.appliedSeq = terminal.seq;
    this.initialized = true;
    return true;
  }

  applyState(terminal: RemoteTerminalSnapshot, hasSnapshot: boolean): boolean {
    if (hasSnapshot) {
      return this.applySnapshot(terminal);
    }
    if (!this.initialized || this.sessionId !== terminal.sessionId) {
      return this.applySnapshot(terminal);
    }
    if (
      terminal.cols &&
      terminal.rows &&
      (this.cols !== terminal.cols || this.rows !== terminal.rows)
    ) {
      this.term.resize(terminal.cols, terminal.rows);
      this.cols = terminal.cols;
      this.rows = terminal.rows;
      return true;
    }
    return false;
  }

  applyOutput(sessionId: string, data: string, seq?: number): boolean {
    if (!data) return false;
    if (!this.initialized || this.sessionId !== sessionId) {
      this.term.reset();
      this.sessionId = sessionId;
      this.appliedSeq = undefined;
      this.initialized = true;
    }
    if (seq !== undefined && this.appliedSeq !== undefined && seq <= this.appliedSeq) {
      return false;
    }
    this.term.write(data);
    if (seq !== undefined) {
      this.appliedSeq = seq;
    }
    return true;
  }

  clear(): void {
    this.term.reset();
    this.sessionId = '';
    this.cols = undefined;
    this.rows = undefined;
    this.appliedSeq = undefined;
    this.initialized = false;
  }
}

export const REMOTE_TERMINAL_MIN_SCALE = 0.55;

export interface RemoteTerminalLayout {
  scale: number;
  scaledWidth: number;
  scaledHeight: number;
  needsScroll: boolean;
}

export function computeRemoteTerminalLayout(
  screenWidth: number,
  screenHeight: number,
  containerWidth: number,
  containerHeight: number,
  minScale = REMOTE_TERMINAL_MIN_SCALE,
): RemoteTerminalLayout {
  if (screenWidth <= 0 || screenHeight <= 0 || containerWidth <= 0 || containerHeight <= 0) {
    return {
      scale: 1,
      scaledWidth: Math.max(0, screenWidth),
      scaledHeight: Math.max(0, screenHeight),
      needsScroll: false,
    };
  }
  const rawScale = Math.min(1, containerWidth / screenWidth, containerHeight / screenHeight);
  const scale = Math.max(minScale, rawScale);
  const scaledWidth = Math.ceil(screenWidth * scale);
  const scaledHeight = Math.ceil(screenHeight * scale);
  const needsScroll = scaledWidth > containerWidth + 1 || scaledHeight > containerHeight + 1;
  return { scale, scaledWidth, scaledHeight, needsScroll };
}
