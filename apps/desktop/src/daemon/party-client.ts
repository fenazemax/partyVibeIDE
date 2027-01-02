import { spawn } from 'node:child_process';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { basename, join } from 'node:path';
import WebSocket from 'ws';
import {
  AGENT_DRAFT_TEXT_LIMIT,
  AgentEventRedactor,
  isSecretFile,
  MAX_PARTY_CHAT_ATTACHMENTS,
  MAX_PARTY_CHAT_FILE_BYTES,
  PARTY_CHAT_ATTACHMENT_EXPIRED_MESSAGE,
  redactAgentEvent,
  redactDraft,
  redactSecrets,
  REMOTE_TERMINAL_BUFFER_LIMIT,
  sanitizeReviewText,
  type AgentEvent,
  type AgentType,
  type AssignableSpaceRole,
  type CanvasStroke,
  type DiffFileSummary,
  type IceServerConfig,
  type PartyEmoji,
  type PartyChatAttachment,
  type PartyChatMessage,
  type PartyFileUploadProgressEvent,
  type PartySessionSnapshot,
  type PartyWsClientMsg,
  type PartyWsServerMsg,
  type PredictionOutcomeKey,
  type PredictionPresetId,
  type PublishedWorktreePayload,
  type RemoteExecRequest,
  type RpcMethod,
  type SessionMode,
  type SharedPort,
  type SoundboardSoundId,
  type StreamInfo,
  type TerminalChannel,
  type UnifiedSessionRecord,
  type WatcherActivity,
} from '@partyvibe/shared';
import { listFileTree, readWorktreeFile } from './fs-service';
import type { AgentMediaStore } from './agent-media';
import {
  exportWorktreeSnapshot,
  getDiffSummary,
  getFileDiff,
  listWorktrees,
  readPackageScripts,
} from './git-service';
import type { LocalStateStore } from './store';
import type { DesktopRestart } from '../preload';
import type { ThreadTarget } from '../preload/collaboration';
import type { ReviewSyncPayload } from './review-service';
import { forwardPreviewRequest, type TunnelHttpResponse } from './tunnel-proxy';

interface PendingRpc {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class PartyNetworkClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private retry = 0;
  private publication = 0;
  private watching: { worktreeId: string; activity?: WatcherActivity } | null = null;
  private pendingRpcs = new Map<string, PendingRpc>();
  private pendingExec = new Map<string, RemoteExecRequest>();
  private runningScripts = 0;
  private pendingTunnelReqs = new Map<
    string,
    { resolve: (res: TunnelHttpResponse) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private worktreeMetaByLocalId = new Map<
    string,
    { path: string; projectName: string; name: string; branch: string }
  >();
  private sharedPortsByLocalId = new Map<string, SharedPort[]>();
  private readonly agentStatus = new Map<string, Extract<AgentEvent, { type: 'status' }>['state']>();
  private readonly sharedRuns = new Map<string, { chatId?: string; publish: (event: AgentEvent) => void }>();
  private readonly diffRefreshes = new Map<string, NodeJS.Timeout>();
  private readonly activeFileUploads = new Map<string, AbortController>();
  private snapshot: PartySessionSnapshot;
  private restart: DesktopRestart | null = null;
  private agentMediaStore: AgentMediaStore | null = null;
  private emojiCacheDir: string | null = null;
  private emojiMemCache = new Map<string, { imageBase64: string; mimeType: string }>();

  constructor(
    private readonly stateStore: LocalStateStore,
    private readonly onServerMessage: (msg: PartyWsServerMsg) => void,
    private readonly onSnapshotChange: (snapshot: PartySessionSnapshot) => void,
    private readonly onPublished?: () => void,
  ) {
    const cfg = this.stateStore.getState().party;
    this.snapshot = {
      connected: false,
      serverUrl: cfg.serverUrl,
      user: null,
      friends: [],
      incomingRequests: [],
      outgoingRequests: [],
      spaces: [],
      activeSpaceId: cfg.activeSpaceId,
    };
  }

  getSnapshot(): PartySessionSnapshot {
    return this.snapshot;
  }

  setAgentMediaStore(store: AgentMediaStore): void {
    this.agentMediaStore = store;
  }

  setEmojiCacheDir(dir: string): void {
    this.emojiCacheDir = dir;
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      // ignore cache dir creation errors
    }
  }

  desktopUpdateBlocker(): string | undefined {
    if (this.getRelayRestart()) return 'Дождитесь окончания голосования или перезапуска сервера.';
    if (this.pendingExec.size) return 'Ответьте на запросы запуска скриптов.';
    if (this.runningScripts) return 'Дождитесь завершения запущенных по запросу скриптов.';
    if (this.pendingRpcs.size || this.activeFileUploads.size || this.ws?.bufferedAmount) {
      return 'Дождитесь завершения обмена данными с пати.';
    }
    if (this.pendingTunnelReqs.size || [...this.sharedPortsByLocalId.values()].some(ports => ports.length)) {
      return 'Остановите общий доступ к портам и дождитесь завершения запросов.';
    }
  }

  // Keep the proposal and this desktop's decision only for this live connection.
  getRelayRestart() {
    if (this.restart && this.restart.expiresAt <= Date.now()) this.restart = null;
    return this.restart;
  }

  // Once this socket votes yes, the next message from another desktop could
  // close admission. Pause submissions before the final notice makes the round trip.
  submissionsPaused(): boolean {
    const proposal = this.getRelayRestart();
    return proposal?.phase === 'approved' || proposal?.localVote !== undefined;
  }

  voteRestart(requestId: string, agree: boolean): boolean {
    const restart = this.getRelayRestart();
    if (!this.snapshot.connected || restart?.phase !== 'pending' || restart.requestId !== requestId ||
        typeof agree !== 'boolean' || restart.localVote === false || restart.localVote === agree) return false;
    if (agree && (this.pendingExec.size || this.runningScripts || this.pendingRpcs.size || this.pendingTunnelReqs.size ||
        this.activeFileUploads.size || this.sharedRuns.size || this.ws?.bufferedAmount)) return false;
    if (!this.sendWs({ type: 'relay.restart.vote', requestId, agree })) return false;
    // A yes can be withdrawn with Later until the relay announces approval.
    restart.localVote = agree;
    return true;
  }

  private emitSnapshot(): void {
    this.onSnapshotChange({ ...this.snapshot });
  }

  private getBaseUrl(): string {
    return this.stateStore.getState().party.serverUrl.replace(/\/+$/, '');
  }

  private getToken(): string | null {
    return this.stateStore.getState().party.token;
  }

  private async apiFetch<T>(path: string, init?: RequestInit, base = this.getBaseUrl()): Promise<T> {
    const token = path === '/auth/login' ? null : this.getToken();
    const headers: Record<string, string> = {
      ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
    const res = await fetch(`${base}${path}`, {
      signal: AbortSignal.timeout(12_000),
      redirect: 'error',
      ...init,
      headers,
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(String(body.error ?? `HTTP ${res.status}`));
    }
    return body as T;
  }

  initAutoConnect(): void {
    // The relay sends an authenticated state.sync on every new socket.
    if (this.getToken() && !this.ws) this.connectWs();
  }

  async login(
    serverUrl: string,
    username: string,
    password?: string,
  ): Promise<PartySessionSnapshot> {
    const cleanUrl = serverUrl.trim().replace(/\/+$/, '') || 'http://127.0.0.1:4780';
    const url = new URL(cleanUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('Укажи HTTP(S) адрес сервера');
    }

    const { token, snapshot } = await this.apiFetch<{
      token: string;
      snapshot: Omit<PartySessionSnapshot, 'connected' | 'serverUrl' | 'activeSpaceId'>;
    }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }, cleanUrl);

    this.disconnectWs();
    this.snapshot.serverUrl = cleanUrl;
    const firstSpaceId = snapshot.spaces[0]?.id ?? null;
    this.stateStore.setPartyConfig({ serverUrl: cleanUrl, token, activeSpaceId: firstSpaceId });
    this.snapshot.activeSpaceId = firstSpaceId;
    this.applyServerSnapshot(snapshot);
    this.connectWs();
    return this.getSnapshot();
  }

  async updateProfile(patch: {
    username?: string;
    statusText?: string;
    avatarColor?: string;
    password?: string;
    avatarDataUrl?: string | null;
    anonymousMode?: boolean;
    regenerateAnonymousName?: boolean;
  }): Promise<PartySessionSnapshot> {
    const { snapshot } = await this.apiFetch<{
      snapshot: Omit<PartySessionSnapshot, 'connected' | 'serverUrl' | 'activeSpaceId'>;
    }>('/me/profile', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    this.applyServerSnapshot(snapshot);
    return this.getSnapshot();
  }

  logout(): PartySessionSnapshot {
    this.disconnectWs();
    this.stateStore.setPartyConfig({ token: null, activeSpaceId: null });
    this.snapshot = {
      connected: false,
      serverUrl: this.getBaseUrl(),
      user: null,
      friends: [],
      incomingRequests: [],
      outgoingRequests: [],
      spaces: [],
      activeSpaceId: null,
    };
    this.emitSnapshot();
    return this.getSnapshot();
  }

  setActiveSpace(spaceId: string | null): PartySessionSnapshot {
    if (spaceId !== this.snapshot.activeSpaceId) {
      this.clearSharedRuns();
      this.watchRemoteWorktree(null);
      this.pendingExec.clear();
      this.sharedPortsByLocalId.clear();
      this.worktreeMetaByLocalId.clear();
    }
    this.stateStore.setPartyConfig({ activeSpaceId: spaceId });
    this.snapshot.activeSpaceId = spaceId;
    this.emitSnapshot();
    void this.publishAllLocalWorktrees();
    return this.getSnapshot();
  }

  async sendFriendRequest(handle: string): Promise<void> {
    await this.apiFetch('/friends/request', {
      method: 'POST',
      body: JSON.stringify({ handle }),
    });
  }

  async respondFriendRequest(requestId: string, action: 'accept' | 'decline'): Promise<void> {
    await this.apiFetch('/friends/respond', {
      method: 'POST',
      body: JSON.stringify({ requestId, action }),
    });
  }

  async createSpace(name: string): Promise<string> {
    const { space } = await this.apiFetch<{ space: { id: string } }>('/spaces', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    this.setActiveSpace(space.id);
    return space.id;
  }

  async joinSpace(inviteCode: string): Promise<string> {
    const { spaceId } = await this.apiFetch<{ spaceId: string }>('/spaces/join', {
      method: 'POST',
      body: JSON.stringify({ inviteCode }),
    });
    this.setActiveSpace(spaceId);
    return spaceId;
  }

  async inviteFriendToSpace(spaceId: string, friendUserId: string): Promise<void> {
    await this.apiFetch(`/spaces/${encodeURIComponent(spaceId)}/invite`, {
      method: 'POST',
      body: JSON.stringify({ friendUserId }),
    });
  }

  async deleteSpace(spaceId: string): Promise<void> {
    await this.apiFetch(`/spaces/${encodeURIComponent(spaceId)}`, {
      method: 'DELETE',
    });
  }

  async leaveSpace(spaceId: string): Promise<void> {
    await this.apiFetch(`/spaces/${encodeURIComponent(spaceId)}/leave`, {
      method: 'POST',
    });
  }

  async getIceServers(): Promise<IceServerConfig[]> {
    try {
      const res = await this.apiFetch<{ iceServers: IceServerConfig[] }>('/ice-servers');
      if (Array.isArray(res.iceServers) && res.iceServers.length > 0) {
        return res.iceServers;
      }
    } catch {
      // fallback to STUN
    }
    return [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ];
  }

  private applyServerSnapshot(
    data: Omit<PartySessionSnapshot, 'connected' | 'serverUrl' | 'activeSpaceId'>,
  ): void {
    let activeSpaceId = this.snapshot.activeSpaceId;
    if (!activeSpaceId || !data.spaces.some((s) => s.id === activeSpaceId)) {
      activeSpaceId = data.spaces[0]?.id ?? null;
      if (activeSpaceId !== this.snapshot.activeSpaceId) {
        this.clearSharedRuns();
        this.sharedPortsByLocalId.clear();
        this.worktreeMetaByLocalId.clear();
        this.watching = null;
      }
      this.stateStore.setPartyConfig({ activeSpaceId });
    }
    this.snapshot = {
      ...this.snapshot,
      ...data,
      supportsDrafts: data.supportsDrafts === true,
      supportsThreadHistory: data.supportsThreadHistory === true,
      activeSpaceId,
    };
    for (const [id, request] of this.pendingExec) {
      if (!this.canRunScript(request)) this.pendingExec.delete(id);
    }
    this.emitSnapshot();
  }

  private sendWs(msg: PartyWsClientMsg): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  private scheduleReconnect(): void {
    if (!this.getToken() || this.reconnectTimer) return;
    this.snapshot.connectionState = 'retrying';
    this.emitSnapshot();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectWs();
    }, Math.min(1000 * 2 ** this.retry++, 30_000));
  }

  private connectWs(): void {
    const token = this.getToken();
    if (!token || this.ws) return;
    this.snapshot.connectionState = this.retry ? 'retrying' : 'connecting';
    this.emitSnapshot();

    const wsUrl = this.getBaseUrl().replace(/^http/i, 'ws') + '/ws';
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl, {
        handshakeTimeout: 10_000,
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.on('open', () => {
      let lastReply = Date.now();
      ws.on('message', () => { lastReply = Date.now(); });
      this.pingTimer = setInterval(() => {
        if (!this.snapshot.connected || Date.now() - lastReply > 45_000) {
          ws.terminate();
          return;
        }
        this.sendWs({ type: 'ping', ts: Date.now() });
      }, 15_000);
    });

    ws.on('message', (raw) => {
      let msg: PartyWsServerMsg;
      try {
        msg = JSON.parse(raw.toString()) as PartyWsServerMsg;
      } catch {
        return;
      }

      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'error' && msg.message === 'Unauthorized') {
        this.logout();
        this.snapshot.connectionState = 'expired';
        this.emitSnapshot();
        return;
      }
      if (msg.type === 'state.sync') {
        const firstSync = !this.snapshot.connected;
        const previousSpace = this.snapshot.activeSpaceId;
        this.retry = 0;
        this.snapshot.connected = true;
        this.snapshot.connectionState = undefined;
        this.applyServerSnapshot(msg.snapshot);
        if (firstSync || previousSpace !== this.snapshot.activeSpaceId) {
          void this.publishAllLocalWorktrees();
          if (this.watching) {
            const space = this.snapshot.spaces.find((s) => s.id === this.snapshot.activeSpaceId);
            if (space?.worktrees.some((wt) => wt.id === this.watching?.worktreeId)) {
              this.sendWs({ type: 'worktree.watch', ...this.watching });
            } else this.watching = null;
          }
        }
        return;
      }

      if (msg.type === 'relay.restart') {
        const { restart } = msg;
        if (!this.snapshot.connected || !restart || typeof restart.requestId !== 'string' || !restart.requestId ||
            typeof restart.revision !== 'string' || !restart.revision || !Number.isFinite(restart.expiresAt) ||
            !Number.isSafeInteger(restart.agreed) || !Number.isSafeInteger(restart.total) ||
            !['pending', 'approved', 'cancelled'].includes(restart.phase)) return;

        const current = this.getRelayRestart();
        const same = current?.requestId === restart.requestId;
        // Compute the local countdown from the server's remaining time. Vote
        // progress must never extend it, even when the two clocks disagree.
        if (typeof msg.serverTime === 'number' && Number.isFinite(msg.serverTime)) {
          const limit = restart.phase === 'pending' ? 60_000 : 10_000;
          restart.expiresAt = same && current.phase === restart.phase
            ? current.expiresAt : Date.now() + Math.min(limit, restart.expiresAt - msg.serverTime);
        }
        if (same && (current.revision !== restart.revision ||
            (restart.phase === 'pending' && (current.phase !== 'pending' || current.expiresAt !== restart.expiresAt)))) return;
        if (restart.phase === 'cancelled' || restart.expiresAt <= Date.now()) {
          if (same) this.restart = null;
        } else {
          this.restart = { ...restart, localVote: same ? current.localVote : undefined };
        }
        // Forward the original notice, not the local vote, through party:event.
      }

      if (msg.type === 'rpc.request') {
        void this.handleIncomingRpc(msg);
        return;
      }

      if (msg.type === 'tunnel.http.req') {
        void this.handleIncomingTunnelReq(msg);
        return;
      }

      if (msg.type === 'tunnel.http.res') {
        const pending = this.pendingTunnelReqs.get(msg.reqId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingTunnelReqs.delete(msg.reqId);
          pending.resolve({
            status: msg.status,
            headers: msg.headers,
            bodyBase64: msg.bodyBase64,
            error: msg.error,
          });
        }
        return;
      }

      if (msg.type === 'rpc.response') {
        const pending = this.pendingRpcs.get(msg.reqId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingRpcs.delete(msg.reqId);
          if (msg.ok) pending.resolve(msg.data);
          else pending.reject(new Error(msg.error ?? 'RPC error'));
        }
        return;
      }

      if (msg.type === 'exec.request') {
        const { request } = msg;
        if (this.pendingExec.has(request.execId)) return;
        if (this.pendingExec.size >= 20 || !this.canRunScript(request)) {
          this.sendWs({ type: 'exec.decision', execId: request.execId, worktreeId: request.worktreeId,
            requesterUserId: request.requesterUserId, approved: false });
          return;
        }
        this.pendingExec.set(request.execId, request);
      }

      // A later disconnect or room switch sends this cache back to the renderer.
      // Keep incremental updates that arrived since the last full state.sync.
      if (msg.type === 'party.chat') {
        const space = this.snapshot.spaces.find((s) => s.id === msg.message.spaceId);
        if (space && !space.chatMessages.some((m) => m.id === msg.message.id)) {
          space.chatMessages = [...space.chatMessages, msg.message].slice(-200);
        }
      } else if (msg.type === 'party.emoji.added') {
        const space = this.snapshot.spaces.find((s) => s.id === msg.spaceId);
        if (space) {
          const prev = space.emojis ?? [];
          if (!prev.some((e) => e.id === msg.emoji.id)) {
            space.emojis = [...prev, msg.emoji];
          }
        }
      } else if (msg.type === 'party.emoji.deleted') {
        const space = this.snapshot.spaces.find((s) => s.id === msg.spaceId);
        if (space && space.emojis) {
          space.emojis = space.emojis.filter((e) => e.id !== msg.emojiId);
        }
        this.evictCachedEmoji(msg.spaceId, msg.emojiId);
      } else if (msg.type === 'diff.update') {
        for (const space of this.snapshot.spaces) {
          const worktree = space.worktrees.find((w) => w.id === msg.worktreeId);
          if (worktree) worktree.diffSummary = msg.diffSummary;
        }
      } else if (msg.type === 'prediction.state') {
        const space = this.snapshot.spaces.find((s) => s.id === msg.state.spaceId);
        if (space) space.predictionState = msg.state;
      } else if (msg.type === 'bingo.state') {
        const space = this.snapshot.spaces.find((s) => s.id === msg.spaceId);
        if (space) space.bingoCard = msg.card;
      } else if (msg.type === 'challenge.state') {
        const space = this.snapshot.spaces.find((s) => s.id === msg.state.spaceId);
        if (space) space.challengeWheel = msg.state;
      } else if (msg.type === 'prompt.suggestions.paused') {
        for (const space of this.snapshot.spaces) {
          const wt = space.worktrees.find((w) => w.id === msg.worktreeId);
          if (wt) wt.suggestionsPaused = msg.paused;
        }
      }
      this.onServerMessage(msg);
    });

    ws.on('close', () => {
      this.ws = null;
      this.clearConnection();
      this.scheduleReconnect();
    });

    ws.on('error', () => {
      // handled by close
    });
  }

  disconnectWs(): void {
    this.retry = 0;
    this.watching = null;
    this.sharedPortsByLocalId.clear();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.on('error', () => {});
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.clearConnection();
  }

  private clearConnection(): void {
    this.publication++;
    this.restart = null;
    this.clearSharedRuns();
    this.pendingExec.clear();
    this.worktreeMetaByLocalId.clear();
    for (const controller of this.activeFileUploads.values()) {
      controller.abort();
    }
    this.activeFileUploads.clear();
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    for (const pending of [this.pendingRpcs, this.pendingTunnelReqs]) {
      for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.reject(new Error('Соединение с пати прервано'));
      }
      pending.clear();
    }
    this.snapshot.connected = false;
    const users = [this.snapshot.user, ...this.snapshot.friends,
      ...this.snapshot.spaces.flatMap((s) => s.members),
      ...[...this.snapshot.incomingRequests, ...this.snapshot.outgoingRequests]
        .flatMap((r) => [r.fromUser, r.toUser])];
    for (const user of users) {
      if (!user) continue;
      user.online = false;
      user.activeWorktreeId = null;
    }
    for (const space of this.snapshot.spaces) {
      space.voiceParticipants = [];
      for (const wt of space.worktrees) {
        wt.isOnline = false;
        wt.watchers = [];
        wt.diffSummary = [];
        wt.sharedPorts = [];
        wt.whitelistedScripts = [];
        wt.streamInfo = null;
        wt.agentStatus = 'idle';
      }
    }
  }

  getSharedPorts(localWorktreeId: string): SharedPort[] {
    return this.sharedPortsByLocalId.get(localWorktreeId) ?? [];
  }

  sharePort(localWorktreeId: string, port: number, label?: string): SharedPort[] {
    const meta = this.worktreeMetaByLocalId.get(localWorktreeId);
    if (!meta || this.stateStore.getWorktreeVisibility(meta.path) !== 'party' ||
        !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Порт можно открыть только для опубликованного worktree');
    }
    const list = this.sharedPortsByLocalId.get(localWorktreeId) ?? [];
    if (!list.some((p) => p.port === port)) {
      list.push({ port, label: label?.trim() || `:${port}` });
      this.sharedPortsByLocalId.set(localWorktreeId, list);
      void this.publishAllLocalWorktrees();
    }
    return [...list];
  }

  unsharePort(localWorktreeId: string, port: number): SharedPort[] {
    const next = (this.sharedPortsByLocalId.get(localWorktreeId) ?? []).filter(
      (p) => p.port !== port,
    );
    this.sharedPortsByLocalId.set(localWorktreeId, next);
    void this.publishAllLocalWorktrees();
    return [...next];
  }

  async publishAllLocalWorktrees(): Promise<void> {
    const spaceId = this.snapshot.activeSpaceId;
    if (!spaceId || !this.snapshot.connected) return;

    const projects = this.stateStore.getState().projects;
    const payloads: PublishedWorktreePayload[] = [];
    const generation = ++this.publication;
    const metadata: typeof this.worktreeMetaByLocalId = new Map();

    for (const proj of projects) {
      try {
        const wts = await listWorktrees(proj.rootPath, proj.id, (p) =>
          this.stateStore.getWorktreeVisibility(p),
        );
        for (const wt of wts) {
          if (wt.visibility !== 'party') this.sharedPortsByLocalId.delete(wt.id);
          if (wt.visibility === 'private') continue;
          metadata.set(wt.id, {
            path: wt.path,
            projectName: proj.name,
            name: wt.name,
            branch: wt.branch,
          });
          const diffSummary = await getDiffSummary(wt.path);
          const whitelistedScripts = wt.visibility === 'party' ? readPackageScripts(wt.path) : [];
          payloads.push({
            localId: wt.id,
            projectKey: /^[a-zA-Z0-9_-]{1,80}$/.test(proj.id) ? proj.id : undefined,
            projectName: proj.name,
            name: wt.name,
            branch: wt.branch,
            visibility: wt.visibility,
            agentStatus: wt.visibility === 'party' ? this.agentStatus.get(wt.id) ?? 'idle' : 'idle',
            diffSummary: diffSummary.filter((file) => !file.isSecret),
            sharedPorts: wt.visibility === 'party' ? this.sharedPortsByLocalId.get(wt.id) ?? [] : [],
            whitelistedScripts,
          });
        }
      } catch {
        // skip unreadable project
      }
    }

    if (generation !== this.publication || this.snapshot.activeSpaceId !== spaceId) return;
    this.worktreeMetaByLocalId = metadata;
    if (this.sendWs({ type: 'worktree.publish', spaceId, worktrees: payloads })) {
      this.onPublished?.();
    }
  }

  private publicationFor(target: ThreadTarget) {
    const snapshot = this.snapshot;
    if (!snapshot.connected || target.serverUrl !== snapshot.serverUrl ||
        target.spaceId !== snapshot.activeSpaceId || target.ownerId !== snapshot.user?.id) return;
    const space = snapshot.spaces.find((item) => item.id === target.spaceId);
    const wt = space?.worktrees.find((item) => item.id === target.worktreeId && item.ownerId === target.ownerId);
    if (!wt?.isOnline || wt.visibility !== 'party') return;
    const meta = this.worktreeMetaByLocalId.get(wt.localId);
    if (meta && this.stateStore.getWorktreeVisibility(meta.path) === 'party') {
      return { localId: wt.localId, path: meta.path };
    }
  }

  sendDraft(target: ThreadTarget, text: string): boolean {
    if (this.submissionsPaused()) return false;
    if (!this.snapshot.supportsDrafts || typeof text !== 'string' || text.length > AGENT_DRAFT_TEXT_LIMIT) return false;
    const wt = this.publicationFor(target);
    if (!wt) return false;
    return this.sendWs({
      type: 'agent.draft', spaceId: target.spaceId, localWorktreeId: wt.localId,
      thread: target.thread, text: redactDraft(text),
    });
  }

  // A run can only publish to the worktree and room visible when Send was pressed.
  beginAgentRun(localId: string, cwd: string, agentType: AgentType, target?: ThreadTarget,
    chatId?: string, runId = crypto.randomUUID(), sourceMode: SessionMode = 'chat') {
    this.endAgentRun(localId);
    const wt = target && this.publicationFor(target);
    if (!target || wt?.localId !== localId || wt.path !== cwd || target.thread.agentType !== agentType) {
      return () => {};
    }
    const redactor = new AgentEventRedactor();
    const publish = (event: AgentEvent) => {
      if (this.sharedRuns.get(localId)?.publish !== publish) return;
      if (this.publicationFor(target)?.path !== cwd) {
        this.sharedRuns.delete(localId);
        this.agentStatus.delete(localId);
        return;
      }
      if (event.type === 'thinking') return;
      if (event.type === 'status') {
        this.agentStatus.set(localId, event.state);
        if (event.state === 'idle' || event.state === 'error') this.sharedRuns.delete(localId);
      }
      let redactedEvent = redactor.redact(event);
      if (redactedEvent.type === 'user_message' && redactedEvent.fileAttachments) {
        const { fileAttachments: _stripFiles, ...rest } = redactedEvent;
        redactedEvent = rest;
      }
      this.sendWs({
        type: 'agent.event', spaceId: target.spaceId, localWorktreeId: localId,
        event: { ...redactedEvent, thread: target.thread, runId },
        ...(sourceMode !== 'chat' ? { sourceMode } : {}),
      });
    };
    this.sharedRuns.set(localId, { chatId, publish });
    return publish;
  }

  endAgentRun(localId: string, chatId?: string) {
    const run = this.sharedRuns.get(localId);
    if (!run || (chatId !== undefined && run.chatId !== chatId)) return;
    run.publish({ type: 'status', state: 'idle', id: crypto.randomUUID(), ts: Date.now() });
  }

  /**
   * Publishes a standalone event (e.g. workflow_update or workflow report) to the active
   * Party space when the worktree is shared as 'party' and the session is NOT private.
   */
  publishStandaloneSessionEvent(
    localWorktreeId: string,
    session: UnifiedSessionRecord,
    event: AgentEvent,
  ): boolean {
    if (session.privateChat) return false;
    const spaceId = this.snapshot.activeSpaceId;
    if (!spaceId || !this.snapshot.connected) return false;
    const meta = this.worktreeMetaByLocalId.get(localWorktreeId);
    if (!meta || this.stateStore.getWorktreeVisibility(meta.path) !== 'party') return false;
    const redacted = redactAgentEvent(event);
    return this.sendWs({
      type: 'agent.event',
      spaceId,
      localWorktreeId,
      event: {
        ...redacted,
        thread: { id: session.threadId, agentType: session.agentType },
      },
    });
  }

  announceWorkflowToParty(
    localWorktreeId: string,
    privateChat: boolean,
    message: string,
  ): { sent: boolean; reason?: string } {
    if (privateChat) return { sent: false, reason: 'private_chat' };
    const clean = redactSecrets(message.trim());
    if (!clean) return { sent: false, reason: 'empty' };
    const spaceId = this.snapshot.activeSpaceId;
    if (!spaceId || !this.snapshot.connected) {
      return { sent: false, reason: 'not_connected' };
    }
    const meta = this.worktreeMetaByLocalId.get(localWorktreeId);
    if (!meta || this.stateStore.getWorktreeVisibility(meta.path) !== 'party') {
      return { sent: false, reason: 'worktree_not_shared' };
    }
    if (this.submissionsPaused()) {
      return { sent: false, reason: 'paused' };
    }
    const sent = this.sendWs({ type: 'party.chat', spaceId, text: clean });
    return sent ? { sent: true } : { sent: false, reason: 'send_failed' };
  }

  private clearSharedRuns() {
    this.sharedRuns.clear();
    this.agentStatus.clear();
    for (const timer of this.diffRefreshes.values()) clearTimeout(timer);
    this.diffRefreshes.clear();
  }

  revokeSharing(path: string) {
    for (const [id, meta] of this.worktreeMetaByLocalId) {
      if (meta.path !== path) continue;
      this.endAgentRun(id);
      this.agentStatus.delete(id);
      this.worktreeMetaByLocalId.delete(id);
    }
  }

  findLocalWorktreeId(remoteWorktreeId: string): string | null {
    for (const space of this.snapshot.spaces) {
      const wt = space.worktrees.find((item) => item.id === remoteWorktreeId);
      if (wt) return wt.localId;
    }
    return null;
  }

  emitLocalPtyState(
    localWorktreeId: string,
    sessionId: string,
    agentType: AgentType | undefined,
    active: boolean,
    exitCode: number | null = null,
    data?: string,
    meta?: { cols?: number; rows?: number; seq?: number; channel?: TerminalChannel },
  ): void {
    const spaceId = this.snapshot.activeSpaceId;
    if (!spaceId || !this.snapshot.connected) return;
    const metaInfo = this.worktreeMetaByLocalId.get(localWorktreeId);
    if (!metaInfo || this.stateStore.getWorktreeVisibility(metaInfo.path) !== 'party') return;
    const snapshotData =
      data !== undefined ? redactSecrets(data).slice(-REMOTE_TERMINAL_BUFFER_LIMIT) : undefined;
    this.sendWs({
      type: 'pty.state',
      spaceId,
      localWorktreeId,
      sessionId,
      ...(meta?.channel ? { channel: meta.channel } : {}),
      ...(agentType ? { agentType } : {}),
      active,
      ...(active ? {} : { exitCode }),
      ...(meta?.cols !== undefined ? { cols: meta.cols } : {}),
      ...(meta?.rows !== undefined ? { rows: meta.rows } : {}),
      ...(meta?.seq !== undefined ? { seq: meta.seq } : {}),
      ...(snapshotData !== undefined ? { data: snapshotData } : {}),
    });
  }

  emitLocalPtyOutput(
    localWorktreeId: string,
    sessionId: string,
    data: string,
    seq?: number,
    channel?: TerminalChannel,
  ): void {
    if (!data) return;
    const spaceId = this.snapshot.activeSpaceId;
    if (!spaceId || !this.snapshot.connected) return;
    const meta = this.worktreeMetaByLocalId.get(localWorktreeId);
    if (!meta || this.stateStore.getWorktreeVisibility(meta.path) !== 'party') return;
    this.sendWs({
      type: 'pty.output',
      spaceId,
      localWorktreeId,
      sessionId,
      ...(channel ? { channel } : {}),
      ...(seq !== undefined ? { seq } : {}),
      data: redactSecrets(data),
    });
  }

  // Only the selected worktree has a file watcher. Refresh other agent worktrees after tools and completion.
  refreshPublishedDiff(localId: string, cwd: string) {
    const meta = this.worktreeMetaByLocalId.get(localId);
    if (!meta || meta.path !== cwd || this.stateStore.getWorktreeVisibility(cwd) === 'private') return;
    clearTimeout(this.diffRefreshes.get(localId));
    this.diffRefreshes.set(localId, setTimeout(() => {
      this.diffRefreshes.delete(localId);
      if (this.worktreeMetaByLocalId.get(localId) !== meta) return;
      void getDiffSummary(cwd).then((diff) => {
        if (this.worktreeMetaByLocalId.get(localId) === meta) this.emitLocalDiffUpdate(localId, diff);
      }).catch(() => { /* The worktree may have been removed while the agent finished. */ });
    }, 350));
  }

  emitLocalDiffUpdate(localWorktreeId: string, diffSummary: DiffFileSummary[]): void {
    const spaceId = this.snapshot.activeSpaceId;
    if (!spaceId || !this.snapshot.connected) return;
    const meta = this.worktreeMetaByLocalId.get(localWorktreeId);
    if (!meta || this.stateStore.getWorktreeVisibility(meta.path) === 'private') return;

    this.sendWs({
      type: 'diff.update',
      spaceId,
      localWorktreeId,
      diffSummary: diffSummary.filter((file) => !file.isSecret),
    });
  }

  sendCanvasStroke(stroke: Omit<CanvasStroke, 'authorId' | 'authorHandle'>): void {
    this.sendWs({ type: 'canvas.stroke', stroke });
  }

  sendCanvasCursor(worktreeId: string, x: number, y: number): void {
    this.sendWs({ type: 'canvas.cursor', worktreeId, x, y });
  }

  sendCanvasClear(worktreeId: string): void {
    this.sendWs({ type: 'canvas.clear', worktreeId });
  }

  sendCanvasPinAdd(worktreeId: string, id: string, x: number, y: number, text: string): void {
    this.sendWs({ type: 'canvas.pin.add', worktreeId, id, x, y, text });
  }

  sendCanvasPinDelete(worktreeId: string, pinId: string): void {
    this.sendWs({ type: 'canvas.pin.delete', worktreeId, pinId });
  }

  voiceJoin(spaceId: string, muted = false): void {
    this.sendWs({ type: 'voice.join', spaceId, muted });
  }

  voiceLeave(spaceId: string): void {
    this.sendWs({ type: 'voice.leave', spaceId });
  }

  voiceMute(spaceId: string, muted: boolean): void {
    this.sendWs({ type: 'voice.mute', spaceId, muted });
  }

  voiceServerMute(spaceId: string, targetUserId: string, muted: boolean): void {
    this.sendWs({ type: 'voice.serverMute', spaceId, targetUserId, muted });
  }

  voiceKick(spaceId: string, targetUserId: string): void {
    this.sendWs({ type: 'voice.kick', spaceId, targetUserId });
  }

  setSpaceRole(spaceId: string, targetUserId: string, role: AssignableSpaceRole): void {
    this.sendWs({ type: 'space.setRole', spaceId, targetUserId, role });
  }

  kickFromSpace(spaceId: string, targetUserId: string): void {
    this.sendWs({ type: 'space.kick', spaceId, targetUserId });
  }

  voiceSignal(
    spaceId: string,
    targetUserId: string,
    signalType: 'offer' | 'answer' | 'ice',
    payload: unknown,
  ): void {
    this.sendWs({ type: 'voice.signal', spaceId, targetUserId, signalType, payload });
  }

  playSoundboard(spaceId: string, soundId: SoundboardSoundId): void {
    this.sendWs({ type: 'soundboard.play', spaceId, soundId });
  }

  requestRemoteExec(targetWorktreeId: string, scriptName: string): void {
    this.sendWs({ type: 'exec.request', targetWorktreeId, scriptName });
  }

  private canRunScript(request: RemoteExecRequest): boolean {
    const space = this.snapshot.spaces.find((s) => s.id === this.snapshot.activeSpaceId);
    const wt = space?.worktrees.find((w) => w.id === request.worktreeId);
    const meta = this.worktreeMetaByLocalId.get(request.localWorktreeId);
    return Boolean(this.snapshot.connected && space?.members.some((m) => m.id === request.requesterUserId) &&
      wt?.isOnline && wt.ownerId === this.snapshot.user?.id && wt.localId === request.localWorktreeId &&
      wt.visibility === 'party' && wt.whitelistedScripts.includes(request.scriptName) &&
      meta && this.stateStore.getWorktreeVisibility(meta.path) === 'party');
  }

  respondRemoteExec(execId: string, approved: boolean): boolean {
    // Use the details received from this connection and consume each approval once.
    const request = this.pendingExec.get(execId);
    if (!request) return false;
    this.pendingExec.delete(execId);
    const socket = this.ws;
    const meta = this.worktreeMetaByLocalId.get(request.localWorktreeId);
    approved = Boolean(approved && meta && this.canRunScript(request) &&
      readPackageScripts(meta.path).includes(request.scriptName));
    this.sendWs({
      type: 'exec.decision',
      execId: request.execId,
      requesterUserId: request.requesterUserId,
      worktreeId: request.worktreeId,
      approved,
    });

    if (!approved || !meta) return false;

    const child = spawn('npm', ['run', request.scriptName], {
      cwd: meta.path,
      shell: process.platform === 'win32',
      windowsHide: true,
      env: process.env,
    });

    // A running process survives loss of the relay connection.
    this.runningScripts++;
    child.once('close', () => { this.runningScripts--; });
    let finished = false;
    const sendChunk = (chunk: string, done = false, exitCode?: number) => {
      if (finished || socket !== this.ws || !this.canRunScript(request)) return;
      finished = done;
      this.sendWs({
        type: 'exec.output',
        execId: request.execId,
        requesterUserId: request.requesterUserId,
        worktreeId: request.worktreeId,
        chunk: redactSecrets(chunk),
        done,
        exitCode,
      });
    };

    sendChunk(`$ npm run ${request.scriptName}\n`);
    child.stdout?.on('data', (d: Buffer) => sendChunk(d.toString('utf8')));
    child.stderr?.on('data', (d: Buffer) => sendChunk(d.toString('utf8')));
    child.on('close', (code) => {
      sendChunk(`\n[exit code ${code ?? 0}]\n`, true, code ?? 0);
    });
    child.on('error', () => {
      sendChunk('\n[Не удалось запустить npm]\n', true, 1);
    });
    return true;
  }

  sendTunnelHttpReq(opts: {
    targetWorktreeId: string;
    port: number;
    method: string;
    path: string;
    headers: Record<string, string>;
    bodyBase64?: string;
  }): Promise<TunnelHttpResponse> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('Нет подключения к PartyVibe серверу'));
        return;
      }
      const reqId = `tun_${crypto.randomUUID()}`;
      const timer = setTimeout(() => {
        this.pendingTunnelReqs.delete(reqId);
        reject(new Error('Таймаут ответа от dev-сервера друга'));
      }, 15_000);

      this.pendingTunnelReqs.set(reqId, { resolve, reject, timer });
      this.sendWs({ type: 'tunnel.http.req', reqId, ...opts });
    });
  }

  private async handleIncomingTunnelReq(
    msg: Extract<PartyWsServerMsg, { type: 'tunnel.http.req' }>,
  ): Promise<void> {
    const socket = this.ws;
    const spaceId = this.snapshot.activeSpaceId;
    const allowed = () => {
      const meta = this.worktreeMetaByLocalId.get(msg.localWorktreeId);
      return socket === this.ws && spaceId === this.snapshot.activeSpaceId && meta &&
        this.stateStore.getWorktreeVisibility(meta.path) === 'party' &&
        this.getSharedPorts(msg.localWorktreeId).some((p) => p.port === msg.port);
    };
    if (!allowed()) {
      this.sendWs({
        type: 'tunnel.http.res',
        reqId: msg.reqId,
        requesterUserId: msg.requesterUserId,
        status: 403,
        headers: { 'content-type': 'text/plain' },
        bodyBase64: Buffer.from('Port not shared').toString('base64'),
      });
      return;
    }

    try {
      const response = await forwardPreviewRequest(msg);
      if (!allowed()) return;
      this.sendWs({
        type: 'tunnel.http.res',
        reqId: msg.reqId,
        requesterUserId: msg.requesterUserId,
        ...response,
      });
    } catch {
      if (!allowed()) return;
      this.sendWs({
        type: 'tunnel.http.res',
        reqId: msg.reqId,
        requesterUserId: msg.requesterUserId,
        status: 502,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
        bodyBase64: Buffer.from(
          `Не удалось подключиться к локальному порту :${msg.port}`,
        ).toString('base64'),
      });
    }
  }

  watchRemoteWorktree(worktreeId: string | null, activity?: WatcherActivity): void {
    this.watching = worktreeId ? { worktreeId, activity } : null;
    this.sendWs({ type: 'worktree.watch', worktreeId, activity });
  }

  refreshThreadHistory(worktreeId: string) {
    const { connected, supportsThreadHistory, spaces, activeSpaceId } = this.snapshot;
    if (!connected || !supportsThreadHistory) return;
    const space = spaces.find((item) => item.id === activeSpaceId);
    if (space?.worktrees.some((wt) => wt.id === worktreeId && wt.visibility === 'party')) {
      this.sendWs({ type: 'agent.history', worktreeId });
    }
  }

  sendStreamStatus(localWorktreeId: string, streamInfo: StreamInfo | null): void {
    const spaceId = this.snapshot.activeSpaceId;
    if (!spaceId || !this.snapshot.connected) return;
    this.sendWs({ type: 'stream.status', spaceId, localWorktreeId, streamInfo });
  }

  watchStream(targetWorktreeId: string): void {
    this.sendWs({ type: 'stream.watch', targetWorktreeId });
  }

  unwatchStream(targetWorktreeId: string): void {
    this.sendWs({ type: 'stream.unwatch', targetWorktreeId });
  }

  sendStreamSignal(
    targetUserId: string,
    worktreeId: string,
    signalType: 'offer' | 'answer' | 'ice',
    payload: unknown,
  ): void {
    this.sendWs({ type: 'stream.signal', targetUserId, worktreeId, signalType, payload });
  }

  sendPartyChat(spaceId: string, text: string): void {
    if (!text.trim()) return;
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления. Текст сохранён.');
    }
    if (!this.snapshot.connected || !this.sendWs({ type: 'party.chat', spaceId, text })) {
      throw new Error('Сообщение не отправлено: нет связи с пати');
    }
  }

  async sendPartyVoiceNote(opts: {
    spaceId: string;
    audioBase64: string;
    mimeType: string;
    durationMs: number;
    waveform: number[];
  }): Promise<void> {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    const token = this.getToken();
    if (!this.snapshot.connected || !token) {
      throw new Error('Голосовое не отправлено: нет связи с пати');
    }
    const base = this.getBaseUrl();
    const res = await fetch(`${base}/spaces/${encodeURIComponent(opts.spaceId)}/voice-notes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        audioBase64: opts.audioBase64,
        mimeType: opts.mimeType,
        durationMs: opts.durationMs,
        waveform: opts.waveform,
      }),
    });
    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(payload?.error || `Ошибка отправки голосового (HTTP ${res.status})`);
    }
  }

  async fetchPartyVoiceNote(
    spaceId: string,
    noteId: string,
  ): Promise<{ audioBase64: string; mimeType: string }> {
    const token = this.getToken();
    if (!token) {
      throw new Error('Нет авторизации в пати');
    }
    const base = this.getBaseUrl();
    const res = await fetch(
      `${base}/spaces/${encodeURIComponent(spaceId)}/voice-notes/${encodeURIComponent(noteId)}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    );
    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(payload?.error || `Голосовое недоступно (HTTP ${res.status})`);
    }
    const mimeType = res.headers.get('content-type') || 'audio/webm';
    const buf = Buffer.from(await res.arrayBuffer());
    return {
      audioBase64: buf.toString('base64'),
      mimeType,
    };
  }

  private getEmojiCacheKey(spaceId: string, emojiId: string): string {
    return `${spaceId}:${emojiId}`;
  }

  private getEmojiDiskPath(spaceId: string, emojiId: string): string | null {
    if (!this.emojiCacheDir) return null;
    if (!/^[a-zA-Z0-9_-]{3,80}$/.test(spaceId) || !/^emj_[a-f0-9]{16,32}$/.test(emojiId)) {
      return null;
    }
    return join(this.emojiCacheDir, spaceId, `${emojiId}.webp`);
  }

  private evictCachedEmoji(spaceId: string, emojiId: string): void {
    this.emojiMemCache.delete(this.getEmojiCacheKey(spaceId, emojiId));
    const diskPath = this.getEmojiDiskPath(spaceId, emojiId);
    if (diskPath) {
      try {
        if (existsSync(diskPath)) unlinkSync(diskPath);
      } catch {
        // ignore cache eviction errors
      }
    }
  }

  async uploadPartyEmoji(opts: {
    spaceId: string;
    name: string;
    imageBase64: string;
  }): Promise<PartyEmoji> {
    if (this.submissionsPaused()) {
      throw new Error('Загрузка приостановлена на время обновления.');
    }
    const token = this.getToken();
    if (!this.snapshot.connected || !token) {
      throw new Error('Нет связи с пати');
    }
    const base = this.getBaseUrl();
    const res = await fetch(`${base}/spaces/${encodeURIComponent(opts.spaceId)}/emojis`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        name: opts.name,
        imageBase64: opts.imageBase64,
      }),
    });
    const payload = (await res.json().catch(() => null)) as
      | { ok?: boolean; emoji?: PartyEmoji; error?: string }
      | null;
    if (!res.ok || !payload?.emoji) {
      throw new Error(payload?.error || `Не удалось загрузить смайлик (HTTP ${res.status})`);
    }
    return payload.emoji;
  }

  async deletePartyEmoji(spaceId: string, emojiId: string): Promise<void> {
    if (this.submissionsPaused()) {
      throw new Error('Удаление приостановлено на время обновления.');
    }
    const token = this.getToken();
    if (!this.snapshot.connected || !token) {
      throw new Error('Нет связи с пати');
    }
    const base = this.getBaseUrl();
    const res = await fetch(
      `${base}/spaces/${encodeURIComponent(spaceId)}/emojis/${encodeURIComponent(emojiId)}`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    );
    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(payload?.error || `Не удалось удалить смайлик (HTTP ${res.status})`);
    }
    this.evictCachedEmoji(spaceId, emojiId);
  }

  async fetchPartyEmoji(
    spaceId: string,
    emojiId: string,
  ): Promise<{ imageBase64: string; mimeType: string }> {
    const cacheKey = this.getEmojiCacheKey(spaceId, emojiId);
    const memHit = this.emojiMemCache.get(cacheKey);
    if (memHit) return memHit;

    const diskPath = this.getEmojiDiskPath(spaceId, emojiId);
    if (diskPath && existsSync(diskPath)) {
      try {
        const buf = readFileSync(diskPath);
        const hit = { imageBase64: buf.toString('base64'), mimeType: 'image/webp' };
        this.emojiMemCache.set(cacheKey, hit);
        return hit;
      } catch {
        // fall through to network fetch
      }
    }

    const token = this.getToken();
    if (!token) {
      throw new Error('Нет авторизации в пати');
    }
    const base = this.getBaseUrl();
    const res = await fetch(
      `${base}/spaces/${encodeURIComponent(spaceId)}/emojis/${encodeURIComponent(emojiId)}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    );
    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(payload?.error || `Смайлик недоступен (HTTP ${res.status})`);
    }
    const mimeType = res.headers.get('content-type') || 'image/webp';
    const buf = Buffer.from(await res.arrayBuffer());
    const result = {
      imageBase64: buf.toString('base64'),
      mimeType,
    };
    this.emojiMemCache.set(cacheKey, result);
    if (diskPath) {
      try {
        mkdirSync(join(this.emojiCacheDir!, spaceId), { recursive: true });
        writeFileSync(diskPath, buf);
      } catch {
        // ignore disk cache write failures
      }
    }
    return result;
  }

  private markLocalAttachmentExpired(spaceId: string, fileId: string): void {
    const space = this.snapshot.spaces.find((s) => s.id === spaceId);
    if (!space) return;
    let changed = false;
    for (const msg of space.chatMessages) {
      if (!msg.attachments) continue;
      for (const att of msg.attachments) {
        if (att.id === fileId && !att.expired) {
          att.expired = true;
          delete att.textPreview;
          changed = true;
        }
      }
    }
    if (changed) this.emitSnapshot();
  }

  cancelPartyChatFileUpload(uploadId: string): boolean {
    const controller = this.activeFileUploads.get(uploadId);
    if (!controller) return false;
    this.activeFileUploads.delete(uploadId);
    controller.abort();
    return true;
  }

  async uploadPartyChatFile(opts: {
    uploadId: string;
    spaceId: string;
    fileName: string;
    mimeType: string;
    filePath?: string;
    bytes?: Uint8Array;
    onProgress?: (event: PartyFileUploadProgressEvent) => void;
  }): Promise<PartyChatAttachment> {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    const token = this.getToken();
    if (!this.snapshot.connected || !token) {
      throw new Error('Файл не отправлен: нет связи с пати');
    }

    let totalBytes = 0;
    const filePath = opts.filePath?.trim() || undefined;
    const rawBytes = opts.bytes ? Buffer.from(opts.bytes.buffer, opts.bytes.byteOffset, opts.bytes.byteLength) : undefined;
    if (filePath) {
      const st = statSync(filePath);
      if (!st.isFile()) throw new Error('Выбранный объект не является файлом');
      totalBytes = st.size;
    } else if (rawBytes) {
      totalBytes = rawBytes.byteLength;
    } else {
      throw new Error('Не передано содержимое файла');
    }

    if (totalBytes <= 0) {
      throw new Error('Пустой файл нельзя отправить');
    }
    if (totalBytes > MAX_PARTY_CHAT_FILE_BYTES) {
      const maxMb = Math.round(MAX_PARTY_CHAT_FILE_BYTES / (1024 * 1024));
      throw new Error(`Файл «${opts.fileName}» превышает лимит ${maxMb} МБ`);
    }

    const cleanName = opts.fileName.trim() || (filePath ? basename(filePath) : 'file');
    const url = new URL(`${this.getBaseUrl()}/spaces/${encodeURIComponent(opts.spaceId)}/files`);
    const transport = url.protocol === 'https:' ? https : http;
    const controller = new AbortController();
    this.activeFileUploads.set(opts.uploadId, controller);

    const emitProgress = (loadedBytes: number) => {
      opts.onProgress?.({
        uploadId: opts.uploadId,
        spaceId: opts.spaceId,
        fileName: cleanName,
        loadedBytes: Math.min(loadedBytes, totalBytes),
        totalBytes,
      });
    };

    try {
      return await new Promise<PartyChatAttachment>((resolve, reject) => {
        let settled = false;
        const finishError = (err: Error) => {
          if (settled) return;
          settled = true;
          reject(err);
        };
        const finishOk = (att: PartyChatAttachment) => {
          if (settled) return;
          settled = true;
          resolve(att);
        };

        const req = transport.request(
          url,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/octet-stream',
              'Content-Length': String(totalBytes),
              'X-File-Name': encodeURIComponent(cleanName),
              'X-File-Mime': opts.mimeType || 'application/octet-stream',
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => {
              const rawBody = Buffer.concat(chunks).toString('utf8');
              type UploadResponseBody = {
                ok?: boolean;
                attachment?: PartyChatAttachment;
                error?: string;
              };
              let parsed: UploadResponseBody | null = null;
              try {
                parsed = JSON.parse(rawBody) as UploadResponseBody;
              } catch {
                parsed = null;
              }
              const status = res.statusCode ?? 500;
              if (status >= 200 && status < 300 && parsed?.attachment) {
                emitProgress(totalBytes);
                finishOk(parsed.attachment);
              } else {
                finishError(
                  new Error(parsed?.error || `Ошибка загрузки файла (HTTP ${status})`),
                );
              }
            });
            res.on('error', (err) => finishError(err));
          },
        );

        let readStream: ReturnType<typeof createReadStream> | null = null;
        const onAbort = () => {
          readStream?.destroy();
          req.destroy();
          finishError(new Error('Загрузка отменена'));
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });

        req.on('error', (err) => {
          readStream?.destroy();
          if (controller.signal.aborted) {
            finishError(new Error('Загрузка отменена'));
          } else {
            finishError(err);
          }
        });

        emitProgress(0);

        if (filePath) {
          let loaded = 0;
          readStream = createReadStream(filePath, { highWaterMark: 64 * 1024 });
          readStream.on('data', (chunk: string | Buffer) => {
            if (controller.signal.aborted) return;
            const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
            loaded += buf.byteLength;
            emitProgress(loaded);
            if (!req.write(buf)) {
              readStream?.pause();
              req.once('drain', () => {
                if (!controller.signal.aborted) readStream?.resume();
              });
            }
          });
          readStream.on('end', () => {
            if (!controller.signal.aborted) req.end();
          });
          readStream.on('error', (err) => {
            req.destroy();
            finishError(err);
          });
        } else if (rawBytes) {
          const CHUNK_SIZE = 64 * 1024;
          let offset = 0;
          const pump = () => {
            while (!controller.signal.aborted && offset < rawBytes.byteLength) {
              const end = Math.min(offset + CHUNK_SIZE, rawBytes.byteLength);
              const slice = rawBytes.subarray(offset, end);
              offset = end;
              emitProgress(offset);
              if (!req.write(slice)) {
                req.once('drain', pump);
                return;
              }
            }
            if (!controller.signal.aborted) {
              req.end();
            }
          };
          pump();
        }
      });
    } finally {
      this.activeFileUploads.delete(opts.uploadId);
    }
  }

  async deletePendingPartyChatFile(spaceId: string, fileId: string): Promise<void> {
    const token = this.getToken();
    if (!token) return;
    try {
      await fetch(
        `${this.getBaseUrl()}/spaces/${encodeURIComponent(spaceId)}/files/${encodeURIComponent(fileId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(8_000),
          redirect: 'error',
        },
      );
    } catch {
      // best-effort cleanup
    }
  }

  async sendPartyChatWithAttachments(opts: {
    spaceId: string;
    text: string;
    attachmentIds: string[];
  }): Promise<PartyChatMessage> {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    const token = this.getToken();
    if (!this.snapshot.connected || !token) {
      throw new Error('Сообщение не отправлено: нет связи с пати');
    }
    if (opts.attachmentIds.length > MAX_PARTY_CHAT_ATTACHMENTS) {
      throw new Error(`Максимум ${MAX_PARTY_CHAT_ATTACHMENTS} файлов в одном сообщении`);
    }
    const res = await fetch(
      `${this.getBaseUrl()}/spaces/${encodeURIComponent(opts.spaceId)}/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          text: opts.text,
          attachmentIds: opts.attachmentIds,
        }),
        signal: AbortSignal.timeout(15_000),
        redirect: 'error',
      },
    );
    const payload = (await res.json().catch(() => null)) as
      | { ok?: boolean; message?: PartyChatMessage; error?: string }
      | null;
    if (!res.ok || !payload?.message) {
      throw new Error(payload?.error || `Ошибка отправки сообщения (HTTP ${res.status})`);
    }
    return payload.message;
  }

  async fetchPartyChatFile(
    spaceId: string,
    fileId: string,
  ): Promise<
    | { ok: true; bytes: Uint8Array; mimeType: string }
    | { ok: false; expired: boolean; error: string }
  > {
    const token = this.getToken();
    if (!token) {
      return { ok: false, expired: false, error: 'Нет авторизации в пати' };
    }
    const res = await fetch(
      `${this.getBaseUrl()}/spaces/${encodeURIComponent(spaceId)}/files/${encodeURIComponent(fileId)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30_000),
        redirect: 'error',
      },
    );
    if (res.status === 410) {
      const payload = (await res.json().catch(() => null)) as { error?: string } | null;
      this.markLocalAttachmentExpired(spaceId, fileId);
      return {
        ok: false,
        expired: true,
        error: payload?.error || PARTY_CHAT_ATTACHMENT_EXPIRED_MESSAGE,
      };
    }
    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as { error?: string } | null;
      return {
        ok: false,
        expired: false,
        error: payload?.error || `Файл недоступен (HTTP ${res.status})`,
      };
    }
    const mimeType = res.headers.get('content-type') || 'application/octet-stream';
    const buf = new Uint8Array(await res.arrayBuffer());
    return { ok: true, bytes: buf, mimeType };
  }

  async downloadPartyChatFileToPath(
    spaceId: string,
    fileId: string,
    targetPath: string,
  ): Promise<{ ok: true; bytesWritten: number } | { ok: false; expired?: boolean; error: string }> {
    const token = this.getToken();
    if (!token) {
      return { ok: false, error: 'Нет авторизации в пати' };
    }
    const url = new URL(
      `${this.getBaseUrl()}/spaces/${encodeURIComponent(spaceId)}/files/${encodeURIComponent(fileId)}`,
    );
    const transport = url.protocol === 'https:' ? https : http;
    const tmpPath = `${targetPath}.${crypto.randomUUID().slice(0, 8)}.part`;

    return await new Promise((resolve) => {
      const req = transport.request(
        url,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
        },
        (res) => {
          const status = res.statusCode ?? 500;
          if (status !== 200) {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
              type ErrorResponseBody = { error?: string; expired?: boolean };
              let parsed: ErrorResponseBody | null = null;
              try {
                parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ErrorResponseBody;
              } catch {
                parsed = null;
              }
              if (status === 410) {
                this.markLocalAttachmentExpired(spaceId, fileId);
                resolve({
                  ok: false,
                  expired: true,
                  error: parsed?.error || PARTY_CHAT_ATTACHMENT_EXPIRED_MESSAGE,
                });
                return;
              }
              resolve({
                ok: false,
                error: parsed?.error || `Ошибка скачивания файла (HTTP ${status})`,
              });
            });
            return;
          }

          let bytesWritten = 0;
          const ws = createWriteStream(tmpPath);
          const cleanupTmp = () => {
            try {
              if (existsSync(tmpPath)) unlinkSync(tmpPath);
            } catch {
              // ignore
            }
          };

          res.on('data', (chunk: Buffer) => {
            bytesWritten += chunk.byteLength;
          });
          res.pipe(ws);

          ws.on('finish', () => {
            ws.close(() => {
              try {
                renameSync(tmpPath, targetPath);
                resolve({ ok: true, bytesWritten });
              } catch (err) {
                cleanupTmp();
                resolve({
                  ok: false,
                  error: err instanceof Error ? err.message : 'Не удалось сохранить файл',
                });
              }
            });
          });

          const onErr = (err: Error) => {
            ws.destroy();
            cleanupTmp();
            resolve({ ok: false, error: err.message || 'Ошибка скачивания файла' });
          };
          ws.on('error', onErr);
          res.on('error', onErr);
        },
      );

      req.on('error', (err) => {
        resolve({ ok: false, error: err.message || 'Ошибка соединения при скачивании' });
      });
      req.end();
    });
  }

  createPrediction(opts: {
    spaceId: string;
    preset: PredictionPresetId;
    question: string;
    optionA: string;
    optionB: string;
    targetWorktreeId?: string;
    lockSeconds?: number;
  }): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (!this.snapshot.connected || !this.sendWs({ type: 'prediction.create', ...opts })) {
      throw new Error('Ставка не создана: нет связи с пати');
    }
  }

  placePredictionBet(opts: {
    spaceId: string;
    predictionId: string;
    outcome: PredictionOutcomeKey;
    amount: number;
  }): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (!this.snapshot.connected || !this.sendWs({ type: 'prediction.bet', ...opts })) {
      throw new Error('Ставка не принята: нет связи с пати');
    }
  }

  lockPrediction(spaceId: string, predictionId: string): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (!this.snapshot.connected || !this.sendWs({ type: 'prediction.lock', spaceId, predictionId })) {
      throw new Error('Нет связи с пати');
    }
  }

  resolvePrediction(
    spaceId: string,
    predictionId: string,
    winningOutcome: PredictionOutcomeKey,
  ): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (
      !this.snapshot.connected ||
      !this.sendWs({ type: 'prediction.resolve', spaceId, predictionId, winningOutcome })
    ) {
      throw new Error('Нет связи с пати');
    }
  }

  cancelPrediction(spaceId: string, predictionId: string): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (!this.snapshot.connected || !this.sendWs({ type: 'prediction.cancel', spaceId, predictionId })) {
      throw new Error('Нет связи с пати');
    }
  }

  newBingoCard(spaceId: string): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (!this.snapshot.connected || !this.sendWs({ type: 'bingo.new', spaceId })) {
      throw new Error('Нет связи с пати');
    }
  }

  toggleBingoCell(spaceId: string, cardId: string, cellIndex: number): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (!this.snapshot.connected || !this.sendWs({ type: 'bingo.toggle', spaceId, cardId, cellIndex })) {
      throw new Error('Нет связи с пати');
    }
  }

  editBingoCell(spaceId: string, cardId: string, cellIndex: number, text: string): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (!this.snapshot.connected || !this.sendWs({ type: 'bingo.edit', spaceId, cardId, cellIndex, text })) {
      throw new Error('Нет связи с пати');
    }
  }

  suggestPrompt(worktreeId: string, text: string): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (!this.snapshot.connected || !this.sendWs({ type: 'prompt.suggest', worktreeId, text })) {
      throw new Error('Предложение не отправлено: нет связи с пати');
    }
  }

  dismissPromptSuggestion(worktreeId: string, suggestionId: string): void {
    if (this.submissionsPaused()) return;
    if (!this.snapshot.connected) return;
    this.sendWs({ type: 'prompt.suggest.dismiss', worktreeId, suggestionId });
  }

  setPromptSuggestionsPaused(worktreeId: string, paused: boolean): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (!this.snapshot.connected || !this.sendWs({ type: 'prompt.suggest.pause', worktreeId, paused })) {
      throw new Error('Нет связи с пати');
    }
  }

  voteQuestionOption(opts: {
    worktreeId: string;
    requestId: string;
    fieldKey: string;
    optionValue: string;
    multiple?: boolean;
  }): void {
    if (this.submissionsPaused()) return;
    if (!this.snapshot.connected) return;
    this.sendWs({ type: 'question.vote', ...opts });
  }

  setChallengeOptIn(worktreeId: string, enabled: boolean): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (!this.snapshot.connected || !this.sendWs({ type: 'challenge.optin', worktreeId, enabled })) {
      throw new Error('Нет связи с пати');
    }
  }

  spinChallengeWheel(spaceId: string, worktreeId: string): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (!this.snapshot.connected || !this.sendWs({ type: 'challenge.spin', spaceId, worktreeId })) {
      throw new Error('Нет связи с пати');
    }
  }

  respondChallenge(
    spaceId: string,
    worktreeId: string,
    challengeId: string,
    action: 'accept' | 'skip' | 'complete',
  ): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (
      !this.snapshot.connected ||
      !this.sendWs({ type: 'challenge.respond', spaceId, worktreeId, challengeId, action })
    ) {
      throw new Error('Нет связи с пати');
    }
  }

  addChallengeItem(spaceId: string, text: string): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (!this.snapshot.connected || !this.sendWs({ type: 'challenge.item.add', spaceId, text })) {
      throw new Error('Нет связи с пати');
    }
  }

  removeChallengeItem(spaceId: string, itemId: string): void {
    if (this.submissionsPaused()) {
      throw new Error('Отправка приостановлена на время обновления.');
    }
    if (!this.snapshot.connected || !this.sendWs({ type: 'challenge.item.remove', spaceId, itemId })) {
      throw new Error('Нет связи с пати');
    }
  }

  sendSideComment(
    worktreeId: string,
    anchorType: 'message' | 'diff_line',
    anchorId: string,
    text: string,
    emoji?: string,
  ): void {
    if (!this.snapshot.connected || this.submissionsPaused() ||
        !this.sendWs({ type: 'side.comment', worktreeId, anchorType, anchorId, text, emoji })) {
      throw new Error('Комментарий не отправлен. Попробуй после подключения.');
    }
  }

  syncReviewComments(payload: ReviewSyncPayload): boolean {
    const spaceId = this.snapshot.activeSpaceId;
    if (!spaceId || !this.snapshot.connected || this.submissionsPaused()) return false;
    const meta = this.worktreeMetaByLocalId.get(payload.localWorktreeId);
    if (!meta || this.stateStore.getWorktreeVisibility(meta.path) === 'private') return false;

    const safeComments = payload.comments
      .filter((c) => !isSecretFile(c.reviewMeta.file))
      .map((c) => ({
        id: c.id,
        anchorId: c.anchorId,
        text: sanitizeReviewText(c.text, redactSecrets).slice(0, 1000),
        reviewMeta: {
          ...c.reviewMeta,
          ...(c.reviewMeta.suggestion
            ? { suggestion: sanitizeReviewText(c.reviewMeta.suggestion, redactSecrets).slice(0, 1000) }
            : {}),
        },
      }))
      .filter((c) => Boolean(c.text.trim()));

    return this.sendWs({
      type: 'review.sync',
      spaceId,
      localWorktreeId: payload.localWorktreeId,
      reviewId: payload.reviewId,
      stale: payload.stale,
      comments: safeComments,
    });
  }

  callRpc<T>(
    targetWorktreeId: string,
    method: RpcMethod,
    params: Record<string, unknown>,
    timeoutMs = 8000,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('Нет подключения к PartyVibe серверу'));
        return;
      }
      const reqId = `rpc_${crypto.randomUUID()}`;
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(reqId);
        reject(new Error('Таймаут ответа от владельца worktree'));
      }, timeoutMs);

      this.pendingRpcs.set(reqId, {
        resolve: resolve as (data: unknown) => void,
        reject,
        timer,
      });

      this.sendWs({
        type: 'rpc.request',
        reqId,
        targetWorktreeId,
        method,
        params,
      });
    });
  }

  private async handleIncomingRpc(
    msg: Extract<PartyWsServerMsg, { type: 'rpc.request' }>,
  ): Promise<void> {
    const meta = this.worktreeMetaByLocalId.get(msg.localWorktreeId);
    const socket = this.ws;
    const spaceId = this.snapshot.activeSpaceId;
    const visibility = meta && this.stateStore.getWorktreeVisibility(meta.path);
    if (!meta || (visibility !== 'party' && !(visibility === 'diff_only' && msg.method === 'git.fileDiff'))) {
      this.sendWs({
        type: 'rpc.response',
        reqId: msg.reqId,
        requesterUserId: msg.requesterUserId,
        ok: false,
        error: 'Worktree скрыт или не найден',
      });
      return;
    }
    const wtPath = meta.path;

    try {
      if (msg.method === 'git.exportSnapshot') {
        const snapshot = exportWorktreeSnapshot(wtPath, {
          ownerHandle: this.snapshot.user?.handle ?? 'friend',
          projectName: meta.projectName,
          worktreeName: meta.name,
          branch: meta.branch,
        });
        this.sendWs({
          type: 'rpc.response',
          reqId: msg.reqId,
          requesterUserId: msg.requesterUserId,
          ok: true,
          data: snapshot,
        });
        return;
      }

      if (msg.method === 'fs.tree') {
        const tree = listFileTree(wtPath, 4, true);
        this.sendWs({
          type: 'rpc.response',
          reqId: msg.reqId,
          requesterUserId: msg.requesterUserId,
          ok: true,
          data: tree,
        });
        return;
      }

      if (msg.method === 'fs.read') {
        const relPath = String(msg.params.relPath ?? '');
        if (isSecretFile(relPath)) {
          this.sendWs({
            type: 'rpc.response',
            reqId: msg.reqId,
            requesterUserId: msg.requesterUserId,
            ok: false,
            error: 'Файл скрыт политикой приватности (.env / секрет)',
          });
          return;
        }
        const file = readWorktreeFile(wtPath, relPath);
        this.sendWs({
          type: 'rpc.response',
          reqId: msg.reqId,
          requesterUserId: msg.requesterUserId,
          ok: true,
          data: {
            content: redactSecrets(file.content),
            isBinary: file.isBinary,
          },
        });
        return;
      }

      if (msg.method === 'media.read') {
        if (!this.agentMediaStore) {
          this.sendWs({
            type: 'rpc.response',
            reqId: msg.reqId,
            requesterUserId: msg.requesterUserId,
            ok: false,
            error: 'Медиахранилище недоступно',
          });
          return;
        }
        const mediaId = typeof msg.params.mediaId === 'string' ? msg.params.mediaId.trim() : '';
        const relPath = typeof msg.params.relPath === 'string' ? msg.params.relPath.trim() : '';
        const offset = typeof msg.params.offset === 'number' ? msg.params.offset : 0;
        const length = typeof msg.params.length === 'number' ? msg.params.length : undefined;

        const resolved = mediaId
          ? this.agentMediaStore.resolveRegisteredMedia(mediaId, msg.localWorktreeId)
          : relPath
            ? this.agentMediaStore.resolveWorktreeMedia(wtPath, relPath)
            : null;
        if (!resolved) {
          this.sendWs({
            type: 'rpc.response',
            reqId: msg.reqId,
            requesterUserId: msg.requesterUserId,
            ok: false,
            error: 'Укажите mediaId или relPath',
          });
          return;
        }
        const chunk = this.agentMediaStore.readMediaChunk(resolved, offset, length);
        if (
          this.ws !== socket ||
          this.snapshot.activeSpaceId !== spaceId ||
          this.worktreeMetaByLocalId.get(msg.localWorktreeId)?.path !== wtPath ||
          this.stateStore.getWorktreeVisibility(wtPath) !== 'party'
        ) {
          return;
        }
        this.sendWs({
          type: 'rpc.response',
          reqId: msg.reqId,
          requesterUserId: msg.requesterUserId,
          ok: true,
          data: chunk,
        });
        return;
      }

      if (msg.method === 'git.fileDiff') {
        const relPath = String(msg.params.relPath ?? '');
        if (isSecretFile(relPath)) {
          this.sendWs({
            type: 'rpc.response',
            reqId: msg.reqId,
            requesterUserId: msg.requesterUserId,
            ok: false,
            error: 'Diff скрыт политикой приватности (.env / секрет)',
          });
          return;
        }
        // Never let a peer classify an unchanged file as newly added.
        const changed = (await getDiffSummary(wtPath)).find((file) => file.path === relPath);
        if (!changed || changed.isSecret) throw new Error('Diff недоступен');
        const detail = await getFileDiff(wtPath, relPath, changed.status);
        if (this.ws !== socket || this.snapshot.activeSpaceId !== spaceId ||
            this.worktreeMetaByLocalId.get(msg.localWorktreeId)?.path !== wtPath ||
            visibility !== this.stateStore.getWorktreeVisibility(wtPath)) return;
        this.sendWs({
          type: 'rpc.response',
          reqId: msg.reqId,
          requesterUserId: msg.requesterUserId,
          ok: true,
          data: {
            ...detail,
            unifiedDiff: redactSecrets(detail.unifiedDiff),
            oldContent: visibility === 'party' ? redactSecrets(detail.oldContent) : '',
            newContent: visibility === 'party' ? redactSecrets(detail.newContent) : '',
          },
        });
      }
    } catch {
      if (this.ws !== socket || this.snapshot.activeSpaceId !== spaceId) return;
      this.sendWs({
        type: 'rpc.response',
        reqId: msg.reqId,
        requesterUserId: msg.requesterUserId,
        ok: false,
        error: 'Файл или diff недоступен',
      });
    }
  }
}
