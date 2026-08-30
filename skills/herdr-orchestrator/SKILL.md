---
name: herdr-orchestrator
description: Orchestrate isolated OMP workers in Herdr tabs for coding, research, investigation, planning, review, testing, and parallel work. Choose the best-fit OMP model lane for each delegated task, preserve the parent agent's context, and return only worker results.
---

# Herdr Orchestrator

Use Herdr as the worker runtime and OMP as the worker harness. The current AI agent is the orchestrator: it decomposes work, chooses the best-fit worker lane/model, creates clearly named Herdr tabs, and consumes only the final worker result.

This skill is intentionally self-contained. Do not assume it lives under `~/.omp`, `~/.agents`, or any other global location.

## Skill home

`ORCH_HOME` is the directory containing this `SKILL.md`.

The helper scripts are always relative to that directory:

```bash
MODELCTL="$ORCH_HOME/bin/omp-models"
WORKER="$ORCH_HOME/bin/herdr-worker"
```

When this skill is loaded from a project path such as:

```text
<project>/skills/herdr-orchestrator/SKILL.md
```

then use:

```text
<project>/skills/herdr-orchestrator/
```
as `ORCH_HOME`. Use the actual loaded skill path; do not invent a global install path.

The scripts themselves resolve their own directory for config files, so moving the whole skill directory is supported.

## Runtime requirements

Before actually spawning workers, require:

```bash
test "${HERDR_ENV:-}" = 1
command -v herdr
command -v omp
command -v jq
```

If Herdr is unavailable, continue in the parent when reasonable unless the user explicitly requires Herdr orchestration.

The installed Herdr CLI is authoritative for syntax. If a Herdr command unexpectedly fails because of version drift, inspect the relevant command group before changing behavior:

```bash
herdr tab
herdr agent
```

## Core orchestration rule

Delegate when a fresh context, independent opinion, specialization, or parallelism materially helps.

Do not delegate trivial work merely because workers are available. Conversely, do not keep a large exploratory or independent task in the parent when delegation would prevent context pollution.

Each delegated worker:

- runs as a fresh OMP process;
- lives in its own Herdr **tab**, not a sibling pane;
- starts in the requested/current working directory;
- receives one bounded responsibility;
- returns its final useful answer to the parent;
- remains open by default for inspection or continuation.

The parent remains responsible for decomposition, routing, verification, and synthesis.

## Model-selection policy

### Primary rule

If the user did **not** explicitly specify a model, choose the **best-fit lane for the task** and let that lane resolve through OMP's model roles.

Do not simply use the parent's current/default model for every worker.

The parent AI performs the semantic task classification. Bash should validate and resolve choices, not replace semantic reasoning.

### Precedence

Use this precedence exactly:

1. User explicitly specifies an exact model -> use that model.
2. User explicitly specifies thinking/effort -> preserve that thinking override.
3. User explicitly specifies an OMP role -> use that role.
4. User explicitly specifies a lane -> use that lane.
5. Otherwise **the orchestrating AI chooses the best-fit lane** from the table below and passes it to `herdr-worker`.
6. Only for direct/manual shell use where no AI-selected lane was supplied, `herdr-worker` may use its conservative `auto` fallback classifier.

Explicit user choices always win over automatic routing.

## OMP is the model source of truth

Never hallucinate a model ID.

OMP already supports model roles and role aliases. Use them as the stable routing layer rather than maintaining a hard-coded ranking of commercial model names.

Inspect current roles when useful:

```bash
"$MODELCTL" roles
"$MODELCTL" lanes
```

Resolve a lane without spawning:

```bash
"$MODELCTL" route fast
"$MODELCTL" route standard
"$MODELCTL" route hard
```

Inspect live available models only when an exact model selection is required:

```bash
"$MODELCTL" list
"$MODELCTL" find gemini
"$MODELCTL" find claude
"$MODELCTL" find gpt
```

If choosing an exact model, copy an exact selector from OMP's live/configured model information. Do not infer provider/model strings from memory.

## Lanes

| Lane | OMP role | Default thinking | Choose for |
|---|---|---|---|
| `tiny` | `tiny` | `low` | one-value facts, branch/version/status checks, tiny transformations |
| `fast` | `smol` | `low` | bounded discovery, locating files, simple inspection, summarization, focused research |
| `standard` | `task` | `medium` | normal coding, tests, local debugging, ordinary implementation and code analysis |
| `hard` | `slow` | `high` | ambiguous root cause, concurrency, architecture, multi-subsystem changes, risky refactors |
| `plan` | `plan` | `high` | decomposition, architecture/implementation planning, execution strategy |
| `vision` | `vision` | `medium` | screenshot/image/UI visual inspection |
| `review` | `advisor` | `high` | independent review, adversarial checking, second opinions |
| `design` | `designer` | `medium` | UI/UX design-oriented implementation and visual system decisions |
| `commit` | `commit` | `low` | commit messages and concise change summaries |

OMP `modelRoles` determine the actual model behind these roles. A configured role may itself include a thinking suffix; that configured suffix overrides the lane's default effort. An explicit `--thinking` override wins over both.

## Choosing the lane

Choose by **task shape first**, then difficulty.

Use specialized lanes when applicable:

- visual input -> `vision`;
- independent verification/review -> `review`;
- planning/decomposition -> `plan`;
- design/UI-system work -> `design`;
- commit/changelog wording -> `commit`.

For general work:

### `tiny`

Use only when the answer is narrowly bounded and normally requires one command or one tiny read.

Examples:

- current git branch;
- current version;
- whether one named file exists;
- a single metadata value.

### `fast`

Use when the worker mostly needs to locate, read, compare, inspect, or summarize bounded material and the consequences of a mediocre answer are low.

Examples:

- find where authentication middleware is defined;
- identify which files implement a feature;
- summarize a small subsystem;
- scan for references to one symbol.

### `standard`

Use for ordinary implementation and debugging when requirements are clear and scope is reasonably local.

Examples:

- implement a normal feature;
- fix a clear bug;
- write or update tests;
- refactor one bounded module;
- analyze a normal code path.

### `hard`

Use when deep reasoning is materially useful. Prefer `hard` when multiple indicators apply:

- root cause is unknown;
- bug is intermittent/flaky;
- concurrency, locking, queues, distributed state, or race conditions are involved;
- changes span several subsystems;
- data loss/security/correctness risk is meaningful;
- architecture tradeoffs materially affect the solution;
- requirements conflict or are materially ambiguous;
- a standard worker already failed or produced low-confidence results.

Do not automatically use `hard` merely because the task is long. Split independent long tasks first.

## Thinking-level policy

Normally accept the lane/OMP-role thinking choice.

Specify `--thinking` only when there is a concrete reason to override it.

Typical guidance:

- tiny factual work -> `low` or lower;
- bounded discovery -> `low`;
- normal implementation -> `medium`;
- complex debugging/review/architecture -> `high`;
- `xhigh`/`max` only for unusually difficult tasks when the selected model supports and benefits from it.

Do not spend deep reasoning on mechanical work.

## Tab titles

The orchestrating AI chooses every worker tab title.

Generate a short, descriptive title, normally 2-5 words, describing the worker's responsibility rather than the model name.

Good examples:

```text
inspect auth flow
debug queue race
review token fix
plan cache migration
locate scraper entry
```

Avoid generic labels such as:

```text
worker 1
agent
gemini
new task
```

Pass the title explicitly:

```bash
"$WORKER" \
  --title "inspect auth flow" \
  --lane fast \
  "Find where authentication is implemented and return the relevant files."
```

The launcher generates a separate Herdr-safe internal agent name; the human-facing tab title does not need to obey Herdr's agent-name character restrictions.

## Delegating work

### Tiny lookup

```bash
"$WORKER" \
  --title "check branch" \
  --lane tiny \
  --close \
  "Return the name of the current git branch only."
```

### Fast scout

```bash
"$WORKER" \
  --title "locate auth flow" \
  --lane fast \
  --close \
  "Find where authentication middleware is implemented. Return the relevant files and a short explanation."
```

### Normal implementation

```bash
"$WORKER" \
  --title "fix profile validation" \
  --lane standard \
  --close \
  "Fix the profile validation bug described by the current failing test. Run the relevant tests and summarize the changes."
```

### Hard investigation

```bash
"$WORKER" \
  --title "debug queue duplication" \
  --lane hard \
  --close \
  "Find the root cause of intermittent duplicate queue processing. Inspect producer, worker, retry, and locking behavior. Report evidence before proposing a fix."
```

### Independent review

```bash
"$WORKER" \
  --title "review auth changes" \
  --lane review \
  --close \
  "Independently review the current auth diff for correctness, regressions, security issues, and missing tests. Do not assume the implementation is correct."
```

### Explicit model override

Only when the user requested it or the orchestrator has a concrete reason and verified the model exists:

```bash
"$WORKER" \
  --title "quick project scan" \
  --model google-antigravity/gemini-3.7-flash \
  --thinking low \
  --close \
  "Find the project entry points and summarize them."
```

## Dry-run routing

Before testing a new routing policy, inspect what would be spawned:

```bash
"$WORKER" \
  --dry-run \
  --title "debug queue race" \
  --lane hard \
  "Find the queue race condition."
```

For direct/manual usage, omitting `--lane` exercises the conservative shell fallback:

```bash
"$WORKER" \
  --dry-run \
  --title "debug queue race" \
  "Find the root cause of this intermittent queue race condition."
```

Do not rely on that fallback when an AI orchestrator is available; the parent AI should choose the lane explicitly.

## Worker lifecycle

Close disposable workers after their result is consumed.

For one-shot lookups, scouts, implementations, and reviews, always pass `--close` to `herdr-worker` or `close: true` to `herdr_spawn`. This prevents completed tabs from accumulating.

Keep a worker open only when:

- the user explicitly wants to inspect or continue it;
- debugging requires the terminal transcript;
- the task is an interactive, multi-step continuation.

If a tool call omitted closure and returned a tab ID, close it with the `herdr_close_worker` tool or:

```bash
herdr tab close <tab_id>
```

The launcher also closes a tab automatically when startup fails and no usable worker was created.

## Parent behavior after a result

Treat worker output as evidence, not unquestionable truth.

After a worker returns:

- consume the returned result rather than dumping its terminal transcript into the parent context;
- verify important claims against the repository/tests when appropriate;
- synthesize multiple worker results rather than concatenating them blindly;
- for risky implementation, prefer a fresh `review` worker instead of self-review by the implementing worker;
- avoid rereading the worker terminal unless the returned result is missing information or orchestration is being debugged.

## Escalation

Escalate based on evidence, not automatically.

Recommended pattern:

```text
fast -> standard -> hard
```

Examples:

- a `fast` scout finds the relevant files but cannot explain the bug -> spawn a fresh `standard` worker;
- a `standard` worker reports uncertainty around a concurrency root cause -> spawn a fresh `hard` worker;
- an implementation succeeds but is risky -> spawn an independent `review` worker rather than merely escalating the implementer's model.

Prefer fresh context for escalation unless continuity is specifically valuable.

## Parallelism

Parallelize independent work only.

Good fan-out:

```text
worker A -> investigate backend cause
worker B -> inspect frontend symptoms
worker C -> review existing tests
```

Poor fan-out:

```text
worker A edits auth.ts
worker B simultaneously edits auth.ts
```

Until worktree isolation is explicitly added, avoid concurrent workers that are likely to write the same files.

## Boundaries of this version

This skill currently owns:

- semantic lane selection by the parent AI;
- OMP role/model resolution;
- thinking-level selection;
- Herdr tab creation and naming;
- OMP worker startup;
- prompt/wait/read;
- final-result extraction;
- optional tab cleanup.

Future versions may add:

- parallel fan-out helpers;
- durable worker/task state;
- persistent specialist workers;
- worktree isolation for concurrent writers;
- dependency-aware scheduling;
- event-driven supervision;
- retry/escalation policies;
- implementation -> test -> review pipelines.

Keep those orchestration concerns above `herdr-worker`. The launcher should remain a small, predictable execution primitive.
