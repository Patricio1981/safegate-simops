# Stage 2 Adversarial Codegeist 2026 Judges Panel Report (Run #1 — v2.5.0)

- **Date:** 2026-12-02
- **Evaluated Commit / Deploy:** `121c834` / Forge `development` **v2.5.0** (*Runs on Atlassian* eligible)
- **Protocol:** 3 isolated, read-only clean-context judges (`docs/WORKFLOW.md` Section 6), each required to output their Top 3 concrete reasons NOT to award a prize.

## Summary Scorecard (Run #1)

| Judge | Track / Evaluation Lens | Verdict | Score |
|---|---|---|---|
| **Judge 1 — Forge Staff Engineer** | Platform, Security, Cost, Governance, Zero-Config | `NEEDS FIXES` | **74 / 100** |
| **Judge 2 — Rovo & MCP PM** | *Best Agents* / *Best app with Atlassian MCP* | `REJECT` (*Agents*) / `NEEDS FIXES` (*MCP*) | **38 / 100** (*Agents*) · **68 / 100** (*MCP*) |
| **Judge 3 — Devpost Impact Judge** | *Apps for Specialized Industries* (Idea, UX, Impact) | `NEEDS FIXES` | **78 / 100** |

---

## Consolidated Action Queue (Deduplicated by Severity)

### `BLOCKER` Items (Must Close Before Code Freeze)
1. **`J3-B1` — Preset-Switch Fail-Open "All Clear" Bug (`static/control-room/src/components/SimopsMatrix.tsx`, `CollisionsPanel.tsx`, `src/core/engine.ts`):**
   - Switching the Facility Preset dropdown leaves existing permits with mismatched `zoneId`s orphaned in KVS; every zone row renders empty, KPI `Active Permits` stays `6`, and `CollisionsPanel` falsely displays green **`All Clear: Zero active PROHIBITED or RESTRICTED SIMOPS pairs detected`**.
   - **Fix:** Detect `unmappedPermits` (`!facilityZoneIds.has(p.zoneId)`), suppress `"All Clear"`, render an explicit warning banner with 1-click preset-demo action, and remove the misleading dropdown instruction from `docs/INSTALL.md`.
2. **`J2-B1` — Zero Live Rovo Discoverability (`manifest.yml:36`, `docs/INSTALL.md:62-66`):**
   - Live check on `one-atlas-txyi.atlassian.net` showed `/safegate`, `/simops`, and Agent Switcher returning 0 results; Rovo Chat returned *"couldn't locate a verified SafeGate SIMOPS source"*.
   - `manifest.yml:36` hardcodes `name: simops-safety-coordinator` on `rovo:skill`, which `@forge/manifest` schema marks `"Internal only: inserted by XLS based on frontmatter of the SKILL.md file"`.
   - **Fix:** Remove internal-only `name:` from `rovo:skill`; test whether `rovo:agent` deploys cleanly or validate Rovo Studio skill attachment live; enable external MCP tools in `admin.atlassian.com` and run a live `tools/list` + `tools/call` test against `https://mcp.atlassian.com/forge/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9`. If *Best Agents* cannot execute live end-to-end, focus bonus positioning strictly on *Best app with Atlassian MCP* (recall contest cap is 1 Grand + 1 Bonus).

### `HIGH` Items (Close in Surgical Hardening Sprint `v2.6.0`)
3. **`J1/J2-H1` — Forge Action `(payload, context)` Handler Signature Bug, CWE-290 Regression & Blind MCP Zone Discovery (`src/rovo/actions.ts`, `src/index.ts`):**
   - Exported manifest action handlers accept `(payload, deps: ServiceDeps)` instead of Forge's `(payload, context)`, causing `reschedulePermitWindowAction` (`actions.ts:466`) to still trust `payload.actorName` and drop `context.accountId`, while Mode 1 of `checkPermitSafetyAction`, `getSiteSafetyBriefingAction`, and `reschedulePermitWindowAction` lack `try/catch`.
   - `getSiteSafetyBriefingAction` omits `zones` topology and `validHazardClasses`, preventing external MCP clients from discovering valid `zoneId`s before pre-flight checks.
   - **Fix:** Add clean `(payload, context)` Forge wrappers in `src/index.ts`/`src/rovo/actions.ts`, derive actor identity strictly from `context?.accountId ?? context?.principal`, remove `payload.actorName`, wrap all 4 actions in structured `try/catch`, and return `zones` + `validHazardClasses` in `getSiteSafetyBriefingAction`.
4. **`J1-H2` — Neighbor Governance Drift, Live `EXPIRED` Alert Gap & Honest Validator Framing (`src/services/permitService.ts`, `jiraSync.ts`, `docs/DECISIONS.md`, `docs/INSTALL.md`):**
   - `savePermitParameters` / `applySafeWindow` / `cancelPermit` only sync the edited permit, leaving colliding neighbors with stale `canTransition: true` and `simops-clear`.
   - No code marks `ISSUED` permits with `endTime <= now` as expired for Governance Alerts.
   - `safegate.simops` is a user-writable Jira Entity Property, so calling it *"tamper-resistant"* is inaccurate.
   - **Fix:** Re-sync affected conflicting neighbor issue keys on save/reschedule/cancel; evaluate live expiry (`ISSUED && endTime <= now`) in Governance Alerts; replace *"tamper-resistant"* wording with accurate *"structured Jira Issue Property gate backed by live Governance Alerts"*.
5. **`J1-H3` — Resolver Payload-Fallback Security Rule, Issue-Level AuthZ, KVS Byte Guard & Safe Demo Seeder (`src/resolvers/index.ts`, `src/services/jiraSync.ts`, `storage.ts`, `permitService.ts`, `CommandBar.tsx`, `package.json`):**
   - Remove `payload.issueKey`/`payload.projectKey` fallback in `src/resolvers/index.ts:30, 36` (`forge-context-identifier-payload-fallback` ERROR rule).
   - Check issue-level `?issueKey=...&permissions=EDIT_ISSUES` and assert `jiraIssue.projectKey === normalizedProjectKey` on issue mutations.
   - Add UTF-8 `< 200_000` byte KVS guard + post-write conflict re-check in `approveAndIssuePermit`; fix `seedDemoFacility` partial-failure sync, avoid 404 `/browse/` links for fallback keys, add confirmation or non-destructive merge on demo load; check GA versions for `@forge/bridge` / `@forge/react` if compatible with Forge 16.
6. **`J3-H4` — 3D Matrix Vertical Hierarchy, Doc/Spec/Demo Alignment & Native Jira Differentiation (`SimopsMatrix.tsx`, `README.md`, `docs/INSTALL.md`, `SKILL.md`, `SPEC.md`):**
   - Sort `SimopsMatrix` rows by physical elevation (`ROOF` → `ELEVATED` → `GROUND` → `ISOLATED`) so vertical drop hazards sit visually above ground zones.
   - Align `README.md` / `docs/INSTALL.md` with seeded demo (`ZONE_D × ZONE_A` vertical collision + `60 min NFPA 51B` surfacing `ZONE_D × ZONE_B`; exact button names `Save & Evaluate SIMOPS` and `Load Data Center Demo`).
   - Update stale `SPEC.md` (`0% LEL`, `rovo:skill`, 3 read-only MCP tools), enrich `SKILL.md` with canonical 3-step workflow + valid hazard/zone enums, and add a **Jira / JSM Change Calendar vs. Enterprise PTW vs. SafeGate SIMOPS** table (+ screenshots) in `README.md`.
