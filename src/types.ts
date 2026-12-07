/**
 * The values of the shop as the clients return them: the shapes of the GraphQL proposal (docs/design.md, section 4),
 * which the API contract's client fills too (docs/design.md, section 6, says how each value maps).
 */

import type { Money } from './money.js';

/**
 * Where a price came from.
 *
 * @example
 * ```ts
 * import type { PriceSource } from '@exponentialcms/commerce';
 * const price = await shop.productPrice({ nodeId: 61 });
 * const source: PriceSource | undefined = price?.source; // 'PRICE' on the API contract
 * ```
 */
export type PriceSource = 'PRICE' | 'MULTI_PRICE' | 'PRICE_LIST' | 'QUOTE';

/**
 * The caller's price of a product (`productPrice`).
 *
 * @example
 * ```ts
 * import type { ProductPrice } from '@exponentialcms/commerce';
 * import { formatMoney } from '@exponentialcms/commerce';
 *
 * const price: ProductPrice | null = await shop.productPrice({ nodeId: 61 }, { currency: 'EUR' });
 * if (price) console.log(formatMoney(price.unitGrossDiscounted, 'de-DE'), price.vatPercent);
 * ```
 */
export interface ProductPrice {
  contentId: number;
  /** The product's node (the API contract answers it; the GraphQL proposal does not). */
  nodeId?: number | null;
  currency: string;
  country: string | null;
  vatPercent: number;
  vatIncluded: boolean;
  discountPercent: number;
  unitNet: Money;
  unitGross: Money;
  unitNetDiscounted: Money;
  unitGrossDiscounted: Money;
  source: PriceSource;
  priceList: string | null;
}

/**
 * The VAT of one percentage in a basket or an order: net, VAT and gross of every line with that percentage.
 *
 * @example
 * ```ts
 * import type { VatLineValue } from '@exponentialcms/commerce';
 * import { toDecimal } from '@exponentialcms/commerce';
 *
 * const vat: VatLineValue[] = basket.vat;
 * for (const line of vat) console.log(`${line.percent} %`, toDecimal(line.vat));
 * ```
 */
export interface VatLineValue {
  percent: number;
  net: Money;
  vat: Money;
  gross: Money;
}

/**
 * A chosen option of a basket item: the option field, the option, its text and the price it adds.
 *
 * @example
 * ```ts
 * import type { BasketItemOption } from '@exponentialcms/commerce';
 * const options: BasketItemOption[] = basket.items[0]?.options ?? [];
 * for (const o of options) console.log(o.attribute, o.value);
 * ```
 */
export interface BasketItemOption {
  attribute: string;
  optionId: number;
  value: string;
  additional: Money;
}

/**
 * One line of a basket: the product, its quantity and options, its price for the caller and the line totals.
 *
 * @example
 * ```ts
 * import type { BasketItem } from '@exponentialcms/commerce';
 * import { toDecimal } from '@exponentialcms/commerce';
 *
 * for (const item of basket.items satisfies BasketItem[]) {
 *   console.log(item.name, item.quantity, toDecimal(item.lineGross));
 * }
 * ```
 */
export interface BasketItem {
  id: number;
  contentId: number;
  /** The product's main node (the API contract answers it). */
  nodeId?: number | null;
  name: string;
  quantity: number;
  options: BasketItemOption[];
  price: ProductPrice;
  lineNet: Money;
  lineGross: Money;
}

/**
 * A shipping method with its cost (on the API contract, the cost the shop's shipping handler added).
 *
 * @example
 * ```ts
 * import type { ShippingMethod } from '@exponentialcms/commerce';
 * import { formatMoney } from '@exponentialcms/commerce';
 *
 * const shipping: ShippingMethod | null = basket.shipping;
 * if (shipping) console.log(shipping.name, formatMoney(shipping.gross, 'en-US'));
 * ```
 */
export interface ShippingMethod {
  id: string;
  name: string;
  vatPercent: number;
  net: Money;
  gross: Money;
}

/**
 * A notice of the server about a basket (the GraphQL proposal): a price that changed, an item that is gone.
 *
 * @example
 * ```ts
 * import type { BasketNotice } from '@exponentialcms/commerce';
 * const notices: BasketNotice[] = basket.notices; // always empty on the API contract
 * for (const n of notices) console.log(n.code, n.message);
 * ```
 */
export interface BasketNotice {
  code: string;
  itemId: number | null;
  message: string;
}

/**
 * A basket as both clients answer it: its items, VAT per rate, shipping and totals, every amount from the server.
 *
 * @example
 * ```ts
 * import type { Basket } from '@exponentialcms/commerce';
 * import { formatMoney } from '@exponentialcms/commerce';
 *
 * const current: Basket | null = await shop.basket({ token: 'basket-token-from-your-store' });
 * if (current) console.log(current.itemCount, formatMoney(current.totalGross, 'en-US'));
 * ```
 */
export interface Basket {
  id: string;
  currency: string;
  country: string | null;
  items: BasketItem[];
  itemCount: number;
  vat: VatLineValue[];
  subtotalNet: Money;
  subtotalGross: Money;
  shipping: ShippingMethod | null;
  totalNet: Money;
  totalVat: Money;
  totalGross: Money;
  notices: BasketNotice[];
  quoteId: number | null;
  /** The API contract: the VAT is known (a dynamic VAT type needs the buyer's country). */
  vatKnown?: boolean;
  /** The API contract: the temporary order of a running checkout (changes answer `checkout_running` meanwhile). */
  checkoutOrderId?: number | null;
}

/**
 * A chosen option of an item: the option field's identifier and the option's id.
 *
 * @example
 * ```ts
 * import type { BasketOptionInput } from '@exponentialcms/commerce';
 * // the API contract: the option field's attribute id (as a string) and the choice id
 * const options: BasketOptionInput[] = [{ attribute: '412', optionId: 2 }];
 * await shop.addItem({ nodeId: 61, quantity: 1, options });
 * ```
 */
export interface BasketOptionInput {
  attribute: string;
  optionId: number;
}

/**
 * The account data of an order (personal data).
 *
 * @example
 * ```ts
 * import type { CheckoutAccount } from '@exponentialcms/commerce';
 * const account: CheckoutAccount = {
 *   firstName: 'Ann',
 *   lastName: 'Example',
 *   email: 'ann@example.com',
 *   street1: 'Main Street 1',
 *   zip: '10115',
 *   place: 'Berlin',
 *   country: 'DE',
 * };
 * await shop.checkout({ token: 'basket-token-from-your-store', account, expectedTotal: '59.97' });
 * ```
 */
export interface CheckoutAccount {
  firstName: string;
  lastName: string;
  email: string;
  street1: string;
  street2?: string | null;
  zip: string;
  place: string;
  state?: string | null;
  country: string;
  comment?: string | null;
}

/**
 * The status of an order: the kernel's order statuses (eZOrderStatus) by name, `AWAITING_APPROVAL` of the B2B proposal, and `CUSTOM` for a status a site added.
 *
 * @example
 * ```ts
 * import type { OrderStatus } from '@exponentialcms/commerce';
 * const order = await shop.order(1007);
 * const status: OrderStatus | undefined = order?.status;
 * if (status === 'SHIPPED') console.log('on its way');
 * ```
 */
export type OrderStatus =
  | 'UNDEFINED'
  | 'PENDING'
  | 'PROCESSING'
  | 'DELIVERED'
  | 'AWAITING_PAYMENT'
  | 'PAID'
  | 'PAYMENT_FAILED'
  | 'ON_HOLD'
  | 'BACKORDERED'
  | 'PACKED'
  | 'SHIPPED'
  | 'READY_FOR_PICKUP'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'RETURN_REQUESTED'
  | 'RETURNED'
  | 'PARTIALLY_REFUNDED'
  | 'REFUNDED'
  | 'AWAITING_APPROVAL'
  | 'CUSTOM';

/**
 * One line of an order, with its prices as the order recorded them.
 *
 * @example
 * ```ts
 * import type { OrderItem } from '@exponentialcms/commerce';
 * const order = await shop.order(1007);
 * const items: OrderItem[] = order?.items ?? [];
 * for (const item of items) console.log(item.name, item.quantity);
 * ```
 */
export interface OrderItem {
  contentId: number | null;
  name: string;
  quantity: number;
  vatPercent: number;
  discountPercent: number;
  unitNet: Money;
  unitGross: Money;
  lineNet: Money;
  lineGross: Money;
}

/**
 * The buyer's account and address of an order (personal data: the API contract answers it only for the order of a checkout).
 *
 * @example
 * ```ts
 * import type { OrderAccount } from '@exponentialcms/commerce';
 * const order = await shop.order(1007);
 * const account: OrderAccount | null = order?.account ?? null; // null when the order is read later
 * ```
 */
export interface OrderAccount {
  firstName: string;
  lastName: string;
  email: string;
  street1: string;
  street2: string | null;
  zip: string;
  place: string;
  state: string | null;
  country: string;
  comment: string | null;
}

/**
 * A member's role in a company account (B2B, the GraphQL proposal): a buyer orders, an approver or admin approves orders above the buyer's limit.
 *
 * @example
 * ```ts
 * import type { CompanyRole } from '@exponentialcms/commerce';
 * const company = await shop.company();
 * const role: CompanyRole | undefined = company?.role;
 * if (role === 'APPROVER' || role === 'ADMIN') console.log('may approve orders');
 * ```
 */
export type CompanyRole = 'BUYER' | 'APPROVER' | 'ADMIN';

/**
 * A member of a company account (B2B, the GraphQL proposal).
 *
 * @example
 * ```ts
 * import type { CompanyMember } from '@exponentialcms/commerce';
 * const company = await shop.company();
 * const members: CompanyMember[] = company?.members ?? [];
 * for (const m of members) console.log(m.name, m.role);
 * ```
 */
export interface CompanyMember {
  userId: number;
  name: string;
  role: CompanyRole;
}

/**
 * The caller's company account (B2B, the GraphQL proposal): role, approval limit and price list.
 *
 * @example
 * ```ts
 * import type { Company } from '@exponentialcms/commerce';
 * const company: Company | null = await shop.company(); // throws KernelPieceMissingError on the API contract
 * console.log(company?.name, company?.priceList);
 * ```
 */
export interface Company {
  id: number;
  name: string;
  vatId: string | null;
  role: CompanyRole;
  approvalLimit: Money | null;
  priceList: string | null;
  members: CompanyMember[];
}

/**
 * An order with its lines, VAT, shipping and totals.
 *
 * @example
 * ```ts
 * import type { Order } from '@exponentialcms/commerce';
 * import { formatMoney } from '@exponentialcms/commerce';
 *
 * const order: Order | null = await shop.order(1007);
 * if (order) console.log(order.orderNr, order.statusName, formatMoney(order.totalGross, 'en-US'));
 * ```
 */
export interface Order {
  id: number;
  orderNr: number;
  status: OrderStatus;
  statusId: number;
  statusName: string;
  created: string;
  currency: string;
  items: OrderItem[];
  vat: VatLineValue[];
  shipping: ShippingMethod | null;
  totalNet: Money;
  totalVat: Money;
  totalGross: Money;
  account: OrderAccount | null;
  company: { id: number; name: string } | null;
  approvedBy: number | null;
}

/**
 * An order in a list (`myOrders`): without items and account data; read one with `order(id)`.
 *
 * @example
 * ```ts
 * import type { OrderSummary } from '@exponentialcms/commerce';
 * const { nodes } = await shop.orders({ limit: 10 });
 * const latest: OrderSummary | undefined = nodes[0];
 * console.log(latest?.orderNr, latest?.status);
 * ```
 */
export type OrderSummary = Pick<Order, 'id' | 'orderNr' | 'status' | 'statusId' | 'statusName' | 'created' | 'currency' | 'approvedBy' | 'totalNet' | 'totalVat' | 'totalGross' | 'company'>;

/**
 * A page of the caller's orders, newest first, with the total count.
 *
 * @example
 * ```ts
 * import type { OrderList } from '@exponentialcms/commerce';
 * const page: OrderList = await shop.orders({ limit: 20, offset: 0 });
 * console.log(`${page.nodes.length} of ${page.totalCount}`);
 * ```
 */
export interface OrderList {
  totalCount: number;
  nodes: OrderSummary[];
}

/**
 * What a checkout needs next to be paid: the payment gateway's https page (`redirectUrl`), or a client secret for a payment form on the page.
 *
 * @example
 * ```ts
 * import type { PaymentStep } from '@exponentialcms/commerce';
 * const result = await shop.checkout({ token: 'basket-token-from-your-store', account, expectedTotal: '59.97' });
 * const payment: PaymentStep | null = result.payment;
 * if (payment?.redirectUrl) console.log('send the buyer to', payment.redirectUrl);
 * declare const account: import('@exponentialcms/commerce').CheckoutAccount;
 * ```
 */
export interface PaymentStep {
  gateway: string;
  /** Checked: an https address (anything else is moved to `blockedRedirectUrl` and this is null). */
  redirectUrl: string | null;
  clientSecret: string | null;
  /** A redirect address the server answered that is not https (never follow it). */
  blockedRedirectUrl?: string;
}

/**
 * The answer of a checkout: the order (placed, or awaiting payment), a receipt token (the GraphQL proposal) and the payment step, if any.
 *
 * @example
 * ```ts
 * import type { CheckoutResult } from '@exponentialcms/commerce';
 * const result: CheckoutResult = await shop.checkout({ token: 'basket-token-from-your-store', account, expectedTotal: '59.97' });
 * console.log(result.order.status); // 'PENDING' when placed, 'AWAITING_PAYMENT' with a payment step
 * declare const account: import('@exponentialcms/commerce').CheckoutAccount;
 * ```
 */
export interface CheckoutResult {
  order: Order;
  receiptToken: string;
  payment: PaymentStep | null;
}

/**
 * The status of a quote (B2B, the GraphQL proposal).
 *
 * @example
 * ```ts
 * import type { QuoteStatus } from '@exponentialcms/commerce';
 * const quotes = await shop.quotes();
 * const offered = quotes.filter((q) => q.status === ('OFFERED' satisfies QuoteStatus));
 * ```
 */
export type QuoteStatus = 'REQUESTED' | 'OFFERED' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED';

/**
 * One line of a quote; its prices are null until the shop offers them.
 *
 * @example
 * ```ts
 * import type { QuoteItem } from '@exponentialcms/commerce';
 * const [quote] = await shop.quotes();
 * const items: QuoteItem[] = quote?.items ?? [];
 * for (const item of items) console.log(item.name, item.quantity, item.unitNet);
 * ```
 */
export interface QuoteItem {
  contentId: number;
  name: string;
  quantity: number;
  unitNet: Money | null;
  unitGross: Money | null;
}

/**
 * A quote (B2B, the GraphQL proposal): a basket the shop prices by hand, which the buyer accepts into the basket.
 *
 * @example
 * ```ts
 * import type { Quote } from '@exponentialcms/commerce';
 * const quote: Quote = await shop.requestQuote({ token: 'basket-token-from-your-store', note: '200 pieces, delivery in March' });
 * console.log(quote.status); // 'REQUESTED'
 * ```
 */
export interface Quote {
  id: number;
  status: QuoteStatus;
  created: string;
  validUntil: string | null;
  note: string | null;
  currency: string;
  items: QuoteItem[];
  totalNet: Money | null;
  totalGross: Money | null;
}
