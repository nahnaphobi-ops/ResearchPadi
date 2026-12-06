import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assignKeys, keyBase, toBibtex, toCsl } from '../library.js';
import type { ScholarlyRecord } from '../record.js';

const rec = (over: Partial<ScholarlyRecord> = {}): ScholarlyRecord => ({
  origin: 'crossref',
  doi: '10.1186/1475-2875-13-123',
  title: 'Impact of malaria related messages on insecticide-treated net (ITN) use for malaria prevention in Ghana',
  authors: [{ family: 'Owusu Adjah', given: 'Ebenezer S' }, { family: 'Panayiotou', given: 'Andrie G' }],
  year: 2014,
  containerTitle: 'Malaria Journal',
  volume: '13', issue: '1', pages: '123', publisher: 'Springer',
  type: 'article-journal',
  url: 'https://doi.org/10.1186/1475-2875-13-123',
  ...over,
});

test('a key is the first author\'s family name and the year, in plain lowercase letters', () => {
  assert.equal(keyBase(rec()), 'owusuadjah2014');
  assert.equal(keyBase(rec({ authors: [{ family: 'Ɔfori-Atta', given: 'Ama' }], year: 2021 })), 'oforiatta2021');
  assert.equal(keyBase(rec({ authors: [{ family: 'Ásamoah', given: 'K' }], year: null })), 'asamoahnd');
  assert.equal(keyBase(rec({ authors: [], publisher: 'Ghana Health Service', year: 2019 })), 'ghanahealthser2019');
  assert.match(keyBase(rec({ authors: [{ family: '王', given: '' }] })), /^[a-z0-9]{1,64}$/);
});

test('works that would share a key get a, b, c; keys already in the library are kept', () => {
  const keys = assignKeys([rec(), rec({ doi: '10.1/b' }), rec({ doi: '10.1/c' })], new Set(['owusuadjah2014']));
  assert.deepEqual(keys, ['owusuadjah2014a', 'owusuadjah2014b', 'owusuadjah2014c']);
  assert.deepEqual(assignKeys([rec(), rec({ doi: '10.1/b' })]), ['owusuadjah2014', 'owusuadjah2014a']);
});

test('CSL JSON carries what citeproc needs, and organisations are literal names', () => {
  const csl = toCsl(rec({ authors: [{ family: 'Owusu Adjah', given: 'Ebenezer S' }, { family: 'Ghana Health Service', given: '' }] }), 'owusuadjah2014');
  assert.equal(csl.id, 'owusuadjah2014');
  assert.equal(csl.type, 'article-journal');
  assert.deepEqual(csl.author, [{ family: 'Owusu Adjah', given: 'Ebenezer S' }, { literal: 'Ghana Health Service' }]);
  assert.deepEqual(csl.issued, { 'date-parts': [[2014]] });
  assert.equal(csl['container-title'], 'Malaria Journal');
  assert.equal(csl.page, '123');
  assert.equal(csl.DOI, '10.1186/1475-2875-13-123');
  assert.equal('abstract' in csl, false, 'the abstract stays out of the export');
});

test('CSL JSON has no date when the year is unknown', () => {
  assert.equal('issued' in toCsl(rec({ year: null }), 'k'), false);
});

test('BibTeX escapes the characters that would break the file', () => {
  const bib = toBibtex([{ key: 'owusuadjah2014', record: rec({ title: 'Costs & 100% {coverage} of ITN_use #1', containerTitle: 'Malaria Journal' }) }]);
  assert.match(bib, /^@article\{owusuadjah2014,$/m);
  assert.match(bib, /author = \{Owusu Adjah, Ebenezer S and Panayiotou, Andrie G\}/);
  assert.match(bib, /title = \{\{Costs \\& 100\\% \\\{coverage\\\} of ITN\\_use \\#1\}\}/);
  assert.match(bib, /journal = \{Malaria Journal\}/);
  assert.match(bib, /year = \{2014\}/);
  assert.match(bib, /doi = \{10\.1186\/1475-2875-13-123\}/);
});

test('a backslash is escaped once, not escaped again by the brace rule', async () => {
  const { bibEscape } = await import('../library.js');
  assert.equal(bibEscape('a\\b ~ ^'), 'a\\textbackslash{}b \\textasciitilde{} \\textasciicircum{}');
});

test('BibTeX keeps organisation authors whole and maps theses and chapters', () => {
  const bib = toBibtex([
    { key: 'ghs2019', record: rec({ authors: [{ family: 'Ghana Health Service', given: '' }], type: 'report', containerTitle: undefined }) },
    { key: 'mensah2020', record: rec({ type: 'thesis', publisher: 'University of Ghana' }) },
    { key: 'boateng2018', record: rec({ type: 'chapter', containerTitle: 'Nursing in Ghana' }) },
  ]);
  assert.match(bib, /@report\{ghs2019,/);
  assert.match(bib, /author = \{\{Ghana Health Service\}\}/);
  assert.match(bib, /@thesis\{mensah2020,/);
  assert.match(bib, /institution = \{University of Ghana\}/);
  assert.match(bib, /@incollection\{boateng2018,/);
  assert.match(bib, /booktitle = \{Nursing in Ghana\}/);
});
