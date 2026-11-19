import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { generateDocx, provenanceProperties, STUDY_DRAFT_METADATA } from '../docx.service.js';

// Invented text for the test.
const provenance = { paperId: 'paper-77', generatedAt: '2026-11-19T12:00:00.000Z', toolName: 'ResearchPadi', toolVersion: '1.0' };
const VISIBLE_NOTICE = /STUDY DRAFT|WRITTEN BY AI|researched and written by artificial intelligence|About this study draft|not for submission|Draft ID|EU AI Act/;
const decode = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const xmlText = (xml: string) => decode(xml.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

test('the built-in Word file opens with the title and shows no AI notice; the file details still say it is AI-generated', async () => {
  const docx = await generateDocx('Invented Queues at an Invented Market', 'CHAPTER ONE\nInvented body text.', provenance);
  const zip = await JSZip.loadAsync(docx);
  const names = Object.keys(zip.files);

  const text = xmlText(await zip.file('word/document.xml')!.async('string'));
  assert.ok(text.startsWith('Invented Queues at an Invented Market'), 'the title comes first');
  assert.match(text, /Invented body text\./);
  assert.doesNotMatch(text, VISIBLE_NOTICE);

  for (const name of names.filter((n) => /^word\/header\d*\.xml$/.test(n))) {
    const header = xmlText(await zip.file(name)!.async('string'));
    assert.doesNotMatch(header, /AI-generated|study draft/i, name);
  }

  const core = await zip.file('docProps/core.xml')!.async('string');
  assert.ok(core.includes(STUDY_DRAFT_METADATA.subject));
  const custom = decode(await zip.file('docProps/custom.xml')!.async('string'));
  for (const { value } of provenanceProperties(provenance)) assert.ok(custom.includes(value), value);
});
