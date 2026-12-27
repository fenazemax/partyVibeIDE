import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const PAGE_SIZE = 50;
const MAX_PROMPT_BYTES = 16_384;

type Status = 'streaming' | 'complete' | 'cancelled' | 'interrupted';
interface Message {
  id: number;
  run: string;
  seq: number;
  role: 'user' | 'assistant';
  text: string;
  status: Status;
}
interface Page { messages: Message[]; more: boolean }
export type RuntimeEvent =
  | ({ type: 'state'; worktree: string; active: string; accepted?: string;
       sessions: { id: string; title: string; busy: boolean }[] } & Page)
  | ({ type: 'older'; session: string } & Page)
  | ({ type: 'delta'; session: string } & Omit<Message, 'role'>)
  | { type: 'error'; message: string };

interface Pane {
  tree: string;
  label: string;
  session: string;
  emit: (event: RuntimeEvent) => void;
}

interface Run {
  tree: string;
  id: number;
  runId: string;
  seq: number;
  timer: NodeJS.Timeout;
}

// The runtime is the only writer. A pane is a view onto a worktree; closing it
// neither deletes its sessions nor cancels a response that's still streaming.
export class TuiRuntime {
  private readonly db: DatabaseSync;
  private readonly panes = new Map<string, Pane>();
  private readonly runs = new Map<string, Run>();

  constructor(file: string, private readonly activity: (busy: boolean) => void = () => {}) {
    this.db = new DatabaseSync(file);
    try {
      // Don't mark another running desktop's conversations as interrupted.
      this.db.exec(`
        PRAGMA locking_mode = EXCLUSIVE;
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY, tree TEXT NOT NULL, title TEXT, visited INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS recent ON sessions(tree, visited DESC);
        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id),
          run TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0,
          role TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL,
          created INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS transcript ON messages(session, id);
        UPDATE messages SET status = 'interrupted', seq = seq + 1 WHERE status = 'streaming';
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  attach(client: string, tree: string, label: string, emit: Pane['emit']): void {
    try {
      const recent = this.db.prepare('SELECT id FROM sessions WHERE tree = ? ORDER BY visited DESC LIMIT 1').get(tree);
      const pane = { tree, label, emit, session: recent ? String(recent.id) : this.create(tree) };
      this.panes.set(client, pane);
      this.snapshot(pane);
    } catch {
      // A failed session creation must not terminate other clients and their drafts.
      this.detach(client);
      emit({ type: 'error', message: 'Could not open local history. Check disk space and reopen this pane.' });
    }
  }

  detach(client: string): void {
    this.panes.delete(client);
  }

  close(): void {
    for (const run of this.runs.values()) clearInterval(run.timer);
    this.runs.clear();
    this.panes.clear();
    this.db.close();
  }

  private create(tree: string): string {
    const session = randomUUID();
    this.db.prepare(`INSERT INTO sessions(id, tree, visited)
      SELECT ?, ?, COALESCE(MAX(visited), 0) + 1 FROM sessions WHERE tree = ?`).run(session, tree, tree);
    return session;
  }

  private page(session: string, before = Number.MAX_SAFE_INTEGER): Page {
    const rows = this.db.prepare(`SELECT id, run, seq, role, text, status FROM messages
      WHERE session = ? AND id < ? ORDER BY id DESC LIMIT ?`).all(session, before, PAGE_SIZE + 1);
    const messages = rows.slice(0, PAGE_SIZE).reverse() as unknown as Message[];
    // A storage failure can prevent even the terminal update from being saved.
    // Report the same interruption on a reattach as on a full runtime restart.
    for (const message of messages) {
      if (message.status === 'streaming' && this.runs.get(session)?.id !== message.id) {
        message.status = 'interrupted';
        message.seq++;
      }
    }
    return { messages, more: rows.length > PAGE_SIZE };
  }

  private snapshot(pane: Pane, accepted?: string): void {
    const rows = this.db.prepare('SELECT id, title FROM sessions WHERE tree = ? ORDER BY visited DESC').all(pane.tree);
    pane.emit({
      type: 'state', worktree: pane.label, active: pane.session, ...(accepted && { accepted }),
      sessions: rows.map(row => ({
        id: String(row.id), title: String(row.title ?? 'New session'), busy: this.runs.has(String(row.id)),
      })),
      ...this.page(pane.session),
    });
  }

  dispatch(client: string, input: unknown): void {
    const pane = this.panes.get(client);
    if (!pane) return;
    const reject = (message: string) => pane.emit({ type: 'error', message });
    if (!input || typeof input !== 'object') return reject('Invalid command');
    const cmd = input as Record<string, unknown>;
    try {
      if (cmd.type === 'new') {
        pane.session = this.create(pane.tree);
        return this.snapshot(pane);
      }
      const session = cmd.session;
      if (typeof session !== 'string') return reject('Session required');
      if (cmd.type === 'open') {
        const result = this.db.prepare(`UPDATE sessions SET visited =
          (SELECT MAX(visited) + 1 FROM sessions WHERE tree = ?) WHERE tree = ? AND id = ?`)
          .run(pane.tree, pane.tree, session);
        if (!result.changes) return reject('Unknown session');
        pane.session = session;
        return this.snapshot(pane);
      }
      if (session !== pane.session) return reject('Session changed');
      if (cmd.type === 'older' && typeof cmd.before === 'number' && Number.isSafeInteger(cmd.before) && cmd.before > 0) {
        return pane.emit({ type: 'older', session, ...this.page(session, cmd.before) });
      }
      if (cmd.type === 'cancel') {
        if (!this.runs.has(session)) return reject('Nothing running');
        return this.append(session, '', 'cancelled');
      }
      if (cmd.type !== 'send') return reject('Unknown command');
      if (this.runs.has(session)) return reject('A reply is already running');
      if (typeof cmd.text !== 'string' || !cmd.text.trim() || Buffer.byteLength(cmd.text) > MAX_PROMPT_BYTES ||
          cmd.text.includes('\0')) return reject('Enter a prompt of up to 16 KiB');
      this.start(pane, cmd.text);
    } catch {
      reject('Local session storage unavailable. Check disk space and try again.');
    }
  }

  private start(pane: Pane, text: string): void {
    const { session, tree } = pane;
    const run = randomUUID();
    const now = Date.now();
    let id: number;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const insert = this.db.prepare(`INSERT INTO messages(session, run, role, text, status, created)
        VALUES (?, ?, ?, ?, ?, ?)`);
      insert.run(session, run, 'user', text, 'complete', now);
      id = Number(insert.run(session, run, 'assistant', '', 'streaming', now).lastInsertRowid);
      this.db.prepare(`UPDATE sessions SET title = substr(?, 1, 72) WHERE id = ? AND title IS NULL`)
        .run(text.trim().replace(/\s+/g, ' '), session);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    // Offline fixture: exercise real streaming, cancellation and recovery
    // without invoking an installed agent, running a tool or sending a prompt.
    const parts = [
      'Simulated reply. ', `Saved your ${Array.from(text).length}-character prompt `,
      'in this local session. ', 'No model was called ', 'and no project files were changed.\n\n',
      'Try /new to start another session ', 'or /sessions to return to this one.',
    ];
    const timer = setInterval(() => {
      const part = parts.shift()!;
      this.append(session, part, parts.length ? 'streaming' : 'complete');
    }, 180);
    this.runs.set(session, { tree, id, runId: run, seq: 0, timer });
    this.activity(true);
    this.snapshot(pane, session);
  }

  private append(session: string, text: string, status: Status): void {
    const run = this.runs.get(session)!;
    const seq = ++run.seq;
    try {
      this.db.prepare('UPDATE messages SET text = text || ?, status = ?, seq = ? WHERE id = ?')
        .run(text, status, seq, run.id);
    } catch {
      // Stop generating even when storage has failed. Recovery also marks any
      // unfinished rows on the next launch; it never replays the user prompt.
      text = '';
      status = 'interrupted';
    }
    if (status !== 'streaming') {
      clearInterval(run.timer);
      this.runs.delete(session);
      this.activity(this.runs.size > 0);
    }
    for (const pane of this.panes.values()) {
      if (pane.tree === run.tree) pane.emit({ type: 'delta', session, id: run.id, run: run.runId, seq, text, status });
    }
  }
}
