# Phase 4 report: Word and PDF through Pandoc

Date: 19 November 2026. Branch: `feature/citation-agent`. Phases 1 to 3 are committed (`87c1032`). **Phase 4 is not committed.**

**It is off by default.** `PANDOC_RENDER_ENABLED=false` keeps today's exporters for every download. When it is on:
- a released v2 paper downloads as a Word file made by Pandoc 3.13;
- its PDF is made by Pandoc and Typst 0.15.1;
- every other paper (v1 papers and care studies), and any Pandoc failure, uses the built-in exporters, so a download never fails because of Pandoc.

This phase has no model calls, no database change and no migration.

> **Change, 19 November 2026 (after this report).** The owner surveyed students: 7 in 10 were put off by the AI notice and feared being flagged. Every export (built-in Word and PDF, Pandoc Word, Pandoc and Typst PDF) now opens with the paper's title and shows no AI notice: no amber box above the title, no header line on each page, no "About this study draft" at the end. The file's details still say the draft is AI-generated (subject, keywords, the provenance properties, and the PDF provenance keys). Where this report below mentions the notice box, the header line or the closing statement, that describes the earlier version.

Your decisions applied:
- **P1:** export the released text (`papers.final_content`, which is your edit when there is one), with no citeproc.
- **P2:** the PDF is made with Typst.
- **P3:** Pandoc runs in the existing API image.

## What changed

### The download

- **`controllers/papers.controller.ts`**: `downloadPaper` now calls `exportStudyDraft` for both formats. The response headers are unchanged: `X-AI-Generated` and `X-EU-AI-Act-Article`.
- **`services/documents/export.service.ts`** (new) chooses the exporter:
  - Pandoc only when it is on, the paper is `pipeline_version = 'v2'`, and it is not a care study;
  - on any failure, it uses the built-in exporter for the same format.
- **What it logs:**
  - success: only `{ paperId, format, ms }`;
  - failure: only `{ paperId, format, reason }`.
  - It never logs text, the title or Pandoc's error output. That output can quote the paper, so it is thrown away unread.
- **Cache:**
  - Pandoc files are kept in memory, keyed by paper id, format and a SHA-256 of the title and text, so an edit to the released text makes a new file.
  - At most 64 MB is kept; the file used least recently goes first.
  - Built-in fallback files are not cached, so the next download tries Pandoc again.
  - A restart empties the cache.

### Reading the paper (untrusted text)

- **`pandoc/markdown.ts`** turns the released text into Markdown:
  - the abstract and the reference list become unnumbered headings, so they appear in the contents;
  - "Keywords:" gets its own line;
  - each figure placeholder stays on its own line.
- **Pandoc reads it with every passthrough off:** `markdown-raw_tex-raw_html-raw_attribute-citations-yaml_metadata_block-pandoc_title_block-implicit_figures`. I checked each extension name against `pandoc --list-extensions=markdown`.
  - No raw TeX, HTML or Word XML gets through.
  - A paper's `@word` is not read as a citation.
  - A metadata block in the paper cannot set options.
- **`pandoc/ast.ts`** changes the Pandoc document between reading and writing:
  - every image becomes its alt text, so nothing is fetched or loaded;
  - the paper's own metadata is dropped and replaced with ours as plain strings;
  - the reference entries get the Bibliography style (hanging indent).

### Running the tools

- **`pandoc/run.ts`** runs each tool:
  - never through a shell, with arguments passed as a list;
  - with only `PATH`, temp and locale variables in its environment, so no API keys and no Supabase settings;
  - with a time limit (`PANDOC_TIMEOUT_MS`, default 30 s) and an output limit (default 25 MB);
  - error output is drained and discarded.
  - A failure carries only a reason: `timeout`, `output_too_large`, `input_too_large`, `exit`, `spawn` or `bad_output`.
- **`pandoc/render.ts`**:
  - Every Pandoc run uses `--sandbox`. There are no filters, no Lua filters, no `--citeproc` and no shell escape.
  - A paper over `PANDOC_MAX_INPUT_CHARS` (default 400,000) is refused before anything runs.
  - Renders run one at a time per server.

### Word

- **`pandoc/assets/reference.docx`** is built by `scripts/make-pandoc-reference.mjs` from Pandoc's own default. It keeps today's layout:
  - Times New Roman 12, with 1.5 line spacing, justified;
  - A4, 1 inch margins, with 1.5 inches on the binding side;
  - black bold headings.
- **The labels:**
  - The amber notice box sits under the title and above the contents. It uses Pandoc's abstract slot, styled as the box.
  - The amber header line is on every page, with page numbers in the footer.
  - The closing statement "About this study draft" ends the body. It is left out of the contents.
- **Every provenance property** goes into `docProps/custom.xml`, plus the title, subject, description and keywords.
- **The contents page:** Pandoc writes it as a field. The file tells Word to fill it, with page numbers, when it opens. Word asks "update the fields?" first.
- **Equations** become Word equations.

### PDF

- **`pandoc/assets/paper.typ`** is the Typst template, with the same layout and labels:
  - the notice box;
  - the header line;
  - "Contents";
  - the closing statement.
- **How it is made:**
  - Pandoc writes Typst source.
  - The server runs `typst compile --root <empty temp folder>`, so Typst can read nothing outside that folder.
  - The folder is deleted afterwards, on success and on failure.
- **Untrusted text stays text:** Pandoc's Typst writer escapes it. `#read(...)` in a paper or a title is printed, not run.
- **Machine-readable labels** (`pandoc/pdf-info.ts`):
  - Typst writes the title, the author "ResearchPadi (AI-generated)", the keywords and XMP.
  - Afterwards, `pdf-lib` 1.17.1 (MIT, pinned exactly) adds the subject, the description and every provenance property (`ai.*`, `eu.ai.act.*`, `c2pa.*`, `schema.org.*`), the same keys as the built-in PDF.
  - It loads with `updateMetadata: false`, so Typst's Creator and dates stay.
  - A PDF it cannot read counts as `bad_output`, and the download falls back to the built-in exporter.

### The image and settings

- **Both `Dockerfile.render` files** (repo root and `backend/`) gain a `tools` stage:
  - it downloads Pandoc 3.13 (`pandoc-3.13-1-amd64.deb`) and Typst 0.15.1 (`typst-x86_64-unknown-linux-musl.tar.xz`) from their GitHub releases;
  - it checks each against its pinned SHA-256 and runs `--version` on both;
  - it copies the two binaries into `/usr/local/bin` of the runtime image.
  - The runtime image also installs `fonts-liberation2`, whose Liberation Serif is metric-compatible with Times New Roman.
- **`scripts/copy-assets.mjs`** copies `services/documents/pandoc/assets` into `dist/`. I confirmed this with `npm run build`.
- **`.env.example`:**
  - `PANDOC_RENDER_ENABLED=false`;
  - `PANDOC_PATH` and `TYPST_PATH` (empty means `pandoc` and `typst` from `PATH`);
  - `PANDOC_TIMEOUT_MS`, `PANDOC_MAX_INPUT_CHARS` and `PANDOC_MAX_OUTPUT_BYTES`.

## Tests

- **The full backend suite passes 542 of 542**, run with Pandoc and Typst set. `tsc --noEmit` is clean. The built `dist` code loads `pdf-lib` under plain Node.

**New tests** (all text in them is invented):
- `pandoc-prepare.test.ts`, 10 tests: the Markdown step, image removal, metadata as plain strings, the notice placement, and the Bibliography wrap.
- `pandoc-run.test.ts`, 7 tests, which run real child processes:
  - output and stdin;
  - an error that carries no output;
  - the timeout and the output limit;
  - shell text passed literally;
  - no secrets in the child's environment;
  - a missing program.
- `pandoc-render.test.ts`, 17 tests, with a fake runner:
  - the exact arguments, with no forbidden flags;
  - the PDF's machine-readable labels, and an unreadable PDF refused;
  - the reference document and template;
  - the temp folder removed on success and on failure;
  - the size limit;
  - bad output;
  - one render at a time;
  - the settings;
  - Pandoc vs the built-in exporter;
  - care studies;
  - the cache;
  - the fallback with a log that holds no paper text.
- `pandoc-files.test.ts`, 4 tests:
  - Two always run: the reference document's header line equals `STUDY_DRAFT_HEADER`, with page numbers and the update-fields setting; and the template loads nothing.
  - Two run real Pandoc and Typst when `PANDOC_PATH` and `TYPST_PATH` are set, and are skipped otherwise.

**The real render** uses an invented paper with Twi letters (ɛ ɔ Ɛ Ɔ), equations, a table, a figure placeholder and a reference list. It also carries hostile lines:
- `\input{/etc/passwd}`;
- `\write18{whoami}`;
- `<script>`;
- raw Word XML;
- a remote image;
- `@citations`;
- `#read("paper.typ")` and `#import`.

**In the Word file it checks:**
- the notice box, the header line and the page numbers;
- the contents field and the update-fields setting;
- Heading 1, Word equations, the Bibliography style and the table;
- custom.xml (the provenance) and core.xml (the title).
- Every hostile line is plain text: no image, no media and no external link.

**In the PDF it checks:**
- the document info: the title, Creator Typst, the subject and every provenance key;
- the notice box, the Draft ID and the header line;
- Contents, the chapter heading, the closing statement and the Twi letters.
- Every hostile line is printed as text.
- No file was read into the PDF.

**Timing.** Pandoc 3.13 and Typst 0.15.1 on this Windows PC:

| Paper | Word | PDF |
|---|---|---|
| Small test paper | 0.33 s | 0.49 s |
| Full length: 18,140 words, 5 chapters, 25 sections, 40 references | 0.8 s | 1.8 s |

Writing the PDF labels with `pdf-lib` adds about 0.3 s to the full-length PDF.

**A look at the pages.** I compiled the full-length paper's first pages to images. The PDF showed:
- the notice box, the header line and the title;
- a contents list with page numbers;
- justified Times text with the Twi letters.

I have not opened the Word file in Word.

### End-to-end check in the app (19 November)

**Setup:**
- the offline backend (`backend-e2e-pandoc` in `.claude/launch.json`: no model calls, no SMS) with Pandoc on, and the frontend;
- run against the live database;
- signed in as the test student `+233200000094` with the development code;
- the paper: the released v2 test paper `8ef47789` ("[TEST] Final check page…", invented text). Nothing was written to the database.

**Word, clicked in the Download dialog:**
- `200`; the log says "Exported with Pandoc" with only `{ paperId, format: docx, ms: 498 }`.
- The saved file has the contents field, the notice box, the Draft ID, the header line, the closing statement, the provenance in custom.xml and the update-fields setting.

**PDF:**
- `200`, 796 ms.
- The saved file has the notice box, the header line, Contents and the closing statement.
- Its info has the subject and all 15 provenance keys (`ai.paperId` is the paper's id), with Creator `Typst 0.15.1`.

**Word again:**
- No new render: it came from the cache.
- The bytes were identical, so the server answered `304` to the browser's ETag check, and the browser used its copy of the full file.

**The fallback:**
- I restarted with `TYPST_PATH` pointing at a program that doesn't exist.
- The PDF download still returned `200`.
- The log shows one warning, "Pandoc export failed; used the built-in exporter", with only `reason: "spawn"`.
- The file came from the built-in exporter (Creator `ResearchPadi/1.0`), with its labels and provenance.

**Left behind:** the test downloads are in the Downloads folder. The browser pane left one repeat download as a `.tmp` file, because a file with that name already existed. That is the pane's behaviour, not the app's: the `.tmp` is byte-identical to the first file.

## Decisions needed

1. **Turn it on?** I recommend this order:
   - deploy with `PANDOC_RENDER_ENABLED=false`;
   - check that the Render build log shows the Pandoc and Typst versions;
   - set it to `true` on Render;
   - download one released v2 paper in both formats.
   I could not build the image here, because this PC has no Docker.
**Decided on 19 November** (you said "do whats best"):
- **The PDF's machine-readable labels:** done with `pdf-lib`. The Pandoc PDF now carries the same keys as the built-in PDF.
- **Chapters on a new page:** no change. Neither the old exporters nor the new ones do this. Revisit it with the first university's guidelines; it is a small change in the reference document and the template.

## Deviations from the plan

- **The notice box in Word** uses Pandoc's abstract slot, not a fenced div. Pandoc writes the title and the contents before the body, so a div would have landed after the contents.
- **The PDF is not made with `--pdf-engine=typst`.**
  - Pandoc writes Typst source, and the server runs Typst itself, with `--root` set to an empty folder.
  - The Pandoc manual says `--sandbox` does not limit "the production of PDF documents". Running Typst directly puts its file access under our control.
- **More extensions are off:** `citations`, `yaml_metadata_block`, `pandoc_title_block` and `implicit_figures`, on top of the raw ones. A paper's `@word` broke the Typst compile.
- **Images are removed** (kept as their alt text). A v2 paper has no images of its own.
- **The cache is in memory** per server process, not stored.
- **Fonts:** `fonts-liberation2` (Liberation 2.1.5), not `fonts-liberation` (1.07).
- **The contents page in Word** needed the update-fields setting. Without it, Word showed an empty contents section.
- **The image grows by about 280 MB, not 200 MB.** On Windows, `pandoc.exe` is 228 MB and `typst.exe` is 50 MB. I expect the Linux binaries to be similar.
- **Logs** record the failure reason instead of the exit code.
- **A new dependency:** `pdf-lib` 1.17.1, for the PDF's machine-readable labels.

## Known gaps

- **The Docker build is untested.** The first Render build is the test.
  - The `tools` stage expects the binary at `usr/bin/pandoc` inside the `.deb`.
  - If that is wrong, the build fails loudly; the running service is not affected.
  - The binaries are amd64 only.
- **Linux fonts are untested.** Liberation Serif's coverage of ɛ and ɔ was not checked on Linux. Typst falls back to its built-in fonts for any letter a font lacks, so the letters should still print, possibly in another typeface.
- **The Word contents page** is filled only by Word, after the "update the fields?" prompt.
  - Google Docs, WPS and phone viewers show the "Contents" heading with no entries.
  - Pre-filling the entries without page numbers is possible later.
- **Word not opened.** The Word file was checked by its XML, not opened in Word or LibreOffice.
- **One render at a time.** A burst of downloads waits in line, about 1.5 s per PDF. The cache softens repeats.
- **Care studies and v1 papers** keep the built-in exporters, by design.

## Next phase

The Phase 0 audit lists four phases, and this is the last. Diagrams (Graphviz or Mermaid, rendered by code) and university templates (the `university_templates` table) wait for your go-ahead and the first university's guidelines.
