'use strict';

// Slash commands HITL (§6.3 del documento): /estado, /aprobar, /rechazar.
// Cada handler recibe los campos del form-urlencoded que Mattermost envía
// (token, channel_id, user_id, text, ...) — ver System Console -> Integrations
// -> Slash Commands para el formato exacto.

const defaultRouter = require('./router');

function isValidToken(token, config) {
  return config.slashTokens.length === 0 || config.slashTokens.includes(token);
}

function ephemeral(text) {
  return { response_type: 'ephemeral', text };
}

/** "<run_id> resto del feedback" -> { runId, rest } */
function parseArgs(text) {
  const trimmed = (text || '').trim();
  if (!trimmed) return { runId: null, rest: '' };
  const [runId, ...restParts] = trimmed.split(/\s+/);
  return { runId, rest: restParts.join(' ') };
}

/**
 * get_workflow_status devuelve JSON-string (confirmado en vivo):
 * {run_id, found:false} si no existe, o el run completo (task, role, status,
 * verified, output, steps_count, attempts, created_at, completed_at) si existe.
 */
function formatEstadoReply(data, rawText, runId) {
  if (!data) return rawText || `Sin datos de estado para ${runId}.`;
  if (data.found === false) return `No se encontró ningún run con id \`${runId}\`.`;

  const lines = [
    `**Run \`${data.run_id}\`** — estado: ${data.status}${data.verified ? ' (verificado)' : ''}`,
    `Tarea: ${data.task || '(sin descripción)'}`,
  ];
  if (data.output) lines.push('', data.output.slice(0, 500));
  lines.push('', `Intentos: ${data.attempts ?? '?'} · Pasos: ${data.steps_count ?? '?'}`);
  return lines.join('\n');
}

/**
 * approve_workflow devuelve {run_id, status, verified, output} en éxito,
 * o {run_id, error} si el run no está en 'awaiting_approval'.
 */
function formatAprobarReply(data, rawText, runId) {
  if (!data) return rawText || `Run ${runId} aprobado.`;
  if (data.error) return `⚠️ ${data.error}`;
  return `✅ Run \`${data.run_id}\` aprobado — estado: ${data.status}${data.verified ? ' (verificado)' : ''}.`;
}

async function handleEstado(fields, config, router = defaultRouter) {
  if (!isValidToken(fields.token, config)) return ephemeral('Token de slash command inválido.');
  const { runId } = parseArgs(fields.text);
  if (!runId) return ephemeral('Uso: `/estado <run_id>`');
  try {
    const { text, data } = await router.getWorkflowStatus(config, runId);
    return ephemeral(formatEstadoReply(data, text, runId));
  } catch (err) {
    return ephemeral(`⚠️ Error consultando estado: ${err.message}`);
  }
}

async function handleAprobar(fields, config, router = defaultRouter) {
  if (!isValidToken(fields.token, config)) return ephemeral('Token de slash command inválido.');
  const { runId } = parseArgs(fields.text);
  if (!runId) return ephemeral('Uso: `/aprobar <run_id>`');
  try {
    const { text, data } = await router.approveWorkflow(config, runId);
    return ephemeral(formatAprobarReply(data, text, runId));
  } catch (err) {
    return ephemeral(`⚠️ Error aprobando: ${err.message}`);
  }
}

async function handleRechazar(fields, config, router = defaultRouter) {
  if (!isValidToken(fields.token, config)) return ephemeral('Token de slash command inválido.');
  const { runId, rest: feedback } = parseArgs(fields.text);
  if (!runId) return ephemeral('Uso: `/rechazar <run_id> [feedback]`');
  try {
    await router.rejectRun(config, runId, feedback);
    return ephemeral(`Run ${runId} rechazado.${feedback ? ` Feedback: ${feedback}` : ''}`);
  } catch (err) {
    return ephemeral(`⚠️ Error rechazando: ${err.message}`);
  }
}

module.exports = {
  handleEstado,
  handleAprobar,
  handleRechazar,
  parseArgs,
  isValidToken,
  ephemeral,
  formatEstadoReply,
  formatAprobarReply,
};
