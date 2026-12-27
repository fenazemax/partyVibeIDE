import type { PartyThread } from '@partyvibe/shared';

export interface ThreadTarget {
  serverUrl: string;
  spaceId: string;
  ownerId: string;
  worktreeId: string;
  thread: PartyThread;
}

export interface OpenCodeSessionAction {
  action: 'resume' | 'rename' | 'fork' | 'archive' | 'restore';
  sessionId: string;
  chatId?: string;
  title?: string;
}

export interface BranchHealthInfo {
  bases: string[];
  base: string | null;
  remote: string | null;
  branch: string | null;
  ahead: number | null;
  behind: number | null;
  dirty: boolean | null;
  status: 'up-to-date' | 'ahead' | 'behind' | 'diverged' | 'unborn' | 'no-base' | 'invalid-base' | 'unavailable';
  fetch: 'skipped' | 'ok' | 'failed';
}
