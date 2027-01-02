import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  GitPullRequest,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  GITHUB_WATCHER_VALID_AGENTS,
  GITHUB_WATCHER_VALID_DIFFICULTIES,
  GITHUB_WATCHER_VALID_EFFORTS,
  GITHUB_WATCHER_VALID_MERGE_METHODS,
  parseGitHubRepoFromRemoteUrl,
  type GitHubIssueDifficulty,
  type GitHubTokenCheckResult,
  type GitHubWatchedRepoConfig,
  type GitHubWatcherCliAgent,
  type GitHubWatcherEffort,
  type GitHubWatcherMergeMethod,
  type GitHubWatcherSettingsUpdate,
  type GitHubWatcherSnapshot,
  type GitHubWatcherTaskRecord,
} from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import { formatUiError } from '../utils/errors';

const DIFFICULTY_LABELS: Record<GitHubIssueDifficulty, string> = {
  easy: 'difficulty:easy',
  medium: 'difficulty:medium',
  hard: 'difficulty:hard',
};

const AGENT_LABELS: Record<GitHubWatcherCliAgent, string> = {
  opencode: 'OpenCode',
  agy: 'AGY',
  grok: 'Grok CLI',
  claude: 'Claude Code',
  codex: 'Codex',
  kimi: 'Kimi',
};

const MERGE_METHOD_LABELS: Record<GitHubWatcherMergeMethod, string> = {
  squash: 'Squash and merge',
  merge: 'Merge commit',
  rebase: 'Rebase and merge',
};

function formatTimeShort(ts: number | null): string {
  if (!ts) return 'ещё не запускался';
  try {
    return new Date(ts).toLocaleTimeString('ru-RU', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return String(ts);
  }
}

export function GitHubWatcherSettingsSection() {
  const projects = useAdeStore((s) => s.projects);
  const [snapshot, setSnapshot] = useState<GitHubWatcherSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pollingNow, setPollingNow] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [tokenInput, setTokenInput] = useState('');
  const [tokenChecking, setTokenChecking] = useState(false);
  const [tokenCheckResult, setTokenCheckResult] = useState<GitHubTokenCheckResult | null>(null);

  const [trustedLoginsText, setTrustedLoginsText] = useState('');
  const [newAliasKey, setNewAliasKey] = useState('');
  const [newAliasValue, setNewAliasValue] = useState('');
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void window.partyvibe
      .githubWatcherGetSnapshot()
      .then((snap) => {
        if (!active) return;
        setSnapshot(snap);
        setTrustedLoginsText(snap.settings.trustedCommentLogins.join(', '));
      })
      .catch((err) => {
        if (active) setError(formatUiError(err, { fallback: 'Не удалось загрузить настройки GitHub' }));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const unsub = window.partyvibe.onGitHubWatcherState((nextSnap) => {
      setSnapshot(nextSnap);
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const applyPatch = async (patch: GitHubWatcherSettingsUpdate) => {
    setSaving(true);
    setError(null);
    try {
      const next = await window.partyvibe.githubWatcherUpdateSettings(patch);
      setSnapshot(next);
      return next;
    } catch (err) {
      setError(formatUiError(err, { fallback: 'Не удалось сохранить настройки' }));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const detectedProjectRepos = useMemo(() => {
    return projects
      .map((project) => ({
        project,
        repoFullName: parseGitHubRepoFromRemoteUrl(project.remoteUrl),
      }))
      .filter((item): item is { project: (typeof projects)[number]; repoFullName: string } =>
        Boolean(item.repoFullName),
      );
  }, [projects]);

  if (loading || !snapshot) {
    return (
      <div className="flex items-center gap-2 py-8 text-[13px] text-[var(--text-muted)]">
        <Loader2 className="size-4 animate-spin" />
        <span>Загрузка настроек GitHub Watcher…</span>
      </div>
    );
  }

  const { settings } = snapshot;

  const getRepoConfig = (projectId: string, repoFullName: string): GitHubWatchedRepoConfig => {
    return (
      settings.repos.find((r) => r.projectId === projectId) ?? {
        projectId,
        repoFullName,
        enabled: false,
      }
    );
  };

  const updateRepoConfig = (
    projectId: string,
    repoFullName: string,
    patch: Partial<GitHubWatchedRepoConfig>,
  ) => {
    const existing = settings.repos.filter((r) => r.projectId !== projectId);
    const current = getRepoConfig(projectId, repoFullName);
    const nextItem: GitHubWatchedRepoConfig = {
      ...current,
      ...patch,
      projectId,
      repoFullName,
    };
    void applyPatch({ repos: [...existing, nextItem] });
  };

  const handleSaveToken = async () => {
    const trimmed = tokenInput.trim();
    if (!trimmed) return;
    const res = await applyPatch({ githubToken: trimmed });
    if (res) {
      setTokenInput('');
      setTokenCheckResult(null);
    }
  };

  const handleClearToken = async () => {
    const res = await applyPatch({ githubToken: null });
    if (res) {
      setTokenInput('');
      setTokenCheckResult(null);
    }
  };

  const handleVerifyToken = async () => {
    setTokenChecking(true);
    setTokenCheckResult(null);
    try {
      const candidate = tokenInput.trim() ? tokenInput.trim() : undefined;
      const result = await window.partyvibe.githubWatcherVerifyToken(candidate);
      setTokenCheckResult(result);
    } catch (err) {
      setTokenCheckResult({
        ok: false,
        error: formatUiError(err, { fallback: 'Ошибка проверки токена' }),
      });
    } finally {
      setTokenChecking(false);
    }
  };

  const handlePollNow = async () => {
    setPollingNow(true);
    setError(null);
    try {
      const next = await window.partyvibe.githubWatcherPollNow();
      setSnapshot(next);
    } catch (err) {
      setError(formatUiError(err, { fallback: 'Не удалось опросить GitHub' }));
    } finally {
      setPollingNow(false);
    }
  };

  const handleAddAlias = () => {
    const key = newAliasKey.trim();
    const val = newAliasValue.trim();
    if (!key || !val) return;
    void applyPatch({
      modelAliases: {
        ...settings.modelAliases,
        [key]: val,
      },
    });
    setNewAliasKey('');
    setNewAliasValue('');
  };

  const handleDeleteAlias = (key: string) => {
    const next = { ...settings.modelAliases };
    delete next[key];
    void applyPatch({ modelAliases: next });
  };

  const handleMarkFailed = async (taskId: string) => {
    setBusyTaskId(taskId);
    setError(null);
    try {
      const next = await window.partyvibe.githubWatcherMarkFailed(taskId);
      setSnapshot(next);
    } catch (err) {
      setError(formatUiError(err, { fallback: 'Не удалось пометить задачу как failed' }));
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleRetryTask = async (taskId: string) => {
    setBusyTaskId(taskId);
    setError(null);
    try {
      const next = await window.partyvibe.githubWatcherRetryTask(taskId);
      setSnapshot(next);
    } catch (err) {
      setError(formatUiError(err, { fallback: 'Не удалось перезапустить задачу' }));
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleRemoveWorktree = async (taskId: string) => {
    setBusyTaskId(taskId);
    setError(null);
    try {
      const next = await window.partyvibe.githubWatcherRemoveWorktree(taskId);
      setSnapshot(next);
    } catch (err) {
      setError(formatUiError(err, { fallback: 'Не удалось удалить worktree' }));
    } finally {
      setBusyTaskId(null);
    }
  };

  const renderTaskStatus = (task: GitHubWatcherTaskRecord) => {
    if (task.status === 'running') {
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
          <Loader2 className="size-3 animate-spin" />
          В работе
        </span>
      );
    }
    if (task.status === 'done') {
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[var(--sem-add)]/15 px-1.5 py-0.5 text-[11px] font-medium text-[var(--sem-add)]">
          <CheckCircle2 className="size-3" />
          Готово
        </span>
      );
    }
    if (task.status === 'interrupted') {
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[var(--sem-warn)]/15 px-1.5 py-0.5 text-[11px] font-medium text-[var(--sem-warn)]">
          <AlertTriangle className="size-3" />
          Прервана
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[var(--sem-del)]/15 px-1.5 py-0.5 text-[11px] font-medium text-[var(--sem-del)]">
        <XCircle className="size-3" />
        Ошибка
      </span>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
            GitHub Issue Watcher
          </h2>
          <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
            Автоматически подхватывает открытые issue с метками{' '}
            <code className="font-mono-code text-[12px] text-[var(--text-primary)]">agent:*</code>{' '}
            или{' '}
            <code className="font-mono-code text-[12px] text-[var(--text-primary)]">
              difficulty:*
            </code>
            , запускает агента в worktree и открывает PR.
          </p>
        </div>
        <button
          type="button"
          disabled={pollingNow || snapshot.polling || !snapshot.hasToken}
          onClick={() => void handlePollNow()}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
        >
          <RefreshCw className={`size-3.5 ${pollingNow || snapshot.polling ? 'animate-spin' : ''}`} />
          <span>Опросить сейчас</span>
        </button>
      </div>

      {/* Main enable toggle + status */}
      <div className="flex items-center justify-between gap-4 border-t border-[var(--border-hairline)] pt-5">
        <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-medium text-[var(--text-primary)]">
          <input
            type="checkbox"
            checked={settings.enabled}
            disabled={saving}
            onChange={(e) => void applyPatch({ enabled: e.target.checked })}
            className="accent-[var(--accent)]"
          />
          <span>Включить фоновый опрос GitHub</span>
        </label>
        <div className="font-mono-code text-[11px] text-[var(--text-muted)] tabular">
          Последний опрос: {formatTimeShort(snapshot.lastPollAt)}
        </div>
      </div>

      {snapshot.lastPollError && (
        <div className="text-[12px] text-[var(--sem-del)]">{snapshot.lastPollError}</div>
      )}
      {error && <div className="text-[12px] text-[var(--sem-del)]">{error}</div>}

      {/* GitHub Token */}
      <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
            <KeyRound className="size-4 text-[var(--text-muted)]" />
            <span>GitHub Personal Access Token</span>
          </div>
          <span
            className={`text-[11px] font-medium ${
              snapshot.hasToken ? 'text-[var(--sem-add)]' : 'text-[var(--text-muted)]'
            }`}
          >
            {snapshot.hasToken ? 'Токен сохранён (safeStorage)' : 'Не задан'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="password"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder={snapshot.hasToken ? 'Введите новый токен для замены…' : 'ghp_… или github_pat_…'}
            className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:border-[var(--accent)] focus-visible:outline-none"
          />
          <button
            type="button"
            disabled={!tokenInput.trim() || saving}
            onClick={() => void handleSaveToken()}
            className="h-7 rounded-md bg-[var(--accent)] px-3 text-[12px] font-medium text-[var(--accent-fg)] transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-40"
          >
            Сохранить
          </button>
          <button
            type="button"
            disabled={tokenChecking || (!tokenInput.trim() && !snapshot.hasToken)}
            onClick={() => void handleVerifyToken()}
            className="h-7 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            {tokenChecking ? 'Проверка…' : 'Проверить'}
          </button>
          {snapshot.hasToken && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleClearToken()}
              aria-label="Удалить токен"
              title="Удалить сохранённый токен"
              className="inline-flex size-7 items-center justify-center rounded-md border border-[var(--border-hairline)] text-[var(--text-muted)] transition-colors duration-150 hover:border-[var(--sem-del)] hover:text-[var(--sem-del)]"
            >
              <Trash2 className="size-3.5" />
            </button>
          )}
        </div>
        {tokenCheckResult && (
          <div
            className={`text-[12px] ${
              tokenCheckResult.ok ? 'text-[var(--sem-add)]' : 'text-[var(--sem-del)]'
            }`}
          >
            {tokenCheckResult.ok
              ? `Токен действителен: @${tokenCheckResult.login ?? 'unknown'}${
                  tokenCheckResult.scopes?.length
                    ? ` (scopes: ${tokenCheckResult.scopes.join(', ')})`
                    : ''
                }`
              : tokenCheckResult.error || 'Не удалось проверить токен'}
          </div>
        )}
        <div className="text-[11px] text-[var(--text-muted)]">
          Fine-grained PAT: для работы с issue и PR нужны{' '}
          <code className="font-mono-code text-[11px] text-[var(--text-secondary)]">Issues: write</code>,{' '}
          <code className="font-mono-code text-[11px] text-[var(--text-secondary)]">Pull requests: write</code>;
          для автомерджа дополнительно нужны{' '}
          <code className="font-mono-code text-[11px] text-[var(--text-secondary)]">Actions: read</code> и{' '}
          <code className="font-mono-code text-[11px] text-[var(--text-secondary)]">Contents: write</code>{' '}
          (мердж и удаление ветки).
        </div>
      </div>

      {/* Polling & Limits */}
      <div className="space-y-3 border-t border-[var(--border-hairline)] pt-5">
        <div className="text-[13px] font-medium text-[var(--text-primary)]">
          Параметры опроса и лимиты
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--text-muted)]">
              Интервал (мин)
            </span>
            <input
              type="number"
              min={1}
              max={60}
              value={settings.pollIntervalMinutes}
              onChange={(e) =>
                void applyPatch({ pollIntervalMinutes: Number(e.target.value) || 3 })
              }
              className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[12px] text-[var(--text-primary)] tabular"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--text-muted)]">
              Макс. задач
            </span>
            <input
              type="number"
              min={1}
              max={5}
              value={settings.maxConcurrent}
              onChange={(e) => void applyPatch({ maxConcurrent: Number(e.target.value) || 2 })}
              className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[12px] text-[var(--text-primary)] tabular"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--text-muted)]">
              Таймаут (мин)
            </span>
            <input
              type="number"
              min={5}
              max={240}
              value={settings.taskTimeoutMinutes}
              onChange={(e) =>
                void applyPatch({ taskTimeoutMinutes: Number(e.target.value) || 30 })
              }
              className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[12px] text-[var(--text-primary)] tabular"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--text-muted)]">
              Задержка (сек)
            </span>
            <input
              type="number"
              min={0}
              max={3600}
              value={settings.pickupDelaySeconds}
              onChange={(e) =>
                void applyPatch({ pickupDelaySeconds: Math.max(0, Number(e.target.value) || 0) })
              }
              className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[12px] text-[var(--text-primary)] tabular"
            />
          </label>
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={settings.openPrAsDraft}
            onChange={(e) => void applyPatch({ openPrAsDraft: e.target.checked })}
            className="accent-[var(--accent)]"
          />
          <span>Открывать Pull Request как Draft</span>
        </label>

        <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={settings.runGitHooksOnPush}
            onChange={(e) => void applyPatch({ runGitHooksOnPush: e.target.checked })}
            className="accent-[var(--accent)]"
          />
          <span>Запускать git-хуки при пуше</span>
        </label>

        <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={settings.cleanupMergedWorktrees}
            onChange={(e) => void applyPatch({ cleanupMergedWorktrees: e.target.checked })}
            className="accent-[var(--accent)]"
          />
          <span>Удалять worktree после мерджа PR</span>
        </label>

        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={settings.autoMergePrs}
                onChange={(e) => void applyPatch({ autoMergePrs: e.target.checked })}
                className="accent-[var(--accent)]"
              />
              <span>Автомердж PR после зелёного CI</span>
            </label>
            <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <span>Способ:</span>
              <select
                value={settings.autoMergeMethod}
                disabled={!settings.autoMergePrs || saving}
                onChange={(e) =>
                  void applyPatch({
                    autoMergeMethod: e.target.value as GitHubWatcherMergeMethod,
                  })
                }
                className="h-7 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] disabled:opacity-40"
              >
                {GITHUB_WATCHER_VALID_MERGE_METHODS.map((method) => (
                  <option key={method} value={method}>
                    {MERGE_METHOD_LABELS[method]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">
            Проверяет GitHub Actions (требуются права токена{' '}
            <code className="font-mono-code text-[11px] text-[var(--text-secondary)]">Actions: read</code> и{' '}
            <code className="font-mono-code text-[11px] text-[var(--text-secondary)]">Contents: write</code>),
            мерджит PR агента, удаляет ветку и обновляет главный клон через{' '}
            <code className="font-mono-code text-[11px] text-[var(--text-secondary)]">merge --ff-only</code>.
          </div>
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-[var(--text-muted)]">
            Доверенные логины комментаторов (помимо OWNER/MEMBER/COLLABORATOR, через запятую)
          </label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={trustedLoginsText}
              onChange={(e) => setTrustedLoginsText(e.target.value)}
              placeholder="grok-bot, my-assistant"
              className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                const logins = trustedLoginsText
                  .split(',')
                  .map((s) => s.trim().replace(/^@/, ''))
                  .filter(Boolean);
                void applyPatch({ trustedCommentLogins: logins });
              }}
              className="h-7 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              Применить
            </button>
          </div>
        </div>
      </div>

      {/* Watched Repositories */}
      <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
        <div className="text-[13px] font-medium text-[var(--text-primary)]">
          Отслеживаемые репозитории
        </div>
        {detectedProjectRepos.length === 0 ? (
          <div className="text-[12px] text-[var(--text-muted)]">
            Добавьте git-проект с GitHub remote в PartyVibeIDE, чтобы включить наблюдение.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-hairline)] border-y border-[var(--border-hairline)]">
            {detectedProjectRepos.map(({ project, repoFullName }) => {
              const cfg = getRepoConfig(project.id, repoFullName);
              return (
                <div
                  key={project.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <label className="flex min-w-0 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={cfg.enabled}
                      onChange={(e) =>
                        updateRepoConfig(project.id, repoFullName, { enabled: e.target.checked })
                      }
                      className="accent-[var(--accent)]"
                    />
                    <span className="truncate font-mono-code text-[12px] text-[var(--text-primary)]">
                      {repoFullName}
                    </span>
                  </label>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-[var(--text-muted)]">base:</span>
                    <input
                      type="text"
                      defaultValue={cfg.baseBranch ?? ''}
                      onBlur={(e) =>
                        updateRepoConfig(project.id, repoFullName, {
                          baseBranch: e.target.value.trim() || undefined,
                        })
                      }
                      placeholder="default"
                      className="h-7 w-28 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Difficulty Routing Table */}
      <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
        <div className="text-[13px] font-medium text-[var(--text-primary)]">
          Маршрутизация по сложности
        </div>
        <div className="space-y-2">
          {GITHUB_WATCHER_VALID_DIFFICULTIES.map((diff) => {
            const route = settings.difficultyRoutes[diff];
            return (
              <div
                key={diff}
                className="grid grid-cols-[124px_112px_1fr_92px] items-center gap-2"
              >
                <span className="font-mono-code text-[12px] text-[var(--text-secondary)]">
                  {DIFFICULTY_LABELS[diff]}
                </span>
                <select
                  value={route.provider}
                  onChange={(e) =>
                    void applyPatch({
                      difficultyRoutes: {
                        ...settings.difficultyRoutes,
                        [diff]: {
                          ...route,
                          provider: e.target.value as GitHubWatcherCliAgent,
                        },
                      },
                    })
                  }
                  className="h-7 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)]"
                >
                  {GITHUB_WATCHER_VALID_AGENTS.map((a) => (
                    <option key={a} value={a}>
                      {AGENT_LABELS[a]}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  defaultValue={route.model}
                  key={`${diff}-${route.provider}-${route.model}`}
                  onBlur={(e) =>
                    void applyPatch({
                      difficultyRoutes: {
                        ...settings.difficultyRoutes,
                        [diff]: { ...route, model: e.target.value.trim() },
                      },
                    })
                  }
                  placeholder="Модель по умолчанию"
                  className="h-7 min-w-0 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                />
                <select
                  value={route.effort ?? ''}
                  onChange={(e) =>
                    void applyPatch({
                      difficultyRoutes: {
                        ...settings.difficultyRoutes,
                        [diff]: {
                          ...route,
                          effort: (e.target.value || undefined) as GitHubWatcherEffort | undefined,
                        },
                      },
                    })
                  }
                  className="h-7 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 text-[12px] text-[var(--text-primary)]"
                >
                  <option value="">effort: auto</option>
                  {GITHUB_WATCHER_VALID_EFFORTS.map((ef) => (
                    <option key={ef} value={ef}>
                      {ef}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      </div>

      {/* Fallback Route */}
      <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[13px] font-medium text-[var(--text-primary)]">
            Резервный маршрут при лимитах
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={settings.fallbackRoute.enabled}
              onChange={(e) =>
                void applyPatch({
                  fallbackRoute: {
                    ...settings.fallbackRoute,
                    enabled: e.target.checked,
                  },
                })
              }
              className="accent-[var(--accent)]"
            />
            <span>Включён</span>
          </label>
        </div>
        <div className="grid grid-cols-[124px_112px_1fr_92px] items-center gap-2">
          <span className="font-mono-code text-[12px] text-[var(--text-secondary)]">
            fallback
          </span>
          <select
            value={settings.fallbackRoute.provider}
            onChange={(e) =>
              void applyPatch({
                fallbackRoute: {
                  ...settings.fallbackRoute,
                  provider: e.target.value as GitHubWatcherCliAgent,
                },
              })
            }
            className="h-7 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)]"
          >
            {GITHUB_WATCHER_VALID_AGENTS.map((a) => (
              <option key={a} value={a}>
                {AGENT_LABELS[a]}
              </option>
            ))}
          </select>
          <input
            type="text"
            defaultValue={settings.fallbackRoute.model}
            key={`fallback-${settings.fallbackRoute.provider}-${settings.fallbackRoute.model}`}
            onBlur={(e) =>
              void applyPatch({
                fallbackRoute: {
                  ...settings.fallbackRoute,
                  model: e.target.value.trim(),
                },
              })
            }
            placeholder="Модель резервного агента"
            className="h-7 min-w-0 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
          <select
            value={settings.fallbackRoute.effort ?? ''}
            onChange={(e) =>
              void applyPatch({
                fallbackRoute: {
                  ...settings.fallbackRoute,
                  effort: (e.target.value || undefined) as GitHubWatcherEffort | undefined,
                },
              })
            }
            className="h-7 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 text-[12px] text-[var(--text-primary)]"
          >
            <option value="">effort: auto</option>
            {GITHUB_WATCHER_VALID_EFFORTS.map((ef) => (
              <option key={ef} value={ef}>
                {ef}
              </option>
            ))}
          </select>
        </div>
        <div className="text-[11px] text-[var(--text-muted)]">
          Если агент упёрся в лимит или квоту, задача один раз перезапускается на этом агенте и модели.
        </div>
      </div>

      {/* Provider default models */}
      <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
        <div className="text-[13px] font-medium text-[var(--text-primary)]">
          Модель по умолчанию для провайдера
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {GITHUB_WATCHER_VALID_AGENTS.map((agent) => (
            <label key={agent} className="flex items-center gap-2">
              <span className="w-24 shrink-0 font-mono-code text-[12px] text-[var(--text-secondary)]">
                agent:{agent}
              </span>
              <input
                type="text"
                defaultValue={settings.providerDefaultModels[agent] ?? ''}
                key={`def-${agent}-${settings.providerDefaultModels[agent] ?? ''}`}
                onBlur={(e) =>
                  void applyPatch({
                    providerDefaultModels: {
                      ...settings.providerDefaultModels,
                      [agent]: e.target.value.trim(),
                    },
                  })
                }
                placeholder="CLI default"
                className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
            </label>
          ))}
        </div>
      </div>

      {/* Model Aliases */}
      <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
        <div className="text-[13px] font-medium text-[var(--text-primary)]">
          Алиасы меток model:*
        </div>
        {Object.entries(settings.modelAliases).length > 0 && (
          <div className="space-y-1.5">
            {Object.entries(settings.modelAliases).map(([alias, target]) => (
              <div key={alias} className="flex items-center justify-between gap-2 text-[12px]">
                <div className="min-w-0 truncate font-mono-code text-[var(--text-secondary)]">
                  <span className="text-[var(--text-primary)]">{alias}</span> → {target}
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteAlias(alias)}
                  aria-label={`Удалить алиас ${alias}`}
                  className="inline-flex size-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={newAliasKey}
            onChange={(e) => setNewAliasKey(e.target.value)}
            placeholder="Алиас (напр. gemini-neon4)"
            className="h-7 w-44 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
          <input
            type="text"
            value={newAliasValue}
            onChange={(e) => setNewAliasValue(e.target.value)}
            placeholder="Реальный ID модели"
            className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
          <button
            type="button"
            disabled={!newAliasKey.trim() || !newAliasValue.trim()}
            onClick={handleAddAlias}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <Plus className="size-3.5" />
            <span>Добавить</span>
          </button>
        </div>
      </div>

      {/* Tasks Feed */}
      <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
            <GitPullRequest className="size-4 text-[var(--text-muted)]" />
            <span>Задачи наблюдателя</span>
          </div>
          <span className="font-mono-code text-[11px] text-[var(--text-muted)] tabular">
            {snapshot.tasks.length}
          </span>
        </div>

        {snapshot.tasks.length === 0 ? (
          <div className="text-[12px] text-[var(--text-muted)]">
            Пока нет обработанных issue.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-hairline)] border-y border-[var(--border-hairline)]">
            {snapshot.tasks.slice(0, 15).map((task) => {
              const busy = busyTaskId === task.id;
              const isPublishRetry =
                task.status === 'failed' &&
                (task.failedStage === 'commit' ||
                  task.failedStage === 'push' ||
                  task.failedStage === 'pr');
              const canRemoveWorktree =
                task.status !== 'running' &&
                Boolean(task.worktreePath) &&
                task.worktreeCleanupState !== 'removed';
              return (
                <div key={task.id} className="space-y-1.5 py-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        {renderTaskStatus(task)}
                        <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                          #{task.issueNumber} {task.issueTitle}
                        </span>
                        {task.prState === 'merged' && (
                          <span className="inline-flex items-center rounded bg-[var(--sem-add)]/15 px-1.5 py-0.5 text-[11px] font-medium text-[var(--sem-add)]">
                            PR смерджен
                          </span>
                        )}
                        {task.prState !== 'merged' && task.autoMergeState === 'waiting_ci' && (
                          <span className="inline-flex items-center rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                            Ждёт CI
                          </span>
                        )}
                        {task.prState !== 'merged' && task.autoMergeState === 'ci_failed' && (
                          <span className="inline-flex items-center rounded bg-[var(--sem-del)]/15 px-1.5 py-0.5 text-[11px] font-medium text-[var(--sem-del)]">
                            CI упал
                          </span>
                        )}
                        {task.prState !== 'merged' && task.autoMergeState === 'resolving_conflicts' && (
                          <span className="inline-flex items-center gap-1 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                            <Loader2 className="size-3 animate-spin" />
                            Решает конфликты
                          </span>
                        )}
                        {task.prState !== 'merged' && task.autoMergeState === 'conflict_failed' && (
                          <span className="inline-flex items-center rounded bg-[var(--sem-warn)]/15 px-1.5 py-0.5 text-[11px] font-medium text-[var(--sem-warn)]">
                            Конфликты
                          </span>
                        )}
                        {task.prState !== 'merged' && task.autoMergeState === 'error' && (
                          <span className="inline-flex items-center rounded bg-[var(--sem-del)]/15 px-1.5 py-0.5 text-[11px] font-medium text-[var(--sem-del)]">
                            Ошибка автомерджа
                          </span>
                        )}
                        {task.worktreeCleanupState === 'removed' && (
                          <span className="inline-flex items-center rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                            worktree удалён
                          </span>
                        )}
                        {task.prState === 'closed' && (
                          <span className="inline-flex items-center rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                            PR закрыт
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 font-mono-code text-[11px] text-[var(--text-muted)]">
                        {task.repoFullName} · {task.provider}
                        {task.model ? ` (${task.model})` : ''} · {task.branchName} → {task.baseBranch}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {task.prUrl && (
                        <a
                          href={task.prUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <span>PR #{task.prNumber}</span>
                          <ExternalLink className="size-3" />
                        </a>
                      )}
                      {canRemoveWorktree && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRemoveWorktree(task.id)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors duration-150 hover:border-[var(--sem-del)] hover:text-[var(--sem-del)] disabled:opacity-40"
                        >
                          <Trash2 className="size-3" />
                          <span>Удалить worktree</span>
                        </button>
                      )}
                      {(task.status === 'interrupted' || task.status === 'failed') && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRetryTask(task.id)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                        >
                          <RotateCcw className="size-3" />
                          <span>{isPublishRetry ? 'Повторить пуш' : 'Перезапустить'}</span>
                        </button>
                      )}
                      {task.status === 'interrupted' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleMarkFailed(task.id)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2 text-[11px] font-medium text-[var(--sem-del)] hover:bg-[var(--sem-del)]/10 disabled:opacity-40"
                        >
                          <span>Пометить failed</span>
                        </button>
                      )}
                    </div>
                  </div>
                  {task.autoMergeMessage && (
                    <div
                      className={`font-mono-code text-[11px] ${
                        task.autoMergeState === 'ci_failed' || task.autoMergeState === 'error'
                          ? 'text-[var(--sem-del)]'
                          : task.autoMergeState === 'conflict_failed'
                            ? 'text-[var(--sem-warn)]'
                            : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {task.autoMergeMessage}
                    </div>
                  )}
                  {task.mainRepoSyncMessage && (
                    <div
                      className={`font-mono-code text-[11px] ${
                        task.mainRepoSyncState === 'warning'
                          ? 'text-[var(--sem-warn)]'
                          : task.mainRepoSyncState === 'error'
                            ? 'text-[var(--sem-del)]'
                            : task.mainRepoSyncState === 'updated'
                              ? 'text-[var(--sem-add)]'
                              : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {task.mainRepoSyncMessage}
                    </div>
                  )}
                  {task.worktreeCleanupState === 'skipped' && task.worktreeCleanupReason && (
                    <div className="font-mono-code text-[11px] text-[var(--sem-warn)]">
                      {task.worktreeCleanupReason}
                    </div>
                  )}
                  {task.error && (
                    <div className="line-clamp-2 font-mono-code text-[11px] text-[var(--sem-del)]">
                      {task.error}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
