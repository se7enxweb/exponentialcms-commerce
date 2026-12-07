/**
 * The shop client interface, and its implementation over the GraphQL proposal (docs/design.md, section 4): prices,
 * the basket, checkout, orders and business customers. The default client speaks the kernel's API contract instead
 * (src/contract.ts, {@link createCommerceClient}); this one stays for what only the proposal has, B2B (companies,
 * price lists, quotes, approval), which the kernel does not have. Every call checks the pieces the site offers first and
 * throws {@link KernelPieceMissingError} when one is missing. No call takes a price: items are added by content (or
 * node) id, quantity and option ids, and every amount comes from the server.
 */

import { ExponentialGraphQLError, type ExponentialClient } from '@exponentialcms/client';
import { KernelPieceMissingError, requireKernelPiece, type KernelPieceName, type KernelPieces } from './kernel.js';
import { money, parseMoney, toDecimal, type Money } from './money.js';
import type {
  Basket,
  BasketOptionInput,
  CheckoutAccount,
  CheckoutResult,
  Company,
  Order,
  OrderList,
  ProductPrice,
  Quote,
  ShippingMethod,
} from './types.js';

const MONEY = 'currency minor fractionDigits';
const PRICE = `contentId currency country vatPercent vatIncluded discountPercent unitNet { ${MONEY} } unitGross { ${MONEY} } unitNetDiscounted { ${MONEY} } unitGrossDiscounted { ${MONEY} } source priceList`;
const SHIPPING = `id name vatPercent net { ${MONEY} } gross { ${MONEY} }`;
const VAT = `percent net { ${MONEY} } vat { ${MONEY} } gross { ${MONEY} }`;
const BASKET = `id currency country itemCount quoteId
  items { id contentId name quantity options { attribute optionId value additional { ${MONEY} } } price { ${PRICE} } lineNet { ${MONEY} } lineGross { ${MONEY} } }
  vat { ${VAT} } subtotalNet { ${MONEY} } subtotalGross { ${MONEY} } shipping { ${SHIPPING} }
  totalNet { ${MONEY} } totalVat { ${MONEY} } totalGross { ${MONEY} } notices { code itemId message }`;
const ORDER = `id orderNr status statusId statusName created currency approvedBy
  items { contentId name quantity vatPercent discountPercent unitNet { ${MONEY} } unitGross { ${MONEY} } lineNet { ${MONEY} } lineGross { ${MONEY} } }
  vat { ${VAT} } shipping { ${SHIPPING} } totalNet { ${MONEY} } totalVat { ${MONEY} } totalGross { ${MONEY} }
  account { firstName lastName email street1 street2 zip place state country comment } company { id name }`;
const ORDER_SUMMARY = `id orderNr status statusId statusName created currency approvedBy totalNet { ${MONEY} } totalVat { ${MONEY} } totalGross { ${MONEY} } company { id name }`;
const QUOTE = `id status created validUntil note currency items { contentId name quantity unitNet { ${MONEY} } unitGross { ${MONEY} } } totalNet { ${MONEY} } totalGross { ${MONEY} }`;
const COMPANY = `id name vatId role approvalLimit { ${MONEY} } priceList members { userId name role }`;

/**
 * The default largest quantity of one item (the proposed `[BasketSettings] MaxQuantity`).
 *
 * @example
 * ```ts
 * import { MAX_QUANTITY } from '@exponentialcms/commerce';
 *
 * const quantity = Math.min(Number('12'), MAX_QUANTITY); // the client refuses more before sending
 * ```
 */
export const MAX_QUANTITY = 999;

const CURRENCY = /^[A-Z]{3}$/;
const COUNTRY = /^[A-Z]{2}$/;
const TOKEN = /^[A-Za-z0-9_-]{16,256}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * The server refused a checkout because the total changed since the customer saw it (`reason: PRICE_CHANGED`).
 *
 * @example
 * ```ts
 * import { PriceChangedError, formatMoney } from '@exponentialcms/commerce';
 *
 * try {
 *   await shop.checkout({ token: 'basket-token-from-your-store', account, expectedTotal: '59.97' });
 * } catch (error) {
 *   if (error instanceof PriceChangedError && error.totalGross) console.log('New total:', formatMoney(error.totalGross, 'en-US'));
 * }
 * declare const account: import('@exponentialcms/commerce').CheckoutAccount;
 * ```
 */
export class PriceChangedError extends Error {
  /** The new total, when the server answered it. */
  readonly totalGross: Money | undefined;

  constructor(totalGross: Money | undefined) {
    super(`The total changed${totalGross ? ` to ${toDecimal(totalGross)} ${totalGross.currency}` : ''}; show the basket again before checkout.`);
    this.name = 'PriceChangedError';
    this.totalGross = totalGross;
  }
}

/**
 * Options of {@link createGraphQLCommerceClient}.
 *
 * @example
 * ```ts
 * import type { GraphQLCommerceClientOptions } from '@exponentialcms/commerce';
 * import { createGraphQLCommerceClient } from '@exponentialcms/commerce';
 *
 * const options: GraphQLCommerceClientOptions = { client, pieces: new Set(['prices', 'companies', 'quotes']), maxQuantity: 50 };
 * const b2b = createGraphQLCommerceClient(options);
 * console.log(await b2b.company());
 * ```
 */
export interface GraphQLCommerceClientOptions {
  /** The client to send with: anonymous (or a server key) for anonymous baskets, a user's token for theirs. */
  client: Pick<ExponentialClient, 'request'>;
  /** The pieces the site offers ({@link detectKernelPieces}); undefined: send and let the server answer. */
  pieces?: KernelPieces;
  /** The largest quantity of one item accepted before sending (default 999). */
  maxQuantity?: number;
  /** Hosts a payment redirect may go to (default: any https host). A redirect elsewhere goes to `blockedRedirectUrl`. */
  paymentHosts?: readonly string[];
  /** Headers sent with every request of this client (see {@link CommerceClient.withHeaders}). */
  headers?: Record<string, string>;
}

/**
 * The basket a call works on: an anonymous basket's token, or none for the signed-in user's basket.
 *
 * @example
 * ```ts
 * import type { BasketRef } from '@exponentialcms/commerce';
 * const anonymous: BasketRef = { token: 'basket-token-from-your-store' };
 * const signedIn: BasketRef = {}; // the signed-in user's own basket
 * await shop.basket(anonymous);
 * await shop.basket(signedIn);
 * ```
 */
export interface BasketRef {
  token?: string | undefined;
}

/**
 * A product: its content id, or its node (the API contract addresses products by node; with a content id only, the
 * contract client looks up the main node). The GraphQL proposal needs the content id.
 *
 * @example
 * ```ts
 * import type { ProductRef } from '@exponentialcms/commerce';
 * const byNode: ProductRef = { nodeId: 61 };
 * const byContent: ProductRef = { contentId: 57 };
 * await shop.productPrice(byNode);
 * await shop.productPrice(byContent);
 * ```
 */
export type ProductRef = { contentId: number; nodeId?: number | undefined } | { nodeId: number; contentId?: number | undefined };

/**
 * A product of a list (`products`, the API contract's commerce.products).
 *
 * @example
 * ```ts
 * import type { ProductListItem } from '@exponentialcms/commerce';
 * const { nodes } = await shop.products({ parentNodeId: 60, limit: 12 });
 * const first: ProductListItem | undefined = nodes[0];
 * console.log(first?.name, first?.price?.unitGross);
 * ```
 */
export interface ProductListItem {
  nodeId: number;
  contentId: number;
  name: string;
  classIdentifier: string;
  urlAlias: string;
  hasOptions: boolean;
  /** The caller's price (null: no price, or none in the currency asked for). */
  price: ProductPrice | null;
}

/**
 * The shop: over the API contract ({@link createCommerceClient}) or the GraphQL proposal ({@link createGraphQLCommerceClient}).
 *
 * @example
 * ```ts
 * import type { CommerceClient } from '@exponentialcms/commerce';
 * import { createCommerceClient, formatMoney } from '@exponentialcms/commerce';
 *
 * const shop: CommerceClient = createCommerceClient({ baseUrl: 'https://www.example.com' });
 * const { basket, token } = await shop.createBasket();
 * const next = await shop.addItem({ token: token ?? undefined, nodeId: 61, quantity: 2 });
 * console.log(basket.itemCount, formatMoney(next.totalGross, 'en-US'));
 * ```
 */
export interface CommerceClient {
  readonly pieces: KernelPieces | undefined;
  /**
   * The same client sending these headers too: a BFF passes the visitor address (`X-Forwarded-For`) with a key that
   * has the proposed scope `shop:proxy`, so the per-caller limits of the site count visitors, not the BFF.
   */
  withHeaders(headers: Record<string, string>): CommerceClient;
  /** Products below a node (default: all), by name, newest first or by words (the API contract only: piece `catalogue`). */
  products(query?: { parentNodeId?: number; q?: string; sort?: 'name' | 'published'; currency?: string; limit?: number; offset?: number }): Promise<{ totalCount: number; nodes: ProductListItem[] }>;
  /** A product's price for the caller (a number is a content id). */
  productPrice(product: number | ProductRef, options?: { currency?: string; country?: string; quantity?: number; options?: BasketOptionInput[] }): Promise<ProductPrice | null>;
  productPrices(products: readonly (number | ProductRef)[], options?: { currency?: string; country?: string }): Promise<ProductPrice[]>;
  createBasket(options?: { currency?: string; country?: string }): Promise<{ basket: Basket; token: string | null }>;
  basket(ref?: BasketRef): Promise<Basket | null>;
  addItem(input: BasketRef & ProductRef & { quantity?: number; options?: BasketOptionInput[] }): Promise<Basket>;
  updateItem(input: BasketRef & { itemId: number; quantity: number }): Promise<Basket>;
  removeItem(input: BasketRef & { itemId: number }): Promise<Basket>;
  setCountry(input: BasketRef & { country: string }): Promise<Basket>;
  setCurrency(input: BasketRef & { currency: string }): Promise<Basket>;
  shippingMethods(ref?: BasketRef): Promise<ShippingMethod[]>;
  setShipping(input: BasketRef & { methodId: string }): Promise<Basket>;
  mergeBasket(token: string): Promise<Basket>;
  checkout(input: BasketRef & { account: CheckoutAccount; expectedTotal: Money | string; idempotencyKey?: string }): Promise<CheckoutResult>;
  orders(options?: { limit?: number; offset?: number }): Promise<OrderList>;
  order(id: number): Promise<Order | null>;
  orderByReceipt(receiptToken: string): Promise<Order | null>;
  company(): Promise<Company | null>;
  approveOrder(id: number, approve?: boolean): Promise<Order>;
  quotes(): Promise<Quote[]>;
  requestQuote(input?: BasketRef & { note?: string }): Promise<Quote>;
  acceptQuote(id: number): Promise<Basket>;
}

function positiveId(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive whole number: ${value}`);
  return value;
}

function quantityOf(value: number, max: number, allowZero: boolean): number {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1) || value > max) {
    throw new RangeError(`quantity must be a whole number from ${allowZero ? 0 : 1} to ${max}: ${value}`);
  }
  return value;
}

function code(pattern: RegExp, value: string, name: string): string {
  if (!pattern.test(value)) throw new TypeError(`not a ${name} code: ${JSON.stringify(value)}`);
  return value;
}

function tokenOf(ref: BasketRef | undefined): string | null {
  const token = ref?.token;
  if (token === undefined) return null;
  if (!TOKEN.test(token)) throw new TypeError('not a basket token');
  return token;
}

function optionsOf(options: BasketOptionInput[] | undefined): BasketOptionInput[] | null {
  if (!options) return null;
  if (new Set(options.map((o) => o.attribute)).size !== options.length) throw new TypeError('an option field can be chosen once');
  return options.map((o) => {
    if (typeof o.attribute !== 'string' || o.attribute === '') throw new TypeError('an option needs its attribute identifier');
    return { attribute: o.attribute, optionId: positiveId(o.optionId, 'optionId') };
  });
}

/**
 * Whether a payment address may be followed: https only, no credentials in it, and (when `hosts` is given) one of
 * those hosts.
 *
 * @example
 * ```ts
 * import { isSafePaymentUrl } from '@exponentialcms/commerce';
 *
 * isSafePaymentUrl('https://checkout.stripe.com/c/pay/x', ['checkout.stripe.com']); // true
 * ```
 */
export function isSafePaymentUrl(url: string, hosts?: readonly string[]): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '' && (hosts === undefined || hosts.includes(parsed.hostname));
  } catch {
    return false;
  }
}

function reasonOf(error: unknown): { code: string; reason: string | undefined; extensions: Record<string, unknown> } | undefined {
  if (!(error instanceof ExponentialGraphQLError)) return undefined;
  const first = error.errors[0];
  const extensions = (first?.extensions ?? {}) as Record<string, unknown>;
  return { code: String(extensions['code'] ?? 'UNKNOWN'), reason: typeof extensions['reason'] === 'string' ? extensions['reason'] : undefined, extensions };
}

function moneyOf(value: unknown): Money | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const m = value as Record<string, unknown>;
  if (typeof m['currency'] !== 'string') return undefined;
  if (typeof m['minor'] === 'number' && typeof m['fractionDigits'] === 'number') return money(m['minor'], m['currency'], m['fractionDigits']);
  if (typeof m['amount'] === 'string') return parseMoney(m['amount'], m['currency']);
  return undefined;
}

/** The content id of a product reference (the GraphQL proposal prices and adds by content id). */
function contentIdOf(product: number | ProductRef): number {
  const id = typeof product === 'number' ? product : product.contentId;
  if (id === undefined) throw new TypeError('the GraphQL proposal addresses a product by its content id');
  return positiveId(id, 'contentId');
}

/**
 * The shop client over the GraphQL proposal (docs/design.md, section 4): what B2B needs until the kernel has it.
 * Give it the pieces the site offers (or none, to let the server answer). For the kernel's shop use
 * {@link createCommerceClient} (the API contract).
 *
 * @example
 * ```ts
 * import { createClient } from '@exponentialcms/client';
 * import { createGraphQLCommerceClient, detectKernelPieces } from '@exponentialcms/commerce';
 *
 * const client = createClient({ url: 'https://www.example.com' });
 * const shop = createGraphQLCommerceClient({ client, pieces: await detectKernelPieces(client) });
 * const { basket, token } = await shop.createBasket({ currency: 'EUR', country: 'DE' });
 * await shop.addItem({ token: token ?? undefined, contentId: 57, quantity: 2 });
 * ```
 */
export function createGraphQLCommerceClient(options: GraphQLCommerceClientOptions): CommerceClient {
  const { client, pieces } = options;
  const max = options.maxQuantity ?? MAX_QUANTITY;
  const need = (piece: KernelPieceName | KernelPieceName[], feature: string): void => requireKernelPiece(pieces, piece, feature);
  const headers = options.headers;
  const send = <T>(document: string, variables: Record<string, unknown>): Promise<T> => (headers ? client.request<T>(document, variables, { headers }) : client.request<T>(document, variables));
  const notFoundAsNull = async <T>(run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (error) {
      if (reasonOf(error)?.code === 'NOT_FOUND') return null;
      throw error;
    }
  };

  const basketMutation = async (name: string, args: string, variables: Record<string, unknown>): Promise<Basket> => {
    const data = await send<Record<string, Basket>>(`mutation ExponentialCommerce_${name}(${args}) { result: ${name}(${Object.keys(variables).map((k) => `${k}: $${k}`).join(', ')}) { ${BASKET} } }`, variables);
    return data['result'] as Basket;
  };

  return {
    pieces,
    withHeaders: (extra) => createGraphQLCommerceClient({ ...options, headers: { ...(options.headers ?? {}), ...extra } }),
    async products() {
      // the proposal reads products as content: a list with prices is the API contract's (commerce.products)
      throw new KernelPieceMissingError('catalogue', 'Listing products');
    },
    async productPrice(product, opts = {}) {
      need('prices', 'Reading a product price');
      const contentId = contentIdOf(product);
      const data = await send<{ productPrice: ProductPrice | null }>(
        `query ExponentialCommerceProductPrice($contentId: Int!, $currency: String, $country: String, $quantity: Int, $options: [BasketOptionInput!]) {
  productPrice(contentId: $contentId, currency: $currency, country: $country, quantity: $quantity, options: $options) { ${PRICE} }
}`,
        {
          contentId: positiveId(contentId, 'contentId'),
          currency: opts.currency === undefined ? null : code(CURRENCY, opts.currency, 'currency'),
          country: opts.country === undefined ? null : code(COUNTRY, opts.country, 'country'),
          quantity: quantityOf(opts.quantity ?? 1, max, false),
          options: optionsOf(opts.options),
        },
      );
      return data.productPrice;
    },
    async productPrices(products, opts = {}) {
      need('prices', 'Reading product prices');
      const contentIds = products.map(contentIdOf);
      if (contentIds.length === 0) return [];
      const data = await send<{ productPrices: ProductPrice[] }>(
        `query ExponentialCommerceProductPrices($contentIds: [Int!]!, $currency: String, $country: String) {
  productPrices(contentIds: $contentIds, currency: $currency, country: $country) { ${PRICE} }
}`,
        {
          contentIds: contentIds.map((id) => positiveId(id, 'contentId')),
          currency: opts.currency === undefined ? null : code(CURRENCY, opts.currency, 'currency'),
          country: opts.country === undefined ? null : code(COUNTRY, opts.country, 'country'),
        },
      );
      return data.productPrices;
    },
    async createBasket(opts = {}) {
      need('basket', 'Creating a basket');
      const data = await send<{ basketCreate: { basket: Basket; token: string | null } }>(
        `mutation ExponentialCommerceBasketCreate($currency: String, $country: String) { basketCreate(currency: $currency, country: $country) { token basket { ${BASKET} } } }`,
        {
          currency: opts.currency === undefined ? null : code(CURRENCY, opts.currency, 'currency'),
          country: opts.country === undefined ? null : code(COUNTRY, opts.country, 'country'),
        },
      );
      return data.basketCreate;
    },
    async basket(ref) {
      need('basket', 'Reading the basket');
      return notFoundAsNull(async () => (await send<{ basket: Basket | null }>(`query ExponentialCommerceBasket($token: String) { basket(token: $token) { ${BASKET} } }`, { token: tokenOf(ref) })).basket);
    },
    async addItem(input) {
      need('basket', 'Adding to the basket');
      return basketMutation('basketAddItem', '$token: String, $contentId: Int!, $quantity: Int!, $options: [BasketOptionInput!]', {
        token: tokenOf(input),
        contentId: contentIdOf(input),
        quantity: quantityOf(input.quantity ?? 1, max, false),
        options: optionsOf(input.options),
      });
    },
    async updateItem(input) {
      need('basket', 'Changing a basket item');
      return basketMutation('basketUpdateItem', '$token: String, $itemId: Int!, $quantity: Int!', {
        token: tokenOf(input),
        itemId: positiveId(input.itemId, 'itemId'),
        quantity: quantityOf(input.quantity, max, true),
      });
    },
    async removeItem(input) {
      need('basket', 'Removing a basket item');
      return basketMutation('basketRemoveItem', '$token: String, $itemId: Int!', { token: tokenOf(input), itemId: positiveId(input.itemId, 'itemId') });
    },
    async setCountry(input) {
      need('basket', 'Setting the country of the basket');
      return basketMutation('basketSetCountry', '$token: String, $country: String!', { token: tokenOf(input), country: code(COUNTRY, input.country, 'country') });
    },
    async setCurrency(input) {
      need('basket', 'Setting the currency of the basket');
      return basketMutation('basketSetCurrency', '$token: String, $currency: String!', { token: tokenOf(input), currency: code(CURRENCY, input.currency, 'currency') });
    },
    async shippingMethods(ref) {
      need('shipping', 'Listing shipping methods');
      const data = await send<{ shippingMethods: ShippingMethod[] }>(`query ExponentialCommerceShipping($token: String) { shippingMethods(token: $token) { ${SHIPPING} } }`, { token: tokenOf(ref) });
      return data.shippingMethods;
    },
    async setShipping(input) {
      need('shipping', 'Choosing a shipping method');
      if (typeof input.methodId !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(input.methodId)) throw new TypeError('not a shipping method id');
      return basketMutation('basketSetShipping', '$token: String, $methodId: String!', { token: tokenOf(input), methodId: input.methodId });
    },
    async mergeBasket(token) {
      need('basketMerge', 'Merging a basket at sign-in');
      const checked = tokenOf({ token });
      return basketMutation('basketMerge', '$token: String!', { token: checked });
    },
    async checkout(input) {
      need('checkout', 'Checkout');
      const expected = typeof input.expectedTotal === 'string' ? input.expectedTotal : toDecimal(input.expectedTotal);
      if (!/^-?\d+(\.\d+)?$/.test(expected)) throw new TypeError('expectedTotal is a decimal amount');
      const key = input.idempotencyKey ?? globalThis.crypto.randomUUID();
      if (!IDEMPOTENCY_KEY.test(key)) throw new TypeError('idempotencyKey: 8 to 128 letters, digits, - or _');
      const a = input.account;
      const account = {
        firstName: a.firstName,
        lastName: a.lastName,
        email: a.email,
        street1: a.street1,
        street2: a.street2 ?? null,
        zip: a.zip,
        place: a.place,
        state: a.state ?? null,
        country: code(COUNTRY, a.country, 'country'),
        comment: a.comment ?? null,
      };
      let result: CheckoutResult;
      try {
        const data = await send<{ checkout: CheckoutResult }>(
          `mutation ExponentialCommerceCheckout($token: String, $account: CheckoutAccountInput!, $expectedTotal: String!, $idempotencyKey: String!) {
  checkout(token: $token, account: $account, expectedTotal: $expectedTotal, idempotencyKey: $idempotencyKey) {
    receiptToken payment { gateway redirectUrl clientSecret } order { ${ORDER} }
  }
}`,
          { token: tokenOf(input), account, expectedTotal: expected, idempotencyKey: key },
        );
        result = data.checkout;
      } catch (error) {
        const reason = reasonOf(error);
        if (reason?.reason === 'PRICE_CHANGED') throw new PriceChangedError(moneyOf(reason.extensions['totalGross']));
        throw error;
      }
      const payment = result.payment;
      if (payment?.redirectUrl && !isSafePaymentUrl(payment.redirectUrl, options.paymentHosts)) {
        return { ...result, payment: { ...payment, redirectUrl: null, blockedRedirectUrl: payment.redirectUrl } };
      }
      return result;
    },
    async orders(opts = {}) {
      need('orders', 'Listing orders');
      const limit = opts.limit ?? 20;
      const offset = opts.offset ?? 0;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RangeError('limit must be 1 to 100');
      if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError('offset must be 0 or more');
      const data = await send<{ myOrders: OrderList }>(`query ExponentialCommerceOrders($limit: Int, $offset: Int) { myOrders(limit: $limit, offset: $offset) { totalCount nodes { ${ORDER_SUMMARY} } } }`, { limit, offset });
      return data.myOrders;
    },
    async order(id) {
      need('orders', 'Reading an order');
      return notFoundAsNull(async () => (await send<{ order: Order | null }>(`query ExponentialCommerceOrder($id: Int!) { order(id: $id) { ${ORDER} } }`, { id: positiveId(id, 'id') })).order);
    },
    async orderByReceipt(receiptToken) {
      need('orders', 'Reading an order by its receipt');
      if (!/^[A-Za-z0-9_.$/-]{16,512}$/.test(receiptToken)) throw new TypeError('not a receipt token');
      return notFoundAsNull(async () => (await send<{ orderByReceipt: Order | null }>(`query ExponentialCommerceReceipt($receiptToken: String!) { orderByReceipt(receiptToken: $receiptToken) { ${ORDER} } }`, { receiptToken })).orderByReceipt);
    },
    async company() {
      need('companies', 'Reading the company account');
      return (await send<{ company: Company | null }>(`query ExponentialCommerceCompany { company { ${COMPANY} } }`, {})).company;
    },
    async approveOrder(id, approve = true) {
      need('companies', 'Approving an order');
      const data = await send<{ orderApprove: Order }>(`mutation ExponentialCommerceApprove($id: Int!, $approve: Boolean!) { orderApprove(id: $id, approve: $approve) { ${ORDER} } }`, { id: positiveId(id, 'id'), approve });
      return data.orderApprove;
    },
    async quotes() {
      need('quotes', 'Listing quotes');
      return (await send<{ quotes: Quote[] }>(`query ExponentialCommerceQuotes { quotes { ${QUOTE} } }`, {})).quotes;
    },
    async requestQuote(input = {}) {
      need('quotes', 'Requesting a quote');
      if (input.note !== undefined && input.note.length > 2000) throw new RangeError('a note has at most 2000 characters');
      const data = await send<{ quoteRequest: Quote }>(`mutation ExponentialCommerceQuoteRequest($token: String, $note: String) { quoteRequest(token: $token, note: $note) { ${QUOTE} } }`, { token: tokenOf(input), note: input.note ?? null });
      return data.quoteRequest;
    },
    async acceptQuote(id) {
      need('quotes', 'Accepting a quote');
      return basketMutation('quoteAccept', '$id: Int!', { id: positiveId(id, 'id') });
    },
  };
}
