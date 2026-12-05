/**
 * The values of the shop as the clients return them: the shapes of the GraphQL proposal (docs/design.md, section 4),
 * which the API contract's client fills too (docs/design.md, section 6, says how each value maps).
 */

import type { Money } from './money.js';

/** Where a price came from. */
export type PriceSource = 'PRICE' | 'MULTI_PRICE' | 'PRICE_LIST' | 'QUOTE';

/** The caller's price of a product (`productPrice`). */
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

export interface VatLineValue {
  percent: number;
  net: Money;
  vat: Money;
  gross: Money;
}

export interface BasketItemOption {
  attribute: string;
  optionId: number;
  value: string;
  additional: Money;
}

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

export interface ShippingMethod {
  id: string;
  name: string;
  vatPercent: number;
  net: Money;
  gross: Money;
}

export interface BasketNotice {
  code: string;
  itemId: number | null;
  message: string;
}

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

/** A chosen option of an item: the option field's identifier and the option's id. */
export interface BasketOptionInput {
  attribute: string;
  optionId: number;
}

/** The account data of an order (personal data). */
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

export type CompanyRole = 'BUYER' | 'APPROVER' | 'ADMIN';

export interface CompanyMember {
  userId: number;
  name: string;
  role: CompanyRole;
}

export interface Company {
  id: number;
  name: string;
  vatId: string | null;
  role: CompanyRole;
  approvalLimit: Money | null;
  priceList: string | null;
  members: CompanyMember[];
}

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

/** An order in a list (`myOrders`): without items and account data; read one with `order(id)`. */
export type OrderSummary = Pick<Order, 'id' | 'orderNr' | 'status' | 'statusId' | 'statusName' | 'created' | 'currency' | 'approvedBy' | 'totalNet' | 'totalVat' | 'totalGross' | 'company'>;

export interface OrderList {
  totalCount: number;
  nodes: OrderSummary[];
}

export interface PaymentStep {
  gateway: string;
  /** Checked: an https address (anything else is moved to `blockedRedirectUrl` and this is null). */
  redirectUrl: string | null;
  clientSecret: string | null;
  /** A redirect address the server answered that is not https (never follow it). */
  blockedRedirectUrl?: string;
}

export interface CheckoutResult {
  order: Order;
  receiptToken: string;
  payment: PaymentStep | null;
}

export type QuoteStatus = 'REQUESTED' | 'OFFERED' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED';

export interface QuoteItem {
  contentId: number;
  name: string;
  quantity: number;
  unitNet: Money | null;
  unitGross: Money | null;
}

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
