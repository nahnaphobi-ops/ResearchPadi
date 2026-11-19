// ResearchPadi study draft: the Pandoc template for the Typst (PDF) export.
// It has the layout of the Word export: the title, the contents, the paper and
// page numbers. The page shows no AI notice; the file's details say it is
// AI-generated (keywords below, provenance added after Typst in render.ts).
// Every $variable$ comes from metadata set in services/documents/pandoc/ast.ts;
// Pandoc's Typst writer escapes it, so paper text cannot run as Typst code.
#let horizontalRule = line(start: (25%, 0%), end: (75%, 0%))
#let divider = if "divider" in std { divider } else { horizontalRule }

#set document(
  title: [$title$],
  author: "ResearchPadi (AI-generated)",
  keywords: ("AI-generated", "study draft", "ResearchPadi", "EU AI Act Article 50"),
)
#set page(
  paper: "a4",
  margin: (top: 2.54cm, bottom: 2.54cm, left: 3.81cm, right: 2.54cm),
  footer: context align(center, text(size: 10pt, counter(page).display())),
)
#set text(font: ("Times New Roman", "Liberation Serif", "Libertinus Serif"), size: 12pt, lang: "en")
#set par(justify: true, leading: 1em, spacing: 1.4em)
#show heading: set block(above: 1.6em, below: 1em)
#show heading.where(level: 1): set text(size: 14pt)
#show heading.where(level: 2): set text(size: 13pt)
#show heading.where(level: 3): set text(size: 12pt)
#set table(inset: 6pt, stroke: 0.5pt + luma(150))
#show figure.where(kind: table): set figure.caption(position: top)
$if(highlighting-definitions)$
$highlighting-definitions$
$endif$

#align(center, text(size: 16pt, weight: "bold")[$title$])

$if(toc)$
#outline(title: [Contents], depth: $toc-depth$)

$endif$
$body$
