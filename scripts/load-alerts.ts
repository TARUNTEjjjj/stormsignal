/**
 * Exercise the production Pages entry locally with deterministic provider fixtures. There is no
 * listening socket, network target or real weather data. Run with npm run test:load [-- --smoke].
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  LIVE_TTL_MS,
  activeReads,
  clearWarningCache,
  pendingReads,
  queuedReads,
} from '../server/http.ts';
import pages from '../server/pages.ts';
import { firstWarningPollMs } from '../src/connectivity.ts';
import type { AlertResult } from '../src/types.ts';
import { imdFeed } from '../tests/worker-cpu/imd-fixtures.ts';

const {
  values: { smoke, slow, seed },
} = parseArgs({
  options: {
    smoke: { type: 'boolean' },
    slow: { type: 'boolean' },
    seed: { type: 'string', default: '31' },
  },
});
if (smoke && slow) throw new Error('Use --slow alone for a full follow-up window');
if (!/^\d+$/.test(seed) || Number(seed) > 0xffffffff)
  throw new Error('Seed must be an unsigned 32-bit integer');
const providerDelayMs = slow ? 300 : 100;
const limits = { p95Ms: 500, p99Ms: 1_000, errors: 0 };
const now = Date.now();
const imd = imdFeed({ entries: 1_000, now });
const sachet = `<rss><channel><title>Fixture</title><pubDate>${new Date(now).toUTCString()}</pubDate></channel></rss>`;
const registry = JSON.stringify({
  sources: [
    {
      source: {
        authorityCountry: 'de',
        sourceIsOfficial: true,
        capAlertFeedStatus: 'operating',
        sourceId: 'de-dwd-en',
        memID: '71',
        byLanguage: [{ code: 'en', name: 'Synthetic authority' }],
      },
    },
  ],
});
const capurl = 'de-dwd-en/2026/01/01/00/00/synthetic.xml';
const berlin = JSON.stringify({
  type: 'FeatureCollection',
  features: [{ type: 'Feature', properties: { capurl, mem: '71', areadesc: 'Berlin' } }],
});
const empty = JSON.stringify({ type: 'FeatureCollection', features: [] });
const bulletin = `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
  <identifier>synthetic</identifier><sender>test@example.invalid</sender>
  <sent>${new Date(now - 60_000).toISOString()}</sent><status>Actual</status>
  <msgType>Alert</msgType><scope>Public</scope><info><language>en</language>
  <category>Met</category><event>Test wind</event><urgency>Expected</urgency>
  <severity>Moderate</severity><certainty>Likely</certainty>
  <expires>${new Date(now + 3_600_000).toISOString()}</expires>
  <area><areaDesc>Berlin</areaDesc><polygon>52,13 53,13 53,14 52,14 52,13</polygon></area>
  </info></alert>`;

function fixture(path: string) {
  if (path === '/imd_latest/contents/dist_nowcast_rss.php') return ['imd', imd];
  if (path === '/cap_public_website/rss/rss_west.xml') return ['sachet', sachet];
  if (path === '/json/sources.json') return ['registry', registry];
  if (path === '/f/ows/point-13.405000-52.520000.json') return ['berlin', berlin];
  if (path.startsWith('/f/ows/point-')) return ['other', empty];
  if (path === `/v2/cap-alerts/${capurl}`) return ['bulletin', bulletin];
  throw new Error(`No synthetic response for ${path}`);
}

const env = {
  ASSETS: {
    async fetch(): Promise<Response> {
      throw new Error('Unexpected fallback to static assets');
    },
  },
};
const cities = {
  berlin: 'lat=52.52&lon=13.405&country=DE&name=Berlin',
  kolkata: 'lat=22.5626&lon=88.363&country=IN&admin=West%20Bengal&name=Kolkata',
};

type Scenario = 'cold city burst' | 'staggered polls' | 'synchronized follow-ups';

async function run(scenario: Scenario, requests: number) {
  const burst = scenario === 'cold city burst';
  const followUps = scenario === 'synchronized follow-ups';
  const first = firstWarningPollMs(0);
  const windowMs = followUps ? firstWarningPollMs(1) - first : 60_000;
  // Smoke runs shorten each window in proportion to the cohort size. Keep the same
  // density. The full test never compresses the time between arrivals.
  const scale = smoke ? requests / 25_000 : 1;
  const durationMs = burst ? 0 : windowMs * scale;
  const reads: Record<string, number> = {};
  const statuses: Record<string, number> = {};
  const latency: number[] = [];
  const tasks = new Set<Promise<void>>();
  let peakInFlight = 0,
    inFlight = 0,
    peakReads = 0,
    peakQueued = 0,
    errors = 0;
  let firstError: string | undefined;
  clearWarningCache();
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    const [source, body] = fixture(path);
    reads[source] = (reads[source] ?? 0) + 1;
    peakReads = Math.max(peakReads, activeReads());
    await sleep(providerDelayMs, undefined, { signal: init?.signal ?? undefined });
    peakQueued = Math.max(peakQueued, queuedReads());
    return new Response(body);
  };

  async function poll(index: number, scheduled: number) {
    // Bursts share two cities. Steady traffic adds a distinct point for every fifth viewer.
    const other = !burst && index % 5 === 4;
    const city = index % 2 ? 'kolkata' : 'berlin';
    const query = other
      ? `lat=48.14&lon=${(11.5 + index / 1_000_000).toFixed(6)}&country=DE`
      : cities[city];
    const headers = { 'CF-Connecting-IP': `2001:db8:${index.toString(16)}::1` };
    const request = new Request(`https://stormsignal.invalid/api/alerts?${query}`, { headers });
    const kept: Promise<unknown>[] = [];
    peakInFlight = Math.max(peakInFlight, ++inFlight);
    try {
      const response = await pages.fetch(request, env, {
        waitUntil: (promise) => void kept.push(promise),
      });
      statuses[response.status] = (statuses[response.status] ?? 0) + 1;
      if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
      const body: AlertResult & { servedAt: number } = await response.json();
      if (
        response.headers.get('cache-control') !== 'no-store' ||
        body.status !== 'available' ||
        !(body.servedAt >= body.fetchedAt) ||
        body.alerts.length !== (other ? 0 : 1) ||
        (!other && city === 'berlin' && !body.alerts[0].geometry) ||
        (!other &&
          city === 'kolkata' &&
          (body.checks?.length !== 2 ||
            body.checks.some((check) => check.status !== 'available') ||
            !body.alerts[0].id.startsWith('imd-kolkata:')))
      )
        throw new Error(`Unexpected ${other ? 'point' : city} warning result`);
    } catch (error) {
      errors++;
      firstError ??= String(error);
    } finally {
      // Include queueing before dispatch and JSON decoding. Workers keep waitUntil work alive
      // after the client sees the response, so drain that work outside the latency measurement.
      latency.push(performance.now() - scheduled);
      inFlight--;
      await Promise.all(kept);
    }
  }
  // Randomize independent client timers reproducibly. Retain viewer identity
  // after sorting so repeated cities and unique points can arrive in clusters.
  let state = Number(seed);
  const arrivals = Array.from({ length: requests }, (_, i) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return { i, sample: followUps ? state / 0x100000000 : i / requests };
  });
  if (followUps) arrivals.sort((a, b) => a.sample - b.sample);
  const started = performance.now();
  try {
    // Absolute arrival times prevent a slow handler from quietly reducing the offered load.
    for (const { i, sample } of arrivals) {
      const scheduled =
        started + (followUps ? (firstWarningPollMs(sample) - first) * scale : sample * durationMs);
      while (performance.now() < scheduled) await sleep(Math.max(1, scheduled - performance.now()));
      const task = poll(i, scheduled).finally(() => tasks.delete(task));
      tasks.add(task);
    }
    await Promise.all(tasks);
  } finally {
    globalThis.fetch = original;
  }
  latency.sort((a, b) => a - b);
  const percentile = (p: number) => Math.ceil(latency[Math.ceil(requests * p) - 1]);
  const p95Ms = percentile(0.95),
    p99Ms = percentile(0.99);
  // Hot feeds should survive pressure from thousands of distinct points, but must refresh
  // once the gateway's TTL expires. The registry has its own six-hour lifetime.
  const expectedLiveReads = Math.max(1, Math.ceil(durationMs / LIVE_TTL_MS));
  const cachePassed =
    reads.registry === 1 &&
    (reads.other ?? 0) === (burst ? 0 : requests / 5) &&
    ['berlin', 'bulletin', 'sachet', 'imd'].every((name) => reads[name] === expectedLiveReads);
  const passed =
    errors <= limits.errors &&
    p95Ms <= limits.p95Ms &&
    p99Ms <= limits.p99Ms &&
    pendingReads() === 0 &&
    activeReads() === 0 &&
    queuedReads() === 0 &&
    latency.length === requests &&
    cachePassed;
  return {
    scenario,
    ...(followUps
      ? { seed: Number(seed), firstPollMinMs: first, firstPollMaxExclusiveMs: first + windowMs }
      : {}),
    requests,
    durationMs,
    elapsedMs: Math.ceil(performance.now() - started),
    peakInFlight,
    peakReads,
    peakQueued,
    reads,
    expectedLiveReads,
    cachePassed,
    statuses,
    errors,
    firstError,
    p50Ms: percentile(0.5),
    p95Ms,
    p99Ms,
    maxMs: percentile(1),
    passed,
  };
}

const scenarios = slow
  ? [await run('synchronized follow-ups', 25_000)]
  : [
      await run('cold city burst', smoke ? 50 : 500),
      await run('staggered polls', smoke ? 500 : 25_000),
      await run('synchronized follow-ups', smoke ? 500 : 25_000),
    ];
console.log(
  JSON.stringify(
    {
      runtime: process.version,
      scope: 'In-process Pages API, synthetic providers, no browser, network or CDN',
      providerDelayMs,
      limits,
      scenarios,
    },
    null,
    2,
  ),
);
if (scenarios.some((scenario) => !scenario.passed)) process.exitCode = 1;
