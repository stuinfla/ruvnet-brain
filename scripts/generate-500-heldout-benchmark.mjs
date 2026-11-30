#!/usr/bin/env node
/**
 * generate-500-heldout-benchmark.mjs — Generates 500 brand-new held-out questions
 * stratified evenly across 4 fluency tiers (novice, builder, developer, expert) and
 * 7 domains, asserting 0% exact or normalized overlap with yesterday's catalog & oracle.
 *
 * Usage:
 *   node scripts/generate-500-heldout-benchmark.mjs
 *   node scripts/generate-500-heldout-benchmark.mjs --out /tmp/heldout-500-v55.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDirectInvocation } from '../plugin/scripts/entrypoint.mjs';
import { NOVICE_QUESTIONS } from './heldout/bank-novice.mjs';
import { BUILDER_QUESTIONS } from './heldout/bank-builder.mjs';
import { DEVELOPER_QUESTIONS } from './heldout/bank-developer.mjs';
import { EXPERT_QUESTIONS } from './heldout/bank-expert.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

export const TIERS = ['novice', 'builder', 'developer', 'expert'];
export const DOMAINS = [
  'Memory & AgentDB',
  'Swarms & Orchestration',
  'Model Routing & Cost',
  'Vector Search & RVF',
  'Security & Governance',
  'Agentics Videos & Ecosystem',
  'Cognitum Platform & SDKs',
];

const DEFAULT_YESTERDAY_CATALOG =
  '/Users/stuartkerr/.gemini/antigravity-cli/brain/fa9ef070-94da-4df5-a2ad-24e8729ee51f/scratch/unified-catalog.json';
const DEFAULT_ORACLE = path.join(REPO_ROOT, 'data', 'retrieval-accuracy-oracle.json');
const DEFAULT_OUT = path.join(REPO_ROOT, 'data', 'heldout-500-v55.json');

const NOVICE_JARGON_BLOCKLIST = [
  'ruvector', 'ruflo', 'agentdb', 'rulake', 'qudag', 'safla', 'metaharness',
  'agenticow', 'aidefence', 'synthlang', 'latentmesh', 'ruv-fann', 'cve-bench',
  'sparc', 'rvdna', 'rvface', 'rvqr', 'ruview', 'ruqu', 'rvf', 'hnsw', 'sona',
  'ewc++', 'dspy', 'sublinear-time-solver', 'obsidian-brain', 'photonlayer',
];

export function normalizeQuery(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenSet(s) {
  return new Set(normalizeQuery(s).split(' ').filter((w) => w.length >= 2));
}

function jaccardSimilarity(setA, setB) {
  if (!setA.size || !setB.size) return 0;
  let inter = 0;
  for (const x of setA) if (setB.has(x)) inter += 1;
  return inter / (setA.size + setB.size - inter);
}

export function loadExclusionSet({ yesterdayPath = DEFAULT_YESTERDAY_CATALOG, oraclePath = DEFAULT_ORACLE, extraPaths = [] } = {}) {
  const entries = [];
  const add = (source, query) => {
    const q = String(query || '').trim();
    if (!q) return;
    entries.push({ source, query: q, norm: normalizeQuery(q), tokens: tokenSet(q) });
  };

  if (yesterdayPath && fs.existsSync(yesterdayPath)) {
    const uc = JSON.parse(fs.readFileSync(yesterdayPath, 'utf8'));
    const list = Array.isArray(uc) ? uc : (uc.questions || []);
    for (const item of list) add('unified-catalog', item.query || item.prompt || item.q);
  }

  if (oraclePath && fs.existsSync(oraclePath)) {
    const oracle = JSON.parse(fs.readFileSync(oraclePath, 'utf8'));
    for (const label of oracle.labels || []) add('oracle', label.question);
  }

  for (const p of extraPaths) {
    if (!p || !fs.existsSync(p)) continue;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    const list = Array.isArray(raw) ? raw : (raw.questions || raw.labels || []);
    for (const item of list) add(path.basename(p), item.query || item.question || item.prompt || item.q);
  }

  const normMap = new Map();
  for (const e of entries) {
    if (!normMap.has(e.norm)) normMap.set(e.norm, e);
  }

  return {
    totalExcluded: entries.length,
    uniqueNormExcluded: normMap.size,
    yesterdayLoaded: Boolean(yesterdayPath && fs.existsSync(yesterdayPath)),
    oracleLoaded: Boolean(oraclePath && fs.existsSync(oraclePath)),
    entries,
    normMap,
  };
}

export function generateHeldoutBenchmark(opts = {}) {
  const exclusion = loadExclusionSet(opts);
  const all = [
    ...NOVICE_QUESTIONS,
    ...BUILDER_QUESTIONS,
    ...DEVELOPER_QUESTIONS,
    ...EXPERT_QUESTIONS,
  ];

  // Validate exact count & tier stratification
  if (all.length !== 500) {
    throw new Error(`Expected exactly 500 questions, got ${all.length}`);
  }

  const byTier = Object.fromEntries(TIERS.map((t) => [t, 0]));
  const byDomain = Object.fromEntries(DOMAINS.map((d) => [d, 0]));
  const seenIds = new Set();
  const seenNorm = new Map();
  const overlaps = [];
  const nearDuplicates = [];
  const jargonLeaks = [];

  for (const item of all) {
    if (!item.id || !item.tier || !item.domain || !item.query) {
      throw new Error(`Malformed question record: ${JSON.stringify(item)}`);
    }
    if (!TIERS.includes(item.tier)) throw new Error(`Invalid tier: ${item.tier}`);
    if (!DOMAINS.includes(item.domain)) throw new Error(`Invalid domain: ${item.domain}`);
    if (!Array.isArray(item.expectedRepos) || item.expectedRepos.length === 0) {
      throw new Error(`Missing expectedRepos on ${item.id}`);
    }
    if (!Array.isArray(item.expectedKeywords) || item.expectedKeywords.length === 0) {
      throw new Error(`Missing expectedKeywords on ${item.id}`);
    }
    if (seenIds.has(item.id)) throw new Error(`Duplicate id: ${item.id}`);
    seenIds.add(item.id);

    const norm = normalizeQuery(item.query);
    if (seenNorm.has(norm)) {
      throw new Error(`Duplicate normalized query: ${item.id} matches ${seenNorm.get(norm)}`);
    }
    seenNorm.set(norm, item.id);

    if (exclusion.normMap.has(norm)) {
      overlaps.push({ id: item.id, query: item.query, matched: exclusion.normMap.get(norm) });
    } else {
      const tSet = tokenSet(item.query);
      if (tSet.size >= 6) {
        for (const ex of exclusion.entries) {
          if (ex.tokens.size < 6) continue;
          const sim = jaccardSimilarity(tSet, ex.tokens);
          if (sim >= 0.85) {
            nearDuplicates.push({ id: item.id, sim: Number(sim.toFixed(3)), query: item.query, excludedQuery: ex.query });
            break;
          }
        }
      }
    }

    if (item.tier === 'novice') {
      const low = item.query.toLowerCase();
      for (const term of NOVICE_JARGON_BLOCKLIST) {
        const re = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        if (re.test(low)) jargonLeaks.push({ id: item.id, term, query: item.query });
      }
    }

    byTier[item.tier] += 1;
    byDomain[item.domain] += 1;
  }

  for (const tier of TIERS) {
    if (byTier[tier] !== 125) {
      throw new Error(`Expected 125 questions for tier=${tier}, got ${byTier[tier]}`);
    }
  }
  if (overlaps.length > 0) {
    throw new Error(`Overlap assertion failed: ${overlaps.length} overlap(s): ${JSON.stringify(overlaps.slice(0, 3))}`);
  }
  if (nearDuplicates.length > 0) {
    throw new Error(`Near-duplicate assertion failed (>=0.85 Jaccard): ${JSON.stringify(nearDuplicates.slice(0, 3))}`);
  }
  if (jargonLeaks.length > 0) {
    throw new Error(`Novice jargon leak detected: ${JSON.stringify(jargonLeaks.slice(0, 3))}`);
  }

  return {
    schemaVersion: 1,
    kind: 'ruvnet-brain-heldout-500',
    version: 'v5.5',
    generatedAt: new Date().toISOString(),
    counts: {
      total: all.length,
      byTier,
      byDomain,
    },
    exclusionStats: {
      yesterdayLoaded: exclusion.yesterdayLoaded,
      oracleLoaded: exclusion.oracleLoaded,
      totalExcludedEntries: exclusion.totalExcluded,
      uniqueNormalizedExcluded: exclusion.uniqueNormExcluded,
      exactNormalizedOverlap: overlaps.length,
      nearDuplicateOverlap: nearDuplicates.length,
    },
    questions: all,
  };
}

function parseArgs(argv) {
  const opts = {
    outPath: DEFAULT_OUT,
    yesterdayPath: DEFAULT_YESTERDAY_CATALOG,
    oraclePath: DEFAULT_ORACLE,
    extraPaths: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--out' && argv[i + 1]) opts.outPath = path.resolve(argv[++i]);
    else if (a === '--yesterday' && argv[i + 1]) opts.yesterdayPath = path.resolve(argv[++i]);
    else if (a === '--oracle' && argv[i + 1]) opts.oraclePath = path.resolve(argv[++i]);
    else if (a === '--exclude' && argv[i + 1]) opts.extraPaths.push(path.resolve(argv[++i]));
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const payload = generateHeldoutBenchmark(opts);
  fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
  fs.writeFileSync(opts.outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(
    `[heldout-gen] WROTE ${payload.counts.total}/500 unique questions -> ${opts.outPath}\n`
    + `  tiers: ${JSON.stringify(payload.counts.byTier)}\n`
    + `  domains: ${JSON.stringify(payload.counts.byDomain)}\n`
    + `  exclusion: ${payload.exclusionStats.uniqueNormalizedExcluded} excluded queries checked (yesterday=${payload.exclusionStats.yesterdayLoaded}, oracle=${payload.exclusionStats.oracleLoaded}) -> 0 exact overlaps, 0 near-duplicates`,
  );
}

if (isDirectInvocation(import.meta.url)) {
  main();
}
