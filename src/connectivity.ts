import type { AlertResult, WeatherAlert } from './types';

export type ConnectionMode = 'lite' | 'full' | 'offline';
export const CONNECTION_KEY = 'stormsignal:connection-mode';

export function readConnectionMode(value: string | null): ConnectionMode {
  return value === 'full' || value === 'offline' ? value : 'lite';
}

/** Other tabs can reduce traffic, but only a deliberate choice in this tab may increase it.
 * In particular, an offline page must never resume sharing its selected point on a storage event. */
export function restrictedMode(current: ConnectionMode, stored: string | null): ConnectionMode {
  const next = readConnectionMode(stored);
  return current === 'offline' || next === 'full' ? current : next;
}

/** Fail closed when offline. The browser's online signal is not proof of reachability. */
export function networkPolicy(mode: ConnectionMode, online: boolean) {
  const essentials = online && (mode === 'lite' || mode === 'full');
  return {
    essentials,
    extras: essentials && mode === 'full',
    polling: essentials && mode === 'full',
  };
}

/**
 * Start the dashboard clock: `tick` receives the time at once and then every `period`, and `poll`
 * runs on each periodic tick. A restart (the clock restarts on every connection-mode change) reports
 * the time immediately, so a check that completes before the next periodic tick is never judged
 * against a reading from before the restart. Returns the function that stops the clock.
 */
export function startClock(
  tick: (now: number) => void,
  poll: () => void,
  period = 60_000,
): () => void {
  tick(Date.now());
  const timer = setInterval(() => {
    tick(Date.now());
    poll();
  }, period);
  return () => clearInterval(timer);
}

// Wait through the gateway request's 25-second client timeout before starting the
// automatic cadence. A valid response still in the 30-second browser cache is reused.
// The load test uses the same offsets to model dashboards opened at the same time.
export function firstWarningPollMs(sample: number): number {
  return 25_000 + Math.floor(sample * 35_000);
}

/** Initial loads and reconnects are handled by the resource effects. Keep one cadence
 * after the first staggered tick: a weather revision also loads warnings. */
export function startDashboardClock(
  polling: boolean,
  tick: (now: number) => void,
  connection: (online: boolean) => void,
  refresh: (scope: 'warnings' | 'all') => void,
): () => void {
  const visible = () => document.visibilityState === 'visible';
  let last = Date.now();
  let count = 0;
  const poll = () => {
    if (!polling || !navigator.onLine || !visible()) return;
    last = Date.now();
    refresh(++count % 15 === 0 ? 'all' : 'warnings');
  };
  const start = () => {
    if (!polling) return startClock(tick, poll);
    tick(Date.now());
    let stop: (() => void) | undefined;
    const first = setTimeout(() => {
      stop = startClock(tick, poll);
      poll();
    }, firstWarningPollMs(Math.random()));
    return () => {
      clearTimeout(first);
      stop?.();
    };
  };
  let stop = start();
  const update = () => {
    // React enables the loaders on reconnection. Wait for a background tab to be shown first.
    if (!navigator.onLine || visible()) connection(navigator.onLine);
    tick(Date.now());
  };
  const resume = () => {
    if (!visible()) return;
    update();
    if (!polling || !navigator.onLine) return;
    const now = Date.now();
    // A quick tab switch, or pageshow followed by visibilitychange, must not cancel a check.
    if (now >= last && now - last < 30_000) return;
    last = now;
    count = 0;
    stop();
    stop = start();
    refresh('all');
  };
  const restored = (event: PageTransitionEvent) => {
    if (event.persisted) resume();
  };
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('pageshow', restored);
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  return () => {
    stop();
    document.removeEventListener('visibilitychange', resume);
    window.removeEventListener('pageshow', restored);
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  };
}

export function alertCheckIsRecent(fetchedAt: number | undefined, now: number, online: boolean) {
  return (
    online &&
    typeof fetchedAt === 'number' &&
    Number.isFinite(fetchedAt) &&
    fetchedAt <= now + 60_000 &&
    now - fetchedAt <= 2 * 60_000
  );
}

/**
 * A reading of this device's clock moved onto the clock of the source that answered a warning
 * check. `clockOffset` is the device clock minus the source's, measured when the check arrived
 * (AlertResult.clockOffset); without one the two clocks are taken to agree.
 */
export function sourceClock(now: number, clockOffset?: number): number {
  return typeof clockOffset === 'number' && Number.isFinite(clockOffset) ? now - clockOffset : now;
}

/**
 * The warnings of a check that have not passed their stated expiry at `now` on this device's clock.
 * An expiry is an instant on the source's clock, so it is compared on that clock: a device clock
 * running fast never drops a warning that is still valid, and one running slow never keeps a
 * warning that has expired.
 */
export function unexpiredAlerts(
  check: Pick<AlertResult, 'alerts' | 'clockOffset'> | null | undefined,
  now: number,
): WeatherAlert[] {
  if (!check) return [];
  const current = sourceClock(now, check.clockOffset);
  return check.alerts.filter((alert) => alert.expires > current);
}

/**
 * Whether the page-alert button is unavailable. Alerts can be switched on only for a complete point
 * feed that is being polled. They stay on when another place is chosen, so switching them off never
 * depends on the check now on screen: it may be loading, failed, partial or regional.
 */
export function alertToggleDisabled(
  notifications: boolean,
  check: Pick<AlertResult, 'status' | 'partial' | 'scope'> | null | undefined,
  polling: boolean,
): boolean {
  if (notifications) return false;
  return check?.status !== 'available' || !!check.partial || check.scope !== 'point' || !polling;
}
