/**
 * The errors of the shop, whichever API answered: the problem documents of the kernel's API contract (RFC 9457,
 * `ExponentialApiError` of @exponentialcms/api) and the errors of the GraphQL proposal (`extensions.code` and
 * `extensions.reason`) become one {@link CommerceError} with a stable `code`, so an application handles a refusal the
 * same way on both.
 */

/**
 * A refusal of the shop. `code` is the contract's problem code (`basket_gone`, `checkout_running`, `invalid` ...).
 *
 * @example
 * ```ts
 * import { CommerceError } from '@exponentialcms/commerce';
 *
 * try {
 *   await shop.addItem({ token: 'basket-token-from-your-store', nodeId: 61, quantity: 1 });
 * } catch (error) {
 *   if (error instanceof CommerceError) console.log(error.status, error.code, error.errors); // 409 'checkout_running' []
 * }
 * ```
 */
export class CommerceError extends Error {
  /** The HTTP status the site answered (the GraphQL proposal: the status of the code). */
  readonly status: number;
  /** The stable code: the contract's problem code, or the proposal's reason in lower case. */
  readonly code: string;
  /** What failed in the input (`invalid`): `/quantity: less than 1` or `{ field, message }`; never a value. */
  readonly errors: readonly (string | { field: string; message: string })[];
  /** Seconds to wait before trying again (429), when the site said. */
  readonly retryAfterSeconds: number | undefined;

  constructor(status: number, code: string, message: string, options: { errors?: readonly (string | { field: string; message: string })[]; retryAfterSeconds?: number; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'CommerceError';
    this.status = status;
    this.code = code;
    this.errors = options.errors ?? [];
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

/**
 * The basket itself is gone: its token expired, was checked out or merged (`basket_gone`), is not valid any more
 * (`basket_token_invalid`, e.g. after the site's secret changed), or a change came without one
 * (`basket_token_required`). The only refusal on which a back end for front end may replace its token.
 *
 * @example
 * ```ts
 * import { BasketGoneError } from '@exponentialcms/commerce';
 *
 * try {
 *   await shop.addItem({ token: 'basket-token-from-your-store', nodeId: 61 });
 * } catch (error) {
 *   if (error instanceof BasketGoneError) await shop.createBasket(); // and keep the new token
 * }
 * ```
 */
export class BasketGoneError extends CommerceError {
  constructor(status: number, code: string, message: string, options: { cause?: unknown } = {}) {
    super(status, code, message, options);
    this.name = 'BasketGoneError';
  }
}

/**
 * The codes of the contract that mean the basket is gone.
 *
 * @example
 * ```ts
 * import { BASKET_GONE_CODES } from '@exponentialcms/commerce';
 *
 * BASKET_GONE_CODES.has('basket_gone'); // true
 * BASKET_GONE_CODES.has('not_found');   // false: a missing line or product is not a gone basket
 * ```
 */
export const BASKET_GONE_CODES: ReadonlySet<string> = new Set(['basket_gone', 'basket_token_invalid', 'basket_token_required']);

interface ProblemLike {
  status?: unknown;
  code?: unknown;
  detail?: unknown;
  title?: unknown;
  errors?: unknown;
}

/** An `ExponentialApiError` of @exponentialcms/api, recognised by shape (an application may have its own copy). */
function apiProblemOf(error: unknown): { status: number; problem: ProblemLike | null } | undefined {
  if (!(error instanceof Error) || error.name !== 'ExponentialApiError') return undefined;
  const e = error as Error & { status?: unknown; problem?: unknown };
  if (typeof e.status !== 'number') return undefined;
  return { status: e.status, problem: e.problem && typeof e.problem === 'object' ? (e.problem as ProblemLike) : null };
}

const GRAPHQL_STATUS: Readonly<Record<string, number>> = { NOT_FOUND: 404, BAD_USER_INPUT: 400, VALIDATION: 422, FORBIDDEN: 403, RATE_LIMITED: 429, INTERNAL: 500 };

/** A GraphQL error of @exponentialcms/client (extensions.code, extensions.reason), recognised by shape. */
function graphqlOf(error: unknown): { code: string; reason: string | undefined; message: string } | undefined {
  if (!(error instanceof Error) || error.name !== 'ExponentialGraphQLError') return undefined;
  const first = (error as Error & { errors?: { message?: string; extensions?: Record<string, unknown> }[] }).errors?.[0];
  const ext = first?.extensions ?? {};
  return { code: String(ext['code'] ?? 'UNKNOWN'), reason: typeof ext['reason'] === 'string' ? ext['reason'] : undefined, message: first?.message ?? error.message };
}

function errorList(value: unknown): (string | { field: string; message: string })[] {
  if (!Array.isArray(value)) return [];
  const out: (string | { field: string; message: string })[] = [];
  for (const entry of value.slice(0, 50)) {
    if (typeof entry === 'string') out.push(entry);
    else if (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>)['field'] === 'string') {
      const e = entry as Record<string, unknown>;
      out.push({ field: String(e['field']), message: typeof e['message'] === 'string' ? e['message'] : '' });
    }
  }
  return out;
}

/**
 * The shop's error of anything a call threw: a {@link CommerceError} as it is, a problem of the contract or an error
 * of the GraphQL proposal as a CommerceError (a gone basket as {@link BasketGoneError}); undefined for anything else
 * (a network failure, a bug), which the caller should rethrow.
 *
 * @example
 * ```ts
 * import { commerceErrorOf } from '@exponentialcms/commerce';
 *
 * try { await shop.addItem({ nodeId: 61 }); }
 * catch (error) { if (commerceErrorOf(error)?.code === 'checkout_running') console.log('confirm or cancel first'); }
 * declare const shop: import('@exponentialcms/commerce').CommerceClient;
 * ```
 */
export function commerceErrorOf(error: unknown): CommerceError | undefined {
  if (error instanceof CommerceError) return error;
  const api = apiProblemOf(error);
  if (api) {
    const code = typeof api.problem?.code === 'string' ? api.problem.code : api.status === 404 ? 'not_found' : `http_${api.status}`;
    const message = typeof api.problem?.detail === 'string' ? api.problem.detail : typeof api.problem?.title === 'string' ? api.problem.title : `HTTP ${api.status}`;
    if (BASKET_GONE_CODES.has(code)) return new BasketGoneError(api.status, code, message, { cause: error });
    const retry = (error as Error & { retryAfterSeconds?: unknown }).retryAfterSeconds;
    return new CommerceError(api.status, code, message, { errors: errorList(api.problem?.errors), ...(typeof retry === 'number' ? { retryAfterSeconds: retry } : {}), cause: error });
  }
  const gql = graphqlOf(error);
  if (gql) {
    const status = GRAPHQL_STATUS[gql.code] ?? 502;
    if (gql.code === 'NOT_FOUND' && gql.reason === 'BASKET_NOT_FOUND') return new BasketGoneError(404, 'basket_gone', gql.message, { cause: error });
    const code = gql.reason ? gql.reason.toLowerCase() : gql.code.toLowerCase();
    return new CommerceError(status, code === 'empty_basket' ? 'basket_empty' : code, gql.message, { cause: error });
  }
  return undefined;
}

/**
 * Whether an error says the basket itself is gone (contract: `basket_gone`, `basket_token_invalid`,
 * `basket_token_required`; GraphQL proposal: NOT_FOUND with reason BASKET_NOT_FOUND). A missing line or product never
 * is.
 *
 * @example
 * ```ts
 * import { isBasketGone } from '@exponentialcms/commerce';
 *
 * isBasketGone(new Error('network')); // false
 * ```
 */
export function isBasketGone(error: unknown): boolean {
  return commerceErrorOf(error) instanceof BasketGoneError;
}
