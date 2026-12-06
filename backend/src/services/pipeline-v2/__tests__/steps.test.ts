import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepRunner, type StepRow, type StepStore } from '../steps.js';

/** Steps held in memory, keyed like the table's primary key (paper_id, step). */
function memoryStore() {
  const rows = new Map<string, StepRow>();
  const store: StepStore = {
    async load(paperId, step) {
      const row = rows.get(`${paperId}/${step}`);
      return row ? structuredClone(row) : null;
    },
    async save(paperId, step, row) {
      rows.set(`${paperId}/${step}`, structuredClone(row));
    },
  };
  return { store, rows };
}

test('a step runs once and its output is stored', async () => {
  const { store, rows } = memoryStore();
  const steps = stepRunner(store, 'paper-1');
  let calls = 0;
  const out = await steps.run('plan', async () => { calls++; return { claims: 3 }; });
  assert.deepEqual(out, { claims: 3 });
  assert.equal(calls, 1);
  const row = rows.get('paper-1/plan');
  assert.equal(row?.status, 'done');
  assert.deepEqual(row?.output, { claims: 3 });
  assert.equal(row?.attempts, 1);
});

test('after a crash, a finished step hands back its stored output without running again', async () => {
  const { store } = memoryStore();
  await stepRunner(store, 'paper-1').run('plan', async () => ({ claims: 3 }));
  let calls = 0;
  const resumed = await stepRunner(store, 'paper-1').run('plan', async () => { calls++; return { claims: 99 }; });
  assert.deepEqual(resumed, { claims: 3 });
  assert.equal(calls, 0, 'a finished step ran twice and was paid for twice');
});

test('a failed step is recorded, rethrown and runs again on the next attempt', async () => {
  const { store, rows } = memoryStore();
  const boom = Object.assign(new Error('the model was busy'), { status: 529 });
  await assert.rejects(stepRunner(store, 'paper-1').run('draft', async () => { throw boom; }), boom);
  assert.equal(rows.get('paper-1/draft')?.status, 'failed');

  const out = await stepRunner(store, 'paper-1').run('draft', async () => 'chapter text');
  assert.equal(out, 'chapter text');
  assert.equal(rows.get('paper-1/draft')?.attempts, 2);
});

test('a failure stores the error type and status, never its message, which can quote paper text', async () => {
  const { store, rows } = memoryStore();
  let parseError: unknown;
  try { JSON.parse('Chapter one: Ama, aged 34, was admitted'); } catch (err) { parseError = err; }
  await assert.rejects(stepRunner(store, 'paper-1').run('plan', async () => { throw parseError; }));
  const error = rows.get('paper-1/plan')?.error ?? '';
  assert.equal(error, 'SyntaxError');
  assert.doesNotMatch(error, /Ama|admitted/);

  await assert.rejects(stepRunner(store, 'paper-2').run('plan', async () => {
    throw Object.assign(new Error('Rate limited on: Ama, aged 34'), { name: 'RateLimitError', status: 429 });
  }));
  assert.equal(rows.get('paper-2/plan')?.error, 'RateLimitError (429)');
});

test('steps of different papers never share output', async () => {
  const { store } = memoryStore();
  await stepRunner(store, 'paper-1').run('plan', async () => 'one');
  assert.equal(await stepRunner(store, 'paper-2').run('plan', async () => 'two'), 'two');
});

test('step names that could collide with the key format are refused', async () => {
  const { store } = memoryStore();
  await assert.rejects(stepRunner(store, 'paper-1').run('', async () => 1));
  await assert.rejects(stepRunner(store, 'paper-1').run('plan/../draft', async () => 1));
});
