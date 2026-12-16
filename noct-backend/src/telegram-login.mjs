import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';

const issuer = 'https://oauth.telegram.org';
const sessionCookie = '__Host-noct_session';
const flowCookie = '__Host-noct_login';
const flowLifetime = 10 * 60_000;
const sessionLifetime = 30 * 24 * 60 * 60_000;
const opaqueToken = /^[A-Za-z0-9_-]{43}$/;
const generateToken = () => randomBytes(32).toString('base64url');
const sha256 = value => createHash('sha256').update(value);

export function publicOrigin(value) {
  const url = new URL(value ?? '');
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
      url.search || url.hash) throw new Error('NOCT_PUBLIC_ORIGIN must be the HTTPS origin of the shop');
  return url.origin;
}

export function telegramLoginConfig(env = process.env) {
  const clientId = env.TELEGRAM_LOGIN_CLIENT_ID;
  const clientSecret = env.TELEGRAM_LOGIN_CLIENT_SECRET;
  if (!clientId && !clientSecret) return null;
  if (!/^[1-9][0-9]{0,19}$/.test(clientId ?? '') || !clientSecret?.trim()) {
    throw new Error('Set TELEGRAM_LOGIN_CLIENT_ID and TELEGRAM_LOGIN_CLIENT_SECRET from BotFather');
  }
  return { origin: publicOrigin(env.NOCT_PUBLIC_ORIGIN), clientId, clientSecret };
}

function cookie(name, value = '', lifetime = 0) {
  return `${name}=${value}; Path=/; Max-Age=${lifetime / 1000}; Secure; HttpOnly; SameSite=Lax`;
}

function readCookie(header, name) {
  const value = (header ?? '').split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1);
  return opaqueToken.test(value ?? '') ? value : null;
}

function decodePart(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

function telegramUserId(id) {
  if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return String(id);
  if (typeof id === 'string' && /^[1-9][0-9]{0,19}$/.test(id)) return id;
  throw new Error('Missing Telegram profile ID');
}

function createTelegramIdentity(config, now, fetcher) {
  const redirectUri = config.origin + '/api/v1/auth/telegram/callback';
  const authorization = 'Basic ' + Buffer.from(config.clientId + ':' + config.clientSecret).toString('base64');
  let keys = new Map();
  let loadedAt = -Infinity;
  let loading;

  async function loadKeys() {
    const response = await fetcher(issuer + '/.well-known/jwks.json', {
      redirect: 'error', signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error('Telegram login keys unavailable');
    const { keys: received } = await response.json();
    const next = new Map();
    for (const jwk of received) {
      if (jwk.kty === 'RSA' && typeof jwk.kid === 'string' && (!jwk.use || jwk.use === 'sig') &&
          (!jwk.alg || jwk.alg === 'RS256')) next.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
    }
    if (!next.size) throw new Error('Telegram login signing key missing');
    keys = next;
    loadedAt = now();
  }

  async function profile(token) {
    if (typeof token !== 'string' || token.length > 16_384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) {
      throw new Error('Invalid Telegram identity token');
    }
    const [headerPart, claimsPart, signature] = token.split('.');
    const header = decodePart(headerPart);
    if (header?.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid || header.crit) {
      throw new Error('Unsupported Telegram login signing algorithm');
    }
    const age = now() - loadedAt;
    if (age >= 60 * 60_000 || (!keys.has(header.kid) && age >= 30_000)) {
      loading ??= loadKeys().finally(() => { loading = undefined; });
      await loading;
    }
    const key = keys.get(header.kid);
    if (!key || !verify('RSA-SHA256', Buffer.from(headerPart + '.' + claimsPart), key, Buffer.from(signature, 'base64url'))) {
      throw new Error('Invalid Telegram login signature');
    }
    const claims = decodePart(claimsPart);
    const second = Math.floor(now() / 1000);
    const correctAudience = claims?.aud === config.clientId ||
      (Array.isArray(claims?.aud) && claims.aud.includes(config.clientId) &&
       (claims.aud.length === 1 || claims.azp === config.clientId));
    if (claims?.iss !== issuer || !correctAudience ||
        (claims.azp !== undefined && claims.azp !== config.clientId) ||
        typeof claims.sub !== 'string' || !claims.sub ||
        !Number.isSafeInteger(claims.iat) || claims.iat > second + 30 ||
        !Number.isSafeInteger(claims.exp) || claims.exp <= second ||
        (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > second))) {
      throw new Error('Invalid Telegram login claims');
    }
    return {
      telegramId: telegramUserId(claims.id),
      name: typeof claims.name === 'string' ? claims.name.trim().slice(0, 120) : '',
      username: /^[A-Za-z0-9_]{3,32}$/.test(claims.preferred_username ?? '') ? claims.preferred_username : null
    };
  }

  return {
    authorizationUrl(state, verifier) {
      const params = new URLSearchParams({
        client_id: config.clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid profile',
        state, code_challenge: sha256(verifier).digest('base64url'), code_challenge_method: 'S256'
      });
      return issuer + '/auth?' + params;
    },
    async exchange(code, verifier) {
      const response = await fetcher(issuer + '/token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { Authorization: authorization, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code', code, redirect_uri: redirectUri,
          client_id: config.clientId, code_verifier: verifier
        })
      });
      if (!response.ok) throw new Error('Telegram login exchange failed');
      return profile((await response.json()).id_token);
    }
  };
}

export function createTelegramAccounts(db, config, { now = Date.now, fetcher = fetch } = {}) {
  const identity = createTelegramIdentity(config, now, fetcher);
  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_accounts (
      id TEXT PRIMARY KEY,
      telegram_id TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      username TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS customer_sessions (
      token_hash TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS customer_session_expiry ON customer_sessions(expires_at);
    CREATE TABLE IF NOT EXISTS telegram_login_flows (
      browser_hash TEXT PRIMARY KEY,
      state_hash TEXT NOT NULL,
      verifier TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS telegram_login_flow_expiry ON telegram_login_flows(expires_at);
  `);
  const createFlow = db.prepare('INSERT INTO telegram_login_flows VALUES (?, ?, ?, ?)');
  const deleteFlow = db.prepare('DELETE FROM telegram_login_flows WHERE browser_hash = ?');
  const expireFlows = db.prepare('DELETE FROM telegram_login_flows WHERE expires_at <= ?');
  const consumeFlow = db.prepare(`DELETE FROM telegram_login_flows
    WHERE browser_hash = ? AND state_hash = ? AND expires_at > ? RETURNING verifier`);
  const saveAccount = db.prepare(`INSERT INTO customer_accounts VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(telegram_id) DO UPDATE SET display_name=excluded.display_name,
      username=excluded.username, updated_at=excluded.updated_at RETURNING id`);
  const createSession = db.prepare('INSERT INTO customer_sessions VALUES (?, ?, ?)');
  const deleteSession = db.prepare('DELETE FROM customer_sessions WHERE token_hash = ?');
  const expireSessions = db.prepare('DELETE FROM customer_sessions WHERE expires_at <= ?');
  const getSession = db.prepare(`SELECT a.id, a.telegram_id AS telegramId, a.display_name AS name, a.username
    FROM customer_sessions AS s JOIN customer_accounts AS a ON a.id = s.account_id
    WHERE s.token_hash = ? AND s.expires_at > ?`);
  const digest = token => sha256(token).digest('hex');
  const loginError = { location: '/?account=login-error' };

  function revoke(header) {
    const token = readCookie(header, sessionCookie);
    if (token) deleteSession.run(digest(token));
  }

  return {
    origin: config.origin,
    start(header) {
      const previous = readCookie(header, flowCookie);
      if (previous) deleteFlow.run(digest(previous));
      const browser = generateToken();
      const state = generateToken();
      const verifier = generateToken();
      const time = now();
      expireFlows.run(time);
      createFlow.run(digest(browser), digest(state), verifier, time + flowLifetime);
      return { location: identity.authorizationUrl(state, verifier), cookies: [cookie(flowCookie, browser, flowLifetime)] };
    },
    async finish(params, header) {
      const state = params.get('state');
      const browser = readCookie(header, flowCookie);
      if (!browser || !opaqueToken.test(state ?? '')) return loginError;
      const flow = consumeFlow.get(digest(browser), digest(state), now());
      if (!flow) return loginError;
      const cookies = [cookie(flowCookie)];
      const code = params.get('code');
      if (params.has('error') || !code || code.length > 4096) return { ...loginError, cookies };
      let profile;
      try { profile = await identity.exchange(code, flow.verifier); }
      catch { return { ...loginError, cookies }; }

      const token = generateToken();
      const time = now();
      db.exec('BEGIN IMMEDIATE');
      try {
        const account = saveAccount.get(randomUUID(), profile.telegramId, profile.name, profile.username, time, time);
        expireSessions.run(time);
        revoke(header);
        createSession.run(digest(token), account.id, time + sessionLifetime);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      cookies.push(cookie(sessionCookie, token, sessionLifetime));
      return { location: '/?account=connected', cookies };
    },
    current(header) {
      const token = readCookie(header, sessionCookie);
      return token ? getSession.get(digest(token), now()) ?? null : null;
    },
    signOut(header) {
      revoke(header);
      return cookie(sessionCookie);
    }
  };
}
