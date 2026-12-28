# Street detail and load testing

The Full workspace globe keeps its WebGL probe and NASA layers. An explicit approach to the surface loads MapLibre and its local module worker. The centre and metres per pixel at the globe's closest distance set the starting camera. Automatic rotation does not change the selected place. A manual turn uses the new camera centre. The Buildings shortcut goes straight to the selected place at zoom 16.7. The separate satellite timeline retains its native weather resolution.

## Map coverage

[OpenFreeMap Liberty](https://openfreemap.org/quick_start/) supplies vector tiles, icons and glyphs with [OpenMapTiles](https://openmaptiles.org/docs/schema/#building) and [OpenStreetMap](https://www.openstreetmap.org/copyright) attribution. At zoom 14 and above, the renderer uses mapped footprints and the dataset's render heights. These are simplified shapes. Heights may be estimated, with a 3 m fallback for missing values. A higher zoom enlarges available data. It cannot recover unmapped buildings. The street projection stops at 85° latitude. The map keeps its warning outlines separate from buildings and shows only supplied, unexpired polygons. A map tap selects a coordinate without an inferred country. Choose a named city for country-specific warnings.

The default public endpoint has no contracted capacity. For sustained traffic, set VITE_LAND_STYLE at build time to a compatible public style including the building-3d layer. Serve the style, tiles, glyphs and sprites together from a provisioned CDN, preserve attribution and enable cross-origin access. Do not add secrets to the style or browser environment. Check the full pipeline on a staging host, including cold caches and mobile clients.

## How to measure the warning API

Run `npm run test:load -- --smoke` for a quick check or `npm run test:load` for the full profile. The production Pages request handler runs in one Node process with simulated feeds and a 100 ms delay per upstream read. No requests reach public providers. The full profile starts each scenario with empty caches.

| Scenario                | Requests | Arrival window | What it measures                                                                                                |
| ----------------------- | -------: | -------------- | --------------------------------------------------------------------------------------------------------------- |
| Cold city burst         |      500 | Simultaneous   | Shared reads for Berlin and Kolkata                                                                             |
| Staggered polls         |   25,000 | 60 seconds     | Steady traffic at about 417 checks per second and refresh after the feed cache expires                          |
| Synchronized follow-ups |   25,000 | 35 seconds     | Dashboards opened together with the same first-poll timing function as the browser, about 714 checks per second |

For the two larger scenarios, four in five requests use Berlin or Kolkata. The rest query distinct points. The follow-up scenario samples independently generated timer offsets across the client's random delay from 25 to 60 seconds. It omits the initial 25 seconds of waiting and sends every check to the handler, including checks a browser might satisfy from its own cache. Subsequent automatic checks retain each tab's offset. The smoke test shortens the windows in proportion to its smaller cohorts. Checks cover decoded content, geometry, age, upstream reads and cleanup. Unexpected responses, a p95 over 500 ms or a p99 over one second fail the test.

Run `npm run test:load -- --slow` to repeat the synchronized follow-ups with 300 ms per simulated read. The default seed of 31 clusters 111 distinct point queries into the first 600 ms of the window. Use `npm run test:load -- --slow --seed 457` to exercise another cluster. Check `peakReads` and `peakQueued` alongside latency, response validation and the final count of outstanding requests.

### How the gateway handles bursts

Each instance has 32 read slots. A validated WMO point index with a body limit of 250 KB or less uses half a slot. The gateway admits up to 48 active point reads, leaving space for eight full-sized reads when point traffic reaches its limit. Identical queries share one read. Up to 96 more distinct point queries can wait for at most 700 ms. These queued lookups only start an upstream read once capacity becomes available. If every caller leaves while a query waits, the gateway drops it. When capacity is exhausted, the gateway reports an unavailable source and does not use stale warnings.

### Before a high-traffic release

These checks do not simulate 25,000 simultaneous first visits, real devices, clustered retries or production edge routing. Slower providers and more distinct points can still exhaust the read and queue limits in an instance. Test these conditions on authorized staging infrastructure with controlled upstreams. Measure source freshness, dropped checks, throttling, cache hits across regions, Worker CPU and device graphics memory. Roll back if warning freshness or availability degrades.

The warning gateway does not cover weather, search, air quality, imagery, vector tiles or disaster feeds. A cold Full workspace visit can issue four direct Open-Meteo calls for the forecast, two comparison models and air quality. At 25,000 cold visits that can mean 100,000 calls before any searches. Confirm provider agreements and quotas, implement server-side access where required, configure provisioned map hosting and check the [Worker CPU budget and provider limits](deployment.md). Keep paid credentials out of browser builds. Avoid load-testing public services.

## How to measure warm visits

After `npm run build`, run `node scripts/check-capacity.mjs dist`. A local HTTP responder revalidates the built HTML and serves the release marker for 25,000 visits, with 99% current page validators and at most 24 requests in flight. This assumes that the browser already has immutable assets. The test omits tile downloads, graphics, network costs and live APIs.

A dashboard with a local resource catalog waits up to 30 seconds before checking GitHub for updates. Subsequent automatic checks wait 15 minutes plus up to 30 seconds. Manual checks and warning updates run independently. The optional local resource API shares reads, bounds cached results and uses ETags for conditional requests.
