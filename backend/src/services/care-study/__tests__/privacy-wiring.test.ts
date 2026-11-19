import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getTemplate } from '../template.service.js';
import { checkWork, draftSection, help, type Generate, type StudyContext } from '../care-study.service.js';
import type { CareSource } from '../guards.js';

// An invented client, facility and timeline: no real patient.

const midwifery = () => getTemplate('midwifery-family-centred')!;
const section = (key: string) => midwifery().sections.find((s) => s.key === key)!;
const sources: CareSource[] = [
  { id: 'S1', title: 'Anaemia in pregnancy in Ghana', authors: 'Mensah, Kofi', surnames: ['Mensah'], year: 2021 },
];

const study = (): StudyContext => ({
  template: midwifery(),
  pseudonym: 'Madam A.K.',
  focus: 'G2P1 with anaemia in pregnancy',
  sources,
  sections: {
    introduction: {
      entries: {
        fields: {
          where_met: 'I met her on 3 March 2026 at Nkwanta Hills District Hospital, Ward 4B, bed 7.',
          why_selected: 'She had anaemia in pregnancy.',
          period_of_care: '3 March 2026 to 20 April 2026',
        },
      },
    },
    obstetric_history: {
      entries: { fields: { past_pregnancies: 'One spontaneous vaginal delivery in 2019.', lmp: '2025-10-01', edd: '2026-07-08', booking: 'Booked on 3 March 2026 at 22 weeks.' } },
    },
  },
});

const REAL = ['3 March 2026', '20 April 2026', 'Nkwanta', '4B', 'bed 7', '2025-10-01', '2026-07-08'];

function fakeModel(reply: string) {
  const prompts: string[] = [];
  const generate: Generate = async (prompt) => { prompts.push(prompt); return reply; };
  return { generate, prompts };
}

const assertNoRealValues = (prompt: string) => {
  for (const real of REAL) assert.ok(!prompt.includes(real), `the model was sent "${real}"`);
};

test('a section draft is written from labels and comes back with the real values', async () => {
  const { generate, prompts } = fakeModel('I met Madam A.K. on [Day 1] at [Facility] ([Ward], [Bed]).');
  const result = await draftSection(study(), section('introduction'), generate);
  assert.equal(prompts.length, 1);
  assertNoRealValues(prompts[0]);
  assert.match(prompts[0], /\[Day 1\] to \[Day 49\]/);
  assert.equal(result.status, 'drafted');
  if (result.status !== 'drafted') return;
  assert.match(result.draft, /I met Madam A\.K\. on 3 March 2026 at Nkwanta Hills District Hospital \(Ward 4B, bed 7\)\./);
  assert.deepEqual(result.flaggedValues, []);
});

test('the LMP and EDD reach the model as labels; gestational age stays', async () => {
  const { generate, prompts } = fakeModel('Her LMP was [LMP] and her EDD [EDD]. She booked on [Day 1] at 22 weeks.');
  const result = await draftSection(study(), section('obstetric_history'), generate);
  assertNoRealValues(prompts[0]);
  assert.match(prompts[0], /\[LMP\]/);
  assert.match(prompts[0], /\[EDD\]/);
  assert.match(prompts[0], /22 weeks/);
  if (result.status !== 'drafted') return assert.fail('not drafted');
  assert.match(result.draft, /Her LMP was 1 October 2025 and her EDD 8 July 2026\. She booked on 3 March 2026 at 22 weeks\./);
});

test('a date label the study never used becomes a gap for the student', async () => {
  const { generate } = fakeModel('She was reviewed on [Day 40].');
  const result = await draftSection(study(), section('introduction'), generate);
  if (result.status !== 'drafted') return assert.fail('not drafted');
  assert.match(result.draft, /reviewed on \[Student to supply: date\]/);
});

test('the help box question is redacted before the model', async () => {
  const { generate, prompts } = fakeModel('Yes: on [Day 1] she was at [Facility].');
  const answer = await help(study(), 'Was it right to admit her on 3 March 2026 at Nkwanta Hills District Hospital?', generate);
  assertNoRealValues(prompts[0]);
  assert.deepEqual(answer, { kind: 'answer', message: 'Yes: on 3 March 2026 she was at Nkwanta Hills District Hospital.' });
});

test('"Check my work" reads labels and reports with the real values', async () => {
  const { generate, prompts } = fakeModel('[{"section":"introduction","message":"Check what was found on [Day 1]."}]');
  const issues = await checkWork(study(), generate);
  assertNoRealValues(prompts[0]);
  assert.ok(issues.some((i) => i.kind === 'review' && i.message === 'Check what was found on 3 March 2026.'));
});

test('CARE_STUDY_REDACTION=false switches redaction off', async () => {
  process.env.CARE_STUDY_REDACTION = 'false';
  try {
    const { generate, prompts } = fakeModel('Draft.');
    await draftSection(study(), section('introduction'), generate);
    assert.ok(prompts[0].includes('3 March 2026'));
  } finally {
    delete process.env.CARE_STUDY_REDACTION;
  }
});
