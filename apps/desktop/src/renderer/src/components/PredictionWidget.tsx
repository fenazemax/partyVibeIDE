import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Coins,
  Lock,
  Plus,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import type {
  PartyPrediction,
  PartySpace,
  PredictionOutcomeKey,
  PredictionPresetId,
} from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import { BingoToggleButton } from './BingoWidget';
import { ChallengeWheelToggleButton } from './ChallengeWheelWidget';

interface PresetDef {
  id: PredictionPresetId;
  shortLabel: string;
  question: string;
  optionA: string;
  optionB: string;
  needsAgentEvents: boolean;
}

const PRESETS: PresetDef[] = [
  {
    id: 'no_errors',
    shortLabel: 'Без ошибок?',
    question: 'Агент справится без ошибок?',
    optionA: 'Без ошибок',
    optionB: 'Будет ошибка',
    needsAgentEvents: true,
  },
  {
    id: 'more_than_5_files',
    shortLabel: '> 5 файлов?',
    question: 'Агент тронет больше 5 файлов?',
    optionA: '> 5 файлов',
    optionB: '≤ 5 файлов',
    needsAgentEvents: false,
  },
  {
    id: 'under_60s',
    shortLabel: 'За 60с?',
    question: 'Агент успеет за 60 секунд?',
    optionA: 'Успеет',
    optionB: 'Дольше 60с',
    needsAgentEvents: true,
  },
  {
    id: 'agent_apologizes',
    shortLabel: 'Извинится?',
    question: 'Агент напишет клише / извинится?',
    optionA: 'Напишет',
    optionB: 'Без клише',
    needsAgentEvents: true,
  },
  {
    id: 'custom',
    shortLabel: 'Свой вопрос',
    question: '',
    optionA: 'Да',
    optionB: 'Нет',
    needsAgentEvents: false,
  },
];

function useCountdownSeconds(targetTs: number | undefined, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || !targetTs) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [active, targetTs]);
  if (!targetTs) return 0;
  return Math.max(0, Math.ceil((targetTs - now) / 1000));
}

export function PredictionPanel({ space }: { space: PartySpace }) {
  const party = useAdeStore((s) => s.party);
  const activeWorktree = useAdeStore((s) => s.activeWorktree);
  const activeRemoteWorktree = useAdeStore((s) => s.activeRemoteWorktree);
  const partyCreatePrediction = useAdeStore((s) => s.partyCreatePrediction);
  const partyBetPrediction = useAdeStore((s) => s.partyBetPrediction);
  const partyLockPrediction = useAdeStore((s) => s.partyLockPrediction);
  const partyResolvePrediction = useAdeStore((s) => s.partyResolvePrediction);
  const partyCancelPrediction = useAdeStore((s) => s.partyCancelPrediction);

  const state = space.predictionState;
  const prediction = state?.prediction ?? null;
  const myUserId = party?.user?.id;
  const myBalance =
    myUserId && state?.balances[myUserId] !== undefined
      ? state.balances[myUserId]
      : (state?.defaultBalance ?? 1000);

  const [showCreate, setShowCreate] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [dismissedResolvedId, setDismissedResolvedId] = useState<string | null>(null);

  // Create form state
  const [preset, setPreset] = useState<PredictionPresetId>('no_errors');
  const [customQuestion, setCustomQuestion] = useState('');
  const [customA, setCustomA] = useState('Да');
  const [customB, setCustomB] = useState('Нет');
  const [lockSeconds, setLockSeconds] = useState<number>(30);

  const publishedWorktrees = useMemo(
    () => space.worktrees.filter((w) => w.visibility !== 'private'),
    [space.worktrees],
  );

  const defaultTargetId = useMemo(() => {
    if (activeRemoteWorktree && publishedWorktrees.some((w) => w.id === activeRemoteWorktree.id)) {
      return activeRemoteWorktree.id;
    }
    if (activeWorktree && myUserId) {
      const own = publishedWorktrees.find(
        (w) => w.ownerId === myUserId && w.localId === activeWorktree.id,
      );
      if (own) return own.id;
    }
    return publishedWorktrees[0]?.id ?? '';
  }, [activeRemoteWorktree, activeWorktree, myUserId, publishedWorktrees]);

  const [targetWorktreeId, setTargetWorktreeId] = useState<string>(defaultTargetId);

  useEffect(() => {
    if (showCreate) {
      setTargetWorktreeId(defaultTargetId);
    }
  }, [showCreate, defaultTargetId]);

  // Bet form state
  const [selectedOutcome, setSelectedOutcome] = useState<PredictionOutcomeKey>('A');
  const [betAmount, setBetAmount] = useState<string>('100');

  const myBet = useMemo(
    () => (prediction && myUserId ? prediction.bets.find((b) => b.userId === myUserId) : undefined),
    [prediction, myUserId],
  );

  useEffect(() => {
    if (myBet) setSelectedOutcome(myBet.outcome);
  }, [myBet?.outcome]);

  useEffect(() => {
    if (prediction) {
      setShowCreate(false);
      setCollapsed(false);
    }
  }, [prediction?.id]);

  const remainingSec = useCountdownSeconds(prediction?.lockAt, prediction?.status === 'open');

  const selectedTarget = publishedWorktrees.find((w) => w.id === targetWorktreeId);
  const selectedPresetDef = PRESETS.find((p) => p.id === preset) ?? PRESETS[0]!;

  const isVisiblePrediction =
    prediction !== null &&
    !(
      (prediction.status === 'resolved' || prediction.status === 'cancelled') &&
      dismissedResolvedId === prediction.id
    );

  const canManage =
    prediction !== null &&
    Boolean(
      myUserId &&
        (myUserId === prediction.creatorId ||
          myUserId === prediction.targetOwnerId ||
          myUserId === space.ownerId),
    );

  const handleCreate = () => {
    const isCustom = preset === 'custom';
    const question = isCustom ? customQuestion.trim() : selectedPresetDef.question;
    const optionA = isCustom ? customA.trim() || 'Да' : selectedPresetDef.optionA;
    const optionB = isCustom ? customB.trim() || 'Нет' : selectedPresetDef.optionB;
    if (!question) return;
    void partyCreatePrediction({
      preset,
      question,
      optionA,
      optionB,
      ...(targetWorktreeId ? { targetWorktreeId } : {}),
      lockSeconds,
    });
    setShowCreate(false);
    setCustomQuestion('');
  };

  const handleBet = (amountOverride?: number) => {
    if (!prediction) return;
    const raw = amountOverride ?? Number.parseInt(betAmount, 10);
    if (!Number.isFinite(raw) || raw < 1) return;
    const clamped = Math.min(raw, myBalance);
    if (clamped < 1) return;
    const outcome = myBet ? myBet.outcome : selectedOutcome;
    void partyBetPrediction(prediction.id, outcome, clamped);
  };

  // IDLE STATE: compact 1-line strip + optional inline create form
  if (!isVisiblePrediction) {
    return (
      <div className="shrink-0 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/60 px-3.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
            <Coins className="h-3.5 w-3.5 text-amber-400" />
            <span className="tabular font-medium text-[var(--text-primary)]">{myBalance}</span>
            <span className="text-[var(--text-muted)]">вайб-коинов</span>
          </div>
          <div className="flex items-center gap-1.5">
            <ChallengeWheelToggleButton space={space} />
            <BingoToggleButton space={space} />
            <button
              type="button"
              disabled={!party?.connected}
              onClick={() => setShowCreate((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:border-[var(--accent)]/60 hover:bg-[var(--bg-hover)] disabled:opacity-40"
            >
              {showCreate ? <X className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
              <span>{showCreate ? 'Закрыть' : 'Ставка'}</span>
            </button>
          </div>
        </div>

        {showCreate && (
          <div className="mt-2.5 space-y-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5 text-[12px]">
            <div className="flex flex-wrap gap-1">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPreset(p.id)}
                  className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors duration-150 ${
                    preset === p.id
                      ? 'bg-[var(--accent)] text-white'
                      : 'border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {p.shortLabel}
                </button>
              ))}
            </div>

            {preset === 'custom' ? (
              <div className="space-y-1.5">
                <input
                  type="text"
                  value={customQuestion}
                  maxLength={160}
                  onChange={(e) => setCustomQuestion(e.target.value)}
                  placeholder="Вопрос ставки..."
                  className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={customA}
                    maxLength={60}
                    onChange={(e) => setCustomA(e.target.value)}
                    placeholder="Вариант A"
                    className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={customB}
                    maxLength={60}
                    onChange={(e) => setCustomB(e.target.value)}
                    placeholder="Вариант B"
                    className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
              </div>
            ) : (
              <div className="text-[12px] font-medium text-[var(--text-primary)]">
                {selectedPresetDef.question}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              <select
                value={targetWorktreeId}
                onChange={(e) => setTargetWorktreeId(e.target.value)}
                aria-label="Целевой worktree"
                className="min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                <option value="">Без привязки к worktree</option>
                {publishedWorktrees.map((wt) => (
                  <option key={wt.id} value={wt.id}>
                    {wt.ownerHandle.split('#')[0]} · {wt.name}
                    {wt.visibility === 'diff_only' ? ' (Только Diff)' : ''}
                  </option>
                ))}
              </select>

              <select
                value={lockSeconds}
                onChange={(e) => setLockSeconds(Number(e.target.value))}
                aria-label="Время приёма ставок"
                className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                <option value={15}>15с</option>
                <option value={30}>30с</option>
                <option value={60}>60с</option>
              </select>
            </div>

            {selectedTarget?.visibility === 'diff_only' && selectedPresetDef.needsAgentEvents && (
              <div className="text-[11px] text-[var(--text-muted)]">
                У этого worktree режим «Только Diff» — исход нужно будет выбрать вручную.
              </div>
            )}

            <div className="flex items-center justify-end gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-md px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={preset === 'custom' && !customQuestion.trim()}
                onClick={handleCreate}
                className="rounded-md bg-[var(--accent)] px-3 py-1 text-[11.5px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-40"
              >
                Запустить
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ACTIVE / RESOLVED / CANCELLED CARD
  return (
    <PredictionCard
      prediction={prediction}
      bingoToggle={
        <>
          <ChallengeWheelToggleButton space={space} />
          <BingoToggleButton space={space} />
        </>
      }
      myBalance={myBalance}
      myBet={myBet}
      remainingSec={remainingSec}
      canManage={canManage}
      collapsed={collapsed}
      selectedOutcome={myBet ? myBet.outcome : selectedOutcome}
      betAmount={betAmount}
      onToggleCollapse={() => setCollapsed((v) => !v)}
      onSelectOutcome={(o) => !myBet && setSelectedOutcome(o)}
      onBetAmountChange={setBetAmount}
      onPlaceBet={handleBet}
      onLock={() => void partyLockPrediction(prediction.id)}
      onResolve={(outcome) => void partyResolvePrediction(prediction.id, outcome)}
      onCancel={() => void partyCancelPrediction(prediction.id)}
      onDismissResolved={() => setDismissedResolvedId(prediction.id)}
    />
  );
}

function PredictionCard({
  prediction,
  bingoToggle,
  myBalance,
  myBet,
  remainingSec,
  canManage,
  collapsed,
  selectedOutcome,
  betAmount,
  onToggleCollapse,
  onSelectOutcome,
  onBetAmountChange,
  onPlaceBet,
  onLock,
  onResolve,
  onCancel,
  onDismissResolved,
}: {
  prediction: PartyPrediction;
  bingoToggle?: React.ReactNode;
  myBalance: number;
  myBet?: PartyPrediction['bets'][number];
  remainingSec: number;
  canManage: boolean;
  collapsed: boolean;
  selectedOutcome: PredictionOutcomeKey;
  betAmount: string;
  onToggleCollapse: () => void;
  onSelectOutcome: (outcome: PredictionOutcomeKey) => void;
  onBetAmountChange: (val: string) => void;
  onPlaceBet: (amountOverride?: number) => void;
  onLock: () => void;
  onResolve: (outcome: PredictionOutcomeKey) => void;
  onCancel: () => void;
  onDismissResolved: () => void;
}) {
  const totalPool = prediction.poolA + prediction.poolB;
  const pctA = totalPool > 0 ? Math.round((prediction.poolA / totalPool) * 100) : 50;
  const pctB = totalPool > 0 ? 100 - pctA : 50;
  const isFinal = prediction.status === 'resolved' || prediction.status === 'cancelled';

  const statusBadge =
    prediction.status === 'open' ? (
      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)]/15 px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
        <span className="tabular">Приём · {remainingSec}с</span>
      </span>
    ) : prediction.status === 'locked' ? (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-400">
        <Lock className="h-2.5 w-2.5" />
        <span>Ожидание исхода</span>
      </span>
    ) : prediction.status === 'resolved' ? (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-400">
        <Trophy className="h-2.5 w-2.5" />
        <span>Завершено</span>
      </span>
    ) : (
      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
        <span>Отменено</span>
      </span>
    );

  return (
    <div className="shrink-0 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/80 px-3.5 py-2.5 text-[12px]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {statusBadge}
          {prediction.targetWorktreeName && (
            <span className="truncate text-[11px] text-[var(--text-muted)]">
              · {prediction.targetWorktreeName}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {bingoToggle}
          <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-secondary)]">
            <Coins className="h-3 w-3 text-amber-400" />
            <span className="tabular font-medium text-[var(--text-primary)]">{myBalance}</span>
          </span>
          {isFinal ? (
            <button
              type="button"
              onClick={onDismissResolved}
              className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="Скрыть итог"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onToggleCollapse}
              className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title={collapsed ? 'Развернуть ставку' : 'Свернуть ставку'}
            >
              {collapsed ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      <div className="mt-1.5 font-medium leading-snug text-[var(--text-primary)]">
        {prediction.question}
      </div>

      {!collapsed && (
        <div className="mt-2 space-y-2">
          {/* Pool progress bar */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span
                className={`truncate font-medium ${
                  prediction.winningOutcome === 'A'
                    ? 'text-emerald-400'
                    : 'text-sky-400'
                }`}
              >
                {prediction.winningOutcome === 'A' ? '✓ ' : ''}
                {prediction.optionA} · {pctA}% ({prediction.poolA})
              </span>
              <span
                className={`truncate font-medium ${
                  prediction.winningOutcome === 'B'
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                }`}
              >
                ({prediction.poolB}) {pctB}% · {prediction.optionB}
                {prediction.winningOutcome === 'B' ? ' ✓' : ''}
              </span>
            </div>
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
              <div
                className="bg-sky-400 transition-all duration-300"
                style={{ width: `${pctA}%` }}
              />
              <div
                className="bg-rose-400 transition-all duration-300"
                style={{ width: `${pctB}%` }}
              />
            </div>
          </div>

          {/* Server auto-hint */}
          {!isFinal && prediction.suggestedOutcome && (
            <div className="flex items-center gap-1.5 rounded-md border border-[var(--accent)]/25 bg-[var(--accent)]/10 px-2 py-1 text-[11px] text-[var(--text-primary)]">
              <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent)]" />
              <span className="truncate">
                Подсказка:{' '}
                <strong>
                  {prediction.suggestedOutcome === 'A' ? prediction.optionA : prediction.optionB}
                </strong>
                {prediction.suggestedReason ? ` (${prediction.suggestedReason})` : ''}
              </span>
            </div>
          )}

          {/* Betting controls (only when open) */}
          {prediction.status === 'open' && (
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={Boolean(myBet && myBet.outcome !== 'A')}
                  onClick={() => onSelectOutcome('A')}
                  className={`rounded-md border px-2 py-1 text-[11.5px] font-medium transition-colors duration-150 disabled:opacity-40 ${
                    selectedOutcome === 'A'
                      ? 'border-sky-400/70 bg-sky-500/15 text-sky-300'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {prediction.optionA}
                  {myBet?.outcome === 'A' && (
                    <span className="ml-1 tabular text-[10.5px] opacity-80">({myBet.amount})</span>
                  )}
                </button>
                <button
                  type="button"
                  disabled={Boolean(myBet && myBet.outcome !== 'B')}
                  onClick={() => onSelectOutcome('B')}
                  className={`rounded-md border px-2 py-1 text-[11.5px] font-medium transition-colors duration-150 disabled:opacity-40 ${
                    selectedOutcome === 'B'
                      ? 'border-rose-400/70 bg-rose-500/15 text-rose-300'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {prediction.optionB}
                  {myBet?.outcome === 'B' && (
                    <span className="ml-1 tabular text-[10.5px] opacity-80">({myBet.amount})</span>
                  )}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {[50, 100, 250].map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    disabled={myBalance < 1}
                    onClick={() => onPlaceBet(Math.min(amt, myBalance))}
                    className="rounded border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 tabular text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)] disabled:opacity-35"
                  >
                    +{amt}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={myBalance < 1}
                  onClick={() => onPlaceBet(myBalance)}
                  className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300 transition-colors hover:bg-amber-500/20 disabled:opacity-35"
                >
                  All-in
                </button>
                <div className="ml-auto flex items-center gap-1">
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, myBalance)}
                    value={betAmount}
                    onChange={(e) => onBetAmountChange(e.target.value)}
                    aria-label="Сумма ставки"
                    className="w-16 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-1.5 py-0.5 tabular text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={myBalance < 1}
                    onClick={() => onPlaceBet()}
                    className="rounded bg-[var(--accent)] px-2 py-0.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-35"
                  >
                    Ставить
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Manager controls */}
          {!isFinal && canManage && (
            <div className="flex flex-wrap items-center gap-1 border-t border-[var(--border-hairline)] pt-2">
              {prediction.status === 'open' && (
                <button
                  type="button"
                  onClick={onLock}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  Закрыть приём
                </button>
              )}
              <button
                type="button"
                onClick={() => onResolve('A')}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  prediction.suggestedOutcome === 'A'
                    ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                    : 'border border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
                }`}
              >
                <Check className="h-3 w-3" />
                <span>{prediction.optionA}</span>
              </button>
              <button
                type="button"
                onClick={() => onResolve('B')}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  prediction.suggestedOutcome === 'B'
                    ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                    : 'border border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20'
                }`}
              >
                <Check className="h-3 w-3" />
                <span>{prediction.optionB}</span>
              </button>
              <button
                type="button"
                onClick={onCancel}
                className="ml-auto rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
              >
                Отмена
              </button>
            </div>
          )}

          {/* Resolved / Cancelled summary */}
          {isFinal && (
            <div className="text-[11.5px] text-[var(--text-secondary)]">
              {prediction.refunded ? (
                <span>Все ставки возвращены участникам.</span>
              ) : (prediction.payouts ?? []).some((p) => p.net > 0) ? (
                <span>
                  Победили:{' '}
                  {(prediction.payouts ?? [])
                    .filter((p) => p.net > 0)
                    .sort((a, b) => b.net - a.net)
                    .map((p) => `${p.handle.split('#')[0]} (+${p.net})`)
                    .join(', ')}
                </span>
              ) : (
                <span>Ставок в этом раунде не было.</span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Compact, dismissible pill rendered inside AgentWorkspace header ONLY while a prediction
 * is active (open or locked). Zero visual footprint when idle.
 */
export function PredictionMiniPill() {
  const party = useAdeStore((s) => s.party);
  const dismissedPredictionId = useAdeStore((s) => s.dismissedPredictionId);
  const dismissPredictionPill = useAdeStore((s) => s.dismissPredictionPill);
  const setRightTab = useAdeStore((s) => s.setRightTab);

  const activeSpace = party?.spaces.find((s) => s.id === party.activeSpaceId);
  const prediction = activeSpace?.predictionState?.prediction ?? null;
  const isActive =
    prediction !== null && (prediction.status === 'open' || prediction.status === 'locked');
  const remainingSec = useCountdownSeconds(prediction?.lockAt, prediction?.status === 'open');

  if (!isActive || !prediction || dismissedPredictionId === prediction.id) {
    return null;
  }

  return (
    <div className="inline-flex max-w-[260px] items-center gap-1 rounded-full border border-[var(--accent)]/40 bg-[var(--accent)]/12 pl-2 pr-1 py-0.5 text-[11.5px] text-[var(--text-primary)]">
      <button
        type="button"
        onClick={() => setRightTab('party')}
        className="flex min-w-0 items-center gap-1.5 text-left hover:underline"
        title={`Открыть ставку: ${prediction.question}`}
      >
        <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--accent)]" />
        <span className="truncate font-medium">{prediction.question}</span>
        {prediction.status === 'open' && (
          <span className="shrink-0 tabular text-[10.5px] text-[var(--accent)]">
            {remainingSec}с
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={() => dismissPredictionPill(prediction.id)}
        className="shrink-0 rounded-full p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        title="Скрыть пилюлю ставки"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}
