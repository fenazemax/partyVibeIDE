<div align="center">

# PartyVibeIDE

**面向好友组队协作的 AI Agent 开发环境（ADE），专为多人 Party Vibecoding 打造。**

[English](./README.md) · [Русский](./README.ru.md) · [中文](./README.zh.md)

[下载最新版本](https://github.com/fenazemax/partyVibeIDE/releases/latest) · [自托管中继服务器](#自托管中继服务器)

</div>

---

## 什么是 PartyVibeIDE？

**PartyVibeIDE** 将原本单人的 AI 编程体验变成适合 2–6 位好友的实时多人协作会话。

每位成员都在**自己的本地电脑**上运行 **git worktree** 和 **本地 CLI Agent**（Claude Code、Codex CLI、Antigravity CLI、OpenCode、Kimi CLI 或任意 PTY 终端）。无需共享 API 账号、无需昂贵的云服务器，也无需 Hamachi / RadminVPN —— 轻量级中继服务器负责同步组队状态、转发共享内容与 WebRTC 信令。

### 核心功能

| 模块 | 功能说明 |
| :--- | :--- |
| **本地优先 ADE** | 新文件夹自动执行 `git init`，按任务隔离 `git worktree`，基于 `chokidar` 的实时 Diff 视图（Unified / Split），文件树与快速编辑，一键在 VS Code / Cursor 中打开 |
| **BYO Agent 与用量面板** | 内置 **Claude Code**、**Codex CLI**、**Antigravity CLI**、**OpenCode**、**Kimi CLI** 及 **Universal PTY** 适配器，侧边栏实时展示本地 **Agent Usage** Token 消耗与配额 |
| **OpenCode v2** | 原生聊天使用本机 OpenCode v2 中已配置的服务商和模型，每个 worktree 都能恢复各自的会话。**Agent Usage** 面板中的 **OpenCode Go** 登录是独立的可选项，仅用于查看配额。 |
| **PTY 终端** | 切换面板或 worktree 时，Agent 终端和 Shell 终端会继续运行；重启应用后不会恢复。 |
| **联机资料与好友系统** | 永久 `nick#1234` 标签、自定义头像（客户端自动压缩为 `128×128` WebP）、在线状态、可选密码/PIN、支持 `VIBE-XXXX` 邀请码的协作空间，以及房间内一键加好友 |
| **实时观战模式** | 实时查看好友共享的 worktree 与 Agent 输出（严格只读，无法干扰对方 Agent），Google Docs 风格的右上角在线观战头像栈，房主离线时可查看缓存历史，支持对 Agent 不可见的侧边评论与表情回应 |
| **仅共享 Diff** | 只共享变更行及其上下文。观战者无法查看 Agent 聊天、浏览文件、获取快照或使用隧道。 |
| **聊天画布与 Figma 批注** | 直接在 ChatUI 上方涂鸦（随聊天滚动锚定坐标）、自动消失的激光笔、实时好友光标，以及支持一键删除的 **Figma 风格任意位置图钉评论** |
| **预览与运行好友代码** | 通过内置 Chromium（`WebContentsView`）实时隧道访问好友本地 `localhost` 开发服务器，一键 **“拉取快照到本地”** 运行，支持需房主审批的白名单 `npm run` 脚本远程执行 |
| **WebRTC 窗口直播与语音** | 通过 WebRTC P2P 直接推流任意原生窗口（Godot、游戏、桌面应用、网页），支持 `720p 30fps` / `1080p 60fps` 与系统音频，可在右侧标签页、全屏或可拖拽 **画中画（PiP）小窗** 观看，并内置 **WebRTC 语音房** |
| **本地 CodeGraph** | 新建或打开项目时自动在本地初始化 `.codegraph/`，支持一键同步代码知识图谱（无需 Docker 或 GCP） |
| **默认隐私保护** | 文件所有者的客户端会拦截 `.env`、`*.pem`、`*.key`、`id_rsa` 等文件，并对共享文件内容、Diff 和 Agent 输出中识别出的令牌进行脱敏。 |

---

## 系统架构

```mermaid
flowchart LR
    subgraph PC_A["房主电脑（本地优先）"]
        A_UI["Electron + React UI + 画布"]
        A_GIT["Git Worktrees + 文件监听"]
        A_AG["本地 CLI Agents（BYO）"]
        A_DEV["本地 Dev Server / Godot 窗口"]
    end

    subgraph RELAY["轻量中继服务器（Fastify + WS）"]
        R_AUTH["个人资料、头像与好友（nick#1234）"]
        R_WS["房间、聊天、Diff 与 HTTP 隧道转发"]
        R_SIG["WebRTC 信令（语音与窗口推流）"]
    end

    subgraph PC_B["好友电脑（观战者）"]
        B_UI["观战界面 + 画布 + PiP 直播"]
        B_BR["内置 Chromium（WebContentsView）"]
        B_PRX["本地隧道代理（127.0.0.1）"]
    end

    PC_A <-->|"WSS"| RELAY
    PC_B <-->|"WSS"| RELAY
    PC_A <-->|"直连 P2P WebRTC（语音 + 窗口视频流）"| PC_B
```

---

## 快速开始

**与好友一起使用 OpenCode：** 每位成员都需要在自己的电脑上安装 OpenCode v2 并配置自己的模型服务商。打开本地 worktree，选择 **OpenCode → 聊天**，然后选择模型或保留默认选项。点击**新建聊天**即可另开会话，原会话仍保留在 OpenCode 中。要与好友同时运行各自的智能体，请选择自己的本地 worktree。旁观好友的 worktree 时，只能查看对方的智能体对话。

### 1. 下载桌面客户端

从 [GitHub Releases 下载最新版本](https://github.com/fenazemax/partyVibeIDE/releases/latest)。**`v0.9.0` 没有内置更新客户端。** 如果你正在使用此版本，请先手动安装 `v0.9.1` 或更高版本，才能收到更新通知。

**更新通知：** 从 `v0.9.1` 起，以下打包版本会自动检查 GitHub Releases 上是否有新版本。发现新版本时，顶部栏会显示 **Update** 按钮。你也可以在个人资料中手动检查更新。点击 **Update** 会在浏览器中打开该版本的 GitHub 官方发布页。IDE 不会下载或运行更新程序。

> **未签名构建：** 当前发布的版本沿用原有的应用标识符（`dev.partyvibe.ide`）。独立的签名更新渠道尚未启用。安装前，请确认该版本来自 GitHub 上的 `fenazemax/partyVibeIDE` 仓库，并备份项目和应用的本地数据。请勿关闭操作系统的安全防护。

**手动安装或更新：** 下载对应的文件，退出 PartyVibeIDE，然后按以下步骤操作：

- **macOS arm64（Apple Silicon）：** 打开 `.dmg`，将 `PartyVibeIDE.app` 拖入“应用程序”文件夹。如有旧版，请替换。
- **Windows x64（安装版）：** 运行文件名以 `-setup.exe` 结尾的安装程序。
- **Windows x64（便携版）：** 将文件名以 `-portable.exe` 结尾的文件保存到所需文件夹。如有旧版，请替换原来的可执行文件。

打包版本中的 **TUI** 预览（里程碑 2）仍默认关闭。如需启用，请在启动前设置 `PARTYVIBE_TUI=1`。

### 2. 从源码运行（开发模式）

**环境要求（与发布 CI 一致）：** Node.js 22、`pnpm` 11.24.0、Git。

开发和构建桌面端还需要最新稳定版 Rust 工具链（含 Cargo）来编译原生 TUI。打包后的桌面端已内置 TUI，用户无需额外安装运行时。仅运行中继服务器不需要 Rust。

```bash
git clone https://github.com/fenazemax/partyVibeIDE.git
cd partyVibeIDE
pnpm install --frozen-lockfile
# 首次启动前构建 shared 和 agent-adapters
pnpm typecheck

# 同时启动中继服务器和桌面端，并监听本地包的变更以自动构建
pnpm dev

# 或在不同终端中分别启动，不自动构建本地包
pnpm dev:server
pnpm dev:desktop
```

**TUI 预览（里程碑 2）：** 开发模式下，本地 worktree 默认显示 **TUI** 标签页。在运行 `pnpm dev:desktop` 前设置 `PARTYVIBE_TUI=0` 可隐藏该标签页（构建仍需 Rust）。打包后的桌面端只有在启动前设置 `PARTYVIBE_TUI=1` 才会启用该标签页。

- **本地演示。** 每个 worktree 的首个会话默认为本地演示，只模拟回复，不调用模型。输入 `/demo` 可新建演示会话。按 `Ctrl+P` 打开命令列表，用 `/help` 查看快捷键，用 `/stop` 停止回复。`/themes` 提供 Lucent Orange（默认）、Black 和 White 三种主题。
- **连接 ChatGPT。** 输入 `/connect` 或 `/accounts`，选择 **Continue with ChatGPT**，在浏览器中完成 OAuth 授权。用 `/models` 选择该账号可用的模型。账号须有符合条件的 ChatGPT 套餐。请求会消耗套餐额度或积分。输入 `/usage` 可打开 ChatGPT 设置，管理用量。
- **会话。** `/new` 新建空白会话，沿用当前账号和模型，或保持演示模式。用 `/sessions` 切换会话。切换账号或从已有消息的演示会话连接 ChatGPT 时，TUI 会另开会话。
- **隐私。** 使用 ChatGPT 时，TUI 会将你的提示词和当前会话最近几轮完整的问答发送给 OpenAI。TUI 对话不通过中继服务器共享。凭据由操作系统的安全存储机制保护，但本地 SQLite 会话历史（`userData/tui/sessions.sqlite`）**未加密**。草稿仅保存在内存中，关闭面板即丢失。
- **文件访问。** 普通提问无法使用文件系统工具。输入 `/inspect <问题>` 后，ChatGPT 仅可在该轮对话中请求列出当前 worktree 内的目录条目或读取文本文件，合计最多六次。每个路径都需在系统对话框中单独确认。选择 **Allow once** 会将列出的名称或读取的文本发送给 ChatGPT。不支持写入文件或执行 Shell 命令。
- **退出登录。** 在 `/accounts` 中选中账号，按 `S`，再按 `Y` 确认。退出后会保留本地历史。如果无法确认授权已撤销，请在 ChatGPT 设置中断开连接。

运行 `pnpm test` 可执行隔离的回归测试，运行 `pnpm test:tui` 可测试原生 TUI。在有图形界面的 POSIX 系统上，`pnpm test:desktop` 会启动两个真实的 Shell 和私有 TUI 来测试构建后的桌面应用。ChatGPT 测试会离线模拟登录和模型回复，不会消耗套餐额度或积分。

桌面端默认关闭远程调试（CDP），仅在启动前将 `PARTYVIBE_CDP_PORT` 设为有效端口（1–65535）时启用。

### 3. 打包桌面安装包

```bash
pnpm dist:win   # 在 Windows 上构建 NSIS 安装包与便携版 .exe
pnpm dist:mac   # 在 macOS 上构建 .dmg
```

---

## 自托管中继服务器

**请同时更新中继服务器和桌面客户端**，确保“仅共享 Diff”的限制生效。连接中断时，客户端会将共享的 worktree 标记为离线并自动重试，重连后重新同步状态。

中继服务器可转发脱敏后的共享文件内容和 Diff、worktree 快照及 HTTP 隧道数据。服务器会将用户资料、头像、协作空间、变更摘要以及限量缓存的聊天消息和 Agent 事件写入磁盘。

请持久化 `PARTYVIBE_DATA_DIR` 目录（默认为 `./data`，Docker 中为 `/data`）。未设置 `PARTYVIBE_SECRET` 时，更新后的服务器会在此目录中自动生成并复用本地密钥。原先使用内置默认密钥的用户需重新登录一次。

### 方式一：Docker Compose

```bash
docker compose up -d --build
```

### 方式二：Node.js 22 + systemd

```bash
pnpm install --filter @partyvibe/shared... --filter @partyvibe/server...
pnpm --filter @partyvibe/shared build
pnpm --filter @partyvibe/server build

HOST=0.0.0.0 PORT=4780 node apps/server/dist/index.js
```

本机测试时，访问 `GET http://127.0.0.1:4780/health` 验证状态，然后在 **Party** 标签页填入 `http://127.0.0.1:4780`。连接远程中继时，请使用受信任且支持 WebSocket 的 HTTPS 地址，并在个人资料中设置密码。对于未设置密码的账号，任何知道用户标签的人都可以登录。

---

## 仓库目录结构

```text
partyVibeIDE/
├── apps/
│   ├── desktop/              # Electron 35 + Vite + React 19 + Tailwind v4 + 本地 Node 守护进程
│   ├── server/               # Fastify + WebSocket 中继、认证、头像存储与 WebRTC 信令
│   └── tui/                  # 用 Rust 编写的桌面端原生终端界面
├── packages/
│   ├── shared/               # 共享 TypeScript 类型、Zod 协议校验与密钥脱敏
│   └── agent-adapters/       # 本地 CLI Agent 自动检测与 NDJSON 输出标准化
├── docker-compose.yml        # 一键部署中继服务器
```

## 许可协议

[PolyForm Small Business License 1.0.0](./LICENSE)。

个人和小型企业可免费使用：员工及独立承包商少于 100 人，且上一纳税年度总营收低于 1,000,000 美元。大型组织需要商业许可 — 参见 [COMMERCIAL.md](./COMMERCIAL.md)。
