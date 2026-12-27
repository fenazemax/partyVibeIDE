import { execFile } from 'node:child_process';
import { readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import { newerVersion } from './update-manifest';

export type WindowsInstallScope = 'allusers' | 'currentuser';

export interface UpdateStatusRecord {
  status: 'pending' | 'succeeded' | 'fallback_gui' | 'failed';
  previousVersion: string;
  targetVersion: string;
  platform: string;
  installerPath: string;
  logPath: string;
  startedAt: string;
  finishedAt?: string;
  exitCode?: number;
  error?: string;
}

export function updateLogPath(updatesDir: string): string {
  return join(updatesDir, 'update.log');
}

export function updateStatusPath(updatesDir: string): string {
  return join(updatesDir, 'update-status.json');
}

function normalizeWinPath(p: string): string {
  return normalize(p).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

export function detectWindowsInstallScope(
  installDir: string,
  env: NodeJS.ProcessEnv = process.env,
): WindowsInstallScope {
  const dir = normalizeWinPath(installDir);
  const systemRoots = [
    env.ProgramFiles || 'C:\\Program Files',
    env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    env.ProgramW6432,
  ]
    .filter((value): value is string => Boolean(value))
    .map(normalizeWinPath);

  for (const root of systemRoots) {
    if (dir === root || dir.startsWith(`${root}\\`)) {
      return 'allusers';
    }
  }
  return 'currentuser';
}

export function buildWindowsNsisSilentArgs(installDir: string, scope: WindowsInstallScope): string {
  // NSIS requires /D=<dir> to be the LAST parameter and NOT wrapped in quotes,
  // even when the path contains spaces.
  const cleanDir = installDir.replace(/[\\/]+$/, '') || installDir;
  const scopeFlag = scope === 'allusers' ? '/allusers' : '/currentuser';
  return `/S ${scopeFlag} /D=${cleanDir}`;
}

export function buildWindowsUpdateScript(opts: {
  pid: number;
  portable: boolean;
  scope: WindowsInstallScope;
}): string {
  const commonHeader = `
$ErrorActionPreference = 'Stop'
$pidToWait = ${opts.pid}
$logFile = $env:PV_LOG_FILE
$statusFile = $env:PV_STATUS_FILE
$targetVersion = $env:PV_TARGET_VERSION
$previousVersion = $env:PV_PREVIOUS_VERSION
$updateFile = $env:PV_UPDATE_FILE
$relaunchExe = $env:PV_RELAUNCH_EXE
$installDir = $env:PV_INSTALL_DIR

function Write-UpdateLog([string]$message) {
  try {
    $ts = (Get-Date).ToUniversalTime().ToString('o')
    [System.IO.File]::AppendAllText($logFile, "[$ts] $message$([Environment]::NewLine)", [System.Text.UTF8Encoding]::new($false))
  } catch {}
}

function Write-UpdateStatus([string]$status, $exitCode, [string]$errorMsg) {
  try {
    $record = [ordered]@{
      status = $status
      previousVersion = $previousVersion
      targetVersion = $targetVersion
      platform = 'win32'
      installerPath = $updateFile
      logPath = $logFile
      startedAt = $env:PV_STARTED_AT
      finishedAt = (Get-Date).ToUniversalTime().ToString('o')
    }
    if ($null -ne $exitCode) { $record.exitCode = [int]$exitCode }
    if ($errorMsg) { $record.error = $errorMsg }
    $json = $record | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($statusFile, $json, [System.Text.UTF8Encoding]::new($false))
  } catch {}
}

function Get-LockedAppProcessIds([string]$matchPrefix) {
  $ids = New-Object System.Collections.Generic.HashSet[int]
  if (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue) {
    [void]$ids.Add($pidToWait)
  }
  if ($matchPrefix) {
    $normPrefix = $matchPrefix.TrimEnd('\\').ToLowerInvariant()
    try {
      $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        if (-not $_.ExecutablePath) { return $false }
        $exe = $_.ExecutablePath.ToLowerInvariant()
        $exe -eq $normPrefix -or $exe.StartsWith("$normPrefix\\")
      }
      foreach ($p in $procs) {
        if ($p.ProcessId -and $p.ProcessId -ne $PID) {
          [void]$ids.Add([int]$p.ProcessId)
        }
      }
    } catch {
      foreach ($p in (Get-Process -Name 'PartyVibeIDE*' -ErrorAction SilentlyContinue)) {
        if ($p.Id -and $p.Id -ne $PID) { [void]$ids.Add([int]$p.Id) }
      }
    }
  }
  return @($ids)
}

function Wait-AppProcesses([string]$matchPrefix) {
  Write-UpdateLog "Waiting for PartyVibeIDE processes to exit (main PID=$pidToWait, match=$matchPrefix)"
  for ($i = 0; $i -lt 48; $i++) {
    $alive = Get-LockedAppProcessIds $matchPrefix
    if ($alive.Count -eq 0) {
      Write-UpdateLog 'All PartyVibeIDE processes exited cleanly.'
      Start-Sleep -Milliseconds 500
      return
    }
    Start-Sleep -Milliseconds 250
  }
  $remaining = Get-LockedAppProcessIds $matchPrefix
  if ($remaining.Count -gt 0) {
    Write-UpdateLog "Processes still running after 12s: $($remaining -join ', '). Forcing termination."
    foreach ($id in $remaining) {
      Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
    }
    for ($i = 0; $i -lt 32; $i++) {
      $alive = Get-LockedAppProcessIds $matchPrefix
      if ($alive.Count -eq 0) { break }
      Start-Sleep -Milliseconds 250
    }
    Start-Sleep -Milliseconds 500
  }
}

function Get-ExeVersion([string]$exePath) {
  if (-not (Test-Path -LiteralPath $exePath)) { return '' }
  try {
    $vi = (Get-Item -LiteralPath $exePath).VersionInfo
    if ($vi.ProductMajorPart -or $vi.ProductMinorPart -or $vi.ProductBuildPart) {
      return "$($vi.ProductMajorPart).$($vi.ProductMinorPart).$($vi.ProductBuildPart)"
    }
    return ($vi.ProductVersion -replace '\.0$', '')
  } catch {
    return ''
  }
}
`;

  if (opts.portable) {
    return `${commonHeader}
try {
  Write-UpdateLog "Starting portable update $previousVersion -> $targetVersion"
  $targetExe = $env:PV_TARGET_EXE
  Wait-AppProcesses $targetExe
  $copied = $false
  $lastError = ''
  for ($i = 0; $i -lt 30; $i++) {
    try {
      Copy-Item -LiteralPath $updateFile -Destination $targetExe -Force
      $copied = $true
      break
    } catch {
      $lastError = $_.Exception.Message
      Start-Sleep -Milliseconds 300
    }
  }
  if (-not $copied) {
    throw "Failed to overwrite portable executable: $lastError"
  }
  $installedVersion = Get-ExeVersion $targetExe
  Write-UpdateLog "Portable copy complete. Detected version: $installedVersion (expected $targetVersion)"
  if ($installedVersion -and $installedVersion -ne $targetVersion) {
    throw "Installed portable version mismatch: got $installedVersion, expected $targetVersion"
  }
  Write-UpdateStatus 'succeeded' 0 ''
  Start-Process -FilePath $targetExe
} catch {
  $err = $_.Exception.Message
  Write-UpdateLog "Portable update failed: $err"
  Write-UpdateStatus 'failed' 1 $err
  if ($env:PV_TARGET_EXE -and (Test-Path -LiteralPath $env:PV_TARGET_EXE)) {
    Start-Process -FilePath $env:PV_TARGET_EXE
  }
} finally {
  Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue
}
`;
  }

  const scopeFlag = opts.scope === 'allusers' ? '/allusers' : '/currentuser';
  return `${commonHeader}
try {
  Write-UpdateLog "Starting NSIS update $previousVersion -> $targetVersion (scope=${opts.scope}, dir=$installDir)"
  Wait-AppProcesses $installDir
  $cleanDir = $installDir.TrimEnd('\\')
  $nsisArgs = "/S ${scopeFlag} /D=$cleanDir"
  Write-UpdateLog "Launching installer: $updateFile $nsisArgs"

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $updateFile
  $psi.Arguments = $nsisArgs
  $psi.UseShellExecute = $true
  $proc = [System.Diagnostics.Process]::Start($psi)
  if ($null -eq $proc) {
    throw 'Installer process failed to start'
  }
  $proc.WaitForExit()
  $exitCode = $proc.ExitCode
  $installedVersion = ''
  for ($v = 0; $v -lt 6; $v++) {
    $installedVersion = Get-ExeVersion $relaunchExe
    if ($installedVersion -eq $targetVersion) { break }
    Start-Sleep -Milliseconds 300
  }
  Write-UpdateLog "Silent installer exited with code $exitCode. Detected version: '$installedVersion' (expected '$targetVersion')"

  if ($exitCode -eq 0 -and ($installedVersion -eq $targetVersion -or (-not $installedVersion -and (Test-Path -LiteralPath $relaunchExe)))) {
    Write-UpdateStatus 'succeeded' $exitCode ''
    Write-UpdateLog "Relaunching $relaunchExe"
    Start-Process -FilePath $relaunchExe
  } else {
    $reason = if ($exitCode -ne 0) {
      "Silent installer exited with code $exitCode"
    } else {
      "Version remained $installedVersion instead of $targetVersion"
    }
    Write-UpdateLog "Silent update did not complete ($reason). Launching interactive installer fallback."
    Write-UpdateStatus 'fallback_gui' $exitCode $reason
    Start-Process -FilePath $updateFile
  }
} catch {
  $err = $_.Exception.Message
  Write-UpdateLog "Silent update exception: $err. Launching interactive installer fallback."
  Write-UpdateStatus 'fallback_gui' 1 $err
  try {
    Start-Process -FilePath $updateFile
  } catch {
    $err2 = $_.Exception.Message
    Write-UpdateLog "Interactive installer fallback also failed: $err2"
    Write-UpdateStatus 'failed' 1 "$err; fallback: $err2"
    if ($relaunchExe -and (Test-Path -LiteralPath $relaunchExe)) {
      Start-Process -FilePath $relaunchExe
    }
  }
} finally {
  Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue
}
`;
}

export function buildMacUpdateScript(opts: { pid: number }): string {
  return `#!/bin/sh
set -u
PID_TO_WAIT=${opts.pid}
MNT=""

log() {
  printf '[%s] %s\n' "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" "$1" >> "$PV_LOG_FILE" 2>/dev/null || true
}

write_status() {
  ST="$1"
  CODE="$2"
  ERR="$3"
  ESC_ERR=$(printf '%s' "$ERR" | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g' | tr '\n' ' ')
  ESC_INST=$(printf '%s' "$PV_UPDATE_FILE" | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g')
  ESC_LOG=$(printf '%s' "$PV_LOG_FILE" | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g')
  cat > "$PV_STATUS_FILE" <<EOF
{"status":"$ST","previousVersion":"$PV_PREVIOUS_VERSION","targetVersion":"$PV_TARGET_VERSION","platform":"darwin","installerPath":"$ESC_INST","logPath":"$ESC_LOG","startedAt":"$PV_STARTED_AT","finishedAt":"$(date -u +"%Y-%m-%dT%H:%M:%SZ")","exitCode":$CODE,"error":"$ESC_ERR"}
EOF
}

cleanup() {
  if [ -n "$MNT" ]; then
    hdiutil detach "$MNT" -quiet 2>/dev/null || true
    rmdir "$MNT" 2>/dev/null || true
  fi
  rm -f "$0" 2>/dev/null || true
}
trap cleanup EXIT

log "Starting macOS DMG update $PV_PREVIOUS_VERSION -> $PV_TARGET_VERSION (app=$PV_APP_PATH)"
i=0
while kill -0 "$PID_TO_WAIT" 2>/dev/null && [ "$i" -lt 80 ]; do
  sleep 0.25
  i=$((i + 1))
done

MNT=$(mktemp -d /tmp/partyvibe-dmg.XXXXXX)
if ! hdiutil attach -nobrowse -readonly -mountpoint "$MNT" "$PV_UPDATE_FILE" >> "$PV_LOG_FILE" 2>&1; then
  log "Failed to mount DMG, opening interactively"
  write_status "fallback_gui" 1 "Failed to mount DMG"
  open "$PV_UPDATE_FILE"
  exit 0
fi

NEW_APP="\${PV_APP_PATH}.new"
OLD_APP="\${PV_APP_PATH}.old"
rm -rf "$NEW_APP" "$OLD_APP" 2>/dev/null || true

if ! ditto "$MNT/PartyVibeIDE.app" "$NEW_APP" >> "$PV_LOG_FILE" 2>&1 || [ ! -f "$NEW_APP/Contents/Info.plist" ]; then
  log "Failed to copy app bundle to $NEW_APP, opening DMG interactively"
  rm -rf "$NEW_APP" 2>/dev/null || true
  write_status "fallback_gui" 1 "Failed to copy new app bundle"
  open "$PV_UPDATE_FILE"
  exit 0
fi

if mv "$PV_APP_PATH" "$OLD_APP" 2>> "$PV_LOG_FILE" && mv "$NEW_APP" "$PV_APP_PATH" 2>> "$PV_LOG_FILE"; then
  rm -rf "$OLD_APP" 2>/dev/null || true
  xattr -cr "$PV_APP_PATH" 2>/dev/null || true
  log "Atomic swap succeeded, relaunching $PV_APP_PATH"
  write_status "succeeded" 0 ""
  hdiutil detach "$MNT" -quiet 2>/dev/null || true
  MNT=""
  open -a "$PV_APP_PATH"
else
  log "Atomic swap failed, restoring previous bundle and opening DMG interactively"
  if [ -d "$OLD_APP" ] && [ ! -d "$PV_APP_PATH" ]; then
    mv "$OLD_APP" "$PV_APP_PATH" 2>/dev/null || true
  fi
  rm -rf "$NEW_APP" 2>/dev/null || true
  write_status "fallback_gui" 1 "Cannot replace application bundle (check permissions)"
  open "$PV_UPDATE_FILE"
fi
`;
}

export async function writePendingUpdateStatus(
  updatesDir: string,
  record: Omit<UpdateStatusRecord, 'status' | 'logPath'>,
): Promise<void> {
  const full: UpdateStatusRecord = {
    ...record,
    status: 'pending',
    logPath: updateLogPath(updatesDir),
  };
  await writeFile(updateStatusPath(updatesDir), JSON.stringify(full), 'utf8');
}

export async function consumeUpdateStatusOnStartup(
  updatesDir: string,
  currentVersion: string,
): Promise<UpdateStatusRecord | null> {
  const path = updateStatusPath(updatesDir);
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    return null;
  }
  await unlink(path).catch(() => {});
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as Partial<UpdateStatusRecord>;
  if (typeof record.targetVersion !== 'string' || typeof record.status !== 'string') return null;

  // If the running app is still older than the attempted target version, surface the failure.
  if (newerVersion(record.targetVersion, currentVersion)) {
    return {
      status: record.status as UpdateStatusRecord['status'],
      previousVersion: typeof record.previousVersion === 'string' ? record.previousVersion : currentVersion,
      targetVersion: record.targetVersion,
      platform: typeof record.platform === 'string' ? record.platform : process.platform,
      installerPath: typeof record.installerPath === 'string' ? record.installerPath : '',
      logPath: typeof record.logPath === 'string' ? record.logPath : updateLogPath(updatesDir),
      startedAt: typeof record.startedAt === 'string' ? record.startedAt : '',
      finishedAt: typeof record.finishedAt === 'string' ? record.finishedAt : undefined,
      exitCode: typeof record.exitCode === 'number' ? record.exitCode : undefined,
      error: typeof record.error === 'string' ? record.error : undefined,
    };
  }
  return null;
}

const INSTALLER_NAME_RE = /^PartyVibeIDE-(\d+\.\d+\.\d+)-/;
const STALE_TEMP_SCRIPT_RE = /^partyvibe-update-\d+\.(ps1|sh)$/;

export async function cleanupOldUpdateArtifacts(
  updatesDir: string,
  currentVersion: string,
  tempDir?: string,
  nowMs = Date.now(),
): Promise<void> {
  try {
    const entries = await readdir(updatesDir);
    for (const name of entries) {
      if (name.endsWith('.part')) {
        await unlink(join(updatesDir, name)).catch(() => {});
        continue;
      }
      const match = INSTALLER_NAME_RE.exec(name);
      if (match && !newerVersion(match[1], currentVersion)) {
        await unlink(join(updatesDir, name)).catch(() => {});
      }
    }
  } catch {
    // updatesDir may not exist yet on first launch.
  }

  if (tempDir) {
    try {
      const entries = await readdir(tempDir);
      const maxAgeMs = 5 * 60_000;
      for (const name of entries) {
        if (!STALE_TEMP_SCRIPT_RE.test(name)) continue;
        const fullPath = join(tempDir, name);
        try {
          const info = await stat(fullPath);
          if (nowMs - info.mtimeMs >= maxAgeMs) {
            await unlink(fullPath).catch(() => {});
          }
        } catch {
          // Ignore races with other processes.
        }
      }
    } catch {
      // Ignore inaccessible tempDir.
    }
  }
}

export function windowsInstallDirForExecPath(execPath: string): string {
  return dirname(execPath);
}

/**
 * Launches a detached hidden PowerShell script on Windows that survives parent exit.
 *
 * IMPORTANT: Node/libuv's `spawn(powershell.exe, ..., { detached: true })` passes
 * Win32 `DETACHED_PROCESS`, which causes Windows PowerShell 5.1 to exit immediately
 * with code 0 without executing the script! Using a non-detached PowerShell trampoline
 * that invokes `Start-Process -WindowStyle Hidden` starts the updater via ShellExecute
 * without `DETACHED_PROCESS`, preserving all `PV_*` env vars and surviving `app.quit()`.
 */
export function launchWindowsDetachedPowerShell(
  scriptPath: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const root = env.SystemRoot || process.env.SystemRoot || 'C:\\Windows';
  const powershell = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const trampoline =
    'Start-Process -FilePath $env:PV_PS -WindowStyle Hidden -ArgumentList @("-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-WindowStyle","Hidden","-File",$env:PV_SCRIPT)';
  return new Promise((resolve, reject) => {
    execFile(
      powershell,
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', trampoline],
      {
        windowsHide: true,
        timeout: 15_000,
        env: {
          ...env,
          PV_PS: powershell,
          PV_SCRIPT: scriptPath,
        },
      },
      (err, _stdout, stderr) => {
        if (err) {
          reject(new Error(stderr?.trim() || err.message));
          return;
        }
        resolve();
      },
    );
  });
}
