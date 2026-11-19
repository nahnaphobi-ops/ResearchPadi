import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { PDFParse } from 'pdf-parse';
import { pandocConfig, PANDOC_INPUT_FORMAT, renderWithPandoc, type PandocConfig } from '../pandoc/render.js';
import { createFileCache, exportStudyDraft } from '../export.service.js';
import { RenderError, type RunTool } from '../pandoc/run.js';
import { STUDY_DRAFT_METADATA, provenanceProperties } from '../docx.service.js';

// A small real PDF, standing in for what Typst writes.
const tiny = await PDFDocument.create();
tiny.addPage();
tiny.setTitle('Invented title');
const TINY_PDF = Buffer.from(await tiny.save());

async function pdfInfo(pdf: Buffer): Promise<Record<string, any>> {
  const parser = new PDFParse({ data: new Uint8Array(pdf) });
  try {
    return ((await parser.getInfo()) as unknown as { info: Record<string, any> }).info;
  } finally {
    await parser.destroy();
  }
}

// Fake Pandoc and Typst: every call is recorded. All text is invented.
const AST = JSON.stringify({ 'pandoc-api-version': [1, 23, 1], meta: {}, blocks: [{ t: 'Para', c: [{ t: 'Str', c: 'Body' }] }] });
const config: PandocConfig = {
  enabled: true, pandocPath: 'pandoc-fake', typstPath: 'typst-fake', timeoutMs: 5000, maxInputChars: 10_000, maxOutputBytes: 1_000_000,
};
const provenance = { paperId: 'test-123', generatedAt: '2026-11-19T00:00:00.000Z' };
const input = { title: 'Invented topic', text: 'An invented abstract.\n\n# CHAPTER ONE\n\nInvented body.', provenance };

interface Call { command: string; args: string[]; input: string }
function fakeRun(over: Partial<{ typst: (args: string[]) => void; json: string }> = {}) {
  const calls: Call[] = [];
  const run: RunTool = async (command, args, opts) => {
    calls.push({ command, args, input: String(opts.input ?? '') });
    if (command === 'typst-fake') {
      if (over.typst) over.typst(args);
      else writeFileSync(args[args.length - 1], TINY_PDF);
      return Buffer.alloc(0);
    }
    const to = args[args.indexOf('-t') + 1];
    if (to === 'json') return Buffer.from(over.json ?? AST);
    if (to === 'docx') return Buffer.from('PK fake docx');
    if (to === 'typst') return Buffer.from('= invented typst source');
    throw new Error(`unexpected call ${args.join(' ')}`);
  };
  return { run, calls };
}

const FORBIDDEN = ['--filter', '-F', '--lua-filter', '-L', '--citeproc', '-C', '--shell-escape', '--extract-media', '--resource-path'];

test('reading the paper: no raw passthrough, no citations, no metadata block, sandboxed', async () => {
  const { run, calls } = fakeRun();
  await renderWithPandoc('docx', input, { config, run });
  assert.equal(PANDOC_INPUT_FORMAT, 'markdown-raw_tex-raw_html-raw_attribute-citations-yaml_metadata_block-pandoc_title_block-implicit_figures');
  const read = calls[0];
  assert.deepEqual(read.args, ['-f', PANDOC_INPUT_FORMAT, '-t', 'json', '--sandbox']);
  assert.match(read.input, /^# Abstract \{\.unnumbered\}/);
  for (const call of calls) for (const flag of FORBIDDEN) assert.ok(!call.args.includes(flag), `${flag} in ${call.args.join(' ')}`);
});

test('Word: sandboxed, with the reference document and a table of contents', async () => {
  const { run, calls } = fakeRun();
  const out = await renderWithPandoc('docx', input, { config, run });
  assert.equal(out.toString(), 'PK fake docx');
  const write = calls[1];
  assert.equal(write.command, 'pandoc-fake');
  assert.ok(write.args.includes('--sandbox'));
  assert.ok(write.args.includes('--toc'));
  assert.deepEqual(write.args.slice(0, 4), ['-f', 'json', '-t', 'docx']);
  const ref = write.args[write.args.indexOf('--reference-doc') + 1];
  assert.match(ref, /assets[\\/]reference\.docx$/);
  assert.ok(existsSync(ref), 'the reference document ships with the code');
  assert.deepEqual(write.args.slice(-2), ['-o', '-']);
  assert.equal(JSON.parse(write.input).meta['abstract-title'].c, 'STUDY DRAFT · WRITTEN BY AI');
});

test('PDF: Pandoc writes Typst with our template, then Typst compiles inside an empty folder that is removed', async () => {
  let compiledIn = '';
  const { run, calls } = fakeRun({
    typst: (args) => {
      compiledIn = args[args.indexOf('--root') + 1];
      writeFileSync(args[args.length - 1], TINY_PDF);
    },
  });
  const out = await renderWithPandoc('pdf', input, { config, run });
  assert.equal(out.subarray(0, 4).toString('latin1'), '%PDF');
  const write = calls[1];
  assert.deepEqual(write.args.slice(0, 4), ['-f', 'json', '-t', 'typst']);
  assert.ok(write.args.includes('--sandbox') && write.args.includes('-s') && write.args.includes('--toc'));
  assert.match(write.args[write.args.indexOf('--template') + 1], /assets[\\/]paper\.typ$/);
  const typst = calls[2];
  assert.equal(typst.command, 'typst-fake');
  assert.equal(typst.args[0], 'compile');
  assert.ok(typst.args[2].startsWith(compiledIn) && typst.args[3].startsWith(compiledIn), 'the files are inside the root');
  assert.ok(!existsSync(compiledIn), 'the folder is removed');
});

test('the PDF gets the same machine-readable AI labels as the built-in PDF', async () => {
  const { run } = fakeRun();
  const info = await pdfInfo(await renderWithPandoc('pdf', input, { config, run }));
  assert.equal(info.Title, 'Invented title', 'what Typst wrote is kept');
  assert.equal(info.Subject, STUDY_DRAFT_METADATA.subject);
  assert.equal(info.Custom.description, STUDY_DRAFT_METADATA.description);
  for (const { name, value } of provenanceProperties(provenance)) assert.equal(info.Custom[name], value, name);
});

test('a PDF that cannot be read is refused', async () => {
  const { run } = fakeRun({ typst: (args) => writeFileSync(args[args.length - 1], '%PDF-1.7 not really a PDF') });
  await assert.rejects(renderWithPandoc('pdf', input, { config, run }), (err: unknown) => err instanceof RenderError && err.reason === 'bad_output');
});

test('the folder is removed when Typst fails too', async () => {
  let compiledIn = '';
  const { run } = fakeRun({
    typst: (args) => {
      compiledIn = args[args.indexOf('--root') + 1];
      throw new RenderError('exit');
    },
  });
  await assert.rejects(renderWithPandoc('pdf', input, { config, run }), (err: unknown) => err instanceof RenderError && err.reason === 'exit');
  assert.ok(compiledIn && !existsSync(compiledIn));
});

test('a paper over the size limit is refused before anything runs', async () => {
  const { run, calls } = fakeRun();
  await assert.rejects(
    renderWithPandoc('docx', { ...input, text: 'x'.repeat(10_001) }, { config, run }),
    (err: unknown) => err instanceof RenderError && err.reason === 'input_too_large',
  );
  assert.equal(calls.length, 0);
});

test('output that is not a Pandoc document is refused', async () => {
  const { run } = fakeRun({ json: 'not json' });
  await assert.rejects(renderWithPandoc('docx', input, { config, run }), (err: unknown) => err instanceof RenderError && err.reason === 'bad_output');
});

test('renders run one at a time', async () => {
  let active = 0;
  let most = 0;
  const { run: inner } = fakeRun();
  const run: RunTool = async (command, args, opts) => {
    active++;
    most = Math.max(most, active);
    await new Promise((r) => setTimeout(r, 20));
    try {
      return await inner(command, args, opts);
    } finally {
      active--;
    }
  };
  await Promise.all([renderWithPandoc('docx', input, { config, run }), renderWithPandoc('pdf', input, { config, run }), renderWithPandoc('docx', input, { config, run })]);
  assert.equal(most, 1);
});

test('config: off unless PANDOC_RENDER_ENABLED is true; limits fall back to defaults', () => {
  assert.equal(pandocConfig({}).enabled, false);
  assert.equal(pandocConfig({ PANDOC_RENDER_ENABLED: 'yes' }).enabled, false);
  const on = pandocConfig({ PANDOC_RENDER_ENABLED: 'true', PANDOC_PATH: '/opt/pandoc', TYPST_PATH: '/opt/typst', PANDOC_TIMEOUT_MS: 'abc' });
  assert.equal(on.enabled, true);
  assert.equal(on.pandocPath, '/opt/pandoc');
  assert.equal(on.typstPath, '/opt/typst');
  assert.equal(on.timeoutMs, pandocConfig({}).timeoutMs);
  assert.equal(pandocConfig({}).pandocPath, 'pandoc');
});

// ---- the download: Pandoc for v2 papers, the built-in exporter otherwise ----

const paper = (over: Record<string, unknown> = {}) => ({
  id: 'test-123', topic: 'Invented topic', final_content: 'INVENTED PAPER TEXT', pipeline_version: 'v2', ...over,
});
function exportDeps(over: Partial<{ enabled: boolean; render: () => Promise<Buffer> }> = {}) {
  const used: string[] = [];
  const logs: unknown[] = [];
  return {
    used,
    logs,
    deps: {
      config: { ...config, enabled: over.enabled ?? true },
      render: async () => { used.push('pandoc'); return over.render ? over.render() : Buffer.from('pandoc file'); },
      builtinDocx: async () => { used.push('builtin-docx'); return Buffer.from('builtin docx'); },
      builtinPdf: async () => { used.push('builtin-pdf'); return Buffer.from('builtin pdf'); },
      log: { info: (...a: unknown[]) => logs.push(a), warn: (...a: unknown[]) => logs.push(a) },
    },
  };
}

test('a v2 paper is exported with Pandoc when it is turned on', async () => {
  const { deps, used } = exportDeps();
  const out = await exportStudyDraft(paper(), 'docx', provenance, deps);
  assert.equal(out.toString(), 'pandoc file');
  assert.deepEqual(used, ['pandoc']);
});

test('Pandoc off, or a v1 paper: the built-in exporter', async () => {
  const off = exportDeps({ enabled: false });
  await exportStudyDraft(paper(), 'pdf', provenance, off.deps);
  assert.deepEqual(off.used, ['builtin-pdf']);
  const v1 = exportDeps();
  await exportStudyDraft(paper({ pipeline_version: 'v1' }), 'docx', provenance, v1.deps);
  assert.deepEqual(v1.used, ['builtin-docx']);
});

test('a care study always uses the built-in exporter (it has no abstract or reference list layout)', async () => {
  const { deps, used } = exportDeps();
  await exportStudyDraft(paper({ document_type: 'care_study' }), 'docx', provenance, deps);
  assert.deepEqual(used, ['builtin-docx']);
});

test('a second download of the same text comes from the cache; changed text or another format renders again', async () => {
  const { deps, used } = exportDeps();
  const cached = { ...deps, cache: createFileCache(1_000_000) };
  await exportStudyDraft(paper(), 'docx', provenance, cached);
  const again = await exportStudyDraft(paper(), 'docx', provenance, cached);
  assert.equal(again.toString(), 'pandoc file');
  assert.deepEqual(used, ['pandoc']);
  await exportStudyDraft(paper(), 'pdf', provenance, cached);
  await exportStudyDraft(paper({ final_content: 'INVENTED EDITED TEXT' }), 'docx', provenance, cached);
  assert.deepEqual(used, ['pandoc', 'pandoc', 'pandoc']);
});

test('a fallback file is not cached, so the next download tries Pandoc again', async () => {
  let fail = true;
  const { deps, used } = exportDeps({ render: async () => { if (fail) throw new RenderError('timeout'); return Buffer.from('pandoc file'); } });
  const cached = { ...deps, cache: createFileCache(1_000_000) };
  await exportStudyDraft(paper(), 'docx', provenance, cached);
  fail = false;
  const second = await exportStudyDraft(paper(), 'docx', provenance, cached);
  assert.equal(second.toString(), 'pandoc file');
  assert.deepEqual(used, ['pandoc', 'builtin-docx', 'pandoc']);
});

test('the cache keeps under its size limit by dropping the oldest file', () => {
  const cache = createFileCache(10);
  cache.set('a', Buffer.from('12345'));
  cache.set('b', Buffer.from('12345'));
  assert.ok(cache.get('a'));
  cache.set('c', Buffer.from('12345'));
  assert.equal(cache.get('b'), undefined, 'b was used least recently');
  assert.ok(cache.get('a') && cache.get('c'));
  cache.set('big', Buffer.from('x'.repeat(11)));
  assert.equal(cache.get('big'), undefined, 'a file over the whole limit is not kept');
});

test('if Pandoc fails the student still gets a file, and the log has no paper text', async () => {
  const { deps, used, logs } = exportDeps({ render: async () => { throw new RenderError('timeout'); } });
  const out = await exportStudyDraft(paper(), 'pdf', provenance, deps);
  assert.equal(out.toString(), 'builtin pdf');
  assert.deepEqual(used, ['pandoc', 'builtin-pdf']);
  const logged = JSON.stringify(logs);
  assert.match(logged, /timeout/);
  assert.doesNotMatch(logged, /INVENTED PAPER TEXT|Invented topic/);
});
