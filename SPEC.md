# SafeGate SIMOPS — Master Specification (Codegeist 2026)

## 1. Strategic Overview
- **Hackathon:** Codegeist 2026 (*"Build with context. Ship with confidence."*)
- **Deadline:** December 22, 2026 @ 12:00 PM PT (17:00 ART) | **Code Freeze:** December 17, 2026
- **Primary Category:** `Apps for Specialized Industries` (Data Center Construction/Commissioning, Critical Facilities & Industrial Operations)
- **Bonus Track Targeted:** `Best app with Atlassian MCP` (`rovo:mcp` 100% read-only tools + open-source `SKILL.md`) — *`Best Agents` / `rovo:skill` retired in `v3.0.0` (rules cap winnings at 1 Grand Prize + 1 Bonus Prize per submission).*
- **Positioning:** Pre-Permit SIMOPS Coordination & Safety Gate for teams working in Jira/JSM. Complements, and never replaces, certified site e-PTW/LOTO systems.
- **Core Hook (5-second pitch):** HVAC rigging schedules a Rooftop Chiller Crane Lift (`OVERHEAD_CRANE`) on `DC_ROOF_CHILLER` while Critical Power Engineering schedules Server Hall A Busway LOTO (`ELECTRICAL_LOTO`) directly underneath. Each Jira ticket looks valid in isolation—together they create a severe SIMOPS collision. **SafeGate SIMOPS** connects cross-team Jira context to deterministically detect 3D spatial-temporal collisions, enforce live KVS workflow gates + Four-Eyes sign-off, and auto-compute safe reschedule windows.

## 2. Hard Constraints & Judging Guardrails
1. **100% English** across UI, Jira demo tickets, Rovo prompts, `skill.md`, README/install guide, and YouTube demo video (< 3–5 min).
2. **Zero Paid Forge LLM Calls:** Never import or call paid Forge LLM APIs. All safety calculations are deterministic TypeScript; natural-language reasoning runs via Rovo (`rovo:skill`) and external MCP clients (`rovo:mcp`).
3. **Zero-Config Judge Experience:**
   - Distributable via Forge **"Start sharing your app"** installation link.
   - Stores structured permit metadata in **Forge Storage** (keyed by project/issue) while syncing human-readable labels, structured `safegate.simops` workflow properties, and audit comments to real Jira issues—requiring **zero manual Jira custom field or workflow admin setup** by judges.
   - Includes a 1-click **"Load Demo Facility"** seeder in the Project Page (presets: *Energy & Industrial Plant* and *Hyperscale Data Center*) while remaining 100% dynamic when judges create or edit any ticket.
4. **Graceful Degradation:** Core Jira Issue Panel, Control Room, and SIMOPS engine work 100% standalone even if a test site lacks Rovo UI access.

## 3. Architecture & Deterministic Core (`src/core/`)
Pure TypeScript module with zero Atlassian runtime coupling and 100% unit-test coverage:
- **6 Hazard Classes:** `HOT_WORK`, `FLAMMABLE_LINE`, `CONFINED_SPACE`, `ELECTRICAL_LOTO`, `OVERHEAD_CRANE`, `PRESSURE_NDT`.
- **Facility Zones & Adjacency Graph:** Same-zone collisions plus adjacent/vertical propagation (e.g., `OVERHEAD_CRANE` impacts zones underneath; `FLAMMABLE_LINE` impacts adjacent blast/vapor zones).
- **6×6 SIMOPS Compatibility Matrix:** Evaluates overlapping windows `(start - buffer, end + buffer)` (default 30 min purge/cooldown buffer) and outputs:
  - `PROHIBITED` — Hard block; permit cannot be approved/issued.
  - `RESTRICTED` — Allowed only when explicit mitigation controls + supervisor sign-off are checked.
  - `ALLOWED` — Compatible operations.
- **Mandatory Pre-Work Gate:** Dynamic checklist per hazard class (e.g., OSHA 1910.147 LOTO lock → stored-energy/PPE → Live-Dead-Live sequence, `0% LEL` gas-free test for `HOT_WORK`/`FLAMMABLE_LINE` as a SafeGate rule stricter than public guidance, `<10% LEL` for `CONFINED_SPACE` entry per the OSHA 1910.146(b) hazardous-atmosphere definition, fire watch, rescue plan), plus recorded atmospheric test readings checked against the site parameter profile and an isolation/LOTO reference (v3.7.0).
- **Deterministic Schedule Solver (`findNextSafeWindow`):** Scans active permits in target/adjacent zones and returns the earliest conflict-free time windows of duration `D`.

## 4. Forge Surface (`manifest.yml`)
1. **`jira:issuePanel` (UI Kit — Native & Instant):**
   - Edit permit parameters (Facility Zone, Hazard Classes, Start/End UTC/Site window).
   - Live SIMOPS status banner linking directly to conflicting cross-team Jira tickets (`PROHIBITED` / `RESTRICTED` / `CLEAR`).
   - Interactive pre-work safety checklist + **Approve & Issue Permit** gate button (syncs Jira labels `simops-blocked`, `simops-restricted`, `ptw-issued`, writes structured `safegate.simops` workflow property, and posts a safety audit comment) + 1-click **Apply Safe Window** button.
2. **`jira:projectPage` (Custom UI — React Control Room):**
   - Visual **Zone × Time** timeline matrix highlighting active permits and pulsing red/amber collision overlaps across teams.
   - Facility KPI bar (Active Permits, Blocked Collisions, Restricted Gates, Expiring Soon).
   - 1-click **Load Demo Facility** seeder (*Industrial Energy Plant* / *Critical Data Center*).
3. **`rovo:mcp` + `SKILL.md` (100% Read-Only External Surface):**
   - Exposes the 3 read-only `GET` deterministic tools (`check-permit-safety`, `find-safe-window`, `get-site-safety-briefing`) over Atlassian MCP so shift planners and operations leads can run pre-flight SIMOPS dispatch checks from any MCP client (Claude Desktop, Claude Code, Cursor, Rovo Studio) without granting external write access. Enforces `BROWSE_PROJECTS` and Jira Issue Security Levels (`asUser()`).
4. **`jira:workflowValidator` (Live Server-Side KVS Gate):**
   - Server-side Forge function (`fn-workflow-validator`) reading authoritative permit state directly from Forge KVS (immune to manual Jira Issue Property tampering), verifying `ISSUED` status, live UTC expiration, and SIMOPS clearance.

## 5. Schedule & Milestones
- **Dec 1–3:** Environment setup (`@forge/cli`, `forge site provision`), verify Jira + `rovo:agent` + `rovo:mcp` hello-world on provisioned site.
- **Dec 4–6:** Implement & unit-test `src/core/` deterministic SIMOPS engine + solver.
- **Dec 7–10:** Build Forge backend resolvers, Jira sync, Issue Panel (UI Kit), and Control Room (Custom UI React) + Demo Seeder.
- **Dec 11–13:** Wire `rovo:agent`, `rovo:action`, `rovo:mcp`, and `skill.md`; test end-to-end in Rovo Chat & external MCP client.
- **Dec 14–16:** UI/UX polish (Design = 20%), empty/error states, edge-case testing.
- **Dec 17:** **Code Freeze.**
- **Dec 18–19:** Record < 3-min YouTube demo video, write Devpost pitch & judge install instructions.
- **Dec 20:** Full clean-room install test via *"Start sharing your app"* link.
- **Dec 21:** Submit on Devpost (24h buffer before Dec 22 17:00 ART deadline).
