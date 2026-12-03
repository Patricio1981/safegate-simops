# Architecture & Platform Decisions — SafeGate SIMOPS

## ADR-001: Forge 16 Rovo Surface (`rovo:mcp` + `rovo:skill` + `action`)
- **Date:** 2026-12-01
- **Status:** Superseded by ADR-008 (`rovo:skill` and mutating actions were retired in `v3.0.0` in favor of 100% read-only `rovo:mcp`).
- **Decision:** Combine `rovo:mcp`, `rovo:skill` (`skills/simops-safety-coordinator/SKILL.md`), and shared `action` modules alongside `jira:issuePanel` (UI Kit) and `jira:projectPage` (Custom UI) in a single Forge app.
- **Rationale:** Verified empirically via `forge lint` (`@forge/cli 16.0.0`) that declaring `rovo:agent` alongside `rovo:mcp` fails platform validation with `MANIFEST_INVALID_RULE: Agent not allowed`. Combining `rovo:mcp` + `rovo:skill` + `action` passes validation with 0 issues, deploys cleanly, and aligns with both Codegeist 2026 bonus tracks (*Best Agents* via reusable Rovo Skills/Actions + *Best app with Atlassian MCP* via `rovo:mcp` + `SKILL.md`).

## ADR-002: Minimal Forge Scopes & Runs-on-Atlassian Eligibility
- **Date:** 2026-12-01
- **Status:** Superseded by ADR-008 (added minimal `read:jira-user` scope in `v3.0.0` for human-readable Jira display names in safety audit trails).
- **Decision:** Request only `read:jira-work`, `write:jira-work`, and `storage:app` with zero external egress and zero `@forge/llm` calls.
- **Justification:**
  - `read:jira-work`: Read Jira issue context, project issues, and current labels/statuses for cross-team SIMOPS collision checks.
  - `write:jira-work`: Sync human-readable safety labels (`simops-blocked`, `simops-restricted`, `ptw-issued`), post immutable audit comments, and create/reschedule validated permits on explicit confirmation.
  - `storage:app`: Store structured permit metadata (zones, hazard classes, time windows, checklists) in `@forge/kvs` for zero-config judge installation (no custom fields required).
- **Result:** Confirmed eligible for **Runs on Atlassian** on deployment v2.0.0.

## ADR-003: Runtime & TypeScript Toolchain
- **Date:** 2026-12-01
- **Decision:** Use Forge `nodejs24.x` (`arm64`, 256 MB) runtime, TypeScript (`moduleResolution: "bundler"`, emit enabled for Forge `ts-loader`, checked via `tsc --noEmit`), and Vitest for 100% deterministic unit & eval testing of `src/core/`.

## ADR-004: Zero-Config Permit Gate + Optional `jira:workflowValidator` & Read-Only External MCP
- **Date:** 2026-12-02
- **Decision:**
  1. Keep zero-config judge installation via Forge KVS (`project:{key}:permits`) + Jira labels (`simops-blocked`, `simops-restricted`, `simops-clear`, `ptw-issued`, `ptw-pending`) + structured Jira Issue Property (`safegate.simops`, backed by live Governance Alerts).
  2. Include a zero-scope, expression-based `jira:workflowValidator` (`safegate-simops-validator`) backed by `issue.properties['safegate.simops'].canTransition` for production teams wanting hard workflow transition blocks, while surfacing a live **Governance Alert** banner in the Issue Panel on zero-config sites if an issue is moved manually before permit issuance.
  3. Enforce a **Read-Only External MCP** posture (`rovo:mcp` exposes only `GET` inspection/planning tools: `check-permit-safety`, `find-safe-window`, `get-site-safety-briefing`), while internal Rovo Skill mutation is strictly capped to verified safe-window rescheduling (`PENDING` status only — never issuing `ISSUED` permits without human sign-off).
  4. Ground the demonstration ruleset in verified public standards — **OSHA 29 CFR 1910.252(a)(2)(iii)** (30-min federal baseline fire watch), **NFPA 51B (2019/2024)** (60-min post-hot-work fire watch, selectable via site buffer setting), **OSHA 29 CFR 1910.146** (Permit-Required Confined Spaces), **OSHA 29 CFR 1910.147** (LOTO), and **IOGP Report 577** (SIMOPS/PTW construction safety practices) — and display a clear decision-support disclaimer stating that the rules are demonstration defaults and not a certified EHS validation.
- **Scopes Added:** None (reuses existing `read:jira-work`, `write:jira-work`, `storage:app`).

## ADR-005: Stage 1 Industrial Safety & SIMOPS Domain Audit Hardening (`AUD-01`–`AUD-21`)
- **Date:** 2026-12-02
- **Decision:** Upgrade the deterministic SIMOPS matrix, mandatory checklists, PTW lifecycle governance, Rovo/MCP input validation, and facility presets following an independent, read-only 5-discipline industrial safety audit (`docs/DOMAIN_AUDITOR_CHARTER.md`):
  1. **Gas-Free `0% LEL` Mandate (`AUD-01`):** `HOT_WORK` and `FLAMMABLE_LINE` purge checklists require `0% LEL` gas-free verification (with IR/O₂ check when N₂-inerted) per **API RP 2009** and **NFPA 51B**, reserving `<10% LEL` strictly for cold `CONFINED_SPACE` entry (**OSHA 29 CFR 1910.146**).
  2. **Matrix & Vertical Hardening (`AUD-02`, `AUD-04`, `AUD-06`, `AUD-07`):** `ELECTRICAL_LOTO × PRESSURE_NDT` and `ELECTRICAL_LOTO × OVERHEAD_CRANE` are `PROHIBITED` in `SAME_ZONE` (**10 CFR Part 34**, **ASME PCC-2**, **OSHA 1910.179/333**); `HOT_WORK × CONFINED_SPACE` and `OVERHEAD_CRANE × ELECTRICAL_LOTO` are `RESTRICTED` in `ADJACENT_ZONE`; rising vapors from `lower FLAMMABLE_LINE` prohibit `upper CONFINED_SPACE` and restrict `upper ELECTRICAL_LOTO`.
  3. **Intra-Permit Scope Validation (`AUD-03`):** `evaluatePermit`, `findNextSafeWindow`, and `inferDraftFromIssueTitle` detect and block mutually `PROHIBITED` hazard combinations declared on a single permit (**IOGP Report 577**).
  4. **PTW Governance & Accountability (`AUD-05`, `AUD-08`, `AUD-09`, `AUD-13`, `AUD-14`, `AUD-19`):** `CANCELLED`/`EXPIRED` permits set `canTransition = false` and trigger Governance Alerts if Jira status is `In Progress` (**UK HSE HSG250**); changing scope or rescheduling resets physical checklists and supervisor sign-off; expired windows cannot be issued; `RESTRICTED` issuance requires named Shift Supervisor identification; Rovo/MCP `parseHazardsCsv` fails closed on unknown hazard tokens; project `bufferMinutes` enforces a 30-min federal floor (**OSHA 29 CFR 1910.252(a)(2)(iii)**).
  5. **Normative Checklists & Data Center Realism (`AUD-10`, `AUD-11`, `AUD-12`, `AUD-15`, `AUD-18`, `AUD-21`):** Reordered `ELECTRICAL_LOTO` to legal lock -> stored-energy/PPE -> Live-Dead-Live sequence (**OSHA 1910.147(d)** / **NFPA 70E Art. 120.5**); added **10 CFR 34.41** radiography controls, confined-space isolation/ventilation, fire-extinguisher/opening sealing, and crane signalperson/wind checks; updated `DATA_CENTER` to Medium-Voltage/Battery UPS room (**NFPA 855** / **Uptime Tier III**) and connected `DC_ROOF_CHILLER` above both `DC_HALL_A` and `DC_HALL_B`.
  6. **Corporate OH&S Framing:** Positioned SafeGate SIMOPS's deterministic PTW & SIMOPS controls within **ISO 45001:2018 (Clauses 6.1.2 & 8.1 — Hazard Identification & Operational Control / Multi-Employer SIMOPS Coordination)** without expanding functional scope into incident management or training modules.
- **Scopes / Dependencies Added:** None.

## ADR-006: Forge Technical, Security & Cost Audit Hardening (H4 Closeout)
- **Date:** 2026-12-02
- **Decision:** Closed all findings from the independent Forge technical audit (`forge-app-review`, `forge-security-review`, `forge-cost-optimizer`) without adding scopes or dependencies:
  1. **Fail-Closed Jira Authorization (`HIGH` / CWE-862):** Added `checkProjectPermission(projectKey, 'BROWSE_PROJECTS' | 'EDIT_ISSUES')` via `api.asUser().requestJira(route\`/rest/api/3/mypermissions\`)` before reading or mutating Forge KVS across resolvers, services, and Rovo/MCP actions.
  2. **Server-Side Actor Identity & Input Bounds (`MEDIUM` / CWE-290, CWE-20):** Removed client-supplied `actorName` from mutating resolvers (always derived from `req.context.accountId`) and enforced `boundedString` max-length guards on free-text fields (`title`, `team`, `supervisorName`, `mitigationNotes`, `reason`) to protect the 240 KB KVS value limit.
  3. **Concurrency & Latency (`MEDIUM`):** Parallelized label/property/comment updates in `syncPermitState` and demo issue creation/sync in `seedDemoFacility` (caching `resolveDefaultIssueTypeId` once instead of 6×).
  4. **Hygiene & Safety (`LOW`):** Rejected expired windows (`endTime <= now`) in `applySafeWindow`, removed unused `api.asApp()` branch and `getSkeletonStatus` scaffold resolver, and prioritized active (`ISSUED`/`PENDING`) permits for the 100-key JQL status batch.
- **Scopes / Dependencies Added:** None (`@forge/bridge@7.4.0` and `@forge/react@12.6.0` remain pinned for Forge 16 compatibility).

## ADR-007: Stage 2 Adversarial Judges Panel Hardening (`v2.6.0`)
- **Date:** 2026-12-02
- **Decision:** Closed all 2 `BLOCKER` and 4 `HIGH` findings from the Stage 2 3-Judge Adversarial Panel (`docs/STAGE2_JUDGES_REPORT.md`):
  1. **Fail-Closed Preset-Switch Guard (`J3-B1`):** `getControlRoomState` computes `unmappedPermits` (`!facilityZoneIds.has(p.zoneId)`), suppresses `"All Clear"` in `CollisionsPanel`, and displays a prominent mismatch banner with 1-click preset-demo or switch-back recovery.
  2. **Rovo Skill Manifest Hygiene & MCP Discoverability (`J2-B1`, `J1/J2-H1`):** Removed internal-only `name:` from `rovo:skill` in `manifest.yml`; wrapped all 4 exported Forge action handlers in standard `(payload, context)` entrypoints deriving actor identity strictly from `context.accountId`/`context.principal` (removing `payload.actorName`); added structured `try/catch` to all 4 actions; exposed `zones` topology and `validHazardClasses` in `getSiteSafetyBriefingAction`.
  3. **Neighbor Governance Re-Sync & Live Expiry (`J1-H2`):** Re-synchronized affected conflicting neighbor issues on save/approve/reschedule/cancel; added live `ISSUED && endTime <= now` expiry detection to Governance Alerts; replaced *"tamper-resistant"* framing with accurate *"structured Jira Issue Property gate backed by live Governance Alerts"*.
  4. **Resolver Context Hardening, Issue-Level AuthZ, KVS Byte Guard & Safe Seeder (`J1-H3`):** Removed `payload.issueKey`/`payload.projectKey` fallback in `src/resolvers/index.ts`; added issue-level `mypermissions?issueKey=...&permissions=EDIT_ISSUES` + project ownership assertion; added `< 200_000`-byte UTF-8 KVS guard and post-write conflict re-check in `approveAndIssuePermit`; synced all succeeded real issues on partial seeder failures, avoided 404 `/browse/` links for fallback keys, and added inline replacement confirmation in Control Room.
  5. **3D Vertical Matrix Hierarchy & Doc Alignment (`J3-H4`):** Sorted `SimopsMatrix` rows by physical elevation (`ROOF` → `ELEVATED` → `GROUND` → `ISOLATED`) and aligned `README.md`, `docs/INSTALL.md`, `SKILL.md`, and `SPEC.md` with the live demo and Jira/JSM differentiation table.
- **Scopes / Dependencies Added:** None.

## ADR-008: Wave 1 & Wave 2 Production Security, Read-Only MCP & Audit Traceability (`v3.0.0`)
- **Date:** 2026-12-02
- **Decision:** Hardened SafeGate SIMOPS for production Codegeist submission across two waves:
  1. **Server-Side Live KVS Workflow Validator (`B1`):** Migrated `jira:workflowValidator` from a Jira Expression reading `issue.properties['safegate.simops']` to a Forge function (`fn-workflow-validator` in `src/services/workflowValidator.ts`) that reads authoritative Forge KVS directly, re-evaluates SIMOPS deterministically, and checks live UTC window expiration on every transition.
  2. **100% Read-Only MCP Posture (`H5`):** Retired `rovo:skill` (`skills/simops-safety-coordinator`) and the mutating `reschedule-permit-window` action from `manifest.yml` and `src/rovo/actions.ts`. SafeGate exposes strictly 3 read-only deterministic MCP tools (`check-permit-safety`, `find-safe-window`, `get-site-safety-briefing`), ensuring external AI assistants can query safety verdicts and compute safe windows without ever mutating Jira permits.
  3. **Jira Issue Security Level Visibility Filtering (`H6`):** Added `fetchIssuesVisibilityAndStatus` (`asUser()` JQL) and `src/services/visibility.ts` across Control Room, Issue Panel, and MCP pre-flight checks. Restricted Jira issues never leak titles, keys, or metadata to unauthorized callers, while remaining active in the deterministic KVS SIMOPS calculation (redacted as `RESTRICTED-PERMIT`) so physical safety is never weakened.
  4. **Four-Eyes Separation of Duties & Human-Readable Audit Trail (`H4` + live verification):** Enforced `requestedBy !== issuer` server-side with an explicit audited `ADMINISTER_PROJECTS` single-user override exposed in `SafetyGateChecklist.tsx`, and added minimal scope `read:jira-user` so `/rest/api/3/myself` resolves human-readable Jira display names in safety audit comments and `issuedBy` records (while keeping `accountId` strictly internal for Four-Eyes identity checks).
  5. **Intrinsic Zone Restrictions, Timezone Clarity, 180-Min Buffer & Data Center Evals (`H8`, `M2`, `M3`, `M8`, `M10`):** Added permanent zone-level hazard restrictions (`ZoneNode.intrinsicRestrictions`) in `ENERGY_PLANT` and `DATA_CENTER`; replaced `"All Clear"` with `"No SIMOPS pair conflicts detected"`; added live local-timezone preview alongside UTC in Issue Panel and Control Room; exposed `120 min` and `180 min` buffer policies in `CommandBar`; added 10 deterministic `DATA_CENTER` scenarios in `eval/datacenter-scenarios.json`.
- **Scopes / Dependencies Added:** Added `read:jira-user` (minimal read-only scope used exclusively for `GET /rest/api/3/myself` to record human-readable Issuing Authority display names alongside immutable `accountId` in safety audit trails). No new npm dependencies added.
