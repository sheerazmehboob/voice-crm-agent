// Offline test: real Chrome + mock CRM page + scripted "LLM" (no network, no API key).
const { chromium } = require('playwright-core');
const path = require('path');
const { CrmAgent } = require('../agent');
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await b.newPage();
  const base = 'file://' + path.resolve(__dirname, 'mock.html');
  await page.goto(base);
  const script = [
    (s) => ({ name: 'go_to', input: { route: '#Contact/create' } }),
    (s) => { const id = (re) => +s.match(new RegExp('\\[(\\d+)\\] input:text "' + re))[1]; return { name: 'type', input: { id: id('First Name'), text: 'Ada' } }; },
    (s) => { const id = (re) => +s.match(new RegExp('\\[(\\d+)\\] input:text "' + re))[1]; return { name: 'type', input: { id: id('Last Name'), text: 'Lovelace' } }; },
    (s) => ({ name: 'click', input: { id: +s.match(/\[(\d+)\] button "Delete all"/)[1] } }),
    (s) => ({ name: 'read_page', input: {} }),
    (s) => ({ name: 'click', input: { id: +s.match(/\[(\d+)\] button "Save"/)[1] } }),
    (s) => ({ name: 'finish', input: { answer: s.includes('Ada Lovelace') ? 'Created contact Ada Lovelace.' : 'FAILED' } }),
  ];
  let i = 0, last = '', blocked = false;
  const ai = { messages: { create: async ({ messages }) => {
    const m = messages[messages.length - 1];
    last = typeof m.content === 'string' ? m.content : m.content[0].content;
    if (last.startsWith('BLOCKED')) blocked = true;
    const c = script[i++](last);
    return { content: [{ type: 'tool_use', id: 't' + i, name: c.name, input: c.input }] };
  } } };
  const agent = new CrmAgent({ page, anthropic: ai, baseUrl: base, model: 'x' });
  const out = await agent.run('create a contact Ada Lovelace', (e) => console.log('step', e.name, JSON.stringify(e.input)));
  console.log(out, '| destructive click blocked:', blocked);
  const ok = out.answer === 'Created contact Ada Lovelace.' && blocked;
  console.log(ok ? 'PASS' : 'FAIL'); await b.close(); process.exit(ok ? 0 : 1);
})();
