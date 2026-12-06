import { supabase } from '../../../db/supabase.js';
import type { PersonName } from '../../../lib/authors.js';
import type { CheckedRecord, LibraryEntry, Support } from './agent.js';
import { toCsl, type CslItem, type LibraryItem } from './library.js';
import type { RecordOrigin, ScholarlyRecord } from './record.js';
import type { MetadataStatus, MismatchField } from './verify.js';

/**
 * verified_sources (a cache shared by every paper) and paper_sources (each
 * paper's library). Migration 20261118000000_pipeline_v2_citations.sql.
 */

export interface SourceRow {
  cache_key: string;
  doi: string | null;
  title: string;
  authors: PersonName[];
  year: number | null;
  container_title: string | null;
  volume: string | null;
  issue: string | null;
  pages: string | null;
  publisher: string | null;
  type: string;
  url: string | null;
  abstract: string | null;
  origin: RecordOrigin;
  rag_document_id: string | null;
  doi_resolves: boolean | null;
  metadata_status: Exclude<MetadataStatus, 'rejected'>;
  checked_sources: RecordOrigin[];
  mismatch_fields: MismatchField[];
  csl: CslItem;
}

/** The row to cache, or null for a rejected record (checked again next time). */
export function toSourceRow(c: CheckedRecord & { cacheKey: string }): SourceRow | null {
  if (c.decision.status === 'rejected') return null;
  const r = c.record;
  return {
    cache_key: c.cacheKey,
    doi: r.doi ?? null,
    title: r.title,
    authors: r.authors,
    year: r.year,
    container_title: r.containerTitle ?? null,
    volume: r.volume ?? null,
    issue: r.issue ?? null,
    pages: r.pages ?? null,
    publisher: r.publisher ?? null,
    type: r.type,
    url: r.url ?? null,
    abstract: r.abstract ?? null,
    origin: r.origin,
    rag_document_id: r.ragDocumentId ?? null,
    doi_resolves: c.doiResolves,
    metadata_status: c.decision.status,
    checked_sources: c.checkedSources,
    mismatch_fields: c.decision.mismatchFields,
    csl: toCsl(r, c.cacheKey),
  };
}

type StoredRow = SourceRow & { id: string; verified_at: string };

export function fromSourceRow(row: StoredRow): CheckedRecord & { cacheKey: string; sourceId: string; verifiedAt: string } {
  const record: ScholarlyRecord = { origin: row.origin, title: row.title, authors: row.authors, year: row.year, type: row.type };
  const optional: [keyof ScholarlyRecord, string | null][] = [
    ['doi', row.doi], ['containerTitle', row.container_title], ['volume', row.volume], ['issue', row.issue],
    ['pages', row.pages], ['publisher', row.publisher], ['url', row.url], ['abstract', row.abstract],
    ['ragDocumentId', row.rag_document_id],
  ];
  for (const [k, v] of optional) if (v != null) (record as unknown as Record<string, unknown>)[k] = v;
  return {
    cacheKey: row.cache_key,
    record,
    decision: { status: row.metadata_status, mismatchFields: row.mismatch_fields },
    doiResolves: row.doi_resolves,
    checkedSources: row.checked_sources,
    sourceId: row.id,
    verifiedAt: row.verified_at,
  };
}

export function isFresh(verifiedAt: string, cacheDays: number, now = Date.now()): boolean {
  return now - Date.parse(verifiedAt) < cacheDays * 24 * 60 * 60 * 1000;
}

export function paperSourceRows(paperId: string, entries: LibraryEntry[], sourceIds: Map<string, string>) {
  return entries.map((e) => {
    const sourceId = sourceIds.get(e.cacheKey);
    if (!sourceId) throw new Error(`Library source ${e.key} was not saved to verified_sources`);
    return { paper_id: paperId, source_id: sourceId, library_key: e.key, support: e.support as Support[] };
  });
}

const SOURCE_COLUMNS =
  'id, cache_key, doi, title, authors, year, container_title, volume, issue, pages, publisher, type, url, abstract, origin, rag_document_id, doi_resolves, metadata_status, checked_sources, mismatch_fields, csl, verified_at';

/** The verified_sources cache, for the agent: records checked within the last cacheDays. */
export function sourceCache(cacheDays: number) {
  return {
    async get(cacheKey: string): Promise<CheckedRecord | null> {
      const { data, error } = await supabase.from('verified_sources').select(SOURCE_COLUMNS).eq('cache_key', cacheKey).maybeSingle();
      if (error || !data) return null;
      const row = data as unknown as StoredRow;
      return isFresh(row.verified_at, cacheDays) ? fromSourceRow(row) : null;
    },
  };
}

/**
 * Cache every record checked in this run, then replace the paper's library.
 * Safe to repeat: the cache upserts by key, and the library is rebuilt whole
 * (it is only written before drafting starts).
 */
export async function saveLibrary(paperId: string, checked: (CheckedRecord & { cacheKey: string; fromCache: boolean })[], entries: LibraryEntry[]): Promise<void> {
  const now = new Date().toISOString();
  const rows = checked.filter((c) => !c.fromCache).map(toSourceRow).filter((r): r is SourceRow => !!r);
  if (rows.length) {
    const { error } = await supabase.from('verified_sources').upsert(rows.map((r) => ({ ...r, verified_at: now })), { onConflict: 'cache_key' });
    if (error) throw new Error(`Could not save verified sources: ${error.message}`);
  }

  const keys = entries.map((e) => e.cacheKey);
  const sourceIds = new Map<string, string>();
  if (keys.length) {
    const { data, error } = await supabase.from('verified_sources').select('id, cache_key').in('cache_key', keys);
    if (error) throw new Error(`Could not read verified sources: ${error.message}`);
    for (const r of (data ?? []) as { id: string; cache_key: string }[]) sourceIds.set(r.cache_key, r.id);
  }

  const { error: delErr } = await supabase.from('paper_sources').delete().eq('paper_id', paperId);
  if (delErr) throw new Error(`Could not clear the paper's library: ${delErr.message}`);
  if (entries.length) {
    const { error } = await supabase.from('paper_sources').insert(paperSourceRows(paperId, entries, sourceIds));
    if (error) throw new Error(`Could not save the paper's library: ${error.message}`);
  }
}

/** The paper's library as key + record, for drafting and export, in key order. */
export async function loadLibrary(paperId: string): Promise<(LibraryItem & { support: Support[]; status: MetadataStatus })[]> {
  const { data, error } = await supabase
    .from('paper_sources')
    .select(`library_key, support, verified_sources (${SOURCE_COLUMNS})`)
    .eq('paper_id', paperId)
    .order('library_key');
  if (error) throw new Error(`Could not read the paper's library: ${error.message}`);
  return ((data ?? []) as unknown as { library_key: string; support: Support[]; verified_sources: StoredRow }[]).map((row) => {
    const c = fromSourceRow(row.verified_sources);
    return { key: row.library_key, record: c.record, support: row.support, status: c.decision.status };
  });
}
