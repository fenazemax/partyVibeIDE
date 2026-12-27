import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, randomUUID } from 'node:crypto';
import {
  closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync,
  renameSync, rmdirSync, writeFileSync,
} from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const api = 'https://api.github.com/repos/fenazemax/partyVibeIDE';
const sha = /^[0-9a-f]{40}$/;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const rootInputs = new Set([
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', '.pnpmfile.cjs',
  'pnpmfile.cjs', '.node-version', '.nvmrc', 'turbo.json', '.gitattributes',
  'ops/desktop-dispatch.mjs', 'ops/desktop-release.mjs', 'ops/desktop-unsigned.mjs',
]);

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024,
    // Do not pass the dispatch credential or inherited Git repository overrides.
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, GIT_NO_REPLACE_OBJECTS: '1',
      GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0',
    },
  });
}

function desktopInput(path) {
  if (/(^|\/)(docs?|tests?|__tests__|node_modules|\.turbo)\//i.test(path)
    || path.startsWith('apps/tui/target/') || path === 'apps/tui/src/tests.rs'
    || /^(apps\/desktop|packages\/(shared|agent-adapters))\/(dist|out|release|coverage)\//.test(path)
    || /\.(mdx?|rst|tsbuildinfo)$/i.test(path) || /\.(test|spec)\.[^/]+$/i.test(path)) return false;
  return rootInputs.has(path) || /^tsconfig[^/]*\.json$/.test(path)
    || /^(apps\/(desktop|tui)|packages\/(shared|agent-adapters)|patches)\//.test(path)
    || /^\.github\/workflows\/(release|desktop-update|desktop-release)\.ya?ml$/.test(path)
    || /^scripts\/(desktop|release)[-./]/.test(path);
}

// Also used by CI in a detached checkout. Hash the raw mode/type/OID/path records,
// not working tree bytes (line endings, local changes, postinstall output, etc.).
export function desktopFingerprint(checkoutPath, revision) {
  if (typeof revision !== 'string' || !sha.test(revision)) throw new Error('Expected a full commit SHA');
  const hash = createHash('sha256');
  const tree = git(checkoutPath, 'ls-tree', '-r', '-z', '--full-tree', revision);
  for (const record of tree.toString('latin1').split('\0')) {
    if (desktopInput(record.slice(record.indexOf('\t') + 1))) hash.update(`${record}\0`, 'latin1');
  }
  return hash.digest('hex');
}

function master(repo) {
  const read = (...args) => git(repo, ...args).toString().trim();
  const origin = read('remote', 'get-url', 'origin');
  if (!/^(https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)fenazemax\/partyVibeIDE(\.git)?$/i.test(origin))
    throw new Error('Expected the official PartyVibeIDE origin');
  const revision = read('rev-parse', '--verify', 'HEAD^{commit}');
  if (read('symbolic-ref', 'HEAD') !== 'refs/heads/master' || !sha.test(revision)
    || read('show-ref', '--verify', '--hash', 'refs/remotes/origin/master') !== revision)
    throw new Error('Expected master HEAD to match refs/remotes/origin/master');
  return revision;
}

function validVersion(value) {
  // Match the three 16-bit components accepted by the desktop update manifest.
  return typeof value === 'string' && semver.test(value) && value.split('.').every(n => +n <= 65535);
}

function higher(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  const i = left.findIndex((n, i) => n !== right[i]);
  return i < 0 || left[i] > right[i] ? a : b;
}

function nextVersion(floor) {
  const parts = floor.split('.').map(Number);
  for (let i = 2; i >= 0; i--) {
    if (++parts[i] <= 65535) return parts.join('.');
    parts[i] = 0;
  }
  throw new Error('Desktop version overflow');
}

function candidate(value) {
  return value && typeof value.revision === 'string' && sha.test(value.revision)
    && typeof value.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(value.fingerprint)
    && validVersion(value.version);
}

function load(file) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return { schema: 1, highWater: '0.0.0', published: null, pending: null };
  if (!info.isFile()) throw new Error('Expected a regular desktop ledger file');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  const { highWater, published, pending } = state;
  if (state.schema !== 1 || !validVersion(highWater)
    || (published !== null && (!candidate(published) || higher(highWater, published.version) !== highWater))
    || (pending !== null && (!candidate(pending) || pending.version !== highWater
      || published?.version === pending.version || !Number.isSafeInteger(pending.attempts) || pending.attempts < 1
      || !['sending', 'dispatched', 'rejected', 'unknown'].includes(pending.status))))
    throw new Error('Invalid desktop ledger; restore it before dispatching');
  return state;
}

function save(dir, file, state) {
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, { flag: 'wx', mode: 0o600, flush: true });
  renameSync(temp, file);
  if (process.platform !== 'win32') {
    const fd = openSync(dir, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }
}

function plan({ published, pending }, fingerprint) {
  if (published?.fingerprint === fingerprint) return 'unchanged';
  if (pending?.fingerprint !== fingerprint) return 'dispatch';
  if (pending.status === 'dispatched') return 'pending';
  return pending.status === 'rejected' && pending.attempts < 3 ? 'retry' : 'needs-review';
}

// Observation only: neither the authenticated client nor the signed ledger is
// involved. In particular a matching GitHub release cannot acknowledge a build.
async function watchUnsigned(repo, fetchImpl) {
  const revision = master(repo);
  const fingerprint = desktopFingerprint(repo, revision);
  const result = { action: 'watch-unsigned', status: 'waiting for unsigned release', revision, fingerprint };
  let response;
  try {
    response = await fetchImpl(`${api}/releases/latest`, {
      method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(20_000),
      headers: {
        Accept: 'application/vnd.github+json', 'User-Agent': 'PartyVibeIDE', 'X-GitHub-Api-Version': '2026-03-10',
      },
    });
  } catch {
    throw new Error('GitHub release lookup failed');
  }
  if (response.status !== 200 && response.status !== 404)
    throw new Error(`GitHub release lookup failed: HTTP ${response.status}`);
  let release;
  if (response.status === 200) {
    try { release = await response.json(); } catch { throw new Error('Invalid GitHub release response'); }
  }
  if (master(repo) !== revision) throw new Error('master moved during release lookup');
  if (response.status === 404) return result;

  const tag = release?.tag_name;
  if (release?.draft !== false || release.prerelease !== false || typeof tag !== 'string'
    || !tag.startsWith('v') || !validVersion(tag.slice(1)))
    return { ...result, reason: 'invalid production release' };
  const version = tag.slice(1);
  const { assets, target_commitish: releaseRevision } = release;
  const expected = ['mac-arm64.dmg', 'win-x64-setup.exe', 'win-x64-portable.exe'];
  // Releases also include SHA256SUMS.txt. Only installer assets are mandatory.
  if (!Array.isArray(assets)
    || !expected.every(suffix => assets.some(asset => asset?.name === `PartyVibeIDE-${version}-${suffix}`
      && asset.state === 'uploaded' && Number.isSafeInteger(asset.size) && asset.size > 0)))
    return { ...result, version, reason: 'incomplete production assets' };

  // Older releases may name a branch. Never resolve a moving ref as the build
  // revision, or fetch a missing object when GitHub is ahead of the mirror.
  if (typeof releaseRevision !== 'string' || !sha.test(releaseRevision))
    return { ...result, version, reason: 'no release commit SHA' };
  const latest = { ...result, version, releaseRevision };
  if (releaseRevision !== revision) {
    try {
      if (git(repo, 'cat-file', '-t', releaseRevision).toString().trim() !== 'commit')
        return { ...latest, reason: 'release SHA is not a commit' };
      git(repo, 'merge-base', '--is-ancestor', releaseRevision, revision);
    } catch {
      return { ...latest, reason: 'release commit not on mirrored master' };
    }
    if (desktopFingerprint(repo, releaseRevision) !== fingerprint)
      return { ...latest, reason: 'desktop inputs changed' };
  }
  return { ...latest, status: 'published' };
}

function github(token, fetchImpl) {
  if (!token) throw new Error('GH_TOKEN required for dispatch');
  const signal = AbortSignal.timeout(20_000);
  return async (path, reservation) => {
    // Only the three build inputs belong to workflow_dispatch. In particular,
    // never forward ledger status, attempts, run IDs or a renewal request.
    const inputs = reservation && {
      revision: reservation.revision, version: reservation.version, fingerprint: reservation.fingerprint,
    };
    try {
      return await fetchImpl(api + path, {
        method: inputs ? 'POST' : 'GET', signal, redirect: 'error',
        headers: {
          Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2026-03-10', 'Content-Type': 'application/json',
        },
        body: inputs ? JSON.stringify({ ref: 'master', inputs }) : undefined,
      });
    } catch {
      throw new Error('GitHub request failed');
    }
  };
}

async function releaseFloor(request) {
  let floor = '0.0.0';
  for (let page = 1; ; page++) {
    const response = await request(`/releases?per_page=100&page=${page}`);
    if (response.status !== 200) throw new Error(`GitHub release lookup failed: HTTP ${response.status}`);
    const releases = await response.json();
    if (!Array.isArray(releases)) throw new Error('Invalid release list');
    for (const release of releases) {
      if (release.draft) continue;
      const version = release.tag_name.replace(/^v/, '');
      if (!semver.test(version)) continue;
      if (!validVersion(version)) throw new Error('Unsupported published version');
      floor = higher(floor, version);
    }
    if (releases.length < 100) return floor;
  }
}

// The GitHub token must never accompany the public channel request. Reconcile before
// comparing inputs: the last build might have gone live just before a revert.
async function reconcile(repo, state, channel, fetchImpl) {
  const { updateOrigin, readManifest, verifyManifest } = await import('../apps/desktop/src/main/update-manifest.ts');
  const response = await fetchImpl(`${updateOrigin(channel.origin)}/stable.json`, {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404 && !state.published) return false;
  // A signed version stays reserved even after the download window expires.
  const { version, revision, fingerprint } = verifyManifest(await readManifest(response), channel.publicKey, 'mac-arm64', 0);
  const matches = item => item?.version === version && item.revision === revision && item.fingerprint === fingerprint;
  if (matches(state.published)) return false;
  if (state.published && higher(state.published.version, version) === state.published.version) {
    throw new Error('Stable manifest regressed or changed an existing version');
  }
  if (state.pending?.version === version && !matches(state.pending)) throw new Error('Conflicting desktop reservation');
  git(repo, 'merge-base', '--is-ancestor', revision, 'HEAD');
  if (desktopFingerprint(repo, revision) !== fingerprint) throw new Error('Published fingerprint mismatch');
  state.highWater = higher(state.highWater, version);
  state.published = { version, revision, fingerprint, runId: matches(state.pending) ? state.pending.runId : undefined };
  if (state.pending && higher(version, state.pending.version) === version) state.pending = null;
  return true;
}

async function run(repo, dir, [mode, version, revision], token, fetchImpl, channel) {
  const head = master(repo);
  const fingerprint = desktopFingerprint(repo, head);
  const packageVersion = JSON.parse(git(repo, 'cat-file', 'blob', `${head}:apps/desktop/package.json`).toString()).version;
  if (!validVersion(packageVersion)) throw new Error('Expected a three-part desktop package version');
  const file = join(dir, 'desktop-dispatch.json');
  const state = load(file);
  if (channel && (mode === '--dispatch' || mode === '--retry')) {
    if (!channel.origin || !channel.publicKey) throw new Error('Both UPDATE_ORIGIN and UPDATE_PUBLIC_KEY are required');
    if (await reconcile(repo, state, channel, fetchImpl)) save(dir, file, state);
    if (master(repo) !== head) throw new Error('master moved during channel check');
  }
  const { pending, published } = state;
  const action = plan(state, fingerprint);
  const same = pending?.fingerprint === fingerprint;
  const matches = item => item?.version === version && item?.revision === revision;

  if (mode === '--dry-run') {
    return { action: 'dry-run', plan: action, revision: head, fingerprint, packageVersion, ...state };
  }
  if (mode === '--ack-published' || mode === '--retry') {
    if (mode === '--ack-published' && !pending && matches(published)) return { action: 'already-published' };
    if (!same || !matches(pending)) throw new Error('Not the current pending version and revision');
    if (mode === '--ack-published') {
      state.published = { version, revision, fingerprint, runId: pending.runId };
      state.pending = null;
      save(dir, file, state);
      return { action: 'published', ...state.published };
    }
  }
  if (action === 'unchanged') {
    // A revert invalidates outstanding work, but never frees its version.
    if (pending) {
      state.pending = null;
      save(dir, file, state);
    }
    return { action: 'unchanged', revision: head };
  }
  if (mode !== '--retry') {
    if (action === 'pending') return { action, ...pending };
    if (action === 'needs-review')
      throw new Error('Check Actions and publication before explicit --retry or --ack-published');
  }

  const request = github(token, fetchImpl);
  const floor = higher(packageVersion, await releaseFloor(request));
  if (master(repo) !== head) throw new Error('master moved during release lookup');
  const sameCommit = same && pending.revision === head;
  if (sameCommit && higher(floor, pending.version) === floor)
    throw new Error('Reserved version no longer available; reconcile published releases');
  // Once a request could have reached CI, immutable objects may already exist.
  // Only a definitive dispatch rejection makes a version safe to reuse.
  const reuse = sameCommit && pending.status === 'rejected';
  // A crash after the POST but before recording the response must not cause a
  // blind second POST. "sending" and ambiguous failures require reconciliation.
  state.highWater = reuse ? pending.version : nextVersion(higher(floor, state.highWater));
  state.pending = {
    revision: head, fingerprint, version: state.highWater,
    attempts: same ? pending.attempts + 1 : 1, status: 'sending',
  };
  save(dir, file, state);
  let failure = 'Unconfirmed GitHub workflow dispatch';
  try {
    const response = await request('/actions/workflows/desktop-update.yml/dispatches', state.pending);
    if (response.status === 200) {
      const id = (await response.json()).workflow_run_id;
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid run ID');
      state.pending.runId = id;
      state.pending.status = 'dispatched';
    } else if (response.status === 204) {
      state.pending.status = 'dispatched';
    } else {
      failure = `GitHub workflow dispatch failed: HTTP ${response.status}`;
      if ([400, 401, 403, 404, 422, 429].includes(response.status)) state.pending.status = 'rejected';
    }
  } catch {
    // Do not persist or print fetch errors or response bodies containing secrets.
  }
  if (state.pending.status === 'sending') state.pending.status = 'unknown';
  if (state.pending.status !== 'dispatched') state.pending.failure = failure;
  save(dir, file, state);
  if (state.pending.failure) throw new Error(failure);
  return { action: 'dispatched', ...state.pending };
}

/**
 * @param {{checkoutPath:string, stateDir?:string, argv:string[], token?:string,
 *   fetchImpl:(url:string, init:RequestInit)=>Promise<Response>, channel?:{origin:string, publicKey:string}}} options
 */
export async function runDesktopDispatch(options) {
  let { checkoutPath, argv, fetchImpl } = options;
  const [mode, version, revision] = argv;
  if (argv.length === 1 && mode === '--watch-unsigned') return watchUnsigned(checkoutPath, fetchImpl);
  if (!(argv.length === 1 && ['--dry-run', '--dispatch', '--service'].includes(mode))
    && !(argv.length === 3 && ['--retry', '--ack-published'].includes(mode)
      && validVersion(version) && sha.test(revision)))
    throw new Error('Use --watch-unsigned | --dry-run | --dispatch | --service | --retry VERSION SHA | --ack-published VERSION SHA');
  const { stateDir, token, channel } = options;
  if (!stateDir || !isAbsolute(stateDir)) throw new Error('Set an absolute PARTYVIBE_DESKTOP_STATE_DIR');
  const repo = realpathSync(git(checkoutPath, 'rev-parse', '--show-toplevel').toString().replace(/\r?\n$/, ''));
  const dir = realpathSync(stateDir);
  if (dir === repo || dir.startsWith(repo + sep)) throw new Error('Keep the ledger outside the checkout');
  if (mode === '--dry-run') return run(repo, dir, argv);
  if (mode === '--service') {
    // Unlike an operator's --dispatch, unattended polls must never silently
    // fall back to manual publication acknowledgement.
    const settings = { GH_TOKEN: token, UPDATE_ORIGIN: channel?.origin, UPDATE_PUBLIC_KEY: channel?.publicKey };
    const missing = Object.keys(settings).filter(name => !settings[name]?.trim());
    if (missing.length) {
      const plan = await run(repo, dir, ['--dry-run']);
      return { ...plan, status: 'configuration required', missing };
    }
    // A bootstrap 404 has no signature to verify. Check the configured public
    // key before allowing even the first version to be reserved.
    if (!channel.publicKey.startsWith('-----BEGIN PUBLIC KEY-----')
      || createPublicKey(channel.publicKey).asymmetricKeyType !== 'ed25519')
      throw new Error('Expected an Ed25519 UPDATE_PUBLIC_KEY');
    argv = ['--dispatch'];
  }
  const lock = join(dir, 'desktop-dispatch.lock');
  mkdirSync(lock, { mode: 0o700 });
  try {
    return await run(repo, dir, argv, token, fetchImpl, channel);
  } finally {
    rmdirSync(lock);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.getuid?.() === 0) throw new Error('Run desktop dispatch as an unprivileged account');
    const argv = process.argv.slice(2);
    const signed = argv[0] === '--watch-unsigned' ? {} : {
      stateDir: process.env.PARTYVIBE_DESKTOP_STATE_DIR, token: process.env.GH_TOKEN,
      channel: process.env.UPDATE_ORIGIN || process.env.UPDATE_PUBLIC_KEY
        ? { origin: process.env.UPDATE_ORIGIN, publicKey: process.env.UPDATE_PUBLIC_KEY } : undefined,
    };
    console.log(JSON.stringify(await runDesktopDispatch({
      checkoutPath: process.cwd(), argv, fetchImpl: fetch, ...signed,
    })));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
