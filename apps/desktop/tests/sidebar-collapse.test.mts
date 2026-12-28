import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  COLLAPSED_PROJECTS_STORAGE_KEY,
  expandActiveProjects,
  friendProjectGroupKey,
  isProjectCollapsed,
  loadCollapsedProjects,
  parseCollapsedProjects,
  saveCollapsedProjects,
  setProjectCollapsed,
  type CollapseStorage,
  type CollapsedProjectsState,
} from '../src/renderer/src/utils/sidebarCollapse.ts';

function memoryStorage(initial?: string): CollapseStorage & { value: string | null } {
  const store: CollapseStorage & { value: string | null } = {
    value: initial ?? null,
    getItem(key: string) {
      return key === COLLAPSED_PROJECTS_STORAGE_KEY ? store.value : null;
    },
    setItem(key: string, value: string) {
      if (key === COLLAPSED_PROJECTS_STORAGE_KEY) store.value = value;
    },
  };
  return store;
}

test('collapsed project state defaults to expanded and tolerates corrupt storage', () => {
  assert.deepEqual(loadCollapsedProjects(memoryStorage()), { local: {}, own: {}, friend: {} });
  assert.deepEqual(loadCollapsedProjects(memoryStorage('not-json')), { local: {}, own: {}, friend: {} });
  assert.deepEqual(parseCollapsedProjects({ local: { a: true, b: false, '': true }, own: ['x'], friend: null }), {
    local: { a: true },
    own: {},
    friend: {},
  });
  assert.deepEqual(loadCollapsedProjects(undefined), { local: {}, own: {}, friend: {} });
});

test('toggling projects keeps buckets and project keys independent', () => {
  let state: CollapsedProjectsState = { local: {}, own: {}, friend: {} };
  state = setProjectCollapsed(state, 'own', 'project-1', true);
  state = setProjectCollapsed(state, 'friend', friendProjectGroupKey('u1', 'repo', 'repo'), true);
  state = setProjectCollapsed(state, 'local', 'project-1', true);

  assert.equal(isProjectCollapsed(state, 'own', 'project-1'), true);
  assert.equal(isProjectCollapsed(state, 'friend', friendProjectGroupKey('u1', 'repo', 'repo')), true);
  assert.equal(isProjectCollapsed(state, 'local', 'project-1'), true);
  assert.equal(isProjectCollapsed(state, 'own', 'project-2'), false);
  assert.equal(isProjectCollapsed(state, 'friend', friendProjectGroupKey('u2', 'repo', 'repo')), false);

  const unchanged = setProjectCollapsed(state, 'own', 'project-1', true);
  assert.equal(unchanged, state);

  state = setProjectCollapsed(state, 'own', 'project-1', false);
  assert.equal(isProjectCollapsed(state, 'own', 'project-1'), false);
  assert.equal(isProjectCollapsed(state, 'friend', friendProjectGroupKey('u1', 'repo', 'repo')), true);
  assert.equal(isProjectCollapsed(state, 'local', 'project-1'), true);
});

test('collapsed state persists only collapsed entries and restores after restart', () => {
  const storage = memoryStorage();
  let state: CollapsedProjectsState = { local: {}, own: {}, friend: {} };
  state = setProjectCollapsed(state, 'own', 'project-1', true);
  state = setProjectCollapsed(state, 'own', 'project-2', false);
  state = setProjectCollapsed(state, 'friend', friendProjectGroupKey('u1', 'k1', 'name'), true);
  saveCollapsedProjects(state, storage);

  assert.equal(
    storage.value,
    JSON.stringify({
      local: {},
      own: { 'project-1': true },
      friend: { [friendProjectGroupKey('u1', 'k1', 'name')]: true },
    }),
  );
  const restored = loadCollapsedProjects(storage);
  assert.equal(isProjectCollapsed(restored, 'own', 'project-1'), true);
  assert.equal(isProjectCollapsed(restored, 'own', 'project-2'), false);
  assert.equal(isProjectCollapsed(restored, 'friend', friendProjectGroupKey('u1', 'k1', 'name')), true);

  state = setProjectCollapsed(state, 'own', 'project-1', false);
  saveCollapsedProjects(state, storage);
  assert.equal(isProjectCollapsed(loadCollapsedProjects(storage), 'own', 'project-1'), false);
});

test('active project selection expands only that project and leaves the rest collapsed', () => {
  const friendKey = friendProjectGroupKey('u1', 'k1', 'repo');
  let state: CollapsedProjectsState = { local: {}, own: {}, friend: {} };
  state = setProjectCollapsed(state, 'local', 'project-1', true);
  state = setProjectCollapsed(state, 'own', 'project-1', true);
  state = setProjectCollapsed(state, 'local', 'project-2', true);
  state = setProjectCollapsed(state, 'friend', friendKey, true);

  const unchanged = expandActiveProjects(state, { localProjectId: 'project-3' });
  assert.equal(unchanged, state);

  const localExpanded = expandActiveProjects(state, { localProjectId: 'project-1' });
  assert.equal(isProjectCollapsed(localExpanded, 'local', 'project-1'), false);
  assert.equal(isProjectCollapsed(localExpanded, 'own', 'project-1'), false);
  assert.equal(isProjectCollapsed(localExpanded, 'local', 'project-2'), true);
  assert.equal(isProjectCollapsed(localExpanded, 'friend', friendKey), true);

  const friendExpanded = expandActiveProjects(state, { friendProjectKey: friendKey });
  assert.equal(isProjectCollapsed(friendExpanded, 'friend', friendKey), false);
  assert.equal(isProjectCollapsed(friendExpanded, 'local', 'project-1'), true);
  assert.equal(isProjectCollapsed(friendExpanded, 'own', 'project-1'), true);
});

test('friend project group key separates owners and falls back to project name', () => {
  const a = friendProjectGroupKey('user-1', 'project-key', 'partyVibeIDE');
  const b = friendProjectGroupKey('user-2', 'project-key', 'partyVibeIDE');
  const c = friendProjectGroupKey('user-1', undefined, 'partyVibeIDE');
  const d = friendProjectGroupKey('user-1', 'project-key', 'partyVibeIDE');
  assert.notEqual(a, b);
  assert.notEqual(a, c);
  assert.equal(a, d);
  assert.equal(friendProjectGroupKey('user-1', undefined, undefined), JSON.stringify(['user-1', '']));
});
