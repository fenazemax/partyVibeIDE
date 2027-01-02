import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AgentEvent,
  AgentType,
  HelperStatus,
  ProviderSessionBinding,
  SessionKind,
  SessionMode,
  UnifiedSessionRecord,
} from '@partyvibe/shared';
import type { AgentSessionStore } from './agent-manager';
import type { CliAgentType, PersistedAgentSession } from './store';

const VALID_CLI_AGENTS = new Set<string>(['agy', 'claude', 'codex', 'opencode', 'kimi', 'grok']);
const VALID_MODES = new Set<string>(['chat', 'tui', 'pty']);

function normalizeLegacyAgentType(value: unknown): AgentType | null {
  const mapped = value === 'cursor' ? 'grok' : value;
  if (mapped === 'pty') return 'pty';
  return typeof mapped === 'string' && VALID_CLI_AGENTS.has(mapped) ? (mapped as AgentType) : null;
}

function isCliAgent(value: unknown): value is CliAgentType {
  return typeof value === 'string' && VALID_CLI_AGENTS.has(value);
}

function isValidAgentType(value: unknown): value is AgentType {
  return value === 'pty' || isCliAgent(value);
}

export interface LegacyWorktreePrefsInput {
  chatAgent?: AgentType;
  tuiAgent?: AgentType;
  ptyAgent?: AgentType;
}

function normalizeMode(value: unknown): SessionMode {
  return typeof value === 'string' && VALID_MODES.has(value) ? (value as SessionMode) : 'chat';
}

function makeEventId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface LegacyRendererSessionInput {
  id: string;
  worktreeId: string;
  title: string;
  agentType: AgentType;
  threadId?: string;
  privateChat?: boolean;
  mode?: SessionMode;
  createdAt?: number;
  updatedAt?: number;
}

export interface HandoffSessionOptions {
  sourceSessionId: string;
  targetMode: SessionMode;
  targetAgentType?: AgentType;
  terminalContextText?: string;
  forceNew?: boolean;
  hasActiveProcess?: boolean;
}

export interface HandoffSessionResult {
  session: UnifiedSessionRecord;
  events: AgentEvent[];
  reused: boolean;
  switchedInPlace: boolean;
}

interface RawSessionRow {
  id: string;
  worktree_id: string;
  mode: string;
  title: string;
  agent_type: string;
  model: string | null;
  effort: string | null;
  thread_id: string;
  private_chat: number;
  session_kind: string | null;
  helper_status: string | null;
  helper_summary: string | null;
  workflow_run_id: string | null;
  workflow_step_id: string | null;
  handoff_group_id: string;
  parent_session_id: string | null;
  handoff_source_mode: string | null;
  handoff_source_title: string | null;
  handoff_at: number | null;
  created_at: number;
  updated_at: number;
}

function mapSessionRow(row: RawSessionRow): UnifiedSessionRecord {
  return {
    id: String(row.id),
    worktreeId: String(row.worktree_id),
    mode: normalizeMode(row.mode),
    title: String(row.title),
    agentType: normalizeLegacyAgentType(row.agent_type) ?? 'claude',
    ...(row.model ? { model: String(row.model) } : {}),
    ...(typeof row.effort === 'string' && row.effort.trim()
      ? { effort: row.effort.trim() }
      : {}),
    threadId: String(row.thread_id),
    ...(row.private_chat ? { privateChat: true } : {}),
    ...(row.session_kind === 'helper' ? { sessionKind: 'helper' as SessionKind } : {}),
    ...(row.helper_status === 'running' ||
    row.helper_status === 'completed' ||
    row.helper_status === 'failed' ||
    row.helper_status === 'blocked' ||
    row.helper_status === 'closed'
      ? { helperStatus: row.helper_status as HelperStatus }
      : {}),
    ...(row.helper_summary != null ? { helperSummary: String(row.helper_summary) } : {}),
    ...(row.workflow_run_id != null ? { workflowRunId: String(row.workflow_run_id) } : {}),
    ...(row.workflow_step_id != null ? { workflowStepId: String(row.workflow_step_id) } : {}),
    handoffGroupId: String(row.handoff_group_id),
    parentSessionId: row.parent_session_id ? String(row.parent_session_id) : null,
    handoffSourceMode: row.handoff_source_mode ? normalizeMode(row.handoff_source_mode) : null,
    handoffSourceTitle: row.handoff_source_title ? String(row.handoff_source_title) : null,
    handoffAt: row.handoff_at != null ? Number(row.handoff_at) : null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export class UnifiedSessionStore implements AgentSessionStore {
  private readonly db: DatabaseSync;

  constructor(filePath: string) {
    if (filePath !== ':memory:') {
      mkdirSync(dirname(filePath), { recursive: true });
    }
    this.db = new DatabaseSync(filePath);
    try {
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          worktree_id TEXT NOT NULL,
          mode TEXT NOT NULL CHECK(mode IN ('chat', 'tui', 'pty')),
          title TEXT NOT NULL,
          agent_type TEXT NOT NULL,
          model TEXT,
          effort TEXT,
          thread_id TEXT NOT NULL,
          private_chat INTEGER NOT NULL DEFAULT 0,
          session_kind TEXT DEFAULT 'normal',
          helper_status TEXT,
          helper_summary TEXT,
          workflow_run_id TEXT,
          workflow_step_id TEXT,
          handoff_group_id TEXT NOT NULL,
          parent_session_id TEXT,
          handoff_source_mode TEXT,
          handoff_source_title TEXT,
          handoff_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS idx_sessions_worktree ON sessions(worktree_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_sessions_handoff_group ON sessions(handoff_group_id, mode);

        CREATE TABLE IF NOT EXISTS session_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          event_id TEXT NOT NULL,
          message_id TEXT,
          event_type TEXT NOT NULL,
          payload TEXT NOT NULL,
          created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS idx_session_events_session ON session_events(session_id, id ASC);
        CREATE INDEX IF NOT EXISTS idx_session_events_msg ON session_events(session_id, event_type, message_id);

        CREATE TABLE IF NOT EXISTS provider_sessions (
          session_id TEXT NOT NULL,
          agent_type TEXT NOT NULL,
          provider_session_id TEXT NOT NULL,
          cwd TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (session_id, agent_type)
        ) STRICT;

        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        ) STRICT;
      `);
      const cols = this.db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>;
      const colNames = new Set(cols.map((c) => c.name));
      if (!colNames.has('session_kind')) {
        this.db.exec("ALTER TABLE sessions ADD COLUMN session_kind TEXT DEFAULT 'normal'");
      }
      if (!colNames.has('helper_status')) {
        this.db.exec('ALTER TABLE sessions ADD COLUMN helper_status TEXT');
      }
      if (!colNames.has('helper_summary')) {
        this.db.exec('ALTER TABLE sessions ADD COLUMN helper_summary TEXT');
      }
      if (!colNames.has('workflow_run_id')) {
        this.db.exec('ALTER TABLE sessions ADD COLUMN workflow_run_id TEXT');
      }
      if (!colNames.has('workflow_step_id')) {
        this.db.exec('ALTER TABLE sessions ADD COLUMN workflow_step_id TEXT');
      }
      // Migrate legacy Cursor CLI sessions and bindings to Grok CLI.
      this.db.exec(`
        UPDATE sessions SET agent_type = 'grok' WHERE agent_type = 'cursor';
        UPDATE OR IGNORE provider_sessions SET agent_type = 'grok' WHERE agent_type = 'cursor';
        DELETE FROM provider_sessions WHERE agent_type = 'cursor';
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      | { value?: unknown }
      | undefined;
    return row?.value != null ? String(row.value) : null;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run(key, value);
  }

  listSessions(worktreeId?: string): UnifiedSessionRecord[] {
    const rows = worktreeId
      ? (this.db
          .prepare('SELECT * FROM sessions WHERE worktree_id = ? ORDER BY updated_at DESC, created_at DESC')
          .all(worktreeId) as unknown as RawSessionRow[])
      : (this.db
          .prepare('SELECT * FROM sessions ORDER BY updated_at DESC, created_at DESC')
          .all() as unknown as RawSessionRow[]);
    return rows.map(mapSessionRow);
  }

  getSession(sessionId: string): UnifiedSessionRecord | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as
      | RawSessionRow
      | undefined;
    return row ? mapSessionRow(row) : null;
  }

  upsertSession(session: UnifiedSessionRecord): UnifiedSessionRecord {
    const now = Date.now();
    const record: UnifiedSessionRecord = {
      ...session,
      mode: normalizeMode(session.mode),
      title: session.title || 'Новая сессия',
      threadId: session.threadId || randomUUID(),
      handoffGroupId: session.handoffGroupId || session.id,
      createdAt: session.createdAt || now,
      updatedAt: session.updatedAt || now,
    };
    this.db
      .prepare(
        `INSERT INTO sessions(
          id, worktree_id, mode, title, agent_type, model, effort, thread_id,
          private_chat, session_kind, helper_status, helper_summary,
          workflow_run_id, workflow_step_id,
          handoff_group_id, parent_session_id, handoff_source_mode,
          handoff_source_title, handoff_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          worktree_id = excluded.worktree_id,
          mode = excluded.mode,
          title = excluded.title,
          agent_type = excluded.agent_type,
          model = excluded.model,
          effort = excluded.effort,
          thread_id = excluded.thread_id,
          private_chat = excluded.private_chat,
          session_kind = excluded.session_kind,
          helper_status = excluded.helper_status,
          helper_summary = excluded.helper_summary,
          workflow_run_id = excluded.workflow_run_id,
          workflow_step_id = excluded.workflow_step_id,
          handoff_group_id = excluded.handoff_group_id,
          parent_session_id = excluded.parent_session_id,
          handoff_source_mode = excluded.handoff_source_mode,
          handoff_source_title = excluded.handoff_source_title,
          handoff_at = excluded.handoff_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        record.worktreeId,
        record.mode,
        record.title,
        record.agentType,
        record.model ?? null,
        record.effort ?? null,
        record.threadId,
        record.privateChat ? 1 : 0,
        record.sessionKind ?? 'normal',
        record.helperStatus ?? null,
        record.helperSummary ?? null,
        record.workflowRunId ?? null,
        record.workflowStepId ?? null,
        record.handoffGroupId,
        record.parentSessionId ?? null,
        record.handoffSourceMode ?? null,
        record.handoffSourceTitle ?? null,
        record.handoffAt ?? null,
        record.createdAt,
        record.updatedAt,
      );
    return record;
  }

  updateSession(
    sessionId: string,
    patch: Partial<
      Pick<
        UnifiedSessionRecord,
        | 'title'
        | 'mode'
        | 'agentType'
        | 'model'
        | 'effort'
        | 'privateChat'
        | 'sessionKind'
        | 'helperStatus'
        | 'helperSummary'
        | 'updatedAt'
      >
    >,
  ): UnifiedSessionRecord | null {
    const existing = this.getSession(sessionId);
    if (!existing) return null;
    const next: UnifiedSessionRecord = {
      ...existing,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.mode !== undefined ? { mode: normalizeMode(patch.mode) } : {}),
      ...(patch.agentType !== undefined ? { agentType: patch.agentType } : {}),
      ...(patch.model !== undefined ? { model: patch.model } : {}),
      ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
      ...(patch.privateChat !== undefined ? { privateChat: patch.privateChat } : {}),
      ...(patch.sessionKind !== undefined ? { sessionKind: patch.sessionKind } : {}),
      ...(patch.helperStatus !== undefined ? { helperStatus: patch.helperStatus } : {}),
      ...(patch.helperSummary !== undefined ? { helperSummary: patch.helperSummary } : {}),
      updatedAt: patch.updatedAt ?? Date.now(),
    };
    return this.upsertSession(next);
  }

  deleteSession(sessionId: string): boolean {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Promote direct children to root sessions so deleting a parent never orphans or hides them.
      this.db
        .prepare('UPDATE sessions SET parent_session_id = NULL WHERE parent_session_id = ?')
        .run(sessionId);
      this.db.prepare('DELETE FROM provider_sessions WHERE session_id = ?').run(sessionId);
      const res = this.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
      this.db.exec('COMMIT');
      return Number(res.changes) > 0;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  getSessionEvents(sessionId: string, limit = 400): AgentEvent[] {
    const rows = this.db
      .prepare(
        `SELECT payload FROM (
          SELECT id, payload FROM session_events WHERE session_id = ? ORDER BY id DESC LIMIT ?
        ) ORDER BY id ASC`,
      )
      .all(sessionId, limit) as Array<{ payload: string }>;
    const out: AgentEvent[] = [];
    for (const row of rows) {
      try {
        out.push(JSON.parse(row.payload) as AgentEvent);
      } catch {
        // ignore corrupted row
      }
    }
    return out;
  }

  countSessionEvents(sessionId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM session_events WHERE session_id = ?')
      .get(sessionId) as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  appendEvent(sessionId: string, event: AgentEvent): void {
    // Only persist if the session row exists (foreign key constraint).
    const exists = this.db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(sessionId);
    if (!exists) return;

    // Skip ephemeral status/pty_chunk noise in SQLite transcript.
    if (event.type === 'status' || event.type === 'pty_chunk') return;

    // Coalesce streaming deltas for assistant_text / thinking into a single row per messageId.
    if ((event.type === 'assistant_text' || event.type === 'thinking') && event.messageId) {
      const prev = this.db
        .prepare(
          'SELECT id, payload FROM session_events WHERE session_id = ? AND event_type = ? AND message_id = ? ORDER BY id DESC LIMIT 1',
        )
        .get(sessionId, event.type, event.messageId) as { id: number; payload: string } | undefined;
      if (prev) {
        try {
          const parsed = JSON.parse(prev.payload) as Extract<
            AgentEvent,
            { type: 'assistant_text' | 'thinking' }
          >;
          const merged = {
            ...parsed,
            ...event,
            delta: (parsed.delta ?? '') + (event.delta ?? ''),
          };
          this.db
            .prepare('UPDATE session_events SET payload = ?, created_at = ? WHERE id = ?')
            .run(JSON.stringify(merged), event.ts || Date.now(), prev.id);
          this.db
            .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
            .run(event.ts || Date.now(), sessionId);
          return;
        } catch {
          // fall through to insert
        }
      }
    }

    const messageId =
      'messageId' in event && typeof event.messageId === 'string' ? event.messageId : null;
    this.db
      .prepare(
        `INSERT INTO session_events(session_id, event_id, message_id, event_type, payload, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sessionId,
        event.id || makeEventId(),
        messageId,
        event.type,
        JSON.stringify(event),
        event.ts || Date.now(),
      );
    this.db
      .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
      .run(event.ts || Date.now(), sessionId);

    // Auto-title session from first user message if still default.
    if (event.type === 'user_message' && event.text.trim()) {
      const title = event.text.trim().replace(/\s+/g, ' ').slice(0, 72);
      this.db
        .prepare(
          "UPDATE sessions SET title = ? WHERE id = ? AND (title = 'Новая сессия' OR title = 'New session' OR title = '')",
        )
        .run(title, sessionId);
    }
  }

  private replaceSessionEventsUnwrapped(sessionId: string, events: AgentEvent[]): void {
    this.db.prepare('DELETE FROM session_events WHERE session_id = ?').run(sessionId);
    const insert = this.db.prepare(
      `INSERT INTO session_events(session_id, event_id, message_id, event_type, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const ev of events) {
      if (ev.type === 'status' || ev.type === 'pty_chunk') continue;
      const messageId =
        'messageId' in ev && typeof ev.messageId === 'string' ? ev.messageId : null;
      insert.run(
        sessionId,
        ev.id || makeEventId(),
        messageId,
        ev.type,
        JSON.stringify(ev),
        ev.ts || Date.now(),
      );
    }
  }

  replaceSessionEvents(sessionId: string, events: AgentEvent[]): void {
    const exists = this.db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(sessionId);
    if (!exists) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.replaceSessionEventsUnwrapped(sessionId, events);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  getConversationTurns(
    sessionId: string,
    maxTurns = 12,
  ): Array<{ role: 'user' | 'assistant'; text: string }> {
    const events = this.getSessionEvents(sessionId, 400);
    const turns: Array<{ role: 'user' | 'assistant'; text: string }> = [];
    for (const ev of events) {
      if (ev.type === 'user_message') {
        const text = ev.text.trim();
        if (text) turns.push({ role: 'user', text });
      } else if (ev.type === 'assistant_text') {
        const text = ev.delta.trim();
        if (!text) continue;
        const prev = turns[turns.length - 1];
        if (prev && prev.role === 'assistant') {
          prev.text = `${prev.text}\n${text}`;
        } else {
          turns.push({ role: 'assistant', text });
        }
      } else if (ev.type === 'handoff_marker' && ev.note?.trim()) {
        turns.push({ role: 'user', text: ev.note.trim() });
      }
    }
    return turns.slice(-maxTurns);
  }

  // --- Provider session bindings (implements AgentSessionStore) ---

  getAgentSession(
    agentType: CliAgentType,
    chatId: string,
    cwd?: string,
  ): { sessionId: string; cwd: string } | null {
    const row = this.db
      .prepare(
        'SELECT provider_session_id, cwd FROM provider_sessions WHERE session_id = ? AND agent_type = ?',
      )
      .get(chatId, agentType) as { provider_session_id: string; cwd: string } | undefined;
    if (!row) return null;
    if (cwd && row.cwd && row.cwd.toLowerCase() !== cwd.toLowerCase()) return null;
    return { sessionId: String(row.provider_session_id), cwd: String(row.cwd) };
  }

  setAgentSession(
    agentType: CliAgentType,
    chatId: string,
    sessionId: string,
    cwd: string,
  ): void {
    if (!sessionId.trim()) return;
    this.db
      .prepare(
        `INSERT INTO provider_sessions(session_id, agent_type, provider_session_id, cwd, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(session_id, agent_type) DO UPDATE SET
           provider_session_id = excluded.provider_session_id,
           cwd = excluded.cwd,
           updated_at = excluded.updated_at`,
      )
      .run(chatId, agentType, sessionId.trim(), cwd, Date.now());
  }

  clearAgentSession(chatId: string, agentType?: CliAgentType): void {
    if (agentType) {
      this.db
        .prepare('DELETE FROM provider_sessions WHERE session_id = ? AND agent_type = ?')
        .run(chatId, agentType);
    } else {
      this.db.prepare('DELETE FROM provider_sessions WHERE session_id = ?').run(chatId);
    }
  }

  listProviderSessions(sessionId: string): ProviderSessionBinding[] {
    const rows = this.db
      .prepare(
        'SELECT session_id, agent_type, provider_session_id, cwd, updated_at FROM provider_sessions WHERE session_id = ?',
      )
      .all(sessionId) as Array<{
      session_id: string;
      agent_type: string;
      provider_session_id: string;
      cwd: string;
      updated_at: number;
    }>;
    return rows
      .filter((r) => isCliAgent(r.agent_type))
      .map((r) => ({
        sessionId: String(r.session_id),
        agentType: r.agent_type as CliAgentType,
        providerSessionId: String(r.provider_session_id),
        cwd: String(r.cwd),
        updatedAt: Number(r.updated_at),
      }));
  }

  // --- Handoff (Typed sessions + Fork/Snapshot) ---

  findLinkedSession(
    sessionId: string,
    targetMode: SessionMode,
    targetAgentType?: AgentType,
  ): UnifiedSessionRecord | null {
    const source = this.getSession(sessionId);
    if (!source) return null;
    if (source.mode === targetMode && (!targetAgentType || source.agentType === targetAgentType)) {
      return source;
    }
    const row = targetAgentType
      ? (this.db
          .prepare(
            `SELECT * FROM sessions
             WHERE worktree_id = ? AND handoff_group_id = ? AND mode = ? AND agent_type = ?
             ORDER BY updated_at DESC LIMIT 1`,
          )
          .get(source.worktreeId, source.handoffGroupId, targetMode, targetAgentType) as
          | RawSessionRow
          | undefined)
      : (this.db
          .prepare(
            `SELECT * FROM sessions
             WHERE worktree_id = ? AND handoff_group_id = ? AND mode = ?
             ORDER BY updated_at DESC LIMIT 1`,
          )
          .get(source.worktreeId, source.handoffGroupId, targetMode) as RawSessionRow | undefined);
    return row ? mapSessionRow(row) : null;
  }

  handoffSession(opts: HandoffSessionOptions): HandoffSessionResult {
    const source = this.getSession(opts.sourceSessionId);
    if (!source) {
      throw new Error(`Session not found: ${opts.sourceSessionId}`);
    }
    const nextAgent: AgentType =
      opts.targetAgentType && !(opts.targetMode === 'tui' && opts.targetAgentType === 'pty')
        ? opts.targetAgentType
        : opts.targetMode === 'tui' && source.agentType === 'pty'
          ? 'agy'
          : source.agentType;

    if (source.mode === opts.targetMode && source.agentType === nextAgent && !opts.forceNew) {
      return {
        session: source,
        events: this.getSessionEvents(source.id),
        reused: true,
        switchedInPlace: false,
      };
    }

    // 1. Reuse already-linked session in the same handoff group ONLY when both mode and agentType match.
    // Never silently overwrite another session's agentType.
    if (!opts.forceNew) {
      const linked = this.findLinkedSession(source.id, opts.targetMode, nextAgent);
      if (linked) {
        const touched =
          this.updateSession(linked.id, {
            updatedAt: Date.now(),
          }) ?? linked;
        return {
          session: touched,
          events: this.getSessionEvents(touched.id),
          reused: true,
          switchedInPlace: false,
        };
      }
    }

    const sourceEvents = this.getSessionEvents(source.id);
    const providerBindings = this.listProviderSessions(source.id);
    const trimmedTerminalContext = opts.terminalContextText?.trim() ?? '';

    // 2. If source session is completely empty/untouched (no events, no provider bindings, no running process)
    // and keeps the same agentType, switch its mode in-place to avoid clutter.
    if (
      !opts.forceNew &&
      sourceEvents.length === 0 &&
      providerBindings.length === 0 &&
      !trimmedTerminalContext &&
      !opts.hasActiveProcess &&
      nextAgent === source.agentType
    ) {
      const updated = this.updateSession(source.id, {
        mode: opts.targetMode,
        agentType: nextAgent,
        updatedAt: Date.now(),
      })!;
      return {
        session: updated,
        events: [],
        reused: false,
        switchedInPlace: true,
      };
    }

    // 3. Create a forked handoff session with snapshot of events + copied provider session bindings.
    const now = Date.now();
    const newId = `sess_${randomUUID()}`;

    const forkedSession: UnifiedSessionRecord = {
      id: newId,
      worktreeId: source.worktreeId,
      mode: opts.targetMode,
      title: source.title,
      agentType: nextAgent,
      ...(source.model ? { model: source.model } : {}),
      ...(source.effort ? { effort: source.effort } : {}),
      threadId: randomUUID(),
      ...(source.privateChat ? { privateChat: true } : {}),
      handoffGroupId: source.handoffGroupId,
      parentSessionId: source.id,
      handoffSourceMode: source.mode,
      handoffSourceTitle: source.title,
      handoffAt: now,
      createdAt: now,
      updatedAt: now,
    };

    const markerEvent: AgentEvent = {
      id: makeEventId(),
      ts: now,
      type: 'handoff_marker',
      sourceMode: source.mode,
      sourceSessionId: source.id,
      sourceTitle: source.title,
      hasProviderSession: providerBindings.length > 0,
      ...(trimmedTerminalContext
        ? {
            note: `Контекст из терминала (${source.title}):\n${trimmedTerminalContext.slice(-4000)}`,
          }
        : {}),
    };

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.upsertSession(forkedSession);

      // Copy provider session bindings so target session immediately resumes the same provider session.
      const insertBinding = this.db.prepare(
        `INSERT OR REPLACE INTO provider_sessions(session_id, agent_type, provider_session_id, cwd, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (const binding of providerBindings) {
        insertBinding.run(
          newId,
          binding.agentType,
          binding.providerSessionId,
          binding.cwd,
          now,
        );
      }

      // Copy snapshot of messages + append handoff divider marker.
      const insertEvent = this.db.prepare(
        `INSERT INTO session_events(session_id, event_id, message_id, event_type, payload, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const ev of sourceEvents) {
        if (ev.type === 'status' || ev.type === 'pty_chunk') continue;
        const messageId =
          'messageId' in ev && typeof ev.messageId === 'string' ? ev.messageId : null;
        insertEvent.run(
          newId,
          ev.id || makeEventId(),
          messageId,
          ev.type,
          JSON.stringify(ev),
          ev.ts || now,
        );
      }
      insertEvent.run(
        newId,
        markerEvent.id,
        null,
        markerEvent.type,
        JSON.stringify(markerEvent),
        now,
      );

      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    return {
      session: forkedSession,
      events: [...sourceEvents, markerEvent],
      reused: false,
      switchedInPlace: false,
    };
  }

  // --- One-time migrations ---

  migrateFromLocalState(state: {
    agentSessions: Record<string, PersistedAgentSession>;
    openCodeSessions: Record<string, string>;
  }): void {
    if (this.getMeta('migrated_local_state_v1') === '1') return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const insert = this.db.prepare(
        `INSERT OR IGNORE INTO provider_sessions(session_id, agent_type, provider_session_id, cwd, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      const now = Date.now();
      for (const [key, entry] of Object.entries(state.agentSessions ?? {})) {
        const colonIdx = key.indexOf(':');
        if (colonIdx <= 0) continue;
        const chatId = key.slice(colonIdx + 1);
        if (!chatId || !isCliAgent(entry.agentType) || !entry.sessionId) continue;
        insert.run(chatId, entry.agentType, entry.sessionId, entry.cwd ?? '', entry.updatedAt || now);
      }
      for (const [chatId, openCodeSessionId] of Object.entries(state.openCodeSessions ?? {})) {
        if (!chatId || !openCodeSessionId) continue;
        insert.run(chatId, 'opencode', openCodeSessionId, '', now);
      }
      this.setMeta('migrated_local_state_v1', '1');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  migrateFromTuiSqlite(tuiSqlitePath: string): void {
    if (this.getMeta('migrated_tui_sqlite_v1') === '1') return;
    if (!existsSync(tuiSqlitePath)) {
      this.setMeta('migrated_tui_sqlite_v1', '1');
      return;
    }
    let tuiDb: DatabaseSync | null = null;
    try {
      tuiDb = new DatabaseSync(tuiSqlitePath, { readOnly: true });
      const sessions = tuiDb
        .prepare('SELECT id, tree, title, visited FROM sessions ORDER BY visited DESC')
        .all() as Array<{ id: string; tree: string; title: string | null; visited: number }>;

      const getBinding = tuiDb.prepare(
        'SELECT account, model, modelName, effort FROM bindings WHERE session = ?',
      );
      const getMessages = tuiDb.prepare(
        'SELECT id, role, text, status, created FROM messages WHERE session = ? ORDER BY id ASC',
      );

      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const s of sessions) {
          // Strip checkoutKey suffix `#ino:birthtime:...` to recover local worktreeId.
          const hashIdx = s.tree.indexOf('#');
          const worktreeId = hashIdx > 0 ? s.tree.slice(0, hashIdx) : s.tree;
          if (!worktreeId) continue;
          const binding = getBinding.get(s.id) as
            | { account: string; model: string; modelName: string; effort?: string }
            | undefined;
          const messages = getMessages.all(s.id) as Array<{
            id: number;
            role: string;
            text: string;
            status: string;
            created: number;
          }>;
          // Skip completely empty legacy TUI sessions to avoid polluting sidebar.
          if (messages.length === 0) continue;

          let agentType: AgentType = 'agy';
          if (binding?.account?.startsWith('cli:')) {
            const parsed = normalizeLegacyAgentType(binding.account.slice(4));
            if (parsed && parsed !== 'pty') agentType = parsed;
          }
          const createdAt = messages[0]?.created || Date.now();
          const updatedAt = messages[messages.length - 1]?.created || createdAt;
          const record: UnifiedSessionRecord = {
            id: String(s.id),
            worktreeId,
            mode: 'tui',
            title: String(s.title || 'TUI сессия'),
            agentType,
            ...(binding?.model && binding.model !== 'default' ? { model: String(binding.model) } : {}),
            ...(binding?.effort === 'low' ||
            binding?.effort === 'medium' ||
            binding?.effort === 'high' ||
            binding?.effort === 'xhigh'
              ? { effort: binding.effort }
              : {}),
            threadId: randomUUID(),
            handoffGroupId: String(s.id),
            createdAt,
            updatedAt,
          };
          if (!this.getSession(record.id)) {
            this.upsertSession(record);
            const events: AgentEvent[] = messages.map((m) =>
              m.role === 'user'
                ? {
                    id: `tui-mig-${m.id}`,
                    ts: Number(m.created) || createdAt,
                    type: 'user_message' as const,
                    text: String(m.text),
                  }
                : {
                    id: `tui-mig-${m.id}`,
                    ts: Number(m.created) || createdAt,
                    type: 'assistant_text' as const,
                    messageId: `tui-mig-msg-${m.id}`,
                    delta: String(m.text),
                    done: m.status === 'complete',
                  },
            );
            this.replaceSessionEventsUnwrapped(record.id, events);
          }
        }
        this.setMeta('migrated_tui_sqlite_v1', '1');
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    } catch {
      // Never block app startup if legacy TUI DB is locked or unreadable.
    } finally {
      try {
        tuiDb?.close();
      } catch {
        // ignore
      }
    }
  }

  migrateFromRendererLocalStorage(payload: {
    sessionsByWorktree: Record<string, LegacyRendererSessionInput[]>;
    chatEventsBySession: Record<string, AgentEvent[]>;
    worktreePrefsById?: Record<string, LegacyWorktreePrefsInput>;
    activeSessionIdByWorktree?: Record<string, string>;
  }): { importedSessions: number; reconciledSessions: number } {
    let importedSessions = 0;
    if (this.getMeta('migrated_renderer_localstorage_v1') !== '1') {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const [worktreeId, sessions] of Object.entries(payload.sessionsByWorktree ?? {})) {
          if (!Array.isArray(sessions)) continue;
          for (const s of sessions) {
            if (!s?.id || this.getSession(s.id)) continue;
            const now = Date.now();
            this.upsertSession({
              id: s.id,
              worktreeId: s.worktreeId || worktreeId,
              mode: normalizeMode(s.mode ?? 'chat'),
              title: s.title || 'Новая сессия',
              agentType: normalizeLegacyAgentType(s.agentType) ?? 'claude',
              threadId: s.threadId || randomUUID(),
              ...(s.privateChat ? { privateChat: true } : {}),
              handoffGroupId: s.id,
              createdAt: s.createdAt || now,
              updatedAt: s.updatedAt || now,
            });
            const events =
              payload.chatEventsBySession?.[s.id] ??
              payload.chatEventsBySession?.[`opencode:${s.id}`] ??
              [];
            if (events.length > 0) {
              this.replaceSessionEventsUnwrapped(s.id, events);
            }
            importedSessions++;
          }
        }
        this.setMeta('migrated_renderer_localstorage_v1', '1');
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }

    let reconciledSessions = 0;
    if (
      payload.worktreePrefsById !== undefined &&
      this.getMeta('reconciled_worktree_prefs_v1') !== '1'
    ) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const [worktreeId, pref] of Object.entries(payload.worktreePrefsById ?? {})) {
          if (!worktreeId || !pref) continue;
          const activeId = payload.activeSessionIdByWorktree?.[worktreeId];
          const activeCandidate = activeId ? this.getSession(activeId) : null;
          const target =
            activeCandidate && activeCandidate.worktreeId === worktreeId
              ? activeCandidate
              : this.listSessions(worktreeId)[0] ?? null;
          if (!target) continue;

          const normalizedTui = normalizeLegacyAgentType(pref.tuiAgent);
          const normalizedPty = normalizeLegacyAgentType(pref.ptyAgent);
          const normalizedChat = normalizeLegacyAgentType(pref.chatAgent);
          const preferredAgent =
            target.mode === 'tui'
              ? normalizedTui && normalizedTui !== 'pty'
                ? normalizedTui
                : null
              : target.mode === 'pty'
                ? normalizedPty
                : normalizedChat;

          if (preferredAgent && preferredAgent !== target.agentType) {
            this.updateSession(target.id, {
              agentType: preferredAgent,
              updatedAt: target.updatedAt,
            });
            reconciledSessions++;
          }
        }
        this.setMeta('reconciled_worktree_prefs_v1', '1');
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }

    return { importedSessions, reconciledSessions };
  }
}
