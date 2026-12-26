import { randomBytes } from 'node:crypto';
import {
  closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { ProjectRecord, WorktreeVisibility } from '@partyvibe/shared';

export interface PartyPersistedConfig {
  serverUrl: string;
  token: string | null;
  activeSpaceId: string | null;
}

export interface PersistedState {
  openCodeSessions: Record<string, string>;
  projects: ProjectRecord[];
  worktreeVisibility: Record<string, WorktreeVisibility>;
  preferredEditor: 'code' | 'cursor';
  party: PartyPersistedConfig;
}

const DEFAULT_STATE: PersistedState = {
  openCodeSessions: {},
  projects: [],
  worktreeVisibility: {},
  preferredEditor: 'code',
  party: {
    serverUrl: 'http://127.0.0.1:4780',
    token: null,
    activeSpaceId: null,
  },
};

function isRecord(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validState(state: PersistedState): boolean {
  const { projects, openCodeSessions, worktreeVisibility, preferredEditor, party } = state;
  return (
    Array.isArray(projects) &&
    projects.every(
      (p) => typeof p?.id === 'string' && typeof p.rootPath === 'string' && typeof p.name === 'string',
    ) &&
    isRecord(openCodeSessions) &&
    Object.values(openCodeSessions).every((id) => typeof id === 'string') &&
    isRecord(worktreeVisibility) &&
    Object.values(worktreeVisibility).every(
      (v) => v === 'party' || v === 'diff_only' || v === 'private',
    ) &&
    (preferredEditor === 'code' || preferredEditor === 'cursor') &&
    typeof party.serverUrl === 'string' &&
    (party.token === null || typeof party.token === 'string') &&
    (party.activeSpaceId === null || typeof party.activeSpaceId === 'string')
  );
}

export class LocalStateStore {
  private readonly filePath: string;
  private state: PersistedState;

  constructor(userDataDir: string) {
    this.filePath = join(userDataDir, 'partyvibe-state.json');
    this.state = this.load();
  }

  private load(): PersistedState {
    const defaults = structuredClone(DEFAULT_STATE);
    const file = lstatSync(this.filePath, { throwIfNoEntry: false });
    if (!file) return defaults;
    if (!file.isFile()) throw new Error(`Expected a regular state file at ${this.filePath}`);

    const bytes = readFileSync(this.filePath);
    let parsed: Partial<PersistedState>;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      // Parser diagnostics can include the saved token.
      throw new Error(`Invalid JSON in ${this.filePath}. Repair or move the file before restarting.`);
    }
    const invalid = `Invalid state in ${this.filePath}. Repair or move the file before restarting.`;
    if (
      !isRecord(parsed) ||
      !Object.keys(defaults).some((key) => Object.hasOwn(parsed, key)) ||
      (parsed.party !== undefined && !isRecord(parsed.party))
    ) {
      throw new Error(invalid);
    }

    // Default absent legacy fields, but never replace malformed data with defaults.
    const state = { ...defaults, ...parsed, party: { ...defaults.party, ...parsed.party } };
    if (!validState(state)) throw new Error(invalid);
    if (!state.party.serverUrl) state.party.serverUrl = defaults.party.serverUrl;
    return state;
  }

  private save(): void {
    const json = JSON.stringify(this.state, null, 2);
    mkdirSync(dirname(this.filePath), { recursive: true });
    const temp = `${this.filePath}.${randomBytes(8).toString('hex')}.tmp`;
    const fd = openSync(temp, 'wx', 0o600);
    try {
      try {
        writeFileSync(fd, json, 'utf8');
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, this.filePath);
    } catch (error) {
      try {
        unlinkSync(temp);
      } catch {
        // Preserve the original write/rename failure.
      }
      throw error;
    }
  }

  getState(): PersistedState {
    return this.state;
  }

  upsertProject(project: ProjectRecord): ProjectRecord[] {
    const idx = this.state.projects.findIndex(
      (p) => p.rootPath.toLowerCase() === project.rootPath.toLowerCase(),
    );
    if (idx >= 0) {
      // IPC returns this input object too; both IDs must match the existing session keys.
      project.id = this.state.projects[idx]!.id;
      this.state.projects[idx] = { ...this.state.projects[idx], ...project };
    } else {
      this.state.projects.push(project);
    }
    this.save();
    return this.state.projects;
  }

  removeProject(projectId: string): ProjectRecord[] {
    this.state.projects = this.state.projects.filter((p) => p.id !== projectId);
    this.save();
    return this.state.projects;
  }

  setWorktreeVisibility(worktreePath: string, visibility: WorktreeVisibility): void {
    this.state.worktreeVisibility[worktreePath.toLowerCase()] = visibility;
    this.save();
  }

  getWorktreeVisibility(worktreePath: string): WorktreeVisibility {
    return this.state.worktreeVisibility[worktreePath.toLowerCase()] ?? 'party';
  }

  setPreferredEditor(editor: 'code' | 'cursor'): void {
    this.state.preferredEditor = editor;
    this.save();
  }

  setOpenCodeSession(worktreeId: string, sessionID: string | null): void {
    if (sessionID) this.state.openCodeSessions[worktreeId] = sessionID;
    else delete this.state.openCodeSessions[worktreeId];
    this.save();
  }

  setPartyConfig(patch: Partial<PartyPersistedConfig>): PartyPersistedConfig {
    this.state.party = { ...this.state.party, ...patch };
    this.save();
    return this.state.party;
  }
}
