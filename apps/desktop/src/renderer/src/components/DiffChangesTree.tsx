import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  Folder,
  FolderOpen,
  Lock,
} from 'lucide-react';
import type { DiffFileSummary } from '@partyvibe/shared';
import { buildDiffTree, diffStatusLetter, type DiffTreeNode } from '../utils/diffTree';

interface DiffChangesTreeProps {
  files: DiffFileSummary[];
  selectedPath: string | null;
  overlaps: Map<string, string[]>;
  onSelect: (file: DiffFileSummary) => void;
}

function statusClass(status: DiffFileSummary['status']): string {
  if (status === '?' || status === 'A') return 'text-[var(--sem-add)]';
  if (status === 'D') return 'text-[var(--sem-del)]';
  return 'text-[var(--sem-warn)]';
}

export function DiffChangesTree({
  files,
  selectedPath,
  overlaps,
  onSelect,
}: DiffChangesTreeProps) {
  const tree = useMemo(() => buildDiffTree(files), [files]);
  const [expanded, setExpanded] = useState(true);
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());

  const toggleDir = (path: string) => {
    setCollapsedDirs((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const renderNodes = (nodes: DiffTreeNode[], depth: number) =>
    nodes.map((node) => {
      if (node.kind === 'dir') {
        const open = !collapsedDirs.has(node.path);
        return (
          <div key={`dir:${node.path}`}>
            <button
              type="button"
              aria-expanded={open}
              onClick={() => toggleDir(node.path)}
              style={{ paddingLeft: `${depth * 14 + 8}px` }}
              className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {open ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              )}
              {open ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              )}
              <span className="truncate">{node.name}</span>
            </button>
            {open && renderNodes(node.children, depth + 1)}
          </div>
        );
      }

      const file = node.file;
      const slash = node.path.lastIndexOf('/');
      const parentPath = slash >= 0 ? node.path.slice(0, slash) : '';
      const selected = selectedPath === file.path;
      const overlapOwners = overlaps.get(file.path);
      const title = [
        file.path,
        `статус: ${diffStatusLetter(file.status)}`,
        `+${file.additions} -${file.deletions}`,
        overlapOwners?.length ? `общие файлы: ${overlapOwners.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return (
        <button
          key={`file:${node.path}`}
          type="button"
          title={title}
          onClick={() => onSelect(file)}
          style={{ paddingLeft: `${depth * 14 + 24}px` }}
          className={`flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-[12.5px] transition-colors duration-150 ${
            selected
              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <span className={`shrink-0 truncate ${selected ? 'text-[var(--text-primary)]' : ''}`}>
            {node.name}
          </span>
          {parentPath && (
            <span className="min-w-0 truncate text-[11px] text-[var(--text-muted)]">
              {parentPath}
            </span>
          )}
          {overlapOwners?.length ? (
            <span className="max-w-24 shrink-0 truncate text-[10px] text-[var(--sem-warn)]">
              {overlapOwners[0]}
            </span>
          ) : null}
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {file.isSecret && (
              <span title="Скрыто от друзей политикой приватности">
                <Lock className="h-3 w-3 shrink-0 text-[var(--sem-warn)]" />
              </span>
            )}
            <span className={`w-3 text-center font-mono-code text-[12px] font-medium ${statusClass(file.status)}`}>
              {diffStatusLetter(file.status)}
            </span>
          </span>
        </button>
      );
    });

  return (
    <div className="text-[12px]">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[12px] font-medium text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
      >
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        )}
        <span>Изменения</span>
        <span className="ml-auto min-w-5 rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-center text-[10px] font-semibold text-white">
          {files.length}
        </span>
      </button>
      {expanded &&
        (files.length === 0 ? (
          <div className="px-3 py-1 text-[11.5px] text-[var(--text-muted)]">Нет изменений</div>
        ) : (
          <div className="mt-0.5 space-y-0.5">{renderNodes(tree, 0)}</div>
        ))}
    </div>
  );
}
