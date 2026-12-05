// Read-only checks against a live Exponential site (queries only; never a mutation).
// Runs when EXPONENTIAL_CONTRACT_URL is set, e.g. EXPONENTIAL_CONTRACT_URL=https://www.example.com npm run test:contract
// (EXPONENTIAL_CONTRACT_KEY: an optional read key, for a site that answers introspection only to signed-in callers).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ExponentialGraphQLError, apiKey, createClient } from '@exponentialcms/client';
import { KERNEL_PIECES, createGraphQLCommerceClient, detectKernelPieces, readMultiPrice, readPrice } from '../src/index.js';

const url = process.env['EXPONENTIAL_CONTRACT_URL'];
const key = process.env['EXPONENTIAL_CONTRACT_KEY'];
const client = url ? createClient({ url, ...(key ? { auth: apiKey(key) } : {}) }) : undefined;

test('the site reports only shop pieces it really has, and the client is guarded by them', { skip: !url }, async (t) => {
  if (!client) return;
  let pieces;
  try {
    pieces = await detectKernelPieces(client);
  } catch (error) {
    // introspection is for signed-in callers by default: then nothing can be detected and that is the answer
    assert.ok(error instanceof ExponentialGraphQLError, String(error));
    assert.ok(error.codes.some((c) => c === 'INTROSPECTION_DISABLED' || c === 'FORBIDDEN'), error.codes.join());
    t.diagnostic(`introspection refused: ${error.codes.join()}`);
    return;
  }
  t.diagnostic(`shop pieces: ${[...pieces].join(', ') || 'none'}`);
  for (const piece of pieces) assert.ok(piece in KERNEL_PIECES);
  if (!pieces.has('basket')) {
    await assert.rejects(createGraphQLCommerceClient({ client, pieces }).addItem({ contentId: 1 }), /not available until the Exponential kernel offers basket/);
  }
});

test('Price and CurrencyPrice values of the site read as exact money', { skip: !url }, async () => {
  if (!client) return;
  // the shapes of today's value types, with sample values: the readers never send anything
  const price = readPrice({ price: 19.99, incVat: 19.99, exVat: 16.798319327731093, vatPercent: 19 }, 'EUR');
  assert.equal(price?.net.minor, 1680);
  assert.equal(readMultiPrice([{ currency: 'EUR', value: 19.99, type: 1 }], 'EUR')?.minor, 1999);
  const answer = await client.request<{ siteaccess: { name: string } | null }>('query ExponentialCommerceContract { siteaccess { name } }');
  assert.equal(typeof answer.siteaccess?.name, 'string');
});
