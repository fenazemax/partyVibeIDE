<div align="center">

# PartyVibeIDE

**Кооперативная ADE (Agentic Development Environment) для пати-вайбкодинга с друзьями.**

[English](./README.md) · [Русский](./README.ru.md) · [中文](./README.zh.md)

[Скачать последний релиз](https://github.com/fenazemax/partyVibeIDE/releases) · [Селф-хост сервера](#селф-хост-релей-сервера)

</div>

---

## Что такое PartyVibeIDE?

**PartyVibeIDE** превращает одиночную работу с AI-агентами в живую кооперативную сессию для компании из 2–6 друзей.

У каждого участника — **свои локальные git worktree** и **свои локальные CLI-агенты** (Claude Code, Codex CLI, Antigravity CLI, OpenCode, Kimi CLI или любой терминал через PTY). Никаких общих аккаунтов с риском бана, никаких дорогих облачных VM и никаких Hamachi/RadminVPN — лёгкий релей-сервер отвечает только за профили, друзей, пространства, присутствие и WebRTC-сигналинг.

### Основные возможности

| Раздел | Возможности |
| :--- | :--- |
| **Локальная ADE** | Автоматический `git init` для новых папок, изолированные `git worktree` под каждую задачу, живой Diff-вьювер (`chokidar`, Unified / Split), дерево файлов + редактор, открытие в VS Code / Cursor в 1 клик |
| **BYO-агенты и Usage** | Адаптеры для **Claude Code**, **Codex CLI**, **Antigravity CLI**, **OpenCode**, **Kimi CLI** и **Universal PTY**, плюс панель **Usage агентов** с реальными локальными токенами и лимитами |
| **Онлайн, профили и друзья** | Постоянный тег `nick#1234`, загрузка аватарки (`128×128` WebP), статус, опциональный пароль/PIN, пространства с инвайт-кодами `VIBE-XXXX` и добавление в друзья в 1 клик прямо из комнаты |
| **Режим зрителя** | Наблюдение за worktree друга в реальном времени (строго read-only для его агента), стек аватарок зрителей в духе Google Docs с их активностью, кеш истории чата в офлайне, сайд-комментарии и реакции (невидимы для агента) |
| **Оверлей-Canvas и пины** | Рисование прямо поверх ChatUI с привязкой к скроллу, исчезающий лазер, живые курсоры друзей и **Figma-пины комментариев** в любую точку чата (с удалением в 1 клик) |
| **Запуск и превью кода друга** | Живой HTTP-туннель к `localhost` dev-серверу друга во встроенном Chromium (`WebContentsView` + CDP), кнопка **«Забрать к себе»** для локального запуска и whitelisted-скрипты `npm run` с апрувом овнера |
| **WebRTC-стрим окон и голос** | P2P-трансляция любого окна (Godot, игры, приложения, сайты) в `720p 30fps` / `1080p 60fps` + звук — во вкладку, на весь экран или в перетаскиваемое **мини-окно (PiP)**, плюс встроенный **WebRTC голосовой чат** |
| **Интеграция SpannerCG** | Автоматическое создание `spannercg.json` и синхронизация графа кода при добавлении или создании любого проекта |
| **Приватность по умолчанию** | `.env*`, ключи (`*.pem`, `*.key`, `id_rsa`) и секреты блокируются на машине овнера; API-токены автоматически маскируются до отправки в сеть |

---

## Архитектура

```mermaid
flowchart LR
    subgraph PC_A["ПК Овнера (Local-First)"]
        A_UI["Electron + React UI + Canvas"]
        A_GIT["Git Worktrees + FS Watcher"]
        A_AG["Локальные CLI-агенты (BYO)"]
        A_DEV["Dev Server / Окно Godot"]
    end

    subgraph RELAY["Лёгкий Relay-сервер (Fastify + WS)"]
        R_AUTH["Профили, аватарки и друзья (nick#1234)"]
        R_WS["Комнаты, чат, Diff и HTTP-туннель"]
        R_SIG["WebRTC-сигналинг (голос и стрим)"]
    end

    subgraph PC_B["ПК Друга (Зритель)"]
        B_UI["Режим зрителя + Canvas + PiP-стрим"]
        B_BR["Встроенный Chromium (WebContentsView)"]
        B_PRX["Локальный Tunnel Proxy (127.0.0.1)"]
    end

    PC_A <-->|"WSS"| RELAY
    PC_B <-->|"WSS"| RELAY
    PC_A <-->|"Прямой P2P WebRTC (голос + видеострим)"| PC_B
```

---

## Быстрый старт

### 1. Скачать готовое приложение
Скачай установщик для **Windows** (`.exe` setup или portable) или **macOS** (`.dmg`, нативно под Apple Silicon M1–M4) со страницы [GitHub Releases](https://github.com/fenazemax/partyVibeIDE/releases).

> **Важно при первом запуске (сборки без платной подписи):**
> - **Windows:** если SmartScreen покажет предупреждение, нажми **«Подробнее» → «Выполнить в любом случае»** (один раз).
> - **macOS (M1–M4):** перетащи `PartyVibeIDE.app` в папку **Applications**, затем **один раз** выполни в Терминале:
>   ```bash
>   xattr -cr /Applications/PartyVibeIDE.app
>   ```

### 2. Запуск из исходников (разработка)

**Требования:** Node.js 22+, `pnpm` 11+, Git.

```bash
git clone https://github.com/fenazemax/partyVibeIDE.git
cd partyVibeIDE
pnpm install

# Запустить локальный релей-сервер и Electron-приложение вместе
pnpm dev

# Или по отдельности
pnpm dev:server
pnpm dev:desktop
```

### 3. Сборка установщиков

```bash
pnpm dist:win   # Windows NSIS-установщик + portable .exe
pnpm dist:mac   # macOS .dmg
```

---

## Селф-хост релей-сервера

Релей-сервер потребляет ~40–60 МБ RAM и хранит только профили, аватарки, метаданные комнат и ограниченный кеш последних сообщений (исходный код и видео-трафик на сервере не хранятся).

### Вариант А: Docker Compose

```bash
PARTYVIBE_SECRET="$(openssl rand -hex 32)" docker compose up -d --build
```

### Вариант Б: Node.js 22 + systemd

```bash
pnpm install --filter @partyvibe/shared... --filter @partyvibe/server...
pnpm --filter @partyvibe/shared build
pnpm --filter @partyvibe/server build

HOST=0.0.0.0 PORT=4780 PARTYVIBE_SECRET="твой-секрет" node apps/server/dist/index.js
```

Проверь `GET http://<твой-сервер>:4780/health` и укажи `http://<твой-сервер>:4780` во вкладке **«Пати»** внутри PartyVibeIDE.

---

## Структура монорепозитория

```text
partyVibeIDE/
├── apps/
│   ├── desktop/              # Electron 35 + Vite + React 19 + Tailwind v4 + локальный Node-демон
│   └── server/               # Fastify + WebSocket релей, профили, аватарки, WebRTC-сигналинг
├── packages/
│   ├── shared/               # Общие TypeScript-типы, Zod-схемы, маскировка секретов
│   └── agent-adapters/       # Автодетект CLI-агентов и парсинг NDJSON-потоков
├── docker-compose.yml        # Запуск релей-сервера в 1 команду
└── spannercg.json            # Конфигурация графа кода SpannerCG
```

## Лицензия

MIT
