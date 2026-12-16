import { randomUUID } from 'node:crypto';

const pageSize = 24;
const sortColumns = new Map([['featured', 'sequence'], ['name', 'name_key'], ['serial', 'serial']]);
const normalize = value => value.toLowerCase().replaceAll('’', "'");

function decodeCursor(cursor, sort) {
  if (!cursor) return null;
  if (!/^[\w-]{1,2048}$/.test(cursor)) throw new TypeError('Invalid catalog cursor');
  let value;
  try { value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); }
  catch { throw new TypeError('Invalid catalog cursor'); }
  const key = value?.key;
  if (value?.sort !== sort || !Number.isSafeInteger(value.sequence) || value.sequence < 1 ||
      (sort === 'name' ? typeof key !== 'string' || key.length > 256 : !Number.isSafeInteger(key))) {
    throw new TypeError('Invalid catalog cursor');
  }
  return value;
}

export function catalogQuery(params) {
  const sort = params.get('sort') ?? 'featured';
  if (!sortColumns.has(sort)) throw new TypeError('Invalid catalog sort');
  const cursor = decodeCursor(params.get('cursor'), sort);
  const query = normalize((params.get('q') ?? '').trim().replace(/^#/, '').slice(0, 100));
  const slugs = params.has('slugs') ? params.get('slugs').split(',') : null;
  if (slugs && (slugs.length > pageSize || !slugs.every(slug => /^[a-z0-9]{1,80}-[1-9][0-9]{0,15}$/.test(slug)))) {
    throw new TypeError('Invalid catalog slugs');
  }
  return { sort, cursor, query, slugs };
}

export function createCatalogIndex(db, upstream, { now = Date.now, pageIntervalMs = 1000, cycleIntervalMs = 60_000 } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS telegram_catalog_items (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL,
      name_key TEXT NOT NULL,
      serial INTEGER NOT NULL,
      collection TEXT NOT NULL,
      scan TEXT NOT NULL,
      payload TEXT NOT NULL,
      available_in_ton INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS telegram_catalog_name ON telegram_catalog_items(name_key, sequence);
    CREATE INDEX IF NOT EXISTS telegram_catalog_serial ON telegram_catalog_items(serial, sequence);
    CREATE INDEX IF NOT EXISTS telegram_catalog_collection ON telegram_catalog_items(collection);
    CREATE INDEX IF NOT EXISTS telegram_catalog_slug ON telegram_catalog_items(slug);
    CREATE TABLE IF NOT EXISTS telegram_catalog_state (
      slot INTEGER PRIMARY KEY CHECK (slot = 1),
      observed_at INTEGER NOT NULL,
      complete INTEGER NOT NULL
    ) STRICT;
  `);

  function transact(work) {
    db.exec('BEGIN IMMEDIATE');
    try { work(); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  transact(() => {
    const columns = db.prepare("SELECT name FROM pragma_table_info('telegram_catalog_items')").all();
    if (columns.some(column => column.name === 'available_in_ton')) return;
    if (columns.some(column => column.name === 'ton_only')) {
      db.exec(`
        ALTER TABLE telegram_catalog_items RENAME COLUMN ton_only TO available_in_ton;
        UPDATE telegram_catalog_state SET complete = 0 WHERE slot = 1;
      `);
    } else {
      // The original index admitted any listing with a positive TON resale price.
      db.exec('ALTER TABLE telegram_catalog_items ADD COLUMN available_in_ton INTEGER NOT NULL DEFAULT 1');
    }
  });

  const upsert = db.prepare(`INSERT INTO telegram_catalog_items
    (id, slug, name_key, serial, collection, scan, payload, available_in_ton) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(id) DO UPDATE SET slug=excluded.slug, name_key=excluded.name_key, serial=excluded.serial,
      collection=excluded.collection, scan=excluded.scan, payload=excluded.payload, available_in_ton=excluded.available_in_ton`);
  const removeMissing = db.prepare('DELETE FROM telegram_catalog_items WHERE collection = ? AND scan <> ?');
  const hideItem = db.prepare('UPDATE telegram_catalog_items SET available_in_ton = 0 WHERE id = ? AND available_in_ton = 1');
  const removeCollections = db.prepare(`DELETE FROM telegram_catalog_items WHERE collection <> ''
    AND collection NOT IN (SELECT value FROM json_each(?))`);
  const state = db.prepare('SELECT observed_at, complete FROM telegram_catalog_state WHERE slot = 1');
  const observe = db.prepare(`INSERT INTO telegram_catalog_state VALUES (1, ?, ?)
    ON CONFLICT(slot) DO UPDATE SET observed_at=excluded.observed_at, complete=max(complete, excluded.complete)`);

  function save(items, collection, scan) {
    for (const item of items) {
      upsert.run(item.id, item.sourceId, normalize(item.name), item.serial, collection, scan, JSON.stringify(item));
    }
  }

  let queue;
  let scan;
  let running = false;
  let timer;
  let healthy = true;

  async function refresh() {
    let delay = pageIntervalMs;
    try {
      if (!queue) {
        const collections = await upstream.collections();
        if (!running) return;
        scan = randomUUID();
        queue = collections.map(id => ({ id, offset: '', seen: new Set() }));
        removeCollections.run(JSON.stringify(collections.map(id => id.toString())));
      }
      const current = queue[0];
      if (current) {
        const { items, excludedIds = [], nextOffset } = await upstream.page(current.id, current.offset);
        if (!running) return;
        if (nextOffset && (current.offset === nextOffset || current.seen.has(nextOffset))) {
          // Start a fresh scan later. The cursor repeated, so this collection is incomplete.
          queue = undefined;
          throw new Error('Telegram returned a repeating catalog cursor');
        }
        transact(() => {
          save(items, current.id.toString(), scan);
          for (const id of excludedIds) hideItem.run(id);
          if (!nextOffset) removeMissing.run(current.id.toString(), scan);
          observe.run(now(), 0);
        });
        queue.shift();
        if (nextOffset) {
          current.seen.add(nextOffset);
          current.offset = nextOffset;
          queue.push(current);
        }
      }
      if (!queue.length) {
        transact(() => {
          removeMissing.run('', scan);
          observe.run(now(), 1);
        });
        queue = undefined;
        delay = cycleIntervalMs;
      }
      healthy = true;
    } catch (error) {
      const wait = /FLOOD_WAIT_(\d+)/.exec(String(error.text ?? error.message));
      delay = Math.max(30_000, wait ? Number(wait[1]) * 1000 : 0);
      healthy = false;
      console.warn('Telegram catalog refresh:', error.message);
    } finally {
      if (running) timer = setTimeout(refresh, delay).unref();
    }
  }

  return {
    start() {
      running = true;
      void refresh();
    },
    stop() {
      running = false;
      clearTimeout(timer);
    },
    read({ sort, cursor, query, slugs }) {
      const column = sortColumns.get(sort);
      const clauses = ['available_in_ton = 1'];
      const args = [];
      if (cursor) {
        if (sort === 'featured') {
          clauses.push('sequence > ?');
          args.push(cursor.sequence);
        } else {
          clauses.push(`(${column}, sequence) > (?, ?)`);
          args.push(cursor.key, cursor.sequence);
        }
      }
      if (query) {
        clauses.push("instr(name_key || ' ' || serial, ?) > 0");
        args.push(query);
      }
      if (slugs) {
        clauses.push('slug IN (SELECT value FROM json_each(?))');
        args.push(JSON.stringify(slugs));
      }
      const rows = db.prepare(`SELECT sequence, ${column} AS sort_key, payload FROM telegram_catalog_items
        WHERE ${clauses.join(' AND ')}
        ORDER BY ${column}, sequence LIMIT ?`).all(...args, pageSize + 1);
      const metadata = state.get();
      const more = rows.length > pageSize;
      const waiting = !more && !slugs && !metadata?.complete;
      const page = rows.slice(0, pageSize);
      const last = page.at(-1);
      const next = last ? { sort, key: last.sort_key, sequence: last.sequence } : cursor;
      return {
        items: page.map(row => JSON.parse(row.payload)),
        nextCursor: next && (more || waiting) ? Buffer.from(JSON.stringify(next)).toString('base64url') : null,
        waiting,
        observedAt: metadata ? new Date(metadata.observed_at).toISOString() : null,
        stale: !healthy || Boolean(metadata && now() - metadata.observed_at > 120_000)
      };
    }
  };
}
