import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LibraryItem } from '../../citations/agent/library.js';
import type { ClaimOutcome } from '../../citations/agent/agent.js';
import { CITATION_NEEDED } from '../keys.js';
import { draftKeyedChapter, keyedDraftSystem, keyedEvidenceBrief, type WriteCall } from '../draft-keys.js';

const lib: LibraryItem[] = [
  { key: 'mensah2021', record: { origin: 'crossref', doi: '10.1/a', title: 'Mobile money and saving', authors: [{ family: 'Mensah', given: 'Ama' }, { family: 'Owusu', given: 'Kofi' }], year: 2021, type: 'article-journal', containerTitle: 'Journal of African Business' } },
  { key: 'creswell2018', record: { origin: 'crossref', title: 'Research design', authors: [{ family: 'Creswell', given: 'John' }], year: 2018, type: 'book', publisher: 'SAGE' } },
];
const supportByKey = new Map([['mensah2021', ['c1']]]);
const chapter = { num: 2, title: 'Literature Review', sections: ['2.1 Introduction', '2.2 Savings'], wordTarget: 2000 };
const paper = { paperId: 'p-1', topic: 'Savings among market women', course: 'Economics', institution_name: 'University of Ghana', institution_type: 'university', programme: 'BSc Economics' };

function writer(outputs: string[]) {
  const calls: WriteCall[] = [];
  const write = async (call: WriteCall) => {
    calls.push(call);
    return { text: outputs[Math.min(calls.length - 1, outputs.length - 1)], truncated: false };
  };
  return { calls, write };
}

test('the system prompt lists every library key, marks methods texts and carries the plan', () => {
  const system = keyedDraftSystem('PLAN: three objectives', lib, supportByKey);
  assert.match(system, /@mensah2021 — Mensah & Owusu \(2021\)\. Mobile money and saving\. Journal of African Business\./);
  assert.match(system, /@creswell2018 — Creswell \(2018\)\. Research design\. SAGE\. \(methods text\)/);
  assert.match(system, /PLAN: three objectives/);
  assert.match(system, /\[@key\]/);
});

test('a chapter citing only library keys is accepted at the first attempt', async () => {
  const { calls, write } = writer(['# CHAPTER 2\nSavings rose [@mensah2021].']);
  const out = await draftKeyedChapter({ chapter, paper, system: 'SYS', library: lib, previous: '', retries: 2, write });
  assert.equal(out.attempts, 1);
  assert.deepEqual(out.unknownKeys, []);
  assert.equal(calls[0].system, 'SYS');
  assert.deepEqual(calls[0].meta, { paperId: 'p-1', stage: 'draft', chapter: 2, attempt: 1 });
});

test('an unknown key rejects the chapter; the retry is told which keys were wrong', async () => {
  const { calls, write } = writer(['Bad [@ghost2020] and (Asante, 2018).', 'Good [@mensah2021].']);
  const out = await draftKeyedChapter({ chapter, paper, system: 'SYS', library: lib, previous: '', retries: 2, write });
  assert.equal(out.attempts, 2);
  assert.equal(out.text, 'Good [@mensah2021].');
  assert.match(calls[1].user, /ghost2020/);
  assert.match(calls[1].user, /1 author-year citation/);
  assert.equal(calls[1].meta.attempt, 2);
});

test('after the last retry, unknown keys are taken out and reported for the supervisor', async () => {
  const { calls, write } = writer(['Still bad [@ghost2020].']);
  const out = await draftKeyedChapter({ chapter, paper, system: 'SYS', library: lib, previous: '', retries: 2, write });
  assert.equal(calls.length, 3);
  assert.equal(out.text, `Still bad ${CITATION_NEEDED}.`);
  assert.deepEqual(out.unknownKeys, ['ghost2020']);
});

test('the evidence brief tells the drafter per claim which keys to cite, soften with, or to leave the claim out', () => {
  const claims: ClaimOutcome[] = [
    { id: 'c1', section: 'Chapter 2', status: 'supported', action: 'cite', keys: ['mensah2021'], rounds: 1 },
    { id: 'c2', section: 'Chapter 2', status: 'weak', action: 'soften', keys: ['mensah2021'], rounds: 2 },
    { id: 'c3', section: 'Chapter 1', status: 'unsupported', action: 'remove_or_flag', keys: [], rounds: 3 },
  ];
  const brief = keyedEvidenceBrief(claims, new Map([['c1', 'Traders save.'], ['c2', 'Savings doubled.'], ['c3', 'Most traders are rich.']]));
  assert.match(brief, /c1 \(Chapter 2\) CITE \[@mensah2021\]: Traders save\./);
  assert.match(brief, /c2 \(Chapter 2\) SOFTEN[^\n]*\[@mensah2021\][^\n]*Savings doubled\./);
  assert.match(brief, /c3 \(Chapter 1\) LEAVE OUT[^\n]*Most traders are rich\./);
});
