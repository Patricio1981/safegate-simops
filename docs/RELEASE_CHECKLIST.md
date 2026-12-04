# Release checklist

Every production release follows these steps in order. Nothing is skipped because a change "looks small".

## Roles
- **Builder (Claude Code):** codes on a branch, test-first for each bug, runs all gates, opens a PR.
- **Reviewer + deployer (orquestador):** reviews the PR, pulls, reruns gates locally, deploys, tags after live verification. Runs the domain auditor before deploy.
- **Owner (Patricio):** approves and merges PRs, decides when to deploy.
- **Single writer rule:** while a PR is open, nobody else edits `src/` or `static/`. Always `git pull` before starting any task. Other changes go on their own branch and PR.

## 1. Before merge
- [ ] PR template checklist complete (gates green, tests named, reviewed).

## 2. Before deploy (deployer, on the merged `main`)
- [ ] `git pull origin main`; `git status` clean.
- [ ] `nvm use 22`
- [ ] `npm run typecheck && npm run lint && RUN_HELDOUT=1 npm test && npm run build:control-room && forge lint -e production`
- [ ] Domain auditor (charter v2) run on this code: no open CRITICAL or HIGH. Report in `docs/handoff/AUDITORIA-dominio-v<version>.md`.
- [ ] Bump `version` in `package.json` (and `static/control-room/package.json`) once.
- [ ] Commit the version bump and push **before** deploying (no deployed code may exist only on a laptop).

## 3. Deploy
- [ ] `NODE_OPTIONS="--no-network-family-autoselection --dns-result-order=ipv4first" forge deploy -e production --non-interactive`
- [ ] One deploy per version.

## 4. Live verification (verifier, on safegate-judge-test)
- [ ] New items of this version.
- [ ] Full regression list below, not only the new items.
- [ ] Report in `docs/handoff/VERIFICACION-v<version>.md`.

## 5. After verification
- [ ] All pass: tag `v<version>` and push tags.
- [ ] Any fail: no tag; fixes go to the next patch version.

## Regression list (re-run on every release)
1. Zone editor: rename an ID and a name, add/delete a zone, references follow the rename, Close asks when there are unsaved changes.
2. PROHIBITED collision cannot be overridden; Apply Safe Window clears it and posts a comment.
3. RESTRICTED requires mitigation + supervisor + sign-off.
4. Four-Eyes: same user blocked; override needs project setting + reason + explicit tick, and is audited.
5. Crew / Team and every text field save when you type and click Save directly (no blur), and a full sentence typed fast in Mitigation, Supervisor and Cancellation reason keeps every letter. UI Kit rule: text fields use `defaultValue` + `onChange`, never a controlled `value`.
6. Checklist marks survive a full page reload; reset only when scope changes, with a message.
7. Window > 12 h or crossing midnight needs explicit confirmation.
8. Cancel/Revoke asks for confirmation and reason; cancelled permit offers Clone as New Permit with today's date and the next full hour.
9. Governance alerts in four categories: no issued permit / started early / revoked while in progress / still in progress after window end.
10. Start-window policy text says Strict only blocks with the validator on the workflow.
11. Emergency Stop: modal readable, count matches what is revoked, comment on each ticket, banner until Acknowledge.
12. Seeder: buttons look disabled when disabled and say why; when enabled, Control Room updates without navigating away.
13. Spanish titles: "Soldadura…" → HOT_WORK, "Izaje…grúa…" → OVERHEAD_CRANE; zone suggested from the zone name in the title.
14. Side labels and comments update without reloading the page. After Save, the result message (and any checklist-reset notice) stays visible after the panel refreshes.
15. Non-admin: configuration controls disabled with an explanation.
16. MCP tools: read-only, no accountIds, no expired collisions.
