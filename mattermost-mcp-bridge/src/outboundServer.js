'use strict';

// Implementa exactamente el contrato de docs/Contrato_MCP_Canal_Mensajeria.md:
// tools/list declara `messages_send`, tools/call la ejecuta contra Mattermost.
// Misma referencia de implementación citada en el contrato (services/openclaw/
// src/gateway.js:203-268): un handler JSON-RPC 2.0 plano, sin framework MCP.

const MESSAGES_SEND_TOOL = {
  name: 'messages_send',
  description: 'Send a message to a channel or user',
  inputSchema: {
    type: 'object',
    properties: {
      conversation_id: { type: 'string', description: "Channel/user ID specific to this product's platform" },
      message: { type: 'string', description: 'Message text to deliver' },
      platform: { type: 'string', description: 'Platform name this call originated for (informational)' },
    },
    required: ['conversation_id', 'message'],
  },
};

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', result, id };
}

function jsonRpcError(id, code, message) {
  return { jsonrpc: '2.0', error: { code, message }, id };
}

/**
 * Procesa un request JSON-RPC 2.0 ya parseado (objeto JS) y devuelve la
 * respuesta JSON-RPC (también objeto JS — server.js se encarga de serializar
 * y escribir la respuesta HTTP). `client` es el Client4 ya autenticado
 * (mattermostClient.js), expone createPost({channel_id, message}).
 */
async function handleRequest(rpcRequest, client, { log = console } = {}) {
  const { method, params, id = null } = rpcRequest || {};

  // MCP handshake — required by spec-compliant clients (e.g. langchain-mcp-adapters'
  // MultiServerMCPClient) BEFORE they'll call tools/list or tools/call. Without this,
  // the client fails with "Unknown method: initialize" and the connection never
  // reaches tools/list at all — found while wiring this bridge to a real Orchestrator
  // via config/channel_registry.yaml (see delfosti orchestrator repo's
  // docs/Handoff_Completar_Conexion_Mattermost_Orquestador_Real_2026-08-02.md).
  if (method === 'initialize') {
    return jsonRpcResult(id, {
      protocolVersion: (params && params.protocolVersion) || '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'mattermost-mcp-bridge', version: '1.0.0' },
    });
  }

  // Notification (no `id`) — client sends this after initialize, no response expected.
  if (method === 'notifications/initialized') {
    return null;
  }

  if (method === 'tools/list') {
    return jsonRpcResult(id, { tools: [MESSAGES_SEND_TOOL] });
  }

  if (method === 'tools/call') {
    const name = params && params.name;
    const args = (params && params.arguments) || {};

    if (name !== 'messages_send') {
      return jsonRpcError(id, -32601, `Unknown tool: ${name}`);
    }

    const { conversation_id, message } = args;
    if (!conversation_id || !message) {
      return jsonRpcError(id, -32602, 'conversation_id and message are required');
    }

    try {
      await client.createPost({ channel_id: conversation_id, message });
      return jsonRpcResult(id, { content: [{ type: 'text', text: 'Message sent' }] });
    } catch (err) {
      log.error('[outboundServer] createPost falló:', err);
      return jsonRpcError(id, -32000, `Failed to send message: ${err.message}`);
    }
  }

  return jsonRpcError(id, -32601, `Unknown method: ${method}`);
}

module.exports = { handleRequest, MESSAGES_SEND_TOOL };
