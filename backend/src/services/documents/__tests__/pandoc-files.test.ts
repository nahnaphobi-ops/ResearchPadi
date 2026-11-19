import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { PDFParse } from 'pdf-parse';
import { STUDY_DRAFT_HEADER, STUDY_DRAFT_METADATA, provenanceProperties } from '../docx.service.js';
import { REFERENCE_DOCX, TYPST_TEMPLATE, pandocConfig, renderWithPandoc } from '../pandoc/render.js';
import { extractPdf } from '../../notebook/extract.service.js';

const decode = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
/** The text of a Word XML part, runs joined. */
const xmlText = (xml: string) => decode(xml.replace(/<[^>]+>/g, ''));
const flat = (s: string) => s.replace(/\s+/g, ' ');

// ---- the files that ship with the code ----

test('the Word reference document has the same page header line as the built-in exporters, and page numbers', async () => {
  const zip = await JSZip.loadAsync(readFileSync(REFERENCE_DOCX));
  const header = await zip.file('word/header1.xml')!.async('string');
  assert.equal(xmlText(header).trim(), STUDY_DRAFT_HEADER);
  const footer = await zip.file('word/footer1.xml')!.async('string');
  assert.match(footer, /PAGE/);
  // Pandoc writes the contents as an empty field; Word fills it (with page numbers) when it opens the file.
  const settings = await zip.file('word/settings.xml')!.async('string');
  assert.match(settings, /<w:updateFields w:val="true" \/>/);
});

test('the Typst template takes the label text from the metadata, never from the paper', () => {
  const template = readFileSync(TYPST_TEMPLATE, 'utf8');
  for (const key of ['$header-text$', '$notice$', '$draft-id$', '$marked-line$', '$title$', '$body$']) assert.ok(template.includes(key), key);
  assert.doesNotMatch(template, /#import|#include|read\(/, 'the template loads nothing');
});

// ---- real Pandoc and Typst: set PANDOC_PATH and TYPST_PATH to run these ----

const tools = Boolean(process.env.PANDOC_PATH && process.env.TYPST_PATH);
const skip = tools ? false : 'set PANDOC_PATH and TYPST_PATH to run the real render';
const config = { ...pandocConfig({ ...process.env, PANDOC_RENDER_ENABLED: 'true' }), timeoutMs: 120_000 };

// Invented text. Every hostile line must come out as plain text.
const PAPER = [
  'This invented study looked at queue lengths at an invented market. Twi words: ɛyɛ ɔdɔ Ɛ Ɔ.',
  'Keywords: queues, markets, testing',
  '',
  '# CHAPTER ONE: INTRODUCTION',
  '',
  '## 1.1 Background',
  '',
  'The invented arrival rate is $\\lambda = 4$ per minute, and $E = mc^2$.',
  '',
  '\\input{/etc/passwd} and \\write18{whoami}',
  '',
  '<script>alert(1)</script>',
  '',
  '`<w:p><w:r><w:t>INJECTED</w:t></w:r></w:p>`{=openxml}',
  '',
  '![a chart](https://example.com/x.png)',
  '',
  'As @tester2020 said [@tester2020].',
  '',
  '#read("paper.typ") and #import "@preview/x:0.1.0"',
  '',
  'Figure: Queue length by hour',
  '[Diagram to be added: a bar chart]',
  '',
  '# CHAPTER TWO: METHOD',
  '',
  '| Hour | Queue |',
  '|------|-------|',
  '| 9    | 4     |',
  '',
  'References',
  '',
  'Tester, A. (2020). An invented work. Test Journal, 1(1), 1-2.',
].join('\n');
const input = {
  title: 'Invented queues #read("paper.typ") $x$',
  text: PAPER,
  provenance: { paperId: 'test-real-1', generatedAt: '2026-11-19T00:00:00.000Z', toolName: 'ResearchPadi', toolVersion: '1.0' },
};

test('real Word file: labels, contents, headings, equations, references; the hostile lines stay text', { skip }, async (t) => {
  const started = Date.now();
  const docx = await renderWithPandoc('docx', input, { config });
  t.diagnostic(`Word render: ${Date.now() - started} ms, ${docx.length} bytes`);
  const zip = await JSZip.loadAsync(docx);
  const names = Object.keys(zip.files);
  const document = await zip.file('word/document.xml')!.async('string');
  const text = xmlText(document);

  assert.match(text, /STUDY DRAFT · WRITTEN BY AI/);
  assert.match(text, /researched and written by artificial intelligence/);
  assert.match(text, /Draft ID test-real-1/);
  assert.match(text, /About this study draft/);
  assert.match(document, /TOC \\o/, 'a table of contents field');
  const settings = await zip.file('word/settings.xml')!.async('string');
  assert.match(settings, /<w:updateFields w:val="true" \/>/, 'Word fills the contents on opening');
  assert.match(document, /w:val="Heading1"/);
  assert.match(document, /<m:oMath/, 'equations are Word equations');
  assert.match(document, /w:val="Bibliography"/);
  assert.match(document, /<w:tbl>/);
  assert.match(text, /ɛyɛ ɔdɔ Ɛ Ɔ/);

  assert.ok(text.includes('\\input{/etc/passwd}'));
  assert.ok(text.includes('<script>alert(1)</script>'));
  assert.ok(text.includes('INJECTED') && !document.includes('<w:t>INJECTED</w:t>'), 'raw Word XML stays text');
  assert.ok(text.includes('@tester2020'));
  assert.ok(text.includes('a chart'));
  assert.doesNotMatch(document, /<w:drawing|a:blip/);
  assert.ok(!names.some((n) => n.startsWith('word/media/')));
  const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
  assert.doesNotMatch(rels, /example\.com/);

  const headers = await Promise.all(names.filter((n) => /^word\/header\d*\.xml$/.test(n)).map((n) => zip.file(n)!.async('string')));
  assert.ok(headers.some((h) => xmlText(h).includes(STUDY_DRAFT_HEADER)), 'the page header line');
  const footers = await Promise.all(names.filter((n) => /^word\/footer\d*\.xml$/.test(n)).map((n) => zip.file(n)!.async('string')));
  assert.ok(footers.some((f) => /PAGE/.test(f)), 'page numbers');
  const custom = await zip.file('docProps/custom.xml')!.async('string');
  assert.match(custom, /test-real-1/);
  const core = await zip.file('docProps/core.xml')!.async('string');
  assert.ok(xmlText(core).includes(input.title));
});

test('real PDF: labels, contents and headings; the hostile lines stay text and no file is read', { skip }, async (t) => {
  const started = Date.now();
  const pdf = await renderWithPandoc('pdf', input, { config });
  t.diagnostic(`PDF render: ${Date.now() - started} ms, ${pdf.length} bytes`);
  assert.equal(pdf.subarray(0, 4).toString('latin1'), '%PDF');
  const text = flat(await extractPdf(pdf));

  assert.match(text, /STUDY DRAFT · WRITTEN BY AI/);
  assert.match(text, /researched and written by artificial intelligence/);
  assert.match(text, /Draft ID test-real-1/);
  assert.ok(text.includes(STUDY_DRAFT_HEADER), 'the page header line');
  assert.match(text, /Contents/);
  assert.match(text, /CHAPTER ONE: INTRODUCTION/);
  assert.match(text, /About this study draft/);
  assert.match(text, /Marked as AI-generated under EU AI Act Article 50/);
  assert.match(text, /ɛyɛ ɔdɔ Ɛ Ɔ/);

  assert.ok(text.includes('\\input{/etc/passwd}'));
  assert.ok(text.includes('<script>alert(1)</script>'));
  assert.ok(text.includes('@tester2020'));
  assert.ok(text.includes('#read'), 'Typst code in the paper is printed, not run');
  assert.ok(text.includes('a chart'));
  assert.doesNotMatch(text, /#let amber|pandoc-api-version|#set page/, 'no file was read into the PDF');

  const parser = new PDFParse({ data: new Uint8Array(pdf) });
  const { info } = (await parser.getInfo()) as unknown as { info: Record<string, any> };
  await parser.destroy();
  assert.equal(info.Title, input.title);
  assert.match(info.Creator, /^Typst/, 'the file still says what made it');
  assert.equal(info.Subject, STUDY_DRAFT_METADATA.subject);
  for (const { name, value } of provenanceProperties(input.provenance)) assert.equal(info.Custom[name], value, name);
});
