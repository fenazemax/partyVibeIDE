import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DesktopUpdates } from '../src/main/desktop-update.ts';
import {
  desktopUpdateSource,
  githubReleaseChecksumsUrl,
  githubReleaseDownloadUrl,
  parseGitHubRelease,
  parseSha256Sums,
} from '../src/main/github-release.ts';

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
