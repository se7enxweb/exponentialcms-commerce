# @exponentialcms/commerce: design

The shop of an Exponential site for headless front ends: prices with VAT per country, the basket, checkout, order
history, shipping, and business customers (company accounts, customer price lists, quotes and order approval).

This document has six parts: what the kernel offers (Exponential 6.0.15), the flows a front end needs, the threat
model, the GraphQL API first proposed for the missing pieces, what the package does, and the kernel's API contract
that now has the shop (section 6). Exponential 6.0.15 or later puts the shop on the REST/OpenAPI contract as the
feature set `commerce` (products, prices, the customer's orders, the basket with signed tokens, checkout through the
shop's operations to the gateway's page, the wish list). The default client of the package,
`createCommerceClient`, speaks that contract through `@exponentialcms/api`; the GraphQL proposal of section 4 stays
for what the contract does not have, above all B2B (companies, price lists, quotes, approval), which the **kernel does
not have**. Every such feature is guarded by `KernelPieceMissingError`, like `@exponentialcms/forms`,
`@exponentialcms/layouts` and `@exponentialcms/auth`. The package changes no kernel code.

## 1. What the kernel offers today

### The shop module (kernel/shop)

The shop is a web module with server-rendered views. The code of each view lives in
`kernel/private/classes/views/shop/`; the entry points in `kernel/shop/` only dispatch.

| View | What it does | Policy |
| --- | --- | --- |
| `shop/add/<objectId>/<quantity>` | Adds a product to the basket (operation `addtobasket`, triggers `pre_addtobasket`, `post_addtobasket`). Options come as `eZOption` POST variables. | `shop/buy` |
| `shop/basket` (or the name of `[BasketSettings] BasketViewName`) | Shows and updates the basket (operation `updatebasket`), starts checkout. | `shop/buy` |
| `shop/updatebasket` | Changes quantities (item id list + count list). | `shop/buy` |
| `shop/register`, `shop/userregister` | The account form of the order (name, e-mail, address, country), read by the shop account handler. | `shop/buy` |
| `shop/confirmorder` | Shows the temporary order (operation `confirmorder`: `handle-user-country`, `handle-shipping`, `fetch-order`). | `shop/buy` |
| `shop/checkout` | Runs the operation `checkout`: `check-currency`, trigger `pre_checkout` (payment gateways run here as workflow events), `activate-order`, `send-order-email`, trigger `post_checkout`. | `shop/buy` |
| `shop/orderview/<id>` | One order. An administrator sees any; a signed-in buyer only their own (`user_id`); the anonymous user only the order its session placed (`UserOrderID` session variable). | `shop/buy`, `shop/administrate` |
| `shop/orderreceipt/<token>` | The permanent receipt of an order. The token is signed with bcrypt and `[OrderReceiptSettings] Secret` (generated into `<VarDir>/secrets/orderreceipt.key` when empty); whoever holds the link opens it. | none (the token is the key) |
| `shop/myorders` | The signed-in customer's own orders, `[MyOrdersSettings] Limit` per page. | `shop/myorders` |
| `shop/wishlist` | The wish list of the signed-in user (`eZWishList`, a product collection per user). | `shop/buy` |
| `shop/setusercountry`, `shop/setpreferredcurrency`, `shop/preferredcurrency` | The country VAT is charged for and the currency, kept in the session (preferred) or the user object. | `shop/buy` |
| `shop/orderlist`, `archivelist`, `customerlist`, `customerorderview`, `statistics`, `status`, `setstatus`, `removeorder`, `archiveorder`, `unarchiveorder`, `dashboard`, `productsoverview` | Administration. | `shop/administrate`, `shop/setup` |
| `shop/vattype`, `vatrules`, `editvatrule`, `productcategories`, `discountgroup*`, `discountruleedit`, `currencylist`, `editcurrency` | Setup of VAT types, VAT rules, product categories, discount groups and currencies. | `shop/setup` |

### Basket semantics

* `eZBasket` is a row per session: `ezbasket.session_id` is the PHP session key, `productcollection_id` points to
  an `eZProductCollection` whose `eZProductCollectionItem`s hold the object id, the count, the price **as it was when
  added**, `is_vat_inc`, `vat_value`, `discount` and the chosen options (`eZProductCollectionItemOption`).
* `eZBasket::currentBasket()` finds the basket of the current session id and creates one when there is none. A
  request without a session id matches no stored basket. A basket that has been checked out (its `order_id` set)
  is not the shopping basket any more.
* `eZBasket::updatePrices()` re-reads every product's current price when the basket is shown; the stored price is a
  cache, not an agreement.
* `eZBasket::cleanupExpired()` deletes baskets whose session expired (a join on `ezsession`). The anonymous basket
  therefore lives exactly as long as the session cookie.
* A signed-in user's basket is still the session's basket: the kernel has no user-bound basket that follows a user
  from one browser to another, and no merge of an anonymous basket into the user's at sign-in (the session simply
  keeps its basket).

### Prices, VAT, discounts, currencies

* **`ezprice`** (`eZPriceType`, content `eZSimplePrice`): a float price, the VAT type (`data_text` "vatTypeId,incEx",
  `-1` for the dynamic VAT type) and whether the stored price includes VAT. `eZSimplePrice` computes
  `inc_vat_price = price * (100 + vat) / 100` when the price excludes VAT, `ex_vat_price = price / (100 + vat) * 100`
  when it includes VAT, and the discounted prices `* (100 - discount) / 100`. A VAT percentage of `-1` ("unknown")
  is computed as `0`.
* **`ezmultiprice`** (`eZMultiPrice`): one price per currency, each `custom` (type 1, entered) or `auto` (type 2,
  converted from the base currency by `eZCurrencyConverter`, with the shop's exchange rates).
* **Rounding** (`shop.ini [MathSettings]`): `RoundingType` none / round / ceil / floor, `RoundingPrecision`
  (digits, default 2), `RoundingTarget` (forces the last digits: precision 2, target 5 rounds 89.468543 to 89.45,
  target 99 to 89.99). It is applied by `eZCurrencyConverter::convert()` (auto prices) through `eZPHPMath`
  (`round()` is PHP's half away from zero; `ceil` and `floor` work on the magnitude, so the ceiling of -x is minus
  the floor of x). Order lines and totals use PHP `round(x, 2)` on floats: line = `round(count * unitPrice *
  (100 - discount) / 100, 2)`, totals are the sum of the rounded lines, rounded again.
* **VAT rules** (`eZVatRule`, `eZDefaultVATHandler`): a rule has a country (`*` for any), product categories (none:
  any) and a VAT type. The best rule scores `countryMatch * 2 + categoryMatch - 2` (exact match 2, wildcard 1, no
  match: rule skipped); the first rule with the highest score wins. The product category comes from the attribute
  named by `[VATSettings] ProductCategoryAttribute` (`ezproductcategory`); the country from the preferred country in
  the session, else the user object's `[VATSettings] UserCountryAttribute` (`ezcountry`).
  `RequireUserCountry=true` makes an unknown country a notice; the dynamic VAT type then answers `-1`.
* **Discounts** (`eZDiscount::discountPercent()`): discount rules are assigned to users or user groups
  (`eZUserDiscountRule`); each has sub rules with a percent and an optional limitation by class, section or object.
  The best matching percent wins. This is the kernel's only customer-specific pricing: a percent per user or group,
  not a price list.
* **Currencies** (`eZCurrencyData`): active / inactive currencies with a rate factor and a custom rate; the
  preferred currency per session (`[CurrencySettings] PreferredCurrency`, default USD in shop.ini).

### Shipping

`eZShippingManager` loads a shipping handler (`[ShippingSettings] Handler`, none by default:
`kernel/classes/shippinghandlers` does not exist in 6.0.15). A handler answers `getShippingInfo($productCollectionID)`
with `cost`, `vat_value`, `is_vat_inc` (or a list of `shipping_items`), and `vatPriceInfo()` folds them into VAT
lines. The workflow event `ezsimpleshipping` adds a fixed shipping cost to an order. Shipping is therefore per
installation code; the API needs a method list it can show.

### Orders and statuses

`eZOrder` (`ezorder`): `user_id`, `productcollection_id`, `is_temporary` (1 until checkout activates it),
`order_nr`, `status_id`, `email`, `account_identifier` and the account information as XML in `data_text_1` (name,
e-mail, address, country, comment: personal data). Order items (`eZOrderItem`) add shipping and other costs.
`eZOrderStatus` ships the statuses 0 undefined, 1 pending, 2 processing, 3 delivered, 4 awaiting payment, 5 paid,
6 payment failed, 7 on hold, 8 backordered, 9 packed, 10 shipped, 11 ready for pickup, 12 completed, 13 cancelled,
14 return requested, 15 returned, 16 partially refunded, 17 refunded, and custom statuses from 1000.
`eZOrderStatusHistory` records each change. `expOrderSiteaccess` records the siteaccess an order was placed in.

### Payment

`eZPaymentGateway` is a workflow event type (`ezpaymentgateway`) that runs in `pre_checkout`; `eZRedirectGateway`
redirects the buyer to a provider and waits for a callback; `eZPaymentCallbackChecker` checks the callback (server
IP, amount rounded to the currency's precision, currency). Gateways ship as extensions: `sevenx_payment_stripe`
(Stripe Payment Element: the browser confirms, `ezjsc-stripe::verify` checks the PaymentIntent server side and marks
the order paid), `exppaystack` (Paystack, with a webhook checked by `x-paystack-signature`, HMAC SHA-512 of the raw
body), `ezpaypal`. The payment is always confirmed server to server; the browser's word is never taken.

### B2B

There is no business-customer extension in the kernel or the installation. What exists:

* user groups and discount rules per group (a percent, see above);
* shop account handlers (`kernel/classes/shopaccounthandlers`: default, user, simple, and a US one) that decide
  which account form an order needs;
* `sevenx_katalyst` (the hosting shop of 7x) has account groups and reorder mails, specific to its domain and
  hosting products, not a general B2B layer.

No company accounts, customer price lists, tiered prices, quotes or order approval exist.

### What the GraphQL API exposes

* `ezprice` is `Price { price, incVat, exVat, vatPercent }` (floats). The VAT percentage is computed in the request's
  context: for a dynamic VAT type that is the API caller's country (an anonymous API request has no session, hence
  no preferred country), so `vatPercent` is the rule of `*`, or `-1` when no rule applies. It is not the price for
  the visitor's country and carries no discount.
* `ezmultiprice` is `[CurrencyPrice!]! { currency, value, type }` (type 1 custom, 2 auto); no VAT.
* `ezoption`, `ezmultioption`, `ezrangeoption` expose `additionalPrice` per option.
* `ezproductcategory` is a `String`, `ezcountry` is `[Country]`.
* There is **no basket, order, checkout, shipping, VAT rule, discount, currency or wish list field and no shop
  mutation** in the schema or in any schema extension (grep of `kernel/classes/graphql` and every extension). On
  6.0.15 the REST layer has none either; the API contract's feature set `commerce` (Exponential 6.0.15 or later,
  section 6) adds them as operations, each also a GraphQL field (`commerceBasketAdd` ...).

### Sessions, CSRF and the request shield

* A GraphQL request signs in by OAuth token, personal API key, or the session cookie of the web interface. A
  mutation sent with a session needs the session's form token (`X-CSRF-Token`, ezformtoken), else FORBIDDEN.
* Anonymous mutations are refused unless `graphql.ini AnonymousMutations=enabled`, or every root field is named in
  a schema extension's `anonymousMutationFields()` (6.0.15; `newsletterSubscribe` of cjw_newsletter is the first).
  Such a resolver must apply its own policy and rate limits.
* CORS: `rest.ini [CorsSettings] AllowedOrigins[]` (exp:graphql:setup adds a front end's origin).
* The GraphQL response cache marks anonymous answers `public, max-age=0, must-revalidate` and others
  `private, no-cache`; the server answers `private, no-store` with an ETag on plain requests.
* `exp_request_shield` decides every request before the kernel: the folder `api|graphql|...` is an API folder,
  and form posts, floods and scanners are turned away. A BFF that calls the API from one server address must be
  allowed by its rules (or sign its requests), otherwise many shoppers look like one flood.

## 2. Flows

### Prices on a product page (works today)

1. The page queries the product's `ezprice` (`Price`) or `ezmultiprice` (`[CurrencyPrice]`) field.
2. `readPrice()` / `readMultiPrice()` turn the floats into exact `Money` (integer minor units).
3. For a visitor in another country, `vatForCountry()` chooses the VAT percentage with the kernel's rule order from
   rules the application knows (VAT rules are not in the API) and `priceWithVat()` recomputes gross and net.
4. `formatMoney()` formats with `Intl.NumberFormat`.

This is display only. The authoritative price is computed by the server at the moment an item enters the basket and
again at checkout (`productPrice` and the basket below).

### Anonymous basket through a BFF (proposed pieces)

1. The browser talks only to the application's server (BFF, `@exponentialcms/commerce/server`).
2. The first change calls `basketCreate`, which answers the basket and a **basket token** (a secret, 32 random bytes
   base64url). The BFF keeps the token in its own store, keyed by an opaque random session id in a
   `__Host-exp_basket` cookie (HttpOnly, SameSite=Lax, Secure, Path=/, no Domain, so a sibling subdomain cannot plant
   it). The browser never sees the token, so script on the page cannot steal the basket.
   * **Session fixation**: a cookie id the BFF has no basket for is never adopted; a new basket always gets a new
     random id. `basketMerge` merges only the basket stored under this browser's own cookie.
   * **One basket per browser**: the browser store sends one change at a time, so a page creates one basket. Two
     tabs whose very first changes cross can create two; the cookie set last wins and the other basket expires
     unused. Requests that find an existing session's basket gone at the same time share one replacement.
3. Each change (`basketAddItem`, `basketUpdateItem`, ...) is sent with the token. The BFF accepts only content ids,
   quantities, option ids (each option field once), a country, a currency and a shipping method id from the browser:
   a request body with a price, total, discount or VAT field is refused (400), bodies are limited on the stream
   (16 KiB, also without Content-Length), and the answer is always the server's basket.
4. **Replacing a token**: only `NOT_FOUND` with `reason: BASKET_NOT_FOUND` (the basket itself is gone: unknown or
   expired token, checked out, merged) or a `basket(token)` of null lets the BFF replace the token, once. A
   `NOT_FOUND` for an item (another tab removed it) or for content never touches the basket.
5. **Limits**: per visitor (an address the application supplies), new baskets and requests per minute; the token
   store caps entries per visitor, so one client cannot push out others' baskets, and refuses new entries when full
   instead of evicting. With a key that has the proposed scope `shop:proxy`, the BFF passes the visitor address
   (`X-Forwarded-For`) so the site's own per-caller limits count visitors, not the BFF.
6. On sign-in the BFF calls `basketMerge(token)` as the user and forgets the token.

### Signed-in basket

The user's basket is bound to the user (not the session): the same basket on every device. Calls without a token,
signed in with the user's OAuth token (from `@exponentialcms/auth`'s BFF).

### Checkout

1. `basketSetCountry` and `shippingMethods` / `basketSetShipping` (VAT and shipping depend on the country).
2. `checkout(account, expectedTotal, idempotencyKey)`: the server re-prices the basket; when the total differs from
   `expectedTotal` (what the customer saw) it refuses with `BAD_USER_INPUT`, `extensions.reason = PRICE_CHANGED` and
   the client shows the new basket. Else it creates the order (temporary until paid), runs `pre_checkout`, and
   answers the order, a receipt token, and the payment step (`redirectUrl` of a redirect gateway, or the
   `clientSecret` of an embedded one). The same idempotency key answers the same order with its original payment
   step (a double click places one order). The browser store makes one key per attempt (basket and total) and sends
   it again when it retries after a failure without an answer (network, 5xx); a refusal or a new total starts a new
   attempt.
3. The payment provider confirms server to server (gateway callback or signed webhook); the order becomes paid
   (`post_checkout`), never because the browser says so.

### Order history

`myOrders(limit, offset)` and `order(id)` are scoped to the caller: the buyer, the approvers and administrators of
the buyer's company, and shop administrators. Anyone else gets `NOT_FOUND` (not FORBIDDEN, so ids cannot be probed).
An anonymous buyer reads an order only with its receipt token (`orderByReceipt`), the same signed token as
`shop/orderreceipt`.

### B2B

* **Company accounts**: a company is a user group with company data (name, VAT id, approval limit, price list);
  members have a role: BUYER, APPROVER, ADMIN. `company` answers the caller's company.
* **Customer prices**: a price list assigns a price (per currency, optionally per minimum quantity) to products;
  `productPrice` and the basket use the caller's price list before the content price, then the discount rules.
  The answer says where a price came from (`source`).
* **Quotes**: a buyer turns a basket into a quote request (`quoteRequest`); the shop answers with offered prices
  (administration, outside this API); `quoteAccept` turns an offered quote into a basket whose prices are fixed until
  the quote's `validUntil`. A quote is accepted once (`quoteAccept` sets it `ACCEPTED`; a second call is
  `QUOTE_STATUS`); its lines keep the quoted quantities (a change is `QUOTE_LINE`; a line can be removed); and
  `validUntil` is checked again at checkout (`QUOTE_EXPIRED`), so an offer cannot be held open in a basket.
* **Approval**: an order above the company's approval limit, placed by a BUYER, becomes `AWAITING_APPROVAL`; an
  APPROVER or ADMIN of the same company approves or declines it (`orderApprove`). Limits are per currency and the
  rule **fails closed**: a company that has limits but none in the basket's currency sends every BUYER order in that
  currency to approval (switching the basket's currency cannot skip it). A company without any limit needs none.

## 3. Threat model

| Threat | Rule |
| --- | --- |
| **Price tampering** (a client sends its own price, discount, VAT or total) | The API takes no price input at all: items are added by content id, quantity and option ids. The server computes every unit price, VAT line, discount, shipping cost and total from its own data, at add time and again at checkout. `expectedTotal` is only compared, never used. The BFF refuses bodies with price fields and never forwards client totals. |
| **Stale prices** (a price changed while in the basket) | The basket re-prices on read (like `updatePrices()`), reports `notices` (PRICE_CHANGED, ITEM_REMOVED) and `checkout` refuses a changed total. |
| **Quantity abuse** | Quantities are integers 1..`MaxQuantity` (default 999); 0 in update removes; negative or fractional values are BAD_USER_INPUT. |
| **CSRF** | The basket token lives only in the BFF; the browser holds an HttpOnly SameSite=Lax cookie. The BFF accepts only `application/json` bodies (a cross-site form cannot send them without a preflight) and checks `Origin` (or `Sec-Fetch-Site`) on every non-GET request. Requests with a kernel session still need `X-CSRF-Token`. |
| **Basket token theft** | The token is a bearer secret: 256 bits, stored hashed by the server, never in a URL, never in browser storage, never logged; answers that read a basket are `Cache-Control: private, no-store` and never get a CDN cache tag. A token expires after inactivity (proposed: 30 days) and is invalid once the basket is checked out or merged. |
| **IDOR on orders, quotes, baskets** | Every order, quote and company query is scoped to the caller; anything else answers NOT_FOUND. Item ids of a basket are only valid within that basket. Receipt tokens are signed (bcrypt, per installation secret). |
| **PII** | The order's account data (name, e-mail, address) is answered only to the buyer, the buyer's company approvers and administrators, and shop administrators; never in a list of another user, never in a webhook body (webhooks carry ids), never in the BFF's logs. The package never logs request bodies. |
| **Payment redirects** | The redirect target comes from the server's gateway configuration only; the package checks it is `https:` (or the site's own origin) before sending a browser there, and every return path through the BFF goes through `safeRedirectPath`. |
| **Payment webhooks** | The provider's signature is checked on the raw body before parsing (HMAC, constant time), with a timestamp tolerance against replay; an order becomes paid only after the server confirms the amount and currency with the provider (as `eZPaymentCallbackChecker::checkAmount()` and `checkCurrency()` do). The webhooks of the site itself are checked with `verifyWebhook` of `@exponentialcms/client`. |
| **Floods, card testing** | Anonymous shop mutations need rate limits per basket token and per caller address (the BFF passes the visitor address only with a key that has the trusted-proxy scope `shop:proxy`, like `collect:proxy` of forms); checkout per basket token is limited too. The BFF limits new baskets and requests per visitor itself, and its token store caps entries per visitor and refuses (503) rather than evicts when full. The request shield must let the BFF's address through or the BFF signs its requests. |
| **Session fixation** | The BFF never adopts a cookie id it has no basket for, and uses a `__Host-` cookie (no Domain, Secure, Path=/), so a planted or subdomain cookie cannot bind a victim to an attacker's basket; `basketMerge` takes only the basket of this browser's own session. |
| **Error leaks** | The BFF answers codes only (`invalid_input`, `upstream_error` ...), never an exception's message; the application's `onError` sees the error. |
| **Payment hosts** | Besides `https:`, the client can be given the gateway hosts allowed for redirects (`paymentHosts`); any other address is blocked. |
| **Approval bypass** | Approval is decided by the server (role and limit of the company of the order), never by a client flag; a buyer cannot approve their own order. |
| **Cache leaks** | Basket, order, company and quote answers are private; the BFF answers `private, no-store` and never sends a CDN tag header for them. Prices per user (price lists, discounts) are never in a shared cache. |

## 4. Missing kernel pieces (the GraphQL proposal)

Every type and field below is proposed. Section 6 says which of them the kernel's API contract now covers (prices,
the basket, merge, checkout, orders) and which it does not (a basket's country and currency, a choice of shipping
methods, receipts, B2B); the GraphQL client (`createGraphQLCommerceClient`) and the mock's option `shop` keep the
proposal for those. The names follow the schema's conventions (camelCase fields, `Int` ids,
error codes of `expGraphQLError`). `Money` is exact: integer minor units, never a float.

```graphql
"An amount of money: exact, in the minor unit of its currency (cents)."
type Money {
  "ISO 4217 code: EUR."
  currency: String!
  "The amount in minor units: 1999 for 19.99 EUR."
  minor: Int!
  "Digits after the decimal point of the currency (2 for EUR, 0 for JPY)."
  fractionDigits: Int!
  "The amount as an exact decimal string: 19.99."
  amount: String!
}

"Where a price came from."
enum PriceSource { PRICE MULTI_PRICE PRICE_LIST QUOTE }

"The price of a product for the caller: their country, currency, discount rules and price list."
type ProductPrice {
  contentId: Int!
  currency: String!
  "The country VAT was charged for; null: unknown (the rules of *)."
  country: String
  vatPercent: Float!
  "The stored price included VAT."
  vatIncluded: Boolean!
  "The caller's discount percent (discount rules of the user and their groups)."
  discountPercent: Float!
  unitNet: Money!
  unitGross: Money!
  "Unit prices after the discount (equal to the above without one)."
  unitNetDiscounted: Money!
  unitGrossDiscounted: Money!
  source: PriceSource!
  "The price list the price came from (source PRICE_LIST)."
  priceList: String
}

type VatLine { percent: Float! net: Money! vat: Money! gross: Money! }
type BasketItemOption { attribute: String! optionId: Int! value: String! additional: Money! }
type BasketItem {
  "Valid only within its basket."
  id: Int!
  contentId: Int!
  name: String!
  quantity: Int!
  options: [BasketItemOption!]!
  price: ProductPrice!
  lineNet: Money!
  lineGross: Money!
}
type ShippingMethod { id: String! name: String! vatPercent: Float! net: Money! gross: Money! }
"What the server changed since the basket was last read: PRICE_CHANGED, ITEM_REMOVED, QUANTITY_LIMITED, SHIPPING_REMOVED."
type BasketNotice { code: String! itemId: Int message: String! }
type Basket {
  "Opaque id of the basket (never the token)."
  id: String!
  currency: String!
  country: String
  items: [BasketItem!]!
  itemCount: Int!
  vat: [VatLine!]!
  subtotalNet: Money!
  subtotalGross: Money!
  shipping: ShippingMethod
  totalNet: Money!
  totalVat: Money!
  totalGross: Money!
  notices: [BasketNotice!]!
  "The quote the basket was made from (prices fixed until it expires)."
  quoteId: Int
}
type BasketPayload {
  basket: Basket!
  "Only from basketCreate for an anonymous caller: the basket's secret. It is never answered again."
  token: String
}
input BasketOptionInput { attribute: String! optionId: Int! }
input CheckoutAccountInput {
  firstName: String! lastName: String! email: String! street1: String! street2: String
  zip: String! place: String! state: String country: String! comment: String
}
type PaymentStep { gateway: String! "https only" redirectUrl: String clientSecret: String }
enum OrderStatus {
  UNDEFINED PENDING PROCESSING DELIVERED AWAITING_PAYMENT PAID PAYMENT_FAILED ON_HOLD BACKORDERED PACKED SHIPPED
  READY_FOR_PICKUP COMPLETED CANCELLED RETURN_REQUESTED RETURNED PARTIALLY_REFUNDED REFUNDED AWAITING_APPROVAL CUSTOM
}
type OrderItem {
  contentId: Int name: String! quantity: Int! vatPercent: Float! discountPercent: Float!
  unitNet: Money! unitGross: Money! lineNet: Money! lineGross: Money!
}
"Personal data: only for the buyer, their company's approvers and administrators, and shop administrators."
type OrderAccount {
  firstName: String! lastName: String! email: String! street1: String! street2: String
  zip: String! place: String! state: String country: String! comment: String
}
type Order {
  id: Int!
  orderNr: Int!
  status: OrderStatus!
  "The kernel's status id (1000 and up: custom statuses)."
  statusId: Int!
  statusName: String!
  created: String!
  currency: String!
  items: [OrderItem!]!
  vat: [VatLine!]!
  shipping: ShippingMethod
  totalNet: Money!
  totalVat: Money!
  totalGross: Money!
  account: OrderAccount
  company: OrderCompany
  "The user who approved it (orders of a company above its approval limit)."
  approvedBy: Int
}
type OrderCompany { id: Int! name: String! }
"A list stays under the query complexity limit (1000 by default) when it asks for summaries: read items with order(id)."
type OrderList { totalCount: Int! nodes: [Order!]! }
type CheckoutPayload {
  order: Order!
  "The signed token of shop/orderreceipt/<token>: the only way an anonymous buyer reads the order again."
  receiptToken: String!
  "The payment to make; null when the order needs none (zero total, approval first, invoice)."
  payment: PaymentStep
}
enum CompanyRole { BUYER APPROVER ADMIN }
type CompanyMember { userId: Int! name: String! role: CompanyRole! }
type Company {
  id: Int!
  name: String!
  vatId: String
  "The caller's role."
  role: CompanyRole!
  "Orders of a BUYER above it wait for approval; null: no limit."
  approvalLimit: Money
  priceList: String
  "Only for ADMIN."
  members: [CompanyMember!]!
}
enum QuoteStatus { REQUESTED OFFERED ACCEPTED DECLINED EXPIRED }
type QuoteItem { contentId: Int! name: String! quantity: Int! unitNet: Money unitGross: Money }
type Quote {
  id: Int! status: QuoteStatus! created: String! validUntil: String note: String currency: String!
  items: [QuoteItem!]! totalNet: Money totalGross: Money
}

extend type Query {
  "The caller's price of products (null for content that is not a product or cannot be read)."
  productPrice(contentId: Int!, currency: String, country: String, quantity: Int = 1, options: [BasketOptionInput!]): ProductPrice
  productPrices(contentIds: [Int!]!, currency: String, country: String): [ProductPrice!]!
  "The anonymous basket of the token, or (without one) the signed-in user's basket. null: no such basket."
  basket(token: String): Basket
  "The shipping methods for the basket's country and contents."
  shippingMethods(token: String): [ShippingMethod!]!
  "The signed-in caller's orders, newest first (policy shop/myorders)."
  myOrders(limit: Int = 20, offset: Int = 0): OrderList!
  "An order the caller may read (else NOT_FOUND)."
  order(id: Int!): Order
  "An order by the token of its receipt."
  orderByReceipt(receiptToken: String!): Order
  "The caller's company (null: not a company member)."
  company: Company
  "The quotes of the caller's company (an ADMIN or APPROVER) or of the caller."
  quotes: [Quote!]!
}

extend type Mutation {
  "Anonymous: a new basket and its token. Signed in: the user's basket (no token)."
  basketCreate(currency: String, country: String): BasketPayload!
  basketAddItem(token: String, contentId: Int!, quantity: Int! = 1, options: [BasketOptionInput!]): Basket!
  "quantity 0 removes the item."
  basketUpdateItem(token: String, itemId: Int!, quantity: Int!): Basket!
  basketRemoveItem(token: String, itemId: Int!): Basket!
  basketSetCountry(token: String, country: String!): Basket!
  basketSetCurrency(token: String, currency: String!): Basket!
  basketSetShipping(token: String, methodId: String!): Basket!
  "Signed in only: moves the items of an anonymous basket into the user's; the token is invalid afterwards."
  basketMerge(token: String!): Basket!
  "Places the order of the basket. expectedTotal: the totalGross amount the customer saw (decimal string)."
  checkout(token: String, account: CheckoutAccountInput!, expectedTotal: String!, idempotencyKey: String!): CheckoutPayload!
  "A company member asks for a quote for the basket."
  quoteRequest(token: String, note: String): Quote!
  "Turns an OFFERED quote into the caller's basket, prices fixed until validUntil."
  quoteAccept(id: Int!): Basket!
  "An APPROVER or ADMIN of the order's company approves (or declines) an order AWAITING_APPROVAL."
  orderApprove(id: Int!, approve: Boolean! = true): Order!
}
```

Rules of the proposal (the mock of `@exponentialcms/mock` follows them):

* **Anonymous fields** (`anonymousMutationFields()`): `basketCreate`, `basketAddItem`, `basketUpdateItem`,
  `basketRemoveItem`, `basketSetCountry`, `basketSetCurrency`, `basketSetShipping`, `checkout` (when the shop allows
  orders without an account). An anonymous call without a token, or with an unknown or expired one, answers
  NOT_FOUND with `reason: BASKET_NOT_FOUND`, as does any call on a basket that was checked out or merged; this is
  the only NOT_FOUND that means "the basket is gone" (a missing item or content is a plain NOT_FOUND). A signed-in
  call with a token answers BAD_USER_INPUT (`TOKEN_NOT_EXPECTED`; use `basketMerge`).
* **Policies**: `shop/buy` for every basket field and `checkout`; `shop/myorders` for `myOrders`; `shop/administrate`
  reads every order. Content that cannot be read is NOT_FOUND; content without a price is BAD_USER_INPUT
  (`reason: NOT_A_PRODUCT`).
* **Errors** (`extensions.reason` beside the code): `PRICE_CHANGED` (checkout, with `extensions.totalGross`),
  `EMPTY_BASKET`, `NOT_A_PRODUCT`, `UNKNOWN_OPTION`, `UNKNOWN_COUNTRY`, `UNKNOWN_CURRENCY`, `UNKNOWN_SHIPPING`,
  `QUANTITY` (outside 1..MaxQuantity), `DUPLICATE_OPTION` (an option field chosen twice), `QUOTE_STATUS`,
  `QUOTE_LINE`, `QUOTE_EXPIRED`, `ORDER_STATUS`, `ACCOUNT` (with `fieldErrors`), `TOKEN_NOT_EXPECTED`, and on
  NOT_FOUND `BASKET_NOT_FOUND`; on FORBIDDEN `NOT_APPROVER`.
* **Caching**: every answer that touches a basket, an order, a company, a quote or a `productPrice` of a signed-in
  caller is `private, no-store` and has no purge tags; the response cache never stores it.
* **Storage**: an anonymous basket is an `ezbasket` row with `session_id = "api:" + sha256(token)` and its own
  expiry (`[BasketSettings] ApiBasketTTL`, proposed 30 days of inactivity); `cleanupExpired()` removes those rows by
  that expiry, since they have no `ezsession` row. A user's basket is keyed by `user:<id>`.
* **Rounding**: line totals are rounded once, `round(quantity * unit * (100 - discount) / 100, fractionDigits)` with
  `[MathSettings]` (exact decimal arithmetic instead of floats), totals are the sums of the rounded lines, VAT lines
  are grouped by percent. Note: today's `eZOrder` rounds every line to **two** digits (`round(x, 2)`) whatever the
  currency; the proposal rounds to the currency's digits (0 for JPY, 3 for KWD). For EUR and USD both agree;
  `lineTotal(..., { kernelOrderRounding: true })` reproduces today's kernel exactly.
* **kernelRound** follows `eZPHPMath` step by step, including its quirk that `ceil` and `floor` lower the precision
  to the number of fraction digits the value has (`$fractLen < $precision`), which moves a `RoundingTarget`
  (`ceil(89.4, 2, target 5)` is 89.5, not 89.45).
* **Events**: the journal gains `order.placed`, `order.status`, `order.paid` (ids and status only, never personal
  data) for webhooks and subscriptions.
* **Payment webhooks** stay in the gateway extensions (each checks its provider's signature on the raw body).

Piece names used by the package (`KERNEL_PIECES`): `prices` (`Money`, `productPrice`, `productPrices`), `basket`
(the basket query and the basket mutations), `shipping` (`shippingMethods`, `basketSetShipping`), `basketMerge`,
`checkout`, `orders` (`myOrders`, `order`, `orderByReceipt`), `companies` (`company`, `orderApprove`), `quotes`
(`quotes`, `quoteRequest`, `quoteAccept`), and `trustedProxy` (a key scope `shop:proxy` that lets a BFF pass the
visitor address for the per-caller limits; not visible in a schema). `detectKernelPieces(client)` reads the schema
by introspection.

## 5. What the package does on today's kernel

* Money: exact integer minor units per currency, parsing of the kernel's floats without float noise, arithmetic,
  the kernel's rounding modes (none, round, ceil, floor, with precision and target), formatting with `Intl`.
* VAT: gross from net and net from gross like `eZSimplePrice`, discounts, line totals like `eZOrder`, VAT lines,
  and the VAT rule choice of `eZDefaultVATHandler` for rules the application supplies.
* Prices from `Price` and `[CurrencyPrice]` values, options' `additionalPrice`.
* Products, prices, the basket, merge at sign-in, checkout and orders through the API contract (section 6), the
  default client `createCommerceClient`.
* Shipping methods, a basket's country and currency, receipts and B2B through the GraphQL proposal
  (`createGraphQLCommerceClient`): each call checks the pieces the site offers and throws `KernelPieceMissingError`
  naming the piece and its signature when one is missing. B2B is not in the kernel.

## 6. The kernel's API contract: the feature set `commerce`

Exponential 6.0.15 or later (off by default; a site switches the set on per siteaccess with
`rest.ini [ApiOperationSettings] EnabledSetList[]=commerce`). The operations, below `/api/content/v1/commerce`, and
what the contract client makes of each:

| Operation | REST | Policy | `CommerceClient` |
|---|---|---|---|
| `commerce.products` | `GET /products?parentNodeId&q&sort&currency&limit&offset` | public | `products(query)` |
| `commerce.product` | `GET /products/{nodeId}?currency` | public | `productPrice(product)`, `productPrices(products)` |
| `commerce.basket.create` | `POST /basket` | `shop/buy` | `createBasket()`: anonymous, a new basket and its token; signed in, the user's |
| `commerce.basket.get` | `GET /basket` | `shop/buy` | `basket(ref)`; `mergeBasket(token)` for a signed-in user |
| `commerce.basket.add` | `POST /basket/lines` `{nodeId, quantity, options}` | `shop/buy` | `addItem` |
| `commerce.basket.update` | `PATCH /basket/lines/{lineId}` `{quantity}` (0 removes) | `shop/buy` | `updateItem` |
| `commerce.basket.remove` | `DELETE /basket/lines/{lineId}` | `shop/buy` | `removeItem` |
| `commerce.checkout.start` | `POST /checkout` (account and address) | `shop/buy` | `checkout`, step 1: the temporary order, `review` |
| `commerce.checkout.confirm` | `POST /checkout/confirm` | `shop/buy` | `checkout`, step 3: `placed`, or `payment` with an https `redirectUrl` |
| `commerce.checkout.cancel` | `POST /checkout/cancel` | `shop/buy` | `checkout`, when the total changed |
| `commerce.orders`, `commerce.order` | `GET /orders`, `GET /orders/{orderId}` | signed-in | `orders`, `order` |
| `commerce.wishlist.*` | `GET /wishlist`, `POST /wishlist/items`, `DELETE /wishlist/items/{itemId}` | signed-in | through `@exponentialcms/api` directly |

**Baskets.** An anonymous client calls `commerce.basket.create` once and sends the `token` back in the header
`X-Exponential-Basket` (`BASKET_HEADER`). The token is `<32 hex id>.<32 hex HMAC>`, signed with the site's secret
`api_basket_signing`; the session key of the basket is derived from it and never handed out. A signed-in user has one
API basket; a signed-in request that also sends a token moves the token's lines into the user's basket and removes
the token's basket (`mergeBasket`). A basket expires like a session basket (`site.ini [Session] SessionTimeout` after
its last use). The BFF of `/server` keeps the token exactly as in section 2: in its store, never in the browser.

**Products by node.** The contract addresses a product by its node. `addItem` and `productPrice` take `{ nodeId }`,
or a content id, which the client turns into the main node with `GET /content/{contentId}` of the core contract
(`mainLocationId`) or with `nodeIdOf` of its options (a front end that reads content over GraphQL asks for its
location there).

**Checkout.** The contract has no `expectedTotal` and no idempotency key. The client keeps both rules of section 2 in
three calls: `commerce.checkout.start` makes the temporary order and runs the shop's confirm step (shipping,
discounts), nothing is charged; the client compares its `totalIncVat` with the total the customer saw and, when it
differs, cancels the checkout and throws `PriceChangedError` with the new total; only then `commerce.checkout.confirm`
runs the shop's checkout. A basket has one temporary order, so a second attempt on the same basket confirms the same
order (a double click places one order). The order completes on the gateway's callback, never because a browser
comes back; until then the basket answers `checkoutOrderId` and refuses changes (409 `checkout_running`). A
`redirectUrl` is answered only when the gateway gives an https address; the client then checks it against
`paymentHosts`.

**Values.** The contract's amounts are numbers rounded to 4 digits (`expCommerceExport::num()`); the client reads them
as exact `Money` in the currency's minor units (`parseMoney`, half away from zero, as `eZOrder` rounds a line). A
line's unit prices include the discount; the client derives the undiscounted unit from the discount percent. The
contract has no basket id, buyer country, price source, price list, notices or receipt token: `id` is `''`,
`country` `null`, `source` `PRICE`, `notices` `[]`, `receiptToken` `''`; it adds `vatKnown` and `checkoutOrderId`. An
order is answered without its account (personal data); the order of a checkout has it.

**Problems → errors.** Every refusal is an RFC 9457 problem document (`application/problem+json`, `code`). The client
throws `CommerceError` (`status`, `code`, `errors`), and `BasketGoneError` for the three codes that mean the basket
itself is gone; `isBasketGone(error)` answers the same for the GraphQL proposal's `BASKET_NOT_FOUND`.

| Status, code | When | The BFF answers |
|---|---|---|
| 401 `basket_token_invalid` | a forged token (or the site's secret changed) | replaces the token once (`BasketGoneError`) |
| 401 `basket_token_required` | a basket change without a token | replaces the token once (`BasketGoneError`) |
| 404 `basket_gone` | the token's basket expired or was checked out | replaces the token once (`BasketGoneError`) |
| 404 `not_found` | no readable product at the node, a line of another basket, another customer's order | 404 `not_found` |
| 409 `checkout_running` | a basket change while a checkout runs | 409 `checkout_running` |
| 409 `basket_empty`, `no_checkout` | checkout of an empty basket; confirm or cancel without a running checkout | 400 `empty_basket`, 409 `no_checkout` |
| 401 `sign_in_required` | an anonymous checkout where `shop.ini AllowGuestCheckout` is not `true` | 401 `sign_in_required` |
| 401 `unauthorized`, 403 `forbidden` | the policy (`shop/buy`, a signed-in user) | 403 `forbidden` |
| 403 `insufficient_scope` | an API key without `read` (reads) or `edit` (changes) | 502 `upstream_error` (`onError`: a configuration fault) |
| 422 `invalid` | the input schema (`errors[]`: `/quantity: less than 1`, `/price: not allowed here`), an option that does not exist | 400 `invalid_input` |
| 429 `rate_limited` | the site's limits | 429 `rate_limited` |
| 500 `internal` | the shop's add-to-basket or checkout operation did not run | 502 `upstream_error` (`onError`) |
| 503 `unavailable` | the site has no secret store for basket tokens | 502 `upstream_error` (`onError`) |

The reference document of `@exponentialcms/api` (from 96dacee; pinned at 28ab35b) names these problems: each commerce operation lists
the statuses it answers (401, 404, 409, 422, 500, 503 as they apply) with the codes of each status, and
`Problem.code` has every code above. The package's tests hold the mock to that document exactly: every status the
mock answers is one the operation lists, and every problem's code is one the operation names for that status.

**What the contract does not have.** `basketTerms` (a basket's country and currency: VAT is the rule of `*` or a
fixed VAT type, the currency the shop's), `shipping` (a choice of methods: the shop's shipping handler adds its cost
to `totals`), `receipts` (`orderByReceipt`), and B2B: `companies` (company accounts, price lists, approval) and
`quotes`. B2B is not in the kernel; its API is the proposal of section 4, served by `createGraphQLCommerceClient` and the
mock's option `shop`. The contract's prices carry the kernel's only customer-specific pricing: the discount percent of
the discount rules of the user and their groups.
