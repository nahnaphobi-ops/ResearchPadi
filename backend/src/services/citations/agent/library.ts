import type { ScholarlyRecord } from './record.js';

/**
 * A paper's source library as citation keys, CSL JSON (for Pandoc's citeproc
 * and reference managers) and BibTeX (biblatex entry types).
 */

export interface LibraryItem {
  key: string;
  record: ScholarlyRecord;
}

// Ghanaian letters NFKD leaves alone.
const LETTERS: Record<string, string> = { ɔ: 'o', ɛ: 'e', ŋ: 'n', ƒ: 'f', ʋ: 'v' };

function asciiLetters(s: string): string {
  return s
    .toLowerCase()
    .replace(/[ɔɛŋƒʋ]/g, (c) => LETTERS[c])
    .normalize('NFKD')
    .replace(/[^a-z]/g, '');
}

/** "owusuadjah2014": first author's family name (or the organisation) and year, "nd" without one. */
export function keyBase(r: Pick<ScholarlyRecord, 'authors' | 'publisher' | 'title' | 'year'>): string {
  const name = r.authors[0]?.family || r.publisher || r.title.split(/\s+/)[0] || '';
  const stem = asciiLetters(name).slice(0, 14) || 'ref';
  return `${stem}${r.year ?? 'nd'}`;
}

function suffix(n: number): string {
  // 0 -> a, 25 -> z, 26 -> aa ...
  let s = '';
  for (let i = n; i >= 0; i = Math.floor(i / 26) - 1) s = String.fromCharCode(97 + (i % 26)) + s;
  return s;
}

/** A unique key per record, in order; keys in `taken` (already in the library) are never reused. */
export function assignKeys(records: ScholarlyRecord[], taken: ReadonlySet<string> = new Set()): string[] {
  const used = new Set(taken);
  return records.map((r) => {
    const base = keyBase(r);
    let key = base;
    for (let n = 0; used.has(key); n++) key = `${base}${suffix(n)}`;
    used.add(key);
    return key;
  });
}

export interface CslItem {
  id: string;
  type: string;
  title: string;
  author?: ({ family: string; given?: string } | { literal: string })[];
  issued?: { 'date-parts': number[][] };
  'container-title'?: string;
  volume?: string;
  issue?: string;
  page?: string;
  publisher?: string;
  DOI?: string;
  URL?: string;
}

/** The record as one CSL JSON item. The abstract is left out: it is for judging only. */
export function toCsl(r: ScholarlyRecord, key: string): CslItem {
  const item: CslItem = { id: key, type: r.type, title: r.title };
  if (r.authors.length) {
    item.author = r.authors.map((a) => (a.given ? { family: a.family, given: a.given } : { literal: a.family }));
  }
  if (r.year != null) item.issued = { 'date-parts': [[r.year]] };
  if (r.containerTitle) item['container-title'] = r.containerTitle;
  if (r.volume) item.volume = r.volume;
  if (r.issue) item.issue = r.issue;
  if (r.pages) item.page = r.pages;
  if (r.publisher) item.publisher = r.publisher;
  if (r.doi) item.DOI = r.doi;
  if (r.url) item.URL = r.url;
  return item;
}

// ---------- BibTeX ----------

const BIB_TYPES: Record<string, string> = {
  'article-journal': 'article',
  article: 'article',
  book: 'book',
  chapter: 'incollection',
  'paper-conference': 'inproceedings',
  thesis: 'thesis',
  report: 'report',
};

const BIB_SPECIAL: Record<string, string> = {
  '\\': '\\textbackslash{}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}',
  '{': '\\{', '}': '\\}', '&': '\\&', '%': '\\%', '$': '\\$', '#': '\\#', '_': '\\_',
};

/** Escape the characters BibTeX treats as syntax, in one pass so no escape is escaped again. */
export function bibEscape(s: string): string {
  return s
    .replace(/[\\~^{}&%$#_]/g, (c) => BIB_SPECIAL[c])
    .replace(/\s+/g, ' ')
    .trim();
}

function bibAuthors(r: ScholarlyRecord): string {
  // An organisation goes in extra braces so BibTeX doesn't split it into names.
  return r.authors
    .map((a) => (a.given ? `${bibEscape(a.family)}, ${bibEscape(a.given)}` : `{${bibEscape(a.family)}}`))
    .join(' and ');
}

export function toBibtex(items: LibraryItem[]): string {
  return items
    .map(({ key, record: r }) => {
      const type = BIB_TYPES[r.type] ?? 'misc';
      const fields: [string, string | undefined][] = [
        ['author', r.authors.length ? bibAuthors(r) : undefined],
        // Double braces keep the title's capitals.
        ['title', `{${bibEscape(r.title)}}`],
        [type === 'incollection' ? 'booktitle' : 'journal', r.containerTitle && type !== 'book' ? bibEscape(r.containerTitle) : undefined],
        ['year', r.year != null ? String(r.year) : undefined],
        ['volume', r.volume && bibEscape(r.volume)],
        ['number', r.issue && bibEscape(r.issue)],
        ['pages', r.pages && bibEscape(r.pages)],
        [type === 'thesis' || type === 'report' ? 'institution' : 'publisher', r.publisher && bibEscape(r.publisher)],
        ['doi', r.doi && bibEscape(r.doi)],
        ['url', !r.doi && r.url ? bibEscape(r.url) : undefined],
      ];
      const body = fields.filter(([, v]) => v).map(([k, v]) => `  ${k} = {${v}}`).join(',\n');
      return `@${type}{${key},\n${body}\n}`;
    })
    .join('\n\n') + '\n';
}
