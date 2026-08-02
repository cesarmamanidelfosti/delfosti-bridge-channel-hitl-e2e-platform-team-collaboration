'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const router = require('../src/router');

const config = {
  mcpRouterUrl: 'http://router-gateway.test/mcp/',
  orchestratorUrl: 'http://orchestrator.test',
  orchestratorApiKey: null,
};

async function withMockFetch(handler, fn) {
  const original = global.fetch;
  global.fetch = handler;
  try {
    await fn();
  } finally {
    global.fetch = original;
  }
}

test('runAgent envía tools/call run_agent con "prompt" (confirmado en vivo, no "message") y platform_context', async () => {
  let capturedBody;
  await withMockFetch(
    async (url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ run_id: 'abc-123', status: 'passed', output: 'ok', verified: true }),
              },
            ],
          },
          id: capturedBody.id,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    },
    async () => {
      const { data } = await router.runAgent(config, 'hola agente', { platform: 'mattermost' });
      assert.equal(data.run_id, 'abc-123');
      assert.equal(capturedBody.method, 'tools/call');
      assert.equal(capturedBody.params.name, 'run_agent');
      assert.equal(capturedBody.params.arguments.prompt, 'hola agente');
      assert.deepEqual(capturedBody.params.arguments.platform_context, { platform: 'mattermost' });
    }
  );
});

test('getWorkflowStatus envía run_id y parsea el JSON-string de content[0].text en `data`', async () => {
  let capturedBody;
  await withMockFetch(
    async (url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          result: {
            content: [{ type: 'text', text: JSON.stringify({ run_id: 'run-1', found: true, status: 'passed' }) }],
          },
          id: capturedBody.id,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    },
    async () => {
      const { data } = await router.getWorkflowStatus(config, 'run-1');
      assert.equal(data.status, 'passed');
      assert.equal(capturedBody.params.name, 'get_workflow_status');
      assert.equal(capturedBody.params.arguments.run_id, 'run-1');
    }
  );
});

test('un error JSON-RPC del servidor MCP se propaga como excepción', async () => {
  await withMockFetch(
    async () =>
      new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32602, message: 'bad args' }, id: 1 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    async () => {
      await assert.rejects(() => router.getWorkflowStatus(config, ''), /MCP error -32602/);
    }
  );
});

test('postMCP parsea respuestas Streamable HTTP en text/event-stream', async () => {
  await withMockFetch(
    async () =>
      new Response(
        'event: message\ndata: {"jsonrpc":"2.0","result":{"content":[{"type":"text","text":"ok-sse"}]},"id":1}\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      ),
    async () => {
      const { text } = await router.approveWorkflow(config, 'run-2');
      assert.equal(text, 'ok-sse');
    }
  );
});

test('rejectRun llama al REST del orchestrator (gap MCP documentado en §6.3)', async () => {
  let capturedUrl;
  let capturedBody;
  await withMockFetch(
    async (url, opts) => {
      capturedUrl = url;
      capturedBody = JSON.parse(opts.body);
      return new Response(JSON.stringify({ run_id: 'run-3', status: 'rejected' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    async () => {
      const result = await router.rejectRun(config, 'run-3', 'no cumple criterios');
      assert.equal(capturedUrl, 'http://orchestrator.test/api/agent/runs/run-3/reject');
      assert.equal(capturedBody.feedback, 'no cumple criterios');
      assert.equal(result.status, 'rejected');
    }
  );
});
