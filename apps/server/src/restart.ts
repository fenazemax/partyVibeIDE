import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { dirname, isAbsolute } from 'node:path';
import type { RelayRestart } from '@partyvibe/shared';

const VOTE_MS = 60_000;
const HANDOFF_MS = 10_000;

interface Attempt<T> {
  notice: RelayRestart;
  voters: Set<T>;
  yes: Set<T>;
  finish: (approved: boolean, notice?: RelayRestart) => void;
  timer: NodeJS.Timeout;
}

// Voters are authenticated connections. Two open desktops for the same user
// may be doing different things and each gets a veto.
export class RestartWindow<T> {
  private attempt?: Attempt<T>;

  constructor(
    private readonly connected: () => T[],
    private readonly broadcast: (notice: RelayRestart) => void,
    private readonly busy: () => boolean,
    private readonly flush: () => void,
  ) {}

  get paused() {
    return this.attempt?.notice.phase === 'approved';
  }

  request(revision: string, finish: Attempt<T>['finish']): () => void {
    if (this.attempt || !/^[0-9a-f]{40}$/.test(revision) || this.busy()) {
      finish(false);
      return () => {};
    }
    const voters = new Set(this.connected());
    const attempt: Attempt<T> = {
      voters, yes: new Set(), finish,
      notice: { requestId: randomUUID(), revision, expiresAt: Date.now() + VOTE_MS,
        phase: 'pending', agreed: 0, total: voters.size },
      timer: setTimeout(() => this.cancel(), VOTE_MS),
    };
    this.attempt = attempt;
    if (voters.size) this.broadcast(attempt.notice);
    else this.approve(attempt);
    // A controller that disappeared before the result cannot leave an outstanding vote.
    return () => { if (this.attempt === attempt) this.cancel(); };
  }

  vote(socket: T, requestId: string, agree: boolean) {
    const attempt = this.attempt;
    if (!attempt || this.paused || requestId !== attempt.notice.requestId || !attempt.voters.has(socket)) return;
    if (!agree || Date.now() >= attempt.notice.expiresAt) return this.cancel();
    if (attempt.yes.has(socket)) return;
    attempt.yes.add(socket);
    attempt.notice = { ...attempt.notice, agreed: attempt.yes.size };
    if (attempt.yes.size === attempt.voters.size) this.approve(attempt);
    else this.broadcast(attempt.notice);
  }

  private approve(attempt: Attempt<T>) {
    const live = this.connected();
    if (this.busy() || live.length !== attempt.voters.size || live.some((socket) => !attempt.yes.has(socket))) {
      return this.cancel();
    }
    // No await between the last check, durable flush and closing admission.
    try {
      this.flush();
    } catch {
      return this.cancel();
    }
    clearTimeout(attempt.timer);
    attempt.notice = { ...attempt.notice, phase: 'approved', expiresAt: Date.now() + HANDOFF_MS };
    attempt.timer = setTimeout(() => this.cancel(true), HANDOFF_MS).unref();
    this.broadcast(attempt.notice);
    attempt.finish(true, attempt.notice);
  }

  // The live process checks and consumes permission immediately before it
  // shuts down. A suspended supervisor can never stop a reopened relay.
  commit(revision: string, requestId: string): boolean {
    const attempt = this.attempt;
    if (!attempt || !this.paused || attempt.notice.revision !== revision ||
        attempt.notice.requestId !== requestId || Date.now() >= attempt.notice.expiresAt) return false;
    clearTimeout(attempt.timer);
    this.attempt = undefined;
    return true;
  }

  cancel(release = false) {
    const attempt = this.attempt;
    if (!attempt || (this.paused && !release)) return;
    clearTimeout(attempt.timer);
    this.attempt = undefined;
    this.broadcast({ ...attempt.notice, phase: 'cancelled' });
    if (attempt.notice.phase === 'pending') attempt.finish(false);
  }
}

// An optional, local-only channel for the separately installed updater. Clients
// can vote on a proposal; they cannot start one or execute a deployment command.
export async function listenForUpdates<T>(path: string, window: RestartWindow<T>, stop: () => void) {
  const parent = lstatSync(dirname(path));
  if (!isAbsolute(path) || Buffer.byteLength(path) > 100 || !process.getuid ||
      !parent.isDirectory() || parent.uid !== process.getuid() || (parent.mode & 0o077) !== 0) {
    throw new Error('Update socket requires a short absolute path in a private relay-owned directory');
  }
  const clients = new Set<Socket>();
  const server = createServer((socket) => {
    clients.add(socket);
    let input = '';
    let submitted = false;
    let cancel: (() => void) | undefined;
    socket.setTimeout(3000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      clients.delete(socket);
      cancel?.();
    });
    socket.on('data', (chunk) => {
      if (submitted || input.length + chunk.length > 83) return socket.destroy();
      input += chunk.toString('utf8');
      if (!input.includes('\n')) return;
      const commit = /^stop ([a-f0-9]{40}) ([a-f0-9-]{36})\n$/.exec(input);
      if (commit) {
        submitted = true;
        if (!window.commit(commit[1], commit[2])) return socket.end('deferred\n');
        clients.delete(socket);
        socket.end('stopping\n');
        stop();
        return;
      }
      if (!/^[a-f0-9]{40}\n$/.test(input)) return socket.destroy();
      submitted = true;
      socket.setTimeout(VOTE_MS + 3000);
      cancel = window.request(input.slice(0, 40), (approved, notice) => {
        // Bind the supervisor's permission to this process and the admission pause.
        socket.end(approved && notice
          ? `approved ${process.pid} ${notice.expiresAt} ${notice.requestId}\n` : 'deferred\n');
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return () => {
    server.close();
    for (const socket of clients) socket.destroy();
  };
}
