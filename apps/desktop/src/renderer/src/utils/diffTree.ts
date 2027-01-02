import type { DiffFileStatus, DiffFileSummary } from '@partyvibe/shared';

export type DiffTreeNode =
  | {
      kind: 'dir';
      name: string;
      path: string;
      children: DiffTreeNode[];
    }
  | {
      kind: 'file';
      name: string;
      path: string;
      file: DiffFileSummary;
    };

function compareNodes(a: DiffTreeNode, b: DiffTreeNode): number {
  if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
  const collated = a.name.localeCompare(b.name, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
  if (collated !== 0) return collated;
  // Numeric/case-insensitive collation treats e.g. "0/a" and "00/a" as equal;
  // fall back to code-unit order so the tree stays independent of input order.
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function sortTree(nodes: DiffTreeNode[]): void {
  nodes.sort(compareNodes);
  for (const node of nodes) {
    if (node.kind === 'dir') sortTree(node.children);
  }
}

function compareFileSummaries(a: DiffFileSummary, b: DiffFileSummary): number {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  if (a.status !== b.status) return a.status < b.status ? -1 : 1;
  if (a.additions !== b.additions) return a.additions - b.additions;
  if (a.deletions !== b.deletions) return a.deletions - b.deletions;
  return Number(a.isSecret) - Number(b.isSecret);
}

/**
 * Builds a VS Code-like collapsible folder tree from the flat git diff summary.
 * Paths use forward slashes; Windows separators are normalized defensively.
 */
export function buildDiffTree(files: readonly DiffFileSummary[]): DiffTreeNode[] {
  const roots: DiffTreeNode[] = [];
  const directories = new Map<string, Extract<DiffTreeNode, { kind: 'dir' }>>();
  const leaves = new Map<string, Extract<DiffTreeNode, { kind: 'file' }>>();

  const childrenFor = (segments: string[]): DiffTreeNode[] => {
    let children = roots;
    let currentPath = '';
    for (const segment of segments) {
      currentPath = currentPath ? `${currentPath}/${segment}` : segment;
      let directory = directories.get(currentPath);
      if (!directory) {
        directory = { kind: 'dir', name: segment, path: currentPath, children: [] };
        directories.set(currentPath, directory);
        children.push(directory);
      }
      children = directory.children;
    }
    return children;
  };

  for (const file of files) {
    const normalized = file.path.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized) continue;
    const existing = leaves.get(normalized);
    if (existing) {
      // Pick a deterministic representative when several raw paths normalize
      // to the same tree path, so input order never changes the result.
      if (compareFileSummaries(file, existing.file) < 0) existing.file = file;
      continue;
    }
    const segments = normalized.split('/').filter(Boolean);
    const name = segments.pop();
    if (!name) continue;
    const leaf: Extract<DiffTreeNode, { kind: 'file' }> = {
      kind: 'file',
      name,
      path: normalized,
      file,
    };
    leaves.set(normalized, leaf);
    childrenFor(segments).push(leaf);
  }

  sortTree(roots);
  return roots;
}

export function diffStatusLetter(status: DiffFileStatus): string {
  return status === '?' ? 'U' : status;
}
