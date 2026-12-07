# @exponentialcms/commerce

[![CI](https://github.com/se7enxweb/exponentialcms-commerce/actions/workflows/ci.yml/badge.svg)](https://github.com/se7enxweb/exponentialcms-commerce/actions/workflows/ci.yml)

The shop of an [Exponential](https://github.com/se7enxweb/exponential) site for any front end: products and prices,
the basket, checkout to the payment provider's page and order history over the kernel's API contract, and business
customers (company accounts, customer price lists, quotes and order approval) over a GraphQL proposal. The server is the authority for every price and total; this package never sends
one.

- `@exponentialcms/commerce`: exact money (integer minor units, the kernel's rounding modes, `Intl` formatting), VAT
  and discounts computed like the kernel, prices of `ezprice` and `ezmultiprice` fields, the shop client over the
  kernel's API contract (`createCommerceClient`: the feature set `commerce` through `@exponentialcms/api`), a client
  for business customers over the GraphQL proposal (`createGraphQLCommerceClient`, guarded by
  `KernelPieceMissingError`), and a framework-free basket store for the browser.
- `@exponentialcms/commerce/server`: a back end for front end (BFF) for the basket. The anonymous basket's token stays
  on the server; the browser holds an opaque HttpOnly cookie. Web `Request` to `Response`.
- `@exponentialcms/commerce/react`, `@exponentialcms/commerce/vue`: `useBasket(store)`.

> Status: 1.0.0, not published yet. Peers: `@exponentialcms/api` and `@exponentialcms/client` (and `react` or `vue`
> for their subpaths). No runtime dependencies.

```sh
npm install @exponentialcms/commerce @exponentialcms/api @exponentialcms/client
```

## The kernel's shop on the API contract

The kernel's API contract has the feature set `commerce` (se7enxweb/exponential#420: products, prices and the
customer's orders; #422: the basket with signed tokens, checkout through the shop's operations to the payment
gateway's page, the wish list). Until both are on the kernel's main branch a site needs that change; a site switches
the set on with `rest.ini [ApiOperationSettings] EnabledSetList[]=commerce`. The default client,
`createCommerceClient`, speaks it through the typed operations of `@exponentialcms/api`:

| On the contract (`CONTRACT_PIECES`) | Only in the GraphQL proposal (`KernelPieceMissingError` on the contract) |
|---|---|
| `products`, `productPrice`, `productPrices` (by node, or by content id through its main node) | a price for another country, a basket's country and currency (`basketTerms`) |
| the basket: `createBasket` (anonymous: a signed token), `basket`, `addItem`, `updateItem`, `removeItem` | a choice of shipping methods (`shipping`; the shop's shipping handler adds its cost to the totals) |
| `mergeBasket` at sign-in (a signed-in request that sends the token) | `orderByReceipt` and a receipt token (`receipts`) |
| `checkout`: the temporary order, the total compared, then placed or the gateway's https page | **B2B, no kernel PR:** companies, price lists, order approval, quotes (`companies`, `quotes`) |
| `orders`, `order`: the signed-in customer's own | |

Works on every site, without the shop API: reading `Price` (`ezprice`) and `[CurrencyPrice]` (`ezmultiprice`) values
as exact money, VAT for a visitor's country from your VAT rules with the kernel's rule order, gross, net, discounts,
line totals and VAT lines like `eZSimplePrice` and `eZOrder`, `[MathSettings]` rounding, option prices and `Intl`
formatting.

`docs/design.md` describes what the kernel has, the flows, the threat model, how the contract's answers map to the
package's values (section 6), and the GraphQL API proposed for the pieces the contract does not have.
`@exponentialcms/mock` answers both: option `commerce` (the contract, with the kernel's problems) and option `shop`
(the proposal). German: [docs/de/guide.md](docs/de/guide.md).

## Quick start: prices on a product page (works today)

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

## Quick start: a basket through your server (BFF)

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

## API

| Export | What it does |
|---|---|
| `money`, `parseMoney`, `cleanFloat`, `parseDecimal`, `toDecimal`, `toKernelAmount`, `currencyDigits` | exact amounts in minor units; kernel floats read without their noise |
| `addMoney`, `subtractMoney`, `sumMoney`, `multiplyMoney`, `compareMoney`, `equalsMoney`, `roundRatio`, `moneyRatio` | arithmetic, rounded once |
| `formatMoney(money, locale, options)` | `Intl.NumberFormat` with the currency |
| `kernelRound(value, { type, precision, target })` | `shop.ini [MathSettings]` rounding, exact |
| `priceWithVat`, `lineTotal`, `vatLines`, `totals` | VAT, discounts, line totals and invoice totals like the kernel |
| `vatForCountry`, `chooseVatRule` | the VAT rule choice of `eZDefaultVATHandler` |
| `readPrice`, `priceForCountry`, `readMultiPrice`, `multiPriceCurrencies`, `priceWithOptions` | prices of `ezprice`, `ezmultiprice` and option fields |
| `createCommerceClient({ baseUrl, apiKey, auth, siteaccess, fetch, paymentHosts, nodeIdOf })`, `.withHeaders()` | the API contract: products, prices, the basket, merge, checkout to the gateway's page, orders |
| `createGraphQLCommerceClient({ client, pieces, paymentHosts })` | the GraphQL proposal: the same, plus shipping methods, receipts, company, approval, quotes |
| `CommerceError`, `BasketGoneError`, `commerceErrorOf(error)`, `isBasketGone(error)`, `BASKET_GONE_CODES` | the refusals of both as one error with the contract's `code` (`basket_gone`, `checkout_running`, `invalid` ...) |
| `detectKernelPieces`, `requireKernelPiece`, `KERNEL_PIECES`, `CONTRACT_PIECES`, `KernelPieceMissingError` | which pieces a site offers |
| `PriceChangedError`, `isSafePaymentUrl`, `MAX_QUANTITY`, `BASKET_HEADER` | checkout refusals, payment address check, the token header |
| `createBasketStore({ endpoint, fetch })`, `BasketRequestError` | the browser's basket over the BFF |
| `/server`: `createCommerceHandler(options)`, `memoryBasketStore()`, `BasketStoreFullError` | the BFF routes (limits per visitor, address forwarding) and a token store capped per visitor |
| `/react`, `/vue`: `useBasket(store)` | the basket state in components |

## Security notes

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

## License

Available under the MIT License, the GNU Lesser General Public License v2.1 or later, or the GNU General Public
License v2.0 or later, at your choice: `MIT OR LGPL-2.1-or-later OR GPL-2.0-or-later`.

Copyright (c) 2026 7x (se7enx.com); Copyright (C) Exponential Foundation and 7x. See [LICENSING.md](LICENSING.md)
and the license texts [LICENSE-MIT](LICENSE-MIT), [LICENSE-LGPL-2.1-or-later](LICENSE-LGPL-2.1-or-later) and
[LICENSE-GPL-2.0-or-later](LICENSE-GPL-2.0-or-later).

The peer packages this one works with (`@exponentialcms/api`, `@exponentialcms/client`, React, Vue) come under their own licenses, which
apply to them as you install them.
