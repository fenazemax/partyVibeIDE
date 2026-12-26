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
let lastConsoleUrl: string | null = null;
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

function buildResultFromParsed(parsed: ReturnType<typeof parseQuotaFromText>): OpenCodeGoUsageResult {
  const hasAny = parsed.fiveHour !== null || parsed.weekly !== null || parsed.monthly !== null;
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
      : 'Подключён — открой «Войти» и перейди в Go subscription',
  };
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

async function waitForQuotaText(win: BrowserWindow, timeoutMs = 10_000): Promise<ReturnType<typeof parseQuotaFromText>> {
  const deadline = Date.now() + timeoutMs;
  let lastParsed = { fiveHour: null, weekly: null, monthly: null, resetLabel: null } as ReturnType<
    typeof parseQuotaFromText
  >;

  while (Date.now() < deadline && !win.isDestroyed()) {
    const text = String(
      await win.webContents
        .executeJavaScript('document.body ? document.body.innerText : ""', true)
        .catch(() => ''),
    );
    const parsed = parseQuotaFromText(text);
    lastParsed = parsed;
    if (parsed.fiveHour !== null || parsed.weekly !== null || parsed.monthly !== null) {
      return parsed;
    }
    await new Promise((r) => setTimeout(r, 600));
  }
  return lastParsed;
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
    width: 1180,
    height: 800,
    show: false,
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  try {
    const targetUrl = lastConsoleUrl || 'https://opencode.ai/zen';
    void win.loadURL(targetUrl).catch(() => {});

    let parsed = await waitForQuotaText(win, 9000);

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

    if (currentUrl.includes('/workspace/')) {
      lastConsoleUrl = currentUrl;
    }

    if (parsed.fiveHour === null && parsed.weekly === null && parsed.monthly === null) {
      const goLink = await win.webContents
        .executeJavaScript(
          `(() => {
            const links = Array.from(document.querySelectorAll('a[href]'));
            const match = links.find(a => /\\/(go|billing|usage|workspace)/i.test(a.getAttribute('href') || ''));
            return match ? match.href : null;
          })()`,
          true,
        )
        .catch(() => null);
      if (typeof goLink === 'string' && goLink.startsWith('https://opencode.ai')) {
        void win.loadURL(goLink).catch(() => {});
        parsed = await waitForQuotaText(win, 7000);
        const afterUrl = win.webContents.getURL();
        if (afterUrl.includes('/workspace/')) lastConsoleUrl = afterUrl;
      }
    }

    return buildResultFromParsed(parsed);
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

export function openOpenCodeLoginWindow(
  parent: BrowserWindow | null,
): Promise<OpenCodeGoUsageResult> {
  return new Promise((resolve) => {
    let capturedBeforeClose: OpenCodeGoUsageResult | null = null;

    const win = new BrowserWindow({
      width: 1020,
      height: 740,
      parent: parent ?? undefined,
      modal: false,
      title: 'OpenCode Console — войди и закрой окно',
      backgroundColor: '#111210',
      autoHideMenuBar: true,
      webPreferences: {
        partition: PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    void win.loadURL(lastConsoleUrl || 'https://opencode.ai/zen');

    // Periodically capture quota directly from the visible window while user is on Console
    const poll = setInterval(() => {
      if (win.isDestroyed()) return;
      const url = win.webContents.getURL();
      if (url.includes('/workspace/')) {
        lastConsoleUrl = url;
      }
      void win.webContents
        .executeJavaScript('document.body ? document.body.innerText : ""', true)
        .then((txt) => {
          const parsed = parseQuotaFromText(String(txt || ''));
          if (parsed.fiveHour !== null || parsed.weekly !== null || parsed.monthly !== null) {
            capturedBeforeClose = buildResultFromParsed(parsed);
            cachedResult = { ts: Date.now(), data: capturedBeforeClose };
          }
        })
        .catch(() => {});
    }, 1500);

    win.on('closed', () => {
      clearInterval(poll);
      if (capturedBeforeClose) {
        resolve(capturedBeforeClose);
      } else {
        cachedResult = null;
        void fetchOpenCodeGoUsage(true).then(resolve);
      }
    });
  });
}

export async function disconnectOpenCode(): Promise<void> {
  cachedResult = null;
  lastConsoleUrl = null;
  const ses = session.fromPartition(PARTITION);
  await ses.clearStorageData();
}
