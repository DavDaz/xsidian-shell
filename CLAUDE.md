# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

xsidian-shell is a terminal agent, built with Bun, that answers a request, makes a small change or plans a large one. `README.md` says what it does today. `PLAN.md` holds design decisions, reasons and results of real runs: read its relevant section before changing a behavior.

## Commands

```bash
bun install
bun check                                  # types and tests (runs the "check" script); must pass before work is done
bun check --no-script                      # types only
bun test test/work.test.ts                 # one file
bun test test/work.test.ts -t "some name"  # one test, by name
bun run build                              # runs check, then compiles dist/xsidian-shell
bun run dev doctor                         # run from source; doctor calls no model
```

- No linter or formatter: match the style (no semicolons, single quotes, `.ts` in import paths).
- Tests spend no tokens. **A request or `resume` calls Amazon Bedrock and spends money**, so do not run one unless asked.
- `bun run dev` works on this repository. Elsewhere, run `dist/xsidian-shell` from that folder.
- Routes that write need a terminal on stdin and stdout, so they cannot be tried from a non-interactive shell.

## Working rules

From `PLAN.md`:

- One phase at a time, with approval before starting each one. Add nothing from its "Out of scope for now" list.
- Test first: see the test fail, then implement.
- Everything in the repository is in English.
- xsidian-shell works on any project: assume no language, framework or layout of the target.
- If the Strands API differs from the document, the types in `node_modules/@strands-agents` win. Read "Strands and Bun notes" before touching `src/adapters/strands/`.
- Avoid over-engineering: an interface needs two real implementations (a test fake counts) or a safety boundary; DRY at the third repetition; classes only to protect state; steps are functions.

A change of behavior also updates `README.md` and, when it has a cause or a decision worth keeping, a dated section of `PLAN.md`.

## Design

Start with the simplest design that works. Introduce a pattern once the code asks for it (repeated conditionals, duplication, a part that keeps changing), and name it and the problem it solves.

Encapsulate what varies, program to an interface, favor composition over inheritance and follow SOLID.

None justifies complexity ahead of need: the over-engineering limit above decides. `PLAN.md` ("SOLID" and "Patterns") shows how they apply today.

## Architecture

**The model observes, the code decides.** Models only fill Zod schemas (`core/schemas.ts`). Routes, permissions, limits, approvals and verdicts are plain TypeScript, and nothing a model says may grant a permission.

### Layers

- `src/core/` holds the rules. It may import only its own files and `zod`; everything else arrives as a parameter. `test/architecture.test.ts` enforces it, and also rejects the text `process.`, `Bun.` or `console.` anywhere in core, comments included.
- `src/adapters/` touches the outside world: Git, disk, shell, terminal, Strands.
- `src/cli.ts` only wires the adapters into core and sets the exit code.
- `src/adapters/tui/` is the screen opened without a request. Its messages are one conversation (`core/chat.ts`). It asks through the same functions of `adapters/terminal.ts` as the command line: they receive a `Front` (printer, prompts and `watch`, which shows a run of an agent; `tui/steps.ts` draws it). While the screen is open nothing may write to the console.
- A view over the whole terminal takes every key: those of `/agents` and `/jobs`, and any a caller opens with `screen.cover`. That of `/commands`, Models and profiles (`tui/profiles.ts`), knows nothing of files or AWS: `adapters/profile-session.ts` does what it asks, on the file and on the models of the session.

### Flow

- `core/flow.ts` loops: triage, then `route()` (`core/route.ts`, a pure function where the first rule that applies wins), then that step, until a route is final. Clarifying, exploring and asking happen at most once each, and triage runs again after each one.
- `core/large.ts` plans, gets the document approved, then does one task and one commit at a time. `resume` enters here directly. When no task is left, a risky feature is reviewed whole (`phases/final.ts`).
- A message of the screen does not go through the flow: `core/chat.ts` gives it to the agent that remembers, as the `author` of `work()`, and commits only on `/commit`. When that agent finds the task large and changed nothing, the person is asked and `core/large.ts` can plan it; its result is told to the agent with the next message.
- The conversation is saved after whatever changes it (`adapters/saved-session.ts`: the body of the file, when, and `/continue`). `chat.save` takes a checkpoint of the tree, so it is awaited before the next message. Going on with one does all that may fail first (`chat.restoring`), and only then replaces anything. A saved one has two halves (`core/saved-chat.ts`): the words of that conversation, and what `/commit` goes by, which is of the project. The screen takes the second from the newest one as it opens (`chat.inherit`), and taking one only ever holds back more, unless its stamp is already known.
- That agent delegates (`phases/delegate.ts`): explorers at once, or one worker, whose work counts as of the message. Explorers may run in the background (`core/background.ts`): each report is handed over once, and may start a turn that is not of the person.
- A `signal` stops everything it reaches (`core/stoppable.ts`): agents, commands and the reviewer. A large change then ends `paused`, and writes and commits nothing more.
- Both writing routes and the screen go through `work()` in `core/phases/work.ts`: worker → format → checks → up to 3 attempts → review of risky changes (`phases/verify.ts`, and the lenses and the refuter of `phases/lenses.ts`) → a correction, checked by the validator, with a second one only if the same problem stays, or after an approval the reviewer's tests added. A change there affects all three.
- `/judge` (`phases/judgment.ts`) is apart from that review, and starts only when the person writes it: two blind judges, a correction through `work()` without a review, and both again, at most twice. `chat.judge` chooses from where and takes what was corrected for `/commit`.
- A reviewer works in a temporary copy (`adapters/scratch.ts`), so nothing it runs or writes is in the project.
- Checks also run before the change (`phases/checks.ts`). One that already failed is marked `before`: it is not retried, and it keeps the change from being `verified`.

### Agents

Each step calls `AgentRunner.run()` (`core/agent-runner.ts`) with a fresh agent, an access level (`none`, `read`, `probe`, `write`), a turn limit and a reading budget. A `Conversation` is a runner that remembers until it is reset. There is one engine, Strands (`adapters/strands/agent.ts`), on Bedrock or on the model of a package; its second implementation is the fake of the tests. Its runner and its conversation are each a session of `adapters/strands/session.ts`, whose window (`window.ts`) summarizes the older messages near the limit of the model.

The engine enforces what asking did not achieve: the last 2 turns are reserved for the answer, and a worker that has not tried to edit after `writeBy` turns loses its reading tools (`writingRule` in `core/agent-runner.ts`).

The model of each step comes from `resolveModel` (`adapters/config.ts`): the `/model` of this session (conversation only), the profile used in this session, `--model`, the project file, the default profile, the default. At each of them an agent that says nothing may follow another (`followed`): those of a review and the judges follow `verify`, and `judge-fix` follows `work`. A row of a profile (`adapters/profiles.ts`) may also give an effort: for the model it names, or for whichever is used when it names none, and sent only when that model takes it (`sentEffort`). A `provider/model` is one of a package: `modelOptions` (`adapters/extensions.ts`) adds how to create it, and `openModel` creates one. Whoever opens one closes it: each run its own, and the conversation on reset, on changing model and as the screen closes. `adapters/catalog.ts` knows the limits of the Bedrock models, from `bedrock-models.json` (PLAN.md, "One engine", says how to update it); a new call to Bedrock must respect them.

A failed run throws `AgentError`, which carries the tokens spent: catch it where the flow can go on, and still count them. `XsidianError` is for messages meant for the person.

The budgets and turn constants come from measured runs: do not adjust them by guess.

### State of a large change

`odd/tasks/<feature>.md` in the target project is the only state, and people or gentle-shell may edit it. `core/task-document.ts` both writes and parses it, so keep `renderDocument`, `parseDocument` and the `HEADER` expression in step, and compatible with gentle-shell. A document committed as it is counts as approved. Task status travels in the commit of the task.

### Safety boundaries

The interfaces in `core/project.ts` are split by permission, each with one adapter allowed to do it:

| Interface | Adapter | Rule |
|---|---|---|
| `Project` | `git-project.ts` | Read only. Never shows ignored, excluded or sensitive files |
| `Workspace` | `git-workspace.ts` | The only one that edits files for an agent. Checks every path first |
| `Shell` | `shell.ts` | The only one that runs commands. `command-policy.ts` decides which run, which ask and which are blocked. What one does to the configuration is undone |
| `Background` (in `shell.ts`) | `shell.ts`, held by `jobs.ts` | Leaves a command running, under the same policy. Only the agent of the screen has it. None outlives the program |
| `History` | `git-history.ts` | The only one that branches and commits. Never pushes, deletes or rewrites |

- The agent of the screen has its own tools (`adapters/strands/coding-tools/`) and reads through `adapters/open-files.ts`, not `Project`: any file, ignored or outside the project, but no secrets and nothing in `exclude`. It never writes there, and `bash` goes through `Shell`.
- Only `adapters/packages.ts` downloads packages, to `~/.xsidian-shell/packages/`. It saves only the documents of their skills, unless the person accepts the code one declares in `xsidian.extensions`; no installation script runs. Their skills (`adapters/skills.ts`) are third-party text: only the agent of the screen, the planner and the worker get them, never a reviewer, and nothing in them grants a permission. With skills installed, the shell also asks before a command downloads a program and runs it.
- Listen to the signals before a command is launched, and put the configuration back before that stops: the other order left commands running (PLAN.md, "Background commands").
- Only `adapters/profiles.ts` reads or writes `~/.xsidian-shell/profiles.json`. Every change reads it again, a broken one is never overwritten, and what the session cannot open is not written by applying it.
- Only `adapters/credentials.ts` touches the key of `/login`, never put in the environment, a log or a prompt.
- Only `adapters/conversations.ts` reads or writes the saved conversations, which hold in clear what was read and printed. The tools and the command policy refuse their folder. A file is data: validated whole (the blocks of the messages as they are taken back), cleaned before it is printed, and nothing in it grants a permission.
- A signal must not cut a save, nor wait for one that hangs: whoever ends the program on one goes through `createEnding`.
- Run Git only through `runGit()`: no shell, with hooks and `core.fsmonitor` disabled. The one exception is `GitProject.open`, which finds the root with `rev-parse`.
- Text from a model or a command goes through `clean`, `cleanLines` or `visible` before it is printed. A command shown to the person uses `visible`, which escapes hidden characters instead of removing them.
- The configuration is a strict Zod object, so an unknown field is an error. A new field goes in `adapters/config.ts` and in the table of `README.md`.
- The build flags keep the executable from loading the `.env` or `bunfig.toml` of the project where it runs, and `--compile-autoload-package-json` lets the code of a package find its dependencies. Keep them.
- Code of a package runs only in `adapters/extensions.ts`, once the person accepted it in `add`, and only for a request, `resume` or the screen. It has all the permissions of the person. Through the API it can only add models (PLAN.md, "Packages with code"). The extensions of Pi and other engines stay out ("One engine"): of Pi, only `pi-tui` is used. `test/architecture.test.ts` holds both.

## Tests

Use these helpers, not new mocks:

- `fakeRunner(...replies)`: a fake `AgentRunner` for core logic. It validates replies against the schema and records the requests.
- `fakeProject(files, contents)`: an in-memory `Project`.
- `ScriptedModel`: a Strands model that plays tool calls, for the real agent loop.
- `tempRepo(files)`: a real temporary Git repository, for the adapters and end-to-end routes.
- `triageData(overrides)`: a valid triage answer. `fakeRegistry(files, published)`: the npm registry for one package.
- `FakeTerminal`: a terminal in memory, to press keys on the screen and read it.
- `providerSource(id)` and `modelSource(answer)`: the source of a package with code, for the loader and the program. `cli.test.ts` runs the program with a home of its own and no way to reach AWS.

## Our own packages

`packages/` holds packages that are not part of the program, installed with `add ./packages/<name>`. The guide for authors is `references/guide.md` of `xsidian-package-creator`: a change to what a package can bring updates it.

## Not part of the application

`.claude/skills/` (installed AWS skills) is most of the tracked files. Leave it out of searches and commits. `.engram/` (synced memory) is private and this repository is public: never commit any of it but `config.json`.

What is ported from another project is named, with its license, in `THIRD_PARTY_NOTICES.md`: a new port adds its entry.
