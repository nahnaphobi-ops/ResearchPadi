import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alertDailyMax, alertPhones, alertSmsEnabled, alertText, sendAlert, type AlertDeps } from '../alerts.js';
import { scrubEvent } from '../sentry.js';

function fakeDeps(over: Partial<AlertDeps> = {}) {
  const sent: { to: string; text: string }[] = [];
  const reported: string[] = [];
  const claimed = new Set<string>();
  const counts = new Map<string, number>();
  const deps: AlertDeps = {
    enabled: () => true,
    phones: () => ['233244123456'],
    dailyMax: () => 20,
    send: async (to, text) => {
      sent.push({ to, text });
      return true;
    },
    claimOnce: async (key) => (claimed.has(key) ? false : (claimed.add(key), true)),
    count: async (key) => {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return n;
    },
    report: (kind) => reported.push(kind),
    now: () => new Date('2026-11-19T10:15:00Z'),
    ...over,
  };
  return { deps, sent, reported };
}

test('an alert texts its title and ids, and is reported', async () => {
  const { deps, sent, reported } = fakeDeps();
  assert.equal(await sendAlert('payment_needs_manual_credit', { ids: { ref: 'RP-1700000000000-ab12cd34' } }, deps), 'sent');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, '233244123456');
  assert.match(sent[0].text, /^ResearchPadi: Payment received but wallet NOT credited/);
  assert.match(sent[0].text, /ref RP-1700000000000-ab12cd34/);
  assert.deepEqual(reported, ['payment_needs_manual_credit']);
});

test('the same kind of alert is texted once an hour; another kind still goes', async () => {
  const { deps, sent } = fakeDeps();
  assert.equal(await sendAlert('paper_failed', { ids: { paper: 'a' } }, deps), 'sent');
  assert.equal(await sendAlert('paper_failed', { ids: { paper: 'b' } }, deps), 'throttled');
  assert.equal(await sendAlert('wallet_credit_failed', {}, deps), 'sent');
  assert.equal(sent.length, 2);
});

test('texts stop at the daily maximum', async () => {
  let hour = 0;
  const { deps, sent } = fakeDeps({ dailyMax: () => 2, now: () => new Date(Date.UTC(2026, 10, 19, hour++)) });
  const outcomes = [];
  for (let i = 0; i < 4; i++) outcomes.push(await sendAlert('server_error', {}, deps));
  assert.deepEqual(outcomes, ['sent', 'sent', 'daily_max', 'daily_max']);
  assert.equal(sent.length, 2);
});

test('off or with no phones, nothing is texted but Sentry still hears of it', async () => {
  const off = fakeDeps({ enabled: () => false });
  assert.equal(await sendAlert('server_error', {}, off.deps), 'off');
  assert.deepEqual(off.reported, ['server_error']);
  const none = fakeDeps({ phones: () => [] });
  assert.equal(await sendAlert('server_error', {}, none.deps), 'no_phones');
  assert.equal(off.sent.length + none.sent.length, 0);
});

test('a failing SMS gateway or store never throws', async () => {
  const gateway = fakeDeps({ send: async () => false });
  assert.equal(await sendAlert('server_error', {}, gateway.deps), 'failed');
  const store = fakeDeps({ claimOnce: async () => { throw new Error('redis down'); } });
  assert.equal(await sendAlert('server_error', {}, store.deps), 'failed');
  const sentry = fakeDeps({ report: () => { throw new Error('sentry down'); } });
  assert.equal(await sendAlert('server_error', {}, sentry.deps), 'sent');
});

test('the text keeps only id-shaped values and fits one SMS', () => {
  const text = alertText('paper_failed', { paper: 'b3f1c2d4-0000-4000-8000-000000000001', note: 'my thesis on malaria in Kumasi', empty: undefined });
  assert.match(text, /paper b3f1c2d4-0000-4000-8000-000000000001/);
  assert.doesNotMatch(text, /malaria|note|empty/);
  assert.ok(alertText('payment_needs_manual_credit', { ref: 'x'.repeat(64), ref2: 'y'.repeat(64) }).length <= 160);
});

test('alert phones: ALERT_PHONES first, else the admin phones, as 233… numbers', () => {
  assert.deepEqual(alertPhones({ ALERT_PHONES: '0244123456, +233501112222, junk' }), ['233244123456', '233501112222']);
  const saved = { one: process.env.ADMIN_PHONE, many: process.env.ADMIN_PHONES };
  process.env.ADMIN_PHONE = '0244123456';
  delete process.env.ADMIN_PHONES;
  try {
    assert.deepEqual(alertPhones({}), ['233244123456']);
  } finally {
    if (saved.one === undefined) delete process.env.ADMIN_PHONE;
    else process.env.ADMIN_PHONE = saved.one;
    if (saved.many !== undefined) process.env.ADMIN_PHONES = saved.many;
  }
});

test('texts are on in production unless switched off, and off elsewhere unless switched on', () => {
  assert.equal(alertSmsEnabled({ NODE_ENV: 'production' }), true);
  assert.equal(alertSmsEnabled({ NODE_ENV: 'production', ALERT_SMS_ENABLED: 'false' }), false);
  assert.equal(alertSmsEnabled({ NODE_ENV: 'development' }), false);
  assert.equal(alertSmsEnabled({ NODE_ENV: 'development', ALERT_SMS_ENABLED: 'true' }), true);
  assert.equal(alertDailyMax({}), 20);
  assert.equal(alertDailyMax({ ALERT_SMS_DAILY_MAX: '5' }), 5);
  assert.equal(alertDailyMax({ ALERT_SMS_DAILY_MAX: 'lots' }), 20);
});

test('Sentry events lose bodies, headers, users, extras, breadcrumbs and local variables', () => {
  const event = scrubEvent({
    type: undefined,
    message: 'x'.repeat(400),
    request: {
      method: 'POST',
      url: 'https://api.example.test/api/shared/9f8e7d6c5b4a39281706f5e4d3c2b1a0/papers?token=secret',
      data: { content: 'Chapter One: my invented study text' },
      headers: { authorization: 'Bearer abc', cookie: 'sid=1' },
      cookies: { sid: '1' },
      query_string: 'token=secret',
    },
    user: { id: 'u1', ip_address: '1.2.3.4' },
    extra: { prompt: 'invented prompt' },
    breadcrumbs: [{ message: 'invented log line' }],
    exception: {
      values: [
        {
          type: 'Error',
          value: 'duplicate key: Key (phone)=(+233244123456) for ama@example.test',
          stacktrace: { frames: [{ filename: 'a.js', lineno: 1, vars: { text: 'invented paragraph' } }] },
        },
      ],
    },
  });
  assert.deepEqual(event.request, { method: 'POST', url: 'https://api.example.test/api/shared/:id/papers' });
  assert.equal(event.user, undefined);
  assert.equal(event.extra, undefined);
  assert.equal(event.breadcrumbs, undefined);
  assert.ok(event.message!.length <= 301);
  const ex = event.exception!.values![0];
  assert.equal(ex.value, 'duplicate key: Key (phone)=([phone]) for [email]');
  assert.equal(ex.stacktrace!.frames![0].vars, undefined);
  assert.equal(ex.stacktrace!.frames![0].lineno, 1);
});
