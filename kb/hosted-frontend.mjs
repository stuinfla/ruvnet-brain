#!/usr/bin/env node
// hosted-frontend.mjs — Persistent non-blocking HTTP/SSE MCP frontend for hosted RuvNet Brain (v5.5).
//
// Features:
//   - GET /livez, GET /readyz, GET /freshness
//   - POST /mcp (Streamable HTTP JSON-RPC: initialize, ping, tools/list, tools/call -> search_ruvnet)
//   - GET /mcp (SSE keepalive stream)
//   - Bounded LRU result cache (default 256 entries, 5-min TTL)
//   - heavySemaphore(1) concurrency limiter for worker RPCs (never blocks health/SSE/cache)
//   - Zero-drop worker socket swap: swapWorker(newSocketPath, { drainMs = 45000 }) + SIGHUP symlink reload
//   - Async buffered Upstash Redis metrics (SADD rb:dau:<day>, HINCRBY rb:clients:<day>,
//     HINCRBY rb:sources:<day>, HINCRBY rb:totals search 1) with HMAC X-Canary-Sig exclusion
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDirectInvocation } from '../plugin/scripts/entrypoint.mjs';
import { formatCompactReceipt } from './forge-evidence.mjs';
import { createHostedWorker } from './hosted-worker.mjs';
import { buildRetrievalResult } from './retrieval-result.mjs';

export { createHostedWorker };

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'ruvnet-brain-hosted', version: '1.0.0' };
const DEFAULT_CACHE_MAX = 256;
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_WORKER_TIMEOUT_MS = 30_000;
const DEFAULT_DRAIN_MS = 45_000;
const DEFAULT_METRICS_FLUSH_MS = 5_000;
const DEFAULT_SSE_KEEPALIVE_MS = 15_000;
const DEFAULT_MAX_QUEUE = 32;
const DEFAULT_CANARY_MAX_SKEW_SEC = 300;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_METRICS_BUFFER = 2000;

const SEARCH_RUVNET_TOOL = {
  name: 'search_ruvnet',
  description:
    'Authoritative, source-grounded knowledge base for the public RuvNet ecosystem. '
    + 'Returns real source documents labeled with repo + file path plus a verifiable evidence receipt.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Natural-language question or keywords about RuvNet.' },
      k: { type: 'integer', description: 'Number of documents to return (default 6).', default: 6 },
      mode: {
        type: 'string',
        enum: ['auto', 'explain', 'recommend', 'operate'],
        description: 'Optional advisory framing mode.',
        default: 'auto',
      },
      repos: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional list of public repository store names to scope the search.',
      },
    },
    required: ['query'],
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
};

/**
 * Compute an HMAC-SHA256 hex digest for `X-Canary-Sig`.
 */
export function signCanaryHeader(secret, payload) {
  return crypto.createHmac('sha256', String(secret)).update(String(payload ?? '')).digest('hex');
}

function parseTimestampMs(raw) {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    // Epoch seconds (< 1e12) vs epoch milliseconds (>= 1e12).
    return n < 1e12 ? n * 1000 : n;
  }
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Constant-time verification of `X-Canary-Sig` against the configured HMAC secret.
 * Requires a bounded `X-Canary-Ts` timestamp within ±maxSkewSec (default ±300s); static replay
 * payloads without a fresh timestamp are rejected.
 */
export function verifyCanarySignature({
  secret,
  sig,
  body = '',
  timestamp = '',
  nowMs = Date.now(),
  maxSkewSec = DEFAULT_CANARY_MAX_SKEW_SEC,
}) {
  if (!secret || !sig) return false;
  const tsStr = String(timestamp ?? '').trim();
  const tsMs = parseTimestampMs(tsStr);
  if (tsMs === null) return false;
  if (Math.abs(nowMs - tsMs) > maxSkewSec * 1000) return false;

  const provided = String(sig).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) return false;
  const providedBuf = Buffer.from(provided, 'hex');

  const candidates = [tsStr];
  if (body) candidates.push(`${tsStr}.${body}`);
  for (const payload of candidates) {
    const expectedBuf = Buffer.from(signCanaryHeader(secret, payload), 'hex');
    if (expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      return true;
    }
  }
  return false;
}

/**
 * Bounded LRU cache with per-entry TTL.
 */
function createLruCache({ maxEntries = DEFAULT_CACHE_MAX, ttlMs = DEFAULT_CACHE_TTL_MS } = {}) {
  const map = new Map();
  let hits = 0;
  let misses = 0;
  let evictions = 0;

  return {
    get(key) {
      const entry = map.get(key);
      if (!entry) {
        misses += 1;
        return undefined;
      }
      if (Date.now() - entry.createdAt > ttlMs) {
        map.delete(key);
        misses += 1;
        return undefined;
      }
      // Promote to most-recently-used.
      map.delete(key);
      map.set(key, entry);
      hits += 1;
      return entry.value;
    },
    set(key, value) {
      if (map.has(key)) {
        map.delete(key);
      } else {
        while (map.size >= maxEntries) {
          const oldest = map.keys().next().value;
          if (oldest === undefined) break;
          map.delete(oldest);
          evictions += 1;
        }
      }
      map.set(key, { value, createdAt: Date.now() });
    },
    clear() {
      map.clear();
    },
    stats() {
      return { size: map.size, maxEntries, ttlMs, hits, misses, evictions };
    },
  };
}

export class QueueOverflowError extends Error {
  constructor(message = 'worker queue full') {
    super(message);
    this.name = 'QueueOverflowError';
    this.code = 'QUEUE_OVERFLOW';
    this.statusCode = 503;
    this.retryAfter = 2;
  }
}

export class RequestAbortedError extends Error {
  constructor(message = 'caller disconnected before admission') {
    super(message);
    this.name = 'RequestAbortedError';
    this.code = 'REQUEST_ABORTED';
    this.statusCode = 499;
  }
}

/**
 * Async FIFO concurrency semaphore with bounded queue admission cap and caller abort cancellation.
 */
export function heavySemaphore(maxConcurrent = 1, { maxQueue = DEFAULT_MAX_QUEUE } = {}) {
  const limit = Math.max(1, Number(maxConcurrent) || 1);
  const queueLimit = Number.isFinite(Number(maxQueue)) && Number(maxQueue) >= 0
    ? Math.floor(Number(maxQueue))
    : DEFAULT_MAX_QUEUE;
  let active = 0;
  const queue = [];

  function wakeNext() {
    while (queue.length > 0) {
      const next = queue.shift();
      if (next && !next.cancelled) {
        next.admit();
        return;
      }
    }
  }

  async function run(fn, { signal } = {}) {
    if (signal?.aborted) {
      throw new RequestAbortedError('caller disconnected before admission');
    }
    if (active >= limit) {
      if (queue.length >= queueLimit) {
        throw new QueueOverflowError(`worker queue full (maxQueue=${queueLimit})`);
      }
      await new Promise((resolve, reject) => {
        const entry = {
          cancelled: false,
          admit() {
            if (signal && onAbort) signal.removeEventListener('abort', onAbort);
            resolve();
          },
        };
        const onAbort = () => {
          if (entry.cancelled) return;
          entry.cancelled = true;
          const idx = queue.indexOf(entry);
          if (idx >= 0) queue.splice(idx, 1);
          reject(new RequestAbortedError('caller disconnected while queued'));
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        queue.push(entry);
      });
    }
    if (signal?.aborted) {
      wakeNext();
      throw new RequestAbortedError('caller disconnected before execution');
    }
    active += 1;
    try {
      return await fn();
    } finally {
      active -= 1;
      wakeNext();
    }
  }

  return {
    run,
    stats() {
      return { active, queued: queue.length, limit, maxQueue: queueLimit };
    },
  };
}

/**
 * Send one newline-delimited JSON-RPC 2.0 request over a Unix domain socket.
 */
function callUnixWorker(socketPath, method, params = {}, { timeoutMs = DEFAULT_WORKER_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    if (!socketPath) {
      reject(new Error('no worker socket configured'));
      return;
    }
    const id = crypto.randomBytes(6).toString('hex');
    let settled = false;
    let buffer = '';
    const client = net.createConnection(socketPath);

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { client.destroy(); } catch { /* ignore */ }
      if (err) reject(err);
      else resolve(value);
    };

    const timer = setTimeout(() => {
      finish(new Error(`worker rpc ${method} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    client.setEncoding('utf8');
    client.on('error', (err) => finish(err));
    client.on('close', () => {
      if (!settled) finish(new Error(`worker closed connection before responding to ${method}`));
    });
    client.on('connect', () => {
      client.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    client.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.error) {
            const err = new Error(msg.error.message || 'worker error');
            err.code = msg.error.code;
            finish(err);
          } else {
            finish(null, msg.result);
          }
        } catch (parseErr) {
          finish(parseErr);
        }
        return;
      }
    });
  });
}

function formatSearchBody(workerRes) {
  const results = Array.isArray(workerRes?.results) ? workerRes.results : [];
  const repos = Array.isArray(workerRes?.repos) ? workerRes.repos : [];
  const line = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ');
  if (!results.length) {
    return `Searched ${repos.length} RuvNet repos (${repos.join(', ')}).\n(no results — the search ran; nothing in the corpus matched this query)`;
  }
  const header = `Searched ${repos.length} RuvNet repos (${repos.join(', ')}).\n\n`;
  const docs = results.map((r, i) => {
    const body = String(r.fullText || r.text || '');
    return `#${i + 1}  repo=${line(r.repo)}  (relevance ${r.ceScore == null ? 'n/a' : Number(r.ceScore).toFixed(3)})\n`
      + `path : ${line(r.repo)}/${line(r.path)}\n`
      + `title: ${line(r.title)}\n`
      + `----- full document -----\n${body}\n`;
  }).join('\n========================================================\n\n');
  return header + docs;
}

function utcDayString(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function normalizeHeaderToken(value, fallback) {
  const clean = String(value || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 48);
  return clean || fallback;
}

/**
 * Map arbitrary `X-Ruvnet-Client` / `User-Agent` headers into canonical low-cardinality buckets
 * before writing to `rb:clients:<day>`.
 */
export function normalizeClientBucket(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return 'other';
  if (raw.includes('claude')) return 'claude';
  if (raw.includes('codex')) return 'codex';
  if (raw.includes('antigravity') || raw.includes('agy')) return 'antigravity';
  if (raw.includes('grok')) return 'grok';
  if (raw.includes('cursor')) return 'cursor';
  return 'other';
}

/**
 * Prefer trusted proxy `X-Real-IP` over spoofable `X-Forwarded-For`, falling back to socket address.
 */
export function extractClientIp(req) {
  const realIp = req.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim();
  }
  const xff = req.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function readRequestBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function resolveInitialSocket(sockPath) {
  if (!sockPath) return null;
  try {
    return fs.realpathSync(sockPath);
  } catch {
    return sockPath;
  }
}

function buildSafeRetrievalEnvelope({ query, k, results }) {
  const safeResults = Array.isArray(results) ? results : [];
  try {
    return buildRetrievalResult({ query, k, results: safeResults });
  } catch {
    return {
      schemaVersion: 1,
      kind: 'ruvnet-brain.retrieval-result',
      query,
      k,
      results: safeResults.slice(0, k).map((row, index) => {
        const text = String(row?.fullText || row?.text || '');
        return {
          rank: index + 1,
          repo: String(row?.repo || ''),
          path: row?.path ? String(row.path) : null,
          text,
          contentSha256: crypto.createHash('sha256').update(text).digest('hex'),
        };
      }),
    };
  }
}

/**
 * Create a persistent non-blocking HTTP/SSE MCP frontend.
 */
export function createHostedFrontend(options = {}) {
  const host = options.host || '127.0.0.1';
  const port = options.port !== undefined
    ? Number(options.port)
    : (Number(process.env.RUVNET_HOSTED_PORT) || 0);
  const configuredSocket = options.workerSocket || process.env.RUVNET_WORKER_SOCKET || null;
  const workerTimeoutMs = Number(options.workerTimeoutMs) || DEFAULT_WORKER_TIMEOUT_MS;
  const upstashUrl = options.upstashUrl ?? process.env.RUVNET_UPSTASH_URL ?? '';
  const upstashToken = options.upstashToken ?? process.env.RUVNET_UPSTASH_TOKEN ?? '';
  const hasValidUpstash = /^https?:\/\//i.test(String(upstashUrl || '').trim())
    && Boolean(String(upstashToken || '').trim())
    && !/^\[?SENSITIVE\]?$/i.test(String(upstashToken || '').trim());
  const telemetryDir = options.telemetryDir !== undefined
    ? options.telemetryDir
    : (process.env.RUVNET_TELEMETRY_DIR || (process.env.RUVNET_DATA_DIR ? path.join(process.env.RUVNET_DATA_DIR, 'telemetry') : null));
  const canaryHmacSecret = options.canaryHmacSecret ?? process.env.RUVNET_CANARY_HMAC_SECRET ?? '';
  const fetchFn = options.fetchFn || globalThis.fetch;
  const metricsFlushIntervalMs = Number(options.metricsFlushIntervalMs) || DEFAULT_METRICS_FLUSH_MS;
  const sseKeepaliveMs = Number(options.sseKeepaliveMs) || DEFAULT_SSE_KEEPALIVE_MS;

  const cache = createLruCache({
    maxEntries: Number(options.cacheMaxEntries) || DEFAULT_CACHE_MAX,
    ttlMs: Number(options.cacheTtlMs) || DEFAULT_CACHE_TTL_MS,
  });
  const maxQueue = options.maxQueue !== undefined
    ? Number(options.maxQueue)
    : (process.env.RUVNET_HOSTED_MAX_QUEUE !== undefined
        ? Number(process.env.RUVNET_HOSTED_MAX_QUEUE)
        : DEFAULT_MAX_QUEUE);
  const semaphore = heavySemaphore(Number(options.maxConcurrentHeavy) || 1, { maxQueue });

  // Per-day rotating in-memory salt (never persists raw IPs).
  const saltBase = options.metricsSalt || process.env.RUVNET_METRICS_SALT || crypto.randomBytes(32).toString('hex');
  const dailySalt = options.dailySaltFn || ((day) => crypto.createHmac('sha256', saltBase).update(day).digest('hex'));

  let activeSocketPath = resolveInitialSocket(configuredSocket);
  let server = null;
  let boundPort = port;
  let metricsTimer = null;
  let sighupHandler = null;
  const sseClients = new Set();

  // Track in-flight RPCs per socket path for zero-drop worker swaps.
  const inFlightBySocket = new Map();
  const socketDrainWaiters = new Map();

  function trackSocketStart(sockPath) {
    inFlightBySocket.set(sockPath, (inFlightBySocket.get(sockPath) || 0) + 1);
  }

  function trackSocketEnd(sockPath) {
    const next = Math.max(0, (inFlightBySocket.get(sockPath) || 1) - 1);
    if (next === 0) {
      inFlightBySocket.delete(sockPath);
      const waiters = socketDrainWaiters.get(sockPath);
      if (waiters) {
        for (const resolve of waiters) resolve(true);
        socketDrainWaiters.delete(sockPath);
      }
    } else {
      inFlightBySocket.set(sockPath, next);
    }
  }

  function waitForSocketDrain(sockPath, drainMs) {
    if (!inFlightBySocket.get(sockPath)) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const set = socketDrainWaiters.get(sockPath);
        if (set) {
          set.delete(done);
          if (set.size === 0) socketDrainWaiters.delete(sockPath);
        }
        resolve(ok);
      };
      const timer = setTimeout(() => done(false), drainMs);
      if (typeof timer.unref === 'function') timer.unref();
      if (!socketDrainWaiters.has(sockPath)) socketDrainWaiters.set(sockPath, new Set());
      socketDrainWaiters.get(sockPath).add(done);
    });
  }

  // Async buffered Upstash Redis + $0 local disk telemetry (fire-and-forget, never blocks queries).
  const metricsBuffer = [];
  let flushingMetrics = false;
  let metricsFlushedCount = 0;
  let metricsSkippedCanary = 0;

  const localDays = new Map(); // day -> { dau: Set<string>, searches: number, clients: Record<string,number>, sources: Record<string,number>, dirty: boolean }
  const MAX_LOCAL_DAU_PER_DAY = 100_000;

  function loadLocalDay(day) {
    let rec = localDays.get(day);
    if (rec) return rec;
    rec = { dau: new Set(), searches: 0, clients: {}, sources: {}, dirty: false };
    if (telemetryDir) {
      try {
        const file = path.join(telemetryDir, `daily-${day}.json`);
        if (fs.existsSync(file)) {
          const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
          if (Array.isArray(parsed?.dauHashes)) {
            for (const h of parsed.dauHashes.slice(0, MAX_LOCAL_DAU_PER_DAY)) rec.dau.add(String(h));
          }
          rec.searches = Number(parsed?.searches) || 0;
          if (parsed?.clients && typeof parsed.clients === 'object') rec.clients = { ...parsed.clients };
          if (parsed?.sources && typeof parsed.sources === 'object') rec.sources = { ...parsed.sources };
        }
      } catch { /* start fresh for day */ }
    }
    localDays.set(day, rec);
    // Keep at most 14 days in memory.
    if (localDays.size > 14) {
      const oldest = [...localDays.keys()].sort()[0];
      if (oldest && oldest !== day) localDays.delete(oldest);
    }
    return rec;
  }

  function persistLocalTelemetry() {
    if (!telemetryDir) return 0;
    let written = 0;
    for (const [day, rec] of localDays.entries()) {
      if (!rec.dirty) continue;
      try {
        fs.mkdirSync(telemetryDir, { recursive: true });
        const file = path.join(telemetryDir, `daily-${day}.json`);
        const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(tmp, `${JSON.stringify({
          day,
          dau: rec.dau.size,
          searches: rec.searches,
          clients: rec.clients,
          sources: rec.sources,
          dauHashes: [...rec.dau],
          updatedAt: new Date().toISOString(),
        }, null, 2)}\n`, 'utf8');
        fs.renameSync(tmp, file);
        rec.dirty = false;
        written += 1;
      } catch { /* best-effort */ }
    }
    return written;
  }

  function readTelemetrySummary() {
    const today = utcDayString();
    const days = [];
    let totalSearches = 0;
    for (let i = 0; i < 7; i += 1) {
      const d = utcDayString(new Date(Date.now() - i * 86_400_000));
      const rec = loadLocalDay(d);
      totalSearches += rec.searches;
      days.push({
        day: d,
        dau: rec.dau.size,
        searches: rec.searches,
        clients: { ...rec.clients },
        sources: { ...rec.sources },
      });
    }
    return {
      ok: true,
      storage: hasValidUpstash ? 'local+upstash' : 'local',
      today: days[0],
      last7Days: days,
      totals: {
        searches7d: totalSearches,
        skippedCanary: metricsSkippedCanary,
      },
    };
  }

  function enqueueSearchMetrics({ ip, client, source }) {
    const day = utcDayString();
    const hashedIp = crypto.createHmac('sha256', dailySalt(day)).update(String(ip || 'unknown')).digest('hex');
    const clientBucket = normalizeClientBucket(client);
    const sourceBucket = normalizeHeaderToken(source, 'mcp');

    const rec = loadLocalDay(day);
    if (rec.dau.size < MAX_LOCAL_DAU_PER_DAY) rec.dau.add(hashedIp);
    rec.searches += 1;
    rec.clients[clientBucket] = (rec.clients[clientBucket] || 0) + 1;
    rec.sources[sourceBucket] = (rec.sources[sourceBucket] || 0) + 1;
    rec.dirty = true;

    if (!hasValidUpstash) return;
    const cmds = [
      ['SADD', `rb:dau:${day}`, hashedIp],
      ['HINCRBY', `rb:clients:${day}`, clientBucket, '1'],
      ['HINCRBY', `rb:sources:${day}`, sourceBucket, '1'],
      ['HINCRBY', 'rb:totals', 'search', '1'],
    ];
    for (const cmd of cmds) {
      if (metricsBuffer.length >= MAX_METRICS_BUFFER) metricsBuffer.shift();
      metricsBuffer.push(cmd);
    }
  }

  async function flushMetrics() {
    const localWritten = persistLocalTelemetry();
    if (flushingMetrics || !metricsBuffer.length || !hasValidUpstash || typeof fetchFn !== 'function') {
      return { flushed: 0, localWritten };
    }
    flushingMetrics = true;
    const batch = metricsBuffer.splice(0, metricsBuffer.length);
    try {
      const endpoint = `${String(upstashUrl).replace(/\/+$/, '')}/pipeline`;
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${upstashToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(batch),
      });
      if (res && res.ok !== false) {
        metricsFlushedCount += batch.length;
      }
      return { flushed: batch.length, localWritten, ok: Boolean(res?.ok !== false) };
    } catch {
      return { flushed: 0, localWritten, ok: false };
    } finally {
      flushingMetrics = false;
    }
  }

  async function invokeActiveWorker(method, params) {
    const targetSocket = activeSocketPath;
    if (!targetSocket) throw new Error('no active worker socket');
    trackSocketStart(targetSocket);
    try {
      return await callUnixWorker(targetSocket, method, params, { timeoutMs: workerTimeoutMs });
    } finally {
      trackSocketEnd(targetSocket);
    }
  }

  /**
   * Zero-drop worker socket swap:
   *  1. Probe newSocketPath via `health` RPC (refuse swap if unhealthy).
   *  2. Atomically switch `activeSocketPath` and clear stale result cache.
   *  3. Wait up to `drainMs` for in-flight RPCs on the old socket to finish cleanly.
   */
  async function swapWorker(newSocketPath, { drainMs = DEFAULT_DRAIN_MS, shutdownOld = false } = {}) {
    if (!newSocketPath) throw new Error('swapWorker requires newSocketPath');
    const health = await callUnixWorker(newSocketPath, 'health', {}, { timeoutMs: Math.min(workerTimeoutMs, 5_000) });
    if (!health || health.ok !== true) {
      throw new Error(`candidate worker at ${newSocketPath} is not healthy (status=${health?.status || 'unknown'})`);
    }
    const previousSocket = activeSocketPath;
    activeSocketPath = newSocketPath;
    cache.clear();
    let drained = true;
    if (previousSocket && previousSocket !== newSocketPath) {
      drained = await waitForSocketDrain(previousSocket, drainMs);
      if (shutdownOld) {
        callUnixWorker(previousSocket, 'shutdown', {}, { timeoutMs: 2_000 }).catch(() => {});
      }
    }
    return {
      ok: true,
      previousSocket,
      activeSocket: activeSocketPath,
      drained,
      health,
    };
  }

  async function reloadWorkerFromSymlink({ drainMs = DEFAULT_DRAIN_MS, shutdownOld = false } = {}) {
    if (!configuredSocket) throw new Error('no configured workerSocket symlink to reload');
    const resolved = fs.realpathSync(configuredSocket);
    return swapWorker(resolved, { drainMs, shutdownOld });
  }

  async function handleMcpJsonRpc(msg, req, rawBody, signal = null) {
    const { id, method, params } = msg || {};
    const isNotification = id === undefined || id === null;
    if (isNotification) return { statusCode: 202, body: null };

    const ok = (result) => ({ statusCode: 200, body: { jsonrpc: '2.0', id, result } });
    const err = (code, message) => ({ statusCode: 200, body: { jsonrpc: '2.0', id, error: { code, message } } });

    switch (method) {
      case 'initialize':
        return ok({
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        });
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: [SEARCH_RUVNET_TOOL] });
      case 'tools/call': {
        const name = params?.name;
        const args = params?.arguments || {};
        if (name !== 'search_ruvnet') return err(-32602, `unknown tool: ${name}`);
        const query = String(args.query || '').trim();
        if (!query) return err(-32602, 'query is required');
        const k = Math.max(1, Math.min(20, parseInt(args.k ?? 6, 10) || 6));
        const mode = typeof args.mode === 'string' ? args.mode : 'auto';
        const repos = Array.isArray(args.repos) && args.repos.length > 0
          ? args.repos.map((r) => String(r ?? '').trim()).sort()
          : undefined;
        const repo = typeof args.repo === 'string' && args.repo.trim() ? args.repo.trim() : undefined;
        const store = typeof args.store === 'string' && args.store.trim() ? args.store.trim() : undefined;

        const isCanary = verifyCanarySignature({
          secret: canaryHmacSecret,
          sig: req.headers['x-canary-sig'],
          body: rawBody,
          timestamp: req.headers['x-canary-ts'],
        });
        if (isCanary) {
          metricsSkippedCanary += 1;
        } else {
          enqueueSearchMetrics({
            ip: extractClientIp(req),
            client: req.headers['x-ruvnet-client'] || req.headers['user-agent'],
            source: req.headers['x-ruvnet-source'] || 'mcp',
          });
        }

        const cacheKey = JSON.stringify({
          query,
          k,
          mode,
          repos: repos || null,
          repo: repo || null,
          store: store || null,
        });
        const cachedValue = cache.get(cacheKey);
        if (cachedValue) {
          return ok({
            ...cachedValue,
            structuredContent: {
              ...cachedValue.structuredContent,
              cached: true,
            },
          });
        }

        try {
          const workerParams = {
            query,
            k,
            mode,
            ...(repos ? { repos } : {}),
            ...(repo ? { repo } : {}),
            ...(store ? { store } : {}),
          };
          const workerRes = await semaphore.run(
            () => invokeActiveWorker('search_ruvnet', workerParams),
            { signal },
          );
          const bodyText = formatSearchBody(workerRes);
          const compactReceipt = workerRes?.receipt ? formatCompactReceipt(workerRes.receipt) : null;
          const results = Array.isArray(workerRes?.results) ? workerRes.results : [];
          const retrieval = buildSafeRetrievalEnvelope({ query, k, results });
          const toolResult = {
            content: [{ type: 'text', text: bodyText }],
            isError: false,
            structuredContent: {
              answer: bodyText,
              query,
              k,
              mode,
              repos: workerRes?.repos || [],
              results,
              retrieval,
              evidence: workerRes?.evidence || null,
              implementation: workerRes?.implementation || null,
              adrCollision: workerRes?.adrCollision || null,
              corpusAge: workerRes?.corpusAge || null,
              relatedSources: Array.isArray(workerRes?.relatedSources) ? workerRes.relatedSources : [],
              receipt: workerRes?.receipt || null,
              grounding: compactReceipt,
              corpus: workerRes?.corpus || null,
              cached: false,
            },
          };
          cache.set(cacheKey, toolResult);
          return ok(toolResult);
        } catch (workerErr) {
          if (workerErr?.code === 'QUEUE_OVERFLOW') {
            return {
              statusCode: 503,
              headers: { 'Retry-After': String(workerErr.retryAfter ?? 2) },
              body: {
                jsonrpc: '2.0',
                id,
                error: { code: -32003, message: workerErr.message || 'worker queue full' },
              },
            };
          }
          if (workerErr?.code === 'REQUEST_ABORTED') {
            return { statusCode: 499, body: null };
          }
          return ok({
            content: [{ type: 'text', text: `search_ruvnet error: ${workerErr.message}` }],
            isError: true,
          });
        }
      }
      default:
        return err(-32601, `method not found: ${method}`);
    }
  }

  async function onRequest(req, res) {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/livez') {
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && pathname === '/readyz') {
      try {
        const health = await invokeActiveWorker('health', {});
        if (health?.ok === true) {
          return sendJson(res, 200, { ok: true, status: 'ready', worker: health });
        }
        const status = health?.status === 'warming' ? 'warming' : 'unhealthy';
        return sendJson(res, 503, { ok: false, status });
      } catch {
        return sendJson(res, 503, { ok: false, status: 'unhealthy' });
      }
    }

    if (req.method === 'GET' && pathname === '/freshness') {
      try {
        const freshness = await invokeActiveWorker('freshness', {});
        return sendJson(res, 200, {
          gen: freshness?.gen ?? 'unknown',
          tag: freshness?.tag ?? 'unknown',
          builtAt: freshness?.builtAt ?? null,
          ageHours: freshness?.ageHours ?? null,
          brainVersion: freshness?.brainVersion ?? null,
          worksWithBrain: freshness?.worksWithBrain ?? null,
          publicStores: Array.isArray(freshness?.publicStores) ? freshness.publicStores : [],
        });
      } catch {
        return sendJson(res, 503, { ok: false, status: 'unhealthy' });
      }
    }

    if (req.method === 'GET' && pathname === '/telemetry') {
      return sendJson(res, 200, readTelemetrySummary());
    }

    if (req.method === 'GET' && pathname === '/mcp') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      const timer = setInterval(() => {
        if (!res.writableEnded) {
          try { res.write(': keepalive\n\n'); } catch { /* ignore */ }
        }
      }, sseKeepaliveMs);
      if (typeof timer.unref === 'function') timer.unref();
      const entry = { res, timer };
      sseClients.add(entry);
      req.on('close', () => {
        clearInterval(timer);
        sseClients.delete(entry);
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/mcp') {
      const ac = new AbortController();
      const abortOnDisconnect = () => {
        if (!res.writableEnded) ac.abort();
      };
      req.on('aborted', abortOnDisconnect);
      res.on('close', abortOnDisconnect);

      let rawBody;
      try {
        rawBody = await readRequestBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: err.message },
        });
      }
      let msg;
      try {
        msg = JSON.parse(rawBody);
      } catch {
        return sendJson(res, 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'parse error' },
        });
      }
      const outcome = await handleMcpJsonRpc(msg, req, rawBody, ac.signal);
      if (res.writableEnded || res.destroyed) return;
      if (outcome.body === null) {
        res.writeHead(outcome.statusCode, outcome.headers || {});
        res.end();
        return;
      }
      return sendJson(res, outcome.statusCode, outcome.body, outcome.headers || {});
    }

    return sendJson(res, 404, { ok: false, error: 'not found' });
  }

  async function start() {
    if (server) return { host, port: boundPort, url: `http://${host}:${boundPort}` };
    server = http.createServer((req, res) => {
      onRequest(req, res).catch((err) => {
        sendJson(res, 500, { ok: false, error: err?.message || 'internal server error' });
      });
    });
    await new Promise((resolve, reject) => {
      const onErr = (err) => { server.off('listening', onListen); reject(err); };
      const onListen = () => { server.off('error', onErr); resolve(); };
      server.once('error', onErr);
      server.once('listening', onListen);
      server.listen(port, host);
    });
    const addr = server.address();
    boundPort = typeof addr === 'object' && addr ? addr.port : port;

    if ((hasValidUpstash || telemetryDir) && metricsFlushIntervalMs > 0) {
      metricsTimer = setInterval(() => {
        flushMetrics().catch(() => {});
      }, metricsFlushIntervalMs);
      if (typeof metricsTimer.unref === 'function') metricsTimer.unref();
    }

    if (options.registerSighup) {
      sighupHandler = () => {
        reloadWorkerFromSymlink().catch((err) => {
          console.error(`[hosted-frontend] SIGHUP worker reload failed: ${err.message}`);
        });
      };
      process.on('SIGHUP', sighupHandler);
    }

    return { host, port: boundPort, url: `http://${host}:${boundPort}` };
  }

  async function stop() {
    if (sighupHandler) {
      process.off('SIGHUP', sighupHandler);
      sighupHandler = null;
    }
    if (metricsTimer) {
      clearInterval(metricsTimer);
      metricsTimer = null;
    }
    await flushMetrics().catch(() => {});
    for (const entry of sseClients) {
      clearInterval(entry.timer);
      try { entry.res.end(); } catch { /* ignore */ }
    }
    sseClients.clear();
    if (server) {
      await new Promise((resolve) => server.close(() => resolve()));
      server = null;
    }
  }

  return {
    start,
    stop,
    swapWorker,
    reloadWorkerFromSymlink,
    flushMetrics,
    getActiveSocket: () => activeSocketPath,
    getCacheStats: () => cache.stats(),
    getSemaphoreStats: () => semaphore.stats(),
    getMetricsStats: () => ({
      buffered: metricsBuffer.length,
      flushed: metricsFlushedCount,
      skippedCanary: metricsSkippedCanary,
    }),
  };
}

if (isDirectInvocation(import.meta.url)) {
  const port = Number(process.env.RUVNET_HOSTED_PORT) || 8080;
  const host = process.env.RUVNET_HOSTED_HOST || '0.0.0.0';
  const frontend = createHostedFrontend({
    host,
    port,
    registerSighup: true,
  });
  let exiting = false;
  const shutdown = (signal) => {
    if (exiting) return;
    exiting = true;
    console.error(`[hosted-frontend] received ${signal}, shutting down...`);
    frontend.stop().finally(() => process.exit(0));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  frontend.start().then(({ url }) => {
    console.error(`[hosted-frontend] listening on ${url} (worker=${frontend.getActiveSocket() || 'unset'})`);
  }).catch((err) => {
    console.error(`[hosted-frontend] failed to start: ${err.message}`);
    process.exit(1);
  });
}
