import { adminPhones } from './admins.js';
import { childLogger } from './logger.js';
import { toGhanaMsisdn } from './phone.js';
import { getReadyRedis } from './redis.js';
import { captureError, captureProblem } from './sentry.js';
import { isArkeselConfigured, sendSms } from '../services/sms/arkesel.service.js';

/**
 * Tells the owner, by SMS, when something needs a person: money that did not
 * reach a wallet, a paper that failed after every retry, model spend over the
 * daily limit, or a server error nothing caught. Each alert also goes to
 * Sentry when it is on.
 *
 * - Texts go to ALERT_PHONES (comma-separated), or to the admin phones.
 * - On in production; ALERT_SMS_ENABLED=false turns texts off, true turns them on elsewhere.
 * - At most one text per kind of alert per hour, and ALERT_SMS_DAILY_MAX (default 20) a day,
 *   counted across workers when Redis is up.
 * - A text carries ids only (a payment reference, a paper id), never student text.
 */

const log = childLogger('alerts');

export type AlertKind = 'payment_needs_manual_credit' | 'wallet_credit_failed' | 'paper_failed' | 'ai_spend_over_limit' | 'server_error';

const TITLES: Record<AlertKind, string> = {
  payment_needs_manual_credit: 'Payment received but wallet NOT credited. Credit it by hand',
  wallet_credit_failed: 'Wallet credit failed',
  paper_failed: 'A paper failed after every retry',
  ai_spend_over_limit: 'AI spend is over the daily limit',
  server_error: 'Server error nothing caught',
};

export interface AlertInfo {
  /** Short ids only: payment reference, paper id, day. Never text. */
  ids?: Record<string, string | number | undefined>;
  /** The error, for Sentry only. Never put in the text. */
  err?: unknown;
}

const ID_VALUE = /^[\w.:-]{1,64}$/;

/** The SMS text: the alert's title and its ids, at most 160 characters. */
export function alertText(kind: AlertKind, ids: AlertInfo['ids'] = {}): string {
  const parts = Object.entries(ids)
    .filter(([, v]) => v !== undefined && ID_VALUE.test(String(v)))
    .map(([k, v]) => `${k} ${v}`);
  const text = `ResearchPadi: ${TITLES[kind]}.${parts.length ? ` ${parts.join(', ')}.` : ''} See Render logs.`;
  return text.length > 160 ? `${text.slice(0, 159)}…` : text;
}

export function alertPhones(env: Record<string, string | undefined> = process.env): string[] {
  const listed = env.ALERT_PHONES?.split(',').map((p) => p.trim()).filter(Boolean);
  const phones = listed?.length ? listed : [...adminPhones()];
  return [...new Set(phones.map((p) => toGhanaMsisdn(p)).filter((p): p is string => Boolean(p)))];
}

export function alertSmsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const flag = env.ALERT_SMS_ENABLED?.trim().toLowerCase();
  if (flag === 'false') return false;
  if (flag === 'true') return true;
  return env.NODE_ENV === 'production';
}

export function alertDailyMax(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.ALERT_SMS_DAILY_MAX);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 20;
}

export interface AlertDeps {
  enabled: () => boolean;
  phones: () => string[];
  dailyMax: () => number;
  send: (to: string, text: string) => Promise<boolean>;
  /** true the first time `key` is claimed within `ttlSec`. */
  claimOnce: (key: string, ttlSec: number) => Promise<boolean>;
  /** Adds one to `key` (kept `ttlSec`) and returns the new count. */
  count: (key: string, ttlSec: number) => Promise<number>;
  report: (kind: AlertKind, info: AlertInfo) => void;
  now: () => Date;
}

export type AlertOutcome = 'sent' | 'off' | 'no_phones' | 'throttled' | 'daily_max' | 'failed';

export async function sendAlert(kind: AlertKind, info: AlertInfo = {}, deps: AlertDeps = liveDeps): Promise<AlertOutcome> {
  try {
    deps.report(kind, info);
  } catch {
    // Sentry trouble must never stop the text.
  }
  if (!deps.enabled()) return 'off';
  const phones = deps.phones();
  if (!phones.length) return 'no_phones';

  const now = deps.now();
  const hour = now.toISOString().slice(0, 13);
  const day = now.toISOString().slice(0, 10);
  try {
    if (!(await deps.claimOnce(`alert:sms:${kind}:${hour}`, 2 * 60 * 60))) return 'throttled';
    if ((await deps.count(`alert:sms:day:${day}`, 2 * 24 * 60 * 60)) > deps.dailyMax()) return 'daily_max';
    const text = alertText(kind, info.ids);
    const results = await Promise.all(phones.map((p) => deps.send(p, text)));
    return results.some(Boolean) ? 'sent' : 'failed';
  } catch (err) {
    log.warn({ kind, err: (err as Error).message }, 'Alert SMS could not be sent');
    return 'failed';
  }
}

/** Fire and forget: never throws, never waits the caller. */
export function alertOps(kind: AlertKind, info: AlertInfo = {}): void {
  void sendAlert(kind, info).then((outcome) => {
    if (outcome !== 'sent') log.info({ kind, outcome }, 'Alert not texted');
  });
}

const claimedHere = new Map<string, number>();
const countedHere = new Map<string, number>();

const liveDeps: AlertDeps = {
  enabled: () => alertSmsEnabled() && isArkeselConfigured(),
  phones: () => alertPhones(),
  dailyMax: () => alertDailyMax(),
  send: sendSms,
  async claimOnce(key, ttlSec) {
    const redis = getReadyRedis();
    if (redis) return (await redis.set(key, '1', 'EX', ttlSec, 'NX')) === 'OK';
    const until = claimedHere.get(key);
    if (until && until > Date.now()) return false;
    claimedHere.set(key, Date.now() + ttlSec * 1000);
    return true;
  },
  async count(key, ttlSec) {
    const redis = getReadyRedis();
    if (redis) {
      const n = await redis.incr(key);
      if (n === 1) await redis.expire(key, ttlSec);
      return n;
    }
    const n = (countedHere.get(key) ?? 0) + 1;
    countedHere.set(key, n);
    return n;
  },
  report(kind, info) {
    const tags = { alert: kind, ...Object.fromEntries(Object.entries(info.ids ?? {}).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])) };
    if (info.err !== undefined) captureError(info.err, tags);
    else captureProblem(TITLES[kind], tags);
  },
  now: () => new Date(),
};
