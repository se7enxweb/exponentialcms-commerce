import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { effectScope, nextTick } from 'vue';
import { KERNEL_PIECES, createBasketStore, createGraphQLCommerceClient, type BasketStore, type KernelPieceName } from '../src/index.js';
import { useBasket as useReactBasket } from '../src/react.js';
import { createCommerceHandler, memoryBasketStore } from '../src/server.js';
import { useBasket as useVueBasket } from '../src/vue.js';
import { ACCOUNT, SKIP, clientOf, shopMock } from './helpers.js';

const ORIGIN = 'https://shop.example.com';

/** A browser fetch over the BFF: same origin, the cookie kept like a browser does. */
function browserFetch(handler: (r: Request) => Promise<Response | undefined>) {
  let cookie = '';
  const calls: { method: string; url: string; body: string | undefined }[] = [];
  const fetch = async (input: string, init: RequestInit): Promise<Response> => {
    const headers = new Headers(init.headers);
    if (cookie) headers.set('cookie', cookie);
    headers.set('origin', ORIGIN);
    const body = typeof init.body === 'string' ? init.body : undefined;
    calls.push({ method: init.method ?? 'GET', url: input, body });
    const response = await handler(new Request(`${ORIGIN}${input}`, { method: init.method ?? 'GET', headers, ...(body === undefined ? {} : { body }) }));
    for (const set of response?.headers.getSetCookie() ?? []) cookie = set.split(';')[0] ?? '';
    return response ?? new Response('{}', { status: 404 });
  };
  return { fetch, calls };
}

function shopStore(): { store: BasketStore; calls: { method: string; url: string; body: string | undefined }[] } {
  const mock = shopMock();
  const handler = createCommerceHandler({
    commerce: createGraphQLCommerceClient({ client: clientOf(mock), pieces: new Set(Object.keys(KERNEL_PIECES) as KernelPieceName[]) }),
    store: memoryBasketStore(),
  });
  const { fetch, calls } = browserFetch(handler);
  return { store: createBasketStore({ endpoint: '/api/shop/', fetch }), calls };
}

test('store: changes run in order, send no prices, and checkout sends the total the customer saw', { skip: SKIP }, async () => {
  const { store, calls } = shopStore();
  let notified = 0;
  const stop = store.subscribe(() => (notified += 1));
  assert.deepEqual(store.getSnapshot(), { basket: null, loaded: false, pending: false, error: null });
  await store.load();
  assert.equal(store.getSnapshot().loaded, true);
  // three changes at once: the state follows the last answer
  const all = await Promise.all([store.addItem(100), store.addItem(101, 2), store.addItem(100, 1, [{ attribute: 'size', optionId: 2 }])]);
  assert.equal(all[2]?.basket?.itemCount, 4);
  assert.equal(store.getSnapshot().basket?.itemCount, 4);
  assert.equal(store.getSnapshot().pending, false);
  for (const call of calls) assert.equal(/price|total|vat|discount/i.test(call.body ?? ''), false);
  const first = store.getSnapshot().basket?.items[0];
  await store.updateItem(first?.id ?? 0, 2);
  await store.removeItem(store.getSnapshot().basket?.items[1]?.id ?? 0);
  await store.setCountry('DE');
  await store.setCurrency('EUR');
  assert.deepEqual((await store.shippingMethods()).map((m) => m.id), ['dhl']);
  await store.setShipping('dhl');
  // an error is kept as a code, the basket stays
  await store.addItem(103);
  assert.equal(store.getSnapshot().error, 'invalid_input');
  assert.ok(store.getSnapshot().basket);
  const result = await store.checkout(ACCOUNT, 'store-order-1');
  assert.ok(result.receiptToken);
  const sent = JSON.parse(calls.at(-1)?.body ?? '{}') as { expectedTotal: string };
  assert.equal(sent.expectedTotal, (result.order.totalGross.minor / 100).toFixed(2));
  assert.equal(store.getSnapshot().basket, null);
  await assert.rejects(store.checkout(ACCOUNT), /empty_basket/);
  stop();
  const before = notified;
  await store.load();
  assert.equal(notified, before);
});

test('store: a changed total reloads the basket; network errors become a code', { skip: SKIP }, async () => {
  const { store } = shopStore();
  await store.addItem(100);
  await assert.rejects(store.checkout({ ...ACCOUNT, country: 'AT' }), /price_changed/);
  assert.equal(store.getSnapshot().basket?.totalGross.minor, 12000);
  const offline = createBasketStore({
    fetch: async () => {
      throw new TypeError('fetch failed');
    },
  });
  await offline.load();
  assert.equal(offline.getSnapshot().error, 'network');
  const broken = createBasketStore({ fetch: async () => new Response('not json', { status: 500 }) });
  await broken.addItem(1);
  assert.equal(broken.getSnapshot().error, 'http_error');
});

test('react: useBasket renders the store state (server render) with the store', () => {
  const store = createBasketStore({ fetch: async () => new Response(JSON.stringify({ basket: null })) });
  let seen: ReturnType<typeof useReactBasket> | undefined;
  function Mini() {
    seen = useReactBasket(store);
    return createElement('span', null, seen.basket ? `${seen.basket.itemCount}` : 'Empty');
  }
  assert.equal(renderToString(createElement(Mini)), '<span>Empty</span>');
  assert.equal(seen?.store, store);
  assert.equal(seen?.loaded, false);
});

test('vue: useBasket follows the store and stops with its scope', async () => {
  let answer = { basket: null as unknown };
  const store = createBasketStore({ fetch: async () => new Response(JSON.stringify(answer)) });
  const scope = effectScope();
  const result = scope.run(() => useVueBasket(store));
  assert.ok(result);
  await store.load();
  await nextTick();
  assert.equal(result.state.value.loaded, true);
  scope.stop();
  answer = { basket: { itemCount: 9 } };
  await store.load();
  assert.equal(result.state.value.basket, null);
  // outside a scope it works too (no dispose)
  const loose = useVueBasket(store);
  assert.equal((loose.state.value.basket as { itemCount: number } | null)?.itemCount, 9);
});

test('store: one idempotency key per checkout attempt, sent again on a retry after a failure without an answer', async () => {
  const keys: string[] = [];
  let fail = 2;
  const basket = { id: 'b1', itemCount: 1, totalGross: { currency: 'EUR', minor: 1999, fractionDigits: 2 } };
  const store = createBasketStore({
    fetch: async (url, init) => {
      if (url.endsWith('/basket')) return new Response(JSON.stringify({ basket }));
      keys.push((JSON.parse(String(init.body)) as { idempotencyKey: string }).idempotencyKey);
      if (fail-- > 0) return fail === 1 ? new Response('{"error":"upstream_error"}', { status: 502 }) : Promise.reject(new TypeError('network'));
      return new Response(JSON.stringify({ receiptToken: 'r', order: {}, payment: null }));
    },
  });
  await store.load();
  await assert.rejects(store.checkout(ACCOUNT), /upstream_error/);
  await store.load();
  await assert.rejects(store.checkout(ACCOUNT), /network/);
  await store.load();
  await store.checkout(ACCOUNT);
  assert.equal(keys.length, 3);
  assert.equal(new Set(keys).size, 1);
  // a new attempt after success gets a new key
  await store.load();
  fail = 0;
  await store.checkout(ACCOUNT);
  assert.notEqual(keys.at(-1), keys[0]);
});
