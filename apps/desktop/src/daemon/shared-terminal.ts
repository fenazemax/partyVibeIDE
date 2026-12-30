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

// Strip Private Use Area (Nerd Font / icon glyphs), Braille spinners,
// box-drawing & block elements, replacement chars, zero-width chars, and control chars.
// eslint-disable-next-line no-control-regex
const TUI_NOISE_CHARS_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202F\u2060\uFEFF\uFFFD\u2500-\u259F\u2800-\u28FF\uE000-\uF8FF]/gu;
const ASTRAL_PUA_RE = /[\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/gu;
// Lines that contain only border/rule/spinner punctuation after glyph stripping.
const BORDER_ONLY_LINE_RE = /^[\s\-_=~*·•▪▫|/\\+<>.,:;'"`^]+$/;

export function sanitizeTerminalContextText(
  rawText: string,
  maxLines = 80,
  maxChars = 4000,
): string {
  if (!rawText) return '';
  const normalized = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(TUI_NOISE_CHARS_RE, ' ')
    .replace(ASTRAL_PUA_RE, ' ');

  const rawLines = normalized.split('\n');
  const cleanedLines: string[] = [];
  let prevNonEmpty = '';
  let blankStreak = 0;

  for (const rawLine of rawLines) {
    // Collapse runs of 3+ spaces inside TUI layout rows to 2 spaces while preserving leading indent.
    const leadingMatch = /^(\s*)/.exec(rawLine);
    const leading = leadingMatch ? leadingMatch[1]!.replace(/\t/g, '  ') : '';
    const rest = rawLine
      .slice(leading.length)
      .replace(/ {3,}/g, '  ')
      .trimEnd();
    const line = rest ? `${leading.slice(0, 16)}${rest}` : '';

    if (!line.trim() || BORDER_ONLY_LINE_RE.test(line)) {
      if (cleanedLines.length > 0 && blankStreak === 0) {
        cleanedLines.push('');
        blankStreak = 1;
      }
      continue;
    }

    // Deduplicate adjacent identical status/spinner lines.
    const trimmed = line.trim();
    if (trimmed === prevNonEmpty) continue;
    prevNonEmpty = trimmed;
    blankStreak = 0;
    cleanedLines.push(line);
  }

  while (cleanedLines.length > 0 && cleanedLines[cleanedLines.length - 1] === '') {
    cleanedLines.pop();
  }

  const sliced = cleanedLines.slice(-maxLines);
  const redacted = redactSecrets(sliced.join('\n')).trim();
  if (redacted.length <= maxChars) return redacted;

  // Trim from the front on a line boundary so we never cut mid-line or mid-surrogate.
  const lines = redacted.split('\n');
  let acc = '';
  for (let i = lines.length - 1; i >= 0; i--) {
    const candidate = acc ? `${lines[i]}\n${acc}` : lines[i]!;
    if (candidate.length > maxChars) {
      if (!acc) return lines[i]!.slice(-maxChars);
      break;
    }
    acc = candidate;
  }
  return acc;
}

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

  /**
   * Waits for all pending VT writes to flush into xterm's 2D buffer, joins
   * soft-wrapped lines across scrollback + active viewport, and returns
   * sanitized, secret-redacted text suitable for handoff context.
   */
  readCleanText(maxLines = 80, maxChars = 4000): Promise<string> {
    if (this.disposed) return Promise.resolve('');
    return new Promise((resolve) => {
      this.term.write('', () => {
        if (this.disposed) {
          resolve('');
          return;
        }
        const active = this.term.buffer.active;
        const logicalLines: string[] = [];
        for (let y = 0; y < active.length; y++) {
          const line = active.getLine(y);
          if (!line) continue;
          const text = line.translateToString(true);
          if (line.isWrapped && logicalLines.length > 0) {
            logicalLines[logicalLines.length - 1] += text;
          } else {
            logicalLines.push(text);
          }
        }
        resolve(sanitizeTerminalContextText(logicalLines.join('\n'), maxLines, maxChars));
      });
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.serializer.dispose();
    this.term.dispose();
  }
}
