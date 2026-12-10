---
name: safegate-simops-mcp
description: Read-only Atlassian MCP skill for deterministic pre-permit SIMOPS (Simultaneous Operations) collision checks, conflict-free schedule window computation, Four-Eyes sign-off policy lookup, and shift-handover safety briefings across Jira tickets.
---

# SafeGate SIMOPS — External Atlassian MCP Skill

Connect any MCP-compatible client (Claude Desktop, Claude Code, Cursor, Rovo Studio, IDE/CLI) to the **SafeGate SIMOPS** Atlassian Forge MCP server (`rovo:mcp`) to run deterministic pre-permit SIMOPS safety checks against live Jira data.

## Connection & Admin Enablement (Atlassian Forge MCP)
1. **Enable External MCP Tools (Site Admin — disabled by default in Forge):**
   - Open **Atlassian Administration** (`https://admin.atlassian.com`) → **Apps** → **Sites** → **[Your Site]** → **Connected apps** → **SafeGate SIMOPS**.
   - Scroll to the bottom of the app details and turn on **"Enable tools"** for the installed Jira site.
2. **Connect Your MCP Client (OAuth 2.1):**
   - Remote MCP Endpoint URL: `https://mcp.atlassian.com/forge/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9`
   - Example (Claude Code CLI):
     ```bash
     claude mcp add --transport http safegate-simops https://mcp.atlassian.com/forge/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9
     ```
   - Complete the Atlassian OAuth sign-in prompt. All tool calls execute strictly under the authenticated caller's Jira permissions (`BROWSE_PROJECTS` and Jira **Issue Security Levels** verified fail-closed via `asUser()`).

## Security & Least-Privilege Posture
- **100% Read-Only External MCP Surface:** External MCP clients can inspect permits, detect spatial-temporal collisions, compute conflict-free windows, inspect required checklists and Four-Eyes sign-off policy, and generate shift briefings, but **cannot create, modify, or issue permits** externally.
- **100% Deterministic Engine:** Zero LLM calls decide safety outcomes. Every verdict (`PROHIBITED`, `RESTRICTED`, `CLEAR`, `INCOMPLETE`) is computed deterministically by the SafeGate 6×6 + 3D spatial/vertical propagation engine.

## Canonical 3-Step Pre-Flight Workflow
1. **Discover site topology & live status:** Call `get-site-safety-briefing(projectKey)` first. It returns the active facility's `zones` (with `id`, `level`, `adjacentZones`, `zonesBelow`, `zonesAbove`, `intrinsicRestrictions`), `validHazardClasses`, active conflicts, red zones, and governance alerts.
2. **Evaluate target or proposed permit:** Call `check-permit-safety(issueKey)` for an existing Jira issue, OR `check-permit-safety(projectKey, zoneId, hazards, startTime, endTime)` for a pre-flight check using a valid `zoneId` and comma-separated `hazards` from Step 1. Inspect `verdict`, `conflicts`, `requiredChecklist`, `signOffPolicy` (Four-Eyes), `intrinsicRestrictions`, and `suggestedSafeWindows`.
3. **Compute conflict-free reschedule windows:** If the verdict is `PROHIBITED` or `RESTRICTED`, call `find-safe-window` to obtain the earliest conflict-free UTC slots accounting for the site's mandatory safety buffer (SafeGate 30-min default buffer, informed by the OSHA 29 CFR 1910.252(a)(2)(iii)(B) 30-min fire watch, or a longer site-configured buffer such as 60 min; OSHA does not require a buffer between permits).

### Valid Hazard Classes (`hazards` CSV)
`HOT_WORK`, `FLAMMABLE_LINE`, `CONFINED_SPACE`, `ELECTRICAL_LOTO`, `OVERHEAD_CRANE`, `PRESSURE_NDT` *(unknown tokens are rejected fail-closed)*.

### Built-In Facility Presets & Zone IDs
- **Hyperscale Critical Data Center (`DATA_CENTER` — primary preset):** `DC_ROOF_CHILLER` (ROOF, above `DC_HALL_A` & `DC_HALL_B`), `DC_HALL_A` (GROUND, Server Hall A), `DC_HALL_B` (GROUND, Server Hall B), `DC_UPS_ROOM` (GROUND, UPS/Battery/MV Switchgear), `DC_GEN_YARD` (ISOLATED, Standby Generator Yard).
- **Industrial Energy & Process Plant (`ENERGY_PLANT` — secondary preset):** `ZONE_D` (ELEVATED, above `ZONE_A` & `ZONE_B`), `ZONE_A` (GROUND, Compressor Bay), `ZONE_B` (GROUND, Fuel Manifold), `ZONE_C` (GROUND, Electrical Substation), `ZONE_E` (ISOLATED, Tank Farm).

## Available MCP Tools (Read-Only `GET`)
1. **`check-permit-safety`**
   - Inspect an existing Jira permit (`issueKey`, e.g., `PLAT-2`) OR run a pre-flight check on proposed parameters (`projectKey`, `zoneId`, `hazards`, `startTime`, `endTime`).
   - Returns deterministic verdict, conflicting Jira issue keys (redacted as `RESTRICTED-PERMIT` if hidden by Issue Security Level), spatial relation, `requiredChecklist`, `signOffPolicy` (Four-Eyes), `intrinsicRestrictions`, and `suggestedSafeWindows`.
2. **`find-safe-window`**
   - Computes earliest conflict-free UTC time slots (with `requiredChecklist`, `signOffPolicy`, and `intrinsicRestrictions`) for an existing `issueKey` or proposed `(projectKey, zoneId, hazards, durationMinutes, earliestStart)`.
3. **`get-site-safety-briefing`**
   - Generates a structured shift-handover report for a Jira `projectKey`: facility topology (`zones` + `intrinsicRestrictions`), active permits, `PROHIBITED` pairs, `RESTRICTED` gates, red zones, permits expiring within 2 hours, overdue permits, and Jira Governance Alerts.

## Example Prompts for Shift Coordinators
- *"Can we run hot work (welding) in Server Hall B tomorrow from 10:00 to 12:00 UTC in project PLAT? If blocked, give me the next safe window, required checklist, and who must sign off."*
- *"Check if Jira ticket PLAT-2 is safe to execute right now and list any cross-team collisions."*
- *"Find the next 2-hour conflict-free window for ELECTRICAL_LOTO in DC_HALL_A for project PLAT."*
- *"Give me the shift-handover safety briefing for project PLAT, including any red zones and governance alerts."*

## Disclaimer
Demonstration ruleset informed by verified public US federal rules (**OSHA 29 CFR 1910.252(a)(2)(iii)(B)**, **1910.146**, **1910.147**, **1910.179**, **1926.441**, **10 CFR 20.1301**) UK HSE **HSG250** and **IOGP Report 577**; rules without a verified source are labelled "SafeGate rule". SafeGate SIMOPS is a pre-permit SIMOPS coordination and decision-support tool that complements, and never replaces, certified site e-PTW/LOTO systems, isolation certificates, or on-site gas testing.
