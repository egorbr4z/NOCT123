import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApi } from '../src/server.mjs';
import { createDemo } from '../src/demo.mjs';

test('Portals catalog works with read access and exposes no payment route', async t => {
  const { marketplace } = createDemo();
  const observedAt = '2026-12-16T00:00:00.000Z';
  const server = createApi({
    database: ':memory:',
    marketplace: { list: marketplace.list, catalogObservedAt: () => observedAt },
    readRate: async () => ({ rate: '58.000', stale: false })
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const catalog = await fetch(base + '/checkout/listings');
  assert.equal(catalog.status, 200);
  const result = await catalog.json();
  assert.equal(result.mode, 'catalog');
  assert.equal(result.source, 'Portals');
  assert.equal(result.observedAt, observedAt);
  const [item] = result.items;
  assert.equal(item.amountRubKopecks, 46400);
  const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() };
  const order = await fetch(base + '/orders', {
    method: 'POST', headers, body: JSON.stringify({
      listingId: item.id, recipientTelegramId: 12345,
      expectedPriceNanoTon: item.priceNanoTon, expectedAmountRubKopecks: item.amountRubKopecks
    })
  });
  assert.equal(order.status, 503);
  assert.equal((await order.json()).error, 'checkout_unavailable');
  const payment = await fetch(base + '/orders/' + randomUUID() + '/payment', { method: 'POST', headers, body: '{}' });
  assert.equal(payment.status, 404);
});
