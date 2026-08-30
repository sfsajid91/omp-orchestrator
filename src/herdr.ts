import { execFile } from 'node:child_process';
import { createDefaultTitle, parseResultEnvelope, sanitizeAgentName } from './envelope.js';
import { resolveRoute } from './models.js';
import { createTask, generateTaskId, getTask, updateTask } from './store.js';
import type {
  CancelTaskOptions,
  HerdrTab,
  SpawnWorkerOptions,
  SubmitTaskOptions,
  TaskRecord,
  TaskStatusOptions,
  WorkerResult,
} from './types.js';
import { createWorktree, removeWorktree } from './worktree.js';

/**
 * Checks if the current process is running inside Herdr.
 */
export function isHerdrAvailable(): boolean {
  return process.env.HERDR_ENV === '1' && Boolean(process.env.HERDR_WORKSPACE_ID);
}

/**
 * Executes a Herdr CLI command with timeout, buffer, and AbortSignal support.
 */
export function runHerdr(
  args: string[],
  options?: { timeout?: number; signal?: AbortSignal },
): Promise<{ ok: boolean; stdout: string; stderr: string; error?: string }> {
  const timeout = options?.timeout ?? 30000;
  const signal = options?.signal;

  const { promise, resolve } = Promise.withResolvers<{
    ok: boolean;
    stdout: string;
    stderr: string;
    error?: string;
  }>();

  if (signal?.aborted) {
    resolve({
      ok: false,
      stdout: '',
      stderr: '',
      error: 'Operation aborted by caller signal',
    });
    return promise;
  }

  let onAbort: (() => void) | undefined;

  const child = execFile(
    'herdr',
    args,
    { encoding: 'utf-8', timeout, maxBuffer: 10 * 1024 * 1024 },
    (error, stdout, stderr) => {
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
      const output = (stdout || '').trim();
      const diagnostics = (stderr || '').trim();
      if (!error) {
        resolve({ ok: true, stdout: output, stderr: diagnostics });
        return;
      }
      const detail = diagnostics || output || error.message;
      const code =
        typeof error.code === 'number'
          ? `herdr exited with code ${error.code}`
          : 'herdr command failed';
      resolve({
        ok: false,
        stdout: output,
        stderr: diagnostics,
        error: `${code}: ${detail}`,
      });
    },
  );

  if (signal) {
    onAbort = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore kill error
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
  }
  return promise;
}

/**
 * Lists all active tabs in the current Herdr session.
 */
export async function listTabs(): Promise<HerdrTab[]> {
  const res = await runHerdr(['tab', 'list']);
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
  const res = await runHerdr(['tab', 'close', tabId]);
  return res.ok;
}

/**
 * Synchronously executes a delegated subagent in an isolated Herdr tab.
 */
export async function spawnWorker(options: SpawnWorkerOptions): Promise<WorkerResult> {
  const taskId = options.taskId || generateTaskId();

  if (!isHerdrAvailable()) {
    return {
      ok: false,
      taskId,
      name: options.name || 'unknown',
      title: options.title || 'unnamed',
      model: options.model || 'unknown',
      result: '',
      error: 'Herdr is unavailable (HERDR_ENV!=1 or HERDR_WORKSPACE_ID missing).',
    };
  }

  const workspaceId = process.env.HERDR_WORKSPACE_ID || '';
  const repoCwd = options.cwd || process.cwd();
  const title = options.title || createDefaultTitle(options.prompt);
  const name = options.name || sanitizeAgentName(title);
  const timeout = options.timeout ?? 300000;
  const startTimeout = options.startTimeout ?? 30000;
  const lines = options.lines ?? 300;
  const signal = options.signal;

  let effectiveCwd = repoCwd;
  let worktreePath: string | undefined;
  let worktreeBranch: string | undefined;

  // 1. Provision Git worktree if requested
  if (options.worktree) {
    try {
      const wt = await createWorktree({ taskId, repoRoot: repoCwd });
      effectiveCwd = wt.worktreePath;
      worktreePath = wt.worktreePath;
      worktreeBranch = wt.branchName;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        taskId,
        name,
        title,
        model: options.model || 'unknown',
        result: '',
        error: `Worktree creation failed: ${msg}`,
      };
    }
  }

  const route = resolveRoute({
    lane: options.lane,
    role: options.role,
    model: options.model,
    thinking: options.thinking,
    prompt: options.prompt,
  });

  // Persist initial task in store
  await createTask({
    taskId,
    title,
    prompt: options.prompt,
    state: 'running',
    lane: route.lane,
    role: route.role,
    model: route.model,
    thinking: route.thinking,
    cwd: repoCwd,
    worktreePath,
    worktreeBranch,
    closeOnComplete: options.close,
    createdAt: Date.now(),
    startedAt: Date.now(),
  });

  // Step 1: Create Herdr Tab
  const createRes = await runHerdr(
    [
      'tab',
      'create',
      '--workspace',
      workspaceId,
      '--cwd',
      effectiveCwd,
      '--label',
      title,
      '--no-focus',
    ],
    { signal },
  );

  if (!createRes.ok) {
    if (worktreePath) {
      await removeWorktree(worktreePath, { deleteBranch: true, branchName: worktreeBranch });
    }
    await updateTask(taskId, {
      state: 'failed',
      completedAt: Date.now(),
      error: `Failed to create Herdr tab: ${createRes.error}`,
    });
    return {
      ok: false,
      taskId,
      name,
      title,
      model: route.model,
      thinking: route.thinking,
      result: '',
      error: `Failed to create Herdr tab: ${createRes.error || createRes.stderr}`,
    };
  }

  let tabId = '';
  let paneId = '';
  try {
    const parsed = JSON.parse(createRes.stdout);
    tabId = parsed.result?.tab?.tab_id;
    paneId = parsed.result?.root_pane?.pane_id;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (worktreePath) {
      await removeWorktree(worktreePath, { deleteBranch: true, branchName: worktreeBranch });
    }
    await updateTask(taskId, {
      state: 'failed',
      completedAt: Date.now(),
      error: `Failed to parse Herdr tab response: ${message}`,
    });
    return {
      ok: false,
      taskId,
      name,
      title,
      model: route.model,
      thinking: route.thinking,
      result: '',
      error: `Failed to parse Herdr tab response: ${message}`,
    };
  }

  if (!tabId || !paneId) {
    if (worktreePath) {
      await removeWorktree(worktreePath, { deleteBranch: true, branchName: worktreeBranch });
    }
    return {
      ok: false,
      taskId,
      name,
      title,
      model: route.model,
      thinking: route.thinking,
      result: '',
      error: 'Herdr did not return tab or root pane ID.',
    };
  }

  await updateTask(taskId, { tabId, paneId, agentName: name });

  // Step 2: Assemble OMP args
  const ompArgs = ['--model', route.model];
  if (route.thinking) {
    ompArgs.push('--thinking', route.thinking);
  }
  if (!options.saveSession) {
    ompArgs.push('--no-session');
  }

  // Step 3: Start Agent with retries
  let started = false;
  let startErr = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (signal?.aborted) break;
    const startRes = await runHerdr(
      [
        'agent',
        'start',
        name,
        '--kind',
        'omp',
        '--pane',
        paneId,
        '--timeout',
        String(startTimeout),
        '--',
        ...ompArgs,
      ],
      { timeout: startTimeout + 5000, signal },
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

  if (!started || signal?.aborted) {
    await closeTab(tabId);
    if (worktreePath) {
      await removeWorktree(worktreePath, { deleteBranch: true, branchName: worktreeBranch });
    }
    const failError = signal?.aborted
      ? 'Execution aborted by signal'
      : `Failed to start OMP in tab ${tabId}: ${startErr}`;
    await updateTask(taskId, {
      state: signal?.aborted ? 'canceled' : 'failed',
      completedAt: Date.now(),
      error: failError,
    });
    return {
      ok: false,
      taskId,
      name,
      title,
      tabId,
      paneId,
      model: route.model,
      thinking: route.thinking,
      result: '',
      error: failError,
    };
  }

  // Settle delay for OMP/MCP readiness
  const { promise: settlePromise, resolve: settleResolve } = Promise.withResolvers<void>();
  setTimeout(settleResolve, 4000);
  await settlePromise;

  // Step 4: Prompt agent
  const workerEnvelopePrompt = `You are an isolated delegated OMP worker. Work independently in the current repository.

Task:
${options.prompt}

Return your final answer inside this exact envelope:
<HERDR_RESULT>
...final result...
</HERDR_RESULT>

Do not use HERDR_RESULT tags before your final answer. Be concise unless the task requires detail.`;

  const promptRes = await runHerdr(
    ['agent', 'prompt', name, workerEnvelopePrompt, '--wait', '--timeout', String(timeout)],
    { timeout: timeout + 10000, signal },
  );

  if (!promptRes.ok) {
    if (options.close) await closeTab(tabId);
    if (worktreePath && options.close) {
      await removeWorktree(worktreePath, { deleteBranch: true, branchName: worktreeBranch });
    }
    const promptError = signal?.aborted
      ? 'Prompt aborted by signal'
      : `Prompt failed or timed out: ${promptRes.error || promptRes.stderr}`;
    await updateTask(taskId, {
      state: signal?.aborted ? 'canceled' : 'failed',
      completedAt: Date.now(),
      error: promptError,
    });
    return {
      ok: false,
      taskId,
      name,
      title,
      tabId,
      paneId,
      model: route.model,
      thinking: route.thinking,
      result: '',
      error: promptError,
    };
  }

  // Step 5: Read output
  const readRes = await runHerdr(
    ['agent', 'read', name, '--source', 'recent-unwrapped', '--lines', String(lines)],
    { signal },
  );
  const rawOutput = readRes.stdout;

  if (options.raw) {
    if (options.close) await closeTab(tabId);
    if (worktreePath && options.close) {
      await removeWorktree(worktreePath, { deleteBranch: true, branchName: worktreeBranch });
    }
    await updateTask(taskId, {
      state: 'succeeded',
      completedAt: Date.now(),
      resultSummary: rawOutput,
    });
    return {
      ok: true,
      taskId,
      name,
      title,
      tabId,
      paneId,
      lane: route.lane,
      role: route.role,
      model: route.model,
      thinking: route.thinking,
      worktreePath,
      result: rawOutput,
    };
  }

  const parsed = parseResultEnvelope(rawOutput, false);
  if (!parsed) {
    await updateTask(taskId, {
      state: 'failed',
      completedAt: Date.now(),
      error: `Worker completed but produced no <HERDR_RESULT> envelope. Raw output lines captured.`,
    });
    return {
      ok: false,
      taskId,
      name,
      title,
      tabId,
      paneId,
      lane: route.lane,
      role: route.role,
      model: route.model,
      thinking: route.thinking,
      worktreePath,
      result: rawOutput,
      error: `Worker completed but produced no <HERDR_RESULT> envelope. Inspect tab ${tabId} or run: herdr agent read ${name}`,
    };
  }

  if (options.close) {
    await closeTab(tabId);
    if (worktreePath) {
      await removeWorktree(worktreePath, { deleteBranch: true, branchName: worktreeBranch });
    }
  }

  await updateTask(taskId, {
    state: 'succeeded',
    completedAt: Date.now(),
    resultSummary: parsed.summary,
    artifacts: parsed.artifacts,
  });

  return {
    ok: true,
    taskId,
    name,
    title,
    tabId,
    paneId,
    lane: route.lane,
    role: route.role,
    model: route.model,
    thinking: route.thinking,
    worktreePath,
    result: parsed.summary,
    artifacts: parsed.artifacts,
  };
}

/**
 * Asynchronously submits a delegated subagent task to Herdr, returning immediately.
 */
export async function submitWorkerTask(options: SubmitTaskOptions): Promise<TaskRecord> {
  const taskId = generateTaskId();
  const repoCwd = options.cwd || process.cwd();
  const title = options.title || createDefaultTitle(options.prompt);
  const name = sanitizeAgentName(title);
  const workspaceId = process.env.HERDR_WORKSPACE_ID || '';

  const route = resolveRoute({
    lane: options.lane,
    role: options.role,
    model: options.model,
    thinking: options.thinking,
    prompt: options.prompt,
  });

  let effectiveCwd = repoCwd;
  let worktreePath: string | undefined;
  let worktreeBranch: string | undefined;

  if (options.worktree) {
    const wt = await createWorktree({ taskId, repoRoot: repoCwd });
    effectiveCwd = wt.worktreePath;
    worktreePath = wt.worktreePath;
    worktreeBranch = wt.branchName;
  }

  const initialRecord: TaskRecord = {
    taskId,
    title,
    prompt: options.prompt,
    state: 'queued',
    lane: route.lane,
    role: route.role,
    model: route.model,
    thinking: route.thinking,
    cwd: repoCwd,
    worktreePath,
    worktreeBranch,
    closeOnComplete: options.closeOnComplete,
    createdAt: Date.now(),
  };

  await createTask(initialRecord);

  if (!isHerdrAvailable()) {
    return (await updateTask(taskId, {
      state: 'failed',
      completedAt: Date.now(),
      error: 'Herdr is unavailable (HERDR_ENV!=1 or HERDR_WORKSPACE_ID missing).',
    })) as TaskRecord;
  }

  // Create Herdr Tab
  const createRes = await runHerdr([
    'tab',
    'create',
    '--workspace',
    workspaceId,
    '--cwd',
    effectiveCwd,
    '--label',
    title,
    '--no-focus',
  ]);

  if (!createRes.ok) {
    if (worktreePath) {
      await removeWorktree(worktreePath, { deleteBranch: true, branchName: worktreeBranch });
    }
    return (await updateTask(taskId, {
      state: 'failed',
      completedAt: Date.now(),
      error: `Failed to create Herdr tab: ${createRes.error}`,
    })) as TaskRecord;
  }

  let tabId = '';
  let paneId = '';
  try {
    const parsed = JSON.parse(createRes.stdout);
    tabId = parsed.result?.tab?.tab_id;
    paneId = parsed.result?.root_pane?.pane_id;
  } catch {
    // Parsing error
  }

  if (!tabId || !paneId) {
    return (await updateTask(taskId, {
      state: 'failed',
      completedAt: Date.now(),
      error: 'Herdr did not return tab or root pane ID.',
    })) as TaskRecord;
  }

  const ompArgs = ['--model', route.model];
  if (route.thinking) {
    ompArgs.push('--thinking', route.thinking);
  }
  ompArgs.push('--no-session');

  // Start Agent
  let started = false;
  let startErr = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    const startRes = await runHerdr(
      ['agent', 'start', name, '--kind', 'omp', '--pane', paneId, '--', ...ompArgs],
      { timeout: 35000 },
    );
    if (startRes.ok) {
      started = true;
      break;
    }
    startErr = startRes.error || startRes.stderr;
    const { promise: p, resolve: r } = Promise.withResolvers<void>();
    setTimeout(r, 400);
    await p;
  }

  if (!started) {
    await closeTab(tabId);
    if (worktreePath) {
      await removeWorktree(worktreePath, { deleteBranch: true, branchName: worktreeBranch });
    }
    return (await updateTask(taskId, {
      state: 'failed',
      completedAt: Date.now(),
      error: `Failed to start agent: ${startErr}`,
    })) as TaskRecord;
  }

  // Settle delay
  const { promise: pSettle, resolve: rSettle } = Promise.withResolvers<void>();
  setTimeout(rSettle, 3500);
  await pSettle;

  // Prompt agent in background without --wait
  const workerEnvelopePrompt = `You are an isolated delegated OMP worker. Work independently in the current repository.

Task:
${options.prompt}

Return your final answer inside this exact envelope:
<HERDR_RESULT>
...final result...
</HERDR_RESULT>

Do not use HERDR_RESULT tags before your final answer. Be concise unless the task requires detail.`;

  const promptRes = await runHerdr(['agent', 'prompt', name, workerEnvelopePrompt]);
  if (!promptRes.ok) {
    await closeTab(tabId);
    if (worktreePath) {
      await removeWorktree(worktreePath, {
        repoRoot: repoCwd,
        deleteBranch: true,
        branchName: worktreeBranch,
      });
    }
    return (await updateTask(taskId, {
      state: 'failed',
      completedAt: Date.now(),
      error: `Failed to prompt agent: ${promptRes.error || promptRes.stderr}`,
    })) as TaskRecord;
  }

  const updatedRecord = await updateTask(taskId, {
    state: 'running',
    tabId,
    paneId,
    agentName: name,
    startedAt: Date.now(),
  });

  return updatedRecord as TaskRecord;
}

/**
 * Polls status or waits for completion of submitted worker tasks.
 */
export async function pollWorkerTask(
  taskId: string,
  options?: TaskStatusOptions,
): Promise<TaskRecord | null> {
  const task = await getTask(taskId);
  if (!task) return null;

  if (['succeeded', 'failed', 'canceled', 'timed_out'].includes(task.state)) {
    return task;
  }

  const wait = options?.wait ?? false;
  const timeoutMs = options?.timeout ?? 300000;
  const intervalMs = options?.pollIntervalMs ?? 1500;
  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    const current = await getTask(taskId);
    if (!current?.agentName) return current;

    // Check recent output from Herdr
    const readRes = await runHerdr([
      'agent',
      'read',
      current.agentName,
      '--source',
      'recent-unwrapped',
      '--lines',
      '300',
    ]);

    if (readRes.ok && readRes.stdout) {
      const parsed = parseResultEnvelope(readRes.stdout, false);
      if (parsed) {
        if (current.closeOnComplete && current.tabId) {
          await closeTab(current.tabId);
          if (current.worktreePath) {
            await removeWorktree(current.worktreePath, {
              deleteBranch: true,
              branchName: current.worktreeBranch,
            });
          }
        }

        const completed = await updateTask(taskId, {
          state: 'succeeded',
          completedAt: Date.now(),
          resultSummary: parsed.summary,
          artifacts: parsed.artifacts,
        });
        return completed;
      }
    }

    if (!wait) {
      return current;
    }

    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, intervalMs);
    await promise;
  }

  // Timeout reached in wait mode - terminate agent and cleanup
  const timedOutTask = await getTask(taskId);
  if (timedOutTask?.agentName) {
    await runHerdr(['agent', 'stop', timedOutTask.agentName]);
  }
  if (timedOutTask?.closeOnComplete && timedOutTask.tabId) {
    await closeTab(timedOutTask.tabId);
    if (timedOutTask.worktreePath) {
      await removeWorktree(timedOutTask.worktreePath, {
        repoRoot: timedOutTask.cwd,
        deleteBranch: true,
        branchName: timedOutTask.worktreeBranch,
      });
    }
  }

  return (await updateTask(taskId, {
    state: 'timed_out',
    completedAt: Date.now(),
    error: `Polling wait timed out after ${timeoutMs}ms`,
  })) as TaskRecord;
}

/**
 * Cancels a running or queued worker task and terminates its Herdr agent.
 */
export async function cancelWorkerTask(
  taskId: string,
  options?: CancelTaskOptions,
): Promise<TaskRecord | null> {
  const task = await getTask(taskId);
  if (!task) return null;

  if (['succeeded', 'failed', 'canceled', 'timed_out'].includes(task.state)) {
    return task;
  }

  if (task.agentName) {
    await runHerdr(['agent', 'stop', task.agentName]);
  }

  const shouldClose = options?.close ?? task.closeOnComplete ?? true;
  if (shouldClose && task.tabId) {
    await closeTab(task.tabId);
  }

  if (task.worktreePath) {
    await removeWorktree(task.worktreePath, {
      deleteBranch: true,
      branchName: task.worktreeBranch,
    });
  }

  const canceled = await updateTask(taskId, {
    state: 'canceled',
    completedAt: Date.now(),
    error: 'Task canceled by user or orchestrator request.',
  });

  return canceled;
}
