import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockServer } from '@exponentialcms/mock';
import {
  KERNEL_PIECES,
  KernelPieceMissingError,
  PriceChangedError,
  createGraphQLCommerceClient,
  detectKernelPieces,
  isSafePaymentUrl,
  requireKernelPiece,
  toDecimal,
  type KernelPieceName,
} from '../src/index.js';
import { ACCOUNT, SKIP, clientOf, offerQuote, shopMock } from './helpers.js';

const ALL = new Set(Object.keys(KERNEL_PIECES) as KernelPieceName[]);

test('kernel: pieces, guards and detection on a kernel of today', async () => {
  assert.throws(() => requireKernelPiece(new Set(['prices']), 'basket', 'Adding'), (e) => e instanceof KernelPieceMissingError && e.piece === 'basket' && e.signature === KERNEL_PIECES.basket);
  requireKernelPiece(undefined, 'basket', 'Adding');
  requireKernelPiece(ALL, ['basket', 'checkout'], 'Checkout');
  const today = createMockServer({ keys: [{ key: 'expk_introspect', userId: 14 }] });
  const pieces = await detectKernelPieces(clientOf(today, 'expk_introspect'));
  assert.equal(pieces.size, 0);
  // every call of the client is guarded when the pieces are known
  const shop = createGraphQLCommerceClient({ client: clientOf(today), pieces });
  const calls: [KernelPieceName, () => Promise<unknown>][] = [
    ['prices', () => shop.productPrice(1)],
    ['prices', () => shop.productPrices([1])],
    ['basket', () => shop.createBasket()],
    ['basket', () => shop.basket()],
    ['basket', () => shop.addItem({ contentId: 1 })],
    ['basket', () => shop.updateItem({ itemId: 1, quantity: 1 })],
    ['basket', () => shop.removeItem({ itemId: 1 })],
    ['basket', () => shop.setCountry({ country: 'DE' })],
    ['basket', () => shop.setCurrency({ currency: 'EUR' })],
    ['shipping', () => shop.shippingMethods()],
    ['shipping', () => shop.setShipping({ methodId: 'dhl' })],
    ['basketMerge', () => shop.mergeBasket('x'.repeat(43))],
    ['checkout', () => shop.checkout({ account: ACCOUNT, expectedTotal: '1.00' })],
    ['orders', () => shop.orders()],
    ['orders', () => shop.order(1)],
    ['orders', () => shop.orderByReceipt('r'.repeat(43))],
    ['companies', () => shop.company()],
    ['companies', () => shop.approveOrder(1)],
    ['quotes', () => shop.quotes()],
    ['quotes', () => shop.requestQuote()],
    ['quotes', () => shop.acceptQuote(1)],
  ];
  for (const [piece, call] of calls) await assert.rejects(call(), (e) => e instanceof KernelPieceMissingError && e.piece === piece);
  // without declared pieces the server answers (a validation error of today's schema)
  await assert.rejects(createGraphQLCommerceClient({ client: clientOf(today) }).productPrice(1), (e) => !(e instanceof KernelPieceMissingError));
});

test('client: input is checked before anything is sent', async () => {
  let sent = 0;
  const shop = createGraphQLCommerceClient({
    client: {
      request: async () => {
        sent += 1;
        return {} as never;
      },
    },
    pieces: ALL,
    maxQuantity: 10,
  });
  await assert.rejects(shop.addItem({ contentId: 0 }), RangeError);
  await assert.rejects(shop.addItem({ contentId: 1.5 }), RangeError);
  await assert.rejects(shop.addItem({ contentId: 1, quantity: 11 }), RangeError);
  await assert.rejects(shop.addItem({ contentId: 1, quantity: 0 }), RangeError);
  await assert.rejects(shop.addItem({ contentId: 1, options: [{ attribute: '', optionId: 1 }] }), TypeError);
  await assert.rejects(shop.addItem({ token: 'short', contentId: 1 }), TypeError);
  await assert.rejects(shop.updateItem({ itemId: 1, quantity: -1 }), RangeError);
  await assert.rejects(shop.setCountry({ country: 'Germany' }), TypeError);
  await assert.rejects(shop.setCurrency({ currency: 'eur' }), TypeError);
  await assert.rejects(shop.setShipping({ methodId: 'a b' }), TypeError);
  await assert.rejects(shop.checkout({ account: ACCOUNT, expectedTotal: '1,00' }), TypeError);
  await assert.rejects(shop.checkout({ account: ACCOUNT, expectedTotal: '1.00', idempotencyKey: 'x' }), TypeError);
  await assert.rejects(shop.checkout({ account: { ...ACCOUNT, country: 'de' }, expectedTotal: '1.00' }), TypeError);
  await assert.rejects(shop.orders({ limit: 0 }), RangeError);
  await assert.rejects(shop.orders({ offset: -1 }), RangeError);
  await assert.rejects(shop.orderByReceipt('x'), TypeError);
  await assert.rejects(shop.requestQuote({ note: 'n'.repeat(2001) }), RangeError);
  assert.deepEqual(await shop.productPrices([]), []);
  assert.equal(sent, 0);
});

test('client: payment addresses must be https', () => {
  assert.equal(isSafePaymentUrl('https://pay.example.com/x'), true);
  assert.equal(isSafePaymentUrl('http://pay.example.com/x'), false);
  assert.equal(isSafePaymentUrl('javascript:alert(1)'), false);
  assert.equal(isSafePaymentUrl('https://user:pw@pay.example.com/'), false);
  assert.equal(isSafePaymentUrl('/relative'), false);
});

test('client: detects every piece of the proposed API on the mock', { skip: SKIP }, async () => {
  const pieces = await detectKernelPieces(clientOf(shopMock(), 'expk_introspect'));
  // trustedProxy is a key scope, catalogue the API contract's product list: neither is in a GraphQL schema
  assert.deepEqual([...pieces].sort(), [...ALL].filter((p) => p !== 'trustedProxy' && p !== 'catalogue').sort());
});

test('client: prices, an anonymous basket, checkout and the receipt end to end', { skip: SKIP }, async () => {
  const mock = shopMock();
  const shop = createGraphQLCommerceClient({ client: clientOf(mock), pieces: ALL });
  const price = await shop.productPrice(100, { country: 'AT' });
  assert.equal(price?.unitGross.minor, 12000);
  assert.equal(await shop.productPrice(103), null);
  assert.deepEqual((await shop.productPrices([100, 101], { currency: 'USD' })).map((p) => p.contentId), [101]);
  const { token, basket } = await shop.createBasket({ country: 'DE' });
  assert.ok(token);
  assert.equal(basket.itemCount, 0);
  const ref = { token: token ?? undefined };
  let b = await shop.addItem({ ...ref, contentId: 100, options: [{ attribute: 'size', optionId: 2 }] });
  b = await shop.addItem({ ...ref, contentId: 101, quantity: 2 });
  assert.equal(b.totalGross.minor, 13090 + 3998);
  assert.equal(b.items[0]?.options[0]?.value, 'Large');
  b = await shop.updateItem({ ...ref, itemId: b.items[1]?.id ?? 0, quantity: 3 });
  assert.equal(b.itemCount, 4);
  const methods = await shop.shippingMethods(ref);
  assert.deepEqual(methods.map((m) => m.id), ['dhl']);
  b = await shop.setShipping({ ...ref, methodId: 'dhl' });
  assert.equal(b.shipping?.id, 'dhl');
  assert.equal((await shop.basket(ref))?.id, b.id);
  assert.equal(await shop.basket({ token: 'z'.repeat(43) }), null);
  // the customer saw the German total; delivering to Austria changes it
  await assert.rejects(shop.checkout({ ...ref, account: { ...ACCOUNT, country: 'AT' }, expectedTotal: b.totalGross }), (e) => e instanceof PriceChangedError && e.totalGross !== undefined && e.totalGross.minor !== b.totalGross.minor);
  const placed = await shop.checkout({ ...ref, account: ACCOUNT, expectedTotal: toDecimal(b.totalGross), idempotencyKey: 'order-000001' });
  assert.equal(placed.order.totalGross.minor, b.totalGross.minor);
  assert.equal(placed.order.account?.email, 'ada@example.com');
  assert.equal((await shop.orderByReceipt(placed.receiptToken))?.id, placed.order.id);
  // the anonymous caller cannot read orders by id
  assert.equal(await shop.order(placed.order.id), null);
  // the checked-out basket's token is spent
  await assert.rejects(shop.addItem({ ...ref, contentId: 100 }), /not found/i);
});

test('client: a signed-in user: merge, currency, orders scoped to the user (IDOR)', { skip: SKIP }, async () => {
  const mock = shopMock({ payment: { gateway: 'redirect', redirectUrl: 'http://insecure.example.com/pay' } });
  const anon = createGraphQLCommerceClient({ client: clientOf(mock), pieces: ALL });
  const ada = createGraphQLCommerceClient({ client: clientOf(mock, 'token-20'), pieces: ALL });
  const bob = createGraphQLCommerceClient({ client: clientOf(mock, 'token-21') });
  const { token } = await anon.createBasket();
  await anon.addItem({ token: token ?? undefined, contentId: 101 });
  const merged = await ada.mergeBasket(token ?? '');
  assert.equal(merged.itemCount, 1);
  const usd = await ada.setCurrency({ currency: 'USD' });
  assert.equal(usd.totalGross.currency, 'USD');
  const de = await ada.setCurrency({ currency: 'EUR' });
  const placed = await ada.checkout({ account: ACCOUNT, expectedTotal: de.totalGross });
  // an http payment address is never handed on
  assert.equal(placed.payment?.redirectUrl, null);
  assert.match(placed.payment?.blockedRedirectUrl ?? '', /^http:/);
  assert.equal((await ada.orders()).totalCount, 1);
  assert.equal((await ada.order(placed.order.id))?.id, placed.order.id);
  assert.equal(await bob.order(placed.order.id), null);
  assert.equal((await bob.orders()).totalCount, 0);
  // Bob's discount
  assert.equal((await bob.productPrice(100))?.discountPercent, 10);
});

test('client: B2B: company, price list, approval and quotes', { skip: SKIP }, async () => {
  const mock = shopMock();
  const buyer = createGraphQLCommerceClient({ client: clientOf(mock, 'token-30'), pieces: ALL });
  const approver = createGraphQLCommerceClient({ client: clientOf(mock, 'token-31'), pieces: ALL });
  const company = await buyer.company();
  assert.equal(company?.role, 'BUYER');
  assert.equal(company?.approvalLimit?.minor, 50000);
  assert.equal(await createGraphQLCommerceClient({ client: clientOf(mock, 'token-20') }).company(), null);
  const b = await buyer.addItem({ contentId: 100, quantity: 7 });
  assert.equal(b.items[0]?.price.source, 'PRICE_LIST');
  const placed = await buyer.checkout({ account: ACCOUNT, expectedTotal: b.totalGross });
  assert.equal(placed.order.status, 'AWAITING_APPROVAL');
  assert.equal(placed.payment, null);
  await assert.rejects(buyer.approveOrder(placed.order.id), /approver/i);
  const approved = await approver.approveOrder(placed.order.id);
  assert.equal(approved.approvedBy, 31);
  await buyer.addItem({ contentId: 102, quantity: 5 });
  const quote = await buyer.requestQuote({ note: 'Five pens' });
  assert.equal(quote.status, 'REQUESTED');
  offerQuote(mock, quote.id, { 102: '3.00' });
  assert.equal((await buyer.quotes())[0]?.status, 'OFFERED');
  const fromQuote = await buyer.acceptQuote(quote.id);
  assert.equal(fromQuote.quoteId, quote.id);
  assert.equal(fromQuote.totalNet.minor, 1500);
});

test('client: duplicate option fields, payment hosts and headers for every request', async () => {
  const seen: { headers: Record<string, string> | undefined }[] = [];
  const client = {
    request: async (_document: string, _variables?: Record<string, unknown>, options?: { headers?: Record<string, string> }) => {
      seen.push({ headers: options?.headers });
      return { checkout: { receiptToken: 'r', order: {}, payment: { gateway: 'x', redirectUrl: 'https://evil.example.org/pay', clientSecret: null } } } as never;
    },
  };
  const shop = createGraphQLCommerceClient({ client, pieces: ALL, paymentHosts: ['pay.example.com'] });
  await assert.rejects(shop.addItem({ contentId: 1, options: [{ attribute: 'size', optionId: 1 }, { attribute: 'size', optionId: 2 }] }), /chosen once/);
  const result = await shop.withHeaders({ 'X-Forwarded-For': '198.51.100.1' }).checkout({ account: ACCOUNT, expectedTotal: '1.00' });
  assert.equal(result.payment?.redirectUrl, null);
  assert.equal(result.payment?.blockedRedirectUrl, 'https://evil.example.org/pay');
  assert.deepEqual(seen.at(-1)?.headers, { 'X-Forwarded-For': '198.51.100.1' });
  await shop.checkout({ account: ACCOUNT, expectedTotal: '1.00' });
  assert.equal(seen.at(-1)?.headers, undefined);
  assert.equal(isSafePaymentUrl('https://pay.example.com/x', ['pay.example.com']), true);
  assert.equal(isSafePaymentUrl('https://pay.example.com.evil.org/x', ['pay.example.com']), false);
});
