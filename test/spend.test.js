const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createSpend } = require('../spend');
const { payments } = require('../spend/store');
const providers = require('../spend/providers');
const { today, addDays, ms } = require('../spend/dates');

const dir = () => mkdtempSync(path.join(tmpdir(), 'spend-'));
const provider = (id) => providers.find((p) => p.id === id);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
const total = (rows) => rows.reduce((n, r) => n + r.usd, 0);

/** Runs a reader against canned answers; `answer(url, body)` returns the JSON or { status, json }. */
async function read(id, opts, answer) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const a = answer(new URL(url), init.body && JSON.parse(init.body));
    return new Response(JSON.stringify(a.status ? a.json : a), { status: a.status || 200 });
  };
  try { return await provider(id).read({ key: 'k', env: { XAI_TEAM_ID: 't', RAILWAY_WORKSPACE_ID: 'w' }, since: null, known: [], ...opts }); } finally { globalThis.fetch = real; }
}

test('subscriptions become payments until cancelled', () => {
  const e = { provider: 'A', item: '', usd: 10, cadence: 'monthly', start: '2026-01-31' };
  assert.deepEqual(payments(e, '2026-04-01').map((p) => [p.billed, p.to]), [['2026-01-31', '2026-02-28'], ['2026-02-28', '2026-03-31'], ['2026-03-31', '2026-04-30']]);
  assert.equal(payments({ ...e, end: '2026-02-28' }, '2026-04-01').length, 1);
  assert.equal(payments({ ...e, cadence: 'yearly' }, '2027-02-01').length, 2);
  assert.equal(payments({ ...e, start: '2027-01-01' }, '2026-04-01').length, 0);
});

test('reading again replaces recent days, keeps older ones, and a failure loses nothing', async () => {
  const d = dir();
  const sinces = [];
  let next = { from: '2026-01-01', rows: [{ day: '2026-01-05', item: 'x', usd: 1 }, { day: today(), item: 'x', usd: 2 }] };
  const fake = { id: 'Fake', env: 'FAKE_KEY', where: '', read: async ({ since }) => { sinces.push(since); if (next instanceof Error) throw next; return next; } };
  const off = { ...fake, id: 'Off', env: 'NOT_SET' };
  const spend = createSpend({ dir: d, env: { FAKE_KEY: 'k' }, providers: [fake, off] });
  await spend.sync();
  next = { from: addDays(today(), -10), rows: [{ day: today(), item: 'x', usd: 5 }] };
  await spend.sync();
  assert.deepEqual(sinces, [null, addDays(today(), -10)]);
  assert.deepEqual(spend.data().usage.map((u) => u[3]), [1, 5]);
  next = new Error('401 from host');
  await spend.sync();
  const data = spend.data();
  assert.equal(data.usage.length, 2);
  assert.deepEqual(data.providers.map((p) => [p.name, p.state, p.error]), [['Fake', 'error', '401 from host'], ['Off', 'key', null]]);
});

test('starting data is added once, and stays deleted', () => {
  const d = dir();
  const env = { SPEND_SEED: JSON.stringify({ entries: [{ seed: 'a', provider: 'Sub', item: '', usd: 200, cadence: 'monthly', start: '2026-12-01' }], charges: [{ provider: 'Railway', id: 'in_1', item: 'Invoice', usd: 5, billed: '2026-05-24', from: '2026-04-24', to: '2026-05-24' }] }) };
  let s = createSpend({ dir: d, env, providers: [] });
  assert.equal(s.data().entries.length, 1);
  s.store.deleteEntry(s.data().entries[0].id);
  s.store.close();
  s = createSpend({ dir: d, env, providers: [] });
  assert.equal(s.data().entries.length, 0);
  assert.equal(s.data().charges.length, 1);
  assert.throws(() => s.store.saveEntry({ provider: 'x', usd: '', cadence: 'once', start: '2026-01-01' }), /amount/);
  assert.throws(() => s.store.saveEntry({ provider: 'x', usd: 1, cadence: 'once', start: '2026-02-31' }), /start date/);
});

test('OpenAI follows pages', async () => {
  const bucket = (day, value) => ({ start_time: ms(day) / 1000, results: [{ amount: { value, currency: 'usd' }, line_item: 'gpt' }] });
  const got = await read('OpenAI', {}, (u) => (u.searchParams.get('page') ? { data: [bucket('2026-02-02', 2)], has_more: false } : { data: [bucket('2026-02-01', 1.5)], has_more: true, next_page: 'p2' }));
  assert.deepEqual(got.rows, [{ day: '2026-02-01', item: 'gpt', usd: 1.5 }, { day: '2026-02-02', item: 'gpt', usd: 2 }]);
});

test('xAI splits a window that was cut short', async () => {
  const got = await read('xAI', { since: addDays(today(), -3) }, (u, body) => {
    const { startTime, endTime } = body.analyticsRequest.timeRange;
    if (ms(endTime.slice(0, 10)) - ms(startTime.slice(0, 10)) > 86400000) return { limitReached: true, timeSeries: [] };
    return { limitReached: false, timeSeries: [{ groupLabels: ['grok'], dataPoints: [{ timestamp: `${startTime.slice(0, 10)}T00:00:00Z`, values: ['0.25'] }] }] };
  });
  assert.equal(got.rows.length, 4);
  near(total(got.rows), 1);
});

test('DeepInfra scales days to the month, and splits evenly when it has no days', async () => {
  const month = { period: '2026.10', total_cost: 310, interval: { fr: ms('2026-10-01'), to: ms('2026-11-01') }, items: [{ model: { model_name: 'inworld-ai/tts' }, units: 310, rate: 1, cost: 310 }] };
  const answer = (daily) => (u) => {
    const from = u.searchParams.get('from');
    if (from.includes('.')) return { initial_month: '2026.10', months: from === '2026.10' ? [month] : [] };
    const day = Number(from) * 1000;
    if (!daily) return { months: [month] };
    return { months: [{ interval: { fr: day, to: day + 86400000 }, items: day === ms('2026-10-05') ? [{ model: { model_name: 'm' }, units: 300, rate: 1 }] : [] }] };
  };
  const exact = await read('DeepInfra', {}, answer(true));
  assert.deepEqual(exact.rows.map((r) => [r.day, r.estimated]), [['2026-10-05', undefined]]);
  near(total(exact.rows), 3.1);
  const even = await read('DeepInfra', {}, answer(false));
  assert.equal(even.rows.length, 31);
  assert.ok(even.rows.every((r) => r.estimated));
  near(total(even.rows), 3.1);
});

test('Venice counts only debits and sends the cursor alone', async () => {
  const got = await read('Venice', {}, (u) => {
    if (u.searchParams.has('cursor')) { assert.equal([...u.searchParams].length, 1); return { data: [{ timestamp: '2026-03-02T01:00:00Z', sku: 'a', amount: 5 }], nextCursor: null }; }
    return { data: [{ timestamp: '2026-03-01T01:00:00Z', sku: 'a', amount: -0.5 }], nextCursor: 'c' };
  });
  assert.deepEqual(got.rows, [{ day: '2026-03-01', item: 'a', usd: 0.5 }]);
});

test('OpenRouter falls back to its last 30 days without wiping older ones', async () => {
  const got = await read('OpenRouter', {}, (u) => (u.pathname.endsWith('/query') ? { status: 400, json: {} } : { data: [{ date: '2026-12-01', model: 'm', usage: 0.2 }] }));
  assert.equal(got.from, addDays(today(), -30));
  assert.equal(got.rows.length, 1);
});

test('Railway works out dollars or cents from a known invoice', async () => {
  const invoice = (amountPaid) => ({ invoiceId: 'in_1', status: 'paid', periodStart: '2026-10-24T03:00:00Z', periodEnd: '2026-11-24T03:00:00Z', amountPaid });
  const answer = (amount) => () => ({ data: { workspace: { customer: { currentUsage: 8.33, invoices: [invoice(amount)] } } } });
  const known = [{ id: 'in_1', usd: 60.16 }];
  assert.equal((await read('Railway', { known }, answer(6016))).charges[0].usd, 60.16);
  assert.equal((await read('Railway', { known }, answer(60.16))).charges[0].usd, 60.16);
  await assert.rejects(read('Railway', { known }, answer(12)), /do not match/);
});

test('ElevenLabs, Fish Audio, Deepgram and Claude API answers are understood', async () => {
  const el = await read('ElevenLabs', {}, () => ({ tier: 'creator', billing_period: 'monthly_period', next_invoice: { amount_due_cents: 2200, next_payment_attempt_unix: ms('2027-01-05') / 1000 } }));
  assert.deepEqual([el.charges[0].usd, el.charges[0].billed, el.charges[0].to], [22, '2027-01-05', '2027-02-05']);
  const fish = await read('Fish Audio', { since: today() }, () => ({ days: [{ date: today(), cost_usd: '1.5', net_of_credits_usd: null }] }));
  near(total(fish.rows), 1.5);
  const dg = await read('Deepgram', { since: today() }, (u) => (u.pathname.endsWith('/projects') ? { projects: [{ project_id: 'p' }] } : { results: [{ dollars: 0.3, grouping: { line_item: 'nova' } }] }));
  near(total(dg.rows), 0.3);
  const claude = await read('Claude API', {}, () => ({ data: [{ starting_at: '2026-05-01T00:00:00Z', results: [{ amount: '123.45', description: 'x' }] }], has_more: false }));
  near(total(claude.rows), 1.2345);
});

test('a refused key gives a readable error', async () => {
  await assert.rejects(read('DeepInfra', {}, () => ({ status: 403, json: { detail: { error: 'no billing scope' } } })), /403 from api.deepinfra.com: no billing scope/);
});
