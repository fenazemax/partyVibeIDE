import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  RIGHT_PANEL_ACTIONS_CLASS,
  RIGHT_PANEL_HEADER_LAYOUT_CLASS,
  RIGHT_PANEL_TAB_BASE_CLASS,
  RIGHT_PANEL_TABLIST_CLASS,
} from '../src/renderer/src/utils/rightPanelHeader.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const RIGHT_PANEL = path.join(
  ROOT,
  'apps',
  'desktop',
  'src',
  'renderer',
  'src',
  'components',
  'RightPanel.tsx',
);

function classes(value: string): string[] {
  return value.split(/\s+/);
}

test('right panel header wraps actions below non-shrinking tabs when narrow (#237)', () => {
  assert.ok(classes(RIGHT_PANEL_HEADER_LAYOUT_CLASS).includes('flex-wrap'));
  assert.ok(classes(RIGHT_PANEL_HEADER_LAYOUT_CLASS).includes('shrink-0'));

  const tablist = classes(RIGHT_PANEL_TABLIST_CLASS);
  assert.ok(tablist.includes('shrink-0'));
  assert.equal(tablist.includes('flex-wrap'), false);

  const tab = classes(RIGHT_PANEL_TAB_BASE_CLASS);
  assert.ok(tab.includes('shrink-0'));
  assert.ok(tab.includes('whitespace-nowrap'));

  const actions = classes(RIGHT_PANEL_ACTIONS_CLASS);
  assert.ok(actions.includes('ml-auto'));
  assert.ok(actions.includes('shrink-0'));

  const source = readFileSync(RIGHT_PANEL, 'utf8');
  assert.ok(source.includes('${RIGHT_PANEL_HEADER_LAYOUT_CLASS} border-b'));
  assert.ok(source.includes('role="tablist" className={RIGHT_PANEL_TABLIST_CLASS}'));
  assert.ok(source.includes('className={`${RIGHT_PANEL_TAB_BASE_CLASS} ${FLAT_FOCUS_RING}'));
  assert.ok(source.includes('<div className={RIGHT_PANEL_ACTIONS_CLASS}>'));
});
