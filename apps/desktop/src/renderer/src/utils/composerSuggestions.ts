import type { ComposerCommandOption, WorktreeMention } from '@partyvibe/shared';

export type ComposerTrigger = '/' | '@';

export interface ComposerToken {
  trigger: ComposerTrigger;
  /** Index of the trigger character in the draft. */
  start: number;
  /** Cursor position where the current token ends (exclusive). */
  end: number;
  /** Text between the trigger and the cursor. */
  query: string;
}

export interface ComposerSuggestionItem {
  key: string;
  name: string;
  description?: string;
  kind: 'command' | 'skill' | 'file' | 'dir';
  provider?: string;
}

const MAX_SUGGESTIONS = 50;

function isWhitespace(char: string | undefined): boolean {
  return char !== undefined && /\s/.test(char);
}

/**
 * Finds a slash-command or @-mention token at the cursor.
 * Triggers only at the start of the draft or after whitespace, never inside
 * words, URLs, emails or OpenCode's literal `//` escape.
 */
export function findComposerToken(text: string, cursor: number): ComposerToken | null {
  const pos = Math.max(0, Math.min(text.length, cursor));
  let start = pos;
  while (start > 0 && !isWhitespace(text[start - 1])) start -= 1;
  if (start >= pos) return null;
  const head = text[start];
  if (head !== '/' && head !== '@') return null;
  if (head === '/' && text[start + 1] === '/') return null;
  const query = text.slice(start + 1, pos);
  if (/[\r\n]/.test(query)) return null;
  return { trigger: head, start, end: pos, query };
}

function fuzzyScore(haystack: string, needle: string): number {
  if (!needle) return 0;
  if (haystack === needle) return 1000;
  if (haystack.startsWith(needle)) return 900 - Math.min(200, haystack.length - needle.length);
  const index = haystack.indexOf(needle);
  if (index >= 0) return 700 - Math.min(200, index * 2 + haystack.length - needle.length);
  let cursor = 0;
  let gaps = 0;
  for (const char of needle) {
    const next = haystack.indexOf(char, cursor);
    if (next < 0) return 0;
    gaps += next - cursor;
    cursor = next + 1;
  }
  return Math.max(1, 400 - gaps);
}

function commandScore(item: { name: string; description?: string }, query: string): number {
  const name = item.name.toLowerCase();
  const description = item.description?.toLowerCase() ?? '';
  let score = fuzzyScore(name, query);
  if (score === 0 && description && description.includes(query)) {
    score = 300 - Math.min(100, description.indexOf(query));
  } else if (score > 0 && description.includes(query)) {
    score += 20;
  }
  return score;
}

export function filterComposerCommands<T extends Pick<ComposerCommandOption, 'name' | 'description'>>(
  items: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [...items].sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_SUGGESTIONS);
  }
  return items
    .map((item) => ({ item, score: commandScore(item, needle) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
    .slice(0, MAX_SUGGESTIONS)
    .map((entry) => entry.item);
}

function mentionScore(entry: WorktreeMention, query: string): number {
  const path = entry.path.toLowerCase();
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (path === query) return 1000;
  if (path.startsWith(query)) {
    const extra = path.length - query.length;
    return 950 - Math.min(150, extra) + (entry.kind === 'dir' ? 10 : 0);
  }
  if (name.startsWith(query)) return 900 - Math.min(150, path.length - query.length);
  if (name.includes(query)) return 750 - Math.min(150, name.indexOf(query));
  if (path.includes(query)) return 650 - Math.min(200, path.indexOf(query));
  return fuzzyScore(path, query);
}

export function filterWorktreeMentions(
  entries: readonly WorktreeMention[],
  query: string,
  limit = MAX_SUGGESTIONS,
): WorktreeMention[] {
  const needle = query.trim().toLowerCase().replace(/\\/g, '/');
  if (!needle) {
    return [...entries]
      .sort((a, b) => {
        const depthDiff = a.path.split('/').length - b.path.split('/').length;
        if (depthDiff !== 0) return depthDiff;
        if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
        return a.path.localeCompare(b.path);
      })
      .slice(0, limit);
  }
  return entries
    .map((entry) => ({ entry, score: mentionScore(entry, needle) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.entry.path.localeCompare(b.entry.path))
    .slice(0, limit)
    .map(({ entry }) => entry);
}

export function formatMentionPath(path: string): string {
  return path.replace(/ /g, '\\ ');
}

export function applyComposerSuggestion(
  text: string,
  token: ComposerToken,
  item: Pick<ComposerSuggestionItem, 'kind' | 'name'>,
): { text: string; cursor: number } {
  const before = text.slice(0, token.start);
  const after = text.slice(token.end);
  let replacement: string;
  let trailingSpace = true;

  if (item.kind === 'command' || item.kind === 'skill') {
    replacement = `/${item.name.replace(/^\/+/, '')}`;
  } else {
    const path = formatMentionPath(item.name);
    if (item.kind === 'dir') {
      replacement = `@${path.endsWith('/') ? path : `${path}/`}`;
      trailingSpace = false;
    } else {
      replacement = `@${path}`;
    }
  }

  if (trailingSpace) replacement += ' ';
  const nextText = before + replacement + after;
  return { text: nextText, cursor: before.length + replacement.length };
}
