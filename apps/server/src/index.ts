import Fastify, { LogController } from 'fastify';
import websocket from '@fastify/websocket';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import type { WebSocket } from 'ws';
import {
  AgentEventRedactor,
  canModerateVoice,
  formatDisplayHandle,
  MAX_PARTY_CHAT_ATTACHMENTS,
  PARTY_CHAT_ATTACHMENT_EXPIRED_MESSAGE,
  REMOTE_TERMINAL_BUFFER_LIMIT,
  redactDraft,
  type CanvasPin,
  type CanvasStroke,
  type PartyChatAttachment,
  type PartyChatMessage,
  type PartyWsClientMsg,
  type PartyWsServerMsg,
  type StreamInfo,
  type VoiceParticipant,
  type WatcherActivity,
} from '@partyvibe/shared';
import type { AgentType, RemoteTerminalSnapshot, TerminalChannel } from '@partyvibe/shared';
import { cachedThreads, PartyServerStore, verifyToken } from './store.js';
import { parseClientMessage } from './messages.js';
import { listenForUpdates, RestartWindow } from './restart.js';
import { PredictionManager } from './predictions.js';
import { BingoManager } from './bingo.js';
import { BackseatManager } from './backseat.js';
import { SoundboardRateLimiter } from './soundboard.js';
import { VOICE_NOTE_TTL_MS, VoiceNoteStore } from './voice-notes.js';
import { convertEmojiToWebp, makePartyEmojiId, PartyEmojiStore } from './emojis.js';
import {
  isValidPartyFileId,
  PartyFileStore,
  resolvePartyFileConfig,
} from './party-files.js';

const PORT = Number(process.env.PORT ?? 4780);
const HOST = process.env.HOST ?? '0.0.0.0';
const DATA_DIR = process.env.PARTYVIBE_DATA_DIR ?? join(process.cwd(), 'data');
const SHUTDOWN_GRACE_MS = 3_000;

const store = new PartyServerStore(DATA_DIR);
const voiceNoteStore = new VoiceNoteStore(DATA_DIR);
const emojiStore = new PartyEmojiStore(DATA_DIR);
const partyFileConfig = resolvePartyFileConfig(process.env);
const partyFileStore = new PartyFileStore(DATA_DIR, partyFileConfig);

function cleanupEvictedChatMessage(evicted: PartyChatMessage): void {
  if (evicted.voiceNote) {
    voiceNoteStore.deleteNote(evicted.spaceId, evicted.voiceNote.id);
  }
  for (const att of evicted.attachments ?? []) {
    partyFileStore.deleteFile(evicted.spaceId, att.id);
  }
}

function runPartyFileCleanup(now = Date.now()): void {
  partyFileStore.cleanupExpired(store.getActiveChatFileIds(), now);
  store.markExpiredChatAttachments(now, (spaceId, fileId) => !partyFileStore.hasLiveFile(spaceId, fileId, now));
}

const isChatFileAlive = (spaceId: string, fileId: string, now: number): boolean =>
  partyFileStore.hasLiveFile(spaceId, fileId, now);

voiceNoteStore.cleanupExpired(store.getActiveVoiceNoteIds());
runPartyFileCleanup();
const voiceNoteCleanupTimer = setInterval(() => {
  voiceNoteStore.cleanupExpired(store.getActiveVoiceNoteIds());
}, 30 * 60 * 1000);
voiceNoteCleanupTimer.unref();
const partyFileCleanupTimer = setInterval(() => {
  runPartyFileCleanup();
}, partyFileConfig.cleanupIntervalMs);
partyFileCleanupTimer.unref();
let shuttingDown = false;

// Live presence & routing maps (bounded in-memory caches)
const socketsByUser = new Map<string, Set<WebSocket>>();
const activeWorktreeByUser = new Map<string, string | null>();
const watcherActivityByUser = new Map<string, WatcherActivity>();
const watchersByWorktree = new Map<string, Set<string>>();
const canvasStrokesByWorktree = new Map<string, CanvasStroke[]>();
const canvasPinsByWorktree = new Map<string, CanvasPin[]>();
const voiceBySpace = new Map<string, Map<string, VoiceParticipant>>();
const soundboardLimiter = new SoundboardRateLimiter();
const streamByWorktree = new Map<string, StreamInfo>();
interface RemoteTerminalState extends RemoteTerminalSnapshot {
  channel: TerminalChannel;
  spaceId: string;
  ownerId: string;
  exitCode?: number | null;
}
const terminalByWorktree = new Map<string, RemoteTerminalState>();
const tuiTerminalByWorktree = new Map<string, RemoteTerminalState>();

function resolveTerminalChannel(
  channel: TerminalChannel | undefined,
  sessionId: string,
): TerminalChannel {
  if (channel === 'tui' || channel === 'pty') return channel;
  return sessionId.startsWith('tui:') ? 'tui' : 'pty';
}

function getTerminalMap(channel: TerminalChannel): Map<string, RemoteTerminalState> {
  return channel === 'tui' ? tuiTerminalByWorktree : terminalByWorktree;
}

function serializeTerminalSnapshot(terminal: RemoteTerminalState | undefined): RemoteTerminalSnapshot | null {
  if (!terminal) return null;
  return {
    sessionId: terminal.sessionId,
    channel: terminal.channel,
    agentType: terminal.agentType,
    active: terminal.active,
    exitCode: terminal.exitCode ?? null,
    ...(terminal.cols !== undefined ? { cols: terminal.cols } : {}),
    ...(terminal.rows !== undefined ? { rows: terminal.rows } : {}),
    ...(terminal.seq !== undefined ? { seq: terminal.seq } : {}),
    data: terminal.data,
  };
}

function clearTerminal(worktreeId: string, channel?: TerminalChannel): void {
  const channels: TerminalChannel[] = channel ? [channel] : ['pty', 'tui'];
  for (const ch of channels) {
    const map = getTerminalMap(ch);
    const terminal = map.get(worktreeId);
    if (!terminal) continue;
    map.delete(worktreeId);
    const space = store.getSpaceById(terminal.spaceId);
    for (const memberId of space?.memberIds ?? []) {
      if (memberId === terminal.ownerId) continue;
      sendToUser(memberId, { type: 'pty.clear', worktreeId, channel: ch });
    }
  }
}

function pruneLiveState(): void {
  for (const ch of ['pty', 'tui'] as const) {
    const map = getTerminalMap(ch);
    for (const id of Array.from(map.keys())) {
      if (!store.isPublished(id) || store.getWorktreeById(id)?.visibility !== 'party') {
        clearTerminal(id, ch);
      }
    }
  }
  for (const [id, request] of activeExec) {
    const wt = store.getWorktreeById(request.worktreeId);
    if (!wt || wt.visibility !== 'party' || store.publisher(wt.id) !== request.owner ||
        !store.getSpaceById(wt.spaceId)?.memberIds.includes(request.requester) ||
        !wt.whitelistedScripts?.includes(request.script)) activeExec.delete(id);
  }
  backseat.pruneTrackedWorktrees((id) => {
    const wt = store.getWorktreeById(id);
    return {
      published: Boolean(wt && store.isPublished(id)),
      party: Boolean(wt && wt.visibility === 'party'),
    };
  });
}
const routes = new Map<string, {
  type: 'rpc.response' | 'tunnel.http.res';
  requester: WebSocket;
  userId: string;
  worktreeId: string;
  timer: NodeJS.Timeout;
}>();
const activeExec = new Map<string, { owner: WebSocket; worktreeId: string; requester: string; script: string }>();
const draftingUntil = new Map<WebSocket, number>();
let pendingWrites = 0;

function hasSharedCanvas(): boolean {
  // Strokes and pins live only in this process. Don't clear a board out from
  // under a connected member, even if they are looking at another worktree.
  const visible = (id: string) => {
    const wt = store.getWorktreeById(id);
    return wt && store.getSpaceById(wt.spaceId)?.memberIds.some((uid) => socketsByUser.has(uid));
  };
  for (const [id, strokes] of canvasStrokesByWorktree) if (strokes.length && visible(id)) return true;
  for (const [id, pins] of canvasPinsByWorktree) if (pins.length && visible(id)) return true;
  return false;
}

const predictions = new PredictionManager({
  onStateChange: (spaceId, state) => {
    const space = store.getSpaceById(spaceId);
    if (!space) return;
    const enriched = predictions.getState(spaceId, space.memberIds);
    for (const memberId of space.memberIds) {
      sendToUser(memberId, { type: 'prediction.state', state: enriched });
    }
  },
  onSummaryChat: (spaceId, actorUserId, text) => {
    const space = store.getSpaceById(spaceId);
    if (!space) return;
    const chatMsg = store.addPartyChatMessage(spaceId, actorUserId, text);
    if (!chatMsg) return;
    for (const memberId of space.memberIds) {
      sendToUser(memberId, { type: 'party.chat', message: chatMsg });
    }
  },
});

const backseat = new BackseatManager({
  onChallengeStateChange: (spaceId, state) => {
    const space = store.getSpaceById(spaceId);
    if (!space) return;
    for (const memberId of space.memberIds) {
      sendToUser(memberId, { type: 'challenge.state', state });
    }
  },
  onSummaryChat: (spaceId, actorUserId, text) => {
    const space = store.getSpaceById(spaceId);
    if (!space) return;
    const chatMsg = store.addPartyChatMessage(spaceId, actorUserId, text);
    if (!chatMsg) return;
    for (const memberId of space.memberIds) {
      sendToUser(memberId, { type: 'party.chat', message: chatMsg });
    }
  },
});

const bingo = new BingoManager({
  onStateChange: (spaceId, card) => {
    const space = store.getSpaceById(spaceId);
    if (!space) return;
    for (const memberId of space.memberIds) {
      sendToUser(memberId, { type: 'bingo.state', spaceId, card });
    }
  },
  onSummaryChat: (spaceId, actorUserId, text) => {
    const space = store.getSpaceById(spaceId);
    if (!space) return;
    const chatMsg = store.addPartyChatMessage(spaceId, actorUserId, text);
    if (!chatMsg) return;
    for (const memberId of space.memberIds) {
      sendToUser(memberId, { type: 'party.chat', message: chatMsg });
    }
  },
});

const restart = new RestartWindow<WebSocket>(
  () => Array.from(socketsByUser.values()).flatMap((set) => [...set]),
  (notice) => {
    const serverTime = Date.now();
    for (const uid of socketsByUser.keys()) sendToUser(uid, { type: 'relay.restart', restart: notice, serverTime });
  },
  () => shuttingDown || routes.size > 0 || voiceBySpace.size > 0 || streamByWorktree.size > 0 ||
    pendingWrites > 0 || activeExec.size > 0 || store.hasActiveAgent() || hasSharedCanvas() ||
    predictions.hasActivePrediction() || bingo.hasActiveCard() || backseat.hasActiveChallenge() ||
    Array.from(draftingUntil.values()).some((until) => until > Date.now()) ||
    Array.from(terminalByWorktree).some(([id, terminal]) => terminal.active && watchersByWorktree.has(id)) ||
    Array.from(tuiTerminalByWorktree).some(([id, terminal]) => terminal.active && watchersByWorktree.has(id)) ||
    Array.from(socketsByUser.values()).some((set) => [...set].some((ws) => ws.readyState !== 1 || ws.bufferedAmount > 0)),
  () => store.flushPendingSave(),
);

function sendToPublisher(worktreeId: string, msg: PartyWsServerMsg): void {
  const ws = store.publisher(worktreeId) as WebSocket | undefined;
  if (ws?.readyState === 1) ws.send(JSON.stringify(msg));
}

function dropRoute(id: string): void {
  const route = routes.get(id);
  if (route) clearTimeout(route.timer);
  routes.delete(id);
}

function routeRequest(requester: WebSocket, userId: string, worktreeId: string,
  msg: Extract<PartyWsServerMsg, { type: 'rpc.request' | 'tunnel.http.req' }>): void {
  if (routes.has(msg.reqId) || routes.size >= 4096) return;
  routes.set(msg.reqId, {
    type: msg.type === 'rpc.request' ? 'rpc.response' : 'tunnel.http.res',
    requester, userId, worktreeId,
    timer: setTimeout(() => dropRoute(msg.reqId), 16_000),
  });
  sendToPublisher(worktreeId, msg);
}

function routeReply(sender: WebSocket, msg: Extract<PartyWsClientMsg,
  { type: 'rpc.response' | 'tunnel.http.res' }>): void {
  const route = routes.get(msg.reqId);
  if (!route || route.type !== msg.type || route.userId !== msg.requesterUserId ||
      store.publisher(route.worktreeId) !== sender) return;
  dropRoute(msg.reqId);
  const wt = store.getWorktreeById(route.worktreeId);
  if (!wt || !store.getSpaceById(wt.spaceId)?.memberIds.includes(route.userId)) return;
  const { requesterUserId, ...reply } = msg;
  if (route.requester.readyState === 1) route.requester.send(JSON.stringify(reply));
}

function broadcastVoicePeers(spaceId: string): void {
  const space = store.getSpaceById(spaceId);
  if (!space) return;
  const rawParticipants = Array.from(voiceBySpace.get(spaceId)?.values() ?? []);
  for (const memberId of space.memberIds) {
    const viewerAnon = Boolean(store.getUserById(memberId)?.anonymousMode);
    const participants = rawParticipants.map((p) => {
      const u = store.getUserById(p.userId);
      return {
        ...p,
        handle: u ? store.getPublicHandle(u, viewerAnon) : formatDisplayHandle(p.handle, viewerAnon),
      };
    });
    sendToUser(memberId, { type: 'voice.peers', spaceId, participants });
  }
}

function removeUserFromAllVoiceRooms(userId: string): void {
  for (const [spaceId, room] of voiceBySpace.entries()) {
    if (room.delete(userId)) {
      if (room.size === 0) voiceBySpace.delete(spaceId);
      broadcastVoicePeers(spaceId);
    }
  }
}

function getOnlineUsers(): Set<string> {
  const set = new Set<string>();
  for (const [uid, sockets] of socketsByUser.entries()) {
    if (sockets.size > 0) set.add(uid);
  }
  return set;
}

function sendToUser(userId: string, msg: PartyWsServerMsg): void {
  const sockets = socketsByUser.get(userId);
  if (!sockets) return;
  const raw = JSON.stringify(msg);
  for (const ws of sockets) {
    if (ws.readyState === 1) {
      ws.send(raw);
    }
  }
}

function broadcastStateToUsers(userIds: Iterable<string>): void {
  if (shuttingDown) return;
  const online = getOnlineUsers();
  for (const uid of userIds) {
    if (!socketsByUser.has(uid)) continue;
    const snapshot = store.buildSnapshotForUser(
      uid,
      online,
      activeWorktreeByUser,
      watchersByWorktree,
      watcherActivityByUser,
      streamByWorktree,
      isChatFileAlive,
    );
    if (snapshot) {
      for (const sp of snapshot.spaces) {
        sp.voiceParticipants = Array.from(voiceBySpace.get(sp.id)?.values() ?? []);
        sp.predictionState = predictions.getState(
          sp.id,
          sp.members.map((m) => m.id),
        );
        sp.bingoCard = bingo.getCard(sp.id);
        sp.challengeWheel = backseat.getWheelState(sp.id);
        for (const wt of sp.worktrees) {
          wt.suggestionsPaused = backseat.isSuggestionsPaused(wt.id);
        }
      }
      sendToUser(uid, { type: 'state.sync', snapshot });
    }
  }
}

function setUserWatching(
  userId: string,
  worktreeId: string | null,
  activity: WatcherActivity = 'chat',
): boolean {
  const prev = activeWorktreeByUser.get(userId);
  const changedWorktree = prev !== worktreeId;
  if (prev && watchersByWorktree.has(prev)) {
    watchersByWorktree.get(prev)!.delete(userId);
    if (watchersByWorktree.get(prev)!.size === 0) {
      watchersByWorktree.delete(prev);
    }
  }
  activeWorktreeByUser.set(userId, worktreeId);
  watcherActivityByUser.set(userId, activity);
  if (worktreeId) {
    if (!watchersByWorktree.has(worktreeId)) {
      watchersByWorktree.set(worktreeId, new Set());
    }
    watchersByWorktree.get(worktreeId)!.add(userId);
  }
  return changedWorktree;
}

function extractAuthUserId(authHeader?: string): string | null {
  if (!authHeader?.startsWith('Bearer ')) return null;
  return verifyToken(authHeader.slice(7).trim());
}

// Older desktops include credentials in the WebSocket request URL.
const app = Fastify({ logger: true, logController: new LogController({ disableRequestLogging: true }) });

// Cover the whole request, including slow body uploads and aborted writes.
app.addHook('onRequest', async (req, reply) => {
  if (restart.paused && req.url !== '/health') {
    return reply.code(503).send({ error: 'Relay restarting' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    restart.cancel();
    pendingWrites++;
    reply.raw.once('close', () => { pendingWrites--; });
  }
});

function closeForRestart(socket: WebSocket): void {
  socket.close(1012, 'Service restart');
}

await app.register(websocket, {
  options: { maxPayload: 12 * 1024 * 1024 },
  preClose(done) {
    const server = app.websocketServer;
    for (const socket of server.clients) closeForRestart(socket);
    // Let Fastify stop the HTTP listener without waiting for close handshakes.
    server.close();
    done();
  },
});

app.get('/health', async () => ({
  status: 'ok',
  service: 'partyvibe-relay',
  onlineUsers: getOnlineUsers().size,
  turnEnabled: Boolean(process.env.TURN_HOST && process.env.TURN_PASS),
  ts: Date.now(),
}));

app.get('/ice-servers', async (req, reply) => {
  const userId = extractAuthUserId(req.headers.authorization);
  if (!userId) return reply.code(401).send({ error: 'Unauthorized' });

  const iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];

  const turnHost = process.env.TURN_HOST;
  const turnPort = process.env.TURN_PORT ?? '3478';
  const turnUser = process.env.TURN_USER;
  const turnPass = process.env.TURN_PASS;
  if (turnHost && turnUser && turnPass) {
    iceServers.push({
      urls: [`turn:${turnHost}:${turnPort}?transport=udp`, `turn:${turnHost}:${turnPort}?transport=tcp`],
      username: turnUser,
      credential: turnPass,
    });
  }

  return { iceServers };
});

app.post<{ Body: { username?: string; password?: string } }>('/auth/login', async (req, reply) => {
  const username = req.body?.username?.trim();
  if (!username) {
    return reply.code(400).send({ error: 'Укажи никнейм' });
  }
  const result = store.loginOrRegister(username, req.body?.password);
  if (!result.ok) {
    return reply.code(401).send({ error: result.error });
  }
  const snapshot = store.buildSnapshotForUser(
    result.user.id,
    getOnlineUsers(),
    activeWorktreeByUser,
    watchersByWorktree,
    watcherActivityByUser,
    streamByWorktree,
    isChatFileAlive,
  );
  return { token: result.token, snapshot };
});

app.get('/me', async (req, reply) => {
  const userId = extractAuthUserId(req.headers.authorization);
  if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
  const snapshot = store.buildSnapshotForUser(
    userId,
    getOnlineUsers(),
    activeWorktreeByUser,
    watchersByWorktree,
    watcherActivityByUser,
    streamByWorktree,
    isChatFileAlive,
  );
  if (!snapshot) return reply.code(404).send({ error: 'User not found' });
  return { snapshot };
});

app.post<{
  Params: { spaceId: string };
  Body: { audioBase64?: string; mimeType?: string; durationMs?: number; waveform?: number[] };
}>('/spaces/:spaceId/voice-notes', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
  const userId = extractAuthUserId(req.headers.authorization);
  if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
  const space = store.getSpaceById(req.params.spaceId);
  if (!space || !space.memberIds.includes(userId)) {
    return reply.code(403).send({ error: 'Forbidden' });
  }
  const saved = voiceNoteStore.saveNote(space.id, {
    audioBase64: req.body?.audioBase64,
    mimeType: req.body?.mimeType,
    durationMs: req.body?.durationMs,
    waveform: req.body?.waveform,
  });
  if (!saved.ok) {
    return reply.code(saved.status).send({ error: saved.error });
  }
  const chatMsg = store.addPartyChatMessage(
    space.id,
    userId,
    '',
    saved.voiceNote,
    cleanupEvictedChatMessage,
  );
  if (!chatMsg) {
    voiceNoteStore.deleteNote(space.id, saved.voiceNote.id);
    return reply.code(400).send({ error: 'Could not save voice message' });
  }
  const author = store.getUserById(userId);
  for (const memberId of space.memberIds) {
    const viewerAnon = Boolean(store.getUserById(memberId)?.anonymousMode);
    sendToUser(memberId, {
      type: 'party.chat',
      message: {
        ...chatMsg,
        authorHandle: author
          ? store.getPublicHandle(author, viewerAnon)
          : formatDisplayHandle(chatMsg.authorHandle, viewerAnon),
      },
    });
  }
  return { ok: true, message: chatMsg };
});

app.get<{ Params: { spaceId: string; noteId: string } }>(
  '/spaces/:spaceId/voice-notes/:noteId',
  async (req, reply) => {
    const userId = extractAuthUserId(req.headers.authorization);
    if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
    const space = store.getSpaceById(req.params.spaceId);
    if (!space || !space.memberIds.includes(userId)) {
      return reply.code(403).send({ error: 'Forbidden' });
    }
    const msg = store.findVoiceNoteMessage(space.id, req.params.noteId);
    if (!msg?.voiceNote) {
      return reply.code(404).send({ error: 'Voice note not found' });
    }
    if (Date.now() - msg.createdAt > VOICE_NOTE_TTL_MS) {
      voiceNoteStore.deleteNote(space.id, msg.voiceNote.id);
      return reply.code(404).send({ error: 'Voice note expired' });
    }
    const data = voiceNoteStore.readNote(space.id, msg.voiceNote.id);
    if (!data) {
      return reply.code(404).send({ error: 'Voice note not found' });
    }
    reply.header('Content-Type', msg.voiceNote.mimeType);
    reply.header('Cache-Control', 'private, max-age=3600');
    return reply.send(data);
  },
);

// Encapsulated plugin for streaming raw binary uploads without Fastify buffering the body.
await app.register(async (filesApp) => {
  filesApp.removeAllContentTypeParsers();
  filesApp.addContentTypeParser('*', (_req, payload, done) => {
    done(null, payload);
  });
  filesApp.setErrorHandler((err, _req, reply) => {
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (statusCode === 413) {
      const maxMb = Math.round(partyFileConfig.maxFileBytes / (1024 * 1024));
      return reply.code(413).send({
        error: `Файл превышает максимальный размер (${maxMb} МБ)`,
      });
    }
    return reply.code(statusCode && statusCode >= 400 ? statusCode : 500).send({
      error: (err as Error).message || 'Ошибка загрузки файла',
    });
  });

  filesApp.post<{ Params: { spaceId: string } }>(
    '/spaces/:spaceId/files',
    {
      bodyLimit: partyFileConfig.maxFileBytes,
      preParsing: async (req, reply, payload) => {
        const userId = extractAuthUserId(req.headers.authorization);
        if (!userId) {
          return reply.code(401).send({ error: 'Unauthorized' });
        }
        const space = store.getSpaceById(req.params.spaceId);
        if (!space || !space.memberIds.includes(userId)) {
          return reply.code(403).send({ error: 'Forbidden' });
        }
        return payload;
      },
    },
    async (req, reply) => {
      const userId = extractAuthUserId(req.headers.authorization);
      if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
      const space = store.getSpaceById(req.params.spaceId);
      if (!space || !space.memberIds.includes(userId)) {
        return reply.code(403).send({ error: 'Forbidden' });
      }

      const rawLength = req.headers['content-length'];
      const declaredLength =
        typeof rawLength === 'string' && rawLength.trim() !== '' ? Number(rawLength) : undefined;
      const rawName = Array.isArray(req.headers['x-file-name'])
        ? req.headers['x-file-name'][0]
        : req.headers['x-file-name'];
      const rawMime = Array.isArray(req.headers['x-file-mime'])
        ? req.headers['x-file-mime'][0]
        : (req.headers['x-file-mime'] ?? req.headers['content-type']);

      const saved = await partyFileStore.saveStream(space.id, userId, req.body as Readable, {
        fileName: rawName ?? 'file',
        mimeType: rawMime,
        declaredLength,
      });
      if (!saved.ok) {
        return reply.code(saved.status).send({ error: saved.error });
      }
      return reply.code(201).send({ ok: true, attachment: saved.attachment });
    },
  );
});

app.delete<{ Params: { spaceId: string; fileId: string } }>(
  '/spaces/:spaceId/files/:fileId',
  async (req, reply) => {
    const userId = extractAuthUserId(req.headers.authorization);
    if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
    const space = store.getSpaceById(req.params.spaceId);
    if (!space || !space.memberIds.includes(userId)) {
      return reply.code(403).send({ error: 'Forbidden' });
    }
    const meta = partyFileStore.getMetadata(space.id, req.params.fileId);
    if (!meta || meta.spaceId !== space.id) {
      return reply.code(404).send({ error: 'Файл не найден' });
    }
    if (meta.uploaderId !== userId || store.findChatAttachment(space.id, req.params.fileId)) {
      return reply.code(403).send({ error: 'Forbidden' });
    }
    partyFileStore.deleteFile(space.id, req.params.fileId);
    return { ok: true };
  },
);

app.post<{
  Params: { spaceId: string };
  Body: { text?: string; attachmentIds?: string[] };
}>('/spaces/:spaceId/messages', async (req, reply) => {
  const userId = extractAuthUserId(req.headers.authorization);
  if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
  const space = store.getSpaceById(req.params.spaceId);
  if (!space || !space.memberIds.includes(userId)) {
    return reply.code(403).send({ error: 'Forbidden' });
  }

  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  if (text.length > 2000) {
    return reply.code(400).send({ error: 'Сообщение ограничено 2000 символами' });
  }

  const rawIds = req.body?.attachmentIds;
  const attachmentIds: string[] = [];
  if (rawIds !== undefined) {
    if (!Array.isArray(rawIds) || rawIds.length > MAX_PARTY_CHAT_ATTACHMENTS) {
      return reply
        .code(400)
        .send({ error: `Максимум ${MAX_PARTY_CHAT_ATTACHMENTS} файлов в одном сообщении` });
    }
    const seen = new Set<string>();
    for (const rawId of rawIds) {
      if (typeof rawId !== 'string' || !isValidPartyFileId(rawId) || seen.has(rawId)) {
        return reply.code(400).send({ error: 'Некорректный идентификатор вложения' });
      }
      seen.add(rawId);
      attachmentIds.push(rawId);
    }
  }

  if (!text.trim() && attachmentIds.length === 0) {
    return reply.code(400).send({ error: 'Сообщение пустое' });
  }

  const now = Date.now();
  const attachments: PartyChatAttachment[] = [];
  for (const fileId of attachmentIds) {
    const meta = partyFileStore.getMetadata(space.id, fileId);
    if (!meta || meta.spaceId !== space.id || !partyFileStore.hasLiveFile(space.id, fileId, now)) {
      return reply.code(404).send({ error: 'Вложение не найдено или уже удалено' });
    }
    if (meta.uploaderId !== userId) {
      return reply.code(403).send({ error: 'Нельзя прикрепить чужой файл' });
    }
    if (store.findChatAttachment(space.id, fileId)) {
      return reply.code(400).send({ error: 'Файл уже прикреплён к другому сообщению' });
    }
    attachments.push({
      id: meta.id,
      name: meta.name,
      mimeType: meta.mimeType,
      sizeBytes: meta.sizeBytes,
      createdAt: meta.createdAt,
      expiresAt: meta.expiresAt,
      ...(meta.textPreview ? { textPreview: meta.textPreview } : {}),
    });
  }

  const chatMsg = store.addPartyChatMessage(
    space.id,
    userId,
    text,
    undefined,
    cleanupEvictedChatMessage,
    attachments,
  );
  if (!chatMsg) {
    return reply.code(400).send({ error: 'Не удалось сохранить сообщение' });
  }
  const author = store.getUserById(userId);
  for (const memberId of space.memberIds) {
    const viewerAnon = Boolean(store.getUserById(memberId)?.anonymousMode);
    sendToUser(memberId, {
      type: 'party.chat',
      message: {
        ...chatMsg,
        authorHandle: author
          ? store.getPublicHandle(author, viewerAnon)
          : formatDisplayHandle(chatMsg.authorHandle, viewerAnon),
      },
    });
  }
  return reply.code(201).send({ ok: true, message: chatMsg });
});

app.get<{ Params: { spaceId: string; fileId: string } }>(
  '/spaces/:spaceId/files/:fileId',
  async (req, reply) => {
    const userId = extractAuthUserId(req.headers.authorization);
    if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
    const space = store.getSpaceById(req.params.spaceId);
    if (!space || !space.memberIds.includes(userId)) {
      return reply.code(403).send({ error: 'Forbidden' });
    }

    const now = Date.now();
    const record = store.findChatAttachment(space.id, req.params.fileId);
    if (record && (record.attachment.expired || now >= record.attachment.expiresAt)) {
      partyFileStore.deleteFile(space.id, req.params.fileId);
      store.markChatAttachmentExpired(space.id, req.params.fileId);
      return reply
        .code(410)
        .send({ error: PARTY_CHAT_ATTACHMENT_EXPIRED_MESSAGE, expired: true });
    }

    const opened = partyFileStore.openDownload(space.id, req.params.fileId, now);
    if (!opened.ok) {
      if (opened.status === 410) {
        store.markChatAttachmentExpired(space.id, req.params.fileId);
      } else if (record) {
        store.markChatAttachmentExpired(space.id, req.params.fileId);
        return reply
          .code(410)
          .send({ error: PARTY_CHAT_ATTACHMENT_EXPIRED_MESSAGE, expired: true });
      }
      return reply
        .code(opened.status)
        .send({ error: opened.error, ...(opened.expired ? { expired: true } : {}) });
    }

    reply.header('Content-Type', opened.safeContentType);
    reply.header('Content-Disposition', opened.contentDisposition);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
    reply.header('Content-Length', String(opened.meta.sizeBytes));
    reply.header('Cache-Control', 'private, max-age=3600');
    return reply.send(opened.stream);
  },
);

app.get<{ Params: { spaceId: string } }>(
  '/spaces/:spaceId/emojis',
  async (req, reply) => {
    const userId = extractAuthUserId(req.headers.authorization);
    if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
    const space = store.getSpaceById(req.params.spaceId);
    if (!space || !space.memberIds.includes(userId)) {
      return reply.code(403).send({ error: 'Forbidden' });
    }
    return { emojis: store.listPartyEmojis(space.id, userId) };
  },
);

app.post<{
  Params: { spaceId: string };
  Body: { name?: string; imageBase64?: string };
}>('/spaces/:spaceId/emojis', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
  const userId = extractAuthUserId(req.headers.authorization);
  if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
  const space = store.getSpaceById(req.params.spaceId);
  if (!space || !space.memberIds.includes(userId)) {
    return reply.code(403).send({ error: 'Forbidden' });
  }
  const rawName = typeof req.body?.name === 'string' ? req.body.name : '';
  const validation = store.validateNewPartyEmoji(space.id, userId, rawName);
  if (!validation.ok) {
    return reply.code(validation.status).send({ error: validation.error });
  }
  if (typeof req.body?.imageBase64 !== 'string' || req.body.imageBase64.length === 0) {
    return reply.code(400).send({ error: 'Отсутствует файл изображения' });
  }
  const cleanBase64 = req.body.imageBase64.includes(',')
    ? req.body.imageBase64.slice(req.body.imageBase64.indexOf(',') + 1)
    : req.body.imageBase64;
  const sourceBuf = Buffer.from(cleanBase64, 'base64');
  const converted = await convertEmojiToWebp(sourceBuf);
  if (!converted.ok) {
    return reply.code(converted.status).send({ error: converted.error });
  }

  const emojiId = makePartyEmojiId();
  if (!emojiStore.saveEmojiFile(space.id, emojiId, converted.buffer)) {
    return reply.code(500).send({ error: 'Не удалось сохранить файл смайлика' });
  }
  const added = store.addPartyEmoji(space.id, userId, {
    id: emojiId,
    name: validation.cleanName,
    animated: converted.animated,
    width: converted.width,
    height: converted.height,
    sizeBytes: converted.sizeBytes,
  });
  if (!added.ok) {
    emojiStore.deleteEmojiFile(space.id, emojiId);
    return reply.code(added.status).send({ error: added.error });
  }

  const creator = store.getUserById(userId);
  for (const memberId of space.memberIds) {
    const viewerAnon = Boolean(store.getUserById(memberId)?.anonymousMode);
    sendToUser(memberId, {
      type: 'party.emoji.added',
      spaceId: space.id,
      emoji: {
        ...added.emoji,
        createdByHandle: creator
          ? store.getPublicHandle(creator, viewerAnon)
          : formatDisplayHandle(added.emoji.createdByHandle, viewerAnon),
      },
    });
  }
  return { ok: true, emoji: added.emoji };
});

app.get<{ Params: { spaceId: string; emojiId: string } }>(
  '/spaces/:spaceId/emojis/:emojiId',
  async (req, reply) => {
    const userId = extractAuthUserId(req.headers.authorization);
    if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
    const space = store.getSpaceById(req.params.spaceId);
    if (!space || !space.memberIds.includes(userId)) {
      return reply.code(403).send({ error: 'Forbidden' });
    }
    const meta = store.getPartyEmoji(space.id, req.params.emojiId);
    if (!meta) {
      return reply.code(404).send({ error: 'Смайлик не найден' });
    }
    const data = emojiStore.readEmojiFile(space.id, meta.id);
    if (!data) {
      return reply.code(404).send({ error: 'Файл смайлика не найден' });
    }
    reply.header('Content-Type', 'image/webp');
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    return reply.send(data);
  },
);

app.delete<{ Params: { spaceId: string; emojiId: string } }>(
  '/spaces/:spaceId/emojis/:emojiId',
  async (req, reply) => {
    const userId = extractAuthUserId(req.headers.authorization);
    if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
    const res = store.deletePartyEmoji(req.params.spaceId, req.params.emojiId, userId);
    if (!res.ok) {
      return reply.code(res.status).send({ error: res.error });
    }
    emojiStore.deleteEmojiFile(req.params.spaceId, req.params.emojiId);
    for (const memberId of res.memberIds) {
      sendToUser(memberId, {
        type: 'party.emoji.deleted',
        spaceId: req.params.spaceId,
        emojiId: req.params.emojiId,
      });
    }
    return { ok: true };
  },
);


app.patch<{
  Body: {
    username?: string;
    statusText?: string;
    avatarColor?: string;
    password?: string;
    avatarDataUrl?: string | null;
    anonymousMode?: boolean;
    regenerateAnonymousName?: boolean;
  };
}>('/me/profile', async (req, reply) => {
  const userId = extractAuthUserId(req.headers.authorization);
  if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
  const res = store.updateProfile(userId, req.body ?? {});
  if (!res.ok) return reply.code(400).send({ error: res.error });
  const updatedUser = store.getUserById(userId);
  if (updatedUser) {
    for (const [spId, room] of voiceBySpace.entries()) {
      const vp = room.get(userId);
      if (vp) {
        vp.handle = store.getPublicHandle(updatedUser);
        vp.avatarColor = updatedUser.avatarColor;
        broadcastVoicePeers(spId);
      }
    }
  }
  broadcastStateToUsers(store.getRelatedUserIds(userId));
  const snapshot = store.buildSnapshotForUser(
    userId,
    getOnlineUsers(),
    activeWorktreeByUser,
    watchersByWorktree,
    watcherActivityByUser,
    streamByWorktree,
    isChatFileAlive,
  );
  return { snapshot };
});

app.get<{ Params: { userId: string } }>('/avatars/:userId', async (req, reply) => {
  const file = store.getAvatarFile(req.params.userId);
  if (!file) return reply.code(404).send({ error: 'Not found' });
  return reply
    .header('Content-Type', file.mime)
    .header('Cache-Control', 'public, max-age=86400')
    .send(file.buffer);
});

app.post<{ Body: { handle?: string } }>('/friends/request', async (req, reply) => {
  const userId = extractAuthUserId(req.headers.authorization);
  if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
  const handle = req.body?.handle?.trim();
  if (!handle) return reply.code(400).send({ error: 'Укажи тег друга (например alex#4821)' });

  const res = store.sendFriendRequest(userId, handle);
  if (!res.ok) return reply.code(400).send({ error: res.error });

  const targets = [userId];
  if (res.targetUserId) targets.push(res.targetUserId);
  broadcastStateToUsers(targets);
  return { ok: true };
});

app.post<{ Body: { requestId?: string; action?: 'accept' | 'decline' } }>(
  '/friends/respond',
  async (req, reply) => {
    const userId = extractAuthUserId(req.headers.authorization);
    if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
    const { requestId, action } = req.body ?? {};
    if (!requestId || (action !== 'accept' && action !== 'decline')) {
      return reply.code(400).send({ error: 'Invalid request' });
    }
    const res = store.respondFriendRequest(userId, requestId, action);
    if (!res.ok) return reply.code(400).send({ error: res.error });

    const targets = [userId];
    if (res.otherUserId) targets.push(res.otherUserId);
    broadcastStateToUsers(targets);
    return { ok: true };
  },
);

app.post<{ Body: { name?: string } }>('/spaces', async (req, reply) => {
  const userId = extractAuthUserId(req.headers.authorization);
  if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
  const space = store.createSpace(userId, req.body?.name ?? 'Party Room');
  broadcastStateToUsers([userId]);
  return { space };
});

app.post<{ Body: { inviteCode?: string } }>('/spaces/join', async (req, reply) => {
  const userId = extractAuthUserId(req.headers.authorization);
  if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
  const res = store.joinSpaceByCode(userId, req.body?.inviteCode ?? '');
  if (!res.ok || !res.space) return reply.code(400).send({ error: res.error });
  broadcastStateToUsers(res.space.memberIds);
  return { spaceId: res.space.id };
});

app.post<{ Params: { spaceId: string }; Body: { friendUserId?: string } }>(
  '/spaces/:spaceId/invite',
  async (req, reply) => {
    const userId = extractAuthUserId(req.headers.authorization);
    if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
    const res = store.inviteFriendToSpace(
      userId,
      req.params.spaceId,
      req.body?.friendUserId ?? '',
    );
    if (!res.ok || !res.space) return reply.code(400).send({ error: res.error });
    broadcastStateToUsers(res.space.memberIds);
    return { ok: true };
  },
);

app.delete<{ Params: { spaceId: string } }>('/spaces/:spaceId', async (req, reply) => {
  const userId = extractAuthUserId(req.headers.authorization);
  if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
  const res = store.deleteSpace(userId, req.params.spaceId);
  if (!res.ok) return reply.code(400).send({ error: res.error });
  partyFileStore.deleteSpaceFiles(req.params.spaceId);
  emojiStore.deleteSpaceEmojis(req.params.spaceId);
  voiceBySpace.delete(req.params.spaceId);
  pruneLiveState();
  broadcastStateToUsers(res.affectedUserIds ?? [userId]);
  return { ok: true };
});

app.post<{ Params: { spaceId: string } }>('/spaces/:spaceId/leave', async (req, reply) => {
  const userId = extractAuthUserId(req.headers.authorization);
  if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
  const res = store.leaveSpace(userId, req.params.spaceId);
  if (!res.ok) return reply.code(400).send({ error: res.error });
  const watched = activeWorktreeByUser.get(userId);
  if (watched && store.getWorktreeById(watched)?.spaceId === req.params.spaceId) setUserWatching(userId, null);
  const room = voiceBySpace.get(req.params.spaceId);
  if (room?.delete(userId)) {
    if (!room.size) voiceBySpace.delete(req.params.spaceId);
    broadcastVoicePeers(req.params.spaceId);
  }
  pruneLiveState();
  broadcastStateToUsers(res.affectedUserIds ?? [userId]);
  return { ok: true };
});

app.get<{ Querystring: { token?: string } }>('/ws', { websocket: true }, (socket, req) => {
  if (shuttingDown || restart.paused) return closeForRestart(socket);
  const token = req.query?.token;
  const userId = extractAuthUserId(req.headers.authorization) ??
    (typeof token === 'string' ? verifyToken(token) : null);
  if (!userId || !store.getUserById(userId)) {
    socket.send(JSON.stringify({ type: 'error', message: 'Unauthorized' }));
    socket.close();
    return;
  }

  restart.cancel();
  if (!socketsByUser.has(userId)) {
    socketsByUser.set(userId, new Set());
  }
  socketsByUser.get(userId)!.add(socket);
  const redactor = new AgentEventRedactor();
  broadcastStateToUsers(store.getRelatedUserIds(userId));

  socket.on('message', (raw) => {
    if (shuttingDown) return;
    let msg: PartyWsClientMsg;
    try {
      const parsed = parseClientMessage(JSON.parse(raw.toString()));
      if (!parsed) return;
      msg = parsed;
    } catch {
      return;
    }

    if (msg.type === 'ping') {
      socket.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      return;
    }
    if (msg.type === 'relay.restart.vote') {
      restart.vote(socket, msg.requestId, msg.agree);
      return;
    }
    if (restart.paused) {
      socket.send(JSON.stringify({ type: 'error', message: 'Relay restarting' }));
      return;
    }
    if (msg.type === 'party.chat' || msg.type === 'side.comment' || msg.type === 'review.sync' || msg.type === 'agent.event' ||
        (msg.type === 'agent.draft' && msg.text) || msg.type === 'exec.request' ||
        msg.type === 'rpc.request' || msg.type === 'tunnel.http.req' || msg.type === 'voice.join' ||
        msg.type === 'stream.status' || msg.type === 'canvas.stroke' || msg.type === 'canvas.pin.add' ||
        msg.type === 'prediction.create' || msg.type === 'prediction.bet' ||
        msg.type === 'prediction.lock' || msg.type === 'prediction.resolve' || msg.type === 'prediction.cancel' ||
        msg.type === 'bingo.new' || msg.type === 'bingo.toggle' || msg.type === 'bingo.edit' ||
        msg.type === 'prompt.suggest' || msg.type === 'prompt.suggest.dismiss' || msg.type === 'prompt.suggest.pause' ||
        msg.type === 'question.vote' ||
        msg.type === 'challenge.optin' || msg.type === 'challenge.spin' || msg.type === 'challenge.respond' ||
        msg.type === 'challenge.item.add' || msg.type === 'challenge.item.remove' ||
        msg.type === 'soundboard.play') {
      restart.cancel();
    }

    if (msg.type === 'worktree.publish') {
      const space = store.publishWorktrees(userId, msg.spaceId, msg.worktrees, socket);
      for (const id of streamByWorktree.keys()) {
        if (!store.isPublished(id) || store.getWorktreeById(id)?.visibility !== 'party') {
          streamByWorktree.delete(id);
        }
      }
      pruneLiveState();
      if (space) broadcastStateToUsers(store.getRelatedUserIds(userId));
      return;
    }

    if (msg.type === 'worktree.watch') {
      if (msg.worktreeId) {
        const wt = store.getWorktreeById(msg.worktreeId);
        if (wt) {
          const space = store.getSpaceById(wt.spaceId);
          if (space && space.memberIds.includes(userId)) {
            const changed = setUserWatching(userId, msg.worktreeId, msg.activity ?? 'chat');
            if (changed) {
              const terminal = wt.visibility === 'party' ? terminalByWorktree.get(wt.id) : undefined;
              const tuiTerminal = wt.visibility === 'party' ? tuiTerminalByWorktree.get(wt.id) : undefined;
              sendToUser(userId, {
                type: 'worktree.history',
                worktreeId: wt.id,
                events: wt.visibility === 'party' ? wt.cachedEvents : [],
                comments: store.getSideComments(wt.id, userId),
                strokes: canvasStrokesByWorktree.get(wt.id) ?? [],
                pins: canvasPinsByWorktree.get(wt.id) ?? [],
                terminal: serializeTerminalSnapshot(terminal),
                tuiTerminal: serializeTerminalSnapshot(tuiTerminal),
              });
              // Notify owner when a friend enters their worktree
              if (wt.ownerId !== userId) {
                const watcherStored = store.getUserById(userId);
                if (watcherStored) {
                  sendToUser(wt.ownerId, {
                    type: 'watcher.joined',
                    worktreeId: wt.id,
                    worktreeName: wt.name,
                    watcher: store.toPublicUser(
                      watcherStored,
                      getOnlineUsers(),
                      activeWorktreeByUser,
                    ),
                  });
                }
              }
            }
            broadcastStateToUsers(space.memberIds);
          }
        }
      } else {
        setUserWatching(userId, null);
        broadcastStateToUsers(store.getRelatedUserIds(userId));
      }
      return;
    }

    if (msg.type === 'agent.history') {
      const wt = store.getWorktreeById(msg.worktreeId);
      if (!wt || wt.visibility !== 'party' || !store.getSpaceById(wt.spaceId)?.memberIds.includes(userId)) return;
      const history: PartyWsServerMsg = { type: 'agent.history', worktreeId: wt.id, events: wt.cachedEvents };
      socket.send(JSON.stringify(history));
      return;
    }

    if (msg.type === 'agent.event' || msg.type === 'agent.draft') {
      const source = store.findPublication(userId, msg.spaceId, msg.localWorktreeId);
      if (!source || source.visibility !== 'party' || store.publisher(source.id) !== socket) return;
      const space = store.getSpaceById(source.spaceId);
      if (!space?.memberIds.includes(userId)) return;

      let outgoing: PartyWsServerMsg;
      let sync = false;
      if (msg.type === 'agent.draft') {
        // Drafts (including empty clears) are live only; never cache or replay them.
        if (msg.text) draftingUntil.set(socket, Date.now() + 12_000);
        else draftingUntil.delete(socket);
        outgoing = {
          type: 'agent.draft', worktreeId: source.id, thread: msg.thread,
          text: redactDraft(msg.text),
        };
      } else {
        const event = redactor.redact(msg.event, source.id);
        const before = cachedThreads(source.cachedEvents);
        const prevActivity = source.lastActivityByMode?.[msg.sourceMode ?? 'chat'] ?? 0;
        const wt = store.recordAgentEvent(
          userId,
          msg.spaceId,
          msg.localWorktreeId,
          event,
          msg.sourceMode ?? 'chat',
        );
        if (!wt) return;
        outgoing = { type: 'agent.event', worktreeId: wt.id, event };
        const after = cachedThreads(wt.cachedEvents);
        const nextActivity = wt.lastActivityByMode?.[msg.sourceMode ?? 'chat'] ?? 0;
        const activityUpdated =
          nextActivity > prevActivity &&
          (event.type === 'user_message' || (event.type === 'assistant_text' && Boolean(event.done)));
        sync = event.type === 'status' || activityUpdated || before.length !== after.length ||
          before.some((t, i) => t.id !== after[i]?.id || t.agentType !== after[i]?.agentType);
        predictions.observeAgentEvent(source.spaceId, wt.id, wt.visibility, event);
        bingo.observeAgentEvent(source.spaceId, wt.id, wt.visibility, event);
        if (event.type === 'question_resolved') {
          backseat.clearQuestionVotes(wt.id, event.requestId);
        }
      }
      for (const memberId of space.memberIds) {
        if (memberId !== userId) sendToUser(memberId, outgoing);
      }
      if (sync) broadcastStateToUsers(space.memberIds);
      return;
    }

    if (msg.type === 'diff.update') {
      const source = store.findPublication(userId, msg.spaceId, msg.localWorktreeId);
      if (!source || store.publisher(source.id) !== socket) return;
      const wt = store.updateDiffSummary(userId, msg.spaceId, msg.localWorktreeId, msg.diffSummary);
      if (!wt) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space) return;
      for (const memberId of space.memberIds) {
        if (memberId === userId) continue;
        sendToUser(memberId, {
          type: 'diff.update',
          worktreeId: wt.id,
          diffSummary: msg.diffSummary,
        });
      }
      predictions.observeDiffUpdate(wt.spaceId, wt.id, msg.diffSummary);
      bingo.observeDiffUpdate(wt.spaceId, msg.diffSummary);
      return;
    }

    if (msg.type === 'pty.state') {
      const source = store.findPublication(userId, msg.spaceId, msg.localWorktreeId);
      if (!source || source.visibility !== 'party' || store.publisher(source.id) !== socket) return;
      const channel = resolveTerminalChannel(msg.channel, msg.sessionId);
      const map = getTerminalMap(channel);
      const existing = map.get(source.id);
      const sameSession = existing?.sessionId === msg.sessionId;
      const agentType = msg.agentType ?? (sameSession ? existing.agentType : undefined);
      const cols = msg.cols ?? (sameSession ? existing.cols : undefined);
      const rows = msg.rows ?? (sameSession ? existing.rows : undefined);
      const seq = msg.seq ?? (sameSession ? existing.seq : undefined);
      const snapshotData =
        msg.data !== undefined ? msg.data.slice(-REMOTE_TERMINAL_BUFFER_LIMIT) : undefined;
      if (msg.active) {
        map.set(source.id, {
          sessionId: msg.sessionId,
          channel,
          agentType,
          active: true,
          exitCode: null,
          ...(cols !== undefined ? { cols } : {}),
          ...(rows !== undefined ? { rows } : {}),
          ...(seq !== undefined ? { seq } : {}),
          data: snapshotData !== undefined ? snapshotData : (sameSession ? existing.data : ''),
          spaceId: source.spaceId,
          ownerId: userId,
        });
      } else {
        if (!existing || !sameSession) return;
        existing.active = false;
        existing.exitCode = msg.exitCode ?? null;
        if (cols !== undefined) existing.cols = cols;
        if (rows !== undefined) existing.rows = rows;
        if (seq !== undefined) existing.seq = seq;
        if (snapshotData !== undefined) existing.data = snapshotData;
      }
      const activity = msg.active
        ? store.recordModeActivity(userId, msg.spaceId, msg.localWorktreeId, channel)
        : null;
      const space = store.getSpaceById(source.spaceId);
      if (!space) return;
      for (const memberId of space.memberIds) {
        if (memberId === userId) continue;
        sendToUser(memberId, {
          type: 'pty.state',
          worktreeId: source.id,
          sessionId: msg.sessionId,
          channel,
          ...(agentType ? { agentType } : {}),
          active: msg.active,
          exitCode: msg.active ? null : (msg.exitCode ?? null),
          ...(cols !== undefined ? { cols } : {}),
          ...(rows !== undefined ? { rows } : {}),
          ...(seq !== undefined ? { seq } : {}),
          ...(snapshotData !== undefined ? { data: snapshotData } : {}),
        });
      }
      if (activity?.leadingChanged) broadcastStateToUsers(space.memberIds);
      return;
    }

    if (msg.type === 'pty.output') {
      const source = store.findPublication(userId, msg.spaceId, msg.localWorktreeId);
      if (!source || source.visibility !== 'party' || store.publisher(source.id) !== socket) return;
      const channel = resolveTerminalChannel(msg.channel, msg.sessionId);
      const map = getTerminalMap(channel);
      const existing = map.get(source.id);
      const state: RemoteTerminalState = existing?.sessionId === msg.sessionId
        ? existing
        : { sessionId: msg.sessionId, channel, active: true, exitCode: null, data: '',
            spaceId: source.spaceId, ownerId: userId };
      state.data = (state.data + msg.data).slice(-REMOTE_TERMINAL_BUFFER_LIMIT);
      if (msg.seq !== undefined) state.seq = msg.seq;
      map.set(source.id, state);
      const activity = store.recordModeActivity(userId, msg.spaceId, msg.localWorktreeId, channel);
      const space = store.getSpaceById(source.spaceId);
      if (!space) return;
      for (const memberId of space.memberIds) {
        if (memberId === userId) continue;
        sendToUser(memberId, {
          type: 'pty.output',
          worktreeId: source.id,
          sessionId: msg.sessionId,
          channel,
          ...(msg.seq !== undefined ? { seq: msg.seq } : {}),
          data: msg.data,
        });
      }
      if (activity?.leadingChanged) broadcastStateToUsers(space.memberIds);
      return;
    }

    if (msg.type === 'party.chat') {
      const chatMsg = store.addPartyChatMessage(
        msg.spaceId,
        userId,
        msg.text,
        undefined,
        cleanupEvictedChatMessage,
      );
      if (!chatMsg) return;
      const space = store.getSpaceById(msg.spaceId);
      if (!space) return;
      const author = store.getUserById(userId);
      for (const memberId of space.memberIds) {
        const viewerAnon = Boolean(store.getUserById(memberId)?.anonymousMode);
        sendToUser(memberId, {
          type: 'party.chat',
          message: {
            ...chatMsg,
            authorHandle: author
              ? store.getPublicHandle(author, viewerAnon)
              : formatDisplayHandle(chatMsg.authorHandle, viewerAnon),
          },
        });
      }
      return;
    }

    if (msg.type === 'prediction.create') {
      const space = store.getSpaceById(msg.spaceId);
      const author = store.getUserById(userId);
      if (!space || !author || !space.memberIds.includes(userId)) return;
      let target:
        | {
            worktreeId: string;
            worktreeName: string;
            ownerId: string;
            visibility: 'party' | 'diff_only' | 'private';
            initialDiffCount: number;
          }
        | undefined;
      if (msg.targetWorktreeId) {
        const wt = store.getWorktreeById(msg.targetWorktreeId);
        if (!wt || wt.spaceId !== space.id || wt.visibility === 'private') {
          socket.send(JSON.stringify({ type: 'error', message: 'Целевой worktree недоступен в этом пространстве.' }));
          return;
        }
        target = {
          worktreeId: wt.id,
          worktreeName: wt.name,
          ownerId: wt.ownerId,
          visibility: wt.visibility,
          initialDiffCount: wt.diffSummary.filter((f) => !f.isSecret).length,
        };
      }
      const res = predictions.create({
        spaceId: space.id,
        creator: {
          id: userId,
          handle: `${author.username}#${author.tag}`,
          avatarColor: author.avatarColor,
        },
        preset: msg.preset,
        question: msg.question,
        optionA: msg.optionA,
        optionB: msg.optionB,
        target,
        lockSeconds: msg.lockSeconds,
      });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
      }
      return;
    }

    if (msg.type === 'prediction.bet') {
      const space = store.getSpaceById(msg.spaceId);
      const author = store.getUserById(userId);
      if (!space || !author || !space.memberIds.includes(userId)) return;
      const res = predictions.bet({
        spaceId: space.id,
        predictionId: msg.predictionId,
        actor: {
          id: userId,
          handle: `${author.username}#${author.tag}`,
          avatarColor: author.avatarColor,
        },
        outcome: msg.outcome,
        amount: msg.amount,
      });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
      }
      return;
    }

    if (msg.type === 'prediction.lock') {
      const space = store.getSpaceById(msg.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      const res = predictions.lock({
        spaceId: space.id,
        predictionId: msg.predictionId,
        actorUserId: userId,
        spaceOwnerId: space.ownerId,
      });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
      }
      return;
    }

    if (msg.type === 'prediction.resolve') {
      const space = store.getSpaceById(msg.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      const res = predictions.resolve({
        spaceId: space.id,
        predictionId: msg.predictionId,
        actorUserId: userId,
        spaceOwnerId: space.ownerId,
        winningOutcome: msg.winningOutcome,
      });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
      }
      return;
    }

    if (msg.type === 'prediction.cancel') {
      const space = store.getSpaceById(msg.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      const res = predictions.cancel({
        spaceId: space.id,
        predictionId: msg.predictionId,
        actorUserId: userId,
        spaceOwnerId: space.ownerId,
      });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
      }
      return;
    }

    if (msg.type === 'bingo.new') {
      const space = store.getSpaceById(msg.spaceId);
      const author = store.getUserById(userId);
      if (!space || !author || !space.memberIds.includes(userId)) return;
      const res = bingo.createNew(space.id, `${author.username}#${author.tag}`);
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
      }
      return;
    }

    if (msg.type === 'bingo.toggle') {
      const space = store.getSpaceById(msg.spaceId);
      const author = store.getUserById(userId);
      if (!space || !author || !space.memberIds.includes(userId)) return;
      const res = bingo.toggleCell({
        spaceId: space.id,
        cardId: msg.cardId,
        cellIndex: msg.cellIndex,
        actor: {
          id: userId,
          handle: `${author.username}#${author.tag}`,
          avatarColor: author.avatarColor,
        },
      });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
      }
      return;
    }

    if (msg.type === 'bingo.edit') {
      const space = store.getSpaceById(msg.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      const res = bingo.editCell({
        spaceId: space.id,
        cardId: msg.cardId,
        cellIndex: msg.cellIndex,
        text: msg.text,
      });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
      }
      return;
    }

    if (msg.type === 'prompt.suggest') {
      const wt = store.getWorktreeById(msg.worktreeId);
      const author = store.getUserById(userId);
      if (!wt || !author) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      if (wt.ownerId === userId) return;
      const res = backseat.suggest({
        worktreeId: wt.id,
        visibility: wt.visibility,
        author: {
          id: userId,
          handle: `${author.username}#${author.tag}`,
          avatarColor: author.avatarColor,
        },
        text: msg.text,
      });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
        return;
      }
      for (const memberId of space.memberIds) {
        sendToUser(memberId, {
          type: 'prompt.suggestions',
          worktreeId: wt.id,
          suggestions: res.data,
        });
      }
      return;
    }

    if (msg.type === 'prompt.suggest.dismiss') {
      const wt = store.getWorktreeById(msg.worktreeId);
      if (!wt) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      const res = backseat.dismiss({
        worktreeId: wt.id,
        suggestionId: msg.suggestionId,
        actorUserId: userId,
        worktreeOwnerId: wt.ownerId,
      });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
        return;
      }
      for (const memberId of space.memberIds) {
        sendToUser(memberId, {
          type: 'prompt.suggestions',
          worktreeId: wt.id,
          suggestions: res.data,
        });
      }
      return;
    }

    if (msg.type === 'prompt.suggest.pause') {
      const wt = store.getWorktreeById(msg.worktreeId);
      if (!wt) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      const res = backseat.setSuggestionsPaused({
        worktreeId: wt.id,
        paused: msg.paused,
        actorUserId: userId,
        worktreeOwnerId: wt.ownerId,
      });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
        return;
      }
      for (const memberId of space.memberIds) {
        sendToUser(memberId, {
          type: 'prompt.suggestions.paused',
          worktreeId: wt.id,
          paused: res.data,
        });
      }
      return;
    }

    if (msg.type === 'question.vote') {
      const wt = store.getWorktreeById(msg.worktreeId);
      const author = store.getUserById(userId);
      if (!wt || !author) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      const res = backseat.vote({
        worktreeId: wt.id,
        visibility: wt.visibility,
        requestId: msg.requestId,
        fieldKey: msg.fieldKey,
        optionValue: msg.optionValue,
        multiple: msg.multiple,
        actor: {
          id: userId,
          handle: `${author.username}#${author.tag}`,
          avatarColor: author.avatarColor,
        },
      });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
        return;
      }
      for (const memberId of space.memberIds) {
        sendToUser(memberId, {
          type: 'question.votes',
          worktreeId: wt.id,
          requestId: msg.requestId,
          votes: res.data,
        });
      }
      return;
    }

    if (msg.type === 'challenge.optin') {
      const wt = store.getWorktreeById(msg.worktreeId);
      if (!wt) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      const res = backseat.setChallengeOptIn({
        spaceId: space.id,
        worktreeId: wt.id,
        visibility: wt.visibility,
        enabled: msg.enabled,
        actorUserId: userId,
        worktreeOwnerId: wt.ownerId,
      });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
      }
      return;
    }

    if (msg.type === 'challenge.spin') {
      const space = store.getSpaceById(msg.spaceId);
      const wt = store.getWorktreeById(msg.worktreeId);
      const author = store.getUserById(userId);
      if (!space || !wt || !author || !space.memberIds.includes(userId) || wt.spaceId !== space.id) return;
      const res = backseat.spinChallenge({
        spaceId: space.id,
        worktreeId: wt.id,
        worktreeName: wt.name,
        worktreeOwnerId: wt.ownerId,
        visibility: wt.visibility,
        actor: {
          id: userId,
          handle: `${author.username}#${author.tag}`,
          avatarColor: author.avatarColor,
        },
      });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
      }
      return;
    }

    if (msg.type === 'challenge.respond') {
      const space = store.getSpaceById(msg.spaceId);
      const author = store.getUserById(userId);
      if (!space || !author || !space.memberIds.includes(userId)) return;
      const res = backseat.respondChallenge({
        spaceId: space.id,
        worktreeId: msg.worktreeId,
        challengeId: msg.challengeId,
        action: msg.action,
        actorUserId: userId,
        actorHandle: `${author.username}#${author.tag}`,
      });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
      }
      return;
    }

    if (msg.type === 'challenge.item.add') {
      const space = store.getSpaceById(msg.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      const res = backseat.addChallengeItem({ spaceId: space.id, text: msg.text });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
      }
      return;
    }

    if (msg.type === 'challenge.item.remove') {
      const space = store.getSpaceById(msg.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      const res = backseat.removeChallengeItem({ spaceId: space.id, itemId: msg.itemId });
      if (!res.ok) {
        socket.send(JSON.stringify({ type: 'error', message: res.error }));
      }
      return;
    }

    if (msg.type === 'side.comment') {
      const comment = store.addSideComment(
        userId,
        msg.worktreeId,
        msg.anchorType,
        msg.anchorId,
        msg.text,
        msg.emoji,
      );
      if (!comment) return;
      const wt = store.getWorktreeById(msg.worktreeId);
      if (!wt) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space) return;
      for (const memberId of space.memberIds) {
        sendToUser(memberId, { type: 'side.comment', comment });
      }
      return;
    }

    if (msg.type === 'review.sync') {
      const source = store.findPublication(userId, msg.spaceId, msg.localWorktreeId);
      if (!source || source.visibility === 'private' || store.publisher(source.id) !== socket) {
        return;
      }
      const space = store.getSpaceById(source.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      const created = store.replaceReviewComments(userId, source.id, msg.comments);
      if (!created) return;
      const author = store.getUserById(userId);
      for (const memberId of space.memberIds) {
        const viewerAnon = Boolean(store.getUserById(memberId)?.anonymousMode);
        const commentsForViewer = created.map((c) => ({
          ...c,
          authorHandle: author
            ? store.getPublicHandle(author, viewerAnon)
            : formatDisplayHandle(c.authorHandle, viewerAnon),
        }));
        sendToUser(memberId, {
          type: 'review.comments',
          worktreeId: source.id,
          comments: commentsForViewer,
        });
      }
      return;
    }

    if (msg.type === 'canvas.stroke') {
      const wt = store.getWorktreeById(msg.stroke.worktreeId);
      const author = store.getUserById(userId);
      if (!wt || !author) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;

      const fullStroke: CanvasStroke = {
        ...msg.stroke,
        authorId: userId,
        authorHandle: `${author.username}#${author.tag}`,
      };
      if (fullStroke.mode === 'pen') {
        const list = canvasStrokesByWorktree.get(wt.id) ?? [];
        list.push(fullStroke);
        if (list.length > 60) list.splice(0, list.length - 60);
        canvasStrokesByWorktree.set(wt.id, list);
      }
      for (const memberId of space.memberIds) {
        if (memberId === userId) continue;
        sendToUser(memberId, { type: 'canvas.stroke', stroke: fullStroke });
      }
      return;
    }

    if (msg.type === 'canvas.cursor') {
      const wt = store.getWorktreeById(msg.worktreeId);
      const author = store.getUserById(userId);
      if (!wt || !author) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;

      for (const memberId of space.memberIds) {
        if (memberId === userId) continue;
        sendToUser(memberId, {
          type: 'canvas.cursor',
          cursor: {
            worktreeId: wt.id,
            userId,
            handle: `${author.username}#${author.tag}`,
            color: author.avatarColor,
            x: msg.x,
            y: msg.y,
            ts: Date.now(),
          },
        });
      }
      return;
    }

    if (msg.type === 'canvas.clear') {
      const wt = store.getWorktreeById(msg.worktreeId);
      if (!wt) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      canvasStrokesByWorktree.delete(wt.id);
      for (const memberId of space.memberIds) {
        sendToUser(memberId, { type: 'canvas.clear', worktreeId: wt.id });
      }
      return;
    }

    if (msg.type === 'canvas.pin.add') {
      const wt = store.getWorktreeById(msg.worktreeId);
      const author = store.getUserById(userId);
      if (!wt || !author || !msg.text.trim()) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;

      const pin: CanvasPin = {
        id: msg.id,
        worktreeId: wt.id,
        authorId: userId,
        authorHandle: `${author.username}#${author.tag}`,
        authorColor: author.avatarColor,
        x: msg.x,
        y: msg.y,
        text: msg.text.trim().slice(0, 800),
        createdAt: Date.now(),
      };
      const list = canvasPinsByWorktree.get(wt.id) ?? [];
      list.push(pin);
      if (list.length > 50) list.splice(0, list.length - 50);
      canvasPinsByWorktree.set(wt.id, list);

      for (const memberId of space.memberIds) {
        if (memberId === userId) continue;
        sendToUser(memberId, { type: 'canvas.pin.add', pin });
      }
      return;
    }

    if (msg.type === 'canvas.pin.delete') {
      const wt = store.getWorktreeById(msg.worktreeId);
      if (!wt) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;

      const list = (canvasPinsByWorktree.get(wt.id) ?? []).filter((p) => p.id !== msg.pinId);
      canvasPinsByWorktree.set(wt.id, list);

      for (const memberId of space.memberIds) {
        if (memberId === userId) continue;
        sendToUser(memberId, { type: 'canvas.pin.delete', worktreeId: wt.id, pinId: msg.pinId });
      }
      return;
    }

    if (msg.type === 'tunnel.http.req') {
      const wt = store.getWorktreeById(msg.targetWorktreeId);
      if (!wt || wt.visibility !== 'party' || !store.isPublished(wt.id)) {
        sendToUser(userId, {
          type: 'tunnel.http.res',
          reqId: msg.reqId,
          status: 502,
          headers: { 'content-type': 'text/plain' },
          bodyBase64: Buffer.from('Target worktree is offline').toString('base64'),
          error: 'Target worktree is offline',
        });
        return;
      }
      const space = store.getSpaceById(wt.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      const portAllowed = (wt.sharedPorts ?? []).some((p) => p.port === msg.port);
      if (!portAllowed) {
        sendToUser(userId, {
          type: 'tunnel.http.res',
          reqId: msg.reqId,
          status: 403,
          headers: { 'content-type': 'text/plain' },
          bodyBase64: Buffer.from('Port is not shared by owner').toString('base64'),
          error: 'Port not shared',
        });
        return;
      }
      routeRequest(socket, userId, wt.id, {
        type: 'tunnel.http.req',
        reqId: msg.reqId,
        requesterUserId: userId,
        localWorktreeId: wt.localId,
        port: msg.port,
        method: msg.method,
        path: msg.path,
        headers: msg.headers,
        bodyBase64: msg.bodyBase64,
      });
      return;
    }

    if (msg.type === 'tunnel.http.res' || msg.type === 'rpc.response') {
      routeReply(socket, msg);
      return;
    }

    if (msg.type === 'exec.request') {
      const wt = store.getWorktreeById(msg.targetWorktreeId);
      const requester = store.getUserById(userId);
      if (!wt || !requester || wt.visibility !== 'party' || !store.isPublished(wt.id)) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      if (!(wt.whitelistedScripts ?? []).includes(msg.scriptName)) return;

      const execId = `exec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      if (activeExec.size >= 4096) return;
      activeExec.set(execId, {
        owner: store.publisher(wt.id) as WebSocket, worktreeId: wt.id, requester: userId, script: msg.scriptName,
      });
      sendToPublisher(wt.id, {
        type: 'exec.request',
        request: {
          execId,
          worktreeId: wt.id,
          localWorktreeId: wt.localId,
          requesterUserId: userId,
          requesterHandle: `${requester.username}#${requester.tag}`,
          scriptName: msg.scriptName,
          createdAt: Date.now(),
        },
      });
      return;
    }

    if (msg.type === 'exec.decision' || msg.type === 'exec.output') {
      const wt = store.getWorktreeById(msg.worktreeId);
      if (!wt || wt.visibility !== 'party' || store.publisher(wt.id) !== socket ||
          !store.getSpaceById(wt.spaceId)?.memberIds.includes(msg.requesterUserId)) return;
      const request = activeExec.get(msg.execId);
      if (!request || request.owner !== socket || request.worktreeId !== wt.id ||
          request.requester !== msg.requesterUserId) return;
      if (msg.type === 'exec.decision' ? !msg.approved : msg.done) activeExec.delete(msg.execId);
    }
    if (msg.type === 'exec.decision') {
      sendToUser(msg.requesterUserId, {
        type: 'exec.decision',
        execId: msg.execId,
        worktreeId: msg.worktreeId,
        approved: msg.approved,
      });
      return;
    }

    if (msg.type === 'exec.output') {
      sendToUser(msg.requesterUserId, {
        type: 'exec.output',
        execId: msg.execId,
        worktreeId: msg.worktreeId,
        chunk: msg.chunk,
        done: msg.done,
        exitCode: msg.exitCode,
      });
      return;
    }

    if (msg.type === 'voice.join') {
      const space = store.getSpaceById(msg.spaceId);
      const user = store.getUserById(userId);
      if (!space || !user || !space.memberIds.includes(userId)) return;
      removeUserFromAllVoiceRooms(userId);
      if (!voiceBySpace.has(space.id)) {
        voiceBySpace.set(space.id, new Map());
      }
      const serverMuted = store.isVoiceServerMuted(space.id, userId);
      voiceBySpace.get(space.id)!.set(userId, {
        userId,
        handle: store.getPublicHandle(user),
        avatarColor: user.avatarColor,
        muted: Boolean(msg.muted) || serverMuted,
        serverMuted,
      });
      broadcastVoicePeers(space.id);
      return;
    }

    if (msg.type === 'voice.leave') {
      const room = voiceBySpace.get(msg.spaceId);
      if (room?.delete(userId)) {
        if (room.size === 0) voiceBySpace.delete(msg.spaceId);
        broadcastVoicePeers(msg.spaceId);
      }
      return;
    }

    if (msg.type === 'voice.mute') {
      const p = voiceBySpace.get(msg.spaceId)?.get(userId);
      if (p) {
        const serverMuted = store.isVoiceServerMuted(msg.spaceId, userId);
        if (serverMuted && !msg.muted) {
          p.muted = true;
          p.serverMuted = true;
          broadcastVoicePeers(msg.spaceId);
          socket.send(JSON.stringify({ type: 'error', message: 'Микрофон отключён модератором' }));
          return;
        }
        p.muted = msg.muted || serverMuted;
        p.serverMuted = serverMuted;
        broadcastVoicePeers(msg.spaceId);
      }
      return;
    }

    if (msg.type === 'voice.serverMute') {
      const actor = store.getUserById(userId);
      if (!actor) return;
      const res = store.setVoiceServerMuted(userId, msg.spaceId, msg.targetUserId, msg.muted);
      if (!res.ok || !res.space) {
        socket.send(JSON.stringify({ type: 'error', message: res.error ?? 'Недостаточно прав' }));
        return;
      }
      const p = voiceBySpace.get(msg.spaceId)?.get(msg.targetUserId);
      if (p) {
        p.serverMuted = msg.muted;
        if (msg.muted) {
          p.muted = true;
        }
        broadcastVoicePeers(msg.spaceId);
      }
      sendToUser(msg.targetUserId, {
        type: 'voice.serverMuted',
        spaceId: msg.spaceId,
        muted: msg.muted,
        byHandle: `${actor.username}#${actor.tag}`,
      });
      broadcastStateToUsers(res.space.memberIds);
      return;
    }

    if (msg.type === 'voice.kick') {
      const space = store.getSpaceById(msg.spaceId);
      const actor = store.getUserById(userId);
      if (
        !space ||
        !actor ||
        !space.memberIds.includes(userId) ||
        userId === msg.targetUserId ||
        !space.memberIds.includes(msg.targetUserId)
      ) {
        return;
      }
      const actorRole = store.getMemberRole(space.id, userId);
      const targetRole = store.getMemberRole(space.id, msg.targetUserId);
      if (!canModerateVoice(actorRole, targetRole)) {
        socket.send(
          JSON.stringify({
            type: 'error',
            message: 'Недостаточно прав для кика из голосового канала',
          }),
        );
        return;
      }
      const room = voiceBySpace.get(space.id);
      if (room?.delete(msg.targetUserId)) {
        if (room.size === 0) voiceBySpace.delete(space.id);
        broadcastVoicePeers(space.id);
        sendToUser(msg.targetUserId, {
          type: 'voice.kicked',
          spaceId: space.id,
          byHandle: `${actor.username}#${actor.tag}`,
        });
      }
      return;
    }

    if (msg.type === 'space.setRole') {
      const res = store.setMemberRole(userId, msg.spaceId, msg.targetUserId, msg.role);
      if (!res.ok || !res.space) {
        socket.send(JSON.stringify({ type: 'error', message: res.error ?? 'Недостаточно прав' }));
        return;
      }
      broadcastStateToUsers(res.space.memberIds);
      return;
    }

    if (msg.type === 'space.kick') {
      const actor = store.getUserById(userId);
      if (!actor) return;
      const res = store.kickMemberFromSpace(userId, msg.spaceId, msg.targetUserId);
      if (!res.ok || !res.affectedUserIds) {
        socket.send(JSON.stringify({ type: 'error', message: res.error ?? 'Недостаточно прав' }));
        return;
      }
      const watched = activeWorktreeByUser.get(msg.targetUserId);
      if (watched && store.getWorktreeById(watched)?.spaceId === msg.spaceId) {
        setUserWatching(msg.targetUserId, null);
      }
      const room = voiceBySpace.get(msg.spaceId);
      if (room?.delete(msg.targetUserId)) {
        if (room.size === 0) voiceBySpace.delete(msg.spaceId);
        broadcastVoicePeers(msg.spaceId);
      }
      pruneLiveState();
      sendToUser(msg.targetUserId, {
        type: 'space.kicked',
        spaceId: msg.spaceId,
        spaceName: res.spaceName ?? 'пространство',
        byHandle: `${actor.username}#${actor.tag}`,
      });
      broadcastStateToUsers(res.affectedUserIds);
      return;
    }

    if (msg.type === 'voice.signal') {
      const room = voiceBySpace.get(msg.spaceId);
      if (!room?.has(userId) || !room.has(msg.targetUserId)) return;
      const space = store.getSpaceById(msg.spaceId);
      if (!space || !space.memberIds.includes(userId) || !space.memberIds.includes(msg.targetUserId)) {
        return;
      }
      sendToUser(msg.targetUserId, {
        type: 'voice.signal',
        spaceId: msg.spaceId,
        fromUserId: userId,
        signalType: msg.signalType,
        payload: msg.payload,
      });
      return;
    }

    if (msg.type === 'soundboard.play') {
      const space = store.getSpaceById(msg.spaceId);
      const author = store.getUserById(userId);
      if (!space || !author || !space.memberIds.includes(userId)) return;
      const now = Date.now();
      const rate = soundboardLimiter.tryConsume(space.id, userId, now);
      if (!rate.ok) {
        socket.send(JSON.stringify({ type: 'error', message: rate.error }));
        return;
      }
      for (const memberId of space.memberIds) {
        const viewerAnon = Boolean(store.getUserById(memberId)?.anonymousMode);
        sendToUser(memberId, {
          type: 'soundboard.played',
          event: {
            spaceId: space.id,
            soundId: msg.soundId,
            senderId: author.id,
            senderHandle: store.getPublicHandle(author, viewerAnon),
            avatarColor: author.avatarColor,
            playedAt: now,
          },
        });
      }
      return;
    }

    if (msg.type === 'stream.status') {
      const wt = store.findPublication(userId, msg.spaceId, msg.localWorktreeId);
      if (!wt || wt.visibility !== 'party' || store.publisher(wt.id) !== socket) return;
      const globalId = wt.id;
      if (msg.streamInfo && msg.streamInfo.active) {
        streamByWorktree.set(globalId, msg.streamInfo);
      } else {
        streamByWorktree.delete(globalId);
      }
      const space = store.getSpaceById(wt.spaceId);
      if (space) broadcastStateToUsers(space.memberIds);
      return;
    }

    if (msg.type === 'stream.watch') {
      const wt = store.getWorktreeById(msg.targetWorktreeId);
      if (!wt || wt.visibility !== 'party' || !streamByWorktree.has(wt.id)) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space || !space.memberIds.includes(userId)) return;
      sendToPublisher(wt.id, {
        type: 'stream.watch',
        worktreeId: wt.id,
        localWorktreeId: wt.localId,
        watcherUserId: userId,
      });
      return;
    }

    if (msg.type === 'stream.unwatch') {
      const wt = store.getWorktreeById(msg.targetWorktreeId);
      if (!wt || !store.getSpaceById(wt.spaceId)?.memberIds.includes(userId)) return;
      sendToPublisher(wt.id, {
        type: 'stream.unwatch',
        worktreeId: wt.id,
        watcherUserId: userId,
      });
      return;
    }

    if (msg.type === 'stream.signal') {
      const wt = store.getWorktreeById(msg.worktreeId);
      if (!wt || !streamByWorktree.has(wt.id) || wt.visibility !== 'party') return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space?.memberIds.includes(userId) || !space.memberIds.includes(msg.targetUserId) ||
          (wt.ownerId !== userId && wt.ownerId !== msg.targetUserId)) return;
      sendToUser(msg.targetUserId, {
        type: 'stream.signal',
        fromUserId: userId,
        worktreeId: msg.worktreeId,
        signalType: msg.signalType,
        payload: msg.payload,
      });
      return;
    }

    if (msg.type === 'rpc.request') {
      const wt = store.getWorktreeById(msg.targetWorktreeId);
      if (!wt || wt.visibility === 'private' ||
          (wt.visibility === 'diff_only' && msg.method !== 'git.fileDiff')) {
        sendToUser(userId, {
          type: 'rpc.response',
          reqId: msg.reqId,
          ok: false,
          error: 'Worktree недоступен',
        });
        return;
      }
      const space = store.getSpaceById(wt.spaceId);
      if (!space || !space.memberIds.includes(userId)) {
        sendToUser(userId, {
          type: 'rpc.response',
          reqId: msg.reqId,
          ok: false,
          error: 'Нет доступа к пространству',
        });
        return;
      }
      if (!store.isPublished(wt.id)) {
        sendToUser(userId, {
          type: 'rpc.response',
          reqId: msg.reqId,
          ok: false,
          error: 'Владелец worktree сейчас офлайн',
        });
        return;
      }
      routeRequest(socket, userId, wt.id, {
        type: 'rpc.request',
        reqId: msg.reqId,
        requesterUserId: userId,
        localWorktreeId: wt.localId,
        method: msg.method,
        params: msg.params,
      });
      return;
    }
  });

  socket.on('close', () => {
    restart.cancel();
    draftingUntil.delete(socket);
    for (const [id, route] of routes) {
      if (route.requester === socket || store.publisher(route.worktreeId) === socket) dropRoute(id);
    }
    store.unpublish(socket);
    pruneLiveState();
    const set = socketsByUser.get(userId);
    if (set) {
      set.delete(socket);
      if (set.size === 0) {
        socketsByUser.delete(userId);
        setUserWatching(userId, null);
        removeUserFromAllVoiceRooms(userId);
        for (const key of Array.from(streamByWorktree.keys())) {
          if (key.startsWith(`wt:${userId}:`)) {
            streamByWorktree.delete(key);
          }
        }
      }
    }
    broadcastStateToUsers(store.getRelatedUserIds(userId));
  });
});

let latestDesktopRelease: { version: string; tag: string; ts: number } | null = null;
let releaseWatchTimer: NodeJS.Timeout | undefined;

function broadcastDesktopRelease(release: { version: string; tag: string; ts: number }): void {
  if (shuttingDown) return;
  const raw = JSON.stringify({ type: 'desktop.release', ...release } satisfies PartyWsServerMsg);
  for (const sockets of socketsByUser.values()) {
    for (const ws of sockets) {
      if (ws.readyState === 1) ws.send(raw);
    }
  }
}

function startDesktopReleaseWatcher(): void {
  if (process.env.PARTYVIBE_DISABLE_RELEASE_WATCH === '1' || process.env.NODE_ENV === 'test') return;
  let etag: string | undefined;
  const poll = async () => {
    if (shuttingDown) return;
    try {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'PartyVibeIDE-Relay',
      };
      if (etag) headers['If-None-Match'] = etag;
      const res = await fetch('https://api.github.com/repos/fenazemax/partyVibeIDE/releases/latest', {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 304 || res.status !== 200) return;
      etag = res.headers.get('etag') ?? etag;
      const data = (await res.json()) as {
        draft?: boolean;
        prerelease?: boolean;
        tag_name?: string;
        assets?: Array<{ name?: string; state?: string; size?: number }>;
      };
      if (data.draft !== false || data.prerelease !== false || typeof data.tag_name !== 'string') return;
      const match = /^v(\d+\.\d+\.\d+)$/.exec(data.tag_name);
      if (!match) return;
      const version = match[1];
      const tag = data.tag_name;
      if (latestDesktopRelease?.version === version) return;
      latestDesktopRelease = { version, tag, ts: Date.now() };
      app.log.info({ version, tag }, 'Detected new desktop release; notifying connected clients');
      broadcastDesktopRelease(latestDesktopRelease);
    } catch {
      // Transient GitHub API errors must never affect relay availability.
    }
  };
  void poll();
  releaseWatchTimer = setInterval(() => void poll(), 60_000);
  releaseWatchTimer.unref();
}

function shutdown(signal: NodeJS.Signals | 'approved-update'): void {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(voiceNoteCleanupTimer);
  clearInterval(partyFileCleanupTimer);
  if (releaseWatchTimer) clearInterval(releaseWatchTimer);
  predictions.dispose();
  restart.cancel();
  closeUpdateSocket?.();
  app.log.info({ signal }, 'Draining relay');
  for (const id of routes.keys()) dropRoute(id);

  // Neither deadline keeps a drained process alive. HTTP connection cleanup
  // excludes upgraded sockets, so terminate unresponsive WebSockets separately.
  setTimeout(() => {
    app.log.warn('Closing remaining relay connections after grace period');
    for (const socket of app.websocketServer.clients) socket.terminate();
    app.server.closeAllConnections();
  }, SHUTDOWN_GRACE_MS).unref();
  setTimeout(() => {
    app.log.error('Relay shutdown timed out');
    process.exit(1);
  }, SHUTDOWN_GRACE_MS + 1_000).unref();

  // Fastify rejects new requests and drains already accepted HTTP requests.
  app.close().catch((err) => {
    app.log.error({ err }, 'Failed to close relay');
    process.exitCode = 1;
  });

  // Only WebSocket messages queue saves, and those are now gated. Flush even
  // if a peer stalls the drain; HTTP mutations still save synchronously.
  try {
    store.flushPendingSave();
  } catch (err) {
    app.log.error({ err }, 'Failed to flush queued agent events');
    process.exitCode = 1;
  }
}

const closeUpdateSocket = process.env.PARTYVIBE_UPDATE_SOCKET
  ? await listenForUpdates(process.env.PARTYVIBE_UPDATE_SOCKET, restart, () => shutdown('approved-update'))
  : undefined;
await app.listen({ port: PORT, host: HOST });
startDesktopReleaseWatcher();
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
app.log.info(`PartyVibe Relay Server v0.2 listening on http://${HOST}:${PORT}`);
