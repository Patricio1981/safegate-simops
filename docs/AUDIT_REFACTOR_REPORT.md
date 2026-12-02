# SafeGate SIMOPS v2.9.0 — Independent Audit & Surgical Refactor Report

## Scope

Independent verification of the v2.8.0 codebase against the Principal Auditor brief, followed by behavior-preserving fixes and modular refactoring. The manifest, Forge entrypoints, resolver keys, public barrel exports, safety rules/citations, eval scenarios, and KVS legacy merge behavior were preserved.

## Confirmed and fixed

1. **Safe-window gap enumeration:** `findNextSafeWindow` now emits every consecutive slot before each blocked interval while remaining deterministic for the offline eval suite.
2. **Past reschedule suggestions:** live Issue Panel and Rovo flows clamp `earliestStart` to the next 30-minute UTC boundary at or after `now`; explicit future starts are preserved.
3. **INVALID verdicts in Issue Panel:** fail-closed `INVALID` states now render validation/block reasons, and the disabled-approval helper no longer falls through to the RESTRICTED message.
4. **Multi-day demo decay:** draft inference ignores expired permits and never pre-fills a past window. The Control Room timeline prefers live/upcoming permits and falls back to the most recent historical shift cluster.
5. **TypeScript lint:** ESLint now uses `@typescript-eslint/parser` and TypeScript/React plugins, covering both `src/` and `static/control-room/src/`.
6. **Cancelled-permit resurrection:** `applySafeWindow` rejects `CANCELLED` permits without mutating storage.
7. **Synthetic demo links:** `isSyntheticDemoKey` is centralized; synthetic keys render as local labels across Issue Panel, collisions, inspector, and governance surfaces instead of broken `/browse/` links.
8. **Live-expired permits:** Issue Panel, Control Room badges/drawer, Jira labels, issue properties, and workflow transition gating now treat overdue `ISSUED` permits as `EXPIRED (OVERDUE)`.
9. **Partial Rovo overrides:** `check-permit-safety` inherits omitted zone/hazards/window fields from an existing issue while still failing closed on unknown hazard tokens.
10. **Restricted safe-window starvation and time hydration:** safe-window search retries with `allowRestricted` for coordinator flows (autonomous reschedule remains CLEAR-only); valid 24-hour and non-`:00`/`:30` windows hydrate correctly.
11. **Storage/config/sync polish:** read-your-own-writes overlay, buffer preservation, accurate `labelsApplied`, single-permit intra-conflict rendering, and Escape-to-close drawer behavior.

### Additional issue found during independent review

- **Cross-project read guard:** `getIssuePermitState` now rejects a caller-supplied `projectKey` that differs from the Jira issue's real project, matching the existing mutation-path guard.

## Structural refactoring

- `src/services/permitService.ts`: **1,373 → 748 lines**.
  - Extracted `serviceTypes.ts`, `governance.ts`, `draftInference.ts`, `safeWindows.ts`, `facilityService.ts`, `permissions.ts`, `controlRoomService.ts`, and `demoBlueprints.ts`.
- `src/frontend/index.tsx`: **900 → 221 lines**.
  - Extracted `useIssuePermitController.ts`, `IssuePanelHeader.tsx`, `ConflictAlerts.tsx`, `PermitSummary.tsx`, `PermitScopeEditor.tsx`, `SafetyGateChecklist.tsx`, `SafeWindowSuggestions.tsx`, `constants.ts`, and `timeUtils.ts`.
- `static/control-room/src/styles.css`: **1,765 lines → five ordered partials** under `styles/` (`base`, `command-and-kpis`, `matrix`, `collisions-and-drawer`, `states`). The concatenated output is byte-identical to the original stylesheet.
- `static/control-room/src/utils.ts`: split pure timeline/visual logic into `timeline.ts` and `permitVisuals.ts` to remove Forge bridge coupling from deterministic tests.
- Centralized hazard/relation labels, `VALID_HAZARD_SET`, and `isSyntheticDemoKey` in `src/core/display.ts`.
- Aligned Control Room domain types with `src/core/types.ts`; removed dead H0 `health.ts` scaffolding.
- Aligned root and Control Room package versions to **2.9.0**; added local continuity files to `.gitignore` without deleting them.

## Verification gates

| Gate | Result |
| --- | --- |
| `npm run typecheck` | Pass, 0 errors |
| `npm run lint` | Pass, 0 errors across `src/` and `static/control-room/src/` |
| `RUN_HELDOUT=1 npm test` | **67/67 tests passed**, including 20 dev + 10 held-out scenarios |
| `npm run build:control-room` | Pass |
| `forge lint` | No issues found (run with the repo's supported Node 22.23.4 toolchain) |

Test inventory grew from **51 tests (40 passing / 11 held-out skipped)** in the default v2.8.0 run to **67 tests (56 passing / 11 held-out skipped)** by default, and **67/67** with `RUN_HELDOUT=1`. No eval scenario or assertion was modified.

## Compatibility confirmation

- `manifest.yml` scopes and modules are unchanged.
- `src/index.ts` still exports `{ handler, checkPermitSafetyAction, findSafeWindowAction, getSiteSafetyBriefingAction, reschedulePermitWindowAction }`.
- All eight resolver keys and their payload shapes are unchanged; payload issue/project fallbacks were not reintroduced.
- `eval/heldout-scenarios.json` and `eval/dev-scenarios.json` are byte-identical to v2.8.0.
- `getProjectPermitsMap` still reads legacy `project:{KEY}:permits` first and overlays per-permit keys.
- No paid LLM imports, external network remotes, raw UI Kit HTML, or inline Custom UI styles were introduced.