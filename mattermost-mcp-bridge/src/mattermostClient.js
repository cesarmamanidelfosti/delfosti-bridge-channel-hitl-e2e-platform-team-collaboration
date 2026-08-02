'use strict';

const { Client4, WebSocketClient } = require('@mattermost/client');

// API real verificada contra node_modules/@mattermost/client (v11.9.x):
// - Client4: setUrl/setToken/getMe/createPost (lib/client4.d.ts)
// - WebSocketClient: initialize(url, token) + addMessageListener(listener)
//   (lib/websocket.d.ts) — el listener recibe el mensaje YA parseado
//   ({event, data, broadcast, seq}), no un raw ws 'message' event.
// - El evento de mensaje nuevo es event.event === 'posted' (websocket_events.d.ts),
//   y event.data.post es un STRING JSON (hay que JSON.parse), no un objeto.

function createMattermostClient(config) {
  const client = new Client4();
  client.setUrl(config.mattermostUrl);
  client.setToken(config.mattermostBotToken);

  const ws = new WebSocketClient();

  return { client, ws };
}

/**
 * Conecta el WebSocket y resuelve la identidad del bot (para que inbound.js
 * pueda ignorar sus propios posts). No hardcodea bot_user_id en config —
 * se resuelve en vivo contra el token, evitando que quede desincronizado.
 */
async function connect({ client, ws }, config, { onError, onClose } = {}) {
  const me = await client.getMe();

  ws.initialize(config.mattermostWsUrl, config.mattermostBotToken);
  if (onError) ws.addErrorListener(onError);
  if (onClose) ws.addCloseListener(onClose);

  return me;
}

module.exports = { createMattermostClient, connect };
