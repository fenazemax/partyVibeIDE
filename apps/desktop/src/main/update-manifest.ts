import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';

export type UpdateTarget = 'mac-arm64' | 'win-x64';
export interface DesktopRelease {
  version: string;
  revision: string;
  fingerprint: string;
  notes: string;
  artifact: { name: string; sha512: string; size: number };
}

export function updateTarget(platform: string, arch: string, packaged: boolean, portable: boolean): UpdateTarget | null {
  if (!packaged || portable) return null;
  if (platform === 'darwin' && arch === 'arm64') return 'mac-arm64';
  if (platform === 'win32' && arch === 'x64') return 'win-x64';
  return null;
}

export function updateOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== value) throw new Error('Expected an HTTPS origin');
  return url.origin;
}

function versionParts(version: string): number[] {
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(version)) {
    throw new Error('Invalid stable version');
  }
  const parts = version.split('.').map(Number);
  if (parts.some(n => n > 65535)) throw new Error('Unsupported version component');
  return parts;
}

export function newerVersion(candidate: string, current: string): boolean {
  const a = versionParts(candidate);
  const b = versionParts(current);
  return (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0;
}

export function artifactName(version: string, target: UpdateTarget): string {
  versionParts(version);
  return `PartyVibeIDE-${version}-${target === 'mac-arm64' ? 'mac-arm64.zip' : 'win-x64-setup.exe'}`;
}

function decode(value: string, bytes?: number): Buffer {
  if (typeof value !== 'string') throw new Error('Missing base64 value');
  const buffer = Buffer.from(value, 'base64');
  if (buffer.toString('base64') !== value || (bytes !== undefined && bytes !== buffer.length)) {
    throw new Error('Invalid base64 value');
  }
  return buffer;
}

const MAX_MANIFEST = 32 * 1024;

// The signer and the desktop use this same parser. Never derive a URL from a feed field.
export function verifyManifest(text: string, publicKey: string, target: UpdateTarget, now: number): DesktopRelease {
  if (Buffer.byteLength(text) > MAX_MANIFEST) throw new Error('Manifest too large');
  const envelope = JSON.parse(text);
  const payload = decode(envelope.payload);
  const key = createPublicKey(publicKey);
  if (key.asymmetricKeyType !== 'ed25519' || !verify(null, payload, key, decode(envelope.signature, 64))) {
    throw new Error('Invalid desktop update signature');
  }
  const { schema, channel, version, revision, fingerprint, notes, expiresAt, artifacts } = JSON.parse(payload.toString('utf8'));
  if (schema !== 1 || channel !== 'stable' ||
      typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision) ||
      typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint) ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= now ||
      typeof notes !== 'string' || notes.length > 4000) {
    throw new Error('Invalid or expired desktop release');
  }
  for (const platform of ['mac-arm64', 'win-x64'] as const) {
    const file = artifacts[platform];
    if (file.name !== artifactName(version, platform) || !Number.isSafeInteger(file.size) ||
        file.size < 1 || file.size > 2 ** 31) throw new Error('Invalid release artifact');
    decode(file.sha512, 64);
  }
  const { name, size, sha512 } = artifacts[target];
  return { version, revision, fingerprint, notes, artifact: { name, size, sha512 } };
}

export async function readManifest(response: Response): Promise<string> {
  if (response.status !== 200 || !response.body) throw new Error('Cannot read update channel');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > MAX_MANIFEST) throw new Error('Manifest too large');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function verifyArtifact(file: string, artifact: DesktopRelease['artifact']): Promise<void> {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size !== artifact.size) throw new Error('Unexpected update file size');
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest('base64') !== artifact.sha512) throw new Error('Update checksum mismatch');
}
