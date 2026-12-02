# SafeGate SIMOPS — Master Specification (Codegeist 2026)

## 1. Strategic Overview
- **Hackathon:** Codegeist 2026 (*"Build with context. Ship with confidence."*)
- **Deadline:** December 22, 2026 @ 12:00 PM PT (17:00 ART) | **Code Freeze:** December 17, 2026
- **Primary Category:** `Apps for Specialized Industries` (Critical Facilities, Energy, Data Centers & Industrial Operations)
- **Bonus Tracks Targeted:**
  1. `Best app with Atlassian MCP` (`rovo:mcp` read-only tools + open-source `SKILL.md`)
  2. `Best Agents` (`rovo:skill` + `action` — subject to live site verification)
  *(Note: Rules cap winnings at 1 Grand Prize + 1 Bonus Prize per submission; both surfaces reuse the exact same deterministic engine.)*
- **Core Hook (5-second pitch):** Team A schedules welding (`HOT_WORK`) in Zone B at 10:00 AM. Team B already scheduled a fuel-line purge (`FLAMMABLE_LINE`) in Zone B at 10:30 AM. Each Jira ticket looks safe in isolation—together they cause a catastrophe. **SafeGate SIMOPS** connects cross-team Jira context to deterministically detect spatial-temporal hazard collisions, enforce safety gates, and auto-compute safe reschedule windows.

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
- **Mandatory Pre-Work Gate:** Dynamic checklist per hazard class (e.g., legal OSHA 1910.147 / NFPA 70E LOTO lock → stored-energy/PPE → Live-Dead-Live sequence, `0% LEL` gas-free test for `HOT_WORK`/`FLAMMABLE_LINE` per API RP 2009 / NFPA 51B, `<10% LEL` for cold `CONFINED_SPACE` entry per OSHA 1910.146, fire watch, rescue plan).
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
3. **`rovo:skill` + `action` (`simops-safety-coordinator`):**
   - `check-permit-safety`: Evaluates an existing Jira issue or proposed work parameters against active permits.
   - `find-safe-window`: Computes the next safe execution slots for a given zone, hazard set, and duration.
   - `get-site-safety-briefing`: Generates a structured shift-handover summary of active hazards, red zones, topology zones, valid hazards, governance alerts, and upcoming expirations.
   - `reschedule-permit-window`: Reschedules a blocked issue into a deterministically verified safe window after explicit human confirmation (`confirmed=true`), keeping status `PENDING` (never autonomously issues permits).
4. **`rovo:mcp` + `SKILL.md` (100% Read-Only External Surface):**
   - Exposes the 3 read-only `GET` deterministic tools (`check-permit-safety`, `find-safe-window`, `get-site-safety-briefing`) over Atlassian MCP so shift planners and operations leads can run pre-flight SIMOPS dispatch checks from any MCP client (Claude Desktop, Rovo Studio, CLI/IDE) without granting external write access.
5. **`jira:workflowValidator` (Optional Production Hard Gate):**
   - Zero-scope expression validator (`safegate-simops-validator`) backed by `issue.properties['safegate.simops'].canTransition`, complemented by live Governance Alerts on zero-config sites.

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
