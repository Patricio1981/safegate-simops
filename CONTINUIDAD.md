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
- **Sitio Atlassian Cloud ACTIVO:** `https://one-atlas-txyi.atlassian.net` (vence `2027-03-02`; instalación Jira `development` ID `16c60c4f-1ac5-4e85-9758-eda96497c0b4`, **v2.8.0 en vivo**, elegible *Runs on Atlassian*). **Production desplegado** (`distribution`: `https://developer.atlassian.com/console/myapps/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9/manage/distribution`).
- **Restricciones clave:** 100% inglés en producto/entrega; prohibido `@forge/llm` pago; seguridad 100% determinista en `src/core/`; instalación zero-config vía *"Start sharing your app"*; citas verificadas (*OSHA 29 CFR 1910.252/146/147/119/1096, NFPA 51B/70E/855/110, ASME B30/PCC-2, 10 CFR 34, API RP 2009, UK HSE HSG250, Uptime Institute, IOGP 577, ISO 45001:2018 Clauses 6.1.2 & 8.1*).
- **Documentos clave:** `SPEC.md`, `GEMINI.md`, `README.md`, `SKILL.md`, `docs/INSTALL.md`, `docs/AI_USAGE.md`, `docs/WORKFLOW.md`, `docs/DECISIONS.md` (ADR-001..007), `docs/DOMAIN_AUDIT_REPORT.md` (Etapa 1 `PASS`), `docs/STAGE2_JUDGES_REPORT.md` (Etapa 2 Run #1).

## Estado actual (2 dic 2026)
- [x] **H1–H4 cerrados** + Etapa 1 Auditoría Profesional de Dominio **`PASS`** (`21/21` + `AUD-R01..R03`) + Auditoría Técnica Forge (`ADR-006`) + Etapa 2 Panel Adversario Run #1 (`docs/STAGE2_JUDGES_REPORT.md`).
- [x] **Sprint quirúrgico v2.6.0 cerrado y desplegado en `development` (`one-atlas-txyi.atlassian.net`, elegible *Runs on Atlassian* — `ADR-007`):**
  - `J3-B1` (BLOCKER): Detección fail-closed `unmappedPermits` al cambiar preset; suprime falso `"All Clear"` y muestra banner con recuperación 1-click.
  - `J2-B1` + `J1/J2-H1`: Quitado `name:` interno de `rovo:skill` en `manifest.yml`; wrappers Forge `(payload, context)` en `src/index.ts`/`src/rovo/actions.ts` con actor derivado de `context.accountId` (sin `payload.actorName`); `try/catch` en las 4 acciones; `zones` + `validHazardClasses` en `getSiteSafetyBriefingAction`.
  - `J1-H2`: Re-sync automático de vecinos en conflicto al guardar/aprobar/reprogramar/cancelar; alerta live `EXPIRED` (`ISSUED && endTime <= now`); redacción honesta *"structured Jira Issue Property gate backed by live Governance Alerts"*.
  - `J1-H3`: Eliminado fallback `payload.issueKey`/`payload.projectKey` en resolvers; check `EDIT_ISSUES` a nivel issue + ownership de proyecto; byte-guard KVS `< 200 KB` + re-check post-write en aprobación; seeder resiliente a fallos parciales + confirmación inline + sin links `/browse/` rotos para keys sintéticas.
  - `J3-H4`: Filas de `SimopsMatrix` ordenadas por elevación física (`ROOF → ELEVATED → GROUND → ISOLATED`); alineados `README.md` (con tabla vs. Jira/JSM Change Calendar y Enterprise PTW), `docs/INSTALL.md`, `SKILL.md` (flujo canónico 3 pasos + enums) y `SPEC.md`.
  - Gates en verde: `tsc --noEmit` 0 errores | `RUN_HELDOUT=1 npm test` **48/48 PASS** | `build:control-room` OK | `forge lint` 0 issues.
- [x] **Sprint quirúrgico v2.7.0 post-auditorías externas (GLM + Ergo 1.0) cerrado y desplegado en `development`:**
  - `src/core/`: fail-closed `UNMAPPED_NEIGHBOR_ZONE` en `evaluatePermit` + `findNextSafeWindow`; intra-permiso `RESTRICTED` enforced; guard de estado terminal (`CANCELLED`/`EXPIRED`); regla vertical `CONFINED_SPACE` sobre `HOT_WORK`; cita `10 CFR 34.41 / 34.47 / 34.49`.
  - `src/services/storage.ts`: migrado a **per-permit KVS keys** (`project:KEY:permit:ISSUEKEY` vía `WhereConditions.beginsWith`) + cola por proyecto en fallback, eliminando carrera read-modify-write cross-permit y techo de 200 KB.
  - `permitService`/`jiraSync`/`resolvers`/`rovo`/`manifest`: `approveAndIssuePermit` exige `status === 'PENDING'` y post-check sobre `!canApprove`; reapertura invalida checklists; `canTransition` exige `CLEAR|RESTRICTED`; `workflowValidator` bloquea `ptw-pending`; `updateFacilityConfig` re-sincroniza permisos activos; `resolvers` rechazan `presetId` inválido; Rovo reschedule exige slot `CLEAR`; UI muestra `lastSync.warning` y textos limpios sin `tamper-resistant`/`immutable`.
  - Gates en verde: `tsc --noEmit` 0 errores | `RUN_HELDOUT=1 npx vitest run src eval` **51/51 PASS** (ambos probes de `audit-probe.test.ts` refutados) | `build:control-room` OK | `forge lint` 0 issues.
- [x] **Verificación en vivo + fix v2.7.1 / deploy `v2.8.0` (`development` + `production`):**
  - Verificados en vivo en `one-atlas-txyi.atlassian.net` (`PLAT`): Control Room 3D (matriz, bloques `BLOCKED`/`RESTRICTED`, buffers `+30m`), Issue Panel `PLAT-33517` (`PROHIBITED` → *Apply Safe Window* → checklist 3/3 → `ISSUED` + labels y comentarios de auditoría) y `Expose tools to MCP-compatible apps` = **Enabled** en `admin.atlassian.com`.
  - Bug real detectado en vivo y corregido (`b8e0761`): `getProjectPermitsMap` en `src/services/storage.ts` ahora fusiona permisos legacy + per-permit keys sin perder permisos al migrar (`52/52` tests PASS, `forge lint` 0 issues).
  - Desplegado en `development` (`v2.8.0`, elegible *Runs on Atlassian*) y en **`production`**.
- [ ] **Prueba MCP en vivo (`tools/list` + `tools/call`) → Clean-room install (`Start sharing your app`) → Video `<3 min` → Devpost.**

## Próximos 3 pasos inmediatos
1. Habilitar distribución (*Start sharing your app*) en `https://developer.atlassian.com/console/myapps/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9/manage/distribution` y hacer prueba de instalación limpia (*clean-room*) + prueba real del endpoint MCP (`tools/list` y `tools/call` contra `PLAT`).
2. Grabar/armar video demo `<3 min` (100% en inglés) con guion, placas, voz/subtítulos y edición en `ffmpeg`.
3. Subir entrega final a Devpost (`https://codegeist2026.devpost.com/`) antes del Code Freeze (17 dic).
