import { useEffect, useRef } from 'react';
import { Eye, Pencil, Pin, PinOff, X } from 'lucide-react';
import type { AgentEvent, RemoteWorktree } from '@partyvibe/shared';
import type { ThreadTarget } from '../../../preload/collaboration';
import { useAdeStore } from '../store/adeStore';
import { threadEvents, threadList, type LiveDraft } from '../store/threads';
import { FLAT_TOOLBAR_SELECT, flatToolbarButton } from '../utils/flatControls';

// Clear the old audience on navigation, privacy changes or submission. Never queue drafts offline.
export function useLiveDraft(target: ThreadTarget | undefined, text: string) {
  const key = target && text ? JSON.stringify(target) : '';
  const targetRef = useRef(target);
  targetRef.current = target;
  const latest = useRef(text);
  useEffect(() => { latest.current = text; }, [text]);
  useEffect(() => {
    const activeTarget = targetRef.current;
    if (!key || !activeTarget) return;
    let sent = '';
    let lastSent = 0;
    // Throttle continuously typed input and refresh the receiver's expiry while idle.
    const timer = window.setInterval(() => {
      if (latest.current === sent && Date.now() - lastSent < 5000) return;
      lastSent = Date.now();
      sent = latest.current;
      void window.partyvibe.partyDraft(activeTarget, sent).catch(() => {});
    }, 180);
    return () => {
      window.clearInterval(timer);
      if (sent) void window.partyvibe.partyDraft(activeTarget, '').catch(() => {});
    };
  }, [key]);
}

export function DraftPreview({ draft }: { draft: LiveDraft }) {
  return (
    <div className="rounded-lg border border-dashed border-[var(--accent)]/60 bg-[var(--accent)]/5 px-3 py-2">
      <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--accent)]">
        <Pencil className="size-3" /> Печатает · ещё не отправлено агенту
      </div>
      <div className="mt-1 max-h-32 overflow-y-auto text-[14px] whitespace-pre-wrap [overflow-wrap:anywhere]">
        {draft.text}
      </div>
    </div>
  );
}

export function FriendThreads({ wt }: { wt: RemoteWorktree }) {
  const { draftsByWorktree, chatEventsByWorktree, activeRemoteWorktree, remoteThreadId, selectRemoteWorktree } = useAdeStore();
  const draft = draftsByWorktree[wt.id];
  const threads = threadList(wt, chatEventsByWorktree[wt.id] ?? [], draft);
  if (!threads.length) return null;
  return (
    <div className="ml-3 max-h-40 overflow-y-auto border-l border-[var(--border-hairline)] pl-1.5">
      {threads.map((row) => {
        const composing = row.id === draft?.thread.id;
        const active = activeRemoteWorktree?.id === wt.id && (remoteThreadId ?? threads[0]?.id) === row.id;
        return (
          <button type="button" key={row.id} onClick={() => void selectRemoteWorktree(wt, row.id)}
            aria-pressed={active} title={composing ? 'Печатает промпт' : row.title}
            className={`flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[12px] hover:bg-[var(--bg-hover)] ${
              active || composing ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'}`}>
            {composing && <Pencil className="size-3 shrink-0" />}
            <span className="truncate">{row.agent && `${row.agent} · `}{composing ? 'Печатает…' : row.title}</span>
          </button>
        );
      })}
    </div>
  );
}

export function ThreadPicker({ wt, rows, current }: {
  wt: RemoteWorktree; rows: ReturnType<typeof threadList>; current: string;
}) {
  const { pinnedThread, pinThread, selectRemoteWorktree, remoteThreadId } = useAdeStore();
  const pinned = pinnedThread?.worktreeId === wt.id && pinnedThread.threadId === current;
  if (!rows.length && !remoteThreadId) return null;
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-hairline)] px-4 py-1.5 text-[12px]">
      <select aria-label="Сессия друга" value={remoteThreadId ?? ''}
        onChange={(e) => void selectRemoteWorktree(wt, e.target.value || undefined)}
        className={`min-w-0 flex-1 truncate ${FLAT_TOOLBAR_SELECT}`}>
        <option value="">Следить за активной{rows.length ? ` · ${rows[0]?.agent} ${rows[0]?.title}` : ''}</option>
        {remoteThreadId && !rows.some((row) => row.id === remoteThreadId) &&
          <option value={remoteThreadId}>Ожидание событий выбранного чата</option>}
        {rows.map((row) => <option key={row.id} value={row.id}>{row.agent} {row.title}</option>)}
      </select>
      <button type="button" aria-pressed={pinned}
        onClick={() => pinThread(pinned ? null : { worktreeId: wt.id, threadId: current })}
        className={`shrink-0 ${flatToolbarButton(pinned)}`}>
        {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
        {pinned ? 'Открепить' : 'Закрепить в Пати'}
      </button>
    </div>
  );
}

function activityText(event: AgentEvent) {
  switch (event.type) {
    case 'user_message': return event.text;
    case 'assistant_text': return event.delta;
    case 'tool_call': return `${event.name} · ${event.inputSummary}`;
    case 'tool_result': return event.outputSnippet;
    case 'agent_media': return `[${event.kind === 'video' ? 'Видео' : 'Изображение'}] ${event.caption || event.name}`;
    case 'context_compaction': return 'Контекст скомпактизирован';
    default: return '';
  }
}

export function PinnedActivity() {
  const { pinnedThread, pinThread, party, chatEventsByWorktree, draftsByWorktree, selectRemoteWorktree } = useAdeStore();
  const wt = party?.spaces.find((sp) => sp.id === party.activeSpaceId)
    ?.worktrees.find((item) => item.id === pinnedThread?.worktreeId && item.visibility === 'party');
  if (!wt || !pinnedThread) return null;
  const id = pinnedThread.threadId;
  const draft = draftsByWorktree[wt.id];
  const events = threadEvents(chatEventsByWorktree[wt.id] ?? [], id);
  const recent = events.filter((event) => activityText(event)).slice(-4);
  return (
    <section className="max-h-[50%] shrink-0 space-y-2 overflow-y-auto border-b border-[var(--border-strong)] bg-[var(--bg-rail)] p-3 text-[12px]">
      <div className="flex items-center gap-2 font-medium">
        <Pin className="size-3 shrink-0 text-[var(--accent)]" />
        <button type="button" className="min-w-0 flex-1 truncate text-left hover:text-[var(--accent)]"
          onClick={() => void selectRemoteWorktree(wt, id)}>
          {wt.ownerHandle} · {wt.projectName} / {wt.branch}
        </button>
        <button type="button" aria-label="Открепить сессию" onClick={() => pinThread(null)}><X className="size-4" /></button>
      </div>
      {!wt.isOnline && <p className="text-[var(--text-muted)]">Офлайн · последние события</p>}
      {draft?.thread.id === id && <DraftPreview draft={draft} />}
      {recent.map((event) => (
        <div key={`${event.runId}:${event.id}`} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
          <span className="text-[var(--text-muted)]">
            {event.type === 'user_message' ? 'Промпт' : event.thread?.agentType ?? 'Агент'} · </span>
          {activityText(event).slice(-360)}
        </div>
      ))}
      {!recent.length && draft?.thread.id !== id && (
        <p className="flex items-center gap-1 text-[var(--text-muted)]"><Eye className="size-3" /> Ожидание событий сессии</p>
      )}
    </section>
  );
}
