import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OrchestrationLane, ResolvedRoute, ThinkingLevel } from './types.js';

export const DEFAULT_LANES: Record<string, { role: string; thinking: ThinkingLevel }> = {
  tiny: { role: 'tiny', thinking: 'low' },
  fast: { role: 'smol', thinking: 'low' },
  standard: { role: 'task', thinking: 'medium' },
  hard: { role: 'slow', thinking: 'high' },
  plan: { role: 'plan', thinking: 'high' },
  vision: { role: 'vision', thinking: 'medium' },
  review: { role: 'advisor', thinking: 'high' },
  design: { role: 'designer', thinking: 'medium' },
  commit: { role: 'commit', thinking: 'low' },
};

/**
 * Loads routes from routes.tsv if available, otherwise returns DEFAULT_LANES.
 */
export function loadLaneDefinitions(
  baseDir?: string,
): Record<string, { role: string; thinking: ThinkingLevel }> {
  const routesPath = baseDir
    ? join(baseDir, 'config', 'routes.tsv')
    : join(import.meta.dir, '..', 'config', 'routes.tsv');

  if (!existsSync(routesPath)) {
    return { ...DEFAULT_LANES };
  }

  try {
    const content = readFileSync(routesPath, 'utf-8');
    const result: Record<string, { role: string; thinking: ThinkingLevel }> = {};
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const [lane, role, thinking] = trimmed.split('\t');
      if (lane && role && thinking) {
        result[lane] = { role, thinking: thinking as ThinkingLevel };
      }
    }
    return Object.keys(result).length > 0 ? result : { ...DEFAULT_LANES };
  } catch {
    return { ...DEFAULT_LANES };
  }
}

/**
 * Queries OMP for configured modelRoles via CLI.
 */
export function getConfiguredModelRoles(): Record<string, string> {
  try {
    const res = spawnSync('omp', ['config', 'get', 'modelRoles', '--json'], {
      encoding: 'utf-8',
      timeout: 5000,
    });
    if (res.status === 0 && res.stdout) {
      const parsed = JSON.parse(res.stdout);
      if (parsed && typeof parsed.value === 'object') {
        return parsed.value;
      }
    }
  } catch {
    // Gracefully ignore error and use fallback
  }
  return {};
}

/**
 * Splits a selector like 'provider/model:high' into model and thinking parts.
 */
export function parseModelSelector(
  selector: string,
  fallbackThinking?: string,
): { model: string; thinking?: string } {
  const match = selector.match(/:(off|auto|minimal|low|medium|high|xhigh|max)$/);
  if (match) {
    return {
      model: selector.slice(0, -match[0].length),
      thinking: match[1],
    };
  }
  return {
    model: selector,
    thinking: fallbackThinking,
  };
}

/**
 * Classifies prompt into a best-fit lane (conservative fallback for direct shell usage).
 */
export function autoClassifyLane(prompt: string): OrchestrationLane {
  const lower = prompt.toLowerCase();

  if (
    /(screenshot|image|visual inspection|pixel|ocr|look at (this|the) (ui|screen|image))/.test(
      lower,
    )
  ) {
    return 'vision';
  }
  if (
    /(code review|review\b|independent review|second opinion|audit (the )?(code|implementation)|find regressions)/.test(
      lower,
    )
  ) {
    return 'review';
  }
  if (
    /(commit message|write (a )?commit|changelog entry|summarize changes for commit)/.test(lower)
  ) {
    return 'commit';
  }
  if (
    /(implementation plan|write (a )?plan|planning task|decompose (this|the) task|architecture proposal|technical plan)/.test(
      lower,
    )
  ) {
    return 'plan';
  }
  if (
    /(ui\/ux|user interface design|design (the|a) (page|screen|component)|visual design|layout and styling)/.test(
      lower,
    )
  ) {
    return 'design';
  }
  if (
    /(root cause|race condition|deadlock|concurren|intermittent|flaky|distributed|architecture|migration|data corrupt|security issue|memory leak|performance bottleneck|risky refactor|multiple subsystems|cross[- ]cutting|unknown cause|complex bug)/.test(
      lower,
    )
  ) {
    return 'hard';
  }
  if (
    prompt.length <= 220 &&
    /(current (git )?branch|branch name|what (git )?branch|what branch|pwd|current directory|what version|git status|one[- ]line|single value)/.test(
      lower,
    )
  ) {
    return 'tiny';
  }
  if (
    /(find|locate|where is|where are|search|list|summarize|identify|explain briefly|inspect)/.test(
      lower,
    )
  ) {
    return 'fast';
  }
  return 'standard';
}

/**
 * Resolves full routing info based on precedence:
 * explicit model > explicit role > explicit lane > automatic lane.
 */
export function resolveRoute(options: {
  lane?: OrchestrationLane;
  role?: string;
  model?: string;
  thinking?: ThinkingLevel;
  prompt?: string;
  baseDir?: string;
}): ResolvedRoute {
  const roles = getConfiguredModelRoles();
  const lanes = loadLaneDefinitions(options.baseDir);

  if (options.model) {
    const parsed = parseModelSelector(options.model, options.thinking);
    return {
      lane: options.lane || 'custom',
      role: options.role || 'custom',
      model: parsed.model,
      thinking: options.thinking || parsed.thinking,
      source: 'explicit-model',
    };
  }

  if (options.role) {
    const roleSelector = roles[options.role] || `pi/${options.role}`;
    const parsed = parseModelSelector(roleSelector, options.thinking);
    return {
      lane: options.lane || 'custom',
      role: options.role,
      model: parsed.model,
      thinking: options.thinking || parsed.thinking,
      source: 'explicit-role',
    };
  }

  const selectedLane: OrchestrationLane =
    options.lane && options.lane !== 'auto'
      ? options.lane
      : options.prompt
        ? autoClassifyLane(options.prompt)
        : 'standard';

  const laneConfig = lanes[selectedLane] || DEFAULT_LANES.standard;
  const roleSelector = roles[laneConfig.role] || `pi/${laneConfig.role}`;
  const parsed = parseModelSelector(roleSelector, options.thinking || laneConfig.thinking);

  return {
    lane: selectedLane,
    role: laneConfig.role,
    model: parsed.model,
    thinking: options.thinking || parsed.thinking,
    source: options.lane && options.lane !== 'auto' ? 'explicit-lane' : 'auto-lane',
  };
}
