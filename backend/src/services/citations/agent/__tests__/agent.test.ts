import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLibrary, type AgentDeps, type Claim } from '../agent.js';
import type { JudgeCandidate, SupportLevel } from '../judge.js';
import type { ScholarlyRecord } from '../record.js';
import { SourceUnavailableError } from '../sources.js';
import { pipelineConfig } from '../../../pipeline-v2/config.js';

const caps = { ...pipelineConfig({}).citations, claimConcurrency: 1 };

const work = (doi: string, over: Partial<ScholarlyRecord> = {}): ScholarlyRecord => ({
  origin: 'crossref',
  doi,
  title: `Malaria study ${doi}`,
  authors: [{ family: 'Mensah', given: 'Ama' }],
  year: 2021,
  type: 'article-journal',
  abstract: `Findings of ${doi}.`,
  ...over,
});

const claim = (id: string, query = `query ${id}`): Claim => ({ id, section: 'Chapter 2', text: `Claim ${id} text.`, query });

interface FakeOptions {
  /** Crossref search results by query. */
  crossref?: Record<string, ScholarlyRecord[]>;
  openalexSearch?: Record<string, ScholarlyRecord[]>;
  /** OpenAlex record by DOI; missing means "not in OpenAlex". */
  openalexByDoi?: Record<string, ScholarlyRecord>;
  /** DOIs doi.org does not know. */
  deadDois?: string[];
  /** Level per DOI (default none), and the next query to suggest. */
  levels?: Record<string, SupportLevel>;
  nextQuery?: (claimId: string, round: number) => string | null;
}

function fakes(o: FakeOptions = {}) {
  const calls = { searches: [] as string[], lookups: [] as string[], judged: [] as string[][] };
  const rounds = new Map<string, number>();
  const deps: AgentDeps = {
    search: {
      crossref: async (q) => { calls.searches.push(`crossref:${q}`); return o.crossref?.[q] ?? []; },
      openalex: async (q) => { calls.searches.push(`openalex:${q}`); return o.openalexSearch?.[q] ?? []; },
    },
    lookup: {
      crossref: async (doi) => { calls.lookups.push(`crossref:${doi}`); return null; },
      openalex: async (doi) => {
        calls.lookups.push(`openalex:${doi}`);
        const r = o.openalexByDoi?.[doi];
        return r ? { ...r, origin: 'openalex' } : null;
      },
      doiResolves: async (doi) => { calls.lookups.push(`doi:${doi}`); return !(o.deadDois ?? []).includes(doi); },
    },
    judge: async (c, candidates: JudgeCandidate[]) => {
      // Fake titles are "Malaria study <doi>"; the repository item has none.
      const dois = candidates.map((cand) => cand.title.match(/10\.1\/\w+/)?.[0]);
      calls.judged.push(dois.map((d) => d ?? '?'));
      const round = (rounds.get(c.id) ?? 0) + 1;
      rounds.set(c.id, round);
      return {
        verdicts: new Map(candidates.map((cand, i) => [cand.ref, { level: o.levels?.[dois[i] ?? ''] ?? 'none', reason: 'r', evidence: 'abstract' as const }])),
        nextQuery: o.nextQuery?.(c.id, round) ?? null,
        usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
        cost: { usd: 0.00015, ghs: 0.002, longPrompt: false },
        model: 'claude-haiku-5-5',
      };
    },
  };
  return { deps, calls };
}

test('a source two databases agree on, judged direct, supports the claim and enters the library', async () => {
  const a = work('10.1/a', { abstract: undefined });
  const { deps, calls } = fakes({
    crossref: { 'query c1': [a] },
    openalexByDoi: { '10.1/a': { ...a, abstract: 'Abstract from OpenAlex.' } },
    levels: { '10.1/a': 'direct' },
  });
  const out = await buildLibrary({ claims: [claim('c1')], caps }, deps);

  assert.deepEqual(out.claims[0], { id: 'c1', section: 'Chapter 2', status: 'supported', action: 'cite', keys: ['mensah2021'], rounds: 1 });
  assert.equal(out.entries.length, 1);
  const e = out.entries[0];
  assert.equal(e.key, 'mensah2021');
  assert.equal(e.decision.status, 'verified');
  assert.deepEqual(e.checkedSources, ['crossref', 'openalex']);
  assert.equal(e.doiResolves, true);
  assert.equal(e.record.abstract, 'Abstract from OpenAlex.', 'abstract filled from the second database');
  assert.deepEqual(e.support, [{ claimId: 'c1', level: 'direct', evidence: 'abstract', model: 'claude-haiku-5-5' }]);
  assert.equal(out.spend.searches, 2);
  assert.equal(out.spend.judgeCalls, 1);
  assert.equal(out.spend.inputTokens, 1000);
  assert.equal(out.stoppedBy, null);
  assert.deepEqual(calls.judged, [['10.1/a']]);
});

test('a dead DOI or databases that disagree never reach the judge, and the claim ends unsupported', async () => {
  const dead = work('10.1/dead');
  const clash = work('10.1/clash');
  const { deps, calls } = fakes({
    crossref: { 'query c1': [dead, clash] },
    deadDois: ['10.1/dead'],
    openalexByDoi: { '10.1/clash': { ...clash, year: 2009 } },
  });
  const out = await buildLibrary({ claims: [claim('c1')], caps }, deps);
  assert.equal(calls.judged.length, 0, 'the judge was paid to look at rejected sources');
  assert.equal(out.claims[0].status, 'unsupported');
  assert.equal(out.claims[0].action, 'remove_or_flag');
  assert.equal(out.entries.length, 0);
  assert.deepEqual(out.rejected, { doi_not_found: 1, mismatch: 1, incomplete: 0 });
});

test('the judge\'s better query drives the next round, and rounds stop at the cap', async () => {
  const { deps, calls } = fakes({
    crossref: { 'query c1': [work('10.1/a')], 'q2': [work('10.1/b')], 'q3': [work('10.1/c')], 'q4': [work('10.1/d')] },
    levels: { '10.1/a': 'partial', '10.1/b': 'background', '10.1/c': 'partial' },
    nextQuery: (_id, round) => `q${round + 1}`,
  });
  const out = await buildLibrary({ claims: [claim('c1')], caps: { ...caps, maxRoundsPerClaim: 3 } }, deps);
  assert.deepEqual(calls.searches.filter((s) => s.startsWith('crossref')), ['crossref:query c1', 'crossref:q2', 'crossref:q3']);
  assert.equal(out.claims[0].rounds, 3);
  assert.equal(out.claims[0].status, 'weak');
  assert.equal(out.claims[0].action, 'soften');
  // Background support is not citable support: only a and c are in the library.
  assert.deepEqual(out.entries.map((e) => e.record.doi).sort(), ['10.1/a', '10.1/c']);
});

test('a claim stops searching as soon as a source gives direct support', async () => {
  const { deps } = fakes({
    crossref: { 'query c1': [work('10.1/a')], q2: [work('10.1/b')] },
    levels: { '10.1/a': 'direct' },
    nextQuery: () => 'q2',
  });
  const out = await buildLibrary({ claims: [claim('c1')], caps }, deps);
  assert.equal(out.claims[0].rounds, 1);
});

test('one source supporting two claims is checked once and listed once with both claims', async () => {
  const a = work('10.1/a');
  const { deps, calls } = fakes({ crossref: { 'query c1': [a], 'query c2': [a] }, levels: { '10.1/a': 'direct' } });
  const out = await buildLibrary({ claims: [claim('c1'), claim('c2')], caps }, deps);
  assert.equal(out.entries.length, 1);
  assert.deepEqual(out.entries[0].support.map((s) => s.claimId), ['c1', 'c2']);
  assert.equal(calls.lookups.filter((l) => l === 'doi:10.1/a').length, 1);
  assert.deepEqual(out.claims.map((c) => c.keys), [['mensah2021'], ['mensah2021']]);
});

test('a fresh record from the cache is used without looking it up again', async () => {
  const a = work('10.1/a');
  const { deps, calls } = fakes({ crossref: { 'query c1': [a] }, levels: { '10.1/a': 'direct' } });
  deps.cache = {
    get: async (key) => (key === 'doi:10.1/a'
      ? { record: a, decision: { status: 'verified', mismatchFields: [] }, doiResolves: true, checkedSources: ['crossref', 'openalex'] }
      : null),
  };
  const out = await buildLibrary({ claims: [claim('c1')], caps }, deps);
  assert.deepEqual(calls.lookups, []);
  assert.equal(out.entries[0].decision.status, 'verified');
  assert.equal(out.entries[0].fromCache, true);
});

test('when one database is down the others are still searched, and the report says which was down', async () => {
  const { deps } = fakes({ openalexSearch: { 'query c1': [work('10.1/a', { origin: 'openalex' })] }, levels: { '10.1/a': 'direct' } });
  deps.search.crossref = async () => { throw new SourceUnavailableError('crossref', 503); };
  const out = await buildLibrary({ claims: [claim('c1')], caps }, deps);
  assert.equal(out.claims[0].status, 'supported');
  assert.deepEqual(out.unavailable, ['crossref']);
});

test('the paper\'s judge budget stops the search and the unsearched claims are reported, not dropped', async () => {
  const { deps } = fakes({
    crossref: { 'query c1': [work('10.1/a')], 'query c2': [work('10.1/b')] },
    levels: { '10.1/a': 'partial', '10.1/b': 'direct' },
  });
  const out = await buildLibrary({ claims: [claim('c1'), claim('c2')], caps: { ...caps, maxJudgeCalls: 1 } }, deps);
  assert.equal(out.stoppedBy, 'budget');
  assert.equal(out.spend.judgeCalls, 1);
  assert.deepEqual(out.claims.map((c) => [c.id, c.status, c.action]), [
    ['c1', 'weak', 'soften'],
    ['c2', 'not_searched', 'remove_or_flag'],
  ]);
});

test('claims past the per-paper limit are not searched', async () => {
  const { deps, calls } = fakes({ levels: {} });
  const out = await buildLibrary({ claims: [claim('c1'), claim('c2'), claim('c3')], caps: { ...caps, maxClaims: 2 } }, deps);
  assert.equal(out.claims[2].status, 'not_searched');
  assert.ok(!calls.searches.some((s) => s.endsWith('query c3')));
});

test('the time limit stops the search between rounds', async () => {
  let t = 0;
  const { deps } = fakes({ crossref: { 'query c1': [work('10.1/a')] }, levels: { '10.1/a': 'partial' }, nextQuery: () => 'again' });
  deps.now = () => t;
  const origJudge = deps.judge;
  deps.judge = async (...args) => { t += 10_000; return origJudge(...args); };
  const out = await buildLibrary({ claims: [claim('c1')], caps: { ...caps, timeoutMs: 5_000 } }, deps);
  assert.equal(out.stoppedBy, 'timeout');
  assert.equal(out.claims[0].rounds, 1);
});

test('repository items without a DOI are usable as single-source records, ahead of database results', async () => {
  const thesis: ScholarlyRecord = {
    origin: 'rag', title: 'Malaria care in Tamale Teaching Hospital', authors: [{ family: 'Abdulai', given: 'Fuseini' }],
    year: 2020, type: 'thesis', publisher: 'University for Development Studies', ragDocumentId: 'doc-9', abstract: 'Thesis abstract.',
  };
  const { deps, calls } = fakes({ crossref: { 'query c1': [work('10.1/a')] }, levels: { '10.1/a': 'partial' } });
  deps.search.rag = async () => [thesis];
  const out = await buildLibrary({ claims: [claim('c1')], caps: { ...caps, candidatesPerRound: 1 } }, deps);
  assert.deepEqual(calls.judged[0], ['?'], 'the repository item was judged first');
  assert.equal(out.spend.searches, 3);
  assert.equal(calls.lookups.length, 0, 'nothing to look up without a DOI');
});

test('standard methods texts join the library only when a database has them and they pass the checks', async () => {
  const creswell = work('10.1/cres', { title: 'Research design: Qualitative, quantitative, and mixed methods approaches', authors: [{ family: 'Creswell', given: 'John W.' }], year: 2018, type: 'book' });
  const { deps, calls } = fakes({
    crossref: { 'Research design: Qualitative, quantitative, and mixed methods approaches Creswell': [work('10.1/other'), creswell] },
    openalexByDoi: { '10.1/cres': creswell },
  });
  const seeds = [
    { title: 'Research design: Qualitative, quantitative, and mixed methods approaches', authors: [{ family: 'Creswell', given: 'John W.' }], year: 2018 },
    { title: 'Sampling techniques', authors: [{ family: 'Cochran', given: 'William G.' }], year: 1977 },
  ];
  const out = await buildLibrary({ claims: [], caps, seeds }, deps);
  assert.deepEqual(out.entries.map((e) => [e.key, e.decision.status, e.support.length]), [['creswell2018', 'verified', 0]]);
  assert.equal(out.seedsMissing, 1);
  assert.ok(calls.searches.includes('openalex:Sampling techniques Cochran'));
  assert.equal(calls.judged.length, 0);
});
