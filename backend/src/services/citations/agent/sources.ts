import { parseAuthors, type PersonName } from '../../../lib/authors.js';
import { rebuildAbstract } from '../openalex.service.js';
import { normaliseDoi } from '../source.types.js';
import type { ScholarlyRecord } from './record.js';

/**
 * Crossref, OpenAlex and doi.org clients for the citation agent. Unlike the
 * search used by the editor, these say when a database could not be reached
 * (SourceUnavailableError) instead of returning nothing, so an outage is never
 * mistaken for "this source does not exist".
 *
 * Endpoints as documented and checked on 2026-11-18:
 *   Crossref  GET https://api.crossref.org/works?query.bibliographic=&rows=&select=&mailto=
 *             GET https://api.crossref.org/works/{doi}            (404 when unknown)
 *   OpenAlex  GET https://api.openalex.org/works?search=&filter=&per-page=&select=
 *             GET https://api.openalex.org/works/doi:{doi}        (404 when unknown)
 *   doi.org   GET https://doi.org/api/handles/{doi}  responseCode 1 = found, 100 = not found
 */

export type Provider = 'crossref' | 'openalex' | 'doi.org';

export class SourceUnavailableError extends Error {
  constructor(readonly provider: Provider, readonly status?: number) {
    super(`${provider} could not be reached${status ? ` (HTTP ${status})` : ''}`);
    this.name = 'SourceUnavailableError';
  }
}

export interface ClientOptions {
  /** Contact address the Crossref and OpenAlex docs ask for (the polite pool). */
  mailto: string;
  /** OPENALEX_API_KEY, when set. */
  openAlexKey?: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  /** Replaces the per-provider spacing between requests (tests pass a no-op). */
  wait?: (provider: Provider, kind: 'search' | 'lookup') => Promise<void>;
}

const MAX_QUERY = 300;

/** Requests to one host, spaced at least `gapMs` apart within this process. */
function spacer(gapMs: number) {
  let next = 0;
  return async () => {
    const now = Date.now();
    const at = Math.max(now, next);
    next = at + gapMs;
    if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
  };
}

// Crossref polite pool: 10 requests/s for single records, 3/s for searches.
// OpenAlex: 10/s without a key. doi.org publishes no limit; stay as gentle.
const spacers = {
  'crossref:search': spacer(350),
  'crossref:lookup': spacer(110),
  'openalex:search': spacer(110),
  'openalex:lookup': spacer(110),
  'doi.org:lookup': spacer(110),
  'doi.org:search': spacer(110),
} as const;

const defaultWait = (provider: Provider, kind: 'search' | 'lookup') => spacers[`${provider}:${kind}`]();

const cleanQuery = (q: string) => q.replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY).trim();

/** Each path segment escaped, so a DOI's "#" or "?" can't change the URL; "/" kept. */
const doiPath = (doi: string) => doi.split('/').map(encodeURIComponent).join('/');

async function getJson(provider: Provider, kind: 'search' | 'lookup', url: URL, opts: ClientOptions): Promise<unknown | null> {
  await (opts.wait ?? defaultWait)(provider, kind);
  let res: Response;
  try {
    res = await (opts.fetch ?? globalThis.fetch)(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 12_000),
    });
  } catch {
    throw new SourceUnavailableError(provider);
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new SourceUnavailableError(provider, res.status);
  try {
    return await res.json();
  } catch {
    throw new SourceUnavailableError(provider, res.status);
  }
}

// ---------- Crossref ----------

const CROSSREF = 'https://api.crossref.org/works';
const CROSSREF_SELECT = 'DOI,title,author,issued,container-title,volume,issue,page,publisher,type,abstract,URL';

const CROSSREF_TYPES: Record<string, string> = {
  'journal-article': 'article-journal',
  'book': 'book',
  'monograph': 'book',
  'edited-book': 'book',
  'book-chapter': 'chapter',
  'proceedings-article': 'paper-conference',
  'dissertation': 'thesis',
  'report': 'report',
  'posted-content': 'article',
};

interface CrossrefItem {
  DOI?: string;
  title?: string[];
  author?: { given?: string; family?: string; name?: string }[];
  issued?: { 'date-parts'?: (number | null)[][] };
  'container-title'?: string[];
  volume?: string;
  issue?: string;
  page?: string;
  publisher?: string;
  type?: string;
  URL?: string;
  abstract?: string;
}

/** Crossref abstracts are JATS XML: keep the words only. */
export function stripJats(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const text = s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return text || undefined;
}

export function fromCrossref(item: CrossrefItem): ScholarlyRecord | null {
  const title = item.title?.[0]?.replace(/\s+/g, ' ').trim();
  if (!title) return null;
  const authors: PersonName[] = (item.author ?? []).flatMap((a) => {
    if (a.family?.trim()) return [{ family: a.family.trim(), given: a.given?.trim() ?? '' }];
    if (a.name?.trim()) return [{ family: a.name.trim(), given: '' }];
    return [];
  });
  const year = item.issued?.['date-parts']?.[0]?.[0];
  const doi = normaliseDoi(item.DOI);
  return {
    origin: 'crossref',
    doi,
    title,
    authors,
    year: typeof year === 'number' ? year : null,
    containerTitle: item['container-title']?.[0] || undefined,
    volume: item.volume || undefined,
    issue: item.issue || undefined,
    pages: item.page || undefined,
    publisher: item.publisher || undefined,
    type: CROSSREF_TYPES[item.type ?? ''] ?? 'article',
    url: doi ? `https://doi.org/${doi}` : item.URL || undefined,
    abstract: stripJats(item.abstract),
  };
}

export async function searchCrossref(query: string, rows: number, opts: ClientOptions): Promise<ScholarlyRecord[]> {
  const q = cleanQuery(query);
  if (!q) return [];
  const url = new URL(CROSSREF);
  url.searchParams.set('query.bibliographic', q);
  url.searchParams.set('rows', String(Math.min(Math.max(rows, 1), 20)));
  url.searchParams.set('select', CROSSREF_SELECT);
  url.searchParams.set('mailto', opts.mailto);
  const body = (await getJson('crossref', 'search', url, opts)) as { message?: { items?: CrossrefItem[] } } | null;
  return (body?.message?.items ?? []).map(fromCrossref).filter((r): r is ScholarlyRecord => !!r);
}

export async function crossrefByDoi(doi: string, opts: ClientOptions): Promise<ScholarlyRecord | null> {
  const url = new URL(`${CROSSREF}/${doiPath(doi)}`);
  url.searchParams.set('mailto', opts.mailto);
  const body = (await getJson('crossref', 'lookup', url, opts)) as { message?: CrossrefItem } | null;
  return body?.message ? fromCrossref(body.message) : null;
}

// ---------- OpenAlex ----------

const OPENALEX = 'https://api.openalex.org/works';
const OPENALEX_SELECT = 'id,doi,display_name,publication_year,type,authorships,primary_location,biblio,abstract_inverted_index';
const OPENALEX_TYPES = 'type:article|book|book-chapter|dissertation|report|preprint|review';

const OPENALEX_CSL: Record<string, string> = {
  article: 'article-journal',
  review: 'article-journal',
  letter: 'article-journal',
  book: 'book',
  'book-chapter': 'chapter',
  dissertation: 'thesis',
  report: 'report',
  preprint: 'article',
};

interface OpenAlexWork {
  id: string;
  doi?: string | null;
  display_name?: string | null;
  publication_year?: number | null;
  type?: string | null;
  authorships?: { author?: { display_name?: string }; raw_author_name?: string }[];
  primary_location?: { landing_page_url?: string | null; source?: { display_name?: string | null; host_organization_name?: string | null } | null } | null;
  biblio?: { volume?: string | null; issue?: string | null; first_page?: string | null; last_page?: string | null };
  abstract_inverted_index?: Record<string, number[]> | null;
}

export function fromOpenAlex(w: OpenAlexWork): ScholarlyRecord | null {
  const title = w.display_name?.replace(/\s+/g, ' ').trim();
  if (!title) return null;
  const names = (w.authorships ?? []).map((a) => a.author?.display_name || a.raw_author_name || '').filter(Boolean);
  const doi = normaliseDoi(w.doi);
  const first = w.biblio?.first_page;
  const last = w.biblio?.last_page;
  return {
    origin: 'openalex',
    doi,
    title,
    authors: parseAuthors(names),
    year: w.publication_year ?? null,
    containerTitle: w.primary_location?.source?.display_name || undefined,
    volume: w.biblio?.volume || undefined,
    issue: w.biblio?.issue || undefined,
    pages: first ? (last && last !== first ? `${first}-${last}` : first) : undefined,
    publisher: w.primary_location?.source?.host_organization_name || undefined,
    type: OPENALEX_CSL[w.type ?? ''] ?? 'article',
    url: doi ? `https://doi.org/${doi}` : w.primary_location?.landing_page_url || w.id,
    abstract: rebuildAbstract(w.abstract_inverted_index),
  };
}

function openAlexAuth(url: URL, opts: ClientOptions) {
  url.searchParams.set('mailto', opts.mailto);
  if (opts.openAlexKey) url.searchParams.set('api_key', opts.openAlexKey);
}

export async function searchOpenAlexRecords(query: string, perPage: number, opts: ClientOptions): Promise<ScholarlyRecord[]> {
  const q = cleanQuery(query);
  if (!q) return [];
  const url = new URL(OPENALEX);
  url.searchParams.set('search', q);
  url.searchParams.set('filter', OPENALEX_TYPES);
  url.searchParams.set('per-page', String(Math.min(Math.max(perPage, 1), 25)));
  url.searchParams.set('select', OPENALEX_SELECT);
  openAlexAuth(url, opts);
  const body = (await getJson('openalex', 'search', url, opts)) as { results?: OpenAlexWork[] } | null;
  return (body?.results ?? []).map(fromOpenAlex).filter((r): r is ScholarlyRecord => !!r);
}

export async function openAlexByDoi(doi: string, opts: ClientOptions): Promise<ScholarlyRecord | null> {
  const url = new URL(`${OPENALEX}/doi:${doiPath(doi)}`);
  url.searchParams.set('select', OPENALEX_SELECT);
  openAlexAuth(url, opts);
  const body = (await getJson('openalex', 'lookup', url, opts)) as OpenAlexWork | null;
  return body ? fromOpenAlex(body) : null;
}

// ---------- doi.org ----------

/** true: the DOI is registered; false: doi.org says it is not; null: could not tell. */
export async function doiResolves(doi: string, opts: ClientOptions): Promise<boolean | null> {
  const url = new URL(`https://doi.org/api/handles/${doiPath(doi)}`);
  await (opts.wait ?? defaultWait)('doi.org', 'lookup');
  try {
    const res = await (opts.fetch ?? globalThis.fetch)(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 12_000),
    });
    const body = (await res.json().catch(() => null)) as { responseCode?: number } | null;
    if (body?.responseCode === 1) return true;
    if (body?.responseCode === 100) return false;
    return null;
  } catch {
    return null;
  }
}
