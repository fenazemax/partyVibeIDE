export const COLLAPSED_PROJECTS_STORAGE_KEY = 'partyvibe:collapsedProjects:v1';

export type ProjectCollapseGroup = 'local' | 'own' | 'friend';

export interface CollapsedProjectsState {
  local: Record<string, boolean>;
  own: Record<string, boolean>;
  friend: Record<string, boolean>;
}

export interface CollapseStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const GROUPS: ProjectCollapseGroup[] = ['local', 'own', 'friend'];

function emptyCollapsedProjects(): CollapsedProjectsState {
  return { local: {}, own: {}, friend: {} };
}

function normalizeGroup(raw: unknown): Record<string, boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === true && key.trim()) result[key] = true;
  }
  return result;
}

export function parseCollapsedProjects(raw: unknown): CollapsedProjectsState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyCollapsedProjects();
  const record = raw as Record<string, unknown>;
  return {
    local: normalizeGroup(record.local),
    own: normalizeGroup(record.own),
    friend: normalizeGroup(record.friend),
  };
}

function defaultStorage(): CollapseStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export function loadCollapsedProjects(storage?: CollapseStorage): CollapsedProjectsState {
  try {
    const target = storage ?? defaultStorage();
    if (!target) return emptyCollapsedProjects();
    const raw = target.getItem(COLLAPSED_PROJECTS_STORAGE_KEY);
    if (!raw) return emptyCollapsedProjects();
    return parseCollapsedProjects(JSON.parse(raw));
  } catch {
    return emptyCollapsedProjects();
  }
}

export function saveCollapsedProjects(
  state: CollapsedProjectsState,
  storage?: CollapseStorage,
): void {
  try {
    const target = storage ?? defaultStorage();
    if (!target) return;
    const serialized = Object.fromEntries(
      GROUPS.map((group) => [
        group,
        Object.fromEntries(Object.entries(state[group]).filter(([, collapsed]) => collapsed === true)),
      ]),
    );
    target.setItem(COLLAPSED_PROJECTS_STORAGE_KEY, JSON.stringify(serialized));
  } catch {
    // Keep the state for this session when storage is unavailable.
  }
}

export function isProjectCollapsed(
  state: CollapsedProjectsState,
  group: ProjectCollapseGroup,
  key: string,
): boolean {
  return state[group][key] === true;
}

export function setProjectCollapsed(
  state: CollapsedProjectsState,
  group: ProjectCollapseGroup,
  key: string,
  collapsed: boolean,
): CollapsedProjectsState {
  if (isProjectCollapsed(state, group, key) === collapsed) return state;
  return {
    ...state,
    [group]: { ...state[group], [key]: collapsed },
  };
}

export function expandActiveProjects(
  state: CollapsedProjectsState,
  active: { localProjectId?: string | null; friendProjectKey?: string | null },
): CollapsedProjectsState {
  let next = state;
  if (active.localProjectId) {
    next = setProjectCollapsed(next, 'local', active.localProjectId, false);
    next = setProjectCollapsed(next, 'own', active.localProjectId, false);
  }
  if (active.friendProjectKey) {
    next = setProjectCollapsed(next, 'friend', active.friendProjectKey, false);
  }
  return next;
}

export function friendProjectGroupKey(
  ownerId: string,
  projectKey: string | undefined,
  projectName: string | undefined,
): string {
  return JSON.stringify([ownerId, projectKey ?? projectName ?? '']);
}
