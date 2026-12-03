# Pruebas en vivo SafeGate SIMOPS — 3 dic 2026 (sitio one-atlas-txyi)

Hecho por Claude con el navegador del admin (Patricio Martinez) y Usuario1 (no admin) en ventana privada.
Versión que muestra la ficha de la app en Connected apps: **3.1.0** (CONTINUIDAD.md decía 3.0.0; confirmar).

## 1. Aprobación cruzada (Four-Eyes) — OK
- PLAT-33529, solicitante y último editor: admin. Admin ve el botón Approve desactivado: "Four-Eyes ... (Permit Requester = Current User)".
- Usuario1, siendo último editor, ve: "Four-Eyes ... (Scope Editor = Current User)" y Approve desactivado. Un guardado sin cambios de valores NO pasa el rol de último editor al admin (hace falta editar el alcance de verdad).
- Tras editar el alcance como admin, Usuario1 pudo aprobar. Con ventana vencida: comentario "Permit Issuance BLOCKED ... window already expired" (Four-Eyes pasó, el vencimiento frenó).
- Con ventana futura 15:00–16:30 UTC: estado ISSUED, etiqueta ptw-issued, canTransition true. Auditoría: "Permit ISSUED (CLEAR)", Requester = admin, Acting Authority = Usuario1, checklist 3/3.
- Notas de UX: tras apretar Approve no hay mensaje visible en el panel, solo el cambio de estado; el comentario de auditoría aparece en la actividad.
- NO probado: rechazo del lado servidor a un no-admin (solo se vio a nivel de interfaz).

## 2. H8 (nivel de seguridad) — NO probado en vivo
- PLAT no tenía esquema de seguridad. Se creó y asoció un esquema temporal; no se pudo asignar nivel porque el admin no tiene el permiso SET_ISSUE_SECURITY en "Default software scheme". Patricio decidió no modificar permisos.
- Revertido por completo: esquema desasociado y borrado (404). Ningún ticket con nivel.
- Queda cubierto solo por tests (96/96).

## 3. MCP real — OK (con MCP Inspector v2.13.0)
- Para exponerlo: Admin → Sitios → one-atlas-txyi → Aplicaciones conectadas → Ver detalles de la app → Detalles, al final, sección Tools → "Enable tools" (no hay pestaña Tools). Se activó.
- OAuth: la pantalla de consentimiento pide "Read, Write y Search" (permiso genérico del MCP Server de Atlassian; las tools son READ-ONLY e IDEMPOTENT).
- tools/list: 3 tools: check-permit-safety, find-safe-window, get-site-safety-briefing (todas READ-ONLY/IDEMPOTENT).
- check-permit-safety (issueKey PLAT-33529): ISSUED, CLEAR, incluye requiredChecklist, intrinsicRestrictions, signOffPolicy.
- find-safe-window: solo con durationMinutes da error claro; con issueKey + durationMinutes devuelve 3 ventanas de 60 min.
- get-site-safety-briefing (PLAT): kpis, zonas, conflictos, alertas de gobernanza y permisos vencidos.
- **Pendiente 2 de la reauditoría CONFIRMADO**: signOffPolicy expone accountId completos (requestedBy, lastScopeEditedBy, issuedBy, cannotSelfApproveAccountIds). Mostrar solo nombre.
- Observación: el briefing cuenta issuedPermits=4 aunque varios ISSUED figuran en overduePermits (vencidos).

## Estado que queda en el sitio
- PLAT-33529: ISSUED, ventana 15:00–16:30 UTC del 3 dic (vence hoy), requester admin, emitido por Usuario1.
- "Expose tools to MCP-compatible apps" quedó activado. El MCP Inspector tiene un OAuth concedido (revocable en id.atlassian.com).
