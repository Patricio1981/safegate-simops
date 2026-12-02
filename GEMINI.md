# GEMINI.md — Reglas del Proyecto SafeGate SIMOPS (Codegeist 2026)

## Contexto rápido
App Atlassian Forge para **Codegeist 2026** (`Apps for Specialized Industries` + bonus `Best Agents` y `Best app with Atlassian MCP`).
Lee siempre `SPEC.md` (diseño maestro) y `CONTINUIDAD.md` (estado e infraestructura) antes de hacer cambios arquitectónicos.

## Reglas innegociables de código y diseño
1. **Idioma del producto:** 100% **inglés** en código, UI, textos de Jira, prompts de Rovo, `skill.md`, tests y documentación de entrega. (Con el usuario conversamos en español.)
2. **Prohibido Forge LLM pago:** jamás importar ni invocar APIs pagas de Forge LLM (`@forge/llm`). Costo operativo debe ser \$0.
3. **Seguridad 100% determinista:** ningún LLM decide si un permiso es seguro. Toda validación de conflictos SIMOPS, adyacencia de zonas, checklists y búsqueda de ventanas libres vive en `src/core/` en TypeScript puro con tests unitarios deterministas.
4. **Reutilización estricta (DRY):** el Panel de Jira (UI Kit), el Control Room (Custom UI), las acciones de `rovo:agent` y las tools de `rovo:mcp` deben consumir exactamente los mismos servicios/funciones del motor `src/core/` y capa de almacenamiento.
5. **Zero-config para jueces:** no exigir creación manual de custom fields ni edición manual de workflows de Jira para que la app funcione tras instalarla desde el link de distribución. No hardcodear caminos únicos de demo: cualquier ticket nuevo o editado debe recalcular colisiones reales.
6. **Cambios chicos y verificados:** hacer un cambio acotado por vez y correr tests/build/lint (`npm test`, `forge lint`) antes de dar un paso por cerrado.
7. **Comunicación con el usuario:** mantener actualizado `CONTINUIDAD.md` (`<= 100` líneas) al cerrar cada fase o hito.
