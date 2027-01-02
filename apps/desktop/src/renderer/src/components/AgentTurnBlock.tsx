import { useEffect, useState } from 'react';
import { useTurnCollapseStore } from '../store/turnCollapseStore';
import {
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  File as FileIcon,
  FileArchive,
  FileCode,
  FileSpreadsheet,
  FileText,
  HelpCircle,
  MessageSquarePlus,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  Users,
  Workflow,
  Wrench,
  X,
} from 'lucide-react';
import {
  formatTokenCount,
  isSafeImageDataUrl,
  type AgentEvent,
  type SideComment,
} from '@partyvibe/shared';
import { ProviderIcon } from './ProviderIcon';
import {
  AgentMediaCard,
  type AgentMediaContext,
  type AgentMediaDescriptor,
} from './AgentMediaCard';
import { MediaLightboxModal, type LightboxMediaItem } from './MediaLightboxModal';
import {
  buildLocalAgentMediaUrl,
  buildLocalWorktreeMediaUrl,
  loadRemoteAgentMedia,
} from '../utils/agentMediaClient';
import { formatFileSize, getFileCategory, type FileCategory } from '../utils/imageAttachments';
import {
  isSafeMarkdownHref,
  parseInlineMarkdown,
  parseMarkdownBlocks,
  resolveMarkdownMediaTarget,
  type InlineNode,
  type MarkdownBlock,
} from '../utils/markdown';
import { getLanguageLabel, highlightLines } from '../utils/syntaxHighlight';

const QUICK_EMOJIS = ['🔥', '👀', '👍', '🐛'];

export interface AgentTurn {
  id: string;
  handoffMarker?: Extract<AgentEvent, { type: 'handoff_marker' }>;
  compactionMarker?: Extract<AgentEvent, { type: 'context_compaction' }>;
  userMessage?: Extract<AgentEvent, { type: 'user_message' }>;
  steps: Array<
    | { kind: 'thinking'; event: Extract<AgentEvent, { type: 'thinking' }> }
    | {
        kind: 'tool';
        event: Extract<AgentEvent, { type: 'tool_call' }>;
        result?: Extract<AgentEvent, { type: 'tool_result' }>;
      }
    | { kind: 'question_resolved'; event: Extract<AgentEvent, { type: 'question_resolved' }> }
  >;
  helperUpdates?: Array<Extract<AgentEvent, { type: 'helper_update' }>>;
  workflowUpdates?: Array<Extract<AgentEvent, { type: 'workflow_update' }>>;
  agentMedia?: Array<Extract<AgentEvent, { type: 'agent_media' }>>;
  assistantTexts: Extract<AgentEvent, { type: 'assistant_text' }>[];
  startedAt: number;
  endedAt: number;
}

export function describeToolStep(
  name: string,
  inputSummary: string,
): { icon: 'read' | 'search' | 'shell' | 'tool'; label: string; detail: string } {
  const lower = name.toLowerCase();
  const trimmed = inputSummary.trim();
  if (
    lower === 'read' ||
    lower === 'read_file' ||
    lower === 'view_file' ||
    lower === 'view_file_outline' ||
    lower === 'view_code_item' ||
    lower === 'cat'
  ) {
    const base = trimmed ? trimmed.split(/[\\/]/).pop() || trimmed : '';
    return { icon: 'read', label: 'Прочитано', detail: base };
  }
  if (
    lower === 'grep' ||
    lower === 'grep_search' ||
    lower === 'find_by_name' ||
    lower === 'glob' ||
    lower === 'search' ||
    lower === 'ripgrep' ||
    lower === 'list_dir'
  ) {
    return { icon: 'search', label: 'Ищет', detail: trimmed };
  }
  if (
    lower === 'shell' ||
    lower === 'run_command' ||
    lower === 'bash' ||
    lower === 'exec' ||
    lower === 'terminal'
  ) {
    return { icon: 'shell', label: '', detail: trimmed || name };
  }
  return { icon: 'tool', label: name, detail: trimmed };
}

export function groupEventsIntoTurns(events: AgentEvent[]): AgentTurn[] {
  const resultsByCallId = new Map<string, Extract<AgentEvent, { type: 'tool_result' }>>();
  for (const ev of events) {
    if (ev.type === 'tool_result') {
      resultsByCallId.set(`${ev.runId ?? ''}:${ev.callId}`, ev);
    }
  }

  const turns: AgentTurn[] = [];
  const byRun = new Map<string, AgentTurn>();
  let current: AgentTurn | null = null;

  const ensureTurn = (ts: number, fallbackId: string): AgentTurn => {
    if (!current) {
      current = {
        id: fallbackId,
        steps: [],
        assistantTexts: [],
        startedAt: ts,
        endedAt: ts,
      };
      turns.push(current);
    }
    return current;
  };

  for (const ev of events) {
    if (ev.type === 'handoff_marker') {
      turns.push({
        id: ev.id,
        handoffMarker: ev,
        steps: [],
        assistantTexts: [],
        startedAt: ev.ts,
        endedAt: ev.ts,
      });
      current = null;
      continue;
    }
    if (ev.type === 'context_compaction') {
      turns.push({
        id: ev.id,
        compactionMarker: ev,
        steps: [],
        assistantTexts: [],
        startedAt: ev.ts,
        endedAt: ev.ts,
      });
      current = null;
      continue;
    }
    // Late tool calls and partial history may arrive after the next prompt.
    if (ev.runId) current = byRun.get(ev.runId) ?? null;
    if (ev.type === 'user_message') {
      current = {
        id: ev.runId ? `${ev.runId}:${ev.id}` : ev.id,
        userMessage: ev,
        steps: [],
        assistantTexts: [],
        startedAt: ev.ts,
        endedAt: ev.ts,
      };
      if (ev.runId) byRun.set(ev.runId, current);
      turns.push(current);
      continue;
    }

    if (
      ev.type === 'status' ||
      ev.type === 'pty_chunk' ||
      ev.type === 'tool_result' ||
      ev.type === 'todo_list' ||
      ev.type === 'background_tasks' ||
      ev.type === 'question' ||
      ev.type === 'context_usage'
    ) {
      if (current && ev.ts > current.endedAt) current.endedAt = ev.ts;
      continue;
    }

    const turn = ensureTurn(ev.ts, ev.runId ? `${ev.runId}:${ev.id}` : ev.id);
    if (ev.runId) byRun.set(ev.runId, turn);
    if (ev.ts > turn.endedAt) turn.endedAt = ev.ts;

    if (ev.type === 'thinking') {
      turn.steps.push({ kind: 'thinking', event: ev });
    } else if (ev.type === 'tool_call') {
      turn.steps.push({
        kind: 'tool',
        event: ev,
        result: resultsByCallId.get(`${ev.runId ?? ''}:${ev.callId}`),
      });
    } else if (ev.type === 'question_resolved') {
      turn.steps.push({ kind: 'question_resolved', event: ev });
    } else if (ev.type === 'helper_update') {
      const list = turn.helperUpdates ?? [];
      const existingIdx = list.findIndex((h) => h.helperSessionId === ev.helperSessionId);
      if (existingIdx >= 0) {
        list[existingIdx] = ev;
      } else {
        list.push(ev);
      }
      turn.helperUpdates = list;
    } else if (ev.type === 'workflow_update') {
      const list = turn.workflowUpdates ?? [];
      const existingIdx = list.findIndex((w) => w.workflowRunId === ev.workflowRunId);
      if (existingIdx >= 0) {
        list[existingIdx] = ev;
      } else {
        list.push(ev);
      }
      turn.workflowUpdates = list;
    } else if (ev.type === 'agent_media') {
      const list = turn.agentMedia ?? [];
      if (!list.some((m) => m.mediaId === ev.mediaId && m.id === ev.id)) {
        list.push(ev);
      }
      turn.agentMedia = list;
    } else if (ev.type === 'assistant_text') {
      turn.assistantTexts.push(ev);
    }
  }

  return turns;
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec} с`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec > 0 ? `${min} мин ${sec} с` : `${min} мин`;
}

function pluralizeActions(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} действие`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} действия`;
  return `${n} действий`;
}

interface MarkdownRenderMediaOptions {
  mediaContext?: AgentMediaContext;
  onOpenMedia?: (mediaId: string) => void;
}

function collectMarkdownMediaFromInline(
  nodes: InlineNode[],
  worktreePath: string | undefined,
  out: AgentMediaDescriptor[],
  seen: Set<string>,
): void {
  for (const node of nodes) {
    if (node.type === 'image') {
      const target = resolveMarkdownMediaTarget(node.src, worktreePath);
      if (target) {
        const id = `md:${target.relPath}`;
        if (!seen.has(id)) {
          seen.add(id);
          const name = target.relPath.split('/').pop() || target.relPath;
          out.push({
            id,
            kind: target.kind,
            name,
            ...(node.alt ? { caption: node.alt } : {}),
            relPath: target.relPath,
          });
        }
      }
    } else if (node.type === 'strong' || node.type === 'em' || node.type === 'del' || node.type === 'link') {
      collectMarkdownMediaFromInline(node.children, worktreePath, out, seen);
    }
  }
}

function collectMarkdownMediaFromBlocks(
  blocks: MarkdownBlock[],
  worktreePath: string | undefined,
  out: AgentMediaDescriptor[],
  seen: Set<string>,
): void {
  for (const block of blocks) {
    if (block.type === 'paragraph' || block.type === 'heading') {
      collectMarkdownMediaFromInline(parseInlineMarkdown(block.text), worktreePath, out, seen);
    } else if (block.type === 'blockquote') {
      collectMarkdownMediaFromBlocks(block.blocks, worktreePath, out, seen);
    } else if (block.type === 'list') {
      for (const item of block.items) {
        collectMarkdownMediaFromInline(parseInlineMarkdown(item), worktreePath, out, seen);
      }
    } else if (block.type === 'table') {
      for (const h of block.headers) {
        collectMarkdownMediaFromInline(parseInlineMarkdown(h), worktreePath, out, seen);
      }
      for (const row of block.rows) {
        for (const cell of row) {
          collectMarkdownMediaFromInline(parseInlineMarkdown(cell), worktreePath, out, seen);
        }
      }
    }
  }
}

function renderInlineNodes(
  nodes: InlineNode[],
  onOpenLink?: (href: string) => void,
  keyPrefix = 'in',
  mediaOpts?: MarkdownRenderMediaOptions,
): React.ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case 'text':
        return node.text;
      case 'code':
        return (
          <code
            key={key}
            className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono-code text-[12.5px] text-[var(--text-primary)]"
          >
            {node.code}
          </code>
        );
      case 'strong':
        return (
          <strong key={key} className="font-semibold text-[var(--text-primary)]">
            {renderInlineNodes(node.children, onOpenLink, key, mediaOpts)}
          </strong>
        );
      case 'em':
        return (
          <em key={key} className="italic">
            {renderInlineNodes(node.children, onOpenLink, key, mediaOpts)}
          </em>
        );
      case 'del':
        return (
          <del key={key} className="line-through opacity-75">
            {renderInlineNodes(node.children, onOpenLink, key, mediaOpts)}
          </del>
        );
      case 'link':
        return (
          <a
            key={key}
            href={node.href}
            title={node.href}
            onClick={(e) => {
              e.preventDefault();
              onOpenLink?.(node.href);
            }}
            className="cursor-pointer text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 transition-colors hover:decoration-[var(--accent)]"
          >
            {renderInlineNodes(node.children, onOpenLink, key, mediaOpts)}
          </a>
        );
      case 'image': {
        const ctx = mediaOpts?.mediaContext;
        const canRenderMedia = Boolean(ctx?.localWorktreeId || ctx?.remoteWorktreeId);
        const target = canRenderMedia
          ? resolveMarkdownMediaTarget(node.src, ctx?.localWorktreePath)
          : null;
        if (target) {
          const id = `md:${target.relPath}`;
          const name = target.relPath.split('/').pop() || target.relPath;
          return (
            <span key={key} className="block">
              <AgentMediaCard
                media={{
                  id,
                  kind: target.kind,
                  name,
                  ...(node.alt ? { caption: node.alt } : {}),
                  relPath: target.relPath,
                }}
                context={ctx}
                onOpen={() => mediaOpts?.onOpenMedia?.(id)}
              />
            </span>
          );
        }
        if (isSafeMarkdownHref(node.src)) {
          return (
            <a
              key={key}
              href={node.src}
              title={node.src}
              onClick={(e) => {
                e.preventDefault();
                onOpenLink?.(node.src);
              }}
              className="cursor-pointer text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 transition-colors hover:decoration-[var(--accent)]"
            >
              {node.alt || node.src}
            </a>
          );
        }
        return node.alt || node.src;
      }
    }
  });
}

function CodeBlockPreview({ language, code }: { language: string | null; code: string }) {
  const [copied, setCopied] = useState(false);
  const lines = code.split('\n');
  const highlighted = highlightLines(lines, language);
  const label = getLanguageLabel(language) ?? language;

  const handleCopy = () => {
    void navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-rail)]">
      <div className="flex items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]/40 px-3 py-1 text-[11px] text-[var(--text-muted)]">
        <span className="font-mono-code">{label || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          title="Копировать код"
        >
          {copied ? <Check className="h-3 w-3 text-[var(--sem-add)]" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? 'Скопировано' : 'Копировать'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono-code text-[12.5px] leading-relaxed text-[var(--text-primary)]">
        <code>
          {highlighted.map((tokens, lineIdx) => (
            <div key={lineIdx} className="min-h-[1.25em]">
              {tokens.length === 0
                ? ' '
                : tokens.map((tok, tokIdx) =>
                    tok.className ? (
                      <span key={tokIdx} className={tok.className}>
                        {tok.text}
                      </span>
                    ) : (
                      <span key={tokIdx}>{tok.text}</span>
                    ),
                  )}
            </div>
          ))}
        </code>
      </pre>
    </div>
  );
}

const HEADING_CLASSES: Record<1 | 2 | 3 | 4 | 5 | 6, string> = {
  1: 'mt-3 text-[18px] font-semibold leading-snug text-[var(--text-primary)]',
  2: 'mt-2.5 text-[16px] font-semibold leading-snug text-[var(--text-primary)]',
  3: 'mt-2 text-[15px] font-semibold leading-snug text-[var(--text-primary)]',
  4: 'mt-1.5 text-[14px] font-semibold leading-snug text-[var(--text-primary)]',
  5: 'mt-1 text-[13.5px] font-semibold leading-snug text-[var(--text-secondary)]',
  6: 'mt-1 text-[13px] font-semibold leading-snug text-[var(--text-muted)]',
};

function renderMarkdownBlocks(
  blocks: MarkdownBlock[],
  onOpenLink?: (href: string) => void,
  keyPrefix = 'blk',
  mediaOpts?: MarkdownRenderMediaOptions,
): React.ReactNode[] {
  return blocks.map((block, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (block.type) {
      case 'heading': {
        const children = renderInlineNodes(parseInlineMarkdown(block.text), onOpenLink, key, mediaOpts);
        const cls = HEADING_CLASSES[block.level];
        if (block.level === 1) return <h1 key={key} className={cls}>{children}</h1>;
        if (block.level === 2) return <h2 key={key} className={cls}>{children}</h2>;
        if (block.level === 3) return <h3 key={key} className={cls}>{children}</h3>;
        if (block.level === 4) return <h4 key={key} className={cls}>{children}</h4>;
        if (block.level === 5) return <h5 key={key} className={cls}>{children}</h5>;
        return <h6 key={key} className={cls}>{children}</h6>;
      }
      case 'code':
        return <CodeBlockPreview key={key} language={block.language} code={block.code} />;
      case 'hr':
        return <hr key={key} className="my-2 border-[var(--border-hairline)]" />;
      case 'blockquote':
        return (
          <blockquote
            key={key}
            className="space-y-1.5 border-l-2 border-[var(--accent)]/60 bg-[var(--bg-elevated)]/30 py-1 pl-3 pr-2 text-[var(--text-secondary)]"
          >
            {renderMarkdownBlocks(block.blocks, onOpenLink, key, mediaOpts)}
          </blockquote>
        );
      case 'list': {
        const Tag = block.ordered ? 'ol' : 'ul';
        return (
          <Tag
            key={key}
            start={block.ordered ? block.start : undefined}
            className={`space-y-1 pl-5 ${block.ordered ? 'list-decimal' : 'list-disc'} marker:text-[var(--text-muted)]`}
          >
            {block.items.map((item, itemIdx) => (
              <li key={`${key}-li-${itemIdx}`} className="whitespace-pre-wrap pl-0.5">
                {renderInlineNodes(parseInlineMarkdown(item), onOpenLink, `${key}-li-${itemIdx}`, mediaOpts)}
              </li>
            ))}
          </Tag>
        );
      }
      case 'table':
        return (
          <div
            key={key}
            className="overflow-x-auto rounded-lg border border-[var(--border-hairline)]"
          >
            <table className="w-full border-collapse text-left text-[13px]">
              <thead className="bg-[var(--bg-elevated)]/60">
                <tr>
                  {block.headers.map((header, hIdx) => (
                    <th
                      key={`${key}-th-${hIdx}`}
                      className="border-b border-[var(--border-hairline)] px-3 py-1.5 font-semibold text-[var(--text-primary)]"
                    >
                      {renderInlineNodes(parseInlineMarkdown(header), onOpenLink, `${key}-th-${hIdx}`, mediaOpts)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rIdx) => (
                  <tr
                    key={`${key}-tr-${rIdx}`}
                    className="border-b border-[var(--border-hairline)]/60 last:border-b-0"
                  >
                    {block.headers.map((_, cIdx) => (
                      <td key={`${key}-td-${rIdx}-${cIdx}`} className="px-3 py-1.5 align-top">
                        {renderInlineNodes(
                          parseInlineMarkdown(row[cIdx] ?? ''),
                          onOpenLink,
                          `${key}-td-${rIdx}-${cIdx}`,
                          mediaOpts,
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case 'paragraph':
        return (
          <div key={key} className="whitespace-pre-wrap">
            {renderInlineNodes(parseInlineMarkdown(block.text), onOpenLink, key, mediaOpts)}
          </div>
        );
    }
  });
}

function MarkdownPreview({
  text,
  onOpenLink,
  mediaOpts,
}: {
  text: string;
  onOpenLink?: (href: string) => void;
  mediaOpts?: MarkdownRenderMediaOptions;
}) {
  const blocks = parseMarkdownBlocks(text);
  return (
    <div className="space-y-2 text-[14px] leading-[1.65] text-[var(--text-primary)]">
      {renderMarkdownBlocks(blocks, onOpenLink, 'blk', mediaOpts)}
    </div>
  );
}

interface AgentTurnBlockProps {
  threadId: string;
  turn: AgentTurn;
  isLiveTurn: boolean;
  isSpectator: boolean;
  comments: SideComment[];
  commentingAnchor: string | null;
  setCommentingAnchor: (id: string | null) => void;
  commentText: string;
  setCommentText: (text: string) => void;
  onSendSideComment: (anchorId: string, text: string, emoji?: string) => Promise<boolean>;
  onOpenLink?: (href: string) => void;
  onOpenHelperSession?: (helperSessionId: string) => void;
  onCloseHelperSession?: (helperSessionId: string) => void;
  onOpenWorkflowRun?: (workflowRunId: string) => void;
  onStopWorkflowRun?: (workflowRunId: string) => void;
  mediaContext?: AgentMediaContext;
}

export function AgentTurnBlock({
  threadId,
  turn,
  isLiveTurn,
  isSpectator,
  comments,
  commentingAnchor,
  setCommentingAnchor,
  commentText,
  setCommentText,
  onSendSideComment,
  onOpenLink,
  onOpenHelperSession,
  onCloseHelperSession,
  onOpenWorkflowRun,
  onStopWorkflowRun,
  mediaContext,
}: AgentTurnBlockProps) {
  const scopeKey = `${threadId}:${turn.id}`;
  const turnKey = `turn:${scopeKey}`;
  const collapseOverrides = useTurnCollapseStore((s) => s.overrides);
  const setCollapseExpanded = useTurnCollapseStore((s) => s.setExpanded);
  const savedTurnExpanded = collapseOverrides[turnKey];
  const expanded = savedTurnExpanded !== undefined ? savedTurnExpanded : isLiveTurn;
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);
  const [lightboxState, setLightboxState] = useState<{
    items: LightboxMediaItem[];
    initialIndex: number;
  } | null>(null);

  useEffect(() => {
    if (!isLiveTurn) return;
    const id = setInterval(() => setNowTs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isLiveTurn]);

  const toolSteps = turn.steps.filter((s) => s.kind === 'tool');
  const lastThinkingId = [...turn.steps].reverse().find((s) => s.kind === 'thinking')?.event.id;
  const durationMs = isLiveTurn
    ? Math.max(1000, nowTs - turn.startedAt)
    : Math.max(1000, turn.endedAt - turn.startedAt);
  const finalText = turn.assistantTexts
    .map((t) => t.delta)
    .join('')
    .trim();
  const agentMediaEvents = turn.agentMedia ?? [];
  const hasStepsOrLive = turn.steps.length > 0 || isLiveTurn;

  const openAgentMediaLightbox = (targetId: string) => {
    const descriptors: AgentMediaDescriptor[] = [];
    const seen = new Set<string>();
    if (finalText && (mediaContext?.localWorktreeId || mediaContext?.remoteWorktreeId)) {
      collectMarkdownMediaFromBlocks(
        parseMarkdownBlocks(finalText),
        mediaContext?.localWorktreePath,
        descriptors,
        seen,
      );
    }
    for (const ev of agentMediaEvents) {
      const id = `ev:${ev.mediaId}`;
      if (!seen.has(id)) {
        seen.add(id);
        descriptors.push({
          id,
          kind: ev.kind,
          name: ev.name,
          caption: ev.caption,
          sizeBytes: ev.sizeBytes,
          mediaId: ev.mediaId,
          relPath: ev.relPath,
          previewDataUrl: ev.previewDataUrl,
        });
      }
    }
    if (descriptors.length === 0) return;

    const isRemote = Boolean(mediaContext?.remoteWorktreeId);
    const items: LightboxMediaItem[] = descriptors.map((desc) => {
      if (isRemote && mediaContext?.remoteWorktreeId) {
        const remoteId = mediaContext.remoteWorktreeId;
        const ref = desc.mediaId ? { mediaId: desc.mediaId } : { relPath: desc.relPath };
        return {
          id: desc.id,
          kind: desc.kind,
          name: desc.name,
          caption: desc.caption,
          sizeBytes: desc.sizeBytes,
          previewSrc: desc.previewDataUrl,
          offline: mediaContext.remoteIsOnline === false,
          loadSrc: async () => {
            const loaded = await loadRemoteAgentMedia(remoteId, ref);
            return { src: loaded.url, name: loaded.name, sizeBytes: loaded.sizeBytes };
          },
        };
      }
      const localSrc = desc.mediaId
        ? buildLocalAgentMediaUrl(desc.mediaId)
        : mediaContext?.localWorktreeId && desc.relPath
          ? buildLocalWorktreeMediaUrl(mediaContext.localWorktreeId, desc.relPath)
          : undefined;
      return {
        id: desc.id,
        kind: desc.kind,
        name: desc.name,
        caption: desc.caption,
        sizeBytes: desc.sizeBytes,
        src: localSrc,
        previewSrc: desc.previewDataUrl,
        onOpenLocal: () => {
          void window.partyvibe
            .openAgentMedia(
              desc.mediaId
                ? { mediaId: desc.mediaId }
                : { worktreeId: mediaContext?.localWorktreeId, relPath: desc.relPath },
            )
            .catch(() => {});
        },
      };
    });

    const initialIndex = Math.max(
      0,
      items.findIndex((it) => it.id === targetId),
    );
    setLightboxState({ items, initialIndex });
  };

  const userAnchorId = turn.userMessage?.id ?? turn.id;
  const assistantAnchorId = turn.assistantTexts[0]?.messageId ?? `${turn.id}-ans`;
  const userComments = comments.filter((c) => c.anchorId === userAnchorId);
  const assistantComments = comments.filter((c) => c.anchorId === assistantAnchorId);

  const handleCopy = () => {
    if (!finalText) return;
    void navigator.clipboard.writeText(finalText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  if (turn.compactionMarker) {
    const marker = turn.compactionMarker;
    const tokenTransition =
      marker.preTokens !== undefined && marker.postTokens !== undefined
        ? `${formatTokenCount(marker.preTokens)} → ${formatTokenCount(marker.postTokens)} токенов`
        : marker.preTokens !== undefined
          ? `было ${formatTokenCount(marker.preTokens)} токенов`
          : marker.postTokens !== undefined
            ? `стало ${formatTokenCount(marker.postTokens)} токенов`
            : null;
    const triggerLabel = marker.trigger === 'manual' ? 'вручную' : 'авто';
    return (
      <div className="my-3 space-y-2">
        <div className="flex items-center gap-3 text-[12px] text-[var(--text-muted)]">
          <div className="h-px flex-1 bg-[var(--border-hairline)]" />
          <span className="shrink-0 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-rail)] px-2.5 py-0.5 font-medium text-[var(--text-secondary)]">
            Контекст скомпактизирован
            {tokenTransition ? ` · ${tokenTransition}` : ''}
            {` (${triggerLabel})`}
          </span>
          <div className="h-px flex-1 bg-[var(--border-hairline)]" />
        </div>
        {marker.summary && (
          <details className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-rail)]/60 px-3 py-1.5 text-[12px] text-[var(--text-secondary)]">
            <summary className="cursor-pointer select-none font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
              Сводка компактизации
            </summary>
            <div className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap text-[12px] leading-relaxed text-[var(--text-muted)]">
              {marker.summary}
            </div>
          </details>
        )}
      </div>
    );
  }

  if (turn.handoffMarker) {
    const marker = turn.handoffMarker;
    const modeLabel =
      marker.sourceMode === 'tui'
        ? 'TUI'
        : marker.sourceMode === 'pty'
          ? 'Терминала'
          : 'ChatUI';
    return (
      <div className="my-3 space-y-2">
        <div className="flex items-center gap-3 text-[12px] text-[var(--text-muted)]">
          <div className="h-px flex-1 bg-[var(--border-hairline)]" />
          <span className="shrink-0 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-rail)] px-2.5 py-0.5 font-medium text-[var(--text-secondary)]">
            Передано из {modeLabel} · {marker.sourceTitle}
          </span>
          <div className="h-px flex-1 bg-[var(--border-hairline)]" />
        </div>
        {marker.note && (() => {
          const lineCount = marker.note.split('\n').filter((l) => l.trim().length > 0).length;
          return (
            <details className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-rail)]/60 px-3 py-1.5 text-[12px] text-[var(--text-secondary)]">
              <summary className="flex cursor-pointer select-none items-center justify-between gap-2 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                <span>
                  Контекст из терминала
                  {lineCount > 0 && (
                    <span className="ml-1.5 font-normal text-[var(--text-muted)]">
                      · {lineCount} {lineCount === 1 ? 'строка' : lineCount < 5 ? 'строки' : 'строк'}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void navigator.clipboard?.writeText(marker.note ?? '').then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1400);
                    });
                  }}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-normal text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  title="Скопировать контекст из терминала"
                >
                  {copied ? <Check className="h-3 w-3 text-[var(--sem-add)]" /> : <Copy className="h-3 w-3" />}
                  <span>{copied ? 'Скопировано' : 'Копировать'}</span>
                </button>
              </summary>
              <pre className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap font-mono-code text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                {marker.note}
              </pre>
            </details>
          );
        })()}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* 1. User prompt bubble */}
      {turn.userMessage && (() => {
        const imageAttachments = (turn.userMessage.attachments ?? []).filter(isSafeImageDataUrl);
        const fileAttachments = turn.userMessage.fileAttachments ?? [];
        const renderFileIcon = (category: FileCategory) => {
          switch (category) {
            case 'code':
              return <FileCode className="h-4 w-4 shrink-0 text-[var(--accent)]" />;
            case 'pdf':
            case 'doc':
              return <FileText className="h-4 w-4 shrink-0 text-[var(--accent)]" />;
            case 'archive':
              return <FileArchive className="h-4 w-4 shrink-0 text-[var(--accent)]" />;
            case 'data':
              return <FileSpreadsheet className="h-4 w-4 shrink-0 text-[var(--accent)]" />;
            default:
              return <FileIcon className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />;
          }
        };
        return (
        <div className="group space-y-1">
          <div className="flex justify-end">
            <div className="max-w-[85%] space-y-2 rounded-xl bg-[var(--bg-elevated)] px-4 py-2.5 text-[14px] leading-relaxed text-[var(--text-primary)]">
              {imageAttachments.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {imageAttachments.map((src, idx) => (
                    <button
                      key={`${turn.userMessage!.id}-att-${idx}`}
                      type="button"
                      onClick={() =>
                        setLightboxState({
                          items: imageAttachments.map((imgSrc, imgIdx) => ({
                            id: `user-att-${imgIdx}`,
                            kind: 'image',
                            name: `Вложение ${imgIdx + 1}`,
                            src: imgSrc,
                          })),
                          initialIndex: idx,
                        })
                      }
                      className="group/img relative overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] transition-colors hover:border-[var(--accent)]"
                      title="Нажмите, чтобы увеличить"
                    >
                      <img
                        src={src}
                        alt={`Вложение ${idx + 1}`}
                        className="max-h-48 max-w-[240px] object-contain"
                      />
                    </button>
                  ))}
                </div>
              )}
              {fileAttachments.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {fileAttachments.map((file, idx) => {
                    const clickable = Boolean(file.filePath && !isSpectator);
                    const category = getFileCategory(file.name, file.mimeType);
                    return (
                      <button
                        key={`${turn.userMessage!.id}-file-${idx}`}
                        type="button"
                        disabled={!clickable}
                        onClick={() => {
                          if (file.filePath) {
                            void window.partyvibe.openAttachment(file.filePath).catch(() => {});
                          }
                        }}
                        title={
                          clickable
                            ? `Открыть ${file.name} (${formatFileSize(file.sizeBytes)})`
                            : `${file.name} (${formatFileSize(file.sizeBytes)})`
                        }
                        className={`inline-flex max-w-[260px] items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-left transition-colors ${
                          clickable
                            ? 'cursor-pointer hover:border-[var(--accent)] hover:bg-[var(--bg-hover)]'
                            : 'cursor-default opacity-90'
                        }`}
                      >
                        {renderFileIcon(category)}
                        <div className="min-w-0">
                          <div className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                            {file.name}
                          </div>
                          <div className="text-[11px] tabular text-[var(--text-muted)]">
                            {formatFileSize(file.sizeBytes)}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
              {turn.userMessage.text && (
                <div className="whitespace-pre-wrap">{turn.userMessage.text}</div>
              )}
            </div>
          </div>
          {userComments.length > 0 && (
            <div className="space-y-1 border-l border-[var(--border-strong)] pl-3">
              {userComments.map((c) => (
                <div
                  key={c.id}
                  className="flex items-baseline gap-2 text-[13px] text-[var(--text-secondary)]"
                >
                  <span className="font-medium" style={{ color: c.authorColor }}>
                    {c.authorHandle.split('#')[0]}
                  </span>
                  {c.emoji && <span>{c.emoji}</span>}
                  {c.text && <span className="text-[var(--text-primary)]">{c.text}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
        );
      })()}

      {/* 2. Collapsible Work Summary Block (Orca-style) */}
      {hasStepsOrLive && (
        <div className="space-y-2">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setCollapseExpanded(turnKey, !expanded)}
            className="inline-flex items-center gap-1.5 text-[13px] text-[var(--text-secondary)] transition-colors duration-150 hover:text-[var(--text-primary)]"
          >
            {isLiveTurn && <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />}
            <span>
              {isLiveTurn ? 'Работает' : 'Работал'} {formatDuration(durationMs)}
              {toolSteps.length > 0 && ` · ${pluralizeActions(toolSteps.length)}`}
            </span>
            {turn.steps.length > 0 &&
              (expanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              ))}
          </button>

          {expanded && turn.steps.length > 0 && (
            <div className="ml-1.5 space-y-1 border-l border-[var(--border-hairline)] pl-4">
              {turn.steps.map((step) => {
                if (step.kind === 'thinking') {
                  const preview = step.event.delta
                    .split(/\r?\n/)
                    .map((line) => line.trim())
                    .find(Boolean)
                    ?.slice(0, 90);
                  const autoOpen = isLiveTurn && step.event.id === lastThinkingId;
                  const thinkingKey = `thinking:${scopeKey}:${step.event.id}`;
                  const savedThinking = collapseOverrides[thinkingKey];
                  const thinkingOpen = savedThinking !== undefined ? savedThinking : autoOpen;
                  return (
                    <div
                      key={step.event.id}
                      className="text-[13px] text-[var(--text-secondary)]"
                    >
                      <button
                        type="button"
                        aria-expanded={thinkingOpen}
                        onClick={() => setCollapseExpanded(thinkingKey, !thinkingOpen)}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <Brain className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]/80" />
                        <span className="shrink-0 font-medium">Рассуждения</span>
                        {preview && (
                          <span className="min-w-0 truncate italic text-[12px] text-[var(--text-muted)]">
                            · {preview}
                          </span>
                        )}
                      </button>
                      {thinkingOpen && (
                        <div className="mt-1.5 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-rail)]/80 p-3 text-[12.5px] italic leading-relaxed text-[var(--text-secondary)]">
                          {step.event.delta}
                        </div>
                      )}
                    </div>
                  );
                }

                if (step.kind === 'question_resolved') {
                  const qev = step.event;
                  const statusLabel =
                    qev.answerSummary ??
                    (qev.status === 'approved_always'
                      ? 'Разрешено всегда'
                      : qev.status === 'approved'
                        ? 'Разрешено'
                        : qev.status === 'rejected'
                          ? 'Отклонено'
                          : qev.status === 'cancelled'
                            ? 'Отменено'
                            : 'Отвечено');
                  return (
                    <div
                      key={qev.id}
                      className="flex items-center gap-2 rounded-md px-1.5 py-1 text-[12.5px] text-[var(--text-secondary)]"
                    >
                      {qev.kind === 'permission' ? (
                        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                      ) : (
                        <HelpCircle className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                      )}
                      <span className="truncate">
                        {qev.question ? `${qev.question} → ` : ''}
                        <span className="font-medium text-[var(--text-primary)]">{statusLabel}</span>
                      </span>
                    </div>
                  );
                }

                const { event: ev, result } = step;
                const desc = describeToolStep(ev.name, ev.inputSummary);
                const hasOutput = Boolean(result?.outputSnippet?.trim());
                const toolKey = `tool:${scopeKey}:${ev.id}`;
                const toolOpen = collapseOverrides[toolKey] ?? false;

                return (
                  <div key={ev.id} className="text-[13px]">
                    <button
                      type="button"
                      aria-expanded={hasOutput ? toolOpen : undefined}
                      onClick={() => {
                        if (hasOutput) setCollapseExpanded(toolKey, !toolOpen);
                      }}
                      className={`flex w-full items-center justify-between gap-3 rounded-md px-1.5 py-1 text-left transition-colors duration-150 ${
                        hasOutput ? 'cursor-pointer hover:bg-[var(--bg-hover)]' : 'cursor-default'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2" title={ev.inputSummary || ev.name}>
                        {ev.status === 'running' ? (
                          <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                        ) : ev.status === 'error' ? (
                          <X className="h-3.5 w-3.5 shrink-0 text-[var(--sem-del)]" />
                        ) : desc.icon === 'read' ? (
                          <Eye className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        ) : desc.icon === 'search' ? (
                          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        ) : desc.icon === 'shell' ? (
                          <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        ) : (
                          <Wrench className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        )}
                        {desc.label && (
                          <span className="shrink-0 text-[13px] font-medium text-[var(--text-primary)]">
                            {desc.label}
                          </span>
                        )}
                        {desc.detail && (
                          <span className="min-w-0 truncate font-mono-code text-[12.5px] text-[var(--text-secondary)]">
                            {desc.detail}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2 tabular text-[13px] text-[var(--text-muted)]">
                        {result?.exitCode !== undefined ? (
                          <span
                            className={
                              result.exitCode === 0
                                ? 'text-[var(--text-muted)]'
                                : 'font-medium text-[var(--sem-del)]'
                            }
                          >
                            код {result.exitCode}
                          </span>
                        ) : ev.status === 'done' ? (
                          <Check className="h-3.5 w-3.5 text-[var(--sem-add)]" />
                        ) : null}
                      </div>
                    </button>
                    {hasOutput && toolOpen && (
                      <pre className="mt-1.5 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-rail)] p-3 font-mono-code text-[13px] leading-relaxed text-[var(--text-secondary)]">
                        {result!.outputSnippet}
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 2b. Helper (Напарник) pill-cards */}
      {turn.helperUpdates && turn.helperUpdates.length > 0 && (
        <div className="space-y-1.5">
          {turn.helperUpdates.map((hlp) => {
            const isHelperRunning = hlp.status === 'running';
            const isHelperDone = hlp.status === 'completed';
            const isHelperFailed = hlp.status === 'failed';
            const isHelperClosed = hlp.status === 'closed';
            const statusText = isHelperRunning
              ? 'работает'
              : isHelperDone
                ? 'завершён'
                : isHelperFailed
                  ? 'ошибка'
                  : hlp.status === 'blocked'
                    ? 'заблокирован'
                    : 'закрыт';
            const canOpen = !isHelperClosed && Boolean(onOpenHelperSession);
            return (
              <div
                key={hlp.helperSessionId}
                className="space-y-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-rail)]/55 px-2.5 py-2 text-[12.5px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {isHelperRunning ? (
                      <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                    ) : isHelperDone ? (
                      <Check className="h-3.5 w-3.5 shrink-0 text-[var(--sem-add)]" />
                    ) : isHelperFailed ? (
                      <X className="h-3.5 w-3.5 shrink-0 text-[var(--sem-del)]" />
                    ) : (
                      <Users className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    )}
                    <button
                      type="button"
                      disabled={!canOpen}
                      onClick={() => canOpen && onOpenHelperSession?.(hlp.helperSessionId)}
                      className={`truncate font-medium underline-offset-2 ${
                        canOpen
                          ? 'cursor-pointer text-[var(--text-primary)] underline decoration-[var(--border-strong)] hover:decoration-[var(--accent)]'
                          : 'cursor-default text-[var(--text-secondary)]'
                      }`}
                      title={canOpen ? `Открыть тред напарника: ${hlp.title}` : hlp.title}
                    >
                      {hlp.title}
                    </button>
                    <span className="shrink-0 text-[11.5px] text-[var(--text-muted)]">
                      {statusText}
                      {hlp.durationMs ? ` · ${formatDuration(hlp.durationMs)}` : ''}
                    </span>
                  </div>
                  {!isSpectator && !isHelperClosed && onCloseHelperSession && (
                    <button
                      type="button"
                      onClick={() => onCloseHelperSession(hlp.helperSessionId)}
                      className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
                      title="Остановить и закрыть напарника"
                    >
                      Закрыть
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 border-l border-[var(--border-strong)] pl-2.5">
                  <button
                    type="button"
                    disabled={!canOpen}
                    onClick={() => canOpen && onOpenHelperSession?.(hlp.helperSessionId)}
                    className={`inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-0.5 text-[12px] text-[var(--text-primary)] transition-colors ${
                      canOpen ? 'cursor-pointer hover:border-[var(--accent)]' : 'cursor-default opacity-75'
                    }`}
                  >
                    <Users className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    <span className="truncate">{hlp.title}</span>
                    <ProviderIcon provider={hlp.agentType} className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    {hlp.model && (
                      <span className="truncate font-mono-code text-[11px] text-[var(--text-muted)]" title={hlp.model}>
                        · {hlp.model}
                      </span>
                    )}
                  </button>
                  {hlp.summary && (
                    <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--text-secondary)]" title={hlp.summary}>
                      {hlp.summary}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 2c. Workflow run status cards */}
      {turn.workflowUpdates && turn.workflowUpdates.length > 0 && (
        <div className="space-y-1.5">
          {turn.workflowUpdates.map((wf) => {
            const isWfRunning = wf.status === 'running' || wf.status === 'queued';
            const isWfDone = wf.status === 'done';
            const isWfFailed = wf.status === 'failed';
            const statusText =
              wf.status === 'queued'
                ? 'в очереди'
                : wf.status === 'running'
                  ? 'выполняется'
                  : wf.status === 'done'
                    ? 'завершён'
                    : wf.status === 'failed'
                      ? 'ошибка'
                      : wf.status === 'interrupted'
                        ? 'прерван'
                        : 'остановлен';
            const canInspect = !isSpectator && Boolean(onOpenWorkflowRun);
            return (
              <div
                key={wf.workflowRunId}
                className="space-y-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-rail)]/60 px-3 py-2 text-[12px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {isWfRunning ? (
                      <RefreshCw className="size-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                    ) : isWfDone ? (
                      <Check className="size-3.5 shrink-0 text-[var(--sem-add)]" />
                    ) : isWfFailed ? (
                      <X className="size-3.5 shrink-0 text-[var(--sem-del)]" />
                    ) : (
                      <Workflow className="size-3.5 shrink-0 text-[var(--text-muted)]" />
                    )}
                    <button
                      type="button"
                      disabled={!canInspect}
                      onClick={() => canInspect && onOpenWorkflowRun?.(wf.workflowRunId)}
                      className={`truncate font-mono-code font-medium underline-offset-2 ${
                        canInspect
                          ? 'cursor-pointer text-[var(--text-primary)] underline decoration-[var(--border-strong)] hover:decoration-[var(--accent)]'
                          : 'cursor-default text-[var(--text-secondary)]'
                      }`}
                    >
                      {wf.workflowName}
                    </button>
                    <span className="shrink-0 text-[11px] text-[var(--text-muted)] tabular">
                      {statusText}
                      {wf.phase ? ` · ${wf.phase}` : ''}
                      {wf.stepsTotal > 0 ? ` · шаги ${wf.stepsDone}/${wf.stepsTotal}` : ''}
                      {wf.durationMs ? ` · ${formatDuration(wf.durationMs)}` : ''}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {canInspect && (
                      <button
                        type="button"
                        onClick={() => onOpenWorkflowRun?.(wf.workflowRunId)}
                        className="rounded px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        Подробнее
                      </button>
                    )}
                    {!isSpectator && isWfRunning && onStopWorkflowRun && (
                      <button
                        type="button"
                        onClick={() => onStopWorkflowRun(wf.workflowRunId)}
                        className="rounded px-1.5 py-0.5 text-[11px] text-[var(--sem-del)] transition-colors duration-150 hover:bg-[var(--bg-hover)]"
                        title="Остановить workflow и все подтреды"
                      >
                        Стоп
                      </button>
                    )}
                  </div>
                </div>
                {wf.error && (
                  <div className="truncate text-[12px] text-[var(--sem-del)]" title={wf.error}>
                    {wf.error}
                  </div>
                )}
                {!wf.error && wf.summary && (
                  <div className="truncate text-[12px] text-[var(--text-secondary)]" title={wf.summary}>
                    {wf.summary}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 3. Final Assistant Answer & Agent Media — ALWAYS rendered AFTER all tool steps */}
      {(finalText || agentMediaEvents.length > 0) && (
        <div className="group space-y-2">
          {finalText && (
            <MarkdownPreview
              text={finalText}
              onOpenLink={onOpenLink}
              mediaOpts={{
                mediaContext,
                onOpenMedia: openAgentMediaLightbox,
              }}
            />
          )}

          {agentMediaEvents.length > 0 && (
            <div className="flex flex-wrap gap-3">
              {agentMediaEvents.map((ev) => {
                const id = `ev:${ev.mediaId}`;
                return (
                  <AgentMediaCard
                    key={`${ev.id}-${ev.mediaId}`}
                    media={{
                      id,
                      kind: ev.kind,
                      name: ev.name,
                      caption: ev.caption,
                      sizeBytes: ev.sizeBytes,
                      mediaId: ev.mediaId,
                      relPath: ev.relPath,
                      previewDataUrl: ev.previewDataUrl,
                    }}
                    context={mediaContext}
                    onOpen={() => openAgentMediaLightbox(id)}
                  />
                );
              })}
            </div>
          )}

          <div className="flex items-center gap-2 pt-0.5">
            {finalText && (
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                title="Копировать ответ"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[var(--sem-add)]" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? 'Скопировано' : 'Копировать'}</span>
              </button>
            )}

            {isSpectator && (
              <div className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                {QUICK_EMOJIS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => void onSendSideComment(assistantAnchorId, '', em)}
                    className="rounded px-1.5 py-0.5 text-[13px] hover:bg-[var(--bg-elevated)]"
                  >
                    {em}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setCommentingAnchor(
                      commentingAnchor === assistantAnchorId ? null : assistantAnchorId,
                    )
                  }
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[13px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  Коммент
                </button>
              </div>
            )}
          </div>

          {assistantComments.length > 0 && (
            <div className="space-y-1 border-l border-[var(--border-strong)] pl-3">
              {assistantComments.map((c) => (
                <div
                  key={c.id}
                  className="flex items-baseline gap-2 text-[13px] text-[var(--text-secondary)]"
                >
                  <span className="font-medium" style={{ color: c.authorColor }}>
                    {c.authorHandle.split('#')[0]}
                  </span>
                  {c.emoji && <span>{c.emoji}</span>}
                  {c.text && <span className="text-[var(--text-primary)]">{c.text}</span>}
                </div>
              ))}
            </div>
          )}

          {commentingAnchor === assistantAnchorId && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!commentText.trim()) return;
                void onSendSideComment(assistantAnchorId, commentText.trim()).then((sent) => {
                  if (!sent) return;
                  setCommentText('');
                  setCommentingAnchor(null);
                });
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                placeholder="Заметка для друга (агент не увидит)..."
                autoFocus
                className="min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                Отправить
              </button>
            </form>
          )}
        </div>
      )}
      {lightboxState && (
        <MediaLightboxModal
          items={lightboxState.items}
          initialIndex={lightboxState.initialIndex}
          onClose={() => setLightboxState(null)}
        />
      )}
    </div>
  );
}
