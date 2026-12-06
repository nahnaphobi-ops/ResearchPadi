import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finalTextCheck, labelUse, labelsIn, promptLeaks, type ModelCall } from '../privacy-live-check.js';
import { createRedactor, PRIVACY_NOTE } from '../redaction.js';

// An invented clinic, ward and client: no real patient.

const FACILITY = 'Nkwanta Hill Test Clinic';
const RAW = `Madam Akua Mensah was first seen at ${FACILITY} on 3 March 2026 and admitted to Ward B bed 4 on 10 March 2026.`;

const call = (prompt: string, reply = ''): ModelCall => ({ kind: 'draft', prompt, reply });
const isLabel = (inner: string) => ['Facility', 'Day 1', 'Day 8', 'LMP', 'Booking date'].includes(inner);

test('the raw text leaks a date, the clinic and the ward; the redacted text leaks nothing', () => {
  const raw = promptLeaks([call(RAW)], [FACILITY]);
  const kinds = new Set(raw.map((l) => l.kind));
  assert.ok(kinds.has('date') && kinds.has('facility') && kinds.has('ward_bed'), JSON.stringify(raw));
  assert.ok(raw.some((l) => l.text.includes('Nkwanta')));

  const safe = createRedactor({ facilities: [FACILITY], corpus: [RAW] }).redact(RAW);
  assert.deepEqual(promptLeaks([call(`${PRIVACY_NOTE}\n\n${safe}`)], [FACILITY]), []);
});

test('leaks say which call they came from', () => {
  const leaks = promptLeaks([call('nothing here'), call(`Seen at ${FACILITY.toUpperCase()}`)], [FACILITY]);
  assert.deepEqual(leaks, [{ call: 1, kind: 'facility', text: FACILITY.toUpperCase() }]);
});

test('labels copied with brackets are kept; their words without brackets are counted and shown', () => {
  const uses = labelUse(
    call('She booked at [Facility] on [Booking date].', 'She booked at [Facility] on the Booking date, a Monday. Her [Booking date] visit went well.'),
    isLabel,
  );
  const facility = uses.find((u) => u.label === 'Facility')!;
  const booking = uses.find((u) => u.label === 'Booking date')!;
  assert.deepEqual([facility.kept, facility.unbracketed], [1, 0]);
  assert.deepEqual([booking.kept, booking.unbracketed], [1, 1]);
  assert.match(booking.examples[0], /on the Booking date, a Monday/);
});

test("the standard privacy note's examples are not counted as labels the call set", () => {
  const uses = labelUse(call(`${PRIVACY_NOTE}\n\nShe was seen on [Day 1].`, 'She was seen on [Day 1] at the facility.'), isLabel);
  assert.deepEqual(uses.map((u) => u.label), ['Day 1']);
});

test('labelsIn returns each label once, and only labels', () => {
  assert.deepEqual(labelsIn('[Day 1] then [Day 1], [Mensah, 2021] and [Day 8]', isLabel), ['Day 1', 'Day 8']);
});

test('the delivered text: placeholders for the student, and labels never swapped back', () => {
  const check = finalTextCheck('Seen on 3 March 2026. Reviewed on [Student to supply: date]. Discharged on [Day 12] from [Ward 2]. See [Mensah, 2021].');
  assert.equal(check.studentToSupply, 1);
  assert.deepEqual(check.leftoverLabels, ['Day 12', 'Ward 2']);
  assert.deepEqual(finalTextCheck('Nothing left to swap.'), { studentToSupply: 0, leftoverLabels: [] });
});
