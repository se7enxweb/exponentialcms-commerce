# Changelog

## 1.0.3 (2026-12-10)

- Updated: Published from GitHub Actions with npm provenance: the package page on npmjs.com links the commit
  and the workflow run that built this version. The code is the same as in 1.0.2.

## 1.0.2 (2026-12-10)

The first release on npm. The GitHub tag v1.0.0 marks an earlier state of this work and was never published
to npm; everything since the start of the package is listed here.

- Updated: Tested against @exponentialcms/api 1.0.3 and @exponentialcms/mock 1.0.3. The contract test checks every
  answer of the mock against the reference document, so it needs api 1.0.3 for `403 insufficient_scope`, which a
  read-only API key gets from `POST /commerce/basket/lines`. api 1.0.2 left that code out because of an Exponential
  kernel fault, fixed in se7enxweb/exponential#555. It also needs mock 1.0.3 for the `count` of wish-list items.
  Published without npm provenance, because GitHub-hosted CI is stalled. The package was built from the tag and
  staged with `npm stage publish --provenance=false`.

- Updated: The license expression is `MIT OR LGPL-2.1-or-later OR GPL-2.0-or-later`, in that order everywhere.
  LICENSING.md explains the choice, the texts are in the root (LICENSE-*) and in LICENSES/ with REUSE.toml, so
  GitHub and npm both detect the licenses.
- Added: CONTRIBUTING.md, and the release workflow: a tag `v<version>` on main publishes the package to npm with
  provenance after the release gates (metadata, license, docs, npm pack contents, publint, Are the types wrong?).
- Updated: the tests hold the mock to the reference OpenAPI document of `@exponentialcms/api` 28ab35b exactly: every
  status the mock answers for a commerce operation is one the operation lists, the answer has the media type and the
  schema the document names for that status, and a problem's `code` is one the operation names for it (`basket_empty`,
  `basket_gone`, `basket_token_invalid`, `basket_token_required`, `checkout_running`, `no_checkout`,
  `sign_in_required` ...). All 15 commerce operations (13 paths) are checked, and every problem code the document names for them
  is checked to come out of `commerceErrorOf` as a `CommerceError` with its code and status (a `BasketGoneError` for
  the three gone-basket codes). The devDependency `@exponentialcms/api` is pinned to 28ab35b (96dacee named the problems; 28ab35b changes only schema hashes).
- Updated: `createCommerceClient` speaks the kernel's API contract, the feature set `commerce` of
  se7enxweb/exponential#420 (products, prices, the customer's orders) and #422 (the basket with signed tokens in
  `X-Exponential-Basket`, checkout through the shop's operations to the payment gateway's https page), through the
  typed operations of `@exponentialcms/api` (now a peer). Options: `baseUrl`, `apiKey`, `auth` (an `AuthStrategy` for a
  user's token), `siteaccess`, `fetch`, `paymentHosts`, `nodeIdOf`. Checkout runs start, compares the total the
  customer saw (cancels and throws `PriceChangedError` when it differs), then confirm; one temporary order per basket
  keeps a retry from placing a second order. `CONTRACT_PIECES` lists what it offers; a basket's country and currency
  (`basketTerms`), shipping methods (`shipping`), receipts (`receipts`) and B2B (`companies`, `quotes`) throw
  `KernelPieceMissingError`. **Breaking** for the unreleased API: the GraphQL client is now
  `createGraphQLCommerceClient({ client, pieces })` (options type `GraphQLCommerceClientOptions`); it stays for B2B,
  which has no kernel PR.
- Added: `CommerceError` (`status`, `code`, `errors`), `BasketGoneError`, `commerceErrorOf(error)`,
  `isBasketGone(error)`: the contract's problem documents and the proposal's GraphQL errors as one error;
  `basket_gone`, `basket_token_invalid` and `basket_token_required` mean the basket itself is gone.
- Added: `products(query)` (`commerce.products`), products addressed by node (`{ nodeId }`) or content id
  (`ProductRef`), `nodeId` on prices and basket items, `vatKnown` and `checkoutOrderId` on a basket of the contract.
- Updated: the BFF takes `nodeId` or `contentId` for `POST /basket/items`, replaces a token on any gone-basket error of
  either API, and answers the contract's refusals as codes (`checkout_running`, `no_checkout`, `checkout_cancelled`
  409, `empty_basket` 400, `forbidden` 403).
- Added: `docs/design.md` section 6 (the contract's operations, how its answers and problems map to the package) and a
  German guide, `docs/de/guide.md`. The tests run the client and the BFF against the mock's option `commerce` and check
  the mock's answers against the reference OpenAPI document of `@exponentialcms/api`.
- Added: exact money in integer minor units (`money`, `parseMoney`, `cleanFloat`, `toDecimal`, arithmetic rounded
  once), the kernel's `[MathSettings]` rounding (`kernelRound`: round, ceil, floor, none, precision, target) and
  formatting with `Intl` (`formatMoney`).
- Added: VAT and discounts like the kernel (`priceWithVat`, `lineTotal`, `vatLines`, `totals`) and the VAT rule
  choice of `eZDefaultVATHandler` (`vatForCountry`, `chooseVatRule`).
- Added: prices of `ezprice` and `ezmultiprice` values and option prices (`readPrice`, `priceForCountry`,
  `readMultiPrice`, `multiPriceCurrencies`, `priceWithOptions`).
- Added: the shop client over the proposed API (`createCommerceClient`): product prices, anonymous baskets by token,
  user baskets, shipping, merge at sign-in, checkout with a price check and an idempotency key, orders scoped to the
  caller, companies, order approval and quotes; guarded by `KernelPieceMissingError` (`detectKernelPieces`,
  `KERNEL_PIECES`), input checked before anything is sent, payment addresses only over https.
- Added: `@exponentialcms/commerce/server`, a BFF for the basket (`createCommerceHandler`, `memoryBasketStore`): the
  token stays on the server behind an HttpOnly cookie, origin and JSON checks, bodies with price fields refused,
  answers `private, no-store`.
- Added: `createBasketStore` for the browser, `useBasket` for React (`/react`) and Vue (`/vue`).
- Added: `docs/design.md` (what the kernel offers, flows, threat model, the missing kernel pieces with their proposed
  GraphQL signatures) and `docs/guide.md`.
- Updated: the BFF replaces a basket token only when the site says the basket is gone (`reason: BASKET_NOT_FOUND`, or
  a null basket); a missing item or content never wipes the basket. It never adopts a cookie id it did not issue,
  uses a `__Host-exp_basket` cookie, merges only this browser's own basket, counts the body limit on the stream,
  limits new baskets and requests per visitor (`clientAddress`, `rateLimits`), can pass the visitor address with a
  `shop:proxy` key (`forwardClientAddress`, `CommerceClient.withHeaders`), refuses duplicate option fields, and
  answers codes only, never an exception's message.
- Updated: `memoryBasketStore` caps entries per visitor and refuses new entries when full (`BasketStoreFullError`, 503)
  instead of pushing out other visitors' baskets.
- Updated: the browser store makes one idempotency key per checkout attempt and sends it again on a retry.
- Updated: `kernelRound` follows `eZPHPMath` step by step (ceil and floor lower the precision to the value's fraction
  digits, which moves a target); `lineTotal` takes `kernelOrderRounding` (two digits for every currency, as eZOrder);
  `formatMoney` formats the exact decimal string; `paymentHosts` limits payment redirects to known gateway hosts.
- Updated: docs/design.md: `BASKET_NOT_FOUND`, approval that fails closed in a currency without a limit, quotes that
  are accepted once, keep their quantities and expire until checkout, the BFF's session, limit and concurrency rules,
  and today's two-digit order-line rounding.
- Updated: the README, the guides, the design document and the source comments say what a site needs: Exponential
  6.0.15 or later with the feature set `commerce` switched on (`rest.ini [ApiOperationSettings]
  EnabledSetList[]=commerce`), instead of naming kernel pull requests that are merged now. The operation names and
  problem codes were checked against the kernel; docs/design.md also lists the kernel's 500 `internal` and 503
  `unavailable` answers and what the BFF makes of them.
- Updated: the README follows the package standard: install with the peer dependencies and their versions, a quick
  start, the API reference, configuration and error tables, runtime compatibility, security, related packages and
  documentation.
- Added: `docs/api-reference.md`, generated from the TSDoc comments of every export of every entry point (`.`,
  `./server`, `./react`, `./vue`) by `npm run docs:api`; every export has a summary and a type-checked example.
  `npm run docs:check` fails when the reference and the source disagree or when a TypeScript block of the README or
  docs/ does not compile.
- Added: runtime cases (`test/runtime/cases.mjs`), run in CI in Node.js, Bun, Deno and workerd: the contract client
  and the basket store with each runtime's own `fetch` (passed as an option, so a `fetch` that must not be called as a
  method is covered), and the BFF with each runtime's `Request`, `Response`, streams and Web Crypto.
- Updated: CI fails on a failing release gate (`gates-blocking: true`).
