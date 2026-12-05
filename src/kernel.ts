/**
 * The kernel API pieces the shop needs and Exponential 6.0.15 does not offer yet (docs/design.md, "Missing kernel
 * pieces"). A feature that needs one throws {@link KernelPieceMissingError} naming the piece until the site offers
 * it: {@link detectKernelPieces} reads the site's schema, or the application declares the pieces it knows the site has.
 */

import type { ExponentialClient } from '@exponentialcms/client';

/** The missing pieces, with the API proposed for each. */
export const KERNEL_PIECES = {
  prices:
    'type Money { currency minor fractionDigits amount }; productPrice(contentId: Int!, currency: String, country: String, quantity: Int, options: [BasketOptionInput!]): ProductPrice; productPrices(contentIds: [Int!]!, currency: String, country: String): [ProductPrice!]!',
  basket:
    'basket(token: String): Basket; basketCreate(currency, country): BasketPayload!; basketAddItem(token, contentId!, quantity!, options); basketUpdateItem(token, itemId!, quantity!); basketRemoveItem(token, itemId!); basketSetCountry(token, country!); basketSetCurrency(token, currency!): Basket! (anonymous with a basket token)',
  shipping: 'shippingMethods(token: String): [ShippingMethod!]!; basketSetShipping(token: String, methodId: String!): Basket!',
  basketMerge: 'basketMerge(token: String!): Basket! (signed in: moves an anonymous basket into the user\'s)',
  checkout:
    'checkout(token: String, account: CheckoutAccountInput!, expectedTotal: String!, idempotencyKey: String!): CheckoutPayload! { order receiptToken payment { gateway redirectUrl clientSecret } }, PRICE_CHANGED when the total differs',
  orders: 'myOrders(limit: Int, offset: Int): OrderList!; order(id: Int!): Order (NOT_FOUND unless the caller may read it); orderByReceipt(receiptToken: String!): Order',
  companies: 'company: Company { id name vatId role approvalLimit priceList members }; orderApprove(id: Int!, approve: Boolean!): Order!',
  quotes: 'quotes: [Quote!]!; quoteRequest(token: String, note: String): Quote!; quoteAccept(id: Int!): Basket!',
  trustedProxy: 'a key scope shop:proxy that lets a server-side basket handler pass the visitor address (X-Forwarded-For) for the per-caller limits',
} as const;

/** The name of a missing kernel piece. */
export type KernelPieceName = keyof typeof KERNEL_PIECES;

/** The pieces a site offers (from {@link detectKernelPieces}, or declared by hand once the kernel ships one). */
export type KernelPieces = ReadonlySet<KernelPieceName>;

/**
 * A feature needs a kernel piece the site does not offer yet. `piece` is its name, `signature` the proposed API.
 *
 * @example
 * ```ts
 * import { KernelPieceMissingError } from '@exponentialcms/commerce';
 *
 * try { await shop.addItem({ contentId: 57, quantity: 1 }); }
 * catch (error) { if (error instanceof KernelPieceMissingError) console.log(error.piece); } // 'basket'
 * declare const shop: import('@exponentialcms/commerce').CommerceClient;
 * ```
 */
export class KernelPieceMissingError extends Error {
  readonly piece: KernelPieceName;
  readonly signature: string;

  constructor(piece: KernelPieceName, feature: string) {
    super(`${feature} is not available until the Exponential kernel offers ${piece}: ${KERNEL_PIECES[piece]}`);
    this.name = 'KernelPieceMissingError';
    this.piece = piece;
    this.signature = KERNEL_PIECES[piece];
  }
}

/**
 * Throws {@link KernelPieceMissingError} unless every named piece is in `available`. Without `available` (the
 * application did not say), nothing is thrown: the server's answer decides.
 *
 * @example
 * ```ts
 * import { requireKernelPiece } from '@exponentialcms/commerce';
 *
 * requireKernelPiece(new Set(['prices']), 'basket', 'Adding to the basket'); // throws
 * ```
 */
export function requireKernelPiece(available: KernelPieces | undefined, pieces: KernelPieceName | readonly KernelPieceName[], feature: string): void {
  if (available === undefined) return;
  for (const piece of typeof pieces === 'string' ? [pieces] : pieces) {
    if (!available.has(piece)) throw new KernelPieceMissingError(piece, feature);
  }
}

interface TypeFields {
  fields: { name: string }[] | null;
}

interface PieceAnswer {
  __schema: { queryType: TypeFields | null; mutationType: TypeFields | null };
}

/**
 * Reads the site's schema (introspection: a user or key that may read it) and returns the shop pieces it offers.
 * `trustedProxy` cannot be seen in a schema and is never detected. A site that refuses introspection makes this
 * throw the client's error: declare the pieces instead. On Exponential 6.0.15 the answer is an empty set.
 *
 * @example
 * ```ts
 * import { createClient, apiKey } from '@exponentialcms/client';
 * import { detectKernelPieces } from '@exponentialcms/commerce';
 *
 * const client = createClient({ url: 'https://www.example.com', auth: apiKey(process.env['EXPONENTIAL_API_KEY'] ?? 'expk_missing') });
 * const pieces = await detectKernelPieces(client);
 * console.log(pieces.has('basket'));
 * ```
 */
export async function detectKernelPieces(client: Pick<ExponentialClient, 'request'>): Promise<KernelPieces> {
  const answer = await client.request<PieceAnswer>(
    `query ExponentialCommercePieces {
  __schema { queryType { fields { name } } mutationType { fields { name } } }
}`,
  );
  const names = (type: TypeFields | null | undefined): Set<string> => new Set((type?.fields ?? []).map((f) => f.name));
  const query = names(answer.__schema.queryType);
  const mutation = names(answer.__schema.mutationType);
  const all = (q: string[], m: string[]): boolean => q.every((n) => query.has(n)) && m.every((n) => mutation.has(n));
  const pieces = new Set<KernelPieceName>();
  if (all(['productPrice', 'productPrices'], [])) pieces.add('prices');
  if (all(['basket'], ['basketCreate', 'basketAddItem', 'basketUpdateItem', 'basketRemoveItem', 'basketSetCountry', 'basketSetCurrency'])) pieces.add('basket');
  if (all(['shippingMethods'], ['basketSetShipping'])) pieces.add('shipping');
  if (all([], ['basketMerge'])) pieces.add('basketMerge');
  if (all([], ['checkout'])) pieces.add('checkout');
  if (all(['myOrders', 'order', 'orderByReceipt'], [])) pieces.add('orders');
  if (all(['company'], ['orderApprove'])) pieces.add('companies');
  if (all(['quotes'], ['quoteRequest', 'quoteAccept'])) pieces.add('quotes');
  return pieces;
}
