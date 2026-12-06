import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findIdentifiers } from '../privacy.js';
import { createRedactor, withRedaction, hasPrivacyLabels } from '../redaction.js';
import type { Generate } from '../care-study.service.js';

// Every name, facility, number and date below is invented for these tests.

const kinds = (text: string) => findIdentifiers(text).map((s) => `${s.kind}:${text.slice(s.start, s.end)}`);

test('finds exact dates in the formats students write', () => {
  const text = 'Booked on 12 March 2026, seen 12th of March, 2026, March 14, 2026, 2026-03-15, 16/03/2026, 17.03.26 and 18 Mar.';
  assert.deepEqual(kinds(text).filter((k) => k.startsWith('date:')), [
    'date:12 March 2026', 'date:12th of March, 2026', 'date:March 14, 2026', 'date:2026-03-15', 'date:16/03/2026', 'date:17.03.26', 'date:18 Mar',
  ]);
});

test('leaves gestation, blood pressure, times and month-year alone', () => {
  const text = 'At 37+2 weeks her BP was 120/80 mmHg at 14:20 in March 2026; Hb 10.5 g/dL; 1/2 tablet.';
  assert.deepEqual(kinds(text).filter((k) => k.startsWith('date:')), []);
});

test('finds named health facilities, not units or unnamed ones', () => {
  const text = [
    'She was referred to Nkwanta Hills District Hospital and later to Asempa Polyclinic.',
    'Follow-up at Dunkura CHPS and the Bosomfo Health Centre.',
    'She attended the Antenatal Clinic and the district hospital; the District Hospital was busy.',
  ].join(' ');
  assert.deepEqual(kinds(text).filter((k) => k.startsWith('facility:')), [
    'facility:Nkwanta Hills District Hospital', 'facility:Asempa Polyclinic', 'facility:Dunkura CHPS', 'facility:Bosomfo Health Centre',
  ]);
});

test('finds ward, bed and room numbers', () => {
  const text = 'Admitted to Ward 4B, bed no. 7, then Labour Ward 2 and room 3. The ward was quiet.';
  assert.deepEqual(kinds(text).filter((k) => k.startsWith('ward_bed:')), ['ward_bed:Ward 4B', 'ward_bed:bed no. 7', 'ward_bed:Ward 2', 'ward_bed:room 3']);
});

test('finds contact details, ID numbers and titled full names', () => {
  const text = 'Mr. Yaw Fosuhene called on 0244 123 456 from abc@example.com; folder no. 55/2026-11; Ghana Card GHA-123456789-0.';
  const found = kinds(text);
  assert.ok(found.includes('full_name:Mr. Yaw Fosuhene'));
  assert.ok(found.some((k) => k.startsWith('contact:0244')));
  assert.ok(found.includes('contact:abc@example.com'));
  assert.ok(found.some((k) => k.startsWith('id_number:folder no.')));
  assert.ok(found.includes('id_number:GHA-123456789-0'));
});

const notes = [
  'First contact on 3 March 2026 at Nkwanta Hills District Hospital, Ward 4B, bed 7.',
  'Seen again on 5 March 2026. Her brother Mr. Yaw Fosuhene visited.',
  'Her first baby was born on 2 June 2019.',
];

test('dates become days counted from the first date of care, before any model sees them', () => {
  const r = createRedactor({ corpus: notes });
  const out = r.redact(notes.join('\n'));
  assert.match(out, /First contact on \[Day 1\] at \[Facility\], \[Ward\], \[Bed\]\./);
  assert.match(out, /Seen again on \[Day 3\]\./);
  // A date long before the care keeps only how long before it was.
  assert.match(out, /born on \[6 years before Day 1\]\./);
  for (const real of ['3 March', '5 March', '2019', 'Nkwanta', '4B', 'bed 7']) assert.ok(!out.includes(real), real);
});

test('named dates keep their meaning and gestational age stays as written', () => {
  const r = createRedactor({ corpus: notes, namedDates: [{ date: '2025-10-01', label: 'LMP' }] });
  const out = r.redact('LMP 01/10/2025, booked on 3 March 2026 at 22+0 weeks.');
  assert.equal(out, 'LMP [LMP], booked on [Day 1] at 22+0 weeks.');
});

test('contact details are removed and full names shortened, for good', () => {
  const r = createRedactor({ corpus: notes });
  const out = r.redact('Mr. Yaw Fosuhene, 0244 123 456.');
  assert.equal(out, 'Mr. Y.F., [removed].');
  assert.equal(r.restore(out), 'Mr. Y.F., [removed].');
});

test("fictional names that are meant to stay are kept", () => {
  const r = createRedactor({ keepNames: ['Akua Mensah'] });
  assert.equal(r.redact('Madam Akua Mensah was seen by Mrs. Esi Dadzie.'), 'Madam Akua Mensah was seen by Mrs. E.D..');
});

test("restoring puts the student's own values back into the model's reply", () => {
  const r = createRedactor({ corpus: notes, facilities: [] });
  r.redact(notes.join('\n'));
  const reply = 'On [Day 1] she was admitted to [Facility] ([Ward], [bed]). On [Day 3] she improved. [Day 9] was planned.';
  assert.equal(
    r.restore(reply),
    'On 3 March 2026 she was admitted to Nkwanta Hills District Hospital (Ward 4B, bed 7). On 5 March 2026 she improved. [Student to supply: date] was planned.',
  );
});

test('a facility named on the order form is replaced even when no rule would find it', () => {
  const r = createRedactor({ facilities: ['Abesewa'] });
  assert.equal(r.redact('Care took place at Abesewa.'), 'Care took place at [Facility].');
  assert.equal(r.restore('At [Facility].'), 'At Abesewa.');
});

test('the same date gets the same label in every call', () => {
  const r = createRedactor({ corpus: notes });
  assert.equal(r.redact('5 March 2026'), '[Day 3]');
  assert.equal(r.redact('05/03/2026'), '[Day 3]');
});

test('withRedaction sends only labels, tells the model how to use them, and restores the reply', async () => {
  const prompts: string[] = [];
  const generate: Generate = async (prompt) => {
    prompts.push(prompt);
    return 'Admitted on [Day 1] to [Facility].';
  };
  const r = createRedactor({ corpus: notes });
  const reply = await withRedaction(generate, r)(`NOTES:\n${notes.join('\n')}`, { tier: 'drafting', maxTokens: 100, action: 'care-study-draft' });
  assert.equal(reply, 'Admitted on 3 March 2026 to Nkwanta Hills District Hospital.');
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /labels in square brackets/i);
  for (const real of ['3 March 2026', 'Nkwanta', 'Fosuhene', '4B']) assert.ok(!prompts[0].includes(real), real);
});

test('a prompt with nothing to hide is sent unchanged', async () => {
  let seen = '';
  const generate: Generate = async (prompt) => { seen = prompt; return 'ok'; };
  await withRedaction(generate, createRedactor())('Explain the stages of labour.', { tier: 'light', maxTokens: 50, action: 'care-study-help' });
  assert.equal(seen, 'Explain the stages of labour.');
  assert.equal(hasPrivacyLabels(seen), false);
});
