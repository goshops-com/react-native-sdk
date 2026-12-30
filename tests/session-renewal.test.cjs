const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const { loadSDK, storage, token } = require('./helpers/load-sdk.cjs');

const quiet = { ...console, error() {} };

async function fixture(t, { customer = 'customer-a' } = {}) {
  const store = storage({
    'goPersonalToken-v2': token('expired'),
    'gsVUID-v2': customer,
    lastInitTime: String(Date.now()), // init() keeps the stored token, as when the app is reopened
  });
  const state = { valid: new Set(), initStatus: 200, loginStatus: 200, hold: null };
  const count = {};
  let sessions = 0;
  const server = http.createServer(async (req, res) => {
    for await (const _ of req);
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    const sent = (req.headers.authorization || '').replace('Bearer ', '');
    count[path] = (count[path] || 0) + 1;
    const send = (status, data = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify(data));
    };
    if (path === '/channel/init') {
      if (state.initStatus !== 200) return send(state.initStatus);
      const fresh = token(`S${++sessions}`);
      state.valid.add(fresh);
      return send(200, { token: fresh, project: 'project-a' });
    }
    if (path === '/channel/login') return send(state.loginStatus);
    if (path === '/always-401') return send(401);
    if (path === '/slow' && state.hold && !state.valid.has(sent)) await state.hold;
    return send(state.valid.has(sent) ? 200 : 401);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const { sdk, api } = await loadSDK({
    store,
    baseURL: `http://127.0.0.1:${server.address().port}`,
    globals: { console: quiet },
  });
  await sdk.init('BR-test', 'test-secret');
  return { api, sdk, store, state, count };
}

const rejects401 = (promise) => assert.rejects(promise, (error) => error.response.status === 401);

test('requests that fail together share one new session and one re-login', { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  const responses = await Promise.all(Array.from({ length: 30 }, () => f.api.get('/data')));
  assert.ok(responses.every((response) => response.status === 200));
  assert.equal(f.count['/channel/init'], 1);
  assert.equal(f.count['/channel/login'], 1);
  assert.equal(f.count['/data'], 60);
});

test('an anonymous visitor gets a new session without a login', { timeout: 10000 }, async (t) => {
  const f = await fixture(t, { customer: '_gsVUUID_a_1' });
  assert.equal((await f.api.get('/data')).status, 200);
  assert.equal(f.count['/channel/init'], 1);
  assert.equal(f.count['/channel/login'], undefined);
});

test('a request rejected again with the new token fails instead of looping', { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  await rejects401(f.api.get('/always-401'));
  assert.equal(f.count['/always-401'], 2);
  assert.equal(f.count['/channel/init'], 1);
});

test('a 401 from /channel/init does not start another renewal, and a later request can recover', { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  f.state.initStatus = 401;
  await Promise.all(Array.from({ length: 10 }, () => rejects401(f.api.get('/data'))));
  assert.equal(f.count['/channel/init'], 1);
  f.state.initStatus = 200;
  assert.equal((await f.api.get('/data')).status, 200);
  assert.equal(f.count['/channel/init'], 2);
});

test('a 401 from the re-login does not start another renewal', { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  f.state.loginStatus = 401;
  await rejects401(f.api.get('/data'));
  assert.equal(f.count['/channel/init'], 1);
  assert.equal(f.count['/channel/login'], 1);
});

test('a 401 that arrives after the renewal reuses the new token', { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  let release;
  f.state.hold = new Promise((resolve) => { release = resolve; });
  const slow = f.api.get('/slow');
  while (!f.count['/slow']) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await f.api.get('/data')).status, 200);
  release();
  assert.equal((await slow).status, 200);
  assert.equal(f.count['/channel/init'], 1);
});

test('init calls made at the same time create one session', { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  await f.store.removeItem('lastInitTime');
  await Promise.all(Array.from({ length: 5 }, () => f.sdk.init('BR-test', 'test-secret')));
  assert.equal(f.count['/channel/init'], 1);
});
