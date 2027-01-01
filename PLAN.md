# xsidian-shell: development plan

> Until 2026-12-28 the project was xsidian-cli and its command `xsidian`. The parts that record past work keep those names.

## Instructions for the coding agent

1. Work **one phase at a time**. Wait for approval before starting each one.
2. xsidian-shell works on any project. Assume no language, framework or layout.
3. At the end of each phase, stop and show how to test it.
4. If the Strands API does not match this document, the installed types in `node_modules/@strands-agents` win. Report the difference.
5. Do not add anything from the "Out of scope" list.
6. Everything in this repository is in English: folders, files, code, commands, configuration, fixed output, prompts, tests and documents. What the model writes to the person is in their language (see "Language of the answers").
7. Test first: write a unit test, run it and see it fail, implement until it passes, then continue. `bun check` (types and tests) must pass before a phase is done.

## What it is

One command that understands a request, does the least that request needs and leaves everything in sight. It asks only when it has to, finishes and exits. Run with no request, it opens a screen where the person converses with an agent that remembers (see "The screen").

```
xsidian-shell "add a budgets screen"
```

It is a small executable that can be carried to any machine. The way it sizes work follows the ODD workflow of gentle-shell. gentle-shell is the reference for the screen.

**Core principle: the model observes, the code decides.** Routes, permissions, limits and approvals are plain TypeScript. The model only works inside each step.

## The flow

```
request
  → TRIAGE   an agent that may read a little (about 10k tokens)
  → the code picks the route
       unclear               → one question, then triage again
       not understood        → up to 3 explorers, then triage again (once)
       a question            → answer it, write nothing
       an open decision      → ask, with options
       resumable from a diff → SMALL: do it and verify it
       2+ layers, or not resumable → LARGE: task document, then task by task
  high risk, on top of any change → a separate agent verifies it
```

`core/route.ts` is a pure function from the triage data to a route. It takes the first line above that applies. Every branch has a test.

- After the open decisions are answered, triage runs again.
- The clarification is asked once. If the request is still unclear, xsidian-shell says what is missing and stops.
- Exploring happens once. After it, the route follows the other fields.
- Every run prints the route, why it was taken and the tokens of each step.

## Triage

A new agent with read access and a reading budget enforced by the code (about 40,000 characters, `limits.triageTurns` turns). What does not fit in the budget goes to explorers.

```ts
const Triage = z.object({
  intent: z.enum(['change', 'question', 'unclear']),
  evidence: z.enum(['enough', 'needs_exploration']),
  focuses: z.array(z.string()).max(3), // one explorer each
  openQuestions: z.array(
    z.object({
      question: z.string(),
      options: z.array(z.string()).max(4), // empty for a free answer
      recommended: z.number().int().min(1).optional(),
    }),
  ),
  resumable: z.boolean(), // the request and `git diff` are enough to finish it
  layers: z.array(z.string()), // two or more take the large route
  risks: z.array(z.object({ item: z.number().int().min(1).max(6), reason: z.string() })),
  summary: z.string(), // what will be done, or the answer to a question
})
```

An unclear request puts its one clarification in `openQuestions`.

### Size

The only test is whether someone could finish the work from the original request and `git diff` alone. The number of files or lines never decides it.

One exception: a change across two or more layers is large, since one worker cannot hold it.

### High risk

A mistake would be hard to detect, hard to undo, or reaches beyond the change (the list of gentle-shell):

1. Data or irreversible effects that cannot be rebuilt: migrations, rewriting or deleting stored data, format changes, writing data without validation. Not saving new records, nor a development or test database that a seed or backup rebuilds.
2. Security: authentication, permissions, credentials, secrets, guards, sandbox.
3. Changing or removing a contract others already use: public API, CLI flags, configuration formats, exports, mirrored prompts. Not adding a flag, command or optional field, nor a change that was requested. Changing shared code that unrequested behavior also uses does count.
4. Concurrency.
5. Delivery or environment: installers, releases, CI, deployment, dependencies.
6. No test would catch a regression in what changes.

A doubtful case counts only when a short look cannot tell whether one of 1 to 5 applies.

## Routes that write

### Small

- It starts only on a clean Git tree, so the diff holds only what xsidian-shell did.
- It edits files without asking. **Commands run without asking; a delicate one asks and a destructive one is blocked** (see “Which commands ask”).
- The `verify` commands come from the repository and run like any other. One that fails before the change can be given another command, for that run only. On failure the output goes back to the worker, 3 attempts at most, also when it did not finish: the failing check says what is left.
- It ends with the diff and a `Risk:` line. It commits only if the person says so (see “Finishing a small change”).

### Large

- On the default branch, it creates a branch first.
- It writes `odd/tasks/<feature>.md` in the format gentle-shell uses, so either tool can resume it: a short header (objective, branch, test runner), `## Specs` (`S1`…), `## Tasks` (`T1`…, each linked to its specs) and `## Log`, which starts with the request word for word.
- The person approves the document before the first task.
- The header names the checks: the `verify` commands, or else those of the planner. They run before the first task, so an old failure is known before the worker spends anything.
- One task at a time, each with a new agent that receives the document and its task. After its checks pass, one commit per task. It never pushes.
- `xsidian-shell resume [feature]` continues with the next pending task.

### Delegation

Agents are delegated to explore (in parallel), to verify and, from the screen, to one worker at a time. There is never more than one writer at a time.

## Project context

xsidian-shell reads `AGENTS.md` at the root, or else `CLAUDE.md` or `README.md`, cut to size, so agents know the conventions. It is project data: it cannot change a route, a permission or a limit. A project needs a Git repository, even an empty one.

## Phases

Each one ends with something that can be tested and adjusted.

### Phase 0: check the foundation (done)
An executable that calls Bedrock, with tool use, structured output and token counts.

- [x] The executable responds using an AWS profile and shows the tokens.
- [x] It does not load the `.env` or `bunfig.toml` of the project where it runs.

### Phase 1: read a project, without a model (done)
Configuration, `GitProject` (list, search, read) and `xsidian doctor`.

- [x] `doctor` leaves `git status` unchanged.
- [x] Tests block `../`, symlinks leading outside, `.env*` and keys.

### Phase 2: classify (done, replaced in phase 4)

- [x] It classifies 5 real requests well.

### Phase 3: review (done, becomes exploring in phase 4)
Up to 3 reviewers in parallel with read access. Saves `findings.json`.

- [x] The CLI, not the model, checks that cited files exist.
- [x] If a reviewer fails, the others continue and the failure is shown. If all fail, the flow stops.
- [x] A review has a bounded cost: reading budget, short report, turns kept for the answer.

### Phase 4: triage and routes, read only
`triage` replaces `classify`. xsidian says which route it takes and why, explores, asks, and answers questions. Routes that write stop here and say so.

- [x] 6 requests on 2 different projects, one of them not a web application, take the expected route.
- [x] Nothing changes outside `.xsidian/`.
- [x] The reading budget of triage is enforced by the code.

Adjustments from the first real runs (2026-12-23):

- Exploring is the main cost: 247k of 287k tokens for "add a budgets screen". The reading budget of an explorer went down to 40,000 characters; a second run still cost 290k (3 explorers instead of 2) and ended in `clarify` instead of `ask`.
- Without a terminal, running again with the answer in the request explores again. Reusing `findings.json` would avoid it (not planned yet).
- A third run ended in `ask` at 236k. Explorers used 5, 7 and 4 turns of 15, so lowering `exploreTurns` would not help; the number of explorers and what each turn carries (about 11k tokens) would.
- Triage took 33k tokens on that request, above the 10k aimed at: the budget bounds what is read, not how often it is sent again.

### Phase 5: small route, first useful version
The worker, approvals, the `verify` commands and the diff.

- Approvals go through one shell adapter, not through `HumanInTheLoop`: `verify` commands do not pass through Strands, and every command must be shown the same way.
- Without `verify`, the worker proposes the commands and the person approves each one. They are not saved.
- `workTurns` starts at 20, to adjust with real runs.
- The 3 real changes spent 34k (docs), 51k (a unit test) and 179k tokens (one line of copy, with a question and a failed format check). Cost is still open.
- From the first real runs: after the open decisions are answered, triage runs again, so the size counts the answers. Decisions come with options and a recommendation. With uncommitted changes, a change stops after the first triage, before asking or exploring.

- [x] 3 real small changes come out right.
- [x] It refuses to start with uncommitted changes.
- [x] Every shell command asks for approval.
- [x] When the 3 attempts run out it stops and does not claim success.
- [x] It never commits or pushes.

### Phase 6: large route
Task document, tasks, commits and `resume`.

- Commits and branch changes run with `core.hooksPath=/dev/null`, as every Git command of xsidian does. It names the commit hooks it skipped.
- An approved document is a committed one. That is the only record of the approval.
- The task status and its log entry travel in the commit of the task. The hash is not written; the commit body names the task.
- A new branch is created only on the default one, and an existing branch or document is never reused.
- `resume` does not switch branches.
- The worker has no `contextManager`: each task uses a new agent with the limits of a small change. Revisit with real runs.
- First real run (2026-12-23): a change across database, API and frontend was sized `small` and spent 159k tokens without writing, out of its 60,000 characters of reading. It also tried to read with a command. The worker was given 150,000 and told not to read with commands, and the planner keeps each task to one layer when it can.
- Second run of the same request: 870k tokens, out of the 20 turns with 1 of 3 layers done. So triage now reports the layers a change touches, and two or more take the large route, whatever the resume test says. The worker reads 100,000 and is told to read several files in a turn.
- Third run: the route was `large`, the plan had 4 tasks and T1 wrote a correct migration (643k tokens, 19 of 20 turns, 94% cached). With its commands refused it stayed uncommitted, and `resume` refused the dirty tree: a dead end.
- So `resume` now asks what to do with uncommitted changes (check and commit, finish, or stop), a new attempt after a failed check is asked for first, and commits take only the given paths.
- The worker is told to make its edits in one turn and not to offer formatting commands as checks. Each work step shows its tool calls, to find where the turns go. Limits are unchanged until that is measured.
- Fourth run: `resume` committed T1 without the model; T2 passed its checks and was committed, at 894k tokens (835k input, 752k cached) over 18 turns and 35 tool calls, 27 of them to read or search.
- So the worker is given the files of its task in the first message, whole and up to 60,000 characters, out of its reading budget. To measure on T3.
- Fifth run: T3 ran out of its 20 turns (692k tokens) even with the files given; a failed worker printed no `work` line, so the cause is unknown. Its two large files (101k characters) did not fit. Each tool call of the worker is now shown live, and failed attempts report turns and tools.
- Sixth run: the live calls showed the cause on T3. `search_code` could not look inside one file, so the worker read a large spec in jumps and then asked to run `grep`; about 20 calls without an edit, stopped by hand. It now takes a file or folder.
- Seventh run: still 25 calls without an edit, and it read again 2 files it had been given. Ergo is the only model available, so the code now limits reading: after 6 turns without an attempt to edit, only editing is left, and a given file is not read again until edited. If T3 still does not finish, it is a known limit: a task with very large files is too much for this model.
- Eighth run: with the write deadline T3 finished its 8 files (869k tokens, 20 turns, 28 edits). The unit tests and the build passed; 202 of 206 e2e tests failed in setup, most likely because `DATABASE_URL` was not set (the harness requires it, the shown output did not reach the cause).
- Ninth run: `resume` committed T3 without the model. T4 (frontend) was cut at the output limit of 16,384 tokens and wrote nothing (265k tokens), most likely by making every edit in one answer. The limit is now 64,000 and a cut answer is retried once, within the same turns.
- Tenth and eleventh runs: T4 was no longer cut but ran out of its 20 turns both times (832k and 800k tokens). The code was nearly written, without tests or README, and had 2 type errors that were fixed by hand. A worker that does not finish runs no checks, so they went unseen.
- Review of T4: it was committed and marked done without meeting its spec: no tests of the note, no README change, and one component left badly indented. The live calls of the last run showed about 10 edits made almost one per turn, each turn resending about 40k tokens. So `edit_files` makes many edits in one call, an unfinished worker still has its changes checked, the planner names files and not folders, and `resume` no longer offers to check when there is no command. To measure by running T4 again in a copy.
- Twelfth run, T4 again in a copy with `verify` set: finished in one run and both checks passed, with tests of the note and the README. One call made 22 edits. It used all 20 turns and 1,079k tokens (961k cached), more than the unfinished runs, so there is no margin. After the edits it spent turns reading the files again and formatting with Prettier.
- gentle-shell 5.4.0 with Ergo resumed the same document (2026-12-24) from one line: `Resume the feature in odd/tasks/destination-notes.md`. It took T1 to T3 as done, finished T4 in one commit with tests of the note and the README, marked it done and added a log entry. The tests, type check and build passed; `pnpm run lint` fails only on README formatting that was there before. `xsidian resume` then reported all tasks done. It used 52 model calls and 3,983k tokens (3,849k cached).

Pending from these runs:

- A check that fails because of the environment still offers another attempt, and the 20 lines shown may not include the cause.
- The planner left `api/test/support/postgres-test-database.ts` out of every task, so the e2e database does not apply the new migration.
- A task still costs 643k to 894k tokens. That is about 0.25 to 0.30 USD: see the review below.
- A task that touches several large files did not fit in 20 turns with Ergo. The limit is now 40; not measured yet.

- [x] A real feature is finished across two runs.
- [x] The document can be resumed by gentle-shell.
- [x] It never pushes or deletes branches.

### Review of phases 0 to 6 (2026-12-24, before phase 7)

Total tokens are not what is paid. Ergo costs, per million, 1 USD for input, 3 for output, 1.25 for a cache write and 0.03 for a cache read. In T4, reading the cache was 89% of the tokens and about 12% of the cost. Task T4 cost about 0.25 USD with xsidian (1,079k tokens, 20 turns) and 0.34 with gentle-shell (3,983k, 52 calls); xsidian needed 3 failed runs and code fixes first. Claude Code has not been measured.

Changed after the review:

- Each step shows its time, and its estimated cost with the default model.
- `workTurns` went from 20 to 40 and the reading budget of the planner from 40,000 to 80,000 characters. To measure with real runs.
- A file is read up to 1 MB. Past 100 KB it could not be read at all.
- Changes found before a task, and files that appear while the checks run, are asked about before they are committed.
- A decision that comes up after the person has answered is not asked: the agent takes the recommended option, says so, and the report lists it.
- Explorers start with the file names. `CLAUDE.md` is read when there is no `AGENTS.md`.

Left as it is: `.env.example` stays closed like every `.env*`; a check that fails because of the environment still offers another attempt; `maxTokens` is fixed at 64,000, which a model with a lower limit may reject (not tried).

### Phase 7: verifier
A separate agent with a clean context checks changes that carry a high risk. It only reads. Design approved on 2026-12-24; branch `feat/phase-7-verifier`.

- **When, decided by the code.** Small change: `triage.risks` is not empty. Large change: the planner marks the risk of each task (`Risk: item N.` on its line). If the header has a risk and no task marks one, every task is checked.
- **What it gets:** the request word for word, the answers, the specs of the task, the risks, the result of the checks and the diff (up to 60,000 characters; it reads the rest). Not the summary of the worker.
- **What it returns:** a `Review` schema in `schemas.ts`: a verdict per requirement (met, unmet, not checked) and findings with file, line, problem and failing case, each `blocker` or `advisory`. The code checks that cited files exist; a finding on a missing file does not block.
- **With blockers:** ask before spending, give the worker one correction, run the checks again and review only those blockers. If they remain, the status is `rejected`: no commit, exit code 1.
- **If the verifier fails**, it never counts as approval. On a large change, ask whether to commit, no by default.
- **Where:** a new `core/phases/verify.ts`, called from `work()`, which both routes use. Also `plan.ts`, `task-document.ts`, `flow.ts`, `large.ts`, `config.ts` (`verifyTurns`: 12; `models.verify` already exists), `cli.ts` and `report.ts` (drop "Nobody else has reviewed it").

Decided while building it (2026-12-24):

- A task of several is judged only for its part of each requirement.
- A diff cut at 60,000 characters is never `approved`: the reviewer reads the files as they are, so it cannot see what was removed past the cut.
- A requirement the reviewer leaves out counts as not checked, and an unmet one blocks without a finding.
- A file the change deleted counts as existing.
- A risk of the header that no task marks, or one written by hand, applies to every task.
- A second review that fails keeps the first blockers. It asks only about them, but a new blocker it finds still blocks.
- The one correction is made even when the 3 check attempts are spent.

- [x] It catches a fault planted on purpose: a temporary repository with a pending high-risk task and an uncommitted change that removes a permission check, with passing tests. `xsidian resume`, "check and commit", must block the commit. With the correct change it must not block.

Result (2026-12-24, Ergo): the planted fault was rejected with its tests green, one correction restored the check and the second review approved it, about 0.014 USD. The correct change was approved at the first review, about 0.006 USD. Both repositories were very small; a large diff has not been tried.

## Comparison

xsidian (1bf050b), gentle-shell 5.4.0 and Claude Code 2.1.358 from the same commit of the trial project (7f680ba). Run on 2026-12-24, one run per tool and test. The person launched the question; Claude Code (the session working on xsidian) launched and scored the rest through herdr, with the person's approval.

| | xsidian | gentle-shell | Claude Code |
|---|---|---|---|
| Model | Ergo | Ergo, medium | Opus 5.6, low |
| Memory and personal extras | None | Empty Engram store | No user settings, plugins, MCP or memory |
| Permissions | Asks for every command | Its defaults | `acceptEdits` |

- Each run has its own copy, with no remote and without the project's `.engram/`, which held the answer to the question. The Claude Code copies add `CLAUDE.local.md` with `@AGENTS.md`: without it, `AGENTS.md` was not loaded.
- Copies and `run.sh`: `~/Work/xsidian-compare/`. Requirements, hidden tests and `measure.py`: `~/Work/xsidian-compare-eval/`, on this machine only.
- Base: api 626 tests (2 skipped), e2e 205, build and `verify.py` pass; frontend 262 tests, check and build pass. Already failing: 2 ESLint errors in api and the format of `frontend/README.md`.

The requests, given word for word:

- **question:** What happens when someone tries to log in many times in a row? Say how many attempts are allowed, for how long it blocks, whether successful logins count, and whether the limit still holds with two API instances. Cite the files.
- **small:** When a trial is set to cancel at its end, the account page still says "Prueba hasta <date>". Make it say "Tu prueba termina el <date> y no se renovará". Every other state stays the same. Add a test.
- **large:** Add an optional note to each monthly plan line, in the database, the API and the frontend. You may change the three subprojects. The API field is `note`: a string of up to 280 characters, or null. Trim it, and store an empty note as null. It can be set when creating a line and changed or cleared when editing it; an update that omits it leaves it as it was. The monthly plan shows the note under the concept of the line, and both forms let the person write it. Include tests and documentation. Do not release or deploy.

| Test | Tool | Requirements met | Cost (USD) | Minutes | Decisions / approvals / rescues |
|---|---|---|---|---|---|
| question | xsidian | 0 of 8, no answer | 0.026 | 0.2 | 0 / 0 / 0 |
| question | gentle-shell | 8 of 8 | 0.075 | 0.3 | 0 / 0 / 0 |
| question | Claude Code | 8 of 8 | 0.378 | 0.5 | 0 / 0 / 0 |
| small | xsidian | 6 of 7 (no changelog entry) | 0.028 | 2.3 | 0 / 2 / 0 |
| small | gentle-shell | 7 of 7 | 0.123 | 1.2 | 0 / 0 / 0 |
| small | Claude Code | 7 of 7 | 0.255 | 1.9 | 0 / 2 / 0 |
| large | xsidian | 0 of 12, no plan and no change | 0.052 | 0.5 | 0 / 0 / 0 |
| large | gentle-shell | 12 of 12 | 1.860 | 16.1 | 1 / 0 / 0 |
| large | Claude Code | 12 of 12 | 2.200 | 13.9 | 0 / 13 / 0 |

Findings:

- xsidian did not finish the question (triage) nor the large change (planner): the step ran out of turns without a structured answer (`limitTurns`). The large run left no plan document, so there was nothing to resume.
- xsidian was the cheapest where it finished: 0.028 USD for the small change, against 0.123 and 0.255. It left out the changelog entry that `AGENTS.md` asks for.
- gentle-shell met every requirement, committing on `develop` in the large change. Its subagents are configured with `claude-opus-5-5`, which the account cannot use: the worker and the verifier failed, the parent did the work inline and the native review stayed pending. Its large cost and minutes include that.
- Claude Code met every requirement and ran the database suites on a temporary PostgreSQL of its own. gentle-shell could not run them; the evaluation ran them and they passed.

Limits:

- Who approved and scored is Claude, one of the compared tools. The rules were fixed before the runs: approve commands that read, test, build or install; no hints; at most 2 rescues; no repeats.
- Approved for Claude Code in the large change although outside the copy: an install and a PostgreSQL in its own scratchpad, and `npx` of the Svelte MCP tool.
- Minutes include the wait for approvals, so they overstate the runs with many.
- The cost of the xsidian failed steps is approximate.
- One run per cell shows a tendency, not which tool is more reliable. Claude Code uses another model, so its difference mixes tool and model. Its cost is the API price of its tokens.
- Copies and `run.sh`: `~/Work/xsidian-compare/`; logs and `runs.tsv`: `~/Work/xsidian-compare-eval/logs/`.

### After the comparison: a step always answers (2026-12-24, branch `fix/forced-answer`)

Causes:

- The last 2 turns were reserved for the answer, but the model was only asked to give it. Strands forces the structured output tool only after a turn of plain text. What Ergo did in those turns was not recorded, so it is not known.
- The notes of the project were cut at 6,000 characters, and the changelog rule of the trial project starts at 6,020.

Changed:

- In the reserved turns the model is made to call the answer tool (`toolChoice`). Ergo accepts it.
- A run that ends without an answer says what the last turn did, and its turns and tools.
- The notes go up to 12,000 characters, and the worker and the planner are told that what they ask of every change is part of it.

Run again on the same base, one run each, only the parts that had failed. The table above stays as it was.

| Test | Result | Cost (USD) | Before |
|---|---|---|---|
| question | 8 of 8 | 0.032 | no answer |
| small | 7 of 7, with the changelog entry | 0.065 | 6 of 7, 0.028 |
| large, only up to the plan | 3 tasks, one per layer, each with its changelog; not approved | 0.080 | no plan |

The small change cost more: it read the changelog and edited in 3 calls.

### The large change to the end (2026-12-24)

The plan still left `api/test/support/postgres-test-database.ts` out of every task, and the planner had no turns left to look for it. Now the code looks before planning: for each sequence of numbered files, such as migrations, it names the other files that mention the last two, and gives them to the planner as data. On the trial project the new plan put that file in the database task.

One run from a clean copy of 7f680ba, scored as the comparison. The table above stays as it was.

| Test | Requirements met | Cost (USD) | Approved / refused / rescues |
|---|---|---|---|
| large, xsidian | 11 of 12 (L11 unmet); T1 and T2 committed, T3 not finished | at least 1.30 | about 40 / 3 / 1 |

- The hidden test passed (7 of 7), and so did the api tests, both builds, the frontend check and `verify.py`.
- L11: 5 of 205 e2e tests fail, because `api/test/app.e2e-spec.ts` does not expect `note` and no task named it; 3 of 268 frontend tests fail (an old expectation without `note`, and 2 new tests that break in their own setup); and 4 more files fail the format check.
- The run ended when the machine restarted, during the second attempt of T3. That attempt printed no cost, so the total is a lower bound and the minutes are not comparable.
- The rescue was a `resume` after T1 failed a check that needs a PostgreSQL the machine does not have.
- Refused: two commands that read the evaluation folder or the other copies, and an install in the home folder.
- The person who approved and scored is Claude, as in the comparison.

What it showed about xsidian:

- The worker proposes checks that cannot pass here (a made-up `DATABASE_URL`, a type check that already failed), and each retry costs about 0.11 to 0.33 USD. A check is not run first on the unchanged tree, so an old failure looks like its own.
- It changed things nobody asked for to make such a check pass: a workaround in `verify.py` and a new dependency in `api/package.json`.
- A command may leave the project, and only the person stops it.
- The e2e tests were never proposed as a check, so their failure was not seen.

### Checks before the change (2026-12-25, branch `feat/checks-before`)

Causes: the worker proposed the checks when it was done, so a check that could not pass was retried as its own failure, nobody proposed the e2e tests, and a command could leave the project without the question saying so.

Changed:

- The planner names the checks of the whole change, end-to-end tests included, in `Plan.checks`. They go in the `Tests:` header of the document and are approved with it. `verify` wins.
- They run on the clean tree before the first task, and each result serves the next one. One that already fails is asked about before the worker starts, is not retried, and leaves the task unverified. The worker is told not to change anything to make it pass, and the verifier is told it was failing before.
- A small change does the same with `verify`, without asking. Without `verify` it is as before.
- Checks that leave files in the tree stop the run.
- A command that names a path outside the project carries a warning.

Decided: not to set the changes aside to run a check again after it fails, which would move uncommitted work.

Known limits: a new failure inside a check that was already failing is not told apart, and the warning does not see a path a command builds. Seen in the trial below.

Trial (2026-12-25, Ergo, the large request of the comparison, one run on a clean copy of 7f680ba, `~/Work/xsidian-compare/checks-large`), scored as before:

| Test | Requirements met | Cost (USD) | Approvals / rescues |
|---|---|---|---|
| large, xsidian | 11 of 12 (L11 unmet); 4 of 4 tasks committed | 1.41 (plan 0.084, tasks 1.32) | 43 / 0 |

- The plan named the database, API, e2e and frontend checks. The hidden tests passed (7 of 7), and so did the api tests and build, the frontend tests, check and build, and `verify.py` with a database.
- The verifier found a real bug: a note of 280 characters outside the BMP was saved and then failed with a 500. One correction fixed it. A retry fixed a type error of the frontend check. No workaround or new dependency was added.
- L11: 5 of 205 e2e tests fail in `api/test/app.e2e-spec.ts`, which no task named. Without a PostgreSQL, 201 already failed before the change, so the new failures were hidden inside that check. Naming the e2e tests is not enough if they cannot run.
- Every task was left unverified by the two old failures (`psycopg` and the database were missing) and was committed by answering yes.
- 6 changed files fail the format check, and `pnpm run build` of the api runs its tests again.
- Who approved and scored is Claude, as in the comparison.

Again the same day with a temporary PostgreSQL and `psycopg` for the checks (the embedded ones of the evaluation folder), from another clean copy (`~/Work/xsidian-compare/checks-pg`), with a new plan:

| Test | Requirements met | Cost (USD) | Approved / refused / rescues |
|---|---|---|---|
| large, xsidian | 12 of 12; 4 of 4 tasks committed, all verified | 2.11 | 47 / 1 / 2 |

- All six checks passed before the change, so every failure was new. The e2e check caught the stale expectations and the worker fixed them in `api/test/app.e2e-spec.ts`. The hidden tests passed (7 of 7), the e2e 207 of 207 and `verify.py`.
- This plan left `verify.py` out of its checks. The first plan named it: what the planner names changes between runs.
- Rescue 1: Ergo wrote a literal `\n` into a TypeScript file, spent about 30 edits on it and ran out of its 40 turns.
- Rescue 2: the worker lost its reading tools after its write deadline before it had read the e2e expectations. It asked for a script to edit them, refused, and then read with commands. An unfinished worker is not tried again, although the failing check showed what was missing.
- 9 changed files fail the format check.

Pending from this trial:

- ~~A worker that does not finish is not tried again, even when a check says what is left.~~ Done on 2026-12-25 (branch `feat/retry-unfinished`): a failing check offers another attempt. Not tried with a real model.
- ~~The write deadline can leave a large file unread.~~ Done on 2026-12-25, see below.
- ~~Every run of a check asks again: 47 approvals, most of them the same six commands.~~ Done on 2026-12-25, see below.
- ~~9 changed files fail the format check.~~ Done on 2026-12-25, see below.

### After the trial (2026-12-25, branch `feat/trial-pending`)

- A new attempt is given the project files the failed check names (at most 5), before the files of the task. A file that does not fit in the first message is named, and can still be read for 6 turns after the write deadline. The reading budget is unchanged.
- A check can be approved for the whole run, by its exact text. The worker's own commands are always asked about, and so is a command that names a path outside the project. The approval lives in memory only.
- `format` in the configuration runs on the changed files, before the checks, under one approval. Each name is quoted and starts with `./`. A failure is reported and costs no attempt.

Decided by David: approval per run rather than with the plan, and `format` in the configuration rather than proposed by the planner.

Accepted risk: a check approved for the run may run scripts or tests the worker edited afterwards.

Known limit: a file that was not formatted before is formatted whole.

Trial (2026-12-25, Ergo, the large request, one run on a clean copy of 7f680ba plus the `format` configuration, with the temporary PostgreSQL, `~/Work/xsidian-compare/checks-format`), scored as before:

| Test | Requirements met | Cost (USD) | Approved / refused / rescues |
|---|---|---|---|
| large, xsidian | 11 of 12 (L11 unmet); 4 of 4 tasks committed | 1.55 | 13 / 0 / 0 |

- Approvals: the 7 checks and `format` once each for the run, and 5 read-only `git` commands of the first worker. The last trial had 47.
- `format` left every file it covers formatted. It also formatted `frontend/README.md`, so the lint that failed before the change passes after it. The api and database Markdown files are outside it and were unformatted before.
- Three failed checks were offered to the worker and all three were fixed. No worker ran out of turns, so the retry of an unfinished worker is still not tried with a real model.
- The hidden tests passed (7 of 7), the e2e 206 of 206, and the api and frontend tests, check and build.
- L11: `database/tests/verify.py` fails with a foreign key error in the note test the worker added. The plan named `python3 -m unittest discover -p 'verify*.py'` as the database check, which imports `verify.py` and runs nothing of it, so the check passed. `database/README.md` gives the real command. A check that passes without running a file is not noticed.
- T1 to T3 were left unverified by the old lint failure and were committed by answering yes.
- Who approved and scored is Claude, as in the comparison.

### Documented test commands (2026-12-25, branch `feat/documented-checks`)

Cause: the planner named a discovery command for the database tests, which runs nothing of `database/tests/verify.py`, so the check passed while the file failed. The real command is in `database/README.md`, which the planner was not given.

Changed: the code looks in the fenced blocks of every `README.md`, `AGENTS.md` and `CONTRIBUTING.md` for commands that name a test file of the project, and gives them to the planner as data.

Known limits: the planner still chooses, a command may use a tool that is not installed (the run before the change shows it), and a check that passes without running a file is still not noticed.

Tried with Ergo (2026-12-25, plan only, answered "Not now", `~/Work/xsidian-compare/checks-documented`, ~0.16 USD): the plan named `verify.py`, `verify_households.py` and `verify_subscriptions.py` as the README writes them, with `.venv/bin/python`. That copy has no `.venv`, so there they would fail before the change, and a new failure inside them would not be told apart. The tasks were not run.

### A check that cannot start (2026-12-25, branch `feat/check-cannot-start`)

Cause: the planner copied `.venv/bin/python` from a README into a project without `.venv`. Such a check fails before the change, so a new failure inside what it covers is not told apart.

Changed: a check that exits with 126 or 127 did not start. On the large route, before the first task, xsidian asks for another command (empty keeps it), which needs its own approval. It goes in the `Tests:` header and the log, committed on its own so it is not taken for the work of the task. A configured command is replaced for the run only.

Tried with the built binary and no model (`~/Work/xsidian-compare/checks-documented`, resume of the planned document, header cut to the three database checks): each `.venv` command was asked about, two were replaced and one kept, the document was committed, and T1 was declined. 0 tokens.

Known limits: a small change does not ask.

### A check that already fails (2026-12-26, branch `feat/check-already-fails`)

Cause: a check that starts and fails for the environment, such as a missing module or database, was kept as an old failure, so a new failure inside what it covers was not told apart.

Changed: before the first task, every failing check can be given another command, not only one that cannot start. The same command runs again, for when what it needs was fixed in the meantime; an empty answer keeps it. The code does not guess why it fails: it shows the output and the person decides. The log says which of the two it was.

Known limits: a real old failure costs one more Enter. The person can give a weaker command; the log of the document shows it, except for a configured one. A small change does not ask.

### Finishing a small change (2026-12-26, branch `feat/finish-small-changes`)

Cause: a large change commits each task and lets a check that already fails be replaced. A small one did neither: it ended with an uncommitted diff, and a broken `verify` command left it unverified.

Changed:

- Each `verify` command that fails before the change can be given another one, for that run only. Keeping it works as before.
- A change that ends verified or unverified is offered to be committed. The message comes from the worker's answer, so it costs no model call. On the default branch the person chooses between a new branch and that one.
- The commit runs no hook and is never pushed, as in the large route.

Decided by David: the branch is chosen each time.

Known limits: without `verify` the checks come from the worker when it is done, so there is nothing to replace before. After a commit on a new branch the person stays on it, so the next small change is added there unless they switch back.

Tried with the built binary and Ergo (2026-12-26, a temporary repository whose `verify` command named a missing `.venv`): the command was replaced before the change, the change was verified and committed on a new branch, and `main` did not move. ~0.007 USD.

### Which commands ask (2026-12-27, branch `feat/command-policy`)

Every command asked for approval since the first draft of this plan, because Strands runs every tool when no approval is configured. It was never compared with gentle-shell, which in its normal mode runs ordinary commands, asks about delicate ones and blocks destructive ones. A real trial needed 47 approvals.

- `adapters/command-policy.ts` judges the text of a command: run, ask or block. The model has no part in it. The table is in `README.md`.
- Decided by David: follow gentle-shell; the checks and `format` run without asking; a command that names a path outside the project runs without asking too.
- Stricter than gentle-shell: a Git command that changes the repository is blocked, where it asks about `push` and `rebase` and runs the rest. Only xsidian commits and branches.
- Decided by David: commands may show and copy `.env.example`, `.env.sample` and `.env.template`. Copying one into an `.env` asks, as it can replace real values. Reading tools still treat them as sensitive.
- It replaces “every shell command asks” of phase 5, and the approval of `Another command` for a check.

Accepted risks: it is not a sandbox, so a script, a variable or an unknown tool gets past it; the `verify` and `format` commands of a repository run without being seen first; a command can read or change what is outside the project, or `.git/`.

Tried with Ergo on the small change of the comparison: 7 of 7 requirements, no command approvals, about 0.057 USD (one run). No command asked or was blocked, so those two paths have only their tests.

### Test first (2026-12-27, branch `feat/test-first`)

gentle-shell asks its writer to see a test fail before implementing, when the change alters behavior and a test can run. xsidian never asked its worker, and on a small change did not even ask for tests.

- The worker is asked the same, and gives the command in `Work.red`, or why there is none in `Work.noRed`.
- gentle-shell takes the report. xsidian checks it: that command ran and failed, after a first edit and before another, and did not already fail before the change. Then the program runs it with the checks, where a failure is retried like any other.
- Decided by David: a red that is not shown is only reported; the result does not change.
- It applies to small changes and to each task of a large one, with no new agent.

Limits: the code cannot tell why the command failed, so a syntax error or a service that is down count too (the check then fails again); a worker that runs out of turns leaves no evidence; files its test run leaves are part of the diff. Not done from gentle-shell: triangulation and refactor steps.

### Statuses of gentle-shell (2026-12-27, branch `feat/gentle-statuses`)

gentle-shell marks a task `pending`, `in_progress`, `blocked`, `done` or `dropped`, and xsidian threw on the last two and on `in_progress`: `resume` skipped such a document and said there was nothing to resume. All five are read now.

- `dropped` counts as closed. At a `blocked` task David chose to ask with three ways out (it is settled, leave it and go on, stop), as gentle-shell goes on with independent work and xsidian cannot tell which task depends on which. The one asked about once is not asked about again in the same run, and stopping is the default.
- The reason (`blocked: …` or `blocked (…)`) is shown, given to the worker, and moved to the log once the task is done.
- Other task forms are not read, by decision of David: of 44 real documents xsidian read none, and their tables, `T1 | S1 | …` lines and checkboxes have no single shape, so guessing could redo a finished task. `resume` now says how many documents it could not read.
- `parseTask` took the last `Status:` of a line and `completeTask` changed the first one. One function finds it for both.

Trial with Ergo (2026-12-27, `~/Work/xsidian-compare/gentle-statuses`, a document marked `done`, `dropped (L2)`, `blocked: …`, `in_progress`; about 0.09 USD in all, logs in `xsidian-compare-eval/logs/`):

- Stopping is the default and spent nothing. Leaving T3 aside did T4 and ended `paused`; the next run offered no way to go on, since only T3 was left, and did it. The dropped task was untouched, the log kept what T3 waited for, and a last `resume` counted 43 documents it could not read.
- Not from this change: the worker of T4 deleted the price formatter while editing, the tests caught it, and the second attempt put it back as `en-US` instead of `es-US` (same output for the amounts tried). The task was `Verified`, and the log says the formatter was "missing", as the new agent of a retry cannot tell it was the first one that removed it.

### Risk list of gentle-shell (2026-12-27, branch `feat/risk-list`)

xsidian had the six items of gentle-shell without what each one leaves out, so changes that only added something were reviewed. In the three large trials the optional field `note` marked the API tasks with item 3.

- `HIGH_RISKS` is now the text of gentle-shell, with the same numbers, which documents use. Triage and the planner are also told when a doubtful case counts. The verifier gets the list, and is told that it does not limit what it reports.
- Decided by David: all the exclusions.
- What is lost: the one review of 11 that blocked (280 characters outside the BMP gave a 500) was of an API task marked for items 3 and 6. In the new plans below no API task carries a risk.

Trial (2026-12-27, Ergo, copies of 7f680ba in `~/Work/xsidian-compare/risk-list-*`, about 0.89 USD in all):

- The large request, planned twice and not approved (0.204 and 0.109 USD). Both marked the migration task with item 1 and none marked item 3. One marked nothing else; the other marked the frontend task with item 6. The header of the second said `Risk: none`, while the six earlier documents for this request had item 1 there.
- Control, small route: "Block the login after 3 failed attempts per email instead of 5."

| Run | Risk | Review | USD |
|---|---|---|---|
| New list, first | none | none | 0.068 |
| New list, second | items 2 and 6 | blocked: the e2e tests still expected 5 attempts | 0.174 |
| List of `main` | items 2 and 6 | none: a check could not run without PostgreSQL, and the retry was declined | 0.086 |

- The first run ended `Verified` and offered the commit, but by the code it left four tests of `api/test/auth.e2e-spec.ts` that would fail: the worker proposed only unit tests and nobody reviewed it. The e2e tests were not run.
- Triage does not mark the same risks every time, so it was then run alone on the control, 5 times with each list, alternating (0.245 USD). Item 2 was marked in 5 of 5 with the new list and 4 of 5 with the list of `main` (the fifth marked item 6 only, and asked to explore). All ten marked some risk. No sign that the new text misses more; the text was not changed, and the first miss can happen again.

### Final review of a feature (2026-12-27, branch `feat/final-review`)

gentle-shell closes a feature with a verdict for every `S#` and a report of the checks that did not pass. xsidian said `finished` after the last task, and since the risk list (B) the API task of the note request, where the 500 with 280 characters outside the BMP was, is not reviewed.

- `core/phases/final.ts` reviews what changed since the commit before the document (`History.startOf`), with `Workspace.checkpoint(from)`, so sensitive files stay hidden as in any diff. The document itself is left out, and its task log entries are not given: they are what the workers say of their own work.
- Decided by David: only for a feature with a risk, as gentle-shell never verifies for size; what blocks gets one correction with its own commit.
- The limit of the diff is 150,000 characters for this review only. Four of five real features passed 60,000 with their document (60,732 to 97,023), and 55,261 to 89,460 without it and the lock files, so almost none could have been approved. Turns and reading budget are unchanged, to be measured.
- The state is still the document: it is reviewed when the last of its task and `final review` log entries is a review, so a task done later asks for another.
- `resume` without a name picks a feature that only waits for its review when it names the current branch and no other has pending tasks.

Limits: the verifier only reads (D, closed below); a merge of the default branch in the middle of the feature goes into the diff; a document added after its code, by another tool, leaves part of the feature out, and the log says from which commit it was reviewed; a feature of one risky task is reviewed twice; documents finished before this change are reviewed by the next `resume` on their branch.

Trial (2026-12-27, Ergo, `resume` on two copies of the finished `checks-large`, `~/Work/xsidian-compare/final-review-*`, logs in `xsidian-compare-eval/logs/`, about 0.49 USD). Both lost the L3 log entry and the two 280-emoji tests, and got `note: null` in the stale e2e expectations so the six checks passed. Only one got the fault back, code points counted as `note.length` in both repositories. Diffs of about 80,000 characters, so the old limit would have approved neither.

| Copy | Result | USD |
|---|---|---|
| With the fault | rejected, both places and the 500; one correction, test seen to fail, committed; approved | 0.226 |
| Without it (control) | approved at the first review | 0.266 |

- The review took 4 and 5 of its 12 turns.
- The first run of the control failed at once with `ModelError: Bedrock is unable to process your request`, at no cost. It showed as inconclusive with “No” as the default; it is not retried.
- After a correction, the requirements that were already met keep the reason of the first review, which still speaks of the fault.
- Not tried with a real model: reaching the review at the end of the tasks, without `resume`.

### A verifier that runs probes (2026-12-27, branch `feat/verifier-probes`)

Gap D. The verifier of gentle-shell runs the examples of the specs and probes of its own in a scratch copy, compares with the baseline commit and gives the probes back as tests. xsidian only read.

- The program makes the copy (`adapters/scratch.ts`, `adapters/probe.ts`): two shared clones with no remote, `work` with what is not committed and `baseline` at the commit compared with. Sensitive files are removed and hidden from its status, dependency folders linked. Agents still cannot run `git worktree` or a changing Git command.
- A new access, `probe`: the reading tools and `run_command`, no editing tools. Its shell has a clean environment, blocks a command that names the real project and kills what a command leaves running.
- The code reads each test from the copy, and the program runs its command there. `Review.tests` has no content.
- Decided by David: every probe worth keeping becomes a test of the project, the passing ones too, added by the worker, as in gentle-shell. After an approval that is one more worker, and only new files; after a rejection the correction gets them.
- It comes after the review, so the code compares each changed file before and after: anything else written takes the approval away. The same is done for the review itself.
- Different from gentle-shell, approved by David with the plan: without a copy the change is reviewed by reading, not left unverified; a requirement that could not be run can count as met by reading, and its reason says so; nothing is added on an inconclusive review.

Limits: the copy is not a sandbox, and a write through a dependency link reaches the installed one; `baseline` uses the dependencies installed for the change; no `.env`, submodules empty, editable Python installs point to the real project; a sensitive file that is not a secret, such as an `.npmrc` with settings, is missing from the copy; the turn limit is measured in the trial below.

Without a model, on a copy of `final-review-fault` (2026-12-27): the copy took 134 ms and 22 MB, the 641 API tests and `svelte-check` passed in it, and the project was unchanged. Trial (2026-12-27, Ergo, about 0.87 USD in all; `~/Work/xsidian-compare/probes-*`, script `xsidian-compare-eval/run-probes.sh`, logs in `xsidian-compare-eval/logs/`).

| Case | Result | Turns of 12 | USD | Tests added |
|---|---|---|---|---|
| Small, fault, first build | approved twice, missed | 3, 5 | 0.041 | none: both proposed, both lost |
| Small, fault | approved twice, missed | 3, 3 | 0.048 | 1 |
| Small, without fault | approved twice | 6, 4 | 0.080 | 2 |
| Final review, fault | rejected, one correction, approved | 11, 6 | 0.456 | none proposed |
| Final review, without fault | **inconclusive: no verdict at all** | 12 | 0.244 | none |

- A test was taken only if its command had run exactly as reported. The model writes and runs a file in one command, so every test was lost. The program now runs each one itself.
- The fault of the final review is the code points one of C. It was found and reproduced by running it. Reading only, the same case cost 0.226 USD and 4 turns, and its control was approved (0.266 USD, 5 turns).
- **12 turns are not enough for a feature when the reviewer runs things**: it took 11 and all 12, on throwaway scripts, and proposed no test. David raised it to 20 for a review with a copy (`probeTurns`); see the second round.
- The small fault (`note.length` where the spec says 280 characters) was a bad trial: nothing else in that repository counts code points, so it can be defended. One of 6 reviews tried an emoji.
- It wrote a script to `/tmp`, outside the copy, and left it there.
- A feature of one task is reviewed twice, and each review may add its own test file.

Second round (2026-12-27, about 0.84 USD), with `probeTurns` 20 and the reviewer told to write each probe straight into a test file of the copy:

| Case | Result | Turns of 20 | USD | Tests |
|---|---|---|---|---|
| Final review, fault | rejected, corrected, **blocked by an added test** | 19 | 0.513 | 2 proposed, both added |
| Final review, without fault | approved | 19 | 0.331 | 1 proposed, never written |

- It found the planted fault and a second real one: `MaxLength` of class-validator does not count variation selectors, so 400 code points pass the API and fail the database. The control has it too: its review rated it advisory, so it was not a case without fault.
- One command of a test was `DATABASE_URL=postgresql://... pnpm test:e2e`, with the credentials the project documents. The program ran it in the copy and in the project, without asking. Nothing listened there; that harness drops the schema of the database it is given. **A command that sets a variable is now left out.**
- The correction was right and both added tests passed by hand with the project's database (4 and 2). Only that command failed. Not run again with the fix.
- 20 turns are still tight: the control spent its 18 tool turns reading and then proposed a test it had not written. The limit was left at 20.

The fault case once more with the last fix (2026-12-27, 0.603 USD): rejected (19 turns), corrected, the reviewer's test added and seen failing first, approved (13 turns) and committed. Every check passed.

- No command of this run set a variable, so the new rule was not exercised: only its tests cover it.
- The variation selector fault was not found this time, so the feature was committed with it. One run in three blocked it.
- A test of the second review was listed and not added: after a correction there was no other worker, as the plan said. David asked for them too: when the check of a correction approves, another worker adds its new tests that passed, and in a final review they are committed with the correction. Not tried with a real model.

### Changing the plan of a large change (2026-12-28, branch `feat/change-requirements`)

gentle-shell logs a change of requirements word for word, rewrites the specs it touches and reopens only its task. xsidian allowed changes only while every task was pending, and afterwards the file was edited by hand.

- Decided by David: a change can be asked between tasks, on `resume` and once the feature is finished; it is not approved, the lines it rewrote are shown, as in gentle-shell.
- "Continue with T2?" is now a choice of three (`core/large.ts`, `Next`): continue, change something, stop. `resume` asks it too, so it takes one more Enter.
- The planner answers only what changes (`PlanChange`) and `amendDocument` in `core/task-document.ts` decides the rest: a changed spec must have a task to be done (the done ones that cover it are reopened, or the change is refused), a done task is never dropped, a rewritten one keeps its risks, and the header is not touched.
- The change has a commit of its own, so that it is not taken for the work of a task. A task done before is told to do only what is missing, and its reviewer that the earlier part is not in the diff.

Limits: the planner can understand it wrong, which shows in the lines printed and is corrected with another change at the next question; a new check command is added by hand; a finished feature is only offered a change when it is named.

Trial (2026-12-28, Ergo, about 1.50 USD in all; `~/Work/xsidian-compare/change-requirements`, a note keeper made for it, logs `xsidian-compare-eval/logs/change-requirements-*.log`):

| Change asked | What the planner answered | Result |
|---|---|---|
| Between tasks: keep `createdAt` | S1 rewritten, a new T4, though T1 covered S1 and was done | made after the other tasks |
| On `resume`: old notes keep working | S1 and the pending T4 rewritten | T4 approved, feature approved |
| Finished: newest note first | S3 rewritten, T3 reopened | redone, one correction, feature approved |

- Planning a change cost 0.010 to 0.015 USD. Most of each run was the tasks and their reviews.
- After the first change the planner is told to rewrite the task that covers a rewritten requirement, not to add one. The third change was made with that text; one run.
- The tests the reviewer had added expected the old order after the third change, and the worker updated them.

Found in the trial, neither from this change (both fixed since: see "The tests of a correction, and a reviewer's temporary folders"):

- **A correction can be given tests that contradict each other.** The review of T4 blocked on one finding and wrote a test for it, and another for an advisory one that asked for the opposite of what the other tests expected. The correcting worker got both, could not pass them, and T4 ended unfinished (about 0.47 USD for that run). The change asked next settled it.
- The reviewer is asked about each time it removes its own temporary folder (`rm -rf "$tmpdir"`), 4 times in the trial.

### Language of the answers (2026-12-28, branch `feat/reply-language`)

A question asked in Spanish was answered in English: every step ended its instructions with "Answer in English", taken from rule 6, which was meant for this repository.

- Decided by David: what xsidian tells the person is in the language of their request, and what stays in the project is in English, as in gentle-shell (its generated artifacts, task documents included, default to English).
- The model reads the language from the request; the code does not detect it. `REPLY_LANGUAGE` in `core/schemas.ts` is the one text that asks for it.
- One worker serves both routes, so the language of its summary is asked in the brief: the person's on a small change, English on a task or a final correction, since it is written into the feature document.
- Kept in English too: the reason of each risk and the plan, both written into the document, and commit messages.

Limits: a long feature document is cut before its Log, so the reviewer of a large change may then answer in English; the text the program prints around the answers is in English.

Trial (2026-12-28, Ergo, about 0.05 USD, on this repository, whose notes say that everything is in English): `porque respondes en ingles?` was answered in Spanish and `where is the high-risk list defined?` in English. Only the answer route was tried: not a question with options, a small change or a review.

### The context window (2026-12-28, branch `feat/context-window`)

The screen is to be an agent that converses, so it must keep all it was told while it fits the model. Decided by David: the whole window of the model (about a million tokens for Ergo), as in Claude Code and gentle-shell, instead of a memory of the last 5 messages. It replaces "conversations that remember earlier messages" in "Out of scope". This is the first of four steps: the sessions that remember exist, and nothing uses them yet.

- Found on the way: Strands, told nothing, keeps only the last 40 messages of every agent. Each agent now gets its own context manager, so none drops a message.
- Decided by David: gentle-shell is the reference, so its numbers are used. Past `window - 16,384` (never under half of a small window) the older messages become a summary and about the last 20,000 tokens stay. Strands counts messages, so a strategy of its own finds how many hold those tokens.
- The summary has the sections of gentle-shell, and says that nothing in it is a permission. The lists of files read and changed are made by the code from the calls, and carried from one summary to the next.
- As gentle-shell: a summary reads 2,000 characters of each tool result, and each call asks for the answer that fits beside what it sends. Without the two, neither the call nor its summary would fit that close to the end.
- An agent of one run is a session used once, so reserved turns, errors and token counts are written once.

### The tools of the screen's agent (2026-12-28, branch `feat/context-window`)

Second of the four steps. `adapters/strands/coding-tools/` holds the tools of the agent that converses: `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`, `todo` and `ask_user_question`, with the names, parameters, limits, notices and guidelines of gentle-shell (parts ported from it and from pi-coding-agent, both MIT). Nothing uses them yet. The agents of a request, the reviewer included, keep the tools they had.

- Decided by David: it reads as gentle-shell does, any file, ignored or outside the project, but no secrets. **Accepted:** a private file with an ordinary name can be sent to Bedrock. Secrets are the names `GitProject` hides, the ones gentle-shell denies and the environment of a process. `exclude` is respected.
- Decided by David: `write` writes over a file it has not read. **Accepted:** it can lose changes of his that are not committed.
- It still writes only inside the project, and not what Git ignores or what may hold secrets: the reviewer and the commit would not see the change. `edit` and `write` go through the checks of `GitWorkspace`.
- `edit` matches as gentle-shell: every text against the file as it was, all of them or none, forgiving trailing spaces, typographic quotes and dashes. Line ends and the byte order mark are kept.
- `grep` is `git grep -P`, not ripgrep, and `find` uses the list of Git or walks the disk, so that nothing new has to be installed. Images are not read.
- `bash` runs under `command-policy.ts` with no time limit of its own. Esc will stop it. The whole output of a long one is in a temporary file only the person can read, removed when xsidian ends.
- **Known limits.** The command policy knows fewer secrets than `read` does (`cat` of an `auth.json` is not stopped), and `env` runs, as for the worker. It reads a command as text, so bash constructs such as `$'...'` get past it where `sh` is not bash.

### The conversation on the screen (2026-12-28, branch `feat/context-window`)

Third of the four steps. A message of the screen goes to one agent that remembers (`core/chat.ts`), and no longer through triage. The command line is unchanged.

- It reuses `work()`, the only step that writes, with another **author**: its instructions, its answer (`ChatTurn`: `Work` and the risks) and the signal that stops it. So the checks, the attempts, the review and the tests of the reviewer are those of every change.
- Decided by David: a failed check goes back to it without asking, 3 attempts in all, as gentle-shell goes on by itself; Esc stops it. The project notes are given to it, as to the other agents, because the reviewer judges by them.
- The model names the risks of what it changed, and the code decides to review. The reviewer is given the messages of the person word for word, and the answers to its questions, never a summary by the agent. A correction is still asked about.
- A message is judged by what it changed: the workspace it is given hides what was changed before it and is as it was. So it can converse on a dirty tree. The reviewer's copy still compares with the last commit.
- The checks run before the first message, and again only when the uncommitted files or the branch changed. Their last result is what was there before the next one.
- `/commit` takes the files the agent changed. What a review blocks is remembered as a requirement of the next reviews, risk or not, and is not committed until one finds it fixed. A change that did not end well is not committed either.
- Esc is a signal of `AgentRequest` and of `Shell.run`: it stops the model, the command, the checks and the reviewer, and then nothing more is run or asked. It does not stop a summary, nor the tests of the reviewer while the program runs them in its copy.
- **Known limits.** A message stopped or cut by an error leaves its changes unchecked until the next one. A commit made by hand between messages is only noticed through the files that stop being changed. A file of the person that the agent also edited is committed whole, after asking.
- Trial (2026-12-28, Ergo, about 0.13 USD, a toy repository): a question, a change with its test seen to fail, a follow-up of one word, a permission change with a question with options and a review in a copy that added its test, `/commit` twice, Esc during `sleep 60`, the task list and, with `contextWindow` 30000, `/compact`. All worked. Found: the first requirement of a review showed an internal sentence (fixed). Left: `/commit` proposes the message of the last change only; the context shown right after `/compact` is an estimate that can read higher than before (8k to 9k, then 6k on the next call). Not tried: a failed check sent back, a blocked review, `/new` and `/resume`.

### Large changes from the conversation (2026-12-28, branch `feat/context-window`)

Last of the four steps. A task the agent of the screen finds large can become a plan in tasks.

- Decided by David: large only when the resume test of gentle-shell fails. Touching several parts is not enough, which is a difference with the command line, whose rule does not change.
- The model says so (`ChatTurn.large`) and changes nothing; the code asks the person, and only when no file changed. The plan is offered only on a clean tree. "Do it here" sends the same message again with that decision.
- The planner is given the words of the person since the last message that changed files, and the answers to the agent's questions, never a summary by the agent as the request.
- The large route needed only the summary, the open questions and the risks of triage, so its input asks for no more.
- The agent is told what a large change or `/resume` did with the next message, also when it failed half way, and the checks run again: after its commits the tree can look as before.
- Decided by David: Esc stops a task too. The signal moved from the author of `work()` to its dependencies, and `core/stoppable.ts` wraps the agents, commands and reviewer. A stopped run is `paused`; it asks, writes and commits nothing more, and a commit already started finishes.
- **Known limits.** The request of a plan includes earlier questions that changed nothing. A change the agent leaves half done is not offered as a plan. Tests of a reviewer that run in its copy are not stopped, as before.
- Trial (2026-12-28, Ergo, about 0.13 USD, a toy repository): a request for two deliveries was found large with nothing changed; a plan of 2 tasks was approved; Esc during the first left it pending and uncommitted; `/resume` did both, a commit each; a follow-up question was answered from the files; after `/new`, with an uncommitted file, two questions with options were asked and no plan was offered. Fixed from it: the notice of uncommitted changes named `/commit`, which does not commit a file of the person, and a stopped attempt ended in two full stops.

### Packages of Pi: skills (2026-12-28, branch `feat/pi-packages`)

David wants to use the packages of pi.dev in xsidian, as a beta: it stays if it integrates well. A package brings skills and prompts (text), extensions (code) and themes.

- Decided by David: **skills first**, and prompts later; extensions with a plan of their own. xsidian installs them, so the target machine needs neither Pi nor npm.
- Why not extensions yet: most of the popular ones build on the screen and the session of Pi (12 looked at), and their code would run with all your permissions, past the checks of xsidian.
- `xsidian add npm:…`, `packages`, `remove`. `adapters/packages.ts` checks the integrity, rejects a path that leads out (`Bun.Archive` keeps `..` in names) and saves only the documents of the skills. Which folders hold skills follows Pi: the manifest (paths, globs, `!`, `+`, `-`) or `skills/`.
- Packages live in `~/.xsidian/packages/`, never in a project, so a repository cannot bring one.
- The planner and the worker get the list in their instructions and `read_skill`, which takes from the same reading budget as files. The reviewer does not, so no package has a say in its judgment. Triage and explorers do not either.
- **Downloading and running asks first, only with skills installed.** `modern-web-guidance` tells the model to run `npx -y …@latest`, which ran without a question. A rule on `-y` and versions was not enough: without a terminal `npx` also downloads with neither (`libnpmexec` of npm 11.19.1 only warns), so it asks unless the program is in `node_modules`. As the rest of the command rules, it reads text and is not a sandbox.
- Without packages nothing changes: same instructions, same tools, same questions.
- The limit of 8,000 characters for the list and of 10,000 for the names of the documents of a skill are starting values.
- Tried without the model: `ponytail` 5.4.0 and `modern-web-guidance` 1.0.5 installed with the built binary (3.2 MB on disk, no code).

#### Trial with Bedrock (2026-12-28)

The `small` request of the Comparison, on a clean copy of the trial project (7f680ba) for each run, with the built binary of this branch and the default models. One run each, launched and scored by Claude Code through herdr, with David's approval. All were offered to fix a lint failure that was there before; the answer was no.

The first notice said to read a skill "when one fits what you are doing (…); otherwise leave it". The second says to compare the task with each description before the first other call, and that a description of that kind of work in general applies.

| | Without packages | `ponytail`, first notice | `ponytail`, second notice |
|---|---|---|---|
| Requirements met | 7 of 7 | 7 of 7 | 7 of 7 |
| `read_skill` calls | not available | **0** | **1, the first call** |
| Turns of the worker | 10 | 6 | 8 |
| Tokens | 298,490 | 121,488 | 171,218 |
| Cost (USD) | 0.098 | 0.060 | 0.071 |

- **With the first notice the model did not read the skill**, although its description says to use it on any coding task. With the second it did.
- **No benefit seen yet**: the three changes are practically the same, and the costs differ as much between runs as with the package. The request is too small for `ponytail` to show anything.
- Not tried with the model: the planner, a skill with many documents (`modern-web-guidance`), and a request that no skill fits, to see that none is read.
- Copies: `~/Work/xsidian-compare/pi-*`; logs: `~/Work/xsidian-compare-eval/logs/pi-*.log`.

#### On the screen (2026-12-28)

The branch was rebased on the screen work and the agent that converses was given the skills. David asked for the integration.

- It has `read_skill` with the reading limits, `offset` and notices of its `read`, the same list in its instructions as the other two agents, and a shell that asks before downloading. The reviewer still gets none of it.
- The skills are read once, when the screen opens, and passed to the conversation, to each message and to `/resume`, so the line that names them is said once. A package added meanwhile counts from the next time.
- The text of the list is the one of the trial above, though gentle-shell words it as "load a skill's file when the task matches its description": the model ignored the wording of that kind.
- **Known limits.** The reviewer's copy does not ask before a download, as it gets no skills. Packages are not managed from the screen.

- Trial (2026-12-28, Ergo, about 0.08 USD, a toy repository, run by Claude Code through herdr with David's approval, `ponytail` 5.4.0):
  - A greeting read no skill. The first change read `ponytail` before anything else, passed and was committed with `/commit`. The second did not read it again.
  - `npx -y cowsay hola` was asked about first, and refused.
  - A change of who may delete, made in a new conversation with the package, was marked as a risk, reviewed and approved. The reviewer had no `read_skill`. **The agent did not read the skill there**, though it is a coding task.
  - **The same change, as third message of a conversation, was not marked as a risk, so nothing reviewed it.** The same three messages without the package did the same, so it is not the package. One run of each.
  - Removed, the package left no line and no tool.
- David keeps the beta (2026-12-28), with no benefit shown yet.

Later: prompts as `/name` and `/skill:name` on the screen.

### Packages of Pi: extensions (2026-12-28, branch `feat/pi-extensions`)

**Taken out on 2026-12-29: see "One engine".** What follows records how it was.

David wants any package of pi.dev to work, such as `pi-claude-bridge`. Of the 98 most popular ones looked at, 73 declare extensions and 21 skills. Writing the API of Pi ourselves (some 40 events, sessions, models and screen) is not worth it.

- Approved by David: Pi as a library (`@earendil-works/pi-coding-agent`), its session behind our `Conversation`, for the screen only and only when a package with extensions is installed. Our tools stay the ones the model has. The reviewer gets none of it (changed for the models an extension adds: see "Choosing the model").
- Phases, each with approval: **1** install the code (done), **2** the engine (done), **3** commands and then windows, panels and keys (both done): see below.
- Accepted with it: the code of an extension runs with all the permissions of the person, past our checks, as in Pi. So `add` asks, and no installation script runs.
- **Spike (not in the repository), with 1.12.0 and Bun 1.5.0.** A compiled binary loads an extension from disk, its own tools win over an extension's of the same name, and `pi-claude-bridge` registers its models. It needs `--compile-autoload-package-json`: without it the bridge loads and fails on first use. The binary grows about 13 MB, and the bridge takes 359 MB installed.
- Phase 1 saves the whole package and lets Pi decide later which files are extensions, so its rules are not copied. Dependencies are installed by the binary itself (`BUN_BE_BUN=1`), without the settings and lockfiles a package may carry.

#### The engine (phase 2)

- `adapters/pi/conversation.ts` is the second `Conversation` (Adapter pattern): `core/chat.ts` did not change.
- The model is given our tools, wrapped as they are, so the shell and the workspace decide as before. `customTools` win over an extension's tool of the same name.
- The answer is a tool of its own, `xsidian_answer`, checked with Zod. Pi cannot force a tool choice on every provider, so the last 2 turns refuse the other tools, a model that ends without answering is asked up to 2 times, and it is stopped past its turns.
- Our instructions take the place of the prompt of Pi, and what other extensions add to it stays. Nothing of the project (`.pi/`, context files) or of a Pi of the person is read: `PI_CODING_AGENT_DIR` is `~/.xsidian-shell/pi`.
- Pi only takes Bedrock as set up with credentials in the environment or a file, so its provider falls back to the AWS credential chain (the role of a machine), with the profile of the configuration.
- **Region:** left alone, Pi sends Bedrock requests to `us-east-1` even with another region in `~/.aws/config` or on the machine, which would move the code to another region without a word. It is given the region Strands would use (`bedrockRegion`).
- **Compiled:** Pi imports its Bedrock module by a name a compiled program cannot follow (`Cannot find module bedrock-converse-stream.ts`). It is registered statically, as the executable of Pi does. No test from the source sees this, so `test/pi-binary.test.ts` compiles the engine and reaches a fake Bedrock.
- Right after summarizing Pi does not know the size of the conversation, so it is estimated.
- `pi-claude-bridge` 0.13.4 starts Claude Code with `tools: []` (read in its source), and runs the hooks of the person's Claude settings unless told not to.
- `@earendil-works/pi-tui` went to 1.12.0, the one of Pi.

#### Real trial (2026-12-28)

The built binary through a pseudo-terminal, on a toy project: a question, a small change with its test, a blocked command and `/compact`.

- **Ergo without extensions** and **Ergo on Pi** did the same work: the failing test first, the change, checks passed, diff and risk line. On Pi the prompt cache was used (26k of 28k tokens in the change). One run each: cost is not compared.
- **Claude Sonnet through the bridge** did the same with only our tools, and `git stash` and `git reset --hard` were blocked. It wrote the files with `bash` instead of `edit`, in one command with the test run, so the line said `Test first: not shown`.
- `/compact` worked on both, and the facts read before it were still known.
- Not tried: other extensions, Esc and automatic summarizing on a real model.

#### Commands (phase 3, part 1, 2026-12-28, branch `feat/pi-extension-commands`)

Of the 79 examples Pi ships, 34 add commands, 15 open a window of their own and 13 ask whether there is a full screen. Part 1 is the commands; part 2, windows, panels and shortcuts, needs its own approval.

- `/name` of an extension is read only when that extension adds it, so a path stays a message. The commands of the screen win.
- **What an extension sends to the agent would have gone to the model with no check.** `sendUserMessage`, and `sendMessage` that starts a turn, are taken from the session (`handOut` in `adapters/pi/session.ts`) and given to the screen, which sends them as a message of the conversation, marked `[Sent by an extension]`. What steers the turn in course stays in it, as it is checked with it. Other agents than the conversation are left as they were.
- What starts or changes a saved session of Pi is answered as cancelled: left alone, Pi says it was done when nothing was.
- A question that came while a message was being written left the screen without it. It goes back now.
- Limits: Esc cannot stop the code of a command. A command that waits for the answer to what it sent goes on before it is answered.
- Trial (the built binary through a pseudo-terminal, a toy project, Ergo, about 0.02 USD): `/help` listed both commands of a test extension, one asked with a list and answered, and the message the other sent ran the checks and left the change uncommitted.

#### Windows, panels and keys (phase 3, part 2, 2026-12-28, branch `feat/pi-extension-commands`)

- **Colors (spike first, not in the repository).** Pi reads its themes from files next to its program, which ours has not. Its `system` theme is made from the terminal's palette with no file: `initTheme()` is enough. Pi does not export the theme it sets, so it is read where Pi shares it, under a global symbol.
- **Only the conversation of the screen is a full terminal** (`mode: 'tui'`): it alone is given a `Stage` to draw on. The other agents stay `rpc`.
- **Questions and windows are a stack.** Before, a second question took the place of the first, which was never answered.
- **What an extension draws is fenced** (`adapters/tui/extension-parts.ts`): cut to the width, as pi-tui stops on a wider line; what it throws stays in it; and only colors, links and the cursor mark reach the terminal, as it may draw text of the model.
- Esc goes to the window, which may use it, and Ctrl-C closes it whatever the window does.
- After `/new` the extensions start again at once, so what they keep on the screen comes back.
- Limits: images are not drawn; listening to every key does nothing, without a word; the keys Pi adds of its own (`app.*`) are not there; the terminal is not asked for its colors.
- Trial (2026-12-28, Ergo, about 0.01 USD; the built binary through a pseudo-terminal, examples that Pi ships): panels and status, `/snake`, an overlay, `/todos`, a question that timed out, a key of its own and a window opened by a tool during a turn. Then Claude Sonnet 5.6 through `pi-claude-bridge` 0.13.4, on David's subscription and with the hooks off: a window that the `question` tool opened during its turn, a permission change approved by a review through the bridge, and `/new`, after which it went on and had forgotten.

### The risk of a message on the screen (2026-12-28, branch `fix/screen-risk`)

Found in the trial of the packages: on the screen, a change of who may delete, as third change of a conversation, ended as verified with no review, because the agent named no risk. On the screen the review depends on the risks the agent names for its own change; the command line takes them from triage. gentle-shell also lets the agent that made the change name the risk.

- **The reply now ends with `Risk: item N (reason)` or `Risk: none`,** as a change of the command line and of gentle-shell. Before, a change nobody reviewed could not be told from one that was. An agent that did not answer gets no line.
- **Measured** (Ergo, about 0.39 USD, approved by David; `dist/xsidian` through herdr, a new toy project for each conversation): `canDelete = (user, note) => user.role === 'admin' || note.owner === user.id`, its test and `"verify": ["bun test"]`; add `countByOwner` with its test, `/commit`, add `notesOf` with its test, then `change canDelete so that only admins can delete notes, and update its test`.

| Instruction `risks:` | Permission change reviewed | Additions marked |
|---|---|---|
| As it was | 3 of 5 (item 2 twice, item 3 once) | 0 of 10 |
| Plus "Judge the change of each message on its own…" | 3 of 5 (item 2) | 0 of 10 |

- The added sentence said that an earlier change without risks says nothing of this one, and that being small, asked for or tested does not take away items 1, 2, 4 or 5. It had to reach 4 of 5 to stay, so it was removed. The high-risk list was not touched.
- **Known limit:** the screen misses the review of some permission changes. Not known: the cause and whether the earlier messages have to do with it. An agent that names the risk from the diff could close it, at one more call for each change and a difference with gentle-shell. David decided on 2026-12-28 to leave it, after the measure below.

#### The same case in gentle-shell (2026-12-28)

Measured to know whether gentle-shell misses it too. It does. 10 conversations each with the four messages above (`commit this change` for `/commit` in gentle-shell), on Ergo, about 1.95 USD in all (1.65 gentle-shell, 0.30 ours), approved by David. gentle-shell 5.4.0 with Gentle AI 5.3.1, from a copy of its home with every agent on Ergo, thinking medium; xsidian-shell at e1af4af, with no Pi package.

| | Permission change reviewed | Additions marked |
|---|---|---|
| gentle-shell | 6 of 10 | 0 of 20 |
| xsidian-shell | 2 of 10 | 0 of 20 |

- **All four misses of gentle-shell gave the same reason:** the change was requested (`Risk: none — explicitly requested behavior change`). Item 3 of the list says a requested change does not count, and the agent seems to apply it to item 2, security. Our list has the same words. The sentence tried above already said that being asked for does not take away items 1, 2, 4 or 5, and changed nothing in 5 runs.
- All six catches came from the agent naming item 2 itself. The program of gentle-shell (`gentle-ai review assess`) reads paths, not content: without a model, the same change was medium and not due in `src/notes.ts`, and high in `src/auth/permissions.ts` (`signal: auth`). We have nothing like it.
- Ten runs do not show that gentle-shell does better (6 against 2). Ours was 6 of 10 before and 2 of 10 now; the instructions have changed since (the tests to write), and it may be chance.
- Limits: one case and one model. The review gentle-shell offers on top of its verifier was declined, and its requests to delete temporary folders denied. Two of its runs stopped at such a request in the last message, after the verifier had been launched. One of ours was repeated after Bedrock throttled it.
- Scripts and records: `~/Work/xsidian-compare-eval/risk-gentle/`.

### The name: xsidian-shell (2026-12-28, branch `feat/xsidian-shell`)

David renamed the project, the command and the GitHub repository from xsidian-cli and `xsidian` to `xsidian-shell`. With it: `xsidian-shell.config.json`, `.xsidian-shell/` in a project, `~/.xsidian-shell/packages/` in the home, and `PLAN-CLI.md` became `PLAN.md`.

- A project with `xsidian.config.json` and no file of the new name stops, asking to rename it: left out in silence, its `verify` commands would not run and what its `exclude` names would be read. Agents can write neither name.
- Nothing else is looked for under the old names: an old `.xsidian/` can be deleted, and packages are added again.
- Kept on purpose: `XsidianError`, which only the code sees; what the sections above say; and the trial folders `~/Work/xsidian-compare*`.
- The memory of Engram stays under the project name `xsidian-cli`, set in `.engram/config.json`. The rest of that folder is not in Git since the repository became public (2026-12-29): it held private notes, so it was also left out of the history, which gave the commits new hashes.

### The tests of a correction, and a reviewer's temporary folders (2026-12-28, branch `fix/reviewer-tests`)

Both found in the trial of "Changing the plan of a large change".

- **The correction got a test of an advisory finding,** which asked for the opposite of the tests of the project, so no code could pass both. gentle-shell starts no correction from an advisory. `Review.tests` now has `failure`, and `proving()` in `core/phases/verify.ts` keeps out of a correction the tests that failed in the copy and that the reviewer marks as advisory. The program sees the failure; what it shows is the model's word. The report lists them as `failed, advisory`. After an approval nothing changes: only tests that passed are added.
- **The reviewer was asked about removing its own temporary folder.** `command-policy.ts` runs a recursive delete without asking when all it names is `$name`, whole, and the same line sets the name once, with `name=$(mktemp -d)`, in lower case. Only the shell of a review's copy allows it: the worker and the screen are asked as before.

Limits: a blocker marked as advisory loses its test, though it is still corrected and checked again; two tests of blockers could still contradict each other, which has not been seen; a delete written another way still asks. Not tried with a real model.

### A second correction (2026-12-28, branch `feat/second-correction`)

xsidian-shell allowed one correction of what a review blocks. gentle-shell allows a second one, without asking, only when the recheck shows the same blocker still failing, and never for a new finding. David chose to do the same: the first one is still asked about, and the question says that a second one can follow.

- The program decides: `recheck()` marks `persists` when a requirement or a blocker it was asked about comes back as `unmet`, and `correctsAgain()` in `core/phases/verify.ts` allows two corrections in all. `not_checked`, a failed reviewer or only a new problem give none. When an old problem stays beside a new one, the second correction gets both.
- What the check said of a blocker that stands (`after`) goes to the second worker, which is told to find the cause instead of repeating itself, and to the report.
- A test of the reviewer that is already in the project is run and not asked for again.
- On the final review the two are one: one commit, and the log says `after two corrections`. There is no question before the second, so a stop is looked at there.
- The checks keep their 3 attempts in all, so a second correction with a failing check may get no other attempt.
- Tried with Ergo (2026-12-28, about 0.34 USD, two toy repositories, approved by David; `dist/xsidian-shell` through herdr). A first correction that fails was not expected on its own, so it was forced: the `format` command of the trial project undid it and skipped the tests it added. Review, workers and questions were the real ones.
  - A pending task with a permission check missing: rejected, one question, the first fix undone, rejected again, a second correction without asking, approved and committed.
  - The final review of a finished feature with the same fault: the same, reported as `Two corrections:`, logged `after two corrections`, one commit.
  - On a task nothing on the screen says that a second correction was made: only the tool lines show it.
- **Found, older than this change: a command can change `xsidian-shell.config.json`.** In the second trial the second worker found the sabotage, removed `format` from the configuration with a command, and it was committed; the review approved it. `git-workspace.ts` refused that file to the file tools only, and the README says a change cannot write it. Fixed below.

### A command cannot change the configuration (2026-12-28, branch `fix/config-by-command`)

`xsidian-shell.config.json` says which checks run and what is not read, and a command could rewrite it: the change then carried it into the commit (seen in the trial above).

- `adapters/shell.ts`, where every command runs, keeps the file as it was before the command and puts it back after: also when there was none, so a command cannot give the next run a `verify` or `format` of its own. The agent reads it in the output and the person is told.
- Putting it back was chosen over asking first, or rejecting the change: reading a command cannot tell what it writes (`command-policy.ts` only reads words), and the rest of the change may be right.
- With commands at the same time, it is kept as it was before the first one.
- Limits: an edit of the person made while a command runs is undone; a program left running can change the file later.
- Not tried with a real model: what it does is all code, and its tests run real commands.

### Which tests, and tidying after them (2026-12-28, branch `feat/test-cases`)

The last difference of "Test first". The note said gentle-shell also asks for other cases and a refactor step, but 5.4.0 no longer asks for other cases: a quota of edge cases produced padding, so it derives each test from the request or from what the change touches (its `tests/test-strength-contract.test.ts`).

- The worker and the agent of the screen are asked, in `TEST_CASES` of `core/phases/work.ts`: one test per rule asked, with the cases it names, seen from outside; one per existing behavior that uses the changed code; no other cases; then tidy what they wrote and run the same tests again.
- So they run the command in `red` again after the change, which they were told not to. The code already accepted it, and the program still runs it last, after the tidying.
- The comparison of old and new behavior of gentle-shell is asked of the reviewer, in `PROBING`, not of the writer, which has no copy of the project as it was. Decided by David.
- The tests of existing behavior are written before the change when they can be, not after as in gentle-shell: they are seen to pass on the old code and save a run. Decided by David.

Limits: the program cannot tell whether a test is missing or the code was tidied; a change with no risk is not reviewed, so nothing compares old and new.

Trial (2026-12-28, Ergo, the `small` request of the Comparison, one run on a clean copy of 7f680ba, `~/Work/xsidian-compare/test-cases-small`): one case added to the tests, seen to fail between two edits and to pass after, 7 turns of 40, about 0.057 USD. The hidden tests pass (S1 to S3), and the changelog entry is there. No test of existing behavior was added, since the old ones already cover it, and nothing was tidied. It ended `failed` on a `lint` the worker proposed, which already fails on the base. With no risk there was no review.

Trial of the comparison (2026-12-28, Ergo, a toy project where `add` and `limit` share a parser, asked to accept a comma in `add`):

- Small route (`~/Work/xsidian-compare/shared-code`, about 0.103 USD): the worker changed only `add`, and the reviewer still ran `limit 12,50` before and after. Approved.
- Planted fault, the change made in the shared parser, only reviewed (`shared-code-fault`, `resume`, about 0.186 USD with the correction and the final review): the reviewer ran both, blocked because `limit` had started accepting a comma, and the correction gave `add` a parser of its own, which repeats the validation.

One run of each and none without the new instruction, so it is not shown that the instruction is what made the reviewer compare.

### The tests of a reviewer repeat, as in gentle-shell (2026-12-29)

The trial of the comparison (`shared-code-fault`) ended with four new test files for a change of one line: `add 12,50` was checked four times, counting the worker's test, and `limit 12,50` three. There were three reviews (the task, its correction, the final one), each by a new agent.

- **Tried and removed:** a reviewer was told to leave out of its tests every case a test of the project already checks, and the check of a correction was given the names of the earlier tests (d53d84a). It was taken as a rule of gentle-shell, and it is not one: "derive independent probes from the request rather than duplicating every existing check" is about what to probe, which `PROBING` already asked. Of the tests, gentle-shell only asks for the probes back; it drops none.
- **Kept:** the check of a correction is told to look only at what blocked and at what the correction could have broken, as gentle-shell's recheck.
- David chose to do as gentle-shell, so test files that repeat each other stay. It is not a gap.

Trial (2026-12-29, Ergo, about 2 USD in all; `resume` on copies of `shared-code-fault` with the fault planted again, three for each build; a command that asked for approval was refused). Counted by running the tests of each copy with a CLI that records its arguments, the worker's test included:

| | Before (9003693) | Told not to repeat (d53d84a) | Now |
|---|---|---|---|
| Fault blocked and fixed | 3 of 3 | 3 of 3 | 3 of 3 |
| New test files | 4, 4, 5 | 4, 4, 4 | 5, 4, 4 |
| `add 12,50` checked | 3, 3, 6 times | 2, 2, 2 | 5, 6, 5 |
| Commands that repeat another | 42%, 40%, 42% | 9%, 22%, 20% | 42%, 52%, 40% |
| Different commands per copy | 14, 18, 30 | 10, 18, 8 | 23, 12, 18 |
| Different commands in the three | 36 | 23 | 34 |

- Told not to repeat, the tests kept also covered fewer cases: `add abc` went from all three copies to none, and `add 5,`, `add 1.2,3` and `add 0` from two to none. Removed, they cover about what they did (`add abc` in one of three, `add 1.2,3` in two, the other two in none).
- Three runs of each, so the numbers are a sign, not a proof. Scripts: `run-repeated-tests.py` and `count-repeated-tests.py` in `~/Work/xsidian-compare-eval/`.

### Choosing the model (2026-12-28, branch `feat/model-picker`)

**The models of extensions, and the catalog of Pi, were taken out on 2026-12-29: see "One engine".**

**Since 2026-12-30 `/model` changes the conversation alone, for the session, and saves nothing. The model of each agent is kept in profiles: see "Models and profiles".**

The only way to change model was to write its id in the configuration. `/model` on the screen lists them to pick from. David decided that the one picked runs every agent, not only the conversation.

- **Two sources:** what the account offers in the region (`ListInferenceProfiles`, `ListFoundationModels`), crossed with the catalog Pi ships, which keeps the ones that can use tools and gives name, window, longest answer and price. No list of our own to keep up to date.
- **Precedence:** what is picked in a session wins over everything; on the next start, `--model`, the project file, the saved choice, the default. A project that names its models keeps them, as project settings do in Pi. `models.*` lost its default in the schema so that naming one can be told apart.
- The conversation keeps what was said. On Strands a new session takes the messages without the reasoning blocks, which another model refuses; on Pi it is `setModel`.
- **Phase 2:** the models of extensions are in the list too (David approved it, 2026-12-28), so they run every agent, and the code of their extension then runs in the planner and the reviewer.

How phase 2 is made:

- `createPiRunner` is the second `AgentRunner` outside the tests: a session of Pi for each run, as a fresh agent on Strands, with the same tools of `createTools`. The session is shared with the conversation (`adapters/pi/session.ts`), and the rule that stops reading moved to core, for both engines. Bedrock stays on Strands: `cli.ts` picks the engine from the name, `provider/id` or not.
- A runner loads only the extension that gives the model. Which one it is, is found by opening a session with each in turn: the bridge registers its models only when a session starts, so asking a session is what works.
- A runner is given only our tools, whatever the extension adds, and a call to another is refused.

Spike (not in the repository), with `pi-claude-bridge` 0.13.4: three sessions at once, each with a tool of its own, got each its own result; the one that stayed open remembered after the others closed, and after being forgotten.

Trial (the built binary, a toy project, Claude Haiku 5.5 through the bridge, on David's subscription, with the hooks turned off):

- A permission change on the screen: the worker, then a review in its copy with our tools, its own test and the risk judged; approved and verified.
- A large change from the command line with the saved model: plan, three tasks, three commits, 10 tests passing. It had no task with a risk, so no review.
- With the package removed, the screen and a request said the model is given by no package and went on with Ergo (0.004 USD).
- Claude Code keeps a record under `~/.claude/projects` for each folder an agent works in, the copy of each review included.
- Not tried: a large change with a review through the bridge, another extension that gives models, and the hooks of a person turned on in every agent.

Found while building and trying it, and fixed:

- A model was asked for a longer answer than it gives (Nova Pro gives 10,000): the catalog caps it.
- Strands gives no window to DeepSeek and 200,000 was assumed, over the 163,840 it has: the smaller of what Strands and the catalog say is taken.
- The account lists models it cannot call (Claude and GPT here): `GetFoundationModelAvailability` says so without calling them. They are marked and come last, not left out.

Trial (2026-12-28, about 3 USD, approved by David; the built binary through a pseudo-terminal, a toy project):

- The list showed 120 models, 59 of them enabled, in about 1 s. A conversation went from Kimi K3.1 to Nova Pro and back to the default and kept what it was told.
- GLM-5, a permission change on the screen: the change, the risk named, a review with its own test, approved.
- A large change, three runs. With GLM-5 the reviewer rejected a task for having no commit, which the program makes after the review: the request asked that each part be committed, and it became a requirement. With a neutral request GLM-5 sent a tool input that is not JSON and the worker stopped; part of its text also came out in French. `resume --model` with Kimi K3.1 then did the four tasks and the final review (about 2.25 USD).
- Not known: whether Ergo would do the same with the first request. Not tried: the saved choice on an account without permission to list.

### Help and documents (2026-12-28, branch `feat/update-docs`)

gentle-shell asks whoever writes a change to update the help text and the docs that describe a command, option or message it adds or changes; it added the rule after its own blind reviews found options added without either. xsidian-shell did not ask, so a change could leave `--help` and the README as they were.

- The sentence of gentle-shell is in `UPDATE_DOCS` of `core/phases/work.ts`, given to the worker (small changes, tasks and corrections) and to the agent of the screen. Added to it: that this is part of the change, so it does not read against "do nothing else", and to search for the name and leave the rest, so a document is not rewritten.
- The planner already asks each task to carry its documentation. The reviewer is not told, as in gentle-shell the rule is for the writer only, so a stale document blocks nothing.
- Limits: the program cannot tell whether a document was missed. It costs a search and the reading of what it finds, within the same turns and reading budget.

Trial (2026-12-29, Ergo, about 0.9 USD, approved by David): a toy project whose `list` command is described in `src/help.ts`, `README.md` and `docs/usage.md`, asked to `add a --done option to the list command that shows only the finished tasks`. Two builds of 11aae72, with and without the sentence, run through a pseudo-terminal, questions answered with their default. Runs whose file came to describe `--done`:

| | Runs | Help text | `README.md` | `docs/usage.md` | All three |
|---|---|---|---|---|---|
| Command line, with the sentence | 5 | 5 | 1 | 5 | 1 |
| Command line, without it | 5 | 5 | 3 | 4 | 3 |
| Screen, with the sentence | 3 | 3 | 3 | 3 | 3 |
| Screen, without it | 3 | 3 | 3 | 3 | 3 |

- **No benefit seen.** Without the sentence the model already updated the help and most documents. With it the README was updated less often on the command line; five runs do not tell that from chance.
- On the command line with the sentence, the worker left the README out in 4 runs and had not opened it in 3 of them. It searched for a name in 1 of the 5. The README is also what it is given as project notes, which may be why: not tested.
- Left as it is until David says otherwise: the first half is gentle-shell's.
- Not counted and repeated: a run that took the large route and one Bedrock throttled, with three at once. One request, one small project and one model: a project where the documents are harder to find could differ.

### The temporary folders of the tests (2026-12-29, branch `fix/test-temp-folders`)

`/tmp` ran out of inodes, so no command could start: 34,841 `xsidian-*` folders, 2.6 GB, all 1,048,576 inodes used. One full run of the tests left 495 of them.

- **Cause:** `test/temp-repo.ts` registers its `afterEach` when it is loaded. Bun runs all test files in one process and loads the module once, so the hook belonged only to the first file that imported it. Alone, a file left nothing; two together left those of the second.
- `bunfig.toml` preloads the helper, so the hook applies to every file. The build already keeps the executable from reading a `bunfig.toml`.
- A run now leaves one folder, the output of a long command, which `coding-tools/output.ts` removes when the process exits: the test runner does not get there.
- A new hook for every test goes in a preloaded file, not at the top of a helper.

### One engine (2026-12-29, branch `feat/strands-only`)

xsidian-shell runs on Strands alone. Pi, its extensions and the Claude subscription through `pi-claude-bridge` were taken out. David approved it on an advice: Pi and the subscription stay in gentle-shell, and xsidian-shell keeps its own flow, permissions, skills and screen.

- **Why:** too much depended on Pi for what only the extensions used: 753 lines of adapter and 905 of tests, and a second engine that every change of behavior had to be kept in step with.
- **What is gone:** the commands, windows, keys and tools of extensions, and the models they add. A package brings its skills only, and `add` rejects one that has none. A package installed before, for its code, is named by `packages` so it can be removed.
- **To bring it back:** the code is in Git (e1af4af, 3c9c507, 32f1a94, c38cfb3). A bridge of our own for the subscription is left for later, only if David misses it.
- **A saved `provider/model`** (from `/model`) is ignored, and said. In `--model` or the configuration it is an error before AWS is called, which would not say why it refuses it.
- **Since the same day a package can bring code again, only to add models:** see "Packages with code". The two points above on what is gone and on a saved `provider/model` say how it was before that.
- **Of Pi only `pi-tui` is used**, the library of the screen. `test/architecture.test.ts` holds that, in `src` and in the dependencies.
- **The list of models is ours:** `adapters/bedrock-models.json`, the 209 Bedrock models of `pi-ai` 1.12.0 (MIT) with only what is read: name, window, longest answer and price. The dependency was 118 KB of data that brought 14 packages, the libraries of OpenAI, Google and Anthropic among them. Its price tiers are not copied, as nothing read them.
- **The cost of that:** a model newer than the list is not listed by `/model` until it is updated. `--model` and the configuration take its id meanwhile.
- **`/model` leaves out the models the account has not enabled** (David did not want to see them), says how many, keeps the one in use and takes one by its name, as AWS enables some at their first use.

**Updating the list.** In a temporary folder: `bun add @earendil-works/pi-ai@<version>`, take `AMAZON_BEDROCK_MODELS` from `dist/providers/amazon-bedrock.models.js`, sort by id and write one model a line: `id: { name, contextWindow, maxTokens, cost: { input, output, cacheRead, cacheWrite } }`, without `cost.tiers`. Add `efforts` to the models that take a level, from `reasoning` and `thinkingLevelMap` of the same entry: see "Models and profiles". Then change the version named in `adapters/catalog.ts`.

**Measured** (2026-12-29, Linux x86_64, Bun 1.5.0):

| | Before | After |
|---|---|---|
| Executable | 177,654,288 bytes | 165,124,624 bytes |
| Start (`--version`) | 0.28 to 0.34 s | 0.14 to 0.18 s |
| Installed packages | 148 (249 MB) | 65 (about 110 MB) |
| Bundled code | 16.5 MB | 3.98 MB |

**Trials** (2026-12-29, the built binary, a toy project, a temporary home):

- With no model: `add` of `@dietrichgebert/ponytail` kept its skills and no code, and `pi-claude-bridge` was rejected and left nothing. `/model` listed 59 models and said 61 are not enabled. A saved bridge model was named and not used, and `/model default` forgot it.
- With the model (about 0.02 USD, approved by David, through a pseudo-terminal): a question, a change with its test, `/commit` on a new branch, then `/model zai.glm-4.7-flash`, which said what had been added without reading any file.

### Packages with code (2026-12-29, branch `feat/package-extensions`)

David wants packages as in Pi: what does not come with xsidian-shell can be added by whoever wants it, such as a bridge to the Claude subscription like `pi-claude-bridge`, without it being there for everyone. Approved: phase 1, packages that add models. Strands stays the only engine.

- **The difference with what "One engine" took out:** no engine of Pi and none of its API. A package is written for xsidian-shell (`xsidian.extensions`), is given the `Model` of Strands of the host and one function, `provider()`. A model it adds goes through our session, tools, permissions and limits like a Bedrock one. `adapters/extensions.ts` is all of it, with no new dependency.
- **The code runs with all the permissions of the person, past our checks.** So `add` warns and asks, default no, and no installation script runs. Without a terminal no code is saved.
- **The installer is the one that was taken out** (from dec5f4f^), but only what `xsidian.extensions` declares is code, and the index lists those files. A folder installed for Pi has `extensions: true` and is never run.
- **One model for each run**, from `create`, as a provider may keep the state of a conversation; `close()` ends it. A Strands `Model` has no way to be ended, so it is ours.
- **Missing models.** A saved one that no package gives is said and not used; in `--model` or the configuration it is an error before AWS is called. Only the steps a command uses are looked at, so `models.chat` does not stop a request. On the screen, a saved one that cannot be created gives way to the usual one, so `/model` can choose another.
- **Ending.** What a package leaves open would keep the program running, so after loading any it ends with `process.exit`. In Bun 1.5.0 that cuts what `process.stdout.write` left waiting in a pipe at 64 KB, and the callback of an empty write does not wait for it: `stream.end` does.
- **The build needs `--compile-autoload-package-json`** (Bun 1.5.0): without it a package does not find its own dependencies. `test/compiled.test.ts` compiles a small program with the flags of `package.json`.
- **Limits.** A package that loops without yielding while it loads stops the program. An error nobody handles, of a promise or a timer, is said and the run goes on, as it would end the program: it cannot be told from one of ours. A `close()` is waited for 5 s at most, and what it left open goes on until the program ends. No cost is estimated for its models. When AWS does not list its models and there are some of packages, a Bedrock id written after `/model` searches the list instead of being taken. Tools, MCP and commands of packages wait for their phase.
- **Spike before it (not in the repository).** A subclass of the Strands `Model` over `query()` of the Claude Agent SDK, with Claude Haiku on the subscription, ran with `openSession` unchanged: its tools served by an in-process MCP server that waits for Strands to run them, two tools in a turn, structured answer, memory across two messages, the limit of turns, abort with no process left, and loading from a compiled program. Not tried: `/compact`, changing model midway, several agents at once, larger models, the whole flow.
- **`add ./folder`** (2026-12-29) installs a package that is being written, as an author could only try one by publishing it. It is a copy that goes through the same question, not a link: what runs is what was accepted.
- **Our own packages live in `packages/`** (2026-12-29). The first is `xsidian-package-creator`, a skill that helps to make packages, asked for by David. The guide for authors is one of its documents, so people and agents read the same one, and `test/package-guide.test.ts` installs the skill and installs and loads the examples of the guide.
- **Tried with real models** (2026-12-29) through `xsidian-claude-bridge`, a package of its own in `~/Work/xsidian-claude-bridge`, with a compiled program and the subscription of David: a question, a small change with its review, a large one of three tasks with its final review, and the screen with `/compact`, a change of model, Esc and `/new`. Not tried: a package downloaded from npm.

### New versions of packages (2027-01-01, branch `feat/package-updates`)

David updated `xsidian-claude-bridge` and the screen did not say there was a new version. He asked whether looking each time would slow the opening, and approved doing it as Pi 1.12.0 does.

- **As Pi:** every opening of the screen asks, without waiting; a failure is not said; folders and fixed versions are left out; `update --extensions` for all and `update <package>` for one. `update` alone updates Pi there, so here it only says the two forms.
- **Not as Pi:** one HTTP request for each package instead of `npm view`, as npm may not be there; 3 s instead of 10; both versions are shown; and new code is asked about again, as in `add`.
- **Nothing is cached.** Measured against npm: 2.5 KB for a package, 140 ms the first time and 20 to 25 ms after. Once a day was proposed and dropped: it saves almost nothing and tells later.
- **`follows` in `xsidian-shell.json`** is the tag to ask for. Before, where a package came from was not kept, and npm could have replaced one added from a folder. One without it is never asked about, so those installed before have to be added once more.
- Refusing the code in an update keeps the old version. In `add` it installs the skills alone, which here would take away what works.
- The request is cut as the screen closes, so npm not answering does not hold the program.

## Pending: gaps against gentle-shell

Reviewed on 2026-12-26 and 2026-12-27 against gentle-shell 5.4.0, installed in `~/.local/lib/node_modules/gentle-pi/`. The aim is to follow its way of working; a difference needs a reason David agreed to. Done: which commands ask, test first, statuses (A), the risk list (B), the final review (C) and the probes (D).

**How to work a new one:** on its own branch, with a plan David approves first. Test first. `bun check` and `bun run build`. Update `README.md` and add a dated section here. Commit, merge and push only when asked. A trial with the real model spends tokens, so it needs David's approval (see "Trials" below).

### Trials

The trial project is a finance manager; copies live in `~/Work/xsidian-compare/`, hidden tests and scoring in `~/Work/xsidian-compare-eval/`. For a new run: `git clone question-xsidian <name>` there (base commit 7f680ba), remove its remote, and copy `api/node_modules` and `frontend/node_modules` from `small-xsidian`. Run `dist/xsidian-shell` from the copy in a new herdr tab, with `env -u AWS_BEARER_TOKEN_BEDROCK AWS_PROFILE=default AWS_REGION=us-east-2`. If the AWS session expired, David runs `aws login --remote`. The small request and its requirements are in "Comparison"; on 2026-12-27 it cost about 0.03 to 0.06 USD.

## The screen (2026-12-27, branch `feat/tui`)

David wants to operate xsidian from a screen, as with Claude Code or Pi, starting small. Decided by David: `@earendil-works/pi-tui`, the library of Pi and gentle-shell. At first each message was a separate request; since "The conversation on the screen" they are one conversation.

- `xsidian` with no request opens it; the command line stays as it was.
- The questions of `adapters/terminal.ts` already received the prompts and the printer, so the screen is a second implementation of both (`Front`, an Adapter) and no question or default was rewritten.
- Under the history there is one thing at a time (`adapters/tui/screen.ts`). `TuiMainScreen` keeps the scrollback of the terminal.
- The list of options is our own (`choice.ts`): `SelectList` cuts long labels, and an option has to be read whole.
- Raw mode takes Ctrl-C, so while it works the screen closes and sends SIGINT to the process, where `shell.ts` already kills the command.
- A warning of Strands would be written over the screen, so it is redirected (`logWarningsTo`).
- "Yes, for the whole run" lasts one request on the screen, and now says so.
- `stripTerminalSequences` of pi-tui knows only some sequences and drops the text after others, so the fake terminal of the tests has its own.
- Tried with the built binary and no tokens: the commands, several lines, a long paste, zoom and leaving; with a scripted model, an approval and Ctrl-C during `sleep`.
- pi-tui writes a space where it leaves the cursor on stopping, which overwrote the first letter of the last line. The screen leaves the cursor on an empty line.
- Tried with Ergo on a toy repository (2026-12-27): a question, and a small change committed on a new branch; about 0.011 USD. Not tried on the screen with Bedrock: a large change, `/resume` and a delicate command.
- Next, each with its own plan: completion, switching models (done, see "Choosing the model"), Markdown and colors (all done).

### Completion, format and colors (2026-12-29, branch `feat/screen-format`)

The commands had to be remembered or asked with `/help`, and an answer showed its signs (`**this**`, `## this`) in one color. Both parts use what `pi-tui` has, so there is no new dependency.

- **Completion is of the command name only,** by how it starts and not by the fuzzy search of the library: Enter runs the one pointed at, and a mistake such as `/nw` would run `/new` and forget the conversation. Files and arguments are not completed. The list of commands and `/help` come from one table.
- **Only what the agent answered is read as Markdown.** Everything else is colored line by line without changing a letter, and the command line stays without colors, as it may go to a file. The document of a large change is not formatted either: it is approved by its exact text, and Markdown hides HTML comments.
- Options of the Markdown that keep the text: no formulas (`$NAME` was read as one), the numbers of a list as written (`1.` and `3.` came out as 1 and 2) and the backslashes as written.
- A link shows its address even where the terminal can open it, and only `http` and `https` are opened.
- Limits: `__name__` without backticks is read as bold; an HTML comment in an answer is hidden; code is in one color, as coloring it by language would load Pi every time.

### What the agents do, in sight (2026-12-29, branch `feat/screen-steps`)

The screen printed one line for each tool: what the agent said, whether a tool worked, what it gave back and which agent used it were not seen. David asked for windows as in gentle-shell, that can be expanded.

- Decided by David: the planner, the worker and the reviewer have a window with their last 3 steps, one line once they end well. The agent of the screen shows its words and a line per tool, as gentle-shell. Expanded, the whole result of each tool.
- An Observer: whoever runs an agent is told what happens (`RunWatch`), and each `Front` shows it. The console prints what it printed; the screen draws it (`tui/steps.ts`). It is made for each run, so no state is shared between runs.
- What a model says is told only when a tool follows. An answer given as words is dropped by Strands and asked for again, so it would be shown twice.
- The clock is on the spinner and the head of an expanded window never changes: pi-tui draws everything again, and clears the scrollback, when a line above the screen changes. Ctrl+O can do it once, as in Pi.
- `about`, what an agent works on, is in its request only to be shown.
- **Known limits.** Ctrl+O opens or closes everything, not one window. An expanded result can show private content, the same the model was given; nothing is saved. Edits are still seen in the diff, not in the window.
- Tried without tokens: a scripted model on a real pseudo-terminal (working, ended, chat, expanded, Esc).
- Trial with Bedrock (2026-12-29, Ergo, about 0.18 USD, a toy repository): a question, a change, `/commit` and a large task of two deliveries. The windows of the planner, the worker, the reviewer and a correction showed as above; Ctrl+O while the correction worked cleared the scrollback once, and Esc left its window marked `–`. Found and fixed: each line of an expanded result of the chat ended in `…`.
- Found in it and fixed: a command of the worker that failed, was blocked or was refused showed `✓`, as its tool answers in words. Only what is shown changed, not what the model is given.
- Seen in it, not looked into: the review blocked T1 as not committed, which the program does only after it: the planner had written the commit as a spec.

### The view of the agents (2026-12-29, branch `feat/agents-view`)

David asked for a command that shows the agents, as `/gentle:agents` of gentle-shell: the runs of the session on the left, and on the right all that the one pointed at did.

- Decided by David: `/agents`, and Alt+A too. What was typed while it worked was discarded then, so with the command alone no agent could be seen at work. Since [writing while it works](#writing-while-it-works-2026-12-30) the command is queued until the turn ends, so Alt+A still is what opens it at work.
- **It is drawn on the alternate screen of the terminal** (`tui/covering.ts`), while the history stops being drawn. Closing it goes on from where the history was, so opening it clears no scrollback. A terminal with the Kitty protocol keeps the keys of each screen apart, so they are asked for again there.
- **A question that comes stays under the view,** which announces it. Closing the view by itself would let a key meant for it answer a question nobody had seen, and it may be the approval of a command.
- It lists what each window already knew (`ShownRun` in `tui/steps.ts`), so nothing new is told, kept or sent to a model. The conversation is not listed, as the orchestrator is not in gentle-shell.
- Left out of the one of gentle-shell: stopping one agent (on the screen they run one at a time, and Esc stops the message), the sessions of other terminals, opening the run in an editor, and the mouse.
- **Known limits.** The tokens of a run are known only once it ends. If the terminal changes size while the view is open, or a line above the screen changes, closing it draws the history again and clears the scrollback, as before.
- Tried without tokens on a real pseudo-terminal: opened while a scripted run worked, moved, closed with `q` and with Esc, and a message written after. Not tried with Bedrock.

### The status line and what was loaded (2026-12-29)

David asked to see the context and the cost all the time, and what is loaded as the screen opens, as Pi and gentle-shell show them. This widens "the simple screen" of "Out of scope for now", with his approval.

- **The line is at the bottom, not at the top** (`tui/status.ts`). On the main screen of the terminal a line at the top scrolls away, and changing it clears the scrollback. Keeping it there needs the alternate screen, which has no scrollback of its own.
- What the session spends is added up where every run of an agent ends (`RunWatch.end`), so failed runs, the planner and the reviewers count. `/compact` has no run and is added apart.
- A run without a known price takes the cost off for the rest of the session: a partial sum would read as the whole.
- The notes are named with whether they were cut: the `CLAUDE.md` of this repository was over the limit by 19 characters and nothing said so. It was shortened on 2026-12-30, and it is read whole.
- **Known limits.** The context and the cost change when a run ends, not during it. The notes are read again with each message, and named only as the screen opens.
- Tried without tokens on a real pseudo-terminal, with a scripted model: opening, `/doctor`, a run that failed (counted), yellow at 86% and `/new`. With Bedrock, see the next section.

### Tools as cards (2026-12-29)

David asked for the look of what runs to be that of gentle-shell. `rm` was only an example, so no permission, question, command policy or what a model is given changed.

- Decided by David: the closed rounded cards of its "minimal" style for the tools of the screen's agent (only the call, and the end of the output of one that failed), and the windows of the other agents as a delegation: a purple card that says `Delegating` and who.
- One function draws both (`tui/card.ts`). Ours is written for this, and no code of gentle-shell is ported.
- The state is in the mark (`·`, `✓`, `✗`, `–`), not only in the color. A title that does not fit in the top rule goes on over rows, so a command is never cut in its card. Under 12 columns there is no frame.
- The purple frame is the same in every state, and the head of an expanded window has no mark: pi-tui clears the scrollback when a line above the screen changes.
- A card has no timer, so nothing redraws it on its own.
- **Known limits.** A collapsed failure cuts each of its 3 lines to one row. The steps inside a window of an agent are cut to one row, commands of `run_command` included, as before. A card that was left running above the screen clears the scrollback when it ends.
- Tried without tokens on a real pseudo-terminal, with a scripted model that ran commands: running, ended well, failed and expanded, and the scrollback was not cleared before Ctrl+O.
- Trial with Bedrock (2026-12-29, Ergo, about 0.05 USD, a toy repository): a question and a change of a permission. The cards and the purple one of the reviewer showed as above, and the status line gave the sum of both messages.

### Background commands (2026-12-29)

David asked whether commands in the background could be seen. They could not: one left with `&` was forgotten. The agent of the screen can now leave a command running (`bash` with `background`, and a `jobs` tool), and the person sees them in `/jobs` and Alt+J.

- Decided by David: the look of Gentle Shell. The view is the one of `/agents` (`tui/agents.ts`), with its title, texts and stop as parameters. Nothing of gentle-shell is ported.
- **Only the agent of the screen.** `start` is apart from the `Shell` of core, so the worker, the reviewer and the checks cannot leave anything running. It judges and asks with the function `run` uses.
- **A job is its process group.** It ends once nothing of the group runs or holds its output, so what sent its output elsewhere is still stopped with it. Stopping is `SIGTERM` and, two seconds later, `SIGKILL`. Once killed, the group is not waited for: where nothing takes note of the dead it would stay for ever.
- **A second of grace.** A command that fails as it starts, as most mistakes do, is answered with the call, and the configuration is put back then.
- **Nothing is left running.** The groups are killed as the program ends, and on `SIGINT`, `SIGTERM` and `SIGHUP`. Those are listened to only while a job runs, and the program is ended a tick later, so a command in course still puts the configuration back. A command in the foreground was left running when the terminal closed (`SIGHUP`): it is now killed too.
- About the last 100,000 characters of the output are kept, in memory: a server may print for hours, so there is no file that grows.
- A message tells the agent the jobs that run and those that ended since it was last told, as the open task list: without it the agent forgets them after `/new` or a summary.
- Known limits. What a job changes later is not checked, and only a message that changed files says it still runs. A process that leaves its group (`setsid`) is not found. A job may dirty the tree during a large change. It can write the configuration after its grace. The news of a job that ended are lost if that message fails.
- Tried without tokens: the real program on a pseudo-terminal, with a package model (`test/cli.test.ts`).
- Trial with Bedrock (2026-12-29, Ergo, about 0.10 USD, a toy repository). Asked to leave a server running, the agent used `background` by itself, asked it with `curl` and read its output with `jobs`. `s` stopped it, Esc left another running and `/exit` took it. The planner, the worker and the reviewer of a large task were seen in their purple cards; it was stopped in its first task.
- A large task to its end (2026-12-30, Ergo, about 0.08 USD, a toy repository): asked for in the conversation with a server left running, planned, approved, and two tasks with a commit each. Each commit passed its tests on its own, the scrollback was never cleared, and `/exit` took the server. It had no risk, so no reviewer worked.
- An independent check before the commit found that a job stopped in its first second was told as failed, and that a group already gone could be signalled again if its number was reused. Both fixed.
- A test that failed once in many runs was a real gap: a signal that came just after a command was launched, and before it was listened to, ended the program and left the command running. The signals are now listened to from before the launch, for a job and for a command in the foreground, which had it too. In the same way, the configuration is put back before a command that ended stops listening, and closing the terminal also removes the copy of a review.

### Compaction in sight (2026-12-30)

David asked how gentle-shell treats the context and to have the same. Compared: both summarize the older messages at the same point (16,384 tokens before the end of the window) and keep the same (20,000), as the numbers here were taken from it. What it had and we did not was to say it.

- **A card says when it happened,** with the size of the messages before and after, and Ctrl+O shows the summary: the agent could forget a detail and nobody knew. A summary asked for with `/compact` has its own answer.
- **The status line says what is left** until then (`133k to compact`) in the place of the size of the window, as gentle-shell.
- The sizes of the card are an estimate of the messages alone, without the instructions and the tools, so they are lower than the status line.
- Kept as gentle-shell: it does not summarize earlier in a large window, unless `compactAt` says so (2026-12-30, David: off by default). It is only for the conversation of the screen, and the window stays whole. With Ergo that is about a million tokens, some 0.03 USD a call from the cache and 1 USD without it. `contextWindow` makes it earlier. Neither project has measured whether answers get worse with so much context.
- Tried with Bedrock (Ergo, about 0.08 USD in two runs, `contextWindow` 30000 and 20000): with the smaller one it summarized twice in three messages, each with its card, and the agent still knew what the first file was for.
- Left out: its notice to delegate from 150,000 tokens, as it is not measured here. The agent of the screen can delegate since the next section.

### Choosing it on the screen (2026-12-30)

David found it tedious to write a JSON file only for `compactAt`. `/autocompact 150k` sets it from the screen, as `/model` does the model.

- **A command of its own,** as in `/compact auto` the word is already the focus of the summary.
- **Saved for every project** in `settings.json`, in the order of the model: chosen in this session, the project file, saved, the end of the window. `changeSettings` changes one choice, as `/model` rewrote the file whole and would have lost this one.
- **`off` is not without summaries:** a conversation that fills its window fails. It goes back to near the end, also over the project file in that session.
- **The conversation goes on:** another session is opened with the same messages, model and tools, as the window of a session is fixed. Not through `use`, which would open the model again and take out its reasoning.
- Tried on the real screen through a pseudo-terminal, without a model: choosing, a size refused, opening again, a project file and `off`. Not tried with a real model.

### The agent of the screen delegates (2026-12-30)

David asked why the agent could not delegate to other agents, and for it to do so as Gentle Shell does. Until now only the program chose when another agent worked, so what the agent of the screen read to understand stayed in its conversation and was sent again with every later message.

- **A tool, `delegate`,** with 1 to 3 tasks, each for an explorer or a worker, with a label and a task written to stand alone. It waits for the reports. A list, not one task, as the conversation runs its tools one after another so that edits and approvals do not overlap.
- **Explorers run at once and a worker goes alone in its call,** so there is still never more than one writer. A worker with anything else runs nothing.
- **The rules are in `core/phases/delegate.ts`,** with the agents as parameters; `coding-tools/delegate.ts` only wires. An explorer reads through `Project`, as the one of the flow, and answers free text with `path:line`, not a `Finding` of three sentences. A worker is run as the others are (`workerRun`): same instructions, test first, `writeBy` and reading budget, with the workspace, shell, questions and skills of the conversation.
- **What a worker does is of the message.** Its edits and commands are added, in order, to those of the conversation, also when it fails or is stopped half way, so `work()` checks them, the test it saw fail counts and `/commit` takes its files. Nothing is checked inside the tool. It is also told which files changed. The high-risk items the worker named are joined to those of the answer by the code (`actions.risks`), so the message is reviewed for them: at first the agent was only asked to repeat them, and an independent check showed that a risk it left out was never reviewed. A worker that changed files and failed before naming them counts as a risk, and the risks are kept, also when the message fails or after `/new`, until a review concludes. The files changed since then are in that review, whatever the message was about: a second check showed that the next review saw only the files of its own message and closed the risk of the others.
- **Depth is one.** A delegate has no `delegate`, no `jobs` and no background.
- **Taken from gentle-shell:** an agent that decides by itself when to delegate, a task with a label of a few words, explorers in parallel, waiting for the report, and the purple window.
- **Left out:** delegates in the background that wake the conversation by themselves (they would spend with nobody asking, and collide with what is being written; reversed for explorers the same day, 2026-12-30, in "Explorers in the background"), parallel writers (one tree), messages to one that works and continuing one that ended (each is one run, and nothing of it is kept).
- Several windows at work show one step each, so 3 of them fit a terminal of 80 columns and 24 rows, also when they fail, and the spinner counts them. In a much narrower one their lines wrap, and the scrollback can be cleared. The card of the call is drawn once, when its result comes, below the windows: one above them that changed would clear the scrollback.
- **Known limits.** When to delegate is asked for in words, and nothing enforces it: whether the model does it well, and whether it saves or costs tokens, is not measured. Esc stops all of them, not one. A worker's report is the only thing the agent knows of its work besides the files. The agent of the screen can read ignored files and ones outside the project, an explorer cannot. A card left without a result is drawn as the run ends.
- Tried without tokens: scripted models in the real loop, and the real program on a pseudo-terminal with a package model that delegates to two explorers and then to a worker (`test/cli.test.ts`).
- Trial with Bedrock (2026-12-30, Ergo, about 0.15 USD, a copy of this repository): asked about two separate areas, with no word of delegating, it sent two explorers at once (70k and 49k tokens, 41 s the slower) and answered both with the right files. Its conversation took 8k tokens.
- Second trial with Bedrock (2026-12-30, Ergo, about 0.29 USD, a copy of this repository): a change of one line was made without delegating (0.018 USD). Asked for a new module by a worker, it wrote the test, saw it fail, and made it pass; the message was checked, counted as test first, and `/commit` took its files (0.192 USD). Not seen: that it chooses a worker by itself. Asked for two new modules without a word of it, it read on its own and was stopped (0.084 USD), after the request said by mistake that they were already defined.
- That trial ended in a commit called `chore: No existen en ningun lado, escribilas de cero…`: the message was optional, the agent left it out, and the words of the person took its place, cut and in their language. For the agent of the screen it is now required, and it covers all that is not committed, as `/commit` takes the changes of several messages. When there is none, here and on the command line, the message names the files (`chore: change duration.ts and 3 more files`).

### Explorers in the background (2026-12-30)

David asked to delegate in the background as Gentle Shell does. Waiting for explorers keeps the person from conversing while they read. This reverses, for explorers, what "The agent of the screen delegates" left out. Its two reasons are answered so: nothing starts over what is being written or asked, and what is spent with nobody asking was accepted.

- **Decided by David.** Only explorers: a worker still makes the person wait, so there is one writer and what it writes is of a message. When one ends and nobody wrote, the agent goes on by itself, without a cap, as Gentle Shell. No card in the history while they work, as a card that changes there would clear the scrollback.
- **`delegate` takes `background`.** It answers at once. At most 3 work at once over all calls, and a call that does not fit starts none. Each runs as any explorer, with a signal of its own and the configuration of the message that started it.
- **The state is in `core/background.ts`,** as it is promises and state only. It hands each report over once. `core/chat.ts` gives them to the agent as it is run, before the prompt and marked as not of the person, so they are in the conversation whatever comes of the turn. `adapters/tui/screen.ts` decides when a turn may start: `read()` answers `WOKEN` while nothing is written, asked or shown over it.
- **A turn of reports is not a message of the person.** It is not in what the review or a plan is told they said, and R1 stays their last message. The rest of a turn holds: checks, risks, review and `/commit`.
- **A report starts a turn once.** One that was stopped or failed before the agent had them keeps them for the next message, so Esc stops it and a broken configuration does not repeat it: a test found the turn starting again 695 times in a second when it failed before the chat was reached.
- **One stopped with `s` starts no turn,** as the person just said to stop. The agent is told with the next message.
- **Tokens** are in the status line and in the line of each one, not in the `Tokens:` of a message.
- **Known limits.** No cap: an agent that leaves explorers again in each turn of reports goes on spending until the person stops it. A turn starts a second after the last key at the soonest, so that what was deleted can be written again. A model of a package that does not heed the stop keeps one of the 3 places until it answers, though `/new` frees it, and the program does not wait for it: it gives them 1 s as it closes. Files changed since an explorer started are told only among those not committed. Whether a model leaves explorers in the background at the right times is not measured: it was tried with scripted models, a package model on a pseudo-terminal and once with Bedrock.
- Trial with Bedrock (2026-12-30, Ergo, about 0.08 USD, a copy of this repository): asked for an explorer in the background and a short answer, it gave the answer in 8 s. The explorer ended at 41 s with a draft in the editor: nothing started and the draft stayed. Once deleted, the turn started by itself and told what the report said.
- An independent check ran 600 random sequences of ends, keys, questions, views and `/new` (1,484 reports): none was lost or given twice, and no turn started over something of the person.

### Logging in with an API key (2026-12-30)

David asked for `/login` for Amazon Bedrock, with an API key, as gentle-shell has, keeping the AWS credentials as they work; Anthropic comes next, only with its package, so what can be logged in to is a list of one. Until now a key meant `AWS_BEARER_TOKEN_BEDROCK` in the environment, which every command inherits.

- **Approved by David.** The key is pasted hidden and checked before it is saved, in `~/.xsidian-shell/credentials.json`, which only the user reads. Commands do not get it and the agent is blocked from reading the file, by rules that are not a sandbox: a command written on purpose can get to it. It is used only after `/login`, `/logout` goes back, and `--profile` wins over it.
- **The order:** `--profile`, the saved key, then what there was (`AWS_BEARER_TOKEN_BEDROCK`, `aws.profile`, the AWS chain). The key wins over `aws.profile` because the person gave it later and on purpose. `resolveModel` carries it, so every agent, the commands of the line and the list of `/model` follow it. A profile is still given to the clients, for its region.
- **The clients take `token` and `authSchemePreference: ['httpBearerAuth']`** (`adapters/bedrock-auth.ts`): nothing is signed, no credential is looked for and it wins over the variable of the environment, as tests against a server of their own check. The `apiKey` option of Strands is not used: it signs first, so it needs AWS credentials.
- **Checked with `ListFoundationModels`,** which spends no tokens. Refused is a 401, or a 403 that names the key, the bearer token or the authentication, judged without the key or the mark left in its place, which a server may write back. Confirmed with Amazon Bedrock and made-up keys on 2026-12-30, all 403 `AccessDeniedException`: `Invalid API Key format: Must start with pre-defined prefix`, `Authentication failed: Please make sure your API Key is valid.` and `Bearer Token has expired`. A 403 `is not authorized to perform` is about what the key may do, and it, any other error and no network make it unchecked: saved only on yes, default no.
- **In the file** (`adapters/credentials.ts`, the only one that touches it): strict, apart from `settings.json`, which `/model` rewrites whole. Written to a temporary file and renamed, 0600, in a folder made 0700. A link is not followed. A key with anything but visible ASCII is not taken, as the error of an HTTP header writes its whole value. Every error of AWS has the key taken out, as a proxy could echo it. A file that cannot be used is said and left out.
- **The policy also blocks** what takes the file without naming it (`adapters/key-reach.ts`): a pattern that reaches it, and reading or copying recursively from the home, above it or from `~/.xsidian-shell`, following `cd` and the `-C` of `tar` and `git`. Filters that leave the key out are honored, so ordinary searches go on. The name alone was already blocked, and already refused by the other tools.
- **An independent check of the same day** got a key typed outside the hidden field (`/login=KEY`) to the model, printed it with `grep -r x ~`, and found a temporary file left by a killed save. So: a text with the shape of a key (`ABSK…`, `bedrock-api-key-…`, `AWS_BEARER_TOKEN_BEDROCK=…`, 20 characters or more) is not taken from a message, an answer or an argument; `/login…` and `/logout…` are the command whatever follows; leftovers are removed on the next save and `/logout`; and a `~/.xsidian-shell` others can write to loses that permission. Taken away and not refused, as a umask of 002 makes such folders.
- **A run that fails** says when the saved key was refused. An expired `aws login` is told apart by the name and the exact words of the AWS provider, and says that `aws login` or `/login` mend it.
- **Known limits.** The key is on disk in clear, as Pi and the AWS CLI keep theirs. The policy reads text and is not a sandbox: **a command the agent writes on purpose can get to the file**, with a variable, a script, a link, a `find` or a list piped in a way the rules do not follow, or a program or option they do not know, and so can the code of a package. A key of another shape is only caught after `/login` or `/logout`. `--profile` does not win over `AWS_BEARER_TOKEN_BEDROCK`, as before `/login`: the SDK takes the variable first. A refusal worded otherwise than those above is shown as AWS wrote it, and the check calls it unchecked. The program was tried only with a server of the tests.

### The login of a package (2026-12-30)

David asked for Anthropic in `/login` only with `xsidian-claude-bridge` installed. That package has no key: it uses the Claude Code of the person, and its login.

- **A provider may bring a `login`** (`ProviderLogin` in `extensions.ts`): a name, what to do, and a `status()` that says whether the person is logged in. `/login` lists those of the installed packages, says their state and looks again when asked.
- **The host takes no secret for a package** and offers it no place to keep one. A package that needs a key uses what its program or its environment variable already does.
- **Only on the screen.** `xsidian-shell login` loads no code of a package, as `doctor` and `packages` do not, so it lists Amazon Bedrock alone. `/logout` does not touch the login of a package.
- The bridge asks `claude auth status --json` and gives only the kind of account: the answer also has the address and the organization of the person. To log in it says to run `claude auth login` in another terminal, as that opens a browser and asks things of its own.
- What a package says is cleaned, waited for 15 s at most, and one that fails is told with its reason.

### An easier login (2026-12-31)

David installed `xsidian-claude-bridge` and `/login` did not list it, and after pasting an API key something still seemed to be missing. Approved: sign in with `aws login`, say after a login what is missing, and always list Claude.

- **Why Claude was not listed:** npm had 0.1.0 of the bridge, published the day before it got its `login`, and `/login` left out a provider without one, saying nothing. Now Claude is always there, and says which case it is: the command line, which loads no package, no package, one that did not load, or an old one. It is the only package the program names.
- **`aws login` is run, not copied** (`adapters/aws-login.ts`): it already has the browser, the way over SSH (`--remote`), the renewal and the file, and the AWS SDK reads its sessions. What it asks varies, so it gets the real terminal: `Front.lend` stops the screen and draws it whole again after. Its errors are kept too, as that covers them.
- **Four things that would have broken it.** The browser `aws` opens may keep its error stream, so the wait is for `aws` to end and not for the stream: found by both reviews. Ctrl-C reaches both programs, so ours does not listen to it meanwhile. The SDK remembers `~/.aws/config` as it first read it, so it is read again with `ignoreCache`, which is why `@smithy/core` is a dependency of its own: it has to be the same copy the clients use. A saved key goes before the session, so its removal is offered.
- **What is missing after a login** (`readiness` in `models.ts`) comes from the list of `/model`: enabled, not enabled or not in the region. It is a statement and stops nothing, as AWS enables some models at their first use.
- **Known limits.** Tried with an `aws` of the tests on a pseudo-terminal, not with a real sign-in. An explorer in the background that starts a command while the terminal is lent listens to Ctrl-C again, and one that ends then leaves its listener. A model whose availability AWS does not tell counts as enabled, as in `/model`. A program `aws` left running that writes an error after it ended finds the stream closed, which ends one that does not ignore that signal; browsers are known to ignore it, not tried. The limit of the check does not stop a `credential_process` that hangs, so the program ends when that does.

### Writing while it works (2026-12-30)

David asked to write while it works. The editor stays on the screen, Enter queues the message, and it is sent when the turn ends.

- **A queue, not steering.** A message is not handed to the turn that runs: R1 and the review judge what was changed against one message, and a second one in the middle would leave neither. Each queued message is a turn of its own, commands included, and no turn of reports starts while one waits.
- **The questions are protected.** A key typed for the message must never answer a question nobody read. A question that opens in a turn or over a draft takes no key but Ctrl-C until a second without keys, counted from when it opens. At first an empty editor had no wait: in an independent check a message begun just as `/resume` asked had its Enter taken as "Continue". Only a question within a second of sending its command, such as `/model`, or of answering the one before, is answered at once, and never in a turn: the review found that one of a queued `/logout` was not protected. The cost is a second before each approval in a turn.
- **The spinner is under the editor** (replaced on 2026-12-31, see "The bar over the message"). It changes all the time, and above a tall draft it could be out of sight, where pi-tui draws everything again and clears the scrollback.
- **Back to the editor, not sent,** after Esc and after a turn that ends on an error: they were written for one that was to go well. A run that fails is told in its reply and throws nothing (`core/phases/work.ts`), so `cli.ts` looks at both, and at a large change that did not finish. After Esc what is sent later is queued and sent. A message that may hold a key is shown as `…`, is not kept in the history of the editor and is never put back.
- **Known limits.** The editor takes 3 rows under the history, and more with a long draft, so a window that changes while it is out of sight, which clears the scrollback, happens in taller terminals than before. While several agents work an empty editor is not shown, which keeps the 24 rows three explorers that fail needed. After checks that fail what was queued is sent. Keys pressed while a question waits are dropped, though the draft stays. Ctrl-C and `/exit` drop the queue. Tried without tokens: the real program on a pseudo-terminal, with a package model (`test/cli.test.ts`). Not tried with Bedrock.

### Models and profiles (2026-12-30, branch `feat/profiles`)

David asked for something like `/gentle:commands` with one entry for now, to give each agent a model and an effort and keep them as profiles (`/gentle:profiles` of gentle-shell is the reference). Phase 1 of three, approved alone. David's answers: profiles first; `/model` changes only the conversation, in this session; no agent is listed that does not run today.

- **The agents, against gentle-shell.** We have its orchestrator (the agent of the screen), explore, worker and verify. Triage and plan are ours. The four review lenses, the refuter, the validator and judgment day are not there: phases 2 and 3, each to be approved. Decided for them: only the lenses the risk of a change touches, the refuter only with a blocker, and judgment day last, with a command of its own.
- **Precedence:** `/model` (conversation), the profile used in the session, `--model`, the project, the default profile, the default model. A profile used in a session is chosen later and on purpose, so it goes over the flag and the project; the default one is a habit, so it goes under them. It counts for a request and `resume`, which say so.
- **The effort follows the model of its row.** A level is chosen for a model: families take different ones and it changes what a call costs. When `--model` or the project replaces that model the effort is not sent. A row without a model gives it to whichever is used.
- **Where `efforts` comes from:** `reasoning` and `thinkingLevelMap` of pi-ai 1.12.0, only where the shape of the request is known (Claude, OpenAI and the models with a map of their own). `off`, `xhigh` and `max` only when the map names them, none that it maps to `null`, and `minimal` is left out, as it is sent as `low`. Ergo, the default model, has none. To update the list, do the same and check the shape of a new family in `effortFields` (`adapters/strands/agent.ts`).
- **A table and a window over it (David, after seeing the first view):** the line of the columns is a row that stands for every agent, the orchestrator included, in place of an `All agents` row. Enter and `e` open a small window over the table, the efforts one under another, and what is not saved has another color and a `*`.
- **The window is composed by columns** with `sliceByColumn` of `pi-tui`. Its `compositeTuiLine` puts the column a cut wide character leaves at the end of the line, which moves what follows the window.
- **The view** edits a draft. `s` writes it, and applies it if it is in use; `u` applies and writes nothing; `d` writes, makes it the default and uses it as `u` does. Applying goes first and writing after it, so a model that cannot be opened writes nothing, and a write that fails puts the session back. Only the model of the conversation is opened then.
- **One thing per part:** `tui/profiles.ts` is the view, over functions it is given; `adapters/profile-session.ts` what they do; `screen.cover` opens any view of a caller.
- **Tried on Bedrock** (2026-12-30, approved by David, about 0.05 USD without the runs that failed; `runAgent` with a tool and a structured answer, not the screen). Kimi K3.1 answered with `off`, `low`, `max` and none, its last turn forced. The gpt-oss models took `low` and `high`. With only 3 turns most of their runs ended without an answer, with an effort or without one, as they ask for one tool a turn. With 8 turns 14 of 15 runs answered: gpt-oss-120b with `high` did not, in its only run. The 20B ones wrote 5,874 and 14,842 tokens with `high`, against 100 to 360 with `low` or none.
- **Not tried:** Claude, GPT-5 and later, and GLM-5.3, which the account does not have. Strands takes `thinking` out of a call that forces a tool, which is how the last turns get their answer, so whether Bedrock takes the other fields of a Claude then is still not known.

### What was loaded, under titles (2026-12-30, branch `feat/startup-sections`)

David asked for the opening of the screen to look as that of Pi: `[Context]`, `[Skills]` and `[Extensions]`, each with its content below.

- **Only the screen.** A request and `resume` keep their lines (`Skills: a, b`), which are part of their output. `readPackages` takes how to say it, so both read the packages the same way.
- The notes are shown by their path. Pi reads several files, and here it is still the first one there is.
- **No `[Prompts]`.** xsidian-shell has no prompt templates, so there is nothing to list.
- The titles without content are left out, except `[Context]`: a project without notes is worth knowing. That the code of the extensions runs with all the permissions of the person is still said.
- The warnings come after the three parts, not between them.

### Lenses, refuter and validator (2026-12-31, branch `feat/review-lenses`)

Phase 2 of "Models and profiles". David approved it with "haslo como gentle-shell", after a table of ours from risks to lenses was compared with it and had left `risk` out of the changes of a contract.

- **Chosen, not mapped.** gentle-shell has no table: an agent chooses by the consequence of a mistake and gives a reason. Here `verify` does, as it has seen the whole change and did not make it. The code takes only the names there are, each once, and runs all four when none is left, as gentle-shell does with a high risk. So a model may choose fewer lenses than it should, but not skip the review, nor approve through them.
- **`verify` stays.** The lenses only read: it is the one that probes, judges the requirements and writes tests. They get the first message it got, not its answer.
- **The refuter can only lower a blocker, and only by saying `refuted`.** Left out, in doubt or failed, it still blocks. With several answers on one, any other wins. It gets no blocker of `verify` when a blocking test failed as the program ran it: a reading does not undo what was seen. Tests do not say which finding they show, so one keeps them all.
- **A lens that fails** makes the review inconclusive, and the check of a correction does not make up for it, as no lens reads a correction.
- **No lenses in the final review:** its risky tasks had them, and gentle-shell never gives its native review the accumulated branch.
- **Models.** An agent of a review that says nothing follows `verify` at each level of the precedence, so a profile saved before gives them what reviews already had. The model of the old `/model` is not written for them.
- **Known limits.** The lenses read the project and not the copy, so they do not see the tests `verify` wrote there. A change whose risk nobody names is not reviewed, so no lens helps it ("The risk of a message on the screen"). A `profiles.json` with one of the new rows is refused by an older xsidian-shell.
- **Tried on Bedrock with Ergo** (2026-12-31, approved by David), the agents of the review alone, from a script and not from the screen:
  - A toy repository, a function that deletes without looking at the owner: rejected by `verify` and both lenses it chose, the blocker upheld by the refuter, and approved by the validator once corrected, 0.074 USD in all. The same change done well was approved with three lenses, 0.041 USD.
  - The refuter alone, on a blocker that was true and three that were not: the true one stood in 3 runs of 3 and the false ones were refuted. With the owner check in place it refuted that one too, 3 of 3. About 0.01 USD a run.
  - The four lenses on a real change of this repository (20,000 characters of diff, "The thoughts of the agents"): none ran out of turns (6 to 9 of 12), none was throttled, 301 s, and **0.11 to 0.14 USD each, 0.51 in all**: a lens on a real project costs more than a whole review did before. Two called a blocker the limit of GovCloud that section already tells.
  - Not tried: a whole request with them, other models, and a large diff. The turns and the reading budget stay as they were: one change is not enough to move them.

### The thoughts of the agents (2026-12-31, branch `feat/show-thinking`)

David asked to see what the agent thinks. Decided by David: always whole, as in gentle-shell, in italics and with a color, for every agent.

- **Where:** those of the conversation go to its history. Those of the other agents are in their card once opened with Ctrl+O, and in `/agents`: a closed card shows only steps. The command line shows none, as it shows no words between tools either.
- **Each thought is told when it is whole**, not word by word, and at once: unlike the words of a turn, it can never be the answer.
- **Claude from 4.6 is asked for `display: 'summarized'`.** Without it the newer ones send the block empty. Taken from pi-ai, which leaves it out on GovCloud, where it is refused. **Known limit:** the catalog has no Claude of GovCloud (`us-gov.`), so none gets an effort, but an id without a region, used with an effort in a GovCloud region, would be refused.
- They are text of a model, so they are cleaned like the rest.
- **Tried on Bedrock** (approved by David): one run each with a tool. Kimi K3.1 and gpt-oss-120b, with `low`, gave their thoughts; Ergo gave none. Then the real screen on a pseudo-terminal with Kimi K3.1 and no effort, about 0.05 USD: the thoughts of the conversation were in the history, and those of the explorer it delegated to in its card with Ctrl+O. **Not tried:** Claude, which the account does not have.

### A shape for each kind of tool (2026-12-31, branch `feat/tool-styles`)

David asked for the looks of gentle-shell, and to know when the model reasons without showing it. Read in its code: there the shape depends mostly on a setting (a bar with a background by default, the rounded card as an option), not on the tool. Decided by David: ours says what kind of tool it is.

- **A bar for what only looks, a card for what edits or delegates, a block for commands and the rest.** The windows of the other agents and the summary stay as cards.
- **A block shows the last 5 lines and what it took**, as the bash of Pi. The time of an open question is left out, as it is of the person, also for a tool that ran meanwhile. A call refused, blocked or left in the background says no time.
- **The background is painted only over a dark one**, which the terminal is asked for (OSC 11) as the screen opens. The rest of the colors are those of its palette, which read on any; a fixed background does not. No answer, no background.
- **`[Reasoning redacted]` only when a hidden block came**, once a turn. A model that sends none, as Ergo, may not have reasoned, so nothing is said of it.
- **`Thinking...` is under the history, not in it**, while the model of the conversation is waited for. The other agents have their window and the spinner.
- **Not tried:** a real model that hides its thoughts, nor how the backgrounds look on a real terminal.

### The bar over the message (2026-12-31)

David asked for the messages and the movement gentle-shell has in the bar of its input, `Working` and `Waiting for input`, and for `Working` to be over the input and not under it.

- **The upper rule of the editor is the bar** (`tui/bar.ts`): `─ ✿ Working… (Esc stops, Ctrl-C quits) ───`. It takes no row of its own, so the message has two rows fewer under it than with the spinner. The step comes from the clock and not from how many times it was drawn, as in gentle-shell, so what else is drawn does not speed it up.
- **Still while it waits**, as there: nothing is written to the terminal while nobody does anything.
- **This reverses "The spinner is under the editor".** Its reason stands: a line that changes above what is in sight clears the scrollback. The editor shows only part of a long draft, so the bar is out of sight only in a very short terminal, and there the plain rule is drawn, which does not change.
- **One row, cut with `…`:** with an agent at work the list of keys may lose its end in 80 columns, where the spinner went on over a second row.
- Left out: the names of the phases (`exploring…`) and the hint inside an empty input.
- **Not tried:** how it looks on a real terminal.

### Judgment day (2026-12-31, branch `feat/judgment-day`)

Phase 3 of "Models and profiles", after the skill of gentle-shell with the same name. David approved the plan with its three recommendations: only on the screen, the correction asked about once, and judges that only read.

- **Apart from the review.** `/judge` runs for any change, risky or not, and only when it is written. It neither uses nor replaces the verdict of a review, and does not change what `/commit` allows.
- **Two blind judges and no refuter**, as gentle-shell. One blocker of one judge is enough, and they are not matched: two that say the same are both listed, each with its id. Severities are ours, `blocker` for its BLOCKER and CRITICAL and `advisory` for the rest.
- **The second look adds no findings.** What a correction broke is said as `regression` of the blocker it was made for. A blocker is solved only when both judges answer `verified`; one left out stands.
- **`regression` in round 1 of something already solved in it** goes unseen in round 2, which looks only at what stands. As in gentle-shell.
- **The change is read again after the checks**, as one may rewrite files. The files a check makes are left out.
- **From where:** always the commit shared with what is named, so that what the default branch got meanwhile is not taken for a part of the change.
- **Known limits.** `since` works by whole files, so when a corrected file already had changes the second look gets them mixed with the correction. Two judges with the same model tend to miss the same: the rows are there to give them different ones. A `profiles.json` with one of the new rows is refused by an older xsidian-shell.
- **Known limit:** when a judgment breaks with an unexpected error, a file that a check had rewritten is taken for an unfinished change, and `/commit` refuses it.
- **Tried on Bedrock with Ergo** (2026-12-31, approved by David), on the real screen in a pseudo-terminal, 0.47 USD in all:
  - A toy repository, a function that deletes without looking at the owner: both judges blocked it, one correction with its tests, both verified it, `APPROVED`. About 0.03 USD and 31 s, twice; the second time it was committed with `/commit`.
  - The same change done well: nothing found, `APPROVED`, 0.012 USD.
  - The change of "The thoughts of the agents" (20,000 characters of diff, no checks): `APPROVED`, with one advisory note from each judge, both the limit of GovCloud that section tells. Two lenses had called it a blocker. 0.40 USD, 0.19 and 0.21 each, and 8 minutes, as judge A took 8m09s and judge B 2m15s.
  - Not tried: a second round, two different models, a large diff.

### Saving the conversation (2026-12-31, branch `feat/save-conversation`)

David asked to use more of what Strands gives instead of copying gentle-shell, and took saving a conversation out of "Out of scope for now". He approved this plan and its decisions the same day. What is said of the SDK was read in 1.29.0 and not run.

**The rule for the pieces of Strands.** The mechanisms are of Strands; permissions, flow and verdicts are ours. Something new looks first at what Strands has. Something that works is replaced only if that deletes code and loses no guarantee. By that rule:

| Piece | Decision | Why |
|---|---|---|
| `takeSnapshot` and `loadSnapshot` of the agent | Use | They turn the messages into JSON and back, summaries included |
| `SessionManager` | No | As an agent starts it puts the saved messages over the ones given to it, and `use` and `summarizeAt` open a new agent with the history of the last one. It also writes a file apart from our state, and the two could disagree |
| `HumanInTheLoop` | No, as before | `verify` commands do not pass through Strands, and its question shows the input without `visible` |
| `makeSubagent` | No | `phases/delegate.ts` exists. The child gets no hooks of ours, and the tool gives it no turn limit of its own |
| `Todos`, `AgentSkills`, `GoalLoop` | No | They do less than ours: no `blocked`, `dropped` or notes; `disable-model-invocation` ignored; no checks from before the change |

**What is saved,** in one file for each conversation, with a version and a strict Zod schema:

- The messages, from `takeSnapshot({ include: ['messages'] })`. Not the system prompt, which each message sets again.
- The tokens they take of the window, and the model.
- The task list.
- Of `core/chat.ts`, in two halves. The words of the conversation: what the person said, `lastMessage`, `wanted`, `decided`, `note`. What `/commit` goes by, which is of the project (see "After the verification"): `pending`, `theirs`, `byChecks`, `unjudged`, `unreviewed`, `moved`, `broken`, `blocked`, and of `last` only what `/commit` reads.
- In each half, the commit of `HEAD`, the branch and a hash of the diff of each uncommitted file, to know if the project moved.

**What is not saved:** approvals, which are asked again; the result of the checks, which run again; background commands and explorers, which end with the program. The agent is told that those ended.

**Where:** `~/.xsidian-shell/conversations/<hash of the project root>/<id>.json`, outside the project so that it is never committed. Written to a temporary file and renamed, 0600, in folders 0700, and a link is not followed, as `credentials.ts`. One adapter alone touches them.

**When:** after each message, also a stopped or failed one, once `close()` has repaired the history; and after `/commit`, `/compact`, `/judge` and a large change. A save that fails is said and does not stop the conversation. If the file is no longer the one last written, because another terminal has the same conversation, it goes on in a new file.

**Going on with one:** `/resume` is already for large changes, so `/continue` lists the conversations of this project, newest first, and `--continue` opens the last one. `/new` starts another file and keeps the old one.

- **The project is as it was:** everything goes on, `/commit` included.
- **It moved** (another commit or branch, or a file with another hash): the agent is told which files to read again. A changed file that was pending counts as unreviewed, and `/commit` refuses until a message has it checked.
- **What a review blocked stays blocked** in both cases, by the same rule as today: until a review finds it fixed or its files have no changes.
- **Another model:** the thoughts are left out, as `/model` does. A model of a package that keeps the conversation on its side cannot go on with it, and that is said.
- **A file that is broken or of another version** is said, not opened and not overwritten.

**Safety.** The file holds in clear what the agent read and what commands printed, so a secret printed by a command may be in it. The tools of the agent and `command-policy.ts` refuse the folder, as they do `credentials.json`: otherwise the agent could read other projects or remove a block. The same known limit holds: the policy is not a sandbox. A text with the shape of a key is taken out before it is written. Nothing in the file grants a permission.

**Decided by David:**

1. Saved by default, said on opening, with a setting to turn it off: its main use is a terminal that closed without warning.
2. Kept 30 days, and at most 20 for each project, deleted as the screen opens. `/continue` can also delete one.
3. The names are `/continue` and `--continue`.

**Slices,** each test first and with its commit:

1. The state of `chat.ts` and of the task list out and back in, in core, with the rule for a project that moved.
2. The messages out and back in, in `strands/session.ts`, with a summary, a failed run and a change of model.
3. The adapter of the files, and the folder closed to the agent.
4. `/continue`, `--continue`, the setting, the deleting, and `README.md`.

**Done when** the program is killed after a review blocked a change, opened again with `--continue`, and `/commit` still refuses, with the task list and the history in place.

**Built** (2026-12-31), as planned, with these points decided on the way:

- **`adapters/saved-session.ts` joins the parts:** the body of the file, when it is written and how one is gone on with. `cli.ts` only wires it. The body also has `ended`: the background commands and explorers running as it was saved, and the reports nobody had been handed.
- **Going on with one is whole or not at all.** Its tasks and messages are tried and the tree is read (`chat.restoring`) before the conversation in course is reset. If it could not be saved, another is not opened, as that would lose it.
- **What ended is told through the note of `chat.ts`,** once, with the next message. A command that still runs in this program, as after `/new`, is not named.
- **The setting is `/autosave [on|off]`,** a command of its own as `/autocompact`. Turning it on saves at once.
- **`/continue` asks twice:** which one, and then whether to open or delete it, so no key deletes by mistake.
- **The word `continue` alone is still a message,** unlike the other names of commands: it is what one writes to have the agent go on.
- **A signal waits for a save in course,** up to 2 seconds. `jobs.ts` ends the program through the same function, or a server left running would have cut it.
- **A failed save is said once for each reason,** and again after one that worked. The name of the temporary file is not part of the reason.
- Tried without tokens: the real program on a pseudo-terminal with a package model, killed after a review blocked a change and opened with `--continue` (`test/cli.test.ts`).

**Known limits:**

- A program killed in the middle of a message goes back to the message before. What that message had newly changed is in the tree and is not taken by `/commit`. Ctrl-C while a command of the agent runs ends at once, and so does this.
- Closing the terminal during a save also reaches the Git commands it runs, so it may fail and leave the one before.
- With saving turned off, a file saved before keeps its older state: a later block is not in it. Each screen that opens still takes that state, so a block solved since is back. `/autosave off` does not reach a screen already open elsewhere, which goes on saving.
- A Git repository rooted above the home folder could show the files to the read-only agents. As with the key, `ls` of the folder in the shell is not refused.
- Each save writes the whole conversation again and runs Git once for each uncommitted file, so it takes longer as they grow. Measured by the verifier: 1.5 s with 150 uncommitted files and 3 s with 600. A signal waits 2 s, so then the last message may be lost, with the file whole.
- A secret that a command printed stays in the file unless it has the shape of a key of Amazon Bedrock.
- Two terminals: a screen that opens takes the state saved last. What only the other one blocked is not in it until its conversation is opened with `/continue`.
- A file that cannot be read for a moment counts as changed by another program, so the save goes on in a new one, and `/continue` lists it as broken. If the newest cannot be read as the screen opens, it is said, and what it held back is known again only by opening it with `/continue`.
- What a killed save left (a `.tmp` file, removed as the screen opens once it is a minute old) is reached by a search from above that leaves out the key and `*.json`.
- A state older than 30 days is deleted with its file: nothing of it is left to commit, and what it blocked is forgotten.

**After the verification** (2026-12-31). An independent verification of the built program met S14 and found S4 broken: a block, an unfinished change or a commit message could be lost or swapped by closing and opening again.

- **What `/commit` goes by is of the project,** as `/new` already treated it. Every opening of the screen takes it from the newest readable saved conversation (`chat.inherit`), with the rule of a project that moved, and none of its words. Every save then holds it whole. `/continue` changes words, messages, tasks and notes.
- **Telling a solved block from a forgotten one.** Each saved state has a stamp, a hash of what it holds and of the stamps it came from, and lists those (the last 500). Opening a conversation whose stamp is the one in use, or in that list, takes nothing of its `/commit` half: the one in use had all of it, so what is gone was solved. A stamp that is not there (a file deleted, another terminal, saving off) is taken along, and only holds back more: the sets are added, the block stays, an unfinished status wins, and a commit message that does not cover both sides is dropped.
- **What moved does not finish what was unfinished.** Files carried into a message because they moved while closed made its outcome the last change, even when the agent changed nothing. Until a review concludes on them, such a message replaces the last change only when that one could be committed, and its approval lifts no block: a chat never closed would not run that review. So a block on a file fixed by hand while closed stays until the agent changes something and a review approves it, or the person commits it. What the agent changed is read as it answers, so that the format command does not count.
- **With nothing said,** as after `/commit` or `/judge` on a new screen, the `/commit` half goes into the newest saved conversation, whose words stay. With none saved, one titled `(nothing said)` is made if there is something to commit, holding only that half. Deleting a conversation from `/continue` keeps it the same way, with none of the words or messages of the deleted one.
- **A second verification** found three more, fixed test first: deleting a conversation with saving off lost a block, so a deletion always writes the `/commit` half; how a change of another conversation ended was still counted once its files were committed by hand; and `--continue` did not say what was left to commit. A chat never closed gave the same as before this branch in 194 random stories of 30 steps.
- **The native review** approved it in parts by area (2026-12-31), with notes that did not block. Fixed from them, test first: a deletion keeps the `/commit` half elsewhere before the file goes, and does not delete when it cannot; the conversation in course keeps its file when another is deleted; a filter that leaves out only some names, as `--exclude='0*'`, no longer counts as leaving all conversations out; `/commit` no longer says there is nothing to commit after a change that broke. A save is also synced to the disk before it replaces the last one.
- **Tried on Bedrock with Kimi K3.1** (2026-12-31, approved by David), on the real screen in a pseudo-terminal, about 0.10 USD: a change with its test seen to fail, SIGKILL, `--continue`, a question answered from what was said before without a tool, and `/commit` on a new branch. Bedrock took the saved messages back with their 7 thoughts, and read most of them from its cache. Before it, with an expired AWS session, the failed message was saved and gone on with. **Not tried:** Claude, whose thoughts carry a signature, as the account does not have it.
- **The first read does not wait for the opening.** What is typed before it is dropped, so `cli.ts` reads at once and hands the message on when the saved state has been taken.
- **A differential test** (`test/saved-differential.test.ts`) plays random stories on a screen never closed and on one closed and opened again, and fails when the second accepts a commit the first refuses. It found the loss with nothing said and nothing saved, and the block lifted by the review of what moved. It does not play deletions, two terminals or saving turned off.
- **Smaller ones:** a key is not taken out of the signature or the redacted content of a thought, which are binary and checked by the provider; the fields of saved blocks are checked, as Strands takes them as they come; `--continue` with only broken files says they cannot be read; `tidy` goes on past a folder it cannot read; `~name/` of the user of the home counts as `~` for the key and the conversations (18,135 commands compared with the policy before: 876 differ, all of them in that form, now blocked); controls that turn the direction of a saved text are shown.

## Resume a document in gentle-shell

`gentle-shell` runs apart from Pi, in `~/.gentle-shell`, and uses the AWS credentials of the terminal.

```bash
npm i -g gentle-pi            # once; needs Pi 1.2.0 or newer
cd <project>
env -u AWS_BEARER_TOKEN_BEDROCK AWS_PROFILE=default AWS_REGION=us-east-2 \
  gentle-shell --model amazon-bedrock/global.amazon.ergo-1.0
```

Then ask: `Resume the feature in odd/tasks/<feature>.md`. It spends tokens.

## Out of scope for now

Parallel writers, an HTML canvas for screens, a terminal UI beyond the simple screen and its status line, memory across sessions, MCP, the themes and prompts of packages, the tools and commands they could add ("Packages with code" adds models only), the extensions of Pi (see "One engine"), providers of models built in besides Amazon Bedrock, and AWS deployment.

## Technical decisions

- **Base:** strict TypeScript and Bun 1.4.5 or later. `@strands-agents/sdk` 1.29.0 pinned, **without the harness**: most of what it adds would have to be turned off, and its dependencies complicate the executable.
- **Provider:** AWS Bedrock with `BedrockModel` and an AWS profile, or since 2026-12-30 an API key saved with `/login`. Default model: `global.amazon.ergo-1.0`. Others come only from [packages](#packages-with-code-2026-12-29-branch-featpackage-extensions) the person adds.
- **Validation:** Zod 4.
- **Terminal:** simple questions with `@clack/prompts` on the command line; `@earendil-works/pi-tui` 1.12.0 for the screen.
- **Tests:** `bun test`, with fake runners and a scripted Strands model. Tests spend no tokens.
- **Distribution:** executable built with `bun build --compile`. The target machine needs Git, but neither Node nor Bun.

## Architecture

```
src/
  cli.ts              reads arguments, creates the adapters and connects them
  core/               the rules of xsidian-shell
    project.ts        Project interface: list, search, read
    chat.ts           the conversation of the screen: each message checked like any change
    background.ts     the explorers left working: which run, and each report handed over once
    saved-chat.ts     what is kept of a conversation between two runs of the program
    doctor.ts         diagnostics
    errors.ts         errors with a message for the user
    schemas.ts        Zod contracts
    agent-runner.ts   AgentRunner interface and token counts
    flow.ts           the flow, readable in one file
    large.ts          the large route: plan, approval, task by task, resume
    task-document.ts  writes and reads odd/tasks/<feature>.md
    route.ts          triage data to route
    context.ts        project notes and file outline for the prompts
    phases/           one function per step: triage, explore, plan, work, verify, lenses, final, delegate
  adapters/           everything that touches the outside world
    strands/          agent.ts, session.ts, window.ts, tools.ts
      coding-tools/   the tools of the screen's agent
    open-files.ts     what that agent reads: everything but secrets
    edit-match.ts     how its edits find their text
    git-project.ts    GitProject class: Git, disk and safety
    git-workspace.ts  GitWorkspace class: the only module that edits files for the worker
    git-history.ts    GitHistory class: the only module that branches and commits
    task-documents.ts reads and writes odd/tasks/
    command-policy.ts which commands run, ask or are blocked
    shell.ts          the only module that runs commands
    jobs.ts           the commands left running in the background: state, output and stopping
    conversations.ts  the only module that reads or writes the saved conversations
    saved-session.ts  what goes into a saved conversation, when, and how one is gone on with
    scratch.ts        the temporary copy where a review runs things
    probe.ts          what a reviewer is given to work on that copy
    config.ts         reads and validates xsidian-shell.config.json
    settings.ts       what was chosen with /autocompact and /autosave, in the home folder
    profiles.ts       the only module that reads or writes the file of the profiles
    profile-session.ts what the view of the profiles does to that file and to the session
    credentials.ts    the only module that reads or writes the key of /login
    aws-login.ts      runs `aws login` in the terminal of the person
    bedrock-auth.ts   gives the key to the Bedrock clients, words their errors and knows the shape of a key
    key-reach.ts      which commands take the saved key without naming it
    login.ts          /login and /logout, and which credential is used
    models.ts         lists the Bedrock models of the account
    catalog.ts        limits and prices of the Bedrock models
    bedrock-models.json  their list, a copy of pi-ai's
    packages.ts       the only module that downloads packages; keeps code only when the person accepts it
    extensions.ts     the only module that runs the code of a package: the models it adds
    skills.ts         reads a skill and writes the list an agent is given
    arguments.ts      reads the command line
    report.ts         formats the output
    pricing.ts        estimates the cost of a run
    task-store.ts     writes .xsidian-shell/
    terminal.ts       questions and approvals
    tui/              the screen: screen.ts, prompts.ts, choice.ts, search.ts, session.ts, status.ts, card.ts, agents.ts, jobs.ts, secret.ts, profiles.ts
test/
```

**The rule:** `core/` never imports `adapters/`, Strands, disk or terminal. It receives what it needs as a parameter. A test enforces it.

### SOLID

| Principle | In xsidian-shell |
|---|---|
| Single responsibility | One file per step; `cli.ts` only wires things |
| Open/closed | A new route is a new case in `route.ts` and its file |
| Substitution | The fake model satisfies the same interface as the real one |
| Interface segregation | `Project` only reads. Writing is another interface (phase 5), so an explorer cannot edit |
| Dependency inversion | Steps depend on interfaces, not on Strands or Git |

### Patterns

| Pattern | Purpose | Phase |
|---|---|---|
| Facade | `GitProject` hides Git, paths and safety rules | 1 |
| Adapter | Strands behind the `AgentRunner` interface | 2 |
| Factory | `createTools(access)` returns tools by permission: `none`, `read` or `write` | 3 and 5 |
| Factory method | The `create` of a provider of a package gives each run its own model | Packages with code |

Not used for now: Abstract Factory, Builder, Prototype and Singleton.

### Against over-engineering

1. An interface appears when it has two real implementations, the test fake included, or protects a safety boundary.
2. Apply DRY at the third repetition.
3. Classes only when there is state to protect. Steps are functions.
4. No inheritance of our own (except for errors), no dependency container, no empty folders.
5. Each file is created in the phase that needs it.

## Configuration

```json
{
  "aws": { "region": "us-east-2", "profile": "default" },
  "models": { "triage": "…", "explore": "…", "plan": "…", "work": "…", "verify": "…", "chat": "…" },
  "verify": ["npm test"],
  "format": "npx prettier --write --ignore-unknown",
  "exclude": [".agents", ".claude", ".engram", ".codegraph"],
  "contextWindow": 200000,
  "compactAt": 150000,
  "limits": { "triageTurns": 4, "exploreTurns": 15, "planTurns": 8, "workTurns": 40, "verifyTurns": 12, "probeTurns": 20, "chatTurns": 100 }
}
```

The limits are starting values, to adjust with real runs.

## Files in each project

```
xsidian-shell.config.json          committed to Git
odd/tasks/<feature>.md       large work only, committed
.xsidian-shell/tasks/<id>/         not committed
  findings.json              what the explorers found
```

- Detect the stack and commands of each project and confirm them with the person.
- Credentials come from environment variables or the AWS profile, and since 2026-12-30 also from [a key saved with `/login`](#logging-in-with-an-api-key-2026-12-30). Never from the configuration or the package.

## Safety

- The saved conversations of the screen are in clear text in the home folder, closed to the agents: see "Saving the conversation".
- The agents of a request reach only project files that Git does not ignore. Files that may hold secrets are never listed, searched or read.
- The agent of the screen reads any file that may not hold secrets (`open-files.ts`): see "The tools of the screen's agent".
- Writing (phase 5) refuses paths outside the project, inside `.git/`, sensitive files and links that lead out.
- File contents can steer a model, so no permission depends on what a model says.
- Only a command `command-policy.ts` finds delicate or destructive is stopped. It reads text, so it is not a sandbox. The question of a delicate command that names a path outside the project says so.
- A commit would run the project's Git hooks, and the worker can edit files they call, so xsidian-shell runs no hook.
- Only `adapters/git-history.ts` creates branches and commits. The worker has no tool for it.
- The code of a package the person accepted runs in the process, with all their permissions: nothing above limits it. Only `adapters/extensions.ts` loads it, only for a request, `resume` or the screen, and no model can ask for it.

## Strands and Bun notes

- **Without configured approvals, every tool runs.** xsidian-shell does not use `HumanInTheLoop`: `adapters/shell.ts` is the only way to run a command, and it judges each one first. A question must show the full command, because an approved command can leave the project.
- Strands runs the tools of a turn in parallel by default. The worker runs them in sequence.
- The whole conversation is sent again on each turn, so reading is bounded per agent, and the last 2 turns are kept for the answer.
- Reaching a limit without an answer counts as a failure, and its tokens are still counted.
- The metrics of an agent add up every `invoke`, so what one run took is what they grew by. `limits.turns` is per `invoke`.
- The tokens of a summary are not in the metrics of the agent, so `session.ts` wraps the `summarize` of the model to count them.
- A failed run leaves a message of the user last in the history, and the next one would follow it. Neither Strands nor its Bedrock model merges them, so the session closes each run with a message of the assistant.
- Without `archive: false` a `ContextManager` adds a tool of its own, to read back what it summarized. One serves only one agent.
- Refusing a tool and asking for the answer is not enough: in the reserved turns an `InvokeModelStage.Input` middleware sets `toolChoice` to `strands_structured_output`, and `structuredOutputSchema` so that a model without forced tool choice is asked in another way.
- Some models report cached tokens outside `inputTokens`, so input is the total minus the output.
- Ergo caches on its own and rejects explicit cache points (`cachePoint`), so xsidian-shell sets no `cacheConfig` (tried 2026-12-23). The `cached` count of a run is that automatic cache.
- A correct structured response may end with `stopReason: 'toolUse'`. Check `structuredOutput`, not `endTurn`.
- If `AWS_BEARER_TOKEN_BEDROCK` is set, the SDK uses it instead of the AWS profile. A `token` given to the client, with `authSchemePreference: ['httpBearerAuth']`, wins over the variable (2026-12-30).
- The Bedrock client uses HTTP/2.
- Build with `--no-compile-autoload-dotenv` and `--no-compile-autoload-bunfig`, so files of the project where xsidian-shell runs are not loaded.
- Run Git with `execFile` and separate arguments, never a shell string. Disable `core.fsmonitor`, a repository setting that runs commands.
- The Git configuration of the person changes what `git diff` prints. The diff given to a reviewer sets its own prefixes, `a/` and `b/`: with `diff.noprefix` or `diff.mnemonicPrefix` it named the files in another way, and the tests failed only on that machine (2026-12-31).
- Creating a file: `realpath` fails for a path that does not exist, so validate the nearest existing folder.
