import type { AlertResult, AlertSourceCheck, Place, WeatherAlert } from '../src/types.ts';
import { CAP_MESSAGE_KEY, type CapWeatherAlert } from './cap.ts';
import { requestText } from './http.ts';
import { createGlobalAlertAdapter } from './global.ts';
import { fetchIndiaAlerts } from './india.ts';
import { createNationalAlertAdapter } from './national.ts';
import { createKolkataAlertAdapter, supportsKolkata } from './kolkata.ts';
import { warningSourceFallback } from '../src/warning-sources.ts';

interface SourceResult extends AlertResult {
  alerts: CapWeatherAlert[];
  excludedCapKeys?: string[];
  revokedCapKeys?: string[];
  upcomingDocuments?: number;
  upcomingAt?: number;
}
type Loader = (place: Place, signal?: AbortSignal) => Promise<SourceResult>;
interface SourceSpec {
  id: string;
  name: string;
  url: string;
  load: Loader;
}

/**
 * Each source must settle before the gateway's 18-second deadline (router.ts). Otherwise one
 * slow feed aborts the whole check and discards the other source's verified warnings. This is
 * longer than the direct national (14 s), WMO (16 s) and SACHET (16.75 s, below) checks' own
 * budgets, which return the documents they verified in time.
 */
export const SOURCE_DEADLINE_MS = 17_000;

/** Run one source under its own deadline; the caller's cancellation still applies. */
async function bounded(
  load: Loader,
  place: Place,
  signal: AbortSignal | undefined,
  deadlineMs: number,
): Promise<SourceResult> {
  const controller = new AbortController();
  const stop = () => controller.abort(signal?.reason);
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(
    () => controller.abort(new Error('The warning source did not answer in time.')),
    deadlineMs,
  );
  let release = () => {};
  // A loader that ignores its signal still settles at the deadline.
  const expired = new Promise<never>((_resolve, reject) => {
    const fail = () => reject(controller.signal.reason);
    controller.signal.addEventListener('abort', fail, { once: true });
    release = () => controller.signal.removeEventListener('abort', fail);
  });
  try {
    return await Promise.race([load(place, controller.signal), expired]);
  } finally {
    clearTimeout(timer);
    release();
    signal?.removeEventListener('abort', stop);
  }
}

export function createLocalAlertAdapter(
  dependencies: {
    national: Loader;
    global: Loader;
    kolkata: Loader;
    india: Loader;
  },
  options: { deadlineMs?: number } = {},
) {
  const deadlineMs = Math.min(
    Math.max(options.deadlineMs ?? SOURCE_DEADLINE_MS, 1),
    SOURCE_DEADLINE_MS,
  );
  return async (place: Place, signal?: AbortSignal): Promise<AlertResult> => {
    signal?.throwIfAborted();
    const kolkata = supportsKolkata(place);
    const country = place.countryCode.toUpperCase();
    if (!kolkata && country !== 'PH' && country !== 'ID')
      throw new Error('Direct local coverage is not configured for this place.');
    const authority = country === 'PH' ? 'PAGASA' : 'BMKG';
    const specs: SourceSpec[] = kolkata
      ? [
          {
            id: 'imd-kolkata',
            name: 'IMD Kolkata district nowcasts · direct',
            url: 'https://mausam.imd.gov.in/kolkataums/district_nowcast_kolums.php',
            load: dependencies.kolkata,
          },
          {
            id: 'sachet',
            name: 'NDMA SACHET · West Bengal regional feed',
            url: 'https://sachet.ndma.gov.in/',
            load: dependencies.india,
          },
        ]
      : [
          {
            id: 'national',
            name: `${authority} CAP feed · direct`,
            url: warningSourceFallback(place),
            load: dependencies.national,
          },
          {
            id: 'wmo',
            name: `${authority} via WMO SWIC · supplementary`,
            url: 'https://severeweather.wmo.int/',
            load: dependencies.global,
          },
        ];
    const results = await Promise.allSettled(
      specs.map((spec) => bounded(spec.load, place, signal, deadlineMs)),
    );
    signal?.throwIfAborted();
    const available: Array<{ spec: SourceSpec; result: SourceResult }> = [];
    const checks: AlertSourceCheck[] = results.map((item, index) => {
      const spec = specs[index];
      if (item.status === 'fulfilled') {
        const result = item.value;
        if (result.status === 'available') available.push({ spec, result });
        return {
          id: spec.id,
          name: spec.name,
          url: spec.url,
          status: result.status,
          fetchedAt: result.fetchedAt,
          feedUpdatedAt: result.feedUpdatedAt ?? null,
          coverage: result.coverage,
        };
      }
      return {
        id: spec.id,
        name: spec.name,
        url: spec.url,
        status: 'unavailable',
        fetchedAt: null,
        coverage:
          'This source could not be reached or validated. Its warnings may be missing; check the authority directly.',
      };
    });
    if (!available.length) throw new Error('Neither official warning source could be verified.');
    const primary = available.find(({ spec }) => spec.id === specs[0].id)?.result;
    const revoked = new Set(available.flatMap(({ result }) => result.revokedCapKeys ?? []));
    const excluded = new Set(primary?.excludedCapKeys);
    const alerts = new Map<string, WeatherAlert>();
    const content = new Set<string>();
    const now = Date.now();
    // A source's matched bulletins that take effect later are named here with the earliest time,
    // not only in its check: a saved briefing keeps this text but not the source checks.
    let later = available.some(({ result }) => (result.upcomingDocuments ?? 0) > 0);
    const laterTimes = available.flatMap(({ result }) =>
      result.upcomingDocuments && result.upcomingAt !== undefined ? [result.upcomingAt] : [],
    );
    for (const { spec, result } of available) {
      for (const alert of result.alerts) {
        const messageKey = alert[CAP_MESSAGE_KEY];
        if (alert.expires <= now || (messageKey !== undefined && revoked.has(messageKey))) continue;
        if (alert.effective > now) {
          later = true;
          laterTimes.push(alert.effective);
          continue;
        }
        // A directly inspected document (including an expired, cancelled or nonmatching one)
        // takes precedence over an indexed copy, even when it has no displayed alert. The direct
        // adapter omits current documents it could not evaluate for lack of polygon/circle.
        if (spec.id === 'wmo' && messageKey !== undefined && excluded.has(messageKey)) continue;
        // Some BMKG documents regenerate their identifier while preserving the entire bulletin.
        // Only exact authority/text/area/validity matches collapse; never normalize arbitrary IDs.
        const fingerprint = JSON.stringify([
          alert.source,
          alert.event,
          alert.severity,
          alert.title,
          alert.sent,
          alert.effective,
          alert.expires,
          alert.area,
          alert.description,
          alert.instruction,
        ]);
        if (!alerts.has(alert.id) && !content.has(fingerprint)) {
          alerts.set(alert.id, alert);
          content.add(fingerprint);
        }
      }
    }
    const severity: Record<string, number> = {
      Extreme: 0,
      Severe: 1,
      Moderate: 2,
      Minor: 3,
      Unknown: 4,
    };
    const ordered = [...alerts.values()].sort(
      (a, b) => (severity[a.severity] ?? 4) - (severity[b.severity] ?? 4) || b.sent - a.sent,
    );
    const published = available
      .map(({ result }) => result.feedUpdatedAt)
      .filter((v): v is number => typeof v === 'number' && v <= now);
    const failed = checks.filter((check) => check.status !== 'available').length;
    return {
      status: 'available',
      alerts: ordered.slice(0, 30),
      fetchedAt: Math.min(...available.map(({ result }) => result.fetchedAt)),
      source: failed
        ? `${available[0].result.source} · other source unavailable`
        : kolkata
          ? 'IMD district nowcasts + NDMA SACHET'
          : `${authority} direct + WMO SWIC`,
      officialUrl: specs[0].url,
      scope: kolkata ? 'region' : 'point',
      scopeLabel: kolkata ? 'Kolkata district + West Bengal' : place.name,
      partial: true,
      feedUpdatedAt: published.length ? Math.max(...published) : null,
      checks,
      coverage:
        (kolkata
          ? 'Direct IMD district nowcasts are checked alongside West Bengal regional SACHET bulletins. Read each bulletin’s affected area; regional notices do not automatically apply to Kolkata.'
          : `Direct ${authority} bulletins are checked alongside WMO’s mapped copies. Only warnings whose original boundaries cover this point are matched by the direct feed.`) +
        ` Coverage remains incomplete. ${failed ? `${failed} of ${checks.length} sources could not be verified. ` : ''}Each feed contains a bounded selection of bulletins. An empty list is not an all-clear.` +
        (later
          ? ` Some checked bulletins take effect later and are not listed as current warnings yet${laterTimes.length ? `; the earliest takes effect at ${new Date(Math.min(...laterTimes)).toISOString()}` : ''}.`
          : '') +
        (ordered.length > 30
          ? ' Additional bulletins were omitted from this bounded response.'
          : ''),
    };
  };
}

export function localSources(read: typeof requestText) {
  return createLocalAlertAdapter({
    national: createNationalAlertAdapter(read),
    global: createGlobalAlertAdapter(read),
    kolkata: createKolkataAlertAdapter(read),
    // SACHET stops a quarter second before the source deadline and returns what it verified.
    india: (place, signal) =>
      fetchIndiaAlerts(place, { signal, deadlineMs: SOURCE_DEADLINE_MS - 250, request: read }),
  });
}

export const fetchLocalAlerts = localSources(requestText);
