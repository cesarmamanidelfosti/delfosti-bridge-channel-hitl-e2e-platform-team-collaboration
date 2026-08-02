# Casos de Prueba E2E — Slack → OpenClaw → Orchestrator → OpenCode
# Validación de la Arquitectura Multi-Agente Jerárquica basada en MCP

> **Versión:** 1.0 | **Fecha:** 2026-06-29 | **Branch:** `feature/hierarchical-multi-agent-architecture-based-mcp-orchestrator`
>
> Este documento contiene los casos de prueba para validar el flujo completo de la arquitectura jerárquica MCP definida en `Hierarchical_Multi-Agent_Architecture_Central_Orchestrator_MCP_Based_v1.0.md` e implementada según `Implementacion_Arquitectura_MCP_Jerarquica_v1.0.md`. Cada caso especifica el mensaje exacto a escribir en Slack, la ruta esperada por cada capa y los comandos de verificación post-envío.

---

## Índice

1. [Pre-flight: Verificación del Stack](#1-pre-flight-verificación-del-stack)
2. [Mapa de Rutas — Decisión por Capa](#2-mapa-de-rutas--decisión-por-capa)
3. [Nivel 1 — Gateway OpenClaw (respuesta directa)](#3-nivel-1--gateway-openclaw-respuesta-directa)
4. [Nivel 2 — Orchestrator: Roles General / Researcher / Planner](#4-nivel-2--orchestrator-roles-general--researcher--planner)
5. [Nivel 3 — Orchestrator + Coder (auto-promovido)](#5-nivel-3--orchestrator--coder-auto-promovido)
6. [Nivel 4 — Cadena Completa: Orchestrator → OpenCode MCP](#6-nivel-4--cadena-completa-orchestrator--opencode-mcp)
7. [Nivel 5 — Memoria Persistente via Slack](#7-nivel-5--memoria-persistente-via-slack)
8. [Nivel 6 — Flujo E2E Completo (Demo Arquitectónico)](#8-nivel-6--flujo-e2e-completo-demo-arquitectónico)
9. [Verificación Post-Test: Logs y Trazas](#9-verificación-post-test-logs-y-trazas)
10. [Criterios de Éxito](#10-criterios-de-éxito)
11. [Solución de Problemas](#11-solución-de-problemas)

---

## 1. Pre-flight: Verificación del Stack

Antes de ejecutar cualquier caso de prueba, verificar que todos los servicios están activos y saludables.

### 1.1 Estado de contenedores

```bash
docker compose --profile opencode --profile proxy --profile gateway ps
```

**Resultado esperado:**

| Container | Status |
|---|---|
| `delfosti-router-orchestrator` | `Up (healthy)` |
| `delfosti-router-opencode` | `Up (healthy)` |
| `delfosti-router-claude-router` | `Up (healthy)` |
| `delfosti-router-openclaw` | `Up (healthy)` |
| `delfosti-router-postgres` | `Up (healthy)` |
| `delfosti-router-redis` | `Up (healthy)` |

### 1.2 Health checks individuales

```bash
# Orchestrator — debe devolver mcp_enabled: true
curl -s http://localhost:8000/health | python -m json.tool

# OpenCode MCP Bridge — debe devolver "ok"
curl -s http://localhost:4097/health

# OpenClaw Gateway
curl -s http://localhost:3002/health

# Claude Code Router
curl -s http://localhost:3456/ 2>&1 | head -3
```

### 1.3 MCP Server — listar tools disponibles

```bash
curl -s -X POST http://localhost:8000/mcp/ \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}' | python -m json.tool
```

**Resultado esperado:** 7 tools: `run_agent`, `get_memory`, `store_memory`, `list_skills`, `get_workflow_status`, `approve_workflow`, `send_message_to_user`.

### 1.4 MCP Client — estado de OpenCode

```bash
curl -s http://localhost:8000/api/mcp/health | python -m json.tool
```

**Resultado esperado:**
```json
{
  "overall": "healthy",
  "servers": {
    "opencode": {
      "status": "healthy",
      "tools_count": 5,
      "transport": "streamable_http",
      "url": "http://opencode-mcp:4097/mcp"
    }
  }
}
```

### 1.5 Verificar conexión Slack

```bash
docker logs delfosti-router-openclaw --tail 5
```

**Resultado esperado:** `[openclaw] Slack Socket Mode gateway started ✓` y `Now connected to Slack`.

---

## 2. Mapa de Rutas — Decisión por Capa

El siguiente árbol muestra cómo se procesa cada mensaje antes de llegar al LLM:

```
Mensaje Slack (@hermesAgente <texto>)
    │
    ▼ OpenClaw — gateway.js
    │
    ├─ ¿Coincide con patrón simple? (hola, hi, /start, /help, /status)
    │   └─ SÍ → Responde directamente: "¡Hola! Estoy listo..." [NIVEL 1a]
    │
    ├─ ¿Longitud ≤ 100 chars? (sin contar la mención @hermesAgente)
    │   └─ SÍ → Pide más detalle: "Para tareas complejas..." [NIVEL 1b]
    │
    └─ Longitud > 100 chars → POST /mcp/ run_agent(role="supervisor")
        │
        ▼ Orchestrator — supervisor_routing_node
        │
        ├─ ¿Rol = "default" Y keywords de código? (script, create, write, file, etc.)
        │   └─ SÍ → Promueve rol a "coder" + skill_filter=["coding"] [NIVEL 3]
        │
        └─ Rol pasa sin cambios → execute_node con rol original [NIVEL 2]
            │
            ▼ execute_node (ReAct + LatencyGuard 120s / 5 iter MCP)
            │
            ├─ Tools locales: web_search_tool, code_runner_tool, file_read_tool/file_write_tool, github_tool, weather_tool...
            │
            └─ Tools MCP (si MCP_OPENCODE_ENABLED=true, nombres reales del bridge opencode-mcp v1.11.0):
                ├─ opencode_session_create ─┐
                ├─ opencode_message_send /  │ → HTTP → opencode-mcp:4097/mcp
                │   opencode_ask            │    → opencode serve :4096
                ├─ opencode_file_read       │
                ├─ opencode_file_list       │
                └─ opencode_find_file/text/symbol┘ [NIVEL 4]
```

---

## 3. Nivel 1 — Gateway OpenClaw (respuesta directa)

Estos mensajes **nunca llegan al Orchestrator**. OpenClaw los procesa internamente.

### Caso 1.1 — Saludo simple (patrón `^hola$`)

**Escribir en Slack:**
```
@hermesAgente hola
```

**Ruta esperada:**
```
Slack → OpenClaw [SIMPLE PATTERN] → Respuesta directa
```

**Respuesta esperada:**
```
¡Hola! Estoy listo para ayudarte. ¿En qué puedo colaborar? 🤖
```

**Verificación:**
```bash
docker logs delfosti-router-openclaw --tail 5 | grep -E "app_mention|DM"
# NO debe aparecer ninguna llamada a run_agent en logs del orchestrator
docker logs delfosti-router-orchestrator --tail 3 | grep "run_agent"
# → vacío (el orchestrator no fue invocado)
```

---

### Caso 1.2 — Comandos de control (`/help`, `/status`, `/start`)

**Escribir en Slack:**
```
@hermesAgente /help
```
```
@hermesAgente /status
```
```
@hermesAgente /start
```

**Respuesta esperada:** `¡Hola! Estoy listo para ayudarte. ¿En qué puedo colaborar? 🤖`

---

### Caso 1.3 — Mensaje corto por debajo del umbral (≤ 100 chars)

**Escribir en Slack:**
```
@hermesAgente qué puedes hacer?
```
```
@hermesAgente necesito ayuda con Python
```
```
@hermesAgente analiza mis ventas
```

> Estos mensajes tienen menos de 100 caracteres y no coinciden con patrones simples.

**Ruta esperada:**
```
Slack → OpenClaw [BELOW THRESHOLD ≤100 chars] → Pide más detalle
```

**Respuesta esperada:**
```
Recibido. Para tareas complejas escribe con más detalle (al menos 100 caracteres). 💬
```

**Verificación:**
```bash
# El orchestrator no debe registrar ninguna llamada
docker logs delfosti-router-orchestrator --tail 3 | grep -i "run_agent\|execute_node"
# → vacío
```

---

## 4. Nivel 2 — Orchestrator: Roles General / Researcher / Planner

Mensajes de más de 100 caracteres **sin keywords de código**. El `supervisor_routing_node` no promueve el rol — el Orchestrator ejecuta como `supervisor`/`default`.

### Caso 2.1 — Consulta conceptual de arquitectura de software

**Escribir en Slack:**
```
@hermesAgente Explícame detalladamente cuáles son las ventajas y desventajas principales de usar una arquitectura de microservicios versus una arquitectura monolítica para una startup con equipo pequeño de 3 ingenieros
```

> Caracteres: ~185. Sin keywords de código. Rol: `supervisor` (sin promoción).

**Ruta esperada:**
```
Slack → OpenClaw [>100 chars] → POST /mcp/ run_agent(role="supervisor")
→ supervisor_routing_node: sin keywords de código → pasa como supervisor
→ execute_node: ReAct con tools locales (sin MCP opencode)
→ verify_node: sensores + LLM-as-judge
→ Respuesta con análisis comparativo
```

**Respuesta esperada:** Respuesta estructurada comparando microservicios vs monolítico con pros/cons y recomendación para startup pequeña.

**Verificación:**
```bash
# Verificar que el orchestrator procesó la petición
docker logs delfosti-router-orchestrator --tail 20 | grep -E "run_agent|supervisor|execute_node|verify_node"

# Verificar en la API el último run
curl -s http://localhost:8000/api/agent/runs | python -m json.tool | head -30
```

---

### Caso 2.2 — Investigación técnica (rol researcher)

**Escribir en Slack:**
```
@hermesAgente Investiga y explícame en detalle qué es el protocolo MCP (Model Context Protocol) de Anthropic, cómo funciona su transporte Streamable HTTP, qué tipos de primitivos expone (tools, resources, prompts) y por qué se está convirtiendo en el estándar de la industria para conectar agentes de IA
```

> Caracteres: ~315. Rol: `supervisor` sin promoción (sin keywords de código directo).

**Ruta esperada:**
```
Slack → OpenClaw → run_agent(role="supervisor")
→ supervisor_routing_node: pasa sin cambios
→ execute_node: puede usar tool web_search para investigar
→ verify_node → respuesta
```

**Respuesta esperada:** Explicación técnica completa del protocolo MCP, sus transportes, primitivos y casos de uso.

**Verificación:**
```bash
# Verificar que se usó la tool de búsqueda web
docker logs delfosti-router-orchestrator --tail 30 | grep -i "web_search\|tool_name"

# Ver el artifact del último run
LAST_RUN=$(curl -s http://localhost:8000/api/agent/runs | python -c "import sys,json; runs=json.load(sys.stdin); print(runs[0]['run_id'] if runs else '')")
echo "Last run ID: $LAST_RUN"
curl -s http://localhost:8000/api/agent/runs/$LAST_RUN | python -m json.tool
```

---

### Caso 2.3 — Consulta de memoria del sistema

**Escribir en Slack:**
```
@hermesAgente Tengo una pregunta sobre cómo funciona internamente este sistema de agentes: ¿cuáles son los skills disponibles en el orchestrator? Dame la lista completa con sus categorías y una descripción breve de qué hace cada uno
```

> Caracteres: ~220. El Orchestrator usará la tool `list_skills` interna.

**Respuesta esperada:** Lista estructurada de los 24+ skills disponibles organizados por categoría (coding, research, productivity, writing, finance, health).

---

## 5. Nivel 3 — Orchestrator + Coder (auto-promovido)

Mensajes de más de 100 caracteres **con keywords de código** (`script`, `create`, `write`, `generate`, `implement`, `file`, `code`, `function`, `class`, `debug`, `test`, etc.). El `supervisor_routing_node` promueve automáticamente el rol a `coder` y activa el skill `coding`.

### Caso 3.1 — Generación de script Python (el caso base del README)

**Escribir en Slack:**
```
@hermesAgente muestrame un ejemplo de script con python que lea un csv con columnas de precios, procese esa información calculando totales, promedios y valores máximos por categoría de producto, y genere un texto formateado con el resumen estadístico completo
```

> Caracteres: ~230. Keywords detectados: `script`, `python`. Rol promovido: `coder`.

**Ruta esperada:**
```
Slack → OpenClaw [>100 chars] → run_agent(role="supervisor")
→ supervisor_routing_node: keywords ["script"] → promueve default→coder, skill_filter=["coding"]
→ execute_node: role=coder, tools locales + MCP opencode disponibles
→ LLM genera script Python directamente en su respuesta (sin necesitar las tools MCP de OpenCode)
→ verify_node: AST parse, unsafe patterns check, governance
→ Respuesta con script Python completo
```

**Respuesta esperada:** Script Python completo con `csv.DictReader`, cálculo de estadísticas y salida formateada.

**Verificación:**
```bash
# Verificar la promoción de rol en logs
docker logs delfosti-router-orchestrator --tail 20 | grep -E "coder|routing|skill_filter"
# Debe mostrar: "supervisor_routing_node: promoted default→coder"

# Verificar sensores computacionales
docker logs delfosti-router-orchestrator --tail 30 | grep -E "sensor|governance|verified"
```

---

### Caso 3.2 — Generación de clase Python con patrones de diseño

**Escribir en Slack:**
```
@hermesAgente genera una clase Python llamada ConectorRedis que implemente el patrón Singleton para gestionar conexiones a Redis, con métodos para set, get, delete y un health_check. Incluye type hints, manejo de excepciones y documentación en español
```

> Caracteres: ~260. Keywords: `generate`, `class`, `python`. Rol promovido: `coder`.

**Respuesta esperada:** Clase Python completa con patrón Singleton, manejo de errores y type hints.

---

### Caso 3.3 — Debugging de código con análisis de error

**Escribir en Slack:**
```
@hermesAgente tengo este bug en mi código Python: cuando intento hacer un JOIN entre dos DataFrames de pandas usando merge(), obtengo un ValueError: 'You are trying to merge on object and int64 columns'. Explícame por qué ocurre este error específico y dame el código corregido con la solución adecuada
```

> Caracteres: ~305. Keywords: `bug`, `code`, `python`. Rol promovido: `coder`.

**Respuesta esperada:** Explicación del error de tipos en pandas merge + código corregido con `.astype()`.

---

### Caso 3.4 — Test unitario de código (sensors de governance activos)

**Escribir en Slack:**
```
@hermesAgente escribe tests unitarios con pytest para una función llamada calcular_descuento(precio, porcentaje) que calcula el precio final después de aplicar un descuento. Incluye casos borde: precio cero, porcentaje 100%, descuento mayor al precio, y valores negativos. Usa fixtures y parametrize
```

> Caracteres: ~290. Keywords: `write`, `test`, `pytest`. Rol promovido: `coder`.

> **Nota sobre sensores:** el `verify_node` ejecuta `sensors_pass(output)` + `run_governance()` sobre los bloques de código generados. Los tests con `assert` pasarán los sensores. Si el código usa `eval()`, `exec()`, o `subprocess(shell=True)`, los sensores lo bloquearán.

**Respuesta esperada:** Suite de tests con `@pytest.mark.parametrize`, fixtures y casos edge.

**Verificación de sensores:**
```bash
# Ver si los sensores computacionales pasaron
docker logs delfosti-router-orchestrator --tail 40 | grep -E "sensor|governance|verified|blocked"
# Si aparece "Computational sensors blocked output" → el LLM generó código inseguro
```

---

## 6. Nivel 4 — Cadena Completa: Orchestrator → OpenCode MCP

Estos casos van **más allá de generar código en el texto de respuesta**. Instruyen al Orchestrator a **crear archivos físicos en `/workspace`** usando los tools MCP reales de OpenCode: `opencode_session_create`, `opencode_message_send`/`opencode_ask`, `opencode_file_read`, `opencode_file_list` (nombres confirmados desde el bridge `opencode-mcp v1.11.0` — no existe una tool `edit_file` directa; la escritura ocurre dentro de una sesión, delegada al agente interno de OpenCode).

Para que el LLM invoque OpenCode, el prompt debe pedir explícitamente **crear o escribir un archivo en `/workspace`**.

### Caso 4.1 — Crear archivo Python en /workspace (MCP opencode_session_create + opencode_message_send)

**Escribir en Slack:**
```
@hermesAgente crea un archivo Python en /workspace llamado analizador_csv.py que implemente una función procesar_ventas(ruta_csv) que lea un CSV con columnas producto, precio, cantidad y categoria, calcule totales por categoría y guarde el reporte en /workspace/reporte_ventas.txt. El archivo debe ser ejecutable directamente con python analizador_csv.py
```

> Caracteres: ~365. Keywords: `create`, `file`, `python`. Rol: `coder`. **OpenCode esperado.**

**Ruta esperada:**
```
Slack → OpenClaw → run_agent(role="supervisor")
→ supervisor_routing_node: keywords ["create", "file"] → coder
→ execute_node: LLM decide usar
   1. opencode_session_create(title="...")
   2. opencode_message_send(session_id=..., message="crea /workspace/analizador_csv.py con...")
   → MCPClientRegistry.get_tools() → opencode-mcp:4097/mcp [streamable_http]
   → opencode serve :4096 ejecuta la instrucción dentro de la sesión
   → archivo creado en /workspace/analizador_csv.py ✓
→ verify_node: sensors + governance + judger
→ OpenClaw → respuesta en Slack con confirmación + path del archivo
```

**Respuesta esperada:** Confirmación de que el archivo fue creado en `/workspace/analizador_csv.py` con descripción del código.

**Verificación crítica:**
```bash
# 1. Verificar que el orchestrator invocó OpenCode via MCP
docker logs delfosti-router-orchestrator --tail 50 | grep -E "opencode_session_create|opencode_message_send|MCP tools used|mcp_tools_used"
# Debe mostrar: "execute_node: MCP tools used (2 calls): ['opencode_session_create', 'opencode_message_send']"

# 2. Verificar que el archivo existe en el workspace
ls -la workspace/
# Debe aparecer analizador_csv.py o en un subdirectorio con run_id

# 3. Ver el contenido del archivo generado
cat workspace/analizador_csv.py  # o ajustar el path con el run_id

# 4. Ver los logs de OpenCode
docker logs delfosti-router-opencode --tail 20

# 5. Verificar trazas MCP en Jaeger
# Abrir http://localhost:16686 → Service: delfosti-router-orchestrator → buscar spans "mcp.call.opencode"
```

---

### Caso 4.2 — Leer archivo existente en /workspace (opencode_file_read)

> **Prerrequisito:** ejecutar el Caso 4.1 primero para tener `analizador_csv.py` en `/workspace`.

**Escribir en Slack:**
```
@hermesAgente lee el archivo /workspace/analizador_csv.py que fue creado anteriormente, analiza su código y dime: qué mejoras de eficiencia puedes sugerirme, qué casos borde no maneja, y cómo añadir logging estructurado con la librería estándar de Python
```

> Caracteres: ~285. Keywords: `read`, `file`, `code`. Rol: `coder`. **OpenCode read esperado.**

**Ruta esperada:**
```
→ execute_node: LLM decide usar opencode_file_read(path="/workspace/analizador_csv.py")
   → Lee el archivo desde OpenCode → obtiene el contenido
   → LLM analiza el código y genera sugerencias
→ verify_node → respuesta
```

**Verificación:**
```bash
docker logs delfosti-router-orchestrator --tail 40 | grep -E "opencode_file_read|MCP tools used"
```

---

### Caso 4.3 — Proyecto multi-archivo en /workspace (opencode_session_create + opencode_message_send)

**Escribir en Slack:**
```
@hermesAgente crea un microservicio FastAPI completo en /workspace/api_precios/ con estos archivos: main.py con un endpoint GET /productos que devuelva lista de precios, models.py con un modelo Pydantic Producto(nombre, precio, categoria), y requirements.txt con las dependencias necesarias. Usa async endpoints y documentación OpenAPI automática
```

> Caracteres: ~395. Keywords: `create`, `file`, `fastapi`. Rol: `coder`. **Múltiples llamadas MCP esperadas.**

**Ruta esperada:**
```
→ execute_node: LLM puede usar:
   1. opencode_session_create → nueva sesión de trabajo para el proyecto
   2. opencode_message_send(session_id=..., message="crea main.py con...")
   3. opencode_message_send(session_id=..., message="crea models.py con...")
   4. opencode_message_send(session_id=..., message="crea requirements.txt con...")
```

**Verificación:**
```bash
# Ver cuántas llamadas MCP se hicieron (máx 5 por LatencyGuard)
docker logs delfosti-router-orchestrator --tail 60 | grep -E "MCP tools used|opencode_"

# Ver los archivos creados
ls -la workspace/api_precios/ 2>/dev/null || find workspace/ -name "*.py" -newer workspace/ 2>/dev/null
```

---

### Caso 4.4 — Listar archivos del workspace (opencode_file_list)

**Escribir en Slack:**
```
@hermesAgente lista todos los archivos Python que existen en el directorio /workspace, muéstrame su estructura de directorios y dame un resumen de qué hace cada archivo basándote en sus nombres y estructura
```

> Keywords: `list`, `file`, `python`. **OpenCode file_list esperado.**

**Verificación:**
```bash
docker logs delfosti-router-orchestrator --tail 30 | grep "opencode_file_list"
```

---

## 7. Nivel 5 — Memoria Persistente via Slack

Estos casos prueban las tools `store_memory` y `get_memory` del MCP Server del Orchestrator, accesibles desde Slack vía OpenClaw.

### Caso 5.1 — Guardar preferencia en memoria

**Escribir en Slack:**
```
@hermesAgente guarda en tu memoria permanente que mi stack tecnológico preferido para este proyecto es: Python 3.12 con FastAPI, PostgreSQL 16 con SQLAlchemy async, Redis para caché, y React 18 con TypeScript. Usa la clave 'stack_proyecto_delfosti' para que lo recuerdes en futuras conversaciones sin que yo tenga que repetirlo
```

> Caracteres: ~290. El LLM debe llamar a la tool `store_memory` del MCP Server.

**Respuesta esperada:** Confirmación de que la memoria fue guardada con la clave `stack_proyecto_delfosti`.

**Verificación:**
```bash
# Verificar via API directa
curl -s http://localhost:8000/api/memory/stack_proyecto_delfosti | python -m json.tool

# Verificar via MCP Server
curl -s -X POST http://localhost:8000/mcp/ \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"get_memory","arguments":{"key":"stack_proyecto_delfosti"}},"id":1}' | python -m json.tool
```

---

### Caso 5.2 — Recuperar memoria guardada

**Escribir en Slack:**
```
@hermesAgente recupera de tu memoria permanente la clave 'stack_proyecto_delfosti' y basándote en ese stack tecnológico que guardaste, genera un ejemplo de conexión a PostgreSQL usando SQLAlchemy async con FastAPI, incluyendo el pool de conexiones y un endpoint de health check que verifique la BD
```

> Caracteres: ~305. El Orchestrator recupera la memoria y la usa como contexto para generar código.

**Respuesta esperada:** Código que use específicamente los valores guardados (Python, FastAPI, PostgreSQL, SQLAlchemy async).

---

## 8. Nivel 6 — Flujo E2E Completo (Demo Arquitectónico)

Este es el caso de uso "showcase" que demuestra el valor completo de la arquitectura: un único mensaje en Slack desencadena toda la cadena jerárquica.

### Caso 6.1 — Pipeline de análisis de datos completo (el caso estrella)

**Escribir en Slack:**
```
@hermesAgente soy el arquitecto del proyecto delfosti y necesito un pipeline completo de análisis de datos: primero crea el archivo /workspace/pipeline/ingestion.py con una clase DataIngestion que lea CSVs de una carpeta /data/, luego crea /workspace/pipeline/processor.py con una clase DataProcessor que calcule métricas estadísticas (media, mediana, desviación estándar por columna numérica), y finalmente crea /workspace/pipeline/main.py que orqueste ambas clases y genere un reporte en JSON. Usa type hints y docstrings en español
```

> Caracteres: ~560. Keywords: `create`, `file`, `python`, `class`. Full chain esperada.

**Ruta completa esperada:**
```
Usuario Slack: "@hermesAgente soy el arquitecto..."
    │
    ▼ OpenClaw detecta: 560 chars > 100 → tarea compleja
    │   POST http://orchestrator:8000/mcp/ (JSON-RPC 2.0)
    │   {method: "tools/call", params: {name: "run_agent", arguments: {prompt: "...", role: "supervisor"}}}
    │
    ▼ Orchestrator supervisor_routing_node
    │   Detecta keywords: "create", "file", "python", "class"
    │   → Promueve default→coder, skill_filter=["coding"]
    │
    ▼ execute_node (Doer — LangGraph + LatencyGuard 120s / 5 iter MCP)
    │
    │   Iteración 1: LLM crea la sesión → opencode_session_create(title="pipeline delfosti")
    │   → opencode-mcp :4097/mcp → opencode serve :4096 ✓
    │
    │   Iteración 2: LLM decide crear ingestion.py
    │   → opencode_message_send(session_id=..., message="crea /workspace/pipeline/ingestion.py con...")
    │   → OpenCode ejecuta → archivo creado ✓
    │
    │   Iteración 3: LLM decide crear processor.py
    │   → opencode_message_send(session_id=..., message="crea /workspace/pipeline/processor.py con...")
    │   → OpenCode ejecuta → archivo creado ✓
    │
    │   Iteración 4: LLM decide crear main.py
    │   → opencode_message_send(session_id=..., message="crea /workspace/pipeline/main.py con...")
    │   → OpenCode ejecuta → archivo creado ✓
    │
    ▼ verify_node (Judger — modelo distinto al Doer)
    │   Sensores: AST parse de cada archivo ✓
    │   Governance: sin wildcard imports, sin eval/exec inseguros ✓
    │   LLM-as-judge: ¿el pipeline resuelve la tarea? → verified=true ✓
    │
    ▼ Orchestrator devuelve artifact a OpenClaw
    │   {run_id: "...", status: "completed", output: "Pipeline creado en /workspace/pipeline/...", verified: true}
    │
    ▼ OpenClaw responde en Slack (thread_reply)
    Bot Hermes: "Pipeline creado exitosamente en /workspace/pipeline/ con 3 archivos..."
```

**Verificación completa post-test:**

```bash
# 1. Confirmar que OpenClaw procesó el mensaje
docker logs delfosti-router-openclaw --tail 10 | grep -E "app_mention|run_agent|handleText"

# 2. Confirmar la promoción de rol y MCP tools usadas
docker logs delfosti-router-orchestrator --tail 80 | grep -E "routing|coder|MCP tools used|opencode_session_create|opencode_message_send"

# 3. Ver los archivos generados por OpenCode
find workspace/ -type f -name "*.py" | sort
# Esperado: workspace/pipeline/ingestion.py, workspace/pipeline/processor.py, workspace/pipeline/main.py

# 4. Ver el contenido de los archivos
cat workspace/pipeline/ingestion.py
cat workspace/pipeline/processor.py
cat workspace/pipeline/main.py

# 5. Ver los logs de OpenCode (confirmar que ejecutó las escrituras)
docker logs delfosti-router-opencode --tail 30

# 6. Obtener el run_id del último workflow
curl -s http://localhost:8000/api/agent/runs | python -c "
import sys, json
runs = json.load(sys.stdin)
if runs:
    r = runs[0]
    print(f'run_id: {r[\"run_id\"]}')
    print(f'status: {r[\"status\"]}')
    print(f'verified: {r[\"verified\"]}')
    print(f'attempts: {r[\"attempts\"]}')
"

# 7. Ver el artifact estructurado del run
LAST_RUN_ID=$(curl -s http://localhost:8000/api/agent/runs | python -c "import sys,json; r=json.load(sys.stdin); print(r[0]['run_id'] if r else '')")
curl -s http://localhost:8000/api/agent/runs/$LAST_RUN_ID/artifact | python -m json.tool

# 8. Ver trazas en Jaeger
# Abrir http://localhost:16686
# Service: delfosti-router-orchestrator → Find Traces
# Buscar spans: "mcp.call.opencode", "execute_node", "verify_node"
```

---

### Caso 6.2 — Demo con verificación del Judger (Doer ≠ Judger pattern)

Este caso valida explícitamente el patrón de Anthropic donde el Judger usa un modelo distinto al Doer para validar el output.

**Escribir en Slack:**
```
@hermesAgente implementa en Python una función validar_datos_ventas(df: pd.DataFrame) -> dict que valide un DataFrame de pandas con columnas obligatorias (producto, precio, cantidad, fecha), retorne un reporte de calidad con: porcentaje de completitud por columna, registros con precio negativo, y registros con fecha inválida. Debe manejar DataFrames vacíos y retornar errores descriptivos
```

> Caracteres: ~385. Keywords: `implement`, `python`, `function`. El Judger validará si la función maneja correctamente todos los casos edge descritos.

**Verificación del ciclo Doer ≠ Judger:**
```bash
# Ver si el Judger ejecutó y su veredicto
docker logs delfosti-router-orchestrator --tail 50 | grep -E "Judger verdict|verified|retry_count"
# Si retry_count=2 y verified=true: el Judger validó en el segundo intento
# Si retry_count=1 y verified=true: el Doer generó código correcto en el primer intento
```

---

## 9. Verificación Post-Test: Logs y Trazas

### 9.1 Verificar la cadena completa de logs en tiempo real

```bash
# Ver todos los servicios relevantes en tiempo real durante una prueba
docker compose --profile opencode --profile proxy --profile gateway logs -f \
  openclaw orchestrator opencode-mcp 2>&1 | \
  grep --line-buffered -E "app_mention|run_agent|routing|coder|MCP tools|opencode_|verified|error"
```

### 9.2 Extraer métricas de los últimos runs

```bash
# Lista de runs con status y número de intentos
curl -s http://localhost:8000/api/agent/runs | python -c "
import sys, json
runs = json.load(sys.stdin)
print(f'{'run_id':<40} {'status':<15} {'role':<12} {'verified':<10} {'attempts':<10}')
print('-'*90)
for r in runs[:10]:
    print(f'{r[\"run_id\"]:<40} {r[\"status\"]:<15} {r.get(\"role\",\"?\"):<12} {str(r.get(\"verified\",\"?\")):<10} {r.get(\"attempts\",\"?\"):<10}')
"
```

### 9.3 Verificar MCP tools usadas por run

```bash
# Ver qué MCP tools usó cada run (en Orchestrator logs)
docker logs delfosti-router-orchestrator 2>&1 | \
  grep "MCP tools used" | \
  tail -10
```

### 9.4 Ver trazas distribuidas en Jaeger

Abrir [http://localhost:16686](http://localhost:16686):

1. **Service:** `delfosti-router-orchestrator`
2. **Operation:** `mcp.call.opencode` (para ver llamadas a OpenCode)
3. **Tags:** `workflow.role=coder` (para filtrar por rol)

**Spans esperados por run completo:**

| Span | Descripción |
|---|---|
| `execute_node` | Duración total del Doer incluyendo ReAct loop |
| `mcp.call.opencode` | Llamada individual a OpenCode (una por tool llamada) |
| `verify_node` | Duración del Judger |
| `computational_sensors` | Tiempo de checks de seguridad |
| `mcp_execute_summary` | Resumen de todas las MCP tools usadas en el run |

---

## 10. Criterios de Éxito

### Por nivel

| Nivel | Criterio | Señal de éxito |
|---|---|---|
| **1a** — OpenClaw simple | Respuesta directa sin invocar Orchestrator | Logs de openclaw sin `run_agent` |
| **1b** — OpenClaw umbral | Pide más detalle para mensajes ≤100 chars | Respuesta: "Para tareas complejas..." |
| **2** — Orchestrator supervisor | Respuesta generada sin usar OpenCode | `mcp_tools_used: []` en logs |
| **3** — Coder auto-promovido | Rol promovido de default a coder | Logs: "promoted default→coder" |
| **4** — OpenCode MCP chain | Archivo creado en `/workspace/` | `find workspace/ -name "*.py"` encuentra archivos nuevos |
| **5** — Memoria | Memoria guardada y recuperable | `curl .../api/memory/clave` devuelve el valor guardado |
| **6** — E2E completo | Todos los anteriores encadenados | `verified=true`, archivos creados, respuesta útil en Slack |

### Criterio de validación de arquitectura completa

La arquitectura jerárquica MCP se considera validada cuando un único mensaje de Slack produce:

- [x] OpenClaw recibe el evento `app_mention` de Slack Socket Mode
- [x] OpenClaw clasifica el mensaje como complejo (>100 chars)
- [x] OpenClaw llama `run_agent` via MCP Streamable HTTP en `/mcp/`
- [x] `supervisor_routing_node` promueve el rol según keywords
- [x] `execute_node` (Doer) completa el ReAct loop con LatencyGuard activo
- [x] Al menos una tool MCP `opencode_*` fue invocada (si el prompt pide crear archivos)
- [x] El archivo creado existe físicamente en `workspace/`
- [x] `verify_node` (Judger, modelo distinto al Doer) valida el output
- [x] `verified: true` en el artifact del run
- [x] La respuesta llega al canal de Slack de origen (thread reply)

---

## 11. Solución de Problemas

### El bot no responde en Slack

```bash
# Verificar conexión Socket Mode
docker logs delfosti-router-openclaw --tail 20 | grep -E "connected|error|token"

# Verificar que el bot está invitado al canal
# En Slack: /invite @hermesAgente
```

### Error "El orchestrator no retornó contenido"

```bash
# Este error significa que MCP_URL no incluye trailing slash
# Verificar en docker-compose.yml:
grep "MCP_URL" docker-compose.yml
# Debe ser: MCP_URL=http://orchestrator:8000/mcp/  (con trailing slash)

# Probar directamente
curl -s -X POST http://localhost:8000/mcp/ \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}'
```

### OpenCode no crea archivos (MCP tools count = 0)

```bash
# Verificar que MCP_OPENCODE_ENABLED=true en .env
grep "MCP_OPENCODE_ENABLED" .env

# Verificar que opencode-mcp está healthy
curl http://localhost:4097/health
# Debe devolver: "ok"

# Verificar el MCP health del orchestrator
curl http://localhost:8000/api/mcp/health
# opencode.status debe ser "healthy" y tools_count > 0

# Si tools_count=0, invalidar cache del registry y reiniciar
docker restart delfosti-router-orchestrator
```

### LatencyGuard: timeout o iteration limit

```bash
# Ver el error específico
docker logs delfosti-router-orchestrator | grep -E "timeout|iteration limit"

# Síntoma: tareas con múltiples archivos superan los 5 intentos MCP
# Solución: simplificar el prompt (un archivo por mensaje) o aumentar límites en .env:
MCP_MAX_ITERATIONS=8       # default: 5
MCP_TOTAL_TIMEOUT_SECONDS=180  # default: 120

# Reiniciar orchestrator para aplicar
docker restart delfosti-router-orchestrator
```

### Mensaje respondido dos veces en Slack

```bash
# Este bug fue corregido: el handler 'message' solo procesa DMs
# Verificar en services/openclaw/src/gateway.js:
grep -A 5 "slackApp.message" services/openclaw/src/gateway.js
# Debe mostrar: if (message.channel_type !== 'im') return;
```

### Los sensores bloquean el código generado

```bash
# Ver qué sensor bloqueó el output
docker logs delfosti-router-orchestrator | grep -E "Computational sensors blocked|Governance hard error"

# Causas comunes:
# - "eval(" o "exec(" en el código → unsafe pattern sensor
# - "import *" → governance wildcard import (error duro)
# - Secretos como "api_key = 'sk-...' " → secrets sensor

# Solución: el Orchestrator reintentará automáticamente (max 2 intentos)
# Si sigue fallando, refinar el prompt para evitar los patrones detectados
```

---

## Referencia Rápida — Mensajes de Prueba por Nivel

### Copiar y pegar directamente en Slack (reemplazar `@hermesAgente` con el nombre real de tu bot):

```
# NIVEL 1a — Simple (OpenClaw directo)
@hermesAgente hola

# NIVEL 1b — Corto (pide más detalle)
@hermesAgente necesito ayuda

# NIVEL 2 — Orchestrator sin código
@hermesAgente Explícame en detalle qué diferencia hay entre el patrón de diseño Observer y el patrón Event-Driven Architecture, cuándo usar cada uno y dame un ejemplo real de implementación en un sistema de microservicios moderno

# NIVEL 3 — Orchestrator + Coder auto-promovido
@hermesAgente genera un script Python completo que lea un archivo CSV con columnas producto, precio, cantidad y categoria, calcule estadísticas descriptivas completas por categoría usando pandas, y exporte los resultados a un archivo Excel formateado con colores y totales automáticos usando openpyxl

# NIVEL 4 — Orchestrator + OpenCode (crea archivo en /workspace)
@hermesAgente crea el archivo /workspace/procesador_ventas.py con una clase ProcesadorVentas que tenga métodos para: cargar CSV, validar datos (tipos, nulls, rangos), calcular métricas por categoría y exportar reporte JSON. Incluye type hints completos, manejo de excepciones y logging con la librería estándar de Python

# NIVEL 6 — E2E Completo Demo
@hermesAgente como arquitecto de datos de delfosti necesito que crees un pipeline ETL completo en /workspace/etl/ con tres archivos: extractor.py que lea CSVs de ventas, transformer.py que limpie y normalice los datos calculando métricas estadísticas por categoría, y loader.py que guarde los resultados procesados en formato JSON y CSV. Usa clases Python con type hints, docstrings y manejo de errores. Cada clase debe ser independiente y testeable
```

---

*Documento generado el 2026-06-29 para el branch `feature/hierarchical-multi-agent-architecture-based-mcp-orchestrator`. Actualizar cuando se implementen Fase 5 (HITL via Slack) y Fase 6 (trazas MCP en Jaeger).*
