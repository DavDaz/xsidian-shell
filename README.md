# xsidian-cli

A minimal development agent for the terminal. It reads your code, proposes options and changes nothing until you decide.

> **Status: in development (phase 3 being tested).** Today `xsidian ping`, `xsidian doctor` and the classification and review of a request work. The rest of this README describes what comes next; see the [roadmap](#roadmap).

```bash
xsidian "add a budgets screen"
```

## Why it exists

Tools like Claude Code or gentle-shell cover the heavy work. xsidian is the pocket version: small, easy to carry to any machine, with a flow you can read in a single file.

**Code controls the flow, not the prompt.** Phases, permissions, limits and approvals are plain TypeScript. The model only works inside each phase.

## How it works

```
request
  → classify      frontend, backend or both?
  → review        1 to 3 reviewers read the existing code
  → propose       3 options with different approaches
  → you choose    or ask for changes, or cancel
  → task.md       what will be done, ready to edit
```

Up to phase 5, xsidian only reads your code. The only thing it writes is its `.xsidian/` folder.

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

## Commands available today

```bash
xsidian "add a budgets screen"   # classifies, reviews the code, saves the findings and exits
xsidian doctor    # checks Git, the configuration and the visible files; calls no model
xsidian ping --profile <profile> --region <region> --model <model-id>
```

A request goes in quotes and has at least two words. It sends the request, the list of file names and the content the reviewers read to Amazon Bedrock. One reviewer runs per focus, up to 3 in parallel. What they found is saved in `.xsidian/tasks/<id>/findings.json`; a cited file that does not exist is marked.

To keep the cost down, `read_file` gives 400 lines at a time, a tool result has at most 20,000 characters and each reviewer reads at most 80,000 in all. The last 2 of its turns are kept for the report, which lists at most 8 files, 5 conventions and 3 questions.

`ping` checks the connection with Bedrock and spends tokens from your account. Its three options are optional.

## Usage

1. Optionally, create `xsidian.config.json` at the root of your project.
2. Add `.xsidian/` to that project's `.gitignore`.
3. From that folder, describe what you need:

   ```bash
   xsidian "add a budgets screen"
   ```

## Configuration

Every field is optional. Unknown fields are rejected.

```json
{
  "aws": { "region": "us-east-2", "profile": "default" },
  "models": {
    "classify": "global.amazon.ergo-1.0",
    "review": "global.amazon.ergo-1.0",
    "propose": "global.amazon.ergo-1.0",
    "work": "global.amazon.ergo-1.0"
  },
  "verify": ["npm run lint", "npm test"],
  "exclude": [".agents", ".claude", ".engram", ".codegraph"],
  "limits": { "reviewTurns": 15, "proposeTurns": 15, "workTurns": 40 }
}
```

| Field | Purpose | Default |
|---|---|---|
| `aws` | Region and profile | Your AWS environment |
| `models` | Bedrock model ID for each phase. `ping` uses `classify` | `global.amazon.ergo-1.0` |
| `verify` | Commands that check the result (phase 7) | None |
| `exclude` | Folders or files xsidian never reads. A name matches at any depth; a value with `/` is a path from the root. It replaces the default list | `.agents`, `.claude`, `.engram`, `.codegraph` |
| `limits` | Maximum model turns per phase | 15, 15, 40 |

A terminal option wins over this file, which wins over the default. Never put credentials here.

## Generated files

`proposals.json` and `task.md` arrive in phases 4 and 5.

```
.xsidian/tasks/<id>/
  findings.json     what the reviewers found
  proposals.json    the 3 options
  task.md           the chosen option, ready to work on
```

## Security and privacy

- Agents only read files inside the project that Git does not ignore.
- Files that may hold secrets (`.env*`, private keys, `.npmrc`, credential files) are never listed, searched or read, even when tracked. The rule goes by file name: it does not detect a secret written inside a source file.
- **The code the agents read is sent to Amazon Bedrock.** Do not use xsidian on repositories where that is not allowed.
- From phase 6, every shell command will ask for your approval. An approved command runs with your permissions.
- xsidian never commits or pushes.

## Roadmap

- [x] **Phase 0:** an executable that talks to Bedrock.
- [x] **Phase 1:** configuration, safe project reading and `doctor`.
- [x] **Phase 2:** classify a request.
- [ ] **Phases 3 and 4:** review and propose.
- [ ] **Phase 5:** an approved `task.md`, the first useful version.
- [ ] **Phases 6 and 7:** implement on a new branch and verify, with 3 attempts at most.
- [ ] **Phase 8:** an HTML canvas for screens.

Details in [PLAN-CLI.md](PLAN-CLI.md).

## Development

```bash
bun check         # types and tests
bun run build
```

Tests spend no tokens.

Built with TypeScript and [Strands](https://github.com/strands-agents/harness-sdk). Flow inspired by [gentle-shell](https://github.com/Gentleman-Programming/gentle-shell).
