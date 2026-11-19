import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evidenceBrief, libraryToPaperSources, recheckAgainstLibrary } from '../library-bridge.js';
import type { LibraryItem } from '../../citations/agent/library.js';
import type { ClaimOutcome } from '../../citations/agent/agent.js';

const items: LibraryItem[] = [
  {
    key: 'mensah2021',
    record: {
      origin: 'crossref', doi: '10.1/a', title: 'Mobile money and saving in Kumasi markets',
      authors: [{ family: 'Mensah', given: 'Ama' }, { family: 'Owusu', given: 'Kofi' }], year: 2021,
      containerTitle: 'Journal of African Business', volume: '22', issue: '3', pages: '1-20', type: 'article-journal',
      abstract: 'Women traders used mobile money to save.',
    },
  },
  {
    key: 'ghanahealthser2019',
    record: { origin: 'rag', title: 'Annual report 2019', authors: [{ family: 'Ghana Health Service', given: '' }], year: 2019, type: 'report', publisher: 'Ghana Health Service' },
  },
];

test('library entries become the sources drafting may cite', () => {
  const [a, b] = libraryToPaperSources(items);
  assert.equal(a.authors, 'Mensah, Ama; Owusu, Kofi');
  assert.equal(a.author_surname, 'Mensah');
  assert.equal(a.venue, 'Journal of African Business');
  assert.equal(a.doi, '10.1/a');
  assert.equal(a.abstract, 'Women traders used mobile money to save.');
  assert.equal(b.authors, 'Ghana Health Service');
  assert.equal(b.type, 'report');
});

test('the evidence brief tells drafting what to do with every claim, by citation', () => {
  const claims: ClaimOutcome[] = [
    { id: 'c1', section: 'Chapter 2', status: 'supported', action: 'cite', keys: ['mensah2021'], rounds: 1 },
    { id: 'c2', section: 'Chapter 1', status: 'weak', action: 'soften', keys: ['ghanahealthser2019'], rounds: 3 },
    { id: 'c3', section: 'Chapter 2', status: 'unsupported', action: 'remove_or_flag', keys: [], rounds: 3 },
    { id: 'c4', section: 'Chapter 2', status: 'not_searched', action: 'remove_or_flag', keys: [], rounds: 0 },
  ];
  const texts = new Map([['c1', 'Traders save with mobile money.'], ['c2', 'Most clinics report stock-outs.'], ['c3', 'Susu is declining.'], ['c4', 'Banks are distant.']]);
  const brief = evidenceBrief(claims, texts, items);
  assert.match(brief, /c1 \(Chapter 2\) CITE \(Mensah & Owusu, 2021\): Traders save with mobile money\./);
  assert.match(brief, /c2 \(Chapter 1\) SOFTEN.*\(Ghana Health Service, 2019\)/);
  assert.match(brief, /c3 \(Chapter 2\) LEAVE OUT.*Susu is declining\./);
  assert.match(brief, /c4 .*LEAVE OUT/);
  assert.match(brief, /Cite only the sources listed/);
});

test('the re-check finds citations that are not in the library', () => {
  const sources = libraryToPaperSources(items);
  const text = 'Traders save (Mensah & Owusu, 2021). Clinics vary (Ghana Health Service, 2019). Susu is old (Boateng, 2015).';
  const r = recheckAgainstLibrary('paper-1', text, sources, [], new Date('2026-11-18T00:00:00Z'));
  assert.equal(r.total_citations, 2);
  assert.equal(r.verified, 2);
  assert.deepEqual(r.orphan_in_text, ['boateng 2015']);
  assert.ok(r.results.every((x) => x.matched_source === 'library' && x.match_status === 'verified'));
  assert.equal(r.unverified, 0);
  assert.equal(r.policy.unverified_ratio, 1 / 3);
  assert.equal(r.policy.action, 'manual_review');
});

test('a paper citing only its library is delivered without review', () => {
  const sources = libraryToPaperSources(items);
  const r = recheckAgainstLibrary('paper-1', 'Traders save (Mensah & Owusu, 2021).', sources, [], new Date());
  assert.deepEqual(r.orphan_in_text, []);
  assert.deepEqual(r.unused_references, ['Annual report 2019']);
  assert.equal(r.policy.action, 'deliver');
});
