// Runtime cases of @exponentialcms/commerce: run by exponentialcms-ci's runtime matrix in Node.js, Bun, Deno and
// workerd against its echo server. They use the built package and nothing but each runtime's own fetch, Request,
// Response, streams, Web Crypto and Intl: the contract client and the basket store over real HTTP, the BFF handler
// with the runtime's own Request and Response.
/* global fetch, Request, ReadableStream, TextEncoder */
import { CommerceError, createBasketStore, createCommerceClient, currencyDigits, formatMoney, parseMoney, priceWithVat, toDecimal } from '../../dist/esm/index.js';
import { createCommerceHandler, memoryBasketStore } from '../../dist/esm/server.js';

const ORIGIN = 'https://shop.example.com';

async function seen(base) {
  return (await (await fetch(`${base}/log`)).json()).map((r) => `${r.method} ${r.path}`);
}

async function reset(base) {
  await fetch(`${base}/log/reset`, { method: 'POST' });
}

const money = (amount) => parseMoney(amount, 'EUR');

/** A basket as a shop client answers it. */
function basketOf(items) {
  const total = money(items.reduce((sum, i) => sum + i.quantity * 10, 0).toFixed(2));
  return {
    id: '',
    currency: 'EUR',
    country: null,
    items: items.map((i) => ({ id: i.id, contentId: i.contentId, nodeId: null, name: `Product ${i.contentId}`, quantity: i.quantity, options: [], price: null, lineNet: total, lineGross: total })),
    itemCount: items.reduce((sum, i) => sum + i.quantity, 0),
    vat: [],
    subtotalNet: total,
    subtotalGross: total,
    shipping: null,
    totalNet: total,
    totalVat: money('0'),
    totalGross: total,
    notices: [],
    quoteId: null,
  };
}

/** An in-memory shop client: anonymous baskets by token, enough for the BFF's basket routes. */
function memoryShop() {
  const baskets = new Map();
  let next = 1;
  const of = (ref) => {
    const lines = baskets.get(ref?.token ?? '');
    if (!lines) throw new CommerceError(404, 'basket_gone', 'no such basket');
    return lines;
  };
  const shop = {
    pieces: undefined,
    withHeaders: () => shop,
    async createBasket() {
      const token = `runtime-token-${String(next++).padStart(8, '0')}`;
      baskets.set(token, []);
      return { basket: basketOf([]), token };
    },
    async basket(ref) {
      return baskets.has(ref?.token ?? '') ? basketOf(baskets.get(ref.token)) : null;
    },
    async addItem(input) {
      const lines = of(input);
      lines.push({ id: lines.length + 1, contentId: input.contentId, quantity: input.quantity ?? 1 });
      return basketOf(lines);
    },
  };
  return shop;
}

function handler() {
  return createCommerceHandler({ commerce: memoryShop(), store: memoryBasketStore() });
}

export default [
  {
    name: "the contract client with the runtime's own fetch passed as an option (a bare function, never called as a method)",
    async run({ base, assert }) {
      await reset(base);
      const shop = createCommerceClient({ baseUrl: base, siteaccess: 'site', fetch });
      const error = await assert.rejects(() => shop.createBasket());
      assert.ok(error instanceof CommerceError, `expected a CommerceError, got ${error?.name}: ${error?.message}`);
      assert.equal(error.status, 404);
      assert.equal(error.code, 'not_found');
      assert.ok((await seen(base)).includes('POST /api/content/v1/commerce/basket'), 'the request did not reach the server');
    },
  },
  {
    name: 'the contract client with the default fetch, a basket token header and an auth header source',
    async run({ base, assert }) {
      await reset(base);
      const shop = createCommerceClient({ baseUrl: `${base}/api/content/v1`, auth: { headers: () => ({ Authorization: 'Bearer runtime-test' }) } });
      const basket = await shop.basket({ token: 'abcdefghijklmnop.0123456789abcdef' }).catch((e) => e);
      assert.ok(basket instanceof CommerceError, `expected a CommerceError, got ${basket?.name}: ${basket?.message}`);
      assert.ok((await seen(base)).includes('GET /api/content/v1/commerce/basket'));
    },
  },
  {
    name: "the basket store over HTTP with the runtime's own fetch: an error answer becomes its code in the state, not an exception",
    async run({ base, assert }) {
      await reset(base);
      const store = createBasketStore({ endpoint: `${base}/shop/`, fetch });
      const state = await store.load();
      assert.equal(state.error, 'not found'); // the echo server's { error } of its 404
      assert.equal(state.loaded, false);
      assert.equal(state.pending, false);
      assert.ok((await seen(base)).includes('GET /shop/basket'));
    },
  },
  {
    name: 'the BFF: a new basket gets a random HttpOnly session cookie (Web Crypto); the token never reaches the browser',
    async run({ assert }) {
      const shop = handler();
      const response = await shop(
        new Request(`${ORIGIN}/api/shop/basket/items`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ contentId: 57, quantity: 2 }) }),
      );
      assert.ok(response, 'the handler did not answer its own route');
      assert.equal(response.status, 200);
      const cookie = response.headers.get('set-cookie') ?? '';
      assert.match(cookie, /^__Host-exp_basket=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax; Secure$/);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const body = await response.text();
      assert.ok(!body.includes('runtime-token'), 'the basket token reached the browser');
      assert.equal(JSON.parse(body).basket.itemCount, 2);

      const again = await shop(new Request(`${ORIGIN}/api/shop/basket`, { headers: { cookie: cookie.split(';')[0] } }));
      assert.equal((await again.json()).basket.itemCount, 2);
    },
  },
  {
    name: 'the BFF: a streamed body is counted on the stream and refused above the limit; a price field is refused',
    async run({ assert }) {
      const shop = createCommerceHandler({ commerce: memoryShop(), store: memoryBasketStore(), maxBodyBytes: 64 });
      const chunk = new TextEncoder().encode(`{"contentId":57,"pad":"${'x'.repeat(100)}"}`);
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(chunk);
          controller.close();
        },
      });
      const big = await shop(new Request(`${ORIGIN}/api/shop/basket/items`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body, duplex: 'half' }));
      assert.equal(big.status, 413);
      assert.equal((await big.json()).error, 'body_too_large');
      const priced = await shop(
        new Request(`${ORIGIN}/api/shop/basket/items`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ contentId: 57, price: 1 }) }),
      );
      assert.equal(priced.status, 400);
      assert.equal((await priced.json()).error, 'price_fields_refused');
    },
  },
  {
    name: 'the BFF: a change from another origin is refused; a path outside basePath is left to the next handler',
    async run({ assert }) {
      const shop = handler();
      const refused = await shop(new Request(`${ORIGIN}/api/shop/basket/items`, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{"contentId":57}' }));
      assert.equal(refused.status, 403);
      assert.equal((await refused.json()).error, 'origin_refused');
      assert.equal(await shop(new Request(`${ORIGIN}/elsewhere`)), undefined);
    },
  },
  {
    name: "money with the runtime's Intl: currency digits, exact VAT and formatting",
    async run({ assert }) {
      assert.equal(currencyDigits('EUR'), 2);
      assert.equal(currencyDigits('JPY'), 0);
      const price = priceWithVat(parseMoney('100', 'EUR'), { vatPercent: 19, vatIncluded: false });
      assert.equal(toDecimal(price.gross), '119.00');
      assert.match(formatMoney(price.gross, 'en-US'), /119\.00/);
    },
  },
];
