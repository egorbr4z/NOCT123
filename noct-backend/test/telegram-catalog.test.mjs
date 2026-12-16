import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApi } from '../src/server.mjs';
import { createTelegramCatalog } from '../src/telegram-catalog.mjs';

const collection = { _: 'starGift', id: 11n, availabilityResale: 5n };
const gift = {
  _: 'starGiftUnique', slug: 'InstantRamen-42', title: 'Instant Ramen', num: 42,
  ownerId: { _: 'peerUser', userId: 7n },
  availabilityIssued: 350, availabilityTotal: 500,
  attributes: [
    { _: 'starGiftAttributeModel', name: 'Caramel', rarity: { _: 'starGiftAttributeRarity', permille: 12 } },
    { _: 'starGiftAttributeBackdrop', name: 'French Blue', rarity: { _: 'starGiftAttributeRarityEpic' } },
    { _: 'starGiftAttributePattern', name: 'Hermit Shell', rarityPermille: 5 }
  ],
  resellAmount: [{ _: 'starsAmount', amount: 800n }, { _: 'starsTonAmount', amount: 8_125_000_000n }]
};

test('Telegram catalog keeps TON listings, caches the result and enforces a single fetch', async () => {
  const methods = [];
  const catalog = createTelegramCatalog({
    now: () => 0,
    async call(method) {
      methods.push(method);
      if (method._ === 'payments.getStarGifts') return { gifts: [
        collection, { _: 'starGift', id: 77n, availabilityResale: 0n }
      ] };
      return { users: [{ id: 7n, username: 'test_owner' }], gifts: [
        gift, { ...gift, slug: 'InstantRamen-43', num: 43, resellAmount: [{ _: 'starsAmount', amount: 800n }] },
        { ...gift, slug: 'InstantRamen-44', num: 44, burned: true }
      ] };
    }
  });
  const [items, repeated] = await Promise.all([catalog.list(), catalog.list()]);
  assert.equal(items, repeated);
  assert.equal(await catalog.list(), items);
  assert.deepEqual(methods, [
    { _: 'payments.getStarGifts', hash: 0 },
    { _: 'payments.getResaleStarGifts', giftId: 11n, offset: '', limit: 25 }
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].priceNanoTon, '8125000000');
  assert.equal(items[0].priceTon, '8.125');
  assert.equal(items[0].telegramUrl, 'https://t.me/nft/InstantRamen-42');
  assert.deepEqual(items[0].details, {
    owner: { type: 'username', value: 'test_owner' },
    traits: {
      model: { name: 'Caramel', rarityPermille: 12, rarity: null },
      backdrop: { name: 'French Blue', rarityPermille: null, rarity: 'epic' },
      symbol: { name: 'Hermit Shell', rarityPermille: 5, rarity: null }
    },
    issued: 350, total: 500
  });
});

test('Telegram search honors a flood wait without repeating calls', async () => {
  let time = 0;
  let calls = 0;
  const catalog = createTelegramCatalog({
    now: () => time,
    async call() { calls++; throw new Error('FLOOD_WAIT_45'); }
  });
  await assert.rejects(() => catalog.list(), /FLOOD_WAIT/);
  time = 44_999;
  await assert.rejects(() => catalog.list(), /FLOOD_WAIT/);
  assert.equal(calls, 1);
  time++;
  await assert.rejects(() => catalog.list(), /FLOOD_WAIT/);
  assert.equal(calls, 2);
});

test('Telegram listings appear with ruble prices but checkout is disabled', async t => {
  const marketplace = createTelegramCatalog({
    async call(method) { return { gifts: [method._ === 'payments.getStarGifts' ? collection : gift] }; }
  });
  const server = createApi({ marketplace, database: ':memory:',
    readRate: async () => ({ rate: '58.000', stale: false }) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const response = await fetch(base + '/checkout/listings');
  assert.equal(response.status, 200);
  const { source, mode, items: [item] } = await response.json();
  assert.equal(source, 'Telegram');
  assert.equal(mode, 'catalog');
  assert.equal(item.amountRubKopecks, 47125);
  const order = await fetch(base + '/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'test-telegram-order' },
    body: JSON.stringify({ listingId: item.id, recipientTelegramId: 10,
      expectedPriceNanoTon: item.priceNanoTon, expectedAmountRubKopecks: item.amountRubKopecks })
  });
  assert.equal(order.status, 503);
  assert.equal((await order.json()).error, 'checkout_unavailable');
});
