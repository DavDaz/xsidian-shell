# review-lenses

Phase 2 of three (see `profiles.md`): four review lenses, a refuter and a validator. Phase 3, judgment day, needs its own approval.
Branch `feat/review-lenses`. No push nor merge without asking.

## Specs

- **S1 (user, 2026-12-30)** Lenses: "Solo los que tocan, si hay riesgo". The refuter only with a blocker. New agents are rows of the table of `/commands`.
- **S2 (user, 2026-12-31)** "haslo como gentle-shell": the lenses are chosen for what was touched and how, by consequence, with a reason; no table of risks to lenses.
- **S3 Who chooses.** `verify`, which has seen the whole change and did not make it, names 1 to 4 lenses and one reason. The code takes only known ones, once each. With none named, all four run, as gentle-shell does with a high risk.
- **S4 `verify` stays**: it probes, judges the requirements and writes tests. The lenses come after it, at most 3 at once, and only read. Their findings join its own, each saying its lens. When `verify` itself failed no lens runs. A lens that fails keeps the change from being approved.
- **S5 Refuter.** One read-only run with every blocker of the review. `refuted`: it becomes advisory and says why. `corroborated`, `inconclusive`, left out, or a refuter that fails: it still blocks. A blocker of `verify` is not given to it when a blocking test failed as the program ran it.
- **S6 Validator.** The check of a correction is an agent of its own, with the behavior and limits of today. It starts no lens and no refuter.
- **S7** The final review of a feature runs no lenses nor refuter: its risky tasks had them, and gentle-shell never reviews the accumulated branch.
- **S8 Models.** Phases `review-risk`, `review-resilience`, `review-readability`, `review-reliability`, `review-refuter`, `review-validator`, in `models` and in profiles. One that says nothing takes what `verify` has, at each level of the precedence. Profiles saved before still load.
- **S9 Shown.** Each run has its own name in its window and `/agents`, and its cost by its own model. The report says which lenses ran and why, which failed, and what was refuted.
- **S10** Without a risk nothing changes. No test spends tokens. `README.md`, `CLAUDE.md`, `PLAN.md` and notices are updated.

## Tasks

- [x] T1 Phases, models, rows of the view (S8). Route: inline. Risk: item 3 (`resolveModel`). Commit: 1aefaad.
- [x] T2 Validator, lenses and refuter in the review, their cost and report (S2-S7, S9). Route: inline. Risk: item 2 (what can approve a change). Commit: 20c6d55, with the documents of S10.
- [x] T3 Documents (S10), independent verification and native review. Route: verify. Commits: 20c6d55, 32c90cc.
- [x] T4 Paid trial, only with approval of the user.

## Log

- **L1 (user, 2026-12-31)** "seguimos con el pendiente has el plan"; "puedes validar si la tabla coincide con gentle-shell?"; "haslo como gentle-shell".
- **L2 (decision)** The last one is read as the approval of the plan with the choice of gentle-shell in place of the table.
- **L3 (evidence, T1 and T2)** Worker, test first (59 tests seen red), then the parent: a lens name nobody has is ignored, and the model of the old `/model` is not written for the review agents.
- **L4 (evidence, independent verification)** S1-S10 met, no blocker; every attempt to get an approval that should not be failed. Fixed test first: "From what is in use" pinned the review rows, ids and lens names depended on their case, and the notice of the default profile repeated the review agents. Left, as they are rules from before: a blocker on a file that is not there does not block, and a model of a package that is gone in `models` stops a request even when that agent would not run.
- **L5 (evidence)** `bun run build`: 2461 pass, 0 fail, executable compiled. The first commit was also checked alone.
- **L6 (evidence, native review)** 20c6d55 approved by risk, resilience and reliability, with one note, fixed test first in the commit after it: a lens that threw an unexpected error let another start once the review had ended.
- **L7 (evidence)** 1aefaad approved by risk and reliability; its note, that the new rows ran nothing yet, is solved by 20c6d55. `bun run build` at 32c90cc: 2462 pass, 0 fail. T4 waits for the user.
- **L8 (user, 2026-12-31)** "has la prueba y si hay que ajustar ajustas y luego merge pero hay otro agente que termino otra tarea seria bueno buscar esa y combinarla y hacer un solo merge a main con todo y push".
- **L9 (evidence, T4)** It worked and nothing was adjusted; numbers in PLAN.md, "Lenses, refuter and validator". 0.68 USD measured, over the 0.20 to 0.50 told to the user, plus a run cut before its lenses ended, whose cost was not seen. `feat/show-thinking` (ce2a2c6) is merged into this branch.
