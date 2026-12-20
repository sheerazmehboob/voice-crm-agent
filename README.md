# Voice CRM Agent

Speak a request ("create a contact named Ada Lovelace", "show me the open leads") and an agent operates the public EspoCRM demo for you: it reads the screen, clicks, types and navigates, then answers out loud.

## Run it

```bash
npm install
npx playwright-core install chromium     # or set CHROME_PATH to a local Chrome
cp .env.example .env                      # add GEMINI_API_KEY (free) or ANTHROPIC_API_KEY
export $(grep -v '^#' .env | xargs) && npm start
```

Open http://localhost:3000 in Chrome or Edge (voice input uses the browser's speech recognition; typing works everywhere).
`npm test` runs an offline test of the perception and action layer in a real browser against a mock CRM page.

## How it works

1. The browser captures speech and sends text to the server.
2. The server drives a headless Chromium (Playwright) that is logged into EspoCRM.
3. After each action the page is reduced to a numbered list of visible interactive elements plus the visible text. The model never receives raw HTML.
4. The model (Gemini by default, or Claude) calls tools (`click`, `type`, `select_option`, `press_key`, `go_to`, `read_page`, `finish`) until it can answer. The answer is spoken back.
5. A live screenshot stream shows the agent working.

## Safety and cost

- Destructive clicks (delete, merge, mass update) are blocked until the user confirms by voice in the next turn.
- Navigation is limited to hash routes inside the CRM.
- One request at a time, a per-IP hourly limit, 14 actions per request, and only the latest page snapshot is kept in the model context.

## Deploy

`render.yaml` and the `Dockerfile` deploy it as a single web service. Set `GEMINI_API_KEY` (or `ANTHROPIC_API_KEY`) as a secret.
