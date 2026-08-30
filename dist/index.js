// @bun
// src/herdr.ts
import { spawnSync as spawnSync2 } from "child_process";

// src/envelope.ts
function stripAnsi(str) {
  return str.replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "");
}
function extractEnvelope(output, fallbackToRaw = false) {
  const clean = stripAnsi(output);
  const startTag = "<HERDR_RESULT>";
  const endTag = "</HERDR_RESULT>";
  const startIdx = clean.lastIndexOf(startTag);
  if (startIdx === -1) {
    return fallbackToRaw ? clean.trim() : null;
  }
  const afterStart = clean.slice(startIdx + startTag.length);
  const endIdx = afterStart.indexOf(endTag);
  if (endIdx === -1) {
    return fallbackToRaw ? afterStart.trim() : null;
  }
  return afterStart.slice(0, endIdx).trim();
}
function sanitizeAgentName(title) {
  const base = title.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20);
  const prefix = /^[a-z]/.test(base) ? base : `worker-${base}`;
  const suffix = Math.floor(Math.random() * 65536).toString(16).padStart(4, "0");
  return `${prefix}-${suffix}`;
}
function createDefaultTitle(prompt) {
  const singleLine = prompt.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  return singleLine.slice(0, 48) || "delegated worker";
}

// src/models.ts
import { spawnSync } from "child_process";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
var DEFAULT_LANES = {
  tiny: { role: "tiny", thinking: "low" },
  fast: { role: "smol", thinking: "low" },
  standard: { role: "task", thinking: "medium" },
  hard: { role: "slow", thinking: "high" },
  plan: { role: "plan", thinking: "high" },
  vision: { role: "vision", thinking: "medium" },
  review: { role: "advisor", thinking: "high" },
  design: { role: "designer", thinking: "medium" },
  commit: { role: "commit", thinking: "low" }
};
function loadLaneDefinitions(baseDir) {
  const routesPath = baseDir ? join(baseDir, "config", "routes.tsv") : join(import.meta.dir, "..", "config", "routes.tsv");
  if (!existsSync(routesPath)) {
    return { ...DEFAULT_LANES };
  }
  try {
    const content = readFileSync(routesPath, "utf-8");
    const result = {};
    for (const line of content.split(`
`)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#"))
        continue;
      const [lane, role, thinking] = trimmed.split("\t");
      if (lane && role && thinking) {
        result[lane] = { role, thinking };
      }
    }
    return Object.keys(result).length > 0 ? result : { ...DEFAULT_LANES };
  } catch {
    return { ...DEFAULT_LANES };
  }
}
function getConfiguredModelRoles() {
  try {
    const res = spawnSync("omp", ["config", "get", "modelRoles", "--json"], {
      encoding: "utf-8",
      timeout: 5000
    });
    if (res.status === 0 && res.stdout) {
      const parsed = JSON.parse(res.stdout);
      if (parsed && typeof parsed.value === "object") {
        return parsed.value;
      }
    }
  } catch {}
  return {};
}
function parseModelSelector(selector, fallbackThinking) {
  const match = selector.match(/:(off|auto|minimal|low|medium|high|xhigh|max)$/);
  if (match) {
    return {
      model: selector.slice(0, -match[0].length),
      thinking: match[1]
    };
  }
  return {
    model: selector,
    thinking: fallbackThinking
  };
}
function autoClassifyLane(prompt) {
  const lower = prompt.toLowerCase();
  if (/(screenshot|image|visual inspection|pixel|ocr|look at (this|the) (ui|screen|image))/.test(lower)) {
    return "vision";
  }
  if (/(code review|review\b|independent review|second opinion|audit (the )?(code|implementation)|find regressions)/.test(lower)) {
    return "review";
  }
  if (/(commit message|write (a )?commit|changelog entry|summarize changes for commit)/.test(lower)) {
    return "commit";
  }
  if (/(implementation plan|write (a )?plan|planning task|decompose (this|the) task|architecture proposal|technical plan)/.test(lower)) {
    return "plan";
  }
  if (/(ui\/ux|user interface design|design (the|a) (page|screen|component)|visual design|layout and styling)/.test(lower)) {
    return "design";
  }
  if (/(root cause|race condition|deadlock|concurren|intermittent|flaky|distributed|architecture|migration|data corrupt|security issue|memory leak|performance bottleneck|risky refactor|multiple subsystems|cross[- ]cutting|unknown cause|complex bug)/.test(lower)) {
    return "hard";
  }
  if (prompt.length <= 220 && /(current (git )?branch|branch name|what (git )?branch|what branch|pwd|current directory|what version|git status|one[- ]line|single value)/.test(lower)) {
    return "tiny";
  }
  if (/(find|locate|where is|where are|search|list|summarize|identify|explain briefly|inspect)/.test(lower)) {
    return "fast";
  }
  return "standard";
}
function resolveRoute(options) {
  const roles = getConfiguredModelRoles();
  const lanes = loadLaneDefinitions(options.baseDir);
  if (options.model) {
    const parsed2 = parseModelSelector(options.model, options.thinking);
    return {
      lane: options.lane || "custom",
      role: options.role || "custom",
      model: parsed2.model,
      thinking: options.thinking || parsed2.thinking,
      source: "explicit-model"
    };
  }
  if (options.role) {
    const roleSelector2 = roles[options.role] || `pi/${options.role}`;
    const parsed2 = parseModelSelector(roleSelector2, options.thinking);
    return {
      lane: options.lane || "custom",
      role: options.role,
      model: parsed2.model,
      thinking: options.thinking || parsed2.thinking,
      source: "explicit-role"
    };
  }
  const selectedLane = options.lane && options.lane !== "auto" ? options.lane : options.prompt ? autoClassifyLane(options.prompt) : "standard";
  const laneConfig = lanes[selectedLane] || DEFAULT_LANES.standard;
  const roleSelector = roles[laneConfig.role] || `pi/${laneConfig.role}`;
  const parsed = parseModelSelector(roleSelector, options.thinking || laneConfig.thinking);
  return {
    lane: selectedLane,
    role: laneConfig.role,
    model: parsed.model,
    thinking: options.thinking || parsed.thinking,
    source: options.lane && options.lane !== "auto" ? "explicit-lane" : "auto-lane"
  };
}

// src/herdr.ts
function isHerdrAvailable() {
  return process.env.HERDR_ENV === "1" && Boolean(process.env.HERDR_WORKSPACE_ID);
}
function runHerdr(args, timeout = 30000) {
  try {
    const res = spawnSync2("herdr", args, {
      encoding: "utf-8",
      timeout
    });
    if (res.status === 0) {
      return { ok: true, stdout: res.stdout.trim(), stderr: res.stderr.trim() };
    }
    return {
      ok: false,
      stdout: res.stdout?.trim() || "",
      stderr: res.stderr?.trim() || "",
      error: `herdr exited with code ${res.status}: ${res.stderr || res.stdout}`
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, stdout: "", stderr: "", error: message };
  }
}
function listTabs() {
  const res = runHerdr(["tab", "list"]);
  if (!res.ok)
    return [];
  try {
    const data = JSON.parse(res.stdout);
    return data.result?.tabs || [];
  } catch {
    return [];
  }
}
function closeTab(tabId) {
  const res = runHerdr(["tab", "close", tabId]);
  return res.ok;
}
async function spawnWorker(options) {
  if (!isHerdrAvailable()) {
    return {
      ok: false,
      name: options.name || "unknown",
      title: options.title || "unnamed",
      model: options.model || "unknown",
      result: "",
      error: "Herdr is unavailable (HERDR_ENV!=1 or HERDR_WORKSPACE_ID missing)."
    };
  }
  const workspaceId = process.env.HERDR_WORKSPACE_ID;
  const cwd = options.cwd || process.cwd();
  const title = options.title || createDefaultTitle(options.prompt);
  const name = options.name || sanitizeAgentName(title);
  const timeout = options.timeout ?? 300000;
  const startTimeout = options.startTimeout ?? 30000;
  const lines = options.lines ?? 300;
  const route = resolveRoute({
    lane: options.lane,
    role: options.role,
    model: options.model,
    thinking: options.thinking,
    prompt: options.prompt
  });
  const createRes = runHerdr([
    "tab",
    "create",
    "--workspace",
    workspaceId,
    "--cwd",
    cwd,
    "--label",
    title,
    "--no-focus"
  ]);
  if (!createRes.ok) {
    return {
      ok: false,
      name,
      title,
      model: route.model,
      thinking: route.thinking,
      result: "",
      error: `Failed to create Herdr tab: ${createRes.error || createRes.stderr}`
    };
  }
  let tabId = "";
  let paneId = "";
  try {
    const parsed = JSON.parse(createRes.stdout);
    tabId = parsed.result?.tab?.tab_id;
    paneId = parsed.result?.root_pane?.pane_id;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      name,
      title,
      model: route.model,
      thinking: route.thinking,
      result: "",
      error: `Failed to parse Herdr tab response: ${message}`
    };
  }
  if (!tabId || !paneId) {
    return {
      ok: false,
      name,
      title,
      model: route.model,
      thinking: route.thinking,
      result: "",
      error: "Herdr did not return tab or root pane ID."
    };
  }
  const ompArgs = ["--model", route.model];
  if (route.thinking) {
    ompArgs.push("--thinking", route.thinking);
  }
  if (!options.saveSession) {
    ompArgs.push("--no-session");
  }
  let started = false;
  let startErr = "";
  for (let attempt = 1;attempt <= 3; attempt++) {
    const startRes = runHerdr([
      "agent",
      "start",
      name,
      "--kind",
      "omp",
      "--pane",
      paneId,
      "--timeout",
      String(startTimeout),
      "--",
      ...ompArgs
    ], startTimeout + 5000);
    if (startRes.ok) {
      started = true;
      break;
    }
    startErr = startRes.error || startRes.stderr;
    const { promise: retryPromise, resolve: retryResolve } = Promise.withResolvers();
    setTimeout(retryResolve, 400);
    await retryPromise;
  }
  if (!started) {
    closeTab(tabId);
    return {
      ok: false,
      name,
      title,
      tabId,
      paneId,
      model: route.model,
      thinking: route.thinking,
      result: "",
      error: `Failed to start OMP in tab ${tabId}: ${startErr}`
    };
  }
  const { promise: settlePromise, resolve: settleResolve } = Promise.withResolvers();
  setTimeout(settleResolve, 6000);
  await settlePromise;
  const workerEnvelopePrompt = `You are an isolated delegated OMP worker. Work independently in the current repository.

Task:
${options.prompt}

Return only the useful result to the parent inside this exact final envelope:
<HERDR_RESULT>
...final result...
</HERDR_RESULT>

Do not use HERDR_RESULT tags before your final answer. Do not include routine tool chatter in the envelope. Be concise unless the task itself requires detail.`;
  const promptRes = runHerdr(["agent", "prompt", name, workerEnvelopePrompt, "--wait", "--timeout", String(timeout)], timeout + 1e4);
  if (!promptRes.ok) {
    if (options.close)
      closeTab(tabId);
    return {
      ok: false,
      name,
      title,
      tabId,
      paneId,
      model: route.model,
      thinking: route.thinking,
      result: "",
      error: `Prompt failed or timed out: ${promptRes.error || promptRes.stderr}`
    };
  }
  const readRes = runHerdr(["agent", "read", name, "--source", "recent-unwrapped", "--lines", String(lines)]);
  const rawOutput = readRes.stdout;
  if (options.raw) {
    if (options.close)
      closeTab(tabId);
    return {
      ok: true,
      name,
      title,
      tabId,
      paneId,
      lane: route.lane,
      role: route.role,
      model: route.model,
      thinking: route.thinking,
      result: rawOutput
    };
  }
  const extracted = extractEnvelope(rawOutput);
  if (!extracted) {
    return {
      ok: false,
      name,
      title,
      tabId,
      paneId,
      lane: route.lane,
      role: route.role,
      model: route.model,
      thinking: route.thinking,
      result: rawOutput,
      error: `Worker completed but produced no <HERDR_RESULT> envelope. Inspect tab ${tabId} or run: herdr agent read ${name}`
    };
  }
  if (options.close) {
    closeTab(tabId);
  }
  return {
    ok: true,
    name,
    title,
    tabId,
    paneId,
    lane: route.lane,
    role: route.role,
    model: route.model,
    thinking: route.thinking,
    result: extracted
  };
}

// src/index.ts
function herdrOrchestratorExtension(pi) {
  const { Type } = pi.typebox;
  let activeWorkersCount = 0;
  let lastCtx = null;
  function syncStatus(ctx) {
    if (ctx)
      lastCtx = ctx;
    const c = ctx || lastCtx;
    if (!c?.ui?.setStatus)
      return;
    if (!isHerdrAvailable()) {
      c.ui.setStatus("herdr-orch", "");
      return;
    }
    try {
      const theme = c.ui.theme;
      const indicator = activeWorkersCount > 0 ? theme?.fg?.("accent", "\u25CF") || "\u25CF" : theme?.fg?.("dim", "\u25CB") || "\u25CB";
      const label = activeWorkersCount > 0 ? ` \u25EB herdr: ${activeWorkersCount} working` : " \u25EB herdr: ready";
      c.ui.setStatus("herdr-orch", `${indicator}${label}`);
    } catch {}
  }
  pi.registerTool({
    name: "herdr_spawn",
    description: "Spawn an isolated delegated OMP worker in a dedicated Herdr tab. Use for research, deep investigation, planning, review, visual inspection, or parallel subtasks without polluting the parent context.",
    parameters: Type.Object({
      prompt: Type.String({
        description: "Complete, self-contained task prompt for the worker."
      }),
      title: Type.Optional(Type.String({
        description: "Human-facing tab title (2-5 descriptive words, e.g. 'debug queue race')."
      })),
      lane: Type.Optional(Type.String({
        description: "Model routing lane: 'tiny' (quick facts), 'fast' (scouting/reading), 'standard' (normal code/debug), 'hard' (deep reasoning/architecture), 'plan' (strategy/decomposition), 'vision' (visual/UI), 'review' (code audit), 'design' (UI/UX), 'commit' (commit msgs)."
      })),
      model: Type.Optional(Type.String({
        description: "Exact model override (e.g. 'google-antigravity/gemini-3.7-flash'). Wins over lane/role."
      })),
      thinking: Type.Optional(Type.String({
        description: "Thinking level override: off, minimal, low, medium, high, xhigh, max."
      })),
      cwd: Type.Optional(Type.String({
        description: "Working directory for the worker process (defaults to parent cwd)."
      })),
      timeout: Type.Optional(Type.Number({
        description: "Execution timeout in milliseconds (default: 300000)."
      })),
      close: Type.Optional(Type.Boolean({
        description: "Close the worker tab after the result is extracted. Set true for one-shot/disposable work; default is false when inspection or continuation is needed."
      })),
      raw: Type.Optional(Type.Boolean({
        description: "Return raw unparsed worker terminal output instead of <HERDR_RESULT> (default: false)."
      }))
    }),
    execute: async (_toolCallId, rawArgs, _signal, _onUpdate, ctx) => {
      const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
      const ompCtx = ctx && typeof ctx === "object" ? ctx : undefined;
      activeWorkersCount += 1;
      syncStatus(ompCtx);
      try {
        const result = await spawnWorker({
          prompt: args.prompt,
          title: args.title,
          lane: args.lane,
          model: args.model,
          thinking: args.thinking,
          cwd: args.cwd,
          timeout: args.timeout,
          close: args.close,
          raw: args.raw
        });
        if (!result.ok) {
          return {
            content: [
              {
                type: "text",
                text: `Error spawning Herdr worker (${result.name}): ${result.error || "Unknown failure"}
Model: ${result.model} | Lane: ${result.lane || "none"}`
              }
            ]
          };
        }
        const header = `[Worker: ${result.name} | Tab: ${result.tabId || "open"} | Lane: ${result.lane || "custom"} | Model: ${result.model}${result.thinking ? `:${result.thinking}` : ""}]`;
        return {
          content: [
            {
              type: "text",
              text: `${header}

${result.result}`
            }
          ]
        };
      } finally {
        activeWorkersCount = Math.max(0, activeWorkersCount - 1);
        syncStatus(ompCtx);
      }
    }
  });
  pi.registerTool({
    name: "herdr_list_lanes",
    description: "List all configured model routing lanes and their resolved OMP roles and default thinking levels.",
    parameters: Type.Object({}),
    execute: async () => {
      const lanes = loadLaneDefinitions();
      const rows = Object.entries(lanes).map(([lane, config]) => {
        const route = resolveRoute({ lane });
        return {
          lane,
          role: config.role,
          defaultThinking: config.thinking,
          resolvedModel: route.model,
          resolvedThinking: route.thinking
        };
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(rows, null, 2)
          }
        ]
      };
    }
  });
  pi.registerTool({
    name: "herdr_list_workers",
    description: "List all active tabs and running worker agents in the current Herdr workspace.",
    parameters: Type.Object({}),
    execute: async () => {
      const tabs = listTabs();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(tabs, null, 2)
          }
        ]
      };
    }
  });
  pi.registerTool({
    name: "herdr_close_worker",
    description: "Close a completed or disposable Herdr worker tab by its Tab ID.",
    parameters: Type.Object({
      tab_id: Type.String({
        description: "The Herdr Tab ID to close (e.g. 'w3:t19')."
      })
    }),
    execute: async (_toolCallId, rawArgs) => {
      const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
      const closed = closeTab(args.tab_id);
      return {
        content: [
          {
            type: "text",
            text: closed ? `Successfully closed Herdr tab ${args.tab_id}.` : `Failed to close Herdr tab ${args.tab_id}.`
          }
        ]
      };
    }
  });
  pi.registerCommand("herdr:lanes", {
    description: "Show available Herdr orchestration model lanes",
    handler: async (_args, ctx) => {
      const lanes = loadLaneDefinitions();
      const output = Object.entries(lanes).map(([lane, c]) => {
        const r = resolveRoute({ lane });
        return `${lane.padEnd(10)} role=${c.role.padEnd(10)} thinking=${c.thinking.padEnd(8)} -> ${r.model}${r.thinking ? `:${r.thinking}` : ""}`;
      }).join(`
`);
      ctx.ui?.notify?.(`Available Lanes:
${output}`, "info");
    }
  });
  pi.registerCommand("herdr:workers", {
    description: "List active Herdr tabs and worker status",
    handler: async (_args, ctx) => {
      const tabs = listTabs();
      if (tabs.length === 0) {
        ctx.ui?.notify?.("No active Herdr tabs found.", "info");
        return;
      }
      const summary = tabs.map((t) => `Tab ${t.tab_id} (#${t.number}): "${t.label}" [${t.agent_status || "idle"}]`).join(`
`);
      ctx.ui?.notify?.(`Active Herdr Tabs:
${summary}`, "info");
    }
  });
  pi.on("session_start", async (_event, ctx) => {
    const ompCtx = ctx && typeof ctx === "object" ? ctx : undefined;
    syncStatus(ompCtx);
    if (isHerdrAvailable()) {
      ompCtx?.ui?.notify?.("Herdr Orchestrator plugin active.", "info");
    }
  });
  pi.on("agent_start", async (_event, ctx) => {
    const ompCtx = ctx && typeof ctx === "object" ? ctx : undefined;
    syncStatus(ompCtx);
  });
  pi.on("agent_end", async (_event, ctx) => {
    const ompCtx = ctx && typeof ctx === "object" ? ctx : undefined;
    syncStatus(ompCtx);
  });
}
export {
  herdrOrchestratorExtension as default
};
