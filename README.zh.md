<div align="center">

# PartyVibeIDE

**面向好友组队协作的 AI Agent 开发环境（ADE），专为多人 Party Vibecoding 打造。**

[English](./README.md) · [Русский](./README.ru.md) · [中文](./README.zh.md)

[下载最新版本](https://github.com/fenazemax/partyVibeIDE/releases) · [自托管中继服务器](#自托管中继服务器)

</div>

---

## 什么是 PartyVibeIDE？

**PartyVibeIDE** 将原本单人的 AI 编程体验变成适合 2–6 位好友的实时多人协作会话。

每位成员都在**自己的本地电脑**上运行 **git worktree** 和 **本地 CLI Agent**（Claude Code、Codex CLI、Antigravity CLI、OpenCode、Kimi CLI 或任意 PTY 终端）。无需共享 API 账号、无需昂贵的云服务器，也无需 Hamachi / RadminVPN —— 轻量级中继服务器仅负责账号资料、好友关系、房间状态与 WebRTC 信令转发。

### 核心功能

| 模块 | 功能说明 |
| :--- | :--- |
| **本地优先 ADE** | 新文件夹自动执行 `git init`，按任务隔离 `git worktree`，基于 `chokidar` 的实时 Diff 视图（Unified / Split），文件树与快速编辑，一键在 VS Code / Cursor 中打开 |
| **BYO Agent 与用量面板** | 内置 **Claude Code**、**Codex CLI**、**Antigravity CLI**、**OpenCode**、**Kimi CLI** 及 **Universal PTY** 适配器，侧边栏实时展示本地 **Agent Usage** Token 消耗与配额 |
| **联机资料与好友系统** | 永久 `nick#1234` 标签、自定义头像（客户端自动压缩为 `128×128` WebP）、在线状态、可选密码/PIN、支持 `VIBE-XXXX` 邀请码的协作空间，以及房间内一键加好友 |
| **实时观战模式** | 实时查看好友的 worktree 与 Agent 输出（严格只读，无法干扰对方 Agent），Google Docs 风格的右上角在线观战头像栈，房主离线时可查看缓存历史，支持对 Agent 不可见的侧边评论与表情回应 |
| **聊天画布与 Figma 批注** | 直接在 ChatUI 上方涂鸦（随聊天滚动锚定坐标）、自动消失的激光笔、实时好友光标，以及支持一键删除的 **Figma 风格任意位置图钉评论** |
| **预览与运行好友代码** | 通过内置 Chromium（`WebContentsView` + CDP）实时隧道访问好友本地 `localhost` 开发服务器，一键 **“拉取快照到本地”** 运行，支持需房主审批的白名单 `npm run` 脚本远程执行 |
| **WebRTC 窗口直播与语音** | 通过 WebRTC P2P 直接推流任意原生窗口（Godot、游戏、桌面应用、网页），支持 `720p 30fps` / `1080p 60fps` 与系统音频，可在右侧标签页、全屏或可拖拽 **画中画（PiP）小窗** 观看，并内置 **WebRTC 语音房** |
| **SpannerCG 集成** | 新建或添加项目时自动生成 `spannercg.json`，支持一键同步代码知识图谱 |
| **默认隐私保护** | `.env*`、密钥文件（`*.pem`、`*.key`、`id_rsa`）与凭据在房主本地即被拦截，API Token 在发出前自动脱敏 |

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

### 1. 下载桌面客户端
前往 [GitHub Releases](https://github.com/fenazemax/partyVibeIDE/releases) 下载 **Windows**（`.exe` 安装包或便携版）或 **macOS**（`.dmg`，原生支持 Apple Silicon M1–M4）安装包。

> **首次启动说明（未签名构建）：**
> - **Windows：** 若 SmartScreen 弹出提示，点击 **“更多信息” → “仍要运行”**（仅首次）。
> - **macOS（M1–M4）：** 将 `PartyVibeIDE.app` 拖入 **Applications** 后，在终端执行一次以下命令解除隔离：
>   ```bash
>   xattr -cr /Applications/PartyVibeIDE.app
>   ```

### 2. 从源码运行（开发模式）

**环境要求：** Node.js 22+、`pnpm` 11+、Git。

```bash
git clone https://github.com/fenazemax/partyVibeIDE.git
cd partyVibeIDE
pnpm install

# 同时启动本地中继服务器与 Electron 桌面端
pnpm dev

# 或分别启动
pnpm dev:server
pnpm dev:desktop
```

### 3. 打包桌面安装包

```bash
pnpm dist:win   # 构建 Windows NSIS 安装包与便携版 .exe
pnpm dist:mac   # 构建 macOS .dmg
```

---

## 自托管中继服务器

中继服务器仅占用约 40–60 MB 内存，只保存用户资料、头像、房间元数据及有限的聊天缓存（源码与音视频流量均不经过服务器存储）。

### 方式一：Docker Compose

```bash
PARTYVIBE_SECRET="$(openssl rand -hex 32)" docker compose up -d --build
```

### 方式二：Node.js 22 + systemd

```bash
pnpm install --filter @partyvibe/shared... --filter @partyvibe/server...
pnpm --filter @partyvibe/shared build
pnpm --filter @partyvibe/server build

HOST=0.0.0.0 PORT=4780 PARTYVIBE_SECRET="your-secret" node apps/server/dist/index.js
```

访问 `GET http://<你的服务器>:4780/health` 验证状态后，在 PartyVibeIDE 的 **Party** 标签页填入 `http://<你的服务器>:4780` 即可联机。

---

## 仓库目录结构

```text
partyVibeIDE/
├── apps/
│   ├── desktop/              # Electron 35 + Vite + React 19 + Tailwind v4 + 本地 Node 守护进程
│   └── server/               # Fastify + WebSocket 中继、认证、头像存储与 WebRTC 信令
├── packages/
│   ├── shared/               # 共享 TypeScript 类型、Zod 协议校验与密钥脱敏
│   └── agent-adapters/       # 本地 CLI Agent 自动检测与 NDJSON 输出标准化
├── docker-compose.yml        # 一键部署中继服务器
└── spannercg.json            # SpannerCG 代码图谱配置
```

## 开源协议

MIT
