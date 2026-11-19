import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DocxProvenance } from '../docx.service.js';
import { docxDocument, typstDocument, type PandocDoc } from './ast.js';
import { exportMarkdown } from './markdown.js';
import { addPdfProvenance } from './pdf-info.js';
import { RenderError, runTool, type RunTool } from './run.js';

/**
 * The Word and PDF files for a released v2 paper, made with Pandoc (and Typst
 * for the PDF). The paper text is untrusted, so it is read with every
 * passthrough off: no raw TeX, HTML or attributes, no citation syntax and no
 * metadata block. Every Pandoc run uses --sandbox (no reading files or URLs
 * the paper names); there are no filters, no citeproc and no shell. Typst only
 * sees an empty temporary folder (--root). Renders run one at a time.
 */
export const PANDOC_INPUT_FORMAT =
  'markdown-raw_tex-raw_html-raw_attribute-citations-yaml_metadata_block-pandoc_title_block-implicit_figures';

const ASSETS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets');
export const REFERENCE_DOCX = path.join(ASSETS, 'reference.docx');
export const TYPST_TEMPLATE = path.join(ASSETS, 'paper.typ');

export interface PandocConfig {
  enabled: boolean;
  pandocPath: string;
  typstPath: string;
  timeoutMs: number;
  maxInputChars: number;
  maxOutputBytes: number;
}

const positive = (value: string | undefined, fallback: number): number => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export function pandocConfig(env: Record<string, string | undefined> = process.env): PandocConfig {
  return {
    enabled: env.PANDOC_RENDER_ENABLED === 'true',
    pandocPath: env.PANDOC_PATH || 'pandoc',
    typstPath: env.TYPST_PATH || 'typst',
    timeoutMs: positive(env.PANDOC_TIMEOUT_MS, 30_000),
    maxInputChars: positive(env.PANDOC_MAX_INPUT_CHARS, 400_000),
    maxOutputBytes: positive(env.PANDOC_MAX_OUTPUT_BYTES, 25 * 1024 * 1024),
  };
}

export type ExportFormat = 'docx' | 'pdf';

export interface RenderInput {
  title: string;
  text: string;
  provenance: DocxProvenance;
}

export interface RenderDeps {
  config?: PandocConfig;
  run?: RunTool;
}

let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task);
  queue = result.catch(() => undefined);
  return result;
}

function parseDocument(out: Buffer): PandocDoc {
  let doc: unknown;
  try {
    doc = JSON.parse(out.toString('utf8'));
  } catch {
    throw new RenderError('bad_output');
  }
  const d = doc as Partial<PandocDoc> | null;
  if (!d || !Array.isArray(d['pandoc-api-version']) || !Array.isArray(d.blocks) || !d.meta || typeof d.meta !== 'object') {
    throw new RenderError('bad_output');
  }
  return d as PandocDoc;
}

export function renderWithPandoc(format: ExportFormat, input: RenderInput, deps: RenderDeps = {}): Promise<Buffer> {
  const config = deps.config ?? pandocConfig();
  const run = deps.run ?? runTool;
  if (input.text.length + input.title.length > config.maxInputChars) return Promise.reject(new RenderError('input_too_large'));
  const limits = { timeoutMs: config.timeoutMs, maxOutputBytes: config.maxOutputBytes };

  return oneAtATime(async () => {
    const read = await run(config.pandocPath, ['-f', PANDOC_INPUT_FORMAT, '-t', 'json', '--sandbox'], {
      ...limits,
      input: exportMarkdown(input.text),
    });
    const doc = parseDocument(read);
    const labels = { title: input.title, provenance: input.provenance };

    if (format === 'docx') {
      const out = await run(
        config.pandocPath,
        ['-f', 'json', '-t', 'docx', '--sandbox', '--toc', '--reference-doc', REFERENCE_DOCX, '-o', '-'],
        { ...limits, input: JSON.stringify(docxDocument(doc, labels)) },
      );
      if (out.subarray(0, 2).toString('latin1') !== 'PK') throw new RenderError('bad_output');
      return out;
    }

    const source = await run(
      config.pandocPath,
      ['-f', 'json', '-t', 'typst', '-s', '--template', TYPST_TEMPLATE, '--sandbox', '--toc'],
      { ...limits, input: JSON.stringify(typstDocument(doc, labels)) },
    );
    const root = await mkdtemp(path.join(tmpdir(), 'researchpadi-render-'));
    try {
      const typPath = path.join(root, 'paper.typ');
      const pdfPath = path.join(root, 'paper.pdf');
      await writeFile(typPath, source);
      await run(config.typstPath, ['compile', '--root', root, typPath, pdfPath], { ...limits, cwd: root });
      const pdf = await readFile(pdfPath).catch(() => {
        throw new RenderError('bad_output');
      });
      if (pdf.length > config.maxOutputBytes) throw new RenderError('output_too_large');
      if (pdf.subarray(0, 4).toString('latin1') !== '%PDF') throw new RenderError('bad_output');
      return await addPdfProvenance(pdf, input.provenance);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
