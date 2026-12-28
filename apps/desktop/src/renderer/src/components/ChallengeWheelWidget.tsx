import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Disc3,
  Pause,
  Play,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { PartyChallengeItem, PartySpace } from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';

const SLICE_COLORS = [
  '#e85d2a',
  '#2563eb',
  '#16a34a',
  '#9333ea',
  '#d97706',
  '#0891b2',
  '#db2777',
  '#4f46e5',
];

function formatCooldown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function useCountdown(targetTs: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!targetTs || targetTs <= Date.now()) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [targetTs]);
  if (!targetTs) return 0;
  return Math.max(0, Math.ceil((targetTs - now) / 1000));
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function slicePath(cx: number, cy: number, r: number, startAngle: number, endAngle: number): string {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;
  return `M ${cx} ${cy} L ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)} Z`;
}

function SvgRoulette({
  items,
  rotationDeg,
  spinning,
}: {
  items: PartyChallengeItem[];
  rotationDeg: number;
  spinning: boolean;
}) {
  const count = Math.max(items.length, 2);
  const step = 360 / count;
  const cx = 100;
  const cy = 100;
  const r = 92;

  return (
    <div className="relative mx-auto flex h-[176px] w-[176px] items-center justify-center select-none">
      {/* Top pointer */}
      <div
        className="pointer-events-none absolute -top-1 left-1/2 z-10 -translate-x-1/2"
        aria-hidden="true"
      >
        <div className="h-0 w-0 border-x-[7px] border-t-[13px] border-x-transparent border-t-[var(--text-primary)] drop-shadow" />
      </div>

      <svg
        viewBox="0 0 200 200"
        className="h-[168px] w-[168px] drop-shadow-sm"
        style={{
          transform: `rotate(${rotationDeg}deg)`,
          transition: spinning
            ? 'transform 2.5s cubic-bezier(0.15, 0.85, 0.25, 1)'
            : 'none',
        }}
      >
        {items.map((item, idx) => {
          const start = idx * step;
          const end = start + step;
          const mid = start + step / 2;
          const labelPos = polarToCartesian(cx, cy, r * 0.68, mid);
          const color = SLICE_COLORS[idx % SLICE_COLORS.length]!;
          return (
            <g key={item.id}>
              <path
                d={slicePath(cx, cy, r, start, end)}
                fill={color}
                fillOpacity={0.86}
                stroke="var(--bg-canvas)"
                strokeWidth="1.5"
              />
              <text
                x={labelPos.x}
                y={labelPos.y}
                fill="#ffffff"
                fontSize={count > 12 ? '8' : '9.5'}
                fontWeight="700"
                textAnchor="middle"
                dominantBaseline="central"
                transform={`rotate(${mid}, ${labelPos.x}, ${labelPos.y})`}
              >
                {idx + 1}
              </text>
            </g>
          );
        })}
        <circle cx={cx} cy={cy} r={18} fill="var(--bg-elevated)" stroke="var(--border-strong)" strokeWidth="2" />
        <text
          x={cx}
          y={cy}
          fill="var(--text-primary)"
          fontSize="12"
          textAnchor="middle"
          dominantBaseline="central"
        >
          🎡
        </text>
      </svg>
    </div>
  );
}

export function ChallengeWheelToggleButton({ space }: { space: PartySpace }) {
  const party = useAdeStore((s) => s.party);
  const challengeWheelOpen = useAdeStore((s) => s.challengeWheelOpen);
  const setChallengeWheelOpen = useAdeStore((s) => s.setChallengeWheelOpen);

  const wheel = space.challengeWheel;
  const activeCount = wheel ? Object.keys(wheel.activeByWorktree).length : 0;
  const myUserId = party?.user?.id;
  const hasPendingForMe = Boolean(
    wheel &&
      myUserId &&
      Object.values(wheel.activeByWorktree).some(
        (ch) => ch.ownerId === myUserId && ch.status === 'pending',
      ),
  );

  return (
    <button
      type="button"
      disabled={!party?.connected}
      onClick={() => setChallengeWheelOpen(!challengeWheelOpen)}
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11.5px] font-medium transition-colors duration-150 disabled:opacity-40 ${
        challengeWheelOpen
          ? 'border-[var(--accent)]/70 bg-[var(--accent)]/15 text-[var(--text-primary)]'
          : hasPendingForMe
            ? 'border-amber-500/60 bg-amber-500/12 text-amber-300 hover:bg-amber-500/20'
            : 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--accent)]/60 hover:bg-[var(--bg-hover)]'
      }`}
      title="Колесо челленджей (opt-in фан-режим)"
    >
      <Disc3 className={`h-3 w-3 ${hasPendingForMe ? 'animate-spin text-amber-400' : 'text-[var(--accent)]'}`} />
      <span>Колесо</span>
      {activeCount > 0 && (
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
      )}
    </button>
  );
}

export function ChallengeWheelDrawer({ space }: { space: PartySpace }) {
  const party = useAdeStore((s) => s.party);
  const activeWorktree = useAdeStore((s) => s.activeWorktree);
  const activeRemoteWorktree = useAdeStore((s) => s.activeRemoteWorktree);
  const challengeWheelOpen = useAdeStore((s) => s.challengeWheelOpen);
  const setChallengeWheelOpen = useAdeStore((s) => s.setChallengeWheelOpen);
  const suggestionsPausedByWorktree = useAdeStore((s) => s.suggestionsPausedByWorktree);
  const toggleSuggestionsPaused = useAdeStore((s) => s.toggleSuggestionsPaused);
  const partyChallengeOptIn = useAdeStore((s) => s.partyChallengeOptIn);
  const partyChallengeSpin = useAdeStore((s) => s.partyChallengeSpin);
  const partyChallengeRespond = useAdeStore((s) => s.partyChallengeRespond);
  const partyChallengeAddItem = useAdeStore((s) => s.partyChallengeAddItem);
  const partyChallengeRemoveItem = useAdeStore((s) => s.partyChallengeRemoveItem);

  const wheel = space.challengeWheel;
  const items = wheel?.items ?? [];
  const myUserId = party?.user?.id;

  const myPublishedWorktree = useMemo(() => {
    if (!myUserId || !activeWorktree) return null;
    return (
      space.worktrees.find(
        (w) => w.ownerId === myUserId && w.localId === activeWorktree.id,
      ) ?? null
    );
  }, [space.worktrees, myUserId, activeWorktree]);

  const myOptInEnabled = Boolean(
    myPublishedWorktree && wheel?.enabledWorktreeIds.includes(myPublishedWorktree.id),
  );
  const mySuggestionsPaused = myPublishedWorktree
    ? (suggestionsPausedByWorktree[myPublishedWorktree.id] ??
      Boolean(myPublishedWorktree.suggestionsPaused))
    : false;

  const eligibleWorktrees = useMemo(() => {
    if (!wheel) return [];
    const enabledSet = new Set(wheel.enabledWorktreeIds);
    return space.worktrees.filter(
      (w) => enabledSet.has(w.id) && w.isOnline && w.visibility === 'party',
    );
  }, [space.worktrees, wheel]);

  const [selectedWorktreeId, setSelectedWorktreeId] = useState<string>('');
  const [poolOpen, setPoolOpen] = useState(false);
  const [newItemText, setNewItemText] = useState('');

  // Synchronized roulette rotation state
  const [rotationDeg, setRotationDeg] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const lastSpinIdRef = useRef<string | null>(wheel?.lastSpin?.spinId ?? null);

  useEffect(() => {
    const spin = wheel?.lastSpin;
    if (!spin || spin.spinId === lastSpinIdRef.current) return;
    lastSpinIdRef.current = spin.spinId;
    const count = Math.max(items.length, 2);
    const step = 360 / count;
    const centerOfWinner = spin.winnerIndex * step + step / 2;
    const desiredMod = (360 - (centerOfWinner % 360)) % 360;
    setSpinning(true);
    setRotationDeg((prev) => {
      const currentMod = ((prev % 360) + 360) % 360;
      const delta = (desiredMod - currentMod + 360) % 360;
      return prev + 5 * 360 + delta;
    });
    const timer = setTimeout(() => setSpinning(false), 2600);
    return () => clearTimeout(timer);
  }, [wheel?.lastSpin, items.length]);

  useEffect(() => {
    if (eligibleWorktrees.length === 0) {
      setSelectedWorktreeId('');
      return;
    }
    if (selectedWorktreeId && eligibleWorktrees.some((w) => w.id === selectedWorktreeId)) {
      return;
    }
    if (
      activeRemoteWorktree &&
      eligibleWorktrees.some((w) => w.id === activeRemoteWorktree.id)
    ) {
      setSelectedWorktreeId(activeRemoteWorktree.id);
      return;
    }
    if (
      myPublishedWorktree &&
      eligibleWorktrees.some((w) => w.id === myPublishedWorktree.id)
    ) {
      setSelectedWorktreeId(myPublishedWorktree.id);
      return;
    }
    setSelectedWorktreeId(eligibleWorktrees[0]!.id);
  }, [eligibleWorktrees, selectedWorktreeId, activeRemoteWorktree, myPublishedWorktree]);

  const targetWorktreeId = selectedWorktreeId || eligibleWorktrees[0]?.id || '';
  const cooldownUntil = targetWorktreeId
    ? wheel?.cooldownUntilByWorktree[targetWorktreeId]
    : undefined;
  const cooldownSec = useCountdown(cooldownUntil);
  const activeForTarget = targetWorktreeId
    ? wheel?.activeByWorktree[targetWorktreeId]
    : undefined;

  if (!challengeWheelOpen) return null;

  const canSpin =
    Boolean(party?.connected) &&
    Boolean(targetWorktreeId) &&
    !activeForTarget &&
    cooldownSec === 0 &&
    !spinning &&
    items.length >= 2;

  const handleAddItem = () => {
    const trimmed = newItemText.trim();
    if (!trimmed) return;
    void partyChallengeAddItem(trimmed);
    setNewItemText('');
  };

  return (
    <div className="shrink-0 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/90 px-3 py-2.5 text-[12px]">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
          <Disc3 className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>Колесо челленджей</span>
        </div>
        <button
          type="button"
          onClick={() => setChallengeWheelOpen(false)}
          className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          title="Закрыть колесо"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Owner Backseat & Opt-In controls for current local worktree */}
      {myPublishedWorktree && (
        <div className="mb-2.5 space-y-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                Фан-режим · {myPublishedWorktree.name}
              </div>
              <div className="text-[10.5px] text-[var(--text-muted)]">
                {myPublishedWorktree.visibility !== 'party'
                  ? 'Доступно только в режиме «Пати»'
                  : myOptInEnabled
                    ? 'Друзья могут крутить колесо для тебя'
                    : 'Выключено (opt-in)'}
              </div>
            </div>
            <button
              type="button"
              disabled={!party?.connected || myPublishedWorktree.visibility !== 'party'}
              onClick={() => void partyChallengeOptIn(myPublishedWorktree.id, !myOptInEnabled)}
              className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-40 ${
                myOptInEnabled
                  ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
                  : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] ring-1 ring-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              {myOptInEnabled ? 'Вкл' : 'Выкл'}
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-1.5">
            <span className="text-[11px] text-[var(--text-secondary)]">
              Приём идей промптов
            </span>
            <button
              type="button"
              disabled={!party?.connected || myPublishedWorktree.visibility !== 'party'}
              onClick={() => void toggleSuggestionsPaused(myPublishedWorktree.id)}
              className={`inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-40 ${
                mySuggestionsPaused
                  ? 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/40'
                  : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] ring-1 ring-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              {mySuggestionsPaused ? (
                <>
                  <Play className="h-2.5 w-2.5" />
                  <span>На паузе</span>
                </>
              ) : (
                <>
                  <Pause className="h-2.5 w-2.5" />
                  <span>Активен</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* SVG Roulette */}
      <SvgRoulette items={items} rotationDeg={rotationDeg} spinning={spinning} />

      {/* Target selector + Spin button */}
      <div className="mt-2.5 space-y-2">
        {eligibleWorktrees.length > 0 ? (
          <div className="flex items-center gap-1.5">
            <select
              value={targetWorktreeId}
              onChange={(e) => setSelectedWorktreeId(e.target.value)}
              className="min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            >
              {eligibleWorktrees.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.ownerHandle.split('#')[0]} / {w.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!canSpin}
              onClick={() => void partyChallengeSpin(targetWorktreeId)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--accent)] px-3 py-1 text-[11.5px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40"
            >
              <Sparkles className="h-3 w-3" />
              <span>
                {spinning
                  ? 'Крутится...'
                  : cooldownSec > 0
                    ? formatCooldown(cooldownSec)
                    : 'Крутить'}
              </span>
            </button>
          </div>
        ) : (
          <div className="rounded-md border border-dashed border-[var(--border-hairline)] px-2.5 py-2 text-center text-[11px] text-[var(--text-muted)]">
            Никто ещё не включил фан-режим для своего worktree
          </div>
        )}

        {/* Active challenge preview for selected target */}
        {activeForTarget && !spinning && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2">
            <div className="flex items-center justify-between gap-2 text-[10.5px] text-amber-300">
              <span>
                {activeForTarget.status === 'accepted' ? 'Принят' : 'Выпал челлендж'} ·{' '}
                {activeForTarget.worktreeName}
              </span>
              <span className="text-[var(--text-muted)]">
                от {activeForTarget.triggeredByHandle.split('#')[0]}
              </span>
            </div>
            <div className="mt-1 text-[12px] font-medium text-[var(--text-primary)]">
              «{activeForTarget.text}»
            </div>
            {myUserId === activeForTarget.ownerId && (
              <div className="mt-2 flex items-center gap-1.5">
                {activeForTarget.status === 'pending' ? (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        void partyChallengeRespond(
                          activeForTarget.worktreeId,
                          activeForTarget.id,
                          'accept',
                        )
                      }
                      className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-500"
                    >
                      <Check className="h-3 w-3" />
                      <span>Принять</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void partyChallengeRespond(
                          activeForTarget.worktreeId,
                          activeForTarget.id,
                          'skip',
                        )
                      }
                      className="rounded border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      Пропустить
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      void partyChallengeRespond(
                        activeForTarget.worktreeId,
                        activeForTarget.id,
                        'complete',
                      )
                    }
                    className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-500"
                  >
                    <Check className="h-3 w-3" />
                    <span>Готово</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Collapsible pool editor */}
        <div className="border-t border-[var(--border-hairline)] pt-1.5">
          <button
            type="button"
            onClick={() => setPoolOpen((v) => !v)}
            className="flex w-full items-center justify-between text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <span>Челленджи в колесе ({items.length})</span>
            {poolOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>

          {poolOpen && (
            <div className="mt-2 space-y-1.5">
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={newItemText}
                  maxLength={120}
                  onChange={(e) => setNewItemText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddItem();
                    }
                  }}
                  placeholder="Добавить свой челлендж..."
                  className="min-w-0 flex-1 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!newItemText.trim() || items.length >= 20}
                  onClick={handleAddItem}
                  className="inline-flex items-center gap-0.5 rounded border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  title="Добавить в колесо"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
              <div className="max-h-36 space-y-1 overflow-y-auto pr-0.5">
                {items.map((item, idx) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-1.5 rounded bg-[var(--bg-canvas)] px-2 py-1 text-[11px]"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="inline-block h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: SLICE_COLORS[idx % SLICE_COLORS.length] }}
                      />
                      <span className="truncate text-[var(--text-secondary)]" title={item.text}>
                        {idx + 1}. {item.text}
                      </span>
                    </span>
                    <button
                      type="button"
                      disabled={items.length <= 2}
                      onClick={() => void partyChallengeRemoveItem(item.id)}
                      className="shrink-0 rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)] disabled:opacity-30"
                      title="Убрать из колеса"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function OwnerChallengeBanner({
  space,
  ownerWorktreeId,
}: {
  space: PartySpace;
  ownerWorktreeId: string;
}) {
  const partyChallengeRespond = useAdeStore((s) => s.partyChallengeRespond);
  const challenge = space.challengeWheel?.activeByWorktree[ownerWorktreeId];
  if (!challenge) return null;

  const isAccepted = challenge.status === 'accepted';

  return (
    <div
      className={`shrink-0 border-t px-4 py-1.5 ${
        isAccepted
          ? 'border-emerald-500/30 bg-emerald-500/10'
          : 'border-amber-500/30 bg-amber-500/10'
      }`}
    >
      <div className="mx-auto flex max-w-[70ch] items-center justify-between gap-2 text-[12px]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-[13px]" aria-hidden="true">
            🎡
          </span>
          <span className="truncate text-[var(--text-primary)]" title={challenge.text}>
            <span className="font-medium text-[var(--text-secondary)]">
              {isAccepted
                ? 'Челлендж на этот промпт: '
                : `Челлендж от ${challenge.triggeredByHandle.split('#')[0]}: `}
            </span>
            {challenge.text}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isAccepted ? (
            <button
              type="button"
              onClick={() =>
                void partyChallengeRespond(challenge.worktreeId, challenge.id, 'complete')
              }
              className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-500"
              title="Отметить выполненным (или снимется автоматически после отправки промпта)"
            >
              <Check className="h-3 w-3" />
              <span>Готово</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() =>
                  void partyChallengeRespond(challenge.worktreeId, challenge.id, 'accept')
                }
                className="inline-flex items-center gap-1 rounded bg-[var(--accent)] px-2 py-0.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                <Check className="h-3 w-3" />
                <span>Принять</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  void partyChallengeRespond(challenge.worktreeId, challenge.id, 'skip')
                }
                className="rounded border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                Пропустить
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
