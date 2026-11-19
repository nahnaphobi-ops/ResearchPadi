import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { StructuredCall, StructuredResult } from '../../review/client.js';
import { buildCaseRecord, formatDate, parseCaseValues, type CareStudyBrief } from '../../pipeline/care-study.service.js';
import { checkCareStudyPrivacy, ruleFlags } from '../privacy-agent.js';

// An invented record, facility and set of people: no real patient.

const brief: CareStudyBrief = {
  caseFocus: 'Primigravida with anaemia in pregnancy', parity: 'primigravida', gestationAtFirstContact: 16,
  deliveryMode: 'spontaneous vaginal delivery', region: 'Bono', facility: 'Nkwanta Hills District Hospital',
};
const values = JSON.stringify({
  client: { name: 'Akua Mensah', age: 23 }, partner: { name: 'Kofi Mensah', age: 29 },
  bloodGroup: 'O', rhesus: 'positive', hbBooking: 8.9, hbLater: 10.6,
  labour: { firstStageHours: 7.5, secondStageMinutes: 30 }, baby: { sex: 'female', weightKg: 3.05, apgar1: 7, apgar5: 9 },
});
const record = buildCaseRecord(brief, parseCaseValues(values, brief)!, new Date(Date.UTC(2026, 9, 17)));

const clean = [
  'CHAPTER 1: CLIENT PROFILE',
  `Madam Akua Mensah booked at Nkwanta Hills District Hospital on ${formatDate(record.firstContact)}. Her husband Kofi Mensah came with her.`,
  `She delivered on ${formatDate(record.delivery)}.`,
  'References',
  'Owusu, K. (2021). Anaemia at Korle Bu Teaching Hospital. Ghana Medical Journal, 55(2), 1-8.',
].join('\n\n');

const leaky = [
  'CHAPTER 1: CLIENT PROFILE',
  'Madam Akua Mensah was seen by Mrs. Esi Dadzie, who gave her number, 0244 555 010.',
  'She was later moved to Asempa Polyclinic, Ward 3, on 2 January 2020.',
  'References',
  'Owusu, K. (2021). Anaemia at Korle Bu Teaching Hospital. Ghana Medical Journal, 55(2), 1-8.',
].join('\n\n');

test('the record, the order form facility and the fictional names are not flagged; references are skipped', () => {
  assert.deepEqual(ruleFlags(clean, record), []);
});

test('anything else that could identify someone is flagged by where it is and what it is', () => {
  const flags = ruleFlags(leaky, record);
  assert.deepEqual(flags.map((f) => [f.category, f.location?.paragraph]), [
    ['full_name', 2], ['contact', 2], ['facility', 3], ['ward_bed', 3], ['date', 3],
  ]);
  const phone = flags.find((f) => f.category === 'contact')!;
  assert.equal(leaky.slice(phone.location!.start!, phone.location!.start! + phone.location!.length!), '0244 555 010');
});

test('a flag holds a location and a category, never the flagged text', () => {
  const flags = ruleFlags(leaky, record);
  for (const f of flags) assert.deepEqual(Object.keys(f).sort(), ['category', 'location', 'source']);
  const stored = JSON.stringify(flags);
  for (const text of ['Dadzie', '0244', 'Asempa', 'Ward 3', '2020']) assert.ok(!stored.includes(text), text);
});

function fakeCall(reply: unknown) {
  const calls: StructuredCall[] = [];
  const call = async (c: StructuredCall): Promise<StructuredResult> => {
    calls.push(c);
    if (reply instanceof Error) throw reply;
    return { text: JSON.stringify(reply), usage: {} as never, cost: {} as never, stopReason: 'end_turn', model: c.model, latencyMs: 1 };
  };
  return { call, calls };
}

test('the model reads labelled, numbered paragraphs and its flags are kept only where they make sense', async () => {
  const { call, calls } = fakeCall({ flags: [
    { paragraph: 2, category: 'full_name' }, { paragraph: 99, category: 'facility' }, { paragraph: 3, category: 'unknown' },
  ] });
  const flags = await checkCareStudyPrivacy({ content: clean, record, call, model: 'claude-haiku-5-5' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].stage, 'privacy-check');
  assert.equal(calls[0].model, 'claude-haiku-5-5');
  const sent = calls[0].user;
  assert.match(sent, /\[P2\]/);
  assert.ok(!sent.includes(formatDate(record.firstContact)));
  assert.ok(!sent.includes('Nkwanta'));
  assert.ok(!sent.includes('Korle Bu'), 'the references are not sent');
  assert.deepEqual(flags, [{ category: 'full_name', source: 'model', location: { paragraph: 2 } }]);
});

test('a model flag where a rule already flagged is not counted twice', async () => {
  const { call } = fakeCall({ flags: [{ paragraph: 2, category: 'contact' }] });
  const flags = await checkCareStudyPrivacy({ content: leaky, record, call, model: 'claude-haiku-5-5' });
  assert.equal(flags.filter((f) => f.category === 'contact').length, 1);
});

test('when the model check fails, the paper is flagged for a person to read', async () => {
  const { call } = fakeCall(new Error('overloaded'));
  const flags = await checkCareStudyPrivacy({ content: clean, record, call, model: 'claude-haiku-5-5' });
  assert.deepEqual(flags, [{ category: 'check_failed', source: 'model', location: null }]);
});

test('a clean care study has no flags', async () => {
  const { call } = fakeCall({ flags: [] });
  assert.deepEqual(await checkCareStudyPrivacy({ content: clean, record, call, model: 'claude-haiku-5-5' }), []);
});
