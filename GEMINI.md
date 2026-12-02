# GEMINI.md — Reglas del Proyecto SafeGate SIMOPS (Codegeist 2026)

## Contexto rápido
App Atlassian Forge para **Codegeist 2026** (`Apps for Specialized Industries` + bonus `Best Agents` y `Best app with Atlassian MCP`).
Lee siempre `SPEC.md` (diseño maestro), `CONTINUIDAD.md` (estado e infraestructura) y `docs/WORKFLOW.md` (protocolo de equipo y evaluación) antes de hacer cambios arquitectónicos.

## Reglas innegociables de código y diseño
1. **Idioma del producto:** 100% **inglés** en código, UI, textos de Jira, prompts de Rovo, `SKILL.md`, tests y documentación de entrega (`docs/`). (Con el usuario conversamos en español.)
2. **Prohibido Forge LLM pago:** jamás importar ni invocar APIs pagas de Forge LLM (`@forge/llm`). Costo operativo debe ser \$0.
3. **Seguridad 100% determinista:** ningún LLM decide si un permiso es seguro. Toda validación de conflictos SIMOPS, adyacencia de zonas, checklists y búsqueda de ventanas libres vive en `src/core/` en TypeScript puro con tests unitarios deterministas.
4. **Reutilización estricta (DRY):** el Panel de Jira (UI Kit), el Control Room (Custom UI), las acciones de `rovo:agent` y las tools de `rovo:mcp` deben consumir exactamente los mismos servicios/funciones del motor `src/core/` y capa de almacenamiento.
5. **Zero-config para jueces:** no exigir creación manual de custom fields ni edición manual de workflows de Jira para que la app funcione tras instalarla desde el link de distribución. No hardcodear caminos únicos de demo: cualquier ticket nuevo o editado debe recalcular colisiones reales.
6. **Scopes mínimos, cero secretos y mutación segura:** justificar cada scope o dependencia nueva en `docs/DECISIONS.md`, jamás commitear secretos, versionar prompts de Rovo en `prompts/`, y exigir validación determinista + confirmación explícita antes de crear o modificar tickets desde `rovo:agent` / `rovo:mcp`.
7. **Cambios chicos y verificados:** trabajar por mini-specs acotadas (3–5 líneas) y correr gates (`npm test`, `typecheck`, `forge lint`) antes de dar un paso por cerrado.
8. **Comunicación y continuidad:** mantener actualizado `CONTINUIDAD.md` (`<= 100` líneas) al cerrar cada fase o hito.

## Flujo de equipo y calidad (detalle en `docs/WORKFLOW.md`)
- **4 roles en Antigravity:** (1) **Orquestador** (chat principal: specs, criterios, integración, deploys), (2) **Builders especializados** (subagentes / `/teamwork` guiados por `.gemini/skills/forge-app-builder`), (3) **Auditor independiente** al cierre de cada hito (`forge-app-review`, `forge-security-review`, `forge-cost-optimizer`), y (4) **QA / Eval & Judge Simulator** (suite `eval/` + verificación visual en browser).
- **Evaluación sin sobreajuste (`eval/`):** antes de implementar `src/core/`, crear **30 escenarios** (10 completos, 10 incompletos, 10 ambiguos/adversariales) divididos en `eval/dev-scenarios.json` (20, iteración rápida local) y `eval/heldout-scenarios.json` (10 bloqueados, corridos **una sola vez por hito**).
