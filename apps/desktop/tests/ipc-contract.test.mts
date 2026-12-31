import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SRC = path.join(ROOT, 'apps', 'desktop', 'src');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

function collectMainChannels(): { handled: Set<string>; sentEvents: Set<string> } {
  const handled = new Set<string>();
  const sentEvents = new Set<string>();
  for (const file of walk(path.join(SRC, 'main'))) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/(?:handleIpc|ipcMain\.(?:handle|handleOnce|on|once))\(\s*['"]([^'"]+)['"]/g)) {
      handled.add(match[1]!);
    }
    for (const match of source.matchAll(/(?:webContents|sender|target|wc|browserWindow)\.send\(\s*['"]([^'"]+)['"]/g)) {
      sentEvents.add(match[1]!);
    }
    // broadcastParty(channel: 'party:event' | 'party:snapshot', ...)
    for (const match of source.matchAll(/function broadcastParty\(\s*channel:\s*([^,)]+)/g)) {
      for (const quoted of match[1]!.matchAll(/['"]([^'"]+)['"]/g)) sentEvents.add(quoted[1]!);
    }
    // for (const action of ['get', 'check', ...] as const) handleIpc(`desktop-update:${action}`, ...)
    for (const match of source.matchAll(/(?:handleIpc|ipcMain\.(?:handle|on))\(\s*`([^`$]+)\$\{(\w+)\}`/g)) {
      const [, prefix, variable] = match;
      const loop = new RegExp(`for\\s*\\(\\s*const\\s+${variable}\\s+of\\s+\\[([^\\]]+)\\]\\s+as\\s+const`).exec(source);
      if (!loop) continue;
      for (const quoted of loop[1]!.matchAll(/['"]([^'"]+)['"]/g)) handled.add(`${prefix}${quoted[1]}`);
    }
  }
  return { handled, sentEvents };
}

function collectPreloadChannels(): { invoked: Set<string>; subscribed: Set<string> } {
  const invoked = new Set<string>();
  const subscribed = new Set<string>();
  for (const file of walk(path.join(SRC, 'preload'))) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/ipcRenderer\.(?:invoke|send|sendSync)\(\s*['"]([^'"]+)['"]/g)) {
      invoked.add(match[1]!);
    }
    for (const match of source.matchAll(/ipcRenderer\.(?:on|once)\(\s*['"]([^'"]+)['"]/g)) {
      subscribed.add(match[1]!);
    }
  }
  return { invoked, subscribed };
}

function setDiff(left: Set<string>, right: Set<string>): string[] {
  return [...left].filter((value) => !right.has(value)).sort();
}

test('preload invoke/send channels match main-process IPC handlers in both directions', () => {
  const main = collectMainChannels();
  const preload = collectPreloadChannels();
  assert.deepEqual(
    setDiff(preload.invoked, main.handled),
    [],
    'preload exposes channels with no main handler (add handleIpc in main)',
  );
  assert.deepEqual(
    setDiff(main.handled, preload.invoked),
    [],
    'main registers handlers that preload never exposes (update PartyVibeAPI + api)',
  );
});

test('preload event subscriptions match events sent from main in both directions', () => {
  const main = collectMainChannels();
  const preload = collectPreloadChannels();
  assert.deepEqual(
    setDiff(preload.subscribed, main.sentEvents),
    [],
    'preload listens for events main never sends',
  );
  assert.deepEqual(
    setDiff(main.sentEvents, preload.subscribed),
    [],
    'main sends events that preload never forwards to the renderer',
  );
});
