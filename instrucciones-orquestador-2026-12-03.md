# SafeGate SIMOPS: correcciones para el orquestador (3 dic 2026)

Contexto: app Forge para Jira, sitio one-atlas-txyi. Hackathon Codegeist 2026, cierre 22 dic 17:00 ART, code freeze 17 dic, meta interna 10 dic. Fuentes: CONTINUIDAD.md y pruebas-en-vivo-2026-12-03.md.

## Correcciones de código

1. MEDIUM: un ticket de trabajo en caliente sin permiso configurado pasa el gate. Bloquearlo si el título dispara un peligro, o documentar que es opt-in por diseño.
2. LOW: `signOffPolicy` del MCP expone `accountId` de solicitante, editor y quien emitió (confirmado en vivo). Mostrar solo el nombre.
3. LOW: `.nvmrc` está en 22 y el runtime es 24. Pasar a 24.
4. LOW: rotación de editores (A crea, B edita, A edita) deja a B libre para aprobar. Cerrar el caso.
5. LOW (UI): los controles de configuración están habilitados para no-admin. Deshabilitarlos con `canAdministerProject`.
6. NUEVO: `get-site-safety-briefing` cuenta como emitidos permisos que también figuran vencidos. Corregir el conteo.

## Antes de cerrar

- Confirmar qué versión se despliega: la ficha de la app muestra 3.1.0 y las notas dicen 3.0.0.
- Correr los gates (tsc, vitest 96/96, lint, build, forge lint), commit y tag para que el zip coincida con lo auditado.

## Ya verificado en vivo el 3 dic

- Aprobación cruzada OK en PLAT-33529: Four-Eyes bloquea al solicitante y al último editor, deja pasar a una segunda persona, y un permiso vencido no se emite.
- MCP real OK vía MCP Inspector: 3 tools de solo lectura (check-permit-safety, find-safe-window, get-site-safety-briefing).
- H8 (nivel de seguridad) sin probar en vivo: requiere cambiar permisos del esquema de PLAT. Queda cubierto por tests.

## Pendientes del usuario en Jira

- "Enable tools" quedó activado en la ficha de la app.
- El MCP Inspector tiene un acceso OAuth concedido; revocar en id.atlassian.com si no se necesita.

## Después del código

1. Instalación limpia en un segundo sitio con el link de distribución de Forge (los jueces instalan así), con instrucciones de configuración.
2. Video de menos de 3 minutos en inglés y texto de Devpost.
