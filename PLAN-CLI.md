# xsidian: development plan

## Instructions for the coding agent

1. Work **one phase at a time**. Wait for approval before starting each one.
2. This CLI lives in its own repository. The trial project is only the first project it will be used on.
3. At the end of each phase, stop and show how to test it.
4. If the Strands API does not match this document, the installed types in `node_modules/@strands-agents` win. Report the difference.
5. Do not add anything from the "Out of scope" list.
6. Everything is in English: folders, files, code, commands, configuration, output, prompts, tests and documents.
7. Test first: write a unit test, run it and see it fail, implement until it passes, then continue. `bun check` (types and tests) must pass before a phase is done.

## What it is

A minimal CLI, inspired by the gentle-shell flow, that can be carried to any machine and grown over time. gentle-shell and Claude Code remain the tools for heavy work.

```
xsidian "add a budgets screen"
```

**Core principle: code controls the flow, not the prompt.** Phases, permissions, limits and approvals are plain TypeScript. The model only works inside each phase.

## The flow

```
request
  → 1. CLASSIFY   frontend, backend or both? what must be reviewed?
  → 2. REVIEW     1 reviewer, or up to 3 in parallel with several focuses
  → 3. PROPOSE    3 different options
  → [I CHOOSE]    1, 2, 3, ask for changes or cancel
  → 4. TASK       task.md states what will be done
  → [I APPROVE]
  → 5. WORKER     implements task.md
  → 6. VERIFY     the CLI runs the project's commands; 3 attempts at most
  → summary and diff; I make the commit
```

"Review" means understanding the existing code before proposing. It is not a code review of the result.

| Phase | Receives | Returns | May |
|---|---|---|---|
| Classify | Request and file list | `Classification` | Nothing, no tools |
| Review | Request and one focus | `Finding` | List, search, read |
| Propose | Request and findings | `Proposals` | List, search, read |
| Task | Chosen option and findings | `task.md` | Nothing; the CLI writes the file |
| Worker | Only `task.md` | Project changes | Read and edit; shell with approval |
| Verify | Configured commands | Pass or fail, with output | Uses no model |

Each phase uses a new agent with a clean context. Only Zod-validated data passes between phases, never the whole conversation.

## Phases

Each one ends with something that can be tested and adjusted.

### Phase 0: check the foundation (done)
A minimal executable that calls Bedrock: an example tool, structured output and token counts (`xsidian ping`).

- [x] The executable responds using my AWS profile and shows the tokens.
- [x] It does not load the `.env` or `bunfig.toml` of the project where it runs.

### Phase 1: read a project, without a model (done)
Configuration, `GitProject` (list, search, read) and `xsidian doctor`.

- [x] `doctor` works on the trial project and leaves `git status` unchanged.
- [x] Tests block `../`, symlinks leading outside, `.env*` and keys.

### Phase 2: classify (done)
`xsidian "request"` shows the area, the focuses and the tokens, then exits.

- [x] It classifies 5 real requests well.

### Phase 3: review
One reviewer first, then up to 3 in parallel. The project operations become Strands tools here. Saves `findings.json`.

- [ ] The CLI, not the model, checks that cited files exist.
- [ ] If a reviewer fails, the others continue and the failure is shown. If all fail, the flow stops.

### Phase 4: propose and choose
3 options; choose one, ask for changes or cancel. Saves `proposals.json`.

- [ ] The options differ in approach, not only in details.
- [ ] "Ask for changes" regenerates the options from the same findings, 3 rounds at most.
- [ ] The CLI marks which files of each option exist and which would be new.

### Phase 5: task.md, first useful version
Writes `task.md`, which I can edit and approve. Builds for the platforms I use.

- [ ] Used with 3 real requests, `git status` changes only in `.xsidian/`.

**Before going on:** if the proposals are not useful, adjust them here and do not start phase 6.

### Phase 6: worker
`xsidian work <id>` runs an approved `task.md`.

- [ ] It refuses to start with uncommitted changes and works on a new branch.
- [ ] Editing inside the project is free. Every shell command asks for approval.
- [ ] It never commits, pushes or deletes branches.

### Phase 7: verify

- [ ] After the worker, the CLI runs the verification commands. On failure it returns the output to the worker, 3 attempts at most.
- [ ] When attempts run out it stops, keeps the branch and the error, and does not claim success.

### Phase 8: canvas for frontend
Only when the classification is frontend. It goes between "Propose" and "I choose":

1. Capture the current page with Playwright, from a configured local URL.
2. Generate 3 standalone HTML files with the project's real colors, fonts and components.
3. Open a page with the 3 versions and choose one in the terminal.
4. Attach the chosen HTML to `task.md` as a visual reference. The worker rebuilds it with the project's components instead of copying it.

Plan it after using phase 7, because Playwright may not fit in the executable.

### Out of scope for now

Elaborate terminal UI, memory across sessions, MCP, skills, subagents created by the model, free chat and AWS deployment.

## Technical decisions

- **Base:** strict TypeScript and Bun 1.4.5 or later. `@strands-agents/sdk` 1.29.0 pinned, **without the harness**: most of what it adds would have to be turned off, and its dependencies complicate the executable.
- **Provider:** AWS Bedrock with `BedrockModel` and an AWS profile. Default model: `global.amazon.ergo-1.0`.
- **Validation:** Zod 4.
- **Terminal:** simple questions with a small library such as `@clack/prompts`.
- **Tests:** `bun test`, with a fake model once phases call one.
- **Distribution:** executable built with `bun build --compile`. The target machine needs Git, but neither Node nor Bun.

## Architecture

```
src/
  cli.ts              reads arguments, creates the adapters and connects them
  core/               the rules of xsidian
    project.ts        Project interface: list, search, read
    doctor.ts         diagnostics
    errors.ts         XsidianError: errors with a message for the user
    flow.ts           (phase 2) phase order, readable in one file
    schemas.ts        (phase 2) Zod contracts
    agent-runner.ts   (phase 2) AgentRunner interface
    phases/           (phase 2 on) one function per phase
  adapters/           everything that touches the outside world
    strands/          agent.ts, example-tool.ts; tools.ts (phase 3)
    git-project.ts    GitProject class: Git, disk and safety
    config.ts         reads and validates xsidian.config.json
    terminal.ts       (phase 4) questions
test/
```

**The rule:** `core/` never imports `adapters/`, Strands, disk or terminal. It receives what it needs as a parameter. A test enforces it.

### SOLID

| Principle | In xsidian |
|---|---|
| Single responsibility | One file per phase; `cli.ts` only wires things |
| Open/closed | A new phase is a new file and one line in `flow.ts` |
| Substitution | The fake model satisfies the same interface as the real one |
| Interface segregation | `Project` only reads. Writing is another interface in phase 6, so a reviewer cannot edit |
| Dependency inversion | Phases depend on interfaces, not on Strands or Git |

### Patterns

| Pattern | Purpose | Phase |
|---|---|---|
| Facade | `GitProject` hides Git, paths and safety rules | 1 |
| Adapter | Strands behind the `AgentRunner` interface | 2 |
| Factory | `createTools(access)` returns tools by permission: `none`, `read` or `write` | 3 |
| Strategy | Show options in the terminal or on the canvas | 8 |

Not used for now: Abstract Factory, Builder, Prototype and Singleton.

### Against over-engineering

1. An interface appears when it has two real implementations, the test fake included, or protects a safety boundary.
2. Apply DRY at the third repetition.
3. Classes only when there is state to protect. Phases are functions.
4. No inheritance of our own (except `Error`), no dependency container, no empty folders.
5. Each file is created in the phase that needs it.

## Contracts (from phase 2)

```ts
const Classification = z.object({
  area: z.enum(['frontend', 'backend', 'both']),
  focuses: z.array(z.string()).min(1).max(3), // one reviewer per focus
})
const Finding = z.object({
  summary: z.string(),
  files: z.array(z.object({ path: z.string(), reason: z.string() })),
  conventions: z.array(z.string()), // patterns that must be respected
  questions: z.array(z.string()),
})
const Option = z.object({
  title: z.string(),
  approach: z.string(),
  files: z.array(z.string()),
  pros: z.array(z.string()),
  cons: z.array(z.string()),
  effort: z.enum(['low', 'medium', 'high']),
})
const Proposals = z.object({
  options: z.array(Option).length(3),
  recommended: z.number().int().min(1).max(3),
  reason: z.string(),
})
```

`task.md` holds: goal, chosen option, files to touch, conventions, steps, acceptance criteria and what not to touch.

## Files in each project

```
xsidian.config.json        committed to Git
.xsidian/tasks/<id>/       not committed
  findings.json
  proposals.json
  task.md
```

- Detect the stack and commands of each project and confirm them with the user. Assume nothing about the trial project.
- Credentials come from environment variables or the AWS profile. Never from the configuration or the package.

## Strands and Bun notes

- **Without configured approvals, every tool runs.** The worker uses `HumanInTheLoop` with an `ask` function; without it the agent stops with `stopReason: 'interrupt'`. The question must show the full command, because an approved command can leave the project.
- A correct structured response may end with `stopReason: 'toolUse'`. Check `structuredOutput`, not `endTurn`.
- Reaching a limit counts as a phase failure.
- The Bedrock client uses HTTP/2.
- Build with `--no-compile-autoload-dotenv` and `--no-compile-autoload-bunfig`, so files of the project where xsidian runs are not loaded.
- Run Git with `execFile` and separate arguments, never a shell string. Disable `core.fsmonitor`, a repository setting that runs commands.
- Creating a file in phase 6: `realpath` fails for a path that does not exist, so validate the nearest existing folder.
- In phase 6, check whether the worker needs a `contextManager`, since its sessions are longer.

## First real test (phases 2 to 5)

On the trial project: `xsidian "add a new screen for <what I choose>"`.

Expected: it recognizes frontend work, finds similar screens and their conventions, and gives 3 approaches worth discussing.
