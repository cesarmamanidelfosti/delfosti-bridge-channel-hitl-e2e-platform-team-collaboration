# Guía: Conectar un OpenCode Self-Hosted (proyecto propio) vía MCP a este Orchestrator

> **Versión:** 1.0 | **Fecha:** 2026-07-05 | **Branch:** `feature/hierarchical-multi-agent-architecture-based-mcp-orchestrator`
>
> Esta guía documenta cómo construir tu propio proyecto de despliegue de **OpenCode** (`github.com/anomalyco/opencode`) y conectarlo como servidor MCP al Orchestrator de este repositorio, siguiendo la [Arquitectura Multi-Agente Jerárquica basada en MCP](Hierarchical_Multi-Agent_Architecture_Central_Orchestrator_MCP_Based_v1.0.md) y su [plan de implementación](Implementacion_Arquitectura_MCP_Jerarquica_v1.0.md). Incorpora **todas las lecciones aprendidas en vivo esta misma sesión** al depurar la integración actual (`hermes-opencode`) — para que tu proyecto nuevo nazca sin repetir los mismos bugs.

---

## Índice

1. [Aclaración Importante: Mismo Tool, Nuevo Despliegue](#1-aclaración-importante-mismo-tool-nuevo-despliegue)
2. [Dónde Encaja en la Arquitectura Jerárquica](#2-dónde-encaja-en-la-arquitectura-jerárquica)
3. [Lecciones de Hoy que Debes Aplicar Desde el Día 1](#3-lecciones-de-hoy-que-debes-aplicar-desde-el-día-1)
4. [Diseño del Nuevo Proyecto — Estructura de Repo](#4-diseño-del-nuevo-proyecto--estructura-de-repo)
5. [`config/opencode.json` — Configuración Canónica](#5-configopencodejson--configuración-canónica)
6. [Dockerfile — Build Propio (sin `npm install` en runtime)](#6-dockerfile--build-propio-sin-npm-install-en-runtime)
7. [Exponer OpenCode como Servidor MCP (Streamable HTTP)](#7-exponer-opencode-como-servidor-mcp-streamable-http)
8. [Conectar el Nuevo Proyecto a Este Orchestrator](#8-conectar-el-nuevo-proyecto-a-este-orchestrator)
9. [Seguridad](#9-seguridad)
10. [Plan de Ejecución Paso a Paso](#10-plan-de-ejecución-paso-a-paso)
11. [Checklist de Verificación](#11-checklist-de-verificación)
12. [Mapa de Troubleshooting](#12-mapa-de-troubleshooting)

---

## 1. Aclaración Importante: Mismo Tool, Nuevo Despliegue

`github.com/anomalyco/opencode` **es el mismo proyecto OpenCode** que ya está parcialmente integrado en este repo como el servicio `opencode-mcp` (`hermes-opencode`). Verificado en vivo: `github.com/sst/opencode` resuelve al mismo contenido, mismos ~183k stars, misma versión (`v1.17.13`) que corre ahora mismo en este stack — no es un fork ni un tool distinto, es la organización actual de GitHub que aloja el proyecto.

**Lo que vas a crear no es una integración desde cero** — es un **despliegue propio, mejor controlado**, del mismo binario `opencode-ai` + el bridge MCP `opencode-mcp`, reemplazando el patrón actual (que reinstala todo vía `npm install -g` en cada arranque del contenedor, dentro de este mismo `docker-compose.yml`) por un proyecto separado con su propio `Dockerfile`, versiones fijadas, y config correctamente estructurada desde el inicio.

---

## 2. Dónde Encaja en la Arquitectura Jerárquica

Sin cambios conceptuales respecto a lo ya definido — tu nuevo proyecto ocupa exactamente el rol de **Executor** en la arquitectura de 3 capas:

```
╔══════════════════════════════════════════════════════════╗
║  GATEWAY LAYER — OpenClaw                                 ║
╚══════════════════════════════════════════════════════════╝
    │ MCP Streamable HTTP
    ▼
╔══════════════════════════════════════════════════════════╗
║  ORCHESTRATOR LAYER — este repo (FastAPI + LangGraph)     ║
║  MCPClientRegistry consume N servidores MCP externos      ║
╚══════════════════════════════════════════════════════════╝
    │ MCP Streamable HTTP — container-to-container o red externa
    ├──────────────────────────────┐
    ▼                              ▼
╔═══════════════════════╗  ╔══════════════════╗
║ TU PROYECTO OPENCODE  ║  ║ Otros MCP Servers║
║ (self-hosted, propio) ║  ║  (opcionales)    ║
║ :4097/mcp             ║  ║                  ║
╚═══════════════════════╝  ╚══════════════════╝
```

**Nada cambia en `orchestrator/mcp_layer/client.py`, `orchestrator/workflows/base_workflow.py`, ni `config/agents.yaml`** — el `MCPClientRegistry` ya está diseñado para consumir *cualquier* servidor MCP Streamable HTTP registrado en `config/mcp_servers.docker.yaml`, sea el `opencode-mcp` actual o tu proyecto nuevo. Solo cambia **a qué URL apunta** la entrada `opencode:` de ese archivo (Sección 8).

---

## 3. Lecciones de Hoy que Debes Aplicar Desde el Día 1

Esta sesión completa de depuración (ver [`Resultados_Fase5_Validacion_Post_Fix_2026-07-05.md`](Resultados_Fase5_Validacion_Post_Fix_2026-07-05.md), Sección 10.6-10.7) encontró y corrigió 3 problemas reales en la integración actual. Constrúyelos correctamente desde el principio en tu proyecto nuevo:

### 3.1 — La sintaxis de variables de entorno en `opencode.json` es `{env:VAR}`, NO `${VAR}`

Confirmado contra la documentación oficial (`opencode.ai/docs/config/`, `/docs/providers/`, `/docs/mcp-servers/`). El archivo actual de este repo usaba `${OPENCODE_MODEL}` y OpenCode **nunca lo expandía** — lo trataba como texto literal (`ProviderModelNotFoundError: Model not found: ${OPENCODE_MODEL}/.`) o lo resolvía silenciosamente a vacío según el campo. La sintaxis correcta:

```json
{
  "model": "{env:OPENCODE_MODEL}",
  "provider": {
    "anthropic": {
      "options": {
        "apiKey": "{env:MY_API_KEY}"
      }
    }
  }
}
```

### 3.2 — Para overridear un proveedor integrado, anidar bajo `"options"`

**No hace falta definir un proveedor custom** para apuntar `openai`/`anthropic` a un proxy propio (la documentación oficial lo confirma explícitamente: *"No custom provider ID is required to modify built-in providers"*). El error está en la forma: `apiKey`/`baseURL` van **anidados bajo `"options"`**, no en el nivel raíz del bloque del provider:

```json
// ❌ INCORRECTO — OpenCode ignora esto silenciosamente
"provider": {
  "openai": {
    "apiKey": "...",
    "baseURL": "..."
  }
}

// ✅ CORRECTO
"provider": {
  "openai": {
    "options": {
      "apiKey": "...",
      "baseURL": "..."
    }
  }
}
```

### 3.3 — Nunca reinstales dependencias npm en cada arranque del contenedor

El patrón actual (`npm install -g opencode-ai opencode-mcp supergateway` dentro del `command:` de Docker Compose, en cada boot) es la causa directa de un crash-loop reproducible (`sh: supergateway: Permission denied`) — la limpieza previa (`rm -rf .../node_modules/supergateway`) no elimina el symlink en `/usr/local/bin/supergateway`, así que un reinicio a mitad de instalación deja el binario corrupto de forma persistente hasta recrear el contenedor entero. **Tu Dockerfile debe instalar las dependencias en tiempo de build, no en el `command:` de arranque** (Sección 6).

### 3.4 — Versiones a fijar (las que están verificadas funcionando ahora mismo)

```
opencode-ai@1.17.13
opencode-mcp@1.11.0
supergateway@3.4.3
```

### 3.5 — El log real de OpenCode no está en `docker logs`

Cuando algo falla con un error genérico (`500 UnknownError: Unexpected server error`), el log crudo de `docker logs <container>` solo muestra el wrapper `supergateway` — el error real, con stack trace, está en:

```
/root/.local/share/opencode/log/opencode.log
```

dentro del contenedor. Revísalo siempre primero ante cualquier fallo no obvio.

### 3.6 — `opencode_message_send`/`opencode_ask` pueden necesitar `providerID`/`modelID` explícitos

Si tienes múltiples providers configurados, el propio handshake `initialize` del bridge lo advierte: *"ALWAYS specify providerID and modelID... Without these, the agent may return empty responses."* Llama primero a `opencode_setup` (debe estar en tu whitelist de tools) para descubrirlos antes de enviar instrucciones de escritura de archivos.

---

## 4. Diseño del Nuevo Proyecto — Estructura de Repo

```
mi-opencode-self-hosted/
├── Dockerfile                    # Build multi-stage, versiones fijadas (Sección 6)
├── docker-compose.yml            # Standalone o con red compartida (Sección 8)
├── config/
│   └── opencode.json             # Config canónica (Sección 5)
├── scripts/
│   └── entrypoint.sh             # opencode serve + opencode-mcp + supergateway
├── workspace/                    # Volumen — donde OpenCode crea/edita archivos
│   └── .gitkeep
└── .env.example                  # OPENCODE_MODEL, OPENCODE_PROXY_URL, OPENCODE_PROXY_API_KEY
```

---

## 5. `config/opencode.json` — Configuración Canónica

Config final, verificada en vivo contra el proxy Go de este stack (`claude-http-proxy:1234`), sin proveedor custom ni paquete `npm` adicional — solo un override correcto del provider integrado `anthropic`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "model": "{env:OPENCODE_MODEL}",
  "provider": {
    "anthropic": {
      "options": {
        "baseURL": "{env:OPENCODE_PROXY_URL}",
        "apiKey": "{env:OPENCODE_PROXY_API_KEY}"
      }
    }
  },
  "autoshare": false,
  "autoupdate": false
}
```

Con las variables de entorno correspondientes:

```bash
# .env de tu proyecto OpenCode self-hosted
OPENCODE_MODEL=anthropic/claude-haiku-4-5
OPENCODE_PROXY_URL=http://claude-http-proxy:1234/v1   # o la URL de TU proxy LLM
OPENCODE_PROXY_API_KEY=subscription                     # o tu API key real
```

> Si en vez de un proxy Anthropic-compatible usas OpenAI, Azure, o un endpoint OpenAI-compatible genérico, usa `provider.openai.options` en su lugar (mismo patrón de anidamiento), o define un proveedor custom con `"npm": "@ai-sdk/openai-compatible"` si necesitas un ID de proveedor propio y un catálogo de modelos personalizado — ambas formas son válidas y están documentadas en `opencode.ai/docs/providers/`.

---

## 6. Dockerfile — Build Propio (sin `npm install` en runtime)

```dockerfile
FROM node:20-alpine

# Versiones fijadas — verificadas funcionando en producción (2026-07-05)
ENV OPENCODE_AI_VERSION=1.17.13 \
    OPENCODE_MCP_VERSION=1.11.0 \
    SUPERGATEWAY_VERSION=3.4.3

RUN npm install -g \
      opencode-ai@${OPENCODE_AI_VERSION} \
      opencode-mcp@${OPENCODE_MCP_VERSION} \
      supergateway@${SUPERGATEWAY_VERSION}

WORKDIR /workspace

COPY config/opencode.json /root/.config/opencode/config.json
COPY scripts/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 4096 4097

HEALTHCHECK --interval=30s --timeout=10s --retries=5 --start-period=15s \
  CMD wget -qO- http://localhost:4097/health || exit 1

ENTRYPOINT ["/entrypoint.sh"]
```

`scripts/entrypoint.sh`:

```bash
#!/bin/sh
set -e

echo "[opencode] Starting headless server on port 4096..."
opencode serve --port 4096 --hostname 0.0.0.0 &

# Espera activa a que opencode serve responda antes de levantar el bridge MCP
for i in $(seq 1 20); do
  wget -qO- http://localhost:4096/doc >/dev/null 2>&1 && break
  sleep 1
done

echo "[opencode-mcp] Starting Streamable HTTP bridge on 0.0.0.0:4097/mcp..."
exec supergateway \
  --stdio "opencode-mcp" \
  --outputTransport streamableHttp \
  --port 4097 \
  --streamableHttpPath /mcp \
  --healthEndpoint /health \
  --cors
```

**Diferencias clave respecto al patrón actual (`hermes-opencode`):**
- Sin `npm install` en el `command:`/entrypoint — las dependencias ya están en la imagen, construida una vez.
- Arranque en ~2-3s en vez de 30-60s (sin descarga/instalación en cada boot).
- Espera activa a `opencode serve` antes de levantar el bridge, en vez de un `sleep` fijo — más robusto ante variabilidad de arranque.
- `opencode.json` copiado a la imagen (o montado como volumen `:ro` si prefieres poder cambiarlo sin rebuild — ambas opciones son válidas; usar volumen si el mismo Dockerfile debe servir para múltiples entornos).

---

## 7. Exponer OpenCode como Servidor MCP (Streamable HTTP)

OpenCode (`opencode serve`) expone una **API REST propia** (OpenAPI 3.1, ver `/doc`) — **no habla MCP nativamente**. El puente a MCP lo da el paquete de terceros `opencode-mcp`, que envuelve esa API REST como un servidor MCP **stdio**. Para exponerlo como **Streamable HTTP** (requerido para que el Orchestrator lo consuma vía `streamable_http` desde otro contenedor/host), se envuelve una vez más con `supergateway` — exactamente el mismo patrón de 3 capas ya usado en este repo (`opencode serve` → `opencode-mcp` stdio → `supergateway` HTTP), simplemente construido correctamente (Sección 6) en vez de reinstalado en cada boot.

```
┌─────────────────┐    stdio     ┌──────────────┐   HTTP    ┌─────────────────┐
│  opencode serve │◀────────────▶│ opencode-mcp │◀─────────▶│  supergateway   │◀── Orchestrator
│    :4096 (REST) │              │ (MCP stdio)  │           │ :4097 (Stream.  │    (MCP client)
└─────────────────┘              └──────────────┘           │  HTTP /mcp)     │
                                                              └─────────────────┘
```

---

## 8. Conectar el Nuevo Proyecto a Este Orchestrator

### 8.1 — Si corre en la misma red Docker que este Orchestrator

Añade tu servicio a `docker-compose.yml` de este repo (o únelo a la red `hermes_net` externa vía `docker network connect` si vive en su propio `docker-compose.yml`):

```yaml
# En el docker-compose.yml de TU proyecto OpenCode
networks:
  hermes_net:
    external: true   # la red ya la crea este Orchestrator

services:
  my-opencode:
    build: .
    container_name: my-opencode
    networks:
      - hermes_net
    volumes:
      - ./workspace:/workspace
    env_file: .env
    ports:
      - "4097:4097"
```

En **este repo**, edita `config/mcp_servers.docker.yaml` — cambia solo la `url` de la entrada `opencode` (o añade una entrada nueva con otro nombre si quieres correr ambos en paralelo durante la transición):

```yaml
mcp_servers:
  opencode:
    transport: streamable_http
    url: "http://my-opencode:4097/mcp"   # ← nombre de TU contenedor, no opencode-mcp
    description: "OpenCode self-hosted — proyecto propio"
    enabled: true
    tool_whitelist:
      # Mismo whitelist que ya usa este repo — los nombres de tools son
      # los mismos porque es el mismo paquete opencode-mcp v1.11.0
      - "file_read"
      - "file_list"
      - "file_status"
      - "find_file"
      - "find_text"
      - "find_symbol"
      - "session_create"
      - "session_get"
      - "session_list"
      - "session_delete"
      - "session_status"
      - "session_diff"
      - "session_abort"
      - "session_revert"
      - "session_summarize"
      - "message_send"
      - "message_list"
      - "message_get"
      - "message_send_async"
      - "wait"
      - "project_list"
      - "project_current"
      - "health"
      - "status"
      - "ask"
      - "check"
      - "review_changes"
      - "vcs_info"
      - "setup"              # necesario para discovery de providerID/modelID (§3.6)
      - "provider_models"
```

Y elimina/comenta el servicio `opencode-mcp` actual de `docker-compose.yml` de este repo si tu proyecto lo reemplaza completamente (no es obligatorio dejar ambos corriendo).

### 8.2 — Si corre en un host/red distinta (fuera de Docker Compose)

El `MCPClientRegistry` de este Orchestrator no distingue — solo necesita una URL alcanzable:

```yaml
mcp_servers:
  opencode:
    transport: streamable_http
    url: "https://tu-dominio-o-ip:4097/mcp"
    enabled: true
    tool_whitelist: [...]   # igual que arriba
```

Si expones el puerto 4097 fuera de una red privada, **añade autenticación** (ver Sección 9) — `supergateway` no impone auth por sí solo.

### 8.3 — Reinicio del Orchestrator para recargar la config

El `MCPClientRegistry` cachea la lista de tools tras el primer `get_tools()` — cualquier cambio en `config/mcp_servers.docker.yaml` requiere reiniciar el contenedor `orchestrator`:

```bash
docker compose restart orchestrator
curl http://localhost:8000/api/mcp/health
# {"overall":"healthy","servers":{"opencode":{"status":"healthy","tools_count":N,"url":"http://my-opencode:4097/mcp"}}}
```

---

## 9. Seguridad

- **Sin `shell_execute`/`command_execute` en el whitelist** — igual que la config actual, nunca los incluyas.
- **Autenticación si el bridge queda expuesto fuera de una red privada.** `supergateway` no valida Bearer tokens de forma nativa en esta versión — si necesitas exponerlo por internet, ponlo detrás de un reverse proxy (Nginx/Caddy) con autenticación básica o un token en el path, o usa un túnel privado (Tailscale, WireGuard) en vez de exponer el puerto directamente.
- **Workspace aislado.** El contenedor de tu OpenCode self-hosted solo debe montar el volumen `/workspace` que necesita — nunca `/` del host ni directorios sensibles del Orchestrator (`/app/skills`, `/app/config`, etc. son de contenedores distintos y no deben compartirse).
- **Los sensores del Orchestrator siguen aplicando.** `sensors/computational.py` y `sensors/governance.py` auditan el output final igual que hoy, sin importar de qué servidor OpenCode provino — no necesitas replicar esas validaciones en tu proyecto nuevo.

---

## 10. Plan de Ejecución Paso a Paso

1. **Crear el repo nuevo** con la estructura de la Sección 4.
2. **Escribir `config/opencode.json`** con la sintaxis canónica (Sección 5) — probar localmente con `opencode serve` antes de dockerizar, para descartar errores de config sin la complejidad de Docker.
3. **Escribir el `Dockerfile` y `entrypoint.sh`** (Sección 6), con las versiones fijadas de la Sección 3.4.
4. **Build y arranque local aislado** (sin conectar aún al Orchestrator):
   ```bash
   docker build -t mi-opencode .
   docker run --rm -p 4096:4096 -p 4097:4097 --env-file .env -v $(pwd)/workspace:/workspace mi-opencode
   curl http://localhost:4097/health   # esperado: ok
   ```
5. **Verificar resolución de provider/modelo** sin pasar por el Orchestrator — usa un cliente MCP genérico o revisa `docker logs` + `/root/.local/share/opencode/log/opencode.log` tras una llamada de prueba con `opencode_setup`.
6. **Unir a la red `hermes_net`** (Sección 8.1) o exponer con auth (Sección 8.2).
7. **Actualizar `config/mcp_servers.docker.yaml`** en este repo con la nueva URL.
8. **Reiniciar el Orchestrator** y verificar `/api/mcp/health`.
9. **Probar un caso end-to-end real** — reutiliza el Caso 4.1 de [`Casos_de_Prueba_Slack_MCP_E2E.md`](Casos_de_Prueba_Slack_MCP_E2E.md) (crear un archivo en `/workspace`) vía `POST /api/agent/run`.
10. **Retirar el servicio `opencode-mcp` actual** de `docker-compose.yml` de este repo una vez confirmado que tu proyecto lo reemplaza sin regresiones.

---

## 11. Checklist de Verificación

- [ ] `docker build` completa sin errores, imagen contiene las 3 dependencias con las versiones fijadas (`npm list -g --depth=0` dentro del contenedor)
- [ ] `curl http://localhost:4097/health` → `ok`, en menos de ~5s tras `docker run` (sin instalación runtime)
- [ ] `opencode.json` usa `{env:VAR}`, nunca `${VAR}`
- [ ] Cualquier override de provider integrado tiene `apiKey`/`baseURL` bajo `"options"`, no en el nivel raíz
- [ ] `docker exec <container> sh -c "tail /root/.local/share/opencode/log/opencode.log"` no muestra `ProviderModelNotFoundError` ni `Incorrect API key`
- [ ] Desde el Orchestrator: `curl http://localhost:8000/api/mcp/health` reporta `opencode` como `healthy` apuntando a la URL de tu proyecto nuevo
- [ ] Un `POST /api/agent/run` con una tarea de creación de archivo produce un archivo real en `/workspace` (verificar con `find`, no confiar en el texto de respuesta)
- [ ] El whitelist de `config/mcp_servers.docker.yaml` NO incluye `shell_execute`/`command_execute`

---

## 12. Mapa de Troubleshooting

| Síntoma | Causa probable | Dónde mirar | Fix |
|---|---|---|---|
| `ProviderModelNotFoundError: Model not found: ${VAR}/.` | Sintaxis `${VAR}` en vez de `{env:VAR}` | `/root/.local/share/opencode/log/opencode.log` | Sección 3.1 / 5 |
| `Incorrect API key provided: ''` con link a `platform.openai.com` | `apiKey` no anidado bajo `options`, cayó al provider real por defecto | mismo log | Sección 3.2 / 5 |
| `sh: supergateway: Permission denied`, contenedor en restart-loop | `npm install -g` en el `command:`/entrypoint, symlink corrupto tras un reinicio a medias | `docker logs <container>` | Sección 3.3 / 6 — reconstruir con Dockerfile propio; si ya ocurrió, `docker compose up -d --force-recreate <servicio>` |
| `opencode_message_send`/`opencode_ask` → `500 UnknownError: Unexpected server error` | Múltiples providers configurados, sin `providerID`/`modelID` explícito | log interno de OpenCode | Sección 3.6 — whitelist `setup`+`provider_models`, discovery primero |
| `AI_APICallError: Third-party apps now draw from extra usage...` | Límite de uso de la cuenta del proveedor LLM (no un bug) | log interno | Esperar la ventana de reset (headers `Ratelimit-Unified-*` si el proxy los expone) o ampliar plan |
| `MCP tools used: 0` / `steps_count=0` en el Orchestrator | El Orchestrator no llegó a invocar ninguna tool `opencode_*` — puede ser prompt, no infraestructura | `docker logs hermes-orchestrator`, `GET /api/mcp/health` | Confirmar primero que `opencode_health`/`opencode_status` responden manualmente antes de sospechar del Orchestrator |

---

## Referencias

- [Hierarchical_Multi-Agent_Architecture_Central_Orchestrator_MCP_Based_v1.0.md](Hierarchical_Multi-Agent_Architecture_Central_Orchestrator_MCP_Based_v1.0.md) — arquitectura conceptual
- [Implementacion_Arquitectura_MCP_Jerarquica_v1.0.md](Implementacion_Arquitectura_MCP_Jerarquica_v1.0.md) — plan de implementación de referencia
- [Resultados_Fase5_Validacion_Post_Fix_2026-07-05.md](Resultados_Fase5_Validacion_Post_Fix_2026-07-05.md) — Sección 10.6-10.7, evidencia completa de los hallazgos de esta guía
- [README.md](../README.md) — configuración operativa actual del stack
- [opencode.ai/docs/config/](https://opencode.ai/docs/config/), [/docs/providers/](https://opencode.ai/docs/providers/), [/docs/mcp-servers/](https://opencode.ai/docs/mcp-servers/), [/docs/server/](https://opencode.ai/docs/server/) — documentación oficial verificada para esta guía
- `services/opencode/opencode.json`, `docker-compose.yml` (servicio `opencode-mcp`), `config/mcp_servers.docker.yaml` — implementación real actual usada como base de comparación

---

*Documento generado el 2026-07-05, incorporando los hallazgos en vivo de la depuración de `hermes-opencode` realizada en esta misma sesión.*
