import type { AgentType } from '@partyvibe/shared';

export interface TuiActivity {
  busy: boolean;
  dirtyWorktrees: string[];
}

export interface TuiAppearance {
  id: string;
  theme: 'lucent-orng' | 'nord' | 'dracula' | 'cursor-dark' | 'black' | 'white';
  model?: string;
  account?: string;
  sessionId?: string;
}

export interface TuiLaunch {
  id: string;
  worktreeId: string;
  cwd: string;
  cols: number;
  rows: number;
  agentType?: AgentType;
  shareWithParty?: boolean;
  initialSessionId?: string;
}
