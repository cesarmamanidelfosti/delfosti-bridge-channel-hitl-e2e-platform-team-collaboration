# Casos de Prueba E2E — Mattermost → Orchestrator → Coding Agent
# Validación de la Arquitectura Multi-Agente Jerárquica basada en MCP (stack actual)

> **Versión:** 2.0 | **Fecha:** 2026-08-02 | **Reemplaza a:** `Casos_de_Prueba_Slack_MCP_E2E.md` (v1.0, 2026-06-29 — stack retirado: Slack + OpenClaw + `opencode-mcp`)
>
> Este documento reemplaza por completo al anterior. Cada hecho aquí (nombres de tool, comandos, rutas, tiempos de espera) fue **verificado en vivo** contra el stack real corriendo en esta sesión — no es una adaptación especulativa. Fuentes primarias: `docs/Resultados_E2E_Mattermost_CodeAgent_2026-08-02.md` (toda la investigación que llevó a este stack) y lectura directa del código fuente real de `mattermost-mcp-bridge` (`inbound.js`, `hitl.js`, `router.js`, `server.js`) y de `orchestrator/workflows/base_workflow.py`.

---

## 0. Qué cambió respecto al documento anterior (léelo aunque ya conozcas el v1.0)

| Concepto | v1.0 (Slack, retirado) | v2.0 (Mattermost, actual) |
|---|---|---|
| Canal de mensajería | Slack (Socket Mode) | **Mattermost** (WebSocket API) |
| Gateway/bridge | `services/openclaw/` (OpenClaw) | `mattermost-mcp-bridge` (repo externo, corre en el **host**, no en Docker) |
| Bot | `@hermesAgente` | **`@hitlbridge`** |
| ¿Hay respuesta directa para "hola"/`/help`? | Sí — OpenClaw respondía sin invocar el Orchestrator | **No existe ningún atajo.** Todo mensaje que pase el filtro de mención (§2.3) va íntegro a `run_agent` — incluso "hola" tarda lo mismo que una tarea compleja |
| ¿Hay umbral de longitud (≤100 chars)? | Sí | **No existe.** Fue una particularidad de `services/openclaw/src/gateway.js`, que ya no está en el camino |
| Tool de escritura de código | `opencode_session_create` / `opencode_message_send` / `opencode_file_read` / `opencode_file_list` (bridge `opencode-mcp`, ~79 tools) | **`submit_coding_task` / `get_task_status` / `get_task_result` / `get_task_diff` / `cancel_task`** (repo externo `coding-agent`, contrato narrow) |
| Paths en los mensajes de prueba | Absolutos: `/workspace/archivo.py` | **Relativos a la raíz del repo:** `archivo.py` (Hallazgo #7 — un path absoluto escribe fuera del worktree git aislado y el archivo queda invisible para `get_task_diff`) |
| HITL (aprobar/rechazar) | No existía | **`/estado`, `/aprobar`, `/rechazar`** — slash commands reales, ya registrados en este Mattermost |
| Tiempo de respuesta | Inmediato para simple/corto; variable para OpenCode | **El bridge espera de forma síncrona hasta 5 minutos** (`RUN_AGENT_TIMEOUT_MS = 300_000`) antes de responder — no hay ningún acuse de recibo intermedio |
| Tool-calling del LLM delegado | N/A (no existía el patrón delegado) | Tool-calling **nativo** (OpenAI function-calling vía OpenRouter) — confirmado fiable para los roles `coder` y `researcher` esta sesión (Hallazgo #11) |

---

## 1. Arquitectura actual — mapa de rutas

```
Mensaje en Mattermost
  │
  ├─ DM a @hitlbridge         → SIEMPRE se procesa
  └─ Mensaje en un canal      → SOLO se procesa si @hitlbridge fue MENCIONADO
                                  (usa el campo `mentions` real de Mattermost,
                                   no un match de texto — invitar al bot al canal
                                   no basta, hay que @mencionarlo en cada mensaje
                                   salvo que sea DM)
        │
        ▼ mattermost-mcp-bridge (inbound.js, WebSocket "posted")
        │   Sin atajos: TODO mensaje que pase el filtro anterior sigue de largo.
        │   Se quita el "@hitlbridge " inicial del texto y se llama:
        │
        ▼ router.runAgent() → MCP tools/call run_agent
        │   { prompt: <texto>, platform_context: {platform:"mattermost", chat_id, user_display_name} }
        │   ⏱️ BLOQUEANTE hasta 300s — el bridge espera la respuesta completa
        │   antes de postear NADA de vuelta al canal.
        │
        ▼ Orchestrator (POST /mcp/, JSON-RPC 2.0)
        │
        ▼ supervisor_routing_node
        │   ¿rol="default" Y el texto matchea alguna palabra de _CODE_KEYWORDS?
        │   → SÍ: promueve a rol "coder" + skill_filter=["coding"]
        │   → NO: sigue como rol "default"
        │
        │   _CODE_KEYWORDS (matching por palabra completa, no substring):
        │   Inglés:  create, write, generate, implement, edit, fix, refactor,
        │            script, function, class, module, file, code, program,
        │            debug, error, bug, test, pytest, unittest
        │   Español: crea, crear, escribe, escribir, genera, generar,
        │            implementa, implementar, edita, editar, arregla, arreglar,
        │            refactoriza, archivo, codigo, código, funcion, función,
        │            clase, modulo, módulo, programa, depura, depurar,
        │            prueba, pruebas
        │
        ▼ execute_node (AGENT_EXECUTION_BACKEND=delegated)
        │   rol ∈ {coder, researcher, planner, writer} → delegado a agent-{rol}
        │   (contenedor Docker separado, mismo código agent-worker)
        │   cualquier otro rol → ejecuta localmente en el propio orchestrator
        │
        ▼ agent-{rol} — ReAct loop con tool-calling NATIVO (OpenRouter)
        │   rol=coder: tools MCP del coding-agent externo —
        │     1. submit_coding_task(spec) → {task_id}          [UNA sola vez]
        │     2. get_task_status(task_id) → poll repetido mientras "running"
        │     3. get_task_result(task_id) → solo cuando ya no es "running"
        │     4. get_task_diff(task_id)   → diff real del archivo escrito
        │   rol=researcher/planner/writer: tools locales (web_search_tool,
        │     datetime_tool, memory_*, etc.) — mismo tool-calling nativo
        │
        ▼ verify_node (Judger — modelo/pasada distinta al Doer)
        │
        ▼ Orchestrator devuelve el artifact → bridge formatea la respuesta
        │
        ▼ mattermost-mcp-bridge postea en el canal/DM de origen:
        "✅ Tarea iniciada — run_id: `<uuid>` (estado: <status>)
         <primeros 500 caracteres del output>
         Usa `/estado <run_id>` para consultar su avance."
```

---

## 2. Pre-flight: verificación del stack

### 2.1 Contenedores Docker

```bash
docker ps --format "{{.Names}}\t{{.Status}}" | grep -E "orchestrator|agent-coder|agent-researcher|temporal|mattermost"
```

**Resultado esperado:**

| Container | Debe estar |
|---|---|
| `delfosti-router-orchestrator` | `Up (healthy)` |
| `delfosti-router-agent-coder` | `Up (healthy)` |
| `delfosti-router-agent-researcher` | `Up (healthy)` |
| `delfosti-router-temporal` | `Up (healthy)` |
| `delfosti-router-temporal-worker` | `Up` |
| `mattermost-preview` | `Up` |

> ⚠️ **`agent-planner` y `agent-writer` NO fueron verificados en esta sesión** (no se levantaron). Si vas a probar los roles `planner`/`writer`, primero: `docker compose up -d agent-planner agent-writer`.

> 🛑 **`mattermost-preview` NO tiene ningún volumen persistente** — es la imagen oficial de demo efímera. Si lo reinicias (`docker restart`/`docker compose down` sin `-v` no ayuda; cualquier recreación del contenedor) se pierde **todo**: el equipo, el canal, el bot `hitlbridge`, la cuenta `bridgeadmin` y el historial de mensajes. No lo reinicies salvo que estés dispuesto a recrear todo el setup desde cero.

### 2.2 El bridge — proceso del HOST, no un contenedor Docker

`mattermost-mcp-bridge` corre como proceso Node.js directamente en tu máquina (no en Docker):

```bash
# Windows (PowerShell) — busca el proceso escuchando en el puerto del bridge
netstat -ano | findstr :8085
# Debe mostrar una línea "LISTENING" con un PID

# Si NO está corriendo, arráncalo (en la carpeta del repo del bridge):
cd path/a/delfosti-bridge-channel-hitl-e2e-platform-team-collaboration/mattermost-mcp-bridge
npm start
```

```bash
curl -s http://localhost:8085/health
# → {"status":"ok"}
```

### 2.3 Health checks del resto del stack

```bash
# Orchestrator
curl -s http://localhost:8000/health | python -m json.tool
# → {"status":"ok","provider":"openrouter","model":"z-ai/glm-5.2","mcp_enabled":true}

# MCP Client del Orchestrator — ya NO debe aparecer "opencode" (retirado 2026-08-02)
curl -s http://localhost:8000/api/mcp/health | python -m json.tool
# → "coding-agent": {"status":"healthy","tools_count":5,...} — el único servidor MCP activo

# Coding-agent (repo externo, contenedor separado)
curl -s http://127.0.0.1:4100/health 2>&1 || echo "revisar puerto/proyecto docker-compose del coding-agent"

# Mattermost
curl -s http://localhost:8065/api/v4/system/ping
# → {"status":"OK",...}
```

### 2.4 Slash commands registrados

Ya están dados de alta en este Mattermost (no hace falta configurarlos de nuevo):

```
/estado <run_id>            → http://host.docker.internal:8085/slash/estado
/aprobar <run_id>            → http://host.docker.internal:8085/slash/aprobar
/rechazar <run_id> [feedback] → http://host.docker.internal:8085/slash/rechazar
```

---

## 3. Cómo entrar a Mattermost y probar tú mismo

### 3.1 Acceso

1. Abre **http://localhost:8065** en tu navegador.
2. Inicia sesión con:
   - **Email:** `admin@bridge.local`
   - **Usuario:** `bridgeadmin`
   - **Password:** `Delfosti#2026Test!`
3. Ve al equipo **"HITL E2E"** (`hitl-e2e`) → canal **"HITL E2E Tests"** (`hitl-e2e-tests`). El bot `@hitlbridge` ya está invitado ahí.

> **Nota:** esta es la única cuenta humana configurada en esta instancia de prueba — es normal y esperado usarla tú mismo para escribir los mensajes de prueba. El bot solo ignora sus **propios** posts, no los tuyos, así que no hay conflicto.

### 3.2 Cómo escribir un mensaje que el bot SÍ procese

- **Opción A — mención en el canal "HITL E2E Tests":** escribe `@hitlbridge <tu mensaje>` y confirma que Mattermost autocompletó la mención (debe quedar resaltada/con color, no texto plano) — si no se resalta, el campo `mentions` del evento no incluirá al bot y el mensaje se ignorará en silencio.
- **Opción B — mensaje directo (DM) a `@hitlbridge`:** abre un DM con el bot (buscar `hitlbridge` en "Enviar mensaje directo") y escribe el mensaje **sin necesidad de mencionarlo** — todo DM se procesa siempre.

### 3.3 ⚠️ Qué esperar después de enviar el mensaje (léelo antes de probar cualquier caso)

**No hay ningún acuse de recibo inmediato.** A diferencia de un chatbot típico, el bridge llama a `run_agent` de forma **síncrona** y espera hasta **5 minutos** antes de postear cualquier respuesta. Esto aplica a **todo** mensaje — incluso "hola" tarda lo mismo que una tarea de código real, porque no existe ningún atajo de respuesta rápida en este stack (a diferencia del v1.0 con Slack/OpenClaw).

Ver §5 para tiempos de espera típicos por tipo de caso y cómo monitorear el progreso mientras esperas.

---

## 4. Niveles de prueba

### Nivel 1 — Verificación de ruteo (mención vs DM)

No hay "patrón simple" que responda distinto — este nivel solo confirma que el filtro de mención/DM funciona.

**Caso 1.1 — Mensaje en el canal SIN mencionar al bot**
```
hola a todos, alguien ha probado esto?
```
**Resultado esperado:** el bot **no responde nada** (no pasa el filtro de mención) y el Orchestrator nunca recibe la llamada.

**Verificación:**
```bash
curl -s http://localhost:8000/api/agent/runs | python -c "import sys,json; print(len(json.load(sys.stdin)))"
# El conteo de runs no debe aumentar tras enviar este mensaje
```

**Caso 1.2 — Mención en el canal**
```
@hitlbridge hola, ¿cómo estás?
```
**Resultado esperado:** SÍ se procesa — tras esperar (§5), el bot responde con `run_id`, estado y un breve texto conversacional (rol `default`, sin promoción a `coder`, ya que "hola" no matchea `_CODE_KEYWORDS`).

**Caso 1.3 — DM directo (sin mención)**
```
(en el DM con @hitlbridge) ¿qué puedes hacer por mí?
```
**Resultado esperado:** se procesa igual que 1.2 — los DMs no necesitan mención.

---

### Nivel 2 — Roles sin código (default / researcher)

Mensajes que **no** matchean ninguna palabra de `_CODE_KEYWORDS` — el rol permanece `default` (o el que se pida explícitamente vía API, ver §4-nota).

**Caso 2.1 — Consulta conceptual**
```
@hitlbridge explícame las ventajas y desventajas principales de una arquitectura de microservicios versus una monolítica para un equipo pequeño de 3 ingenieros
```
**Respuesta esperada:** explicación conceptual coherente, sin ninguna herramienta de código involucrada.

**Caso 2.2 — Investigación con búsqueda web (confirma tool-calling nativo en un rol no-coder)**
```
@hitlbridge investiga y dime cuál es la fecha actual y el clima típico de Lima, Perú en agosto, usando tus herramientas de búsqueda si es necesario
```
**Respuesta esperada:** respuesta bien estructurada citando fuentes reales (`web_search_tool` invocada vía tool-calling nativo — confirmado funcionando esta sesión, incluso corrigiendo por sí mismo un dato erróneo de `datetime_tool`).

> **Nota — probar el rol `researcher` explícitamente:** el bridge siempre llama `run_agent` sin especificar `role` (queda en `default`), pero el texto en español/inglés puede o no disparar la promoción a `coder`. Para forzar `researcher` sin pasar por Mattermost, se puede llamar directamente:
> ```bash
> curl -sN -X POST http://localhost:8000/mcp/ \
>   -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
>   -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"run_agent","arguments":{"prompt":"<texto>","role":"researcher"}},"id":1}'
> ```

**Verificación:**
```bash
docker logs delfosti-router-orchestrator --tail 30 | grep -iE "supervisor_routing_node|routing"
# NO debe mostrar "promoted default→coder" para estos casos
```

---

### Nivel 3 — Coder auto-promovido (código en la respuesta de texto, sin crear archivos)

Mensajes que **sí** matchean `_CODE_KEYWORDS` pero **no** piden explícitamente crear/escribir un archivo — el LLM puede resolverlo generando el código directamente en su respuesta, sin necesitar `submit_coding_task`.

**Caso 3.1 — Generar un script en la respuesta**
```
@hitlbridge muéstrame un ejemplo de script en python que lea un csv con columnas de precios, calcule totales y promedios por categoría, y genere un resumen formateado
```
> Keyword detectado: `script` (matchea `_CODE_KEYWORDS` — ver la lista completa en §1). Rol promovido: `coder`.

**Respuesta esperada:** el LLM genera el script Python completo directamente en el texto de su respuesta (rol promovido a `coder`, pero sin invocar `submit_coding_task` porque el mensaje no pide crear ni guardar un archivo físico — solo "muéstrame").

**Verificación:**
```bash
docker logs delfosti-router-agent-coder --tail 30 | grep -iE "submit_coding_task"
# Debe estar VACÍO para este caso — no se creó ninguna tarea real de código
```

---

### Nivel 4 — Cadena completa: creación real de archivos vía el coding-agent

Estos casos **sí** piden crear/escribir un archivo físico — disparan `submit_coding_task` → el coding-agent externo → `get_task_status`(poll) → `get_task_result` → `get_task_diff`.

> ⚠️⚠️ **REGLA OBLIGATORIA (Hallazgo #7): usa SIEMPRE una ruta relativa a la raíz del repositorio, NUNCA una ruta absoluta como `/workspace/...`.** Un path absoluto escribe fuera del worktree git aislado del coding-agent — el archivo se crea de verdad pero queda invisible para `get_task_diff`, y la tarea termina en `verified:false` de forma silenciosa.

**Caso 4.1 — Crear un archivo Python simple (el caso base, confirmado exitoso 2/2 veces esta sesión)**
```
@hitlbridge crea un archivo Python llamado calculadora_impuestos.py en la raiz del repositorio que implemente la funcion calcular_impuesto(monto, porcentaje) retornando el monto multiplicado por el porcentaje dividido 100
```

**Respuesta esperada** (tras esperar, ver §5): mensaje con `run_id`, estado `verified`/`passed`, y un resumen citando el diff real, por ejemplo:
```
✅ Tarea iniciada — run_id: `<uuid>` (estado: passed)

El archivo fue creado y verificado correctamente...
def calcular_impuesto(monto, porcentaje):
    return monto * porcentaje / 100
...
Usa `/estado <run_id>` para consultar su avance.
```

**Caso 4.2 — Crear un archivo con manejo de errores**
```
@hitlbridge crea un archivo Python llamado validador_email.py en la raiz del repositorio que implemente la funcion es_email_valido(direccion) que use una expresion regular para validar el formato y retorne True o False
```

**Caso 4.3 — Leer/analizar un archivo ya creado (requiere haber corrido 4.1 o 4.2 antes)**
```
@hitlbridge revisa el archivo calculadora_impuestos.py que creaste antes y dime si maneja bien el caso de un porcentaje negativo
```
> Este caso depende de que el coding-agent tenga memoria de contexto del repo (paso 2 "Review Existing Context" de su flujo interno) — puede o no encontrar el archivo según el estado del `workspace-repo/` del coding-agent en ese momento.

**Verificación exhaustiva (requiere el `run_id` de la respuesta del bot):**
```bash
RUN_ID="<pegar el run_id de la respuesta de Mattermost>"

# Ver el resultado completo, incluyendo verified/attempts
curl -s http://localhost:8000/api/agent/runs/$RUN_ID | python -m json.tool

# Ver la secuencia EXACTA de tools invocadas (debe ser: 1x submit_coding_task,
# N x get_task_status, 1x get_task_result, 1x get_task_diff — en ese orden)
curl -s http://localhost:8000/api/agent/runs/$RUN_ID/artifact | python -m json.tool

# Ver los logs del agente delegado en tiempo real mientras esperas
docker logs -f delfosti-router-agent-coder --since 2m
```

---

### Nivel 5 — Memoria persistente

**Caso 5.1 — Guardar preferencia**
```
@hitlbridge guarda en tu memoria permanente que mi stack tecnológico preferido para este proyecto es Python 3.12 con FastAPI y PostgreSQL, usando la clave stack_proyecto_delfosti
```

**Caso 5.2 — Recuperar y usar la memoria guardada**
```
@hitlbridge recupera de tu memoria la clave stack_proyecto_delfosti y basándote en eso escríbeme un ejemplo de endpoint de health check en FastAPI
```

**Verificación:**
```bash
curl -s http://localhost:8000/api/memory/stack_proyecto_delfosti | python -m json.tool
```

---

### Nivel 6 — E2E completo (demo arquitectónico)

**Caso 6.1 — Pipeline con dos archivos en un solo mensaje**
```
@hitlbridge necesito que crees dos archivos en la raiz del repositorio: primero validaciones.py con una funcion validar_positivo(numero) que retorne True si el numero es mayor a cero, y luego formato.py con una funcion formatear_moneda(monto) que retorne el monto con dos decimales y el simbolo S/
```
> Tarea más larga — espera un rango mayor (ver §5, "coding-agent multi-archivo").

**Verificación:** igual que Nivel 4, más:
```bash
# Confirmar que AMBOS archivos aparecen en el diff
curl -s http://localhost:8000/api/agent/runs/$RUN_ID/artifact | python -c "
import sys, json
d = json.load(sys.stdin)
print(d['completed_steps'])
"
```

---

### Nivel 7 — HITL: `/estado`, `/aprobar`, `/rechazar`

Estos comandos son **instantáneos** (no pasan por `run_agent`, responden en segundos) y son **ephemeral** (solo tú ves la respuesta, no el resto del canal).

**Caso 7.1 — Consultar estado de un run**
```
/estado <run_id>
```
**Respuesta esperada:**
```
Run `<run_id>` — estado: passed (verificado)
Tarea: crea un archivo Python llamado...
<primeros 500 caracteres del output>

Intentos: 1 · Pasos: 17
```

**Caso 7.2 — Aprobar (gap documentado, resultado esperado es un error controlado)**
```
/aprobar <run_id>
```
> ⚠️ **Gap arquitectónico conocido:** `run_agent` (el único camino que usa Mattermost) no soporta el argumento `checkpoint_at` — solo `POST /api/agent/run` vía REST directo puede dejar un run en estado `awaiting_approval`. **Ningún run creado desde Mattermost puede aprobarse realmente hoy.** Resultado esperado: `⚠️ solo 'awaiting_approval' puede aprobarse` (o similar) — esto es correcto, no un bug tuyo.

**Caso 7.3 — Rechazar (sí funciona siempre, vía REST directo)**
```
/rechazar <run_id> el resultado no cumple lo pedido
```
**Respuesta esperada:** `Run <run_id> rechazado. Feedback: el resultado no cumple lo pedido`

---

## 5. Tiempos de espera esperados — cuánto tardar y cómo monitorear mientras esperas

**Regla general: nunca hay respuesta antes de que termine el pipeline completo. El tope duro es 5 minutos (300s) — si no hay respuesta después de eso, algo falló silenciosamente (ver §7).**

| Caso | Tiempo típico observado esta sesión | Qué está pasando mientras esperas |
|---|---|---|
| Nivel 1 (mención/DM simple, ej. "hola") | ~10-40s | El rol `default` corre localmente en el orchestrator — rápido, sin tools MCP |
| Nivel 2 (researcher, con búsqueda web) | ~15-60s | 1-2 llamadas a `web_search_tool`/`datetime_tool` vía tool-calling nativo |
| Nivel 3 (coder, código en texto, sin archivo) | ~15-60s | El LLM genera el código directamente, sin tocar el coding-agent externo |
| Nivel 4 (coding-agent, 1 archivo simple) | **~90s** (confirmado con un mensaje real posteado en Mattermost, no solo una llamada equivalente) | `submit_coding_task` → el coding-agent corre sus 7 pasos internos (razonamiento + escritura + auto-corrección) → 10-20 polls de `get_task_status` desde el agente delegado |
| Nivel 6 (multi-archivo) | ~90-250s | Como Nivel 4 pero con más pasos/polls — puede acercarse al límite de 300s |
| Nivel 7 (`/estado`/`/aprobar`/`/rechazar`) | **Instantáneo** (2-5s) | No pasa por `run_agent` — es una consulta directa |

### Cómo monitorear el progreso SIN esperar a ciegas

Mientras el mensaje está "en vuelo" (antes de que el bot responda en Mattermost), en una terminal aparte:

```bash
# Ver el run más reciente y su estado en tiempo real (repetir cada ~10s)
curl -s http://localhost:8000/api/agent/runs | python -c "
import sys, json
runs = json.load(sys.stdin)
r = runs[0]
print(f'run_id={r[\"run_id\"]}  status={r[\"status\"]}  role={r.get(\"role\")}')"

# Ver los pasos reales que el agente delegado va ejecutando (coder/researcher)
docker logs -f delfosti-router-agent-coder --since 1m
# o, si probaste un rol researcher/planner/writer:
docker logs -f delfosti-router-agent-researcher --since 1m
```

Si ves en el log la línea `MCP iteration limit reached (20 calls)` — significa que el agente estaba haciendo lo correcto (`submit_coding_task` una vez + `get_task_status` repetido) pero la tarea tardó más de 20 sondeos en terminar. No es un error del mensaje que escribiste — es una tarea que necesitó más tiempo del presupuestado. Ver §7.

---

## 6. Verificación post-test — logs y trazas

```bash
# 1. Confirmar que el bridge procesó el mensaje (si lo corriste tú en foreground)
#    Si el bridge corre en background sin log visible, usa el endpoint de runs como fuente de verdad.

# 2. Confirmar la promoción de rol y el rol final usado
docker logs delfosti-router-orchestrator --tail 40 | grep -iE "promoted|routing|supervisor_routing_node"

# 3. Ver la lista de runs recientes con su estado
curl -s http://localhost:8000/api/agent/runs | python -c "
import sys, json
runs = json.load(sys.stdin)
for r in runs[:10]:
    print(f'{r[\"run_id\"]:<38} {r[\"status\"]:<10} {r.get(\"role\",\"?\"):<12} verified={r.get(\"verified\")}')"

# 4. Ver el artifact estructurado de un run (secuencia exacta de tools, output completo)
curl -s http://localhost:8000/api/agent/runs/<run_id>/artifact | python -m json.tool

# 5. Ver el diff real de un archivo creado (llamando directamente al coding-agent,
#    requiere el task_id interno — normalmente basta con leer el resumen que ya
#    trae el output del paso 4, que cita el diff)
```

---

## 7. Solución de problemas

### El bot no responde en absoluto (ni siquiera tras 5 minutos)

```bash
# ¿El bridge sigue corriendo?
netstat -ano | findstr :8085   # debe haber una línea LISTENING

# ¿El orchestrator recibió la llamada?
docker logs delfosti-router-orchestrator --tail 50 | grep -i "run_agent\|error"

# ¿El WebSocket del bridge sigue conectado a Mattermost?
# (si el bridge corre en foreground en tu terminal, revisa ahí directamente)
```

### El bot respondió "⚠️ No se pudo iniciar la tarea: This operation was aborted"

El bridge esperó 5 minutos y el orchestrator no respondió a tiempo. Verifica que `orchestrator`, `agent-coder` (o el rol que corresponda) y `coding-agent` estén healthy (§2.1-2.3).

### Mensaje "no se procesó" — no aparece ningún run nuevo

Revisa que:
1. Si es un mensaje de canal (no DM), la mención `@hitlbridge` se haya autocompletado (resaltada), no texto plano.
2. El bot esté efectivamente invitado al canal.

### `[MCP iteration limit reached (20 calls)...]`

No es un bug del mensaje — la tarea (correctamente ejecutada: submit + poll repetido) tardó más de lo presupuestado. Opciones: reintentar el mismo mensaje (a veces converge más rápido), o simplificar el spec pedido.

### El archivo se creó pero `verified:false` / diff vacío

Revisa que el mensaje haya pedido la ruta **relativa** (`archivo.py`, NO `/workspace/archivo.py`) — ver Hallazgo #7, §4.

### `/aprobar` siempre falla

Es el comportamiento esperado hoy — ver Nivel 7, Caso 7.2 (gap documentado: Mattermost nunca crea runs con `checkpoint_at`).

### No puedo iniciar sesión con `bridgeadmin`

Si la contraseña de este documento (`Delfosti#2026Test!`) no funciona, es posible que se haya modificado desde que se escribió este documento — contacta a quien administre este entorno de pruebas.

---

## 8. Criterios de éxito

| Nivel | Criterio | Señal de éxito |
|---|---|---|
| 1 | Filtro de mención/DM funciona | Mensaje sin mención en canal → 0 runs nuevos; con mención/DM → 1 run nuevo |
| 2 | Rol permanece `default`, sin código | Logs sin "promoted default→coder"; respuesta conceptual coherente |
| 3 | Promoción a `coder`, sin `submit_coding_task` | Logs con "promoted default→coder"; `agent-coder` logs sin `submit_coding_task` |
| 4 | Archivo real creado y verificado | `completed_steps`: `submit_coding_task` (1x) → `get_task_status` (Nx) → `get_task_result` → `get_task_diff`; `verified:true` |
| 5 | Memoria persistida y recuperable | `GET /api/memory/<clave>` devuelve el valor guardado |
| 6 | Múltiples archivos en un solo run | `completed_steps` muestra el ciclo completo; diff incluye ambos archivos |
| 7 | Slash commands responden ephemeral | `/estado` muestra el estado real; `/rechazar` confirma con el feedback dado |

---

## 9. Referencia rápida — mensajes para copiar y pegar en Mattermost

```
# NIVEL 1 — Solo ruteo (mención requerida en canal, no en DM)
@hitlbridge hola, ¿cómo estás?

# NIVEL 2 — Sin código, con búsqueda web
@hitlbridge investiga y dime cuál es la fecha actual y el clima típico de Lima, Perú en agosto

# NIVEL 3 — Coder promovido, código en texto (sin crear archivo)
@hitlbridge crea el código de una función en python que lea un csv con columnas de precios y calcule totales por categoría

# NIVEL 4 — Coding-agent real, un archivo (paths SIEMPRE relativos)
@hitlbridge crea un archivo Python llamado calculadora_impuestos.py en la raiz del repositorio que implemente la funcion calcular_impuesto(monto, porcentaje) retornando el monto multiplicado por el porcentaje dividido 100

# NIVEL 5 — Memoria
@hitlbridge guarda en tu memoria permanente que mi stack tecnológico preferido para este proyecto es Python 3.12 con FastAPI y PostgreSQL, usando la clave stack_proyecto_delfosti

# NIVEL 6 — Multi-archivo
@hitlbridge necesito que crees dos archivos en la raiz del repositorio: primero validaciones.py con una funcion validar_positivo(numero) que retorne True si el numero es mayor a cero, y luego formato.py con una funcion formatear_moneda(monto) que retorne el monto con dos decimales y el simbolo S/

# NIVEL 7 — HITL (usar el run_id de cualquier respuesta anterior)
/estado <run_id>
/rechazar <run_id> el resultado no cumple lo pedido
```

---

*Documento generado el 2026-08-02, verificado en vivo contra el stack Mattermost + Orchestrator + coding-agent real de esta sesión. Reemplaza íntegramente a `Casos_de_Prueba_Slack_MCP_E2E.md` (v1.0, 2026-06-29). Fuente de verdad de los hallazgos citados: `Resultados_E2E_Mattermost_CodeAgent_2026-08-02.md`.*
