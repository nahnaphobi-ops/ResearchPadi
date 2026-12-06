import { STUDY_DRAFT_METADATA, provenanceProperties, type DocxProvenance } from '../docx.service.js';

/**
 * Changes to the Pandoc document (its JSON form) between reading the paper and
 * writing the file. The paper's own metadata is thrown away and replaced with
 * ours as plain strings (MetaString, which Pandoc does not read as Markdown),
 * and images become their alt text. The page shows no AI notice; for Word the
 * provenance goes into the file's details from here, for the PDF it is added
 * after Typst (render.ts).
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

/** The Word document: the title, the contents and the paper; the provenance goes into the file's details. */
export function docxDocument(doc: PandocDoc, input: LabelInput): PandocDoc {
  const { provenance } = input;
  const meta: Record<string, unknown> = {
    title: metaString(input.title),
    author: { t: 'MetaList', c: [metaString(provenance.toolName || 'ResearchPadi')] },
    subject: metaString(STUDY_DRAFT_METADATA.subject),
    description: metaString(STUDY_DRAFT_METADATA.description),
    keywords: { t: 'MetaList', c: STUDY_DRAFT_METADATA.keywords.split(/,\s*/).map(metaString) },
  };
  // Any other string at the top level becomes a Word custom property.
  for (const { name, value } of provenanceProperties(provenance)) meta[name] = metaString(value);

  return {
    'pandoc-api-version': doc['pandoc-api-version'],
    meta,
    blocks: bibliographyStyle(stripImages(doc.blocks)),
  };
}

/** The PDF document: only the title, which the template (assets/paper.typ) prints above the paper. */
export function typstDocument(doc: PandocDoc, input: LabelInput): PandocDoc {
  return {
    'pandoc-api-version': doc['pandoc-api-version'],
    meta: { title: metaString(input.title) },
    blocks: stripImages(doc.blocks),
  };
}
