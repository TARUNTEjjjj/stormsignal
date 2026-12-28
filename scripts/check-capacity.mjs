#!/usr/bin/env node
/**
 * Run after building: node scripts/check-capacity.mjs [static-directory] (default dist).
 *
 * One modeled 15-minute window. Stagger 25,000 active visitors evenly over 4.5 seconds
 * of wall time. Each revisits the HTML once, 99% with a current ETag and 1% with an old
 * one. Where present, each also requests app-version.json once without a validator.
 * Immutable assets are assumed to be in the browser cache. Only index.html and the
 * optional release marker are read. The test uses a synthetic, precompressed static
 * responder on IPv4 loopback, with no upstream requests, credentials or disk writes.
 *
 * This measures HTTP correctness, transfer size and local throughput under that model.
 * It cannot establish CDN capacity, 25,000 simultaneous sockets, browser rendering,
 * backend limits, real cache headers, network/TLS costs or sustained production latency.
 * Body counts exclude headers. CI fails on any response mismatch, timeout or transport
 * error. A slow generator is visible in the visitor start lag and measured duration.
 */
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { Agent, createServer, get } from 'node:http';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { gzipSync, gunzipSync } from 'node:zlib';

const visitors = 25_000;
const intervalSeconds = 900;
const rampMs = 4_500;
const concurrency = 24;
const host = '127.0.0.1';
const directory = process.argv[2] ?? 'dist';
if (process.argv.length > 3 || !directory || /^-|^[a-z]+:\/\//i.test(directory)) {
  console.error('Usage: node scripts/check-capacity.mjs [local-static-directory]');
  process.exitCode = 1;
} else {
  try {
    await run();
  } catch (error) {
    console.error('Local capacity check failed.', error.message);
    process.exitCode = 1;
  }
}

async function asset(name, maxBytes, optional = false) {
  const file = join(directory, name);
  const stat = await lstat(file).catch((error) => {
    if (optional && error.code === 'ENOENT') return null;
    throw new Error(`Missing or unreadable ${name}. Build the static directory first.`);
  });
  if (!stat) return null;
  if (!stat.isFile() || !stat.size || stat.size > maxBytes)
    throw new Error(`Expected a regular, nonempty ${name} of at most ${maxBytes} bytes.`);
  const bytes = await readFile(file);
  const body = gzipSync(bytes);
  if (!gunzipSync(body).equals(bytes)) throw new Error(`${name} failed gzip verification`);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const marker = name === 'app-version.json';
  if (marker) {
    try {
      JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new Error('Invalid app-version.json');
    }
  }
  return {
    path: marker ? '/app-version.json' : '/',
    policy: marker ? 'no-store' : 'public, max-age=0, must-revalidate',
    type: marker ? 'application/json' : 'text/html',
    etag: `"${sha256}"`,
    rawBytes: bytes.length,
    body,
    sha256,
  };
}

function profile(values) {
  values.sort((a, b) => a - b);
  const at = (p) => +values[Math.ceil(values.length * p) - 1].toFixed(2);
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}

async function run() {
  const page = await asset('index.html', 4 * 1024 * 1024);
  const version = await asset('app-version.json', 32 * 1024, true);
  const expectedBytes =
    page.body.length * (visitors / 100) + (version?.body.length ?? 0) * visitors;
  if (expectedBytes > 256 * 1024 * 1024) throw new Error('Compressed transfer exceeds 256 MiB.');

  const server = createServer((req, res) => {
    const file = req.url === '/' ? page : req.url === '/app-version.json' ? version : null;
    if (!file || req.method !== 'GET') return res.writeHead(404).end();
    res.setHeader('Cache-Control', file.policy);
    res.setHeader('ETag', file.etag);
    if (file === page && req.headers['if-none-match'] === file.etag)
      return res.writeHead(304).end();
    res.writeHead(200, {
      'Content-Type': file.type,
      'Content-Encoding': 'gzip',
      'Content-Length': file.body.length,
    });
    res.end(file.body);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  const port = server.address().port;
  const agent = new Agent({
    keepAlive: true,
    maxSockets: concurrency,
    maxTotalSockets: concurrency,
  });
  const latency = [],
    startLag = [];
  let active = 0,
    peak = 0,
    completed = 0,
    unchanged = 0,
    wire = 0,
    decoded = 0;
  let stopped = false;
  const deadline = setTimeout(() => {
    stopped = true;
    agent.destroy();
  }, 25_000);
  const start = performance.now();

  async function read(file, validator, expectedStatus) {
    if (stopped) throw new Error('Run stopped or exceeded 25 seconds.');
    const sent = performance.now();
    peak = Math.max(peak, ++active);
    try {
      const headers = { 'Accept-Encoding': 'gzip' };
      if (validator) headers['If-None-Match'] = validator;
      const response = await new Promise((resolve, reject) => {
        const request = get({ host, port, agent, path: file.path, headers }, resolve);
        request.once('error', reject);
        request.setTimeout(3_000, () => request.destroy(new Error('Request timed out.')));
      });
      const chunks = [];
      for await (const chunk of response) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const full = expectedStatus === 200;
      if (
        !response.complete ||
        response.statusCode !== expectedStatus ||
        response.headers.etag !== file.etag ||
        response.headers['cache-control'] !== file.policy ||
        (full
          ? response.headers['content-encoding'] !== 'gzip' || !body.equals(file.body)
          : body.length !== 0)
      )
        throw new Error(`Invalid HTTP ${response.statusCode} response for ${file.path}.`);
      latency.push(performance.now() - sent);
      wire += body.length;
      if (full) decoded += file.rawBytes;
      else unchanged++;
    } finally {
      active--;
    }
  }

  async function worker(slot) {
    for (let i = slot; i < visitors; i += concurrency) {
      const due = start + (rampMs * i) / visitors;
      const delay = due - performance.now();
      if (delay > 0) await sleep(Math.ceil(delay));
      startLag.push(Math.max(0, performance.now() - due));
      const stale = i % 100 === 0;
      await read(page, stale ? '"previous-release"' : page.etag, stale ? 200 : 304);
      if (version) await read(version, null, 200);
      completed++;
    }
  }

  try {
    await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
    const elapsed = performance.now() - start;
    const requests = visitors * (version ? 2 : 1);
    if (
      stopped ||
      elapsed > 25_000 ||
      completed !== visitors ||
      latency.length !== requests ||
      unchanged !== visitors * 0.99 ||
      wire !== expectedBytes ||
      peak > concurrency
    )
      throw new Error('Run did not meet the time, request, concurrency or transfer checks.');
    console.log(
      JSON.stringify(
        {
          scope:
            'Local HTTP, warm static navigation. No browser, CDN, backend or live-site traffic.',
          model: {
            visitors,
            intervalSeconds,
            currentEtagPercent: 99,
            releaseChecks: !!version,
            meanRequestsPerSecond: +(requests / intervalSeconds).toFixed(2),
          },
          files: [page, version].filter(Boolean).map(({ path, rawBytes, body, sha256 }) => ({
            path,
            rawBytes,
            gzipBytes: body.length,
            sha256,
          })),
          loopback: {
            completed,
            requests,
            errors: 0,
            http200: requests - unchanged,
            http304: unchanged,
            gzipBodyBytes: wire,
            decodedBodyBytes: decoded,
            peakInFlight: peak,
            concurrency,
            targetRampMs: rampMs,
            elapsedMs: Math.round(elapsed),
            requestsPerSecond: Math.round((requests * 1000) / elapsed),
            requestLatencyMs: profile(latency),
            visitorStartLagMs: profile(startLag),
          },
        },
        null,
        2,
      ),
    );
  } finally {
    stopped = true;
    clearTimeout(deadline);
    agent.destroy();
    server.close();
    server.closeAllConnections();
  }
}
