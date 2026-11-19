import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  crossrefByDoi, doiResolves, openAlexByDoi, searchCrossref, searchOpenAlexRecords, SourceUnavailableError,
  type ClientOptions,
} from '../sources.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Fake fetch answering from a function, recording every URL. */
function fake(answer: (url: URL) => Response | Promise<Response>) {
  const urls: URL[] = [];
  const fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    urls.push(url);
    return answer(url);
  }) as typeof globalThis.fetch;
  const opts: ClientOptions = { fetch, mailto: 'team@example.org', wait: async () => {} };
  return { urls, opts };
}

const crossrefItem = {
  DOI: '10.1186/1475-2875-13-123',
  title: ['Impact of malaria related messages on insecticide-treated net (ITN) use for malaria prevention in Ghana'],
  author: [{ given: 'Ebenezer S', family: 'Owusu Adjah' }, { name: 'Ghana Health Service' }],
  issued: { 'date-parts': [[2014, 3, 28]] },
  'container-title': ['Malaria Journal'],
  volume: '13', issue: '1', page: '123', publisher: 'Springer', type: 'journal-article',
  URL: 'https://doi.org/10.1186/1475-2875-13-123',
  abstract: '<jats:title>Background</jats:title><jats:p>Malaria &amp; bed nets in Ghana.</jats:p>',
};

test('Crossref search sends the documented parameters and maps each item', async () => {
  const { urls, opts } = fake(() => json({ status: 'ok', message: { items: [crossrefItem] } }));
  const [r] = await searchCrossref('  malaria   bed nets\nGhana ', 5, opts);
  const u = urls[0];
  assert.equal(u.origin + u.pathname, 'https://api.crossref.org/works');
  assert.equal(u.searchParams.get('query.bibliographic'), 'malaria bed nets Ghana');
  assert.equal(u.searchParams.get('rows'), '5');
  assert.equal(u.searchParams.get('mailto'), 'team@example.org');
  assert.ok(u.searchParams.get('select')?.split(',').includes('abstract'));

  assert.equal(r.origin, 'crossref');
  assert.equal(r.doi, '10.1186/1475-2875-13-123');
  assert.equal(r.year, 2014);
  assert.equal(r.type, 'article-journal');
  assert.equal(r.containerTitle, 'Malaria Journal');
  assert.deepEqual(r.authors, [{ family: 'Owusu Adjah', given: 'Ebenezer S' }, { family: 'Ghana Health Service', given: '' }]);
  assert.equal(r.abstract, 'Background Malaria & bed nets in Ghana.');
});

test('a very long query is cut to 300 characters', async () => {
  const { urls, opts } = fake(() => json({ message: { items: [] } }));
  await searchCrossref('word '.repeat(200), 3, opts);
  assert.ok((urls[0].searchParams.get('query.bibliographic') ?? '').length <= 300);
});

test('a DOI Crossref does not know is null, not an error', async () => {
  const { urls, opts } = fake(() => new Response('Resource not found.', { status: 404 }));
  assert.equal(await crossrefByDoi('10.9999/none', opts), null);
  assert.equal(urls[0].pathname, '/works/10.9999/none');
});

test('a Crossref outage is reported as unavailable, so the record is not counted as missing', async () => {
  const { opts } = fake(() => new Response('busy', { status: 503 }));
  await assert.rejects(crossrefByDoi('10.1186/x', opts), (err: unknown) =>
    err instanceof SourceUnavailableError && err.provider === 'crossref' && err.status === 503);
  const down = fake(() => { throw new TypeError('fetch failed'); });
  await assert.rejects(searchCrossref('malaria', 3, down.opts), SourceUnavailableError);
});

const openAlexWork = {
  id: 'https://openalex.org/W2112863273',
  doi: 'https://doi.org/10.1186/1475-2875-13-123',
  display_name: 'Impact of malaria related messages on insecticide-treated net (ITN) use for malaria prevention in Ghana',
  publication_year: 2014,
  type: 'article',
  authorships: [{ author: { display_name: 'Ebenezer S. Owusu Adjah' } }],
  primary_location: { source: { display_name: 'Malaria Journal', host_organization_name: 'BioMed Central' } },
  biblio: { volume: '13', issue: '1', first_page: '123', last_page: '123' },
  abstract_inverted_index: { Malaria: [0], in: [1], Ghana: [2] },
};

test('OpenAlex DOI lookup maps the work and rebuilds its abstract', async () => {
  const { urls, opts } = fake(() => json(openAlexWork));
  const r = await openAlexByDoi('10.1186/1475-2875-13-123', { ...opts, openAlexKey: 'k-123' });
  assert.equal(urls[0].pathname, '/works/doi:10.1186/1475-2875-13-123');
  assert.equal(urls[0].searchParams.get('api_key'), 'k-123');
  assert.equal(urls[0].searchParams.get('mailto'), 'team@example.org');
  assert.equal(r?.origin, 'openalex');
  assert.equal(r?.doi, '10.1186/1475-2875-13-123');
  assert.equal(r?.abstract, 'Malaria in Ghana');
  assert.equal(r?.pages, '123');
  assert.equal(r?.type, 'article-journal');
  assert.equal(r?.authors[0].family, 'Adjah');
});

test('OpenAlex search sends no API key when none is set, and a missing DOI is null', async () => {
  const { urls, opts } = fake((u) => (u.pathname === '/works' ? json({ results: [openAlexWork] }) : json({ error: 'Not Found' }, 404)));
  const found = await searchOpenAlexRecords('malaria Ghana', 4, opts);
  assert.equal(found.length, 1);
  assert.equal(urls[0].searchParams.get('per-page'), '4');
  assert.equal(urls[0].searchParams.has('api_key'), false);
  assert.equal(await openAlexByDoi('10.9999/none', opts), null);
});

test('doi.org: code 1 resolves, code 100 does not, and an outage is unknown', async () => {
  const ok = fake(() => json({ responseCode: 1, handle: '10.1186/x', values: [] }));
  assert.equal(await doiResolves('10.1186/x', ok.opts), true);
  assert.equal(ok.urls[0].href, 'https://doi.org/api/handles/10.1186/x');

  const missing = fake(() => json({ responseCode: 100, handle: '10.9999/x' }, 404));
  assert.equal(await doiResolves('10.9999/x', missing.opts), false);

  const down = fake(() => { throw new TypeError('fetch failed'); });
  assert.equal(await doiResolves('10.1186/x', down.opts), null);
  const odd = fake(() => json({ responseCode: 2 }, 500));
  assert.equal(await doiResolves('10.1186/x', odd.opts), null);
});

test('characters that would change the URL are escaped inside a DOI', async () => {
  const { urls, opts } = fake(() => json({ responseCode: 1 }));
  await doiResolves('10.1002/(sici)1097-4571#x?y', opts);
  assert.equal(urls[0].pathname, '/api/handles/10.1002/(sici)1097-4571%23x%3Fy');
});
