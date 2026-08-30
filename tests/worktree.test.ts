import { describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { createWorktree, removeWorktree } from '../src/worktree.js';

describe('git worktree isolation', () => {
  it('creates and cleans up an isolated worktree', async () => {
    const taskId = `test-${Date.now().toString(16)}`;

    // Create worktree
    const wt = await createWorktree({ taskId });
    expect(wt.worktreePath).toBeDefined();
    expect(existsSync(wt.worktreePath)).toBe(true);
    expect(wt.branchName).toBe(`herdr/agent-${taskId}`);

    // Remove worktree and delete branch
    const removed = await removeWorktree(wt.worktreePath, {
      deleteBranch: true,
      branchName: wt.branchName,
    });
    expect(removed).toBe(true);
    expect(existsSync(wt.worktreePath)).toBe(false);
  });
});
