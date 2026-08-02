'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { stripLeadingMention, formatRunAgentReply } = require('../src/inbound');

test('stripLeadingMention quita la mención inicial al bot', () => {
  assert.equal(stripLeadingMention('@hermesAgente haz X'), 'haz X');
  assert.equal(stripLeadingMention('sin mención'), 'sin mención');
  assert.equal(stripLeadingMention(''), '');
});

test('formatRunAgentReply muestra run_id y estado desde el data real de run_agent', () => {
  const data = { run_id: 'abc-123', status: 'passed', output: 'resultado final', verified: true };
  const msg = formatRunAgentReply(data, JSON.stringify(data));
  assert.match(msg, /run_id: `abc-123`/);
  assert.match(msg, /passed/);
  assert.match(msg, /resultado final/);
  assert.match(msg, /\/estado abc-123/);
});

test('formatRunAgentReply muestra el error si run_agent devuelve {run_id, error}', () => {
  const data = { run_id: 'abc-123', error: 'algo falló' };
  const msg = formatRunAgentReply(data, JSON.stringify(data));
  assert.match(msg, /algo falló/);
});

test('formatRunAgentReply cae al texto crudo si no hay data parseable', () => {
  assert.equal(formatRunAgentReply(null, 'texto plano'), 'texto plano');
});
