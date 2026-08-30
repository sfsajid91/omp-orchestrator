export type OrchestrationLane =
  | "tiny"
  | "fast"
  | "standard"
  | "hard"
  | "plan"
  | "vision"
  | "review"
  | "design"
  | "commit"
  | "auto";

export type ThinkingLevel =
  | "off"
  | "auto"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export interface ResolvedRoute {
  lane: string;
  role: string;
  model: string;
  thinking?: string;
  source: string;
}

export interface SpawnWorkerOptions {
  prompt: string;
  title?: string;
  name?: string;
  lane?: OrchestrationLane;
  role?: string;
  model?: string;
  thinking?: ThinkingLevel;
  cwd?: string;
  timeout?: number;
  startTimeout?: number;
  lines?: number;
  close?: boolean;
  raw?: boolean;
  saveSession?: boolean;
}

export interface WorkerResult {
  ok: boolean;
  name: string;
  tabId?: string;
  paneId?: string;
  title: string;
  lane?: string;
  role?: string;
  model: string;
  thinking?: string;
  result: string;
  error?: string;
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
