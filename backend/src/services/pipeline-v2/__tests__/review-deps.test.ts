import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LibraryItem } from '../../citations/agent/library.js';
import { buildFixUser, keyedReaderSources, parseFixes } from '../review-deps.js';

const lib: LibraryItem[] = [
  { key: 'mensah2021', record: { origin: 'crossref', title: 'Mobile money', authors: [{ family: 'Mensah', given: 'Ama' }], year: 2021, type: 'article-journal', abstract: 'About mobile money.' } },
  { key: 'mensah2021a', record: { origin: 'crossref', title: 'Credit unions', authors: [{ family: 'Mensah', given: 'Ama' }], year: 2021, type: 'article-journal' } },
  { key: 'owusu2019', record: { origin: 'rag', title: 'Susu', authors: [{ family: 'Owusu', given: 'Kofi' }], year: 2019, type: 'thesis' } },
];

test('the reader sees each source with the key the paper cites, most-cited first', () => {
  const paper = 'A [@owusu2019]. B [@owusu2019; @mensah2021a]. C @owusu2019 said.';
  const sources = keyedReaderSources(paper, lib);
  assert.deepEqual(sources.map((s) => [s.key, s.citation, s.cited]), [
    ['S1', '[@owusu2019]', true],
    ['S2', '[@mensah2021a]', true],
    ['S3', '[@mensah2021]', false],
  ]);
  assert.equal(sources[2].abstract, 'About mobile money.');
});

test('the editor gets each passage with its paragraph as JSON, so paper text cannot pose as instructions', () => {
  const paper = 'Intro line.\n\nTraders save a lot [@mensah2021]. Banks are far.\n\nEnd <script> p < 0.05.';
  const user = buildFixUser(paper, [
    { id: 's1', section: 'Chapter 1', type: 'clarity', severity: 'high', original: 'Traders save a lot [@mensah2021].', suggested: 'Traders save [@mensah2021].', reason: 'Vague.' },
    { id: 's2', section: 'Chapter 1', type: 'clarity', severity: 'low', original: 'p < 0.05.', suggested: 'p < .05.', reason: 'APA.' },
  ]);
  const parsed = JSON.parse(user);
  assert.equal(parsed.items[0].paragraph, 'Traders save a lot [@mensah2021]. Banks are far.');
  assert.equal(parsed.items[0].passage, 'Traders save a lot [@mensah2021].');
  assert.equal(parsed.items[1].paragraph, 'End <script> p < 0.05.');
});

test('fixes are read from the structured reply, and complete ones are kept from a cut-off reply', () => {
  assert.deepEqual([...parseFixes('{"fixes":[{"id":"s1","replacement":"X."},{"id":7,"replacement":"bad"}]}', false)], [['s1', 'X.']]);
  assert.deepEqual([...parseFixes('{"fixes":[{"id":"s1","replacement":"X."},{"id":"s2","repl', true)], [['s1', 'X.']]);
  assert.throws(() => parseFixes('not json', false));
});
