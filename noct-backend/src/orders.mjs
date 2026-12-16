import { randomUUID } from 'node:crypto';
import { convertToKopecks } from './listings.mjs';

const holdMs = 5 * 60_000;

export function createOrders(db, { readListing, marketplace, readRate, now = Date.now, lookupOrder, priceRub = convertToKopecks }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS gift_orders (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_body TEXT NOT NULL,
      quote TEXT NOT NULL
    ) STRICT;
  `);
  const get = db.prepare('SELECT id, request_body FROM gift_orders WHERE idempotency_key = ?');
  const insert = db.prepare(`
    INSERT INTO gift_orders (id, idempotency_key, request_body, quote) VALUES (?, ?, ?, ?)
    ON CONFLICT (idempotency_key) DO NOTHING
  `);

  function existing(row, requestBody) {
    if (row.request_body !== requestBody) return { status: 409, body: { error: 'idempotency_conflict' } };
    return { status: 200, body: lookupOrder(row.id) };
  }

  return async function place({ key, source = 'fragment', slug, recipient, expectedPriceNanoTon, expectedAmountRubKopecks }) {
    const requestBody = JSON.stringify({ slug, recipient, expectedPriceNanoTon, expectedAmountRubKopecks });
    const prior = get.get(key);
    if (prior) return existing(prior, requestBody);

    const [listingResult, rate] = await Promise.all([
      Promise.resolve().then(() => source === 'portals' ? marketplace.lookup(slug) : readListing(slug)).then(listing => ({ listing })).catch(error => {
        console.warn('Gift unavailable:', error.message);
        return { unavailable: true };
      }),
      readRate()
    ]);
    const concurrent = get.get(key);
    if (concurrent) return existing(concurrent, requestBody);
    if (listingResult.unavailable) return { status: 503, body: { error: 'marketplace_unavailable' } };
    const { listing } = listingResult;
    const checkedAt = now();
    if (!listing || (listing.saleEndsAt !== null && listing.saleEndsAt <= checkedAt)) {
      return { status: 409, body: { error: 'listing_unavailable' } };
    }
    if (!rate || rate.stale) return { status: 503, body: { error: 'rate_unavailable' } };

    const amountRubKopecks = source === 'portals'
      ? priceRub(listing.priceNanoTon, rate.rate) : convertToKopecks(listing.priceNanoTon, rate.rate);
    if (amountRubKopecks < 1) return { status: 409, body: { error: 'invalid_listing_amount' } };
    if (expectedPriceNanoTon !== listing.priceNanoTon || expectedAmountRubKopecks !== amountRubKopecks) {
      return { status: 409, body: {
        error: 'price_changed', priceNanoTon: listing.priceNanoTon, amountRubKopecks, rate
      } };
    }

    const quote = {
      id: randomUUID(),
      listingId: `${source}:${slug}`,
      title: listing.title,
      priceNanoTon: listing.priceNanoTon,
      amountRubKopecks,
      currency: 'RUB',
      rate,
      createdAt: new Date(checkedAt).toISOString(),
      expiresAt: new Date(Math.min(checkedAt + holdMs, listing.saleEndsAt ?? Infinity)).toISOString()
    };
    const saved = insert.run(quote.id, key, requestBody, JSON.stringify(quote));
    if (!saved.changes) return existing(get.get(key), requestBody);
    return { status: 201, body: lookupOrder(quote.id) };
  };
}
