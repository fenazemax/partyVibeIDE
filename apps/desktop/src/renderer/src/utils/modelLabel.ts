/**
 * Short display label for a model ID: strips the leading provider prefix
 * (`opencode-go/deepseek-v4.1-flash` -> `deepseek-v4.1-flash`).
 * Display-only — never use this for CLI arguments, settings or persisted IDs.
 */
export function shortModelLabel(id: string): string {
  if (!id) return '';
  const slashIdx = id.lastIndexOf('/');
  if (slashIdx < 0) return id;
  const short = id.slice(slashIdx + 1);
  return short.length > 0 ? short : id;
}
