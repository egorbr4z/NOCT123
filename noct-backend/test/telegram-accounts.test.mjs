import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApi } from '../src/server.mjs';
import { createTelegramBot, registerTelegramBot, telegramBotConfig } from '../src/telegram-bot.mjs';

const origin = 'https://noct.example';
const clientId = '123456789';
const login = { origin, clientId, clientSecret: 'fixture-secret' };
const botToken = clientId + ':' + 'A'.repeat(35);
const issuer = 'https://oauth.telegram.org';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'fixture-key', alg: 'RS256', use: 'sig' };
const asCookie = (response, name) => response.headers.getSetCookie().find(value => value.startsWith(name + '='))?.split(';')[0];

function token(claims) {
  const encode = object => Buffer.from(JSON.stringify(object)).toString('base64url');
  const payload = encode({ kid: jwk.kid, alg: 'RS256' }) + '.' + encode(claims);
  return payload + '.' + sign('RSA-SHA256', Buffer.from(payload), privateKey).toString('base64url');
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

test('Telegram login binds the browser and PKCE, validates the ID token and keeps one account across re-logins', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'noct-account-'));
  let api;
  t.after(async () => {
    await api?.close();
    await rm(directory, { recursive: true, force: true });
  });
  const time = Date.now();
  const claims = {
    iss: issuer, aud: clientId, sub: 'oidc-subject', iat: Math.floor(time / 1000), exp: Math.floor(time / 1000) + 3600,
    id: '471234567890', name: 'Покупатель', preferred_username: 'old_name'
  };
  let returnedToken = token(claims);
  let expectedChallenge;
  let exchanges = 0;
  const options = {
    database: join(directory, 'store.sqlite'), telegramLogin: login, now: () => time,
    async loginFetch(url, options) {
      if (url === issuer + '/.well-known/jwks.json') return Response.json({ keys: [jwk] });
      exchanges++;
      assert.equal(url, issuer + '/token');
      assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from(clientId + ':' + login.clientSecret).toString('base64'));
      assert.equal(options.body.get('redirect_uri'), origin + '/api/v1/auth/telegram/callback');
      assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'), expectedChallenge);
      return Response.json({ id_token: returnedToken, access_token: 'unused-access-token' });
    }
  };
  api = await listen(options);
  const begin = async () => {
    const response = await api.call('/auth/telegram');
    assert.equal(response.status, 303);
    const url = new URL(response.headers.get('location'));
    assert.equal(url.origin + url.pathname, issuer + '/auth');
    assert.equal(url.searchParams.get('scope'), 'openid profile');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    expectedChallenge = url.searchParams.get('code_challenge');
    assert.match(response.headers.get('set-cookie'), /Path=\/; Max-Age=600; Secure; HttpOnly; SameSite=Lax/);
    return {
      cookie: asCookie(response, '__Host-noct_login'),
      path: '/auth/telegram/callback?' + new URLSearchParams({ state: url.searchParams.get('state'), code: 'code' })
    };
  };
  const readAccount = async cookie => (await (await api.call('/account', { headers: { Cookie: cookie ?? '' } })).json()).account;
  assert.equal(await readAccount(), null);
  const flow = await begin();
  const otherBrowser = await api.call(flow.path);
  assert.equal(otherBrowser.headers.get('location'), '/?account=login-error');
  assert.equal(exchanges, 0);
  const signedIn = await api.call(flow.path, { headers: { Cookie: flow.cookie } });
  assert.equal(signedIn.headers.get('location'), '/?account=connected');
  assert.equal(exchanges, 1);
  const cookie = asCookie(signedIn, '__Host-noct_session');
  const account = await readAccount(cookie);
  assert.deepEqual(account, { id: account.id, telegramId: claims.id, name: claims.name, username: 'old_name' });
  assert.equal((await api.call(flow.path, { headers: { Cookie: flow.cookie } })).headers.get('location'), '/?account=login-error');
  assert.equal(exchanges, 1);

  await api.close();
  api = null;
  api = await listen(options);
  assert.deepEqual(await readAccount(cookie), account);
  const crossOrigin = await api.call('/auth/logout', { method: 'POST', headers: { Cookie: cookie, Origin: 'https://elsewhere.example' } });
  assert.equal(crossOrigin.status, 403);
  assert.deepEqual(await readAccount(cookie), account);
  const loggedOut = await api.call('/auth/logout', { method: 'POST', headers: { Cookie: cookie, Origin: origin } });
  assert.equal(loggedOut.status, 200);
  assert.match(loggedOut.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal(await readAccount(cookie), null);

  for (const badToken of [
    token({ ...claims, aud: 'wrong-audience' }),
    token({ ...claims, exp: claims.iat - 1 }),
    returnedToken.replace(/\.[\w-]+$/, '.bad-signature')
  ]) {
    const attempted = await begin();
    returnedToken = badToken;
    const rejected = await api.call(attempted.path, { headers: { Cookie: attempted.cookie } });
    assert.equal(rejected.headers.get('location'), '/?account=login-error');
    assert.equal(asCookie(rejected, '__Host-noct_session'), undefined);
  }
  const second = await begin();
  returnedToken = token({ ...claims, name: 'Новое имя', preferred_username: 'new_name' });
  const updated = await api.call(second.path, { headers: { Cookie: second.cookie } });
  const renewed = await readAccount(asCookie(updated, '__Host-noct_session'));
  assert.deepEqual(renewed, { ...account, name: 'Новое имя', username: 'new_name' });
});

test('Telegram bot polls on port 2053, keeps its pending updates and answers private commands', { timeout: 5000 }, async t => {
  const configuredOrigin = origin + ':2053';
  const config = telegramBotConfig({
    NOCT_PUBLIC_ORIGIN: configuredOrigin,
    TELEGRAM_BOT_TOKEN: botToken, TELEGRAM_LOGIN_CLIENT_ID: clientId
  });
  const calls = [];
  let polls = 0;
  const { promise: polledAgain, resolve: confirmPoll } = Promise.withResolvers();
  const bot = createTelegramBot(config, async (url, options) => {
    const method = new URL(url).pathname.split('/').at(-1);
    calls.push({ method, body: JSON.parse(options.body) });
    if (method === 'getWebhookInfo') {
      return Response.json({ ok: true, result: { url: origin + '/api/v1/webhooks/telegram-bot' } });
    }
    if (method === 'getUpdates') {
      if (polls++ > 0) {
        confirmPoll();
        return new Promise((_, reject) => {
          options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
        });
      }
      const message = { text: '/start', chat: { id: 39412, type: 'private' }, from: { id: 39412, is_bot: false } };
      return Response.json({ ok: true, result: [
        { update_id: 50, message },
        { update_id: 51, message: { ...message, chat: { id: -20, type: 'group' } } }
      ] });
    }
    return Response.json({ ok: true, result: true });
  });
  t.after(() => bot.stop());
  bot.start();
  await polledAgain;
  assert.deepEqual(calls.map(call => call.method), ['getWebhookInfo', 'deleteWebhook', 'getUpdates', 'sendMessage', 'getUpdates']);
  assert.deepEqual(calls[1].body, { drop_pending_updates: false });
  assert.deepEqual(calls[2].body, { timeout: 25, allowed_updates: ['message'] });
  const { chat_id, reply_markup } = calls[3].body;
  assert.equal(chat_id, 39412);
  assert.deepEqual(reply_markup.inline_keyboard.map(([button]) => button.url),
    [configuredOrigin + '/#gifts', configuredOrigin + '/?account=open']);
  assert.equal(calls[4].body.offset, 52);
});

test('optional bot setup registers the command menu only', async () => {
  const calls = [];
  assert.throws(() => telegramBotConfig({ TELEGRAM_BOT_TOKEN: botToken, TELEGRAM_LOGIN_CLIENT_ID: '456' }), /same bot/);
  const fetcher = async (url, options) => {
    const method = new URL(url).pathname.split('/').at(-1);
    calls.push({ method, body: JSON.parse(options.body) });
    const result = method === 'getMe' ? { id: Number(clientId), is_bot: true, username: 'ExampleNoctBot' } : true;
    return Response.json({ ok: true, result });
  };
  assert.equal(await registerTelegramBot({ token: botToken }, fetcher), 'ExampleNoctBot');
  assert.deepEqual(calls.map(call => call.method), ['getMe', 'setMyCommands']);
  assert.deepEqual(calls[1].body.commands.map(command => command.command), ['start', 'account', 'help']);
});
