import { before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, {
  SUPABASE_URL: 'http://supabase.test',
  SUPABASE_SERVICE_ROLE_KEY: 'test-key',
  REDIS_URL: '',
});

interface Sent { method: string; table: string; query: URLSearchParams; body: any }
let sent: Sent[] = [];
let paperRow: Record<string, unknown> = {};
let versionRows: Record<string, unknown>[] = [];
let flagRows: Record<string, unknown>[] = [];
let patchMatches = true;

// Supabase over PostgREST, answered from the rows above; every request is recorded.
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const method = (init?.method ?? 'GET').toUpperCase();
  const table = url.pathname.replace('/rest/v1/', '');
  sent.push({ method, table, query: url.searchParams, body: init?.body ? JSON.parse(String(init.body)) : null });
  let data: unknown = [];
  if (method === 'GET' && table === 'papers') data = [paperRow];
  if (method === 'GET' && table === 'paper_versions') data = versionRows;
  if (method === 'GET' && table === 'paper_pipeline_steps' && url.searchParams.get('step') === 'eq.abstract') {
    data = [{ status: 'done', output: 'The abstract.', error: null, attempts: 1 }];
  }
  if (method === 'PATCH' && table === 'papers') data = patchMatches ? [{ id: paperRow.id }] : [];
  if (method === 'GET' && table === 'privacy_flags') {
    const status = url.searchParams.get('status');
    data = status ? flagRows.filter((f) => `eq.${f.status}` === status) : flagRows;
  }
  if (method === 'PATCH' && table === 'privacy_flags') data = patchMatches ? [{ id: 'flag-1' }] : [];
  return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

let fc: typeof import('../final-check.service.js');
before(async () => { fc = await import('../final-check.service.js'); });

const ID = '11111111-1111-4111-8111-111111111111';
const ADMIN = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  sent = [];
  patchMatches = true;
  flagRows = [];
  paperRow = { id: ID, status: 'in_final_check', final_check_reasons: [], topic: 'Savings' };
  versionRows = [
    { stage: 'final', content: 'keyed [@a]', student_copy: 'FINAL COPY', created_by: null, created_at: '2026-11-19T10:00:00Z' },
    { stage: 'supervisor-edit', content: 'EDITED COPY', student_copy: 'EDITED COPY', created_by: ADMIN, created_at: '2026-11-19T11:00:00Z' },
  ];
});

const patches = () => sent.filter((s) => s.method === 'PATCH' && s.table === 'papers');

test('holding a paper empties final_content and stores the reasons, never paper text (not even the abstract)', async () => {
  await fc.holdForFinalCheck(ID, [{ code: 'citation_needed', count: 2 }]);
  const [p] = patches();
  assert.equal(p.query.get('id'), `eq.${ID}`);
  assert.equal(p.body.status, 'in_final_check');
  assert.equal(p.body.final_content, null);
  assert.equal('abstract' in p.body, false);
  assert.deepEqual(p.body.final_check_reasons, [{ code: 'citation_needed', count: 2 }]);
  assert.equal(p.body.progress_step, 'In final check');
});

test('release copies the supervisor edit and the abstract to the paper, only while the paper is still held', async () => {
  await fc.releasePaper(ID, ADMIN);
  const [p] = patches();
  assert.equal(p.query.get('status'), 'eq.in_final_check');
  assert.equal(p.body.status, 'completed');
  assert.equal(p.body.final_content, 'EDITED COPY');
  assert.equal(p.body.abstract, 'The abstract.');
  assert.equal(p.body.released_by, ADMIN);
});

test('release falls back to the final version when there is no edit', async () => {
  versionRows = versionRows.filter((v) => v.stage === 'final');
  await fc.releasePaper(ID, ADMIN);
  assert.equal(patches()[0].body.final_content, 'FINAL COPY');
});

test('a paper that is not held is never released', async () => {
  paperRow.status = 'completed';
  await assert.rejects(fc.releasePaper(ID, ADMIN), (e: unknown) => e instanceof fc.FinalCheckError && e.status === 409);
  assert.equal(patches().length, 0);
});

test('a paper released by someone else in the meantime is reported, not released twice', async () => {
  patchMatches = false;
  await assert.rejects(fc.releasePaper(ID, ADMIN), (e: unknown) => e instanceof fc.FinalCheckError && e.status === 409);
});

test('a held paper with no finished text cannot be released', async () => {
  versionRows = [];
  paperRow.final_check_reasons = [{ code: 'pipeline_failed', count: 1 }];
  await assert.rejects(fc.releasePaper(ID, ADMIN), /no finished text/);
  assert.equal(patches().length, 0);
});

test('only a paper whose generation failed can be retried', async () => {
  paperRow.final_check_reasons = [{ code: 'citation_needed', count: 1 }];
  await assert.rejects(fc.retryHeldPaper(ID), /Only a paper whose generation failed/);
  assert.equal(patches().length, 0);
});

test('the supervisor edit is saved as its own version and an empty edit is refused', async () => {
  await fc.saveSupervisorEdit(ID, ADMIN, 'Corrected text.');
  const post = sent.find((s) => s.method === 'POST' && s.table === 'paper_versions')!;
  assert.equal(post.query.get('on_conflict'), 'paper_id,stage');
  assert.deepEqual(
    { stage: post.body.stage, student_copy: post.body.student_copy, created_by: post.body.created_by },
    { stage: 'supervisor-edit', student_copy: 'Corrected text.', created_by: ADMIN },
  );
  await assert.rejects(fc.saveSupervisorEdit(ID, ADMIN, '   '), /empty/);
});

// ---- care study privacy hold (Phase 3) ----

const FLAGS = [
  { category: 'contact', source: 'rules', location: { paragraph: 2, start: 40, length: 12 } },
  { category: 'full_name', source: 'model', location: { paragraph: 3 } },
] as const;

test('a flagged care study is held for privacy: its text goes to a version, its flags by place and kind only', async () => {
  await fc.holdForPrivacy(ID, 'THE CARE STUDY TEXT', [...FLAGS]);
  const version = sent.find((s) => s.method === 'POST' && s.table === 'paper_versions')!;
  assert.deepEqual({ stage: version.body.stage, student_copy: version.body.student_copy }, { stage: 'final', student_copy: 'THE CARE STUDY TEXT' });
  // A retried job replaces the flags rather than adding to them.
  const del = sent.find((s) => s.method === 'DELETE' && s.table === 'privacy_flags')!;
  assert.equal(del.query.get('paper_id'), `eq.${ID}`);
  const insert = sent.find((s) => s.method === 'POST' && s.table === 'privacy_flags')!;
  assert.deepEqual(insert.body, FLAGS.map((f) => ({ paper_id: ID, category: f.category, source: f.source, location: f.location })));
  const [p] = patches();
  assert.equal(p.body.status, 'held_for_privacy');
  assert.equal(p.body.final_content, null);
  assert.deepEqual(p.body.final_check_reasons, [{ code: 'privacy_flags', count: 2 }]);
  assert.ok(!JSON.stringify(p.body).includes('CARE STUDY TEXT'));
});

test('the final check lists papers held for privacy too', async () => {
  await fc.listFinalCheck();
  const get = sent.find((s) => s.method === 'GET' && s.table === 'papers')!;
  assert.equal(get.query.get('status'), 'in.(in_final_check,held_for_privacy)');
});

test('a paper with an open privacy flag is never released', async () => {
  paperRow.status = 'held_for_privacy';
  flagRows = [{ id: 'flag-1', status: 'open' }, { id: 'flag-2', status: 'cleared' }];
  await assert.rejects(fc.releasePaper(ID, ADMIN), (e: unknown) => e instanceof fc.FinalCheckError && e.status === 409 && /privacy/i.test(e.message));
  assert.equal(patches().length, 0);
});

test('once every flag is cleared or fixed, a privacy hold is released like any other', async () => {
  paperRow.status = 'held_for_privacy';
  flagRows = [{ id: 'flag-1', status: 'fixed' }, { id: 'flag-2', status: 'cleared' }];
  await fc.releasePaper(ID, ADMIN);
  const [p] = patches();
  assert.equal(p.query.get('status'), 'eq.held_for_privacy');
  assert.equal(p.body.final_content, 'EDITED COPY');
});

test('a supervisor marks a flag cleared or fixed, on a held paper only', async () => {
  paperRow.status = 'held_for_privacy';
  await fc.resolvePrivacyFlag(ID, 'flag-1', ADMIN, 'cleared');
  const patch = sent.find((s) => s.method === 'PATCH' && s.table === 'privacy_flags')!;
  assert.equal(patch.query.get('id'), 'eq.flag-1');
  assert.equal(patch.query.get('paper_id'), `eq.${ID}`);
  assert.equal(patch.body.status, 'cleared');
  assert.equal(patch.body.resolved_by, ADMIN);
  await assert.rejects(fc.resolvePrivacyFlag(ID, 'flag-1', ADMIN, 'open' as never), (e: unknown) => e instanceof fc.FinalCheckError && e.status === 400);
  paperRow.status = 'completed';
  await assert.rejects(fc.resolvePrivacyFlag(ID, 'flag-1', ADMIN, 'fixed'), (e: unknown) => e instanceof fc.FinalCheckError && e.status === 409);
});

test('a held care study can be refunded', async () => {
  paperRow.status = 'held_for_privacy';
  // No charge row in this fake database, so nothing to refund, but the paper still closes.
  assert.equal(await fc.refundHeldPaper(ID), 'not_charged');
  const p = patches().find((x) => x.body.status === 'failed')!;
  assert.equal(p.query.get('status'), 'eq.held_for_privacy');
});
