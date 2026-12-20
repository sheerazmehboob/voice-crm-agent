// Voice-driven CRM agent: perceives the page as a compact list of interactive elements
// and acts on it through a small tool set. The LLM never sees raw HTML.
const SNAPSHOT = () => {
  document.querySelectorAll('[data-aid]').forEach((e) => e.removeAttribute('data-aid'));
  const sel = 'a[href],button,input,select,textarea,[role=button],[role=tab],[role=menuitem],[role=option],[tabindex]:not([tabindex="-1"])';
  const out = [];
  let id = 0;
  for (const e of document.querySelectorAll(sel)) {
    const r = e.getBoundingClientRect();
    const cs = getComputedStyle(e);
    if (r.width < 2 || r.height < 2 || cs.visibility === 'hidden' || cs.display === 'none') continue;
    if (r.bottom < 0 || r.top > innerHeight * 2.5) continue;
    if (e.type === 'hidden' || e.disabled) continue;
    const label = (e.getAttribute('aria-label') || (e.labels && e.labels[0] && e.labels[0].innerText) || e.innerText || e.placeholder || e.title || e.name || '').replace(/\s+/g, ' ').trim().slice(0, 70);
    const kind = e.tagName === 'A' ? 'link' : e.tagName === 'SELECT' ? 'select' : ['INPUT', 'TEXTAREA'].includes(e.tagName) ? 'input:' + (e.type || 'text') : 'button';
    if (!label && !kind.startsWith('input') && kind !== 'select') continue;
    id += 1;
    e.setAttribute('data-aid', String(id));
    const item = { id, kind, label };
    if (kind.startsWith('input') || kind === 'select') item.value = String(e.value || '').slice(0, 60);
    if (e.type === 'checkbox') item.checked = e.checked;
    out.push(item);
    if (out.length >= 110) break;
  }
  const main = document.querySelector('main, #main, .page-header + *, body');
  const text = (main ? main.innerText : '').replace(/\n{2,}/g, '\n').slice(0, 1800);
  return { url: location.href, title: document.title, elements: out, text };
};

const DESTRUCTIVE = /\b(delete|remove|merge|clear|erase|archive|mass update|unlink|drop)\b/i;

const TOOLS = [
  { name: 'click', description: 'Click an element by id from the latest page snapshot.', input_schema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } },
  { name: 'type', description: 'Replace the content of an input/textarea (by id) with text. Set submit=true to press Enter afterwards.', input_schema: { type: 'object', properties: { id: { type: 'integer' }, text: { type: 'string' }, submit: { type: 'boolean' } }, required: ['id', 'text'] } },
  { name: 'select_option', description: 'Choose an option (visible text) in a select element.', input_schema: { type: 'object', properties: { id: { type: 'integer' }, option: { type: 'string' } }, required: ['id', 'option'] } },
  { name: 'press_key', description: 'Press a key such as Enter, Escape or Tab.', input_schema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } },
  { name: 'go_to', description: 'Navigate inside the CRM using a hash route such as "#Account", "#Contact", "#Lead", "#Opportunity", "#Task" or "#Contact/create".', input_schema: { type: 'object', properties: { route: { type: 'string' } }, required: ['route'] } },
  { name: 'read_page', description: 'Get a fresh snapshot (use after waiting for a page to load).', input_schema: { type: 'object', properties: {} } },
  { name: 'finish', description: 'End the turn with a short spoken answer for the user (1-2 sentences, no markdown). If you need the user to confirm a risky action, ask the question here and set needs_confirmation=true.', input_schema: { type: 'object', properties: { answer: { type: 'string' }, needs_confirmation: { type: 'boolean' } }, required: ['answer'] } },
];

const SYSTEM = `You are a voice assistant that operates an EspoCRM web interface on behalf of a user who is speaking to you.
You see the page as a numbered list of interactive elements plus visible text. Act only through the tools.
Rules:
- Work step by step; after every action you get a fresh snapshot. Element ids change after each action, always use the latest ones.
- Prefer go_to with a hash route to reach a list or create form, then fill fields with type, then click Save.
- For searches use the list page search box and type with submit=true.
- Never delete, merge or mass-update records unless the user has explicitly confirmed in the conversation. If a request implies it, call finish with needs_confirmation=true and ask.
- Finish with a short, natural, spoken answer: what you did or found, with concrete values. No markdown, no ids.
- If something cannot be done or is ambiguous, ask one short question via finish.
- Stop after at most 12 actions.`;

class CrmAgent {
  constructor({ page, anthropic, baseUrl, model }) {
    this.page = page; this.ai = anthropic; this.base = baseUrl; this.model = model;
    this.messages = []; this.allowDestructive = false;
  }

  async login(user, pass) {
    const p = this.page;
    await p.goto(this.base, { waitUntil: 'domcontentloaded' });
    const u = p.locator('#field-userName, input[name=username]').first();
    if (await u.count().then((c) => c && u.isVisible().catch(() => false))) {
      if (user) await u.fill(user);
      if (pass) await p.locator('#field-password, input[name=password]').first().fill(pass);
      await p.locator('#btn-login, button[type=submit]').first().click();
      await p.waitForLoadState('networkidle').catch(() => {});
    }
  }

  async snapshot() {
    await this.page.waitForTimeout(350);
    const s = await this.page.evaluate(SNAPSHOT);
    const els = s.elements.map((e) => `[${e.id}] ${e.kind} "${e.label}"${e.value !== undefined ? ` value="${e.value}"` : ''}${e.checked !== undefined ? ` checked=${e.checked}` : ''}`).join('\n');
    return `URL: ${s.url}\nTITLE: ${s.title}\nELEMENTS:\n${els}\nVISIBLE TEXT:\n${s.text}`;
  }

  locator(id) { return this.page.locator(`[data-aid="${id}"]`).first(); }

  async exec(name, input) {
    const p = this.page;
    try {
      if (name === 'click') {
        const loc = this.locator(input.id);
        const label = ((await loc.innerText({ timeout: 2000 }).catch(() => '')) || (await loc.getAttribute('aria-label').catch(() => '')) || '');
        if (DESTRUCTIVE.test(label) && !this.allowDestructive) return 'BLOCKED: this looks destructive. Ask the user to confirm via finish(needs_confirmation=true).';
        await loc.click({ timeout: 4000 });
      } else if (name === 'type') {
        const loc = this.locator(input.id);
        await loc.fill(input.text, { timeout: 4000 });
        if (input.submit) await p.keyboard.press('Enter');
      } else if (name === 'select_option') {
        await this.locator(input.id).selectOption({ label: input.option }, { timeout: 4000 });
      } else if (name === 'press_key') {
        await p.keyboard.press(input.key);
      } else if (name === 'go_to') {
        const r = String(input.route || '');
        if (!/^#?[A-Za-z0-9_\/\-?=&%.]+$/.test(r)) return 'ERROR: invalid route';
        await p.goto(`${this.base}${r.startsWith('#') ? r : '#' + r}`, { waitUntil: 'domcontentloaded' });
      }
      await p.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
      return await this.snapshot();
    } catch (e) {
      return `ERROR: ${String(e.message).split('\n')[0]}. Take a fresh look with read_page.`;
    }
  }

  prune() {
    // keep only the latest snapshot in the history to control token cost
    let seen = false;
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.role !== 'user' || !Array.isArray(m.content)) continue;
      for (const c of m.content) {
        if (c.type === 'tool_result' && typeof c.content === 'string' && c.content.startsWith('URL:')) {
          if (seen) c.content = '[earlier snapshot omitted]'; else seen = true;
        }
      }
    }
  }

  async run(userText, emit = () => {}) {
    this.allowDestructive = /^\s*(yes|yeah|yep|confirm|confirmed|do it|go ahead|sure)\b/i.test(userText);
    const first = await this.snapshot();
    this.messages.push({ role: 'user', content: `User said: "${userText}"\n\nCurrent page:\n${first}` });
    for (let step = 0; step < 12; step++) {
      this.prune();
      const res = await this.ai.messages.create({ model: this.model, max_tokens: 700, system: SYSTEM, tools: TOOLS, messages: this.messages });
      this.messages.push({ role: 'assistant', content: res.content });
      const calls = res.content.filter((c) => c.type === 'tool_use');
      if (!calls.length) {
        const t = res.content.filter((c) => c.type === 'text').map((c) => c.text).join(' ').trim();
        return { answer: t || 'Done.', needsConfirmation: false };
      }
      const results = [];
      for (const c of calls) {
        if (c.name === 'finish') {
          results.push({ type: 'tool_result', tool_use_id: c.id, content: 'ok' });
          this.messages.push({ role: 'user', content: results });
          return { answer: c.input.answer, needsConfirmation: !!c.input.needs_confirmation };
        }
        emit({ type: 'step', name: c.name, input: c.input });
        const out = c.name === 'read_page' ? await this.snapshot() : await this.exec(c.name, c.input);
        results.push({ type: 'tool_result', tool_use_id: c.id, content: out });
      }
      this.messages.push({ role: 'user', content: results });
    }
    return { answer: 'I ran out of steps before finishing. Please try a more specific request.', needsConfirmation: false };
  }
}

module.exports = { CrmAgent, SNAPSHOT, TOOLS };
