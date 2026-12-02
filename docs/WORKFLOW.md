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
- **H4 — Domain Safety Audit, Tech Audit & Polish (Dec 14–16):**
  1. **Stage 1 — Independent Industrial Safety & SIMOPS Domain Audit (`simops-domain-auditor`):** Isolated professional audit across 5 safety/operations disciplines (see `docs/DOMAIN_AUDITOR_CHARTER.md`) issuing a binding `PASS`/`FAIL` and surgical corrections.
  2. **Technical Forge Audit & Held-Out Eval:** `forge-app-review`, `forge-security-review`, `forge-cost-optimizer`, locked `RUN_HELDOUT=1 npm test`, and live Browser QA on `one-atlas-txyi.atlassian.net`. **Code Freeze: Dec 17.**
- **H5 — Submission Package & Codegeist Judges Panel (Dec 18–21):** Record < 3-min YouTube demo, finalize `docs/INSTALL.md` and `docs/AI_USAGE.md`, clean-room install test via *"Start sharing your app"*, run **Stage 2 — Adversarial Codegeist 2026 Judges Panel (Pre-Devpost Submission)**, and submit on Devpost by **Dec 21** (24h buffer).

---

## 6. Two-Stage Independent Quality Gates

To keep professional domain rigor strictly separate from hackathon judging, SafeGate SIMOPS uses **two isolated, clean-context audit stages**:

### Stage 1 — Independent Domain Safety & Operations Auditor (During H4, Pre-Code-Freeze)
- **Charter & Bibliography:** Fully specified in `docs/DOMAIN_AUDITOR_CHARTER.md`.
- **Isolation:** Runs in a clean, read-only subagent (`simops-domain-auditor`) strictly anchored to **5 professional disciplines** (PTW Coordinator, HSE Engineer, Electrical/LOTO Specialist, Hyperscale Data Center Facility Manager, Process Safety & Mechanical Integrity/NDT Specialist) and verified public standards (*OSHA 1910.252/146/147/119/1096, NFPA 51B/70E/75/855/110, ASME B30/PCC-2, 10 CFR Part 34, IOGP 577, UK HSE HSG250, Uptime Institute*).
- **Authority:** Decides **`PASS` / `CONDITIONAL PASS` / `FAIL`** strictly on safety/operational validity — zero hackathon leniency — and lists exact surgical corrections. Every `CRITICAL` and `HIGH` finding must be fixed and re-verified before Code Freeze.
- **Transparency rule:** Explicitly record in `docs/AI_USAGE.md` that this AI-assisted domain audit enforces strict public-standard cross-checking and **does not replace certified human EHS/safety sign-off**.

### Stage 2 — Adversarial Codegeist 2026 Hackathon Judges Panel (End of H4 / H5, Pre-Submission)
Runs only **after** Stage 1 passes and the app is deployed with live screenshots, `docs/INSTALL.md`, `SKILL.md`, and pitch/demo materials ready. Each judge runs in a **clean read-only context** and **MUST output** the **Top 3 concrete reasons why they would NOT award SafeGate SIMOPS a prize** (`BLOCKER` / `HIGH` / `MEDIUM`) citing real evidence:
1. **Judge 1 — Atlassian / Forge Staff Engineer:** Evaluates via `.gemini/skills/` (`forge-app-review`, `forge-security-review`, `forge-cost-optimizer`), *Runs on Atlassian* eligibility, minimal scopes, CSP compliance, tamper-resistant governance, and true zero-config installation.
2. **Judge 2 — Rovo & Atlassian MCP Product Manager:** Evaluates cross-team Jira context value, end-to-end execution of `rovo:mcp` (read-only external posture) + `SKILL.md`, `rovo:skill` confirmation guardrails, graceful degradation without Rovo, and first-30-second pitch clarity.
3. **Judge 3 — Devpost Specialized Industries & Impact Judge:** Evaluates *Quality of the Idea*, *Implementation*, *Potential Impact*, real-world industry credibility (cross-checking against Stage 1 audit clearance), and `< 3 min` demo video storytelling.
