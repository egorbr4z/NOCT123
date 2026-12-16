import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApi } from '../src/server.mjs';

async function fixture(t, simulatePayments = true) {
  let time = Date.parse('2026-12-16T00:00:00Z');
  let price = '8000000000';
  const server = createApi({
    database: ':memory:',
    simulatePayments,
    now: () => time,
    readRate: async () => ({ rate: '58.862', stale: false }),
    readListing: async () => price && {
      title: 'Instant Ramen #22039', priceNanoTon: price, saleEndsAt: null
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  async function call(path, body, key) {
    const options = body === undefined ? undefined : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key && { 'Idempotency-Key': key }) },
      body: JSON.stringify(body)
    };
    const response = await fetch(base + path, options);
    return { status: response.status, body: await response.json() };
  }
  const key = randomUUID();
  const orderRequest = {
    listingId: 'fragment:instantramen-22039', recipient: 'sample_contact',
    expectedPriceNanoTon: '8000000000', expectedAmountRubKopecks: 47090
  };
  const order = await call('/orders', orderRequest, key);
  assert.equal(order.status, 201);
  const orderId = order.body.id;
  return {
    start: () => call(`/test/orders/${orderId}/payment`, {}),
    confirm: (id, amount = 47090) => call(`/test/payments/${id}/confirm`, { amountRubKopecks: amount, currency: 'RUB' }),
    lookup: () => call(`/orders/${orderId}`),
    repeatOrder: () => call('/orders', orderRequest, key),
    expire: () => { time += 300000; },
    setPrice: value => { price = value; }
  };
}

test('simulated payment validates amount and handles concurrent, repeated confirmations', async t => {
  const api = await fixture(t);
  const start = await api.start();
  assert.equal(start.status, 201);
  assert.equal(start.body.status, 'payment_pending');
  const id = start.body.payment.id;
  assert.equal((await api.start()).body.payment.id, id);
  assert.equal((await api.confirm(id, 1)).body.error, 'payment_amount_mismatch');
  assert.equal((await api.lookup()).body.status, 'payment_pending');
  const [first, second] = await Promise.all([api.confirm(id), api.confirm(id)]);
  assert.equal(first.body.status, 'paid');
  assert.deepEqual(first, second);
  assert.deepEqual((await api.repeatOrder()).body, first.body);
});

for (const [label, change, reason] of [
  ['late payment', api => api.expire(), 'payment_after_expiry'],
  ['delisted gift', api => api.setPrice(null), 'listing_unavailable'],
  ['changed price', api => api.setPrice('9000000000'), 'listing_price_changed']
]) {
  test(`${label} is preserved for review`, async t => {
    const api = await fixture(t);
    const id = (await api.start()).body.payment.id;
    change(api);
    const reply = await api.confirm(id);
    assert.equal(reply.body.status, 'needs_review');
    assert.equal(reply.body.payment.reviewReason, reason);
    assert.deepEqual(await api.lookup(), reply);
  });
}

test('expired quote cannot start payment and simulation is off by default', async t => {
  const api = await fixture(t);
  api.expire();
  assert.equal((await api.start()).body.error, 'order_expired');
  const regular = await fixture(t, false);
  assert.equal((await regular.start()).status, 404);
});
