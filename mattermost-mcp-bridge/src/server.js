'use strict';

const http = require('http');
const { URLSearchParams } = require('url');
const outboundServer = require('./outboundServer');
const hitl = require('./hitl');

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const SLASH_HANDLERS = {
  estado: hitl.handleEstado,
  aprobar: hitl.handleAprobar,
  rechazar: hitl.handleRechazar,
};

/**
 * Un solo http.Server (sin framework, mismo criterio que gateway.js):
 * POST /mcp          -> outboundServer (messages_send, contrato MCP)
 * POST /slash/:cmd   -> hitl (slash commands /estado /aprobar /rechazar)
 * GET  /health        -> healthcheck de Docker
 */
function createServer({ client, config, router, log = console }) {
  return http.createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
        return;
      }

      if (req.method === 'POST' && req.url === '/mcp') {
        const raw = await readBody(req);
        let rpcRequest;
        try {
          rpcRequest = JSON.parse(raw);
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null })
          );
          return;
        }
        const rpcResponse = await outboundServer.handleRequest(rpcRequest, client, { log });
        // JSON-RPC notifications (e.g. notifications/initialized, no `id`) get no
        // response body per spec — writing "null" would confuse strict MCP clients.
        if (rpcResponse === null || rpcResponse === undefined) {
          res.writeHead(202);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(rpcResponse));
        return;
      }

      const slashMatch = req.method === 'POST' && req.url.match(/^\/slash\/(estado|aprobar|rechazar)$/);
      if (slashMatch) {
        const raw = await readBody(req);
        const fields = Object.fromEntries(new URLSearchParams(raw));
        const body = await SLASH_HANDLERS[slashMatch[1]](fields, config, router);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    } catch (err) {
      log.error('[server] error no controlado:', err);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Internal error' }));
    }
  });
}

module.exports = { createServer };
