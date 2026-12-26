const { openStore } = require('./store');
const defaultProviders = require('./providers');
const { today, addDays } = require('./dates');

const SYNC_EVERY = 6 * 60 * 60 * 1000;
const REREAD_DAYS = 10; // providers correct recent days, so those are read again every time

function createSpend({ dir, env = process.env, providers = defaultProviders }) {
  const store = openStore(dir);
  // Starting data and the providers that can only be entered by hand: { entries, charges, manual }.
  let seed = {};
  try {
    seed = JSON.parse(env.SPEND_SEED || '{}');
    store.seed(seed);
  } catch (err) { console.error(`SPEND_SEED was not used: ${err.message}`); }

  const missing = (p) => [p.env, p.also].filter((name) => name && !env[name]);
  let running = null;

  async function syncOne(p) {
    const state = store.syncState(p.id);
    try {
      const got = await p.read({ key: env[p.env], env, since: state?.ok ? addDays(state.ok.slice(0, 10), -REREAD_DAYS) : null, known: store.chargesOf(p.id) });
      if (got.rows) store.replaceUsage(p.id, got.from, got.rows);
      if (got.charges) store.saveCharges(p.id, got.charges);
      store.recordSync(p.id, { note: got.note });
    } catch (err) {
      console.error(`Spend sync, ${p.id}: ${err.message}`);
      store.recordSync(p.id, { error: err.message });
    }
  }
  const sync = () => (running ||= Promise.all(providers.filter((p) => !missing(p).length).map(syncOne)).finally(() => { running = null; }));

  return {
    store,
    sync,
    start() {
      sync();
      setInterval(sync, SYNC_EVERY).unref();
    },
    data() {
      const entries = store.entries();
      return {
        today: today(),
        syncing: !!running,
        usage: store.usage().map((r) => [r.provider, r.day, r.item, r.usd, r.estimated]),
        charges: store.charges(),
        entries,
        providers: [
          ...providers.map((p) => {
            const s = store.syncState(p.id);
            const need = missing(p);
            return { name: p.id, state: need.length ? 'key' : s?.error ? 'error' : s?.ok ? 'ok' : 'waiting', need, where: p.where, synced: s?.ok, error: need.length ? null : s?.error, note: need.length ? null : s?.note };
          }),
          ...(seed.manual || []).map((m) => ({ name: m.name, state: 'manual', where: m.note })),
        ],
      };
    },
  };
}

module.exports = { createSpend };
