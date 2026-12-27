import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isSecretFile, redactSecrets, sensitivePrompt } from '@partyvibe/shared';
import { readWorktreeFile } from '../daemon/fs-service';
import type { Inspection } from '../daemon/tui/chatgpt';
import { AgentError } from '../daemon/tui/runtime';

const excluded = /^(?:\.|node_modules$|target$|dist$|out$|build$|coverage$)/i;
const ambiguous = /[\\:\p{Cc}\p{Cf}]|[. ]$/u;
const maxBytes = 16 * 1024;

// Public worktree IDs are path-based. Scope native history to the actual
// checkout too, without placing a tracking file in the user's repository.
export function checkoutKey(root: string, tree: string): string {
  const directory = lstatSync(root, { bigint: true });
  const git = lstatSync(join(root, '.git'), { bigint: true });
  if (!directory.isDirectory() || !(git.isDirectory() || git.isFile())) {
    throw new AgentError('Open a local Git worktree.');
  }
  return `${tree}#${directory.ino}:${directory.birthtimeNs}:${git.ino}:${git.birthtimeNs}`;
}

function allowed(name: string): boolean {
  return Boolean(name && !excluded.test(name) && !ambiguous.test(name) &&
    !isSecretFile(name) && !sensitivePrompt(name));
}

export function checkInspection({ path, tool }: Inspection) {
  if (tool === 'list' && path === '.') return;
  if ((tool !== 'list' && tool !== 'read') || path.length > 300 || !path.split('/').every(allowed)) {
    throw new AgentError('Protected or invalid worktree path. Inspection stopped.');
  }
}

// Called on the owner desktop after permission and worktree revalidation.
// Do not follow links, read hidden files, or provide a shell to the model.
export function inspectWorktree(root: string, inspection: Inspection): string {
  checkInspection(inspection);
  const { path, tool } = inspection;
  let target = resolve(root);
  if (lstatSync(target).isSymbolicLink()) throw new AgentError('Linked worktree root unavailable.');
  const parts = path === '.' ? [] : path.split('/');
  for (const [index, part] of parts.entries()) {
    target = join(target, part);
    const st = lstatSync(target);
    if (index < parts.length - 1 || tool === 'list' ? !st.isDirectory() : !st.isFile() || st.nlink !== 1) {
      throw new AgentError('Only regular worktree files and directories can be inspected.');
    }
  }
  if (realpathSync.native(target) !== join(realpathSync.native(root), ...parts)) {
    throw new AgentError('Use an exact, unlinked worktree path.');
  }
  if (tool === 'list') {
    const entries = readdirSync(target, { withFileTypes: true })
      .filter(item => (item.isDirectory() || item.isFile()) && allowed(item.name))
      .map(item => item.name + (item.isDirectory() ? '/' : '')).sort();
    return JSON.stringify({ entries: entries.slice(0, 100), truncated: entries.length > 100 });
  }
  const { content, isBinary } = readWorktreeFile(root, path);
  const text = redactSecrets(content);
  if (isBinary || sensitivePrompt(text)) {
    throw new AgentError('Binary or sensitive file blocked. Inspection stopped.');
  }
  const bytes = Buffer.from(text);
  return JSON.stringify({ text: bytes.subarray(0, maxBytes).toString('utf8'), truncated: bytes.length > maxBytes });
}
