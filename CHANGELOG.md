# Changelog

## 1.0.0 (not released yet)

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
