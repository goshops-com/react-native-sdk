const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadSDK, storage, token } = require('./helpers/load-sdk.cjs');

async function searches(store) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, ...options });
    return { json: async () => ({ hits: [] }) };
  };
  const { sdk } = await loadSDK({ api: {}, store, globals: { fetch } });
  await sdk.searchV2('shoes', { projectId: 'project-a' });
  await sdk.searchPageV2('search-1', 2);
  await sdk.getSimilarProductsV2('sku-1', { projectId: 'project-a' });
  assert.deepEqual(calls.map((call) => new URL(call.url).pathname), ['/search', '/search/page', '/similar-products']);
  return calls.map((call) => ({ ...call.headers }));
}

test('direct searches send the session token', async () => {
  const session = token();
  for (const headers of await searches(storage({ 'goPersonalToken-v2': session }))) {
    assert.deepEqual(headers, { 'Content-Type': 'application/json', Authorization: `Bearer ${session}` });
  }
});

test('direct searches still work without a session or when storage fails', async () => {
  const broken = storage({ 'project-v2': 'project-a' });
  const read = broken.getItem;
  broken.getItem = async (key) => {
    if (key === 'goPersonalToken-v2') throw new Error('storage unavailable');
    return read(key);
  };
  for (const store of [storage(), broken]) {
    for (const headers of await searches(store)) {
      assert.deepEqual(headers, { 'Content-Type': 'application/json' });
    }
  }
});
