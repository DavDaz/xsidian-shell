# save-conversation

The conversation of the screen outlives the program. Design and reasons: `PLAN.md`, "Saving the conversation".
Branch `feat/save-conversation`. No push nor merge without asking. No paid run without asking.

## Specs

- **S1 State of the chat.** `core/chat.ts` gives its state as plain data and takes it back, by a strict Zod schema in `core/saved-chat.ts`: what the person said, `lastMessage`, `wanted`, `decided`, `note`, `pending`, `theirs`, `byChecks`, `unjudged`, `unreviewed`, `broken`, `blocked`, and of `last` only what `/commit` reads. Also `HEAD`, the branch and a hash of the diff of each uncommitted file, never the diff.
- **S2 The project is as it was:** everything goes on, `/commit` included.
- **S3 The project moved** (another commit or branch, or a file with another hash): the agent is told with the next message which files to read again. A changed file that was pending counts as unreviewed, and `/commit` refuses until a message has it checked.
- **S4 What a review blocked stays blocked** in both cases, until a review finds it fixed or its files have no changes.
- **S5 Messages.** Out with `takeSnapshot({ include: ['messages'] })` and in with `loadSnapshot`, of Strands. With the tokens they take. `SessionManager` is not used. Summaries and a failed run survive. With another model the thoughts are left out. A model that keeps the conversation on its side cannot go on with it, and that is said.
- **S6 Task list** out and in, with its ids and the next id.
- **S7 Files.** `~/.xsidian-shell/conversations/<hash of the project root>/<id>.json`, with a version. Temporary file and rename, 0600, folders 0700, no link followed, leftovers removed. One adapter alone touches them. A broken file or one of another version is said, not opened, not overwritten. If the file is not the one last written, it goes on in a new one. A text with the shape of a key is taken out before writing.
- **S8 Kept** 30 days and at most 20 for each project, deleted as the screen opens.
- **S9 Closed to the agent.** Its tools and the command policy refuse that folder, as they do `credentials.json`. The known limit is the same: not a sandbox.
- **S10 Not saved:** approvals, the result of the checks, background commands and explorers. The agent is told that those that ran ended.
- **S11 When.** After each message, also stopped or failed, and after `/commit`, `/compact`, `/judge` and a large change. A save that fails is said and stops nothing.
- **S12 Screen.** On by default and said on opening, with a setting to turn it off. `/continue` lists those of this project, newest first, opens one and can delete one. `--continue` opens the last one. `/new` starts another file and keeps the old one. `/resume` does not change.
- **S13** Tests spend no tokens. `README.md`, `CLAUDE.md`, the help and `PLAN.md` are updated.
- **S14 Done when** the program is killed after a review blocked a change, opened again with `--continue`, and `/commit` still refuses, with the task list and the history in place.

## Tasks

- [x] T1 State of the chat (S1-S4). Route: worker. Risk: item 2 (what `/commit` allows). Commit: b739895.
- [x] T2 Messages and task list (S5, S6). Route: worker. Risk: none. Commit: 40f229e.
- [x] T3 Files, limits and the closed folder (S7-S9, and the setting of S12). Route: worker. Risk: items 1 and 2. Commit: 6d14623.
- [x] T4 Screen, command line and documents (S10-S13). Route: worker. Risk: items 1, 2, 3 and 4. Commit: a38db43.
- [x] T5 S14 on the built program, two independent verifications and the native review. The paid trial passed, see L14.

## Log

- **L1 (user, 2026-12-31)** "si hagamos lo que me recomiendas", to taking it out of "Out of scope" and writing the plan. Then, to the questions: saved always, with a way to turn it off; 30 days and 20 for each project; `/continue` and `--continue`; "Sí, en una rama nueva".
- **L2 (decision)** T1, T2 and T3 go to three workers at once, on files that do not overlap, as the context of the parent passed its backstop. T4 joins them.
- **L3 (evidence, T1-T3)** Test first. T1: 108 pass. T2: 107 pass. T3: 479 pass, and 14,610 commands compared with the policy before it: 1,585 are stricter, all of them reaching the conversations, and none looser.
- **L4 (limits, for PLAN.md)** A program killed in the middle of a message goes back to the message before; what that message had newly changed is in the tree and is not taken by `/commit`. A Git repository rooted above the home could show the files to the read-only agents. As with the key, `ls` of the folder in the shell is not refused.
- **L5 (evidence, T4)** `bun run build`, run by the parent: 2733 pass, 0 fail, executable compiled. S14 passes from source on a pseudo-terminal with a package model and SIGKILL. The setting is `/autosave [on|off]`.
- **L6 (evidence, independent verification of 2834f49)** On the built program: S14 met, and all others but S4. Defects: **D1** an older conversation opened after a restart loses what a later one had blocked; **D2** an unfinished change edited by hand while closed can be committed after a message that changes nothing; **D3** a restored change takes the commit message of another. Advisories: the key redaction can break the signature of a thought; messages with malformed blocks are accepted; `--continue` with only a broken file says none is saved; `/autosave off` does not reach another open screen; one unreadable folder stops `tidy`; `~user/` is not followed by the policy; U+202E is printed raw; a save takes 3 s with 600 uncommitted files, over the 2 s a signal waits.
- **L7 (decision)** What `/commit` goes by is of the project and not of one conversation, as `/new` already treats it. So every opening of the screen takes it from the newest saved conversation, with `--continue` or without, and `/continue` changes the words, the messages and the tasks and never loosens it.
- **L8 (evidence, native review)** The whole range exceeds the context of a reviewer (`lens_context_budget_exceeded`), so it goes commit by commit.
- **T6** Fix L6 by L7. Route: worker. Risk: items 1 and 2. Commit: 3153b85.
- **L9 (evidence, T6)** `bun run build`, run by the parent: 2772 pass, 0 fail, executable compiled. 600 random sequences of 30 steps, never closed against closed and opened again: none where the second accepted a commit the first refused. Not covered there: deletions, two terminals, saving turned off.
- **L10 (evidence, second verification of 3153b85)** D1-D3 and S14 met on the built program; a chat never closed gave the same as 92b2e10 in 194 random stories. Three more found and fixed test first in 8b4b77b: a block lost by deleting with saving off, a refusal for files already committed by hand, and `--continue` silent on what is left to commit. `bun run build`: 2775 pass, 0 fail.
- **L11 (decision)** The native review goes over the final code in parts by area, on commits of a temporary worktree with the same content, as the commits in order hold defects already fixed.
- **L12 (evidence, native review)** Final code of 96557dd in parts: the chat (risk, reliability), the files (risk, resilience, reliability) and the screen (the same three) approved, 12 notes, none blocking. Messages and task list: not due. Documents: not sent. The notes worth fixing are in ba1c42b, test first, but for the sync to the disk, which has no test; others are limits in PLAN.md. `bun run build`: 2780 pass, 0 fail.
- **L13 (evidence)** The review of ba1c42b blocked it: a deletion whose write failed left the program on another conversation, which the next save would write over. Fixed test first in 08ddde9, validated and approved. `bun run build`: 2781 pass, 0 fail. Left for the user: the paid trial with Bedrock, and push or merge.
- **L14 (user, 2026-12-31)** "si y si has el push si sale bien", to the paid trial with a cap of 0.50 USD and the merge. It passed with Kimi K3.1 for about 0.10 USD; what was done is in PLAN.md.
