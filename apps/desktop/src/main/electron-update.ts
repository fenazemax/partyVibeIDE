import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { autoUpdater, NsisUpdater, Provider, type ProgressInfo, type UpdateInfo } from 'electron-updater';
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider';
import { execFile, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DesktopUpdates, type GitHubUpdateDriver, type UpdateDriver } from './desktop-update';
import {
  desktopUpdateSource,
  downloadGitHubRelease,
  latestGitHubRelease,
  type GitHubAsset,
} from './github-release';
import { readManifest, updateOrigin, verifyArtifact, verifyManifest } from './update-manifest';

async function launchUnsignedInstallerAndQuit(file: string, asset: GitHubAsset): Promise<void> {
  const pid = process.pid;
  if (process.platform === 'win32') {
    const root = process.env.SystemRoot || 'C:\\Windows';
    const powershell = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const scriptPath = join(tmpdir(), `partyvibe-update-${Date.now()}.ps1`);
    const portableTarget = asset === 'win-x64-portable.exe' ? process.env.PORTABLE_EXECUTABLE_FILE : undefined;
    const relaunchExe = portableTarget || process.execPath;

    const psScript = portableTarget
      ? `
$ErrorActionPreference = 'Stop'
$pidToWait = ${pid}
for ($i = 0; $i -lt 60; $i++) {
  if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 250
}
for ($i = 0; $i -lt 20; $i++) {
  try {
    Copy-Item -LiteralPath $env:PV_UPDATE_FILE -Destination $env:PV_TARGET_EXE -Force
    break
  } catch {
    Start-Sleep -Milliseconds 300
  }
}
Start-Process -FilePath $env:PV_TARGET_EXE
Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue
`
      : `
$ErrorActionPreference = 'Stop'
$pidToWait = ${pid}
for ($i = 0; $i -lt 60; $i++) {
  if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 250
}
$proc = Start-Process -FilePath $env:PV_UPDATE_FILE -ArgumentList '/S' -PassThru -Wait
if (Test-Path -LiteralPath $env:PV_RELAUNCH_EXE) {
  Start-Process -FilePath $env:PV_RELAUNCH_EXE
}
Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue
`;
    writeFileSync(scriptPath, psScript, 'utf8');
    const child = spawn(
      powershell,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          PV_UPDATE_FILE: file,
          PV_TARGET_EXE: portableTarget ?? '',
          PV_RELAUNCH_EXE: relaunchExe,
        },
      },
    );
    child.unref();
    app.quit();
    return;
  }

  if (process.platform === 'darwin') {
    const appPath = process.execPath.replace(/\/Contents\/MacOS\/[^/]+$/, '');
    if (appPath.endsWith('.app')) {
      const scriptPath = join(tmpdir(), `partyvibe-update-${Date.now()}.sh`);
      const shScript = `#!/bin/sh
set -e
PID_TO_WAIT=${pid}
i=0
while kill -0 "$PID_TO_WAIT" 2>/dev/null && [ "$i" -lt 60 ]; do
  sleep 0.25
  i=$((i + 1))
done
MNT=$(mktemp -d /tmp/partyvibe-dmg.XXXXXX)
trap 'hdiutil detach "$MNT" -quiet 2>/dev/null || true; rmdir "$MNT" 2>/dev/null || true; rm -f "$0"' EXIT
hdiutil attach -nobrowse -readonly -mountpoint "$MNT" "$PV_UPDATE_FILE" >/dev/null
rm -rf "$PV_APP_PATH"
ditto "$MNT/PartyVibeIDE.app" "$PV_APP_PATH"
xattr -cr "$PV_APP_PATH" 2>/dev/null || true
hdiutil detach "$MNT" -quiet || true
open -a "$PV_APP_PATH"
`;
      writeFileSync(scriptPath, shScript, { encoding: 'utf8', mode: 0o700 });
      const child = spawn('/bin/sh', [scriptPath], {
        detached: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          PV_UPDATE_FILE: file,
          PV_APP_PATH: appPath,
        },
      });
      child.unref();
      app.quit();
      return;
    }
  }

  await shell.openPath(file);
  app.quit();
}

// Require an affirmative Authenticode verdict even on machines where PowerShell
// has been disabled. The filename and certificate subject are data, never code.
function checkWindowsPublisher(file: string, publisher: string): Promise<string | null> {
  const root = process.env.SystemRoot;
  const failure = 'Cannot verify Windows update publisher';
  if (!root || !isAbsolute(root)) return Promise.resolve(failure);
  const ps = join(root, 'System32', 'WindowsPowerShell', 'v1.0');
  const script = `
    $ErrorActionPreference = 'Stop'
    $signature = Get-AuthenticodeSignature -LiteralPath $env:PV_FILE
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -cne $env:PV_PUBLISHER) { exit 1 }
    [Console]::Write('verified')
  `;
  return new Promise(resolve => {
    execFile(join(ps, 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, timeout: 20_000,
      env: { ...process.env, PSModulePath: join(ps, 'Modules'), PV_FILE: file, PV_PUBLISHER: publisher },
    }, (error, stdout, stderr) => resolve(!error && !stderr && stdout === 'verified' ? null : failure));
  });
}

function createDriver(blocker: UpdateDriver['blocker'], failed: () => void): UpdateDriver | GitHubUpdateDriver | null {
  // Only the protected build embeds these public settings inside the packaged app.
  const config = app.isPackaged
    ? JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')).partyvibeUpdate : undefined;
  const source = desktopUpdateSource(process.platform, process.arch, app.isPackaged,
    !!process.env.PORTABLE_EXECUTABLE_FILE, config);
  if (!source) return null;
  if (source.kind === 'github') {
    const updatesDir = join(app.getPath('userData'), 'updates');
    return {
      latestGitHub: currentVersion => latestGitHubRelease(source.asset, currentVersion),
      openExternal: page => shell.openExternal(page),
      downloadGitHub: (release, progress) => downloadGitHubRelease(release, updatesDir, progress),
      installGitHub: file => launchUnsignedInstallerAndQuit(file, source.asset),
    };
  }
  const { target } = source;
  if (!config || typeof config.publicKey !== 'string' || !config.publicKey.startsWith('-----BEGIN PUBLIC KEY-----') ||
      typeof config.publisher !== 'string' || !config.publisher.trim()) return null;
  const origin = updateOrigin(config.origin);
  const updater = autoUpdater;
  if (target === 'win-x64') {
    if (!(updater instanceof NsisUpdater)) return null;
    updater.verifyUpdateCodeSignature = (_names, path) => checkWindowsPublisher(path, config.publisher);
  }
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.autoRunAppAfterInstall = true;
  updater.allowDowngrade = false;
  updater.disableDifferentialDownload = true;
  updater.disableWebInstaller = true;
  updater.on('error', failed);

  // This session belongs to electron-updater. Reject redirects to any other path or host.
  let allowedDownload: string | undefined;
  updater.netSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: details.method !== 'GET' || details.url !== allowedDownload });
  });
  return {
    blocker,
    async latest() {
      const response = await fetch(`${origin}/stable.json`, {
        redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12_000),
      });
      return verifyManifest(await readManifest(response), config.publicKey, target, Date.now());
    },
    async download({ version, artifact }, progress) {
      const { bavail, bsize } = await statfs(app.getPath('userData'));
      if (bavail * bsize < artifact.size * 2) throw new Error('Insufficient free space');
      const url = `${origin}/v${version}/${artifact.name}`;
      const file = { url, sha512: artifact.sha512, size: artifact.size };
      // Supply one verified file directly. Never fetch a second, unsigned YAML feed.
      class SignedProvider extends Provider<UpdateInfo> {
        constructor(_options: unknown, _updater: unknown, runtime: ProviderRuntimeOptions) {
          super(runtime);
        }
        async getLatestVersion() {
          return { version, files: [file], path: url, sha512: file.sha512, releaseDate: new Date().toISOString() };
        }
        resolveFiles() {
          return [{ url: new URL(url), info: file }];
        }
      }
      updater.setFeedURL({ provider: 'custom', updateProvider: SignedProvider });
      const result = await updater.checkForUpdates();
      if (!result?.isUpdateAvailable || result.updateInfo.version !== version) throw new Error('No matching update');
      const report = (info: ProgressInfo) => progress(info.percent);
      allowedDownload = url;
      updater.on('download-progress', report);
      try {
        const [path] = await updater.downloadUpdate();
        if (!path) throw new Error('Missing downloaded file');
        return path;
      } finally {
        allowedDownload = undefined;
        updater.removeListener('download-progress', report);
      }
    },
    async verify(file, { artifact }) {
      await verifyArtifact(file, artifact);
      // Recheck cached installers as well as freshly downloaded ones. Squirrel.Mac
      // performs its native code signature check when the user confirms installation.
      if (target === 'win-x64' && await checkWindowsPublisher(file, config.publisher) !== null) {
        throw new Error('Unexpected Windows publisher');
      }
    },
    install: () => updater.quitAndInstall(),
  };
}

export function registerDesktopUpdates(window: () => BrowserWindow | null, blocked: UpdateDriver['blocker']) {
  let driver: UpdateDriver | GitHubUpdateDriver | null = null;
  let installingFrame: Electron.WebFrameMain | null = null;
  try {
    driver = createDriver(() => {
      const win = window();
      if (!win || win.isDestroyed() || win.webContents.mainFrame !== installingFrame ||
          win.webContents.isCrashed() || BrowserWindow.getAllWindows().length > 1) {
        return 'Закройте дополнительные окна и повторите попытку.';
      }
      return blocked();
    }, () => {
      if (updates.state.phase === 'installing') updates.installFailed();
    });
  } catch {
    console.warn('Desktop updates disabled: invalid packaged update configuration');
  }
  const updates = new DesktopUpdates(app.getVersion(), driver, (state) => {
    const win = window();
    if (win && !win.isDestroyed()) win.webContents.send('desktop-update:state', state);
  });
  for (const action of ['get', 'check', 'download', 'install', 'updateNow', 'openRelease'] as const) {
    ipcMain.handle(`desktop-update:${action}`, (event) => {
      const win = window();
      if (!win || win.isDestroyed() || event.sender !== win.webContents ||
          event.senderFrame !== win.webContents.mainFrame) throw new Error('Untrusted update request');
      if (action === 'get') return updates.state;
      if ((action === 'install' || action === 'updateNow') && updates.state.phase === 'ready') {
        installingFrame = event.senderFrame;
      }
      return updates[action]();
    });
  }
  let checkedAt = 0;
  const refresh = () => {
    if (driver && window() && Date.now() - checkedAt >= 60_000) {
      checkedAt = Date.now();
      void updates.check(true);
    }
  };
  const forceRefresh = () => {
    if (driver && window()) {
      checkedAt = Date.now();
      void updates.check(true);
    }
  };
  if (driver) {
    const timer = setInterval(refresh, 5 * 60_000 + Math.random() * 30_000);
    timer.unref();
    app.once('before-quit', () => clearInterval(timer));
  }
  return {
    refresh,
    forceRefresh,
    assertCanStartWork() {
      if (updates.state.phase === 'installing') throw new Error('Идёт установка обновления.');
    },
  };
}
