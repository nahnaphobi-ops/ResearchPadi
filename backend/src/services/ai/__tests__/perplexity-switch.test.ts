import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';

// Anthropic only for now: a Perplexity key on its own must send nothing.
// Set before the modules load, so the local .env does not matter.
Object.assign(process.env, {
  AI_OFFLINE: 'false',
  ANTHROPIC_API_KEY: '',
  OPENAI_API_KEY: '',
  PERPLEXITY_API_KEY: 'test-key',
  PERPLEXITY_ENABLED: '',
  REDIS_URL: '',
  SUPABASE_URL: '',
  SUPABASE_SERVICE_ROLE_KEY: '',
});

/** Hosts axios was asked to reach. Every request is refused, so nothing leaves the machine. */
let hosts: string[] = [];
const blocker = axios.interceptors.request.use((config) => {
  hosts.push(new URL(config.url ?? '', 'http://unknown').host);
  throw new Error('Request blocked in a test');
});
after(() => axios.interceptors.request.eject(blocker));
beforeEach(() => { hosts = []; process.env.PERPLEXITY_ENABLED = ''; });

const { perplexityKey } = await import('../../../config/index.js');
const { webSource } = await import('../plagiarism-sources.js');
const { searchPerplexity } = await import('../perplexity.service.js');
const { callPerplexityAgent } = await import('../perplexity-agent.js');

const SENTENCE = 'This study surveyed 400 traders and found that 62 percent used mobile money every day in Kumasi.';

test('perplexityKey: a key alone is not enough', () => {
  assert.equal(perplexityKey({ PERPLEXITY_API_KEY: 'k' }), undefined);
  assert.equal(perplexityKey({ PERPLEXITY_API_KEY: 'k', PERPLEXITY_ENABLED: 'false' }), undefined);
  assert.equal(perplexityKey({ PERPLEXITY_ENABLED: 'true' }), undefined);
  assert.equal(perplexityKey({ PERPLEXITY_API_KEY: 'k', PERPLEXITY_ENABLED: 'true' }), 'k');
});

test('plagiarism web check sends no student sentence while Perplexity is switched off', async () => {
  const result = await webSource.search([SENTENCE, SENTENCE, SENTENCE]);
  assert.equal(result.status, 'skipped');
  assert.equal(result.note, 'switched off');
  assert.deepEqual(hosts, []);
});

test('topic research sends nothing while Perplexity is switched off', async () => {
  assert.equal(await searchPerplexity('Mobile money adoption among traders in Kumasi'), null);
  assert.deepEqual(hosts, []);
});

test('the Agent API client refuses while Perplexity is switched off', async () => {
  await assert.rejects(callPerplexityAgent('fast', 'Mobile money in Kumasi'), /switched off/);
  assert.deepEqual(hosts, []);
});

test('switching it on lets the web check try Perplexity again', async () => {
  process.env.PERPLEXITY_ENABLED = 'true';
  await webSource.search([SENTENCE]);
  assert.ok(hosts.includes('api.perplexity.ai'), `expected a Perplexity request, got ${hosts.join(', ') || 'none'}`);
});
