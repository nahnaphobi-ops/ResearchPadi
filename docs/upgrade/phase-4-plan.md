# Phase 4 plan: Word and PDF with Pandoc

Date: 19 November 2026. Branch: `feature/citation-agent`.

**Status: plan only, nothing built.** Phase 4 needs three things that are yours to decide:
- downloads (Pandoc and a PDF engine);
- a change to the Render image;
- a choice about the source of the citations.

Per the plan-first rule, I stopped here. The Anthropic key has no credit, but Phase 4 makes no model calls, so the key does not block it.

## What exists today

- **Word:** `services/documents/docx.service.ts` builds the file with the `docx` library from plain lines.
- **PDF:** `study-draft-pdf.service.ts` uses pdfmake, laid out like the Word file.
- **Both files carry the AI labels:**
  - the notice box above the title;
  - the page header;
  - the closing statement;
  - the provenance in the file's details.
- **The download route** (`downloadPaper` in `controllers/papers.controller.ts`) exports `papers.final_content`. That is the text the admin released: the student copy, or the admin's edit.
- **What is missing:**
  - Word heading styles;
  - a table of contents;
  - page numbers in Word;
  - equations, which show as raw `$...$` text;
  - italics in the reference list.
- **Pandoc is not installed** on this computer or in the Render image. Debian bookworm ships only Pandoc 2.17, which is too old for the Typst engine.

## What I checked in the docs

- **The Pandoc manual** says `--sandbox` limits reading and writing to the files named on the command line. It also says the option "does not limit IO operations by filters or in the production of PDF documents". The manual advises running Pandoc under a timeout, because some input can make it very slow.
- **Raw passthrough needs three extensions off, not one.** The extensions are `raw_tex`, `raw_html` and `raw_attribute`. Without the last one, a `` `...`{=latex} `` span still passes raw LaTeX. The input format will be `markdown-raw_tex-raw_html-raw_attribute`.
- **Word equations:** the manual says that for docx, math "will be rendered using OMML math markup". These are native Word equations. The build test will confirm that they open as editable equations.
- **PDF engines:** Pandoc supports LaTeX engines (`pdflatex`, `xelatex`, `lualatex`, `latexmk`, `tectonic`), HTML engines (`weasyprint`, `wkhtmltopdf` and others), and `typst`.
- **Releases:** the latest Pandoc is 3.14 (12 November 2026). The one before it is 3.13 (26 October 2026). The latest Typst is 0.15.1 (17 July 2026).
- **Typst file access:** a Typst compile can read files only under its project root (`--root`). This restriction has been in place since Typst 0.6.

Sources:
- [Pandoc manual](https://pandoc.org/MANUAL.html)
- [Pandoc tags](https://github.com/jgm/pandoc/tags)
- [Typst releases](https://github.com/typst/typst/releases)
- [Typst 0.6.0 changelog](https://www.typst.app/docs/changelog/0.6.0)
- [typst-compile man page](https://man.archlinux.org/man/extra/typst/typst-compile.1.en)
- [Debian bookworm pandoc](https://packages.debian.org/bookworm/pandoc)

## The plan

### 1. What gets exported: the released text (decision P1)

Pandoc reads `final_content`, the exact text the admin checked and released, as Markdown. That gives:
- heading styles and a table of contents;
- page numbers;
- tables;
- equations as native Word equations.

Citations and the reference list are already written out in APA 7 in that text, so `--citeproc` is not used.

- **Why:** the downloaded file always matches what the student read and what you released, including your edit.
- **The alternative:** Pandoc reads the keyed source with `--citeproc`, the CSL JSON library and a CSL style file. That gives proper italics and any university's style. But it cannot use your edit, which is plain text. It would also print citations slightly differently from what the student read, because it is a second citation renderer.
- **Recommend:** the released text now, and the keyed source with CSL later, once a university's guidelines arrive and the edit works on the keyed source.

### 2. Which papers use Pandoc

- **v2 papers only**, behind `PANDOC_RENDER_ENABLED`, which is off by default.
- **v1 papers and care studies keep today's exporter.** Their text is not Markdown: v1 separates paragraphs with single line breaks, which Markdown would join into one paragraph.
- **If Pandoc fails or times out,** the download falls back to today's exporter. The student always gets a file.

### 3. PDF engine: Typst (decision P2)

| | Typst | LuaLaTeX |
|---|---|---|
| Size in the image | one binary, tens of MB | TeX Live, several hundred MB or more |
| Math from the paper | Pandoc converts it to Typst | Pandoc passes it to LaTeX as written |
| Untrusted text reaching the engine | only through Pandoc's writer | the TeX math itself, so shell escape must be off and file reads restricted |
| File access | limited to the project root | needs TeX settings (`openin_any`, `openout_any`) |

**Recommend Typst**, run with `--root` set to an empty temporary folder per render.

The build test will check three things on both engines before I commit to one:
- whether Twi letters (ɛ, ɔ, Ɛ, Ɔ) print in the chosen serif font;
- how equations look;
- how tables look.

### 4. How each render runs

**The Pandoc command:**
- `pandoc -f markdown-raw_tex-raw_html-raw_attribute --sandbox --toc -o out.docx`, with `--reference-doc` for Word.
- For PDF, `--pdf-engine=typst`.
- No filters, no Lua filters, no `--citeproc`, and no network resources.

**Running it:**
- Pandoc runs as a child process with an argument list, never through a shell.
- Each render has a wall-clock timeout and a cap on input and output size.
- One render runs at a time per server, so the memory used stays bounded.
- The input is written to a new temporary folder, which is deleted afterwards.

**Logs:** only the paper id, the format, the time taken and the exit code. Never text, and never Pandoc's error output, which can quote the paper.

**Cache:** each rendered file is stored by paper id and text version, so a second download costs nothing.

### 5. The AI labels and the layout

**The AI labels are rebuilt in the new files:**
- The notice box is a fenced div with a custom Word style.
- The page header comes from the reference document.
- The closing statement is added to the Markdown.
- The provenance properties go in as metadata. The manual says that root-level string metadata becomes a docx custom property. The test will confirm that every property is in `docProps/custom.xml`. If one is missing, I write it after Pandoc runs, as the `docx` library does today.

**The reference document** keeps today's layout:
- Times New Roman 12;
- 1.5 line spacing;
- 1 inch margins, with 1.5 inches on the binding side;
- the header line.

**The Typst template** keeps the same layout and labels.

### 6. Where Pandoc runs (decision P3)

**Recommend the existing API image.** `Dockerfile.render` installs the pinned Pandoc `.deb` and the Typst binary from their GitHub releases, each checked against its SHA256 checksum. It also installs `fonts-liberation` from Debian.
- **Cost:** no new Render service and no new monthly cost.
- **Image size:** grows by roughly 200 MB, which is my estimate (see decision 4).

**The alternative from the Phase 0 plan** is a separate Render worker service with its own image, fed by a `render` queue.
- It isolates rendering from the API.
- It is an extra paid service.
- It needs Redis 5 or later, which the queues need anyway.

I suggest moving to it only if render load grows.

### 7. Diagrams and university templates: later

- **Diagrams:** v2 figures stay as "Figure: caption" with "[Diagram to be added: …]" for now. Diagrams (Graphviz or Mermaid, rendered by code) come in a later step.
- **University templates:** the `university_templates` table (Word template, CSL, cover rules) waits until you send the first university's guidelines.

### 8. Tests

- **Unit tests with a fake process runner**, which need no Pandoc:
  - the arguments (no raw extensions, `--sandbox`, no filters);
  - the timeout and size limits;
  - the fallback;
  - the logs carry no text.
- **Render tests**, which run when Pandoc is installed and are skipped otherwise. They use invented papers with headings, a table, inline and display equations, Twi letters and a reference list, and they check:
  - the docx's `document.xml` for heading styles, the TOC field, `m:oMath` equations and the notice box;
  - `docProps/custom.xml` for the provenance;
  - the PDF's text for the header, the page numbers and the Twi letters.
- **Hostile input:** a paper containing `` `\input{/etc/passwd}`{=latex} ``, raw HTML and a Typst `#read(...)` must come out as plain text.

## Decisions needed

1. **P1. Export source:** the released text, as recommended, or the keyed source with citeproc?
2. **P2. PDF engine:** Typst, as recommended, or LuaLaTeX?
3. **P3. Where Pandoc runs:** the existing API image, as recommended, or a new paid Render worker service?
4. **Downloads.** May I download these two files to build and test on this computer?
   - `pandoc-3.13-windows-x86_64.zip`, 41 MB, from `github.com/jgm/pandoc/releases` (tag 3.13);
   - `typst-x86_64-pc-windows-msvc.zip`, 21.4 MB, from `github.com/typst/typst/releases` (tag v0.15.1).

   Both are zips, so nothing is installed system-wide. Each is checked against the SHA256 shown on its release page and unpacked into its own folder under the session's scratchpad. I chose Pandoc 3.13 because 3.14 is only a week old.

   The Render image would use the Linux builds of the same versions: `pandoc-3.13-1-amd64.deb` (33.9 MB) and `typst-x86_64-unknown-linux-musl.tar.xz` (16.7 MB). Installed, they add roughly 200 MB to the image; this is my estimate, to be measured in the build.
