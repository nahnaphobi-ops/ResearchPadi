import { supabase } from '../../db/supabase.js';
import { childLogger } from '../../lib/logger.js';
import { getReadyRedis } from '../../lib/redis.js';
import { alertOps } from '../../lib/alerts.js';

/**
 * Daily AI spend alert. Once an hour the worker adds up today's model spend
 * (ai_usage_logs through the ai_usage_summary view, UTC day = Ghana time) and
 * logs an error once per day when it passes DAILY_AI_SPEND_ALERT_USD.
 */

const log = childLogger('spend-alert');
const DEFAULT_LIMIT_USD = 25;
const CHECK_EVERY_MS = 60 * 60 * 1000;

export function spendAlertLimitUsd(env: Record<string, string | undefined> = process.env): number {
  const raw = env.DAILY_AI_SPEND_ALERT_USD?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_LIMIT_USD;
}

export interface SpendAlertDeps {
  spendSince: (start: Date) => Promise<number>;
  /** true the first time a key is claimed (across workers when Redis is up). */
  claimOnce: (key: string) => Promise<boolean>;
  alert: (info: { day: string; spentUsd: number; limitUsd: number }) => void;
}

export async function checkDailySpend(limitUsd: number, now: Date, deps: SpendAlertDeps): Promise<'off' | 'under' | 'alerted' | 'already_alerted'> {
  if (limitUsd <= 0) return 'off';
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const spentUsd = await deps.spendSince(start);
  if (spentUsd < limitUsd) return 'under';
  const day = start.toISOString().slice(0, 10);
  if (!(await deps.claimOnce(`alert:ai-spend:${day}`))) return 'already_alerted';
  deps.alert({ day, spentUsd: Math.round(spentUsd * 100) / 100, limitUsd });
  return 'alerted';
}

const claimedHere = new Set<string>();

const liveDeps: SpendAlertDeps = {
  async spendSince(start) {
    const { data, error } = await supabase.from('ai_usage_summary').select('total_cost_usd').gte('day', start.toISOString());
    if (error) throw new Error(`Could not read AI spend: ${error.message}`);
    return ((data ?? []) as { total_cost_usd: number | string | null }[]).reduce((sum, r) => sum + Number(r.total_cost_usd ?? 0), 0);
  },
  async claimOnce(key) {
    const redis = getReadyRedis();
    if (redis) return (await redis.set(key, '1', 'EX', 2 * 24 * 60 * 60, 'NX')) === 'OK';
    if (claimedHere.has(key)) return false;
    claimedHere.add(key);
    return true;
  },
  alert(info) {
    log.error(info, 'Daily AI spend is over the alert limit');
    alertOps('ai_spend_over_limit', { ids: { day: info.day, usd: info.spentUsd } });
  },
};

let timer: NodeJS.Timeout | null = null;

export function startSpendAlerts(): void {
  if (timer) return;
  const run = () =>
    checkDailySpend(spendAlertLimitUsd(), new Date(), liveDeps).catch((err) => log.warn({ err: (err as Error).message }, 'Spend check failed'));
  setTimeout(run, 60_000).unref();
  timer = setInterval(run, CHECK_EVERY_MS);
  timer.unref();
}

export function stopSpendAlerts(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
