# Architecture & Platform Decisions — SafeGate SIMOPS

## ADR-001: Forge 16 Rovo Surface (`rovo:mcp` + `rovo:skill` + `action`)
- **Date:** 2026-12-01
- **Decision:** Combine `rovo:mcp`, `rovo:skill` (`skills/simops-safety-coordinator/SKILL.md`), and shared `action` modules alongside `jira:issuePanel` (UI Kit) and `jira:projectPage` (Custom UI) in a single Forge app.
- **Rationale:** Verified empirically via `forge lint` (`@forge/cli 16.0.0`) that declaring `rovo:agent` alongside `rovo:mcp` fails platform validation with `MANIFEST_INVALID_RULE: Agent not allowed`. Combining `rovo:mcp` + `rovo:skill` + `action` passes validation with 0 issues, deploys cleanly, and aligns with both Codegeist 2026 bonus tracks (*Best Agents* via reusable Rovo Skills/Actions + *Best app with Atlassian MCP* via `rovo:mcp` + `SKILL.md`).

## ADR-002: Minimal Forge Scopes & Runs-on-Atlassian Eligibility
- **Date:** 2026-12-01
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
  1. Keep zero-config judge installation via Forge KVS (`project:{key}:permits`) + Jira labels (`simops-blocked`, `simops-restricted`, `simops-clear`, `ptw-issued`, `ptw-pending`) + tamper-resistant Jira Issue Property (`safegate.simops`).
  2. Include a zero-scope, expression-based `jira:workflowValidator` (`safegate-simops-validator`) backed by `issue.properties['safegate.simops'].canTransition` for production teams wanting hard workflow transition blocks, while surfacing a live **Governance Alert** banner in the Issue Panel on zero-config sites if an issue is moved manually before permit issuance.
  3. Enforce a **Read-Only External MCP** posture (`rovo:mcp` exposes only `GET` inspection/planning tools: `check-permit-safety`, `find-safe-window`, `get-site-safety-briefing`), while internal Rovo Skill mutation is strictly capped to verified safe-window rescheduling (`PENDING` status only — never issuing `ISSUED` permits without human sign-off).
  4. Ground the demonstration ruleset in verified public standards — **OSHA 29 CFR 1910.252(a)(2)(iii)** (30-min federal baseline fire watch), **NFPA 51B (2019/2024)** (60-min post-hot-work fire watch, selectable via site buffer setting), **OSHA 29 CFR 1910.146** (Permit-Required Confined Spaces), **OSHA 29 CFR 1910.147** (LOTO), and **IOGP Report 577** (SIMOPS/PTW construction safety practices) — and display a clear decision-support disclaimer stating that the rules are demonstration defaults and not a certified EHS validation.
- **Scopes Added:** None (reuses existing `read:jira-work`, `write:jira-work`, `storage:app`).
