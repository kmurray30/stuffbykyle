# stuffbykyle

A landing site linking to everything I've built, plus a password-protected `/admin` page for private ones.
`index.html`, `style.css`, `favicon.svg` and `thumbs/` are the public page. `server.js` serves them and handles
`/admin`. Node 22+, no dependencies, no build step.

    ADMIN_PASSWORD=local-test-password npm start     # http://localhost:8080
    npm test

On Railway, Railpack sees `package.json` and runs `npm start`. Only the files listed above are served.

## Admin

This repo is public, so the private links live in the service's Railway variables, never in the code:

| Variable | What |
|---|---|
| `ADMIN_PASSWORD` | At least 12 characters. `/admin` stays locked without it. Changing it signs every device out. |
| `ADMIN_LINKS` | JSON array of cards: `[{"name":"…","description":"…","url":"https://…","art":"pairs"}]`. `art` is `pairs` or `portfolio`. |

Signed in, `/admin` shows these as green "secret" cards, followed by every card from `index.html`.
Each linked site keeps its own login; `/admin` only hides the links.

## Spend

`/admin/spend` adds up what every API, subscription and server costs. `spend/providers.js` has one reader per
provider that publishes its billing, each switched on by its key in the Railway variables (the page lists which,
and where to get it). Everything is read again at start and every 6 hours. Other payments are typed in on the page.

| Variable | What |
|---|---|
| `DATA_DIR` | Where `spend.db` lives. On Railway this must be the mounted volume, or the data is lost on every deploy. Default `./data`. |
| `SPEND_SEED` | Optional starting data, added once per id: `{"entries":[{"seed":"id","provider":"…","item":"…","usd":20,"cadence":"monthly","start":"2026-01-01"}],"charges":[{"provider":"…","id":"…","item":"…","usd":5,"billed":"…","from":"…","to":"…"}],"manual":[{"name":"…","note":"…"}]}`. `manual` lists providers that can only be typed in. |

Days are UTC. Metered providers count usage, so credit top-ups must not be entered as well.

## Adding a public project

To add a project, copy one of the `<a class="card">` blocks in `index.html` and drop an 800×500
thumbnail (SVG, PNG or JPG; real screenshots for the open sites, drawings for the password-gated ones) into `thumbs/`.
