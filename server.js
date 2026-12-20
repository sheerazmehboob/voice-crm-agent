const express = require('express');
const { chromium } = require('playwright-core');
const Anthropic = require('@anthropic-ai/sdk');
const { GeminiClient } = require('./gemini');
const { CrmAgent } = require('./agent');

const BASE = (process.env.ESPO_URL || 'https://demo.us.espocrm.com/').replace(/\/?$/, '/');
const PROVIDER = process.env.PROVIDER || (process.env.GEMINI_API_KEY ? 'gemini' : 'anthropic');
const MODEL = process.env.MODEL || (PROVIDER === 'gemini' ? 'gemini-3.7-flash' : 'claude-sonnet-5-5');
const PORT = process.env.PORT || 3000;
const HOURLY_LIMIT = Number(process.env.HOURLY_LIMIT || 30); // per IP, protects the API budget

const app = express();
app.use(express.static('public'));
let page, agent, busy = false, shot = null;
const hits = new Map();

async function boot() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  page = await ctx.newPage();
  agent = new CrmAgent({ page, anthropic: PROVIDER === 'gemini' ? new GeminiClient(process.env.GEMINI_API_KEY) : new Anthropic(), baseUrl: BASE, model: MODEL });
  await agent.login(process.env.ESPO_USER, process.env.ESPO_PASS);
  setInterval(async () => { try { shot = await page.screenshot({ type: 'jpeg', quality: 60 }); } catch {} }, 700);
  console.log('ready', BASE, PROVIDER, MODEL);
}

app.get('/api/health', (_q, r) => r.json({ ok: !!agent, busy }));
app.get('/api/shot', (_q, r) => { if (!shot) return r.status(204).end(); r.type('jpeg').set('Cache-Control', 'no-store').send(shot); });

app.get('/api/run', async (req, res) => {
  const text = String(req.query.text || '').slice(0, 500).trim();
  if (!text) return res.status(400).end();
  const ip = req.ip, now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (recent.length >= HOURLY_LIMIT) return res.status(429).json({ error: 'Hourly limit reached' });
  if (busy) return res.status(409).json({ error: 'Agent is busy with another request' });
  hits.set(ip, [...recent, now]);
  busy = true;
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
  try {
    agent.ai.onWait = (m) => send({ type: 'step', name: 'waiting', input: { text: m } });
    const out = await agent.run(text, send);
    send({ type: 'answer', ...out });
  } catch (e) {
    send({ type: 'error', message: 'Something went wrong: ' + String(e.message).slice(0, 120) });
  } finally { busy = false; res.end(); }
});

if (require.main === module) boot().then(() => app.listen(PORT, () => console.log('http://localhost:' + PORT))).catch((e) => { console.error(e); process.exit(1); });
module.exports = { app };
