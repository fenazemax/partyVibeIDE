import {
  formatUserError,
  serializeErrorForLog,
  type FormatUserErrorOptions,
} from '@partyvibe/shared';

const REPORT_WINDOW_MS = 5_000;
const MAX_RECENT_REPORTS = 50;
const recentReports = new Map<string, number>();

function reportLocalError(error: unknown, context?: string): void {
  if (typeof window === 'undefined') return;
  const reporter = window.partyvibe?.reportRendererError;
  if (typeof reporter !== 'function') return;

  const rawText = error instanceof Error ? `${error.name}:${error.message}` : String(error);
  // Errors rejected by an IPC handler are already logged with technical details in main.
  if (/Error invoking remote method|Error occurred in handler/i.test(rawText)) return;

  const serialized = serializeErrorForLog(error);
  const key = `${context ?? ''}|${serialized.name ?? ''}|${serialized.message}|${serialized.stack ?? ''}`
    .slice(0, 600);
  const now = Date.now();
  for (const [entry, ts] of recentReports) {
    if (now - ts > REPORT_WINDOW_MS) recentReports.delete(entry);
  }
  if (recentReports.has(key) || recentReports.size >= MAX_RECENT_REPORTS) return;
  recentReports.set(key, now);
  try {
    reporter({ ...(context ? { context } : {}), error: serialized });
  } catch {
    // Diagnostics must never break the UI.
  }
}

/** Formats any thrown value for display and logs local (non-IPC) errors in main. */
export function formatUiError(error: unknown, options: FormatUserErrorOptions = {}): string {
  reportLocalError(error, options.context ?? options.action);
  return formatUserError(error, options);
}

/** Sanitizes an already stored error/message string before rendering it in the UI. */
export function sanitizeUiErrorText(
  value: string | null | undefined,
  options: FormatUserErrorOptions = {},
): string {
  if (!value) return options.fallback ?? '';
  return formatUserError(value, options);
}
