import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DesktopUpdates } from '../src/main/desktop-update.ts';
import {
  desktopUpdateSource,
  githubReleaseChecksumsUrl,
  githubReleaseDownloadUrl,
  parseGitHubRelease,
  parseSha256Sums,
} from '../src/main/github-release.ts';
import {
  buildMacUpdateScript,
  buildWindowsNsisSilentArgs,
  buildWindowsUpdateScript,
  cleanupOldUpdateArtifacts,
  consumeUpdateStatusOnStartup,
  detectWindowsInstallScope,
  launchWindowsDetachedPowerShell,
  updateLogPath,
  updateStatusPath,
  writePendingUpdateStatus,
} from '../src/main/update-installer.ts';

const assetName = 'PartyVibeIDE-0.9.2-mac-arm64.dmg';
const payload = {
  tag_name: 'v0.9.2', draft: false, prerelease: false, html_url: 'https://example.invalid/other',
  assets: [{ name: assetName, state: 'uploaded', size: 42, browser_download_url: 'https://example.invalid' }],
};

test('packaged unsigned clients select the matching manual installer and signed clients stay isolated', () => {
  const source = (platform: string, arch: string, portable = false, config?: unknown) =>
    desktopUpdateSource(platform, arch, true, portable, config);
  assert.deepEqual(source('darwin', 'arm64'), { kind: 'github', asset: 'mac-arm64.dmg' });
  assert.deepEqual(source('win32', 'x64'), { kind: 'github', asset: 'win-x64-setup.exe' });
  assert.deepEqual(source('win32', 'x64', true), { kind: 'github', asset: 'win-x64-portable.exe' });
  assert.equal(source('darwin', 'x64'), null);
  assert.equal(source('win32', 'arm64'), null);
  assert.equal(desktopUpdateSource('darwin', 'arm64', false, false, undefined), null);
  for (const config of [{}, null, { publicKey: 'invalid' }]) {
    assert.equal(source('darwin', 'arm64', false, config)?.kind, 'signed');
    assert.equal(source('win32', 'x64', true, config), null);
  }
});

test('manual desktop updates only link to a newer, complete official GitHub release', () => {
  const parse = (data: unknown) => parseGitHubRelease(data, 'mac-arm64.dmg', '0.9.1');
  assert.deepEqual(parse(payload), {
    version: '0.9.2', assetName, page: 'https://github.com/fenazemax/partyVibeIDE/releases/tag/v0.9.2',
  });
  assert.equal(parse({ ...payload, tag_name: 'v0.9.1' }), undefined);
  assert.equal(parse({ ...payload, tag_name: 'v0.9.0' }), undefined);
  for (const invalid of [{ draft: true }, { prerelease: true }, { tag_name: 'v0.9.2/other' },
    { tag_name: 'v0.9.3-rc.1' }, { assets: [] }, { assets: [{ ...payload.assets[0], size: 0 }] },
    { assets: [{ ...payload.assets[0], state: 'starter' }] }]) {
    assert.throws(() => parse({ ...payload, ...invalid }));
  }
  assert.throws(() => parseGitHubRelease(payload, 'win-x64-setup.exe', '0.9.1'));
});

test('manual update checks cannot install or open anything without an explicit user action', async () => {
  const pages: string[] = [];
  let available = true;
  const controller = new DesktopUpdates('0.9.1', {
    latestGitHub: async current => available ? parseGitHubRelease(payload, 'mac-arm64.dmg', current) : undefined,
    openExternal: async page => { pages.push(page); },
  }, () => {});
  await controller.openRelease();
  assert.equal((await controller.check(true)).phase, 'manual');
  assert.equal(controller.state.manualAsset, assetName);
  assert.equal((await controller.download()).phase, 'manual');
  assert.equal((await controller.install()).phase, 'manual');
  assert.deepEqual(pages, []);
  await controller.openRelease();
  assert.deepEqual(pages, ['https://github.com/fenazemax/partyVibeIDE/releases/tag/v0.9.2']);
  available = false;
  assert.equal((await controller.check()).phase, 'idle');
  await controller.openRelease();
  assert.equal(pages.length, 1);
});

test('1-click unsigned self-update downloads, verifies, and installs via updateNow', async () => {
  const events: string[] = [];
  const release = parseGitHubRelease(payload, 'mac-arm64.dmg', '0.9.1')!;
  assert.equal(
    githubReleaseDownloadUrl(release),
    'https://github.com/fenazemax/partyVibeIDE/releases/download/v0.9.2/PartyVibeIDE-0.9.2-mac-arm64.dmg',
  );
  assert.equal(
    githubReleaseChecksumsUrl(release),
    'https://github.com/fenazemax/partyVibeIDE/releases/download/v0.9.2/SHA256SUMS.txt',
  );
  const hash = 'a'.repeat(64);
  assert.equal(parseSha256Sums(`${hash}  ${assetName}\n`, assetName), hash);
  assert.equal(parseSha256Sums(`${hash}  other.dmg\n`, assetName), null);

  const controller = new DesktopUpdates('0.9.1', {
    latestGitHub: async () => release,
    openExternal: async () => {},
    downloadGitHub: async (_rel, progress) => {
      progress(50);
      progress(100);
      events.push('downloaded');
      return '/tmp/installer.dmg';
    },
    installGitHub: async (file) => {
      events.push(`installed:${file}`);
    },
  }, () => {});

  assert.equal((await controller.check(true)).phase, 'available');
  const finalState = await controller.updateNow();
  assert.equal(finalState.phase, 'installing');
  assert.deepEqual(events, ['downloaded', 'installed:/tmp/installer.dmg']);
});

test('1-click unsigned self-update respects blockers unless forced and reports startup failures', async () => {
  const winPayload = {
    ...payload,
    assets: [{ name: 'PartyVibeIDE-0.9.2-win-x64-setup.exe', state: 'uploaded', size: 42, browser_download_url: 'https://example.invalid' }],
  };
  const release = parseGitHubRelease(winPayload, 'win-x64-setup.exe', '0.9.1')!;
  let blockedReason: string | undefined = 'Закройте терминалы (открыто: 2).';
  const installed: string[] = [];

  const controller = new DesktopUpdates('0.9.1', {
    blocker: () => blockedReason,
    latestGitHub: async () => release,
    openExternal: async () => {},
    downloadGitHub: async () => 'C:\\updates\\PartyVibeIDE-0.9.2-win-x64-setup.exe',
    installGitHub: async (file) => { installed.push(file); },
  }, () => {});

  const failed = controller.reportStartupFailure('0.9.2', 'Silent installer exited with code 2', 'C:\\updates\\update.log');
  assert.equal(failed.phase, 'error');
  assert.equal(failed.version, '0.9.2');
  assert.equal(failed.logPath, 'C:\\updates\\update.log');

  assert.equal((await controller.check()).phase, 'available');
  const blocked = await controller.updateNow(false);
  assert.equal(blocked.phase, 'ready');
  assert.equal(blocked.message, blockedReason);
  assert.equal(blocked.canForceInstall, true);
  assert.deepEqual(installed, []);

  const forced = await controller.install(true);
  assert.equal(forced.phase, 'installing');
  assert.deepEqual(installed, ['C:\\updates\\PartyVibeIDE-0.9.2-win-x64-setup.exe']);
  blockedReason = undefined;
});

test('Windows install scope and NSIS silent arguments handle per-user and per-machine paths', () => {
  const env = {
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  };
  assert.equal(detectWindowsInstallScope('C:\\Users\\alice\\AppData\\Local\\Programs\\PartyVibeIDE', env), 'currentuser');
  assert.equal(detectWindowsInstallScope('D:\\Apps\\PartyVibeIDE', env), 'currentuser');
  assert.equal(detectWindowsInstallScope('C:\\Program Files\\PartyVibeIDE', env), 'allusers');
  assert.equal(detectWindowsInstallScope('C:\\Program Files (x86)\\PartyVibeIDE', env), 'allusers');

  assert.equal(
    buildWindowsNsisSilentArgs('C:\\Users\\alice\\AppData\\Local\\Programs\\PartyVibeIDE\\', 'currentuser'),
    '/S /currentuser /D=C:\\Users\\alice\\AppData\\Local\\Programs\\PartyVibeIDE',
  );
  assert.equal(
    buildWindowsNsisSilentArgs('C:\\Program Files\\PartyVibeIDE', 'allusers'),
    '/S /allusers /D=C:\\Program Files\\PartyVibeIDE',
  );
});

test('generated Windows and macOS update scripts include verification, atomic swap, fallback, and cleanup', () => {
  const nsisScript = buildWindowsUpdateScript({ pid: 4242, portable: false, scope: 'currentuser' });
  assert.match(nsisScript, /\/S \/currentuser \/D=\$cleanDir/);
  assert.match(nsisScript, /UseShellExecute = \$true/);
  assert.match(nsisScript, /Get-ExeVersion/);
  assert.match(nsisScript, /Write-UpdateStatus 'fallback_gui'/);
  assert.match(nsisScript, /Start-Process -FilePath \$updateFile/);
  assert.match(nsisScript, /finally \{\s*Remove-Item -LiteralPath \$MyInvocation\.MyCommand\.Path/s);

  const portableScript = buildWindowsUpdateScript({ pid: 4242, portable: true, scope: 'currentuser' });
  assert.match(portableScript, /Copy-Item -LiteralPath \$updateFile -Destination \$targetExe -Force/);
  assert.match(portableScript, /Write-UpdateStatus 'succeeded'/);
  assert.match(portableScript, /finally \{\s*Remove-Item -LiteralPath \$MyInvocation\.MyCommand\.Path/s);

  const macScript = buildMacUpdateScript({ pid: 4242 });
  assert.match(macScript, /NEW_APP="\$\{PV_APP_PATH\}\.new"/);
  assert.match(macScript, /OLD_APP="\$\{PV_APP_PATH\}\.old"/);
  assert.match(macScript, /mv "\$OLD_APP" "\$PV_APP_PATH"/);
  assert.match(macScript, /write_status "fallback_gui"/);
  assert.match(macScript, /open "\$PV_UPDATE_FILE"/);
});

test('startup status consumption and artifact cleanup report failures once and remove stale files', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'partyvibe-update-test-'));
  const updatesDir = join(root, 'updates');
  const tempDir = join(root, 'temp');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const { mkdirSync } = await import('node:fs');
  mkdirSync(updatesDir, { recursive: true });
  mkdirSync(tempDir, { recursive: true });

  await writePendingUpdateStatus(updatesDir, {
    previousVersion: '0.9.3',
    targetVersion: '0.9.4',
    platform: 'win32',
    installerPath: join(updatesDir, 'PartyVibeIDE-0.9.4-win-x64-setup.exe'),
    startedAt: new Date().toISOString(),
  });
  const failed = await consumeUpdateStatusOnStartup(updatesDir, '0.9.3');
  assert.equal(failed?.targetVersion, '0.9.4');
  assert.equal(failed?.logPath, updateLogPath(updatesDir));
  assert.equal(existsSync(updateStatusPath(updatesDir)), false);

  await writePendingUpdateStatus(updatesDir, {
    previousVersion: '0.9.3',
    targetVersion: '0.9.4',
    platform: 'win32',
    installerPath: join(updatesDir, 'PartyVibeIDE-0.9.4-win-x64-setup.exe'),
    startedAt: new Date().toISOString(),
  });
  assert.equal(await consumeUpdateStatusOnStartup(updatesDir, '0.9.4'), null);
  assert.equal(existsSync(updateStatusPath(updatesDir)), false);

  const oldInstaller = join(updatesDir, 'PartyVibeIDE-0.9.4-win-x64-setup.exe');
  const newerInstaller = join(updatesDir, 'PartyVibeIDE-0.9.5-win-x64-setup.exe');
  const partFile = join(updatesDir, 'PartyVibeIDE-0.9.5-win-x64-setup.exe.123.part');
  const logFile = updateLogPath(updatesDir);
  const staleScript = join(tempDir, 'partyvibe-update-1000.ps1');
  const freshScript = join(tempDir, 'partyvibe-update-2000.ps1');
  for (const p of [oldInstaller, newerInstaller, partFile, logFile, staleScript, freshScript]) {
    writeFileSync(p, 'x', 'utf8');
  }
  const nowMs = Date.now();
  utimesSync(staleScript, new Date(nowMs - 10 * 60_000), new Date(nowMs - 10 * 60_000));
  utimesSync(freshScript, new Date(nowMs - 30_000), new Date(nowMs - 30_000));

  await cleanupOldUpdateArtifacts(updatesDir, '0.9.4', tempDir, nowMs);
  assert.equal(existsSync(oldInstaller), false);
  assert.equal(existsSync(partFile), false);
  assert.equal(existsSync(newerInstaller), true);
  assert.equal(existsSync(logFile), true);
  assert.equal(existsSync(staleScript), false);
  assert.equal(existsSync(freshScript), true);
});

test(
  'launchWindowsDetachedPowerShell actually executes detached script with PV_* env vars',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'partyvibe-win-ps-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const scriptPath = join(dir, 'updater-check.ps1');
    const outPath = join(dir, 'marker.txt');
    writeFileSync(
      scriptPath,
      `\uFEFF[System.IO.File]::WriteAllText($env:PV_MARKER_OUT, "ok:$($env:PV_TARGET_VERSION)", [System.Text.UTF8Encoding]::new($false))\n`,
      'utf8',
    );

    await launchWindowsDetachedPowerShell(scriptPath, {
      ...process.env,
      PV_MARKER_OUT: outPath,
      PV_TARGET_VERSION: '0.9.7',
    });

    let written = '';
    for (let i = 0; i < 40; i++) {
      if (existsSync(outPath)) {
        written = readFileSync(outPath, 'utf8').trim();
        if (written) break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(written, 'ok:0.9.7');
  },
);
