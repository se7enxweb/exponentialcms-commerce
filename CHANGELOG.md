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
