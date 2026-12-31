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
  Users,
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

const QUICK_BET_CHIPS = [50, 100, 250] as const;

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

function formatOdds(totalPool: number, sidePool: number): string {
  if (totalPool <= 0 || sidePool <= 0) return '—';
  const ratio = totalPool / sidePool;
  return `${ratio >= 10 ? ratio.toFixed(0) : ratio.toFixed(1)}x`;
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

  const myBetOutcome = myBet?.outcome;
  useEffect(() => {
    if (myBetOutcome) setSelectedOutcome(myBetOutcome);
  }, [myBetOutcome]);

  const predictionId = prediction?.id;
  useEffect(() => {
    if (predictionId) {
      setShowCreate(false);
      setCollapsed(false);
    }
  }, [predictionId]);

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

  const handleBet = () => {
    if (!prediction) return;
    const raw = Number.parseInt(betAmount, 10);
    if (!Number.isFinite(raw) || raw < 1) return;
    const clamped = Math.min(raw, myBalance);
    if (clamped < 1) return;
    const outcome = myBet ? myBet.outcome : selectedOutcome;
    void partyBetPrediction(prediction.id, outcome, clamped);
  };

  // IDLE STATE: compact 1-line strip + optional inline create form
  if (!isVisiblePrediction) {
    return (
      <div className="shrink-0 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/50 px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
            <Coins className="h-3.5 w-3.5 text-amber-400" />
            <span className="tabular font-semibold text-[var(--text-primary)]">{myBalance}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <ChallengeWheelToggleButton space={space} />
            <BingoToggleButton space={space} />
            <button
              type="button"
              disabled={!party?.connected}
              onClick={() => setShowCreate((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:border-[var(--accent)]/60 hover:bg-[var(--bg-hover)] disabled:opacity-40"
            >
              {showCreate ? <X className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
              <span>{showCreate ? 'Закрыть' : 'Ставка'}</span>
            </button>
          </div>
        </div>

        {showCreate && (
          <div className="mt-3 space-y-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 text-[12px]">
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPreset(p.id)}
                  className={`rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors duration-150 ${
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
              <div className="space-y-2">
                <input
                  type="text"
                  value={customQuestion}
                  maxLength={160}
                  onChange={(e) => setCustomQuestion(e.target.value)}
                  placeholder="Вопрос ставки..."
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={customA}
                    maxLength={60}
                    onChange={(e) => setCustomA(e.target.value)}
                    placeholder="Вариант A"
                    className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] focus:border-sky-400 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={customB}
                    maxLength={60}
                    onChange={(e) => setCustomB(e.target.value)}
                    placeholder="Вариант B"
                    className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] focus:border-rose-400 focus:outline-none"
                  />
                </div>
              </div>
            ) : (
              <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                {selectedPresetDef.question}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={targetWorktreeId}
                onChange={(e) => setTargetWorktreeId(e.target.value)}
                aria-label="Целевой worktree"
                className="min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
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
                className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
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

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-md px-2.5 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={preset === 'custom' && !customQuestion.trim()}
                onClick={handleCreate}
                className="rounded-md bg-[var(--accent)] px-3.5 py-1 text-[12px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-40"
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
      tools={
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
  tools,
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
  tools?: React.ReactNode;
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
  onPlaceBet: () => void;
  onLock: () => void;
  onResolve: (outcome: PredictionOutcomeKey) => void;
  onCancel: () => void;
  onDismissResolved: () => void;
}) {
  const [manageExpanded, setManageExpanded] = useState(false);

  // Automatically expand manager controls once betting is locked so the host can pick the winner.
  useEffect(() => {
    setManageExpanded(prediction.status === 'locked');
  }, [prediction.id, prediction.status]);

  const totalPool = prediction.poolA + prediction.poolB;
  const pctA = totalPool > 0 ? Math.round((prediction.poolA / totalPool) * 100) : 50;
  const pctB = totalPool > 0 ? 100 - pctA : 50;
  const oddsA = formatOdds(totalPool, prediction.poolA);
  const oddsB = formatOdds(totalPool, prediction.poolB);
  const votersA = prediction.bets.filter((b) => b.outcome === 'A').length;
  const votersB = prediction.bets.filter((b) => b.outcome === 'B').length;
  const isFinal = prediction.status === 'resolved' || prediction.status === 'cancelled';

  const parsedAmount = Number.parseInt(betAmount, 10);
  const effectiveAmount =
    Number.isFinite(parsedAmount) && parsedAmount > 0 ? Math.min(parsedAmount, myBalance) : 0;

  const showManagePanel = !isFinal && canManage && manageExpanded;

  const statusMeta =
    prediction.status === 'open' ? (
      <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--sem-add)]">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--sem-add)]" />
        <span className="tabular">Приём · {remainingSec}с</span>
      </span>
    ) : prediction.status === 'locked' ? (
      <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-amber-400">
        <Lock className="h-3 w-3" />
        <span>Ожидание исхода</span>
      </span>
    ) : prediction.status === 'resolved' ? (
      <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-emerald-400">
        <Trophy className="h-3 w-3" />
        <span>Завершено</span>
      </span>
    ) : (
      <span className="text-[11.5px] font-medium text-[var(--text-muted)]">Отменено</span>
    );

  return (
    <div className="shrink-0 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/40 px-3 py-2.5">
      {/* Compact top toolbar: Wheel, Bingo, Balance */}
      <div className="mb-2.5 flex items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-1.5">{tools}</div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/70 px-2.5 py-0.5 text-[11.5px] text-[var(--text-secondary)]">
          <Coins className="h-3 w-3 text-amber-400" />
          <span className="tabular font-semibold text-[var(--text-primary)]">{myBalance}</span>
        </span>
      </div>

      {/* Twitch-style calm prediction card */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/55 p-3.5 text-[12px]">
        {/* Status & target row */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {statusMeta}
            {prediction.targetWorktreeName && (
              <span className="truncate text-[11px] text-[var(--text-muted)]">
                {prediction.targetWorktreeName}
              </span>
            )}
          </div>
          {isFinal ? (
            <button
              type="button"
              onClick={onDismissResolved}
              className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="Скрыть итог"
              aria-label="Скрыть итог"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onToggleCollapse}
              className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title={collapsed ? 'Развернуть ставку' : 'Свернуть ставку'}
              aria-label={collapsed ? 'Развернуть ставку' : 'Свернуть ставку'}
            >
              {collapsed ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>

        {/* Question */}
        <h3 className="mt-2 text-[13.5px] font-semibold leading-snug tracking-[-0.01em] text-[var(--text-primary)]">
          {prediction.question}
        </h3>

        {!collapsed && (
          <div className="mt-3 space-y-3">
            {/* Crisp two-tone split progress bar */}
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-canvas)]">
              <div
                className="bg-sky-400 transition-[width] duration-300"
                style={{ width: `${pctA}%` }}
              />
              <div
                className="bg-rose-400 transition-[width] duration-300"
                style={{ width: `${pctB}%` }}
              />
            </div>

            {/* Two symmetric Twitch-style outcome cards */}
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  {
                    key: 'A' as const,
                    label: prediction.optionA,
                    pct: pctA,
                    odds: oddsA,
                    pool: prediction.poolA,
                    voters: votersA,
                    accentText: 'text-sky-400',
                    selectedRing: 'border-sky-400/75 bg-sky-500/[0.09]',
                  },
                  {
                    key: 'B' as const,
                    label: prediction.optionB,
                    pct: pctB,
                    odds: oddsB,
                    pool: prediction.poolB,
                    voters: votersB,
                    accentText: 'text-rose-400',
                    selectedRing: 'border-rose-400/75 bg-rose-500/[0.09]',
                  },
                ] as const
              ).map((side) => {
                const isWinner = prediction.winningOutcome === side.key;
                const isSelected = prediction.status === 'open' && selectedOutcome === side.key;
                const lockedByOtherBet =
                  prediction.status === 'open' && Boolean(myBet && myBet.outcome !== side.key);
                const interactive = prediction.status === 'open' && !lockedByOtherBet;
                return (
                  <button
                    key={side.key}
                    type="button"
                    disabled={!interactive}
                    onClick={() => interactive && onSelectOutcome(side.key)}
                    className={`flex flex-col items-start rounded-lg border p-2.5 text-left transition-colors duration-150 ${
                      isWinner
                        ? 'border-emerald-400/70 bg-emerald-500/[0.08]'
                        : isSelected
                          ? side.selectedRing
                          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 hover:border-[var(--border-strong)]'
                    } ${lockedByOtherBet ? 'opacity-45' : ''}`}
                  >
                    <span
                      className={`w-full truncate text-[11.5px] font-medium ${
                        isWinner ? 'text-emerald-400' : side.accentText
                      }`}
                      title={side.label}
                    >
                      {isWinner ? '✓ ' : ''}
                      {side.label}
                    </span>
                    <span className="mt-1 tabular text-[18px] font-bold leading-none tracking-[-0.02em] text-[var(--text-primary)]">
                      {side.pct}%
                    </span>
                    <span className="mt-1.5 flex w-full items-center gap-1.5 truncate tabular text-[10.5px] text-[var(--text-muted)]">
                      <span>{side.odds}</span>
                      <span>·</span>
                      <span>{side.pool}</span>
                      <span className="inline-flex items-center gap-0.5">
                        <Users className="h-2.5 w-2.5" />
                        {side.voters}
                      </span>
                    </span>
                    {myBet?.outcome === side.key && (
                      <span className="mt-1.5 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 tabular text-[10px] font-medium text-[var(--text-primary)]">
                        Твоя: {myBet.amount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Twitch-style betting controls (only when open) */}
            {prediction.status === 'open' && (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5">
                  {QUICK_BET_CHIPS.map((amt) => {
                    const active = parsedAmount === amt;
                    return (
                      <button
                        key={amt}
                        type="button"
                        disabled={myBalance < 1}
                        onClick={() => onBetAmountChange(String(Math.min(amt, myBalance)))}
                        className={`rounded-md border px-2 py-1 tabular text-[11.5px] font-medium transition-colors disabled:opacity-35 ${
                          active
                            ? 'border-[var(--border-strong)] bg-[var(--bg-hover)] text-[var(--text-primary)]'
                            : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {amt}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    disabled={myBalance < 1}
                    onClick={() => onBetAmountChange(String(myBalance))}
                    className={`rounded-md border px-2 py-1 text-[11.5px] font-medium transition-colors disabled:opacity-35 ${
                      myBalance > 0 && parsedAmount === myBalance
                        ? 'border-[var(--border-strong)] bg-[var(--bg-hover)] text-[var(--text-primary)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    Всё
                  </button>
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, myBalance)}
                    value={betAmount}
                    onChange={(e) => onBetAmountChange(e.target.value)}
                    aria-label="Сумма ставки"
                    className="ml-auto w-16 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1 text-right tabular text-[11.5px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                  />
                </div>

                <button
                  type="button"
                  disabled={myBalance < 1 || effectiveAmount < 1}
                  onClick={onPlaceBet}
                  className={`w-full rounded-lg px-3 py-2 text-[12.5px] font-semibold transition-colors disabled:opacity-35 ${
                    selectedOutcome === 'A'
                      ? 'bg-sky-500 text-slate-950 hover:bg-sky-400'
                      : 'bg-rose-500 text-white hover:bg-rose-400'
                  }`}
                >
                  {myBet ? 'Добавить' : 'Поставить'}{' '}
                  <span className="tabular">{effectiveAmount > 0 ? effectiveAmount : ''}</span>
                </button>
              </div>
            )}

            {/* Quiet footer: subtle auto-hint + collapsible manager trigger */}
            {(!isFinal && (prediction.suggestedOutcome || canManage)) && (
              <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] text-[var(--text-muted)]">
                <div className="flex min-w-0 items-center gap-1.5">
                  {prediction.suggestedOutcome && (
                    <>
                      <Sparkles className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                      <span className="truncate">
                        Подсказка:{' '}
                        <span className="font-medium text-[var(--text-secondary)]">
                          {prediction.suggestedOutcome === 'A'
                            ? prediction.optionA
                            : prediction.optionB}
                        </span>
                        {prediction.suggestedReason ? ` · ${prediction.suggestedReason}` : ''}
                      </span>
                    </>
                  )}
                </div>
                {canManage && (
                  <button
                    type="button"
                    onClick={() => setManageExpanded((v) => !v)}
                    className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    aria-expanded={showManagePanel}
                  >
                    <span>Управление</span>
                    {showManagePanel ? (
                      <ChevronUp className="h-3 w-3" />
                    ) : (
                      <ChevronDown className="h-3 w-3" />
                    )}
                  </button>
                )}
              </div>
            )}

            {/* Manager controls (collapsed while open, auto-expanded when locked) */}
            {showManagePanel && (
              <div className="space-y-2 border-t border-[var(--border-hairline)] pt-2.5">
                <div className="text-[11px] text-[var(--text-muted)]">
                  Выбрать победителя:
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => onResolve('A')}
                    className={`inline-flex items-center justify-center gap-1 rounded-md px-2.5 py-1.5 text-[11.5px] font-medium transition-colors ${
                      prediction.suggestedOutcome === 'A'
                        ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                        : 'border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-sky-400/60'
                    }`}
                  >
                    <Check className="h-3 w-3 shrink-0" />
                    <span className="truncate">{prediction.optionA}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onResolve('B')}
                    className={`inline-flex items-center justify-center gap-1 rounded-md px-2.5 py-1.5 text-[11.5px] font-medium transition-colors ${
                      prediction.suggestedOutcome === 'B'
                        ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                        : 'border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-rose-400/60'
                    }`}
                  >
                    <Check className="h-3 w-3 shrink-0" />
                    <span className="truncate">{prediction.optionB}</span>
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  {prediction.status === 'open' ? (
                    <button
                      type="button"
                      onClick={onLock}
                      className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                    >
                      Закрыть приём
                    </button>
                  ) : (
                    <span />
                  )}
                  <button
                    type="button"
                    onClick={onCancel}
                    className="rounded-md px-2 py-1 text-[11px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
                  >
                    Отменить ставку
                  </button>
                </div>
              </div>
            )}

            {/* Resolved / Cancelled summary */}
            {isFinal && (
              <div className="border-t border-[var(--border-hairline)] pt-2.5 text-[11.5px] text-[var(--text-secondary)]">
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
  const openPartyChat = useAdeStore((s) => s.openPartyChat);

  const activeSpace = party?.spaces.find((s) => s.id === party.activeSpaceId);
  const prediction = activeSpace?.predictionState?.prediction ?? null;
  const isActive =
    prediction !== null && (prediction.status === 'open' || prediction.status === 'locked');
  const remainingSec = useCountdownSeconds(prediction?.lockAt, prediction?.status === 'open');

  if (!isActive || !prediction || dismissedPredictionId === prediction.id) {
    return null;
  }

  return (
    <div className="inline-flex max-w-[260px] items-center gap-1 rounded-full border border-[var(--accent)]/40 bg-[var(--accent)]/12 py-0.5 pr-1 pl-2 text-[11.5px] text-[var(--text-primary)]">
      <button
        type="button"
        onClick={openPartyChat}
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
