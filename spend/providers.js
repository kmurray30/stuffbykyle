// One reader per provider that publishes what it charged.
// read({ key, env, since, known }) returns any of:
//   from, rows     metered spend by day: every stored row from `from` on is replaced by `rows`
//   charges        invoices, each covering [from, to)
//   note           one line shown next to the provider
// `since` is the first day to read again, or null for everything there is.
const { iso, ms, today, addDays, addMonths, windows } = require('./dates');

async function getJson(url, { headers, body, allow = [] } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method: body ? 'POST' : 'GET',
        headers: { Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }), ...headers },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
    } catch (err) {
      if (attempt < 2) continue;
      throw new Error(`No answer from ${new URL(url).host} (${err.name})`);
    }
    if (res.ok) return res.json();
    if (allow.includes(res.status)) return null;
    const text = await res.text();
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      await new Promise((r) => setTimeout(r, Math.min(Number(res.headers.get('retry-after')) || 2 ** attempt * 2, 60) * 1000));
      continue;
    }
    let message = '';
    try {
      const j = JSON.parse(text);
      message = j.error?.message || j.detail?.error || j.detail?.message || j.message || (typeof j.error === 'string' ? j.error : '') || (typeof j.detail === 'string' ? j.detail : '');
    } catch { /* not JSON */ }
    throw new Error(`${res.status} from ${new URL(url).host}${message ? `: ${String(message).slice(0, 160)}` : ''}`);
  }
}
const bearer = (key) => ({ Authorization: `Bearer ${key}` });
const tomorrow = () => addDays(today(), 1);
const unix = (day) => ms(day) / 1000;

const openai = {
  id: 'OpenAI', env: 'OPENAI_ADMIN_KEY', where: 'platform.openai.com → Settings → Organization → Admin keys',
  async read({ key, since }) {
    const from = since || '2022-01-01';
    const rows = [];
    let page = null;
    do {
      const q = new URLSearchParams({ start_time: unix(from), end_time: unix(tomorrow()), bucket_width: '1d', limit: '180', 'group_by[]': 'line_item' });
      if (page) q.set('page', page);
      const res = await getJson(`https://api.openai.com/v1/organization/costs?${q}`, { headers: bearer(key) });
      for (const b of res.data) for (const r of b.results) rows.push({ day: iso(b.start_time * 1000), item: r.line_item, usd: Number(r.amount?.value ?? 0) });
      page = res.has_more ? res.next_page : null;
    } while (page);
    return { from, rows };
  },
};

const xai = {
  id: 'xAI', env: 'XAI_MANAGEMENT_KEY', also: 'XAI_TEAM_ID', where: 'console.x.ai → Settings → Management Keys, with billing read access',
  async read({ key, env, since }) {
    const from = since || '2024-10-01';
    const rows = [];
    const read = async (a, b) => {
      const res = await getJson(`https://management-api.x.ai/v1/billing/teams/${encodeURIComponent(env.XAI_TEAM_ID)}/usage`, {
        headers: bearer(key),
        body: { analyticsRequest: {
          timeRange: { startTime: `${a} 00:00:00`, endTime: `${b} 00:00:00`, timezone: 'Etc/GMT' },
          timeUnit: 'TIME_UNIT_DAY', values: [{ name: 'usd', aggregation: 'AGGREGATION_SUM' }], groupBy: ['description'], filters: [],
        } },
      });
      if (res.limitReached) {
        const days = (ms(b) - ms(a)) / 86400000;
        if (days <= 1) throw new Error('xAI cut the answer short');
        for (const [x, y] of windows(a, b, Math.ceil(days / 2))) await read(x, y);
        return;
      }
      for (const s of res.timeSeries || []) for (const p of s.dataPoints || []) rows.push({ day: new Date(p.timestamp).toISOString().slice(0, 10), item: (s.groupLabels || s.group || []).join(' '), usd: Number(p.values?.[0] ?? 0) });
    };
    for (const [a, b] of windows(from, tomorrow(), 30)) await read(a, b);
    return { from, rows };
  },
};

// DeepInfra totals by month. Days come from asking for one day at a time, then scaling them to the month's
// total; if it won't answer for single days, the month is spread evenly and marked as an estimate.
const deepinfra = {
  id: 'DeepInfra', env: 'DEEPINFRA_BILLING_KEY', where: 'deepinfra.com → Dashboard → API keys, a key with the billing:read scope',
  async read({ key, since }) {
    const ask = (from, to) => getJson(`https://api.deepinfra.com/payment/usage?${new URLSearchParams({ from, to })}`, { headers: bearer(key) });
    const thisMonth = today().slice(0, 7).replace('-', '.');
    const first = (await ask(thisMonth, thisMonth)).initial_month || thisMonth;
    const start = since && since.slice(0, 7).replace('-', '.') > first ? since.slice(0, 7).replace('-', '.') : first;
    const cost = (i) => (i.units * i.rate) / 100 || i.cost / 100;
    const name = (i) => i.model?.model_name || 'Usage';
    const from = `${start.replace('.', '-')}-01`;
    const rows = [];
    for (const month of (await ask(start, thisMonth)).months) {
      if (!month.total_cost) continue;
      const total = month.total_cost / 100;
      const begin = `${month.period.replace('.', '-')}-01`;
      const next = addMonths(begin, 1);
      const days = windows(begin, next < tomorrow() ? next : tomorrow(), 1);
      let daily = [];
      for (const [a, b] of days) {
        const got = (await ask(String(unix(a)), String(unix(b)))).months;
        const single = got.every((g) => { const span = g.interval.to - g.interval.fr; return (g.interval.to > 1e11 ? span / 1000 : span) <= 90000; });
        if (!single) { daily = []; break; }
        for (const g of got) for (const i of g.items) daily.push({ day: a, item: name(i), usd: cost(i) });
      }
      const sum = daily.reduce((n, r) => n + r.usd, 0);
      if (sum > total * 0.5 && sum < total * 2) for (const r of daily) rows.push({ ...r, usd: (r.usd * total) / sum });
      else {
        const items = month.items.length ? month.items : [{ cost: month.total_cost }];
        const itemSum = items.reduce((n, i) => n + cost(i), 0) || 1;
        for (const [a] of days) for (const i of items) rows.push({ day: a, item: name(i), usd: ((cost(i) / itemSum) * total) / days.length, estimated: true });
      }
    }
    return { from, rows };
  },
};

const venice = {
  id: 'Venice', env: 'VENICE_ADMIN_KEY', where: 'venice.ai → Settings → API, a key of type Admin',
  async read({ key, since }) {
    const from = since || '2024-01-01';
    const base = 'https://api.venice.ai/api/v1/billing/usage-history?';
    const rows = [];
    let q = new URLSearchParams({ startTimestamp: `${from}T00:00:00Z`, endTimestamp: `${tomorrow()}T00:00:00Z`, pageSize: '1000', currency: 'USD' });
    while (q) {
      const res = await getJson(base + q, { headers: bearer(key) });
      // Debits are negative. Only prepaid dollars: DIEM and free credits are not money spent.
      for (const r of res.data) if (r.amount < 0) rows.push({ day: r.timestamp.slice(0, 10), item: r.sku, usd: -r.amount });
      q = res.nextCursor ? new URLSearchParams({ cursor: res.nextCursor }) : null;
    }
    return { from, rows };
  },
};

const openrouter = {
  id: 'OpenRouter', env: 'OPENROUTER_MANAGEMENT_KEY', where: 'openrouter.ai → Settings → Management API keys',
  async read({ key, since }) {
    const headers = bearer(key);
    const from = since || '2024-01-01';
    const rows = [];
    let full = true;
    const read = async (a, b) => {
      const res = await getJson('https://openrouter.ai/api/v1/analytics/query', {
        headers, allow: [400, 403, 404, 422],
        body: { metrics: ['credits_usage'], dimensions: ['model'], granularity: 'day', time_range: { start: `${a}T00:00:00Z`, end: `${b}T00:00:00Z` }, limit: 1000 },
      });
      if (!res) { full = false; return; }
      if (res.data.metadata?.truncated) {
        const days = (ms(b) - ms(a)) / 86400000;
        if (days <= 1) throw new Error('OpenRouter cut the answer short');
        for (const [x, y] of windows(a, b, Math.ceil(days / 2))) await read(x, y);
        return;
      }
      for (const r of res.data.data) rows.push({ day: String(r.date__day).slice(0, 10), item: r.model, usd: Number(r.credits_usage) });
    };
    for (const [a, b] of windows(from, tomorrow(), 30)) if (full) await read(a, b);
    if (full) return { from, rows };
    // The older endpoint: the last 30 finished days only, so what is already stored stays.
    const recent = (await getJson('https://openrouter.ai/api/v1/activity', { headers })).data.map((r) => ({ day: r.date.slice(0, 10), item: r.model, usd: Number(r.usage) }));
    return { from: addDays(today(), -30), rows: recent, note: 'OpenRouter only shares the last 30 days, so history builds up from the first sync.' };
  },
};

const fish = {
  id: 'Fish Audio', env: 'FISH_BILLING_KEY', where: 'fish.audio → API keys, a key with the billing:read scope',
  async read({ key, since }) {
    const from = since || addDays(today(), -725);
    const rows = [];
    for (const [a, b] of windows(from, tomorrow(), 90)) {
      const res = await getJson(`https://api.fish.audio/v1/billing/usage?from=${a}&to=${addDays(b, -1)}&group_by=product`, { headers: bearer(key) });
      for (const d of res.days) rows.push({ day: d.date, item: 'Usage', usd: Number(d.net_of_credits_usd ?? d.cost_usd ?? 0) });
    }
    return { from, rows };
  },
};

const deepgram = {
  id: 'Deepgram', env: 'DEEPGRAM_ADMIN_KEY', where: 'console.deepgram.com → API keys, a key with the Admin role',
  async read({ key, since }) {
    const headers = { Authorization: `Token ${key}` };
    const from = since || '2025-01-01';
    const rows = [];
    for (const { project_id: id } of (await getJson('https://api.deepgram.com/v1/projects', { headers })).projects) {
      const ask = async (a, b) => (await getJson(`https://api.deepgram.com/v1/projects/${id}/billing/breakdown?start=${a}&end=${addDays(b, -1)}&grouping=line_item`, { headers })).results || [];
      for (const [a, b] of windows(from, tomorrow(), 30)) {
        if (!(await ask(a, b)).some((r) => r.dollars)) continue;
        for (const [x, y] of windows(a, b, 1)) for (const r of await ask(x, y)) rows.push({ day: x, item: r.grouping?.line_item, usd: Number(r.dollars) });
      }
    }
    return { from, rows };
  },
};

const anthropic = {
  id: 'Claude API', env: 'ANTHROPIC_ADMIN_KEY', where: 'platform.claude.com → Settings → Admin keys (needs an organization; separate from the Claude subscription)',
  async read({ key, since }) {
    const from = since || '2024-01-01';
    const rows = [];
    let page = null;
    do {
      const q = new URLSearchParams({ starting_at: `${from}T00:00:00Z`, bucket_width: '1d', limit: '31', 'group_by[]': 'description' });
      if (page) q.set('page', page);
      const res = await getJson(`https://api.anthropic.com/v1/organizations/cost_report?${q}`, { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } });
      for (const b of res.data) for (const r of b.results) rows.push({ day: b.starting_at.slice(0, 10), item: r.model || r.description, usd: Number(r.amount) / 100 });
      page = res.has_more ? res.next_page : null;
    } while (page);
    return { from, rows };
  },
};

// ElevenLabs shows the next invoice but no old ones, so each is kept as its day comes.
const elevenlabs = {
  id: 'ElevenLabs', env: 'ELEVENLABS_KEY', where: 'elevenlabs.io → Developers → API keys, a key with User read access',
  async read({ key }) {
    const s = await getJson('https://api.elevenlabs.io/v1/user/subscription', { headers: { 'xi-api-key': key } });
    const months = { monthly_period: 1, '3_month_period': 3, '6_month_period': 6, annual_period: 12 }[s.billing_period] || 1;
    const next = s.next_invoice;
    const day = next?.next_payment_attempt_unix && iso(next.next_payment_attempt_unix * 1000);
    return {
      charges: day ? [{ id: `next-${day}`, item: `${s.tier} plan`, usd: next.amount_due_cents / 100, billed: day, from: day, to: addMonths(day, months) }] : [],
      note: `On the ${s.tier} plan. Its past invoices can't be read, so enter them by hand${day ? `, cancelled from ${day}: that invoice ($${(next.amount_due_cents / 100).toFixed(2)}) and later ones are added here` : ''}.`,
    };
  },
};

const railway = {
  id: 'Railway', env: 'RAILWAY_ACCOUNT_TOKEN', also: 'RAILWAY_WORKSPACE_ID', where: 'railway.com → Account Settings → Tokens, with no workspace selected',
  async read({ key, env, known }) {
    const res = await getJson('https://backboard.railway.com/graphql/v2', {
      headers: bearer(key),
      body: {
        query: 'query($id: String!) { workspace(workspaceId: $id) { customer { currentUsage billingPeriod { start end } invoices { invoiceId status periodStart periodEnd amountPaid } } } }',
        variables: { id: env.RAILWAY_WORKSPACE_ID },
      },
    });
    if (res.errors?.length) throw new Error(`Railway: ${String(res.errors[0].message).slice(0, 160)}`);
    const c = res.data.workspace.customer;
    // Its docs don't say whether amountPaid is dollars or cents; an invoice we already know settles it.
    const pair = c.invoices.map((i) => [i.amountPaid, known.find((k) => k.id === i.invoiceId)?.usd]).find(([a, b]) => a && b);
    const ratio = pair ? pair[0] / pair[1] : 1;
    const unit = Math.abs(ratio - 100) < 1 ? 100 : 1;
    if (Math.abs(ratio / unit - 1) > 0.01) throw new Error('Railway invoice amounts do not match the ones on file');
    return {
      charges: c.invoices.filter((i) => i.status === 'paid' && i.amountPaid).map((i) => {
        const from = new Date(i.periodStart).toISOString().slice(0, 10);
        const to = new Date(i.periodEnd).toISOString().slice(0, 10);
        return { id: i.invoiceId, item: 'Invoice', usd: i.amountPaid / unit, billed: to, from, to };
      }),
      note: `$${Number(c.currentUsage).toFixed(2)} of usage so far this billing period, not invoiced yet.`,
    };
  },
};

module.exports = [openai, xai, deepinfra, venice, openrouter, fish, deepgram, elevenlabs, anthropic, railway];
