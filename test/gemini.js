const { GeminiClient, toContents } = require('../gemini');
const { TOOLS } = require('../agent');
(async () => {
  let sent;
  const fake = async (_u, o) => { sent = JSON.parse(o.body); return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ functionCall: { name: 'click', args: { id: 3 } }, thoughtSignature: 'sig' }] } }] }) }; };
  const c = new GeminiClient('k', fake);
  const hist = [{ role: 'user', content: 'hello page' }];
  const r1 = await c.messages.create({ model: 'm', system: 's', tools: TOOLS, messages: hist });
  hist.push({ role: 'assistant', content: r1.content }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: r1.content[0].id, content: 'URL: x' }] });
  await c.messages.create({ model: 'm', system: 's', tools: TOOLS, messages: hist });
  const decl = sent.tools[0].functionDeclarations;
  const ok = r1.content[0].name === 'click' && r1.content[0].input.id === 3
    && sent.contents[1].parts[0].thoughtSignature === 'sig'
    && sent.contents[2].parts[0].functionResponse.name === 'click'
    && !decl.find((d) => d.name === 'read_page').parameters;
  console.log(ok ? 'PASS' : 'FAIL'); if(!ok)process.exit(1);
})().then(()=>{
// quota fallback: first model returns daily-quota 429, second succeeds
(async () => {
  const seen = [];
  const fake = async (u) => { seen.push(u.split('models/')[1].split(':')[0]);
    if (seen.length === 1) return { ok: false, status: 429, text: async () => 'Quota exceeded ... PerDay ...' };
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ functionCall: { name: 'finish', args: { answer: 'hi' } } }] } }] }) }; };
  const c = new GeminiClient('k', fake, ['fallback-1']);
  const r = await c.messages.create({ model: 'main', system: 's', tools: TOOLS, messages: [{ role: 'user', content: 'x' }] });
  const ok = r.content[0].name === 'finish' && seen.join() === 'main,fallback-1' && c.sticky === 'fallback-1';
  console.log(ok ? 'PASS fallback' : 'FAIL fallback ' + seen); process.exit(ok ? 0 : 1);
})();});
