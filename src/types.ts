export type OrchestrationLane =
  | 'tiny'
  | 'fast'
  | 'standard'
  | 'hard'
  | 'plan'
  | 'vision'
  | 'review'
  | 'design'
  | 'commit'
  | 'auto';

export type ThinkingLevel =
  | 'off'
  | 'auto'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max';

export type TaskState = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled' | 'timed_out';

export interface ResolvedRoute {
  lane: string;
  role: string;
  model: string;
  thinking?: string;
  source: string;
}

export interface TaskArtifact {
  name: string;
  type: 'patch' | 'report' | 'log' | 'json' | 'text';
  path?: string;
  content?: unknown;
  sizeBytes?: number;
}
export interface TaskRecord {
  taskId: string;
  runId?: string;
  title: string;
  prompt: string;
  state: TaskState;
  lane: string;
  role: string;
  model: string;
  thinking?: string;
  tabId?: string;
  paneId?: string;
  agentName?: string;
  cwd: string;
  worktreePath?: string;
  worktreeBranch?: string;
  closeOnComplete?: boolean;
  timeoutMs?: number;
  deadlineAt?: number;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  resultSummary?: string;
  artifacts?: TaskArtifact[];
  error?: string;
}

export interface SpawnWorkerOptions {
  prompt: string;
  title?: string;
  name?: string;
  taskId?: string;
  lane?: OrchestrationLane;
  role?: string;
  model?: string;
  thinking?: ThinkingLevel;
  cwd?: string;
  worktree?: boolean;
  timeout?: number;
  startTimeout?: number;
  lines?: number;
  close?: boolean;
  raw?: boolean;
  saveSession?: boolean;
  signal?: AbortSignal;
}

export interface WorkerResult {
  ok: boolean;
  taskId?: string;
  name: string;
  tabId?: string;
  paneId?: string;
  title: string;
  lane?: string;
  role?: string;
  model: string;
  thinking?: string;
  worktreePath?: string;
  result: string;
  artifacts?: TaskArtifact[];
  error?: string;
}

export interface SubmitTaskOptions {
  prompt: string;
  title?: string;
  lane?: OrchestrationLane;
  role?: string;
  model?: string;
  thinking?: ThinkingLevel;
  cwd?: string;
  worktree?: boolean;
  timeout?: number;
  closeOnComplete?: boolean;
  raw?: boolean;
}

export interface TaskStatusOptions {
  taskIds?: string[];
  wait?: boolean;
  timeout?: number;
  pollIntervalMs?: number;
}

export interface CancelTaskOptions {
  taskId?: string;
  close?: boolean;
}

export interface HerdrTab {
  tab_id: string;
  label: string;
  number: number;
  pane_count: number;
  agent_status?: string;
  focused?: boolean;
  workspace_id: string;
}

export interface HerdrPane {
  pane_id: string;
  tab_id: string;
  workspace_id: string;
  agent?: string;
  agent_status?: string;
  focused?: boolean;
  cwd: string;
}
