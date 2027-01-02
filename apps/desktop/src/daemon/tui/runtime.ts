import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const PAGE_SIZE = 50;
const MAX_PROMPT_BYTES = 16_384;
const THEMES = ['lucent-orng', 'nord', 'dracula', 'cursor-dark', 'black', 'white'] as const;
type Theme = typeof THEMES[number];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const;
export type Effort = string;
const DEFAULT_EFFORT: Effort = 'medium';
type Binding = {
  account: string;
  model: string;
  modelName: string;
  effort: Effort;
  supportedEfforts?: string[];
};

const EFFORT_TOKEN_RE = /^[a-z0-9._-]{1,32}$/i;

function parseLegacyEffort(value: unknown): string | undefined {
  return typeof value === 'string' && (EFFORTS as readonly string[]).includes(value) ? value : undefined;
}

function parseEffortToken(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return EFFORT_TOKEN_RE.test(trimmed) ? trimmed : undefined;
}

function parseSupportedEfforts(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    const tok = parseEffortToken(item);
    if (tok && !out.includes(tok)) out.push(tok);
  }
  return out;
}

export interface ToolCallRecord {
  callId: string;
  name: string;
  summary: string;
  status: 'running' | 'done' | 'error';
  output?: string;
  truncated?: boolean;
  startedAt: number;
  durationMs?: number;
}

export interface TuiAttachmentMeta {
  id: string;
  name: string;
  size: number;
  mime: string;
}

export interface AgentTurn {
  account: string;
  model: string;
  effort: Effort;
  tree: string;
  session: string;
  input: { role: 'user' | 'assistant'; content: string }[];
  attachments?: TuiAttachmentMeta[];
  signal: AbortSignal;
}
export interface TuiSubagentRecord {
  id: string;
  title: string;
  role?: string;
  model?: string;
  status: 'running' | 'completed' | 'error' | 'cancelled';
  startedAt: number;
  completedAt?: number;
  activity?: string;
  description?: string;
  resultSnippet?: string;
}

export type NativeAgent = (
  turn: AgentTurn,
  delta: (text: string) => void,
  tool?: (event: ToolCallRecord) => void,
  subagents?: (tasks: TuiSubagentRecord[]) => void,
) => Promise<void>;

// Only curated, local messages can cross the private terminal boundary.
export class AgentError extends Error {}

type Status = 'streaming' | 'complete' | 'cancelled' | 'interrupted';
interface Message {
  id: number;
  run: string;
  seq: number;
  role: 'user' | 'assistant';
  text: string;
  status: Status;
  model?: string | null;
  tools?: ToolCallRecord[];
  attachments?: TuiAttachmentMeta[];
}
interface Page { messages: Message[]; more: boolean }
export type RuntimeEvent =
  | ({ type: 'state'; worktree: string; active: string; accepted?: string; theme: Theme;
       sessions: { id: string; title: string; busy: boolean }[] } & Page & Partial<Binding>)
  | { type: 'theme'; name: Theme }
  | { type: 'notice'; message: string }
  | { type: 'attached'; attachments: TuiAttachmentMeta[] }
  | ({ type: 'older'; session: string } & Page)
  | ({ type: 'delta'; session: string } & Omit<Message, 'role' | 'tools' | 'attachments'>)
  | { type: 'tool'; session: string; id: number; run: string; tool: ToolCallRecord }
  | { type: 'subagents'; session: string; run: string; tasks: TuiSubagentRecord[] }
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
  abort: AbortController;
  account?: string;
  timer?: NodeJS.Timeout;
}

// The runtime is the only writer. A pane is a view onto a worktree; closing it
// neither deletes its sessions nor cancels a response that's still streaming.
export class TuiRuntime {
  private readonly db: DatabaseSync;
  private readonly panes = new Map<string, Pane>();
  private readonly runs = new Map<string, Run>();
  private theme: Theme = 'lucent-orng';

  constructor(file: string, private readonly activity: (busy: boolean) => void = () => {},
    private readonly agent?: NativeAgent) {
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
        CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS bindings (
          session TEXT PRIMARY KEY REFERENCES sessions(id),
          account TEXT NOT NULL, model TEXT NOT NULL, modelName TEXT NOT NULL,
          effort TEXT NOT NULL DEFAULT 'medium',
          supportedEfforts TEXT
        ) STRICT;
        CREATE TABLE IF NOT EXISTS run_models (run TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS tool_calls (
          id INTEGER PRIMARY KEY,
          message_id INTEGER NOT NULL REFERENCES messages(id),
          call_id TEXT NOT NULL,
          name TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL,
          output TEXT NOT NULL DEFAULT '',
          truncated INTEGER NOT NULL DEFAULT 0,
          started_at INTEGER NOT NULL,
          duration_ms INTEGER,
          UNIQUE(message_id, call_id)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS tool_calls_msg ON tool_calls(message_id, id);
        UPDATE messages SET status = 'interrupted', seq = seq + 1 WHERE status = 'streaming';
        UPDATE tool_calls SET status = 'error' WHERE status = 'running';
      `);
      const bindingCols = this.db.prepare('PRAGMA table_info(bindings)').all();
      if (!bindingCols.some((col) => col.name === 'effort')) {
        this.db.exec("ALTER TABLE bindings ADD COLUMN effort TEXT NOT NULL DEFAULT 'medium'");
      }
      if (!bindingCols.some((col) => col.name === 'supportedEfforts')) {
        this.db.exec('ALTER TABLE bindings ADD COLUMN supportedEfforts TEXT');
      }
      const messageCols = this.db.prepare('PRAGMA table_info(messages)').all();
      if (!messageCols.some((col) => col.name === 'attachments')) {
        this.db.exec('ALTER TABLE messages ADD COLUMN attachments TEXT');
      }
      const theme = this.db.prepare("SELECT value FROM preferences WHERE key='theme'").get()?.value;
      this.theme = THEMES.find(item => item === theme) ?? 'lucent-orng';
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  attach(client: string, tree: string, label: string, emit: Pane['emit'], legacyTree?: string): void {
    try {
      // Adopt the original demo-only history once. Never import a provider
      // session from an earlier checkout at the same path.
      if (legacyTree) this.db.prepare(`UPDATE sessions SET tree = ? WHERE tree = ?
        AND NOT EXISTS (SELECT 1 FROM bindings WHERE session = sessions.id)`).run(tree, legacyTree);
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
    for (const run of this.runs.values()) {
      clearInterval(run.timer);
      run.abort.abort();
    }
    this.runs.clear();
    this.panes.clear();
    this.db.close();
  }

  logout(account: string): void {
    for (const [session, run] of this.runs) {
      if (run.account === account) this.append(session, '', 'cancelled');
    }
  }

  private binding(session: string): Binding | undefined {
    const row = this.db
      .prepare('SELECT account, model, modelName, effort, supportedEfforts FROM bindings WHERE session = ?')
      .get(session);
    if (row) {
      let supportedEfforts: string[] | undefined;
      if (typeof row.supportedEfforts === 'string') {
        try {
          supportedEfforts = parseSupportedEfforts(JSON.parse(row.supportedEfforts));
        } catch {
          supportedEfforts = undefined;
        }
      }
      const rawEffort = typeof row.effort === 'string' ? row.effort.trim() : '';
      let effort: Effort;
      if (supportedEfforts !== undefined) {
        if (supportedEfforts.length === 0) {
          effort = '';
        } else if (rawEffort && supportedEfforts.includes(rawEffort)) {
          effort = rawEffort;
        } else {
          effort = supportedEfforts[0]!;
        }
      } else {
        effort = parseEffortToken(rawEffort) ?? DEFAULT_EFFORT;
      }
      return {
        account: String(row.account),
        model: String(row.model),
        modelName: String(row.modelName),
        effort,
        ...(supportedEfforts !== undefined ? { supportedEfforts } : {}),
      };
    }
  }

  private bind(session: string, selection: Binding) {
    const encodedSupported =
      selection.supportedEfforts !== undefined ? JSON.stringify(selection.supportedEfforts) : null;
    this.db
      .prepare(
        'INSERT OR REPLACE INTO bindings(session, account, model, modelName, effort, supportedEfforts) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        session,
        selection.account,
        selection.model,
        selection.modelName,
        selection.effort,
        encodedSupported,
      );
  }

  private create(tree: string, selection?: Binding): string {
    const session = randomUUID();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`INSERT INTO sessions(id, tree, visited)
        SELECT ?, ?, COALESCE(MAX(visited), 0) + 1 FROM sessions WHERE tree = ?`).run(session, tree, tree);
      if (selection) this.bind(session, selection);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return session;
  }

  private page(session: string, before = Number.MAX_SAFE_INTEGER): Page {
    const rows = this.db.prepare(`SELECT id, run, seq, role, text, status, name AS model, attachments
      FROM messages LEFT JOIN run_models USING(run)
      WHERE session = ? AND id < ? ORDER BY id DESC LIMIT ?`).all(session, before, PAGE_SIZE + 1);
    const messages: Message[] = rows.slice(0, PAGE_SIZE).reverse().map((row): Message => {
      let parsedAttachments: TuiAttachmentMeta[] | undefined;
      if (typeof row.attachments === 'string' && row.attachments.trim()) {
        try {
          const parsed = JSON.parse(row.attachments);
          if (Array.isArray(parsed) && parsed.length > 0) {
            parsedAttachments = parsed as TuiAttachmentMeta[];
          }
        } catch {
          // ignore malformed metadata
        }
      }
      return {
        id: Number(row.id),
        run: String(row.run),
        seq: Number(row.seq),
        role: row.role === 'user' ? 'user' : 'assistant',
        text: String(row.text),
        status: row.status as Status,
        model: row.model != null ? String(row.model) : null,
        ...(parsedAttachments ? { attachments: parsedAttachments } : {}),
      };
    });
    const toolsByMsg = new Map<number, ToolCallRecord[]>();
    if (messages.length > 0) {
      const ids = messages.map((m) => m.id);
      const placeholders = ids.map(() => '?').join(',');
      const toolRows = this.db.prepare(
        `SELECT message_id, call_id, name, summary, status, output, truncated, started_at, duration_ms
         FROM tool_calls WHERE message_id IN (${placeholders}) ORDER BY id ASC`,
      ).all(...ids);
      for (const row of toolRows) {
        const msgId = Number(row.message_id);
        const list = toolsByMsg.get(msgId) ?? [];
        list.push({
          callId: String(row.call_id),
          name: String(row.name),
          summary: String(row.summary ?? ''),
          status: (row.status === 'running' || row.status === 'done' || row.status === 'error')
            ? row.status
            : 'done',
          ...(row.output ? { output: String(row.output) } : {}),
          ...(row.truncated ? { truncated: true } : {}),
          startedAt: Number(row.started_at),
          ...(row.duration_ms != null ? { durationMs: Number(row.duration_ms) } : {}),
        });
        toolsByMsg.set(msgId, list);
      }
    }
    // A storage failure can prevent even the terminal update from being saved.
    // Report the same interruption on a reattach as on a full runtime restart.
    for (const message of messages) {
      const tools = toolsByMsg.get(message.id);
      if (tools && tools.length > 0) message.tools = tools;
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
      type: 'state', worktree: pane.label, active: pane.session, theme: this.theme,
      ...this.binding(pane.session), ...(accepted && { accepted }),
      sessions: rows.map(row => ({
        id: String(row.id), title: String(row.title ?? 'New session'), busy: this.runs.has(String(row.id)),
      })),
      ...this.page(pane.session),
    });
  }

  setTheme(rawName: unknown): boolean {
    const name = THEMES.find((item) => item === rawName);
    if (!name) return false;
    this.db.prepare("INSERT OR REPLACE INTO preferences(key, value) VALUES ('theme', ?)").run(name);
    this.theme = name;
    for (const target of this.panes.values()) target.emit({ type: 'theme', name });
    return true;
  }

  hydrateBindingEfforts(
    client: string,
    payload: {
      session: string;
      account: string;
      model: string;
      nextModel?: string;
      modelName?: string;
      effort?: Effort;
      supportedEfforts: string[];
      defaultEffort?: string;
    },
  ): void {
    const pane = this.panes.get(client);
    if (!pane || pane.session !== payload.session) return;
    if (this.runs.has(payload.session)) return;
    const supportedEfforts = parseSupportedEfforts(payload.supportedEfforts);
    if (supportedEfforts === undefined) return;
    const defaultEffort = parseEffortToken(payload.defaultEffort);
    try {
      const previous = this.binding(payload.session);
      if (
        !previous ||
        previous.account !== payload.account ||
        previous.model !== payload.model ||
        previous.supportedEfforts !== undefined
      ) {
        return;
      }
      const requestedEffort = parseEffortToken(payload.effort);
      let effort: Effort;
      if (supportedEfforts.length === 0) {
        effort = '';
      } else if (requestedEffort && supportedEfforts.includes(requestedEffort)) {
        effort = requestedEffort;
      } else if (previous.effort && supportedEfforts.includes(previous.effort)) {
        effort = previous.effort;
      } else if (defaultEffort && supportedEfforts.includes(defaultEffort)) {
        effort = defaultEffort;
      } else {
        effort = supportedEfforts[0]!;
      }
      const nextModel = payload.nextModel?.trim() || previous.model;
      const nextModelName = payload.modelName?.trim() || previous.modelName;
      this.bind(payload.session, {
        ...previous,
        model: nextModel,
        modelName: nextModelName,
        effort,
        supportedEfforts,
      });
      this.snapshot(pane);
    } catch {
      // Best-effort hydration for legacy bindings; ignore storage errors.
    }
  }

  importSession(
    client: string,
    payload: {
      id: string;
      title?: string;
      binding?: Binding;
      messages?: Array<{ role: 'user' | 'assistant'; text: string; created?: number }>;
    },
  ): void {
    const pane = this.panes.get(client);
    if (!pane) return;
    const { id, title, binding, messages } = payload;
    if (!id) return;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const existing = this.db.prepare('SELECT id FROM sessions WHERE id = ?').get(id);
        if (!existing) {
          this.db
            .prepare(
              `INSERT INTO sessions(id, tree, title, visited)
               SELECT ?, ?, ?, COALESCE(MAX(visited), 0) + 1 FROM sessions WHERE tree = ?`,
            )
            .run(id, pane.tree, title ? title.slice(0, 72) : null, pane.tree);
          if (binding) this.bind(id, binding);
          if (messages && messages.length > 0) {
            const insertMsg = this.db.prepare(
              `INSERT INTO messages(session, run, role, text, status, created, attachments)
               VALUES (?, ?, ?, ?, 'complete', ?, NULL)`,
            );
            const runId = randomUUID();
            const now = Date.now();
            for (const m of messages) {
              if (!m.text) continue;
              insertMsg.run(id, runId, m.role, m.text, m.created || now);
            }
          }
        } else {
          this.db
            .prepare(
              `UPDATE sessions SET visited = COALESCE((SELECT MAX(visited) + 1 FROM sessions WHERE tree = ?), 1)
               WHERE tree = ? AND id = ?`,
            )
            .run(pane.tree, pane.tree, id);
          if (binding && !this.runs.has(id)) {
            this.bind(id, binding);
          }
        }
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
      pane.session = id;
      this.snapshot(pane);
    } catch {
      pane.emit({ type: 'error', message: 'Failed to open session in TUI.' });
    }
  }

  dispatch(client: string, input: unknown): void {
    const pane = this.panes.get(client);
    if (!pane) return;
    const reject = (message: string) => pane.emit({ type: 'error', message });
    if (!input || typeof input !== 'object') return reject('Invalid command');
    const cmd = input as Record<string, unknown>;
    try {
      if (cmd.type === 'theme') {
        if (!this.setTheme(cmd.name)) return reject('Unknown theme');
        return;
      }
      if (cmd.type === 'new' || cmd.type === 'demo') {
        pane.session = this.create(pane.tree, cmd.type === 'new' ? this.binding(pane.session) : undefined);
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
      if (cmd.type === 'select') {
        const {
          account,
          model,
          name,
          effort: rawEffort,
          supportedEfforts: rawSupported,
          defaultEffort: rawDefaultEffort,
        } = cmd;
        if (typeof account !== 'string' || !account || typeof model !== 'string' || !model ||
            typeof name !== 'string' || !name) return reject('Choose a model from /models');
        const supportedEfforts = parseSupportedEfforts(rawSupported);
        const defaultEffort = parseEffortToken(rawDefaultEffort);
        const previous = this.binding(session);
        let effort: Effort;

        if (supportedEfforts !== undefined) {
          if (supportedEfforts.length === 0) {
            if (rawEffort !== undefined && rawEffort !== '') {
              return reject('This model does not support reasoning effort');
            }
            effort = '';
          } else {
            if (rawEffort !== undefined && rawEffort !== '') {
              const parsed = parseEffortToken(rawEffort);
              if (!parsed || !supportedEfforts.includes(parsed)) {
                return reject(`Choose effort: ${supportedEfforts.join(', ')}`);
              }
              effort = parsed;
            } else if (
              previous &&
              previous.account === account &&
              previous.effort &&
              supportedEfforts.includes(previous.effort)
            ) {
              effort = previous.effort;
            } else if (defaultEffort && supportedEfforts.includes(defaultEffort)) {
              effort = defaultEffort;
            } else {
              effort = supportedEfforts[0]!;
            }
          }
        } else {
          if (rawEffort !== undefined && !parseLegacyEffort(rawEffort)) {
            return reject('Choose effort: low, medium, high, or xhigh');
          }
          effort =
            parseLegacyEffort(rawEffort) ??
            (previous && previous.account === account ? previous.effort : DEFAULT_EFFORT);
        }

        const selection: Binding = {
          account,
          model,
          modelName: name,
          effort,
          ...(supportedEfforts !== undefined ? { supportedEfforts } : {}),
        };
        // Keep the same session when switching between CLI providers so history stays unified;
        // still isolate distinct native OAuth accounts and unbound local demo transcripts.
        const switchingDistinctNativeAccount =
          previous &&
          previous.account !== account &&
          (!previous.account.startsWith('cli:') || !account.startsWith('cli:'));
        if (
          switchingDistinctNativeAccount ||
          (!previous && this.db.prepare('SELECT 1 FROM messages WHERE session = ? LIMIT 1').get(session))
        ) {
          pane.session = this.create(pane.tree, selection);
        } else {
          if (this.runs.has(session)) return reject('Stop the reply before changing models');
          this.bind(session, selection);
        }
        return this.snapshot(pane);
      }
      if (cmd.type === 'effort') {
        const previous = this.binding(session);
        if (!previous) return reject('Choose a provider first with /provider');
        const token = parseEffortToken(cmd.effort);
        if (previous.supportedEfforts !== undefined) {
          if (previous.supportedEfforts.length === 0) {
            return reject('This model does not support reasoning effort');
          }
          if (!token || !previous.supportedEfforts.includes(token)) {
            return reject(`Choose effort: ${previous.supportedEfforts.join(', ')}`);
          }
        } else if (!token || !parseLegacyEffort(token)) {
          return reject('Choose effort: low, medium, high, or xhigh');
        }
        if (this.runs.has(session)) return reject('Stop the reply before changing effort');
        this.bind(session, { ...previous, effort: token });
        return this.snapshot(pane);
      }
      if (cmd.type === 'older' && typeof cmd.before === 'number' && Number.isSafeInteger(cmd.before) && cmd.before > 0) {
        return pane.emit({ type: 'older', session, ...this.page(session, cmd.before) });
      }
      if (cmd.type === 'cancel') {
        if (!this.runs.has(session)) return reject('Nothing running');
        return this.append(session, '', 'cancelled');
      }
      if (cmd.type !== 'send') return reject('Unknown command');
      if (this.runs.has(session)) return reject('A reply is already running');
      const attachments: TuiAttachmentMeta[] = [];
      if (Array.isArray(cmd.attachments)) {
        for (const item of cmd.attachments) {
          if (
            item &&
            typeof item === 'object' &&
            typeof (item as Record<string, unknown>).id === 'string' &&
            typeof (item as Record<string, unknown>).name === 'string' &&
            typeof (item as Record<string, unknown>).size === 'number' &&
            typeof (item as Record<string, unknown>).mime === 'string'
          ) {
            const rec = item as Record<string, unknown>;
            attachments.push({
              id: String(rec.id),
              name: String(rec.name),
              size: Number(rec.size),
              mime: String(rec.mime),
            });
          }
        }
      }
      if (
        typeof cmd.text !== 'string' ||
        (!cmd.text.trim() && attachments.length === 0) ||
        Buffer.byteLength(cmd.text) > MAX_PROMPT_BYTES ||
        cmd.text.includes('\0')
      ) {
        return reject('Enter a prompt of up to 16 KiB (or attach a file)');
      }
      const binding = this.binding(session);
      if (binding && !this.agent) return reject('ChatGPT is unavailable');
      if (!binding && /^\/inspect(?:\s|$)/.test(cmd.text.trim())) return reject('Choose a model first: /connect');
      this.start(pane, cmd.text, binding, attachments.length > 0 ? attachments : undefined);
    } catch {
      reject('Local session storage unavailable. Check disk space and try again.');
    }
  }

  private context(session: string): AgentTurn['input'] {
    // Send only complete turn pairs from this session. Never replay cancelled
    // prompts, partial replies or tool outputs on the next request.
    const history: AgentTurn['input'] = [];
    const pairs = this.db.prepare(`SELECT u.text AS question, a.text AS answer
      FROM messages a JOIN messages u ON u.id = a.id - 1 AND u.session = a.session AND u.run = a.run
      WHERE a.session = ? AND a.role = 'assistant' AND a.status = 'complete' AND u.role = 'user'
      ORDER BY a.id DESC LIMIT 12`).all(session);
    let remaining = 64 * 1024;
    for (const pair of pairs) {
      const question = String(pair.question), answer = String(pair.answer);
      remaining -= Buffer.byteLength(question) + Buffer.byteLength(answer);
      if (remaining < 0) break;
      history.unshift({ role: 'user', content: question }, { role: 'assistant', content: answer });
    }
    return history;
  }

  private start(pane: Pane, text: string, binding?: Binding, attachments?: TuiAttachmentMeta[]): void {
    const { session, tree } = pane;
    const input = binding ? this.context(session) : [];
    const run = randomUUID();
    const now = Date.now();
    const attachmentsJson = attachments && attachments.length > 0 ? JSON.stringify(attachments) : null;
    const fallbackTitle =
      text.trim().replace(/\s+/g, ' ') ||
      (attachments && attachments.length === 1
        ? attachments[0]!.name
        : attachments && attachments.length > 1
          ? `${attachments.length} files`
          : 'New session');
    let id: number;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const insert = this.db.prepare(`INSERT INTO messages(session, run, role, text, status, created, attachments)
        VALUES (?, ?, ?, ?, ?, ?, ?)`);
      insert.run(session, run, 'user', text, 'complete', now, attachmentsJson);
      id = Number(insert.run(session, run, 'assistant', '', 'streaming', now, null).lastInsertRowid);
      if (binding) this.db.prepare('INSERT INTO run_models(run, name) VALUES (?, ?)').run(run, binding.modelName);
      this.db.prepare(`UPDATE sessions SET title = substr(?, 1, 72) WHERE id = ? AND title IS NULL`)
        .run(fallbackTitle, session);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    const active: Run = { tree, id, runId: run, seq: 0, abort: new AbortController(), account: binding?.account };
    this.runs.set(session, active);
    this.activity(true);
    try {
      this.snapshot(pane, session);
    } catch (error) {
      this.append(session, '', 'interrupted');
      throw error;
    }
    if (binding) {
      input.push({ role: 'user', content: text });
      void this.respond(active, {
        session,
        tree,
        account: binding.account,
        model: binding.model,
        effort: binding.effort,
        input,
        ...(attachments ? { attachments } : {}),
        signal: active.abort.signal,
      });
      return;
    }

    // Explicit local demo; a failed provider request never falls back here.
    const parts = [
      'Simulated reply. ', `Saved your ${Array.from(text).length}-character prompt `,
      'in this local session. ', 'No model was called ', 'and no project files were changed.\n\n',
      'Try /new to start another session ', 'or /sessions to return to this one.',
    ];
    active.timer = setInterval(() => {
      const part = parts.shift()!;
      this.append(session, part, parts.length ? 'streaming' : 'complete');
    }, 180);
  }

  private async respond(run: Run, turn: AgentTurn): Promise<void> {
    const { session } = turn;
    const current = () => this.runs.get(session) === run && !turn.signal.aborted;
    try {
      await this.agent!(
        turn,
        text => {
          if (current() && text) this.append(session, text, 'streaming');
        },
        tool => {
          if (current()) this.recordTool(session, tool);
        },
        tasks => {
          if (current()) this.emitSubagents(session, tasks);
        },
      );
      if (current()) this.append(session, '', 'complete');
    } catch (error) {
      if (!current()) return;
      this.append(session, '', 'interrupted');
      const message = error instanceof AgentError ? error.message : 'ChatGPT connection interrupted. Try again.';
      for (const pane of this.panes.values()) {
        if (pane.session === session) pane.emit({ type: 'notice', message });
      }
    }
  }

  private recordTool(session: string, raw: ToolCallRecord): void {
    const run = this.runs.get(session);
    if (!run) return;
    const MAX_TOOL_OUTPUT = 2000;
    const rawOutput = raw.output ?? '';
    const truncated = Boolean(raw.truncated || rawOutput.length > MAX_TOOL_OUTPUT);
    const output = rawOutput.length > MAX_TOOL_OUTPUT ? rawOutput.slice(0, MAX_TOOL_OUTPUT) : rawOutput;
    const tool: ToolCallRecord = {
      callId: raw.callId,
      name: raw.name.slice(0, 120),
      summary: (raw.summary ?? '').slice(0, 300),
      status: raw.status,
      ...(output ? { output } : {}),
      ...(truncated ? { truncated: true } : {}),
      startedAt: raw.startedAt || Date.now(),
      ...(raw.durationMs != null ? { durationMs: raw.durationMs } : {}),
    };
    try {
      const existing = this.db
        .prepare('SELECT started_at, name, summary, output, truncated FROM tool_calls WHERE message_id = ? AND call_id = ?')
        .get(run.id, tool.callId) as
        | { started_at: number; name: string; summary: string; output: string; truncated: number }
        | undefined;
      const startedAt = existing ? Number(existing.started_at) : tool.startedAt;
      const name = tool.name || (existing ? String(existing.name) : 'tool');
      const summary = tool.summary || (existing ? String(existing.summary) : '');
      const finalOutput = output || (existing ? String(existing.output) : '');
      const finalTruncated = truncated || Boolean(existing?.truncated);
      const durationMs =
        tool.durationMs ?? (tool.status !== 'running' ? Math.max(0, Date.now() - startedAt) : undefined);

      this.db.prepare(`
        INSERT INTO tool_calls(message_id, call_id, name, summary, status, output, truncated, started_at, duration_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(message_id, call_id) DO UPDATE SET
          name = excluded.name,
          summary = CASE WHEN excluded.summary != '' THEN excluded.summary ELSE tool_calls.summary END,
          status = excluded.status,
          output = CASE WHEN excluded.output != '' THEN excluded.output ELSE tool_calls.output END,
          truncated = MAX(tool_calls.truncated, excluded.truncated),
          duration_ms = COALESCE(excluded.duration_ms, tool_calls.duration_ms)
      `).run(
        run.id,
        tool.callId,
        name,
        summary,
        tool.status,
        finalOutput,
        finalTruncated ? 1 : 0,
        startedAt,
        durationMs ?? null,
      );

      const merged: ToolCallRecord = {
        callId: tool.callId,
        name,
        summary,
        status: tool.status,
        ...(finalOutput ? { output: finalOutput } : {}),
        ...(finalTruncated ? { truncated: true } : {}),
        startedAt,
        ...(durationMs != null ? { durationMs } : {}),
      };
      for (const pane of this.panes.values()) {
        if (pane.tree === run.tree) {
          pane.emit({ type: 'tool', session, id: run.id, run: run.runId, tool: merged });
        }
      }
    } catch {
      // Never fail a turn because of a tool log persistence issue.
    }
  }

  private emitSubagents(session: string, tasks: TuiSubagentRecord[]): void {
    const run = this.runs.get(session);
    if (!run) return;
    for (const pane of this.panes.values()) {
      if (pane.tree === run.tree) {
        pane.emit({ type: 'subagents', session, run: run.runId, tasks });
      }
    }
  }

  private append(session: string, text: string, status: Status): void {
    const run = this.runs.get(session)!;
    const seq = ++run.seq;
    try {
      this.db.prepare('UPDATE messages SET text = text || ?, status = ?, seq = ? WHERE id = ?')
        .run(text, status, seq, run.id);
      if (status !== 'streaming') {
        const finalToolStatus = status === 'complete' ? 'done' : 'error';
        this.db.prepare("UPDATE tool_calls SET status = ? WHERE message_id = ? AND status = 'running'")
          .run(finalToolStatus, run.id);
      }
    } catch {
      // Stop generating even when storage has failed. Recovery also marks any
      // unfinished rows on the next launch; it never replays the user prompt.
      text = '';
      status = 'interrupted';
    }
    if (status !== 'streaming') {
      clearInterval(run.timer);
      this.runs.delete(session);
      run.abort.abort();
      this.activity(this.runs.size > 0);
    }
    for (const pane of this.panes.values()) {
      if (pane.tree === run.tree) pane.emit({ type: 'delta', session, id: run.id, run: run.runId, seq, text, status });
    }
  }
}
