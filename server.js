// Serves the public landing page and a password-protected /admin page.
// This repo is public: private links belong in ADMIN_LINKS, not in here.
const { createHash, createHmac, scryptSync, timingSafeEqual } = require('node:crypto');
const { readFileSync, readdirSync } = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createSpend } = require('./spend');
const { spendPage } = require('./spend/page');

const PASSWORD = process.env.ADMIN_PASSWORD || '';
const READY = PASSWORD.length >= 12;
const COOKIE = 'admin_session';
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_IP = 5;
const MAX_FAILURES_TOTAL = 30;

// ---- Public files: loaded once, so nothing outside this list can be served ----
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png',
};
const files = new Map();
for (const name of ['index.html', 'style.css', 'favicon.svg', ...readdirSync(path.join(__dirname, 'thumbs')).map((f) => `thumbs/${f}`)]) {
  const type = TYPES[path.extname(name)];
  if (!type) continue;
  const body = readFileSync(path.join(__dirname, name));
  files.set(`/${name}`, { body, type, etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 20)}"` });
}
files.set('/', files.get('/index.html'));

// The homepage's own cards, reused on /admin so index.html stays the only list of public projects.
const publicCards = /<main class="grid">\n([\s\S]*?)\n\s*<\/main>/.exec(files.get('/').body.toString())?.[1];
if (!publicCards) throw new Error('No <main class="grid"> cards found in index.html');

// ---- Sessions: "<expiry>.<signature>", keyed by the password so changing it signs everyone out ----
const key = READY ? scryptSync(PASSWORD, 'stuffbykyle-admin-v1', 32) : null;
const sign = (s) => createHmac('sha256', key).update(s).digest('base64url');
const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

function signedIn(req) {
  if (!READY) return false;
  const pair = (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`));
  const [expires, signature] = (pair || '').slice(COOKIE.length + 1).split('.');
  return !!expires && !!signature && same(signature, sign(expires)) && Number(expires) > Date.now();
}
const setCookie = (value, maxAge) => `${COOKIE}=${value}; Path=/admin; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

// ---- Throttling, per address and overall ----
const failures = new Map();
function throttled(ip) {
  const cutoff = Date.now() - WINDOW_MS;
  let total = 0;
  for (const [addr, times] of failures) {
    const recent = times.filter((t) => t > cutoff);
    if (recent.length) failures.set(addr, recent); else failures.delete(addr);
    total += recent.length;
  }
  return (failures.get(ip)?.length ?? 0) >= MAX_FAILURES_PER_IP || total >= MAX_FAILURES_TOTAL;
}
// Railway's edge sets X-Real-IP itself.
const clientIp = (req) => req.headers['x-real-ip'] || req.socket.remoteAddress;

// ---- Admin pages ----
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function loadLinks() {
  try {
    return JSON.parse(process.env.ADMIN_LINKS || '[]').filter((l) => l.name && /^https:\/\//.test(l.url));
  } catch {
    console.error('ADMIN_LINKS is not a valid JSON array; showing no cards.');
    return [];
  }
}
const links = loadLinks();

const spend = createSpend({ dir: process.env.DATA_DIR || path.join(__dirname, 'data') });
const spendScript = readFileSync(path.join(__dirname, 'spend/client.js'));

const art = (inner) => `<svg class="thumb" viewBox="0 0 800 500" aria-hidden="true"><rect width="800" height="500" fill="#10211f"/><g stroke="#fff" stroke-opacity=".08" stroke-width="2"><path d="M0 125H800M0 250H800M0 375H800M200 0V500M400 0V500M600 0V500"/></g>${inner}</svg>`;
const ART = {
  pairs: art(`<path d="M60 270L150 235L240 250L330 170L420 110L510 150L600 205L740 225V265L600 285L510 345L420 390L330 325L240 280L150 285L60 280Z" fill="#ffd28a" fill-opacity=".14"/><g fill="none" stroke-width="10" stroke-linejoin="round" stroke-linecap="round"><path d="M60 270L150 235L240 250L330 170L420 110L510 150L600 205L740 225" stroke="#5fe0b0"/><path d="M60 280L150 285L240 280L330 325L420 390L510 345L600 285L740 265" stroke="#ff8f70"/></g>`),
  spend: art(`<g fill="#5fe0b0"><rect x="150" y="300" width="60" height="110" rx="8"/><rect x="240" y="240" width="60" height="170" rx="8"/><rect x="330" y="275" width="60" height="135" rx="8"/><rect x="420" y="180" width="60" height="230" rx="8"/><rect x="510" y="215" width="60" height="195" rx="8"/></g><rect x="600" y="100" width="60" height="310" rx="8" fill="#ffd28a"/>`),
  portfolio: art(`<g fill="none" stroke-width="58"><circle cx="400" cy="250" r="130" stroke="#5fe0b0" pathLength="100" stroke-dasharray="46 54"/><circle cx="400" cy="250" r="130" stroke="#ffd28a" pathLength="100" stroke-dasharray="26 74" stroke-dashoffset="-48"/><circle cx="400" cy="250" r="130" stroke="#ff8f70" pathLength="100" stroke-dasharray="22 78" stroke-dashoffset="-76"/></g>`),
};

const page = (title, main, head = '') => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>${title} · Stuff by Kyle</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600;9..144,800&amp;family=Inter:wght@400;500;600&amp;display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/style.css">${head}
</head>
<body>
  <div class="wrap">
${main}
  </div>
</body>
</html>
`;

const loginPage = (error) => page('Sign in', `    <header><h1>Admin<span>.</span></h1></header>
    <main class="login">
      ${READY ? `<form method="post" action="/admin/login">
        <label for="password">Password</label>
        <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
        <button class="btn">Sign in</button>
      </form>` : '<p>Locked. Set ADMIN_PASSWORD (12 or more characters) to turn this page on.</p>'}
      ${error ? `<p class="error" role="alert">${error}</p>` : ''}
    </main>`);

const adminPage = () => page('Admin', `    <header class="bar">
      <h1>Admin<span>.</span></h1>
      <form method="post" action="/admin/logout"><button class="btn">Sign out</button></form>
    </header>
    <main class="grid">
      <a class="card secret" href="/admin/spend">
        ${ART.spend}
        <div class="body">
          <h2>Spend</h2>
          <p>What every API, subscription and server costs, by provider and over any stretch of time.</p>
          <div class="meta"><span class="url">Open Spend →</span><span class="tag">secret</span></div>
        </div>
      </a>
${links.map((l) => `      <a class="card secret" href="${esc(l.url)}">
        ${Object.hasOwn(ART, l.art) ? ART[l.art] : art('')}
        <div class="body">
          <h2>${esc(l.name)}</h2>
          <p>${esc(l.description)}</p>
          <div class="meta"><span class="url">Open ${esc(l.name)} →</span><span class="tag">secret</span></div>
        </div>
      </a>`).join('\n')}
${publicCards}
    </main>`);

// ---- Routing ----
const ADMIN_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

async function readBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) return null;
  }
  return body;
}

async function handle(req, res) {
  const pathname = req.url.split('?')[0];
  const read = req.method === 'GET' || req.method === 'HEAD';
  const send = (status, headers, body) => {
    res.writeHead(status, { 'X-Content-Type-Options': 'nosniff', 'Content-Length': Buffer.byteLength(body), ...headers });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  const toAdmin = (headers) => send(303, { Location: '/admin', 'Cache-Control': 'no-store', ...headers }, '');

  if (pathname === '/admin' && read) {
    return signedIn(req) ? send(200, ADMIN_HEADERS, adminPage()) : send(READY ? 200 : 503, ADMIN_HEADERS, loginPage());
  }
  if (pathname === '/admin/login' && req.method === 'POST') {
    if (!READY) return send(503, ADMIN_HEADERS, loginPage());
    const body = await readBody(req);
    if (body === null) return send(413, { ...ADMIN_HEADERS, Connection: 'close' }, loginPage('That was too long.'));
    const form = new URLSearchParams(body);
    const ip = clientIp(req);
    if (throttled(ip)) return send(429, ADMIN_HEADERS, loginPage('Too many attempts. Try again in 15 minutes.'));
    if (!same(form.get('password') ?? '', PASSWORD)) {
      failures.set(ip, [...(failures.get(ip) ?? []), Date.now()]);
      return send(401, ADMIN_HEADERS, loginPage('That password is not right.'));
    }
    failures.delete(ip);
    const expires = String(Date.now() + SESSION_SECONDS * 1000);
    return toAdmin({ 'Set-Cookie': setCookie(`${expires}.${sign(expires)}`, SESSION_SECONDS) });
  }
  if (pathname === '/admin/logout' && req.method === 'POST') return toAdmin({ 'Set-Cookie': setCookie('', 0) });
  if (pathname.startsWith('/admin/spend') && signedIn(req)) {
    const json = (status, value) => send(status, { ...ADMIN_HEADERS, 'Content-Type': 'application/json' }, JSON.stringify(value));
    if (read && pathname === '/admin/spend') return send(200, ADMIN_HEADERS, page('Spend', spendPage, '\n  <script src="/admin/spend/client.js" defer></script>'));
    if (read && pathname === '/admin/spend/client.js') return send(200, { ...ADMIN_HEADERS, 'Content-Type': 'text/javascript; charset=utf-8' }, spendScript);
    if (read && pathname === '/admin/spend/data') return json(200, spend.data());
    if (req.method === 'POST' && req.headers['content-type'] === 'application/json') {
      const body = await readBody(req);
      try {
        if (pathname === '/admin/spend/save') spend.store.saveEntry(JSON.parse(body));
        else if (pathname === '/admin/spend/delete') spend.store.deleteEntry(JSON.parse(body).id);
        else if (pathname === '/admin/spend/sync') spend.sync();
        else return json(404, { error: 'Not found' });
      } catch (err) {
        return json(400, { error: err.message });
      }
      return json(200, spend.data());
    }
  }
  if (read && pathname.startsWith('/admin/')) return toAdmin();

  const file = read && files.get(pathname);
  if (!file) return send(404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
  const headers = { 'Content-Type': file.type, ETag: file.etag, 'Cache-Control': 'no-cache' };
  if (req.headers['if-none-match']?.includes(file.etag)) {
    res.writeHead(304, headers);
    return res.end();
  }
  return send(200, headers, file.body);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});
server.listen(process.env.PORT || 8080, () => {
  spend.start();
  console.log(`Listening on ${server.address().port}; admin ${READY ? 'on' : 'locked (ADMIN_PASSWORD missing or under 12 characters)'}`);
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
