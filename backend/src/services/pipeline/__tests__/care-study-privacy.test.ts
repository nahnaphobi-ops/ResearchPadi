import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findIdentifiers } from '../../care-study/privacy.js';
import {
  buildCaseRecord, checkAgainstRecord, formatCaseRecord, formatDate, parseCaseValues, type CareStudyBrief,
} from '../care-study.service.js';
import { recordRedactor, writeCareStudy, type CareStudyDeps } from '../care-study-writer.service.js';

// An invented brief, facility and client: no real patient.

const brief: CareStudyBrief = {
  caseFocus: 'Primigravida with anaemia in pregnancy',
  parity: 'primigravida',
  gestationAtFirstContact: 16,
  deliveryMode: 'spontaneous vaginal delivery',
  region: 'Bono',
  facility: 'Nkwanta Hills District Hospital',
};
const TODAY = new Date(Date.UTC(2026, 9, 17));

const values = JSON.stringify({
  client: { name: 'Akua Mensah', age: 23, occupation: 'Seamstress', religion: 'Christian', maritalStatus: 'Married', education: 'JHS', ethnicity: 'Bono', residence: 'Berekum' },
  partner: { name: 'Kofi Mensah', age: 29, occupation: 'Farmer' },
  family: 'She lives with her husband.', medicalHistory: 'No chronic illness.', pastObstetric: '',
  bloodGroup: 'O', rhesus: 'positive', hbBooking: 8.9, hbLater: 10.6,
  booking: { systolic: 110, diastolic: 70, pulse: 88, temp: 36.7, resp: 18, weightKg: 58 },
  visits: [{ systolic: 110, diastolic: 70, weightKg: 60, fhr: 144 }, { systolic: 112, diastolic: 72, weightKg: 62, fhr: 140 }, { systolic: 115, diastolic: 75, weightKg: 64, fhr: 138 }],
  labour: { cervixOnAdmissionCm: 5, membranes: 'intact', firstStageHours: 7.5, secondStageMinutes: 30, thirdStageMinutes: 8, bloodLossMl: 300, perineum: 'intact' },
  baby: { sex: 'female', weightKg: 3.05, apgar1: 7, apgar5: 9 },
  postnatal: [{ systolic: 108, diastolic: 68, pulse: 84, temp: 36.8, resp: 18 }, { systolic: 110, diastolic: 70, pulse: 80, temp: 36.6, resp: 18 }],
  problems: { antenatal: ['Fatigue related to anaemia'], labour: ['Pain'], postnatal: ['Risk of infection'] },
});

const record = () => buildCaseRecord(brief, parseCaseValues(values, brief)!, TODAY);
const calendarDates = (text: string) => findIdentifiers(text).filter((s) => s.kind === 'date').map((s) => text.slice(s.start, s.end));

test('the case record reaches the model with labels for its dates and facility, gestational ages kept', () => {
  const r = record();
  const text = formatCaseRecord(r);
  const safe = recordRedactor(r).redact(text);
  assert.deepEqual(calendarDates(safe), []);
  assert.ok(!safe.includes('Nkwanta'));
  for (const label of ['[LMP]', '[EDD]', '[Booking date]', '[Facility]']) assert.ok(safe.includes(label), label);
  // Admission and delivery fall on one day in this record, so they share a label that names both.
  assert.ok(safe.includes('[Admission and delivery date]'));
  assert.ok(safe.includes('[Postnatal day 2 and discharge date]'));
  assert.match(safe, /\d+ weeks/);
  // The fictional client keeps her name.
  assert.match(safe, /Madam Akua Mensah/);
  assert.equal(recordRedactor(r).restore(safe), text);
});

test('a chapter written with the labels gets the record dates back and passes the record check', () => {
  const r = record();
  const redactor = recordRedactor(r);
  redactor.redact(formatCaseRecord(r));
  const chapter = 'CHAPTER 2: ANTENATAL CARE\nMadam Akua Mensah booked at [Facility] on [Booking date]. Her LMP was [LMP] and her EDD [EDD].';
  const restored = redactor.restore(chapter);
  assert.ok(restored.includes(formatDate(r.firstContact)));
  assert.ok(restored.includes(`EDD ${formatDate(r.edd)}`));
  assert.ok(restored.includes('Nkwanta Hills District Hospital'));
  assert.deepEqual(checkAgainstRecord(restored, r), []);
});

function fakeDeps() {
  const prompts: string[] = [];
  const queries: string[] = [];
  const chapter = (n: number) =>
    `CHAPTER ${n}: TITLE\nMadam Akua Mensah was seen at [Facility] on [Booking date] (LMP [LMP], EDD [EDD]). She delivered on [Delivery date].`;
  let chapters = 0;
  const deps: CareStudyDeps = {
    draft: async (prompt, opts) => {
      prompts.push(prompt);
      if (opts.action === 'care-study-case') return values;
      return chapter(++chapters);
    },
    supervise: async (prompt) => {
      prompts.push(prompt);
      return { text: '', truncated: false };
    },
    research: async (query) => {
      queries.push(query);
      return { ghanaian: [], citations: [] };
    },
    today: TODAY,
  };
  return { deps, prompts, queries };
}

test('no model call in a generated care study sees a calendar date or the facility', async () => {
  const { deps, prompts, queries } = fakeDeps();
  const result = await writeCareStudy({ ...brief, caseFocus: 'Primigravida with anaemia, seen at Nkwanta Hills District Hospital' }, {
    onProgress: async () => {},
    deps,
  });
  assert.ok(prompts.length >= 5);
  for (const p of prompts) {
    assert.deepEqual(calendarDates(p), [], 'a calendar date reached the model');
    assert.ok(!p.includes('Nkwanta'), 'the facility reached the model');
  }
  assert.ok(queries.every((q) => !q.includes('Nkwanta') && !q.includes('[')));
  // The student's copy has the record's real dates and the facility back.
  const r = result.record;
  assert.ok(result.content.includes(formatDate(r.firstContact)));
  assert.ok(result.content.includes(formatDate(r.delivery)));
  assert.ok(result.content.includes('Nkwanta Hills District Hospital'));
  assert.ok(!/\[(?:LMP|EDD|Facility|Booking date|Delivery date)\]/.test(result.content));
});
