import { CONFIG } from '../../../config/index.js';
import type { PersonName } from '../../../lib/authors.js';
import { normalizeText, titleSimilarity } from '../verify/similarity.js';
import type { ScholarlyRecord } from './record.js';

/**
 * Whether a candidate source is real and correctly described. Pure rules, no
 * network: the agent fetches the second database and the DOI check, then asks
 * here what they add up to.
 */
export type MetadataStatus = 'verified' | 'single_source' | 'mismatch' | 'rejected';
export type MismatchField = 'title' | 'year' | 'authors';

export interface Decision {
  status: MetadataStatus;
  mismatchFields: MismatchField[];
  /** Why a record was rejected. */
  reason?: 'doi_not_found' | 'incomplete';
}

/** "doi:<lowercase doi>", else "title:<normalised title>|<year>": the verified_sources cache key. */
export function cacheKeyOf(r: Pick<ScholarlyRecord, 'doi' | 'title' | 'year'>): string {
  if (r.doi) return `doi:${r.doi.trim().toLowerCase()}`;
  return `title:${normalizeText(r.title).slice(0, 200)}|${r.year ?? ''}`;
}

const tokens = (s: string) => normalizeText(s).split(' ').filter(Boolean);

/**
 * Same person, however each database split the name: Crossref's family name
 * "Owusu Adjah" and OpenAlex's "Ebenezer S. Owusu Adjah" (parsed as family
 * "Adjah") match because one family name's words all appear in the other's full name.
 */
function samePerson(a: PersonName, b: PersonName): boolean {
  const contains = (x: PersonName, y: PersonName) => {
    const family = tokens(x.family);
    const full = new Set(tokens(`${y.given} ${y.family}`));
    return family.length > 0 && family.every((t) => full.has(t));
  };
  return contains(a, b) || contains(b, a);
}

/** Fields on which two descriptions of the same DOI or title disagree. */
export function compareRecords(a: ScholarlyRecord, b: ScholarlyRecord): MismatchField[] {
  const out: MismatchField[] = [];
  if (titleSimilarity(a.title, b.title) < CONFIG.CITATION_VERIFY.TITLE_SIMILARITY_VERIFIED) out.push('title');
  if (a.year != null && b.year != null && Math.abs(a.year - b.year) > CONFIG.CITATION_VERIFY.YEAR_TOLERANCE) out.push('year');
  if (a.authors.length > 0 && b.authors.length > 0 && !samePerson(a.authors[0], b.authors[0])) out.push('authors');
  return out;
}

export function decideStatus(input: {
  record: ScholarlyRecord;
  /** true or false from doi.org; null when there is no DOI or doi.org could not be reached. */
  doiResolves: boolean | null;
  /** The same work from a second database; null when that database has no record of it. */
  crossCheck: ScholarlyRecord | null;
}): Decision {
  const { record, doiResolves, crossCheck } = input;
  // A source needs a title, and an author or an organisation to cite it by.
  if (!record.title.trim() || (record.authors.length === 0 && !record.publisher?.trim())) {
    return { status: 'rejected', mismatchFields: [], reason: 'incomplete' };
  }
  if (doiResolves === false) return { status: 'rejected', mismatchFields: [], reason: 'doi_not_found' };
  if (!crossCheck) return { status: 'single_source', mismatchFields: [] };
  const mismatchFields = compareRecords(record, crossCheck);
  return { status: mismatchFields.length ? 'mismatch' : 'verified', mismatchFields };
}

/** Records the drafting model may cite: verified, or found in one database with nothing against it. */
export function isUsable(status: MetadataStatus): boolean {
  return status === 'verified' || status === 'single_source';
}
