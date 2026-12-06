# ResearchPadi upgrade: Phase 0 audit

Date: 18 November 2026. Branch at audit time: `design/hero-image-borderline` (7d5280f).
Scope: read-only audit. No code was changed.

## 1. The stack as it really is

The prompt expected a few things that differ in the repo. The repo wins.

| Area | Expected | Found |
|---|---|---|
| Frontend | Next.js | **Vite + React 19 + React Router**, Tiptap editor, hosted on Vercel (`frontend/vercel.json`) |
| Backend | (not stated) | **Express 5, TypeScript, Node 22**, one Docker service on Render (`render.yaml`, `Dockerfile.render`). The same process runs the API and the BullMQ workers (`API_ENABLED` / `WORKER_ENABLED` flags in `backend/src/index.ts`). |
| Database | Supabase, RLS, pgvector | Confirmed. 18 migrations in `supabase/migrations`. Only 2 are in the remote migration history; the rest were applied by hand, so new migrations must be applied one file at a time, never with `supabase db push`. |
| Queues | BullMQ + Redis | Confirmed. Queues `papers`, `research`, `embeddings`, `reviews` (`backend/src/lib/queue.ts`). Only `papers` and `reviews` have workers. |
| Phone OTP | Hubtel | **Arkesel** (`services/sms/arkesel.service.ts`). "Hubtel" only survives in stale build files and one renamed column. |
| Billing | Hubtel + Paystack | **Paystack** wallet (`services/payments/paystack.service.ts`, `lib/wallet.ts`). Full Paper and Care Study both GHS 250. |
| AI SDK | Anthropic | `@anthropic-ai/sdk` ^0.104.2, **plus `openai` and a Perplexity client** (see section 4). |

## 2. Where each part lives today

| Part | Files | What it does now |
|---|---|---|
| Intake | `controllers/papers.controller.ts` (`submitFullPaper`) | Takes topic, course, institution, programme, word target, research questions, or a care study brief. Charges the wallet, then queues one `papers` job. No citation style or university template field yet. |
| Pipeline | `workers/paper.worker.ts` | **One long BullMQ job** does everything: research, plan, 5 chapters, supervision, abstract, references, citation check, save. |
| Research / RAG | `services/pipeline/research.service.ts`, `services/rag/*`, `services/citations/{openalex,semantic,europepmc}.service.ts`, `services/rag/dspace.service.ts` | Parallel search: OpenAlex (Ghana and global), Semantic Scholar, Europe PMC, Ghanaian DSpace repositories, the pgvector knowledge base (hybrid search), and Perplexity for web facts. Results cached in Redis by topic. **No Crossref.** |
| Plan | `services/pipeline/plan.service.ts` | Sonnet writes a paper plan (themes, research questions) from the sources. |
| Drafting | `services/pipeline/draft.service.ts`, `services/ai/prompts.ts` | Sonnet 5.5, one call per chapter. Prompt says "cite only the listed sources" in the form `(Surname, Year)`. Nothing checks this after each chapter. |
| Supervision | `services/pipeline/supervise.service.ts` | Opus 5.5 **rewrites each chapter in full** ("human voice" pass). |
| References | `services/pipeline/references.service.ts`, `assemble.service.ts` | Reference list built in code (APA 7) from sources matched by surname + year. |
| Citation check | `services/citations/verify/*`, table `citation_verifications` | After writing: parses citations, looks each up by title in the knowledge base, OpenAlex and Semantic Scholar, cross-checks in-text vs reference list. Delivers either way and flags misses to the student. No DOI check, no claim-support check. |
| AI review (PR #18) | `services/review/*`, `workers/review.worker.ts`, tables `review_runs`, `review_suggestions` | **After delivery**: Haiku reader notes, then Opus (or Fable in compare mode) returns structured suggestions anchored to exact quotes. The student accepts or rejects each one. Has retries, token budgets, cost tracking and a dry-run script. Skips care studies. |
| Human review | `services/reviews/*`, tables `review_requests`, `reviewers`, `reviewer_applications` | Optional, student-requested, paid from the wallet, done by vetted reviewers (nursing/midwifery routing for care studies). Not a release gate. |
| Care Study | Two paths: guided care study (`services/care-study/*`, tables `care_studies*`) and the paper pipeline's maternity care study (`services/pipeline/care-study*.ts`) | Strong anti-invention guards (`guards.ts`): placeholders for missing facts, values and dates checked against the student's record. |
| Privacy | `services/care-study/privacy.ts` | Regex rules: Ghana phone numbers, emails, Ghana Card, NHIS/folder numbers, GPS addresses (block); house addresses and honorific + full name (warn); `checkPseudonym`. Used in the guided care study controller and human review. **Not run on the paper pipeline's care study brief or its output.** No rules for dates, wards, beds or facility names. No model check. No release block. |
| Export | `services/documents/docx.service.ts` (`docx` library), `study-draft-pdf.service.ts` (pdfmake) | See section 5. |
| Usage and limits | `services/ai/gateway.service.ts`, `lib/ai-budget.ts`, table `ai_usage_logs` | One row per call (model, tier, tokens, cost, latency). Per-user daily budget. Redis global limit **per provider** (40/min Anthropic). Circuit breaker. |

## 3. Gaps against the target pipeline

1. **Not resumable.** The paper job has `attempts: 3` and restarts from scratch, so a failure at step 6 pays for steps 1 to 5 again, up to three times. Fixing this is the backbone of every phase.
2. **No citation-first step.** Sources are gathered, but nothing proves they exist (DOI), match (second database) or support a claim before drafting.
3. **Citations are surname + year text**, not keys. Two "Mensah, 2021" sources collide, and the drafter can write a plausible author-year pair that happens to match nothing or the wrong thing.
4. **The current supervisor rewrites the paper.** The target says the reviewer only suggests.
5. **No per-paper cost.** Drafting calls do not tag `paper_id` or stage in `ai_usage_logs`, so cost per paper and per stage cannot be computed today. No spend alert.
6. **Rate limit is per provider, not per model**, and on a limit hit the gateway jumps to the next provider instead of backing off (only the review stage has real backoff, in `services/review/retry.ts`).
7. **No refusal handling** in the gateway (`stop_reason: "refusal"` on the 5.x models is treated as normal text).
8. **The citation verifier calls OpenAlex without the API key** (`verify/verifier.service.ts`). Under OpenAlex's current limits (no key: 10 requests/second and a 10× smaller daily budget than a free key), this will start failing at volume.
9. **Plain logs carry topics.** `paper.worker.ts` logs the topic, and a care study topic is `Maternity care study: <case focus>`.

## 4. Conflicts with "Anthropic only"

Student text reaches other AI providers today:

- **OpenAI failover** (`models.ts` `FAILOVER_CHAINS`): if Anthropic is down or rate-limited, chapters, supervision and light edits go to GPT-5.4 / GPT-5.5 with the full prompt. This also covers care studies.
- **Perplexity** receives the topic (and a care study's case focus) for web research.
- **OpenAI / OpenRouter embeddings** (`rag/embedder.service.ts`) embed search queries (the topic) and the harvested public repository text.

The first is a clear breach of the rule. The other two send topics, not papers. Decision D1 below.

## 5. Export today, and whether it blocks launch

- Word: built with the `docx` library from plain text lines. Lines starting with `CHAPTER` or `1.1` are bolded. No real heading styles, **no table of contents, no page numbers, no equations, no figures, no italics in references**. It carries the AI labels (notice box, page header, closing statement, document properties), which must survive any new exporter.
- PDF: pdfmake, laid out like the Word file, same labels. Tables are supported. The care study PDF (separate code) does have a table of contents and page numbers.
- Charts: only care studies, drawn by hand in `care-study/chart.service.ts` from the student's own numbers.

**My view: export is not blocking launch for text papers** (it works and is live), **but it blocks maths-heavy papers** and fails acceptance criterion 4 (TOC, editable equations, figures). I recommend keeping the order (citations first), with one small bridge: from Phase 2 the draft is Markdown with keys, so the current exporter needs a thin adapter that turns keys into `(Surname, Year)` and strips Markdown until Phase 4 replaces it.

## 6. How each phase plugs in

### Backbone (built in Phase 1, used by every phase)

- New table `paper_pipeline_steps` (paper, step, round, status, attempts, output reference, cost, error code, timings; unique on paper + step + round). Each worker reads it first and skips steps already done.
- Split the single `papers` job into per-stage queues: `citations`, `drafting` (one job per chapter), `review`, `privacy`, `render`. Each stage enqueues the next. Job IDs are `paper:step:round`, so a retry never runs twice. Concurrency per queue from env.
- New column `papers.pipeline_version` (`v1` today, `v2` new). Flags: `PIPELINE_V2`, `CITATION_AGENT_ENABLED`, `DRAFT_KEYS_ENABLED`, `REVIEW_LOOP_ENABLED`, `REVIEW_FIXES_BY=sonnet|supervisor`, `PRIVACY_AGENT_ENABLED`, `PANDOC_RENDER_ENABLED`. With all off, today's pipeline runs unchanged.
- Model per stage from env: `DRAFT_MODEL` (claude-sonnet-5-5), `NOTES_MODEL` (claude-haiku-5-5), `REVIEW_MODEL` (claude-opus-5-5, switch to claude-fable-5-2 with one setting), `CITATION_CHECK_MODEL`, `PRIVACY_MODEL`. Existing `models.ts` stays the price list.
- Extend `ai_usage_logs` with `paper_id`, `stage`, `round`, cache read/write tokens, plus views for cost per paper and per stage, rather than a second usage table. Global limit per model in Redis, 429 backoff with jitter (reuse `review/retry.ts`), daily spend alert, refusal handling.

### Phase 1: citation agent

- Order inside the pipeline: intake, **plan** (existing Sonnet plan, extended to list the claims each section will make), **citation agent**, draft. The agent needs claims to search for, and the plan already produces them.
- New `services/citations/agent/`: a code-driven loop (search, evaluate, refine query) with Haiku proposing refined queries and judging support. Search tools wrap what exists (OpenAlex, Europe PMC, DSpace repositories, knowledge base) plus a new Crossref client. Hard caps: 3 rounds per claim, a per-paper budget, a step limit and a timeout, all from config.
- Verification: exists (DOI resolves via Crossref), metadata matches (title, authors, year, cross-checked against a second database with the existing `similarity.ts`), supports claim (Haiku on title and abstract, full text only when open). Status `supported | partly_supported | not_supported | cannot_tell` and a level `full_text | abstract | metadata_only`.
- New tables `verified_sources` (cached by DOI and normalised title) and `paper_sources` (paper, source, citation key, claims). Export as CSL JSON for Pandoc.
- No-source rule: an unsupported claim is dropped, softened or flagged in the plan before drafting.
- Final re-check after drafting: every key maps to a library record, no orphans or extras, citation report saved for the supervisor (reuses the cross-check logic, now exact by key).
- I chose a self-hosted loop on the Messages API over Anthropic's Managed Agents because your spec wants BullMQ, hard caps you control, and all records in your own database.

### Phase 2: drafting and review

- Drafter cites as `[@key]`, writes Markdown with LaTeX maths and figure placeholders. After each section the keys are parsed; an unknown key rejects the section and it is regenerated up to a retry limit.
- Review loop reuses the PR #18 modules: Haiku reader notes, then the review model's structured suggestions anchored to exact quotes (already built and guarded). New: Sonnet applies fixes to flagged spans only, the key check runs again, at most 2 rounds, remaining serious issues go to the supervisor.
- The current Opus full-chapter rewrite is switched off for v2 papers (decision D3).
- New table `paper_versions` (every intermediate text and its diff). Reviewer JSON lives in `review_runs` / `review_suggestions` with a new run kind for pre-delivery review.

### Phase 3: Care Study privacy agent

- Extend `privacy.ts` with rules for exact dates, ward and bed numbers, facility names (Hospital, Polyclinic, Clinic, CHPS and similar), ages next to initials, and ID formats. Run it on the inputs of both care study paths and on the generated draft.
- Haiku contextual check returns location, category and a safer wording. New table `privacy_flags` stores location and category only, never the flagged text.
- New paper status `held_for_privacy`; downloads refuse until a supervisor clears or fixes every flag.
- Redaction before the model needs your approval (decision D5), because the maternity care study does date arithmetic (gestation from the last menstrual period, dates checked against the record).
- Tests use made-up patients only.

### Phase 4: Word and PDF with Pandoc

- New Render worker service in its own Docker image: Pandoc, `pandoc-crossref`, a TeX engine, fonts, Graphviz. Rendering leaves the API process.
- Pandoc reads Markdown with `-raw_tex` (and `-raw_html`), runs with `--sandbox`, `--citeproc`, the CSL JSON library and a per-university CSL file, and `--reference-doc` for Word. The Pandoc manual says `--sandbox` does not limit the PDF step, so the TeX engine also runs with shell escape off and file access restricted. Timeouts and a size limit on every render.
- Engine: I will test `lualatex` and `xelatex` with fonts that cover Twi letters (ɛ, ɔ) and pick one in the Phase 4 report.
- Diagrams: the model writes a Graphviz (or Mermaid) spec, code renders PNG/SVG, the same image goes into both files with captions and alt text.
- New table `university_templates` (Word template, CSL, LaTeX template, cover rules), generic until you send the first university's guidelines.
- The AI labels in today's files are rebuilt in the Pandoc templates.
- Tests convert the `.docx` to PDF with LibreOffice and inspect it. Native Word equations (OMML) from Pandoc will be confirmed in that test, not assumed.

## 7. Decisions that need you

| # | Decision | My recommendation |
|---|---|---|
| D1 | Anthropic only: how far? | Remove the OpenAI failover from **every** path that carries student text (wait and retry instead). Drop Perplexity from v2 papers and from care studies: its web facts cannot be cited from the verified library anyway. Keep OpenAI embeddings only for public repository text and plain topic queries, never paper text or care study details (care study searches use keyword search). |
| D2 | "Human supervisor review, always the final check": who does it? Today human review is optional and paid by the student. | A mandatory internal release queue for v2 papers, staffed by admins, showing the citation report, open review issues and privacy flags, with one Release button. Students see "In final check". Keep the existing paid reviewer service as a separate extra. Tell me your target turnaround. |
| D3 | Retire the current Opus full-chapter rewrite for v2 papers? | Yes. The reviewer suggests (including humanisation edits) and Sonnet applies, behind the flag. |
| D4 | Plan before the citation agent? | Yes, so the agent searches per claim. |
| D5 | Care Study redaction before any model sees the text | Replace exact calendar dates with relative times ("day 2 of admission", gestational age kept) and strip facility names and numbers before the model; the student's own record keeps the real values. Apply to both care study paths. |
| D6 | If a cap is hit or a stage fails | Before drafting starts: refund automatically, as today. After drafting: hold the paper for the supervisor, who can fix, release or refund. |
| D7 | Review model | Start with Opus 5.5 (half Fable 5.2's price). Use the existing compare mode on the 5 sample papers to decide. |
| D8 | Semantic Scholar | Leave it off for the citation agent until its licence terms for commercial use are checked; OpenAlex and Crossref cover most of it. |
| D9 | Phase order | Keep it. Export blocks maths-heavy papers only. |

## 8. Docs checked for this audit

- Crossref (21 July 2026 limits notice): no key needed; send `mailto` for the polite pool; polite pool 10 requests/second for single records, 3/second for lists, concurrency limit applies; back off on 429.
- OpenAlex: free key raises the daily budget 10× and is needed for paging past page 1; 10 requests/second without a key, 30 with one; 429 carries `Retry-After`.
- Semantic Scholar: 1 request/second with an introductory key; commercial terms are in a separate licence I have not read yet.
- Pandoc manual: `--sandbox` is recommended for untrusted input but does not cover filters or PDF production; extensions are turned off with `-f markdown-raw_tex`; `--citeproc` with `--bibliography` and `--csl`; `--reference-doc` for Word; LaTeX engines include `pdflatex`, `xelatex`, `lualatex`, `latexmk`, `tectonic`.
- Anthropic (Claude API reference bundled with Claude Code, prices cached 3 November 2026): Haiku 5.5 $0.10 / $0.50 per million tokens up to 100K input and $0.50 / $2.50 above, Sonnet 5.5 $2 / $10, Opus 5.5 $4 / $20, Fable 5.2 $8 / $40; Batch API at half price. Fable 5.2 needs 30-day data retention and handles thinking differently, which the config switch will account for. I will re-check the live pricing page before Phase 2 relies on it.
