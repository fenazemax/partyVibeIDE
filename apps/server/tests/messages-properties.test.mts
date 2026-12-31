import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { parseClientMessage } from '../src/messages.js';

test('parseClientMessage never throws on arbitrary JSON-like input', async () => {
  await fc.assert(
    fc.property(fc.jsonValue({ maxDepth: 4 }), (value) => {
      const parsed = parseClientMessage(value);
      assert.ok(
        parsed === null ||
          (typeof parsed === 'object' && typeof (parsed as { type?: unknown }).type === 'string'),
      );
    }),
    { numRuns: 250 },
  );
});

test('accepted client messages survive a JSON round-trip unchanged', async () => {
  await fc.assert(
    fc.property(fc.jsonValue({ maxDepth: 4 }), (value) => {
      const parsed = parseClientMessage(value);
      if (parsed === null) return;
      const reparsed = parseClientMessage(JSON.parse(JSON.stringify(parsed)));
      assert.deepEqual(reparsed, parsed);
    }),
    { numRuns: 300 },
  );
});
