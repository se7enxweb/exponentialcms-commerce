# @exponentialcms/commerce: guide

This guide shows how to put the shop of an Exponential site in a front end: prices, the basket, checkout, orders and
business customers. Read `docs/design.md` for what the kernel offers today, the threat model and the proposed API.

## Setup

```sh
npm install @exponentialcms/commerce @exponentialcms/client
```

React and Vue are optional peers, needed only for `@exponentialcms/commerce/react` and `/vue`.

The package talks to the site through an `ExponentialClient`. Which client you give it decides whose basket it works
on: the BFF's own client (anonymous or a server key) works on anonymous baskets by token; a client with a user's
OAuth token works on that user's basket.

## Which pieces does the site have?

Exponential 6.0.15 has no shop in its GraphQL API. Every call that needs a proposed piece checks the pieces you give
it and throws `KernelPieceMissingError` (with `piece` and the proposed `signature`) when one is missing:

```ts
import { createCommerceClient, detectKernelPieces, KernelPieceMissingError } from '@exponentialcms/commerce';

const pieces = await detectKernelPieces(client); // introspection: needs a caller that may read the schema
const shop = createCommerceClient({ client, pieces });
try {
  await shop.addItem({ contentId: 57 });
} catch (error) {
  if (error instanceof KernelPieceMissingError) showClassicShopLink(error.piece);
}
```

Without `pieces` the client sends every call and the server's answer decides (a schema without the field answers a
validation error). Declare the pieces by hand (`new Set(['prices', 'basket'])`) on a site that refuses introspection.

## Money

Amounts are `{ currency, minor, fractionDigits }`: 19.99 EUR is `{ currency: 'EUR', minor: 1999, fractionDigits: 2 }`.
Never compute with floats:

```ts
import { addMoney, formatMoney, multiplyMoney, parseMoney, toDecimal } from '@exponentialcms/commerce';

const unit = parseMoney(19.989999999999998, 'EUR'); // a float of the kernel: 19.99 EUR
const three = multiplyMoney(unit, 3);              // 59.97 EUR
toDecimal(addMoney(three, parseMoney('0.03', 'EUR'))); // '60.00'
formatMoney(three, 'de-DE');                       // '59,97 €'
```

The kernel's `[MathSettings]` rounding (used for automatic currency prices) is `kernelRound`:

```ts
kernelRound('89.468543', { type: 'round', precision: 2, target: 99 }); // '89.99'
```

It follows `eZPHPMath` step by step, including the way `ceil` and `floor` lower the precision to the fraction digits a
value has (`ceil(89.4, 2, target 5)` is 89.5). It works on exact decimals; the kernel works on floats, which can differ
by one unit for a value that is not exact as a float (1.005).

## VAT and discounts

`priceWithVat` and `lineTotal` compute what `eZSimplePrice` and `eZOrder` compute: gross from net (or net from gross
when the stored price includes VAT), the discount percent, and a line total rounded once. An unknown VAT (`-1`, a
dynamic VAT type without a matching rule) counts as 0, as in the kernel. A line total is rounded to the currency's
digits; today's `eZOrder` rounds every line to two digits whatever the currency, which `kernelOrderRounding: true`
reproduces (EUR and USD agree either way).

VAT rules are not in the API. For a price shown before the basket knows the country, give your rules (the same as in
Setup > Shop > VAT rules) to `vatForCountry` or `priceForCountry`; the choice follows `eZDefaultVATHandler` (exact
country before `*`, listed category before none, first rule wins a tie, no match is 0 %).

The `Price.vatPercent` the API answers is computed for the API caller, not for your visitor: an anonymous API request
has no country, so it is the rule of `*` (or -1). Recompute it for the visitor's country, or use the proposed
`productPrice(country:)`.

## Prices of content

```ts
import { readMultiPrice, readPrice, priceWithOptions } from '@exponentialcms/commerce';

readPrice({ price: 119, incVat: 119, exVat: 100, vatPercent: 19 }, 'EUR'); // stored, net, gross, vatIncluded
readMultiPrice(fieldValue, 'USD');          // a custom price is preferred over an automatic one
priceWithOptions(base, optionList, [2]);    // plus the additionalPrice of chosen options
```

The currency of an `ezprice` field is the site locale's currency; the value does not carry it.

## The basket through a BFF

Run the basket through your server. The browser never holds the basket token: script injected into a page cannot
steal the basket, and the server is the only party that can change it.

```ts
import { createCommerceHandler, memoryBasketStore } from '@exponentialcms/commerce/server';

const handler = createCommerceHandler({
  commerce: createCommerceClient({ client: shopClient, pieces }),
  store: memoryBasketStore(),
  userCommerce: async (request) => {
    const session = await auth.session(request);              // e.g. @exponentialcms/auth/server
    return session ? createCommerceClient({ client: userClient(session), pieces }) : undefined;
  },
  allowedOrigins: ['https://shop.example.com'],
});
```

Routes under `basePath` (default `/api/shop`):

| Route | Body | Answer |
|---|---|---|
| `GET /basket` | | `{ basket }` (null without one) |
| `POST /basket/items` | `{ contentId, quantity?, options? }` | `{ basket }` |
| `PATCH /basket/items/:id` | `{ quantity }` (0 removes) | `{ basket }` |
| `DELETE /basket/items/:id` | | `{ basket }` |
| `PUT /basket/country`, `/basket/currency`, `/basket/shipping` | `{ country }`, `{ currency }`, `{ methodId }` | `{ basket }` |
| `GET /basket/shipping-methods` | | `{ methods }` |
| `POST /basket/merge` | `{}` | `{ basket }` (signed in; moves the anonymous basket in) |
| `POST /checkout` | `{ account, expectedTotal, idempotencyKey? }` | `{ order, receiptToken, payment }` |
| `GET /orders?limit&offset`, `GET /orders/:id` | | the signed-in user's orders |

Errors are JSON `{ error }`: `origin_refused` (403), `json_required` (415), `body_too_large` (413),
`price_fields_refused`, `unknown_field` and `duplicate_option` (400, with `field`), `invalid_input` (400, with the
server's `reason` when it gave one; never a message), `not_found` (404: an item or content), `basket_gone` (404: the
basket itself), `sign_in_required` (401), `price_changed` (409, with `totalGross`), `rate_limited` (429), `busy` (503:
the token store is full), `kernel_piece_missing` (501, with `piece`), `upstream_error` (502).

`memoryBasketStore({ maxEntries, maxPerOwner })` keeps tokens in one process. With several instances, implement
`BasketTokenStore` (`get`, `set` with a TTL and the owner, `delete`) over Redis or your database; keep the rule that
one owner's entries never push out another's. Give the handler `clientAddress(request)` (your server's view of the
visitor's address) so limits (`rateLimits: { basketsPerMinute, requestsPerMinute }`) and the store's cap count
visitors; with `forwardClientAddress: true` and a key that has the proposed scope `shop:proxy`, the site counts them
too.

The token is replaced only when the site says the basket itself is gone (`NOT_FOUND` with `reason:
BASKET_NOT_FOUND`, or a null basket): an add or a country change then goes to a new basket; an item change answers
`basket_gone`. A `NOT_FOUND` for an item (another tab removed it) or content never touches the basket. A cookie id the
handler has no basket for is never adopted: a new basket always gets a new id. The browser store sends one change at a
time, so a page creates one basket; two tabs whose very first changes cross can create two (the cookie set last wins,
the other basket expires unused).

Call `POST /basket/merge` right after a sign-in: the anonymous basket's items move into the user's basket and the
token is forgotten.

## The basket in the browser

```ts
import { createBasketStore } from '@exponentialcms/commerce';

const basket = createBasketStore({ endpoint: '/api/shop' });
basket.subscribe(render);
await basket.load();
await basket.addItem(57, 2, [{ attribute: 'size', optionId: 2 }]);
const result = await basket.checkout(account); // sends basket.totalGross as expectedTotal
location.assign(result.payment?.redirectUrl ?? `/receipt/${result.receiptToken}`);
```

Changes run one after another, so the state always shows the server's last answer. An error is kept as a code in
`state.error`; `price_changed` at checkout reloads the basket so the customer sees the new total before trying again.

React: `useBasket(store)` (useSyncExternalStore; loads once on mount). Vue: `useBasket(store)` returns `state` (a
shallow ref) and stops listening with the component's scope.

## Checkout and payment

`checkout` needs the account data (name, e-mail, address, country) and the total the customer saw. The server
re-prices the basket for the delivery country; when the total differs it refuses with `PriceChangedError`. Each
checkout carries an idempotency key (generated when you give none; the browser store makes one per attempt and sends
it again when it retries after a network error or a 5xx); send the same key again after a timeout and the
same order comes back, with its original payment step, instead of a second one.

The answer's `payment` is the step the site's gateway asks for: a `redirectUrl` (only `https:`; anything else is moved
to `blockedRedirectUrl` and must not be followed; with `paymentHosts` only those hosts pass) or a `clientSecret` for an
embedded form. The order becomes paid when
the provider confirms it to the site, server to server (a gateway callback or a signed webhook); a return to your
front end only shows the receipt. Use `safeRedirectPath` of `@exponentialcms/client` for any return path you accept.

## Orders

`shop.orders({ limit, offset })` lists the signed-in user's orders (summaries), `shop.order(id)` reads one (null
when the caller may not read it: the API answers NOT_FOUND for another user's order), `shop.orderByReceipt(token)`
reads the order of a receipt token, the only way an anonymous buyer sees an order again.

## Business customers

- `shop.company()`: the caller's company, role (BUYER, APPROVER, ADMIN), approval limit and price list.
- Prices from a company price list come with `source: 'PRICE_LIST'`; discounts of the kernel's discount rules show
  as `discountPercent`.
- An order of a BUYER above the approval limit is `AWAITING_APPROVAL`; `shop.approveOrder(id, approve)` by an
  APPROVER or ADMIN of the company (never the buyer) moves it on.
- `shop.requestQuote({ note })` turns the basket into a quote; once the shop offers prices, `shop.acceptQuote(id)`
  fills the basket at the offered prices (`source: 'QUOTE'`).

## Testing with the mock

```ts
import { createMockServer, mockSite } from '@exponentialcms/mock';

const mock = createMockServer({
  site: mockSite().article({ id: 100, title: 'Shirt' }),
  shop: { products: { 100: { price: '100.00' } }, vatRules: [{ country: '*', vatPercent: 19 }] },
});
const client = createClient({ url: 'https://www.example.com', fetch: mock.fetch });
```

The mock answers the whole proposed API (prices, tokens, checkout, orders, companies, quotes) with the rules of
`docs/design.md`; `mock.shopOrders()` and `mock.offerQuote()` help assertions.

## Revalidation

Basket, order and price answers for a signed-in user are private and never cached by a CDN. Product pages that show a
content price are ordinary content: revalidate them with the webhooks of `@exponentialcms/client` (`tagsForEvent`) when
the product is published. Prices computed per visitor belong in the browser or the BFF, not in a shared page cache.

## Troubleshooting

- **`KernelPieceMissingError` everywhere**: the site has no shop API yet (6.0.15). Link to the classic shop
  (`/shop/basket`) for now.
- **`detectKernelPieces` throws `INTROSPECTION_DISABLED`**: the site answers introspection only to signed-in callers;
  use a key, or declare the pieces.
- **The BFF answers 403 `origin_refused`**: add your front end's origin to `allowedOrigins`; a request without
  `Origin` must come with `Sec-Fetch-Site: same-origin`.
- **Many shoppers are rate limited at once**: the site sees the BFF's address for every visitor. Let the request shield
  pass the BFF's address, and use a key with the proposed `shop:proxy` scope once the kernel has it.
- **The VAT shown differs from the basket**: the visitor's country is not the one the basket charges (set it with
  `setCountry`), or your VAT rules differ from the site's.
- **A query is refused for its complexity**: order lists ask for summaries for that reason; read details with
  `order(id)`.
