import {
  redactSecrets,
  sensitivePrompt,
  type AgentEvent,
  type AutocompleteHistoryMessage,
} from '@partyvibe/shared';

export function extractAutocompleteHistory(
  events: AgentEvent[],
  maxMessages = 6,
): AutocompleteHistoryMessage[] {
  const messages: AutocompleteHistoryMessage[] = [];
  let assistantBuffer = '';

  const flushAssistant = () => {
    const trimmed = assistantBuffer.trim();
    assistantBuffer = '';
    if (!trimmed) return;
    const redacted = redactSecrets(trimmed).trim();
    if (!redacted) return;
    messages.push({ role: 'assistant', text: redacted });
  };

  for (const event of events) {
    if (event.type === 'assistant_text') {
      assistantBuffer += event.delta;
      if (event.done) {
        flushAssistant();
      }
    } else if (event.type === 'user_message') {
      flushAssistant();
      const text = event.text.trim();
      if (!text || sensitivePrompt(text)) continue;
      const redacted = redactSecrets(text).trim();
      if (!redacted) continue;
      messages.push({ role: 'user', text: redacted });
    } else if (event.type === 'status' && event.state === 'idle') {
      flushAssistant();
    }
  }
  flushAssistant();

  return messages.slice(-maxMessages);
}

export function getLatestAssistantTurnKey(events: AgentEvent[]): string | null {
  let completedTurns = 0;
  let lastAssistantLen = 0;
  let sawAssistantSinceLastUser = false;
  let lastAssistantMessageId = '';

  for (const event of events) {
    if (event.type === 'user_message') {
      sawAssistantSinceLastUser = false;
      lastAssistantLen = 0;
      lastAssistantMessageId = '';
    } else if (event.type === 'assistant_text') {
      if (event.delta.trim().length > 0) {
        sawAssistantSinceLastUser = true;
      }
      lastAssistantLen += event.delta.length;
      lastAssistantMessageId = event.messageId;
      if (event.done && sawAssistantSinceLastUser && lastAssistantLen > 0) {
        completedTurns += 1;
      }
    } else if (event.type === 'status' && event.state === 'idle') {
      if (sawAssistantSinceLastUser && lastAssistantLen > 0) {
        completedTurns += 1;
      }
    }
  }

  if (!sawAssistantSinceLastUser || lastAssistantLen === 0) return null;
  return `${completedTurns}:${lastAssistantMessageId}:${lastAssistantLen}`;
}

export function advanceGhostSuggestion(
  currentGhost: string,
  prevValue: string,
  nextValue: string,
): string {
  if (!currentGhost) return '';
  if (nextValue === prevValue) return currentGhost;
  if (nextValue.length > prevValue.length && nextValue.startsWith(prevValue)) {
    const typed = nextValue.slice(prevValue.length);
    if (currentGhost.startsWith(typed)) {
      return currentGhost.slice(typed.length);
    }
  }
  return '';
}

export function canRequestInlineAutocomplete(opts: {
  enabled: boolean;
  value: string;
  cursorAtEnd: boolean;
  suggestionsOpen: boolean;
  isSpectator: boolean;
  isPty: boolean;
}): boolean {
  if (!opts.enabled || opts.isSpectator || opts.isPty || opts.suggestionsOpen) return false;
  if (!opts.cursorAtEnd) return false;
  if (opts.value.trim().length < 3) return false;
  if (sensitivePrompt(opts.value)) return false;
  return true;
}
