import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Code2,
  CornerUpLeft,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Globe,
  ImagePlus,
  ListOrdered,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Pencil,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  AGENT_DRAFT_TEXT_LIMIT,
  MAX_IMAGE_ATTACHMENTS,
  type AgentType,
  type PromptDelivery,
} from '@partyvibe/shared';
import { chatKey, currentThreadTarget, useAdeStore } from '../store/adeStore';
import { useUpdateDraft } from '../store/updateDrafts';
import { legacyThread, remoteProjectKey, sensitivePrompt, threadEvents, threadList } from '../store/threads';
import {
  extractImagesFromClipboard,
  extractImagesFromFileList,
  prepareImageAttachment,
  type ComposerImageAttachment,
} from '../utils/imageAttachments';
import { DraftPreview, ThreadPicker, useLiveDraft } from './PartyThreads';
import { ComposerSuggestions, useComposerSuggestions } from './ComposerSuggestions';
import { OpenCodeControls } from './OpenCodeControls';
import { BranchHealth } from './BranchHealth';
import { AgentHud } from './AgentHud';
import { AgentQuestionDialog } from './AgentQuestionDialog';
import { AgentTurnBlock, groupEventsIntoTurns } from './AgentTurnBlock';
import { parseFileUri, toWorktreeRelativePath } from '../utils/markdown';
import { ChatCanvasOverlay, type DrawTool } from './ChatCanvasOverlay';
import { PredictionMiniPill } from './PredictionWidget';
import { OwnerChallengeBanner } from './ChallengeWheelWidget';
import { StreamPickerModal } from './StreamPickerModal';
import { WorktreeTerminals, RemoteTerminalView } from './TerminalView';
import { UserAvatar } from './UserAvatar';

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

export function AgentWorkspace({ tuiEnabled }: { tuiEnabled: boolean }) {
  const state = useAdeStore();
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
    remoteCenterMode,
    setRemoteCenterMode,
    setRightTab,
    openFile,
    chatEventsByWorktree,
    draftsByWorktree,
    remoteThreadId,
    sessionsByWorktree,
    setChatPrivate,
    chatEventsBySession,
    activeSessionIdByWorktree,
    runningChatByWorktree,
    busySendMode,
    promptQueueByChat,
    queuePausedByChat,
    pendingQuestionsByChat,
    todosByChat,
    backgroundTasksByChat,
    createChatSession,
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
    removeQueuedPrompt,
    promoteQueuedPromptToSteer,
    resumePromptQueue,
    clearPromptQueue,
    replyAgentQuestion,
    loadPendingOpenCodeQuestions,
    addProject,
    createNewProject,
    partySendChat,
    partySuggestPrompt,
    partyDismissPromptSuggestion,
    partyVoteQuestionOption,
    partyChallengeRespond,
    promptSuggestionsByWorktree,
    suggestionsPausedByWorktree,
    toggleSuggestionsPaused,
    questionVotesByKey,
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
  } = state;

  const isSpectator = Boolean(activeRemoteWorktree);
  const isTui = !isSpectator && centerMode === 'tui';
  const chatId = activeWorktree && activeSessionIdByWorktree[activeWorktree.id];
  const session = activeWorktree && sessionsByWorktree[activeWorktree.id]?.find((item) => item.id === chatId);
  const target = currentThreadTarget(state);
  const audience = target ? JSON.stringify([state.audienceVersion, target, !!party?.supportsDrafts]) : '';
  const localKey = chatId && chatKey(chatId, selectedAgent);
  const draftKey = activeRemoteWorktree
    ? `space:${party?.serverUrl}:${party?.user?.id}:${party?.activeSpaceId}` : `${selectedAgent}:${chatId}`;
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (centerMode === 'chat' && !isSpectator && selectedAgent !== 'pty') {
      const raf = requestAnimationFrame(() => inputRef.current?.focus());
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [centerMode, isSpectator, selectedAgent, activeWorktree?.id]);

  const handleOpenMarkdownLink = (href: string) => {
    const fileTarget = parseFileUri(href);
    if (fileTarget) {
      if (activeWorktree) {
        const rel = toWorktreeRelativePath(fileTarget.filePath, activeWorktree.path);
        if (rel) {
          setRightTab('files');
          void openFile(rel);
          return;
        }
      }
      void window.partyvibe.openPath(fileTarget.filePath);
      return;
    }
    if (/^(https?:|mailto:)/i.test(href)) {
      void window.partyvibe.openExternal(href);
    }
  };
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { text: string; audience: string }>>({});
  const [draftAttachments, setDraftAttachments] = useState<
    Record<string, ComposerImageAttachment[]>
  >({});
  const [composerDragOver, setComposerDragOver] = useState(false);
  const [previewLightboxSrc, setPreviewLightboxSrc] = useState<string | null>(null);
  const draft = drafts[draftKey];
  const prompt = draft?.text ?? '';
  const setPrompt = (text: string) => setDrafts((prev) => ({
    ...prev, [draftKey]: {
      text,
      // Editing a held draft (including removing a secret prefix) cannot silently make it public.
      audience: sensitivePrompt(text) || (prev[draftKey]?.text && prev[draftKey]?.audience !== audience)
        ? '' : audience,
    },
  }));
  const attachments = isSpectator ? [] : draftAttachments[draftKey] ?? [];
  // A draft typed offline, privately or in another room needs a fresh sharing decision.
  const held = Boolean(prompt && draft?.audience !== audience);
  const sensitive = sensitivePrompt(prompt);
  const liveDraft = target && !held && !sensitive && party?.supportsDrafts && centerMode === 'chat'
    && prompt.length <= AGENT_DRAFT_TEXT_LIMIT;
  useLiveDraft(liveDraft ? target : undefined, prompt);
  const [newName, setNewName] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [commentingAnchor, setCommentingAnchor] = useState<string | null>(null);
  const [commentText, setCommentText] = useState('');
  const [preparingImages, setPreparingImages] = useState(0);
  useUpdateDraft('workspace', preparingImages > 0 || Object.values(drafts).some(item => !!item.text)
    || Object.values(draftAttachments).some(items => items.length > 0));
  useUpdateDraft('comment', Boolean(commentText));
  const [drawTool, setDrawTool] = useState<DrawTool>('off');
  const [drawColor, setDrawColor] = useState(CANVAS_COLORS[0]!);
  const [hideDrawings, setHideDrawings] = useState(false);
  const selectDrawTool = (next: DrawTool) => {
    setDrawTool(next);
    if (next !== 'off') {
      setHideDrawings(false);
    }
    if (next === 'pen') {
      updateWatcherActivity('drawing');
    }
  };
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
  const workspaceRef = useRef<HTMLElement | null>(null);
  const composerBoxRef = useRef<HTMLDivElement | null>(null);
  const [composerHeight, setComposerHeight] = useState<number | null>(() => {
    try {
      const raw = localStorage.getItem('partyvibe:composerHeight');
      if (!raw) return null;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 100 && n <= 900 ? n : null;
    } catch {
      return null;
    }
  });
  const [composerExpanded, setComposerExpanded] = useState<boolean>(() => {
    try {
      return localStorage.getItem('partyvibe:composerExpanded') === '1';
    } catch {
      return false;
    }
  });
  const [spectatorComposeMode, setSpectatorComposeMode] = useState<'suggest' | 'chat'>('suggest');
  const [draggingComposer, setDraggingComposer] = useState(false);

  const toggleComposerExpanded = () => {
    const next = !composerExpanded;
    setComposerExpanded(next);
    try {
      localStorage.setItem('partyvibe:composerExpanded', next ? '1' : '0');
    } catch {
      // ignore
    }
  };

  const startComposerResize = (startY: number) => {
    const workspaceHeight = workspaceRef.current?.getBoundingClientRect().height ?? window.innerHeight;
    const maxHeight = Math.max(180, Math.floor(workspaceHeight * 0.55));
    const currentH =
      composerBoxRef.current?.getBoundingClientRect().height ?? composerHeight ?? 136;
    const startH = Math.min(maxHeight, Math.max(100, currentH));
    setDraggingComposer(true);
    if (composerExpanded) {
      setComposerExpanded(false);
      try {
        localStorage.setItem('partyvibe:composerExpanded', '0');
      } catch {
        // ignore
      }
    }
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
    const onMove = (ev: MouseEvent) => {
      const dy = startY - ev.clientY;
      const next = Math.min(maxHeight, Math.max(100, Math.round(startH + dy)));
      setComposerHeight(next);
      try {
        localStorage.setItem('partyvibe:composerHeight', String(next));
      } catch {
        // ignore
      }
    };
    const onUp = () => {
      setDraggingComposer(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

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
    if (isTui || !agents.length || selectedAgent === 'pty' || !activeWorktree) return;
    setCustomModelMode(false);
    if (selectedAgent === 'opencode') setModelsByAgent((prev) => ({ ...prev, opencode: undefined }));
    if (selectedAgent === 'opencode' || !modelsByAgent[selectedAgent]) {
      loadModels(selectedAgent, false);
    }
  }, [selectedAgent, activeWorktree?.id, agents.length, isTui]);

  useEffect(() => {
    if (isTui || selectedAgent !== 'opencode' || !chatId || !localKey || !activeWorktree ||
        useAdeStore.getState().chatEventsBySession[localKey]) return;
    let active = true;
    void window.partyvibe.openCodeHistory(chatId, activeWorktree.path).then((events) => {
      if (!active) return;
      useAdeStore.setState((s) => {
        const recent = s.chatEventsBySession[localKey];
        const seen = new Set(recent?.map((event) => event.id));
        return { chatEventsBySession: { ...s.chatEventsBySession,
          [localKey]: [...events.filter((event) => !seen.has(event.id)), ...(recent ?? [])] } };
      });
    }).catch(() => {
      if (active) useAdeStore.getState().setToast('Не удалось открыть сессию OpenCode. Доступен новый чат.');
    });
    return () => { active = false; };
  }, [localKey, activeWorktree?.path, isTui]);

  useEffect(() => {
    if (isTui || selectedAgent !== 'opencode' || !chatId || !localKey || !activeWorktree) return;
    void loadPendingOpenCodeQuestions(chatId, activeWorktree.path);
  }, [selectedAgent, chatId, localKey, activeWorktree?.path, loadPendingOpenCodeQuestions, isTui]);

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
  const remoteEvents = activeRemoteWorktree ? chatEventsByWorktree[activeRemoteWorktree.id] ?? [] : [];
  const remoteDraft = activeRemoteWorktree ? draftsByWorktree[activeRemoteWorktree.id] : undefined;
  const rows = activeRemoteWorktree ? threadList(activeRemoteWorktree, remoteEvents, remoteDraft) : [];
  const threadId = activeRemoteWorktree ? remoteThreadId ?? rows[0]?.id ?? legacyThread : legacyThread;
  const visibleDraft = remoteDraft?.thread.id === threadId ? remoteDraft : undefined;
  const events = activeRemoteWorktree ? threadEvents(remoteEvents, threadId)
    : localKey ? chatEventsBySession[localKey] ?? [] : [];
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
  const isRunning =
    status === 'thinking' ||
    status === 'tool_running' ||
    status === 'waiting_approval' ||
    status === 'waiting_input';
  const runningElsewhere = isRunning && (activeWorktree ? runningChatByWorktree[activeWorktree.id] !== chatId
    : Boolean(activeRemoteWorktree && threadList(activeRemoteWorktree, remoteEvents)[0]?.id !== threadId));
  const canShare = party?.connected && myPublishedWorktree?.isOnline && activeWorktree?.visibility === 'party';
  const canSubmit = activeRemoteWorktree
    ? party?.connected
    : Boolean(agents.length && !runningElsewhere && selectedAgent !== 'pty');
  const hudKey = activeRemoteWorktree ? activeRemoteWorktree.id : localKey ?? '';
  const activeTodos = hudKey ? todosByChat[hudKey] ?? [] : [];
  const activeBgTasks = hudKey ? backgroundTasksByChat[hudKey] ?? [] : [];
  const activeQuestions = hudKey ? pendingQuestionsByChat[hudKey] ?? [] : [];
  const selectedCliAgent = selectedAgent === 'pty' ? null : selectedAgent;
  const suggestionsEnabled = Boolean(
    !isSpectator && selectedCliAgent && activeWorktree && centerMode === 'chat' && activeQuestions.length === 0,
  );
  const suggestions = useComposerSuggestions({
    textareaRef: inputRef,
    worktreePath: suggestionsEnabled ? activeWorktree?.path ?? null : null,
    agentType: suggestionsEnabled ? selectedCliAgent : null,
    value: prompt,
    setValue: setPrompt,
    enabled: suggestionsEnabled,
  });
  const activeQueue = !isSpectator && chatId ? promptQueueByChat[chatId] ?? [] : [];
  const activeQueuePause = !isSpectator && chatId ? queuePausedByChat[chatId] : undefined;

  const attachImageFiles = async (files: File[]) => {
    if (files.length === 0) return;
    if (isSpectator) {
      useAdeStore
        .getState()
        .setToast('Отправка картинок в общий пати-чат пока не поддерживается');
      return;
    }
    if (!agents.length || selectedAgent === 'pty') {
      useAdeStore
        .getState()
        .setToast('Вложения недоступны в режиме PTY — выбери CLI-агента или OpenCode');
      return;
    }
    const targetKey = draftKey;
    const existing = draftAttachments[targetKey] ?? [];
    const remainingSlots = MAX_IMAGE_ATTACHMENTS - existing.length;
    if (remainingSlots <= 0) {
      useAdeStore
        .getState()
        .setToast(`Максимум ${MAX_IMAGE_ATTACHMENTS} изображений за одно сообщение`);
      return;
    }
    const batch = files.slice(0, remainingSlots);
    const overflow = files.length > remainingSlots;
    const prepared: ComposerImageAttachment[] = [];
    const errors: string[] = [];
    setPreparingImages(count => count + 1);
    for (const file of batch) {
      try {
        prepared.push(await prepareImageAttachment(file));
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }
    setPreparingImages(count => count - 1);
    if (prepared.length > 0) {
      setDraftAttachments((prev) => ({
        ...prev,
        [targetKey]: [...(prev[targetKey] ?? []), ...prepared].slice(0, MAX_IMAGE_ATTACHMENTS),
      }));
    }
    if (errors.length > 0) {
      useAdeStore.getState().setToast(errors[0]!);
    } else if (overflow) {
      useAdeStore
        .getState()
        .setToast(`Добавлено только ${remainingSlots} из ${files.length} (лимит ${MAX_IMAGE_ATTACHMENTS})`);
    }
  };

  const handleChatPaste = (e: React.ClipboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (centerMode !== 'chat' || target?.closest('.xterm')) return;
    const images = extractImagesFromClipboard(e.clipboardData);
    if (images.length === 0) return;
    const isInputTarget =
      target?.tagName === 'TEXTAREA' || target?.tagName === 'INPUT' || target?.isContentEditable;
    const hasPlainText = Boolean(e.clipboardData?.getData('text/plain'));
    if (isSpectator) {
      if (!hasPlainText) {
        e.preventDefault();
        useAdeStore
          .getState()
          .setToast('Отправка картинок в общий пати-чат пока не поддерживается');
      }
      return;
    }
    // Preserve text paste when clipboard has both text and image in an input field;
    // prevent default for pure image pastes or pastes outside the textarea.
    if (!hasPlainText || !isInputTarget) {
      e.preventDefault();
    }
    void attachImageFiles(images);
  };

  const removeAttachment = (id: string) => {
    setDraftAttachments((prev) => ({
      ...prev,
      [draftKey]: (prev[draftKey] ?? []).filter((item) => item.id !== id),
    }));
  };

  useEffect(() => {
    setCommentingAnchor(null);
    setCommentText('');
    setSelectedScript('');
    setShowPortForm(false);
    setShowStreamPicker(false);
  }, [currentWorktreeId, party?.activeSpaceId, localKey, threadId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [currentWorktreeId, localKey, events.length, threadId, Boolean(visibleDraft)]);

  useEffect(() => {
    if (!previewLightboxSrc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewLightboxSrc(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewLightboxSrc]);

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

  const remoteTerminalAvailable = Boolean(
    activeRemoteWorktree?.isOnline && activeRemoteWorktree.visibility === 'party',
  );
  const showRemoteTerminal = isSpectator && remoteCenterMode === 'pty' && remoteTerminalAvailable;
  const pendingApprovals = pendingExecRequests.flatMap((req) => {
    const target = activeSpace?.worktrees.find((w) => w.id === req.worktreeId);
    return target ? [{ req, target }] : [];
  });

  const hasContent = isSpectator
    ? Boolean(prompt.trim())
    : Boolean(prompt.trim() || attachments.length > 0);

  const handleSubmit = async (deliveryOverride?: PromptDelivery) => {
    if (!hasContent || !canSubmit) return;
    const current = useAdeStore.getState();
    if (current.activeWorktree?.id !== activeWorktree?.id ||
        current.activeRemoteWorktree?.id !== activeRemoteWorktree?.id ||
        current.audienceVersion !== state.audienceVersion ||
        (activeWorktree && (current.activeSessionIdByWorktree[activeWorktree.id] !== chatId ||
          current.selectedAgent !== selectedAgent))) return;
    const text = prompt;
    const currentAttachments = attachments;
    const targetKey = draftKey;
    try {
      if (isSpectator) {
        const remotePaused = Boolean(
          activeRemoteWorktree &&
            (suggestionsPausedByWorktree[activeRemoteWorktree.id] ??
              activeRemoteWorktree.suggestionsPaused),
        );
        const canSuggest = Boolean(
          activeRemoteWorktree &&
            activeRemoteWorktree.isOnline &&
            activeRemoteWorktree.visibility === 'party' &&
            !remotePaused,
        );
        if (spectatorComposeMode === 'suggest' && canSuggest && activeRemoteWorktree) {
          await partySuggestPrompt(activeRemoteWorktree.id, text);
          useAdeStore.getState().setToast('Промпт предложен другу');
        } else {
          await partySendChat(text);
        }
      } else {
        await sendPrompt(
          text,
          !target || held || sensitive,
          currentAttachments.map(({ name, mimeType, dataUrl, previewDataUrl }) => ({
            name,
            mimeType,
            dataUrl,
            previewDataUrl,
          })),
          deliveryOverride,
        );
        // Auto-complete accepted Challenge Wheel challenge on next prompt (#59)
        if (activeWorktree && party?.user && activeSpace?.challengeWheel) {
          const pubWt = activeSpace.worktrees.find(
            (w) => w.ownerId === party.user!.id && w.localId === activeWorktree.id,
          );
          const acceptedCh = pubWt
            ? activeSpace.challengeWheel.activeByWorktree[pubWt.id]
            : undefined;
          if (pubWt && acceptedCh && acceptedCh.status === 'accepted') {
            void partyChallengeRespond(pubWt.id, acceptedCh.id, 'complete');
          }
        }
      }
      setDrafts((prev) => (prev[targetKey] === draft ? { ...prev, [targetKey]: { text: '', audience: '' } } : prev));
      if (!isSpectator && currentAttachments.length > 0) {
        const sentIds = new Set(currentAttachments.map((a) => a.id));
        setDraftAttachments((prev) => ({
          ...prev,
          [targetKey]: (prev[targetKey] ?? []).filter((a) => !sentIds.has(a.id)),
        }));
      }
    } catch (error) {
      useAdeStore.getState().setToast(String(error));
    }
  };

  const turns = groupEventsIntoTurns(events);

  return (
    <section
      ref={workspaceRef}
      onPaste={handleChatPaste}
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--bg-canvas)]"
    >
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
            {party && activeRemoteWorktree.projectKey && state.projects.length > 0 && (
              <select aria-label="Связать с локальным проектом"
                title="Показывать ветки друга в своём проекте и отмечать общие файлы в Diff. Связь видна только тебе."
                className="max-w-48 truncate rounded bg-[var(--bg-elevated)] px-2 py-1 text-[12px]"
                value={state.projectLinks[remoteProjectKey(party, activeRemoteWorktree)] ?? ''}
                onChange={(e) => state.linkProject(activeRemoteWorktree, e.target.value)}>
                <option value="">Связать с проектом…</option>
                {state.projects.map((project) => (
                  <option key={project.id} value={project.id}>{project.name} · {project.rootPath}</option>
                ))}
              </select>
            )}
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
          <PredictionMiniPill />
        </div>

        {isSpectator && activeRemoteWorktree && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div
              role="tablist"
              aria-label="Режим просмотра worktree"
              className="inline-flex rounded-md border border-[var(--border-hairline)] bg-[var(--bg-rail)] p-0.5 text-[13px]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={!showRemoteTerminal}
                onClick={() => setRemoteCenterMode('chat')}
                className={`rounded px-2.5 py-1 font-medium transition-colors duration-150 ${
                  !showRemoteTerminal
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Чат
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={showRemoteTerminal}
                disabled={!remoteTerminalAvailable}
                onClick={() => setRemoteCenterMode('pty')}
                title={
                  remoteTerminalAvailable
                    ? 'Смотреть терминал агента владельца (только просмотр)'
                    : activeRemoteWorktree.isOnline
                      ? 'Терминал недоступен в режиме «Только Diff»'
                      : 'Владелец worktree сейчас офлайн'
                }
                className={`rounded px-2.5 py-1 font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 ${
                  showRemoteTerminal
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Терминал агента
              </button>
            </div>
            <span className="text-[12px] text-[var(--text-muted)]">
              Только просмотр · {activeRemoteWorktree.ownerHandle.split('#')[0]}
            </span>
          </div>
        )}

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
                <option key={a.type} value={a.type} disabled={isTui && a.type === 'pty'}>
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
              {tuiEnabled && <button
                type="button"
                role="tab"
                aria-selected={isTui}
                onClick={() => setCenterMode('tui')}
                title="PartyVibe TUI · Claude, Antigravity, OpenCode, Codex, Kimi"
                className={`rounded px-2.5 py-1 font-medium transition-colors duration-150 ${
                  isTui
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                TUI
              </button>}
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

      {activeWorktree && <BranchHealth key={activeWorktree.id} worktree={activeWorktree} />}
      {activeRemoteWorktree && !showRemoteTerminal && (
        <ThreadPicker wt={activeRemoteWorktree} rows={rows} current={threadId} />
      )}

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
      {showRemoteTerminal && activeRemoteWorktree && (
        <RemoteTerminalView worktree={activeRemoteWorktree} />
      )}
      {!showRemoteTerminal && (isSpectator || centerMode === 'chat') && (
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
                  onClick={() => selectDrawTool('off')}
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
                  onClick={() => selectDrawTool('pen')}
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
                  onClick={() => selectDrawTool('laser')}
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
                  onClick={() => selectDrawTool('pin')}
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

          {/* Full-width scrollable ChatUI with full-height Canvas & Figma Pins overlay */}
          <div className="relative min-h-[120px] flex-1 overflow-y-auto">
            <div className="relative min-h-full px-6 py-6">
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
              ) : events.length === 0 && !visibleDraft ? (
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
                turns.map((turn, idx) => (
                  <AgentTurnBlock
                    key={`${threadId}:${turn.id}`}
                    turn={turn}
                    isLiveTurn={isRunning && !runningElsewhere && idx === turns.length - 1}
                    isSpectator={isSpectator}
                    comments={comments}
                    commentingAnchor={commentingAnchor}
                    setCommentingAnchor={setCommentingAnchor}
                    commentText={commentText}
                    setCommentText={setCommentText}
                    onSendSideComment={(anchorId, text, emoji) =>
                      partySendSideComment('message', anchorId, text, emoji)
                    }
                    onOpenLink={handleOpenMarkdownLink}
                  />
                ))
              )}
              {isRunning && (runningElsewhere || !turns.length || status !== 'thinking') && (
                <div className="flex items-center gap-2 py-2 text-[13px] text-[var(--text-secondary)]">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                  <span>
                    {runningElsewhere ? 'Агент работает в другой сессии этого worktree'
                      : status === 'waiting_approval' ? 'Ожидание разрешения…'
                      : status === 'waiting_input' ? 'Агент ждёт вашего ответа…'
                      : status === 'tool_running' ? 'Агент выполняет инструмент…' : 'Агент думает…'}
                  </span>
                </div>
              )}
              {visibleDraft && <DraftPreview draft={visibleDraft} />}
              <div ref={bottomRef} />
            </div>
            </div>
          </div>

          {/* Agent HUD (todo list + background tasks) docked directly above composer */}
          <AgentHud
            todos={activeTodos}
            backgroundTasks={activeBgTasks}
            isSpectator={isSpectator}
          />

          {/* Pending question / permission dialog replaces composer for local user (#23, Orca-style) */}
          {activeQuestions.length > 0 && (() => {
            const ownerPubWt = !isSpectator && activeWorktree && party?.user
              ? activeSpace?.worktrees.find(
                  (w) => w.ownerId === party.user!.id && w.localId === activeWorktree.id,
                )
              : undefined;
            const voteWtId = isSpectator ? activeRemoteWorktree?.id : ownerPubWt?.id;
            const qReqId = activeQuestions[0]?.requestId;
            const qVotes = voteWtId && qReqId ? (questionVotesByKey[`${voteWtId}::${qReqId}`] ?? []) : [];
            const canVoteHere = Boolean(
              isSpectator &&
                activeRemoteWorktree &&
                activeRemoteWorktree.isOnline &&
                activeRemoteWorktree.visibility === 'party',
            );
            return (
              <AgentQuestionDialog
                questions={activeQuestions}
                isSpectator={isSpectator}
                votes={qVotes}
                myUserId={party?.user?.id}
                onVote={
                  canVoteHere && activeRemoteWorktree
                    ? (opts) =>
                        void partyVoteQuestionOption({
                          worktreeId: activeRemoteWorktree.id,
                          ...opts,
                        })
                    : undefined
                }
                onReply={async (reply) => {
                  if (!chatId) return;
                  await replyAgentQuestion({ chatId, ...reply });
                }}
              />
            );
          })()}

          {/* Active Challenge Wheel banner for owner (#59) */}
          {!isSpectator && activeQuestions.length === 0 && activeWorktree && activeSpace && party?.user && (() => {
            const ownerPubWt = activeSpace.worktrees.find(
              (w) => w.ownerId === party.user!.id && w.localId === activeWorktree.id,
            );
            if (!ownerPubWt) return null;
            return <OwnerChallengeBanner space={activeSpace} ownerWorktreeId={ownerPubWt.id} />;
          })()}

          {/* Incoming Backseat Prompt Suggestions bar for owner (#59) */}
          {!isSpectator && activeQuestions.length === 0 && activeWorktree && (() => {
            const ownerPubWt = party?.user
              ? activeSpace?.worktrees.find(
                  (w) => w.ownerId === party.user!.id && w.localId === activeWorktree.id,
                )
              : undefined;
            if (!ownerPubWt) return null;
            const incoming = promptSuggestionsByWorktree[ownerPubWt.id] ?? [];
            const paused =
              suggestionsPausedByWorktree[ownerPubWt.id] ??
              Boolean(ownerPubWt.suggestionsPaused);
            if (incoming.length === 0 && !paused) return null;
            return (
              <div className="shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-rail)]/80 px-4 py-2">
                <div className="mx-auto max-w-[70ch] space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11.5px]">
                    <span className="flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                      <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>
                        {paused
                          ? `Приём идей на паузе${incoming.length > 0 ? ` (${incoming.length})` : ''}`
                          : `Идеи от друзей (${incoming.length})`}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void toggleSuggestionsPaused(ownerPubWt.id)}
                      className="rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      {paused ? 'Возобновить' : 'Пауза'}
                    </button>
                  </div>
                  {!paused && (
                    <div className="space-y-1">
                      {incoming.map((sug) => (
                        <div
                          key={sug.id}
                          className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px]"
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              className="shrink-0 font-medium"
                              style={{ color: sug.authorColor }}
                            >
                              {sug.authorHandle.split('#')[0]}
                            </span>
                            <span className="truncate text-[var(--text-primary)]" title={sug.text}>
                              {sug.text}
                            </span>
                          </span>
                          <span className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setPrompt(prompt ? `${prompt}\n${sug.text}` : sug.text);
                                void partyDismissPromptSuggestion(ownerPubWt.id, sug.id);
                                inputRef.current?.focus();
                              }}
                              className="rounded border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                              title="Вставить в поле ввода"
                            >
                              Вставить
                            </button>
                            <button
                              type="button"
                              disabled={!agents.length || selectedAgent === 'pty'}
                              onClick={() => {
                                void partyDismissPromptSuggestion(ownerPubWt.id, sug.id);
                                void sendPrompt(sug.text, !target || held || sensitive);
                              }}
                              className="rounded bg-[var(--accent)] px-2 py-0.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-40"
                              title="Сразу отправить агенту"
                            >
                              Отправить
                            </button>
                            <button
                              type="button"
                              onClick={() => void partyDismissPromptSuggestion(ownerPubWt.id, sug.id)}
                              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
                              title="Отклонить"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Prompt Queue bar above composer (#22) */}
          {!isSpectator && activeQuestions.length === 0 && chatId && (activeQueue.length > 0 || activeQueuePause) && (
            <div className="shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-rail)]/80 px-4 py-2">
              <div className="mx-auto max-w-[70ch] space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <span className="flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                    <ListOrdered className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>
                      Очередь: {activeQueue.length}
                      {activeQueuePause === 'error'
                        ? ' · на паузе (ошибка хода)'
                        : activeQueuePause === 'stopped'
                          ? ' · на паузе'
                          : ''}
                    </span>
                  </span>
                  <div className="flex items-center gap-2">
                    {activeQueuePause && activeQueue.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void resumePromptQueue(chatId)}
                        className="rounded bg-[var(--accent)] px-2 py-0.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)]"
                      >
                        Продолжить
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void clearPromptQueue(chatId)}
                      className="text-[11px] text-[var(--text-muted)] hover:text-[var(--sem-del)]"
                    >
                      Очистить
                    </button>
                  </div>
                </div>
                <div className="max-h-28 space-y-1 overflow-y-auto">
                  {activeQueue.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[12px]"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            item.delivery === 'steer'
                              ? 'bg-[var(--accent)]/15 text-[var(--accent)]'
                              : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                          }`}
                        >
                          {item.status === 'sending'
                            ? 'Отправка'
                            : item.delivery === 'steer'
                              ? 'Steer'
                              : 'В очереди'}
                        </span>
                        <span className="truncate text-[var(--text-primary)]" title={item.prompt}>
                          {item.prompt || '(изображение)'}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        {item.delivery !== 'steer' && (
                          <button
                            type="button"
                            onClick={() => void promoteQueuedPromptToSteer(chatId, item.id)}
                            title={
                              item.agentType === 'opencode'
                                ? 'Отправить сейчас (Steer)'
                                : 'Отправить сейчас (остановит текущий ход CLI-агента)'
                            }
                            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                          >
                            <Zap className="h-3 w-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            const removed = await removeQueuedPrompt(chatId, item.id);
                            if (removed) {
                              setPrompt(prompt ? `${removed.prompt}\n${prompt}` : removed.prompt);
                              inputRef.current?.focus();
                            }
                          }}
                          title="Вернуть в поле ввода"
                          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <CornerUpLeft className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void removeQueuedPrompt(chatId, item.id)}
                          title="Удалить из очереди"
                          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Resizable horizontal splitter and Composer — hidden while local question dialog is active */}
          {(isSpectator || activeQuestions.length === 0) && (
          <>
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Изменить высоту поля ввода"
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              startComposerResize(e.clientY);
            }}
            className={`h-1.5 shrink-0 cursor-row-resize border-t border-[var(--border-hairline)] transition-colors duration-150 ${
              draggingComposer
                ? 'bg-[var(--accent)]'
                : 'bg-transparent hover:bg-[var(--accent)]/60'
            }`}
          />

          {/* Composer with Model selector */}
          <div
            ref={composerBoxRef}
            style={
              composerExpanded
                ? { height: '52%', maxHeight: '52%' }
                : composerHeight !== null
                  ? { height: `${Math.max(136, composerHeight)}px`, maxHeight: '55%' }
                  : { maxHeight: '55%' }
            }
            className="flex min-h-0 shrink-0 flex-col px-4 py-2.5"
          >
            {modelError && !isSpectator && (
              <div role="alert" className="mb-2 shrink-0 text-xs break-words text-[var(--sem-warn)]">
                Не удалось загрузить модели. {modelError}
              </div>
            )}
            <div
              onDragOver={(e) => {
                if (isSpectator || selectedAgent === 'pty') return;
                if (Array.from(e.dataTransfer.types).includes('Files')) {
                  e.preventDefault();
                  setComposerDragOver(true);
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setComposerDragOver(false);
                }
              }}
              onDrop={(e) => {
                setComposerDragOver(false);
                const images = extractImagesFromFileList(e.dataTransfer.files);
                if (images.length === 0) return;
                e.preventDefault();
                void attachImageFiles(images);
              }}
              className={`mx-auto flex min-h-0 w-full max-w-[70ch] flex-1 flex-col overflow-hidden rounded-xl border bg-[var(--bg-elevated)] px-3.5 py-2.5 transition-colors duration-150 focus-within:border-[var(--accent)] ${
                composerDragOver
                  ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/40'
                  : 'border-[var(--border-strong)]'
              }`}
            >
              {activeWorktree && session && activeWorktree.visibility === 'party' && selectedAgent !== 'pty' && (
                <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
                  <button type="button" aria-pressed={!!session.privateChat}
                    title="Меняет видимость промптов и ответов. Приватный режим останавливает трансляцию текущего ответа. Уже показанный текст останется у зрителей. Файлы и терминалы публикуются отдельно."
                    className="inline-flex min-w-0 items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--accent)]"
                    onClick={() => {
                      const value = !session.privateChat;
                      setChatPrivate(activeWorktree, session.id, value);
                      if (prompt) setDrafts((prev) => ({ ...prev, [draftKey]: { text: prompt, audience: '' } }));
                    }}>
                    {session.privateChat || !target || held || sensitive
                      ? <EyeOff className="size-3.5 shrink-0" /> : <Eye className="size-3.5 shrink-0 text-[var(--accent)]" />}
                    <span className="truncate">{session.privateChat ? 'Приватный чат · открыть для пати'
                      : sensitive ? 'Возможный секрет · приватный запрос'
                      : held ? 'Приватный черновик' : !target ? 'Чат не публикуется'
                      : liveDraft ? `Черновик видит вся пати · ${activeSpace?.name}` : 'Пати увидит запрос после отправки'}</span>
                  </button>
                  {held && target && !sensitive && (
                    <button type="button" className="text-[var(--accent)]"
                      onClick={() => setDrafts((prev) => ({ ...prev, [draftKey]: { text: prompt, audience } }))}>
                      Поделиться в «{activeSpace?.name}»
                    </button>
                  )}
                </div>
              )}
              {activeWorktree && selectedAgent === 'opencode' && (
                <OpenCodeControls key={localKey} worktree={activeWorktree} prompt={prompt}
                  busy={isRunning} onShowCommands={() => suggestions.openCommandsAtCursor()} />
              )}
              {!isSpectator && attachments.length > 0 && (
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  {attachments.map((att) => (
                    <div
                      key={att.id}
                      className="group/att relative h-16 w-16 overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)]"
                    >
                      <button
                        type="button"
                        onClick={() => setPreviewLightboxSrc(att.dataUrl)}
                        className="h-full w-full cursor-zoom-in"
                        title={`${att.name} — нажмите, чтобы увеличить`}
                      >
                        <img
                          src={att.previewDataUrl ?? att.dataUrl}
                          alt={att.name}
                          className="h-full w-full object-cover"
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeAttachment(att.id)}
                        aria-label={`Удалить вложение ${att.name}`}
                        title="Удалить изображение"
                        className="absolute top-0.5 right-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-white opacity-90 transition-opacity hover:bg-[var(--sem-del)] hover:opacity-100"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <ComposerSuggestions state={suggestions} agentType={selectedCliAgent} />
              <textarea
                ref={inputRef}
                rows={composerExpanded || composerHeight !== null ? undefined : 2}
                value={prompt}
                maxLength={isSpectator ? 2000 : undefined}
                disabled={!isSpectator && (!agents.length || selectedAgent === 'pty')}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (suggestions.handleKeyDown(e)) return;
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
                placeholder={
                  isSpectator
                    ? (() => {
                        const remotePaused = Boolean(
                          activeRemoteWorktree &&
                            (suggestionsPausedByWorktree[activeRemoteWorktree.id] ??
                              activeRemoteWorktree.suggestionsPaused),
                        );
                        if (remotePaused) {
                          return 'Владелец поставил приём промптов на паузу — сообщение уйдёт в пати-чат...';
                        }
                        return spectatorComposeMode === 'suggest' &&
                          activeRemoteWorktree?.isOnline &&
                          activeRemoteWorktree.visibility === 'party'
                          ? `Подбросить идею промпта для ${activeRemoteWorktree.ownerHandle.split('#')[0]} (агент не видит, пока друг не примет)...`
                          : 'Написать в общий пати-чат комнаты (агент друга это не видит)...';
                      })()
                    : !agents.length ? 'Поиск агентов…'
                    : selectedAgent === 'pty' ? 'Для чата выбери агента или открой терминал'
                    : isRunning && !runningElsewhere
                      ? busySendMode === 'steer'
                        ? selectedAgent === 'opencode'
                          ? 'Steer: уточнить задачу на лету (Enter)...'
                          : 'Steer: прервёт текущий ход и отправит новый промпт (Enter)...'
                        : 'Поставить следующее сообщение в очередь (Enter)...'
                      : `Задача для ${selectedAgent}${selectedModel ? ` (${selectedModel})` : ''}...`
                }
                className="min-h-[28px] w-full flex-1 resize-none overflow-y-auto bg-transparent text-[14px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              <div className="mt-2 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2">
                {!isSpectator && selectedAgent !== 'pty' ? (
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <input
                      ref={imageInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      multiple
                      onChange={(e) => {
                        const files = extractImagesFromFileList(e.target.files);
                        e.target.value = '';
                        void attachImageFiles(files);
                      }}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => imageInputRef.current?.click()}
                      disabled={!agents.length || attachments.length >= MAX_IMAGE_ATTACHMENTS}
                      className="rounded-md p-1.5 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                      title="Прикрепить изображение (или вставьте через Ctrl+V)"
                      aria-label="Прикрепить изображение"
                    >
                      <ImagePlus className="h-4 w-4" />
                    </button>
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

                    {selectedAgent === 'opencode' && activeWorktree ? (
                      <button type="button" disabled={isRunning}
                        title="Начать отдельную сессию в этом worktree. Старая останется в OpenCode."
                        className="rounded-md px-2 py-1 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                        onClick={() => void createChatSession(activeWorktree)}>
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
                ) : isSpectator ? (() => {
                  const remotePaused = Boolean(
                    activeRemoteWorktree &&
                      (suggestionsPausedByWorktree[activeRemoteWorktree.id] ??
                        activeRemoteWorktree.suggestionsPaused),
                  );
                  const suggestAvailable = Boolean(
                    activeRemoteWorktree?.isOnline &&
                      activeRemoteWorktree.visibility === 'party' &&
                      !remotePaused,
                  );
                  return (
                  <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5 text-[11.5px]">
                    <button
                      type="button"
                      disabled={!suggestAvailable}
                      onClick={() => setSpectatorComposeMode('suggest')}
                      title={
                        remotePaused
                          ? 'Приём промптов на паузе'
                          : activeRemoteWorktree?.visibility !== 'party'
                            ? 'Недоступно в режиме «Только Diff»'
                            : !activeRemoteWorktree.isOnline
                              ? 'Владелец офлайн'
                              : 'Отправить карточку с идеей промпта владельцу'
                      }
                      className={`rounded px-2 py-0.5 font-medium transition-colors disabled:opacity-40 ${
                        spectatorComposeMode === 'suggest' && suggestAvailable
                          ? 'bg-[var(--accent)] text-white'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      Подбросить промпт
                    </button>
                    <button
                      type="button"
                      onClick={() => setSpectatorComposeMode('chat')}
                      className={`rounded px-2 py-0.5 font-medium transition-colors ${
                        spectatorComposeMode === 'chat' || !suggestAvailable
                          ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      Пати-чат
                    </button>
                  </div>
                  {remotePaused && (
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-300">
                      Приём промптов на паузе
                    </span>
                  )}
                  </div>
                  );
                })() : (
                  <span className="text-[13px] text-[var(--text-muted)]">
                    Enter — отправить
                  </span>
                )}

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={toggleComposerExpanded}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    title={composerExpanded ? 'Свернуть поле ввода' : 'Развернуть поле ввода'}
                    aria-label={composerExpanded ? 'Свернуть поле ввода' : 'Развернуть поле ввода'}
                    aria-pressed={composerExpanded}
                  >
                    {composerExpanded ? (
                      <Minimize2 className="h-3.5 w-3.5" />
                    ) : (
                      <Maximize2 className="h-3.5 w-3.5" />
                    )}
                  </button>

                  {!isSpectator && isRunning && !runningElsewhere ? (
                    <>
                      {busySendMode === 'ask' ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleSubmit('queue')}
                            disabled={!hasContent || !canSubmit}
                            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35"
                            title="Поставить в очередь (дождётся окончания хода)"
                          >
                            <ListOrdered className="h-3.5 w-3.5" />
                            <span>В очередь</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSubmit('steer')}
                            disabled={!hasContent || !canSubmit}
                            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-35"
                            title={
                              selectedAgent === 'opencode'
                                ? 'Steer: вмешаться в текущий ход OpenCode'
                                : 'Steer: остановит текущий ход CLI-агента и сразу запустит новый'
                            }
                          >
                            <Zap className="h-3.5 w-3.5" />
                            <span>Steer</span>
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleSubmit(busySendMode)}
                          disabled={!hasContent || !canSubmit}
                          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 text-[12px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-35"
                          title={
                            busySendMode === 'steer'
                              ? selectedAgent === 'opencode'
                                ? 'Steer (Enter): вмешаться в текущий ход'
                                : 'Steer (Enter): остановит текущий ход CLI-агента и отправит новый промпт'
                              : 'В очередь (Enter): отправится после окончания хода'
                          }
                        >
                          {busySendMode === 'steer' ? (
                            <Zap className="h-3.5 w-3.5" />
                          ) : (
                            <ListOrdered className="h-3.5 w-3.5" />
                          )}
                          <span>{busySendMode === 'steer' ? 'Steer' : 'В очередь'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void stopAgent()}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--sem-del)] text-white transition-opacity duration-150 hover:opacity-90"
                        title="Остановить текущий ход (очередь встанет на паузу)"
                      >
                        <Square className="h-3.5 w-3.5 fill-current" />
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleSubmit()}
                      disabled={!hasContent || !canSubmit}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-35"
                      title="Отправить (Enter)"
                    >
                      <Send className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
          </>
          )}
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

      {previewLightboxSrc && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Просмотр прикреплённого изображения"
          onClick={() => setPreviewLightboxSrc(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6 backdrop-blur-[2px]"
        >
          <button
            type="button"
            onClick={() => setPreviewLightboxSrc(null)}
            aria-label="Закрыть просмотр"
            className="absolute top-4 right-4 rounded-full bg-[var(--bg-elevated)] p-2 text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={previewLightboxSrc}
            alt="Предпросмотр вложения"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] max-w-[90vw] rounded-lg border border-[var(--border-strong)] object-contain shadow-2xl"
          />
        </div>
      )}
    </section>
  );
}
