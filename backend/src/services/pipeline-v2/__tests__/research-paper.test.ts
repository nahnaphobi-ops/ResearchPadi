import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import axios, { type AxiosAdapter } from 'axios';

Object.assign(process.env, {
  AI_OFFLINE: 'false',
  ANTHROPIC_API_KEY: 'test-key',
  SUPABASE_URL: 'http://supabase.test',
  SUPABASE_SERVICE_ROLE_KEY: 'test-key',
  REDIS_URL: '',
  CITATION_AGENT_ENABLED: 'true',
});

let hosts: string[] = [];
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  hosts.push(url.host);
  return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;
const adapter: AxiosAdapter = async (config) => {
  hosts.push(new URL(config.url ?? '', config.baseURL).host);
  return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
};
axios.defaults.adapter = adapter;

let v2: typeof import('../research-paper.js');
before(async () => { v2 = await import('../research-paper.js'); });

const plan = {
  problem: 'p', aim: 'a', objectives: ['o1', 'o2'], researchQuestions: ['q1', 'q2'],
  literatureThemes: ['T1', 'T2', 'T3', 'T4'], framework: { name: 'TAM', rationale: 'r' },
  design: { approach: 'quantitative', design: 'survey', studyArea: 'Kumasi', population: 'traders', sampleSize: 200, sampling: 's', instrument: 'i', analysis: 'a' },
  findingThemes: ['F1', 'F2', 'F3'], ghanaContext: [], argument: 'arg',
  claims: [{ id: 'c1', section: 'Chapter 2', text: 'Traders save with mobile money.', query: 'mobile money saving traders Ghana' }],
};

function storeWith(rows: Record<string, unknown>) {
  const saved: string[] = [];
  return {
    saved,
    store: {
      async load(_paperId: string, step: string) {
        return step in rows ? { status: 'done' as const, output: rows[step], error: null, attempts: 1 } : null;
      },
      async save(_paperId: string, step: string) { saved.push(step); },
    },
  };
}

const data = { paperId: 'p-1', topic: 'Mobile money and saving', course: 'Finance', institution_name: 'KNUST', institution_type: 'university', programme: 'BSc' };

test('a resumed v2 job reuses its research and plan, and asks for the library before drafting', async () => {
  hosts = [];
  const { store, saved } = storeWith({ research: { citations: [], ghanaian: [], webData: null }, plan });
  const steps: string[] = [];
  await assert.rejects(
    v2.writeResearchPaperV2(data, async (_p, step) => { steps.push(step); }, store),
    /citations queue is not available/,
  );
  assert.ok(!hosts.includes('api.anthropic.com'), 'a stored step called the model again');
  assert.deepEqual(saved, [], 'a finished step was run again');
  assert.ok(!steps.some((s) => s.startsWith('Drafting')), 'drafting started without a library');
});

test('a plan with no claims fails the plan step instead of drafting unchecked', async () => {
  const { store } = storeWith({ research: { citations: [], ghanaian: [], webData: null } });
  // The plan step runs the model; the fake API answers [] which is not a plan.
  await assert.rejects(v2.writeResearchPaperV2(data, async () => {}, store), (err: unknown) => err instanceof v2.PlanUnusableError);
});

test('the standard methods texts go to the citation agent as seeds, with parsed authors and the DOI they have', () => {
  const seeds = v2.standardSeeds();
  assert.deepEqual(seeds.map((s) => s.authors[0]?.family), ['Creswell', 'Krejcie', 'Cochran']);
  assert.deepEqual(seeds[0].authors, [{ family: 'Creswell', given: 'John W.' }, { family: 'Creswell', given: 'J. David' }]);
  assert.equal(seeds[1].doi, '10.1177/001316447003000308');
  assert.equal('doi' in seeds[0], false);
});
