# CONTINUIDAD — SafeGate SIMOPS (Codegeist 2026)

## Bloque fijo de infraestructura y proyecto
- **Workspace:** `/home/pato/Descargas/JIRA`
- **Concurso:** Atlassian Codegeist 2026 (`https://codegeist2026.devpost.com/`)
- **Cierre oficial:** Martes 22 dic 2026, 17:00 ART (12:00 PM PT) | **Code Freeze:** 17 dic 2026
- **Track principal:** `Apps for Specialized Industries`
- **Bonus objetivo:** `Best Agents` (`rovo:agent`) + `Best app with Atlassian MCP` (`rovo:mcp` + `skill.md`) *(tope reglamento: máx. 1 Grand + 1 Bonus por entrega)*
- **Entorno local detectado:** Linux, `git 2.56.1`, `node v24.22.0` (y `v22.23.4` en `nvm`), `npm 11.19.1`, `@forge/cli 14.2.0` instalado y verificado con `cloudflared` + `keytar`.
- **Entorno Atlassian Cloud:** pendiente de provisionar con `forge site provision` (sitio gratis 90 días con Jira, Confluence, JSM, Rovo Enterprise y Studio; límite de **1 solo sitio provisionado activo por cuenta**)
- **Restricciones clave:** 100% inglés en producto/entrega; prohibido Forge LLM pago; instalación zero-config mediante *"Start sharing your app"*.
- **Documentos clave:** `SPEC.md` (arquitectura y alcance cerrado), `GEMINI.md` (reglas permanentes).

## Estado actual (1 dic 2026)
- [x] Auditoría completa de reglas, pestañas oficiales de Devpost y ganadores 2023–2025.
- [x] Diseño cerrado y confirmado: **SafeGate SIMOPS** (Permit-to-Work & Simultaneous Operations Safety Guard para Critical Facilities, Energy & Industrial Operations).
- [x] `SPEC.md`, `GEMINI.md` y estructura base creados.
- [x] Instalación y validación de `@forge/cli` (`14.2.0`) con Node local (`v24.22.0`).
- [ ] Login en Atlassian (`forge login`) y creación del sitio demo (`forge site provision`).
- [ ] Despliegue de esqueleto Forge + verificación en vivo de `rovo:agent` y `rovo:mcp`.

## Próximos 3 pasos inmediatos
1. Completar autenticación del usuario (`https://id.atlassian.com/manage/api-tokens` → `forge login`) y correr `forge site provision` para obtener la URL del sitio dev (Jira + Rovo Enterprise).
2. Inicializar la app Forge en este repo y desplegar un esqueleto mínimo que valide `jira:issuePanel`, `jira:projectPage`, `rovo:agent` y `rovo:mcp` en vivo.
3. Implementar y testear al 100% el motor determinista `src/core/` (matriz SIMOPS 6×6, grafo de zonas adyacentes, checklists y solver `findNextSafeWindow`).
