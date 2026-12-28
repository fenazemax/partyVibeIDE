import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { CodeGraphStatus } from '@partyvibe/shared';

const execFileAsync = promisify(execFile);

export type CodeGraphCmdRunner = (
  cwd: string,
  args: string[],
  timeoutMs: number,
) => Promise<{ ok: boolean; output: string }>;

const MISSING_CLI_MESSAGE =
  'CodeGraph CLI не найден в PATH. Установи локальный codegraph (https://github.com/colbymchenry/codegraph), чтобы индексировать граф кода.';

async function defaultRunCodeGraphCmd(
  cwd: string,
  args: string[],
  timeoutMs: number,
): Promise<{ ok: boolean; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('codegraph', args, {
      cwd,
      timeout: timeoutMs,
      shell: process.platform === 'win32',
      windowsHide: true,
      maxBuffer: 5 * 1024 * 1024,
      env: { ...process.env, NO_COLOR: '1' },
    });
    return { ok: true, output: (stdout || stderr).trim() };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string; code?: string };
    return {
      ok: false,
      output: (e.stderr || e.stdout || e.message || 'Ошибка выполнения codegraph').trim(),
    };
  }
}

export async function isCodeGraphCliInstalled(
  runner: CodeGraphCmdRunner = defaultRunCodeGraphCmd,
): Promise<boolean> {
  const res = await runner(process.cwd(), ['--version'], 3_000);
  return res.ok;
}

/**
 * Ensures `.codegraph/` is listed in the project's `.gitignore` so local index
 * artifacts are never committed to git.
 */
export function ensureProjectCodeGraphIgnore(projectRoot: string): boolean {
  const gitignorePath = join(projectRoot, '.gitignore');
  if (existsSync(gitignorePath)) {
    const content = readFileSync(gitignorePath, 'utf8');
    if (/(^|\r?\n)\.codegraph\/?(\r?\n|$)/.test(content)) {
      return false;
    }
    const prefix = content.length === 0 ? '' : `${content.trimEnd()}\n`;
    writeFileSync(gitignorePath, `${prefix}.codegraph/\n`, 'utf8');
    return true;
  }
  writeFileSync(gitignorePath, '.codegraph/\n', 'utf8');
  return true;
}

function summarizeStatusJson(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const files =
      typeof parsed.files === 'number'
        ? parsed.files
        : typeof parsed.fileCount === 'number'
          ? parsed.fileCount
          : null;
    const symbols =
      typeof parsed.symbols === 'number'
        ? parsed.symbols
        : typeof parsed.nodeCount === 'number'
          ? parsed.nodeCount
          : null;
    if (files !== null && symbols !== null) {
      return `CodeGraph готов (${files} файлов · ${symbols} узлов)`;
    }
    if (files !== null) {
      return `CodeGraph готов (${files} файлов)`;
    }
  } catch {
    // ignore non-JSON output
  }
  return null;
}

function firstErrorLine(output: string, fallback: string): string {
  const line = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  return line ? line.slice(0, 160) : fallback;
}

export async function getCodeGraphStatus(
  projectRoot: string,
  runner: CodeGraphCmdRunner = defaultRunCodeGraphCmd,
): Promise<CodeGraphStatus> {
  const initialized = existsSync(join(projectRoot, '.codegraph'));
  const cliInstalled = await isCodeGraphCliInstalled(runner);

  if (!cliInstalled) {
    return {
      initialized,
      cliInstalled: false,
      syncState: 'missing_cli',
      lastMessage: MISSING_CLI_MESSAGE,
    };
  }

  if (!initialized) {
    return {
      initialized: false,
      cliInstalled: true,
      syncState: 'needs_init',
      lastMessage: 'CodeGraph ещё не инициализирован. Нажми для индексации проекта.',
    };
  }

  const statusRes = await runner(projectRoot, ['status', '--json'], 5_000);
  const summary = statusRes.ok ? summarizeStatusJson(statusRes.output) : null;
  return {
    initialized: true,
    cliInstalled: true,
    syncState: 'synced',
    lastMessage: summary ?? 'CodeGraph индекс готов',
  };
}

export async function initOrSyncProjectCodeGraph(
  projectRoot: string,
  runner: CodeGraphCmdRunner = defaultRunCodeGraphCmd,
): Promise<CodeGraphStatus> {
  try {
    ensureProjectCodeGraphIgnore(projectRoot);
  } catch {
    // Non-fatal: do not block indexing if .gitignore is read-only
  }

  const cliInstalled = await isCodeGraphCliInstalled(runner);
  const hadDir = existsSync(join(projectRoot, '.codegraph'));
  if (!cliInstalled) {
    return {
      initialized: hadDir,
      cliInstalled: false,
      syncState: 'missing_cli',
      lastMessage: MISSING_CLI_MESSAGE,
    };
  }

  if (!hadDir) {
    const initRes = await runner(projectRoot, ['init', '-y'], 120_000);
    const nowInitialized = existsSync(join(projectRoot, '.codegraph'));
    if (initRes.ok) {
      return {
        initialized: true,
        cliInstalled: true,
        syncState: 'synced',
        lastMessage: 'CodeGraph инициализирован и проиндексирован',
      };
    }
    return {
      initialized: nowInitialized,
      cliInstalled: true,
      syncState: 'error',
      lastMessage: firstErrorLine(initRes.output, 'Не удалось инициализировать CodeGraph'),
    };
  }

  const syncRes = await runner(projectRoot, ['sync'], 90_000);
  if (syncRes.ok) {
    return {
      initialized: true,
      cliInstalled: true,
      syncState: 'synced',
      lastMessage: 'Граф кода синхронизирован (CodeGraph)',
    };
  }

  // Fallback to full re-index if incremental sync fails
  const indexRes = await runner(projectRoot, ['index'], 120_000);
  if (indexRes.ok) {
    return {
      initialized: true,
      cliInstalled: true,
      syncState: 'synced',
      lastMessage: 'Переиндексация CodeGraph завершена',
    };
  }

  return {
    initialized: existsSync(join(projectRoot, '.codegraph')),
    cliInstalled: true,
    syncState: 'error',
    lastMessage: firstErrorLine(indexRes.output || syncRes.output, 'Ошибка синхронизации CodeGraph'),
  };
}
