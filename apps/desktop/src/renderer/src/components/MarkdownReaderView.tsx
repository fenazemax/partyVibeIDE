import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Check, CheckSquare, Copy, ExternalLink, Square } from 'lucide-react';
import {
  extractMarkdownToc,
  extractYamlFrontmatter,
  isAnchorHref,
  isMarkdownFileName,
  parseInlineMarkdown,
  parseMarkdownBlocks,
  parseTaskListItem,
  type InlineNode,
  type MarkdownBlock,
} from '../utils/markdown';
import { highlightLines } from '../utils/syntaxHighlight';

interface MarkdownReaderViewProps {
  content: string;
  baseFilePath: string;
  source: 'local' | 'remote';
  onOpenExternal: (href: string) => void;
  onOpenLocalLink: (href: string) => void;
  onScrollToAnchor: (anchorId: string) => void;
}

function LocalMarkdownImage({
  baseFilePath,
  src,
  alt,
  source,
}: {
  baseFilePath: string;
  src: string;
  alt: string;
  source: 'local' | 'remote';
}) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const isExternal = /^https?:\/\//i.test(src.trim());

  useEffect(() => {
    if (isExternal || source !== 'local') return;
    let active = true;
    setFailed(false);
    void window.partyvibe
      .readerReadImage(baseFilePath, src)
      .then((res) => {
        if (!active) return;
        if (res?.dataUrl) {
          setDataUrl(res.dataUrl);
        } else {
          setFailed(true);
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [baseFilePath, src, isExternal, source]);

  if (isExternal) {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-rail)] px-2 py-0.5 text-[12px] text-[var(--text-secondary)]">
        <span>{alt || src}</span>
      </span>
    );
  }

  if (failed || !dataUrl) {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-rail)] px-2 py-0.5 font-mono-code text-[11px] text-[var(--text-muted)]">
        {alt ? `${alt} (${src})` : src}
      </span>
    );
  }

  return (
    <img
      src={dataUrl}
      alt={alt}
      className="my-2 max-h-[420px] max-w-full rounded-lg border border-[var(--border-hairline)] object-contain"
    />
  );
}

function CodeBlockView({ language, code }: { language: string | null; code: string }) {
  const [copied, setCopied] = useState(false);

  const highlighted = useMemo(() => {
    const lines = code.split('\n');
    return highlightLines(lines, language);
  }, [code, language]);

  const handleCopy = () => {
    void window.partyvibe.writeClipboardText(code).catch(() => {
      void navigator.clipboard?.writeText(code).catch(() => {});
    });
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-rail)]">
      <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-3 py-1 text-[11px] text-[var(--text-muted)]">
        <span className="font-mono-code">{language || 'text'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          title="Копировать код"
        >
          {copied ? <Check className="size-3 text-[var(--sem-add)]" /> : <Copy className="size-3" />}
          <span>{copied ? 'Скопировано' : 'Копировать'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono-code text-[12px] leading-5 text-[var(--text-primary)]">
        <code>
          {highlighted.map((tokens, lineIdx) => (
            <div key={lineIdx}>
              {tokens.length === 0
                ? '\u00A0'
                : tokens.map((tok, tokIdx) =>
                    tok.className ? (
                      <span key={tokIdx} className={tok.className}>
                        {tok.text}
                      </span>
                    ) : (
                      <Fragment key={tokIdx}>{tok.text}</Fragment>
                    ),
                  )}
            </div>
          ))}
        </code>
      </pre>
    </div>
  );
}

export function MarkdownReaderView({
  content,
  baseFilePath,
  source,
  onOpenExternal,
  onOpenLocalLink,
  onScrollToAnchor,
}: MarkdownReaderViewProps) {
  const { frontmatter, blocks, headingIds } = useMemo(() => {
    const parsedFm = extractYamlFrontmatter(content);
    const parsedBlocks = parseMarkdownBlocks(parsedFm.body);
    const toc = extractMarkdownToc(parsedBlocks);
    return {
      frontmatter: parsedFm.frontmatter,
      blocks: parsedBlocks,
      headingIds: toc.map((t) => t.id),
    };
  }, [content]);

  const handleLinkClick = (href: string) => {
    const trimmed = href.trim();
    if (isAnchorHref(trimmed)) {
      onScrollToAnchor(trimmed.slice(1));
      return;
    }
    if (/^https?:|^mailto:/i.test(trimmed)) {
      onOpenExternal(trimmed);
      return;
    }
    if (source === 'local' && (isMarkdownFileName(trimmed) || /^file:/i.test(trimmed))) {
      onOpenLocalLink(trimmed);
      return;
    }
    onOpenExternal(trimmed);
  };

  const renderInline = (nodes: InlineNode[], keyPrefix: string): ReactNode =>
    nodes.map((node, idx) => {
      const key = `${keyPrefix}-${idx}`;
      switch (node.type) {
        case 'text':
          return <Fragment key={key}>{node.text}</Fragment>;
        case 'code':
          return (
            <code
              key={key}
              className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono-code text-[12px] text-[var(--text-primary)]"
            >
              {node.code}
            </code>
          );
        case 'strong':
          return (
            <strong key={key} className="font-semibold text-[var(--text-primary)]">
              {renderInline(node.children, key)}
            </strong>
          );
        case 'em':
          return <em key={key}>{renderInline(node.children, key)}</em>;
        case 'del':
          return (
            <del key={key} className="text-[var(--text-muted)] line-through">
              {renderInline(node.children, key)}
            </del>
          );
        case 'image':
          return (
            <LocalMarkdownImage
              key={key}
              baseFilePath={baseFilePath}
              src={node.src}
              alt={node.alt}
              source={source}
            />
          );
        case 'link': {
          const external = /^https?:|^mailto:/i.test(node.href);
          return (
            <button
              key={key}
              type="button"
              onClick={() => handleLinkClick(node.href)}
              className="inline-flex items-center gap-0.5 text-left text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 transition-colors duration-150 hover:text-[var(--accent-hover)]"
            >
              <span>{renderInline(node.children, key)}</span>
              {external && <ExternalLink className="size-3 shrink-0 opacity-75" />}
            </button>
          );
        }
      }
    });

  let headingCursor = 0;

  const renderBlocks = (list: MarkdownBlock[], prefix: string): ReactNode =>
    list.map((block, idx) => {
      const key = `${prefix}-${idx}`;
      switch (block.type) {
        case 'heading': {
          const id = headingIds[headingCursor] ?? `heading-${idx}`;
          headingCursor += 1;
          const inline = renderInline(parseInlineMarkdown(block.text), key);
          if (block.level === 1) {
            return (
              <h1
                key={key}
                id={`reader-h-${id}`}
                className="mb-3 mt-5 border-b border-[var(--border-hairline)] pb-1.5 text-[20px] font-bold tracking-[-0.02em] text-[var(--text-primary)] first:mt-0"
              >
                {inline}
              </h1>
            );
          }
          if (block.level === 2) {
            return (
              <h2
                key={key}
                id={`reader-h-${id}`}
                className="mb-2.5 mt-5 border-b border-[var(--border-hairline)] pb-1 text-[16px] font-semibold tracking-[-0.015em] text-[var(--text-primary)] first:mt-0"
              >
                {inline}
              </h2>
            );
          }
          if (block.level === 3) {
            return (
              <h3
                key={key}
                id={`reader-h-${id}`}
                className="mb-2 mt-4 text-[14px] font-semibold text-[var(--text-primary)]"
              >
                {inline}
              </h3>
            );
          }
          return (
            <h4
              key={key}
              id={`reader-h-${id}`}
              className="mb-1.5 mt-3 text-[13px] font-semibold text-[var(--text-secondary)]"
            >
              {inline}
            </h4>
          );
        }
        case 'code':
          return <CodeBlockView key={key} language={block.language} code={block.code} />;
        case 'hr':
          return <hr key={key} className="my-4 border-t border-[var(--border-hairline)]" />;
        case 'blockquote':
          return (
            <blockquote
              key={key}
              className="my-3 border-l-2 border-[var(--border-strong)] pl-3 text-[var(--text-secondary)]"
            >
              {renderBlocks(block.blocks, key)}
            </blockquote>
          );
        case 'table':
          return (
            <div key={key} className="my-3 overflow-x-auto rounded-lg border border-[var(--border-hairline)]">
              <table className="w-full border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]">
                    {block.headers.map((header, hIdx) => (
                      <th
                        key={hIdx}
                        className="px-3 py-1.5 font-semibold text-[var(--text-primary)]"
                      >
                        {renderInline(parseInlineMarkdown(header), `${key}-h-${hIdx}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr
                      key={rIdx}
                      className="border-b border-[var(--border-hairline)] last:border-b-0"
                    >
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="px-3 py-1.5 text-[var(--text-secondary)]">
                          {renderInline(parseInlineMarkdown(cell), `${key}-r-${rIdx}-${cIdx}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        case 'list': {
          const Tag = block.ordered ? 'ol' : 'ul';
          return (
            <Tag
              key={key}
              start={block.ordered ? block.start : undefined}
              className={`my-2 space-y-1 pl-5 text-[13px] leading-6 text-[var(--text-primary)] ${
                block.ordered ? 'list-decimal' : 'list-disc'
              }`}
            >
              {block.items.map((item, iIdx) => {
                const task = !block.ordered ? parseTaskListItem(item) : null;
                if (task) {
                  return (
                    <li key={iIdx} className="list-none -ml-5 flex items-start gap-2">
                      {task.checked ? (
                        <CheckSquare className="mt-1 size-3.5 shrink-0 text-[var(--sem-add)]" />
                      ) : (
                        <Square className="mt-1 size-3.5 shrink-0 text-[var(--text-muted)]" />
                      )}
                      <span className={task.checked ? 'text-[var(--text-muted)] line-through' : ''}>
                        {renderInline(parseInlineMarkdown(task.text), `${key}-li-${iIdx}`)}
                      </span>
                    </li>
                  );
                }
                return (
                  <li key={iIdx}>
                    {renderInline(parseInlineMarkdown(item), `${key}-li-${iIdx}`)}
                  </li>
                );
              })}
            </Tag>
          );
        }
        case 'paragraph':
          return (
            <p
              key={key}
              className="my-2.5 whitespace-pre-wrap text-[13px] leading-6 text-[var(--text-primary)]"
            >
              {renderInline(parseInlineMarkdown(block.text), key)}
            </p>
          );
      }
    });

  return (
    <div className="mx-auto max-w-[780px] px-6 py-5 select-text">
      {frontmatter.length > 0 && (
        <div className="mb-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-rail)] px-3 py-2 text-[12px]">
          <div className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">Метаданные</div>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
            {frontmatter.map((item, idx) => (
              <Fragment key={`${item.key}-${idx}`}>
                <dt className="font-mono-code text-[11px] text-[var(--text-muted)]">{item.key}</dt>
                <dd className="truncate text-[var(--text-secondary)]">{item.value}</dd>
              </Fragment>
            ))}
          </dl>
        </div>
      )}
      {renderBlocks(blocks, 'md')}
    </div>
  );
}
