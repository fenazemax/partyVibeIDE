import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type UIEvent,
} from 'react';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  ChevronDown,
  ChevronUp,
  FoldVertical,
  Lock,
  UnfoldVertical,
} from 'lucide-react';
import { normalizeReviewFilePath, type FileDiffDetail } from '@partyvibe/shared';
import { ReviewFindingCard, type DisplayReviewFinding } from './ReviewControls';
import {
  buildDiffDocument,
  buildExpandedGapRows,
  type DiffCellSide,
  type DiffDocument,
  type DiffRowSplit,
  type DiffRowUnified,
  type GapExpansion,
  type HiddenGapSection,
  type RenderedToken,
} from '../utils/diffEngine';
import { getLanguageLabel } from '../utils/syntaxHighlight';

const EXPAND_STEP = 20;
const ROW_HEIGHT = 20;
const CHUNK_SIZE = 60;

function renderTokens(tokens: RenderedToken[], kind: 'add' | 'del' | 'context') {
  if (tokens.length === 0) return ' ';
  const wordBg =
    kind === 'add'
      ? 'bg-[var(--diff-add-word-bg)]'
      : kind === 'del'
        ? 'bg-[var(--diff-del-word-bg)]'
        : '';

  return tokens.map((tok, idx) => {
    if (!tok.className && !tok.emphasized) {
      return <Fragment key={idx}>{tok.text}</Fragment>;
    }
    const cls = [tok.className, tok.emphasized ? `${wordBg} rounded-[2px]` : '']
      .filter(Boolean)
      .join(' ');
    return (
      <span key={idx} className={cls}>
        {tok.text}
      </span>
    );
  });
}

function chunkArray<T>(items: T[], size: number): T[][] {
  if (items.length <= size) return [items];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function ExpandGapBar({
  gap,
  remaining,
  canExpand,
  onExpandTop,
  onExpandBottom,
  onExpandAll,
  compact,
}: {
  gap: HiddenGapSection;
  remaining: number;
  canExpand: boolean;
  onExpandTop: () => void;
  onExpandBottom: () => void;
  onExpandAll: () => void;
  compact?: boolean;
}) {
  if (!canExpand) {
    return (
      <div className="flex h-7 items-center gap-2 border-y border-[var(--border-hairline)] bg-[var(--diff-hunk-bg)] px-3 text-[11px] text-[var(--text-muted)] select-none">
        <span className="font-mono-code text-[var(--accent)]/90">
          {gap.hunkHeader || `@@ -${gap.oldStart} +${gap.newStart} @@`}
        </span>
        {gap.count > 0 && !compact && (
          <span className="truncate opacity-80">· скрыто {gap.count} стр.</span>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-7 items-center justify-between gap-2 border-y border-[var(--border-hairline)] bg-[var(--diff-hunk-bg)] px-2 text-[11px] text-[var(--text-secondary)] select-none">
      <div className="flex items-center gap-1.5">
        {gap.position === 'top' && (
          <>
            {remaining > EXPAND_STEP && (
              <button
                type="button"
                onClick={onExpandBottom}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title={`Показать ${EXPAND_STEP} строк выше`}
              >
                <ArrowUpToLine className="h-3 w-3" />
                <span>+{EXPAND_STEP} выше</span>
              </button>
            )}
            <button
              type="button"
              onClick={onExpandAll}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <UnfoldVertical className="h-3 w-3" />
              <span>Показать все ({remaining})</span>
            </button>
          </>
        )}

        {gap.position === 'bottom' && (
          <>
            {remaining > EXPAND_STEP && (
              <button
                type="button"
                onClick={onExpandTop}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title={`Показать ${EXPAND_STEP} строк ниже`}
              >
                <ArrowDownToLine className="h-3 w-3" />
                <span>+{EXPAND_STEP} ниже</span>
              </button>
            )}
            <button
              type="button"
              onClick={onExpandAll}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <UnfoldVertical className="h-3 w-3" />
              <span>Показать все ({remaining})</span>
            </button>
          </>
        )}

        {gap.position === 'middle' && (
          <>
            {remaining > EXPAND_STEP && !compact && (
              <button
                type="button"
                onClick={onExpandTop}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title={`Раскрыть ${EXPAND_STEP} строк вниз`}
              >
                <ArrowDownToLine className="h-3 w-3" />
                <span>+{EXPAND_STEP}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onExpandAll}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <UnfoldVertical className="h-3 w-3" />
              <span>{compact ? `Показать (${remaining})` : `Показать все (${remaining})`}</span>
            </button>
            {remaining > EXPAND_STEP && !compact && (
              <button
                type="button"
                onClick={onExpandBottom}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title={`Раскрыть ${EXPAND_STEP} строк вверх`}
              >
                <ArrowUpToLine className="h-3 w-3" />
                <span>+{EXPAND_STEP}</span>
              </button>
            )}
          </>
        )}
      </div>

      {!compact && gap.contextLabel && (
        <span className="truncate font-mono-code text-[11px] text-[var(--text-muted)]">
          {gap.contextLabel}
        </span>
      )}
    </div>
  );
}

function UnifiedRow({
  row,
  isActiveChange,
  registerChangeEl,
}: {
  row: DiffRowUnified;
  isActiveChange: boolean;
  registerChangeEl?: (el: HTMLDivElement | null) => void;
}) {
  const rowBg =
    row.type === 'add'
      ? 'bg-[var(--diff-add-bg)]'
      : row.type === 'del'
        ? 'bg-[var(--diff-del-bg)]'
        : '';
  const gutterBg =
    row.type === 'add'
      ? 'bg-[var(--diff-add-gutter-bg)]'
      : row.type === 'del'
        ? 'bg-[var(--diff-del-gutter-bg)]'
        : 'bg-transparent';
  const sign = row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' ';
  const signCls =
    row.type === 'add'
      ? 'text-[var(--sem-add)]'
      : row.type === 'del'
        ? 'text-[var(--sem-del)]'
        : 'text-transparent';

  return (
    <div
      ref={row.isChangeStart ? registerChangeEl : undefined}
      className={`flex h-5 leading-5 ${rowBg} ${
        isActiveChange ? 'shadow-[inset_2px_0_0_var(--accent)]' : ''
      }`}
    >
      <span
        className={`w-11 shrink-0 select-none pr-2 text-right tabular text-[11px] text-[var(--text-muted)] ${gutterBg}`}
      >
        {row.oldLine ?? ''}
      </span>
      <span
        className={`w-11 shrink-0 select-none border-r border-[var(--border-hairline)] pr-2 text-right tabular text-[11px] text-[var(--text-muted)] ${gutterBg}`}
      >
        {row.newLine ?? ''}
      </span>
      <span className={`w-5 shrink-0 select-none text-center font-medium ${signCls}`}>{sign}</span>
      <span className="flex-1 whitespace-pre pr-4 text-[var(--text-primary)]">
        {renderTokens(row.tokens, row.type)}
      </span>
    </div>
  );
}

function SplitSideRow({
  side,
  isActiveChange,
  registerChangeEl,
}: {
  side: DiffCellSide;
  isActiveChange: boolean;
  registerChangeEl?: (el: HTMLDivElement | null) => void;
}) {
  if (side.type === 'spacer') {
    return (
      <div
        ref={registerChangeEl}
        className={`diff-spacer flex h-5 leading-5 ${
          isActiveChange ? 'shadow-[inset_2px_0_0_var(--accent)]' : ''
        }`}
      >
        <span className="w-11 shrink-0 select-none border-r border-[var(--border-hairline)] pr-2 text-right tabular text-[11px] text-[var(--text-muted)]" />
        <span className="w-5 shrink-0 select-none" />
        <span className="flex-1 whitespace-pre"> </span>
      </div>
    );
  }

  const rowBg =
    side.type === 'add'
      ? 'bg-[var(--diff-add-bg)]'
      : side.type === 'del'
        ? 'bg-[var(--diff-del-bg)]'
        : '';
  const gutterBg =
    side.type === 'add'
      ? 'bg-[var(--diff-add-gutter-bg)]'
      : side.type === 'del'
        ? 'bg-[var(--diff-del-gutter-bg)]'
        : 'bg-transparent';
  const sign = side.type === 'add' ? '+' : side.type === 'del' ? '-' : ' ';
  const signCls =
    side.type === 'add'
      ? 'text-[var(--sem-add)]'
      : side.type === 'del'
        ? 'text-[var(--sem-del)]'
        : 'text-transparent';

  return (
    <div
      ref={registerChangeEl}
      className={`flex h-5 leading-5 ${rowBg} ${
        isActiveChange ? 'shadow-[inset_2px_0_0_var(--accent)]' : ''
      }`}
    >
      <span
        className={`w-11 shrink-0 select-none border-r border-[var(--border-hairline)] pr-2 text-right tabular text-[11px] text-[var(--text-muted)] ${gutterBg}`}
      >
        {side.lineNumber ?? ''}
      </span>
      <span className={`w-5 shrink-0 select-none text-center font-medium ${signCls}`}>{sign}</span>
      <span className="flex-1 whitespace-pre pr-4 text-[var(--text-primary)]">
        {renderTokens(side.tokens, side.type)}
      </span>
    </div>
  );
}

interface DiffViewerProps {
  detail: FileDiffDetail | null;
  fallbackPath?: string;
  remoteError?: string | null;
  diffOnly?: boolean;
  mode: 'unified' | 'split';
  onModeChange: (mode: 'unified' | 'split') => void;
  findings?: DisplayReviewFinding[];
  canFixFindings?: boolean;
  onFixFinding?: (finding: DisplayReviewFinding) => void;
  onToggleFindingResolved?: (findingId: string) => void;
}

export function DiffViewer({
  detail,
  fallbackPath,
  remoteError,
  diffOnly = false,
  mode: preferredMode,
  onModeChange,
  findings = [],
  canFixFindings = false,
  onFixFinding,
  onToggleFindingResolved,
}: DiffViewerProps) {
  // Spectating a diff-only worktree must not change the user's saved layout.
  const mode = diffOnly ? 'unified' : preferredMode;
  const [expansions, setExpansions] = useState<Record<string, GapExpansion>>({});
  const [activeChangeIdx, setActiveChangeIdx] = useState<number>(-1);

  const changeElMapRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const leftPaneRef = useRef<HTMLDivElement | null>(null);
  const rightPaneRef = useRef<HTMLDivElement | null>(null);
  const syncingPaneRef = useRef<'left' | 'right' | null>(null);
  const syncRafRef = useRef<number | null>(null);

  const doc: DiffDocument | null = useMemo(() => {
    if (!detail || detail.isBinary) return null;
    return buildDiffDocument(detail, { diffOnly });
  }, [detail, diffOnly]);

  // Reset expansion & navigation state when switching files
  useEffect(() => {
    setExpansions({});
    setActiveChangeIdx(-1);
    changeElMapRef.current.clear();
  }, [detail?.path, detail?.unifiedDiff]);

  useEffect(() => {
    return () => {
      if (syncRafRef.current !== null) {
        cancelAnimationFrame(syncRafRef.current);
      }
    };
  }, []);

  const hasExpandableGaps = useMemo(() => {
    if (!doc?.canExpandContext) return false;
    return doc.sections.some((s) => s.kind === 'gap' && s.count > 0);
  }, [doc]);

  const allExpanded = useMemo(() => {
    if (!doc || !hasExpandableGaps) return false;
    return doc.sections
      .filter((s): s is HiddenGapSection => s.kind === 'gap' && s.count > 0)
      .every((g) => {
        const exp = expansions[g.id];
        return Boolean(exp?.all || (exp && exp.top + exp.bottom >= g.count));
      });
  }, [doc, hasExpandableGaps, expansions]);

  const toggleExpandAll = useCallback(() => {
    if (!doc) return;
    if (allExpanded) {
      setExpansions({});
    } else {
      const next: Record<string, GapExpansion> = {};
      for (const s of doc.sections) {
        if (s.kind === 'gap' && s.count > 0) {
          next[s.id] = { top: 0, bottom: 0, all: true };
        }
      }
      setExpansions(next);
    }
  }, [doc, allExpanded]);

  const expandGap = useCallback((gapId: string, kind: 'top' | 'bottom' | 'all') => {
    setExpansions((prev) => {
      const cur = prev[gapId] ?? { top: 0, bottom: 0, all: false };
      if (kind === 'all') {
        return { ...prev, [gapId]: { top: cur.top, bottom: cur.bottom, all: true } };
      }
      return {
        ...prev,
        [gapId]: {
          ...cur,
          [kind]: cur[kind] + EXPAND_STEP,
        },
      };
    });
  }, []);

  const jumpToChange = useCallback(
    (delta: 1 | -1) => {
      if (!doc || doc.changeCount === 0) return;
      const total = doc.changeCount;
      const next =
        activeChangeIdx < 0
          ? delta > 0
            ? 0
            : total - 1
          : (activeChangeIdx + delta + total) % total;
      setActiveChangeIdx(next);
      const el = changeElMapRef.current.get(next);
      if (el) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    },
    [doc, activeChangeIdx],
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'F7' || (e.altKey && e.key === 'ArrowDown')) {
        e.preventDefault();
        jumpToChange(e.shiftKey ? -1 : 1);
      } else if (e.altKey && e.key === 'ArrowUp') {
        e.preventDefault();
        jumpToChange(-1);
      }
    },
    [jumpToChange],
  );

  const handlePaneScroll = useCallback((source: 'left' | 'right') => {
    return (e: UIEvent<HTMLDivElement>) => {
      if (syncingPaneRef.current && syncingPaneRef.current !== source) return;
      const src = e.currentTarget;
      const dst = source === 'left' ? rightPaneRef.current : leftPaneRef.current;
      if (!dst) return;

      syncingPaneRef.current = source;
      if (dst.scrollTop !== src.scrollTop) dst.scrollTop = src.scrollTop;
      if (dst.scrollLeft !== src.scrollLeft) dst.scrollLeft = src.scrollLeft;

      if (syncRafRef.current !== null) cancelAnimationFrame(syncRafRef.current);
      syncRafRef.current = requestAnimationFrame(() => {
        syncingPaneRef.current = null;
        syncRafRef.current = null;
      });
    };
  }, []);

  // Precompute expanded gap rows cleanly
  const resolvedSections = useMemo(() => {
    if (!doc) return [];
    return doc.sections.map((section) => {
      if (section.kind === 'hunk') {
        return { kind: 'hunk' as const, section };
      }
      const exp = expansions[section.id];
      if (!doc.canExpandContext || section.count <= 0) {
        return {
          kind: 'gap' as const,
          gap: section,
          topUnified: [] as DiffRowUnified[],
          topSplit: [] as DiffRowSplit[],
          bottomUnified: [] as DiffRowUnified[],
          bottomSplit: [] as DiffRowSplit[],
          remaining: section.count,
        };
      }

      if (exp?.all || (exp && exp.top + exp.bottom >= section.count)) {
        const rows = buildExpandedGapRows(doc, section, 0, section.count);
        return {
          kind: 'gap' as const,
          gap: section,
          topUnified: rows.unified,
          topSplit: rows.split,
          bottomUnified: [] as DiffRowUnified[],
          bottomSplit: [] as DiffRowSplit[],
          remaining: 0,
        };
      }

      const topCount = Math.min(exp?.top ?? 0, section.count);
      const bottomCount = Math.min(exp?.bottom ?? 0, section.count - topCount);
      const remaining = section.count - topCount - bottomCount;

      const topRows =
        topCount > 0
          ? buildExpandedGapRows(doc, section, 0, topCount)
          : { unified: [], split: [] };
      const bottomRows =
        bottomCount > 0
          ? buildExpandedGapRows(doc, section, section.count - bottomCount, bottomCount)
          : { unified: [], split: [] };

      return {
        kind: 'gap' as const,
        gap: section,
        topUnified: topRows.unified,
        topSplit: topRows.split,
        bottomUnified: bottomRows.unified,
        bottomSplit: bottomRows.split,
        remaining,
      };
    });
  }, [doc, expansions]);

  const langLabel = getLanguageLabel(doc?.language ?? null);
  const displayPath = detail?.path ?? fallbackPath ?? '';
  const isDeletedFile = detail?.status === 'D';

  const { findingsByLine, fileLevelFindings } = useMemo(() => {
    const byLine = new Map<number, DisplayReviewFinding[]>();
    const fileLevel: DisplayReviewFinding[] = [];
    if (!displayPath || findings.length === 0) {
      return { findingsByLine: byLine, fileLevelFindings: fileLevel };
    }
    const targetPath = normalizeReviewFilePath(displayPath);
    const matching = findings.filter((f) => normalizeReviewFilePath(f.file) === targetPath);
    if (matching.length === 0) {
      return { findingsByLine: byLine, fileLevelFindings: fileLevel };
    }

    const visibleLines = new Set<number>();
    for (const item of resolvedSections) {
      const rows =
        item.kind === 'hunk'
          ? item.section.unifiedRows
          : [...item.topUnified, ...item.bottomUnified];
      for (const row of rows) {
        const lineNum = isDeletedFile ? row.oldLine : row.newLine;
        if (lineNum !== null) visibleLines.add(lineNum);
      }
    }

    for (const finding of matching) {
      if (finding.line !== undefined && visibleLines.has(finding.line)) {
        const list = byLine.get(finding.line) ?? [];
        list.push(finding);
        byLine.set(finding.line, list);
      } else {
        fileLevel.push(finding);
      }
    }

    return { findingsByLine: byLine, fileLevelFindings: fileLevel };
  }, [displayPath, findings, resolvedSections, isDeletedFile]);

  // Estimate total rows to decide whether to apply off-screen chunk deferral
  const totalRowCount = useMemo(() => {
    let count = 0;
    for (const item of resolvedSections) {
      if (item.kind === 'hunk') {
        count += mode === 'unified' ? item.section.unifiedRows.length : item.section.splitRows.length;
      } else {
        count += item.topUnified.length + item.bottomUnified.length;
      }
    }
    return count;
  }, [resolvedSections, mode]);

  const deferChunks = totalRowCount > 120;

  const renderUnifiedChunks = (rows: DiffRowUnified[], sectionIndex: number, keyPrefix: string) => {
    const chunks = chunkArray(rows, CHUNK_SIZE);
    return chunks.map((chunk, cIdx) => {
      const shouldDefer = deferChunks && (sectionIndex > 0 || cIdx > 0);
      return (
        <div
          key={`${keyPrefix}-c${cIdx}`}
          className={shouldDefer ? 'diff-chunk-deferred' : undefined}
          style={
            shouldDefer
              ? { containIntrinsicSize: `auto none auto ${chunk.length * ROW_HEIGHT}px` }
              : undefined
          }
        >
          {chunk.map((row) => {
            const targetLine = isDeletedFile ? row.oldLine : row.newLine;
            const rowFindings =
              targetLine !== null ? findingsByLine.get(targetLine) : undefined;
            return (
              <Fragment key={row.id}>
                <UnifiedRow
                  row={row}
                  isActiveChange={activeChangeIdx >= 0 && row.changeIndex === activeChangeIdx}
                  registerChangeEl={
                    row.isChangeStart && row.changeIndex !== null
                      ? (el) => {
                          if (el) changeElMapRef.current.set(row.changeIndex!, el);
                          else changeElMapRef.current.delete(row.changeIndex!);
                        }
                      : undefined
                  }
                />
                {rowFindings && rowFindings.length > 0 && (
                  <div className="max-w-full whitespace-normal">
                    {rowFindings.map((finding) => (
                      <ReviewFindingCard
                        key={finding.id}
                        finding={finding}
                        canFix={canFixFindings}
                        onFix={onFixFinding}
                        onToggleResolved={onToggleFindingResolved}
                      />
                    ))}
                  </div>
                )}
              </Fragment>
            );
          })}
        </div>
      );
    });
  };

  const renderSplitRowWithFindings = (
    row: DiffRowSplit,
    side: 'left' | 'right',
    allowActiveChange: boolean,
  ) => {
    const isLeft = side === 'left';
    const targetSide = isDeletedFile ? row.left : row.right;
    const rowFindings =
      targetSide.lineNumber !== null ? findingsByLine.get(targetSide.lineNumber) : undefined;
    const isMirrorPane = isDeletedFile ? !isLeft : isLeft;

    return (
      <Fragment key={`${side}-${row.id}`}>
        <SplitSideRow
          side={isLeft ? row.left : row.right}
          isActiveChange={
            allowActiveChange && activeChangeIdx >= 0 && row.changeIndex === activeChangeIdx
          }
          registerChangeEl={
            allowActiveChange && !isLeft && row.isChangeStart && row.changeIndex !== null
              ? (el) => {
                  if (el) changeElMapRef.current.set(row.changeIndex!, el);
                  else changeElMapRef.current.delete(row.changeIndex!);
                }
              : undefined
          }
        />
        {rowFindings && rowFindings.length > 0 && (
          <div className="max-w-full whitespace-normal">
            {rowFindings.map((finding) => (
              <ReviewFindingCard
                key={`${side}-${finding.id}`}
                finding={finding}
                canFix={canFixFindings}
                onFix={onFixFinding}
                onToggleResolved={onToggleFindingResolved}
                mirrorHidden={isMirrorPane}
              />
            ))}
          </div>
        )}
      </Fragment>
    );
  };

  const renderSplitPane = (side: 'left' | 'right') => {
    const isLeft = side === 'left';
    return (
      <div
        ref={isLeft ? leftPaneRef : rightPaneRef}
        onScroll={handlePaneScroll(side)}
        className={`${isLeft ? 'diff-pane-left' : ''} min-h-0 flex-1 overflow-auto`}
      >
        <div className="min-w-max py-1">
          {resolvedSections.map((item, sIdx) => {
            if (item.kind === 'gap') {
              const topChunks = chunkArray(item.topSplit, CHUNK_SIZE);
              const bottomChunks = chunkArray(item.bottomSplit, CHUNK_SIZE);
              return (
                <Fragment key={`${side}-${item.gap.id}`}>
                  {topChunks.map((chunk, cIdx) => (
                    <div key={`t-${cIdx}`}>
                      {chunk.map((row) => renderSplitRowWithFindings(row, side, false))}
                    </div>
                  ))}
                  {item.remaining > 0 && (
                    <ExpandGapBar
                      gap={item.gap}
                      remaining={item.remaining}
                      canExpand={Boolean(doc?.canExpandContext)}
                      onExpandTop={() => expandGap(item.gap.id, 'top')}
                      onExpandBottom={() => expandGap(item.gap.id, 'bottom')}
                      onExpandAll={() => expandGap(item.gap.id, 'all')}
                      compact
                    />
                  )}
                  {bottomChunks.map((chunk, cIdx) => (
                    <div key={`b-${cIdx}`}>
                      {chunk.map((row) => renderSplitRowWithFindings(row, side, false))}
                    </div>
                  ))}
                </Fragment>
              );
            }

            const chunks = chunkArray(item.section.splitRows, CHUNK_SIZE);
            return (
              <Fragment key={`${side}-${item.section.id}`}>
                {chunks.map((chunk, cIdx) => {
                  const shouldDefer = deferChunks && (sIdx > 0 || cIdx > 0);
                  return (
                    <div
                      key={`${side}-${item.section.id}-c${cIdx}`}
                      className={shouldDefer ? 'diff-chunk-deferred' : undefined}
                      style={
                        shouldDefer
                          ? { containIntrinsicSize: `auto none auto ${chunk.length * ROW_HEIGHT}px` }
                          : undefined
                      }
                    >
                      {chunk.map((row) => renderSplitRowWithFindings(row, side, true))}
                    </div>
                  );
                })}
              </Fragment>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className="flex min-h-0 min-w-0 flex-1 flex-col focus:outline-none"
    >
      {/* Diff Header Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono-code text-[12px] text-[var(--text-primary)]" title={displayPath}>
            {displayPath}
          </span>
          {langLabel && (
            <span className="shrink-0 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
              {langLabel}
            </span>
          )}
          {doc && (doc.additions > 0 || doc.deletions > 0) && (
            <span className="shrink-0 font-mono-code tabular text-[11px]">
              <span className="text-[var(--sem-add)]">+{doc.additions}</span>{' '}
              <span className="text-[var(--sem-del)]">-{doc.deletions}</span>
            </span>
          )}
          {diffOnly && (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--sem-warn)]"
              title="Владелец открыл только diff без полного контекста файла"
            >
              <Lock className="h-2.5 w-2.5" />
              diff only
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Prev / Next Change Navigation */}
          {doc && doc.changeCount > 0 && (
            <div className="inline-flex items-center rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1 py-0.5">
              <button
                type="button"
                onClick={() => jumpToChange(-1)}
                className="rounded p-0.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title="Предыдущее изменение (Shift+F7 / Alt+↑)"
                aria-label="Предыдущее изменение"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              <span className="px-1.5 font-mono-code tabular text-[11px] text-[var(--text-muted)]">
                {activeChangeIdx >= 0 ? activeChangeIdx + 1 : 0}/{doc.changeCount}
              </span>
              <button
                type="button"
                onClick={() => jumpToChange(1)}
                className="rounded p-0.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title="Следующее изменение (F7 / Alt+↓)"
                aria-label="Следующее изменение"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Expand / Collapse all unchanged context */}
          {hasExpandableGaps && (
            <button
              type="button"
              onClick={toggleExpandAll}
              className="rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-1 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title={allExpanded ? 'Свернуть неизменённый контекст' : 'Развернуть весь контекст'}
              aria-label={allExpanded ? 'Свернуть контекст' : 'Развернуть весь контекст'}
            >
              {allExpanded ? (
                <FoldVertical className="h-3.5 w-3.5" />
              ) : (
                <UnfoldVertical className="h-3.5 w-3.5" />
              )}
            </button>
          )}

          {/* Unified / Split Toggle */}
          <div
            role="tablist"
            className="inline-flex rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5 text-[12px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'unified'}
              onClick={diffOnly ? undefined : () => onModeChange('unified')}
              className={`rounded px-2 py-0.5 transition-colors ${
                mode === 'unified'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Unified
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'split'}
              disabled={diffOnly}
              onClick={() => onModeChange('split')}
              className={`rounded px-2 py-0.5 transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                mode === 'split'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] enabled:hover:text-[var(--text-primary)]'
              }`}
            >
              Split
            </button>
          </div>
        </div>
      </div>

      {/* Diff Body */}
      <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg-canvas)] font-mono-code text-[12px]">
        {fileLevelFindings.length > 0 && (
          <div className="shrink-0 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/40 py-1.5">
            {fileLevelFindings.map((finding) => (
              <ReviewFindingCard
                key={finding.id}
                finding={finding}
                canFix={canFixFindings}
                onFix={onFixFinding}
                onToggleResolved={onToggleFindingResolved}
              />
            ))}
          </div>
        )}
        {remoteError ? (
          <div className="p-4 font-sans text-[13px] text-[var(--sem-warn)]">{remoteError}</div>
        ) : !detail ? (
          <div className="p-4 font-sans text-[13px] text-[var(--text-muted)]">
            Выбери файл выше для просмотра изменений.
          </div>
        ) : detail.isBinary ? (
          <div className="p-4 font-sans text-[13px] text-[var(--text-muted)]">Бинарный файл</div>
        ) : !doc || doc.sections.length === 0 ? (
          <div className="p-4 font-sans text-[13px] text-[var(--text-muted)]">
            Нет текстовых изменений для отображения.
          </div>
        ) : mode === 'unified' ? (
          <div className="min-h-0 flex-1 overflow-auto">
            <div className="min-w-max py-1">
              {resolvedSections.map((item, sIdx) => {
                if (item.kind === 'gap') {
                  return (
                    <Fragment key={item.gap.id}>
                      {item.topUnified.length > 0 &&
                        renderUnifiedChunks(item.topUnified, sIdx, `${item.gap.id}-top`)}
                      {item.remaining > 0 && (
                        <ExpandGapBar
                          gap={item.gap}
                          remaining={item.remaining}
                          canExpand={doc.canExpandContext}
                          onExpandTop={() => expandGap(item.gap.id, 'top')}
                          onExpandBottom={() => expandGap(item.gap.id, 'bottom')}
                          onExpandAll={() => expandGap(item.gap.id, 'all')}
                        />
                      )}
                      {item.bottomUnified.length > 0 &&
                        renderUnifiedChunks(item.bottomUnified, sIdx, `${item.gap.id}-bot`)}
                    </Fragment>
                  );
                }

                return (
                  <Fragment key={item.section.id}>
                    {renderUnifiedChunks(item.section.unifiedRows, sIdx, item.section.id)}
                  </Fragment>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-[var(--border-hairline)]">
            {renderSplitPane('left')}
            {renderSplitPane('right')}
          </div>
        )}
      </div>
    </div>
  );
}
