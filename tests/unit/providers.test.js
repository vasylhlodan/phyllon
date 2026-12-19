import test from 'node:test';
import assert from 'node:assert/strict';
import { AnthropicProvider, AIError } from '../../server/ai/providers.js';
import { ChangeSet } from '../../server/ai/schemas.js';

const settings = { apiKey: 'sk-test', model: 'claude-opus-5-5', effort: 'medium' };

function withFakeClient(response) {
  const p = new AnthropicProvider(settings);
  const calls = [];
  p.client = () => ({ beta: { messages: { parse: async (params) => { calls.push(params); return response; } } } });
  return { p, calls };
}

test('sends model, structured output format and fallbacks', async () => {
  const { p, calls } = withFakeClient({ stop_reason: 'end_turn', parsed_output: { summary: 'ok', changes: [] } });
  const out = await p.generate({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], schema: ChangeSet });
  assert.deepEqual(out, { summary: 'ok', changes: [] });
  const c = calls[0];
  assert.equal(c.model, 'claude-opus-5-5');
  assert.equal(c.output_config.effort, 'medium');
  assert.ok(c.output_config.format);
  assert.equal(c.fallbacks, 'default');
  assert.deepEqual(c.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(c.system, 'sys');
});

test('refusals and truncation become clear errors', async () => {
  for (const stop_reason of ['refusal', 'max_tokens']) {
    const { p } = withFakeClient({ stop_reason, parsed_output: null });
    await assert.rejects(p.generate({ system: '', messages: [], schema: ChangeSet }), AIError);
  }
});

test('real SDK request against a local fake API parses structured output', async () => {
  const http = await import('node:http');
  let seen;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    seen = { url: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 10 },
      content: [{ type: 'text', text: JSON.stringify({ summary: 'Did it', changes: [{ path: 'A.md', action: 'update', content: 'x' }] }) }],
    }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const p = new AnthropicProvider(settings, { baseURL: `http://127.0.0.1:${server.address().port}` });
    const out = await p.generate({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], schema: ChangeSet });
    assert.equal(out.summary, 'Did it');
    assert.equal(seen.url.split('?')[0], '/v1/messages');
    assert.ok(seen.headers['x-api-key'] === 'sk-test' || seen.headers.authorization === 'Bearer sk-test', 'API key is sent');
    assert.match(seen.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
    assert.equal(seen.body.model, 'claude-opus-5-5');
    assert.equal(seen.body.fallbacks, 'default');
    assert.equal(seen.body.output_config.format.type, 'json_schema');
    assert.deepEqual(seen.body.output_config.format.schema.required.sort(), ['changes', 'summary']);
  } finally {
    server.close();
  }
});
