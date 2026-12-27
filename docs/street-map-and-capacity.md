# Street detail and load testing

The Full workspace globe keeps its WebGL probe and NASA layers. An explicit approach to the surface loads MapLibre and its local module worker. The centre and metres per pixel at the globe's closest distance set the starting camera. Automatic rotation does not change the selected place. A manual turn uses the new camera centre. The Buildings shortcut goes straight to the selected place at zoom 16.7. The separate satellite timeline retains its native weather resolution.

## Map coverage

[OpenFreeMap Liberty](https://openfreemap.org/quick_start/) supplies vector tiles, icons and glyphs with [OpenMapTiles](https://openmaptiles.org/docs/schema/#building) and [OpenStreetMap](https://www.openstreetmap.org/copyright) attribution. At zoom 14 and above, the renderer uses mapped footprints and the dataset's render heights. These are simplified shapes. Heights may be estimated, with a 3 m fallback for missing values. A higher zoom enlarges available data. It cannot recover unmapped buildings. The street projection stops at 85° latitude. The map keeps its warning outlines separate from buildings and shows only supplied, unexpired polygons. A map tap selects a coordinate without an inferred country. Choose a named city for country-specific warnings.

The default public endpoint has no contracted capacity. For sustained traffic, set VITE_LAND_STYLE at build time to a compatible public style including the building-3d layer. Serve the style, tiles, glyphs and sprites together from a provisioned CDN, preserve attribution and enable cross-origin access. Do not add secrets to the style or browser environment. Check the full pipeline on a staging host, including cold caches and mobile clients.

## How to measure the warning API

Run `npm run test:load -- --smoke` for a quick check or `npm run test:load` for the full profile. The production Pages request handler runs in one Node process with simulated feeds and 100 ms latency per upstream read. No requests reach public providers. The first stage starts 500 checks together. The second models 25,000 open dashboards polling once per minute, evenly spaced at about 417 requests per second. Four in five use Berlin or Kolkata and the rest query distinct points. The checks include decoded response content, geometry, age, network read counts, refresh after cache expiry and cleanup. The test fails on any unexpected response, p95 over 500 ms or p99 over one second.

This is a repeatable local regression test. It does not establish simultaneous browser capacity. Forecast, geocoding, NASA, tile and disaster-feed traffic bypass this handler. Before serving that audience, provision provider agreements and Worker CPU, measure cache hit rates across regions, and use an authorized staging environment with controlled upstreams. Test joins, reconnects, diverse locations, latency and missing feeds. Check dropped requests, throttling, source freshness, bandwidth and GPU memory during a sustained peak. Avoid load-testing public services. Roll back the release if warning freshness or availability degrades.

## How to measure warm visits

After `npm run build`, run `node scripts/check-capacity.mjs dist`. A local HTTP responder revalidates the built HTML and serves the release marker for 25,000 visits, with 99% current page validators and at most 24 requests in flight. This assumes that the browser already has immutable assets. The test omits tile downloads, graphics, network costs and live APIs.

A dashboard with a local resource catalog waits up to 30 seconds before checking GitHub for updates. Subsequent automatic checks wait 15 minutes plus up to 30 seconds. Manual checks and warning updates run independently. The optional local resource API shares reads, bounds cached results and uses ETags for conditional requests.
