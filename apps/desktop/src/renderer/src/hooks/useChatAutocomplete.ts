import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import { sensitivePrompt, type AgentEvent } from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import {
  advanceGhostSuggestion,
  canRequestInlineAutocomplete,
  extractAutocompleteHistory,
  getLatestAssistantTurnKey,
} from '../utils/chatAutocomplete';

export interface UseChatAutocompleteOptions {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  chatKey: string;
  events: AgentEvent[];
  value: string;
  setValue: (value: string) => void;
  isRunning: boolean;
  isSpectator: boolean;
  isPty: boolean;
  suggestionsOpen: boolean;
  agentName?: string;
  projectName?: string;
}

export interface ChatAutocompleteState {
  ghostText: string;
  ghostMode: 'inline' | 'next_reply' | null;
  accept: () => boolean;
  dismiss: () => void;
  handleKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => boolean;
}

const INLINE_DEBOUNCE_MS = 350;

export function useChatAutocomplete({
  textareaRef,
  chatKey,
  events,
  value,
  setValue,
  isRunning,
  isSpectator,
  isPty,
  suggestionsOpen,
  agentName,
  projectName,
}: UseChatAutocompleteOptions): ChatAutocompleteState {
  const settings = useAdeStore((s) => s.autocompleteSettings);
  const loadAutocompleteSettings = useAdeStore((s) => s.loadAutocompleteSettings);

  const [ghostText, setGhostText] = useState('');
  const [ghostMode, setGhostMode] = useState<'inline' | 'next_reply' | null>(null);
  const [cursorAtEnd, setCursorAtEnd] = useState(true);

  const prevValueRef = useRef(value);
  const prevChatKeyRef = useRef(chatKey);
  const seqRef = useRef(0);
  const activeReqIdRef = useRef<string | null>(null);
  const requestedTurnKeyRef = useRef<string | null>(null);
  const dismissedTurnKeyRef = useRef<string | null>(null);
  const wasRunningRef = useRef(isRunning);

  useEffect(() => {
    if (settings === null) {
      void loadAutocompleteSettings().catch(() => {});
    }
  }, [settings, loadAutocompleteSettings]);

  const cancelInFlight = useCallback(() => {
    const reqId = activeReqIdRef.current;
    if (reqId) {
      activeReqIdRef.current = null;
      void window.partyvibe.autocompleteCancel(reqId).catch(() => {});
    }
  }, []);

  // Track cursor position so inline autocomplete only shows when cursor is at the end
  useEffect(() => {
    const el = textareaRef.current;
    const sync = () => {
      if (!el) {
        setCursorAtEnd(true);
        return;
      }
      setCursorAtEnd(
        el.selectionStart === el.value.length && el.selectionEnd === el.value.length,
      );
    };
    sync();
    if (!el) return undefined;
    const evs = ['select', 'keyup', 'mouseup', 'click', 'focus'] as const;
    for (const ev of evs) el.addEventListener(ev, sync);
    return () => {
      for (const ev of evs) el.removeEventListener(ev, sync);
    };
  }, [textareaRef, value]);

  // Reset ghost text when switching chats
  useEffect(() => {
    if (prevChatKeyRef.current !== chatKey) {
      prevChatKeyRef.current = chatKey;
      prevValueRef.current = value;
      requestedTurnKeyRef.current = null;
      dismissedTurnKeyRef.current = null;
      cancelInFlight();
      setGhostText('');
      setGhostMode(null);
    }
  }, [chatKey, value, cancelInFlight]);

  // Smoothly consume prefix if user types characters matching the ghost text
  useEffect(() => {
    const prev = prevValueRef.current;
    prevValueRef.current = value;
    if (prev === value) return;
    if (sensitivePrompt(value)) {
      cancelInFlight();
      setGhostText('');
      setGhostMode(null);
      return;
    }
    setGhostText((current) => {
      const next = advanceGhostSuggestion(current, prev, value);
      if (!next) setGhostMode(null);
      return next;
    });
  }, [value, cancelInFlight]);

  // Hide ghost text whenever ComposerSuggestions (/ or @) opens or feature is disabled
  const featureActive = Boolean(settings?.enabled && !isSpectator && !isPty);
  useEffect(() => {
    if (!featureActive || suggestionsOpen) {
      cancelInFlight();
      setGhostText('');
      setGhostMode(null);
    }
  }, [featureActive, suggestionsOpen, cancelInFlight]);

  const latestTurnKey = useMemo(() => getLatestAssistantTurnKey(events), [events]);

  // 1) Post-response next-reply suggestion when agent finishes a turn and composer is empty
  useEffect(() => {
    const wasRunning = wasRunningRef.current;
    wasRunningRef.current = isRunning;

    if (!featureActive || !settings?.postResponseEnabled || suggestionsOpen) return;
    if (isRunning) {
      if (ghostMode === 'next_reply') {
        setGhostText('');
        setGhostMode(null);
      }
      return;
    }
    if (value.length > 0) return;
    if (!latestTurnKey) return;

    const turnId = `${chatKey}:${latestTurnKey}`;
    if (dismissedTurnKeyRef.current === turnId) return;
    if (requestedTurnKeyRef.current === turnId && !wasRunning) return;

    requestedTurnKeyRef.current = turnId;
    const history = extractAutocompleteHistory(events);
    if (history.length === 0) return;

    const seq = ++seqRef.current;
    const requestId = `ac-next-${seq}`;
    cancelInFlight();
    activeReqIdRef.current = requestId;

    let cancelled = false;
    void window.partyvibe
      .autocompleteComplete({
        requestId,
        mode: 'next_reply',
        prefix: '',
        history,
        ...(agentName ? { agentName } : {}),
        ...(projectName ? { projectName } : {}),
      })
      .then((res) => {
        if (cancelled || seqRef.current !== seq || res.cancelled) return;
        if (activeReqIdRef.current === requestId) activeReqIdRef.current = null;
        if (res.suggestion) {
          setGhostText(res.suggestion);
          setGhostMode('next_reply');
        }
      })
      .catch(() => {
        if (activeReqIdRef.current === requestId) activeReqIdRef.current = null;
      });

    return () => {
      cancelled = true;
    };
  }, [
    featureActive,
    settings?.postResponseEnabled,
    suggestionsOpen,
    isRunning,
    value.length,
    latestTurnKey,
    chatKey,
    events,
    agentName,
    projectName,
    ghostMode,
    cancelInFlight,
  ]);

  // 2) Inline autocomplete while typing (debounced)
  useEffect(() => {
    const allowed = canRequestInlineAutocomplete({
      enabled: Boolean(featureActive && settings?.inlineEnabled),
      value,
      cursorAtEnd,
      suggestionsOpen,
      isSpectator,
      isPty,
    });
    if (!allowed) {
      if (ghostMode === 'inline') {
        cancelInFlight();
        setGhostText('');
        setGhostMode(null);
      }
      return;
    }

    // If we already have a matching inline suffix from prefix-consumption, keep it without re-fetching
    if (ghostMode === 'inline' && ghostText.length > 0) {
      return;
    }

    const timer = setTimeout(() => {
      const seq = ++seqRef.current;
      const requestId = `ac-inline-${seq}`;
      cancelInFlight();
      activeReqIdRef.current = requestId;

      const history = extractAutocompleteHistory(events);
      void window.partyvibe
        .autocompleteComplete({
          requestId,
          mode: 'inline',
          prefix: value,
          history,
          ...(agentName ? { agentName } : {}),
          ...(projectName ? { projectName } : {}),
        })
        .then((res) => {
          if (seqRef.current !== seq || res.cancelled) return;
          if (activeReqIdRef.current === requestId) activeReqIdRef.current = null;
          if (res.suggestion) {
            setGhostText(res.suggestion);
            setGhostMode('inline');
          } else {
            setGhostText('');
            setGhostMode(null);
          }
        })
        .catch(() => {
          if (activeReqIdRef.current === requestId) activeReqIdRef.current = null;
        });
    }, INLINE_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [
    featureActive,
    settings?.inlineEnabled,
    value,
    cursorAtEnd,
    suggestionsOpen,
    isSpectator,
    isPty,
    events,
    agentName,
    projectName,
    ghostMode,
    ghostText,
    cancelInFlight,
  ]);

  const dismiss = useCallback(() => {
    cancelInFlight();
    if (ghostMode === 'next_reply' && latestTurnKey) {
      dismissedTurnKeyRef.current = `${chatKey}:${latestTurnKey}`;
    }
    setGhostText('');
    setGhostMode(null);
  }, [cancelInFlight, ghostMode, latestTurnKey, chatKey]);

  const accept = useCallback((): boolean => {
    if (!ghostText || suggestionsOpen) return false;
    const nextValue = value + ghostText;
    prevValueRef.current = nextValue;
    setGhostText('');
    setGhostMode(null);
    setValue(nextValue);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
    return true;
  }, [ghostText, suggestionsOpen, value, setValue, textareaRef]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return false;
      if (suggestionsOpen || !ghostText) return false;
      if (
        event.key === 'Tab' &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey
      ) {
        event.preventDefault();
        return accept();
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        dismiss();
        return true;
      }
      return false;
    },
    [suggestionsOpen, ghostText, accept, dismiss],
  );

  return {
    ghostText: suggestionsOpen ? '' : ghostText,
    ghostMode: suggestionsOpen ? null : ghostMode,
    accept,
    dismiss,
    handleKeyDown,
  };
}
