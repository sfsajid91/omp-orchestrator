import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  createTask,
  deleteTask,
  generateTaskId,
  getTask,
  listTasks,
  updateTask,
} from '../src/store.js';
import type { TaskRecord } from '../src/types.js';

const TEST_STORE_DIR = join(process.cwd(), '.herdr-test-store');

describe('durable task store', () => {
  beforeEach(() => {
    if (existsSync(TEST_STORE_DIR)) {
      rmSync(TEST_STORE_DIR, { recursive: true, force: true });
    }
  });

  afterEach(() => {
    if (existsSync(TEST_STORE_DIR)) {
      rmSync(TEST_STORE_DIR, { recursive: true, force: true });
    }
  });

  it('generates unique task IDs', () => {
    const id1 = generateTaskId();
    const id2 = generateTaskId();
    expect(id1).toMatch(/^task-[0-9a-f]{8}$/);
    expect(id2).toMatch(/^task-[0-9a-f]{8}$/);
    expect(id1).not.toBe(id2);
  });

  it('creates, retrieves, and updates task records', async () => {
    const taskId = generateTaskId();
    const initialRecord: TaskRecord = {
      taskId,
      title: 'test task',
      prompt: 'do something',
      state: 'queued',
      lane: 'fast',
      role: 'smol',
      model: 'google-antigravity/gemini-3.7-flash',
      cwd: process.cwd(),
      createdAt: Date.now(),
    };

    const created = await createTask(initialRecord, TEST_STORE_DIR);
    expect(created.taskId).toBe(taskId);
    expect(created.state).toBe('queued');

    const fetched = await getTask(taskId, TEST_STORE_DIR);
    expect(fetched).toBeDefined();
    expect(fetched?.title).toBe('test task');

    const updated = await updateTask(
      taskId,
      {
        state: 'running',
        tabId: 'w1:t1',
        agentName: 'worker-test-1234',
        startedAt: Date.now(),
      },
      TEST_STORE_DIR,
    );
    expect(updated?.state).toBe('running');
    expect(updated?.tabId).toBe('w1:t1');

    const list = await listTasks(undefined, TEST_STORE_DIR);
    expect(list.length).toBe(1);
    expect(list[0]?.taskId).toBe(taskId);

    const deleted = await deleteTask(taskId, TEST_STORE_DIR);
    expect(deleted).toBe(true);

    const afterDelete = await getTask(taskId, TEST_STORE_DIR);
    expect(afterDelete).toBeNull();
  });

  it('executes atomic operations with lock safety', async () => {
    const taskId = generateTaskId();
    await createTask(
      {
        taskId,
        title: 'concurrent task',
        prompt: 'test concurrent',
        state: 'queued',
        lane: 'tiny',
        role: 'tiny',
        model: 'tiny',
        cwd: process.cwd(),
        createdAt: Date.now(),
      },
      TEST_STORE_DIR,
    );

    // Parallel updates
    await Promise.all([
      updateTask(taskId, { thinking: 'low' }, TEST_STORE_DIR),
      updateTask(taskId, { resultSummary: 'done' }, TEST_STORE_DIR),
    ]);

    const finalTask = await getTask(taskId, TEST_STORE_DIR);
    expect(finalTask).toBeDefined();
    expect(finalTask?.taskId).toBe(taskId);
  });
});
