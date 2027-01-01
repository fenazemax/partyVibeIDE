import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appendQuoteToDraft,
  computeQuotePopoverPosition,
  formatSelectionQuoteMessage,
  MAX_SELECTION_QUOTE_CHARS,
  normalizeSelectedText,
  QUOTE_POPOVER_TOP_SAFE_INSET,
} from '../src/renderer/src/utils/selectionQuote.ts';

test('normalizeSelectedText normalizes line endings, collapses blank runs, and truncates softly', () => {
  assert.equal(normalizeSelectedText('   \r\n  '), '');
  assert.equal(normalizeSelectedText('  hello\r\n\r\n\r\n\r\nworld  '), 'hello\n\nworld');

  const oversized = 'a'.repeat(MAX_SELECTION_QUOTE_CHARS + 50);
  const truncated = normalizeSelectedText(oversized);
  assert.equal(truncated.length, MAX_SELECTION_QUOTE_CHARS + 1);
  assert.ok(truncated.endsWith('…'));
});

test('formatSelectionQuoteMessage formats clean markdown blockquote with optional comment', () => {
  assert.equal(formatSelectionQuoteMessage('   '), '');
  assert.equal(
    formatSelectionQuoteMessage('line one\n\nline two'),
    '> line one\n>\n> line two',
  );
  assert.equal(
    formatSelectionQuoteMessage('const x = 1;', 'Объясни эту строку'),
    '> const x = 1;\n\nОбъясни эту строку',
  );
  assert.equal(
    formatSelectionQuoteMessage('quoted', '   '),
    '> quoted',
  );
});

test('appendQuoteToDraft inserts cleanly into empty or non-empty composer drafts', () => {
  assert.equal(appendQuoteToDraft('', '> hi'), '> hi\n');
  assert.equal(appendQuoteToDraft('   ', '> hi'), '> hi\n');
  assert.equal(
    appendQuoteToDraft('Привет, посмотри:\n  ', '> hi\n\nвот тут'),
    'Привет, посмотри:\n\n> hi\n\nвот тут\n',
  );
});

test('computeQuotePopoverPosition places above by default, flips below near top, and clamps horizontally', () => {
  const viewport = { width: 1200, height: 800 };
  const size = { width: 348, height: 96 };

  // Normal placement above selection
  const above = computeQuotePopoverPosition(
    { left: 500, top: 300, right: 660, bottom: 320, width: 160, height: 20 },
    viewport,
    size,
  );
  assert.equal(above.placement, 'above');
  assert.equal(above.top, 300 - 96 - 8);
  assert.equal(above.left, Math.round(580 - 348 / 2));

  // Flip below when selection is right under the titlebar
  const below = computeQuotePopoverPosition(
    { left: 500, top: 52, right: 620, bottom: 72, width: 120, height: 20 },
    viewport,
    size,
  );
  assert.equal(below.placement, 'below');
  assert.equal(below.top, 72 + 8);

  // Clamp near left and right edges
  const nearLeft = computeQuotePopoverPosition(
    { left: 4, top: 300, right: 24, bottom: 320, width: 20, height: 20 },
    viewport,
    size,
  );
  assert.equal(nearLeft.left, 12);

  const nearRight = computeQuotePopoverPosition(
    { left: 1150, top: 300, right: 1190, bottom: 320, width: 40, height: 20 },
    viewport,
    size,
  );
  assert.equal(nearRight.left, 1200 - 348 - 12);

  // Never goes above titlebar safe inset
  const cramped = computeQuotePopoverPosition(
    { left: 400, top: 20, right: 500, bottom: 760, width: 100, height: 740 },
    viewport,
    size,
  );
  assert.ok(cramped.top >= QUOTE_POPOVER_TOP_SAFE_INSET);
});
