// The Spend page. All sums happen here, from one download of every day, so changing the window is instant.
const $ = (id) => document.getElementById(id);
const DAY = 86400000;
const ms = (day) => Date.parse(`${day}T00:00:00Z`);
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const addDays = (day, n) => iso(ms(day) + n * DAY);
const daysBetween = (a, b) => Math.round((ms(b) - ms(a)) / DAY);
const money = (n) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: n && Math.abs(n) < 0.1 ? 4 : 2 });
const date = (day, opts = { month: 'short', day: 'numeric', year: 'numeric' }) => new Date(ms(day)).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' });

/** An element; text always goes in as text, never as HTML. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.filter((c) => c != null));
  return node;
}
function svg(tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

const RANGES = [['1d', '1D', 1], ['1w', '1W', 7], ['1m', '1M', 30], ['3m', '3M', 90], ['1y', '1Y', 365], ['all', 'All time'], ['custom', 'Custom']];
const saved = (() => { try { return JSON.parse(localStorage.spend || '{}'); } catch { return {}; } })();
const view = { range: '1m', mode: 'billed', from: '', to: '', ...saved };
const open = new Set();
let data;
let editing = null;

/** Every cost as { p: provider, d: day, i: item, usd, est }. */
function costs() {
  const out = data.usage.map(([p, d, i, usd, est]) => ({ p, d, i, usd, est: !!est }));
  for (const c of data.charges) {
    const n = view.mode === 'spread' ? Math.max(1, daysBetween(c.from, c.to)) : 1;
    if (n === 1) out.push({ p: c.provider, d: view.mode === 'spread' ? c.from : c.billed, i: c.item || 'Payment', usd: c.usd });
    else for (let k = 0; k < n; k++) {
      const d = addDays(c.from, k);
      if (d > data.today) break;
      out.push({ p: c.provider, d, i: c.item || 'Payment', usd: c.usd / n });
    }
  }
  return out;
}

function windowOf(all) {
  const first = all.reduce((m, c) => (c.d < m ? c.d : m), data.today);
  if (view.range === 'all') return [first, data.today];
  if (view.range === 'custom') {
    const from = view.from || first;
    const to = view.to || data.today;
    return from <= to ? [from, to] : [to, from];
  }
  return [addDays(data.today, 1 - RANGES.find(([id]) => id === view.range)[2]), data.today];
}

/** [{ from, to, usd, by: Map }], one per day, week or month depending on how long the window is. */
function buckets(from, to, costs) {
  const length = daysBetween(from, to) + 1;
  const start = length <= 62 ? (d) => d : length <= 400 ? (d) => addDays(d, -((new Date(ms(d)).getUTCDay() + 6) % 7)) : (d) => `${d.slice(0, 7)}-01`;
  const map = new Map();
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const k = start(d);
    if (map.has(k)) map.get(k).to = d;
    else map.set(k, { from: d, to: d, usd: 0, by: new Map() });
  }
  for (const c of costs) {
    const b = map.get(start(c.d));
    b.usd += c.usd;
    b.by.set(c.p, (b.by.get(c.p) || 0) + c.usd);
  }
  return [...map.values()];
}

const span = (b) => (b.from === b.to ? date(b.from) : `${date(b.from, b.from.slice(0, 4) === b.to.slice(0, 4) ? { month: 'short', day: 'numeric' } : undefined)} – ${date(b.to)}`);

function showTip(b, x, y) {
  const rows = [...b.by].sort((a, c) => c[1] - a[1]);
  const shown = rows.slice(0, 8);
  const rest = rows.slice(8).reduce((n, r) => n + r[1], 0);
  $('tip').replaceChildren(el('strong', {}, money(b.usd)), el('span', {}, span(b)),
    ...shown.map(([p, usd]) => el('div', {}, el('b', {}, money(usd)), ` ${p}`)), rest ? el('div', {}, el('b', {}, money(rest)), ' everything else') : null);
  $('tip').hidden = false;
  const w = $('tip').offsetWidth;
  const h = $('tip').offsetHeight;
  $('tip').style.left = `${Math.max(8, Math.min(x + 14, innerWidth - w - 8))}px`;
  $('tip').style.top = `${Math.max(8, y - h - 14)}px`;
}
const hideTip = () => { $('tip').hidden = true; };

function niceStep(max) {
  const p = 10 ** Math.floor(Math.log10(max / 4));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => max / s <= 4) || 10 * p;
}

function drawChart(from, to, costs) {
  hideTip();
  const bars = buckets(from, to, costs);
  const max = Math.max(0, ...bars.map((b) => b.usd));
  if (bars.length < 2 || max <= 0) return $('chart').replaceChildren();
  const W = Math.max(300, $('chart').clientWidth);
  const H = 240;
  const left = 56;
  const bottom = 26;
  const top = 10;
  const step = niceStep(max);
  const high = Math.ceil(max / step) * step;
  const y = (v) => top + (H - top - bottom) * (1 - v / high);
  const slot = (W - left) / bars.length;
  const width = Math.min(24, Math.max(1, slot - 2));
  const chart = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': `Spend from ${date(from)} to ${date(to)}` });
  const label = (x, yy, text, anchor) => { const t = svg('text', { x, y: yy, 'text-anchor': anchor }); t.textContent = text; chart.append(t); };
  for (let v = 0; v <= high + step / 2; v += step) {
    chart.append(svg('line', { x1: left, x2: W, y1: y(v), y2: y(v), class: v ? 'gridline' : 'axis' }));
    label(left - 8, y(v) + 4, `$${v.toLocaleString('en-US', { maximumFractionDigits: 4 })}`, 'end');
  }
  const monthly = daysBetween(from, to) + 1 > 400;
  const every = Math.ceil(bars.length / Math.max(2, Math.floor((W - left) / 78)));
  bars.forEach((b, n) => {
    const x = left + n * slot;
    const h = Math.max(0, y(0) - y(Math.max(0, b.usd)));
    const r = Math.min(4, width / 2, h);
    const bx = x + (slot - width) / 2;
    if (h > 0) chart.append(svg('path', { class: 'mark', d: `M${bx} ${y(0)}V${y(0) - h + r}q0 ${-r} ${r} ${-r}h${width - 2 * r}q${r} 0 ${r} ${r}V${y(0)}Z` }));
    const hit = svg('rect', { x, y: top, width: slot, height: H - top - bottom, class: 'hit', tabindex: bars.length <= 62 ? 0 : -1, role: 'img', 'aria-label': `${span(b)}: ${money(b.usd)}` });
    hit.addEventListener('pointermove', (e) => showTip(b, e.clientX, e.clientY));
    hit.addEventListener('pointerleave', hideTip);
    hit.addEventListener('focus', () => { const box = hit.getBoundingClientRect(); showTip(b, box.left + slot / 2, box.top + y(b.usd)); });
    hit.addEventListener('blur', hideTip);
    chart.append(hit);
    if (n % every === 0 && x + slot / 2 < W - 20) label(x + slot / 2, H - 8, date(b.from, monthly ? { month: 'short', year: 'numeric' } : { month: 'short', day: 'numeric' }), 'middle');
  });
  const table = el('details', {}, el('summary', {}, 'Show as a table'), el('div', { class: 'scroll' }, el('table', {},
    ...bars.filter((b) => b.usd).reverse().map((b) => el('tr', {}, el('td', {}, span(b)), el('td', { class: 'num' }, money(b.usd)))))));
  $('chart').replaceChildren(chart, table);
}

function sumBy(list, key) {
  const m = new Map();
  for (const c of list) m.set(c[key], (m.get(c[key]) || 0) + c.usd);
  return [...m].sort((a, b) => b[1] - a[1]);
}

function drawProviders(inside, total) {
  const list = sumBy(inside, 'p');
  const max = Math.max(...list.map(([, usd]) => usd), 0);
  if (!list.length) return $('providers').replaceChildren(el('p', {}, 'Nothing recorded in this window.'));
  $('providers').replaceChildren(...list.map(([p, usd]) => {
    const mine = inside.filter((c) => c.p === p);
    const bar = el('i', { class: 'fill' });
    bar.style.width = `${max > 0 ? Math.max(0, (usd / max) * 100) : 0}%`;
    const row = el('details', { class: 'row', open: open.has(p) },
      el('summary', {}, el('span', { class: 'name' }, p), el('span', { class: 'track' }, bar), el('span', { class: 'num' }, money(usd)), el('span', { class: 'share' }, !(total > 0) ? '' : usd > 0 && usd / total < 0.01 ? '<1%' : `${Math.round((usd / total) * 100)}%`)),
      el('table', {}, ...sumBy(mine, 'i').map(([i, n]) => el('tr', {}, el('td', {}, i), el('td', { class: 'num' }, money(n))))),
      mine.some((c) => c.est) ? el('p', {}, 'This provider only gives monthly totals, so its days are an even split.') : null);
    row.addEventListener('toggle', () => (row.open ? open.add(p) : open.delete(p)));
    return row;
  }));
}

function draw() {
  try { localStorage.spend = JSON.stringify(view); } catch { /* private window */ }
  for (const b of $('ranges').children) b.setAttribute('aria-pressed', b.dataset.id === view.range);
  $('custom').hidden = view.range !== 'custom';
  $('mode').value = view.mode;
  const all = costs();
  const [from, to] = windowOf(all);
  $('from').value = view.from || from;
  $('to').value = view.to || to;
  const inside = all.filter((c) => c.d >= from && c.d <= to);
  const total = inside.reduce((n, c) => n + c.usd, 0);
  $('total').textContent = money(total);
  const length = daysBetween(from, to) + 1;
  const earlier = addDays(from, -length);
  const known = all.some((c) => c.d <= earlier); // no comparison with days from before the records start
  const before = all.filter((c) => c.d >= earlier && c.d < from).reduce((n, c) => n + c.usd, 0);
  $('compare').textContent = `${span({ from, to })} (UTC)${known ? ` · ${money(before)} in the ${length === 1 ? 'day' : `${length} days`} before` : ''}`;
  const has = new Set(all.map((c) => c.p));
  const gaps = data.providers.filter((p) => p.state !== 'ok' && !has.has(p.name)).map((p) => p.name);
  const stale = data.providers.filter((p) => ['key', 'error'].includes(p.state) && has.has(p.name)).map((p) => p.name);
  $('gaps').textContent = [gaps.length && `Not in this total yet: ${gaps.join(', ')}.`, stale.length && `Not updating by itself: ${stale.join(', ')}.`].filter(Boolean).join(' ');
  drawChart(from, to, inside);
  drawProviders(inside, total);
}

const CADENCE = { monthly: 'monthly', yearly: 'yearly', quarterly: 'every 3 months', once: 'once' };
function drawEntries() {
  $('entries').replaceChildren(...data.entries.map((e) => el('tr', {},
    el('td', {}, el('strong', {}, e.provider), e.item ? ` ${e.item}` : ''), el('td', { class: 'num' }, money(e.usd)), el('td', {}, CADENCE[e.cadence]),
    el('td', {}, `${e.cadence === 'once' ? 'on' : 'since'} ${date(e.start)}${e.end ? `, until ${date(e.end)}` : ''}`),
    el('td', { class: 'num' },
      el('button', { type: 'button', class: 'link', onclick: () => edit(e) }, 'Edit'), ' ',
      el('button', { type: 'button', class: 'link', onclick: () => confirm(`Delete ${e.provider} ${e.item}?`) && post('delete', { id: e.id }) }, 'Delete')))));
  $('names').replaceChildren(...[...new Set([...data.providers.map((p) => p.name), ...data.entries.map((e) => e.provider)])].map((value) => el('option', { value })));
}
function edit(e) {
  editing = e?.id ?? null;
  const form = $('entry');
  form.reset();
  if (e) for (const k of ['provider', 'item', 'usd', 'cadence', 'start', 'end']) form.elements[k].value = e[k] ?? '';
  $('save').textContent = e ? 'Save' : 'Add';
  $('cancel').hidden = !e;
  $('entry-error').textContent = '';
  if (e) form.elements.provider.focus();
}

const STATE = { ok: '● Connected', error: '▲ Failed', key: '○ Needs a key', waiting: '… Reading', manual: '✎ By hand' };
function drawStatus() {
  const paid = new Set(data.entries.map((e) => e.provider));
  $('status').replaceChildren(...data.providers.map((p) => {
    const about = p.state === 'key' ? `Set ${p.need.join(' and ')} in Railway. Get it at ${p.where}.`
      : p.state === 'manual' ? `${p.where || ''}${paid.has(p.name) ? ' Entered above.' : ' Nothing entered yet.'}`
        : [p.error, p.note, p.synced && `Last read ${new Date(p.synced).toLocaleString()}.`].filter(Boolean).join(' ');
    return el('tr', {}, el('td', {}, el('strong', {}, p.name)), el('td', { class: `state ${p.state}` }, STATE[p.state]), el('td', {}, about));
  }));
  $('sync').disabled = data.syncing;
  $('sync').textContent = data.syncing ? 'Reading…' : 'Read again now';
}

let timer;
function show(next) {
  data = next;
  $('loading').hidden = true;
  $('spend').hidden = false;
  draw();
  drawEntries();
  drawStatus();
  clearTimeout(timer);
  if (data.syncing) timer = setTimeout(load, 4000);
}
async function request(path, body) {
  const res = await fetch(`/admin/spend/${path}`, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.redirected || !(res.headers.get('content-type') || '').includes('json')) { location.href = '/admin'; throw new Error('Signed out'); }
  const json = await res.json();
  if (!res.ok) throw new Error(json.error);
  return json;
}
const load = () => request('data').then(show).catch((err) => { $('loading').hidden = false; $('loading').textContent = `Could not load: ${err.message}`; });
const post = (path, body) => request(path, body).then((next) => { show(next); return true; }).catch((err) => { $('entry-error').textContent = err.message; });

$('ranges').append(...RANGES.map(([id, name]) => el('button', { type: 'button', 'data-id': id, onclick: () => { view.range = id; draw(); } }, name)));
for (const id of ['from', 'to']) $(id).addEventListener('change', () => { view[id] = $(id).value; draw(); });
$('mode').addEventListener('change', () => { view.mode = $('mode').value; draw(); });
$('sync').addEventListener('click', () => post('sync', {}));
$('cancel').addEventListener('click', () => edit(null));
$('entry').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (await post('save', { ...Object.fromEntries(new FormData(e.target)), id: editing })) edit(null);
});
let resize;
addEventListener('resize', () => { clearTimeout(resize); resize = setTimeout(() => data && draw(), 150); });
load();
