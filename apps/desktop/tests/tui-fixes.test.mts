import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatCliSpawnArgs } from '../src/daemon/tui/cli-runner.ts';

test('formatCliSpawnArgs preserves multiline prompts and shell metacharacters on Windows useShell', () => {
  const raw = ['exec', '--model', 'gpt-5', 'first line\nsecond line & third | "quoted" (ok)'];
  const winShell = formatCliSpawnArgs(raw, true, 'win32');
  assert.equal(winShell[0], 'exec');
  assert.equal(winShell[1], '--model');
  assert.equal(winShell[2], 'gpt-5');
  assert.ok(!winShell[3]!.includes('\n'), 'must not contain literal LF');
  assert.ok(!winShell[3]!.includes('\r'), 'must not contain literal CR');
  assert.equal(
    winShell[3],
    '"first line second line & third | \\"quoted\\" (ok)"',
  );

  // Handles CRLF and trailing backslashes safely
  const crlf = formatCliSpawnArgs(['line1\r\nline2\\'], true, 'win32');
  assert.equal(crlf[0], '"line1 line2\\\\"');

  // Non-shell or non-Windows leaves args untouched
  assert.deepEqual(formatCliSpawnArgs(raw, false, 'win32'), raw);
  assert.deepEqual(formatCliSpawnArgs(raw, true, 'linux'), raw);
});
