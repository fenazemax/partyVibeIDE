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
  const byName = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  if (byName !== 0) return byName;
  // Numeric collation treats names like "01" and "1" as equal; tie-break on the
  // raw name and path so the tree does not depend on the input file order.
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  return 0;
}

function sortTree(nodes: DiffTreeNode[]): void {
  nodes.sort(compareNodes);
  for (const node of nodes) {
    if (node.kind === 'dir') sortTree(node.children);
  }
}

/**
 * Builds a VS Code-like collapsible folder tree from the flat git diff summary.
 * Paths use forward slashes; Windows separators are normalized defensively.
 */
function isPreferredFile(candidate: DiffFileSummary, current: DiffFileSummary): boolean {
  if (candidate.path !== current.path) return candidate.path < current.path;
  if (candidate.status !== current.status) return candidate.status < current.status;
  if (candidate.additions !== current.additions) return candidate.additions < current.additions;
  if (candidate.deletions !== current.deletions) return candidate.deletions < current.deletions;
  return candidate.isSecret === false && current.isSecret === true;
}

export function buildDiffTree(files: readonly DiffFileSummary[]): DiffTreeNode[] {
  const roots: DiffTreeNode[] = [];
  const directories = new Map<string, Extract<DiffTreeNode, { kind: 'dir' }>>();
  const seen = new Map<string, DiffFileSummary>();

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
    const current = seen.get(normalized);
    if (!current || isPreferredFile(file, current)) seen.set(normalized, file);
  }

  for (const [normalized, file] of seen) {
    const segments = normalized.split('/').filter(Boolean);
    const name = segments.pop();
    if (!name) continue;
    childrenFor(segments).push({
      kind: 'file',
      name,
      path: normalized,
      file,
    });
  }

  sortTree(roots);
  return roots;
}

export function diffStatusLetter(status: DiffFileStatus): string {
  return status === '?' ? 'U' : status;
}
