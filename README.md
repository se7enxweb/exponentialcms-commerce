# @exponentialcms/commerce

[![CI](https://github.com/se7enxweb/exponentialcms-commerce/actions/workflows/ci.yml/badge.svg)](https://github.com/se7enxweb/exponentialcms-commerce/actions/workflows/ci.yml) [![License: MIT OR LGPL-2.1-or-later OR GPL-2.0-or-later](https://img.shields.io/badge/license-MIT%20OR%20LGPL--2.1--or--later%20OR%20GPL--2.0--or--later-blue)](LICENSING.md)

The shop of an [Exponential](https://github.com/se7enxweb/exponential) site for any front end, for developers who
build a storefront in React, Vue, Next.js, Nuxt, Astro, SvelteKit or plain TypeScript: exact money with the kernel's
rounding, VAT per country, prices of `ezprice` and `ezmultiprice` fields, and a shop client for products, the
basket, checkout to the payment provider's page and order history over the kernel's API contract (the feature set
`commerce`). A back end for front end keeps the basket token on the server, and React and Vue hooks show the basket.
Business customers (company accounts, customer price lists, quotes, order approval) are not in the kernel; a second
client speaks a GraphQL proposal for them. The server is the authority for every price and total: this package
never sends one.

- `@exponentialcms/commerce`: money, VAT and prices; `createCommerceClient` (the API contract, through
  `@exponentialcms/api`); `createGraphQLCommerceClient` (the GraphQL proposal, guarded by `KernelPieceMissingError`);
  the errors; a framework-free basket store for the browser.
- `@exponentialcms/commerce/server`: the BFF for the basket, Web `Request` to `Response`. The anonymous basket's
  token stays on the server; the browser holds an opaque HttpOnly cookie.
- `@exponentialcms/commerce/react`, `@exponentialcms/commerce/vue`: `useBasket(store)`.

## Install

> Not on npm yet: until the first release, install from GitHub with
> `npm i github:se7enxweb/exponentialcms-commerce github:se7enxweb/exponentialcms-api github:se7enxweb/exponentialcms-client`.

```bash
npm i @exponentialcms/commerce @exponentialcms/api @exponentialcms/client
```

| Peer dependency | Version | Needed for |
|---|---|---|
| `@exponentialcms/api` | `^1.0.0` | always (the typed operations of the API contract) |
| `@exponentialcms/client` | `^1.0.0` | always (the GraphQL client and its errors) |
| `react` | `>=18` | `@exponentialcms/commerce/react` only (optional) |
| `vue` | `^3.4.0` | `@exponentialcms/commerce/vue` only (optional) |

No runtime dependencies. Node.js 20 or later, or any runtime with the standard `fetch`, `Request`, `Response` and Web
Crypto (see [Runtime compatibility](#runtime-compatibility)).

**What the site needs.** Exponential 6.0.15 or later (main) with the API contract's feature set `commerce` switched on
in the siteaccess; it is off by default:

```ini
# settings/siteaccess/<site>/rest.ini.append.php
[ApiOperationSettings]
EnabledSetList[]=commerce
```

The set has the product catalogue and prices (`commerce.products`, `commerce.product`), the signed-in customer's
orders (`commerce.orders`, `commerce.order`), the basket with signed tokens (`commerce.basket.create`, `.get`, `.add`,
`.update`, `.remove`), checkout through the shop's own operations to the payment gateway's page
(`commerce.checkout.start`, `.confirm`, `.cancel`) and the wish list (`commerce.wishlist.*`, used through
`@exponentialcms/api` directly). Basket and checkout need the policy `shop/buy`; an anonymous checkout needs
`shop.ini [ShopSettings] AllowGuestCheckout=true`. The money, VAT and price helpers work on every site, without the
set.

| On the contract (`CONTRACT_PIECES`) | Only in the GraphQL proposal (`KernelPieceMissingError` on the contract) |
|---|---|
| `products`, `productPrice`, `productPrices` (by node, or by content id through its main node) | a price for another country, a basket's country and currency (`basketTerms`) |
| the basket: `createBasket` (anonymous: a signed token), `basket`, `addItem`, `updateItem`, `removeItem` | a choice of shipping methods (`shipping`; the shop's shipping handler adds its cost to the totals) |
| `mergeBasket` at sign-in (a signed-in request that sends the token) | `orderByReceipt` and a receipt token (`receipts`) |
| `checkout`: the temporary order, the total compared, then placed or the gateway's https page | **B2B, not in the kernel:** companies, price lists, order approval, quotes (`companies`, `quotes`) |
| `orders`, `order`: the signed-in customer's own | |

## Quick start

Prices on a product page work on every site, without the shop API:

```ts
import { createClient } from '@exponentialcms/client';
import { formatMoney, priceForCountry, readPrice } from '@exponentialcms/commerce';

const client = createClient({ url: 'https://www.example.com' });
const { node } = await client.request<{ node: { content: { price: { price: number; incVat: number; exVat: number; vatPercent: number } | null } } }>(
  'query Product($id: Int!) { node(id: $id) { content { ... on Product { price { price incVat exVat vatPercent } } } } }',
  { id: 61 },
);
const price = readPrice(node.content.price, 'EUR');
const vatRules = [{ country: '*', vatPercent: 19 }, { country: 'AT', vatPercent: 20 }];
const forAustria = priceForCountry(node.content.price, 'EUR', { rules: vatRules, country: 'AT' });
console.log(price && formatMoney(price.gross, 'de-DE'), forAustria && formatMoney(forAustria.gross, 'de-AT'));
```

A basket through your own server (a back end for front end, BFF), over the feature set `commerce`:

```ts
// server (any framework with Web Request/Response)
import { createCommerceClient } from '@exponentialcms/commerce';
import { createCommerceHandler, memoryBasketStore } from '@exponentialcms/commerce/server';

const shop = createCommerceHandler({
  // the API contract, anonymous: each browser's basket token stays in the store below
  commerce: createCommerceClient({ baseUrl: 'https://www.example.com', paymentHosts: ['checkout.stripe.com'] }),
  store: memoryBasketStore(), // one process; use a shared store with several
  // userCommerce: (request) => createCommerceClient({ baseUrl, auth: session.auth }) for a signed-in user
  //   (an AuthStrategy of @exponentialcms/auth's BFF session: the user's own basket and orders)
});
export async function handle(request: Request): Promise<Response> {
  return (await shop(request)) ?? new Response('Not found', { status: 404 });
}
```

```tsx
// browser (React)
import { createBasketStore, formatMoney } from '@exponentialcms/commerce';
import { useBasket } from '@exponentialcms/commerce/react';

const basket = createBasketStore({ endpoint: '/api/shop' });

export function MiniBasket() {
  const { basket: b } = useBasket(basket);
  return <span>{b ? `${b.itemCount} items, ${formatMoney(b.totalGross, 'en-US')}` : 'Empty'}</span>;
}
export const BuyButton = ({ contentId }: { contentId: number }) => <button onClick={() => void basket.addItem(contentId)}>Add to basket</button>;
```

Vue: `const { state, store } = useBasket(createBasketStore())` from `@exponentialcms/commerce/vue`.

## API reference

Every export, with its signature and a type-checked example: **[docs/api-reference.md](docs/api-reference.md)**
(generated from the TSDoc comments by `npm run docs:api`). The main exports:

| Export | What it does |
|---|---|
| `money`, `parseMoney`, `cleanFloat`, `parseDecimal`, `toDecimal`, `toKernelAmount`, `currencyDigits` | exact amounts in minor units; kernel floats read without their noise |
| `addMoney`, `subtractMoney`, `sumMoney`, `multiplyMoney`, `compareMoney`, `equalsMoney`, `roundRatio`, `moneyRatio` | arithmetic, rounded once |
| `formatMoney(money, locale, options)` | `Intl.NumberFormat` with the currency |
| `kernelRound(value, { type, precision, target })` | `shop.ini [MathSettings]` rounding, exact |
| `priceWithVat`, `lineTotal`, `vatLines`, `totals` | VAT, discounts, line totals and invoice totals like the kernel |
| `vatForCountry`, `chooseVatRule` | the VAT rule choice of `eZDefaultVATHandler` |
| `readPrice`, `priceForCountry`, `readMultiPrice`, `multiPriceCurrencies`, `priceWithOptions` | prices of `ezprice`, `ezmultiprice` and option fields |
| `createCommerceClient(options)`, `.withHeaders()` | the API contract: products, prices, the basket, merge, checkout to the gateway's page, orders |
| `createGraphQLCommerceClient(options)` | the GraphQL proposal: the same, plus shipping methods, receipts, company, approval, quotes |
| `CommerceError`, `BasketGoneError`, `commerceErrorOf(error)`, `isBasketGone(error)`, `BASKET_GONE_CODES` | the refusals of both as one error with the contract's `code` |
| `detectKernelPieces`, `requireKernelPiece`, `KERNEL_PIECES`, `CONTRACT_PIECES`, `KernelPieceMissingError` | which pieces a site offers |
| `PriceChangedError`, `isSafePaymentUrl`, `MAX_QUANTITY`, `BASKET_HEADER` | checkout refusals, payment address check, the token header |
| `createBasketStore(options)`, `BasketRequestError` | the browser's basket over the BFF |
| `/server`: `createCommerceHandler(options)`, `memoryBasketStore()`, `BasketStoreFullError` | the BFF routes (limits per visitor, address forwarding) and a token store capped per visitor |
| `/react`, `/vue`: `useBasket(store)` | the basket state in components |

## Configuration

`createCommerceClient(options)`, the API contract:

| Option | Type | Default | What it does |
|---|---|---|---|
| `baseUrl` | `string` | required | the site (`https://www.example.com`) or its API (`.../api/content/v1`) |
| `siteaccess` | `string` | the site's default | sent as `X-Siteaccess` |
| `apiKey` | `string` | none (anonymous) | a personal API key, server only: scope `read` for reads, `edit` for basket changes |
| `auth` | `HeaderSource` | none | the credentials of each request (an `AuthStrategy` of `@exponentialcms/client`: a signed-in user's token) |
| `fetch` | `(input, init) => Promise<Response>` | `globalThis.fetch` | the fetch to use (a mock's in tests) |
| `headers` | `Record<string, string>` | none | sent with every request |
| `pieces` | `KernelPieces` | `CONTRACT_PIECES` | the pieces the site offers |
| `maxQuantity` | `number` | `999` | the largest quantity of one line accepted before sending |
| `paymentHosts` | `readonly string[]` | any https host | hosts a payment redirect may go to; others go to `blockedRedirectUrl` |
| `currency` | `string` | `'EUR'` | the currency of an empty basket (the contract answers none) |
| `nodeIdOf` | `(contentId) => number \| null` (or a promise) | `GET /content/{contentId}` | the main node of a content id |

`createGraphQLCommerceClient(options)`, the GraphQL proposal: `client` (required, an `ExponentialClient`), `pieces`
(default: none declared, the server answers), `maxQuantity` (999), `paymentHosts`, `headers`.

`createCommerceHandler(options)`, the BFF (`@exponentialcms/commerce/server`):

| Option | Type | Default | What it does |
|---|---|---|---|
| `commerce` | `CommerceClient` | required | the BFF's own client, for anonymous baskets |
| `store` | `BasketTokenStore` | required | where basket tokens are kept (`memoryBasketStore()` for one process) |
| `userCommerce` | `(request) => CommerceClient \| undefined` | none | the signed-in user's client for a request |
| `basePath` | `string` | `'/api/shop'` | where the routes live |
| `allowedOrigins` | `string[]` | the request's own origin | origins allowed to send changes |
| `cookieName` | `string` | `'__Host-exp_basket'` (`'exp_basket'` without `secureCookie`) | the session cookie |
| `ttlSeconds` | `number` | 30 days | how long a token is kept |
| `secureCookie` | `boolean` | `true` | `false` only for `http://localhost` in development |
| `maxBodyBytes` | `number` | `16384` | the largest request body, counted on the stream |
| `clientAddress` | `(request) => string \| undefined` | none (every visitor is one client) | the visitor address, for the limits |
| `forwardClientAddress` | `boolean` | `false` | pass `X-Forwarded-For` to the site (a key with the proposed scope `shop:proxy`) |
| `rateLimits` | `CommerceRateLimits \| false` | 10 baskets and 120 requests per client and minute | per-client limits |
| `onError` | `(error) => void` | none | sees the errors the browser gets only as a code |

`memoryBasketStore({ maxEntries, maxPerOwner })`: 10 000 entries, 20 per client. `createBasketStore({ endpoint,
fetch })`: `'/api/shop'`, `globalThis.fetch`. Details: [docs/guide.md](docs/guide.md).

## Errors

| Error | Thrown when |
|---|---|
| `CommerceError` (`status`, `code`, `errors`, `retryAfterSeconds`) | the site refused a call: the contract's problem code (`not_found`, `invalid`, `checkout_running`, `no_checkout`, `basket_empty`, `sign_in_required`, `unauthorized`, `rate_limited`, `internal`, `unavailable` ...) or the GraphQL proposal's reason in lower case |
| `BasketGoneError` (a `CommerceError`) | the basket itself is gone: `basket_gone` (expired, checked out, merged), `basket_token_invalid` (forged, or the site's secret changed), `basket_token_required` |
| `PriceChangedError` (`totalGross`) | at checkout, the server's total differs from the one the customer saw; nothing was charged |
| `KernelPieceMissingError` (`piece`, `signature`) | a call needs a piece the site does not offer (`basketTerms`, `shipping`, `receipts`, `companies`, `quotes` on the contract) |
| `BasketRequestError` (`status`, `code`) | the browser's basket store: the BFF answered an error code, or `network` |
| `BasketStoreFullError` | `memoryBasketStore` is full and will not push out other clients' baskets (the BFF answers 503 `busy`) |
| `RangeError`, `TypeError` | input refused before sending: a quantity out of range, a malformed id, currency, country or token |

The BFF answers the browser with codes only: `invalid_input`, `price_fields_refused`, `unknown_field`,
`origin_refused`, `rate_limited`, `basket_gone`, `not_found`, `checkout_running`, `no_checkout`, `empty_basket`,
`price_changed`, `sign_in_required`, `forbidden`, `kernel_piece_missing`, `busy`, `upstream_error`. The full map of the
kernel's problems to errors and BFF answers is in [docs/design.md](docs/design.md), section 6.

## Runtime compatibility

| Runtime | Supported | Tested in CI |
|---|---|---|
| Node.js | 20, 22, 24 | yes (unit tests, docs; runtime cases on 22) |
| Bun | 1.x | yes (runtime cases, Bun 1.4) |
| Deno | 2.x | yes (runtime cases, Deno 2.9) |
| Cloudflare Workers (workerd) | current | yes (runtime cases in workerd through Miniflare) |
| Vercel / Netlify edge, Deno Deploy | current | not tested in CI (the same standard `fetch`, `Request`, `Response` and Web Crypto as workerd and Deno) |
| Browsers (the basket store, the hooks) | current Chrome, Firefox, Safari, Edge | not tested in CI (standard `fetch` only; the hooks are tested with React 19 and Vue 3.5 under Node.js) |
| React | 18, 19 | React 19 in the unit tests |
| Vue | 3.4 or later | Vue 3.5 in the unit tests |
| TypeScript | 5.x (built with 5.9) | yes |
| Module formats | ESM and CommonJS, both typed | yes (publint, arethetypeswrong) |
| Exponential | 6.0.15 or later (main), feature set `commerce` switched on | against `@exponentialcms/mock`, which answers the set as the kernel does |

The runtime cases ([test/runtime/cases.mjs](test/runtime/cases.mjs)) run the contract client with each runtime's own
`fetch` over real HTTP, and the BFF handler with each runtime's `Request`, `Response`, streams and Web Crypto.

## Security

- **The server prices everything.** No call of the client and no route of the BFF takes a price, a total, a
  discount or a VAT rate; the BFF refuses a request body with such a field (`price_fields_refused`) or any field it
  does not know. Checkout sends only the total the customer saw (`expectedTotal`); the server compares it and refuses
  a changed one (`PriceChangedError`, BFF 409).
- **The basket token never reaches the browser.** It lives in the BFF's store under a random 256-bit session id; the
  cookie is `__Host-exp_basket` with `HttpOnly; SameSite=Lax; Secure; Path=/`. A cookie id the BFF did not issue is
  never adopted (no session fixation), and merge at sign-in takes only this browser's own basket. Basket answers are
  `Cache-Control: private, no-store`, `Vary: Cookie`, never with CDN tags.
- **CSRF:** every change needs an allowed `Origin` (or `Sec-Fetch-Site: same-origin`) and a JSON body; bodies are
  limited in size (16 KiB), counted on the stream.
- **Floods:** new baskets and requests are limited per visitor (`clientAddress`), and the token store caps entries per
  visitor and refuses rather than evicts when full. `forwardClientAddress` passes the visitor address to the site
  with a key that has the proposed scope `shop:proxy`.
- **IDOR:** orders are read through the signed-in user's client; the API answers 404 `not_found` for an order of
  another user or a temporary one, and the BFF answers 404. The contract's basket token is signed (HMAC): a forged one
  is `basket_token_invalid`.
- **Payment redirects:** only `https:` addresses without credentials are handed on, and only to `paymentHosts` when
  you list them; anything else goes to `blockedRedirectUrl`. Payment is confirmed server to server by the gateway,
  never by the browser. A retried checkout never places a second order: the contract keeps one temporary order per
  basket (a second attempt confirms the same one), the GraphQL proposal takes an idempotency key.
- **Errors:** the browser gets codes only (`invalid_input`, `upstream_error` ...), never an exception's message;
  `onError` sees the error. Never log request bodies: checkout carries personal data.

## Related packages

- [`@exponentialcms/api`](https://github.com/se7enxweb/exponentialcms-api): the typed operations of the API contract
  this client speaks (peer).
- [`@exponentialcms/client`](https://github.com/se7enxweb/exponentialcms-client): the GraphQL client (peer); content
  pages and their prices.
- [`@exponentialcms/auth`](https://github.com/se7enxweb/exponentialcms-auth): sign-in and the BFF session whose token
  makes `userCommerce`.
- [`@exponentialcms/mock`](https://github.com/se7enxweb/exponentialcms-mock): answers the feature set `commerce` and
  the GraphQL proposal in tests.
- [`@exponentialcms/react`](https://github.com/se7enxweb/exponentialcms-react),
  [`@exponentialcms/vue`](https://github.com/se7enxweb/exponentialcms-vue),
  [`@exponentialcms/next`](https://github.com/se7enxweb/exponentialcms-next): the framework packages the hooks and the
  BFF fit into.

## Documentation

| | |
|---|---|
| [Guide](docs/guide.md) | setup, pieces, money, VAT, the BFF, the browser store, checkout, orders, B2B, testing, troubleshooting |
| [Leitfaden (Deutsch)](docs/de/guide.md) | the guide in German |
| [Design](docs/design.md) | what the kernel has, the flows, the threat model, the GraphQL proposal, the contract's mapping |
| [API reference](docs/api-reference.md) | every export, generated from the source |
| [CHANGELOG](CHANGELOG.md) | what changed |

Exponential itself: [doc.exponential.earth](https://doc.exponential.earth/) and
[github.com/se7enxweb/exponential](https://github.com/se7enxweb/exponential) (the feature set `commerce`:
`doc/eng-us/headless/commerce.md`).

## Contributing

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). The checks before a pull request:

```bash
npm ci
npm run lint && npm run typecheck && npm test && npm run build && npm run check:cjs && npm run docs:check
```

## License

Available under the MIT License, the GNU Lesser General Public License v2.1 or later, or the GNU General Public
License v2.0 or later, at your choice: `MIT OR LGPL-2.1-or-later OR GPL-2.0-or-later`.

Copyright (c) 2026 7x (se7enx.com); Copyright (C) Exponential Foundation and 7x. See [LICENSING.md](LICENSING.md)
and the license texts [LICENSE-MIT](LICENSE-MIT), [LICENSE-LGPL-2.1-or-later](LICENSE-LGPL-2.1-or-later) and
[LICENSE-GPL-2.0-or-later](LICENSE-GPL-2.0-or-later).

The peer packages this one works with (`@exponentialcms/api`, `@exponentialcms/client`, React, Vue) come under their own licenses, which
apply to them as you install them.
