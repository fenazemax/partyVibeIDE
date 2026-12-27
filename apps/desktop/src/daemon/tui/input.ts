// ConPTY can turn newlines into Enter key events. Clipboard data goes through
// RPC as one edit. The PTY marker makes Rust request the text only after
// preceding keys, e.g. Enter on /new. Hold later keys until the edit is done.
const PASTE_MARKER = '\x19'; // Ctrl+Y, reserved in embedded mode
const ACK_TIMEOUT_MS = 1500;
const READY_TIMEOUT_MS = 4000;

export class TuiInput {
  private readonly queue: { text: string; paste: boolean }[] = [];
  private size = 0;
  private waiting: 'ready' | 'pull' | 'pasted' | undefined = 'ready';
  private clipboard?: string;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly write: (text: string) => void,
    private readonly paste: (text: string) => void,
  ) {
    this.armTimer(READY_TIMEOUT_MS);
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private armTimer(ms: number): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.waiting) return;
      // Recover cleanly if ConPTY swallowed the paste marker or initial ready ack.
      if (this.waiting === 'pull' && this.clipboard !== undefined) {
        const text = this.clipboard;
        this.clipboard = undefined;
        this.waiting = 'pasted';
        this.armTimer(ACK_TIMEOUT_MS);
        this.paste(text);
        return;
      }
      this.waiting = undefined;
      this.flush();
    }, ms);
    this.timer.unref?.();
  }

  get pending(): boolean {
    return this.queue.length > 0 || this.clipboard !== undefined || this.waiting === 'pasted';
  }

  push(text: string, paste: boolean): boolean {
    if (!text || (!paste && text === PASTE_MARKER)) return true;
    if (this.queue.length >= 512 || this.size + text.length > 65_536) return false;
    this.queue.push({ text, paste });
    this.size += text.length;
    this.flush();
    return true;
  }

  discard(): void {
    this.queue.length = 0;
    this.size = 0;
    this.clipboard = undefined;
    this.clearTimer();
    // Still consume the outstanding acknowledgement before the next edit.
  }

  acknowledge(event: 'ready' | 'pull' | 'pasted'): void {
    if (event !== this.waiting) return;
    this.clearTimer();
    if (event === 'pull' && this.clipboard !== undefined) {
      const text = this.clipboard;
      this.clipboard = undefined;
      this.waiting = 'pasted';
      this.armTimer(ACK_TIMEOUT_MS);
      this.paste(text);
      return;
    }
    this.waiting = undefined;
    this.flush();
  }

  private flush(): void {
    while (!this.waiting && this.queue.length) {
      const { text, paste } = this.queue.shift()!;
      this.size -= text.length;
      if (paste) {
        this.clipboard = text;
        this.waiting = 'pull';
        this.armTimer(ACK_TIMEOUT_MS);
        this.write(PASTE_MARKER);
      } else {
        this.write(text);
      }
    }
  }
}
