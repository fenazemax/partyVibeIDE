import { useMemo, type ReactNode } from 'react';
import { GitBranch, RefreshCw, Tag } from 'lucide-react';
import type { GitCommitSummary } from '@partyvibe/shared';
import { buildCommitGraph, type CommitGraphRow } from '../utils/commitGraph';

const GRAPH_COLORS = [
  'var(--accent)',
  'var(--sem-add)',
  'var(--sem-warn)',
  'var(--sem-del)',
  '#3b82f6',
  '#a78bfa',
  '#ec4899',
];
const ROW_HEIGHT = 22;
const LANE_WIDTH = 12;
const PADDING_X = 8;
const MID_Y = ROW_HEIGHT / 2;

function laneColor(lane: number): string {
  return GRAPH_COLORS[lane % GRAPH_COLORS.length]!;
}

function GraphSvg({ row, maxLanes }: { row: CommitGraphRow; maxLanes: number }) {
  const width = PADDING_X * 2 + Math.max(1, maxLanes) * LANE_WIDTH;
  const x = (lane: number) => PADDING_X + lane * LANE_WIDTH;
  const paths: ReactNode[] = [];
  const maxColumns = Math.max(row.lanesBefore.length, row.lanesAfter.length, row.lane + 1);

  for (let lane = 0; lane < maxColumns; lane += 1) {
    if (lane === row.lane) continue;
    const before = row.lanesBefore[lane] ?? null;
    const after = row.lanesAfter[lane] ?? null;
    if (before === row.commit.hash) {
      paths.push(
        <path
          key={`in-${lane}`}
          d={`M ${x(lane)} 0 Q ${x(lane)} ${MID_Y} ${x(row.lane)} ${MID_Y}`}
          fill="none"
          stroke={laneColor(lane)}
          strokeWidth={1.5}
        />,
      );
    } else if (before !== null) {
      paths.push(
        <line
          key={`lane-${lane}`}
          x1={x(lane)}
          y1={0}
          x2={x(lane)}
          y2={ROW_HEIGHT}
          stroke={laneColor(lane)}
          strokeWidth={1.5}
        />,
      );
    } else if (after !== null) {
      paths.push(
        <line
          key={`new-lane-${lane}`}
          x1={x(lane)}
          y1={0}
          x2={x(lane)}
          y2={ROW_HEIGHT}
          stroke={laneColor(lane)}
          strokeWidth={1.5}
          opacity={0.35}
        />,
      );
    }
  }

  if (row.lanesBefore[row.lane] !== null && row.lanesBefore[row.lane] !== undefined) {
    paths.push(
      <line
        key="node-in"
        x1={x(row.lane)}
        y1={0}
        x2={x(row.lane)}
        y2={MID_Y}
        stroke={laneColor(row.lane)}
        strokeWidth={1.5}
      />,
    );
  }
  for (const parentLane of row.parentLanes) {
    if (parentLane === row.lane) {
      paths.push(
        <line
          key={`parent-${parentLane}`}
          x1={x(row.lane)}
          y1={MID_Y}
          x2={x(row.lane)}
          y2={ROW_HEIGHT}
          stroke={laneColor(row.lane)}
          strokeWidth={1.5}
        />,
      );
    } else {
      paths.push(
        <path
          key={`parent-${parentLane}`}
          d={`M ${x(row.lane)} ${MID_Y} C ${x(row.lane)} ${MID_Y + 6}, ${x(parentLane)} ${ROW_HEIGHT - 6}, ${x(parentLane)} ${ROW_HEIGHT}`}
          fill="none"
          stroke={laneColor(row.lane)}
          strokeWidth={1.5}
        />,
      );
    }
  }

  return (
    <svg
      width={width}
      height={ROW_HEIGHT}
      viewBox={`0 0 ${width} ${ROW_HEIGHT}`}
      className="shrink-0"
      aria-hidden="true"
    >
      {paths}
      <circle
        cx={x(row.lane)}
        cy={MID_Y}
        r={3.8}
        fill={laneColor(row.lane)}
        stroke="var(--bg-canvas)"
        strokeWidth={1.5}
      />
    </svg>
  );
}

function refInfo(ref: string): { label: string; tag: boolean } {
  if (ref.startsWith('tag: ')) return { label: ref.slice(5), tag: true };
  return { label: ref.replace(/^HEAD -> /, ''), tag: false };
}

export function CommitGraph({
  commits,
  loading,
  error,
  onRefresh,
}: {
  commits: GitCommitSummary[];
  loading: boolean;
  error: string;
  onRefresh: () => void;
}) {
  const rows = useMemo(() => buildCommitGraph(commits), [commits]);
  const maxLanes = useMemo(
    () => rows.reduce((max, row) => Math.max(max, row.laneCount), 1),
    [rows],
  );

  return (
    <div className="mt-2 border-t border-[var(--border-hairline)] pt-1">
      <div className="flex items-center justify-between px-2 py-1 text-[12px] text-[var(--text-secondary)]">
        <span className="inline-flex items-center gap-1.5">
          <GitBranch className="h-3.5 w-3.5 text-[var(--text-muted)]" />
          <span>Граф</span>
        </span>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          title="Обновить граф"
          aria-label="Обновить граф"
          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>
      {error ? (
        <div role="alert" className="break-words px-2 py-1 text-[11.5px] text-[var(--sem-warn)]">
          {error}
        </div>
      ) : loading && commits.length === 0 ? (
        <div className="px-2 py-1 text-[11.5px] text-[var(--text-muted)]">Загрузка графа…</div>
      ) : commits.length === 0 ? (
        <div className="px-2 py-1 text-[11.5px] text-[var(--text-muted)]">Коммитов пока нет</div>
      ) : (
        <div className="space-y-0.5">
          {rows.map((row) => (
            <div
              key={row.commit.hash}
              title={`${row.commit.hash}\n${row.commit.author}\n${row.commit.date}`}
              className="flex min-w-0 items-stretch rounded-md hover:bg-[var(--bg-hover)]"
            >
              <GraphSvg row={row} maxLanes={maxLanes} />
              <div className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pr-2">
                <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--text-primary)]">
                  {row.commit.subject || row.commit.hash.slice(0, 7)}
                </span>
                {row.commit.refs.slice(0, 2).map((ref) => {
                  const info = refInfo(ref);
                  return (
                    <span
                      key={ref}
                      title={ref}
                      className={`inline-flex max-w-28 shrink-0 items-center gap-0.5 truncate rounded px-1 py-0.5 text-[10px] font-medium ${
                        info.tag
                          ? 'bg-[var(--sem-warn)]/15 text-[var(--sem-warn)]'
                          : 'bg-[var(--accent)]/15 text-[var(--accent)]'
                      }`}
                    >
                      {info.tag ? (
                        <Tag className="h-2.5 w-2.5 shrink-0" />
                      ) : (
                        <GitBranch className="h-2.5 w-2.5 shrink-0" />
                      )}
                      <span className="truncate">{info.label}</span>
                    </span>
                  );
                })}
                {row.commit.refs.length > 2 && (
                  <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                    +{row.commit.refs.length - 2}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
