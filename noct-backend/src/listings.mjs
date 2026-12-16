import { load } from 'cheerio';

const sourceUrl = 'https://fragment.com/gifts?filter=sale&sort=price_asc';
const cacheMs = 30_000;
const failedRetryMs = 15_000;
const nanosPerTon = 1_000_000_000n;
const priceDivisor = 10_000_000_000n;

export function nanoTon(price) {
  const amount = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,9}))?$/.exec(price);
  if (!amount) return null;
  const whole = BigInt(amount[1].replaceAll(',', ''));
  const fraction = BigInt((amount[2] ?? '').padEnd(9, '0'));
  const nanos = whole * nanosPerTon + fraction;
  return nanos > 0n ? nanos.toString() : null;
}

export function parseFragmentPage(html) {
  const $ = load(html);
  const grid = $('.tm-catalog-grid');
  if (grid.length !== 1) throw new Error('Fragment listing grid missing');

  const items = new Map();
  let saleCards = 0;
  for (const card of grid.find('a.tm-grid-item')) {
    const row = $(card);
    if (row.find('.tm-grid-item-status.tm-status-avail').text().trim() !== 'For sale') continue;
    saleCards++;
    const match = row.attr('href')?.match(/^\/gift\/([a-z0-9]+-([1-9][0-9]*))(?:\?|$)/);
    const name = row.find('.item-name').text().trim();
    const price = row.find('.tm-grid-item-value.icon-ton').text().trim();
    const nanos = nanoTon(price);
    if (!match || !name || !nanos) continue;

    const [, slug, serialText] = match;
    const serial = Number(serialText);
    if (!Number.isSafeInteger(serial)) continue;
    items.set(slug, {
      id: `fragment:${slug}`,
      slug,
      serial,
      name,
      priceTon: price.replaceAll(',', ''),
      priceNanoTon: nanos,
      marketUrl: `https://fragment.com/gift/${slug}`,
      imageUrl: `https://nft.fragment.com/gift/${slug}.medium.jpg`
    });
  }
  if (saleCards === 0 || !items.size) throw new Error('No readable Fragment listings');
  return [...items.values()];
}

export async function readFragmentListing(slug, { fetcher = fetch } = {}) {
  if (!/^[a-z0-9]{1,80}-[1-9][0-9]{0,15}$/.test(slug)) throw new Error('Invalid gift slug');
  const response = await fetcher(`https://fragment.com/gift/${slug}`, {
    signal: AbortSignal.timeout(6000),
    redirect: 'error',
    headers: { 'Cache-Control': 'no-cache' }
  });
  if (response.status === 404 || response.status === 410) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const $ = load(await response.text());
  const title = $('.tm-section-header-title').first().text().trim();
  if (!title.endsWith(` #${slug.split('-').at(-1)}`)) throw new Error('Fragment gift title mismatch');
  const status = $('.tm-section-header-status').first().text().trim();
  if (!status || status === 'For sale' && !$('.js-buy-now-btn').length) {
    throw new Error('Fragment gift sale status missing');
  }
  if (status !== 'For sale') return null;
  const amount = nanoTon($('.js-buy-now-btn').attr('data-bid-amount') ?? '');
  const displayed = nanoTon($('.tm-section-bid-info .table-cell-value.icon-ton').text().trim());
  if (!amount || amount !== displayed) throw new Error('Fragment sale price mismatch');
  const deadline = $('.tm-countdown-timer').attr('datetime');
  const saleEndsAt = deadline ? Date.parse(deadline) : null;
  if (deadline && !Number.isFinite(saleEndsAt)) throw new Error('Invalid Fragment sale deadline');
  return { title, priceNanoTon: amount, saleEndsAt };
}

export function convertToKopecks(nanos, rate) {
  const mills = BigInt(rate.replace('.', ''));
  const kopecks = (BigInt(nanos) * mills + priceDivisor / 2n) / priceDivisor;
  if (kopecks > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Price too large');
  return Number(kopecks);
}

export function createListingsReader({ fetcher = fetch, now = Date.now } = {}) {
  let cached;
  let retryAt = 0;
  let inFlight;
  async function refresh() {
    try {
      const response = await fetcher(sourceUrl, { signal: AbortSignal.timeout(6000), redirect: 'error' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      cached = { items: parseFragmentPage(await response.text()), observedAt: new Date(now()).toISOString() };
      retryAt = now() + cacheMs;
    } catch (error) {
      console.warn('Fragment listings unavailable:', error.message);
      cached = null;
      retryAt = now() + failedRetryMs;
    }
    return cached;
  }
  return function readListings() {
    if (inFlight) return inFlight;
    if (now() < retryAt) return cached;
    inFlight = refresh().finally(() => { inFlight = undefined; });
    return inFlight;
  };
}
