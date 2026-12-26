import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Code2,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Globe,
  MessageSquarePlus,
  Pencil,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Wrench,
  X,
} from 'lucide-react';
import type { AgentType } from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import { ChatCanvasOverlay, type DrawTool } from './ChatCanvasOverlay';
import { StreamPickerModal } from './StreamPickerModal';
import { WorktreeTerminals } from './TerminalView';
import { UserAvatar } from './UserAvatar';

const QUICK_EMOJIS = ['🔥', '👀', '👍', '🐛'];
const CANVAS_COLORS = ['#e85d2a', '#f3f1ea', '#38c172', '#d9a036'];

const ACTIVITY_LABELS: Record<string, string> = {
  chat: 'смотрит чат',
  diff: 'смотрит Diff',
  files: 'смотрит файлы',
  stream: 'смотрит стрим',
  drawing: 'рисует на холсте',
};

const DEFAULT_MODELS: Array<{ id: string; label: string }> = [
  { id: '', label: 'Модель: по умолчанию' },
];

type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh';
const EFFORT_LEVELS: Array<{ id: EffortLevel; short: string }> = [
  { id: 'low', short: 'Low' },
  { id: 'medium', short: 'Med' },
  { id: 'high', short: 'High' },
  { id: 'xhigh', short: 'XHigh' },
];

interface ModelFamily {
  baseId: string;
  label: string;
  variants: Partial<Record<EffortLevel, string>>;
  directId?: string;
}

function groupModelsIntoFamilies(models: Array<{ id: string; label: string }>): ModelFamily[] {
  const families: ModelFamily[] = [];
  const byBase = new Map<string, ModelFamily>();
  for (const m of models) {
    if (!m.id) {
      families.push({ baseId: '', label: m.label, variants: {}, directId: '' });
      continue;
    }
    const idMatch = m.id.match(/^(.+)-(low|medium|high|xhigh)$/i);
    if (idMatch) {
      const baseId = idMatch[1]!;
      const eff = idMatch[2]!.toLowerCase() as EffortLevel;
      const cleanLabel = m.label.replace(/\s*\((Low|Medium|High|XHigh)\)\s*$/i, '').trim() || baseId;
      let fam = byBase.get(baseId);
      if (!fam) {
        fam = { baseId, label: cleanLabel, variants: {} };
        byBase.set(baseId, fam);
        families.push(fam);
      }
      fam.variants[eff] = m.id;
    } else {
      families.push({ baseId: m.id, label: m.label, variants: {}, directId: m.id });
    }
  }
  return families;
}

function resolveModelForFamily(fam: ModelFamily, effort: EffortLevel): string {
  if (fam.directId !== undefined) return fam.directId;
  if (fam.variants[effort]) return fam.variants[effort]!;
  return (
    fam.variants.medium ??
    fam.variants.high ??
    fam.variants.low ??
    fam.variants.xhigh ??
    fam.baseId
  );
}

export function AgentWorkspace() {
  const {
    activeWorktree,
    activeRemoteWorktree,
    party,
    agents,
    selectedAgent,
    selectedModel,
    selectedEffort,
    setSelectedAgent,
    setSelectedModel,
    setSelectedEffort,
    centerMode,
    setCenterMode,
    chatEventsByWorktree,
    agentStatusByWorktree,
    sideCommentsByWorktree,
    canvasStrokesByWorktree,
    canvasCursorsByWorktree,
    canvasPinsByWorktree,
    sharedPortsByLocalId,
    pendingExecRequests,
    broadcastingWorktreeId,
    broadcastingInfo,
    sendPrompt,
    stopAgent,
    addProject,
    createNewProject,
    partySendChat,
    partySendSideComment,
    commitCanvasStroke,
    clearCanvas,
    addCanvasPin,
    deleteCanvasPin,
    shareLocalPort,
    unshareLocalPort,
    openFriendTunnel,
    checkoutRemoteSnapshot,
    requestRemoteExec,
    respondRemoteExec,
    startWindowStream,
    stopWindowStream,
    watchRemoteStream,
    updateWatcherActivity,
  } = useAdeStore();

  const draftKey = activeRemoteWorktree
    ? `space:${party?.serverUrl}:${party?.user?.id}:${party?.activeSpaceId}` : activeWorktree?.id ?? '';
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const prompt = drafts[draftKey] ?? '';
  const setPrompt = (text: string) => setDrafts((prev) => ({ ...prev, [draftKey]: text }));
  const [newName, setNewName] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [commentingAnchor, setCommentingAnchor] = useState<string | null>(null);
  const [commentText, setCommentText] = useState('');
  const [drawTool, setDrawTool] = useState<DrawTool>('off');
  const [drawColor, setDrawColor] = useState(CANVAS_COLORS[0]!);
  const [hideDrawings, setHideDrawings] = useState(false);
  const [showPortForm, setShowPortForm] = useState(false);
  const [showStreamPicker, setShowStreamPicker] = useState(false);
  const [portInput, setPortInput] = useState('5173');
  const [selectedScript, setSelectedScript] = useState('');
  const [modelsByAgent, setModelsByAgent] = useState<
    Partial<Record<AgentType, Array<{ id: string; label: string }>>>
  >({});
  const [loadingModels, setLoadingModels] = useState(false);
  const modelsRequest = useRef(0);
  const [modelError, setModelError] = useState('');
  const [customModelMode, setCustomModelMode] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const loadModels = (agent: AgentType, forceRefresh = false) => {
    if (agent === 'pty') return;
    const request = ++modelsRequest.current;
    setModelError('');
    setLoadingModels(true);
    void window.partyvibe
      .fetchAgentModels(agent, forceRefresh, activeWorktree?.path)
      .then((list) => {
        if (request === modelsRequest.current && list.length > 0) {
          setModelsByAgent((prev) => ({ ...prev, [agent]: list }));
        }
      })
      .catch((err) => {
        if (request === modelsRequest.current) setModelError(String(err));
      })
      .finally(() => { if (request === modelsRequest.current) setLoadingModels(false); });
  };

  useEffect(() => {
    ++modelsRequest.current;
    setModelError('');
    setLoadingModels(false);
    if (!agents.length || selectedAgent === 'pty' || !activeWorktree) return;
    setCustomModelMode(false);
    if (selectedAgent === 'opencode') setModelsByAgent((prev) => ({ ...prev, opencode: undefined }));
    if (selectedAgent === 'opencode' || !modelsByAgent[selectedAgent]) {
      loadModels(selectedAgent, false);
    }
  }, [selectedAgent, activeWorktree?.id, agents.length]);

  const nativeKey = activeWorktree && selectedAgent === 'opencode' ? `opencode:${activeWorktree.id}` : null;
  useEffect(() => {
    if (!nativeKey || !activeWorktree || useAdeStore.getState().chatEventsByWorktree[nativeKey]) return;
    let active = true;
    void window.partyvibe.openCodeHistory(activeWorktree.id, activeWorktree.path).then((events) => {
      if (!active) return;
      useAdeStore.setState((s) => {
        const recent = s.chatEventsByWorktree[nativeKey];
        if (recent?.length === 0) return s; // The user explicitly started a new chat.
        const seen = new Set(recent?.map((event) => event.id));
        return { chatEventsByWorktree: { ...s.chatEventsByWorktree,
          [nativeKey]: [...events.filter((event) => !seen.has(event.id)), ...(recent ?? [])] } };
      });
    }).catch(() => {
      if (active) useAdeStore.getState().setToast('Не удалось открыть сессию OpenCode. Доступен новый чат.');
    });
    return () => { active = false; };
  }, [nativeKey]);

  const availableModels = modelsByAgent[selectedAgent] ?? DEFAULT_MODELS;
  const modelFamilies: ModelFamily[] = selectedAgent === 'opencode'
    ? availableModels.map(({ id, label }) => ({ baseId: id, directId: id, label, variants: {} }))
    : groupModelsIntoFamilies(availableModels);
  const currentFamily =
    modelFamilies.find(
      (f) =>
        f.directId === selectedModel ||
        f.baseId === selectedModel ||
        Object.values(f.variants).includes(selectedModel),
    ) ?? null;
  const effortIndex = Math.max(
    0,
    EFFORT_LEVELS.findIndex((e) => e.id === selectedEffort),
  );

  const currentWorktreeId = activeRemoteWorktree?.id ?? activeWorktree?.id ?? null;
  const activeSpace = party?.spaces.find((s) => s.id === party.activeSpaceId) ?? null;
  const myPublishedWorktree =
    activeWorktree && party?.user
      ? activeSpace?.worktrees.find((w) => w.ownerId === party.user!.id && w.localId === activeWorktree.id) ??
        null
      : null;
  const globalCanvasWorktreeId = activeRemoteWorktree?.id ?? myPublishedWorktree?.id ?? activeWorktree?.id ?? null;
  const liveWatchers = activeRemoteWorktree
    ? activeRemoteWorktree.watchers
    : myPublishedWorktree?.watchers ?? [];
  const isBroadcastingThisWt = Boolean(
    activeWorktree && broadcastingWorktreeId === activeWorktree.id && broadcastingInfo?.active,
  );
  const events = currentWorktreeId ? chatEventsByWorktree[nativeKey ?? currentWorktreeId] ?? [] : [];
  const comments = globalCanvasWorktreeId ? sideCommentsByWorktree[globalCanvasWorktreeId] ?? [] : [];
  const canvasStrokes = globalCanvasWorktreeId
    ? canvasStrokesByWorktree[globalCanvasWorktreeId] ?? []
    : [];
  const canvasCursors = globalCanvasWorktreeId
    ? canvasCursorsByWorktree[globalCanvasWorktreeId] ?? []
    : [];
  const canvasPins = globalCanvasWorktreeId
    ? canvasPinsByWorktree[globalCanvasWorktreeId] ?? []
    : [];
  const mySharedPorts = activeWorktree ? sharedPortsByLocalId[activeWorktree.id] ?? [] : [];
  const status = currentWorktreeId
    ? activeRemoteWorktree
      ? activeRemoteWorktree.agentStatus
      : agentStatusByWorktree[currentWorktreeId] ?? 'idle'
    : 'idle';
  const isRunning = status === 'thinking' || status === 'tool_running' || status === 'waiting_approval';
  const canShare = party?.connected && myPublishedWorktree?.isOnline && activeWorktree?.visibility === 'party';
  const canSubmit = activeRemoteWorktree ? party?.connected : agents.length && !isRunning && selectedAgent !== 'pty';

  useEffect(() => {
    setCommentingAnchor(null);
    setCommentText('');
    setSelectedScript('');
    setShowPortForm(false);
    setShowStreamPicker(false);
  }, [currentWorktreeId, party?.activeSpaceId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [events.length]);

  // Empty state (no local or remote worktree selected)
  if (!activeWorktree && !activeRemoteWorktree) {
    return (
      <section className="flex h-full items-center justify-center bg-[var(--bg-canvas)] px-8">
        <WorktreeTerminals key="terminals" panel="agent" />
        <div className="w-full max-w-md space-y-5">
          <div className="space-y-2">
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              Открой проект для работы с агентом
            </h1>
            <p className="text-[14px] leading-relaxed text-[var(--text-secondary)]">
              Каждый проект получает собственный Git и конфигурацию SpannerCG автоматически.
              Создавай отдельные worktree под задачи или переключись во вкладку «Пати» слева.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void addProject()}
              className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2.5 text-[14px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)]"
            >
              <FolderPlus className="h-4 w-4" />
              Открыть папку
            </button>
            <button
              type="button"
              onClick={() => setShowCreateForm((v) => !v)}
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] px-4 py-2.5 text-[14px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:bg-[var(--bg-elevated)]"
            >
              <Plus className="h-4 w-4" />
              Новый проект
            </button>
          </div>

          {showCreateForm && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!newName.trim()) return;
                void createNewProject(newName);
                setNewName('');
                setShowCreateForm(false);
              }}
              className="flex gap-2 border-t border-[var(--border-hairline)] pt-4"
            >
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Имя папки проекта, например my-party-app"
                autoFocus
                className="flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-[14px] font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                Выбрать место
              </button>
            </form>
          )}
        </div>
      </section>
    );
  }

  const isSpectator = Boolean(activeRemoteWorktree);
  const pendingApprovals = pendingExecRequests.flatMap((req) => {
    const target = activeSpace?.worktrees.find((w) => w.id === req.worktreeId);
    return target ? [{ req, target }] : [];
  });

  const handleSubmit = async () => {
    if (!prompt.trim() || !canSubmit) return;
    const text = prompt;
    try {
      if (isSpectator) await partySendChat(text);
      else await sendPrompt(text);
      setDrafts((prev) => prev[draftKey] === text ? { ...prev, [draftKey]: '' } : prev);
    } catch (error) {
      useAdeStore.getState().setToast(String(error));
    }
  };

  const handleSendComment = async (anchorId: string) => {
    if (!commentText.trim()) return;
    await partySendSideComment('message', anchorId, commentText.trim());
    setCommentText('');
    setCommentingAnchor(null);
  };

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Incoming Remote Exec Approval Banner (for owner) */}
      {!isSpectator && pendingApprovals.length > 0 && (
        <div className="max-h-[35%] overflow-y-auto divide-y divide-[var(--border-hairline)] border-b border-[var(--accent)]/30 bg-[var(--accent-soft)]">
          {pendingApprovals.map(({ req, target }) => (
            <div
              key={req.execId}
              className="flex flex-wrap items-center justify-between gap-3 px-5 py-2 text-[13px]"
            >
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <b>{req.requesterHandle}</b> просит запустить{' '}
                <code className="font-mono-code text-[var(--accent)]">npm run {req.scriptName}</code>
                <span className="block">{target.projectName} / {target.name} · {target.branch}</span>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void respondRemoteExec(req, true)}
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--sem-add)] px-2.5 py-1 text-[12px] font-medium text-[#111210]"
                >
                  <Check className="h-3.5 w-3.5" />
                  Разрешить
                </button>
                <button
                  type="button"
                  onClick={() => void respondRemoteExec(req, false)}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] px-2.5 py-1 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
                >
                  <X className="h-3.5 w-3.5" />
                  Отклонить
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Spectator banner with calm grouped actions */}
      {activeRemoteWorktree && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--accent)]/25 bg-[var(--accent-soft)] px-5 py-2.5 text-[13px]">
          <div className="flex flex-wrap items-center gap-2 text-[var(--text-primary)]">
            <Eye className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            <span>
              Наблюдение за <b>{activeRemoteWorktree.ownerHandle}</b>
            </span>
            <span className="text-[var(--text-secondary)]">
              {activeRemoteWorktree.isOnline ? 'Только чтение' : 'Офлайн, показан кеш чата'}
            </span>
            <button type="button" className="rounded-md border border-[var(--border-strong)] px-2 py-1 hover:bg-[var(--bg-hover)]"
              onClick={() => {
                const store = useAdeStore.getState();
                const last = localStorage.getItem('partyvibe:lastWorktree');
                const local = store.projects.flatMap((p) => store.worktreesByProject[p.id] ?? []);
                void store.selectWorktree(local.find((w) => w.id === last) ?? local[0] ?? null);
              }}>К своему проекту</button>
          </div>

          {activeRemoteWorktree.isOnline && activeRemoteWorktree.visibility === 'party' && (
            <div className="flex flex-wrap items-center gap-3">
              {activeRemoteWorktree.streamInfo?.active && (
                <div className="inline-flex items-center overflow-hidden rounded-md bg-[var(--bg-elevated)] ring-1 ring-[var(--accent)]/50">
                  <button
                    type="button"
                    onClick={() =>
                      watchRemoteStream(
                        activeRemoteWorktree.id,
                        `${activeRemoteWorktree.ownerHandle.split('#')[0]} · ${activeRemoteWorktree.streamInfo!.title}`,
                        false,
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[13px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:bg-[var(--bg-hover)]"
                    title={`Смотреть стрим: ${activeRemoteWorktree.streamInfo.title}`}
                  >
                    <Radio className="h-3.5 w-3.5 animate-pulse text-[var(--accent)]" />
                    <span>Стрим</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      watchRemoteStream(
                        activeRemoteWorktree.id,
                        `${activeRemoteWorktree.ownerHandle.split('#')[0]} · ${activeRemoteWorktree.streamInfo!.title}`,
                        true,
                      )
                    }
                    className="border-l border-[var(--border-hairline)] px-2 py-1 text-[13px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    title="Открыть в плавающем мини-окне (PiP)"
                  >
                    PiP
                  </button>
                </div>
              )}

              {activeRemoteWorktree.sharedPorts.map((sp) => (
                <button
                  key={sp.port}
                  type="button"
                  onClick={() => void openFriendTunnel(sp.port)}
                  className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:text-[var(--accent)]"
                  title="Открыть dev-сервер друга во встроенном браузере"
                >
                  <Globe className="h-3.5 w-3.5 text-[var(--sem-add)]" />
                  <span>{sp.label}</span>
                </button>
              ))}

              <button
                type="button"
                onClick={() => void checkoutRemoteSnapshot()}
                className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:text-[var(--accent)]"
                title="Скачать текущее состояние worktree друга к себе и запустить локально"
              >
                <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>Забрать к себе</span>
              </button>

              {activeRemoteWorktree.whitelistedScripts.length > 0 && (
                <div className="flex items-center gap-1.5 border-l border-[var(--border-hairline)] pl-3">
                  <select
                    value={selectedScript || activeRemoteWorktree.whitelistedScripts[0] || ''}
                    onChange={(e) => setSelectedScript(e.target.value)}
                    aria-label="Скрипт для запуска"
                    className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 font-mono-code text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  >
                    {activeRemoteWorktree.whitelistedScripts.map((sc) => (
                      <option key={sc} value={sc}>
                        npm run {sc}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      void requestRemoteExec(
                        selectedScript || activeRemoteWorktree.whitelistedScripts[0]!,
                      )
                    }
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-[var(--accent)] text-white transition-colors duration-150 hover:bg-[var(--accent-hover)]"
                    title="Запросить запуск скрипта у владельца"
                  >
                    <Play className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Workspace sub-header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-2">
        <div className="flex min-w-0 items-center gap-3">
          <h2 className="truncate text-[16px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
            {activeRemoteWorktree ? activeRemoteWorktree.name : activeWorktree!.name}
          </h2>
          <span className="flex min-w-0 items-center gap-1.5 font-mono-code text-[13px] text-[var(--text-secondary)]">
            <GitBranch className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span className="truncate">{activeRemoteWorktree ? activeRemoteWorktree.branch : activeWorktree!.branch}</span>
          </span>
        </div>

        {!isSpectator && activeWorktree && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <select
              value={selectedAgent}
              disabled={isRunning || !agents.length}
              onChange={(e) => setSelectedAgent(e.target.value as AgentType)}
              aria-label="Выбор агента"
              className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            >
              {!agents.length && <option>Поиск агентов…</option>}
              {agents.map((a) => (
                <option key={a.type} value={a.type}>
                  {a.label} {a.available ? '' : '(не найден)'}
                </option>
              ))}
            </select>

            <div
              role="tablist"
              className="inline-flex rounded-md border border-[var(--border-hairline)] bg-[var(--bg-rail)] p-0.5 text-[13px]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={centerMode === 'chat'}
                onClick={() => setCenterMode('chat')}
                className={`rounded px-2.5 py-1 font-medium transition-colors duration-150 ${
                  centerMode === 'chat'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Чат
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={centerMode === 'pty'}
                disabled={!agents.length}
                onClick={() => setCenterMode('pty')}
                className={`rounded px-2.5 py-1 font-medium transition-colors duration-150 ${
                  centerMode === 'pty'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Терминал агента
              </button>
            </div>

            <div className="flex items-center gap-1 border-l border-[var(--border-hairline)] pl-3">
              {isBroadcastingThisWt ? (
                <button
                  type="button"
                  onClick={stopWindowStream}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)]/20 px-2.5 py-1 text-[13px] font-medium text-[var(--accent)] transition-colors duration-150 hover:bg-[var(--accent)]/30"
                  title={`Остановить стрим (${broadcastingInfo?.title})`}
                >
                  <Radio className="h-3.5 w-3.5 animate-pulse" />
                  <span>Стоп</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowStreamPicker(true)}
                  disabled={!canShare}
                  className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                  title={canShare ? 'Запустить WebRTC стрим окна' : 'Нужен опубликованный worktree в пати'}
                >
                  <Radio className="h-3.5 w-3.5" />
                  <span>Стрим</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowPortForm((v) => !v)}
                disabled={!canShare}
                className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] transition-colors duration-150 disabled:opacity-40 ${
                  mySharedPorts.length > 0
                    ? 'text-[var(--sem-add)] hover:bg-[var(--bg-hover)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
                title={canShare ? 'Расшарить локальный порт dev-сервера в пати' : 'Нужен опубликованный worktree в пати'}
              >
                <Globe className="h-3.5 w-3.5" />
                <span className="tabular">
                  {mySharedPorts.length > 0
                    ? mySharedPorts.map((p) => `:${p.port}`).join(', ')
                    : 'Порт'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => void window.partyvibe.openInEditor(activeWorktree.path, 'code')}
                className="rounded-md p-1.5 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title="Открыть в VS Code"
              >
                <Code2 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => void window.partyvibe.openPath(activeWorktree.path)}
                className="rounded-md p-1.5 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title="Открыть папку в проводнике"
              >
                <FolderOpen className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Share local port bar */}
      {canShare && showPortForm && activeWorktree && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] px-5 py-2 text-[13px]">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const num = Number.parseInt(portInput, 10);
              if (num > 0 && num <= 65535) {
                void shareLocalPort(num);
              }
            }}
            className="flex items-center gap-2"
          >
            <span className="text-[var(--text-secondary)]">Расшарить localhost:</span>
            <input
              type="number"
              value={portInput}
              onChange={(e) => setPortInput(e.target.value)}
              className="w-20 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono-code text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="submit"
              className="rounded bg-[var(--accent)] px-2.5 py-0.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
            >
              Расшарить
            </button>
          </form>

          {mySharedPorts.length > 0 && (
            <div className="flex items-center gap-2">
              {mySharedPorts.map((p) => (
                <span
                  key={p.port}
                  className="inline-flex items-center gap-1.5 font-mono-code text-[12px] text-[var(--sem-add)]"
                >
                  :{p.port}
                  <button
                    type="button"
                    onClick={() => void unshareLocalPort(p.port)}
                    className="text-[var(--text-muted)] hover:text-[var(--sem-del)]"
                    title="Закрыть порт"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Body */}
      <WorktreeTerminals key="terminals" panel="agent" />
      {(isSpectator || centerMode !== 'pty') && (
        <>
          {/* Clean Canvas toolbar (13px discipline) */}
          <div className="flex shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-[var(--border-hairline)] px-4 py-2 text-[13px] whitespace-nowrap text-[var(--text-secondary)]">
            <div className="flex items-center gap-2">
              <div
                role="tablist"
                className="inline-flex rounded border border-[var(--border-hairline)] bg-[var(--bg-rail)] p-0.5"
              >
                <button
                  type="button"
                  onClick={() => setDrawTool('off')}
                  className={`rounded px-2 py-0.5 ${
                    drawTool === 'off'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'hover:text-[var(--text-primary)]'
                  }`}
                >
                  Курсор
                </button>
                <button
                  type="button"
                  onClick={() => {
                  setDrawTool('pen');
                  updateWatcherActivity('drawing');
                }}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${
                    drawTool === 'pen'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Pencil className="h-3 w-3" />
                  Кисть
                </button>
                <button
                  type="button"
                  onClick={() => setDrawTool('laser')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${
                    drawTool === 'laser'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Sparkles className="h-3 w-3" />
                  Лазер
                </button>
                <button
                  type="button"
                  onClick={() => setDrawTool('pin')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${
                    drawTool === 'pin'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'hover:text-[var(--text-primary)]'
                  }`}
                  title="Тыкни в любое место чата, чтобы оставить пин-комментарий (как в Figma)"
                >
                  <MessageSquarePlus className="h-3 w-3" />
                  Коммент
                </button>
              </div>

              {(drawTool === 'pen' || drawTool === 'laser') && (
                <div className="flex items-center gap-1.5 pl-1">
                  {CANVAS_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setDrawColor(c)}
                      style={{ backgroundColor: c }}
                      className={`h-3.5 w-3.5 rounded-full transition-transform duration-150 ${
                        drawColor === c ? 'scale-125 ring-2 ring-white/80' : 'opacity-70 hover:opacity-100'
                      }`}
                    />
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center gap-3">
              {/* Google Docs-style Live Watchers Stack */}
              {liveWatchers.length > 0 && (
                <div className="flex items-center gap-1.5 border-r border-[var(--border-hairline)] pr-3">
                  <div className="flex -space-x-1.5">
                    {liveWatchers.slice(0, 5).map((w) => (
                      <UserAvatar
                        key={w.id}
                        username={w.username}
                        avatarColor={w.avatarColor}
                        avatarUrl={w.avatarUrl}
                        size="xs"
                        ring
                        title={`${w.handle} · ${ACTIVITY_LABELS[w.activity] ?? 'смотрит'}`}
                      />
                    ))}
                  </div>
                  {liveWatchers.length > 5 && (
                    <span className="tabular text-[11px] text-[var(--text-muted)]">
                      +{liveWatchers.length - 5}
                    </span>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={() => setHideDrawings((v) => !v)}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                title={hideDrawings ? 'Показать рисунки' : 'Скрыть рисунки'}
              >
                {hideDrawings ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                <span>{hideDrawings ? 'Скрыто' : 'Холст'}</span>
              </button>
              {canvasStrokes.length > 0 && globalCanvasWorktreeId && (
                <button
                  type="button"
                  onClick={() => clearCanvas(globalCanvasWorktreeId)}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--sem-del)]"
                  title="Очистить все рисунки"
                >
                  <Eraser className="h-3.5 w-3.5" />
                  Очистить
                </button>
              )}
            </div>
          </div>

          {/* Full-width scrollable ChatUI with full-width Canvas & Figma Pins overlay */}
          <div className="relative min-h-0 flex-1 overflow-y-auto px-6 py-6">
            <ChatCanvasOverlay
              globalWorktreeId={globalCanvasWorktreeId}
              tool={drawTool}
              color={drawColor}
              hidden={hideDrawings}
              strokes={canvasStrokes}
              cursors={canvasCursors}
              pins={canvasPins}
              onCommitStroke={commitCanvasStroke}
              onMoveCursor={(x, y) => {
                if (globalCanvasWorktreeId && party?.connected) {
                  window.partyvibe.partyCanvasCursor(globalCanvasWorktreeId, x, y);
                }
              }}
              onAddPin={(x, y, text) => {
                if (globalCanvasWorktreeId) {
                  addCanvasPin(globalCanvasWorktreeId, x, y, text);
                }
              }}
              onDeletePin={(pinId) => {
                if (globalCanvasWorktreeId) {
                  deleteCanvasPin(globalCanvasWorktreeId, pinId);
                }
              }}
            />
            <div className="relative z-10 mx-auto max-w-[70ch] space-y-5 [overflow-wrap:anywhere]">
              {activeRemoteWorktree && activeRemoteWorktree.visibility === 'diff_only' ? (
                <div className="py-12 text-[14px] leading-relaxed text-[var(--text-secondary)]">
                  Владелец открыл этот worktree в режиме <b>Только Diff</b>. Изменённые строки
                  и контекст доступны на вкладке Diff в правой панели.
                </div>
              ) : events.length === 0 ? (
                <div className="py-12 text-[14px] leading-relaxed text-[var(--text-secondary)]">
                  {isSpectator ? (
                    <>
                      Ожидаем действия агента в worktree друга. Как только{' '}
                      <b>{activeRemoteWorktree?.ownerHandle}</b> отправит промпт, стрим появится
                      здесь в реальном времени.
                    </>
                  ) : (
                    <>
                      Рабочая директория{' '}
                      <span className="font-mono-code text-[13px] text-[var(--text-primary)]">
                        {activeWorktree?.path}
                      </span>
                      . Напиши задачу агенту ниже или переключись на «Терминал агента».
                    </>
                  )}
                </div>
              ) : (
                events.map((ev) => {
                  const anchorId = ev.type === 'assistant_text' ? ev.messageId : ev.id;
                  const attachedComments = comments.filter((c) => c.anchorId === anchorId);

                  return (
                    <div key={ev.id} className="group space-y-1.5">
                      {ev.type === 'user_message' && (
                        <div className="flex justify-end">
                          <div className="max-w-[85%] rounded-2xl bg-[var(--bg-elevated)] px-4 py-2.5 text-[14px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap">
                            {ev.text}
                          </div>
                        </div>
                      )}

                      {ev.type === 'thinking' && (
                        <details className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-rail)]/60 px-3 py-2 text-[13px] text-[var(--text-secondary)]">
                          <summary className="flex cursor-pointer items-center gap-2 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                            <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                            <span>Размышления</span>
                            <span className="text-[11px] text-[var(--text-muted)]">
                              ({ev.delta.split(/\r?\n/).length} стр.)
                            </span>
                          </summary>
                          <pre className="mt-2 max-h-60 overflow-y-auto whitespace-pre-wrap border-t border-[var(--border-hairline)] pt-2 font-mono-code text-[12px] leading-relaxed text-[var(--text-muted)]">
                            {ev.delta}
                          </pre>
                        </details>
                      )}

                      {ev.type === 'tool_call' && (() => {
                        const resultEv = events.find(
                          (r): r is Extract<typeof r, { type: 'tool_result' }> =>
                            r.type === 'tool_result' && r.callId === ev.callId,
                        );
                        return (
                          <details className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-rail)]/50 px-3 py-1.5 text-[13px]">
                            <summary className="flex cursor-pointer list-none items-center gap-2 py-0.5">
                              {ev.status === 'running' ? (
                                <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                              ) : ev.status === 'error' ? (
                                <X className="h-3.5 w-3.5 shrink-0 text-[var(--sem-del)]" />
                              ) : (
                                <Check className="h-3.5 w-3.5 shrink-0 text-[var(--sem-add)]" />
                              )}
                              <Wrench className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                              <span className="shrink-0 font-mono-code text-[12px] font-medium text-[var(--text-primary)]">
                                {ev.name}
                              </span>
                              {ev.inputSummary && (
                                <span className="min-w-0 flex-1 truncate font-mono-code text-[12px] text-[var(--text-secondary)]">
                                  {ev.inputSummary}
                                </span>
                              )}
                              {resultEv && (
                                <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                                  вывод ▾
                                </span>
                              )}
                            </summary>
                            {resultEv?.outputSnippet && (
                              <pre className="mt-2 max-h-56 overflow-y-auto whitespace-pre-wrap border-t border-[var(--border-hairline)] pt-2 font-mono-code text-[12px] leading-relaxed text-[var(--text-secondary)]">
                                {resultEv.outputSnippet}
                              </pre>
                            )}
                          </details>
                        );
                      })()}

                      {ev.type === 'assistant_text' && (
                        <div className="text-[14px] leading-[1.65] text-[var(--text-primary)] whitespace-pre-wrap">
                          {ev.delta || (ev.done ? '' : '...')}
                        </div>
                      )}

                      {/* Spectator side-comment & quick emoji bar (invisible to agent) */}
                      {isSpectator &&
                        (ev.type === 'assistant_text' || ev.type === 'user_message') && (
                          <div className="flex items-center gap-1.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                            {QUICK_EMOJIS.map((em) => (
                              <button
                                key={em}
                                type="button"
                                onClick={() => void partySendSideComment('message', anchorId, '', em)}
                                className="rounded px-1.5 py-0.5 text-[12px] hover:bg-[var(--bg-elevated)]"
                              >
                                {em}
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() =>
                                setCommentingAnchor(commentingAnchor === anchorId ? null : anchorId)
                              }
                              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                            >
                              <MessageSquarePlus className="h-3 w-3" />
                              Коммент
                            </button>
                          </div>
                        )}

                      {/* Attached side-comments */}
                      {attachedComments.length > 0 && (
                        <div className="space-y-1 border-l border-[var(--border-strong)] pl-3">
                          {attachedComments.map((c) => (
                            <div
                              key={c.id}
                              className="flex items-baseline gap-2 text-[13px] text-[var(--text-secondary)]"
                            >
                              <span
                                className="font-medium"
                                style={{ color: c.authorColor }}
                              >
                                {c.authorHandle.split('#')[0]}
                              </span>
                              {c.emoji && <span>{c.emoji}</span>}
                              {c.text && <span className="text-[var(--text-primary)]">{c.text}</span>}
                            </div>
                          ))}
                        </div>
                      )}

                      {commentingAnchor === anchorId && (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleSendComment(anchorId);
                          }}
                          className="flex gap-2 pl-3 pt-1"
                        >
                          <input
                            type="text"
                            value={commentText}
                            onChange={(e) => setCommentText(e.target.value)}
                            placeholder="Сайд-комментарий для пати (агент не увидит)..."
                            autoFocus
                            className="flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                          />
                          <button
                            type="submit"
                            className="rounded-md bg-[var(--accent)] px-3 py-1 text-[13px] font-medium text-white"
                          >
                            ОК
                          </button>
                        </form>
                      )}
                    </div>
                  );
                })
              )}
              <div ref={bottomRef} />
              {isRunning && (
                <div className="flex items-center gap-2 py-2 text-[13px] text-[var(--text-secondary)]">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                  <span>
                    {status === 'waiting_approval' ? 'Ожидание разрешения…'
                      : status === 'tool_running' ? 'Агент выполняет инструмент…' : 'Агент думает…'}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Composer with Model selector */}
          <div className="max-h-[45%] shrink-0 overflow-y-auto border-t border-[var(--border-hairline)] px-4 py-3">
            {modelError && !isSpectator && (
              <div role="alert" className="mb-2 text-xs break-words text-[var(--sem-warn)]">
                Не удалось загрузить модели. {modelError}
              </div>
            )}
            <div className="mx-auto max-w-[70ch] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-2.5 transition-colors duration-150 focus-within:border-[var(--accent)]">
              <textarea
                rows={2}
                value={prompt}
                maxLength={isSpectator ? 2000 : undefined}
                disabled={!isSpectator && (!agents.length || selectedAgent === 'pty')}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
                placeholder={
                  isSpectator
                    ? 'Написать в общий пати-чат комнаты (агент друга это не видит)...'
                    : !agents.length ? 'Поиск агентов…'
                    : selectedAgent === 'pty' ? 'Для чата выбери агента или открой терминал'
                    : `Задача для ${selectedAgent}${selectedModel ? ` (${selectedModel})` : ''}...`
                }
                className="max-h-40 min-h-[42px] w-full resize-none bg-transparent text-[14px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              <div className="mt-2 flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2">
                {!isSpectator && selectedAgent !== 'pty' ? (
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1">
                      <select
                        value={
                          customModelMode
                            ? '__custom__'
                            : currentFamily
                              ? currentFamily.baseId
                              : '__custom__'
                        }
                        onChange={(e) => {
                          if (e.target.value === '__custom__') {
                            setCustomModelMode(true);
                          } else {
                            setCustomModelMode(false);
                            const fam = modelFamilies.find((f) => f.baseId === e.target.value);
                            if (fam) {
                              setSelectedModel(resolveModelForFamily(fam, selectedEffort));
                            } else {
                              setSelectedModel(e.target.value);
                            }
                          }
                        }}
                        aria-label="Выбор модели"
                        title={selectedModel || 'По умолчанию'}
                        className="min-w-0 max-w-[210px] rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      >
                        {modelFamilies.map((f) => (
                          <option key={f.baseId || 'default'} value={f.baseId}>
                            {f.label}
                          </option>
                        ))}
                        <option value="__custom__">Своя модель...</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => loadModels(selectedAgent, true)}
                        disabled={loadingModels}
                        className="rounded p-1 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                        title="Обновить список моделей у провайдера"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${loadingModels ? 'animate-spin text-[var(--accent)]' : ''}`}
                        />
                      </button>
                    </div>

                    {nativeKey && activeWorktree ? (
                      <button type="button" disabled={isRunning}
                        title="Начать отдельную сессию в этом worktree. Старая останется в OpenCode."
                        className="rounded-md px-2 py-1 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                        onClick={async () => {
                          try {
                            await window.partyvibe.newOpenCodeSession(activeWorktree.id);
                          } catch (err) {
                            useAdeStore.getState().setToast(String(err));
                            return;
                          }
                          useAdeStore.setState((s) => ({
                            chatEventsByWorktree: { ...s.chatEventsByWorktree, [nativeKey]: [] },
                          }));
                        }}>
                        + Новый чат
                      </button>
                    ) : <div
                      className="flex items-center gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1"
                      title={`Уровень рассуждения (Effort): ${EFFORT_LEVELS[effortIndex]?.short}`}
                    >
                      <span className="text-[11px] text-[var(--text-muted)]">Effort</span>
                      <input
                        type="range"
                        min={0}
                        max={EFFORT_LEVELS.length - 1}
                        step={1}
                        value={effortIndex}
                        onChange={(e) => {
                          const next = EFFORT_LEVELS[Number(e.target.value)]?.id ?? 'medium';
                          setSelectedEffort(next);
                          if (currentFamily && currentFamily.directId === undefined) {
                            setSelectedModel(resolveModelForFamily(currentFamily, next));
                          }
                        }}
                        aria-label="Уровень Effort"
                        className="h-1 w-16 cursor-pointer accent-[var(--accent)]"
                      />
                      <span className="w-10 font-mono-code text-[11px] font-medium text-[var(--text-primary)]">
                        {EFFORT_LEVELS[effortIndex]?.short}
                      </span>
                    </div>}

                    {(customModelMode || (!currentFamily && selectedModel !== '')) && (
                      <input
                        type="text"
                        value={selectedModel}
                        onChange={(e) => setSelectedModel(e.target.value)}
                        placeholder="model-id"
                        className="w-40 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 font-mono-code text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    )}
                  </div>
                ) : (
                  <span className="text-[13px] text-[var(--text-muted)]">
                    {isSpectator ? 'Сообщение уйдёт в пати-чат' : 'Enter — отправить'}
                  </span>
                )}

                {!isSpectator && isRunning ? (
                  <button
                    type="button"
                    onClick={() => void stopAgent()}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--sem-del)] text-white transition-opacity duration-150 hover:opacity-90"
                    title="Остановить"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleSubmit()}
                    disabled={!prompt.trim() || !canSubmit}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-35"
                    title="Отправить (Enter)"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {showStreamPicker && (
        <StreamPickerModal
          onSelect={(opts) => {
            setShowStreamPicker(false);
            void startWindowStream(opts);
          }}
          onClose={() => setShowStreamPicker(false)}
        />
      )}
    </section>
  );
}
