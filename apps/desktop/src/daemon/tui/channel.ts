import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// One private socket per PTY. Only the desktop supplies the worktree binding.
// Never multiplex RPC frames or the one-use token into terminal bytes.
export class TuiChannel {
  readonly token = randomUUID();
  private readonly directory = process.platform === 'win32' ? undefined :
    mkdtempSync(join(Buffer.byteLength(tmpdir()) < 85 ? tmpdir() : '/tmp', 'pv-'));
  readonly path = this.directory ? join(this.directory, 'rpc') : `\\\\.\\pipe\\partyvibe-${randomUUID()}`;
  private readonly server = createServer(socket => this.accept(socket));
  private readonly sockets = new Set<Socket>();
  private peer?: Socket;
  private deadline?: NodeJS.Timeout;
  private closed = false;

  constructor(
    private readonly connected: () => void,
    private readonly command: (input: Record<string, unknown>) => void,
    private readonly disconnected: () => void,
  ) {}

  listen(): Promise<void> {
    this.server.maxConnections = 4;
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.path, () => {
        this.server.off('error', reject);
        this.server.on('error', () => this.disconnected());
        this.deadline = setTimeout(() => this.disconnected(), 15_000);
        resolve();
      });
    });
  }

  private accept(socket: Socket): void {
    if (this.closed || this.peer) return void socket.destroy();
    this.sockets.add(socket);
    socket.setTimeout(3_000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      this.sockets.delete(socket);
      if (this.peer === socket && !this.closed) this.disconnected();
    });
    let pending = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      pending += chunk;
      let end: number;
      while ((end = pending.indexOf('\n')) !== -1) {
        if (end > 100_000 || this.closed || socket.destroyed) return void socket.destroy();
        let input: Record<string, unknown>;
        try {
          input = JSON.parse(pending.slice(0, end));
        } catch {
          return void socket.destroy();
        }
        pending = pending.slice(end + 1);
        if (!input || typeof input.type !== 'string') return void socket.destroy();
        if (this.peer === socket) {
          this.command(input);
        } else {
          if (this.peer || input.type !== 'hello' || input.version !== 1 || input.token !== this.token) {
            return void socket.destroy();
          }
          clearTimeout(this.deadline);
          socket.setTimeout(0);
          this.peer = socket;
          this.server.close();
          for (const other of this.sockets) if (other !== socket) other.destroy();
          this.connected();
        }
      }
      if (pending.length > 100_000) socket.destroy();
    });
  }

  send(event: unknown): void {
    const peer = this.peer;
    if (!peer || peer.destroyed) return;
    if (peer.writableLength > 8 * 1024 * 1024) return void peer.destroy();
    peer.write(JSON.stringify(event) + '\n');
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.deadline);
    for (const socket of this.sockets) socket.destroy();
    if (this.server.listening) this.server.close();
    if (this.directory) {
      try { rmdirSync(this.directory); } catch { /* a failed listener may still be closing */ }
    }
  }
}
