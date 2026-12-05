/**
 * @exponentialcms/commerce/server: a back end for front end (BFF) for the basket. The anonymous basket's token stays
 * on the server; the browser holds only an opaque HttpOnly cookie. The handler takes content ids, quantities and
 * option ids from the browser, never a price or a total, and always answers the server's basket.
 */

import { ExponentialGraphQLError, ExponentialRateLimitError } from '@exponentialcms/client';
import { PriceChangedError, type CommerceClient } from './client.js';
import { KernelPieceMissingError } from './kernel.js';
import type { Basket, CheckoutAccount } from './types.js';

/** Where the BFF keeps basket tokens, by the browser's opaque session id. */
export interface BasketTokenStore {
  get(sessionId: string): Promise<string | undefined> | string | undefined;
  set(sessionId: string, token: string, ttlSeconds: number): Promise<void> | void;
  delete(sessionId: string): Promise<void> | void;
}

/**
 * An in-memory {@link BasketTokenStore} for one server process (tests, a single instance). Entries expire after
 * their TTL; the oldest go first above `maxEntries`. Use a shared store (Redis, a database) with several instances.
 *
 * @example
 * ```ts
 * import { memoryBasketStore } from '@exponentialcms/commerce/server';
 *
 * const store = memoryBasketStore({ maxEntries: 50_000 });
 * ```
 */
export function memoryBasketStore(options: { maxEntries?: number; now?: () => number } = {}): BasketTokenStore {
  const max = options.maxEntries ?? 10_000;
  const now = options.now ?? Date.now;
  const entries = new Map<string, { token: string; expires: number }>();
  return {
    get(id) {
      const entry = entries.get(id);
      if (!entry) return undefined;
      if (entry.expires <= now()) {
        entries.delete(id);
        return undefined;
      }
      return entry.token;
    },
    set(id, token, ttl) {
      entries.delete(id);
      entries.set(id, { token, expires: now() + ttl * 1000 });
      while (entries.size > max) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    delete(id) {
      entries.delete(id);
    },
  };
}

/** Options of {@link createCommerceHandler}. */
export interface CommerceHandlerOptions {
  /** The shop client for anonymous baskets (the BFF's own client: anonymous, or a server key). */
  commerce: CommerceClient;
  /** The signed-in user's shop client for a request (with the user's token), or undefined for an anonymous visitor. */
  userCommerce?: (request: Request) => Promise<CommerceClient | undefined> | CommerceClient | undefined;
  /** Where basket tokens are kept. */
  store: BasketTokenStore;
  /** The path the routes live under (default /api/shop). */
  basePath?: string;
  /** Origins allowed to send changes (default: the request's own origin). */
  allowedOrigins?: string[];
  /** The cookie's name (default exp_basket). */
  cookieName?: string;
  /** Seconds a basket is kept (default 30 days, the proposed ApiBasketTTL). */
  ttlSeconds?: number;
  /** Mark the cookie Secure (default true; false only for http://localhost in development). */
  secureCookie?: boolean;
  /** The largest request body in bytes (default 16 384). */
  maxBodyBytes?: number;
  /** Told about errors the browser gets only as a code (log them; never log bodies). */
  onError?: (error: unknown) => void;
}

const SESSION_ID = /^[A-Za-z0-9_-]{43}$/;
/** Fields that would carry a price; a body with any of them is refused. */
const PRICE_FIELDS = new Set(['price', 'prices', 'unitprice', 'unitnet', 'unitgross', 'total', 'totalnet', 'totalgross', 'totalvat', 'subtotal', 'amount', 'discount', 'discountpercent', 'vat', 'vatpercent', 'linenet', 'linegross', 'cost']);

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', Vary: 'Cookie', 'X-Content-Type-Options': 'nosniff', ...headers },
  });
}

function randomId(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function cookieOf(request: Request, name: string): string | undefined {
  const header = request.headers.get('cookie');
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      const value = part.slice(eq + 1).trim();
      return SESSION_ID.test(value) ? value : undefined;
    }
  }
  return undefined;
}

type Body = Record<string, unknown>;

async function readBody(request: Request, maxBytes: number, allowed: readonly string[]): Promise<Body> {
  const type = request.headers.get('content-type') ?? '';
  if (!/^application\/json\s*(;|$)/i.test(type)) throw new HttpError(415, 'json_required');
  const length = Number(request.headers.get('content-length') ?? '0');
  if (length > maxBytes) throw new HttpError(413, 'body_too_large');
  const text = await request.text();
  if (new TextEncoder().encode(text).length > maxBytes) throw new HttpError(413, 'body_too_large');
  let body: unknown;
  try {
    body = text === '' ? {} : JSON.parse(text);
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'invalid_body');
  const out: Body = Object.create(null) as Body;
  for (const [key, value] of Object.entries(body)) {
    if (PRICE_FIELDS.has(key.toLowerCase())) throw new HttpError(400, 'price_fields_refused', { field: key });
    if (!allowed.includes(key)) throw new HttpError(400, 'unknown_field', { field: key });
    out[key] = value;
  }
  return out;
}

function int(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new HttpError(400, 'invalid_field', { field });
  return value;
}

function str(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_field', { field });
  return value;
}

function optionList(value: unknown): { attribute: string; optionId: number }[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 50) throw new HttpError(400, 'invalid_field', { field: 'options' });
  return value.map((o: unknown) => {
    if (!o || typeof o !== 'object') throw new HttpError(400, 'invalid_field', { field: 'options' });
    const entry = o as Record<string, unknown>;
    for (const key of Object.keys(entry)) if (key !== 'attribute' && key !== 'optionId') throw new HttpError(400, 'unknown_field', { field: `options.${key}` });
    return { attribute: str(entry['attribute'], 'options.attribute'), optionId: int(entry['optionId'], 'options.optionId') };
  });
}

function accountOf(value: unknown): CheckoutAccount {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'invalid_field', { field: 'account' });
  const a = value as Record<string, unknown>;
  const keys = ['firstName', 'lastName', 'email', 'street1', 'street2', 'zip', 'place', 'state', 'country', 'comment'];
  for (const key of Object.keys(a)) if (!keys.includes(key)) throw new HttpError(400, 'unknown_field', { field: `account.${key}` });
  const opt = (k: string): string | null => (a[k] === undefined || a[k] === null ? null : str(a[k], `account.${k}`));
  return {
    firstName: str(a['firstName'], 'account.firstName'),
    lastName: str(a['lastName'], 'account.lastName'),
    email: str(a['email'], 'account.email'),
    street1: str(a['street1'], 'account.street1'),
    street2: opt('street2'),
    zip: str(a['zip'], 'account.zip'),
    place: str(a['place'], 'account.place'),
    state: opt('state'),
    country: str(a['country'], 'account.country'),
    comment: opt('comment'),
  };
}

function mapError(error: unknown, onError: ((error: unknown) => void) | undefined): Response {
  if (error instanceof HttpError) return json(error.status, { error: error.code, ...error.extra });
  if (error instanceof KernelPieceMissingError) return json(501, { error: 'kernel_piece_missing', piece: error.piece });
  if (error instanceof PriceChangedError) return json(409, { error: 'price_changed', totalGross: error.totalGross ?? null });
  if (error instanceof RangeError || error instanceof TypeError) return json(400, { error: 'invalid_input', message: error.message });
  if (error instanceof ExponentialRateLimitError) return json(429, { error: 'rate_limited' }, error.retryAfterMs === undefined ? {} : { 'Retry-After': String(Math.ceil(error.retryAfterMs / 1000)) });
  if (error instanceof ExponentialGraphQLError) {
    const ext = (error.errors[0]?.extensions ?? {}) as Record<string, unknown>;
    const reason = typeof ext['reason'] === 'string' ? ext['reason'] : undefined;
    switch (ext['code']) {
      case 'NOT_FOUND':
        return json(404, { error: 'not_found' });
      case 'BAD_USER_INPUT':
        return json(400, { error: 'invalid_input', ...(reason ? { reason } : {}) });
      case 'FORBIDDEN':
        return json(403, { error: 'forbidden' });
      case 'RATE_LIMITED':
        return json(429, { error: 'rate_limited' });
      default:
        break;
    }
  }
  onError?.(error);
  return json(502, { error: 'upstream_error' });
}

/**
 * The basket routes of a BFF, as a Web Request handler (any framework that speaks Request/Response: Hono, Next.js
 * route handlers, SvelteKit, Astro, Remix, Node with a Request adapter). Answers undefined for a path outside
 * `basePath`, so it can sit in front of other routes.
 *
 * Routes (JSON in and out, every answer `Cache-Control: private, no-store`):
 * `GET /basket`, `POST /basket/items` {contentId, quantity, options}, `PATCH /basket/items/:id` {quantity},
 * `DELETE /basket/items/:id`, `PUT /basket/country` {country}, `PUT /basket/currency` {currency},
 * `GET /basket/shipping-methods`, `PUT /basket/shipping` {methodId}, `POST /basket/merge` (after sign-in),
 * `POST /checkout` {account, expectedTotal, idempotencyKey}, `GET /orders`, `GET /orders/:id` (signed in).
 *
 * Every change must come from an allowed origin (`Origin`, else `Sec-Fetch-Site: same-origin`) with a JSON body; a
 * body with a price, total, discount or VAT field is refused.
 *
 * @example
 * ```ts
 * import { createClient, apiKey } from '@exponentialcms/client';
 * import { createCommerceClient } from '@exponentialcms/commerce';
 * import { createCommerceHandler, memoryBasketStore } from '@exponentialcms/commerce/server';
 *
 * const client = createClient({ url: 'https://www.example.com', auth: apiKey(process.env['EXPONENTIAL_SHOP_KEY'] ?? '') });
 * const shop = createCommerceHandler({ commerce: createCommerceClient({ client }), store: memoryBasketStore() });
 * export default { fetch: async (request: Request) => (await shop(request)) ?? new Response('Not found', { status: 404 }) };
 * ```
 */
export function createCommerceHandler(options: CommerceHandlerOptions): (request: Request) => Promise<Response | undefined> {
  const base = (options.basePath ?? '/api/shop').replace(/\/+$/, '');
  const cookieName = options.cookieName ?? 'exp_basket';
  const ttl = options.ttlSeconds ?? 30 * 24 * 3600;
  const maxBody = options.maxBodyBytes ?? 16_384;
  const secure = options.secureCookie ?? true;
  /** Basket creation in flight per session id: two first changes at once share one basket. */
  const creating = new Map<string, Promise<string>>();

  const setCookie = (id: string): string => `${cookieName}=${id}; Path=/; Max-Age=${ttl}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
  const clearCookie = (): string => `${cookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;

  const originAllowed = (request: Request): boolean => {
    const own = new URL(request.url).origin;
    const allowed = options.allowedOrigins ?? [own];
    const origin = request.headers.get('origin');
    if (origin !== null) return allowed.includes(origin);
    return request.headers.get('sec-fetch-site') === 'same-origin';
  };

  return async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return undefined;
    const path = url.pathname.slice(base.length).replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();
    const cookies: string[] = [];
    const answer = (status: number, body: unknown): Response => {
      const response = json(status, body);
      for (const c of cookies) response.headers.append('Set-Cookie', c);
      return response;
    };
    try {
      if (method !== 'GET' && method !== 'HEAD' && !originAllowed(request)) throw new HttpError(403, 'origin_refused');
      const user = await options.userCommerce?.(request);
      const shop = user ?? options.commerce;
      let sessionId = cookieOf(request, cookieName);

      const currentToken = async (): Promise<string | undefined> => (user || !sessionId ? undefined : await options.store.get(sessionId));
      const ensureToken = async (): Promise<string | undefined> => {
        if (user) return undefined;
        const found = await currentToken();
        if (found) return found;
        const id = sessionId ?? randomId();
        let pending = creating.get(id);
        if (!pending) {
          pending = (async () => {
            const created = await options.commerce.createBasket();
            if (!created.token) throw new HttpError(502, 'no_basket_token');
            await options.store.set(id, created.token, ttl);
            return created.token;
          })();
          creating.set(id, pending);
          void pending.then(
            () => creating.delete(id),
            () => creating.delete(id),
          );
        }
        const token = await pending;
        if (id !== sessionId) {
          sessionId = id;
          cookies.push(setCookie(id));
        }
        return token;
      };
      /** Runs a change on the basket; a token the server no longer knows (expired) is replaced once. */
      const change = async (run: (token: string | undefined) => Promise<Basket>): Promise<Basket> => {
        const token = await ensureToken();
        try {
          return await run(token);
        } catch (error) {
          const expired = token !== undefined && error instanceof ExponentialGraphQLError && error.errors[0]?.extensions?.code === 'NOT_FOUND';
          if (!expired || !sessionId) throw error;
          await options.store.delete(sessionId);
          return run(await ensureToken());
        }
      };
      const parts = path.split('/').filter(Boolean);

      if (method === 'GET' && path === '/basket') {
        const token = await currentToken();
        if (!user && !token) return answer(200, { basket: null });
        const basket = await shop.basket({ token });
        if (!basket && sessionId && !user) {
          await options.store.delete(sessionId);
          cookies.push(clearCookie());
        }
        return answer(200, { basket });
      }
      if (method === 'POST' && path === '/basket/items') {
        const body = await readBody(request, maxBody, ['contentId', 'quantity', 'options']);
        const contentId = int(body['contentId'], 'contentId');
        const quantity = body['quantity'] === undefined ? 1 : int(body['quantity'], 'quantity');
        const opts = optionList(body['options']);
        return answer(200, { basket: await change((token) => shop.addItem({ token, contentId, quantity, ...(opts ? { options: opts } : {}) })) });
      }
      if (parts[0] === 'basket' && parts[1] === 'items' && parts.length === 3 && (method === 'PATCH' || method === 'DELETE')) {
        const itemId = Number(parts[2]);
        if (!/^\d{1,9}$/.test(parts[2] ?? '')) throw new HttpError(404, 'not_found');
        if (!user && !(await currentToken())) throw new HttpError(404, 'not_found');
        if (method === 'DELETE') return answer(200, { basket: await change((token) => shop.removeItem({ token, itemId })) });
        const body = await readBody(request, maxBody, ['quantity']);
        const quantity = int(body['quantity'], 'quantity');
        return answer(200, { basket: await change((token) => shop.updateItem({ token, itemId, quantity })) });
      }
      if (method === 'PUT' && path === '/basket/country') {
        const country = str((await readBody(request, maxBody, ['country']))['country'], 'country');
        return answer(200, { basket: await change((token) => shop.setCountry({ token, country })) });
      }
      if (method === 'PUT' && path === '/basket/currency') {
        const currency = str((await readBody(request, maxBody, ['currency']))['currency'], 'currency');
        return answer(200, { basket: await change((token) => shop.setCurrency({ token, currency })) });
      }
      if (method === 'PUT' && path === '/basket/shipping') {
        const methodId = str((await readBody(request, maxBody, ['methodId']))['methodId'], 'methodId');
        return answer(200, { basket: await change((token) => shop.setShipping({ token, methodId })) });
      }
      if (method === 'GET' && path === '/basket/shipping-methods') {
        const token = await currentToken();
        if (!user && !token) return answer(200, { methods: [] });
        return answer(200, { methods: await shop.shippingMethods({ token }) });
      }
      if (method === 'POST' && path === '/basket/merge') {
        await readBody(request, maxBody, []);
        if (!user) throw new HttpError(401, 'sign_in_required');
        const token = sessionId ? await options.store.get(sessionId) : undefined;
        if (!token) return answer(200, { basket: await user.basket() });
        const basket = await user.mergeBasket(token);
        if (sessionId) await options.store.delete(sessionId);
        cookies.push(clearCookie());
        return answer(200, { basket });
      }
      if (method === 'POST' && path === '/checkout') {
        const body = await readBody(request, maxBody, ['account', 'expectedTotal', 'idempotencyKey']);
        const token = await currentToken();
        if (!user && !token) throw new HttpError(400, 'empty_basket');
        const result = await shop.checkout({
          token,
          account: accountOf(body['account']),
          expectedTotal: str(body['expectedTotal'], 'expectedTotal'),
          ...(body['idempotencyKey'] === undefined ? {} : { idempotencyKey: str(body['idempotencyKey'], 'idempotencyKey') }),
        });
        if (!user && sessionId) {
          await options.store.delete(sessionId);
          cookies.push(clearCookie());
        }
        return answer(200, result);
      }
      if (method === 'GET' && parts[0] === 'orders') {
        if (!user) throw new HttpError(401, 'sign_in_required');
        if (parts.length === 1) {
          const limit = Number(url.searchParams.get('limit') ?? '20');
          const offset = Number(url.searchParams.get('offset') ?? '0');
          return answer(200, await user.orders({ limit, offset }));
        }
        if (parts.length === 2 && /^\d{1,9}$/.test(parts[1] ?? '')) {
          const order = await user.order(Number(parts[1]));
          if (!order) throw new HttpError(404, 'not_found');
          return answer(200, { order });
        }
      }
      throw new HttpError(404, 'not_found');
    } catch (error) {
      const response = mapError(error, options.onError);
      for (const c of cookies) response.headers.append('Set-Cookie', c);
      return response;
    }
  };
}
