import test from 'node:test';
import assert from 'node:assert/strict';
import { capReferenceKey } from '../server/cap';
import {
  capPolygonContains,
  capPolygonGeoJson,
  createGlobalAlertAdapter,
  globalPointUrl,
} from '../server/global';
import type { TextOptions } from '../server/http';
import type { Place } from '../src/types';

const now = Date.now();
const issued = new Date(now - 60_000).toISOString();
const future = new Date(now + 3_600_000).toISOString();
const expired = new Date(now - 10_000).toISOString();
const place: Place = {
  id: 'test',
  name: 'Test place',
  country: 'Australia',
  countryCode: 'AU',
  latitude: -29.7,
  longitude: 151.7,
};
const path = (id: number) => `au-bom-en/2026/10/31/20/30/${id}-abc.xml`;
const source = {
  source: {
    authorityCountry: 'au',
    sourceIsOfficial: true,
    capAlertFeedStatus: 'operating',
    sourceId: 'au-bom-en',
    memID: '185',
    byLanguage: [{ code: 'en', name: 'Bureau of Meteorology' }],
  },
};
const feature = (id: number, extra = {}) => ({
  type: 'Feature',
  properties: {
    capurl: path(id),
    mem: '185',
    areadesc: 'Test region',
    gc: 'ZONE1',
    sent: '2026-10-31T01:00:00Z',
    expires: '2026-10-31T01:01:00Z',
    ...extra,
  },
});
const area = (shape = '') =>
  `<area><areaDesc>Test region</areaDesc>${shape}<geocode><valueName>Area</valueName><value>ZONE1</value></geocode></area>`;
const info = (
  options: {
    language?: string;
    area?: string;
    headline?: string;
    expires?: string | null;
    web?: string;
  } = {},
) =>
  `<info><language>${options.language ?? 'en-AU'}</language><category>Met</category><event>Thunderstorm</event><urgency>Immediate</urgency><severity>Severe</severity><certainty>Observed</certainty><effective>${issued}</effective>${options.expires === null ? '' : `<expires>${options.expires ?? future}</expires>`}<senderName>Official Weather Bureau</senderName><headline>${options.headline ?? 'Thunderstorm warning'}</headline><description>Source description</description><instruction>Follow official directions.</instruction><web>${options.web ?? 'https://example.gov/warning'}</web>${options.area ?? area()}</info>`;
const cap = (
  id: number,
  options: {
    status?: string;
    type?: string;
    scope?: string;
    infos?: string;
    references?: string;
  } = {},
) =>
  `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>alert-${id}</identifier><sender>weather@example.gov</sender><sent>${issued}</sent><status>${options.status ?? 'Actual'}</status><msgType>${options.type ?? 'Alert'}</msgType><scope>${options.scope ?? 'Public'}</scope>${options.references ? `<references>${options.references}</references>` : ''}${options.infos ?? info()}</alert>`;
function harness(
  features: unknown[] = [feature(1)],
  documents = new Map([[path(1), cap(1)]]),
  sources: unknown[] = [source],
) {
  const calls: { url: string; options?: TextOptions }[] = [];
  let concurrent = 0,
    peak = 0;
  const request = async (url: string, options?: TextOptions) => {
    calls.push({ url, options });
    if (url.endsWith('/json/sources.json'))
      return { text: JSON.stringify({ sources }), fetchedAt: now - 10_000 };
    if (url.includes('/f/ows/'))
      return {
        text: JSON.stringify({
          type: 'FeatureCollection',
          features,
          numberMatched: features.length,
          timeStamp: new Date(now).toISOString(),
        }),
        fetchedAt: now,
      };
    const doc = documents.get(url.split('/v2/cap-alerts/')[1]);
    concurrent++;
    peak = Math.max(peak, concurrent);
    await new Promise((resolve) => setTimeout(resolve, 1));
    concurrent--;
    if (!doc) throw Error('Source failed');
    return { text: doc, fetchedAt: now - 500 };
  };
  return { fetch: createGlobalAlertAdapter(request), calls, peak: () => peak };
}

test('SWIC query is fixed-origin, bounded and preserves longitude/latitude ordering', () => {
  const url = new URL(globalPointUrl(place));
  assert.equal(url.origin, 'https://severeweather.wmo.int');
  assert.equal(url.searchParams.get('maxFeatures'), '41');
  assert.match(url.searchParams.get('filter')!, /151\.700000,-29\.700000/);
  assert.doesNotMatch(url.searchParams.get('propertyName')!, /sent|expires/);
  assert.throws(() => globalPointUrl({ latitude: Number.NaN, longitude: 0 }));
  assert.throws(() => globalPointUrl({ latitude: 91, longitude: 0 }));
});

test('one public source snapshot keeps country, point and expiry decisions independent', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const response = (text: string) => Object.freeze({ text, fetchedAt: now });
  const registry = response(JSON.stringify({ sources: [source] }));
  const index = response(JSON.stringify({ type: 'FeatureCollection', features: [feature(1)] }));
  const detail = response(
    cap(1, {
      infos: info({
        expires: new Date(now + 5_000).toISOString(),
        area: area('<polygon>-30,151 -29,151 -29,152 -30,152 -30,151</polygon>'),
      }),
    }),
  );
  const check = createGlobalAlertAdapter(async (url) => {
    if (url.endsWith('/json/sources.json')) return registry;
    if (url.includes('/f/ows/')) return index;
    return detail;
  });
  const current = await check(place);
  assert.equal(current.alerts.length, 1);
  assert.equal((await check({ ...place, countryCode: 'CA' })).status, 'unsupported');
  const other = await check({ ...place, name: 'Elsewhere', latitude: -40 });
  assert.equal(other.scopeLabel, 'Elsewhere');
  assert.equal(other.alerts.length, 0);
  t.mock.timers.tick(6_000);
  assert.equal((await check(place)).alerts.length, 0);
});

test('point matching handles boundaries and the antimeridian without opposite-world false matches', () => {
  const square = [
    [-1, -10],
    [-1, 10],
    [1, 10],
    [1, -10],
    [-1, -10],
  ];
  assert.equal(capPolygonContains(square, 0, 0), true);
  assert.equal(capPolygonContains(square, 1, 0), true);
  assert.equal(capPolygonContains(square, 2, 0), false);
  assert.equal(capPolygonContains(square, 0, 180), false);
  const dateline = [
    [-1, 179],
    [-1, -179],
    [1, -179],
    [1, 179],
    [-1, 179],
  ];
  assert.equal(capPolygonContains(dateline, 0, 180), true);
  assert.equal(capPolygonContains(dateline, 0, -180), true);
  assert.equal(capPolygonContains(dateline, 0, 0), false);
});

test('map outlines keep CAP rings exactly, and cut a ring that crosses 180° on that meridian', () => {
  const square = [
    [-1, -10],
    [-1, 10],
    [1, 10],
    [1, -10],
    [-1, -10],
  ];
  assert.deepEqual(capPolygonGeoJson(square), [[square.map(([lat, lon]) => [lon, lat])]]);
  // Written westward from 179.5° W; each part stays on one side and keeps original vertices.
  assert.deepEqual(
    capPolygonGeoJson([
      [-16.5, -179.5],
      [-16.5, 179.25],
      [-17.75, 179.25],
      [-17.75, -179.5],
      [-16.5, -179.5],
    ]),
    [
      [
        [
          [-179.5, -16.5],
          [-180, -16.5],
          [-180, -17.75],
          [-179.5, -17.75],
          [-179.5, -16.5],
        ],
      ],
      [
        [
          [180, -16.5],
          [179.25, -16.5],
          [179.25, -17.75],
          [180, -17.75],
          [180, -16.5],
        ],
      ],
    ],
  );
  // An edge written at -180° instead of 180° is the same meridian, not a band around the world.
  assert.deepEqual(
    capPolygonGeoJson([
      [0, 170],
      [0, -180],
      [1, -180],
      [1, 170],
      [0, 170],
    ]),
    [
      [
        [
          [170, 0],
          [180, 0],
          [180, 1],
          [170, 1],
          [170, 0],
        ],
      ],
    ],
  );
  // A ring around a pole has no faithful outline.
  assert.equal(
    capPolygonGeoJson([
      [80, 0],
      [80, 120],
      [80, -120],
      [80, 0],
    ]),
    null,
  );
});

test('a warning polygon crossing 180° is outlined on both sides, never around the world', async () => {
  const lakeba: Place = { ...place, name: 'Lakeba', latitude: -18.2, longitude: -178.8 };
  const shape = '<polygon>-16,178 -16,-178 -20,-178 -20,178 -16,178</polygon>';
  const result = await harness(
    [feature(1)],
    new Map([[path(1), cap(1, { infos: info({ area: area(shape) }) })]]),
  ).fetch(lakeba);
  assert.equal(result.alerts.length, 1);
  assert.deepEqual(result.alerts[0].geometry, {
    type: 'MultiPolygon',
    coordinates: [
      [
        [
          [178, -16],
          [180, -16],
          [180, -20],
          [178, -20],
          [178, -16],
        ],
      ],
      [
        [
          [-180, -16],
          [-178, -16],
          [-178, -20],
          [-180, -20],
          [-180, -16],
        ],
      ],
    ],
  });
});

test('matched warnings stay visible when some of their area cannot be outlined exactly', async () => {
  const circle = '<circle>-29.7,151.7 10</circle>';
  const distantPolygon = '<polygon>-26,152 -26,153 -25,153 -25,152 -26,152</polygon>';
  const localPolygon = '<polygon>-30,151 -30,152 -29,152 -29,151 -30,151</polygon>';
  const cases = [
    { headline: 'Circle contains the place', area: area(distantPolygon + circle) },
    { headline: 'Two matched areas', area: area(localPolygon) + area(circle) },
    { headline: 'Area matched by geocode', area: area(localPolygon) + area() },
  ];
  for (const item of cases) {
    const bulletin = cap(1, { infos: info(item) });
    const result = await harness([feature(1)], new Map([[path(1), bulletin]])).fetch(place);
    assert.equal(result.alerts.length, 1, item.headline);
    assert.equal(result.alerts[0].geometry, null, item.headline);
  }
});

test('original CAP publisher timestamps override known incorrect WFS timestamps', async () => {
  const h = harness();
  const result = await h.fetch(place);
  assert.equal(result.alerts.length, 1);
  assert.equal(result.alerts[0].sent, Date.parse(issued));
  assert.equal(result.alerts[0].expires, Date.parse(future));
  assert.equal(result.alerts[0].source, 'Official Weather Bureau');
  assert.equal(result.scope, 'point');
  assert.equal(result.partial, true);
  assert.equal(result.feedUpdatedAt, null);
  assert.equal(result.fetchedAt, now - 500);
  assert.match(result.coverage, /not an all-clear/);
});

test('unsupported countries return coverage limitation without querying a location', async () => {
  const h = harness();
  const before = Date.now();
  const result = await h.fetch({ ...place, countryCode: 'ZZ' });
  assert.equal(result.status, 'unsupported');
  assert.equal(h.calls.length, 1);
  // The check time is this support decision, not the age of the cached source registry.
  assert.ok(result.fetchedAt >= before);
  assert.match(result.coverage, /Missing warnings never mean safe/);
});

test('polygon and circle geometry take precedence over matching area labels', async () => {
  const outside = info({ area: area('<polygon>0,0 0,1 1,1 1,0 0,0</polygon>') });
  const circle = info({ headline: 'Inside circle', area: area('<circle>-29.7,151.7 10</circle>') });
  const other = info({
    headline: 'Wrong district',
    area: area().replaceAll('Test region', 'Different region').replaceAll('ZONE1', 'ZONE2'),
  });
  const h = harness(
    [feature(1)],
    new Map([[path(1), cap(1, { infos: outside + circle + other })]]),
  );
  const result = await h.fetch(place);
  assert.deepEqual(
    result.alerts.map((alert) => alert.title),
    ['Inside circle'],
  );
});

// A SWIC row for one area of a multi-area information block carries all of that block's area
// names joined with "; ", and no geocode (LVGMC wind warning, read 15 November 2026). The areas
// have an EMMA_ID geocode and no polygon, so only those names can place the warning.
const zone = (name: string, code: string) =>
  `<area><areaDesc>${name}</areaDesc><geocode><valueName>EMMA_ID</valueName><value>${code}</value></geocode></area>`;
const gulf =
  zone('Southern Gulf of Riga', 'LV801') +
  zone('Gulf of Riga East', 'LV802') +
  zone('Gulf of Riga West', 'LV804');
const gulfRow = feature(1, {
  areadesc: 'Southern Gulf of Riga; Gulf of Riga East; Gulf of Riga West',
  gc: '',
});
const UNMATCHED =
  /1 current indexed warning document\(s\) for this point could not be matched to it by area name or code and are not listed\./;
const soon = new Date(now + 1_800_000).toISOString();
const effectiveSoon = (body: string) =>
  body.replace(`<effective>${issued}</effective>`, `<effective>${soon}</effective>`);

test('a multi-area warning indexed under its joined area names is listed, for that information only', async () => {
  const check = (infos: string, rows: unknown[] = [gulfRow]) =>
    harness(rows, new Map([[path(1), cap(1, { infos })]])).fetch(place);
  const listed = await check(info({ area: gulf }));
  assert.equal(listed.status, 'available');
  assert.deepEqual(
    listed.alerts.map((alert) => alert.title),
    ['Thunderstorm warning'],
  );
  assert.equal(
    listed.alerts[0].area,
    'Southern Gulf of Riga; Gulf of Riga East; Gulf of Riga West',
  );
  assert.doesNotMatch(listed.coverage, UNMATCHED);
  // As in that record, a second block in the national language names the same zones differently:
  // the block that the row indexes is the one shown.
  const latvian = info({
    language: 'lv',
    headline: 'Negaisa brīdinājums',
    area:
      zone('Rīgas līča dienvidu daļa', 'LV801') +
      zone('Rīgas līča austrumu daļa', 'LV802') +
      zone('Rīgas līča rietumu daļa', 'LV804'),
  });
  assert.deepEqual(
    (await check(info({ area: gulf }) + latvian)).alerts.map((alert) => alert.title),
    ['Thunderstorm warning'],
  );
  // Other information in the document that names only one of the row's areas is not matched by
  // it: the point may lie in an area that information does not name.
  const narrower = info({ headline: 'Narrower warning', area: zone('Gulf of Riga West', 'LV804') });
  const precise = await check(info({ area: gulf }) + narrower);
  assert.deepEqual(
    precise.alerts.map((alert) => alert.title),
    ['Thunderstorm warning'],
  );
  // Information that names every area of the row, and more, covers the point as well.
  const wider = info({ headline: 'Wider warning', area: gulf + zone('Irbe Strait', 'LV805') });
  assert.deepEqual(
    (await check(info({ area: gulf }) + wider)).alerts.map((alert) => [alert.title, alert.area]),
    [
      ['Thunderstorm warning', 'Southern Gulf of Riga; Gulf of Riga East; Gulf of Riga West'],
      ['Wider warning', 'Southern Gulf of Riga; Gulf of Riga East; Gulf of Riga West'],
    ],
  );
  // One area whose own name contains ";" still matches its row as a whole.
  const single = 'Southern Gulf of Riga; Gulf of Riga East; Gulf of Riga West';
  assert.equal((await check(info({ area: zone(single, 'LV800') }))).alerts[0].area, single);
  // A joined row only places a block that nothing else places. Beside a row that names one of the
  // block's areas, or carries its geocode, that area alone is matched, as before.
  for (const own of [{ areadesc: 'Gulf of Riga East', gc: '' }, { gc: 'LV802' }])
    assert.equal(
      (await check(info({ area: gulf }), [gulfRow, feature(1, own)])).alerts[0].area,
      'Gulf of Riga East',
    );
  // The same document taking effect later is disclosed like any other matched one.
  const upcoming = await check(effectiveSoon(info({ area: gulf })));
  assert.deepEqual(upcoming.alerts, []);
  assert.equal(upcoming.upcomingDocuments, 1);
  assert.match(upcoming.coverage, /1 matched warning document\(s\) take effect later/);
});

test('a current indexed document whose areas cannot be placed at the point is disclosed, never dropped silently', async () => {
  const check = (infos: string, row: unknown) =>
    harness([row], new Map([[path(1), cap(1, { infos })]])).fetch(place);
  // The index returned this document for the point, but its row names other areas.
  const other = feature(1, { areadesc: 'Northern Gulf of Riga; Coast of Kurzeme', gc: '' });
  const unplaced = await check(info({ area: gulf }), other);
  assert.equal(unplaced.status, 'available');
  assert.deepEqual(unplaced.alerts, []);
  assert.match(unplaced.coverage, UNMATCHED);
  assert.match(unplaced.coverage, /not an all-clear/);
  // Information without any area cannot be placed either.
  const areaLess = await check(info({ area: gulf }).replace(/<area>.*<\/area>/, ''), gulfRow);
  assert.deepEqual(areaLess.alerts, []);
  assert.match(areaLess.coverage, UNMATCHED);
  // A document whose own boundary excludes the point was evaluated: nothing is claimed about it.
  const outside = await check(
    info({ area: area('<polygon>0,0 0,1 1,1 1,0 0,0</polygon>') }),
    feature(1),
  );
  assert.deepEqual(outside.alerts, []);
  assert.doesNotMatch(outside.coverage, /could not be matched/);
  // Nor about current information for other areas beside matched information that takes effect
  // later: the row is accounted for, and that document is disclosed as upcoming.
  const staged = await check(
    info({ headline: 'Elsewhere now', area: zone('Coast of Kurzeme', 'LV806') }) +
      effectiveSoon(info({ area: gulf })),
    gulfRow,
  );
  assert.deepEqual(staged.alerts, []);
  assert.equal(staged.upcomingDocuments, 1);
  assert.doesNotMatch(staged.coverage, /could not be matched/);
});

test('preferred language retains exact issuer text and blocks executable web URLs', async () => {
  const infos =
    info({ language: 'fr', headline: 'French warning' }) +
    info({ headline: 'English warning', web: 'javascript:alert(1)' });
  const h = harness([feature(1)], new Map([[path(1), cap(1, { infos })]]));
  const result = await h.fetch(place);
  assert.deepEqual(
    result.alerts.map((alert) => alert.title),
    ['English warning'],
  );
  // The id numbers the block by its place in the document, not among the blocks shown.
  assert.equal(result.alerts[0].id, 'weather@example.gov/alert-1/1');
  assert.match(result.alerts[0].url, /^https:\/\/severeweather\.wmo\.int\/v2\/cap-alerts\//);
});

test('test, private, expired and missing-expiry alerts never become current public warnings', async () => {
  const docs = new Map([
    [path(1), cap(1, { status: 'Test' })],
    [path(2), cap(2, { scope: 'Private' })],
    [path(3), cap(3, { infos: info({ expires: expired }) })],
    [path(4), cap(4, { infos: info({ expires: null }) })],
  ]);
  const result = await harness(
    [1, 2, 3, 4].map((id) => feature(id)),
    docs,
  ).fetch(place);
  assert.equal(result.alerts.length, 0);
  assert.equal(result.partial, true);
  assert.match(result.coverage, /without a verifiable expiry/);
});

test('cancellation references suppress originals rather than appearing as new warnings', async () => {
  const docs = new Map([
    [path(1), cap(1)],
    [
      path(2),
      cap(2, { type: 'Cancel', infos: '', references: `weather@example.gov,alert-1,${issued}` }),
    ],
  ]);
  const result = await harness([feature(1), feature(2)], docs).fetch(place);
  assert.equal(result.alerts.length, 0);
});

test('untrusted WFS paths cannot become fetch targets or bypass the source registry', async () => {
  const features = [
    feature(1, { capurl: 'https://attacker.example/cap.xml' }),
    feature(1, { capurl: '../secret.xml' }),
    feature(1, { capurl: 'au-bom-en/2026/10/31/20/30/%2e%2e.xml' }),
    feature(1, { mem: '999' }),
  ];
  const h = harness(features);
  const result = await h.fetch(place);
  assert.equal(result.alerts.length, 0);
  assert.equal(h.calls.length, 2);
});

test('duplicate features are deduplicated and work is capped at six documents / three simultaneous requests', async () => {
  const docs = new Map(Array.from({ length: 12 }, (_, index) => [path(index + 1), cap(index + 1)]));
  const h = harness(
    [feature(1), feature(1), ...Array.from({ length: 11 }, (_, index) => feature(index + 2))],
    docs,
  );
  const result = await h.fetch(place);
  assert.equal(result.alerts.length, 6);
  assert.equal(h.calls.length, 8);
  assert.equal(h.peak(), 3);
  assert.ok(h.calls.every((call) => call.options?.maxBytes && call.options.maxBytes <= 500_000));
});

test('indexed documents past the six-document bound are reported, never dropped silently', async () => {
  const run = (count: number) =>
    harness(
      Array.from({ length: count }, (_, index) => feature(index + 1)),
      new Map(Array.from({ length: count }, (_, index) => [path(index + 1), cap(index + 1)])),
    ).fetch(place);
  const six = await run(6);
  assert.equal(six.alerts.length, 6);
  assert.doesNotMatch(six.coverage, /not checked|not read/);
  const seven = await run(7);
  assert.equal(seven.alerts.length, 6);
  assert.match(
    seven.coverage,
    /1 additional indexed warning document\(s\) for this point were not checked\./,
  );
  assert.doesNotMatch(seven.coverage, /not read/);
  // The 41st feature only shows that the index holds more than the 40 entries read.
  const sentinel = await run(41);
  assert.match(
    sentinel.coverage,
    /34 additional indexed warning document\(s\) for this point were not checked\. Further index entries for this point were not read\./,
  );
});

test('partial detail failures are visible and total detail failure is an error', async () => {
  const result = await harness([feature(1), feature(2)]).fetch(place);
  assert.equal(result.alerts.length, 1);
  assert.match(result.coverage, /Some warning details could not be loaded/);
  await assert.rejects(harness([feature(2)]).fetch(place), /could not be verified/);
});

test('an Alert whose expiry precedes its issue time is reported as not verified, never as an empty result', async () => {
  // A mistyped date: the only stated expiry is a day before the bulletin was issued.
  const mistyped = cap(2, { infos: info({ expires: new Date(now - 86_400_000).toISOString() }) });
  await assert.rejects(
    harness([feature(2)], new Map([[path(2), mistyped]])).fetch(place),
    /could not be verified/,
  );
  const result = await harness(
    [feature(1), feature(2)],
    new Map([
      [path(1), cap(1)],
      [path(2), mistyped],
    ]),
  ).fetch(place);
  assert.deepEqual(
    result.alerts.map((alert) => alert.id),
    ['weather@example.gov/alert-1/0'],
  );
  assert.match(result.coverage, /1 selected source document\(s\) could not be verified/);
});

function deadlineHarness(
  detail: (id: number, options?: TextOptions) => Promise<{ text: string; fetchedAt: number }>,
) {
  return createGlobalAlertAdapter(
    async (url, options) => {
      if (url.endsWith('/sources.json'))
        return { text: JSON.stringify({ sources: [source] }), fetchedAt: now };
      if (url.includes('/f/ows/'))
        return {
          text: JSON.stringify({
            type: 'FeatureCollection',
            features: Array.from({ length: 6 }, (_, index) => feature(index + 1)),
          }),
          fetchedAt: now,
        };
      return detail(Number(/\/(\d+)-abc\.xml$/.exec(url)![1]), options);
    },
    { deadlineMs: 40 },
  );
}

test('WMO deadline retains verified later bulletins without a stalled detail blocking free slots', async () => {
  const started: number[] = [];
  let active = 0,
    peak = 0;
  const fetch = deadlineHarness(async (id) => {
    started.push(id);
    active++;
    peak = Math.max(peak, active);
    if (id === 1) return new Promise(() => {});
    await Promise.resolve();
    active--;
    return { text: cap(id), fetchedAt: now - 500 };
  });
  const result = await fetch(place);
  assert.deepEqual(started, [1, 2, 3, 4, 5, 6]);
  assert.equal(peak, 3);
  assert.equal(result.alerts.length, 5);
  assert.equal(result.fetchedAt, now - 500);
  assert.equal(result.partial, true);
  assert.match(result.coverage, /1 selected source document\(s\) could not be verified/);
  assert.match(result.coverage, /time limit/);
});

test('WMO deadline stops queued details and discloses unverified and unattempted documents', async () => {
  const started: number[] = [];
  const fetch = deadlineHarness(async (id) => {
    started.push(id);
    if (id === 1) return { text: cap(1), fetchedAt: now };
    return new Promise(() => {});
  });
  const result = await fetch(place);
  assert.deepEqual(started, [1, 2, 3, 4]);
  assert.equal(result.alerts.length, 1);
  assert.match(result.coverage, /3 selected source document\(s\) could not be verified/);
  assert.match(result.coverage, /2 selected source document\(s\) were not checked/);
});

test('WMO deadline with no verified documents rejects instead of returning an empty success', async () => {
  const started: number[] = [];
  const fetch = deadlineHarness(async (id) => {
    started.push(id);
    return new Promise(() => {});
  });
  await assert.rejects(fetch(place), /could not be verified/);
  assert.deepEqual(started, [1, 2, 3]);
});

test('external cancellation rejects a WMO check even after one original has been verified', async () => {
  const controller = new AbortController();
  const fetch = deadlineHarness(async (id) => {
    if (id === 1) return { text: cap(1), fetchedAt: now };
    // The fourth request starts only after the first document has been parsed.
    if (id === 4) controller.abort(new Error('Location changed after verification'));
    return new Promise(() => {});
  });
  await assert.rejects(fetch(place, controller.signal), /Location changed after verification/);
});

test('invalid source and WFS payloads cannot masquerade as an empty successful warning check', async () => {
  const malformed = createGlobalAlertAdapter(async () => ({ text: '{}', fetchedAt: now }));
  await assert.rejects(malformed(place), /registry is unavailable/);
  const h = createGlobalAlertAdapter(async (url) => ({
    text: url.endsWith('/sources.json') ? JSON.stringify({ sources: [source] }) : '{}',
    fetchedAt: now,
  }));
  await assert.rejects(h(place), /query is unavailable/);
});

test('source website does not replace the canonical archived WMO CAP link', async () => {
  const h = harness(
    [feature(1)],
    new Map([
      [path(1), cap(1, { infos: info({ web: 'https://www.bom.gov.au/australia/warnings' }) })],
    ]),
  );
  const result = await h.fetch(place);
  assert.equal(result.alerts[0].url, `https://severeweather.wmo.int/v2/cap-alerts/${path(1)}`);
  assert.equal(result.alerts[0].description, 'Source description');
  assert.equal(result.alerts[0].source, 'Official Weather Bureau');
});

test('future-effective and cancelled replacement documents cannot revive an old warning', async () => {
  const original = cap(1);
  const replacement = cap(2, {
    type: 'Update',
    references: `weather@example.gov,alert-1,${issued}`,
    infos: info({ expires: expired }),
  });
  const notYet = cap(3, {
    infos: info().replace(`<effective>${issued}</effective>`, `<effective>${future}</effective>`),
  });
  const result = await harness(
    [feature(1), feature(2), feature(3)],
    new Map([
      [path(1), original],
      [path(2), replacement],
      [path(3), notYet],
    ]),
  ).fetch(place);
  assert.equal(result.alerts.length, 0);
});

test('a matched document that takes effect later is disclosed; a pending Update revokes nothing yet', async () => {
  const later = new Date(now + 6 * 3_600_000).toISOString();
  const end = new Date(now + 30 * 3_600_000).toISOString();
  const effectiveLater = (body: string) =>
    body.replace(`<effective>${issued}</effective>`, `<effective>${later}</effective>`);
  const docs = new Map([
    [path(1), cap(1, { infos: effectiveLater(info({ expires: end })) })],
    [
      path(2),
      cap(2, {
        infos: effectiveLater(
          info({ expires: end, area: area('<polygon>0,0 0,1 1,1 1,0 0,0</polygon>') }),
        ),
      }),
    ],
    [
      path(3),
      cap(3, {
        type: 'Update',
        references: `weather@example.gov,alert-9,${issued}`,
        infos: effectiveLater(info({ expires: end })),
      }),
    ],
    [path(4), cap(4, { type: 'Update', references: `weather@example.gov,alert-8,${issued}` })],
  ]);
  const result = await harness(
    [1, 2, 3, 4].map((id) => feature(id)),
    docs,
  ).fetch(place);
  assert.deepEqual(
    result.alerts.map((alert) => alert.id),
    ['weather@example.gov/alert-4/0'],
  );
  assert.equal(result.upcomingDocuments, 2);
  assert.equal(result.upcomingAt, Date.parse(later));
  assert.match(
    result.coverage,
    new RegExp(
      `2 matched warning document\\(s\\) take effect later and are not listed as current warnings yet; the earliest takes effect at ${later.replaceAll('.', '\\.')}\\.`,
    ),
  );
  // Only the Update in effect withdraws its original from another source.
  assert.deepEqual(result.revokedCapKeys, [
    capReferenceKey({
      sender: 'weather@example.gov',
      identifier: 'alert-8',
      sent: Date.parse(issued),
    }),
  ]);
});

test('caller abort returns promptly even if a shared source request is pending', async () => {
  const controller = new AbortController();
  const pending = createGlobalAlertAdapter(() => new Promise(() => {}))(place, controller.signal);
  controller.abort(new Error('Location changed'));
  await assert.rejects(pending, /Location changed/);
});

const bmkgPath = 'id-inatews-id/2026/10/31/20/30/original.xml';
const bmkgEnglishPath = 'id-inatews-en/2026/10/31/20/30/english.xml';
const jakarta: Place = {
  id: 'Jakarta',
  name: 'Jakarta',
  country: 'Indonesia',
  countryCode: 'ID',
  latitude: -6.21462,
  longitude: 106.84513,
};
const bmkgSource = {
  source: {
    authorityCountry: 'id',
    sourceIsOfficial: true,
    capAlertFeedStatus: 'operating',
    sourceId: 'id-inatews-id',
    memID: '043',
    byLanguage: [
      { code: 'id', name: 'BMKG' },
      { code: 'en', name: 'BMKG' },
    ],
  },
};
const jakartaArea = area('<polygon>-7,106 -7,108 -5,108 -5,106 -7,106</polygon>');
const bmkgOriginal = cap(1, {
  infos: info({ language: 'id', headline: 'Hujan Lebat', area: jakartaArea }),
});
const bmkgEnglish = cap(1, {
  infos: info({ language: 'en', headline: 'Thunderstorm in Jakarta', area: jakartaArea }),
});
function bmkgHarness(
  english: string | null = bmkgEnglish,
  related = bmkgEnglishPath,
  original = bmkgOriginal,
  row = {},
) {
  const calls: string[] = [];
  const fetch = createGlobalAlertAdapter(async (url, options) => {
    calls.push(url);
    if (url.endsWith('/sources.json'))
      return { text: JSON.stringify({ sources: [bmkgSource] }), fetchedAt: now };
    if (url.includes('/f/ows/'))
      return {
        text: JSON.stringify({
          type: 'FeatureCollection',
          features: [feature(1, { capurl: bmkgPath, rlink: related, mem: '043', ...row })],
        }),
        fetchedAt: now,
      };
    if (url.endsWith(bmkgPath)) return { text: original, fetchedAt: now };
    if (english === null) throw new Error('English unavailable');
    assert.equal(options?.maxBytes, 256_000);
    return { text: english, fetchedAt: now };
  });
  return { fetch, calls };
}

test('BMKG verified official English relation preserves identity, validity and Jakarta point geometry', async () => {
  const h = bmkgHarness();
  const result = await h.fetch(jakarta);
  assert.equal(result.source, 'BMKG via WMO SWIC');
  assert.equal(result.partial, true);
  assert.equal(result.alerts.length, 1);
  assert.equal(result.alerts[0].title, 'Thunderstorm in Jakarta');
  assert.equal(
    result.alerts[0].url,
    `https://severeweather.wmo.int/v2/cap-alerts/${bmkgEnglishPath}`,
  );
  assert.equal(result.alerts[0].sent, Date.parse(issued));
  assert.equal(result.alerts[0].expires, Date.parse(future));
  assert.equal(h.calls.length, 4);
});

test('an unavailable, different or spatially altered language copy retains original warning', async () => {
  const altered = [
    null,
    bmkgEnglish.replace('alert-1', 'alert-2'),
    bmkgEnglish.replace('weather@example.gov', 'other@example.gov'),
    bmkgEnglish.replace(future, new Date(now + 7_200_000).toISOString()),
    bmkgEnglish.replace('Severe', 'Minor'),
    bmkgEnglish.replaceAll('-7,106 -7,108 -5,108 -5,106 -7,106', '0,0 0,1 1,1 1,0 0,0'),
    bmkgEnglish.replace('<status>Actual</status>', '<status>Test</status>'),
  ];
  for (const candidate of altered) {
    const result = await bmkgHarness(candidate).fetch(jakarta);
    assert.equal(result.alerts[0].title, 'Hujan Lebat');
    assert.equal(result.alerts[0].url, `https://severeweather.wmo.int/v2/cap-alerts/${bmkgPath}`);
  }
});

test('a verified English copy that renames an area cannot hide a warning matched by its original name', async () => {
  // No polygon: the index row places this area by its Indonesian name, the English copy renames
  // it, and the area's geocode makes the two copies equivalent.
  const district = (name: string) =>
    `<area><areaDesc>${name}</areaDesc><geocode><valueName>BPS</valueName><value>3171</value></geocode></area>`;
  const pair = (areas: (name: string) => string, more: (language: string) => string = () => '') =>
    [
      ['id', 'Hujan Lebat', 'Kota Jakarta Selatan'],
      ['en', 'Heavy Rain', 'South Jakarta City'],
    ].map(([language, headline, name]) =>
      cap(1, { infos: info({ language, headline, area: areas(name) }) + more(language) }),
    );
  const shown = async (documents: string[], gc: string) =>
    (
      await bmkgHarness(documents[1], bmkgEnglishPath, documents[0], {
        areadesc: 'Kota Jakarta Selatan',
        gc,
      }).fetch(jakarta)
    ).alerts.map((alert) => [alert.title, alert.area, alert.url.split('/cap-alerts/')[1]]);
  assert.deepEqual(await shown(pair(district), ''), [
    ['Hujan Lebat', 'Kota Jakarta Selatan', bmkgPath],
  ]);
  // With the geocode in the index row the renamed area is matched as well: English is used.
  assert.deepEqual(await shown(pair(district), '3171'), [
    ['Heavy Rain', 'South Jakarta City', bmkgEnglishPath],
  ]);
  // A second block matched by its polygon in both copies must not let the first one disappear.
  const wind = (language: string) =>
    info({ language, headline: `Wind (${language})`, area: jakartaArea }).replace(
      '<event>Thunderstorm</event>',
      '<event>Wind</event>',
    );
  assert.deepEqual(await shown(pair(district, wind), ''), [
    ['Hujan Lebat', 'Kota Jakarta Selatan', bmkgPath],
    ['Wind (id)', 'Test region', bmkgPath],
  ]);
  // Nor may one block lose a matched area's name to its translation.
  const twoAreas = pair((name) => district(name) + jakartaArea);
  assert.deepEqual(await shown(twoAreas, ''), [
    ['Hujan Lebat', 'Kota Jakarta Selatan; Test region', bmkgPath],
  ]);
});

test('unrelated, cross-authority and arbitrary rlink paths are never fetched', async () => {
  for (const related of [
    'https://attacker.example/cap.xml',
    'au-bom-en/2026/10/31/20/30/english.xml',
    'id-inatews-en/2026/10/30/20/30/english.xml',
    'id-inatews-en/2026/10/31/20/30/../english.xml',
  ]) {
    const h = bmkgHarness(bmkgEnglish, related);
    const result = await h.fetch(jakarta);
    assert.equal(h.calls.length, 3);
    assert.equal(result.alerts[0].title, 'Hujan Lebat');
  }
});

test('a partial translation cannot drop an additional original affected area', async () => {
  const more = cap(1, {
    infos:
      info({ language: 'id', headline: 'Hujan Lebat', area: jakartaArea }) +
      info({
        language: 'id',
        headline: 'Additional warning',
        area: area('<circle>-6.21462,106.84513 10</circle>'),
      }),
  });
  const result = await bmkgHarness(bmkgEnglish, bmkgEnglishPath, more).fetch(jakarta);
  assert.deepEqual(
    result.alerts.map((a) => a.title),
    ['Hujan Lebat', 'Additional warning'],
  );
});

test('Manila names PAGASA while an empty indexed result remains explicitly incomplete', async () => {
  const source = {
    source: {
      authorityCountry: 'ph',
      sourceIsOfficial: true,
      capAlertFeedStatus: 'operating',
      sourceId: 'ph-pagasa-en',
      memID: '021',
      byLanguage: [{ code: 'en', name: 'PAGASA' }],
    },
  };
  const result = await harness([], new Map(), [source]).fetch({
    id: 'Manila',
    name: 'Manila',
    country: 'Philippines',
    countryCode: 'PH',
    latitude: 14.6042,
    longitude: 120.9822,
  });
  assert.equal(result.status, 'available');
  assert.equal(result.source, 'PAGASA via WMO SWIC');
  assert.equal(result.alerts.length, 0);
  assert.equal(result.partial, true);
  assert.match(result.coverage, /not an all-clear/);
});

test('Jakarta outside the original warning polygon never gains an English warning', async () => {
  const h = bmkgHarness(
    bmkgEnglish,
    bmkgEnglishPath,
    bmkgOriginal.replaceAll('-7,106 -7,108 -5,108 -5,106 -7,106', '0,0 0,1 1,1 1,0 0,0'),
  );
  const result = await h.fetch(jakarta);
  assert.equal(result.alerts.length, 0);
  assert.equal(h.calls.length, 3);
});

test('a stalled optional translation falls back promptly without hiding verified originals', async () => {
  const started = Date.now();
  const fetch = createGlobalAlertAdapter(async (url) => {
    if (url.endsWith('/sources.json'))
      return { text: JSON.stringify({ sources: [bmkgSource] }), fetchedAt: now };
    if (url.includes('/f/ows/'))
      return {
        text: JSON.stringify({
          type: 'FeatureCollection',
          features: [feature(1, { capurl: bmkgPath, rlink: bmkgEnglishPath, mem: '043' })],
        }),
        fetchedAt: now,
      };
    if (url.endsWith(bmkgPath)) return { text: bmkgOriginal, fetchedAt: now };
    return new Promise(() => {});
  });
  const result = await fetch(jakarta);
  assert.equal(result.alerts[0].title, 'Hujan Lebat');
  assert.ok(Date.now() - started < 3000);
});

test('an optional WMO translation cannot extend the overall verification deadline', async () => {
  let requestedTranslation = false;
  const started = Date.now();
  const fetch = createGlobalAlertAdapter(
    async (url) => {
      if (url.endsWith('/sources.json'))
        return { text: JSON.stringify({ sources: [bmkgSource] }), fetchedAt: now };
      if (url.includes('/f/ows/'))
        return {
          text: JSON.stringify({
            type: 'FeatureCollection',
            features: [feature(1, { capurl: bmkgPath, rlink: bmkgEnglishPath, mem: '043' })],
          }),
          fetchedAt: now,
        };
      if (url.endsWith(bmkgPath)) return { text: bmkgOriginal, fetchedAt: now };
      requestedTranslation = true;
      return new Promise(() => {});
    },
    { deadlineMs: 40 },
  );
  const result = await fetch(jakarta);
  assert.equal(requestedTranslation, true);
  assert.equal(result.alerts[0].title, 'Hujan Lebat');
  assert.match(result.coverage, /time limit/);
  assert.ok(Date.now() - started < 500);
});

test('caller cancellation during an optional translation still stops the location check', async () => {
  const controller = new AbortController();
  const fetch = createGlobalAlertAdapter(async (url) => {
    if (url.endsWith('/sources.json'))
      return { text: JSON.stringify({ sources: [bmkgSource] }), fetchedAt: now };
    if (url.includes('/f/ows/'))
      return {
        text: JSON.stringify({
          type: 'FeatureCollection',
          features: [feature(1, { capurl: bmkgPath, rlink: bmkgEnglishPath, mem: '043' })],
        }),
        fetchedAt: now,
      };
    if (url.endsWith(bmkgPath)) return { text: bmkgOriginal, fetchedAt: now };
    controller.abort(new Error('Location changed during translation'));
    return new Promise(() => {});
  });
  await assert.rejects(fetch(jakarta, controller.signal), /Location changed during translation/);
});

test('one language block cannot replace two distinct hazards with identical validity and boundaries', async () => {
  const original = cap(1, {
    infos:
      info({ language: 'id', headline: 'Hujan Lebat', area: jakartaArea }) +
      info({ language: 'id', headline: 'Flooding warning', area: jakartaArea })
        .replace('<event>Thunderstorm</event>', '<event>Flood</event>')
        .replace('Source description', 'Floodwater is affecting the same district.'),
  });
  const result = await bmkgHarness(bmkgEnglish, bmkgEnglishPath, original).fetch(jakarta);
  assert.deepEqual(
    result.alerts.map((alert) => alert.title),
    ['Hujan Lebat', 'Flooding warning'],
  );
  assert.deepEqual(
    result.alerts.map((alert) => alert.event),
    ['Thunderstorm', 'Flood'],
  );
  assert.ok(result.alerts.every((alert) => alert.url.endsWith(bmkgPath)));
});
