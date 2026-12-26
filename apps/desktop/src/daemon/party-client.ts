import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import {
  isSecretFile,
  redactAgentEvent,
  redactSecrets,
  type AgentEvent,
  type CanvasStroke,
  type DiffFileStatus,
  type DiffFileSummary,
  type IceServerConfig,
  type PartySessionSnapshot,
  type PartyWsClientMsg,
  type PartyWsServerMsg,
  type PublishedWorktreePayload,
  type RemoteExecRequest,
  type RpcMethod,
  type SharedPort,
  type StreamInfo,
  type WatcherActivity,
} from '@partyvibe/shared';
import { listFileTree, readWorktreeFile } from './fs-service';
import {
  exportWorktreeSnapshot,
  getDiffSummary,
  getFileDiff,
  listWorktrees,
  readPackageScripts,
} from './git-service';
import type { LocalStateStore } from './store';
import type { TunnelHttpResponse } from './tunnel-proxy';

interface PendingRpc {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class PartyNetworkClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private pendingRpcs = new Map<string, PendingRpc>();
  private pendingTunnelReqs = new Map<
    string,
    { resolve: (res: TunnelHttpResponse) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private worktreeMetaByLocalId = new Map<
    string,
    { path: string; projectName: string; name: string; branch: string }
  >();
  private sharedPortsByLocalId = new Map<string, SharedPort[]>();
  private snapshot: PartySessionSnapshot;

  constructor(
    private readonly stateStore: LocalStateStore,
    private readonly onServerMessage: (msg: PartyWsServerMsg) => void,
    private readonly onSnapshotChange: (snapshot: PartySessionSnapshot) => void,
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

  private emitSnapshot(): void {
    this.onSnapshotChange({ ...this.snapshot });
  }

  private getBaseUrl(): string {
    return this.stateStore.getState().party.serverUrl.replace(/\/+$/, '');
  }

  private getToken(): string | null {
    return this.stateStore.getState().party.token;
  }

  private async apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
    const token = this.getToken();
    const headers: Record<string, string> = {
      ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
    const res = await fetch(`${this.getBaseUrl()}${path}`, {
      ...init,
      headers,
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(String(body.error ?? `HTTP ${res.status}`));
    }
    return body as T;
  }

  async initAutoConnect(): Promise<void> {
    const token = this.getToken();
    if (!token) return;
    try {
      const { snapshot } = await this.apiFetch<{
        snapshot: Omit<PartySessionSnapshot, 'connected' | 'serverUrl' | 'activeSpaceId'>;
      }>('/me');
      this.applyServerSnapshot(snapshot);
      this.connectWs();
    } catch {
      // server might be offline locally; keep token for manual reconnect
    }
  }

  async login(
    serverUrl: string,
    username: string,
    password?: string,
  ): Promise<PartySessionSnapshot> {
    const cleanUrl = serverUrl.trim().replace(/\/+$/, '') || 'http://127.0.0.1:4780';
    this.stateStore.setPartyConfig({ serverUrl: cleanUrl });
    this.snapshot.serverUrl = cleanUrl;

    const { token, snapshot } = await this.apiFetch<{
      token: string;
      snapshot: Omit<PartySessionSnapshot, 'connected' | 'serverUrl' | 'activeSpaceId'>;
    }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });

    const firstSpaceId = snapshot.spaces[0]?.id ?? null;
    this.stateStore.setPartyConfig({ token, activeSpaceId: firstSpaceId });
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
      this.stateStore.setPartyConfig({ activeSpaceId });
    }
    this.snapshot = {
      ...this.snapshot,
      ...data,
      activeSpaceId,
    };
    this.emitSnapshot();
  }

  private sendWs(msg: PartyWsClientMsg): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  connectWs(): void {
    const token = this.getToken();
    if (!token) return;
    this.disconnectWs();

    const wsUrl = this.getBaseUrl().replace(/^http/i, 'ws') + `/ws?token=${encodeURIComponent(token)}`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.on('open', () => {
      this.snapshot.connected = true;
      this.emitSnapshot();
      void this.publishAllLocalWorktrees();

      this.pingTimer = setInterval(() => {
        this.sendWs({ type: 'ping', ts: Date.now() });
      }, 25_000);
    });

    ws.on('message', (raw) => {
      let msg: PartyWsServerMsg;
      try {
        msg = JSON.parse(raw.toString()) as PartyWsServerMsg;
      } catch {
        return;
      }

      if (msg.type === 'state.sync') {
        this.applyServerSnapshot(msg.snapshot);
        return;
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

      this.onServerMessage(msg);
    });

    ws.on('close', () => {
      this.snapshot.connected = false;
      this.emitSnapshot();
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (this.getToken()) {
        this.reconnectTimer = setTimeout(() => this.connectWs(), 4000);
      }
    });

    ws.on('error', () => {
      // handled by close
    });
  }

  disconnectWs(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.snapshot.connected = false;
  }

  getSharedPorts(localWorktreeId: string): SharedPort[] {
    return this.sharedPortsByLocalId.get(localWorktreeId) ?? [];
  }

  sharePort(localWorktreeId: string, port: number, label?: string): SharedPort[] {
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
    this.worktreeMetaByLocalId.clear();

    for (const proj of projects) {
      try {
        const wts = await listWorktrees(proj.rootPath, proj.id, (p) =>
          this.stateStore.getWorktreeVisibility(p),
        );
        for (const wt of wts) {
          this.worktreeMetaByLocalId.set(wt.id, {
            path: wt.path,
            projectName: proj.name,
            name: wt.name,
            branch: wt.branch,
          });
          if (wt.visibility === 'private') continue;
          const diffSummary = await getDiffSummary(wt.path);
          const whitelistedScripts = readPackageScripts(wt.path);
          payloads.push({
            localId: wt.id,
            projectName: proj.name,
            name: wt.name,
            branch: wt.branch,
            visibility: wt.visibility,
            agentStatus: 'idle',
            diffSummary,
            sharedPorts: this.sharedPortsByLocalId.get(wt.id) ?? [],
            whitelistedScripts,
          });
        }
      } catch {
        // skip unreadable project
      }
    }

    this.sendWs({ type: 'worktree.publish', spaceId, worktrees: payloads });
  }

  emitLocalAgentEvent(localWorktreeId: string, event: AgentEvent): void {
    const spaceId = this.snapshot.activeSpaceId;
    if (!spaceId || !this.snapshot.connected) return;
    const meta = this.worktreeMetaByLocalId.get(localWorktreeId);
    if (meta && this.stateStore.getWorktreeVisibility(meta.path) !== 'party') return;

    this.sendWs({
      type: 'agent.event',
      spaceId,
      localWorktreeId,
      event: redactAgentEvent(event),
    });
  }

  emitLocalDiffUpdate(localWorktreeId: string, diffSummary: DiffFileSummary[]): void {
    const spaceId = this.snapshot.activeSpaceId;
    if (!spaceId || !this.snapshot.connected) return;
    const meta = this.worktreeMetaByLocalId.get(localWorktreeId);
    if (meta && this.stateStore.getWorktreeVisibility(meta.path) === 'private') return;

    this.sendWs({
      type: 'diff.update',
      spaceId,
      localWorktreeId,
      diffSummary,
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

  voiceSignal(
    spaceId: string,
    targetUserId: string,
    signalType: 'offer' | 'answer' | 'ice',
    payload: unknown,
  ): void {
    this.sendWs({ type: 'voice.signal', spaceId, targetUserId, signalType, payload });
  }

  requestRemoteExec(targetWorktreeId: string, scriptName: string): void {
    this.sendWs({ type: 'exec.request', targetWorktreeId, scriptName });
  }

  respondRemoteExec(request: RemoteExecRequest, approved: boolean): void {
    this.sendWs({
      type: 'exec.decision',
      execId: request.execId,
      requesterUserId: request.requesterUserId,
      worktreeId: request.worktreeId,
      approved,
    });

    if (!approved) return;

    const meta = this.worktreeMetaByLocalId.get(request.localWorktreeId);
    if (!meta) return;

    const scripts = readPackageScripts(meta.path);
    if (!scripts.includes(request.scriptName)) return;

    const child = spawn('npm', ['run', request.scriptName], {
      cwd: meta.path,
      shell: process.platform === 'win32',
      windowsHide: true,
      env: process.env,
    });

    const sendChunk = (chunk: string, done = false, exitCode?: number) => {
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
    child.on('error', (err) => {
      sendChunk(`\n[error: ${err.message}]\n`, true, 1);
    });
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
      const reqId = `tun_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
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
    const allowed = (this.sharedPortsByLocalId.get(msg.localWorktreeId) ?? []).some(
      (p) => p.port === msg.port,
    );
    if (!allowed) {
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
      const targetUrl = `http://127.0.0.1:${msg.port}${msg.path.startsWith('/') ? msg.path : `/${msg.path}`}`;
      const res = await fetch(targetUrl, {
        method: msg.method,
        headers: msg.headers,
        body:
          msg.bodyBase64 && msg.method !== 'GET' && msg.method !== 'HEAD'
            ? Buffer.from(msg.bodyBase64, 'base64')
            : undefined,
      });
      const buf = Buffer.from(await res.arrayBuffer());
      const capped = buf.subarray(0, 6 * 1024 * 1024);
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k] = v;
      });
      this.sendWs({
        type: 'tunnel.http.res',
        reqId: msg.reqId,
        requesterUserId: msg.requesterUserId,
        status: res.status,
        headers,
        bodyBase64: capped.toString('base64'),
      });
    } catch (err: unknown) {
      this.sendWs({
        type: 'tunnel.http.res',
        reqId: msg.reqId,
        requesterUserId: msg.requesterUserId,
        status: 502,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
        bodyBase64: Buffer.from(
          `Не удалось подключиться к локальному порту :${msg.port} (${err instanceof Error ? err.message : String(err)})`,
        ).toString('base64'),
      });
    }
  }

  watchRemoteWorktree(worktreeId: string | null, activity?: WatcherActivity): void {
    this.sendWs({ type: 'worktree.watch', worktreeId, activity });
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
    this.sendWs({ type: 'party.chat', spaceId, text });
  }

  sendSideComment(
    worktreeId: string,
    anchorType: 'message' | 'diff_line',
    anchorId: string,
    text: string,
    emoji?: string,
  ): void {
    this.sendWs({ type: 'side.comment', worktreeId, anchorType, anchorId, text, emoji });
  }

  callRpc<T>(
    targetWorktreeId: string,
    method: RpcMethod,
    params: Record<string, unknown>,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('Нет подключения к PartyVibe серверу'));
        return;
      }
      const reqId = `rpc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(reqId);
        reject(new Error('Таймаут ответа от владельца worktree'));
      }, 8000);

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
    if (!meta || this.stateStore.getWorktreeVisibility(meta.path) === 'private') {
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
        const tree = listFileTree(wtPath);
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

      if (msg.method === 'git.fileDiff') {
        const relPath = String(msg.params.relPath ?? '');
        const status = (msg.params.status as DiffFileStatus) ?? 'M';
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
        const detail = await getFileDiff(wtPath, relPath, status);
        this.sendWs({
          type: 'rpc.response',
          reqId: msg.reqId,
          requesterUserId: msg.requesterUserId,
          ok: true,
          data: {
            ...detail,
            unifiedDiff: redactSecrets(detail.unifiedDiff),
            oldContent: redactSecrets(detail.oldContent),
            newContent: redactSecrets(detail.newContent),
          },
        });
      }
    } catch (err: unknown) {
      this.sendWs({
        type: 'rpc.response',
        reqId: msg.reqId,
        requesterUserId: msg.requesterUserId,
        ok: false,
        error: err instanceof Error ? err.message : 'Ошибка выполнения RPC',
      });
    }
  }
}
