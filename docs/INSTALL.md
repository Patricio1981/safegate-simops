# SafeGate SIMOPS (`v3.8.5`) — Judge Installation & Verification Guide

**SafeGate SIMOPS** is a zero-config Atlassian Forge app for **Pre-Permit SIMOPS Coordination & Safety Gates** in Jira Cloud, designed for **data center construction/commissioning, critical facilities, and contractor operations** (with an additional **Industrial Energy & Process Plant** preset). It complements, and never replaces, certified site e-PTW/LOTO systems.

---

## 1. Zero-Config Installation (< 60 seconds)

1. Open the **Atlassian Forge Distribution Link** provided in the Devpost submission.
2. Select your Jira Cloud test site and click **Get it now** / **Install**.
3. Approve the minimal Forge scopes:
   - `read:jira-work` — read issue metadata, permissions (`mypermissions`), and Issue Security Level visibility.
   - `read:jira-user` — resolve human-readable Jira `displayName` for safety audit comments.
   - `write:jira-work` — sync managed labels (`simops-*`, `ptw-*`, `simops-invalidated`), structured `safegate.simops` property, and audit comments.
   - `storage:app` — store authoritative permit state, facility config, and config audit log in Forge Hosted Storage (KVS).
4. **No manual custom fields or workflow edits are required** to test the Control Room and Issue Panel.
   - *Empty Jira site tip:* If creating a brand-new project on an empty site, choose **Software Development → Company-managed** (Kanban or Scrum) so you have full workflow validator support. **Jira Service Management (JSM)** company-managed spaces are also supported for the Issue Panel, Control Room, and workflow validator.

---

## 2. Opening the SafeGate Control Room

1. Open any Jira Software or Jira Service Management project (e.g., `PLAT`).
   - *Note (fresh company-managed projects):* Jira Cloud may not automatically assign the project creator to the **Administrators** project role. To use Project Admin controls (*Customize Zones*, *Facility Preset*, *Safety Buffer*, *Start-Window Policy*, *Single-User Admin Override*, or *Demo Seeder*), verify your account has the **Administrators** role under **Project Settings → Access / People**.
2. In the left sidebar or top project navigation bar, click **SafeGate Control Room**.
   - *Note (fresh Jira Cloud 2026 projects):* If **SafeGate Control Room** is not pinned in the top project navigation bar yet, click **`+` (Add to navigation)** → **Apps** → **SafeGate Control Room** → **Add to navigation**.
   - *Note (narrow Jira 2026 view):* If the project navigation bar collapses items, click **More** (`More 9+`) → **SafeGate Control Room**.
3. On a fresh project (default preset: **Hyperscale Critical Data Center**), SafeGate displays the live 3D facility map and the onboarding options: **Model Your Site (Customize Zones)** or **Load Data Center Demo**.
4. Click **Load Data Center Demo** (primary demo preset) — requires Jira `ADMINISTER_PROJECTS`.
   - SafeGate creates 6 real Jira tickets with realistic same-zone, adjacent-zone, and vertical crane drop-zone collisions (`DC_ROOF_CHILLER` above `DC_HALL_A` & `DC_HALL_B`), plus `DC_UPS_ROOM` and `DC_GEN_YARD`.
   - You can also switch presets to **Industrial Energy & Process Plant (`ENERGY_PLANT`)** or configure the post-work safety buffer (`30 min` floor per OSHA 29 CFR 1910.252(a)(2)(iii)(B); `60 min` is offered as an NFPA 51B reference option whose text SafeGate has not verified; up to `180 min`).

---

## 3. Verifying the Deterministic Safety Flow & Four-Eyes Governance

1. From the **3D Spatial Elevation & Adjacency Map** or **Zone × Time SIMOPS Matrix**, click any **PROHIBITED** ticket (for example, Server Hall A Busway LOTO colliding vertically with the Rooftop Chiller Crane Lift).
2. Open the **SafeGate SIMOPS** issue panel: on a newly opened Jira issue, click the **Apps (`⬡`)** icon directly below the issue title and select **SafeGate SIMOPS** to attach and expand the panel:
   - Inspect the deterministic `PROHIBITED` collision verdict and clickable link to the conflicting ticket.
   - Click **Apply Safe Window** to reschedule into the earliest conflict-free UTC slot (respecting the configured buffer).
   - Complete all mandatory pre-work checklist items.
3. **Four-Eyes Separation of Duties:**
   - By default, the Jira user who authored or last modified the permit scope **cannot** self-approve (`Approve & Issue Permit` is blocked).
   - Have a second Jira user approve and issue the permit — or, for single-user evaluation, a Project Admin can enable **Allow single-user admin override** in the Control Room and confirm the audited `ADMIN_SELF_APPROVAL_OVERRIDE` checkbox.
   - Verify the Jira audit comment records both the **Permit Requester** and **Issuing Authority** using their human-readable Jira display names (without exposing raw `accountId` strings).

---

## 4. Attaching the Live Server-Side Workflow Validator (Required for Hard Blocking & Strict Start-Window Policy)

> **Important:** Both transition blocking (blocking `PENDING`, `PROHIBITED`, or expired permits) and **Strict Start-Window Policy** (`15 min` / `30 min` early-start blocking) **only block transitions that have the `SafeGate SIMOPS Safety Gate` validator attached**. Without the validator attached, SafeGate surfaces live Governance Alerts in the Issue Panel and Control Room rather than blocking Jira transitions.

To enforce hard server-side transition blocking backed by Forge KVS (immune to manual Jira Issue Property tampering):

1. Go to **Project Settings → Workflows** and edit the active workflow (requires a **company-managed** Jira Software or Jira Service Management project).
2. Click the transition into active work:
   - In **Jira Software**, select **`To Do → In Progress`** (or **`All → In Progress`**).
   - In **Jira Service Management (JSM)**, select the **`Start progress`** transition.
3. Open **Rules / Validators → Add validator → `SafeGate SIMOPS Safety Gate`**. Attach it **only** to that one transition. The validator checks the permit on the issue, not the destination status, so on a global (`All → ...`) transition it would also fire on transitions that have nothing to do with starting work, for example a ticket already revoked back to `PENDING` while *In Progress* would be blocked from any other move too.
4. Click **Update workflow** to publish.
5. Verify:
   - A ticket with a `PENDING`, `PROHIBITED`, or expired permit is **blocked** from moving to *In Progress*.
   - A ticket with an `ISSUED`, conflict-free, non-expired permit **passes** under the default **Flexible** Start-Window Policy (while surfacing an early-start Governance Alert in the Issue Panel and Control Room if moved to *In Progress* before `startTime`).
   - Switching **Start-Window Policy** to **Strict (15 min / 30 min)** in Control Room additionally hard-blocks transitions before the permit's start window opens.
   - A ticket with no SafeGate permit is **blocked** by default (v3.9.0). A Project Admin can allow it with the Control Room toggle "Permit required before work starts", which asks for a reason and records it in the Audit Log.
   - If an already *In Progress* permit is invalidated (e.g., scope edited or checklist unchecked), SafeGate auto-revokes it to `PENDING`, writes a `REVOKED` audit comment, applies the `simops-invalidated` label, and displays a prominent **ACTIVE WORK INVALIDATED** alert in the panel.
   - **What counts as "In Progress" for Governance Alerts:** a ticket whose Jira status is in the *In Progress* status category, in any site language. Queue columns that Jira also places in that category are treated as not started: *Selected for Development* / *Seleccionado para desarrollo* / *Selecionado para desenvolvimento* and *Ready for Development* / *Listo para desarrollo*, plus the Jira Service Management waiting statuses *Pending*, *Waiting for customer*, *Waiting for support* and *Waiting for approval* (and their Spanish and Portuguese names). A ticket waiting there raises no alert and gets no `simops-invalidated` label. "Permit revoked while in progress" is shown only for a permit that was actually issued and then revoked.

---

## 5. Enabling & Testing External Atlassian MCP (`rovo:mcp`)

External MCP tools are disabled by default in Forge and must be enabled once by a Site Admin:

1. Open **Atlassian Administration** (`https://admin.atlassian.com`) → **Apps** → **Sites** → **[Your Site]** → **Connected apps** → **SafeGate SIMOPS**.
2. Scroll to the bottom of the app details and turn on **"Enable tools"** (exposes the app's MCP tools to MCP-compatible clients).
3. Connect any MCP-compatible client (Claude Desktop, Claude Code, Cursor, Rovo Studio) via OAuth 2.1 to:
   ```text
   https://mcp.atlassian.com/forge/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9
   ```
   Example (Claude Code CLI):
   ```bash
   claude mcp add --transport http safegate-simops https://mcp.atlassian.com/forge/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9
   ```
4. Pair with [`SKILL.md`](../SKILL.md) and test the 3 read-only deterministic tools:
   - `get-site-safety-briefing(projectKey)`
   - `check-permit-safety(projectKey, zoneId, hazards, startTime, endTime)` or `check-permit-safety(issueKey)`
   - `find-safe-window(projectKey, zoneId, hazards, durationMinutes, earliestStart)`

All MCP calls are **100% read-only** (`readOnlyHint: true`, `destructiveHint: false`) and enforce Jira `BROWSE_PROJECTS` and **Issue Security Levels** (`asUser()`).

---

## 6. Optional: Customize Your Own Site Topology (`CUSTOM`)

1. In the **SafeGate Control Room** (as a Jira Project Administrator), click **⚙ Customize Zones**.
2. Choose **Start from Preset** (`DATA_CENTER` or `ENERGY_PLANT`), rename the facility (e.g., `Hospital Wing Renovation`), and edit zone names, elevation levels (`ROOF`, `ELEVATED`, `GROUND`, `ISOLATED`), horizontal adjacencies, vertical `Zones Directly Below` links, or intrinsic zone restrictions (up to 16 zones).
3. Click **Save Custom Topology**. SafeGate deterministically symmetrizes links, rejects cycles/self-references, blocks deleting zones with active `ISSUED`/`PENDING` permits, auto-revokes any `ISSUED` permit invalidated by new conflicts, and propagates the custom topology immediately to the Issue Panel, Workflow Validator, and all 3 MCP tools.

---

## 7. Evidence on the Permit (v3.7.0)

All labels below are the literal button and field names rendered by SafeGate.

1. **Atmospheric test (HOT_WORK, CONFINED_SPACE):** in the issue panel, the **Atmospheric Test Record** card lists the active limits from the site parameter profile. Enter O₂ %, LEL %, H₂S ppm, CO ppm, detector ID, tester and the test time (UTC), then record it. Issuance stays blocked until the latest reading is inside the limits and younger than the profile's validity window.
2. **Isolation reference (ELECTRICAL_LOTO, FLAMMABLE_LINE, CONFINED_SPACE):** fill **Isolation / LOTO reference** (lock or isolation certificate number from the site's own LOTO system) before approving.
3. **Close-out:** on an `ISSUED` permit, tick the hand-back confirmation and click **Close Permit — Work Complete**. The permit becomes `CANCELLED` with close reason `COMPLETED`, and an audit comment is posted.
4. **Parameter profile:** in the Control Room, **View Profile** shows each parameter with its source (or "SafeGate default"). Project administrators can change a value with **Adjust** (never past the floor, the published limit; the table marks each value as stricter or looser than the reference) or **Reset** it; every change is written to the configuration audit log.
5. **CSV exports:** in the Control Room audit panel, **Export Permit Register (CSV)** and **Export Audit Log (CSV)** download spreadsheet-safe files (formula-injection guarded).
6. **Printable field copy:** open a permit in the Control Room drawer and click **Print Field Copy**. Non-live permits print with a VOID banner.

## 7b. Handing a Permit to the Issuing Authority (v3.8.0)

On a `PENDING` permit, the issue panel shows **Issuing Authority (Four-Eyes)**. Pick a Jira user in the user picker and press **Notify Issuing Authority**: SafeGate adds a comment on the issue that mentions that user, and Jira sends the notification. The requester and any scope editor are refused, and so is a user who cannot open the issue. SafeGate sends nothing by itself and runs no schedule.

## 7c. Larger Sites and Day View (v3.8.0)

Custom facilities support up to **16 zones**; a level with more than four zones wraps into several rows on the map. The matrix has an **8 h** view (30-minute slots) and a **24 h** view (one-hour slots, panned 6 h at a time).

## 8. Known Limitations Relevant to Judges

- **Jira Service Management projects:** the SafeGate issue panel is shown to users with an agent role on the project. Customer-only users do not see it.
- **Jira labels:** SafeGate mirrors the verdict into issue labels as the acting user. If that user cannot edit the issue's fields, the labels are not updated and the panel shows a **Jira labels not updated** notice; the permit record and the audit comment remain correct.
- Existing `PENDING` hot work or confined space permits created before v3.7.0 (when atmospheric tests were introduced) need an atmospheric test reading before they can be issued.
