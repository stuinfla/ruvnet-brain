import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  bm25Corpus,
  clearMbmCache,
  discoverRepos,
  getMbmCacheStats,
} from '../../kb/forge-ask-all.mjs';
import {
  buildReceipt,
  recordAnswer,
} from '../../kb/forge-evidence.mjs';
import {
  createHostedFrontend,
  createHostedWorker,
  signCanaryHeader,
} from '../../kb/hosted-frontend.mjs';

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
    let releaseSlowQuery = null;
    let slowQueryStarted = null;
    const slowQueryStartedPromise = new Promise((resolve) => { slowQueryStarted = resolve; });

    const worker1 = createHostedWorker({
      socketPath: sock1,
      kbDir,
      gen: 'gen-alpha',
      searchFn: async ({ query, k }) => {
        worker1Calls += 1;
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
              fullText: `Worker 1 result for ${query} (k=${k}) with npm install @ruvector/rvf`,
            },
          ],
          evidence: { grade: 'strong', topScore: 8.5, droppedIrrelevant: 0, caveat: null },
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
          params: { name: 'search_ruvnet', arguments: { query: 'how does RVF store vectors?', k: 3 } },
        },
        {
          'x-forwarded-for': '203.0.113.42',
          'x-ruvnet-client': 'claude-code',
          'x-ruvnet-source': 'hosted-proxy',
        },
      );
      expect(call1.result.content[0].text).toContain('Worker 1 result');
      expect(call1.result.structuredContent.cached).toBe(false);
      expect(call1.result.structuredContent.receipt.v).toBe(1);
      expect(call1.result.structuredContent.receipt.sources[0].packages.map((p) => p.name)).toContain('@ruvector/rvf');
      expect(worker1Calls).toBe(1);
      expect(fs.existsSync(evidencePath)).toBe(false);

      // Identical second query -> LRU cache hit, zero extra worker calls!
      const call2 = await rpc(
        {
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'search_ruvnet', arguments: { query: 'how does RVF store vectors?', k: 3 } },
        },
        {
          'x-canary-sig': signCanaryHeader(canarySecret, 'canary'),
        },
      );
      expect(call2.result.structuredContent.cached).toBe(true);
      expect(worker1Calls).toBe(1);
      expect(frontend.getCacheStats().hits).toBe(1);
      // Canary request must skip metrics.
      expect(frontend.getMetricsStats().skippedCanary).toBe(1);

      // Flush buffered Upstash metrics -> only call1 (not canary call2) should be in pipeline!
      await frontend.flushMetrics();
      expect(upstashRequests.length).toBe(1);
      expect(upstashRequests[0].url).toBe('https://mock-upstash.example.test/pipeline');
      const cmds = upstashRequests[0].commands;
      expect(cmds.length).toBe(4);
      expect(cmds[0][0]).toBe('SADD');
      expect(cmds[0][1]).toMatch(/^rb:dau:/);
      expect(cmds[0][2]).toMatch(/^[0-9a-f]{64}$/);
      // Raw IP must NEVER appear in Redis metrics.
      expect(JSON.stringify(cmds)).not.toContain('203.0.113.42');
      expect(cmds[1][0]).toBe('HINCRBY');
      expect(cmds[1][1]).toMatch(/^rb:clients:/);
      expect(cmds[1][2]).toBe('claude-code');
      expect(cmds[2][0]).toBe('HINCRBY');
      expect(cmds[2][1]).toMatch(/^rb:sources:/);
      expect(cmds[2][2]).toBe('hosted-proxy');
      expect(cmds[3]).toEqual(['HINCRBY', 'rb:totals', 'search', '1']);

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
});
