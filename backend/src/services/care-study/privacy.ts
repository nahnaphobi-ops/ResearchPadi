/**
 * Client privacy checks for care study text. A care study names the client by
 * initials or a pseudonym only, so contact details and ID numbers are blocked
 * and anything that looks like a full name is flagged.
 */
export interface PrivacyIssue {
  kind: 'phone' | 'email' | 'id_number' | 'address' | 'full_name';
  severity: 'block' | 'warn';
  match: string;
  message: string;
}

const HONORIFIC = String.raw`(?:Madam|Maame|Mrs|Mr|Ms|Miss|Auntie|Aunty|Nana|Opanin|Obaapanin|Master|Baby)\.?`;
const CAPITALISED = String.raw`[A-Z][a-z]{2,}(?:-[A-Z][a-z]+)?`;

const BLOCK_RULES: { kind: PrivacyIssue['kind']; re: RegExp; message: string }[] = [
  {
    kind: 'phone',
    // Ghana numbers: 0XX XXX XXXX or +233 XX XXX XXXX, with or without spaces/dashes.
    re: /(?:\+?233[\s-]?|\b0)[235]\d(?:[\s-]?\d){7}\b/g,
    message: 'Phone numbers must not appear in your study. Remove it.',
  },
  {
    kind: 'email',
    re: /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g,
    message: 'Email addresses must not appear in your study. Remove it.',
  },
  {
    kind: 'id_number',
    // Ghana Card (GHA-123456789-0).
    re: /\bGHA-?\d{9}-?\d\b/gi,
    message: 'ID numbers must not appear in your study. Remove it.',
  },
  {
    kind: 'id_number',
    // NHIS, folder, hospital or registration numbers given with their label.
    re: /\b(?:NHIS|NHIA|folder|hospital|OPD|IPD|patient|reg(?:istration)?)\s*(?:no\.?|number|#|ID)\s*[:.]?\s*[A-Z0-9/-]*\d[A-Z0-9/-]{3,}/gi,
    message: 'Folder, NHIS and registration numbers must not appear in your study. Remove it.',
  },
  {
    kind: 'address',
    // GhanaPost GPS digital address, e.g. AK-039-5028.
    re: /\b[A-Z]{2}-\d{3,4}-\d{4}\b/g,
    message: 'Digital addresses must not appear in your study. Give only the town or community.',
  },
];

const WARN_RULES: { kind: PrivacyIssue['kind']; re: RegExp; message: string }[] = [
  {
    kind: 'address',
    re: /\b(?:house|hse|plot)\s*(?:no\.?|number|#)\s*[A-Z0-9/-]+/gi,
    message: 'This looks like a house address. Give only the town or community.',
  },
  {
    kind: 'full_name',
    // "Madam Pokuaa Mavis", "Mr. Samuel Owusu": honorific plus two or more names.
    re: new RegExp(String.raw`\b${HONORIFIC}\s+${CAPITALISED}(?:\s+${CAPITALISED})+\b`, 'g'),
    message: 'This looks like a full name. Use initials or a pseudonym for the client and family (e.g. "Madam A.K.").',
  },
];

const FULL_NAME = new RegExp(String.raw`\b(${HONORIFIC})\s+(${CAPITALISED}(?:\s+${CAPITALISED})+)\b`, 'g');

/**
 * Shorten titled full names to initials ("Mr. Samuel Owusu" → "Mr. S.O.").
 * Used on what a reviewer sees; the student's own documents are left as written.
 */
export function redactFullNames(text: string): string {
  return text.replace(FULL_NAME, (_whole, title: string, names: string) =>
    `${title} ${names.split(/\s+/).map((n) => `${n[0]}.`).join('')}`);
}

export function scanPrivacy(text: string): PrivacyIssue[] {
  const issues: PrivacyIssue[] = [];
  const seen = new Set<string>();
  for (const [rules, severity] of [[BLOCK_RULES, 'block'], [WARN_RULES, 'warn']] as const) {
    for (const rule of rules) {
      for (const m of text.matchAll(rule.re)) {
        const key = `${rule.kind}:${m[0]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        issues.push({ kind: rule.kind, severity, match: m[0].trim(), message: rule.message });
      }
    }
  }
  return issues;
}

// ── Identifiers to keep from any model (decision D5) ─────────────────────────
//
// scanPrivacy above decides what a student may save. These rules find what
// must never reach a model even when it may be saved: exact dates, named
// health facilities and ward or bed numbers, as well as everything above.

export type IdentifierKind = 'date' | 'facility' | 'ward_bed' | 'contact' | 'id_number' | 'address' | 'full_name';

export interface IdentifierSpan {
  kind: IdentifierKind;
  start: number;
  end: number;
  /** Dates only. A null year means the student wrote the day and month alone. */
  date?: { year: number | null; month: number; day: number };
}

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_WORD = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)`;
const monthOf = (word: string) => MONTH_NAMES.indexOf(word.slice(0, 3).toLowerCase()) + 1;

const DATE_RULES: { re: RegExp; parts: (m: RegExpMatchArray) => [number | null, number, number] }[] = [
  // 12 March 2026, 12th of March, 2026, 12 Mar (no year)
  { re: new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(${MONTH_WORD})(?:,?\s+(\d{4}))?\b`, 'gi'), parts: (m) => [m[3] ? +m[3] : null, monthOf(m[2]), +m[1]] },
  // March 12, 2026, March 12th 2026
  { re: new RegExp(String.raw`\b(${MONTH_WORD})\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b`, 'gi'), parts: (m) => [m[3] ? +m[3] : null, monthOf(m[1]), +m[2]] },
  // 2026-03-15
  { re: /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, parts: (m) => [+m[1], +m[2], +m[3]] },
  // 16/03/2026, 17.03.26, 18-03-2026 (day first, as written in Ghana)
  { re: /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/g, parts: (m) => [m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]] },
];

const isRealDate = (year: number | null, month: number, day: number) => {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const y = year ?? 2024; // a leap year, so 29 February without a year is accepted
  const d = new Date(Date.UTC(y, month - 1, day));
  return d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
};

// Named health facilities: one to five capitalised words, then the kind of facility.
const FACILITY_TYPE = String.raw`(?:(?:[Tt]eaching|[Rr]egional|[Dd]istrict|[Mm]unicipal|[Mm]etropolitan|[Gg]overnment|[Gg]eneral|[Mm]ilitary|[Ss]pecialist|[Mm]ission)\s+[Hh]ospital|[Hh]ospital|[Pp]olyclinic|[Cc]linic|[Hh]ealth\s+[Cc]ent(?:re|er)|[Mm]edical\s+[Cc]ent(?:re|er)|[Mm]aternity\s+[Hh]ome|[Hh]ealth\s+[Pp]ost|[Ii]nfirmary|CHPS(?:\s+[Cc]ompound)?)`;
const NOT_A_NAME = String.raw`(?:The|A|An|This|That|These|Our|Her|His|Their|At|In|To|From|Of|And|Its|Every|Each|Any|Some|Which|Whose|She|He|They|We)`;
const FACILITY = new RegExp(String.raw`\b(?:(?!${NOT_A_NAME}\b)(?:[A-Z][A-Za-z'’&-]*|\d{1,3})\s+){1,5}${FACILITY_TYPE}\b`, 'g');
const FACILITY_TYPE_AT_END = new RegExp(`${FACILITY_TYPE}$`);
/** Words that describe a unit or a kind of facility rather than name one: "Antenatal Clinic", "District Hospital". */
const GENERIC_FACILITY_WORDS = new Set([
  'antenatal', 'postnatal', 'anc', 'pnc', 'cwc', 'child', 'welfare', 'family', 'planning', 'eye', 'dental', 'diabetic', 'diabetes',
  'hypertension', 'sickle', 'cell', 'outpatient', 'opd', 'surgical', 'medical', 'paediatric', 'pediatric', 'gynae', 'gynaecology',
  'obstetric', 'mental', 'health', 'hiv', 'art', 'tb', 'nutrition', 'immunisation', 'immunization', 'fertility', 'wellness',
  'physiotherapy', 'orthopaedic', 'maternity', 'district', 'regional', 'municipal', 'metropolitan', 'government', 'general',
  'teaching', 'military', 'mission', 'specialist', 'private', 'public', 'rural', 'urban', 'community', 'nearby', 'local', 'referral',
]);
/** Ghanaian hospitals students often name by short form. */
const KNOWN_FACILITIES = /\b(?:KATH|KBTH|TTH|CCTH|UGMC|Korle[\s-]?Bu|Komfo\s+Anokye)\b/g;

const WARD_BED = /\b(?:[Ww]ard|[Bb]ed|[Rr]oom|[Cc]ubicle|[Cc]ot)\s*(?:(?:[Nn]o\.?|[Nn]umber|#)\s*)?[A-Z]?\d{1,3}[A-Z]?\b/g;

const KIND_OF_RULE: Record<PrivacyIssue['kind'], IdentifierKind> = {
  phone: 'contact', email: 'contact', id_number: 'id_number', address: 'address', full_name: 'full_name',
};

/**
 * Everything in the text that could identify a client or where she was cared
 * for, as spans. Overlaps are resolved in favour of the earlier, longer span.
 */
export function findIdentifiers(text: string): IdentifierSpan[] {
  const spans: IdentifierSpan[] = [];
  for (const rule of DATE_RULES) {
    for (const m of text.matchAll(rule.re)) {
      const [year, month, day] = rule.parts(m);
      if (isRealDate(year, month, day)) spans.push({ kind: 'date', start: m.index!, end: m.index! + m[0].length, date: { year, month, day } });
    }
  }
  for (const m of text.matchAll(FACILITY)) {
    const typeWords = m[0].match(FACILITY_TYPE_AT_END)?.[0].split(/\s+/).length ?? 1;
    const nameWords = m[0].split(/\s+/).slice(0, -typeWords);
    if (nameWords.every((w) => GENERIC_FACILITY_WORDS.has(w.toLowerCase()))) continue;
    spans.push({ kind: 'facility', start: m.index!, end: m.index! + m[0].length });
  }
  for (const m of text.matchAll(KNOWN_FACILITIES)) spans.push({ kind: 'facility', start: m.index!, end: m.index! + m[0].length });
  for (const m of text.matchAll(WARD_BED)) spans.push({ kind: 'ward_bed', start: m.index!, end: m.index! + m[0].length });
  // Contact details, ID numbers, digital and house addresses: the same rules as scanPrivacy.
  for (const rule of [...BLOCK_RULES, ...WARN_RULES.filter((r) => r.kind === 'address')]) {
    for (const m of text.matchAll(rule.re)) spans.push({ kind: KIND_OF_RULE[rule.kind], start: m.index!, end: m.index! + m[0].trimEnd().length });
  }
  for (const m of text.matchAll(FULL_NAME)) spans.push({ kind: 'full_name', start: m.index!, end: m.index! + m[0].length });

  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: IdentifierSpan[] = [];
  for (const s of spans) {
    if (kept.length && s.start < kept[kept.length - 1].end) continue;
    kept.push(s);
  }
  return kept;
}

/** Every string inside a JSON-like value, for scanning section entries. */
export function collectText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(collectText).join('\n');
  if (value && typeof value === 'object') return Object.values(value).map(collectText).join('\n');
  return '';
}

/**
 * The client's study name must be initials or a pseudonym: one name at most,
 * not a first name plus a surname. Returns an error message, or null if fine.
 */
export function checkPseudonym(raw: string): string | null {
  const name = raw.trim();
  if (!name) return 'Enter initials or a pseudonym for your client';
  if (name.length > 40) return 'Keep the pseudonym short, e.g. "Madam A.K."';
  if (/\d|@/.test(name)) return 'Use initials or a pseudonym only — no numbers or contact details';
  const words = name
    .replace(new RegExp(`^${HONORIFIC}\\s*`, 'i'), '')
    .split(/\s+/)
    .filter(Boolean)
    // Initials ("A.", "A.K.", "AK") are fine.
    .filter((w) => !/^([A-Za-z]\.?){1,3}$/.test(w));
  if (words.length >= 2) {
    return 'That looks like a full name. Use initials (e.g. "Madam A.K.") or a pseudonym, never the client\'s real full name';
  }
  return null;
}
