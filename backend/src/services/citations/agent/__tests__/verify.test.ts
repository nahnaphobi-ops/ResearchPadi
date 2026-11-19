import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cacheKeyOf, compareRecords, decideStatus, isUsable } from '../verify.js';
import type { ScholarlyRecord } from '../record.js';

// Shapes as Crossref and OpenAlex returned them for 10.1186/1475-2875-13-123.
const crossref: ScholarlyRecord = {
  origin: 'crossref',
  doi: '10.1186/1475-2875-13-123',
  title: 'Impact of malaria related messages on insecticide-treated net (ITN) use for malaria prevention in Ghana',
  authors: [{ family: 'Owusu Adjah', given: 'Ebenezer S' }, { family: 'Panayiotou', given: 'Andrie G' }],
  year: 2014,
  containerTitle: 'Malaria Journal',
  type: 'article-journal',
};
const openalex: ScholarlyRecord = {
  ...crossref,
  origin: 'openalex',
  title: 'Impact of malaria related messages on insecticide-treated net (ITN) use for malaria prevention in Ghana',
  authors: [{ family: 'Adjah', given: 'Ebenezer S. Owusu' }, { family: 'Panayiotou', given: 'Andrie G.' }],
};

test('the cache key is the lowercase DOI, or the normalised title and year without one', () => {
  assert.equal(cacheKeyOf({ doi: '10.1186/ABC-1', title: 'x', year: 2020 }), 'doi:10.1186/abc-1');
  assert.equal(
    cacheKeyOf({ title: '  Maternal Health: Outcomes in   Kumasi! ', year: 2019 }),
    'title:maternal health outcomes in kumasi|2019',
  );
  assert.equal(cacheKeyOf({ title: 'No year', year: null }), 'title:no year|');
});

test('two databases describing the same work agree, even when they split a two-word surname differently', () => {
  assert.deepEqual(compareRecords(crossref, openalex), []);
});

test('a year more than one apart is a mismatch', () => {
  assert.deepEqual(compareRecords(crossref, { ...openalex, year: 2011 }), ['year']);
  assert.deepEqual(compareRecords(crossref, { ...openalex, year: 2015 }), [], 'online-first vs print year');
});

test('a different title or first author is a mismatch', () => {
  assert.deepEqual(compareRecords(crossref, { ...openalex, title: 'Bed net ownership in northern Nigeria' }), ['title']);
  assert.deepEqual(compareRecords(crossref, { ...openalex, authors: [{ family: 'Boateng', given: 'Kwame' }] }), ['authors']);
});

test('a DOI that doi.org cannot find is rejected whatever the databases say', () => {
  const d = decideStatus({ record: crossref, doiResolves: false, crossCheck: openalex });
  assert.equal(d.status, 'rejected');
  assert.equal(d.reason, 'doi_not_found');
  assert.equal(isUsable(d.status), false);
});

test('a second database agreeing makes the record verified', () => {
  const d = decideStatus({ record: crossref, doiResolves: true, crossCheck: openalex });
  assert.equal(d.status, 'verified');
  assert.deepEqual(d.mismatchFields, []);
  assert.equal(isUsable(d.status), true);
});

test('found in one database only is usable, but labelled single_source', () => {
  const d = decideStatus({ record: crossref, doiResolves: true, crossCheck: null });
  assert.equal(d.status, 'single_source');
  assert.equal(isUsable(d.status), true);
});

test('databases that disagree make a mismatch, which is not used', () => {
  const d = decideStatus({ record: crossref, doiResolves: true, crossCheck: { ...openalex, year: 2009 } });
  assert.equal(d.status, 'mismatch');
  assert.deepEqual(d.mismatchFields, ['year']);
  assert.equal(isUsable(d.status), false);
});

test('a DOI that could not be checked (doi.org down) does not reject the record', () => {
  assert.equal(decideStatus({ record: crossref, doiResolves: null, crossCheck: openalex }).status, 'verified');
});

test('a record without a title or authors is rejected as incomplete', () => {
  assert.equal(decideStatus({ record: { ...crossref, title: ' ' }, doiResolves: true, crossCheck: null }).status, 'rejected');
  assert.equal(decideStatus({ record: { ...crossref, authors: [] }, doiResolves: true, crossCheck: null }).reason, 'incomplete');
});
