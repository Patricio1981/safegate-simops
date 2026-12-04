## What changed and why

<!-- One paragraph. Link the finding or plan item (e.g. "VERIFICACION-v3.6.2 #1, Crew field not saved"). -->

## Safety impact

<!-- Does this change a hazard rule, matrix cell, buffer, checklist, threshold or a normative citation? If yes, name it and the standard/clause. -->

## Checklist (all required before merge)

- [ ] Branch is up to date with `main` (`git pull --rebase origin main`).
- [ ] Each bug fixed has a test that failed before the fix and passes now (name the tests below).
- [ ] `npm run typecheck` — 0 errors
- [ ] `npm run lint` — 0 errors
- [ ] `RUN_HELDOUT=1 npm test` — all pass (write the count: __/__)
- [ ] `npm run build:control-room` — OK
- [ ] No edits to `src/` or `static/` by anyone else while this PR is open.
- [ ] User-visible text is English; any normative citation is verifiable (see Domain Auditor Charter v2, section 2).
- [ ] Reviewed by the second agent (orquestador reviews Claude's PRs; Claude reviews the orquestador's PRs).

## Tests added or changed

## Live verification steps after deploy

<!-- Exact steps the verifier will run on safegate-judge-test, plus "run the full regression checklist" (docs/RELEASE_CHECKLIST.md). -->
