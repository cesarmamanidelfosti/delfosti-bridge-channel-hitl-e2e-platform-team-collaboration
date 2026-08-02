'use strict';

// Equivalente a mcpRouter.js de OpenClaw: traduce texto/comandos de Mattermost
// a llamadas MCP (tools/call) contra el router-gateway/orchestrator, más el
// fallback REST para /rechazar (§6.3 del documento — no existe todavía una
// tool MCP reject_workflow).
//
// Nombres de argumentos — CONFIRMADOS en vivo contra un orchestrator real
// (tools/list + tools/call reales, 2026-08-02), ya no son una suposición:
//   run_agent(prompt, role?, skill?, conversation_id?, platform_context?)
//   get_workflow_status(run_id)
//   approve_workflow(run_id, feedback?)
// En los tres casos, `result.content[0].text` es un STRING que contiene JSON
// (con saltos de línea "\n  " de pretty-print, no una frase legible) — por
// eso callTool() lo parsea a `data` además de devolver el `text` crudo.

const DEFAULT_TIMEOUT_MS = 30_000;

function buildHeaders(apiKey) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

/** Parsea la primera línea `data: {...}` completa de un stream SSE (MCP Streamable HTTP). */
function parseFirstSseJson(raw) {
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const jsonPart = trimmed.slice('data:'.length).trim();
    if (!jsonPart) continue;
    try {
      return JSON.parse(jsonPart);
    } catch {
      // línea de continuación o keep-alive — seguir buscando
    }
  }
  throw new Error('No se encontró una respuesta JSON-RPC válida en el stream SSE');
}

/** POST JSON-RPC 2.0 genérico contra un servidor MCP Streamable HTTP. */
async function postMCP(url, method, params, { apiKey, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: buildHeaders(apiKey),
      body: JSON.stringify({ jsonrpc: '2.0', method, params, id: Date.now() }),
      signal: controller.signal,
    });

    const text = await res.text();
    if (!res.ok) {
      throw new Error(`MCP HTTP ${res.status} llamando "${method}" en ${url}: ${text.slice(0, 300)}`);
    }

    const contentType = res.headers.get('content-type') || '';
    const payload = contentType.includes('text/event-stream')
      ? parseFirstSseJson(text)
      : JSON.parse(text);

    if (payload.error) {
      throw new Error(`MCP error ${payload.error.code} en "${method}": ${payload.error.message}`);
    }
    return payload.result;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * tools/call envuelto — devuelve el resultado crudo, el primer bloque de
 * texto, y (si ese texto es JSON, como ocurre con run_agent/get_workflow_status/
 * approve_workflow) el objeto ya parseado en `data`. `data` es `null` si el
 * texto no es JSON — así una tool que devuelva prosa normal no rompe nada.
 */
async function callTool(mcpUrl, toolName, args, opts) {
  const result = await postMCP(mcpUrl, 'tools/call', { name: toolName, arguments: args }, opts);
  const text = result && Array.isArray(result.content) && result.content[0]
    ? result.content[0].text
    : '';
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      // texto normal, no JSON — data queda null
    }
  }
  return { raw: result, text, data };
}

// run_agent runs the FULL Doer+Judger pipeline synchronously before
// responding — for a coding task, that includes the delegated agent-coder
// ReAct loop polling the external coding-agent's async submit/status/result
// cycle. Confirmed empirically, real E2E test 2026-08-02: a real code task
// legitimately took 30s-140s+ depending on how much Sequential Thinking
// reasoning it needed — the module default (30s, sized for the other, fast
// lookup tools below) aborted the request every time with "This operation
// was aborted" before the orchestrator could ever finish and reply.
const RUN_AGENT_TIMEOUT_MS = 300_000;

async function runAgent(config, prompt, platformContext) {
  return callTool(
    config.mcpRouterUrl,
    'run_agent',
    { prompt, platform_context: platformContext },
    { apiKey: config.orchestratorApiKey, timeoutMs: RUN_AGENT_TIMEOUT_MS }
  );
}

async function getWorkflowStatus(config, runId) {
  return callTool(
    config.mcpRouterUrl,
    'get_workflow_status',
    { run_id: runId },
    { apiKey: config.orchestratorApiKey }
  );
}

async function approveWorkflow(config, runId, feedback) {
  return callTool(
    config.mcpRouterUrl,
    'approve_workflow',
    { run_id: runId, feedback: feedback || null },
    { apiKey: config.orchestratorApiKey }
  );
}

/**
 * Gap documentado (§6.3): no existe tool MCP `reject_workflow` — se llama
 * directo al REST endpoint ya existente del orchestrator.
 */
async function rejectRun(config, runId, feedback, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const url = `${config.orchestratorUrl}/api/agent/runs/${encodeURIComponent(runId)}/reject`;
  const headers = { 'Content-Type': 'application/json' };
  if (config.orchestratorApiKey) headers.Authorization = `Bearer ${config.orchestratorApiKey}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ feedback: feedback || '' }),
      signal: controller.signal,
    });
    const body = await res.text();
    if (!res.ok) {
      throw new Error(`Reject REST HTTP ${res.status} en ${url}: ${body.slice(0, 300)}`);
    }
    return body ? JSON.parse(body) : {};
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = {
  postMCP,
  callTool,
  runAgent,
  getWorkflowStatus,
  approveWorkflow,
  rejectRun,
};
