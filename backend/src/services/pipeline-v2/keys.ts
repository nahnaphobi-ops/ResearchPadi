import type { LibraryItem } from '../citations/agent/library.js';
import type { ScholarlyRecord } from '../citations/agent/record.js';
import { buildReferenceList } from '../pipeline/references.service.js';
import { libraryToPaperSources } from './library-bridge.js';

/**
 * Citation keys in a v2 draft. The drafter writes Pandoc citations that name
 * library keys ([@mensah2021], [see @a, p. 5; @b], @mensah2021 found...).
 * This file finds them, checks every key against the paper's library, and
 * turns the keyed Markdown into the APA author-date copy students read until
 * Pandoc builds the files (Phase 4).
 */

/** Put where a citation had to be removed, so the supervisor sees the gap. */
export const CITATION_NEEDED = '[citation needed]';

export interface CitationItem {
  key: string;
  /** Words before the key, for example "see". */
  prefix: string;
  /** Words after the key, for example "p. 5". */
  locator: string;
  /** [-@key]: the year only. */
  suppressAuthor: boolean;
}

export interface CitationUse {
  kind: 'bracket' | 'narrative';
  start: number;
  end: number;
  items: CitationItem[];
}

// Pandoc citation keys: a letter, digit or _, then the same or internal
// punctuation (punctuation only when more key characters follow).
const KEY = String.raw`[A-Za-z0-9_](?:[A-Za-z0-9_]|[:.#$%&+?<>~/-](?=[A-Za-z0-9_]))*`;
const ITEM = new RegExp(String.raw`^\s*(?:(.*?)\s+)?(-)?@(${KEY})(.*?)\s*$`, 's');
const GROUP = /(?<![!\\])\[([^[\]\n]*@[^[\]\n]*)\](?![(:])/g;
const NARRATIVE = new RegExp(String.raw`(?<![\w\\@.])@(${KEY})`, 'g');

/** Same length, so positions in the masked text are positions in the original. */
const blank = (s: string) => s.replace(/[^\n]/g, ' ');

function parseGroup(inner: string): CitationItem[] | null {
  const items: CitationItem[] = [];
  for (const part of inner.split(';')) {
    const m = part.match(ITEM);
    if (!m) return null;
    items.push({ key: m[3], prefix: (m[1] ?? '').trim(), locator: m[4].replace(/^\s*,\s*/, '').trim(), suppressAuthor: m[2] === '-' });
  }
  return items;
}

/** Every citation in the text, in order. */
export function findCitations(md: string): CitationUse[] {
  const uses: CitationUse[] = [];
  // Link targets, bare URLs and code never hold citations.
  let masked = md
    .replace(/\]\([^)\s]*\)/g, blank)
    .replace(/https?:\/\/\S+/g, blank)
    .replace(/`[^`\n]*`/g, blank);
  for (const m of masked.matchAll(GROUP)) {
    const items = parseGroup(m[1]);
    if (!items) continue;
    uses.push({ kind: 'bracket', start: m.index!, end: m.index! + m[0].length, items });
  }
  for (const u of uses) masked = masked.slice(0, u.start) + blank(masked.slice(u.start, u.end)) + masked.slice(u.end);
  for (const m of masked.matchAll(NARRATIVE)) {
    uses.push({ kind: 'narrative', start: m.index!, end: m.index! + m[0].length, items: [{ key: m[1], prefix: '', locator: '', suppressAuthor: false }] });
  }
  return uses.sort((a, b) => a.start - b.start);
}

/** Keys cited, each once, in the order first cited. */
export function citedKeys(md: string): string[] {
  return [...new Set(findCitations(md).flatMap((u) => u.items.map((i) => i.key)))];
}

// (Mensah, 2021), (Owusu & Adjei, 2019), (Boateng et al., 2020a), (Ghana Health Service, n.d.)
const NAME = String.raw`[A-Z][\p{L}'’-]+(?:\s+[A-Z][\p{L}'’-]+)*`;
const AUTHOR_YEAR_PART = new RegExp(
  String.raw`^\s*(?:(?:see(?:\s+also)?|e\.g\.,?|cf\.)\s+)?${NAME}(?:\s+et\s+al\.)?(?:\s*(?:&|and)\s+${NAME})?,\s*(?:(?:19|20)\d{2}[a-z]?|n\.d\.)(?:,\s*pp?\.\s*[\d–-]+)?\s*$`,
  'u',
);

/** Author-year citations: the drafter must cite by key, so each one is a fault. */
export function countAuthorYear(md: string): number {
  let n = 0;
  for (const m of md.matchAll(/\(([^()\n]{3,400})\)/g)) {
    for (const part of m[1].split(';')) if (AUTHOR_YEAR_PART.test(part)) n++;
  }
  return n;
}

export interface KeyCheck {
  /** Keys not in the library, each once, in order. */
  unknown: string[];
  authorYear: number;
  ok: boolean;
}

export function checkCitations(md: string, allowed: ReadonlySet<string>): KeyCheck {
  const unknown = citedKeys(md).filter((k) => !allowed.has(k));
  const authorYear = countAuthorYear(md);
  return { unknown, authorYear, ok: unknown.length === 0 && authorYear === 0 };
}

function formatItem(i: CitationItem): string {
  return `${i.prefix ? `${i.prefix} ` : ''}${i.suppressAuthor ? '-' : ''}@${i.key}${i.locator ? `, ${i.locator}` : ''}`;
}

/** Drops keys that are not in the library; a citation left with none becomes CITATION_NEEDED. */
export function stripUnknownCitations(md: string, allowed: ReadonlySet<string>): string {
  let out = md;
  for (const u of findCitations(md).reverse()) {
    const kept = u.items.filter((i) => allowed.has(i.key));
    if (kept.length === u.items.length) continue;
    const replacement = kept.length ? `[${kept.map(formatItem).join('; ')}]` : CITATION_NEEDED;
    out = out.slice(0, u.start) + replacement + out.slice(u.end);
  }
  return out;
}

// ---- the student copy (APA 7 author-date) ----

interface Label {
  paren: string;
  narrative: string;
  year: string;
}

function families(r: ScholarlyRecord): string[] {
  const names = r.authors.map((a) => a.family.trim()).filter(Boolean);
  if (names.length) return names;
  return [r.publisher?.trim() || r.title.split(/\s+/).slice(0, 4).join(' ')];
}

function initials(given: string): string {
  return given.split(/[\s.]+/).filter(Boolean).map((p) => p.split('-').map((x) => `${x[0].toUpperCase()}.`).join('-')).join(' ');
}

function suffix(n: number): string {
  let s = '';
  for (let i = n; i >= 0; i = Math.floor(i / 26) - 1) s = String.fromCharCode(97 + (i % 26)) + s;
  return s;
}

/**
 * In-text labels for the cited works. Two works with the same names and year:
 * a/b by title when they are by the same people, the first author's initials
 * when they are different people (APA 7, 8.19 and 8.20).
 */
function citationLabels(keys: string[], lib: LibraryItem[]): Map<string, Label> {
  const byKey = new Map(lib.map((i) => [i.key, i.record]));
  const cited = keys.filter((k) => byKey.has(k)).map((k) => ({ key: k, r: byKey.get(k)! }));
  const groups = new Map<string, typeof cited>();
  for (const c of cited) {
    const g = `${families(c.r).join('|')}#${c.r.year ?? 'nd'}`;
    groups.set(g, [...(groups.get(g) ?? []), c]);
  }

  const labels = new Map<string, Label>();
  for (const group of groups.values()) {
    const identity = (r: ScholarlyRecord) => r.authors.map((a) => `${a.family}/${a.given}`).join('|') || families(r).join('|');
    const people = new Set(group.map((c) => identity(c.r)));
    const suffixes = new Map<string, string>();
    for (const who of people) {
      const works = group.filter((c) => identity(c.r) === who).sort((a, b) => a.r.title.localeCompare(b.r.title));
      if (works.length > 1) works.forEach((w, i) => suffixes.set(w.key, suffix(i)));
    }
    for (const c of group) {
      const fam = families(c.r);
      const given = c.r.authors[0]?.given?.trim();
      const first = people.size > 1 && given ? `${initials(given)} ${fam[0]}` : fam[0];
      const paren = fam.length === 1 ? first : fam.length === 2 ? `${first} & ${fam[1]}` : `${first} et al.`;
      const narrative = fam.length === 2 ? `${first} and ${fam[1]}` : paren;
      const s = suffixes.get(c.key) ?? '';
      const year = c.r.year != null ? `${c.r.year}${s}` : `n.d.${s ? `-${s}` : ''}`;
      labels.set(c.key, { paren, narrative, year });
    }
  }
  return labels;
}

const FIGURE = /^:::\s*\{[^}\n]*\}[ \t]*\n([\s\S]*?)\n:::[ \t]*$/gm;

function renderFigures(md: string): string {
  return md.replace(FIGURE, (_all, body: string) => {
    const field = (name: string) => body.match(new RegExp(`^${name}:\\s*(.+)$`, 'mi'))?.[1].trim() ?? '';
    const caption = field('Caption');
    const description = field('Description');
    return [caption ? `Figure: ${caption}` : 'Figure', description ? `[Diagram to be added: ${description}]` : ''].filter(Boolean).join('\n');
  });
}

/** The keyed draft as students read it today: author-date citations, figure placeholders as plain lines. */
export function renderStudentCopy(md: string, lib: LibraryItem[]): string {
  const uses = findCitations(md);
  const labels = citationLabels(citedKeys(md), lib);
  let out = md;
  for (const u of [...uses].reverse()) {
    let text: string;
    if (u.kind === 'narrative') {
      const l = labels.get(u.items[0].key);
      text = l ? `${l.narrative} (${l.year})` : CITATION_NEEDED;
    } else {
      const parts = u.items.map((i) => {
        const l = labels.get(i.key);
        if (!l) return null;
        const core = i.suppressAuthor ? l.year : `${l.paren}, ${l.year}`;
        return `${i.prefix ? `${i.prefix} ` : ''}${core}${i.locator ? `, ${i.locator}` : ''}`;
      });
      text = parts.every((p) => p === null) ? CITATION_NEEDED : `(${parts.filter(Boolean).join('; ')})`;
    }
    out = out.slice(0, u.start) + text + out.slice(u.end);
  }
  return renderFigures(out);
}

/** APA reference list of exactly the works the draft cites, with the same a/b years as the text. */
export function referenceListFor(md: string, lib: LibraryItem[]): string {
  const keys = citedKeys(md);
  const labels = citationLabels(keys, lib);
  const items = lib.filter((i) => labels.has(i.key)).sort((a, b) => labels.get(a.key)!.year.localeCompare(labels.get(b.key)!.year));
  const sources = libraryToPaperSources(items).map((s, i) => {
    const year = labels.get(items[i].key)!.year;
    const extra = s.year != null ? year.slice(String(s.year).length) : year.replace(/^n\.d\./, '');
    return extra ? { ...s, year_suffix: extra } : s;
  });
  return buildReferenceList(sources);
}
