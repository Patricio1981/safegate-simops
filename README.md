# SafeGate SIMOPS — Deterministic Permit-to-Work & Simultaneous Operations for Jira

> **Atlassian Codegeist 2026 Submission** · Primary Track: **Apps for Specialized Industries** · Bonus Tracks: **Best Agents** (`rovo:skill` + `action`) & **Best app with Atlassian MCP** (`rovo:mcp` + `SKILL.md`)

---

## The 5-Second Problem

- **Team A** opens a Jira ticket to weld a pipe flange (**Hot Work**) in **Zone B** from `10:00–12:00 UTC`.
- **Team B** already scheduled a **Flammable Line Purge** in **Zone B** from `10:30–12:30 UTC`.
- **Team C** plans an **Overhead Crane Lift** in **Zone D** directly *above* Zone B at `11:00 UTC`.

Every Jira ticket looks completely valid in isolation. Together, they create a catastrophic simultaneous operations (**SIMOPS**) collision.

Enterprise Control-of-Work suites (Sphera, Enablon, Prometheus/NiSoft) solve this outside Jira at \$50k–\$300k/year and 12–18 month rollouts. **SafeGate SIMOPS** brings **deterministic 3D spatial-temporal SIMOPS collision detection, mandatory pre-work safety gates, automated safe-window rescheduling, and Rovo/MCP shift coordination natively inside Jira Cloud** — with **zero manual Jira setup**, **\$0 LLM cost**, and full **Runs on Atlassian** eligibility.

### Why Not Native Jira / JSM Change Calendar or Standalone Enterprise PTW?

| Capability | Native Jira / JSM Change Calendar | Enterprise PTW (Sphera, Enablon, Prometheus) | **SafeGate SIMOPS (Forge)** |
|---|---|---|---|
| **3D Spatial Topology (`SAME` / `ADJACENT` / `VERTICAL`)** | None (flat date/service calendar) | Yes (custom GIS/plant config) | **Yes — built-in 3D zone graph (elevated/roof above ground)** |
| **Deterministic 6×6 Hazard Matrix & Post-Work Buffers** | None | Yes | **Yes — OSHA 1910.252 (30m) / NFPA 51B (60m) + intra-permit checks** |
| **1-Click Safe-Window Solver (`findNextSafeWindow`)** | Manual re-scheduling | Rare / add-on | **Yes — O(N log N) interval sweep across target, adjacent & vertical zones** |
| **Deployment Time & Jira Native Workflow** | Built-in, no safety logic | 12–18 months, external silo (\$50k–\$300k/yr) | **< 60 sec zero-config Forge install; 100% Runs on Atlassian (\$0 LLM)** |
| **Read-Only External Atlassian MCP (`rovo:mcp`)** | Generic Jira CRUD only | None | **Yes — deterministic read-only pre-flight safety tools + `SKILL.md`** |

---

## Key Capabilities

### 1. 100% Deterministic 3D SIMOPS Engine (`src/core/`)
No LLM ever decides whether a permit is safe. Every safety verdict is computed deterministically in pure TypeScript:
- **6 Industrial Hazard Classes:** `HOT_WORK`, `FLAMMABLE_LINE`, `CONFINED_SPACE`, `ELECTRICAL_LOTO`, `OVERHEAD_CRANE`, `PRESSURE_NDT`.
- **3D Spatial Topology Propagation:** Evaluates `SAME_ZONE`, horizontal `ADJACENT_ZONE`, and vertical `VERTICAL_ABOVE` / `VERTICAL_BELOW` risks (dropped loads, spark fallout, rising flammable vapors, radiography exclusion zones).
- **Intra-Permit Mutual Hazard Check:** Detects and blocks mutually prohibited hazard combinations declared on a single permit.
- **Configurable Post-Work Safety Buffer:** Enforces a federal **30-minute** floor (**OSHA 29 CFR 1910.252(a)(2)(iii)(B)**) or **60-minute** site setting (**NFPA 51B 2019/2024**).
- **Mandatory Normative Checklists:** Dynamically generated per hazard class (0% LEL gas-free verification, legal OSHA 1910.147 / NFPA 70E LOTO lock → stored-energy/PPE → Live-Dead-Live sequence, 10 CFR 34.41 radiography controls, confined space rescue & atmospheric monitoring).
- **Deterministic Schedule Solver (`findNextSafeWindow`):** Computes the earliest conflict-free UTC windows across target, adjacent, and vertical zones in one click.

### 2. Native Jira Control Surfaces (Zero-Config)
- **`jira:issuePanel` (UI Kit / Native):** Configure zone, hazards, and UTC window directly on any Jira issue; inspect live `PROHIBITED` / `RESTRICTED` / `CLEAR` collisions with clickable links to cross-team tickets; click **Apply Safe Window** to reschedule out of conflict; complete checklists and **Approve & Issue Permit** (syncs Jira labels `simops-blocked`, `simops-restricted`, `simops-clear`, `ptw-issued`, writes structured `safegate.simops` issue properties backed by live Governance Alerts, re-syncs affected conflicting neighbors, and posts audit comments).
- **`jira:projectPage` Control Room (Custom UI React):**
  - **Zone × Time SIMOPS Matrix** sorted by physical elevation (`ROOF` → `ELEVATED` → `GROUND` → `ISOLATED`) with 30-min UTC slots, shift panning (`-2h / Shift Start / +2h`), quick filter chips (`All`, `Blocked`, `Restricted`, `Hot Work`, `LOTO`, `Flammable`, `Vertical Drop`), hatched trailing safety buffer visualization (`+30m`/`+60m`), and a fail-closed **Zone Topology Mismatch** guard if permits reference zones outside the active preset.
  - **Facility KPI Strip**, **Active Collisions & Shift Handover Summary** (*Expiring Within 2 Hours* & *Overdue / Pending Hand-Back*), **Governance Alerts Banner**, and slide-over **Permit Inspector Drawer**.
  - **1-Click Demo Facility Seeder:** Provisions 6 live Jira permit tickets for either **Industrial Energy & Process Plant** or **Hyperscale Critical Data Center** — while remaining 100% dynamic for any new or edited Jira issue.
- **`jira:workflowValidator` (Optional Production Hard Gate):** Zero-scope Jira expression validator (`safegate-simops-validator`) backed by `issue.properties['safegate.simops'].canTransition` for teams that want hard server-side transition blocking; on zero-config sites without workflow edits, moving an unissued ticket to *In Progress* surfaces an immediate **Governance Alert**.

### 3. Rovo Skill & Read-Only Atlassian MCP (`rovo:skill` + `rovo:mcp`)
All AI surfaces call the exact same deterministic engine and fail-closed permission layer (`checkProjectPermission` via `asUser()`):
- **`rovo:mcp` (`safegate-mcp`) — 100% Read-Only External Surface:** Exposes `check-permit-safety`, `find-safe-window`, and `get-site-safety-briefing` to external MCP clients (Claude Desktop, Rovo Studio, IDE/CLI) paired with our open-source [`SKILL.md`](SKILL.md). External clients can never mutate or issue permits.
- **`rovo:skill` (`simops-safety-coordinator`):** Adds `reschedule-permit-window` for Jira coordinators with strict guardrails — requires verified conflict-free UTC slots, explicit human confirmation (`confirmed=true`), keeps status `PENDING`, and **never** autonomously issues (`ISSUED`) a permit.
- **Graceful Degradation:** All Jira Issue Panel, Control Room, and deterministic SIMOPS capabilities work 100% standalone even on sites without Rovo enabled.

---

## Architecture Overview

```text
┌───────────────────────────┐   ┌───────────────────────────────┐   ┌──────────────────────────────┐
│  jira:issuePanel (UI Kit) │   │ jira:projectPage (Custom UI)  │   │ rovo:skill & rovo:mcp (GET)  │
│  Permit Gate & Reschedule │   │ Zone×Time Matrix & Control Rm │   │ Rovo Chat & External Clients │
└─────────────┬─────────────┘   └───────────────┬───────────────┘   └──────────────┬───────────────┘
              │                                 │                                  │
              └────────────────────┬────────────┴──────────────────────────────────┘
                                   ▼
            ┌────────────────────────────────────────────────────────────┐
            │  Shared Services & Fail-Closed Auth (`src/services/`)      │
            │  • `asUser()` Jira `mypermissions` check before KVS access │
            │  • Forge KVS (`storage:app`) + Jira labels/properties/logs │
            │  • `jira:workflowValidator` (`safegate.simops`)            │
            └──────────────────────────────┬─────────────────────────────┘
                                           ▼
            ┌────────────────────────────────────────────────────────────┐
            │  Pure Deterministic SIMOPS Core (`src/core/`)              │
            │  • 6×6 Hazard Matrix + 3D Spatial Graph (SAME/ADJ/VERT)    │
            │  • Intra-Permit Check + 30/60m Buffer + Checklists         │
            │  • `findNextSafeWindow` Solver · 68/68 Vitest + Eval Suite │
            └────────────────────────────────────────────────────────────┘
```

### Security, Privacy & Cost Posture
- **Runs on Atlassian Eligible:** Zero external network egress, zero third-party databases, 100% Forge-hosted (`nodejs24.x`, `arm64`, 256 MB).
- **Minimal Scopes:** `read:jira-work`, `write:jira-work`, `storage:app` only.
- **Zero Paid Forge LLM Usage:** `@forge/llm` is never imported or invoked (\$0 runtime LLM cost).
- **Independent Audits Passed:**
  - **Stage 1 Industrial Safety Domain Audit:** `PASS` across 5 safety disciplines (`21/21` findings closed — see [`docs/DOMAIN_AUDIT_REPORT.md`](docs/DOMAIN_AUDIT_REPORT.md)).
  - **Forge Technical, Security & Cost Audit:** `PASS` (`ADR-006` — fail-closed `mypermissions`, server-derived `accountId` identity, bounded KVS inputs, parallelized Jira sync, strict CSP with zero inline styles).

---

## Repository Structure

```text
manifest.yml                     # Forge 16 manifest (Issue Panel, Project Page, Validator, Rovo Skill, MCP)
SKILL.md                         # Open-source skill definition for external Atlassian MCP clients
skills/simops-safety-coordinator/# Bundled Rovo Skill instructions (rovo:skill)
src/
  core/                          # Pure deterministic TS engine (matrix, facilities, checklists, solver)
  services/                      # Forge KVS storage, Jira REST sync, fail-closed permission checks
  resolvers/                     # Backend resolvers for Issue Panel & Control Room
  rovo/                          # Shared Forge action handlers for rovo:skill and rovo:mcp
  frontend/                      # Native UI Kit jira:issuePanel
static/control-room/             # Custom UI React + Vite Control Room (strict CSP, zero inline styles)
eval/                            # 30-scenario deterministic eval suite (20 dev + 10 locked held-out)
docs/
  INSTALL.md                     # Zero-config judge installation & verification walkthrough
  AI_USAGE.md                    # Transparent disclosure of AI tools & deterministic runtime guarantees
  DECISIONS.md                   # Architecture Decision Records (ADR-001 through ADR-007)
  DOMAIN_AUDITOR_CHARTER.md      # 5-discipline industrial safety audit charter & standards bibliography
  DOMAIN_AUDIT_REPORT.md         # Stage 1 domain audit record (PASS)
  WORKFLOW.md                    # Engineering workflow & two-stage quality protocol
```

---

## Local Verification & Testing

```bash
nvm use                                        # Node v22 (.nvmrc)
npm install
npm --prefix static/control-room install

npm run typecheck                              # TypeScript strict check (0 errors)
npm run lint                                   # ESLint TypeScript/React check (0 errors)
RUN_HELDOUT=1 npm test                         # Full 68-test suite (unit + 20 dev + 10 held-out evals)
npm run build:control-room                     # Build Custom UI React Control Room bundle
forge lint                                     # Forge 16 manifest & code validation (0 issues)
```

For step-by-step judge installation and demo verification instructions, see **[`docs/INSTALL.md`](docs/INSTALL.md)**.
For AI transparency and deterministic safety boundaries, see **[`docs/AI_USAGE.md`](docs/AI_USAGE.md)**.

---

## Industrial Standards & Safety Disclaimer

SafeGate SIMOPS implements a demonstration ruleset inspired by verified public safety standards — **OSHA 29 CFR 1910.252(a)(2)(iii)**, **1910.146**, **1910.147**, **1910.119**, **1910.1096**, **NFPA 51B (2019/2024)**, **NFPA 70E (2024)**, **NFPA 855/110**, **ASME B30 / PCC-2**, **10 CFR Part 34**, **API RP 2009**, **UK HSE HSG250**, **Uptime Institute**, **IOGP Report 577**, and **ISO 45001:2018 (Clauses 6.1.2 & 8.1)** operational control framing. It is a **decision-support conflict checker** that complements, and never replaces, certified physical Lockout/Tagout (LOTO), isolation certificates, on-site atmospheric gas testing, or licensed human EHS engineering sign-off.
