# Handoff: Completar la conexión Mattermost ↔ Orquestador real

> **Fecha:** 2026-08-02 | **Para:** quien tenga acceso de escritura al repo del
> orquestador (`delfosti-hierarchical-multi-agent-architecture-based-mcp-orchestrator-router-based-descentralized`).
> **Origen:** verificación E2E del bridge `mattermost-mcp-bridge` (repo
> `delfosti-bridge-channel-hitl-e2e-platform-team-collaboration`) — ver
> `mattermost-mcp-bridge/README.md` para el detalle completo de esa verificación.

## 1. Qué ya funciona (verificado, no falta nada de este lado)

El bridge Mattermost ↔ MCP está construido, probado con `npm test` (25/25), y
verificado en vivo end-to-end contra:

- Un servidor Mattermost real (`mattermost-preview` local, `localhost:8065`).
- El orquestador real (`delfosti-router-orchestrator`, `localhost:8000`).

Confirmado funcionando: un mensaje mencionando al bot en Mattermost dispara
`run_agent` (vía MCP) y el bot responde con un `run_id` real; `/estado`,
`/aprobar`, `/rechazar` funcionan contra ese `run_id`. El **inbound** (Mattermost
→ orquestador) y el **servidor MCP propio del bridge** (`POST /mcp`,
`messages_send`) están confirmados operativos — probé `tools/call
messages_send` directo contra el bridge y el mensaje llegó al canal correcto.

**Lo único que falta es la dirección contraria activada desde el lado del
orquestador**: que `send_message_to_user(platform="mattermost", ...)` —
llamado por el propio orquestador cuando quiere empujar una actualización de
estado — realmente llegue al bridge. Hoy no llega. Esta sección documenta por
qué, con evidencia real, y qué corregir.

## 2. Hallazgo #1 — Bug de bind-mount (ya documentado en el análisis original, confirmado en vivo hoy)

Verificado contra el contenedor real corriendo ahora mismo:

```bash
$ docker exec delfosti-router-orchestrator ls -la /app/config/
agent.yaml  agents.yaml  mcp_servers.docker.yaml  mcp_servers.yaml  otel  postgres
# channel_registry.yaml NO aparece

$ docker exec delfosti-router-orchestrator cat /app/config/channel_registry.yaml
cat: /app/config/channel_registry.yaml: No such file or directory
```

Y el mount real (`docker inspect delfosti-router-orchestrator`):

```text
C:\Users\...\delfosti-hierarchical-multi-agent-architecture-based-mcp-orchestrator-router-based-descentralized\config -> /app/config
```

**Causa:** `docker-compose.yml` monta `./config:/app/config` (el `config/` de
la **raíz** del repo del orquestador) sobre el contenedor en runtime. Si
`channel_registry.yaml` vive en `orchestrator/config/channel_registry.yaml`
(copiado ahí solo en build-time por el `Dockerfile`), el bind-mount de runtime
lo sobrescribe y el archivo queda invisible dentro del contenedor —
`_get_channel_registry()` cae silenciosamente al fallback, y **ninguna entrada
de `channel_registry.yaml` tiene efecto hoy**, no solo Mattermost.

**Fix (una de las dos, ambas válidas):**

- **Opción A (recomendada, más simple):** mover el archivo a la ruta que SÍ
  está bind-configurada:
  ```bash
  # Desde la raíz del repo del orquestador
  cp orchestrator/config/channel_registry.yaml config/channel_registry.yaml
  ```
- **Opción B:** agregar un mount explícito adicional en `docker-compose.yml`,
  bajo el servicio `orchestrator` (y `temporal-worker`, que comparte el mismo
  bloque de volúmenes):
  ```yaml
  volumes:
    - ./skills:/app/skills
    - ./config:/app/config
    - ./workspace:/workspace
    - ./orchestrator/config/channel_registry.yaml:/app/config/channel_registry.yaml:ro
  ```

## 3. Hallazgo #2 — NUEVO, no documentado antes: posible gate global `OPENCLAW_ENABLED`

Verificado en vivo con dos llamadas MCP reales, mismo `conversation_id` y
`message`, cambiando solo `platform`:

```bash
$ curl -s -X POST http://localhost:8000/mcp/ -H "Content-Type: application/json" \
    -H "Accept: application/json, text/event-stream" \
    -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"send_message_to_user","arguments":{"conversation_id":"test-channel","message":"prueba","platform":"mattermost"}},"id":1}'
# → {"sent": false, "reason": "gateway_not_configured", "note": "Set OPENCLAW_ENABLED=true and run: docker compose --profile gateway up", "platform": "mattermost"}

$ curl ... -d '{...,"arguments":{...,"platform":"slack"}, ...}'
# → EXACTAMENTE el mismo error, con "platform": "slack"
```

**Ambas plataformas devuelven el mismo error, palabra por palabra**, salvo el
campo `platform` que se hace eco. Esto sugiere que `send_message_to_user` en
`mcp_layer/server.py` tiene un check global `if not OPENCLAW_ENABLED: return
{"sent": false, "reason": "gateway_not_configured", ...}` **antes** de mirar
`channel_registry.yaml` por plataforma — no un fallback específico de Slack/
OpenClaw. Si esto es así, **incluso después de corregir el Hallazgo #1**,
`platform="mattermost"` seguiría fallando mientras `OPENCLAW_ENABLED=false`,
lo cual no tiene sentido: Mattermost no depende de OpenClaw/Slack en absoluto.

**No tengo el código fuente de `mcp_layer/server.py` para confirmar esto con
certeza** (no vive en el repo del bridge) — quien aplique este fix debe:

1. Abrir `mcp_layer/server.py` y ubicar la función `send_message_to_user`.
2. Confirmar si el check de `OPENCLAW_ENABLED` ocurre **antes** de resolver
   `platform` contra `channel_registry.yaml`, o si es específico de cuando
   la plataforma resuelta apunta a OpenClaw.
3. Si el gate es global (Hallazgo #2 confirmado): moverlo para que solo
   aplique cuando la URL resuelta por `channel_registry.yaml` sea la de
   OpenClaw (`OPENCLAW_MCP_URL`) — cualquier otra entrada del registry
   (Mattermost, o cualquier "otro producto") no debería depender de esa
   variable en absoluto, tal como ya lo especifica
   `docs/Contrato_MCP_Canal_Mensajeria.md` de este mismo repo.

## 4. Cambio necesario: entrada `mattermost` en `channel_registry.yaml`

Convención de nombres de variables de entorno ya en uso, confirmada en el
contenedor real (`docker exec delfosti-router-orchestrator env`):

```text
OPENCLAW_MCP_URL=http://openclaw:3001/mcp
MEMORY_MCP_URL=http://memory-mcp:8020/mcp
VERIFICATION_MCP_URL=http://verification-mcp:8030/mcp
```

Mismo patrón `<CANAL>_MCP_URL` — usar `MATTERMOST_MCP_URL`, no
`MATTERMOST_BRIDGE_MCP_URL` (para consistencia con lo que ya existe).

Agregar en `config/channel_registry.yaml` (ya corregido según §2):

```yaml
channels:
  # ... entradas existentes (slack, whatsapp, telegram, generic) sin tocar ...
  mattermost:
    mcp_url: "${MATTERMOST_MCP_URL:-http://mattermost-bridge:8085/mcp}"
```

Y en `.env` / `docker-compose.yml` del orquestador, agregar la variable
`MATTERMOST_MCP_URL` apuntando a donde sea alcanzable el bridge:

- **Si el bridge corre en la misma red Docker del orquestador** (ej. se agrega
  como servicio a `docker-compose.yml`, o se conecta vía `docker network
  connect` a la red externa): `MATTERMOST_MCP_URL=http://mattermost-bridge:8085/mcp`
  (usa el nombre del contenedor/servicio, no `localhost`).
- **Si el bridge corre en el host** (como en la verificación de esta sesión,
  vía `npm start`, fuera de Docker): `MATTERMOST_MCP_URL=http://host.docker.internal:8085/mcp`
  — mismo patrón ya usado para que Mattermost alcance el bridge en los slash
  commands (ver `mattermost-mcp-bridge/README.md`, sección de hallazgos SSRF).
- **Si el bridge corre en otra infraestructura**: la URL pública/túnel del
  bridge, detrás de autenticación (ver `docs/Guia_Conexion_OpenCode_Self_Hosted_MCP.md`
  §9 de este mismo repo — mismo criterio de seguridad).

## 5. Plan de ejecución paso a paso

1. Aplicar el fix del Hallazgo #1 (§2) — mover o montar `channel_registry.yaml`.
2. Investigar y, si aplica, corregir el Hallazgo #2 (§3) en `mcp_layer/server.py`.
3. Agregar la entrada `mattermost:` a `channel_registry.yaml` (§4).
4. Agregar `MATTERMOST_MCP_URL` al `.env` del orquestador, con la URL correcta
   según dónde corra el bridge (§4).
5. Reiniciar el contenedor del orquestador (el registry se cachea en memoria
   tras la primera carga — confirmado en `docs/Contrato_MCP_Canal_Mensajeria.md`
   de este repo):
   ```bash
   docker compose restart orchestrator
   ```

## 6. Verificación (comandos exactos — ya usados en esta sesión para diagnosticar)

```bash
# 1. Confirmar que el archivo ahora SÍ aparece dentro del contenedor
docker exec delfosti-router-orchestrator cat /app/config/channel_registry.yaml
# Debe mostrar la entrada "mattermost:" agregada.

# 2. Confirmar que send_message_to_user con platform="mattermost" ya no
#    devuelve "gateway_not_configured"
curl -s -X POST http://localhost:8000/mcp/ \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"send_message_to_user","arguments":{"conversation_id":"<channel_id real de Mattermost>","message":"prueba post-fix","platform":"mattermost"}},"id":1}'
# Esperado: {"sent": true, "platform": "mattermost", "conversation_id": "..."}

# 3. Confirmar en Mattermost que el mensaje realmente llegó al canal
#    (usar el mismo canal/credenciales de mattermost-mcp-bridge/README.md,
#    sección "Cómo entrar a probar").

# 4. Regresión: repetir el mismo tools/call con platform="slack" (u otro canal
#    ya existente) y confirmar que sigue funcionando igual que antes — este
#    cambio no debe afectar ningún canal existente.
```

## 7. Referencias

- [`mattermost-mcp-bridge/README.md`](../mattermost-mcp-bridge/README.md) — bridge completo, checklist E2E ya ejecutado, credenciales de la instancia de prueba.
- [`docs/Contrato_MCP_Canal_Mensajeria.md`](Contrato_MCP_Canal_Mensajeria.md) — contrato `messages_send` que el bridge ya implementa.
- [`docs/Analisis_Comunicacion_Multicanal_MCP_Slack_WhatsApp_2026-07-14.md`](Analisis_Comunicacion_Multicanal_MCP_Slack_WhatsApp_2026-07-14.md) — diseño original de `channel_registry.yaml` (Nivel 3).
- [`../Implementacion_Mattermost_Canal_Mensajeria_HITL_E2E_2026-08-01.md`](../Implementacion_Mattermost_Canal_Mensajeria_HITL_E2E_2026-08-01.md) §7.1 — primer reporte del bug de bind-mount (Hallazgo #1).
