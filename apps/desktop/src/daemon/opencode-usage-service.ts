import { BrowserWindow, session } from 'electron';

export interface OpenCodeGoUsageResult {
  connected: boolean;
  fiveHourPercent: number | null;
  weeklyPercent: number | null;
  monthlyPercent: number | null;
  resetLabel: string | null;
  detail: string;
}

const PARTITION = 'persist:opencode';
const CACHE_TTL_MS = 5 * 60_000;

let cachedResult: { ts: number; data: OpenCodeGoUsageResult } | null = null;
let inFlight: Promise<OpenCodeGoUsageResult> | null = null;

function parseQuotaFromText(rawText: string): {
  fiveHour: number | null;
  weekly: number | null;
  monthly: number | null;
  resetLabel: string | null;
} {
  const text = rawText.replace(/\s+/g, ' ');

  const matchPct = (patterns: RegExp[]): number | null => {
    for (const re of patterns) {
      const m = text.match(re);
      if (m?.[1]) {
        const n = Math.round(Number(m[1].replace(',', '.')));
        if (Number.isFinite(n) && n >= 0 && n <= 100) return n;
      }
    }
    return null;
  };

  const fiveHour = matchPct([
    /(?:за\s+5\s+час(?:ов|а)?|5[\s-]?hour|5h|rolling)[^%]{0,60}?(\d{1,3}(?:[.,]\d+)?)\s*%/i,
    /(\d{1,3}(?:[.,]\d+)?)\s*%[^.]{0,30}?(?:за\s+5\s+час|5[\s-]?hour|5h)/i,
  ]);
  const weekly = matchPct([
    /(?:за\s+недел[юи]|weekly|7[\s-]?day|7d|week)[^%]{0,60}?(\d{1,3}(?:[.,]\d+)?)\s*%/i,
    /(\d{1,3}(?:[.,]\d+)?)\s*%[^.]{0,30}?(?:за\s+недел|weekly|7[\s-]?day|7d)/i,
  ]);
  const monthly = matchPct([
    /(?:за\s+месяц|monthly|30[\s-]?day|30d|month|go\s+использовано)[^%]{0,60}?(\d{1,3}(?:[.,]\d+)?)\s*%/i,
    /(\d{1,3}(?:[.,]\d+)?)\s*%[^.]{0,30}?(?:за\s+месяц|monthly|30[\s-]?day|30d)/i,
  ]);

  let resetLabel: string | null = null;
  const ruResetMatch = text.match(
    /сброс\s+через\s+(\d+\s*(?:д|ч|мин)(?:\s+\d+\s*(?:ч|мин))?)/i,
  );
  const enResetMatch = text.match(
    /resets?\s+(?:in\s+)?(\d+\s*(?:h|hr|hrs|hour|hours|d|day|days)(?:\s+\d+\s*(?:m|min|mins))?|\d+\s*(?:m|min|mins))/i,
  );
  if (ruResetMatch?.[1]) {
    resetLabel = ruResetMatch[1].trim();
  } else if (enResetMatch?.[1]) {
    resetLabel = enResetMatch[1]
      .replace(/hours?|hrs?/gi, 'ч')
      .replace(/mins?|minutes?/gi, 'мин')
      .replace(/days?/gi, 'д')
      .trim();
  }

  return { fiveHour, weekly, monthly, resetLabel };
}

async function hasOpenCodeSession(): Promise<boolean> {
  try {
    const ses = session.fromPartition(PARTITION);
    const cookies = await ses.cookies.get({ domain: 'opencode.ai' });
    return cookies.length > 0;
  } catch {
    return false;
  }
}

async function scrapeFromHiddenWindow(): Promise<OpenCodeGoUsageResult> {
  const loggedIn = await hasOpenCodeSession();
  if (!loggedIn) {
    return {
      connected: false,
      fiveHourPercent: null,
      weeklyPercent: null,
      monthlyPercent: null,
      resetLabel: null,
      detail: 'Нажми «Войти», чтобы видеть квоту OpenCode Go',
    };
  }

  const win = new BrowserWindow({
    width: 1100,
    height: 760,
    show: false,
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  try {
    const loadPage = (url: string) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 7000);
        win.webContents.once('did-finish-load', () => {
          setTimeout(() => {
            clearTimeout(timer);
            resolve();
          }, 2200);
        });
        void win.loadURL(url).catch(() => {
          clearTimeout(timer);
          resolve();
        });
      });

    await loadPage('https://opencode.ai/zen');

    const currentUrl = win.webContents.getURL();
    if (/\/(login|auth|sign-in)/i.test(currentUrl)) {
      return {
        connected: false,
        fiveHourPercent: null,
        weeklyPercent: null,
        monthlyPercent: null,
        resetLabel: null,
        detail: 'Сессия OpenCode истекла — войди снова',
      };
    }

    // Try clicking or navigating to Go/Usage tab if present in workspace console
    const firstText = String(
      await win.webContents
        .executeJavaScript('document.body ? document.body.innerText : ""', true)
        .catch(() => ''),
    );
    let parsed = parseQuotaFromText(firstText);

    if (parsed.fiveHour === null && parsed.weekly === null && parsed.monthly === null) {
      const goLink = await win.webContents
        .executeJavaScript(
          `(() => {
            const links = Array.from(document.querySelectorAll('a[href]'));
            const match = links.find(a => /\\/(go|billing|usage)/i.test(a.getAttribute('href') || ''));
            return match ? match.href : null;
          })()`,
          true,
        )
        .catch(() => null);
      if (typeof goLink === 'string' && goLink.startsWith('https://opencode.ai')) {
        await loadPage(goLink);
        const secondText = String(
          await win.webContents
            .executeJavaScript('document.body ? document.body.innerText : ""', true)
            .catch(() => ''),
        );
        parsed = parseQuotaFromText(secondText);
      }
    }

    const hasAny =
      parsed.fiveHour !== null || parsed.weekly !== null || parsed.monthly !== null;

    return {
      connected: true,
      fiveHourPercent: parsed.fiveHour,
      weeklyPercent: parsed.weekly,
      monthlyPercent: parsed.monthly,
      resetLabel: parsed.resetLabel,
      detail: hasAny
        ? parsed.resetLabel
          ? `Сброс через ${parsed.resetLabel}`
          : 'OpenCode Go подключён'
        : 'Подключён (нет активной подписки Go или страница изменилась)',
    };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

export async function fetchOpenCodeGoUsage(forceRefresh = false): Promise<OpenCodeGoUsageResult> {
  if (!forceRefresh && cachedResult && Date.now() - cachedResult.ts < CACHE_TTL_MS) {
    return cachedResult.data;
  }
  if (inFlight) return inFlight;

  inFlight = scrapeFromHiddenWindow()
    .then((data) => {
      cachedResult = { ts: Date.now(), data };
      return data;
    })
    .catch(() => ({
      connected: false,
      fiveHourPercent: null,
      weeklyPercent: null,
      monthlyPercent: null,
      resetLabel: null,
      detail: 'Не удалось прочитать квоту OpenCode Go',
    }))
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

export function openOpenCodeLoginWindow(parent: BrowserWindow | null): Promise<OpenCodeGoUsageResult> {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 980,
      height: 720,
      parent: parent ?? undefined,
      modal: false,
      title: 'Вход в OpenCode Go — закрой окно после входа',
      backgroundColor: '#111210',
      autoHideMenuBar: true,
      webPreferences: {
        partition: PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    void win.loadURL('https://opencode.ai/zen');

    win.on('closed', () => {
      cachedResult = null;
      void fetchOpenCodeGoUsage(true).then(resolve);
    });
  });
}

export async function disconnectOpenCode(): Promise<void> {
  cachedResult = null;
  const ses = session.fromPartition(PARTITION);
  await ses.clearStorageData();
}
