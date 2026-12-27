import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createAcpTurnState,
  parseAcpSessionUpdate,
  splitAgyModelAndEffort,
} from '../src/daemon/agy-acp-sessions.ts';
import { extractImagesFromClipboard } from '../src/renderer/src/utils/imageAttachments.ts';

test('parseAcpSessionUpdate streams agent_thought_chunk as thinking events', () => {
  const state = createAcpTurnState();
  const events = parseAcpSessionUpdate(
    {
      sessionUpdate: 'agent_thought_chunk',
      messageId: 'step-1',
      content: { type: 'text', text: 'Analyzing the updater logs first.' },
    },
    'msg-1',
    state,
  );
  assert.equal(events.length, 1);
  assert.equal(events[0]?.type, 'thinking');
  if (events[0]?.type === 'thinking') {
    assert.equal(events[0].messageId, 'msg-1:step-1');
    assert.equal(events[0].delta, 'Analyzing the updater logs first.');
  }
});

test('parseAcpSessionUpdate emits interactive question once and suppresses fallback message chunk', () => {
  const state = createAcpTurnState();
  const qInput = {
    questions: [
      { question: 'Proceed with ACP?', options: ['(Recommended) Yes', 'No'], is_multi_select: false },
    ],
  };

  const first = parseAcpSessionUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_1',
      name: 'ask_question',
      status: 'in_progress',
      rawInput: qInput,
    },
    'msg-2',
    state,
  );
  const questionEvents = first.filter((e) => e.type === 'question');
  assert.equal(questionEvents.length, 1);
  if (questionEvents[0]?.type === 'question') {
    assert.equal(questionEvents[0].requestId, 'call_1');
    assert.equal(questionEvents[0].question, 'Proceed with ACP?');
    assert.equal(questionEvents[0].options?.length, 2);
  }
  assert.ok(first.some((e) => e.type === 'status' && e.state === 'waiting_input'));

  // Subsequent tool_call_update for the same callId must not duplicate the question.
  const second = parseAcpSessionUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_1',
      name: 'ask_question',
      status: 'pending',
      rawInput: qInput,
    },
    'msg-2',
    state,
  );
  assert.equal(second.filter((e) => e.type === 'question').length, 0);

  // Plain-text fallback list emitted by agy ACP right after ask_question is suppressed.
  const fallback = parseAcpSessionUpdate(
    {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '\nProceed with ACP?\n- [1] Yes\n- [2] No\n' },
    },
    'msg-2',
    state,
  );
  assert.equal(fallback.length, 0);
});

test('parseAcpSessionUpdate handles plan updates and tool_call results', () => {
  const state = createAcpTurnState();
  const planEvents = parseAcpSessionUpdate(
    {
      sessionUpdate: 'plan',
      entries: [
        { content: 'Fix clipboard paste', status: 'completed' },
        { content: 'Wire ACP session', status: 'in_progress' },
      ],
    },
    'msg-3',
    state,
  );
  assert.equal(planEvents.length, 1);
  assert.equal(planEvents[0]?.type, 'todo_list');
  if (planEvents[0]?.type === 'todo_list') {
    assert.deepEqual(
      planEvents[0].items.map((i) => [i.content, i.status]),
      [
        ['Fix clipboard paste', 'completed'],
        ['Wire ACP session', 'in_progress'],
      ],
    );
  }

  const doneEvents = parseAcpSessionUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_2',
      name: 'run_command',
      status: 'completed',
      rawOutput: 'All tests passed',
    },
    'msg-3',
    state,
  );
  assert.ok(doneEvents.some((e) => e.type === 'tool_result' && e.outputSnippet.includes('All tests passed')));
});

test('splitAgyModelAndEffort splits model suffix when effort is not explicitly provided', () => {
  assert.deepEqual(splitAgyModelAndEffort('gemini-4-neon-medium'), {
    modelId: 'gemini-4-neon',
    thoughtLevel: 'medium',
  });
  assert.deepEqual(splitAgyModelAndEffort('gemini-4-neon-medium', 'high'), {
    modelId: 'gemini-4-neon',
    thoughtLevel: 'high',
  });
  assert.deepEqual(splitAgyModelAndEffort('gemini-4-neon', 'low'), {
    modelId: 'gemini-4-neon',
    thoughtLevel: 'low',
  });
});

test('extractImagesFromClipboard does not duplicate a single screenshot present in both items and files', () => {
  const fileFromItems = new File([new Uint8Array([1, 2, 3, 4])], 'image.png', {
    type: 'image/png',
    lastModified: 1000,
  });
  const fileFromFiles = new File([new Uint8Array([1, 2, 3, 4])], 'image.png', {
    type: 'image/png',
    lastModified: 1005, // different timestamp as Chromium/Electron produces on paste
  });

  const images = extractImagesFromClipboard({
    items: [{ kind: 'file', type: 'image/png', getAsFile: () => fileFromItems }],
    files: [fileFromFiles],
  });
  assert.equal(images.length, 1);
  assert.equal(images[0], fileFromItems);

  // Fallback to files when items has no images (e.g. OS file manager copy)
  const fallbackImages = extractImagesFromClipboard({
    items: [],
    files: [fileFromFiles],
  });
  assert.equal(fallbackImages.length, 1);
  assert.equal(fallbackImages[0], fileFromFiles);
});
