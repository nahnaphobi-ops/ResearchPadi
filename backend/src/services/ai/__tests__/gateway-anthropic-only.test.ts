import { before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

// Fake model API set up before the gateway loads, so these tests reach no real
// model, database or Redis whatever the local .env holds. An OpenAI key is set
// on purpose: the gateway must still never call OpenAI.
Object.assign(process.env, {
  AI_OFFLINE: 'false',
  ANTHROPIC_API_KEY: 'test-key',
  OPENAI_API_KEY: 'test-key',
  PERPLEXITY_API_KEY: '',
  REDIS_URL: '',
  SUPABASE_URL: '',
  SUPABASE_SERVICE_ROLE_KEY: '',
});

/** Hosts the gateway sent requests to, in call order. */
let hosts: string[] = [];
/** What the fake Anthropic answers next. */
let reply: () => Response;

const message = (stop: string, text = 'Some text.') => new Response(JSON.stringify({
  id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
  content: [{ type: 'text', text }], stop_reason: stop, stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 3 },
}), { status: 200, headers: { 'content-type': 'application/json' } });

const badRequest = () => new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'bad' } }), {
  status: 400, headers: { 'content-type': 'application/json' },
});

globalThis.fetch = (async (input: string | URL | Request) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  hosts.push(new URL(url).host);
  if (!url.includes('/v1/messages')) throw new Error(`Unexpected request in a test: ${url}`);
  return reply();
}) as typeof fetch;

let ai: typeof import('../gateway.service.js');

before(async () => {
  ai = await import('../gateway.service.js');
});

beforeEach(() => {
  hosts = [];
  reply = () => message('end_turn');
});

test('a refusal is an error, never text handed back as the answer', async () => {
  reply = () => message('refusal', 'I cannot help with that.');
  await assert.rejects(
    ai.aiCall({ prompt: 'Write chapter 1.', tier: 'drafting' }),
    (err: unknown) => err instanceof ai.AiRefusalError,
  );
});

test('when Anthropic fails, no other AI provider is called', async () => {
  reply = badRequest;
  await assert.rejects(ai.aiCall({ prompt: 'Write chapter 1.', tier: 'drafting' }));
  assert.ok(hosts.length > 0, 'the gateway made no request at all');
  assert.deepEqual([...new Set(hosts)], ['api.anthropic.com']);
});

test('the wait for a full rate-limit window lands just after the window turns', () => {
  const windowMs = 60_000;
  const now = 5 * windowMs + 45_000;
  assert.equal(ai.limitWaitMs(now, windowMs, () => 0), 15_000);
  const jittered = ai.limitWaitMs(now, windowMs, () => 0.999);
  assert.ok(jittered > 15_000 && jittered <= 17_000, `jitter out of range: ${jittered}`);
});

test('each model has its own requests-per-minute limit, overridable by env', () => {
  const env = { AI_MODEL_RPM: JSON.stringify({ 'claude-haiku-5-5': 500 }) };
  assert.equal(ai.modelRpm('claude-haiku-5-5', env), 500);
  assert.ok(ai.modelRpm('claude-opus-5-5', env) > 0);
  assert.notEqual(ai.modelRpm('claude-haiku-5-5', {}), ai.modelRpm('claude-opus-5-5', {}));
  // A broken override falls back to the defaults instead of disabling the limit.
  assert.equal(ai.modelRpm('claude-haiku-5-5', { AI_MODEL_RPM: '{not json' }), ai.modelRpm('claude-haiku-5-5', {}));
});
