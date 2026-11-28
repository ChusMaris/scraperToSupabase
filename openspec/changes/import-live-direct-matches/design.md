## Context

La importación federativa original y la importación directa son flujos similares, pero no iguales. La extensión de Scraper usa `POST /api/federation/import` y debe conservar su contrato y comportamiento. MatchOnline enviará snapshots repetidos a un endpoint nuevo, `POST /api/federation/live-import`, que acepta `liveMatchId` y usa persistencia transaccional.

El JSON facilitado para el directo contiene `header`, `boxscore` y `playByPlay`. La extensión de Scraper ya captura los endpoints `/matches/stats` y `/matches/pbp`; matchOnline puede reutilizar esa técnica en lugar de enviar su SSE resumido de marcador/jugadores, que no contiene el contrato completo de importación.

En cada importación, el escritor elimina los movimientos, evolución y estadísticas anteriores del mismo partido y guarda los datos recibidos. Repetir snapshots con la misma identidad evita duplicados, pero la limpieza y las inserciones en varias llamadas REST no son atómicas. La actualización debe añadir una ruta transaccional solo para imports con `liveMatchId`, manteniendo sin cambios la ruta actual para clientes existentes.

## Goals / Non-Goals

**Goals:**
- Aceptar un ID numérico de partido directo como identidad de origen explícita y estable.
- Reutilizar la normalización federativa y reemplazar los datos asociados con los del snapshot más reciente.
- Relacionar actores del PBP con jugadores por UUID, nombre y dorsal cuando estén disponibles.
- Mantener eventos de partido sin jugador (por ejemplo, inicio/fin de periodo) con su tipo/código y sin inventar actores o estadísticas.
- Hacer atómica la actualización del partido y sus tablas de datos relacionadas para el nuevo flujo directo.
- Mantener el contrato y comportamiento de persistencia existentes para clientes sin ID de directo.

**Non-Goals:**
- Añadir un endpoint alternativo o cambiar la interfaz de la aplicación Stats.
- Añadir autenticación de usuario a los endpoints públicos existentes.
- Implementar el popup, el temporizador o la captura del navegador; corresponden al cambio complementario de matchOnline.

## Decisions

1. **Extender el endpoint existente, de forma opcional y retrocompatible.** Añadir un campo opcional `liveMatchId` al cuerpo de importación. La extensión enviará el snapshot de estadísticas, play-by-play, metadatos y URL de origen como en el contrato actual. La API seguirá aceptando las variantes antiguas `mainJson`/`movesJson`.

2. **Priorizar el ID explícito del directo para la identidad del partido.** El handler pasará `liveMatchId` al escritor; este lo usará como `sourceMatchId` antes de considerar UUIDs existentes o el fallback de equipos/fecha. El ID numérico se convertirá mediante el mecanismo de IDs legacy ya existente y seguirá haciendo upsert por `id_match_extern`.

3. **Conservar y relacionar los eventos de PBP.** El UUID del proveedor, cuando existe, identifica el evento de origen, pero los `event_uuid` de movimientos y tiros persistidos se prefijan con la identidad estable del partido para evitar colisiones globales entre partidos. Cuando falta un UUID propio del movimiento/tiro, el normalizador genera una identidad de fila que no reutiliza el UUID del actor. El UUID del actor, `actorName`, dorsal y `teamUuid` identificarán jugador/equipo. Para jugadores con UUID y nombre en PBP pero incompletos en boxscore se añadirá roster a partir del actor observado. Eventos sin actor permanecen como movimientos con `jugador_id` nulo. La evolución del marcador se deriva de las transiciones de score del PBP cuando el payload de stats no trae `scoreEvolution`. En el endpoint live, si faltan valores en el boxscore, los puntos se derivan de los incrementos de marcador asociados al actor/equipo del evento y `F1` se cuenta como una falta personal; esta correspondencia se confirmó para el ejemplo directo suministrado. Los valores numéricos presentes en boxscore tienen prioridad y el endpoint legacy no activa esta derivación.

4. **No fabricar estadísticas de jugadores ausentes.** No crear jugadores con nombre `Unknown` para elementos del roster que solo contienen UUID. En los snapshots en directo, persistir estadísticas individuales cuando el boxscore proporciona valores numéricos o cuando se pueden derivar de forma verificable del marcador y los eventos PBP descritos en la decisión 3; los jugadores identificados a través del PBP siguen vinculados a sus movimientos aunque su boxscore todavía no tenga estadísticas.
   Si un snapshot posterior omite estadísticas numéricas que ya se guardaron, la RPC conserva esas filas y solo hace upsert de las filas numéricas recibidas; una respuesta parcial no debe borrar estadísticas válidas de un snapshot anterior.

5. **Separar las rutas y conservar el cliente original.** `POST /api/federation/import` mantiene el camino original y rechaza `liveMatchId` con una indicación de la ruta live. `POST /api/federation/live-import` requiere y valida `liveMatchId`, y reutiliza normalización sin cambiar la ruta original de persistencia.
6. **Hacer atómica la actualización live.** Añadir una RPC SQL `SECURITY INVOKER` con `search_path` fijo y permiso de ejecución concedido solo a `service_role`. La API usa una clave service-role exclusivamente para esta RPC; mantiene el cliente anon para preparar catálogos, equipos, jugadores y plantillas. Así se evitan políticas RLS incompletas sin abrir inserciones generales ni exponer la RPC a `anon`.
7. **Validar antes de escribir.** Rechazar ID no numérico, fecha/marcador/equipos inválidos y estructuras incompletas de stats/PBP antes de tocar la base de datos. No convertir campos ausentes en datos ficticios.
8. **Preservar segundos en la persistencia.** La federación entrega `computed.seconds` en segundos y la columna legacy `tiempo_jugado` es `integer`. Ambos escritores federativos conservan los segundos; Stats es responsable de formatear el valor como `MM:SS` y de convertirlo a minutos solo para agregaciones.
9. **Devolver diagnósticos de conteo en el flujo live.** La respuesta correcta de `/api/federation/live-import` incluye conteos de jugadores fuente, jugadores normalizados, registros con datos numéricos y filas enviadas a la RPC. No incluir nombres ni valores estadísticos; los conteos permiten diagnosticar desde el navegador del cliente sin acceder a logs del servidor.
10. **Derivar +/- solo en el flujo live.** Cuando el boxscore no proporciona `onCourtPlusMinus`, reconstruir intervalos de pista desde `IN`/`OUT` y aplicar a cada jugador los cambios de marcador ocurridos durante sus intervalos, con el mismo orden y reinicio por periodo mini que usa Stats. Usar titulares declarados cuando hay cinco; si no existen, inferirlos solo cuando las acciones y primeras sustituciones identifican exactamente cinco por equipo. Si el quinteto inicial es inequívoco, incluir movimientos iniciales en el snapshot para que el cálculo existente de Stats pueda reconstruir los mismos intervalos. Usar 10:00 para periodos estándar y 6:00 para mini. Si el quinteto inicial es ambiguo, no asignar +/- a esos intervalos. Persistir el resultado en `estadisticas_jugador_partido.mas_menos` dentro de la RPC; una fila posterior sin cálculo no debe borrar un valor live anterior. No modificar `/api/federation/import`.

## Risks / Trade-offs

- [La RPC necesita permisos de servicio para pasar RLS y su interfaz debe limitarse] → Fijar `search_path`, usar nombres de tabla cualificados, revocar ejecución a `PUBLIC` y conceder solo a `service_role`; el cliente service-role permanece solo en el servidor y se usa exclusivamente para la RPC. Aplicar la migración correctiva y configurar el secreto en el servidor antes de reintentar.
- [Algunos IDs/códigos de evento no tienen semántica verificada] → Guardar los valores originales; derivar puntos del cambio de marcador y limitar la interpretación de códigos al `F1` confirmado para este flujo.
- [El snapshot puede no indicar los cinco jugadores iniciales] → Inferir el quinteto solo si el PBP produce exactamente cinco candidatos por equipo; no inventar valores si el conteo es ambiguo.
- [Cada importación reemplaza un conjunto completo de filas, por lo que 5 segundos puede generar carga] → Medir la duración con un payload completo; la extensión evita enviar snapshots sin cambios y no solapa escrituras.
- [La forma real de futuras respuestas puede cambiar] → Validar los campos requeridos antes de persistir y mostrar errores explícitos.

## Migration Plan

1. Aplicar `20261109_replace_live_match_snapshot.sql` si aún no está aplicada, y después `20261114_fix_live_match_snapshot_rls.sql` y `20261115_restrict_live_match_snapshot_rpc.sql` a Supabase.
2. Configurar `SUPABASE_SERVICE_ROLE_KEY` como secreto del servidor y desplegar la API con ambos endpoints.
3. Distribuir matchOnline para que envíe snapshots completos con ID directo a `/api/federation/live-import`; la extensión original de Scraper continúa usando `/api/federation/import`.
4. Si se revierte, detener la importación móvil; los clientes anteriores continúan usando su ruta actual y los snapshots ya guardados se conservan.

## Open Questions

- Verificar en Firefox Nightly Android, durante la puesta en marcha guiada, que la captura de `/matches/stats` y `/matches/pbp` recibe snapshots nuevos mientras se desarrolla el partido.
