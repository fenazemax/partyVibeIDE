import { Fragment, useMemo } from 'react';
import { detectLanguage, highlightLines } from '../utils/syntaxHighlight';
import { splitFileLines } from '../utils/diffEngine';

const CHUNK_SIZE = 80;
const ROW_HEIGHT = 20;

export function CodeViewer({ path, content }: { path: string; content: string }) {
  const { tokensByLine } = useMemo(() => {
    const lines = splitFileLines(content);
    const lang = detectLanguage(path);
    return { tokensByLine: highlightLines(lines, lang) };
  }, [path, content]);

  const chunks = useMemo(() => {
    const out: Array<{ startLine: number; rows: typeof tokensByLine }> = [];
    for (let i = 0; i < tokensByLine.length; i += CHUNK_SIZE) {
      out.push({ startLine: i + 1, rows: tokensByLine.slice(i, i + CHUNK_SIZE) });
    }
    return out;
  }, [tokensByLine]);

  const deferChunks = tokensByLine.length > 160;

  return (
    <div className="min-h-0 flex-1 overflow-auto bg-[var(--bg-canvas)] font-mono-code text-[12px]">
      <div className="min-w-max py-2">
        {chunks.map((chunk, cIdx) => {
          const shouldDefer = deferChunks && cIdx > 0;
          return (
            <div
              key={chunk.startLine}
              className={shouldDefer ? 'diff-chunk-deferred' : undefined}
              style={
                shouldDefer
                  ? { containIntrinsicSize: `auto none auto ${chunk.rows.length * ROW_HEIGHT}px` }
                  : undefined
              }
            >
              {chunk.rows.map((tokens, idx) => (
                <div key={chunk.startLine + idx} className="flex h-5 leading-5">
                  <span className="w-12 shrink-0 select-none border-r border-[var(--border-hairline)] pr-3 text-right tabular text-[11px] text-[var(--text-muted)]">
                    {chunk.startLine + idx}
                  </span>
                  <span className="flex-1 whitespace-pre pl-3 pr-4 text-[var(--text-primary)]">
                    {tokens.length === 0
                      ? ' '
                      : tokens.map((tok, tIdx) =>
                          tok.className ? (
                            <span key={tIdx} className={tok.className}>
                              {tok.text}
                            </span>
                          ) : (
                            <Fragment key={tIdx}>{tok.text}</Fragment>
                          ),
                        )}
                  </span>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
