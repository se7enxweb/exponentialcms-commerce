# @exponentialcms/commerce: guide

This guide shows how to put the shop of an Exponential site in a front end: products and prices, the basket,
checkout, orders and business customers. Read `docs/design.md` for what the kernel offers, the threat model, the
kernel's API contract (section 6) and the GraphQL proposal for what the contract does not have. German:
[docs/de/guide.md](de/guide.md).

## Setup

```sh
npm install @exponentialcms/commerce @exponentialcms/api @exponentialcms/client
```

React and Vue are optional peers, needed only for `@exponentialcms/commerce/react` and `/vue`.

The default client speaks the kernel's API contract, the feature set `commerce` of Exponential 6.0.15 or later (the
site switches it on with `rest.ini [ApiOperationSettings] EnabledSetList[]=commerce`):

```ts
import { createCommerceClient } from '@exponentialcms/commerce';

// the BFF's own client: anonymous baskets by their token
const shop = createCommerceClient({ baseUrl: 'https://www.example.com', paymentHosts: ['checkout.stripe.com'] });
// a signed-in user's client: their own basket and orders (auth: an AuthStrategy, e.g. of @exponentialcms/auth)
const mine = createCommerceClient({ baseUrl: 'https://www.example.com', auth: userAuth });
```

Who the client signs in as decides whose basket it works on: without credentials (or with a server key that has the
scopes `read` and `edit`) it works on anonymous baskets by token; with a user's OAuth token on that user's basket.
Options: `siteaccess`, `apiKey` (server only), `fetch`, `headers`, `paymentHosts`, `maxQuantity`, `currency` (of an
empty basket, default EUR) and `nodeIdOf(contentId)`.

**Products are addressed by node.** `addItem({ nodeId })` and `productPrice({ nodeId })` are direct. With a content
id (`addItem({ contentId })`, `productPrice(57)`) the client asks for its main node, by default with
`GET /content/{contentId}` of the core contract; a front end that reads content over GraphQL gives `nodeIdOf` and
asks there (`content(id: $id) { mainLocation { id } }`).

## Which pieces does the site have?

The contract client offers `CONTRACT_PIECES`: `prices`, `catalogue`, `basket`, `basketMerge`, `checkout`, `orders`.
Everything else throws `KernelPieceMissingError` (with `piece` and the `signature` of the proposed API):

| Piece | What | Where |
|---|---|---|
| `basketTerms` | a basket's country and currency, a price for another country | GraphQL proposal |
| `shipping` | a choice of shipping methods (the contract adds the shop's shipping cost to the totals) | GraphQL proposal |
| `receipts` | `orderByReceipt`, a receipt token | GraphQL proposal |
| `companies`, `quotes` | B2B: company accounts, price lists, approval, quotes | GraphQL proposal; **not in the kernel** |

```ts
import { KernelPieceMissingError, type Company } from '@exponentialcms/commerce';

const view: { company: Company | null } = { company: null };
try {
  view.company = await shop.company();
} catch (error) {
  if (!(error instanceof KernelPieceMissingError)) throw error; // no B2B on this site: no company
}
```

For B2B use `createGraphQLCommerceClient({ client, pieces })` over an `ExponentialClient`, against a site (or the
mock's option `shop`) that has the proposal; `detectKernelPieces(client)` reads its schema.

## Errors

Every refusal of the contract (a problem document, `application/problem+json`) is thrown as a `CommerceError` with
`status`, `code` and `errors` (what failed in the input, never a value). `BasketGoneError` is the basket itself gone
(`basket_gone`, `basket_token_invalid`, `basket_token_required`); `isBasketGone(error)` answers the same for the
GraphQL proposal's `BASKET_NOT_FOUND`, and `commerceErrorOf(error)` turns either kind into a `CommerceError`.

```ts
import { commerceErrorOf, isBasketGone } from '@exponentialcms/commerce';

let token: string | undefined = 'basket-token-from-your-store';
declare function showCheckout(): void;
try {
  await shop.addItem({ token, nodeId: 61 });
} catch (error) {
  if (isBasketGone(error)) token = (await shop.createBasket()).token ?? undefined; // once, then add again
  else if (commerceErrorOf(error)?.code === 'checkout_running') showCheckout();
  else throw error;
}
```

Codes: `basket_gone`, `basket_token_invalid`, `basket_token_required`, `not_found`, `checkout_running`,
`basket_empty`, `no_checkout`, `sign_in_required`, `unauthorized`, `forbidden`, `insufficient_scope`, `invalid`,
`rate_limited`, and from the client `checkout_cancelled` (a workflow stopped the checkout).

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
import { kernelRound } from '@exponentialcms/commerce';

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
import { parseMoney, readMultiPrice, readPrice, priceWithOptions, type CurrencyPriceValue, type OptionValue } from '@exponentialcms/commerce';

declare const fieldValue: CurrencyPriceValue[]; // an ezmultiprice field
declare const optionList: OptionValue[];       // an ezoption field
const base = parseMoney('10', 'EUR');

readPrice({ price: 119, incVat: 119, exVat: 100, vatPercent: 19 }, 'EUR'); // stored, net, gross, vatIncluded
readMultiPrice(fieldValue, 'USD');          // a custom price is preferred over an automatic one
priceWithOptions(base, optionList, [2]);    // plus the additionalPrice of chosen options
```

The currency of an `ezprice` field is the site locale's currency; the value does not carry it.

## The basket through a BFF

Run the basket through your server. The browser never holds the basket token: script injected into a page cannot
steal the basket, and the server is the only party that can change it.

```ts
import { createCommerceClient } from '@exponentialcms/commerce';
import { createCommerceHandler, memoryBasketStore } from '@exponentialcms/commerce/server';

const baseUrl = 'https://www.example.com';
const handler = createCommerceHandler({
  commerce: createCommerceClient({ baseUrl }),
  store: memoryBasketStore(),
  userCommerce: async (request) => {
    const session = await bffAuth.clientAuth(request);           // e.g. @exponentialcms/auth/server
    return session.authenticated ? createCommerceClient({ baseUrl, auth: session.auth }) : undefined;
  },
  allowedOrigins: ['https://shop.example.com'],
});
```

Routes under `basePath` (default `/api/shop`):

| Route | Body | Answer |
|---|---|---|
| `GET /basket` | | `{ basket }` (null without one) |
| `POST /basket/items` | `{ nodeId or contentId, quantity?, options? }` | `{ basket }` |
| `PATCH /basket/items/:id` | `{ quantity }` (0 removes) | `{ basket }` |
| `DELETE /basket/items/:id` | | `{ basket }` |
| `PUT /basket/country`, `/basket/currency`, `/basket/shipping` | `{ country }`, `{ currency }`, `{ methodId }` | `{ basket }` (GraphQL proposal; the contract: 501 `kernel_piece_missing`) |
| `GET /basket/shipping-methods` | | `{ methods }` (GraphQL proposal) |
| `POST /basket/merge` | `{}` | `{ basket }` (signed in; moves the anonymous basket in) |
| `POST /checkout` | `{ account, expectedTotal, idempotencyKey? }` | `{ order, receiptToken, payment }` |
| `GET /orders?limit&offset`, `GET /orders/:id` | | the signed-in user's orders |

Errors are JSON `{ error }`: `origin_refused` (403), `json_required` (415), `body_too_large` (413),
`price_fields_refused`, `unknown_field` and `duplicate_option` (400, with `field`), `invalid_input` (400, with the
server's `reason` when it gave one; never a message), `not_found` (404: an item or content), `basket_gone` (404: the
basket itself), `sign_in_required` (401), `forbidden` (403), `price_changed` (409, with `totalGross`),
`checkout_running`, `no_checkout`, `checkout_cancelled` (409), `empty_basket` (400), `rate_limited` (429), `busy` (503:
the token store is full), `kernel_piece_missing` (501, with `piece`), `upstream_error` (502).

`memoryBasketStore({ maxEntries, maxPerOwner })` keeps tokens in one process. With several instances, implement
`BasketTokenStore` (`get`, `set` with a TTL and the owner, `delete`) over Redis or your database; keep the rule that
one owner's entries never push out another's. Give the handler `clientAddress(request)` (your server's view of the
visitor's address) so limits (`rateLimits: { basketsPerMinute, requestsPerMinute }`) and the store's cap count
visitors; with `forwardClientAddress: true` and a key that has the proposed scope `shop:proxy`, the site counts them
too.

The token is replaced only when the site says the basket itself is gone (`isBasketGone`: the contract's
`basket_gone`, `basket_token_invalid`, `basket_token_required`; the proposal's `BASKET_NOT_FOUND`; or a null basket):
an add then goes to a new basket; an item change answers `basket_gone`. A `not_found` for a line (another tab removed
it) or a product never touches the basket. A cookie id the
handler has no basket for is never adopted: a new basket always gets a new id. The browser store sends one change at a
time, so a page creates one basket; two tabs whose very first changes cross can create two (the cookie set last wins,
the other basket expires unused).

Call `POST /basket/merge` right after a sign-in: the anonymous basket's items move into the user's basket and the
token is forgotten (the contract: a signed-in request that sends the token; the token's basket is gone afterwards).

## The basket in the browser

```ts
import { createBasketStore, type CheckoutAccount } from '@exponentialcms/commerce';

declare function render(): void;
declare const account: CheckoutAccount;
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

`checkout` needs the account data (name, e-mail, address, country) and the total the customer saw. On the contract
it runs three steps: `commerce.checkout.start` makes the temporary order (the shop's confirm step adds shipping and
discounts; nothing is charged), the client compares its total with yours and, when it differs, cancels the checkout and
throws `PriceChangedError` with the new total; then `commerce.checkout.confirm` runs the shop's checkout. A basket has
one temporary order, so trying again (after a timeout, or a double click) confirms the same order instead of placing a
second one; the idempotency key is checked and needed only by the GraphQL proposal. A workflow that stops the
checkout is `CommerceError` `checkout_cancelled`.

The answer's `payment` is the step the site's gateway asks for: a `redirectUrl` (only `https:`; anything else is moved
to `blockedRedirectUrl` and must not be followed; with `paymentHosts` only those hosts pass), or no address when the
gateway renders its own page in the checkout (the contract answers `payment` without a `redirectUrl` then; the GraphQL
proposal has a `clientSecret` for an embedded form). Without a gateway the order is placed and `payment` is null.
The contract has no receipt token (`receiptToken` is `''`). The order becomes paid when
the provider confirms it to the site, server to server (a gateway callback or a signed webhook); a return to your
front end only shows the receipt. Use `safeRedirectPath` of `@exponentialcms/client` for any return path you accept.

## Orders

`shop.orders({ limit, offset })` lists the signed-in user's completed orders (summaries), `shop.order(id)` reads one
(null when the caller may not read it: the API answers 404 for another user's order or a temporary one). The contract
answers an order without its account data. `shop.orderByReceipt(token)` (the GraphQL proposal only) reads the order of
a receipt token.

## Business customers

B2B is **not in the kernel**: neither the API contract nor the kernel has company accounts, price lists, approval or
quotes. The contract client throws `KernelPieceMissingError` (`companies`, `quotes`); the kernel's only
customer-specific pricing on the contract is the discount percent of the discount rules (`discountPercent`,
`unitGrossDiscounted`). The GraphQL client (`createGraphQLCommerceClient`) speaks the proposal:

- `shop.company()`: the caller's company, role (BUYER, APPROVER, ADMIN), approval limit and price list.
- Prices from a company price list come with `source: 'PRICE_LIST'`; discounts of the kernel's discount rules show
  as `discountPercent`.
- An order of a BUYER above the approval limit is `AWAITING_APPROVAL`; `shop.approveOrder(id, approve)` by an
  APPROVER or ADMIN of the company (never the buyer) moves it on.
- `shop.requestQuote({ note })` turns the basket into a quote; once the shop offers prices, `shop.acceptQuote(id)`
  fills the basket at the offered prices (`source: 'QUOTE'`).

## Testing with the mock

```ts
import { createCommerceClient } from '@exponentialcms/commerce';
import { createMockServer, mockSite } from '@exponentialcms/mock';

const mock = createMockServer({
  site: mockSite().article({ id: 100, title: 'Shirt' }),
  commerce: { products: { 100: { price: '100.00' } }, payment: { redirectUrl: 'https://pay.example.test/session' } },
});
const testShop = createCommerceClient({ baseUrl: 'https://www.example.com', fetch: mock.fetch, nodeIdOf: (id: number) => mock.store.mainNode(id)?.id ?? null });
```

The option `commerce` answers the API contract's feature set exactly as Exponential 6.0.15 answers it, with its
problems; `mock.commerceOrders()` and `mock.completeCommercePayment(orderId)` (the gateway's callback) help assertions.
The option `shop` answers the GraphQL proposal (prices, tokens, checkout, orders, companies, quotes);
`mock.shopOrders()` and `mock.offerQuote()` help there. Without `commerce` products, VAT, discounts and payment fall
back to `shop`'s.

## Revalidation

Basket, order and price answers for a signed-in user are private and never cached by a CDN. Product pages that show a
content price are ordinary content: revalidate them with the webhooks of `@exponentialcms/client` (`tagsForEvent`) when
the product is published. Prices computed per visitor belong in the browser or the BFF, not in a shared page cache.

## Troubleshooting

- **404 for every `commerce` operation**: the site runs a release before Exponential 6.0.15, or has not switched the
  set on (`rest.ini [ApiOperationSettings] EnabledSetList[]=commerce`). Link to the classic shop (`/shop/basket`) until then.
- **401 `sign_in_required` at checkout**: anonymous buyers need `shop.ini [ShopSettings] AllowGuestCheckout=true`.
- **403 `insufficient_scope`**: the BFF's API key needs the scopes `read` and `edit`; or send no key (anonymous).
- **`KernelPieceMissingError`**: the contract does not have that piece (`basketTerms`, `shipping`, `receipts`, B2B).
- **`detectKernelPieces` throws `INTROSPECTION_DISABLED`**: the site answers introspection only to signed-in callers;
  use a key, or declare the pieces.
- **The BFF answers 403 `origin_refused`**: add your front end's origin to `allowedOrigins`; a request without
  `Origin` must come with `Sec-Fetch-Site: same-origin`.
- **Many shoppers are rate limited at once**: the site sees the BFF's address for every visitor. Let the request shield
  pass the BFF's address, and use a key with the proposed `shop:proxy` scope once the kernel has it.
- **The VAT shown differs from the basket**: the contract charges the VAT rule of `*` (or a fixed VAT type); your VAT
  rules for the visitor's country differ from it. The GraphQL proposal sets a country with `setCountry`.
- **A query is refused for its complexity**: order lists ask for summaries for that reason; read details with
  `order(id)`.
