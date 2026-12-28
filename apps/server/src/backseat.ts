import crypto from 'node:crypto';
import type {
  ActiveWorktreeChallenge,
  PartyChallengeItem,
  PromptSuggestion,
  QuestionOptionVote,
  SpaceChallengeWheelState,
  WorktreeVisibility,
} from '@partyvibe/shared';

export const MAX_PROMPT_SUGGESTIONS_PER_WORKTREE = 5;
export const MAX_PROMPT_SUGGESTION_LENGTH = 1000;
export const CHALLENGE_COOLDOWN_MS = 5 * 60 * 1000;
export const MIN_CHALLENGE_ITEMS = 2;
export const MAX_CHALLENGE_ITEMS = 20;
export const MAX_CHALLENGE_TEXT_LENGTH = 120;

export const DEFAULT_CHALLENGE_ITEMS: readonly { id: string; text: string }[] = [
  { id: 'ch_emoji', text: 'Объясни агенту задачу только эмодзи' },
  { id: 'ch_pirate', text: 'Попроси агента объяснять каждый шаг как пират' },
  { id: 'ch_nofix', text: 'Запрещено использовать слово «fix» / «почини»' },
  { id: 'ch_easter', text: 'Добавь ненавязчивую пасхалку в интерфейс или комментарий' },
  { id: 'ch_haiku', text: 'Напиши следующий промпт в формате хокку (3 строки)' },
  { id: 'ch_5words', text: 'Уложи следующий промпт максимум в 5 слов' },
  { id: 'ch_polite', text: 'Обращайся к агенту максимально торжественно и на «Вы»' },
  { id: 'ch_eli5', text: 'Попроси агента объяснить правки как пятилетнему ребёнку' },
  { id: 'ch_oneliner', text: 'Попроси агента предложить самое короткое решение' },
  { id: 'ch_reverse', text: 'Опиши задачу от обратного: что НЕ должно происходить' },
  { id: 'ch_testfirst', text: 'Попроси сначала написать тест, и только потом код' },
  { id: 'ch_name', text: 'Придумай весёлое, но понятное имя для новой переменной' },
];

export interface BackseatActor {
  id: string;
  handle: string;
  avatarColor: string;
}

export type BackseatResult<T> = { ok: true; data: T } | { ok: false; error: string };

interface SpaceWheelInternal {
  items: PartyChallengeItem[];
  enabledWorktreeIds: Set<string>;
  cooldownUntilByWorktree: Map<string, number>;
  activeByWorktree: Map<string, ActiveWorktreeChallenge>;
  lastSpin?: SpaceChallengeWheelState['lastSpin'];
}

export interface BackseatManagerOptions {
  now?: () => number;
  random?: () => number;
  cooldownMs?: number;
  onChallengeStateChange?: (spaceId: string, state: SpaceChallengeWheelState) => void;
  onSummaryChat?: (spaceId: string, actorUserId: string, text: string) => void;
}

export class BackseatManager {
  private readonly suggestionsByWorktree = new Map<string, PromptSuggestion[]>();
  private readonly suggestionsPausedByWorktree = new Set<string>();
  private readonly votesByQuestion = new Map<string, QuestionOptionVote[]>();
  private readonly wheelsBySpace = new Map<string, SpaceWheelInternal>();
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly cooldownMs: number;
  private readonly onChallengeStateChange?: (
    spaceId: string,
    state: SpaceChallengeWheelState,
  ) => void;
  private readonly onSummaryChat?: (spaceId: string, actorUserId: string, text: string) => void;

  constructor(options?: BackseatManagerOptions) {
    this.now = options?.now ?? (() => Date.now());
    this.random = options?.random ?? (() => Math.random());
    this.cooldownMs = options?.cooldownMs ?? CHALLENGE_COOLDOWN_MS;
    this.onChallengeStateChange = options?.onChallengeStateChange;
    this.onSummaryChat = options?.onSummaryChat;
  }

  getSuggestions(worktreeId: string): PromptSuggestion[] {
    return (this.suggestionsByWorktree.get(worktreeId) ?? []).map((s) => ({ ...s }));
  }

  isSuggestionsPaused(worktreeId: string): boolean {
    return this.suggestionsPausedByWorktree.has(worktreeId);
  }

  setSuggestionsPaused(params: {
    worktreeId: string;
    paused: boolean;
    actorUserId: string;
    worktreeOwnerId: string;
  }): BackseatResult<boolean> {
    if (params.actorUserId !== params.worktreeOwnerId) {
      return { ok: false, error: 'Ставить приём промптов на паузу может только владелец worktree.' };
    }
    if (params.paused) {
      this.suggestionsPausedByWorktree.add(params.worktreeId);
    } else {
      this.suggestionsPausedByWorktree.delete(params.worktreeId);
    }
    return { ok: true, data: params.paused };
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
    if (this.suggestionsPausedByWorktree.has(params.worktreeId)) {
      return { ok: false, error: 'Владелец поставил приём промптов на паузу.' };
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

  // ============================================================================
  // Challenge Wheel (opt-in fun mode per worktree)
  // ============================================================================

  private getOrCreateWheel(spaceId: string): SpaceWheelInternal {
    let wheel = this.wheelsBySpace.get(spaceId);
    if (!wheel) {
      wheel = {
        items: DEFAULT_CHALLENGE_ITEMS.map((item) => ({ ...item })),
        enabledWorktreeIds: new Set(),
        cooldownUntilByWorktree: new Map(),
        activeByWorktree: new Map(),
      };
      this.wheelsBySpace.set(spaceId, wheel);
    }
    return wheel;
  }

  getWheelState(spaceId: string): SpaceChallengeWheelState {
    const wheel = this.wheelsBySpace.get(spaceId);
    if (!wheel) {
      return {
        spaceId,
        items: DEFAULT_CHALLENGE_ITEMS.map((item) => ({ ...item })),
        enabledWorktreeIds: [],
        cooldownUntilByWorktree: {},
        activeByWorktree: {},
      };
    }
    const now = this.now();
    const cooldownUntilByWorktree: Record<string, number> = {};
    for (const [wtId, until] of wheel.cooldownUntilByWorktree) {
      if (until > now) cooldownUntilByWorktree[wtId] = until;
    }
    const activeByWorktree: Record<string, ActiveWorktreeChallenge> = {};
    for (const [wtId, ch] of wheel.activeByWorktree) {
      activeByWorktree[wtId] = { ...ch };
    }
    return {
      spaceId,
      items: wheel.items.map((i) => ({ ...i })),
      enabledWorktreeIds: Array.from(wheel.enabledWorktreeIds),
      cooldownUntilByWorktree,
      activeByWorktree,
      ...(wheel.lastSpin ? { lastSpin: { ...wheel.lastSpin } } : {}),
    };
  }

  hasActiveChallenge(): boolean {
    for (const wheel of this.wheelsBySpace.values()) {
      if (wheel.activeByWorktree.size > 0 || wheel.enabledWorktreeIds.size > 0) return true;
    }
    return false;
  }

  private emitWheel(spaceId: string): SpaceChallengeWheelState {
    const state = this.getWheelState(spaceId);
    this.onChallengeStateChange?.(spaceId, state);
    return state;
  }

  setChallengeOptIn(params: {
    spaceId: string;
    worktreeId: string;
    visibility: WorktreeVisibility;
    enabled: boolean;
    actorUserId: string;
    worktreeOwnerId: string;
  }): BackseatResult<SpaceChallengeWheelState> {
    if (params.actorUserId !== params.worktreeOwnerId) {
      return { ok: false, error: 'Включать фан-режим может только владелец worktree.' };
    }
    if (params.enabled && params.visibility !== 'party') {
      return {
        ok: false,
        error: 'Колесо челленджей доступно только в режиме видимости «Пати».',
      };
    }
    const wheel = this.getOrCreateWheel(params.spaceId);
    if (params.enabled) {
      wheel.enabledWorktreeIds.add(params.worktreeId);
    } else {
      wheel.enabledWorktreeIds.delete(params.worktreeId);
      wheel.activeByWorktree.delete(params.worktreeId);
    }
    return { ok: true, data: this.emitWheel(params.spaceId) };
  }

  addChallengeItem(params: {
    spaceId: string;
    text: string;
  }): BackseatResult<SpaceChallengeWheelState> {
    const clean = params.text.trim().slice(0, MAX_CHALLENGE_TEXT_LENGTH);
    if (!clean) {
      return { ok: false, error: 'Текст челленджа не может быть пустым.' };
    }
    const wheel = this.getOrCreateWheel(params.spaceId);
    if (wheel.items.length >= MAX_CHALLENGE_ITEMS) {
      return { ok: false, error: `Максимум ${MAX_CHALLENGE_ITEMS} челленджей в колесе.` };
    }
    wheel.items.push({
      id: `ch_${crypto.randomBytes(5).toString('hex')}`,
      text: clean,
      custom: true,
    });
    return { ok: true, data: this.emitWheel(params.spaceId) };
  }

  removeChallengeItem(params: {
    spaceId: string;
    itemId: string;
  }): BackseatResult<SpaceChallengeWheelState> {
    const wheel = this.getOrCreateWheel(params.spaceId);
    if (wheel.items.length <= MIN_CHALLENGE_ITEMS) {
      return { ok: false, error: `В колесе должно остаться минимум ${MIN_CHALLENGE_ITEMS} пункта.` };
    }
    const idx = wheel.items.findIndex((i) => i.id === params.itemId);
    if (idx < 0) {
      return { ok: false, error: 'Челлендж не найден.' };
    }
    wheel.items.splice(idx, 1);
    return { ok: true, data: this.emitWheel(params.spaceId) };
  }

  spinChallenge(params: {
    spaceId: string;
    worktreeId: string;
    worktreeName: string;
    worktreeOwnerId: string;
    visibility: WorktreeVisibility;
    actor: BackseatActor;
  }): BackseatResult<SpaceChallengeWheelState> {
    if (params.visibility !== 'party') {
      return { ok: false, error: 'Колесо челленджей недоступно для этого worktree.' };
    }
    const wheel = this.getOrCreateWheel(params.spaceId);
    if (!wheel.enabledWorktreeIds.has(params.worktreeId)) {
      return { ok: false, error: 'Владелец не включил фан-режим для этого worktree.' };
    }
    if (wheel.activeByWorktree.has(params.worktreeId)) {
      return { ok: false, error: 'У этого worktree уже есть активный челлендж.' };
    }
    const now = this.now();
    const cooldownUntil = wheel.cooldownUntilByWorktree.get(params.worktreeId) ?? 0;
    if (cooldownUntil > now) {
      const remainingSec = Math.max(1, Math.ceil((cooldownUntil - now) / 1000));
      return {
        ok: false,
        error: `Колесо на кулдауне ещё ${remainingSec}с.`,
      };
    }
    if (wheel.items.length < MIN_CHALLENGE_ITEMS) {
      return { ok: false, error: 'В колесе недостаточно челленджей.' };
    }

    const winnerIndex = Math.min(
      wheel.items.length - 1,
      Math.max(0, Math.floor(this.random() * wheel.items.length)),
    );
    const chosen = wheel.items[winnerIndex]!;
    const spinId = `spin_${crypto.randomBytes(6).toString('hex')}`;
    const active: ActiveWorktreeChallenge = {
      id: `ach_${crypto.randomBytes(6).toString('hex')}`,
      spinId,
      spaceId: params.spaceId,
      worktreeId: params.worktreeId,
      worktreeName: params.worktreeName,
      ownerId: params.worktreeOwnerId,
      challengeId: chosen.id,
      text: chosen.text,
      winnerIndex,
      triggeredById: params.actor.id,
      triggeredByHandle: params.actor.handle,
      status: 'pending',
      spunAt: now,
    };
    wheel.activeByWorktree.set(params.worktreeId, active);
    wheel.cooldownUntilByWorktree.set(params.worktreeId, now + this.cooldownMs);
    wheel.lastSpin = {
      spinId,
      worktreeId: params.worktreeId,
      worktreeName: params.worktreeName,
      winnerIndex,
      text: chosen.text,
      triggeredByHandle: params.actor.handle,
      spunAt: now,
    };
    return { ok: true, data: this.emitWheel(params.spaceId) };
  }

  respondChallenge(params: {
    spaceId: string;
    worktreeId: string;
    challengeId: string;
    action: 'accept' | 'skip' | 'complete';
    actorUserId: string;
    actorHandle: string;
  }): BackseatResult<SpaceChallengeWheelState> {
    const wheel = this.wheelsBySpace.get(params.spaceId);
    const active = wheel?.activeByWorktree.get(params.worktreeId);
    if (!wheel || !active || active.id !== params.challengeId) {
      return { ok: false, error: 'Активный челлендж не найден.' };
    }
    if (params.actorUserId !== active.ownerId) {
      return { ok: false, error: 'Управлять челленджем может только владелец worktree.' };
    }

    const shortHandle = params.actorHandle.split('#')[0] ?? params.actorHandle;
    if (params.action === 'accept') {
      if (active.status !== 'pending') {
        return { ok: true, data: this.getWheelState(params.spaceId) };
      }
      active.status = 'accepted';
      active.acceptedAt = this.now();
      this.onSummaryChat?.(
        params.spaceId,
        params.actorUserId,
        `🎡 ${shortHandle} принял(а) челлендж для ${active.worktreeName}: «${active.text}»`,
      );
      return { ok: true, data: this.emitWheel(params.spaceId) };
    }

    if (params.action === 'skip') {
      wheel.activeByWorktree.delete(params.worktreeId);
      return { ok: true, data: this.emitWheel(params.spaceId) };
    }

    // complete
    wheel.activeByWorktree.delete(params.worktreeId);
    this.onSummaryChat?.(
      params.spaceId,
      params.actorUserId,
      `✅ ${shortHandle} выполнил(а) челлендж: «${active.text}»`,
    );
    return { ok: true, data: this.emitWheel(params.spaceId) };
  }

  pruneWorktree(worktreeId: string, spaceId?: string): void {
    this.suggestionsByWorktree.delete(worktreeId);
    this.suggestionsPausedByWorktree.delete(worktreeId);
    const prefix = `${worktreeId}::`;
    for (const key of this.votesByQuestion.keys()) {
      if (key.startsWith(prefix)) this.votesByQuestion.delete(key);
    }
    this.disableChallengeForWorktree(worktreeId, spaceId);
  }

  disableChallengeForWorktree(worktreeId: string, spaceId?: string): void {
    const spaces = spaceId
      ? ([spaceId] as string[])
      : Array.from(this.wheelsBySpace.keys());
    for (const sid of spaces) {
      const wheel = this.wheelsBySpace.get(sid);
      if (!wheel) continue;
      const hadEnabled = wheel.enabledWorktreeIds.delete(worktreeId);
      const hadActive = wheel.activeByWorktree.delete(worktreeId);
      if (hadEnabled || hadActive) {
        this.emitWheel(sid);
      }
    }
  }

  pruneTrackedWorktrees(
    inspect: (worktreeId: string) => { published: boolean; party: boolean },
  ): void {
    const tracked = new Set<string>();
    for (const id of this.suggestionsByWorktree.keys()) tracked.add(id);
    for (const id of this.suggestionsPausedByWorktree) tracked.add(id);
    for (const key of this.votesByQuestion.keys()) {
      const sep = key.indexOf('::');
      if (sep > 0) tracked.add(key.slice(0, sep));
    }
    for (const wheel of this.wheelsBySpace.values()) {
      for (const id of wheel.enabledWorktreeIds) tracked.add(id);
      for (const id of wheel.activeByWorktree.keys()) tracked.add(id);
    }
    for (const id of tracked) {
      const status = inspect(id);
      if (!status.published) {
        this.pruneWorktree(id);
      } else if (!status.party) {
        this.disableChallengeForWorktree(id);
      }
    }
  }
}
