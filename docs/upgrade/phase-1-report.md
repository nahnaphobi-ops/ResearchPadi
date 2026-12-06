# Phase 1 report: citation agent

Date: 18 November 2026. Branch: `feature/citation-agent`. Nothing is committed. The migration was applied to Supabase on 19 November 2026 (one transaction over the session pooler, not `db push`).

## What changed

**Anthropic only (D1).**
- Student and patient text now goes to Anthropic only. The gateway no longer fails over to OpenAI.
  - When a model is busy, the call waits for a free slot under a per-model limit shared through Redis (`AI_MODEL_RPM`), then retries with backoff and jitter.
  - A refusal raises an error. It is never returned as an answer.
  - Files: `services/ai/gateway.service.ts`, `services/ai/models.ts`, `services/review/client.ts`.
- Care studies already broke D1. Their research went to Perplexity, and the condition was sent for OpenAI embeddings. Now care study research uses no web search and no Semantic Scholar, and searches the repositories by keyword only.
  - Files: `services/pipeline/care-study-writer.service.ts`, `research.service.ts`, `rag/retriever.service.ts`.

**Citation agent** (`services/citations/agent/`):
- **Search:** for each claim in the plan, it searches the Ghanaian repositories (keyword only), Crossref and OpenAlex.
- **Verify** (`verify.ts`, `sources.ts`): checks that each DOI exists at doi.org and cross-checks title, year and first author against the second database.
  - Two databases agree: `verified`.
  - Only one database has it: `single_source` (repository theses usually end up here).
  - The databases disagree: `mismatch`, which is not used.
  - A dead DOI is rejected.
  - A database outage is never treated as "not found".
- **Judge** (`judge.ts`): Haiku reads the title and abstract and judges support: direct, partial, background or none. With no abstract, the level is capped at partial. Levels are stored as judged.
- **Loop** (`agent.ts`): up to 3 rounds per claim, refining the search each round, inside a per-paper budget (searches, judge calls, tokens, time). Each claim ends as:
  - `cite`: direct support found;
  - `soften`: partial support only;
  - `remove_or_flag`: no support, or not searched because the budget ran out.

  A budget or time stop is reported, never hidden.
- **Library** (`library.ts`, `store.ts`): keys such as `mensah2021` and `mensah2021a`, CSL JSON for Pandoc, and BibTeX. Checked records are cached by DOI or by normalised title and year for 30 days. Rejected records are not cached.

**v2 pipeline** (`services/pipeline-v2/`, `workers/citations.worker.ts`). It only runs when `PIPELINE_V2=true`; v1 is unchanged.
- **Resumable steps:** every step stores its output in `paper_pipeline_steps`, so a retried job never pays for finished model calls again.
  - A failed step stores only the error type and status, because messages can quote paper text.
- **Order:** research (no Perplexity, no Semantic Scholar), then the plan with 12 to 24 claims, then the library on its own `citations` queue, then drafting.
  - The paper job is queued again once the library is ready.
  - Drafting may cite only the library and the standard methods texts. It gets a per-claim brief (cite, soften or leave out).
- **Re-check:** the final check matches every in-text citation against the library. Citations not in the library are flagged in `citation_report`; the paper is still delivered (Phase 2 enforces this).
- **Refunds:** a citations failure after all retries refunds automatically (D6).
- **Pipeline choice:** `pipeline_version` is set when the paper is submitted and taken from the saved row. If the migration is missing, the paper runs v1.
- **Cost controls:**
  - a daily spend alert (`DAILY_AI_SPEND_ALERT_USD`, logged once a day);
  - spend per paper and stage in the `paper_ai_costs` view;
  - judge calls logged as `citation-agent` usage with `paperId` and stage, never text.

**Database:** `supabase/migrations/20261118000000_pipeline_v2_citations.sql`. It adds:
- `papers.pipeline_version` and the tables `paper_pipeline_steps`, `verified_sources` and `paper_sources`, with RLS (students can read only their own library);
- the `paper_ai_costs` view;
- `library` and `crossref` as allowed `citation_verifications.matched_source` values.

It is safe to re-run.

**Config:** `.env.example` has a Pipeline v2 block, and `npm test` now includes the two new test folders.

## Tests

```
cd backend
npm test            # 427 pass, 0 fail
npx tsc --noEmit    # clean
```

There are 78 new tests. No test reaches a real model, database or API: fetch and axios are faked, and only fake data is used. Crossref, doi.org and OpenAlex response shapes were checked by hand against the live APIs with a public DOI.

Not run yet: a live v2 paper end to end. That needs the migration, Redis and API keys, and costs money.

## Decisions needed

1. **Apply the migration?** Recommend yes. I would apply this one file through the session pooler, not `db push`, then run one v2 test paper with `PIPELINE_V2=true` on staging.
2. **Daily spend alert.** The default is USD 25 and the alert only logs an error. Recommend you set the real number now; an SMS to admins can be added later.
3. **Contact address for Crossref and OpenAlex** (`CROSSREF_MAILTO`). It defaults to hello@researchpadi.com. Recommend a team inbox you read.
4. **Single-source records** (mostly repository theses and works without a DOI) are allowed in the library and labelled as such. Recommend keeping this, because Ghanaian theses rarely have DOIs.

## Known gaps

- **D6:** a paper that fails after drafting still refunds, as today. Holding it for the supervisor waits for the release queue (D2), which is not built yet.
- **Citation keys:** drafting still cites "(Surname, Year)", not library keys. Citations outside the library are flagged, not blocked. Both are Phase 2 work.
- **Export:** CSL JSON and BibTeX functions exist, but there is no download route or button yet. Pandoc (Phase 4) will use the CSL JSON.
- **Care studies** stay on v1. They are D1-compliant now; the privacy agent comes in Phase 3.
- **v1 research papers** still use Perplexity and Semantic Scholar, as before. D1 and D8 were applied to v2 and care studies.
- **`openai` package:** no code imports it any more. It can be removed with `npm uninstall openai`.
- **Pre-existing logging:** the paper worker logs the paper topic in its start-up line. It is not new, but it falls under the clean-logs rule, and I can remove it.

## Next phase

Phase 2: Sonnet drafts citing only library keys; a section with an unknown key is rejected and regenerated. Then the review loop: Haiku notes, the review model's suggestions, and Sonnet fixes flagged spans, for at most 2 rounds with every version stored.
