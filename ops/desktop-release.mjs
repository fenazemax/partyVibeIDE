// Run from the repo root on a disposable Actions checkout. No signing secrets at build time
// except the certificate for the native platform being packaged.
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, sign } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { desktopFingerprint } from './desktop-dispatch.mjs';
import {
  artifactName, newerVersion, readManifest, updateOrigin, verifyManifest,
} from '../apps/desktop/src/main/update-manifest.ts';

const desktop = 'apps/desktop';
const pkgPath = join(desktop, 'package.json');
const git = (...args) => execFileSync('git', args, {
  encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_TERMINAL_PROMPT: '0' },
}).trim();

async function candidate() {
  const { REVISION: revision, VERSION: version, FINGERPRINT: fingerprint } = process.env;
  if (process.env.GITHUB_REPOSITORY !== 'fenazemax/partyVibeIDE' || process.env.GITHUB_REF !== 'refs/heads/master' ||
      !/^[a-f0-9]{40}$/.test(revision) || revision !== process.env.GITHUB_SHA || git('rev-parse', 'HEAD') !== revision ||
      !/^[a-f0-9]{64}$/.test(fingerprint) || await desktopFingerprint(process.cwd(), revision) !== fingerprint) {
    throw new Error('Expected the dispatched upstream master revision and matching desktop inputs');
  }
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
  if (!newerVersion(version, pkg.version)) throw new Error('Expected a new desktop version');
  return { version, revision, fingerprint, notes: git('log', '-1', '--format=%s', revision).slice(0, 4000) };
}

export async function prepareBuild(root, version, { origin, publicKey, publisher }) {
  updateOrigin(origin);
  if (!publicKey.startsWith('-----BEGIN PUBLIC KEY-----') || createPublicKey(publicKey).asymmetricKeyType !== 'ed25519' ||
      !publisher?.trim()) throw new Error('Missing desktop verification settings');
  const path = join(root, 'package.json');
  const pkg = JSON.parse(await readFile(path, 'utf8'));
  if (!newerVersion(version, pkg.version)) throw new Error('Invalid release version');
  pkg.version = version;
  pkg.partyvibeUpdate = { origin, publicKey, publisher };
  await writeFile(path, JSON.stringify(pkg, null, 2) + '\n');
  // Keep ordinary developer packages and the existing tag workflow off the stable channel.
  await writeFile(join(root, 'electron-builder.update.json'), JSON.stringify({
    extends: './electron-builder.yml',
    forceCodeSigning: true,
    publish: { provider: 'generic', url: `${origin}/v${version}/` },
    mac: { target: ['dmg', 'zip'], notarize: true },
    win: { signtoolOptions: { publisherName: publisher } },
  }));
}

async function digest(stream, size) {
  const hash = createHash('sha512');
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > size) throw new Error('Oversized release artifact');
    hash.update(chunk);
  }
  if (bytes !== size) throw new Error('Incomplete release artifact');
  return hash.digest('base64');
}

// Storage contract: public HTTPS reads, authenticated conditional PUT. Artifacts are
// immutable. A retry may reuse bytes already present only after reading them back.
export async function promoteRelease(release, { directory, origin, publicKey, privateKey, token, assertCurrent, renew = false }, request = fetch) {
  updateOrigin(origin);
  if (!token || !privateKey || !publicKey) throw new Error('Missing promotion credentials');
  const { version } = release;
  const names = {
    'mac-arm64': artifactName(version, 'mac-arm64'),
    'win-x64': artifactName(version, 'win-x64'),
    dmg: `PartyVibeIDE-${version}-mac-arm64.dmg`,
    portable: `PartyVibeIDE-${version}-win-x64-portable.exe`,
  };
  const signRelease = body => {
    const payload = Buffer.from(JSON.stringify({ ...body, expiresAt: Date.now() + 30 * 86400_000 }));
    const manifest = JSON.stringify({
      payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64'),
    });
    verifyManifest(manifest, publicKey, 'mac-arm64', Date.now());
    return manifest;
  };
  let manifest;
  const artifacts = {};
  if (!renew) {
    for (const [target, name] of Object.entries(names)) {
      const file = join(directory, name);
      const info = await stat(file);
      if (!info.isFile() || !info.size) throw new Error(`Missing ${name}`);
      artifacts[target] = { name, size: info.size, sha512: await digest(createReadStream(file), info.size) };
    }
    manifest = signRelease({ ...release, schema: 1, channel: 'stable', artifacts });
  }
  const get = url => request(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(600_000) });
  const put = (url, body, headers) => request(url, {
    method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(600_000), body, duplex: 'half',
    headers: { Authorization: `Bearer ${token}`, ...headers },
  });
  const channel = `${origin}/stable.json`;
  const previous = await get(channel);
  const condition = {};
  if (previous.status === 404) {
    if (renew) throw new Error('No signed release to renew');
    condition['If-None-Match'] = '*';
  } else {
    const etag = previous.headers.get('etag');
    if (!etag || !/^"[^"]+"$/.test(etag)) throw new Error('Missing strong stable ETag');
    // Even an expired signed release still reserves its version.
    const text = await readManifest(previous);
    const current = verifyManifest(text, publicKey, 'mac-arm64', 0);
    if (renew) {
      if (current.version !== version || current.revision !== release.revision || current.fingerprint !== release.fingerprint) {
        throw new Error('Renewal does not match the current signed release');
      }
      const body = JSON.parse(Buffer.from(JSON.parse(text).payload, 'base64').toString('utf8'));
      for (const [target, name] of Object.entries(names)) {
        const file = body.artifacts[target];
        if (file?.name !== name || !Number.isSafeInteger(file.size) || file.size <= 0) throw new Error('Invalid renewal artifact');
        artifacts[target] = file;
      }
      manifest = signRelease(body);
    } else if (!newerVersion(version, current.version)) throw new Error('Refusing stale desktop publication');
    condition['If-Match'] = etag;
  }
  await assertCurrent();
  for (const { name, size, sha512 } of Object.values(artifacts)) {
    const url = `${origin}/v${version}/${name}`;
    if (!renew) {
      const uploaded = await put(url, createReadStream(join(directory, name)), {
        'Content-Length': String(size), 'If-None-Match': '*', 'Content-Type': 'application/octet-stream',
      });
      if (!uploaded.ok && uploaded.status !== 412) throw new Error(`Upload failed: ${name}`);
    }
    const check = await get(url);
    if (check.status !== 200 || await digest(check.body, size) !== sha512) throw new Error(`Public read failed: ${name}`);
  }
  await assertCurrent();
  const promoted = await put(channel, manifest, {
    ...condition, 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
  });
  if (!promoted.ok) throw new Error('Channel changed or promotion failed');
  if (await readManifest(await get(channel)) !== manifest) throw new Error('Promotion read-back failed; reconcile before retry');
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const renew = process.argv[2] === 'renew';
  const release = renew
    ? { revision: process.env.REVISION, version: process.env.VERSION, fingerprint: process.env.FINGERPRINT }
    : await candidate();
  const { UPDATE_ORIGIN: origin, UPDATE_PUBLIC_KEY: publicKey, WINDOWS_PUBLISHER: publisher } = process.env;
  switch (process.argv[2]) {
    case 'check':
      console.log(`Verified desktop ${release.version} at ${release.revision}`);
      break;
    case 'prepare':
      await prepareBuild(desktop, release.version, { origin, publicKey, publisher });
      break;
    case 'renew':
    case 'promote':
      if (process.env.GITHUB_REPOSITORY !== 'fenazemax/partyVibeIDE' || process.env.GITHUB_REF !== 'refs/heads/master') {
        throw new Error('Expected upstream master');
      }
      await promoteRelease(release, {
        renew, directory: 'artifacts', origin, publicKey, privateKey: process.env.UPDATE_PRIVATE_KEY,
        token: process.env.UPDATE_UPLOAD_TOKEN,
        assertCurrent() {
          if (renew) return; // Only the current signed channel and its ETag authorize renewal.
          git('fetch', '--no-tags', '--depth=1', '--no-recurse-submodules',
            'https://github.com/fenazemax/partyVibeIDE.git', 'refs/heads/master');
          const head = git('rev-parse', 'FETCH_HEAD');
          if (desktopFingerprint(process.cwd(), head) !== release.fingerprint) {
            throw new Error('Upstream desktop inputs changed; skipping superseded build');
          }
        },
      });
      console.log(`Published desktop ${release.version} at ${release.revision}`);
      break;
    default: throw new Error('Expected check, prepare, promote or renew');
  }
}
