import { execFile } from 'node:child_process';
import { createDefaultTitle, parseResultEnvelope, sanitizeAgentName } from './envelope.js';
import { resolveRoute } from './models.js';
import { createTask, generateTaskId, updateTask } from './store.js';
import type { HerdrTab, SpawnWorkerOptions, TaskRecord, WorkerResult } from './types.js';
import { createWorktree, removeWorktree } from './worktree.js';

export { cancelWorkerTask, pollWorkerTask, submitWorkerTask } from './tasks.js';

type HerdrResult = { ok: boolean; stdout: string; stderr: string; error?: string };

export function isHerdrAvailable(): boolean {
  return process.env.HERDR_ENV === '1' && Boolean(process.env.HERDR_WORKSPACE_ID);
}

export function runHerdr(
  args: string[],
  options?: { timeout?: number; signal?: AbortSignal },
): Promise<HerdrResult> {
  const { promise, resolve } = Promise.withResolvers<HerdrResult>();
  if (options?.signal?.aborted) {
    resolve({ ok: false, stdout: '', stderr: '', error: 'Aborted by signal' });
    return promise;
  }

  let onAbort: (() => void) | undefined;
  const child = execFile(
    'herdr',
    args,
    { encoding: 'utf-8', timeout: options?.timeout ?? 30000, maxBuffer: 10 * 1024 * 1024 },
    (err, stdout, stderr) => {
      if (options?.signal && onAbort) {
        options.signal.removeEventListener('abort', onAbort);
      }
      const out = (stdout || '').trim();
      const diag = (stderr || '').trim();
      if (!err) {
        resolve({ ok: true, stdout: out, stderr: diag });
        return;
      }
      const code = typeof err.code === 'number' ? `herdr exited ${err.code}` : 'herdr failed';
      resolve({
        ok: false,
        stdout: out,
        stderr: diag,
        error: `${code}: ${diag || out || err.message}`,
      });
    },
  );

  if (options?.signal) {
    onAbort = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore kill errors
      }
    };
    options.signal.addEventListener('abort', onAbort, { once: true });
  }

  return promise;
}

export async function listTabs(): Promise<HerdrTab[]> {
  const res = await runHerdr(['tab', 'list']);
  if (!res.ok) return [];
  try {
    return JSON.parse(res.stdout).result?.tabs || [];
  } catch {
    return [];
  }
}

export async function closeTab(tabId: string): Promise<boolean> {
  return (await runHerdr(['tab', 'close', tabId])).ok;
}

async function cleanup(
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
    await closeTab(task.tabId);
  }
  if (task.worktreePath) {
    await removeWorktree(task.worktreePath, {
      repoRoot: task.cwd,
      deleteBranch,
      branchName: task.worktreeBranch,
    });
  }
}

export async function spawnWorker(options: SpawnWorkerOptions): Promise<WorkerResult> {
  const taskId = options.taskId || generateTaskId();
  const repoCwd = options.cwd || process.cwd();
  const title = options.title || createDefaultTitle(options.prompt);
  const name = options.name || sanitizeAgentName(title);
  const timeoutMs = options.timeout ?? 300000;

  if (!isHerdrAvailable()) {
    return {
      ok: false,
      taskId,
      name,
      title,
      model: options.model || 'unknown',
      result: '',
      error: 'Herdr is unavailable.',
    };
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
    } catch (err: unknown) {
      return {
        ok: false,
        taskId,
        name,
        title,
        model: options.model || 'unknown',
        result: '',
        error: `Worktree failed: ${err instanceof Error ? err.message : String(err)}`,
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
  const createdAt = Date.now();
  const record: TaskRecord = {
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
    timeoutMs,
    deadlineAt: createdAt + timeoutMs,
    createdAt,
    startedAt: createdAt,
  };
  await createTask(record);

  const created = await runHerdr(
    [
      'tab',
      'create',
      '--workspace',
      process.env.HERDR_WORKSPACE_ID || '',
      '--cwd',
      effectiveCwd,
      '--label',
      title,
      '--no-focus',
    ],
    { signal: options.signal },
  );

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
    const err = created.error || 'Failed to create Herdr tab/pane';
    await cleanup(
      { tabId, worktreePath, worktreeBranch, cwd: repoCwd, closeOnComplete: true },
      true,
    );
    await updateTask(taskId, { state: 'failed', completedAt: Date.now(), error: err });
    return { ok: false, taskId, name, title, model: route.model, result: '', error: err };
  }

  await updateTask(taskId, { tabId, paneId, agentName: name });

  const ompArgs = ['--model', route.model];
  if (route.thinking) ompArgs.push('--thinking', route.thinking);
  if (!options.saveSession) ompArgs.push('--no-session');

  let started = false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (options.signal?.aborted) break;
    const res = await runHerdr(
      ['agent', 'start', name, '--kind', 'omp', '--pane', paneId, '--', ...ompArgs],
      {
        timeout: (options.startTimeout ?? 30000) + 5000,
        signal: options.signal,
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

  if (!started || options.signal?.aborted) {
    const err = options.signal?.aborted ? 'Aborted by signal' : 'Failed to start agent';
    await cleanup(
      { tabId, worktreePath, worktreeBranch, cwd: repoCwd, closeOnComplete: true },
      true,
    );
    await updateTask(taskId, {
      state: options.signal?.aborted ? 'canceled' : 'failed',
      completedAt: Date.now(),
      error: err,
    });
    return {
      ok: false,
      taskId,
      name,
      title,
      tabId,
      paneId,
      model: route.model,
      result: '',
      error: err,
    };
  }

  const { promise: pSettle, resolve: rSettle } = Promise.withResolvers<void>();
  setTimeout(rSettle, 3500);
  await pSettle;

  const promptText = `You are an isolated delegated OMP worker. Work independently in the current repository.\n\nTask:\n${options.prompt}\n\nReturn your final answer inside this exact envelope:\n<HERDR_RESULT>\n...final result...\n</HERDR_RESULT>`;
  const prompted = await runHerdr(
    ['agent', 'prompt', name, promptText, '--wait', '--timeout', String(timeoutMs)],
    {
      timeout: timeoutMs + 10000,
      signal: options.signal,
    },
  );

  if (!prompted.ok) {
    const err = prompted.error || 'Worker prompt failed';
    await cleanup(
      {
        tabId,
        worktreePath,
        worktreeBranch,
        cwd: repoCwd,
        closeOnComplete: Boolean(options.close),
      },
      true,
    );
    await updateTask(taskId, {
      state: options.signal?.aborted ? 'canceled' : 'failed',
      completedAt: Date.now(),
      error: err,
    });
    return {
      ok: false,
      taskId,
      name,
      title,
      tabId,
      paneId,
      model: route.model,
      result: '',
      error: err,
    };
  }

  const output = (
    await runHerdr(
      [
        'agent',
        'read',
        name,
        '--source',
        'recent-unwrapped',
        '--lines',
        String(options.lines ?? 300),
      ],
      { signal: options.signal },
    )
  ).stdout;
  const parsed = options.raw ? { summary: output, artifacts: [] } : parseResultEnvelope(output);

  if (!parsed) {
    await cleanup(
      {
        tabId,
        worktreePath,
        worktreeBranch,
        cwd: repoCwd,
        closeOnComplete: Boolean(options.close),
      },
      true,
    );
    await updateTask(taskId, {
      state: 'failed',
      completedAt: Date.now(),
      error: 'Worker produced no result envelope',
    });
    return {
      ok: false,
      taskId,
      name,
      title,
      tabId,
      paneId,
      model: route.model,
      result: output,
      error: 'Worker produced no result envelope',
    };
  }

  // Preserve worktree branch on successful run
  await cleanup(
    { tabId, worktreePath, worktreeBranch, cwd: repoCwd, closeOnComplete: Boolean(options.close) },
    false,
  );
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
