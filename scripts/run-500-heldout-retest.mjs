#!/usr/bin/env node
/**
 * run-500-heldout-retest.mjs — Head-to-head live benchmark runner:
 *   - RuvNet Brain Hosted MCP (https://ruvnet-brain.isovision.ai/mcp -> search_ruvnet)
 *   - Cognitum One MCP Fair 2-Step (https://api.cognitum.one/v1/mcp/sse -> docs_search + resources/read)
 *   - In-Process Naive RAG Baseline (raw 200-char chunk TF-IDF, zero concept bridges/reranking)
 *
 * Outputs JSON results + interactive dark-theme HTML report (`novice-to-expert-report.html`).
 *
 * Usage:
 *   node scripts/run-500-heldout-retest.mjs --limit 28
 *   node scripts/run-500-heldout-retest.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDirectInvocation } from '../plugin/scripts/entrypoint.mjs';
import { TIERS, DOMAINS } from './generate-500-heldout-benchmark.mjs';
import { renderInteractiveReportHtml } from './heldout/report-html.mjs';
import {
  buildNaiveRagIndex,
  queryNaiveRag,
  queryHostedBrain,
  queryCognitumTwoStep,
} from './heldout/clients.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const DEFAULT_INPUT = path.join(REPO_ROOT, 'data', 'heldout-500-v55.json');
const DEFAULT_OUT_JSON = path.join(REPO_ROOT, 'data', 'heldout-500-retest-results.json');
const DEFAULT_OUT_HTML = path.join(REPO_ROOT, 'novice-to-expert-report.html');
const DEFAULT_BRAIN_URL = process.env.RUVNET_HOSTED_URL || 'https://ruvnet-brain.isovision.ai/mcp';
const DEFAULT_COG_URL = process.env.COGNITUM_MCP_URL || 'https://api.cognitum.one/v1/mcp/sse';

function parseArgs(argv) {
  const opts = {
    input: DEFAULT_INPUT,
    outJson: DEFAULT_OUT_JSON,
    outHtml: DEFAULT_OUT_HTML,
    brainUrl: DEFAULT_BRAIN_URL,
    cognitumUrl: DEFAULT_COG_URL,
    limit: 0,
    concurrency: 1,
    cogDelayMs: 1150,
    timeoutMs: 45_000,
    noResourceCache: argv.includes('--no-resource-cache'),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--input' && argv[i + 1]) opts.input = path.resolve(argv[++i]);
    else if (a === '--out-json' && argv[i + 1]) opts.outJson = path.resolve(argv[++i]);
    else if (a === '--out-html' && argv[i + 1]) opts.outHtml = path.resolve(argv[++i]);
    else if (a === '--brain-url' && argv[i + 1]) opts.brainUrl = argv[++i];
    else if (a === '--cognitum-url' && argv[i + 1]) opts.cognitumUrl = argv[++i];
    else if (a === '--limit' && argv[i + 1]) opts.limit = Math.max(0, Number(argv[++i]));
    else if (a === '--concurrency' && argv[i + 1]) opts.concurrency = Math.max(1, Number(argv[++i]));
    else if (a === '--cog-delay-ms' && argv[i + 1]) opts.cogDelayMs = Math.max(0, Number(argv[++i]));
    else if (a === '--timeout-ms' && argv[i + 1]) opts.timeoutMs = Math.max(1000, Number(argv[++i]));
  }
  return opts;
}

export function sampleStratified(questions, limit) {
  if (!limit || limit >= questions.length) return questions;
  const buckets = new Map();
  for (const t of TIERS) {
    for (const d of DOMAINS) buckets.set(`${t}|${d}`, []);
  }
  for (const q of questions) {
    const key = `${q.tier}|${q.domain}`;
    if (buckets.has(key)) buckets.get(key).push(q);
  }
  const picked = [];
  let round = 0;
  while (picked.length < limit) {
    let addedInRound = 0;
    for (const d of DOMAINS) {
      for (const t of TIERS) {
        if (picked.length >= limit) break;
        const arr = buckets.get(`${t}|${d}`);
        if (arr && round < arr.length) {
          picked.push(arr[round]);
          addedInRound += 1;
        }
      }
    }
    if (addedInRound === 0) break;
    round += 1;
  }
  return picked;
}

function loadRepoAliases() {
  const map = new Map();
  const addAlias = (a, b) => {
    const al = String(a).toLowerCase();
    const bl = String(b).toLowerCase();
    if (!map.has(al)) map.set(al, new Set([al]));
    if (!map.has(bl)) map.set(bl, new Set([bl]));
    map.get(al).add(bl);
    map.get(bl).add(al);
  };
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'kb', 'repo-aliases.json'), 'utf8'));
    for (const [canon, aliases] of Object.entries(raw || {})) {
      for (const a of Array.isArray(aliases) ? aliases : []) addAlias(canon, a);
    }
  } catch { /* optional */ }
  return map;
}

function expandRepoSet(repos, aliasMap) {
  const out = new Set();
  for (const r of repos || []) {
    const low = String(r || '').trim().toLowerCase();
    if (!low) continue;
    out.add(low);
    const al = aliasMap.get(low);
    if (al) for (const x of al) out.add(x);
  }
  return out;
}

function keywordMatches(textNorm, kw) {
  const k = String(kw || '').toLowerCase().trim();
  if (!k) return false;
  if (textNorm.includes(k)) return true;
  if (/^[a-z0-9]{5,}$/.test(k)) {
    const stem = k.replace(/(?:ation|tion|ing|ed|es|s|ly|able)$/, '');
    if (stem.length >= 4 && new RegExp(`\\b${stem}[a-z]*`, 'i').test(textNorm)) return true;
  }
  return false;
}

export function scoreResult(q, res, aliasMap) {
  const textNorm = String(res.text || '').toLowerCase().replace(/\s+/g, ' ');
  const matchedSet = expandRepoSet(res.matchedRepos, aliasMap);
  const expectedSet = expandRepoSet(q.expectedRepos, aliasMap);
  const sourceMatch = [...expectedSet].some((r) => matchedSet.has(r));

  const matchedKeywords = q.expectedKeywords.filter((kw) => keywordMatches(textNorm, kw));
  const kwScore = q.expectedKeywords.length ? matchedKeywords.length / q.expectedKeywords.length : 1;

  let score = 0;
  if (res.ok && res.resultCount > 0 && !res.abstained) {
    const signal = res.thin ? 0.5 : 1.0;
    score = Math.round(100 * (0.35 * (sourceMatch ? 1 : 0) + 0.55 * kwScore + 0.10 * signal));
  }
  const pass = Boolean(res.ok && res.resultCount > 0 && !res.abstained && sourceMatch && kwScore >= 0.5);
  return {
    ok: res.ok,
    pass,
    score,
    sourceMatch,
    matchedRepos: res.matchedRepos,
    topRepo: res.topRepo,
    matchedKeywords,
    totalKeywords: q.expectedKeywords.length,
    latencyMs: res.latencyMs,
    evidenceGrade: res.evidenceGrade || null,
    snippet: String(res.text || '').replace(/\s+/g, ' ').trim().slice(0, 420),
  };
}

function percentile(values, frac) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(s.length * frac) - 1)];
}

function summarizeGroup(rows, key) {
  const n = rows.length;
  if (!n) return { total: 0, passed: 0, passRate: 0, avgScore: 0, p50Ms: 0, p95Ms: 0 };
  const passed = rows.filter((r) => r[key].pass).length;
  const avgScore = Math.round(rows.reduce((acc, r) => acc + r[key].score, 0) / n);
  const lat = rows.map((r) => r[key].latencyMs || 0);
  return {
    total: n,
    passed,
    passRate: Number(((passed / n) * 100).toFixed(1)),
    avgScore,
    p50Ms: percentile(lat, 0.5),
    p95Ms: percentile(lat, 0.95),
  };
}

function summarizeSystems(rows) {
  return {
    brain: summarizeGroup(rows, 'brain'),
    cognitum2: summarizeGroup(rows, 'cognitum2'),
    cognitum1: summarizeGroup(rows, 'cognitum1'),
    naive: summarizeGroup(rows, 'naive'),
  };
}

async function runPool(items, concurrency, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await fn(items[idx], idx);
    }
  }));
  return out;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const dataset = JSON.parse(fs.readFileSync(opts.input, 'utf8'));
  const selected = sampleStratified(dataset.questions || [], opts.limit);
  const aliasMap = loadRepoAliases();
  const naiveIndex = buildNaiveRagIndex(REPO_ROOT);
  const resourceCache = new Map();

  console.error(`[retest] Running ${selected.length} questions (brain concurrency=${opts.concurrency}, cognitum 2-step delay=${opts.cogDelayMs}ms)...`);

  let bDone = 0;
  const brainPromise = runPool(selected, opts.concurrency, async (item) => {
    const r = await queryHostedBrain(opts.brainUrl, item.query, opts.timeoutMs);
    bDone += 1;
    if (bDone % 10 === 0 || bDone === selected.length) console.error(`[brain] ${bDone}/${selected.length}`);
    return r;
  });

  const cogPromise = (async () => {
    const out = new Array(selected.length);
    for (let i = 0; i < selected.length; i += 1) {
      out[i] = await queryCognitumTwoStep(opts.cognitumUrl, selected[i].query, opts.timeoutMs, opts.cogDelayMs, resourceCache, opts.noResourceCache);
      if ((i + 1) % 10 === 0 || i + 1 === selected.length) console.error(`[cognitum] ${i + 1}/${selected.length}`);
      if (i + 1 < selected.length && opts.cogDelayMs > 0) await new Promise((r) => setTimeout(r, opts.cogDelayMs));
    }
    return out;
  })();

  const [brainRaw, cogRaw] = await Promise.all([brainPromise, cogPromise]);

  const rows = selected.map((item, i) => {
    const naiveRaw = queryNaiveRag(naiveIndex, item.query);
    return {
      id: item.id,
      tier: item.tier,
      domain: item.domain,
      query: item.query,
      expectedRepos: item.expectedRepos,
      expectedKeywords: item.expectedKeywords,
      brain: scoreResult(item, brainRaw[i], aliasMap),
      cognitum1: scoreResult(item, cogRaw[i].step1, aliasMap),
      cognitum2: scoreResult(item, cogRaw[i].step2, aliasMap),
      naive: scoreResult(item, naiveRaw, aliasMap),
    };
  });

  const byTier = Object.fromEntries(TIERS.map((t) => [t, summarizeSystems(rows.filter((r) => r.tier === t))]));
  const byDomain = Object.fromEntries(DOMAINS.map((d) => [d, summarizeSystems(rows.filter((r) => r.domain === d))]));
  const matrix = Object.fromEntries(DOMAINS.map((d) => [
    d,
    Object.fromEntries(TIERS.map((t) => [t, summarizeSystems(rows.filter((r) => r.domain === d && r.tier === t))])),
  ]));

  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mode: opts.limit > 0 && opts.limit < (dataset.questions || []).length ? `smoke-${selected.length}` : 'full-500',
    total: rows.length,
    brainUrl: opts.brainUrl,
    cognitumUrl: opts.cognitumUrl,
    cognitumCachedUris: resourceCache.size,
    tiers: TIERS,
    domains: DOMAINS,
    summary: summarizeSystems(rows),
    byTier,
    byDomain,
    matrix,
    weakSpots: rows.filter((r) => !r.brain.pass).map((r) => ({
      id: r.id,
      tier: r.tier,
      domain: r.domain,
      query: r.query,
      brainScore: r.brain.score,
      topRepo: r.brain.topRepo,
      expectedRepos: r.expectedRepos,
      missedKeywords: r.expectedKeywords.filter((k) => !r.brain.matchedKeywords.includes(k)),
    })),
    rows,
  };

  fs.mkdirSync(path.dirname(opts.outJson), { recursive: true });
  fs.writeFileSync(opts.outJson, JSON.stringify(report, null, 2) + '\n', 'utf8');
  fs.mkdirSync(path.dirname(opts.outHtml), { recursive: true });
  fs.writeFileSync(opts.outHtml, renderInteractiveReportHtml(report), 'utf8');

  console.log(`\n=== HELD-OUT RETEST SUMMARY (${report.total}Q · ${report.mode}) ===`);
  for (const t of TIERS) {
    const s = byTier[t];
    console.log(
      `  ${t.padEnd(9)} | Brain v5.5: ${String(s.brain.avgScore).padStart(3)}% (${s.brain.passed}/${s.brain.total}) | `
      + `Cognitum 2-Step: ${String(s.cognitum2.avgScore).padStart(3)}% (${s.cognitum2.passed}/${s.cognitum2.total}) | `
      + `Cognitum 1-Step: ${String(s.cognitum1.avgScore).padStart(3)}% | Naive RAG: ${String(s.naive.avgScore).padStart(3)}%`,
    );
  }
  const ov = report.summary;
  console.log(
    `  OVERALL   | Brain v5.5: ${ov.brain.avgScore}% (${ov.brain.passed}/${report.total}, p50=${ov.brain.p50Ms}ms, p95=${ov.brain.p95Ms}ms) | `
    + `Cognitum 2-Step: ${ov.cognitum2.avgScore}% (${ov.cognitum2.passed}/${report.total}, p50=${ov.cognitum2.p50Ms}ms, p95=${ov.cognitum2.p95Ms}ms) | `
    + `Cognitum 1-Step: ${ov.cognitum1.avgScore}% | Naive RAG: ${ov.naive.avgScore}%`,
  );
  console.log(`  JSON -> ${opts.outJson}`);
  console.log(`  HTML -> ${opts.outHtml}`);
}

if (isDirectInvocation(import.meta.url)) {
  main().catch((err) => {
    console.error('[retest] FATAL:', err?.stack || err);
    process.exitCode = 1;
  });
}
