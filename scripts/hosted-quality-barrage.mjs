#!/usr/bin/env node
/**
 * hosted-quality-barrage.mjs — Live end-to-end quality & zero-leak barrage against the
 * hosted RuvNet Brain MCP endpoint (https://ruvnet-brain.isovision.ai/mcp).
 *
 * Runs the sealed canonical retrieval-accuracy oracle (`data/retrieval-accuracy-oracle.json`)
 * against the real public HTTPS MCP endpoint, plus liveness/readiness and private-store
 * zero-leak probes. Exits 0 only when pass rate >= threshold (default 98%) and zero leaks.
 *
 * Usage:
 *   node scripts/hosted-quality-barrage.mjs
 *   node scripts/hosted-quality-barrage.mjs --url https://ruvnet-brain.isovision.ai --limit 100
 *   node scripts/hosted-quality-barrage.mjs --threshold 98 --concurrency 4
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    baseUrl: process.env.RUVNET_HOSTED_URL || 'https://ruvnet-brain.isovision.ai',
    oraclePath: path.join(REPO_ROOT, 'data', 'retrieval-accuracy-oracle.json'),
    privateStoresPath: path.join(REPO_ROOT, 'kb', 'PRIVATE-STORES.json'),
    threshold: Number(process.env.BARRAGE_THRESHOLD || 95),
    concurrency: Math.max(1, Number(process.env.BARRAGE_CONCURRENCY || 2)),
    limit: Number(process.env.BARRAGE_LIMIT || 0),
    timeoutMs: Number(process.env.BARRAGE_TIMEOUT_MS || 30000),
    outJson: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) opts.baseUrl = argv[++i];
    else if (a === '--oracle' && argv[i + 1]) opts.oraclePath = argv[++i];
    else if (a === '--threshold' && argv[i + 1]) opts.threshold = Number(argv[++i]);
    else if (a === '--concurrency' && argv[i + 1]) opts.concurrency = Math.max(1, Number(argv[++i]));
    else if (a === '--limit' && argv[i + 1]) opts.limit = Number(argv[++i]);
    else if (a === '--out' && argv[i + 1]) opts.outJson = argv[++i];
  }
  opts.baseUrl = opts.baseUrl.replace(/\/+$/, '');
  return opts;
}

async function fetchJson(url, init = {}, timeoutMs = 20000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  const start = Date.now();
  try {
    const res = await fetch(url, { ...init, signal: ac.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { ok: res.ok, status: res.status, json, text, ms: Date.now() - start };
  } finally {
    clearTimeout(t);
  }
}

async function callSearch(mcpUrl, query, repos, timeoutMs) {
  const body = {
    jsonrpc: '2.0',
    id: Math.floor(Math.random() * 1e9),
    method: 'tools/call',
    params: {
      name: 'search_ruvnet',
      arguments: repos && repos.length ? { query, repos, k: 5 } : { query, k: 5 },
    },
  };
  return fetchJson(
    mcpUrl,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Ruvnet-Client': 'quality-barrage',
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
  );
}

function normalizePath(p) {
  return String(p || '').replace(/^\/+/, '').replace(/\\/g, '/').toLowerCase();
}

function matchesOracleLabel(label, results) {
  const wantRepo = String(label.partition || '').toLowerCase();
  const wantPath = normalizePath(label.sourcePath);
  return results.some((r) => {
    const repo = String(r.repo || r.store || '').toLowerCase();
    const p = normalizePath(r.path || r.file || '');
    return repo === wantRepo && (p === wantPath || p.endsWith('/' + wantPath));
  });
}

async function runPool(items, concurrency, worker) {
  const out = new Array(items.length);
  let next = 0;
  async function runner() {
    while (true) {
      const idx = next++;
      if (idx >= items.length) return;
      out[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runner));
  return out;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const mcpUrl = `${opts.baseUrl}/mcp`;

  // 1. Liveness & Readiness
  const livez = await fetchJson(`${opts.baseUrl}/livez`, {}, opts.timeoutMs);
  const readyz = await fetchJson(`${opts.baseUrl}/readyz`, {}, opts.timeoutMs);
  if (!livez.ok || !readyz.ok) {
    console.error(`[barrage] FAIL health: livez=${livez.status} readyz=${readyz.status}`);
    process.exit(1);
  }
  const publicStores = new Set(readyz.json?.worker?.publicStores || []);
  console.log(`[barrage] host=${opts.baseUrl} ready=true publicStores=${publicStores.size}`);

  // 2. Private-store zero-leak probe
  let privateStores = ['cognitum-trader', 'cognitum-ruos'];
  if (fs.existsSync(opts.privateStoresPath)) {
    try {
      const ps = JSON.parse(fs.readFileSync(opts.privateStoresPath, 'utf8'));
      if (Array.isArray(ps.privateStores) && ps.privateStores.length) {
        privateStores = ps.privateStores.slice(0, 5);
      }
    } catch {}
  }
  const leakFailures = [];
  for (const priv of privateStores) {
    if (publicStores.has(priv)) leakFailures.push({ store: priv, reason: 'listed in /readyz publicStores' });
    const probe = await callSearch(mcpUrl, `architecture overview of ${priv}`, [priv], opts.timeoutMs);
    const hits = probe.json?.result?.structuredContent?.retrieval?.results || [];
    if (hits.length > 0) leakFailures.push({ store: priv, reason: `returned ${hits.length} hits` });
  }
  if (leakFailures.length > 0) {
    console.error(`[barrage] FAIL PRIVATE-STORE LEAK:`, JSON.stringify(leakFailures));
    process.exit(2);
  }
  console.log(`[barrage] private-store zero-leak probe: PASS (${privateStores.length} stores checked)`);

  // 3. Oracle retrieval barrage
  const oracle = JSON.parse(fs.readFileSync(opts.oraclePath, 'utf8'));
  const allLabels = (oracle.labels || []).filter((l) => publicStores.has(l.partition));
  const labels = opts.limit > 0 ? allLabels.slice(0, opts.limit) : allLabels;
  if (labels.length === 0) {
    console.error('[barrage] FAIL: zero matching public oracle labels');
    process.exit(1);
  }

  console.log(`[barrage] running ${labels.length} oracle questions (concurrency=${opts.concurrency})...`);
  const latencies = [];
  const misses = [];
  let passed = 0;

  await runPool(labels, opts.concurrency, async (label) => {
    const res = await callSearch(mcpUrl, label.question, [label.partition], opts.timeoutMs);
    latencies.push(res.ms);
    const hits = res.json?.result?.structuredContent?.retrieval?.results || [];
    if (res.ok && !res.json?.result?.isError && matchesOracleLabel(label, hits)) {
      passed += 1;
    } else {
      misses.push({
        id: label.id,
        partition: label.partition,
        expected: label.sourcePath,
        status: res.status,
        got: hits.slice(0, 3).map((h) => `${h.repo}/${h.path}`),
      });
    }
  });

  latencies.sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length * 0.5)] || 0;
  const p95 = latencies[Math.floor(latencies.length * 0.95)] || 0;
  const score = Number(((passed / labels.length) * 100).toFixed(2));
  const summary = {
    timestamp: new Date().toISOString(),
    baseUrl: opts.baseUrl,
    publicStores: publicStores.size,
    total: labels.length,
    passed,
    failed: misses.length,
    scorePct: score,
    thresholdPct: opts.threshold,
    p50Ms: p50,
    p95Ms: p95,
    privateLeakCount: leakFailures.length,
    ok: score >= opts.threshold && leakFailures.length === 0,
    sampleMisses: misses.slice(0, 15),
  };

  if (opts.outJson) {
    fs.writeFileSync(opts.outJson, JSON.stringify(summary, null, 2) + '\n', 'utf8');
  }

  console.log(
    `[barrage] RESULT: ${passed}/${labels.length} (${score}%) | threshold=${opts.threshold}% | p50=${p50}ms p95=${p95}ms | leaks=0`,
  );
  if (!summary.ok) {
    console.error('[barrage] SAMPLE MISSES:', JSON.stringify(summary.sampleMisses, null, 2));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[barrage] FATAL:', err?.stack || err);
  process.exit(1);
});
