const refreshIntervalMs = 60_000;

export function createCatalogSnapshot(db, marketplace, now) {
  db.exec(`CREATE TABLE IF NOT EXISTS telegram_catalog_snapshot (
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    payload TEXT NOT NULL,
    observed_at TEXT NOT NULL
  ) STRICT`);
  const load = db.prepare('SELECT payload, observed_at FROM telegram_catalog_snapshot WHERE slot = 1');
  const save = db.prepare(`INSERT INTO telegram_catalog_snapshot VALUES (1, ?, ?)
    ON CONFLICT(slot) DO UPDATE SET payload = excluded.payload, observed_at = excluded.observed_at`);
  let running = false;
  let timer;

  async function refresh() {
    try {
      const items = await marketplace.refreshCatalog();
      if (running) save.run(JSON.stringify(items), marketplace.catalogObservedAt() ?? new Date(now()).toISOString());
    } catch (error) {
      if (running) console.warn('Telegram catalog refresh:', error.message);
    } finally {
      if (running) timer = setTimeout(refresh, refreshIntervalMs).unref();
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
    read() {
      const row = load.get();
      if (!row) return null;
      return {
        items: JSON.parse(row.payload),
        observedAt: row.observed_at,
        stale: now() - Date.parse(row.observed_at) > 2 * refreshIntervalMs
      };
    }
  };
}
