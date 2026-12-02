# Stage 1 Industrial Safety & SIMOPS Domain Audit Record

- **Auditor:** Isolated 5-discipline read-only subagent (`simops-domain-auditor`) governed by `docs/DOMAIN_AUDITOR_CHARTER.md`.
- **Date:** 2026-12-02
- **Run #1 Verdict:** `FAIL` (5 `CRITICAL`, 10 `HIGH`, 4 `MEDIUM`, 2 `LOW` — `AUD-01` through `AUD-21`).
- **Run #2 Verification Verdict (Commit `3c19912`):** **`PASS`** — **21/21 `VERIFIED CLOSED`** across all 5 disciplines (`PTW Coordinator`, `HSE Safety Engineer`, `Electrical/LOTO Specialist`, `Hyperscale Data Center Facility Manager`, `Process Safety & Mechanical Integrity / NDT-RSO`). Full technical record in `docs/DECISIONS.md` (`ADR-005`).
- **Transparency Note:** AI-assisted public-standard cross-check (OSHA, NFPA, ASME, 10 CFR 34, API RP 2009, UK HSE HSG250, Uptime Institute, IOGP 577); does not replace certified human EHS sign-off.

## Remaining Optional Improvements (`LOW` — Non-Blocking)

Carry these 3 surgical polish items into the H4 technical closeout if desired:

1. **`AUD-R01` (`LOW` — PTW Coordinator / UK HSE HSG250):**
   - **File:** `static/control-room/src/components/CollisionsPanel.tsx` (around lines 14, 127–150)
   - **Gap:** `briefing.overduePermits` is computed in `src/core/engine.ts` and exposed in Rovo/MCP (`src/rovo/actions.ts`), but Control Room's `CollisionsPanel.tsx` only renders `expiringWithinTwoHours`.
   - **Minimal Fix:** Render a compact `"Overdue / Pending Hand-Back (${briefing.overduePermits.length})"` block below `expiringWithinTwoHours` when `overduePermits.length > 0`.

2. **`AUD-R02` (`LOW` — PTW Coordinator / UK HSE HSG250):**
   - **File:** `src/frontend/index.tsx` (around lines 405–413, 860)
   - **Gap:** Backend deterministically blocks issuing expired windows (`endTime <= now`), but the client-side `Approve & Issue Permit` button stays enabled until clicked.
   - **Minimal Fix:** Include `Date.parse(permit.endTime) > Date.now()` (or `Boolean(evaluation?.canApprove)`) in `canClickApprove` and surface an explicit expiry helper line when expired.

3. **`AUD-R03` (`LOW` — Electrical/LOTO / OSHA 1910.147 & NFPA 70E):**
   - **File:** `src/frontend/index.tsx:32`
   - **Gap:** `ELECTRICAL_LOTO` selector label currently reads `'Electrical LOTO (High/Medium Voltage)'`, omitting LV (≥ 50V AC/DC) and UPS DC battery strings.
   - **Minimal Fix:** Change label to `'Electrical LOTO (LV/MV/HV & Stored Energy)'`.
