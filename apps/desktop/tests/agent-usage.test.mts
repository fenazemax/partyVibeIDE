import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAgyUsageOutput, parseGrokUsageOutput } from '../src/daemon/agent-usage-service.ts';

function agyUsageLine(groups: unknown[]): string {
  return JSON.stringify({
    conversation_id: '',
    status: 'SUCCESS',
    response: '',
    usage: { total_tokens: 0 },
    command: { name: 'usage', data: { groups } },
  });
}

test('parseAgyUsageOutput reads agy usage groups and prefers Gemini buckets', () => {
  const parsed = parseAgyUsageOutput(
    agyUsageLine([
      {
        name: 'Gemini Models',
        buckets: [
          {
            id: 'gemini-weekly',
            name: 'Weekly Limit Remaining',
            window: 'weekly',
            remaining_fraction: 0.72,
            reset_time: '2027-01-03T08:27:24Z',
          },
          {
            id: 'gemini-5h',
            name: 'Five Hour Limit Remaining',
            window: '5h',
            remaining_fraction: 0.21,
            reset_time: '2026-12-27T20:18:20Z',
          },
        ],
      },
      {
        name: 'Claude and GPT models',
        buckets: [
          {
            id: '3p-weekly',
            name: 'Weekly Limit Remaining',
            window: 'weekly',
            remaining_fraction: 0.5,
          },
          { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.5 },
        ],
      },
    ]),
  );
  assert.ok(parsed);
  assert.equal(parsed.sessionPercent, 79);
  assert.equal(parsed.weeklyPercent, 28);
  assert.equal(parsed.resetTime, '2026-12-27T20:18:20Z');
  assert.deepEqual(parsed.groupLabels, ['Gemini Models']);
  assert.equal(parsed.emptyQuotaNote, null);
});

test('parseAgyUsageOutput falls back to non-Gemini groups and skips disabled buckets', () => {
  const parsed = parseAgyUsageOutput(
    [
      'Fetching usage...',
      agyUsageLine([
        {
          name: 'Claude and GPT models',
          buckets: [
            {
              id: '3p-5h',
              window: '5h',
              remaining_fraction: 0.4,
              reset_time: '2026-12-27T20:18:20Z',
            },
            {
              id: '3p-weekly',
              window: 'weekly',
              remaining_fraction: 0.1,
              disabled: true,
            },
          ],
        },
      ]),
    ].join('\n'),
  );
  assert.ok(parsed);
  assert.equal(parsed.sessionPercent, 60);
  assert.equal(parsed.weeklyPercent, null);
  assert.deepEqual(parsed.groupLabels, ['Claude and GPT models']);
});

test('parseAgyUsageOutput returns the empty quota note for groups without buckets', () => {
  const parsed = parseAgyUsageOutput(
    agyUsageLine([
      { name: 'Gemini Models', description: 'No quota for this account', buckets: [] },
    ]),
  );
  assert.ok(parsed);
  assert.equal(parsed.sessionPercent, null);
  assert.equal(parsed.weeklyPercent, null);
  assert.equal(parsed.emptyQuotaNote, 'Gemini Models: No quota for this account');
});

test('parseAgyUsageOutput ignores errors and unrelated JSON lines', () => {
  assert.equal(
    parseAgyUsageOutput(
      JSON.stringify({ status: 'ERROR', error: 'not logged in', command: { name: 'usage' } }),
    ),
    null,
  );
  assert.equal(parseAgyUsageOutput('plain text output'), null);
  assert.equal(
    parseAgyUsageOutput(
      JSON.stringify({ status: 'SUCCESS', command: { name: 'other', data: { groups: [] } } }),
    ),
    null,
  );
});

test('parseGrokUsageOutput parses Plan, Weekly limit %, and Next reset from grok usage', () => {
  const parsed = parseGrokUsageOutput(
    ['Plan: Premium', 'Weekly limit: 4%', 'Next reset: January 8, 12:06'].join('\n'),
  );
  assert.deepEqual(parsed, {
    plan: 'Premium',
    weeklyPercent: 4,
    resetLabel: 'January 8, 12:06',
  });
  assert.equal(parseGrokUsageOutput('Not logged in. Run grok login.'), null);
});
