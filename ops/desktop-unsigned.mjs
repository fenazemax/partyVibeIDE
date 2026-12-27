// GitHub Releases is the distribution channel for manually installed builds.
// The plan reads only committed inputs and tags from a full checkout.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { newerVersion } from '../apps/desktop/src/main/update-manifest.ts';
import { desktopFingerprint } from './desktop-dispatch.mjs';

const pkg = 'apps/desktop/package.json';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

export function releaseVersion(minimum, tags, requested, sameInputs) {
  newerVersion(minimum, '0.0.0');
  const latest = tags.filter(tag => /^v\d+\.\d+\.\d+$/.test(tag))
    .map(tag => tag.slice(1))
    .reduce((max, version) => newerVersion(version, max) ? version : max, '0.0.0');
  if (requested) {
    if (requested !== `v${latest}` || newerVersion(minimum, latest)) throw new Error('Expected the latest version tag');
    return latest;
  }
  if (newerVersion(minimum, latest)) return minimum;
  if (sameInputs(`refs/tags/v${latest}`)) return '';
  const [major, minor, patch] = latest.split('.').map(Number);
  const next = `${major}.${minor}.${patch + 1}`;
  newerVersion(next, latest);
  return next;
}

function main([command, version]) {
  const sha = git('rev-parse', 'HEAD');
  if (process.env.GITHUB_SHA && sha !== process.env.GITHUB_SHA) throw new Error('Unexpected checkout');
  const fingerprint = ref => desktopFingerprint(process.cwd(), git('rev-parse', `${ref}^{commit}`));
  const metadata = JSON.parse(readFileSync(pkg, 'utf8'));
  if ('partyvibeUpdate' in metadata) throw new Error('Unsigned builds must not embed a signed update feed');
  if (command === 'plan') {
    const tag = process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : undefined;
    const tags = git('tag', '--list', 'v*').split('\n');
    console.log(releaseVersion(metadata.version, tags, tag, ref => fingerprint(ref) === fingerprint(sha)));
    return;
  }
  if (newerVersion(metadata.version, version)) throw new Error('Version below the package minimum');
  if (command === 'prepare') {
    // Only the two disposable native runner checkouts are stamped.
    writeFileSync(pkg, `${JSON.stringify({ ...metadata, version }, null, 2)}\n`);
    return;
  }
  if (command !== 'verify') throw new Error('Expected plan, prepare or verify');
  git('fetch', '--no-tags', '--no-recurse-submodules', 'https://github.com/fenazemax/partyVibeIDE.git', 'refs/heads/master');
  git('merge-base', '--is-ancestor', sha, 'FETCH_HEAD');
  if (fingerprint('FETCH_HEAD') !== fingerprint(sha)) throw new Error('Superseded desktop inputs on master');
  const tag = `refs/tags/v${version}`;
  if (git('tag', '--list', `v${version}`) && git('rev-parse', `${tag}^{commit}`) !== sha) {
    throw new Error('Release tag already belongs to another commit');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2));
