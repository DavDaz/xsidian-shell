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

- [ ] T1 Phases, models and rows (S8). Route: worker. Risk: item 3 (`resolveModel`). Commit:
- [ ] T2 Judges, rounds and verdict (S2-S6). Route: worker. Risk: item 2 (what can approve). Commit:
- [ ] T3 Command, target, report and hand over to `/commit` (S1, S7). Route: worker. Risk: item 3 (`chat.ts`). Commit:
- [ ] T4 Documents (S9), independent verification and native review. Commit:
- [ ] T5 Paid trial with a spend cap, only with approval of the user.

## Log

- **L1 (user, 2026-12-31)** "Lo próximo sería la fase 3, judgment day. hazme el plan"; then, to the plan with its three recommendations (screen only, asked in the first round only, judges only read): "dale".
- **L2 (decision)** T1 and T2 go to two workers at once, on files that do not overlap, as the context of the parent passed its backstop. Their shared types were written first in `schemas.ts`.
