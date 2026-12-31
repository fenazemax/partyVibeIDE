import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface CliInstallStatus {
  supported: boolean;
  installed: boolean;
  commandName: string;
  installPath: string;
  platform: NodeJS.Platform;
  inPath: boolean;
  message?: string;
}

const COMMAND_NAME = 'partyvibe';

function getWindowsBinDir(): string {
  const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  return join(localAppData, 'PartyVibeIDE', 'bin');
}

function getInstallTarget(platform: NodeJS.Platform = process.platform): {
  binDir: string;
  shimPath: string;
  posixShimPath?: string;
} {
  if (platform === 'win32') {
    const binDir = getWindowsBinDir();
    return {
      binDir,
      shimPath: join(binDir, `${COMMAND_NAME}.cmd`),
      posixShimPath: join(binDir, COMMAND_NAME),
    };
  }
  if (platform === 'darwin') {
    const preferred = '/usr/local/bin';
    const fallback = join(homedir(), '.local', 'bin');
    const binDir = existsSync(preferred) ? preferred : fallback;
    return { binDir, shimPath: join(binDir, COMMAND_NAME) };
  }
  const binDir = join(homedir(), '.local', 'bin');
  return { binDir, shimPath: join(binDir, COMMAND_NAME) };
}

function splitPathEntries(rawPath: string, platform: NodeJS.Platform = process.platform): string[] {
  const sep = platform === 'win32' ? ';' : ':';
  return rawPath
    .split(sep)
    .map((entry) => entry.trim().replace(/[\\/]+$/, ''))
    .filter(Boolean);
}

export function isDirInPath(
  dir: string,
  rawPath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const normalizedTarget = dir.trim().replace(/[\\/]+$/, '');
  const entries = splitPathEntries(rawPath, platform);
  if (platform === 'win32') {
    const targetLower = normalizedTarget.toLowerCase();
    return entries.some((entry) => entry.toLowerCase() === targetLower);
  }
  return entries.includes(normalizedTarget);
}

export function buildWindowsCmdShim(exePath: string): string {
  const escaped = exePath.replace(/"/g, '""');
  return [
    '@echo off',
    'setlocal',
    `start "" "${escaped}" %*`,
    '',
  ].join('\r\n');
}

export function buildPosixShim(exePath: string, platform: NodeJS.Platform): string {
  const escaped = exePath.replace(/'/g, `'\\''`);
  if (platform === 'win32') {
    // Git Bash / MSYS shim next to partyvibe.cmd
    return [
      '#!/bin/sh',
      `exec '${escaped}' "$@" >/dev/null 2>&1 &`,
      '',
    ].join('\n');
  }
  if (platform === 'darwin') {
    return [
      '#!/bin/sh',
      `nohup '${escaped}' "$@" >/dev/null 2>&1 &`,
      '',
    ].join('\n');
  }
  return [
    '#!/bin/sh',
    `nohup '${escaped}' "$@" >/dev/null 2>&1 &`,
    '',
  ].join('\n');
}

async function getWindowsUserPath(): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "[Environment]::GetEnvironmentVariable('Path', 'User')",
      ],
      { windowsHide: true, timeout: 8000 },
    );
    return stdout.trim();
  } catch {
    return process.env.PATH ?? '';
  }
}

async function updateWindowsUserPath(binDir: string, action: 'add' | 'remove'): Promise<void> {
  const normalizedTarget = binDir.trim().replace(/[\\/]+$/, '');
  const script =
    action === 'add'
      ? `
$target = $env:PARTYVIBE_CLI_BIN
$current = [Environment]::GetEnvironmentVariable('Path', 'User')
$parts = @()
if ($current) {
  $parts = $current -split ';' | Where-Object { $_ -and $_.Trim() -ne '' }
}
$exists = $parts | Where-Object { $_.Trim().TrimEnd('\\','/') -ieq $target.TrimEnd('\\','/') }
if (-not $exists) {
  $parts += $target
  [Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'User')
}
`
      : `
$target = $env:PARTYVIBE_CLI_BIN
$current = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($current) {
  $parts = $current -split ';' | Where-Object { $_ -and $_.Trim() -ne '' -and ($_.Trim().TrimEnd('\\','/') -ine $target.TrimEnd('\\','/')) }
  [Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'User')
}
`;

  await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      windowsHide: true,
      timeout: 10000,
      env: { ...process.env, PARTYVIBE_CLI_BIN: normalizedTarget },
    },
  );
}

export async function getCliInstallStatus(
  opts: { platform?: NodeJS.Platform } = {},
): Promise<CliInstallStatus> {
  const platform = opts.platform ?? process.platform;
  const target = getInstallTarget(platform);
  const installed = existsSync(target.shimPath);
  const rawPath =
    platform === 'win32'
      ? await getWindowsUserPath()
      : process.env.PATH ?? '';
  const inPath = isDirInPath(target.binDir, rawPath, platform);

  return {
    supported: platform === 'win32' || platform === 'darwin' || platform === 'linux',
    installed,
    commandName: COMMAND_NAME,
    installPath: target.shimPath,
    platform,
    inPath,
  };
}

export async function installCliInPath(exePath: string): Promise<CliInstallStatus> {
  const platform = process.platform;
  const resolvedExe = resolve(exePath);

  if (platform === 'win32') {
    const target = getInstallTarget('win32');
    mkdirSync(target.binDir, { recursive: true });
    writeFileSync(target.shimPath, buildWindowsCmdShim(resolvedExe), 'utf8');
    if (target.posixShimPath) {
      writeFileSync(target.posixShimPath, buildPosixShim(resolvedExe, 'win32'), 'utf8');
    }
    await updateWindowsUserPath(target.binDir, 'add');
    const status = await getCliInstallStatus({ platform: 'win32' });
    return {
      ...status,
      message: 'Команда partyvibe установлена. Откройте новый терминал, чтобы PATH обновился.',
    };
  }

  // macOS / Linux
  const preferredDir = platform === 'darwin' ? '/usr/local/bin' : join(homedir(), '.local', 'bin');
  const fallbackDir = join(homedir(), '.local', 'bin');
  let finalShim = join(preferredDir, COMMAND_NAME);

  try {
    mkdirSync(preferredDir, { recursive: true });
    writeFileSync(finalShim, buildPosixShim(resolvedExe, platform), 'utf8');
    chmodSync(finalShim, 0o755);
  } catch {
    mkdirSync(fallbackDir, { recursive: true });
    finalShim = join(fallbackDir, COMMAND_NAME);
    writeFileSync(finalShim, buildPosixShim(resolvedExe, platform), 'utf8');
    chmodSync(finalShim, 0o755);
  }

  const binDir = dirname(finalShim);
  const inPath = isDirInPath(binDir, process.env.PATH ?? '', platform);
  return {
    supported: true,
    installed: true,
    commandName: COMMAND_NAME,
    installPath: finalShim,
    platform,
    inPath,
    message: inPath
      ? `Команда ${COMMAND_NAME} установлена в ${finalShim}`
      : `Команда установлена в ${finalShim}. Добавьте ${binDir} в PATH вашего shell.`,
  };
}

export async function uninstallCliFromPath(): Promise<CliInstallStatus> {
  const platform = process.platform;
  const target = getInstallTarget(platform);

  const candidates = [target.shimPath];
  if (target.posixShimPath) candidates.push(target.posixShimPath);
  if (platform === 'darwin') {
    candidates.push(join(homedir(), '.local', 'bin', COMMAND_NAME));
  }

  for (const file of candidates) {
    if (existsSync(file)) {
      try {
        unlinkSync(file);
      } catch {
        // ignore permission errors on secondary candidates
      }
    }
  }

  if (platform === 'win32') {
    await updateWindowsUserPath(target.binDir, 'remove');
  }

  const status = await getCliInstallStatus({ platform });
  return {
    ...status,
    message: 'Команда partyvibe удалена из PATH.',
  };
}
