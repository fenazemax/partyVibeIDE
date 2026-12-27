import xtermHeadless from '@xterm/headless';
import xtermSerialize from '@xterm/addon-serialize';
import { REMOTE_TERMINAL_BUFFER_LIMIT, redactSecrets } from '@partyvibe/shared';

const { Terminal } = xtermHeadless;
const { SerializeAddon } = xtermSerialize;

export interface TerminalSnapshotPayload {
  cols: number;
  rows: number;
  seq: number;
  data: string;
}

const SNAPSHOT_SCROLLBACK_STEPS = [200, 50, 0] as const;

export function clampTerminalSize(cols: number, rows: number): { cols: number; rows: number } {
  return {
    cols: Math.max(2, Math.min(4096, Math.trunc(cols) || 90)),
    rows: Math.max(1, Math.min(4096, Math.trunc(rows) || 24)),
  };
}

/**
 * Headless VT100/xterm terminal mirror kept in the owner's main process.
 * Produces self-contained, secret-redacted VT screen snapshots (including
 * alternate screen buffer, styles, and cursor position) without truncating
 * raw ANSI streams mid-escape-sequence.
 */
export class SharedTerminalMirror {
  private readonly term: InstanceType<typeof Terminal>;
  private readonly serializer: InstanceType<typeof SerializeAddon>;
  private _cols: number;
  private _rows: number;
  private _seq = 0;
  private disposed = false;

  constructor(cols: number, rows: number, scrollback = 500) {
    const clamped = clampTerminalSize(cols, rows);
    this._cols = clamped.cols;
    this._rows = clamped.rows;
    this.term = new Terminal({
      cols: this._cols,
      rows: this._rows,
      scrollback,
      allowProposedApi: true,
    });
    this.serializer = new SerializeAddon();
    this.term.loadAddon(this.serializer);
  }

  get cols(): number {
    return this._cols;
  }

  get rows(): number {
    return this._rows;
  }

  get seq(): number {
    return this._seq;
  }

  write(data: string): void {
    if (this.disposed || !data) return;
    this.term.write(data);
  }

  advanceSeq(): number {
    this._seq += 1;
    return this._seq;
  }

  resize(cols: number, rows: number): boolean {
    if (this.disposed) return false;
    const clamped = clampTerminalSize(cols, rows);
    if (clamped.cols === this._cols && clamped.rows === this._rows) return false;
    this._cols = clamped.cols;
    this._rows = clamped.rows;
    this.term.resize(clamped.cols, clamped.rows);
    return true;
  }

  /**
   * Waits for all prior writes in xterm's FIFO queue to be parsed, then
   * returns a valid VT snapshot bounded by `maxBytes`.
   */
  snapshot(maxBytes = REMOTE_TERMINAL_BUFFER_LIMIT): Promise<TerminalSnapshotPayload> {
    if (this.disposed) {
      return Promise.resolve({ cols: this._cols, rows: this._rows, seq: this._seq, data: '' });
    }
    const seqAtRequest = this._seq;
    const colsAtRequest = this._cols;
    const rowsAtRequest = this._rows;
    return new Promise((resolve) => {
      this.term.write('', () => {
        if (this.disposed) {
          resolve({ cols: colsAtRequest, rows: rowsAtRequest, seq: seqAtRequest, data: '' });
          return;
        }
        resolve({
          cols: this._cols,
          rows: this._rows,
          seq: seqAtRequest,
          data: this.serializeBounded(maxBytes),
        });
      });
    });
  }

  private serializeBounded(maxBytes: number): string {
    for (const scrollback of SNAPSHOT_SCROLLBACK_STEPS) {
      const raw = this.serializer.serialize({ scrollback });
      const redacted = redactSecrets(raw);
      if (redacted.length <= maxBytes) {
        return redacted;
      }
    }
    const plain = redactSecrets(this.serializePlainText());
    return plain.length <= maxBytes ? plain : plain.slice(-maxBytes);
  }

  private serializePlainText(): string {
    const active = this.term.buffer.active;
    const lines: string[] = [];
    const start = active.viewportY;
    for (let y = 0; y < this._rows; y++) {
      const line = active.getLine(start + y);
      lines.push(line ? line.translateToString(true) : '');
    }
    return lines.join('\r\n');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.serializer.dispose();
    this.term.dispose();
  }
}
