# AI Usage & Deterministic Safety Transparency — SafeGate SIMOPS

This document transparently discloses **(1) how AI is—and is NOT—used inside the SafeGate SIMOPS runtime**, and **(2) how AI coding and review tools assisted during development**.

---

## 1. Runtime Architecture: Zero LLM Safety Decisions ($0 Paid LLM Cost)

In industrial safety and Permit-to-Work (PTW) operations, **probabilistic models must never decide whether simultaneous hazardous work is safe**. SafeGate SIMOPS enforces a strict architectural separation:

| Layer | Technology | Role & Guardrails |
|---|---|---|
| **Safety Engine (`src/core/`)** | **100% Deterministic Pure TypeScript** | Computes every `PROHIBITED` / `RESTRICTED` / `CLEAR` / `INCOMPLETE` verdict, 3D spatial relation (`SAME_ZONE`, `ADJACENT_ZONE`, `VERTICAL_ABOVE`, `VERTICAL_BELOW`), intra-permit mutual hazard check, 30/60-min safety buffer, mandatory checklists, and `findNextSafeWindow` slots. **Zero LLM calls.** |
| **Paid Forge LLM (`@forge/llm`)** | **Not Used (\$0)** | `@forge/llm` is never imported, configured, or called anywhere in the repository. |
| **External MCP (`rovo:mcp`)** | **Atlassian MCP (`GET` Read-Only)** | Exposes strictly 3 read-only deterministic tools (`check-permit-safety`, `find-safe-window`, `get-site-safety-briefing`) to external MCP clients via [`SKILL.md`](../SKILL.md). External clients **cannot create, modify, or issue permits**. |
| **Authorization Layer (`src/services/`)** | **Fail-Closed Jira `mypermissions`** | Every resolver and MCP action verifies caller `BROWSE_PROJECTS` / `EDIT_ISSUES` / `ADMINISTER_PROJECTS` permissions and **Issue Security Levels** via `api.asUser()` before reading or mutating Forge KVS, and derives audit actor identity strictly from `req.context.accountId`. |

---

## 2. Development-Time AI Assistance

SafeGate SIMOPS was built with **Google Antigravity** (Gemini models) operating under a human-directed, multi-stage engineering protocol documented in [`docs/WORKFLOW.md`](WORKFLOW.md):

1. **Specification & Architecture:**
   - The human author defined the product concept, hackathon strategy, safety invariants, zero-config architecture, and acceptance criteria in [`SPEC.md`](../SPEC.md) and [`docs/DECISIONS.md`](DECISIONS.md).
   - AI coding assistants generated and refactored TypeScript modules (`src/core/`, `src/services/`, `src/resolvers/`, `src/rovo/`, `src/frontend/`, `static/control-room/`), unit tests, and documentation under strict repository engineering rules.
2. **Official Atlassian Forge Skills:**
   - Development and verification used the official Atlassian Forge skill guidance (`forge-app-builder`, `forge-app-review`, `forge-security-review`, `forge-cost-optimizer`) to ensure Forge 16 API currency, minimal scopes, strict CSP compliance (zero inline styles), and **Runs on Atlassian** eligibility.
3. **Anti-Overfitting Deterministic Evaluation (`eval/`):**
   - A 40-scenario domain test suite covers Energy Plant and Data Center Permit-to-Work edge cases across `eval/dev-scenarios.json` (20 development scenarios), `eval/heldout-scenarios.json` (10 locked held-out scenarios evaluated only at milestone gates), and `eval/datacenter-scenarios.json` (10 Data Center scenarios). All tests (`RUN_HELDOUT=1 npm test`) pass deterministically with zero mocks of the core engine.
4. **AI-Assisted Stage 1 Domain Audit & Technical Audit:**
   - An isolated, read-only AI audit subagent (`simops-domain-auditor`) cross-checked the demonstration ruleset against public industrial standards (*OSHA 29 CFR 1910.252/146/147/119/1096, NFPA 51B/70E/855/110, ASME B30/PCC-2, 10 CFR Part 34, API RP 2009, UK HSE HSG250, Uptime Institute, and IOGP Report 577*; that audit also mentioned ISO 45001:2018, now cited only as: Reference (text not verified by SafeGate): ISO 45001:2018 (operational-control framing, not a compliance claim)). All findings were fixed and verified closed.
   - **Correction (v3.7.0):** that first audit cited several standards from model memory. A later pass checked every citation against primary texts (`NORMATIVE_EXTRACTS_v2`, `REQUIREMENTS_MATRIX`). Citations that could not be verified (NFPA, ASME, API, Uptime) were removed from the product and replaced with "SafeGate rule"; only verified OSHA/NRC/HSE/IOGP references remain.
   - **Important Disclosure:** This AI-assisted domain audit enforces strict cross-checking against public standards for hackathon engineering rigor and **does not replace certified human EHS, Process Safety, or Licensed Professional Engineer sign-off**.
5. **Human Direction & Live Verification:**
   - Every architectural decision (`ADR-001`–`ADR-008`), Forge deployment, live Atlassian Cloud verification, and submission artifact was reviewed, authorized, and validated by the human author.

---

## 3. Summary Guarantee for Judges

- **Zero hallucinated safety approvals:** Removing all AI/Rovo layers leaves 100% of the SIMOPS collision engine, checklists, safe-window solver, Issue Panel, Control Room, and Governance Alerts fully intact.
- **Zero hidden costs or external telemetry:** Every line of runtime code executes natively on Atlassian Forge with zero external data transfer.
