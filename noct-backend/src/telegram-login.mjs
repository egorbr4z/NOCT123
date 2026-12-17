import { createHash, randomBytes, randomUUID } from 'node:crypto';

const sessionCookie = '__Host-noct_session';
const flowCookie = '__Host-noct_login';
const flowLifetime = 5 * 60_000;
const sessionLifetime = 30 * 24 * 60 * 60_000;
const maxAttempts = 5;
const opaqueToken = /^[A-Za-z0-9_-]{43}$/;
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const generateToken = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
export const botLoginCodePattern = new RegExp(`^[${alphabet}]{8}$`, 'i');

export function publicOrigin(value) {
  const url = new URL(value ?? '');
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
      url.search || url.hash) throw new Error('NOCT_PUBLIC_ORIGIN must be the HTTPS origin of the shop');
  return url.origin;
}

function cookie(name, value = '', lifetime = 0) {
  return `${name}=${value}; Path=/; Max-Age=${lifetime / 1000}; Secure; HttpOnly; SameSite=Lax`;
}

function cookieHash(header, name) {
  const value = (header ?? '').split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1);
  return opaqueToken.test(value ?? '') ? digest(value) : null;
}

export function createTelegramAccounts(db, { now = Date.now } = {}) {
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
    CREATE TABLE IF NOT EXISTS customer_balances (
      account_id TEXT PRIMARY KEY REFERENCES customer_accounts(id) ON DELETE CASCADE,
      rub_kopecks INTEGER NOT NULL CHECK (rub_kopecks BETWEEN 0 AND 9007199254740991)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS telegram_bot_login_flows (
      browser_hash TEXT PRIMARY KEY,
      link_hash TEXT NOT NULL UNIQUE,
      code_hash TEXT NOT NULL,
      telegram_id TEXT,
      display_name TEXT,
      username TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      approved INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS telegram_bot_login_expiry ON telegram_bot_login_flows(expires_at);
    CREATE INDEX IF NOT EXISTS telegram_bot_login_user ON telegram_bot_login_flows(telegram_id);
  `);
  const createFlow = db.prepare(`INSERT INTO telegram_bot_login_flows (browser_hash, link_hash, code_hash, expires_at)
    VALUES (?, ?, ?, ?)`);
  const deleteFlow = db.prepare('DELETE FROM telegram_bot_login_flows WHERE browser_hash = ?');
  const expireFlows = db.prepare('DELETE FROM telegram_bot_login_flows WHERE expires_at <= ?');
  const pending = db.prepare(`SELECT approved, attempts FROM telegram_bot_login_flows
    WHERE browser_hash = ? AND expires_at > ?`);
  const bind = db.prepare(`UPDATE telegram_bot_login_flows SET telegram_id = ?, display_name = ?, username = ?
    WHERE link_hash = ? AND expires_at > ? AND approved = 0 AND attempts < ?
      AND (telegram_id IS NULL OR telegram_id = ?) RETURNING browser_hash`);
  const restrictActiveFlow = db.prepare(`DELETE FROM telegram_bot_login_flows
    WHERE telegram_id = ? AND browser_hash <> ? AND approved = 0`);
  const findActive = db.prepare(`SELECT browser_hash FROM telegram_bot_login_flows
    WHERE telegram_id = ? AND expires_at > ? AND approved = 0 AND attempts < ?`);
  const enterCode = db.prepare(`UPDATE telegram_bot_login_flows SET attempts = attempts + 1, approved = (code_hash = ?)
    WHERE browser_hash = ? AND expires_at > ? AND approved = 0 AND attempts < ? RETURNING approved, attempts`);
  const consume = db.prepare(`DELETE FROM telegram_bot_login_flows
    WHERE browser_hash = ? AND expires_at > ? AND approved = 1
    RETURNING telegram_id, display_name, username`);
  const saveAccount = db.prepare(`INSERT INTO customer_accounts VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(telegram_id) DO UPDATE SET display_name=excluded.display_name,
      username=excluded.username, updated_at=excluded.updated_at RETURNING id`);
  const createSession = db.prepare('INSERT INTO customer_sessions VALUES (?, ?, ?)');
  const deleteSession = db.prepare('DELETE FROM customer_sessions WHERE token_hash = ?');
  const expireSessions = db.prepare('DELETE FROM customer_sessions WHERE expires_at <= ?');
  const getSession = db.prepare(`SELECT a.id, a.telegram_id AS telegramId, a.display_name AS name, a.username
    FROM customer_sessions AS s JOIN customer_accounts AS a ON a.id = s.account_id
    WHERE s.token_hash = ? AND s.expires_at > ?`);
  const getBalance = db.prepare('SELECT rub_kopecks FROM customer_balances WHERE account_id = ?');

  function transact(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function revoke(header) {
    const hash = cookieHash(header, sessionCookie);
    if (hash) deleteSession.run(hash);
  }

  return {
    start(header) {
      const browser = generateToken();
      const browserHash = digest(browser);
      const link = generateToken();
      const code = Array.from(randomBytes(8), byte => alphabet[byte & 31]).join('');
      const time = now();
      const expiresAt = time + flowLifetime;
      transact(() => {
        const previous = cookieHash(header, flowCookie);
        if (previous) deleteFlow.run(previous);
        expireFlows.run(time);
        createFlow.run(browserHash, digest(link), digest(browserHash + code), expiresAt);
      });
      return { link, code, expiresAt: new Date(expiresAt).toISOString(), cookie: cookie(flowCookie, browser, flowLifetime) };
    },
    bind(link, profile) {
      if (!opaqueToken.test(link)) return false;
      return transact(() => {
        const flow = bind.get(profile.telegramId, profile.name, profile.username, digest(link), now(), maxAttempts, profile.telegramId);
        if (flow) restrictActiveFlow.run(profile.telegramId, flow.browser_hash);
        return Boolean(flow);
      });
    },
    approve(telegramId, code) {
      if (!botLoginCodePattern.test(code)) return 'expired';
      return transact(() => {
        const time = now();
        const active = findActive.get(telegramId, time, maxAttempts);
        if (!active) return 'expired';
        const result = enterCode.get(digest(active.browser_hash + code.toUpperCase()), active.browser_hash, time, maxAttempts);
        if (result.approved) return 'approved';
        return result.attempts >= maxAttempts ? 'expired' : 'mismatch';
      });
    },
    finish(header) {
      const browserHash = cookieHash(header, flowCookie);
      const time = now();
      const current = browserHash && pending.get(browserHash, time);
      if (!current || (!current.approved && current.attempts >= maxAttempts)) {
        return { status: 'expired', cookies: [cookie(flowCookie)] };
      }
      if (!current.approved) return { status: 'pending' };
      const session = generateToken();
      const account = transact(() => {
        const profile = consume.get(browserHash, time);
        if (!profile) return null;
        const saved = saveAccount.get(randomUUID(), profile.telegram_id, profile.display_name, profile.username, time, time);
        expireSessions.run(time);
        revoke(header);
        createSession.run(digest(session), saved.id, time + sessionLifetime);
        return { id: saved.id, telegramId: profile.telegram_id, name: profile.display_name, username: profile.username };
      });
      if (!account) return { status: 'expired', cookies: [cookie(flowCookie)] };
      return { status: 'signed_in', account, cookies: [cookie(flowCookie), cookie(sessionCookie, session, sessionLifetime)] };
    },
    current(header) {
      const hash = cookieHash(header, sessionCookie);
      return hash ? getSession.get(hash, now()) ?? null : null;
    },
    balance(accountId) {
      return getBalance.get(accountId)?.rub_kopecks ?? 0;
    },
    signOut(header) {
      revoke(header);
      return cookie(sessionCookie);
    }
  };
}
