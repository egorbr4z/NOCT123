import { nanoTon } from './listings.mjs';

export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const rub = kopecks => `${Math.trunc(kopecks / 100)}.${String(kopecks % 100).padStart(2, '0')}`;

function client(base, authorization, fetcher) {
  return async (path, body, key) => {
    const response = await fetcher(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: authorization,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(key && { 'Idempotence-Key': key })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
      redirect: 'error'
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      const code = typeof error?.code === 'string' && /^PARTNER_[A-Z_]{1,60}$/.test(error.code)
        ? ` (${error.code})` : '';
      throw new Error(`Portals HTTP ${response.status}${code}`);
    }
    return response.json();
  };
}

export function paymentMatches(payment, quote) {
  return payment.metadata?.order_id === quote.id &&
    payment.amount?.currency === 'RUB' && payment.amount.value === rub(quote.amountRubKopecks);
}

export function createPortals({ token, fetcher = fetch, now = Date.now }) {
  const api = client('https://portal-market.com/partners', 'partners ' + token, fetcher);
  let nextCallAt = 0;
  let queue = Promise.resolve();
  let outstanding = 0;
  function request(path, body) {
    if (outstanding >= 8) return Promise.reject(new Error('Portals request queue is full'));
    outstanding++;
    const result = queue.then(async () => {
      const delay = nextCallAt - now();
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
      nextCallAt = now() + 1050;
      return api(path, body);
    }).finally(() => { outstanding--; });
    queue = result.catch(() => {});
    return result;
  }
  function normalize(item) {
    if (!uuid.test(item.id) || item.status !== 'listed' || item.is_owned ||
        item.ton_address || item.import_source === 'onchain') return null;
    if (item.unlocks_at && !(Date.parse(item.unlocks_at) <= now())) return null;
    const priceNanoTon = typeof item.price === 'string' && nanoTon(item.price);
    if (!priceNanoTon || typeof item.name !== 'string' || !item.name.trim() ||
        !Number.isSafeInteger(item.external_collection_number) || item.external_collection_number < 1) return null;
    return {
      id: 'portals:' + item.id,
      sourceId: item.id,
      name: item.name,
      serial: item.external_collection_number,
      title: `${item.name} #${item.external_collection_number}`,
      priceTon: item.price,
      priceNanoTon,
      imageUrl: typeof item.photo_url === 'string' && item.photo_url.startsWith('https://') ? item.photo_url : null,
      telegramUrl: typeof item.tg_id === 'string' && /^[a-z0-9]+-[1-9][0-9]*$/i.test(item.tg_id)
        ? `https://t.me/nft/${item.tg_id}` : null,
      saleEndsAt: null
    };
  }
  async function search(params) {
    const query = new URLSearchParams({ status: 'listed', mint_status: 'not_minted', is_owned: 'false', ...params });
    const body = await request('/nfts/search?' + query);
    if (!Array.isArray(body.results)) throw new Error('Invalid Portals search response');
    return body.results.map(normalize).filter(Boolean);
  }
  let catalog;
  let catalogUntil = 0;
  let observedAt;
  let loadingCatalog;
  let invalidatedWhileLoading;
  return {
    list() {
      if (catalog && now() < catalogUntil) return catalog;
      if (!loadingCatalog) {
        invalidatedWhileLoading = new Set();
        loadingCatalog = search({ limit: '60', sort_by: 'price asc' }).then(items => {
          catalog = items.filter(item => !invalidatedWhileLoading.has(item.id));
          const time = now();
          catalogUntil = time + 30_000;
          observedAt = new Date(time).toISOString();
          return catalog;
        }).finally(() => { loadingCatalog = undefined; invalidatedWhileLoading = undefined; });
      }
      return loadingCatalog;
    },
    invalidateListing(id) {
      invalidatedWhileLoading?.add(id);
      if (catalog) catalog = catalog.filter(item => item.id !== id);
    },
    catalogObservedAt: () => observedAt,
    async canReceive(id) {
      return (await request('/users/' + id)).exists === true;
    },
    async lookup(id) {
      return (await search({ ids: id, limit: '1' })).find(item => item.sourceId === id) ?? null;
    },
    async buy(id, priceTon) {
      const result = await request('/nfts', { nft_details: [{ id, price: priceTon }] });
      const purchase = result.purchase_results?.find(item => item.id === id);
      if (purchase?.status === 'success') return true;
      if (purchase?.status === 'failed' || result.invalid_nfts?.some(item => item.id === id) ||
          result.updated_nfts?.some(item => item.id === id)) return false;
      throw new Error('Unknown purchase result');
    },
    async send(id, recipient) {
      const result = await request('/nfts/withdraw', { gift_ids: [id], recipient_id: recipient, unsafe_transfer: false });
      if (result.withdrawals_ids?.length !== 1 || !Number.isSafeInteger(result.withdrawals_ids[0])) {
        throw new Error('Unknown withdrawal result');
      }
      return result.withdrawals_ids[0];
    },
    async delivery(id, giftId) {
      const result = await request('/nfts/withdrawals/statuses?ids=' + id);
      const status = result.statuses?.find(item => item.id === id && item.nft_id === giftId);
      return status?.status ?? 'unknown';
    }
  };
}
