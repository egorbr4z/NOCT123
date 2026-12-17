import { paymentMatches, uuid } from './providers.mjs';
import { paymentIdPattern } from './anore.mjs';

const leaseMs = 60_000;
const result = (status, error) => ({ status, body: { error } });

export function createCommerce(db, { gateway, marketplace, demo = false, now = Date.now, onListingSold }) {
  const pollMs = demo ? 1000 : 15_000;
  const telegram = marketplace.source === 'Telegram';
  const prefix = telegram ? 'telegram:' : 'portals:';
  db.exec(`
    CREATE TABLE IF NOT EXISTS checkout (
      order_id TEXT PRIMARY KEY REFERENCES gift_orders(id),
      state TEXT NOT NULL,
      provider_id TEXT UNIQUE,
      payment_url TEXT,
      withdrawal_id INTEGER,
      refund_id TEXT,
      reason TEXT,
      may_refund INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS checkout_work ON checkout(state, next_at);
    CREATE TABLE IF NOT EXISTS telegram_checkout_lots (
      listing_id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES checkout(order_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS checkout_events (
      seq INTEGER PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES gift_orders(id),
      state TEXT NOT NULL,
      reason TEXT,
      timestamp INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS checkout_events_by_order ON checkout_events(order_id, seq);
    CREATE TRIGGER IF NOT EXISTS checkout_insert_event AFTER INSERT ON checkout
    BEGIN
      INSERT INTO checkout_events(order_id,state,reason,timestamp)
      VALUES(NEW.order_id,NEW.state,NEW.reason,NEW.updated_at);
    END;
    CREATE TRIGGER IF NOT EXISTS checkout_update_event AFTER UPDATE ON checkout
    WHEN NEW.state != OLD.state
    BEGIN
      INSERT INTO checkout_events(order_id,state,reason,timestamp)
      VALUES(NEW.order_id,NEW.state,NEW.reason,NEW.updated_at);
    END;
  `);
  const select = `SELECT checkout.*, gift_orders.quote, gift_orders.request_body
    FROM checkout JOIN gift_orders ON gift_orders.id = checkout.order_id`;
  const get = db.prepare(select + ' WHERE order_id = ?');
  const quoteRow = db.prepare('SELECT quote, request_body FROM gift_orders WHERE id = ?');
  const add = db.prepare(`INSERT INTO checkout(order_id,state,next_at,updated_at)
    VALUES(?, 'payment_starting', ?, ?) ON CONFLICT(order_id) DO NOTHING`);
  const activeHold = `state IN ('queued', 'purchasing', 'purchased', 'sending', 'delivering') OR
    (state IN ('payment_starting', 'payment_pending') AND json_extract(quote, '$.expiresAt') > ?) OR
    (state = 'needs_review' AND reason IN ('purchase_result_unknown', 'purchasing_interrupted'))`;
  const claimTelegramLot = db.prepare(`INSERT INTO telegram_checkout_lots VALUES (?, ?)
    ON CONFLICT(listing_id) DO UPDATE SET order_id = excluded.order_id
    WHERE NOT EXISTS (
      SELECT 1 FROM checkout JOIN gift_orders ON gift_orders.id = checkout.order_id
      WHERE checkout.order_id = telegram_checkout_lots.order_id AND (${activeHold})
    )`);
  const readTelegramClaim = db.prepare('SELECT order_id FROM telegram_checkout_lots WHERE listing_id = ?');
  const activeTelegramClaim = db.prepare(`SELECT 1 FROM telegram_checkout_lots AS l
    JOIN checkout AS c ON c.order_id = l.order_id JOIN gift_orders AS o ON o.id = c.order_id
    WHERE l.listing_id = ? AND (${activeHold})`);
  const activePortalsHold = db.prepare(`SELECT checkout.order_id FROM checkout JOIN gift_orders ON gift_orders.id = checkout.order_id
    WHERE json_extract(quote, '$.listingId') = ? AND (${activeHold}) LIMIT 1`);
  const laterPortalsClaim = db.prepare(`SELECT 1 FROM checkout JOIN gift_orders ON gift_orders.id = checkout.order_id
    WHERE json_extract(quote, '$.listingId') = ?
      AND (SELECT min(seq) FROM checkout_events WHERE order_id = checkout.order_id) >
        (SELECT min(seq) FROM checkout_events WHERE order_id = ?) LIMIT 1`);
  const update = db.prepare(`UPDATE checkout SET state = ?,
    provider_id = coalesce(?,provider_id), payment_url = coalesce(?,payment_url),
    withdrawal_id = coalesce(?,withdrawal_id), refund_id = coalesce(?,refund_id),
    reason = ?, may_refund = ?, next_at = ?, updated_at = ?
    WHERE order_id = ? AND state = ?`);
  const due = db.prepare(select + ` WHERE next_at <= ? AND state IN
    ('payment_pending','queued','purchasing','purchased','sending','delivering','refund_starting','refund_pending')
    ORDER BY next_at, order_id LIMIT 20`);
  const issues = db.prepare(select + ` WHERE state = 'needs_review'
    OR (state = 'payment_starting' AND updated_at <= ?) ORDER BY updated_at DESC LIMIT 100`);
  const events = db.prepare('SELECT state,reason,timestamp FROM checkout_events WHERE order_id = ? ORDER BY seq');

  function transition(row, state, {
    providerId = null, url = null, withdrawalId = null, refundId = null,
    reason = null, mayRefund = false, delay = 0
  } = {}) {
    const time = now();
    return update.run(state, providerId, url, withdrawalId, refundId, reason, Number(mayRefund),
      time + delay, time, row.order_id, row.state).changes === 1;
  }

  function view(row) {
    if (!row) return null;
    return {
      ...JSON.parse(row.quote),
      status: row.state,
      payment: {
        mode: demo ? 'demo' : gateway.mode ?? 'provider',
        ...(demo && { id: row.provider_id }),
        ...(row.state === 'payment_pending' && row.payment_url && { confirmationUrl: row.payment_url })
      },
      reviewReason: row.reason
    };
  }

  function review(row, reason, mayRefund = false) {
    transition(row, 'needs_review', { reason, mayRefund });
  }

  function acceptPayment(row, payment) {
    if (!['payment_starting', 'payment_pending'].includes(row.state)) return;
    const quote = JSON.parse(row.quote);
    if (typeof payment.id !== 'string' || !paymentIdPattern.test(payment.id) || !paymentMatches(payment, quote) ||
        (row.provider_id && row.provider_id !== payment.id)) throw new Error('Payment binding mismatch');
    const providerId = payment.id;
    if (payment.status === 'succeeded' && payment.paid === true) {
      if (payment.test && !demo) {
        transition(row, 'needs_review', { providerId, reason: 'provider_test_payment' });
        return;
      }
      const captured = Date.parse(payment.captured_at ?? '');
      const paidAt = Number.isFinite(captured) ? captured : now();
      const expired = paidAt >= Date.parse(quote.expiresAt);
      transition(row, expired ? 'needs_review' : 'queued', {
        providerId, reason: expired ? 'payment_after_expiry' : null, mayRefund: expired
      });
    } else if (payment.status === 'canceled') {
      transition(row, 'payment_canceled', { providerId });
    } else if (payment.status === 'pending') {
      const url = payment.confirmation?.confirmation_url;
      transition(row, 'payment_pending', {
        providerId, url: typeof url === 'string' && url.startsWith('https://') ? url : null, delay: pollMs
      });
    } else {
      throw new Error('Unexpected payment status');
    }
  }

  function addCheckout(id, quote) {
    const time = now();
    const expiresAfter = new Date(time).toISOString();
    db.exec('BEGIN IMMEDIATE');
    let commit = false;
    try {
      const current = !telegram && activePortalsHold.get(quote.listingId, expiresAfter);
      if (current && current.order_id !== id) return -1;
      const inserted = add.run(id, time, time).changes;
      if (telegram && inserted && !claimTelegramLot.run(quote.listingId, id, expiresAfter).changes) return -1;
      commit = true;
      return inserted;
    } finally {
      db.exec(commit ? 'COMMIT' : 'ROLLBACK');
    }
  }

  async function start(id) {
    const stored = quoteRow.get(id);
    if (!stored) return result(404, 'order_not_found');
    const quote = JSON.parse(stored.quote);
    if (!quote.listingId.startsWith(prefix)) return result(409, 'listing_checkout_unavailable');
    let row = get.get(id);
    if (row && row.state !== 'payment_starting') return { status: 200, body: view(row) };
    if (now() >= Date.parse(quote.expiresAt)) return result(409, 'order_expired');
    try {
      if (!row) {
        const request = JSON.parse(stored.request_body);
        const [listing, canReceive] = await Promise.all([
          marketplace.lookup(quote.listingId.slice(prefix.length)),
          telegram ? Boolean(request.telegramRecipient) : marketplace.canReceive(request.recipient)
        ]);
        if (!canReceive) return result(409, telegram ? 'telegram_recipient_unavailable' : 'portals_recipient_unavailable');
        if (!listing) return result(409, 'listing_unavailable');
        if (listing.priceNanoTon !== quote.priceNanoTon) return result(409, 'price_changed');
        if (telegram) {
          const form = await marketplace.prepare(listing, request.telegramRecipient);
          if (form.error) return result(409, form.error);
        }
        if (now() >= Date.parse(quote.expiresAt)) return result(409, 'order_expired');
      }
      const inserted = addCheckout(id, quote);
      if (inserted < 0) return result(409, 'listing_checkout_pending');
      row = get.get(id);
      if (row.state !== 'payment_starting') return { status: 200, body: view(row) };
      if (!inserted && gateway.singleCreateAttempt) return { status: 200, body: view(row) };
      const payment = await gateway.create(quote);
      acceptPayment(row, payment);
      return { status: inserted ? 201 : 200, body: view(get.get(id)) };
    } catch (error) {
      console.warn('Payment creation:', error.message);
      return result(503, 'payment_provider_unavailable');
    }
  }

  async function webhook(body) {
    const id = body?.object?.id;
    if (typeof id !== 'string' || !paymentIdPattern.test(id)) return result(400, 'invalid_notification');
    if (!['payment.succeeded', 'payment.canceled', 'payment.failed', 'payment.expired'].includes(body.event)) {
      return { status: 200, body: { ok: true } };
    }
    try {
      const payment = await gateway.get(id);
      const row = get.get(payment.metadata?.order_id ?? '');
      if (row) {
        if (payment.id !== id) throw new Error('Payment lookup mismatch');
        acceptPayment(row, payment);
      }
      return { status: 200, body: { ok: true } };
    } catch (error) {
      console.warn('Payment notification:', error.message);
      return result(503, 'payment_verification_unavailable');
    }
  }

  async function purchase(row) {
    const quote = JSON.parse(row.quote);
    if (!quote.listingId.startsWith(prefix)) return review(row, 'marketplace_configuration_changed');
    const reassigned = telegram ? readTelegramClaim.get(quote.listingId)?.order_id !== row.order_id :
      laterPortalsClaim.get(quote.listingId, row.order_id);
    if (reassigned) {
      return review(row, 'listing_checkout_reassigned', true);
    }
    const id = quote.listingId.slice(prefix.length);
    let current;
    try {
      current = await marketplace.lookup(id);
    } catch {
      transition(row, 'queued', { delay: pollMs });
      return;
    }
    if (!current) return review(row, 'listing_unavailable', true);
    if (current.priceNanoTon !== quote.priceNanoTon) return review(row, 'listing_price_changed', true);
    let telegramForm;
    if (telegram) {
      try {
        telegramForm = await marketplace.prepare(current, JSON.parse(row.request_body).telegramRecipient);
      } catch {
        return review(row, 'telegram_form_unavailable', true);
      }
      if (telegramForm.error) return review(row, telegramForm.error, true);
    }
    if (!transition(row, 'purchasing', { delay: leaseMs })) return;
    const claimed = { ...row, state: 'purchasing' };
    try {
      if (telegram) {
        if (await marketplace.buyForRecipient(telegramForm)) {
          transition(claimed, 'delivered');
          onListingSold?.(quote.listingId);
        }
        else review(claimed, 'purchase_result_unknown');
      } else if (await marketplace.buy(id, current.priceTon)) {
        transition(claimed, 'purchased');
        onListingSold?.(quote.listingId);
      }
      else review(claimed, 'purchase_rejected', true);
    } catch {
      review(claimed, 'purchase_result_unknown');
    }
  }

  async function send(row) {
    const quote = JSON.parse(row.quote);
    const { recipient } = JSON.parse(row.request_body);
    if (!transition(row, 'sending', { delay: leaseMs })) return;
    const claimed = { ...row, state: 'sending' };
    try {
      const withdrawalId = await marketplace.send(quote.listingId.slice('portals:'.length), recipient);
      transition(claimed, 'delivering', { withdrawalId, delay: pollMs });
    } catch {
      review(claimed, 'withdrawal_result_unknown');
    }
  }

  function acceptRefund(row, refund) {
    if (!uuid.test(refund.id) || refund.payment_id !== row.provider_id ||
        (row.refund_id && row.refund_id !== refund.id)) throw new Error('Refund binding mismatch');
    if (refund.status === 'succeeded') transition(row, 'refunded', { refundId: refund.id });
    else if (refund.status === 'pending') transition(row, 'refund_pending', { refundId: refund.id, delay: pollMs });
    else review(row, 'refund_rejected');
  }

  async function refund(id) {
    if (!gateway.refund) return result(409, 'refund_requires_provider_dashboard');
    const row = get.get(id);
    if (!row) return result(404, 'order_not_found');
    if (['refund_starting', 'refund_pending', 'refunded'].includes(row.state)) return { status: 200, body: view(row) };
    if (!row.may_refund || row.state !== 'needs_review' || !row.provider_id) return result(409, 'refund_requires_reconciliation');
    if (!transition(row, 'refund_starting', { delay: leaseMs })) return result(409, 'order_changed');
    const claimed = { ...row, state: 'refund_starting' };
    try {
      acceptRefund(claimed, await gateway.refund(JSON.parse(row.quote), row.provider_id));
    } catch {
      review(claimed, 'refund_result_unknown');
    }
    return { status: 200, body: view(get.get(id)) };
  }

  let running = false;
  async function work() {
    if (running) return;
    running = true;
    try {
      for (const row of due.all(now())) {
        try {
          if (row.state === 'payment_pending') acceptPayment(row, await gateway.get(row.provider_id));
          if (row.state === 'queued') await purchase(row);
          if (['purchased', 'delivering'].includes(row.state) &&
              (telegram || !JSON.parse(row.quote).listingId.startsWith(prefix))) {
            review(row, 'marketplace_configuration_changed');
            continue;
          }
          if (row.state === 'purchased') await send(row);
          if (row.state === 'delivering') {
            const quote = JSON.parse(row.quote);
            const status = await marketplace.delivery(row.withdrawal_id, quote.listingId.slice('portals:'.length));
            if (status === 'completed') transition(row, 'delivered');
            else if (status === 'pending') transition(row, 'delivering', { delay: pollMs });
            else review(row, 'withdrawal_' + status);
          }
          if (row.state === 'refund_pending') acceptRefund(row, await gateway.getRefund(row.refund_id));
          if (['purchasing', 'sending', 'refund_starting'].includes(row.state)) review(row, row.state + '_interrupted');
        } catch (error) {
          console.warn('Checkout worker:', error.message);
          transition(row, row.state, { delay: pollMs });
        }
      }
    } finally {
      running = false;
    }
  }

  function adminView(row) {
    return {
      ...view(row),
      recipientTelegramId: JSON.parse(row.request_body).recipient,
      providerPaymentId: row.provider_id,
      withdrawalId: row.withdrawal_id,
      refundId: row.refund_id,
      mayRefund: Boolean(row.may_refund && gateway.refund),
      events: events.all(row.order_id)
    };
  }
  return {
    start, webhook, work, refund,
    holdsListing: id => Boolean((telegram ? activeTelegramClaim : activePortalsHold).get(id, new Date(now()).toISOString())),
    orderStatus: id => view(get.get(id)),
    reviewStatus(id) {
      const row = get.get(id);
      return row ? adminView(row) : null;
    },
    reviews: () => issues.all(now() - leaseMs).map(adminView)
  };
}
