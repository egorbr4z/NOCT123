import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApi } from '../src/server.mjs';
import { createDemo } from '../src/demo.mjs';
import { verifyAnoreWebhook } from '../src/anore.mjs';

async function fixture(t, { failPurchase = false, telegram } = {}) {
  const { gateway, marketplace: demoMarket } = createDemo();
  const marketplace = telegram ?? demoMarket;
  gateway.mode = 'anore';
  const webhookSecret = 'test-webhook-secret';
  gateway.verifyWebhook = (raw, header) => verifyAnoreWebhook(webhookSecret, raw, header);
  const token = 'example-admin-test-token-long';
  let time = Date.now();
  let buys = 0;
  let sends = 0;
  let refunds = 0;
  if (!telegram) {
    const { buy, send } = demoMarket;
    marketplace.buy = id => {
      buys++;
      if (failPurchase) throw new Error('Ambiguous timeout');
      return buy(id);
    };
    marketplace.send = (id, recipient) => { sends++; return send(id, recipient); };
  }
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
    listingId: item.id, ...(telegram ? { recipient: '@recipient' } : { recipientTelegramId: 12345 }),
    expectedPriceNanoTon: item.priceNanoTon, expectedAmountRubKopecks: item.amountRubKopecks
  });
  assert.equal(order.status, 201);
  const orderId = order.body.id;
  assert.equal((await call('/orders/' + orderId + '/payment', {})).body.status, 'payment_pending');
  const adminPath = '/admin/orders/' + orderId;
  const { body: { providerPaymentId } } = await call(adminPath, undefined, true);
  const webhook = (signed = true) => call('/webhooks/anore', { event: 'payment.succeeded', id: providerPaymentId }, false, signed);
  return {
    call, webhook, adminPath, orderId, gateway, providerPaymentId, item,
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

test('Telegram checkout holds one lot and sends to the confirmed account only once', async t => {
  const listing = {
    id: 'telegram:InstantRamen-42', title: 'Instant Ramen', priceNanoTon: '8000000000', saleEndsAt: null
  };
  let purchases = 0;
  const flow = await fixture(t, { telegram: {
    source: 'Telegram',
    list: () => [listing],
    lookup: slug => slug === 'InstantRamen-42' ? listing : null,
    resolveRecipient: username => ({ username, userId: 12345 }),
    prepare: (_listing, peer) => {
      assert.deepEqual(peer, { username: 'recipient', userId: 12345 });
      return { userId: peer.userId };
    },
    buyForRecipient: form => {
      assert.equal(form.userId, 12345);
      purchases++;
      return true;
    }
  } });
  const order = await flow.call('/orders', { listingId: listing.id, recipient: '@recipient',
    expectedPriceNanoTon: listing.priceNanoTon, expectedAmountRubKopecks: flow.item.amountRubKopecks });
  assert.equal(order.status, 201);
  assert.deepEqual((await flow.call('/checkout/listings')).body.items, []);
  const conflict = await flow.call('/orders/' + order.body.id + '/payment', {});
  assert.deepEqual(conflict, { status: 409, body: { error: 'listing_checkout_pending' } });
  await flow.webhook();
  assert.equal(purchases, 0);
  flow.gateway.confirm(flow.providerPaymentId);
  await Promise.all([flow.webhook(), flow.webhook()]);
  const delivered = await flow.waitFor('delivered');
  assert.equal(delivered.telegramRecipient, undefined);
  assert.equal(purchases, 1);
});

test('checkout verifies the notification and buys and sends exactly once', async t => {
  const flow = await fixture(t);
  const next = await flow.call('/orders', { listingId: flow.item.id, recipientTelegramId: 45678,
    expectedPriceNanoTon: flow.item.priceNanoTon, expectedAmountRubKopecks: flow.item.amountRubKopecks });
  assert.equal(next.status, 201);
  assert.deepEqual(await flow.call('/orders/' + next.body.id + '/payment', {}),
    { status: 409, body: { error: 'listing_checkout_pending' } });
  assert.deepEqual((await flow.call('/checkout/listings')).body.items, []);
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

test('a Telegram gift sold externally after invoicing is sent to review without buying it', async t => {
  const listing = {
    id: 'telegram:InstantRamen-42', title: 'Instant Ramen', priceNanoTon: '8000000000', saleEndsAt: null
  };
  let available = true;
  const flow = await fixture(t, { telegram: {
    source: 'Telegram', list: () => [listing], lookup: () => available ? listing : null,
    resolveRecipient: username => ({ username, userId: 12345 }), prepare: () => ({}),
    buyForRecipient: () => assert.fail('A sold gift must not be purchased')
  } });
  available = false;
  flow.gateway.confirm(flow.providerPaymentId);
  await flow.webhook();
  assert.equal((await flow.waitFor('needs_review')).reviewReason, 'listing_unavailable');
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
