import { randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { gifts } from './catalog.mjs';
import { convertToKopecks, createListingsReader, readFragmentListing } from './listings.mjs';
import { createOrders } from './orders.mjs';
import { createPayments } from './payments.mjs';
import { createRateReader } from './rates.mjs';
import { createCommerce } from './commerce.mjs';
import { createPortals, uuid } from './providers.mjs';
import { createAnore } from './anore.mjs';
import { createDemo } from './demo.mjs';
import { createTelegramMarketplace, telegramConfig } from './telegram-catalog.mjs';
import { catalogQuery, createCatalogIndex, previewOffsets } from './catalog-index.mjs';
import { createTelegramAccounts } from './telegram-login.mjs';
import { createTelegramBot, telegramBotConfig } from './telegram-bot.mjs';

class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function json(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(JSON.stringify(body));
}

async function readJson(request, verify) {
  const contentType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new HttpError(415, 'expected_json');
  const buffer = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) throw new HttpError(413, 'body_too_large');
    buffer.push(chunk);
  }
  const raw = Buffer.concat(buffer);
  if (verify && !verify(raw)) throw new HttpError(403, 'invalid_signature');
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
}

function handle(value, pattern, error) {
  const name = typeof value === 'string' ? value.trim().replace(/^@/, '').toLowerCase() : '';
  if (!pattern.test(name)) throw new HttpError(422, error);
  return name;
}

export function createApi({
  database = resolve('data/noct.sqlite'),
  readRate = createRateReader(),
  readListings = createListingsReader(),
  readListing = readFragmentListing,
  now = Date.now,
  simulatePayments = false,
  gateway,
  marketplace,
  demo = false,
  adminToken,
  frontendOrigin,
  markupBps = 0,
  deliveryFeeKopecks = 0,
  workIntervalMs = 1000,
  frontendFile,
  telegramBot,
  botFetch = fetch
} = {}) {
  if (database !== ':memory:') mkdirSync(dirname(database), { recursive: true });
  const db = new DatabaseSync(database);
  const catalogIndex = marketplace?.catalog && createCatalogIndex(db, marketplace.catalog, {
    now, verifyListing: marketplace.lookup && (slug => marketplace.lookup(slug))
  });
  function invalidateListing(id) {
    catalogIndex?.invalidate(id);
    marketplace?.invalidateListing?.(id);
  }
  const checkoutMarketplace = marketplace?.lookup ? {
    ...marketplace,
    async lookup(slug) {
      const listing = await marketplace.lookup(slug);
      if (!listing) invalidateListing(`${marketplace.source === 'Telegram' ? 'telegram' : 'portals'}:${slug}`);
      return listing;
    }
  } : marketplace;
  db.exec(`
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS username_requests (
      id TEXT PRIMARY KEY,
      desired_name TEXT NOT NULL,
      telegram_contact TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (desired_name, telegram_contact)
    ) STRICT;
  `);
  const save = db.prepare(`
    INSERT INTO username_requests VALUES (?, ?, ?, ?)
    ON CONFLICT (desired_name, telegram_contact) DO NOTHING
  `);
  const accounts = telegramBot && createTelegramAccounts(db, { now });
  const protectedStoreCatalog = Boolean(accounts || (frontendFile && !demo && !simulatePayments));
  const bot = telegramBot && createTelegramBot(telegramBot, { accounts, fetcher: botFetch });
  const find = db.prepare(`
    SELECT id, desired_name AS username, created_at AS createdAt
    FROM username_requests WHERE desired_name = ? AND telegram_contact = ?
  `);
  const priceRub = (nanos, rate) => {
    const mills = BigInt(rate.replace('.', ''));
    const divisor = 100_000_000_000_000n;
    const price = (BigInt(nanos) * mills * BigInt(10_000 + markupBps) + divisor / 2n) / divisor +
      BigInt(deliveryFeeKopecks);
    if (price > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Price too large');
    return Number(price);
  };
  const lookupOrder = id => commerce?.orderStatus(id) ?? payments.orderStatus(id);
  const placeOrder = createOrders(db, { readListing, readRate, marketplace: checkoutMarketplace, now, lookupOrder, priceRub });
  const payments = createPayments(db, { readListing, now });
  const commerce = gateway && marketplace && createCommerce(db, {
    gateway, marketplace: checkoutMarketplace, demo, now, onListingSold: invalidateListing
  });
  const usernameRequests = db.prepare(`SELECT id, desired_name AS username, telegram_contact AS telegramContact,
    created_at AS createdAt FROM username_requests ORDER BY created_at DESC LIMIT 100`);
  const adminHeader = adminToken && Buffer.from('Bearer ' + adminToken);
  function isAdmin(request) {
    if (!adminHeader) return false;
    const value = Buffer.from(request.headers.authorization ?? '');
    return value.length === adminHeader.length && timingSafeEqual(value, adminHeader);
  }

  async function fragmentCatalog() {
    const [catalog, rate] = await Promise.all([readListings(), readRate()]);
    if (!catalog) throw new HttpError(503, 'marketplace_unavailable');
    if (!rate || rate.stale) throw new HttpError(503, 'rate_unavailable');
    return {
      source: 'Fragment', observedAt: catalog.observedAt, rate,
      items: catalog.items.map(item => ({
        ...item,
        estimatedPriceRubKopecks: convertToKopecks(item.priceNanoTon, rate.rate)
      }))
    };
  }

  async function checkoutCatalog(params, preview = false) {
    let query;
    if (catalogIndex && !preview) {
      try { query = catalogQuery(params); }
      catch { throw new HttpError(422, 'invalid_catalog_query'); }
    }
    const [catalog, rate] = await Promise.all([
      Promise.resolve().then(async () => {
        if (catalogIndex) return preview ? catalogIndex.preview() : catalogIndex.read(query);
        return { items: await marketplace.list(), observedAt: marketplace.catalogObservedAt?.() };
      }).catch(error => {
        console.warn('Marketplace catalog:', error.message);
        return null;
      }),
      readRate()
    ]);
    if (!catalog) throw new HttpError(503, 'marketplace_unavailable');
    if (!rate || rate.stale) throw new HttpError(503, 'rate_unavailable');
    return {
      source: marketplace.source ?? 'Portals', mode: demo ? 'demo' : commerce ? 'live' : 'catalog',
      rate, observedAt: catalogIndex ? catalog.observedAt : catalog.observedAt ?? new Date(now()).toISOString(),
      ...(catalogIndex && !preview && { paginated: true, nextCursor: catalog.nextCursor, waiting: catalog.waiting }),
      ...(catalog.stale && { stale: true }),
      items: catalog.items.filter(item => !commerce?.holdsListing(item.id))
        .map(item => ({ ...item, amountRubKopecks: priceRub(item.priceNanoTon, rate.rate) }))
    };
  }

  function publicPreview(catalog) {
    const price = item => item.amountRubKopecks ?? item.estimatedPriceRubKopecks;
    const sorted = catalog.items.filter(item => Number.isSafeInteger(price(item)) && price(item) > 0)
      .sort((a, b) => price(a) - price(b));
    return {
      source: catalog.source, observedAt: catalog.observedAt, stale: Boolean(catalog.stale),
      exactPreview: ['demo', 'live'].includes(catalog.mode),
      items: previewOffsets(sorted.length).map(offset => sorted[offset])
    };
  }
  let activeWork;
  const timer = commerce && setInterval(() => {
    if (activeWork) return;
    activeWork = commerce.work().catch(error => console.error('Checkout worker:', error.message))
      .finally(() => { activeWork = undefined; });
  }, workIntervalMs);
  timer?.unref?.();

  const server = createServer({ requestTimeout: 15_000 }, async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      const path = url.pathname;
      if (frontendFile && ['/', '/account', '/account/'].includes(path) && ['GET', 'HEAD'].includes(request.method)) {
        const html = await readFile(frontendFile);
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        }).end(request.method === 'HEAD' ? undefined : html);
        return;
      }
      const privateRoute = path === '/api/v1/account' || path.startsWith('/api/v1/account/') || path.startsWith('/api/v1/auth/') ||
        (protectedStoreCatalog && ['/api/v1/listings', '/api/v1/checkout/listings'].includes(path));
      if (frontendOrigin && request.headers.origin === frontendOrigin && !path.includes('/admin/') && !privateRoute) {
        response.setHeader('Access-Control-Allow-Origin', frontendOrigin);
        response.setHeader('Vary', 'Origin');
        if (request.method === 'OPTIONS') {
          response.writeHead(204, {
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Idempotency-Key'
          }).end();
          return;
        }
      }
      const routes = {
        '/health': 'GET',
        '/api/v1/gifts': 'GET',
        '/api/v1/listings': 'GET',
        '/api/v1/orders': 'POST',
        '/api/v1/rates/ton-rub': 'GET',
        '/api/v1/username-requests': 'POST',
        '/api/v1/account': 'GET',
        '/api/v1/account/catalog': 'GET',
        '/api/v1/catalog/preview': 'GET',
        ...(accounts && {
          '/api/v1/auth/telegram': 'POST',
          '/api/v1/auth/telegram/complete': 'POST',
          '/api/v1/auth/logout': 'POST'
        }),
        ...(marketplace && { '/api/v1/checkout/listings': 'GET' }),
        ...(commerce && { '/api/v1/admin/reviews': 'GET' }),
        ...(commerce && gateway.mode === 'anore' && { '/api/v1/webhooks/anore': 'POST' }),
        ...(demo && { '/api/v1/demo/confirm': 'POST' }),
        '/api/v1/admin/username-requests': 'GET'
      };
      const giftDetail = path.match(/^\/api\/v1\/gifts\/([a-z0-9-]+)$/);
      const orderDetail = path.match(/^\/api\/v1\/orders\/([a-f0-9-]{36})$/);
      const adminDetail = commerce && path.match(/^\/api\/v1\/admin\/orders\/([a-f0-9-]{36})$/);
      const checkoutStart = commerce && path.match(/^\/api\/v1\/orders\/([a-f0-9-]{36})\/payment$/);
      const refund = commerce && !demo && path.match(/^\/api\/v1\/admin\/orders\/([a-f0-9-]{36})\/refund$/);
      const paymentStart = simulatePayments && path.match(/^\/api\/v1\/test\/orders\/([a-f0-9-]{36})\/payment$/);
      const paymentConfirm = simulatePayments && path.match(/^\/api\/v1\/test\/payments\/([a-f0-9-]{36})\/confirm$/);
      const method = giftDetail || orderDetail || adminDetail ? 'GET' :
        paymentStart || paymentConfirm || checkoutStart || refund ? 'POST' : Object.hasOwn(routes, path) && routes[path];
      if (!method) throw new HttpError(404, 'not_found');
      if (request.method !== method) {
        response.setHeader('Allow', method);
        throw new HttpError(405, 'method_not_allowed');
      }
      if (path.startsWith('/api/v1/admin/') && !isAdmin(request)) throw new HttpError(401, 'admin_required');

      if (path === '/health') return json(response, 200, { status: 'ok' });
      if (path === '/api/v1/account') {
        const account = accounts?.current(request.headers.cookie) ?? null;
        return json(response, 200, {
          enabled: Boolean(accounts), account, ...(account && { balanceRubKopecks: accounts.balance(account.id) }),
          ...(demo && !accounts && { demoAccess: true })
        });
      }
      if (path === '/api/v1/catalog/preview') {
        const catalog = marketplace ? await checkoutCatalog(url.searchParams, true) : await fragmentCatalog();
        return json(response, 200, publicPreview(catalog));
      }
      if (path === '/api/v1/account/catalog') {
        if (!(demo && !accounts) && !accounts?.current(request.headers.cookie)) throw new HttpError(401, 'account_required');
        return json(response, 200, marketplace ? await checkoutCatalog(url.searchParams) : await fragmentCatalog());
      }
      if (protectedStoreCatalog && ['/api/v1/listings', '/api/v1/checkout/listings'].includes(path) && !accounts?.current(request.headers.cookie)) {
        throw new HttpError(401, 'account_required');
      }
      if (path.startsWith('/api/v1/auth/') && request.headers.origin !== telegramBot.origin) {
        throw new HttpError(403, 'invalid_origin');
      }
      if (path === '/api/v1/auth/telegram') {
        const username = await bot.username().catch(() => null);
        if (!username) throw new HttpError(503, 'telegram_bot_unavailable');
        const login = accounts.start(request.headers.cookie);
        response.setHeader('Set-Cookie', login.cookie);
        return json(response, 201, { url: `https://t.me/${username}?start=login_${login.link}`,
          code: login.code, expiresAt: login.expiresAt });
      }
      if (path === '/api/v1/auth/telegram/complete') {
        const { cookies, ...result } = accounts.finish(request.headers.cookie);
        if (cookies) response.setHeader('Set-Cookie', cookies);
        if (result.account) result.balanceRubKopecks = accounts.balance(result.account.id);
        return json(response, 200, result);
      }
      if (path === '/api/v1/auth/logout') {
        response.setHeader('Set-Cookie', accounts.signOut(request.headers.cookie));
        return json(response, 200, { account: null });
      }
      if (path === '/api/v1/admin/username-requests') return json(response, 200, { items: usernameRequests.all() });
      if (path === '/api/v1/admin/reviews') return json(response, 200, { items: commerce.reviews() });
      if (adminDetail) {
        const order = commerce.reviewStatus(adminDetail[1]);
        if (!order) throw new HttpError(404, 'order_not_found');
        return json(response, 200, order);
      }
      if (orderDetail) {
        const order = lookupOrder(orderDetail[1]);
        if (!order) throw new HttpError(404, 'order_not_found');
        return json(response, 200, order);
      }
      if (path === '/api/v1/gifts') {
        const category = url.searchParams.get('category');
        const query = (url.searchParams.get('q') ?? '').trim().toLowerCase().replace(/^#/, '');
        const items = gifts.filter(gift => (!category || gift.category === category) &&
          `${gift.name} ${gift.serial}`.toLowerCase().includes(query));
        return json(response, 200, { items });
      }
      if (giftDetail) {
        const item = gifts.find(gift => gift.slug === giftDetail[1]);
        if (!item) throw new HttpError(404, 'gift_not_found');
        return json(response, 200, item);
      }
      if (path === '/api/v1/rates/ton-rub') {
        const rate = await readRate();
        if (!rate) throw new HttpError(503, 'rate_unavailable');
        return json(response, 200, rate);
      }
      if (path === '/api/v1/listings') {
        return json(response, 200, await fragmentCatalog());
      }
      if (path === '/api/v1/checkout/listings') {
        return json(response, 200, await checkoutCatalog(url.searchParams));
      }

      const isAnore = path === '/api/v1/webhooks/anore';
      const body = await readJson(request, isAnore ? raw => gateway.verifyWebhook(raw, request.headers['anore-signature']) : undefined);
      if (checkoutStart || refund || isAnore || path === '/api/v1/demo/confirm') {
        let result;
        if (checkoutStart) result = await commerce.start(checkoutStart[1]);
        else if (refund) result = await commerce.refund(refund[1]);
        else if (path === '/api/v1/demo/confirm') {
          if (typeof body?.paymentId !== 'string' || !gateway.confirm(body.paymentId)) throw new HttpError(404, 'payment_not_found');
          result = await commerce.webhook({ event: 'payment.succeeded', object: { id: body.paymentId } });
        } else result = await commerce.webhook({ event: body?.event, object: { id: body?.id } });
        return json(response, result.status, result.body);
      }
      if (paymentStart || paymentConfirm) {
        const result = paymentStart ? payments.start(paymentStart[1]) : await payments.confirm(paymentConfirm[1], body);
        return json(response, result.status, result.body);
      }
      if (path === '/api/v1/orders') {
        const key = request.headers['idempotency-key'] ?? '';
        if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) throw new HttpError(400, 'invalid_idempotency_key');
        const [source, slug, extra] = typeof body?.listingId === 'string' ? body.listingId.split(':') : [];
        const validFragment = source === 'fragment' && /^[a-z0-9]{1,80}-[1-9][0-9]{0,15}$/.test(slug ?? '');
        const validPortals = source === 'portals' && uuid.test(slug ?? '');
        const validTelegram = source === 'telegram' && /^[a-z0-9]{1,80}-[1-9][0-9]{0,15}$/i.test(slug ?? '');
        if (extra !== undefined || !validFragment && !validPortals && !validTelegram) throw new HttpError(422, 'invalid_listing_id');
        if ((validPortals || validTelegram) &&
            (!commerce || validTelegram !== (marketplace.source === 'Telegram'))) {
          throw new HttpError(503, 'checkout_unavailable');
        }
        if (typeof body.expectedPriceNanoTon !== 'string' || !/^[1-9][0-9]{0,24}$/.test(body.expectedPriceNanoTon) ||
            !Number.isSafeInteger(body.expectedAmountRubKopecks) || body.expectedAmountRubKopecks < 1) {
          throw new HttpError(422, 'invalid_expected_price');
        }
        const recipient = validPortals ? body.recipientTelegramId :
          handle(body.recipient, /^[a-z][a-z0-9_]{2,31}$/, 'invalid_recipient');
        if (validPortals && (!Number.isSafeInteger(recipient) || recipient < 1)) throw new HttpError(422, 'invalid_recipient');
        const result = await placeOrder({
          key, source, slug, recipient,
          expectedPriceNanoTon: body.expectedPriceNanoTon,
          expectedAmountRubKopecks: body.expectedAmountRubKopecks
        });
        return json(response, result.status, result.body);
      }
      const username = handle(body?.username, /^[a-z][a-z0-9_]{2,31}$/, 'invalid_username');
      const contact = handle(body?.telegramContact, /^[a-z][a-z0-9_]{2,31}$/, 'invalid_telegram_contact');
      const result = save.run(randomUUID(), username, contact, new Date().toISOString());
      return json(response, result.changes ? 201 : 200, find.get(username, contact));
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof HttpError) {
        if (error.status === 413) response.setHeader('Connection', 'close');
        return json(response, error.status, { error: error.message });
      }
      console.error(error);
      return json(response, 500, { error: 'internal_error' });
    }
  });
  if (catalogIndex) server.once('listening', () => catalogIndex.start());
  if (bot) server.once('listening', () => bot.start());
  server.on('close', () => {
    catalogIndex?.stop();
    void bot?.stop();
    if (timer) clearInterval(timer);
    if (activeWork) activeWork.finally(() => db.close());
    else db.close();
    marketplace?.close?.().catch(error => console.error('Marketplace shutdown:', error.message));
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT ?? 3000);
  const simulatePayments = process.env.NOCT_TEST_PAYMENTS === '1';
  const demo = process.env.NOCT_CHECKOUT_DEMO === '1';
  const { ANORE_SHOP_ID: shopIdText, ANORE_API_KEY: apiKey, ANORE_WEBHOOK_SECRET: webhookSecret,
    ANORE_REQUEST_SECRET: requestSecret, ANORE_RETURN_URL: returnUrl, ANORE_CALLBACK_URL: callbackUrl,
    PORTALS_API_KEY: token, NOCT_ADMIN_TOKEN: adminToken, NOCT_FRONTEND_ORIGIN: frontendOrigin } = process.env;
  const telegram = process.env.NOCT_CATALOG_SOURCE === 'telegram';
  const telegramCheckout = process.env.NOCT_TELEGRAM_CHECKOUT === '1';
  if (telegramCheckout && !telegram) throw new Error('Telegram checkout requires NOCT_CATALOG_SOURCE=telegram');
  const live = telegram ? telegramCheckout : [shopIdText, apiKey, webhookSecret, returnUrl, callbackUrl, requestSecret].some(Boolean);
  const catalogOnly = Boolean(token && !live && !telegram);
  const shopId = Number(shopIdText);
  if ([demo, simulatePayments, live || telegram || catalogOnly].filter(Boolean).length > 1) throw new Error('Choose one checkout mode');
  if (live && (!Number.isSafeInteger(shopId) || shopId < 1 || !apiKey || !webhookSecret ||
      !returnUrl?.startsWith('https://') || !callbackUrl?.startsWith('https://') ||
      (!telegram && !token) || !adminToken || adminToken.length < 24)) {
    throw new Error('Live checkout needs provider credentials, an HTTPS return URL and a strong admin token');
  }
  const markupBps = Number(process.env.NOCT_MARKUP_BPS ?? 0);
  const deliveryFeeKopecks = Number(process.env.NOCT_DELIVERY_FEE_KOPECKS ?? 0);
  if (!Number.isSafeInteger(markupBps) || markupBps < 0 || markupBps > 100_000 ||
      !Number.isSafeInteger(deliveryFeeKopecks) || deliveryFeeKopecks < 0) throw new Error('Invalid pricing settings');
  const providers = demo ? { ...createDemo(), readRate: async () => ({ rate: '58.000', stale: false, mode: 'demo' }) } : {
    ...(live && { gateway: createAnore({ apiKey, shopId, webhookSecret, requestSecret, returnUrl, callbackUrl }) }),
    ...(telegram ? { marketplace: createTelegramMarketplace(telegramConfig()) } :
      (live || catalogOnly) && { marketplace: createPortals({ token }) })
  };
  const database = process.env.DATABASE_PATH ?? (demo ? resolve('data/noct-demo.sqlite') :
    simulatePayments ? resolve('data/noct-simulation.sqlite') : live && !telegram ? resolve('data/noct-anore.sqlite') : undefined);
  const server = createApi({
    database, simulatePayments, demo, adminToken, frontendOrigin, markupBps, deliveryFeeKopecks,
    telegramBot: telegramBotConfig(),
    frontendFile: new URL('../../NOCT.html', import.meta.url), ...providers
  });
  server.listen(port, '127.0.0.1', () => console.log(`NOCT API: http://127.0.0.1:${server.address().port}`));
}
