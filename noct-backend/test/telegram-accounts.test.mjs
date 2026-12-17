import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { createApi } from '../src/server.mjs';
import { createTelegramBot, registerTelegramBot, telegramBotConfig } from '../src/telegram-bot.mjs';

const origin = 'https://noct.example:2053';
const botToken = '123456789:' + 'A'.repeat(35);
const config = telegramBotConfig({ NOCT_PUBLIC_ORIGIN: origin, TELEGRAM_BOT_TOKEN: botToken });
const user = { id: 39412, first_name: 'Покупатель', username: 'old_name', is_bot: false };
const ok = result => Response.json({ ok: true, result });
const asCookie = (response, name) => response.headers.getSetCookie().find(value => value.startsWith(name + '='))?.split(';')[0];

function botFixture() {
  const calls = [];
  const inbox = [];
  const replies = new Map();
  let updateId = 50;
  let notify;
  function receive(command, from = user, chat = { type: 'private', id: from.id }) {
    const id = updateId++;
    inbox.push({ update_id: id, message: { text: command, from, chat } });
    notify?.();
    return id;
  }
  async function fetcher(url, options) {
    const method = new URL(url).pathname.split('/').at(-1);
    const body = JSON.parse(options.body);
    calls.push({ method, body });
    if (method === 'getMe') return ok({ id: 123456789, is_bot: true, username: 'ExampleNoctBot' });
    if (method === 'getWebhookInfo') return ok({ url: 'https://noct.example/api/v1/webhooks/telegram-bot' });
    if (method === 'getUpdates') {
      if (!inbox.length) await new Promise((resolve, reject) => {
        function settle() {
          options.signal.removeEventListener('abort', abort);
          notify = undefined;
          resolve();
        }
        function abort() {
          notify = undefined;
          reject(options.signal.reason);
        }
        notify = settle;
        if (options.signal.aborted) abort();
        else options.signal.addEventListener('abort', abort, { once: true });
      });
      const updates = inbox.splice(0, 1);
      if (updates.length) replies.set(updates[0].update_id, null);
      return ok(updates);
    }
    if (method === 'sendMessage') replies.set([...replies.keys()].at(-1), body);
    return ok(true);
  }
  async function reply(command, from, chat) {
    const id = receive(command, from, chat);
    for (let attempt = 0; attempt < 100; attempt++) {
      if (replies.has(id) && calls.some(call => call.method === 'getUpdates' && call.body.offset === id + 1)) {
        return replies.get(id);
      }
      await sleep(10);
    }
    assert.fail('Bot did not process update ' + id);
  }
  return { calls, fetcher, reply };
}

async function listen(options) {
  const server = createApi(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  return {
    call(path, options) { return fetch(base + path, { redirect: 'manual', ...options }); },
    close() { return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  };
}

test('polling login on port 2053 binds the browser and Telegram sender, expires codes, and keeps the same account', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'noct-account-'));
  let api;
  t.after(async () => {
    await api?.close();
    await rm(directory, { recursive: true, force: true });
  });
  let time = Date.now();
  let fixture = botFixture();
  const listings = Array.from({ length: 12 }, (_, index) => ({
    id: 'fragment:gift-' + (index + 1), slug: 'gift-' + (index + 1), priceNanoTon: String((index + 1) * 1_000_000_000)
  })).reverse();
  const options = { database: join(directory, 'store.sqlite'), telegramBot: config, now: () => time,
    readListings: async () => ({ items: listings }), readRate: async () => ({ rate: '100.000' }) };
  api = await listen({ ...options, botFetch: fixture.fetcher });
  const post = (path, cookie, requestOrigin = origin) => api.call(path, {
    method: 'POST', headers: { Origin: requestOrigin, Cookie: cookie ?? '' }
  });
  const begin = async () => {
    const response = await post('/auth/telegram');
    assert.equal(response.status, 201);
    assert.match(response.headers.get('set-cookie'), /Path=\/; Max-Age=300; Secure; HttpOnly; SameSite=Lax/);
    const login = await response.json();
    const url = new URL(login.url);
    assert.equal(url.origin + url.pathname, 'https://t.me/ExampleNoctBot');
    assert.match(url.searchParams.get('start'), /^login_[A-Za-z0-9_-]{43}$/);
    return { ...login, command: '/start ' + url.searchParams.get('start'), cookie: asCookie(response, '__Host-noct_login') };
  };
  const readAccount = async cookie => (await (await api.call('/account', { headers: { Cookie: cookie ?? '' } })).json()).account;
  const status = async cookie => (await (await post('/auth/telegram/complete', cookie)).json()).status;
  assert.equal((await post('/auth/telegram', null, 'https://elsewhere.example')).status, 403);
  assert.equal(await readAccount(), null);
  assert.equal((await api.call('/account/catalog')).status, 401);
  assert.equal((await api.call('/listings')).status, 401);
  const preview = await (await api.call('/catalog/preview')).json();
  assert.deepEqual(preview.items.map(item => item.estimatedPriceRubKopecks), [10000, 30000, 50000, 80000, 100000, 120000]);
  const flow = await begin();
  assert.equal(await status(), 'expired');
  assert.equal(await status(flow.cookie), 'pending');
  await fixture.reply(flow.command, user, { type: 'group', id: -20 });
  assert.match((await fixture.reply(flow.code)).text, /запрос|истёк/i);
  assert.match((await fixture.reply(flow.command)).text, /Отправь код/);
  const anotherUser = { ...user, id: 81731 };
  assert.match((await fixture.reply(flow.command, anotherUser)).text, /истекла|использована/);
  await fixture.reply(flow.code, anotherUser);
  assert.equal(await status(flow.cookie), 'pending');
  assert.match((await fixture.reply(flow.code.toLowerCase())).text, /Вход подтверждён/);
  assert.equal(await status(), 'expired');
  const signedIn = await post('/auth/telegram/complete', flow.cookie);
  const cookie = asCookie(signedIn, '__Host-noct_session');
  const { status: result, account, balanceRubKopecks } = await signedIn.json();
  assert.equal(result, 'signed_in');
  assert.equal(balanceRubKopecks, 0);
  assert.deepEqual(account, { id: account.id, telegramId: String(user.id), name: user.first_name, username: 'old_name' });
  assert.equal(await status(flow.cookie), 'expired');
  assert.deepEqual(await readAccount(cookie), account);
  const full = await api.call('/account/catalog', { headers: { Cookie: cookie } });
  assert.equal(full.status, 200);
  assert.equal((await full.json()).items.length, 12);
  assert.deepEqual(fixture.calls.find(call => call.method === 'deleteWebhook').body, { drop_pending_updates: false });

  await api.close();
  api = null;
  fixture = botFixture();
  api = await listen({ ...options, botFetch: fixture.fetcher });
  assert.deepEqual(await readAccount(cookie), account);
  assert.equal((await post('/auth/logout', cookie, 'https://elsewhere.example')).status, 403);
  assert.deepEqual(await readAccount(cookie), account);
  const loggedOut = await post('/auth/logout', cookie);
  assert.match(loggedOut.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal(await readAccount(cookie), null);
  assert.equal((await api.call('/account/catalog', { headers: { Cookie: cookie } })).status, 401);

  const blocked = await begin();
  await fixture.reply(blocked.command);
  const wrongCode = (blocked.code[0] === 'A' ? 'B' : 'A') + blocked.code.slice(1);
  for (let attempt = 0; attempt < 5; attempt++) await fixture.reply(wrongCode);
  await fixture.reply(blocked.code);
  assert.equal(await status(blocked.cookie), 'expired');

  const expired = await begin();
  await fixture.reply(expired.command);
  time += 5 * 60_000;
  await fixture.reply(expired.code);
  assert.equal(await status(expired.cookie), 'expired');

  const second = await begin();
  const renamed = { ...user, first_name: 'Новое имя', username: 'new_name' };
  await fixture.reply(second.command, renamed);
  await fixture.reply(second.code, renamed);
  const updated = await post('/auth/telegram/complete', second.cookie);
  assert.deepEqual(await readAccount(asCookie(updated, '__Host-noct_session')),
    { ...account, name: 'Новое имя', username: 'new_name' });
  const start = await fixture.reply('/start');
  assert.deepEqual(start.reply_markup.inline_keyboard.map(([button]) => button.url), [origin + '/#gifts', origin + '/account']);
  assert.equal(await fixture.reply('/start', user, { type: 'group', id: -20 }), null);
});

test('optional bot setup registers the command menu only', async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    const method = new URL(url).pathname.split('/').at(-1);
    calls.push({ method, body: JSON.parse(options.body) });
    return ok(method === 'getMe' ? { id: 123456789, is_bot: true, username: 'ExampleNoctBot' } : true);
  };
  assert.equal(await registerTelegramBot({ token: botToken }, fetcher), 'ExampleNoctBot');
  assert.deepEqual(calls.map(call => call.method), ['getMe', 'setMyCommands']);
  assert.deepEqual(calls[1].body.commands.map(command => command.command), ['start', 'account', 'help']);
});

test('sign-in does not offer a link while a different service owns the bot webhook', async () => {
  let webhook = 'https://other.example/bot';
  const methods = [];
  const bot = createTelegramBot(config, { fetcher: async url => {
    const method = new URL(url).pathname.split('/').at(-1);
    methods.push(method);
    return ok(method === 'getWebhookInfo' ? { url: webhook } : { is_bot: true, username: 'ExampleNoctBot' });
  } });

  await assert.rejects(bot.username(), { code: 409 });
  assert.deepEqual(methods, ['getWebhookInfo']);
  webhook = '';
  assert.equal(await bot.username(), 'ExampleNoctBot');
  assert.deepEqual(methods, ['getWebhookInfo', 'getWebhookInfo', 'getMe']);
});
