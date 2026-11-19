// ResearchPadi study draft: the Pandoc template for the Typst (PDF) export.
// It has the layout and AI labels of the Word export: the notice box above the
// title, the header line on every page, page numbers and the closing statement.
// Every $variable$ comes from metadata set in services/documents/pandoc/ast.ts;
// Pandoc's Typst writer escapes it, so paper text cannot run as Typst code.
#let amber = rgb("#B45309")
#let grey = rgb("#6B7C93")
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
  header: align(center, text(size: 8pt, fill: amber)[$header-text$]),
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

#block(width: 100%, fill: rgb("#FFF7ED"), stroke: 1pt + amber, inset: 8pt, below: 18pt)[
  #text(size: 11pt, weight: "bold", fill: amber)[STUDY DRAFT · WRITTEN BY AI]

  #text(size: 11pt)[$notice$]

  #text(size: 9pt, fill: grey)[$draft-id$]
]

#align(center, text(size: 16pt, weight: "bold")[$title$])

$if(toc)$
#outline(title: [Contents], depth: $toc-depth$)

$endif$
$body$

#heading(level: 2, outlined: false)[About this study draft]

#emph[$notice$]

#text(size: 10pt, fill: grey)[$marked-line$]
