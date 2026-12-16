const freshFor = 120_000;
const retainFor = 900_000;
const retryAfter = 20_000;

const markets = [
  ['Bybit', 'https://api.bybit.com/v5/market/tickers?category=spot&symbol=GRAMUSDT',
    body => body.retCode === 0 && body.result?.list?.[0]?.lastPrice],
  ['OKX', 'https://www.okx.com/api/v5/market/ticker?instId=GRAM-USDT',
    body => body.code === '0' && body.data?.[0]?.last]
];

export function createRateReader({ fetcher = fetch, now = Date.now } = {}) {
  let latest;
  let inFlight;
  let nextAttempt = 0;

  async function price(endpoint, read) {
    const response = await fetcher(endpoint, { signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const value = Number(read(await response.json()));
    if (!Number.isFinite(value) || value <= 0) throw new Error('Invalid quote');
    return value;
  }

  async function refresh() {
    const [conversion, ...quotes] = await Promise.allSettled([
      price('https://api.coingecko.com/api/v3/simple/price?ids=tether&vs_currencies=rub', body => body.tether?.rub),
      ...markets.map(([, endpoint, read]) => price(endpoint, read))
    ]);
    const valid = quotes.flatMap((result, index) => result.status === 'fulfilled'
      ? [{ value: result.value, source: markets[index][0] }] : []);
    const timestamp = now();
    nextAttempt = timestamp + retryAfter;
    if (conversion.status === 'fulfilled' && valid.length > 0) {
      const average = valid.reduce((sum, quote) => sum + quote.value, 0) / valid.length;
      latest = {
        base: 'TON', currency: 'RUB',
        rate: (average * conversion.value).toFixed(3),
        sources: valid.map(quote => quote.source),
        conversionSource: 'CoinGecko',
        updatedAt: new Date(timestamp).toISOString()
      };
      nextAttempt = timestamp + freshFor;
    }
  }

  return async function readRate() {
    if (inFlight || now() >= nextAttempt) {
      inFlight ??= refresh().finally(() => { inFlight = undefined; });
      await inFlight;
    }
    if (!latest) return null;
    const age = now() - Date.parse(latest.updatedAt);
    return age <= retainFor ? { ...latest, stale: age >= freshFor } : null;
  };
}
