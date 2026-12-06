# Phase 3 report: care study privacy (D5)

Date: 19 November 2026. Branch: `feature/citation-agent`. Nothing is committed.

The new migration `20261120000000_care_study_privacy.sql` was **applied on 19 November 2026**, with your OK.
- It ran by hand, in one transaction over the session pooler, not `db push`.
- Before it ran, a read-only check confirmed the live status list, the index and the status values in use.
- Afterwards, every object was checked in the database:
  - the status check;
  - the rebuilt index;
  - `privacy_flags`, with its columns, checks, foreign keys and index;
  - RLS on, with no policies.
- `NOTIFY pgrst, 'reload schema'` was sent, and the table is readable through the API.
- The remote migration history does not record it, the same as Phases 1 and 2.

**Nothing in this phase has met a real model.** The Anthropic key has no API credit, so every model call in the tests is a fake. A live check is listed under "Decisions needed".

## What changed

### Redaction before any model call (D5), both care study paths

Before a care study prompt goes to the model, the code replaces:
- exact calendar dates;
- health facility names;
- ward, bed, room, cubicle and cot numbers.

Each one becomes a label in square brackets. The model's reply gets the real values back, so the student's text and their own record keep the real values.

**Labels:**
- **Named dates** come from the record or the template, such as `[LMP]`, `[EDD]`, `[Booking date]` or `[Admission date]`.
- **Other dates** become relative days: `[Day 1]` is the earliest date in the study, then `[Day 2]` and so on. Older dates read `[N days before Day 1]`, and dates more than a year before read `[N years before Day 1]`.
- **Named dates on the same day merge**, for example `[Admission and delivery date]`. Each name still restores to the right date.
- **Facilities** become `[Facility]`, `[Facility 2]` and so on. **Wards and beds** keep their type, for example `[Ward]` or `[Bed]`.
- **Phone numbers, emails, ID, NHIS and folder numbers, and addresses** become `[removed]`. They are never restored, because they should not be in a study.
- **Gestational ages, times of day and clinical values** are kept. The model still needs them.

**Labels the model makes up.** If the reply has a label the study never set, the student sees `[Student to supply: date]` or `[Student to supply: facility]`. No value is invented. This keeps the guards in `guards.ts` meaningful.

**The prompt.** When anything was replaced, the prompt starts with a short note telling the model to copy each label exactly. When nothing was replaced, the prompt goes unchanged.

**Guided care study** (`care_studies`, a real client the student cared for):
- Every model call goes through `privately(...)`: drafting a section, Help, and Check my work.
- The corpus for Day 1 is the case focus, every section's entries and the drafts.
- Template fields of type date become named dates, labelled from their abbreviation, for example "(LMP)" gives `[LMP]`.
- The guards run on the restored text, so date and value checks see the real values.

**Generated care study** ("Order a care study draft", a fictional client):
- Drafting and supervision both go through the redactor.
- Before the case record exists, the redactor covers the brief: the student's facility and the case focus.
- After it exists, the record's own dates become named labels: LMP, EDD, booking, visits, admission, delivery, postnatal days, discharge and the home visits.
- The system prompt tells the model that every date is a label to copy exactly.
- `checkAgainstRecord` still works, because it runs on the restored text.
- **The library search query** has the facility and every label taken out. Care study research was already keyword search only, with no web search (D1).

**Files:**
- new: `services/care-study/redaction.ts`;
- changed: `services/care-study/privacy.ts` (`findIdentifiers`, with date, facility and ward or bed rules), `services/care-study/care-study.service.ts`, `services/pipeline/care-study.service.ts` (`careStudySystemPrompt`) and `services/pipeline/care-study-writer.service.ts` (injectable model calls, `recordRedactor`).

**Kill switch.** `CARE_STUDY_REDACTION` is on unless set to `false`. It is a switch for emergencies, not a setting.

### Privacy check of each generated care study

The check runs after the care study is written. It is only on when `PRIVACY_AGENT_ENABLED=true`, which is off until the migration is applied. File: `services/care-study/privacy-agent.ts`.

**Rules first.** The rules find dates, facilities, wards and beds, contact details, ID numbers, addresses and full names.
- **Not flagged:** the record's own dates, the order form's facility and the fictional client and partner. All three were made by code or given by the student for this fictional case.
- **Everything else is flagged** with its paragraph and its exact characters.

**Then the model.** Claude Haiku 5.5 (`PRIVACY_MODEL`) reads the paper, already redacted, with numbered paragraphs.
- **The reference list is not sent.** Cited titles and authors are public.
- **The model returns a paragraph number and a category only.** It never returns the text.
- **Its flags are kept only when they fit:** the paragraph was sent and the category is one we asked for. A model flag is dropped when a rule flag already covers the same paragraph and category.

**If the check fails,** the paper gets one `check_failed` flag: "read the whole paper". The log line has the error name only.

### The hold: status `held_for_privacy`

A generated care study with any flag:
- is saved as a `final` version;
- gets status `held_for_privacy`, with hold reason `privacy_flags` and a count;
- keeps `final_content` empty, so the read page shows nothing and Download refuses it.

**What is stored.** The flags go to the new `privacy_flags` table with the category, source (rules or model), location (paragraph, and characters for rule flags) and status. **No flagged text is stored**, and nothing is written to the logs.

**What the student sees.** "In final check", the same as a v2 paper.

**A care study with no flags** completes as before. The admin queue is for flagged papers only.

### Admin Final check

Changed files:
- backend: `pipeline-v2/final-check.ts` and `final-check.service.ts`, `controllers/final-check.controller.ts`, `routes/admin.routes.ts`;
- frontend: `pages/admin/FinalCheck.tsx`, `types/admin.ts`, `services/adminService.ts`.

**The queue** lists both `in_final_check` and `held_for_privacy` papers.

**A held care study** shows a red "Privacy flags to clear or fix" reason and a Privacy flags section. Each flag shows:
- the paragraph and category, and which check found it;
- the passage, read in your browser from the paper's latest final version, with the rule flag's characters highlighted;
- two buttons: "Not a problem" (cleared) and "Fixed in my edit" (fixed).

The route is `PUT /api/admin/final-check/:id/privacy-flags/:flagId`, with body `{ status: 'cleared' | 'fixed' }`. Each change is audited as `privacy_flag_resolved`, with the flag id and status only.

**Release is blocked while any flag is open.** The page disables the button and says why. The server also refuses, with 409.

**Edit before release and Refund** work for held care studies as they do for v2 papers. Retry does not apply, because a privacy hold is never a failed generation. Release and Refund now update the paper only while it still has the status they read, so two admins cannot act on the same paper twice.

### Student pages

- **Status helper.** `isHeld` (`utils/paperStatus.ts`) covers both held statuses.
- **Badge, read page and paper details** show "In final check" for `held_for_privacy`.
- **Polling** stops for held papers, the same as for `in_final_check`.
- **The admin Papers filter** has "Held for privacy".

### Migration `20261120000000_care_study_privacy.sql` (applied 19 November)

- Adds `held_for_privacy` to `papers_status_check`.
- Rebuilds the partial index `idx_papers_final_check` to cover both held statuses.
- Creates `privacy_flags`:
  - `category`, `source` and `status` are checked lists;
  - `location` is JSONB;
  - `resolved_by` and `resolved_at` record who resolved each flag and when;
  - rows are deleted with the paper;
  - RLS is on, with no policies, so only the service role reads it.

### Also fixed

The worker's start-up log line no longer includes the paper topic. For a care study, the topic included the case focus.

## Tests

```
cd backend
npm test            # 504 pass, 0 fail
npx tsc --noEmit    # clean

cd ../frontend
npm run build       # clean (the usual large-chunk warning only)
npx eslint src      # clean
```

There are 36 new tests, all with invented patients and invented facilities:
- **Redaction** (`redaction.test.ts`, 14 tests): dates in each format, Day 1, older dates, merged named dates, facilities, wards and beds, removed contacts, restoring, invented labels and the kill switch.
- **Guided path** (`privacy-wiring.test.ts`, 6 tests): drafting, LMP and EDD labels, an invented label becoming "Student to supply", Help, Check my work and the kill switch.
- **Generated path** (`care-study-privacy.test.ts`, 3 tests):
  - the record's labels;
  - restored text passing `checkAgainstRecord`;
  - a whole fake `writeCareStudy` that sends no calendar date and no facility name in any prompt.
- **Privacy check** (`privacy-agent.test.ts`, 7 tests): rule flags and what they skip, model flags kept or dropped, the reference list left out, and a failed check.
- **Final check** (`final-check.service.test.ts`, 6 more tests):
  - the hold;
  - the queue listing both statuses;
  - release blocked by an open flag, then allowed after it is resolved;
  - resolving a flag;
  - a refund for a held care study.

The care study guards and their tests are unchanged and pass.

### Browser check (19 November)

It ran against the live database with the offline backend (`backend-e2e`, no model calls) and the frontend.
- **The test paper:** one invented care study with a "[TEST]" topic, owned by the test student `+233200000094`. It was held through the real `holdForPrivacy`, with three flags:
  - a facility (rules);
  - a date (rules);
  - a full name (the model check).
- **The facility, the hospital and the name are all made up.**

Everything below worked:
- **Before the release:** the API showed status `held_for_privacy`, `final_content` empty, reason `privacy_flags` with count 3, one `final` version and three open flags.
- **Admin list:** the test admin `+233200000093` sees the paper with a red "Privacy flags to clear or fix (3)" chip.
- **Admin detail:**
  - each flag shows its paragraph, category and source;
  - the rule flags' words are highlighted in the right place;
  - Release is disabled, with the hint "3 open". Retry is hidden.
- **Resolving flags:** "Not a problem" on the facility, and "Fixed in my edit" on the date and the name.
  - Each one turned green and the open count went down.
  - Release became active once none were open.
  - The rows have their status, `resolved_by` and `resolved_at`.
  - The audit log has `privacy_flag_resolved` three times, with flag id and status only.
- **Release:** the queue emptied.
  - The row is `completed`, with the text, `released_at` and `released_by`.
  - The audit log has `final_check_release`.

**Not covered by the click-through:**
- **The confirm dialog.** The browser pane cannot answer `window.confirm`, so it was stubbed to OK for the Release click.
- **The student's view of `held_for_privacy`.** The paper was released in the same run, so this was not clicked. It uses the same `isHeld` check as `in_final_check`, which Phase 2 clicked through.
- **The test paper** is still in the database, completed. I can delete it with the Phase 2 test papers if you like.

## Decisions needed

1. **Apply migration `20261120000000_care_study_privacy.sql`?** Done on 19 November 2026, with your OK. `PRIVACY_AGENT_ENABLED` can now be turned on where you choose. It is still off in the local `.env`.
2. **A live check once the key has credit.** Run one guided draft and one generated care study, both with invented details. This confirms that the model copies labels and that Haiku's flags make sense. My estimate, from list prices: about USD 1 for the generated study and under USD 0.10 for the guided draft. **Recommend yes**, before turning the agent on in production.
3. **Guided care studies are not held.** The student owns that text and downloads their own work. Per the light-touch rule, the existing warnings stay as they are and no new block is added. **Recommend keeping it this way.**

## Deviations from the plan

- **No "safer wording" is stored.** The Phase 0 plan had Haiku return a safer wording. A wording would repeat or paraphrase the flagged text, and the table must never hold it. You fix the text with "Edit before release" instead.
- **The check runs on the generated care study only.** On the guided path, redaction protects every model call, but the output is the student's own text and is not held (decision 3).
- **Only flagged care studies are held.** A clean generated care study is released as before, not queued.

## Known gaps

- **No live run.** The key has no credit, so no real model has seen a labelled prompt. If the model rewrites a label, for example `[Day 3]` as "day 3", that date is not restored and stays relative. The guards do not catch it, because the text does not look like an invented date.
- **Ages are kept.** An age next to initials ("Mrs A.B., 27 years") is not flagged. The Phase 0 plan listed this rule; I did not add it, because the age is clinical and the client is named by initials or a pseudonym.
- **Facility names without a type word are missed.** "Ridge" or "37 Military" alone is not caught. "Ridge Hospital" is. Only the known short names (KATH, KBTH, TTH, CCTH, UGMC, Korle Bu, Komfo Anokye) are caught on their own.
- **Towns and regions are kept**, on purpose. They are allowed in a care study.
- **After release, the student's facility is back in the text.** If the student opens a generated care study in the Workspace coach, the coach sends that text to the model as it is. The coach is the student's own tool and was not part of this phase.
- **Version label:** the versions list calls a care study's final version "Final (with abstract and references)", although a care study has no abstract. This is wording only.
- **A flag's passage** is read from the latest final version. After "Edit before release", the paragraph numbers can shift, so check the passage against your edit.

## Next phase

Phase 4: Word and PDF through Pandoc. The export uses your edit when there is one, and the keyed Markdown otherwise. Raw TeX from paper text is turned off, shell escape is never used, and Pandoc's sandbox is on if the installed version supports it.
