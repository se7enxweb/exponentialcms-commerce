import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockServer } from '@exponentialcms/mock';
import { KERNEL_PIECES, createCommerceClient, type CommerceClient, type KernelPieceName } from '../src/index.js';
import { createCommerceHandler, memoryBasketStore, type BasketTokenStore } from '../src/server.js';
import { ACCOUNT, SKIP, clientOf, shopMock, shopOrders } from './helpers.js';

const ALL = new Set(Object.keys(KERNEL_PIECES) as KernelPieceName[]);
const ORIGIN = 'https://shop.example.com';

/** A browser: keeps the cookie the BFF sets and sends JSON from the shop's origin. */
function browser(handler: (r: Request) => Promise<Response | undefined>, origin = ORIGIN) {
  let cookie = '';
  const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await handler(
      new Request(`${ORIGIN}/api/shop${path}`, {
        method,
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(method === 'GET' ? {} : { origin }),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      }),
    );
    assert.ok(response, `no answer for ${method} ${path}`);
    for (const set of response.headers.getSetCookie()) {
      const [pair] = set.split(';');
      cookie = pair?.endsWith('=') ? '' : (pair ?? '');
    }
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, json: JSON.parse(text) as Record<string, unknown> };
  };
  return { send, cookie: () => cookie, setCookie: (c: string) => (cookie = c) };
}

function setup(options: { user?: (r: Request) => CommerceClient | undefined; store?: BasketTokenStore; shop?: Record<string, unknown> } = {}) {
  const mock = shopMock(options.shop);
  const store = options.store ?? memoryBasketStore();
  const handler = createCommerceHandler({
    commerce: createCommerceClient({ client: clientOf(mock), pieces: ALL }),
    store,
    ...(options.user ? { userCommerce: options.user } : {}),
  });
  return { mock, store, handler };
}

test('server: memoryBasketStore expires entries and keeps at most maxEntries', () => {
  let now = 0;
  const store = memoryBasketStore({ maxEntries: 2, now: () => now });
  store.set('a', 'ta', 10);
  store.set('b', 'tb', 10);
  store.set('c', 'tc', 10);
  assert.equal(store.get('a'), undefined);
  assert.equal(store.get('c'), 'tc');
  now = 11_000;
  assert.equal(store.get('b'), undefined);
  store.delete('c');
  assert.equal(store.get('c'), undefined);
});

test('server: paths outside the base path are left alone; unknown routes are 404', async () => {
  const handler = createCommerceHandler({ commerce: createCommerceClient({ client: clientOf(createMockServer({})) }), store: memoryBasketStore() });
  assert.equal(await handler(new Request(`${ORIGIN}/other`)), undefined);
  assert.equal(await handler(new Request(`${ORIGIN}/api/shopping`)), undefined);
  const missing = await handler(new Request(`${ORIGIN}/api/shop/nothing`));
  assert.equal(missing?.status, 404);
  assert.equal(missing?.headers.get('cache-control'), 'private, no-store');
});

test('server: a missing kernel piece answers 501 with its name', async () => {
  const handler = createCommerceHandler({ commerce: createCommerceClient({ client: clientOf(createMockServer({})), pieces: new Set() }), store: memoryBasketStore() });
  const b = browser(handler);
  const answer = await b.send('POST', '/basket/items', { contentId: 100 });
  assert.equal(answer.status, 501);
  assert.deepEqual(answer.json, { error: 'kernel_piece_missing', piece: 'basket' });
});

test('server: CSRF and tampering: origin, JSON only, size, price fields and unknown fields are refused', async () => {
  const { handler } = setup();
  const evil = browser(handler, 'https://evil.example.org');
  assert.equal((await evil.send('POST', '/basket/items', { contentId: 100 })).json['error'], 'origin_refused');
  // no Origin: only a same-origin fetch passes
  const noOrigin = await handler(new Request(`${ORIGIN}/api/shop/basket/items`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"contentId":100}' }));
  assert.equal(noOrigin?.status, 403);
  const b = browser(handler);
  assert.equal((await b.send('POST', '/basket/items', 'contentId=100', { 'content-type': 'application/x-www-form-urlencoded' })).status, 415);
  assert.equal((await b.send('POST', '/basket/items', '{', {})).json['error'], 'invalid_json');
  assert.equal((await b.send('POST', '/basket/items', [1])).json['error'], 'invalid_body');
  assert.equal((await b.send('POST', '/basket/items', { contentId: 100, quantity: 1, junk: 'x'.repeat(20_000) })).status, 413);
  for (const field of ['price', 'unitPrice', 'totalGross', 'discount', 'vatPercent', 'Total']) {
    const refused = await b.send('POST', '/basket/items', { contentId: 100, [field]: 0.01 });
    assert.deepEqual(refused.json, { error: 'price_fields_refused', field });
  }
  assert.deepEqual((await b.send('POST', '/basket/items', { contentId: 100, sneaky: 1 })).json, { error: 'unknown_field', field: 'sneaky' });
  assert.deepEqual((await b.send('POST', '/basket/items', { contentId: 100, options: [{ attribute: 'size', optionId: 2, additional: '0' }] })).json, { error: 'unknown_field', field: 'options.additional' });
  assert.equal((await b.send('POST', '/basket/items', { contentId: '100' })).json['error'], 'invalid_field');
  // nothing was created by any of these
  assert.equal(b.cookie(), '');
});

test('server: an anonymous basket: the token never reaches the browser, the cookie is HttpOnly', { skip: SKIP }, async () => {
  const { handler, store } = setup();
  const b = browser(handler);
  assert.deepEqual((await b.send('GET', '/basket')).json, { basket: null });
  const added = await b.send('POST', '/basket/items', { contentId: 100, quantity: 2 });
  assert.equal(added.status, 200);
  const setCookie = added.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^exp_basket=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure$/);
  const sessionId = b.cookie().split('=')[1] ?? '';
  const token = await store.get(sessionId);
  assert.ok(token);
  assert.equal(added.text.includes(token ?? '-'), false);
  assert.equal(added.headers.get('cache-control'), 'private, no-store');
  const basket = added.json['basket'] as { itemCount: number; items: { id: number }[]; totalGross: { minor: number } };
  assert.equal(basket.itemCount, 2);
  assert.equal(basket.totalGross.minor, 23800);
  const changed = await b.send('PATCH', `/basket/items/${basket.items[0]?.id}`, { quantity: 3 });
  assert.equal((changed.json['basket'] as { itemCount: number }).itemCount, 3);
  assert.equal((await b.send('PUT', '/basket/country', { country: 'AT' })).status, 200);
  assert.equal(((await b.send('GET', '/basket')).json['basket'] as { totalGross: { minor: number } }).totalGross.minor, 36000);
  assert.deepEqual(((await b.send('GET', '/basket/shipping-methods')).json['methods'] as { id: string }[]).map((m) => m.id), ['dhl']);
  assert.equal((await b.send('PUT', '/basket/shipping', { methodId: 'dhl' })).status, 200);
  assert.equal((await b.send('PUT', '/basket/currency', { currency: 'XXX' })).json['error'], 'invalid_input');
  assert.equal((await b.send('POST', '/basket/items', { contentId: 103 })).json['reason'], 'NOT_A_PRODUCT');
  assert.equal((await b.send('POST', '/basket/items', { contentId: 100, quantity: 5000 })).status, 400);
  assert.equal((await b.send('DELETE', `/basket/items/${basket.items[0]?.id}`)).status, 200);
  assert.equal((await b.send('DELETE', '/basket/items/999')).status, 404);
  assert.equal((await b.send('DELETE', '/basket/items/abc')).status, 404);
  // a forged cookie reads no basket
  const other = browser(handler);
  other.setCookie(`exp_basket=${'A'.repeat(43)}`);
  assert.deepEqual((await other.send('GET', '/basket')).json, { basket: null });
  other.setCookie('exp_basket=../../etc');
  assert.deepEqual((await other.send('GET', '/basket')).json, { basket: null });
});

test('server: two first changes at once share one basket', { skip: SKIP }, async () => {
  const { handler, mock } = setup();
  const b = browser(handler);
  await b.send('POST', '/basket/items', { contentId: 102 });
  const [one, two] = await Promise.all([b.send('POST', '/basket/items', { contentId: 100 }), b.send('POST', '/basket/items', { contentId: 101 })]);
  const ids = [one, two].map((r) => (r.json['basket'] as { id: string }).id);
  assert.equal(ids[0], ids[1]);
  assert.equal(((await b.send('GET', '/basket')).json['basket'] as { itemCount: number }).itemCount, 3);
  assert.equal(shopOrders(mock).length, 0);
});

test('server: an expired token is replaced on the next change', { skip: SKIP }, async () => {
  const store = memoryBasketStore();
  const { handler } = setup({ store });
  const b = browser(handler);
  await b.send('POST', '/basket/items', { contentId: 100 });
  const sessionId = b.cookie().split('=')[1] ?? '';
  store.set(sessionId, 'q'.repeat(43), 60);
  const again = await b.send('POST', '/basket/items', { contentId: 101 });
  assert.equal(again.status, 200);
  assert.equal((again.json['basket'] as { itemCount: number }).itemCount, 1);
  // a read of a dead token clears the cookie
  store.set(b.cookie().split('=')[1] ?? '', 'r'.repeat(43), 60);
  const read = await b.send('GET', '/basket');
  assert.deepEqual(read.json, { basket: null });
  assert.match(read.headers.get('set-cookie') ?? '', /Max-Age=0/);
});

test('server: checkout ends the anonymous basket; a changed total is 409 with the new total', { skip: SKIP }, async () => {
  const { handler, mock } = setup();
  const b = browser(handler);
  assert.equal((await b.send('POST', '/checkout', { account: ACCOUNT, expectedTotal: '1.00' })).json['error'], 'empty_basket');
  const added = await b.send('POST', '/basket/items', { contentId: 100 });
  const total = (added.json['basket'] as { totalGross: { minor: number; fractionDigits: number } }).totalGross;
  const changed = await b.send('POST', '/checkout', { account: { ...ACCOUNT, country: 'AT' }, expectedTotal: '119.00' });
  assert.equal(changed.status, 409);
  assert.equal((changed.json['totalGross'] as { minor: number }).minor, 12000);
  assert.equal((await b.send('POST', '/checkout', { account: { ...ACCOUNT, admin: true }, expectedTotal: '119.00' })).json['field'], 'account.admin');
  const placed = await b.send('POST', '/checkout', { account: ACCOUNT, expectedTotal: (total.minor / 100).toFixed(2), idempotencyKey: 'bff-order-01' });
  // the account was charged for AT by the refused attempt and is now DE again
  assert.equal(placed.status, 200, placed.text);
  assert.ok(placed.json['receiptToken']);
  assert.match(placed.headers.get('set-cookie') ?? '', /Max-Age=0/);
  assert.equal(shopOrders(mock).length, 1);
  assert.deepEqual((await b.send('GET', '/basket')).json, { basket: null });
  // orders need a signed-in user
  assert.equal((await b.send('GET', '/orders')).status, 401);
});

test('server: a signed-in user: merge at sign-in, orders and IDOR as 404', { skip: SKIP }, async () => {
  const mock = shopMock();
  const users: Record<string, CommerceClient> = {
    ada: createCommerceClient({ client: clientOf(mock, 'token-20'), pieces: ALL }),
    bob: createCommerceClient({ client: clientOf(mock, 'token-21'), pieces: ALL }),
  };
  const store = memoryBasketStore();
  const handler = createCommerceHandler({
    commerce: createCommerceClient({ client: clientOf(mock), pieces: ALL }),
    store,
    // the application's own sign-in (here a header); never trust such a header in production
    userCommerce: (request) => users[request.headers.get('x-test-user') ?? ''],
  });
  const b = browser(handler);
  await b.send('POST', '/basket/items', { contentId: 101, quantity: 2 });
  const ada = { 'x-test-user': 'ada' };
  assert.equal((await b.send('POST', '/basket/merge', {})).status, 401);
  const merged = await b.send('POST', '/basket/merge', {}, ada);
  assert.equal((merged.json['basket'] as { itemCount: number }).itemCount, 2);
  assert.match(merged.headers.get('set-cookie') ?? '', /Max-Age=0/);
  const mine = await b.send('GET', '/basket', undefined, ada);
  const total = (mine.json['basket'] as { totalGross: { minor: number } }).totalGross.minor;
  const placed = await b.send('POST', '/checkout', { account: ACCOUNT, expectedTotal: (total / 100).toFixed(2) }, ada);
  const id = (placed.json['order'] as { id: number }).id;
  const list = await b.send('GET', '/orders?limit=5', undefined, ada);
  assert.equal(list.json['totalCount'], 1);
  assert.equal((await b.send('GET', `/orders/${id}`, undefined, ada)).status, 200);
  assert.equal((await b.send('GET', `/orders/${id}`, undefined, { 'x-test-user': 'bob' })).status, 404);
  assert.equal((await b.send('GET', '/orders/abc', undefined, ada)).status, 404);
  // merge without an anonymous basket answers the user's basket
  assert.equal((await b.send('POST', '/basket/merge', {}, ada)).status, 200);
});

test('server: upstream failures answer 502 without details and are reported', async () => {
  const seen: unknown[] = [];
  const handler = createCommerceHandler({
    commerce: createCommerceClient({
      client: {
        request: async () => {
          throw new Error('secret upstream detail');
        },
      },
    }),
    store: memoryBasketStore(),
    onError: (e) => seen.push(e),
  });
  const b = browser(handler);
  const answer = await b.send('POST', '/basket/items', { contentId: 1 });
  assert.equal(answer.status, 502);
  assert.equal(answer.text.includes('secret'), false);
  assert.equal(seen.length, 1);
});
