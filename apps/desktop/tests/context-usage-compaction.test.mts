import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAgentOutputLine } from '@partyvibe/agent-adapters';
import {
  formatTokenCount,
  redactAgentEvent,
  resolveKnownModelContextWindow,
  type AgentEvent,
} from '@partyvibe/shared';
import {
  buildAcpPromptUsageEvent,
  createAcpTurnState,
  parseAcpSessionUpdate,
} from '../src/daemon/agy-acp-sessions.ts';
import { historyEvents } from '../src/daemon/opencode-sessions.ts';
import { groupEventsIntoTurns } from '../src/renderer/src/components/AgentTurnBlock.tsx';
import {
  computeContextRingMetrics,
  deriveLatestContextUsage,
} from '../src/renderer/src/components/ContextUsageRing.tsx';

test('resolveKnownModelContextWindow and formatTokenCount format model limits cleanly (#144)', () => {
  assert.equal(resolveKnownModelContextWindow('claude-sonnet-4-6', 'claude'), 200_000);
  assert.equal(resolveKnownModelContextWindow('claude-opus-4-6[1m]', 'claude'), 1_000_000);
  assert.equal(resolveKnownModelContextWindow('gemini-3-pro', 'agy'), 1_000_000);
  assert.equal(resolveKnownModelContextWindow('gpt-5-codex', 'codex'), 400_000);
  assert.equal(resolveKnownModelContextWindow(undefined, 'kimi'), undefined);

  assert.equal(formatTokenCount(850), '850');
  assert.equal(formatTokenCount(28_400), '28.4K');
  assert.equal(formatTokenCount(142_000), '142K');
  assert.equal(formatTokenCount(1_250_000), '1.3M');
});

test('parseAgentOutputLine extracts Claude usage, contextWindow, compact_boundary, and Codex turn.completed usage (#144)', () => {
  // 1. Claude assistant message with usage
  const claudeAssistant = JSON.stringify({
    type: 'assistant',
    message: {
      id: 'msg-1',
      model: 'claude-sonnet-4-6',
      content: [{ type: 'text', text: 'Done!' }],
      usage: {
        input_tokens: 12000,
        cache_read_input_tokens: 80000,
        cache_creation_input_tokens: 4000,
        output_tokens: 1500,
      },
    },
  });
  const evs1 = parseAgentOutputLine(claudeAssistant, 'm1');
  const usage1 = evs1.find((e): e is Extract<AgentEvent, { type: 'context_usage' }> => e.type === 'context_usage');
  assert.ok(usage1);
  // Context fill is prompt tokens only (input + cache), not generated output.
  assert.equal(usage1.usedTokens, 96000);
  assert.equal(usage1.inputTokens, 12000);
  assert.equal(usage1.cacheReadTokens, 80000);
  assert.equal(usage1.cacheWriteTokens, 4000);
  assert.equal(usage1.outputTokens, 1500);
  assert.equal(usage1.model, 'claude-sonnet-4-6');

  // 2. Claude result with modelUsage.contextWindow
  const claudeResult = JSON.stringify({
    type: 'result',
    result: 'ok',
    modelUsage: {
      'claude-opus-4-6': {
        inputTokens: 150000,
        outputTokens: 5000,
        contextWindow: 200000,
      },
    },
  });
  const evs2 = parseAgentOutputLine(claudeResult, 'm2');
  const usage2 = evs2.find((e): e is Extract<AgentEvent, { type: 'context_usage' }> => e.type === 'context_usage');
  assert.ok(usage2);
  assert.equal(usage2.usedTokens, 150000);
  assert.equal(usage2.contextWindow, 200000);
  assert.equal(usage2.model, 'claude-opus-4-6');

  // 3. Claude compact_boundary system event
  const claudeCompact = JSON.stringify({
    type: 'system',
    subtype: 'compact_boundary',
    compact_metadata: {
      trigger: 'auto',
      pre_tokens: 164000,
      post_tokens: 26000,
    },
  });
  const evs3 = parseAgentOutputLine(claudeCompact, 'm3');
  const compact = evs3.find(
    (e): e is Extract<AgentEvent, { type: 'context_compaction' }> => e.type === 'context_compaction',
  );
  assert.ok(compact);
  assert.equal(compact.trigger, 'auto');
  assert.equal(compact.preTokens, 164000);
  assert.equal(compact.postTokens, 26000);
  const postUsage = evs3.find(
    (e): e is Extract<AgentEvent, { type: 'context_usage' }> => e.type === 'context_usage',
  );
  assert.equal(postUsage?.usedTokens, 26000);

  // 4. Codex turn.completed usage
  const codexTurn = JSON.stringify({
    type: 'turn.completed',
    usage: {
      input_tokens: 45000,
      cached_input_tokens: 30000,
      output_tokens: 2200,
    },
  });
  const evs4 = parseAgentOutputLine(codexTurn, 'm4');
  const codexUsage = evs4.find(
    (e): e is Extract<AgentEvent, { type: 'context_usage' }> => e.type === 'context_usage',
  );
  assert.ok(codexUsage);
  // Codex/OpenAI input_tokens already includes cached_input_tokens.
  assert.equal(codexUsage.usedTokens, 45000);
  assert.equal(codexUsage.cacheReadTokens, 30000);
});

test('OpenCode historyEvents restores context_compaction markers and latest context_usage (#144)', () => {
  const messages = [
    {
      type: 'assistant',
      id: 'a1',
      time: { created: 1000 },
      content: [{ type: 'text', text: 'First answer' }],
      tokens: { input: 100000, output: 2000, reasoning: 0, cache: { read: 40000, write: 0 } },
    },
    {
      type: 'compaction',
      id: 'c1',
      time: { created: 2000 },
      status: 'completed',
      reason: 'manual',
      summary: 'Compacted earlier discussion',
      tokens: { input: 24000, output: 1000, reasoning: 0, cache: { read: 3000, write: 0 } },
    },
    {
      type: 'assistant',
      id: 'a2',
      time: { created: 3000 },
      content: [{ type: 'text', text: 'After compaction' }],
      tokens: { input: 30000, output: 1500, reasoning: 500, cache: { read: 5000, write: 0 } },
    },
  ] as unknown as Parameters<typeof historyEvents>[0];

  const events = historyEvents(messages);
  const comp = events.find(
    (e): e is Extract<AgentEvent, { type: 'context_compaction' }> => e.type === 'context_compaction',
  );
  assert.ok(comp);
  assert.equal(comp.trigger, 'manual');
  // Context only counts prompt tokens (input + cache), not generated output.
  assert.equal(comp.preTokens, 140000);
  // Compaction output becomes the new compacted context.
  assert.equal(comp.postTokens, 1000);
  assert.equal(comp.summary, 'Compacted earlier discussion');

  const latestUsage = deriveLatestContextUsage(events);
  assert.ok(latestUsage);
  assert.equal(latestUsage.usedTokens, 35000);
  assert.equal(latestUsage.reasoningTokens, 500);
});

test('Claude result aggregate usage does not overwrite latest request context (#208)', () => {
  const state = {};
  const assistantEvents = parseAgentOutputLine(
    JSON.stringify({
      type: 'assistant',
      message: {
        id: 'msg-1',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: 'step' }],
        usage: {
          input_tokens: 50000,
          cache_read_input_tokens: 40000,
          output_tokens: 1000,
        },
      },
    }),
    'm1',
    state,
  );
  const assistantUsage = assistantEvents.find(
    (e): e is Extract<AgentEvent, { type: 'context_usage' }> => e.type === 'context_usage',
  );
  assert.equal(assistantUsage?.usedTokens, 90000);

  const resultEvents = parseAgentOutputLine(
    JSON.stringify({
      type: 'result',
      result: 'ok',
      usage: {
        input_tokens: 500000,
        cache_read_input_tokens: 500000,
        output_tokens: 21000,
      },
      modelUsage: {
        'claude-sonnet-4-6': { contextWindow: 200000 },
      },
    }),
    'm1',
    state,
  );
  const resultUsage = resultEvents.find(
    (e): e is Extract<AgentEvent, { type: 'context_usage' }> => e.type === 'context_usage',
  );
  assert.ok(resultUsage);
  assert.equal(resultUsage.usedTokens, 90000);
  assert.equal(resultUsage.contextWindow, 200000);
});

test('agy prompt usage keeps context fill from usage_update (#208)', () => {
  const state = createAcpTurnState('gemini-4-neon');
  const events: AgentEvent[] = [
    ...parseAcpSessionUpdate(
      { sessionUpdate: 'usage_update', used: 100_000, size: 1_000_000 },
      'msg-1',
      state,
    ),
  ];

  const promptUsage = buildAcpPromptUsageEvent(
    {
      usage: {
        inputTokens: 97_700,
        cachedReadTokens: 1_000_000,
        outputTokens: 21_900,
        totalTokens: 1_119_600,
      },
    },
    state,
    { model: 'gemini-4-neon', ts: 2000 },
  );
  assert.ok(promptUsage);
  events.push(promptUsage);

  const latest = deriveLatestContextUsage(events);
  assert.ok(latest);
  assert.equal(latest.usedTokens, 100_000);
  assert.equal(latest.contextWindow, 1_000_000);
  assert.equal(latest.cacheReadTokens, 1_000_000);

  const metrics = computeContextRingMetrics({
    usage: latest,
    agentType: 'agy',
    model: 'gemini-4-neon',
  });
  assert.equal(metrics?.usedTokens, 100_000);
  assert.equal(metrics?.percent, 10);
  assert.equal(metrics?.level, 'normal');
});

test('agy prompt usage without usage_update never invents context fill (#208)', () => {
  const state = createAcpTurnState('gemini-4-neon');
  const promptUsage = buildAcpPromptUsageEvent(
    { usage: { inputTokens: 1000, cachedReadTokens: 1_000_000, outputTokens: 200 } },
    state,
  );
  assert.equal(promptUsage, null);
});

test('parseAcpSessionUpdate handles usage_update and compaction notifications (#144)', () => {
  const state = createAcpTurnState('m-acp');
  const uEvents = parseAcpSessionUpdate(
    { sessionUpdate: 'usage_update', used: 210000, size: 1000000 },
    'm-acp',
    state,
  );
  assert.equal(uEvents.length, 1);
  assert.equal(uEvents[0]!.type, 'context_usage');
  if (uEvents[0]!.type === 'context_usage') {
    assert.equal(uEvents[0]!.usedTokens, 210000);
    assert.equal(uEvents[0]!.contextWindow, 1000000);
  }

  const cEvents = parseAcpSessionUpdate(
    {
      sessionUpdate: 'compaction',
      trigger: 'auto',
      preTokens: 820000,
      postTokens: 120000,
      summary: 'Trimmed old tool logs',
    },
    'm-acp',
    state,
  );
  assert.equal(cEvents[0]!.type, 'context_compaction');
  assert.equal(cEvents[1]!.type, 'context_usage');
});

test('redactAgentEvent redacts secrets inside context_compaction summary (#144)', () => {
  const ev: Extract<AgentEvent, { type: 'context_compaction' }> = {
    id: 'cmp-1',
    ts: Date.now(),
    type: 'context_compaction',
    trigger: 'auto',
    summary: 'Used token ghp_123456789012345678901234567890123456 in step 3',
  };
  const redacted = redactAgentEvent(ev) as Extract<AgentEvent, { type: 'context_compaction' }>;
  assert.ok(!redacted.summary?.includes('ghp_123456'));
});

test('ContextUsageRing metrics and groupEventsIntoTurns handle thresholds, Kimi hiding, and compaction markers (#144)', () => {
  // Kimi without live usage -> hidden
  assert.equal(
    computeContextRingMetrics({ usage: null, agentType: 'kimi' }),
    null,
  );

  // Fresh Claude session -> 0% empty ring with known 200K limit
  const fresh = computeContextRingMetrics({
    usage: null,
    agentType: 'claude',
    model: 'claude-sonnet-4-6',
  });
  assert.ok(fresh);
  assert.equal(fresh.percent, 0);
  assert.equal(fresh.contextWindow, 200_000);
  assert.equal(fresh.level, 'normal');

  // Warning threshold (75%) and critical threshold (92%)
  const warn = computeContextRingMetrics({
    usage: { id: 'u1', ts: 1, type: 'context_usage', usedTokens: 150_000 },
    agentType: 'opencode',
    catalogContextWindow: 200_000,
  });
  assert.equal(warn?.percent, 75);
  assert.equal(warn?.level, 'warning');

  const crit = computeContextRingMetrics({
    usage: { id: 'u2', ts: 2, type: 'context_usage', usedTokens: 184_000, contextWindow: 200_000 },
    agentType: 'claude',
  });
  assert.equal(crit?.percent, 92);
  assert.equal(crit?.level, 'critical');

  const overflow = computeContextRingMetrics({
    usage: { id: 'u3', ts: 3, type: 'context_usage', usedTokens: 1_100_000, contextWindow: 1_000_000 },
    agentType: 'agy',
  });
  assert.equal(overflow?.usedTokens, 1_000_000);
  assert.equal(overflow?.percent, 100);

  // groupEventsIntoTurns skips context_usage and creates standalone turn for context_compaction
  const timeline: AgentEvent[] = [
    { id: 'u1', ts: 100, type: 'user_message', text: 'Hello' },
    { id: 'a1', ts: 110, type: 'assistant_text', messageId: 'm1', delta: 'Hi', done: true },
    { id: 'cu1', ts: 120, type: 'context_usage', usedTokens: 142_000, contextWindow: 200_000 },
    { id: 'cmp1', ts: 130, type: 'context_compaction', trigger: 'auto', preTokens: 142_000, postTokens: 28_000 },
    { id: 'cu2', ts: 140, type: 'context_usage', usedTokens: 28_000, contextWindow: 200_000 },
    { id: 'u2', ts: 150, type: 'user_message', text: 'Next' },
  ];
  const turns = groupEventsIntoTurns(timeline);
  assert.equal(turns.length, 3);
  assert.equal(turns[0]!.userMessage?.text, 'Hello');
  assert.equal(turns[1]!.compactionMarker?.id, 'cmp1');
  assert.equal(turns[2]!.userMessage?.text, 'Next');
});
