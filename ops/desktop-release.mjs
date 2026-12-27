// `preflight` reads tracked inputs only. All other commands require a protected
// workflow dispatch; prepare modifies a disposable native runner checkout.
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, lstat, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { desktopFingerprint } from './desktop-dispatch.mjs';
import {
  artifactName, newerVersion, readManifest, updateOrigin, verifyManifest,
} from '../apps/desktop/src/main/update-manifest.ts';

const desktop = 'apps/desktop';
const git = (...args) => execFileSync('git', args, {
  encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_TERMINAL_PROMPT: '0' },
}).trim();

// Report setting names and formats only. In particular, URL parser errors can
// include the original input, and createPublicKey also accepts private PEMs.
function publicIssues({ origin, publicKey, publisher }, requirePublisher = true) {
  const issues = [];
  try {
    updateOrigin(origin);
  } catch {
    issues.push('UPDATE_ORIGIN (HTTPS origin only, no path or trailing slash)');
  }
  try {
    if (!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----(?:\r?\n)?$/.test(publicKey)
      || createPublicKey(publicKey).asymmetricKeyType !== 'ed25519') throw new Error();
  } catch {
    issues.push('UPDATE_PUBLIC_KEY (one Ed25519 SPKI public PEM with real line breaks)');
  }
  if (requirePublisher && (typeof publisher !== 'string' || publisher !== publisher.trim() ||
      /[\r\n]/.test(publisher) || !/(^|,\s*)CN=\S/.test(publisher))) {
    issues.push('WINDOWS_PUBLISHER (exact full Authenticode certificate subject including CN=)');
  }
  return issues;
}

function requirePublic(settings, requirePublisher = true) {
  const issues = publicIssues(settings, requirePublisher);
  if (issues.length) throw new Error(`Missing or invalid repository variables: ${issues.join('; ')}`);
}

function trackedInputs(revision = git('rev-parse', 'HEAD')) {
  const fingerprint = desktopFingerprint(process.cwd(), revision);
  const { version } = JSON.parse(git('show', `${revision}:apps/desktop/package.json`));
  // Validate the package version with the same bounds used by installed clients.
  newerVersion(version, '0.0.0');
  return { revision, fingerprint, version };
}

async function preflight(settings) {
  const { revision, fingerprint, version } = trackedInputs();
  const issues = publicIssues(settings);
  const summary = [
    '### Read-only desktop preflight',
    `- Commit: \`${revision}\` · desktop package: \`${version}\` (not a reservation)`,
    `- Desktop input fingerprint (including the native TUI): \`${fingerprint}\``,
    ...(issues.length
      ? ['- **Signed release blocked** — missing or invalid public repository variables:', ...issues.map(issue => `  - ${issue}`)]
      : ['- Public repository variables passed local format checks.']),
    '- No dispatch, signing, upload or promotion. Protected environments, credentials and storage were not checked.',
    '- The deployment host must reserve and dispatch the signed version. See `ops/desktop-updates.md` for setup.',
  ].join('\n');
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n\n`);
}

function requireSigningEnvironment() {
  const mac = process.platform === 'darwin' && process.arch === 'arm64';
  if (!mac && !(process.platform === 'win32' && process.arch === 'x64')) {
    throw new Error('Signing requires a native mac-arm64 or win-x64 runner');
  }
  // The workflow passes presence flags, not signing credentials, to this step.
  const required = ['CSC_LINK', 'CSC_KEY_PASSWORD'];
  if (mac) required.push('APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID');
  const missing = required.filter(name => process.env[`HAS_${name}`] !== 'true');
  if (missing.length) {
    throw new Error(`Missing secrets in desktop-sign-${mac ? 'mac-arm64' : 'win-x64'}: ${missing.join(', ')}`);
  }
}

function candidate(renew) {
  const { REVISION: revision, VERSION: version, FINGERPRINT: fingerprint } = process.env;
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || process.env.GITHUB_REPOSITORY !== 'fenazemax/partyVibeIDE'
    || process.env.GITHUB_REF !== 'refs/heads/master' || git('rev-parse', 'HEAD') !== process.env.GITHUB_SHA) {
    throw new Error('Expected a workflow dispatch on the checked-out upstream master commit');
  }
  if (!/^[a-f0-9]{40}$/.test(revision) || !/^[a-f0-9]{64}$/.test(fingerprint)) {
    throw new Error('Expected a full lowercase revision and SHA-256 desktop fingerprint');
  }
  // A renewal names an older release; the signed channel and its ETag authorize it.
  if (renew) return { version, revision, fingerprint };
  if (revision !== process.env.GITHUB_SHA) throw new Error('Dispatched revision does not match upstream master');
  const head = trackedInputs(revision);
  if (fingerprint !== head.fingerprint) throw new Error('Desktop fingerprint mismatch; check the deployment host input rules');
  if (!newerVersion(version, head.version)) throw new Error('Reserved version must exceed the desktop package version');
  return { version, revision, fingerprint, notes: git('log', '-1', '--format=%s', revision).slice(0, 4000) };
}

export async function prepareBuild(root, version, settings) {
  requirePublic(settings);
  const { origin, publicKey, publisher } = settings;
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
    dmg: { sign: true },
    win: { signtoolOptions: { publisherName: publisher, signingHashAlgorithms: ['sha256'] } },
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
  requirePublic({ origin, publicKey }, false);
  const missing = [];
  if (!privateKey?.trim()) missing.push('UPDATE_PRIVATE_KEY');
  if (!token || !/^[!-~]+$/.test(token)) missing.push('UPDATE_UPLOAD_TOKEN');
  if (missing.length) throw new Error(`Missing or invalid desktop-stable secrets: ${missing.join(', ')}`);
  let signingKey;
  try {
    signingKey = createPrivateKey(privateKey);
    if (!createPublicKey(signingKey).equals(createPublicKey(publicKey))) throw new Error();
  } catch {
    throw new Error('Invalid desktop signature settings: UPDATE_PRIVATE_KEY must be an Ed25519 PEM matching UPDATE_PUBLIC_KEY');
  }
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
      payload: payload.toString('base64'), signature: sign(null, payload, signingKey).toString('base64'),
    });
    verifyManifest(manifest, publicKey, 'mac-arm64', Date.now());
    return manifest;
  };
  let manifest;
  const artifacts = {};
  if (!renew) {
    for (const [target, name] of Object.entries(names)) {
      const file = join(directory, name);
      const info = await lstat(file);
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
    if (previous.status !== 200) throw new Error(`Cannot read stable.json from UPDATE_ORIGIN (HTTP ${previous.status})`);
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
      if (!uploaded.ok && uploaded.status !== 412) throw new Error(`Upload failed: ${name} (HTTP ${uploaded.status})`);
    }
    const check = await get(url);
    if (check.status !== 200 || !check.body || await digest(check.body, size) !== sha512) {
      throw new Error(`Public read failed: ${name} (HTTP ${check.status} or checksum mismatch)`);
    }
  }
  await assertCurrent();
  const promoted = await put(channel, manifest, {
    ...condition, 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
  });
  if (!promoted.ok) throw new Error(`Channel changed or promotion failed (HTTP ${promoted.status})`);
  try {
    const published = await get(channel);
    if (await readManifest(published) !== manifest || !/^"[^"]+"$/.test(published.headers.get('etag'))) throw new Error();
  } catch {
    throw new Error('Promotion read-back failed (content or strong stable ETag); reconcile before retry');
  }
  return manifest;
}

async function main(command) {
  const { UPDATE_ORIGIN: origin, UPDATE_PUBLIC_KEY: publicKey, WINDOWS_PUBLISHER: publisher } = process.env;
  const settings = { origin, publicKey, publisher };
  if (command === 'preflight') return preflight(settings);
  const renew = command === 'renew';
  const release = candidate(renew);
  switch (command) {
    case 'check':
      requirePublic(settings);
      console.log(`Verified desktop ${release.version} at ${release.revision}`);
      break;
    case 'prepare':
      requireSigningEnvironment();
      await prepareBuild(desktop, release.version, settings);
      break;
    case 'renew':
    case 'promote':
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
    default: throw new Error('Expected preflight, check, prepare, promote or renew');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv[2]);
}
