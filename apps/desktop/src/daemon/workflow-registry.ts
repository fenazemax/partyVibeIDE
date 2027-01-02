import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import {
  makeWorkflowId,
  type ProjectRecord,
  type WorkflowDefinition,
  type WorkflowScope,
  type WorkflowSettings,
} from '@partyvibe/shared';
import { parseWorkflowSource } from './workflow-meta';

export interface WorkflowRegistryDeps {
  getProjects: () => ProjectRecord[];
  getSettings: () => WorkflowSettings;
  globalDir?: string;
  onChanged?: () => void;
}

export function getDefaultGlobalWorkflowsDir(): string {
  return join(homedir(), '.partyvibe', 'workflows');
}

export function getProjectWorkflowsDir(projectRoot: string): string {
  return join(projectRoot, '.partyvibe', 'workflows');
}

export class WorkflowRegistry {
  private readonly globalDir: string;
  private watcher: FSWatcher | null = null;
  private watchedKey = '';
  private definitions: WorkflowDefinition[] = [];
  private debounceTimer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: WorkflowRegistryDeps) {
    this.globalDir = resolve(deps.globalDir ?? getDefaultGlobalWorkflowsDir());
  }

  getGlobalDir(): string {
    return this.globalDir;
  }

  start(): void {
    this.refresh();
    this.syncWatchers();
  }

  stop(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      void this.watcher.close().catch(() => {});
      this.watcher = null;
      this.watchedKey = '';
    }
  }

  syncWatchers(): void {
    const targets: string[] = [this.globalDir];
    for (const project of this.deps.getProjects()) {
      const wfDir = getProjectWorkflowsDir(project.rootPath);
      const pvDir = join(project.rootPath, '.partyvibe');
      if (existsSync(wfDir)) {
        targets.push(wfDir);
      } else if (existsSync(pvDir)) {
        targets.push(pvDir);
      }
    }
    const existingTargets = targets.filter((t) => existsSync(t));
    const key = existingTargets.map((t) => resolve(t).toLowerCase()).sort().join('|');
    if (key === this.watchedKey) return;
    this.watchedKey = key;

    if (this.watcher) {
      void this.watcher.close().catch(() => {});
      this.watcher = null;
    }
    if (existingTargets.length === 0) return;

    this.watcher = chokidar.watch(existingTargets, {
      ignoreInitial: true,
      depth: 2,
      awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
    });

    const scheduleRefresh = () => {
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        this.refresh();
        this.deps.onChanged?.();
      }, 100);
    };

    this.watcher.on('add', scheduleRefresh);
    this.watcher.on('change', scheduleRefresh);
    this.watcher.on('unlink', scheduleRefresh);
    this.watcher.on('addDir', () => {
      this.syncWatchers();
      scheduleRefresh();
    });
    this.watcher.on('error', () => {
      // ignore fs watcher errors on removed dirs
    });
  }

  listWorkflows(projectId?: string): WorkflowDefinition[] {
    if (!projectId) return [...this.definitions];
    return this.definitions.filter(
      (wf) => wf.scope === 'global' || wf.projectId === projectId,
    );
  }

  resolveWorkflow(opts: {
    workflowId?: string;
    name?: string;
    scope?: WorkflowScope;
    projectId?: string;
  }): WorkflowDefinition | null {
    const list = this.refresh();
    if (opts.workflowId) {
      return list.find((w) => w.id === opts.workflowId) ?? null;
    }
    const name = opts.name?.trim();
    if (!name) return null;

    if (opts.scope === 'project') {
      return (
        list.find(
          (w) =>
            w.scope === 'project' &&
            w.name === name &&
            (!opts.projectId || w.projectId === opts.projectId),
        ) ?? null
      );
    }
    if (opts.scope === 'global') {
      return list.find((w) => w.scope === 'global' && w.name === name) ?? null;
    }

    // Default priority: project workflow over global workflow when both share a name.
    if (opts.projectId) {
      const projMatch = list.find(
        (w) => w.scope === 'project' && w.projectId === opts.projectId && w.name === name,
      );
      if (projMatch) return projMatch;
    }
    const anyProj = !opts.projectId
      ? list.find((w) => w.scope === 'project' && w.name === name)
      : undefined;
    if (anyProj) return anyProj;
    return list.find((w) => w.scope === 'global' && w.name === name) ?? null;
  }

  refresh(): WorkflowDefinition[] {
    const settings = this.deps.getSettings();
    const projects = this.deps.getProjects();
    const out: WorkflowDefinition[] = [];

    // 1. Scan project workflows
    for (const project of projects) {
      const dir = getProjectWorkflowsDir(project.rootPath);
      const scanned = this.scanDirectory(dir, 'project', settings, project);
      out.push(...scanned);
    }

    // 2. Scan global workflows
    const globalScanned = this.scanDirectory(this.globalDir, 'global', settings);
    out.push(...globalScanned);

    // 3. Detect name collisions between project and global workflows
    const globalNames = new Set(globalScanned.filter((w) => w.valid).map((w) => w.name));
    const projectNames = new Set(
      out.filter((w) => w.scope === 'project' && w.valid).map((w) => w.name),
    );

    for (const wf of out) {
      if (!wf.valid) continue;
      if (wf.scope === 'project' && globalNames.has(wf.name)) {
        wf.shadowsGlobal = true;
      } else if (wf.scope === 'global' && projectNames.has(wf.name)) {
        wf.shadowedByProject = true;
      }
    }

    // 4. Flag duplicate names within the same scope/project
    const seenByBucket = new Map<string, WorkflowDefinition>();
    for (const wf of out) {
      if (!wf.valid) continue;
      const bucketKey = `${wf.scope}:${wf.projectId ?? 'global'}:${wf.name}`;
      const existing = seenByBucket.get(bucketKey);
      if (existing) {
        wf.valid = false;
        wf.error = `Дублирующееся имя workflow '${wf.name}' (уже определено в ${existing.fileName})`;
        wf.id = `${bucketKey}:${wf.fileName}`;
      } else {
        seenByBucket.set(bucketKey, wf);
      }
    }

    this.definitions = out;
    this.syncWatchers();
    return [...this.definitions];
  }

  private scanDirectory(
    dirPath: string,
    scope: WorkflowScope,
    settings: WorkflowSettings,
    project?: ProjectRecord,
  ): WorkflowDefinition[] {
    if (!existsSync(dirPath)) return [];
    let entries: string[];
    try {
      entries = readdirSync(dirPath)
        .filter((name) => extname(name).toLowerCase() === '.js')
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }

    const results: WorkflowDefinition[] = [];
    for (const fileName of entries) {
      const filePath = resolve(join(dirPath, fileName));
      let updatedAt = Date.now();
      let source: string;
      try {
        const st = statSync(filePath);
        if (!st.isFile()) continue;
        updatedAt = st.mtimeMs || Date.now();
        source = readFileSync(filePath, 'utf8');
      } catch (err) {
        const fallbackName = basename(fileName, extname(fileName));
        const id = makeWorkflowId(scope, fallbackName, project?.id);
        results.push({
          id,
          scope,
          ...(project ? { projectId: project.id, projectName: project.name } : {}),
          filePath,
          fileName,
          name: fallbackName,
          description: '',
          triggers: [],
          enabled: false,
          valid: false,
          error: err instanceof Error ? err.message : String(err),
          updatedAt,
        });
        continue;
      }

      try {
        const parsed = parseWorkflowSource(source);
        const id = makeWorkflowId(scope, parsed.meta.name, project?.id);
        // Project workflows require explicit user opt-in; global workflows default to enabled.
        const defaultEnabled = scope === 'global';
        const enabled = Object.hasOwn(settings.enabledById, id)
          ? Boolean(settings.enabledById[id])
          : defaultEnabled;

        results.push({
          id,
          scope,
          ...(project ? { projectId: project.id, projectName: project.name } : {}),
          filePath,
          fileName,
          name: parsed.meta.name,
          description: parsed.meta.description,
          triggers: parsed.meta.triggers,
          ...(parsed.meta.inputs ? { inputs: parsed.meta.inputs } : {}),
          enabled,
          valid: true,
          updatedAt,
        });
      } catch (err) {
        const fallbackName = basename(fileName, extname(fileName));
        const id = makeWorkflowId(scope, `${fallbackName}:invalid`, project?.id);
        results.push({
          id,
          scope,
          ...(project ? { projectId: project.id, projectName: project.name } : {}),
          filePath,
          fileName,
          name: fallbackName,
          description: '',
          triggers: [],
          enabled: false,
          valid: false,
          error: err instanceof Error ? err.message : String(err),
          updatedAt,
        });
      }
    }

    return results;
  }
}
