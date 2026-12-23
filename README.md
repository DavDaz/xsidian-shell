# xsidian-cli

A minimal development agent for the terminal. It sizes each request and does what that request needs: answer it, make a small change, or plan a large one.

> **Status: in development (phase 4 being tested).** Today xsidian sizes a request, asks, explores and answers; it does not change your code yet. See [what works today](#what-works-today) and the [roadmap](#roadmap).

```bash
xsidian "add a budgets screen"
```

## Why it exists

Tools like Claude Code or gentle-shell cover long conversations. xsidian is the pocket version: one command, small, easy to carry to any machine, with a flow you can read in a single file.

**The model observes, the code decides.** Routes, permissions, limits and approvals are plain TypeScript.

## How it works

The two routes that write, small and large, arrive in phases 5 and 6. Today xsidian says which one it would take and stops there. The separate check of high-risk changes arrives in phase 7.

```
request
  → triage                 reads a little and reports what it sees
  → unclear?               asks you one question
  → not understood?        explorers read the code
  → only a question?       answers it
  → a decision to make?    asks you, with options
  → resumable from a diff? small: does it and verifies it
  → otherwise              large: writes a task document you approve, then works task by task
```

High-risk changes are also checked by a separate agent. The sizing follows the ODD workflow of [gentle-shell](https://github.com/Gentleman-Programming/gentle-shell).

## Requirements

- Git
- An AWS profile with access to models in Bedrock
- [Bun](https://bun.com) 1.4.5 or later, only to build

## Build

```bash
git clone <repository-url>
cd xsidian-cli
bun install
bun run build     # creates dist/xsidian
```

The executable needs neither Bun nor Node on the machine where it runs.

## What works today

```bash
xsidian "add a budgets screen"   # sizes it, asks or explores if needed, shows the route and exits
xsidian "where is the session checked?"   # answers it
xsidian doctor                   # checks Git, the configuration and the visible files; calls no model
```

Add `.xsidian/` to your project's `.gitignore`, then run xsidian from that project. A request goes in quotes and has at least two words. `--model`, `--region` and `--profile` are optional.

Every run prints the tokens and model turns of each step, the route and why it was taken. Questions are asked in the terminal; without one, xsidian says what is missing and stops.

The request, your answers, the file names, the start of `AGENTS.md` (or `README.md`) and the content the agents read are sent to Amazon Bedrock and spend tokens from your account. When the code needs a closer look, one explorer runs per focus, up to 3 in parallel, and what they found is saved in `.xsidian/tasks/<id>/findings.json`; a cited file that does not exist is marked. The terminal shows only the start of each summary.

To keep the cost down:

- Triage takes in at most 40,000 characters: file names, project notes and what it reads. A long file list is shown as folders with file counts.
- `read_file` gives 400 lines at a time, a tool result has at most 20,000 characters and each explorer reads at most 40,000 in all.
- The last 2 turns of an agent are kept for its report, which for an explorer lists at most 8 files, 5 conventions and 3 questions.

## Configuration

`xsidian.config.json`, at the root of your project, is optional. So is every field. Unknown fields are rejected.

```json
{
  "aws": { "region": "us-east-2", "profile": "default" },
  "models": {
    "triage": "global.amazon.ergo-1.0",
    "explore": "global.amazon.ergo-1.0"
  },
  "exclude": [".agents", ".claude", ".engram", ".codegraph"],
  "limits": { "triageTurns": 4, "exploreTurns": 15 }
}
```

| Field | Purpose | Default |
|---|---|---|
| `aws` | Region and profile | Your AWS environment |
| `models` | Bedrock model ID for each step | `global.amazon.ergo-1.0` |
| `exclude` | Folders or files xsidian never reads. A name matches at any depth; a value with `/` is a path from the root. It replaces the default list | `.agents`, `.claude`, `.engram`, `.codegraph` |
| `limits` | Maximum model turns per agent | `triageTurns` 4, `exploreTurns` 15 |

A terminal option wins over this file, which wins over the default. Never put credentials here.

## Security and privacy

- Agents only read files inside the project that Git does not ignore.
- Files that may hold secrets (`.env*`, private keys, `.npmrc`, credential files) are never listed, searched or read, even when tracked. The rule goes by file name: it does not detect a secret written inside a source file.
- **The code the agents read is sent to Amazon Bedrock.** Do not use xsidian on repositories where that is not allowed.
- When it can write (from phase 5), a small change will edit files without asking, only on a clean Git tree, and every shell command will ask for your approval. An approved command runs with your permissions.
- Large work (phase 6) will commit each task on a branch. xsidian never pushes.

## Roadmap

- [x] **Phase 0:** an executable that talks to Bedrock.
- [x] **Phase 1:** configuration, safe project reading and `doctor`.
- [x] **Phase 2:** classify a request.
- [x] **Phase 3:** review the code per focus.
- [ ] **Phase 4:** triage and routes, read only.
- [ ] **Phase 5:** small changes, the first useful version.
- [ ] **Phase 6:** large work: task document, commits and `resume`.
- [ ] **Phase 7:** a separate verifier for high-risk changes.

Details in [PLAN-CLI.md](PLAN-CLI.md).

## Development

```bash
bun check         # types and tests
bun run build
```

Tests spend no tokens.

Built with TypeScript and [Strands](https://github.com/strands-agents/harness-sdk).
