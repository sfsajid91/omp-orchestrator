import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

function runGit(
  args: string[],
  cwd = process.cwd(),
  timeout = 30000,
): Promise<{ ok: boolean; stdout: string; stderr: string; error?: string }> {
  const { promise, resolve: resolvePromise } = Promise.withResolvers<{
    ok: boolean;
    stdout: string;
    stderr: string;
    error?: string;
  }>();

  execFile('git', args, { cwd, encoding: 'utf-8', timeout }, (error, stdout, stderr) => {
    const out = (stdout || '').trim();
    const err = (stderr || '').trim();
    if (!error) {
      resolvePromise({ ok: true, stdout: out, stderr: err });
      return;
    }
    const msg = err || out || error.message;
    resolvePromise({
      ok: false,
      stdout: out,
      stderr: err,
      error: `git ${args.join(' ')} failed: ${msg}`,
    });
  });

  return promise;
}

export interface WorktreeCreateOptions {
  repoRoot?: string;
  taskId: string;
  baseCommit?: string;
}

export interface WorktreeResult {
  worktreePath: string;
  branchName: string;
  baseCommit: string;
}

/**
 * Creates an isolated Git worktree for an agent to write to safely without repo collision.
 */
export async function createWorktree(options: WorktreeCreateOptions): Promise<WorktreeResult> {
  if (!/^[a-zA-Z0-9_-]+$/.test(options.taskId)) {
    throw new Error(`Invalid taskId for worktree creation: ${options.taskId}`);
  }
  const repoRoot = options.repoRoot ? resolve(options.repoRoot) : process.cwd();
  const branchName = `herdr/agent-${options.taskId}`;
  const worktreeDir = join(repoRoot, '.herdr', 'worktrees', `agent-${options.taskId}`);

  // Ensure parent directory exists
  const parentDir = dirname(worktreeDir);
  if (!existsSync(parentDir)) {
    mkdirSync(parentDir, { recursive: true });
  }
  // 1. Verify and resolve base commit
  const commitRef = options.baseCommit || 'HEAD';
  const revRes = await runGit(['rev-parse', '--verify', `${commitRef}^{commit}`], repoRoot);
  if (!revRes.ok) {
    throw new Error(`Failed to resolve valid base commit '${commitRef}': ${revRes.error}`);
  }
  const baseCommit = revRes.stdout;

  // 2. Clean up any stale branch or path with this taskId if previously aborted
  await runGit(['branch', '-D', branchName], repoRoot);
  if (existsSync(worktreeDir)) {
    rmSync(worktreeDir, { recursive: true, force: true });
  }

  // 3. Create worktree on a detached/dedicated branch
  const addRes = await runGit(
    ['worktree', 'add', '-b', branchName, worktreeDir, baseCommit],
    repoRoot,
  );

  if (!addRes.ok) {
    throw new Error(`Failed to create git worktree at ${worktreeDir}: ${addRes.error}`);
  }

  return {
    worktreePath: worktreeDir,
    branchName,
    baseCommit,
  };
}

/**
 * Safely removes an isolated Git worktree and its dedicated branch.
 */
export async function removeWorktree(
  worktreePath: string,
  options?: {
    repoRoot?: string;
    deleteBranch?: boolean;
    branchName?: string;
  },
): Promise<boolean> {
  const repoRoot = options?.repoRoot ? resolve(options.repoRoot) : process.cwd();
  const normalizedWorktree = resolve(worktreePath);
  const expectedPrefix = resolve(repoRoot, '.herdr', 'worktrees');

  // Guard: only delete paths within the managed .herdr/worktrees directory
  if (!normalizedWorktree.startsWith(expectedPrefix)) {
    throw new Error(`Refusing to remove worktree outside managed directory: ${worktreePath}`);
  }

  // 1. Remove worktree via git
  const rmRes = await runGit(['worktree', 'remove', '--force', normalizedWorktree], repoRoot);

  // Fallback direct cleanup if worktree command fails because directory is deleted
  if (existsSync(normalizedWorktree)) {
    try {
      rmSync(normalizedWorktree, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  }

  // 2. Prune worktrees in git
  await runGit(['worktree', 'prune'], repoRoot);

  // 3. Delete dedicated branch if requested
  if (options?.deleteBranch && options?.branchName) {
    await runGit(['branch', '-D', options.branchName], repoRoot);
  }

  return rmRes.ok || !existsSync(normalizedWorktree);
}
