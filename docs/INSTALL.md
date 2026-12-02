# SafeGate SIMOPS — Judge Installation & Verification Guide

SafeGate SIMOPS is engineered for a **zero-config 60-second judge evaluation** on Jira Cloud:
- **No manual custom fields** to create.
- **No manual Jira workflow edits** required.
- **No external API keys, databases, or paid LLM setup** required (**Runs on Atlassian** eligible, \$0 LLM cost).
- **100% dynamic:** Demo presets seed real Jira tickets, and any new or edited Jira ticket configured in the SafeGate panel immediately triggers live SIMOPS collision recalculation.

---

## Option A — 1-Click Judge Install (Recommended)

1. Open the **Forge Installation Link** (*Start sharing your app*) provided in the Devpost submission.
2. Select any Jira Cloud test site and click **Install** (requested scopes: `read:jira-work`, `write:jira-work`, `storage:app`).
3. Open any Jira Software or Jira Service Management project in that site.
4. Open **SafeGate Control Room** from the project's top navigation bar (under **More** if collapsed on the new Jira navigation, or in the left project sidebar on classic navigation).

---

## 5-Minute Live Verification Walkthrough

### Step 1 — Seed a Live Facility Shift (Zero-Config)
1. In **SafeGate Control Room**, click **Load Energy Plant Demo (6 Jira Tickets)**.
   - SafeGate creates 6 real Jira issues in your project and evaluates their spatial-temporal overlap deterministically.
2. Observe the **KPI Strip** and **Zone × Time SIMOPS Matrix** (rows sorted by physical elevation: `ROOF` / `ELEVATED` above `GROUND` / `ISOLATED`):
   - **Same-Zone `PROHIBITED` collision:** Hot Work vs. Flammable Line Purge in `ZONE_B` (Fuel Manifold & Pipe Rack), pulsing red.
   - **Vertical-Drop `PROHIBITED` collision:** Overhead Crane Lift in `ZONE_D` (Elevated Upper Pipe Gallery) directly *above* active Electrical LOTO work in `ZONE_A` (Compressor Bay).
   - **Adjacent `RESTRICTED` gate:** Switchgear Busbar LOTO in `ZONE_C` adjacent to `ZONE_B` purge, requiring documented mitigation controls + named Shift Supervisor sign-off.
   - **Hatched Trailing Buffer (`+30m`):** Visually displays the mandatory post-work safety buffer. Switch **Safety Buffer Policy** to `60 min (NFPA 51B 2019/2024)` in the top Command Bar to see the hatched tail expand to `+60m` and immediately surface an additional vertical buffer collision (`ZONE_D × ZONE_B`)!
3. Test the **Quick Filter Chips** (`Blocked`, `Restricted`, `Hot Work`, `LOTO`, `Flammable`, `Vertical Drop`) and click any permit bar to inspect physical hazard mechanisms in the slide-over **Permit Inspector Drawer**.

### Step 2 — Resolve a Collision & Issue a Permit in the Native Jira Issue Panel
1. Click a blocked ticket link (e.g., the `HOT_WORK` permit in `ZONE_B`) to open it in Jira.
2. Expand the **SafeGate SIMOPS** native UI Kit issue panel.
3. Verify the **hard deterministic block:**
   - The banner shows **PROHIBITED** with clickable links to the conflicting Jira tickets and the exact spatial relation (`SAME_ZONE` / `VERTICAL_ABOVE`).
   - The **Approve & Issue Permit** button is disabled — it cannot be bypassed.
4. Click **Apply Safe Window**:
   - SafeGate deterministically moves the ticket into the earliest conflict-free UTC window across target, adjacent, and vertical zones, resets physical checklist items (preventing stale sign-offs per `ADR-005`), and updates Jira labels/audit comments.
5. Complete the mandatory pre-work checklist items (e.g., `0% LEL` gas-free verification, fire watch, extinguisher readiness) and click **Approve & Issue Permit**.
6. Refresh or inspect the Jira issue:
   - Labels automatically update to `ptw-issued` and `simops-clear`.
   - A structured safety audit comment records the actor, UTC window, zone, hazards, and verified checklist.

### Step 3 — Verify Zero-Hardcoding (Create Your Own Ticket)
1. Click **Create** in Jira and create any new issue (e.g., `"Weld flange on compressor skid"`).
2. Open the issue and open the **SafeGate SIMOPS** panel.
3. Select `ZONE_B`, check `HOT_WORK`, pick a UTC time window overlapping an existing `FLAMMABLE_LINE` permit, and click **Save & Evaluate SIMOPS**.
4. SafeGate immediately flags the new ticket as `PROHIBITED`, updates its Jira label to `simops-blocked`, re-syncs affected conflicting neighbors, and reflects the collision live in the **SafeGate Control Room**.

### Step 4 — Verify Structured Governance Gate & Live Alerts
- **Zero-Config Governance Alert:** Move an unissued, `simops-blocked`, or expired Jira ticket directly to **In Progress** on the Jira board, then reload the Issue Panel or Control Room. SafeGate raises a red **Governance Alert** flagging the unauthorized status transition.
- **Optional Hard Workflow Gate (Production Sites):** A Jira admin can optionally attach the bundled **SafeGate SIMOPS Safety Gate** (`jira:workflowValidator`) to any workflow transition to block unauthorized transitions server-side using `issue.properties['safegate.simops'].canTransition`.

### Step 5 — Switch Industry Preset (Hyperscale Data Center)
1. Return to **SafeGate Control Room** and click **Load Data Center Demo** in the top Command Bar (confirm replacing the existing Energy Plant demo dataset).
   *(Note: switching the Facility Preset dropdown alone while Energy Plant permits remain stored triggers SafeGate's fail-closed **Zone Topology Mismatch** guard rather than showing a false "All Clear".)*
2. Inspect cross-industry 3D spatial topology: `DC_ROOF_CHILLER` (`ROOF`) positioned above `DC_HALL_A` and `DC_HALL_B` (`GROUND`), adjacent `DC_UPS_ROOM` (Medium-Voltage & Battery UPS per NFPA 855 / Uptime Tier III), and isolated `DC_GEN_YARD`.

### Step 6 — Test Rovo Skill & Read-Only Atlassian MCP
> **Graceful Degradation:** If your evaluation site does not have Rovo enabled, Steps 1–5 above continue to work 100% standalone.

- **In Rovo Chat / Rovo Studio (`safegate-simops-safety-coordinator` skill):**
  - Ensure Rovo / Atlassian Intelligence is enabled on your site (skill namespace tag: `safegate`).
  - *"Run a shift-handover safety briefing for project `<YOUR_PROJECT_KEY>`."*
  - *"Check whether `<BLOCKED_ISSUE_KEY>` is safe to execute and find the next conflict-free 2-hour window."*
  - *"Reschedule `<BLOCKED_ISSUE_KEY>` to the first verified safe window."* (Verify that the agent displays the exact UTC slot and asks for explicit human confirmation before calling `reschedule-permit-window`, keeps status `PENDING`, and refuses to autonomously issue the permit.)
- **From an External MCP Client (`rovo:mcp` + [`SKILL.md`](../SKILL.md)):**
  1. **Enable External MCP Exposure (disabled by default in Atlassian Forge):** In **Atlassian Administration** (`https://admin.atlassian.com`) → **Apps** → **Sites** → **[Your Site]** → **Connected apps** → **SafeGate SIMOPS** → **Tools**, toggle ON **"Expose tools to MCP-compatible apps"**.
  2. **Connect to the App's Forge MCP Endpoint (OAuth 2.1):**
     - Endpoint URL: `https://mcp.atlassian.com/forge/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9`
     - Example (Claude Code): `claude mcp add --transport http safegate-simops https://mcp.atlassian.com/forge/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9`
  3. Invoke the 3 read-only `GET` tools: `check-permit-safety`, `find-safe-window`, and `get-site-safety-briefing`, and confirm that no write/mutation tools are exposed on the external MCP surface.

---

## Option B — Build, Test & Deploy from Source

### Prerequisites
- Node.js **v22.x** (see `.nvmrc`)
- Atlassian Forge CLI **v16+** (`npm i -g @forge/cli`) logged in via `forge login`

### Commands

```bash
# 1. Select Node 22 and install dependencies
nvm use
npm install
npm --prefix static/control-room install

# 2. Run full deterministic verification gates
npm run typecheck
npm run lint
RUN_HELDOUT=1 npm test          # 68/68 tests (unit + 20 dev + 10 locked held-out scenarios)
npm run build:control-room      # Builds static/control-room/build (strict CSP bundle)
forge lint                      # Expect: No issues found.

# 3. Deploy and install to your Atlassian Cloud development site
forge deploy
forge install --product jira --site <your-site>.atlassian.net
```

---

## Permissions & Runs-on-Atlassian Summary

| Scope | Why It Is Required |
|---|---|
| `read:jira-work` | Read Jira issue context, project issues, labels, statuses, and caller permissions (`mypermissions` fail-closed check). |
| `write:jira-work` | Sync human-readable safety labels (`simops-blocked`, `ptw-issued`), write structured `safegate.simops` issue properties (backed by live Governance Alerts), post audit comments, create demo tickets, and update rescheduled windows on explicit confirmation. |
| `storage:app` | Persist structured permit records and facility presets in Forge KVS (`@forge/kvs`) with zero Jira custom-field configuration. |

- **External Egress:** None (0 external domains).
- **Paid Forge LLM APIs:** None (`@forge/llm` is not used).
- **Forge Runtime:** `nodejs24.x` (`arm64`, 256 MB), eligible for **Runs on Atlassian**.
