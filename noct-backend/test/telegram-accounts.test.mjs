import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApi } from '../src/server.mjs';
import { botWebhookPath, registerTelegramBot } from '../src/telegram-bot.mjs';

const origin = 'https://noct.example';
const clientId = '123456789';
const login = { origin, clientId, clientSecret: 'fixture-secret' };
const botSecret = 'test-secret-abcdef0123456789abcdef0123456789';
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

test('Telegram bot webhook verifies the secret and answers private store commands', async t => {
  const api = await listen({ database: ':memory:', telegramBot: { origin, secret: botSecret } });
  t.after(() => api.close());
  const message = { text: '/start', chat: { id: 39412, type: 'private' }, from: { id: 39412, is_bot: false } };
  const deliver = (secret, body) => api.call('/webhooks/telegram-bot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret },
    body: JSON.stringify({ message: body })
  });
  assert.equal((await deliver('bad-secret', message)).status, 403);
  assert.equal((await deliver(botSecret, { ...message, chat: { id: 39412, type: 'group' } })).status, 204);
  const { method, chat_id, reply_markup } = await (await deliver(botSecret, message)).json();
  assert.equal(method, 'sendMessage');
  assert.equal(chat_id, 39412);
  assert.deepEqual(reply_markup.inline_keyboard.map(([button]) => button.url), [origin + '/#gifts', origin + '/?account=open']);
});

test('bot setup checks the BotFather identity before registering the HTTPS webhook', async () => {
  const calls = [];
  const config = { token: clientId + ':' + 'A'.repeat(35), clientId, origin, secret: botSecret };
  const fetcher = async (url, options) => {
    const method = new URL(url).pathname.split('/').at(-1);
    calls.push({ method, body: JSON.parse(options.body) });
    const result = method === 'getMe' ? { id: Number(clientId), is_bot: true, username: 'ExampleNoctBot' } :
      method === 'getWebhookInfo' ? { url: origin + botWebhookPath } : true;
    return Response.json({ ok: true, result });
  };
  await assert.rejects(() => registerTelegramBot({ ...config, clientId: '456' }, fetcher), /same bot/);
  assert.deepEqual(calls.splice(0).map(call => call.method), ['getMe']);
  assert.equal(await registerTelegramBot(config, fetcher), 'ExampleNoctBot');
  assert.deepEqual(calls.map(call => call.method), ['getMe', 'setMyCommands', 'setWebhook', 'getWebhookInfo']);
  assert.deepEqual(calls[2].body, { url: origin + botWebhookPath, secret_token: botSecret, allowed_updates: ['message'] });
});
