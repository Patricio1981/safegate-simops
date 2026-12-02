---
name: safegate-simops-mcp
description: Read-only Atlassian MCP skill for deterministic SIMOPS (Simultaneous Operations) collision checks, conflict-free schedule window computation, and shift-handover safety briefings across Jira Permit-to-Work tickets.
---

# SafeGate SIMOPS — External Atlassian MCP Skill

Connect any MCP-compatible client (Claude Desktop, Claude Code, Rovo Studio, Cursor, IDE/CLI) to the **SafeGate SIMOPS** Atlassian Forge MCP server (`rovo:mcp`) to run deterministic industrial pre-flight safety checks against live Jira Permit-to-Work data.

## Connection & Admin Enablement (Atlassian Forge MCP)
1. **Enable External MCP Tools (Site Admin — disabled by default in Forge):**
   - Open **Atlassian Administration** (`https://admin.atlassian.com`) → **Apps** → **Sites** → **[Your Site]** → **Connected apps** → **SafeGate SIMOPS** → **Tools**.
   - Enable **"Expose tools to MCP-compatible apps"** for the installed Jira site.
2. **Connect Your MCP Client (OAuth 2.1):**
   - Remote MCP Endpoint URL: `https://mcp.atlassian.com/forge/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9`
   - Example (Claude Code CLI):
     ```bash
     claude mcp add --transport http safegate-simops https://mcp.atlassian.com/forge/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9
     ```
   - Complete the Atlassian OAuth sign-in prompt. All tool calls execute strictly under the authenticated caller's Jira permissions (`BROWSE_PROJECTS` verified fail-closed via `mypermissions`).

## Security & Least-Privilege Posture
- **100% Read-Only External MCP Surface:** External MCP clients can inspect permits, detect spatial-temporal collisions, compute conflict-free windows, and generate shift briefings, but **cannot create, modify, or issue permits** externally.
- **100% Deterministic Engine:** Zero LLM calls decide safety outcomes. Every verdict (`PROHIBITED`, `RESTRICTED`, `CLEAR`, `INCOMPLETE`) is computed deterministically by the SafeGate 6×6 + spatial/vertical propagation engine.

## Canonical 3-Step Pre-Flight Workflow
1. **Discover site topology & live status:** Call `get-site-safety-briefing(projectKey)` first. It returns the active facility's `zones` (with `id`, `level`, `adjacentZones`, `zonesBelow`, `zonesAbove`), `validHazardClasses`, active conflicts, red zones, and governance alerts.
2. **Evaluate target or proposed permit:** Call `check-permit-safety(issueKey)` for an existing Jira issue, OR `check-permit-safety(projectKey, zoneId, hazards, startTime, endTime)` for a pre-flight check using a valid `zoneId` and comma-separated `hazards` from Step 1.
3. **Compute conflict-free reschedule windows:** If the verdict is `PROHIBITED` or `RESTRICTED`, call `find-safe-window` to obtain the earliest conflict-free UTC slots accounting for the site's mandatory safety buffer (`30 min` OSHA 1910.252 baseline or `60 min` NFPA 51B).

### Valid Hazard Classes (`hazards` CSV)
`HOT_WORK`, `FLAMMABLE_LINE`, `CONFINED_SPACE`, `ELECTRICAL_LOTO`, `OVERHEAD_CRANE`, `PRESSURE_NDT` *(unknown tokens are rejected fail-closed)*.

### Built-In Facility Presets & Zone IDs
- **Industrial Energy & Process Plant (`ENERGY_PLANT`):** `ZONE_D` (ELEVATED, above `ZONE_A` & `ZONE_B`), `ZONE_A` (GROUND, Compressor Bay), `ZONE_B` (GROUND, Fuel Manifold), `ZONE_C` (GROUND, Electrical Substation), `ZONE_E` (ISOLATED, Tank Farm).
- **Hyperscale Critical Data Center (`DATA_CENTER`):** `DC_ROOF_CHILLER` (ROOF, above `DC_HALL_A` & `DC_HALL_B`), `DC_HALL_A` (GROUND, Server Hall A), `DC_HALL_B` (GROUND, Server Hall B), `DC_UPS_ROOM` (GROUND, UPS/Battery/MV Switchgear), `DC_GEN_YARD` (ISOLATED, Standby Generator Yard).

## Available MCP Tools (Read-Only `GET`)
1. **`check-permit-safety`**
   - Inspect an existing Jira permit (`issueKey`, e.g., `PLAT-2`) OR run a pre-flight check on proposed parameters (`projectKey`, `zoneId`, `hazards`, `startTime`, `endTime`).
   - Returns deterministic verdict, conflicting Jira issue keys, spatial relation (`SAME_ZONE`, `ADJACENT_ZONE`, `VERTICAL_ABOVE`, `VERTICAL_BELOW`), physical hazard mechanism, and suggested safe windows.
2. **`find-safe-window`**
   - Computes the earliest conflict-free UTC time slots (accounting for the site's configured safety buffer: 30-min OSHA 1910.252 baseline or 60-min NFPA 51B) for an existing `issueKey` or proposed `(projectKey, zoneId, hazards, durationMinutes, earliestStart)`.
3. **`get-site-safety-briefing`**
   - Generates a structured shift-handover report for a Jira `projectKey`: active permits, `PROHIBITED` pairs, `RESTRICTED` gates, red zones, permits expiring within 2 hours, and **Jira Governance Alerts** (issues moved to active/done status without an issued permit).

## Example Prompts for Shift Coordinators
- *"Check if Jira ticket PLAT-2 is safe to execute right now and list any cross-team collisions."*
- *"Run a pre-flight SIMOPS check for HOT_WORK in ZONE_B of project PLAT from 2026-12-10T10:30:00Z to 2026-12-10T12:30:00Z."*
- *"Find the next 2-hour conflict-free window for ELECTRICAL_LOTO in DC_HALL_A for project PLAT."*
- *"Give me the shift-handover safety briefing for project PLAT, including any red zones and governance alerts."*

## Disclaimer
Demonstration ruleset inspired by public safety standards (**OSHA 29 CFR 1910.252(a)(2)(iii), 1910.146, 1910.147**, **NFPA 51B (2019/2024)**, **IOGP Report 577**, and **ISO 45001:2018 Clauses 6.1.2 & 8.1** operational control framing). SafeGate SIMOPS is a decision-support conflict checker and does not replace certified physical LOTO, isolation certificates, or on-site gas testing.
