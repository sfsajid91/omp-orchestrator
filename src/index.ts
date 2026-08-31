import {
  cancelWorkerTask,
  closeTab,
  isHerdrAvailable,
  listTabs,
  pollWorkerTask,
  spawnWorker,
  submitWorkerTask,
} from './herdr.js';
import { loadLaneDefinitions, resolveRoute } from './models.js';
import { listTasks } from './store.js';
import type { OrchestrationLane, TaskRecord, ThinkingLevel } from './types.js';

type Args = Record<string, unknown>;
type ToolResult = { content: Array<{ type: 'text'; text: string }> };
type Context = {
  ui?: {
    setStatus?: (key: string, value: string) => void;
    notify?: (message: string, level: 'info' | 'warning' | 'error') => void;
    theme?: { fg?: (color: string, text: string) => string };
  };
};
type TypeBox = {
  Object: (properties: Record<string, unknown>) => unknown;
  Array: (item: unknown, options?: Record<string, unknown>) => unknown;
  String: (options?: Record<string, unknown>) => unknown;
  Number: (options?: Record<string, unknown>) => unknown;
  Boolean: (options?: Record<string, unknown>) => unknown;
  Optional: (schema: unknown) => unknown;
};
type Extension = {
  typebox: { Type: TypeBox };
  registerTool: (tool: {
    name: string;
    description: string;
    parameters: unknown;
    execute: (
      toolCallId: string,
      args: unknown,
      signal: AbortSignal,
      onUpdate: unknown,
      context: Context,
    ) => Promise<ToolResult>;
  }) => void;
  registerCommand: (
    name: string,
    command: {
      description: string;
      handler: (args: string, context: Context) => Promise<void>;
    },
  ) => void;
  on: (event: string, handler: (event: unknown, context: Context) => Promise<void>) => void;
};

const argsOf = (value: unknown): Args =>
  value !== null && typeof value === 'object' ? (value as Args) : {};
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const bool = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;
const number = (value: unknown): number | undefined =>
  typeof value === 'number' ? value : undefined;
const output = (value: unknown): ToolResult => ({
  content: [
    { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) },
  ],
});
const lane = (value: unknown): OrchestrationLane | undefined =>
  typeof value === 'string' ? (value as OrchestrationLane) : undefined;
const thinking = (value: unknown): ThinkingLevel | undefined =>
  typeof value === 'string' ? (value as ThinkingLevel) : undefined;

export default function herdrOrchestratorExtension(pi: Extension): void {
  const { Type } = pi.typebox;
  let lastContext: Context | undefined;

  const syncStatus = async (context?: Context): Promise<void> => {
    lastContext = context ?? lastContext;
    const ui = lastContext?.ui;
    if (!ui?.setStatus) return;
    if (!isHerdrAvailable()) {
      ui.setStatus('herdr-orch', '');
      return;
    }
    const tasks = await listTasks((task) => task.state === 'queued' || task.state === 'running');
    const color = tasks.length ? 'accent' : 'dim';
    const indicator = ui.theme?.fg?.(color, tasks.length ? '●' : '○') ?? (tasks.length ? '●' : '○');
    ui.setStatus(
      'herdr-orch',
      `${indicator} ◫ herdr: ${tasks.length ? `${tasks.length} working` : 'ready'}`,
    );
  };

  const common = {
    title: Type.Optional(Type.String()),
    lane: Type.Optional(Type.String()),
    model: Type.Optional(Type.String()),
    thinking: Type.Optional(Type.String()),
    cwd: Type.Optional(Type.String()),
    worktree: Type.Optional(Type.Boolean()),
    timeout: Type.Optional(Type.Number()),
  };

  pi.registerTool({
    name: 'herdr_spawn',
    description: 'Run one isolated OMP worker synchronously in a Herdr tab.',
    parameters: Type.Object({
      prompt: Type.String(),
      ...common,
      close: Type.Optional(Type.Boolean()),
      raw: Type.Optional(Type.Boolean()),
    }),
    execute: async (_id, value, signal, _update, context) => {
      const a = argsOf(value);
      await syncStatus(context);
      try {
        const result = await spawnWorker({
          prompt: text(a.prompt),
          title: text(a.title) || undefined,
          lane: lane(a.lane),
          model: text(a.model) || undefined,
          thinking: thinking(a.thinking),
          cwd: text(a.cwd) || undefined,
          worktree: bool(a.worktree),
          timeout: number(a.timeout),
          close: bool(a.close),
          raw: bool(a.raw),
          signal,
        });
        return output(result);
      } finally {
        await syncStatus(context);
      }
    },
  });

  pi.registerTool({
    name: 'herdr_submit',
    description: 'Submit a background Herdr task and return its TaskRecord.',
    parameters: Type.Object({
      prompt: Type.String(),
      ...common,
      closeOnComplete: Type.Optional(Type.Boolean()),
      raw: Type.Optional(Type.Boolean()),
    }),
    execute: async (_id, value, _signal, _update, context) => {
      const a = argsOf(value);
      const record = await submitWorkerTask({
        prompt: text(a.prompt),
        title: text(a.title) || undefined,
        lane: lane(a.lane),
        model: text(a.model) || undefined,
        thinking: thinking(a.thinking),
        cwd: text(a.cwd) || undefined,
        worktree: bool(a.worktree),
        timeout: number(a.timeout),
        closeOnComplete: bool(a.closeOnComplete),
        raw: bool(a.raw),
      });
      await syncStatus(context);
      return output(record);
    },
  });

  pi.registerTool({
    name: 'herdr_status',
    description: 'Query task status and artifacts, optionally waiting for completion.',
    parameters: Type.Object({
      taskId: Type.Optional(Type.String()),
      taskIds: Type.Optional(Type.Array(Type.String())),
      wait: Type.Optional(Type.Boolean()),
      timeout: Type.Optional(Type.Number()),
    }),
    execute: async (_id, value, _signal, _update, context) => {
      const a = argsOf(value);
      const options = { wait: bool(a.wait), timeout: number(a.timeout) };
      let result: TaskRecord | Array<TaskRecord | null> | null;
      if (text(a.taskId)) result = await pollWorkerTask(text(a.taskId), options);
      else if (Array.isArray(a.taskIds))
        result = await Promise.all(
          a.taskIds
            .filter((id): id is string => typeof id === 'string')
            .map((id) => pollWorkerTask(id, options)),
        );
      else result = await listTasks();
      await syncStatus(context);
      return output(result);
    },
  });

  pi.registerTool({
    name: 'herdr_cancel',
    description: 'Cancel a task, stop its agent, and clean up resources.',
    parameters: Type.Object({ taskId: Type.String(), close: Type.Optional(Type.Boolean()) }),
    execute: async (_id, value, _signal, _update, context) => {
      const a = argsOf(value);
      const result = await cancelWorkerTask(text(a.taskId), { close: bool(a.close) });
      await syncStatus(context);
      return output(result ?? `Task not found: ${text(a.taskId)}`);
    },
  });

  pi.registerTool({
    name: 'herdr_list_lanes',
    description: 'List configured routing lanes.',
    parameters: Type.Object({}),
    execute: async () =>
      output(
        Object.entries(loadLaneDefinitions()).map(([name, config]) => ({
          name,
          ...config,
          ...resolveRoute({ lane: name as OrchestrationLane }),
        })),
      ),
  });
  pi.registerTool({
    name: 'herdr_list_workers',
    description: 'List active Herdr worker tabs.',
    parameters: Type.Object({}),
    execute: async () => output(await listTabs()),
  });
  pi.registerTool({
    name: 'herdr_close_worker',
    description: 'Close a Herdr worker tab.',
    parameters: Type.Object({ tab_id: Type.String() }),
    execute: async (_id, value) => {
      const tabId = text(argsOf(value).tab_id);
      return output((await closeTab(tabId)) ? `Closed ${tabId}.` : `Failed to close ${tabId}.`);
    },
  });

  pi.registerCommand('herdr:lanes', {
    description: 'Show Herdr routing lanes',
    handler: async (_args, context) =>
      context.ui?.notify?.(JSON.stringify(loadLaneDefinitions(), null, 2), 'info'),
  });
  pi.registerCommand('herdr:workers', {
    description: 'Show active Herdr workers',
    handler: async (_args, context) =>
      context.ui?.notify?.(JSON.stringify(await listTabs(), null, 2), 'info'),
  });
  pi.registerCommand('herdr:tasks', {
    description: 'Show tracked Herdr tasks',
    handler: async (_args, context) =>
      context.ui?.notify?.(JSON.stringify(await listTasks(), null, 2), 'info'),
  });

  for (const event of ['session_start', 'agent_start', 'agent_end']) {
    pi.on(event, async (_event, context) => syncStatus(context));
  }
}
