import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createMockServer, DEFAULT_USERS, mockSite, type MockServer } from '@exponentialcms/mock';
import { BasketGoneError, CONTRACT_PIECES, CommerceError, KernelPieceMissingError, PriceChangedError, createCommerceClient, isBasketGone, toDecimal, type CommerceClient } from '../src/index.js';
import { createCommerceHandler, memoryBasketStore } from '../src/server.js';
import { ACCOUNT, BASE } from './helpers.js';

/**
 * The shop client over the API contract (feature set commerce, kernel PRs #420 and #422) against the mock's option
 * `commerce`: Shirt (object 100: 100.00 net + 19 %, option size), Book (101: 19.99 incl. VAT), Pen (102: 5.00, 7 %),
 * Not for sale (103). Bob (user 21) has 10 % discount; the payment gateway has a hosted https page.
 */
function contractMock(commerce: Record<string, unknown> = {}): MockServer {
  return createMockServer({
    site: mockSite({ users: [...DEFAULT_USERS, { id: 20, login: 'ada', name: 'Ada' }, { id: 21, login: 'bob', name: 'Bob' }] })
      .article({ id: 100, title: 'Shirt' })
      .article({ id: 101, title: 'Book' })
      .article({ id: 102, title: 'Pen' })
      .article({ id: 103, title: 'Not for sale' }),
    keys: [
      { key: 'token-20', userId: 20 },
      { key: 'token-21', userId: 21 },
      { key: 'expk_read', userId: 14, scopes: ['read'] },
    ],
    commerce: {
      products: {
        100: { price: '100.00', vatIncluded: false, options: [{ attribute: 'size', id: 2, value: 'Large', additional: '10.00' }] },
        101: { price: '19.99', vatIncluded: true },
        102: { price: '5.00', vatPercent: 7 },
      },
      discounts: { 21: 10 },
      payment: { redirectUrl: 'https://pay.example.test/session' },
      ...commerce,
    },
  } as Parameters<typeof createMockServer>[0]);
}

function nodeOf(mock: MockServer, contentId: number): number {
  const node = mock.store.mainNode(contentId);
  assert.ok(node, `content ${contentId} has a node`);
  return node.id;
}

function shopOf(mock: MockServer, options: { token?: string; paymentHosts?: string[] } = {}): CommerceClient {
  return createCommerceClient({
    baseUrl: BASE,
    fetch: mock.fetch,
    nodeIdOf: (contentId) => mock.store.mainNode(contentId)?.id ?? null,
    ...(options.token ? { auth: { headers: () => ({ Authorization: `Bearer ${options.token ?? ''}` }) } } : {}),
    ...(options.paymentHosts ? { paymentHosts: options.paymentHosts } : {}),
  });
}

test('contract: prices by node or content id, exact money from the contract\'s numbers, the discount of the user', async () => {
  const mock = contractMock();
  const shop = shopOf(mock);
  assert.deepEqual([...shop.pieces ?? []].sort(), [...CONTRACT_PIECES].sort());
  const byNode = await shop.productPrice({ nodeId: nodeOf(mock, 100) });
  assert.equal(byNode?.contentId, 100);
  assert.equal(byNode?.nodeId, nodeOf(mock, 100));
  assert.equal(byNode && toDecimal(byNode.unitGross), '119.00');
  assert.equal(byNode && toDecimal(byNode.unitNet), '100.00');
  assert.equal(byNode?.vatPercent, 19);
  assert.equal(byNode?.source, 'PRICE');
  const book = await shop.productPrice(101);
  assert.equal(book && toDecimal(book.unitNet), '16.80', '19.99 incl. 19 % is 16.7983 net, 16.80 in cents');
  assert.equal(await shop.productPrice(103), null, 'content without a price');
  assert.equal(await shop.productPrice({ nodeId: 99_999 }), null);
  const bob = await shopOf(mock, { token: 'token-21' }).productPrice(100);
  assert.equal(bob && toDecimal(bob.unitGrossDiscounted), '107.10');
  assert.equal(bob?.discountPercent, 10);
  assert.deepEqual((await shop.productPrices([100, 103, { nodeId: nodeOf(mock, 102) }])).map((p) => p.contentId), [100, 102]);
  const list = await shop.products({ limit: 2 });
  assert.equal(list.totalCount, 3);
  assert.deepEqual(list.nodes.map((p) => p.name), ['Book', 'Pen']);
  // what the contract does not have
  await assert.rejects(shop.productPrice(100, { country: 'AT' }), KernelPieceMissingError);
  await assert.rejects(shop.company(), (e: unknown) => e instanceof KernelPieceMissingError && e.piece === 'companies');
  await assert.rejects(shop.quotes(), (e: unknown) => e instanceof KernelPieceMissingError && e.piece === 'quotes');
  await assert.rejects(shop.setCountry({ country: 'DE' }), (e: unknown) => e instanceof KernelPieceMissingError && e.piece === 'basketTerms');
  await assert.rejects(shop.shippingMethods(), (e: unknown) => e instanceof KernelPieceMissingError && e.piece === 'shipping');
  await assert.rejects(shop.orderByReceipt('x'.repeat(20)), (e: unknown) => e instanceof KernelPieceMissingError && e.piece === 'receipts');
});

test('contract: an anonymous basket by its token: add, update, remove, the problems as the package\'s errors', async () => {
  const mock = contractMock();
  const shop = shopOf(mock);
  const { basket: empty, token } = await shop.createBasket();
  assert.ok(token && /^[0-9a-f]{32}\.[0-9a-f]{32}$/.test(token));
  assert.equal(empty.items.length, 0);
  assert.equal(empty.currency, 'EUR');
  const added = await shop.addItem({ token, contentId: 100, quantity: 2, options: [{ attribute: '100001', optionId: 2 }] });
  const item = added.items[0];
  assert.ok(item);
  assert.equal(item.contentId, 100);
  assert.equal(item.nodeId, nodeOf(mock, 100));
  assert.equal(toDecimal(item.price.unitGrossDiscounted), '130.90');
  assert.equal(toDecimal(item.lineGross), '261.80');
  assert.deepEqual(item.options.map((o) => [o.attribute, o.value, toDecimal(o.additional)]), [['size', 'Large', '10.00']]);
  assert.equal(toDecimal(added.totalGross), '261.80');
  assert.equal(toDecimal(added.totalVat), '41.80');
  assert.deepEqual(added.vat.map((v) => [v.percent, toDecimal(v.vat)]), [[19, '41.80']]);
  assert.equal(added.itemCount, 2);
  assert.equal((await shop.updateItem({ token, itemId: item.id, quantity: 1 })).items[0]?.quantity, 1);
  assert.equal((await shop.addItem({ token, nodeId: nodeOf(mock, 102) })).items.length, 2);
  assert.equal((await shop.removeItem({ token, itemId: item.id })).items.length, 1);
  // problems: a forged token and a missing one are the basket gone; a line of no basket is not found
  const forged = `${token.slice(0, 33)}${'0'.repeat(32)}`;
  await assert.rejects(shop.addItem({ token: forged, contentId: 100 }), (e: unknown) => e instanceof BasketGoneError && e.code === 'basket_token_invalid');
  await assert.rejects(shop.addItem({ contentId: 100 }), (e: unknown) => isBasketGone(e) && e instanceof CommerceError && e.code === 'basket_token_required');
  await assert.rejects(shop.removeItem({ token, itemId: 99_999 }), (e: unknown) => e instanceof CommerceError && e.code === 'not_found' && e.status === 404 && !isBasketGone(e));
  await assert.rejects(shop.addItem({ token, contentId: 100, options: [{ attribute: '100001', optionId: 9 }] }), (e: unknown) => e instanceof CommerceError && e.code === 'invalid' && e.status === 422);
  await assert.rejects(shop.addItem({ token, contentId: 100, options: [{ attribute: 'size', optionId: 2 }] }), TypeError);
  await assert.rejects(shop.addItem({ token, contentId: 100, quantity: 0 }), RangeError);
  assert.equal(await shop.basket({ token: forged }), null, 'a gone basket reads as null');
});

test('contract: checkout compares the total, then goes to the gateway\'s https page; the token is spent', async () => {
  const mock = contractMock();
  const shop = shopOf(mock, { paymentHosts: ['pay.example.test'] });
  const { token } = await shop.createBasket();
  assert.ok(token);
  const basket = await shop.addItem({ token, contentId: 100, quantity: 2 });
  // a total of its own: refused before anything is charged, and the checkout is cancelled
  await assert.rejects(shop.checkout({ token, account: ACCOUNT, expectedTotal: '1.00' }), (e: unknown) => e instanceof PriceChangedError && e.totalGross !== undefined && toDecimal(e.totalGross) === '238.00');
  assert.equal((await shop.basket({ token }))?.checkoutOrderId, null);
  const result = await shop.checkout({ token, account: ACCOUNT, expectedTotal: basket.totalGross, idempotencyKey: 'attempt-0001' });
  assert.ok(result.payment?.redirectUrl?.startsWith('https://pay.example.test/session?order='));
  assert.equal(result.order.status, 'AWAITING_PAYMENT');
  assert.equal(toDecimal(result.order.totalGross), '238.00');
  assert.equal(result.order.account?.place, 'Berlin');
  // a second click on the same basket: the same temporary order, the same page
  const again = await shop.checkout({ token, account: ACCOUNT, expectedTotal: basket.totalGross });
  assert.equal(again.order.id, result.order.id);
  const [order] = mock.commerceOrders();
  assert.equal(order?.temporary, true);
  assert.equal(order?.totalIncVat, 238);
  assert.equal(mock.completeCommercePayment(result.order.id), true);
  assert.equal(await shop.basket({ token }), null, 'checked out: the token is spent');
  // a gateway address outside the payment hosts is never followed
  const other = shopOf(mock, { paymentHosts: ['checkout.stripe.com'] });
  const second = await other.createBasket();
  await other.addItem({ token: second.token ?? '', contentId: 102 });
  const blocked = await other.checkout({ token: second.token ?? '', account: ACCOUNT, expectedTotal: '5.35' });
  assert.equal(blocked.payment?.redirectUrl, null);
  assert.ok(blocked.payment?.blockedRedirectUrl?.startsWith('https://pay.example.test/'));
  // without a gateway the order is placed; an empty basket is basket_empty
  const direct = shopOf(contractMock({ payment: null }));
  const third = await direct.createBasket();
  await assert.rejects(direct.checkout({ token: third.token ?? '', account: ACCOUNT, expectedTotal: '0.00' }), (e: unknown) => e instanceof CommerceError && e.code === 'basket_empty');
  await direct.addItem({ token: third.token ?? '', contentId: 102 });
  const placed = await direct.checkout({ token: third.token ?? '', account: ACCOUNT, expectedTotal: '5.35' });
  assert.equal(placed.payment, null);
  assert.equal(placed.order.status, 'PENDING');
});

test('contract: a signed-in user\'s basket, the merge of an anonymous one, the user\'s orders', async () => {
  const mock = contractMock({ payment: null });
  const anonymous = shopOf(mock);
  const bob = shopOf(mock, { token: 'token-21' });
  const { token } = await anonymous.createBasket();
  await anonymous.addItem({ token: token ?? '', contentId: 102, quantity: 3 });
  await bob.addItem({ contentId: 100 });
  const merged = await bob.mergeBasket(token ?? '');
  assert.deepEqual(merged.items.map((i) => [i.contentId, i.quantity]).sort(), [[100, 1], [102, 3]]);
  assert.equal(await anonymous.basket({ token: token ?? '' }), null, 'the anonymous basket is gone after the merge');
  const shirt = merged.items.find((i) => i.contentId === 100);
  assert.equal(shirt?.price.discountPercent, 10);
  assert.equal(shirt && toDecimal(shirt.price.unitGross), '119.00', 'the price before the discount');
  assert.equal(shirt && toDecimal(shirt.price.unitGrossDiscounted), '107.10');
  const placed = await bob.checkout({ account: ACCOUNT, expectedTotal: merged.totalGross });
  assert.equal(placed.order.status, 'PENDING');
  const orders = await bob.orders();
  assert.equal(orders.totalCount, 1);
  assert.equal(orders.nodes[0]?.status, 'PENDING');
  assert.equal(orders.nodes[0]?.statusName, 'Pending');
  const order = await bob.order(placed.order.id);
  assert.equal(order && toDecimal(order.totalGross), toDecimal(merged.totalGross));
  assert.equal(order?.items.length, 2);
  assert.equal(order?.account, null, 'the contract answers an order without the account');
  assert.equal(await shopOf(mock, { token: 'token-20' }).order(placed.order.id), null, 'another customer\'s order');
  await assert.rejects(anonymous.orders(), (e: unknown) => e instanceof CommerceError && e.code === 'unauthorized' && e.status === 401);
});

test('contract: the BFF keeps the token on the server and maps the contract\'s problems to codes', async () => {
  const mock = contractMock();
  const handler = createCommerceHandler({ commerce: shopOf(mock, { paymentHosts: ['pay.example.test'] }), store: memoryBasketStore() });
  let cookie = '';
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await handler(
      new Request(`${BASE}/api/shop${path}`, {
        method,
        headers: { ...(cookie ? { cookie } : {}), ...(method === 'GET' ? {} : { origin: BASE }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    assert.ok(response);
    for (const set of response.headers.getSetCookie()) cookie = set.split(';')[0] ?? '';
    return { status: response.status, json: (await response.json()) as Record<string, unknown> };
  };
  const added = await send('POST', '/basket/items', { nodeId: nodeOf(mock, 100), quantity: 2 });
  assert.equal(added.status, 200);
  assert.ok(!JSON.stringify(added.json).match(/[0-9a-f]{32}\.[0-9a-f]{32}/), 'the token is never in an answer');
  const basket = added.json['basket'] as { totalGross: { minor: number }; items: { id: number }[] };
  assert.equal(basket.totalGross.minor, 23800);
  assert.equal((await send('POST', '/basket/items', { contentId: 101 })).status, 200);
  assert.equal((await send('PATCH', '/basket/items/99999', { quantity: 1 })).json['error'], 'not_found');
  assert.equal((await send('PUT', '/basket/country', { country: 'DE' })).json['error'], 'kernel_piece_missing');
  const checkout = await send('POST', '/checkout', { account: ACCOUNT, expectedTotal: '1.00' });
  assert.equal(checkout.status, 409);
  assert.equal(checkout.json['error'], 'price_changed');
  const paid = await send('POST', '/checkout', { account: ACCOUNT, expectedTotal: '257.99' });
  assert.equal(paid.status, 200);
  assert.ok(String((paid.json['payment'] as { redirectUrl: string }).redirectUrl).startsWith('https://pay.example.test/'));
  // the basket's checkout runs: the session forgot its token, a new change makes a new basket
  assert.deepEqual((await send('GET', '/basket')).json, { basket: null });
});

/** A small check of a value against a JSON Schema of the reference document (type, required, properties, oneOf, $ref). */
function conforms(value: unknown, schema: Record<string, unknown>, components: Record<string, Record<string, unknown>>, path = '$'): string[] {
  const ref = schema['$ref'];
  if (typeof ref === 'string') return conforms(value, components[ref.replace('#/components/schemas/', '')] ?? {}, components, path);
  const oneOf = schema['oneOf'] as Record<string, unknown>[] | undefined;
  if (oneOf) return oneOf.some((s) => conforms(value, s, components, path).length === 0) ? [] : [`${path}: matches none of oneOf`];
  const types = schema['type'] === undefined ? [] : ([] as string[]).concat(schema['type'] as string | string[]);
  const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number' ? (Number.isInteger(value) ? 'integer' : 'number') : typeof value;
  if (types.length && !types.includes(actual) && !(actual === 'integer' && types.includes('number'))) return [`${path}: ${actual} is not ${types.join('|')}`];
  const errors: string[] = [];
  if (Array.isArray(schema['enum']) && !(schema['enum'] as unknown[]).includes(value)) errors.push(`${path}: ${JSON.stringify(value)} not in enum`);
  if (actual === 'object' && value && typeof value === 'object') {
    for (const name of (schema['required'] as string[] | undefined) ?? []) if (!(name in value)) errors.push(`${path}.${name}: missing`);
    const props = (schema['properties'] as Record<string, Record<string, unknown>> | undefined) ?? {};
    for (const [name, sub] of Object.entries(props)) if (name in value) errors.push(...conforms((value as Record<string, unknown>)[name], sub, components, `${path}.${name}`));
  }
  if (actual === 'array' && schema['items']) (value as unknown[]).forEach((v, i) => errors.push(...conforms(v, schema['items'] as Record<string, unknown>, components, `${path}[${i}]`)));
  return errors;
}

test('contract: the mock answers the reference OpenAPI document of @exponentialcms/api, problems included', async () => {
  const require = createRequire(import.meta.url);
  const document = JSON.parse(readFileSync(require.resolve('@exponentialcms/api/reference.openapi.json'), 'utf8')) as {
    paths: Record<string, Record<string, { responses: Record<string, { content?: Record<string, { schema: Record<string, unknown> }>; $ref?: string }> }>>;
    components: { schemas: Record<string, Record<string, unknown>> };
  };
  const mock = contractMock();
  const check = async (method: string, path: string, template: string, body?: unknown, headers: Record<string, string> = {}): Promise<Record<string, unknown>> => {
    const response = await mock.fetch(`${BASE}/api/content/v1${path}`, { method, headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const json = (await response.json()) as Record<string, unknown>;
    const operation = document.paths[template]?.[method.toLowerCase()];
    assert.ok(operation, `${method} ${template} is in the reference document`);
    // a success as the operation's schema; a refusal as a Problem. The kernel answers 409 and 422 the reference
    // document of the commerce operations does not list (they name no problems yet), so a refusal's status is not
    // looked up there; its code is any string for the same reason (basket_gone ... are not in the enum yet).
    const answer = operation.responses[String(response.status)];
    if (response.ok) assert.ok(answer, `${method} ${path}: the status ${response.status} is in the reference document`);
    const schema = response.ok ? answer?.content?.['application/json']?.schema : document.components.schemas['Problem'];
    assert.ok(schema);
    const problemSchema = response.ok ? schema : { ...schema, properties: { ...(schema['properties'] as Record<string, unknown>), code: { type: 'string' } } };
    assert.deepEqual(conforms(json, problemSchema, document.components.schemas), [], `${method} ${path}`);
    if (!response.ok) assert.equal(response.headers.get('content-type'), 'application/problem+json');
    return json;
  };
  const shirt = nodeOf(mock, 100);
  await check('GET', '/commerce/products?currency=USD', '/commerce/products');
  await check('GET', `/commerce/products/${shirt}`, '/commerce/products/{nodeId}');
  await check('GET', '/commerce/products/99999', '/commerce/products/{nodeId}');
  const created = await check('POST', '/commerce/basket', '/commerce/basket');
  const token = { 'X-Exponential-Basket': String(created['token']) };
  const added = await check('POST', '/commerce/basket/lines', '/commerce/basket/lines', { nodeId: shirt, quantity: 2, options: { 100001: 2 } }, token);
  const line = (added['lines'] as { id: number }[])[0]?.id ?? 0;
  await check('PATCH', `/commerce/basket/lines/${line}`, '/commerce/basket/lines/{lineId}', { quantity: 3 }, token);
  await check('POST', '/commerce/basket/lines', '/commerce/basket/lines', { nodeId: shirt, price: 1 }, token);
  await check('POST', '/commerce/basket/lines', '/commerce/basket/lines', { nodeId: shirt });
  await check('GET', '/commerce/basket', '/commerce/basket', undefined, token);
  await check('POST', '/commerce/checkout', '/commerce/checkout', { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' }, token);
  await check('POST', '/commerce/basket/lines', '/commerce/basket/lines', { nodeId: shirt }, token);
  await check('POST', '/commerce/checkout/cancel', '/commerce/checkout/cancel', undefined, token);
  await check('POST', '/commerce/checkout', '/commerce/checkout', { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' }, token);
  await check('POST', '/commerce/checkout/confirm', '/commerce/checkout/confirm', undefined, token);
  await check('DELETE', `/commerce/basket/lines/${line}`, '/commerce/basket/lines/{lineId}', undefined, { 'X-Exponential-Basket': `${'0'.repeat(32)}.${'0'.repeat(32)}` });
  const bob = { Authorization: 'Bearer token-21' };
  await check('POST', '/commerce/basket/lines', '/commerce/basket/lines', { nodeId: shirt }, bob);
  await check('POST', '/commerce/checkout', '/commerce/checkout', { firstName: 'Bob', lastName: 'B', email: 'bob@example.com' }, bob);
  if (mock.commerce) mock.commerce.payment = null;
  const placed = await check('POST', '/commerce/checkout/confirm', '/commerce/checkout/confirm', undefined, bob);
  await check('GET', '/commerce/orders', '/commerce/orders', undefined, bob);
  await check('GET', `/commerce/orders/${String(placed['orderId'])}`, '/commerce/orders/{orderId}', undefined, bob);
  await check('GET', '/commerce/orders', '/commerce/orders');
  await check('POST', '/commerce/wishlist/items', '/commerce/wishlist/items', { nodeId: shirt }, bob);
  await check('GET', '/commerce/wishlist', '/commerce/wishlist', undefined, bob);
  await check('POST', '/commerce/basket/lines', '/commerce/basket/lines', { nodeId: shirt }, { Authorization: 'Bearer expk_read' });
});
