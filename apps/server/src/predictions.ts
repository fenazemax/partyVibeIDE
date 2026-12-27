import crypto from 'node:crypto';
import type {
  AgentEvent,
  DiffFileSummary,
  PartyPrediction,
  PredictionBet,
  PredictionOutcomeKey,
  PredictionPayout,
  PredictionPresetId,
  SpacePredictionState,
  WorktreeVisibility,
} from '@partyvibe/shared';

export const PREDICTION_DEFAULT_BALANCE = 1000;
export const PREDICTION_BAILOUT_AMOUNT = 100;
export const PREDICTION_DEFAULT_LOCK_SECONDS = 30;
export const PREDICTION_RESULT_TTL_MS = 12_000;

const APOLOGY_CLICHE_RE =
  /\b(you'?re absolutely right|i apologize|my apologies|i'?m sorry|sorry about that|good catch)\b|извин|прошу прощения|ты абсолютно прав/i;

export interface PredictionActor {
  id: string;
  handle: string;
  avatarColor: string;
}

export interface PredictionTarget {
  worktreeId: string;
  worktreeName: string;
  ownerId: string;
  visibility: WorktreeVisibility;
  initialDiffCount: number;
}

interface InternalSpaceState {
  prediction: PartyPrediction | null;
  balances: Map<string, number>;
  errorSeen: boolean;
  apologySeen: boolean;
}

export interface PredictionManagerOptions {
  resultTtlMs?: number;
  now?: () => number;
  onStateChange: (spaceId: string, state: SpacePredictionState) => void;
  onSummaryChat?: (spaceId: string, actorUserId: string, text: string) => void;
}

export type PredictionActionResult = { ok: true } | { ok: false; error: string };

export class PredictionManager {
  private readonly spaces = new Map<string, InternalSpaceState>();
  private readonly lockTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly clearTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly resultTtlMs: number;
  private readonly now: () => number;
  private readonly onStateChange: (spaceId: string, state: SpacePredictionState) => void;
  private readonly onSummaryChat?: (spaceId: string, actorUserId: string, text: string) => void;

  constructor(options: PredictionManagerOptions) {
    this.resultTtlMs = options.resultTtlMs ?? PREDICTION_RESULT_TTL_MS;
    this.now = options.now ?? (() => Date.now());
    this.onStateChange = options.onStateChange;
    this.onSummaryChat = options.onSummaryChat;
  }

  private getOrCreateSpace(spaceId: string): InternalSpaceState {
    let entry = this.spaces.get(spaceId);
    if (!entry) {
      entry = {
        prediction: null,
        balances: new Map(),
        errorSeen: false,
        apologySeen: false,
      };
      this.spaces.set(spaceId, entry);
    }
    return entry;
  }

  private getBalance(entry: InternalSpaceState, userId: string): number {
    if (!entry.balances.has(userId)) {
      entry.balances.set(userId, PREDICTION_DEFAULT_BALANCE);
    }
    return entry.balances.get(userId)!;
  }

  private snapshot(spaceId: string, memberIds?: string[]): SpacePredictionState {
    const entry = this.spaces.get(spaceId);
    const balances: Record<string, number> = {};
    if (entry) {
      for (const [uid, bal] of entry.balances) {
        balances[uid] = bal;
      }
    }
    if (memberIds) {
      for (const uid of memberIds) {
        if (balances[uid] === undefined) {
          balances[uid] = PREDICTION_DEFAULT_BALANCE;
        }
      }
    }
    return {
      spaceId,
      prediction: entry?.prediction
        ? {
            ...entry.prediction,
            bets: entry.prediction.bets.map((b) => ({ ...b })),
            payouts: entry.prediction.payouts?.map((p) => ({ ...p })),
          }
        : null,
      balances,
      defaultBalance: PREDICTION_DEFAULT_BALANCE,
      bailoutAmount: PREDICTION_BAILOUT_AMOUNT,
    };
  }

  getState(spaceId: string, memberIds?: string[]): SpacePredictionState {
    return this.snapshot(spaceId, memberIds);
  }

  hasActivePrediction(): boolean {
    for (const entry of this.spaces.values()) {
      if (
        entry.prediction &&
        (entry.prediction.status === 'open' || entry.prediction.status === 'locked')
      ) {
        return true;
      }
    }
    return false;
  }

  private clearTimer(map: Map<string, ReturnType<typeof setTimeout>>, spaceId: string): void {
    const timer = map.get(spaceId);
    if (timer) {
      clearTimeout(timer);
      map.delete(spaceId);
    }
  }

  private scheduleLock(spaceId: string, predictionId: string, delayMs: number): void {
    this.clearTimer(this.lockTimers, spaceId);
    const timer = setTimeout(() => {
      this.lockTimers.delete(spaceId);
      const entry = this.spaces.get(spaceId);
      if (!entry?.prediction || entry.prediction.id !== predictionId) return;
      if (entry.prediction.status !== 'open') return;
      entry.prediction.status = 'locked';
      entry.prediction.lockedAt = this.now();
      this.onStateChange(spaceId, this.snapshot(spaceId));
    }, Math.max(0, delayMs));
    timer.unref?.();
    this.lockTimers.set(spaceId, timer);
  }

  private scheduleClear(spaceId: string, predictionId: string): void {
    this.clearTimer(this.clearTimers, spaceId);
    if (this.resultTtlMs <= 0) return;
    const timer = setTimeout(() => {
      this.clearTimers.delete(spaceId);
      const entry = this.spaces.get(spaceId);
      if (!entry?.prediction || entry.prediction.id !== predictionId) return;
      if (entry.prediction.status !== 'resolved' && entry.prediction.status !== 'cancelled') return;
      entry.prediction = null;
      this.onStateChange(spaceId, this.snapshot(spaceId));
    }, this.resultTtlMs);
    timer.unref?.();
    this.clearTimers.set(spaceId, timer);
  }

  create(params: {
    spaceId: string;
    creator: PredictionActor;
    preset: PredictionPresetId;
    question: string;
    optionA: string;
    optionB: string;
    target?: PredictionTarget;
    lockSeconds?: number;
  }): PredictionActionResult {
    const entry = this.getOrCreateSpace(params.spaceId);
    if (
      entry.prediction &&
      (entry.prediction.status === 'open' || entry.prediction.status === 'locked')
    ) {
      return { ok: false, error: 'В этом пространстве уже идёт активная ставка.' };
    }

    this.clearTimer(this.lockTimers, params.spaceId);
    this.clearTimer(this.clearTimers, params.spaceId);

    this.getBalance(entry, params.creator.id);
    const now = this.now();
    const lockSeconds = Math.min(
      120,
      Math.max(10, Math.round(params.lockSeconds ?? PREDICTION_DEFAULT_LOCK_SECONDS)),
    );

    const prediction: PartyPrediction = {
      id: `pred_${crypto.randomBytes(6).toString('hex')}`,
      spaceId: params.spaceId,
      preset: params.preset,
      question: params.question.trim().slice(0, 160),
      optionA: params.optionA.trim().slice(0, 60),
      optionB: params.optionB.trim().slice(0, 60),
      ...(params.target
        ? {
            targetWorktreeId: params.target.worktreeId,
            targetWorktreeName: params.target.worktreeName,
            targetOwnerId: params.target.ownerId,
          }
        : {}),
      creatorId: params.creator.id,
      creatorHandle: params.creator.handle,
      status: 'open',
      createdAt: now,
      lockAt: now + lockSeconds * 1000,
      bets: [],
      poolA: 0,
      poolB: 0,
    };

    if (params.preset === 'more_than_5_files' && params.target) {
      const count = params.target.initialDiffCount;
      prediction.suggestedOutcome = count > 5 ? 'A' : 'B';
      prediction.suggestedReason = `Сейчас файлов в diff: ${count}`;
    }

    entry.prediction = prediction;
    entry.errorSeen = false;
    entry.apologySeen = false;

    this.scheduleLock(params.spaceId, prediction.id, lockSeconds * 1000);
    this.onStateChange(params.spaceId, this.snapshot(params.spaceId));
    return { ok: true };
  }

  bet(params: {
    spaceId: string;
    predictionId: string;
    actor: PredictionActor;
    outcome: PredictionOutcomeKey;
    amount: number;
  }): PredictionActionResult {
    const entry = this.spaces.get(params.spaceId);
    const pred = entry?.prediction;
    if (!entry || !pred || pred.id !== params.predictionId) {
      return { ok: false, error: 'Ставка не найдена.' };
    }
    if (pred.status !== 'open') {
      return { ok: false, error: 'Приём ставок уже закрыт.' };
    }
    if (this.now() >= pred.lockAt) {
      pred.status = 'locked';
      pred.lockedAt = this.now();
      this.clearTimer(this.lockTimers, params.spaceId);
      this.onStateChange(params.spaceId, this.snapshot(params.spaceId));
      return { ok: false, error: 'Время приёма ставок истекло.' };
    }

    const amount = Math.floor(params.amount);
    if (!Number.isFinite(amount) || amount < 1) {
      return { ok: false, error: 'Сумма ставки должна быть больше 0.' };
    }

    const existing = pred.bets.find((b) => b.userId === params.actor.id);
    if (existing && existing.outcome !== params.outcome) {
      return { ok: false, error: 'Нельзя ставить сразу на оба варианта.' };
    }

    const balance = this.getBalance(entry, params.actor.id);
    if (amount > balance) {
      return { ok: false, error: 'Недостаточно вайб-коинов.' };
    }

    entry.balances.set(params.actor.id, balance - amount);
    if (existing) {
      existing.amount += amount;
      existing.placedAt = this.now();
    } else {
      const bet: PredictionBet = {
        userId: params.actor.id,
        handle: params.actor.handle,
        avatarColor: params.actor.avatarColor,
        outcome: params.outcome,
        amount,
        placedAt: this.now(),
      };
      pred.bets.push(bet);
    }

    if (params.outcome === 'A') pred.poolA += amount;
    else pred.poolB += amount;

    this.onStateChange(params.spaceId, this.snapshot(params.spaceId));
    return { ok: true };
  }

  private canManage(pred: PartyPrediction, actorUserId: string, spaceOwnerId: string): boolean {
    return (
      actorUserId === pred.creatorId ||
      (pred.targetOwnerId !== undefined && actorUserId === pred.targetOwnerId) ||
      actorUserId === spaceOwnerId
    );
  }

  lock(params: {
    spaceId: string;
    predictionId: string;
    actorUserId: string;
    spaceOwnerId: string;
  }): PredictionActionResult {
    const entry = this.spaces.get(params.spaceId);
    const pred = entry?.prediction;
    if (!entry || !pred || pred.id !== params.predictionId) {
      return { ok: false, error: 'Ставка не найдена.' };
    }
    if (!this.canManage(pred, params.actorUserId, params.spaceOwnerId)) {
      return { ok: false, error: 'Закрыть приём может только создатель или овнер.' };
    }
    if (pred.status !== 'open') {
      return { ok: false, error: 'Приём ставок уже закрыт.' };
    }

    this.clearTimer(this.lockTimers, params.spaceId);
    pred.status = 'locked';
    pred.lockedAt = this.now();
    this.onStateChange(params.spaceId, this.snapshot(params.spaceId));
    return { ok: true };
  }

  resolve(params: {
    spaceId: string;
    predictionId: string;
    actorUserId: string;
    spaceOwnerId: string;
    winningOutcome: PredictionOutcomeKey;
  }): PredictionActionResult {
    const entry = this.spaces.get(params.spaceId);
    const pred = entry?.prediction;
    if (!entry || !pred || pred.id !== params.predictionId) {
      return { ok: false, error: 'Ставка не найдена.' };
    }
    if (!this.canManage(pred, params.actorUserId, params.spaceOwnerId)) {
      return { ok: false, error: 'Завершить ставку может только создатель или овнер.' };
    }
    if (pred.status !== 'open' && pred.status !== 'locked') {
      return { ok: false, error: 'Ставка уже завершена.' };
    }

    this.clearTimer(this.lockTimers, params.spaceId);

    const totalPool = pred.poolA + pred.poolB;
    const winPool = params.winningOutcome === 'A' ? pred.poolA : pred.poolB;
    const losePool = totalPool - winPool;
    const refunded = totalPool > 0 && (winPool === 0 || losePool === 0);

    const payouts: PredictionPayout[] = [];

    if (refunded) {
      for (const bet of pred.bets) {
        const cur = this.getBalance(entry, bet.userId);
        entry.balances.set(bet.userId, cur + bet.amount);
        payouts.push({
          userId: bet.userId,
          handle: bet.handle,
          outcome: bet.outcome,
          staked: bet.amount,
          payout: bet.amount,
          net: 0,
        });
      }
    } else if (totalPool > 0) {
      const winnerBets = pred.bets.filter((b) => b.outcome === params.winningOutcome);
      const rawPayouts = new Map<string, number>();
      let distributed = 0;

      for (const bet of winnerBets) {
        const share = Math.floor((bet.amount / winPool) * totalPool);
        rawPayouts.set(bet.userId, share);
        distributed += share;
      }

      const remainder = totalPool - distributed;
      if (remainder > 0 && winnerBets.length > 0) {
        const topWinner = [...winnerBets].sort((a, b) => b.amount - a.amount)[0]!;
        rawPayouts.set(topWinner.userId, (rawPayouts.get(topWinner.userId) ?? 0) + remainder);
      }

      for (const bet of pred.bets) {
        const payout =
          bet.outcome === params.winningOutcome ? (rawPayouts.get(bet.userId) ?? 0) : 0;
        if (payout > 0) {
          const cur = this.getBalance(entry, bet.userId);
          entry.balances.set(bet.userId, cur + payout);
        }
        payouts.push({
          userId: bet.userId,
          handle: bet.handle,
          outcome: bet.outcome,
          staked: bet.amount,
          payout,
          net: payout - bet.amount,
        });
      }
    }

    // Automatic bailout (+100) for anyone who hit 0 after the round.
    for (const bet of pred.bets) {
      if (this.getBalance(entry, bet.userId) <= 0) {
        entry.balances.set(bet.userId, PREDICTION_BAILOUT_AMOUNT);
      }
    }

    pred.status = 'resolved';
    pred.winningOutcome = params.winningOutcome;
    pred.payouts = payouts;
    pred.refunded = refunded;
    pred.resolvedAt = this.now();

    this.onStateChange(params.spaceId, this.snapshot(params.spaceId));
    this.scheduleClear(params.spaceId, pred.id);

    if (this.onSummaryChat) {
      const winLabel = params.winningOutcome === 'A' ? pred.optionA : pred.optionB;
      const winners = payouts
        .filter((p) => p.net > 0)
        .sort((a, b) => b.net - a.net)
        .map((p) => `${p.handle.split('#')[0]} (+${p.net})`);
      let summary = `🏆 Ставка «${pred.question}» → ${winLabel}`;
      if (refunded) {
        summary += ' (возврат ставок)';
      } else if (winners.length > 0) {
        summary += ` · Победили: ${winners.join(', ')}`;
      }
      this.onSummaryChat(params.spaceId, params.actorUserId, summary);
    }

    return { ok: true };
  }

  cancel(params: {
    spaceId: string;
    predictionId: string;
    actorUserId: string;
    spaceOwnerId: string;
  }): PredictionActionResult {
    const entry = this.spaces.get(params.spaceId);
    const pred = entry?.prediction;
    if (!entry || !pred || pred.id !== params.predictionId) {
      return { ok: false, error: 'Ставка не найдена.' };
    }
    if (!this.canManage(pred, params.actorUserId, params.spaceOwnerId)) {
      return { ok: false, error: 'Отменить ставку может только создатель или овнер.' };
    }
    if (pred.status !== 'open' && pred.status !== 'locked') {
      return { ok: false, error: 'Ставка уже завершена.' };
    }

    this.clearTimer(this.lockTimers, params.spaceId);

    const payouts: PredictionPayout[] = [];
    for (const bet of pred.bets) {
      const cur = this.getBalance(entry, bet.userId);
      entry.balances.set(bet.userId, cur + bet.amount);
      payouts.push({
        userId: bet.userId,
        handle: bet.handle,
        outcome: bet.outcome,
        staked: bet.amount,
        payout: bet.amount,
        net: 0,
      });
    }

    pred.status = 'cancelled';
    pred.payouts = payouts;
    pred.refunded = true;
    pred.resolvedAt = this.now();

    this.onStateChange(params.spaceId, this.snapshot(params.spaceId));
    this.scheduleClear(params.spaceId, pred.id);

    if (this.onSummaryChat) {
      this.onSummaryChat(
        params.spaceId,
        params.actorUserId,
        `↩️ Ставка «${pred.question}» отменена (ставки возвращены)`,
      );
    }

    return { ok: true };
  }

  observeAgentEvent(
    spaceId: string,
    worktreeId: string,
    visibility: WorktreeVisibility,
    event: AgentEvent,
  ): void {
    // Respect diff_only / private visibility strictly.
    if (visibility !== 'party') return;
    const entry = this.spaces.get(spaceId);
    const pred = entry?.prediction;
    if (!entry || !pred) return;
    if (pred.status !== 'open' && pred.status !== 'locked') return;
    if (pred.targetWorktreeId !== worktreeId) return;

    let nextOutcome = pred.suggestedOutcome;
    let nextReason = pred.suggestedReason;

    if (pred.preset === 'no_errors') {
      if (
        (event.type === 'tool_result' && event.exitCode !== undefined && event.exitCode !== 0) ||
        (event.type === 'status' && event.state === 'error')
      ) {
        entry.errorSeen = true;
        nextOutcome = 'B';
        nextReason = 'Замечена ошибка агента';
      } else if (event.type === 'status' && event.state === 'idle' && !entry.errorSeen) {
        nextOutcome = 'A';
        nextReason = 'Ход завершён без ошибок';
      }
    } else if (pred.preset === 'under_60s') {
      const elapsedSec = Math.round((this.now() - pred.createdAt) / 1000);
      if (event.type === 'status' && event.state === 'idle') {
        if (elapsedSec <= 60) {
          nextOutcome = 'A';
          nextReason = `Завершено за ${elapsedSec}с`;
        } else {
          nextOutcome = 'B';
          nextReason = `Заняло ${elapsedSec}с (> 60с)`;
        }
      } else if (elapsedSec > 60) {
        nextOutcome = 'B';
        nextReason = `Прошло уже ${elapsedSec}с (> 60с)`;
      }
    } else if (pred.preset === 'agent_apologizes') {
      if (event.type === 'assistant_text' && APOLOGY_CLICHE_RE.test(event.delta)) {
        entry.apologySeen = true;
        nextOutcome = 'A';
        nextReason = 'Найдена фраза-клише в ответе';
      } else if (event.type === 'status' && event.state === 'idle' && !entry.apologySeen) {
        nextOutcome = 'B';
        nextReason = 'Клише в ответе не замечены';
      }
    }

    if (nextOutcome !== pred.suggestedOutcome || nextReason !== pred.suggestedReason) {
      pred.suggestedOutcome = nextOutcome;
      pred.suggestedReason = nextReason;
      this.onStateChange(spaceId, this.snapshot(spaceId));
    }
  }

  observeDiffUpdate(spaceId: string, worktreeId: string, diffSummary: DiffFileSummary[]): void {
    const entry = this.spaces.get(spaceId);
    const pred = entry?.prediction;
    if (!entry || !pred) return;
    if (pred.status !== 'open' && pred.status !== 'locked') return;
    if (pred.targetWorktreeId !== worktreeId) return;
    if (pred.preset !== 'more_than_5_files') return;

    const count = diffSummary.filter((f) => !f.isSecret).length;
    const nextOutcome: PredictionOutcomeKey = count > 5 ? 'A' : 'B';
    const nextReason = count > 5 ? `Изменено файлов: ${count} (> 5)` : `Сейчас файлов в diff: ${count}`;

    if (nextOutcome !== pred.suggestedOutcome || nextReason !== pred.suggestedReason) {
      pred.suggestedOutcome = nextOutcome;
      pred.suggestedReason = nextReason;
      this.onStateChange(spaceId, this.snapshot(spaceId));
    }
  }

  pruneSpace(spaceId: string): void {
    this.clearTimer(this.lockTimers, spaceId);
    this.clearTimer(this.clearTimers, spaceId);
    this.spaces.delete(spaceId);
  }

  dispose(): void {
    for (const timer of this.lockTimers.values()) clearTimeout(timer);
    for (const timer of this.clearTimers.values()) clearTimeout(timer);
    this.lockTimers.clear();
    this.clearTimers.clear();
  }
}
