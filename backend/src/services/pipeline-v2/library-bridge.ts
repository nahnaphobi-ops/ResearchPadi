import { CONFIG } from '../../config/index.js';
import { serializeAuthors } from '../../lib/authors.js';
import type { ClaimOutcome } from '../citations/agent/agent.js';
import type { LibraryItem } from '../citations/agent/library.js';
import type { VerificationResult, VerificationSummary } from '../citations/verify/types.js';
import { citationKey, type PaperSource } from '../pipeline/paper-source.js';
import { extractCitedKeys, sourceMatches } from '../pipeline/references.service.js';
import { citedKeys } from './keys.js';

/**
 * Phase 1 bridge between the verified library and today's drafting: the
 * library becomes the only source list, the claim outcomes become drafting
 * instructions, and the finished paper is checked against the library.
 * (Phase 2 replaces this with drafting that cites by library key.)
 */

// CSL item types as the APA formatter in references.service names them.
const APA_TYPES: Record<string, string> = {
  'article-journal': 'article', article: 'article', 'paper-conference': 'conference',
  book: 'book', chapter: 'chapter', thesis: 'thesis', report: 'report',
};

export function libraryToPaperSources(items: LibraryItem[]): PaperSource[] {
  return items.map(({ record: r }) => ({
    title: r.title,
    authors: serializeAuthors(r.authors) || r.publisher || 'Unknown',
    author_surname: r.authors[0]?.family,
    year: r.year,
    type: APA_TYPES[r.type] ?? r.type,
    // A thesis names its university as the institution.
    ...(r.type === 'thesis' && r.publisher ? { institution: r.publisher } : {}),
    venue: r.containerTitle,
    volume: r.volume,
    issue: r.issue,
    pages: r.pages,
    doi: r.doi,
    url: r.url,
    publisher: r.publisher,
    repository: r.repository,
    abstract: r.abstract,
    ghanaian: r.origin === 'rag',
  }));
}

/** Per claim: cite it, soften it to what its source supports, or leave it out. */
export function evidenceBrief(claims: ClaimOutcome[], claimText: Map<string, string>, items: LibraryItem[]): string {
  const sources = new Map(items.map((it, i) => [it.key, libraryToPaperSources([items[i]])[0]]));
  const cite = (keys: string[]) => keys.map((k) => sources.get(k)).filter((s): s is PaperSource => !!s).map(citationKey).join('; ');
  const lines = claims.map((c) => {
    const text = claimText.get(c.id) ?? '';
    const head = `- ${c.id} (${c.section})`;
    if (c.action === 'cite') return `${head} CITE ${cite(c.keys)}: ${text}`;
    if (c.action === 'soften') {
      return `${head} SOFTEN: the sources only partly support this. State only what ${cite(c.keys)} supports, in careful wording: ${text}`;
    }
    return `${head} LEAVE OUT: no source supports this; do not state it as fact: ${text}`;
  });
  return [
    'CLAIMS CHECKED AGAINST REAL SOURCES (follow these instructions for each claim):',
    ...lines,
    'Cite only the sources listed in SOURCES. Do not cite any author or year that is not there.',
  ].join('\n');
}

/**
 * The final check of a keyed v2 draft (Phase 2): every key the text cites is
 * looked up in the library, so the match is exact. Keys outside the library
 * are orphans; library works the text never cites are listed as unused.
 */
export function recheckKeyedDraft(paperId: string, md: string, library: LibraryItem[], now = new Date()): VerificationSummary {
  const byKey = new Map(library.map((i) => [i.key, i]));
  const keys = citedKeys(md);
  const cited = keys.filter((k) => byKey.has(k));
  const orphans = keys.filter((k) => !byKey.has(k));
  const checkedAt = now.toISOString();
  const results: VerificationResult[] = cited.map((key, i) => {
    const r = byKey.get(key)!.record;
    return {
      citation_id: `lib-${i + 1}`,
      raw_string: `[@${key}]`,
      parsed_authors: r.authors.map((a) => a.family).filter(Boolean),
      parsed_year: r.year ?? undefined,
      parsed_title: r.title,
      match_status: 'verified',
      matched_source: 'library',
      matched_record_id: r.doi ?? `library:${key}`,
      confidence_score: 1,
      checked_at: checkedAt,
    };
  });
  const total = cited.length + orphans.length;
  const ratio = total ? orphans.length / total : 0;
  const citedSet = new Set(cited);
  return {
    paper_id: paperId,
    total_citations: results.length,
    verified: results.length,
    partial_match: 0,
    unverified: 0,
    orphan_in_text: orphans,
    unused_references: library.filter((i) => !citedSet.has(i.key)).map((i) => i.record.title),
    results,
    policy: {
      action: ratio > CONFIG.CITATION_VERIFY.UNVERIFIED_BLOCK_RATIO ? 'manual_review' : 'deliver',
      unverified_ratio: ratio,
      block_ratio_threshold: CONFIG.CITATION_VERIFY.UNVERIFIED_BLOCK_RATIO,
    },
    ran_at: checkedAt,
  };
}

/**
 * The final check of a v2 paper: every in-text citation should name a library
 * source (or a standard methods text). Citations that don't are listed as
 * orphans for the student and admins; in Phase 1 the paper is still delivered.
 */
export function recheckAgainstLibrary(
  paperId: string,
  content: string,
  library: PaperSource[],
  standard: PaperSource[],
  now = new Date(),
): VerificationSummary {
  const allowed = [...library.map((s) => ({ s, standard: false })), ...standard.map((s) => ({ s, standard: true }))];
  const cited = new Map<PaperSource, boolean>();
  const orphans = new Set<string>();
  for (const key of extractCitedKeys(content)) {
    const hit = allowed.find((a) => sourceMatches(a.s, key));
    if (hit) cited.set(hit.s, hit.standard);
    else orphans.add(`${key.names} ${key.year ?? 'n.d.'}`);
  }

  const checkedAt = now.toISOString();
  const results: VerificationResult[] = [...cited.entries()].map(([s, isStandard], i) => ({
    citation_id: `lib-${i + 1}`,
    raw_string: citationKey(s),
    parsed_authors: s.authors.split(';').map((a) => a.trim()).filter(Boolean),
    parsed_year: s.year ?? undefined,
    parsed_title: s.title,
    match_status: 'verified',
    matched_source: 'library',
    matched_record_id: isStandard ? 'standard-method-source' : s.doi ?? s.title.slice(0, 120),
    confidence_score: 1,
    checked_at: checkedAt,
  }));

  const total = results.length + orphans.size;
  const ratio = total ? orphans.size / total : 0;
  return {
    paper_id: paperId,
    total_citations: results.length,
    verified: results.length,
    partial_match: 0,
    unverified: 0,
    orphan_in_text: [...orphans],
    unused_references: library.filter((s) => !cited.has(s)).map((s) => s.title),
    results,
    policy: {
      action: ratio > CONFIG.CITATION_VERIFY.UNVERIFIED_BLOCK_RATIO ? 'manual_review' : 'deliver',
      unverified_ratio: ratio,
      block_ratio_threshold: CONFIG.CITATION_VERIFY.UNVERIFIED_BLOCK_RATIO,
    },
    ran_at: checkedAt,
  };
}
