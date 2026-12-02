# CONTINUIDAD — SafeGate SIMOPS (Codegeist 2026)

## Bloque fijo de infraestructura y proyecto
- **Workspace:** `/home/pato/Descargas/JIRA`
- **Concurso:** Atlassian Codegeist 2026 (`https://codegeist2026.devpost.com/`)
- **Cierre oficial:** Martes 22 dic 2026, 17:00 ART (12:00 PM PT) | **Code Freeze:** 17 dic 2026
- **Track principal:** `Apps for Specialized Industries`
- **Bonus objetivo:** `Best Agents` (`rovo:skill` + `action`) + `Best app with Atlassian MCP` (`rovo:mcp` read-only + `SKILL.md`) *(tope reglamento: máx. 1 Grand + 1 Bonus por entrega)*
- **App Forge registrada:** `SafeGate SIMOPS` | `app.id`: `ari:cloud:ecosystem::app/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9` | Runtime `nodejs24.x` (`arm64`, 256 MB) | Elegible *Runs on Atlassian*
- **Developer Space:** `Patricio` (`119df60a-f4b1-4836-afc1-19773f7d6079`)
- **Entorno local:** Linux, `git 2.56.1`, `node v22.23.4` (`.nvmrc` — usar `nvm use` antes de `forge`), `@forge/cli 16.0.0`, 7 skills oficiales Forge en `.gemini/skills/`, plugin global `ingenieria-estrategica` activo, TypeScript + Vitest (`npm run typecheck`, `npm test`, `npm run build:control-room`, `forge lint`).
- **Sitio Atlassian Cloud ACTIVO:** `https://one-atlas-txyi.atlassian.net` (vence `2027-03-02`; instalación Jira `development` ID `16c60c4f-1ac5-4e85-9758-eda96497c0b4`, v2.3.0 en vivo; cambios H4 listos para próximo deploy único).
- **Restricciones clave:** 100% inglés en producto/entrega; prohibido `@forge/llm` pago; seguridad 100% determinista en `src/core/`; instalación zero-config vía *"Start sharing your app"*; citas verificadas (*OSHA 29 CFR 1910.252(a)(2)(iii), 1910.146, 1910.147, 1910.119, 1910.1096, NFPA 51B 2019/2024, NFPA 70E 2024, NFPA 855/110, ASME B30/PCC-2, 10 CFR Part 34, API RP 2009, UK HSE HSG250, Uptime Institute, IOGP Report 577*).
- **Documentos clave:** `SPEC.md`, `GEMINI.md`, `docs/WORKFLOW.md` (separa Etapa 1 Auditoría Profesional de Dominio y Etapa 2 Panel Jueces Codegeist), `docs/DOMAIN_AUDITOR_CHARTER.md`, `docs/DOMAIN_AUDIT_REPORT.md` (registro `PASS` + `AUD-R01..R03`), `docs/DECISIONS.md` (ADR-001 a ADR-005).

## Estado actual (2 dic 2026)
- [x] **H1 + H2 + H3 cerrados y commiteados (`6071568`):** Superficies `jira:issuePanel`, `jira:projectPage` Control Room, `jira:workflowValidator`, `rovo:mcp` (100% read-only) y `rovo:skill` desplegadas en `v2.3.0` (`one-atlas-txyi.atlassian.net`).
- [x] **H4 — Pulido UX Issue Panel + Auditoría Profesional de Dominio Etapa 1 (`PASS`):**
  - Layout responsivo del Issue Panel (`shouldWrap`, `rowSpace`, `Lozenge maxWidth="100%"`, `DatePicker` separado de `Start`/`End`, bloqueo `start===end`, aviso turno `>12h` y aviso NFPA 51B si buffer `<60m`).
  - Separación formal en `docs/WORKFLOW.md` y creación de `docs/DOMAIN_AUDITOR_CHARTER.md` (5 disciplinas aisladas: Coordinador PTW, Ing. HSE, Eléctrico/LOTO, Facility Mgr. Data Center, Seguridad de Procesos & NDT-RSO).
  - Resueltos y verificados **`21/21 VERIFIED CLOSED`** (`AUD-01` a `AUD-21`, registrados en `ADR-005`): gas-free `0% LEL`, `ELECTRICAL_LOTO × PRESSURE_NDT` y `× OVERHEAD_CRANE` `PROHIBITED` en misma zona, bloqueo intra-permiso, vapores ascendentes `lower FLAMMABLE_LINE`, cierre del bypass de `CANCELLED`/`EXPIRED`, reseteo de checklists/sign-off al editar/reprogramar, bloqueo de vencidos, orden legal LOTO, controles `10 CFR 34.41`, `parseHazardsCsv` fail-closed, trazabilidad `accountId` + supervisor nombrado y realismo Data Center (`MV/Battery`, `DC_ROOF_CHILLER -> DC_HALL_B`).
  - Re-auditoría independiente de `simops-domain-auditor`: **`PASS`** (0 `CRITICAL`, 0 `HIGH`, 0 `MEDIUM`; 3 sugerencias opcionales `LOW`: `AUD-R01` mostrar `overduePermits` en `CollisionsPanel.tsx`, `AUD-R02` pre-deshabilitar botón en permiso expirado, `AUD-R03` rótulo `LV/MV/HV & Stored Energy`).
  - Gates CLI en verde: `tsc --noEmit` (0 errores) | `npm test` (**35/35 PASS**) | `build:control-room` OK | `forge lint` **0 issues**.
- [ ] **H4 (cierre restante antes del 17 dic):** Auditoría Técnica Forge (`forge-app-review`, `forge-security-review`, `forge-cost-optimizer`) + `RUN_HELDOUT=1 npm test` *(nota: revisar si algún fixture H2 en `heldout-scenarios.json` requiere alinear los nuevos IDs de checklist `ADR-005`: `el_stored_energy_ppe`, `oc_crew_wind`, `cs_isolation_ventilation`, `pn_radiation_controls`)* + `forge deploy` único + QA visual en vivo.
- [ ] **H5 (18–21 dic):** `docs/INSTALL.md`, `docs/AI_USAGE.md`, clean-room install test, video demo (`<3 min`), **Etapa 2: Panel de 3 Jueces Codegeist 2026** y envío Devpost (21 dic).

## Próximos 3 pasos inmediatos
1. *(Opcional rápido)* Aplicar las 3 mejoras `LOW` (`AUD-R01` a `AUD-R03`) y correr **Auditoría Técnica Forge** (`.gemini/skills/forge-{app-review,security-review,cost-optimizer}`).
2. Ejecutar `RUN_HELDOUT=1 npm test` del hito H4 (verificando alineación de IDs de checklist v1.1 de `ADR-005` si aplica).
3. Hacer **un único `forge deploy`** a `development` (`one-atlas-txyi.atlassian.net`) y correr QA visual en Browser de Issue Panel angosto + Control Room (*Apply Safe Window*, *Approve Permit*, *Governance Alert*).
