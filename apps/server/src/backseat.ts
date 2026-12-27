import crypto from 'node:crypto';
import type {
  PromptSuggestion,
  QuestionOptionVote,
  WorktreeVisibility,
} from '@partyvibe/shared';

export const MAX_PROMPT_SUGGESTIONS_PER_WORKTREE = 5;
export const MAX_PROMPT_SUGGESTION_LENGTH = 1000;

export interface BackseatActor {
  id: string;
  handle: string;
  avatarColor: string;
}

export type BackseatResult<T> = { ok: true; data: T } | { ok: false; error: string };

export class BackseatManager {
  private readonly suggestionsByWorktree = new Map<string, PromptSuggestion[]>();
  private readonly votesByQuestion = new Map<string, QuestionOptionVote[]>();
  private readonly now: () => number;

  constructor(options?: { now?: () => number }) {
    this.now = options?.now ?? (() => Date.now());
  }

  getSuggestions(worktreeId: string): PromptSuggestion[] {
    return (this.suggestionsByWorktree.get(worktreeId) ?? []).map((s) => ({ ...s }));
  }

  getQuestionVotes(worktreeId: string, requestId: string): QuestionOptionVote[] {
    return (this.votesByQuestion.get(`${worktreeId}::${requestId}`) ?? []).map((v) => ({ ...v }));
  }

  suggest(params: {
    worktreeId: string;
    visibility: WorktreeVisibility;
    author: BackseatActor;
    text: string;
  }): BackseatResult<PromptSuggestion[]> {
    if (params.visibility !== 'party') {
      return { ok: false, error: 'Предложения промптов недоступны в этом режиме видимости.' };
    }
    const clean = params.text.trim().slice(0, MAX_PROMPT_SUGGESTION_LENGTH);
    if (!clean) {
      return { ok: false, error: 'Текст предложения не может быть пустым.' };
    }

    const current = this.suggestionsByWorktree.get(params.worktreeId) ?? [];
    // Anti-spam: at most 1 active suggestion per spectator (new replaces previous)
    const filtered = current.filter((s) => s.authorId !== params.author.id);
    const suggestion: PromptSuggestion = {
      id: `sug_${crypto.randomBytes(6).toString('hex')}`,
      worktreeId: params.worktreeId,
      authorId: params.author.id,
      authorHandle: params.author.handle,
      authorColor: params.author.avatarColor,
      text: clean,
      createdAt: this.now(),
    };
    filtered.push(suggestion);
    const bounded = filtered.slice(-MAX_PROMPT_SUGGESTIONS_PER_WORKTREE);
    this.suggestionsByWorktree.set(params.worktreeId, bounded);
    return { ok: true, data: bounded.map((s) => ({ ...s })) };
  }

  dismiss(params: {
    worktreeId: string;
    suggestionId: string;
    actorUserId: string;
    worktreeOwnerId: string;
  }): BackseatResult<PromptSuggestion[]> {
    const current = this.suggestionsByWorktree.get(params.worktreeId) ?? [];
    const target = current.find((s) => s.id === params.suggestionId);
    if (!target) {
      return { ok: true, data: current.map((s) => ({ ...s })) };
    }
    if (params.actorUserId !== params.worktreeOwnerId && params.actorUserId !== target.authorId) {
      return { ok: false, error: 'Отклонить предложение может только владелец worktree или его автор.' };
    }
    const next = current.filter((s) => s.id !== params.suggestionId);
    if (next.length === 0) {
      this.suggestionsByWorktree.delete(params.worktreeId);
    } else {
      this.suggestionsByWorktree.set(params.worktreeId, next);
    }
    return { ok: true, data: next.map((s) => ({ ...s })) };
  }

  vote(params: {
    worktreeId: string;
    visibility: WorktreeVisibility;
    requestId: string;
    fieldKey: string;
    optionValue: string;
    multiple?: boolean;
    actor: BackseatActor;
  }): BackseatResult<QuestionOptionVote[]> {
    if (params.visibility !== 'party') {
      return { ok: false, error: 'Голосование недоступно в режиме «Только Diff».' };
    }
    const key = `${params.worktreeId}::${params.requestId}`;
    const current = [...(this.votesByQuestion.get(key) ?? [])];
    const existingIdx = current.findIndex(
      (v) =>
        v.userId === params.actor.id &&
        v.fieldKey === params.fieldKey &&
        v.optionValue === params.optionValue,
    );

    if (params.multiple) {
      if (existingIdx >= 0) {
        current.splice(existingIdx, 1);
      } else {
        current.push({
          userId: params.actor.id,
          handle: params.actor.handle,
          avatarColor: params.actor.avatarColor,
          fieldKey: params.fieldKey,
          optionValue: params.optionValue,
          votedAt: this.now(),
        });
      }
    } else if (existingIdx >= 0) {
      // Clicking the same option again toggles the vote off
      current.splice(existingIdx, 1);
    } else {
      // Single-select: replace any previous vote by this user on this field
      const withoutUserField = current.filter(
        (v) => !(v.userId === params.actor.id && v.fieldKey === params.fieldKey),
      );
      withoutUserField.push({
        userId: params.actor.id,
        handle: params.actor.handle,
        avatarColor: params.actor.avatarColor,
        fieldKey: params.fieldKey,
        optionValue: params.optionValue,
        votedAt: this.now(),
      });
      this.votesByQuestion.set(key, withoutUserField);
      return { ok: true, data: withoutUserField.map((v) => ({ ...v })) };
    }

    if (current.length === 0) {
      this.votesByQuestion.delete(key);
    } else {
      this.votesByQuestion.set(key, current);
    }
    return { ok: true, data: current.map((v) => ({ ...v })) };
  }

  clearQuestionVotes(worktreeId: string, requestId: string): boolean {
    return this.votesByQuestion.delete(`${worktreeId}::${requestId}`);
  }

  pruneWorktree(worktreeId: string): void {
    this.suggestionsByWorktree.delete(worktreeId);
    const prefix = `${worktreeId}::`;
    for (const key of this.votesByQuestion.keys()) {
      if (key.startsWith(prefix)) this.votesByQuestion.delete(key);
    }
  }
}
