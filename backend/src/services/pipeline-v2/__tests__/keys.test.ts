import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LibraryItem } from '../../citations/agent/library.js';
import {
  CITATION_NEEDED, checkCitations, citedKeys, findCitations, referenceListFor, renderStudentCopy, stripUnknownCitations,
} from '../keys.js';

const ama = { family: 'Mensah', given: 'Ama' };
const lib: LibraryItem[] = [
  { key: 'mensah2021', record: { origin: 'crossref', doi: '10.1/a', title: 'Mobile money and saving', authors: [ama], year: 2021, type: 'article-journal', containerTitle: 'Journal of African Business', volume: '22', issue: '3', pages: '1-20' } },
  { key: 'mensah2021a', record: { origin: 'openalex', title: 'Credit unions in Ashanti', authors: [ama], year: 2021, type: 'article-journal', containerTitle: 'Ghana Journal of Development Studies' } },
  { key: 'mensah2021b', record: { origin: 'openalex', title: 'Rural banks', authors: [{ family: 'Mensah', given: 'Kwame' }], year: 2021, type: 'article-journal', containerTitle: 'African Finance' } },
  { key: 'owusu2019', record: { origin: 'crossref', doi: '10.1/b', title: 'Susu collectors', authors: [{ family: 'Owusu', given: 'Kofi' }, { family: 'Adjei', given: 'Yaw' }], year: 2019, type: 'article-journal', containerTitle: 'African Review' } },
  { key: 'boateng2020', record: { origin: 'rag', title: 'Market women and savings', authors: [{ family: 'Boateng', given: 'Efua' }, { family: 'Asante', given: 'Akua' }, { family: 'Darko', given: 'Kojo' }], year: 2020, type: 'thesis', publisher: 'University of Ghana' } },
  { key: 'ghanahealthser2019', record: { origin: 'rag', title: 'Annual report 2019', authors: [{ family: 'Ghana Health Service', given: '' }], year: 2019, type: 'report', publisher: 'Ghana Health Service' } },
];
const allowed = new Set(lib.map((i) => i.key));

test('finds bracketed and narrative citations, with prefixes, locators and suppressed authors', () => {
  const md = 'Traders save [see @mensah2021, p. 5; @owusu2019]. @boateng2020 found more [-@owusu2019].';
  const found = findCitations(md);
  assert.deepEqual(found.map((c) => c.items.map((i) => i.key)), [['mensah2021', 'owusu2019'], ['boateng2020'], ['owusu2019']]);
  assert.deepEqual(found.map((c) => c.kind), ['bracket', 'narrative', 'bracket']);
  assert.equal(found[0].items[0].prefix, 'see');
  assert.equal(found[0].items[0].locator, 'p. 5');
  assert.equal(found[2].items[0].suppressAuthor, true);
  assert.deepEqual(citedKeys(md), ['mensah2021', 'owusu2019', 'boateng2020']);
});

test('emails, escaped @, links and a key followed by a full stop are read correctly', () => {
  const md = 'Write to info@researchpadi.com or \\@handle. See [the report](https://x.org/@a). As @owusu2019.';
  assert.deepEqual(citedKeys(md), ['owusu2019']);
});

test('the key check lists unknown keys and author-year citations the drafter was told not to write', () => {
  const md = 'A [@mensah2021; @fake2020]. B @Ghost1999 says. C (Asante, 2018). D (Owusu et al., 2017; Mensah, 2015). E in 2021 (March) and (n = 200, 2023).';
  const check = checkCitations(md, allowed);
  assert.deepEqual(check.unknown, ['fake2020', 'Ghost1999']);
  assert.equal(check.authorYear, 3);
  assert.equal(check.ok, false);
  assert.equal(checkCitations('Fine [@mensah2021].', allowed).ok, true);
});

test('unknown keys are taken out; a citation left empty becomes a visible citation-needed mark', () => {
  const md = 'A [@mensah2021; @fake2020]. B [@fake2020]. C @ghost1999 says.';
  assert.equal(stripUnknownCitations(md, allowed), `A [@mensah2021]. B ${CITATION_NEEDED}. C ${CITATION_NEEDED} says.`);
});

test('the student copy cites in APA author-date form: a/b for the same author and year, initials for different people', () => {
  const md = [
    'One [@mensah2021]. Two [@mensah2021a, p. 5]. Three [see @owusu2019; @boateng2020].',
    '@owusu2019 argued it. Four [-@boateng2020]. Five [@ghanahealthser2019]. Six [@mensah2021b].',
  ].join('\n');
  const out = renderStudentCopy(md, lib);
  assert.equal(out, [
    'One (A. Mensah, 2021b). Two (A. Mensah, 2021a, p. 5). Three (see Owusu & Adjei, 2019; Boateng et al., 2020).',
    'Owusu and Adjei (2019) argued it. Four (2020). Five (Ghana Health Service, 2019). Six (K. Mensah, 2021).',
  ].join('\n'));
});

test('a/b letters are only added when both works are cited', () => {
  assert.equal(renderStudentCopy('One [@mensah2021].', lib), 'One (Mensah, 2021).');
});

test('figure placeholders become plain lines and maths stays as written', () => {
  const md = 'Text $x^2$.\n\n::: {#fig:framework .placeholder}\nCaption: Conceptual framework\nDescription: Savings lead to growth.\n:::\n';
  const out = renderStudentCopy(md, lib);
  assert.match(out, /Text \$x\^2\$\./);
  assert.match(out, /Figure: Conceptual framework\n\[Diagram to be added: Savings lead to growth\.\]/);
  assert.doesNotMatch(out, /:::/);
});

test('the reference list has exactly the cited works, with the same a/b years', () => {
  const refs = referenceListFor('A [@mensah2021]. B [@mensah2021a]. C @owusu2019.', lib);
  const lines = refs.split('\n\n');
  assert.equal(lines[0], 'References');
  assert.equal(lines.length, 4);
  assert.match(refs, /Mensah, A\. \(2021a\)\. Credit unions in Ashanti\./);
  assert.match(refs, /Mensah, A\. \(2021b\)\. Mobile money and saving\. Journal of African Business, 22\(3\), 1-20\. https:\/\/doi\.org\/10\.1\/a/);
  assert.doesNotMatch(refs, /Boateng/);
});
