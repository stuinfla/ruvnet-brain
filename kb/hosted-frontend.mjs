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
import { fileURLToPath } from 'node:url';
import { formatCompactReceipt } from './forge-evidence.mjs';
import { createHostedWorker } from './hosted-worker.mjs';

export { createHostedWorker };

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'ruvnet-brain-hosted', version: '1.0.0' };
const DEFAULT_CACHE_MAX = 256;
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_WORKER_TIMEOUT_MS = 30_000;
const DEFAULT_DRAIN_MS = 45_000;
const DEFAULT_METRICS_FLUSH_MS = 5_000;
const DEFAULT_SSE_KEEPALIVE_MS = 15_000;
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
export function signCanaryHeader(secret, payload = 'canary') {
  return crypto.createHmac('sha256', String(secret)).update(String(payload)).digest('hex');
}

/**
 * Constant-time verification of `X-Canary-Sig` against the configured HMAC secret.
 */
export function verifyCanarySignature({ secret, sig, body = '', timestamp = '' }) {
  if (!secret || !sig) return false;
  const provided = String(sig).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) return false;
  const providedBuf = Buffer.from(provided, 'hex');
  const candidates = ['canary'];
  if (timestamp) candidates.push(String(timestamp));
  if (body) candidates.push(String(body));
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

/**
 * Async FIFO concurrency semaphore (default concurrency 1 for heavy worker RPCs).
 */
export function heavySemaphore(maxConcurrent = 1) {
  const limit = Math.max(1, Number(maxConcurrent) || 1);
  let active = 0;
  const queue = [];

  async function run(fn) {
    if (active >= limit) {
      await new Promise((resolve) => queue.push(resolve));
    }
    active += 1;
    try {
      return await fn();
    } finally {
      active -= 1;
      const next = queue.shift();
      if (next) next();
    }
  }

  return {
    run,
    stats() {
      return { active, queued: queue.length, limit };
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
      const nl = buffer.indexOf('\n');
      if (nl < 0) return;
      const line = buffer.slice(0, nl).trim();
      if (!line) return;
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
    });
  });
}

function formatSearchBody(workerRes) {
  const results = Array.isArray(workerRes?.results) ? workerRes.results : [];
  const repos = Array.isArray(workerRes?.repos) ? workerRes.repos : [];
  const line = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ');
  if (!results.length) {
    return `Searched ${repos.length} public RuvNet repo(s) (${repos.join(', ') || 'none'}). No matching documents were returned.`;
  }
  const header = `Searched ${repos.length} public RuvNet repo(s) (${repos.join(', ')}).\n\n`;
  const docs = results.map((r, i) => {
    const body = String(r.fullText || r.text || '');
    return `#${i + 1}  repo=${line(r.repo)}  (relevance ${r.ceScore == null ? 'n/a' : Number(r.ceScore).toFixed(3)})\n`
      + `path : ${line(r.repo)}/${line(r.path)}\n`
      + `title: ${line(r.title)}\n`
      + `-----\n${body}\n`;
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

function extractClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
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

function sendJson(res, statusCode, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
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
  const canaryHmacSecret = options.canaryHmacSecret ?? process.env.RUVNET_CANARY_HMAC_SECRET ?? '';
  const fetchFn = options.fetchFn || globalThis.fetch;
  const metricsFlushIntervalMs = Number(options.metricsFlushIntervalMs) || DEFAULT_METRICS_FLUSH_MS;
  const sseKeepaliveMs = Number(options.sseKeepaliveMs) || DEFAULT_SSE_KEEPALIVE_MS;

  const cache = createLruCache({
    maxEntries: Number(options.cacheMaxEntries) || DEFAULT_CACHE_MAX,
    ttlMs: Number(options.cacheTtlMs) || DEFAULT_CACHE_TTL_MS,
  });
  const semaphore = heavySemaphore(Number(options.maxConcurrentHeavy) || 1);

  // Per-day rotating in-memory salt (never persists raw IPs).
  const saltBase = options.metricsSalt || process.env.RUVNET_METRICS_SALT || crypto.randomBytes(32).toString('hex');
  const dailySalt = options.dailySaltFn || ((day) => crypto.createHmac('sha256', saltBase).update(day).digest('hex'));

  let activeSocketPath = configuredSocket;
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

  // Async buffered Upstash Redis metrics queue (fire-and-forget, never blocks queries).
  const metricsBuffer = [];
  let flushingMetrics = false;
  let metricsFlushedCount = 0;
  let metricsSkippedCanary = 0;

  function enqueueSearchMetrics({ ip, client, source }) {
    if (!upstashUrl || !upstashToken) return;
    const day = utcDayString();
    const hashedIp = crypto.createHmac('sha256', dailySalt(day)).update(String(ip || 'unknown')).digest('hex');
    const cmds = [
      ['SADD', `rb:dau:${day}`, hashedIp],
      ['HINCRBY', `rb:clients:${day}`, normalizeHeaderToken(client, 'unknown'), '1'],
      ['HINCRBY', `rb:sources:${day}`, normalizeHeaderToken(source, 'mcp'), '1'],
      ['HINCRBY', 'rb:totals', 'search', '1'],
    ];
    for (const cmd of cmds) {
      if (metricsBuffer.length >= MAX_METRICS_BUFFER) metricsBuffer.shift();
      metricsBuffer.push(cmd);
    }
  }

  async function flushMetrics() {
    if (flushingMetrics || !metricsBuffer.length || !upstashUrl || !upstashToken || typeof fetchFn !== 'function') {
      return { flushed: 0 };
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
      return { flushed: batch.length, ok: Boolean(res?.ok !== false) };
    } catch {
      return { flushed: 0, ok: false };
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

  async function handleMcpJsonRpc(msg, req, rawBody) {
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
        const repos = Array.isArray(args.repos)
          ? args.repos.map((r) => String(r || '').trim()).filter(Boolean).sort()
          : undefined;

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

        const cacheKey = JSON.stringify({ query, k, mode, repos: repos || null });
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
          const workerRes = await semaphore.run(() =>
            invokeActiveWorker('search_ruvnet', { query, k, mode, repos }));
          const bodyText = formatSearchBody(workerRes);
          const compactReceipt = workerRes?.receipt ? formatCompactReceipt(workerRes.receipt) : null;
          const toolResult = {
            content: [{ type: 'text', text: bodyText }],
            structuredContent: {
              query,
              k,
              repos: workerRes?.repos || [],
              results: workerRes?.results || [],
              evidence: workerRes?.evidence || null,
              receipt: workerRes?.receipt || null,
              grounding: compactReceipt,
              corpus: workerRes?.corpus || null,
              cached: false,
            },
          };
          cache.set(cacheKey, toolResult);
          return ok(toolResult);
        } catch (workerErr) {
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
          publicStores: Array.isArray(freshness?.publicStores) ? freshness.publicStores : [],
        });
      } catch {
        return sendJson(res, 503, { ok: false, status: 'unhealthy' });
      }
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
      const outcome = await handleMcpJsonRpc(msg, req, rawBody);
      if (outcome.body === null) {
        res.writeHead(outcome.statusCode);
        res.end();
        return;
      }
      return sendJson(res, outcome.statusCode, outcome.body);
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

    if (upstashUrl && upstashToken && metricsFlushIntervalMs > 0) {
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

function isMain() {
  try {
    return Boolean(process.argv[1])
      && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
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
