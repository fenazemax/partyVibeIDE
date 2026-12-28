import { app, BrowserWindow, shell } from 'electron';
import { autoUpdater, NsisUpdater, Provider, type ProgressInfo, type UpdateInfo } from 'electron-updater';
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider';
import { execFile, spawn, type SpawnOptions } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DesktopUpdates, type GitHubUpdateDriver, type UpdateDriver } from './desktop-update';
import { handleIpc } from './ipc';
import {
  desktopUpdateSource,
  downloadGitHubRelease,
  latestGitHubRelease,
  type GitHubAsset,
  type GitHubRelease,
} from './github-release';
import {
  buildMacUpdateScript,
  buildWindowsUpdateScript,
  cleanupOldUpdateArtifacts,
  consumeUpdateStatusOnStartup,
  detectWindowsInstallScope,
  launchWindowsDetachedPowerShell,
  updateLogPath,
  updateStatusPath,
  windowsInstallDirForExecPath,
  writePendingUpdateStatus,
} from './update-installer';
import { readManifest, updateOrigin, verifyArtifact, verifyManifest } from './update-manifest';

function spawnDetached(command: string, args: string[], options: SpawnOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

async function launchUnsignedInstallerAndQuit(
  file: string,
  release: GitHubRelease,
  asset: GitHubAsset,
  updatesDir: string,
  currentVersion: string,
  beforeQuit?: () => void,
): Promise<void> {
  const pid = process.pid;
  const startedAt = new Date().toISOString();
  const logFile = updateLogPath(updatesDir);
  const statusFile = updateStatusPath(updatesDir);
  mkdirSync(updatesDir, { recursive: true });
  writeFileSync(
    logFile,
    `[${startedAt}] Preparing ${process.platform} update ${currentVersion} -> ${release.version} (${asset})\n`,
    'utf8',
  );
  await writePendingUpdateStatus(updatesDir, {
    previousVersion: currentVersion,
    targetVersion: release.version,
    platform: process.platform,
    installerPath: file,
    startedAt,
  });

  if (process.platform === 'win32') {
    const scriptPath = join(tmpdir(), `partyvibe-update-${Date.now()}.ps1`);
    const portableTarget = asset === 'win-x64-portable.exe' ? process.env.PORTABLE_EXECUTABLE_FILE : undefined;
    const relaunchExe = portableTarget || process.execPath;
    const installDir = windowsInstallDirForExecPath(relaunchExe);
    const scope = detectWindowsInstallScope(installDir, process.env);

    const psScript = buildWindowsUpdateScript({
      pid,
      portable: Boolean(portableTarget),
      scope,
    });
    // Prefix UTF-8 BOM so Windows PowerShell 5.1 always decodes non-ASCII paths cleanly.
    writeFileSync(scriptPath, `\uFEFF${psScript}`, 'utf8');
    try {
      await launchWindowsDetachedPowerShell(scriptPath, {
        ...process.env,
        PV_UPDATE_FILE: file,
        PV_TARGET_EXE: portableTarget ?? '',
        PV_RELAUNCH_EXE: relaunchExe,
        PV_INSTALL_DIR: installDir,
        PV_LOG_FILE: logFile,
        PV_STATUS_FILE: statusFile,
        PV_TARGET_VERSION: release.version,
        PV_PREVIOUS_VERSION: currentVersion,
        PV_STARTED_AT: startedAt,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      writeFileSync(
        logFile,
        `[${new Date().toISOString()}] Detached PowerShell launcher failed (${msg}), opening installer interactively.\n`,
        { encoding: 'utf8', flag: 'a' },
      );
      const openError = await shell.openPath(file);
      if (openError) throw new Error(openError);
    }
    beforeQuit?.();
    app.quit();
    return;
  }

  if (process.platform === 'darwin') {
    const appPath = process.execPath.replace(/\/Contents\/MacOS\/[^/]+$/, '');
    if (appPath.endsWith('.app')) {
      const scriptPath = join(tmpdir(), `partyvibe-update-${Date.now()}.sh`);
      const shScript = buildMacUpdateScript({ pid });
      writeFileSync(scriptPath, shScript, { encoding: 'utf8', mode: 0o700 });
      await spawnDetached('/bin/sh', [scriptPath], {
        env: {
          ...process.env,
          PV_UPDATE_FILE: file,
          PV_APP_PATH: appPath,
          PV_LOG_FILE: logFile,
          PV_STATUS_FILE: statusFile,
          PV_TARGET_VERSION: release.version,
          PV_PREVIOUS_VERSION: currentVersion,
          PV_STARTED_AT: startedAt,
        },
      });
      beforeQuit?.();
      app.quit();
      return;
    }
  }

  const openError = await shell.openPath(file);
  if (openError) throw new Error(openError);
  beforeQuit?.();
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

function createDriver(
  blocker: UpdateDriver['blocker'],
  failed: () => void,
  updatesDir: string,
  beforeQuit?: () => void,
): UpdateDriver | GitHubUpdateDriver | null {
  // Only the protected build embeds these public settings inside the packaged app.
  const config = app.isPackaged
    ? JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')).partyvibeUpdate : undefined;
  const source = desktopUpdateSource(process.platform, process.arch, app.isPackaged,
    !!process.env.PORTABLE_EXECUTABLE_FILE, config);
  if (!source) return null;
  if (source.kind === 'github') {
    return {
      blocker,
      latestGitHub: currentVersion => latestGitHubRelease(source.asset, currentVersion),
      openExternal: page => shell.openExternal(page),
      downloadGitHub: (release, progress) => downloadGitHubRelease(release, updatesDir, progress),
      installGitHub: (file, release) =>
        launchUnsignedInstallerAndQuit(file, release, source.asset, updatesDir, app.getVersion(), beforeQuit),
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

export function registerDesktopUpdates(
  window: () => BrowserWindow | null,
  blocked: UpdateDriver['blocker'],
  beforeQuit?: () => void,
) {
  const updatesDir = join(app.getPath('userData'), 'updates');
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
    }, updatesDir, beforeQuit);
  } catch {
    console.warn('Desktop updates disabled: invalid packaged update configuration');
  }
  const updates = new DesktopUpdates(app.getVersion(), driver, (state) => {
    const win = window();
    if (win && !win.isDestroyed()) win.webContents.send('desktop-update:state', state);
  });
  for (const action of ['get', 'check', 'download', 'install', 'updateNow', 'openRelease'] as const) {
    handleIpc(`desktop-update:${action}`, (event, arg?: unknown) => {
      const win = window();
      if (!win || win.isDestroyed() || event.sender !== win.webContents ||
          event.senderFrame !== win.webContents.mainFrame) throw new Error('Untrusted update request');
      if (action === 'get') return updates.state;
      if (action === 'install' || action === 'updateNow') {
        if (updates.state.phase === 'ready' || updates.state.phase === 'available') {
          installingFrame = event.senderFrame;
        }
        return updates[action](arg === true);
      }
      return updates[action]();
    });
  }
  handleIpc('desktop-update:openLog', async (event) => {
    const win = window();
    if (!win || win.isDestroyed() || event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame) throw new Error('Untrusted update request');
    const logFile = updateLogPath(updatesDir);
    if (!existsSync(logFile)) return false;
    const err = await shell.openPath(logFile);
    return !err;
  });

  if (driver) {
    void consumeUpdateStatusOnStartup(updatesDir, app.getVersion()).then((failedAttempt) => {
      if (!failedAttempt) return;
      const details = failedAttempt.error
        ? `Не удалось установить v${failedAttempt.targetVersion} (${failedAttempt.error}). Откройте лог для подробностей.`
        : `Обновление до v${failedAttempt.targetVersion} не завершилось. Откройте лог для подробностей.`;
      updates.reportStartupFailure(failedAttempt.targetVersion, details, failedAttempt.logPath);
    }).catch(() => {});
    void cleanupOldUpdateArtifacts(updatesDir, app.getVersion(), tmpdir()).catch(() => {});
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
