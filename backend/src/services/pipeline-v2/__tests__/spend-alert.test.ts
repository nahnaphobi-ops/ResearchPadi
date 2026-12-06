import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDailySpend, spendAlertLimitUsd } from '../spend-alert.js';

const day = new Date('2026-11-18T15:00:00Z');

test('the limit comes from DAILY_AI_SPEND_ALERT_USD, and 0 turns the alert off', () => {
  assert.equal(spendAlertLimitUsd({}), 25);
  assert.equal(spendAlertLimitUsd({ DAILY_AI_SPEND_ALERT_USD: '40.5' }), 40.5);
  assert.equal(spendAlertLimitUsd({ DAILY_AI_SPEND_ALERT_USD: '0' }), 0);
  assert.equal(spendAlertLimitUsd({ DAILY_AI_SPEND_ALERT_USD: 'lots' }), 25);
});

test('spend over the limit alerts once per day', async () => {
  const alerts: unknown[] = [];
  const claimed = new Set<string>();
  const deps = {
    spendSince: async (start: Date) => { assert.equal(start.toISOString(), '2026-11-18T00:00:00.000Z'); return 31.2; },
    claimOnce: async (key: string) => { if (claimed.has(key)) return false; claimed.add(key); return true; },
    alert: (info: unknown) => { alerts.push(info); },
  };
  assert.equal(await checkDailySpend(25, day, deps), 'alerted');
  assert.equal(await checkDailySpend(25, day, deps), 'already_alerted');
  assert.deepEqual(alerts, [{ day: '2026-11-18', spentUsd: 31.2, limitUsd: 25 }]);
});

test('spend under the limit, or the alert switched off, sends nothing', async () => {
  const deps = { spendSince: async () => 3, claimOnce: async () => true, alert: () => assert.fail('alerted') };
  assert.equal(await checkDailySpend(25, day, deps), 'under');
  assert.equal(await checkDailySpend(0, day, { ...deps, spendSince: async () => 999 }), 'off');
});
