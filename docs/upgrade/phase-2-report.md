# Phase 2 report: keyed drafting, review loop and final check

Date: 19 November 2026. Branch: `feature/citation-agent`. Nothing is committed. The new migration `20261119000000_pipeline_v2_review.sql` was **applied on 19 November 2026**, with your OK. It ran by hand in one transaction over the session pooler, not `db push`.
- Afterwards, every object was checked in the database: the status check, the 4 columns, the foreign key, `paper_versions` with RLS on and no policies, and both indexes.
- Both are readable through the API.
- The remote migration history does not record it, the same as Phase 1.

## What changed

**Drafting cites library keys only.** This is the default inside v2 (`DRAFT_KEYS_ENABLED`).
- **Format:** Sonnet writes each chapter in Markdown and cites in Pandoc form: `[@mensah2021]`, `[see @a, p. 5; @b]`, `[-@a]` or narrative `@a`.
- **System prompt:** the plan, the verified library and a per-claim brief (cite, soften or leave out). It is cached, so all five chapters reuse it.
- **Key check** (`services/pipeline-v2/keys.ts`): runs after each chapter. Keys outside the library, or author-year citations, send the chapter back with the problems named, up to `DRAFT_KEY_RETRIES` (default 2).
  - After the last try, unknown keys are taken out.
  - A citation left empty becomes `[citation needed]`.
  - The paper is held, with the reason.
- **Standard methods texts** (Creswell and Creswell, Krejcie and Morgan, Cochran) go to the citation agent as seeds. Each is looked up and checked like any other source.
  - A seed with a DOI must match that record exactly.
  - A seed that cannot be found is left out of the library and counted (`seedsMissing` in the citations step).
- **Files:**
  - new: `pipeline-v2/keys.ts`, `pipeline-v2/draft-keys.ts`;
  - changed: `ai/prompts.ts` (keyed mode of the chapter prompt), `citations/agent/agent.ts` (seeds), `pipeline/paper-source.ts` and `pipeline/references.service.ts` (a/b year suffixes).

**Student copy.** Students read a copy with keys turned into APA 7 author-date citations.
- In-text forms are "(Owusu & Adjei, 2019)", "Owusu and Adjei (2019)" and "(2020)" for a suppressed author.
- a/b suffixes are added for the same authors in the same year, and first initials when two first authors share a surname.
- The reference list is built from the cited works only.
- The keyed Markdown is kept as the source for Pandoc in Phase 4.
- Figure placeholders read "Figure: caption" followed by "[Diagram to be added: …]".

**Review loop** (`REVIEW_LOOP_ENABLED`, on by default with keyed drafting). Files: `pipeline-v2/review-loop.ts`, `pipeline-v2/review-deps.ts`.
- **Each round:**
  - Haiku reads the paper and takes notes.
  - The review model (Opus 5.5, D7) turns the notes into suggestions.
  - Sonnet rewrites only the flagged passages.
- **Checks on every fix:**
  - The fix may use only keys that are in the library and already in the passage or the suggested wording.
  - It may add no author-year citation.
  - It must replace a passage that appears exactly once.
  - A fix that fails a check is not applied and is recorded with its reason.
- **Rounds:** at most 2. Round 2 runs only if round 1 had high-severity suggestions.
- **Open issues:** high-severity suggestions left unapplied hold the paper. So do high-severity fixes made in the last round, because nothing re-checks them.
- **Supervisor mode:** `REVIEW_FIXES_BY=supervisor` skips the editor and leaves every suggestion for the supervisor.
- **Failures:** a review failure or a time-out (`REVIEW_LOOP_TIMEOUT_MS`) stops the loop and holds the paper.
- **Storage:** each round is a stored step, so a retried job does not pay again.
- **Changed files:** `review/reader.ts` and `review/supervisor.ts` take an extra system note about keys; `review/client.ts` adds the `review-fix` usage stage.

**Opus rewrite retired for keyed papers (D3).** The keyed path never runs the full-chapter rewrite. Post-delivery AI review is not queued for v2 papers.

**Versions.** Each v2 paper saves a version at every stage in the new `paper_versions` table:
- `draft`;
- `review-r1` and `review-r2`;
- `final` (abstract, chapters and references);
- `supervisor-edit`.

Every version holds both the keyed source and the student copy.

**Final check: the release queue (D2).** Files: `pipeline-v2/final-check.ts`, `pipeline-v2/final-check.service.ts`, `workers/paper.worker.ts`.
- **The hold:** every v2 paper ends with status `in_final_check`, with hold reasons stored as codes and counts, never text.
  - Nothing reaches the student before release: `final_content` stays empty and the abstract is not written to the paper row.
  - Students can read their own row, so this is deliberate.
- **Release:**
  - It copies the supervisor's edit (or else the final version) and the abstract to the paper.
  - It only succeeds while the paper is still held, so two admins cannot release it twice.
- **D6, failures after drafting began:** a v2 paper that fails after drafting began is held with `pipeline_failed`, with no automatic refund. The admin retries it (finished steps are reused) or refunds it.
  - A failure before drafting still refunds automatically.
  - If the hold itself cannot be saved, the refund goes ahead.
- **Routes** (`controllers/final-check.controller.ts`, `routes/admin.routes.ts`, admin only):
  - `GET /api/admin/final-check` and `GET /api/admin/final-check/:id`;
  - `POST …/:id/release`, `…/:id/refund` and `…/:id/retry`;
  - `PUT …/:id/content`.

  Each action is audited as `ADMIN_ACTION` with the paper id and action name only.

**Admin page** (`frontend/src/pages/admin/FinalCheck.tsx`, "Final check" in the admin nav). It shows:
- the list of held papers, oldest first, with their reasons;
- for one paper:
  - the reasons;
  - Release, Edit before release, Retry (only for failed papers) and Refund;
  - open review issues;
  - the citation report with each claim's outcome and keys;
  - the changes made in review, as before and after;
  - every version;
  - the source library.

The admin Papers filter has "In final check".

**Student side:**
- The status badge reads "In final check".
- Paper details and the read page say the draft is written and being checked by the team, with no time promise.
- Polling stops while a paper is held.
- Download and the workspace need released text, so they stay closed.
- Files: `PaperStatusBadge.tsx`, `PaperDetails.tsx`, `PaperReview.tsx`, `Dashboard.tsx`, `utils/paperStatus.ts`, `types/index.ts`.

**Database:** `supabase/migrations/20261119000000_pipeline_v2_review.sql`. It:
- adds `in_final_check` to the papers status check;
- adds `final_check_reasons`, `held_at`, `released_at` and `released_by`, with an index for the queue;
- creates `paper_versions` with RLS on and no policies, so it is backend only.

It is safe to re-run.

**Config:** `.env.example` has `DRAFT_KEYS_ENABLED`, `DRAFT_KEY_RETRIES`, `REVIEW_LOOP_ENABLED`, `REVIEW_LOOP_MAX_ROUNDS`, `REVIEW_FIXES_BY`, `REVIEW_FIX_MAX_TOKENS` and `REVIEW_LOOP_TIMEOUT_MS`.

## Tests

```
cd backend
npm test            # 467 pass, 0 fail
npx tsc --noEmit    # clean

cd ../frontend
npm run build       # tsc -b and vite build: clean (the usual large-chunk warning only)
npx eslint .        # clean
```

There are 40 new tests: key parsing and rendering, keyed drafting with retries, the review loop and its fix checks, review prompts, the keyed paper end to end with fake models, the release gate, config and seeds.

No test reaches a real model, database or API. Models are injected or faked, Supabase is a fake fetch, and all data is invented.

### Browser check (19 November)

It ran against the live database with the offline backend (`backend-e2e`, no model calls) and the frontend. It used one invented held paper, with a "[TEST]" topic, owned by the test student `+233200000094`. Everything below worked:
- **Admin list:** the test admin `+233200000093` sees the held paper with its two reason chips.
- **Admin detail:** reasons, Release, Edit before release and Refund are shown. Retry is correctly hidden. Open review issues, the claims table, changes made in review, the versions and the source library (empty for this paper) are all there.
- **Edit before release:** saving returns 200. "Your edit" appears among the versions, and the button becomes "Release your edit".
- **Student, before release:** the badge reads "In final check" and the waiting message shows. The read page says the draft is in a final check. The API returns `final_content` and `abstract` as null, and Download refuses a paper without released text.
- **Release:** returns 200, and the queue empties.
  - The row is `completed`, with the edited text, the abstract from the `abstract` step, `released_at`, and `released_by` set to the admin.
  - The audit log has `final_check_edit` and `final_check_release`.
  - A second release gets 409.
- **Student, after release:** the edited text shows, with Download and "Write your own version".

Two small fixes came out of it:
- **Dashboard count:** "In progress / generating" counted held papers. It now uses `isGenerating`, the same test as polling.
- **Admin list label:** the line under each topic now says "Student …" before the id.

Not covered by the click-through: the browser pane answers `window.confirm` with Cancel, so confirm returned OK for the release click. Retry and Refund were not clicked; their service tests cover them.

### Live run (started, stopped on a bug, rerun needs API credit)

You approved the 5-topic run with a cap of USD 13. It started at 05:16 on 19 November, using the Anthropic key copied from Render.
- **What went wrong:** every v2 plan stopped at the 3000-token output limit (`AI output hit maxTokens`, action `paper-plan`). The plan plus its 12 to 24 claims needs more than that. Each paper failed with `PlanUnusableError` before drafting.
- **When I stopped it:** after 5 plan calls, which cost USD 0.20 in total.
- **Papers it left:** four, all marked failed ("Test run stopped."). They belong to the demo student, and no wallet was charged.
- **Fix:** `planMaxTokens` in `pipeline/plan.service.ts` gives the v2 plan 8000 output tokens. The v1 plan keeps 3000. The test is in `plan-claims.test.ts`, and 468 tests pass.
- **Rerun:** you said the key has no API credit left, so the run cannot finish until credit is added. The same key runs production on Render, so if the credit is used up, paper generation fails there too.
- **Plan cost not tagged:** the plan call carries no paper id, so `paper_ai_costs` doesn't show it against the paper. The run's spend cap counts every call, so the cap is unaffected.
- **Script:** `src/scripts/v2-live-run.ts` has five invented topics and runs 2 papers at a time. It stops once the logged spend passes `--cap-usd`, which defaults to 13. It prints ids, statuses, reasons, counts and cost per stage, never paper text.
- **Command:** `npx tsx src/scripts/v2-live-run.ts`, started from a shell without `ANTHROPIC_BASE_URL`. The script refuses to start if that variable is set.
- **No queues:** local Redis is 3.0.504, and BullMQ needs 5 or later. So the script runs the worker's v2 steps in-process: research and plan, the library, keyed drafting, review, then the hold. The hand-off between the two queues is the one part this run does not cover.
- **Any server that runs v2 needs Redis 5 or later.** On an older Redis, the citations queue is off, and every v2 paper fails before drafting and is refunded.

## Decisions needed

1. **Apply migration 20261119000000?** Done on 19 November 2026, with your OK. `PIPELINE_V2` can now be turned on where you choose. It is still off in the local `.env`.
2. **The 5-topic end-to-end run.** Approved on 19 November. It is waiting for the Anthropic key (see "Live run" above). These are my estimates from list prices and token counts, not measurements. A typical paper costs about USD 1 to 1.50:
   - drafting with Sonnet: about USD 0.40;
   - two review rounds, mostly Opus suggestions: about USD 0.60;
   - the citation agent and plan: about USD 0.15.

   The worst case is about USD 2.50 a paper, with every chapter retried twice and both rounds at full length. Five topics come to about **USD 5 to 8, at most about USD 13**. The real spend shows per stage in `paper_ai_costs`. Recommend yes, on staging, after the migration.
3. **Final-check turnaround.** This was asked earlier and not answered, so the student message makes no time promise. Recommend you pick a target you can staff (for example, within 24 hours). I would then add it to the message.
4. **Who applies review fixes.** The default is `REVIEW_FIXES_BY=sonnet`: the editor applies fixes and you check them in "Changes made in review". The alternative, `supervisor`, leaves every suggestion to you. Recommend keeping `sonnet`.

## Deviations from the plan

- **Review storage.** Pre-release review rounds are stored in the pipeline steps and `paper_versions`, not `review_runs`. The `review_runs` policy lets students read their own rows, which would show text before release.
- **Abstract.** The abstract is written to the paper only on release, for the same reason.
- **Rollback path.** With `DRAFT_KEYS_ENABLED=false`, v2 runs the Phase 1 drafting path, including the Opus rewrite. It is still held for the final check. D3 applies to the keyed path. I kept the rollback path unchanged so that switching the flag off goes back to exactly what Phase 1 did.

## Known gaps

- **Your edit is plain text.** "Edit before release" edits the student copy; the keyed source is not updated. Phase 4 must export from your edit when there is one.
- **The abstract** comes from the drafting model, written from the student copy. If you change the abstract inside your edit, the paper's separate abstract field keeps the original.
- **Equations and tables** show as Markdown and LaTeX text in the student copy until Pandoc (Phase 4).
- **Markdown marks on the read page:** it shows the copy as plain text, so v2 headings appear as `#` and `##`, the way v1 papers already show `**`. Downloads strip these marks (`documents/draft-text.ts`). Phase 4 replaces the export.
- **Fixes in the last round are not re-checked.** They count as open issues so you see them. "Open review issues" on the page lists only high-severity suggestions that were not applied. The reason count also includes last-round fixes.
- **Standard methods texts** without a DOI (Creswell, Cochran) must be found in Crossref or OpenAlex. A missing one cannot be cited, because drafting cites library keys only.
- **Hold reasons** (codes and counts, no text) are visible to the student in their own paper row through the API. The page does not show them.
- **Pre-existing, not touched:**
  - `approvePaper` (`POST /api/admin/papers/:id/review`) writes columns that do not exist (`admin_notes`, `reviewed_at`, `reviewed_by`), so that route fails;
  - the worker's start-up log line includes the paper topic;
  - the unused `openai` package.

  I can fix any of these.

## Next phase

Phase 3: the care study privacy agent (D5). It redacts patient details before any model call and stores flags by location and category, never the flagged text. Care studies keep their clinical guards and stay on their own pipeline.
