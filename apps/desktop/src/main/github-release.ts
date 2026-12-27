import { newerVersion, readManifest, updateTarget, type UpdateTarget } from './update-manifest';

type GitHubAsset = 'mac-arm64.dmg' | 'win-x64-setup.exe' | 'win-x64-portable.exe';
type UpdateSource = { kind: 'signed'; target: UpdateTarget } | { kind: 'github'; asset: GitHubAsset };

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
  return { version, assetName, page: `https://github.com/fenazemax/partyVibeIDE/releases/tag/v${version}` };
}

export async function latestGitHubRelease(asset: GitHubAsset, currentVersion: string) {
  const response = await fetch('https://api.github.com/repos/fenazemax/partyVibeIDE/releases/latest', {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'PartyVibeIDE' },
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12_000),
  });
  return parseGitHubRelease(JSON.parse(await readManifest(response)), asset, currentVersion);
}
