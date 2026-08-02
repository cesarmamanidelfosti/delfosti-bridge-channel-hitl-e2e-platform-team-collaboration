'use strict';

const defaultRouter = require('./router');

/**
 * Limpia la mención inicial (ej. "@hermesAgente haz X" -> "haz X"). Mattermost
 * no reemplaza @menciones por texto enriquecido como Slack — el texto llega
 * literal en post.message.
 */
function stripLeadingMention(message) {
  return (message || '').replace(/^@\S+\s*/, '').trim();
}

/**
 * run_agent devuelve content[0].text como JSON-string (confirmado en vivo):
 * {run_id, status, output, verified, role, steps_count, attempts} en éxito,
 * o {run_id, error} en fallo de validación. Formatea un mensaje legible para
 * Mattermost en vez de publicar el JSON crudo.
 */
function formatRunAgentReply(data, rawText) {
  if (!data) return rawText || 'Tarea recibida.';
  if (data.error) return `⚠️ ${data.error}`;

  const lines = [`✅ Tarea iniciada — run_id: \`${data.run_id}\` (estado: ${data.status})`];
  if (data.output) lines.push('', data.output.slice(0, 500));
  lines.push('', `Usa \`/estado ${data.run_id}\` para consultar su avance.`);
  return lines.join('\n');
}

/**
 * Registra el listener de "posted" sobre el WebSocketClient ya inicializado.
 * Procesa DMs siempre; en canales no-DM solo responde si el bot fue
 * mencionado (msg.data.mentions), para no generar ruido en un canal
 * compartido con otros usuarios/bots.
 */
function registerInbound({ client, ws, botUserId, config, router = defaultRouter, log = console }) {
  ws.addMessageListener(async (msg) => {
    if (msg.event !== 'posted') return;

    let post;
    try {
      post = JSON.parse(msg.data.post);
    } catch (err) {
      log.error('[inbound] no se pudo parsear el post:', err);
      return;
    }

    if (post.user_id === botUserId) return; // ignora sus propios mensajes

    const isDirect = msg.data.channel_type === 'D';
    const mentions = msg.data.mentions ? JSON.parse(msg.data.mentions) : [];
    const isMentioned = mentions.includes(botUserId);
    if (!isDirect && !isMentioned) return;

    const text = stripLeadingMention(post.message);
    if (!text) return;

    try {
      const { text: rawText, data } = await router.runAgent(config, text, {
        platform: 'mattermost',
        chat_id: post.channel_id,
        user_display_name: msg.data.sender_name,
      });
      await client.createPost({
        channel_id: post.channel_id,
        message: formatRunAgentReply(data, rawText),
      });
    } catch (err) {
      log.error('[inbound] run_agent falló:', err);
      await client
        .createPost({
          channel_id: post.channel_id,
          message: `⚠️ No se pudo iniciar la tarea: ${err.message}`,
        })
        .catch(() => {});
    }
  });
}

module.exports = { registerInbound, stripLeadingMention, formatRunAgentReply };
