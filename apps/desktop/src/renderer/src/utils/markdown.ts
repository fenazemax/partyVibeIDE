import { inferAgentMediaFromPath, type AgentMediaKind } from '@partyvibe/shared';

export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'code'; code: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'del'; children: InlineNode[] }
  | { type: 'link'; href: string; children: InlineNode[] }
  | { type: 'image'; src: string; alt: string };

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: 'code'; language: string | null; code: string }
  | { type: 'hr' }
  | { type: 'blockquote'; blocks: MarkdownBlock[] }
  | { type: 'list'; ordered: boolean; start: number; items: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'paragraph'; text: string };

const SAFE_LINK_PROTOCOL_RE = /^(https?:|mailto:|file:)/i;

export interface MarkdownTocItem {
  id: string;
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
}

export interface ParsedFrontmatter {
  frontmatter: Array<{ key: string; value: string }>;
  body: string;
}

export function slugifyHeading(text: string): string {
  const cleaned = text
    .toLowerCase()
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
  return cleaned || 'section';
}

export function extractMarkdownToc(blocks: MarkdownBlock[]): MarkdownTocItem[] {
  const counts = new Map<string, number>();
  const toc: MarkdownTocItem[] = [];
  for (const block of blocks) {
    if (block.type !== 'heading') continue;
    const base = slugifyHeading(block.text);
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    const id = seen === 0 ? base : `${base}-${seen + 1}`;
    toc.push({ id, level: block.level, text: block.text });
  }
  return toc;
}

export function extractYamlFrontmatter(raw: string): ParsedFrontmatter {
  const normalized = raw.replace(/\r\n?/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { frontmatter: [], body: raw };
  }
  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx === -1) {
    return { frontmatter: [], body: raw };
  }
  const afterClose = normalized.slice(endIdx + 4);
  if (afterClose.length > 0 && afterClose[0] !== '\n') {
    return { frontmatter: [], body: raw };
  }
  const yamlBlock = normalized.slice(4, endIdx);
  const frontmatter: Array<{ key: string; value: string }> = [];
  for (const line of yamlBlock.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const value = trimmed.slice(colonIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (key) {
      frontmatter.push({ key, value });
    }
  }
  const body = afterClose.startsWith('\n') ? afterClose.slice(1) : afterClose;
  return { frontmatter, body };
}

export function parseTaskListItem(item: string): { checked: boolean; text: string } | null {
  const match = item.match(/^\[([ xX])\]\s+([\s\S]*)$/);
  if (!match) return null;
  return {
    checked: match[1]!.toLowerCase() === 'x',
    text: match[2]!,
  };
}

export function isAnchorHref(href: string): boolean {
  return /^#[a-zA-Z0-9\p{L}\p{N}_-]+$/u.test(href.trim());
}

export function isMarkdownFileName(nameOrPath: string): boolean {
  return /\.(?:md|markdown|mdx)$/i.test(nameOrPath.trim());
}

export function isSafeMarkdownHref(href: string): boolean {
  return SAFE_LINK_PROTOCOL_RE.test(href.trim());
}

/**
 * Parses a `file://` URI into a local file path and optional line number.
 * Handles both POSIX (`file:///home/...`) and Windows (`file:///D:/...`) URIs.
 */
export function parseFileUri(href: string): { filePath: string; line?: number } | null {
  const trimmed = href.trim();
  if (!/^file:/i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    let pathname = decodeURIComponent(parsed.pathname);
    if (/^\/[a-zA-Z]:[\\/]/.test(pathname)) {
      pathname = pathname.slice(1);
    }
    const lineMatch = parsed.hash.match(/^#L(\d+)/i);
    const line = lineMatch ? Number.parseInt(lineMatch[1]!, 10) : undefined;
    return { filePath: pathname, ...(Number.isFinite(line) ? { line } : {}) };
  } catch {
    return null;
  }
}

/**
 * Computes a relative path inside `worktreeRoot` if `filePath` is located within it.
 */
export function toWorktreeRelativePath(filePath: string, worktreeRoot: string): string | null {
  const normFile = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const normRoot = worktreeRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  const fileLower = normFile.toLowerCase();
  const rootLower = normRoot.toLowerCase();
  if (!fileLower.startsWith(`${rootLower}/`)) return null;
  const rel = normFile.slice(normRoot.length + 1);
  if (!rel || rel.startsWith('..') || rel.includes('/../')) return null;
  return rel;
}

/**
 * Resolves a Markdown image source (`![alt](src)`) to a safe worktree-relative media path.
 * External URLs (`http(s)://`, `data:`, etc.) and paths escaping the worktree return `null`.
 */
export function resolveMarkdownMediaTarget(
  rawSrc: string,
  worktreeRoot?: string,
): { kind: AgentMediaKind; relPath: string } | null {
  const trimmed = rawSrc.trim().replace(/^<|>$/g, '').trim();
  if (!trimmed) return null;
  if (/^(https?:|mailto:|data:|blob:|javascript:)/i.test(trimmed)) return null;

  let relPath: string | null = null;
  if (/^file:/i.test(trimmed)) {
    const parsed = parseFileUri(trimmed);
    if (!parsed || !worktreeRoot) return null;
    relPath = toWorktreeRelativePath(parsed.filePath, worktreeRoot);
  } else {
    const normalized = trimmed.replace(/\\/g, '/');
    if (normalized.startsWith('/') || /^[a-zA-Z]:\//.test(normalized)) {
      if (!worktreeRoot) return null;
      relPath = toWorktreeRelativePath(normalized, worktreeRoot);
    } else {
      const stripped = normalized.replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
      const parts = stripped.split('/');
      if (
        !stripped ||
        parts.some((seg) => !seg || seg === '.' || seg === '..' || seg.includes('\0') || seg.toLowerCase() === '.git')
      ) {
        return null;
      }
      relPath = stripped;
    }
  }

  if (!relPath) return null;
  const media = inferAgentMediaFromPath(relPath);
  if (!media) return null;
  return { kind: media.kind, relPath };
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function isBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx] ?? '';
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^```/.test(trimmed)) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (/^\s*[-*+]\s+/.test(line)) return true;
  if (/^\s*\d+\.\s+/.test(line)) return true;
  if (line.includes('|') && idx + 1 < lines.length && isTableSeparator(lines[idx + 1]!)) {
    return true;
  }
  return false;
}

export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_+-]*)\s*$/);
    if (fenceMatch) {
      const language = fenceMatch[1]?.trim() || null;
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++; // consume closing ```
      blocks.push({ type: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    // ATX Heading (# .. ######)
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      const level = headingMatch[1]!.length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: 'heading', level, text: headingMatch[2]!.trim() });
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^\s*>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'blockquote', blocks: parseMarkdownBlocks(quoteLines.join('\n')) });
      continue;
    }

    // GFM Table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes('|')) {
        rows.push(splitTableRow(lines[i]!));
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const cur = lines[i]!;
        const m = cur.match(/^\s*[-*+]\s+(.*)$/);
        if (m) {
          items.push(m[1]!);
          i++;
        } else if (/^\s{2,}\S/.test(cur) && items.length > 0) {
          items[items.length - 1] += `\n${cur.trim()}`;
          i++;
        } else {
          break;
        }
      }
      blocks.push({ type: 'list', ordered: false, start: 1, items });
      continue;
    }

    // Ordered list
    const orderedFirst = line.match(/^\s*(\d+)\.\s+(.*)$/);
    if (orderedFirst) {
      const start = Number.parseInt(orderedFirst[1]!, 10) || 1;
      const items: string[] = [orderedFirst[2]!];
      i++;
      while (i < lines.length) {
        const cur = lines[i]!;
        const m = cur.match(/^\s*\d+\.\s+(.*)$/);
        if (m) {
          items.push(m[1]!);
          i++;
        } else if (/^\s{2,}\S/.test(cur) && items.length > 0) {
          items[items.length - 1] += `\n${cur.trim()}`;
          i++;
        } else {
          break;
        }
      }
      blocks.push({ type: 'list', ordered: true, start, items });
      continue;
    }

    // Paragraph (coalesce consecutive non-block lines)
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i]!);
      i++;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

function findMatchingBracket(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findMatchingParen(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const BARE_URL_RE = /\bhttps?:\/\/[^\s<>()]+/g;

function pushTextWithBareUrls(nodes: InlineNode[], chunk: string): void {
  if (!chunk) return;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  BARE_URL_RE.lastIndex = 0;
  while ((match = BARE_URL_RE.exec(chunk)) !== null) {
    if (match.index > lastIdx) {
      nodes.push({ type: 'text', text: chunk.slice(lastIdx, match.index) });
    }
    let url = match[0]!;
    let trailing = '';
    while (/[.,;:!?]$/.test(url)) {
      trailing = url.slice(-1) + trailing;
      url = url.slice(0, -1);
    }
    if (url) {
      nodes.push({ type: 'link', href: url, children: [{ type: 'text', text: url }] });
    }
    if (trailing) {
      nodes.push({ type: 'text', text: trailing });
    }
    lastIdx = match.index + match[0]!.length;
  }
  if (lastIdx < chunk.length) {
    nodes.push({ type: 'text', text: chunk.slice(lastIdx) });
  }
}

export function parseInlineMarkdown(text: string, depth = 0): InlineNode[] {
  if (!text) return [];
  if (depth > 8) return [{ type: 'text', text }];

  const nodes: InlineNode[] = [];
  let plainBuf = '';
  let i = 0;

  const flushPlain = () => {
    if (plainBuf) {
      pushTextWithBareUrls(nodes, plainBuf);
      plainBuf = '';
    }
  };

  while (i < text.length) {
    // Escaped punctuation
    if (text[i] === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!~|]/.test(text[i + 1]!)) {
      plainBuf += text[i + 1]!;
      i += 2;
      continue;
    }

    // Inline code (`...`)
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        flushPlain();
        nodes.push({ type: 'code', code: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Image ![alt](src)
    if (text[i] === '!' && text[i + 1] === '[') {
      const closeBracket = findMatchingBracket(text, i + 1);
      if (closeBracket > i + 1 && text[closeBracket + 1] === '(') {
        const closeParen = findMatchingParen(text, closeBracket + 1);
        if (closeParen > closeBracket + 2) {
          const alt = text.slice(i + 2, closeBracket).trim();
          const rawTarget = text.slice(closeBracket + 2, closeParen).trim();
          let src = rawTarget;
          if (rawTarget.startsWith('<')) {
            const endAngle = rawTarget.indexOf('>');
            if (endAngle > 1) src = rawTarget.slice(1, endAngle).trim();
          } else {
            // Strip optional markdown title: path.png "Title"
            const titleMatch = rawTarget.match(/^(\S+)\s+(?:"[^"]*"|'[^']*')$/);
            if (titleMatch) src = titleMatch[1]!;
          }
          if (src) {
            flushPlain();
            nodes.push({ type: 'image', src, alt });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // Link [label](href)
    if (text[i] === '[') {
      const closeBracket = findMatchingBracket(text, i);
      if (closeBracket > i + 1 && text[closeBracket + 1] === '(') {
        const closeParen = findMatchingParen(text, closeBracket + 1);
        if (closeParen > closeBracket + 2) {
          const label = text.slice(i + 1, closeBracket);
          const href = text.slice(closeBracket + 2, closeParen).trim();
          if (href && isSafeMarkdownHref(href)) {
            flushPlain();
            nodes.push({
              type: 'link',
              href,
              children: parseInlineMarkdown(label, depth + 1),
            });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // Strong (**...** or __...__)
    if (
      (text[i] === '*' && text[i + 1] === '*') ||
      (text[i] === '_' && text[i + 1] === '_')
    ) {
      const delim = text.slice(i, i + 2);
      const end = text.indexOf(delim, i + 2);
      if (end > i + 2) {
        flushPlain();
        nodes.push({
          type: 'strong',
          children: parseInlineMarkdown(text.slice(i + 2, end), depth + 1),
        });
        i = end + 2;
        continue;
      }
    }

    // Strikethrough (~~...~~)
    if (text[i] === '~' && text[i + 1] === '~') {
      const end = text.indexOf('~~', i + 2);
      if (end > i + 2) {
        flushPlain();
        nodes.push({
          type: 'del',
          children: parseInlineMarkdown(text.slice(i + 2, end), depth + 1),
        });
        i = end + 2;
        continue;
      }
    }

    // Emphasis (*...* or _..._)
    if (
      (text[i] === '*' && text[i + 1] !== '*' && text[i + 1] !== ' ') ||
      (text[i] === '_' &&
        text[i + 1] !== '_' &&
        text[i + 1] !== ' ' &&
        (i === 0 || /\s|[([{"']/.test(text[i - 1]!)))
    ) {
      const delim = text[i]!;
      const end = text.indexOf(delim, i + 1);
      if (end > i + 1 && text[end - 1] !== ' ') {
        flushPlain();
        nodes.push({
          type: 'em',
          children: parseInlineMarkdown(text.slice(i + 1, end), depth + 1),
        });
        i = end + 1;
        continue;
      }
    }

    plainBuf += text[i]!;
    i++;
  }

  flushPlain();
  return nodes;
}
