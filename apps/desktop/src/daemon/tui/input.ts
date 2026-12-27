// ConPTY can turn newlines into Enter key events. Clipboard data goes through
// RPC as one edit. Hold subsequent keys until Rust has applied that edit.
export class TuiInput {
  private readonly queue: { text: string; paste: boolean }[] = [];
  private size = 0;
  private waiting: 'ready' | 'pasted' | undefined = 'ready';

  constructor(
    private readonly write: (text: string) => void,
    private readonly paste: (text: string) => void,
  ) {}

  get pending(): boolean {
    return this.queue.length > 0 || this.waiting === 'pasted';
  }

  push(text: string, paste: boolean): boolean {
    if (!text) return true;
    if (this.queue.length >= 512 || this.size + text.length > 65_536) return false;
    this.queue.push({ text, paste });
    this.size += text.length;
    this.flush();
    return true;
  }

  acknowledge(event: 'ready' | 'pasted'): void {
    if (event !== this.waiting) return;
    this.waiting = undefined;
    this.flush();
  }

  private flush(): void {
    while (!this.waiting && this.queue.length) {
      const { text, paste } = this.queue.shift()!;
      this.size -= text.length;
      if (paste) {
        this.waiting = 'pasted';
        this.paste(text);
      } else {
        this.write(text);
      }
    }
  }
}
