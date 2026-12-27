import type { FileDiffDetail } from '@partyvibe/shared';
import { detectLanguage, highlightLines, type HighlightToken } from './syntaxHighlight';

export interface ParsedDiffLine {
  type: 'context' | 'add' | 'del';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface ParsedHunk {
  header: string;
  contextLabel: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: ParsedDiffLine[];
}

export interface InlineDiffSpan {
  start: number;
  end: number;
}

export interface RenderedToken {
  text: string;
  className?: string;
  emphasized: boolean;
}

export interface DiffRowUnified {
  id: string;
  type: 'context' | 'add' | 'del';
  oldLine: number | null;
  newLine: number | null;
  tokens: RenderedToken[];
  changeIndex: number | null;
  isChangeStart: boolean;
}

export interface DiffCellSide {
  type: 'context' | 'add' | 'del' | 'spacer';
  lineNumber: number | null;
  tokens: RenderedToken[];
}

export interface DiffRowSplit {
  id: string;
  left: DiffCellSide;
  right: DiffCellSide;
  changeIndex: number | null;
  isChangeStart: boolean;
}

export interface HiddenGapSection {
  kind: 'gap';
  id: string;
  oldStart: number;
  newStart: number;
  count: number;
  position: 'top' | 'middle' | 'bottom';
  hunkHeader?: string;
  contextLabel?: string;
}

export interface HunkSection {
  kind: 'hunk';
  id: string;
  header: string;
  contextLabel: string;
  unifiedRows: DiffRowUnified[];
  splitRows: DiffRowSplit[];
}

export type DiffSection = HiddenGapSection | HunkSection;

export interface DiffDocument {
  path: string;
  language: string | null;
  canExpandContext: boolean;
  oldLines: string[];
  newLines: string[];
  oldTokensByLine: HighlightToken[][];
  newTokensByLine: HighlightToken[][];
  sections: DiffSection[];
  changeCount: number;
  additions: number;
  deletions: number;
}

export interface GapExpansion {
  top: number;
  bottom: number;
  all: boolean;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

export function splitFileLines(content: string): string[] {
  if (!content) return [];
  const raw = content.split(/\r?\n/);
  if (raw.length > 1 && raw[raw.length - 1] === '') {
    raw.pop();
  }
  return raw;
}

export function parseUnifiedDiff(unifiedDiff: string): ParsedHunk[] {
  if (!unifiedDiff || !unifiedDiff.trim()) return [];
  const rawLines = unifiedDiff.split(/\r?\n/);
  const hunks: ParsedHunk[] = [];
  let current: ParsedHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!;
    const headerMatch = HUNK_HEADER_RE.exec(line);
    if (headerMatch) {
      const oldStart = Number.parseInt(headerMatch[1]!, 10);
      const oldCount = headerMatch[2] !== undefined ? Number.parseInt(headerMatch[2], 10) : 1;
      const newStart = Number.parseInt(headerMatch[3]!, 10);
      const newCount = headerMatch[4] !== undefined ? Number.parseInt(headerMatch[4], 10) : 1;
      const contextLabel = (headerMatch[5] ?? '').trim();
      current = {
        header: line,
        contextLabel,
        oldStart,
        oldCount,
        newStart,
        newCount,
        lines: [],
      };
      hunks.push(current);
      oldLine = oldStart;
      newLine = newStart;
      continue;
    }

    if (!current) continue;

    if (line.startsWith('\\')) {
      // "\ No newline at end of file"
      continue;
    }

    // Ignore trailing empty string after the final newline of the diff output
    if (line === '' && i === rawLines.length - 1) {
      continue;
    }

    const prefix = line[0];
    if (prefix === '+') {
      current.lines.push({
        type: 'add',
        oldLine: null,
        newLine,
        text: line.slice(1),
      });
      newLine++;
    } else if (prefix === '-') {
      current.lines.push({
        type: 'del',
        oldLine,
        newLine: null,
        text: line.slice(1),
      });
      oldLine++;
    } else if (prefix === ' ' || line === '') {
      current.lines.push({
        type: 'context',
        oldLine,
        newLine,
        text: line === '' ? '' : line.slice(1),
      });
      oldLine++;
      newLine++;
    }
  }

  return hunks;
}

const MAX_INLINE_DIFF_LENGTH = 2000;
const MAX_LCS_CELLS = 40_000;

interface TextToken {
  text: string;
  start: number;
  end: number;
}

function tokenizeForInlineDiff(text: string): TextToken[] {
  const tokens: TextToken[] = [];
  const re = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    tokens.push({
      text: match[0],
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return tokens;
}

function mergeAdjacentSpans(spans: InlineDiffSpan[]): InlineDiffSpan[] {
  if (spans.length <= 1) return spans;
  const merged: InlineDiffSpan[] = [spans[0]!];
  for (let i = 1; i < spans.length; i++) {
    const prev = merged[merged.length - 1]!;
    const curr = spans[i]!;
    if (curr.start <= prev.end) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

export function computeInlineDiff(
  oldText: string,
  newText: string,
): { oldSpans: InlineDiffSpan[]; newSpans: InlineDiffSpan[] } {
  if (oldText === newText) return { oldSpans: [], newSpans: [] };
  if (!oldText || !newText) return { oldSpans: [], newSpans: [] };
  if (oldText.length > MAX_INLINE_DIFF_LENGTH || newText.length > MAX_INLINE_DIFF_LENGTH) {
    return { oldSpans: [], newSpans: [] };
  }

  const oldTokens = tokenizeForInlineDiff(oldText);
  const newTokens = tokenizeForInlineDiff(newText);

  let prefix = 0;
  const minLen = Math.min(oldTokens.length, newTokens.length);
  while (prefix < minLen && oldTokens[prefix]!.text === newTokens[prefix]!.text) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldTokens[oldTokens.length - 1 - suffix]!.text ===
      newTokens[newTokens.length - 1 - suffix]!.text
  ) {
    suffix++;
  }

  const midOld = oldTokens.slice(prefix, oldTokens.length - suffix);
  const midNew = newTokens.slice(prefix, newTokens.length - suffix);

  if (midOld.length === 0 && midNew.length === 0) {
    return { oldSpans: [], newSpans: [] };
  }

  let unchangedChars = 0;
  for (let i = 0; i < prefix; i++) unchangedChars += oldTokens[i]!.text.length;
  for (let i = 0; i < suffix; i++) unchangedChars += oldTokens[oldTokens.length - 1 - i]!.text.length;

  const oldChanged: InlineDiffSpan[] = [];
  const newChanged: InlineDiffSpan[] = [];

  if (midOld.length === 0) {
    for (const tok of midNew) newChanged.push({ start: tok.start, end: tok.end });
  } else if (midNew.length === 0) {
    for (const tok of midOld) oldChanged.push({ start: tok.start, end: tok.end });
  } else if (midOld.length * midNew.length > MAX_LCS_CELLS) {
    oldChanged.push({ start: midOld[0]!.start, end: midOld[midOld.length - 1]!.end });
    newChanged.push({ start: midNew[0]!.start, end: midNew[midNew.length - 1]!.end });
  } else {
    const m = midOld.length;
    const n = midNew.length;
    const dp = new Uint16Array((m + 1) * (n + 1));
    const stride = n + 1;

    for (let i = m - 1; i >= 0; i--) {
      const oText = midOld[i]!.text;
      for (let j = n - 1; j >= 0; j--) {
        if (oText === midNew[j]!.text) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)]! + 1;
        } else {
          const down = dp[(i + 1) * stride + j]!;
          const right = dp[i * stride + (j + 1)]!;
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i]!.text === midNew[j]!.text) {
        unchangedChars += midOld[i]!.text.length;
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
        oldChanged.push({ start: midOld[i]!.start, end: midOld[i]!.end });
        i++;
      } else {
        newChanged.push({ start: midNew[j]!.start, end: midNew[j]!.end });
        j++;
      }
    }
    while (i < m) {
      oldChanged.push({ start: midOld[i]!.start, end: midOld[i]!.end });
      i++;
    }
    while (j < n) {
      newChanged.push({ start: midNew[j]!.start, end: midNew[j]!.end });
      j++;
    }
  }

  // Skip noisy inline diff when lines are almost completely unrelated
  const maxChars = Math.max(oldText.length, newText.length);
  if (maxChars > 0 && unchangedChars / maxChars < 0.2) {
    return { oldSpans: [], newSpans: [] };
  }

  return {
    oldSpans: mergeAdjacentSpans(oldChanged),
    newSpans: mergeAdjacentSpans(newChanged),
  };
}

export function mergeTokensWithInlineDiff(
  tokens: HighlightToken[],
  changedRanges: InlineDiffSpan[],
): RenderedToken[] {
  if (tokens.length === 0) return [];
  if (changedRanges.length === 0) {
    return tokens.map((t) => ({ text: t.text, className: t.className, emphasized: false }));
  }

  const out: RenderedToken[] = [];
  let rangeIdx = 0;
  let offset = 0;

  for (const token of tokens) {
    const tokenStart = offset;
    const tokenEnd = offset + token.text.length;
    offset = tokenEnd;

    let cursor = tokenStart;
    while (cursor < tokenEnd) {
      while (rangeIdx < changedRanges.length && changedRanges[rangeIdx]!.end <= cursor) {
        rangeIdx++;
      }
      const range = changedRanges[rangeIdx];
      if (!range || range.start >= tokenEnd) {
        out.push({
          text: token.text.slice(cursor - tokenStart),
          className: token.className,
          emphasized: false,
        });
        break;
      }

      if (cursor < range.start) {
        const nextEnd = Math.min(range.start, tokenEnd);
        out.push({
          text: token.text.slice(cursor - tokenStart, nextEnd - tokenStart),
          className: token.className,
          emphasized: false,
        });
        cursor = nextEnd;
      } else {
        const nextEnd = Math.min(range.end, tokenEnd);
        out.push({
          text: token.text.slice(cursor - tokenStart, nextEnd - tokenStart),
          className: token.className,
          emphasized: true,
        });
        cursor = nextEnd;
      }
    }
  }

  return out;
}

function synthesizeHunksIfNeeded(detail: FileDiffDetail, oldLines: string[], newLines: string[]): ParsedHunk[] {
  const parsed = parseUnifiedDiff(detail.unifiedDiff);
  if (parsed.length > 0) return parsed;

  if ((detail.status === 'A' || detail.status === '?') && newLines.length > 0) {
    return [
      {
        header: `@@ -0,0 +1,${newLines.length} @@`,
        contextLabel: '',
        oldStart: 0,
        oldCount: 0,
        newStart: 1,
        newCount: newLines.length,
        lines: newLines.map((text, idx) => ({
          type: 'add',
          oldLine: null,
          newLine: idx + 1,
          text,
        })),
      },
    ];
  }

  if (detail.status === 'D' && oldLines.length > 0) {
    return [
      {
        header: `@@ -1,${oldLines.length} +0,0 @@`,
        contextLabel: '',
        oldStart: 1,
        oldCount: oldLines.length,
        newStart: 0,
        newCount: 0,
        lines: oldLines.map((text, idx) => ({
          type: 'del',
          oldLine: idx + 1,
          newLine: null,
          text,
        })),
      },
    ];
  }

  return [];
}

export function buildDiffDocument(
  detail: FileDiffDetail,
  options?: { diffOnly?: boolean },
): DiffDocument {
  const language = detectLanguage(detail.path);
  const diffOnly = Boolean(options?.diffOnly);
  const oldLines = diffOnly ? [] : splitFileLines(detail.oldContent);
  const newLines = diffOnly ? [] : splitFileLines(detail.newContent);

  const hunks = synthesizeHunksIfNeeded(detail, oldLines, newLines);

  const hasFullContext =
    !diffOnly &&
    detail.status !== 'A' &&
    detail.status !== '?' &&
    detail.status !== 'D' &&
    oldLines.length > 0 &&
    newLines.length > 0;

  const oldTokensByLine = oldLines.length > 0 ? highlightLines(oldLines, language) : [];
  const newTokensByLine = newLines.length > 0 ? highlightLines(newLines, language) : [];

  const sections: DiffSection[] = [];
  let changeCount = 0;
  let additions = 0;
  let deletions = 0;
  let prevOldEnd = 0;
  let prevNewEnd = 0;

  for (let hIdx = 0; hIdx < hunks.length; hIdx++) {
    const hunk = hunks[hIdx]!;

    // Insert gap before this hunk
    if (hIdx === 0) {
      const topHidden = Math.max(0, Math.min(hunk.oldStart - 1, hunk.newStart - 1));
      if (hasFullContext && topHidden > 0) {
        sections.push({
          kind: 'gap',
          id: `gap-top-${hIdx}`,
          oldStart: 1,
          newStart: 1,
          count: topHidden,
          position: 'top',
          hunkHeader: hunk.header,
          contextLabel: hunk.contextLabel,
        });
      } else if (!hasFullContext && (hunk.oldStart > 1 || hunk.newStart > 1 || hunk.contextLabel)) {
        sections.push({
          kind: 'gap',
          id: `gap-hdr-${hIdx}`,
          oldStart: 1,
          newStart: 1,
          count: Math.max(0, hunk.oldStart - 1),
          position: 'top',
          hunkHeader: hunk.header,
          contextLabel: hunk.contextLabel,
        });
      }
    } else {
      const gapOldStart = prevOldEnd + 1;
      const gapNewStart = prevNewEnd + 1;
      const gapCount = Math.max(0, hunk.oldStart - gapOldStart);
      if (gapCount > 0 || !hasFullContext) {
        sections.push({
          kind: 'gap',
          id: `gap-mid-${hIdx}`,
          oldStart: gapOldStart,
          newStart: gapNewStart,
          count: gapCount,
          position: 'middle',
          hunkHeader: hunk.header,
          contextLabel: hunk.contextLabel,
        });
      }
    }

    // Fallback per-hunk syntax highlighting when full file content isn't available (e.g. diff_only)
    let hunkOldTokens: Map<number, HighlightToken[]> | null = null;
    let hunkNewTokens: Map<number, HighlightToken[]> | null = null;
    if (oldTokensByLine.length === 0 || newTokensByLine.length === 0) {
      const oldChunkLines: string[] = [];
      const oldChunkKeys: number[] = [];
      const newChunkLines: string[] = [];
      const newChunkKeys: number[] = [];

      for (let i = 0; i < hunk.lines.length; i++) {
        const l = hunk.lines[i]!;
        if (l.type === 'context' || l.type === 'del') {
          oldChunkLines.push(l.text);
          oldChunkKeys.push(i);
        }
        if (l.type === 'context' || l.type === 'add') {
          newChunkLines.push(l.text);
          newChunkKeys.push(i);
        }
      }

      if (oldTokensByLine.length === 0 && oldChunkLines.length > 0) {
        const hl = highlightLines(oldChunkLines, language);
        hunkOldTokens = new Map();
        for (let k = 0; k < oldChunkKeys.length; k++) {
          hunkOldTokens.set(oldChunkKeys[k]!, hl[k] ?? []);
        }
      }
      if (newTokensByLine.length === 0 && newChunkLines.length > 0) {
        const hl = highlightLines(newChunkLines, language);
        hunkNewTokens = new Map();
        for (let k = 0; k < newChunkKeys.length; k++) {
          hunkNewTokens.set(newChunkKeys[k]!, hl[k] ?? []);
        }
      }
    }

    const getTokensForLine = (line: ParsedDiffLine, idxInHunk: number): HighlightToken[] => {
      if (line.type === 'del') {
        if (line.oldLine !== null && oldTokensByLine[line.oldLine - 1]) {
          return oldTokensByLine[line.oldLine - 1]!;
        }
        return hunkOldTokens?.get(idxInHunk) ?? (line.text ? [{ text: line.text }] : []);
      }
      if (line.newLine !== null && newTokensByLine[line.newLine - 1]) {
        return newTokensByLine[line.newLine - 1]!;
      }
      return hunkNewTokens?.get(idxInHunk) ?? (line.text ? [{ text: line.text }] : []);
    };

    const unifiedRows: DiffRowUnified[] = [];
    const splitRows: DiffRowSplit[] = [];

    let i = 0;
    while (i < hunk.lines.length) {
      const line = hunk.lines[i]!;
      if (line.type === 'context') {
        const tokens = mergeTokensWithInlineDiff(getTokensForLine(line, i), []);
        unifiedRows.push({
          id: `u-${hIdx}-${i}`,
          type: 'context',
          oldLine: line.oldLine,
          newLine: line.newLine,
          tokens,
          changeIndex: null,
          isChangeStart: false,
        });
        splitRows.push({
          id: `s-${hIdx}-${i}`,
          left: { type: 'context', lineNumber: line.oldLine, tokens },
          right: { type: 'context', lineNumber: line.newLine, tokens },
          changeIndex: null,
          isChangeStart: false,
        });
        i++;
        continue;
      }

      // Collect contiguous change group (deletions followed by additions)
      const delGroup: Array<{ line: ParsedDiffLine; idx: number }> = [];
      const addGroup: Array<{ line: ParsedDiffLine; idx: number }> = [];
      while (i < hunk.lines.length && hunk.lines[i]!.type === 'del') {
        delGroup.push({ line: hunk.lines[i]!, idx: i });
        deletions++;
        i++;
      }
      while (i < hunk.lines.length && hunk.lines[i]!.type === 'add') {
        addGroup.push({ line: hunk.lines[i]!, idx: i });
        additions++;
        i++;
      }

      const thisChangeIndex = changeCount++;
      const pairCount = Math.min(delGroup.length, addGroup.length);
      const delInlineSpans: InlineDiffSpan[][] = delGroup.map(() => []);
      const addInlineSpans: InlineDiffSpan[][] = addGroup.map(() => []);

      for (let p = 0; p < pairCount; p++) {
        const { oldSpans, newSpans } = computeInlineDiff(
          delGroup[p]!.line.text,
          addGroup[p]!.line.text,
        );
        delInlineSpans[p] = oldSpans;
        addInlineSpans[p] = newSpans;
      }

      const delRendered = delGroup.map((entry, idx) =>
        mergeTokensWithInlineDiff(getTokensForLine(entry.line, entry.idx), delInlineSpans[idx]!),
      );
      const addRendered = addGroup.map((entry, idx) =>
        mergeTokensWithInlineDiff(getTokensForLine(entry.line, entry.idx), addInlineSpans[idx]!),
      );

      let markedUnifiedStart = false;
      for (let d = 0; d < delGroup.length; d++) {
        const entry = delGroup[d]!;
        unifiedRows.push({
          id: `u-${hIdx}-${entry.idx}`,
          type: 'del',
          oldLine: entry.line.oldLine,
          newLine: null,
          tokens: delRendered[d]!,
          changeIndex: thisChangeIndex,
          isChangeStart: !markedUnifiedStart,
        });
        markedUnifiedStart = true;
      }
      for (let a = 0; a < addGroup.length; a++) {
        const entry = addGroup[a]!;
        unifiedRows.push({
          id: `u-${hIdx}-${entry.idx}`,
          type: 'add',
          oldLine: null,
          newLine: entry.line.newLine,
          tokens: addRendered[a]!,
          changeIndex: thisChangeIndex,
          isChangeStart: !markedUnifiedStart,
        });
        markedUnifiedStart = true;
      }

      const maxRows = Math.max(delGroup.length, addGroup.length);
      for (let r = 0; r < maxRows; r++) {
        const dEntry = delGroup[r];
        const aEntry = addGroup[r];
        splitRows.push({
          id: `s-${hIdx}-${thisChangeIndex}-${r}`,
          left: dEntry
            ? { type: 'del', lineNumber: dEntry.line.oldLine, tokens: delRendered[r]! }
            : { type: 'spacer', lineNumber: null, tokens: [] },
          right: aEntry
            ? { type: 'add', lineNumber: aEntry.line.newLine, tokens: addRendered[r]! }
            : { type: 'spacer', lineNumber: null, tokens: [] },
          changeIndex: thisChangeIndex,
          isChangeStart: r === 0,
        });
      }
    }

    sections.push({
      kind: 'hunk',
      id: `hunk-${hIdx}`,
      header: hunk.header,
      contextLabel: hunk.contextLabel,
      unifiedRows,
      splitRows,
    });

    prevOldEnd = hunk.oldStart + Math.max(0, hunk.oldCount) - (hunk.oldCount > 0 ? 1 : 0);
    prevNewEnd = hunk.newStart + Math.max(0, hunk.newCount) - (hunk.newCount > 0 ? 1 : 0);
  }

  // Trailing hidden lines after the last hunk
  if (hasFullContext && hunks.length > 0) {
    const tailOldStart = prevOldEnd + 1;
    const tailNewStart = prevNewEnd + 1;
    const tailCount = Math.max(
      0,
      Math.min(oldLines.length - prevOldEnd, newLines.length - prevNewEnd),
    );
    if (tailCount > 0) {
      sections.push({
        kind: 'gap',
        id: 'gap-bottom',
        oldStart: tailOldStart,
        newStart: tailNewStart,
        count: tailCount,
        position: 'bottom',
      });
    }
  }

  return {
    path: detail.path,
    language,
    canExpandContext: hasFullContext,
    oldLines,
    newLines,
    oldTokensByLine,
    newTokensByLine,
    sections,
    changeCount,
    additions,
    deletions,
  };
}

export function buildExpandedGapRows(
  doc: DiffDocument,
  gap: HiddenGapSection,
  offsetStart: number,
  count: number,
): { unified: DiffRowUnified[]; split: DiffRowSplit[] } {
  const unified: DiffRowUnified[] = [];
  const split: DiffRowSplit[] = [];

  for (let i = 0; i < count; i++) {
    const oldLineNum = gap.oldStart + offsetStart + i;
    const newLineNum = gap.newStart + offsetStart + i;
    const rawTokens =
      doc.newTokensByLine[newLineNum - 1] ??
      doc.oldTokensByLine[oldLineNum - 1] ??
      (doc.newLines[newLineNum - 1] ? [{ text: doc.newLines[newLineNum - 1]! }] : []);
    const tokens = mergeTokensWithInlineDiff(rawTokens, []);

    unified.push({
      id: `${gap.id}-u-${oldLineNum}`,
      type: 'context',
      oldLine: oldLineNum,
      newLine: newLineNum,
      tokens,
      changeIndex: null,
      isChangeStart: false,
    });
    split.push({
      id: `${gap.id}-s-${oldLineNum}`,
      left: { type: 'context', lineNumber: oldLineNum, tokens },
      right: { type: 'context', lineNumber: newLineNum, tokens },
      changeIndex: null,
      isChangeStart: false,
    });
  }

  return { unified, split };
}
