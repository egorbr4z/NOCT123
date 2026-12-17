import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { createApi } from '../src/server.mjs';
import { createTelegramCatalog, createTelegramResale } from '../src/telegram-catalog.mjs';
import { catalogQuery, createCatalogIndex } from '../src/catalog-index.mjs';

const collection = { _: 'starGift', id: 11n, availabilityResale: 5n };
const gift = {
  _: 'starGiftUnique', slug: 'InstantRamen-42', title: 'Instant Ramen', num: 42,
  resaleTonOnly: true,
  ownerId: { _: 'peerUser', userId: 7n },
  availabilityIssued: 350, availabilityTotal: 500,
  attributes: [
    { _: 'starGiftAttributeModel', name: 'Caramel', rarity: { _: 'starGiftAttributeRarity', permille: 12 } },
    { _: 'starGiftAttributeBackdrop', name: 'French Blue', rarity: { _: 'starGiftAttributeRarityEpic' } },
    { _: 'starGiftAttributePattern', name: 'Hermit Shell', rarityPermille: 5 }
  ],
  resellAmount: [{ _: 'starsAmount', amount: 800n }, { _: 'starsTonAmount', amount: 8_125_000_000n }]
};

test('Telegram catalog accepts TON-only and mixed listings with a positive TON price', async () => {
  const methods = [];
  const catalog = createTelegramCatalog({
    async call(method) {
      methods.push(method);
      if (method._ === 'payments.getStarGifts') return { gifts: [
        collection, { _: 'starGift', id: 77n, availabilityResale: 0n }
      ] };
      return { nextOffset: 'telegram-page-2', users: [{ id: 7n, username: 'test_owner' }], gifts: [
        gift, { ...gift, slug: 'InstantRamen-43', num: 43, resaleTonOnly: false,
          resellAmount: [{ _: 'starsAmount', amount: 800n }] },
        { ...gift, slug: 'InstantRamen-44', num: 44, burned: true },
        { ...gift, slug: 'InstantRamen-45', num: 45, resaleTonOnly: undefined },
        { ...gift, slug: 'InstantRamen-46', num: 46, resellAmount: [] },
        { ...gift, slug: 'InstantRamen-47', num: 47, resellAmount: [{ _: 'starsTonAmount', amount: 0n }] }
      ] };
    }
  });
  const [firstCollection] = await catalog.collections();
  const { items, excludedIds, nextOffset } = await catalog.page(firstCollection, '');
  assert.equal(nextOffset, 'telegram-page-2');
  assert.deepEqual(excludedIds, [43, 44, 46, 47].map(num => 'telegram:InstantRamen-' + num));
  await catalog.page(firstCollection, nextOffset);
  assert.deepEqual(methods, [
    { _: 'payments.getStarGifts', hash: 0 },
    { _: 'payments.getResaleStarGifts', giftId: 11n, offset: '', limit: 50 },
    { _: 'payments.getResaleStarGifts', giftId: 11n, offset: 'telegram-page-2', limit: 50 }
  ]);
  assert.deepEqual(items.map(item => item.serial), [42, 45]);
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

test('upgrading preserves visible listings and restores mixed listings when observed again', async t => {
  const db = new DatabaseSync(':memory:');
  createCatalogIndex(db, {});
  db.exec(`
    ALTER TABLE telegram_catalog_items RENAME COLUMN available_in_ton TO ton_only;
    INSERT INTO telegram_catalog_items (id, slug, name_key, serial, collection, scan, payload, ton_only)
    VALUES ('telegram:InstantRamen-42', 'instantramen-42', 'instant ramen', 42, '11', 'old', '{"id":"telegram:InstantRamen-42"}', 1),
           ('telegram:InstantRamen-45', 'instantramen-45', 'instant ramen', 45, '11', 'old', '{"id":"telegram:InstantRamen-45"}', 0);
    INSERT INTO telegram_catalog_state VALUES (1, 2000, 1);
  `);
  const catalog = createTelegramCatalog({
    async call(method) {
      return { gifts: method._ === 'payments.getStarGifts' ? [collection] : [
        gift, { ...gift, slug: 'InstantRamen-45', num: 45, resaleTonOnly: undefined }
      ] };
    }
  });
  const index = createCatalogIndex(db, catalog);
  t.after(() => { index.stop(); db.close(); });
  const query = catalogQuery(new URLSearchParams());
  assert.deepEqual(index.read(query).items.map(item => item.id), ['telegram:InstantRamen-42']);
  assert.equal(index.read(query).waiting, true);
  index.start();
  for (let attempt = 0; attempt < 30 && index.read(query).waiting; attempt++) await sleep(5);
  assert.deepEqual(index.read(query).items.map(item => item.id), ['telegram:InstantRamen-42', 'telegram:InstantRamen-45']);
  assert.equal(index.read(query).waiting, false);
});

test('Telegram index serves requests during a flood wait without additional RPCs', async t => {
  let calls = 0;
  const db = new DatabaseSync(':memory:');
  const index = createCatalogIndex(db, {
    async collections() { calls++; throw new Error('FLOOD_WAIT_45'); }
  }, { pageIntervalMs: 1 });
  t.after(() => { index.stop(); db.close(); });
  index.start();
  await sleep(20);
  for (let i = 0; i !== 3; i++) {
    const result = index.read(catalogQuery(new URLSearchParams()));
    assert.deepEqual(result.items, []);
    assert.equal(result.waiting, true);
    assert.equal(result.stale, true);
    assert.equal(calls, 1);
  }
});

test('Telegram preview covers the price range and a checked sold listing disappears from the index', async t => {
  const db = new DatabaseSync(':memory:');
  const items = Array.from({ length: 12 }, (_, i) => ({
    id: `telegram:InstantRamen-${i + 1}`, sourceId: `instantramen-${i + 1}`, name: 'Instant Ramen', serial: i + 1,
    priceNanoTon: String((i + 1) * 1_000_000_000)
  })).reverse();
  const checked = [];
  const index = createCatalogIndex(db, { collections: () => [11], page: () => ({ items }) }, {
    pageIntervalMs: 5, verifyListing: async slug => { checked.push(slug); return null; }
  });
  t.after(() => { index.stop(); db.close(); });
  index.start();
  for (let attempt = 0; attempt < 30 && !index.preview().items.length; attempt++) await sleep(5);
  assert.deepEqual(index.preview().items.map(item => item.serial), [1, 3, 5, 8, 10, 12]);
  const query = catalogQuery(new URLSearchParams({ slugs: 'instantramen-1', verify: 'instantramen-1' }));
  assert.equal(index.read(query).items.length, 1);
  for (let attempt = 0; attempt < 30 && index.preview().items[0]?.serial === 1; attempt++) await sleep(5);
  assert.deepEqual(checked, ['InstantRamen-1']);
  assert.deepEqual(index.read(query).items, []);
  assert.equal(index.preview().items[0].serial, 2);
});

test('Telegram listings appear with ruble prices but checkout is disabled', async t => {
  const catalog = createTelegramCatalog({
    async call(method) { return { gifts: [method._ === 'payments.getStarGifts' ? collection : gift] }; }
  });
  const marketplace = { source: 'Telegram', catalog };
  const server = createApi({ marketplace, database: ':memory:',
    readRate: async () => ({ rate: '58.000', stale: false }) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const response = await fetch(base + '/checkout/listings');
  assert.equal(response.status, 200);
  const { source, mode, paginated, items: [item] } = await response.json();
  assert.equal(source, 'Telegram');
  assert.equal(mode, 'catalog');
  assert.equal(paginated, true);
  assert.equal(item.amountRubKopecks, 47125);
  for (const q of ['Instant Ramen', '#42', 'Instant  Ramen #42', 'instantramen-42', 'https://t.me/nft/InstantRamen-42?single']) {
    const response = await fetch(base + '/checkout/listings?' + new URLSearchParams({ q }));
    assert.deepEqual((await response.json()).items.map(gift => gift.id), [item.id], q);
  }
  const missing = await fetch(base + '/checkout/listings?' + new URLSearchParams({ q: 'Instant Ramen #43' }));
  assert.deepEqual((await missing.json()).items, []);
  const order = await fetch(base + '/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'test-telegram-order' },
    body: JSON.stringify({ listingId: item.id, recipientTelegramId: 10,
      expectedPriceNanoTon: item.priceNanoTon, expectedAmountRubKopecks: item.amountRubKopecks })
  });
  assert.equal(order.status, 503);
  assert.equal((await order.json()).error, 'checkout_unavailable');
});

test('Telegram index paginates beyond 60 gifts and persists after restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'noct-catalog-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'catalog.sqlite');
  const firstDb = new DatabaseSync(path);
  const initialTime = 5000;
  const collections = Array.from({ length: 10 }, (_, index) => BigInt(index + 1));
  const offsets = [];
  const index = createCatalogIndex(firstDb, {
    collections: async () => collections,
    async page(id, offset) {
      offsets.push([id, offset]);
      const start = Number(id) * 100 + (offset ? 7 : 0);
      return { nextOffset: offset ? null : 'next', items: Array.from({ length: 7 }, (_, position) => {
        const serial = start + position;
        return { id: 'telegram:InstantRamen-' + serial, sourceId: 'instantramen-' + serial, name: 'Instant Ramen', serial };
      }) };
    }
  }, { now: () => initialTime, pageIntervalMs: 1 });
  const first = catalogQuery(new URLSearchParams({ sort: 'serial' }));
  assert.equal(index.read(first).waiting, true);
  try {
    index.start();
    for (let attempt = 0; attempt < 100 && offsets.length < 20; attempt++) await sleep(5);
    assert.equal(offsets.length, 20);
  } finally {
    index.stop();
    firstDb.close();
  }
  const restoredDb = new DatabaseSync(path);
  try {
    const restored = createCatalogIndex(restoredDb, {}, { now: () => initialTime + 125_000 });
    const serials = [];
    let response = restored.read(first);
    for (let page = 0; page < 8; page++) {
      assert.equal(response.stale, true);
      assert.equal(response.waiting, false);
      assert.ok(response.items.length <= 24);
      serials.push(...response.items.map(item => item.serial));
      if (!response.nextCursor) break;
      response = restored.read(catalogQuery(new URLSearchParams({ sort: 'serial', cursor: response.nextCursor })));
    }
    assert.equal(serials.length, 140);
    assert.equal(new Set(serials).size, 140);
    assert.deepEqual(serials, [...serials].sort((a, b) => a - b));
    const query = catalogQuery(new URLSearchParams({ q: '#1008' }));
    assert.deepEqual(restored.read(query).items.map(item => item.serial), [1008]);
  } finally { restoredDb.close(); }
});

test('Telegram resale validates the payment form, receiver and delivery', async () => {
  let userId = 52;
  let price = 8_125_000_000n;
  let currency = 'TON';
  let hasTonPrice = true;
  let sends = 0;
  const resale = createTelegramResale(async method => {
    switch (method._) {
      case 'contacts.resolveUsername':
        return { peer: { _: 'peerUser', userId }, users: [{ _: 'user', id: userId, accessHash: 345n }] };
      case 'payments.getUniqueStarGift':
        assert.equal(method.slug, gift.slug);
        return { gift: { ...gift, resaleTonOnly: undefined,
          resellAmount: hasTonPrice ? gift.resellAmount : [gift.resellAmount[0]] } };
      case 'payments.getPaymentForm':
        assert.deepEqual(method.invoice, { _: 'inputInvoiceStarGiftResale', slug: gift.slug, ton: true,
          toId: { _: 'inputPeerUser', userId: 52, accessHash: 345n } });
        return { _: 'payments.paymentFormStarGift', formId: 4n, invoice: { currency, prices: [{ amount: price }] } };
      case 'payments.sendStarsForm':
        sends++;
        return { _: 'payments.paymentResult', updates: { updates: [{ message: {
          peerId: { _: 'peerUser', userId: 52 }, action: { _: 'messageActionStarGiftUnique', gift }
        } }] } };
      default:
        assert.fail('Unexpected Telegram method');
    }
  });
  hasTonPrice = false;
  assert.equal(await resale.lookup(gift.slug), null);
  hasTonPrice = true;
  const item = await resale.lookup(gift.slug);
  const recipient = await resale.resolveRecipient('recipient');
  userId++;
  assert.deepEqual(await resale.prepare(item, recipient), { error: 'telegram_recipient_unavailable' });
  userId--;
  price++;
  assert.deepEqual(await resale.prepare(item, recipient), { error: 'price_changed' });
  price--;
  currency = 'XTR';
  await assert.rejects(() => resale.prepare(item, recipient), /Unexpected Telegram resale payment form/);
  assert.equal(sends, 0);
  currency = 'TON';
  assert.equal(await resale.buyForRecipient(await resale.prepare(item, recipient)), true);
  assert.equal(sends, 1);
});
