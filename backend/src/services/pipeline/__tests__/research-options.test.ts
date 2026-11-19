import { before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import axios, { type AxiosAdapter } from 'axios';

// Fake every network path before the services load: fetch (Supabase, the AI
// gateway) and axios (embeddings, OpenAlex, Europe PMC, Semantic Scholar,
// repositories). Keys are set on purpose, so the only thing keeping a request
// away from a provider is the option under test.
Object.assign(process.env, {
  AI_OFFLINE: 'false',
  ANTHROPIC_API_KEY: 'test-key',
  OPENAI_API_KEY: 'sk-test',
  PERPLEXITY_API_KEY: 'pplx-test',
  PERPLEXITY_ENABLED: 'true',
  SUPABASE_URL: 'http://supabase.test',
  SUPABASE_SERVICE_ROLE_KEY: 'test-key',
  REDIS_URL: '',
});

let hosts: string[] = [];
let rpcBodies: Record<string, unknown>[] = [];

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  hosts.push(url.host);
  if (url.pathname.endsWith('/rpc/search_knowledge')) rpcBodies.push(JSON.parse(String(init?.body ?? '{}')));
  return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

const adapter: AxiosAdapter = async (config) => {
  hosts.push(new URL(config.url ?? '', config.baseURL).host);
  const data = config.url?.includes('embeddings') ? { data: [{ embedding: [0.1, 0.2] }] } : {};
  return { data, status: 200, statusText: 'OK', headers: {}, config };
};
axios.defaults.adapter = adapter;

let retriever: typeof import('../../rag/retriever.service.js');
let research: typeof import('../research.service.js');

before(async () => {
  retriever = await import('../../rag/retriever.service.js');
  research = await import('../research.service.js');
});

beforeEach(() => {
  hosts = [];
  rpcBodies = [];
});

const AI_HOSTS = ['api.openai.com', 'openrouter.ai', 'api.perplexity.ai'];

test('a keyword-only knowledge search sends the query to no embedding provider', async () => {
  await retriever.searchKnowledge('postpartum haemorrhage management', { keywordOnly: true, limit: 3 });
  assert.deepEqual(hosts.filter((h) => AI_HOSTS.includes(h)), []);
  assert.equal(rpcBodies.length, 1);
  assert.equal(rpcBodies[0].p_embedding, null);
});

test('by default a knowledge search sends the query to no AI provider: queries are student text', async () => {
  await retriever.searchKnowledge('malaria bed nets Kumasi', { limit: 3 });
  assert.deepEqual(hosts.filter((h) => AI_HOSTS.includes(h)), []);
  assert.equal(rpcBodies[0]?.p_embedding, null);
});

test('with student text embeddings switched on, a knowledge search embeds the query (so the checks can fail)', async () => {
  process.env.STUDENT_TEXT_EMBEDDINGS_ENABLED = 'true';
  try {
    await retriever.searchKnowledge('malaria bed nets Kumasi', { limit: 3 });
    assert.ok(hosts.includes('api.openai.com'));
  } finally {
    process.env.STUDENT_TEXT_EMBEDDINGS_ENABLED = '';
  }
});

test('a keyword-only search stays keyword-only even with student text embeddings on (care studies)', async () => {
  process.env.STUDENT_TEXT_EMBEDDINGS_ENABLED = 'true';
  try {
    await retriever.searchKnowledge('postpartum haemorrhage management', { keywordOnly: true, limit: 3 });
    assert.deepEqual(hosts.filter((h) => AI_HOSTS.includes(h)), []);
  } finally {
    process.env.STUDENT_TEXT_EMBEDDINGS_ENABLED = '';
  }
});

test('care study research reaches no AI provider and no Semantic Scholar', async () => {
  const { CARE_STUDY_RESEARCH } = await import('../care-study-writer.service.js');
  await research.performResearch('postpartum haemorrhage midwifery care', CARE_STUDY_RESEARCH);
  assert.deepEqual(hosts.filter((h) => AI_HOSTS.includes(h) || h === 'api.semanticscholar.org'), []);
});

test('v2 research sends the topic to no AI provider and skips Semantic Scholar', async () => {
  await research.performResearch('malaria bed nets Kumasi v2', { webSearch: false, semanticScholar: false });
  assert.deepEqual(hosts.filter((h) => AI_HOSTS.includes(h)), []);
  assert.ok(!hosts.includes('api.semanticscholar.org'));
});

test('default research still uses web search (so the checks above can fail)', async () => {
  await research.performResearch('malaria bed nets Tamale default');
  assert.ok(hosts.includes('api.perplexity.ai'), `hosts: ${[...new Set(hosts)].join(', ')}`);
});

test('the citation agent searches the repositories by keyword only: claims are paper text', async () => {
  const { citationAgentDeps } = await import('../../pipeline-v2/citation-deps.js');
  const { pipelineConfig } = await import('../../pipeline-v2/config.js');
  await citationAgentDeps('p-1', pipelineConfig({ PIPELINE_V2: 'true' })).search.rag?.('Traders save mostly through susu collectors.', 3);
  assert.deepEqual(hosts.filter((h) => AI_HOSTS.includes(h)), []);
  assert.equal(rpcBodies[0]?.p_embedding, null);
});

test('every research call in the care study writer passes the care study options', () => {
  const src = readFileSync(fileURLToPath(new URL('../care-study-writer.service.ts', import.meta.url)), 'utf8');
  const calls = src.match(/performResearch\([^)]*\)/g) ?? [];
  assert.ok(calls.length > 0);
  for (const call of calls) assert.match(call, /CARE_STUDY_RESEARCH\)$/);
});
