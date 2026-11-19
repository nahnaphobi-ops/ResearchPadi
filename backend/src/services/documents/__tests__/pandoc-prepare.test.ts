import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportMarkdown } from '../pandoc/markdown.js';
import { docxDocument, typstDocument, stripImages, type PandocDoc } from '../pandoc/ast.js';

// All text below is invented for the tests.

test('the abstract and the reference list become unnumbered headings', () => {
  const md = exportMarkdown([
    'This study looked at invented market queues.',
    'Keywords: queues, markets, testing',
    '',
    '# CHAPTER ONE: INTRODUCTION',
    '',
    'Body text.',
    '',
    'References',
    '',
    'Tester, A. (2020). An invented work. Test Journal, 1(1), 1-2.',
  ].join('\n'));
  assert.match(md, /^# Abstract \{\.unnumbered\}\n\nThis study looked/);
  assert.match(md, /\n\n\*Keywords:\* queues, markets, testing\n/);
  assert.match(md, /\n# References \{\.unnumbered\}\n/);
  assert.match(md, /# CHAPTER ONE: INTRODUCTION/);
});

test('a written Abstract line is used, not doubled', () => {
  const md = exportMarkdown('ABSTRACT\n\nAn invented abstract.\n\n# CHAPTER ONE\n\nText.');
  assert.equal(md.match(/# Abstract/g)?.length, 1);
  assert.match(md, /^# Abstract \{\.unnumbered\}\n\nAn invented abstract\./);
});

test('text that starts with a heading gets no abstract heading', () => {
  const md = exportMarkdown('# CHAPTER ONE\n\nText.\r\n\r\nREFERENCES\n\nA ref.');
  assert.doesNotMatch(md, /Abstract/);
  assert.doesNotMatch(md, /\r/);
  assert.match(md, /# References \{\.unnumbered\}/);
});

test('a figure placeholder stays on its own line', () => {
  const md = exportMarkdown('# A\n\nFigure: Queue length by hour\n[Diagram to be added: a bar chart]');
  assert.match(md, /Figure: Queue length by hour\n\n\[Diagram to be added: a bar chart\]/);
});

test('a word that only contains "references" is left alone', () => {
  const md = exportMarkdown('# A\n\nThe references below are invented.');
  assert.doesNotMatch(md, /# References/);
});

const str = (c: string) => ({ t: 'Str', c });
const para = (...c: unknown[]) => ({ t: 'Para', c });
const doc = (blocks: unknown[], meta: Record<string, unknown> = {}): PandocDoc => ({ 'pandoc-api-version': [1, 23, 1], meta, blocks });

test('images become their alt text, however deeply nested', () => {
  const image = (alt: string, src: string) => ({ t: 'Image', c: [['', [], []], [str(alt)], [src, '']] });
  const input = doc([
    para(str('See'), image('a chart', 'https://example.com/x.png')),
    { t: 'BulletList', c: [[para(image('local', 'C:/Windows/win.ini'))]] },
  ]);
  const out = JSON.stringify(stripImages(input));
  assert.doesNotMatch(out, /"Image"|example\.com|win\.ini/);
  assert.match(out, /a chart/);
  assert.match(out, /local/);
});

const provenance = { paperId: 'test-123', generatedAt: '2026-11-19T00:00:00.000Z' };

/** The words in a piece of Pandoc JSON, joined by single spaces. */
function textOf(value: unknown): string {
  const words: string[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      const node = v as { t?: string; c?: unknown };
      if (node.t === 'Str' && typeof node.c === 'string') words.push(node.c);
      else Object.values(v).forEach(walk);
    }
  };
  walk(value);
  return words.join(' ');
}

test('the Word document gets only our metadata, as plain strings', () => {
  const input = doc([para(str('Body'))], { title: { t: 'MetaInlines', c: [str('From the paper')] }, 'header-includes': { t: 'MetaString', c: 'x' } });
  const out = docxDocument(input, { title: 'Invented topic', provenance });
  assert.equal(out.meta['header-includes'], undefined);
  assert.deepEqual(out.meta.title, { t: 'MetaString', c: 'Invented topic' });
  assert.deepEqual(out.meta['ai.generated'], { t: 'MetaString', c: 'true' });
  assert.deepEqual(out.meta['ai.paperId'], { t: 'MetaString', c: 'test-123' });
  assert.equal((out.meta.keywords as { t: string }).t, 'MetaList');
});

test('the Word notice box is the abstract block (under the title, above the contents); the closing statement ends the body', () => {
  const out = docxDocument(doc([para(str('Body'))]), { title: 'Invented topic', provenance });
  assert.deepEqual(out.meta['abstract-title'], { t: 'MetaString', c: 'STUDY DRAFT · WRITTEN BY AI' });
  const notice = out.meta.abstract as { t: string; c: unknown[] };
  assert.equal(notice.t, 'MetaBlocks');
  assert.match(textOf(notice.c), /researched and written by artificial intelligence/);
  assert.match(textOf(notice.c), /Draft ID test-123/);
  assert.equal(textOf(out.blocks[0]), 'Body', 'the body starts with the paper');
  const closingHeader = out.blocks.find((b) => (b as { t: string }).t === 'Header' && textOf(b) === 'About this study draft') as { c: [number, [string, string[]]] };
  assert.ok(closingHeader);
  assert.ok(closingHeader.c[1][1].includes('unlisted'));
  assert.match(textOf(out.blocks.at(-1)), /Marked as AI-generated under EU AI Act Article 50/);
});

test('reference entries are wrapped in the Bibliography style', () => {
  const header = (level: number, id: string, text: string) => ({ t: 'Header', c: [level, [id, ['unnumbered'], []], [str(text)]] });
  const out = docxDocument(doc([
    header(1, 'chapter-one', 'CHAPTER ONE'), para(str('Body')),
    header(1, 'references', 'References'), para(str('Ref one')), para(str('Ref two')),
  ]), { title: 'T', provenance });
  const i = out.blocks.findIndex((b) => JSON.stringify(b).includes('"references"'));
  const wrapped = out.blocks[i + 1] as { t: string; c: [[string, string[], [string, string][]], unknown[]] };
  assert.equal(wrapped.t, 'Div');
  assert.deepEqual(wrapped.c[0][2], [['custom-style', 'Bibliography']]);
  assert.equal(wrapped.c[1].length, 2);
  assert.doesNotMatch(JSON.stringify(out.blocks.slice(0, i)), /Bibliography/);
});

test('the Typst document carries the label text as metadata for the template', () => {
  const out = typstDocument(doc([para(str('Body'))], { abstract: { t: 'MetaString', c: 'x' } }), { title: 'Invented topic', provenance });
  assert.equal(out.meta.abstract, undefined);
  assert.deepEqual(out.meta.title, { t: 'MetaString', c: 'Invented topic' });
  for (const key of ['notice', 'draft-id', 'marked-line', 'header-text']) {
    assert.equal((out.meta[key] as { t: string }).t, 'MetaString', key);
  }
  assert.equal(out.blocks.length, 1, 'the template adds the labels, not the body');
});
