# CONTINUIDAD — SafeGate SIMOPS (Codegeist 2026)

## Bloque fijo de infraestructura y proyecto
- **Workspace:** `/home/pato/Descargas/JIRA`
- **Concurso:** Atlassian Codegeist 2026 (`https://codegeist2026.devpost.com/`)
- **Cierre oficial:** Martes 22 dic 2026, 17:00 ART (12:00 PM PT) | **Code Freeze:** 17 dic 2026
- **Track principal:** `Apps for Specialized Industries`
- **Bonus objetivo:** `Best Agents` (`rovo:agent`) + `Best app with Atlassian MCP` (`rovo:mcp` + `skill.md`) *(tope reglamento: máx. 1 Grand + 1 Bonus por entrega)*
- **Entorno local detectado:** Linux, `git 2.56.1`, `node v22.23.4` (fijado en `.nvmrc`, requerido por Forge), `npm 11.x`, `@forge/cli 16.0.0` instalado y verificado con `cloudflared` + `keytar`.
- **Entorno Atlassian Cloud:** sitio provisionado ACTIVO `one-atlas-txyi` → `https://one-atlas-txyi.atlassian.net` (vence `2027-03-02`, incluye Jira, Confluence, JSM, Rovo Enterprise y Studio; logueado como Patricio Martinez; límite de 1 sitio provisionado activo).
- **Herramienta extra detectada en CLI 16:** `forge skills install` instala skills oficiales de Forge y ADS (Atlassian Design System).
- **Restricciones clave:** 100% inglés en producto/entrega; prohibido Forge LLM pago; instalación zero-config mediante *"Start sharing your app"*.
- **Documentos clave:** `SPEC.md` (arquitectura y alcance cerrado), `GEMINI.md` (reglas permanentes).

## Estado actual (1 dic 2026)
- [x] Auditoría completa de reglas, pestañas oficiales de Devpost y ganadores 2023–2025.
- [x] Diseño cerrado y confirmado: **SafeGate SIMOPS** (Permit-to-Work & Simultaneous Operations Safety Guard para Critical Facilities, Energy & Industrial Operations).
- [x] `SPEC.md`, `GEMINI.md` y estructura base creados.
- [x] Instalación y validación de `@forge/cli` (`16.0.0`) con `Node v22.23.4` (`.nvmrc`).
- [x] Login en Atlassian (`forge login`) y creación del sitio demo (`https://one-atlas-txyi.atlassian.net`, activo hasta `2027-03-02`).
- [ ] Despliegue de esqueleto Forge + verificación en vivo de `rovo:agent` y `rovo:mcp`.

## Próximos 3 pasos inmediatos
1. Evaluar `forge skills install` (docs/skills oficiales de Forge 16 y ADS) e inicializar la app Forge en `/home/pato/Descargas/JIRA` bajo `Node v22.23.4`.
2. Desplegar e instalar (`forge deploy` + `forge install --demo-site`) un esqueleto mínimo en `https://one-atlas-txyi.atlassian.net` que valide `jira:issuePanel`, `jira:projectPage`, `rovo:agent` y `rovo:mcp` en vivo.
3. Implementar y testear al 100% el motor determinista `src/core/` (matriz SIMOPS 6×6, grafo de zonas adyacentes, checklists y solver `findNextSafeWindow`).
