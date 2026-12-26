// Days are UTC "YYYY-MM-DD" strings, because that is how the providers bill.
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const ms = (day) => Date.parse(`${day}T00:00:00Z`);
const today = () => iso(Date.now());
const addDays = (day, n) => iso(ms(day) + n * DAY);
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(ms(s)) && iso(ms(s)) === s;

/** The date n months after `day`, clamped to the month's last day (Jan 31 + 1 = Feb 28). */
function addMonths(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return iso(Date.UTC(y, m - 1 + n, Math.min(d, last)));
}

/** [from, to) cut into pieces of at most `size` days. */
function windows(from, to, size) {
  const out = [];
  for (let a = from; a < to; a = addDays(a, size)) out.push([a, addDays(a, size) < to ? addDays(a, size) : to]);
  return out;
}

module.exports = { iso, ms, today, addDays, addMonths, isDay, windows };
