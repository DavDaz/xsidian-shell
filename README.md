# xsidian-cli

A minimal development agent for the terminal. It sizes each request and does what that request needs: answer it, make a small change, or plan a large one.

> **Status: in development (phases 0 to 3 done).** Today xsidian reads and reviews your code; it does not change it yet. See [what works today](#what-works-today) and the [roadmap](#roadmap).

```bash
xsidian "add a budgets screen"
```

## Why it exists

Tools like Claude Code or gentle-shell cover long conversations. xsidian is the pocket version: one command, small, easy to carry to any machine, with a flow you can read in a single file.

**The model observes, the code decides.** Routes, permissions, limits and approvals are plain TypeScript.

## How it will work (from phase 4)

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
xsidian "add a budgets screen"   # classifies, reviews the code, saves the findings and exits
xsidian doctor                   # checks Git, the configuration and the visible files; calls no model
```

Add `.xsidian/` to your project's `.gitignore`, then run xsidian from that project. A request goes in quotes and has at least two words. `--model`, `--region` and `--profile` are optional.

The request, the list of file names and the content the reviewers read are sent to Amazon Bedrock and spend tokens from your account. One reviewer runs per focus, up to 3 in parallel. What they found is saved in `.xsidian/tasks/<id>/findings.json`; a cited file that does not exist is marked.

To keep the cost down, `read_file` gives 400 lines at a time, a tool result has at most 20,000 characters and each reviewer reads at most 80,000 in all. The last 2 of its turns are kept for the report, which lists at most 8 files, 5 conventions and 3 questions.

## Configuration

`xsidian.config.json`, at the root of your project, is optional. So is every field. Unknown fields are rejected.

```json
{
  "aws": { "region": "us-east-2", "profile": "default" },
  "models": {
    "classify": "global.amazon.ergo-1.0",
    "review": "global.amazon.ergo-1.0"
  },
  "exclude": [".agents", ".claude", ".engram", ".codegraph"],
  "limits": { "reviewTurns": 15 }
}
```

| Field | Purpose | Default |
|---|---|---|
| `aws` | Region and profile | Your AWS environment |
| `models` | Bedrock model ID for each step | `global.amazon.ergo-1.0` |
| `exclude` | Folders or files xsidian never reads. A name matches at any depth; a value with `/` is a path from the root. It replaces the default list | `.agents`, `.claude`, `.engram`, `.codegraph` |
| `limits` | Maximum model turns per step | 15 |

A terminal option wins over this file, which wins over the default. Never put credentials here. Phase 4 renames the model and limit fields.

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
