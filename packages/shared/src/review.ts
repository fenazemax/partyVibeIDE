import { z } from 'zod';
import { redactAssignments } from './stream-redaction.js';

export const ReviewFindingSeveritySchema = z.enum(['error', 'warning', 'info']);
export type ReviewFindingSeverity = z.infer<typeof ReviewFindingSeveritySchema>;

export const ReviewRunStatusSchema = z.enum([
  'idle',
  'running',
  'completed',
  'error',
  'cancelled',
]);
export type ReviewRunStatus = z.infer<typeof ReviewRunStatusSchema>;

export interface ReviewFinding {
  id: string;
  file: string;
  line?: number;
  severity: ReviewFindingSeverity;
  message: string;
  suggestion?: string;
  resolved?: boolean;
}

export interface ReviewCommentMeta {
  reviewId: string;
  file: string;
  line?: number;
  severity: ReviewFindingSeverity;
  suggestion?: string;
  stale?: boolean;
  resolved?: boolean;
  agentType?: string;
  model?: string;
}

export const ReviewCommentMetaSchema: z.ZodType<ReviewCommentMeta> = z.object({
  reviewId: z.string().min(1).max(128),
  file: z.string().min(1).max(8192),
  line: z.number().int().positive().max(1_000_000).optional(),
  severity: ReviewFindingSeveritySchema,
  suggestion: z.string().max(1000).optional(),
  stale: z.boolean().optional(),
  resolved: z.boolean().optional(),
  agentType: z.string().max(64).optional(),
  model: z.string().max(256).optional(),
});

export interface ReviewResult {
  reviewId: string;
  worktreeId: string;
  parentSessionId: string;
  helperSessionId: string;
  agentType: string;
  model?: string;
  effort?: string;
  summary: string;
  findings: ReviewFinding[];
  skippedFiles: string[];
  truncatedDiff: boolean;
  diffFingerprint: string;
  createdAt: number;
  privateOnly: boolean;
}

export interface WorktreeReviewState {
  worktreeId: string;
  status: ReviewRunStatus;
  activeRunId?: string | null;
  helperSessionId?: string | null;
  result: ReviewResult | null;
  error?: string | null;
  stale: boolean;
}

export function normalizeReviewFilePath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
}

export function buildDiffLineAnchorId(file: string, line?: number): string {
  const norm = normalizeReviewFilePath(file);
  return line !== undefined && Number.isInteger(line) && line > 0
    ? `${norm}:${line}`
    : `${norm}:file`;
}

const RawFindingSchema = z.object({
  file: z.string().min(1).max(8192),
  line: z
    .union([z.number().int().positive().max(1_000_000), z.null(), z.undefined()])
    .optional(),
  severity: z.preprocess(
    (val) => (typeof val === 'string' ? val.trim().toLowerCase() : val),
    ReviewFindingSeveritySchema,
  ),
  message: z.string().min(1).max(2000),
  suggestion: z
    .union([z.string().max(2000), z.null(), z.undefined()])
    .optional(),
});

const RawReviewResponseSchema = z.object({
  summary: z.string().max(4000),
  findings: z.array(RawFindingSchema).max(200),
});

export interface ParsedReviewResponse {
  summary: string;
  findings: Omit<ReviewFinding, 'id'>[];
}

export type ParseReviewResult =
  | { ok: true; data: ParsedReviewResponse }
  | { ok: false; error: string };

function extractJsonCandidates(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const candidates: string[] = [];

  // 1. Direct JSON object
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    candidates.push(trimmed);
  }

  // 2. Markdown fenced code blocks (prefer ```json, then any fenced block)
  const fenceRe = /```(?:json)?\s*\r?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(trimmed)) !== null) {
    const body = match[1]?.trim();
    if (body) candidates.push(body);
  }

  // 3. Outermost balanced {...} slice as fallback when prose wraps JSON
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const sliced = trimmed.slice(firstBrace, lastBrace + 1).trim();
    if (!candidates.includes(sliced)) {
      candidates.push(sliced);
    }
  }

  return candidates;
}

export function parseReviewResponse(rawText: string): ParseReviewResult {
  const candidates = extractJsonCandidates(rawText);
  if (candidates.length === 0) {
    return {
      ok: false,
      error: 'Ответ агента не содержит JSON-объект ревью.',
    };
  }

  let lastValidationError = 'Не удалось разобрать JSON ответа ревью.';
  for (const candidate of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }

    const validated = RawReviewResponseSchema.safeParse(parsed);
    if (!validated.success) {
      const issue = validated.error.issues[0];
      const path = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
      lastValidationError = `Некорректная структура JSON ревью (${path}${issue?.message ?? 'invalid format'}).`;
      continue;
    }

    const findings: Omit<ReviewFinding, 'id'>[] = [];
    for (const item of validated.data.findings) {
      const file = normalizeReviewFilePath(item.file);
      const message = item.message.trim();
      if (!file || !message) continue;
      const suggestion =
        typeof item.suggestion === 'string' && item.suggestion.trim()
          ? item.suggestion.trim()
          : undefined;
      const line = typeof item.line === 'number' ? item.line : undefined;
      findings.push({
        file,
        ...(line !== undefined ? { line } : {}),
        severity: item.severity,
        message,
        ...(suggestion ? { suggestion } : {}),
      });
    }

    return {
      ok: true,
      data: {
        summary: validated.data.summary.trim(),
        findings,
      },
    };
  }

  return { ok: false, error: lastValidationError };
}

export function countReviewFindingsBySeverity(findings: readonly Pick<ReviewFinding, 'severity'>[]): {
  error: number;
  warning: number;
  info: number;
  total: number;
} {
  let error = 0;
  let warning = 0;
  let info = 0;
  for (const f of findings) {
    if (f.severity === 'error') error++;
    else if (f.severity === 'warning') warning++;
    else info++;
  }
  return { error, warning, info, total: findings.length };
}

export function formatReviewSummaryForHelper(result: Pick<ReviewResult, 'summary' | 'findings' | 'skippedFiles'>): string {
  const counts = countReviewFindingsBySeverity(result.findings);
  const lines: string[] = [
    `Итог ревью: ошибок — ${counts.error}, предупреждений — ${counts.warning}, инфо — ${counts.info}.`,
  ];
  if (result.summary) {
    lines.push('', result.summary);
  }
  if (result.skippedFiles.length > 0) {
    const preview = result.skippedFiles.slice(0, 10).join(', ');
    const more = result.skippedFiles.length > 10 ? ` и ещё ${result.skippedFiles.length - 10}` : '';
    lines.push('', `Не проверены (ограничение размера/бинарные): ${preview}${more}.`);
  }
  return lines.join('\n');
}

export function buildFixPromptForFinding(finding: Pick<ReviewFinding, 'file' | 'line' | 'severity' | 'message' | 'suggestion'>): string {
  const location = finding.line !== undefined ? `${finding.file}:${finding.line}` : finding.file;
  const parts = [
    `Исправь замечание из ревью (${finding.severity}) в \`${location}\`:`,
    finding.message,
  ];
  if (finding.suggestion) {
    parts.push(`Предложение: ${finding.suggestion}`);
  }
  return parts.join('\n\n');
}

export function sanitizeReviewText(input: string, redactFn: (text: string) => string): string {
  return redactAssignments(redactFn(input));
}
