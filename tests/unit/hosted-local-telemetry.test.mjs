import { describe, expect, it, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHostedFrontend, createHostedWorker } from '../../kb/hosted-frontend.mjs';

describe('Hosted MCP $0 local telemetry fallback & /telemetry endpoint', () => {
  const cleanups = [];

  afterEach(async () => {
    while (cleanups.length) {
      const fn = cleanups.pop();
      try { await fn(); } catch { /* ignore */ }
    }
  });

  it('records privacy-preserving DAU, client versions, and searches locally when Upstash is placeholder/unset', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvnet-local-telemetry-'));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const sock = path.join(tmp, 'worker.sock');
    const telemetryDir = path.join(tmp, 'telemetry');

    const worker = createHostedWorker({
      socketPath: sock,
      kbDir: tmp,
      discoverFn: () => ['ruvector'],
      searchFn: async () => ({
        query: 'hnsw',
        k: 1,
        repos: ['ruvector'],
        results: [{ repo: 'ruvector', path: 'README.md', title: 'README', text: 'RuVector HNSW', score: 9.1 }],
        evidence: [],
      }),
    });
    await worker.start();
    cleanups.push(() => worker.stop());

    const frontend = createHostedFrontend({
      port: 0,
      workerSocket: sock,
      upstashUrl: '[SENSITIVE]',
      upstashToken: '[SENSITIVE]',
      telemetryDir,
      metricsFlushIntervalMs: 0,
    });
    const { port } = await frontend.start();
    cleanups.push(() => frontend.stop());

    const base = `http://127.0.0.1:${port}`;
    const rpc = (clientHeader) => fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ruvnet-Client': clientHeader,
        'X-Ruvnet-Source': 'user',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'search_ruvnet', arguments: { query: 'hnsw' } },
      }),
    });

    const r1 = await rpc('claude-code/5.5.12');
    expect(r1.status).toBe(200);
    const r2 = await rpc('codex/5.5.12');
    expect(r2.status).toBe(200);

    await frontend.flushMetrics();

    const telRes = await fetch(`${base}/telemetry`);
    expect(telRes.status).toBe(200);
    const tel = await telRes.json();
    expect(tel.ok).toBe(true);
    expect(tel.storage).toBe('local');
    expect(tel.today.dau).toBe(1);
    expect(tel.today.searches).toBe(2);
    expect(tel.today.clients.claude).toBe(1);
    expect(tel.today.clients.codex).toBe(1);
    expect(tel.today.dauHashes).toBeUndefined(); // Never leak hashes publicly

    // Verify persisted to disk cleanly
    const files = fs.readdirSync(telemetryDir).filter((f) => f.startsWith('daily-') && f.endsWith('.json'));
    expect(files).toHaveLength(1);
  });
});
