# Implementación: Mattermost como Canal de Mensajería para HITL/E2E (reemplazo de Slack)

> **Fecha:** 2026-08-01 | **Alcance:** documento de análisis, evaluación y especificación de implementación — no se ejecutó ningún cambio de código todavía. Mattermost (servidor) y su bridge hacia MCP **nunca se agregan a este repositorio** — ambos son despliegues 100% externos. Lo único que cambia en este repo, si se decide ejecutar, es **una entrada de configuración** (§7).

## 1. Contexto y pregunta a responder

Hoy, las pruebas E2E de HITL (Human-in-the-loop) se hacen vía Slack, a través de `services/openclaw/` (este repo). Se pide evaluar reemplazar Slack por **Mattermost** (self-hosted, MIT) para ese mismo propósito — manteniendo el principio explícito: **este proyecto es solo el orquestador**; Mattermost, igual que "otro producto" ya contemplado en el análisis multicanal previo, es exclusivamente un canal de mensajería externo. Ni el servidor Mattermost ni el puente (bridge) que lo conecta a este orquestador deben vivir en este repositorio.

Esto es, en la práctica, el primer caso de uso REAL del mecanismo que ya se diseñó y construyó para exactamente este escenario: `docs/Contrato_MCP_Canal_Mensajeria.md` (Nivel 3 del análisis multicanal) documenta el contrato mínimo que "otro producto con su propia integración de mensajería" debe exponer para registrarse — Mattermost es ese "otro producto".

## 2. Qué es Mattermost — hechos verificados (no supuestos)

Verificado contra `github.com/mattermost/mattermost` y la documentación oficial de despliegue:

- **Licencia y arquitectura:** núcleo open-core bajo **MIT**, servidor escrito en **Go** (un único binario), base de datos **PostgreSQL**, cliente web en React + apps nativas (Android/iOS/Windows/macOS/Linux).
- **Despliegue oficial vía Docker:** repositorio dedicado **`github.com/mattermost/docker`** (no el repo principal) — `docker-compose.yml` con: contenedor de aplicación (`mattermost`), contenedor de base de datos (PostgreSQL), y un contenedor NGINX opcional para TLS/reverse proxy.
- **Soporte oficial:** Docker está soportado oficialmente **solo en Linux** para producción (macOS/Windows solo para desarrollo/pruebas — relevante para este entorno Windows: se recomienda desplegarlo en una VM/servidor Linux real, no en el mismo Docker Desktop de Windows de este proyecto).
- **Mecanismos de integración/bot** (verificado en `developers.mattermost.com`):
  - **Bot Accounts** — cuenta de servicio con Personal Access Token, autentica llamadas REST como Bearer token.
  - **REST API** (`api.mattermost.com`) — CRUD completo sobre posts, canales, usuarios.
  - **WebSocket API** — eventos en tiempo real (`posted` cuando llega un mensaje nuevo) — el equivalente funcional al Socket Mode de Slack que ya usa `services/openclaw/src/gateway.js`.
  - **Slash Commands** — comandos personalizados (`/comando args`) — el equivalente a los patrones `estado <run_id>` que ya se implementaron para OpenClaw.
  - **Cliente oficial `@mattermost/client`** (npm, MIT, confirmado en el registro de npm, versión 11.9.x) — envuelve REST + WebSocket, mismo lenguaje (Node.js/TypeScript) que ya usa `services/openclaw/`.

## 3. Decisión arquitectónica: dónde vive cada pieza

| Pieza | Dónde vive | Por qué |
|---|---|---|
| **Servidor Mattermost** (el chat en sí) | Repositorio y despliegue 100% externos — `github.com/mattermost/docker`, en su propia infraestructura (idealmente Linux, per soporte oficial) | Es la plataforma de mensajería — exactamente como Slack (SaaS) nunca vivió dentro de este repo, Mattermost (self-hosted) tampoco debe hacerlo. Reemplaza al proveedor SaaS, no al orquestador. |
| **Bridge Mattermost ↔ MCP** (bot que traduce mensajes de Mattermost a llamadas MCP y viceversa) | **También externo** — un proyecto propio y separado, NO dentro de `services/openclaw/` ni de ningún otro lugar de este repo | Aunque estructuralmente es análogo a `gateway.js` de OpenClaw, el usuario pidió explícitamente que Mattermost nunca se agregue a este proyecto. Se construye como un repo hermano, siguiendo el mismo contrato de `docs/Contrato_MCP_Canal_Mensajeria.md` que ya se diseñó para "otro producto". |
| **Este orquestador** | Sin cambios de código — solo una entrada de configuración nueva (§7) | Es el único punto donde este proyecto "sabe" que Mattermost existe: una línea en `orchestrator/config/channel_registry.yaml` apuntando a la URL del bridge. |

Esto reutiliza, sin inventar nada nuevo, exactamente el mecanismo que ya se construyó para este escenario — no es una arquitectura paralela, es su primera aplicación real.

## 4. Instalación del servidor Mattermost vía Docker (paso a paso, verificado)

**Todo lo de esta sección ocurre en infraestructura externa a este repositorio** — un servidor/VM propio (Linux recomendado para producción).

```bash
# 1. Clonar el repo OFICIAL de despliegue Docker (no el repo principal de Mattermost)
git clone https://github.com/mattermost/docker
cd docker

# 2. Configurar variables de entorno
cp env.example .env
# Editar .env:
#   DOMAIN=<tu-dominio-o-ip>              (obligatorio)
#   MM_SUPPORTSETTINGS_SUPPORTEMAIL=...   (recomendado)
#   MATTERMOST_IMAGE_TAG=release-10.5     (fijar versión — nunca "release-x" en producción)

# 3. Crear directorios de volúmenes con permisos correctos (usuario 2000 del contenedor)
mkdir -p ./volumes/app/mattermost/{config,data,logs,plugins,client/plugins,bleve-indexes}
sudo chown -R 2000:2000 ./volumes/app/mattermost

# 4a. Levantar SIN NGINX (acceso directo por puerto, útil para pruebas E2E internas)
docker compose -f docker-compose.yml -f docker-compose.without-nginx.yml up -d
# Acceso: http://<DOMAIN>:8065/

# 4b. — o — Levantar CON NGINX (TLS real, recomendado si se expone fuera de una red privada)
bash scripts/issue-certificate.sh -d <DOMAIN> -o ${PWD}/certs
# Descomentar en .env: CERT_PATH=... / KEY_PATH=...
docker compose -f docker-compose.yml -f docker-compose.nginx.yml up -d
# Acceso: https://<DOMAIN>/

# 5. Primer arranque: crear el usuario system admin desde la interfaz web
#    (primera pantalla que aparece al abrir la URL — "Create your first Mattermost system admin user")
```

**Notas verificadas importantes:**
- Para producción, Mattermost recomienda **Kubernetes en vez de Docker** si se necesita alta disponibilidad — Docker Compose es soportado para despliegues single-node.
- `mem_limit: 4G` recomendado explícitamente por la documentación sobre ajustar `pids_limit` bajo.
- Existe una imagen `mattermost/mattermost-preview` para evaluación rápida (todo-en-uno, no apta para producción) — útil si solo se quiere probar el flujo E2E antes de un despliegue serio.

## 5. Crear el Bot Account (para el bridge)

Dentro de la interfaz web de Mattermost ya desplegada:

1. **System Console → Integrations → Bot Accounts → Add Bot Account.**
2. Username (3-22 caracteres minúsculas), display name, permisos según los canales donde debe operar.
3. Mattermost genera un **Personal Access Token** — cópialo de inmediato (no se puede recuperar después). Este token es el que usará el bridge externo (§6) para autenticar tanto REST como WebSocket.
4. Invitar al bot al canal donde se harán las pruebas E2E/HITL.

Alternativa CLI (si se prefiere scriptable): `POST /api/v4/bots` vía la API REST, o convertir una cuenta existente con `mmctl user convert user@example.com --bot`.

## 6. Diseño del Bridge Mattermost ↔ MCP (repositorio externo, nuevo)

Estructura análoga a `services/openclaw/src/gateway.js` en su **forma** (inbound + outbound + servidor MCP propio), pero como **proyecto separado, fuera de este repo**:

```
mattermost-mcp-bridge/            (repo NUEVO, independiente)
├── src/
│   ├── mattermostClient.js       # @mattermost/client — REST + WebSocket, autenticado con el Bot Token
│   ├── router.js                 # equivalente a mcpRouter.js de OpenClaw: runAgent/getWorkflowStatus vía MCP
│   ├── inbound.js                # escucha evento WebSocket "posted", filtra menciones al bot, llama router.handleText()
│   ├── outboundServer.js         # servidor MCP propio — implementa messages_send (docs/Contrato_MCP_Canal_Mensajeria.md)
│   └── hitl.js                   # slash commands: /estado, /aprobar, /rechazar
├── Dockerfile
├── docker-compose.yml            # su propio stack — NO se fusiona con el de este repo
└── package.json                  # dependencias: @mattermost/client, ws (o el WS ya incluido en el cliente)
```

### 6.1 — Inbound: WebSocket → `run_agent` (cero cambios en este repo)

```js
// inbound.js (repo del bridge, pseudo-código real)
const { Client4, WebSocketClient } = require('@mattermost/client');

const client = new Client4();
client.setUrl(process.env.MATTERMOST_URL);
client.setToken(process.env.MATTERMOST_BOT_TOKEN);

const ws = new WebSocketClient();
ws.initialize(process.env.MATTERMOST_WS_URL, process.env.MATTERMOST_BOT_TOKEN);

ws.on('message', async (event) => {
  if (event.event !== 'posted') return;
  const post = JSON.parse(event.data.post);
  if (post.user_id === BOT_USER_ID) return;   // ignora sus propios mensajes

  await handleText(post.message, post.user_id, post.channel_id, 'mattermost',
    (text) => client.createPost({ channel_id: post.channel_id, message: text }));
});
```

Esto llama exactamente al mismo `run_agent` MCP del **router-gateway** (`http://router-gateway:8010/mcp/`, o la URL pública si el bridge corre fuera de la red Docker de este proyecto) — el mismo endpoint que ya usa OpenClaw hoy. **Cero cambios en este repo para esta dirección** — es la misma conclusión que ya documentó `Analisis_Comunicacion_Multicanal_MCP_Slack_WhatsApp_2026-07-14.md` §4.1 para "otro producto".

### 6.2 — Outbound: servidor MCP propio (`messages_send`)

Implementa exactamente el contrato de `docs/Contrato_MCP_Canal_Mensajeria.md`:

```js
// outboundServer.js — misma forma que gateway.js:224-268 de OpenClaw, contrato idéntico
const MCP_TOOLS = [{
  name: 'messages_send',
  inputSchema: {
    type: 'object',
    properties: {
      conversation_id: { type: 'string', description: 'Mattermost channel_id' },
      message:         { type: 'string' },
      platform:        { type: 'string' },
    },
    required: ['conversation_id', 'message'],
  },
}];
// tools/call messages_send → client.createPost({ channel_id: conversation_id, message })
```

### 6.3 — HITL vía Mattermost: slash commands

Mattermost soporta **Slash Commands** personalizados (System Console → Integrations → Slash Commands, o vía API) que hacen `POST` a una URL del bridge cuando el usuario escribe `/comando args`:

| Comando | Acción |
|---|---|
| `/estado <run_id>` | Llama `get_workflow_status` (MCP, ya existe) — mismo patrón que el comando `estado <run_id>` ya implementado en OpenClaw. |
| `/aprobar <run_id>` | Llama `approve_workflow` (MCP, ya existe). |
| `/rechazar <run_id> [feedback]` | **Gap real encontrado:** no existe una tool MCP para rechazo — `reject_run` hoy solo existe como endpoint REST (`POST /api/agent/runs/{run_id}/reject` en `orchestrator/routers/agent.py`), no como MCP tool. El bridge puede llamar ese REST endpoint directamente (es una integración externa legítima, igual de válida que MCP) — o, si se prefiere mantener *todo* el contrato vía MCP, sería una tool nueva a agregar en una sesión aparte (`reject_workflow`, mismo patrón que `approve_workflow`). No se implementa en este documento — se deja registrado como decisión pendiente. |

## 7. El único cambio en ESTE repositorio

Una entrada nueva en `orchestrator/config/channel_registry.yaml`:

```yaml
channels:
  mattermost:
    mcp_url: "${MATTERMOST_BRIDGE_MCP_URL:-http://mattermost-bridge:PUERTO/mcp}"
```

Nada más. Ni Dockerfile, ni servicio nuevo en `docker-compose.yml`, ni código Python — exactamente el punto que ya anticipaba `docs/Contrato_MCP_Canal_Mensajeria.md` §"Cómo registrar tu servidor".

### 7.1 — Hallazgo real: esta entrada hoy no se leería (bug pre-existente, a corregir antes)

Verificado en vivo contra el contenedor `delfosti-router-orchestrator` corriendo ahora mismo:

```
$ docker exec delfosti-router-orchestrator ls /app/config/
agent.yaml  agents.yaml  mcp_servers.docker.yaml  mcp_servers.yaml  otel  postgres
# channel_registry.yaml NO aparece — a pesar de existir en orchestrator/config/channel_registry.yaml
```

Causa: `docker-compose.yml` monta `./config:/app/config` (el `config/` de la **raíz** del repo) sobre el contenedor — y ese bind mount **sobrescribe** en runtime lo que el `Dockerfile` copió desde `orchestrator/config/` en build-time. Como el `channel_registry.yaml` real vive en `orchestrator/config/` (no en el `config/` de la raíz), el archivo queda invisible dentro del contenedor — `_get_channel_registry()` cae silenciosamente al fallback (`settings.openclaw_mcp_url`), y **la funcionalidad multicanal de Nivel 3 no está activa hoy en el sistema desplegado**, aunque sus tests unitarios pasen (usan rutas de archivo con monkeypatch, no la ruta real montada).

**Esto debe corregirse antes de que la entrada `mattermost:` (o cualquier otra) tenga efecto real.** Dos formas de arreglarlo, ambas válidas:
- Mover `orchestrator/config/channel_registry.yaml` a `config/channel_registry.yaml` (la raíz del repo, que sí está bind-mounteada), o
- Agregar `channel_registry.yaml` al `docker-compose.yml` como un mount explícito adicional (ej. `- ./orchestrator/config/channel_registry.yaml:/app/config/channel_registry.yaml:ro`).

Esta corrección es un prerequisito de una línea, no relacionado a Mattermost en sí — se documenta aquí porque se descubrió verificando este mismo flujo.

## 8. Plan de implementación paso a paso

**A. Infraestructura externa de Mattermost** (fuera de este repo):
1. Desplegar el servidor Mattermost vía Docker siguiendo §4 (idealmente en un host Linux).
2. Crear el Bot Account y su Personal Access Token (§5).
3. Crear un canal dedicado a pruebas E2E/HITL e invitar al bot.

**B. Repo nuevo `mattermost-mcp-bridge`** (externo, independiente):
4. Bootstrap del proyecto (`package.json` con `@mattermost/client`), estructura de §6.
5. Implementar `inbound.js` (WebSocket → `run_agent` vía MCP contra `router-gateway`).
6. Implementar `outboundServer.js` (`messages_send` per `docs/Contrato_MCP_Canal_Mensajeria.md`).
7. Implementar los slash commands de §6.3 (`/estado`, `/aprobar`; `/rechazar` según la decisión pendiente).
8. Registrar los slash commands en Mattermost (System Console → Integrations → Slash Commands), apuntando a la URL pública del bridge.
9. Desplegar el bridge (su propio `docker-compose.yml`, su propio ciclo de vida) — reachable desde este orquestador (misma red Docker si es local, o URL pública/túnel privado si vive en otra infraestructura, igual que ya documenta `docs/Guia_Conexion_OpenCode_Self_Hosted_MCP.md` §8.2 para el caso general).

**C. Este repositorio (orquestador)** — el único paso aquí:
10. Corregir el bug de §7.1 (mover o montar `channel_registry.yaml` correctamente).
11. Agregar la entrada `mattermost:` de §7 al `channel_registry.yaml` ya corregido.
12. Reiniciar el contenedor `orchestrator` (el registro cachea tras la primera carga).

## 9. Verificación (mismo criterio que `Casos_de_Prueba_Slack_MCP_E2E.md`, aplicado a Mattermost)

- [ ] `curl https://<DOMAIN>/api/v4/system/ping` → `{"status":"OK"}` (servidor Mattermost sano).
- [ ] Escribir un mensaje complejo (>100 caracteres) en el canal donde está el bot → aparece un `run_id` real en la respuesta, generado por `run_agent`.
- [ ] `/estado <run_id>` en Mattermost → devuelve el estado real vía `get_workflow_status` (mismo run_id que en Slack, si se prueba cross-canal).
- [ ] Desde este orquestador: `GET /api/mcp/health` (u otra prueba equivalente) confirma que la entrada `mattermost` en `channel_registry.yaml` resuelve — o, más directo, una llamada de prueba a `send_message_to_user(platform="mattermost", ...)` llega realmente al canal de Mattermost, no a Slack.
- [ ] Regresión: Slack (OpenClaw) sigue funcionando exactamente igual — Mattermost es un canal adicional, no un reemplazo forzado a nivel de código.

## 10. Riesgos y mitigaciones

| Riesgo | Mitigación |
|---|---|
| Docker de Mattermost no soportado oficialmente en Windows para producción | Desplegar en un host/VM Linux real, o usar `mattermost/mattermost-preview` solo para pruebas E2E internas rápidas. |
| El bug de §7.1 bloquea silenciosamente CUALQUIER entrada nueva en `channel_registry.yaml`, no solo Mattermost | Corregirlo primero (§8, paso 10) — es un prerequisito, no algo específico de esta integración. |
| No existe tool MCP para rechazo (`reject_run`) | Documentado como decisión pendiente (§6.3) — el bridge puede usar el endpoint REST existente mientras tanto; no bloquea el resto del flujo HITL (aprobar/estado sí funcionan hoy vía MCP). |
| Token del Bot Account expuesto si el bridge se despliega fuera de una red privada | Mismo patrón de seguridad ya documentado en `docs/Guia_Conexion_OpenCode_Self_Hosted_MCP.md` §9 — reverse proxy con auth, o túnel privado (Tailscale/WireGuard), nunca exponer el puerto del bridge directamente sin protección. |

## 11. Referencias

- Mattermost — https://github.com/mattermost/mattermost
- Guía de despliegue Docker oficial — https://docs.mattermost.com/deployment-guide/server/deploy-containers.html
- Repo oficial de despliegue Docker — https://github.com/mattermost/docker
- Bot Accounts — https://developers.mattermost.com/integrate/reference/bot-accounts/
- `@mattermost/client` (npm, MIT) — https://www.npmjs.com/package/@mattermost/client
- [`Analisis_Comunicacion_Multicanal_MCP_Slack_WhatsApp_2026-07-14.md`](./Analisis_Comunicacion_Multicanal_MCP_Slack_WhatsApp_2026-07-14.md)
- [`Contrato_MCP_Canal_Mensajeria.md`](./Contrato_MCP_Canal_Mensajeria.md)
- [`Guia_Conexion_OpenCode_Self_Hosted_MCP.md`](./Guia_Conexion_OpenCode_Self_Hosted_MCP.md) — mismo patrón de integración externa, referencia para despliegue/seguridad
