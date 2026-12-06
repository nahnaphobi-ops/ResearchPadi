import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LibraryItem } from '../../citations/agent/library.js';
import { pipelineConfig } from '../config.js';
import { writeKeyedPaper, type KeyedPaperDeps, type KeyedPaperInput } from '../keyed-paper.js';
import type { WriteCall } from '../draft-keys.js';
import type { ReviewLoopDeps } from '../review-loop.js';

const lib: (LibraryItem & { support: { claimId: string }[] })[] = [
  { key: 'mensah2021', support: [{ claimId: 'c1' }], record: { origin: 'crossref', doi: '10.1/a', title: 'Mobile money and saving', authors: [{ family: 'Mensah', given: 'Ama' }], year: 2021, type: 'article-journal', containerTitle: 'Journal of African Business' } },
  { key: 'owusu2019', support: [], record: { origin: 'crossref', title: 'Susu collectors', authors: [{ family: 'Owusu', given: 'Kofi' }], year: 2019, type: 'article-journal', containerTitle: 'African Review' } },
];

function input(over: Partial<KeyedPaperInput> = {}): KeyedPaperInput {
  return {
    paper: { paperId: 'p-1', topic: 'Savings', course: 'Economics', institution_name: 'UG', institution_type: 'university', programme: 'BSc' },
    chapters: [
      { num: 1, title: 'Introduction', sections: ['1.1 Background'], wordTarget: 500 },
      { num: 2, title: 'Literature Review', sections: ['2.1 Savings'], wordTarget: 500 },
    ],
    library: lib,
    planText: 'PLAN',
    claims: [{ id: 'c1', section: 'Chapter 2', status: 'supported', action: 'cite', keys: ['mensah2021'], rounds: 1 }],
    claimText: new Map([['c1', 'Traders save.']]),
    libraryStoppedBy: null,
    cfg: pipelineConfig({ PIPELINE_V2: 'true' }),
    maxSuggestions: 40,
    ...over,
  };
}

function fakeDeps(chapterText: (call: WriteCall) => string, review: ReviewLoopDeps | null = null) {
  const versions: [string, string, string][] = [];
  const steps: string[] = [];
  const calls: WriteCall[] = [];
  const deps: KeyedPaperDeps = {
    write: async (call) => {
      calls.push(call);
      return { text: call.meta.stage === 'abstract' ? 'This study examined savings.\nKeywords: savings' : chapterText(call), truncated: false };
    },
    review,
    saveVersion: async (stage, content, copy) => { versions.push([stage, content, copy]); },
    runStep: async (name, fn) => { steps.push(name); return fn(); },
    progress: async () => {},
  };
  return { deps, versions, steps, calls };
}

test('chapters cite by key; the final check gets the keyed source, the student copy and a clean citation report', async () => {
  const { deps, versions, steps } = fakeDeps((c) => `# CHAPTER ${c.meta.chapter}\nTraders save [@mensah2021].`);
  const out = await writeKeyedPaper(input({ cfg: pipelineConfig({ PIPELINE_V2: 'true', REVIEW_LOOP_ENABLED: 'false' }) }), deps);

  assert.deepEqual(steps, ['keyed-ch1', 'keyed-ch2', 'abstract']);
  assert.match(out.finalMarkdown, /^This study examined savings\.[\s\S]*Traders save \[@mensah2021\]\./);
  assert.doesNotMatch(out.finalMarkdown, /References/);
  assert.match(out.studentCopy, /Traders save \(Mensah, 2021\)\./);
  assert.match(out.studentCopy, /References\n\nMensah, A\. \(2021\)\. Mobile money and saving\./);
  assert.doesNotMatch(out.studentCopy, /Owusu/);
  assert.deepEqual(versions.map((v) => v[0]), ['draft', 'final']);
  assert.equal(out.verification.total_citations, 1);
  assert.deepEqual(out.verification.orphan_in_text, []);
  assert.deepEqual(out.verification.unused_references, ['Susu collectors']);
  assert.equal(out.verification.results[0].matched_source, 'library');
  assert.deepEqual(out.reasons, []);
});

test('the abstract is written from the student copy, never from keyed text', async () => {
  const { deps, calls } = fakeDeps(() => 'Traders save [@mensah2021].');
  await writeKeyedPaper(input({ cfg: pipelineConfig({ PIPELINE_V2: 'true', REVIEW_LOOP_ENABLED: 'false' }) }), deps);
  const abstractCall = calls.find((c) => c.meta.stage === 'abstract')!;
  assert.match(abstractCall.user, /Traders save \(Mensah, 2021\)\./);
  assert.doesNotMatch(abstractCall.user, /\[@/);
  assert.deepEqual(abstractCall.meta, { paperId: 'p-1', stage: 'abstract' });
});

test('keys still wrong after the retries, a stopped library and left-out claims become hold reasons', async () => {
  const { deps } = fakeDeps(() => 'Bad [@ghost2020].');
  const out = await writeKeyedPaper(
    input({
      cfg: pipelineConfig({ PIPELINE_V2: 'true', REVIEW_LOOP_ENABLED: 'false', DRAFT_KEY_RETRIES: '0' }),
      libraryStoppedBy: 'budget',
      claims: [{ id: 'c1', section: 'Chapter 2', status: 'unsupported', action: 'remove_or_flag', keys: [], rounds: 3 }],
    }),
    deps,
  );
  assert.deepEqual(out.reasons, [
    { code: 'citation_keys', count: 2 },
    { code: 'citation_needed', count: 2 },
    { code: 'library_stopped', count: 1 },
    { code: 'claims_left_out', count: 1 },
  ]);
  assert.doesNotMatch(out.finalMarkdown, /ghost2020/);
});

test('the review loop runs on the draft; each round is a stored step and a saved version; open issues hold the paper', async () => {
  const review: ReviewLoopDeps = {
    notes: async () => ({ notes: { summary: [], unsupported_claims: [], citation_problems: [], issues: [] }, spend: { usd: 0, inputTokens: 0, outputTokens: 0 } }),
    suggest: async (_p, _n, round) => ({
      items: round === 1
        ? [{ id: 's1', section: 'Chapter 1', type: 'correction', severity: 'high', original: 'Traders save [@mensah2021].', suggested: 'Many traders save [@mensah2021].', reason: 'Overstated.' }]
        : [{ id: 's2', section: 'Chapter 1', type: 'correction', severity: 'high', original: 'Many traders save [@mensah2021].', suggested: 'Some traders save [@mensah2021].', reason: 'Still overstated.' }],
      spend: { usd: 0, inputTokens: 0, outputTokens: 0 },
    }),
    fix: async (_p, list) => ({ replacements: new Map(list.map((s) => [s.id, s.suggested])), spend: { usd: 0, inputTokens: 0, outputTokens: 0 } }),
  };
  const { deps, versions, steps } = fakeDeps(() => 'Traders save [@mensah2021].', review);
  const out = await writeKeyedPaper(input({ chapters: [{ num: 1, title: 'Introduction', sections: ['1.1 Background'], wordTarget: 500 }] }), deps);
  assert.deepEqual(steps, ['keyed-ch1', 'review-r1', 'review-r2', 'abstract']);
  assert.deepEqual(versions.map((v) => v[0]), ['draft', 'review-r1', 'review-r2', 'final']);
  assert.match(out.finalMarkdown, /Some traders save \[@mensah2021\]\./);
  assert.deepEqual(out.reasons, [{ code: 'review_open_issues', count: 1 }]);
  assert.equal(out.review?.rounds.length, 2);
});
