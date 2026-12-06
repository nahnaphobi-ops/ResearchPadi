import type { PipelineConfig } from '../../pipeline-v2/config.js';
import type { Cost, TokenUsage } from '../../review/pricing.js';
import type { JudgeCandidate, JudgeOutcome, SupportLevel } from './judge.js';
import { assignKeys, keyBase } from './library.js';
import type { RecordOrigin, ScholarlyRecord } from './record.js';
import { SourceUnavailableError } from './sources.js';
import { cacheKeyOf, compareRecords, decideStatus, isUsable, type Decision } from './verify.js';

/**
 * The citation agent: for each claim in the paper's plan, search the
 * repositories and scholarly databases, keep the sources that are real and
 * correctly described, and ask the judge which of them support the claim.
 * Up to maxRoundsPerClaim rounds per claim, inside a per-paper budget.
 *
 * Every database call and the judge come in through `deps`, so this file has
 * no network or database access of its own.
 */

export interface Claim {
  /** From the plan, for example c3. */
  id: string;
  section: string;
  /** The claim as the draft will make it. */
  text: string;
  /** Keyword search the plan proposed for it. */
  query: string;
}

/** supported: direct support found. weak: partial support only. not_searched: cut off by the budget or time limit. */
export type ClaimStatus = 'supported' | 'weak' | 'unsupported' | 'not_searched';
/** What drafting must do with the claim: cite it, soften it to what the sources support, or drop it or flag it to the student. */
export type ClaimAction = 'cite' | 'soften' | 'remove_or_flag';

export interface ClaimOutcome {
  id: string;
  section: string;
  status: ClaimStatus;
  action: ClaimAction;
  /** Library keys of the sources that support it. */
  keys: string[];
  rounds: number;
}

export interface Support {
  claimId: string;
  level: Extract<SupportLevel, 'direct' | 'partial'>;
  evidence: 'abstract' | 'title';
  model: string;
}

export interface CheckedRecord {
  record: ScholarlyRecord;
  decision: Decision;
  doiResolves: boolean | null;
  checkedSources: RecordOrigin[];
}

export interface LibraryEntry extends CheckedRecord {
  key: string;
  cacheKey: string;
  support: Support[];
  /** Taken from verified_sources without checking again. */
  fromCache: boolean;
}

export interface Spend {
  searches: number;
  lookups: number;
  judgeCalls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface LibraryResult {
  entries: LibraryEntry[];
  claims: ClaimOutcome[];
  spend: Spend;
  stoppedBy: 'budget' | 'timeout' | null;
  /** Databases that could not be reached at least once. */
  unavailable: string[];
  /** Candidates turned away, by reason (each source counted once). */
  rejected: { doi_not_found: number; mismatch: number; incomplete: number };
  /** Every record that was checked, usable or not, for the verified_sources cache. */
  checked: (CheckedRecord & { cacheKey: string; fromCache: boolean })[];
  /** Standard texts (seeds) no database had, or that failed the checks: left out of the library. */
  seedsMissing: number;
}

/**
 * A standard text the paper may cite without a claim of its own (the methods
 * books Chapter 3 names). It enters the library only as a database describes
 * it and after the same checks as any other source.
 */
export interface SeedWork {
  title: string;
  authors: { family: string; given: string }[];
  year: number | null;
  doi?: string;
}

type Search = (query: string, rows: number) => Promise<ScholarlyRecord[]>;

export interface AgentDeps {
  search: {
    /** Ghanaian repositories in the knowledge base. Searched first and ranked first. */
    rag?: Search;
    crossref: Search;
    openalex: Search;
  };
  lookup: {
    crossref: (doi: string) => Promise<ScholarlyRecord | null>;
    openalex: (doi: string) => Promise<ScholarlyRecord | null>;
    doiResolves: (doi: string) => Promise<boolean | null>;
  };
  judge: (claim: Claim, candidates: JudgeCandidate[]) => Promise<JudgeOutcome & { usage: TokenUsage; cost: Cost; model: string }>;
  /** Records in verified_sources still inside the cache window. */
  cache?: { get: (cacheKey: string) => Promise<CheckedRecord | null> };
  now?: () => number;
}

const RANK: Record<SupportLevel, number> = { none: 0, background: 1, partial: 2, direct: 3 };

function authorLine(r: ScholarlyRecord): string {
  const names = r.authors.slice(0, 3).map((a) => (a.given ? `${a.family}, ${a.given}` : a.family));
  const more = r.authors.length > 3 ? ' et al.' : '';
  return names.length ? names.join('; ') + more : r.publisher ?? '';
}

export async function buildLibrary(
  input: { claims: Claim[]; caps: PipelineConfig['citations']; seeds?: SeedWork[] },
  deps: AgentDeps,
): Promise<LibraryResult> {
  const { caps } = input;
  const now = deps.now ?? Date.now;
  const deadline = now() + caps.timeoutMs;
  const spend: Spend = { searches: 0, lookups: 0, judgeCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
  const unavailable = new Set<string>();
  const providers = Object.entries(deps.search).filter((e): e is [string, Search] => typeof e[1] === 'function');

  let stoppedBy: LibraryResult['stoppedBy'] = null;
  const limitReached = (): LibraryResult['stoppedBy'] => {
    if (stoppedBy) return stoppedBy;
    if (now() >= deadline) stoppedBy = 'timeout';
    else if (
      spend.judgeCalls >= caps.maxJudgeCalls ||
      spend.inputTokens + spend.outputTokens >= caps.maxJudgeTokens ||
      spend.searches + providers.length > caps.maxSearches
    ) stoppedBy = 'budget';
    return stoppedBy;
  };

  // ---- checking candidates (once per run, whichever claim found them) ----
  const checks = new Map<string, Promise<CheckedRecord & { fromCache: boolean }>>();
  const rejectedKeys = { doi_not_found: new Set<string>(), mismatch: new Set<string>(), incomplete: new Set<string>() };

  async function lookupOther(origin: RecordOrigin, doi: string): Promise<ScholarlyRecord | null> {
    const other = origin === 'crossref' ? 'openalex' : 'crossref';
    spend.lookups++;
    try {
      return await deps.lookup[other](doi);
    } catch (err) {
      if (err instanceof SourceUnavailableError) {
        unavailable.add(err.provider);
        return null;
      }
      throw err;
    }
  }

  async function checkRecord(record: ScholarlyRecord, key: string): Promise<CheckedRecord & { fromCache: boolean }> {
    const cached = await deps.cache?.get(key);
    if (cached) return { ...cached, fromCache: true };

    if (!record.doi) {
      // Repository items and works without a DOI: nothing to resolve or cross-check by DOI.
      return { record, decision: decideStatus({ record, doiResolves: null, crossCheck: null }), doiResolves: null, checkedSources: [record.origin], fromCache: false };
    }
    spend.lookups++;
    const [doiResolves, crossCheck] = await Promise.all([deps.lookup.doiResolves(record.doi), lookupOther(record.origin, record.doi)]);
    const decision = decideStatus({ record, doiResolves, crossCheck });
    const checkedSources = [...new Set([record.origin, ...(crossCheck ? [crossCheck.origin] : [])])].sort() as RecordOrigin[];
    // Crossref holds the publisher's own metadata: prefer it, and fill a missing abstract from the other database.
    let best = record;
    if (decision.status === 'verified' && crossCheck) {
      const [primary, secondary] = record.origin === 'crossref' ? [record, crossCheck] : [crossCheck, record];
      best = { ...primary, abstract: primary.abstract ?? secondary.abstract };
    }
    return { record: best, decision, doiResolves, checkedSources, fromCache: false };
  }

  function check(record: ScholarlyRecord): Promise<CheckedRecord & { fromCache: boolean }> {
    const key = cacheKeyOf(record);
    let p = checks.get(key);
    if (!p) {
      p = checkRecord(record, key).then((c) => {
        if (!isUsable(c.decision.status)) {
          const reason = c.decision.status === 'mismatch' ? 'mismatch' : c.decision.reason ?? 'incomplete';
          rejectedKeys[reason].add(key);
        }
        return c;
      });
      checks.set(key, p);
    }
    return p;
  }

  // ---- searching ----
  async function gather(query: string): Promise<ScholarlyRecord[]> {
    const results = await Promise.all(
      providers.map(async ([name, search]) => {
        spend.searches++;
        try {
          return await search(query, caps.candidatesPerRound);
        } catch (err) {
          if (err instanceof SourceUnavailableError) {
            unavailable.add(name);
            return [];
          }
          throw err;
        }
      }),
    );
    // Providers are in order rag, crossref, openalex; a stable sort puts repository items and records with abstracts first.
    const order = (r: ScholarlyRecord) => (r.origin === 'rag' ? 0 : 2) + (r.abstract ? 0 : 1);
    return results.flat().map((r, i) => ({ r, i })).sort((a, b) => order(a.r) - order(b.r) || a.i - b.i).map((x) => x.r);
  }

  // ---- one claim ----
  const entries = new Map<string, Omit<LibraryEntry, 'key'>>();
  const outcomes: (Omit<ClaimOutcome, 'keys'> & { supportKeys: string[] })[] = input.claims.map((c) => ({
    id: c.id, section: c.section, status: 'not_searched', action: 'remove_or_flag', rounds: 0, supportKeys: [],
  }));

  async function runClaim(index: number) {
    const claim = input.claims[index];
    const outcome = outcomes[index];
    const tried = new Set<string>();
    const queries = new Set<string>();
    let query: string | null = claim.query.trim() || claim.text;
    let best: SupportLevel = 'none';
    let judged = 0;
    let cut = false;
    let fellBack = false;

    while (query && outcome.rounds < caps.maxRoundsPerClaim) {
      if (limitReached()) { cut = true; break; }
      outcome.rounds++;
      queries.add(query);

      const fresh: ScholarlyRecord[] = [];
      for (const r of await gather(query)) {
        const key = cacheKeyOf(r);
        if (tried.has(key)) continue;
        tried.add(key);
        fresh.push(r);
        if (fresh.length >= caps.candidatesPerRound) break;
      }
      const checked = (await Promise.all(fresh.map(check))).filter((c) => isUsable(c.decision.status));

      let next: string | null = null;
      if (checked.length) {
        if (limitReached()) { cut = true; break; }
        const candidates: JudgeCandidate[] = checked.map((c, i) => ({
          ref: `C${i + 1}`, title: c.record.title, authors: authorLine(c.record), year: c.record.year, abstract: c.record.abstract,
        }));
        spend.judgeCalls++;
        const verdict = await deps.judge(claim, candidates);
        judged++;
        spend.inputTokens += verdict.usage.inputTokens;
        spend.outputTokens += verdict.usage.outputTokens;
        spend.costUsd += verdict.cost.usd;

        for (const [i, c] of checked.entries()) {
          const v = verdict.verdicts.get(`C${i + 1}`);
          if (!v || (v.level !== 'direct' && v.level !== 'partial')) continue;
          if (RANK[v.level] > RANK[best]) best = v.level;
          const key = cacheKeyOf(c.record);
          const entry = entries.get(key) ?? { ...c, cacheKey: key, support: [] };
          entry.support.push({ claimId: claim.id, level: v.level, evidence: v.evidence, model: verdict.model });
          entries.set(key, entry);
          outcome.supportKeys.push(key);
        }
        if (best === 'direct') break;
        next = verdict.nextQuery;
      } else if (!fellBack) {
        // Nothing usable to judge: try once more with the claim's own words.
        fellBack = true;
        next = claim.text;
      }
      query = next && !queries.has(next) ? next : null;
    }

    if (best === 'direct') Object.assign(outcome, { status: 'supported', action: 'cite' });
    else if (best === 'partial') Object.assign(outcome, { status: 'weak', action: 'soften' });
    else if (cut && judged === 0) Object.assign(outcome, { status: 'not_searched', action: 'remove_or_flag' });
    else Object.assign(outcome, { status: 'unsupported', action: 'remove_or_flag' });
  }

  const searchable = Math.min(input.claims.length, caps.maxClaims);
  let nextIndex = 0;
  await Promise.all(
    Array.from({ length: Math.min(caps.claimConcurrency, searchable) }, async () => {
      while (nextIndex < searchable) await runClaim(nextIndex++);
    }),
  );

  // ---- standard texts: found in a database by DOI or title, then checked like any source ----
  let seedsMissing = 0;
  for (const seed of input.seeds ?? []) {
    const probe: ScholarlyRecord = { origin: 'crossref', title: seed.title, authors: seed.authors, year: seed.year, type: 'book' };
    const matches = (r: ScholarlyRecord | null): r is ScholarlyRecord => !!r && compareRecords(probe, r).length === 0;
    let found: ScholarlyRecord | null = null;
    if (seed.doi && !limitReached()) {
      spend.lookups++;
      try {
        const r = await deps.lookup.crossref(seed.doi);
        if (matches(r)) found = r;
      } catch (err) {
        if (!(err instanceof SourceUnavailableError)) throw err;
        unavailable.add(err.provider);
      }
    }
    for (const [name, search] of providers.filter(([n]) => n !== 'rag')) {
      if (found || limitReached()) break;
      spend.searches++;
      try {
        found = (await search(`${seed.title} ${seed.authors[0]?.family ?? ''}`.trim(), caps.candidatesPerRound)).find(matches) ?? null;
      } catch (err) {
        if (!(err instanceof SourceUnavailableError)) throw err;
        unavailable.add(name);
      }
    }
    const c = found ? await check(found) : null;
    if (!c || !isUsable(c.decision.status)) {
      seedsMissing++;
      continue;
    }
    const key = cacheKeyOf(c.record);
    if (!entries.has(key)) entries.set(key, { ...c, cacheKey: key, support: [] });
  }

  // ---- keys, in a stable order ----
  const ordered = [...entries.values()].sort((a, b) => keyBase(a.record).localeCompare(keyBase(b.record)) || a.cacheKey.localeCompare(b.cacheKey));
  const keys = assignKeys(ordered.map((e) => e.record));
  const keyOf = new Map(ordered.map((e, i) => [e.cacheKey, keys[i]]));
  const finalEntries: LibraryEntry[] = ordered.map((e, i) => ({ ...e, key: keys[i] }));

  const checkedAll = await Promise.all([...checks.entries()].map(async ([cacheKey, p]) => ({ ...(await p), cacheKey })));

  return {
    entries: finalEntries,
    claims: outcomes.map(({ supportKeys, ...o }) => ({ ...o, keys: [...new Set(supportKeys.map((k) => keyOf.get(k)!))] })),
    spend,
    stoppedBy,
    unavailable: [...unavailable].sort(),
    rejected: {
      doi_not_found: rejectedKeys.doi_not_found.size,
      mismatch: rejectedKeys.mismatch.size,
      incomplete: rejectedKeys.incomplete.size,
    },
    checked: checkedAll,
    seedsMissing,
  };
}
