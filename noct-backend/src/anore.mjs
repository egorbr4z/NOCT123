import { createHmac, timingSafeEqual } from 'node:crypto';

const signature = (secret, body) => createHmac('sha256', secret).update(body).digest('hex');
export const paymentIdPattern = /^[A-Za-z0-9_-]{1,128}$/;

export function verifyAnoreWebhook(secret, body, header) {
  const supplied = typeof header === 'string' ? header.trim().toLowerCase() : '';
  return /^[a-f0-9]{64}$/.test(supplied) &&
    timingSafeEqual(Buffer.from(signature(secret, body)), Buffer.from(supplied));
}

function normalize(payment) {
  if (payment?.success === false || typeof payment?.id !== 'string' || !paymentIdPattern.test(payment.id)) {
    throw new Error('Invalid Anore payment response');
  }
  const status = payment.status === 'paid' && payment.paid === true ? 'succeeded' :
    ['canceled', 'cancelled', 'expired', 'failed'].includes(payment.status) && !payment.paid ? 'canceled' : 'pending';
  return {
    id: payment.id,
    status,
    paid: payment.paid === true,
    test: payment.test === true,
    captured_at: payment.paidAt,
    metadata: { order_id: payment.orderId },
    amount: {
      value: typeof payment.amount === 'number' && Number.isFinite(payment.amount) &&
        Number(payment.amount.toFixed(2)) === payment.amount ? payment.amount.toFixed(2) : null,
      currency: typeof payment.currency === 'string' ? payment.currency.toUpperCase() : null
    },
    confirmation: { confirmation_url: payment.paymentUrl }
  };
}

export function createAnore({ apiKey, shopId, webhookSecret, requestSecret, returnUrl, callbackUrl, fetcher = fetch }) {
  async function request(path, payload) {
    const body = payload === undefined ? undefined : JSON.stringify(payload);
    const response = await fetcher('https://api.anore.cc/api/v1' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(body !== undefined && requestSecret && { 'X-ZPay-Signature': signature(requestSecret, body) })
      },
      body,
      signal: AbortSignal.timeout(8000),
      redirect: 'error'
    });
    if (!response.ok) throw new Error(`Anore HTTP ${response.status}`);
    return normalize(await response.json());
  }
  return {
    mode: 'anore',
    singleCreateAttempt: true,
    verifyWebhook: (raw, header) => verifyAnoreWebhook(webhookSecret, raw, header),
    create(quote) {
      const returnTo = new URL(returnUrl);
      returnTo.searchParams.set('orderId', quote.id);
      return request('/payments', {
        amount: quote.amountRubKopecks / 100,
        currency: 'rub',
        methods: ['sbp', 'card'],
        shopId,
        description: `Подарок NOCT ${quote.id}`,
        orderId: quote.id,
        getbackurl: returnTo.href,
        successurl: returnTo.href,
        failurl: returnTo.href,
        callbackUrl,
        user_identity: { type: 'external_id', value: quote.id }
      });
    },
    get: id => request('/payments/' + encodeURIComponent(id))
  };
}
