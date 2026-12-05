/** A mock site with the proposed shop pieces, and clients for it. */
import { apiKey, bearerToken, createClient, type ExponentialClient } from '@exponentialcms/client';
import { DEFAULT_USERS, createMockServer, mockSite, type MockServer } from '@exponentialcms/mock';

export const BASE = 'https://shop.example.com';

export const SHOP = {
  products: {
    100: { price: '100.00', vatIncluded: false, options: [{ attribute: 'size', id: 2, value: 'Large', additional: '10.00' }] },
    101: { price: '19.99', vatIncluded: true, category: 2, prices: { USD: '21.50' } },
    102: { price: '5.00', vatPercent: 7 },
  },
  vatRules: [
    { country: '*', vatPercent: 19 },
    { country: 'AT', vatPercent: 20 },
    { country: 'DE', categories: [2], vatPercent: 7 },
  ],
  shipping: [{ id: 'dhl', name: 'DHL', cost: { EUR: '4.90' }, vatPercent: 19, freeFrom: { EUR: '200.00' } }],
  discounts: { 21: 10 },
  companies: [
    {
      id: 1,
      name: 'Acme',
      priceList: 'acme',
      approvalLimit: { EUR: '500.00' },
      members: [
        { userId: 30, role: 'BUYER' },
        { userId: 31, role: 'APPROVER' },
      ],
    },
  ],
  priceLists: { acme: { 100: { EUR: '80.00' } } },
};

export const ACCOUNT = { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', street1: 'Main 1', zip: '10115', place: 'Berlin', country: 'DE' };

type MockOptions = NonNullable<Parameters<typeof createMockServer>[0]>;

/**
 * The mock with the shop (option `shop` of @exponentialcms/mock, from the commit that added it). With an older mock
 * the schema has no shop and `shopAvailable()` is false: the end-to-end tests are skipped then.
 */
export function shopMock(shop: Record<string, unknown> = {}): MockServer {
  const options = {
    site: mockSite({
      users: [...DEFAULT_USERS, { id: 20, login: 'ada', name: 'Ada' }, { id: 21, login: 'bob', name: 'Bob' }, { id: 30, login: 'buyer', name: 'Buyer' }, { id: 31, login: 'approver', name: 'Approver' }],
    })
      .article({ id: 100, title: 'Shirt' })
      .article({ id: 101, title: 'Book' })
      .article({ id: 102, title: 'Pen' })
      .article({ id: 103, title: 'Not for sale' }),
    keys: [
      ...[20, 21, 30, 31].map((userId) => ({ key: `token-${userId}`, userId, scopes: ['graphql:read', 'graphql:write'] })),
      { key: 'expk_introspect', userId: 14, scopes: ['graphql:read'] },
      { key: 'expk_bff', userId: 10, scopes: ['graphql:read', 'graphql:write', 'shop:proxy'] },
    ],
    shop: { ...SHOP, ...shop },
  };
  return createMockServer(options as unknown as MockOptions);
}

/** Whether the installed mock answers the shop pieces. */
export function shopAvailable(): boolean {
  return shopMock().schema.getMutationType()?.getFields()['basketCreate'] !== undefined;
}

/**
 * The end-to-end tests need the mock's shop and fail without it (CI must notice an old pin). Only an explicit
 * EXPONENTIAL_COMMERCE_SKIP_E2E=1 skips them, for a local run against an older mock.
 */
export const SKIP = shopAvailable() || process.env['EXPONENTIAL_COMMERCE_SKIP_E2E'] !== '1' ? false : 'EXPONENTIAL_COMMERCE_SKIP_E2E=1 and the installed @exponentialcms/mock has no shop';

export function clientOf(mock: MockServer, key?: string): ExponentialClient {
  return createClient({
    url: BASE,
    fetch: mock.fetch,
    retry: false,
    ...(key ? { auth: key.startsWith('expk_') ? apiKey(key) : bearerToken(key) } : {}),
  });
}

/** The quote offer of the mock (mock.offerQuote), typed loosely for older mocks. */
export function offerQuote(mock: MockServer, id: number, prices: Record<number, string>): void {
  (mock as unknown as { offerQuote(id: number, prices: Record<number, string>): void }).offerQuote(id, prices);
}

/** The orders the mock's shop stored (mock.shopOrders), typed loosely for older mocks. */
export function shopOrders(mock: MockServer): unknown[] {
  return (mock as unknown as { shopOrders(): unknown[] }).shopOrders();
}
