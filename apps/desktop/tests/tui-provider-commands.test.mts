import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentUsageSummary } from '@partyvibe/shared';
import {
  formatProviderUsage,
  listProviderCommands,
} from '../src/daemon/tui/provider-commands.ts';

test('listProviderCommands returns provider-specific commands and discovers OpenCode commands dynamically', async () => {
  // ChatGPT or empty account returns no CLI provider commands
  assert.deepEqual(await listProviderCommands(undefined, '/repo'), []);
  assert.deepEqual(await listProviderCommands('chatgpt-work', '/repo'), []);

  // Antigravity (agy) commands
  const agy = await listProviderCommands('cli:agy', '/repo');
  assert.ok(agy.some((c) => c.name === '/plan' && c.source === 'agy'));
  assert.ok(agy.some((c) => c.name === '/grill-me' && c.source === 'agy'));

  // OpenCode merges dynamic commands from client.command.list with built-in fallbacks
  const oc = await listProviderCommands('cli:opencode', '/repo', {
    openCodeCommands: async () => [
      { name: 'team', description: 'Run multi-agent team workflow' },
      { name: '/secret-cmd', description: 'Uses api_key=sk-secret12345678901234567890' },
    ],
  });
  assert.ok(oc.some((c) => c.name === '/team' && c.source === 'opencode'));
  const secretCmd = oc.find((c) => c.name === '/secret-cmd');
  assert.ok(secretCmd);
  assert.ok(!secretCmd.description.includes('sk-secret12345678901234567890'));
  assert.ok(oc.some((c) => c.name === '/compact'));
});

test('formatProviderUsage formats real quota and handles missing data cleanly', () => {
  const summaries: AgentUsageSummary[] = [
    {
      type: 'agy',
      label: 'Antigravity',
      available: true,
      todayTokens: 15_400,
      weekTokens: 210_000,
      sessionsToday: 4,
      limitPercent: 37.6,
      resetLabel: 'resets in 2h',
      detail: 'Connected via local CLI',
    },
    {
      type: 'opencode',
      label: 'OpenCode',
      available: true,
      todayTokens: 0,
      weekTokens: 0,
      sessionsToday: 0,
      limitPercent: 12,
      secondaryPercent: 45,
      resetLabel: 'weekly',
      detail: 'OpenCode Go plan',
    },
  ];

  const agyText = formatProviderUsage('agy', summaries);
  assert.ok(agyText.includes('Antigravity · usage'));
  assert.ok(agyText.includes('Quota: 38% (resets in 2h)'));
  assert.ok(agyText.includes('15.4k tokens'));

  const ocText = formatProviderUsage('opencode', summaries);
  assert.ok(ocText.includes('OpenCode · usage'));
  assert.ok(ocText.includes('Quota: 12% (weekly)'));
  assert.ok(ocText.includes('Secondary limit: 45%'));
  assert.ok(ocText.includes('OpenCode Go plan'));

  const missing = formatProviderUsage('kimi', summaries);
  assert.ok(missing.includes('недоступны'));
});
