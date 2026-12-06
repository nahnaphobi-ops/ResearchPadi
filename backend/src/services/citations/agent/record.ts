import type { PersonName } from '../../../lib/authors.js';

/** Where a record was found. rag is the knowledge base of Ghanaian repositories. */
export type RecordOrigin = 'crossref' | 'openalex' | 'rag';

/** One scholarly work as a database described it, in one shape for every database. */
export interface ScholarlyRecord {
  origin: RecordOrigin;
  /** Lowercase, without the https://doi.org/ prefix. */
  doi?: string;
  title: string;
  authors: PersonName[];
  year: number | null;
  /** Journal, book or proceedings title. */
  containerTitle?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  /** Publisher, or the institution for theses and reports. */
  publisher?: string;
  /** CSL item type, for example article-journal, thesis, report, book, chapter. */
  type: string;
  url?: string;
  /** Plain text. Only for judging support; never shown in the paper. */
  abstract?: string;
  /** Knowledge-base document id, for repository items. */
  ragDocumentId?: string;
  /** Repository the item came from, for example UGSpace. */
  repository?: string;
}
