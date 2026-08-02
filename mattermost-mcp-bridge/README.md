# mattermost-mcp-bridge

Bridge Mattermost ↔ MCP para pruebas E2E de HITL — reemplaza a `services/openclaw/`
para el canal Mattermost, siguiendo el mismo contrato que ya usa Slack
(`docs/Contrato_MCP_Canal_Mensajeria.md`). Ver
`../Implementacion_Mattermost_Canal_Mensajeria_HITL_E2E_2026-08-01.md` para el
análisis y la arquitectura completa.

**Este proyecto NO incluye ni el servidor Mattermost ni el orquestador** — ambos
son despliegues externos (§3 del documento). Este bridge es el único punto que
conecta ambos mundos.

## Qué hace

- **Inbound**: escucha mensajes en Mattermost (WebSocket) y los reenvía como
  `run_agent` al MCP del router-gateway/orchestrator.
- **Outbound**: expone su propio servidor MCP (`messages_send`) para que el
  orquestador empuje respuestas de vuelta a Mattermost.
- **HITL**: slash commands `/estado`, `/aprobar`, `/rechazar`.

## Instalación local

```bash
npm install
cp .env.example .env
# Completa .env con tus valores reales (Mattermost, router-gateway/orchestrator)
npm test        # corre la suite (node:test) — no requiere infraestructura real
npm start        # arranca el bridge de verdad — SÍ requiere Mattermost + orquestador reales
```

## Docker

```bash
docker build -t mattermost-mcp-bridge .
# o, con el docker-compose.yml de este proyecto (stack propio, aislado):
docker compose up -d
```

Si el orchestrator/router-gateway corre en la misma máquina Docker, une este
servicio a su red externa (ver comentarios en `docker-compose.yml` y
`../docs/Guia_Conexion_OpenCode_Self_Hosted_MCP.md` §8.1). Si corre en otra
infraestructura, expón el puerto tras un reverse proxy con autenticación o un
túnel privado — nunca directo a internet (§9 de la misma guía).

## Configuración de Mattermost (fuera de este repo)

1. Despliega el servidor Mattermost (§4 del documento de implementación).
2. Crea el Bot Account y su Personal Access Token (§5) → `MATTERMOST_BOT_TOKEN`.
3. Invita al bot al canal de pruebas E2E/HITL.
4. Registra los slash commands `/estado`, `/aprobar`, `/rechazar` en
   *System Console → Integrations → Slash Commands*, apuntando cada uno a:
   - `https://<tu-bridge>/slash/estado`
   - `https://<tu-bridge>/slash/aprobar`
   - `https://<tu-bridge>/slash/rechazar`
   Copia el token que Mattermost genera para cada uno en `MATTERMOST_SLASH_TOKENS`
   (separados por coma).

## Gap conocido: `/rechazar`

No existe una tool MCP `reject_workflow` en el orquestador (solo el REST
`POST /api/agent/runs/{run_id}/reject`) — `/rechazar` llama a ese REST endpoint
directamente vía `ORCHESTRATOR_URL` (ver `src/router.js::rejectRun`). Si en el
futuro se agrega la tool MCP, basta con reapuntar esa función.

## Nombres de argumentos de las tools MCP — CONFIRMADO en vivo (2026-08-02)

Verificado con `tools/list` y llamadas reales de `tools/call` contra un
`delfosti-router-orchestrator` real corriendo en `localhost:8000` (no una
suposición — ver el histórico de esta sesión para las llamadas `curl` exactas):

- `run_agent(prompt, role?, skill?, conversation_id?, platform_context?)` —
  el campo es **`prompt`, no `message`** (corregido en `src/router.js`; la
  suposición original, tomada de un endpoint REST distinto, era incorrecta).
- `get_workflow_status(run_id)` — confirmado tal cual.
- `approve_workflow(run_id, feedback?)` — confirmado, con `feedback` opcional.
- No existe `reject_workflow` — confirma el gap documentado en §6.3.

**Hallazgo adicional importante:** en las tres tools, `result.content[0].text`
es un **string con JSON pretty-printed** (ej. `"{\n  \"run_id\": \"...\",\n...`),
no una frase legible. `router.js::callTool()` lo parsea automáticamente en un
campo `data`; `inbound.js` y `hitl.js` ya formatean mensajes legibles a partir
de `data` (ver `formatRunAgentReply`, `formatEstadoReply`, `formatAprobarReply`)
en vez de publicar el JSON crudo en Mattermost.

## Checklist de verificación E2E

(Adaptado de §9 del documento de implementación.)

- [x] `curl .../api/v4/system/ping` → `{"status":"OK"}`.
- [x] `curl http://localhost:8085/health` → `{"status":"ok"}`.
- [x] Mensaje mencionando al bot en el canal → el bot respondió con un `run_id`
      real, formateado legiblemente (confirma `inbound.js` → `run_agent`).
- [x] `/estado <run_id>` ejecutado vía `POST /api/v4/commands/execute` (Mattermost
      real invocando al bridge, no una llamada directa) → devolvió el estado real.
- [x] `/aprobar <run_id>` → devolvió el error real y bien formateado
      ("solo 'awaiting_approval' puede aprobarse" — el run no tenía checkpoint).
- [x] `/rechazar <run_id> feedback` → confirmado vía REST, error real propagado.
- [x] `POST /mcp` `tools/call messages_send` → el mensaje llegó al canal de
      Mattermost correcto, publicado por el bot (confirma `outboundServer.js`).
- [ ] Regresión Slack (OpenClaw): no verificable en esta sesión — OpenClaw no
      está desplegado en este entorno.

Verificado en vivo el 2026-08-02 contra `mattermost-preview` local (Docker) +
`delfosti-router-orchestrator` real (`localhost:8000`). Detalles y comandos
exactos en el historial de la sesión que hizo esta verificación.

### Configuración de Mattermost que costó descubrir (no está en la doc oficial a simple vista)

- **`MATTERMOST_WS_URL` debe incluir el path** `/api/v4/websocket` —
  `WebSocketClient.initialize()` usa la URL tal cual, no le agrega nada.
- **`ServiceSettings.SiteURL` debe estar configurado** o los slash commands
  fallan con `site_url_required.app_error`.
- **SSRF protection**: si el bridge corre en el host y Mattermost en Docker
  (como en esta verificación, vía `host.docker.internal`), Mattermost rechaza
  la conexión saliente por defecto (`address forbidden ... reserved range`).
  Hay que agregar el host a `ServiceSettings.AllowedUntrustedInternalConnections`
  — **solo aceptable en desarrollo local**; en producción, el bridge y Mattermost
  deben estar en la misma red de confianza o detrás de una URL pública real.
- **Bot Account creation está deshabilitado por defecto** — hay que habilitar
  `ServiceSettings.EnableBotAccountCreation` antes de `POST /api/v4/bots`.

### Gap arquitectónico encontrado: HITL checkpoint solo existe vía REST

El tool MCP `run_agent` (confirmado en vivo) **no tiene** el argumento
`checkpoint_at` — solo el endpoint REST `POST /api/agent/run` con
`checkpoint_at="post_execute"` puede dejar un run en estado `awaiting_approval`.
Como `inbound.js` usa exclusivamente `run_agent` vía MCP, **ningún run creado
desde Mattermost puede hoy pasar por un checkpoint HITL real** — `/aprobar` y
`/rechazar` solo tienen algo que hacer sobre runs creados de otra forma (ej.
manualmente vía REST, o si en el futuro se decide exponer `checkpoint_at` en
el tool MCP). No se corrige aquí — es una decisión de diseño del orquestador,
fuera del alcance de este bridge — pero queda documentado porque cambia el
alcance real de "HITL" tal como está hoy.

## Usuarios en este Mattermost local (`localhost:8065`)

Instancia `mattermost-preview` local usada para la verificación E2E de esta
sesión — **credenciales de prueba, no reutilizar en un despliegue real.**
Confirmado contra `GET /api/v4/users`: solo una cuenta tiene login interactivo;
las demás son bots (Mattermost no permite login por contraseña para bots, solo
autenticación por token).

| Usuario | Rol | Tipo | Credenciales / acceso |
| --- | --- | --- | --- |
| **bridgeadmin** | `system_admin` | Login normal (humano) | Email: `admin@bridge.local` · Password: `Delfosti#2026Test!` |
| `hitlbridge` | `system_user` (bot) | Bot Account — el bridge | Sin password. Se autentica solo con su Personal Access Token: `5hbpngjkd7y7bbu1dz34ejnqsa` (ya está en `.env`) |
| `calls` | `system_user` (bot) | Bot interno del plugin **Calls** | Preinstalado por `mattermost-preview` — no se creó en esta sesión, no se usa para las pruebas |
| `system-bot` | `system_user` (bot) | Bot interno del sistema | También preinstalado por Mattermost — de uso interno, ignorar |

## Cómo entrar a probar

1. Abre **`http://localhost:8065`**.
2. Inicia sesión con `admin@bridge.local` / `Delfosti#2026Test!`.
3. Ve al team **"HITL E2E"** (`hitl-e2e`) → canal **"HITL E2E Tests"**
   (`hitl-e2e-tests`) — ahí está invitado el bot `hitlbridge` y quedaron los
   mensajes de la verificación E2E (mención al bot, `/estado`, `/aprobar`,
   `/rechazar`, y el mensaje de prueba outbound).

Como solo existe una cuenta humana, cualquier prueba manual de "un usuario
escribe, el bot responde" se hace con `bridgeadmin` — es normal y no afecta la
prueba (el bot igual ignora sus propios posts, no los de otros usuarios).

## Estructura

```text
src/
  config.js            Carga y valida variables de entorno
  mattermostClient.js   Client4 + WebSocketClient (@mattermost/client)
  router.js             Cliente MCP (run_agent/get_workflow_status/approve_workflow) + REST reject
  inbound.js             WebSocket "posted" -> router.runAgent()
  outboundServer.js      Servidor MCP: tools/list + tools/call messages_send
  hitl.js                Slash commands: /estado /aprobar /rechazar
  server.js              http.Server único: POST /mcp, POST /slash/*, GET /health
index.js                 Entrypoint
test/                     Suite node:test (sin dependencias de infraestructura real)
```
