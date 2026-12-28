import { useCallback, useEffect, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { DiffFileSummary, GitCommitSummary, WorktreeInfo } from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import { formatUiError } from '../utils/errors';
import { CommitGraph } from './CommitGraph';
import { DiffChangesTree } from './DiffChangesTree';

function formatCommitError(error: unknown, action = 'создать коммит'): string {
  return formatUiError(
    error,
    action === 'создать коммит'
      ? { action, context: 'git-commit' }
      : { action },
  );
}

export function DiffSourceControlPanel({
  worktree,
  files,
  selectedPath,
  overlaps,
  onSelect,
  onCommitted,
}: {
  worktree: WorktreeInfo;
  files: DiffFileSummary[];
  selectedPath: string | null;
  overlaps: Map<string, string[]>;
  onSelect: (file: DiffFileSummary) => void;
  onCommitted: () => Promise<void> | void;
}) {
  const worktreePath = worktree.path;
  const [message, setMessage] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState('');
  const [commits, setCommits] = useState<GitCommitSummary[]>([]);
  const [graphLoading, setGraphLoading] = useState(false);
  const [graphError, setGraphError] = useState('');

  const loadGraph = useCallback(async () => {
    setGraphLoading(true);
    setGraphError('');
    try {
      const items = await window.partyvibe.gitLog(worktreePath);
      setCommits(items);
    } catch (error) {
      setGraphError(formatCommitError(error, 'загрузить историю коммитов'));
    } finally {
      setGraphLoading(false);
    }
  }, [worktreePath]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph, files]);

  useEffect(() => {
    setMessage('');
    setCommitError('');
    setMenuOpen(false);
  }, [worktreePath]);

  const canCommit = files.length > 0 && Boolean(message.trim()) && !committing;

  async function commit(stageAll: boolean) {
    if (!canCommit) return;
    setCommitting(true);
    setCommitError('');
    try {
      const result = await window.partyvibe.gitCommit({
        cwd: worktreePath,
        message: message.trim(),
        stageAll,
      });
      setMessage('');
      setMenuOpen(false);
      useAdeStore
        .getState()
        .setToast(result.hash ? `Коммит создан: ${result.hash}` : 'Коммит создан');
      await onCommitted();
      await loadGraph();
    } catch (error) {
      setCommitError(formatCommitError(error));
    } finally {
      setCommitting(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="px-1 pt-1">
        <textarea
          value={message}
          rows={2}
          disabled={committing}
          aria-label="Сообщение коммита"
          placeholder="Сообщение (Ctrl+Enter для фиксации)"
          onChange={(event) => {
            setMessage(event.target.value);
            setCommitError('');
          }}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
              event.preventDefault();
              void commit(true);
            }
          }}
          className="w-full resize-none rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-50"
        />
        <div className="mt-1 flex items-center gap-1">
          <button
            type="button"
            disabled={!canCommit}
            onClick={() => void commit(true)}
            title={files.length === 0 ? 'Нет изменений для коммита' : 'Проиндексировать все изменения и создать коммит'}
            className="inline-flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md bg-[var(--accent)] px-2 py-1.5 text-[12px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-40"
          >
            <Check className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{committing ? 'Фиксация…' : 'Фиксация'}</span>
          </button>
          <button
            type="button"
            disabled={!canCommit}
            aria-label="Другие действия коммита"
            aria-expanded={menuOpen}
            title="Другие действия коммита"
            onClick={() => setMenuOpen((value) => !value)}
            className="inline-flex items-center justify-center rounded-md bg-[var(--accent)] px-1.5 py-1.5 text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-40"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
        {menuOpen && (
          <div className="mt-1 space-y-0.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-1 text-[11.5px]">
            <button
              type="button"
              onClick={() => void commit(true)}
              className="w-full rounded px-2 py-1 text-left text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              Зафиксировать все изменения
            </button>
            <button
              type="button"
              onClick={() => void commit(false)}
              className="w-full rounded px-2 py-1 text-left text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              Зафиксировать только проиндексированные
            </button>
          </div>
        )}
        {commitError && (
          <div role="alert" className="mt-1 break-words text-[11.5px] text-[var(--sem-warn)]">
            {commitError}
          </div>
        )}
      </div>

      <div className="px-1">
        <DiffChangesTree
          files={files}
          selectedPath={selectedPath}
          overlaps={overlaps}
          onSelect={onSelect}
        />
      </div>

      <CommitGraph
        commits={commits}
        loading={graphLoading}
        error={graphError}
        onRefresh={() => void loadGraph()}
      />
    </div>
  );
}
