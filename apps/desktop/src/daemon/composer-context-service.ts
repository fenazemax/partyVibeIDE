import { execFile } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  isSecretFile,
  redactSecrets,
  type AgentType,
  type ComposerCommandOption,
  type WorktreeMention,
} from '@partyvibe/shared';

const execFileAsync = promisify(execFile);

const MAX_COMMANDS = 300;
const MAX_MENTION_ENTRIES = 2000;
const MAX_MENTION_SCAN = 5000;
const MAX_DESCRIPTION = 200;

const MENTION_IGNORED_SEGMENTS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  '.next',
  '.turbo',
  '.cache',
  '.spannercg',
  'coverage',
  'target',
  '.venv',
  'venv',
  '__pycache__',
]);

type CommandKind = 'command' | 'skill';
type Scope = 'project' | 'global';

interface ScanRoot {
  dir: string;
  kind: CommandKind;
  scope: Scope;
}

interface FoundCommand {
  name: string;
  description?: string;
  kind: CommandKind;
  scope: Scope;
}

export interface DiscoverComposerCommandsOptions {
  homeDir?: string;
  openCodeCommands?: () => Promise<Array<{ name: string; description?: string }>>;
}

function commandDirs(provider: Exclude<AgentType, 'pty'>, worktreePath: string, homeDir: string): ScanRoot[] {
  const project = (dir: string, kind: CommandKind): ScanRoot => ({
    dir: join(worktreePath, ...dir.split('/')),
    kind,
    scope: 'project',
  });
  const global = (dir: string, kind: CommandKind): ScanRoot => ({
    dir: join(homeDir, ...dir.split('/')),
    kind,
    scope: 'global',
  });
  const commonProject = [project('.agents/commands', 'command'), project('.agents/skills', 'skill')];
  const commonGlobal = [global('.agents/commands', 'command'), global('.agents/skills', 'skill')];

  const providerProject: Record<Exclude<AgentType, 'pty'>, ScanRoot[]> = {
    opencode: [
      project('.opencode/command', 'command'),
      project('.opencode/commands', 'command'),
      project('.opencode/skill', 'skill'),
      project('.opencode/skills', 'skill'),
    ],
    claude: [
      project('.claude/commands', 'command'),
      project('.claude/skills', 'skill'),
    ],
    codex: [
      project('.codex/commands', 'command'),
      project('.codex/prompts', 'command'),
      project('.codex/skills', 'skill'),
    ],
    kimi: [
      project('.kimi/commands', 'command'),
      project('.kimi/skills', 'skill'),
    ],
    cursor: [
      project('.cursor/commands', 'command'),
      project('.cursor/skills', 'skill'),
    ],
    agy: [
      project('.agy/commands', 'command'),
      project('.agy/skills', 'skill'),
      project('.antigravity/commands', 'command'),
      project('.antigravity/skills', 'skill'),
      project('.gemini/commands', 'command'),
      project('.gemini/skills', 'skill'),
    ],
  };

  const providerGlobal: Record<Exclude<AgentType, 'pty'>, ScanRoot[]> = {
    opencode: [
      global('.config/opencode/command', 'command'),
      global('.config/opencode/commands', 'command'),
      global('.config/opencode/skill', 'skill'),
      global('.config/opencode/skills', 'skill'),
      global('.opencode/command', 'command'),
      global('.opencode/commands', 'command'),
      global('.opencode/skill', 'skill'),
      global('.opencode/skills', 'skill'),
    ],
    claude: [
      global('.claude/commands', 'command'),
      global('.claude/skills', 'skill'),
    ],
    codex: [
      global('.codex/commands', 'command'),
      global('.codex/prompts', 'command'),
      global('.codex/skills', 'skill'),
    ],
    kimi: [
      global('.kimi/commands', 'command'),
      global('.kimi/skills', 'skill'),
      global('.config/kimi/commands', 'command'),
      global('.config/kimi/skills', 'skill'),
    ],
    cursor: [
      global('.cursor/commands', 'command'),
      global('.cursor/skills', 'skill'),
    ],
    agy: [
      global('.agy/commands', 'command'),
      global('.agy/skills', 'skill'),
      global('.gemini/commands', 'command'),
      global('.gemini/skills', 'skill'),
      global('.gemini/antigravity-cli/commands', 'command'),
      global('.gemini/antigravity-cli/skills', 'skill'),
      global('.gemini/antigravity/commands', 'command'),
      global('.gemini/antigravity/skills', 'skill'),
    ],
  };

  return [
    ...providerProject[provider],
    ...commonProject,
    ...providerGlobal[provider],
    ...commonGlobal,
  ];
}

function cleanDescription(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return redactSecrets(text).slice(0, MAX_DESCRIPTION);
}

function parseFrontmatter(content: string): { name?: string; description?: string } {
  const normalized = content.replace(/^\uFEFF/, '');
  if (!normalized.startsWith('---')) return {};
  const rest = normalized.slice(3);
  const endMatch = /\r?\n---(?:\r?\n|$)/.exec(rest);
  if (!endMatch) return {};
  const front = rest.slice(0, endMatch.index).split(/\r?\n/);
  const result: { name?: string; description?: string } = {};
  for (let index = 0; index < front.length; index += 1) {
    const line = front[index]!;
    const match = /^(name|description)\s*:\s*(.*)$/i.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase() as 'name' | 'description';
    let value = match[2]!.trim();
    if (value === '|' || value === '>' || value === '|-' || value === '>-') {
      const lines: string[] = [];
      for (let next = index + 1; next < front.length; next += 1) {
        const continuation = front[next]!;
        if (!/^\s/.test(continuation)) break;
        lines.push(continuation.trim());
      }
      value = lines.join(' ');
    }
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    const cleaned = key === 'description' ? cleanDescription(value) : value.trim();
    if (cleaned) result[key] = cleaned;
  }
  return result;
}

function readSmallTextFile(filePath: string): string | null {
  try {
    const stats = statSync(filePath);
    if (!stats.isFile() || stats.size > 512 * 1024) return null;
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function parseTomlDescription(content: string): string | undefined {
  const match = /^\s*description\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/m.exec(content);
  if (!match) return undefined;
  return cleanDescription(match[1] ?? match[2] ?? '');
}

function findSkillFile(dir: string): string | null {
  try {
    const entries = readdirSync(dir);
    const match = entries.find((name) => name.toLowerCase() === 'skill.md');
    return match ? join(dir, match) : null;
  } catch {
    return null;
  }
}

function scanCommandsRoot(root: ScanRoot, found: FoundCommand[]): void {
  if (!existsSync(root.dir)) return;
  if (root.kind === 'skill') {
    let entries: string[];
    try {
      entries = readdirSync(root.dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.startsWith('.')) continue;
      const child = join(root.dir, entry);
      let stats;
      try {
        stats = statSync(child);
      } catch {
        continue;
      }
      if (!stats.isDirectory()) continue;
      const skillFile = findSkillFile(child);
      if (!skillFile) continue;
      const content = readSmallTextFile(skillFile);
      if (content === null) continue;
      const meta = parseFrontmatter(content);
      const name = meta.name?.trim() || basename(child);
      if (!/^[^/\s]\S*$/.test(name)) continue;
      found.push({
        name,
        ...(meta.description ? { description: meta.description } : {}),
        kind: 'skill',
        scope: root.scope,
      });
      if (found.length >= MAX_COMMANDS) return;
    }
    return;
  }

  const walk = (dir: string, depth: number): void => {
    if (depth > 3 || found.length >= MAX_COMMANDS) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= MAX_COMMANDS) return;
      if (entry.startsWith('.')) continue;
      const child = join(dir, entry);
      let stats;
      try {
        stats = statSync(child);
      } catch {
        continue;
      }
      if (stats.isDirectory()) {
        walk(child, depth + 1);
        continue;
      }
      if (!stats.isFile()) continue;
      const lower = entry.toLowerCase();
      const isMd = lower.endsWith('.md');
      const isToml = lower.endsWith('.toml');
      if (!isMd && !isToml) continue;
      const rel = relative(root.dir, child).replace(/\\/g, '/');
      const name = rel.replace(/\.(md|toml)$/i, '');
      if (!name || !/^[^/\s]\S*$/.test(name)) continue;
      const content = readSmallTextFile(child);
      if (content === null) continue;
      const description = isToml
        ? parseTomlDescription(content)
        : parseFrontmatter(content).description;
      found.push({
        name,
        ...(description ? { description } : {}),
        kind: 'command',
        scope: root.scope,
      });
    }
  };
  walk(root.dir, 0);
}

/**
 * Discovers slash commands and installed skills for the selected CLI agent.
 * Project entries take precedence over global ones; provider-specific roots are
 * scoped to the selected agent and shared .agents skills apply to all of them.
 */
export async function discoverComposerCommands(
  agentType: Exclude<AgentType, 'pty'>,
  worktreePath: string,
  options: DiscoverComposerCommandsOptions = {},
): Promise<ComposerCommandOption[]> {
  const homeDir = options.homeDir ?? homedir();
  const found: FoundCommand[] = [];

  if (agentType === 'opencode' && options.openCodeCommands) {
    try {
      const native = await options.openCodeCommands();
      for (const item of native) {
        if (found.length >= MAX_COMMANDS) break;
        const name = typeof item?.name === 'string' ? item.name.trim() : '';
        if (!name || !/^[^/\s]\S*$/.test(name)) continue;
        const description = cleanDescription(item.description);
        found.push({
          name,
          ...(description ? { description } : {}),
          kind: 'command',
          scope: 'project',
        });
      }
    } catch {
      // The OpenCode service may be offline; filesystem commands/skills still work.
    }
  }

  for (const root of commandDirs(agentType, worktreePath, homeDir)) {
    scanCommandsRoot(root, found);
    if (found.length >= MAX_COMMANDS) break;
  }

  const deduped = new Map<string, FoundCommand>();
  for (const item of found) {
    const key = item.name.toLowerCase();
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, item);
      continue;
    }
    if (existing.scope === 'global' && item.scope === 'project') {
      deduped.set(key, item);
    } else if (existing.scope === item.scope && !existing.description && item.description) {
      deduped.set(key, item);
    }
  }

  return [...deduped.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_COMMANDS)
    .map((item) => ({
      name: item.name,
      ...(item.description ? { description: item.description } : {}),
      kind: item.kind,
      provider: agentType,
    }));
}

function normalizeMentionPath(raw: string): string | null {
  const path = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!path || path.startsWith('/') || path.length > 500) return null;
  if (/[\0\r\n]/.test(path)) return null;
  const segments = path.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
  if (segments.some((segment) => MENTION_IGNORED_SEGMENTS.has(segment))) return null;
  return path;
}

function isPrivateMentionPath(relPath: string, kind: 'file' | 'dir'): boolean {
  return isSecretFile(kind === 'dir' ? `${relPath}/x` : relPath);
}

function walkMentionFiles(rootPath: string): string[] {
  const files: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 8 || files.length >= MAX_MENTION_SCAN) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (files.length >= MAX_MENTION_SCAN) return;
      if (MENTION_IGNORED_SEGMENTS.has(name)) continue;
      const full = join(dir, name);
      let stats;
      try {
        stats = lstatSync(full);
      } catch {
        continue;
      }
      if (stats.isDirectory()) {
        walk(full, depth + 1);
      } else if (stats.isFile()) {
        const rel = relative(rootPath, full).replace(/\\/g, '/');
        if (!rel) continue;
        files.push(rel);
      }
    }
  };
  walk(resolve(rootPath), 0);
  return files;
}

async function gitMentionFiles(rootPath: string): Promise<string[] | null> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { cwd: rootPath, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
    );
    return stdout.split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

/**
 * Lists files and directories in a worktree for @-mentions.
 * Secret files/directories are removed before the list leaves the daemon,
 * and ignored build/dependency directories never enter the result.
 */
export async function listWorktreeMentions(
  rootPath: string,
  options: { useGit?: boolean } = {},
): Promise<WorktreeMention[]> {
  const root = resolve(rootPath);
  const files = (options.useGit === false ? null : await gitMentionFiles(root)) ?? walkMentionFiles(root);

  const fileList: string[] = [];
  const dirSet = new Set<string>();
  for (const raw of files) {
    const path = normalizeMentionPath(raw);
    if (!path) continue;
    if (isPrivateMentionPath(path, 'file')) continue;
    if (fileList.length + dirSet.size >= MAX_MENTION_SCAN) break;
    fileList.push(path);

    const segments = path.split('/');
    for (let index = 1; index < segments.length; index += 1) {
      const dir = segments.slice(0, index).join('/');
      if (isPrivateMentionPath(dir, 'dir')) continue;
      dirSet.add(dir);
    }
  }

  const entries: WorktreeMention[] = [];
  for (const dir of dirSet) entries.push({ path: dir, kind: 'dir' });
  for (const file of fileList) entries.push({ path: file, kind: 'file' });
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    return a.path.localeCompare(b.path);
  });
  return entries.slice(0, MAX_MENTION_ENTRIES);
}
