import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { restrictedMode, startDashboardClock } from '../src/connectivity';

const MINUTE = 60_000;

function page(t: TestContext, polling = true) {
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const navigator = { onLine: true };
  const restore: (() => void)[] = [];
  for (const [key, value] of Object.entries({ window, document, navigator })) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    restore.push(() => {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1_800_000_000_000 });
  t.mock.method(Math, 'random', () => 0.5);
  const polls: string[] = [];
  const connection: boolean[] = [];
  const times: number[] = [];
  const stop = startDashboardClock(
    polling,
    (now) => times.push(now),
    (online) => connection.push(online),
    (scope) => polls.push(scope),
  );
  t.after(() => {
    stop();
    for (const reset of restore) reset();
  });
  return {
    polls,
    connection,
    times,
    stop,
    advance: (ms: number) => t.mock.timers.tick(ms),
    show(visible: boolean) {
      document.visibilityState = visible ? 'visible' : 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    },
    restore: () => window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })),
    online(online: boolean) {
      navigator.onLine = online;
      window.dispatchEvent(new Event(online ? 'online' : 'offline'));
    },
  };
}

test('a staggered first check leads to one poll per minute, including the 15-minute boundary', (t) => {
  const app = page(t);
  assert.deepEqual(app.times, [Date.now()]);
  app.advance(57_499);
  assert.equal(app.polls.length, 0);
  app.advance(1);
  assert.deepEqual(app.polls, ['warnings']);
  for (let i = 1; i < 15; i++) app.advance(MINUTE);
  assert.deepEqual(app.polls, [...Array(14).fill('warnings'), 'all']);
  app.advance(MINUTE);
  assert.equal(app.polls.at(-1), 'warnings');
  app.stop();
  app.advance(2 * MINUTE);
  app.restore();
  app.show(true);
  app.online(false);
  assert.equal(app.polls.length, 16);
  assert.deepEqual(app.connection, []);
});

test('brief focus changes, hidden time and a paired restore/visibility event avoid duplicate loads', (t) => {
  const app = page(t);
  app.show(false);
  app.advance(10_000);
  app.show(true);
  assert.deepEqual(app.polls, []);
  app.show(false);
  app.advance(57_500);
  app.advance(10 * MINUTE);
  assert.deepEqual(app.polls, []);
  app.show(true);
  app.restore();
  assert.deepEqual(app.polls, ['all']);
  assert.equal(app.times.at(-1), Date.now());
  app.advance(57_499);
  assert.deepEqual(app.polls, ['all']);
  app.advance(1);
  assert.deepEqual(app.polls, ['all', 'warnings']);
  app.advance(45_000);
  app.restore();
  app.show(true);
  assert.deepEqual(app.polls, ['all', 'warnings', 'all']);
});

test('an offline tab never polls and a hidden reconnect waits until the tab is visible', (t) => {
  const app = page(t);
  app.online(false);
  app.advance(MINUTE);
  app.restore();
  app.show(false);
  app.online(true);
  app.advance(MINUTE);
  assert.deepEqual(app.polls, []);
  assert.equal(app.connection.at(-1), false);
  app.show(true);
  assert.equal(app.connection.at(-1), true);
});

test('the non-polling modes maintain the clock without automatic refreshes', (t) => {
  const app = page(t, false);
  app.advance(15 * MINUTE);
  app.restore();
  app.show(true);
  app.online(false);
  app.online(true);
  app.advance(MINUTE);
  assert.equal(app.times.at(-1), Date.now());
  assert.deepEqual(app.polls, []);
});

test('a storage update can reduce traffic without escalating network access or revealing an offline point', () => {
  for (const current of ['full', 'lite', 'offline'] as const) {
    assert.equal(restrictedMode(current, 'offline'), 'offline');
    assert.equal(restrictedMode(current, 'full'), current);
    for (const stored of ['lite', null, 'invalid'])
      assert.equal(restrictedMode(current, stored), current === 'offline' ? 'offline' : 'lite');
  }
});
