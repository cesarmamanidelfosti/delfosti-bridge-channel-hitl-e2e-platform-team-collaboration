# Análisis: Comunicación Multi-Canal vía MCP (Slack + WhatsApp + otros productos)

> **Fecha:** 2026-07-14 | **Alcance:** documento de análisis y evaluación — no se ejecutó ningún cambio de código todavía. La implementación queda para una sesión aparte, tras revisión de esta propuesta.

## Pregunta a responder

¿Qué cambios hacen falta para que el sistema pueda comunicarse, mediante MCP, con **otro producto** (además de `services/openclaw/`) que también tiene integración con Slack — y hacerlo de forma que un usuario pueda **enviar una orden por un canal (ej. Slack) y verificar su avance por otro (ej. WhatsApp)**, sin duplicar la lógica de mensajería por cada canal/producto? ¿Es necesario mantener `services/openclaw/`, o reemplazarlo?

---

## 1. Estado actual verificado (no supuesto — leído directamente del código)

### 1.1 `services/openclaw/` es, hoy, un gateway *solo* de Slack — no multi-canal

- `services/openclaw/package.json` — única dependencia de mensajería: `@slack/bolt`. **No hay ninguna librería de WhatsApp ni Telegram instalada.**
- `services/openclaw/openclaw.json5` declara `platforms.whatsapp.enabled: false` y `platforms.telegram.enabled: false` — son **bloques de configuración aspiracionales, nunca implementados**. `gateway.js` no instancia ningún cliente de WhatsApp/Telegram en ningún punto.
- `gateway.js` tiene, en cambio, una arquitectura de **doble rol** que sí es la correcta para lo que se pide:
  1. **Inbound** (puerto 3000): Slack Socket Mode (`@slack/bolt`) recibe mensajes de Slack → llama `run_agent` vía MCP al Router Gateway/Orchestrator.
  2. **Outbound** (puerto 3001): un servidor MCP propio que el Orchestrator llama de vuelta para *empujar* mensajes al usuario (`messages_send`).

### 1.2 El contrato ya "sabe" de multi-canal — pero la implementación no lo respeta

- `orchestrator/mcp_layer/server.py::send_message_to_user(conversation_id, message, platform)` — **ya tiene un parámetro `platform`** (`whatsapp | telegram | slack | generic`) y ya delega a `messages_send` de OpenClaw.
- Pero `services/openclaw/src/gateway.js:203-221` — el schema de la tool `messages_send` **no declara `platform` en absoluto**, y el handler (`gateway.js:246-254`) lo descarta al hacer destructuring (`const { conversation_id, message } = rpc.params.arguments`) y llama **siempre** a `slackClient.chat.postMessage(...)`, sin importar qué `platform` se haya pedido.
- Conclusión: **hoy, pedir `platform="whatsapp"` no falla, pero tampoco hace nada distinto de Slack** — el parámetro es aceptado y silenciosamente ignorado en el punto donde importa.

### 1.3 No existe identidad de usuario ni de tarea compartida entre canales

- `orchestrator/core/models.py::Conversation` — tiene `session_id`, `role`, `content`. **Sin `platform`, sin `user_id`.** (Y no parece estar en uso activo por ningún router/servicio actual — es un modelo heredado, no el mecanismo de memoria real, que es `Memory`.)
- `orchestrator/core/models.py::WorkflowRun` — tiene `run_id`, `task`, `role`, `status`... **sin ningún campo de canal/usuario de origen.**
- `mcp_layer/server.py::run_agent(..., platform_context: Optional[dict] = None)` — el parámetro **existe en la firma pero nunca se usa dentro del cuerpo de la función** (parámetro muerto). No se persiste en ningún lado.
- **Conclusión:** hoy no hay forma de que el sistema sepa "este `run_id` se originó en Slack, canal C123, para el usuario Ana" y mucho menos de vincular automáticamente esa identidad con "Ana en WhatsApp es el número +51...". El único hilo conductor disponible hoy entre canales es el **`run_id` explícito** — que sí ya funciona, vía la tool `get_workflow_status(run_id)` (`mcp_layer/server.py:362-395`, ya implementada) — pero **nada en `gateway.js` expone hoy un comando para invocarla** (`handleText()` solo enruta a `run_agent`, nunca a `get_workflow_status`).

### Resumen de la brecha real (no la que "se cree" que existe)

| Pieza | Estado real |
|---|---|
| Slack inbound (recibir orden) | ✅ Funciona |
| Slack outbound (push de estado) | ✅ Funciona |
| WhatsApp inbound/outbound | ❌ No implementado (solo config vacía) |
| Telegram inbound/outbound | ❌ No implementado (solo config vacía) |
| Contrato `platform` en `send_message_to_user` | ⚠️ Existe pero no se respeta en OpenClaw |
| Persistencia de canal de origen por tarea | ❌ No existe (`platform_context` es parámetro muerto) |
| Consultar estado de una tarea por `run_id` desde cualquier canal | ⚠️ La tool ya existe (`get_workflow_status`) pero ningún canal la expone al usuario todavía |
| Identidad de usuario compartida entre canales (sin pasar `run_id` a mano) | ❌ No existe ningún diseño ni tabla para esto |
| Un "otro producto" externo enviando órdenes vía MCP | ✅ Ya soportado hoy, sin cambios — ver §4.1 |
| Un "otro producto" externo recibiendo pushes de estado vía MCP | ❌ Requiere el registry configurable de canales — ver §3, Nivel 3 |

---

## 2. ¿Mantener, extender o reemplazar `services/openclaw/`?

| Opción | Evaluación |
|---|---|
| **Reemplazar por un servicio nuevo desde cero** | No se justifica — `gateway.js` ya tiene la forma arquitectónica correcta (inbound Slack + outbound MCP server). Reescribirlo tiraría trabajo funcional (Socket Mode, sesiones, threading de respuestas) que ya funciona y está probado en Fases anteriores. |
| **Dejarlo como está (solo Slack) y crear un servicio 100% nuevo para WhatsApp/otros** | Viola explícitamente lo que pediste ("un solo servicio o MCP pero muchos canales") — duplicaría la lógica de servidor MCP outbound (`messages_send`), el manejo de sesiones, y el registro en `mcp_layer/server.py`, una vez por cada canal nuevo. |
| **Mantener y extender `services/openclaw/` como el gateway multi-canal unificado (recomendado)** | Es lo que su propio `openclaw.json5` ya anticipaba (bloques `whatsapp`/`telegram` ya declarados, solo sin implementar) y su propio nombre lo confirma ("AI Agent Gateway", no "Slack Gateway"). Un solo proceso, un solo servidor MCP outbound (puerto 3001), N adaptadores de canal inbound (Slack Bolt, WhatsApp vía Baileys, Telegram vía node-telegram-bot-api, etc.) conectados al mismo `handleText()`/`postMCP()`. |

**Recomendación: mantener y extender `services/openclaw/`.** No hay que reemplazarlo — hay que completar lo que su propio diseño ya dejaba preparado, y corregir el punto donde el contrato `platform` se descarta.

---

## 3. Qué se necesita, en niveles (de menor a mayor alcance)

### Nivel 1 — Bajo riesgo, alto valor: cerrar la brecha ya existente (sin nuevo canal todavía)

Objetivo: que "enviar por Slack, verificar por WhatsApp" funcione **usando el `run_id` como hilo compartido explícito** — sin necesidad de identidad de usuario automática.

1. **Persistir el origen del canal por tarea, sin migración de BD** — `progress_artifact` en `WorkflowRun` ya es un blob JSON de texto libre (Fase 2.2). Extenderlo para incluir `platform_context` (platform, chat_id, user_display_name) recibido en `run_agent()`, que hoy se descarta. Cero columnas nuevas — mismo patrón de "evitar Alembic" ya usado en la Fase 5.
2. **Exponer `get_workflow_status` como comando en `gateway.js`** — hoy `handleText()` solo enruta a `run_agent`; añadir un patrón de comando (ej. `estado <run_id>` / `status <run_id>`) que llame a la tool MCP `get_workflow_status` ya existente en el Orchestrator, sin tocar el Orchestrator en absoluto.
3. **Corregir el contrato `platform` en `messages_send`** — agregar el campo al `inputSchema` de `gateway.js` y usarlo (aunque hoy solo tenga una rama real: Slack) para que dejar de ignorarlo silenciosamente sea el comportamiento por defecto, no un bug latente.

Con esto solo, ya es posible: pedir una tarea por Slack, recibir el `run_id`, y — en cuanto exista un segundo canal real (Nivel 2) — escribir "estado `<run_id>`" por ese canal y obtener la respuesta.

### Nivel 2 — Implementar el canal de WhatsApp de verdad

- Añadir `@whiskeysockets/baileys` (librería MIT, la más usada hoy para WhatsApp Web multi-dispositivo sin API oficial de pago) a `services/openclaw/package.json`.
- Nuevo módulo `services/openclaw/src/platforms/whatsapp.js` — inicializa el socket de Baileys, persiste sesión en el volumen ya reservado para esto (`openclaw_sessions`, ya existe en `docker-compose.yml` y ya está referenciado por `openclaw.json5`'s `whatsapp.sessionPath` — otra señal de que esto ya estaba anticipado, solo no construido), y llama al **mismo** `handleText()` que ya usa Slack — cero duplicación de lógica de enrutamiento/MCP.
- `messages_send` en `gateway.js` pasa a despachar por `platform` real: Slack → `slackClient.chat.postMessage`, WhatsApp → `whatsappSocket.sendMessage(...)`.
- Primer arranque de WhatsApp requiere escanear un QR (mismo patrón ya documentado en el comentario de cabecera de `openclaw.json5`) — proceso manual, una sola vez, sesión persistida después.

### Nivel 3 — Permitir que "otro producto" (con su propia integración de Slack) participe, sin tocar código cada vez

Hoy, `send_message_to_user` en `mcp_layer/server.py` llama a **un único** registry hardcodeado (`_get_openclaw_registry()`, apuntando siempre a `OPENCLAW_MCP_URL`). Para soportar N servicios de canal (OpenClaw + "el otro producto") sin si-elif por cada uno nuevo:

- Reemplazar el registry único por un **registro de canales configurable** — `config/channel_registry.yaml`:
  ```yaml
  channels:
    slack:    { mcp_url: "http://openclaw:3001/mcp" }
    whatsapp: { mcp_url: "http://openclaw:3001/mcp" }
    telegram: { mcp_url: "http://openclaw:3001/mcp" }
    slack_otro_producto: { mcp_url: "http://otro-producto:PUERTO/mcp" }
  ```
- `send_message_to_user(platform=...)` resuelve la URL desde este YAML en vez de asumir siempre OpenClaw — mismo patrón `MCPClientRegistry` ya usado 5 veces en este repo (memory-mcp, verification-mcp, agent-worker, openclaw, y este nuevo canal genérico), solo que ahora parametrizado por `platform` en vez de un solo servidor fijo.
- **Requisito del lado de "el otro producto":** debe exponer un servidor MCP propio con una tool `messages_send`-compatible (mismo contrato que ya expone OpenClaw) — no necesita ser Node.js ni compartir código con OpenClaw, solo hablar MCP Streamable HTTP con esa forma. Si "el otro producto" ya tiene su propio bot de Slack, probablemente ya tiene acceso a un token de Slack — envolver eso en ~30 líneas de servidor MCP (igual que el bloque `mcpServer` de `gateway.js:224-264`) es la única pieza nueva de su lado.

**Esto responde directamente a la pregunta de "un solo servicio/MCP pero muchos canales":** el `channel_registry.yaml` es exactamente ese punto único de despacho — el Orchestrator/Router Gateway sigue llamando **una sola tool** (`send_message_to_user`), que internamente decide a qué MCP server real reenviar según `platform`.

### Nivel 4 (opcional, mayor alcance) — Identidad de usuario real entre canales

Solo necesario si se quiere **"verificar sin decir el `run_id`"** (ej. "¿cómo va mi tarea?" escrito directamente en WhatsApp, sin que el usuario copie/pegue nada de Slack). Requiere:
- Nueva tabla `user_identities` (`user_id` interno ↔ lista de `{platform, external_id}, ej. {slack, U123}, {whatsapp, +51...}`) — **esto sí requeriría una migración de BD real** (a diferencia de los Niveles 1-3), ya que no hay ningún Alembic activo en este repo (mismo hallazgo ya documentado en la Fase 5) — habría que decidir primero si se introduce Alembic recién en este punto, o se usa `Base.metadata.create_all()` (que solo aplica a bases nuevas, no a una ya inicializada) — **este es el verdadero costo oculto de este nivel**, no el código de vinculación en sí.
- Un flujo de "vincular mi cuenta" (ej. el bot de Slack genera un código de 6 dígitos, el usuario lo escribe en WhatsApp para confirmar que es la misma persona) — no hay atajo seguro sin este paso, dado que Slack IDs y números de teléfono no tienen ninguna relación inherente.

**Recomendación:** no implementar el Nivel 4 todavía — los Niveles 1-3 ya satisfacen el caso de uso descrito ("enviar por Slack, verificar por WhatsApp") de forma segura y con una fracción del esfuerzo, usando el `run_id` como identificador explícito compartido.

---

## 4. Conectar "otro producto" — las dos direcciones por separado

### 4.1 Inbound (el otro producto envía una orden) — **ya funciona hoy, sin cambios**

MCP es, por diseño, un protocolo "cualquier cliente puede conectarse". El "otro producto" no necesita pasar por OpenClaw en absoluto para **enviar** una orden — puede llamar directamente `tools/call run_agent` contra:
- `router-gateway:8010/mcp/` (recomendado desde la Fase 7 — es el punto de entrada oficial para tráfico nuevo), o
- `orchestrator:8000/mcp/` directamente, si aún no se quiere pasar por el Router Gateway.

Esto es exactamente el mismo contrato que ya usa `services/openclaw/src/gateway.js::runAgent()` (Fase 7) — cualquier cliente MCP externo (Python, Node, Go, lo que sea) que sepa hablar JSON-RPC 2.0 sobre Streamable HTTP puede hacer lo mismo hoy mismo. **No hace falta ninguna pieza nueva para esta dirección.**

### 4.2 Outbound (el sistema empuja una actualización de estado hacia el bot de Slack del otro producto)

Esta es la dirección que sí requiere el Nivel 3 (§3) — el `channel_registry.yaml` — porque hoy `send_message_to_user` solo sabe llamar a OpenClaw.

---

## 5. Plan de implementación paso a paso (si se aprueba este análisis)

1. **Nivel 1** (`services/openclaw/src/gateway.js`, `orchestrator/mcp_layer/server.py`, `orchestrator/routers/agent.py`):
   - Persistir `platform_context` en `progress_artifact` dentro de `run_agent()` (ambos: el tool MCP y `/api/agent/run`).
   - Añadir comando `estado <run_id>` en `handleText()` que llama `get_workflow_status`.
   - Agregar `platform` al `inputSchema` de `messages_send` en `gateway.js` (aunque solo Slack lo use por ahora).
2. **Nivel 2** (`services/openclaw/`):
   - Añadir `@whiskeysockets/baileys` a `package.json`.
   - Nuevo `src/platforms/whatsapp.js`, reutilizando `handleText()`.
   - Actualizar `messages_send` para despachar por `platform` real (Slack vs WhatsApp).
   - `openclaw.json5`: `platforms.whatsapp.enabled: true`.
3. **Nivel 3** (`orchestrator/config/channel_registry.yaml` nuevo, `orchestrator/mcp_layer/server.py`):
   - Reemplazar `_get_openclaw_registry()` por un registry parametrizado por `platform`, leyendo el YAML.
   - Documentar en `docs/` el contrato mínimo (`messages_send(conversation_id, message)`) que cualquier "otro producto" debe exponer para integrarse.
4. **Nivel 4** (opcional, solo si se confirma que se necesita): diseño de identidad cross-canal + decisión explícita sobre introducir Alembic.

## 6. Verificación propuesta (cuando se implemente)

- Nivel 1: pedir una tarea real por Slack, copiar el `run_id` devuelto, escribir `estado <run_id>` por el mismo canal Slack (ya alcanza para probar el mecanismo sin esperar al Nivel 2) y confirmar que devuelve el estado real desde `get_workflow_status`.
- Nivel 2: repetir la misma prueba pero escribiendo `estado <run_id>` desde WhatsApp tras haber pedido la tarea por Slack — confirmar cross-canal real.
- Nivel 3: levantar un segundo servicio MCP de prueba (mock) registrado en `channel_registry.yaml` bajo un `platform` ficticio, y confirmar que `send_message_to_user(platform="ficticio")` le llega a ese mock, no a OpenClaw.

## 7. Fuera de alcance de esta propuesta

- Identidad de usuario automática sin `run_id` compartido (Nivel 4) — decisión explícita pendiente, con el costo real de introducir migraciones de BD por primera vez en este repo.
- Cualquier integración con el "otro producto" específico más allá de definirle el contrato MCP mínimo — no se conoce su stack técnico, así que su implementación queda de su lado.
