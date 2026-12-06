import { createHash } from 'node:crypto';
import { childLogger } from '../../lib/logger.js';
import { generateDocx, type DocxProvenance } from './docx.service.js';
import { generateStudyDraftPdf } from './study-draft-pdf.service.js';
import { pandocConfig, renderWithPandoc, type ExportFormat, type PandocConfig, type RenderInput } from './pandoc/render.js';
import { RenderError } from './pandoc/run.js';

/**
 * The file a student downloads. A released v2 paper is made with Pandoc when
 * PANDOC_RENDER_ENABLED is true; every other paper, and any Pandoc failure,
 * uses the built-in exporters, so a download never fails because of Pandoc.
 * The log says which paper, which format and why, never any paper text.
 */
export interface ExportPaper {
  id: string;
  topic: string;
  final_content: string;
  pipeline_version?: string | null;
  document_type?: string | null;
}

interface ExportLog {
  info: (fields: object, msg: string) => void;
  warn: (fields: object, msg: string) => void;
}

export interface FileCache {
  get: (key: string) => Buffer | undefined;
  set: (key: string, file: Buffer) => void;
}

/**
 * Rendered files in memory, up to maxBytes in all; the file used least
 * recently goes first. Kept per server process, so a restart empties it.
 */
export function createFileCache(maxBytes: number): FileCache {
  const files = new Map<string, Buffer>();
  let total = 0;
  return {
    get(key) {
      const file = files.get(key);
      if (file) {
        files.delete(key);
        files.set(key, file);
      }
      return file;
    },
    set(key, file) {
      if (file.length > maxBytes) return;
      const old = files.get(key);
      if (old) {
        files.delete(key);
        total -= old.length;
      }
      files.set(key, file);
      total += file.length;
      for (const [oldest, buf] of files) {
        if (total <= maxBytes) break;
        files.delete(oldest);
        total -= buf.length;
      }
    },
  };
}

export interface ExportDeps {
  config: PandocConfig;
  render: (format: ExportFormat, input: RenderInput) => Promise<Buffer>;
  builtinDocx: (title: string, content: string, provenance: DocxProvenance) => Promise<Buffer>;
  builtinPdf: (title: string, content: string, provenance: DocxProvenance) => Promise<Buffer>;
  log: ExportLog;
  cache?: FileCache;
}

const sharedCache = createFileCache(64 * 1024 * 1024);

function defaultDeps(): ExportDeps {
  const config = pandocConfig();
  return {
    config,
    render: (format, input) => renderWithPandoc(format, input, { config }),
    builtinDocx: generateDocx,
    builtinPdf: generateStudyDraftPdf,
    log: childLogger('export'),
    cache: sharedCache,
  };
}

/** The paper, the format and the exact text: an edit to the released text is a new file. */
const cacheKey = (paper: ExportPaper, format: ExportFormat) =>
  `${paper.id}:${format}:${createHash('sha256').update(paper.topic).update('\0').update(paper.final_content).digest('hex')}`;

export async function exportStudyDraft(
  paper: ExportPaper,
  format: ExportFormat,
  provenance: DocxProvenance,
  deps: ExportDeps = defaultDeps(),
): Promise<Buffer> {
  const builtin = () =>
    format === 'pdf'
      ? deps.builtinPdf(paper.topic, paper.final_content, provenance)
      : deps.builtinDocx(paper.topic, paper.final_content, provenance);

  // Care studies are never v2 today; the check keeps it that way if that changes.
  if (!deps.config.enabled || paper.pipeline_version !== 'v2' || paper.document_type === 'care_study') return builtin();

  const key = cacheKey(paper, format);
  const cached = deps.cache?.get(key);
  if (cached) return cached;

  const started = Date.now();
  try {
    const file = await deps.render(format, { title: paper.topic, text: paper.final_content, provenance });
    deps.log.info({ paperId: paper.id, format, ms: Date.now() - started }, 'Exported with Pandoc');
    deps.cache?.set(key, file);
    return file;
  } catch (err) {
    const reason = err instanceof RenderError ? err.reason : 'unexpected';
    deps.log.warn({ paperId: paper.id, format, reason }, 'Pandoc export failed; used the built-in exporter');
    return builtin();
  }
}
