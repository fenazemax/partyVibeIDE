import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import type { SpannerCgStatus } from '@partyvibe/shared';

const execFileAsync = promisify(execFile);

const DEFAULT_EXCLUDES = [
  'node_modules/**',
  'dist/**',
  'out/**',
  'build/**',
  '.next/**',
  '.turbo/**',
  '.spannercg/**',
  'coverage/**',
];

function deriveRepoId(projectRoot: string, remoteUrl: string | null): string {
  if (remoteUrl) {
    // Parse git@github.com:org/repo.git or https://github.com/org/repo.git
    const match = remoteUrl.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/);
    if (match?.[1]) {
      return match[1].toLowerCase().replace(/[^a-z0-9/_-]+/g, '-');
    }
  }
  return (
    basename(projectRoot)
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'local-project'
  );
}

function getMachineConfigPath(): string {
  return join(homedir(), '.config', 'spannercg', 'config.json');
}

function readMachineConfig(): {
  configured: boolean;
  backend: 'cloud' | 'omni' | null;
  endpoint: string | null;
} {
  try {
    const cfgPath = getMachineConfigPath();
    if (!existsSync(cfgPath)) {
      return { configured: false, backend: null, endpoint: null };
    }
    const parsed = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
      backend?: string;
      endpoint?: string;
      instance?: string;
      project?: string;
    };
    const backend: 'cloud' | 'omni' | null =
      parsed.backend === 'omni'
        ? 'omni'
        : parsed.backend === 'cloud' || parsed.instance
          ? 'cloud'
          : null;
    return {
      configured: Boolean(backend),
      backend,
      endpoint: parsed.endpoint ?? parsed.instance ?? null,
    };
  } catch {
    return { configured: false, backend: null, endpoint: null };
  }
}

async function isCliInstalled(): Promise<boolean> {
  try {
    await execFileAsync('spannercg', ['--version'], {
      timeout: 3000,
      shell: process.platform === 'win32',
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

async function runSpannerCgCmd(
  cwd: string,
  args: string[],
  cliInstalled: boolean,
): Promise<{ ok: boolean; output: string }> {
  const cmd = cliInstalled ? 'spannercg' : 'npx';
  const fullArgs = cliInstalled ? args : ['-y', '@google-cloud/spannercg', ...args];
  try {
    const { stdout, stderr } = await execFileAsync(cmd, fullArgs, {
      cwd,
      timeout: 90_000,
      shell: process.platform === 'win32',
      windowsHide: true,
      maxBuffer: 5 * 1024 * 1024,
    });
    return { ok: true, output: (stdout || stderr).trim() };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      output: (e.stderr || e.stdout || e.message || 'SpannerCG command failed').trim(),
    };
  }
}

export function ensureProjectSpannerCgConfig(
  projectRoot: string,
  remoteUrl: string | null,
): { repoId: string; created: boolean } {
  const cfgPath = join(projectRoot, 'spannercg.json');
  let repoId = deriveRepoId(projectRoot, remoteUrl);
  let created = false;

  if (existsSync(cfgPath)) {
    try {
      const existing = JSON.parse(readFileSync(cfgPath, 'utf8')) as { repoId?: string };
      if (existing.repoId) {
        repoId = existing.repoId;
      }
    } catch {
      // overwrite malformed config below? no, keep user file
    }
  } else {
    writeFileSync(
      cfgPath,
      JSON.stringify({ repoId, exclude: DEFAULT_EXCLUDES }, null, 2) + '\n',
      'utf8',
    );
    created = true;
  }

  // Ensure .spannercg/ is ignored by git
  const gitignorePath = join(projectRoot, '.gitignore');
  if (existsSync(gitignorePath)) {
    const content = readFileSync(gitignorePath, 'utf8');
    if (!content.includes('.spannercg')) {
      writeFileSync(
        gitignorePath,
        `${content.trimEnd()}\n.spannercg/\n`,
        'utf8',
      );
    }
  }

  return { repoId, created };
}

export async function getSpannerCgStatus(projectRoot: string): Promise<SpannerCgStatus> {
  const cfgPath = join(projectRoot, 'spannercg.json');
  let hasProjectConfig = false;
  let repoId: string | null = null;

  if (existsSync(cfgPath)) {
    hasProjectConfig = true;
    try {
      const parsed = JSON.parse(readFileSync(cfgPath, 'utf8')) as { repoId?: string };
      repoId = parsed.repoId ?? null;
    } catch {
      repoId = null;
    }
  }

  const [cliInstalled, machine] = await Promise.all([
    isCliInstalled(),
    Promise.resolve(readMachineConfig()),
  ]);

  return {
    hasProjectConfig,
    repoId,
    cliInstalled,
    machineConfigured: machine.configured,
    backend: machine.backend,
    endpoint: machine.endpoint,
    syncState: machine.configured ? 'idle' : 'needs_setup',
    lastMessage: machine.configured
      ? `Готов (${machine.backend} · ${machine.endpoint ?? 'default'})`
      : 'spannercg.json подключён. Для индексации выполни spannercg setup --backend omni или spannercg connect',
  };
}

export async function syncProjectSpannerCg(projectRoot: string): Promise<SpannerCgStatus> {
  const base = await getSpannerCgStatus(projectRoot);
  if (!base.machineConfigured) {
    return {
      ...base,
      syncState: 'needs_setup',
      lastMessage:
        'Не найден ~/.config/spannercg/config.json. Запусти spannercg setup --backend omni или spannercg connect.',
    };
  }

  const syncRes = await runSpannerCgCmd(projectRoot, ['sync'], base.cliInstalled);
  if (syncRes.ok) {
    return {
      ...base,
      syncState: 'synced',
      lastMessage: 'Граф кода синхронизирован с SpannerCG',
    };
  }

  // If repo is not yet indexed, try initial index --store-source
  const indexRes = await runSpannerCgCmd(
    projectRoot,
    ['index', '--store-source'],
    base.cliInstalled,
  );
  if (indexRes.ok) {
    return {
      ...base,
      syncState: 'synced',
      lastMessage: 'Первичная индексация SpannerCG завершена',
    };
  }

  return {
    ...base,
    syncState: 'error',
    lastMessage: indexRes.output.split(/\r?\n/)[0]?.slice(0, 140) || 'Ошибка синхронизации SpannerCG',
  };
}
