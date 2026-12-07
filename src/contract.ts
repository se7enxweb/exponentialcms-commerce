/**
 * The shop client over the kernel's API contract: the feature set `commerce` of Exponential 6.0.15 or later (products
 * and prices, the customer's orders, the basket with signed tokens, checkout through the shop's operations to the
 * payment gateway's page; a site switches it on with `rest.ini [ApiOperationSettings] EnabledSetList[]=commerce`), with the typed operations of @exponentialcms/api. It implements {@link CommerceClient}, so a
 * back end for front end, the basket store and the hooks work on it unchanged.
 *
 * What the contract has, and what it does not (each missing piece throws {@link KernelPieceMissingError}):
 *
 * - prices (`commerce.product`), a product list (`commerce.products`): the price as entered, with and without VAT, the
 *   caller's discount percent of the discount rules; no buyer country (the VAT rule of `*`), no price list;
 * - the basket of an anonymous token (`X-Exponential-Basket`) or of the signed-in user, add, update, remove; a
 *   signed-in request that sends a token merges it (`mergeBasket`); no country or currency of a basket (`basketTerms`)
 *   and no choice of a shipping method (`shipping`: the shop's shipping handler adds its cost to the totals);
 * - checkout in two steps: the temporary order with the account (start), compared with the total the customer saw,
 *   then the shop's checkout (confirm): placed, or the payment gateway's https page; no receipt token (`receipts`);
 * - the signed-in customer's own orders; B2B (`companies`, `quotes`) is not in the kernel.
 */

import { createContentApi, type CommerceBasket, type CommerceCheckout, type CommerceLine, type CommerceOrderDetail, type CommerceOrderItem, type CommercePrice, type CommerceProduct } from '@exponentialcms/api';
import { isSafePaymentUrl, MAX_QUANTITY, PriceChangedError, type BasketRef, type CommerceClient, type ProductRef } from './client.js';
import { BasketGoneError, CommerceError, commerceErrorOf } from './errors.js';
import { KernelPieceMissingError, requireKernelPiece, type KernelPieceName, type KernelPieces } from './kernel.js';
import { cleanFloat, equalsMoney, multiplyMoney, parseDecimal, parseMoney, subtractMoney, sumMoney, toDecimal, type Money } from './money.js';
import type { Basket, BasketItem, BasketOptionInput, CheckoutResult, Order, OrderItem, OrderList, OrderStatus, OrderSummary, ProductPrice, ShippingMethod, VatLineValue } from './types.js';

/**
 * The pieces the contract's feature set `commerce` offers.
 *
 * @example
 * ```ts
 * import { CONTRACT_PIECES } from '@exponentialcms/commerce';
 *
 * CONTRACT_PIECES.has('basket');    // true
 * CONTRACT_PIECES.has('companies'); // false: B2B is the GraphQL proposal's
 * ```
 */
export const CONTRACT_PIECES: KernelPieces = new Set<KernelPieceName>(['prices', 'catalogue', 'basket', 'basketMerge', 'checkout', 'orders']);

/**
 * The request header of a basket token (expApiBasket::HEADER).
 *
 * @example
 * ```ts
 * import { BASKET_HEADER } from '@exponentialcms/commerce';
 *
 * declare const token: string; // the token commerce.basket.create answered
 * const response = await fetch('https://www.example.com/api/content/v1/commerce/basket', { headers: { [BASKET_HEADER]: token } });
 * ```
 */
export const BASKET_HEADER = 'X-Exponential-Basket';

/**
 * Something that gives the headers of a request: an `AuthStrategy` of @exponentialcms/client (a user's OAuth token).
 *
 * @example
 * ```ts
 * import type { HeaderSource } from '@exponentialcms/commerce';
 * import { createCommerceClient } from '@exponentialcms/commerce';
 *
 * // a signed-in user's OAuth token (session: the visitor's session of your application)
 * const auth: HeaderSource = { headers: () => ({ Authorization: 'Bearer ' + session.accessToken }) };
 * const userShop = createCommerceClient({ baseUrl: 'https://www.example.com', auth });
 * await userShop.orders();
 * ```
 */
export interface HeaderSource {
  headers(): Promise<Record<string, string>> | Record<string, string>;
}

/**
 * Options of {@link createCommerceClient}.
 *
 * @example
 * ```ts
 * import type { CommerceClientOptions } from '@exponentialcms/commerce';
 * import { createCommerceClient } from '@exponentialcms/commerce';
 *
 * const options: CommerceClientOptions = {
 *   baseUrl: 'https://www.example.com',
 *   siteaccess: 'eng',
 *   paymentHosts: ['checkout.stripe.com'],
 *   currency: 'EUR',
 * };
 * const shop = createCommerceClient(options);
 * ```
 */
export interface CommerceClientOptions {
  /** The site (https://www.example.com) or its API (https://www.example.com/api/content/v1). */
  baseUrl: string;
  /** The siteaccess (X-Siteaccess). */
  siteaccess?: string;
  /** A personal API key (server only; `read` for reads, `edit` for basket changes). Without it and `auth`: anonymous. */
  apiKey?: string;
  /** The credentials of each request (a signed-in user's token): an `AuthStrategy` of @exponentialcms/client. */
  auth?: HeaderSource;
  /** The fetch to use (default globalThis.fetch; a mock's fetch in tests). */
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
  /** Headers sent with every request (see {@link CommerceClient.withHeaders}). */
  headers?: Record<string, string>;
  /** The pieces the site offers (default {@link CONTRACT_PIECES}: the set commerce switched on). */
  pieces?: KernelPieces;
  /** The largest quantity of one line accepted before sending (default 999; the contract takes up to 10 000). */
  maxQuantity?: number;
  /** Hosts a payment redirect may go to (default: any https host). A redirect elsewhere goes to `blockedRedirectUrl`. */
  paymentHosts?: readonly string[];
  /** The currency of an empty basket, which the contract answers without one (default EUR). */
  currency?: string;
  /**
   * The main node of a content id: the contract addresses products by node. Default: `GET /content/{contentId}` of
   * the core contract (`mainLocationId`); a front end that already knows the node passes `{ nodeId }` instead.
   */
  nodeIdOf?: (contentId: number) => Promise<number | null> | number | null;
}

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/;
const TOKEN = /^[A-Za-z0-9._-]{16,256}$/;
const COUNTRY = /^[A-Z]{2}$/;

/** The kernel's order statuses (eZOrderStatus) by their names, for the contract's status names. */
const STATUS_BY_NAME: Readonly<Record<string, [OrderStatus, number]>> = {
  undefined: ['UNDEFINED', 0],
  pending: ['PENDING', 1],
  processing: ['PROCESSING', 2],
  delivered: ['DELIVERED', 3],
  'awaiting payment': ['AWAITING_PAYMENT', 4],
  paid: ['PAID', 5],
  'payment failed': ['PAYMENT_FAILED', 6],
  'on hold': ['ON_HOLD', 7],
  backordered: ['BACKORDERED', 8],
  packed: ['PACKED', 9],
  shipped: ['SHIPPED', 10],
  'ready for pickup': ['READY_FOR_PICKUP', 11],
  completed: ['COMPLETED', 12],
  cancelled: ['CANCELLED', 13],
  'return requested': ['RETURN_REQUESTED', 14],
  returned: ['RETURNED', 15],
  'partially refunded': ['PARTIALLY_REFUNDED', 16],
  refunded: ['REFUNDED', 17],
};

function statusOf(name: string): { status: OrderStatus; statusId: number } {
  const known = STATUS_BY_NAME[name.trim().toLowerCase()];
  return known ? { status: known[0], statusId: known[1] } : { status: 'CUSTOM', statusId: 1000 };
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

/** The contract's options of a line: option attribute id => choice id. */
function optionsOf(options: readonly BasketOptionInput[] | undefined): Record<string, number> | undefined {
  if (!options || options.length === 0) return undefined;
  const out: Record<string, number> = {};
  for (const o of options) {
    if (typeof o.attribute !== 'string' || !/^[1-9][0-9]{0,17}$/.test(o.attribute)) {
      throw new TypeError("with the API contract an option's attribute is the option field's attribute id (CommerceOption.attributeId), as a string");
    }
    if (o.attribute in out) throw new TypeError('an option field can be chosen once');
    out[o.attribute] = positiveId(o.optionId, 'optionId');
  }
  return out;
}

/**
 * The shop client over the API contract: the feature set `commerce` of Exponential 6.0.15 or later, switched on with
 * `rest.ini [ApiOperationSettings] EnabledSetList[]=commerce`.
 *
 * @example
 * ```ts
 * import { createCommerceClient } from '@exponentialcms/commerce';
 *
 * const shop = createCommerceClient({ baseUrl: 'https://www.example.com' });
 * const { token } = await shop.createBasket();               // keep the token on the server
 * await shop.addItem({ token: token ?? undefined, nodeId: 61, quantity: 2 });
 * ```
 */
export function createCommerceClient(options: CommerceClientOptions): CommerceClient {
  const pieces = options.pieces ?? CONTRACT_PIECES;
  const max = options.maxQuantity ?? MAX_QUANTITY;
  const fallbackCurrency = options.currency ?? 'EUR';
  const baseFetch = options.fetch ?? ((input: string, init: RequestInit) => globalThis.fetch(input, init));
  const auth = options.auth;
  const api = createContentApi({
    baseUrl: options.baseUrl,
    ...(options.apiKey ? { apiKey: options.apiKey } : {}),
    ...(options.siteaccess ? { siteaccess: options.siteaccess } : {}),
    ...(options.headers ? { headers: options.headers } : {}),
    fetch: auth
      ? async (input, init) => {
          const extra = await auth.headers();
          return baseFetch(input, { ...init, headers: { ...(init.headers as Record<string, string>), ...extra } });
        }
      : baseFetch,
  });
  const need = (piece: KernelPieceName | KernelPieceName[], feature: string): void => requireKernelPiece(pieces, piece, feature);
  const missing = (piece: KernelPieceName, feature: string): never => {
    throw new KernelPieceMissingError(piece, feature);
  };

  /** Every refusal of the contract as the package's error. */
  const run = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      throw commerceErrorOf(error) ?? error;
    }
  };
  const withToken = (ref: BasketRef | undefined): { headers: Record<string, string> } | undefined => {
    const token = ref?.token;
    if (token === undefined) return undefined;
    if (!TOKEN.test(token)) throw new TypeError('not a basket token');
    return { headers: { [BASKET_HEADER]: token } };
  };

  const amount = (value: number | null | undefined, currency: string): Money => parseMoney(value ?? 0, currency);
  const currencyOf = (code: string | null | undefined): string => (code && /^[A-Z]{3}$/.test(code) ? code : fallbackCurrency);
  /** The amount before a discount, from the discounted one (the contract answers a line's discounted unit price). */
  const undiscounted = (value: Money, percent: number): Money => {
    if (!percent) return value;
    const p = parseDecimal(cleanFloat(percent));
    return multiplyMoney(value, { n: 100n * p.d, d: 100n * p.d - p.n });
  };

  const productPriceOf = (objectId: number, nodeId: number | null, price: CommercePrice | null, currency: string | undefined): ProductPrice | null => {
    if (!price || price.incVat === null || price.exVat === null) return null;
    const discount = price.discountPercent ?? 0;
    let net = amount(price.exVat, price.currency);
    let gross = amount(price.incVat, price.currency);
    let netDiscounted = price.discountExVat === null ? net : amount(price.discountExVat, price.currency);
    let grossDiscounted = price.discountIncVat === null ? gross : amount(price.discountIncVat, price.currency);
    let code = price.currency;
    if (currency !== undefined && currency !== price.currency) {
      const other = price.inCurrency;
      if (!other || other.incVat === null || other.exVat === null) return null;
      code = other.currency;
      net = amount(other.exVat, code);
      gross = amount(other.incVat, code);
      const keep = { n: BigInt(Math.round((100 - discount) * 10_000)), d: 1_000_000n };
      netDiscounted = multiplyMoney(net, keep);
      grossDiscounted = multiplyMoney(gross, keep);
    }
    return {
      contentId: objectId,
      nodeId,
      currency: code,
      country: null,
      vatPercent: price.vatPercent ?? 0,
      vatIncluded: price.vatIncluded,
      discountPercent: discount,
      unitNet: net,
      unitGross: gross,
      unitNetDiscounted: netDiscounted,
      unitGrossDiscounted: grossDiscounted,
      source: 'PRICE',
      priceList: null,
    };
  };

  const lineItem = (line: CommerceLine, currency: string): BasketItem => {
    const discount = line.discountPercent ?? 0;
    const unitNetDiscounted = amount(line.unitExVat, currency);
    const unitGrossDiscounted = amount(line.unitIncVat, currency);
    return {
      id: line.id,
      contentId: line.objectId,
      nodeId: line.nodeId,
      name: line.name,
      quantity: line.count,
      // the contract names the option and its value; its ids are not in a line
      options: line.options.map((o) => ({ attribute: o.name, optionId: 0, value: o.value, additional: amount(o.additionalPrice, currency) })),
      price: {
        contentId: line.objectId,
        nodeId: line.nodeId,
        currency,
        country: null,
        vatPercent: line.vatPercent ?? 0,
        vatIncluded: false,
        discountPercent: discount,
        unitNet: undiscounted(unitNetDiscounted, discount),
        unitGross: undiscounted(unitGrossDiscounted, discount),
        unitNetDiscounted,
        unitGrossDiscounted,
        source: 'PRICE',
        priceList: null,
      },
      lineNet: amount(line.totalExVat, currency),
      lineGross: amount(line.totalIncVat, currency),
    };
  };

  const vatLines = (lines: readonly { vatPercent: number | null; totalExVat: number | null; totalIncVat: number | null }[], currency: string): VatLineValue[] => {
    const groups = new Map<number, { net: Money[]; gross: Money[] }>();
    for (const l of lines) {
      const percent = l.vatPercent ?? 0;
      const g = groups.get(percent) ?? { net: [], gross: [] };
      g.net.push(amount(l.totalExVat, currency));
      g.gross.push(amount(l.totalIncVat, currency));
      groups.set(percent, g);
    }
    return [...groups].map(([percent, g]) => {
      const net = sumMoney(g.net, currency);
      const gross = sumMoney(g.gross, currency);
      return { percent, net, vat: subtractMoney(gross, net), gross };
    });
  };

  const shippingOf = (gross: number | null, net: number | null, currency: string): ShippingMethod | null => {
    if (gross === null || net === null) return null;
    const vatPercent = net === 0 ? 0 : Math.round(((gross - net) / net) * 10_000) / 100;
    return { id: 'shop', name: 'Shipping', vatPercent, net: amount(net, currency), gross: amount(gross, currency) };
  };

  const basketOf = (b: CommerceBasket): Basket => {
    const currency = currencyOf(b.currency);
    const items = b.lines.map((l) => lineItem(l, currency));
    const shipping = shippingOf(b.totals.shippingIncVat, b.totals.shippingExVat, currency);
    const totalNet = amount(b.totals.totalExVat, currency);
    const totalGross = amount(b.totals.totalIncVat, currency);
    return {
      id: '',
      currency,
      country: null,
      items,
      itemCount: b.totals.quantity,
      vat: b.vat.map((g) => {
        const net = amount(g.totalExVat, currency);
        const gross = amount(g.totalIncVat, currency);
        return { percent: g.vatPercent ?? 0, net, vat: subtractMoney(gross, net), gross };
      }),
      subtotalNet: sumMoney(items.map((i) => i.lineNet), currency),
      subtotalGross: sumMoney(items.map((i) => i.lineGross), currency),
      shipping,
      totalNet,
      totalVat: subtractMoney(totalGross, totalNet),
      totalGross,
      notices: [],
      quoteId: null,
      vatKnown: b.vatKnown,
      checkoutOrderId: b.checkoutOrderId,
    };
  };

  const orderItemsOf = (lines: readonly CommerceLine[], currency: string): OrderItem[] =>
    lines.map((l) => ({
      contentId: l.objectId,
      name: l.name,
      quantity: l.count,
      vatPercent: l.vatPercent ?? 0,
      discountPercent: l.discountPercent ?? 0,
      unitNet: amount(l.unitExVat, currency),
      unitGross: amount(l.unitIncVat, currency),
      lineNet: amount(l.totalExVat, currency),
      lineGross: amount(l.totalIncVat, currency),
    }));

  const shippingItem = (items: readonly CommerceOrderItem[], currency: string): ShippingMethod | null => {
    const shipping = items.find((i) => i.type === 'shipping');
    if (!shipping) return null;
    return { id: 'shop', name: shipping.description || 'Shipping', vatPercent: shipping.vatPercent ?? 0, net: amount(shipping.priceExVat, currency), gross: amount(shipping.priceIncVat, currency) };
  };

  const orderVat = (lines: readonly CommerceLine[], items: readonly CommerceOrderItem[], currency: string): VatLineValue[] =>
    vatLines([...lines, ...items.map((i) => ({ vatPercent: i.vatPercent, totalExVat: i.priceExVat, totalIncVat: i.priceIncVat }))], currency);

  const summaryOf = (o: { id: number; orderNr: number; created: string | null; status: string; currency: string; totalIncVat: number | null; totalExVat: number | null }): OrderSummary => {
    const currency = currencyOf(o.currency);
    const totalNet = amount(o.totalExVat, currency);
    const totalGross = amount(o.totalIncVat, currency);
    return {
      id: o.id,
      orderNr: o.orderNr,
      ...statusOf(o.status),
      statusName: o.status,
      created: o.created ?? '',
      currency,
      approvedBy: null,
      totalNet,
      totalVat: subtractMoney(totalGross, totalNet),
      totalGross,
      company: null,
    };
  };

  const orderOf = (o: CommerceOrderDetail): Order => {
    const summary = summaryOf(o);
    return {
      ...summary,
      items: orderItemsOf(o.lines, summary.currency),
      vat: orderVat(o.lines, o.orderItems, summary.currency),
      shipping: shippingItem(o.orderItems, summary.currency),
      account: null,
    };
  };

  const checkoutOrder = (c: CommerceCheckout, placed: boolean): Order => {
    const currency = currencyOf(c.currency);
    const totalNet = amount(c.totalExVat, currency);
    const totalGross = amount(c.totalIncVat, currency);
    const a = c.account;
    return {
      id: c.orderId ?? 0,
      orderNr: 0,
      status: placed ? 'PENDING' : 'AWAITING_PAYMENT',
      statusId: placed ? 1 : 4,
      statusName: placed ? 'Pending' : 'Awaiting payment',
      created: '',
      currency,
      items: orderItemsOf(c.lines, currency),
      vat: orderVat(c.lines, c.orderItems, currency),
      shipping: shippingItem(c.orderItems, currency),
      totalNet,
      totalVat: subtractMoney(totalGross, totalNet),
      totalGross,
      account: a
        ? { firstName: a.firstName, lastName: a.lastName, email: a.email, street1: a.street1, street2: a.street2 || null, zip: a.zip, place: a.city, state: a.state || null, country: a.country, comment: a.comment || null }
        : null,
      company: null,
      approvedBy: null,
    };
  };

  const resolveNode = async (ref: ProductRef): Promise<number> => {
    if (ref.nodeId !== undefined) return positiveId(ref.nodeId, 'nodeId');
    const contentId = positiveId(ref.contentId ?? Number.NaN, 'contentId');
    const found = options.nodeIdOf ? await options.nodeIdOf(contentId) : (await run(() => api.getContent({ contentId }))).mainLocationId;
    if (found === null || found === undefined) throw new CommerceError(404, 'not_found', `content ${contentId} has no main node`);
    return positiveId(found, 'nodeId');
  };
  const productRef = (value: number | ProductRef): ProductRef => (typeof value === 'number' ? { contentId: value } : value);

  const client: CommerceClient = {
    pieces,
    withHeaders: (extra) => createCommerceClient({ ...options, headers: { ...(options.headers ?? {}), ...extra } }),
    async products(query = {}) {
      need('catalogue', 'Listing products');
      const answer = await run(() =>
        api.commerceProducts({
          ...(query.parentNodeId !== undefined ? { parentNodeId: positiveId(query.parentNodeId, 'parentNodeId') } : {}),
          ...(query.q !== undefined ? { q: query.q } : {}),
          ...(query.sort !== undefined ? { sort: query.sort } : {}),
          ...(query.currency !== undefined ? { currency: query.currency } : {}),
          ...(query.limit !== undefined ? { limit: query.limit } : {}),
          ...(query.offset !== undefined ? { offset: query.offset } : {}),
        }),
      );
      return {
        totalCount: answer.total,
        nodes: answer.items.map((p: CommerceProduct) => ({
          nodeId: p.nodeId,
          contentId: p.objectId,
          name: p.name,
          classIdentifier: p.classIdentifier,
          urlAlias: p.urlAlias,
          hasOptions: p.hasOptions,
          price: productPriceOf(p.objectId, p.nodeId, p.price, query.currency),
        })),
      };
    },
    async productPrice(product, opts = {}) {
      need('prices', 'Reading a product price');
      if (opts.country !== undefined) missing('basketTerms', 'A price for a country');
      if (opts.options !== undefined && opts.options.length > 0) throw new TypeError('the API contract prices a product without options: add the line to the basket to price its options');
      let nodeId: number;
      try {
        nodeId = await resolveNode(productRef(product));
      } catch (error) {
        if (commerceErrorOf(error)?.code === 'not_found') return null;
        throw error;
      }
      try {
        const p = await run(() => api.commerceProduct({ nodeId, ...(opts.currency !== undefined ? { currency: opts.currency } : {}) }));
        return productPriceOf(p.objectId, p.nodeId, p.price, opts.currency);
      } catch (error) {
        if (error instanceof CommerceError && error.code === 'not_found') return null;
        throw error;
      }
    },
    async productPrices(products, opts = {}) {
      need('prices', 'Reading product prices');
      const prices = await Promise.all(products.map((p) => client.productPrice(p, opts)));
      return prices.filter((p): p is ProductPrice => p !== null);
    },
    async createBasket(opts = {}) {
      need('basket', 'Creating a basket');
      if (opts.currency !== undefined || opts.country !== undefined) missing('basketTerms', 'The currency or country of a new basket');
      const answer = await run(() => api.commerceBasketCreate());
      return { basket: basketOf(answer), token: answer.token };
    },
    async basket(ref) {
      need('basket', 'Reading the basket');
      try {
        return basketOf(await run(() => api.commerceBasketGet({}, withToken(ref))));
      } catch (error) {
        if (error instanceof BasketGoneError) return null;
        throw error;
      }
    },
    async addItem(input) {
      need('basket', 'Adding to the basket');
      const quantity = quantityOf(input.quantity ?? 1, max, false);
      const opts = optionsOf(input.options);
      const call = withToken(input);
      const nodeId = await resolveNode(input);
      return basketOf(await run(() => api.commerceBasketAdd({ nodeId, quantity, ...(opts ? { options: opts } : {}) }, call)));
    },
    async updateItem(input) {
      need('basket', 'Changing a basket line');
      const lineId = positiveId(input.itemId, 'itemId');
      const quantity = quantityOf(input.quantity, max, true);
      return basketOf(await run(() => api.commerceBasketUpdate({ lineId, quantity }, withToken(input))));
    },
    async removeItem(input) {
      need('basket', 'Removing a basket line');
      const lineId = positiveId(input.itemId, 'itemId');
      return basketOf(await run(() => api.commerceBasketRemove({ lineId }, withToken(input))));
    },
    setCountry: async () => missing('basketTerms', 'Setting the country of the basket'),
    setCurrency: async () => missing('basketTerms', 'Setting the currency of the basket'),
    shippingMethods: async () => missing('shipping', 'Listing shipping methods'),
    setShipping: async () => missing('shipping', 'Choosing a shipping method'),
    async mergeBasket(token) {
      need('basketMerge', 'Merging a basket at sign-in');
      // a signed-in request that sends a token moves the token's lines into the user's basket (expApiBasket::forCall)
      return basketOf(await run(() => api.commerceBasketGet({}, withToken({ token }))));
    },
    async checkout(input) {
      need('checkout', 'Checkout');
      const expected = typeof input.expectedTotal === 'string' ? input.expectedTotal : toDecimal(input.expectedTotal);
      if (!/^-?\d+(\.\d+)?$/.test(expected)) throw new TypeError('expectedTotal is a decimal amount');
      if (input.idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(input.idempotencyKey)) throw new TypeError('idempotencyKey: 8 to 128 letters, digits, - or _');
      const a = input.account;
      if (!COUNTRY.test(a.country)) throw new TypeError(`not a country code: ${JSON.stringify(a.country)}`);
      const call = withToken(input);
      const account = {
        firstName: a.firstName,
        lastName: a.lastName,
        email: a.email,
        street1: a.street1,
        ...(a.street2 ? { street2: a.street2 } : {}),
        zip: a.zip,
        city: a.place,
        ...(a.state ? { state: a.state } : {}),
        country: a.country,
        ...(a.comment ? { comment: a.comment } : {}),
      };
      // 1. the temporary order with the account (the shop's confirm step: shipping, discounts); nothing is charged.
      //    One temporary order per basket: a repeated checkout of the same basket works on the same order.
      const review = await run(() => api.commerceCheckoutStart(account, call));
      const currency = currencyOf(review.currency);
      const total = amount(review.totalIncVat, currency);
      // 2. the total the customer saw, compared with the server's; a difference stops before anything is charged
      if (!equalsMoney(total, parseMoney(expected, currency))) {
        try {
          await run(() => api.commerceCheckoutCancel({}, call));
        } catch {
          // the order stays temporary and expires with the basket
        }
        throw new PriceChangedError(total);
      }
      // 3. the shop's checkout: placed, or the payment gateway takes over
      const done = await run(() => api.commerceCheckoutConfirm({}, call));
      if (done.status === 'cancelled') throw new CommerceError(409, 'checkout_cancelled', done.message || 'The checkout was cancelled by a workflow.');
      if (done.status === 'review') throw new CommerceError(502, 'checkout_incomplete', 'The checkout was not confirmed.');
      const order = checkoutOrder(done, done.status === 'placed');
      let result: CheckoutResult = { order, receiptToken: '', payment: null };
      if (done.status === 'payment') {
        const url = done.redirectUrl;
        result = {
          ...result,
          payment: url && isSafePaymentUrl(url, options.paymentHosts) ? { gateway: 'gateway', redirectUrl: url, clientSecret: null } : { gateway: 'gateway', redirectUrl: null, clientSecret: null, ...(url ? { blockedRedirectUrl: url } : {}) },
        };
      }
      return result;
    },
    async orders(opts = {}) {
      need('orders', 'Listing orders');
      const limit = opts.limit ?? 20;
      const offset = opts.offset ?? 0;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RangeError('limit must be 1 to 100');
      if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError('offset must be 0 or more');
      const answer = await run(() => api.commerceOrders({ limit, offset }));
      const list: OrderList = { totalCount: answer.total, nodes: answer.items.map(summaryOf) };
      return list;
    },
    async order(id) {
      need('orders', 'Reading an order');
      const orderId = positiveId(id, 'id');
      try {
        return orderOf(await run(() => api.commerceOrder({ orderId })));
      } catch (error) {
        if (error instanceof CommerceError && error.code === 'not_found') return null;
        throw error;
      }
    },
    orderByReceipt: async () => missing('receipts', 'Reading an order by its receipt'),
    company: async () => missing('companies', 'Reading the company account'),
    approveOrder: async () => missing('companies', 'Approving an order'),
    quotes: async () => missing('quotes', 'Listing quotes'),
    requestQuote: async () => missing('quotes', 'Requesting a quote'),
    acceptQuote: async () => missing('quotes', 'Accepting a quote'),
  };
  return client;
}
