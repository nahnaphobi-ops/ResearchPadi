import {
  STUDY_DRAFT_HEADER, STUDY_DRAFT_METADATA, STUDY_DRAFT_NOTICE, draftIdLine, markedLine, provenanceProperties, type DocxProvenance,
} from '../docx.service.js';

/**
 * Changes to the Pandoc document (its JSON form) between reading the paper and
 * writing the file. The paper's own metadata is thrown away and replaced with
 * ours as plain strings (MetaString, which Pandoc does not read as Markdown),
 * images become their alt text, and the AI labels are added: for Word in the
 * document itself, for the PDF through the Typst template (assets/paper.typ).
 */
export interface PandocDoc {
  'pandoc-api-version': number[];
  meta: Record<string, unknown>;
  blocks: unknown[];
}

export interface LabelInput {
  title: string;
  provenance: DocxProvenance;
}

type Node = { t: string; c?: unknown };

const NO_ATTR = ['', [], []];
const metaString = (c: string) => ({ t: 'MetaString', c });
const isNode = (v: unknown): v is Node => !!v && typeof v === 'object' && typeof (v as Node).t === 'string';

/** Text as Pandoc inlines: words and spaces. */
function words(text: string): unknown[] {
  const out: unknown[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (out.length) out.push({ t: 'Space' });
    out.push({ t: 'Str', c: word });
  }
  return out;
}
const para = (...inlines: unknown[]) => ({ t: 'Para', c: inlines });

/**
 * Every image becomes its alt text. A paper has no images of its own (figures
 * are placeholders), and Typst would try to load any path a paper named.
 */
export function stripImages<T>(node: T): T {
  if (Array.isArray(node)) return node.map(stripImages) as T;
  if (isNode(node) && node.t === 'Image' && Array.isArray(node.c)) {
    return { t: 'Span', c: [NO_ATTR, stripImages(node.c[1])] } as T;
  }
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) out[key] = stripImages(value);
    return out as T;
  }
  return node;
}

const headerId = (block: unknown): string | null =>
  isNode(block) && block.t === 'Header' && Array.isArray(block.c) ? (block.c[1] as [string])[0] : null;
const headerLevel = (block: unknown): number => (block as { c: [number] }).c[0];

/** Word: the entries after the References heading take the Bibliography style (hanging indent). */
function bibliographyStyle(blocks: unknown[]): unknown[] {
  const start = blocks.findIndex((b) => headerId(b) === 'references');
  if (start < 0) return blocks;
  let end = start + 1;
  while (end < blocks.length && !(headerId(blocks[end]) !== null && headerLevel(blocks[end]) <= headerLevel(blocks[start]))) end++;
  if (end === start + 1) return blocks;
  const entries = { t: 'Div', c: [['', [], [['custom-style', 'Bibliography']]], blocks.slice(start + 1, end)] };
  return [...blocks.slice(0, start + 1), entries, ...blocks.slice(end)];
}

/**
 * The Word document. The notice box is Pandoc's abstract block, the one place
 * Pandoc writes between the title and the table of contents; the reference
 * document draws it as the amber box. The page header line is in the reference
 * document. The closing statement ends the body, left out of the contents.
 */
export function docxDocument(doc: PandocDoc, input: LabelInput): PandocDoc {
  const { provenance } = input;
  const meta: Record<string, unknown> = {
    title: metaString(input.title),
    author: { t: 'MetaList', c: [metaString(provenance.toolName || 'ResearchPadi')] },
    subject: metaString(STUDY_DRAFT_METADATA.subject),
    description: metaString(STUDY_DRAFT_METADATA.description),
    keywords: { t: 'MetaList', c: STUDY_DRAFT_METADATA.keywords.split(/,\s*/).map(metaString) },
    'abstract-title': metaString('STUDY DRAFT · WRITTEN BY AI'),
    abstract: { t: 'MetaBlocks', c: [para(...words(STUDY_DRAFT_NOTICE)), para(...words(draftIdLine(provenance)))] },
  };
  // Any other string at the top level becomes a Word custom property.
  for (const { name, value } of provenanceProperties(provenance)) meta[name] = metaString(value);

  const closing = [
    { t: 'Header', c: [2, ['about-this-study-draft', ['unnumbered', 'unlisted'], []], words('About this study draft')] },
    para({ t: 'Emph', c: words(STUDY_DRAFT_NOTICE) }),
    para(...words(markedLine(provenance))),
  ];
  return {
    'pandoc-api-version': doc['pandoc-api-version'],
    meta,
    blocks: [...bibliographyStyle(stripImages(doc.blocks)), ...closing],
  };
}

/** The PDF document: the template (assets/paper.typ) places the labels from this metadata. */
export function typstDocument(doc: PandocDoc, input: LabelInput): PandocDoc {
  const { provenance } = input;
  return {
    'pandoc-api-version': doc['pandoc-api-version'],
    meta: {
      title: metaString(input.title),
      notice: metaString(STUDY_DRAFT_NOTICE),
      'draft-id': metaString(draftIdLine(provenance)),
      'marked-line': metaString(markedLine(provenance)),
      'header-text': metaString(STUDY_DRAFT_HEADER),
    },
    blocks: stripImages(doc.blocks),
  };
}
