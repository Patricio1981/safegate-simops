# SafeGate SIMOPS — Team Workflow & Quality Protocol

This document defines the operating workflow for building **SafeGate SIMOPS** for Atlassian Codegeist 2026 (Code Freeze: **December 17, 2026**; Submission Deadline: **December 22, 2026, 17:00 ART**).

## 1. Four-Role Agent Team Structure (Antigravity)

1. **Orchestrator / Architect (Main Chat — High reasoning)**
   - Owns `SPEC.md`, `CONTINUIDAD.md`, `docs/DECISIONS.md`, task breakdown, acceptance criteria, final integration, and authorized `forge deploy` / `forge install` runs.
   - Never merges non-trivial work without verified tests, `forge lint`, and diff review.

2. **Specialized Builders (Subagents / `/teamwork` — guided by `.gemini/skills/forge-app-builder`)**
   - **Core & Backend Builder:** `src/core/` (pure deterministic TypeScript), `src/services/` (Forge Storage & Jira REST sync), `src/resolvers/`, and shared `src/actions/` powering both `rovo:agent` and `rovo:mcp`.
   - **Frontend & Design Builder:** `jira:issuePanel` (UI Kit / ADS) and `jira:projectPage` (Custom UI React Control Room — Zone × Time matrix, KPIs, 1-click Demo Seeder).

3. **Independent Auditor (Read-only review subagent — High reasoning, run at each milestone close)**
   - Reviews `git diff` and `manifest.yml` using the official Atlassian Forge skills in `.gemini/skills/`:
     - `forge-app-review` (platform compliance & API currency)
     - `forge-security-review` (least-privilege scopes, zero secrets, safe mutation boundaries)
     - `forge-cost-optimizer` (zero paid Forge LLM usage, minimal redundant API/storage calls)
   - Enforces the core safety invariant: **no LLM makes safety approval decisions**; every check executes through `src/core/`.

4. **QA / Eval & Judge Simulator (Automated Eval Harness + Browser Subagent)**
   - Runs fast local deterministic evals (`eval/dev-scenarios.json`) on every change and unlocks `eval/heldout-scenarios.json` **once per milestone**.
   - Verifies live UI flows on `https://one-atlas-txyi.atlassian.net` via the Browser subagent from a judge's zero-config perspective (empty states, error states, collision visuals, live recalculation).

---

## 2. Target Repository Layout

```text
manifest.yml
SKILL.md                     # Open-source skill for external MCP clients
src/
  core/                      # Pure deterministic TS (6x6 SIMOPS matrix, zone graph, checklists, solver)
  services/                  # Forge Storage + Jira REST sync (labels, audit comments, transitions)
  resolvers/                 # Shared UI Kit & Custom UI backend resolvers
  actions/                   # Shared Forge actions wired to both rovo:agent and rovo:mcp
  frontend/
    issue-panel/             # Native Jira UI Kit Issue Panel
    control-room/            # Custom UI React Control Room + 1-click Demo Seeder
prompts/                     # Versioned Rovo agent prompts & conversation starters
eval/
  dev-scenarios.json         # 20 scenarios used during iteration
  heldout-scenarios.json     # 10 locked scenarios evaluated once per milestone
  eval.test.ts               # Fast Vitest harness (<2s)
docs/
  WORKFLOW.md                # This protocol
  DECISIONS.md               # Concise Architecture Decision Records (ADRs)
  INSTALL.md                 # Zero-config judge install & verification guide
  AI_USAGE.md                # Transparent disclosure of AI tools used
```

---

## 3. Evaluation Protocol (`dev` / `held-out` Split)

Before implementing `src/core/` in H2, author **30 domain permit scenarios** covering real Permit-to-Work edge cases:
- **10 Complete & Valid:** clear permits, same-zone `PROHIBITED` / `RESTRICTED` collisions, horizontal/vertical adjacent-zone propagation, valid `findNextSafeWindow` reschedules.
- **10 Incomplete:** missing zone, missing time window, missing hazard classes, unchecked mandatory pre-work checklist items.
- **10 Ambiguous / Adversarial:** midnight/UTC boundary crossings, exact 30-min buffer edges, inverted start/end times, concurrent overlapping multi-hazard permits, and prompts attempting to coerce approval of a `PROHIBITED` permit.

Split strictly into:
- **`eval/dev-scenarios.json` (20 scenarios):** run continuously during development.
- **`eval/heldout-scenarios.json` (10 scenarios):** locked; run **only once per milestone** to detect overfitting or regressions.

---

## 4. Per-Task Execution Loop

1. **Mini-Spec (3–5 lines):** state what changes, exact files touched, and concrete acceptance criteria.
2. **Scoped Build:** implement minimal change + unit tests (log any new scope or external dependency in `docs/DECISIONS.md`).
3. **Local Automated Gate:** run `npm test` (unit + `eval/dev`), `npm run typecheck`, and `forge lint`.
4. **Milestone Audit (H1–H4):** run Independent Auditor (`forge-app-review` + `forge-security-review` + `forge-cost-optimizer`) + `eval/held-out` + live site verification.
5. **Small Clean Commit:** summarize *what changed and why*, and update `CONTINUIDAD.md` (`<= 100` lines) at phase close.

---

## 5. Milestones & Parallelism Strategy

- **H1 — Platform Spike (Dec 1–3, sequential):** Register Forge app, validate live `jira:issuePanel`, `jira:projectPage`, `rovo:agent`, and `rovo:mcp` on `one-atlas-txyi.atlassian.net`. Confirm Rovo/MCP runtime availability early; cut `rovo:mcp` cleanly only if blocked by platform constraints.
- **H2 — Eval Suite & Deterministic Core (Dec 4–6, sequential):** Create `eval/` (20 `dev` + 10 `held-out`), then implement and freeze `src/core/` with 100% deterministic unit-test coverage.
- **H3 — Parallel Surface Build (Dec 7–13, `/teamwork` parallel tracks once `src/core/` is frozen):**
  - *Track A:* Storage/Jira sync services + `jira:issuePanel` (UI Kit).
  - *Track B:* `jira:projectPage` Control Room (Custom UI React + 1-click Demo Seeder, high visual polish).
  - *Track C:* `rovo:agent` + `rovo:mcp` + versioned `prompts/` + `SKILL.md` (with mandatory confirmation before mutating Jira issues).
- **H4 — Audit, Held-Out Eval & Polish (Dec 14–16):** Full security/app/cost audit, locked `held-out` run, Browser QA as judge, UI polish, and **3-Judge Adversarial Panel #1 (Pre-Code-Freeze)**. **Code Freeze: Dec 17.**
- **H5 — Submission Package (Dec 18–21):** Record < 3-min YouTube demo, finalize `docs/INSTALL.md` and `docs/AI_USAGE.md`, clean-room install test via *"Start sharing your app"*, **3-Judge Adversarial Panel #2 (Pre-Devpost Submission)**, and submit on Devpost by **Dec 21** (24h buffer).

---

## 6. Adversarial 3-Judge Panel (Pre-Mortem Quality Gate)

To prevent blind spots and over-optimism while preserving token/quota budget, run an **independent, clean-context 3-Judge Adversarial Panel** at **exactly two gates**:
1. **Gate 1 — End of H4 (before Dec 17 Code Freeze):** Audits code, `manifest.yml`, live Jira screenshots, `SKILL.md`, and `docs/INSTALL.md`.
2. **Gate 2 — End of H5 (before Dec 21 Devpost Submission):** Audits final release build, clean-room install results, Devpost pitch text, and `< 3 min` demo script/video checklist.

### Mandatory Pre-Mortem Format
Each judge runs in a **clean read-only context** (zero builder bias), inspects **real repository evidence only** (code, manifest, live screenshots, docs, script), and **MUST output**:
- **Top 3 concrete reasons why they would NOT award SafeGate SIMOPS a prize**, citing exact file paths, line numbers, screenshots, or missing judge flows.
- **Severity rating (`BLOCKER` / `HIGH` / `MEDIUM`)** and minimal concrete fix for each finding.
- Every `BLOCKER` must be resolved before crossing the gate.

### Panel Composition
1. **Judge 1 — Atlassian / Forge Staff Engineer**
   - Evaluates strictly through `.gemini/skills/` (`forge-app-review`, `forge-security-review`, `forge-cost-optimizer`).
   - Checks *Runs on Atlassian* eligibility, minimal scopes (`read:jira-work`, `write:jira-work`, `storage:app`), zero paid Forge LLM calls, UI Kit 2 / Custom UI CSP compliance, tamper-resistant governance, and true zero-config installation.
2. **Judge 2 — Rovo & Atlassian MCP Product Manager**
   - Evaluates cross-team Jira context value, real end-to-end execution of `rovo:mcp` (read-only external posture) + `SKILL.md` from an external MCP client, `rovo:skill` confirmation guardrails, graceful degradation on sites without Rovo, and clarity of the first 30 seconds of the demo pitch/video.
3. **Judge 3 — Specialized Industries & Safety Operations Specialist**
   - Audits the 6×6 SIMOPS matrix, spatial/vertical propagation rules, mandatory checklists, and Shift Coordinator UX through **4 domain lenses**: (a) Permit-to-Work (PTW) Coordination, (b) HSE Safety Engineering, (c) Electrical / LOTO Maintenance, and (d) Hyperscale Data Center Operations.
   - Must cross-check every cited rule against **verified public standards** (**OSHA 29 CFR 1910.252(a)(2)(iii), 1910.146, 1910.147**, **NFPA 51B (2019/2024)**, **NFPA 70E**, **ASME B30**, **IOGP Report 577**).
   - **Transparency rule:** Explicitly record in `docs/AI_USAGE.md` that this panel is an AI-assisted adversarial audit and **does not replace certified human EHS/safety validation**.
