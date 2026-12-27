import type { GitCommitSummary } from '@partyvibe/shared';

export interface CommitGraphRow {
  commit: GitCommitSummary;
  lane: number;
  lanesBefore: Array<string | null>;
  lanesAfter: Array<string | null>;
  parentLanes: number[];
  laneCount: number;
}

/**
 * Assigns each commit to a graph lane using git log order (children before parents).
 * `lanesBefore` / `lanesAfter` describe the branch tips crossing the top and bottom
 * of a row, so the renderer can draw straight lanes and merge curves without Git's
 * ASCII graph.
 */
export function buildCommitGraph(commits: readonly GitCommitSummary[]): CommitGraphRow[] {
  let lanes: Array<string | null> = [];
  const rows: CommitGraphRow[] = [];

  for (const commit of commits) {
    const before = [...lanes];
    let lane = before.indexOf(commit.hash);
    if (lane === -1) {
      lane = before.findIndex((tip) => tip === null);
      if (lane === -1) {
        lane = before.length;
        before.push(null);
      }
    }

    const after = [...before];
    for (let index = 0; index < after.length; index += 1) {
      if (index !== lane && after[index] === commit.hash) after[index] = null;
    }

    const [primary, ...extraParents] = commit.parents;
    if (primary) {
      const existing = after.findIndex((tip, index) => index !== lane && tip === primary);
      after[lane] = existing === -1 ? primary : null;
    } else {
      after[lane] = null;
    }

    for (const parent of extraParents) {
      if (!parent || after.includes(parent)) continue;
      let slot = after.findIndex((tip, index) => index !== lane && tip === null);
      if (slot === -1) {
        slot = after.length;
        after.push(null);
      }
      after[slot] = parent;
    }

    const parentLanes: number[] = [];
    for (const parent of commit.parents) {
      if (!parent) continue;
      const index = after.indexOf(parent);
      if (index !== -1 && !parentLanes.includes(index)) parentLanes.push(index);
    }

    let end = after.length;
    while (end > 0 && after[end - 1] === null) end -= 1;
    const trimmedAfter = after.slice(0, end);
    const laneCount = Math.max(before.length, trimmedAfter.length, lane + 1);
    rows.push({
      commit,
      lane,
      lanesBefore: before,
      lanesAfter: trimmedAfter,
      parentLanes,
      laneCount,
    });
    lanes = [...trimmedAfter];
  }

  return rows;
}
