import { app } from 'electron';
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { serializeErrorForLog, type RendererErrorReport } from '@partyvibe/shared';

const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_CONTEXT_LENGTH = 200;

export interface ErrorLogEntry {
  source: 'main' | 'renderer';
  context?: string;
  action?: string;
  error: unknown;
}

function logFilePath(): string {
  return join(app.getPath('userData'), 'logs', 'errors.log');
}

function rotateIfNeeded(file: string): void {
  try {
    if (!existsSync(file) || statSync(file).size < MAX_LOG_BYTES) return;
    const backup = `${file}.1`;
    if (existsSync(backup)) rmSync(backup, { force: true });
    renameSync(file, backup);
  } catch {
    // Logging must never break the caller or the UI.
  }
}

function clipContext(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, MAX_CONTEXT_LENGTH);
}

export function logError(entry: ErrorLogEntry): void {
  const payload = {
    ts: new Date().toISOString(),
    source: entry.source,
    ...(clipContext(entry.context) ? { context: clipContext(entry.context) } : {}),
    ...(clipContext(entry.action) ? { action: clipContext(entry.action) } : {}),
    error: serializeErrorForLog(entry.error),
  };
  try {
    const file = logFilePath();
    mkdirSync(dirname(file), { recursive: true });
    rotateIfNeeded(file);
    appendFileSync(file, `${JSON.stringify(payload)}\n`, 'utf8');
  } catch {
    // Ignore I/O failures while writing diagnostics.
  }
  console.error(
    `[${entry.source}:error]${payload.context ? ` ${payload.context}` : ''}`,
    JSON.stringify(payload.error),
  );
}

export function logRendererErrorReport(report: unknown): void {
  if (!report || typeof report !== 'object') return;
  const candidate = report as Partial<RendererErrorReport>;
  if (!candidate.error || typeof candidate.error !== 'object') return;
  const serialized = candidate.error;
  if (typeof serialized.message !== 'string' || serialized.message.length > 12_000) return;
  if (serialized.stack !== undefined &&
      (typeof serialized.stack !== 'string' || serialized.stack.length > 12_000)) return;
  logError({
    source: 'renderer',
    context: clipContext(candidate.context),
    error: serialized,
  });
}
