import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runReviewLoop, validateFix, type ReviewLoopDeps, type ReviewLoopInput } from '../review-loop.js';
import type { ReaderNotes } from '../../review/schema.js';

const NOTES: ReaderNotes = { summary: [], unsupported_claims: [], citation_problems: [], issues: [] };
const spend = { usd: 0.01, inputTokens: 100, outputTokens: 10 };
const PAPER = [
  '# CHAPTER 1',
  'Savings among traders are very very high [@mensah2021].',
  '',
  'The study used 200 respondents.',
  '',
  'Mobile money is common in Kumasi [@owusu2019].',
].join('\n');

const sugg = (id: string, original: string, suggested: string, severity: 'high' | 'medium' | 'low' = 'high') => ({
  id, section: 'Chapter 1', type: 'clarity' as const, severity, original, suggested, reason: 'Clearer.',
});

function input(over: Partial<ReviewLoopInput> = {}): ReviewLoopInput {
  return {
    content: PAPER,
    allowedKeys: new Set(['mensah2021', 'owusu2019']),
    maxRounds: 2,
    maxSuggestions: 40,
    fixesBy: 'sonnet',
    timeoutMs: 60_000,
    runStep: (_name, fn) => fn(),
    ...over,
  };
}

function deps(rounds: unknown[][], fixes: Record<string, string>[] = [], over: Partial<ReviewLoopDeps> = {}) {
  const seen: { notes: string[]; suggest: string[]; fix: string[][] } = { notes: [], suggest: [], fix: [] };
  const d: ReviewLoopDeps = {
    notes: async (paper) => { seen.notes.push(paper); return { notes: NOTES, spend }; },
    suggest: async (paper, _notes, round) => { seen.suggest.push(paper); return { items: rounds[round - 1] ?? [], spend }; },
    fix: async (_paper, list, round) => {
      seen.fix.push(list.map((s) => s.id));
      return { replacements: new Map(Object.entries(fixes[round - 1] ?? {})), spend };
    },
    ...over,
  };
  return { d, seen };
}

test('round 1 fixes flagged passages; a high-severity issue triggers round 2 on the fixed text', async () => {
  const { d, seen } = deps(
    [[sugg('s1', 'are very very high [@mensah2021].', 'are high [@mensah2021].'), sugg('s2', 'The study used 200 respondents.', 'The study surveyed 200 respondents.', 'low')], []],
    [{ s1: 'are high [@mensah2021].', s2: 'The study surveyed 200 respondents.' }],
  );
  const out = await runReviewLoop(input(), d);
  assert.equal(out.rounds.length, 2);
  assert.deepEqual(out.rounds[0].suggestions.map((s) => s.fix), ['applied', 'applied']);
  assert.match(out.content, /Savings among traders are high \[@mensah2021\]\./);
  assert.match(out.content, /surveyed 200/);
  assert.match(seen.suggest[1], /are high \[@mensah2021\]/);
  assert.deepEqual(out.openIssues, []);
  assert.equal(out.stoppedBy, null);
});

test('no high-severity suggestion in round 1 means no round 2', async () => {
  const { d } = deps([[sugg('s1', 'The study used 200 respondents.', 'It surveyed 200 respondents.', 'medium')]], [{ s1: 'It surveyed 200 respondents.' }]);
  const out = await runReviewLoop(input(), d);
  assert.equal(out.rounds.length, 1);
});

test('a fix that adds a key the passage did not have is rejected and the issue stays open', async () => {
  const { d } = deps(
    [[sugg('s1', 'The study used 200 respondents.', 'The study used 200 respondents.!')], []],
    [{ s1: 'The study used 200 respondents [@owusu2019].' }],
  );
  const out = await runReviewLoop(input(), d);
  assert.equal(out.rounds[0].suggestions[0].fix, 'rejected_keys');
  assert.match(out.content, /The study used 200 respondents\./);
  assert.deepEqual(out.openIssues.map((s) => s.id), ['s1']);
});

test('high-severity suggestions in the last round go to the supervisor even when applied', async () => {
  const r1 = sugg('s1', 'are very very high [@mensah2021].', 'are high [@mensah2021].');
  const r2 = sugg('s9', 'Mobile money is common in Kumasi [@owusu2019].', 'Mobile money is widely used in Kumasi [@owusu2019].');
  const { d } = deps([[r1], [r2]], [{ s1: 'are high [@mensah2021].' }, { s9: 'Mobile money is widely used in Kumasi [@owusu2019].' }]);
  const out = await runReviewLoop(input(), d);
  assert.equal(out.rounds.length, 2);
  assert.deepEqual(out.openIssues.map((s) => s.id), ['s9']);
});

test('with fixes by the supervisor, one round runs and nothing is changed', async () => {
  const { d, seen } = deps([[sugg('s1', 'are very very high [@mensah2021].', 'are high [@mensah2021].'), sugg('s2', 'The study used 200 respondents.', 'x', 'low')]]);
  const out = await runReviewLoop(input({ fixesBy: 'supervisor' }), d);
  assert.equal(out.rounds.length, 1);
  assert.equal(out.content, PAPER);
  assert.deepEqual(seen.fix, []);
  assert.deepEqual(out.rounds[0].suggestions.map((s) => s.fix), ['not_applied', 'not_applied']);
  assert.deepEqual(out.openIssues.map((s) => s.id), ['s1']);
});

test('the reader failing still lets the review model work alone', async () => {
  const { d } = deps([[]], [], { notes: async () => { throw Object.assign(new Error('secret paper text'), { status: 529, name: 'OverloadedError' }); } });
  const out = await runReviewLoop(input(), d);
  assert.equal(out.rounds[0].notes, null);
  assert.equal(out.rounds[0].notesError, 'OverloadedError (529)');
  assert.equal(out.stoppedBy, null);
});

test('the review model failing stops the loop, keeps the text and records only the error type', async () => {
  const { d } = deps([], [], { suggest: async () => { throw new TypeError('quote from the paper'); } });
  const out = await runReviewLoop(input(), d);
  assert.equal(out.stoppedBy, 'failed');
  assert.equal(out.content, PAPER);
  assert.equal(out.rounds[0].error, 'TypeError');
});

test('the time limit stops the loop before another round starts', async () => {
  let t = 0;
  const { d } = deps(
    [[sugg('s1', 'are very very high [@mensah2021].', 'are high [@mensah2021].')], []],
    [{ s1: 'are high [@mensah2021].' }],
    { now: () => (t += 40_000) },
  );
  const out = await runReviewLoop(input({ timeoutMs: 60_000 }), d);
  assert.equal(out.rounds.length, 1);
  assert.equal(out.stoppedBy, 'timeout');
});

test('fix checks: keys from the suggestion are allowed, author-year and new keys are not', () => {
  const s = sugg('s1', 'Traders save [@mensah2021].', 'Traders save [@mensah2021; @owusu2019].');
  const allowed = new Set(['mensah2021', 'owusu2019', 'boateng2020']);
  assert.equal(validateFix(s, 'Traders save [@mensah2021; @owusu2019].', allowed), 'ok');
  assert.equal(validateFix(s, 'Traders save [@boateng2020].', allowed), 'rejected_keys');
  assert.equal(validateFix(s, 'Traders save (Mensah, 2021).', allowed), 'rejected_keys');
  assert.equal(validateFix(s, '', allowed), 'rejected_keys');
});
