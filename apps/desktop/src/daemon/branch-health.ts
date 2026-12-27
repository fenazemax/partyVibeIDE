import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { BranchHealthInfo } from '../preload/collaboration';

const execFileAsync = promisify(execFile);
const PREFIX = 'refs/remotes/';

// Never forward Git errors: stderr, command lines and even config values may contain credentials.
async function git(cwd: string, args: string[], network = false): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', [
      '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
      '-c', 'credential.interactive=false', ...args,
    ], {
      cwd,
      windowsHide: true,
      timeout: network ? 20_000 : 6_000,
      killSignal: 'SIGKILL',
      maxBuffer: 2 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_OPTIONAL_LOCKS: '0',
        GIT_NO_LAZY_FETCH: '1',
        GIT_ALLOW_PROTOCOL: network ? 'file:git:http:https:ssh' : '',
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
        GIT_ASKPASS: '',
        SSH_ASKPASS: '',
        SSH_ASKPASS_REQUIRE: 'never',
        GIT_SSH_COMMAND: 'ssh -oBatchMode=yes -oStrictHostKeyChecking=yes -oUpdateHostKeys=no -oConnectTimeout=10',
      },
    });
    return stdout;
  } catch {
    return null;
  }
}

function trackingRefs(output: string, config: string | null, requested?: string) {
  const configured = new Set(config?.split('\0').filter(Boolean));
  const canFetch = (remote: string) => configured.has(`remote.${remote}.url`);
  const refs = new Set<string>();
  const heads = new Map<string, string>();
  const remotes = new Set(['upstream', 'origin']);
  for (const line of output.split(/\r?\n/)) {
    const [ref, target] = line.split('\t');
    if (!ref.startsWith(PREFIX)) continue;
    const name = ref.slice(PREFIX.length);
    const match = /^([a-zA-Z0-9_][a-zA-Z0-9_.-]*)\/(.+)$/.exec(name);
    if (!match) continue;
    const [, remote, branch] = match;
    remotes.add(remote);
    if (target) {
      if (branch === 'HEAD' && target.startsWith(`${PREFIX}${remote}/`)) {
        heads.set(name, target.slice(PREFIX.length));
      }
    } else if (branch !== 'HEAD') {
      refs.add(name);
    }
  }

  // Resolve HEAD aliases to concrete tracking refs. Don't guess an unrelated feature branch.
  let base: string | null = null;
  if (requested !== undefined) {
    const name = heads.get(requested) ?? requested;
    if (refs.has(name)) base = name;
  } else {
    for (const remote of remotes) {
      // A removed remote may leave stale tracking refs behind after a refspec change.
      if (configured.size && !canFetch(remote)) continue;
      const head = heads.get(`${remote}/HEAD`);
      base = [head, `${remote}/master`, `${remote}/main`].find((name) => name && refs.has(name)) ?? null;
      if (base) break;
    }
  }
  const remote = base?.split('/')[0];
  return { bases: [...refs], base, remote: remote && canFetch(remote) ? remote : null };
}

// Invert only exact branch mappings and Git's standard branch wildcard. Never guess a
// source from a tracking name: e.g. origin/main can actually track refs/heads/trunk.
function fetchSource(config: string | null, remote: string, base: string): string | null {
  const destination = `${PREFIX}${base}`;
  let source: string | null = null;
  for (const record of config?.split('\0') ?? []) {
    if (!record) continue;
    const entry = /^(remote\..+\.fetch)\n(.+)$/.exec(record);
    if (!entry) return null;
    const ours = entry[1] === `remote.${remote}.fetch`;
    const mapping = /^\+?([^:]+):([^:]+)$/.exec(entry[2]);
    if (!mapping) {
      if (ours) return null; // Negative or destination-less refspec.
      continue;
    }
    const [, from, to] = mapping;
    const [prefix, suffix, extra] = to.split('*');
    if (extra !== undefined) return null;
    const matches = suffix === undefined
      ? to === destination
      : destination.startsWith(prefix) && destination.endsWith(suffix);
    if (!matches) continue;
    // A second matching rule, even from another remote, makes ownership uncertain.
    if (!ours || source) return null;
    if (from === 'refs/heads/*' && to === `${PREFIX}${remote}/*`) {
      source = `refs/heads/${base.slice(remote.length + 1)}`;
    } else if (to === destination && from.startsWith('refs/heads/') && !from.includes('*')) {
      source = from;
    } else {
      return null;
    }
  }
  return source;
}

export async function branchHealth(cwd: string, base?: string, fetchRemote?: boolean): Promise<BranchHealthInfo> {
  const info: BranchHealthInfo = {
    bases: [], base: null, remote: null, branch: null, ahead: null, behind: null, dirty: null,
    status: 'unavailable', fetch: 'skipped',
  };
  const [refs, config, mappings] = await Promise.all([
    git(cwd, ['for-each-ref', '--format=%(refname)%09%(symref)', PREFIX]),
    git(cwd, ['config', '--null', '--name-only', '--get-regexp', '^remote\\..*\\.url$']),
    git(cwd, ['config', '--null', '--get-regexp', '^remote\\..*\\.fetch$']),
  ]);
  if (refs === null) return info;
  Object.assign(info, trackingRefs(refs, config, base));
  const source = info.base && info.remote && fetchSource(mappings, info.remote, info.base);
  if (!source) info.remote = null;
  if (source && info.base && info.remote && fetchRemote === true &&
      await git(cwd, ['check-ref-format', source]) !== null) {
    // Disable Git's implicit mappings and update only the selected tracking ref.
    const result = await git(cwd, [
      '-c', `remote.${info.remote}.followRemoteHEAD=never`,
      'fetch', '--quiet', '--no-tags', '--no-prune', '--no-recurse-submodules',
      '--no-write-fetch-head', '--no-auto-maintenance', '--refmap=', '--', info.remote,
      `+${source}:${PREFIX}${info.base}`,
    ], true);
    info.fetch = result === null ? 'failed' : 'ok';
  }

  const status = await git(cwd, [
    'status', '--porcelain=v2', '-z', '--branch', '--no-ahead-behind', '--no-renames', '--untracked-files=normal',
  ]);
  if (status === null) return info;
  const records = status.split('\0');
  info.dirty = records.some((record) => record && !record.startsWith('# '));
  const head = records.find((line) => line.startsWith('# branch.head '))?.slice('# branch.head '.length);
  info.branch = head && head !== '(detached)' ? head : null;
  if (!info.base) {
    info.status = base === undefined ? 'no-base' : 'invalid-base';
    return info;
  }
  if (records.includes('# branch.oid (initial)')) {
    info.status = 'unborn';
    return info;
  }

  const counts = await git(cwd, ['rev-list', '--left-right', '--count', `HEAD...${PREFIX}${info.base}`, '--']);
  const match = counts?.trim().match(/^(\d+)\s+(\d+)$/);
  if (!match) return info;
  info.ahead = Number(match[1]);
  info.behind = Number(match[2]);
  info.status = info.behind ? (info.ahead ? 'diverged' : 'behind') : (info.ahead ? 'ahead' : 'up-to-date');
  return info;
}
