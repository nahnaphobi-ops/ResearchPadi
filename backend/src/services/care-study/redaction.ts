import { findIdentifiers, redactFullNames, type IdentifierSpan } from './privacy.js';
import type { Generate } from './care-study.service.js';

/**
 * Decision D5: no model sees a client's exact dates, the facility she was
 * cared in, or her ward or bed. Before every model call they become labels
 * ("[Day 3]", "[LMP]", "[Facility]", "[Bed]"); the model writes with the
 * labels, and its reply gets the real values back, so the student's own notes
 * and drafts keep them. Dates become days counted from the first date of care,
 * which keeps every interval (and so every gestational age) the same.
 *
 * Contact details and ID numbers are removed outright and titled full names
 * shortened to initials; those are never put back.
 */

export interface NamedDate {
  /** ISO "2025-10-01", or a Date (read in UTC). */
  date: string | Date;
  /** Shown to the model in brackets: "LMP" → [LMP]. */
  label: string;
  /** What the label becomes in the reply when the date was never seen written; default "1 October 2025". */
  display?: string;
}

export interface RedactorOptions {
  /** The student's own text: sets day 1 (the earliest date of care) so labels are the same in every call. */
  corpus?: string[];
  /** Dates whose meaning is known, kept as that meaning rather than a day number. */
  namedDates?: NamedDate[];
  /** Facility names given outright, such as the order form's facility, replaced even when no rule finds them. */
  facilities?: string[];
  /** Names that are fictional by design (the generated client) and stay as written. */
  keepNames?: string[];
}

export interface Redactor {
  redact(text: string): string;
  restore(text: string): string;
}

const DAY_MS = 86_400_000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** Dates further back than this from the latest one are history (an earlier birth), not this episode of care. */
const CARE_WINDOW_DAYS = 400;

const dayNumber = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / DAY_MS;
const fromIso = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return dayNumber(y, m, d);
};
const display = (n: number) => {
  const d = new Date(n * DAY_MS);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();

/** A date written without a year is taken as the one nearest the reference day. */
function resolveDay(date: NonNullable<IdentifierSpan['date']>, referenceDay: number): number {
  if (date.year !== null) return dayNumber(date.year, date.month, date.day);
  const refYear = new Date(referenceDay * DAY_MS).getUTCFullYear();
  return [refYear - 1, refYear, refYear + 1]
    .map((y) => dayNumber(y, date.month, date.day))
    .reduce((best, n) => (Math.abs(n - referenceDay) < Math.abs(best - referenceDay) ? n : best));
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function relativeLabel(day: number, anchor: number): string {
  const diff = day - anchor;
  if (diff >= 0) return `Day ${diff + 1}`;
  if (-diff <= 365) return `${plural(-diff, 'day')} before Day 1`;
  return `${plural(Math.floor(-diff / 365.25), 'year')} before Day 1`;
}

const WARD_TYPE = /^(ward|bed|room|cubicle|cot)/i;

/** Labels a reply may use that this study never set: the student fills them in. */
const UNKNOWN_DATE_LABEL = /^(?:day \d+|.+ before day 1(?: \(\d+\))?)$/i;
const UNKNOWN_PLACE_LABEL = /^(facility|ward|bed|room|cubicle|cot)(?: \d+)?$/i;

export function createRedactor(opts: RedactorOptions = {}): Redactor {
  /** label (lower case) → the value it stands for, as first written. */
  const values = new Map<string, string>();
  /** day number → its label. */
  const dateLabels = new Map<number, string>();
  /** facility or ward/bed, normalised → its label. */
  const placeLabels = new Map<string, string>();
  const placeCounts = new Map<string, number>();
  const keepNames = (opts.keepNames ?? []).map(norm).filter(Boolean);
  const facilities = (opts.facilities ?? []).map(tidy).filter((f) => f.length >= 3);

  const register = (label: string, value: string) => {
    if (!values.has(label.toLowerCase())) values.set(label.toLowerCase(), value);
    return `[${label}]`;
  };
  const uniqueLabel = (base: string) => {
    let label = base;
    for (let n = 2; values.has(label.toLowerCase()); n++) label = `${base} (${n})`;
    return label;
  };

  for (const nd of opts.namedDates ?? []) {
    const day = typeof nd.date === 'string' ? fromIso(nd.date.slice(0, 10)) : Math.floor(nd.date.getTime() / DAY_MS);
    if (Number.isNaN(day)) continue;
    const value = nd.display ?? display(day);
    const existing = dateLabels.get(day);
    if (existing) {
      // Two events on one day share a label naming both: [Admission and delivery date].
      const merged = `${existing.replace(/ date$/i, '')} and ${nd.label.charAt(0).toLowerCase()}${nd.label.slice(1)}`;
      dateLabels.set(day, merged);
      register(merged, value);
    } else {
      dateLabels.set(day, nd.label);
    }
    // Each event's own label still comes back right if a reply uses it.
    register(nd.label, value);
  }

  // Day 1 is the earliest date of care in the student's own text; older dates are history.
  const named = new Set(dateLabels.keys());
  const corpusSpans = (opts.corpus ?? []).flatMap((t) => findIdentifiers(t).filter((s) => s.kind === 'date'));
  const withYear = corpusSpans.filter((s) => s.date!.year !== null).map((s) => resolveDay(s.date!, 0));
  const reference = withYear.length ? Math.max(...withYear) : Math.floor(Date.now() / DAY_MS);
  const careDays = corpusSpans.map((s) => resolveDay(s.date!, reference)).filter((d) => !named.has(d));
  const latest = careDays.length ? Math.max(...careDays) : null;
  let anchor: number | null = latest === null ? null : Math.min(...careDays.filter((d) => d >= latest - CARE_WINDOW_DAYS));

  const dateLabel = (day: number) => {
    const known = dateLabels.get(day);
    if (known) return `[${known}]`;
    if (anchor === null) anchor = day;
    const label = uniqueLabel(relativeLabel(day, anchor));
    dateLabels.set(day, label);
    return `[${label}]`;
  };

  const placeLabel = (kind: 'facility' | 'ward_bed', written: string) => {
    const base = kind === 'facility' ? 'Facility' : (written.match(WARD_TYPE)?.[1] ?? 'Ward').replace(/^./, (c) => c.toUpperCase());
    const key = `${base}:${norm(written)}`;
    const known = placeLabels.get(key);
    if (known) return `[${known}]`;
    const n = (placeCounts.get(base) ?? 0) + 1;
    placeCounts.set(base, n);
    const label = n === 1 ? base : `${base} ${n}`;
    placeLabels.set(key, label);
    return register(label, written);
  };

  const facilityRes = facilities.map((f) => new RegExp(`(?<![\\w])${escape(f).replace(/ /g, '\\s+')}(?![\\w])`, 'gi'));
  for (const f of facilities) placeLabel('facility', f);

  function spansOf(text: string): IdentifierSpan[] {
    const given = facilityRes.flatMap((re) => [...text.matchAll(re)].map((m): IdentifierSpan => ({ kind: 'facility', start: m.index!, end: m.index! + m[0].length })));
    const all = [...given, ...findIdentifiers(text)].sort((a, b) => a.start - b.start || b.end - a.end);
    const kept: IdentifierSpan[] = [];
    for (const s of all) if (!kept.length || s.start >= kept[kept.length - 1].end) kept.push(s);
    return kept;
  }

  function replacement(span: IdentifierSpan, written: string): string {
    switch (span.kind) {
      case 'date': {
        const label = dateLabel(resolveDay(span.date!, anchor ?? reference));
        // The reply gets the date back as the student first wrote it.
        const key = label.slice(1, -1).toLowerCase();
        if (!values.has(key)) values.set(key, written);
        return label;
      }
      case 'facility':
        // A given facility keeps the label it was registered with, however it is written.
        return placeLabel('facility', facilities.find((f) => norm(f) === norm(written)) ?? written);
      case 'ward_bed':
        return placeLabel('ward_bed', written);
      case 'full_name':
        return keepNames.some((k) => norm(written).includes(k)) ? written : redactFullNames(written);
      default:
        return '[removed]';
    }
  }

  return {
    redact(text) {
      let out = '';
      let at = 0;
      for (const s of spansOf(text)) {
        out += text.slice(at, s.start) + replacement(s, text.slice(s.start, s.end));
        at = s.end;
      }
      return out + text.slice(at);
    },
    restore(text) {
      return text.replace(/\[([^[\]\n]{1,60})\]/g, (whole, inner: string) => {
        const key = norm(inner);
        const value = values.get(key);
        if (value !== undefined) return value;
        if (UNKNOWN_DATE_LABEL.test(key)) return '[Student to supply: date]';
        const place = key.match(UNKNOWN_PLACE_LABEL);
        if (place) return `[Student to supply: ${place[1]}]`;
        return whole;
      });
    },
  };
}

/** Told to the model whenever a request carries labels. */
export const PRIVACY_NOTE = 'PRIVACY: dates, health facilities and ward or bed numbers in this request are replaced with labels in square brackets, such as [Day 3], [LMP] or [Facility]. Copy a label exactly, brackets included, wherever you need that date or place. Never replace a label with a real or made-up date, name or number.';

/** True when the text carries one of the generic labels. */
export function hasPrivacyLabels(text: string): boolean {
  return /\[(?:Day \d+|[^[\]\n]{1,40} before Day 1(?: \(\d+\))?|(?:Facility|Ward|Bed|Room|Cubicle|Cot)(?: \d+)?|removed)\]/i.test(text);
}

/** A model call that only ever sees labels, and whose reply comes back with the real values. */
export function withRedaction(generate: Generate, redactor: Redactor): Generate {
  return async (prompt, opts) => {
    const safe = redactor.redact(prompt);
    const sent = safe === prompt ? prompt : `${PRIVACY_NOTE}\n\n${safe}`;
    return redactor.restore(await generate(sent, opts));
  };
}

/** Redaction is on unless CARE_STUDY_REDACTION=false (a kill switch, not a setting to leave off). */
export const redactionEnabled = (env: Record<string, string | undefined> = process.env) => env.CARE_STUDY_REDACTION !== 'false';
