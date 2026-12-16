import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac } from 'node:crypto';
import { createPortals, paymentMatches } from '../src/providers.mjs';
import { createAnore } from '../src/anore.mjs';

test('Anore sends the documented amount and order identifier and verifies signed raw requests', async () => {
  const calls = [];
  const gateway = createAnore({
    shopId: 7, apiKey: 'example', webhookSecret: 'wh-example', returnUrl: 'https://shop.example/?from=pay',
    callbackUrl: 'https://shop.example/api/v1/webhooks/anore',
    fetcher: async (url, options) => {
      calls.push({ url, ...options });
      return Response.json({ success: true, id: 'payment-42', orderId: '258215e7-9fcc-4430-bc9f-b8272ffe4c24',
        amount: 470.63, currency: 'rub', status: 'new', paymentUrl: 'https://anore.cc/pay/payment-42' });
    }
  });
  const quote = { id: '258215e7-9fcc-4430-bc9f-b8272ffe4c24', amountRubKopecks: 47063 };
  const normalized = await gateway.create(quote);
  const payment = JSON.parse(calls[0].body);
  assert.equal(payment.amount, 470.63);
  assert.equal(payment.currency, 'rub');
  assert.equal(payment.orderId, quote.id);
  assert.equal(paymentMatches(normalized, quote), true);
  assert.equal(new URL(payment.successurl).searchParams.get('orderId'), quote.id);
  assert.equal(calls[0].headers.Authorization, 'Bearer example');
  const raw = Buffer.from('{"id":"payment-42","event":"payment.succeeded"}');
  const signature = createHmac('sha256', 'wh-example').update(raw).digest('hex');
  assert.equal(gateway.verifyWebhook(raw, signature), true);
  assert.equal(gateway.verifyWebhook(Buffer.concat([raw, Buffer.from(' ')]), signature), false);
});

test('Portals preserves expected price and binds status to the requested gift', async () => {
  const id = 'c0e79a76-8f36-4f89-9de1-95693e0f77e1';
  const calls = [];
  let time = 0;
  const marketplace = createPortals({
    token: 'example', now: () => { time += 2000; return time; },
    fetcher: async (url, options) => {
      calls.push({ url, ...options });
      if (url.includes('/search?')) return Response.json({ results: [
        { id, status: 'listed', price: '8.125', name: 'Ramen', external_collection_number: 1, tg_id: 'InstantRamen-1' },
        { id, status: 'listed', price: '9', name: 'Ramen', external_collection_number: 2, ton_address: 'onchain' },
        { id, status: 'listed', price: '9', name: 'Ramen', external_collection_number: 3, import_source: 'onchain' },
        { id, status: 'unlisted', price: '8.125', name: 'Ramen', external_collection_number: 4 },
        { id, status: 'listed', price: '8.125', name: 'Ramen', external_collection_number: 5, unlocks_at: '2099-01-01T00:00:00Z' }
      ] });
      if (url.endsWith('/nfts')) return Response.json({ purchase_results: [{ id, status: 'success' }] });
      if (url.endsWith('/withdraw')) return Response.json({ withdrawals_ids: [42] });
      return Response.json({ statuses: [
        { id: 42, nft_id: 'another-id', status: 'completed' },
        { id: 42, nft_id: id, status: 'pending' }
      ] });
    }
  });
  const [item, extra] = await marketplace.list();
  assert.equal(extra, undefined);
  assert.equal(item.priceNanoTon, '8125000000');
  assert.equal(item.telegramUrl, 'https://t.me/nft/InstantRamen-1');
  const search = new URL(calls[0].url);
  assert.equal(search.searchParams.get('mint_status'), 'not_minted');
  assert.equal(search.searchParams.get('status'), 'listed');
  assert.equal(await marketplace.buy(id, item.priceTon), true);
  const withdrawalId = await marketplace.send(id, 12345);
  assert.equal(withdrawalId, 42);
  assert.equal(await marketplace.delivery(withdrawalId, id), 'pending');
  assert.deepEqual(JSON.parse(calls[1].body), { nft_details: [{ id, price: '8.125' }] });
  assert.deepEqual(JSON.parse(calls[2].body), { gift_ids: [id], recipient_id: 12345, unsafe_transfer: false });
});
