import { createDefaultTitle, parseResultEnvelope, sanitizeAgentName } from './envelope.js';
import { isHerdrAvailable, runHerdr } from './herdr.js';
import { resolveRoute } from './models.js';
import { createTask, generateTaskId, getTask, updateTask } from './store.js';
import type {
  CancelTaskOptions,
  SubmitTaskOptions,
  TaskRecord,
  TaskStatusOptions,
} from './types.js';
import { createWorktree, removeWorktree } from './worktree.js';

function isTerminal(state: TaskRecord['state']): boolean {
  return (
    state === 'succeeded' || state === 'failed' || state === 'canceled' || state === 'timed_out'
  );
}

function isExpired(task: TaskRecord): boolean {
  return task.deadlineAt !== undefined && Date.now() > task.deadlineAt;
}

async function cleanupTask(
  task: {
    tabId?: string;
    worktreePath?: string;
    worktreeBranch?: string;
    cwd?: string;
    closeOnComplete?: boolean;
  },
  deleteBranch: boolean,
): Promise<void> {
  if (task.tabId && (task.closeOnComplete ?? true)) {
    await runHerdr(['tab', 'close', task.tabId]);
  }
  if (task.worktreePath) {
    await removeWorktree(task.worktreePath, {
      repoRoot: task.cwd,
      deleteBranch,
      branchName: task.worktreeBranch,
    });
  }
}

export async function submitWorkerTask(options: SubmitTaskOptions): Promise<TaskRecord | null> {
  const taskId = generateTaskId();
  const repoCwd = options.cwd || process.cwd();
  const title = options.title || createDefaultTitle(options.prompt);
  const name = sanitizeAgentName(title);
  const timeoutMs = options.timeout ?? 300000;
  const createdAt = Date.now();
  const route = resolveRoute({
    lane: options.lane,
    role: options.role,
    model: options.model,
    thinking: options.thinking,
    prompt: options.prompt,
  });

  const record: TaskRecord = {
    taskId,
    title,
    prompt: options.prompt,
    state: 'queued',
    lane: route.lane,
    role: route.role,
    model: route.model,
    thinking: route.thinking,
    cwd: repoCwd,
    closeOnComplete: options.closeOnComplete,
    timeoutMs,
    deadlineAt: createdAt + timeoutMs,
    createdAt,
  };
  await createTask(record);

  // Finding 5: Check availability before worktree creation
  if (!isHerdrAvailable()) {
    return updateTask(taskId, {
      state: 'failed',
      completedAt: Date.now(),
      error: 'Herdr is unavailable.',
    });
  }

  let effectiveCwd = repoCwd;
  let worktreePath: string | undefined;
  let worktreeBranch: string | undefined;

  if (options.worktree) {
    try {
      const wt = await createWorktree({ taskId, repoRoot: repoCwd });
      effectiveCwd = wt.worktreePath;
      worktreePath = wt.worktreePath;
      worktreeBranch = wt.branchName;
      await updateTask(taskId, { worktreePath, worktreeBranch });
    } catch (err: unknown) {
      return updateTask(taskId, {
        state: 'failed',
        completedAt: Date.now(),
        error: `Worktree failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  const created = await runHerdr([
    'tab',
    'create',
    '--workspace',
    process.env.HERDR_WORKSPACE_ID || '',
    '--cwd',
    effectiveCwd,
    '--label',
    title,
    '--no-focus',
  ]);

  let tabId = '';
  let paneId = '';
  try {
    const res = JSON.parse(created.stdout).result;
    tabId = res?.tab?.tab_id || '';
    paneId = res?.root_pane?.pane_id || '';
  } catch {
    // Parse error
  }

  if (!created.ok || !tabId || !paneId) {
    await cleanupTask(
      { tabId, worktreePath, worktreeBranch, cwd: repoCwd, closeOnComplete: true },
      true,
    );
    return updateTask(taskId, {
      state: 'failed',
      completedAt: Date.now(),
      error: created.error || 'Failed to create tab',
    });
  }

  const ompArgs = ['--model', route.model];
  if (route.thinking) ompArgs.push('--thinking', route.thinking);
  ompArgs.push('--no-session');

  let started = false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await runHerdr(
      ['agent', 'start', name, '--kind', 'omp', '--pane', paneId, '--', ...ompArgs],
      {
        timeout: 35000,
      },
    );
    if (res.ok) {
      started = true;
      break;
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 400);
    await promise;
  }

  if (!started) {
    await cleanupTask(
      { tabId, worktreePath, worktreeBranch, cwd: repoCwd, closeOnComplete: true },
      true,
    );
    return updateTask(taskId, {
      state: 'failed',
      completedAt: Date.now(),
      error: 'Failed to start agent',
    });
  }

  const { promise: pSettle, resolve: rSettle } = Promise.withResolvers<void>();
  setTimeout(rSettle, 3500);
  await pSettle;

  const promptText = `You are an isolated delegated OMP worker. Work independently in the current repository.\n\nTask:\n${options.prompt}\n\nReturn your final answer inside this exact envelope:\n<HERDR_RESULT>\n...final result...\n</HERDR_RESULT>`;
  const prompted = await runHerdr(['agent', 'prompt', name, promptText]);

  if (!prompted.ok) {
    await cleanupTask(
      { tabId, worktreePath, worktreeBranch, cwd: repoCwd, closeOnComplete: true },
      true,
    );
    return updateTask(taskId, {
      state: 'failed',
      completedAt: Date.now(),
      error: prompted.error || 'Failed to prompt agent',
    });
  }

  return updateTask(taskId, {
    state: 'running',
    tabId,
    paneId,
    agentName: name,
    startedAt: Date.now(),
  });
}

export async function pollWorkerTask(
  taskId: string,
  options?: TaskStatusOptions,
): Promise<TaskRecord | null> {
  const initial = await getTask(taskId);
  if (!initial || isTerminal(initial.state)) return initial;

  const timeoutMs = options?.timeout ?? 300000;
  const intervalMs = options?.pollIntervalMs ?? 1500;
  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    const current = await getTask(taskId);
    if (!current) return null;

    // Finding 3: Check execution deadline expiry
    if (isExpired(current)) {
      if (current.agentName) await runHerdr(['agent', 'stop', current.agentName]);
      await cleanupTask(current, true);
      return updateTask(taskId, {
        state: 'timed_out',
        completedAt: Date.now(),
        error: 'Task execution deadline expired',
      });
    }

    if (!current.agentName) return current;

    const read = await runHerdr([
      'agent',
      'read',
      current.agentName,
      '--source',
      'recent-unwrapped',
      '--lines',
      '300',
    ]);
    if (read.ok && read.stdout) {
      const parsed = parseResultEnvelope(read.stdout, false);
      if (parsed) {
        // Finding 1: Preserve branch on success
        await cleanupTask(current, false);
        return updateTask(taskId, {
          state: 'succeeded',
          completedAt: Date.now(),
          resultSummary: parsed.summary,
          artifacts: parsed.artifacts,
        });
      }
    }

    // Finding 2: Non-destructive wait timeout
    if (!options?.wait) return current;

    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, intervalMs);
    await promise;
  }

  return getTask(taskId);
}

export async function cancelWorkerTask(
  taskId: string,
  options?: CancelTaskOptions,
): Promise<TaskRecord | null> {
  const task = await getTask(taskId);
  if (!task || isTerminal(task.state)) return task;

  if (task.agentName) await runHerdr(['agent', 'stop', task.agentName]);
  // Finding 4: Pass repoRoot: task.cwd
  await cleanupTask(
    { ...task, closeOnComplete: options?.close ?? task.closeOnComplete ?? true },
    true,
  );

  return updateTask(taskId, {
    state: 'canceled',
    completedAt: Date.now(),
    error: 'Task canceled by request',
  });
}
