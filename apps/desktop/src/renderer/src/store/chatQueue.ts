import type { AgentType, PromptDelivery, PromptImageAttachment } from '@partyvibe/shared';
import type { ThreadTarget } from '../../../preload/collaboration';

export type BusySendMode = 'queue' | 'steer' | 'ask';

export const BUSY_SEND_MODE_KEY = 'partyvibe:busySendMode';
export const MAX_PROMPT_QUEUE = 20;

export interface QueuedPromptItem {
  id: string;
  chatId: string;
  worktreeId: string;
  cwd: string;
  prompt: string;
  attachments?: PromptImageAttachment[];
  privateTurn: boolean;
  // No audience means local-only, even if the chat is later published.
  audience?: { target: ThreadTarget; version: number };
  agentType: AgentType;
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh';
  delivery: PromptDelivery;
  status: 'queued' | 'sending';
  inboxId?: string;
  createdAt: number;
}

export type QueuePauseReason = 'stopped' | 'error';

export function parseBusySendMode(raw: unknown): BusySendMode {
  if (raw === 'queue' || raw === 'steer' || raw === 'ask') return raw;
  return 'queue';
}

export function loadBusySendMode(storage: Pick<Storage, 'getItem'> | null | undefined = globalThis.localStorage): BusySendMode {
  try {
    return parseBusySendMode(storage?.getItem(BUSY_SEND_MODE_KEY));
  } catch {
    return 'queue';
  }
}

export function saveBusySendMode(
  mode: BusySendMode,
  storage: Pick<Storage, 'setItem'> | null | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(BUSY_SEND_MODE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

export function enqueuePromptItem(
  queue: readonly QueuedPromptItem[],
  item: QueuedPromptItem,
  limit = MAX_PROMPT_QUEUE,
): { ok: true; queue: QueuedPromptItem[] } | { ok: false; reason: 'limit'; queue: QueuedPromptItem[] } {
  if (queue.length >= limit) {
    return { ok: false, reason: 'limit', queue: [...queue] };
  }
  return { ok: true, queue: [...queue, item] };
}

export function removeQueuedPromptItem(
  queue: readonly QueuedPromptItem[],
  itemId: string,
): { removed: QueuedPromptItem | null; queue: QueuedPromptItem[] } {
  const idx = queue.findIndex((item) => item.id === itemId);
  if (idx < 0) return { removed: null, queue: [...queue] };
  const removed = queue[idx]!;
  return { removed, queue: [...queue.slice(0, idx), ...queue.slice(idx + 1)] };
}

export function updateQueuedItemDelivery(
  queue: readonly QueuedPromptItem[],
  itemId: string,
  delivery: PromptDelivery,
): QueuedPromptItem[] {
  return queue.map((item) => (item.id === itemId ? { ...item, delivery } : item));
}

export function shiftNextLocalQueuedItem(
  queue: readonly QueuedPromptItem[],
): { next: QueuedPromptItem | null; rest: QueuedPromptItem[] } {
  const idx = queue.findIndex((item) => !item.inboxId && item.status === 'queued');
  if (idx < 0) return { next: null, rest: [...queue] };
  return {
    next: queue[idx]!,
    rest: [...queue.slice(0, idx), ...queue.slice(idx + 1)],
  };
}
