// Local POSIX smoke test against an existing build:
// pnpm --filter @partyvibe/desktop exec electron tests/electron-smoke.cjs
const { app, ipcMain } = require('electron');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

// Chromium can flush profile files after the JS exit event. Clean up from the parent.
const childHome = process.argv.includes('--smoke-child') && process.env.PARTYVIBE_SMOKE_HOME;
const home = childHome || mkdtempSync(join(tmpdir(), 'partyvibe-smoke-'));
for (const path of ['home', 'userData', 'sessionData']) app.setPath(path, home);
if (!childHome) {
  const { PATH, TMPDIR, LANG, DISPLAY, XAUTHORITY, XDG_RUNTIME_DIR, WAYLAND_DISPLAY } = process.env;
  const child = spawnSync(process.execPath, [__filename, '--smoke-child'], {
    stdio: 'inherit', timeout: 40000,
    env: { PATH, TMPDIR, LANG, DISPLAY, XAUTHORITY, XDG_RUNTIME_DIR, WAYLAND_DISPLAY,
      PARTYVIBE_SMOKE_HOME: home, HOME: home, USERPROFILE: home, ZDOTDIR: home,
      GIT_CONFIG_NOSYSTEM: '1', PARTYVIBE_CDP_PORT: '0' },
  });
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  if (child.error) console.error(child.error);
  return app.exit(child.status ?? 1);
}

const project = join(home, 'fixture');
execFileSync('git', ['init', '-q', '-b', 'main', project]);
execFileSync('git', ['-c', 'user.name=Smoke', '-c', 'user.email=smoke@example.invalid',
  'commit', '-qm', 'fixture', '--allow-empty'], { cwd: project });
writeFileSync(join(project, 'change.txt'), 'Diff fixture\n');
writeFileSync(join(home, 'partyvibe-state.json'), JSON.stringify({
  projects: [{ id: 'fixture', name: 'fixture', rootPath: project, addedAt: Date.now() }],
}));

async function smoke() {
  const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content;
  if (!csp?.split(';').some(rule => rule.trim() === "script-src 'self'")) {
    throw new Error(`Expected production script policy, got: ${csp}`);
  }
  async function wait(description, predicate) {
    const deadline = Date.now() + 6000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${description}\n${document.body.innerText}`);
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  }
  const tab = label => [...document.querySelectorAll('[role="tab"]')]
    .find(el => el.textContent.trim() === label);
  const selected = label => tab(label)?.getAttribute('aria-selected') === 'true';
  const terminals = () => [...document.querySelectorAll('.xterm')];
  const pids = () => terminals().map(el => el.closest('section')
    .querySelector('[role="status"]')?.textContent.match(/PID (\d+)/)?.[1]);

  function drag(grip, dx, dy = 0) {
    const r = grip.getBoundingClientRect();
    const clientX = Math.floor(r.left + r.width / 2);
    const clientY = Math.floor(r.top + r.height / 2);
    if (document.elementFromPoint(clientX, clientY) !== grip) {
      throw new Error(`Unreachable splitter: ${grip.ariaLabel}`);
    }
    grip.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX, clientY, buttons: 1 }));
    const end = { clientX: clientX + dx, clientY: clientY + dy };
    window.dispatchEvent(new MouseEvent('mousemove', { ...end, buttons: 1 }));
    window.dispatchEvent(new MouseEvent('mouseup', end));
  }

  await wait('Universal PTY', () => document.querySelector('[aria-label="Выбор агента"]')?.value === 'pty'
    && selected('Терминал агента') && innerWidth === 1024 && innerHeight === 640);
  const grid = document.querySelector('header + div');
  const [sidebar, leftGrip, workspace, rightGrip, tools] = grid.children;
  if (grid.children.length !== 5 || ![leftGrip, rightGrip].every(el =>
    el.matches('[role="separator"][aria-orientation="vertical"]'))) throw new Error('Expected two pane splitters');
  const diffGrip = () => tools.querySelector('[role="separator"][aria-orientation="horizontal"]');
  const usageGrip = sidebar.querySelector('[role="separator"][aria-orientation="horizontal"]');
  const usage = usageGrip.nextElementSibling;
  const usageHeight = usage.offsetHeight - 16;
  drag(usageGrip, 0, 16);
  await wait('Usage resize persisted', () => usage.offsetHeight === usageHeight
    && Number(localStorage.getItem('partyvibe:usageHeight')) === usageHeight);
  await wait('Diff file list', diffGrip);
  const list = diffGrip().previousElementSibling;
  const resizedHeight = list.offsetHeight + 16;
  drag(diffGrip(), 0, 16);
  await wait('Diff resize persisted', () => list.offsetHeight === resizedHeight
    && Number(localStorage.getItem('partyvibe:diffListHeight')) === resizedHeight);
  tab('Split').click();
  await wait('local split diff', () => selected('Split'));
  tab('Терминал').click();
  await wait('two shell PIDs', () => terminals().length === 2 && pids().every(Boolean));
  const ids = pids();
  const hosts = terminals();
  const hidden = () => hosts.every(el => el.isConnected && !el.offsetWidth);
  const visible = () => hosts.every(el => el.isConnected && el.offsetWidth);
  if (ids[0] === ids[1]) throw new Error('Both terminals use the same shell');

  // Exercise input and rendered output without touching the system clipboard.
  async function probe(phase) {
    await Promise.all(ids.map(async (pid, i) => {
      const el = terminals()[i];
      const input = el.querySelector('textarea');
      const clipboardData = new DataTransfer();
      const name = i ? 'right' : 'center';
      const init = phase === 'start' ? `pane=${name}; ` : '';
      clipboardData.setData('text/plain', `${init}echo ${phase}-$pane-$$`);
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
      const expected = `${phase}-${name}-${pid}`;
      const screen = el.querySelector('.xterm-rows');
      await wait(expected, () => screen.textContent.includes(expected));
      if (!screen.textContent.includes(`start-${name}-${pid}`)) throw new Error(`${name} lost output`);
    }));
  }
  await probe('start');
  tab('Чат').click();
  tab('Файлы').click();
  await wait('both terminals hidden', () => selected('Чат') && selected('Файлы') && hidden());
  tab('Терминал агента').click();
  tab('Терминал').click();
  await wait('both terminals restored', visible);
  for (const [label, panel, grip, dx, key] of [
    ['Панель проектов и пати', sidebar, leftGrip, 16, 'partyvibe:sidebarWidth'],
    ['Панель инструментов', tools, rightGrip, -16, 'partyvibe:rightPanelWidth'],
  ]) {
    const width = panel.clientWidth + Math.abs(dx);
    drag(grip, dx);
    await wait(`${label} resize persisted`, () => panel.clientWidth === width
      && Number(localStorage.getItem(key)) === width && workspace.clientWidth >= 400);
    const toggle = document.querySelector(`[aria-label="${label}"]`);
    toggle.click();
    await wait(`${label} collapsed`, () => toggle.getAttribute('aria-expanded') === 'false'
      && panel.inert && !panel.clientWidth && !grip.clientWidth && hosts.every(el => el.isConnected));
    toggle.click();
    await wait(`${label} expanded`, () => toggle.getAttribute('aria-expanded') === 'true'
      && !panel.inert && panel.clientWidth === width && grip.clientWidth && visible());
  }

  // Lose the spectator selection before selecting the local worktree again.
  const remoteCard = () => [...sidebar.querySelectorAll('button')].find(el => el.textContent.includes('guest · remote'));
  const localCard = () => [...sidebar.querySelectorAll('.cursor-pointer')].find(el => el.textContent.includes('main'));
  tab('Пати').click();
  await wait('remote worktree', remoteCard);
  remoteCard().click();
  await wait('spectator', () => grid.querySelector('h2')?.textContent === 'remote' && hidden());
  tools.querySelector('[role="tab"]').click();
  await wait('diff-only mode', () => selected('Unified') && tab('Split')?.disabled
    && tools.textContent.includes('remote change'));
  await window.partyvibe.partySetActiveSpace(null);
  await wait('empty workspace with mounted terminals', () => grid.querySelector('h1') && hidden());
  tab('Мои').click();
  await wait('local worktree card', () => selected('Мои') && localCard());
  localCard().click();
  await wait('local split diff restored', () => selected('Split') && !tab('Split').disabled);
  tab('Терминал').click();
  await wait('original terminals after spectating', () => selected('Терминал агента') && visible());
  await probe('restored');
  if (String(pids()) !== String(ids)) throw new Error('Shell PIDs changed');

  const columns = [sidebar, workspace, tools].map(el => el.getBoundingClientRect());
  const screens = terminals().map(el => el.querySelector('.xterm-screen').getBoundingClientRect());
  const controls = document.querySelectorAll(
    '[role="tab"], header button[aria-expanded], section select, section button[title*="терминал"]'
  );
  for (const control of controls) {
    const r = control.getBoundingClientRect();
    if (!control.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) {
      throw new Error(`Unreachable control: ${control.title || control.ariaLabel || control.textContent}`);
    }
  }
  if (innerWidth !== 1024 || innerHeight !== 640 || grid.scrollWidth > innerWidth
    || columns[1].width < 400 || columns.some(c => !c.width || c.bottom > innerHeight)
    || screens.some((s, i) => !s.width || !s.height || s.left < columns[i + 1].left
      || s.right > columns[i + 1].right || s.bottom > innerHeight)) {
    throw new Error(`Invalid layout: ${JSON.stringify({ columns, screens })}`);
  }
  return { pids: ids, viewport: [innerWidth, innerHeight], controls: controls.length, columns: columns.map(c => c.width),
    screens: screens.map(s => [s.width, s.height]) };
}

app.once('browser-window-created', (_, win) => {
  win.webContents.session.webRequest.onBeforeRequest(({ url }, done) => {
    done({ cancel: /^(https?|wss?):/.test(url) });
  });
  // Keep agent discovery and party state offline. PTY and Git IPC stay real.
  const user = { id: 'local', username: 'local', handle: 'local#0001', avatarColor: '#888888' };
  const remote = { id: 'wt:guest:remote', ownerId: 'guest', ownerHandle: 'guest#0002',
    name: 'remote', projectName: 'example', branch: 'remote', visibility: 'diff_only',
    isOnline: true, agentStatus: 'idle', watchers: [], sharedPorts: [], whitelistedScripts: [],
    diffSummary: [{ path: 'remote.txt', status: 'M', additions: 1, deletions: 0 }] };
  const snapshot = { connected: true, user, serverUrl: 'https://example.invalid', activeSpaceId: 'room',
    friends: [], incomingRequests: [], outgoingRequests: [],
    spaces: [{ id: 'room', name: 'Room', ownerId: user.id, members: [user], worktrees: [remote], chatMessages: [] }] };
  function stub(channel, handler) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, handler);
  }
  stub('agents:detect', () => [{ type: 'pty', label: 'Universal PTY Shell', available: true }]);
  stub('agents:usage', () => []);
  stub('agents:models', () => []);
  stub('party:getSnapshot', () => snapshot);
  stub('party:watchWorktree', () => ({ ok: true }));
  stub('party:remoteFileDiff', () => ({ path: 'remote.txt', unifiedDiff: '+remote change' }));
  stub('party:setActiveSpace', (_, activeSpaceId) => {
    snapshot.activeSpaceId = activeSpaceId;
    win.webContents.send('party:snapshot', snapshot);
    return snapshot;
  });
  win.setContentSize(1024, 640);
  function finish(error, result) {
    if (error) console.error(error);
    else console.log('PASS: independent shells survived panel switches and spectator removal', result);
    win.destroy();
    app.exit(error ? 1 : 0);
  }
  setTimeout(() => finish(new Error('Electron smoke test timed out')), 30000);
  win.webContents.once('did-finish-load', () => {
    const pid = win.webContents.getOSProcessId();
    const sandboxed = app.getAppMetrics().find(metric => metric.pid === pid)?.sandboxed;
    if (process.platform === 'darwin' && !sandboxed) return finish(new Error('Renderer sandbox not confirmed'));
    win.webContents.executeJavaScript(`(${smoke})()`).then(result => finish(null, { sandboxed, ...result }), finish);
  });
});
require('../out/main/index.js');
