import { parseAuthors } from '../../lib/authors.js';
import type { AgentDeps } from '../citations/agent/agent.js';
import { judgeClaim } from '../citations/agent/judge.js';
import type { ScholarlyRecord } from '../citations/agent/record.js';
import {
  crossrefByDoi, doiResolves, openAlexByDoi, searchCrossref, searchOpenAlexRecords, type ClientOptions,
} from '../citations/agent/sources.js';
import { sourceCache } from '../citations/agent/store.js';
import { normaliseDoi } from '../citations/source.types.js';
import { searchKnowledge, type KnowledgeHit } from '../rag/retriever.service.js';
import { reviewConfig } from '../review/config.js';
import type { PipelineConfig } from './config.js';

const CSL_TYPES: Record<string, string> = {
  thesis: 'thesis', dissertation: 'thesis', report: 'report', book: 'book', chapter: 'chapter',
  article: 'article-journal', 'journal-article': 'article-journal', conference: 'paper-conference',
};

/** A knowledge-base hit (a chunk of a repository document) as a record for the agent. */
export function hitToRecord(hit: KnowledgeHit): ScholarlyRecord {
  const record: ScholarlyRecord = {
    origin: 'rag',
    title: hit.document_title.replace(/\s+/g, ' ').trim(),
    authors: parseAuthors(hit.authors ?? ''),
    year: hit.year,
    type: CSL_TYPES[(hit.document_type ?? '').toLowerCase()] ?? 'article',
    ragDocumentId: hit.id,
  };
  const doi = normaliseDoi(hit.doi);
  if (doi) record.doi = doi;
  if (hit.journal) record.containerTitle = hit.journal;
  const publisher = hit.institution || hit.publisher;
  if (publisher) record.publisher = publisher;
  if (hit.source_url) record.url = hit.source_url;
  if (hit.source_name) record.repository = hit.source_name;
  // A passage of the document, not its abstract: enough for the judge to read.
  if (hit.chunk_text) record.abstract = hit.chunk_text.slice(0, 2500);
  return record;
}

/** The real databases, judge and cache, for one paper. */
export function citationAgentDeps(paperId: string, cfg: PipelineConfig): AgentDeps {
  const opts: ClientOptions = { mailto: cfg.citations.contactEmail, openAlexKey: process.env.OPENALEX_API_KEY?.trim() || undefined };
  const usdToGhs = reviewConfig().usdToGhs;
  return {
    search: {
      // Keyword only: a query can be the claim itself, which is paper text, and
      // paper text goes to no AI provider other than Anthropic (decision D1).
      rag: async (q, n) => (await searchKnowledge(q, { limit: n, keywordOnly: true })).map(hitToRecord),
      crossref: (q, n) => searchCrossref(q, n, opts),
      openalex: (q, n) => searchOpenAlexRecords(q, n, opts),
    },
    lookup: {
      crossref: (doi) => crossrefByDoi(doi, opts),
      openalex: (doi) => openAlexByDoi(doi, opts),
      doiResolves: (doi) => doiResolves(doi, opts),
    },
    judge: (claim, candidates) =>
      judgeClaim({ claim, candidates, model: cfg.models.citationCheck, usdToGhs, retryAttempts: cfg.retryAttempts, meta: { paperId } }),
    cache: sourceCache(cfg.citations.cacheDays),
  };
}
