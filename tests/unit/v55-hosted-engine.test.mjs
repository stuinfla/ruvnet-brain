import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  bm25Corpus,
  clearMbmCache,
  discoverRepos,
  filterHostedPublicRepos,
  getMbmCacheStats,
  searchAll,
} from '../../kb/forge-ask-all.mjs';
import {
  buildReceipt,
  recordAnswer,
} from '../../kb/forge-evidence.mjs';
import {
  createHostedFrontend,
  createHostedWorker,
  extractClientIp,
  heavySemaphore,
  normalizeClientBucket,
  signCanaryHeader,
  verifyCanarySignature,
} from '../../kb/hosted-frontend.mjs';
import { parseRetrievalResult } from '../../kb/retrieval-result.mjs';
import { brainAnsweredResponse } from '../../plugin/scripts/grounding-answer.mjs';
import { parseSearchResult } from '../../plugin/mcp/structured-response.mjs';

const tempDirs = [];

function makeTempDir(prefix = 'v55-hosted-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeSocketPath(dir, name) {
  // Keep Unix socket paths short (<100 chars on macOS).
  return path.join(dir, `${name}.sock`);
}

afterEach(() => {
  delete process.env.RUVNET_BRAIN_HOSTED;
  delete process.env.RUVNET_KB_LRU_MAX;
  delete process.env.RUVNET_EVIDENCE_FILE;
  clearMbmCache();
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe('v5.5 hosted engine — _mbm LRU cap', () => {
  it('promotes on .get() and evicts oldest entry when reaching RUVNET_KB_LRU_MAX', () => {
    const dir = makeTempDir('mbm-lru-');
    const stores = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
    for (const s of stores) {
      fs.writeFileSync(
        path.join(dir, `${s}.passages.jsonl`),
        `${JSON.stringify({ path: `${s}.md`, title: s, text: `store ${s} vector search` })}\n`,
      );
    }

    process.env.RUVNET_KB_LRU_MAX = '4';
    clearMbmCache();

    // Load 4 entries -> fills cap cleanly.
    bm25Corpus(dir, 'alpha');
    bm25Corpus(dir, 'beta');
    bm25Corpus(dir, 'gamma');
    bm25Corpus(dir, 'delta');
    expect(getMbmCacheStats().size).toBe(4);
    expect(getMbmCacheStats().evictions).toBe(0);

    // Promote 'alpha' via cache hit -> 'beta' becomes oldest.
    bm25Corpus(dir, 'alpha');
    // Insert 'epsilon' -> must evict 'beta', keeping 'alpha'.
    bm25Corpus(dir, 'epsilon');
    const afterFirstEvict = getMbmCacheStats();
    expect(afterFirstEvict.size).toBe(4);
    expect(afterFirstEvict.evictions).toBe(1);
    expect(afterFirstEvict.keys).toContain(`${dir}|alpha`);
    expect(afterFirstEvict.keys).not.toContain(`${dir}|beta`);

    // Insert 'zeta' -> must evict 'gamma'.
    bm25Corpus(dir, 'zeta');
    const afterSecondEvict = getMbmCacheStats();
    expect(afterSecondEvict.size).toBe(4);
    expect(afterSecondEvict.evictions).toBe(2);
    expect(afterSecondEvict.keys).not.toContain(`${dir}|gamma`);
    expect(afterSecondEvict.keys).toContain(`${dir}|zeta`);
  });
});

describe('v5.5 hosted engine — RUVNET_BRAIN_HOSTED=1 read-only & privacy guards', () => {
  it('filters out PRIVATE-STORES.json entries in discoverRepos when hosted', () => {
    const dir = makeTempDir('private-fence-');
    fs.writeFileSync(path.join(dir, 'ruvector.rvf'), '');
    fs.writeFileSync(path.join(dir, 'ruflo.big.rvf'), '');
    fs.writeFileSync(path.join(dir, 'cognitum-seed.rvf'), '');
    fs.writeFileSync(path.join(dir, 'ruv-meetings.rvf'), '');

    // Local mode sees all stores.
    delete process.env.RUVNET_BRAIN_HOSTED;
    expect(discoverRepos(dir)).toEqual(['cognitum-seed', 'ruflo', 'ruv-meetings', 'ruvector']);

    // Hosted mode strictly fences out private stores.
    process.env.RUVNET_BRAIN_HOSTED = '1';
    expect(discoverRepos(dir)).toEqual(['ruflo', 'ruvector']);
  });

  it('produces pure receipt via buildReceipt and recordAnswer with zero disk writes when hosted', () => {
    const dir = makeTempDir('pure-receipt-');
    const evidencePath = path.join(dir, 'evidence.jsonl');
    process.env.RUVNET_EVIDENCE_FILE = evidencePath;
    process.env.RUVNET_BRAIN_HOSTED = '1';

    const sampleResults = [
      {
        repo: 'ruvector',
        path: 'src/index.mjs',
        title: 'RVF Vector Store',
        fullText: 'Install with `npm install @ruvector/rvf`. Exported from https://github.com/ruvnet/ruvector.',
      },
    ];

    const fullReceipt = buildReceipt({
      query: 'how to install rvf',
      repos: ['ruvector'],
      results: sampleResults,
    });
    expect(fullReceipt.v).toBe(1);
    expect(fullReceipt.id).toMatch(/^[0-9a-f]{12}$/);
    expect(fullReceipt.sources.length).toBe(1);
    expect(fullReceipt.sources[0].packages.map((p) => p.name)).toContain('@ruvector/rvf');
    expect(fs.existsSync(evidencePath)).toBe(false);

    const compact = recordAnswer({
      query: 'how to install rvf',
      repos: ['ruvector'],
      results: sampleResults,
    });
    expect(compact?.receiptId).toBe(fullReceipt.id);
    expect(compact?.sources?.[0]?.path).toBe('ruvector/src/index.mjs');
    // Zero disk writes in hosted mode.
    expect(fs.existsSync(evidencePath)).toBe(false);
  });

  it('forge-rerank skips fs.rmSync and sets allowRemoteModels=false when hosted', async () => {
    const cacheDir = makeTempDir('ce-hosted-cache-');
    const ceDir = path.join(cacheDir, 'Xenova', 'ms-marco-MiniLM-L-6-v2');
    fs.mkdirSync(ceDir, { recursive: true });
    const sentinel = path.join(ceDir, 'sentinel.onnx');
    fs.writeFileSync(sentinel, 'read-only-model-bytes');

    const observedAllowRemote = [];
    const envObj = { allowRemoteModels: true };
    vi.resetModules();
    vi.doMock('../../kb/resolve-deps.mjs', () => ({
      loadTransformers: async () => ({
        modelCache: cacheDir,
        T: {
          env: envObj,
          AutoTokenizer: {
            from_pretrained: async () => {
              observedAllowRemote.push(envObj.allowRemoteModels);
              throw new Error('simulated model load error');
            },
          },
          AutoModelForSequenceClassification: {
            from_pretrained: async () => { throw new Error('should not reach'); },
          },
        },
      }),
    }));

    process.env.RUVNET_BRAIN_HOSTED = '1';
    try {
      const { warmReranker } = await import('../../kb/forge-rerank.mjs');
      await expect(warmReranker()).rejects.toThrow('simulated model load error');
      expect(observedAllowRemote).toEqual([false]);
      expect(envObj.allowRemoteModels).toBe(false);
      // Hosted mode must NEVER wipe ceDir on error.
      expect(fs.existsSync(sentinel)).toBe(true);
    } finally {
      vi.doUnmock('../../kb/resolve-deps.mjs');
      vi.resetModules();
    }
  });

  it('forge-ask skips materializeModelRevision, fs.rmSync, and remote fallback when hosted', async () => {
    const cacheDir = makeTempDir('embed-hosted-cache-');
    const modelDir = path.join(cacheDir, 'Xenova', 'bge-base-en-v1.5');
    fs.mkdirSync(modelDir, { recursive: true });
    const sentinel = path.join(modelDir, 'sentinel.onnx');
    fs.writeFileSync(sentinel, 'read-only-embedder-bytes');

    const observedAllowRemote = [];
    const envObj = { allowRemoteModels: true };
    const materializeSpy = vi.fn();

    vi.resetModules();
    vi.doMock('../../kb/resolve-deps.mjs', () => ({
      loadRvf: () => ({}),
      loadTransformers: async () => ({
        via: 'mock',
        modelCache: cacheDir,
        T: {
          env: envObj,
          pipeline: async () => {
            observedAllowRemote.push(envObj.allowRemoteModels);
            throw new Error('simulated embedder load error');
          },
        },
      }),
    }));
    vi.doMock('../../kb/model-requirements.mjs', async (importOriginal) => {
      const orig = await importOriginal();
      return {
        ...orig,
        materializeModelRevision: materializeSpy,
        configureTransformersModel: (T, cache) => {
          T.env.cacheDir = cache;
          T.env.localModelPath = cache;
          T.env.allowRemoteModels = true; // prove hosted mode overrides this to false
        },
      };
    });

    process.env.RUVNET_BRAIN_HOSTED = '1';
    try {
      const { warmQueryEmbedder } = await import('../../kb/forge-ask.mjs');
      await expect(warmQueryEmbedder()).rejects.toThrow('simulated embedder load error');
      expect(materializeSpy).not.toHaveBeenCalled();
      expect(observedAllowRemote).toEqual([false]);
      expect(envObj.allowRemoteModels).toBe(false);
      // Hosted mode must NEVER wipe modelDir on error.
      expect(fs.existsSync(sentinel)).toBe(true);
    } finally {
      vi.doUnmock('../../kb/model-requirements.mjs');
      vi.doUnmock('../../kb/resolve-deps.mjs');
      vi.resetModules();
    }
  });

  it('enforces strict public-store allowlist and returns empty result (never unscoped fallback) when all requested repos are private/traversal/unknown', async () => {
    const dir = makeTempDir('allowlist-strict-');
    fs.writeFileSync(path.join(dir, 'ruvector.rvf'), '');
    fs.writeFileSync(path.join(dir, 'ruflo.rvf'), '');
    fs.writeFileSync(path.join(dir, 'cognitum-seed.rvf'), '');

    process.env.RUVNET_BRAIN_HOSTED = '1';

    expect(filterHostedPublicRepos(dir, ['../ruvector', 'foo/bar', 'a\\b', 'cognitum-seed', 'nonexistent'])).toEqual({
      explicit: true,
      allowed: [],
      rejected: ['../ruvector', 'foo/bar', 'a\\b', 'cognitum-seed', 'nonexistent'],
    });
    expect(filterHostedPublicRepos(dir, ['RUVECTOR', '../secret', 'cognitum-seed'])).toEqual({
      explicit: true,
      allowed: ['ruvector'],
      rejected: ['../secret', 'cognitum-seed'],
    });

    // searchAll with private or traversal repos must return 0 hits, never fall back to unscoped public search.
    const privateRes = await searchAll({ dir, query: 'seed appliance', repos: ['cognitum-seed'] });
    expect(privateRes.results).toEqual([]);
    expect(privateRes.repos).toEqual([]);
    expect(privateRes.receipt?.sources).toEqual([]);

    const traversalRes = await searchAll({ dir, query: 'vectors', repos: ['../ruvector', 'foo/bar'] });
    expect(traversalRes.results).toEqual([]);
    expect(traversalRes.repos).toEqual([]);
    expect(traversalRes.receipt?.sources).toEqual([]);

    const scalarPrivateRes = await searchAll({ dir, query: 'seed', repo: 'cognitum-seed' });
    expect(scalarPrivateRes.results).toEqual([]);
    expect(scalarPrivateRes.repos).toEqual([]);
    expect(scalarPrivateRes.receipt?.sources).toEqual([]);

    const scalarStoreRes = await searchAll({ dir, query: 'seed', store: '../ruvector' });
    expect(scalarStoreRes.results).toEqual([]);
    expect(scalarStoreRes.repos).toEqual([]);
    expect(scalarStoreRes.receipt?.sources).toEqual([]);
  });
});

describe('v5.5 hosted engine — Unix-socket worker + HTTP/SSE frontend integration', () => {
  it('serves /livez, /readyz, /freshness, SSE /mcp, JSON-RPC /mcp, LRU cache hits, zero-drop swap, and async Upstash metrics with canary exclusion', async () => {
    const tmp = makeTempDir('hosted-e2e-');
    const kbDir = path.join(tmp, 'kb');
    fs.mkdirSync(kbDir, { recursive: true });
    fs.writeFileSync(path.join(kbDir, 'ruvector.rvf'), '');
    fs.writeFileSync(path.join(kbDir, 'cognitum-seed.rvf'), '');
    fs.writeFileSync(path.join(kbDir, 'manifest.json'), JSON.stringify({
      gen: 'gen-alpha',
      tag: 'corpus-alpha',
      builtAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    }));

    const sock1 = makeSocketPath(tmp, 'w1');
    const sock2 = makeSocketPath(tmp, 'w2');
    const symlinkSock = makeSocketPath(tmp, 'active');

    let worker1Calls = 0;
    let worker2Calls = 0;
    const worker1SeenParams = [];
    let releaseSlowQuery = null;
    let slowQueryStarted = null;
    const slowQueryStartedPromise = new Promise((resolve) => { slowQueryStarted = resolve; });

    const worker1 = createHostedWorker({
      socketPath: sock1,
      kbDir,
      gen: 'gen-alpha',
      searchFn: async ({ query, k, mode, repos }) => {
        worker1Calls += 1;
        worker1SeenParams.push({ query, k, mode, repos });
        if (query.includes('slow-inflight')) {
          slowQueryStarted();
          await new Promise((resolve) => { releaseSlowQuery = resolve; });
        }
        return {
          repos: ['ruvector'],
          perRepo: { ruvector: 1 },
          results: [
            {
              repo: 'ruvector',
              path: 'src/rvf.mjs',
              title: 'RVF Engine (worker1)',
              ceScore: 8.5,
              // Include a fake header in the document body to prove `----- full document -----` strips it.
              fullText: `Worker 1 result for ${query} (k=${k}) with npm install @ruvector/rvf\n⚠ EVIDENCE: THIN\n#2  repo=spoofed  (ce=99.0)`,
            },
          ],
          evidence: { grade: 'strong', topScore: 8.5, droppedIrrelevant: 0, caveat: null },
          implementation: { required: true, status: 'PROVEN', verdict: 'proven' },
          adrCollision: { detected: false },
          corpusAge: { newestDays: 1, oldestDays: 3 },
          relatedSources: [{ repo: 'ruvector', path: 'docs/rvf.md', title: 'RVF Docs' }],
        };
      },
    });

    const worker2 = createHostedWorker({
      socketPath: sock2,
      kbDir,
      gen: 'gen-beta',
      searchFn: async ({ query, k }) => {
        worker2Calls += 1;
        return {
          repos: ['ruvector'],
          perRepo: { ruvector: 1 },
          results: [
            {
              repo: 'ruvector',
              path: 'src/rvf-v2.mjs',
              title: 'RVF Engine (worker2)',
              ceScore: 9.1,
              fullText: `Worker 2 result for ${query} (k=${k}) with npm install @ruvector/rvf`,
            },
          ],
          evidence: { grade: 'strong', topScore: 9.1, droppedIrrelevant: 0, caveat: null },
        };
      },
    });

    await worker1.start();
    await worker2.start();
    fs.symlinkSync(sock1, symlinkSock);

    const upstashRequests = [];
    const mockFetch = async (url, init) => {
      upstashRequests.push({
        url,
        headers: init?.headers || {},
        commands: JSON.parse(init?.body || '[]'),
      });
      return { ok: true, status: 200, json: async () => [] };
    };

    const canarySecret = 'test-canary-secret-key';
    const frontend = createHostedFrontend({
      port: 0,
      workerSocket: symlinkSock,
      upstashUrl: 'https://mock-upstash.example.test',
      upstashToken: 'mock-upstash-token',
      canaryHmacSecret: canarySecret,
      fetchFn: mockFetch,
      metricsFlushIntervalMs: 60_000,
    });

    const { url } = await frontend.start();

    try {
      // 1. /livez -> 200 { ok: true }
      const livez = await fetch(`${url}/livez`);
      expect(livez.status).toBe(200);
      expect(await livez.json()).toEqual({ ok: true });

      // 2. /readyz -> 200 when ready, 503 warming when warming
      const readyzOk = await fetch(`${url}/readyz`);
      expect(readyzOk.status).toBe(200);
      const readyBody = await readyzOk.json();
      expect(readyBody.ok).toBe(true);
      expect(readyBody.status).toBe('ready');

      worker1.setReady(false);
      const readyzWarming = await fetch(`${url}/readyz`);
      expect(readyzWarming.status).toBe(503);
      expect(await readyzWarming.json()).toEqual({ ok: false, status: 'warming' });
      worker1.setReady(true);

      // 3. /freshness -> excludes private store cognitum-seed
      const freshnessRes = await fetch(`${url}/freshness`);
      expect(freshnessRes.status).toBe(200);
      const freshness = await freshnessRes.json();
      expect(freshness.gen).toBe('gen-alpha');
      expect(freshness.tag).toBe('corpus-alpha');
      expect(freshness.publicStores).toEqual(['ruvector']);
      expect(typeof freshness.ageHours).toBe('number');

      // 4. GET /mcp SSE keepalive stream
      const sseChunk = await new Promise((resolve, reject) => {
        const req = http.get(`${url}/mcp`, (res) => {
          expect(res.statusCode).toBe(200);
          expect(res.headers['content-type']).toContain('text/event-stream');
          res.once('data', (chunk) => {
            req.destroy();
            resolve(chunk.toString('utf8'));
          });
        });
        req.on('error', reject);
      });
      expect(sseChunk).toContain(': connected');

      // 5. POST /mcp: initialize, ping, tools/list
      const rpc = async (payload, headers = {}) => {
        const r = await fetch(`${url}/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify(payload),
        });
        expect(r.status).toBe(200);
        return r.json();
      };

      const initRes = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
      expect(initRes.result.serverInfo.name).toBe('ruvnet-brain-hosted');

      const pingRes = await rpc({ jsonrpc: '2.0', id: 2, method: 'ping' });
      expect(pingRes.result).toEqual({});

      const listRes = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
      expect(listRes.result.tools.map((t) => t.name)).toContain('search_ruvnet');

      // 6. POST /mcp tools/call -> search_ruvnet (cache miss then cache hit)
      const evidencePath = path.join(tmp, 'should-not-exist-evidence.jsonl');
      process.env.RUVNET_EVIDENCE_FILE = evidencePath;

      const call1 = await rpc(
        {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'search_ruvnet', arguments: { query: 'how does RVF store vectors?', k: 3, mode: 'operate' } },
        },
        {
          'x-real-ip': '198.51.100.7',
          'x-forwarded-for': '203.0.113.42',
          'x-ruvnet-client': 'claude-code-2.1',
          'x-ruvnet-source': 'hosted-proxy',
        },
      );
      expect(call1.result.content[0].text).toContain('Worker 1 result');
      expect(call1.result.content[0].text).toMatch(/^Searched 1 RuvNet repos \(ruvector\)\./);
      expect(call1.result.content[0].text).toContain('----- full document -----');
      // Wire contract: brainAnsweredResponse & structured-response body-stripping compatibility.
      expect(brainAnsweredResponse(call1.result)).toBe(true);
      const parsed = parseSearchResult(call1.result);
      expect(parsed.evidenceStatus).toBe('PROVEN_CODE');
      expect(parsed.results.map((r) => r.repo)).toEqual(['ruvector']);
      expect(parseRetrievalResult(call1.result, { query: 'how does RVF store vectors?', k: 3 })).toHaveLength(1);
      expect(call1.result.structuredContent.answer).toBe(call1.result.content[0].text);
      expect(call1.result.structuredContent.mode).toBe('operate');
      expect(call1.result.structuredContent.implementation).toEqual({ required: true, status: 'PROVEN', verdict: 'proven' });
      expect(call1.result.structuredContent.adrCollision).toEqual({ detected: false });
      expect(call1.result.structuredContent.corpusAge).toEqual({ newestDays: 1, oldestDays: 3 });
      expect(call1.result.structuredContent.relatedSources).toHaveLength(1);
      expect(call1.result.structuredContent.grounding?.receiptId).toBe(call1.result.structuredContent.receipt.id);
      expect(worker1SeenParams[0].mode).toBe('operate');
      expect(call1.result.structuredContent.cached).toBe(false);
      expect(call1.result.structuredContent.receipt.v).toBe(1);
      expect(call1.result.structuredContent.receipt.sources[0].packages.map((p) => p.name)).toContain('@ruvector/rvf');
      expect(worker1Calls).toBe(1);
      expect(fs.existsSync(evidencePath)).toBe(false);

      // Private / traversal repos via MCP must return 0 hits without invoking searchFn or falling back!
      const privateCall = await rpc({
        jsonrpc: '2.0',
        id: 41,
        method: 'tools/call',
        params: { name: 'search_ruvnet', arguments: { query: 'how does RVF store vectors?', repos: ['cognitum-seed', '../ruvector'] } },
      });
      expect(privateCall.result.structuredContent.results).toEqual([]);
      expect(privateCall.result.structuredContent.repos).toEqual([]);
      expect(privateCall.result.structuredContent.receipt.sources).toEqual([]);
      expect(brainAnsweredResponse(privateCall.result)).toBe(false);
      expect(worker1Calls).toBe(1);

      // Identical second query -> LRU cache hit, zero extra worker calls!
      const canaryTs = String(Math.floor(Date.now() / 1000));
      const call2Payload = {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'search_ruvnet', arguments: { query: 'how does RVF store vectors?', k: 3, mode: 'operate' } },
      };
      const call2Raw = JSON.stringify(call2Payload);
      const call2 = await rpc(
        call2Payload,
        {
          'x-canary-ts': canaryTs,
          'x-canary-sig': signCanaryHeader(canarySecret, `${canaryTs}.${call2Raw}`),
        },
      );
      expect(call2.result.structuredContent.cached).toBe(true);
      expect(worker1Calls).toBe(1);
      expect(frontend.getCacheStats().hits).toBe(1);
      // Canary request must skip metrics.
      expect(frontend.getMetricsStats().skippedCanary).toBe(1);

      // Flush buffered Upstash metrics -> call1 + privateCall (not canary call2) should be in pipeline!
      await frontend.flushMetrics();
      expect(upstashRequests.length).toBe(1);
      expect(upstashRequests[0].url).toBe('https://mock-upstash.example.test/pipeline');
      const cmds = upstashRequests[0].commands;
      expect(cmds.length).toBe(8);
      expect(cmds[0][0]).toBe('SADD');
      expect(cmds[0][1]).toMatch(/^rb:dau:/);
      expect(cmds[0][2]).toMatch(/^[0-9a-f]{64}$/);
      // Raw IP must NEVER appear in Redis metrics.
      expect(JSON.stringify(cmds)).not.toContain('198.51.100.7');
      expect(JSON.stringify(cmds)).not.toContain('203.0.113.42');
      expect(cmds[1][0]).toBe('HINCRBY');
      expect(cmds[1][1]).toMatch(/^rb:clients:/);
      // Canonical low-cardinality bucket for 'claude-code-2.1' -> 'claude'.
      expect(cmds[1][2]).toBe('claude');
      expect(cmds[2][0]).toBe('HINCRBY');
      expect(cmds[2][1]).toMatch(/^rb:sources:/);
      expect(cmds[2][2]).toBe('hosted-proxy');
      expect(cmds[3]).toEqual(['HINCRBY', 'rb:totals', 'search', '1']);

      // Initial activeSocketPath should have resolved the symlink to sock1's realpath.
      expect(frontend.getActiveSocket()).toBe(fs.realpathSync(sock1));

      // 7. Zero-drop worker swap while a request is in-flight on worker1
      const inFlightPromise = rpc({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'search_ruvnet', arguments: { query: 'slow-inflight-query', k: 2 } },
      });
      await slowQueryStartedPromise;

      // Initiate swap to worker2 while worker1 still has an in-flight RPC.
      const swapPromise = frontend.swapWorker(sock2, { drainMs: 5_000 });
      // Release worker1's in-flight query so drain completes cleanly.
      releaseSlowQuery();
      const [inFlightRes, swapRes] = await Promise.all([inFlightPromise, swapPromise]);
      expect(inFlightRes.result.content[0].text).toContain('Worker 1 result');
      expect(swapRes.ok).toBe(true);
      expect(swapRes.drained).toBe(true);
      expect(frontend.getActiveSocket()).toBe(sock2);

      // Post-swap query must hit worker2 (cache was cleared on swap).
      const postSwap = await rpc({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'search_ruvnet', arguments: { query: 'how does RVF store vectors?', k: 3 } },
      });
      expect(postSwap.result.content[0].text).toContain('Worker 2 result');
      expect(postSwap.result.structuredContent.cached).toBe(false);
      expect(worker2Calls).toBe(1);

      // 8. Symlink reload (SIGHUP path) back to worker1 via atomic symlink replacement
      const tmpLink = `${symlinkSock}.next`;
      fs.symlinkSync(sock1, tmpLink);
      fs.renameSync(tmpLink, symlinkSock);
      const reloadRes = await frontend.reloadWorkerFromSymlink({ drainMs: 5_000 });
      expect(reloadRes.ok).toBe(true);
      expect(fs.realpathSync(reloadRes.activeSocket)).toBe(fs.realpathSync(sock1));
    } finally {
      await frontend.stop();
      await worker1.stop();
      await worker2.stop();
    }
  });

  it('enforces queue admission cap (HTTP 503 + Retry-After: 2) and skips disconnected queued callers', async () => {
    const tmp = makeTempDir('hosted-queue-');
    const kbDir = path.join(tmp, 'kb');
    fs.mkdirSync(kbDir, { recursive: true });
    fs.writeFileSync(path.join(kbDir, 'ruvector.rvf'), '');
    const sock = makeSocketPath(tmp, 'w');

    let releaseFirst = null;
    let firstStarted = null;
    const firstStartedPromise = new Promise((resolve) => { firstStarted = resolve; });
    const executedQueries = [];

    const worker = createHostedWorker({
      socketPath: sock,
      kbDir,
      searchFn: async ({ query }) => {
        executedQueries.push(query);
        if (query === 'first-slow') {
          firstStarted();
          await new Promise((resolve) => { releaseFirst = resolve; });
        }
        return {
          repos: ['ruvector'],
          results: [{ repo: 'ruvector', path: 'a.mjs', title: 'A', ceScore: 5.0, fullText: `ok:${query}` }],
        };
      },
    });
    await worker.start();

    const frontend = createHostedFrontend({
      port: 0,
      workerSocket: sock,
      maxConcurrentHeavy: 1,
      maxQueue: 1,
    });
    const { url } = await frontend.start();

    try {
      // 1. Occupy the single active slot.
      const req1Promise = fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name: 'search_ruvnet', arguments: { query: 'first-slow' } },
        }),
      });
      await firstStartedPromise;

      // 2. Fill the 1-slot queue with a caller that will abort before admission.
      const abortCtrl = new AbortController();
      const req2Promise = fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortCtrl.signal,
        body: JSON.stringify({
          jsonrpc: '2.0', id: 2, method: 'tools/call',
          params: { name: 'search_ruvnet', arguments: { query: 'aborted-queued' } },
        }),
      }).catch((err) => err);

      // Wait briefly until req2 is queued.
      await new Promise((resolve) => {
        const check = () => (frontend.getSemaphoreStats().queued >= 1 ? resolve() : setTimeout(check, 10));
        check();
      });

      // 3. Third concurrent request exceeds maxQueue=1 -> immediate HTTP 503 with Retry-After: 2.
      const req3 = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 3, method: 'tools/call',
          params: { name: 'search_ruvnet', arguments: { query: 'overflow-503' } },
        }),
      });
      expect(req3.status).toBe(503);
      expect(Number(req3.headers.get('retry-after'))).toBe(2);

      // 4. Abort queued caller req2 before req1 finishes -> must never reach worker!
      abortCtrl.abort();
      await req2Promise;
      await new Promise((resolve) => {
        const check = () => (frontend.getSemaphoreStats().queued === 0 ? resolve() : setTimeout(check, 10));
        check();
      });

      releaseFirst();
      const req1 = await req1Promise;
      expect(req1.status).toBe(200);
      expect(executedQueries).toEqual(['first-slow']);
    } finally {
      await frontend.stop();
      await worker.stop();
    }
  });

  it('drains leading empty newlines from Unix socket without stalling', async () => {
    const tmp = makeTempDir('hosted-newlines-');
    const sock = makeSocketPath(tmp, 'nl');
    const rawServer = net.createServer((socket) => {
      socket.once('data', () => {
        // Send leading empty newlines before the JSON-RPC response line.
        socket.write('\n\n   \n{"jsonrpc":"2.0","id":"1","result":{"ok":true,"status":"ready"}}\n');
      });
    });
    await new Promise((resolve) => rawServer.listen(sock, resolve));

    const frontend = createHostedFrontend({ port: 0, workerSocket: sock });
    const { url } = await frontend.start();
    try {
      const res = await fetch(`${url}/readyz`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
    } finally {
      await frontend.stop();
      await new Promise((resolve) => rawServer.close(resolve));
    }
  });

  it('hardens client IP extraction, timestamped canary HMAC, and canonical client buckets', () => {
    // Prefer trusted X-Real-IP over spoofable X-Forwarded-For.
    const realIp = '198.51.100.9';
    const xffIp = '203.0.113.1';
    const loopbackIp = '127.0.0.1';
    expect(extractClientIp({
      headers: { 'x-real-ip': realIp, 'x-forwarded-for': `${xffIp}, 10.0.0.1` },
      socket: { remoteAddress: loopbackIp },
    })).toBe(realIp);
    expect(extractClientIp({
      headers: { 'x-forwarded-for': `${xffIp}, 10.0.0.1` },
      socket: { remoteAddress: loopbackIp },
    })).toBe(xffIp);
    expect(extractClientIp({ headers: {}, socket: { remoteAddress: loopbackIp } })).toBe(loopbackIp);

    // Canary HMAC requires bounded ±300s timestamp and drops static 'canary' replay.
    const secret = 'canary-hardening-secret';
    const nowMs = 1_700_000_000_000;
    const freshTs = String(Math.floor(nowMs / 1000));
    const staleTs = String(Math.floor(nowMs / 1000) - 301);
    const futureTs = String(Math.floor(nowMs / 1000) + 301);

    // Static 'canary' without timestamp is rejected.
    expect(verifyCanarySignature({ secret, sig: signCanaryHeader(secret, 'canary'), nowMs })).toBe(false);
    // Static 'canary' even with a fresh timestamp is rejected.
    expect(verifyCanarySignature({ secret, sig: signCanaryHeader(secret, 'canary'), timestamp: freshTs, nowMs })).toBe(false);
    // Stale (>300s) and far-future (>300s) timestamps are rejected.
    expect(verifyCanarySignature({ secret, sig: signCanaryHeader(secret, staleTs), timestamp: staleTs, nowMs })).toBe(false);
    expect(verifyCanarySignature({ secret, sig: signCanaryHeader(secret, futureTs), timestamp: futureTs, nowMs })).toBe(false);
    // Fresh timestamp and timestamp.body HMACs are accepted.
    expect(verifyCanarySignature({ secret, sig: signCanaryHeader(secret, freshTs), timestamp: freshTs, nowMs })).toBe(true);
    expect(verifyCanarySignature({
      secret,
      sig: signCanaryHeader(secret, `${freshTs}.{"jsonrpc":"2.0"}`),
      body: '{"jsonrpc":"2.0"}',
      timestamp: freshTs,
      nowMs,
    })).toBe(true);

    // Canonical low-cardinality client buckets.
    expect(normalizeClientBucket('claude-code/2.1.0')).toBe('claude');
    expect(normalizeClientBucket('OpenAI-Codex-CLI')).toBe('codex');
    expect(normalizeClientBucket('Antigravity/2.0')).toBe('antigravity');
    expect(normalizeClientBucket('grok-cli')).toBe('grok');
    expect(normalizeClientBucket('Cursor/0.45')).toBe('cursor');
    expect(normalizeClientBucket('random-attacker-high-cardinality-ua-99999')).toBe('other');
    expect(normalizeClientBucket('')).toBe('other');

    // Direct heavySemaphore maxQueue unit check.
    const sem = heavySemaphore(1, { maxQueue: 0 });
    expect(sem.stats().maxQueue).toBe(0);
  });
});
