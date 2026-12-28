import crypto from 'node:crypto';
import type {
  AgentEvent,
  BingoAutoDetector,
  DiffFileSummary,
  PartyBingoCard,
  PartyBingoCell,
  WorktreeVisibility,
} from '@partyvibe/shared';

interface BingoPoolItem {
  text: string;
  detector?: BingoAutoDetector;
}

export const BINGO_POOL: readonly BingoPoolItem[] = [
  { text: 'Агент извинился / написал клише', detector: 'agent_apology' },
  { text: 'Команда или билд упали с ошибкой', detector: 'agent_error' },
  { text: 'Потрогал > 5 файлов за раз', detector: 'diff_over_5' },
  { text: 'Перелопатил > 10 файлов', detector: 'diff_over_10' },
  { text: 'Удалил больше строк, чем написал', detector: 'diff_more_deletions' },
  { text: 'Агент думает дольше 60 секунд', detector: 'long_turn_60s' },
  { text: 'Пошёл чинить баг и сломал 2 других' },
  { text: 'Редактирует тесты вместо кода' },
  { text: 'Завис на npm / pnpm install' },
  { text: 'Забыл импорт или тип в TS' },
  { text: '«Let me check...» 3 раза подряд' },
  { text: 'Переписал рабочий файл с нуля' },
  { text: 'Промпт из 3 слов → 500 строк кода' },
  { text: 'Кто-то забыл расшарить worktree' },
  { text: '«А у меня локально работает!»' },
  { text: 'Спорим про нейминг переменной' },
  { text: 'Агент предложил костыль с setTimeout' },
  { text: 'Кто-то рисует на канвасе вместо кода' },
  { text: 'Чиним CSS-отступ 15 минут' },
  { text: 'Агент удалил нужный кусок кода' },
  { text: '«Сейчас быстренько поправлю»' },
  { text: 'Внезапный рефакторинг не по задаче' },
  { text: 'Сделал TODO вместо реализации' },
  { text: 'Нашли баг глубокой ночью' },
];

export const BINGO_WINNING_LINES: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

const APOLOGY_CLICHE_RE =
  /\b(you'?re absolutely right|i apologize|my apologies|i'?m sorry|sorry about that|good catch)\b|извин|прошу прощения|ты абсолютно прав/i;

export interface BingoActor {
  id: string;
  handle: string;
  avatarColor: string;
}

export interface BingoManagerOptions {
  now?: () => number;
  random?: () => number;
  onStateChange: (spaceId: string, card: PartyBingoCard | null) => void;
  onSummaryChat?: (spaceId: string, actorUserId: string, text: string) => void;
}

export type BingoActionResult = { ok: true } | { ok: false; error: string };

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

function computeCompletedLines(cells: PartyBingoCell[]): number[][] {
  const lines: number[][] = [];
  for (const [a, b, c] of BINGO_WINNING_LINES) {
    if (cells[a]?.checkedBy && cells[b]?.checkedBy && cells[c]?.checkedBy) {
      lines.push([a, b, c]);
    }
  }
  return lines;
}

function cloneCard(card: PartyBingoCard): PartyBingoCard {
  return {
    ...card,
    cells: card.cells.map((c) => ({
      ...c,
      ...(c.checkedBy ? { checkedBy: { ...c.checkedBy } } : {}),
    })),
    completedLines: card.completedLines.map((l) => [...l]),
  };
}

export class BingoManager {
  private readonly cards = new Map<string, PartyBingoCard>();
  private readonly turnStartedByWorktree = new Map<string, number>();
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly onStateChange: (spaceId: string, card: PartyBingoCard | null) => void;
  private readonly onSummaryChat?: (spaceId: string, actorUserId: string, text: string) => void;

  constructor(options: BingoManagerOptions) {
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? (() => Math.random());
    this.onStateChange = options.onStateChange;
    this.onSummaryChat = options.onSummaryChat;
  }

  getCard(spaceId: string): PartyBingoCard | null {
    const card = this.cards.get(spaceId);
    return card ? cloneCard(card) : null;
  }

  hasActiveCard(): boolean {
    for (const card of this.cards.values()) {
      if (card.cells.some((c) => c.checkedBy)) return true;
    }
    return false;
  }

  createNew(spaceId: string, creatorHandle: string): BingoActionResult {
    const withDetector = shuffle(
      BINGO_POOL.filter((item) => item.detector !== undefined),
      this.random,
    );
    const manualOnly = shuffle(
      BINGO_POOL.filter((item) => item.detector === undefined),
      this.random,
    );
    // Pick 3 auto-detectable + 6 manual cells, then shuffle into 3x3
    const picked = shuffle([...withDetector.slice(0, 3), ...manualOnly.slice(0, 6)], this.random);
    const cells: PartyBingoCell[] = picked.map((item, index) => ({
      index,
      text: item.text,
      ...(item.detector ? { detector: item.detector } : {}),
    }));

    const card: PartyBingoCard = {
      id: `bingo_${crypto.randomBytes(6).toString('hex')}`,
      spaceId,
      createdAt: this.now(),
      createdByHandle: creatorHandle,
      cells,
      completedLines: [],
      fullHouse: false,
    };
    this.cards.set(spaceId, card);
    this.onStateChange(spaceId, cloneCard(card));
    return { ok: true };
  }

  toggleCell(params: {
    spaceId: string;
    cardId: string;
    cellIndex: number;
    actor: BingoActor;
  }): BingoActionResult {
    const card = this.cards.get(params.spaceId);
    if (!card || card.id !== params.cardId) {
      return { ok: false, error: 'Карточка Бинго не найдена.' };
    }
    const cell = card.cells[params.cellIndex];
    if (!cell) {
      return { ok: false, error: 'Неверный индекс клетки.' };
    }

    const prevLineKeys = new Set(card.completedLines.map((l) => l.join(',')));
    const prevFullHouse = card.fullHouse;

    if (cell.checkedBy) {
      delete cell.checkedBy;
    } else {
      cell.checkedBy = {
        userId: params.actor.id,
        handle: params.actor.handle,
        avatarColor: params.actor.avatarColor,
        checkedAt: this.now(),
      };
      delete cell.hinted;
      delete cell.hintReason;
    }

    card.completedLines = computeCompletedLines(card.cells);
    card.fullHouse = card.cells.every((c) => Boolean(c.checkedBy));

    const newLines = card.completedLines.filter((l) => !prevLineKeys.has(l.join(',')));
    const achievedFullHouse = card.fullHouse && !prevFullHouse;

    if (newLines.length > 0 || achievedFullHouse) {
      card.lastBingoAt = this.now();
    }

    this.onStateChange(params.spaceId, cloneCard(card));

    if (this.onSummaryChat) {
      const shortName = params.actor.handle.split('#')[0];
      if (achievedFullHouse) {
        this.onSummaryChat(
          params.spaceId,
          params.actor.id,
          `🏆 ФУЛЛ-ХАУС 9/9 в Бинго вайбкодера! Последнюю клетку закрыл ${shortName}`,
        );
      } else if (newLines.length > 0) {
        const lineLabels = newLines[0]!.map((idx) => `«${card.cells[idx]!.text}»`).join(' · ');
        this.onSummaryChat(
          params.spaceId,
          params.actor.id,
          `🎉 БИНГО! Собрана линия (${lineLabels}) — закрыл ${shortName}`,
        );
      }
    }

    return { ok: true };
  }

  editCell(params: {
    spaceId: string;
    cardId: string;
    cellIndex: number;
    text: string;
  }): BingoActionResult {
    const card = this.cards.get(params.spaceId);
    if (!card || card.id !== params.cardId) {
      return { ok: false, error: 'Карточка Бинго не найдена.' };
    }
    const cell = card.cells[params.cellIndex];
    if (!cell) {
      return { ok: false, error: 'Неверный индекс клетки.' };
    }
    if (cell.checkedBy) {
      return { ok: false, error: 'Нельзя редактировать уже закрытую клетку.' };
    }
    const clean = params.text.trim().slice(0, 90);
    if (!clean) {
      return { ok: false, error: 'Текст клетки не может быть пустым.' };
    }
    cell.text = clean;
    delete cell.detector;
    delete cell.hinted;
    delete cell.hintReason;
    this.onStateChange(params.spaceId, cloneCard(card));
    return { ok: true };
  }

  private markHint(spaceId: string, detector: BingoAutoDetector, reason: string): void {
    const card = this.cards.get(spaceId);
    if (!card) return;
    let changed = false;
    for (const cell of card.cells) {
      if (cell.detector === detector && !cell.checkedBy) {
        if (!cell.hinted || cell.hintReason !== reason) {
          cell.hinted = true;
          cell.hintReason = reason;
          changed = true;
        }
      }
    }
    if (changed) {
      this.onStateChange(spaceId, cloneCard(card));
    }
  }

  observeAgentEvent(
    spaceId: string,
    worktreeId: string,
    visibility: WorktreeVisibility,
    event: AgentEvent,
  ): void {
    if (visibility !== 'party') return;

    const now = this.now();
    if (event.type === 'status') {
      if (event.state === 'thinking' || event.state === 'tool_running') {
        if (!this.turnStartedByWorktree.has(worktreeId)) {
          this.turnStartedByWorktree.set(worktreeId, now);
        }
      } else if (event.state === 'idle' || event.state === 'error') {
        const started = this.turnStartedByWorktree.get(worktreeId);
        this.turnStartedByWorktree.delete(worktreeId);
        if (started !== undefined && now - started > 60_000) {
          this.markHint(spaceId, 'long_turn_60s', `Ход занял ${Math.round((now - started) / 1000)}с`);
        }
      }
      if (event.state === 'error') {
        this.markHint(spaceId, 'agent_error', 'Агент завершился с ошибкой');
      }
    } else {
      const started = this.turnStartedByWorktree.get(worktreeId);
      if (started !== undefined && now - started > 60_000) {
        this.markHint(spaceId, 'long_turn_60s', `Ход идёт уже ${Math.round((now - started) / 1000)}с`);
      }
    }

    if (event.type === 'tool_result' && event.exitCode !== undefined && event.exitCode !== 0) {
      this.markHint(spaceId, 'agent_error', `Команда вернула код ${event.exitCode}`);
    }

    if (event.type === 'assistant_text' && APOLOGY_CLICHE_RE.test(event.delta)) {
      this.markHint(spaceId, 'agent_apology', 'Найдена фраза-клише в ответе');
    }
  }

  observeDiffUpdate(spaceId: string, diffSummary: DiffFileSummary[]): void {
    const visible = diffSummary.filter((f) => !f.isSecret);
    if (visible.length > 5) {
      this.markHint(spaceId, 'diff_over_5', `В diff уже ${visible.length} файлов`);
    }
    if (visible.length > 10) {
      this.markHint(spaceId, 'diff_over_10', `В diff уже ${visible.length} файлов`);
    }
    let additions = 0;
    let deletions = 0;
    for (const f of visible) {
      additions += f.additions;
      deletions += f.deletions;
    }
    if (deletions > additions && deletions > 0) {
      this.markHint(spaceId, 'diff_more_deletions', `Удалено -${deletions} vs +${additions}`);
    }
  }
}
