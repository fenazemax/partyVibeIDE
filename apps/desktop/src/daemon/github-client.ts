import {
  sanitizeGitHubTokenFromText,
  type GitHubIssueComment,
  type GitHubIssueSummary,
  type GitHubTokenCheckResult,
  type GitHubWatcherMergeMethod,
} from '@partyvibe/shared';

export class GitHubApiError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string, message: string) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
    this.detail = detail;
  }
}

export function isGitHubPermissionError(err: unknown): boolean {
  if (err instanceof GitHubApiError) {
    return err.status === 401 || err.status === 403;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /GitHub API (?:401|403)\b|Resource not accessible by personal access token|Must have (?:push|write|admin) access/i.test(
    msg,
  );
}

export interface GitHubClientOptions {
  getToken: () => string | null;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  userAgent?: string;
}

export interface GitHubPullRequestResult {
  number: number;
  htmlUrl: string;
}

export interface GitHubPullRequestState {
  number: number;
  htmlUrl: string;
  state: 'open' | 'closed' | string;
  merged: boolean;
  mergedAt: string | null;
  headSha: string | null;
  headRef: string | null;
  draft?: boolean;
  baseRef?: string | null;
  mergeable?: boolean | null;
  mergeableState?: string | null;
}

export interface GitHubWorkflowRunSummary {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  htmlUrl: string;
  headSha: string;
}

export interface GitHubMergePullRequestResult {
  merged: boolean;
  sha?: string;
  message?: string;
}

interface RawGitHubIssue {
  number: number;
  title?: string;
  body?: string | null;
  html_url?: string;
  state?: string;
  labels?: Array<string | { name?: string }>;
  user?: { login?: string } | null;
  author_association?: string;
  created_at?: string;
  updated_at?: string;
  pull_request?: unknown;
}

interface RawGitHubComment {
  id: number;
  body?: string | null;
  user?: { login?: string } | null;
  author_association?: string;
  created_at?: string;
  updated_at?: string;
}

interface RawGitHubPullRequest {
  number: number;
  html_url?: string;
  state?: string;
  merged?: boolean;
  merged_at?: string | null;
  draft?: boolean;
  mergeable?: boolean | null;
  mergeable_state?: string | null;
  head?: {
    sha?: string;
    ref?: string;
  } | null;
  base?: {
    ref?: string;
  } | null;
}

interface RawGitHubWorkflowRun {
  id: number;
  name?: string;
  display_title?: string;
  status?: string;
  conclusion?: string | null;
  html_url?: string;
  head_sha?: string;
}

interface RawGitHubWorkflowRunsResponse {
  total_count?: number;
  workflow_runs?: RawGitHubWorkflowRun[];
}

interface RawGitHubMergeResponse {
  merged?: boolean;
  sha?: string;
  message?: string;
}

function encodeGitRefPath(refName: string): string {
  return refName
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function splitRepoFullName(repoFullName: string): { owner: string; repo: string } {
  const [owner, repo] = repoFullName.trim().split('/');
  if (!owner || !repo) {
    throw new Error(`Некорректное имя репозитория GitHub: "${repoFullName}"`);
  }
  return { owner, repo };
}

export class GitHubClient {
  private readonly getToken: () => string | null;
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;

  constructor(options: GitHubClientOptions) {
    this.getToken = options.getToken;
    this.apiBaseUrl = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.userAgent = options.userAgent ?? 'PartyVibeIDE-GitHubWatcher';
  }

  private async request<T>(
    path: string,
    init: {
      method?: string;
      body?: unknown;
      tokenOverride?: string | null;
      allow404?: boolean;
    } = {},
  ): Promise<{ status: number; data: T | null; headers: Headers }> {
    const token = (init.tokenOverride !== undefined ? init.tokenOverride : this.getToken())?.trim() ?? '';
    if (!token) {
      throw new Error('GitHub-токен не настроен');
    }

    const url = `${this.apiBaseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': this.userAgent,
    };
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: init.method ?? 'GET',
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(sanitizeGitHubTokenFromText(`Ошибка сети GitHub API: ${msg}`, token));
    }

    if (init.allow404 && response.status === 404) {
      return { status: 404, data: null, headers: response.headers };
    }

    const text = await response.text().catch(() => '');
    if (!response.ok) {
      let detail = text.slice(0, 300);
      try {
        const parsed = JSON.parse(text) as { message?: string };
        if (parsed?.message) detail = parsed.message;
      } catch {
        // use raw snippet
      }
      const safeDetail = sanitizeGitHubTokenFromText(detail || response.statusText, token);
      throw new GitHubApiError(
        response.status,
        safeDetail,
        sanitizeGitHubTokenFromText(
          `GitHub API ${response.status}: ${detail || response.statusText}`,
          token,
        ),
      );
    }

    if (!text.trim()) {
      return { status: response.status, data: null, headers: response.headers };
    }
    try {
      return { status: response.status, data: JSON.parse(text) as T, headers: response.headers };
    } catch {
      return { status: response.status, data: null, headers: response.headers };
    }
  }

  async verifyToken(tokenOverride?: string | null): Promise<GitHubTokenCheckResult> {
    const token = (tokenOverride !== undefined ? tokenOverride : this.getToken())?.trim() ?? '';
    if (!token) {
      return { ok: false, error: 'Токен не указан' };
    }
    try {
      const res = await this.request<{ login?: string }>('/user', { tokenOverride: token });
      const rawScopes = res.headers.get('x-oauth-scopes') ?? '';
      const scopes = rawScopes
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return {
        ok: true,
        login: res.data?.login,
        scopes,
      };
    } catch (err) {
      return {
        ok: false,
        error: sanitizeGitHubTokenFromText(
          err instanceof Error ? err.message : String(err),
          token,
        ),
      };
    }
  }

  async getRepoDefaultBranch(repoFullName: string): Promise<string> {
    const { owner, repo } = splitRepoFullName(repoFullName);
    const res = await this.request<{ default_branch?: string }>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    );
    return res.data?.default_branch?.trim() || 'main';
  }

  async listOpenIssues(repoFullName: string): Promise<GitHubIssueSummary[]> {
    const { owner, repo } = splitRepoFullName(repoFullName);
    const res = await this.request<RawGitHubIssue[]>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=open&sort=updated&direction=asc&per_page=100`,
    );
    const items = Array.isArray(res.data) ? res.data : [];
    return items.map((item) => mapRawIssue(item));
  }

  async getIssue(repoFullName: string, issueNumber: number): Promise<GitHubIssueSummary> {
    const { owner, repo } = splitRepoFullName(repoFullName);
    const res = await this.request<RawGitHubIssue>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}`,
    );
    if (!res.data) {
      throw new Error(`Issue #${issueNumber} не найден в ${repoFullName}`);
    }
    return mapRawIssue(res.data);
  }

  async listIssueComments(
    repoFullName: string,
    issueNumber: number,
  ): Promise<GitHubIssueComment[]> {
    const { owner, repo } = splitRepoFullName(repoFullName);
    const res = await this.request<RawGitHubComment[]>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}/comments?per_page=100`,
    );
    const items = Array.isArray(res.data) ? res.data : [];
    return items.map((c) => ({
      id: c.id,
      body: c.body ?? '',
      authorLogin: c.user?.login ?? '',
      authorAssociation: c.author_association ?? 'NONE',
      createdAt: c.created_at ?? '',
      updatedAt: c.updated_at ?? '',
    }));
  }

  async addLabels(repoFullName: string, issueNumber: number, labels: string[]): Promise<void> {
    if (labels.length === 0) return;
    const { owner, repo } = splitRepoFullName(repoFullName);
    await this.request(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}/labels`,
      { method: 'POST', body: { labels } },
    );
  }

  async removeLabel(repoFullName: string, issueNumber: number, label: string): Promise<void> {
    const { owner, repo } = splitRepoFullName(repoFullName);
    await this.request(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}/labels/${encodeURIComponent(label)}`,
      { method: 'DELETE', allow404: true },
    );
  }

  async createIssueComment(
    repoFullName: string,
    issueNumber: number,
    body: string,
  ): Promise<void> {
    const { owner, repo } = splitRepoFullName(repoFullName);
    await this.request(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}/comments`,
      { method: 'POST', body: { body } },
    );
  }

  async getPullRequest(
    repoFullName: string,
    pullNumber: number,
  ): Promise<GitHubPullRequestState | null> {
    const { owner, repo } = splitRepoFullName(repoFullName);
    const res = await this.request<RawGitHubPullRequest>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}`,
      { allow404: true },
    );
    if (res.status === 404 || !res.data || typeof res.data.number !== 'number') {
      return null;
    }
    return {
      number: res.data.number,
      htmlUrl: res.data.html_url ?? '',
      state: res.data.state ?? 'open',
      merged: Boolean(res.data.merged || res.data.merged_at),
      mergedAt: res.data.merged_at ?? null,
      headSha: res.data.head?.sha?.trim() || null,
      headRef: res.data.head?.ref?.trim() || null,
      ...(res.data.draft ? { draft: true } : {}),
      ...(res.data.base?.ref?.trim() ? { baseRef: res.data.base.ref.trim() } : {}),
      ...(res.data.mergeable !== undefined ? { mergeable: res.data.mergeable } : {}),
      ...(res.data.mergeable_state !== undefined
        ? {
            mergeableState: res.data.mergeable_state
              ? res.data.mergeable_state.trim().toLowerCase()
              : null,
          }
        : {}),
    };
  }

  async listWorkflowRunsForCommit(
    repoFullName: string,
    headSha: string,
  ): Promise<GitHubWorkflowRunSummary[]> {
    const sha = headSha.trim();
    if (!sha) return [];
    const { owner, repo } = splitRepoFullName(repoFullName);
    const res = await this.request<RawGitHubWorkflowRunsResponse>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=100`,
    );
    const runs = Array.isArray(res.data?.workflow_runs) ? res.data.workflow_runs : [];
    return runs.map((run) => ({
      id: run.id,
      name: run.name?.trim() || run.display_title?.trim() || `Workflow #${run.id}`,
      status: (run.status ?? '').trim().toLowerCase(),
      conclusion: run.conclusion ? run.conclusion.trim().toLowerCase() : null,
      htmlUrl: run.html_url ?? '',
      headSha: run.head_sha?.trim() || sha,
    }));
  }

  async mergePullRequest(
    repoFullName: string,
    pullNumber: number,
    params: {
      sha: string;
      mergeMethod: GitHubWatcherMergeMethod;
    },
  ): Promise<GitHubMergePullRequestResult> {
    const { owner, repo } = splitRepoFullName(repoFullName);
    const res = await this.request<RawGitHubMergeResponse>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}/merge`,
      {
        method: 'PUT',
        body: {
          sha: params.sha,
          merge_method: params.mergeMethod,
        },
      },
    );
    return {
      merged: Boolean(res.data?.merged ?? true),
      ...(res.data?.sha ? { sha: res.data.sha } : {}),
      ...(res.data?.message ? { message: res.data.message } : {}),
    };
  }

  async deleteBranch(repoFullName: string, branchName: string): Promise<boolean> {
    const cleanBranch = branchName.trim().replace(/^refs\/heads\//, '');
    if (!cleanBranch) return false;
    const { owner, repo } = splitRepoFullName(repoFullName);
    try {
      const res = await this.request(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeGitRefPath(cleanBranch)}`,
        { method: 'DELETE', allow404: true },
      );
      return res.status !== 404;
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 422 && /reference does not exist/i.test(err.detail)) {
        return false;
      }
      throw err;
    }
  }

  async findOpenPullRequestByHead(
    repoFullName: string,
    headBranch: string,
  ): Promise<GitHubPullRequestResult | null> {
    const { owner, repo } = splitRepoFullName(repoFullName);
    const head = encodeURIComponent(`${owner}:${headBranch}`);
    const res = await this.request<RawGitHubPullRequest[]>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=open&head=${head}&per_page=10`,
    );
    const first = Array.isArray(res.data) ? res.data[0] : undefined;
    if (!first || typeof first.number !== 'number') return null;
    return { number: first.number, htmlUrl: first.html_url ?? '' };
  }

  async createPullRequest(
    repoFullName: string,
    params: {
      title: string;
      body: string;
      head: string;
      base: string;
      draft?: boolean;
    },
  ): Promise<GitHubPullRequestResult> {
    const { owner, repo } = splitRepoFullName(repoFullName);
    const res = await this.request<RawGitHubPullRequest>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`,
      {
        method: 'POST',
        body: {
          title: params.title,
          body: params.body,
          head: params.head,
          base: params.base,
          draft: Boolean(params.draft),
        },
      },
    );
    if (!res.data || typeof res.data.number !== 'number') {
      throw new Error('GitHub API не вернул данные созданного Pull Request');
    }
    return {
      number: res.data.number,
      htmlUrl: res.data.html_url ?? '',
    };
  }
}

function mapRawIssue(item: RawGitHubIssue): GitHubIssueSummary {
  const labels = Array.isArray(item.labels)
    ? item.labels
        .map((l) => (typeof l === 'string' ? l : l?.name ?? ''))
        .filter((name): name is string => Boolean(name))
    : [];
  return {
    number: item.number,
    title: item.title ?? '',
    body: item.body ?? '',
    htmlUrl: item.html_url ?? '',
    state: item.state ?? 'open',
    labels,
    authorLogin: item.user?.login ?? '',
    authorAssociation: item.author_association ?? 'NONE',
    createdAt: item.created_at ?? '',
    updatedAt: item.updated_at ?? '',
    isPullRequest: Boolean(item.pull_request),
  };
}
