# CONTINUIDAD — SafeGate SIMOPS (Codegeist 2026)

## Bloque fijo de infraestructura y proyecto
- **Workspace:** `/home/pato/Descargas/JIRA`
- **Concurso:** Atlassian Codegeist 2026 (`https://codegeist2026.devpost.com/`)
- **Cierre oficial:** Martes 22 dic 2026, 17:00 ART (12:00 PM PT) | **Code Freeze:** 17 dic 2026
- **Track principal:** `Apps for Specialized Industries`
- **Bonus objetivo:** `Best app with Atlassian MCP` (`rovo:mcp` read-only + `SKILL.md`) y evaluar `Best Agents` (`rovo:skill`/`rovo:agent` solo si queda verificado en vivo) *(tope reglamento: máx. 1 Grand + 1 Bonus por entrega)*
- **App Forge registrada:** `SafeGate SIMOPS` | `app.id`: `ari:cloud:ecosystem::app/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9` | Runtime `nodejs24.x` (`arm64`, 256 MB) | Elegible *Runs on Atlassian*
- **MCP Endpoint oficial:** `https://mcp.atlassian.com/forge/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9` *(requiere habilitar "Expose tools to MCP-compatible apps" en `admin.atlassian.com` → Apps → Sites → Connected apps → SafeGate SIMOPS → Tools)*
- **Developer Space:** `Patricio` (`119df60a-f4b1-4836-afc1-19773f7d6079`)
- **Entorno local:** Linux, `git 2.56.1`, `node v22.23.4` (`.nvmrc` — usar `nvm use` antes de `forge`), `@forge/cli 16.0.0`, 7 skills oficiales Forge en `.gemini/skills/`, plugin global `ingenieria-estrategica` activo, TypeScript + Vitest (`npm run typecheck`, `RUN_HELDOUT=1 npm test`, `npm run build:control-room`, `forge lint`).
- **Sitio Atlassian Cloud ACTIVO:** `https://one-atlas-txyi.atlassian.net` (vence `2027-03-02`; instalación Jira `development` ID `16c60c4f-1ac5-4e85-9758-eda96497c0b4`, **v2.5.0 en vivo**, elegible *Runs on Atlassian*).
- **Restricciones clave:** 100% inglés en producto/entrega; prohibido `@forge/llm` pago; seguridad 100% determinista en `src/core/`; instalación zero-config vía *"Start sharing your app"*; citas verificadas (*OSHA 29 CFR 1910.252/146/147/119/1096, NFPA 51B/70E/855/110, ASME B30/PCC-2, 10 CFR 34, API RP 2009, UK HSE HSG250, Uptime Institute, IOGP 577, ISO 45001:2018 Clauses 6.1.2 & 8.1*).
- **Documentos clave:** `SPEC.md`, `GEMINI.md`, `README.md`, `SKILL.md`, `docs/INSTALL.md`, `docs/AI_USAGE.md`, `docs/WORKFLOW.md`, `docs/DECISIONS.md` (ADR-001..006), `docs/DOMAIN_AUDIT_REPORT.md` (Etapa 1 `PASS`), `docs/STAGE2_JUDGES_REPORT.md` (Etapa 2 Run #1).

## Estado actual (2 dic 2026)
- [x] **H1–H4 cerrados** + Etapa 1 Auditoría Profesional de Dominio **`PASS`** (`21/21` + `AUD-R01..R03`) + Auditoría Técnica Forge (`ADR-006`).
- [x] **v2.5.0 desplegada en `development` (`one-atlas-txyi.atlassian.net`, elegible *Runs on Atlassian*):**
  - Micro-pulido en `SimopsMatrix`: fix wrapping/badge `RESTRICTED`, barra de filtros rápidos con contadores (`All/Blocked/Restricted/Hot Work/LOTO/Flammable/Vertical Drop`), cola rayada CSP-safe del buffer (`+30m`/`+60m`).
  - Documentación H5 redactada en inglés: `README.md`, `docs/INSTALL.md`, `docs/AI_USAGE.md` + endpoint MCP oficial en `SKILL.md`.
  - Gates en verde: `tsc --noEmit` 0 errores | `RUN_HELDOUT=1 npm test` **47/47 PASS** | `build:control-room` OK | `forge lint` 0 issues.
- [x] **Verificación en vivo + Etapa 2 Panel Adversario de 3 Jueces Codegeist 2026 (Run #1 — `docs/STAGE2_JUDGES_REPORT.md`):**
  - **Juez 1 (Forge Staff Eng):** `74/100 NEEDS FIXES` — firma `(payload, context)` en `src/rovo/actions.ts` (CWE-290 `actorName`), re-sync de vecinos en conflicto + `EXPIRED` live alert, quitar fallback `payload.projectKey` en resolvers, issue-level `EDIT_ISSUES`, byte-guard KVS, seeder parcial/merge, quitar texto *"tamper-resistant"*.
  - **Juez 2 (Rovo & MCP PM):** `38/100 REJECT` (*Best Agents*) / `68/100 NEEDS FIXES` (*MCP*) — Rovo Chat no vio `simops-safety-coordinator` en vivo (`manifest.yml:36` tiene campo interno `name:`), falta `zones` + `validHazardClasses` en `getSiteSafetyBriefingAction`, falta `try/catch` en acciones, falta prueba MCP en vivo tras habilitar toggle en `admin.atlassian.com`.
  - **Juez 3 (Devpost Impact):** `78/100 NEEDS FIXES` — **`BLOCKER`:** cambiar preset en dropdown deja permisos huérfanos y muestra falso `"All Clear"` verde; invertir orden visual de filas (`ROOF`/`ELEVATED` arriba de `GROUND`); alinear docs/SPEC con demo real (`ZONE_D × ZONE_A`, `0% LEL`, nombres de botones) + tabla vs. Jira/JSM Change Calendar.
- [ ] **Sprint quirúrgico v2.6.0 (cerrar 2 `BLOCKER` + 4 `HIGH` de Etapa 2) → re-verificación en vivo (Control Room + MCP + Rovo) → Etapa 2 Run #2 (`AWARD-READY`) → Clean-room install test → Video `<3 min` → Devpost.**

## Próximos 3 pasos inmediatos
1. Ejecutar **Sprint quirúrgico v2.6.0** cerrando los 6 puntos de `docs/STAGE2_JUDGES_REPORT.md` (`J3-B1`, `J2-B1`, `J1/J2-H1`, `J1-H2`, `J1-H3`, `J3-H4`), correr `RUN_HELDOUT=1 npm test` + `forge lint` y desplegar **v2.6.0**.
2. En navegador del usuario: habilitar `"Expose tools to MCP-compatible apps"` en `admin.atlassian.com` → *Connected apps* → *SafeGate SIMOPS* → *Tools*, verificar Control Room v2.6.0 + prueba MCP en vivo (`tools/list` y `tools/call` contra `PLAT`) y confirmar estado real de Rovo (`Best Agents` vs. foco puro en `Best app with Atlassian MCP`).
3. Re-correr **Etapa 2 Run #2** para confirmar `AWARD-READY`, hacer clean-room install test (*Start sharing your app*), grabar video `<3 min` con el arco validado por Juez 3 y enviar a Devpost.
