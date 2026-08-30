import { closeTab, isHerdrAvailable, listTabs, spawnWorker } from "./herdr.js";
import { loadLaneDefinitions, resolveRoute } from "./models.js";
import type { OrchestrationLane, ThinkingLevel } from "./types.js";

// Type definitions for OMP extension context
interface OMPContext {
  ui?: {
    setStatus?: (name: string, status: string) => void;
    notify?: (message: string, type: "info" | "warning" | "error" | "success") => void;
    theme?: {
      fg?: (color: string, text: string) => string;
      bold?: (text: string) => string;
    };
  };
  isIdle?: () => boolean;
}

interface SpawnArgs {
  prompt: string;
  title?: string;
  lane?: string;
  model?: string;
  thinking?: string;
  cwd?: string;
  timeout?: number;
  close?: boolean;
  raw?: boolean;
}

interface CloseWorkerArgs {
  tab_id: string;
}

interface OMPExtensionAPI {
  registerTool: (tool: {
    name: string;
    description: string;
    parameters: unknown;
    execute: (
      toolCallId: string,
      args: unknown,
      signal: AbortSignal,
      onUpdate: unknown,
      ctx: unknown,
    ) => Promise<{ content: Array<{ type: string; text: string }> }>;
  }) => void;
  registerCommand: (
    name: string,
    options: {
      description: string;
      handler: (args: string, ctx: OMPContext) => Promise<void> | void;
    },
  ) => void;
  typebox: {
    Type: {
      Object: (props: Record<string, unknown>, opts?: unknown) => unknown;
      String: (opts?: unknown) => unknown;
      Optional: (schema: unknown) => unknown;
      Boolean: (opts?: unknown) => unknown;
      Number: (opts?: unknown) => unknown;
      Union: (schemas: unknown[], opts?: unknown) => unknown;
      Literal: (val: unknown) => unknown;
    };
  };
  on: (event: string, handler: (event: unknown, ctx?: unknown) => Promise<unknown> | unknown) => void;
  sendUserMessage: (message: string, opts?: unknown) => void;
}

export default function herdrOrchestratorExtension(pi: OMPExtensionAPI): void {
  const { Type } = pi.typebox;
  let activeWorkersCount = 0;
  let lastCtx: OMPContext | null = null;

  function syncStatus(ctx?: OMPContext): void {
    if (ctx) lastCtx = ctx;
    const c = ctx || lastCtx;
    if (!c?.ui?.setStatus) return;

    if (!isHerdrAvailable()) {
      c.ui.setStatus("herdr-orch", "");
      return;
    }

    try {
      const theme = c.ui.theme;
      const indicator = activeWorkersCount > 0
        ? (theme?.fg?.("accent", "●") || "●")
        : (theme?.fg?.("dim", "○") || "○");
      const label = activeWorkersCount > 0
        ? ` ◫ herdr: ${activeWorkersCount} working`
        : " ◫ herdr: ready";
      c.ui.setStatus("herdr-orch", `${indicator}${label}`);
    } catch {
      // Ignore UI theme errors
    }
  }

  // 1. Tool: herdr_spawn
  pi.registerTool({
    name: "herdr_spawn",
    description:
      "Spawn an isolated delegated OMP worker in a dedicated Herdr tab. Use for research, deep investigation, planning, review, visual inspection, or parallel subtasks without polluting the parent context.",
    parameters: Type.Object({
      prompt: Type.String({
        description: "Complete, self-contained task prompt for the worker.",
      }),
      title: Type.Optional(
        Type.String({
          description: "Human-facing tab title (2-5 descriptive words, e.g. 'debug queue race').",
        }),
      ),
      lane: Type.Optional(
        Type.String({
          description:
            "Model routing lane: 'tiny' (quick facts), 'fast' (scouting/reading), 'standard' (normal code/debug), 'hard' (deep reasoning/architecture), 'plan' (strategy/decomposition), 'vision' (visual/UI), 'review' (code audit), 'design' (UI/UX), 'commit' (commit msgs).",
        }),
      ),
      model: Type.Optional(
        Type.String({
          description: "Exact model override (e.g. 'google-antigravity/gemini-3.7-flash'). Wins over lane/role.",
        }),
      ),
      thinking: Type.Optional(
        Type.String({
          description: "Thinking level override: off, minimal, low, medium, high, xhigh, max.",
        }),
      ),
      cwd: Type.Optional(
        Type.String({
          description: "Working directory for the worker process (defaults to parent cwd).",
        }),
      ),
      timeout: Type.Optional(
        Type.Number({
          description: "Execution timeout in milliseconds (default: 300000).",
        }),
      ),
      close: Type.Optional(
        Type.Boolean({
          description:
            "Close the worker tab after the result is extracted. Set true for one-shot/disposable work; default is false when inspection or continuation is needed.",
        }),
      ),
      raw: Type.Optional(
        Type.Boolean({
          description: "Return raw unparsed worker terminal output instead of <HERDR_RESULT> (default: false).",
        }),
      ),
    }),
    execute: async (_toolCallId: string, rawArgs: unknown, _signal: AbortSignal, _onUpdate: unknown, ctx: unknown) => {
      const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as SpawnArgs;
      const ompCtx = (ctx && typeof ctx === "object" ? ctx : undefined) as OMPContext | undefined;
      activeWorkersCount += 1;
      syncStatus(ompCtx);

      try {
        const result = await spawnWorker({
          prompt: args.prompt,
          title: args.title,
          lane: args.lane as OrchestrationLane,
          model: args.model,
          thinking: args.thinking as ThinkingLevel,
          cwd: args.cwd,
          timeout: args.timeout,
          close: args.close,
          raw: args.raw,
        });

        if (!result.ok) {
          return {
            content: [
              {
                type: "text",
                text: `Error spawning Herdr worker (${result.name}): ${result.error || "Unknown failure"}\nModel: ${result.model} | Lane: ${result.lane || "none"}`,
              },
            ],
          };
        }

        const header = `[Worker: ${result.name} | Tab: ${result.tabId || "open"} | Lane: ${result.lane || "custom"} | Model: ${result.model}${result.thinking ? `:${result.thinking}` : ""}]`;
        return {
          content: [
            {
              type: "text",
              text: `${header}\n\n${result.result}`,
            },
          ],
        };
      } finally {
        activeWorkersCount = Math.max(0, activeWorkersCount - 1);
        syncStatus(ompCtx);
      }
    },
  });

  // 2. Tool: herdr_list_lanes
  pi.registerTool({
    name: "herdr_list_lanes",
    description: "List all configured model routing lanes and their resolved OMP roles and default thinking levels.",
    parameters: Type.Object({}),
    execute: async () => {
      const lanes = loadLaneDefinitions();
      const rows = Object.entries(lanes).map(([lane, config]) => {
        const route = resolveRoute({ lane: lane as OrchestrationLane });
        return {
          lane,
          role: config.role,
          defaultThinking: config.thinking,
          resolvedModel: route.model,
          resolvedThinking: route.thinking,
        };
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(rows, null, 2),
          },
        ],
      };
    },
  });

  // 3. Tool: herdr_list_workers
  pi.registerTool({
    name: "herdr_list_workers",
    description: "List all active tabs and running worker agents in the current Herdr workspace.",
    parameters: Type.Object({}),
    execute: async () => {
      const tabs = await listTabs();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(tabs, null, 2),
          },
        ],
      };
    },
  });

  // 4. Tool: herdr_close_worker
  pi.registerTool({
    name: "herdr_close_worker",
    description: "Close a completed or disposable Herdr worker tab by its Tab ID.",
    parameters: Type.Object({
      tab_id: Type.String({
        description: "The Herdr Tab ID to close (e.g. 'w3:t19').",
      }),
    }),
    execute: async (_toolCallId: string, rawArgs: unknown) => {
      const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as CloseWorkerArgs;
      const closed = await closeTab(args.tab_id);
      return {
        content: [
          {
            type: "text",
            text: closed
              ? `Successfully closed Herdr tab ${args.tab_id}.`
              : `Failed to close Herdr tab ${args.tab_id}.`,
          },
        ],
      };
    },
  });

  // Slash command: /herdr:lanes
  pi.registerCommand("herdr:lanes", {
    description: "Show available Herdr orchestration model lanes",
    handler: async (_args, ctx) => {
      const lanes = loadLaneDefinitions();
      const output = Object.entries(lanes)
        .map(([lane, c]) => {
          const r = resolveRoute({ lane: lane as OrchestrationLane });
          return `${lane.padEnd(10)} role=${c.role.padEnd(10)} thinking=${c.thinking.padEnd(8)} -> ${r.model}${r.thinking ? `:${r.thinking}` : ""}`;
        })
        .join("\n");

      ctx.ui?.notify?.(`Available Lanes:\n${output}`, "info");
    },
  });

  // Slash command: /herdr:workers
  pi.registerCommand("herdr:workers", {
    description: "List active Herdr tabs and worker status",
    handler: async (_args, ctx) => {
      const tabs = await listTabs();
      if (tabs.length === 0) {
        ctx.ui?.notify?.("No active Herdr tabs found.", "info");
        return;
      }
      const summary = tabs
        .map((t) => `Tab ${t.tab_id} (#${t.number}): "${t.label}" [${t.agent_status || "idle"}]`)
        .join("\n");
      ctx.ui?.notify?.(`Active Herdr Tabs:\n${summary}`, "info");
    },
  });

  // Lifecycle Events
  pi.on("session_start", async (_event, ctx) => {
    const ompCtx = (ctx && typeof ctx === "object" ? ctx : undefined) as OMPContext | undefined;
    syncStatus(ompCtx);
    if (isHerdrAvailable()) {
      ompCtx?.ui?.notify?.("Herdr Orchestrator plugin active.", "info");
    }
  });

  pi.on("agent_start", async (_event, ctx) => {
    const ompCtx = (ctx && typeof ctx === "object" ? ctx : undefined) as OMPContext | undefined;
    syncStatus(ompCtx);
  });

  pi.on("agent_end", async (_event, ctx) => {
    const ompCtx = (ctx && typeof ctx === "object" ? ctx : undefined) as OMPContext | undefined;
    syncStatus(ompCtx);
  });
}
