'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const hitl = require('../src/hitl');

const config = { slashTokens: ['secret-token'] };

function fakeRouter(overrides = {}) {
  return {
    getWorkflowStatus: async () => ({ text: 'status: passed', data: null }),
    approveWorkflow: async () => ({ text: 'aprobado ok', data: null }),
    rejectRun: async () => ({ status: 'rejected' }),
    ...overrides,
  };
}

test('handleEstado rechaza un token de slash command inválido', async () => {
  const res = await hitl.handleEstado({ token: 'wrong', text: 'run-1' }, config, fakeRouter());
  assert.match(res.text, /Token de slash command inválido/);
});

test('handleEstado pide uso correcto si falta run_id', async () => {
  const res = await hitl.handleEstado({ token: 'secret-token', text: '' }, config, fakeRouter());
  assert.match(res.text, /Uso: `\/estado/);
});

test('handleEstado devuelve el texto de get_workflow_status', async () => {
  const res = await hitl.handleEstado({ token: 'secret-token', text: 'run-1' }, config, fakeRouter());
  assert.equal(res.text, 'status: passed');
  assert.equal(res.response_type, 'ephemeral');
});

test('handleAprobar llama approveWorkflow con el run_id parseado', async () => {
  let capturedRunId;
  const router = fakeRouter({
    approveWorkflow: async (cfg, runId) => {
      capturedRunId = runId;
      return { text: 'ok' };
    },
  });
  await hitl.handleAprobar({ token: 'secret-token', text: 'run-42 ignorado' }, config, router);
  assert.equal(capturedRunId, 'run-42');
});

test('handleRechazar pasa run_id y el resto del texto como feedback a rejectRun', async () => {
  let captured;
  const router = fakeRouter({
    rejectRun: async (cfg, runId, feedback) => {
      captured = { runId, feedback };
      return {};
    },
  });
  const res = await hitl.handleRechazar(
    { token: 'secret-token', text: 'run-9 no cumple los criterios de aceptación' },
    config,
    router
  );
  assert.equal(captured.runId, 'run-9');
  assert.equal(captured.feedback, 'no cumple los criterios de aceptación');
  assert.match(res.text, /rechazado/);
});

test('isValidToken acepta cualquier token si slashTokens está vacío (dev sin configurar)', () => {
  assert.equal(hitl.isValidToken('lo-que-sea', { slashTokens: [] }), true);
});

test('handleEstado formatea el data real (found=true) de get_workflow_status en prosa legible', async () => {
  const data = {
    run_id: 'run-1',
    found: true,
    task: 'hacer algo',
    status: 'passed',
    verified: true,
    output: 'resultado',
    attempts: 1,
    steps_count: 0,
  };
  const router = fakeRouter({ getWorkflowStatus: async () => ({ text: JSON.stringify(data), data }) });
  const res = await hitl.handleEstado({ token: 'secret-token', text: 'run-1' }, config, router);
  assert.match(res.text, /run-1/);
  assert.match(res.text, /passed/);
  assert.match(res.text, /hacer algo/);
});

test('handleEstado reporta "no encontrado" cuando get_workflow_status devuelve found=false', async () => {
  const data = { run_id: 'run-x', found: false };
  const router = fakeRouter({ getWorkflowStatus: async () => ({ text: JSON.stringify(data), data }) });
  const res = await hitl.handleEstado({ token: 'secret-token', text: 'run-x' }, config, router);
  assert.match(res.text, /No se encontró/);
});

test('handleAprobar formatea el error de approve_workflow (run no está awaiting_approval)', async () => {
  const data = { run_id: 'run-1', error: "Run status is 'passed' — only 'awaiting_approval' runs can be approved." };
  const router = fakeRouter({ approveWorkflow: async () => ({ text: JSON.stringify(data), data }) });
  const res = await hitl.handleAprobar({ token: 'secret-token', text: 'run-1' }, config, router);
  assert.match(res.text, /awaiting_approval/);
});
