'use strict';

const REQUIRED_VARS = [
  'MATTERMOST_URL',
  'MATTERMOST_WS_URL',
  'MATTERMOST_BOT_TOKEN',
  'MCP_ROUTER_URL',
  'ORCHESTRATOR_URL',
];

function loadConfig(env = process.env) {
  const missing = REQUIRED_VARS.filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new Error(
      `Faltan variables de entorno requeridas: ${missing.join(', ')} (ver .env.example)`
    );
  }

  const slashTokens = (env.MATTERMOST_SLASH_TOKENS || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

  return {
    mattermostUrl: env.MATTERMOST_URL,
    mattermostWsUrl: env.MATTERMOST_WS_URL,
    mattermostBotToken: env.MATTERMOST_BOT_TOKEN,
    mcpRouterUrl: env.MCP_ROUTER_URL,
    orchestratorUrl: env.ORCHESTRATOR_URL.replace(/\/$/, ''),
    orchestratorApiKey: env.ORCHESTRATOR_API_KEY || null,
    slashTokens,
    bridgePort: Number(env.BRIDGE_PORT || 8085),
  };
}

module.exports = { loadConfig, REQUIRED_VARS };
