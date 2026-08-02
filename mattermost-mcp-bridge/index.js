'use strict';

const { loadEnvFile } = require('./src/loadEnvFile');
loadEnvFile();

const { loadConfig } = require('./src/config');
const { createMattermostClient, connect } = require('./src/mattermostClient');
const { registerInbound } = require('./src/inbound');
const { createServer } = require('./src/server');
const router = require('./src/router');

async function main() {
  const config = loadConfig();
  const { client, ws } = createMattermostClient(config);

  const me = await connect(
    { client, ws },
    config,
    {
      onError: (err) => console.error('[mattermost-ws] error:', err),
      onClose: (count) => console.warn(`[mattermost-ws] conexión cerrada (intento #${count})`),
    }
  );

  console.log(`[mattermost-mcp-bridge] Autenticado como bot: ${me.username} (${me.id})`);

  registerInbound({ client, ws, botUserId: me.id, config, router });

  const server = createServer({ client, config, router });
  server.listen(config.bridgePort, () => {
    console.log(`[mattermost-mcp-bridge] Escuchando en :${config.bridgePort} (POST /mcp, POST /slash/*)`);
  });
}

main().catch((err) => {
  console.error('[mattermost-mcp-bridge] Error fatal al iniciar:', err);
  process.exit(1);
});
