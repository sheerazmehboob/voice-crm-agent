// Gemini adapter exposing the same `messages.create` shape the agent already uses,
// so the agent loop is provider-agnostic. Internal history stays in Claude format
// and is converted on every call.
const URL_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';

function toGeminiTools(tools) {
  return [{ functionDeclarations: tools.map((t) => {
    const d = { name: t.name, description: t.description };
    if (Object.keys(t.input_schema.properties || {}).length) d.parameters = t.input_schema;
    return d;
  }) }];
}

function toContents(messages) {
  const names = {}; // tool_use id -> name
  const out = [];
  for (const m of messages) {
    if (typeof m.content === 'string') { out.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }); continue; }
    if (m.role === 'assistant') {
      for (const c of m.content) if (c.type === 'tool_use') names[c.id] = c.name;
      // reuse the model's own parts when available (keeps thought signatures intact)
      const parts = m.content._raw || m.content.map((c) => c.type === 'tool_use' ? { functionCall: { name: c.name, args: c.input } } : { text: c.text });
      out.push({ role: 'model', parts });
    } else {
      out.push({ role: 'user', parts: m.content.map((c) => ({ functionResponse: { name: names[c.tool_use_id] || 'tool', response: { result: c.content } } })) });
    }
  }
  return out;
}

function fromGemini(data) {
  const parts = data.candidates?.[0]?.content?.parts || [];
  const content = [];
  parts.forEach((p, i) => {
    if (p.functionCall) content.push({ type: 'tool_use', id: `g${Date.now()}_${i}`, name: p.functionCall.name, input: p.functionCall.args || {} });
    else if (p.text && !p.thought) content.push({ type: 'text', text: p.text });
  });
  content._raw = parts;
  return { content };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class GeminiClient {
  constructor(apiKey, fetchFn = fetch, fallbacks = (process.env.MODEL_FALLBACKS || 'gemini-2.5-flash,gemini-3.5-flash-lite').split(',').map((x) => x.trim()).filter(Boolean)) {
    this.key = apiKey; this.fetch = fetchFn; this.fallbacks = fallbacks; this.onWait = null; this.sticky = null;
    this.messages = { create: (req) => this.create(req) };
  }
  // Each model has its own free quota, so on a quota error we move to the next model
  // and keep using it for later calls instead of stalling.
  async create({ model, system, tools, messages, max_tokens }) {
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: toContents(messages),
      tools: toGeminiTools(tools),
      toolConfig: { functionCallingConfig: { mode: 'ANY' } }, // always call a tool; `finish` ends the turn
      generationConfig: { maxOutputTokens: max_tokens || 700 },
    };
    const chain = [...new Set([this.sticky || model, model, ...this.fallbacks])];
    let lastErr = '';
    for (const m of chain) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await this.fetch(`${URL_BASE}${m}:generateContent`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.key }, body: JSON.stringify(body) });
        if (r.ok) { this.sticky = m; return fromGemini(await r.json()); }
        const txt = await r.text();
        lastErr = `${m}: ${r.status} ${txt.slice(0, 140)}`;
        if (r.status === 404 || r.status === 400 && /not found|not supported/i.test(txt)) break;      // bad model id: next
        if (r.status === 429 || r.status === 503) {
          if (/per ?day|PerDay/i.test(txt)) break;                                                    // daily quota used up: next model
          const wait = Math.min(Number((txt.match(/"retryDelay":\s*"(\d+)/) || [])[1] || 6), 20);
          if (attempt === 0) { this.onWait && this.onWait(`rate limit, waiting ${wait}s`); await sleep(wait * 1000); continue; }
          break;
        }
        throw new Error(`Gemini ${lastErr}`);
      }
    }
    throw new Error('The free Gemini quota is used up for now (it resets daily). ' + lastErr.slice(0, 100));
  }
}
module.exports = { GeminiClient, toContents, toGeminiTools, fromGemini };
