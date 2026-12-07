/**
 * The basket in the browser: a small store over the BFF routes of `@exponentialcms/commerce/server`. It holds no
 * secret (the basket token stays on the server) and sends no price: only content ids, quantities and option ids.
 * Changes run one after another, so the state always follows the last answer of the server.
 */

import { toDecimal } from './money.js';
import type { Basket, BasketOptionInput, CheckoutAccount, CheckoutResult, ShippingMethod } from './types.js';

/**
 * The state of a {@link BasketStore}.
 *
 * @example
 * ```ts
 * import type { BasketState } from '@exponentialcms/commerce';
 * import { createBasketStore } from '@exponentialcms/commerce';
 *
 * const store = createBasketStore();
 * const state: BasketState = await store.load();
 * if (state.error) console.log('basket error', state.error);
 * else console.log(state.basket?.itemCount ?? 0);
 * ```
 */
export interface BasketState {
  basket: Basket | null;
  /** Read once from the server. */
  loaded: boolean;
  /** A request is running. */
  pending: boolean;
  /** The last error's code (`price_changed`, `not_found`, `kernel_piece_missing`, `network` ...), or null. */
  error: string | null;
}

/**
 * A basket store: subscribe for changes, read the state, change the basket.
 *
 * @example
 * ```ts
 * import type { BasketStore } from '@exponentialcms/commerce';
 * import { createBasketStore } from '@exponentialcms/commerce';
 *
 * const store: BasketStore = createBasketStore({ endpoint: '/api/shop' });
 * const stop = store.subscribe(() => console.log(store.getSnapshot().pending));
 * await store.addItem(57, 1);
 * stop();
 * ```
 */
export interface BasketStore {
  getSnapshot(): BasketState;
  subscribe(listener: () => void): () => void;
  load(): Promise<BasketState>;
  addItem(contentId: number, quantity?: number, options?: BasketOptionInput[]): Promise<BasketState>;
  updateItem(itemId: number, quantity: number): Promise<BasketState>;
  removeItem(itemId: number): Promise<BasketState>;
  setCountry(country: string): Promise<BasketState>;
  setCurrency(currency: string): Promise<BasketState>;
  setShipping(methodId: string): Promise<BasketState>;
  shippingMethods(): Promise<ShippingMethod[]>;
  /**
   * Places the order for the total the customer sees (`basket.totalGross`); a changed total reloads the basket. The
   * store makes one idempotency key per attempt and sends it again when the same attempt is retried after a failure
   * without an answer (network, 5xx), so a retry never places a second order.
   */
  checkout(account: CheckoutAccount, idempotencyKey?: string): Promise<CheckoutResult>;
}

/**
 * Options of {@link createBasketStore}.
 *
 * @example
 * ```ts
 * import type { BasketStoreOptions } from '@exponentialcms/commerce';
 * import { createBasketStore } from '@exponentialcms/commerce';
 *
 * const options: BasketStoreOptions = { endpoint: '/shop-api', fetch: (input, init) => fetch(input, init) };
 * const store = createBasketStore(options);
 * ```
 */
export interface BasketStoreOptions {
  /** The BFF's base path (default /api/shop). */
  endpoint?: string;
  /** The fetch to use (default globalThis.fetch). */
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
}

/**
 * An answer of the BFF that was not a success.
 *
 * @example
 * ```ts
 * import { BasketRequestError, createBasketStore } from '@exponentialcms/commerce';
 *
 * const store = createBasketStore();
 * try {
 *   await store.checkout(account);
 * } catch (error) {
 *   if (error instanceof BasketRequestError) console.log(error.status, error.code); // 409 'price_changed'
 * }
 * declare const account: import('@exponentialcms/commerce').CheckoutAccount;
 * ```
 */
export class BasketRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`basket request failed: ${status} ${code}`);
    this.name = 'BasketRequestError';
  }
}

/**
 * A basket store for the browser over the BFF.
 *
 * @example
 * ```ts
 * import { createBasketStore, formatMoney } from '@exponentialcms/commerce';
 *
 * const basket = createBasketStore({ endpoint: '/api/shop' });
 * basket.subscribe(() => console.log(basket.getSnapshot().basket?.itemCount));
 * await basket.addItem(57, 2);
 * const total = basket.getSnapshot().basket?.totalGross;
 * if (total) console.log(formatMoney(total, 'de-DE'));
 * ```
 */
export function createBasketStore(options: BasketStoreOptions = {}): BasketStore {
  const endpoint = (options.endpoint ?? '/api/shop').replace(/\/+$/, '');
  const doFetch = options.fetch ?? ((input: string, init: RequestInit) => globalThis.fetch(input, init));
  let state: BasketState = { basket: null, loaded: false, pending: false, error: null };
  const listeners = new Set<() => void>();
  let queue: Promise<unknown> = Promise.resolve();
  let running = 0;
  let pendingCheckout: { attempt: string; key: string } | undefined;
  const newKey = (): string => globalThis.crypto.randomUUID();

  const set = (next: Partial<BasketState>): void => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };

  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    let response: Response;
    try {
      response = await doFetch(`${endpoint}${path}`, {
        method,
        credentials: 'same-origin',
        headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new BasketRequestError(0, 'network');
    }
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const code = data && typeof data === 'object' && typeof (data as Record<string, unknown>)['error'] === 'string' ? String((data as Record<string, unknown>)['error']) : 'http_error';
      throw new BasketRequestError(response.status, code);
    }
    return data as T;
  };

  /** Runs one request after the other; the state follows each answer. */
  const run = <T>(work: () => Promise<T>, apply: (result: T) => Partial<BasketState>): Promise<BasketState> => {
    const next = queue.then(async () => {
      running += 1;
      set({ pending: true });
      try {
        const result = await work();
        running -= 1;
        set({ ...apply(result), loaded: true, error: null, pending: running > 0 });
      } catch (error) {
        running -= 1;
        set({ error: error instanceof BasketRequestError ? error.code : 'unknown', pending: running > 0 });
      }
      return state;
    });
    queue = next;
    return next;
  };
  const basketChange = (method: string, path: string, body?: unknown): Promise<BasketState> =>
    run(
      () => call<{ basket: Basket | null }>(method, path, body),
      (r) => ({ basket: r.basket }),
    );

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load: () => basketChange('GET', '/basket'),
    addItem: (contentId, quantity = 1, opts) => basketChange('POST', '/basket/items', { contentId, quantity, ...(opts ? { options: opts } : {}) }),
    updateItem: (itemId, quantity) => basketChange('PATCH', `/basket/items/${encodeURIComponent(String(itemId))}`, { quantity }),
    removeItem: (itemId) => basketChange('DELETE', `/basket/items/${encodeURIComponent(String(itemId))}`),
    setCountry: (country) => basketChange('PUT', '/basket/country', { country }),
    setCurrency: (currency) => basketChange('PUT', '/basket/currency', { currency }),
    setShipping: (methodId) => basketChange('PUT', '/basket/shipping', { methodId }),
    async shippingMethods() {
      return (await call<{ methods: ShippingMethod[] }>('GET', '/basket/shipping-methods')).methods;
    },
    async checkout(account, idempotencyKey) {
      await queue;
      const basket = state.basket;
      const total = basket?.totalGross;
      if (!basket || !total) throw new BasketRequestError(400, 'empty_basket');
      // one key per checkout attempt: the same basket and total send the same key again on a retry (a timeout, a
      // network error, a 5xx), so the site places one order; a new total or basket is a new attempt
      const attempt = `${basket.id}:${toDecimal(total)}:${total.currency}`;
      if (!pendingCheckout || pendingCheckout.attempt !== attempt) pendingCheckout = { attempt, key: idempotencyKey ?? newKey() };
      const key = idempotencyKey ?? pendingCheckout.key;
      try {
        const result = await call<CheckoutResult>('POST', '/checkout', { account, expectedTotal: toDecimal(total), idempotencyKey: key });
        pendingCheckout = undefined;
        set({ basket: null, error: null });
        return result;
      } catch (error) {
        const code = error instanceof BasketRequestError ? error.code : 'unknown';
        // a refusal is final for this attempt; only a failure without an answer keeps the key for the retry
        if (error instanceof BasketRequestError && error.status > 0 && error.status < 500) pendingCheckout = undefined;
        if (code === 'price_changed') await basketChange('GET', '/basket');
        set({ error: code });
        throw error;
      }
    },
  };
}
