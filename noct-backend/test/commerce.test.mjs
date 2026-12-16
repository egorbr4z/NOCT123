import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApi } from '../src/server.mjs';
import { createDemo } from '../src/demo.mjs';
import { verifyAnoreWebhook } from '../src/anore.mjs';

async function fixture(t, { failPurchase = false } = {}) {
  const { gateway, marketplace } = createDemo();
  gateway.mode = 'anore';
  const webhookSecret = 'test-webhook-secret';
  gateway.verifyWebhook = (raw, header) => verifyAnoreWebhook(webhookSecret, raw, header);
  const token = 'example-admin-test-token-long';
  let time = Date.now();
  let buys = 0;
  let sends = 0;
  let refunds = 0;
  const buy = marketplace.buy;
  const send = marketplace.send;
  marketplace.buy = id => {
    buys++;
    if (failPurchase) throw new Error('Ambiguous timeout');
    return buy(id);
  };
  marketplace.send = (id, recipient) => { sends++; return send(id, recipient); };
  gateway.refund = (_quote, id) => {
    refunds++;
    return { id: randomUUID(), payment_id: id, status: 'succeeded' };
  };
  const server = createApi({
    database: ':memory:', gateway, marketplace, adminToken: token,
    now: () => time, workIntervalMs: 10,
    readRate: async () => ({ rate: '58.000', stale: false }),
    markupBps: 1000, deliveryFeeKopecks: 100
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  async function call(path, body, authorized = false, signed = true) {
    const raw = body === undefined ? undefined : JSON.stringify(body);
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': randomUUID(),
        ...(authorized && { Authorization: 'Bearer ' + token }),
        ...(signed && path === '/webhooks/anore' && {
          'Anore-Signature': createHmac('sha256', webhookSecret).update(raw).digest('hex')
        })
      },
      body: raw
    });
    return { status: response.status, body: await response.json() };
  }
  const { body: { items: [item] } } = await call('/checkout/listings');
  assert.equal(item.amountRubKopecks, 51140);
  const order = await call('/orders', {
    listingId: item.id, recipientTelegramId: 12345,
    expectedPriceNanoTon: item.priceNanoTon, expectedAmountRubKopecks: item.amountRubKopecks
  });
  assert.equal(order.status, 201);
  const orderId = order.body.id;
  assert.equal((await call('/orders/' + orderId + '/payment', {})).body.status, 'payment_pending');
  const adminPath = '/admin/orders/' + orderId;
  const { body: { providerPaymentId } } = await call(adminPath, undefined, true);
  const webhook = (signed = true) => call('/webhooks/anore', { event: 'payment.succeeded', id: providerPaymentId }, false, signed);
  return {
    call, webhook, adminPath, orderId, gateway, providerPaymentId,
    counts: () => ({ buys, sends, refunds }),
    advance: ms => { time += ms; },
    async waitFor(state) {
      for (let attempt = 0; attempt < 75; attempt++) {
        const order = await call('/orders/' + orderId);
        if (order.body.status === state) return order.body;
        await sleep(12);
      }
      assert.fail('Checkout did not reach ' + state);
    }
  };
}

test('checkout verifies the notification and buys and sends exactly once', async t => {
  const flow = await fixture(t);
  assert.equal((await flow.call(flow.adminPath)).status, 401);
  assert.equal((await flow.webhook(false)).status, 403);
  await flow.webhook();
  assert.deepEqual(flow.counts(), { buys: 0, sends: 0, refunds: 0 });
  flow.gateway.confirm(flow.providerPaymentId);
  await Promise.all([flow.webhook(), flow.webhook()]);
  await flow.waitFor('delivering');
  flow.advance(16_000);
  await flow.waitFor('delivered');
  assert.equal((await flow.webhook()).status, 200);
  assert.deepEqual(flow.counts(), { buys: 1, sends: 1, refunds: 0 });
  const { body } = await flow.call(flow.adminPath, undefined, true);
  assert.deepEqual(body.events.map(event => event.state), [
    'payment_starting', 'payment_pending', 'queued', 'purchasing',
    'purchased', 'sending', 'delivering', 'delivered'
  ]);
});

test('ambiguous purchase is not retried or refunded', async t => {
  const flow = await fixture(t, { failPurchase: true });
  flow.gateway.confirm(flow.providerPaymentId);
  await flow.webhook();
  assert.equal((await flow.waitFor('needs_review')).reviewReason, 'purchase_result_unknown');
  await flow.webhook();
  flow.advance(120_000);
  assert.equal((await flow.call(flow.adminPath + '/refund', {}, true)).status, 409);
  assert.deepEqual(flow.counts(), { buys: 1, sends: 0, refunds: 0 });
});

test('verified late payment can be refunded by an administrator only once', async t => {
  const flow = await fixture(t);
  flow.gateway.confirm(flow.providerPaymentId);
  flow.gateway.get(flow.providerPaymentId).captured_at = new Date(Date.now() + 320_000).toISOString();
  await flow.webhook();
  assert.equal((await flow.waitFor('needs_review')).reviewReason, 'payment_after_expiry');
  assert.equal((await flow.call(flow.adminPath + '/refund', {})).status, 401);
  assert.equal((await flow.call(flow.adminPath + '/refund', {}, true)).body.status, 'refunded');
  await flow.call(flow.adminPath + '/refund', {}, true);
  assert.deepEqual(flow.counts(), { buys: 0, sends: 0, refunds: 1 });
});
