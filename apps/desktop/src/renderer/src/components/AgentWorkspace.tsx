import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  Download,
  Eye,
  EyeOff,
  File as FileIcon,
  FileArchive,
  FileCode,
  FileSpreadsheet,
  FileText,
  FolderGit2,
  FolderPlus,
  GitBranch,
  Globe,
  ListOrdered,
  Maximize2,
  Mic,
  Minimize2,
  Paperclip,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Workflow,
  X,
  Zap,
} from 'lucide-react';
import {
  AGENT_DRAFT_TEXT_LIMIT,
  formatDisplayHandle,
  MAX_PROMPT_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENTS_BYTES,
  type AgentType,
  type PromptAttachment,
  type PromptDelivery,
} from '@partyvibe/shared';
import { chatKey, currentThreadTarget, useAdeStore } from '../store/adeStore';
import { useBranchHealthStore, useBranchHealthSync } from '../store/branchHealth';
import { useUpdateDraft } from '../store/updateDrafts';
import { legacyThread, remoteProjectKey, sensitivePrompt, threadEvents, threadList } from '../store/threads';
import {
  extractFilesFromClipboard,
  extractFilesFromFileList,
  formatFileSize,
  getFileCategory,
  isComposerFileAttachment,
  prepareAttachment,
  type ComposerAttachment,
  type FileCategory,
} from '../utils/imageAttachments';
import { DraftPreview, ThreadPicker, useLiveDraft } from './PartyThreads';
import { ComposerSuggestions, useComposerSuggestions } from './ComposerSuggestions';
import { useChatAutocomplete } from '../hooks/useChatAutocomplete';
import { formatUiError } from '../utils/errors';
import { OpenCodeControls } from './OpenCodeControls';
import { AgentHud } from './AgentHud';
import { AgentQuestionDialog } from './AgentQuestionDialog';
import { AgentTurnBlock, groupEventsIntoTurns } from './AgentTurnBlock';
import { SelectionQuotePopover } from './SelectionQuotePopover';
import { appendQuoteToDraft } from '../utils/selectionQuote';
import { ContextUsageRing } from './ContextUsageRing';
import { MicAudioRecorder, type RecordedAudio } from '../services/audioRecorder';
import { transcribeAudio } from '../services/sttEngine';
import { VoiceRecordingBar } from './VoiceRecordingBar';
import { parseFileUri, toWorktreeRelativePath } from '../utils/markdown';
import { ChatCanvasOverlay, type DrawTool } from './ChatCanvasOverlay';
import { OwnerChallengeBanner } from './ChallengeWheelWidget';
import { CanvasToolPopover } from './CanvasToolPopover';
import {
  ProviderModelPopover,
  getAgentModelError,
  groupModelsIntoFamilies,
  resolveEffortForFamily,
  setAgentLoadingModels,
  setAgentModelError,
  type ModelErrorsByAgent,
  type ModelLoadingByAgent,
  type PopoverModelOption,
} from './ProviderModelPopover';
import { WorktreeTerminals, RemoteTerminalView } from './TerminalView';

const DEFAULT_CANVAS_COLOR = '#e85d2a';

export function AgentWorkspace({ onOpenDiff }: { onOpenDiff?: () => void }) {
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
    remoteCenterMode,
    setRightTab,
    openFile,
    chatEventsByWorktree,
    draftsByWorktree,
    pendingComposerInsert,
    clearComposerInsert,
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
    selectChatSession,
    agentStatusByWorktree,
    agentStatusBySession,
    sideCommentsByWorktree,
    canvasStrokesByWorktree,
    canvasCursorsByWorktree,
    canvasPinsByWorktree,
    pendingExecRequests,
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
    openFriendTunnel,
    checkoutRemoteSnapshot,
    requestRemoteExec,
    respondRemoteExec,
    watchRemoteStream,
    updateWatcherActivity,
    openWorkflowsModal,
  } = state;

  const isSpectator = Boolean(activeRemoteWorktree);
  useBranchHealthSync(isSpectator ? null : activeWorktree);
  const branchBehind = useBranchHealthStore((s) =>
    !isSpectator && activeWorktree ? s.byWorktreeId[activeWorktree.id]?.info?.behind ?? 0 : 0,
  );
  const isTui = !isSpectator && centerMode === 'tui';
  const chatId = activeWorktree && activeSessionIdByWorktree[activeWorktree.id];
  const session = activeWorktree && sessionsByWorktree[activeWorktree.id]?.find((item) => item.id === chatId);
  const target = currentThreadTarget(state);
  const audience = target ? JSON.stringify([state.audienceVersion, target, !!party?.supportsDrafts]) : '';
  const localKey = chatId && chatKey(chatId, selectedAgent);
  const draftKey = activeRemoteWorktree
    ? `space:${party?.serverUrl}:${party?.user?.id}:${party?.activeSpaceId}` : `${selectedAgent}:${chatId}`;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const chatMessagesRef = useRef<HTMLDivElement | null>(null);
  const [isAwayFromBottom, setIsAwayFromBottom] = useState(false);
  const [hasUnreadBelow, setHasUnreadBelow] = useState(false);
  const [spectatorBannerCollapsed, setSpectatorBannerCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('partyvibe:spectatorBannerCollapsed:v1') === '1';
    } catch {
      return false;
    }
  });
  const toggleSpectatorBanner = useCallback(() => {
    setSpectatorBannerCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('partyvibe:spectatorBannerCollapsed:v1', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);
  const prevEventsLenRef = useRef(0);

  const handleChatScroll = useCallback(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const away = distanceFromBottom > 80;
    setIsAwayFromBottom(away);
    if (!away) setHasUnreadBelow(false);
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    bottomRef.current?.scrollIntoView({ behavior });
    setIsAwayFromBottom(false);
    setHasUnreadBelow(false);
  }, []);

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
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { text: string; audience: string }>>({});
  const [draftAttachments, setDraftAttachments] = useState<
    Record<string, ComposerAttachment[]>
  >({});
  const [composerDragOver, setComposerDragOver] = useState(false);
  const [previewLightboxSrc, setPreviewLightboxSrc] = useState<string | null>(null);
  const draft = drafts[draftKey];
  const prompt = draft?.text ?? '';
  const setPrompt = useCallback(
    (text: string) =>
      setDrafts((prev) => ({
        ...prev,
        [draftKey]: {
          text,
          // Editing a held draft (including removing a secret prefix) cannot silently make it public.
          audience:
            sensitivePrompt(text) || (prev[draftKey]?.text && prev[draftKey]?.audience !== audience)
              ? ''
              : audience,
        },
      })),
    [draftKey, audience],
  );
  const attachments = isSpectator ? [] : draftAttachments[draftKey] ?? [];
  // A draft typed offline, privately or in another room needs a fresh sharing decision.
  const held = Boolean(prompt && draft?.audience !== audience);
  const sensitive = sensitivePrompt(prompt);
  const liveDraft = target && !held && !sensitive && party?.supportsDrafts && centerMode === 'chat'
    && prompt.length <= AGENT_DRAFT_TEXT_LIMIT;
  useLiveDraft(liveDraft ? target : undefined, prompt);

  useEffect(() => {
    if (!pendingComposerInsert || isSpectator) return;
    const snippet = pendingComposerInsert.text;
    clearComposerInsert();
    setDrafts((prev) => {
      const current = prev[draftKey]?.text ?? '';
      const nextText = current.trim() ? `${current.replace(/\s+$/, '')}\n\n${snippet}\n` : `${snippet}\n`;
      return {
        ...prev,
        [draftKey]: {
          text: nextText,
          audience:
            sensitivePrompt(nextText) || (prev[draftKey]?.text && prev[draftKey]?.audience !== audience)
              ? ''
              : audience,
        },
      };
    });
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }, [pendingComposerInsert, isSpectator, clearComposerInsert, draftKey, audience]);
  const [newName, setNewName] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [commentingAnchor, setCommentingAnchor] = useState<string | null>(null);
  const [commentText, setCommentText] = useState('');
  const [preparingImages, setPreparingImages] = useState(0);
  useUpdateDraft('workspace', preparingImages > 0 || Object.values(drafts).some(item => !!item.text)
    || Object.values(draftAttachments).some(items => items.length > 0));
  useUpdateDraft('comment', Boolean(commentText));
  const [drawTool, setDrawTool] = useState<DrawTool>('off');
  const [drawColor, setDrawColor] = useState(DEFAULT_CANVAS_COLOR);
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
  const [selectedScript, setSelectedScript] = useState('');
  const [modelsByAgent, setModelsByAgent] = useState<
    Partial<Record<AgentType, PopoverModelOption[]>>
  >({});
  const [loadingModelsByAgent, setLoadingModelsByAgent] = useState<ModelLoadingByAgent>({});
  const modelsRequestByAgent = useRef<Partial<Record<AgentType, number>>>({});
  const [modelErrorByAgent, setModelErrorByAgent] = useState<ModelErrorsByAgent>({});
  const activeModelError = getAgentModelError(modelErrorByAgent, selectedAgent);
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

  const activeWorktreeId = activeWorktree?.id;
  const activeWorktreePath = activeWorktree?.path;
  const modelsByAgentRef = useRef(modelsByAgent);
  modelsByAgentRef.current = modelsByAgent;

  const loadModels = useCallback(
    (agent: AgentType, forceRefresh = false) => {
      if (agent === 'pty') return;
      const request = (modelsRequestByAgent.current[agent] ?? 0) + 1;
      modelsRequestByAgent.current[agent] = request;
      setModelErrorByAgent((prev) => setAgentModelError(prev, agent, ''));
      setLoadingModelsByAgent((prev) => setAgentLoadingModels(prev, agent, true));
      void window.partyvibe
        .fetchAgentModels(agent, forceRefresh, activeWorktreePath)
        .then((list) => {
          if (modelsRequestByAgent.current[agent] === request && list.length > 0) {
            setModelsByAgent((prev) => ({ ...prev, [agent]: list }));
          }
        })
        .catch((err) => {
          if (modelsRequestByAgent.current[agent] === request) {
            setModelErrorByAgent((prev) =>
              setAgentModelError(
                prev,
                agent,
                formatUiError(err, { action: 'загрузить список моделей' }),
              ),
            );
          }
        })
        .finally(() => {
          if (modelsRequestByAgent.current[agent] === request) {
            setLoadingModelsByAgent((prev) => setAgentLoadingModels(prev, agent, false));
          }
        });
    },
    [activeWorktreePath],
  );

  useEffect(() => {
    for (const key of Object.keys(modelsRequestByAgent.current) as AgentType[]) {
      modelsRequestByAgent.current[key] = (modelsRequestByAgent.current[key] ?? 0) + 1;
    }
    setModelErrorByAgent({});
    setLoadingModelsByAgent({});
    if (isTui || !agents.length || selectedAgent === 'pty' || !activeWorktreeId) return;
    if (selectedAgent === 'opencode') setModelsByAgent((prev) => ({ ...prev, opencode: undefined }));
    if (selectedAgent === 'opencode' || !modelsByAgentRef.current[selectedAgent]) {
      loadModels(selectedAgent, false);
    }
  }, [selectedAgent, activeWorktreeId, agents.length, isTui, loadModels]);

  // Reconcile selectedEffort whenever the fetched model catalog or selectedModel changes
  useEffect(() => {
    if (isTui || selectedAgent === 'pty') return;
    const list = modelsByAgent[selectedAgent];
    if (!list || list.length === 0) return;
    const families = groupModelsIntoFamilies(list);
    const activeFam =
      families.find(
        (f) =>
          f.directId === selectedModel ||
          f.baseId === selectedModel ||
          Object.values(f.variants).includes(selectedModel),
      ) ?? null;
    if (!activeFam) return;
    let expectedEffort = resolveEffortForFamily(activeFam, selectedEffort);
    for (const [eff, variantModelId] of Object.entries(activeFam.variants)) {
      if (variantModelId === selectedModel) {
        expectedEffort = eff;
        break;
      }
    }
    if (expectedEffort !== selectedEffort) {
      setSelectedEffort(expectedEffort);
    }
  }, [isTui, selectedAgent, selectedModel, selectedEffort, modelsByAgent, setSelectedEffort]);

  useEffect(() => {
    if (isTui || selectedAgent !== 'opencode' || !chatId || !localKey || !activeWorktreePath ||
        useAdeStore.getState().chatEventsBySession[localKey]) return;
    let active = true;
    void window.partyvibe.openCodeHistory(chatId, activeWorktreePath).then((events) => {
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
  }, [localKey, activeWorktreePath, isTui, selectedAgent, chatId]);

  useEffect(() => {
    if (isTui || selectedAgent !== 'opencode' || !chatId || !localKey || !activeWorktreePath) return;
    void loadPendingOpenCodeQuestions(chatId, activeWorktreePath);
  }, [selectedAgent, chatId, localKey, activeWorktreePath, loadPendingOpenCodeQuestions, isTui]);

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
  const status = currentWorktreeId
    ? activeRemoteWorktree
      ? activeRemoteWorktree.agentStatus
      : (chatId ? agentStatusBySession[chatId] : undefined) ?? 'idle'
    : 'idle';
  const isRunning =
    status === 'thinking' ||
    status === 'tool_running' ||
    status === 'waiting_approval' ||
    status === 'waiting_input';
  const runningElsewhere = activeRemoteWorktree
    ? isRunning && threadList(activeRemoteWorktree, remoteEvents)[0]?.id !== threadId
    : false;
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
  const ghostMirrorRef = useRef<HTMLDivElement | null>(null);
  const autocomplete = useChatAutocomplete({
    textareaRef: inputRef,
    chatKey: localKey ?? '',
    events,
    value: prompt,
    setValue: setPrompt,
    isRunning,
    isSpectator,
    isPty: selectedAgent === 'pty',
    suggestionsOpen: suggestions.open,
    agentName: selectedCliAgent ?? undefined,
    projectName: activeWorktree?.branch ?? undefined,
  });
  const activeQueue = !isSpectator && chatId ? promptQueueByChat[chatId] ?? [] : [];
  const activeQueuePause = !isSpectator && chatId ? queuePausedByChat[chatId] : undefined;

  const attachFiles = async (files: File[]) => {
    if (files.length === 0) return;
    if (isSpectator) {
      useAdeStore
        .getState()
        .setToast('Прикрепление файлов в общий пати-чат не поддерживается');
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
    const remainingSlots = MAX_PROMPT_ATTACHMENTS - existing.length;
    if (remainingSlots <= 0) {
      useAdeStore
        .getState()
        .setToast(`Максимум ${MAX_PROMPT_ATTACHMENTS} вложений за одно сообщение`);
      return;
    }
    const batch = files.slice(0, remainingSlots);
    const overflow = files.length > remainingSlots;
    const prepared: ComposerAttachment[] = [];
    const errors: string[] = [];
    let runningTotalBytes = existing.reduce((sum, item) => sum + item.sizeBytes, 0);
    setPreparingImages(count => count + 1);
    for (const file of batch) {
      try {
        const next = await prepareAttachment(file);
        if (runningTotalBytes + next.sizeBytes > MAX_TOTAL_ATTACHMENTS_BYTES) {
          const maxTotalMb = Math.round(MAX_TOTAL_ATTACHMENTS_BYTES / (1024 * 1024));
          errors.push(`Суммарный размер вложений превышает ${maxTotalMb} МБ`);
          continue;
        }
        runningTotalBytes += next.sizeBytes;
        prepared.push(next);
      } catch (err) {
        errors.push(formatUiError(err, { action: 'прикрепить файл' }));
      }
    }
    setPreparingImages(count => count - 1);
    if (prepared.length > 0) {
      setDraftAttachments((prev) => ({
        ...prev,
        [targetKey]: [...(prev[targetKey] ?? []), ...prepared].slice(0, MAX_PROMPT_ATTACHMENTS),
      }));
    }
    if (errors.length > 0) {
      useAdeStore.getState().setToast(errors[0]!);
    } else if (overflow) {
      useAdeStore
        .getState()
        .setToast(`Добавлено только ${remainingSlots} из ${files.length} (лимит ${MAX_PROMPT_ATTACHMENTS})`);
    }
  };

  const handleChatPaste = (e: React.ClipboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (centerMode !== 'chat' || target?.closest('.xterm')) return;
    const pastedFiles = extractFilesFromClipboard(e.clipboardData);
    if (pastedFiles.length === 0) return;
    const isInputTarget =
      target?.tagName === 'TEXTAREA' || target?.tagName === 'INPUT' || target?.isContentEditable;
    const hasPlainText = Boolean(e.clipboardData?.getData('text/plain'));
    if (isSpectator) {
      if (!hasPlainText) {
        e.preventDefault();
        useAdeStore
          .getState()
          .setToast('Прикрепление файлов в общий пати-чат не поддерживается');
      }
      return;
    }
    // Preserve text paste when clipboard has both text and file in an input field;
    // prevent default for pure file/image pastes or pastes outside the textarea.
    if (!hasPlainText || !isInputTarget) {
      e.preventDefault();
    }
    void attachFiles(pastedFiles);
  };

  const removeAttachment = (id: string) => {
    setDraftAttachments((prev) => ({
      ...prev,
      [draftKey]: (prev[draftKey] ?? []).filter((item) => item.id !== id),
    }));
  };

  const eventsLenRef = useRef(events.length);
  eventsLenRef.current = events.length;

  useEffect(() => {
    setCommentingAnchor(null);
    setCommentText('');
    setSelectedScript('');
    setIsAwayFromBottom(false);
    setHasUnreadBelow(false);
    prevEventsLenRef.current = eventsLenRef.current;
    requestAnimationFrame(() => {
      bottomRef.current?.scrollIntoView({ behavior: 'auto' });
    });
  }, [currentWorktreeId, party?.activeSpaceId, localKey, threadId]);

  // Do not force-scroll on agent actions (#114); only flag new content below the fold.
  useEffect(() => {
    if (events.length > prevEventsLenRef.current) {
      const el = chatScrollRef.current;
      if (el) {
        const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
        if (distanceFromBottom > 80) {
          setIsAwayFromBottom(true);
          setHasUnreadBelow(true);
        }
      }
    }
    prevEventsLenRef.current = events.length;
  }, [events.length]);

  useEffect(() => {
    if (!previewLightboxSrc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewLightboxSrc(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewLightboxSrc]);

  const remoteTerminalAvailable = Boolean(
    activeRemoteWorktree?.isOnline && activeRemoteWorktree.visibility === 'party',
  );
  const remoteTerminalChannel =
    isSpectator && remoteTerminalAvailable && (remoteCenterMode === 'pty' || remoteCenterMode === 'tui')
      ? remoteCenterMode
      : null;
  const showRemoteTerminal = Boolean(remoteTerminalChannel);
  const pendingApprovals = pendingExecRequests.flatMap((req) => {
    const target = activeSpace?.worktrees.find((w) => w.id === req.worktreeId);
    return target ? [{ req, target }] : [];
  });

  const hasContent = isSpectator
    ? Boolean(prompt.trim())
    : Boolean(prompt.trim() || attachments.length > 0);

  const handleSubmit = async (
    deliveryOverride?: PromptDelivery,
    textOverride?: string,
    opts?: { preserveDraft?: boolean },
  ) => {
    const effectiveText = textOverride ?? prompt;
    const preserveDraft = Boolean(opts?.preserveDraft);
    const effectiveHasContent = isSpectator || preserveDraft
      ? Boolean(effectiveText.trim())
      : Boolean(effectiveText.trim() || attachments.length > 0);
    if (!effectiveHasContent || !canSubmit) return;
    const current = useAdeStore.getState();
    if (current.activeWorktree?.id !== activeWorktree?.id ||
        current.activeRemoteWorktree?.id !== activeRemoteWorktree?.id ||
        current.audienceVersion !== state.audienceVersion ||
        (activeWorktree && (current.activeSessionIdByWorktree[activeWorktree.id] !== chatId ||
          current.selectedAgent !== selectedAgent))) return;
    const text = effectiveText;
    const currentAttachments = preserveDraft ? [] : attachments;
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
        const payloadAttachments: PromptAttachment[] = currentAttachments.map((att) =>
          isComposerFileAttachment(att)
            ? {
                kind: 'file',
                name: att.name,
                mimeType: att.mimeType,
                sizeBytes: att.sizeBytes,
                dataUrl: att.dataUrl,
              }
            : {
                kind: 'image',
                name: att.name,
                mimeType: att.mimeType,
                dataUrl: att.dataUrl,
                previewDataUrl: att.previewDataUrl,
                sizeBytes: att.sizeBytes,
              },
        );
        await sendPrompt(
          text,
          !target || held || sensitive,
          payloadAttachments,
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
      if (!preserveDraft) {
        setDrafts((prev) => (prev[targetKey] === draft ? { ...prev, [targetKey]: { text: '', audience: '' } } : prev));
      }
      if (!isSpectator && currentAttachments.length > 0) {
        const sentIds = new Set(currentAttachments.map((a) => a.id));
        setDraftAttachments((prev) => ({
          ...prev,
          [targetKey]: (prev[targetKey] ?? []).filter((a) => !sentIds.has(a.id)),
        }));
      }
      requestAnimationFrame(() => scrollToBottom('smooth'));
    } catch (error) {
      useAdeStore.getState().setToast(formatUiError(error, { action: 'отправить сообщение' }));
    }
  };

  const [dictationState, setDictationState] = useState<'idle' | 'recording' | 'processing'>('idle');
  const [dictationElapsedMs, setDictationElapsedMs] = useState(0);
  const [dictationBars, setDictationBars] = useState<number[]>(() =>
    Array.from({ length: 24 }, () => 0.08),
  );
  const [dictationStatus, setDictationStatus] = useState('');
  const recorderRef = useRef<MicAudioRecorder | null>(null);
  const pttPressedAtRef = useRef<number | null>(null);
  const dictationCancelledRef = useRef(false);
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  const handleSubmitRef = useRef(handleSubmit);
  handleSubmitRef.current = handleSubmit;

  const canDictate =
    Boolean(activeWorktree || activeRemoteWorktree) &&
    (isSpectator || (agents.length > 0 && selectedAgent !== 'pty'));

  const processRecordedAudio = useCallback(
    async (recorded: RecordedAudio) => {
      dictationCancelledRef.current = false;
      setDictationState('processing');
      setDictationStatus('Расшифровка речи…');
      try {
        const transcript = await transcribeAudio(
          recorded.bytes,
          recorded.mimeType,
          (status) => {
            if (!dictationCancelledRef.current) setDictationStatus(status);
          },
        );
        if (dictationCancelledRef.current) return;
        if (!transcript) {
          useAdeStore.getState().setToast('Речь не распознана — попробуй ещё раз');
          return;
        }
        const currentPrompt = promptRef.current;
        const el = inputRef.current;
        const start = el && typeof el.selectionStart === 'number' ? el.selectionStart : currentPrompt.length;
        const end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : currentPrompt.length;
        const before = currentPrompt.slice(0, start);
        const after = currentPrompt.slice(end);
        const leadSpace = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
        const trailSpace = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
        const nextPrompt = `${before}${leadSpace}${transcript}${trailSpace}${after}`;
        const caretPos = before.length + leadSpace.length + transcript.length;
        setPrompt(nextPrompt);

        const settings = await window.partyvibe.sttGetSettings().catch(() => null);
        if (settings?.autoSendAfterDictation && nextPrompt.trim()) {
          await handleSubmitRef.current(undefined, nextPrompt);
        } else {
          requestAnimationFrame(() => {
            const ta = inputRef.current;
            if (ta) {
              ta.focus();
              ta.setSelectionRange(caretPos, caretPos);
            }
          });
        }
      } catch (err) {
        if (!dictationCancelledRef.current) {
          useAdeStore.getState().setToast(formatUiError(err, { action: 'расшифровать голос' }));
        }
      } finally {
        setDictationState('idle');
        setDictationStatus('');
        setDictationElapsedMs(0);
      }
    },
    [setPrompt],
  );

  const startDictation = useCallback(async () => {
    if (!canDictate || dictationState !== 'idle') return;
    const recorder = new MicAudioRecorder();
    recorderRef.current = recorder;
    try {
      const settings = await window.partyvibe.sttGetSettings().catch(() => null);
      setDictationElapsedMs(0);
      setDictationBars(Array.from({ length: 24 }, () => 0.08));
      setDictationState('recording');
      await recorder.start({
        maxDurationMs: 180_000,
        autoMuteVoiceCall: settings?.autoMuteVoiceCall ?? true,
        onLevel: (_level, bars, elapsedMs) => {
          setDictationBars(bars);
          setDictationElapsedMs(elapsedMs);
        },
        onAutoStop: (recorded) => {
          recorderRef.current = null;
          void processRecordedAudio(recorded);
        },
        onError: (err) => {
          recorderRef.current = null;
          setDictationState('idle');
          useAdeStore.getState().setToast(formatUiError(err, { action: 'записать голос' }));
        },
      });
    } catch (err) {
      recorder.cancel();
      recorderRef.current = null;
      setDictationState('idle');
      useAdeStore.getState().setToast(formatUiError(err, { action: 'включить микрофон' }));
    }
  }, [canDictate, dictationState, processRecordedAudio]);

  const stopDictation = useCallback(async () => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    recorderRef.current = null;
    try {
      const recorded = await recorder.stop();
      await processRecordedAudio(recorded);
    } catch (err) {
      setDictationState('idle');
      useAdeStore.getState().setToast(formatUiError(err, { action: 'остановить запись' }));
    }
  }, [processRecordedAudio]);

  const cancelDictation = useCallback(() => {
    dictationCancelledRef.current = true;
    pttPressedAtRef.current = null;
    if (recorderRef.current) {
      recorderRef.current.cancel();
      recorderRef.current = null;
    }
    setDictationState('idle');
    setDictationStatus('');
    setDictationElapsedMs(0);
  }, []);

  useEffect(() => {
    return () => {
      if (recorderRef.current) {
        recorderRef.current.cancel();
        recorderRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (dictationState === 'recording') {
        if (e.key === 'Escape') {
          e.preventDefault();
          cancelDictation();
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          void stopDictation();
          return;
        }
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyM' && !e.repeat) {
        if (!canDictate) return;
        e.preventDefault();
        if (dictationState === 'idle') {
          pttPressedAtRef.current = Date.now();
          void startDictation();
        } else if (dictationState === 'recording') {
          pttPressedAtRef.current = null;
          void stopDictation();
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if ((e.code === 'KeyM' || e.key === 'Alt') && pttPressedAtRef.current !== null) {
        const heldMs = Date.now() - pttPressedAtRef.current;
        pttPressedAtRef.current = null;
        if (heldMs >= 280 && dictationState === 'recording') {
          void stopDictation();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [canDictate, cancelDictation, dictationState, startDictation, stopDictation]);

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
              Каждый проект получает собственный Git и локальный CodeGraph автоматически.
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
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--sem-add)] px-2.5 py-1 text-[12px] font-medium text-[var(--bg-canvas)]"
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

      {/* Spectator banner with calm grouped actions (#110 collapsible dark bar) */}
      {activeRemoteWorktree && (
        spectatorBannerCollapsed ? (
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] px-4 py-1 text-[12px] text-[var(--text-secondary)]">
            <div className="flex min-w-0 items-center gap-2">
              <Eye className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span className="truncate">
                Наблюдение за{' '}
                <span className="font-medium text-[var(--text-primary)]">
                  {formatDisplayHandle(activeRemoteWorktree.ownerHandle, Boolean(party?.user?.anonymousMode))}
                </span>
              </span>
              <span className="shrink-0 text-[var(--text-muted)]">
                · {activeRemoteWorktree.isOnline ? 'Только чтение' : 'Офлайн'}
              </span>
            </div>
            <button
              type="button"
              onClick={toggleSpectatorBanner}
              aria-expanded={false}
              title="Развернуть панель наблюдения"
              className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <span>Развернуть</span>
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--accent)]/25 bg-[var(--accent-soft)] px-5 py-2.5 text-[13px]">
          <div className="flex flex-wrap items-center gap-2 text-[var(--text-primary)]">
            <Eye className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            <span>
              Наблюдение за{' '}
              <b>
                {formatDisplayHandle(activeRemoteWorktree.ownerHandle, Boolean(party?.user?.anonymousMode))}
              </b>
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
          <button
            type="button"
            onClick={toggleSpectatorBanner}
            aria-expanded={true}
            title="Свернуть панель наблюдения"
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[12px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <span>Свернуть</span>
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
        </div>
        )
      )}

      {activeRemoteWorktree && !showRemoteTerminal && (
        <ThreadPicker wt={activeRemoteWorktree} rows={rows} current={threadId} />
      )}

      {/* Body */}
      <WorktreeTerminals key="terminals" panel="agent" />
      {remoteTerminalChannel && activeRemoteWorktree && (
        <RemoteTerminalView
          key={`${activeRemoteWorktree.id}:${remoteTerminalChannel}`}
          worktree={activeRemoteWorktree}
          channel={remoteTerminalChannel}
        />
      )}
      {!showRemoteTerminal && (isSpectator || centerMode === 'chat') && (
        <>
          {/* Full-width scrollable ChatUI with floating Canvas popover & full-height Canvas overlay */}
          <div className="relative min-h-[120px] flex-1 overflow-hidden">
            {activeRemoteWorktree?.visibility !== 'diff_only' && (
              <CanvasToolPopover
                drawTool={drawTool}
                drawColor={drawColor}
                hideDrawings={hideDrawings}
                strokesCount={canvasStrokes.length}
                liveWatchers={liveWatchers}
                canClear={Boolean(globalCanvasWorktreeId)}
                onSelectTool={selectDrawTool}
                onSelectColor={setDrawColor}
                onToggleHidden={() => setHideDrawings((v) => !v)}
                onClear={() => {
                  if (globalCanvasWorktreeId) clearCanvas(globalCanvasWorktreeId);
                }}
              />
            )}
            {activeRemoteWorktree?.visibility !== 'diff_only' && (
              <SelectionQuotePopover
                containerRef={chatMessagesRef}
                scrollContainerRef={chatScrollRef}
                enabled={drawTool === 'off'}
                canSend={Boolean(canSubmit)}
                sendLabel={(() => {
                  if (!isSpectator) return 'Отправить';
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
                  return spectatorComposeMode === 'suggest' && canSuggest
                    ? 'Предложить'
                    : 'В пати-чат';
                })()}
                onInsertToComposer={(formatted) => {
                  setDrafts((prev) => {
                    const nextText = appendQuoteToDraft(prev[draftKey]?.text ?? '', formatted);
                    return {
                      ...prev,
                      [draftKey]: {
                        text: nextText,
                        audience:
                          sensitivePrompt(nextText) ||
                          (prev[draftKey]?.text && prev[draftKey]?.audience !== audience)
                            ? ''
                            : audience,
                      },
                    };
                  });
                  requestAnimationFrame(() => {
                    inputRef.current?.focus();
                  });
                }}
                onSendNow={(formatted) =>
                  handleSubmit(
                    isRunning && busySendMode !== 'ask' ? busySendMode : undefined,
                    formatted,
                    { preserveDraft: true },
                  )
                }
              />
            )}
            <div
              ref={chatScrollRef}
              onScroll={handleChatScroll}
              className="relative h-full overflow-y-auto"
            >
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
              <div
                ref={chatMessagesRef}
                className="relative z-10 mx-auto max-w-[70ch] space-y-5 [overflow-wrap:anywhere]"
              >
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
                    threadId={threadId}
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
                    mediaContext={
                      isSpectator && activeRemoteWorktree
                        ? {
                            remoteWorktreeId: activeRemoteWorktree.id,
                            remoteIsOnline: activeRemoteWorktree.isOnline,
                          }
                        : activeWorktree
                          ? {
                              localWorktreeId: activeWorktree.id,
                              localWorktreePath: activeWorktree.path,
                            }
                          : undefined
                    }
                    onOpenHelperSession={
                      !isSpectator && activeWorktree
                        ? (helperSessionId) => {
                            const hasSession = (sessionsByWorktree[activeWorktree.id] ?? []).some(
                              (s) => s.id === helperSessionId,
                            );
                            if (hasSession) {
                              void selectChatSession(activeWorktree, helperSessionId);
                            }
                          }
                        : undefined
                    }
                    onCloseHelperSession={
                      !isSpectator && chatId
                        ? (helperSessionId) => {
                            void window.partyvibe
                              .closeHelper?.({ parentSessionId: chatId, helperId: helperSessionId })
                              ?.catch(() => {});
                          }
                        : undefined
                    }
                    onOpenWorkflowRun={
                      !isSpectator
                        ? (workflowRunId) => openWorkflowsModal(workflowRunId)
                        : undefined
                    }
                    onStopWorkflowRun={
                      !isSpectator
                        ? (workflowRunId) => {
                            void window.partyvibe.workflowsStop?.(workflowRunId).catch(() => {});
                          }
                        : undefined
                    }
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
            {isAwayFromBottom && (
              <button
                type="button"
                onClick={() => scrollToBottom('smooth')}
                aria-label="Прокрутить вниз к последнему сообщению"
                title={hasUnreadBelow ? 'Есть новые сообщения ниже' : 'Вниз'}
                className="absolute bottom-3 left-1/2 z-20 inline-flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-md transition-colors duration-150 hover:border-[var(--accent)] hover:text-[var(--accent)]"
              >
                <ArrowDown className="h-4 w-4" />
                {hasUnreadBelow && (
                  <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-[var(--accent)] ring-2 ring-[var(--bg-elevated)]" />
                )}
              </button>
            )}
          </div>

          {/* Agent HUD (todo list + subagents + background tasks) docked directly above composer */}
          <AgentHud
            todos={activeTodos}
            backgroundTasks={activeBgTasks}
            isSpectator={isSpectator}
            isTurnActive={isRunning}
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
            {activeModelError && !isSpectator && (
              <div role="alert" className="mb-2 shrink-0 text-xs break-words text-[var(--sem-warn)]">
                {activeModelError}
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
                const droppedFiles = extractFilesFromFileList(e.dataTransfer.files);
                if (droppedFiles.length === 0) return;
                e.preventDefault();
                void attachFiles(droppedFiles);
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
                  {attachments.map((att) => {
                    if (isComposerFileAttachment(att)) {
                      const category: FileCategory = getFileCategory(att.name, att.mimeType);
                      const Icon =
                        category === 'code'
                          ? FileCode
                          : category === 'pdf' || category === 'doc'
                            ? FileText
                            : category === 'archive'
                              ? FileArchive
                              : category === 'data'
                                ? FileSpreadsheet
                                : FileIcon;
                      return (
                        <div
                          key={att.id}
                          title={`${att.name} (${formatFileSize(att.sizeBytes)})`}
                          className="group/att relative flex max-w-[220px] items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] py-1.5 pr-7 pl-2.5"
                        >
                          <Icon className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                          <div className="min-w-0">
                            <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                              {att.name}
                            </div>
                            <div className="text-[10.5px] tabular text-[var(--text-muted)]">
                              {formatFileSize(att.sizeBytes)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeAttachment(att.id)}
                            aria-label={`Удалить вложение ${att.name}`}
                            title="Удалить файл"
                            className="absolute top-1 right-1 flex h-5 w-5 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--sem-del)] hover:text-white"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      );
                    }
                    return (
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
                    );
                  })}
                </div>
              )}
              <ComposerSuggestions state={suggestions} agentType={selectedCliAgent} />
              <div className="relative flex min-h-[28px] flex-1">
                {autocomplete.ghostText && (
                  <div
                    ref={ghostMirrorRef}
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words text-[14px] leading-relaxed"
                  >
                    <span className="invisible">{prompt}</span>
                    <span className="text-[var(--text-muted)]/75">{autocomplete.ghostText}</span>
                  </div>
                )}
                <textarea
                  ref={inputRef}
                  rows={composerExpanded || composerHeight !== null ? undefined : 2}
                  value={prompt}
                  maxLength={isSpectator ? 2000 : undefined}
                  disabled={!isSpectator && (!agents.length || selectedAgent === 'pty')}
                  onChange={(e) => setPrompt(e.target.value)}
                  onScroll={(e) => {
                    if (ghostMirrorRef.current) {
                      ghostMirrorRef.current.scrollTop = e.currentTarget.scrollTop;
                    }
                  }}
                  onKeyDown={(e) => {
                    if (suggestions.handleKeyDown(e)) return;
                    if (autocomplete.handleKeyDown(e)) return;
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleSubmit();
                    }
                  }}
                  placeholder={
                    autocomplete.ghostText
                      ? ''
                      : isSpectator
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
                  className="relative z-10 min-h-[28px] w-full flex-1 resize-none overflow-y-auto bg-transparent text-[14px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                />
                {autocomplete.ghostText && (
                  <div className="pointer-events-none absolute right-0 bottom-0 z-20 flex items-center gap-1 rounded bg-[var(--bg-elevated)]/90 px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                    <kbd className="rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1 font-mono-code text-[11px] text-[var(--text-secondary)]">
                      Tab
                    </kbd>
                    <kbd className="rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1 font-mono-code text-[11px] text-[var(--text-muted)]">
                      Esc
                    </kbd>
                  </div>
                )}
              </div>
              {dictationState !== 'idle' && (
                <div className="mt-2">
                  <VoiceRecordingBar
                    mode={dictationState === 'processing' ? 'processing' : 'recording'}
                    elapsedMs={dictationElapsedMs}
                    bars={dictationBars}
                    statusText={dictationStatus}
                    confirmLabel="Готово"
                    confirmVariant="check"
                    onCancel={cancelDictation}
                    onConfirm={() => void stopDictation()}
                  />
                </div>
              )}
              <div className="mt-2 flex shrink-0 flex-wrap items-center justify-between gap-2 pt-1">
                {!isSpectator && selectedAgent !== 'pty' ? (
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      onChange={(e) => {
                        const files = extractFilesFromFileList(e.target.files);
                        e.target.value = '';
                        void attachFiles(files);
                      }}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={!agents.length || attachments.length >= MAX_PROMPT_ATTACHMENTS}
                      className="rounded-md p-1.5 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                      title="Прикрепить файл или изображение (или перетащите / вставьте через Ctrl+V)"
                      aria-label="Прикрепить файл или изображение"
                    >
                      <Paperclip className="h-4 w-4" />
                    </button>

                    <ProviderModelPopover
                      agents={agents}
                      selectedAgent={selectedAgent}
                      selectedModel={selectedModel}
                      selectedEffort={selectedEffort}
                      isRunning={isRunning}
                      modelsByAgent={modelsByAgent}
                      loadingModelsByAgent={loadingModelsByAgent}
                      modelErrorByAgent={modelErrorByAgent}
                      onLoadModels={loadModels}
                      onCommitSelection={(agent, model, effort) => {
                        if (agent !== selectedAgent) {
                          setSelectedAgent(agent);
                        }
                        if (effort !== undefined && effort !== selectedEffort) {
                          setSelectedEffort(effort);
                        }
                        setSelectedModel(model);
                      }}
                      onChangeEffort={(effort, resolvedModel) => {
                        setSelectedEffort(effort);
                        if (resolvedModel !== undefined) {
                          setSelectedModel(resolvedModel);
                        }
                      }}
                    />

                    {selectedAgent === 'opencode' && activeWorktree && (
                      <button
                        type="button"
                        disabled={isRunning}
                        title="Начать отдельную сессию в этом worktree. Старая останется в OpenCode."
                        className="rounded-md px-2 py-1 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                        onClick={() => void createChatSession(activeWorktree)}
                      >
                        + Новый чат
                      </button>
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
                    <span className="rounded bg-[var(--sem-warn)]/15 px-1.5 py-0.5 text-[11px] text-[var(--sem-warn)]">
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
                  {!isSpectator && (
                    <button
                      type="button"
                      onClick={() => openWorkflowsModal()}
                      disabled={!activeWorktree}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                      title="Запустить или открыть Workflows"
                      aria-label="Workflows"
                    >
                      <Workflow className="size-4" />
                    </button>
                  )}
                  {!isSpectator && (
                    <ContextUsageRing
                      events={events}
                      agentType={selectedAgent}
                      model={selectedModel}
                      catalogContextWindow={
                        modelsByAgent[selectedAgent]?.find((m) => m.id === selectedModel)
                          ?.contextWindow
                      }
                      disabled={isRunning || !activeWorktree}
                      onCompact={() => {
                        void sendPrompt('/compact');
                      }}
                    />
                  )}
                  {canDictate && (
                    <button
                      type="button"
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        if (dictationState === 'idle') {
                          pttPressedAtRef.current = Date.now();
                          void startDictation();
                        } else if (dictationState === 'recording') {
                          pttPressedAtRef.current = null;
                          void stopDictation();
                        }
                      }}
                      onPointerUp={() => {
                        if (pttPressedAtRef.current !== null) {
                          const heldMs = Date.now() - pttPressedAtRef.current;
                          pttPressedAtRef.current = null;
                          if (heldMs >= 280 && dictationState === 'recording') {
                            void stopDictation();
                          }
                        }
                      }}
                      disabled={dictationState === 'processing'}
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors duration-150 disabled:opacity-40 ${
                        dictationState === 'recording'
                          ? 'bg-[var(--sem-del)]/15 text-[var(--sem-del)] hover:bg-[var(--sem-del)]/25'
                          : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                      title="Голосовой ввод (Alt+M: клик — запись, удержание — push-to-talk)"
                      aria-label="Голосовой ввод"
                      aria-pressed={dictationState === 'recording'}
                    >
                      <Mic className="h-4 w-4" />
                    </button>
                  )}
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
            {/* Compact context bar under composer (worktree + branch) */}
            <div className="mx-auto mt-1.5 flex w-full max-w-[70ch] min-w-0 items-center justify-between gap-3 px-1 text-[11.5px] text-[var(--text-muted)]">
              <div className="flex min-w-0 items-center gap-2">
                {activeRemoteWorktree && (
                  <span className="shrink-0 font-medium text-[var(--accent)]">
                    @{activeRemoteWorktree.ownerHandle.split('#')[0]}
                  </span>
                )}
                <span
                  className="inline-flex min-w-0 items-center gap-1 text-[var(--text-secondary)]"
                  title={activeRemoteWorktree ? activeRemoteWorktree.name : activeWorktree?.path}
                >
                  <FolderGit2 className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                  <span className="truncate">
                    {activeRemoteWorktree ? activeRemoteWorktree.name : activeWorktree!.name}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const branchName = activeRemoteWorktree
                      ? activeRemoteWorktree.branch
                      : activeWorktree!.branch;
                    void navigator.clipboard.writeText(branchName);
                    useAdeStore.getState().setToast(`Скопировано: ${branchName}`);
                  }}
                  title="Нажми, чтобы скопировать название ветки"
                  className="inline-flex min-w-0 items-center gap-1 rounded px-1 py-0.5 font-mono-code text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <GitBranch className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                  <span className="truncate">
                    {activeRemoteWorktree ? activeRemoteWorktree.branch : activeWorktree!.branch}
                  </span>
                </button>
                {!isSpectator && branchBehind > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setRightTab('diff');
                      onOpenDiff?.();
                    }}
                    title={`Ветка отстаёт от базы на ${branchBehind}. Открыть статус в Diff`}
                    className="inline-flex shrink-0 items-center rounded bg-[var(--sem-warn)]/15 px-1.5 py-0.2 font-mono-code tabular text-[11px] font-medium text-[var(--sem-warn)] transition-colors hover:bg-[var(--sem-warn)]/25"
                  >
                    ↓{branchBehind}
                  </button>
                )}
                {activeRemoteWorktree?.visibility === 'diff_only' && (
                  <span className="shrink-0 rounded bg-[var(--sem-warn)]/12 px-1.5 py-0.2 text-[10.5px] text-[var(--sem-warn)]">
                    Только Diff
                  </span>
                )}
                {activeRemoteWorktree && !activeRemoteWorktree.isOnline && (
                  <span className="shrink-0 rounded bg-[var(--bg-elevated)] px-1.5 py-0.2 text-[10.5px] text-[var(--text-muted)]">
                    Офлайн
                  </span>
                )}
              </div>
            </div>
          </div>
          </>
          )}
        </>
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
