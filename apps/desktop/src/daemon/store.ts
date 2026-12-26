import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ProjectRecord, WorktreeVisibility } from '@partyvibe/shared';

export interface PersistedState {
  projects: ProjectRecord[];
  worktreeVisibility: Record<string, WorktreeVisibility>;
  preferredEditor: 'code' | 'cursor';
}

const DEFAULT_STATE: PersistedState = {
  projects: [],
  worktreeVisibility: {},
  preferredEditor: 'code',
};

export class LocalStateStore {
  private readonly filePath: string;
  private state: PersistedState;

  constructor(userDataDir: string) {
    this.filePath = join(userDataDir, 'partyvibe-state.json');
    this.state = this.load();
  }

  private load(): PersistedState {
    try {
      if (!existsSync(this.filePath)) return { ...DEFAULT_STATE };
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<PersistedState>;
      return {
        projects: Array.isArray(parsed.projects) ? parsed.projects : [],
        worktreeVisibility: parsed.worktreeVisibility ?? {},
        preferredEditor: parsed.preferredEditor === 'cursor' ? 'cursor' : 'code',
      };
    } catch {
      return { ...DEFAULT_STATE };
    }
  }

  private save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), 'utf8');
  }

  getState(): PersistedState {
    return this.state;
  }

  upsertProject(project: ProjectRecord): ProjectRecord[] {
    const idx = this.state.projects.findIndex(
      (p) => p.rootPath.toLowerCase() === project.rootPath.toLowerCase(),
    );
    if (idx >= 0) {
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
}
