# judgment-day

Phase 3 of three (see `profiles.md` and `review-lenses.md`): two blind judges, a fix agent and at most two rounds.
Branch `feat/judgment-day`. No push nor merge without asking.

## Specs

- **S1 Command.** `/judge [ref]`, only on the screen, only when the person writes it. With `ref`, everything changed since it. Without it, what is not committed; when there is nothing, the branch against the default one. A diff over 150,000 characters is told and nothing is spent.
- **S2 Checks** run once before the judges, who are given the results.
- **S3 Judges.** Two fresh agents at once, same brief, read only, neither told of the other's findings. No refuter: one blocker of one judge is enough. Both are waited for.
- **S4 Fix.** The person is asked before the first round only. The fix agent goes through `work()` and gets only the blockers. Advisory findings are told and never fixed. At most two rounds.
- **S5 Second look.** Each judge answers only for those blockers: `verified`, `corroborated` or `regression`. One is solved only when both say `verified`; one left out still stands.
- **S6 Verdict, decided by the code.** `APPROVED` when no blocker stands and the checks pass; with no checks configured it says so. `ESCALATED` when a blocker stands after round 2, the fix is refused, a judge or a check fails, or files changed while they judged.
- **S7** It commits nothing. What it fixed is left for `/commit`, and the verdict does not block it. Esc stops it all.
- **S8 Models.** Rows `judge-a`, `judge-b`, `judge-fix`. Empty, the judges follow `verify` and the fix agent `work`, at each level of the precedence. Profiles saved before still load.
- **S9** Tests spend no tokens. `README.md`, `CLAUDE.md`, `PLAN.md` are updated.

## Tasks

- [x] T1 Phases, models and rows (S8). Route: worker. Risk: item 3 (`resolveModel`). Commit: 5e28c03.
- [x] T2 Judges, rounds and verdict (S2-S6). Route: worker. Risk: item 2 (what can approve). Commit: ceb5be2.
- [x] T3 Command, target, report and hand over to `/commit` (S1, S7). Route: parent. Risk: item 3 (`chat.ts`). Commit: 299dcd1.
- [x] T4 Documents (S9), independent verification and native review. Commits: 299dcd1, 39e0130 and the one after it.
- [x] T5 Paid trial with a spend cap, only with approval of the user.

## Log

- **L1 (user, 2026-12-31)** "Lo próximo sería la fase 3, judgment day. hazme el plan"; then, to the plan with its three recommendations (screen only, asked in the first round only, judges only read): "dale".
- **L2 (decision)** T1 and T2 go to two workers at once, on files that do not overlap, as the context of the parent passed its backstop. Their shared types were written first in `schemas.ts`.
- **L3 (evidence, T1-T3)** Test first in the three. Found by the parent on reading T2 and fixed: the diff was taken before the checks, which may rewrite files. `bun run build`: 2533 pass, 0 fail, executable compiled.
- **L4 (evidence, independent verification)** S1-S6, S8 and S9 met; `resolveModel` compared with main in 60,000 cases, no difference. S7 unmet: after a correction, `/commit` took a change that had ended `failed` or `incomplete`. Fixed test first, with these notes: a round that changes nothing no longer hides the one before; a file changed while the correction is asked about, or a check that undoes the change or makes it too large, escalates; clearer messages when the default branch is not known. Left as it is: a blocker on a file that is not there does not block, as in reviews.
- **L5 (evidence, native review)** The four commits up to 39e0130 approved by risk, resilience and reliability; `bun run build` there: 2540 pass, 0 fail. Of its three notes, two were the same and are fixed, test first, in the commit after it: the report said `/commit commits it` when it would refuse. The third is a known limit in PLAN.md. T5 waits for the user.
- **L6 (evidence)** 2ab834c approved by reliability, with two notes left as they are: `chat.refusal()` reads the tree before the report is printed, and no test goes through the screen to see it passed on. `bun run build` there: 2540 pass, 0 fail.
- **L7 (user, 2026-12-31)** "dale hazlo", to the paid trial with a cap of 1 USD.
- **L8 (evidence, T5)** It worked through the real screen, `/commit` included, and nothing was adjusted. 0.47 USD; numbers in PLAN.md, "Judgment day".
