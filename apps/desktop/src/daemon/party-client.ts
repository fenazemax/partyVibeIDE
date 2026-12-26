import WebSocket from 'ws';
import {
  isSecretFile,
  redactAgentEvent,
  redactSecrets,
  type AgentEvent,
  type DiffFileStatus,
  type DiffFileSummary,
  type PartySessionSnapshot,
  type PartyWsClientMsg,
  type PartyWsServerMsg,
  type PublishedWorktreePayload,
  type RpcMethod,
} from '@partyvibe/shared';
import { listFileTree, readWorktreeFile } from './fs-service';
import { getDiffSummary, getFileDiff, listWorktrees } from './git-service';
import type { LocalStateStore } from './store';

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
  private worktreePathByLocalId = new Map<string, string>();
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
      'Content-Type': 'application/json',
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

  async login(serverUrl: string, username: string): Promise<PartySessionSnapshot> {
    const cleanUrl = serverUrl.trim().replace(/\/+$/, '') || 'http://127.0.0.1:4780';
    this.stateStore.setPartyConfig({ serverUrl: cleanUrl });
    this.snapshot.serverUrl = cleanUrl;

    const { token, snapshot } = await this.apiFetch<{
      token: string;
      snapshot: Omit<PartySessionSnapshot, 'connected' | 'serverUrl' | 'activeSpaceId'>;
    }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username }),
    });

    const firstSpaceId = snapshot.spaces[0]?.id ?? null;
    this.stateStore.setPartyConfig({ token, activeSpaceId: firstSpaceId });
    this.snapshot.activeSpaceId = firstSpaceId;
    this.applyServerSnapshot(snapshot);
    this.connectWs();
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

  async publishAllLocalWorktrees(): Promise<void> {
    const spaceId = this.snapshot.activeSpaceId;
    if (!spaceId || !this.snapshot.connected) return;

    const projects = this.stateStore.getState().projects;
    const payloads: PublishedWorktreePayload[] = [];
    this.worktreePathByLocalId.clear();

    for (const proj of projects) {
      try {
        const wts = await listWorktrees(proj.rootPath, proj.id, (p) =>
          this.stateStore.getWorktreeVisibility(p),
        );
        for (const wt of wts) {
          this.worktreePathByLocalId.set(wt.id, wt.path);
          if (wt.visibility === 'private') continue;
          const diffSummary = await getDiffSummary(wt.path);
          payloads.push({
            localId: wt.id,
            projectName: proj.name,
            name: wt.name,
            branch: wt.branch,
            visibility: wt.visibility,
            agentStatus: 'idle',
            diffSummary,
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
    const wtPath = this.worktreePathByLocalId.get(localWorktreeId);
    if (wtPath && this.stateStore.getWorktreeVisibility(wtPath) !== 'party') return;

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
    const wtPath = this.worktreePathByLocalId.get(localWorktreeId);
    if (wtPath && this.stateStore.getWorktreeVisibility(wtPath) === 'private') return;

    this.sendWs({
      type: 'diff.update',
      spaceId,
      localWorktreeId,
      diffSummary,
    });
  }

  watchRemoteWorktree(worktreeId: string | null): void {
    this.sendWs({ type: 'worktree.watch', worktreeId });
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
    const wtPath = this.worktreePathByLocalId.get(msg.localWorktreeId);
    if (!wtPath || this.stateStore.getWorktreeVisibility(wtPath) === 'private') {
      this.sendWs({
        type: 'rpc.response',
        reqId: msg.reqId,
        requesterUserId: msg.requesterUserId,
        ok: false,
        error: 'Worktree скрыт или не найден',
      });
      return;
    }

    try {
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
