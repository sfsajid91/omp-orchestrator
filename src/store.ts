import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { TaskRecord } from './types.js';

const DEFAULT_STORE_DIR = join(process.cwd(), '.herdr');
const STORE_FILENAME = 'tasks.json';
const LOCK_DIRNAME = 'tasks.lock';
const LOCK_TIMEOUT_MS = 10000;
const LOCK_RETRY_INTERVAL_MS = 50;

/**
 * Generates a unique task ID (e.g., 'task-8f2a1e4c').
 */
export function generateTaskId(): string {
  const hex = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0');
  return `task-${hex}`;
}

export function getStorePaths(baseDir = DEFAULT_STORE_DIR): {
  dir: string;
  storePath: string;
  lockPath: string;
} {
  return {
    dir: baseDir,
    storePath: join(baseDir, STORE_FILENAME),
    lockPath: join(baseDir, LOCK_DIRNAME),
  };
}

/**
 * Ensures the storage directory exists.
 */
export function ensureStoreDir(baseDir = DEFAULT_STORE_DIR): void {
  if (!existsSync(baseDir)) {
    mkdirSync(baseDir, { recursive: true });
  }
}

/**
 * Acquires a file-system directory lock with bounded retries and stale-lock recovery.
 */
export async function acquireLock(
  lockPath: string,
  timeoutMs = LOCK_TIMEOUT_MS,
): Promise<() => void> {
  const parentDir = dirname(lockPath);
  if (!existsSync(parentDir)) {
    mkdirSync(parentDir, { recursive: true });
  }

  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    try {
      mkdirSync(lockPath);
      // Write metadata inside lock directory for stale inspection
      const metaPath = join(lockPath, 'owner.json');
      writeFileSync(
        metaPath,
        JSON.stringify({
          pid: process.pid,
          time: Date.now(),
        }),
        'utf-8',
      );

      return () => {
        try {
          rmSync(lockPath, { recursive: true, force: true });
        } catch {
          // Ignore release errors
        }
      };
    } catch {
      // Check for stale lock
      try {
        const metaPath = join(lockPath, 'owner.json');
        if (existsSync(metaPath)) {
          const meta = JSON.parse(readFileSync(metaPath, 'utf-8'));
          if (typeof meta.time === 'number' && Date.now() - meta.time > timeoutMs) {
            // Stale lock detected, force clean
            rmSync(lockPath, { recursive: true, force: true });
            continue;
          }
        }
      } catch {
        // Fall through to retry
      }

      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, LOCK_RETRY_INTERVAL_MS);
      await promise;
    }
  }

  throw new Error(`Failed to acquire store lock at ${lockPath} within ${timeoutMs}ms`);
}

/**
 * Executes an operation inside a store lock.
 */
export async function withStoreLock<T>(
  fn: () => Promise<T> | T,
  baseDir = DEFAULT_STORE_DIR,
): Promise<T> {
  ensureStoreDir(baseDir);
  const { lockPath } = getStorePaths(baseDir);
  const unlock = await acquireLock(lockPath);
  try {
    return await fn();
  } finally {
    unlock();
  }
}

/**
 * Reads all tasks from disk without acquiring lock.
 */
function readTasksRaw(storePath: string): Record<string, TaskRecord> {
  if (!existsSync(storePath)) {
    return {};
  }
  try {
    const raw = readFileSync(storePath, 'utf-8');
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Writes tasks atomically via temporary file and rename.
 */
function writeTasksRaw(storePath: string, tasks: Record<string, TaskRecord>): void {
  const dir = dirname(storePath);
  ensureStoreDir(dir);
  const tmpPath = `${storePath}.tmp.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  writeFileSync(tmpPath, JSON.stringify(tasks, null, 2), 'utf-8');
  try {
    renameSync(tmpPath, storePath);
  } catch {
    try {
      writeFileSync(storePath, readFileSync(tmpPath));
      unlinkSync(tmpPath);
    } catch {
      writeFileSync(storePath, JSON.stringify(tasks, null, 2), 'utf-8');
    }
  }
}

/**
 * Retrieves a single task record by ID.
 */
export async function getTask(
  taskId: string,
  baseDir = DEFAULT_STORE_DIR,
): Promise<TaskRecord | null> {
  return withStoreLock(() => {
    const { storePath } = getStorePaths(baseDir);
    const tasks = readTasksRaw(storePath);
    return tasks[taskId] || null;
  }, baseDir);
}

/**
 * Lists all tasks in the store with optional filtering.
 */
export async function listTasks(
  filter?: (task: TaskRecord) => boolean,
  baseDir = DEFAULT_STORE_DIR,
): Promise<TaskRecord[]> {
  return withStoreLock(() => {
    const { storePath } = getStorePaths(baseDir);
    const tasks = readTasksRaw(storePath);
    const list = Object.values(tasks);
    return filter ? list.filter(filter) : list;
  }, baseDir);
}

/**
 * Creates and persists a new task record.
 */
export async function createTask(
  record: TaskRecord,
  baseDir = DEFAULT_STORE_DIR,
): Promise<TaskRecord> {
  return withStoreLock(() => {
    const { storePath } = getStorePaths(baseDir);
    const tasks = readTasksRaw(storePath);
    tasks[record.taskId] = { ...record };
    writeTasksRaw(storePath, tasks);
    return tasks[record.taskId];
  }, baseDir);
}

/**
 * Updates an existing task record with partial patches.
 */
export async function updateTask(
  taskId: string,
  patch: Partial<TaskRecord>,
  baseDir = DEFAULT_STORE_DIR,
): Promise<TaskRecord | null> {
  return withStoreLock(() => {
    const { storePath } = getStorePaths(baseDir);
    const tasks = readTasksRaw(storePath);
    if (!tasks[taskId]) {
      return null;
    }
    const updated: TaskRecord = {
      ...tasks[taskId],
      ...patch,
    };
    tasks[taskId] = updated;
    writeTasksRaw(storePath, tasks);
    return updated;
  }, baseDir);
}

/**
 * Deletes a task record by ID.
 */
export async function deleteTask(taskId: string, baseDir = DEFAULT_STORE_DIR): Promise<boolean> {
  return withStoreLock(() => {
    const { storePath } = getStorePaths(baseDir);
    const tasks = readTasksRaw(storePath);
    if (!tasks[taskId]) {
      return false;
    }
    delete tasks[taskId];
    writeTasksRaw(storePath, tasks);
    return true;
  }, baseDir);
}
