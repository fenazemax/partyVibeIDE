import type { AgentEvent, DiffFileSummary, PartySessionSnapshot, PartyThread, RemoteWorktree } from '@partyvibe/shared';
export { sensitivePrompt } from '@partyvibe/shared';

export function remoteProjectKey(party: PartySessionSnapshot, wt: RemoteWorktree) {
  return JSON.stringify([party.serverUrl, party.user?.id, party.activeSpaceId, wt.ownerId, wt.projectKey]);
}

export function linkedPeers(party: PartySessionSnapshot | null, links: Record<string, string>, projectId: string) {
  if (!party?.user) return [];
  const space = party.spaces.find((item) => item.id === party.activeSpaceId);
  return space?.worktrees.filter((wt) => wt.ownerId !== party.user!.id && wt.projectKey &&
    links[remoteProjectKey(party, wt)] === projectId) ?? [];
}

// Advisory only: two edits to one file do not necessarily conflict.
export function overlappingFiles(local: DiffFileSummary[], peers: RemoteWorktree[]) {
  const paths = new Set(local.filter((file) => !file.isSecret).map((file) => file.path));
  const result = new Map<string, string[]>();
  for (const wt of peers) {
    if (!wt.isOnline || wt.visibility === 'private') continue;
    for (const file of wt.diffSummary) {
      if (!file.isSecret && paths.has(file.path)) {
        result.set(file.path, [...(result.get(file.path) ?? []), `${wt.ownerHandle} · ${wt.branch}`]);
      }
    }
  }
  return result;
}

export interface LiveDraft {
  thread: PartyThread;
  text: string;
}

export interface ThreadRef {
  worktreeId: string;
  threadId: string;
}

// A separate bucket lets upgraded clients show the older worktree history.
export const legacyThread = '@legacy';

export function threadEvents(events: AgentEvent[], id: string) {
  return events.filter((event) => (event.thread?.id ?? legacyThread) === id);
}

export function threadList(wt: RemoteWorktree, events: AgentEvent[], draft?: LiveDraft) {
  const threads = new Map<string, { id: string; agent: string; title: string }>();
  if (wt.visibility !== 'party') return [];
  const add = (thread?: PartyThread) => {
    const id = thread?.id ?? legacyThread;
    if (!threads.has(id)) threads.set(id, {
      id, agent: thread?.agentType ?? '', title: thread ? `Чат · ${id.slice(-5)}` : 'Предыдущие сообщения',
    });
    return threads.get(id)!;
  };
  if (draft) add(draft.thread);
  for (let i = events.length - 1; i >= 0; --i) {
    const event = events[i]!;
    const row = add(event.thread);
    if (event.thread && event.type === 'user_message') row.title = event.text.trim().slice(0, 60);
  }
  // The snapshot index lacks legacy conversations. Prefer actual activity whenever available.
  for (const thread of wt.threads ?? []) add(thread);
  return Array.from(threads.values());
}

export function sameRun(a: AgentEvent, b: AgentEvent) {
  return a.thread?.id === b.thread?.id && a.runId === b.runId;
}
