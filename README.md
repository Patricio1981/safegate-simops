# SafeGate SIMOPS — Pre-Permit SIMOPS Coordination & Safety Gate for Jira

> **Atlassian Codegeist 2026 Submission (`v3.8.5`)** · Primary Track: **Apps for Specialized Industries** · Bonus Track: **Best app with Atlassian MCP** (`rovo:mcp` 100% Read-Only + `SKILL.md`)

---

## The 5-Second Problem

During **hyperscale data center construction, commissioning, and critical facilities maintenance**, contractors and operations teams already coordinate physical work through Jira and Jira Service Management (JSM) tickets:

- **HVAC Rigging** schedules a **Rooftop Chiller Crane Lift** (`OVERHEAD_CRANE`) on `DC_ROOF_CHILLER` from `10:00–12:00 UTC`.
- **Critical Power Engineering** schedules **Server Hall A Busway LOTO** (`ELECTRICAL_LOTO`) in `DC_HALL_A` directly *underneath* the crane drop zone at `10:30 UTC`.
- **Mechanical Contractors** schedule **Hot Work Welding** (`HOT_WORK`) in `DC_HALL_B` while **Cooling Operations** opens a **Confined Space Plenum Entry** (`CONFINED_SPACE`) in the same hall.

Every Jira ticket looks completely valid in isolation. Together, they create a severe simultaneous operations (**SIMOPS**) collision.

**SafeGate SIMOPS** brings **deterministic 3D spatial-temporal SIMOPS coordination, server-side workflow safety gates, Four-Eyes separation of duties, 1-click safe-window rescheduling, and read-only Atlassian MCP pre-flight checks natively inside Jira Cloud** — with **zero manual Jira setup**, **\$0 LLM cost**, and full **Runs on Atlassian** eligibility.

> **Scope & Positioning:** SafeGate SIMOPS is a **pre-permit SIMOPS coordination and safety verification layer** for planning and execution teams working in Jira/JSM. It **complements, and never replaces**, certified site e-PTW/LOTO software, physical isolation certificates, or on-site atmospheric gas testing.

### Why Not Native Jira / JSM Change Calendar or Standalone Enterprise PTW?

| Capability | Native Jira / JSM Change Calendar | Standalone Enterprise PTW | **SafeGate SIMOPS (Forge v3.8.5)** |
|---|---|---|---|
| **3D Spatial Topology (`SAME` / `ADJACENT` / `VERTICAL`)** | None (flat date/service calendar) | Yes (external silo) | **Yes — built-in 3D elevation & adjacency graph (`ROOF → GROUND → ISOLATED`)** |
| **Deterministic 6×6 Hazard Matrix & Post-Work Buffers** | None | Yes | **Yes — 30-min floor (OSHA 1910.252(a)(2)(iii)(B) fire watch) + intrinsic zone rules** |
| **1-Click Safe-Window Solver (`findNextSafeWindow`)** | Manual rescheduling | Rare / add-on | **Yes — deterministic interval sweep across target, adjacent & vertical zones** |
| **Server-Side Jira Gate & Four-Eyes Governance** | None | External to Jira | **Yes — KVS-backed `jira:workflowValidator` + Four-Eyes (`requester/editor ≠ issuer`)** |
| **Read-Only External Atlassian MCP (`rovo:mcp`)** | Generic Jira CRUD only | None | **Yes — 3 deterministic read-only pre-flight tools + `SKILL.md`** |

---

## Key Capabilities

### 1. 100% Deterministic 3D SIMOPS Engine (`src/core/`)
No LLM ever decides whether a permit is safe. Every safety verdict is computed deterministically in pure TypeScript:
- **2 Built-In Facility Presets + Custom Facility Topology (`CUSTOM`):**
  1. **Hyperscale Critical Data Center (`DATA_CENTER` — primary demo):** `DC_ROOF_CHILLER` (ROOF above `DC_HALL_A` & `DC_HALL_B`), `DC_HALL_A`, `DC_HALL_B`, `DC_UPS_ROOM`, `DC_GEN_YARD`.
  2. **Industrial Energy & Process Plant (`ENERGY_PLANT` — secondary preset):** `ZONE_D` (ELEVATED above `ZONE_A` & `ZONE_B`), `ZONE_A`, `ZONE_B`, `ZONE_C`, `ZONE_E`.
  3. **Custom Facility Topology (`CUSTOM` — Project Admin):** Clone any preset via **Customize Zones** in the Control Room to model your own site (up to 16 zones, custom names, elevation levels, horizontal/vertical adjacencies, and optional intrinsic zone restrictions) while keeping the 6×6 hazard matrix and checklists fixed and deterministic.
- **6 Industrial Hazard Classes:** `HOT_WORK`, `FLAMMABLE_LINE`, `CONFINED_SPACE`, `ELECTRICAL_LOTO`, `OVERHEAD_CRANE`, `PRESSURE_NDT`.
- **3D Spatial Topology & Intrinsic Zone Rules:** Evaluates `SAME_ZONE`, horizontal `ADJACENT_ZONE`, vertical `VERTICAL_ABOVE` / `VERTICAL_BELOW` drop/fallout risks, intra-permit mutual hazard checks, and intrinsic zone restrictions (e.g., `HOT_WORK` restricted in `DC_UPS_ROOM`, `DC_GEN_YARD` and the `ZONE_E` tank farm; `FLAMMABLE_LINE` prohibited in live server halls and substations).
- **Configurable Post-Work Safety Buffer:** 30-min floor (**OSHA 29 CFR 1910.252(a)(2)(iii)(B)**: fire watch "for at least a half hour" after hot work), or 60/90/120/180-min site settings. The 60-min option is labelled as an NFPA 51B reference whose text SafeGate has not verified (NFPA standards are not public).
- **Deterministic Schedule Solver (`findNextSafeWindow`):** Computes earliest conflict-free UTC windows across target, adjacent, and vertical zones in one click, looking up to 72 hours ahead.

### 2. Native Jira Control Surfaces & Governance
- **`jira:issuePanel` (UI Kit / Native):** Configure zone, hazards, and ISO `YYYY-MM-DD` UTC window (with local timezone preview on inputs and every safe-window suggestion) on any Jira issue; inspect `PROHIBITED` / `RESTRICTED` / `CLEAR` collisions; click **Apply Safe Window**; complete mandatory hazard checklists; enforce **Four-Eyes Separation of Duties** (requester and any prior scope editor cannot self-approve unless a Project Admin explicitly enables *Allow single-user admin override* with a mandatory justification reason in Control Room, audited as `ADMIN_SELF_APPROVAL_OVERRIDE`). Auto-revokes `ISSUED → PENDING` (`REVOKED` audit comment on every scope or control invalidation), applies `simops-invalidated` if invalidated while *In Progress*, surfaces early-start Governance Alerts, and reconciles `safegate.simops` + managed labels on load.
- **`jira:projectPage` Control Room (Custom UI React):**
  - **3D Spatial Elevation & Adjacency SVG Map (`FacilityTopologyMap`):** Interactive elevation bands (`ROOF`, `ELEVATED`, `GROUND`, `ISOLATED`) with live color-coded vertical/adjacent collision connectors, unified `RED ZONE` status across map and matrix, visible even before permits are created, and click-to-filter zones.
  - **Zone × Time SIMOPS Matrix (`SimopsMatrix`):** 8 h view (30-min UTC slots) and 24 h view (one-hour slots), shift panning, quick filters (`Blocked`, `Restricted`, `Hot Work`, `LOTO`, `Flammable`, `Vertical Drop`), hatched trailing buffers, and fail-closed **Zone Topology Mismatch** guard.
  - **Admin-Gated Config, Start-Window Policy, Audit Log & 1-Click Demo Seeder:** Requires `ADMINISTER_PROJECTS`, exposes a read-only **Configuration & Governance Audit Log** in Control Room, enforces mandatory justification reasons for Four-Eyes overrides, protects active non-demo permits server-side, and enforces server-side `confirmReplace=true`.
- **`jira:workflowValidator` (Live Server-Side KVS Gate):** Reads authoritative permit state directly from Forge KVS (immune to manual Jira Issue Property tampering), re-evaluates SIMOPS collisions, verifies `ISSUED` status, checks live UTC expiration (`now >= endTime`), enforces Shift Supervisor sign-off on `RESTRICTED` permits (a different Jira user who signs off in their own session; a typed name is not accepted), blocks a start whose latest gas test is out of limits or older than 60 min, and optionally blocks early transitions before `startTime` when **Start-Window Policy** is set to `Strict` (`15 min` or `30 min` grace; default `Flexible` allows staging while surfacing an early-start Governance Alert).

### 3. Evidence on the Permit (v3.7.0)
- **Atmospheric test record:** Hot work and confined-space permits cannot be issued without a recent reading of O2, LEL, H2S and CO, entered in the order the OSHA confined-space rule asks for (oxygen, flammables, toxics; 29 CFR 1910.146(d)(5)(iii)), with detector ID, tester name or initials and test time on every reading (1910.146(f)(10)).
- **US reference parameter profile:** Every gas limit shows its public source (OSHA 1910.146(b), OSHA Table Z-2, NIOSH Pocket Guide) or the label "SafeGate default" where no public number exists. A Project Admin can make a value stricter, never looser than the floor; the server rejects looser values and every change is written to the audit log. This is a profile based on public OSHA/NIOSH/NRC text, not a compliance claim.
- **Isolation / LOTO reference:** LOTO, line-break and confined-space permits carry the lockbox, isolation certificate or tag numbers before issue.
- **Close-out (hand-back):** An issued permit is closed as *work completed* with an optional hand-back note and a CLOSED audit comment, separate from Revoke / Cancel.
- **Exports and field copy:** The Control Room exports the permit register and the configuration audit log as CSV (cells that could run as spreadsheet formulas are neutralized) and prints a field copy of any permit for display at the work site; anything other than a live issued permit prints with a "do not start work" banner.

### 4. 100% Read-Only Atlassian MCP (`rovo:mcp` + `SKILL.md`)
External MCP clients (Claude Desktop, Claude Code, Cursor, Rovo Studio) connect via OAuth 2.1 to `https://mcp.atlassian.com/forge/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9`:
- **`get-site-safety-briefing`:** Live shift handover, facility topology (`zones` + `intrinsicRestrictions`), active conflicts, red zones, overdue permits, and Jira Governance Alerts.
- **`check-permit-safety`:** Deterministic evaluation of an existing Jira ticket or pre-flight parameters, returning verdict, conflicts, `requiredChecklist`, `signOffPolicy` (Four-Eyes), `intrinsicRestrictions`, and suggested safe windows.
- **`find-safe-window`:** Deterministic earliest conflict-free UTC windows with `requiredChecklist`, `signOffPolicy`, and `intrinsicRestrictions`.
- **Read-Only by Design & Issue Security Level Aware:** External MCP clients can never create, edit, or issue permits. All Control Room, Issue Panel, and MCP surfaces enforce Jira `BROWSE_PROJECTS` and **Issue Security Levels** (`asUser()` JQL/issue checks), redacting restricted neighbor tickets as `RESTRICTED-PERMIT` without weakening physical SIMOPS detection.

---

## Security, Privacy & Cost Posture
- **Runs on Atlassian Eligible:** Zero external network egress, zero third-party databases, 100% Forge-hosted (`nodejs24.x`, `arm64`, 256 MB).
- **Minimal Scopes:** `read:jira-work`, `read:jira-user`, `write:jira-work`, `storage:app`.
- **Zero Paid Forge LLM Usage:** `@forge/llm` is never imported or invoked (\$0 runtime LLM cost).
- **Authoritative State:** All safety verdicts, Four-Eyes checks, and workflow validations read Forge KVS server-side; the `safegate.simops` Jira Issue Property is a read-only projection reconciled on load and never trusted as a gate.

---

## Known Limitations
- **Permit required by default (v3.9.0):** `jira:workflowValidator` blocks a Jira issue with no SafeGate permit from moving to *In Progress*. A Project Admin can turn this off in the Control Room ("Permit required before work starts") only with a written reason, recorded in the Audit Log. Shared projects that mix PTW and non-PTW tickets should attach the validator to a dedicated Permit-to-Work issue type/workflow.
- **1-Hop Spatial Propagation:** Spatial conflict propagation evaluates same-zone, direct horizontal adjacency, and direct vertical above/below relationships; multi-hop (2+ hop) blast/dispersion modeling is out of scope.
- **Preset Zone Rules & Two-Step Restriction Removal:** Intrinsic zone restrictions are modeled for `DATA_CENTER` (`DC_HALL_A`, `DC_HALL_B`, `DC_UPS_ROOM`, `DC_GEN_YARD`) and `ENERGY_PLANT` (`ZONE_C`, `ZONE_E`). In `CUSTOM` mode, removing an intrinsic restriction on an existing zone, or deleting a zone that carries one, requires explicit confirmation (Project Admin only, and the removals are recorded in `config_audit`). A first custom layout that shares no zone with the preset is a new design, not a deletion, so it needs no confirmation.
- **Decision-Support Boundary:** SafeGate SIMOPS complements, and never replaces, certified site e-PTW/LOTO systems, physical isolation certificates, or on-site atmospheric gas testing.

---

## Local Verification & Testing

```bash
nvm use                                        # Node v24 (.nvmrc; matches Forge nodejs24.x runtime)
npm install
npm --prefix static/control-room install

npm run typecheck                              # TypeScript strict check (0 errors)
npm run lint                                   # ESLint TypeScript/React check (0 errors)
RUN_HELDOUT=1 npm test                         # Full 274-test suite (unit + 40 eval scenarios)
npm run build:control-room                     # Build Custom UI React Control Room bundle
forge lint                                     # Forge 16 manifest & code validation
```

For step-by-step judge installation, MCP enablement, and workflow validator setup, see **[`docs/INSTALL.md`](docs/INSTALL.md)**.
For AI transparency and deterministic safety boundaries, see **[`docs/AI_USAGE.md`](docs/AI_USAGE.md)**.

---

## Standards Reference & Disclaimer

SafeGate SIMOPS rules are SafeGate rules. Where a rule follows a public text, the app names it: **OSHA 29 CFR 1910.252(a)(2)** (hot work: 30-min fire watch, 35 ft clearance), **1910.146** (permit-required confined spaces: hazardous-atmosphere limits, testing order, test records), **1910.147** (lockout/tagout), **1910.179(n)(3)(vi)** and **1926.1425** (loads over people, fall zone), **NRC 10 CFR Part 34 and 20.1301** (industrial radiography, 2 mrem in any one hour), **OSHA Table Z-2 and the NIOSH Pocket Guide** (H2S and CO limits), and **UK HSE HSG250 / IOGP Report 577** (permit-to-work and SIMOPS guidance). Rules that are stricter than any public text (for example 0 % LEL for hot work, or no hot work in the same zone as a confined-space entry) are labelled "SafeGate rule". Paywalled standards (NFPA, ASME, API) are not cited as sources because SafeGate cannot verify their text; the 60-min buffer option is labelled as an NFPA 51B reference not verified by SafeGate. Reference (text not verified by SafeGate): ISO 45001:2018 (operational-control framing, not a compliance claim). It is a **pre-permit SIMOPS coordination and decision-support tool** that complements, and never replaces, certified physical LOTO, isolation certificates, on-site gas testing, or licensed human EHS sign-off.
