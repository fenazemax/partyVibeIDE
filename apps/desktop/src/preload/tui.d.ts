export interface TuiActivity {
  busy: boolean;
  dirtyWorktrees: string[];
}

export interface TuiLaunch {
  id: string;
  worktreeId: string;
  cwd: string;
  cols: number;
  rows: number;
}
