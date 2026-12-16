import { randomUUID } from 'node:crypto';

const orderView = `
  SELECT gift_orders.quote, test_payments.id AS paymentId, test_payments.status,
         test_payments.confirmed_at AS confirmedAt, test_payments.review_reason AS reviewReason
  FROM gift_orders LEFT JOIN test_payments ON test_payments.order_id = gift_orders.id
`;

export function createPayments(db, { readListing, now }) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS test_payments (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL UNIQUE REFERENCES gift_orders(id),
      status TEXT NOT NULL CHECK (status IN ('payment_pending', 'paid', 'needs_review')),
      confirmed_at TEXT,
      review_reason TEXT
    ) STRICT;
  `);
  const byOrder = db.prepare(`${orderView} WHERE gift_orders.id = ?`);
  const byPayment = db.prepare(`${orderView} WHERE test_payments.id = ?`);
  const insert = db.prepare(`
    INSERT INTO test_payments (id, order_id, status) VALUES (?, ?, 'payment_pending')
    ON CONFLICT (order_id) DO NOTHING
  `);
  const complete = db.prepare(`
    UPDATE test_payments SET status = ?, confirmed_at = ?, review_reason = ?
    WHERE id = ? AND status = 'payment_pending'
  `);

  function orderStatus(id) {
    const row = byOrder.get(id);
    if (!row) return null;
    const quote = JSON.parse(row.quote);
    const expired = now() >= Date.parse(quote.expiresAt);
    const status = row.confirmedAt ? row.status : expired ? 'expired' : row.status ?? 'quoted';
    const payment = row.paymentId ? {
      id: row.paymentId,
      mode: 'simulation',
      status: row.status,
      confirmedAt: row.confirmedAt,
      reviewReason: row.reviewReason
    } : null;
    return { ...quote, status, payment };
  }

  function start(id) {
    const order = orderStatus(id);
    if (!order) return { status: 404, body: { error: 'order_not_found' } };
    if (order.payment) return { status: 200, body: order };
    if (order.status === 'expired') return { status: 409, body: { error: 'order_expired' } };
    const result = insert.run(randomUUID(), id);
    return { status: result.changes ? 201 : 200, body: orderStatus(id) };
  }

  async function reviewReason(quote, receivedAt) {
    if (receivedAt >= Date.parse(quote.expiresAt)) return 'payment_after_expiry';
    const slug = quote.listingId.slice('fragment:'.length);
    try {
      const listing = await readListing(slug);
      if (!listing || (listing.saleEndsAt !== null && listing.saleEndsAt <= now())) return 'listing_unavailable';
      if (listing.priceNanoTon !== quote.priceNanoTon) return 'listing_price_changed';
      return null;
    } catch (error) {
      console.warn('Cannot verify gift after simulated payment:', error.message);
      return 'marketplace_unavailable';
    }
  }

  async function confirm(id, body) {
    const row = byPayment.get(id);
    if (!row) return { status: 404, body: { error: 'payment_not_found' } };
    const quote = JSON.parse(row.quote);
    if (body?.amountRubKopecks !== quote.amountRubKopecks || body.currency !== quote.currency) {
      return { status: 409, body: { error: 'payment_amount_mismatch' } };
    }
    if (row.confirmedAt) return { status: 200, body: orderStatus(quote.id) };

    const receivedAt = now();
    const reason = await reviewReason(quote, receivedAt);
    complete.run(reason ? 'needs_review' : 'paid', new Date(receivedAt).toISOString(), reason, id);
    return { status: 200, body: orderStatus(quote.id) };
  }

  return { orderStatus, start, confirm };
}
