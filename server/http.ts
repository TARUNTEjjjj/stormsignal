/** Fixed public warning origins only; this is never a general-purpose proxy. */
export interface TextOptions {
  maxBytes?: number;
  ttlMs?: number;
  signal?: AbortSignal;
  /**
   * Throws for a body that is not the expected document. Such a body is never kept, in memory or
   * the shared cache, so the next read asks the provider again instead of reusing it until its TTL
   * passes. A read is shared by every caller of its URL, so they all pass the same check.
   */
  validate?: (text: string, source: TextResult) => void;
}
export interface TextResult {
  readonly text: string;
  readonly fetchedAt: number;
  readonly etag?: string;
}
/**
 * Parse public feed data once per immutable HTTP result, including the cache-fill check.
 * Readers must still apply their own location, clock and validity rules. Neither a point's
 * answer nor its user's request is retained here. Eviction/revalidation releases the key.
 */
export function sourceDocument<T extends object>(
  parse: (text: string, now: number) => T,
  retain: (document: T) => boolean = () => true,
) {
  const documents = new WeakMap<TextResult, T>();
  function read(source: TextResult, now = Date.now()): T {
    const hit = documents.get(source);
    if (hit) return hit;
    const parsed = parse(source.text, now);
    if (Object.isFrozen(source) && retain(parsed)) documents.set(source, parsed);
    return parsed;
  }
  return { read, validate: (_text: string, source: TextResult) => void read(source) };
}
// Re-encoding a 1 MB shared feed for each waiting client defeats request coalescing.
const sizes = new WeakMap<TextResult, number>();
function enforceSize(source: TextResult, maxBytes: number) {
  let size = sizes.get(source);
  if (size === undefined) {
    size = new TextEncoder().encode(source.text).byteLength;
    sizes.set(source, size);
  }
  if (size > maxBytes) throw new Error('Warning feed exceeds the size limit');
}
const memory = new Map<string, TextResult>();
const pending = new Map<string, Promise<TextResult>>();
// Keep the original budget of 32 full-size documents. A WMO point index is
// limited to 250 KB, versus up to 4 MB for a general read. Charge at least
// half a slot even for a small index to bound connection and parser overhead.
// 48 active indices reserve eight full slots for registries, bulletins and
// other feeds. At most 12 MB of point response bodies can be in flight.
export const FULL_READ_SLOTS = 32;
const MAX_POINT_READS = 48;
// A slow registry can release two waves of distinct lookups before the first
// point result arrives. Wait for at most two 300 ms waves plus scheduling time.
// These entries contain callbacks only and cannot start network reads early.
const MAX_POINT_WAIT_MS = 700;
const MAX_QUEUED_POINTS = 2 * MAX_POINT_READS;
let regularReads = 0;
let pointReads = 0;
type WaitingPoint = { readers: number; admit(): void; cancel(): void };
const waiting = new Map<string, WaitingPoint>();
/** Count queued URLs too when applying the existing per-network busy thresholds. */
export const pendingReads = () => pending.size;
export const activeReads = () => regularReads + pointReads;
export const queuedReads = () => waiting.size;

function room(point: boolean) {
  const available = 2 * (FULL_READ_SLOTS - regularReads) - pointReads;
  return point ? available >= 1 && pointReads < MAX_POINT_READS : available >= 2;
}

const busy = () => new Error('Warning service busy; retry shortly or check the official source');

// A cold WMO registry can release many distinct point queries together. Reserve
// the slot before waking the original request, which owns its timer and I/O.
// An abandoned or expired queue entry never starts a provider request.
async function waitForPoint(target: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const until = Date.now() + MAX_POINT_WAIT_MS;
  try {
    await new Promise<void>((resolve, reject) => {
      const entry: WaitingPoint = {
        readers: 0,
        admit() {
          if (Date.now() >= until) return entry.cancel();
          waiting.delete(target);
          pointReads++;
          resolve();
        },
        cancel() {
          if (waiting.get(target) !== entry) return;
          waiting.delete(target);
          reject(busy());
        },
      };
      waiting.set(target, entry);
      timer = setTimeout(entry.cancel, MAX_POINT_WAIT_MS);
    });
  } finally {
    clearTimeout(timer);
  }
}

function releaseRead(point: boolean) {
  if (point) pointReads--;
  else regularReads--;
  while (waiting.size && room(true)) waiting.values().next().value!.admit();
}

/** Settles once every upstream read in progress now has settled; it never rejects. */
export const readsSettled = (): Promise<void> =>
  Promise.allSettled([...pending.values()]).then(() => {});
/**
 * How long a copy of a live feed or bulletin is reused. The dashboard checks warnings every minute
 * (src/connectivity.ts), and a copy is stamped when its read ends, seconds into its check. Kept for
 * a whole minute, it would answer the next check too: each feed would be read every two minutes.
 */
export const LIVE_TTL_MS = 45_000;
const MAX_ENTRIES = 96;
const MAX_MEMORY_BYTES = 12_000_000;
const RETENTION = 24 * 60 * 60_000;
const CACHE_TIMEOUT_MS = 200;
const PROVIDER_TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 150;
const RETRY_STATUS = new Set([408, 500, 502, 503, 504]);

function allowed(target: string): URL {
  if (target.split('?')[0].includes('\\') || /%(?:2f|5c|2e|25)/i.test(target.split('?')[0]))
    throw new Error('Unsupported warning source');
  const u = new URL(target);
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash)
    throw new Error('Unsupported warning source');
  const ok =
    u.hostname === 'sachet.ndma.gov.in'
      ? /^\/cap_public_website\/(rss\/rss_[a-z_]+\.xml|FetchXMLFile)$/.test(u.pathname)
      : u.hostname === 'publicalert.pagasa.dost.gov.ph'
        ? !u.search &&
          (u.pathname === '/feeds/' ||
            /^\/output\/(gfa|acp|wcp)\/[a-f0-9-]{36}\.cap$/i.test(u.pathname))
        : u.hostname === 'www.bmkg.go.id'
          ? !u.search && /^\/alerts\/nowcast\/en(?:\/[A-Z0-9]{3,40}_alert\.xml)?$/.test(u.pathname)
          : u.hostname === 'mausam.imd.gov.in'
            ? !u.search && u.pathname === '/imd_latest/contents/dist_nowcast_rss.php'
            : u.hostname === 'severeweather.wmo.int' &&
              (/^\/f\/ows\/[A-Za-z0-9_.-]+\.json$/.test(u.pathname) ||
                u.pathname === '/json/sources.json' ||
                /^\/v2\/cap-alerts\/[A-Za-z0-9_./%-]+\.xml$/.test(u.pathname));
  if (!ok || target.length > 12_000) throw new Error('Unsupported warning source');
  return u;
}

function edgeCache(): Cache | undefined {
  return (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
}
function cacheKey(target: string): Request {
  return new Request(`https://stormsignal-cache.invalid/official-v1/${encodeURIComponent(target)}`);
}
function remember(key: string, value: TextResult) {
  memory.delete(key);
  memory.set(key, value);
  let bytes = [...memory.values()].reduce((n, v) => n + v.text.length * 2, 0);
  while (memory.size > MAX_ENTRIES || bytes > MAX_MEMORY_BYTES) {
    const oldest = memory.keys().next().value!;
    bytes -= memory.get(oldest)!.text.length * 2;
    memory.delete(oldest);
  }
}
/** Drop expired or future-dated copies, including after a server clock correction. */
function forgetExpired() {
  const now = Date.now();
  for (const [key, value] of memory)
    if (value.fetchedAt > now || now - value.fetchedAt >= RETENTION) memory.delete(key);
}
export function clearWarningCache() {
  memory.clear();
  for (const entry of waiting.values()) entry.cancel();
  pending.clear();
}

/** Abort is a deadline, even when an optional cache or transport ignores its signal. */
async function interrupted<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let remove = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    remove = () => signal.removeEventListener('abort', stop);
  });
  try {
    return await Promise.race([task, aborted]);
  } finally {
    remove();
  }
}

async function deadline<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new DOMException('Official warning request timed out.', 'TimeoutError')),
    ms,
  );
  try {
    return await interrupted(run(controller.signal), controller.signal);
  } finally {
    clearTimeout(timeout);
  }
}

/** Cleanup is best-effort: an unread body's cancel implementation may itself stall. */
function cancel(body: ReadableStream<Uint8Array> | ReadableStreamDefaultReader<Uint8Array> | null) {
  try {
    void body?.cancel().catch(() => {});
  } catch {
    /* Already closed or locked elsewhere. */
  }
}

function joined(chunks: Uint8Array[]): Uint8Array {
  const body = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** The runtime's name for an encoding label; '' for a label it cannot decode. */
function encodingName(label: string): string {
  try {
    return new TextDecoder(label).encoding;
  } catch {
    return '';
  }
}

/**
 * The encoding other than UTF-8 that a body itself declares and this runtime can decode, as XML
 * allows: a UTF-16 byte-order mark (RFC 7303), or the encoding named in its XML declaration. An
 * HTTP charset alone is not enough, because servers often send a default one. An HTTP charset that
 * names yet another encoding leaves the body unverifiable; one that says UTF-8 is already disproved
 * by the bytes.
 */
function declaredEncoding(body: Uint8Array, contentType: string | null): string | null {
  if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) return null;
  if (body[0] === 0xff && body[1] === 0xfe) return 'utf-16le';
  if (body[0] === 0xfe && body[1] === 0xff) return 'utf-16be';
  const head = String.fromCharCode(...body.subarray(0, 512));
  const stated = /^\s*<\?xml\s[^>]*?\bencoding\s*=\s*["']([A-Za-z][\w.-]*)["']/.exec(head)?.[1];
  const encoding = stated ? encodingName(stated) : '';
  if (!encoding || encoding === 'utf-8') return null;
  const charset = /;\s*charset\s*=\s*"?([^\s";]+)/i.exec(contentType ?? '')?.[1];
  const sent = charset === undefined ? encoding : encodingName(charset);
  return sent === encoding || sent === 'utf-8' ? encoding : null;
}

function declaredText(body: Uint8Array, contentType: string | null, invalid: unknown): string {
  const encoding = declaredEncoding(body, contentType);
  if (!encoding) throw invalid;
  if (!encoding.startsWith('utf-16')) {
    // A UTF-8 document with a few damaged bytes and a wrong declaration stays rejected: read in
    // another encoding, every accented or non-Latin character in it would be garbled without
    // notice. The declared encoding is used only when the bytes do not read as UTF-8 text.
    let damaged = 0,
      intact = 0;
    for (const character of new TextDecoder().decode(body)) {
      if (character === '\ufffd') damaged++;
      else if (character > '\u007f') intact++;
    }
    if (intact >= damaged) throw invalid;
  }
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(body);
  } catch {
    throw invalid; // The bytes are not valid in the declared encoding either.
  }
}

async function boundedText(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  if (Number(response.headers.get('content-length')) > maxBytes) {
    cancel(response.body);
    throw new Error('Warning feed exceeds the size limit');
  }
  if (!response.body) throw new Error('Warning feed is empty');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const type = response.headers.get('content-type');
  // Provider text is UTF-8 unless it is not valid UTF-8 and declares another encoding.
  const chunks: Uint8Array[] = [];
  let bytes = 0,
    text = '',
    invalid: unknown = null;
  try {
    for (;;) {
      const chunk = await interrupted(reader.read(), signal);
      signal.throwIfAborted();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) throw new Error('Warning feed exceeds the size limit');
      chunks.push(chunk.value);
      if (invalid !== null) continue;
      try {
        text += decoder.decode(chunk.value, { stream: true });
      } catch (error) {
        // Read on only for a declared encoding. A lone first byte may begin a byte-order mark.
        if (bytes > 1 && !declaredEncoding(joined(chunks), type)) throw error;
        invalid = error;
      }
    }
    if (invalid === null) {
      try {
        return text + decoder.decode();
      } catch (error) {
        invalid = error;
      }
    }
    return declaredText(joined(chunks), type, invalid);
  } catch (error) {
    cancel(reader);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function transientFetchError(error: unknown): boolean {
  if (error instanceof TypeError) return true; // Native fetch reports connection failures this way.
  if (!(error instanceof Error)) return false;
  const code =
    (error as Error & { code?: string; cause?: { code?: string } }).code ??
    (error as Error & { cause?: { code?: string } }).cause?.code;
  return (
    error.name === 'NetworkError' ||
    /^(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN)$/.test(code ?? '')
  );
}

function retryDelay(response: Response): number {
  const raw = response.headers.get('retry-after');
  if (!raw) return RETRY_DELAY_MS;
  if (/^\d+$/.test(raw.trim())) return Number(raw) * 1000;
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : RETRY_DELAY_MS;
}

async function waitToRetry(ms: number, signal: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await interrupted(
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
      signal,
    );
  } finally {
    clearTimeout(timer);
  }
}

async function providerResponse(
  target: string,
  headers: Headers,
  signal: AbortSignal,
): Promise<Response> {
  const until = Date.now() + PROVIDER_TIMEOUT_MS;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    let response: Response | undefined;
    let failure: unknown;
    let delay = RETRY_DELAY_MS;
    try {
      // Cancel a late response too; the explicit deadline may already have won the race.
      response = await interrupted(
        fetch(target, {
          headers,
          redirect: 'manual',
          signal,
        }).then((value) => {
          if (signal.aborted) cancel(value.body);
          return value;
        }),
        signal,
      );
    } catch (error) {
      if (signal.aborted || attempt > 0 || !transientFetchError(error)) throw error;
      failure = error;
    }
    if (response) {
      if (response.ok || response.status === 304) return response;
      cancel(response.body);
      failure = new Error(`Official warning source unavailable (HTTP ${response.status})`);
      if (attempt > 0 || !RETRY_STATUS.has(response.status)) throw failure;
      delay = retryDelay(response);
    }
    // Never retry early against Retry-After, nor extend the original request budget.
    if (!Number.isFinite(delay) || delay >= until - Date.now()) throw failure;
    await waitToRetry(delay, signal);
  }
}

async function retrieve(
  target: string,
  maxBytes: number,
  ttlMs: number,
  validate?: TextOptions['validate'],
): Promise<TextResult> {
  let old = memory.get(target);
  // Another isolate may already have refreshed the data centre's copy while ours aged.
  if (!old || Date.now() - old.fetchedAt >= ttlMs) {
    try {
      const hit = await deadline(CACHE_TIMEOUT_MS, async (signal) => {
        const cached = await interrupted(
          Promise.resolve(edgeCache()?.match(cacheKey(target))).then((value) => {
            if (signal.aborted && value) cancel(value.body);
            return value;
          }),
          signal,
        );
        if (!cached) return;
        const fetchedAt = Number(cached.headers.get('x-storm-fetched-at'));
        if (!(
          fetchedAt > (old?.fetchedAt ?? 0) &&
          fetchedAt <= Date.now() &&
          Date.now() - fetchedAt < RETENTION
        )) {
          cancel(cached.body);
          return;
        }
        const text = await boundedText(cached, maxBytes, signal);
        const source = Object.freeze({
          text,
          fetchedAt,
          etag: cached.headers.get('etag') || undefined,
        });
        enforceSize(source, maxBytes);
        validate?.(text, source); // A copy that an earlier release kept unchecked is a miss.
        return source;
      });
      if (hit) {
        old = hit;
        remember(target, old);
      }
    } catch {
      /* A failed or stalled optional cache must not stop a fresh provider check. */
    }
  }
  if (old && Date.now() - old.fetchedAt < ttlMs) return old;
  const headers = new Headers({
    Accept: 'application/xml, application/json, text/xml;q=0.9',
    'User-Agent': 'StormSignal/1.0 (+https://github.com/TARUNTEjjjj/stormsignal)',
  });
  if (old?.etag) headers.set('If-None-Match', old.etag);
  // One total budget includes both attempts and response bodies, not just headers.
  const result = await deadline(PROVIDER_TIMEOUT_MS, async (signal) => {
    const response = await providerResponse(target, headers, signal);
    signal.throwIfAborted();
    if (response.status === 304 && (!old || !old.etag)) {
      cancel(response.body);
      throw new Error('Warning cache could not be revalidated');
    }
    const text =
      response.status === 304 ? old!.text : await boundedText(response, maxBytes, signal);
    const source = Object.freeze({
      text,
      fetchedAt: Date.now(),
      etag: response.headers.get('etag') || (response.status === 304 ? old?.etag : undefined),
    });
    // A legacy encoding can expand in UTF-8. Check before committing either cache.
    enforceSize(source, maxBytes);
    validate?.(text, source);
    return source;
  });
  remember(target, result);
  try {
    const h = new Headers({
      'Cache-Control': 'public, max-age=86400',
      'Content-Type': 'text/plain; charset=utf-8',
      'x-storm-fetched-at': String(result.fetchedAt),
    });
    if (result.etag) h.set('etag', result.etag);
    await deadline(CACHE_TIMEOUT_MS, async (signal) =>
      interrupted(
        Promise.resolve(
          edgeCache()?.put(cacheKey(target), new Response(result.text, { headers: h })),
        ),
        signal,
      ),
    );
  } catch {
    /* Successful reads remain usable when the optional cache fails or stalls. */
  }
  return result;
}

/** Each invocation keeps only the upstream work it actually starts alive.
 * Other callers can share those reads without extending the lifetime of their
 * own Workers or retaining responses for other locations. */
export function invocationReader() {
  const owned = new Set<Promise<TextResult>>();
  return {
    read: (target: string, options?: TextOptions) => readText(target, options, owned),
    drain: async () => {
      await Promise.allSettled(owned);
    },
  };
}

export function requestText(target: string, options?: TextOptions): Promise<TextResult> {
  return readText(target, options);
}

async function readText(
  target: string,
  options: TextOptions = {},
  owned?: Set<Promise<TextResult>>,
): Promise<TextResult> {
  const url = allowed(target);
  options.signal?.throwIfAborted();
  if (
    (options.maxBytes !== undefined &&
      (!Number.isFinite(options.maxBytes) || options.maxBytes < 1)) ||
    (options.ttlMs !== undefined && !Number.isFinite(options.ttlMs))
  )
    throw new Error('Invalid warning request limits');
  const maxBytes = Math.min(options.maxBytes ?? 2_000_000, 4_000_000);
  const ttlMs = Math.min(Math.max(options.ttlMs ?? LIVE_TTL_MS, 0), 24 * 60 * 60_000);
  // Before memory is read, here and in retrieve(): an aged copy is never a revalidation base.
  forgetExpired();
  let task = pending.get(target);
  const kept = memory.get(target);
  // A fresh copy in memory needs no upstream read, so it is served even when reads are at capacity.
  if (!task && kept && Date.now() - kept.fetchedAt < ttlMs) {
    // Keep frequently read feeds resident even as one-off point queries fill the cache.
    // Recency affects eviction order only. It never changes the document's age.
    memory.delete(target);
    memory.set(target, kept);
    await Promise.resolve();
    options.signal?.throwIfAborted();
    enforceSize(kept, maxBytes);
    return kept;
  }
  if (!task) {
    const point =
      maxBytes <= 250_000 &&
      !!options.validate &&
      url.hostname === 'severeweather.wmo.int' &&
      url.pathname.startsWith('/f/ows/point-');
    const immediate = room(point);
    if (!immediate && (!point || waiting.size >= MAX_QUEUED_POINTS)) throw busy();
    const started = (async () => {
      if (!immediate) await waitForPoint(target);
      else if (point) pointReads++;
      else regularReads++;
      try {
        return await retrieve(target, maxBytes, ttlMs, options.validate);
      } finally {
        releaseRead(point);
      }
    })();
    task = started;
    pending.set(target, started);
    owned?.add(started);
    started
      .finally(() => {
        owned?.delete(started);
        if (pending.get(target) === started) pending.delete(target);
      })
      .catch(() => {});
  }
  // A caller can stop waiting without cancelling a public response shared with others.
  const queued = waiting.get(target);
  if (queued) queued.readers++;
  const signal = options.signal;
  let removeAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    const onAbort = () => reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      removeAbort = () => signal.removeEventListener('abort', onAbort);
    }
  });
  let result: TextResult;
  try {
    result = await Promise.race([task, aborted]);
  } finally {
    removeAbort();
    if (queued && --queued.readers === 0 && waiting.get(target) === queued) {
      pending.delete(target);
      queued.cancel();
    }
  }
  options.signal?.throwIfAborted();
  enforceSize(result, maxBytes);
  return result;
}
