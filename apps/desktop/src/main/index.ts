import { app, BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, Menu, nativeImage, Notification, protocol, safeStorage, screen, session, shell, systemPreferences, Tray } from 'electron';
import { execFile, execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';
import {
  buildInteractiveLaunchArgs,
  detectInstalledAgents,
  fetchAgentModels,
  formatInteractiveAgentCommand,
  getAgentDescriptor,
  resolveTerminalAgentExecutable,
} from '@partyvibe/agent-adapters';
import {
  MAX_AGENT_MEDIA_PREVIEW_LENGTH,
  redactSecrets,
  sensitivePrompt,
  type AgentEvent,
  type AgentNotificationPayload,
  type AgentNotificationTarget,
  type AgentType,
  type AssignableSpaceRole,
  type AutocompleteModelId,
  type AutocompleteRequest,
  type AutocompleteSettingsUpdate,
  type CanvasStroke,
  type DesktopCaptureSource,
  type DiffFileStatus,
  type GitHubWatcherSettingsUpdate,
  type MediaReadRpcParams,
  type MediaReadRpcResult,
  type ProjectRecord,
  type PromptAttachment,
  type PromptDelivery,
  type PromptImageAttachment,
  type SessionMode,
  type ShellOption,
  type SoundboardSoundId,
  type StreamInfo,
  type TerminalChannel,
  type TinyAsrAssetId,
  type UiSetupApplyOptions,
  type UiSetupPreference,
  type UnifiedSessionRecord,
  type VoiceDictationSettingsUpdate,
  type WatcherActivity,
  type WorktreeSnapshot,
  type WorktreeVisibility,
} from '@partyvibe/shared';
import * as pty from 'node-pty';
import { AgentSessionManager } from '../daemon/agent-manager';
import { LocalAutocompleteManager } from '../daemon/local-autocomplete';
import { transcribeWithOpenAiCompatible, VoiceSttManager } from '../daemon/voice-stt';
import { SharedTerminalMirror } from '../daemon/shared-terminal';
import {
  isPathInsideAttachmentsDir,
  validateAndSaveAttachments,
  type SavedAttachment,
} from '../daemon/attachments';
import { AgentMediaStore, type ResolvedAgentMedia } from '../daemon/agent-media';
import {
  computeCenteredBoundsOnDisplay,
  isBoundsVisibleOnDisplays,
  type StreamDisplayInfo,
  type StreamWindowState,
} from '../daemon/stream-window-geometry';
import { branchHealth } from '../daemon/branch-health';
import type { OpenCodeSessionAction, ThreadTarget } from '../preload/collaboration';
import { TITLEBAR_OVERLAY_HEIGHT } from '../preload/window-chrome';
import { formatOpenCodeModelSelection, OpenCodeSessions } from '../daemon/opencode-sessions';
import { getAgentsUsage } from '../daemon/agent-usage-service';
import {
  extractCliFilePaths,
  LocalFileWatcher,
  readLocalFile,
  readLocalImageDataUrl,
  writeLocalFile,
} from '../daemon/reader-files';
import {
  getCliInstallStatus,
  installCliInPath,
  uninstallCliFromPath,
} from './cli-installer';
import {
  discoverComposerCommands,
  listWorktreeMentions,
} from '../daemon/composer-context-service';
import {
  disconnectOpenCode,
  fetchOpenCodeGoUsage,
  openOpenCodeLoginWindow,
} from '../daemon/opencode-usage-service';
import {
  listFileTree,
  readWorktreeFile,
  WorktreeWatcher,
  writeWorktreeFile,
} from '../daemon/fs-service';
import {
  captureWorktreeFingerprint,
  commitSafeWorktreeChanges,
  commitWorktreeChanges,
  createIssueWorktree,
  createWorktree,
  deleteLocalBranch,
  ensureGitRepo,
  getDiffSummary,
  getFileDiff,
  getGitLog,
  getWorkflowChangeSummary,
  getWorktreeChangeState,
  getWorktreeCleanupSafety,
  isManagedWorktreePath,
  listWorktrees,
  materializeWorktreeSnapshot,
  pushWorktreeBranch,
  removeWorktree,
} from '../daemon/git-service';
import { GitHubClient } from '../daemon/github-client';
import { GitHubIssueWatcher } from '../daemon/github-issue-watcher';
import { WorkflowEngine } from '../daemon/workflow-engine';
import { parseWorkflowSource } from '../daemon/workflow-meta';
import { WorkflowRegistry } from '../daemon/workflow-registry';
import { WorkflowRunStore } from '../daemon/workflow-store';
import {
  ensureProjectCodeGraphIgnore,
  getCodeGraphStatus,
  initOrSyncProjectCodeGraph,
} from '../daemon/codegraph-service';
import {
  applyUiSetup,
  inspectProjectForUiSetup,
  planUiSetup,
} from '../daemon/ui-setup';
import { PartyNetworkClient } from '../daemon/party-client';
import { PtyAttentionDetector } from '../daemon/pty-attention';
import { UnifiedSessionStore } from '../daemon/session-store';
import { LocalStateStore } from '../daemon/store';
import { isPathInside, terminatePtyAndWait } from '../daemon/process-utils';
import { AgyAcpSessionManager } from '../daemon/agy-acp-sessions';
import {
  HelperBridge,
  buildParentHelpersInstruction,
} from '../daemon/helper-bridge';
import { ReviewService } from '../daemon/review-service';
import { LocalTunnelProxyManager } from '../daemon/tunnel-proxy';
import { EmbeddedBrowserManager } from './browser-manager';
import { registerDesktopUpdates } from './electron-update';
import { logRendererErrorReport } from './error-log';
import { handleIpc } from './ipc';
import { TuiHost } from './tui-host';

const requestedPort = Number(process.env.PARTYVIBE_CDP_PORT);
const CDP_PORT = Number.isInteger(requestedPort) && requestedPort > 0 && requestedPort <= 65535
  ? requestedPort : 0;
if (CDP_PORT) app.commandLine.appendSwitch('remote-debugging-port', String(CDP_PORT));
if (process.platform === 'win32') app.setAppUserModelId('dev.partyvibe.ide');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'partyvibe-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

let mainWindow: BrowserWindow | null = null;
let partyChatWindow: BrowserWindow | null = null;
let streamPopoutWindow: BrowserWindow | null = null;
let lastWindowTheme: { themeId?: string; bg?: string; sym?: string } = {};
let tray: Tray | null = null;
let isQuitting = false;
let browserManager: EmbeddedBrowserManager | null = null;
let stateStore: LocalStateStore;
let voiceStt: VoiceSttManager;
let localAutocomplete: LocalAutocompleteManager;
let sessionStore: UnifiedSessionStore;
let agentMediaStore: AgentMediaStore;
let openCode: OpenCodeSessions;
let agyAcp: AgyAcpSessionManager;
let helperBridge: HelperBridge | null = null;
let reviewService: ReviewService | null = null;
let githubWatcher: GitHubIssueWatcher | null = null;
let workflowRegistry: WorkflowRegistry | null = null;
let workflowRunStore: WorkflowRunStore | null = null;
let workflowEngine: WorkflowEngine | null = null;
const stoppedChatTurnIds = new Set<string>();
const activeChatTurnEmitters = new Map<string, (event: AgentEvent) => void>();
const nativeRuns = new Map<string, { worktreeId: string; chatId: string; done: Promise<void> }>();
let partyClient: PartyNetworkClient;
let desktopUpdates: ReturnType<typeof registerDesktopUpdates>;
let activeWatchedWorktreeId: string | null = null;
let activeWatchedWorktreePath: string | null = null;
let pendingNotificationClick: AgentNotificationTarget | null = null;
let pendingNotificationClickTimer: NodeJS.Timeout | null = null;
const activeNotifications = new Map<string, Notification>();
const worktreeWatcher = new WorktreeWatcher();
const readerWatcher = new LocalFileWatcher();
let pendingOpenFiles: string[] = [];
const agentManager = new AgentSessionManager();
const tunnelProxy = new LocalTunnelProxyManager();
const ptySessions = new Map<string, pty.IPty>();
const ptyCwds = new Map<string, string>();
const ptyMirrors = new Map<string, SharedTerminalMirror>();
const ptyAttentionDetectors = new Map<string, PtyAttentionDetector>();
const removingWorktreePaths = new Set<string>();

function isPathBeingRemoved(candidatePath?: string | null): boolean {
  if (!candidatePath || removingWorktreePaths.size === 0) return false;
  for (const root of removingWorktreePaths) {
    if (isPathInside(candidatePath, root)) return true;
  }
  return false;
}

function disposePtyMirror(id: string): void {
  const mirror = ptyMirrors.get(id);
  if (!mirror) return;
  ptyMirrors.delete(id);
  mirror.dispose();
}
const tuiEnabled = process.env.PARTYVIBE_TUI !== '0';
const tui = new TuiHost(
  () => mainWindow && !mainWindow.isDestroyed() ? mainWindow : null,
  localWorktree,
  () => {
    desktopUpdates.assertCanStartWork();
    if (partyClient.submissionsPaused()) throw new Error('Дождись подключения или выбери «Позже».');
  },
  {
    onSpawn({ id, worktreeId, agentType, cols, rows }) {
      const mirror = new SharedTerminalMirror(cols, rows);
      const info: SharedPtyInfo = {
        localWorktreeId: worktreeId,
        sessionId: id,
        channel: 'tui',
        ...(agentType && agentType !== 'pty' ? { agentType } : {}),
        mirror,
        bytesSinceSnapshot: 0,
      };
      const slot = sharedPtySlotKey(info.localWorktreeId, info.channel);
      clearSharedPtyOutbox(slot);
      sharedPtySessions.set(info.sessionId, info);
      sharedPtyBySlot.set(slot, info.sessionId);
      partyClient?.emitLocalPtyState(
        info.localWorktreeId,
        info.sessionId,
        info.agentType,
        true,
        null,
        '',
        { cols: mirror.cols, rows: mirror.rows, seq: mirror.seq, channel: info.channel },
      );
    },
    onData(id, data) {
      const shared = sharedPtySessions.get(id);
      if (!shared) return;
      shared.mirror.write(data);
      const slot = sharedPtySlotKey(shared.localWorktreeId, shared.channel);
      if (sharedPtyBySlot.get(slot) === shared.sessionId) {
        queueSharedPtyOutput(shared, data);
      }
    },
    onExit(id, exitCode) {
      unsharePty(id, exitCode);
    },
  },
  (worktreeId, cwd, sessionId, state) => {
    partyClient?.refreshPublishedDiff(worktreeId, cwd);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('agents:modeTurnComplete', {
        worktreeId,
        chatId: sessionId || worktreeId,
        mode: 'tui',
        state: state ?? 'idle',
        eventId: crypto.randomUUID(),
      });
    }
  },
  (cwd) => openCode.commands(cwd),
  (cwd) => openCode.models(cwd),
);

interface SharedPtyInfo {
  localWorktreeId: string;
  sessionId: string;
  channel: TerminalChannel;
  agentType?: AgentType;
  mirror: SharedTerminalMirror;
  bytesSinceSnapshot: number;
}
const sharedPtySessions = new Map<string, SharedPtyInfo>();
const sharedPtyBySlot = new Map<string, string>();
const sharedPtyOutbox = new Map<string, {
  sessionId: string;
  localWorktreeId: string;
  channel: TerminalChannel;
  chunks: string[];
  size: number;
  timer: ReturnType<typeof setTimeout> | null;
}>();
const SHARED_PTY_FLUSH_MS = 40;
const SHARED_PTY_FLUSH_BYTES = 16 * 1024;
const SHARED_PTY_CHUNK_MAX = 48 * 1024;
const SHARED_PTY_SNAPSHOT_INTERVAL_BYTES = 24 * 1024;

function sharedPtySlotKey(localWorktreeId: string, channel: TerminalChannel): string {
  return `${localWorktreeId}:${channel}`;
}

function clearSharedPtyOutbox(slot: string, sessionId?: string): void {
  const box = sharedPtyOutbox.get(slot);
  if (!box || (sessionId !== undefined && box.sessionId !== sessionId)) return;
  if (box.timer) clearTimeout(box.timer);
  sharedPtyOutbox.delete(slot);
}

function publishSharedPtySnapshot(info: SharedPtyInfo, flushFirst = true): void {
  const slot = sharedPtySlotKey(info.localWorktreeId, info.channel);
  if (flushFirst) {
    flushSharedPtyOutput(slot, info.sessionId, false);
  }
  info.bytesSinceSnapshot = 0;
  void info.mirror.snapshot().then((snap) => {
    if (sharedPtySessions.get(info.sessionId) !== info) return;
    if (sharedPtyBySlot.get(slot) !== info.sessionId) return;
    partyClient?.emitLocalPtyState(
      info.localWorktreeId,
      info.sessionId,
      info.agentType,
      true,
      null,
      snap.data,
      { cols: snap.cols, rows: snap.rows, seq: snap.seq, channel: info.channel },
    );
  });
}

function flushSharedPtyOutput(slot: string, sessionId?: string, allowSnapshot = true): void {
  const box = sharedPtyOutbox.get(slot);
  if (!box || (sessionId !== undefined && box.sessionId !== sessionId)) return;
  if (box.timer) clearTimeout(box.timer);
  sharedPtyOutbox.delete(slot);
  const data = box.chunks.join('');
  if (!data) return;
  const shared = sharedPtySessions.get(box.sessionId);
  for (let i = 0; i < data.length; i += SHARED_PTY_CHUNK_MAX) {
    const seq = shared ? shared.mirror.advanceSeq() : undefined;
    partyClient?.emitLocalPtyOutput(
      box.localWorktreeId,
      box.sessionId,
      data.slice(i, i + SHARED_PTY_CHUNK_MAX),
      seq,
      box.channel,
    );
  }
  if (shared) {
    shared.bytesSinceSnapshot += data.length;
    if (allowSnapshot && shared.bytesSinceSnapshot >= SHARED_PTY_SNAPSHOT_INTERVAL_BYTES) {
      publishSharedPtySnapshot(shared, false);
    }
  }
}

function queueSharedPtyOutput(info: SharedPtyInfo, data: string): void {
  const slot = sharedPtySlotKey(info.localWorktreeId, info.channel);
  let box = sharedPtyOutbox.get(slot);
  if (!box || box.sessionId !== info.sessionId) {
    if (box?.timer) clearTimeout(box.timer);
    box = {
      sessionId: info.sessionId,
      localWorktreeId: info.localWorktreeId,
      channel: info.channel,
      chunks: [],
      size: 0,
      timer: null,
    };
    sharedPtyOutbox.set(slot, box);
  }
  box.chunks.push(data);
  box.size += data.length;
  if (box.size >= SHARED_PTY_FLUSH_BYTES) {
    flushSharedPtyOutput(slot, info.sessionId);
  } else if (!box.timer) {
    const pendingBox = box;
    box.timer = setTimeout(() => {
      const pending = sharedPtyOutbox.get(slot);
      if (!pending || pending !== pendingBox) return;
      pending.timer = null;
      flushSharedPtyOutput(slot, info.sessionId);
    }, SHARED_PTY_FLUSH_MS);
  }
}

function setActiveSharedPty(ptyId: string): void {
  const info = sharedPtySessions.get(ptyId);
  if (!info) return;
  const slot = sharedPtySlotKey(info.localWorktreeId, info.channel);
  if (sharedPtyBySlot.get(slot) === info.sessionId) return;
  clearSharedPtyOutbox(slot);
  sharedPtyBySlot.set(slot, info.sessionId);
  publishSharedPtySnapshot(info, false);
}

function unsharePty(ptyId: string, exitCode: number | null): void {
  const info = sharedPtySessions.get(ptyId);
  if (!info) return;
  const slot = sharedPtySlotKey(info.localWorktreeId, info.channel);
  const wasActive = sharedPtyBySlot.get(slot) === ptyId;
  if (wasActive) {
    flushSharedPtyOutput(slot, info.sessionId, false);
    sharedPtyBySlot.delete(slot);
  }
  const meta = {
    cols: info.mirror.cols,
    rows: info.mirror.rows,
    seq: info.mirror.seq,
    channel: info.channel,
  };
  sharedPtySessions.delete(ptyId);
  info.mirror.dispose();
  if (!wasActive) return;
  partyClient?.emitLocalPtyState(
    info.localWorktreeId,
    info.sessionId,
    info.agentType,
    false,
    exitCode,
    undefined,
    meta,
  );
}

function announceSharedPtys(): void {
  for (const sessionId of sharedPtyBySlot.values()) {
    const info = sharedPtySessions.get(sessionId);
    if (!info) continue;
    const slot = sharedPtySlotKey(info.localWorktreeId, info.channel);
    clearSharedPtyOutbox(slot, info.sessionId);
    publishSharedPtySnapshot(info, false);
  }
}

function resyncSharedPtyForRemoteWorktree(remoteWorktreeId: string): void {
  const localWorktreeId = partyClient?.findLocalWorktreeId(remoteWorktreeId);
  if (!localWorktreeId) return;
  for (const channel of ['pty', 'tui'] as const) {
    const sessionId = sharedPtyBySlot.get(sharedPtySlotKey(localWorktreeId, channel));
    if (!sessionId) continue;
    const info = sharedPtySessions.get(sessionId);
    if (!info) continue;
    publishSharedPtySnapshot(info, true);
  }
}

function resolveTrayIcon(): Electron.NativeImage {
  const filename = process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png';
  const candidates = [
    ...(app.isPackaged ? [join(process.resourcesPath, 'tray', filename)] : []),
    join(__dirname, '../../resources/tray', filename),
    join(__dirname, '../../resources/icon.png'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      const img = nativeImage.createFromPath(candidate);
      if (!img.isEmpty()) {
        if (process.platform === 'darwin') img.setTemplateImage(true);
        return img;
      }
    }
  }
  return nativeImage.createEmpty();
}

function resolveWindowIcon(): string | undefined {
  if (process.platform === 'darwin') return undefined;
  const filename = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const candidates = [
    join(__dirname, '../../resources', filename),
    ...(app.isPackaged ? [join(process.resourcesPath, 'tray', 'tray.png')] : []),
    join(__dirname, '../../resources/tray/tray.png'),
  ];
  return candidates.find((p) => existsSync(p));
}

const ATTENTION_INDICATOR_DESCRIPTION = 'Агент завершил работу или ждёт ответа';
let attentionIndicatorActive = false;
let dockBaseIcon: Electron.NativeImage | null = null;

function resolveResourceAsset(...parts: string[]): string | undefined {
  const candidates = [
    ...(app.isPackaged ? [join(process.resourcesPath, ...parts)] : []),
    join(__dirname, '../../resources', ...parts),
  ];
  return candidates.find((candidate) => existsSync(candidate));
}

function loadAttentionImage(...parts: string[]): Electron.NativeImage | null {
  const assetPath = resolveResourceAsset(...parts);
  if (!assetPath) return null;
  const image = nativeImage.createFromPath(assetPath);
  return image.isEmpty() ? null : image;
}

function resolveDockBaseIcon(): Electron.NativeImage | null {
  if (dockBaseIcon) return dockBaseIcon;
  const candidates = [
    ...(app.isPackaged
      ? [
          join(process.resourcesPath, 'icon.icns'),
          join(process.resourcesPath, 'electron.icns'),
        ]
      : []),
    resolveResourceAsset('icon.png'),
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const image = nativeImage.createFromPath(candidate);
    if (!image.isEmpty()) {
      dockBaseIcon = image;
      return image;
    }
  }
  return null;
}

function applyAttentionOverlay(): void {
  if (process.platform !== 'win32' || !mainWindow || mainWindow.isDestroyed()) return;
  if (attentionIndicatorActive) {
    const overlay = loadAttentionImage('attention', 'overlay.png');
    if (overlay) mainWindow.setOverlayIcon(overlay, ATTENTION_INDICATOR_DESCRIPTION);
  } else {
    mainWindow.setOverlayIcon(null, '');
  }
}

function setAttentionIndicator(active: boolean): { ok: boolean } {
  const next = active === true;
  if (next === attentionIndicatorActive) return { ok: true };
  attentionIndicatorActive = next;
  if (process.platform === 'win32') {
    applyAttentionOverlay();
  } else if (process.platform === 'darwin') {
    const dock = app.dock;
    if (!dock) return { ok: true };
    if (next) {
      const attentionIcon = loadAttentionImage('attention', 'dock.png');
      const baseIcon = attentionIcon ? resolveDockBaseIcon() : null;
      if (attentionIcon && baseIcon) dock.setIcon(attentionIcon);
    } else if (dockBaseIcon) {
      dock.setIcon(dockBaseIcon);
    }
  }
  return { ok: true };
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function closeAgentNotification(id: string): void {
  const notification = activeNotifications.get(id);
  if (!notification) return;
  activeNotifications.delete(id);
  try {
    notification.close();
  } catch {
    // Notification may already be closed by the OS.
  }
}

function showAgentNotification(raw: AgentNotificationPayload): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const id = typeof raw.id === 'string' ? raw.id.slice(0, 300) : '';
  const title = typeof raw.title === 'string' ? raw.title.slice(0, 160) : '';
  const body = typeof raw.body === 'string' ? raw.body.slice(0, 600) : '';
  const worktreeId = typeof raw.worktreeId === 'string' ? raw.worktreeId : '';
  const chatId = typeof raw.chatId === 'string' ? raw.chatId : '';
  if (!id || !title || !worktreeId || !chatId) return false;
  if (!Notification.isSupported()) return false;

  closeAgentNotification(id);
  const notification = new Notification({ title, body, silent: true });
  const target: AgentNotificationTarget = {
    worktreeId,
    chatId,
    ...(raw.mode === 'chat' || raw.mode === 'tui' || raw.mode === 'pty' ? { mode: raw.mode } : {}),
    ...(typeof raw.requestId === 'string' && raw.requestId ? { requestId: raw.requestId } : {}),
  };
  activeNotifications.set(id, notification);
  notification.on('click', () => {
    if (activeNotifications.get(id) === notification) activeNotifications.delete(id);
    focusMainWindowForNotification(target);
  });
  notification.on('close', () => {
    if (activeNotifications.get(id) === notification) activeNotifications.delete(id);
  });
  notification.show();
  return true;
}

function focusMainWindowForNotification(target: AgentNotificationTarget): void {
  pendingNotificationClick = target;
  if (pendingNotificationClickTimer) clearTimeout(pendingNotificationClickTimer);
  pendingNotificationClickTimer = setTimeout(() => {
    pendingNotificationClick = null;
    pendingNotificationClickTimer = null;
  }, 5000);
  showMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    const send = () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('notifications:clicked', target);
      }
    };
    if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send);
    else send();
  }
}

function ensureTray() {
  if (tray) return;
  const icon = resolveTrayIcon();
  tray = new Tray(icon);
  tray.setToolTip('PartyVibeIDE');
  const menu = Menu.buildFromTemplate([
    { label: 'Открыть PartyVibeIDE', click: () => showMainWindow() },
    { type: 'separator' },
    {
      label: 'Выйти',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  if (process.platform !== 'darwin') {
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
  }
}

function createWindow(): void {
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { role: 'appMenu' },
        { role: 'editMenu' },
        { role: 'windowMenu' },
      ]),
    );
  } else {
    Menu.setApplicationMenu(null);
  }

  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#111210',
    title: 'PartyVibeIDE',
    icon: resolveWindowIcon(),
    autoHideMenuBar: true,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform !== 'darwin'
      ? {
          titleBarOverlay: {
            color: '#111210',
            symbolColor: '#f3f1ea',
            height: TITLEBAR_OVERLAY_HEIGHT,
          },
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  if (attentionIndicatorActive) applyAttentionOverlay();

  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName === 'partyvibe-stream-popout' && (url === 'about:blank' || url === '')) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 960,
          height: 540,
          minWidth: 420,
          minHeight: 260,
          backgroundColor: '#000000',
          autoHideMenuBar: true,
          title: 'PartyVibe Stream',
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
          },
        },
      };
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('did-create-window', (childWindow, details) => {
    if (details.frameName !== 'partyvibe-stream-popout') return;
    streamPopoutWindow = childWindow;
    const saved = stateStore?.getStreamPopoutWindowBounds();
    if (saved) {
      const workAreas = screen.getAllDisplays().map((d) => d.workArea);
      if (isBoundsVisibleOnDisplays(saved, workAreas)) {
        childWindow.setBounds(saved);
      }
    }
    let boundsTimer: ReturnType<typeof setTimeout> | null = null;
    const persistStreamBounds = () => {
      if (boundsTimer) clearTimeout(boundsTimer);
      boundsTimer = setTimeout(() => {
        boundsTimer = null;
        if (
          !streamPopoutWindow ||
          streamPopoutWindow.isDestroyed() ||
          streamPopoutWindow.isMinimized() ||
          streamPopoutWindow.isFullScreen()
        ) {
          return;
        }
        stateStore?.setStreamPopoutWindowBounds(streamPopoutWindow.getBounds());
      }, 250);
    };
    childWindow.on('move', () => {
      persistStreamBounds();
      broadcastStreamWindowState();
    });
    childWindow.on('resize', persistStreamBounds);
    childWindow.on('enter-full-screen', () => broadcastStreamWindowState());
    childWindow.on('leave-full-screen', () => broadcastStreamWindowState());
    childWindow.on('always-on-top-changed', () => broadcastStreamWindowState());
    childWindow.on('closed', () => {
      if (boundsTimer) clearTimeout(boundsTimer);
      if (streamPopoutWindow === childWindow) {
        streamPopoutWindow = null;
      }
      broadcastStreamWindowState();
    });
    broadcastStreamWindowState();
  });
  mainWindow.webContents.on('render-process-gone', () => tui.detachAll());
  mainWindow.webContents.on('did-start-navigation', ({ isSameDocument, isMainFrame }) => {
    if (isMainFrame && !isSameDocument) tui.detachAll();
  });
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  browserManager = new EmbeddedBrowserManager(mainWindow, CDP_PORT, (state) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('browser:state', state);
    }
  });

  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error('[renderer] did-fail-load:', code, desc, url);
  });
  mainWindow.webContents.on('console-message', (details) => {
    if (details.level === 'error' || details.level === 'warning') {
      console.error(`[renderer:${details.level}] ${details.message} (${details.sourceId}:${details.lineNumber})`);
    }
  });
  mainWindow.webContents.on('preload-error', (_e, preloadPath, err) => {
    console.error('[preload-error]', preloadPath, err);
  });

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    const devUrl = process.env.ELECTRON_RENDERER_URL.replace('://localhost:', '://127.0.0.1:');
    const loadWithRetry = (attempt = 0): void => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      void mainWindow.loadURL(devUrl).catch(() => {
        if (attempt < 10) {
          setTimeout(() => loadWithRetry(attempt + 1), 300);
        }
      });
    };
    loadWithRetry();
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }

  mainWindow.on('close', (event) => {
    if (!isQuitting && stateStore?.getMinimizeToTray()) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    cleanupRuntimeResources();
    mainWindow = null;
  });
  partyClient.initAutoConnect();
  desktopUpdates.refresh();
}

function broadcastParty(
  channel: 'party:event' | 'party:snapshot' | 'party:fileUploadProgress',
  payload: unknown,
): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
  if (partyChatWindow && !partyChatWindow.isDestroyed()) {
    partyChatWindow.webContents.send(channel, payload);
  }
}

function getPartyChatWindowState(): { open: boolean; alwaysOnTop: boolean } {
  const open = Boolean(partyChatWindow && !partyChatWindow.isDestroyed());
  return {
    open,
    alwaysOnTop: open ? Boolean(partyChatWindow?.isAlwaysOnTop()) : false,
  };
}

function broadcastPartyChatWindowState(): void {
  const state = getPartyChatWindowState();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('party-chat:windowState', state);
  }
  if (partyChatWindow && !partyChatWindow.isDestroyed()) {
    partyChatWindow.webContents.send('party-chat:windowState', state);
  }
}

function getStreamWindowState(): StreamWindowState {
  const open = Boolean(streamPopoutWindow && !streamPopoutWindow.isDestroyed());
  if (!open || !streamPopoutWindow) {
    return { open: false, fullscreen: false, alwaysOnTop: false, displayId: null };
  }
  const display = screen.getDisplayMatching(streamPopoutWindow.getBounds());
  return {
    open: true,
    fullscreen: Boolean(streamPopoutWindow.isFullScreen()),
    alwaysOnTop: Boolean(streamPopoutWindow.isAlwaysOnTop()),
    displayId: display.id,
  };
}

function broadcastStreamWindowState(): void {
  const state = getStreamWindowState();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('stream-window:state', state);
  }
}

function listStreamDisplays(): StreamDisplayInfo[] {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const currentWindow =
    streamPopoutWindow && !streamPopoutWindow.isDestroyed()
      ? streamPopoutWindow
      : mainWindow && !mainWindow.isDestroyed()
        ? mainWindow
        : null;
  const currentDisplayId = currentWindow
    ? screen.getDisplayMatching(currentWindow.getBounds()).id
    : primary.id;
  return displays.map((d, idx) => ({
    id: d.id,
    label: d.label?.trim() || `Монитор ${idx + 1}`,
    bounds: { ...d.bounds },
    workArea: { ...d.workArea },
    isPrimary: d.id === primary.id,
    isCurrent: d.id === currentDisplayId,
  }));
}

async function moveStreamPopoutToDisplay(
  displayId?: number,
  fullscreen?: boolean,
): Promise<StreamWindowState> {
  const win = streamPopoutWindow;
  if (!win || win.isDestroyed()) return getStreamWindowState();

  const displays = screen.getAllDisplays();
  const fallbackDisplay =
    mainWindow && !mainWindow.isDestroyed()
      ? screen.getDisplayMatching(mainWindow.getBounds())
      : screen.getPrimaryDisplay();
  const target =
    (displayId !== undefined ? displays.find((d) => d.id === displayId) : undefined) ??
    fallbackDisplay;
  const currentDisplay = screen.getDisplayMatching(win.getBounds());
  const wasFullscreen = win.isFullScreen();

  if (wasFullscreen && currentDisplay.id !== target.id) {
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        win.removeListener('leave-full-screen', done);
        resolve();
      };
      const timer = setTimeout(done, 250);
      win.once('leave-full-screen', done);
      win.setFullScreen(false);
    });
  }

  if (!win.isDestroyed()) {
    const saved = stateStore?.getStreamPopoutWindowBounds();
    const nextBounds = computeCenteredBoundsOnDisplay(
      target.workArea,
      saved?.width ?? 960,
      saved?.height ?? 540,
    );
    if (!win.isFullScreen()) {
      if (win.isMinimized()) win.restore();
      win.setBounds(nextBounds);
    }
    if (fullscreen !== undefined && win.isFullScreen() !== fullscreen) {
      win.setFullScreen(fullscreen);
    }
    win.show();
    win.focus();
  }

  broadcastStreamWindowState();
  return getStreamWindowState();
}

function openPartyChatWindow(): { open: boolean; alwaysOnTop: boolean } {
  if (partyChatWindow && !partyChatWindow.isDestroyed()) {
    if (partyChatWindow.isMinimized()) partyChatWindow.restore();
    partyChatWindow.show();
    partyChatWindow.focus();
    return getPartyChatWindowState();
  }

  const saved = stateStore?.getPartyChatWindowBounds();
  let initialBounds: { x?: number; y?: number; width: number; height: number } = {
    width: 400,
    height: 740,
  };
  if (saved) {
    const displays = screen.getAllDisplays();
    const visibleOnAnyDisplay = displays.some(({ workArea }) => {
      const overlapX = Math.min(saved.x + saved.width, workArea.x + workArea.width) - Math.max(saved.x, workArea.x);
      const overlapY = Math.min(saved.y + saved.height, workArea.y + workArea.height) - Math.max(saved.y, workArea.y);
      return overlapX >= 80 && overlapY >= 80;
    });
    if (visibleOnAnyDisplay) {
      initialBounds = saved;
    } else {
      initialBounds = { width: saved.width, height: saved.height };
    }
  }

  const bg = lastWindowTheme.bg ?? '#111210';
  const sym = lastWindowTheme.sym ?? '#f3f1ea';

  partyChatWindow = new BrowserWindow({
    ...initialBounds,
    minWidth: 320,
    minHeight: 460,
    backgroundColor: bg,
    title: 'PartyVibe · Пати-чат',
    icon: resolveWindowIcon(),
    autoHideMenuBar: true,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform !== 'darwin'
      ? {
          titleBarOverlay: {
            color: bg,
            symbolColor: sym,
            height: TITLEBAR_OVERLAY_HEIGHT,
          },
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  partyChatWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  partyChatWindow.webContents.on('will-navigate', (event) => event.preventDefault());

  let boundsTimer: ReturnType<typeof setTimeout> | null = null;
  const persistBounds = () => {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (!partyChatWindow || partyChatWindow.isDestroyed() || partyChatWindow.isMinimized()) return;
      stateStore?.setPartyChatWindowBounds(partyChatWindow.getBounds());
    }, 250);
  };
  partyChatWindow.on('move', persistBounds);
  partyChatWindow.on('resize', persistBounds);
  partyChatWindow.on('closed', () => {
    if (boundsTimer) clearTimeout(boundsTimer);
    partyChatWindow = null;
    broadcastPartyChatWindowState();
  });

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    const devBase = process.env.ELECTRON_RENDERER_URL.replace('://localhost:', '://127.0.0.1:');
    const url = new URL(devBase);
    url.searchParams.set('window', 'party-chat');
    void partyChatWindow.loadURL(url.toString()).catch(() => {});
  } else {
    void partyChatWindow.loadFile(join(__dirname, '../renderer/index.html'), {
      query: { window: 'party-chat' },
    });
  }

  broadcastPartyChatWindowState();
  return getPartyChatWindowState();
}

function closePartyChatWindow(): { open: boolean; alwaysOnTop: boolean } {
  if (partyChatWindow && !partyChatWindow.isDestroyed()) {
    partyChatWindow.close();
  }
  return getPartyChatWindowState();
}

function cleanupRuntimeResources() {
  if (partyChatWindow && !partyChatWindow.isDestroyed()) {
    partyChatWindow.destroy();
    partyChatWindow = null;
  }
  worktreeWatcher.stop();
  readerWatcher.stopAll();
  tui.close();
  agentManager.stopAll();
  agyAcp?.stopAll();
  localAutocomplete?.unload();
  void helperBridge?.stop();
  openCode.stopAll();
  tunnelProxy.closeAll();
  partyClient?.disconnectWs();
  browserManager?.destroy();
  browserManager = null;
  for (const detector of ptyAttentionDetectors.values()) {
    detector.dispose();
  }
  ptyAttentionDetectors.clear();
  for (const session of ptySessions.values()) {
    session.kill();
  }
  ptySessions.clear();
  ptyCwds.clear();
  for (const box of sharedPtyOutbox.values()) {
    if (box.timer) clearTimeout(box.timer);
  }
  sharedPtyOutbox.clear();
  sharedPtySessions.clear();
  sharedPtyBySlot.clear();
}

function submitOpenCode(
  worktreeId: string,
  chatId: string,
  cwd: string,
  prompt: string,
  emit: (event: AgentEvent, localOnly?: boolean) => void,
  model?: string,
  attachments?: SavedAttachment[],
  share?: ThreadTarget,
  contextTurns?: Array<{ role: 'user' | 'assistant'; text: string }>,
  effort?: string,
) {
  const effectiveModel = formatOpenCodeModelSelection(model, effort);
  // Keep the draft until OpenCode accepts this prompt. The live event feed
  // continues independently, but stop must wait for its final status.
  return new Promise<{ ok: boolean }>((resolve, reject) => {
    let submitted = false;
    const run = openCode.run(chatId, cwd, prompt, effectiveModel, (event) => {
      if (event.type === 'user_message') {
        submitted = true;
        resolve({ ok: true });
      }
      emit(event);
    }, attachments, share, contextTurns).catch((err: unknown) => {
      if (err instanceof Error && err.name === 'AbortError') return;
      const detail = err instanceof Error ? err.message : String(err);
      if (!submitted) {
        reject(new Error(`OpenCode: ${detail}`));
        return;
      }
      const id = crypto.randomUUID();
      emit({ id, ts: Date.now(), type: 'assistant_text', messageId: id, done: true,
        delta: `OpenCode: ${detail}\nПроверь OpenCode v2 и модель или открой терминал агента.` }, true);
    }).finally(() => {
      resolve({ ok: false });
      if (nativeRuns.get(chatId)?.done === run) {
        nativeRuns.delete(chatId);
      }
    });
    nativeRuns.set(chatId, { worktreeId, chatId, done: run });
  });
}

async function localWorktree(cwd: string, worktreeId?: string) {
  for (const project of stateStore.getState().projects) {
    const trees = await listWorktrees(project.rootPath, project.id, (path) =>
      stateStore.getWorktreeVisibility(path)).catch(() => []);
    const tree = trees.find(item => item.path === cwd && (worktreeId === undefined || item.id === worktreeId));
    if (tree) return tree;
  }
  throw new Error('Выбери локальный worktree проекта');
}

async function resolveLocalWorktreePathById(worktreeId: string): Promise<string | null> {
  if (!worktreeId) return null;
  for (const project of stateStore.getState().projects) {
    const trees = await listWorktrees(project.rootPath, project.id, (path) =>
      stateStore.getWorktreeVisibility(path)).catch(() => []);
    const tree = trees.find((item) => item.id === worktreeId);
    if (tree) return tree.path;
  }
  return null;
}

function registerAgentMediaProtocol(): void {
  protocol.handle('partyvibe-media', async (request) => {
    try {
      const url = new URL(request.url);
      let resolved: ResolvedAgentMedia;

      if (url.hostname === 'item') {
        const mediaId = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
        resolved = agentMediaStore.resolveRegisteredMedia(mediaId);
      } else if (url.hostname === 'worktree') {
        const rawPath = url.pathname.replace(/^\/+/, '');
        const slashIdx = rawPath.indexOf('/');
        if (slashIdx <= 0) {
          return new Response('Bad media URL', { status: 400 });
        }
        const worktreeId = decodeURIComponent(rawPath.slice(0, slashIdx));
        const relPath = rawPath
          .slice(slashIdx + 1)
          .split('/')
          .map((seg) => decodeURIComponent(seg))
          .join('/');
        const wtPath = await resolveLocalWorktreePathById(worktreeId);
        if (!wtPath) {
          return new Response('Worktree not found', { status: 404 });
        }
        resolved = agentMediaStore.resolveWorktreeMedia(wtPath, relPath);
      } else {
        return new Response('Not found', { status: 404 });
      }

      const totalSize = resolved.sizeBytes;
      const rangeHeader = request.headers.get('range');
      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
        if (!match) {
          return new Response('Invalid Range', {
            status: 416,
            headers: { 'Content-Range': `bytes */${totalSize}` },
          });
        }
        const start = match[1] ? Number.parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(Number.parseInt(match[2], 10), totalSize - 1) : totalSize - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalSize) {
          return new Response('Range Not Satisfiable', {
            status: 416,
            headers: { 'Content-Range': `bytes */${totalSize}` },
          });
        }
        const stream = createReadStream(resolved.filePath, { start, end });
        return new Response(Readable.toWeb(stream) as unknown as BodyInit, {
          status: 206,
          headers: {
            'Content-Type': resolved.mimeType,
            'Content-Length': String(end - start + 1),
            'Content-Range': `bytes ${start}-${end}/${totalSize}`,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'private, max-age=60',
          },
        });
      }

      const stream = createReadStream(resolved.filePath);
      return new Response(Readable.toWeb(stream) as unknown as BodyInit, {
        status: 200,
        headers: {
          'Content-Type': resolved.mimeType,
          'Content-Length': String(totalSize),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, max-age=60',
        },
      });
    } catch {
      return new Response('Media unavailable', { status: 404 });
    }
  });
}

async function stopWorktreeProcessesAndSessions(
  projectId: string,
  worktreePath: string,
): Promise<{ stoppedPtys: number; stoppedWatcher: boolean }> {
  const targetLower = worktreePath.toLowerCase();
  const wtId = `${projectId}:${targetLower}`;

  let stoppedWatcher = false;
  if (
    activeWatchedWorktreeId === wtId ||
    (activeWatchedWorktreePath && isPathInside(activeWatchedWorktreePath, worktreePath))
  ) {
    worktreeWatcher.stop();
    activeWatchedWorktreeId = null;
    activeWatchedWorktreePath = null;
    stoppedWatcher = true;
  }

  partyClient?.endAgentRun(wtId);

  const cleanupTasks: Promise<unknown>[] = [
    agentManager.stopAndWait(wtId),
    agyAcp.releaseWorktree(wtId),
    tui.stopWorktree(wtId, worktreePath),
  ];

  for (const native of [...nativeRuns.values()]) {
    if (native.worktreeId !== wtId) continue;
    openCode.stop(native.chatId);
    cleanupTasks.push(native.done.catch(() => {}));
  }

  if (helperBridge && sessionStore) {
    const helpers = sessionStore
      .listSessions(wtId)
      .filter((s) => s.sessionKind === 'helper');
    for (const h of helpers) {
      cleanupTasks.push(helperBridge.closeHelper({ helperId: h.id }).catch(() => {}));
    }
  }

  let stoppedPtys = 0;
  for (const [ptyId, cwd] of [...ptyCwds.entries()]) {
    if (isPathInside(cwd, worktreePath)) {
      const term = ptySessions.get(ptyId);
      ptySessions.delete(ptyId);
      ptyCwds.delete(ptyId);
      disposePtyMirror(ptyId);
      ptyAttentionDetectors.get(ptyId)?.dispose();
      ptyAttentionDetectors.delete(ptyId);
      unsharePty(ptyId, null);
      stoppedPtys++;
      if (term) {
        cleanupTasks.push(
          terminatePtyAndWait(term).finally(() => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('pty:exit', { id: ptyId, exitCode: 0 });
            }
          }),
        );
      }
    }
  }

  await Promise.allSettled(cleanupTasks);
  // Release Windows directory handles held by the idle OpenCode background server.
  await openCode.releaseIdleServer().catch(() => {});
  return { stoppedPtys, stoppedWatcher };
}

function registerIpcHandlers(): void {
  handleIpc('system:info', () => ({
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
    cdpPort: CDP_PORT,
    tuiEnabled,
  }));

  handleIpc('clipboard:readText', () => clipboard.readText());
  handleIpc('clipboard:writeText', (_e, text: string) => {
    clipboard.writeText(typeof text === 'string' ? text : '');
    return { ok: true };
  });
  handleIpc('notifications:show', (_e, payload: AgentNotificationPayload) =>
    showAgentNotification(payload));
  handleIpc('notifications:close', (_e, id: string) => {
    if (typeof id === 'string') closeAgentNotification(id);
    return { ok: true };
  });
  handleIpc('notifications:setAttention', (_e, active: boolean) =>
    setAttentionIndicator(active === true));
  handleIpc('notifications:takePendingClick', () => {
    const target = pendingNotificationClick;
    pendingNotificationClick = null;
    if (pendingNotificationClickTimer) {
      clearTimeout(pendingNotificationClickTimer);
      pendingNotificationClickTimer = null;
    }
    return target;
  });

  // --- Projects & Worktrees ---
  handleIpc('projects:list', () => stateStore.getState().projects);

  function emitCodeGraphStatus(projectRoot: string, status: Awaited<ReturnType<typeof getCodeGraphStatus>>) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('codegraph:status', { projectRoot, status });
    }
  }

  async function registerFolderAsProject(folderPath: string) {
    const { rootPath, remoteUrl, autoInitializedGit } = await ensureGitRepo(folderPath);
    try {
      ensureProjectCodeGraphIgnore(rootPath);
    } catch {
      // Non-fatal if .gitignore cannot be updated
    }
    const project: ProjectRecord = {
      id: `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: basename(rootPath),
      rootPath,
      remoteUrl,
      autoInitializedGit,
      addedAt: Date.now(),
    };
    const projects = stateStore.upsertProject(project);
    workflowRegistry?.refresh();
    workflowEngine?.emitState();
    // Non-blocking background CodeGraph init/sync so project creation/opening is never blocked
    void initOrSyncProjectCodeGraph(rootPath)
      .then((st) => emitCodeGraphStatus(rootPath, st))
      .catch(() => {});
    return { project, projects };
  }

  handleIpc('projects:pickAndAdd', async () => {
    if (!mainWindow) return null;
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Выберите папку проекта',
      properties: ['openDirectory'],
    });
    if (picked.canceled || picked.filePaths.length === 0) return null;
    return registerFolderAsProject(picked.filePaths[0]!);
  });

  handleIpc('projects:createNew', async (_e, name: string) => {
    if (!mainWindow) return null;
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Выберите родительскую папку для нового проекта',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || picked.filePaths.length === 0) return null;
    const safeName =
      name
        .trim()
        .replace(/[<>:"/\\|?*]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'new-party-project';
    if (/^\.+$/.test(safeName)) throw new Error('Укажи имя новой папки');
    const targetDir = join(picked.filePaths[0]!, safeName);
    mkdirSync(targetDir, { recursive: true });
    return registerFolderAsProject(targetDir);
  });

  handleIpc('codegraph:status', async (_e, projectRoot: string) => {
    return getCodeGraphStatus(projectRoot);
  });

  handleIpc('codegraph:sync', async (_e, projectRoot: string) => {
    const status = await initOrSyncProjectCodeGraph(projectRoot);
    emitCodeGraphStatus(projectRoot, status);
    return status;
  });

  handleIpc('projects:inspectUiSetup', (_e, projectRoot: string) => {
    return inspectProjectForUiSetup(projectRoot);
  });

  handleIpc('projects:planUiSetup', (_e, opts: UiSetupApplyOptions) => {
    return planUiSetup(opts);
  });

  handleIpc('projects:applyUiSetup', (_e, opts: UiSetupApplyOptions) => {
    return applyUiSetup(opts);
  });

  handleIpc('projects:remove', (_e, projectId: string) => {
    const next = stateStore.removeProject(projectId);
    workflowRegistry?.refresh();
    workflowEngine?.emitState();
    return next;
  });

  handleIpc('worktrees:list', async (_e, projectId: string) => {
    const project = stateStore.getState().projects.find((p) => p.id === projectId);
    if (!project) return [];
    return listWorktrees(project.rootPath, project.id, (wtPath) =>
      stateStore.getWorktreeVisibility(wtPath),
    );
  });

  handleIpc(
    'worktrees:create',
    async (_e, opts: { projectId: string; name: string }) => {
      const project = stateStore.getState().projects.find((p) => p.id === opts.projectId);
      if (!project) throw new Error('Project not found');
      await createWorktree(project.rootPath, opts.name);
      return listWorktrees(project.rootPath, project.id, (wtPath) =>
        stateStore.getWorktreeVisibility(wtPath),
      );
    },
  );

  handleIpc(
    'worktrees:stopProcesses',
    async (_e, opts: { projectId: string; worktreePath: string }) => {
      const project = stateStore.getState().projects.find((p) => p.id === opts.projectId);
      if (!project) throw new Error('Project not found');
      const res = await stopWorktreeProcessesAndSessions(opts.projectId, opts.worktreePath);
      return { ok: true, ...res };
    },
  );

  handleIpc(
    'worktrees:remove',
    async (_e, opts: { projectId: string; worktreePath: string; force?: boolean }) => {
      const project = stateStore.getState().projects.find((p) => p.id === opts.projectId);
      if (!project) throw new Error('Project not found');

      // Release all file/dir locks (watchers, agents, Antigravity ACP, TUI, OpenCode, PTYs)
      // and prevent renderer from re-spawning watchers/PTYs while removing on Windows.
      removingWorktreePaths.add(opts.worktreePath);
      try {
        await stopWorktreeProcessesAndSessions(opts.projectId, opts.worktreePath);
        await removeWorktree(project.rootPath, opts.worktreePath, opts.force ?? false);
        return listWorktrees(project.rootPath, project.id, (wtPath) =>
          stateStore.getWorktreeVisibility(wtPath),
        );
      } finally {
        removingWorktreePaths.delete(opts.worktreePath);
      }
    },
  );

  handleIpc(
    'worktrees:setVisibility',
    (_e, opts: { worktreePath: string; visibility: WorktreeVisibility }) => {
      if (opts.visibility !== 'party') partyClient?.revokeSharing(opts.worktreePath);
      stateStore.setWorktreeVisibility(opts.worktreePath, opts.visibility);
      void partyClient?.publishAllLocalWorktrees();
      return { ok: true };
    },
  );

  handleIpc(
    'worktrees:watch',
    (_e, payload: string | { worktreePath: string | null; worktreeId?: string | null } | null) => {
      const worktreePath =
        typeof payload === 'string' || payload === null ? payload : payload.worktreePath;
      activeWatchedWorktreeId =
        typeof payload === 'object' && payload !== null ? payload.worktreeId ?? null : null;

      if (!worktreePath || isPathBeingRemoved(worktreePath)) {
        worktreeWatcher.stop();
        activeWatchedWorktreePath = null;
        return { ok: true };
      }
      activeWatchedWorktreePath = worktreePath;
      worktreeWatcher.watch(worktreePath, () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('worktree:changed', { worktreePath });
        }
        if (activeWatchedWorktreeId) {
          const wtId = activeWatchedWorktreeId;
          void getDiffSummary(worktreePath).then((diff) => {
            partyClient?.emitLocalDiffUpdate(wtId, diff);
          });
          void reviewService?.markStaleIfDiffChanged(wtId, worktreePath);
        }
      });
      return { ok: true };
    },
  );

  // --- Git Diff & Files ---
  handleIpc('git:branchHealth', async (_e, cwd: string, base?: string, fetchRemote?: boolean) => {
    const tree = await localWorktree(cwd);
    return branchHealth(tree.path, base, fetchRemote === true);
  });
  handleIpc('git:diffSummary', async (_e, worktreePath: string) => {
    return getDiffSummary(worktreePath);
  });
  handleIpc('git:log', async (_e, cwd: string) => {
    const tree = await localWorktree(cwd);
    return getGitLog(tree.path);
  });
  handleIpc(
    'git:commit',
    async (_e, opts: { cwd: string; message: string; stageAll?: boolean }) => {
      const tree = await localWorktree(opts.cwd);
      return commitWorktreeChanges(tree.path, opts.message, opts.stageAll !== false);
    },
  );

  handleIpc(
    'git:fileDiff',
    async (
      _e,
      opts: { worktreePath: string; relPath: string; status: DiffFileStatus },
    ) => {
      return getFileDiff(opts.worktreePath, opts.relPath, opts.status);
    },
  );

  handleIpc('fs:tree', (_e, worktreePath: string) => {
    return listFileTree(worktreePath);
  });

  handleIpc('fs:read', (_e, opts: { worktreePath: string; relPath: string }) => {
    return readWorktreeFile(opts.worktreePath, opts.relPath);
  });

  handleIpc(
    'fs:write',
    (_e, opts: { worktreePath: string; relPath: string; content: string }) => {
      writeWorktreeFile(opts.worktreePath, opts.relPath, opts.content);
      return { ok: true };
    },
  );

  // --- Floating Reader & CLI ---
  readerWatcher.onChange((ev) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('reader:fileChanged', ev);
    }
  });

  handleIpc('reader:readFile', (_e, filePath: string) => {
    return readLocalFile(filePath);
  });

  handleIpc('reader:writeFile', (_e, opts: { filePath: string; content: string }) => {
    readerWatcher.markInternalWrite(opts.filePath);
    return writeLocalFile(opts.filePath, opts.content);
  });

  handleIpc('reader:pickFiles', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return [];
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Открыть файл в ридере',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Markdown', extensions: ['md', 'markdown', 'mdx'] },
        { name: 'Текстовые файлы', extensions: ['txt', 'json', 'yaml', 'yml', 'toml', 'ts', 'tsx', 'js', 'jsx', 'css', 'html', 'xml', 'sh', 'py', 'rs', 'go'] },
        { name: 'Все файлы', extensions: ['*'] },
      ],
    });
    if (picked.canceled || !picked.filePaths.length) return [];
    return picked.filePaths;
  });

  handleIpc('reader:watchFiles', (_e, paths: string[]) => {
    readerWatcher.setWatchedPaths(Array.isArray(paths) ? paths : []);
    return { ok: true };
  });

  handleIpc('reader:readImage', (_e, opts: { baseFilePath: string; src: string }) => {
    return readLocalImageDataUrl(opts.baseFilePath, opts.src);
  });

  handleIpc('reader:takePendingOpenFiles', () => {
    const files = pendingOpenFiles;
    pendingOpenFiles = [];
    return files;
  });

  handleIpc('cli:getStatus', async () => {
    return getCliInstallStatus();
  });

  handleIpc('cli:install', async () => {
    return installCliInPath(process.execPath);
  });

  handleIpc('cli:uninstall', async () => {
    return uninstallCliFromPath();
  });

  // --- External Editor / Explorer ---
  handleIpc(
    'shell:openInEditor',
    (_e, opts: { path: string; editor?: 'code' | 'cursor' }) => {
      const cmd = opts.editor ?? stateStore.getState().preferredEditor;
      execFile(cmd, [opts.path], { shell: process.platform === 'win32', windowsHide: true }, () => {
        // best-effort launch
      });
      return { ok: true, editor: cmd };
    },
  );

  handleIpc('shell:openPath', async (_e, targetPath: string) => {
    await shell.openPath(targetPath);
    return { ok: true };
  });

  handleIpc('shell:openAttachment', async (_e, targetPath: string) => {
    if (!isPathInsideAttachmentsDir(app.getPath('userData'), targetPath)) {
      throw new Error('Недопустимый путь к вложению');
    }
    const errMsg = await shell.openPath(targetPath);
    if (errMsg) throw new Error(errMsg);
    return { ok: true };
  });

  handleIpc(
    'media:openLocal',
    async (_e, opts: { mediaId?: string; worktreeId?: string; relPath?: string }) => {
      let resolved: ResolvedAgentMedia;
      if (opts.mediaId) {
        resolved = agentMediaStore.resolveRegisteredMedia(opts.mediaId);
      } else if (opts.worktreeId && opts.relPath) {
        const wtPath = await resolveLocalWorktreePathById(opts.worktreeId);
        if (!wtPath) throw new Error('Worktree не найден');
        resolved = agentMediaStore.resolveWorktreeMedia(wtPath, opts.relPath);
      } else {
        throw new Error('Не указан медиафайл');
      }
      const errMsg = await shell.openPath(resolved.filePath);
      if (errMsg) throw new Error(errMsg);
      return { ok: true };
    },
  );

  handleIpc('shell:openExternal', async (_e, url: string) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { ok: false };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'mailto:') {
      return { ok: false };
    }
    await shell.openExternal(parsed.toString());
    return { ok: true };
  });

  handleIpc(
    'dialog:confirm',
    async (
      _e,
      opts: { message: string; detail?: string; confirmLabel?: string; cancelLabel?: string },
    ) => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        title: 'PartyVibeIDE',
        message: opts.message,
        ...(opts.detail ? { detail: opts.detail } : {}),
        buttons: [opts.cancelLabel ?? 'Отмена', opts.confirmLabel ?? 'Подтвердить'],
        defaultId: 1,
        cancelId: 0,
      });
      if (!mainWindow.isDestroyed()) {
        mainWindow.focus();
        mainWindow.webContents.focus();
      }
      return response === 1;
    },
  );

  // --- Agents ---
  handleIpc('agents:detect', async () => detectInstalledAgents());
  handleIpc('agents:usage', async (_e, forceRefresh?: boolean) => {
    const [base, openCode] = await Promise.all([
      getAgentsUsage(Boolean(forceRefresh)),
      fetchOpenCodeGoUsage(Boolean(forceRefresh)),
    ]);
    return base.map((item) => {
      if (item.type !== 'opencode') return item;
      const hasGoQuota =
        openCode.fiveHourPercent !== null ||
        openCode.weeklyPercent !== null ||
        openCode.monthlyPercent !== null;
      return {
        ...item,
        label: hasGoQuota ? 'OpenCode Go' : item.label,
        available: item.available || openCode.connected,
        connectedAccount: openCode.connected,
        accountSource: openCode.source,
        limitPercent: openCode.fiveHourPercent,
        secondaryPercent: openCode.weeklyPercent,
        tertiaryPercent: openCode.monthlyPercent,
        resetLabel: openCode.resetLabel,
        detail: openCode.detail || item.detail,
      };
    });
  });
  handleIpc('usage:openCodeLogin', async () => {
    await openOpenCodeLoginWindow(mainWindow);
    return { ok: true };
  });
  handleIpc('usage:openCodeDisconnect', async () => {
    await disconnectOpenCode();
    return { ok: true };
  });
  handleIpc(
    'agents:models',
    async (_e, opts: { agentType: AgentType; forceRefresh?: boolean; cwd?: string }) => {
      if (opts.agentType === 'opencode') {
        try {
          const dir = opts.cwd ? (await localWorktree(opts.cwd)).path : process.cwd();
          return await openCode.models(dir);
        } catch {
          return fetchAgentModels('opencode', opts.forceRefresh);
        }
      }
      return fetchAgentModels(opts.agentType, opts.forceRefresh);
    },
  );
  handleIpc('opencode:history', (_e, id: string, cwd: string) => openCode.history(id, cwd));
  handleIpc('opencode:commands', async (_e, cwd: string) =>
    openCode.commands((await localWorktree(cwd)).path));
  handleIpc(
    'composer:commands',
    async (_e, opts: { agentType: AgentType; cwd: string }) => {
      if (!opts || !['agy', 'claude', 'codex', 'opencode', 'kimi', 'grok'].includes(opts.agentType)) {
        return [];
      }
      const agentType = opts.agentType as Exclude<AgentType, 'pty'>;
      const tree = await localWorktree(opts.cwd);
      return discoverComposerCommands(agentType, tree.path, {
        openCodeCommands: agentType === 'opencode'
          ? () => openCode.commands(tree.path)
          : undefined,
      });
    },
  );
  handleIpc('composer:files', async (_e, cwd: string) => {
    const tree = await localWorktree(cwd);
    return listWorktreeMentions(tree.path);
  });
  handleIpc('opencode:sessions', async (_e, cwd: string, archived: boolean, search: string) =>
    openCode.sessions((await localWorktree(cwd)).path, archived, search));
  handleIpc('opencode:manage', async (_e, cwd: string, input: OpenCodeSessionAction) => {
    const tree = await localWorktree(cwd);
    const hasNativeInWorktree = [...nativeRuns.values()].some((r) => r.worktreeId === tree.id);
    if (hasNativeInWorktree) throw new Error('Сначала дождись ответа OpenCode');
    return openCode.manage(tree.path, input);
  });
  handleIpc('opencode:new', (_e, id: string) => openCode.reset(id));
  handleIpc(
    'opencode:inboxUpdate',
    async (_e, opts: { chatId: string; inboxId: string; delivery: PromptDelivery }) => {
      await openCode.updateInboxDelivery(opts.chatId, opts.inboxId, opts.delivery);
      return { ok: true };
    },
  );
  handleIpc(
    'opencode:inboxCancel',
    async (_e, opts: { chatId: string; inboxId: string }) => {
      await openCode.cancelInboxItem(opts.chatId, opts.inboxId);
      return { ok: true };
    },
  );
  handleIpc('opencode:pending', (_e, opts: { chatId: string; cwd: string }) =>
    openCode.listPending(opts.chatId, opts.cwd),
  );
  handleIpc(
    'agents:replyQuestion',
    async (
      _e,
      opts: {
        chatId: string;
        requestId: string;
        kind: 'question' | 'permission';
        decision?: 'once' | 'always' | 'reject';
        answer?: Record<string, string | number | boolean | string[]>;
        answerSummary?: string;
        cancelled?: boolean;
        message?: string;
      },
    ) => {
      if (opts.kind === 'permission') {
        if (agyAcp?.hasPendingPermission(opts.chatId, opts.requestId)) {
          agyAcp.replyPermission(opts.chatId, opts.requestId, opts.decision ?? 'reject');
          return { ok: true };
        }
        await openCode.replyPermission(
          opts.chatId,
          opts.requestId,
          opts.decision ?? 'reject',
          opts.message,
        );
      } else if (opts.cancelled) {
        await openCode.cancelForm(opts.chatId, opts.requestId, opts.message);
      } else {
        await openCode.replyForm(opts.chatId, opts.requestId, opts.answer ?? {}, opts.answerSummary);
      }
      return { ok: true };
    },
  );
  handleIpc('settings:getMinimizeToTray', () => stateStore.getMinimizeToTray());
  handleIpc('settings:setMinimizeToTray', (_e, enabled: boolean) => stateStore.setMinimizeToTray(Boolean(enabled)));
  handleIpc('settings:getUiSetupMode', () => stateStore.getUiSetupMode());
  handleIpc('settings:setUiSetupMode', (_e, mode: UiSetupPreference) =>
    stateStore.setUiSetupMode(mode),
  );

  const encodeSttSecret = (plain: string): string => {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        return `safe:${safeStorage.encryptString(plain).toString('base64')}`;
      }
    } catch {
      // fallback below
    }
    return `plain:${plain}`;
  };

  const decodeSttSecret = (encoded?: string): string => {
    if (!encoded) return '';
    if (encoded.startsWith('safe:')) {
      try {
        return safeStorage.decryptString(Buffer.from(encoded.slice(5), 'base64'));
      } catch {
        return '';
      }
    }
    if (encoded.startsWith('plain:')) return encoded.slice(6);
    return encoded;
  };

  handleIpc('voice:ensureMicPermission', async () => {
    if (process.platform === 'darwin') {
      const status = systemPreferences.getMediaAccessStatus('microphone');
      if (status === 'granted') return { granted: true, status };
      const granted = await systemPreferences.askForMediaAccess('microphone');
      return { granted, status: granted ? 'granted' : 'denied' };
    }
    return { granted: true, status: 'granted' };
  });

  handleIpc('stt:getSettings', () => stateStore.getVoiceDictationSettings());
  handleIpc('stt:updateSettings', (_e, patch: VoiceDictationSettingsUpdate) =>
    stateStore.updateVoiceDictationSettings(patch, encodeSttSecret),
  );

  handleIpc('githubWatcher:getSnapshot', () => {
    if (!githubWatcher) {
      return {
        settings: stateStore.getGitHubWatcherSettings(),
        hasToken: stateStore.hasGitHubWatcherToken(),
        polling: false,
        lastPollAt: null,
        lastPollError: null,
        tasks: stateStore.getGitHubWatcherTasks(),
      };
    }
    return githubWatcher.getSnapshot();
  });
  handleIpc('githubWatcher:updateSettings', (_e, patch: GitHubWatcherSettingsUpdate) => {
    stateStore.updateGitHubWatcherSettings(patch, encodeSttSecret);
    if (githubWatcher) {
      githubWatcher.reschedule();
      if (stateStore.getGitHubWatcherSettings().enabled && stateStore.hasGitHubWatcherToken()) {
        void githubWatcher.pollOnce();
      }
      return githubWatcher.getSnapshot();
    }
    return {
      settings: stateStore.getGitHubWatcherSettings(),
      hasToken: stateStore.hasGitHubWatcherToken(),
      polling: false,
      lastPollAt: null,
      lastPollError: null,
      tasks: stateStore.getGitHubWatcherTasks(),
    };
  });
  handleIpc('githubWatcher:verifyToken', async (_e, tokenOverride?: string | null) => {
    if (!githubWatcher) {
      const client = new GitHubClient({
        getToken: () => decodeSttSecret(stateStore.getGitHubWatcherTokenEncoded()) || null,
      });
      return client.verifyToken(tokenOverride);
    }
    return githubWatcher.verifyToken(tokenOverride);
  });
  handleIpc('githubWatcher:pollNow', async () => {
    if (!githubWatcher) {
      return {
        settings: stateStore.getGitHubWatcherSettings(),
        hasToken: stateStore.hasGitHubWatcherToken(),
        polling: false,
        lastPollAt: null,
        lastPollError: 'Наблюдатель не инициализирован',
        tasks: stateStore.getGitHubWatcherTasks(),
      };
    }
    return githubWatcher.pollOnce(true);
  });
  handleIpc('githubWatcher:markFailed', async (_e, taskId: string) => {
    if (!githubWatcher) {
      return {
        settings: stateStore.getGitHubWatcherSettings(),
        hasToken: stateStore.hasGitHubWatcherToken(),
        polling: false,
        lastPollAt: null,
        lastPollError: null,
        tasks: stateStore.getGitHubWatcherTasks(),
      };
    }
    return githubWatcher.markInterruptedTaskFailed(taskId);
  });
  handleIpc('githubWatcher:retryTask', async (_e, taskId: string) => {
    if (!githubWatcher) {
      throw new Error('Наблюдатель не инициализирован');
    }
    return githubWatcher.retryTask(taskId);
  });
  handleIpc('githubWatcher:removeWorktree', async (_e, taskId: string) => {
    if (!githubWatcher) {
      throw new Error('Наблюдатель не инициализирован');
    }
    return githubWatcher.removeTaskWorktree(taskId);
  });
  handleIpc('workflows:getSnapshot', (_e, projectId?: string) => {
    if (!workflowEngine) {
      return {
        workflows: [],
        runs: [],
        settings: stateStore.getWorkflowSettings(),
      };
    }
    return workflowEngine.getSnapshot(projectId);
  });
  handleIpc('workflows:refresh', (_e, projectId?: string) => {
    if (!workflowEngine) {
      return {
        workflows: [],
        runs: [],
        settings: stateStore.getWorkflowSettings(),
      };
    }
    return workflowEngine.refreshWorkflows(projectId);
  });
  handleIpc('workflows:setEnabled', (_e, opts: { workflowId: string; enabled: boolean }) => {
    stateStore.setWorkflowEnabled(opts.workflowId, opts.enabled);
    if (!workflowEngine) {
      return {
        workflows: [],
        runs: [],
        settings: stateStore.getWorkflowSettings(),
      };
    }
    return workflowEngine.refreshWorkflows();
  });
  handleIpc('workflows:updateSettings', (_e, patch: Record<string, unknown>) => {
    stateStore.updateWorkflowSettings(patch);
    if (!workflowEngine) {
      return {
        workflows: [],
        runs: [],
        settings: stateStore.getWorkflowSettings(),
      };
    }
    return workflowEngine.refreshWorkflows();
  });
  handleIpc(
    'workflows:run',
    async (
      _e,
      req: {
        workflowId?: string;
        name?: string;
        scope?: 'project' | 'global';
        worktreeId: string;
        sessionId?: string;
        inputs?: Record<string, unknown>;
      },
    ) => {
      if (!workflowEngine) throw new Error('Движок workflows не инициализирован');
      return workflowEngine.startManualRun(req);
    },
  );
  handleIpc('workflows:stop', async (_e, runId: string) => {
    if (!workflowEngine) return { ok: false };
    return workflowEngine.stopRun(runId);
  });
  handleIpc('workflows:resume', async (_e, runId: string) => {
    if (!workflowEngine) throw new Error('Движок workflows не инициализирован');
    return workflowEngine.resumeRun(runId);
  });
  handleIpc('workflows:getRun', (_e, runId: string) => {
    return workflowEngine ? workflowEngine.getRun(runId) : null;
  });
  handleIpc('workflows:openFile', async (_e, filePath: string) => {
    if (!filePath || typeof filePath !== 'string') {
      throw new Error('Не указан путь к файлу workflow');
    }
    const err = await shell.openPath(filePath);
    if (err) throw new Error(err);
    return { ok: true };
  });
  handleIpc('workflows:validateFile', (_e, filePath: string) => {
    if (!filePath || !existsSync(filePath)) {
      return { valid: false, error: `Файл не найден: ${filePath}` };
    }
    try {
      const parsed = parseWorkflowSource(readFileSync(filePath, 'utf8'));
      return { valid: true, meta: parsed.meta };
    } catch (err) {
      return {
        valid: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
  handleIpc('stt:listAssets', () => voiceStt.listAssets());
  handleIpc('stt:downloadAssets', async (_e, ids: TinyAsrAssetId[]) => {
    return voiceStt.downloadAssets(ids, (progress) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send('stt:downloadProgress', progress);
        }
      }
    });
  });
  handleIpc('stt:deleteAsset', (_e, id: TinyAsrAssetId) => voiceStt.deleteAsset(id));
  handleIpc('stt:readAsset', (_e, id: TinyAsrAssetId) => voiceStt.readAsset(id));

  handleIpc('autocomplete:getSettings', () => stateStore.getAutocompleteSettings());
  handleIpc('autocomplete:updateSettings', (_e, patch: AutocompleteSettingsUpdate) => {
    const prev = stateStore.getAutocompleteSettings();
    const next = stateStore.updateAutocompleteSettings(patch);
    if (!next.enabled || next.engine !== prev.engine || next.modelId !== prev.modelId) {
      localAutocomplete.unload();
    }
    return next;
  });
  handleIpc('autocomplete:listModels', () => localAutocomplete.listModels());
  handleIpc('autocomplete:getStatus', () =>
    localAutocomplete.getStatus(stateStore.getAutocompleteSettings()),
  );
  handleIpc('autocomplete:downloadModel', async (_e, id: AutocompleteModelId) => {
    const broadcastProgress = (progress: {
      target: 'runtime' | AutocompleteModelId;
      progress: number;
    }) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send('autocomplete:downloadProgress', progress);
        }
      }
    };
    await localAutocomplete.ensureRuntimeDownloaded(broadcastProgress);
    return localAutocomplete.downloadModel(id, broadcastProgress);
  });
  handleIpc('autocomplete:deleteModel', (_e, id: AutocompleteModelId) =>
    localAutocomplete.deleteModel(id),
  );
  handleIpc('autocomplete:unload', () => localAutocomplete.unload());
  handleIpc('autocomplete:complete', async (_e, req: AutocompleteRequest) =>
    localAutocomplete.complete(stateStore.getAutocompleteSettings(), req),
  );
  handleIpc('autocomplete:cancel', (_e, requestId?: string) => {
    localAutocomplete.cancel(requestId);
    return { ok: true };
  });
  handleIpc('autocomplete:test', async () =>
    localAutocomplete.testConnection(stateStore.getAutocompleteSettings()),
  );
  handleIpc(
    'stt:transcribeCloud',
    async (_e, opts: { audioBytes: Uint8Array; mimeType: string; language?: string }) => {
      const raw = stateStore.getVoiceDictationRaw();
      const apiKey = decodeSttSecret(raw.cloudApiKeyEncoded);
      const text = await transcribeWithOpenAiCompatible({
        baseUrl: raw.cloudBaseUrl,
        apiKey,
        model: raw.cloudModel,
        language: opts.language ?? raw.cloudLanguage,
        audioBytes: opts.audioBytes instanceof Uint8Array ? opts.audioBytes : new Uint8Array(opts.audioBytes),
        mimeType: opts.mimeType || 'audio/webm',
      });
      return { text };
    },
  );
  handleIpc(
    'window:setTheme',
    (_e, opts: { themeId?: string; backgroundColor?: string; symbolColor?: string }) => {
      if (typeof opts?.themeId === 'string') {
        tui.setTheme(opts.themeId);
        lastWindowTheme.themeId = opts.themeId;
      }
      const hex = /^#[0-9a-fA-F]{6}$/;
      const bg = typeof opts?.backgroundColor === 'string' && hex.test(opts.backgroundColor)
        ? opts.backgroundColor
        : null;
      const sym = typeof opts?.symbolColor === 'string' && hex.test(opts.symbolColor)
        ? opts.symbolColor
        : null;
      if (bg) lastWindowTheme.bg = bg;
      if (sym) lastWindowTheme.sym = sym;

      const applyChrome = (win: BrowserWindow | null) => {
        if (!win || win.isDestroyed()) return;
        if (bg) win.setBackgroundColor(bg);
        if (process.platform !== 'darwin' && bg && sym && typeof win.setTitleBarOverlay === 'function') {
          try {
            win.setTitleBarOverlay({ color: bg, symbolColor: sym, height: TITLEBAR_OVERLAY_HEIGHT });
          } catch {
            // ignore on platforms without titleBarOverlay support
          }
        }
      };

      applyChrome(mainWindow);
      applyChrome(partyChatWindow);
      if (partyChatWindow && !partyChatWindow.isDestroyed() && typeof opts?.themeId === 'string') {
        partyChatWindow.webContents.send('window:themeChanged', opts.themeId);
      }
      return { ok: Boolean(mainWindow && !mainWindow.isDestroyed()) };
    },
  );
  handleIpc('party-chat:openWindow', () => openPartyChatWindow());
  handleIpc('party-chat:closeWindow', () => closePartyChatWindow());
  handleIpc('party-chat:getWindowState', () => getPartyChatWindowState());
  handleIpc('party-chat:setAlwaysOnTop', (_e, enabled: boolean) => {
    if (partyChatWindow && !partyChatWindow.isDestroyed()) {
      partyChatWindow.setAlwaysOnTop(Boolean(enabled));
    }
    broadcastPartyChatWindowState();
    return getPartyChatWindowState();
  });
  handleIpc('stream-window:listDisplays', () => listStreamDisplays());
  handleIpc('stream-window:getState', () => getStreamWindowState());
  handleIpc(
    'stream-window:moveToDisplay',
    (_e, opts: { displayId?: number; fullscreen?: boolean }) =>
      moveStreamPopoutToDisplay(opts?.displayId, opts?.fullscreen),
  );
  handleIpc('stream-window:setFullscreen', (_e, enabled: boolean) => {
    if (streamPopoutWindow && !streamPopoutWindow.isDestroyed()) {
      streamPopoutWindow.setFullScreen(Boolean(enabled));
      streamPopoutWindow.focus();
    }
    broadcastStreamWindowState();
    return getStreamWindowState();
  });
  handleIpc('stream-window:setAlwaysOnTop', (_e, enabled: boolean) => {
    if (streamPopoutWindow && !streamPopoutWindow.isDestroyed()) {
      streamPopoutWindow.setAlwaysOnTop(Boolean(enabled));
    }
    broadcastStreamWindowState();
    return getStreamWindowState();
  });
  handleIpc('agents:clearSession', (_e, chatId: string) => {
    stateStore.clearAgentSession(chatId);
    sessionStore?.clearAgentSession(chatId);
    return { ok: true };
  });

  // --- Unified Sessions & Handoff ---
  handleIpc('sessions:list', (_e, worktreeId?: string) => {
    return sessionStore.listSessions(worktreeId);
  });
  handleIpc('sessions:upsert', (_e, session: UnifiedSessionRecord) => {
    return sessionStore.upsertSession(session);
  });
  handleIpc(
    'sessions:update',
    (
      _e,
      opts: {
        sessionId: string;
        patch: Partial<
          Pick<
            UnifiedSessionRecord,
            'title' | 'mode' | 'agentType' | 'model' | 'effort' | 'privateChat' | 'updatedAt'
          >
        >;
      },
    ) => {
      return sessionStore.updateSession(opts.sessionId, opts.patch);
    },
  );
  handleIpc('sessions:delete', (_e, sessionId: string) => {
    stateStore.clearAgentSession(sessionId);
    stateStore.setOpenCodeSession(sessionId, null);
    return { ok: sessionStore.deleteSession(sessionId) };
  });
  handleIpc('sessions:events', (_e, opts: { sessionId: string; limit?: number }) => {
    return sessionStore.getSessionEvents(opts.sessionId, opts.limit);
  });
  handleIpc('sessions:appendEvent', (_e, opts: { sessionId: string; event: AgentEvent }) => {
    sessionStore.appendEvent(opts.sessionId, opts.event);
    return { ok: true };
  });
  handleIpc('sessions:replaceEvents', (_e, opts: { sessionId: string; events: AgentEvent[] }) => {
    sessionStore.replaceSessionEvents(opts.sessionId, opts.events);
    return { ok: true };
  });
  handleIpc(
    'sessions:handoff',
    (
      _e,
      opts: {
        sourceSessionId: string;
        targetMode: SessionMode;
        targetAgentType?: AgentType;
        terminalContextText?: string;
        forceNew?: boolean;
        hasActiveProcess?: boolean;
      },
    ) => {
      const result = sessionStore.handoffSession(opts);
      // Mirror OpenCode provider binding to LocalStateStore so OpenCodeSessions resumes seamlessly.
      const ocBinding = sessionStore.getAgentSession('opencode', result.session.id);
      if (ocBinding?.sessionId) {
        stateStore.setOpenCodeSession(result.session.id, ocBinding.sessionId);
      }
      if (result.session.mode === 'tui') {
        tui.openSession(result.session.worktreeId, result.session.id);
      }
      return result;
    },
  );
  handleIpc('helpers:list', (_e, parentSessionId: string) => {
    return helperBridge ? helperBridge.getHelperStatuses(parentSessionId) : [];
  });
  handleIpc('helpers:close', async (_e, opts: { parentSessionId?: string; helperId: string }) => {
    if (!helperBridge) return { ok: false };
    return helperBridge.closeHelper(opts);
  });
  handleIpc(
    'helpers:spawn',
    async (
      _e,
      opts: {
        parentSessionId: string;
        title: string;
        prompt: string;
        agentType?: AgentType;
        model?: string;
        isolated?: boolean;
      },
    ) => {
      if (!helperBridge) throw new Error('Helper bridge is not initialized');
      return helperBridge.spawnHelper(opts);
    },
  );

  handleIpc('sessions:providerSessions', (_e, sessionId: string) => {
    return sessionStore.listProviderSessions(sessionId);
  });
  handleIpc(
    'sessions:migrateLegacy',
    (
      _e,
      payload: {
        sessionsByWorktree: Record<
          string,
          Array<{
            id: string;
            worktreeId: string;
            title: string;
            agentType: AgentType;
            threadId?: string;
            privateChat?: boolean;
            mode?: SessionMode;
            createdAt?: number;
            updatedAt?: number;
          }>
        >;
        chatEventsBySession: Record<string, AgentEvent[]>;
        worktreePrefsById?: Record<
          string,
          { chatAgent?: AgentType; tuiAgent?: AgentType; ptyAgent?: AgentType }
        >;
        activeSessionIdByWorktree?: Record<string, string>;
      },
    ) => {
      return sessionStore.migrateFromRendererLocalStorage(payload);
    },
  );

  handleIpc(
    'agents:runPrompt',
    async (
      _e,
      opts: {
        worktreeId: string;
        chatId: string;
        share?: ThreadTarget;
        cwd: string;
        agentType: AgentType;
        prompt: string;
        attachments?: PromptAttachment[];
        model?: string;
        effort?: string;
        contextTurns?: Array<{ role: 'user' | 'assistant'; text: string }>;
        delivery?: PromptDelivery;
      },
    ) => {
      desktopUpdates.assertCanStartWork();
      if (partyClient.submissionsPaused()) throw new Error('Дождись подключения или выбери «Позже».');
      const savedAttachments = validateAndSaveAttachments(
        app.getPath('userData'),
        opts.chatId,
        opts.attachments,
      );
      if (!opts.prompt.trim() && savedAttachments.length === 0) {
        throw new Error('Введите сообщение или прикрепите файл');
      }
      const share = sensitivePrompt(opts.prompt) ? undefined : opts.share;
      const existingNative = nativeRuns.get(opts.chatId);
      if (existingNative) {
        if (opts.agentType === 'opencode' && opts.delivery) {
          const submitted = await openCode.submitToRunning(
            opts.chatId,
            opts.prompt,
            opts.delivery,
            savedAttachments,
            share,
          );
          return { ok: true, inboxId: submitted.inboxId, delivery: submitted.delivery };
        }
        throw new Error('OpenCode ещё работает в этой сессии');
      }
      if (opts.agentType === 'opencode' && opts.delivery) {
        // Never turn a stale inbox submission into a new, independently published run.
        throw new Error('Ответ OpenCode уже завершён. Проверь видимость и отправь сообщение заново.');
      }
      const runId = crypto.randomUUID();
      stoppedChatTurnIds.delete(opts.chatId);
      const preTurnFingerprint = await captureWorktreeFingerprint(opts.cwd).catch(() => null);
      let turnFinalized = false;
      const publish = partyClient.beginAgentRun(opts.worktreeId, opts.cwd, opts.agentType, share, opts.chatId, runId);
      const emit = (event: AgentEvent, localOnly = false) => {
        const enriched = { ...event, runId };
        sessionStore?.appendEvent(opts.chatId, enriched);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('agents:event', {
            worktreeId: opts.worktreeId, chatId: opts.chatId, source: opts.agentType, event: enriched,
          });
        }
        if (!localOnly) publish(event);
        if (event.type === 'status' && (event.state === 'idle' || event.state === 'error')) {
          if (activeChatTurnEmitters.get(opts.chatId) === turnEmitter) {
            activeChatTurnEmitters.delete(opts.chatId);
          }
          if (!turnFinalized) {
            turnFinalized = true;
            const wasStopped = stoppedChatTurnIds.delete(opts.chatId);
            const finalState: 'idle' | 'error' | 'stopped' = wasStopped
              ? 'stopped'
              : event.state === 'error'
                ? 'error'
                : 'idle';
            if (finalState === 'idle' && preTurnFingerprint !== null && workflowEngine) {
              void captureWorktreeFingerprint(opts.cwd)
                .then((postFingerprint) => {
                  const hasChanges = postFingerprint !== preTurnFingerprint;
                  return workflowEngine?.handleTurnFinished({
                    sessionId: opts.chatId,
                    worktreeId: opts.worktreeId,
                    finalState: 'idle',
                    hasChanges,
                  });
                })
                .catch(() => {});
            }
          }
        }
        if (opts.worktreeId !== activeWatchedWorktreeId && (event.type === 'tool_result' ||
            (event.type === 'status' && (event.state === 'idle' || event.state === 'error')))) {
          partyClient.refreshPublishedDiff(opts.worktreeId, opts.cwd);
        }
      };
      const turnEmitter = (event: AgentEvent) => emit(event);
      activeChatTurnEmitters.set(opts.chatId, turnEmitter);
      if (sessionStore?.getSession(opts.chatId)) {
        sessionStore.updateSession(opts.chatId, {
          agentType: opts.agentType,
          model: opts.model || undefined,
          ...(opts.effort ? { effort: opts.effort } : {}),
        });
      }
      const baseContextTurns =
        opts.contextTurns && opts.contextTurns.length > 0
          ? opts.contextTurns
          : sessionStore?.getConversationTurns(opts.chatId, 12);
      const isFirstTurnOfNormalSession =
        Boolean(helperBridge?.apiUrl) &&
        !helperBridge?.isHelperSession(opts.chatId) &&
        (sessionStore?.countSessionEvents(opts.chatId) ?? 0) === 0;
      const effectiveContextTurns = isFirstTurnOfNormalSession
        ? [
            { role: 'assistant' as const, text: buildParentHelpersInstruction() },
            ...(baseContextTurns ?? []),
          ]
        : baseContextTurns;
      if (opts.agentType === 'opencode') {
        agentManager.stop(opts.worktreeId, opts.chatId);
        agyAcp.stop(opts.worktreeId, opts.chatId);
        const existingOc = sessionStore?.getAgentSession('opencode', opts.chatId);
        if (existingOc?.sessionId && !stateStore.getState().openCodeSessions[opts.chatId]) {
          stateStore.setOpenCodeSession(opts.chatId, existingOc.sessionId);
        }
        const res = await submitOpenCode(
          opts.worktreeId,
          opts.chatId,
          opts.cwd,
          opts.prompt,
          emit,
          opts.model,
          savedAttachments,
          share,
          effectiveContextTurns,
          opts.effort,
        );
        const ocSessionId = stateStore.getState().openCodeSessions[opts.chatId];
        if (ocSessionId) {
          sessionStore?.setAgentSession('opencode', opts.chatId, ocSessionId, opts.cwd);
        }
        return res;
      }
      if (opts.agentType === 'agy') {
        agentManager.stop(opts.worktreeId, opts.chatId);
        const ok = agyAcp.runPrompt({
          worktreeId: opts.worktreeId,
          chatId: opts.chatId,
          cwd: opts.cwd,
          prompt: opts.prompt,
          emit,
          model: opts.model,
          effort: opts.effort,
          attachments: savedAttachments,
          contextTurns: effectiveContextTurns,
          delivery: opts.delivery,
        });
        return { ok };
      }
      agyAcp.stop(opts.worktreeId, opts.chatId);
      const ok = await agentManager.runPrompt(
        opts.worktreeId,
        opts.cwd,
        opts.agentType,
        opts.prompt,
        (_wtId, ev) => emit(ev),
        opts.model,
        opts.effort,
        savedAttachments,
        {
          chatId: opts.chatId,
          contextTurns: effectiveContextTurns,
          delivery: opts.delivery,
          extraEnv: helperBridge?.getEnvForSession(opts.chatId, opts.worktreeId),
        },
      );
      return { ok };
    },
  );

  handleIpc('agents:stop', async (_e, worktreeId: string, chatId?: string) => {
    if (chatId) {
      stoppedChatTurnIds.add(chatId);
      const run = nativeRuns.get(chatId);
      if (run) {
        openCode.stop(run.chatId);
        await run.done;
      } else if (agyAcp.stop(worktreeId, chatId)) {
        partyClient.endAgentRun(worktreeId);
      } else if (agentManager.stop(worktreeId, chatId)) {
        partyClient.endAgentRun(worktreeId);
      }
      return { ok: true };
    }
    for (const s of sessionStore?.listSessions(worktreeId) ?? []) {
      stoppedChatTurnIds.add(s.id);
    }
    const matchingNative = [...nativeRuns.values()].filter((r) => r.worktreeId === worktreeId);
    for (const run of matchingNative) {
      openCode.stop(run.chatId);
    }
    if (matchingNative.length > 0) {
      await Promise.all(matchingNative.map((r) => r.done.catch(() => {})));
    }
    const stoppedAgy = agyAcp.stop(worktreeId);
    const stoppedCli = agentManager.stop(worktreeId);
    if (stoppedAgy || stoppedCli) {
      partyClient.endAgentRun(worktreeId);
    }
    return { ok: true };
  });

  // --- PTY Terminals ---
  const detectAvailableShells = (): ShellOption[] => {
    const shells: ShellOption[] = [];
    if (process.platform === 'win32') {
      const gitBashCandidates = [
        'C:\\Program Files\\Git\\bin\\bash.exe',
        'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
        'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
        join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Git', 'bin', 'bash.exe'),
      ];
      const gitBash = gitBashCandidates.find((p) => p && existsSync(p));
      if (gitBash) {
        shells.push({ id: 'git-bash', label: 'Git Bash', executable: gitBash });
      }

      const pwshCandidates = [
        'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
        'C:\\Program Files\\PowerShell\\7-preview\\pwsh.exe',
      ];
      let pwshExe = pwshCandidates.find((p) => existsSync(p));
      if (!pwshExe) {
        try {
          const out = execFileSync('where.exe', ['pwsh.exe'], { encoding: 'utf8', windowsHide: true });
          const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
          if (first && existsSync(first)) pwshExe = first;
        } catch {
          // not installed
        }
      }
      if (pwshExe) {
        shells.push({ id: 'pwsh', label: 'PowerShell 7', executable: pwshExe });
      }

      shells.push({ id: 'powershell', label: 'PowerShell', executable: 'powershell.exe' });
      shells.push({ id: 'cmd', label: 'CMD', executable: 'cmd.exe' });

      if (existsSync('C:\\Windows\\System32\\wsl.exe')) {
        shells.push({ id: 'wsl', label: 'WSL', executable: 'wsl.exe' });
      }
    } else {
      const unixCandidates: ShellOption[] = [
        { id: 'zsh', label: 'zsh', executable: '/bin/zsh' },
        { id: 'bash', label: 'bash', executable: '/bin/bash' },
        { id: 'fish', label: 'fish', executable: '/opt/homebrew/bin/fish' },
        { id: 'fish-usr', label: 'fish', executable: '/usr/local/bin/fish' },
      ];
      for (const cand of unixCandidates) {
        if (existsSync(cand.executable) && !shells.some((s) => s.label === cand.label)) {
          shells.push(cand);
        }
      }
      if (shells.length === 0) {
        shells.push({ id: 'sh', label: 'sh', executable: process.env.SHELL || '/bin/sh' });
      }
    }
    return shells;
  };

  const fromDesktop = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents &&
    event.senderFrame === mainWindow.webContents.mainFrame;

  ipcMain.on('errors:log', (event, payload) => {
    if (!fromDesktop(event)) return;
    logRendererErrorReport(payload);
  });

  handleIpc('pty:shells', () => detectAvailableShells());
  handleIpc('tui:spawn', (event, opts) => {
    if (!tuiEnabled) throw new Error('TUI disabled');
    if (!fromDesktop(event)) throw new Error('Untrusted TUI request');
    return tui.spawn(opts);
  });
  handleIpc('tui:openSession', (event, opts: { worktreeId: string; sessionId: string }) => {
    if (!tuiEnabled) throw new Error('TUI disabled');
    if (!fromDesktop(event)) throw new Error('Untrusted TUI request');
    return { ok: tui.openSession(opts.worktreeId, opts.sessionId) };
  });
  handleIpc('tui:selectAgent', (event, id: string, agentType: AgentType) => {
    if (!tuiEnabled) throw new Error('TUI disabled');
    if (!fromDesktop(event) || typeof id !== 'string') throw new Error('Untrusted TUI request');
    tui.selectAgent(id, agentType);
  });
  handleIpc('tui:pickAttachments', async (event, id: string) => {
    if (!tuiEnabled) throw new Error('TUI disabled');
    if (!fromDesktop(event) || typeof id !== 'string') throw new Error('Untrusted TUI request');
    return tui.pickAttachments(id);
  });
  handleIpc('tui:attachFiles', (event, id: string, paths: string[]) => {
    if (!tuiEnabled) throw new Error('TUI disabled');
    if (!fromDesktop(event) || typeof id !== 'string' || !Array.isArray(paths)) {
      throw new Error('Untrusted TUI request');
    }
    return tui.attachFiles(id, paths.filter((p): p is string => typeof p === 'string'));
  });
  ipcMain.on('tui:paste', (event, id: string, text?: string) => {
    if (!fromDesktop(event) || typeof id !== 'string') return;
    if (text === undefined) {
      const clipText = clipboard.readText();
      if (clipText) {
        tui.input(id, clipText, true);
      } else {
        tui.attachClipboardImage(id);
      }
      return;
    }
    if (typeof text === 'string') tui.input(id, text, true);
  });

  handleIpc('pty:captureBuffer', async (event, id: string) => {
    if (!fromDesktop(event) || typeof id !== 'string') return '';
    const mirror = ptyMirrors.get(id);
    if (!mirror) return '';
    return mirror.readCleanText();
  });

  handleIpc(
    'pty:spawn',
    async (
      _event,
      opts: {
        id: string;
        cwd?: string;
        cols?: number;
        rows?: number;
        agentType?: AgentType;
        shellId?: string;
        localWorktreeId?: string;
        shareWithParty?: boolean;
        chatSessionId?: string;
        resumeProviderSessionId?: string;
      },
    ) => {
      desktopUpdates.assertCanStartWork();
      if (opts.id.startsWith('tui:')) throw new Error('Reserved terminal ID');
      if (isPathBeingRemoved(opts.cwd)) throw new Error('Worktree сейчас удаляется');
      const existing = ptySessions.get(opts.id);
      if (existing) {
        existing.kill();
        ptySessions.delete(opts.id);
        ptyCwds.delete(opts.id);
        disposePtyMirror(opts.id);
        unsharePty(opts.id, null);
      }

      const availableShells = detectAvailableShells();
      const chosenShell =
        (opts.shellId ? availableShells.find((s) => s.id === opts.shellId) : null) ??
        availableShells[0] ?? {
          id: process.platform === 'win32' ? 'powershell' : 'sh',
          label: process.platform === 'win32' ? 'PowerShell' : 'sh',
          executable: process.platform === 'win32' ? 'powershell.exe' : process.env.SHELL || '/bin/sh',
        };

      const descriptor = opts.agentType ? getAgentDescriptor(opts.agentType) : null;
      const resumedSessionId =
        opts.resumeProviderSessionId?.trim() ||
        (opts.chatSessionId && descriptor
          ? sessionStore?.getAgentSession(descriptor.type, opts.chatSessionId, opts.cwd)?.sessionId
          : undefined) ||
        undefined;
      const interactiveArgs =
        descriptor && opts.agentType
          ? buildInteractiveLaunchArgs(opts.agentType, { sessionId: resumedSessionId })
          : [];
      const agentCommand = descriptor
        ? formatInteractiveAgentCommand(descriptor.command, interactiveArgs, chosenShell.id)
        : '';
      const file = chosenShell.executable;
      let args: string[] = [];

      if (chosenShell.id === 'git-bash' || chosenShell.id === 'bash' || chosenShell.id === 'zsh') {
        args = descriptor
          ? ['-l', '-c', `${agentCommand}; exec "${chosenShell.executable}" -l`]
          : ['-l'];
      } else if (chosenShell.id === 'powershell' || chosenShell.id === 'pwsh') {
        args = descriptor ? ['-NoExit', '-Command', agentCommand] : [];
      } else if (chosenShell.id === 'cmd') {
        args = descriptor ? ['/K', agentCommand] : [];
      } else if (chosenShell.id === 'wsl') {
        args = descriptor ? ['--', 'bash', '-lc', `${agentCommand}; exec bash -l`] : [];
      } else {
        args = descriptor ? ['-c', `${agentCommand}; exec "${chosenShell.executable}"`] : [];
      }

      const helperEnv = helperBridge?.getEnvForSession(
        opts.chatSessionId || opts.id,
        opts.localWorktreeId || '',
        process.env,
      );
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ...(helperEnv ?? {}),
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
      };
      if (descriptor && chosenShell.id !== 'wsl') {
        const { file: executable } = await resolveTerminalAgentExecutable(descriptor.command);
        if (isAbsolute(executable)) env.PATH = `${dirname(executable)}${delimiter}${env.PATH ?? ''}`;
      }
      const spawnCols = opts.cols ?? 90;
      const spawnRows = opts.rows ?? 24;
      const term = pty.spawn(file, args, {
        name: 'xterm-256color',
        cols: spawnCols,
        rows: spawnRows,
        cwd: opts.cwd || process.cwd(),
        env,
      });

      ptySessions.set(opts.id, term);
      ptyCwds.set(opts.id, opts.cwd || process.cwd());
      const mirror = new SharedTerminalMirror(spawnCols, spawnRows);
      ptyMirrors.set(opts.id, mirror);

      if (opts.localWorktreeId && opts.agentType) {
        const wtIdForNotify = opts.localWorktreeId;
        const chatIdForNotify = opts.chatSessionId || wtIdForNotify;
        const detector = new PtyAttentionDetector({
          onAttention: (ev) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('agents:modeTurnComplete', {
                worktreeId: wtIdForNotify,
                chatId: chatIdForNotify,
                mode: 'pty',
                state: ev.reason === 'exit' && ev.exitCode && ev.exitCode !== 0 ? 'error' : 'idle',
                eventId: crypto.randomUUID(),
                ...(ev.body || ev.title ? { detail: [ev.title, ev.body].filter(Boolean).join(': ') } : {}),
              });
            }
          },
        });
        ptyAttentionDetectors.set(opts.id, detector);
      }

      if (opts.shareWithParty && opts.localWorktreeId) {
        const info: SharedPtyInfo = {
          localWorktreeId: opts.localWorktreeId,
          sessionId: opts.id,
          channel: 'pty',
          ...(opts.agentType && opts.agentType !== 'pty' ? { agentType: opts.agentType } : {}),
          mirror,
          bytesSinceSnapshot: 0,
        };
        const slot = sharedPtySlotKey(info.localWorktreeId, info.channel);
        clearSharedPtyOutbox(slot);
        sharedPtySessions.set(info.sessionId, info);
        sharedPtyBySlot.set(slot, info.sessionId);
        partyClient?.emitLocalPtyState(
          info.localWorktreeId,
          info.sessionId,
          info.agentType,
          true,
          null,
          '',
          { cols: mirror.cols, rows: mirror.rows, seq: mirror.seq, channel: info.channel },
        );
      }

      term.onData((data) => {
        if (ptySessions.get(opts.id) !== term) return;
        ptyMirrors.get(opts.id)?.write(data);
        ptyAttentionDetectors.get(opts.id)?.feed(data);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('pty:data', { id: opts.id, data });
        }
        const shared = sharedPtySessions.get(opts.id);
        if (shared) {
          const slot = sharedPtySlotKey(shared.localWorktreeId, shared.channel);
          if (sharedPtyBySlot.get(slot) === shared.sessionId) {
            queueSharedPtyOutput(shared, data);
          }
        }
      });

      term.onExit(({ exitCode }) => {
        if (ptySessions.get(opts.id) !== term) return;
        ptySessions.delete(opts.id);
        ptyCwds.delete(opts.id);
        disposePtyMirror(opts.id);
        const detector = ptyAttentionDetectors.get(opts.id);
        ptyAttentionDetectors.delete(opts.id);
        detector?.notifyExit(exitCode);
        detector?.dispose();
        unsharePty(opts.id, exitCode);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('pty:exit', { id: opts.id, exitCode });
        }
      });

      return {
        ok: true,
        pid: term.pid,
        shell: descriptor ? `${chosenShell.label} · ${descriptor.command}` : chosenShell.label,
        resumedSessionId: resumedSessionId ?? null,
      };
    },
  );

  ipcMain.on('pty:write', (event, payload: { id: string; data: string }) => {
    if (!fromDesktop(event) || typeof payload?.data !== 'string') return;
    ptyAttentionDetectors.get(payload.id)?.markUserInput();
    const term = ptySessions.get(payload.id);
    if (term) term.write(payload.data);
    else tui.input(payload.id, payload.data);
  });

  ipcMain.on(
    'pty:resize',
    (event, payload: { id: string; cols: number; rows: number }) => {
      if (!fromDesktop(event) || !Number.isInteger(payload?.cols) || !Number.isInteger(payload.rows) ||
          payload.cols < 2 || payload.rows < 1 || payload.cols > 4096 || payload.rows > 4096) return;
      if (tui.get(payload.id) && (payload.cols > 1024 || payload.rows > 512)) return;
      const term = ptySessions.get(payload.id) ?? tui.get(payload.id);
      if (term && (term.cols !== payload.cols || term.rows !== payload.rows)) {
        term.resize(payload.cols, payload.rows);
      }
      const mirror = ptyMirrors.get(payload.id);
      const resized = mirror ? mirror.resize(payload.cols, payload.rows) : false;
      const shared = sharedPtySessions.get(payload.id);
      if (shared && (resized || shared.mirror.resize(payload.cols, payload.rows))) {
        const slot = sharedPtySlotKey(shared.localWorktreeId, shared.channel);
        if (sharedPtyBySlot.get(slot) === shared.sessionId) {
          publishSharedPtySnapshot(shared, true);
        }
      }
    },
  );

  ipcMain.on('pty:activate', (_event, id: string) => {
    setActiveSharedPty(id);
  });

  ipcMain.on('pty:kill', (event, id: string) => {
    if (!fromDesktop(event) || typeof id !== 'string') return;
    if (id.startsWith('tui:')) return tui.stop(id);
    const term = ptySessions.get(id);
    if (term) {
      ptyAttentionDetectors.get(id)?.dispose();
      ptyAttentionDetectors.delete(id);
      term.kill();
      ptySessions.delete(id);
      ptyCwds.delete(id);
      disposePtyMirror(id);
      unsharePty(id, null);
    }
  });

  // --- Embedded Browser (WebContentsView + CDP) ---
  handleIpc(
    'browser:setBounds',
    (_e, rect: { x: number; y: number; width: number; height: number; visible: boolean }) => {
      browserManager?.setBounds(rect);
      return { ok: true };
    },
  );

  handleIpc('browser:navigate', async (_e, url: string) => {
    await browserManager?.navigate(url);
    return browserManager?.getState();
  });

  handleIpc('browser:back', () => browserManager?.goBack());
  handleIpc('browser:forward', () => browserManager?.goForward());
  handleIpc('browser:reload', () => browserManager?.reload());
  handleIpc('browser:devtools', () => browserManager?.toggleDevTools());
  handleIpc('browser:getState', () => browserManager?.getState());

  // --- Party Online v0.2 ---
  // A vote may have started before the renderer subscribed to party:event.
  handleIpc('party:getSnapshot', () => ({
    ...partyClient.getSnapshot(), relayRestart: partyClient.getRelayRestart(),
  }));
  handleIpc('party:voteRestart', (_e, requestId: string, agree: boolean) => {
    // A private run can block consent without announcing it to the party.
    if (agree && (nativeRuns.size || agentManager.hasActiveRun() || tui.busy)) return false;
    return partyClient.voteRestart(requestId, agree);
  });
  handleIpc('party:getIceServers', () => partyClient.getIceServers());
  handleIpc(
    'party:login',
    (_e, opts: { serverUrl: string; username: string; password?: string }) =>
      partyClient.login(opts.serverUrl, opts.username, opts.password),
  );
  handleIpc(
    'party:updateProfile',
    (
      _e,
      patch: {
        username?: string;
        statusText?: string;
        avatarColor?: string;
        password?: string;
        avatarDataUrl?: string | null;
        anonymousMode?: boolean;
        regenerateAnonymousName?: boolean;
      },
    ) => partyClient.updateProfile(patch),
  );
  handleIpc('party:logout', () => {
    tunnelProxy.closeAll();
    return partyClient.logout();
  });
  handleIpc('party:setActiveSpace', (_e, spaceId: string | null) =>
    partyClient.setActiveSpace(spaceId),
  );
  handleIpc('party:sendFriendRequest', (_e, handle: string) =>
    partyClient.sendFriendRequest(handle),
  );
  handleIpc(
    'party:respondFriendRequest',
    (_e, opts: { requestId: string; action: 'accept' | 'decline' }) =>
      partyClient.respondFriendRequest(opts.requestId, opts.action),
  );
  handleIpc('party:createSpace', (_e, name: string) => partyClient.createSpace(name));
  handleIpc('party:joinSpace', (_e, inviteCode: string) => partyClient.joinSpace(inviteCode));
  handleIpc(
    'party:inviteFriend',
    (_e, opts: { spaceId: string; friendUserId: string }) =>
      partyClient.inviteFriendToSpace(opts.spaceId, opts.friendUserId),
  );
  handleIpc('party:deleteSpace', (_e, spaceId: string) => partyClient.deleteSpace(spaceId));
  handleIpc('party:leaveSpace', (_e, spaceId: string) => partyClient.leaveSpace(spaceId));
  handleIpc('party:publishWorktrees', () => partyClient.publishAllLocalWorktrees());
  handleIpc(
    'party:watchWorktree',
    (_e, payload: string | { worktreeId: string | null; activity?: WatcherActivity } | null) => {
      if (typeof payload === 'string' || payload === null) {
        partyClient.watchRemoteWorktree(payload);
      } else {
        partyClient.watchRemoteWorktree(payload.worktreeId, payload.activity);
      }
      return { ok: true };
    },
  );
  handleIpc('party:draft', (_e, target: ThreadTarget, text: string) =>
    partyClient.sendDraft(target, text));
  handleIpc('party:refreshThreadHistory', (_e, worktreeId: string) =>
    partyClient.refreshThreadHistory(worktreeId));
  handleIpc('party:stopSharingChat', (_e, worktreeId: string, chatId: string) =>
    partyClient.endAgentRun(worktreeId, chatId));
  handleIpc('party:sendChat', (_e, opts: { spaceId: string; text: string }) => {
    partyClient.sendPartyChat(opts.spaceId, opts.text);
    return { ok: true };
  });
  handleIpc(
    'party:sendVoiceNote',
    async (
      _e,
      opts: {
        spaceId: string;
        audioBase64: string;
        mimeType: string;
        durationMs: number;
        waveform: number[];
      },
    ) => {
      await partyClient.sendPartyVoiceNote(opts);
      return { ok: true };
    },
  );
  handleIpc('party:fetchVoiceNote', (_e, opts: { spaceId: string; noteId: string }) =>
    partyClient.fetchPartyVoiceNote(opts.spaceId, opts.noteId),
  );
  handleIpc(
    'party:uploadEmoji',
    (_e, opts: { spaceId: string; name: string; imageBase64: string }) =>
      partyClient.uploadPartyEmoji(opts),
  );
  handleIpc('party:deleteEmoji', async (_e, opts: { spaceId: string; emojiId: string }) => {
    await partyClient.deletePartyEmoji(opts.spaceId, opts.emojiId);
    return { ok: true };
  });
  handleIpc('party:fetchEmoji', (_e, opts: { spaceId: string; emojiId: string }) =>
    partyClient.fetchPartyEmoji(opts.spaceId, opts.emojiId),
  );
  handleIpc(
    'party:uploadChatFile',
    async (
      _e,
      opts: {
        uploadId: string;
        spaceId: string;
        fileName: string;
        mimeType: string;
        filePath?: string;
        bytes?: Uint8Array;
      },
    ) =>
      partyClient.uploadPartyChatFile({
        ...opts,
        onProgress: (event) => broadcastParty('party:fileUploadProgress', event),
      }),
  );
  handleIpc('party:cancelChatFileUpload', (_e, uploadId: string) => ({
    ok: partyClient.cancelPartyChatFileUpload(uploadId),
  }));
  handleIpc(
    'party:deletePendingChatFile',
    async (_e, opts: { spaceId: string; fileId: string }) => {
      await partyClient.deletePendingPartyChatFile(opts.spaceId, opts.fileId);
      return { ok: true };
    },
  );
  handleIpc(
    'party:sendChatWithAttachments',
    async (_e, opts: { spaceId: string; text: string; attachmentIds: string[] }) => {
      const message = await partyClient.sendPartyChatWithAttachments(opts);
      return { ok: true, message };
    },
  );
  handleIpc('party:fetchChatFile', (_e, opts: { spaceId: string; fileId: string }) =>
    partyClient.fetchPartyChatFile(opts.spaceId, opts.fileId),
  );
  handleIpc(
    'party:saveChatFile',
    async (e, opts: { spaceId: string; fileId: string; fileName: string }) => {
      const win = BrowserWindow.fromWebContents(e.sender) ?? mainWindow;
      const safeDefault =
        opts.fileName
          .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
          .trim()
          .slice(0, 180) || 'file';
      const saveOpts = {
        title: 'Сохранить файл из Пати-чата',
        defaultPath: join(app.getPath('downloads'), safeDefault),
      };
      const picked = win
        ? await dialog.showSaveDialog(win, saveOpts)
        : await dialog.showSaveDialog(saveOpts);
      if (picked.canceled || !picked.filePath) {
        return { ok: false as const, canceled: true };
      }
      const result = await partyClient.downloadPartyChatFileToPath(
        opts.spaceId,
        opts.fileId,
        picked.filePath,
      );
      if (!result.ok) {
        return result;
      }
      return {
        ok: true as const,
        filePath: picked.filePath,
        bytesWritten: result.bytesWritten,
      };
    },
  );
  handleIpc(
    'party:predictionCreate',
    (
      _e,
      opts: {
        spaceId: string;
        preset: 'no_errors' | 'more_than_5_files' | 'under_60s' | 'agent_apologizes' | 'custom';
        question: string;
        optionA: string;
        optionB: string;
        targetWorktreeId?: string;
        lockSeconds?: number;
      },
    ) => {
      partyClient.createPrediction(opts);
      return { ok: true };
    },
  );
  handleIpc(
    'party:predictionBet',
    (
      _e,
      opts: { spaceId: string; predictionId: string; outcome: 'A' | 'B'; amount: number },
    ) => {
      partyClient.placePredictionBet(opts);
      return { ok: true };
    },
  );
  handleIpc(
    'party:predictionLock',
    (_e, opts: { spaceId: string; predictionId: string }) => {
      partyClient.lockPrediction(opts.spaceId, opts.predictionId);
      return { ok: true };
    },
  );
  handleIpc(
    'party:predictionResolve',
    (
      _e,
      opts: { spaceId: string; predictionId: string; winningOutcome: 'A' | 'B' },
    ) => {
      partyClient.resolvePrediction(opts.spaceId, opts.predictionId, opts.winningOutcome);
      return { ok: true };
    },
  );
  handleIpc(
    'party:predictionCancel',
    (_e, opts: { spaceId: string; predictionId: string }) => {
      partyClient.cancelPrediction(opts.spaceId, opts.predictionId);
      return { ok: true };
    },
  );
  handleIpc('party:bingoNew', (_e, opts: { spaceId: string }) => {
    partyClient.newBingoCard(opts.spaceId);
    return { ok: true };
  });
  handleIpc(
    'party:bingoToggle',
    (_e, opts: { spaceId: string; cardId: string; cellIndex: number }) => {
      partyClient.toggleBingoCell(opts.spaceId, opts.cardId, opts.cellIndex);
      return { ok: true };
    },
  );
  handleIpc(
    'party:bingoEdit',
    (_e, opts: { spaceId: string; cardId: string; cellIndex: number; text: string }) => {
      partyClient.editBingoCell(opts.spaceId, opts.cardId, opts.cellIndex, opts.text);
      return { ok: true };
    },
  );
  handleIpc(
    'party:suggestPrompt',
    (_e, opts: { worktreeId: string; text: string }) => {
      partyClient.suggestPrompt(opts.worktreeId, opts.text);
      return { ok: true };
    },
  );
  handleIpc(
    'party:dismissPromptSuggestion',
    (_e, opts: { worktreeId: string; suggestionId: string }) => {
      partyClient.dismissPromptSuggestion(opts.worktreeId, opts.suggestionId);
      return { ok: true };
    },
  );
  handleIpc(
    'party:setPromptSuggestionsPaused',
    (_e, opts: { worktreeId: string; paused: boolean }) => {
      partyClient.setPromptSuggestionsPaused(opts.worktreeId, opts.paused);
      return { ok: true };
    },
  );
  handleIpc(
    'party:voteQuestionOption',
    (
      _e,
      opts: {
        worktreeId: string;
        requestId: string;
        fieldKey: string;
        optionValue: string;
        multiple?: boolean;
      },
    ) => {
      partyClient.voteQuestionOption(opts);
      return { ok: true };
    },
  );
  handleIpc(
    'party:challengeOptIn',
    (_e, opts: { worktreeId: string; enabled: boolean }) => {
      partyClient.setChallengeOptIn(opts.worktreeId, opts.enabled);
      return { ok: true };
    },
  );
  handleIpc(
    'party:challengeSpin',
    (_e, opts: { spaceId: string; worktreeId: string }) => {
      partyClient.spinChallengeWheel(opts.spaceId, opts.worktreeId);
      return { ok: true };
    },
  );
  handleIpc(
    'party:challengeRespond',
    (
      _e,
      opts: {
        spaceId: string;
        worktreeId: string;
        challengeId: string;
        action: 'accept' | 'skip' | 'complete';
      },
    ) => {
      partyClient.respondChallenge(opts.spaceId, opts.worktreeId, opts.challengeId, opts.action);
      return { ok: true };
    },
  );
  handleIpc(
    'party:challengeAddItem',
    (_e, opts: { spaceId: string; text: string }) => {
      partyClient.addChallengeItem(opts.spaceId, opts.text);
      return { ok: true };
    },
  );
  handleIpc(
    'party:challengeRemoveItem',
    (_e, opts: { spaceId: string; itemId: string }) => {
      partyClient.removeChallengeItem(opts.spaceId, opts.itemId);
      return { ok: true };
    },
  );
  ipcMain.on(
    'party:soundboardPlay',
    (_e, opts: { spaceId: string; soundId: SoundboardSoundId }) => {
      partyClient.playSoundboard(opts.spaceId, opts.soundId);
    },
  );
  handleIpc(
    'party:sendSideComment',
    (
      _e,
      opts: {
        worktreeId: string;
        anchorType: 'message' | 'diff_line';
        anchorId: string;
        text: string;
        emoji?: string;
      },
    ) => {
      partyClient.sendSideComment(
        opts.worktreeId,
        opts.anchorType,
        opts.anchorId,
        opts.text,
        opts.emoji,
      );
      return { ok: true };
    },
  );
  handleIpc('party:remoteFileTree', (_e, targetWorktreeId: string) =>
    partyClient.callRpc(targetWorktreeId, 'fs.tree', {}),
  );
  handleIpc(
    'party:remoteReadFile',
    (_e, opts: { targetWorktreeId: string; relPath: string }) =>
      partyClient.callRpc(opts.targetWorktreeId, 'fs.read', { relPath: opts.relPath }),
  );
  handleIpc(
    'party:remoteReadMedia',
    (_e, opts: { targetWorktreeId: string } & MediaReadRpcParams) =>
      partyClient.callRpc<MediaReadRpcResult>(
        opts.targetWorktreeId,
        'media.read',
        {
          ...(opts.mediaId ? { mediaId: opts.mediaId } : {}),
          ...(opts.relPath ? { relPath: opts.relPath } : {}),
          ...(opts.offset !== undefined ? { offset: opts.offset } : {}),
          ...(opts.length !== undefined ? { length: opts.length } : {}),
        },
        15000,
      ),
  );
  handleIpc(
    'party:remoteFileDiff',
    (_e, opts: { targetWorktreeId: string; relPath: string; status: DiffFileStatus }) =>
      partyClient.callRpc(opts.targetWorktreeId, 'git.fileDiff', {
        relPath: opts.relPath,
        status: opts.status,
      }),
  );

  // --- Party v0.3: Canvas, Tunnels, Snapshot Checkout, Remote Exec ---
  handleIpc('party:getSharedPorts', (_e, localWorktreeId: string) =>
    partyClient.getSharedPorts(localWorktreeId),
  );
  handleIpc(
    'party:sharePort',
    (_e, opts: { localWorktreeId: string; port: number; label?: string }) => {
      desktopUpdates.assertCanStartWork();
      return partyClient.sharePort(opts.localWorktreeId, opts.port, opts.label);
    },
  );
  handleIpc(
    'party:unsharePort',
    (_e, opts: { localWorktreeId: string; port: number }) =>
      partyClient.unsharePort(opts.localWorktreeId, opts.port),
  );
  handleIpc(
    'party:openTunnel',
    async (_e, opts: { targetWorktreeId: string; port: number }) => {
      desktopUpdates.assertCanStartWork();
      const localUrl = await tunnelProxy.openTunnel(
        opts.targetWorktreeId,
        opts.port,
        (req) => partyClient.sendTunnelHttpReq(req),
      );
      return { localUrl };
    },
  );
  handleIpc('party:checkoutRemoteSnapshot', async (_e, targetWorktreeId: string) => {
    const snapshot = await partyClient.callRpc<WorktreeSnapshot>(
      targetWorktreeId,
      'git.exportSnapshot',
      {},
    );
    const folderPath = materializeWorktreeSnapshot(snapshot);
    const { rootPath, remoteUrl, autoInitializedGit } = await ensureGitRepo(folderPath);
    try {
      ensureProjectCodeGraphIgnore(rootPath);
    } catch {
      // Non-fatal
    }
    const project: ProjectRecord = {
      id: `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${snapshot.ownerHandle.split('#')[0]}-${snapshot.projectName}`,
      rootPath,
      remoteUrl,
      autoInitializedGit,
      addedAt: Date.now(),
    };
    stateStore.setWorktreeVisibility(rootPath, 'private');
    const projects = stateStore.upsertProject(project);
    workflowRegistry?.refresh();
    workflowEngine?.emitState();
    void initOrSyncProjectCodeGraph(rootPath)
      .then((st) => emitCodeGraphStatus(rootPath, st))
      .catch(() => {});
    return { project, projects, fileCount: snapshot.files.length, truncated: snapshot.truncated };
  });
  ipcMain.on(
    'party:canvasStroke',
    (_e, stroke: Omit<CanvasStroke, 'authorId' | 'authorHandle'>) => {
      partyClient.sendCanvasStroke(stroke);
    },
  );
  ipcMain.on(
    'party:canvasCursor',
    (_e, opts: { worktreeId: string; x: number; y: number }) => {
      partyClient.sendCanvasCursor(opts.worktreeId, opts.x, opts.y);
    },
  );
  ipcMain.on('party:canvasClear', (_e, worktreeId: string) => {
    partyClient.sendCanvasClear(worktreeId);
  });
  ipcMain.on(
    'party:canvasPinAdd',
    (_e, opts: { worktreeId: string; id: string; x: number; y: number; text: string }) => {
      partyClient.sendCanvasPinAdd(opts.worktreeId, opts.id, opts.x, opts.y, opts.text);
    },
  );
  ipcMain.on(
    'party:canvasPinDelete',
    (_e, opts: { worktreeId: string; pinId: string }) => {
      partyClient.sendCanvasPinDelete(opts.worktreeId, opts.pinId);
    },
  );
  handleIpc(
    'party:requestExec',
    (_e, opts: { targetWorktreeId: string; scriptName: string }) => {
      desktopUpdates.assertCanStartWork();
      partyClient.requestRemoteExec(opts.targetWorktreeId, opts.scriptName);
      return { ok: true };
    },
  );
  handleIpc(
    'party:respondExec',
    (_e, opts: { execId: string; approved: boolean }) => {
      if (opts.approved) desktopUpdates.assertCanStartWork();
      return { ok: partyClient.respondRemoteExec(opts.execId, opts.approved === true) };
    },
  );

  // --- Party v0.4: WebRTC Voice Signaling ---
  ipcMain.on('party:voiceJoin', (_e, opts: { spaceId: string; muted?: boolean }) => {
    partyClient.voiceJoin(opts.spaceId, opts.muted ?? false);
  });
  ipcMain.on('party:voiceLeave', (_e, spaceId: string) => {
    partyClient.voiceLeave(spaceId);
  });
  ipcMain.on('party:voiceMute', (_e, opts: { spaceId: string; muted: boolean }) => {
    partyClient.voiceMute(opts.spaceId, opts.muted);
  });
  ipcMain.on(
    'party:voiceServerMute',
    (_e, opts: { spaceId: string; targetUserId: string; muted: boolean }) => {
      partyClient.voiceServerMute(opts.spaceId, opts.targetUserId, opts.muted);
    },
  );
  ipcMain.on('party:voiceKick', (_e, opts: { spaceId: string; targetUserId: string }) => {
    partyClient.voiceKick(opts.spaceId, opts.targetUserId);
  });
  ipcMain.on(
    'party:setSpaceRole',
    (_e, opts: { spaceId: string; targetUserId: string; role: AssignableSpaceRole }) => {
      partyClient.setSpaceRole(opts.spaceId, opts.targetUserId, opts.role);
    },
  );
  ipcMain.on('party:kickFromSpace', (_e, opts: { spaceId: string; targetUserId: string }) => {
    partyClient.kickFromSpace(opts.spaceId, opts.targetUserId);
  });
  ipcMain.on(
    'party:voiceSignal',
    (
      _e,
      opts: {
        spaceId: string;
        targetUserId: string;
        signalType: 'offer' | 'answer' | 'ice';
        payload: unknown;
      },
    ) => {
      partyClient.voiceSignal(opts.spaceId, opts.targetUserId, opts.signalType, opts.payload);
    },
  );

  // --- Party v0.5: Desktop Capturer & WebRTC Window Stream ---
  handleIpc('desktop:listSources', async (): Promise<DesktopCaptureSource[]> => {
    const sources = await desktopCapturer.getSources({
      types: ['window', 'screen'],
      thumbnailSize: { width: 320, height: 180 },
      fetchWindowIcons: false,
    });
    return sources.map((s) => ({
      id: s.id,
      name: s.name,
      thumbnailDataUrl: s.thumbnail.toDataURL(),
      isScreen: s.id.startsWith('screen:'),
    }));
  });
  ipcMain.on(
    'party:streamStatus',
    (_e, opts: { localWorktreeId: string; streamInfo: StreamInfo | null }) => {
      partyClient.sendStreamStatus(opts.localWorktreeId, opts.streamInfo);
    },
  );
  ipcMain.on('party:streamWatch', (_e, targetWorktreeId: string) => {
    partyClient.watchStream(targetWorktreeId);
  });
  ipcMain.on('party:streamUnwatch', (_e, targetWorktreeId: string) => {
    partyClient.unwatchStream(targetWorktreeId);
  });
  ipcMain.on(
    'party:streamSignal',
    (
      _e,
      opts: {
        targetUserId: string;
        worktreeId: string;
        signalType: 'offer' | 'answer' | 'ice';
        payload: unknown;
      },
    ) => {
      partyClient.sendStreamSignal(opts.targetUserId, opts.worktreeId, opts.signalType, opts.payload);
    },
  );
}

function enqueueReaderOpenFiles(paths: string[]): void {
  const cleaned = paths.map((p) => p.trim()).filter(Boolean);
  if (cleaned.length === 0) return;
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
    mainWindow.webContents.send('reader:openFiles', cleaned);
    return;
  }
  const existing = new Set(pendingOpenFiles);
  for (const p of cleaned) {
    if (!existing.has(p)) {
      existing.add(p);
      pendingOpenFiles.push(p);
    }
  }
}

const initialCliFiles = extractCliFilePaths(process.argv, { isPackaged: app.isPackaged });
if (initialCliFiles.length > 0) {
  pendingOpenFiles.push(...initialCliFiles);
}

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  enqueueReaderOpenFiles([filePath]);
  showMainWindow();
});

const gotSingleInstanceLock = CDP_PORT ? true : app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  isQuitting = true;
  app.quit();
} else if (!CDP_PORT) {
  app.on('second-instance', (_event, commandLine, workingDirectory) => {
    const files = extractCliFilePaths(commandLine, {
      cwd: workingDirectory,
      isPackaged: app.isPackaged,
    });
    showMainWindow();
    if (files.length > 0) {
      enqueueReaderOpenFiles(files);
    }
  });
}

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return;
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    if (permission === 'media' || permission === 'mediaKeySystem') {
      const url = webContents.getURL();
      const trusted =
        url.startsWith('file://') ||
        url.startsWith('http://localhost:') ||
        url.startsWith('http://127.0.0.1:');
      callback(trusted);
      return;
    }
    callback(true);
  });
  stateStore = new LocalStateStore(app.getPath('userData'));
  voiceStt = new VoiceSttManager(app.getPath('userData'));
  localAutocomplete = new LocalAutocompleteManager(app.getPath('userData'), {
    onStatusChange: (status) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send('autocomplete:status', status);
        }
      }
    },
  });
  sessionStore = new UnifiedSessionStore(join(app.getPath('userData'), 'partyvibe-sessions.sqlite'));
  agentMediaStore = new AgentMediaStore(app.getPath('userData'), {
    createImagePreview: (filePath, mimeType) => {
      if (mimeType === 'image/gif') return undefined;
      const img = nativeImage.createFromPath(filePath);
      if (img.isEmpty()) return undefined;
      const { width, height } = img.getSize();
      const maxSide = 480;
      const resized =
        Math.max(width, height) > maxSide
          ? img.resize(width >= height ? { width: maxSide } : { height: maxSide })
          : img;
      const jpg = resized.toJPEG(76);
      const dataUrl = `data:image/jpeg;base64,${jpg.toString('base64')}`;
      return dataUrl.length <= MAX_AGENT_MEDIA_PREVIEW_LENGTH ? dataUrl : undefined;
    },
  });
  registerAgentMediaProtocol();
  sessionStore.migrateFromLocalState(stateStore.getState());
  sessionStore.migrateFromTuiSqlite(join(app.getPath('userData'), 'tui', 'sessions.sqlite'));

  const unifiedAgentSessionStore = {
    getAgentSession: (agentType: Exclude<AgentType, 'pty'>, chatId: string, cwd?: string) =>
      sessionStore.getAgentSession(agentType, chatId, cwd) ??
      stateStore.getAgentSession(agentType, chatId, cwd),
    setAgentSession: (
      agentType: Exclude<AgentType, 'pty'>,
      chatId: string,
      sessionId: string,
      cwd: string,
    ) => {
      sessionStore.setAgentSession(agentType, chatId, sessionId, cwd);
      stateStore.setAgentSession(agentType, chatId, sessionId, cwd);
    },
    clearAgentSession: (chatId: string, agentType?: Exclude<AgentType, 'pty'>) => {
      sessionStore.clearAgentSession(chatId, agentType);
      stateStore.clearAgentSession(chatId, agentType);
    },
  };
  agentManager.setSessionStore(unifiedAgentSessionStore);
  agyAcp = new AgyAcpSessionManager(unifiedAgentSessionStore);
  openCode = new OpenCodeSessions(
    stateStore,
    async (cwd, action, resources) => {
      if (!mainWindow) return false;
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'question', title: 'OpenCode', message: `Разрешить действие: ${action}?`,
        detail: [cwd, ...resources].join('\n'), buttons: ['Отклонить', 'Разрешить один раз'],
        defaultId: 0, cancelId: 0,
      });
      return response === 1;
    },
    undefined,
    {
      interactiveQuestions: true,
      onInboxEvent: (chatId, update) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('opencode:inbox', { chatId, update });
        }
      },
    },
  );
  const runInternalSessionTurn = async (opts: {
    session: UnifiedSessionRecord;
    cwd: string;
    prompt: string;
    onEvent?: (event: AgentEvent) => void;
  }) => {
    const { session, cwd, prompt } = opts;
    const runId = crypto.randomUUID();
    const emit = (event: AgentEvent) => {
      const enriched = { ...event, runId };
      sessionStore?.appendEvent(session.id, enriched);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('agents:event', {
          worktreeId: session.worktreeId,
          chatId: session.id,
          source: session.agentType,
          event: enriched,
        });
      }
      opts.onEvent?.(enriched);
    };
    if (session.agentType === 'opencode') {
      await submitOpenCode(
        session.worktreeId,
        session.id,
        cwd,
        prompt,
        emit,
        session.model,
        undefined,
        undefined,
        undefined,
        session.effort,
      );
      const ocSessionId = stateStore.getState().openCodeSessions[session.id];
      if (ocSessionId) sessionStore?.setAgentSession('opencode', session.id, ocSessionId, cwd);
      return;
    }
    if (session.agentType === 'agy') {
      agyAcp.runPrompt({
        worktreeId: session.worktreeId,
        chatId: session.id,
        cwd,
        prompt,
        emit,
        model: session.model,
        effort: session.effort,
      });
      return;
    }
    await agentManager.runPrompt(
      session.worktreeId,
      cwd,
      session.agentType,
      prompt,
      (_wtId, ev) => emit(ev),
      session.model,
      session.effort,
      undefined,
      {
        chatId: session.id,
        extraEnv: helperBridge?.getEnvForSession(session.id, session.worktreeId),
      },
    );
  };
  helperBridge = new HelperBridge(sessionStore, {
    resolveWorktreeCwd: async (worktreeId, isolated) => {
      for (const project of stateStore.getState().projects) {
        const trees = await listWorktrees(project.rootPath, project.id, (p) =>
          stateStore.getWorktreeVisibility(p),
        ).catch(() => []);
        const found = trees.find((t) => t.id === worktreeId);
        if (found) {
          if (isolated) {
            const branchName = `helper/${Date.now().toString(36)}`;
            const created = await createWorktree(project.rootPath, branchName);
            return { worktreeId: `${project.id}:${created.path.toLowerCase()}`, cwd: created.path };
          }
          return { worktreeId: found.id, cwd: found.path };
        }
      }
      throw new Error(`Worktree не найден: ${worktreeId}`);
    },
    startHelperTurn: async ({ helperSession, cwd, prompt }) => {
      let lastText = '';
      await runInternalSessionTurn({
        session: helperSession,
        cwd,
        prompt,
        onEvent: (ev) => {
          helperBridge?.onHelperActivity(helperSession.id);
          if (ev.type === 'assistant_text' && ev.delta) {
            lastText = (lastText + ev.delta).slice(-128_000);
          }
          if (ev.type === 'status' && (ev.state === 'idle' || ev.state === 'error')) {
            void helperBridge?.onHelperTurnFinished(helperSession.id, ev.state, lastText);
          }
        },
      });
    },
    stopHelperTurn: async (worktreeId, helperSessionId) => {
      const native = nativeRuns.get(helperSessionId);
      if (native) {
        openCode.stop(native.chatId);
        await native.done.catch(() => {});
      }
      agyAcp.stop(worktreeId, helperSessionId);
      agentManager.stop(worktreeId, helperSessionId);
    },
    emitEventToSession: (worktreeId, sessionId, agentType, event) => {
      sessionStore?.appendEvent(sessionId, event);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('agents:event', {
          worktreeId,
          chatId: sessionId,
          source: agentType,
          event,
        });
      }
    },
    notifySessionsChanged: (worktreeId) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('sessions:changed', {
          worktreeId,
          sessions: sessionStore.listSessions(worktreeId),
        });
      }
    },
    wakeParentSession: async ({ parentSession, helperSession, status, summary }) => {
      const target = await (async () => {
        for (const project of stateStore.getState().projects) {
          const trees = await listWorktrees(project.rootPath, project.id, (p) =>
            stateStore.getWorktreeVisibility(p),
          ).catch(() => []);
          const found = trees.find((t) => t.id === parentSession.worktreeId);
          if (found) return found.path;
        }
        return null;
      })();
      if (!target) return;
      const statusRu =
        status === 'completed'
          ? 'завершил работу'
          : status === 'failed'
            ? 'завершился с ошибкой'
            : status === 'blocked'
              ? 'заблокирован'
              : status;
      const wakePrompt = `[Напарник «${helperSession.title}» (${helperSession.id}) ${statusRu}]\nИтог:\n${summary}\n\nПроверь результат напарника и выпиши итоговый ответ пользователю.`;
      workflowEngine?.markSessionWakeTurn(parentSession.id, true);
      try {
        await runInternalSessionTurn({
          session: parentSession,
          cwd: target,
          prompt: wakePrompt,
        });
      } finally {
        workflowEngine?.markSessionWakeTurn(parentSession.id, false);
      }
    },
    workflows: {
      list: async ({ worktreeId }) => {
        if (!workflowEngine) return [];
        let projectId: string | undefined;
        if (worktreeId) {
          const colon = worktreeId.indexOf(':');
          if (colon > 0) projectId = worktreeId.slice(0, colon);
        }
        return workflowEngine.refreshWorkflows(projectId).workflows;
      },
      run: async ({ sessionId, worktreeId, name, scope, inputs }) => {
        if (!workflowEngine) throw new Error('Движок workflows не инициализирован');
        return workflowEngine.startManualRun({
          name,
          scope,
          worktreeId,
          sessionId: sessionId || undefined,
          inputs,
        });
      },
      status: async (runId) => {
        return workflowEngine ? workflowEngine.getRun(runId) : null;
      },
      stop: async (runId) => {
        return workflowEngine ? workflowEngine.stopRun(runId) : { ok: false };
      },
    },
    sendAgentMedia: async ({ sessionId, worktreeId, rawPath, caption }) => {
      const worktreePath = (await resolveLocalWorktreePathById(worktreeId)) ?? undefined;
      const saved = agentMediaStore.saveAgentMedia({
        worktreeId,
        worktreePath,
        sessionId,
        rawPath,
        caption,
      });
      const session = sessionStore.getSession(sessionId);
      const agentType: AgentType = session?.agentType ?? 'claude';
      const event: Extract<AgentEvent, { type: 'agent_media' }> = {
        id: `media-${crypto.randomUUID()}`,
        ts: Date.now(),
        type: 'agent_media',
        mediaId: saved.mediaId,
        kind: saved.kind,
        name: saved.name,
        mimeType: saved.mimeType,
        sizeBytes: saved.sizeBytes,
        ...(saved.caption ? { caption: saved.caption } : {}),
        ...(saved.previewDataUrl ? { previewDataUrl: saved.previewDataUrl } : {}),
        ...(saved.relPath ? { relPath: saved.relPath } : {}),
      };
      const activeEmit = activeChatTurnEmitters.get(sessionId);
      if (activeEmit) {
        activeEmit(event);
      } else {
        sessionStore?.appendEvent(sessionId, event);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('agents:event', {
            worktreeId,
            chatId: sessionId,
            source: agentType,
            event,
          });
        }
      }
      return {
        mediaId: saved.mediaId,
        kind: saved.kind,
        name: saved.name,
        mimeType: saved.mimeType,
        sizeBytes: saved.sizeBytes,
        ...(saved.caption ? { caption: saved.caption } : {}),
      };
    },
  });
  void helperBridge.start(app.getPath('userData')).catch((err) => {
    console.error('[helper-bridge] failed to start:', err);
  });

  reviewService = new ReviewService({
    sessionStore,
    helperBridge,
    resolveWorktreePath: resolveLocalWorktreePathById,
    getWorktreeVisibility: (wtPath) => stateStore.getWorktreeVisibility(wtPath),
    emitReviewState: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('review:state', state);
      }
    },
    emitEventToSession: (worktreeId, sessionId, agentType, event) => {
      sessionStore?.appendEvent(sessionId, event);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('agents:event', {
          worktreeId,
          chatId: sessionId,
          source: agentType,
          event,
        });
      }
    },
    syncReviewToParty: (payload) => {
      partyClient?.syncReviewComments(payload);
    },
  });

  handleIpc('review:getState', (_e, worktreeId: string) => {
    if (!reviewService) {
      return {
        worktreeId,
        status: 'idle' as const,
        activeRunId: null,
        helperSessionId: null,
        result: null,
        error: null,
        stale: false,
      };
    }
    return reviewService.getState(worktreeId);
  });
  handleIpc(
    'review:start',
    (
      _e,
      opts: {
        worktreeId: string;
        parentSessionId: string;
        agentType?: AgentType;
        model?: string;
        effort?: string;
      },
    ) => {
      if (!reviewService) throw new Error('╨б╨╡╤А╨▓╨╕╤Б ╤А╨╡╨▓╤М╤О ╨╜╨╡ ╨╕╨╜╨╕╤Ж╨╕╨░╨╗╨╕╨╖╨╕╤А╨╛╨▓╨░╨╜');
      return reviewService.startReview(opts);
    },
  );
  handleIpc('review:cancel', (_e, worktreeId: string) => {
    if (!reviewService) throw new Error('╨б╨╡╤А╨▓╨╕╤Б ╤А╨╡╨▓╤М╤О ╨╜╨╡ ╨╕╨╜╨╕╤Ж╨╕╨░╨╗╨╕╨╖╨╕╤А╨╛╨▓╨░╨╜');
    return reviewService.cancelReview(worktreeId);
  });
  handleIpc(
    'review:toggleResolved',
    (_e, opts: { worktreeId: string; findingId: string }) => {
      if (!reviewService) throw new Error('╨б╨╡╤А╨▓╨╕╤Б ╤А╨╡╨▓╤М╤О ╨╜╨╡ ╨╕╨╜╨╕╤Ж╨╕╨░╨╗╨╕╨╖╨╕╤А╨╛╨▓╨░╨╜');
      return reviewService.toggleFindingResolved(opts.worktreeId, opts.findingId);
    },
  );

  workflowRunStore = new WorkflowRunStore(join(app.getPath('userData'), 'workflows.sqlite'));
  workflowRegistry = new WorkflowRegistry({
    getProjects: () => stateStore.getState().projects,
    getSettings: () => stateStore.getWorkflowSettings(),
    onChanged: () => {
      workflowEngine?.emitState();
    },
  });
  workflowEngine = new WorkflowEngine({
    registry: workflowRegistry,
    runStore: workflowRunStore,
    getSettings: () => stateStore.getWorkflowSettings(),
    getProjects: () => stateStore.getState().projects,
    getSession: (sessionId) => sessionStore.getSession(sessionId),
    getLastAssistantText: (sessionId) => {
      const turns = sessionStore.getConversationTurns(sessionId, 6);
      const last = [...turns].reverse().find((t) => t.role === 'assistant');
      return last?.text ?? '';
    },
    createStepSession: ({
      worktreeId,
      parentSessionId,
      privateChat,
      title,
      agentType,
      model,
      effort,
      workflowRunId,
      workflowStepId,
    }) => {
      const now = Date.now();
      const id = `wfstep_${crypto.randomUUID().slice(0, 12)}`;
      const parent = parentSessionId ? sessionStore.getSession(parentSessionId) : null;
      const created = sessionStore.upsertSession({
        id,
        worktreeId,
        mode: 'chat',
        title,
        agentType,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        threadId: crypto.randomUUID(),
        ...(privateChat ? { privateChat: true } : {}),
        sessionKind: 'helper',
        helperStatus: 'running',
        helperSummary: null,
        workflowRunId,
        workflowStepId,
        handoffGroupId: parent?.handoffGroupId || parent?.id || id,
        parentSessionId: parentSessionId ?? null,
        createdAt: now,
        updatedAt: now,
      });
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('sessions:changed', {
          worktreeId,
          sessions: sessionStore.listSessions(worktreeId),
        });
      }
      return created;
    },
    updateStepSession: (sessionId, patch) => {
      const updated = sessionStore.updateSession(sessionId, {
        ...patch,
        updatedAt: Date.now(),
      });
      if (updated && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('sessions:changed', {
          worktreeId: updated.worktreeId,
          sessions: sessionStore.listSessions(updated.worktreeId),
        });
      }
    },
    resolveWorktree: async (worktreeId, isolated) => {
      for (const project of stateStore.getState().projects) {
        const trees = await listWorktrees(project.rootPath, project.id, (p) =>
          stateStore.getWorktreeVisibility(p),
        ).catch(() => []);
        const found = trees.find((t) => t.id === worktreeId);
        if (found) {
          if (isolated) {
            const branchName = `workflow/${Date.now().toString(36)}`;
            const created = await createWorktree(project.rootPath, branchName);
            return {
              worktreeId: `${project.id}:${created.path.toLowerCase()}`,
              path: created.path,
              branch: created.branch,
              projectId: project.id,
              projectName: project.name,
            };
          }
          return {
            worktreeId: found.id,
            path: found.path,
            branch: found.branch,
            projectId: project.id,
            projectName: project.name,
          };
        }
      }
      throw new Error(`Worktree ╨╜╨╡ ╨╜╨░╨╣╨┤╨╡╨╜: ${worktreeId}`);
    },
    getChangesContext: (worktreePath) => getWorkflowChangeSummary(worktreePath),
    isAgentAvailable: async (provider) => {
      const detected = await detectInstalledAgents();
      return Boolean(detected.find((a) => a.type === provider && a.available));
    },
    fetchAgentModels: (provider) => fetchAgentModels(provider),
    runSessionTurn: async ({ session, cwd, prompt, onEvent }) => {
      await runInternalSessionTurn({ session, cwd, prompt, onEvent });
    },
    stopSessionTurn: async (worktreeId, sessionId) => {
      const native = nativeRuns.get(sessionId);
      if (native) {
        openCode.stop(native.chatId);
        await native.done.catch(() => {});
      }
      agyAcp.stop(worktreeId, sessionId);
      agentManager.stop(worktreeId, sessionId);
    },
    emitEventToSession: (worktreeId, sessionId, agentType, event, opts) => {
      sessionStore?.appendEvent(sessionId, event);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('agents:event', {
          worktreeId,
          chatId: sessionId,
          source: agentType,
          event,
        });
      }
      if (opts?.shareWithParty) {
        const sess = sessionStore?.getSession(sessionId);
        if (sess && !sess.privateChat) {
          partyClient?.publishStandaloneSessionEvent(worktreeId, sess, event);
        }
      }
    },
    wakeParentSession: async ({ parentSession, workflowName, runId, reportText }) => {
      const target = await resolveLocalWorktreePathById(parentSession.worktreeId);
      if (!target) return;
      const wakePrompt = `[Workflow ┬л${workflowName}┬╗ (${runId}) ╨╖╨░╨▓╨╡╤А╤И╤С╨╜]\n╨а╨╡╨╖╤Г╨╗╤М╤В╨░╤В:\n${reportText}\n\n╨Ю╨╖╨╜╨░╨║╨╛╨╝╤М╤Б╤П ╤Б ╤А╨╡╨╖╤Г╨╗╤М╤В╨░╤В╨╛╨╝ workflow ╨╕ ╨╛╤В╨▓╨╡╤В╤М ╨┐╨╛╨╗╤М╨╖╨╛╨▓╨░╤В╨╡╨╗╤О.`;
      await runInternalSessionTurn({
        session: parentSession,
        cwd: target,
        prompt: wakePrompt,
      });
    },
    announceToParty: async ({ worktreeId, privateChat, message }) => {
      if (!partyClient) return { sent: false, reason: 'not_initialized' };
      return partyClient.announceWorkflowToParty(worktreeId, privateChat, message);
    },
    onStateChanged: (snapshot) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('workflows:state', snapshot);
      }
    },
  });
  workflowEngine.start();

  const decodeGitHubToken = (): string | null => {
    const encoded = stateStore.getGitHubWatcherTokenEncoded();
    if (!encoded) return null;
    if (encoded.startsWith('safe:')) {
      try {
        return safeStorage.decryptString(Buffer.from(encoded.slice(5), 'base64')) || null;
      } catch {
        return null;
      }
    }
    if (encoded.startsWith('plain:')) return encoded.slice(6) || null;
    return encoded || null;
  };
  const githubClient = new GitHubClient({ getToken: decodeGitHubToken });
  githubWatcher = new GitHubIssueWatcher({
    github: githubClient,
    getToken: decodeGitHubToken,
    getSettings: () => stateStore.getGitHubWatcherSettings(),
    getProjects: () => stateStore.getState().projects,
    loadTasks: () => stateStore.getGitHubWatcherTasks(),
    saveTasks: (tasks) => stateStore.setGitHubWatcherTasks(tasks),
    isAgentAvailable: async (provider) => {
      const detected = await detectInstalledAgents();
      return Boolean(detected.find((a) => a.type === provider && a.available));
    },
    fetchAgentModels: (provider) => fetchAgentModels(provider),
    createIssueWorktree,
    getWorktreeChangeState,
    commitSafeWorktreeChanges,
    pushWorktreeBranch,
    isManagedWorktreePath,
    getWorktreeCleanupSafety,
    removeIssueWorktree: async ({ projectId, repoPath, worktreePath, branchName, force }) => {
      if (!isManagedWorktreePath(worktreePath)) {
        throw new Error('Worktree находится вне управляемой папки наблюдателя');
      }
      removingWorktreePaths.add(worktreePath);
      try {
        await stopWorktreeProcessesAndSessions(projectId, worktreePath);
        await removeWorktree(repoPath, worktreePath, force ?? false);
        if (branchName) {
          await deleteLocalBranch(repoPath, branchName, { force: true }).catch((err) => {
            console.warn(`[github-watcher] Failed to delete local branch ${branchName}:`, err);
          });
        }
      } finally {
        removingWorktreePaths.delete(worktreePath);
      }
    },
    hasAgentsMd: (wtPath) => existsSync(join(wtPath, 'AGENTS.md')),
    createSession: ({ worktreeId, title, agentType, model, effort }) => {
      const id = crypto.randomUUID();
      const now = Date.now();
      const created = sessionStore.upsertSession({
        id,
        worktreeId,
        mode: 'chat',
        title,
        agentType,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        threadId: id,
        handoffGroupId: id,
        createdAt: now,
        updatedAt: now,
      });
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('sessions:changed', {
          worktreeId,
          sessions: sessionStore.listSessions(worktreeId),
        });
      }
      return created;
    },
    runSessionTurn: async ({ session, cwd, prompt, onEvent }) => {
      await runInternalSessionTurn({ session, cwd, prompt, onEvent });
    },
    stopSessionTurn: async (worktreeId, sessionId) => {
      const native = nativeRuns.get(sessionId);
      if (native) {
        openCode.stop(native.chatId);
        await native.done.catch(() => {});
      }
      agyAcp.stop(worktreeId, sessionId);
      agentManager.stop(worktreeId, sessionId);
    },
    onStateChanged: (snapshot) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('githubWatcher:state', snapshot);
      }
    },
    log: (level, message) => {
      if (level === 'error') console.error('[github-watcher]', message);
      else if (level === 'warn') console.warn('[github-watcher]', message);
      else console.log('[github-watcher]', message);
    },
  });
  githubWatcher.start();
  tui.setUnifiedBridge({
    sessionStore,
    onSessionsChanged: (worktreeId, activeSessionId) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('sessions:changed', {
          worktreeId,
          sessions: sessionStore.listSessions(worktreeId),
          ...(activeSessionId ? { activeSessionId } : {}),
        });
      }
    },
    onHandoffRequested: (worktreeId, sourceSessionId, targetMode) => {
      try {
        const result = sessionStore.handoffSession({ sourceSessionId, targetMode });
        const ocBinding = sessionStore.getAgentSession('opencode', result.session.id);
        if (ocBinding?.sessionId) {
          stateStore.setOpenCodeSession(result.session.id, ocBinding.sessionId);
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('sessions:changed', {
            worktreeId,
            sessions: sessionStore.listSessions(worktreeId),
            activeSessionId: result.session.id,
          });
          mainWindow.webContents.send('sessions:handoff', result);
        }
      } catch {
        // ignore if source session disappeared
      }
    },
    runCliTurn: async ({
      worktreeId,
      sessionId,
      cwd,
      agentType,
      model,
      effort,
      prompt,
      attachments,
      signal,
      onDelta,
      onTool,
      onSubagents,
    }) => {
      const existing = sessionStore.getSession(sessionId);
      const runId = crypto.randomUUID();
      const visibility = stateStore.getWorktreeVisibility(cwd);
      const partySnap = partyClient.getSnapshot();
      const activeSpace = partySnap.spaces.find((s) => s.id === partySnap.activeSpaceId);
      const publishedWt =
        partySnap.connected && partySnap.user && activeSpace
          ? activeSpace.worktrees.find(
              (w) => w.ownerId === partySnap.user!.id && w.localId === worktreeId,
            )
          : undefined;
      const share: ThreadTarget | undefined =
        visibility === 'party' &&
        !existing?.privateChat &&
        !sensitivePrompt(prompt) &&
        partySnap.connected &&
        partySnap.user &&
        partySnap.activeSpaceId &&
        publishedWt
          ? {
              serverUrl: partySnap.serverUrl,
              spaceId: partySnap.activeSpaceId,
              ownerId: partySnap.user.id,
              worktreeId: publishedWt.id,
              thread: {
                id: `${agentType}_${existing?.threadId ?? sessionId}`,
                agentType,
              },
            }
          : undefined;
      const publish = partyClient.beginAgentRun(worktreeId, cwd, agentType, share, sessionId, runId, 'tui');
      const toolMeta = new Map<string, { name: string; summary: string; startedAt: number }>();

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const done = (err?: Error) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          if (err) reject(err);
          else resolve();
        };
        const onAbort = () => {
          if (agentType === 'opencode') openCode.stop(sessionId);
          else if (agentType === 'agy') agyAcp.stop(worktreeId);
          else agentManager.stop(worktreeId);
          partyClient.endAgentRun(worktreeId);
          done(new Error('Cancelled.'));
        };
        signal.addEventListener('abort', onAbort, { once: true });

        const emit = (event: AgentEvent, localOnly = false) => {
          const enriched = { ...event, runId };
          sessionStore.appendEvent(sessionId, enriched);
          if (!localOnly) publish(event);
          if (signal.aborted) return;

          if (event.type === 'assistant_text' && event.delta) {
            onDelta(redactSecrets(event.delta));
          } else if (event.type === 'tool_call') {
            const startedAt = toolMeta.get(event.callId)?.startedAt ?? Date.now();
            const summary = redactSecrets(event.inputSummary || '').replace(/\s+/g, ' ').slice(0, 240);
            toolMeta.set(event.callId, { name: event.name, summary, startedAt });
            onTool({
              callId: event.callId,
              name: event.name,
              summary,
              status: event.status,
              startedAt,
              ...(event.status !== 'running' ? { durationMs: Math.max(0, Date.now() - startedAt) } : {}),
            });
          } else if (event.type === 'tool_result') {
            const prev = toolMeta.get(event.callId);
            const startedAt = prev?.startedAt ?? Date.now();
            const rawOut = redactSecrets(event.outputSnippet || '');
            const truncated = rawOut.length > 2000;
            onTool({
              callId: event.callId,
              name: prev?.name ?? 'tool',
              summary: prev?.summary ?? '',
              status: event.exitCode && event.exitCode !== 0 ? 'error' : 'done',
              ...(rawOut ? { output: truncated ? rawOut.slice(0, 2000) : rawOut } : {}),
              ...(truncated ? { truncated: true } : {}),
              startedAt,
              durationMs: Math.max(0, Date.now() - startedAt),
            });
          } else if (event.type === 'background_tasks' && onSubagents) {
            const subagents = event.tasks
              .filter((t) => t.kind === 'subagent')
              .map((t) => ({
                id: t.id,
                title: redactSecrets(t.title),
                ...(t.role ? { role: redactSecrets(t.role) } : {}),
                ...(t.model ? { model: redactSecrets(t.model) } : {}),
                status: t.status,
                startedAt: t.startedAt,
                ...(t.completedAt !== undefined ? { completedAt: t.completedAt } : {}),
                ...(t.progress ? { activity: redactSecrets(t.progress) } : {}),
                ...(t.description ? { description: redactSecrets(t.description) } : {}),
                ...(t.resultSnippet ? { resultSnippet: redactSecrets(t.resultSnippet) } : {}),
              }));
            onSubagents(subagents);
          } else if (event.type === 'pty_chunk' && event.data.trim()) {
            onDelta(redactSecrets(event.data));
          } else if (
            agentType !== 'opencode' &&
            event.type === 'status' &&
            (event.state === 'idle' || event.state === 'error')
          ) {
            done();
          }
        };

        void (async () => {
          try {
            if (agentType === 'opencode') {
              const existingOc = sessionStore.getAgentSession('opencode', sessionId);
              if (existingOc?.sessionId && !stateStore.getState().openCodeSessions[sessionId]) {
                stateStore.setOpenCodeSession(sessionId, existingOc.sessionId);
              }
              await submitOpenCode(
                worktreeId,
                sessionId,
                cwd,
                prompt,
                emit,
                model,
                attachments,
                share,
                undefined,
                effort,
              );
              const activeRun = nativeRuns.get(sessionId);
              if (activeRun) {
                await activeRun.done;
              }
              const ocId = stateStore.getState().openCodeSessions[sessionId];
              if (ocId) sessionStore.setAgentSession('opencode', sessionId, ocId, cwd);
              done();
              return;
            }
            if (agentType === 'agy') {
              const ok = agyAcp.runPrompt({
                worktreeId,
                chatId: sessionId,
                cwd,
                prompt,
                emit,
                model,
                effort,
                attachments,
              });
              if (!ok) done(new Error('Не удалось запустить Antigravity ACP'));
              return;
            }
            const contextTurns = sessionStore.getConversationTurns(sessionId, 12);
            const ok = await agentManager.runPrompt(
              worktreeId,
              cwd,
              agentType,
              prompt,
              (_wtId, ev) => emit(ev),
              model,
              effort,
              attachments,
              { chatId: sessionId, contextTurns },
            );
            if (!ok) done(new Error(`Не удалось запустить ${agentType}`));
          } catch (err) {
            done(err instanceof Error ? err : new Error(String(err)));
          }
        })();
      });
    },
  });
  let connected = false;
  partyClient = new PartyNetworkClient(
    stateStore,
    (msg) => {
      if (msg.type === 'watcher.joined') {
        resyncSharedPtyForRemoteWorktree(msg.worktreeId);
      }
      if (msg.type === 'desktop.release') {
        desktopUpdates?.forceRefresh();
      }
      broadcastParty('party:event', msg);
    },
    (snapshot) => {
      if (snapshot.connected && !connected) desktopUpdates.refresh();
      connected = snapshot.connected;
      broadcastParty('party:snapshot', snapshot);
    },
    announceSharedPtys,
  );
  partyClient.setAgentMediaStore(agentMediaStore);
  partyClient.setEmojiCacheDir(join(app.getPath('userData'), 'party-emoji-cache'));
  desktopUpdates = registerDesktopUpdates(() => mainWindow, () => {
    if (nativeRuns.size || agyAcp.hasActiveRun() || agentManager.hasActiveRun() || tui.busy) return 'Дождитесь завершения работы агентов.';
    if (tui.dirtyWorktrees.length) return 'Отправьте или очистите черновики TUI во всех проектах.';
    if (ptySessions.size) return `Закройте терминалы во всех рабочих деревьях (открыто: ${ptySessions.size}).`;
    if (tunnelProxy.hasTunnels()) return 'Выйдите из PartyVibe, чтобы закрыть открытые туннели.';
    return partyClient.desktopUpdateBlocker();
  }, () => {
    isQuitting = true;
    cleanupRuntimeResources();
  });
  app.on('before-quit', () => {
    isQuitting = true;
    githubWatcher?.dispose();
    void workflowEngine?.stopAll();
    workflowRunStore?.close();
    workflowRunStore = null;
    for (const id of [...activeNotifications.keys()]) closeAgentNotification(id);
    cleanupRuntimeResources();
    if (tray) {
      tray.destroy();
      tray = null;
    }
  });
  registerIpcHandlers();
  ensureTray();
  createWindow();

  app.on('activate', () => {
    showMainWindow();
  });
}).catch((error: unknown) => {
  dialog.showErrorBox('Не удалось запустить PartyVibe', error instanceof Error ? error.message : String(error));
  isQuitting = true;
  app.quit();
});

app.on('window-all-closed', () => {
  if (isQuitting || (process.platform !== 'darwin' && !stateStore?.getMinimizeToTray())) {
    app.quit();
  }
});
