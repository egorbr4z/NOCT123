import { randomUUID } from 'node:crypto';

export function createDemo() {
  const sourceId = 'c0e79a76-8f36-4f89-9de1-95693e0f77e1';
  const item = {
    id: 'portals:' + sourceId,
    sourceId,
    name: 'Instant Ramen',
    serial: 22039,
    title: 'Instant Ramen #22039',
    priceTon: '8',
    priceNanoTon: '8000000000',
    imageUrl: 'https://nft.fragment.com/gift/instantramen-22039.medium.jpg',
    saleEndsAt: null
  };
  const records = new Map();
  const ids = new Map();
  const gateway = {
    create(quote) {
      if (ids.has(quote.id)) return records.get(ids.get(quote.id));
      const id = randomUUID();
      const payment = {
        id, status: 'pending', paid: false,
        metadata: { order_id: quote.id },
        amount: { value: (quote.amountRubKopecks / 100).toFixed(2), currency: 'RUB' }
      };
      ids.set(quote.id, id);
      records.set(id, payment);
      return payment;
    },
    get: id => records.get(id),
    confirm(id) {
      const payment = records.get(id);
      if (!payment) return false;
      if (!payment.paid) {
        payment.status = 'succeeded';
        payment.paid = true;
        payment.captured_at = new Date().toISOString();
      }
      return true;
    }
  };
  const marketplace = {
    list: () => [item],
    canReceive: () => true,
    lookup: id => id === sourceId ? item : null,
    buy: id => id === sourceId,
    send: () => 1,
    delivery: () => 'completed'
  };
  return { gateway, marketplace };
}
