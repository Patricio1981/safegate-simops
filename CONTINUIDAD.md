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
- **Sitio Atlassian Cloud ACTIVO:** `https://one-atlas-txyi.atlassian.net` (vence `2027-03-02`; instalación Jira `development` ID `16c60c4f-1ac5-4e85-9758-eda96497c0b4`, **v2.4.0 en vivo**, elegible *Runs on Atlassian*).
- **Restricciones clave:** 100% inglés en producto/entrega; prohibido `@forge/llm` pago; seguridad 100% determinista en `src/core/`; instalación zero-config vía *"Start sharing your app"*; citas verificadas (*OSHA 29 CFR 1910.252(a)(2)(iii), 1910.146, 1910.147, 1910.119, 1910.1096, NFPA 51B 2019/2024, NFPA 70E 2024, NFPA 855/110, ASME B30/PCC-2, 10 CFR Part 34, API RP 2009, UK HSE HSG250, Uptime Institute, IOGP Report 577, ISO 45001:2018 Clauses 6.1.2 & 8.1*).
- **Documentos clave:** `SPEC.md`, `GEMINI.md`, `docs/WORKFLOW.md` (separa Etapa 1 Auditoría Profesional de Dominio y Etapa 2 Panel Jueces Codegeist), `docs/DOMAIN_AUDITOR_CHARTER.md`, `docs/DOMAIN_AUDIT_REPORT.md` (registro `PASS` + `AUD-R01..R03` cerrados), `docs/DECISIONS.md` (ADR-001 a ADR-006).

## Estado actual (2 dic 2026)
- [x] **H1 + H2 + H3 cerrados y commiteados (`6071568`):** Superficies `jira:issuePanel`, `jira:projectPage` Control Room, `jira:workflowValidator`, `rovo:mcp` (100% read-only) y `rovo:skill` desplegadas en `v2.3.0` (`one-atlas-txyi.atlassian.net`).
- [x] **H4 — Pulido UX + Auditoría de Dominio Etapa 1 (`PASS`) + Auditoría Técnica Forge (`PASS`) + Held-Out (`47/47 PASS`):**
  - Layout responsivo del Issue Panel (`shouldWrap`, `rowSpace`, `Lozenge maxWidth="100%"`, `DatePicker` separado de `Start`/`End`, bloqueo `start===end`, aviso turno `>12h` y aviso NFPA 51B si buffer `<60m`).
  - Etapa 1 Auditoría Profesional de Dominio (`simops-domain-auditor`): **`PASS`** (`21/21 AUD-01..21` + `3/3 AUD-R01..R03` cerrados; encuadre corporativo **ISO 45001:2018 Clauses 6.1.2 & 8.1** agregado en charter, `ADR-005` y disclaimers).
  - Auditoría Técnica Forge (`forge-app-review`, `forge-security-review`, `forge-cost-optimizer`): cerrados **1 `HIGH` + 3 `MEDIUM` + 2 `LOW`** en `ADR-006` (autorización fail-closed `BROWSE_PROJECTS`/`EDIT_ISSUES` vía `mypermissions` con `asUser()`, `actorName` derivado solo de `req.context.accountId`, `boundedString`, paralelización `Promise.all` en `syncPermitState` y `seedDemoFacility`, rechazo de ventanas vencidas en `applySafeWindow`, limpieza de `api.asApp()` y `getSkeletonStatus`).
  - Gates CLI en verde: `tsc --noEmit` (0 errores) | `RUN_HELDOUT=1 npm test` (**47/47 PASS**, incluyendo `HOLD-C02` alineado a `el_stored_energy_ppe`) | `build:control-room` OK | `forge lint` **0 issues**.
- [x] **H4 cerrado y desplegado en `v2.4.0` (`one-atlas-txyi.atlassian.net`):** Control Room verificado en vivo (`mypermissions` sin errores, disclaimer ISO 45001:2018, mapa espacial y colisiones).
- [ ] **H5 (entrega final antes del 22 dic):** `docs/INSTALL.md`, `docs/AI_USAGE.md`, `README.md` de entrega, clean-room install test (*Start sharing your app*), video demo (`<3 min`), **Etapa 2: Panel de 3 Jueces Codegeist 2026** y envío Devpost (21 dic).

## Próximos 3 pasos inmediatos
1. Redactar documentación de entrega H5 en inglés: `README.md`, `docs/INSTALL.md` (guía zero-config para jueces + instalación vía link de distribución) y `docs/AI_USAGE.md` (transparencia de uso de IA y determinismo `$0` LLM).
2. Ejecutar **Etapa 2: Panel de 3 Jueces Codegeist 2026** (`docs/WORKFLOW.md`) sobre el producto completo + clean-room install test.
3. Grabar el video demo (`<3 min`) con guion enfocado en colisión 3D -> *Apply Safe Window* -> Rovo/MCP read-only -> *Runs on Atlassian* y enviar a Devpost.
