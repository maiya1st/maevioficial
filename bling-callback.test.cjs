const assert = require('node:assert/strict');
const { test } = require('node:test');
const { fixture } = require('./testing.cjs');

test('retorno OAuth aceita só o formato esperado e redireciona para a porta local fixa', async (t) => {
  const f = fixture(t);
  const route = '/api/integration/bling/oauth/callback';
  const state = 'a'.repeat(64);
  assert.equal((await f.request(route + '?code=teste')).status, 400);
  const valid = await f.request(route + '?state=' + state + '&code=teste&next=https://example.org');
  assert.equal(valid.status, 303);
  assert.equal(valid.headers.location, 'http://127.0.0.1:43174/bling/callback?state=' + state + '&code=teste');
  assert.equal(valid.headers['cache-control'], 'no-store');
  assert.equal(valid.headers['referrer-policy'], 'no-referrer');
  const cancelled = await f.request(route + '?state=' + state + '&error=access_denied');
  assert.equal(cancelled.status, 303);
  assert.match(cancelled.headers.location, /error=access_denied$/);
});
