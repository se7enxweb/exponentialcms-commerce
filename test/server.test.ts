import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockServer } from '@exponentialcms/mock';
import { KERNEL_PIECES, createGraphQLCommerceClient, type CommerceClient, type KernelPieceName } from '../src/index.js';
import { BasketStoreFullError, createCommerceHandler, memoryBasketStore, type BasketTokenStore, type CommerceHandlerOptions } from '../src/server.js';
import { ACCOUNT, SKIP, clientOf, shopMock, shopOrders } from './helpers.js';

const ALL = new Set(Object.keys(KERNEL_PIECES) as KernelPieceName[]);
const ORIGIN = 'https://shop.example.com';
const COOKIE = '__Host-exp_basket';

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
  return { send, cookie: () => cookie, sessionId: () => cookie.split('=')[1] ?? '', setCookie: (c: string) => (cookie = c) };
}

function setup(options: { store?: BasketTokenStore; shop?: Record<string, unknown>; handler?: Partial<CommerceHandlerOptions> } = {}) {
  const mock = shopMock(options.shop);
  const store = options.store ?? memoryBasketStore();
  const handler = createCommerceHandler({ commerce: createGraphQLCommerceClient({ client: clientOf(mock), pieces: ALL }), store, ...options.handler });
  return { mock, store, handler };
}

test('server: memoryBasketStore expires entries, caps each owner, and never pushes out other owners', () => {
  let now = 0;
  const store = memoryBasketStore({ maxEntries: 3, maxPerOwner: 2, now: () => now });
  store.set('a1', 'ta1', 10, 'attacker');
  store.set('v1', 'tv1', 10, 'victim');
  store.set('a2', 'ta2', 10, 'attacker');
  // the attacker's third entry pushes out the attacker's own oldest, not the victim's
  store.set('a3', 'ta3', 10, 'attacker');
  assert.equal(store.get('a1'), undefined);
  assert.equal(store.get('v1'), 'tv1');
  // full: a new owner is refused instead of evicting anyone
  assert.throws(() => store.set('x1', 'tx1', 10, 'other'), BasketStoreFullError);
  assert.equal(store.get('v1'), 'tv1');
  // an existing entry can be replaced when full
  store.set('v1', 'tv1b', 10, 'victim');
  assert.equal(store.get('v1'), 'tv1b');
  // expired entries make room
  now = 11_000;
  assert.equal(store.get('v1'), undefined);
  store.set('x1', 'tx1', 10, 'other');
  assert.equal(store.get('x1'), 'tx1');
  store.delete('x1');
  assert.equal(store.get('x1'), undefined);
});

test('server: paths outside the base path are left alone; unknown routes are 404; __Host- needs Secure', async () => {
  const handler = createCommerceHandler({ commerce: createGraphQLCommerceClient({ client: clientOf(createMockServer({})) }), store: memoryBasketStore() });
  assert.equal(await handler(new Request(`${ORIGIN}/other`)), undefined);
  assert.equal(await handler(new Request(`${ORIGIN}/api/shopping`)), undefined);
  const missing = await handler(new Request(`${ORIGIN}/api/shop/nothing`));
  assert.equal(missing?.status, 404);
  assert.equal(missing?.headers.get('cache-control'), 'private, no-store');
  assert.throws(() => createCommerceHandler({ commerce: createGraphQLCommerceClient({ client: clientOf(createMockServer({})) }), store: memoryBasketStore(), secureCookie: false, cookieName: '__Host-x' }), TypeError);
});

test('server: a missing kernel piece answers 501 with its name', async () => {
  const handler = createCommerceHandler({ commerce: createGraphQLCommerceClient({ client: clientOf(createMockServer({})), pieces: new Set() }), store: memoryBasketStore() });
  const answer = await browser(handler).send('POST', '/basket/items', { contentId: 100 });
  assert.equal(answer.status, 501);
  assert.deepEqual(answer.json, { error: 'kernel_piece_missing', piece: 'basket' });
});

test('server: CSRF and tampering: origin, JSON only, size, price fields, unknown and duplicate fields are refused', async () => {
  const { handler } = setup();
  const evil = browser(handler, 'https://evil.example.org');
  assert.equal((await evil.send('POST', '/basket/items', { contentId: 100 })).json['error'], 'origin_refused');
  const noOrigin = await handler(new Request(`${ORIGIN}/api/shop/basket/items`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"contentId":100}' }));
  assert.equal(noOrigin?.status, 403);
  const b = browser(handler);
  assert.equal((await b.send('POST', '/basket/items', 'contentId=100', { 'content-type': 'application/x-www-form-urlencoded' })).status, 415);
  assert.equal((await b.send('POST', '/basket/items', '{', {})).json['error'], 'invalid_json');
  assert.equal((await b.send('POST', '/basket/items', [1])).json['error'], 'invalid_body');
  assert.equal((await b.send('POST', '/basket/items', { contentId: 100, quantity: 1, junk: 'x'.repeat(20_000) })).status, 413);
  for (const field of ['price', 'unitPrice', 'totalGross', 'discount', 'vatPercent', 'Total']) {
    assert.deepEqual((await b.send('POST', '/basket/items', { contentId: 100, [field]: 0.01 })).json, { error: 'price_fields_refused', field });
  }
  assert.deepEqual((await b.send('POST', '/basket/items', { contentId: 100, sneaky: 1 })).json, { error: 'unknown_field', field: 'sneaky' });
  assert.deepEqual((await b.send('POST', '/basket/items', { contentId: 100, options: [{ attribute: 'size', optionId: 2, additional: '0' }] })).json, { error: 'price_fields_refused', field: 'options.additional' });
  assert.deepEqual((await b.send('POST', '/basket/items', { contentId: 100, options: [{ attribute: 'size', optionId: 2, color: 1 }] })).json, { error: 'unknown_field', field: 'options.color' });
  assert.equal(
    (await b.send('POST', '/basket/items', { contentId: 100, options: [{ attribute: 'size', optionId: 2 }, { attribute: 'size', optionId: 3 }] })).json['error'],
    'duplicate_option',
  );
  assert.equal((await b.send('POST', '/basket/items', { contentId: '100' })).json['error'], 'invalid_field');
  assert.equal(b.cookie(), '');
});

test('server: the body limit is counted on the stream (a chunked body without Content-Length)', async () => {
  const { handler } = setup({ handler: { maxBodyBytes: 64 } });
  const chunk = new TextEncoder().encode(`{"contentId":100,"pad":"${'x'.repeat(40)}`);
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      if (pulled > 50) controller.close();
      else controller.enqueue(chunk);
    },
  });
  const request = new Request(`${ORIGIN}/api/shop/basket/items`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body, duplex: 'half' } as RequestInit);
  assert.equal(request.headers.get('content-length'), null);
  const answer = await handler(request);
  assert.equal(answer?.status, 413);
  assert.ok(pulled < 50, `read ${pulled} chunks`);
});

test('server: an anonymous basket: the token never reaches the browser, the cookie is __Host- and HttpOnly', { skip: SKIP }, async () => {
  const { handler, store } = setup();
  const b = browser(handler);
  assert.deepEqual((await b.send('GET', '/basket')).json, { basket: null });
  const added = await b.send('POST', '/basket/items', { contentId: 100, quantity: 2 });
  assert.equal(added.status, 200);
  assert.match(added.headers.get('set-cookie') ?? '', /^__Host-exp_basket=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure$/);
  const token = await store.get(b.sessionId());
  assert.ok(token);
  assert.equal(added.text.includes(token ?? '-'), false);
  assert.equal(added.headers.get('cache-control'), 'private, no-store');
  const basket = added.json['basket'] as { itemCount: number; items: { id: number }[]; totalGross: { minor: number } };
  assert.equal(basket.totalGross.minor, 23800);
  assert.equal(((await b.send('PATCH', `/basket/items/${basket.items[0]?.id}`, { quantity: 3 })).json['basket'] as { itemCount: number }).itemCount, 3);
  assert.equal((await b.send('PUT', '/basket/country', { country: 'AT' })).status, 200);
  assert.equal(((await b.send('GET', '/basket')).json['basket'] as { totalGross: { minor: number } }).totalGross.minor, 36000);
  assert.deepEqual(((await b.send('GET', '/basket/shipping-methods')).json['methods'] as { id: string }[]).map((m) => m.id), ['dhl']);
  assert.equal((await b.send('PUT', '/basket/shipping', { methodId: 'dhl' })).status, 200);
  assert.deepEqual((await b.send('PUT', '/basket/currency', { currency: 'XXX' })).json, { error: 'invalid_input', reason: 'UNKNOWN_CURRENCY' });
  assert.deepEqual((await b.send('PUT', '/basket/currency', { currency: 'eur' })).json, { error: 'invalid_input' });
  assert.deepEqual((await b.send('POST', '/basket/items', { contentId: 103 })).json, { error: 'invalid_input', reason: 'NOT_A_PRODUCT' });
  assert.equal((await b.send('POST', '/basket/items', { contentId: 100, quantity: 5000 })).status, 400);
  assert.equal((await b.send('DELETE', '/basket/items/abc')).status, 404);
});

test('server: NOT_FOUND for an item or content never wipes the basket; a second tab removing an item', { skip: SKIP }, async () => {
  const { handler, store } = setup();
  const tab1 = browser(handler);
  const added = await tab1.send('POST', '/basket/items', { contentId: 100 });
  await tab1.send('POST', '/basket/items', { contentId: 101 });
  const itemId = (added.json['basket'] as { items: { id: number }[] }).items[0]?.id ?? 0;
  const sessionId = tab1.sessionId();
  const token = await store.get(sessionId);
  // the second tab shares the cookie and removes the item first
  const tab2 = browser(handler);
  tab2.setCookie(tab1.cookie());
  assert.equal((await tab2.send('DELETE', `/basket/items/${itemId}`)).status, 200);
  // the first tab changes the item that is gone: 404 not_found, and the basket and session stay
  const stale = await tab1.send('PATCH', `/basket/items/${itemId}`, { quantity: 2 });
  assert.deepEqual([stale.status, stale.json], [404, { error: 'not_found' }]);
  assert.equal(stale.headers.get('set-cookie'), null);
  assert.equal(await store.get(sessionId), token);
  assert.equal((await tab1.send('DELETE', `/basket/items/${itemId}`)).status, 404);
  // content that cannot be read is a plain not_found too
  const missing = await tab1.send('POST', '/basket/items', { contentId: 999 });
  assert.deepEqual([missing.status, missing.json], [404, { error: 'not_found' }]);
  assert.equal(((await tab1.send('GET', '/basket')).json['basket'] as { itemCount: number }).itemCount, 1);
  assert.equal(await store.get(sessionId), token);
});

test('server: only BASKET_NOT_FOUND replaces the token (once); an item change on a gone basket ends the session', { skip: SKIP }, async () => {
  const store = memoryBasketStore();
  const { handler } = setup({ store });
  const b = browser(handler);
  await b.send('POST', '/basket/items', { contentId: 100 });
  const sessionId = b.sessionId();
  // the site forgot the basket (expired): the next add gets a new basket under the same session
  await store.set(sessionId, 'q'.repeat(43), 60);
  const again = await b.send('POST', '/basket/items', { contentId: 101 });
  assert.equal(again.status, 200);
  assert.equal((again.json['basket'] as { itemCount: number }).itemCount, 1);
  assert.equal(b.sessionId(), sessionId);
  // a change of an item of a gone basket answers basket_gone and clears the session
  await store.set(sessionId, 'r'.repeat(43), 60);
  const gone = await b.send('PATCH', '/basket/items/1', { quantity: 2 });
  assert.deepEqual([gone.status, gone.json], [404, { error: 'basket_gone' }]);
  assert.match(gone.headers.get('set-cookie') ?? '', /Max-Age=0/);
  assert.equal(await store.get(sessionId), undefined);
  // a read of a gone basket answers null and clears the cookie
  await b.send('POST', '/basket/items', { contentId: 100 });
  await store.set(b.sessionId(), 's'.repeat(43), 60);
  const read = await b.send('GET', '/basket');
  assert.deepEqual(read.json, { basket: null });
  assert.match(read.headers.get('set-cookie') ?? '', /Max-Age=0/);
});

test('server: session fixation: a cookie id the handler did not issue is never adopted', { skip: SKIP }, async () => {
  const { handler, store } = setup();
  const planted = 'P'.repeat(43);
  const victim = browser(handler);
  victim.setCookie(`${COOKIE}=${planted}`);
  assert.deepEqual((await victim.send('GET', '/basket')).json, { basket: null });
  await victim.send('POST', '/basket/items', { contentId: 100 });
  assert.notEqual(victim.sessionId(), planted);
  assert.equal(await store.get(planted), undefined);
  victim.setCookie(`${COOKIE}=../../etc`);
  assert.deepEqual((await victim.send('GET', '/basket')).json, { basket: null });
});

test('server: one browser store makes one basket even when its first changes are sent at once', { skip: SKIP }, async () => {
  const { handler, mock } = setup();
  const b = browser(handler);
  // the browser store sends one change at a time; this is what it sends for three quick clicks
  for (const contentId of [100, 101, 102]) await b.send('POST', '/basket/items', { contentId });
  const first = b.sessionId();
  assert.equal(((await b.send('GET', '/basket')).json['basket'] as { itemCount: number }).itemCount, 3);
  // two requests that find the session's basket gone at once share one new basket
  const store = memoryBasketStore();
  const s2 = setup({ store });
  const c = browser(s2.handler);
  await c.send('POST', '/basket/items', { contentId: 100 });
  await store.set(c.sessionId(), 'g'.repeat(43), 60);
  const [x, y] = await Promise.all([c.send('POST', '/basket/items', { contentId: 101 }), c.send('POST', '/basket/items', { contentId: 102 })]);
  assert.equal((x.json['basket'] as { id: string }).id, (y.json['basket'] as { id: string }).id);
  assert.ok(first);
  assert.equal(shopOrders(mock).length, 0);
});

test('server: per-client limits, the store cap per client, and forwarding the visitor address', { skip: SKIP }, async () => {
  let now = 0;
  const { handler } = setup({ handler: { clientAddress: (r) => r.headers.get('x-test-ip') ?? undefined, rateLimits: { basketsPerMinute: 2, requestsPerMinute: 6 }, now: () => now } });
  const fresh = () => browser(handler);
  const ip = { 'x-test-ip': '198.51.100.7' };
  assert.equal((await fresh().send('POST', '/basket/items', { contentId: 100 }, ip)).status, 200);
  assert.equal((await fresh().send('POST', '/basket/items', { contentId: 100 }, ip)).status, 200);
  assert.deepEqual((await fresh().send('POST', '/basket/items', { contentId: 100 }, ip)).json, { error: 'rate_limited' });
  // another client is not affected
  assert.equal((await fresh().send('POST', '/basket/items', { contentId: 100 }, { 'x-test-ip': '203.0.113.9' })).status, 200);
  for (let i = 0; i < 3; i++) await fresh().send('GET', '/basket', undefined, ip);
  assert.equal((await fresh().send('GET', '/basket', undefined, ip)).status, 429);
  now = 61_000;
  assert.equal((await fresh().send('GET', '/basket', undefined, ip)).status, 200);

  // the store's per-client cap: one client's sessions push out only its own
  const store = memoryBasketStore({ maxPerOwner: 2 });
  const s = setup({ store, handler: { clientAddress: (r) => r.headers.get('x-test-ip') ?? undefined, rateLimits: false } });
  const victim = browser(s.handler);
  await victim.send('POST', '/basket/items', { contentId: 100 }, { 'x-test-ip': '192.0.2.1' });
  for (let i = 0; i < 5; i++) await browser(s.handler).send('POST', '/basket/items', { contentId: 100 }, ip);
  assert.ok(await store.get(victim.sessionId()));

  // forwardClientAddress: the site counts the visitor, with a key that has shop:proxy
  const mock = shopMock({ basketsPerMinute: 1 });
  const keyed = createGraphQLCommerceClient({ client: clientOf(mock, 'expk_bff'), pieces: ALL });
  const forwarding = createCommerceHandler({ commerce: keyed, store: memoryBasketStore(), clientAddress: (r) => r.headers.get('x-test-ip') ?? undefined, forwardClientAddress: true, rateLimits: false });
  assert.equal((await browser(forwarding).send('POST', '/basket/items', { contentId: 100 }, { 'x-test-ip': '198.51.100.1' })).status, 200);
  assert.equal((await browser(forwarding).send('POST', '/basket/items', { contentId: 100 }, { 'x-test-ip': '198.51.100.2' })).status, 200);
  assert.equal((await browser(forwarding).send('POST', '/basket/items', { contentId: 100 }, { 'x-test-ip': '198.51.100.1' })).status, 429);
});

test('server: checkout ends the anonymous basket; a changed total is 409 with the new total', { skip: SKIP }, async () => {
  const { handler, mock } = setup();
  const b = browser(handler);
  assert.equal((await b.send('POST', '/checkout', { account: ACCOUNT, expectedTotal: '1.00' })).json['error'], 'empty_basket');
  await b.send('POST', '/basket/items', { contentId: 100 });
  const changed = await b.send('POST', '/checkout', { account: { ...ACCOUNT, country: 'AT' }, expectedTotal: '119.00' });
  assert.equal(changed.status, 409);
  assert.equal((changed.json['totalGross'] as { minor: number }).minor, 12000);
  assert.equal((await b.send('POST', '/checkout', { account: { ...ACCOUNT, admin: true }, expectedTotal: '119.00' })).json['field'], 'account.admin');
  const placed = await b.send('POST', '/checkout', { account: ACCOUNT, expectedTotal: '119.00', idempotencyKey: 'bff-order-01' });
  assert.equal(placed.status, 200, placed.text);
  assert.ok(placed.json['receiptToken']);
  assert.match(placed.headers.get('set-cookie') ?? '', /Max-Age=0/);
  assert.equal(shopOrders(mock).length, 1);
  assert.deepEqual((await b.send('GET', '/basket')).json, { basket: null });
  assert.equal((await b.send('GET', '/orders')).status, 401);
});

test('server: a signed-in user: merge only this session\'s basket, orders and IDOR as 404', { skip: SKIP }, async () => {
  const mock = shopMock();
  const users: Record<string, CommerceClient> = {
    ada: createGraphQLCommerceClient({ client: clientOf(mock, 'token-20'), pieces: ALL }),
    bob: createGraphQLCommerceClient({ client: clientOf(mock, 'token-21'), pieces: ALL }),
  };
  const store = memoryBasketStore();
  const handler = createCommerceHandler({
    commerce: createGraphQLCommerceClient({ client: clientOf(mock), pieces: ALL }),
    store,
    // the application's own sign-in (here a header); never trust such a header in production
    userCommerce: (request) => users[request.headers.get('x-test-user') ?? ''],
  });
  const b = browser(handler);
  await b.send('POST', '/basket/items', { contentId: 101, quantity: 2 });
  const ada = { 'x-test-user': 'ada' };
  assert.equal((await b.send('POST', '/basket/merge', {})).status, 401);
  // a planted cookie id merges nothing
  const other = browser(handler);
  other.setCookie(`${COOKIE}=${'Z'.repeat(43)}`);
  assert.equal(((await other.send('POST', '/basket/merge', {}, { 'x-test-user': 'bob' })).json['basket'] ?? null), null);
  const merged = await b.send('POST', '/basket/merge', {}, ada);
  assert.equal((merged.json['basket'] as { itemCount: number }).itemCount, 2);
  assert.match(merged.headers.get('set-cookie') ?? '', /Max-Age=0/);
  const mine = await b.send('GET', '/basket', undefined, ada);
  const total = (mine.json['basket'] as { totalGross: { minor: number } }).totalGross.minor;
  const placed = await b.send('POST', '/checkout', { account: ACCOUNT, expectedTotal: (total / 100).toFixed(2) }, ada);
  const id = (placed.json['order'] as { id: number }).id;
  assert.equal((await b.send('GET', '/orders?limit=5', undefined, ada)).json['totalCount'], 1);
  assert.equal((await b.send('GET', `/orders/${id}`, undefined, ada)).status, 200);
  assert.equal((await b.send('GET', `/orders/${id}`, undefined, { 'x-test-user': 'bob' })).status, 404);
  assert.equal((await b.send('GET', '/orders/abc', undefined, ada)).status, 404);
  assert.equal((await b.send('POST', '/basket/merge', {}, ada)).status, 200);
});

test('server: errors never carry internal messages; onError sees them', async () => {
  const seen: unknown[] = [];
  const handler = createCommerceHandler({
    commerce: createGraphQLCommerceClient({
      client: {
        request: async (document: string) => {
          if (document.includes('basketCreate')) return { basketCreate: { token: 't'.repeat(43), basket: {} } } as never;
          throw new Error('secret upstream detail');
        },
      },
    }),
    store: memoryBasketStore(),
    onError: (e) => seen.push(e),
  });
  const b = browser(handler);
  const answer = await b.send('POST', '/basket/items', { contentId: 1 });
  assert.deepEqual([answer.status, answer.json], [502, { error: 'upstream_error' }]);
  // an input error of the client (RangeError with a message) is a bare code too
  const range = await b.send('POST', '/basket/items', { contentId: -5 });
  assert.deepEqual([range.status, range.json], [400, { error: 'invalid_input' }]);
  assert.equal(range.text.includes('positive'), false);
  assert.equal(seen.length, 2);
});
