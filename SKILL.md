---
name: safegate-simops-mcp
description: Read-only Atlassian MCP skill for deterministic SIMOPS (Simultaneous Operations) collision checks, conflict-free schedule window computation, and shift-handover safety briefings across Jira Permit-to-Work tickets.
---

# SafeGate SIMOPS — External Atlassian MCP Skill

Connect any MCP-compatible client (Claude Desktop, Rovo Studio, Cursor, IDE/CLI) to the **SafeGate SIMOPS** Atlassian Forge MCP server (`rovo:mcp`) to run deterministic industrial pre-flight safety checks against live Jira Permit-to-Work data.

## Security & Least-Privilege Posture
- **100% Read-Only External MCP Surface:** External MCP clients can inspect permits, detect spatial-temporal collisions, compute conflict-free windows, and generate shift briefings, but **cannot create, modify, or issue permits** externally.
- **100% Deterministic Engine:** Zero LLM calls decide safety outcomes. Every verdict (`PROHIBITED`, `RESTRICTED`, `CLEAR`, `INCOMPLETE`) is computed deterministically by the SafeGate 6×6 + spatial/vertical propagation engine.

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
Demonstration ruleset inspired by public safety standards (**OSHA 29 CFR 1910.252(a)(2)(iii), 1910.146, 1910.147**, **NFPA 51B (2019/2024)**, and **IOGP Report 577**). SafeGate SIMOPS is a decision-support conflict checker and does not replace certified physical LOTO, isolation certificates, or on-site gas testing.
