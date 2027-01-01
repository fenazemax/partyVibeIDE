import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, rename, statfs, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { newerVersion, readManifest, updateTarget, type UpdateTarget } from './update-manifest';

export type GitHubAsset = 'mac-arm64.dmg' | 'win-x64-setup.exe' | 'win-x64-portable.exe';
type UpdateSource = { kind: 'signed'; target: UpdateTarget } | { kind: 'github'; asset: GitHubAsset };

const REPO = 'fenazemax/partyVibeIDE';

export function desktopUpdateSource(
  platform: string, arch: string, packaged: boolean, portable: boolean, signedConfig: unknown,
): UpdateSource | null {
  // Even a broken signed configuration must never opt a build into unsigned releases.
  if (signedConfig !== undefined) {
    const target = updateTarget(platform, arch, packaged, portable);
    return target && { kind: 'signed', target };
  }
  const target = updateTarget(platform, arch, packaged, false);
  if (target === 'win-x64') return { kind: 'github', asset: portable ? 'win-x64-portable.exe' : 'win-x64-setup.exe' };
  if (target === 'mac-arm64' && !portable) return { kind: 'github', asset: 'mac-arm64.dmg' };
  return null;
}

export interface GitHubRelease {
  version: string;
  assetName: string;
  page: string;
}

export function parseGitHubRelease(data: unknown, asset: GitHubAsset, currentVersion: string): GitHubRelease | undefined {
  if (!data || typeof data !== 'object' ||
      !('draft' in data) || data.draft !== false || !('prerelease' in data) || data.prerelease !== false ||
      !('tag_name' in data) || typeof data.tag_name !== 'string' || !data.tag_name.startsWith('v') ||
      !('assets' in data) || !Array.isArray(data.assets)) {
    throw new Error('Invalid GitHub release');
  }
  const version = data.tag_name.slice(1);
  // Validates both numeric triples before using the version in a filename or URL.
  if (!newerVersion(version, currentVersion)) return undefined;
  const assetName = `PartyVibeIDE-${version}-${asset}`;
  if (!data.assets.some(file => file?.name === assetName && file.state === 'uploaded' &&
      Number.isSafeInteger(file.size) && file.size > 0)) {
    throw new Error('Missing GitHub release asset');
  }
  // Neither the release page nor any download URL from the API is trusted.
  return { version, assetName, page: `https://github.com/${REPO}/releases/tag/v${version}` };
}

export function githubReleaseDownloadUrl(release: GitHubRelease): string {
  return `https://github.com/${REPO}/releases/download/v${release.version}/${release.assetName}`;
}

export function githubReleaseChecksumsUrl(release: GitHubRelease): string {
  return `https://github.com/${REPO}/releases/download/v${release.version}/SHA256SUMS.txt`;
}

export function parseSha256Sums(text: string, assetName: string): string | null {
  for (const rawLine of text.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})\s+[* ]?(.+?)\s*$/.exec(rawLine.trim());
    if (match && match[2] === assetName) return match[1].toLowerCase();
  }
  return null;
}

export async function verifyFileSha256(filePath: string, expectedHex: string): Promise<void> {
  const stat = await lstat(filePath);
  if (!stat.isFile() || stat.size < 1) throw new Error('Downloaded update file is empty');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  if (hash.digest('hex').toLowerCase() !== expectedHex.toLowerCase()) {
    throw new Error('Downloaded update SHA-256 mismatch');
  }
}

export async function downloadGitHubRelease(
  release: GitHubRelease,
  destDir: string,
  onProgress: (percent: number) => void,
): Promise<string> {
  await mkdir(destDir, { recursive: true });
  const targetPath = join(destDir, release.assetName);
  const tempPath = `${targetPath}.${Date.now()}.part`;
  const url = githubReleaseDownloadUrl(release);

  const response = await fetch(url, {
    headers: { 'User-Agent': 'PartyVibeIDE' },
    redirect: 'follow',
    cache: 'no-store',
    signal: AbortSignal.timeout(10 * 60_000),
  });
  if (!response.ok || !response.body || !response.url.startsWith('https://')) {
    throw new Error(`Download failed: HTTP ${response.status}`);
  }
  const totalBytes = Number(response.headers.get('content-length') ?? 0);
  if (totalBytes > 0) {
    try {
      const { bavail, bsize } = await statfs(destDir);
      if (bavail * bsize < totalBytes * 2) throw new Error('Insufficient free disk space');
    } catch (err) {
      if (err instanceof Error && err.message.includes('Insufficient')) throw err;
    }
  }

  const reader = response.body.getReader();
  const writer = createWriteStream(tempPath);
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (!writer.write(value)) {
        await new Promise<void>((resolve, reject) => {
          writer.once('drain', resolve);
          writer.once('error', reject);
        });
      }
      if (totalBytes > 0) {
        onProgress(Math.min(99, Math.floor((received / totalBytes) * 100)));
      }
    }
    await new Promise<void>((resolve, reject) => {
      writer.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
    if (totalBytes > 0 && received !== totalBytes) {
      throw new Error('Truncated update download');
    }

    // Verify SHA-256 against SHA256SUMS.txt published alongside the installers.
    const sumsRes = await fetch(githubReleaseChecksumsUrl(release), {
      headers: { 'User-Agent': 'PartyVibeIDE' },
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    if (sumsRes.ok && sumsRes.url.startsWith('https://')) {
      const expected = parseSha256Sums(await sumsRes.text(), release.assetName);
      if (!expected) throw new Error('Missing checksum entry for downloaded asset');
      await verifyFileSha256(tempPath, expected);
    }

    await unlink(targetPath).catch(() => {});
    await rename(tempPath, targetPath);
    onProgress(100);
    return targetPath;
  } catch (err) {
    writer.destroy();
    await unlink(tempPath).catch(() => {});
    throw err;
  } finally {
    reader.releaseLock();
  }
}

const RELEASE_TAG_LOCATION_RE = new RegExp(
  `^https://github\\.com/${REPO.replace('/', '\\/')}/releases/tag/v(\\d+\\.\\d+\\.\\d+)$`,
);

let cachedApiEtag: string | null = null;
let cachedApiPayload: unknown = null;

export function resetGitHubReleaseCache(): void {
  cachedApiEtag = null;
  cachedApiPayload = null;
}

async function latestGitHubReleaseViaRedirect(
  asset: GitHubAsset,
  currentVersion: string,
  fetchImpl: typeof fetch,
): Promise<GitHubRelease | undefined> {
  const res = await fetchImpl(`https://github.com/${REPO}/releases/latest`, {
    method: 'HEAD',
    headers: { 'User-Agent': 'PartyVibeIDE' },
    redirect: 'manual',
    cache: 'no-store',
    signal: AbortSignal.timeout(12_000),
  });
  if (res.status < 300 || res.status >= 400) {
    throw new Error(`Unexpected redirect status: HTTP ${res.status}`);
  }
  const location = res.headers.get('location') ?? '';
  const match = RELEASE_TAG_LOCATION_RE.exec(location);
  if (!match) {
    throw new Error('Invalid GitHub release redirect location');
  }
  const version = match[1]!;
  if (!newerVersion(version, currentVersion)) return undefined;

  const release: GitHubRelease = {
    version,
    assetName: `PartyVibeIDE-${version}-${asset}`,
    page: `https://github.com/${REPO}/releases/tag/v${version}`,
  };

  const sumsRes = await fetchImpl(githubReleaseChecksumsUrl(release), {
    headers: { 'User-Agent': 'PartyVibeIDE' },
    redirect: 'follow',
    cache: 'no-store',
    signal: AbortSignal.timeout(12_000),
  });
  if (!sumsRes.ok || !sumsRes.url.startsWith('https://')) {
    throw new Error(`Failed to fetch release checksums: HTTP ${sumsRes.status}`);
  }
  const expected = parseSha256Sums(await sumsRes.text(), release.assetName);
  if (!expected) {
    throw new Error('Missing GitHub release asset');
  }
  return release;
}

export async function latestGitHubRelease(
  asset: GitHubAsset,
  currentVersion: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubRelease | undefined> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'PartyVibeIDE',
  };
  if (cachedApiEtag && cachedApiPayload !== null) {
    headers['If-None-Match'] = cachedApiEtag;
  }

  const response = await fetchImpl(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers,
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(12_000),
  });

  if (response.status === 304 && cachedApiPayload !== null) {
    return parseGitHubRelease(cachedApiPayload, asset, currentVersion);
  }

  if (response.status === 403 || response.status === 429) {
    return latestGitHubReleaseViaRedirect(asset, currentVersion, fetchImpl);
  }

  const parsed: unknown = JSON.parse(await readManifest(response));
  const etag = response.headers.get('etag');
  if (etag) {
    cachedApiEtag = etag;
    cachedApiPayload = parsed;
  }
  return parseGitHubRelease(parsed, asset, currentVersion);
}
