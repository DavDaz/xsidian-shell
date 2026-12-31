# easier-login

`/login` signs in to AWS with the browser, says what is missing after a login, and always lists Claude.
Branch `feat/easier-login`. No push nor merge without asking. No paid run without asking.

## Specs

- **S1** AWS with the browser (recommended): runs `aws login` for the person and checks that Bedrock answers.
- **S2** The API key of Bedrock: as now, but at the end it says whether it can be used or what is missing (region or model).
- **S3** Claude: always listed. If the bridge is missing or old, it says which command to run.
- **S4** The bridge is published on npm in a version that has `login`.

## Tasks

- [x] T1 `/login` and the terminal lent to `aws login` (S1-S3). Route: inline. Risk: item 2 (credentials). Commits: 8d9fb2f, bf92aab, f18abfe.
- [ ] T2 `xsidian-claude-bridge` 0.2.0, in its own repository (S4). Route: inline. Risk: item 5 (release).

## Log

- **L1 (user, 2026-12-31)** "necesito que mejoremos el login, porque primero no me aparece el de claude aunque le instale el bridge, ademas el login le pongo la api y parece que le falta algo mas, talves deberiamos agregar adicional talves con aws login o no se hay que buscar una forma mas facil"
- **L2 (user)** Asked: the three parts; what was missing after the key, "No recuerdo"; of the bridge, "preparalo y publicalo".
- **L3 (evidence)** npm has 0.1.0, of 2026-12-29. Its `login` came the day after (fe59afa), and `/login` left out a package without one, saying nothing.
- **L4 (reviews of 8d9fb2f)** An independent verification and the native review found the same blocker: `/login` waited for the error stream of `aws`, which the browser it opens may keep. Corrected, with a time limit for the check of the model, "no" as the default of removing the key, and models outside the catalog. 2829 pass.
- **L5 (verification of bf92aab)** The freeze is gone and the key is safe, but the program did not end when AWS never answered: the check stopped waiting and left its request open. Now it is aborted.
- **L6 (verification of f18abfe)** S1, S2 and S3 met, no blocker. Not tried: a real `aws login`, a real browser.
- **L7 (pending)** `npm publish` of the bridge 0.2.0: npm has no session on this computer (E401). Its commit is 0a2694b, local.
