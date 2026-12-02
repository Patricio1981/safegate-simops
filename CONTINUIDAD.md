# CONTINUIDAD — SafeGate SIMOPS (Codegeist 2026)

## Bloque fijo de infraestructura y proyecto
- **Workspace:** `/home/pato/Descargas/JIRA`
- **Concurso:** Atlassian Codegeist 2026 (`https://codegeist2026.devpost.com/`)
- **Cierre oficial:** Martes 22 dic 2026, 17:00 ART (12:00 PM PT) | **Code Freeze:** 17 dic 2026
- **Track principal:** `Apps for Specialized Industries`
- **Bonus objetivo:** `Best Agents` (`rovo:skill` + `action`) + `Best app with Atlassian MCP` (`rovo:mcp` read-only + `SKILL.md`) *(tope reglamento: máx. 1 Grand + 1 Bonus por entrega)*
- **App Forge registrada:** `SafeGate SIMOPS` | `app.id`: `ari:cloud:ecosystem::app/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9` | Runtime `nodejs24.x` (`arm64`, 256 MB) | Elegible *Runs on Atlassian*
- **Developer Space:** `Patricio` (`119df60a-f4b1-4836-afc1-19773f7d6079`)
- **Entorno local:** Linux, `git 2.56.1`, `node v22.23.4` (`.nvmrc`), `@forge/cli 16.0.0`, 7 skills oficiales Forge en `.gemini/skills/`, TypeScript + Vitest (`npm run typecheck`, `npm test`, `npm run build:control-room`).
- **Sitio Atlassian Cloud ACTIVO:** `https://one-atlas-txyi.atlassian.net` (vence `2027-03-02`; instalación Jira `development` ID `16c60c4f-1ac5-4e85-9758-eda96497c0b4`, v2.3.0 Up-to-date, Runs on Atlassian elegible).
- **Restricciones clave:** 100% inglés en producto/entrega; prohibido `@forge/llm` pago; seguridad 100% determinista en `src/core/`; instalación zero-config vía *"Start sharing your app"*; citas verificadas (*OSHA 29 CFR 1910.252(a)(2)(iii), 1910.146, 1910.147, NFPA 51B 2019/2024, IOGP Report 577*).
- **Documentos clave:** `SPEC.md`, `GEMINI.md`, `docs/WORKFLOW.md` (incluye Panel de 3 Jueces Adversarial para H4 y H5), `docs/DECISIONS.md` (ADR-001 a ADR-004).

## Estado actual (2 dic 2026)
- [x] **H1 cerrado:** App registrada, desplegada (`v2.0.0`) y verificada visualmente en `https://one-atlas-txyi.atlassian.net` (`PLAT`).
- [x] **H2 cerrado y congelado (`src/core/`):** Suite de 30 escenarios (`eval/dev-scenarios.json` [20] + `eval/heldout-scenarios.json` [10] bloqueados) + motor determinista puro 6×6 + propagación horizontal/vertical + `findNextSafeWindow` + `generateSiteSafetyBriefing`. `RUN_HELDOUT=1 npm test` 38/38 PASS, Auditoría Independiente PASS.
- [x] **H3 Build completo (Tracks A + B + C):**
  - *Track A:* `src/services/` (`storage.ts`, `jiraSync.ts` con Issue Property `safegate.simops` + JQL status batch, `permitService.ts` fail-closed + Demo Seeders `ENERGY_PLANT`/`DATA_CENTER`), `src/resolvers/`, `jira:issuePanel` (UI Kit 2) y `jira:workflowValidator` opcional (0 scopes extra).
  - *Track B:* `static/control-room/` (React 18 + Vite 6 -> `static/control-room/build`, 0 inline `<style>` / `style=` para CSP estricto; KPIs con **Governance Alerts**, selector buffer `30m OSHA / 60m NFPA 51B / 90m`, matriz Zona × Tiempo 16 slots, Permit Drawer y Demo Seeder 1-click).
  - *Track C:* `src/rovo/actions.ts` + `actions.test.ts`, `rovo:mcp` **100% Read-Only** (`check-permit-safety`, `find-safe-window`, `get-site-safety-briefing`), `rovo:skill` (+ `reschedule-permit-window` con `confirmed: true`, siempre `PENDING`), `skills/simops-safety-coordinator/SKILL.md` y `SKILL.md` raíz.
  - *Gates locales H3:* `tsc --noEmit` 0 errores | `npm test` **32/32 PASS** (5/5 suites) | `build:control-room` OK (788 ms) | `forge lint` **0 issues**.
- [x] **H3 Deploy & Live QA (CERRADO, v2.3.0):** Desplegado en `development` (`one-atlas-txyi.atlassian.net`, Runs on Atlassian elegible). Fix `stripCrossorigin` en `static/control-room/vite.config.ts` (evita iframe en blanco en Forge CDN). Verificado en vivo: Issue Panel UI Kit 2 (`PLAT-33250`), Control Room Custom UI y Demo Seeder 1-click creando 6 tickets reales en Jira (`PLAT-33510` a `PLAT-33515`).
- [ ] **H4 (11–16 dic):** Pulido UX (truncado de badges/selects en drawer angosto del Issue Panel), commit limpio de H3, auditoría independiente + `RUN_HELDOUT=1 npm test` + **Panel de 3 Jueces #1** antes del Code Freeze (17 dic).
- [ ] **H5 (18–21 dic):** Video demo (<3 min), `docs/INSTALL.md`, `docs/AI_USAGE.md`, clean-room install test + **Panel de 3 Jueces #2**, envío Devpost (21 dic).

## Próximos 3 pasos inmediatos
1. Hacer commit limpio de H3 (`vite.config.ts`, `index.html`, `App.tsx` + build) y correr gates CLI (`npm run typecheck && npm test && forge lint`).
2. Iniciar **H4**: pulido UX del Issue Panel en drawer angosto + verificación de flujos *Apply Safe Window* / *Approve Permit* / *Governance Alert*.
3. Correr auditoría independiente (`forge-app-review`, `forge-security-review`, `forge-cost-optimizer`), `RUN_HELDOUT=1 npm test` y **Panel de 3 Jueces #1**.
