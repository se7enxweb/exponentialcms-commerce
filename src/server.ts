/**
 * @exponentialcms/commerce/server: a back end for front end (BFF) for the basket. The anonymous basket's token stays
 * on the server; the browser holds only an opaque HttpOnly cookie. The handler takes content ids, quantities and
 * option ids from the browser, never a price or a total, and always answers the server's basket.
 */

import { ExponentialGraphQLError, ExponentialRateLimitError } from '@exponentialcms/client';
import { PriceChangedError, type CommerceClient } from './client.js';
import { commerceErrorOf, isBasketGone, type CommerceError } from './errors.js';
import { KernelPieceMissingError } from './kernel.js';
import type { Basket, CheckoutAccount } from './types.js';

/**
 * Where the BFF keeps basket tokens, by the browser's opaque session id.
 *
 * @example
 * ```ts
 * import type { BasketTokenStore } from '@exponentialcms/commerce/server';
 *
 * // a store shared by several instances (here a Map; use Redis or a database with TTL)
 * const kept = new Map<string, string>();
 * const store: BasketTokenStore = {
 *   get: (sessionId) => kept.get(sessionId),
 *   set: (sessionId, token) => {
 *     kept.set(sessionId, token);
 *   },
 *   delete: (sessionId) => {
 *     kept.delete(sessionId);
 *   },
 * };
 * ```
 */
export interface BasketTokenStore {
  get(sessionId: string): Promise<string | undefined> | string | undefined;
  /**
   * Keeps a token. `owner` is the client the session was made for (its address, see `clientAddress`): a store with
   * limits counts entries per owner, so one client cannot push out the baskets of others.
   */
  set(sessionId: string, token: string, ttlSeconds: number, owner?: string): Promise<void> | void;
  delete(sessionId: string): Promise<void> | void;
}

/**
 * The store is full and will not push out other clients' baskets (the BFF answers 503).
 *
 * @example
 * ```ts
 * import { BasketStoreFullError, memoryBasketStore } from '@exponentialcms/commerce/server';
 *
 * const store = memoryBasketStore({ maxEntries: 1 });
 * store.set('first-session', 'token-one', 3600, 'client-a');
 * try {
 *   store.set('second-session', 'token-two', 3600, 'client-b');
 * } catch (error) {
 *   console.log(error instanceof BasketStoreFullError); // true: the BFF answers 503 busy
 * }
 * ```
 */
export class BasketStoreFullError extends Error {
  constructor() {
    super('the basket store is full');
    this.name = 'BasketStoreFullError';
  }
}

/**
 * An in-memory {@link BasketTokenStore} for one server process (tests, a single instance). Entries expire after
 * their TTL. Eviction cannot be used against other clients: an owner above `maxPerOwner` loses its own oldest
 * entry, and a full store (after dropping expired entries) refuses a new entry with {@link BasketStoreFullError}
 * instead of dropping someone else's. Use a shared store (Redis, a database) with several instances.
 *
 * @example
 * ```ts
 * import { memoryBasketStore } from '@exponentialcms/commerce/server';
 *
 * const store = memoryBasketStore({ maxEntries: 50_000, maxPerOwner: 20 });
 * ```
 */
export function memoryBasketStore(options: { maxEntries?: number; maxPerOwner?: number; now?: () => number } = {}): BasketTokenStore {
  const max = options.maxEntries ?? 10_000;
  const perOwner = options.maxPerOwner ?? 20;
  const now = options.now ?? Date.now;
  const entries = new Map<string, { token: string; expires: number; owner: string }>();
  const dropExpired = (): void => {
    const time = now();
    for (const [id, entry] of entries) if (entry.expires <= time) entries.delete(id);
  };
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
    set(id, token, ttl, owner = '') {
      const existing = entries.get(id);
      entries.delete(id);
      const mine = [...entries].filter(([, e]) => e.owner === owner);
      // the owner's own oldest entries make room for its new one
      for (const [oldId] of mine.slice(0, Math.max(0, mine.length - perOwner + 1))) entries.delete(oldId);
      if (!existing && entries.size >= max) dropExpired();
      if (!existing && entries.size >= max) throw new BasketStoreFullError();
      entries.set(id, { token, expires: now() + ttl * 1000, owner });
    },
    delete(id) {
      entries.delete(id);
    },
  };
}

/**
 * Requests per client and minute the handler accepts (in memory, per instance).
 *
 * @example
 * ```ts
 * import { createCommerceClient } from '@exponentialcms/commerce';
 * import { createCommerceHandler, memoryBasketStore, type CommerceRateLimits } from '@exponentialcms/commerce/server';
 *
 * const rateLimits: CommerceRateLimits = { basketsPerMinute: 5, requestsPerMinute: 60 };
 * const handler = createCommerceHandler({
 *   commerce: createCommerceClient({ baseUrl: 'https://www.example.com' }),
 *   store: memoryBasketStore(),
 *   rateLimits,
 *   clientAddress: (request) => request.headers.get('x-real-ip') ?? undefined,
 * });
 * ```
 */
export interface CommerceRateLimits {
  /** New baskets per client and minute (default 10). */
  basketsPerMinute?: number;
  /** All requests per client and minute (default 120). */
  requestsPerMinute?: number;
  /** Clients tracked at once (default 10 000; the oldest window is forgotten first). */
  maxClients?: number;
}

/**
 * Options of {@link createCommerceHandler}.
 *
 * @example
 * ```ts
 * import { createCommerceClient } from '@exponentialcms/commerce';
 * import { createCommerceHandler, memoryBasketStore, type CommerceHandlerOptions } from '@exponentialcms/commerce/server';
 *
 * const options: CommerceHandlerOptions = {
 *   commerce: createCommerceClient({ baseUrl: 'https://www.example.com' }),
 *   store: memoryBasketStore(),
 *   basePath: '/api/shop',
 *   allowedOrigins: ['https://shop.example.com'],
 *   onError: (error) => console.error('shop', error),
 * };
 * const handler = createCommerceHandler(options);
 * ```
 */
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
  /** The cookie's name (default `__Host-exp_basket`; `exp_basket` when `secureCookie` is false). */
  cookieName?: string;
  /** Seconds the handler keeps a token (default 30 days). The site's basket may end sooner (site.ini [Session] SessionTimeout of inactivity); the handler then makes a new one. */
  ttlSeconds?: number;
  /** Mark the cookie Secure (default true; false only for http://localhost in development). */
  secureCookie?: boolean;
  /** The largest request body in bytes (default 16 384), counted on the stream. */
  maxBodyBytes?: number;
  /**
   * The visitor's address, from your server (the socket, or a proxy header your own proxy sets). It keys the rate
   * limits and the store's per-client cap. Without it every visitor counts as one client.
   */
  clientAddress?: (request: Request) => string | undefined;
  /**
   * Pass the visitor address to the site (`X-Forwarded-For`), so the site's per-caller limits count visitors. Only
   * with a key that has the proposed scope `shop:proxy` (the piece `trustedProxy`); a site ignores the header
   * otherwise. Default false.
   */
  forwardClientAddress?: boolean;
  /** Per-client limits; false switches them off. */
  rateLimits?: CommerceRateLimits | false;
  /** Told about errors the browser gets only as a code (log them; never log bodies). */
  onError?: (error: unknown) => void;
  /** The clock (tests). */
  now?: () => number;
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

/** Reads a body of at most `maxBytes`, counting the stream (a chunked body has no Content-Length). */
async function readLimited(request: Request, maxBytes: number): Promise<string> {
  const length = Number(request.headers.get('content-length') ?? '0');
  if (length > maxBytes) throw new HttpError(413, 'body_too_large');
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(413, 'body_too_large');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

type Body = Record<string, unknown>;

async function readBody(request: Request, maxBytes: number, allowed: readonly string[]): Promise<Body> {
  const type = request.headers.get('content-type') ?? '';
  if (!/^application\/json\s*(;|$)/i.test(type)) throw new HttpError(415, 'json_required');
  const text = await readLimited(request, maxBytes);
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
  const list = value.map((o: unknown) => {
    if (!o || typeof o !== 'object') throw new HttpError(400, 'invalid_field', { field: 'options' });
    const entry = o as Record<string, unknown>;
    for (const key of Object.keys(entry)) {
      if (PRICE_FIELDS.has(key.toLowerCase()) || key.toLowerCase() === 'additional') throw new HttpError(400, 'price_fields_refused', { field: `options.${key}` });
      if (key !== 'attribute' && key !== 'optionId') throw new HttpError(400, 'unknown_field', { field: `options.${key}` });
    }
    return { attribute: str(entry['attribute'], 'options.attribute'), optionId: int(entry['optionId'], 'options.optionId') };
  });
  if (new Set(list.map((o) => o.attribute)).size !== list.length) throw new HttpError(400, 'duplicate_option', { field: 'options' });
  return list;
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

/** The `extensions.code` and `extensions.reason` of the first error of a GraphQL answer. */
function graphqlReason(error: unknown): { code: unknown; reason: string | undefined } | undefined {
  if (!(error instanceof ExponentialGraphQLError)) return undefined;
  const ext = (error.errors[0]?.extensions ?? {}) as Record<string, unknown>;
  return { code: ext['code'], reason: typeof ext['reason'] === 'string' ? ext['reason'] : undefined };
}

/**
 * The site says the basket itself is gone (unknown, expired, forged or checked-out token, merged): the contract's
 * `basket_gone`, `basket_token_invalid`, `basket_token_required`, the proposal's `BASKET_NOT_FOUND`.
 */
function basketGone(error: unknown): boolean {
  return isBasketGone(error);
}

/** The browser's code of a refusal of the API contract (a CommerceError); undefined: an upstream failure. */
function contractAnswer(error: CommerceError): { status: number; body: Record<string, unknown> } | undefined {
  switch (error.code) {
    case 'basket_gone':
    case 'basket_token_invalid':
    case 'basket_token_required':
      return { status: 404, body: { error: 'basket_gone' } };
    case 'not_found':
      return { status: 404, body: { error: 'not_found' } };
    case 'invalid':
      return { status: 400, body: { error: 'invalid_input' } };
    case 'basket_empty':
      return { status: 400, body: { error: 'empty_basket' } };
    case 'checkout_running':
    case 'no_checkout':
    case 'checkout_cancelled':
    case 'conflict':
      return { status: 409, body: { error: error.code } };
    case 'sign_in_required':
      return { status: 401, body: { error: 'sign_in_required' } };
    case 'unauthorized':
    case 'forbidden':
      return { status: 403, body: { error: 'forbidden' } };
    case 'rate_limited':
      return { status: 429, body: { error: 'rate_limited' } };
    default:
      return undefined;
  }
}

/** The browser gets a code and never an internal message; `onError` sees the error. */
function mapError(error: unknown, onError: ((error: unknown) => void) | undefined): Response {
  if (error instanceof HttpError) return json(error.status, { error: error.code, ...error.extra });
  if (error instanceof KernelPieceMissingError) return json(501, { error: 'kernel_piece_missing', piece: error.piece });
  if (error instanceof PriceChangedError) return json(409, { error: 'price_changed', totalGross: error.totalGross ?? null });
  if (error instanceof BasketStoreFullError) {
    onError?.(error);
    return json(503, { error: 'busy' }, { 'Retry-After': '60' });
  }
  if (error instanceof RangeError || error instanceof TypeError) {
    onError?.(error);
    return json(400, { error: 'invalid_input' });
  }
  if (error instanceof ExponentialRateLimitError) return json(429, { error: 'rate_limited' }, error.retryAfterMs === undefined ? {} : { 'Retry-After': String(Math.ceil(error.retryAfterMs / 1000)) });
  const r = graphqlReason(error);
  const contract = r ? undefined : commerceErrorOf(error);
  if (contract) {
    const mapped = contractAnswer(contract);
    if (mapped) return json(mapped.status, mapped.body, mapped.status === 429 && contract.retryAfterSeconds !== undefined ? { 'Retry-After': String(contract.retryAfterSeconds) } : {});
  }
  if (r) {
    switch (r.code) {
      case 'NOT_FOUND':
        return json(404, { error: r.reason === 'BASKET_NOT_FOUND' ? 'basket_gone' : 'not_found' });
      case 'BAD_USER_INPUT':
        return json(400, { error: 'invalid_input', ...(r.reason && /^[A-Z_]{1,40}$/.test(r.reason) ? { reason: r.reason } : {}) });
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

/** Fixed one-minute windows per client, at most `maxClients` tracked (the oldest window is forgotten first). */
function rateLimiter(limits: CommerceRateLimits, now: () => number) {
  const maxClients = limits.maxClients ?? 10_000;
  const windows = new Map<string, { start: number; requests: number; baskets: number }>();
  return (client: string, kind: 'request' | 'basket'): boolean => {
    const time = now();
    let w = windows.get(client);
    if (!w || time - w.start >= 60_000) {
      windows.delete(client);
      w = { start: time, requests: 0, baskets: 0 };
      windows.set(client, w);
      while (windows.size > maxClients) {
        const oldest = windows.keys().next().value;
        if (oldest === undefined) break;
        windows.delete(oldest);
      }
    }
    if (kind === 'request') return ++w.requests <= (limits.requestsPerMinute ?? 120);
    return ++w.baskets <= (limits.basketsPerMinute ?? 10);
  };
}

/**
 * The basket routes of a BFF, as a Web Request handler (any framework that speaks Request/Response: Hono, Next.js
 * route handlers, SvelteKit, Astro, Remix, Node with a Request adapter). Answers undefined for a path outside
 * `basePath`, so it can sit in front of other routes.
 *
 * Routes (JSON in and out, every answer `Cache-Control: private, no-store`):
 * `GET /basket`, `POST /basket/items` {contentId or nodeId, quantity, options}, `PATCH /basket/items/:id` {quantity},
 * `DELETE /basket/items/:id`, `PUT /basket/country` {country}, `PUT /basket/currency` {currency},
 * `GET /basket/shipping-methods`, `PUT /basket/shipping` {methodId}, `POST /basket/merge` (after sign-in),
 * `POST /checkout` {account, expectedTotal, idempotencyKey}, `GET /orders`, `GET /orders/:id` (signed in).
 *
 * Every change must come from an allowed origin (`Origin`, else `Sec-Fetch-Site: same-origin`) with a JSON body; a
 * body with a price, total, discount or VAT field is refused. A cookie the handler did not issue (an id it has no
 * basket for) is never adopted: a new basket always gets a new random id.
 *
 * @example
 * ```ts
 * import { createCommerceClient } from '@exponentialcms/commerce';
 * import { createCommerceHandler, memoryBasketStore } from '@exponentialcms/commerce/server';
 *
 * const commerce = createCommerceClient({ baseUrl: 'https://www.example.com' }); // the API contract, anonymous
 * const shop = createCommerceHandler({ commerce, store: memoryBasketStore() });
 * export default { fetch: async (request: Request) => (await shop(request)) ?? new Response('Not found', { status: 404 }) };
 * ```
 */
export function createCommerceHandler(options: CommerceHandlerOptions): (request: Request) => Promise<Response | undefined> {
  const base = (options.basePath ?? '/api/shop').replace(/\/+$/, '');
  const secure = options.secureCookie ?? true;
  const cookieName = options.cookieName ?? (secure ? '__Host-exp_basket' : 'exp_basket');
  if (cookieName.startsWith('__Host-') && !secure) throw new TypeError('a __Host- cookie needs secureCookie');
  const ttl = options.ttlSeconds ?? 30 * 24 * 3600;
  const maxBody = options.maxBodyBytes ?? 16_384;
  const now = options.now ?? Date.now;
  const allow = options.rateLimits === false ? undefined : rateLimiter(options.rateLimits ?? {}, now);
  /**
   * Replacing the token of an existing session: two requests that find it gone at once share one new basket. (A
   * browser's first change has no session yet; `createBasketStore` sends one change at a time, so a page makes one
   * basket. Two tabs whose very first changes cross each other can make two; the cookie set last wins and the other
   * basket expires unused.)
   */
  const replacing = new Map<string, Promise<string>>();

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
      const address = options.clientAddress?.(request);
      const client = address ?? 'unknown';
      if (allow && !allow(client, 'request')) throw new HttpError(429, 'rate_limited');
      if (method !== 'GET' && method !== 'HEAD' && !originAllowed(request)) throw new HttpError(403, 'origin_refused');
      const user = await options.userCommerce?.(request);
      const anonymous = options.forwardClientAddress && address ? options.commerce.withHeaders({ 'X-Forwarded-For': address }) : options.commerce;
      const shop = user ?? anonymous;
      const cookieId = cookieOf(request, cookieName);
      // a session exists only when the store has a basket for the cookie's id: an unknown id is never adopted
      let sessionId: string | undefined;
      let token: string | undefined;
      if (!user && cookieId) {
        token = await options.store.get(cookieId);
        if (token) sessionId = cookieId;
      }

      const forget = async (): Promise<void> => {
        if (sessionId) await options.store.delete(sessionId);
        sessionId = undefined;
        token = undefined;
        cookies.push(clearCookie());
      };
      /** A new basket under a new random session id (never the cookie's). */
      const createSession = async (): Promise<string> => {
        if (allow && !allow(client, 'basket')) throw new HttpError(429, 'rate_limited');
        const created = await anonymous.createBasket();
        if (!created.token) throw new HttpError(502, 'upstream_error');
        const id = randomId();
        await options.store.set(id, created.token, ttl, client);
        sessionId = id;
        token = created.token;
        cookies.push(setCookie(id));
        return created.token;
      };
      /** The token to change: the session's, or a new basket's when there is none or the site says it is gone. */
      const ensureToken = async (replace: boolean): Promise<string | undefined> => {
        if (user) return undefined;
        if (token && !replace) return token;
        if (!sessionId) return createSession();
        const key = sessionId;
        let pending = replacing.get(key);
        if (!pending) {
          pending = (async () => {
            const created = await anonymous.createBasket();
            if (!created.token) throw new HttpError(502, 'upstream_error');
            await options.store.set(key, created.token, ttl, client);
            return created.token;
          })();
          replacing.set(key, pending);
          void pending.then(
            () => replacing.delete(key),
            () => replacing.delete(key),
          );
        }
        token = await pending;
        return token;
      };
      /**
       * Runs a change. Only BASKET_NOT_FOUND (the basket itself is gone) replaces the token, once, and only for
       * changes that make sense on a new basket (`recreate`); a missing item or content never touches the basket.
       */
      const change = async (run: (t: string | undefined) => Promise<Basket>, recreate: boolean): Promise<Basket> => {
        const current = await ensureToken(false);
        try {
          return await run(current);
        } catch (error) {
          if (user || current === undefined || !basketGone(error)) throw error;
          if (!recreate) {
            await forget();
            throw error;
          }
          return run(await ensureToken(true));
        }
      };
      const parts = path.split('/').filter(Boolean);

      if (method === 'GET' && path === '/basket') {
        if (!user && !token) return answer(200, { basket: null });
        const basket = await shop.basket({ token });
        if (!basket && !user) await forget();
        return answer(200, { basket });
      }
      if (method === 'POST' && path === '/basket/items') {
        const body = await readBody(request, maxBody, ['contentId', 'nodeId', 'quantity', 'options']);
        // the product by its node (the API contract's address) or its content id
        const product = body['nodeId'] !== undefined ? { nodeId: int(body['nodeId'], 'nodeId') } : { contentId: int(body['contentId'], 'contentId') };
        const quantity = body['quantity'] === undefined ? 1 : int(body['quantity'], 'quantity');
        const opts = optionList(body['options']);
        return answer(200, { basket: await change((t) => shop.addItem({ token: t, ...product, quantity, ...(opts ? { options: opts } : {}) }), true) });
      }
      if (parts[0] === 'basket' && parts[1] === 'items' && parts.length === 3 && (method === 'PATCH' || method === 'DELETE')) {
        if (!/^\d{1,9}$/.test(parts[2] ?? '')) throw new HttpError(404, 'not_found');
        const itemId = Number(parts[2]);
        if (!user && !token) throw new HttpError(404, 'basket_gone');
        if (method === 'DELETE') return answer(200, { basket: await change((t) => shop.removeItem({ token: t, itemId }), false) });
        const quantity = int((await readBody(request, maxBody, ['quantity']))['quantity'], 'quantity');
        return answer(200, { basket: await change((t) => shop.updateItem({ token: t, itemId, quantity }), false) });
      }
      if (method === 'PUT' && path === '/basket/country') {
        const country = str((await readBody(request, maxBody, ['country']))['country'], 'country');
        return answer(200, { basket: await change((t) => shop.setCountry({ token: t, country }), true) });
      }
      if (method === 'PUT' && path === '/basket/currency') {
        const currency = str((await readBody(request, maxBody, ['currency']))['currency'], 'currency');
        return answer(200, { basket: await change((t) => shop.setCurrency({ token: t, currency }), true) });
      }
      if (method === 'PUT' && path === '/basket/shipping') {
        const methodId = str((await readBody(request, maxBody, ['methodId']))['methodId'], 'methodId');
        if (!user && !token) throw new HttpError(404, 'basket_gone');
        return answer(200, { basket: await change((t) => shop.setShipping({ token: t, methodId }), false) });
      }
      if (method === 'GET' && path === '/basket/shipping-methods') {
        if (!user && !token) return answer(200, { methods: [] });
        try {
          return answer(200, { methods: await shop.shippingMethods({ token }) });
        } catch (error) {
          if (!user && basketGone(error)) {
            await forget();
            return answer(200, { methods: [] });
          }
          throw error;
        }
      }
      if (method === 'POST' && path === '/basket/merge') {
        await readBody(request, maxBody, []);
        if (!user) throw new HttpError(401, 'sign_in_required');
        // only a basket this handler created for this browser's session (the store has it under the cookie's id)
        const own = cookieId ? await options.store.get(cookieId) : undefined;
        if (!own) return answer(200, { basket: await user.basket() });
        let basket: Basket | null;
        try {
          basket = await user.mergeBasket(own);
        } catch (error) {
          if (!basketGone(error)) throw error;
          basket = await user.basket();
        }
        if (cookieId) await options.store.delete(cookieId);
        cookies.push(clearCookie());
        return answer(200, { basket });
      }
      if (method === 'POST' && path === '/checkout') {
        const body = await readBody(request, maxBody, ['account', 'expectedTotal', 'idempotencyKey']);
        if (!user && !token) throw new HttpError(400, 'empty_basket');
        const result = await shop.checkout({
          token,
          account: accountOf(body['account']),
          expectedTotal: str(body['expectedTotal'], 'expectedTotal'),
          ...(body['idempotencyKey'] === undefined ? {} : { idempotencyKey: str(body['idempotencyKey'], 'idempotencyKey') }),
        });
        if (!user) await forget();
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
