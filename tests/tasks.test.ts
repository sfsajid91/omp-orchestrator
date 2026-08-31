import { describe, expect, it } from 'bun:test';
import { pollWorkerTask } from '../src/herdr.js';
import { createTask, generateTaskId, getTask } from '../src/store.js';
import type { TaskRecord } from '../src/types.js';

describe('task lifecycle and review fixes', () => {
  it('keeps status wait timeouts non-destructive without terminating running task', async () => {
    const taskId = generateTaskId();
    const task: TaskRecord = {
      taskId,
      title: 'long running task',
      prompt: 'do long work',
      state: 'running',
      lane: 'hard',
      role: 'slow',
      model: 'slow',
      cwd: process.cwd(),
      timeoutMs: 600000,
      deadlineAt: Date.now() + 600000,
      createdAt: Date.now(),
    };
    await createTask(task);

    // Bounded poll with short wait timeout (e.g. 50ms)
    // Finding 2 fix: When polling wait timeout expires, return task in running state
    const result = await pollWorkerTask(taskId, {
      wait: true,
      timeout: 50,
      pollIntervalMs: 20,
    });

    // The task should remain defined and still be in 'running' state (not killed or timed_out)
    expect(result).toBeDefined();
    expect(result?.state).toBe('running');

    const fetched = await getTask(taskId);
    expect(fetched?.state).toBe('running');
  });

  it('marks task timed_out when execution deadline has expired', async () => {
    const taskId = generateTaskId();
    const task: TaskRecord = {
      taskId,
      title: 'expired task',
      prompt: 'do expired work',
      state: 'running',
      lane: 'tiny',
      role: 'tiny',
      model: 'tiny',
      cwd: process.cwd(),
      timeoutMs: 1000,
      deadlineAt: Date.now() - 500, // Expired deadline
      createdAt: Date.now() - 2000,
    };
    await createTask(task);

    const result = await pollWorkerTask(taskId);
    expect(result).toBeDefined();
    expect(result?.state).toBe('timed_out');
    expect(result?.error).toContain('deadline expired');
  });
});
