'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Parser mínimo de .env (KEY=VALUE, ignora comentarios/líneas vacías, sin
 * dependencias externas — mismo criterio "sin framework" del resto del bridge).
 * No sobreescribe variables ya presentes en process.env (para que env_file de
 * Docker Compose siga teniendo prioridad sobre un .env accidentalmente copiado
 * a la imagen).
 */
function loadEnvFile(filePath = path.join(__dirname, '..', '.env')) {
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, 'utf8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;

    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

module.exports = { loadEnvFile };
