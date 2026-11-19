import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromSourceRow, isFresh, paperSourceRows, toSourceRow } from '../store.js';
import type { CheckedRecord, LibraryEntry } from '../agent.js';

const checked: CheckedRecord & { cacheKey: string } = {
  cacheKey: 'doi:10.1186/1475-2875-13-123',
  record: {
    origin: 'crossref', doi: '10.1186/1475-2875-13-123', title: 'Impact of malaria related messages',
    authors: [{ family: 'Owusu Adjah', given: 'Ebenezer S' }], year: 2014, containerTitle: 'Malaria Journal',
    volume: '13', issue: '1', pages: '123', publisher: 'Springer', type: 'article-journal',
    url: 'https://doi.org/10.1186/1475-2875-13-123', abstract: 'Nets reduce malaria.',
  },
  decision: { status: 'verified', mismatchFields: [] },
  doiResolves: true,
  checkedSources: ['crossref', 'openalex'],
};

test('a checked record survives the trip to verified_sources and back', () => {
  const row = toSourceRow(checked);
  assert.ok(row);
  assert.equal(row.cache_key, 'doi:10.1186/1475-2875-13-123');
  assert.equal(row.metadata_status, 'verified');
  assert.equal(row.csl.id, 'doi:10.1186/1475-2875-13-123');
  assert.equal(row.csl.DOI, '10.1186/1475-2875-13-123');
  const back = fromSourceRow({ ...row, id: 'uuid-1', verified_at: '2026-11-18T00:00:00Z' });
  assert.deepEqual(back, { ...checked, sourceId: 'uuid-1', verifiedAt: '2026-11-18T00:00:00Z' });
});

test('rejected records are never cached, so a dead DOI is checked again next time', () => {
  assert.equal(toSourceRow({ ...checked, decision: { status: 'rejected', mismatchFields: [], reason: 'doi_not_found' } }), null);
});

test('a cached record is fresh inside the cache window only', () => {
  const now = Date.parse('2026-11-18T00:00:00Z');
  assert.equal(isFresh('2026-11-01T00:00:00Z', 30, now), true);
  assert.equal(isFresh('2026-10-01T00:00:00Z', 30, now), false);
});

test('library rows carry the key and support, and nothing else from the paper', () => {
  const entry: LibraryEntry = { ...checked, key: 'owusuadjah2014', fromCache: false, support: [{ claimId: 'c1', level: 'direct', evidence: 'abstract', model: 'claude-haiku-5-5' }] };
  const rows = paperSourceRows('paper-1', [entry], new Map([['doi:10.1186/1475-2875-13-123', 'uuid-1']]));
  assert.deepEqual(rows, [{
    paper_id: 'paper-1', source_id: 'uuid-1', library_key: 'owusuadjah2014',
    support: [{ claimId: 'c1', level: 'direct', evidence: 'abstract', model: 'claude-haiku-5-5' }],
  }]);
  assert.throws(() => paperSourceRows('paper-1', [entry], new Map()), /not saved/);
});
