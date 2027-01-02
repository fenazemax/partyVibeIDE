import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import {
  buildDiffLineAnchorId,
  formatReviewSummaryForHelper,
  isSecretFile,
  normalizeReviewFilePath,
  parseReviewResponse,
  redactSecrets,
  sanitizeReviewText,
  type AgentEvent,
  type AgentType,
  type DiffFileStatus,
  type DiffFileSummary,
  type FileDiffDetail,
  type ReviewCommentMeta,
  type ReviewFinding,
  type ReviewResult,
  type UnifiedSessionRecord,
  type WorktreeReviewState,
  type WorktreeVisibility,
} from '@partyvibe/shared';
import { getDiffSummary, getFileDiff } from './git-service';
import type { HelperBridge } from './helper-bridge';
import type { UnifiedSessionStore } from './session-store';

export const MAX_REVIEW_DIFF_CHARS = 120_000;
export const MAX_REVIEW_MD_BYTES = 64 * 1024;
export const REVIEW_MD_FILENAME = 'REVIEW.md';

export interface NearestReviewMd {
  path: string;
  content: string;
}

export interface ReviewDiffFileEntry {
  path: string;
  status: DiffFileStatus;
  unifiedDiff: string;
  reviewMdPath: string | null;
}

export interface CollectedReviewPayload {
  files: ReviewDiffFileEntry[];
  reviewDocs: Map<string, string>;
  skippedFiles: string[];
  truncatedDiff: boolean;
  diffFingerprint: string;
}

function isPathInsideRoot(realRoot: string, realTarget: string): boolean {
  const normRoot = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
  const normTarget = process.platform === 'win32' ? realTarget.toLowerCase() : realTarget;
  const rel = relative(normRoot, normTarget);
  if (!rel) return true;
  return !rel.startsWith('..') && !isAbsolute(rel) && !/^[a-zA-Z]:/.test(rel);
}

/**
 * Safely finds the nearest REVIEW.md walking upward from a changed file's directory
 * to the worktree root. Refuses to traverse symlinks or read files outside the worktree.
 */
export function findNearestReviewMd(
  worktreePath: string,
  relFilePath: string,
  dirCache?: Map<string, NearestReviewMd | null>,
): NearestReviewMd | null {
  let realRoot: string;
  try {
    realRoot = realpathSync(worktreePath);
  } catch {
    return null;
  }

  const normalized = normalizeReviewFilePath(relFilePath);
  if (!normalized || normalized.includes('\0')) return null;

  const segments = normalized.split('/').filter(Boolean);
  if (segments.some((s) => s === '.' || s === '..' || s.includes('\\') || s.includes(':'))) {
    return null;
  }

  // Validate intermediate directories from root downward so we never follow a symlink dir
  const safeDirSegments: string[] = [];
  let cursor = resolve(worktreePath);
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!;
    const next = join(cursor, seg);
    const st = lstatSync(next, { throwIfNoEntry: false });
    if (!st) {
      // Directory may not exist for deleted files; stop descending and check existing ancestor dirs
      break;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      break;
    }
    try {
      const realNext = realpathSync(next);
      if (!isPathInsideRoot(realRoot, realNext)) break;
    } catch {
      break;
    }
    safeDirSegments.push(seg);
    cursor = next;
  }

  // Walk upward from deepest valid directory to worktree root
  for (let depth = safeDirSegments.length; depth >= 0; depth--) {
    const dirSegments = safeDirSegments.slice(0, depth);
    const cacheKey = dirSegments.join('/');
    if (dirCache && dirCache.has(cacheKey)) {
      const cached = dirCache.get(cacheKey);
      if (cached) return cached;
      continue;
    }

    const dirAbs = dirSegments.length > 0 ? join(worktreePath, ...dirSegments) : worktreePath;
    const candidateAbs = join(dirAbs, REVIEW_MD_FILENAME);
    let found: NearestReviewMd | null = null;

    const st = lstatSync(candidateAbs, { throwIfNoEntry: false });
    if (st && !st.isSymbolicLink() && st.isFile() && st.size <= MAX_REVIEW_MD_BYTES) {
      try {
        const realCandidate = realpathSync(candidateAbs);
        if (isPathInsideRoot(realRoot, realCandidate)) {
          const buf = readFileSync(candidateAbs);
          if (!buf.includes(0)) {
            const relReviewPath =
              dirSegments.length > 0
                ? `${dirSegments.join('/')}/${REVIEW_MD_FILENAME}`
                : REVIEW_MD_FILENAME;
            found = {
              path: relReviewPath,
              content: buf.toString('utf8').trim(),
            };
          }
        }
      } catch {
        found = null;
      }
    }

    if (dirCache) dirCache.set(cacheKey, found);
    if (found) return found;
  }

  return null;
}

export function computeDiffFingerprint(summary: readonly DiffFileSummary[]): string {
  const hash = createHash('sha256');
  const sorted = [...summary]
    .filter((f) => !f.isSecret && !isSecretFile(f.path))
    .sort((a, b) => a.path.localeCompare(b.path));
  for (const f of sorted) {
    hash.update(`${f.status}\t${f.path}\t+${f.additions}\t-${f.deletions}\n`);
  }
  return hash.digest('hex').slice(0, 16);
}

export async function collectReviewPayload(
  worktreePath: string,
  opts?: {
    maxDiffChars?: number;
    getDiffSummaryFn?: (cwd: string) => Promise<DiffFileSummary[]>;
    getFileDiffFn?: (cwd: string, relPath: string, status: DiffFileStatus) => Promise<FileDiffDetail>;
  },
): Promise<CollectedReviewPayload> {
  const maxDiffChars = Math.max(1000, opts?.maxDiffChars ?? MAX_REVIEW_DIFF_CHARS);
  const summaryFn = opts?.getDiffSummaryFn ?? getDiffSummary;
  const fileDiffFn = opts?.getFileDiffFn ?? getFileDiff;

  const summary = await summaryFn(worktreePath);
  const nonSecret = summary.filter((f) => !f.isSecret && !isSecretFile(f.path));

  const files: ReviewDiffFileEntry[] = [];
  const reviewDocs = new Map<string, string>();
  const skippedFiles: string[] = [];
  const dirCache = new Map<string, NearestReviewMd | null>();
  let usedChars = 0;
  let truncatedDiff = false;
  const fingerprintHash = createHash('sha256');

  for (const file of nonSecret) {
    fingerprintHash.update(`${file.status}\t${file.path}\t+${file.additions}\t-${file.deletions}\n`);
    let detail: FileDiffDetail;
    try {
      detail = await fileDiffFn(worktreePath, file.path, file.status);
    } catch {
      skippedFiles.push(file.path);
      continue;
    }

    if (detail.isBinary || !detail.unifiedDiff.trim()) {
      if (detail.isBinary) skippedFiles.push(file.path);
      continue;
    }

    const diffText = detail.unifiedDiff;
    fingerprintHash.update(createHash('sha256').update(diffText).digest('hex').slice(0, 12));

    if (usedChars + diffText.length > maxDiffChars) {
      truncatedDiff = true;
      if (files.length === 0) {
        const sliced = `${diffText.slice(0, maxDiffChars)}\n... [diff truncated]`;
        const reviewMd = findNearestReviewMd(worktreePath, file.path, dirCache);
        if (reviewMd) reviewDocs.set(reviewMd.path, reviewMd.content);
        files.push({
          path: file.path,
          status: file.status,
          unifiedDiff: sliced,
          reviewMdPath: reviewMd?.path ?? null,
        });
        usedChars += sliced.length;
      } else {
        skippedFiles.push(file.path);
      }
      continue;
    }

    const reviewMd = findNearestReviewMd(worktreePath, file.path, dirCache);
    if (reviewMd) reviewDocs.set(reviewMd.path, reviewMd.content);
    files.push({
      path: file.path,
      status: file.status,
      unifiedDiff: diffText,
      reviewMdPath: reviewMd?.path ?? null,
    });
    usedChars += diffText.length;
  }

  return {
    files,
    reviewDocs,
    skippedFiles,
    truncatedDiff,
    diffFingerprint: fingerprintHash.digest('hex').slice(0, 16),
  };
}

export function buildReviewPrompt(payload: CollectedReviewPayload): string {
  const sections: string[] = [
    'Ты — ревьюер кода в PartyVibeIDE. Работай СТРОГО В РЕЖИМЕ ЧТЕНИЯ:',
    '- НЕ изменяй файлы и НЕ запускай команды, изменяющие репозиторий.',
    '- НЕ вызывай `pv helper report` и НЕ запускай других напарников.',
    '- Верни ТОЛЬКО валидный JSON-объект указанного ниже формата (можно в блоке ```json ... ```).',
    '',
    '## Формат ответа (JSON)',
    '```json',
    '{',
    '  "summary": "Краткий итог ревью",',
    '  "findings": [',
    '    {',
    '      "file": "path/to/file.ts",',
    '      "line": 42,',
    '      "severity": "error",',
    '      "message": "Описание проблемы",',
    '      "suggestion": "Предложение по исправлению (необязательно)"',
    '    }',
    '  ]',
    '}',
    '```',
    'Правила для полей:',
    '- `severity`: одно из `"error"`, `"warning"`, `"info"`.',
    '- `line`: номер строки в НОВОЙ версии файла (для удалённых файлов `D` — в старой версии). Если замечание относится ко всему файлу, опусти `line`.',
    '- `file`: относительный путь файла точно как в diff ниже.',
    '- Если замечаний нет, верни `"findings": []` и краткий положительный `summary`.',
  ];

  if (payload.reviewDocs.size > 0) {
    sections.push('', '## Правила REVIEW.md (для каждого файла применяется один ближайший файл)');
    for (const [reviewPath, content] of payload.reviewDocs.entries()) {
      const governedFiles = payload.files
        .filter((f) => f.reviewMdPath === reviewPath)
        .map((f) => f.path);
      sections.push(
        '',
        `### ${reviewPath}`,
        `Применяется к файлам: ${governedFiles.join(', ')}`,
        content,
      );
    }
    const filesWithoutRules = payload.files.filter((f) => !f.reviewMdPath).map((f) => f.path);
    if (filesWithoutRules.length > 0) {
      sections.push(
        '',
        `### Общие правила`,
        `Для файлов без REVIEW.md (${filesWithoutRules.join(', ')}): проверяй ошибки, безопасность, обработку ошибок, утечки данных и очевидные баги.`,
      );
    }
  } else {
    sections.push(
      '',
      '## Правила ревью',
      'Файл REVIEW.md в worktree не найден. Проверь изменения по общим инженерным правилам: баги, безопасность, обработка ошибок, гонки, утечки секретов и очевидные проблемы.',
    );
  }

  if (payload.skippedFiles.length > 0) {
    sections.push(
      '',
      `Примечание: следующие файлы не включены в diff из-за ограничения размера или бинарного формата: ${payload.skippedFiles.join(', ')}.`,
    );
  }

  sections.push('', '## Изменения (Diff)');
  for (const f of payload.files) {
    sections.push(
      '',
      `### [${f.status}] ${f.path}${f.reviewMdPath ? ` (правила: ${f.reviewMdPath})` : ''}`,
      '```diff',
      f.unifiedDiff,
      '```',
    );
  }

  return sections.join('\n');
}

export interface ReviewSyncPayload {
  localWorktreeId: string;
  reviewId: string;
  stale: boolean;
  comments: Array<{
    id: string;
    anchorId: string;
    text: string;
    reviewMeta: ReviewCommentMeta;
  }>;
}

export interface ReviewServiceDeps {
  sessionStore: UnifiedSessionStore;
  helperBridge: HelperBridge;
  resolveWorktreePath: (worktreeId: string) => Promise<string | null>;
  getWorktreeVisibility: (worktreePath: string) => WorktreeVisibility;
  emitReviewState: (state: WorktreeReviewState) => void;
  emitEventToSession: (worktreeId: string, sessionId: string, agentType: AgentType, event: AgentEvent) => void;
  syncReviewToParty: (payload: ReviewSyncPayload) => void;
}

export function buildPartyReviewComments(
  result: ReviewResult,
  stale: boolean,
): ReviewSyncPayload['comments'] {
  if (result.privateOnly) return [];
  const comments: ReviewSyncPayload['comments'] = [];
  for (const f of result.findings) {
    if (isSecretFile(f.file)) continue;
    const text = sanitizeReviewText(f.message, redactSecrets).slice(0, 1000);
    if (!text.trim()) continue;
    const suggestion = f.suggestion
      ? sanitizeReviewText(f.suggestion, redactSecrets).slice(0, 1000)
      : undefined;
    comments.push({
      id: f.id,
      anchorId: buildDiffLineAnchorId(f.file, f.line),
      text,
      reviewMeta: {
        reviewId: result.reviewId,
        file: f.file,
        ...(f.line !== undefined ? { line: f.line } : {}),
        severity: f.severity,
        ...(suggestion ? { suggestion } : {}),
        stale,
        ...(f.resolved ? { resolved: true } : {}),
        agentType: result.agentType,
        ...(result.model ? { model: result.model } : {}),
      },
    });
  }
  return comments;
}

export class ReviewService {
  private readonly states = new Map<string, WorktreeReviewState>();
  private readonly cancelledRuns = new Set<string>();

  constructor(private readonly deps: ReviewServiceDeps) {}

  getState(worktreeId: string): WorktreeReviewState {
    return (
      this.states.get(worktreeId) ?? {
        worktreeId,
        status: 'idle',
        activeRunId: null,
        helperSessionId: null,
        result: null,
        error: null,
        stale: false,
      }
    );
  }

  private setState(worktreeId: string, next: WorktreeReviewState): WorktreeReviewState {
    this.states.set(worktreeId, next);
    this.deps.emitReviewState(next);
    return next;
  }

  async startReview(opts: {
    worktreeId: string;
    parentSessionId: string;
    agentType?: AgentType;
    model?: string;
    effort?: string;
  }): Promise<WorktreeReviewState> {
    const worktreePath = await this.deps.resolveWorktreePath(opts.worktreeId);
    if (!worktreePath) {
      throw new Error('Worktree не найден.');
    }

    const parent = this.deps.sessionStore.getSession(opts.parentSessionId);
    if (!parent) {
      throw new Error('Активная сессия не найдена.');
    }
    if (parent.sessionKind === 'helper') {
      throw new Error('Запустите ревью из основной сессии worktree.');
    }

    const prev = this.getState(opts.worktreeId);
    if (prev.status === 'running' && prev.helperSessionId) {
      throw new Error('Ревью для этого worktree уже выполняется.');
    }

    const payload = await collectReviewPayload(worktreePath);
    if (payload.files.length === 0) {
      throw new Error('Нет доступных текстовых изменений для ревью.');
    }

    const visibility = this.deps.getWorktreeVisibility(worktreePath);
    const privateOnly = Boolean(parent.privateChat) || visibility === 'private';

    const resolvedAgent: AgentType =
      opts.agentType && opts.agentType !== 'pty'
        ? opts.agentType
        : parent.agentType === 'pty'
          ? 'agy'
          : parent.agentType;
    const resolvedModel =
      opts.model !== undefined
        ? opts.model
        : resolvedAgent === parent.agentType
          ? parent.model
          : undefined;
    const resolvedEffort =
      opts.effort !== undefined
        ? opts.effort
        : resolvedAgent === parent.agentType
          ? parent.effort
          : undefined;

    const runId = `rev_${randomUUID().slice(0, 12)}`;
    const prompt = buildReviewPrompt(payload);

    const helperInfo = await this.deps.helperBridge.spawnHelper({
      parentSessionId: parent.id,
      title: 'Ревью Diff',
      prompt,
      agentType: resolvedAgent,
      ...(resolvedModel ? { model: resolvedModel } : {}),
      ...(resolvedEffort ? { effort: resolvedEffort } : {}),
      privateChat: privateOnly,
      wakeParent: false,
      rawPrompt: true,
      onTurnFinished: async (finalState, fullAssistantText) => {
        await this.handleHelperFinished({
          runId,
          worktreeId: opts.worktreeId,
          worktreePath,
          parentSession: parent,
          helperSessionId: helperInfo.id,
          agentType: resolvedAgent,
          model: resolvedModel,
          effort: resolvedEffort,
          payload,
          privateOnly,
          finalState,
          fullAssistantText,
        });
      },
    });

    return this.setState(opts.worktreeId, {
      worktreeId: opts.worktreeId,
      status: 'running',
      activeRunId: runId,
      helperSessionId: helperInfo.id,
      result: prev.result,
      error: null,
      stale: prev.stale,
    });
  }

  async cancelReview(worktreeId: string): Promise<WorktreeReviewState> {
    const cur = this.getState(worktreeId);
    if (cur.status !== 'running' || !cur.helperSessionId) {
      return cur;
    }
    if (cur.activeRunId) {
      this.cancelledRuns.add(cur.activeRunId);
    }
    await this.deps.helperBridge.stopHelper(
      cur.helperSessionId,
      'closed',
      'Ревью отменено пользователем.',
    );
    return this.setState(worktreeId, {
      ...cur,
      status: 'cancelled',
      activeRunId: null,
      error: null,
    });
  }

  toggleFindingResolved(worktreeId: string, findingId: string): WorktreeReviewState {
    const cur = this.getState(worktreeId);
    if (!cur.result) return cur;
    const nextFindings = cur.result.findings.map((f) =>
      f.id === findingId ? { ...f, resolved: !f.resolved } : f,
    );
    const nextResult: ReviewResult = { ...cur.result, findings: nextFindings };
    const next = this.setState(worktreeId, {
      ...cur,
      result: nextResult,
    });
    if (!nextResult.privateOnly) {
      this.deps.syncReviewToParty({
        localWorktreeId: worktreeId,
        reviewId: nextResult.reviewId,
        stale: next.stale,
        comments: buildPartyReviewComments(nextResult, next.stale),
      });
    }
    return next;
  }

  async markStaleIfDiffChanged(worktreeId: string, worktreePath: string): Promise<void> {
    const cur = this.states.get(worktreeId);
    if (!cur?.result || cur.stale) return;
    try {
      const payload = await collectReviewPayload(worktreePath);
      if (payload.diffFingerprint !== cur.result.diffFingerprint) {
        const next = this.setState(worktreeId, { ...cur, stale: true });
        if (!cur.result.privateOnly) {
          this.deps.syncReviewToParty({
            localWorktreeId: worktreeId,
            reviewId: cur.result.reviewId,
            stale: true,
            comments: buildPartyReviewComments(cur.result, true),
          });
        }
        void next;
      }
    } catch {
      // ignore transient git errors
    }
  }

  private async handleHelperFinished(opts: {
    runId: string;
    worktreeId: string;
    worktreePath: string;
    parentSession: UnifiedSessionRecord;
    helperSessionId: string;
    agentType: AgentType;
    model?: string;
    effort?: string;
    payload: CollectedReviewPayload;
    privateOnly: boolean;
    finalState: 'idle' | 'error';
    fullAssistantText: string;
  }): Promise<void> {
    if (this.cancelledRuns.has(opts.runId)) {
      this.cancelledRuns.delete(opts.runId);
      return;
    }

    const cur = this.getState(opts.worktreeId);
    if (cur.activeRunId && cur.activeRunId !== opts.runId) {
      return;
    }

    if (opts.finalState === 'error') {
      const errMsg = 'Агент ревью завершился с ошибкой. Сырой вывод сохранён в подтреде.';
      this.deps.sessionStore.updateSession(opts.helperSessionId, {
        helperStatus: 'failed',
        helperSummary: errMsg,
        updatedAt: Date.now(),
      });
      this.setState(opts.worktreeId, {
        worktreeId: opts.worktreeId,
        status: 'error',
        activeRunId: null,
        helperSessionId: opts.helperSessionId,
        result: cur.result, // preserve previous review!
        error: errMsg,
        stale: cur.stale,
      });
      return;
    }

    const parsed = parseReviewResponse(opts.fullAssistantText);
    if (!parsed.ok) {
      const errMsg = `${parsed.error} Сырой ответ сохранён в подтреде.`;
      this.deps.sessionStore.updateSession(opts.helperSessionId, {
        helperStatus: 'failed',
        helperSummary: errMsg,
        updatedAt: Date.now(),
      });
      this.setState(opts.worktreeId, {
        worktreeId: opts.worktreeId,
        status: 'error',
        activeRunId: null,
        helperSessionId: opts.helperSessionId,
        result: cur.result, // preserve previous review!
        error: errMsg,
        stale: cur.stale,
      });
      return;
    }

    const findings: ReviewFinding[] = parsed.data.findings
      .filter((f) => !isSecretFile(f.file))
      .map((f, idx) => ({
        id: `revf_${opts.runId}_${idx}`,
        ...f,
      }));

    // Re-check privacy at completion time in case visibility or privateChat changed mid-run
    const currentParent = this.deps.sessionStore.getSession(opts.parentSession.id);
    const currentVisibility = this.deps.getWorktreeVisibility(opts.worktreePath);
    const effectivePrivateOnly =
      opts.privateOnly ||
      Boolean(currentParent?.privateChat) ||
      currentVisibility === 'private';

    const result: ReviewResult = {
      reviewId: opts.runId,
      worktreeId: opts.worktreeId,
      parentSessionId: opts.parentSession.id,
      helperSessionId: opts.helperSessionId,
      agentType: opts.agentType,
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.effort ? { effort: opts.effort } : {}),
      summary: parsed.data.summary,
      findings,
      skippedFiles: opts.payload.skippedFiles,
      truncatedDiff: opts.payload.truncatedDiff,
      diffFingerprint: opts.payload.diffFingerprint,
      createdAt: Date.now(),
      privateOnly: effectivePrivateOnly,
    };

    const helperSummary = formatReviewSummaryForHelper(result);
    this.deps.sessionStore.updateSession(opts.helperSessionId, {
      helperStatus: 'completed',
      helperSummary,
      updatedAt: Date.now(),
    });
    this.deps.emitEventToSession(opts.worktreeId, opts.helperSessionId, opts.agentType, {
      id: `revsum-${randomUUID().slice(0, 10)}`,
      ts: Date.now(),
      type: 'assistant_text',
      messageId: `revsum-${opts.runId}`,
      delta: `\n\n---\n${helperSummary}`,
      done: true,
    });

    this.setState(opts.worktreeId, {
      worktreeId: opts.worktreeId,
      status: 'completed',
      activeRunId: null,
      helperSessionId: opts.helperSessionId,
      result,
      error: null,
      stale: false,
    });

    if (!effectivePrivateOnly) {
      this.deps.syncReviewToParty({
        localWorktreeId: opts.worktreeId,
        reviewId: result.reviewId,
        stale: false,
        comments: buildPartyReviewComments(result, false),
      });
    }
  }
}
