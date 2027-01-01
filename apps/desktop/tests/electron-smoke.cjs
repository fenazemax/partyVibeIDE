// Local POSIX smoke test against an existing build:
// pnpm --filter @partyvibe/desktop exec electron tests/electron-smoke.cjs
const { app, ipcMain } = require('electron');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtempSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

// Chromium can flush profile files after the JS exit event. Clean up from the parent.
const childHome = process.argv.includes('--smoke-child') && process.env.PARTYVIBE_SMOKE_HOME;
const home = childHome || mkdtempSync(join(tmpdir(), 'partyvibe-smoke-'));
for (const path of ['home', 'userData', 'sessionData']) app.setPath(path, home);
if (!childHome) {
  const { PATH, TMPDIR, LANG, DISPLAY, XAUTHORITY, XDG_RUNTIME_DIR, WAYLAND_DISPLAY } = process.env;
  const child = spawnSync(process.execPath, [__filename, '--smoke-child', ...process.argv.slice(2)], {
    stdio: 'inherit', timeout: 60000,
    env: { PATH, TMPDIR, LANG, DISPLAY, XAUTHORITY, XDG_RUNTIME_DIR, WAYLAND_DISPLAY,
      PARTYVIBE_SMOKE_HOME: home, HOME: home, USERPROFILE: home, ZDOTDIR: home,
      PARTYVIBE_SMOKE_SCREENSHOTS: process.env.PARTYVIBE_SMOKE_SCREENSHOTS,
      GIT_CONFIG_NOSYSTEM: '1', PARTYVIBE_CDP_PORT: '0' },
  });
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  if (child.error) console.error(child.error);
  return app.exit(child.status ?? 1);
}

const checkProvider = require('./tui-smoke.cjs');
const project = join(home, 'fixture');
execFileSync('git', ['init', '-q', '-b', 'main', project]);
execFileSync('git', ['-c', 'user.name=Smoke', '-c', 'user.email=smoke@example.invalid',
  'commit', '-qm', 'fixture', '--allow-empty'], { cwd: project });
writeFileSync(join(project, 'change.txt'), 'Diff fixture\n');
writeFileSync(join(home, 'partyvibe-state.json'), JSON.stringify({
  projects: [{ id: 'fixture', name: 'fixture', rootPath: project, addedAt: Date.now() }],
}));

async function smoke(screenshots, contextOnly) {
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

  if (contextOnly) {
    const terminalAgent = () => document.querySelector('[aria-label="Выбор агента для терминала"]');
    await wait('initial terminal', () => terminalAgent()?.value === 'pty');
    terminalAgent().value = 'claude';
    terminalAgent().dispatchEvent(new Event('change', { bubbles: true }));
    tab('Чат').click();
    const ring = () => document.querySelector('[aria-label^="Заполнение контекста модели:"]');
    await wait('context indicator', ring);
    ring().click();
    const compact = () => [...document.querySelectorAll('button')].find(el => el.textContent.includes('(/compact)'));
    await wait('context usage in short composer', () => compact()?.offsetHeight);
    const heading = [...document.querySelectorAll('span')].find(el => el.textContent === 'Контекст модели');
    for (const el of [heading, compact()]) {
      const rect = el.getBoundingClientRect();
      if (!el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + 1))) {
        throw new Error(`Clipped context popover: ${el.textContent}`);
      }
    }
    if (screenshots) await window.partyvibe.partyRefreshThreadHistory('capture:context');
    ring().click();
    await wait('context popover closed', () => !compact()?.offsetHeight);
    return 'context popover';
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
    // The terminal fits and restores focus on the frame after it becomes visible.
    let fitted = false;
    requestAnimationFrame(() => requestAnimationFrame(() => { fitted = true; }));
    await wait(`${phase} terminal layout`, () => fitted && visible());
    await Promise.all(ids.map(async (pid, i) => {
      const el = terminals()[i];
      const input = el.querySelector('textarea');
      input.focus();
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
  const peer = () => [...sidebar.querySelectorAll('button')].find(el => el.textContent.includes('guest · feature'));
  await wait('party worktree with chats', peer);
  peer().click();
  const choose = (el, value) => {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const threadPicker = () => workspace.querySelector('select[aria-label="Сессия друга"]');
  await wait('live unsent draft', () => threadPicker() && workspace.innerText.includes('unsent fixture'));
  if (tab('TUI')) throw new Error('Private TUI exposed in spectator mode');
  choose(workspace.querySelector('[aria-label="Связать с локальным проектом"]'), 'fixture');
  choose(threadPicker(), 'chat_B');
  await wait('second agent thread', () => workspace.innerText.includes('second answer') &&
    !workspace.innerText.includes('first answer') && !workspace.innerText.includes('unsent fixture'));
  const pin = [...workspace.querySelectorAll('button')].find(el => el.textContent.includes('Закрепить в Пати'));
  pin.click();
  await wait('pinned activity', () => tools.innerText.includes('second answer'));
  tab('Мои').click();
  await wait('explicit project link', () => sidebar.innerText.includes('guest · feature'));
  localCard().click();
  await wait('local workspace beside pinned activity', () =>
    workspace.querySelector('[aria-label="Выбор агента"]') && tools.innerText.includes('second answer'));
  tools.querySelector('[role="tab"]').click();
  await wait('same-file advisory', () => tools.innerText.includes('guest#0002 · feature'));
  tab('Пати').click();
  await wait('remote worktree', remoteCard);
  remoteCard().click();
  await wait('spectator', () => grid.querySelector('h2')?.textContent === 'remote' && hidden());
  tools.querySelector('[role="tab"]').click();
  await wait('diff-only mode', () => selected('Unified') && tab('Split')?.disabled
    && tools.innerText.includes('remote change') && !tools.querySelector('.diff-pane-left'));
  tab('Unified').click(); // The forced layout must not overwrite the local Split preference.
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

  const update = () => document.querySelector('header button[aria-haspopup="dialog"]');
  const details = () => document.querySelector('dialog[open]');
  const button = (root, text) => [...(root?.querySelectorAll('button') ?? [])]
    .find(el => el.textContent.trim() === text);
  const restart = () => button(details(), 'Перезапустить и установить');
  function edit(el, value) {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  document.querySelector('header button[title^="Открыть профиль"]').click();
  const profile = () => [...document.forms].find(form => form.textContent.includes('PartyVibeIDE 1.2.3'));
  await wait('current desktop version in profile', () => button(profile(), 'Проверить обновления'));
  button(profile(), 'Проверить обновления').click();
  await wait('manual update check', () => button(profile(), 'Проверить обновления')?.disabled);
  const manual = () => document.querySelector('header button[title^="Открыть GitHub Releases"]');
  await wait('unsigned release link', () => manual()?.textContent.includes('Update · 1.2.4')
    && profile()?.textContent.includes('PartyVibeIDE-1.2.4-mac-arm64.dmg'));
  button(profile(), 'Отмена').click();
  await wait('manual update outside profile', () => !profile() && !details());
  manual().click();
  await wait('manual release opened without installation', () => !manual() && !details());
  document.querySelector('header button[title^="Открыть профиль"]').click();
  await wait('check for signed updates', () => button(profile(), 'Проверить обновления'));
  button(profile(), 'Проверить обновления').click();
  await wait('available update', () => update()?.textContent.includes('Update · 1.2.4')
    && profile()?.textContent.includes('Версия 1.2.4'));
  button(profile(), 'Отмена').click();
  await wait('profile closed without starting download', () => !profile() && !details());
  update().click();
  await wait('download progress', () => details()?.querySelector('progress')?.value === 37);
  await wait('retry failed download', () => button(details(), 'Повторить'));
  button(details(), 'Повторить').click();
  await wait('new check succeeded', () => !details() && update()?.textContent.includes('1.2.4'));
  update().click();
  await wait('verification', () => details()?.textContent.includes('Проверка обновления'));
  await wait('explicit restart choice', () => restart() && !restart().disabled);
  if (!details().textContent.includes('1.2.3') || !details().textContent.includes('Тестовый выпуск')) {
    throw new Error('Missing update details');
  }
  button(details(), 'Позже').click();
  await wait('defer without disturbing shells', () => !details() && !grid.inert && String(pids()) === String(ids));

  await window.partyvibe.partySetActiveSpace('room');
  const roomTab = () => [...tools.querySelectorAll('[role="tab"]')].find(el => el.textContent.startsWith('Пати'));
  const draft = () => tools.querySelector('input[placeholder^="Написать"]');
  roomTab().click();
  await wait('party composer', draft);
  edit(draft(), 'Не отправлять');
  await window.partyvibe.partySetActiveSpace(null);
  await wait('previous room hidden', () => !draft());
  tab('Файлы').click();
  await wait('editable fixture', () => button(tools, 'change.txt'));
  button(tools, 'change.txt').click();
  const editor = () => tools.querySelector('textarea:not(.xterm-helper-textarea)');
  await wait('file loaded', () => editor()?.value.includes('Diff fixture'));
  edit(editor(), 'Не потерять');
  update().click();
  await wait('file and hidden room block restart', () => restart()?.disabled
    && details().textContent.includes('Файлы') && details().textContent.includes('черновики'));
  button(details(), 'Позже').click();
  await wait('file edits preserved', () => !grid.inert && editor()?.value === 'Не потерять');
  button(tools, 'Сохранить').click();
  await wait('file saved', () => button(tools, 'Сохранить')?.disabled);
  await window.partyvibe.partySetActiveSpace('room');
  roomTab().click();
  await wait('draft preserved', () => draft()?.value === 'Не отправлять');
  edit(draft(), '');
  update().click();
  await wait('restart re-enabled', () => restart() && !restart().disabled);
  restart().click();
  await wait('install lock', () => grid.inert && details()?.textContent.includes('Подготовка к перезапуску')
    && !button(details(), 'Позже'));
  await wait('main-process blocker', () => details()?.textContent.includes('Закройте терминалы') && !restart()?.disabled);
  button(details(), 'Позже').click();
  await wait('workspace unlocked', () => !grid.inert && draft());
  tab('Чат').click();
  choose(workspace.querySelector('[aria-label="Выбор агента"]'), 'opencode');
  await window.partyvibe.partySetActiveSpace('room');
  const composer = () => workspace.querySelector('textarea[placeholder^="Задача для"]');
  await wait('party draft indicator', () => composer() && workspace.innerText.includes('Черновик видит вся пати'));
  const branchDetails = workspace.querySelector('[aria-label="Обновить локальный статус"]').parentElement.firstElementChild;
  branchDetails.click();
  await wait('local branch monitor', () => workspace.innerText.includes('main · Есть незакоммиченные изменения'));
  if (!workspace.querySelector('[aria-label="Базовая ветка"]').nextElementSibling.disabled) {
    throw new Error('Fetch enabled in a project without remotes');
  }
  branchDetails.click();
  const enterText = (value) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(composer(), value);
    composer().dispatchEvent(new Event('input', { bubbles: true }));
  };
  const agent = workspace.querySelector('[aria-label="Выбор агента"]');
  const image = new DataTransfer();
  const gif = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='), c => c.charCodeAt(0));
  image.items.add(new File([gif], 'draft.gif', { type: 'image/gif' }));
  const fileInput = workspace.querySelector('input[type=file]');
  fileInput.files = image.files;
  fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  const removeImage = () => workspace.querySelector('[aria-label="Удалить вложение draft.gif"]');
  await wait('attachment without text', () => removeImage() && !composer().value);
  update().click();
  await wait('attachment blocks install', () => restart()?.disabled && details().textContent.includes('вложения'));
  button(details(), 'Позже').click();
  await wait('unsent attachment preserved', () => !grid.inert && removeImage());
  removeImage().click();
  await wait('attachment cleared', () => !removeImage());
  choose(agent, 'claude');
  await wait('Claude chat', () => composer()?.placeholder.includes('claude'));
  enterText('DB_PASSWORD=never-send');
  await wait('sensitive input held back', () => workspace.innerText.includes('Возможный секрет'));
  enterText('never-send');
  await wait('editing a sensitive draft requires consent', () => workspace.innerText.includes('Приватный черновик'));
  choose(agent, 'codex');
  await wait('Codex has a separate draft', () => composer()?.placeholder.includes('codex') && !composer().value);
  update().click();
  await wait('hidden Claude draft blocks install', () => restart()?.disabled && details().textContent.includes('черновики'));
  button(details(), 'Позже').click();
  await wait('hidden draft preserved', () => !grid.inert && !details());
  choose(agent, 'claude');
  await wait('Claude draft stays private', () => composer()?.value === 'never-send' &&
    workspace.innerText.includes('Приватный черновик'));
  enterText('');
  await wait('clear Claude draft before checking other blockers', () => !composer().value);
  choose(agent, 'opencode');
  await wait('OpenCode draft restored', () => composer()?.placeholder.includes('opencode') && !composer().value);
  enterText('draft visible');
  await wait('draft IPC', () => document.title === 'draft published');
  await window.partyvibe.partySetActiveSpace(null);
  await wait('clear on leaving', () => document.title === 'draft cleared');
  await window.partyvibe.partySetActiveSpace('room');
  const workspaceButton = text => button(workspace, text);
  await wait('draft held after returning to room', () => workspaceButton('Поделиться в «Room»'));
  workspaceButton('Поделиться в «Room»').click();
  await wait('share with room after confirmation', () => document.title === 'draft published');
  workspace.querySelector('button[title^="Меняет видимость"]').click();
  await wait('private chat clears draft', () => document.title === 'draft cleared' && composer().value === 'draft visible');
  const proposal = () => document.querySelector('[role="dialog"][aria-label="Перезапуск сервера пати"]');
  const voteButton = label => [...(proposal()?.querySelectorAll('button') ?? [])]
    .find(el => el.innerText.trim() === label);
  const propose = async (id) => {
    await window.partyvibe.partyRefreshThreadHistory(id);
    await wait('restart proposal', () => proposal()?.querySelector('[role="timer"]') &&
      document.activeElement === voteButton('Позже') && proposal().innerText.includes('0 из 2'));
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    if (document.activeElement.dispatchEvent(enter)) throw new Error('Enter must not vote');
    voteButton('Разрешить перезапуск').click();
    await wait('waiting for second desktop', () => proposal()?.innerText.includes('1 из 2') &&
      proposal().innerText.includes('Ждём остальных') && voteButton('Разрешить перезапуск').disabled);
  };
  await propose('postpone');
  update().click();
  await wait('relay vote blocks install', () => restart()?.disabled && details().textContent.includes('голосования'));
  button(details(), 'Позже').click();
  await wait('return to relay vote', () => !grid.inert && !details());
  voteButton('Позже').click();
  await wait('restart postponed', () => !proposal());
  await propose('agree');
  await window.partyvibe.partyRefreshThreadHistory('unanimous');
  await wait('restart approved', () => document.querySelector('[data-phase="approved"]') && !proposal());
  await window.partyvibe.partyRefreshThreadHistory('reconnected');
  await wait('draft survives reconnect', () => !document.querySelector('[data-phase="approved"]') &&
    composer()?.value === 'draft visible' && workspace.innerText.includes('Приватный чат'));
  if (String(pids()) !== String(ids)) throw new Error('Relay restart replaced local terminals');
  enterText('/rev');
  await wait('slash picker', () => workspace.querySelector('button[title="Review staged changes"]'));
  workspace.querySelector('button[title="Review staged changes"]').click();
  await wait('command inserted without submission', () => composer().value === '/review ' && document.activeElement === composer());
  enterText('private prompt');
  workspace.querySelector('button[title="Отправить (Enter)"]').click();
  await wait('private run', () => document.title === 'private run' && !composer().value);
  workspace.querySelector('button[title^="Меняет видимость"]').click();
  await wait('public source chat', () => workspace.innerText.includes('Черновик видит вся пати'));
  workspaceButton('Сессии OpenCode').click();
  await wait('OpenCode session browser', () => workspace.querySelector('dialog[open]') && workspaceButton('Продолжить'));
  workspaceButton('Архив').click();
  await wait('archived sessions', () => workspaceButton('Восстановить'));
  workspaceButton('Архив').click();
  await wait('active sessions', () => workspaceButton('Продолжить'));
  workspaceButton('Продолжить').click();
  await wait('resume in private chat', () => !workspace.querySelector('dialog[open]') &&
    workspace.innerText.includes('Приватный чат') && workspace.innerText.includes('imported history'));

  // Real Rust client, PTY, socket, utility process and disposable SQLite profile.
  const tui = () => workspace.querySelector('[aria-label="PartyVibe TUI"]');
  const terminalText = () => tui()?.querySelector('.xterm-rows')?.textContent.replace(/\s+/g, '') ?? '';
  const input = () => tui().querySelector('textarea');
  const paste = text => {
    input().focus();
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    input().dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }));
  };
  const press = (key, keyCode, extra = {}) => input().dispatchEvent(
    new KeyboardEvent('keydown', { key, keyCode, ...extra, bubbles: true, cancelable: true }));
  const enter = (shiftKey = false) => press('Enter', 13, { shiftKey });
  const capture = async name => {
    if (screenshots) await window.partyvibe.partyRefreshThreadHistory(`capture:${name}`);
  };
  const command = text => { paste(text); enter(); };
  const activity = [];
  let paneId;
  const offAppearance = window.partyvibe.onTuiAppearance(({ id }) => { paneId = id; });
  const unsubscribe = window.partyvibe.onTuiActivity(state => activity.push(state));
  tab('TUI').click();
  await wait('private TUI attached', () => selected('TUI') && /Newsession|fixture|main/i.test(terminalText()));
  const original = tui();
  await capture('welcome');
  press('p', 80, { ctrlKey: true });
  await wait('TUI commands', () => terminalText().includes('/stop'));
  await capture('commands');
  press('Escape', 27);
  await wait('TUI commands closed', () => !terminalText().includes('/stop'));
  const screenWidth = original.querySelector('.xterm-screen').offsetWidth;
  drag(leftGrip, -28);
  await wait('TUI resize', () => original.querySelector('.xterm-screen').offsetWidth > screenWidth &&
    terminalText().includes('Newsession'));
  paste('Проба\r\n貼');
  enter(true);
  paste('旅');
  await wait('Unicode multiline TUI draft', () => terminalText().includes('Проба') &&
    terminalText().includes('貼') && terminalText().includes('旅') &&
    activity.at(-1)?.dirtyWorktrees.length && !activity.some(s => s.busy));
  tab('Чат').click();
  await wait('TUI retained behind chat', () => selected('Чат') && !original.offsetWidth);
  update().click();
  await wait('hidden TUI draft blocks install', () => restart()?.disabled && details().textContent.includes('TUI'));
  button(details(), 'Позже').click();
  await wait('TUI can resume', () => !grid.inert);
  tab('TUI').click();
  await wait('TUI draft restored', () => original.offsetWidth && original === tui() && terminalText().includes('旅'));
  enter();
  await wait('local reply streaming', () => activity.at(-1)?.busy && !activity.at(-1).dirtyWorktrees.length &&
    terminalText().includes('Simulatedreply.'));
  tui().querySelector('[aria-label="Закрыть TUI"]').click();
  await wait('TUI detached', () => selected('Чат') && !tui());
  update().click();
  await wait('detached TUI run blocks install', () => restart()?.disabled && details().textContent.includes('работы агентов'));
  await wait('background reply complete', () => !activity.at(-1).busy);
  await wait('detached TUI releases install', () => restart() && !restart().disabled);
  button(details(), 'Позже').click();
  await wait('reopen TUI', () => !grid.inert);
  tab('TUI').click();
  await wait('TUI reattached with completed history', () => tui() !== original &&
    terminalText().includes('9-character') && terminalText().includes('returntothisone.'));
  update().click();
  await wait('idle TUI does not block restart', () => restart() && !restart().disabled);
  button(details(), 'Позже').click();
  await wait('TUI unlocked', () => !grid.inert);
  paste('/new');
  enter();
  paste('cancel me');
  await wait('immediate paste targets the new session', () => terminalText().includes('Newsession') &&
    terminalText().includes('cancelme') && !terminalText().includes('Проба'));
  enter();
  await wait('new TUI run starts', () => activity.at(-1)?.busy && terminalText().includes('streaming'));
  press('Escape', 27);
  await wait('TUI run cancelled', () => !activity.at(-1).busy && terminalText().includes('cancelled'));
  paste('/sessions');
  enter();
  await wait('TUI session picker', () => terminalText().includes('Sessions') && terminalText().includes('Проба'));
  press('ArrowDown', 40);
  enter();
  await wait('previous session restored', () => terminalText().includes('returntothisone.') && !terminalText().includes('cancelled'));
  await capture('history');
  command('/themes');
  await wait('TUI themes', () => terminalText().includes('Black') && terminalText().includes('White'));
  await capture('themes');
  press('ArrowDown', 40);
  enter();
  await wait('black theme', () => tui().style.backgroundColor === 'rgb(0, 0, 0)');
  await capture('black');
  command('/themes');
  await wait('TUI theme chooser restored', () => terminalText().includes('White'));
  press('ArrowDown', 40);
  enter();
  await wait('white theme', () => tui().style.backgroundColor === 'rgb(255, 255, 255)');
  await capture('white');
  command('/connect');
  await wait('sign in action', () => terminalText().includes('ContinuewithChatGPT'));
  await capture('accounts');
  enter();
  await wait('account model picker', () => terminalText().includes('Fixturemodel') && !terminalText().includes('Hiddenmodel'));
  await capture('models');
  enter();
  await wait('new ChatGPT session', () => terminalText().includes('UsingChatGPTplan') && !terminalText().includes('Проба'));
  command('Hello model');
  await wait('private ChatGPT stream', () => terminalText().includes('Privatestreamcomplete.') &&
    !terminalText().includes('offline-fixture') && !activity.at(-1)?.busy);
  await capture('chatgpt');
  tui().querySelector('[aria-label="Закрыть TUI"]').click();
  await wait('hide model session', () => selected('Чат') && !tui());
  // Submit before the binding is known. Preserve the edit, but require a fresh
  // Enter once the user can see this is a real account.
  await new Promise((resolve, reject) => {
    const observer = new MutationObserver(() => {
      if (!tui()?.querySelector('textarea')) return;
      observer.disconnect();
      if (!tui().innerText.includes('Открываем сессию')) return reject(new Error('Expected pending TUI binding'));
      command('early draft');
      resolve();
    });
    observer.observe(workspace, { subtree: true, childList: true });
    tab('TUI').click();
  });
  await wait('model and theme survive reopen', () => tui()?.style.backgroundColor === 'rgb(255, 255, 255)' &&
    terminalText().includes('Privatestreamcomplete.') && terminalText().includes('UsingChatGPTplan') &&
    terminalText().includes('earlydraft') && activity.at(-1)?.dirtyWorktrees.length && !activity.at(-1)?.busy);
  press('u', 85, { ctrlKey: true });
  await wait('early draft cleared', () => !terminalText().includes('earlydraft'));
  command('/usage');
  command('/inspect read the change');
  await wait('approved worktree read and second model response', () =>
    terminalText().includes('Privatestreaminspected.') && !activity.at(-1)?.busy);
  await capture('inspection');
  command('/models');
  await wait('catalog limit', () => terminalText().includes('ChatGPTusagelimit'));
  command('paused');
  await wait('catalog failure pauses inference', () => terminalText().includes('Review/usage') &&
    activity.at(-1)?.dirtyWorktrees.length && !activity.at(-1)?.busy);
  press('u', 85, { ctrlKey: true });
  command('/models');
  await wait('choose model after limit', () => terminalText().includes('Enterselect'));
  enter();
  await wait('return to private session', () => terminalText().includes('Privatestreaminspected.'));
  command('/accounts');
  await wait('account management', () => terminalText().includes('Ssignout'));
  window.partyvibe.writePty(paneId, 's');
  await wait('sign-out confirmation', () => terminalText().includes('SignoutofChatGPT?'));
  window.partyvibe.writePty(paneId, 'y');
  await wait('sign-out pending', () => terminalText().includes('Loadingaccounts'));
  press('Escape', 27);
  command('/accounts');
  await wait('local sign-out precedes revocation', () => terminalText().includes('signedout'));
  await window.partyvibe.partyRefreshThreadHistory('dismissed:logout');
  press('Escape', 27);
  command('/demo');
  await wait('back to local demo', () => terminalText().includes('Newsession') && !terminalText().includes('UsingChatGPTplan'));
  if (screenshots) {
    await window.partyvibe.partyRefreshThreadHistory('viewport:wide');
    await wait('wide workspace layout', () => tui().clientWidth > 760);
    await capture('wide');
    await window.partyvibe.partyRefreshThreadHistory('viewport:narrow');
    await wait('narrow workspace layout', () => tui().clientWidth === 390);
    await capture('narrow');
  }
  tui().querySelector('[aria-label="Закрыть TUI"]').click();
  await wait('legacy chat after TUI', () => workspace.innerText.includes('imported history') && !tui());
  unsubscribe();
  offAppearance();
  if (document.title !== 'private run') throw new Error('Unexpected agent or draft IPC');
  return { pids: ids, viewport: [innerWidth, innerHeight], controls: controls.length, columns: columns.map(c => c.width),
    screens: screens.map(s => [s.width, s.height]) };
}

app.once('browser-window-created', (_, win) => {
  // The test may run behind the user's editor. Keep the terminal fit and redraw frames running.
  win.webContents.setBackgroundThrottling(false);
  win.webContents.session.webRequest.onBeforeRequest(({ url }, done) => {
    done({ cancel: /^(https?|wss?):/.test(url) });
  });
  // Keep agent discovery and party state offline. PTY and Git IPC stay real.
  const user = { id: 'local', username: 'local', handle: 'local#0001', avatarColor: '#888888' };
  const remote = { id: 'wt:guest:remote', ownerId: 'guest', ownerHandle: 'guest#0002',
    name: 'remote', projectName: 'example', branch: 'remote', visibility: 'diff_only',
    isOnline: true, agentStatus: 'idle', watchers: [], sharedPorts: [], whitelistedScripts: [],
    diffSummary: [{ path: 'remote.txt', status: 'M', additions: 1, deletions: 0, isSecret: false }] };
  const first = { id: 'chat_A', agentType: 'opencode' };
  const second = { id: 'chat_B', agentType: 'claude' };
  const peer = { ...remote, id: 'wt:guest:feature', name: 'feature', branch: 'feature', projectKey: 'clone',
    visibility: 'party', spaceId: 'room', threads: [first, second],
    diffSummary: [{ path: 'change.txt', status: 'M', additions: 1, deletions: 0, isSecret: false }] };
  const own = { ...peer, ownerId: user.id, id: 'published', localId: `fixture:${realpathSync.native(project).toLowerCase()}` };
  const snapshot = { connected: true, supportsDrafts: true, user, serverUrl: 'https://example.invalid', activeSpaceId: 'room',
    friends: [], incomingRequests: [], outgoingRequests: [],
    spaces: [{ id: 'room', name: 'Room', ownerId: user.id, members: [user], worktrees: [remote, peer, own], chatMessages: [] }] };
  function stub(channel, handler) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, handler);
  }
  // No feed access or real installation. Keep the real preload subscription and invocations.
  const release = { currentVersion: '1.2.3', version: '1.2.4', notes: 'Тестовый выпуск', size: 1048576 };
  let state = { currentVersion: release.currentVersion, phase: 'idle' };
  let downloads = 0, checks = 0, installs = 0, links = 0;
  const emit = (phase, data) => {
    state = { ...release, phase, ...data };
    win.webContents.send('desktop-update:state', state);
    return state;
  };
  const pause = () => new Promise(resolve => setTimeout(resolve, 350));
  stub('desktop-update:get', () => state);
  stub('desktop-update:openRelease', (_, ...args) => {
    if (args.length || state.phase !== 'manual' || downloads || installs) throw new Error('Unexpected manual update action');
    links++;
    emit('idle');
  });
  stub('desktop-update:check', async () => {
    checks++;
    emit('checking');
    await pause();
    if (checks === 1) return emit('manual', { manualAsset: 'PartyVibeIDE-1.2.4-mac-arm64.dmg' });
    return emit('available');
  });
  stub('desktop-update:download', async () => {
    downloads++;
    emit('downloading', { percent: 37 });
    await pause();
    if (downloads === 1) return emit('error', { message: 'Сеть недоступна' });
    emit('verifying');
    await pause();
    return emit('ready');
  });
  stub('desktop-update:install', async () => {
    installs++;
    emit('installing');
    await pause();
    return emit('ready', { message: 'Закройте терминалы.' });
  });
  stub('agents:detect', () => [{ type: 'pty', label: 'Universal PTY Shell', available: true },
    { type: 'claude', label: 'Claude', available: false },
    { type: 'codex', label: 'Codex', available: false },
    { type: 'opencode', label: 'OpenCode', available: false }]);
  stub('agents:usage', () => []);
  stub('agents:models', () => []);
  stub('git:log', () => []);
  stub('git:commit', () => ({ hash: 'abc1234' }));
  stub('notifications:show', () => true);
  stub('notifications:close', () => ({ ok: true }));
  stub('notifications:takePendingClick', () => null);
  let resumed;
  stub('opencode:history', (_, id) => resumed && resumed === id
    ? [{ type: 'user_message', id: 'old', ts: 1, text: 'imported history' }] : []);
  stub('opencode:commands', () => [{ name: 'review', description: 'Review staged changes' }]);
  stub('composer:commands', (_, opts) => opts?.agentType === 'opencode'
    ? [{ name: 'review', description: 'Review staged changes', kind: 'command', provider: 'opencode' }]
    : [{ name: 'grill-me', description: 'A relentless interview', kind: 'skill', provider: opts?.agentType }]);
  stub('composer:files', () => [
    { path: 'src', kind: 'dir' },
    { path: 'src/app.ts', kind: 'file' },
  ]);
  stub('opencode:sessions', (_, cwd, archived) => [
    { id: archived ? 'archived' : 'original', title: 'Example', updated: 1234, busy: false },
  ]);
  stub('opencode:manage', (_, cwd, input) => {
    if (input.action !== 'resume' || input.sessionId !== 'original' || !input.chatId?.startsWith('sess_')) {
      throw new Error('Expected a fresh local binding');
    }
    resumed = input.chatId;
  });
  stub('party:draft', (_, target, text) => {
    if (target.worktreeId !== own.id || target.thread.agentType !== 'opencode' ||
      !['draft visible', ''].includes(text)) throw new Error('Invalid shared draft');
    return win.webContents.executeJavaScript(text ? 'document.title="draft published"' : 'document.title="draft cleared"');
  });
  stub('agents:runPrompt', async (_, opts) => {
    if (opts.share || opts.prompt !== 'private prompt') throw new Error('Private prompt must stay on this machine');
    await win.webContents.executeJavaScript('document.title="private run"');
    return { ok: true };
  });
  stub('party:getSnapshot', () => snapshot);
  let proposal;
  const notify = () => win.webContents.send('party:event', { type: 'relay.restart', restart: proposal });
  // Drive the offline relay fixture via a read-only stub. Real socket voting is tested in party.test.mts.
  const screenshots = process.env.PARTYVIBE_SMOKE_SCREENSHOTS;
  stub('party:refreshThreadHistory', async (_, id) => {
    if (id === 'dismissed:logout') return checkProvider.dismiss();
    if (screenshots && id === 'capture:context') {
      win.setMinimumSize(980, 640);
      for (const [w, h] of [[1440, 900], [980, 700]]) {
        win.setContentSize(w, h);
        await new Promise(resolve => setTimeout(resolve, 300));
        const shot = await win.webContents.capturePage();
        writeFileSync(join(screenshots, `context-${w}.png`), shot.toPNG({ scaleFactor: 1 }));
      }
      return;
    }
    if (screenshots && id === 'viewport:wide') {
      win.setContentSize(1536, 1040);
      return;
    }
    if (screenshots && id === 'viewport:narrow') {
      await win.webContents.executeJavaScript(`Object.assign(document.querySelector('[aria-label="PartyVibe TUI"]').style,
        {width: '390px', height: '844px'})`);
      return;
    }
    if (screenshots && /^capture:[a-z]+$/.test(id)) {
      await new Promise(resolve => setTimeout(resolve, 100));
      const rect = await win.webContents.executeJavaScript(`(() => {
        const { x, y, width, height } = document.querySelector('[aria-label="PartyVibe TUI"]').getBoundingClientRect();
        return {x, y, width, height};
      })()`);
      const shot = await win.webContents.capturePage(rect);
      writeFileSync(join(screenshots, `${id.slice(8)}.png`), shot.toPNG());
      return;
    }
    if (id === 'reconnected') {
      win.webContents.send('party:snapshot', { ...snapshot, connected: false });
      win.webContents.send('party:snapshot', snapshot);
      return;
    }
    if (id === 'unanimous') {
      proposal = { ...proposal, agreed: 2, phase: 'approved', expiresAt: Date.now() + 10000 };
    } else {
      proposal = { requestId: id, revision: 'a'.repeat(40), expiresAt: Date.now() + 60000,
        phase: 'pending', agreed: 0, total: 2 };
    }
    notify();
  });
  stub('party:voteRestart', (_, id, agree) => {
    if (id !== proposal.requestId || proposal.phase !== 'pending' || agree === !!proposal.agreed) {
      throw new Error('Unexpected vote');
    }
    proposal = { ...proposal, agreed: agree ? 1 : 0, phase: agree ? 'pending' : 'cancelled' };
    notify();
    return true;
  });
  stub('party:watchWorktree', (_, id) => {
    if (id === peer.id) {
      win.webContents.send('party:event', { type: 'worktree.history', worktreeId: id, comments: [], strokes: [],
        events: [first, second].map((thread, index) => ({ type: 'assistant_text', id: thread.id,
          messageId: 'shared', ts: 1, thread, delta: index ? 'second answer' : 'first answer', done: true })) });
      win.webContents.send('party:event', { type: 'agent.draft', worktreeId: id, thread: first, text: 'unsent fixture' });
    }
    return { ok: true };
  });
  stub('party:remoteFileTree', () => []);
  stub('party:remoteFileDiff', (_, { targetWorktreeId, relPath, status }) => {
    const target = [remote, peer].find(wt => wt.id === targetWorktreeId);
    if (!target?.diffSummary.some(file => file.path === relPath && file.status === status)) {
      throw new Error('Unexpected remote diff request');
    }
    const added = `${target.name} change`;
    return {
      path: relPath, status, isBinary: false,
      unifiedDiff: `--- a/${relPath}\n+++ b/${relPath}\n@@ -1 +1,2 @@\n existing line\n+${added}\n`,
      oldContent: target.visibility === 'party' ? 'existing line\n' : '',
      newContent: target.visibility === 'party' ? `existing line\n${added}\n` : '',
    };
  });
  stub('party:setActiveSpace', (_, activeSpaceId) => {
    snapshot.activeSpaceId = activeSpaceId;
    win.webContents.send('party:snapshot', snapshot);
    return snapshot;
  });
  const contextOnly = process.argv.includes('--context-only');
  win.setContentSize(1024, 640);
  function finish(error, result) {
    if (!error && (checks !== 3 || downloads !== 2 || installs !== 1 || links !== 1)) {
      error = new Error(`Unexpected update IPC counts: ${JSON.stringify({ checks, downloads, installs, links })}`);
    }
    if (error) console.error(error);
    else console.log('PASS: independent shells, collaboration and private TUI streaming, drafts, recovery and cancellation', result);
    win.destroy();
    app.exit(error ? 1 : 0);
  }
  setTimeout(() => finish(new Error('Electron smoke test timed out')), 45000);
  win.webContents.once('did-finish-load', () => {
    const pid = win.webContents.getOSProcessId();
    const sandboxed = app.getAppMetrics().find(metric => metric.pid === pid)?.sandboxed;
    if (process.platform === 'darwin' && !sandboxed) return finish(new Error('Renderer sandbox not confirmed'));
    win.webContents.executeJavaScript(`(${smoke})(${Boolean(screenshots)}, ${contextOnly})`)
      .then(result => {
        if (!contextOnly) { checkProvider(); return finish(null, { sandboxed, ...result }); }
        console.log('PASS:', result);
        win.destroy();
        app.exit(0);
      }).catch(finish);
  });
});
require('../out/main/index.js');
