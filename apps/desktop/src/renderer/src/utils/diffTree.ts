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
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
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
export function buildDiffTree(files: readonly DiffFileSummary[]): DiffTreeNode[] {
  const roots: DiffTreeNode[] = [];
  const directories = new Map<string, Extract<DiffTreeNode, { kind: 'dir' }>>();
  const seen = new Set<string>();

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
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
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
