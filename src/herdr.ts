import { execFile } from "node:child_process";
import { createDefaultTitle, extractEnvelope, sanitizeAgentName } from "./envelope.js";
import { resolveRoute } from "./models.js";
import type { HerdrTab, SpawnWorkerOptions, WorkerResult } from "./types.js";

/**
 * Checks if the current process is running inside Herdr.
 */
export function isHerdrAvailable(): boolean {
  return process.env.HERDR_ENV === "1" && Boolean(process.env.HERDR_WORKSPACE_ID);
}

function runHerdr(
  args: string[],
  timeout = 30000,
): Promise<{ ok: boolean; stdout: string; stderr: string; error?: string }> {
  return new Promise((resolve) => {
    execFile(
      "herdr",
      args,
      { encoding: "utf-8", timeout, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const output = stdout.trim();
        const diagnostics = stderr.trim();
        if (!error) {
          resolve({ ok: true, stdout: output, stderr: diagnostics });
          return;
        }
        const detail = diagnostics || output || error.message;
        const code = typeof error.code === "number" ? `herdr exited with code ${error.code}` : "herdr command failed";
        resolve({
          ok: false,
          stdout: output,
          stderr: diagnostics,
          error: `${code}: ${detail}`,
        });
      },
    );
  });
}

/**
 * Lists all active tabs in the current Herdr session.
 */
export async function listTabs(): Promise<HerdrTab[]> {
  const res = await runHerdr(["tab", "list"]);
  if (!res.ok) return [];
  try {
    const data = JSON.parse(res.stdout);
    return data.result?.tabs || [];
  } catch {
    return [];
  }
}

/**
 * Closes a Herdr tab by ID.
 */
export async function closeTab(tabId: string): Promise<boolean> {
  const res = await runHerdr(["tab", "close", tabId]);
  return res.ok;
}

/**
 * Spawns an isolated OMP worker in a dedicated Herdr tab.
 */
export async function spawnWorker(options: SpawnWorkerOptions): Promise<WorkerResult> {
  if (!isHerdrAvailable()) {
    return {
      ok: false,
      name: options.name || "unknown",
      title: options.title || "unnamed",
      model: options.model || "unknown",
      result: "",
      error: "Herdr is unavailable (HERDR_ENV!=1 or HERDR_WORKSPACE_ID missing).",
    };
  }

  const workspaceId = process.env.HERDR_WORKSPACE_ID!;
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
    prompt: options.prompt,
  });

  // Step 1: Create Herdr Tab
  const createRes = await runHerdr([
    "tab",
    "create",
    "--workspace",
    workspaceId,
    "--cwd",
    cwd,
    "--label",
    title,
    "--no-focus",
  ]);

  if (!createRes.ok) {
    return {
      ok: false,
      name,
      title,
      model: route.model,
      thinking: route.thinking,
      result: "",
      error: `Failed to create Herdr tab: ${createRes.error || createRes.stderr}`,
    };
  }

  let tabId = "";
  let paneId = "";
  try {
    const parsed = JSON.parse(createRes.stdout);
    tabId = parsed.result?.tab?.tab_id;
    paneId = parsed.result?.root_pane?.pane_id;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      name,
      title,
      model: route.model,
      thinking: route.thinking,
      result: "",
      error: `Failed to parse Herdr tab response: ${message}`,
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
      error: "Herdr did not return tab or root pane ID.",
    };
  }
  // Step 2: Assemble OMP args
  const ompArgs = ["--model", route.model];
  if (route.thinking) {
    ompArgs.push("--thinking", route.thinking);
  }
  if (!options.saveSession) {
    ompArgs.push("--no-session");
  }
  // Step 3: Start Agent with retries
  let started = false;
  let startErr = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    const startRes = await runHerdr(
      [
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
        ...ompArgs,
      ],
      startTimeout + 5000,
    );

    if (startRes.ok) {
      started = true;
      break;
    }
    startErr = startRes.error || startRes.stderr;
    const { promise: retryPromise, resolve: retryResolve } = Promise.withResolvers<void>();
    setTimeout(retryResolve, 400);
    await retryPromise;
  }

  if (!started) {
    await closeTab(tabId);
    return {
      ok: false,
      name,
      title,
      tabId,
      paneId,
      model: route.model,
      thinking: route.thinking,
      result: "",
      error: `Failed to start OMP in tab ${tabId}: ${startErr}`,
    };
  }

  // OMP can report the pane as idle while its model/MCP startup is still settling.
  const { promise: settlePromise, resolve: settleResolve } = Promise.withResolvers<void>();
  setTimeout(settleResolve, 6000);
  await settlePromise;

  // Step 4: Prompt agent
  const workerEnvelopePrompt = `You are an isolated delegated OMP worker. Work independently in the current repository.

Task:
${options.prompt}

Return only the useful result to the parent inside this exact final envelope:
<HERDR_RESULT>
...final result...
</HERDR_RESULT>

Do not use HERDR_RESULT tags before your final answer. Do not include routine tool chatter in the envelope. Be concise unless the task itself requires detail.`;

  const promptRes = await runHerdr(
    ["agent", "prompt", name, workerEnvelopePrompt, "--wait", "--timeout", String(timeout)],
    timeout + 10000,
  );

  if (!promptRes.ok) {
    if (options.close) await closeTab(tabId);
    return {
      ok: false,
      name,
      title,
      tabId,
      paneId,
      model: route.model,
      thinking: route.thinking,
      result: "",
      error: `Prompt failed or timed out: ${promptRes.error || promptRes.stderr}`,
    };
  }

  // Step 5: Read output
  const readRes = await runHerdr(["agent", "read", name, "--source", "recent-unwrapped", "--lines", String(lines)]);
  const rawOutput = readRes.stdout;

  if (options.raw) {
    if (options.close) await closeTab(tabId);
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
      result: rawOutput,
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
      error: `Worker completed but produced no <HERDR_RESULT> envelope. Inspect tab ${tabId} or run: herdr agent read ${name}`,
    };
  }

  if (options.close) {
    await closeTab(tabId);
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
    result: extracted,
  };
}
