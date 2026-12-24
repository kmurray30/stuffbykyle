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

## Adding a public project

To add a project, copy one of the `<a class="card">` blocks in `index.html` and drop an 800×500
thumbnail (SVG, PNG or JPG; real screenshots for the open sites, drawings for the password-gated ones) into `thumbs/`.
