#!/usr/bin/env node
// hosted-worker.mjs — Read-only Unix-socket JSON-RPC worker for hosted RuvNet Brain MCP (v5.5).
//
// Runs strictly in hosted mode (RUVNET_BRAIN_HOSTED=1):
//   - Serves only public stores (PRIVATE-STORES.json fenced out by discoverRepos/searchAll).
//   - Never writes evidence.jsonl, retrieval traces, or wipes model caches on disk.
//   - Returns pure receipts (via buildReceipt) so thin client proxies can persist locally.
//   - Tracks in-flight requests and drains gracefully on SIGTERM/SIGINT or JSON-RPC shutdown.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDirectInvocation } from '../plugin/scripts/entrypoint.mjs';
import { discoverRepos, filterHostedPublicRepos, searchAll } from './forge-ask-all.mjs';
import { buildReceipt } from './forge-evidence.mjs';
import { guardPassages } from './forge-guard-injection.mjs';

const DEFAULT_DRAIN_TIMEOUT_MS = 30_000;
const MAX_LINE_BYTES = 1024 * 1024; // 1 MiB guard per JSON-RPC line

function readJsonQuiet(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Derive corpus freshness metadata from `kbDir` (manifest.json / SOURCE.json + public store list).
 */
export function readCorpusFreshness(kbDir, { discoverFn = discoverRepos, genOverride = null } = {}) {
  const prevHosted = process.env.RUVNET_BRAIN_HOSTED;
  process.env.RUVNET_BRAIN_HOSTED = '1';
  let publicStores = [];
  try {
    if (kbDir && fs.existsSync(kbDir)) {
      publicStores = discoverFn(kbDir);
    }
  } catch {
    publicStores = [];
  } finally {
    if (prevHosted === undefined) delete process.env.RUVNET_BRAIN_HOSTED;
    else process.env.RUVNET_BRAIN_HOSTED = prevHosted;
  }

  const manifest = kbDir ? readJsonQuiet(path.join(kbDir, 'manifest.json')) : null;
  const source = kbDir ? readJsonQuiet(path.join(kbDir, 'SOURCE.json')) : null;
  const runtimeIdentity = kbDir ? readJsonQuiet(path.join(kbDir, 'RUNTIME-IDENTITY.json')) : null;

  const builtAt = manifest?.builtAt
    || manifest?.built_at
    || manifest?.builtUtc
    || source?.builtUtc
    || source?.builtAt
    || source?.built_at
    || source?.generatedAt
    || null;
  const tag = manifest?.tag
    || manifest?.releaseTag
    || source?.corpusReleaseTag
    || source?.releaseTag
    || source?.tag
    || process.env.RUVNET_CORPUS_TAG
    || 'unknown';
  const gen = genOverride
    || manifest?.gen
    || manifest?.generation
    || source?.corpusGeneration
    || source?.generation
    || source?.gen
    || process.env.RUVNET_CORPUS_GEN
    || tag;
  const brainVersion = manifest?.brainVersion
    || source?.brainVersion
    || runtimeIdentity?.brainVersion
    || null;
  const worksWithBrain = manifest?.worksWithBrain
    || source?.worksWithBrain
    || (brainVersion ? readerCompatibilityRange(brainVersion) : null);

  let ageHours = null;
  if (builtAt) {
    const ms = Date.parse(builtAt);
    if (Number.isFinite(ms)) {
      ageHours = Number(Math.max(0, (Date.now() - ms) / 3_600_000).toFixed(2));
    }
  }

  return { gen, tag, builtAt, ageHours, brainVersion, worksWithBrain, publicStores };
}

function readerCompatibilityRange(version) {
  const m = String(version || '').match(/^(\d+)\./);
  if (!m) return null;
  const major = Number(m[1]);
  return `>=${major}.0.0 <${major + 1}.0.0`;
}

function writeJsonLine(socket, payload) {
  if (!socket || socket.destroyed || !socket.writable) return;
  try {
    socket.write(`${JSON.stringify(payload)}\n`);
  } catch { /* peer closed */ }
}

/**
 * Create a hosted Unix-socket JSON-RPC worker.
 *
 * Methods:
 *   - `health`        -> { ok, status, inFlight, pid, kbDir, publicStores, corpus }
 *   - `freshness`     -> { gen, tag, builtAt, ageHours, publicStores }
 *   - `search_ruvnet` -> { query, k, repos, perRepo, results, evidence, ..., receipt, corpus }
 *   - `shutdown`      -> { ok: true, draining: true, inFlight } (triggers graceful stop)
 */
export function createHostedWorker(options = {}) {
  const socketPath = options.socketPath || process.env.RUVNET_WORKER_SOCKET;
  const kbDir = options.kbDir || process.env.RUVNET_HOSTED_KB_DIR || path.dirname(fileURLToPath(import.meta.url));
  const searchFn = options.searchFn || searchAll;
  const discoverFn = options.discoverFn || discoverRepos;
  const guardFn = options.guardFn || guardPassages;
  const buildReceiptFn = options.buildReceiptFn || buildReceipt;
  const drainTimeoutMs = Number.isFinite(Number(options.drainTimeoutMs))
    ? Math.max(50, Number(options.drainTimeoutMs))
    : DEFAULT_DRAIN_TIMEOUT_MS;

  if (!socketPath) {
    throw new Error('createHostedWorker requires socketPath (or RUVNET_WORKER_SOCKET)');
  }

  let server = null;
  let started = false;
  let ready = options.ready !== undefined ? Boolean(options.ready) : true;
  let draining = false;
  let inFlight = 0;
  let stopPromise = null;
  const activeSockets = new Set();
  const drainWaiters = new Set();

  function notifyIfDrained() {
    if (inFlight === 0) {
      for (const resolve of drainWaiters) resolve();
      drainWaiters.clear();
    }
  }

  function waitForDrain(timeoutMs) {
    if (inFlight === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const onDone = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        drainWaiters.delete(onDone);
        resolve(true);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        drainWaiters.delete(onDone);
        resolve(false);
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      drainWaiters.add(onDone);
    });
  }

  function getCorpus() {
    return readCorpusFreshness(kbDir, {
      discoverFn,
      genOverride: options.gen || null,
    });
  }

  async function handleRpc(msg) {
    const { id, method, params } = msg || {};
    const hasId = id !== undefined && id !== null;
    const replyOk = (result) => (hasId ? { jsonrpc: '2.0', id, result } : null);
    const replyErr = (code, message) => (hasId ? { jsonrpc: '2.0', id, error: { code, message } } : null);

    switch (method) {
      case 'health': {
        const corpus = getCorpus();
        const status = draining ? 'draining' : (ready ? 'ready' : 'warming');
        return replyOk({
          ok: !draining && ready,
          status,
          inFlight,
          pid: process.pid,
          kbDir,
          publicStores: corpus.publicStores,
          corpus,
        });
      }
      case 'freshness': {
        return replyOk(getCorpus());
      }
      case 'shutdown': {
        const snapshotInFlight = inFlight;
        // Schedule graceful stop right after the response flushes.
        setImmediate(() => { stop().catch(() => {}); });
        return replyOk({ ok: true, draining: true, inFlight: snapshotInFlight });
      }
      case 'search_ruvnet': {
        if (draining) return replyErr(-32001, 'worker draining');
        if (!ready) return replyErr(-32002, 'worker warming');
        const query = String(params?.query || '').trim();
        if (!query) return replyErr(-32602, 'query is required');
        const k = Math.max(1, Math.min(20, parseInt(params?.k ?? 6, 10) || 6));
        const mode = typeof params?.mode === 'string' ? params.mode : 'auto';
        const rawRequestedRepos = Array.isArray(params?.repos)
          ? params.repos
          : (typeof params?.repo === 'string' && params.repo.trim()
              ? [params.repo]
              : (typeof params?.store === 'string' && params.store.trim() ? [params.store] : null));

        const repoFilter = rawRequestedRepos && rawRequestedRepos.length > 0
          ? filterHostedPublicRepos(kbDir, rawRequestedRepos, { discoverFn })
          : { explicit: false, allowed: [], rejected: [] };

        // CRITICAL: if the caller explicitly requested repo(s) and EVERY requested repo was rejected
        // (private, path traversal, or unknown), return an empty result — NEVER fall back to an
        // unscoped public search.
        if (repoFilter.explicit && repoFilter.allowed.length === 0) {
          const emptyReceipt = buildReceiptFn({ query, repos: [], results: [] });
          return replyOk({
            query,
            k,
            mode,
            repos: [],
            perRepo: {},
            results: [],
            evidence: { grade: 'insufficient_evidence', topScore: null, droppedIrrelevant: 0, caveat: null },
            adrCollision: null,
            implementation: null,
            routing: null,
            corpusAge: null,
            relatedSources: [],
            receipt: emptyReceipt,
            corpus: getCorpus(),
          });
        }

        const requestedRepos = repoFilter.explicit ? repoFilter.allowed : undefined;

        inFlight += 1;
        try {
          process.env.RUVNET_BRAIN_HOSTED = '1';
          const searched = await searchFn({
            dir: kbDir,
            query,
            k,
            mode,
            repos: requestedRepos,
            allowFullCorpus: false,
          });
          const rawResults = Array.isArray(searched?.results) ? searched.results : [];
          const results = guardFn ? guardFn(rawResults) : rawResults;
          const usedRepos = Array.isArray(searched?.repos) ? searched.repos : [];
          const receipt = searched?.receipt && searched.receipt.v === 1
            ? searched.receipt
            : buildReceiptFn({ query, repos: usedRepos, results });
          return replyOk({
            query,
            k,
            mode,
            repos: usedRepos,
            perRepo: searched?.perRepo || {},
            results,
            evidence: searched?.evidence || null,
            adrCollision: searched?.adrCollision || null,
            implementation: searched?.implementation || null,
            routing: searched?.routing || null,
            corpusAge: searched?.corpusAge || null,
            relatedSources: searched?.relatedSources || [],
            receipt,
            corpus: getCorpus(),
          });
        } catch (err) {
          return replyErr(-32603, err?.message || 'search_ruvnet failed');
        } finally {
          inFlight -= 1;
          notifyIfDrained();
        }
      }
      default:
        return replyErr(-32601, `method not found: ${method}`);
    }
  }

  function onConnection(socket) {
    activeSockets.add(socket);
    socket.on('close', () => { activeSockets.delete(socket); });
    socket.on('error', () => { activeSockets.delete(socket); });

    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      buffer += chunk;
      if (buffer.length > MAX_LINE_BYTES) {
        writeJsonLine(socket, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'request too large' } });
        socket.destroy();
        return;
      }
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          writeJsonLine(socket, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
          continue;
        }
        handleRpc(msg)
          .then((res) => { if (res) writeJsonLine(socket, res); })
          .catch((err) => {
            if (msg?.id !== undefined && msg?.id !== null) {
              writeJsonLine(socket, {
                jsonrpc: '2.0',
                id: msg.id,
                error: { code: -32603, message: err?.message || 'internal error' },
              });
            }
          });
      }
    });
  }

  async function start() {
    if (started) return { socketPath };
    process.env.RUVNET_BRAIN_HOSTED = '1';
    fs.mkdirSync(path.dirname(socketPath), { recursive: true });
    try {
      if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
    } catch { /* stale socket best-effort cleanup */ }

    server = net.createServer(onConnection);
    await new Promise((resolve, reject) => {
      const onErr = (err) => { server.off('listening', onListen); reject(err); };
      const onListen = () => { server.off('error', onErr); resolve(); };
      server.once('error', onErr);
      server.once('listening', onListen);
      server.listen(socketPath);
    });
    try { fs.chmodSync(socketPath, 0o600); } catch { /* best-effort */ }
    started = true;
    return { socketPath };
  }

  async function stop(stopOpts = {}) {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      draining = true;
      const waitMs = Number.isFinite(Number(stopOpts.drainTimeoutMs))
        ? Math.max(0, Number(stopOpts.drainTimeoutMs))
        : drainTimeoutMs;
      const drained = await waitForDrain(waitMs);
      for (const sock of activeSockets) {
        try { sock.end(); } catch { /* ignore */ }
      }
      if (server) {
        await new Promise((resolve) => {
          server.close(() => resolve());
          // Ensure stubborn sockets do not stall shutdown forever.
          for (const sock of activeSockets) {
            try { sock.destroy(); } catch { /* ignore */ }
          }
        });
        server = null;
      }
      if (started) {
        try {
          if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
        } catch { /* ignore */ }
      }
      started = false;
      return { drained, remainingInFlight: inFlight };
    })();
    return stopPromise;
  }

  return {
    socketPath,
    kbDir,
    start,
    stop,
    setReady(value) { ready = Boolean(value); },
    getStatus() {
      return {
        started,
        ready,
        draining,
        inFlight,
        socketPath,
        kbDir,
      };
    },
  };
}

function parseCliArgs(argv) {
  const get = (flag) => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
  };
  return {
    socketPath: get('--socket') || process.env.RUVNET_WORKER_SOCKET,
    kbDir: get('--kb-dir') || process.env.RUVNET_HOSTED_KB_DIR || path.dirname(fileURLToPath(import.meta.url)),
  };
}

if (isDirectInvocation(import.meta.url)) {
  const { socketPath, kbDir } = parseCliArgs(process.argv.slice(2));
  if (!socketPath) {
    console.error('Usage: node kb/hosted-worker.mjs --socket <unix-socket-path> [--kb-dir <kb-dir>]');
    process.exit(2);
  }
  const worker = createHostedWorker({ socketPath, kbDir });
  let exiting = false;
  const shutdown = (signal) => {
    if (exiting) return;
    exiting = true;
    console.error(`[hosted-worker] received ${signal}, draining...`);
    worker.stop().finally(() => process.exit(0));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  worker.start().then(() => {
    console.error(`[hosted-worker] listening on ${socketPath} (kbDir=${kbDir})`);
  }).catch((err) => {
    console.error(`[hosted-worker] failed to start: ${err.message}`);
    process.exit(1);
  });
}
