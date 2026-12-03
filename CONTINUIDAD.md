# CONTINUIDAD — SafeGate SIMOPS (Codegeist 2026)

## Bloque fijo de infraestructura y proyecto
- **Workspace:** `/home/pato/Descargas/JIRA`
- **Concurso:** Atlassian Codegeist 2026 (`https://codegeist2026.devpost.com/`)
- **Cierre oficial:** Martes 22 dic 2026, 17:00 ART (12:00 PM PT) | **Code Freeze:** 17 dic 2026
- **Track principal:** `Apps for Specialized Industries` (*Pre-Permit SIMOPS Coordination*; caso principal: Data Center Commissioning/Facilities en Jira/JSM; Energy Plant como segundo preset)
- **Bonus objetivo:** `Best app with Atlassian MCP` (`rovo:mcp` 100% read-only + `SKILL.md`) *(tope reglamento: máx. 1 Grand + 1 Bonus; `Best Agents` / `rovo:skill` retirado en `v3.0.0`)*
- **App Forge registrada:** `SafeGate SIMOPS` | `app.id`: `ari:cloud:ecosystem::app/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9` | Runtime `nodejs24.x` (`arm64`, 256 MB) | Elegible *Runs on Atlassian*
- **MCP Endpoint oficial:** `https://mcp.atlassian.com/forge/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9` *(requiere habilitar "Expose tools to MCP-compatible apps" en `admin.atlassian.com` → Apps → Sites → `one-atlas-txyi.atlassian.net` → Connected apps → SafeGate SIMOPS → Tools)*
- **Developer Space:** `Patricio` (`119df60a-f4b1-4836-afc1-19773f7d6079`)
- **Entorno local:** Linux, `git 2.56.1`, `node v22.23.4` (`.nvmrc` — usar `nvm use` antes de `forge`), `@forge/cli 16.0.0`, TypeScript + Vitest (`npm run typecheck`, `npm run lint`, `RUN_HELDOUT=1 npm test`, `npm run build:control-room`, `forge lint`).
- **Sitio Atlassian Cloud ACTIVO:** `https://one-atlas-txyi.atlassian.net` (vence `2027-03-02`; instalación Jira **`production`** ID `f8651d78-e009-4450-8246-a9a607901e99`, **Major Version 3 = `v3.0.0` en vivo**, scope `read:jira-user` activo, *Sharing with anyone* ACTIVO). **Control Room directo (`PLAT`):** `https://one-atlas-txyi.atlassian.net/jira/software/projects/PLAT/apps/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9/71fcd83f-bd2a-4afc-bddc-24d6dbffe5ac`. **Distribution:** `https://developer.atlassian.com/console/myapps/f958651e-a3e5-4a8a-a5c4-ecc07537f8e9/manage/distribution` | Privacy Policy Gist: `https://gist.github.com/Patricio1981/d7cb824bf0098ab23dcc2c96c8895d48`.
- **Restricciones clave:** 100% inglés en producto/entrega; prohibido `@forge/llm` pago; seguridad 100% determinista en `src/core/`; instalación zero-config; citas verificables (`OSHA 29 CFR 1910.252(a)(2)(iii)`, `1910.146`, `1910.147`, `NFPA 51B/70E/855/110`, `ASME B30`, `10 CFR 34`).
- **Documentos clave:** `README.md`, `SKILL.md`, `SPEC.md`, `GEMINI.md`, `docs/INSTALL.md`, `docs/AI_USAGE.md`, `docs/DECISIONS.md`, `docs/WORKFLOW.md`.

## Estado actual (3 dic 2026)
- [x] **`v3.2.0` desplegada en `production` (`one-atlas-txyi.atlassian.net`, Major Version 3 / `3.2.0`, `read:jira-user` activo) + verificado en vivo (3 dic):**
  - **Verificación en vivo OK:** Aprobación cruzada Four-Eyes en `PLAT-33529` (bloquea solicitante y último editor, deja pasar a 2ª persona, bloquea vencido); MCP real OK vía MCP Inspector (3 tools read-only); *"Enable tools"* activado.
  - **6 correcciones post-auditoría (3 dic) aplicadas y verificadas:**
    1. Workflow gate opt-in documentado explícitamente en `README.md` (*Known Limitations*).
    2. `signOffPolicy` de MCP sanitizado: solo nombres legibles (`requestedByDisplayName`, `lastScopeEditedByDisplayName`, `issuedByDisplayName`), sin `accountId` ni sufijo `(accountId)`.
    3. `.nvmrc` actualizado a `24` (coincide con runtime `nodejs24.x`; nota local: `nvm install 24` para subir de `24.22.0` a `>=24.22.1` que pide `@forge/cli 16`).
    4. Rotación de editores cerrada (`scopeEditorAccountIds[]` persistido en `savePermitParameters` y `applySafeWindow`; `A→B→A` mantiene a `B` bloqueado).
    5. Controles de configuración del Control Room (`Facility Preset`, `Safety Buffer`, `Demo Seeder`) deshabilitados para no-admin con `canAdministerProject` (default `false`).
    6. `get-site-safety-briefing` / Control Room KPIs: `issuedPermits` y `activePermits` excluyen permisos `ISSUED`/`PENDING` vencidos en vivo (`!isPermitLiveExpired`).
  - **Gates en verde:** `tsc --noEmit` 0 errores | `npm run lint` 0 errores | `RUN_HELDOUT=1 npm test` **99/99 PASS** | `build:control-room` OK | `forge lint` 0 errores / 0 warnings.

## Próximos 3 pasos inmediatos
1. Confirmar versión (`3.1.0` vs `3.2.0`), hacer commit + tag git, `forge deploy -e production` y regenerar zip limpio.
2. Instalación limpia en un segundo sitio con el link de distribución de Forge (como los jueces) + validar instrucciones de configuración.
3. Guion y grabación de video `< 3 min` (inglés) + entrega final en Devpost (meta interna: 10 dic | Code Freeze: 17 dic | Cierre: 22 dic 17:00 ART).
