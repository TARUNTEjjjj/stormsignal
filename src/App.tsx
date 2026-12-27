import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Bell,
  Bookmark,
  Check,
  ChevronDown,
  Cloud,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CircleHelp,
  Compass,
  Database,
  Droplets,
  ExternalLink,
  Eye,
  Globe2,
  Layers,
  LocateFixed,
  MapPin,
  Menu,
  Moon,
  Radio,
  RefreshCw,
  Satellite,
  Search,
  ShieldCheck,
  Sun,
  Thermometer,
  TriangleAlert,
  Waves,
  WifiOff,
  Wind,
  X,
} from 'lucide-react';
const WeatherMap = lazy(() => import('./components/WeatherMap'));
const DisasterWatch = lazy(() => import('./components/DisasterWatch'));
// The globe's code loads in Full workspace only, and three.js after it, once WebGL 2 is there.
// Its stylesheet comes with the dashboard (about 4 kB compressed), so the skeleton below is the
// globe's own card at its own size and nothing under it moves when the 3D code arrives.
const GlobeView = lazy(() => import('./components/GlobeView'));
import './components/GlobeView.css';
import OfflineBriefing from './components/OfflineBriefing';
import AtmosphereScene from './components/AtmosphereScene';
import ForecastExplorer from './components/ForecastExplorer';
import { comparisonTimeline, forecastWindow } from './forecast-chart';
import OptionalPanel from './components/OptionalPanel';
import {
  CONNECTION_KEY,
  readConnectionMode,
  networkPolicy,
  alertCheckIsRecent,
  alertToggleDisabled,
  restrictedMode,
  startDashboardClock,
  unexpiredAlerts,
  type ConnectionMode,
} from './connectivity';
import {
  searchPlaces,
  fetchForecast,
  fetchCompactForecast,
  fetchModels,
  fetchAirQuality,
  fetchAlerts,
  weatherLabel,
  clearRequestCache,
} from './data';
import { deriveHazards, getOutlook, FORECAST_STALE_MS } from './risk';
import { localWarningSources, warningSourceFallback } from './warning-sources';
import {
  value,
  finite,
  localTime,
  age,
  readPlaces,
  modelSpread,
  warningTime,
  clockNotice,
} from './presentation';
import { MAX_SAVED_PLACES, toggleSavedPlace, outlookDayLabel, isDaylight } from './presentation';
import { handOverUpdatePlace } from './app-update-guard';
import type { Place, Forecast, ModelForecast, AirQuality, AlertResult, Hour } from './types';
import { placeResourceKey, nextSearchIndex, drawerAfterResize } from './place-navigation';
import { focusableControls } from './focus-trap';
import { canApplyAppUpdate, restoreUpdatePlace } from './app-update-guard';
import { modeChoiceEndsPageAlerts, setBackgroundWork } from './background-work';
import {
  currentResource,
  loadResource,
  type Resource,
  type ResourceLoader,
  type ResourceState,
} from './resource';

const PRESETS: Place[] = [
  {
    id: 'chennai',
    name: 'Chennai',
    country: 'India',
    countryCode: 'IN',
    latitude: 13.0827,
    longitude: 80.2707,
    timezone: 'Asia/Kolkata',
    admin: 'Tamil Nadu',
  },
  {
    id: '5391959',
    name: 'San Francisco',
    country: 'United States',
    countryCode: 'US',
    latitude: 37.77493,
    longitude: -122.41942,
    timezone: 'America/Los_Angeles',
    admin: 'California',
  },
  {
    id: '1275339',
    name: 'Mumbai',
    country: 'India',
    countryCode: 'IN',
    latitude: 19.07283,
    longitude: 72.88261,
    timezone: 'Asia/Kolkata',
    admin: 'Maharashtra',
  },
  {
    id: 'bhubaneswar-odisha',
    name: 'Bhubaneswar (Odisha)',
    country: 'India',
    countryCode: 'IN',
    latitude: 20.2724,
    longitude: 85.8339,
    timezone: 'Asia/Kolkata',
    admin: 'Odisha',
  },
  {
    id: '5128581',
    name: 'New York City',
    country: 'United States',
    countryCode: 'US',
    latitude: 40.71427,
    longitude: -74.00597,
    timezone: 'America/New_York',
    admin: 'New York',
  },
  {
    id: 'miami',
    name: 'Miami',
    country: 'United States',
    countryCode: 'US',
    latitude: 25.7743,
    longitude: -80.1937,
    timezone: 'America/New_York',
    admin: 'Florida',
  },
  {
    id: 'tokyo',
    name: 'Tokyo',
    country: 'Japan',
    countryCode: 'JP',
    latitude: 35.6762,
    longitude: 139.6503,
    timezone: 'Asia/Tokyo',
  },
  {
    id: 'london',
    name: 'London',
    country: 'United Kingdom',
    countryCode: 'GB',
    latitude: 51.5085,
    longitude: -0.1257,
    timezone: 'Europe/London',
  },
];
// City examples from the top three countries in the 2026 WorldRiskIndex.
// The index does not rank these cities or describe current warning conditions.
const RISK_STUDY_LOCATIONS: Place[] = [
  {
    id: '1701668',
    name: 'Manila',
    country: 'Philippines',
    countryCode: 'PH',
    latitude: 14.6042,
    longitude: 120.9822,
    timezone: 'Asia/Manila',
    admin: 'National Capital Region',
  },
  {
    id: '1275004',
    name: 'Kolkata',
    country: 'India',
    countryCode: 'IN',
    latitude: 22.56263,
    longitude: 88.36304,
    timezone: 'Asia/Kolkata',
    admin: 'West Bengal',
  },
  {
    id: '1642911',
    name: 'Jakarta',
    country: 'Indonesia',
    countryCode: 'ID',
    latitude: -6.21462,
    longitude: 106.84513,
    timezone: 'Asia/Jakarta',
    admin: 'Jakarta Special Capital Region',
  },
];
function useResource<T>(
  place: Place,
  revision: number,
  loader: ResourceLoader<T>,
  enabled = true,
): Resource<T> {
  const key = placeResourceKey(place);
  const [state, setState] = useState<ResourceState<T>>({
    data: null,
    loading: true,
    error: null,
    key,
    loader,
  });
  useEffect(
    () => loadResource(place, key, loader, enabled, setState),
    [key, revision, loader, enabled],
  );
  return currentResource(state, key, loader, enabled);
}
function WeatherIcon({
  code,
  size = 24,
  night = false,
}: {
  code: number | null | undefined;
  size?: number;
  night?: boolean;
}) {
  // The icon is the only statement of the condition where it is used, so it is named.
  const label = { role: 'img', 'aria-label': weatherLabel(code) };
  return code == null ? (
    <CircleHelp size={size} {...label} />
  ) : [71, 73, 75, 77, 85, 86].includes(code) ? (
    <CloudSnow size={size} {...label} />
  ) : code >= 95 ? (
    <CloudLightning size={size} {...label} />
  ) : code != null && code >= 51 ? (
    <CloudRain size={size} {...label} />
  ) : code != null && code > 1 ? (
    <Cloud size={size} {...label} />
  ) : night ? (
    <Moon size={size} {...label} />
  ) : (
    <Sun size={size} {...label} />
  );
}
function ErrorNote({ error }: { error: string | null }) {
  return error ? (
    <p className="error-note" role="status">
      <TriangleAlert size={15} />
      {error}
    </p>
  ) : null;
}
function PanelHeader({
  eyebrow,
  title,
  children,
}: {
  eyebrow: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="panel-heading">
      <div>
        <span className="eyebrow">{eyebrow}</span>
        <h2>{title}</h2>
      </div>
      {children}
    </div>
  );
}

/**
 * The globe's card while its code downloads: the frame, stage and notes the card has as it starts,
 * so the loading orb sits where the globe will appear and nothing moves when the code arrives
 * (tests/globe-view.test.ts compares the two). Its notes hold no links: the card replaces them,
 * and a link focused here would drop keyboard focus to the page.
 */
function GlobeSkeleton() {
  return (
    <div className="globe-slot">
      <section className="globe-view is-loading" aria-label="3D globe">
        <div className="globe-frame">
          <div className="globe-stage">
            <div className="globe-viewport">
              <p className="globe-loading" role="status">
                <span className="globe-orb" aria-hidden="true" />
                Loading the 3D globe…
              </p>
            </div>
          </div>
        </div>
        <div className="globe-notes">
          <ul className="globe-legend" aria-label="Globe key">
            <li>
              <span className="globe-key is-selected" aria-hidden="true" />
              Selected place
            </li>
            <li>
              <span className="globe-key is-saved" aria-hidden="true" />
              Saved places
            </li>
            <li>
              <span className="globe-key is-warning" aria-hidden="true" />
              Official warning outline
            </li>
          </ul>
          <p>
            Red outlines appear only for active official warnings supplied with one. No outline here
            does not mean there is no warning. Read warnings &amp; local guidance
          </p>
          <p>
            Satellite imagery, not radar or a live camera, and never a sign that a place is safe.
            <span className="globe-more"> Night is drawn from the sun&rsquo;s position now.</span>
          </p>
          <p className="globe-credit">Imagery: NASA EOSDIS GIBS · loading</p>
        </div>
      </section>
    </div>
  );
}

export default function App() {
  const [place, setPlace] = useState<Place>(() => {
    try {
      return restoreUpdatePlace(sessionStorage, PRESETS[0]);
    } catch {
      return PRESETS[0];
    }
  });
  const [revision, setRevision] = useState(0);
  const [alertRevision, setAlertRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchIndex, setSearchIndex] = useState(-1);
  const [mobileNav, setMobileNav] = useState(false);
  const [narrow, setNarrow] = useState(window.innerWidth <= 800);
  const navigationRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const drawerOpen = narrow && mobileNav;
  useEffect(() => {
    if (!drawerOpen) return;
    const drawer = navigationRef.current;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    drawer?.querySelector<HTMLButtonElement>('.mobile-close')?.focus();
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMobileNav(false);
      }
      if (event.key !== 'Tab' || !drawer) return;
      const items = focusableControls(drawer);
      const first = items[0],
        last = items.at(-1);
      if (
        event.shiftKey &&
        (document.activeElement === first || !drawer.contains(document.activeElement))
      ) {
        event.preventDefault();
        last?.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last || !drawer.contains(document.activeElement))
      ) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', keys);
    return () => {
      document.removeEventListener('keydown', keys);
      document.body.style.overflow = oldOverflow;
      if (menuButtonRef.current?.getClientRects().length) menuButtonRef.current.focus();
    };
  }, [drawerOpen]);
  const [active, setActive] = useState('overview');
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>(() => {
    try {
      return readConnectionMode(localStorage.getItem(CONNECTION_KEY));
    } catch {
      return 'lite';
    }
  });
  const [online, setOnline] = useState(navigator.onLine);
  const policy = networkPolicy(connectionMode, online);
  const lowBandwidth = !policy.extras;
  const [saved, setSaved] = useState<Place[]>(() => {
    try {
      return readPlaces(localStorage.getItem('stormsignal:places'));
    } catch {
      return [];
    }
  });
  // The status message stays until it is dismissed or replaced: a timer could remove it before
  // it is read, and its Dismiss button comes last in the Tab order.
  const [toast, setToast] = useState('');
  const toastBox = useRef<HTMLDivElement>(null);
  const toastShown = toast !== '';
  useEffect(() => {
    // While a message is shown, the page keeps room for the height it covers, and Tab scrolls a
    // focused control above it (html:has(.toast) in styles.css). A longer message wraps onto
    // more lines, so its height is measured.
    const box = toastBox.current;
    if (!box) return;
    const root = document.documentElement.style;
    const observer = new ResizeObserver(() =>
      root.setProperty('--toast-height', `${box.offsetHeight}px`),
    );
    observer.observe(box);
    return () => {
      observer.disconnect();
      root.removeProperty('--toast-height');
    };
  }, [toastShown]);
  const [geoBusy, setGeoBusy] = useState(false);
  // Numbers device-location requests; choosing a place supersedes the one still pending.
  const locationRequest = useRef(0);
  const [now, setNow] = useState(Date.now());
  const [notifications, setNotifications] = useState(false);
  useEffect(() => {
    // Re-read current storage, since other tabs may have changed it again before delivery.
    const sync = (key: string | null) => {
      try {
        if (key === null || key === 'stormsignal:places')
          setSaved(readPlaces(localStorage.getItem('stormsignal:places')));
        if (key !== null && key !== CONNECTION_KEY) return;
        const mode = restrictedMode(connectionMode, localStorage.getItem(CONNECTION_KEY));
        if (mode === connectionMode) return;
        setConnectionMode(mode);
        setQuery('');
        setNotifications(false);
        setToast(
          `Another tab selected ${mode === 'offline' ? 'Offline only' : 'Data saver'}.` +
            (notifications ? ' Page alerts turned off.' : ''),
        );
      } catch {
        // Storage is blocked: keep this window's settings.
      }
    };
    const changed = (event: StorageEvent) => sync(event.key);
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) sync(null);
    };
    window.addEventListener('storage', changed);
    window.addEventListener('pageshow', restored);
    return () => {
      window.removeEventListener('storage', changed);
      window.removeEventListener('pageshow', restored);
    };
  }, [connectionMode, notifications]);
  const [offlineStatus, setOfflineStatus] = useState('Checking offline availability');
  useEffect(() => {
    // Only the updater's own reload reopens this place; any other reload opens the default.
    const handOver = () => {
      try {
        handOverUpdatePlace(window.__appUpdateState, place, sessionStorage);
      } catch {
        // Storage is blocked: the updated page opens the default place.
      }
    };
    window.addEventListener('pagehide', handOver);
    return () => window.removeEventListener('pagehide', handOver);
  }, [place]);
  useEffect(() => {
    window.appUpdateCanReload = () => {
      // Without update checks (Data saver, Offline only) this window never reloads into a new
      // release, so it must not let one take over early either: it waits for the window to close.
      if (!policy.polling) return false;
      try {
        return canApplyAppUpdate(
          { query, searching, geoBusy, drawerOpen, notifications, place },
          sessionStorage,
        );
      } catch {
        return false;
      }
    };
    return () => {
      window.appUpdateCanReload = () => false;
    };
  }, [query, searching, geoBusy, drawerOpen, notifications, place, policy.polling]);
  useEffect(() => {
    // Release checks, the resource library's GitHub check and its offline copy run only where
    // polling is allowed: Full workspace with a connection. A mode change applies at once.
    setBackgroundWork(policy.polling);
    return () => setBackgroundWork(false);
  }, [policy.polling]);
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) {
      setOfflineStatus('Download the kit for offline use');
      return;
    }
    let active = true;
    let timeout: ReturnType<typeof setTimeout>;
    let channel: MessageChannel | undefined;
    const unconfirmed = () => {
      if (active) setOfflineStatus('Offline cache unconfirmed · download the kit');
    };
    const confirmCache = (worker?: ServiceWorker | null) => {
      clearTimeout(timeout);
      channel?.port1.close();
      timeout = setTimeout(unconfirmed, 5000);
      if (!worker) return;
      channel = new MessageChannel();
      channel.port1.onmessage = (event) => {
        if (!active || event.data?.type !== 'STORMSIGNAL_OFFLINE_STATUS') return;
        clearTimeout(timeout);
        setOfflineStatus(
          event.data.ready === true
            ? 'Offline interface and kit saved on this device'
            : 'Offline cache incomplete · download the kit',
        );
        channel?.port1.close();
      };
      worker.postMessage({ type: 'STORMSIGNAL_OFFLINE_STATUS' }, [channel.port2]);
    };
    const controllerChanged = () => confirmCache(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', controllerChanged);
    timeout = setTimeout(unconfirmed, 10000);
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then(() => navigator.serviceWorker.ready)
      .then((registration) => {
        if (active) confirmCache(registration.active);
      })
      .catch(unconfirmed);
    return () => {
      active = false;
      clearTimeout(timeout);
      channel?.port1.close();
      navigator.serviceWorker.removeEventListener('controllerchange', controllerChanged);
    };
  }, []);
  const alerted = useRef(new Set<string>());
  const searchArea = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (searchIndex >= 0)
      searchArea.current
        ?.querySelector(`#city-option-${searchIndex}`)
        ?.scrollIntoView({ block: 'nearest' });
  }, [searchIndex]);
  useEffect(() => {
    // A reconnect must recheck the network, including after a brief offline interval.
    if (!policy.essentials) clearRequestCache();
  }, [policy.essentials]);
  const forecast = useResource<Forecast>(
    place,
    revision,
    lowBandwidth ? fetchCompactForecast : fetchForecast,
    policy.essentials,
  );
  const models = useResource<ModelForecast[]>(place, revision, fetchModels, policy.extras);
  const air = useResource<AirQuality>(place, revision, fetchAirQuality, policy.extras);
  const alerts = useResource<AlertResult>(
    place,
    revision + alertRevision,
    fetchAlerts,
    policy.essentials,
  );
  const tz = forecast.data?.timezone || place.timezone || 'UTC';
  const f = forecast.data;
  const hours = f?.hours.filter((h) => h.time >= now - 1800000) || [];
  const hazards = f ? deriveHazards(f, now) : [];
  const isStale = !!f && (now - f.fetchedAt > FORECAST_STALE_MS || f.fetchedAt > now + 300000);
  const outlook = getOutlook(isStale ? [] : hours, now);
  const alertsRecent = alertCheckIsRecent(alerts.data?.fetchedAt, now, policy.essentials);
  // Expiry is judged on the clock of the source that answered when it states one (clockOffset),
  // otherwise on this device's clock.
  const activeAlerts = alertsRecent ? unexpiredAlerts(alerts.data, now) : [];
  const clockWarning = clockNotice(alerts.data?.clockOffset);
  const spread = models.data
    ? modelSpread(models.data, comparisonTimeline(hours, models.data, 24))
    : null;
  const selectedSaved = saved.some(
    (p) =>
      Math.abs(p.latitude - place.latitude) < 0.01 &&
      Math.abs(p.longitude - place.longitude) < 0.01,
  );
  const currentStale = f ? isStale || now - f.current.time > 2 * 3600000 : false;
  useEffect(() => {
    const resize = () => {
      const isNarrow = window.innerWidth <= 800;
      setNarrow(isNarrow);
      setMobileNav((open) => drawerAfterResize(open, isNarrow));
    };
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(
    () =>
      startDashboardClock(policy.polling, setNow, setOnline, (scope) => {
        if (scope === 'all') setRevision((v) => v + 1);
        else setAlertRevision((v) => v + 1);
      }),
    [connectionMode, online],
  );
  useEffect(() => {
    setSearchIndex(-1);
    setSearchError('');
    if (!policy.essentials || query.trim().length < 2) {
      setResults([]);
      setSearchError('');
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    setResults([]);
    const timer = setTimeout(() => {
      searchPlaces(query.trim(), controller.signal)
        .then((r) => {
          if (controller.signal.aborted) return;
          setResults(r);
          setSearchError(r.length ? '' : 'No matching places. Try a nearby city.');
        })
        .catch((e) => {
          if (!controller.signal.aborted)
            setSearchError(e instanceof Error ? e.message : 'Search unavailable');
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, policy.essentials]);
  useEffect(() => {
    // A press or focus outside the search area closes its results, which would cover what was
    // pressed or focused. Focus that leaves the window lands nowhere, so they stay for its return
    // to the search box; focus that returns anywhere else closes them. An empty list is kept:
    // setting a new one would re-render the dashboard on every focus change.
    const close = (e: Event) => {
      if (searchArea.current && !searchArea.current.contains(e.target as Node)) {
        setQuery('');
        setResults((current) => (current.length ? [] : current));
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('focusin', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('focusin', close);
    };
  }, []);
  useEffect(() => {
    if (
      !notifications ||
      !policy.polling ||
      !alertsRecent ||
      alerts.loading ||
      alerts.error ||
      !alerts.data ||
      alerts.data.status !== 'available' ||
      alerts.data.partial ||
      alerts.data.scope !== 'point' ||
      !('Notification' in window) ||
      Notification.permission !== 'granted'
    )
      return;
    for (const alert of unexpiredAlerts(alerts.data, Date.now())) {
      if (alerted.current.has(alert.id)) continue;
      alerted.current.add(alert.id);
      try {
        new Notification(`${alert.event} · ${place.name}`, {
          body: `${alert.severity} · ${alert.area}. Open StormSignal for official instructions.`,
          tag: alert.id,
        });
      } catch {
        setNotifications(false);
        setToast('Notifications are unavailable in this browser.');
      }
    }
  }, [
    notifications,
    alerts.data,
    alerts.loading,
    alerts.error,
    place.name,
    policy.polling,
    alertsRecent,
  ]);
  function changeConnectionMode(mode: ConnectionMode) {
    // Choosing the mode already in use leaves page alerts on. A real change ends them, and says so.
    const alertsEnd = modeChoiceEndsPageAlerts(connectionMode, mode, notifications);
    // The loader remains enabled across this switch. A long Data saver session may have old data.
    if (connectionMode === 'lite' && mode === 'full') setAlertRevision((v) => v + 1);
    setConnectionMode(mode);
    setQuery('');
    if (alertsEnd) setNotifications(false);
    let notice = alertsEnd ? 'Page alerts turned off. Enable them again in Full workspace.' : '';
    try {
      localStorage.setItem(CONNECTION_KEY, mode);
    } catch {
      const unsaved = 'This setting applies now, but browser storage could not remember it.';
      notice = notice ? `${notice} ${unsaved}` : unsaved;
    }
    // Messages stay until replaced, so a saved choice must also clear an earlier storage warning.
    setToast(notice);
  }
  function selectPlace(p: Place) {
    setPlace(p);
    // A message about the previous place ("Place saved", a location failure) no longer applies.
    setToast('');
    // A late answer to "Use my location" must not replace this choice.
    locationRequest.current += 1;
    setGeoBusy(false);
    setQuery('');
    setResults([]);
    setSearchError('');
    setMobileNav(false);
  }
  function savePlace() {
    try {
      // Merge with what is stored now: another window may have changed the list.
      const { places, dropped } = toggleSavedPlace(
        localStorage.getItem('stormsignal:places'),
        place,
        selectedSaved,
      );
      localStorage.setItem('stormsignal:places', JSON.stringify(places));
      setSaved(places);
      setToast(
        selectedSaved
          ? 'Place removed.'
          : dropped
            ? `Place saved on this device. Up to ${MAX_SAVED_PLACES} places are kept, so the oldest (${dropped.name}) was removed.`
            : 'Place saved on this device.',
      );
    } catch {
      setToast('Device storage is unavailable. The place was not saved.');
    }
  }
  function locate() {
    if (!navigator.geolocation) {
      setToast('Location is unavailable. Search for your city instead.');
      return;
    }
    const request = ++locationRequest.current;
    setGeoBusy(true);
    // A new request supersedes the message about an earlier one that failed.
    setToast('');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (request !== locationRequest.current) return;
        selectPlace({
          id: `geo-${pos.coords.latitude}-${pos.coords.longitude}`,
          name: 'My location',
          country: 'Search a named city for regional alert coverage',
          countryCode: '',
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
        });
        setGeoBusy(false);
      },
      () => {
        if (request !== locationRequest.current) return;
        setGeoBusy(false);
        setToast('Location access failed. Search for a city instead.');
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
    );
  }
  async function enableNotifications() {
    if (notifications) {
      setNotifications(false);
      // Messages stay until replaced: an earlier "Alerts enabled" must not outlive the alerts.
      setToast('Page alerts turned off.');
      return;
    }
    if (!('Notification' in window)) {
      setToast('This browser does not support desktop notifications.');
      return;
    }
    try {
      const allowed = await Notification.requestPermission();
      setNotifications(allowed === 'granted');
      setToast(
        allowed === 'granted'
          ? 'Alerts enabled while this page stays open. Check official channels too.'
          : 'Notification permission was not granted.',
      );
    } catch {
      setToast('Notifications are unavailable.');
    }
  }
  const nav = [
    ['overview', Compass, 'Overview'],
    ['forecast', Activity, 'Forecast lab'],
    ['satellite', Satellite, 'Satellite'],
    ['alerts', ShieldCheck, 'Official alerts'],
    ['regional-reports', Globe2, 'Disaster reports'],
    ['readiness', Bookmark, 'Preparedness'],
    ['offline-briefings', WifiOff, 'Saved briefings'],
    ['sources', Database, 'Data & sources'],
  ] as const;
  return (
    <div className={`app-shell ${lowBandwidth ? 'field-mode' : ''}`}>
      <a className="skip-link" href="#main" inert={drawerOpen}>
        Skip to weather dashboard
      </a>
      <aside
        ref={navigationRef}
        id="side-menu"
        role={drawerOpen ? 'dialog' : undefined}
        aria-modal={drawerOpen || undefined}
        aria-label={drawerOpen ? 'Navigation' : undefined}
        inert={narrow && !mobileNav}
        className={`sidebar ${mobileNav ? 'open' : ''}`}
      >
        <a className="brand" href="#overview" aria-label="StormSignal home">
          <span className="brand-mark">
            <Radio size={25} />
          </span>
          <span>
            storm<span className="brand-light">signal</span>
            <small>WEATHER WITH EVIDENCE</small>
          </span>
        </a>
        <button
          className="mobile-close icon-button"
          aria-label="Close navigation"
          onClick={() => setMobileNav(false)}
        >
          <X />
        </button>
        <div className="nav-label">WORKSPACE</div>
        <nav aria-label="Main navigation">
          {nav
            .filter(
              ([id]) =>
                (policy.extras || !['forecast', 'satellite', 'regional-reports'].includes(id)) &&
                (policy.essentials || id !== 'alerts'),
            )
            .map(([id, Icon, label]) => (
              <a
                key={id}
                href={`#${id}`}
                onClick={() => {
                  setActive(id);
                  setMobileNav(false);
                }}
                className={active === id ? 'active' : ''}
              >
                <Icon size={18} />
                {label}
                {id === 'alerts' && !!activeAlerts.length && (
                  <span className="nav-count">{activeAlerts.length}</span>
                )}
              </a>
            ))}
        </nav>
        <div className="sidebar-divider" />
        {[
          { label: 'Quick locations', places: PRESETS, riskStudy: false },
          { label: 'Risk study locations', places: RISK_STUDY_LOCATIONS, riskStudy: true },
          { label: 'Saved places', places: saved, riskStudy: false },
        ]
          .filter((group) => group.places.length)
          .map((group) => (
            <section className="location-group" aria-label={group.label} key={group.label}>
              <div className="nav-label">
                {group.label.toUpperCase()} <Globe2 size={13} />
              </div>
              {group.riskStudy && (
                <p className="location-context">
                  City examples from the three highest-risk countries in the 2026 WorldRiskIndex.
                </p>
              )}
              <div className="saved-list">
                {group.places.map((p, index) => {
                  const selected =
                    Math.abs(p.latitude - place.latitude) < 0.01 &&
                    Math.abs(p.longitude - place.longitude) < 0.01;
                  return (
                    <button
                      key={p.id}
                      className={selected ? 'current' : ''}
                      aria-pressed={selected}
                      onClick={() => selectPlace(p)}
                    >
                      <MapPin size={14} />
                      <span>
                        {p.name}
                        <small>
                          {p.country}
                          {group.riskStudy && ` · country #${index + 1}`}
                        </small>
                      </span>
                      {selected && <i className="location-dot" />}
                    </button>
                  );
                })}
              </div>
              {group.riskStudy && (
                <details className="location-context risk-context">
                  <summary>About this selection</summary>
                  <p>
                    The index measures long-term national exposure and vulnerability. These cities
                    are examples, not the world's three highest-risk cities. This is separate from
                    live weather warnings.
                  </p>
                  <a
                    href="https://www.welthungerhilfe.org/news/publications/detail/worldriskreport-2026"
                    target="_blank"
                    rel="noreferrer"
                  >
                    WorldRiskReport 2026 ↗
                  </a>
                  <p>
                    Bündnis Entwicklung Hilft / IFHV ·{' '}
                    <a
                      href="https://creativecommons.org/licenses/by/4.0/"
                      target="_blank"
                      rel="noreferrer"
                    >
                      CC BY 4.0
                    </a>
                  </p>
                </details>
              )}
            </section>
          ))}
        <div className="sidebar-bottom">
          <div className="source-stamp">
            <i className="dot mint" /> Open data. Clear limits.
          </div>
          <p>Independent situational awareness. Always follow local authorities.</p>
        </div>
      </aside>
      <div className="workspace" inert={drawerOpen}>
        <header className="topbar">
          <button
            ref={menuButtonRef}
            className="mobile-menu icon-button"
            aria-label="Open navigation"
            aria-controls="side-menu"
            aria-expanded={mobileNav}
            onClick={() => setMobileNav(true)}
          >
            <Menu size={22} />
          </button>
          <div className="breadcrumb">
            Workspace <span aria-hidden="true">/</span> <strong>Weather overview</strong>
          </div>
          <div className="search-area" ref={searchArea}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const selected = results[searchIndex < 0 ? 0 : searchIndex];
                if (!searching && selected) selectPlace(selected);
              }}
              role="search"
            >
              <Search size={17} />
              <input
                aria-label="Search any city"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={query.trim().length >= 2}
                aria-controls="city-search-results"
                aria-activedescendant={
                  results[searchIndex] ? `city-option-${searchIndex}` : undefined
                }
                value={query}
                placeholder="Search any city…"
                disabled={!policy.essentials}
                title={
                  !policy.essentials
                    ? 'Search needs a connection. Use saved or quick locations instead.'
                    : undefined
                }
                onChange={(e) => {
                  setQuery(e.target.value);
                  setResults([]);
                  setSearchIndex(-1);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    setSearchIndex((index) => nextSearchIndex(index, results.length, e.key));
                  }
                  if (e.key === 'Escape') {
                    setQuery('');
                    setResults([]);
                  }
                }}
                autoComplete="off"
              />
              <kbd>↵</kbd>
            </form>
            {query.trim().length >= 2 && (
              // Not a Tab stop (Chrome would make this scrolling box one): arrow keys in the search
              // box reach the options.
              <div className="search-results" aria-live="polite" tabIndex={-1}>
                {searching && <p>Searching places…</p>}
                {searchError && <p>{searchError}</p>}
                <div id="city-search-results" role="listbox" aria-label="Matching cities">
                  {results.map((p, index) => (
                    <button
                      key={p.id}
                      id={`city-option-${index}`}
                      role="option"
                      aria-selected={searchIndex === index}
                      tabIndex={-1}
                      onClick={() => selectPlace(p)}
                    >
                      <MapPin size={16} />
                      <span>
                        {p.name}
                        <small>{[p.admin, p.country].filter(Boolean).join(', ')}</small>
                      </span>
                      <ArrowUpRight size={14} />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <span className="status-tag">
            <i className={`dot ${policy.essentials ? 'mint' : 'amber'}`} />
            {!policy.essentials ? 'OFFLINE MODE' : 'NETWORK AVAILABLE'}
          </span>
          <button
            className="icon-button locate"
            aria-label="Use my location"
            onClick={locate}
            disabled={geoBusy}
          >
            <LocateFixed size={20} />
          </button>
        </header>
        <main id="main">
          <section className="page-heading" id="overview">
            <div>
              <div className="eyebrow location-eyebrow">
                <MapPin size={13} />
                {place.country || 'Selected coordinates'} <span aria-hidden="true"> / </span>
                {localTime(now, tz, { day: '2-digit', month: 'long', year: 'numeric' })}
              </div>
              <h1>
                {place.name}
                <span className="heading-dot">.</span>
              </h1>
              <p>Read the skies. Stay a step ahead.</p>
            </div>
            <div className="heading-actions">
              <button className="secondary-button" onClick={savePlace}>
                <Bookmark size={15} fill={selectedSaved ? 'currentColor' : 'none'} />
                {selectedSaved ? 'Saved' : 'Save place'}
              </button>
              <button
                className="primary-button"
                onClick={() => {
                  if (forecast.loading) return;
                  clearRequestCache();
                  setRevision((x) => x + 1);
                  setNow(Date.now());
                }}
                // Busy, not disabled: a disabled button would drop keyboard focus to the page.
                disabled={!policy.essentials}
                aria-disabled={forecast.loading || undefined}
              >
                <RefreshCw size={15} className={forecast.loading ? 'spin' : ''} />
                {forecast.loading ? 'Updating' : 'Refresh data'}
              </button>
            </div>
          </section>
          <section className="field-controls panel" aria-label="Workspace settings">
            <div className="connection-bar">
              <div className="connection-heading">
                <Radio size={20} />
                <div>
                  <span className="eyebrow">YOUR WORKSPACE</span>
                  <strong>
                    {connectionMode === 'full'
                      ? 'The bigger picture'
                      : connectionMode === 'offline'
                        ? 'Ready without a signal'
                        : 'Light on data. Rich in detail.'}
                  </strong>
                </div>
              </div>
              <div className="connection-options" role="group" aria-label="Connection mode">
                {(
                  [
                    ['lite', 'Data saver'],
                    ['full', 'Full workspace'],
                    ['offline', 'Offline only'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={connectionMode === mode}
                    onClick={() => changeConnectionMode(mode)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <details className="connection-details">
              <summary>
                Connection & offline tools <ChevronDown size={14} />
              </summary>
              <p>
                {connectionMode === 'offline'
                  ? 'Live data requests are paused. Use saved briefings and your emergency kit. External source links still need a connection.'
                  : connectionMode === 'lite'
                    ? 'A small 24-hour forecast and official alert checks. No maps, satellite downloads, extra feeds, or background polling. Refresh when you need an update.'
                    : 'Full workspace with imagery, comparison models, air quality, regional reports, and automatic refreshes.'}
              </p>
              <div className="field-shortcuts">
                {policy.essentials && <a href="#alerts">Official warnings ↓</a>}
                <a href="#offline-briefings">Saved briefings ↓</a>
                <a href="/offline.html">Open emergency kit ↗</a>
                <a href="/offline.html" download="StormSignal-offline-kit.html">
                  Download offline-only kit ↓
                </a>
              </div>
              <p className="field-cache-status" role="status">
                {offlineStatus}. Download the kit before losing service. This app cannot receive new
                warnings offline.
              </p>
            </details>
          </section>
          {!policy.essentials && (
            <div className="wide-notice">
              <WifiOff size={18} />
              <span>
                {online ? 'Offline-only mode is on.' : 'The browser reports no network connection.'}{' '}
                Weather and warnings cannot refresh. Saved material is historical, never an
                all-clear. <a href="/offline.html">Open your emergency kit</a>.
              </span>
            </div>
          )}
          {policy.essentials && (
            <>
              {policy.extras && (
                <OptionalPanel
                  label="3D globe"
                  className="globe-unavailable"
                  onUseEssentials={() => changeConnectionMode('lite')}
                >
                  <Suspense fallback={<GlobeSkeleton />}>
                    <GlobeView
                      place={place}
                      saved={saved}
                      alerts={activeAlerts}
                      clockOffset={alerts.data?.clockOffset}
                      onSelect={selectPlace}
                    />
                  </Suspense>
                </OptionalPanel>
              )}
              <div className="overview-grid">
                <section className="conditions-card" aria-busy={forecast.loading}>
                  <div className="card-kicker">
                    <span>
                      <i className="dot mint" /> CURRENT MODEL ESTIMATE
                    </span>
                    <span>
                      {f
                        ? localTime(f.current.time, tz)
                        : forecast.loading
                          ? 'Loading…'
                          : 'Unavailable'}
                    </span>
                  </div>
                  <AtmosphereScene code={f?.current.code} />
                  {/* No value is shown as plain muted text: in the gradient a dash read as a bar. */}
                  <div
                    className={
                      finite(f?.current.temperature) ? 'temperature' : 'temperature is-missing'
                    }
                  >
                    <span>
                      {value(f?.current.temperature)}
                      <sup>°</sup>
                    </span>
                  </div>
                  <div className="condition-name">
                    {f
                      ? weatherLabel(f.current.code)
                      : forecast.error
                        ? 'Weather unavailable'
                        : 'Getting the forecast…'}
                  </div>
                  <div className="feels">
                    Feels like {value(f?.current.apparent)}°C <span>·</span> {tz}
                  </div>
                  <ErrorNote error={forecast.error} />
                  {currentStale && (
                    <p className="error-note">
                      Weather data is stale. Refresh or check official sources.
                    </p>
                  )}
                  <div className="condition-metrics">
                    <div>
                      <Wind size={17} />
                      <span>
                        Wind
                        <strong>
                          {value(f?.current.wind)} <small>km/h</small>
                        </strong>
                      </span>
                    </div>
                    <div>
                      <Droplets size={17} />
                      <span>
                        Humidity
                        <strong>
                          {value(f?.current.humidity)}
                          <small>%</small>
                        </strong>
                      </span>
                    </div>
                    <div>
                      <CloudRain size={17} />
                      <span>
                        Precipitation
                        {/* Open-Meteo sums current precipitation over the preceding 15 minutes. */}
                        <strong>
                          {value(f?.current.precipitation, 1)}{' '}
                          <small>
                            mm · <span>last 15 min</span>
                          </small>
                        </strong>
                      </span>
                    </div>
                    <div>
                      <Sun size={17} />
                      <span>
                        UV Index
                        <strong>
                          {value(f?.current.uv, 1)}{' '}
                          <small>
                            {f?.current.uv === null || f?.current.uv === undefined
                              ? ''
                              : f.current.uv >= 11
                                ? 'extreme'
                                : f.current.uv >= 8
                                  ? 'very high'
                                  : f.current.uv >= 6
                                    ? 'high'
                                    : f.current.uv >= 3
                                      ? 'moderate'
                                      : 'low'}
                          </small>
                        </strong>
                      </span>
                    </div>
                    {policy.extras && (
                      <div>
                        <Eye size={17} />
                        <span>
                          US AQI
                          <strong>
                            {value(air.data?.usAqi)}{' '}
                            <small>
                              {air.data &&
                              (now - air.data.fetchedAt > 3600000 ||
                                now - air.data.time > 3 * 3600000)
                                ? 'stale'
                                : 'modeled'}
                            </small>
                          </strong>
                        </span>
                      </div>
                    )}
                  </div>
                  {hours.length > 0 && (
                    <div className="condition-horizon">
                      <div className="horizon-heading">
                        <span className="eyebrow">ON THE HORIZON</span>
                        <span>Next available hours</span>
                      </div>
                      <div className="horizon-hours">
                        {hours.slice(0, 3).map((hour) => (
                          <div key={hour.time}>
                            <time dateTime={new Date(hour.time).toISOString()}>
                              {localTime(hour.time, tz, { hour: '2-digit', minute: '2-digit' })}
                              <small>
                                {localTime(hour.time, tz, { day: '2-digit', month: 'short' })}
                              </small>
                            </time>
                            <WeatherIcon
                              code={hour.code}
                              size={24}
                              night={!isDaylight(hour.time, place.latitude, place.longitude)}
                            />
                            <strong>
                              {value(hour.temperature)}
                              <small>°C</small>
                            </strong>
                            <span>
                              {finite(hour.probability)
                                ? `${value(hour.probability)}% precip.`
                                : 'Precip. chance —'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="condition-footer">
                    <span>Fetched {f ? age(f.fetchedAt, now) : '—'}</span>
                    <a href="#sources">
                      Source details <ArrowUpRight size={12} />
                    </a>
                  </div>
                </section>
                <section className="map-card" id="satellite">
                  <div className="map-card-header">
                    <span>
                      <Satellite size={15} />{' '}
                      {policy.extras ? 'SATELLITE EXPLORER' : 'COMPACT FORECAST'}
                    </span>
                    <span className="mono">
                      {place.latitude.toFixed(2)}° / {place.longitude.toFixed(2)}°
                    </span>
                  </div>
                  {policy.extras ? (
                    <OptionalPanel
                      label="Satellite explorer"
                      onUseEssentials={() => changeConnectionMode('lite')}
                    >
                      <WeatherMap
                        place={place}
                        alerts={activeAlerts}
                        clockOffset={alerts.data?.clockOffset}
                        lowBandwidth={lowBandwidth}
                        onSelect={selectPlace}
                      />
                    </OptionalPanel>
                  ) : (
                    <div className="field-forecast" id="forecast">
                      <PanelHeader eyebrow="THE NEXT 24 HOURS" title="Follow the forecast.">
                        <Activity size={21} />
                      </PanelHeader>
                      <p className="forecast-context">Model estimates · {tz}</p>
                      {hours.length ? (
                        <ForecastExplorer
                          key={place.id}
                          hours={forecastWindow(hours, 24)}
                          models={[]}
                          timezone={tz}
                        />
                      ) : (
                        <div className="empty-state">
                          <Activity size={30} />
                          <p>
                            {forecast.loading
                              ? 'Building your forecast timeline…'
                              : 'Forecast unavailable. Use official information and saved material.'}
                          </p>
                        </div>
                      )}
                      <div className="explore-invitation">
                        <span>Want another perspective?</span>
                        <button onClick={() => changeConnectionMode('full')}>
                          Compare models & explore satellite <ArrowUpRight size={14} />
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              </div>
              <section
                className={`signal-strip signal-${outlook.level}`}
                aria-label="Forecast signals"
              >
                <div className="signal-title">
                  <span className="signal-icon">
                    <Activity size={20} />
                  </span>
                  <div>
                    <span className="eyebrow">NEXT 24 HOURS</span>
                    <strong>{f ? outlook.title : 'Forecast pending'}</strong>
                  </div>
                </div>
                <p>
                  {f ? outlook.detail : 'Signals appear once fresh forecast data is available.'}
                </p>
                <a href="#alerts">
                  Check official warnings <ArrowRight size={15} />
                </a>
              </section>
              {policy.extras && (
                <div className="analytics-grid">
                  <section className="panel forecast-panel" id="forecast">
                    <PanelHeader eyebrow="LOOK AHEAD" title="One forecast. Multiple perspectives.">
                      <Layers size={21} />
                    </PanelHeader>
                    {hours.length ? (
                      <ForecastExplorer
                        key={place.id}
                        hours={hours}
                        models={models.data || []}
                        timezone={tz}
                      />
                    ) : (
                      <div className="empty-state">
                        <Activity size={30} />
                        <p>
                          {forecast.loading
                            ? 'Building your forecast timeline…'
                            : 'Forecast unavailable. Try refreshing or choosing another place.'}
                        </p>
                      </div>
                    )}
                    <ErrorNote error={models.error} />
                    <div className="model-note">
                      <Layers size={16} />
                      <p>
                        {spread === null ? (
                          'Model comparison appears when both model forecasts are available.'
                        ) : (
                          <>
                            Up to <strong>{value(spread, 1)}°C</strong> difference between models
                            over the next 24 hours.
                          </>
                        )}{' '}
                        <span>
                          Model spread shows disagreement, not a calibrated confidence interval.
                        </span>
                      </p>
                    </div>
                  </section>
                  <section className="panel outlook-panel">
                    <PanelHeader eyebrow="THE WEEK AHEAD" title="7-day outlook" />
                    <div className="daily-list">
                      {f?.days.map((day, i) => (
                        <div className="day-row" key={day.time}>
                          <span>{outlookDayLabel(day.time, tz, now)}</span>
                          <WeatherIcon code={day.code} size={20} />
                          <span className="day-rain">
                            <Droplets size={11} />
                            {value(day.probability)}%
                          </span>
                          <strong>{value(day.high)}°</strong>
                          <span className="day-low">{value(day.low)}°</span>
                        </div>
                      )) || <p className="muted">Waiting for daily forecast…</p>}
                    </div>
                    <div className="sun-times">
                      <span>
                        <Sun size={16} /> Sunrise{' '}
                        <strong>
                          {f?.days[0]?.sunrise ? localTime(f.days[0].sunrise, tz) : '—'}
                        </strong>
                      </span>
                      <span>
                        <ArrowDown size={16} /> Sunset{' '}
                        <strong>
                          {f?.days[0]?.sunset ? localTime(f.days[0].sunset, tz) : '—'}
                        </strong>
                      </span>
                    </div>
                  </section>
                </div>
              )}
              <div className="safety-grid">
                <section className="panel alerts-panel" id="alerts">
                  <PanelHeader eyebrow="KNOW WHAT’S OFFICIAL" title="Warnings & local guidance">
                    <ShieldCheck size={22} className="mint-text" />
                  </PanelHeader>
                  <div
                    className={`coverage-banner ${!alerts.error && alerts.data?.status === 'available' ? 'available' : ''} ${!alerts.error && alerts.data?.partial ? 'partial' : ''}`}
                  >
                    <Radio size={17} />
                    <div>
                      <strong>
                        {alerts.loading && !alerts.data
                          ? 'Checking official alert coverage…'
                          : !place.countryCode
                            ? 'Official warnings not checked for this point'
                            : alerts.error
                              ? 'Alert feed unavailable'
                              : alerts.data?.status === 'available'
                                ? alerts.data.source
                                : 'Official feed not integrated here'}
                      </strong>
                      <p>
                        {!place.countryCode
                          ? 'Choose a named city from search or quick locations to check official warnings. This is not an all-clear.'
                          : (!alerts.error && alerts.data?.coverage) ||
                            'Do not assume there are no warnings when this feed is unavailable.'}
                      </p>
                    </div>
                  </div>
                  {alerts.data?.scopeLabel && (
                    <p className="warning-scope">
                      <strong>
                        {alerts.data.scope === 'region'
                          ? 'Regional bulletins'
                          : alerts.data.scope === 'country'
                            ? 'Country bulletins'
                            : 'Point lookup'}
                        : {alerts.data.scopeLabel}
                      </strong>
                      {alerts.data.partial && (
                        <span>
                          Incomplete coverage · check the named affected areas and official source.
                        </span>
                      )}
                      {alerts.data.feedUpdatedAt && (
                        <span>
                          Latest bulletin in {alerts.data.checks ? 'checked feeds' : 'feed'}:{' '}
                          {warningTime(alerts.data.feedUpdatedAt, tz, true)}. This is an issue time,
                          not a feed-health guarantee.
                        </span>
                      )}
                    </p>
                  )}
                  <ErrorNote error={alerts.error} />
                  {!!alerts.data?.checks?.length && (
                    <details className="source-checks">
                      <summary>
                        Source checks ·{' '}
                        {alerts.data.checks.filter((check) => check.status === 'available').length}/
                        {alerts.data.checks.length} retrieved
                        {alerts.data.checks.some((check) => check.status !== 'available') &&
                          ' · missing source'}
                      </summary>
                      <p>
                        Retrieval confirms a response, not complete coverage or safe conditions.
                      </p>
                      <ul>
                        {alerts.data.checks.map((check) => (
                          <li key={check.id}>
                            <a href={check.url} target="_blank" rel="noreferrer">
                              {check.name} ↗
                            </a>
                            <strong
                              className={check.status === 'available' ? '' : 'source-missing'}
                            >
                              {check.status === 'available'
                                ? `Retrieved ${age(check.fetchedAt!, now)}`
                                : 'Could not verify'}
                            </strong>
                            <p>{check.coverage}</p>
                            {check.feedUpdatedAt && (
                              <small>
                                Latest source bulletin: {warningTime(check.feedUpdatedAt, tz, true)}
                              </small>
                            )}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {alerts.data &&
                    (alerts.error || (alerts.data.status === 'available' && !alertsRecent)) && (
                      <p className="wide-notice" role="status">
                        {alerts.error
                          ? `Refresh failed · last successful check ${age(alerts.data.fetchedAt, now)}.`
                          : 'This alert check is more than two minutes old.'}{' '}
                        Current warning status is unverified. Refresh data or use the official
                        source; saved briefings remain historical.
                      </p>
                    )}
                  {clockWarning && (
                    <p className="wide-notice" role="status">
                      {clockWarning}
                    </p>
                  )}
                  {activeAlerts.map((alert) => (
                    <details
                      className="official-alert"
                      key={alert.id}
                      open={alert.severity === 'Extreme'}
                    >
                      <summary>
                        <TriangleAlert size={18} />
                        <span>
                          <strong>{alert.event}</strong>
                          <small>
                            {alert.severity} · Bulletin valid to {warningTime(alert.expires, tz)}
                          </small>
                        </span>
                        <ChevronDown size={16} />
                      </summary>
                      <div className="alert-body">
                        <p>{alert.title}</p>
                        <p className="muted">{alert.area}</p>
                        <h3>Official instructions</h3>
                        <p className="preserve-lines">
                          {alert.instruction ||
                            'Read the issuing authority’s full bulletin for instructions.'}
                        </p>
                        <details>
                          <summary>Full description</summary>
                          <p className="preserve-lines">{alert.description}</p>
                        </details>
                        <p className="muted">
                          Issued {warningTime(alert.sent, tz)} · {alert.source}
                        </p>
                        <a href={alert.url} target="_blank" rel="noreferrer">
                          Read official bulletin <ExternalLink size={13} />
                        </a>
                      </div>
                    </details>
                  ))}
                  {alertsRecent &&
                    !alerts.error &&
                    alerts.data?.status === 'available' &&
                    !activeAlerts.length && (
                      <p className="empty-alert">
                        {alerts.data.partial || alerts.data.scope !== 'point'
                          ? 'No bulletins currently in effect were matched in this limited feed. Current warning status is not confirmed; check the official sources below.'
                          : 'No active alerts returned for this point. Conditions can change; this is not an assurance of safety.'}
                      </p>
                    )}
                  <div className="alert-actions">
                    <a
                      className="text-link"
                      href={alerts.data?.officialUrl || warningSourceFallback(place)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Visit official warning source <ArrowUpRight size={15} />
                    </a>
                    <button
                      className="quiet-button"
                      onClick={enableNotifications}
                      disabled={alertToggleDisabled(notifications, alerts.data, policy.polling)}
                    >
                      <Bell size={14} />
                      {notifications ? 'Disable alerts' : 'Enable page alerts'}
                    </button>
                  </div>
                  {!!localWarningSources(place).length && (
                    <div className="regional-warning-links">
                      <span>Check the local authority directly (internet required):</span>
                      {localWarningSources(place).map(({ label, url }) => (
                        <a key={url} href={url} target="_blank" rel="noreferrer">
                          {label} ↗
                        </a>
                      ))}
                    </div>
                  )}
                  <p className="fine-print">
                    Worldwide coverage depends on participating authorities, available CAP feeds and
                    geographic matching. Regional bulletins are not automatic warnings for every
                    city in the region.{' '}
                    <a href="https://severeweather.wmo.int/" target="_blank" rel="noreferrer">
                      Open WMO's global warning map ↗
                    </a>
                  </p>
                  <p className="fine-print">
                    Notifications work only while this page is open, on supported browsers. Not an
                    emergency dispatch service.{' '}
                    {policy.polling
                      ? 'Alert feeds refresh every minute while visible.'
                      : 'Data saver pauses automatic checks and notifications. Use Refresh data for another check.'}
                    {alerts.data && <> Last checked {age(alerts.data.fetchedAt, now)}.</>}
                    {alerts.data?.partial && (
                      <> Page notifications are disabled for incomplete or regional feeds.</>
                    )}
                  </p>
                </section>
                <section className="panel hazards-panel">
                  <PanelHeader
                    eyebrow="FORECAST-BASED INDICATORS"
                    title="What deserves a closer look"
                  />
                  <p className="section-intro">
                    Transparent weather thresholds, separate from official warning levels.
                  </p>
                  {hazards.length ? (
                    <div className="hazard-list">
                      {hazards.map((h) => (
                        <div className={`hazard-item ${h.level}`} key={h.kind}>
                          <span className="hazard-symbol">
                            {h.kind === 'rain' ? (
                              <CloudRain size={18} />
                            ) : h.kind === 'snow' ? (
                              <CloudSnow size={18} />
                            ) : h.kind === 'wind' ? (
                              <Wind size={18} />
                            ) : h.kind === 'thunder' ? (
                              <CloudLightning size={18} />
                            ) : (
                              <Thermometer size={18} />
                            )}
                          </span>
                          <div>
                            <strong>{h.title}</strong>
                            <p>{h.detail}</p>
                            <small>
                              {localTime(h.time, tz, {
                                weekday: 'short',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </small>
                          </div>
                          <span className="hazard-level">{h.level}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="no-hazards">
                      <Eye size={22} />
                      <p>
                        {f
                          ? 'No configured thresholds crossed in the next 24 hours, or data is stale or incomplete. This does not mean conditions are safe.'
                          : 'Fresh forecast data is needed to calculate these indicators.'}
                      </p>
                    </div>
                  )}
                  <a href="#sources" className="text-link">
                    How these signals work <ArrowUpRight size={14} />
                  </a>
                </section>
              </div>
            </>
          )}
          <OfflineBriefing
            place={place}
            forecast={f}
            alerts={alerts.data}
            now={now}
            offline={!policy.essentials}
            canSave={policy.essentials && !forecast.loading && !!f && !isStale}
            onSelectPlace={selectPlace}
          />
          {policy.extras && (
            <OptionalPanel
              label="Regional reports"
              onUseEssentials={() => changeConnectionMode('lite')}
            >
              <DisasterWatch place={place} />
            </OptionalPanel>
          )}
          <section className="preparedness-banner" id="readiness">
            <div className="preparedness-art">
              <ShieldCheck size={46} />
              <span className="orbit one" />
              <span className="orbit two" />
            </div>
            <div>
              <span className="eyebrow">PREPARE BEFORE THE WARNING</span>
              <h2>A plan is more useful than a prediction.</h2>
              <p>
                Build your emergency kit, communication plan, and offline checklist. Follow local
                authorities when a warning is issued.
              </p>
            </div>
            <a className="primary-button" href="/offline.html">
              Open offline emergency kit <ArrowUpRight size={16} />
            </a>
          </section>
          <section className="panel sources-panel" id="sources">
            <PanelHeader
              eyebrow="THE EVIDENCE BEHIND THE SCREEN"
              title="Know the source. Know the limits."
            >
              {/* A switch: its name stays "Data saver" and its state is aria-pressed, shown by a
                  check and the teal ring, so it is never read as "Data saver on, pressed". */}
              <button
                className={`quiet-button ${connectionMode === 'lite' ? 'enabled' : ''}`}
                aria-pressed={connectionMode === 'lite'}
                onClick={() => changeConnectionMode(connectionMode === 'lite' ? 'full' : 'lite')}
              >
                <WifiOff size={15} />
                Data saver
                {connectionMode === 'lite' && <Check size={14} />}
              </button>
            </PanelHeader>
            <div className="sources-grid">
              <div>
                <span className="source-index">01 / FORECAST</span>
                <h3>Open-Meteo + national models</h3>
                <p>
                  Current conditions are model estimates. Hourly forecasts and two-model comparisons
                  are not direct station observations. Forecasts update as providers publish new
                  runs.
                </p>
                <a href="https://open-meteo.com/en/docs" target="_blank" rel="noreferrer">
                  Open-Meteo documentation <ArrowUpRight size={13} />
                </a>
                <small>
                  Weather data: CC BY 4.0 · {f ? `Fetched ${age(f.fetchedAt, now)}` : 'Unavailable'}
                </small>
              </div>
              <div>
                <span className="source-index">02 / SATELLITE</span>
                <h3>NASA GIBS & satellite partners</h3>
                <p>
                  Regional geostationary infrared imagery shows cloud-top temperatures. Global daily
                  imagery shows reflected sunlight. Capture times, gaps, and coverage are shown on
                  the map.
                </p>
                <a
                  href="https://nasa-gibs.github.io/gibs-api-docs/access-basics/"
                  target="_blank"
                  rel="noreferrer"
                >
                  About NASA GIBS <ArrowUpRight size={13} />
                </a>
                <small>Imagery is not a rainfall or ground-damage map.</small>
              </div>
              <div>
                <span className="source-index">03 / ALERTS & AIR</span>
                <h3>Official bulletins. Explicit coverage.</h3>
                <p>
                  Official bulletins: US NWS; direct PAGASA and BMKG CAP feeds; IMD Kolkata district
                  nowcasts; India NDMA SACHET regional feeds; and participating authorities through
                  WMO SWIC. Global coverage is incomplete. Air quality is CAMS modeled data via
                  Open-Meteo (CAMS European ENSEMBLE in Europe, CAMS global forecasts elsewhere); it
                  can miss local pollution spikes.
                </p>
                <a
                  href="https://www.weather.gov/documentation/services-web-api"
                  target="_blank"
                  rel="noreferrer"
                >
                  NWS documentation <ArrowUpRight size={13} />
                </a>
                <small>
                  AQI:{' '}
                  {air.data
                    ? `${value(air.data.usAqi)} · estimate at ${localTime(air.data.time, tz)}`
                    : 'unavailable'}
                </small>
                <ErrorNote error={air.error} />
              </div>
            </div>
            <details className="method-details">
              <summary>
                Thresholds, privacy & responsible use <ChevronDown size={16} />
              </summary>
              <div>
                <p>
                  Signals use fixed screening thresholds, not a validated impact model. Terrain,
                  drainage, buildings, vulnerability, and local warnings determine actual risk.
                  Model disagreement is not a probability of danger.
                </p>
                <p>
                  Elevated / high screening thresholds: hourly precipitation 5 / 15 mm (rain,
                  showers and snow as liquid water; a separate snow signal when the hour's forecast
                  code is snow); wind gusts 50 / 75 km/h; feels-like temperature 35 / 40 °C; air
                  temperature −5 / −15 °C; UV index 6 / 8. Thunderstorm forecast code 95 is
                  elevated; codes 96, 97 and 99 are high. These are application indicators, not
                  official warning levels or safe limits.
                </p>
                <p>
                  City search uses GeoNames via Open-Meteo. Searches, selected coordinates, and your
                  IP address are sent to the relevant weather, imagery, geocoding, and map
                  providers. In Full workspace, the dashboard also reads the resource library's
                  collection from GitHub about every 15 minutes. Device location is requested only
                  when you choose it. Saved places and checklist progress stay in this browser. No
                  accounts, ads, or analytics. Interface uses system fonts without font downloads.
                  Offline briefings and emergency plans stay on your device until you download or
                  share them.{' '}
                  <button
                    className="text-button"
                    onClick={() => {
                      try {
                        localStorage.removeItem('stormsignal:places');
                        setSaved([]);
                        setToast('Saved places cleared.');
                      } catch {
                        setToast('Browser storage is unavailable.');
                      }
                    }}
                  >
                    Clear saved places
                  </button>
                  .
                </p>
                <p>
                  This noncommercial open-source edition relies on free provider quotas and has no
                  availability guarantee. Data gaps never mean safety. Use local emergency
                  authorities for decisions.
                </p>
              </div>
            </details>
          </section>
          <footer className="footer">
            <a href="/resources/">Open-source resources ↗</a>
            <a href="/offline.html" className="offline-status">
              {offlineStatus}
            </a>
            <span>
              <Radio size={16} /> stormsignal{' '}
              <small>Independent weather situational awareness</small>
            </span>
          </footer>
        </main>
      </div>
      {toast && (
        <div className="toast" role="status" ref={toastBox}>
          <Check size={16} />
          {toast}
          <button className="icon-button" onClick={() => setToast('')} aria-label="Dismiss message">
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
