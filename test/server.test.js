const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const PW = 'correct-horse-battery';
const LINKS = JSON.stringify([
  { name: 'Secret <b>', description: 'd', url: 'https://private.example', art: 'pairs' },
  { name: 'Bad', url: 'javascript:alert(1)' },
]);
const procs = [];
function boot(env) {
  const p = spawn(process.execPath, [path.join(__dirname, '../server.js')], { env: { PATH: process.env.PATH, PORT: '0', ...env } });
  procs.push(p);
  return new Promise((resolve) => p.stdout.on('data', (d) => {
    const m = /Listening on (\d+)/.exec(d);
    if (m) resolve(`http://127.0.0.1:${m[1]}`);
  }));
}
const login = (base, password, ip = '1.1.1.1') => fetch(`${base}/admin/login`, {
  method: 'POST', redirect: 'manual', headers: { 'x-real-ip': ip }, body: new URLSearchParams({ password }),
});

let on, locked;
before(async () => { [on, locked] = await Promise.all([boot({ ADMIN_PASSWORD: PW, ADMIN_LINKS: LINKS }), boot({ ADMIN_PASSWORD: 'short', ADMIN_LINKS: LINKS })]); });
after(() => procs.forEach((p) => p.kill()));

test('public files are served, everything else is not', async () => {
  for (const p of ['/', '/style.css', '/favicon.svg', '/thumbs/lingo.jpg']) assert.equal((await fetch(on + p)).status, 200, p);
  for (const p of ['/server.js', '/package.json', '/.git/config', '/thumbs/..%2fserver.js', '/nope']) assert.equal((await fetch(on + p)).status, 404, p);
  const etag = (await fetch(on)).headers.get('etag');
  assert.equal((await fetch(on, { headers: { 'if-none-match': etag } })).status, 304);
});

test('links show only after signing in', async () => {
  assert.doesNotMatch(await (await fetch(`${on}/admin`)).text(), /private\.example/);
  const res = await login(on, PW);
  assert.equal(res.status, 303);
  const set = res.headers.get('set-cookie');
  assert.match(set, /HttpOnly; Secure; SameSite=Lax/);
  const cookie = set.split(';')[0];
  const html = await (await fetch(`${on}/admin`, { headers: { cookie } })).text();
  assert.match(html, /class="card secret" href="https:\/\/private\.example"/);
  const cards = (s) => s.match(/<a class="card"/g).length;
  assert.equal(cards(html), cards(await (await fetch(on)).text()), 'every public card is on /admin too');
  assert.doesNotMatch(html, /<b>|javascript:/);
  const [, sig] = cookie.split('.');
  for (const bad of [`admin_session=9999999999999.${sig}`, `${cookie}x`, 'admin_session=', 'admin_session=.']) {
    assert.doesNotMatch(await (await fetch(`${on}/admin`, { headers: { cookie: bad } })).text(), /private\.example/, bad);
  }
});

test('wrong passwords are throttled per address', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await login(on, 'wrong', '2.2.2.2')).status, 401);
  assert.equal((await login(on, PW, '2.2.2.2')).status, 429);
  assert.equal((await login(on, PW, '3.3.3.3')).status, 303);
});

test('stays locked without a long enough password', async () => {
  assert.equal((await fetch(`${locked}/admin`)).status, 503);
  assert.equal((await login(locked, 'short')).status, 503);
  assert.equal((await fetch(locked)).status, 200);
});
