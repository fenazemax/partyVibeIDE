import type { ITheme } from '@xterm/xterm';

export type AppThemeId = 'default' | 'nord' | 'dracula' | 'cursor-dark' | 'black';

export interface AppThemeDefinition {
  id: AppThemeId;
  name: string;
  description: string;
  swatches: [string, string, string, string];
  windowBg: string;
  titleBarSymbol: string;
  terminal: ITheme;
}

export const THEME_STORAGE_KEY = 'partyvibe:theme';

export const APP_THEMES: readonly AppThemeDefinition[] = [
  {
    id: 'default',
    name: 'PartyVibe',
    description: 'Тёплая тёмная тема по умолчанию',
    swatches: ['#111210', '#1d1f1b', '#e85d2a', '#f3f1ea'],
    windowBg: '#111210',
    titleBarSymbol: '#f3f1ea',
    terminal: {
      background: '#111210',
      foreground: '#f3f1ea',
      cursor: '#e85d2a',
      cursorAccent: '#111210',
      selectionBackground: 'rgba(232, 93, 42, 0.35)',
      black: '#1d1f1b',
      red: '#e5534b',
      green: '#38c172',
      yellow: '#d9a036',
      blue: '#6cb6ff',
      magenta: '#d2a8ff',
      cyan: '#56d4dd',
      white: '#f3f1ea',
      brightBlack: '#7f7d76',
      brightRed: '#ff7b72',
      brightGreen: '#56d364',
      brightYellow: '#e3b341',
      brightBlue: '#79c0ff',
      brightMagenta: '#e2c5ff',
      brightCyan: '#76e3ea',
      brightWhite: '#ffffff',
    },
  },
  {
    id: 'nord',
    name: 'Nord',
    description: 'Арктическая палитра Polar Night и Frost',
    swatches: ['#2e3440', '#3b4252', '#88c0d0', '#eceff4'],
    windowBg: '#2e3440',
    titleBarSymbol: '#eceff4',
    terminal: {
      background: '#2e3440',
      foreground: '#eceff4',
      cursor: '#88c0d0',
      cursorAccent: '#2e3440',
      selectionBackground: 'rgba(136, 192, 208, 0.3)',
      black: '#3b4252',
      red: '#bf616a',
      green: '#a3be8c',
      yellow: '#ebcb8b',
      blue: '#81a1c1',
      magenta: '#b48ead',
      cyan: '#88c0d0',
      white: '#e5e9f0',
      brightBlack: '#4c566a',
      brightRed: '#bf616a',
      brightGreen: '#a3be8c',
      brightYellow: '#ebcb8b',
      brightBlue: '#81a1c1',
      brightMagenta: '#b48ead',
      brightCyan: '#8fbcbb',
      brightWhite: '#eceff4',
    },
  },
  {
    id: 'dracula',
    name: 'Dracula',
    description: 'Контрастная классика с фиолетовым акцентом',
    swatches: ['#282a36', '#343746', '#bd93f9', '#f8f8f2'],
    windowBg: '#282a36',
    titleBarSymbol: '#f8f8f2',
    terminal: {
      background: '#282a36',
      foreground: '#f8f8f2',
      cursor: '#bd93f9',
      cursorAccent: '#282a36',
      selectionBackground: 'rgba(189, 147, 249, 0.32)',
      black: '#21222c',
      red: '#ff5555',
      green: '#50fa7b',
      yellow: '#f1fa8c',
      blue: '#bd93f9',
      magenta: '#ff79c6',
      cyan: '#8be9fd',
      white: '#f8f8f2',
      brightBlack: '#6272a4',
      brightRed: '#ff6e6e',
      brightGreen: '#69ff94',
      brightYellow: '#ffffa5',
      brightBlue: '#d6acff',
      brightMagenta: '#ff92df',
      brightCyan: '#a4ffff',
      brightWhite: '#ffffff',
    },
  },
  {
    id: 'cursor-dark',
    name: 'Cursor Dark',
    description: 'Чистая VS Code / Cursor палитра',
    swatches: ['#181818', '#222222', '#4f8ff7', '#e4e4e4'],
    windowBg: '#181818',
    titleBarSymbol: '#e4e4e4',
    terminal: {
      background: '#181818',
      foreground: '#e4e4e4',
      cursor: '#4f8ff7',
      cursorAccent: '#181818',
      selectionBackground: 'rgba(79, 143, 247, 0.32)',
      black: '#1f1f1f',
      red: '#f14c4c',
      green: '#4ec9b0',
      yellow: '#dcdcaa',
      blue: '#4f8ff7',
      magenta: '#c586c0',
      cyan: '#9cdcfe',
      white: '#d4d4d4',
      brightBlack: '#6b6b6b',
      brightRed: '#f48771',
      brightGreen: '#6a9955',
      brightYellow: '#e5e510',
      brightBlue: '#6ea8fe',
      brightMagenta: '#d670d6',
      brightCyan: '#b5e8ff',
      brightWhite: '#ffffff',
    },
  },
  {
    id: 'black',
    name: 'Black',
    description: 'Строгий чёрно-белый монохром без яркого акцента',
    swatches: ['#000000', '#141414', '#a3a3a3', '#f5f5f5'],
    windowBg: '#000000',
    titleBarSymbol: '#f5f5f5',
    terminal: {
      background: '#000000',
      foreground: '#f5f5f5',
      cursor: '#e5e5e5',
      cursorAccent: '#000000',
      selectionBackground: 'rgba(255, 255, 255, 0.22)',
      black: '#141414',
      red: '#d16969',
      green: '#6fa87e',
      yellow: '#c9b372',
      blue: '#7a9ec2',
      magenta: '#a88cb8',
      cyan: '#72a8a8',
      white: '#e5e5e5',
      brightBlack: '#6e6e6e',
      brightRed: '#e08585',
      brightGreen: '#8bc299',
      brightYellow: '#deca8e',
      brightBlue: '#9ab9d9',
      brightMagenta: '#c2a8d1',
      brightCyan: '#92c4c4',
      brightWhite: '#ffffff',
    },
  },
];

const THEME_MAP = new Map<AppThemeId, AppThemeDefinition>(
  APP_THEMES.map((t) => [t.id, t]),
);

export function isAppThemeId(value: unknown): value is AppThemeId {
  return typeof value === 'string' && THEME_MAP.has(value as AppThemeId);
}

export function getThemeById(id: string | null | undefined): AppThemeDefinition {
  if (isAppThemeId(id)) return THEME_MAP.get(id)!;
  return APP_THEMES[0]!;
}

export function loadSavedThemeId(): AppThemeId {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (isAppThemeId(raw)) return raw;
  } catch {
    // ignore storage errors
  }
  return 'default';
}

export function applyThemeToDocument(themeId: AppThemeId): AppThemeDefinition {
  const theme = getThemeById(themeId);
  if (typeof document !== 'undefined') {
    if (theme.id === 'default') {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.setAttribute('data-theme', theme.id);
    }
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme.id);
  } catch {
    // ignore storage errors
  }
  try {
    void window.partyvibe?.setWindowTheme?.({
      themeId: theme.id,
      backgroundColor: theme.windowBg,
      symbolColor: theme.titleBarSymbol,
    });
  } catch {
    // ignore in tests / non-electron environments
  }
  return theme;
}
