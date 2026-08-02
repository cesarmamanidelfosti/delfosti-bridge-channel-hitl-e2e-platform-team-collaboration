'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const outboundServer = require('../src/outboundServer');

function fakeClient({ shouldFail = false } = {}) {
  const calls = [];
  return {
    calls,
    async createPost(post) {
      calls.push(post);
      if (shouldFail) throw new Error('mattermost down');
      return { id: 'post-1', ...post };
    },
  };
}

test('tools/list declara messages_send con el inputSchema del contrato', async () => {
  const client = fakeClient();
  const res = await outboundServer.handleRequest({ jsonrpc: '2.0', method: 'tools/list', id: 1 }, client);
  assert.equal(res.result.tools.length, 1);
  assert.equal(res.result.tools[0].name, 'messages_send');
  assert.deepEqual(res.result.tools[0].inputSchema.required, ['conversation_id', 'message']);
});

test('tools/call messages_send publica el post y responde "Message sent"', async () => {
  const client = fakeClient();
  const res = await outboundServer.handleRequest(
    {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'messages_send', arguments: { conversation_id: 'C1', message: 'hola', platform: 'mattermost' } },
      id: 2,
    },
    client
  );
  assert.deepEqual(client.calls, [{ channel_id: 'C1', message: 'hola' }]);
  assert.equal(res.result.content[0].text, 'Message sent');
});

test('tools/call messages_send sin conversation_id devuelve error -32602', async () => {
  const client = fakeClient();
  const res = await outboundServer.handleRequest(
    {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'messages_send', arguments: { message: 'hola' } },
      id: 3,
    },
    client
  );
  assert.equal(res.error.code, -32602);
});

test('tools/call de una tool desconocida devuelve error -32601', async () => {
  const client = fakeClient();
  const res = await outboundServer.handleRequest(
    { jsonrpc: '2.0', method: 'tools/call', params: { name: 'otra_tool', arguments: {} }, id: 4 },
    client
  );
  assert.equal(res.error.code, -32601);
});

test('un fallo real de Mattermost al publicar devuelve error -32000, no una excepción sin capturar', async () => {
  const client = fakeClient({ shouldFail: true });
  const res = await outboundServer.handleRequest(
    {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'messages_send', arguments: { conversation_id: 'C1', message: 'hola' } },
      id: 5,
    },
    client,
    { log: { error: () => {} } }
  );
  assert.equal(res.error.code, -32000);
});
