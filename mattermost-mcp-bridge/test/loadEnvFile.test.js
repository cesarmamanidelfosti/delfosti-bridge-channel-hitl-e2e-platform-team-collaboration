'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadEnvFile } = require('../src/loadEnvFile');

test('loadEnvFile parsea KEY=VALUE, ignora comentarios/vacías, no sobreescribe process.env existente', () => {
  const tmpFile = path.join(os.tmpdir(), `bridge-env-test-${Date.now()}.env`);
  fs.writeFileSync(
    tmpFile,
    ['# comentario', '', 'FOO_TEST_VAR=bar', 'QUOTED_TEST_VAR="con espacios"', 'ALREADY_SET_TEST_VAR=nuevo'].join('\n')
  );

  process.env.ALREADY_SET_TEST_VAR = 'original';
  try {
    loadEnvFile(tmpFile);
    assert.equal(process.env.FOO_TEST_VAR, 'bar');
    assert.equal(process.env.QUOTED_TEST_VAR, 'con espacios');
    assert.equal(process.env.ALREADY_SET_TEST_VAR, 'original');
  } finally {
    fs.unlinkSync(tmpFile);
    delete process.env.FOO_TEST_VAR;
    delete process.env.QUOTED_TEST_VAR;
    delete process.env.ALREADY_SET_TEST_VAR;
  }
});

test('loadEnvFile no lanza si el archivo no existe', () => {
  assert.doesNotThrow(() => loadEnvFile(path.join(os.tmpdir(), 'no-existe.env')));
});
