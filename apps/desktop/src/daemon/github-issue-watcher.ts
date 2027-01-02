import {
  buildConflictResolutionPrompt,
  buildIssueAgentPrompt,
  filterTrustedIssueComments,
  formatWatcherMarker,
  GITHUB_WATCHER_LABELS,
  isGitHubWatcherLimitError,
  isIssueEligibleForWatcher,
  resolveIssueRouting,
  sanitizeGitHubTokenFromText,
  slugifyIssueBranch,
  type AgentEvent,
  type GitHubIssueSummary,
  type GitHubTokenCheckResult,
  type GitHubWatchedRepoConfig,
  type GitHubWatcherCliAgent,
  type GitHubWatcherEffort,
  type GitHubWatcherMainRepoSyncState,
  type GitHubWatcherMergeMethod,
  type GitHubWatcherSettings,
  type GitHubWatcherSnapshot,
  type GitHubWatcherTaskFailedStage,
  type GitHubWatcherTaskRecord,
  type ProjectRecord,
  type UnifiedSessionRecord,
} from '@partyvibe/shared';
import {
  abortWorktreeMerge,
  deleteLocalBranch,
  finalizeConflictResolutionMerge,
  getWorktreeCleanupSafety,
  isManagedWorktreePath,
  normalizeGitBranchName,
  prepareWorktreeForConflictResolution,
  removeWorktree,
  syncMainCloneFastForward,
  type ConflictMergeFinalizeResult,
  type ConflictWorktreePrepareResult,
  type MainCloneSyncResult,
  type WorktreeCleanupSafetyResult,
} from './git-service';
import {
  GitHubApiError,
  isGitHubPermissionError,
  type GitHubClient,
  type GitHubMergePullRequestResult,
  type GitHubPullRequestResult,
  type GitHubPullRequestState,
  type GitHubWorkflowRunSummary,
} from './github-client';

const MAX_STORED_TASKS = 50;
const MAX_ERROR_LOG_CHARS = 1800;
const MAX_LISTED_MODELS = 25;
const MAX_CONFLICT_RESOLVE_ATTEMPTS = 2;

function isPullRequestConflicted(pr: GitHubPullRequestState): boolean {
  if (pr.mergeableState === 'dirty') return true;
  if (pr.mergeable === false && (!pr.mergeableState || pr.mergeableState === 'dirty')) {
    return true;
  }
  return false;
}

interface ActiveRoute {
  provider: GitHubWatcherCliAgent;
  model?: string;
  effort?: GitHubWatcherEffort;
}

export interface GitHubIssueWatcherLifecycleEvent {
  type: 'task_started' | 'task_done' | 'task_failed' | 'task_interrupted';
  task: GitHubWatcherTaskRecord;
}

export type GitHubCiEvaluation =
  | { state: 'missing' }
  | { state: 'pending'; pendingRuns: GitHubWorkflowRunSummary[] }
  | { state: 'success'; completedRuns: GitHubWorkflowRunSummary[] }
  | { state: 'failed'; failedRuns: GitHubWorkflowRunSummary[] };

export function evaluateWorkflowRunsCiStatus(
  runs: readonly GitHubWorkflowRunSummary[],
): GitHubCiEvaluation {
  if (runs.length === 0) {
    return { state: 'missing' };
  }
  const pendingRuns = runs.filter((run) => run.status !== 'completed');
  if (pendingRuns.length > 0) {
    return { state: 'pending', pendingRuns };
  }
  const failedRuns = runs.filter(
    (run) => run.conclusion !== 'success' && run.conclusion !== 'skipped',
  );
  if (failedRuns.length > 0) {
    return { state: 'failed', failedRuns };
  }
  return { state: 'success', completedRuns: [...runs] };
}

export interface GitHubIssueWatcherGitHubApi {
  verifyToken(tokenOverride?: string | null): Promise<GitHubTokenCheckResult>;
  getRepoDefaultBranch(repoFullName: string): Promise<string>;
  listOpenIssues(repoFullName: string): Promise<GitHubIssueSummary[]>;
  getIssue(repoFullName: string, issueNumber: number): Promise<GitHubIssueSummary>;
  listIssueComments(repoFullName: string, issueNumber: number): ReturnType<GitHubClient['listIssueComments']>;
  addLabels(repoFullName: string, issueNumber: number, labels: string[]): Promise<void>;
  removeLabel(repoFullName: string, issueNumber: number, label: string): Promise<void>;
  createIssueComment(repoFullName: string, issueNumber: number, body: string): Promise<void>;
  getPullRequest?(
    repoFullName: string,
    pullNumber: number,
  ): Promise<GitHubPullRequestState | null>;
  listWorkflowRunsForCommit?(
    repoFullName: string,
    headSha: string,
  ): Promise<GitHubWorkflowRunSummary[]>;
  mergePullRequest?(
    repoFullName: string,
    pullNumber: number,
    params: { sha: string; mergeMethod: GitHubWatcherMergeMethod },
  ): Promise<GitHubMergePullRequestResult>;
  deleteBranch?(repoFullName: string, branchName: string): Promise<boolean>;
  findOpenPullRequestByHead(
    repoFullName: string,
    headBranch: string,
  ): Promise<GitHubPullRequestResult | null>;
  createPullRequest(
    repoFullName: string,
    params: { title: string; body: string; head: string; base: string; draft?: boolean },
  ): Promise<GitHubPullRequestResult>;
}

export interface GitHubIssueWatcherDeps {
  github: GitHubIssueWatcherGitHubApi;
  getToken: () => string | null;
  getSettings: () => GitHubWatcherSettings;
  getProjects: () => ProjectRecord[];
  loadTasks: () => GitHubWatcherTaskRecord[];
  saveTasks: (tasks: GitHubWatcherTaskRecord[]) => void;
  isAgentAvailable: (provider: GitHubWatcherCliAgent) => Promise<boolean>;
  fetchAgentModels: (
    provider: GitHubWatcherCliAgent,
  ) => Promise<ReadonlyArray<{ id: string; label?: string }>>;
  createIssueWorktree: (
    repoPath: string,
    opts: {
      branchName: string;
      baseBranch: string;
      reuseExisting?: boolean;
      githubToken?: string | null;
    },
  ) => Promise<{ path: string; branch: string; reused: boolean }>;
  getWorktreeChangeState: (
    worktreePath: string,
    baseBranch: string,
  ) => Promise<{
    aheadCommits: number;
    uncommittedSafeFiles: string[];
    skippedSecretFiles: string[];
  }>;
  commitSafeWorktreeChanges: (
    worktreePath: string,
    message: string,
    files: readonly string[],
  ) => Promise<{ hash: string } | null>;
  pushWorktreeBranch: (
    worktreePath: string,
    branchName: string,
    githubToken?: string | null,
    opts?: { noVerify?: boolean },
  ) => Promise<void>;
  isManagedWorktreePath?: (worktreePath: string) => boolean;
  getWorktreeCleanupSafety?: (
    worktreePath: string,
    opts: {
      prHeadSha?: string | null;
      branchName?: string;
      baseBranch?: string;
    },
  ) => Promise<WorktreeCleanupSafetyResult>;
  removeIssueWorktree?: (opts: {
    projectId: string;
    repoPath: string;
    worktreePath: string;
    branchName?: string;
    force?: boolean;
  }) => Promise<void>;
  syncMainCloneFastForward?: (
    repoPath: string,
    baseBranch: string,
    githubToken?: string | null,
  ) => Promise<MainCloneSyncResult>;
  prepareWorktreeForConflictResolution?: (
    repoPath: string,
    opts: {
      worktreePath?: string;
      branchName: string;
      baseBranch: string;
      githubToken?: string | null;
    },
  ) => Promise<ConflictWorktreePrepareResult>;
  finalizeConflictResolutionMerge?: (
    worktreePath: string,
    baseBranch: string,
  ) => Promise<ConflictMergeFinalizeResult>;
  abortWorktreeMerge?: (worktreePath: string) => Promise<void>;
  hasAgentsMd: (worktreePath: string) => boolean;
  createSession: (opts: {
    worktreeId: string;
    title: string;
    agentType: GitHubWatcherCliAgent;
    model?: string;
    effort?: GitHubWatcherEffort;
  }) => UnifiedSessionRecord;
  runSessionTurn: (opts: {
    session: UnifiedSessionRecord;
    cwd: string;
    prompt: string;
    onEvent: (event: AgentEvent) => void;
  }) => Promise<void>;
  stopSessionTurn: (worktreeId: string, sessionId: string) => Promise<void>;
  onWorktreesChanged?: (projectId: string) => void;
  onStateChanged?: (snapshot: GitHubWatcherSnapshot) => void;
  onLifecycleEvent?: (event: GitHubIssueWatcherLifecycleEvent) => void;
  log?: (level: 'info' | 'warn' | 'error', message: string) => void;
  now?: () => number;
}

function makeTaskId(repoFullName: string, issueNumber: number): string {
  return `${repoFullName}#${issueNumber}`;
}

function isPublishRetryableStage(stage?: GitHubWatcherTaskFailedStage): boolean {
  return stage === 'commit' || stage === 'push' || stage === 'pr';
}

function truncateErrorTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const prefix = '…(обрезано начало вывода)\n';
  const budget = Math.max(1, maxChars - prefix.length);
  return `${prefix}${text.slice(-budget).trimStart()}`;
}

function formatCodeBlock(text: string): string {
  let fence = '```';
  while (text.includes(fence)) {
    fence += '`';
  }
  return `${fence}\n${text}\n${fence}`;
}

function formatAgentQuestion(event: Extract<AgentEvent, { type: 'question' }>): string {
  const parts: string[] = [];
  const header = event.header?.trim();
  const question = event.question.trim();
  if (header && header !== question) {
    parts.push(header);
  }
  if (question) {
    parts.push(question);
  }
  if (event.options && event.options.length > 0) {
    const opts = event.options
      .map((opt) => {
        const label = opt.label.trim();
        if (!label) return '';
        const desc = opt.description?.trim();
        return desc ? `- ${label} — ${desc}` : `- ${label}`;
      })
      .filter(Boolean);
    if (opts.length > 0) {
      parts.push(`Варианты:\n${opts.join('\n')}`);
    }
  }
  if (event.fields && event.fields.length > 0) {
    const fields = event.fields
      .map((field) => {
        const title = field.title?.trim() || field.key.trim();
        if (!title) return '';
        const desc = field.description?.trim();
        return desc ? `- ${title}: ${desc}` : `- ${title}`;
      })
      .filter(Boolean);
    if (fields.length > 0) {
      parts.push(`Поля:\n${fields.join('\n')}`);
    }
  }
  return parts.join('\n').trim();
}

export class GitHubIssueWatcher {
  private readonly deps: GitHubIssueWatcherDeps;
  private tasks: GitHubWatcherTaskRecord[] = [];
  private activeRuns = new Map<string, Promise<void>>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private lastPollAt: number | null = null;
  private lastPollError: string | null = null;
  private defaultBranchCache = new Map<string, string>();
  private disposed = false;

  constructor(deps: GitHubIssueWatcherDeps) {
    this.deps = deps;
    const loaded = deps.loadTasks();
    let changed = false;
    this.tasks = loaded.slice(0, MAX_STORED_TASKS).map((task) => {
      if (task.status === 'running') {
        changed = true;
        return {
          ...task,
          status: 'interrupted' as const,
          updatedAt: this.now(),
        };
      }
      return task;
    });
    if (changed) {
      this.persistTasks();
    }
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private safeError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err ?? 'Неизвестная ошибка');
    return sanitizeGitHubTokenFromText(raw, this.deps.getToken());
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    this.deps.log?.(level, sanitizeGitHubTokenFromText(message, this.deps.getToken()));
  }

  private persistTasks(): void {
    const trimmed = this.tasks.slice(0, MAX_STORED_TASKS);
    this.tasks = trimmed;
    try {
      this.deps.saveTasks(trimmed);
    } catch (err) {
      this.log('warn', `Failed to persist watcher tasks: ${this.safeError(err)}`);
    }
  }

  private emitState(): void {
    this.deps.onStateChanged?.(this.getSnapshot());
  }

  private upsertTask(task: GitHubWatcherTaskRecord): void {
    const idx = this.tasks.findIndex((t) => t.id === task.id);
    if (idx >= 0) {
      this.tasks.splice(idx, 1);
    }
    this.tasks.unshift(task);
    this.persistTasks();
    this.emitState();
  }

  private updateTaskInPlace(task: GitHubWatcherTaskRecord): void {
    const idx = this.tasks.findIndex((t) => t.id === task.id);
    if (idx >= 0) {
      this.tasks[idx] = task;
    } else {
      this.tasks.unshift(task);
    }
    this.persistTasks();
    this.emitState();
  }

  private checkManagedWorktreePath(worktreePath: string): boolean {
    return this.deps.isManagedWorktreePath
      ? this.deps.isManagedWorktreePath(worktreePath)
      : isManagedWorktreePath(worktreePath);
  }

  private async checkWorktreeCleanupSafety(
    worktreePath: string,
    opts: { prHeadSha?: string | null; branchName?: string; baseBranch?: string },
  ): Promise<WorktreeCleanupSafetyResult> {
    return this.deps.getWorktreeCleanupSafety
      ? this.deps.getWorktreeCleanupSafety(worktreePath, opts)
      : getWorktreeCleanupSafety(worktreePath, opts);
  }

  private async deleteManagedWorktree(opts: {
    projectId: string;
    repoPath: string;
    worktreePath: string;
    branchName?: string;
    force?: boolean;
  }): Promise<void> {
    if (!this.checkManagedWorktreePath(opts.worktreePath)) {
      throw new Error('Worktree находится вне управляемой папки наблюдателя');
    }
    if (this.deps.removeIssueWorktree) {
      await this.deps.removeIssueWorktree(opts);
      return;
    }
    await removeWorktree(opts.repoPath, opts.worktreePath, opts.force ?? false);
    if (opts.branchName) {
      await deleteLocalBranch(opts.repoPath, opts.branchName, { force: true }).catch((err) => {
        this.log(
          'warn',
          `Failed to delete local branch ${opts.branchName}: ${this.safeError(err)}`,
        );
      });
    }
  }

  getSnapshot(): GitHubWatcherSnapshot {
    const settings = this.deps.getSettings();
    return {
      settings,
      hasToken: Boolean(this.deps.getToken()?.trim()),
      polling: this.polling,
      lastPollAt: this.lastPollAt,
      lastPollError: this.lastPollError,
      tasks: this.tasks.map((t) => ({ ...t })),
    };
  }

  start(): void {
    if (this.disposed) return;
    this.reschedule();
    if (this.deps.getSettings().enabled && this.deps.getToken()?.trim()) {
      void this.pollOnce();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
  }

  reschedule(): void {
    this.stop();
    if (this.disposed) return;
    const settings = this.deps.getSettings();
    if (!settings.enabled) {
      this.emitState();
      return;
    }
    const intervalMs = Math.max(1, settings.pollIntervalMinutes) * 60_000;
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, intervalMs);
    this.emitState();
  }

  async verifyToken(tokenOverride?: string | null): Promise<GitHubTokenCheckResult> {
    return this.deps.github.verifyToken(tokenOverride);
  }

  async pollOnce(force = false): Promise<GitHubWatcherSnapshot> {
    if (this.disposed || this.polling) return this.getSnapshot();
    const settings = this.deps.getSettings();
    if (!force && !settings.enabled) return this.getSnapshot();

    const token = this.deps.getToken()?.trim();
    if (!token) {
      this.lastPollError = 'GitHub-токен не настроен';
      this.emitState();
      return this.getSnapshot();
    }

    const enabledRepos = settings.repos.filter((r) => r.enabled);
    if (enabledRepos.length === 0) {
      this.lastPollAt = this.now();
      this.lastPollError = null;
      this.emitState();
      return this.getSnapshot();
    }

    this.polling = true;
    this.lastPollError = null;
    this.emitState();

    const projectsById = new Map(this.deps.getProjects().map((p) => [p.id, p]));
    const pollErrors: string[] = [];

    try {
      for (const repoConfig of enabledRepos) {
        if (this.disposed) break;
        if (this.activeRuns.size >= settings.maxConcurrent) break;

        const project = projectsById.get(repoConfig.projectId);
        if (!project) {
          pollErrors.push(`${repoConfig.repoFullName}: проект не найден в PartyVibeIDE`);
          continue;
        }

        let issues: GitHubIssueSummary[];
        try {
          issues = await this.deps.github.listOpenIssues(repoConfig.repoFullName);
        } catch (err) {
          const msg = this.safeError(err);
          pollErrors.push(`${repoConfig.repoFullName}: ${msg}`);
          this.log('warn', `Poll failed for ${repoConfig.repoFullName}: ${msg}`);
          continue;
        }

        for (const issue of issues) {
          if (this.disposed) break;
          if (this.activeRuns.size >= settings.maxConcurrent) break;

          if (!isIssueEligibleForWatcher(issue, this.now(), settings.pickupDelaySeconds)) {
            continue;
          }

          const taskId = makeTaskId(repoConfig.repoFullName, issue.number);
          if (this.activeRuns.has(taskId)) continue;

          const runPromise = this.runIssueTask({
            project,
            repoConfig,
            issue,
            reuseExistingWorktree: false,
          })
            .catch((err) => {
              this.log('error', `Unhandled watcher error for ${taskId}: ${this.safeError(err)}`);
            })
            .finally(() => {
              this.activeRuns.delete(taskId);
              this.emitState();
            });

          this.activeRuns.set(taskId, runPromise);
        }
      }

      const mergedPrCache = new Map<string, GitHubPullRequestState>();
      if (!this.disposed && settings.autoMergePrs) {
        await this.processAutoMergePrs(projectsById, settings, mergedPrCache);
      }

      if (!this.disposed && settings.cleanupMergedWorktrees) {
        await this.cleanupMergedTaskWorktrees(projectsById, mergedPrCache);
      }
    } finally {
      this.polling = false;
      this.lastPollAt = this.now();
      this.lastPollError = pollErrors.length > 0 ? pollErrors.join('; ') : null;
      this.emitState();
    }

    return this.getSnapshot();
  }

  async waitForActiveRuns(): Promise<void> {
    if (this.activeRuns.size === 0) return;
    await Promise.allSettled(Array.from(this.activeRuns.values()));
  }

  private async processAutoMergePrs(
    projectsById: Map<string, ProjectRecord>,
    settings: GitHubWatcherSettings,
    mergedPrCache: Map<string, GitHubPullRequestState>,
  ): Promise<void> {
    if (
      !this.deps.github.getPullRequest ||
      !this.deps.github.listWorkflowRunsForCommit ||
      !this.deps.github.mergePullRequest
    ) {
      return;
    }

    const candidates = this.tasks.filter(
      (task) =>
        task.status === 'done' &&
        typeof task.prNumber === 'number' &&
        task.prNumber > 0 &&
        task.branchName.startsWith('agent/') &&
        task.prState !== 'merged' &&
        task.prState !== 'closed' &&
        task.autoMergeState !== 'resolving_conflicts' &&
        !this.activeRuns.has(task.id),
    );

    const syncMainClone = this.deps.syncMainCloneFastForward ?? syncMainCloneFastForward;

    for (const task of candidates) {
      if (this.disposed) break;
      const project = projectsById.get(task.projectId);
      if (!project || !task.prNumber) continue;

      let pr: GitHubPullRequestState | null;
      try {
        pr = await this.deps.github.getPullRequest(task.repoFullName, task.prNumber);
      } catch (err) {
        this.log(
          'warn',
          `Auto-merge: failed to fetch PR #${task.prNumber} for ${task.id}: ${this.safeError(err)}`,
        );
        continue;
      }
      if (!pr) continue;

      if (pr.merged) {
        mergedPrCache.set(task.id, pr);
        this.updateTaskInPlace({
          ...task,
          prState: 'merged',
          updatedAt: this.now(),
        });
        continue;
      }

      if (pr.state !== 'open') {
        this.updateTaskInPlace({
          ...task,
          prState: 'closed',
          updatedAt: this.now(),
        });
        continue;
      }

      if (pr.draft) {
        this.log('info', `Auto-merge: skipping draft PR #${pr.number} for ${task.id}`);
        continue;
      }

      if (pr.headRef && (!pr.headRef.startsWith('agent/') || pr.headRef !== task.branchName)) {
        this.log(
          'warn',
          `Auto-merge: skipping PR #${pr.number} for ${task.id} because head branch "${pr.headRef}" does not match watcher branch "${task.branchName}"`,
        );
        continue;
      }

      const headSha = pr.headSha?.trim();
      if (!headSha) continue;

      if (isPullRequestConflicted(pr)) {
        await this.scheduleConflictResolution({
          task,
          project,
          pr,
          headSha,
          settings,
        });
        continue;
      }

      if (task.autoMergeState === 'ci_failed' && task.autoMergeCheckedSha === headSha) {
        continue;
      }

      let runs: GitHubWorkflowRunSummary[];
      try {
        runs = await this.deps.github.listWorkflowRunsForCommit(task.repoFullName, headSha);
      } catch (err) {
        const detail = this.safeError(err);
        if (isGitHubPermissionError(err)) {
          const message = `Недостаточно прав токена для чтения статуса CI: требуется право Actions: read (${detail})`;
          this.log('error', `Auto-merge: ${task.id} PR #${pr.number}: ${message}`);
          this.updateTaskInPlace({
            ...task,
            autoMergeState: 'error',
            autoMergeMessage: message,
            autoMergeCheckedSha: headSha,
            updatedAt: this.now(),
          });
        } else {
          this.log(
            'warn',
            `Auto-merge: failed to list workflow runs for ${task.id} PR #${pr.number} (${headSha}): ${detail}`,
          );
        }
        continue;
      }

      const ci = evaluateWorkflowRunsCiStatus(runs);

      if (ci.state === 'missing') {
        this.log(
          'info',
          `Auto-merge: no Actions runs yet for ${task.id} PR #${pr.number} (${headSha.slice(0, 7)}), waiting for next poll`,
        );
        if (task.autoMergeState !== 'waiting_ci' || task.autoMergeCheckedSha !== headSha || task.autoMergeMessage) {
          const updated: GitHubWatcherTaskRecord = {
            ...task,
            autoMergeState: 'waiting_ci',
            autoMergeCheckedSha: headSha,
            updatedAt: this.now(),
          };
          delete updated.autoMergeMessage;
          this.updateTaskInPlace(updated);
        }
        continue;
      }

      if (ci.state === 'pending') {
        this.log(
          'info',
          `Auto-merge: CI still running for ${task.id} PR #${pr.number} (${ci.pendingRuns.map((r) => `${r.name}:${r.status}`).join(', ')})`,
        );
        if (task.autoMergeState !== 'waiting_ci' || task.autoMergeCheckedSha !== headSha || task.autoMergeMessage) {
          const updated: GitHubWatcherTaskRecord = {
            ...task,
            autoMergeState: 'waiting_ci',
            autoMergeCheckedSha: headSha,
            updatedAt: this.now(),
          };
          delete updated.autoMergeMessage;
          this.updateTaskInPlace(updated);
        }
        continue;
      }

      if (ci.state === 'failed') {
        const failedLines = ci.failedRuns.map((run) => {
          const conclusion = run.conclusion ?? 'failed';
          return run.htmlUrl
            ? `- **${run.name}** (${conclusion}) — ${run.htmlUrl}`
            : `- **${run.name}** (${conclusion})`;
        });
        const failedNames = ci.failedRuns.map((run) => `${run.name} (${run.conclusion ?? 'failed'})`);
        const marker = formatWatcherMarker({
          kind: 'ci-failed',
          issueNumber: task.issueNumber,
          provider: task.provider,
          model: task.model,
        });
        const commentBody = [
          `Автомердж остановлен: проверки CI для коммита \`${headSha.slice(0, 7)}\` завершились с ошибкой:`,
          '',
          ...failedLines,
          '',
          'Наблюдатель не будет повторять попытку автомерджа до появления нового коммита в PR.',
          '',
          marker,
        ].join('\n');

        try {
          await this.deps.github.createIssueComment(task.repoFullName, pr.number, commentBody);
        } catch (err) {
          this.log(
            'warn',
            `Auto-merge: failed to post CI failure comment on PR #${pr.number} for ${task.id}: ${this.safeError(err)}`,
          );
        }
        try {
          await this.deps.github.addLabels(task.repoFullName, pr.number, [
            GITHUB_WATCHER_LABELS.CI_FAILED,
          ]);
        } catch (err) {
          this.log(
            'warn',
            `Auto-merge: failed to add ${GITHUB_WATCHER_LABELS.CI_FAILED} label on PR #${pr.number} for ${task.id}: ${this.safeError(err)}`,
          );
        }

        this.log(
          'warn',
          `Auto-merge: CI failed for ${task.id} PR #${pr.number} (${headSha.slice(0, 7)}): ${failedNames.join(', ')}`,
        );
        this.updateTaskInPlace({
          ...task,
          autoMergeState: 'ci_failed',
          autoMergeCheckedSha: headSha,
          autoMergeMessage: `CI упал: ${failedNames.join(', ')}`,
          updatedAt: this.now(),
        });
        continue;
      }

      // ci.state === 'success': all runs completed with success or skipped.
      let mergeResult: GitHubMergePullRequestResult;
      try {
        mergeResult = await this.deps.github.mergePullRequest(task.repoFullName, pr.number, {
          sha: headSha,
          mergeMethod: settings.autoMergeMethod,
        });
      } catch (err) {
        const detail = this.safeError(err);
        if (err instanceof GitHubApiError && err.status === 409) {
          this.log(
            'info',
            `Auto-merge: head SHA mismatch (409) while merging PR #${pr.number} for ${task.id}; will re-check on next poll`,
          );
          const updated: GitHubWatcherTaskRecord = {
            ...task,
            autoMergeState: 'waiting_ci',
            updatedAt: this.now(),
          };
          delete updated.autoMergeMessage;
          this.updateTaskInPlace(updated);
          continue;
        }
        if (err instanceof GitHubApiError && err.status === 405) {
          this.log(
            'warn',
            `Auto-merge: PR #${pr.number} for ${task.id} returned 405 (not mergeable); triggering conflict resolution`,
          );
          await this.scheduleConflictResolution({
            task,
            project,
            pr,
            headSha,
            settings,
          });
          continue;
        }
        const message = isGitHubPermissionError(err)
          ? `Недостаточно прав токена для мерджа PR: требуются права Contents: write и Pull requests: write (${detail})`
          : `Не удалось смерджить PR #${pr.number}: ${detail}`;
        this.log(
          isGitHubPermissionError(err) ? 'error' : 'warn',
          `Auto-merge: ${task.id} PR #${pr.number}: ${message}`,
        );
        this.updateTaskInPlace({
          ...task,
          autoMergeState: 'error',
          autoMergeMessage: message,
          autoMergeCheckedSha: headSha,
          updatedAt: this.now(),
        });
        continue;
      }

      if (!mergeResult.merged) {
        const message = mergeResult.message
          ? `Не удалось смерджить PR #${pr.number}: ${mergeResult.message}`
          : `GitHub отклонил мердж PR #${pr.number}`;
        this.log('warn', `Auto-merge: ${task.id}: ${message}`);
        this.updateTaskInPlace({
          ...task,
          autoMergeState: 'error',
          autoMergeMessage: message,
          autoMergeCheckedSha: headSha,
          updatedAt: this.now(),
        });
        continue;
      }

      const mergedAt = this.now();
      this.log(
        'info',
        `Auto-merge: merged PR #${pr.number} for ${task.id} via ${settings.autoMergeMethod} (sha=${headSha.slice(0, 7)})`,
      );

      if (this.deps.github.deleteBranch) {
        const remoteBranch = pr.headRef || task.branchName;
        try {
          await this.deps.github.deleteBranch(task.repoFullName, remoteBranch);
          this.log('info', `Auto-merge: deleted remote branch ${remoteBranch} for ${task.id}`);
        } catch (err) {
          const detail = this.safeError(err);
          const hint = isGitHubPermissionError(err)
            ? ' (требуется право токена Contents: write)'
            : '';
          this.log(
            'warn',
            `Auto-merge: failed to delete remote branch ${remoteBranch} for ${task.id}${hint}: ${detail}`,
          );
        }
      }

      if (task.autoMergeState === 'ci_failed') {
        await this.deps.github
          .removeLabel(task.repoFullName, pr.number, GITHUB_WATCHER_LABELS.CI_FAILED)
          .catch(() => {});
      }

      mergedPrCache.set(task.id, {
        ...pr,
        state: 'closed',
        merged: true,
        mergedAt: new Date(mergedAt).toISOString(),
      });

      let mainRepoSyncState: GitHubWatcherMainRepoSyncState = 'up_to_date';
      let mainRepoSyncMessage = '';
      try {
        const syncRes = await syncMainClone(
          project.rootPath,
          task.baseBranch,
          this.deps.getToken(),
        );
        mainRepoSyncMessage = syncRes.message;
        if (syncRes.status === 'updated') {
          mainRepoSyncState = 'updated';
          this.deps.onWorktreesChanged?.(project.id);
        } else if (syncRes.status === 'up_to_date') {
          mainRepoSyncState = 'up_to_date';
        } else if (
          syncRes.status === 'skipped_wrong_branch' ||
          syncRes.status === 'skipped_dirty'
        ) {
          mainRepoSyncState = 'warning';
        } else {
          mainRepoSyncState = 'error';
        }
        const logLevel =
          mainRepoSyncState === 'error'
            ? 'error'
            : mainRepoSyncState === 'warning'
              ? 'warn'
              : 'info';
        const gitLogBlock = syncRes.gitOutput ? `\n${syncRes.gitOutput}` : '';
        this.log(
          logLevel,
          `Auto-merge: main clone sync for ${task.id} (${project.rootPath}): ${syncRes.message}${gitLogBlock}`,
        );
      } catch (err) {
        mainRepoSyncState = 'error';
        mainRepoSyncMessage = `Не удалось обновить главный клон: ${this.safeError(err)}`;
        this.log('error', `Auto-merge: main clone sync failed for ${task.id}: ${mainRepoSyncMessage}`);
      }

      const updated: GitHubWatcherTaskRecord = {
        ...task,
        prState: 'merged',
        autoMergeState: 'merged',
        autoMergeCheckedSha: headSha,
        autoMergedAt: mergedAt,
        mainRepoSyncState,
        mainRepoSyncMessage,
        updatedAt: mergedAt,
      };
      delete updated.autoMergeMessage;
      this.updateTaskInPlace(updated);
    }
  }

  private async scheduleConflictResolution(opts: {
    task: GitHubWatcherTaskRecord;
    project: ProjectRecord;
    pr: GitHubPullRequestState;
    headSha: string;
    settings: GitHubWatcherSettings;
  }): Promise<void> {
    const { task, project, pr, headSha, settings } = opts;

    if (
      (task.autoMergeState === 'conflict_failed' || task.autoMergeState === 'waiting_ci') &&
      task.autoMergeCheckedSha === headSha
    ) {
      return;
    }
    if (this.activeRuns.has(task.id)) return;

    const attempts = task.conflictResolveAttempts ?? 0;
    if (attempts >= MAX_CONFLICT_RESOLVE_ATTEMPTS) {
      const message = `Исчерпан лимит авторазрешения конфликтов (${MAX_CONFLICT_RESOLVE_ATTEMPTS} попытки) — требуется ручное вмешательство`;
      await this.failConflictResolution({
        task,
        prNumber: pr.number,
        headSha,
        reason: message,
        commentBody: `В PR обнаружены конфликты с \`${task.baseBranch}\`, но исчерпан лимит автоматических попыток (${MAX_CONFLICT_RESOLVE_ATTEMPTS}). Пожалуйста, разрешите конфликты вручную.`,
      });
      return;
    }

    if (this.activeRuns.size >= settings.maxConcurrent) {
      this.log(
        'info',
        `Auto-merge: conflict detected on PR #${pr.number} for ${task.id}, waiting for free concurrent slot`,
      );
      return;
    }

    const attemptNumber = attempts + 1;
    const runPromise = this.resolvePullRequestConflicts({
      task,
      project,
      pr,
      headSha,
      settings,
      attemptNumber,
    })
      .catch((err) => {
        this.log(
          'error',
          `Unhandled conflict resolution error for ${task.id}: ${this.safeError(err)}`,
        );
      })
      .finally(() => {
        this.activeRuns.delete(task.id);
        this.emitState();
      });

    this.activeRuns.set(task.id, runPromise);
  }

  private async failConflictResolution(opts: {
    task: GitHubWatcherTaskRecord;
    prNumber: number;
    headSha: string;
    reason: string;
    commentBody?: string;
    worktreePathToAbort?: string;
  }): Promise<void> {
    const abortFn = this.deps.abortWorktreeMerge ?? abortWorktreeMerge;
    if (opts.worktreePathToAbort) {
      await abortFn(opts.worktreePathToAbort).catch(() => {});
    }

    const safeReason = truncateErrorTail(
      sanitizeGitHubTokenFromText(opts.reason, this.deps.getToken()),
      MAX_ERROR_LOG_CHARS,
    );
    const marker = formatWatcherMarker({
      kind: 'conflicts',
      issueNumber: opts.task.issueNumber,
      provider: opts.task.provider,
      model: opts.task.model,
    });
    const body = sanitizeGitHubTokenFromText(
      `${opts.commentBody ?? safeReason}\n\n${marker}`,
      this.deps.getToken(),
    );

    try {
      await this.deps.github.addLabels(opts.task.repoFullName, opts.prNumber, [
        GITHUB_WATCHER_LABELS.CONFLICTS,
      ]);
    } catch (err) {
      this.log(
        'warn',
        `Conflicts: failed to add ${GITHUB_WATCHER_LABELS.CONFLICTS} label on PR #${opts.prNumber} for ${opts.task.id}: ${this.safeError(err)}`,
      );
    }
    try {
      await this.deps.github.createIssueComment(opts.task.repoFullName, opts.prNumber, body);
    } catch (err) {
      this.log(
        'warn',
        `Conflicts: failed to post failure comment on PR #${opts.prNumber} for ${opts.task.id}: ${this.safeError(err)}`,
      );
    }

    this.log('warn', `Conflicts: ${opts.task.id} PR #${opts.prNumber}: ${safeReason}`);
    const latest = this.tasks.find((t) => t.id === opts.task.id) ?? opts.task;
    this.updateTaskInPlace({
      ...latest,
      autoMergeState: 'conflict_failed',
      autoMergeCheckedSha: opts.headSha,
      autoMergeMessage: safeReason,
      updatedAt: this.now(),
    });
  }

  private async resolvePullRequestConflicts(opts: {
    task: GitHubWatcherTaskRecord;
    project: ProjectRecord;
    pr: GitHubPullRequestState;
    headSha: string;
    settings: GitHubWatcherSettings;
    attemptNumber: number;
  }): Promise<void> {
    const { project, pr, headSha, settings, attemptNumber } = opts;
    let task: GitHubWatcherTaskRecord = {
      ...opts.task,
      autoMergeState: 'resolving_conflicts',
      autoMergeCheckedSha: headSha,
      conflictResolveAttempts: attemptNumber,
      autoMergeMessage: `Разрешение конфликтов (попытка ${attemptNumber}/${MAX_CONFLICT_RESOLVE_ATTEMPTS})…`,
      updatedAt: this.now(),
    };
    this.updateTaskInPlace(task);

    try {
      await this.deps.github.addLabels(task.repoFullName, pr.number, [
        GITHUB_WATCHER_LABELS.CONFLICTS,
      ]);
    } catch (err) {
      this.log(
        'warn',
        `Conflicts: failed to add ${GITHUB_WATCHER_LABELS.CONFLICTS} label on PR #${pr.number} for ${task.id}: ${this.safeError(err)}`,
      );
    }

    const prepareFn =
      this.deps.prepareWorktreeForConflictResolution ?? prepareWorktreeForConflictResolution;
    const finalizeFn =
      this.deps.finalizeConflictResolutionMerge ?? finalizeConflictResolutionMerge;

    let prep: ConflictWorktreePrepareResult;
    try {
      prep = await prepareFn(project.rootPath, {
        worktreePath: task.worktreePath,
        branchName: task.branchName,
        baseBranch: task.baseBranch,
        githubToken: this.deps.getToken(),
      });
    } catch (err) {
      await this.failConflictResolution({
        task,
        prNumber: pr.number,
        headSha,
        reason: `Ошибка подготовки worktree для разрешения конфликтов: ${this.safeError(err)}`,
      });
      return;
    }

    const prepGitLog = prep.gitOutput ? `\n${prep.gitOutput}` : '';
    this.log(
      prep.status === 'failed' || prep.status === 'dirty' ? 'warn' : 'info',
      `Conflicts: prepare for ${task.id} PR #${pr.number} -> ${prep.status}: ${prep.message}${prepGitLog}`,
    );

    if (prep.worktreePath && prep.worktreePath !== task.worktreePath) {
      task = {
        ...task,
        worktreePath: prep.worktreePath,
        worktreeId: `${project.id}:${prep.worktreePath.toLowerCase()}`,
        updatedAt: this.now(),
      };
      delete task.worktreeCleanupState;
      delete task.worktreeCleanupReason;
      delete task.worktreeCleanedAt;
      this.updateTaskInPlace(task);
      this.deps.onWorktreesChanged?.(project.id);
    }

    if (prep.status === 'dirty' || prep.status === 'failed' || !prep.worktreePath) {
      await this.failConflictResolution({
        task,
        prNumber: pr.number,
        headSha,
        reason: prep.message,
        commentBody: `Не удалось автоматически подготовить разрешение конфликтов для \`${task.branchName}\`:\n\n${prep.message}`,
      });
      return;
    }

    const wtPath = prep.worktreePath;
    const wtId = task.worktreeId ?? `${project.id}:${wtPath.toLowerCase()}`;

    if (prep.status === 'merged_cleanly') {
      try {
        await this.deps.pushWorktreeBranch(wtPath, task.branchName, this.deps.getToken(), {
          noVerify: !settings.runGitHooksOnPush,
        });
      } catch (err) {
        const detail = truncateErrorTail(this.safeError(err), MAX_ERROR_LOG_CHARS);
        await this.failConflictResolution({
          task,
          prNumber: pr.number,
          headSha,
          reason: `Не удалось запушить ветку ${task.branchName} после мерджа ${task.baseBranch}: ${detail}`,
          commentBody: `Ветка \`origin/${task.baseBranch}\` вмерджена без конфликтов, но не удалось запушить \`${task.branchName}\`:\n\n${formatCodeBlock(detail)}`,
        });
        return;
      }

      await this.deps.github
        .removeLabel(task.repoFullName, pr.number, GITHUB_WATCHER_LABELS.CONFLICTS)
        .catch(() => {});
      const marker = formatWatcherMarker({
        kind: 'conflicts',
        issueNumber: task.issueNumber,
        provider: task.provider,
        model: task.model,
      });
      await this.deps.github
        .createIssueComment(
          task.repoFullName,
          pr.number,
          `Ветка \`origin/${task.baseBranch}\` вмерджена в \`${task.branchName}\` без конфликтов и запушена. Ждём CI для автомерджа.\n\n${marker}`,
        )
        .catch(() => {});

      const updated: GitHubWatcherTaskRecord = {
        ...task,
        autoMergeState: 'waiting_ci',
        autoMergeCheckedSha: headSha,
        updatedAt: this.now(),
      };
      delete updated.autoMergeMessage;
      this.updateTaskInPlace(updated);
      return;
    }

    // prep.status === 'conflicts': launch agent to resolve conflicts.
    let activeRoute: ActiveRoute = {
      provider: task.provider,
      ...(task.model ? { model: task.model } : {}),
      ...(task.effort ? { effort: task.effort } : {}),
    };

    const readinessError = await this.checkRouteReadiness(activeRoute);
    if (readinessError) {
      await this.failConflictResolution({
        task,
        prNumber: pr.number,
        headSha,
        worktreePathToAbort: wtPath,
        reason: `Не удалось запустить агента для разрешения конфликтов: ${readinessError}`,
      });
      return;
    }

    const startMarker = formatWatcherMarker({
      kind: 'conflicts',
      issueNumber: task.issueNumber,
      provider: activeRoute.provider,
      model: activeRoute.model,
    });
    const modelNote = activeRoute.model ? ` (модель \`${activeRoute.model}\`)` : '';
    await this.deps.github
      .createIssueComment(
        task.repoFullName,
        pr.number,
        [
          `Обнаружены конфликты мерджа с \`origin/${task.baseBranch}\` (попытка ${attemptNumber}/${MAX_CONFLICT_RESOLVE_ATTEMPTS}). Передано агенту \`${activeRoute.provider}\`${modelNote}.`,
          '',
          'Конфликтные файлы:',
          ...prep.conflictedFiles.map((f) => `- \`${f}\``),
          '',
          startMarker,
        ].join('\n'),
      )
      .catch(() => {});

    const prompt = buildConflictResolutionPrompt({
      repoFullName: task.repoFullName,
      issueNumber: task.issueNumber,
      issueTitle: task.issueTitle,
      prNumber: pr.number,
      prUrl: task.prUrl ?? pr.htmlUrl,
      baseBranch: task.baseBranch,
      branchName: task.branchName,
      conflictedFiles: prep.conflictedFiles,
      hasAgentsMd: this.deps.hasAgentsMd(wtPath),
    });

    let session = this.deps.createSession({
      worktreeId: wtId,
      title: `Конфликты PR #${pr.number}: ${task.issueTitle}`.slice(0, 72),
      agentType: activeRoute.provider,
      model: activeRoute.model,
      effort: activeRoute.effort,
    });
    task = { ...task, sessionId: session.id, updatedAt: this.now() };
    this.updateTaskInPlace(task);

    let outcome = await this.executeAgentWithTimeout({
      session,
      cwd: wtPath,
      prompt,
      timeoutMs: Math.max(1, settings.taskTimeoutMinutes) * 60_000,
    });

    if (
      outcome.status === 'error' &&
      this.canFallback(settings, activeRoute) &&
      isGitHubWatcherLimitError(`${outcome.reason ?? ''}\n${outcome.logSnippet}`)
    ) {
      const fallback = settings.fallbackRoute;
      const fallbackRoute: ActiveRoute = {
        provider: fallback.provider,
        ...(fallback.model.trim() ? { model: fallback.model.trim() } : {}),
        ...(fallback.effort ? { effort: fallback.effort } : {}),
      };
      const fallbackReadinessError = await this.checkRouteReadiness(fallbackRoute);
      if (!fallbackReadinessError) {
        activeRoute = fallbackRoute;
        session = this.deps.createSession({
          worktreeId: wtId,
          title: `Конфликты PR #${pr.number}: ${task.issueTitle}`.slice(0, 72),
          agentType: activeRoute.provider,
          model: activeRoute.model,
          effort: activeRoute.effort,
        });
        task = { ...task, sessionId: session.id, updatedAt: this.now() };
        this.updateTaskInPlace(task);

        outcome = await this.executeAgentWithTimeout({
          session,
          cwd: wtPath,
          prompt,
          timeoutMs: Math.max(1, settings.taskTimeoutMinutes) * 60_000,
        });
      }
    }

    if (outcome.status !== 'idle') {
      const snippet = outcome.logSnippet
        ? `\n\nПоследний вывод:\n${formatCodeBlock(outcome.logSnippet)}`
        : '';
      await this.failConflictResolution({
        task,
        prNumber: pr.number,
        headSha,
        worktreePathToAbort: wtPath,
        reason: `Агент не смог разрешить конфликты: ${outcome.reason || 'ошибка выполнения'}`,
        commentBody: `Агент \`${activeRoute.provider}\` не смог разрешить конфликты в \`${task.branchName}\`: ${outcome.reason || 'ошибка выполнения'}${snippet}`,
      });
      return;
    }

    let finalize: ConflictMergeFinalizeResult;
    try {
      finalize = await finalizeFn(wtPath, task.baseBranch);
    } catch (err) {
      await this.failConflictResolution({
        task,
        prNumber: pr.number,
        headSha,
        worktreePathToAbort: wtPath,
        reason: `Ошибка завершения merge-коммита: ${this.safeError(err)}`,
      });
      return;
    }

    const finGitLog = finalize.gitOutput ? `\n${finalize.gitOutput}` : '';
    this.log(
      finalize.ok ? 'info' : 'warn',
      `Conflicts: finalize for ${task.id} PR #${pr.number} -> ok=${finalize.ok}: ${finalize.message}${finGitLog}`,
    );

    if (!finalize.ok) {
      await this.failConflictResolution({
        task,
        prNumber: pr.number,
        headSha,
        worktreePathToAbort: wtPath,
        reason: finalize.message,
        commentBody: `После работы агента \`${activeRoute.provider}\` не удалось завершить мердж с \`origin/${task.baseBranch}\`:\n\n${finalize.message}`,
      });
      return;
    }

    try {
      await this.deps.pushWorktreeBranch(wtPath, task.branchName, this.deps.getToken(), {
        noVerify: !settings.runGitHooksOnPush,
      });
    } catch (err) {
      const detail = truncateErrorTail(this.safeError(err), MAX_ERROR_LOG_CHARS);
      await this.failConflictResolution({
        task,
        prNumber: pr.number,
        headSha,
        reason: `Конфликты разрешены, но не удалось запушить ${task.branchName}: ${detail}`,
        commentBody: `Конфликты разрешены агентом \`${activeRoute.provider}\`, но не удалось запушить ветку \`${task.branchName}\`:\n\n${formatCodeBlock(detail)}`,
      });
      return;
    }

    await this.deps.github
      .removeLabel(task.repoFullName, pr.number, GITHUB_WATCHER_LABELS.CONFLICTS)
      .catch(() => {});

    const doneMarker = formatWatcherMarker({
      kind: 'conflicts',
      issueNumber: task.issueNumber,
      provider: activeRoute.provider,
      model: activeRoute.model,
    });
    await this.deps.github
      .createIssueComment(
        task.repoFullName,
        pr.number,
        `Конфликты с \`origin/${task.baseBranch}\` разрешены агентом \`${activeRoute.provider}\` и запушены в \`${task.branchName}\`. Ждём CI для автомерджа.\n\n${doneMarker}`,
      )
      .catch(() => {});

    const updated: GitHubWatcherTaskRecord = {
      ...task,
      autoMergeState: 'waiting_ci',
      autoMergeCheckedSha: headSha,
      updatedAt: this.now(),
    };
    delete updated.autoMergeMessage;
    this.updateTaskInPlace(updated);
  }

  private async cleanupMergedTaskWorktrees(
    projectsById: Map<string, ProjectRecord>,
    mergedPrCache?: Map<string, GitHubPullRequestState>,
  ): Promise<void> {
    if (!this.deps.github.getPullRequest) return;

    const candidates = this.tasks.filter(
      (task) =>
        task.status === 'done' &&
        typeof task.prNumber === 'number' &&
        task.prNumber > 0 &&
        Boolean(task.worktreePath) &&
        task.worktreeCleanupState !== 'removed' &&
        task.worktreeCleanupState !== 'skipped' &&
        task.prState !== 'closed' &&
        !this.activeRuns.has(task.id),
    );

    for (const task of candidates) {
      if (this.disposed) break;
      const project = projectsById.get(task.projectId);
      if (!project || !task.worktreePath || !task.prNumber) continue;

      let pr: GitHubPullRequestState | null = mergedPrCache?.get(task.id) ?? null;
      if (!pr) {
        try {
          pr = await this.deps.github.getPullRequest(task.repoFullName, task.prNumber);
        } catch (err) {
          this.log(
            'warn',
            `Failed to check PR #${task.prNumber} for ${task.id}: ${this.safeError(err)}`,
          );
          continue;
        }
      }
      if (!pr) continue;

      if (pr.merged) {
        if (!this.checkManagedWorktreePath(task.worktreePath)) {
          this.updateTaskInPlace({
            ...task,
            prState: 'merged',
            worktreeCleanupState: 'skipped',
            worktreeCleanupReason: 'worktree оставлен: путь вне управляемой папки',
            updatedAt: this.now(),
          });
          continue;
        }

        let safety: WorktreeCleanupSafetyResult;
        try {
          safety = await this.checkWorktreeCleanupSafety(task.worktreePath, {
            prHeadSha: pr.headSha,
            branchName: task.branchName,
            baseBranch: task.baseBranch,
          });
        } catch (err) {
          this.log(
            'warn',
            `Failed to inspect worktree ${task.worktreePath} for ${task.id}: ${this.safeError(err)}`,
          );
          continue;
        }

        if (!safety.safe) {
          const reason =
            safety.reason === 'unmerged_commits'
              ? 'worktree оставлен: есть локальные коммиты, не вошедшие в PR'
              : 'worktree оставлен: есть локальные изменения';
          this.updateTaskInPlace({
            ...task,
            prState: 'merged',
            worktreeCleanupState: 'skipped',
            worktreeCleanupReason: reason,
            updatedAt: this.now(),
          });
          continue;
        }

        try {
          await this.deleteManagedWorktree({
            projectId: project.id,
            repoPath: project.rootPath,
            worktreePath: task.worktreePath,
            branchName: task.branchName,
            force: false,
          });
        } catch (err) {
          this.log(
            'warn',
            `Failed to remove merged worktree for ${task.id}: ${this.safeError(err)}`,
          );
          continue;
        }

        const cleanedAt = this.now();
        const updated: GitHubWatcherTaskRecord = {
          ...task,
          prState: 'merged',
          worktreeCleanupState: 'removed',
          worktreeCleanedAt: cleanedAt,
          updatedAt: cleanedAt,
        };
        delete updated.worktreeCleanupReason;
        this.updateTaskInPlace(updated);
        this.deps.onWorktreesChanged?.(project.id);
        continue;
      }

      if (pr.state === 'closed') {
        this.updateTaskInPlace({
          ...task,
          prState: 'closed',
          updatedAt: this.now(),
        });
      }
    }
  }

  async removeTaskWorktree(taskId: string): Promise<GitHubWatcherSnapshot> {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) return this.getSnapshot();
    if (task.status === 'running' || this.activeRuns.has(taskId)) {
      throw new Error('Нельзя удалить worktree активной задачи');
    }
    if (!task.worktreePath || task.worktreeCleanupState === 'removed') {
      return this.getSnapshot();
    }
    if (!this.checkManagedWorktreePath(task.worktreePath)) {
      throw new Error('Worktree находится вне управляемой папки наблюдателя');
    }

    const project = this.deps.getProjects().find((p) => p.id === task.projectId);
    if (!project) {
      throw new Error(`Проект для ${task.repoFullName} не найден в PartyVibeIDE`);
    }

    await this.deleteManagedWorktree({
      projectId: project.id,
      repoPath: project.rootPath,
      worktreePath: task.worktreePath,
      branchName: task.branchName,
      force: true,
    });

    const cleanedAt = this.now();
    const updated: GitHubWatcherTaskRecord = {
      ...task,
      worktreeCleanupState: 'removed',
      worktreeCleanedAt: cleanedAt,
      updatedAt: cleanedAt,
    };
    delete updated.worktreeCleanupReason;
    this.updateTaskInPlace(updated);
    this.deps.onWorktreesChanged?.(project.id);
    return this.getSnapshot();
  }

  async markInterruptedTaskFailed(taskId: string): Promise<GitHubWatcherSnapshot> {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task || task.status !== 'interrupted') return this.getSnapshot();

    const reason = 'Задача была прервана при перезапуске PartyVibeIDE и помечена как failed.';
    try {
      await this.deps.github.removeLabel(
        task.repoFullName,
        task.issueNumber,
        GITHUB_WATCHER_LABELS.IN_PROGRESS,
      );
      await this.deps.github.addLabels(task.repoFullName, task.issueNumber, [
        GITHUB_WATCHER_LABELS.FAILED,
      ]);
      const marker = formatWatcherMarker({
        kind: 'failed',
        issueNumber: task.issueNumber,
        provider: task.provider,
        model: task.model,
      });
      await this.deps.github.createIssueComment(
        task.repoFullName,
        task.issueNumber,
        `${reason}\n\n${marker}`,
      );
    } catch (err) {
      this.log('warn', `Failed to update GitHub for ${taskId}: ${this.safeError(err)}`);
    }

    const updated: GitHubWatcherTaskRecord = {
      ...task,
      status: 'failed',
      error: reason,
      updatedAt: this.now(),
      finishedAt: this.now(),
    };
    this.upsertTask(updated);
    this.deps.onLifecycleEvent?.({ type: 'task_failed', task: updated });
    return this.getSnapshot();
  }

  async retryTask(taskId: string): Promise<GitHubWatcherSnapshot> {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task || (task.status !== 'interrupted' && task.status !== 'failed')) {
      return this.getSnapshot();
    }
    if (this.activeRuns.has(taskId)) return this.getSnapshot();

    const settings = this.deps.getSettings();
    const repoConfig = settings.repos.find((r) => r.projectId === task.projectId) ?? {
      projectId: task.projectId,
      repoFullName: task.repoFullName,
      enabled: true,
      baseBranch: task.baseBranch,
    };
    const project = this.deps.getProjects().find((p) => p.id === task.projectId);
    if (!project) {
      throw new Error(`Проект для ${task.repoFullName} не найден в PartyVibeIDE`);
    }

    const issue = await this.deps.github.getIssue(task.repoFullName, task.issueNumber);
    await this.deps.github
      .removeLabel(task.repoFullName, task.issueNumber, GITHUB_WATCHER_LABELS.FAILED)
      .catch(() => {});

    const publishOnly = isPublishRetryableStage(task.failedStage) && Boolean(task.branchName);
    const runPromise = (
      publishOnly
        ? this.retryPublishTask({
            project,
            repoConfig,
            issue,
            previousTask: task,
          })
        : this.runIssueTask({
            project,
            repoConfig,
            issue,
            reuseExistingWorktree: true,
            preferredBranchName: task.branchName,
          })
    )
      .catch((err) => {
        this.log('error', `Retry failed for ${taskId}: ${this.safeError(err)}`);
      })
      .finally(() => {
        this.activeRuns.delete(taskId);
        this.emitState();
      });

    this.activeRuns.set(taskId, runPromise);
    this.emitState();
    return this.getSnapshot();
  }

  private async resolveBaseBranch(repoConfig: GitHubWatchedRepoConfig): Promise<string> {
    if (repoConfig.baseBranch?.trim()) {
      return normalizeGitBranchName(repoConfig.baseBranch) || repoConfig.baseBranch.trim();
    }
    const cached = this.defaultBranchCache.get(repoConfig.repoFullName);
    if (cached) return cached;
    const rawDetected = await this.deps.github.getRepoDefaultBranch(repoConfig.repoFullName);
    const detected = normalizeGitBranchName(rawDetected) || rawDetected.trim() || 'main';
    this.defaultBranchCache.set(repoConfig.repoFullName, detected);
    return detected;
  }

  private async failIssueBeforeRun(opts: {
    project: ProjectRecord;
    repoFullName: string;
    issue: GitHubIssueSummary;
    reason: string;
    provider?: GitHubWatcherCliAgent;
    model?: string;
    baseBranch?: string;
  }): Promise<void> {
    const marker = formatWatcherMarker({
      kind: 'failed',
      issueNumber: opts.issue.number,
      provider: opts.provider,
      model: opts.model,
    });
    try {
      await this.deps.github.removeLabel(
        opts.repoFullName,
        opts.issue.number,
        GITHUB_WATCHER_LABELS.IN_PROGRESS,
      );
      await this.deps.github.addLabels(opts.repoFullName, opts.issue.number, [
        GITHUB_WATCHER_LABELS.FAILED,
      ]);
      await this.deps.github.createIssueComment(
        opts.repoFullName,
        opts.issue.number,
        `Не удалось запустить задачу: ${opts.reason}\n\n${marker}`,
      );
    } catch (err) {
      this.log(
        'warn',
        `Failed to report routing/availability error for ${opts.repoFullName}#${opts.issue.number}: ${this.safeError(err)}`,
      );
    }

    const now = this.now();
    const task: GitHubWatcherTaskRecord = {
      id: makeTaskId(opts.repoFullName, opts.issue.number),
      projectId: opts.project.id,
      repoFullName: opts.repoFullName,
      issueNumber: opts.issue.number,
      issueTitle: opts.issue.title,
      issueUrl: opts.issue.htmlUrl,
      provider: opts.provider ?? 'opencode',
      ...(opts.model ? { model: opts.model } : {}),
      baseBranch: opts.baseBranch ?? 'main',
      branchName: slugifyIssueBranch(opts.issue.number, opts.issue.title),
      status: 'failed',
      error: opts.reason,
      startedAt: now,
      updatedAt: now,
      finishedAt: now,
    };
    this.upsertTask(task);
    this.deps.onLifecycleEvent?.({ type: 'task_failed', task });
  }

  private async checkRouteReadiness(route: ActiveRoute): Promise<string | null> {
    const available = await this.deps.isAgentAvailable(route.provider).catch(() => false);
    if (!available) {
      return `Провайдер \`${route.provider}\` не установлен или недоступен на этой машине.`;
    }
    const model = route.model?.trim();
    if (!model) return null;

    let ids: string[];
    try {
      const models = await this.deps.fetchAgentModels(route.provider);
      ids = models.map((m) => m.id.trim()).filter(Boolean);
    } catch (err) {
      this.log(
        'warn',
        `Failed to fetch models for ${route.provider}; skipping model validation: ${this.safeError(err)}`,
      );
      return null;
    }
    if (ids.length === 0) return null;
    if (ids.includes(model)) return null;

    const listed = ids.slice(0, MAX_LISTED_MODELS);
    const more = ids.length > listed.length ? ` и ещё ${ids.length - listed.length}` : '';
    return `Модель \`${model}\` не найдена у провайдера \`${route.provider}\`, доступные: ${listed.join(', ')}${more}.`;
  }

  private canFallback(settings: GitHubWatcherSettings, route: ActiveRoute): boolean {
    const fallback = settings.fallbackRoute;
    if (!fallback.enabled) return false;
    const sameProvider = fallback.provider === route.provider;
    const sameModel = (fallback.model ?? '').trim() === (route.model ?? '').trim();
    return !(sameProvider && sameModel);
  }

  private async retryPublishTask(opts: {
    project: ProjectRecord;
    repoConfig: GitHubWatchedRepoConfig;
    issue: GitHubIssueSummary;
    previousTask: GitHubWatcherTaskRecord;
  }): Promise<void> {
    const { project, repoConfig, issue, previousTask } = opts;
    const settings = this.deps.getSettings();
    const baseBranch = previousTask.baseBranch || (await this.resolveBaseBranch(repoConfig));
    const wt = await this.deps.createIssueWorktree(project.rootPath, {
      branchName: previousTask.branchName,
      baseBranch,
      reuseExisting: true,
      githubToken: this.deps.getToken(),
    });

    if (!wt.reused) {
      await this.runIssueTask({
        project,
        repoConfig,
        issue,
        reuseExistingWorktree: true,
        preferredBranchName: wt.branch,
        precreatedWorktree: wt,
      });
      return;
    }

    const activeRoute: ActiveRoute = {
      provider: previousTask.provider,
      ...(previousTask.model ? { model: previousTask.model } : {}),
      ...(previousTask.effort ? { effort: previousTask.effort } : {}),
    };
    const task: GitHubWatcherTaskRecord = {
      ...previousTask,
      baseBranch,
      branchName: wt.branch,
      worktreePath: wt.path,
      worktreeId: `${project.id}:${wt.path.toLowerCase()}`,
      status: 'running',
      updatedAt: this.now(),
    };
    delete task.error;
    delete task.failedStage;
    delete task.finishedAt;
    delete task.prState;
    delete task.autoMergeState;
    delete task.autoMergeMessage;
    delete task.autoMergeCheckedSha;
    delete task.autoMergedAt;
    delete task.conflictResolveAttempts;
    delete task.mainRepoSyncState;
    delete task.mainRepoSyncMessage;
    delete task.worktreeCleanupState;
    delete task.worktreeCleanupReason;
    delete task.worktreeCleanedAt;
    this.upsertTask(task);
    this.deps.onWorktreesChanged?.(project.id);

    try {
      await this.deps.github.addLabels(repoConfig.repoFullName, issue.number, [
        GITHUB_WATCHER_LABELS.IN_PROGRESS,
      ]);
    } catch (err) {
      await this.finishTaskFailed(
        task,
        `Не удалось обновить метки на GitHub: ${this.safeError(err)}`,
        {
          failedStage: previousTask.failedStage ?? 'push',
          commentBody: `Не удалось повторить публикацию ветки \`${wt.branch}\`: ${this.safeError(err)}`,
        },
      );
      return;
    }

    this.deps.onLifecycleEvent?.({ type: 'task_started', task: { ...task } });
    await this.publishWorktreeAndFinish({
      task,
      repoConfig,
      issue,
      wt,
      baseBranch,
      activeRoute,
      settings,
    });
  }

  private async runIssueTask(opts: {
    project: ProjectRecord;
    repoConfig: GitHubWatchedRepoConfig;
    issue: GitHubIssueSummary;
    reuseExistingWorktree: boolean;
    preferredBranchName?: string;
    precreatedWorktree?: { path: string; branch: string; reused: boolean };
  }): Promise<void> {
    const { project, repoConfig, issue } = opts;
    const settings = this.deps.getSettings();
    const routing = resolveIssueRouting(issue.labels, settings);

    if (!routing.ok) {
      await this.failIssueBeforeRun({
        project,
        repoFullName: repoConfig.repoFullName,
        issue,
        reason: routing.reason,
      });
      return;
    }

    const readinessError = await this.checkRouteReadiness({
      provider: routing.provider,
      model: routing.model,
      effort: routing.effort,
    });
    if (readinessError) {
      await this.failIssueBeforeRun({
        project,
        repoFullName: repoConfig.repoFullName,
        issue,
        provider: routing.provider,
        model: routing.model,
        reason: readinessError,
      });
      return;
    }

    const baseBranch = await this.resolveBaseBranch(repoConfig);
    const requestedBranch =
      opts.preferredBranchName || slugifyIssueBranch(issue.number, issue.title);
    const now = this.now();
    let activeRoute: ActiveRoute = {
      provider: routing.provider,
      ...(routing.model ? { model: routing.model } : {}),
      ...(routing.effort ? { effort: routing.effort } : {}),
    };
    let usedFallback = false;

    const task: GitHubWatcherTaskRecord = {
      id: makeTaskId(repoConfig.repoFullName, issue.number),
      projectId: project.id,
      repoFullName: repoConfig.repoFullName,
      issueNumber: issue.number,
      issueTitle: issue.title,
      issueUrl: issue.htmlUrl,
      provider: routing.provider,
      ...(routing.model ? { model: routing.model } : {}),
      ...(routing.effort ? { effort: routing.effort } : {}),
      ...(routing.difficulty ? { difficulty: routing.difficulty } : {}),
      baseBranch,
      branchName: requestedBranch,
      status: 'running',
      startedAt: now,
      updatedAt: now,
    };
    this.upsertTask(task);

    // 1. Mark issue as in-progress on GitHub immediately to prevent duplicate pickup.
    try {
      await this.deps.github.addLabels(repoConfig.repoFullName, issue.number, [
        GITHUB_WATCHER_LABELS.IN_PROGRESS,
      ]);
      const startMarker = formatWatcherMarker({
        kind: 'started',
        issueNumber: issue.number,
        provider: routing.provider,
        model: routing.model,
      });
      const modelNote = routing.model ? ` (модель \`${routing.model}\`)` : '';
      const effortNote = routing.effort ? `, effort \`${routing.effort}\`` : '';
      await this.deps.github.createIssueComment(
        repoConfig.repoFullName,
        issue.number,
        `Взято в работу агентом \`${routing.provider}\`${modelNote}${effortNote}.\n\n${startMarker}`,
      );
    } catch (err) {
      const detail = this.safeError(err);
      await this.finishTaskFailed(
        task,
        `Не удалось обновить метки/комментарий на GitHub: ${detail}`,
        {
          failedStage: 'prepare',
          commentBody: `Ошибка подготовки задачи наблюдателем:\n\nНе удалось обновить метки/комментарий на GitHub: ${detail}`,
        },
      );
      return;
    }

    this.deps.onLifecycleEvent?.({ type: 'task_started', task: { ...task } });

    let stage: GitHubWatcherTaskFailedStage = 'prepare';
    try {
      // 2. Create or reuse worktree from origin/<baseBranch>.
      const wt =
        opts.precreatedWorktree ??
        (await this.deps.createIssueWorktree(project.rootPath, {
          branchName: requestedBranch,
          baseBranch,
          reuseExisting: opts.reuseExistingWorktree,
          githubToken: this.deps.getToken(),
        }));
      task.branchName = wt.branch;
      task.worktreePath = wt.path;
      task.worktreeId = `${project.id}:${wt.path.toLowerCase()}`;
      task.updatedAt = this.now();
      this.upsertTask(task);
      this.deps.onWorktreesChanged?.(project.id);

      // 3. Load and filter issue comments, then build prompt.
      const allComments = await this.deps.github.listIssueComments(
        repoConfig.repoFullName,
        issue.number,
      );
      const trustedComments = filterTrustedIssueComments(
        allComments,
        settings.trustedCommentLogins,
      );
      const prompt = buildIssueAgentPrompt({
        repoFullName: repoConfig.repoFullName,
        issue,
        trustedComments,
        baseBranch,
        branchName: wt.branch,
        hasAgentsMd: this.deps.hasAgentsMd(wt.path),
      });

      // 4. Create visible PartyVibeIDE session and run the agent with timeout.
      stage = 'agent';
      let session = this.deps.createSession({
        worktreeId: task.worktreeId,
        title: `#${issue.number}: ${issue.title}`.slice(0, 72),
        agentType: activeRoute.provider,
        model: activeRoute.model,
        effort: activeRoute.effort,
      });
      task.sessionId = session.id;
      task.updatedAt = this.now();
      this.upsertTask(task);

      let outcome = await this.executeAgentWithTimeout({
        session,
        cwd: wt.path,
        prompt,
        timeoutMs: Math.max(1, settings.taskTimeoutMinutes) * 60_000,
      });

      if (
        outcome.status === 'error' &&
        this.canFallback(settings, activeRoute) &&
        isGitHubWatcherLimitError(`${outcome.reason ?? ''}\n${outcome.logSnippet}`)
      ) {
        const fromRoute = activeRoute;
        const fallback = settings.fallbackRoute;
        const fallbackRoute: ActiveRoute = {
          provider: fallback.provider,
          ...(fallback.model.trim() ? { model: fallback.model.trim() } : {}),
          ...(fallback.effort ? { effort: fallback.effort } : {}),
        };
        const fallbackReadinessError = await this.checkRouteReadiness(fallbackRoute);
        if (fallbackReadinessError) {
          const fromModel = fromRoute.model ? ` (модель \`${fromRoute.model}\`)` : '';
          await this.finishTaskFailed(
            task,
            `Агент \`${fromRoute.provider}\`${fromModel} упёрся в лимит. Резервный маршрут недоступен: ${fallbackReadinessError}`,
          );
          return;
        }

        activeRoute = fallbackRoute;
        usedFallback = true;
        const fromModel = fromRoute.model ? ` (модель \`${fromRoute.model}\`)` : '';
        const toModel = activeRoute.model ? ` (модель \`${activeRoute.model}\`)` : '';
        const handoffMarker = formatWatcherMarker({
          kind: 'handoff',
          issueNumber: issue.number,
          provider: activeRoute.provider,
          model: activeRoute.model,
        });
        try {
          await this.deps.github.createIssueComment(
            repoConfig.repoFullName,
            issue.number,
            `Агент \`${fromRoute.provider}\`${fromModel} упёрся в лимит. Передаю задачу резервному маршруту \`${activeRoute.provider}\`${toModel}.\n\n${handoffMarker}`,
          );
        } catch (err) {
          this.log(
            'warn',
            `Failed to post handoff comment for ${task.id}: ${this.safeError(err)}`,
          );
        }

        task.provider = activeRoute.provider;
        if (activeRoute.model) task.model = activeRoute.model;
        else delete task.model;
        if (activeRoute.effort) task.effort = activeRoute.effort;
        else delete task.effort;
        task.updatedAt = this.now();
        this.upsertTask(task);

        session = this.deps.createSession({
          worktreeId: task.worktreeId,
          title: `#${issue.number}: ${issue.title}`.slice(0, 72),
          agentType: activeRoute.provider,
          model: activeRoute.model,
          effort: activeRoute.effort,
        });
        task.sessionId = session.id;
        task.updatedAt = this.now();
        this.upsertTask(task);

        outcome = await this.executeAgentWithTimeout({
          session,
          cwd: wt.path,
          prompt,
          timeoutMs: Math.max(1, settings.taskTimeoutMinutes) * 60_000,
        });
      }

      if (outcome.status !== 'idle') {
        const snippet = outcome.logSnippet
          ? `\n\nПоследний вывод:\n\`\`\`\n${outcome.logSnippet}\n\`\`\``
          : '';
        const prefix = usedFallback ? 'Резервный маршрут не смог выполнить задачу. ' : '';
        await this.finishTaskFailed(
          task,
          `${prefix}${outcome.reason || 'Агент завершился с ошибкой.'}${snippet}`,
          { failedStage: 'agent' },
        );
        return;
      }

      // 5. Inspect changes, commit safe leftovers, push branch, open PR.
      await this.publishWorktreeAndFinish({
        task,
        repoConfig,
        issue,
        wt,
        baseBranch,
        activeRoute,
        settings,
      });
    } catch (err) {
      const detail = truncateErrorTail(this.safeError(err), MAX_ERROR_LOG_CHARS);
      if (stage === 'prepare') {
        await this.finishTaskFailed(task, detail, {
          failedStage: 'prepare',
          commentBody: `Ошибка подготовки задачи наблюдателем:\n\n${formatCodeBlock(detail)}`,
        });
      } else {
        await this.finishTaskFailed(task, detail, { failedStage: stage });
      }
    }
  }

  private async publishWorktreeAndFinish(opts: {
    task: GitHubWatcherTaskRecord;
    repoConfig: GitHubWatchedRepoConfig;
    issue: GitHubIssueSummary;
    wt: { path: string; branch: string };
    baseBranch: string;
    activeRoute: ActiveRoute;
    settings: GitHubWatcherSettings;
  }): Promise<void> {
    const { task, repoConfig, issue, wt, baseBranch, activeRoute, settings } = opts;

    const changeState = await this.deps.getWorktreeChangeState(wt.path, baseBranch);
    if (
      changeState.aheadCommits === 0 &&
      changeState.uncommittedSafeFiles.length === 0
    ) {
      const secretHint =
        changeState.skippedSecretFiles.length > 0
          ? ` (проигнорированы секретные файлы: ${changeState.skippedSecretFiles.length})`
          : '';
      await this.finishTaskFailed(
        task,
        `Агент завершил работу, но не внёс изменений относительно \`origin/${baseBranch}\`${secretHint}.`,
        { failedStage: 'agent' },
      );
      return;
    }

    if (changeState.uncommittedSafeFiles.length > 0) {
      try {
        await this.deps.commitSafeWorktreeChanges(
          wt.path,
          `feat: resolve #${issue.number} ${issue.title.slice(0, 60)}`,
          changeState.uncommittedSafeFiles,
        );
      } catch (err) {
        const detail = truncateErrorTail(this.safeError(err), MAX_ERROR_LOG_CHARS);
        await this.finishTaskFailed(
          task,
          `Не удалось закоммитить изменения в ветке ${wt.branch}: ${detail}`,
          {
            failedStage: 'commit',
            commentBody: [
              `Агент \`${task.provider}\` завершил работу, но не удалось закоммитить изменения в ветке \`${wt.branch}\`:`,
              '',
              formatCodeBlock(detail),
              '',
              `Worktree сохранён: \`${wt.path}\``,
              'Можно исправить вручную или нажать «Повторить пуш» в PartyVibeIDE — агент не будет запускаться заново.',
            ].join('\n'),
          },
        );
        return;
      }
    }

    try {
      await this.deps.pushWorktreeBranch(wt.path, wt.branch, this.deps.getToken(), {
        noVerify: !settings.runGitHooksOnPush,
      });
    } catch (err) {
      const detail = truncateErrorTail(this.safeError(err), MAX_ERROR_LOG_CHARS);
      await this.finishTaskFailed(
        task,
        `Не удалось запушить ветку ${wt.branch}: ${detail}`,
        {
          failedStage: 'push',
          commentBody: [
            `Агент \`${task.provider}\` завершил работу, но не удалось запушить ветку \`${wt.branch}\`:`,
            '',
            formatCodeBlock(detail),
            '',
            `Worktree сохранён: \`${wt.path}\``,
            'Можно допушить вручную или нажать «Повторить пуш» в PartyVibeIDE — агент не будет запускаться заново.',
          ].join('\n'),
        },
      );
      return;
    }

    let pr: GitHubPullRequestResult;
    try {
      const prMarker = formatWatcherMarker({
        kind: 'pr',
        issueNumber: issue.number,
        provider: activeRoute.provider,
        model: activeRoute.model,
      });
      const existingPr = await this.deps.github.findOpenPullRequestByHead(
        repoConfig.repoFullName,
        wt.branch,
      );
      pr =
        existingPr ??
        (await this.deps.github.createPullRequest(repoConfig.repoFullName, {
          title: `${issue.title} (#${issue.number})`,
          body: [
            `Closes #${issue.number}`,
            '',
            `Автоматически создано наблюдателем PartyVibeIDE (агент \`${activeRoute.provider}\`${activeRoute.model ? `, модель \`${activeRoute.model}\`` : ''}).`,
            '',
            prMarker,
          ].join('\n'),
          head: wt.branch,
          base: baseBranch,
          draft: settings.openPrAsDraft,
        }));
    } catch (err) {
      const detail = truncateErrorTail(this.safeError(err), MAX_ERROR_LOG_CHARS);
      await this.finishTaskFailed(
        task,
        `Не удалось создать Pull Request для ветки ${wt.branch}: ${detail}`,
        {
          failedStage: 'pr',
          commentBody: [
            `Агент \`${task.provider}\` завершил работу и запушил ветку \`${wt.branch}\`, но не удалось создать Pull Request:`,
            '',
            formatCodeBlock(detail),
            '',
            `Worktree сохранён: \`${wt.path}\``,
            'Можно открыть PR вручную или нажать «Повторить пуш» в PartyVibeIDE — агент не будет запускаться заново.',
          ].join('\n'),
        },
      );
      return;
    }

    // 6. Update labels and comment PR link on issue.
    try {
      await this.deps.github.removeLabel(
        repoConfig.repoFullName,
        issue.number,
        GITHUB_WATCHER_LABELS.IN_PROGRESS,
      );
      await this.deps.github.addLabels(repoConfig.repoFullName, issue.number, [
        GITHUB_WATCHER_LABELS.DONE,
      ]);
      const doneMarker = formatWatcherMarker({
        kind: 'done',
        issueNumber: issue.number,
        provider: activeRoute.provider,
        model: activeRoute.model,
      });
      await this.deps.github.createIssueComment(
        repoConfig.repoFullName,
        issue.number,
        `Готово! Открыт Pull Request: ${pr.htmlUrl || `#${pr.number}`}\n\n${doneMarker}`,
      );
    } catch (err) {
      const detail = truncateErrorTail(this.safeError(err), MAX_ERROR_LOG_CHARS);
      await this.finishTaskFailed(
        task,
        `Pull Request создан (${pr.htmlUrl || `#${pr.number}`}), но не удалось обновить issue: ${detail}`,
        {
          failedStage: 'pr',
          commentBody: [
            `Агент \`${task.provider}\` завершил работу и запушил ветку \`${wt.branch}\`, но не удалось обновить статус issue:`,
            '',
            formatCodeBlock(detail),
            '',
            `Worktree сохранён: \`${wt.path}\``,
          ].join('\n'),
        },
      );
      return;
    }

    task.status = 'done';
    delete task.error;
    delete task.failedStage;
    delete task.autoMergeState;
    delete task.autoMergeMessage;
    delete task.autoMergeCheckedSha;
    delete task.autoMergedAt;
    delete task.conflictResolveAttempts;
    delete task.mainRepoSyncState;
    delete task.mainRepoSyncMessage;
    delete task.worktreeCleanupState;
    delete task.worktreeCleanupReason;
    delete task.worktreeCleanedAt;
    task.prUrl = pr.htmlUrl;
    task.prNumber = pr.number;
    task.prState = 'open';
    task.updatedAt = this.now();
    task.finishedAt = this.now();
    this.upsertTask(task);
    this.deps.onLifecycleEvent?.({ type: 'task_done', task: { ...task } });
  }

  private async executeAgentWithTimeout(opts: {
    session: UnifiedSessionRecord;
    cwd: string;
    prompt: string;
    timeoutMs: number;
  }): Promise<{
    status: 'idle' | 'error' | 'timeout' | 'waiting_input';
    reason?: string;
    logSnippet: string;
  }> {
    let textTail = '';
    let pendingQuestionText = '';
    let waitingInputRequested = false;
    let settled = false;

    return await new Promise((resolve) => {
      const finish = (result: {
        status: 'idle' | 'error' | 'timeout' | 'waiting_input';
        reason?: string;
        logSnippet: string;
      }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      const finishWaitingInput = () => {
        if (settled) return;
        const sanitizedQuestion = sanitizeGitHubTokenFromText(
          pendingQuestionText.trim(),
          this.deps.getToken(),
        );
        const reason = sanitizedQuestion
          ? `Агенту нужен ответ:\n\n${sanitizedQuestion}`
          : 'Агенту нужен ответ (статус waiting_input), но наблюдатель работает автономно.';
        finish({
          status: 'waiting_input',
          reason,
          logSnippet: sanitizeGitHubTokenFromText(textTail.trim(), this.deps.getToken()),
        });
        void this.deps
          .stopSessionTurn(opts.session.worktreeId, opts.session.id)
          .catch(() => {});
      };

      const timer = setTimeout(() => {
        finish({
          status: 'timeout',
          reason: `Превышен таймаут выполнения (${Math.round(opts.timeoutMs / 60_000)} мин).`,
          logSnippet: sanitizeGitHubTokenFromText(textTail.trim(), this.deps.getToken()),
        });
        void this.deps
          .stopSessionTurn(opts.session.worktreeId, opts.session.id)
          .catch(() => {});
      }, opts.timeoutMs);

      const onEvent = (event: AgentEvent) => {
        if (event.type === 'assistant_text' && event.delta) {
          textTail = (textTail + event.delta).slice(-MAX_ERROR_LOG_CHARS);
        } else if (event.type === 'question' && event.kind === 'question') {
          const formatted = formatAgentQuestion(event);
          if (formatted) {
            pendingQuestionText = formatted;
          }
          if (waitingInputRequested) {
            finishWaitingInput();
          } else {
            queueMicrotask(() => {
              if (!settled && pendingQuestionText) {
                finishWaitingInput();
              }
            });
          }
        } else if (event.type === 'status' && event.state === 'waiting_input') {
          waitingInputRequested = true;
          if (pendingQuestionText) {
            finishWaitingInput();
          } else {
            queueMicrotask(() => {
              if (!settled && waitingInputRequested) {
                finishWaitingInput();
              }
            });
          }
        } else if (event.type === 'status' && event.state === 'idle') {
          finish({
            status: event.state,
            logSnippet: sanitizeGitHubTokenFromText(textTail.trim(), this.deps.getToken()),
          });
        } else if (event.type === 'status' && event.state === 'error') {
          if (event.error?.trim()) {
            textTail = (textTail + (textTail ? '\n' : '') + event.error.trim()).slice(
              -MAX_ERROR_LOG_CHARS,
            );
          }
          finish({
            status: event.state,
            reason: 'Агент завершился со статусом error.',
            logSnippet: sanitizeGitHubTokenFromText(textTail.trim(), this.deps.getToken()),
          });
        }
      };

      void this.deps
        .runSessionTurn({
          session: opts.session,
          cwd: opts.cwd,
          prompt: opts.prompt,
          onEvent,
        })
        .catch((err) => {
          finish({
            status: 'error',
            reason: this.safeError(err),
            logSnippet: sanitizeGitHubTokenFromText(textTail.trim(), this.deps.getToken()),
          });
        });
    });
  }

  private async finishTaskFailed(
    task: GitHubWatcherTaskRecord,
    rawReason: string,
    opts?: {
      failedStage?: GitHubWatcherTaskFailedStage;
      commentBody?: string;
    },
  ): Promise<void> {
    const token = this.deps.getToken();
    const reason = truncateErrorTail(
      sanitizeGitHubTokenFromText(rawReason, token),
      MAX_ERROR_LOG_CHARS + 400,
    );
    const commentBody = opts?.commentBody
      ? sanitizeGitHubTokenFromText(opts.commentBody, token)
      : `Ошибка выполнения агентом \`${task.provider}\`:\n\n${reason}`;
    const marker = formatWatcherMarker({
      kind: 'failed',
      issueNumber: task.issueNumber,
      provider: task.provider,
      model: task.model,
    });
    try {
      await this.deps.github.removeLabel(
        task.repoFullName,
        task.issueNumber,
        GITHUB_WATCHER_LABELS.IN_PROGRESS,
      );
      await this.deps.github.addLabels(task.repoFullName, task.issueNumber, [
        GITHUB_WATCHER_LABELS.FAILED,
      ]);
      await this.deps.github.createIssueComment(
        task.repoFullName,
        task.issueNumber,
        `${commentBody}\n\n${marker}`,
      );
    } catch (err) {
      this.log(
        'warn',
        `Failed to post failure status to GitHub for ${task.id}: ${this.safeError(err)}`,
      );
    }

    task.status = 'failed';
    task.error = reason;
    if (opts?.failedStage) task.failedStage = opts.failedStage;
    else delete task.failedStage;
    task.updatedAt = this.now();
    task.finishedAt = this.now();
    this.upsertTask(task);
    this.deps.onLifecycleEvent?.({ type: 'task_failed', task: { ...task } });
  }
}
