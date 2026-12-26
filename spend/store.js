// What was spent, in one SQLite file.
//   usage    metered spend per provider, day and item, replaced whenever a provider is read again
//   charges  invoices read from a provider, each covering a period
//   entries  typed in by hand: subscriptions and one-off payments
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { addMonths, isDay, today } = require('./dates');

const CADENCE_MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };

/** Every payment a hand-typed entry stands for, up to today. */
function payments(entry, until = today()) {
  const { provider, item, usd } = entry;
  const step = CADENCE_MONTHS[entry.cadence];
  if (!step) return entry.start <= until ? [{ provider, item, usd, billed: entry.start, from: entry.start, to: entry.start }] : [];
  const out = [];
  for (let i = 0; ; i++) {
    const from = addMonths(entry.start, i * step);
    if (from > until || (entry.end && from >= entry.end)) return out;
    out.push({ provider, item, usd, billed: from, from, to: addMonths(entry.start, (i + 1) * step) });
  }
}

function checkEntry(e) {
  const text = (s) => (typeof s === 'string' ? s.trim().slice(0, 80) : '');
  const entry = { provider: text(e.provider), item: text(e.item), usd: Number(e.usd), cadence: e.cadence, start: e.start, end: e.end || null };
  if (!entry.provider) throw new Error('Enter who you paid.');
  if (e.usd === '' || e.usd == null || !Number.isFinite(entry.usd) || Math.abs(entry.usd) > 1e6) throw new Error('Enter an amount in dollars.');
  if (entry.cadence !== 'once' && !CADENCE_MONTHS[entry.cadence]) throw new Error('Choose how often it is billed.');
  if (!isDay(entry.start) || entry.start < '2000-01-01') throw new Error('Enter a valid start date.');
  if (entry.end && (!isDay(entry.end) || entry.end <= entry.start)) throw new Error('The end date must be after the start date.');
  return entry;
}

function openStore(dir) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'spend.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS usage (provider TEXT, day TEXT, item TEXT, usd REAL, estimated INTEGER, PRIMARY KEY (provider, day, item));
    CREATE TABLE IF NOT EXISTS charges (provider TEXT, id TEXT, item TEXT, usd REAL, billed TEXT, "from" TEXT, "to" TEXT, PRIMARY KEY (provider, id));
    CREATE TABLE IF NOT EXISTS entries (id INTEGER PRIMARY KEY, provider TEXT, item TEXT, usd REAL, cadence TEXT, start TEXT, "end" TEXT);
    CREATE TABLE IF NOT EXISTS syncs (provider TEXT PRIMARY KEY, ok TEXT, tried TEXT, error TEXT, note TEXT);
    CREATE TABLE IF NOT EXISTS seeded (id TEXT PRIMARY KEY);
  `);
  const insertUsage = db.prepare('INSERT INTO usage VALUES (?, ?, ?, ?, ?)');
  const upsertCharge = db.prepare('INSERT OR REPLACE INTO charges VALUES (?, ?, ?, ?, ?, ?, ?)');

  function transaction(work) {
    db.exec('BEGIN');
    try { work(); db.exec('COMMIT'); } catch (err) { db.exec('ROLLBACK'); throw err; }
  }

  const store = {
    /** Replaces a provider's usage from `from` on. Rows: { day, item, usd, estimated }. */
    replaceUsage(provider, from, rows) {
      const sums = new Map();
      for (const r of rows) {
        if (!isDay(r.day) || !Number.isFinite(r.usd)) throw new Error('Unexpected billing data');
        if (r.day < from || !r.usd) continue;
        const item = r.item || 'Usage';
        const key = `${r.day}|${item}`;
        const sum = sums.get(key) || { day: r.day, item, usd: 0, estimated: false };
        sum.usd += r.usd;
        sum.estimated ||= !!r.estimated;
        sums.set(key, sum);
      }
      transaction(() => {
        db.prepare('DELETE FROM usage WHERE provider = ? AND day >= ?').run(provider, from);
        for (const r of sums.values()) insertUsage.run(provider, r.day, r.item, r.usd, r.estimated ? 1 : 0);
      });
    },
    saveCharges(provider, charges) {
      for (const c of charges) if (!c.id || !isDay(c.billed) || !isDay(c.from) || !isDay(c.to) || !Number.isFinite(c.usd)) throw new Error('Unexpected invoice data');
      transaction(() => {
        // An announced invoice can still change or be called off, so only the latest word on it is kept.
        db.prepare('DELETE FROM charges WHERE provider = ? AND billed > ?').run(provider, today());
        for (const c of charges) upsertCharge.run(provider, c.id, c.item, c.usd, c.billed, c.from, c.to);
      });
    },
    chargesOf: (provider) => db.prepare('SELECT * FROM charges WHERE provider = ?').all(provider),
    syncState: (provider) => db.prepare('SELECT * FROM syncs WHERE provider = ?').get(provider),
    recordSync(provider, { error = null, note = null }) {
      const now = new Date().toISOString();
      db.prepare(`INSERT INTO syncs VALUES (?, ?, ?, ?, ?) ON CONFLICT (provider) DO UPDATE SET
        ok = COALESCE(excluded.ok, ok), tried = excluded.tried, error = excluded.error, note = COALESCE(excluded.note, note)`)
        .run(provider, error ? null : now, now, error, note);
    },
    entries: () => db.prepare('SELECT * FROM entries ORDER BY "end" IS NOT NULL, provider, start').all(),
    saveEntry(input) {
      const e = checkEntry(input);
      if (input.id == null) return db.prepare('INSERT INTO entries VALUES (NULL, ?, ?, ?, ?, ?, ?)').run(e.provider, e.item, e.usd, e.cadence, e.start, e.end);
      return db.prepare('UPDATE entries SET provider = ?, item = ?, usd = ?, cadence = ?, start = ?, "end" = ? WHERE id = ?').run(e.provider, e.item, e.usd, e.cadence, e.start, e.end, Number(input.id));
    },
    deleteEntry: (id) => db.prepare('DELETE FROM entries WHERE id = ?').run(Number(id)),
    /** Adds starting data once per id, so deleting it on the page sticks. */
    seed({ entries = [], charges = [] }) {
      const once = (id, add) => {
        if (db.prepare('SELECT 1 FROM seeded WHERE id = ?').get(id)) return;
        add();
        db.prepare('INSERT INTO seeded VALUES (?)').run(id);
      };
      for (const e of entries) once(`entry:${e.seed}`, () => store.saveEntry({ ...e, id: null }));
      for (const c of charges) once(`charge:${c.id}`, () => store.saveCharges(c.provider, [c]));
    },
    usage: () => db.prepare('SELECT provider, day, item, usd, estimated FROM usage ORDER BY day').all(),
    charges: () => [
      ...db.prepare('SELECT provider, item, usd, billed, "from", "to" FROM charges WHERE billed <= ?').all(today()),
      ...store.entries().flatMap((e) => payments(e)),
    ],
    close: () => db.close(),
  };
  return store;
}

module.exports = { openStore, payments };
