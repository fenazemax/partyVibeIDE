import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { join } from 'node:path';
import type { WebSocket } from 'ws';
import type { PartyWsClientMsg, PartyWsServerMsg } from '@partyvibe/shared';
import { PartyServerStore, verifyToken } from './store.js';

const PORT = Number(process.env.PORT ?? 4780);
const HOST = process.env.HOST ?? '0.0.0.0';
const DATA_DIR = process.env.PARTYVIBE_DATA_DIR ?? join(process.cwd(), 'data');

const store = new PartyServerStore(DATA_DIR);

// Live presence & routing maps
const socketsByUser = new Map<string, Set<WebSocket>>();
const activeWorktreeByUser = new Map<string, string | null>();
const watchersByWorktree = new Map<string, Set<string>>();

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
  const online = getOnlineUsers();
  for (const uid of userIds) {
    if (!socketsByUser.has(uid)) continue;
    const snapshot = store.buildSnapshotForUser(
      uid,
      online,
      activeWorktreeByUser,
      watchersByWorktree,
    );
    if (snapshot) {
      sendToUser(uid, { type: 'state.sync', snapshot });
    }
  }
}

function setUserWatching(userId: string, worktreeId: string | null): void {
  const prev = activeWorktreeByUser.get(userId);
  if (prev && watchersByWorktree.has(prev)) {
    watchersByWorktree.get(prev)!.delete(userId);
    if (watchersByWorktree.get(prev)!.size === 0) {
      watchersByWorktree.delete(prev);
    }
  }
  activeWorktreeByUser.set(userId, worktreeId);
  if (worktreeId) {
    if (!watchersByWorktree.has(worktreeId)) {
      watchersByWorktree.set(worktreeId, new Set());
    }
    watchersByWorktree.get(worktreeId)!.add(userId);
  }
}

function extractAuthUserId(authHeader?: string): string | null {
  if (!authHeader?.startsWith('Bearer ')) return null;
  return verifyToken(authHeader.slice(7).trim());
}

const app = Fastify({ logger: true });

await app.register(cors, { origin: true });
await app.register(websocket);

app.get('/health', async () => ({
  status: 'ok',
  service: 'partyvibe-relay',
  onlineUsers: getOnlineUsers().size,
  ts: Date.now(),
}));

app.post<{ Body: { username?: string } }>('/auth/login', async (req, reply) => {
  const username = req.body?.username?.trim();
  if (!username) {
    return reply.code(400).send({ error: 'Укажи никнейм' });
  }
  const { user, token } = store.loginOrRegister(username);
  const snapshot = store.buildSnapshotForUser(
    user.id,
    getOnlineUsers(),
    activeWorktreeByUser,
    watchersByWorktree,
  );
  return { token, snapshot };
});

app.get('/me', async (req, reply) => {
  const userId = extractAuthUserId(req.headers.authorization);
  if (!userId) return reply.code(401).send({ error: 'Unauthorized' });
  const snapshot = store.buildSnapshotForUser(
    userId,
    getOnlineUsers(),
    activeWorktreeByUser,
    watchersByWorktree,
  );
  if (!snapshot) return reply.code(404).send({ error: 'User not found' });
  return { snapshot };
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

app.get<{ Querystring: { token?: string } }>('/ws', { websocket: true }, (socket, req) => {
  const token = req.query?.token;
  const userId = token ? verifyToken(token) : null;
  if (!userId || !store.getUserById(userId)) {
    socket.send(JSON.stringify({ type: 'error', message: 'Unauthorized' }));
    socket.close();
    return;
  }

  if (!socketsByUser.has(userId)) {
    socketsByUser.set(userId, new Set());
  }
  socketsByUser.get(userId)!.add(socket);
  broadcastStateToUsers(store.getRelatedUserIds(userId));

  socket.on('message', (raw) => {
    let msg: PartyWsClientMsg;
    try {
      msg = JSON.parse(raw.toString()) as PartyWsClientMsg;
    } catch {
      return;
    }

    if (msg.type === 'ping') {
      socket.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      return;
    }

    if (msg.type === 'worktree.publish') {
      const space = store.publishWorktrees(userId, msg.spaceId, msg.worktrees);
      if (space) broadcastStateToUsers(space.memberIds);
      return;
    }

    if (msg.type === 'worktree.watch') {
      setUserWatching(userId, msg.worktreeId);
      if (msg.worktreeId) {
        const wt = store.getWorktreeById(msg.worktreeId);
        if (wt) {
          const space = store.getSpaceById(wt.spaceId);
          if (space && space.memberIds.includes(userId)) {
            sendToUser(userId, {
              type: 'worktree.history',
              worktreeId: wt.id,
              events: wt.visibility === 'party' ? wt.cachedEvents : [],
              comments: store.getSideComments(wt.id),
            });
            broadcastStateToUsers(space.memberIds);
          }
        }
      } else {
        broadcastStateToUsers(store.getRelatedUserIds(userId));
      }
      return;
    }

    if (msg.type === 'agent.event') {
      const wt = store.recordAgentEvent(userId, msg.spaceId, msg.localWorktreeId, msg.event);
      if (!wt) return;
      const space = store.getSpaceById(wt.spaceId);
      if (!space) return;
      for (const memberId of space.memberIds) {
        if (memberId === userId) continue;
        sendToUser(memberId, {
          type: 'agent.event',
          worktreeId: wt.id,
          event: msg.event,
        });
      }
      if (msg.event.type === 'status') {
        broadcastStateToUsers(space.memberIds);
      }
      return;
    }

    if (msg.type === 'diff.update') {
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
      return;
    }

    if (msg.type === 'party.chat') {
      const chatMsg = store.addPartyChatMessage(msg.spaceId, userId, msg.text);
      if (!chatMsg) return;
      const space = store.getSpaceById(msg.spaceId);
      if (!space) return;
      for (const memberId of space.memberIds) {
        sendToUser(memberId, { type: 'party.chat', message: chatMsg });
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

    if (msg.type === 'rpc.request') {
      const wt = store.getWorktreeById(msg.targetWorktreeId);
      if (!wt || wt.visibility === 'private') {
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
      if (!getOnlineUsers().has(wt.ownerId)) {
        sendToUser(userId, {
          type: 'rpc.response',
          reqId: msg.reqId,
          ok: false,
          error: 'Владелец worktree сейчас офлайн',
        });
        return;
      }
      sendToUser(wt.ownerId, {
        type: 'rpc.request',
        reqId: msg.reqId,
        requesterUserId: userId,
        localWorktreeId: wt.localId,
        method: msg.method,
        params: msg.params,
      });
      return;
    }

    if (msg.type === 'rpc.response') {
      sendToUser(msg.requesterUserId, {
        type: 'rpc.response',
        reqId: msg.reqId,
        ok: msg.ok,
        data: msg.data,
        error: msg.error,
      });
    }
  });

  socket.on('close', () => {
    const set = socketsByUser.get(userId);
    if (set) {
      set.delete(socket);
      if (set.size === 0) {
        socketsByUser.delete(userId);
        setUserWatching(userId, null);
      }
    }
    broadcastStateToUsers(store.getRelatedUserIds(userId));
  });
});

await app.listen({ port: PORT, host: HOST });
app.log.info(`PartyVibe Relay Server v0.2 listening on http://${HOST}:${PORT}`);
