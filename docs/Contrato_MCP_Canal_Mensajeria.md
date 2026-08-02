# Contrato MCP — Canal de Mensajería (`messages_send`)

> Referencia estable, no un análisis. Describe el contrato mínimo que cualquier "otro producto" debe exponer para registrarse como un canal outbound en `orchestrator/config/channel_registry.yaml` (ver [Analisis_Comunicacion_Multicanal_MCP_Slack_WhatsApp_2026-07-14.md](Analisis_Comunicacion_Multicanal_MCP_Slack_WhatsApp_2026-07-14.md), Nivel 3).

## Qué resuelve

El Orchestrator empuja mensajes a un usuario llamando **una sola tool MCP**: `send_message_to_user(conversation_id, message, platform)`. Internamente, resuelve `platform` contra `channel_registry.yaml` para decidir a qué servidor MCP reenviar la llamada `messages_send`. Cualquier producto que quiera recibir esos pushes (por ejemplo, un producto con su propia integración de Slack) solo necesita exponer un servidor MCP propio con este contrato — no necesita ser Node.js, no necesita compartir código con `services/openclaw/`.

## Transporte

- **MCP Streamable HTTP** — spec 2025-11-25.
- **JSON-RPC 2.0** sobre `POST` a la URL registrada (ej. `http://otro-producto:8080/mcp`).
- Content negotiation: `Accept: application/json, text/event-stream` (el Orchestrator ya envía este header).

## Tool requerida: `messages_send`

### `tools/list` — debe declarar

```json
{
  "name": "messages_send",
  "description": "Send a message to a channel or user",
  "inputSchema": {
    "type": "object",
    "properties": {
      "conversation_id": { "type": "string", "description": "Channel/user ID specific to this product's platform" },
      "message":         { "type": "string", "description": "Message text to deliver" },
      "platform":        { "type": "string", "description": "Platform name this call originated for (informational)" }
    },
    "required": ["conversation_id", "message"]
  }
}
```

### `tools/call` — request real que enviará el Orchestrator

```json
{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "params": {
    "name": "messages_send",
    "arguments": {
      "conversation_id": "C0123ABC",
      "message": "Tu tarea terminó — ver run_id abc-123",
      "platform": "otro_producto_slack"
    }
  },
  "id": 1234
}
```

### Respuesta esperada (éxito)

```json
{
  "jsonrpc": "2.0",
  "result": { "content": [{ "type": "text", "text": "Message sent" }] },
  "id": 1234
}
```

### Respuesta esperada (error)

```json
{
  "jsonrpc": "2.0",
  "error": { "code": -32602, "message": "conversation_id and message are required" },
  "id": 1234
}
```

## Implementación de referencia (~40 líneas)

Ver `services/openclaw/src/gateway.js` líneas 203-268 — el servidor MCP outbound de OpenClaw (puerto 3001) implementa exactamente este contrato sobre un `http.createServer` plano de Node, sin ningún framework MCP adicional. Cualquier stack (Python, Go, otro Node) puede replicar el mismo patrón: un servidor HTTP que responda `tools/list` y `tools/call` en JSON-RPC 2.0.

## Cómo registrar tu servidor

1. Levanta tu servidor MCP con el contrato de arriba, accesible desde la red donde corre el Orchestrator.
2. Agrega una entrada en `orchestrator/config/channel_registry.yaml`:
   ```yaml
   channels:
     tu_plataforma:
       mcp_url: "http://tu-servicio:PUERTO/mcp"
   ```
3. No se requiere reiniciar código del Orchestrator para desplegar la entrada nueva — solo el archivo YAML (se recarga por proceso; si el proceso ya está corriendo, reinicia el contenedor del orchestrator para que tome el cambio, ya que el registro se cachea en memoria por simplicidad, ver `mcp_layer/server.py::_load_channel_registry_config`).
4. Desde ese momento, `send_message_to_user(conversation_id, message, platform="tu_plataforma")` llega a tu servidor — sin tocar ningún código del Orchestrator ni de OpenClaw.

## Fuera de alcance de este contrato

- **Inbound** (tu producto enviando órdenes al Orchestrator): no requiere este contrato — cualquier cliente MCP puede llamar `run_agent` directamente contra `router-gateway:8010/mcp/` u `orchestrator:8000/mcp`. Ver el análisis original, §4.1.
- **Identidad de usuario cross-canal automática**: fuera de alcance (Nivel 4 del análisis original) — hoy el hilo compartido entre canales es el `run_id` explícito (`get_workflow_status`).
