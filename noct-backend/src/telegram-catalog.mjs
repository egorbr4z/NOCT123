import { access, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';

export function telegramConfig(env = process.env) {
  const apiId = Number(env.TELEGRAM_API_ID);
  const apiHash = env.TELEGRAM_API_HASH;
  if (!Number.isSafeInteger(apiId) || apiId < 1 || !/^[a-f0-9]{32}$/i.test(apiHash ?? '')) {
    throw new Error('Set TELEGRAM_API_ID and TELEGRAM_API_HASH from my.telegram.org');
  }
  return { apiId, apiHash, sessionFile: resolve(env.TELEGRAM_SESSION_FILE ?? 'data/telegram.session') };
}

async function newClient(config) {
  const { TelegramClient } = await import('@mtcute/node');
  return new TelegramClient({ apiId: config.apiId, apiHash: config.apiHash,
    storage: config.sessionFile, disableUpdates: true, network: { middlewares: [] } });
}

const traitFields = {
  starGiftAttributeModel: 'model', starGiftAttributeBackdrop: 'backdrop', starGiftAttributePattern: 'symbol'
};
const rarityKinds = {
  starGiftAttributeRarityUncommon: 'uncommon', starGiftAttributeRarityRare: 'rare',
  starGiftAttributeRarityEpic: 'epic', starGiftAttributeRarityLegendary: 'legendary'
};

function detailsFor(gift, publicOwners) {
  const traits = {};
  for (const attribute of gift.attributes ?? []) {
    const field = traitFields[attribute._];
    if (!field || typeof attribute.name !== 'string' || !attribute.name.trim()) continue;
    const permille = attribute.rarity?.permille ?? attribute.rarityPermille;
    traits[field] = {
      name: attribute.name,
      rarityPermille: Number.isInteger(permille) && permille >= 0 && permille <= 1000 ? permille : null,
      rarity: rarityKinds[attribute.rarity?._] ?? null
    };
  }
  const peer = gift.ownerId;
  const publicOwner = peer?._ === 'peerUser' ? publicOwners.get('user:' + peer.userId) :
    peer?._ === 'peerChannel' ? publicOwners.get('channel:' + peer.channelId) : null;
  let owner = null;
  if (typeof gift.ownerAddress === 'string' && /^[a-zA-Z0-9:_-]{12,128}$/.test(gift.ownerAddress)) {
    owner = { type: 'address', value: gift.ownerAddress };
  } else if (publicOwner) {
    owner = { type: 'username', value: publicOwner };
  } else if (typeof gift.ownerName === 'string' && gift.ownerName.trim()) {
    owner = { type: 'name', value: gift.ownerName };
  }
  return {
    owner, traits,
    issued: Number.isSafeInteger(gift.availabilityIssued) && gift.availabilityIssued >= 0 ? gift.availabilityIssued : null,
    total: Number.isSafeInteger(gift.availabilityTotal) && gift.availabilityTotal > 0 ? gift.availabilityTotal : null
  };
}

function ownersFor(page) {
  const owners = new Map();
  for (const [prefix, peers] of [['user', page.users], ['channel', page.chats]]) {
    for (const peer of peers ?? []) {
      const username = peer.username ?? peer.usernames?.find(entry => entry.active)?.username;
      if (typeof username === 'string' && /^[a-zA-Z0-9_]{3,32}$/.test(username)) {
        owners.set(prefix + ':' + peer.id, username);
      }
    }
  }
  return owners;
}

function listing(gift, owners) {
  if (gift._ !== 'starGiftUnique' || gift.burned ||
      typeof gift.slug !== 'string' || !/^[a-z0-9]+-[1-9][0-9]*$/i.test(gift.slug) ||
      typeof gift.title !== 'string' || !gift.title.trim() ||
      !Number.isSafeInteger(gift.num) || gift.num < 1) return null;
  const nanos = gift.resellAmount?.find(amount => amount._ === 'starsTonAmount')?.amount.toString();
  if (!/^[1-9][0-9]{0,20}$/.test(nanos ?? '')) return null;
  const nanoton = BigInt(nanos);
  const whole = (nanoton / 1_000_000_000n).toString();
  const fraction = nanos.padStart(10, '0').slice(-9).replace(/0+$/, '');
  const slug = gift.slug.toLowerCase();
  return {
    id: 'telegram:' + gift.slug, sourceId: slug, name: gift.title, serial: gift.num,
    priceNanoTon: nanos, priceTon: fraction ? whole + '.' + fraction : whole,
    telegramUrl: 'https://t.me/nft/' + gift.slug,
    imageUrl: 'https://nft.fragment.com/gift/' + slug + '.medium.jpg',
    details: detailsFor(gift, owners)
  };
}

export function createTelegramCatalog({ call, now = Date.now }) {
  let items;
  let loadedAt;
  let nextAttempt = -Infinity;
  let pending;
  let lastError;

  async function load() {
    try {
      const options = { floodSleepThreshold: 0, abortSignal: AbortSignal.timeout(15000) };
      const kinds = await call({ _: 'payments.getStarGifts', hash: 0 }, options);
      if (!Array.isArray(kinds.gifts)) throw new Error('Unexpected Telegram gift list');
      const collections = kinds.gifts.filter(gift => gift._ === 'starGift' && Number(gift.availabilityResale ?? 0) > 0)
        .sort((a, b) => Number(b.availabilityResale) - Number(a.availabilityResale)).slice(0, 8);
      const results = new Map();
      for (const gift of collections) {
        const page = await call({ _: 'payments.getResaleStarGifts', giftId: gift.id, offset: '', limit: 25 }, options);
        const owners = ownersFor(page);
        for (const entry of page.gifts) {
          const item = listing(entry, owners);
          if (item) results.set(item.id, item);
        }
      }
      items = [...results.values()].sort((a, b) => {
        const difference = BigInt(a.priceNanoTon) - BigInt(b.priceNanoTon);
        return difference < 0n ? -1 : difference > 0n ? 1 : 0;
      }).slice(0, 60);
      loadedAt = now();
      nextAttempt = loadedAt + 60_000;
      lastError = undefined;
      return items;
    } catch (error) {
      const floodWait = /FLOOD_WAIT_(\d+)/.exec(error.message);
      nextAttempt = now() + Math.max(30_000, floodWait ? Number(floodWait[1]) * 1000 : 0);
      lastError = error;
      throw error;
    }
  }

  return {
    source: 'Telegram',
    list() {
      if (pending) return pending;
      if (now() < nextAttempt) return lastError ? Promise.reject(lastError) : items;
      pending = load().finally(() => { pending = undefined; });
      return pending;
    },
    catalogObservedAt: () => loadedAt === undefined ? undefined : new Date(loadedAt).toISOString()
  };
}

const rpcOptions = () => ({ floodSleepThreshold: 0, abortSignal: AbortSignal.timeout(15000) });

export function createTelegramResale(call) {
  async function getGift(slug) {
    try {
      return await call({ _: 'payments.getUniqueStarGift', slug }, rpcOptions());
    } catch (error) {
      if (error.text === 'STARGIFT_SLUG_INVALID' || error.message === 'STARGIFT_SLUG_INVALID') return null;
      throw error;
    }
  }

  async function lookup(slug) {
    const page = await getGift(slug);
    const item = page?.gift && listing(page.gift, ownersFor(page));
    if (item?.id !== 'telegram:' + slug) return null;
    return { ...item, title: item.name, saleEndsAt: null, telegramSlug: page.gift.slug };
  }

  async function resolvePeer(username) {
    let response;
    try {
      response = await call({ _: 'contacts.resolveUsername', username }, rpcOptions());
    } catch (error) {
      if (['USERNAME_NOT_OCCUPIED', 'USERNAME_INVALID'].some(code =>
        error.text === code || error.message === code)) return null;
      throw error;
    }
    if (response.peer?._ !== 'peerUser') return null;
    const user = response.users.find(user => user.id === response.peer.userId);
    if (!user || user._ !== 'user' || user.bot || user.deleted || user.self || user.min ||
        !Number.isSafeInteger(user.id) || !user.accessHash) return null;
    return { _: 'inputPeerUser', userId: user.id, accessHash: user.accessHash };
  }

  async function resolveRecipient(username) {
    const peer = await resolvePeer(username);
    return peer && { username, userId: peer.userId };
  }

  async function prepare(listing, recipient) {
    const toId = await resolvePeer(recipient.username);
    if (toId?.userId !== recipient.userId) return { error: 'telegram_recipient_unavailable' };
    const invoice = { _: 'inputInvoiceStarGiftResale', slug: listing.telegramSlug, ton: true, toId };
    const form = await call({ _: 'payments.getPaymentForm', invoice }, rpcOptions());
    const prices = form.invoice?.prices;
    const amount = prices?.[0]?.amount?.toString();
    if (form._ !== 'payments.paymentFormStarGift' || !form.formId ||
        form.invoice?.currency !== 'TON' || form.invoice.test || prices?.length !== 1 ||
        !/^[1-9][0-9]*$/.test(amount ?? '')) {
      throw new Error('Unexpected Telegram resale payment form');
    }
    if (amount !== listing.priceNanoTon) return { error: 'price_changed' };
    return { invoice, formId: form.formId };
  }

  async function buyForRecipient(payment) {
    const response = await call({ _: 'payments.sendStarsForm', ...payment }, rpcOptions());
    if (response._ !== 'payments.paymentResult') return false;
    const peer = payment.invoice.toId;
    const updates = response.updates?.updates ?? [response.updates?.update];
    if (updates.some(update => {
      const { peerId, action } = update?.message ?? {};
      return peerId?._ === 'peerUser' && peerId.userId === peer.userId &&
        action?._ === 'messageActionStarGiftUnique' && !action.refunded &&
        action.gift?.slug === payment.invoice.slug;
    })) return true;
    const gift = (await getGift(payment.invoice.slug))?.gift;
    return gift?.slug === payment.invoice.slug &&
      gift.ownerId?._ === 'peerUser' && gift.ownerId.userId === peer.userId;
  }

  return { lookup, resolveRecipient, prepare, buyForRecipient };
}

export function createTelegramMarketplace(config) {
  let client;
  let connecting;
  const loginRequired = () => { throw new Error('Run npm run telegram:login to authorize a Telegram user'); };
  async function call(method, options) {
    connecting ??= (async () => {
      await access(config.sessionFile).catch(loginRequired);
      client = await newClient(config);
      const user = await client.start({
        phone: loginRequired, code: loginRequired, password: loginRequired, abortSignal: options.abortSignal
      });
      if (user.isBot) throw new Error('Telegram resale requires a user account');
      return client;
    })().catch(async error => {
      await client?.destroy();
      client = undefined;
      connecting = undefined;
      throw error;
    });
    return (await connecting).call(method, options);
  }
  const catalog = createTelegramCatalog({ call });
  return {
    ...catalog, ...createTelegramResale(call), refreshCatalog: catalog.list,
    close: async () => {
      const connected = await connecting?.catch(() => undefined);
      await connected?.destroy();
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.stdin.isTTY) throw new Error('Run Telegram login interactively in your own terminal');
  const config = telegramConfig();
  process.umask(0o077);
  await mkdir(dirname(config.sessionFile), { recursive: true, mode: 0o700 });
  const client = await newClient(config);
  async function askHidden(prompt) {
    const silent = new Writable({ write(_chunk, _encoding, done) { done(); } });
    const readline = createInterface({ input: process.stdin, output: silent, terminal: true });
    process.stdout.write(prompt);
    try { return await readline.question(''); }
    finally { readline.close(); process.stdout.write('\n'); }
  }
  try {
    const user = await client.start({
      phone: () => askHidden('Номер Telegram: '),
      code: () => askHidden('Код Telegram: '),
      password: () => askHidden('Пароль двухэтапной проверки Telegram: ')
    });
    if (user.isBot) throw new Error('Sign in as a Telegram user');
    console.log('Telegram user session saved in the configured local file.');
  } finally {
    await client.destroy();
  }
}
