#!/usr/bin/env node
// console-mission-control.mjs — Prime-time Mission Control backend helpers for Onboarding Console:
//   1. "Ask RuvNet Brain" 3-tier $0-cost Q&A engine (fast card/corpus lookup + inline SVG + Tier 2 local CLI)
//   2. Transparent "Keep Everything Updated" inventory & live non-mutating update check
//   3. "New rUv Capabilities Radar" backed by verified data/whats-new.json
//   4. Lightweight local feedback capture + pre-filled GitHub Issue link builder

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import {
  answerFromCards,
  contentTokens,
  isConceptualExplanatoryValueQuery,
  loadCards,
  parseCards,
  routeReposFromCards,
} from '../kb/card-lane.mjs';
import { readDeveloperUpdateReceipt } from '../plugin/scripts/developer-update.mjs';
import { loadEnterprisePolicy } from '../plugin/scripts/enterprise-policy.mjs';
import {
  NIGHTLY_HOUR,
  NIGHTLY_LABEL,
  NIGHTLY_MINUTE,
  readNightlyRegistration,
} from '../plugin/scripts/nightly-scheduler.mjs';
import { loadEffectiveSettings } from '../plugin/scripts/user-settings.mjs';
import { nightlyStatus } from './nightly-controller.mjs';
import { installedVersion } from './stack-sync.mjs';
import { buildReceipt, recordReceipt } from './console-receipts.mjs';

const GITHUB_ISSUES_URL = 'https://github.com/stuinfla/ruvnet-brain/issues/new';
const HOSTED_MCP_URL = 'https://ruvnet-brain.isovision.ai/mcp';

// ── ADR-110 Wave 1 Gold-Answer + SVG Bank (loaded once at module init; zero per-request I/O) ───
const GOLD_BANK_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'data',
  'gold-answer-bank.json',
);

const GOLD_QUESTIONS_GZ_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'data',
  'gold-questions-500.json.gz',
);

const GOLD_QUESTIONS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'data',
  'gold-questions-500.json',
);

const GQ_STOPWORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am',
  'do', 'does', 'did', 'can', 'could', 'would', 'should', 'will', 'shall',
  'may', 'might', 'must', 'have', 'has', 'had', 'to', 'of', 'in', 'for',
  'on', 'with', 'at', 'by', 'from', 'as', 'into', 'about', 'that', 'this',
  'these', 'those', 'it', 'its', 'my', 'our', 'your', 'their', 'we', 'you',
  'they', 'me', 'us', 'and', 'or', 'but', 'if', 'when', 'where', 'why', 'how',
  'what', 'which', 'who', 'whom', 'there', 'here', 'so', 'than', 'then',
  'just', 'also', 'more', 'most', 'some', 'any', 'no', 'not', 'only', 'very',
  'i',
]);

function normalizeGoldQuestionKey(q) {
  return String(q || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function tokenizeGoldQuestion(q) {
  const seen = new Set();
  const parts = String(q || '').toLowerCase().split(/[^a-z0-9._-]+/);
  for (let i = 0; i < parts.length; i++) {
    const w = parts[i];
    if (w.length >= 2 && !GQ_STOPWORDS.has(w)) seen.add(w);
  }
  return [...seen];
}

const SHAPE_TO_BANK_KEY = Object.freeze({
  what_is_it: 'what-is-it',
  how_it_works: 'how-it-works',
  why_important: 'why-important',
  good_impl: 'good-impl',
  good_vs_bad: 'good-vs-bad',
  when_to_use: 'when-to-use',
  where_in_app: 'where-in-arch',
  how_to_implement: 'how-step-by-step',
});

const RUVNET_ARCH_EXPLICIT_RE = /^(?![\s\S]*\bruvnet[\s-]+brain\b)[\s\S]*(?:\bruvnet[\s-]+architecture\b|\bcomplete\s+ruvnet(?:\s+(?:stack|architecture))?\b|\bruvnet\s+(?:stack|ecosystem)\s+(?:vs\.?|versus|over|compared\s+to)\b|\bfive\s+(?:ceilings|breakthroughs)\b|\bkeep\s+claude\s*code[\s\S]{0,40}\bruvnet\b)/i;

const RUVNET_ARCH_CLI_COMPARE_RE = /^(?![\s\S]*\b(?:ruvnet[\s-]+brain|(?<![-\w])brain\b(?![-\s]?(?:storm|teaser|rot|wave))|rupro|ruflo|ruvector|agentdb|metaharness|cognitum|aimds|aidefence|qudag|safla|sparc|rulake|agenticow|ruview)\b)[\s\S]*(?:(?:\b(?:ruvnet|this(?:\s+(?:site|page|app|tool|stack|platform|system|architecture))?|it)\b[\s\S]{0,60}\b(?:better|worse|different|superior|instead\s+of|rather\s+than|over|vs\.?|versus|compared\s+to|compare|need|use|replace|alongside|add|atop|under|beneath)\b|\b(?:why|what\s+makes|how\s+is)\b[\s\S]{0,60}\b(?:better|worse|different|superior|instead\s+of|rather\s+than|need|use|add|enough)\b|\bbetter\s+than\b)[\s\S]{0,60}\b(?:codex|claude\s*code|antigravity|cursor|copilot|plain\s+cli|standalone)\b|\b(?:codex|claude\s*code|antigravity|cursor|copilot)\b[\s\S]{0,40}\b(?:vs\.?|versus|compared\s+to)\b[\s\S]{0,40}\b(?:ruvnet|this(?:\s+(?:site|stack|platform))?)\b|\bwhy\s+(?:isn'?t|is\s+not)\s+(?:codex|claude\s*code|antigravity|cursor|copilot)\s+(?:enough|sufficient)\b|\bwhy\s+(?:can'?t|not|shouldn'?t|don'?t)\s+(?:i|we)\s+just\s+use\s+(?:codex|claude\s*code|antigravity|cursor|copilot)\b)/i;

const RUVNET_BRAIN_ONLY_RE = /(?:\bruvnet[\s-]+brain\b|\bthe\s+brain\b|(?<![-\w])brain\b(?![-\s]?(?:storm|teaser|rot|wave)))(?![\s\S]*\bwhat'?s\s+new\b)/i;

const GOLD_BANK_CONCEPT_MATCHERS = Object.freeze([
  // Explicit architecture-vs-CLI queries (unless specifically asking about RuvNet Brain) must land on
  // ruvnet-architecture FIRST before any single-crate keyword inside the question hijacks it.
  { conceptId: 'ruvnet-architecture', test: RUVNET_ARCH_EXPLICIT_RE },
  { conceptId: 'dynamic-mincut', test: /\b(?:dynamic\s+min[- ]?cut|min[- ]?cut|stoer[- ]?wagner|witness\s*tree)\b/i },
  { conceptId: 'ewc-plus-plus', test: /\bewc(?:\+\+)?(?=$|[^a-z0-9])|\belastic\s+weight\s+consolidation\b|\bcatastrophic\s+forgetting\b/i },
  { conceptId: 'sona', test: /\bsona\b|\bself[- ]optimizing\s+neural\s+architecture\b/i },
  { conceptId: 'rabitq', test: /\brabitq\b|\b1[- ]bit\s+(?:binary\s+)?quantiz/i },
  { conceptId: 'rvf', test: /\brvf\b|\.rvf\b|\bruvector\s+format\b/i },
  { conceptId: 'hnsw', test: /\bhnsw\b|\bhierarchical\s+navigable\s+small\s+world\b/i },
  {
    conceptId: 'agentdb',
    test: /\b(?:agentdb|agent\s*db|remember\w*\s+(?:\w+\s+){0,4}(?:across|between)\s+sessions|memor(?:y|ies)\s+(?:\w+\s+){0,3}(?:across|between)\s+sessions|persistent\s+(?:ai|agent|project)\s+memory|forget\w*\s+(?:everything\s+)?(?:across|between)\s+sessions)\b/i,
  },
  { conceptId: 'metaharness', test: /\bmeta[- ]?harness\b/i },
  { conceptId: 'aimds', test: /\baimds\b|\baidefence\b|\bprompt\s+injection\s+defense\b/i },
  { conceptId: 'ruflo', test: /\bruflo\b|\bclaude[- ]?flow\b/i },
  {
    conceptId: 'prime-radiant',
    test: /\b(?:prime[\s-]*radiant|sheaf[\s-]*laplacian|coherence\s+(?:gating|gate|energy)|(?:stop|prevent|avoid|fix|reduce|eliminate)\s+(?:\w+\s+){0,4}hallucinat\w*|hallucinat(?:e|es|ed|ing|ion|ions))\b/i,
  },
  { conceptId: 'cognitum', test: /\bcognitum\b(?![-\s/]+(?:ruos|gate|cogs|learn|meta|support|claude-plugin))/i },
  // Generic CLI comparisons ("Why is RuvNet better than Claude Code?", "Why can't I just use Codex?")
  // route to ruvnet-architecture when neither a single engine nor "brain" / "ruvnet brain" is named.
  { conceptId: 'ruvnet-architecture', test: RUVNET_ARCH_CLI_COMPARE_RE },
  // ruvnet-brain matches ONLY when "ruvnet brain" or "brain" is specifically asked about.
  { conceptId: 'ruvnet-brain', test: RUVNET_BRAIN_ONLY_RE },
]);

const GOLD_BANK_INDEX = (() => {
  const byConceptAndShape = new Map();
  const byConceptDefault = new Map();
  const byConcept = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(GOLD_BANK_PATH, 'utf8'));
    const entries = Array.isArray(raw?.entries) ? raw.entries : [];
    for (const entry of entries) {
      if (!entry?.conceptId || !entry?.shapeKey) continue;
      byConceptAndShape.set(`${entry.conceptId}::${entry.shapeKey}`, entry);
      if (!byConcept.has(entry.conceptId)) byConcept.set(entry.conceptId, []);
      byConcept.get(entry.conceptId).push(entry);
      if (entry.shapeKey === 'what-is-it' || !byConceptDefault.has(entry.conceptId)) {
        byConceptDefault.set(entry.conceptId, entry);
      }
    }
  } catch {
    // Bank is optional if absent in synthetic fixtures.
  }
  return { byConceptAndShape, byConceptDefault, byConcept };
})();

let goldQuestionsIndexCache = null;

/**
 * Lazy-load data/gold-questions-1000.json.gz (with .json fallback) once and build a compact in-memory
 * IDF inverted index (<25ms cold index, <1ms per lookup). Absent files degrade cleanly to an empty index.
 */
function loadGoldQuestionsIndex() {
  if (goldQuestionsIndexCache) return goldQuestionsIndexCache;
  const empty = { entries: [], exactMap: new Map(), postings: new Map(), idf: new Map(), docNorms: new Float64Array(0) };
  try {
    let jsonText = null;
    if (fs.existsSync(GOLD_QUESTIONS_GZ_PATH)) {
      jsonText = zlib.gunzipSync(fs.readFileSync(GOLD_QUESTIONS_GZ_PATH)).toString('utf8');
    } else if (fs.existsSync(GOLD_QUESTIONS_PATH)) {
      jsonText = fs.readFileSync(GOLD_QUESTIONS_PATH, 'utf8');
    } else {
      goldQuestionsIndexCache = empty;
      return empty;
    }
    const raw = JSON.parse(jsonText);
    const entries = Array.isArray(raw?.entries) ? raw.entries : [];
    const n = entries.length;
    if (!n) {
      goldQuestionsIndexCache = empty;
      return empty;
    }
    const exactMap = new Map();
    const df = new Map();
    const docTerms = new Array(n);
    const docWeights = new Array(n);

    for (let i = 0; i < n; i++) {
      const e = entries[i];
      if (!e || typeof e !== 'object') continue;
      const nq = normalizeGoldQuestionKey(e.query);
      if (nq && !exactMap.has(nq)) exactMap.set(nq, e);

      const termWeight = new Map();
      const addWeighted = (list, weight) => {
        for (let j = 0; j < list.length; j++) {
          const t = list[j];
          termWeight.set(t, (termWeight.get(t) || 0) + weight);
        }
      };
      addWeighted(tokenizeGoldQuestion(e.query), 2.4);
      addWeighted(tokenizeGoldQuestion(e.title), 1.5);
      addWeighted(tokenizeGoldQuestion(e.matchedRepo), 1.8);
      if (Array.isArray(e.normalizedTokens)) {
        for (let j = 0; j < e.normalizedTokens.length; j++) {
          const clean = String(e.normalizedTokens[j] || '').toLowerCase();
          if (clean.length >= 2 && !GQ_STOPWORDS.has(clean)) {
            termWeight.set(clean, (termWeight.get(clean) || 0) + 0.6);
          }
        }
      }
      const keys = [...termWeight.keys()];
      docTerms[i] = keys;
      docWeights[i] = termWeight;
      for (let j = 0; j < keys.length; j++) {
        const t = keys[j];
        df.set(t, (df.get(t) || 0) + 1);
      }
    }

    const idf = new Map();
    for (const [t, c] of df) idf.set(t, Math.log((n + 1) / (c + 0.5)) + 1);

    const postings = new Map();
    const docNorms = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const keys = docTerms[i];
      if (!keys) continue;
      const weights = docWeights[i];
      let normSq = 0;
      for (let j = 0; j < keys.length; j++) {
        const t = keys[j];
        const tw = weights.get(t) * idf.get(t);
        normSq += tw * tw;
        let p = postings.get(t);
        if (!p) { p = []; postings.set(t, p); }
        p.push([i, tw]);
      }
      docNorms[i] = Math.sqrt(normSq) || 1;
    }

    goldQuestionsIndexCache = { entries, exactMap, postings, idf, docNorms };
    return goldQuestionsIndexCache;
  } catch {
    goldQuestionsIndexCache = empty;
    return empty;
  }
}

function matchGoldQuestionExact(question) {
  const nq = normalizeGoldQuestionKey(question);
  if (!nq) return null;
  const idx = loadGoldQuestionsIndex();
  return idx.exactMap.get(nq) || null;
}

function matchGoldQuestionEntry(question) {
  const exact = matchGoldQuestionExact(question);
  if (exact) return { entry: exact, exact: true, cos: 1, idfCov: 1, cov: 1, combined: 1, hits: 99 };
  const qTerms = tokenizeGoldQuestion(question);
  if (qTerms.length < 2) return null;
  const idx = loadGoldQuestionsIndex();
  if (!idx.entries.length) return null;

  let qNormSq = 0;
  let totalIdf = 0;
  const qWeights = [];
  for (let i = 0; i < qTerms.length; i++) {
    const t = qTerms[i];
    const ti = idx.idf.get(t) || 0;
    if (!ti) continue;
    qWeights.push([t, ti]);
    qNormSq += ti * ti;
    totalIdf += ti;
  }
  if (!totalIdf || !qWeights.length) return null;

  const qNorm = Math.sqrt(qNormSq);
  const scores = new Map();
  const hitIdf = new Map();
  const hits = new Map();
  for (let i = 0; i < qWeights.length; i++) {
    const [t, qw] = qWeights[i];
    const p = idx.postings.get(t);
    if (!p) continue;
    for (let j = 0; j < p.length; j++) {
      const [docIdx, dw] = p[j];
      scores.set(docIdx, (scores.get(docIdx) || 0) + qw * dw);
      hitIdf.set(docIdx, (hitIdf.get(docIdx) || 0) + qw);
      hits.set(docIdx, (hits.get(docIdx) || 0) + 1);
    }
  }

  let best = null;
  for (const [docIdx, dot] of scores) {
    const h = hits.get(docIdx) || 0;
    if (h < 2) continue;
    const cos = dot / (qNorm * idx.docNorms[docIdx]);
    const idfCov = (hitIdf.get(docIdx) || 0) / totalIdf;
    const cov = h / qTerms.length;
    const combined = 0.55 * cos + 0.45 * idfCov;
    if (cos >= 0.40 && idfCov >= 0.45 && cov >= 0.50 && combined >= 0.45 && (!best || combined > best.combined)) {
      best = { entry: idx.entries[docIdx], exact: false, cos, idfCov, cov, combined, hits: h };
    }
  }
  return best;
}

/**
 * How many pre-verified Gold Answers are actually loaded right now (measured from the banks on disk,
 * never a roadmap target). The console prints these counts beside every answer, so they must be real.
 */
export function goldAnswerBankStats() {
  const totalEntries = GOLD_BANK_INDEX.byConceptAndShape.size;
  const questionEntries = loadGoldQuestionsIndex().entries.length;
  return {
    goldEntries: totalEntries,
    goldConcepts: GOLD_BANK_INDEX.byConceptDefault.size,
    totalEntries,
    questionEntries,
    totalVerifiedExplainers: totalEntries + questionEntries,
  };
}

/**
 * Classify a plain-English concept question into one of the 8 canonical ADR-110 question shapes.
 */
export function detectQuestionShape(question) {
  const q = String(question || '').trim();
  if (!q) return 'what_is_it';
  if (/\b(?:good\s+(?:and|vs\.?|versus)\s+(?:a\s+)?bad|difference\s+between\s+(?:a\s+)?good\s+and\s+(?:a\s+)?bad|anti-?pattern|bad\s+implementation|pitfalls?\s+vs\.?)\b/i.test(q)) {
    return 'good_vs_bad';
  }
  if (/\b(?:good\s+implementation|what\s+does\s+a\s+good\b|best\s+practices?|production[- ]ready|look\s+like\s+when\s+done\s+well)\b/i.test(q)) {
    return 'good_impl';
  }
  if (/\b(?:when\s+should\s+i|when\s+to\s+(?:use|implement|skip)|should\s+i\s+(?:use|skip)|skip\s+it|trade[- ]?offs?)\b/i.test(q)) {
    return 'when_to_use';
  }
  if (/\b(?:where\s+in\s+(?:my|our|the|an)\s+(?:app|application|stack|architecture|system|pipeline)|where\s+does\b[\s\S]{0,40}\b(?:fit|belong|sit|go)|application\s+architecture)\b/i.test(q)) {
    return 'where_in_app';
  }
  if (/\b(?:step[- ]by[- ]step|how\s+(?:do\s+i|to)\s+(?:implement|build|set\s*up|wire|install|add|integrate|configure|use)|walk\s+me\s+through|getting\s+started|starter\s+code)\b/i.test(q)) {
    return 'how_to_implement';
  }
  if (/\b(?:why\s+(?:is|are|does|do|matters?|important|significant)|why\s+should\s+i\s+care|significance|what\s+problem\s+does)\b/i.test(q)) {
    return 'why_important';
  }
  if (/\b(?:how\s+(?:does|do)\b[\s\S]{0,60}\b(?:work|operate|run)|under\s+the\s+hood|internals?|mechanism|architecture\s+of)\b/i.test(q)) {
    return 'how_it_works';
  }
  return 'what_is_it';
}

function matchGoldBankEntry(question) {
  const q = String(question || '').trim();
  if (!q || !GOLD_BANK_INDEX.byConceptAndShape.size) return null;
  for (const { conceptId, test } of GOLD_BANK_CONCEPT_MATCHERS) {
    if (!test.test(q)) continue;
    const questionShape = detectQuestionShape(q);
    const bankKey = SHAPE_TO_BANK_KEY[questionShape] || 'what-is-it';
    const entry = GOLD_BANK_INDEX.byConceptAndShape.get(`${conceptId}::${bankKey}`)
      || GOLD_BANK_INDEX.byConceptDefault.get(conceptId)
      || null;
    if (entry) return { entry, questionShape };
  }
  return null;
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function readTextSafe(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function truncateText(text, max = 220) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

function truncateSentence(text, max = 420) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const slice = clean.slice(0, max);
  const lastPeriod = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
  if (lastPeriod >= Math.floor(max * 0.45)) {
    return slice.slice(0, lastPeriod + 1).trim();
  }
  const lastSpace = slice.lastIndexOf(' ');
  const trimmed = lastSpace >= Math.floor(max * 0.6) ? slice.slice(0, lastSpace) : slice;
  return `${trimmed.replace(/[,:;—-]+$/, '').trim()}…`;
}

/**
 * Strip markdown formatting tokens (`_..._`, `**...**`, `# `, `[![...]]`, links, backticks, HTML)
 * before presenting prose inside Console UI summaries and citation snippets.
 */
export function stripMarkdownForProse(text) {
  let out = String(text ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[\s*!\[[^\]]*\]\([^)]*\)\s*\]\([^)]*\)/g, ' ')
    .replace(/\[\s*!\[[^\]]*\]\([^)]*\)\s*\]\([^)]*$/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/!\[[^\]]*\](?:\([^)]*)?$/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\s*\]\([^)]*$/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*$/g, '$1')
    .replace(/\[([^\]\n]*)$/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|[\s([{"'—–-])\*([^*\n]+?)\*(?=$|[\s.,;:!?)}\]"'—–-])/g, '$1$2')
    .replace(/(^|[\s([{"'—–-])_([^_\n]+?)_(?=$|[\s.,;:!?)}\]"'—–-])/g, '$1$2')
    .replace(/\(Auto-derived from[\s\S]*?\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  // Collapse leading separator artifacts from scraped README badges/dash taglines.
  out = out.replace(/^[—–:\s-]+/, '').replace(/\s+—\s+(?=[A-Z])/g, ' — ').trim();
  return out;
}

// ── Curated plain-English & technical guidance over top RuvNet building blocks ──────────────────
const REPO_GUIDE_BOOK = Object.freeze({
  ruflo: {
    title: 'Ruflo — Multi-Agent Orchestration & Persistent Swarms',
    eli15: 'Think of Ruflo as the team captain for your AI helpers. Instead of one AI doing everything in a single messy chat, Ruflo coordinates specialist coders, testers, and reviewers at the same time and saves what they learn in a shared project notebook.',
    builder: 'Use Ruflo when a task spans multiple files or roles (coding + tests + review) or when you want cross-session .swarm/memory.db memory and hooks wired into Claude Code, Codex, or Antigravity.',
    starterCommand: 'ruflo swarm init --topology hierarchical',
    packageOrRepo: 'npm: ruflo (global CLI) · repo: ruvnet/ruflo',
    diagramTarget: 'Ruflo Swarm',
  },
  ruvector: {
    title: 'RuVector — Local Single-File Vector Database (RVF + HNSW)',
    eli15: 'RuVector lets your app search millions of notes, docs, or memories by meaning right on your laptop inside one portable .rvf file — like having a fast private search engine without paying for or running a cloud database.',
    builder: 'Drop @ruvector/rvf into Node or ruvector-core into Rust whenever you need sub-millisecond HNSW semantic search, INT8 quantization, and cryptographic witness receipts with zero Docker or external servers.',
    starterCommand: 'npm i @ruvector/rvf',
    packageOrRepo: 'npm: @ruvector/rvf · Rust: ruvector-core · repo: ruvnet/RuVector',
    diagramTarget: 'RuVector RVF',
  },
  agentdb: {
    title: 'AgentDB — Persistent Cognitive Memory Across Sessions',
    eli15: 'AgentDB is your AI’s long-term diary. Instead of forgetting yesterday’s decisions every time you open a fresh chat, it remembers facts, how they connect, and why it pulled them back up.',
    builder: 'Pair AgentDB (.swarm/memory.db / agentdb) for structured episodes, causal graphs, and explainable recall with RVF for raw vector knowledge.',
    starterCommand: 'ruflo memory store --key "arch-note" --value "Use RVF + AgentDB" --namespace project',
    packageOrRepo: 'npm: agentdb · store: .swarm/memory.db',
    diagramTarget: 'AgentDB Memory',
  },
  rulake: {
    title: 'RuLake — Sub-Millisecond Read-Through Vector Cache',
    eli15: 'RuLake is speed-dial for repeated AI searches. If your app asks the same vector questions thousands of times an hour, RuLake remembers the hot answers and returns them almost instantly with proof they match.',
    builder: 'Place RuLake in front of RuVector or another vector backend using RaBitQ 1-bit caching, freshness modes (Fresh / Eventual / Frozen), and witness-anchored bundles.',
    starterCommand: 'gh repo clone ruvnet/RuLake',
    packageOrRepo: 'repo: ruvnet/RuLake',
    diagramTarget: 'RuLake Cache',
  },
  'agentic-qe': {
    title: 'Agentic QE — Risk-Based Quality Engineering Fleet',
    eli15: 'Agentic QE is a smart test crew that scans your code, finds the riskiest untested spots first, and writes or runs focused tests so you catch bugs before shipping without waiting hours on slow CI.',
    builder: 'Use aqe / agentic-qe for O(log n) sublinear coverage gap detection, defect prediction, and BDD requirement validation over MCP or CLI.',
    starterCommand: 'npm i -g agentic-qe && aqe health',
    packageOrRepo: 'npm: agentic-qe · CLI: aqe',
    diagramTarget: 'Agentic QE Fleet',
  },
  aidefence: {
    title: 'AIMDS / AIDefence — Prompt Injection & Leak Guardrail',
    eli15: 'AIMDS is a bouncer at both doors of your AI app: it checks incoming user messages for sneaky jailbreak tricks and checks outgoing AI replies so secrets or private info never slip out.',
    builder: 'Wrap user-facing LLM inputs and outputs with createAIDefence({ enableLearning: true, blockThreshold: "medium" }) from @claude-flow/aidefence.',
    starterCommand: 'npm i @claude-flow/aidefence',
    packageOrRepo: 'npm: @claude-flow/aidefence',
    diagramTarget: 'AIMDS Guardrail',
  },
  'agent-harness-generator': {
    title: 'MetaHarness — Smart 2-Stage Model Routing & Harness Factory',
    eli15: 'MetaHarness acts like a smart traffic cop for AI models: easy jobs go to fast, cheap models, and expensive frontier models only step in when a check fails — so the plan you already pay for goes further.',
    builder: 'Use MetaHarness (@metaharness/router + @metaharness/flywheel) to protect prompt-cache hits on developer seats and route production apps across a calibrated 5-tier model ladder.',
    starterCommand: 'npm i @metaharness/router @metaharness/flywheel',
    packageOrRepo: 'npm: @metaharness/router · @metaharness/flywheel',
    diagramTarget: 'MetaHarness',
  },
  agenticow: {
    title: 'AgenticOW — Copy-on-Write Memory Branching & Instant Rollback',
    eli15: 'AgenticOW works like save-games for AI memory. Before trying a risky experiment, it snapshots memory in half a millisecond using almost zero disk space so you can roll back cleanly if anything goes wrong.',
    builder: 'Fork per-user or per-experiment vector memory branches (~0.5ms, ~162 bytes/branch) to isolate untrusted ingests or support GDPR branch erasure.',
    starterCommand: 'gh repo clone ruvnet/agenticow',
    packageOrRepo: 'repo: ruvnet/agenticow',
    diagramTarget: 'AgenticOW Forks',
  },
  sparc: {
    title: 'SPARC — Structured 5-Phase AI Engineering Workflow',
    eli15: 'SPARC gives your AI a 5-step recipe — Plan, Outline, Design, Refine, Finish — with quality checks at every step so it does not rush straight into messy spaghetti code.',
    builder: 'Run Specification → Pseudocode → Architecture → Refinement → Completion gates on non-trivial builds before shipping.',
    starterCommand: 'npx ruvnet-brain --doctor',
    packageOrRepo: 'repo: ruvnet/sparc',
    diagramTarget: 'SPARC 5 Gates',
  },
  'ruvnet-brain': {
    title: 'RuvNet Brain — Source-Grounded Intelligence Layer',
    eli15: 'RuvNet Brain keeps your coding assistant honest by checking real open-source repos, recipes, and talks before answering — so it stops guessing fake flags and shows you exact source paths instead.',
    builder: 'Serves search_ruvnet over local 768d RVF stores (~/.cache/ruvnet-brain/kb) or zero-download Hosted Read-Only MCP (https://ruvnet-brain.isovision.ai/mcp) alongside /rnbc (alias /rvbc).',
    starterCommand: 'npx ruvnet-brain --doctor',
    packageOrRepo: 'npm: ruvnet-brain · Hosted MCP: ruvnet-brain.isovision.ai/mcp',
    diagramTarget: 'RuvNet Brain MCP',
  },
  ruvnet: {
    title: 'Complete RuvNet Architecture — Five Solved Breakthroughs Beneath Your CLI',
    eli15: 'Keep Claude Code, Codex, or Antigravity as your code editor and add rUv’s five breakthroughs underneath: SONA/EWC++/AgentDB for solved RSI and memory, RuVector/.rvf for portable vector storage, Ruflo swarms with Raft/CRDT consensus, MetaHarness for 3-tier cost routing, and Prime-Radiant/Cognitum Gate/AIMDS for math coherence and security. RuvNet Brain is simply the guide that helps you use it.',
    builder: 'Compose rUv’s real crates and packages beneath your editor: `ruvnet/RuVector` (`crates/sona`, `crates/rvf`, `crates/prime-radiant`, `crates/cognitum-gate-kernel`), `agentdb`, `ruvnet/ruflo` (swarms, `@claude-flow/aidefence`), and `metaharness`, using `ruvnet-brain` as your grounded librarian.',
    starterCommand: 'npx ruvnet-brain --doctor',
    packageOrRepo: 'stack: RuVector · AgentDB · Ruflo · MetaHarness · Prime-Radiant',
    diagramTarget: 'RuvNet Architecture',
  },
  metaharness: {
    title: 'MetaHarness — Adaptive Model Routing, Cache Protection & Darwin Flywheel',
    eli15: 'MetaHarness acts like a smart traffic cop and test bench for your AI harness. Easy coding tasks go to fast, cheap models while expensive frontier models only step in when checks fail — stretching usage limits while keeping prompt caches warm.',
    builder: 'Use MetaHarness (@metaharness/router + @metaharness/flywheel or scripts/route-cheap.mjs) to route tasks across Fast/Balanced/Frontier tiers and gate policy changes behind frozen benchmarks.',
    starterCommand: 'npm i @metaharness/router @metaharness/flywheel',
    packageOrRepo: 'npm: @metaharness/router · @metaharness/flywheel',
    diagramTarget: 'MetaHarness',
  },
  'cognitum-public-docs': {
    title: 'Cognitum — Edge AI Seed Appliance & 10-Library Ecosystem',
    eli15: 'Cognitum runs local AI inference, HNSW vector search, sensor fusion, and sandboxed WASM apps ("cogs") on the compact ARM Cognitum Seed appliance while syncing safely with your Brain.',
    builder: 'Connect Claude Code or Node/Python/Rust apps via https://cognitum.one/mcpSse or @cognitum/sdk alongside the 10 indexed Cognitum stores.',
    starterCommand: 'claude mcp add cognitum https://cognitum.one/mcpSse',
    packageOrRepo: 'MCP: https://cognitum.one/mcpSse · npm: @cognitum/sdk',
    diagramTarget: 'Cognitum Seed',
  },
});

const RUVNET_ARCHITECTURE_GUIDE = Object.freeze({
  id: 'ruvnet-architecture',
  repo: 'ruvnet',
  relatedRepos: ['ruvnet', 'ruvector', 'ruflo', 'agentdb', 'metaharness', 'ruvnet-brain'],
  test: RUVNET_ARCH_EXPLICIT_RE,
  title: 'Complete RuvNet Architecture vs. Standalone Claude Code',
  diagramTarget: 'RuvNet Architecture',
  packageOrRepo: 'stack: RuVector (.rvf/SONA) · AgentDB · Ruflo · MetaHarness · Prime-Radiant',
  starterCommand: 'npx ruvnet-brain --doctor',
  eli15: 'You KEEP Claude Code intact as your code editor. rUv’s complete RuvNet architecture adds five solved breakthroughs underneath: SONA/EWC++/AgentDB for solved RSI and persistent memory, RuVector/.rvf for single-file vector storage, Ruflo swarms with Raft/CRDT consensus, MetaHarness for 3-tier routing and Darwin evolution, and Prime-Radiant/Cognitum Gate/AIMDS for math coherence and security. RuvNet Brain is simply the guide that helps you use it.',
  builder: 'Keep Claude Code, Codex, or Antigravity intact and wire rUv’s five verified layers beneath it: `crates/sona` + `agentdb` (`.swarm/memory.db`), `crates/rvf` + `ruvector-core`, `ruflo` swarms (`Raft/CRDT` + `CheckpointGate`), `metaharness` 3-tier routing + Darwin flywheel, and `prime-radiant` + `cognitum-gate-kernel` + `@claude-flow/aidefence`. RuvNet Brain (`search_ruvnet`) acts purely as the librarian indexing all 214+ libraries.',
  technical: 'Substrate stack uniting `ruvector` (`crates/sona`, `crates/rvf`, `crates/prime-radiant`, `crates/cognitum-gate-kernel`), `agentdb` (`.swarm/memory.db` causal/episodic recall), `ruflo` (Queen/mesh swarms, claims, Raft/CRDT, `AIMDS`), and `metaharness` (3-tier cache-safe routing + frozen Darwin flywheel), with `ruvnet-brain` providing read-only MCP grounding and guides.',
  verifiedCitations: [
    { repo: 'ruvector', path: 'crates/sona/GROUND_TRUTH.md', role: 'Solved RSI & Self-Learning: SONA (<0.05ms MicroLoRA), EWC++, and ReasoningBank' },
    { repo: 'ruvector', path: 'crates/rvf/GROUND_TRUTH.md', role: 'RVF & RuVector Substrate: single-file .rvf container, HNSW, 32x RaBitQ, and 162B COW' },
    { repo: 'ruflo', path: 'GROUND_TRUTH.md', role: 'Multi-Agent Swarms & Consensus: Ruflo claims, Raft/CRDT consensus, and CheckpointGate' },
    { repo: 'metaharness', path: 'GROUND_TRUTH.md', role: 'MetaHarness Cost & Evolution: 3-tier Fast/Balanced/Frontier routing and Darwin flywheel' },
    { repo: 'ruvector', path: 'crates/prime-radiant/GROUND_TRUTH.md', role: 'Math Coherence & Security: Prime-Radiant sheaf-Laplacian gate paired with Cognitum Gate and AIMDS' },
  ],
  citationHints: [
    'README.md',
    'docs/ruvnet-prior-art.md',
    'data/projects.json',
  ],
});

const CONCEPT_GUIDE_BOOK = Object.freeze([
  RUVNET_ARCHITECTURE_GUIDE,
  {
    id: 'dynamic-mincut',
    repo: 'ruvector',
    relatedRepos: ['ruvector'],
    test: /\b(?:dynamic[\s-]*min[\s-]*cut|min[\s-]*cut|ruvector-mincut|DynamicMinCut|WitnessTree|Stoer[-\s]?Wagner|anytime[-\s]+valid\s+coherence)\b/i,
    title: 'Dynamic Global Min-Cut (ruvector-mincut) — Structural Integrity & Coherence Gating',
    diagramTarget: 'RuVector MinCut',
    packageOrRepo: 'Rust: ruvector-mincut · WASM: @ruvector/mincut-wasm · repo: ruvnet/RuVector',
    starterCommand: 'cargo add ruvector-mincut',
    eli15: 'Dynamic mincut continuously watches a changing network of connections and finds the weakest bridge whose break would split the network in two — updating via DynamicMinCut and sparse Stoer-Wagner cuts as links are added or removed. It matters because catching that weakest bridge early stops cascading outages, pinpoints communication bottlenecks between AI agents, and powers RuVector’s Anytime-Valid Coherence Gate (Permit, Defer, or Deny) so agents pause if knowledge splits or turns contradictory.',
    builder: 'Use crates/ruvector-mincut (MinCutBuilder::new().exact(), insert_edge, delete_edge, min_cut_value, partition) in Rust or @ruvector/mincut-wasm in JS/browser whenever graph connectivity, swarm bottlenecks, or structural coherence gating matters. Pair with ruvector-mincut-gated-transformer or prime-radiant for coherence checks.',
    technical: 'Crate crates/ruvector-mincut exposes DynamicMinCut (exact sparse Stoer-Wagner recomputation cached across edge insertions/deletions), WitnessTree partition certificates, Link-Cut/Euler Tour structures, and ADR-001 Anytime-Valid Coherence Gate (Permit / Defer / Deny). Note: experimental ApproxMinCut/SubpolynomialMinCut components have not proven arXiv:2512.13105 bounds.',
    citationHints: [
      'crates/ruvector-mincut/README.md',
      'crates/ruvector-mincut/src/lib.rs',
      'crates/ruvector-mincut/docs/adr/ADR-001-anytime-valid-coherence-gate.md',
      'crates/ruvector-mincut/',
    ],
  },
  {
    id: 'ewc-plus-plus',
    repo: 'ruvector',
    relatedRepos: ['ruvector', 'safla'],
    test: /(?:\bewc\+\+(?!\w)|\b(?:ewc\s*plus\s*plus|elastic\s+weight\s+consolidation|catastrophic\s+forgetting)\b)/i,
    title: 'EWC++ — Catastrophic-Forgetting Protection Inside SONA',
    diagramTarget: 'SONA EWC++',
    packageOrRepo: 'Rust: ruvector-sona (crates/sona/src/ewc.rs) · npm: @ruvector/sona',
    starterCommand: 'npm i @ruvector/sona',
    eli15: 'When an AI updates weights from new feedback, regular training often erases what it already knew last month — called catastrophic forgetting. EWC++ (Elastic Weight Consolidation) inside SONA tracks which weights mattered most for earlier tasks using Fisher information and anchors them gently in place so your model learns new habits without forgetting old ones.',
    builder: 'Enable SONA + EWC++ via @ruvector/sona in Node.js or crates/sona (src/ewc.rs) in Rust whenever agents learn continuously from task outcomes across multiple workflows.',
    technical: 'Implemented in crates/sona/src/ewc.rs paired with MicroLoRA (<1ms rank updates) and BaseLoRA consolidation in crates/sona/src/lora.rs; read queries never mutate weights until explicit outcome feedback is recorded.',
    citationHints: [
      'crates/sona/src/ewc.rs',
      'crates/sona/README.md',
      'crates/sona/GROUND_TRUTH.md',
    ],
  },
  {
    id: 'sona',
    repo: 'ruvector',
    relatedRepos: ['ruvector', 'ruflo'],
    test: /\b(?:sona|micro[-\s]?lora|Self[-\s]Optimizing\s+Neural\s+Architecture|reasoningbank)\b/i,
    title: 'SONA — Sub-Millisecond CPU Self-Optimizing Neural Architecture',
    diagramTarget: 'RuVector SONA',
    packageOrRepo: 'Rust: ruvector-sona (crates/sona) · npm: @ruvector/sona',
    starterCommand: 'npm i @ruvector/sona',
    eli15: 'SONA lets AI routing and ranking adapt on CPU in under a millisecond from real task outcomes — without renting expensive GPUs or waiting hours for full fine-tuning. MicroLoRA tweaks lightweight adapter weights immediately while EWC++ and ReasoningBank keep earlier skills intact and store winning trajectories.',
    builder: 'Use @ruvector/sona (or ruflo @claude-flow/neural SONAManager) to record verified pass/fail outcomes and continuously tune local routing or ranking weights at $0 training cost.',
    technical: 'Two-tier adaptation in crates/sona: Tier-1 MicroLoRA instant updates (<1ms), Tier-2 BaseLoRA periodic consolidation protected by EWC++ Fisher regularization (src/ewc.rs), plus ReasoningBank trajectory lookup.',
    citationHints: [
      'crates/sona/README.md',
      'crates/sona/GROUND_TRUTH.md',
      'crates/sona/src/lib.rs',
    ],
  },
  {
    id: 'rabitq',
    repo: 'ruvector',
    relatedRepos: ['ruvector', 'rulake'],
    test: /\brabitq\b/i,
    title: 'RaBitQ — 32× 1-Bit Binary Vector Compression With Error Bounds',
    diagramTarget: 'RuVector RaBitQ',
    packageOrRepo: 'Rust: ruvector-rabitq · WASM: @ruvector/rabitq-wasm',
    starterCommand: 'cargo add ruvector-rabitq',
    eli15: 'Normal 32-bit embeddings eat gigabytes of RAM fast. RaBitQ shrinks each number in a vector down to 1 single bit — cutting memory 32× — after rotating vectors cleanly so distances stay predictable. Fast binary popcount narrows candidates in ~33 nanoseconds, then an optional exact rescore keeps search accurate.',
    builder: 'Use crates/ruvector-rabitq in Rust or @ruvector/rabitq-wasm in browsers/edge when RAM is tight, pairing 1-bit candidate filtering with top-k exact float rescoring to hold high recall.',
    technical: 'Randomized orthogonal rotation + 1-bit binary quantization in crates/ruvector-rabitq/src/lib.rs (~33ns at 384D; pure 1-bit without reranking trades ~10% recall per BENCHMARK_COMPARISON.md, recovered via two-stage exact rescore). Also used inside RuLake 1-bit read caching.',
    citationHints: [
      'crates/ruvector-rabitq/GROUND_TRUTH.md',
      'crates/ruvector-rabitq/src/lib.rs',
      'npm/packages/rabitq-wasm/README.md',
    ],
  },
  {
    id: 'witness-chain',
    repo: 'ruvector',
    relatedRepos: ['ruvector', 'rvm'],
    test: /\b(?:witness\s+chains?|witness_seg|witnesslog|retrieval\s+receipts?|tamper[-\s]+evident\s+(?:audit|provenance|chain|log))\b/i,
    title: 'Cryptographic Witness Chains (WITNESS_SEG) — Tamper-Evident Audit Provenance',
    diagramTarget: 'RVF Witness Chain',
    packageOrRepo: 'Rust: rvf-crypto / ruvector-retrieval-receipt · format: .rvf WITNESS_SEG',
    starterCommand: 'cargo add rvf-crypto',
    eli15: 'A witness chain is a built-in tamper-proof receipt ledger inside .rvf files and AgenticDB. Every time vectors are written, merged, or queried, each record hashes the previous receipt using SHAKE-256 — so if anyone quietly edits or deletes old AI memory, verification fails immediately.',
    builder: 'Enable WITNESS_SEG in @ruvector/rvf / crates/rvf/rvf-crypto or WitnessLog in AgenticDB and signed receipts in crates/ruvector-retrieval-receipt whenever regulated or multi-agent pipelines need cryptographic audit trails.',
    technical: 'crates/rvf/rvf-crypto/src/lib.rs implements SHAKE-256 hash-chained WITNESS_SEG records plus ML-DSA-65 / Ed25519 signatures (CRYPTO_SEG). Note: witness chains prove tamper-evidence and sequence integrity, not encryption of plaintext at rest.',
    citationHints: [
      'crates/rvf/rvf-crypto/GROUND_TRUTH.md',
      'crates/rvf/rvf-crypto/src/lib.rs',
      'crates/ruvector-retrieval-receipt/GROUND_TRUTH.md',
    ],
  },
  {
    id: 'agentdb',
    repo: 'agentdb',
    relatedRepos: ['agentdb', 'ruflo', 'ruvector'],
    test: /\b(?:agentdb|agenticdb|reflexion[\s-]+episode|explainable\s+recall|episodic\s+memory|remember\w*\s+(?:\w+\s+){0,4}(?:across|between)\s+sessions|memor(?:y|ies)\s+(?:\w+\s+){0,3}(?:across|between)\s+sessions|persistent\s+(?:ai|agent|project)\s+memory|forget\w*\s+(?:everything\s+)?(?:across|between)\s+sessions)\b/i,
    title: 'AgentDB — Persistent Cognitive & Episodic Memory Across Sessions',
    diagramTarget: 'AgentDB Memory',
    packageOrRepo: 'npm: agentdb · store: .swarm/memory.db',
    starterCommand: 'ruflo memory store --key "arch-note" --value "Use RVF + AgentDB" --namespace project',
    eli15: 'AgentDB is your AI’s structured long-term memory across separate chats. While .rvf files store portable vector knowledge, AgentDB remembers past wins and failures as episodic memories, tracks how facts link together via causal graphs, and explains why a memory was recalled.',
    builder: 'Use agentdb and ruflo `.swarm/memory.db` (`ruflo memory store` / `ruflo memory search`) for persistent cross-session episodes, learned skills, and causal recall.',
    technical: 'Tracks ReflexionEpisode, PolicyMemoryStore, causal edges, and WitnessLog across `.swarm/memory.db` and `agentdb` (`docs/architecture/BACKENDS.md` and `MCP_TOOLS.md`).',
    citationHints: [
      'README.md',
      'docs/architecture/BACKENDS.md',
      'docs/architecture/GNN_LEARNING.md',
      'docs/architecture/MCP_TOOLS.md',
    ],
  },
  {
    id: 'rvf',
    repo: 'ruvector',
    relatedRepos: ['ruvector', 'agentdb'],
    test: /(?:(?<=^|[\s([{"'])\.rvf\b|\b(?:rvf|ruvector\s+format|rvfstore|rvfdatabase|cognitive\s+container)\b)/i,
    title: 'RVF (.rvf) — Single-File Portable Binary Vector Container',
    diagramTarget: 'RuVector RVF',
    packageOrRepo: 'npm: @ruvector/rvf · Rust: crates/rvf/rvf-runtime (RvfStore)',
    starterCommand: 'npm i @ruvector/rvf @ruvector/rvf-node',
    eli15: 'RVF is like SQLite for AI embeddings: instead of scattering fragile index folders or running Postgres/Pinecone servers, an .rvf file packs vectors, metadata, HNSW search graphs, copy-on-write forks, and cryptographic witness logs into one portable binary file you can copy, mount, or boot instantly.',
    builder: 'Use RvfDatabase.create() / openReadonly() / ingestBatch() / query() from @ruvector/rvf in Node.js (or RvfStore in Rust crates/rvf/rvf-runtime) for crash-safe, progressive-loading single-file vector stores.',
    technical: 'Self-contained segmented binary container (INDEX_SEG, QUANT_SEG, COW_MAP, WITNESS_SEG, CRYPTO_SEG) in crates/rvf/ with 5.5 KB WASM microkernel backend, progressive Layer-A startup, and COW derive() snapshots (~2.6 ms at 10K vectors).',
    citationHints: [
      'crates/rvf/README.md',
      'crates/rvf/GROUND_TRUTH.md',
      'crates/rvf/rvf-runtime/src/store.rs',
    ],
  },
  {
    id: 'aimds',
    repo: 'ruflo',
    preferredRepos: ['ruflo', 'aidefence'],
    relatedRepos: ['ruflo', 'aidefence'],
    test: /\b(?:aimds|aidefence|ai\s+manipulation\s+defense|prompt[-\s]+injection\s+(?:guard|defense|screen))\b/i,
    title: 'AIMDS / AIDefence — Inbound Prompt-Injection & Outbound Leak Guardrails',
    diagramTarget: 'AIMDS Guardrail',
    packageOrRepo: 'npm: @claude-flow/aidefence · path: v3/@claude-flow/aidefence',
    starterCommand: 'npm i @claude-flow/aidefence',
    eli15: 'AIMDS (shipped as @claude-flow/aidefence) is a two-way bodyguard at both ends of your AI app: on the way in, it checks user prompts and untrusted web pages for jailbreaks and prompt injection; on the way out, it screens model replies and memory writes so API keys, passwords, and private PII never leak.',
    builder: 'Wrap untrusted inputs and model outputs with createAIDefence({ enableLearning: true, blockThreshold: "medium" }), isSafe(), or checkThreats() from @claude-flow/aidefence.',
    technical: 'Three-gate pipeline (aidefence_has_pii, aidefence_scan, aidefence_is_safe) backed by v3/@claude-flow/aidefence, v3/@claude-flow/cli/src/security/builtin-aidefence.ts, and ThreatDetectionService/ThreatLearningService + ADR-346 multi-layer security.',
    citationHints: [
      'v3/@claude-flow/aidefence/GROUND_TRUTH.md',
      'plugins/ruflo-aidefence/README.md',
      'v3/@claude-flow/cli/src/security/builtin-aidefence.ts',
    ],
  },
  {
    id: 'metaharness',
    repo: 'metaharness',
    preferredRepos: ['metaharness', 'agent-harness-generator', 'ruflo'],
    relatedRepos: ['metaharness', 'ruflo'],
    test: /\b(?:metaharness|meta-harness|agent-harness-generator|darwin\s+(?:mode|flywheel|evolution))\b/i,
    title: 'MetaHarness — Adaptive Model Routing, Cache Protection & Darwin Flywheel',
    diagramTarget: 'MetaHarness',
    packageOrRepo: 'npm: @metaharness/router · @metaharness/flywheel · repo: ruvnet/metaharness',
    starterCommand: 'npm i @metaharness/router @metaharness/flywheel',
    eli15: 'MetaHarness acts like a smart traffic cop and test bench for your AI harness. Easy coding tasks go to fast, inexpensive models while expensive frontier models only step in if verification fails — stretching usage limits without swapping your foundation model, and gating prompt/scaffolding tweaks behind replayable frozen benchmarks.',
    builder: 'Use MetaHarness (@metaharness/router + @metaharness/flywheel or ruflo metaharness score / oia-audit / mcp-scan) to route tasks across model tiers, preserve prompt-cache hits, and audit MCP readiness.',
    technical: 'Generates host-agnostic harnesses (packages/agent-harness-generator-lib), protects warm cache prefixes, runs 2-stage failure escalation, and enforces SafetyEnvelope bounds during Darwin flywheel trials (docs/ARCHITECTURE.md).',
    citationHints: [
      'README.md',
      'docs/ARCHITECTURE.md',
      'docs/metaharness-user-guide.md',
      'v3/@claude-flow/cli/src/commands/metaharness.ts',
    ],
  },
  {
    id: 'sublinear',
    repo: 'sublinear-time-solver',
    preferredRepos: ['sublinear-time-solver', 'ruvector'],
    relatedRepos: ['sublinear-time-solver', 'ruvector'],
    test: /\b(?:sublinear|sublinear-time-solver|ruvector-solver|nanosecond[\s-]+scheduler|o\(log\s*n\)\s+(?:graph|linear|pagerank|solver))\b/i,
    title: 'Sublinear Algorithms (sublinear-time-solver / ruvector-solver) — O(log n) Sparse Solving',
    diagramTarget: 'Sublinear Solver',
    packageOrRepo: 'npm: sublinear-time-solver · Rust: crates/ruvector-solver',
    starterCommand: 'npx sublinear-time-solver --help',
    eli15: 'Solving giant matrices or PageRank graphs the classic way touches millions of entries every time (`O(n^2)` or `O(n^3)`), slowing down as networks grow. Sublinear algorithms examine only the small local neighborhood around what you asked about (`O(log n)` on diagonally dominant sparse graphs) — delivering sub-millisecond answers, predictive lookahead, and nanosecond scheduling.',
    builder: 'Use npm sublinear-time-solver (or crates/ruvector-solver + @ruvector/solver in RuVector) when running large sparse linear systems, PageRank centrality, or low-latency task scheduling over Rust, WASM, or MCP.',
    technical: 'Sublinear Neumann/Chebyshev local query solvers for diagonally-dominant sparse matrices, bit-parallel search, and nanosecond scheduler inside sublinear-time-solver, paired with crates/ruvector-solver in RuVector.',
    citationHints: [
      'README.md',
      'crates/nanosecond-scheduler/README.md',
      'crates/bit-parallel-search/bit-parallel-search/FINAL_VERIFIED_ALGORITHMS.md',
      'crates/ruvector-solver/README.md',
    ],
  },
  {
    id: 'prime-radiant',
    repo: 'ruvector',
    relatedRepos: ['ruvector', 'ruvnet-brain', 'ruflo'],
    test: /\b(?:prime[\s-]*radiant|sheaf[\s-]*laplacian|coherence\s+(?:gating|gate|energy)|(?:stop|prevent|avoid|fix|reduce|eliminate)\s+(?:\w+\s+){0,4}hallucinat\w*|hallucinat(?:e|es|ed|ing|ion|ions))\b/i,
    title: 'Prime-Radiant & Cognitum Gate — Anti-Hallucination & Source Grounding',
    diagramTarget: 'Prime-Radiant Gate',
    packageOrRepo: 'Rust: crates/prime-radiant · crates/cognitum-gate-kernel · MCP: ruvnet-brain',
    starterCommand: 'cargo add prime-radiant',
    eli15: 'Stopping AI hallucinations takes two locks together: RuvNet Brain forces your assistant to check real indexed files before speaking, while Prime-Radiant and Cognitum Gate compute sheaf-Laplacian consistency across retrieved facts and issue Permit, Defer, or Deny verdicts before an AI acts on contradictions.',
    builder: 'Pair RuvNet Brain grounding (`kb/forge-ask-all.mjs`, `kb/verify-citation.mjs`) with `crates/prime-radiant`, `crates/cognitum-gate-kernel`, and `crates/ruvector-memory-admission` to reject ungrounded claims and contradictory context.',
    technical: 'Computes sheaf-Laplacian coherence energy (`crates/prime-radiant/GROUND_TRUTH.md`), anytime-valid Permit/Defer/Deny receipts (`crates/cognitum-gate-kernel/GROUND_TRUTH.md`), and citation-verified source retrieval (`ruvnet-brain/kb/forge-ask-all.mjs`, `kb/verify-citation.mjs`).',
    verifiedCitations: [
      { repo: 'ruvector', path: 'crates/prime-radiant/GROUND_TRUTH.md', role: 'Verified sheaf-Laplacian coherence engine catching contradictory context' },
      { repo: 'ruvector', path: 'crates/cognitum-gate-kernel/GROUND_TRUTH.md', role: 'Anytime-valid Cognitum Gate kernel issuing Permit / Defer / Deny verdicts' },
      { repo: 'ruvnet-brain', path: 'kb/forge-ask-all.mjs', role: 'RuvNet Brain source-grounded retrieval, reranking, and ground-truth citation checks' },
      { repo: 'ruvnet-brain', path: 'kb/verify-citation.mjs', role: 'Citation verifier rejecting ungrounded or unverified file paths' },
    ],
    citationHints: [
      'crates/prime-radiant/GROUND_TRUTH.md',
      'crates/prime-radiant/README.md',
      'crates/cognitum-gate-kernel/GROUND_TRUTH.md',
    ],
  },
  {
    id: 'acorn',
    repo: 'ruvector',
    relatedRepos: ['ruvector'],
    test: /\b(?:acorn|ruvector-acorn|filtered\s+hnsw|post-filter(?:ing)?\s+recall)\b/i,
    title: 'ACORN — Predicate-Aware Filtered HNSW Without Recall Collapse',
    diagramTarget: 'RuVector ACORN',
    packageOrRepo: 'Rust: crates/ruvector-acorn · WASM: @ruvector/acorn-wasm',
    starterCommand: 'cargo add ruvector-acorn',
    eli15: 'Regular vector databases often search top-k first and apply metadata filters afterward — so when a filter like tenant = acme matches only 1% of rows, the top results get wiped out and you get zero hits back. ACORN checks your metadata predicates right inside every HNSW graph hop so selective filters stay fast and complete.',
    builder: 'Use crates/ruvector-acorn or @ruvector/acorn-wasm whenever queries combine vector similarity with selective tenant, status, or date metadata filters.',
    technical: 'Predicate-aware filtered HNSW graph traversal in crates/ruvector-acorn/src/lib.rs avoiding empty result sets under 1% selectivity where post-filtering collapses (README.md Known Boundaries #3).',
    citationHints: [
      'crates/ruvector-acorn/GROUND_TRUTH.md',
      'crates/ruvector-acorn/src/lib.rs',
      'crates/ruvector-hybrid/GROUND_TRUTH.md',
    ],
  },
  {
    id: 'diskann',
    repo: 'ruvector',
    relatedRepos: ['ruvector'],
    test: /\b(?:diskann|vamana|beyond\s+ram\s+on\s+ssd|ssd-backed\s+vector)\b/i,
    title: 'DiskANN — SSD-Backed Vamana Vector Search Beyond RAM Limits',
    diagramTarget: 'RuVector DiskANN',
    packageOrRepo: 'Rust: crates/ruvector-diskann · repo: ruvnet/RuVector',
    starterCommand: 'cargo add ruvector-diskann',
    eli15: 'Keeping giant 10M+ embedding HNSW graphs entirely in RAM gets expensive or causes out-of-memory crashes. DiskANN keeps compact compressed routing hints in memory while reading full precision vectors cleanly from NVMe SSD so large collections run on modest hardware.',
    builder: 'Use crates/ruvector-diskann when collection sizes exceed laptop/server RAM budgets and you want Vamana graph search backed by SSD reads.',
    technical: 'Vamana SSD-backed ANN graph index in crates/ruvector-diskann paired with compressed in-RAM navigation vectors and batched SSD I/O.',
    citationHints: [
      'crates/ruvector-diskann/GROUND_TRUTH.md',
      'crates/ruvector-diskann/README.md',
      'crates/ruvector-diskann/src/lib.rs',
    ],
  },
  {
    id: 'hyperbolic',
    repo: 'ruvector',
    relatedRepos: ['ruvector'],
    test: /\b(?:hyperbolic|poincare|poincaré|lorentz\s+manifold|ruvector-hyperbolic)\b/i,
    title: 'Hyperbolic / Poincaré Embeddings — Tree & Hierarchy Vector Search',
    diagramTarget: 'Hyperbolic HNSW',
    packageOrRepo: 'Rust: crates/ruvector-hyperbolic-hnsw',
    starterCommand: 'cargo add ruvector-hyperbolic-hnsw',
    eli15: 'Flat Euclidean cosine space crowds out deep branching trees like code call graphs, org charts, and folder taxonomies because branches double exponentially. Hyperbolic geometry curves space smoothly like a coral reef, preserving parent-child distances cleanly so deep hierarchies stay separated.',
    builder: 'Use crates/ruvector-hyperbolic-hnsw when embedding taxonomies, file trees, AST call graphs, or hierarchical knowledge ontologies.',
    technical: 'Poincare-ball hyperbolic HNSW shard distance and exponential/logarithmic map operations in crates/ruvector-hyperbolic-hnsw.',
    citationHints: [
      'crates/ruvector-hyperbolic-hnsw/README.md',
      'crates/ruvector-hyperbolic-hnsw/GROUND_TRUTH.md',
      'crates/ruvector-hyperbolic-hnsw/src/lib.rs',
    ],
  },
  {
    id: 'gnn',
    repo: 'ruvector',
    relatedRepos: ['ruvector', 'agentdb'],
    test: /\b(?:gnn|graph\s+neural\s+networks?|ruvector-gnn|cypher\s+(?:graph|queries)|sparql\s+(?:graph|queries)|ruvector-graph)\b/i,
    title: 'RuVector GNN & Property Graph Engine (Cypher / SPARQL + Message Passing)',
    diagramTarget: 'RuVector GNN / Graph',
    packageOrRepo: 'Rust: crates/ruvector-gnn · crates/ruvector-graph · npm: @ruvector/graph-node',
    starterCommand: 'npm i @ruvector/graph-node',
    eli15: 'Plain vector search compares chunks one by one; graphs connect how entities, APIs, and teams depend on each other across multiple hops. RuVector pairs a Neo4j-style Cypher and SPARQL property-graph engine with GNN message-passing layers so agents can follow real dependency chains and refine search rankings from graph structure.',
    builder: 'Use crates/ruvector-graph (@ruvector/graph-node / rvlite in WASM) for Cypher/SPARQL multi-hop queries and crates/ruvector-gnn when refining query scores via graph message passing.',
    technical: 'crates/ruvector-graph provides hypergraphs and Cypher/SPARQL execution; crates/ruvector-gnn adds multi-layer graph message passing and topological reranking (invoke explicitly; not auto-enabled inside VectorDB::search).',
    citationHints: [
      'crates/ruvector-graph/README.md',
      'crates/ruvector-gnn/README.md',
      'crates/ruvector-graph/GROUND_TRUTH.md',
    ],
  },
  {
    id: 'hnsw',
    repo: 'ruvector',
    relatedRepos: ['ruvector'],
    test: /\b(?:hnsw|hierarchical\s+navigable\s+small\s+world|hnsw\s+index(?:ing)?)\b/i,
    title: 'HNSW Indexing — Sub-Millisecond Approximate Nearest-Neighbor Vector Search',
    diagramTarget: 'RuVector HNSW',
    packageOrRepo: 'Rust: crates/ruvector-core (src/index/hnsw.rs) · npm: @ruvector/rvf · ruvector',
    starterCommand: 'npm i ruvector',
    eli15: 'Checking one new question against 1,000,000 stored embeddings one-by-one is slow. HNSW builds a multi-layer express highway map over your vectors — jumping quickly from coarse neighborhoods down to the exact closest matches in under a millisecond right on your laptop.',
    builder: 'HNSW is the default index inside RuVector VectorDB and .rvf containers (crates/ruvector-core/src/index/hnsw.rs); add crates/ruvector-hnsw-repair if heavy deletions degrade links over time.',
    technical: 'SimSIMD-accelerated HNSW index (AVX2/AVX-512/NEON) inside crates/ruvector-core/src/index/hnsw.rs and progressive Layer-A HNSW routing inside crates/rvf.',
    citationHints: [
      'crates/ruvector-core/src/index/hnsw.rs',
      'crates/ruvector-core/README.md',
      'crates/ruvector-hnsw-repair/GROUND_TRUTH.md',
    ],
  },
  {
    id: 'bounded-rag-maxsim-matryoshka',
    repo: 'ruvector',
    relatedRepos: ['ruvector'],
    test: /\b(?:bounded[\s-]+rag|maxsim|colbert|matryoshka|conformal\s+prediction)\b/i,
    title: 'Bounded RAG, MaxSim, Matryoshka & Conformal Confidence Sets',
    diagramTarget: 'RuVector RAG Precision',
    packageOrRepo: 'Rust: crates/ruvector-bounded-rag · crates/ruvector-maxsim · crates/ruvector-matryoshka',
    starterCommand: 'cargo add ruvector-bounded-rag',
    eli15: 'Stuffing twenty repetitive chunks into an LLM prompt wastes tokens and causes missed facts. RuVector ships specialized crates to keep RAG sharp: Bounded RAG stays inside tight token budgets, MaxSim matches fine token phrases like ColBERT, Matryoshka scans short prefixes first before zooming in, and Conformal Prediction abstains mathematically when no match clears confidence.',
    builder: 'Choose the specific crate needed (crates/ruvector-bounded-rag, crates/ruvector-maxsim, crates/ruvector-matryoshka, or crates/ruvector-agent-memory) and evaluate recall on your target workload.',
    technical: 'Standalone Rust precision/ranking crates in crates/ (not active automatically inside default VectorDB::search); pair with MMR diversity selection for non-redundant top-k windows.',
    citationHints: [
      'crates/ruvector-bounded-rag/README.md',
      'crates/ruvector-maxsim/GROUND_TRUTH.md',
      'crates/ruvector-matryoshka/README.md',
    ],
  },
  {
    id: 'qudag',
    repo: 'qudag',
    relatedRepos: ['qudag', 'ruflo'],
    test: /\b(?:qudag|ml-kem|ml-dsa|quantum[-\s]+resistant\s+(?:dag|messaging|routing))\b/i,
    title: 'QuDAG — Post-Quantum Encrypted DAG Messaging & Anonymous Multi-Hop Routing',
    diagramTarget: 'QuDAG Mesh',
    packageOrRepo: 'repo: ruvnet/QuDAG · modules: core/crypto · core/dag',
    starterCommand: 'gh repo clone ruvnet/QuDAG',
    eli15: 'QuDAG is an encrypted communication fabric designed to keep agent-to-agent and peer-to-peer messages secret even against future quantum computers that can crack RSA. It combines quantum-resistant cryptography (ML-KEM and ML-DSA) with anonymous multi-hop routing and DAG consensus.',
    builder: 'Inspect QuDAG core/crypto (ML-KEM / ML-DSA) and core/dag when building decentralized or post-quantum agent meshes; note the v2 engineering branch marks itself preview status rather than production-qualified.',
    technical: 'NIST PQC primitives (core/crypto/docs/ML-KEM.md, ML_DSA_IMPLEMENTATION.md), QUIC transport, multi-hop onion routing, and DAG finality tracked in core/dag/MODULE_STATUS.md.',
    citationHints: [
      'README.md',
      'core/crypto/README.md',
      'core/crypto/docs/ML_DSA_IMPLEMENTATION.md',
      'core/dag/MODULE_STATUS.md',
    ],
  },
  {
    id: 'safla',
    repo: 'safla',
    relatedRepos: ['safla', 'ruflo'],
    test: /\bsafla\b|self[-\s]+aware\s+feedback\s+loop\b/i,
    title: 'SAFLA — Self-Aware Feedback Loop Algorithm for Autonomous Monitoring',
    diagramTarget: 'SAFLA Loop',
    packageOrRepo: 'repo: ruvnet/SAFLA · docs/AGENT_CAPABILITIES.md',
    starterCommand: 'gh repo clone ruvnet/SAFLA',
    eli15: 'SAFLA gives an AI system a self-monitoring feedback loop instead of blindly running one step after another. Across operational, meta-cognitive, and adaptation layers, it watches its own performance, spots errors or unusual drift early, and adjusts strategy automatically.',
    builder: 'Use SAFLA architecture patterns when designing agents with divergence/novelty detection, meta-cognitive telemetry, and automated error-recovery policies.',
    technical: 'Multi-layer feedback loop documented in README.md and docs/AGENT_CAPABILITIES.md combining persistent memory, performance divergence checks, and controlled strategy updates.',
    citationHints: [
      'README.md',
      'docs/AGENT_CAPABILITIES.md',
      'CLAUDE.md',
    ],
  },
  {
    id: 'sparc',
    repo: 'sparc',
    relatedRepos: ['sparc', 'ruflo', 'ruv-dev'],
    test: /\bsparc\b|(?:specification|pseudocode).{0,40}(?:architecture|refinement).{0,40}completion\b/i,
    title: 'SPARC — Evidence-Gated 5-Phase AI Engineering Workflow',
    diagramTarget: 'SPARC 5 Gates',
    packageOrRepo: 'repo: ruvnet/sparc · cli: create-sparc / sparc',
    starterCommand: 'npx create-sparc init',
    eli15: 'SPARC stops AI coding assistants from jumping straight into messy code on a vague prompt. It breaks software work into five clear checkpoints — Specification, Pseudocode, Architecture, Refinement, and Completion — with human or automated quality checks between every phase.',
    builder: 'Use SPARC on multi-file features and system changes to align architecture, edge cases, and tests before writing final implementation code.',
    technical: 'Executable TypeScript state machine & CLI/MCP transports in sparc (src/cli.ts, src/domain.ts, docs/User_Guide.md, docs/EVIDENCE_ATTESTATION.md), also packaged in plugins/ruflo-sparc and ruv-dev.',
    citationHints: [
      'README.md',
      'docs/User_Guide.md',
      'src/cli.ts',
      'src/domain.ts',
    ],
  },
  {
    id: 'agenticow',
    repo: 'agenticow',
    relatedRepos: ['agenticow', 'ruvector', 'ruflo'],
    test: /\bagenticow\b|copy[-\s]+on[-\s]+write\s+(?:vector|memory|branch)/i,
    title: 'AgenticOW — Copy-on-Write Memory Branching & Instant Rollback',
    diagramTarget: 'AgenticOW Forks',
    packageOrRepo: 'repo: ruvnet/agenticow · Ruflo tools: agenticow_*',
    starterCommand: 'gh repo clone ruvnet/agenticow',
    eli15: 'AgenticOW works like git branches or save-games for AI memory. Before an agent reads risky untrusted pages or tests an experiment, it forks memory in under a millisecond using almost zero extra storage so you can inspect the diff or roll back completely.',
    builder: 'Fork per-tenant or per-experiment vector memory branches (~0.5ms, ~162 bytes/branch) to sandbox untrusted ingests or run surgical GDPR branch deletion.',
    technical: 'Constant-time copy-on-write vector branching (COW_MAP + membership deltas) surfaced in agenticow and ruflo agenticow_branch/checkpoint/diff/promote/rollback MCP tools.',
    citationHints: [
      'README.md',
      'src/index.js',
    ],
  },
  {
    id: 'rulake',
    repo: 'rulake',
    relatedRepos: ['rulake', 'ruvector'],
    test: /\brulake\b|read[-\s]+through\s+vector\s+cache\b/i,
    title: 'RuLake — Sub-Millisecond Witness-Anchored Read-Through Vector Cache',
    diagramTarget: 'RuLake Cache',
    packageOrRepo: 'repo: ruvnet/RuLake · crate: crates/ruvector-rulake',
    starterCommand: 'gh repo clone ruvnet/RuLake',
    eli15: 'RuLake sits like speed-dial in front of your vector search engine. When users or agents ask the same questions thousands of times an hour, RuLake returns hot answers in under a millisecond using compact RaBitQ caching with freshness guarantees and proof receipts.',
    builder: 'Place RuLake in front of RuVector or external stores when repeated vector queries dominate latency, tuning Fresh, Eventual, or Frozen freshness modes.',
    technical: 'Combines RaBitQ 1-bit cache keys, witness-anchored bundles, and BackendAdapter warehouse federation across Fresh/Eventual/Frozen consistency modes.',
    citationHints: [
      'README.md',
      'crates/ruvector-rulake/GROUND_TRUTH.md',
    ],
  },
  {
    id: 'agentic-qe',
    repo: 'agentic-qe',
    relatedRepos: ['agentic-qe', 'ruflo'],
    test: /\bagentic[-\s]*qe\b|risk[-\s]*based\s+quality\s+engineering\b|o\(log\s*n\)\s+coverage/i,
    title: 'Agentic QE — Risk-Based Quality Engineering & Defect Prediction Fleet',
    diagramTarget: 'Agentic QE Fleet',
    packageOrRepo: 'npm: agentic-qe · CLI: aqe · repo: ruvnet/agentic-qe',
    starterCommand: 'npm i -g agentic-qe && aqe health',
    eli15: 'Agentic QE is a smart quality-engineering crew that scans your repository, spots the riskiest untested code paths first, predicts defect hotspots, and runs focused BDD/contract/unit checks so bugs get caught before shipping without bogging down CI.',
    builder: 'Use aqe / agentic-qe MCP tools (fleet_init, coverage_analyze_sublinear, defect_predict, requirements_validate) when testing large or high-risk codebases.',
    technical: 'Provides O(log n) sublinear coverage-gap detection, defect prediction from churn/complexity signals, and hierarchical QE agent fleets.',
    citationHints: [
      'README.md',
      'docs/agentic-qe-intro.md',
      'src/domains/test-generation/generators/README.md',
      'src/coordination/consensus/README.md',
    ],
  },
  {
    id: 'ruview',
    repo: 'ruview',
    relatedRepos: ['ruview'],
    test: /\bruview\b|wifi\s+csi\s+(?:sensing|presence)/i,
    title: 'RuView — Camera-Free WiFi CSI Presence, Breath & Fall Sensing',
    diagramTarget: 'RuView WiFi CSI',
    packageOrRepo: 'repo: ruvnet/ruview · ESP32 CSI + Rust DSP',
    starterCommand: 'gh repo clone ruvnet/ruview',
    eli15: 'RuView turns everyday WiFi Channel State Information (CSI) reflections into privacy-first presence, posture, breathing, and fall monitoring — requiring zero cameras and running locally on affordable ESP32 and edge hardware.',
    builder: 'Inspect ruvnet/ruview for signal preprocessing, Fresnel phase analysis, and edge telemetry crates when building privacy-preserving physical sensing.',
    technical: 'Extracts amplitude/phase CSI subcarriers in Rust to classify occupancy, micro-motion, and falls without optical hardware.',
    citationHints: [
      'README.md',
      'docs/adr/ADR-012-esp32-csi-sensor-mesh.md',
      'docs/adr/ADR-020-rust-ruvector-ai-model-migration.md',
    ],
  },
  {
    id: 'cognitum',
    repo: 'cognitum-public-docs',
    preferredRepos: ['cognitum-public-docs', 'cognitum-support', 'cognitum-cogs', 'cognitum-claude-plugin'],
    relatedRepos: [
      'cognitum-public-docs',
      'cognitum-support',
      'cognitum-cogs',
      'cognitum-claude-plugin',
      'cognitum-learn',
      'cognitum-learn-site',
      'cognitum-meta-llm-docs',
      'cognitum-meta-proxy-dist',
      'cognitum-one-sensor-primer',
      'cognitum-ruos',
    ],
    test: /\bcognitum\b(?![-\s/]+(?:ruos|gate|cogs|learn|meta|support|claude-plugin))/i,
    title: 'Cognitum — Edge AI Seed Appliance & 10-Library Ecosystem',
    diagramTarget: 'Cognitum Seed',
    packageOrRepo: 'MCP: https://cognitum.one/mcpSse · npm: @cognitum/sdk · repo: cognitum-one',
    starterCommand: 'claude mcp add cognitum https://cognitum.one/mcpSse',
    eli15: 'Cognitum is rUv’s edge AI platform built around the Cognitum Seed — a compact ARM appliance that runs local AI inference, HNSW vector search, sensor fusion, and sandboxed WASM apps ("cogs") offline while optionally syncing through pi.ruv.io. Your Brain indexes 10 public Cognitum libraries covering platform docs, Seed support, 105+ Rust cogs, Claude plugin, cognitum-learn, MetaHarness MaaS docs, sensor primer, and ruOS.',
    builder: 'Use https://cognitum.one/mcpSse (or @cognitum/sdk / cognitum-mcp) alongside the 10 indexed Cognitum stores on disk (`cognitum-public-docs`, `cognitum-support`, `cognitum-cogs`, `cognitum-claude-plugin`, `cognitum-learn`, `cognitum-learn-site`, `cognitum-meta-llm-docs`, `cognitum-meta-proxy-dist`, `cognitum-one-sensor-primer`, `cognitum-ruos`).',
    technical: 'Seed ARM SoC with Ed25519 device identity, local HNSW + WASM runtime, signed OTA (`cognitum-support`), 105+ Rust cog crates (`cognitum-cogs`), `cognitum-learn` Rust KB CLI, and public MCP/REST APIs (`cognitum-public-docs`).',
    verifiedCitations: [
      { repo: 'cognitum-public-docs', path: 'guide/overview.md', role: 'Cognitum Platform Overview — Seed appliance, WASM runtime, Ed25519 identity & pi.ruv.io' },
      { repo: 'cognitum-public-docs', path: 'guide/quickstart.md', role: 'MCP server (https://cognitum.one/mcpSse) and Node/Python/Rust SDKs' },
      { repo: 'cognitum-support', path: 'README.md', role: 'Public Seed firmware images, upgrade-seed.sh, and getting-started docs' },
      { repo: 'cognitum-cogs', path: 'README.md', role: 'Rust cog ecosystem — 105+ self-contained apps for Cognitum Seed' },
    ],
    citationHints: [
      'guide/overview.md',
      'guide/quickstart.md',
      'api/mcp-tools.md',
    ],
  },
  {
    id: 'rupro',
    repo: 'ruflo',
    relatedRepos: ['ruflo', 'ruvnet-brain', 'cognitum-public-docs', 'metaharness', 'ruvector'],
    test: /\brupro\b|\bcognitum\s+rupro\b|\bswap\s+(?:coding\s+)?agents\s+mid[- ]?build\b/i,
    title: 'Cognitum ruPro — Native Multi-Agent Worktree Cockpit & Setup Guide',
    diagramTarget: 'ruPro Desktop',
    packageOrRepo: 'https://cognitum.one/rupro · macOS / Windows / Linux / iOS TestFlight',
    starterCommand: 'rupro repo add --path ~/Code/<your-repo>',
    eli15: 'ruPro is Cognitum’s native desktop and mobile cockpit built around one simple superpower: swap coding agents mid-build and lose nothing. Every workspace is an isolated Git worktree, so Claude Code, Codex, Copilot, and 45+ other CLIs run side-by-side on your existing subscriptions — if you hit a Claude limit, you click "Hand Off to Another Agent" and continue in Codex on the exact same branch with read-only context preserved. RuvNet Brain works alongside ruPro as your free offline guide and librarian.',
    builder: '1) Download ruPro at https://dmg.cognitum.one (macOS, Windows, Linux; $49/mo or $470.40/yr) and sign in via Cognitum OAuth. 2) Register your local Git repos (`rupro repo add --path ~/Code/<repo>` or Projects & consoles). 3) Pick your default CLI (Claude, Codex, Copilot, or 41+ more) and optionally pair your iPhone over Tailscale (`Configure ruPro -> Phone access`, port 8789). 4) Use 5-tab Create Automation (starts paused by default) for scheduled `/goal` loops and keep Secure Web Access / MCP (`127.0.0.1:8788`) off until explicitly needed.',
    technical: 'Rust + Node `orcad` daemon (`~48 MB` RAM) managing isolated Git worktrees (`orca/setup-runner.sh` + `RUPRO_SETUP_READY` receipts), cross-provider read-only session handoffs, 5-tab Loop Engineering (Templates, MetaLLM builder, Loop controls, Eval & evidence with Darwin lineage review, Configure), built-in RuVector & `ruv-fann` Neural Workbench, `ruOS` Console (`42` host tools), and off-by-default localhost Secure Web Access + authenticated MCP (`127.0.0.1:8788`).',
    verifiedCitations: [
      { repo: 'ruflo', path: 'README.md', role: 'Official ruPro workspace overview, interactive demo links, and Ruflo meta-harness integration' },
      { repo: 'cognitum-public-docs', path: 'guide/overview.md', role: 'Cognitum platform overview and sovereign edge architecture' },
    ],
    citationHints: ['README.md', 'guide/overview.md'],
  },
  { ...RUVNET_ARCHITECTURE_GUIDE, test: RUVNET_ARCH_CLI_COMPARE_RE },
  {
    id: 'ruvnet-brain',
    repo: 'ruvnet-brain',
    relatedRepos: ['ruvnet-brain', 'ruflo', 'agentdb', 'metaharness', 'ruvector'],
    test: RUVNET_BRAIN_ONLY_RE,
    title: 'RuvNet Brain — Source-Grounded Guide & Librarian for Your CLI',
    diagramTarget: 'RuvNet Brain MCP',
    packageOrRepo: 'npm: ruvnet-brain · MCP: search_ruvnet · 214 local RVF stores',
    starterCommand: 'npx ruvnet-brain --doctor',
    eli15: 'You KEEP Claude Code, Codex, or Antigravity — RuvNet Brain does not replace them. It plugs in underneath via MCP and hooks as your source-grounded guide and librarian across 214 libraries, helping your editor discover and verify RuVector, AgentDB, MetaHarness, and Ruflo without guessing.',
    builder: 'Keep your preferred coding CLI (Claude Code, OpenAI Codex, Antigravity) and add RuvNet Brain underneath for 214-store RVF grounding (`kb/forge-ask-all.mjs`), `/rnbc` Mission Control, and write-path citation checks.',
    technical: 'Stable Spine MCP server (`plugin/mcp/server.mjs`) shared across hosts, indexing 214 RVF stores (`kb/forge-ask-all.mjs`), fast card lane (`kb/card-lane.mjs`), and write-path grounding gates (`plugin/scripts/decision-gate.mjs`).',
    verifiedCitations: [
      { repo: 'ruvnet-brain', path: 'README.md', role: 'Companion guide and librarian for Claude Code, Codex, and Antigravity over 214 RVF stores' },
      { repo: 'ruvnet-brain', path: 'kb/forge-ask-all.mjs', role: 'Cross-repo RVF retrieval, cross-encoder reranking, and ground-truth citation checks' },
      { repo: 'ruvnet-brain', path: 'plugin/mcp/server.mjs', role: 'Stable Spine MCP server (search_ruvnet) shared across coding CLIs' },
      { repo: 'ruvnet-brain', path: 'scripts/route-cheap.mjs', role: 'MetaHarness-aligned cheap-tier routing and savings ledger' },
    ],
    citationHints: [
      'README.md',
      'kb/forge-ask-all.mjs',
      'plugin/mcp/server.mjs',
      'scripts/route-cheap.mjs',
    ],
  },
]);

const DEFAULT_CLI_SPECS = Object.freeze([
  { id: 'claude', name: 'Claude Code', command: 'claude' },
  { id: 'codex', name: 'OpenAI Codex', command: 'codex' },
  { id: 'agy', name: 'Antigravity CLI', command: 'agy' },
  { id: 'ollama', name: 'Ollama Local', command: 'ollama' },
]);

const VERSION_CACHE = new Map();
const META_CITATION_CACHE = new Map();
const KEYCHAIN_CLAUDE_CACHE = new Map();
const CARDS_CACHE = new Map();
const AVAILABLE_CACHE = new Map();
const NOVICE_CARDS_CACHE = new Map();

function loadNoviceCardsCached({ kbDir, repoRoot }) {
  const candidates = [
    kbDir ? path.join(kbDir, 'novice-translator.passages.jsonl') : null,
    repoRoot ? path.join(repoRoot, 'kb', 'novice-translator.passages.jsonl') : null,
  ].filter(Boolean);
  for (const file of candidates) {
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    const cacheKey = `${file}:${stat.mtimeMs}:${stat.size}`;
    const cached = NOVICE_CARDS_CACHE.get(file);
    if (cached && cached.cacheKey === cacheKey) return cached.cards;
    const cards = [];
    try {
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        const s = line.trim();
        if (!s) continue;
        const rec = JSON.parse(s);
        if (!rec?.repo || !rec?.text) continue;
        cards.push({
          ...rec,
          tokenSet: new Set(contentTokens([
            rec.title,
            ...(rec.intents || []),
            ...(rec.keywords || []),
            rec.text.slice(0, 600),
          ].join(' '))),
        });
      }
    } catch {
      continue;
    }
    NOVICE_CARDS_CACHE.set(file, { cacheKey, cards });
    return cards;
  }
  return [];
}

function matchConceptGuide(question, availableList = []) {
  const q = String(question || '').trim();
  if (!q) return null;
  const avail = new Set((availableList || []).map((r) => String(r).toLowerCase()));
  for (const entry of CONCEPT_GUIDE_BOOK) {
    if (!entry.test.test(q)) continue;
    const preferred = Array.isArray(entry.preferredRepos) ? entry.preferredRepos : [entry.repo];
    const resolvedRepo = preferred.find((r) => avail.has(r.toLowerCase())) || entry.repo;
    return { ...entry, repo: resolvedRepo };
  }
  return null;
}

const VALID_SINGLE_ECOSYSTEM_TOKENS = new Set([
  'cognitum', 'ruflo', 'ruvector', 'agentdb', 'metaharness', 'qudag', 'safla',
  'sparc', 'rulake', 'agenticow', 'ruview', 'ruvnet', 'sona', 'rabitq', 'rvf',
  'hnsw', 'aimds', 'aidefence', 'rvm', 'ruvix', 'sublinear', 'midstream', 'synthlang',
  'rupixel', 'autogenous', 'musica', 'rvdna', 'rvqr', 'rvface', 'rvcsi', 'rufield',
  'hallucination',
]);

export function extractNoviceStarterCommand(card, matchedRepo) {
  if (!card) return REPO_GUIDE_BOOK[matchedRepo]?.starterCommand || null;
  const narrativeRaw = String(card.text || '').split(/^##\s+Structured Target Map/m)[0];
  const whereMatch = narrativeRaw.match(/^##\s+Where to Look[^\n]*\n([\s\S]*?)(?=\n## |$)/m)?.[1] || '';
  const searchZones = [card.concreteSolution, whereMatch, narrativeRaw].filter(Boolean);
  const SHELL_CMD_RE = /^(?:npm\s+(?:i|install|run|exec)\s+[^\s/][^`\n]*|npx\s+[^\s/][^`\n]*|cargo\s+(?:add|run|build|test)\s+[^\s/][^`\n]*|ruflo\s+[a-z][\w-]*(?:\s+[^`\n]*)?|agentdb\s+[a-z][\w-]*(?:\s+[^`\n]*)?|aqe\s+[a-z][\w-]*(?:\s+[^`\n]*)?|claude\s+mcp\s+add\s+[^`\n]*|gh\s+repo\s+clone\s+[^`\n]*|pip\s+install\s+[^`\n]*)$/i;
  for (const zone of searchZones) {
    const trimmed = String(zone).trim();
    if (SHELL_CMD_RE.test(trimmed) && !/\bstore\/search\b/i.test(trimmed)) {
      return trimmed;
    }
    for (const m of trimmed.matchAll(/`([^`\n]{4,140})`/g)) {
      const cand = m[1].trim();
      if (SHELL_CMD_RE.test(cand) && !/\bstore\/search\b/i.test(cand)) {
        return cand;
      }
    }
  }

  let keyUnits = Array.isArray(card.keyUnits) ? [...card.keyUnits] : [];
  const jsonBlock = String(card.text || '').match(/```json\s*([\s\S]*?)```/i)?.[1];
  if (jsonBlock) {
    try {
      const parsed = JSON.parse(jsonBlock);
      if (Array.isArray(parsed?.keyUnits)) keyUnits = [...new Set([...keyUnits, ...parsed.keyUnits])];
    } catch { /* ignore malformed JSON */ }
  }
  const combinedText = `${card.title || ''}\n${whereMatch}\n${keyUnits.join(' ')}`;
  if (/\b(?:model-router|enhanced-model-router|hooks_codemod|hooks_route|ruflo-cost-tracker)\b/i.test(combinedText)) {
    return 'ruflo hooks route --task "Route task to lowest-cost model tier"';
  }
  if (/\b(?:agentdb|agenticdb|@claude-flow\/memory|memory-bridge|\.swarm\/memory\.db)\b/i.test(combinedText)) {
    return 'ruflo memory store --key "arch-note" --value "Use AgentDB across sessions" --namespace project';
  }
  if (/\bprime-radiant\b/i.test(combinedText)) {
    return 'cargo add prime-radiant';
  }
  for (const u of keyUnits) {
    const crateMatch = /^crates\/([a-z0-9_-]+)$/i.exec(String(u).trim());
    if (crateMatch) return `cargo add ${crateMatch[1]}`;
    if (/^@[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(String(u).trim())) return `npm i ${String(u).trim()}`;
  }
  const guideRepoKey = matchedRepo === 'metaharness' ? 'agent-harness-generator' : matchedRepo;
  return REPO_GUIDE_BOOK[guideRepoKey]?.starterCommand || `search_ruvnet: "How do I use ${matchedRepo}?"`;
}

export function matchNoviceCardForQuestion(question, availableList = [], { kbDir, repoRoot } = {}) {
  const cards = loadNoviceCardsCached({ kbDir, repoRoot });
  if (!cards.length) return null;
  const qTokens = contentTokens(question);
  if (!qTokens.length) return null;
  const avail = new Set((availableList || []).map((r) => String(r).toLowerCase()));
  const isSingleToken = qTokens.length === 1;
  const singleTok = qTokens[0];
  if (isSingleToken && !VALID_SINGLE_ECOSYSTEM_TOKENS.has(singleTok) && !avail.has(singleTok)) {
    return null;
  }
  const isSkepticalOrComparison = /\b(?:why|better\s+than|worse\s+than|instead\s+of|vs\.?|versus|compare|comparison|save\s+money|worth\s+(?:it|adding)|why\s+bother|why\s+not\s+just|can'?t\s+i\s+just|difference\s+between)\b/i.test(String(question || ''));
  let best = null;
  for (const card of cards) {
    if (avail.size && !avail.has(card.repo.toLowerCase())) continue;
    if (isSkepticalOrComparison && card.category === 'capability') continue;
    let overlap = 0;
    for (const t of qTokens) if (card.tokenSet.has(t)) overlap++;
    const coverage = overlap / qTokens.length;
    if (isSingleToken) {
      if (overlap < 1) continue;
      const inRepo = card.repo.toLowerCase().includes(singleTok);
      const inTitle = String(card.title || '').toLowerCase().includes(singleTok);
      const inKeywords = (card.keywords || []).some((k) => String(k).toLowerCase().includes(singleTok));
      if (!inRepo && !inTitle && !inKeywords) continue;
    } else if (overlap < 2 || coverage < 0.4) {
      continue;
    }
    const titleLower = String(card.title || '').toLowerCase();
    const intentsLower = (card.intents || []).join(' ').toLowerCase();
    let titleHits = 0;
    let intentHits = 0;
    for (const t of qTokens) {
      if (titleLower.includes(t)) titleHits++;
      if (intentsLower.includes(t)) intentHits++;
    }
    const isCurated = card.category && card.category !== 'capability';
    const isSkepticalMatch = isSkepticalOrComparison && (card.category === 'skeptical_value' || card.category === 'comparison');
    const singleRepoBoost = (isSingleToken && card.repo.toLowerCase() === singleTok) ? 0.5 : 0;
    const singleOverviewBoost = (isSingleToken && new RegExp(`^what\\s+is\\s+${singleTok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(titleLower)) ? 0.3 : 0;
    const score = overlap
      + (isCurated ? 0.5 : 0)
      + (isSkepticalMatch ? 0.3 : 0)
      + singleRepoBoost
      + singleOverviewBoost
      + coverage
      + (titleHits * 0.1)
      + (intentHits * 0.03);
    if (!best || score > best.score) {
      best = { card, overlap, coverage, score };
    }
  }
  return best;
}

function resolveBinDefault(cmd, { home = os.homedir(), npmPrefix = null } = {}) {
  const suffixes = process.platform === 'win32' ? ['.cmd', '.exe', ''] : [''];
  const dirs = [
    ...String(process.env.PATH || '').split(path.delimiter).filter(Boolean),
    path.join(home, '.local', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.grok', 'bin'),
    ...(npmPrefix ? [path.join(npmPrefix, process.platform === 'win32' ? '' : 'bin')] : []),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  for (const dir of dirs) {
    for (const ext of suffixes) {
      const cand = path.join(dir, `${cmd}${ext}`);
      try {
        if (fs.statSync(cand).isFile()) return cand;
      } catch {
        // continue
      }
    }
  }
  return null;
}

function readPackageJsonNearBin(binPath) {
  if (!binPath) return null;
  try {
    let dir = path.dirname(fs.realpathSync(binPath));
    for (let i = 0; i < 4; i++) {
      for (const name of ['package.json', 'codex-package.json']) {
        const cand = path.join(dir, name);
        const parsed = readJsonSafe(cand);
        if (parsed?.version) return String(parsed.version);
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // fall through
  }
  return null;
}

function readBinVersionFast(binPath, args = ['--version'], { allowSpawn = false } = {}) {
  const near = readPackageJsonNearBin(binPath);
  if (near) return near;
  if (!allowSpawn || !binPath) return null;
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(binPath).mtimeMs;
  } catch {
    return null;
  }
  const cacheKey = `${binPath}:${mtimeMs}:${args.join(' ')}`;
  if (VERSION_CACHE.has(cacheKey)) return VERSION_CACHE.get(cacheKey);
  let version = null;
  try {
    const r = spawnSync(binPath, args, { encoding: 'utf8', timeout: 1200, stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status === 0) {
      const m = String(r.stdout || r.stderr || '').match(/(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9._-]+)?)/);
      if (m) version = m[1];
    }
  } catch {
    version = null;
  }
  VERSION_CACHE.set(cacheKey, version);
  return version;
}

function readMacAppPlistVersion(appPath) {
  const plist = path.join(appPath, 'Contents', 'Info.plist');
  if (!fs.existsSync(plist)) return null;
  const text = readTextSafe(plist);
  const m = text.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
  return m ? m[1].trim() : null;
}

/**
 * Detect signed-in local CLIs without exposing any credentials, tokens, or secret strings.
 */
export function detectLocalClis({
  home = os.homedir(),
  env = process.env,
  resolveBin = (cmd) => resolveBinDefault(cmd, { home }),
  spawnSyncFn = spawnSync,
} = {}) {
  const realHome = os.homedir();
  const useSystemKeychain = path.resolve(home) === path.resolve(realHome);

  return DEFAULT_CLI_SPECS.map((spec) => {
    const binPath = resolveBin(spec.command);
    const installed = Boolean(binPath);
    let signedIn = false;
    let statusNote = installed ? 'Binary detected' : 'Not installed on PATH';

    if (spec.id === 'claude') {
      const hasCredFile = fs.existsSync(path.join(home, '.claude', '.credentials.json'));
      let hasKeychain = false;
      if (!hasCredFile && useSystemKeychain && process.platform === 'darwin') {
        const cacheKey = `${home}:${spawnSyncFn === spawnSync ? 'default' : 'custom'}`;
        const cached = KEYCHAIN_CLAUDE_CACHE.get(cacheKey);
        if (cached && Date.now() - cached.at < 60_000 && spawnSyncFn === spawnSync) {
          hasKeychain = cached.ok;
        } else {
          try {
            const r = spawnSyncFn('security', ['find-generic-password', '-s', 'Claude Code-credentials'], {
              encoding: 'utf8',
              timeout: 800,
              stdio: ['ignore', 'ignore', 'ignore'],
            });
            hasKeychain = r.status === 0;
          } catch {
            hasKeychain = false;
          }
          if (spawnSyncFn === spawnSync) KEYCHAIN_CLAUDE_CACHE.set(cacheKey, { ok: hasKeychain, at: Date.now() });
        }
      }
      signedIn = Boolean(installed && (hasCredFile || hasKeychain || env.ANTHROPIC_API_KEY));
      statusNote = !installed
        ? 'Claude CLI not found'
        : signedIn
          ? 'Signed in locally · $0 extra API cost'
          : 'Installed, sign-in not detected';
    } else if (spec.id === 'codex') {
      const auth = readJsonSafe(path.join(home, '.codex', 'auth.json'));
      const hasAuth = Boolean(auth && (auth.auth_mode === 'chatgpt' || auth.tokens?.access_token || auth.OPENAI_API_KEY));
      signedIn = Boolean(installed && (hasAuth || env.OPENAI_API_KEY));
      statusNote = !installed
        ? 'Codex CLI not found'
        : signedIn
          ? 'Signed in locally · $0 extra API cost'
          : 'Installed, auth not detected';
    } else if (spec.id === 'agy') {
      const hasGeminiAuth = fs.existsSync(path.join(home, '.gemini', 'oauth_creds.json'))
        || fs.existsSync(path.join(home, '.gemini', 'antigravity-cli'))
        || fs.existsSync(path.join(home, '.gemini', 'antigravity'));
      signedIn = Boolean(installed && (hasGeminiAuth || env.GEMINI_API_KEY));
      statusNote = !installed
        ? 'Antigravity CLI not found'
        : signedIn
          ? 'Ready locally · $0 extra API cost'
          : 'Installed, session state not detected';
    } else if (spec.id === 'ollama') {
      const hasModels = fs.existsSync(path.join(home, '.ollama', 'models'));
      signedIn = Boolean(installed && hasModels);
      statusNote = !installed
        ? 'Ollama not found'
        : signedIn
          ? 'Local models available · $0 offline'
          : 'Installed, no local models directory yet';
    }

    return {
      id: spec.id,
      name: spec.name,
      command: spec.command,
      installed,
      signedIn,
      readyForTier2: installed && signedIn,
      costLabel: '$0 (local CLI)',
      statusNote,
    };
  });
}

function loadWhatsNewData({ cacheRoot, repoRoot }) {
  const candidates = [
    cacheRoot ? path.join(cacheRoot, 'whats-new.json') : null,
    path.join(repoRoot, 'data', 'whats-new.json'),
  ].filter(Boolean);
  for (const file of candidates) {
    const parsed = readJsonSafe(file);
    if (parsed && (Array.isArray(parsed.newSolutions) || Array.isArray(parsed.buriedGems))) {
      return { data: parsed, sourcePath: file };
    }
  }
  return {
    data: { schemaVersion: 1, updatedAt: null, sourceBasis: 'unavailable', newSolutions: [], buriedGems: [] },
    sourcePath: null,
  };
}

export function gatherWhatsNew({ cacheRoot, repoRoot, kbDir } = {}) {
  const { data, sourcePath } = loadWhatsNewData({ cacheRoot, repoRoot });
  let installedStores = new Set();
  try {
    if (kbDir && fs.existsSync(kbDir)) {
      installedStores = new Set(
        fs.readdirSync(kbDir)
          .filter((f) => f.endsWith('.big.rvf'))
          .map((f) => f.slice(0, -'.big.rvf'.length).toLowerCase()),
      );
    }
  } catch {
    installedStores = new Set();
  }
  const enrich = (item) => {
    const storeKey = String(item.store || item.id || '').toLowerCase();
    return {
      ...item,
      installedLocally: installedStores.has(storeKey),
    };
  };
  const newSolutions = (Array.isArray(data.newSolutions) ? data.newSolutions : []).map(enrich);
  const buriedGems = (Array.isArray(data.buriedGems) ? data.buriedGems : []).map(enrich);
  return {
    ok: true,
    updatedAt: data.updatedAt || null,
    sourceBasis: data.sourceBasis || '',
    sourceFile: sourcePath ? path.basename(sourcePath) : null,
    newSolutions,
    buriedGems,
    totalCount: newSolutions.length + buriedGems.length,
  };
}

/**
 * Build a crisp, self-contained inline SVG architecture flow diagram with interactive tooltip attributes.
 */
export function buildAskDiagramSvg({
  matchedRepo,
  matchConfidence,
  eli15 = true,
  tier = 1,
  cliName = null,
  citationsCount = 0,
  diagramTarget = null,
} = {}) {
  const abstain = matchConfidence === 'honest-abstain';
  const targetTitle = abstain
    ? 'Outside RuvNet'
    : (diagramTarget || REPO_GUIDE_BOOK[matchedRepo]?.diagramTarget || (matchedRepo ? `${matchedRepo}` : 'RuvNet Stack'));
  const targetSub = abstain
    ? 'Honest abstain · zero guesses'
    : (tier === 2 ? `Tailored: ${cliName || 'local CLI'}` : 'Grounded recipe & cmd');

  const nodes = [
    {
      id: 'user',
      step: 'STEP 1',
      label: 'You Ask',
      sub: eli15 ? 'Plain English input' : 'Intent / API query',
      tip: 'You type an everyday question — no memorized repo names, flags, or CLI trivia needed.',
      tech: 'Input normalized via POST /api/ask-brain (localhost token + Origin CSRF guard).',
      iconPath: 'M12 12a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6.5 7a6.5 6.5 0 0 1 13 0',
      x: 18,
      tone: 'cyan',
      stroke: '#5ad6ff',
      fill: '#0e1c2f',
      accent: '#5ad6ff',
    },
    {
      id: 'host',
      step: 'STEP 2',
      label: 'AI Editor',
      sub: 'Claude · Codex · AGY',
      tip: 'Your coding assistant talks to RuvNet Brain over local or hosted MCP without editing project files behind your back.',
      tech: 'Bridges Claude Code, Codex, Antigravity, Grok, VS Code, Cursor & Windsurf via read-only MCP.',
      iconPath: 'M4 6h16v12H4zM8 10l2.5 2L8 14M13 14h3',
      x: 222,
      tone: 'amber',
      stroke: '#f0a830',
      fill: '#1e170b',
      accent: '#f0a830',
    },
    {
      id: 'brain',
      step: 'STEP 3',
      label: 'RuvNet Brain',
      sub: tier === 2 ? 'Tier 2 · Local CLI' : 'Tier 1 · Instant $0',
      tip: tier === 2
        ? 'Sends grounded source passages to your already signed-in local CLI so you pay $0 extra API cost.'
        : 'Searches capability cards, primers, and repo notes right on your machine in under 100ms for $0.',
      tech: tier === 2
        ? 'Async spawn (shell:false, 20s TTL) with grounded evidence injected into local CLI.'
        : `Deterministic kb/card-lane.mjs + whats-new + local .meta.json index (${citationsCount} grounded citation(s)).`,
      iconPath: 'M12 4v16M8.5 6.5c-3 1.5-3 5 0 6.5s3 4.5 0 6.5M15.5 6.5c3 1.5 3 5 0 6.5s-3 4.5 0 6.5',
      x: 426,
      tone: 'green',
      stroke: '#5fd38a',
      fill: '#0c1e16',
      accent: '#5fd38a',
    },
    {
      id: 'target',
      step: 'STEP 4',
      label: truncateText(targetTitle, 15),
      sub: truncateText(targetSub, 21),
      tip: abstain
        ? 'When a question falls outside RuvNet’s repos, Brain stops and says so honestly instead of making up answers.'
        : `Exact verified tool guidance, starter command, and grounded evidence for ${matchedRepo || 'your task'}.`,
      tech: abstain
        ? 'Deterministic abstention threshold prevented unsupported hallucinated package recommendations.'
        : `Matched component: ${matchedRepo || 'ruvnet-brain'} · ${citationsCount} traceable source pointer(s).`,
      iconPath: abstain
        ? 'M12 3 3.5 18.5h17L12 3Zm0 6v4.5M12 16.5h.01'
        : 'M12 3 4 7.5 12 12l8-4.5L12 3Zm-8 9 8 4.5 8-4.5M4 16.5 12 21l8-4.5',
      x: 630,
      tone: abstain ? 'red' : 'cyan',
      stroke: abstain ? '#ff8a7e' : '#5ad6ff',
      fill: abstain ? '#251215' : '#0f1d30',
      accent: abstain ? '#ff8a7e' : '#5ad6ff',
    },
  ];

  // Layout: four 172px cards with 32px signal rails between them on an 820x176 canvas. Every shape
  // carries BOTH a presentation attribute (so the SVG is self-contained and reads correctly with no
  // stylesheet) and a class (so console/style.css can re-theme it for Dark Obsidian / Warm Paper).
  const CARD_W = 172;
  const CARD_Y = 38;
  const CARD_H = 124;
  const RAIL_Y = CARD_Y + CARD_H / 2;

  const rail = (from, to) => {
    const x1 = from.x + CARD_W;
    const x2 = to.x;
    const color = from.accent;
    return `<g class="ask-svg-rail tone-${from.tone}" aria-hidden="true">`
      + `<path class="ask-svg-track" d="M ${x1 + 6} ${RAIL_Y} L ${x2 - 10} ${RAIL_Y}" stroke="${color}" stroke-opacity="0.24" stroke-width="3" stroke-linecap="round" fill="none"/>`
      + `<path class="ask-svg-flow" d="M ${x1 + 6} ${RAIL_Y} L ${x2 - 10} ${RAIL_Y}" stroke="${color}" stroke-width="2.4" stroke-linecap="round" fill="none"/>`
      + `<polygon class="ask-svg-arrowhead" points="${x2 - 11},${RAIL_Y - 5} ${x2 - 2},${RAIL_Y} ${x2 - 11},${RAIL_Y + 5}" fill="${color}"/>`
      + `<circle class="ask-svg-port" cx="${x1 + 4}" cy="${RAIL_Y}" r="2.6" fill="${color}"/>`
      + `<circle class="ask-svg-pulse" cx="${x1 + 6}" cy="${RAIL_Y}" r="3.2" fill="${color}"/>`
      + '</g>';
  };

  const nodeMarkup = nodes.map((n) => `
    <g class="brain-svg-node tone-${n.tone}" tabindex="0" role="button"
       data-node-id="${escapeXml(n.id)}"
       data-node-title="${escapeXml(n.step)} · ${escapeXml(n.label)}"
       data-node-sub="${escapeXml(n.sub)}"
       data-node-tip="${escapeXml(n.tip)}"
       data-node-tech="${escapeXml(n.tech)}">
      <title>${escapeXml(n.step)} · ${escapeXml(n.label)}: ${escapeXml(n.tip)}</title>
      <rect class="ask-node-box" x="${n.x}" y="${CARD_Y}" width="${CARD_W}" height="${CARD_H}" rx="14" fill="${n.fill}" stroke="${n.stroke}" stroke-width="1.7"/>
      <rect class="ask-node-icon-plate" x="${n.x + 14}" y="48" width="24" height="24" rx="7" fill="rgba(255,255,255,0.06)" stroke="${n.accent}" stroke-opacity="0.48" stroke-width="1"/>
      <g class="ask-node-icon" transform="translate(${n.x + 17}, 51) scale(0.75)" fill="none" stroke="${n.accent}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="${escapeXml(n.iconPath)}"/>
      </g>
      <text class="ask-node-step" x="${n.x + 46}" y="64" fill="${n.accent}" font-family="ui-monospace,Menlo,monospace" font-size="11" font-weight="700" letter-spacing="0.5">${escapeXml(n.step)}</text>
      <text class="ask-node-title" x="${n.x + 14}" y="97" fill="#f5f2ea" font-family="system-ui,-apple-system,sans-serif" font-size="15.5" font-weight="700">${escapeXml(n.label)}</text>
      <text class="ask-node-sub" x="${n.x + 14}" y="119" fill="#d0cebf" font-family="system-ui,-apple-system,sans-serif" font-size="12.5">${escapeXml(n.sub)}</text>
      <text class="ask-node-hint" x="${n.x + 14}" y="151" fill="${n.accent}" font-family="ui-monospace,Menlo,monospace" font-size="10.5" font-weight="600">ⓘ Inspect step ↗</text>
    </g>
  `).join('');

  const statusTone = abstain ? 'red' : 'green';
  const statusLabel = abstain ? 'HONEST ABSTAIN' : (tier === 2 ? 'TIER 2 · LOCAL CLI · $0' : 'TIER 1 · INSTANT · $0');
  const svg = [
    '<svg class="ask-arch-svg" viewBox="0 0 820 176" role="img" aria-label="Interactive RuvNet Brain architecture diagram">',
    '<rect class="ask-svg-bg" x="0.5" y="0.5" width="819" height="175" rx="14" fill="#0a0e15" stroke="#243044" stroke-width="1"/>',
    '<text class="ask-svg-kicker" x="18" y="24" fill="#9aa2b3" font-family="ui-monospace,Menlo,monospace" font-size="10.5" letter-spacing="0.9">HOW THE PIECES CONNECT · HOVER OR CLICK ANY STEP</text>',
    `<text class="ask-svg-status tone-${statusTone}" x="802" y="24" text-anchor="end" fill="${abstain ? '#ff8a7e' : '#5fd38a'}" font-family="ui-monospace,Menlo,monospace" font-size="10.5" font-weight="700">${statusLabel}</text>`,
    rail(nodes[0], nodes[1]),
    rail(nodes[1], nodes[2]),
    rail(nodes[2], nodes[3]),
    nodeMarkup,
    '</svg>',
  ].join('');

  return {
    svg,
    nodes: nodes.map(({ id, step, label, sub, tip, tech }) => ({
      id,
      title: `${step} · ${label}`,
      sub,
      tip,
      tech,
    })),
  };
}

function resolveCardsDir({ kbDir, repoRoot }) {
  if (kbDir && fs.existsSync(path.join(kbDir, 'capability-cards.md'))) return kbDir;
  return path.join(repoRoot, 'kb');
}

function buildMetaCitation(repo, entryPath, kind, title, preview, chunk) {
  return {
    kind: kind === 'source' ? 'code' : (kind === 'adr' ? 'adr' : 'doc'),
    repo,
    path: `${repo}/${entryPath}`,
    title: title || path.basename(entryPath),
    snippet: truncateText(stripMarkdownForProse(stripExcerptNoise(preview)), 200),
    excerpt: cleanExcerpt(preview),
    passage: parsePassage(chunk),
  };
}

function extractMetaEntryAtOffset(buf, pos, repo) {
  const start = Math.max(0, pos - 40);
  const end = Math.min(buf.length, pos + 2048);
  const chunk = buf.subarray(start, end).toString('utf8');
  const m = chunk.match(/\{"path":"([^"]+)","kind":"([^"]+)","title":"((?:\\.|[^"\\]){0,240})"(?:,"chunk":"(\d+)\/(\d+)")?[^}]*?"preview":"((?:\\.|[^"\\]){1,1000})"/);
  if (!m) return null;
  let preview = m[6];
  let title = m[3];
  try { preview = JSON.parse(`"${m[6]}"`); } catch { preview = m[6].replace(/\\n/g, ' ').replace(/\\"/g, '"'); }
  try { title = JSON.parse(`"${m[3]}"`); } catch { /* keep raw */ }
  return buildMetaCitation(repo, m[1], m[2], title, preview, m[4] && m[5] ? `${m[4]}/${m[5]}` : null);
}

function extractMatchingMetaCitations(metaPath, repo, hints = []) {
  let stat;
  try {
    stat = fs.statSync(metaPath);
  } catch {
    return [];
  }
  const normalizedHints = (hints || []).map((h) => String(h || '').trim()).filter(Boolean);
  const cacheKey = `${metaPath}:${stat.mtimeMs}:${normalizedHints.join('|')}`;
  if (META_CITATION_CACHE.has(cacheKey)) return META_CITATION_CACHE.get(cacheKey);

  const found = [];
  const seen = new Set();
  const push = (c) => {
    if (!c?.path || seen.has(c.path)) return;
    seen.add(c.path);
    found.push(c);
  };

  try {
    if (stat.size <= 2 * 1024 * 1024) {
      const meta = readJsonSafe(metaPath);
      if (meta?.entries && typeof meta.entries === 'object') {
        const entries = Object.values(meta.entries).filter((e) => e?.path && e?.preview);
        for (const hint of normalizedHints) {
          for (const e of entries) {
            if (e.path === hint || e.path.startsWith(hint)) {
              push(buildMetaCitation(repo, e.path, e.kind, e.title, e.preview, e.chunk));
              if (found.length >= 3) break;
            }
          }
          if (found.length >= 3) break;
        }
        if (!found.length) {
          const fallback = entries.find((e) => e.kind === 'source') || entries[0];
          if (fallback) {
            push(buildMetaCitation(repo, fallback.path, fallback.kind, fallback.title, fallback.preview, fallback.chunk));
          }
        }
      }
    } else if (normalizedHints.length) {
      const buf = fs.readFileSync(metaPath);
      for (const hint of normalizedHints) {
        const needle = Buffer.from(`"path":"${hint}`, 'utf8');
        let searchFrom = 0;
        let matchesForHint = 0;
        while (found.length < 3 && matchesForHint < 2) {
          const pos = buf.indexOf(needle, searchFrom);
          if (pos < 0) break;
          const entry = extractMetaEntryAtOffset(buf, pos, repo);
          if (entry) {
            push(entry);
            matchesForHint++;
          }
          searchFrom = pos + needle.length;
        }
        if (found.length >= 3) break;
      }
    }

    if (!found.length) {
      const fd = fs.openSync(metaPath, 'r');
      let headBuf;
      try {
        const readSize = Math.min(stat.size, 512 * 1024);
        headBuf = Buffer.allocUnsafe(readSize);
        const bytesRead = fs.readSync(fd, headBuf, 0, readSize, 0);
        headBuf = headBuf.subarray(0, bytesRead);
      } finally {
        fs.closeSync(fd);
      }
      const idx = headBuf.indexOf('"entries":{');
      if (idx >= 0) {
        const slice = headBuf.subarray(idx + '"entries":{'.length, idx + '"entries":{'.length + 128 * 1024).toString('utf8');
        const chunkRe = /\{"path":"([^"]+)","kind":"([^"]+)","title":"([^"]*)"[^}]*?"preview":"((?:\\.|[^"\\]){1,600})"/g;
        let fallback = null;
        for (const m of slice.matchAll(chunkRe)) {
          const rawPreview = m[4].replace(/\\n/g, ' ').replace(/\\"/g, '"');
          const cand = {
            kind: m[2] === 'source' ? 'code' : 'doc',
            repo,
            path: `${repo}/${m[1]}`,
            title: m[3] || path.basename(m[1]),
            snippet: truncateText(stripMarkdownForProse(stripExcerptNoise(rawPreview)), 200),
          };
          if (m[2] === 'source') { push(cand); break; }
          if (!fallback) fallback = cand;
        }
        if (!found.length && fallback) push(fallback);
      }
    }
  } catch {
    // ignore corrupt/unreadable meta.json
  }
  META_CITATION_CACHE.set(cacheKey, found);
  return found;
}

function collectPrimerAndMetaCitations({ repo, kbDir, repoRoot, cardsMap, citationHints = [] }) {
  const citations = [];
  if (!repo) return citations;
  const seenPaths = new Set();
  const addCite = (c) => {
    if (!c?.path || seenPaths.has(c.path)) return;
    seenPaths.add(c.path);
    citations.push(c);
  };

  if (kbDir && citationHints.length) {
    for (const mc of extractMatchingMetaCitations(path.join(kbDir, `${repo}.meta.json`), repo, citationHints)) {
      addCite(mc);
    }
  }

  const cardText = cardsMap?.get(repo.toLowerCase());
  if (cardText) {
    addCite({
      kind: 'card',
      repo,
      path: `${repo}/CARD/${repo}-card`,
      title: `${repo} capability card`,
      snippet: truncateText(stripMarkdownForProse(cardText), 210),
    });
  }

  const primerCandidates = [
    kbDir ? path.join(kbDir, `${repo}-primer.md`) : null,
    path.join(repoRoot, 'kb', `${repo}-primer.md`),
  ].filter(Boolean);
  for (const pFile of primerCandidates) {
    if (!fs.existsSync(pFile)) continue;
    const raw = readTextSafe(pFile);
    const lines = raw.split('\n').filter((l) => l.trim() && !l.startsWith('#') && !l.startsWith('<!--'));
    if (lines.length) {
      addCite({
        kind: 'primer',
        repo,
        path: `kb/${repo}-primer.md`,
        title: `${repo} architecture primer`,
        snippet: truncateText(stripMarkdownForProse(lines.slice(0, 3).join(' ')), 220),
      });
      break;
    }
  }

  if (kbDir && !citationHints.length) {
    for (const mc of extractMatchingMetaCitations(path.join(kbDir, `${repo}.meta.json`), repo, [])) {
      addCite(mc);
    }
  }

  return citations.slice(0, 4);
}

function spawnCaptureAsync(binPath, args, { timeoutMs = 2500 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(binPath, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let settled = false;
    const done = (out) => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      resolve(out);
    };
    const t = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      done('');
    }, timeoutMs);
    child.stdout.on('data', (c) => { if (stdout.length < 32 * 1024) stdout += String(c); });
    child.on('error', () => done(''));
    child.on('close', (code) => done(code === 0 ? stdout : ''));
  });
}

function runLocalCliDefault({ cliId, binPath, prompt, cwd, timeoutMs = 20_000 }) {
  return (async () => {
    let args;
    if (cliId === 'claude') {
      args = ['-p', prompt, '--output-format', 'text'];
    } else if (cliId === 'codex') {
      args = ['exec', '--sandbox', 'read-only', prompt];
    } else if (cliId === 'agy') {
      args = ['-p', prompt, '--output-format', 'text', '--sandbox'];
    } else if (cliId === 'ollama') {
      const listOut = await spawnCaptureAsync(binPath, ['list'], { timeoutMs: 2500 });
      const lines = String(listOut || '').split('\n').slice(1).map((l) => l.trim()).filter(Boolean);
      const model = lines
        .map((l) => l.split(/\s+/)[0])
        .find((m) => m && !/embed/i.test(m))
        || null;
      if (!model) {
        return { ok: false, error: 'No non-embedding local Ollama model found.' };
      }
      args = ['run', model, prompt];
    } else {
      return { ok: false, error: `Unsupported CLI: ${cliId}` };
    }

    return await new Promise((resolve) => {
      const child = spawn(binPath, args, {
        cwd,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: process.env,
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const maxBytes = 128 * 1024;

      const done = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      const timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 1500);
        done({ ok: false, timedOut: true, error: `Local ${cliId} timed out after ${Math.round(timeoutMs / 1000)}s.` });
      }, timeoutMs);

      child.stdout.on('data', (chunk) => {
        if (stdout.length < maxBytes) stdout += String(chunk);
      });
      child.stderr.on('data', (chunk) => {
        if (stderr.length < maxBytes) stderr += String(chunk);
      });
      child.on('error', (err) => done({ ok: false, error: err?.message || 'spawn failed' }));
      child.on('close', (code) => {
        const cleanOut = stdout.trim();
        if (code === 0 && cleanOut) {
          done({ ok: true, text: cleanOut });
        } else {
          done({
            ok: false,
            error: stderr.trim().split('\n').slice(-2).join(' ') || `Local ${cliId} exited with code ${code ?? 'unknown'}`,
          });
        }
      });
    });
  })();
}

function matchWhatsNewItem(query, whatsNew) {
  const q = String(query || '').toLowerCase();
  const items = [...(whatsNew.newSolutions || []), ...(whatsNew.buriedGems || [])];
  for (const item of items) {
    const id = String(item.id || '').toLowerCase();
    const name = String(item.name || '').toLowerCase();
    if (q.includes(id) || (name && q.includes(name))) return item;
    // Match scoped npm package or parenthetical alias e.g. `@ruvector/typesafe` or `Project Anatole`
    const nameAliases = name
      .split(/[()]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 4);
    if (nameAliases.some((alias) => q.includes(alias))) return item;
    const cmdTokens = String(item.installOrExplore || '')
      .toLowerCase()
      .split(/\s+/)
      .filter((tok) => tok.startsWith('@') || (tok.includes('-') && tok.length >= 8));
    if (cmdTokens.some((tok) => q.includes(tok))) return item;
    if (id.includes('-')) {
      const stripped = id.replace(/^(ruvector-|ruflo-)/, '').replace(/-core$/, '');
      if (stripped.length >= 6 && q.includes(stripped)) return item;
    }
  }
  return null;
}

function loadCardsCached(cardsDir) {
  const cardsFile = path.join(cardsDir, 'capability-cards.md');
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(cardsFile).mtimeMs; } catch { mtimeMs = 0; }
  const cached = CARDS_CACHE.get(cardsDir);
  if (cached && cached.mtimeMs === mtimeMs) return cached;
  const cards = loadCards(cardsDir) || [];
  const cardsMap = new Map(cards.map((c) => [c.repo.toLowerCase(), c.body]));
  const entry = { mtimeMs, cards, cardsMap };
  CARDS_CACHE.set(cardsDir, entry);
  return entry;
}

function getAvailableSetCached(kbDir, cards) {
  const baseNames = cards.map((c) => c.repo);
  if (!kbDir) return baseNames;
  const cached = AVAILABLE_CACHE.get(kbDir);
  if (cached && Date.now() - cached.at < 30_000) return cached.repos;
  const set = new Set(baseNames);
  try {
    if (fs.existsSync(kbDir)) {
      for (const f of fs.readdirSync(kbDir)) {
        if (f.endsWith('.big.rvf')) set.add(f.slice(0, -'.big.rvf'.length));
      }
    }
  } catch {
    // ignore unreadable kbDir
  }
  const repos = [...set];
  AVAILABLE_CACHE.set(kbDir, { at: Date.now(), repos });
  return repos;
}

// ── Citation provenance (Round 2 #26) ───────────────────────────────────────────────────────────
// The knowledge index stores passages, not line numbers, so a citation can never honestly claim
// "L41–58". What it CAN prove is: which file, which indexed passage of that file, the exact text
// that passage starts with, the upstream commit the library was built from, and when it was built.
// Every field below is read from the installed index; a field that cannot be read is left null and
// the console says "file-level citation" rather than inventing precision.
const KB_PROVENANCE_CACHE = new Map();

function parsePassage(chunk) {
  const m = /^(\d+)\/(\d+)$/.exec(String(chunk || ''));
  if (!m) return null;
  const n = Number(m[1]);
  const total = Number(m[2]);
  return (n >= 1 && total >= n) ? { n, total } : null;
}

/**
 * Strip indexer prefixes, shebangs, module doc-comment wrappers, and raw YAML frontmatter
 * headers so citation quotes read as clean prose.
 */
function stripExcerptNoise(raw) {
  let t = String(raw || '').trim();
  if (!t) return '';
  t = t
    .replace(/^\s*#!\/usr\/bin\/env(?:\s+-[A-Za-z0-9=]+)*\s+\S+\s*/i, '')
    .replace(/^\s*#!\/\S+(?:\s+-[A-Za-z0-9=]+)*\s*/i, '')
    .replace(/^\s*Module\s+\S+\s+[—–-]+\s+doc comment:\s*(?:!\/usr\/bin\/env(?:\s+-[A-Za-z0-9=]+)*\s+\S+\s*)?/i, '')
    .replace(/^\s*Source\s+\S+\s+\(full body\):\s*/i, '')
    .trim();
  if (/^\s*(?:---\s+)?(?:id|title|status|date)\s*:\s*\S+[\s\S]*\bstatus\s*:\s*\S+/i.test(t)
    || /^\s*---\s+(?:id|title|status|date)\s*:/i.test(t)) {
    const closed = t.match(/^(?:\s*---(?:\r?\n|\s+))?[\s\S]*?(?:\r?\n|\s+)---\s*([\s\S]*)$/);
    if (closed) {
      t = closed[1].trim();
    } else {
      return '';
    }
  }
  return t;
}

/** A quotable one-line excerpt, or '' when the indexed text is markup/noise rather than prose. */
function cleanExcerpt(raw) {
  let t = stripExcerptNoise(raw);
  if (!t) return '';
  t = t
    .replace(/<[^>]{0,400}>/g, ' ')
    .replace(/(?:^|\s)>\s+/g, ' ')
    .replace(/\(\s*https?:\/\/[^\s)]+\s*\)/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  t = stripMarkdownForProse(t)
    .replace(/^\s*Source\s+\S+\s+\(full body\):\s*/i, '')   // indexer's own prefix, not the file's text
    .replace(/(?<=^|\s)\/\/[\/!]?(?=\s|$)/g, ' ')            // Rust/JS comment markers
    .replace(/(^|\s)#{1,6}\s+/g, '$1')                      // inline markdown headings
    .replace(/\s+/g, ' ')
    .replace(/[\s\[\(\-–—:*]+$/, '')
    .trim();
  if (t.length < 40) return '';
  if (/[<>]|="/.test(t)) return '';
  const letters = (t.match(/[A-Za-z]/g) || []).length;
  if (letters / t.length < 0.6) return '';
  return truncateText(t, 160);
}

function loadKbProvenance(kbDir) {
  if (!kbDir) return null;
  const genPath = path.join(kbDir, 'RVF-GENERATIONS.json');
  const covPath = path.join(kbDir, 'COVERAGE.json');
  const mt = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
  const key = `${mt(genPath)}:${mt(covPath)}`;
  const cached = KB_PROVENANCE_CACHE.get(kbDir);
  if (cached && cached.key === key) return cached.value;
  const stores = new Map();
  const gen = readJsonSafe(genPath);
  if (gen?.stores && typeof gen.stores === 'object') {
    for (const [name, rec] of Object.entries(gen.stores)) {
      if (!rec || typeof rec !== 'object') continue;
      stores.set(String(name).toLowerCase(), {
        store: name,
        commit: /^[0-9a-f]{7,40}$/i.test(String(rec.sourceCommit || '')) ? String(rec.sourceCommit) : null,
        indexedAt: Number.isFinite(Date.parse(rec.builtUtc || '')) ? rec.builtUtc : null,
        url: null,
      });
    }
  }
  const cov = readJsonSafe(covPath);
  if (Array.isArray(cov?.rows)) {
    for (const row of cov.rows) {
      const name = String(row?.artifact?.store || '').toLowerCase();
      const url = String(row?.url || '');
      if (!name || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(url)) continue;
      const rec = stores.get(name) || { store: row.artifact.store, commit: null, indexedAt: null, url: null };
      rec.url = url;
      if (!rec.commit && /^[0-9a-f]{7,40}$/i.test(String(row.artifact.sourceCommit || ''))) rec.commit = String(row.artifact.sourceCommit);
      if (!rec.indexedAt && Number.isFinite(Date.parse(row.artifact.ingestedAt || ''))) rec.indexedAt = row.artifact.ingestedAt;
      stores.set(name, rec);
    }
  }
  const value = { stores };
  KB_PROVENANCE_CACHE.set(kbDir, { key, value });
  return value;
}

const REAL_FILE_KINDS = new Set(['source', 'code', 'doc', 'adr']);
const BEST_PASSAGE_CACHE = new Map();
const BOILERPLATE_WARNING_RE = /\b(?:dns\s+rebinding|loopback\s+server\s+is\s+still\s+unauthenticated|unauthenticated:\s*any\s+process\s+on\s+the\s+machine|critical\s+(?:warning|limitation):\s*placeholder\s+embeddings)\b/i;

/**
 * Among the indexed passages of ONE file, the one that shares the most terms with the question.
 * The index stores passages ("chunk n of total") with a short preview of each — never line numbers —
 * so what comes back is the passage's position and its own text. Null when that exact file is not in
 * the installed index.
 */
export function bestPassageForFile(metaPath, repo, rel, terms = [], { skipSecurityBoilerplate = false } = {}) {
  let stat;
  try { stat = fs.statSync(metaPath); } catch { return null; }
  const wanted = [...new Set((terms || []).map((t) => String(t).toLowerCase()).filter((t) => t.length >= 3))].slice(0, 24);
  const cacheKey = `${metaPath}:${stat.mtimeMs}:${rel}:${skipSecurityBoilerplate ? 1 : 0}:${wanted.join('|')}`;
  if (BEST_PASSAGE_CACHE.has(cacheKey)) return BEST_PASSAGE_CACHE.get(cacheKey);
  let best = null;
  let scanned = 0;
  try {
    const buf = fs.readFileSync(metaPath);
    const needle = Buffer.from(`"path":${JSON.stringify(rel)},`, 'utf8');
    let from = 0;
    while (scanned < 400) {
      const pos = buf.indexOf(needle, from);
      if (pos < 0) break;
      from = pos + needle.length;
      const entry = extractMetaEntryAtOffset(buf, pos, repo);
      if (!entry || entry.path !== `${repo}/${rel}`) continue;
      scanned++;
      const hay = `${entry.title} ${entry.snippet}`.toLowerCase();
      const matched = wanted.filter((t) => hay.includes(t));
      const boilerplate = (skipSecurityBoilerplate && BOILERPLATE_WARNING_RE.test(`${entry.snippet} ${entry.excerpt}`)) ? 1 : 0;
      const cand = { entry, matched, boilerplate, quotable: entry.excerpt ? 1 : 0, n: entry.passage?.n ?? Number.MAX_SAFE_INTEGER };
      if (!best
        || cand.boilerplate < best.boilerplate
        || (cand.boilerplate === best.boilerplate && (
          cand.matched.length > best.matched.length
          || (cand.matched.length === best.matched.length && cand.quotable > best.quotable)
          || (cand.matched.length === best.matched.length && cand.quotable === best.quotable && cand.n < best.n)
        ))) best = cand;
    }
  } catch { best = null; }
  const value = best ? {
    excerpt: tidyPassageQuote(best.entry.excerpt, best.entry.passage),
    passage: best.entry.passage || null,
    matchedTerms: best.matched,
    termCount: wanted.length,
    passagesScanned: scanned,
  } : null;
  if (BEST_PASSAGE_CACHE.size > 256) BEST_PASSAGE_CACHE.clear();
  BEST_PASSAGE_CACHE.set(cacheKey, value);
  return value;
}

/**
 * A passage preview is a fixed-size window, so it can start or stop mid-word. The partial words are
 * dropped and marked with an ellipsis; nothing inside the quote is changed.
 */
function tidyPassageQuote(excerpt, passage) {
  let t = stripExcerptNoise(String(excerpt || '').replace(/`{3}\w*/g, ' ').replace(/\s+/g, ' ').trim());
  if (!t) return '';
  if (passage?.n > 1 && !/^[A-Z0-9“"(\[]/.test(t)) t = `… ${t.replace(/^\S+\s+/, '')}`;
  if (!/[.!?…:)\]”"]$/.test(t)) t = `${t.replace(/\s+\S*$/, '')} …`;
  return t.length >= 30 ? t : '';
}

// A line or a backticked phrase is a COMMAND only when it starts with a real command-line tool.
const CLI_FIRST_WORDS = new Set(['ruflo', 'npx', 'npm', 'pnpm', 'yarn', 'cargo', 'node', 'agentdb', 'aqe', 'git', 'curl', 'pip', 'uvx', 'python', 'claude', 'codex', 'rvf', 'ruvector']);
const isCommandText = (text) => {
  const m = /^([a-z][\w.@-]*)\s+\S/.exec(String(text || ''));
  return Boolean(m && CLI_FIRST_WORDS.has(m[1]));
};

/** "npm: ruflo (global CLI) · repo: ruvnet/ruflo" → [{ label: 'npm', value: 'ruflo (global CLI)' }, …] */
function surfacesOf(packageOrRepo) {
  return String(packageOrRepo || '').split('·').map((part) => {
    const m = /^\s*([^:]{1,24}):\s*(.+?)\s*$/.exec(part);
    return m ? { label: m[1].trim(), value: m[2].trim() } : null;
  }).filter(Boolean).slice(0, 5);
}

/**
 * The code-formatted names a verified explainer actually uses (everything it wrote in backticks),
 * sorted into commands, files/config, packages and API names. Nothing is added that the bank does
 * not contain, and text from an "avoid this" list is never read — an anti-pattern is not a how-to.
 */
function technicalIdentifiers(texts) {
  const out = { commands: [], files: [], packages: [], apis: [] };
  const seen = new Set();
  const add = (bucket, value) => {
    const key = value.toLowerCase();
    if (seen.has(key) || out[bucket].length >= 8) return;
    seen.add(key);
    out[bucket].push(value);
  };
  for (const text of texts) {
    for (const m of String(text || '').matchAll(/`([^`\n]{2,80})`/g)) {
      const tok = m[1].trim();
      if (!tok || /^\w+:\s/.test(tok)) continue;
      if (isCommandText(tok)) add('commands', tok);
      else if (/\s/.test(tok) && /^[a-z]/.test(tok) && !/[()=:]/.test(tok)) continue; // prose in backticks, not a name
      else if (/^[.~<]/.test(tok) || /^(?:crates|src|docs|v\d+)\//.test(tok) || (tok.match(/\//g) || []).length > 1
        || /\.(?:db|jsonl?|toml|rvf|md|mjs|js|ts|rs|ya?ml|lock)$/i.test(tok)) add('files', tok);
      else if (/^@[\w-]+\/[\w.-]+$/.test(tok) || /^(?:ruvnet|ruv)\/[\w.-]+$/i.test(tok)) add('packages', tok);
      else add('apis', tok);
    }
  }
  // A bare tool name ("ruflo", "npx") is already the first word of a command above — not an API name.
  out.apis = out.apis.filter((a) => !CLI_FIRST_WORDS.has(a.toLowerCase()));
  return out;
}

/** Shell lines from a starter block, comments and blanks dropped. */
function commandLinesOf(code) {
  return String(code || '').split('\n').map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('//') && isCommandText(l) && !l.endsWith('\\') && l.length <= 160)
    .slice(0, 6);
}

/**
 * Deep mode's own content for a Gold Answer Bank concept. Builder shows the ONE verified explainer
 * that matched the question; Deep reads across every verified explainer the bank holds for that
 * concept — how it works under the hood, where it plugs in, the commands, files and API names they
 * use, and the step-by-step walkthrough. Every string is the bank's own.
 */
function buildDeepFromBank(ge, { conceptGuide = null, starterCode = null } = {}) {
  const all = GOLD_BANK_INDEX.byConcept.get(ge.conceptId) || [ge];
  const byShape = (key) => all.find((e) => e.shapeKey === key) || null;
  const how = byShape('how-it-works');
  const where = byShape('where-in-arch');
  const steps = byShape('how-step-by-step');
  // Deep opens on the most technical statement the bank holds that Builder is NOT already showing:
  // the curated technical note, else how it works under the hood, else where it plugs in.
  const lede = [conceptGuide?.technical, how?.builder, where?.builder, byShape('good-impl')?.builder]
    .map((t) => String(t || '').trim())
    .find((t) => t && t !== String(ge.builder || '').trim())
    || String(ge.builder || '').trim();
  const seenText = new Set([lede, String(ge.builder || '').trim()]);
  const fresh = (t) => { const v = String(t || '').trim(); if (!v || seenText.has(v)) return null; seenText.add(v); return v; };
  const underTheHood = how ? fresh(how.builder) : null;
  const integration = [fresh(where?.whereInApp || ge.whereInApp), where ? fresh(where.builder) : null].filter(Boolean);
  const idTexts = [];
  for (const e of all) {
    idTexts.push(e.builder, e.whereInApp, ...(Array.isArray(e.goodVsBad?.good) ? e.goodVsBad.good : []), ...(Array.isArray(e.whenToUse) ? e.whenToUse : []));
  }
  const identifiers = technicalIdentifiers([conceptGuide?.technical, conceptGuide?.builder, ...idTexts]);
  const usageCommands = [...new Set(all.flatMap((e) => commandLinesOf(e.starterCode)))].slice(0, 8);
  const walkthrough = steps?.starterCode && steps.starterCode !== starterCode ? steps.starterCode : null;
  return {
    lede,
    surfaces: surfacesOf(conceptGuide?.packageOrRepo || REPO_GUIDE_BOOK[String(ge.conceptId || '').toLowerCase()]?.packageOrRepo),
    underTheHood,
    integration,
    usageCommands,
    identifiers,
    walkthrough,
    basis: `Read across the ${all.length} verified ${all.length === 1 ? 'explainer' : 'explainers'} the answer bank holds for ${ge.conceptName}.`,
  };
}

function enrichCitations(citations, { kbDir, terms = [], questionShape = null } = {}) {
  if (!Array.isArray(citations) || !citations.length) return citations || [];
  const prov = loadKbProvenance(kbDir);
  const skipSecurityBoilerplate = !questionShape || questionShape === 'what_is_it';
  return citations.map((c) => {
    if (!c || typeof c !== 'object') return c;
    const repo = String(c.repo || '');
    const rec = prov?.stores.get(repo.toLowerCase()) || null;
    const realFile = REAL_FILE_KINDS.has(c.kind);
    const rel = realFile && repo && String(c.path || '').startsWith(`${repo}/`)
      ? String(c.path).slice(repo.length + 1)
      : null;
    let excerpt = typeof c.excerpt === 'string' ? c.excerpt : '';
    let passage = c.passage || null;
    let indexed = Boolean(passage || excerpt);
    let match = null;
    // A curated (gold) citation names a file; confirm that exact file is in the installed index and
    // quote the passage of it that best matches the question (and what the source is cited for).
    // No match → no excerpt, no link — never a guess. A passage that is markup rather than prose
    // is not quoted, and then only the passage COUNT is claimed.
    if (realFile && rel && kbDir && !indexed && rec) {
      try {
        const hit = bestPassageForFile(path.join(kbDir, `${rec.store}.meta.json`), repo, rel,
          [...terms, ...contentTokens(String(c.snippet || ''))], { skipSecurityBoilerplate });
        if (hit) {
          indexed = true;
          excerpt = hit.excerpt || '';
          passage = hit.passage
            ? (excerpt ? hit.passage : { n: null, total: hit.passage.total })
            : null;
          match = { terms: hit.matchedTerms.length, of: hit.termCount, passagesScanned: hit.passagesScanned };
        }
      } catch { /* unreadable index → stay file-level with no excerpt */ }
    }
    const url = (indexed && rel && rec?.url && rec?.commit && !/(^|\/)\.\.(\/|$)/.test(rel))
      ? `${rec.url}/blob/${rec.commit}/${rel.split('/').map(encodeURIComponent).join('/')}`
      : null;
    return {
      ...c,
      level: realFile ? 'file' : 'summary',
      excerpt: excerpt || null,
      passage,
      // The index keeps passages, not line numbers, so no line range is ever claimed.
      lines: null,
      match,
      // What this row honestly is: a file confirmed in the installed index (it gets a link to that
      // exact commit), a file the verified explainer names that the index does not hold (no quote,
      // no link), or one of the Brain's own summaries.
      provenance: !realFile ? 'brain-summary' : (indexed ? 'indexed-file' : 'curated-reference'),
      indexedAt: rec?.indexedAt || null,
      commit: rec?.commit ? rec.commit.slice(0, 7) : null,
      url,
    };
  });
}

// ── Concept diagram polish (Round 2 #28) ────────────────────────────────────────────────────────
// The banked diagrams are a single row of boxes whose arrows are ~35px long — too short for their
// labels. This re-lays the row out with a fixed 56px gap, centres each edge label 10px above its
// line, trims the canvas to the content, and swaps ASCII "->" for a real arrow. It only ever moves
// what is already there; on any shape it does not recognise it returns the diagram untouched.
const DIAGRAM_NODE_GAP = 56;
const DIAGRAM_PAD = 24;

const PLAIN_DIAGRAM_COPY = Object.freeze({
  'dynamic-mincut': {
    lede: 'Watches a changing network, finds its weakest link, and decides go, wait or stop',
    nodes: { 'Live Graph Stream': 'Links added or removed', DynamicMinCut: 'Finds the weakest link', WitnessTree: 'Proof of the split', 'Coherence Gate': 'Go, wait or stop' },
  },
  sona: {
    lede: 'Learns from each result: a quick tweak now, a lasting lesson later',
    nodes: { 'Verified Outcome': 'Did it work?', 'Tier-1 MicroLoRA': 'Instant small tweak', 'Tier-2 BaseLoRA': 'Slower, lasting lesson', ReasoningBank: 'Remembers what worked' },
  },
  'ewc-plus-plus': {
    lede: 'Protects what was already learned while new things are learned',
    nodes: { 'Prior Task Weights': 'What it already knows', 'Fisher Importance': 'Which parts matter most', 'Elastic Penalty': 'Resists changing those', 'Safe Update': 'Learns without forgetting' },
  },
  rabitq: {
    lede: 'Shrinks each item to a tiny summary, then double-checks the best matches',
    nodes: { 'Float32 Vector': 'Full-size number list', 'Orthogonal Rotate': 'Reshuffles it evenly', '1-Bit RaBitQ Code': 'Tiny yes/no summary', 'Exact Rescore': 'Double-checks the best' },
  },
  rvf: {
    lede: 'One file holding the data, its lookup map, its branches and an audit log',
    nodes: { INDEX_SEG: 'Fast lookup map', QUANT_SEG: 'Compressed copies', COW_MAP: 'Instant branches', WITNESS_SEG: 'Tamper-evident log' },
  },
  hnsw: {
    lede: 'Like a road map: highways first, then local streets, to the nearest matches',
    nodes: { 'Layer 2 (Express)': 'Big jumps', 'Layer 1 (Regional)': 'Closer in', 'Layer 0 (Local)': 'Street-level search', 'Top-K Hits': 'Closest matches' },
  },
  agentdb: {
    lede: 'Saves what happened, distils what worked, and can explain what it recalls',
    nodes: { 'Session Events': 'What just happened', 'Reflexion Store': 'Remembers each attempt', 'Causal Graph': 'Links cause and effect', WitnessLog: 'Shows why it recalled' },
  },
  metaharness: {
    lede: 'Sends easy work to cheaper models and steps up only when a check fails',
    nodes: { 'Incoming Task': 'How hard is this?', 'Tiered Router': 'Picks the right model', 'Verify & Escalate': 'Checks, steps up if needed', 'Darwin Flywheel': 'Keeps only proven changes' },
  },
  aimds: {
    lede: 'Checks what comes in for tricks and what goes out for leaks',
    nodes: { 'Untrusted Input': 'Text from outside', 'Inbound Gate': 'Checks for trick prompts', 'LLM / Agent Core': 'The AI does the work', 'Outbound Gate': 'Stops leaks going out' },
  },
  ruflo: {
    lede: 'A team captain hands work to specialists, who share one notebook',
    nodes: { 'Queen Coordinator': 'Team captain', 'Specialist Agents': 'Coder, tester, reviewer', 'Lifecycle Hooks': 'Checks before and after', 'AgentDB Ledger': 'Shared notebook' },
  },
  'ruvnet-brain': {
    lede: 'Keep your coding assistant and plug in live libraries, long-term memory, smart routing, and teams',
    nodes: { 'Keep Your CLI': 'Claude · Codex · AGY', '214 RVF Stores': 'Checks real source files', 'AgentDB & Route': 'Remembers & picks models', 'Ruflo Swarms': 'Teams up on big jobs' },
  },
  cognitum: {
    lede: 'A small edge AI box running local apps and connecting into the shared Brain',
    nodes: { 'Cognitum Seed': 'Local AI appliance', '105+ Rust Cogs': 'Small edge apps', 'MCP & SDKs': 'Talks to your editor', 'pi.ruv.io Brain': 'Shares what it learns' },
  },
  'prime-radiant': {
    lede: 'Checks real files first, catches clashes between facts, and blocks guesses before acting',
    nodes: { 'RuvNet Brain': 'Reads real files first', 'Prime-Radiant': 'Spots clashing facts', 'Cognitum Gate': 'Allow, wait, or block', 'Grounded Reply': 'Only verified answers' },
  },
});

// A hand-built diagram says so on its root element (data-rnb-diagram="custom"). It has its own layout,
// copy and animation, so the row re-layout and the plain-English relabelling below never touch it.
const CUSTOM_DIAGRAM_RE = /^\s*<svg\b[^>]*\bdata-rnb-diagram="custom"/;

export function polishConceptDiagram(svg, { simple = false, conceptId = null, conceptName = null } = {}) {
  if (typeof svg !== 'string' || !svg.trim().startsWith('<svg')) return svg;
  if (CUSTOM_DIAGRAM_RE.test(svg)) return svg;
  try {
    const num = '(-?\\d+(?:\\.\\d+)?)';
    const nodeRe = new RegExp(`<g transform="translate\\(${num},${num}\\)">(\\s*<rect width="${num}" height="${num}")`, 'g');
    const lineRe = new RegExp(`<line x1="${num}" y1="${num}" x2="${num}" y2="${num}"([^>]*)/>(\\s*<text x="${num}" y="${num}"([^>]*)>([\\s\\S]*?)</text>)?`, 'g');
    const nodes = [...svg.matchAll(nodeRe)].map((m) => ({ x: Number(m[1]), y: Number(m[2]), w: Number(m[4]), h: Number(m[5]) }));
    const lines = [...svg.matchAll(lineRe)];
    const canvas = svg.match(new RegExp(`viewBox="0 0 ${num} ${num}"`));
    const sorted = nodes.every((n, i) => i === 0 || n.x > nodes[i - 1].x);
    const oneRow = nodes.every((n) => n.y === nodes[0]?.y && n.h === nodes[0]?.h);
    let out = svg;
    if (canvas && nodes.length >= 2 && sorted && oneRow && lines.length === nodes.length - 1
      && lines.every((m) => m[2] === m[4])) {
      const xs = [];
      nodes.forEach((n, i) => { xs.push(i === 0 ? DIAGRAM_PAD : xs[i - 1] + nodes[i - 1].w + DIAGRAM_NODE_GAP); });
      const fmt = (v) => String(Math.round(v * 10) / 10);
      let ni = 0;
      out = out.replace(nodeRe, (_m, _x, y, tail) => `<g transform="translate(${fmt(xs[ni++])},${y})">${tail}`);
      let li = 0;
      out = out.replace(lineRe, (_m, _x1, y1, _x2, y2, lineAttrs, label, _lx, _ly, labelAttrs, labelText) => {
        const i = li++;
        const x1 = xs[i] + nodes[i].w;
        const x2 = xs[i + 1];
        const line = `<line x1="${fmt(x1)}" y1="${y1}" x2="${fmt(x2)}" y2="${y2}"${lineAttrs}/>`;
        if (!label) return line;
        return `${line}\n    <text x="${fmt((x1 + x2) / 2)}" y="${fmt(Number(y1) - 10)}"${labelAttrs}>${labelText}</text>`;
      });
      const last = nodes.length - 1;
      const width = fmt(xs[last] + nodes[last].w + DIAGRAM_PAD);
      const height = fmt(nodes[0].y + nodes[0].h + DIAGRAM_PAD);
      out = out.replace(canvas[0], `viewBox="0 0 ${width} ${height}"`);
      out = out.replace(`<rect width="${canvas[1]}" height="${canvas[2]}"`, `<rect width="${width}" height="${height}"`);
    }
    // Real arrows instead of ASCII "->", inside text nodes only.
    out = out.replace(/(<text\b[^>]*>)([\s\S]*?)(<\/text>)/g, (_m, open, text, close) =>
      `${open}${text.replace(/\s*-(?:>|&gt;)\s*/g, ' → ')}${close}`);
    const plain = simple && conceptId ? PLAIN_DIAGRAM_COPY[conceptId] : null;
    if (plain) {
      const decode = (t) => String(t).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
      out = out.replace(/(<g transform="translate\([^)]*\)">[\s\S]*?<text\b[^>]*>)([\s\S]*?)(<\/text>\s*<text\b[^>]*>)([\s\S]*?)(<\/text>)/g,
        (m, a, title, b, _sub, c) => {
          const sub = plain.nodes[decode(title)];
          return sub ? `${a}${title}${b}${escapeXml(sub)}${c}` : m;
        });
      if (plain.lede) {
        out = out.replace(/(<text x="24" y="49"[^>]*>)([\s\S]*?)(<\/text>)/, (_m, a, _t, c) => `${a}${escapeXml(plain.lede)}${c}`);
      }
      // A plain title too: "How Ruflo works", not "Ruflo — Multi-Agent Swarm Orchestration Platform".
      const plainTitle = plain.title || (conceptName ? `How ${conceptName} works` : null);
      if (plainTitle) {
        out = out.replace(/(<text x="24" y="30"[^>]*>)([\s\S]*?)(<\/text>)/, (_m, a, _t, c) => `${a}${escapeXml(plainTitle)}${c}`);
        out = out.replace(/(<svg\b[^>]*\baria-label=")[^"]*(")/, (_m, a, c) => `${a}${escapeXml(plainTitle)} — a simple picture${c}`);
      }
    }
    return out;
  } catch {
    return svg;
  }
}

// ── "Delve further" for concept answers ─────────────────────────────────────────────────────────
// Every concept in the Gold Answer Bank is answered in eight shapes. An entry may name its own three
// follow-ups; otherwise the next three are the same concept's other shapes, asked in plain English.
// Each one is only offered when the bank really holds that shape, so a chip never leads to a miss.
const FOLLOW_UP_NEXT_SHAPES = Object.freeze({
  'what-is-it': ['how-it-works', 'when-to-use', 'how-step-by-step'],
  'how-it-works': ['why-important', 'good-impl', 'how-step-by-step'],
  'why-important': ['how-it-works', 'when-to-use', 'how-step-by-step'],
  'good-impl': ['good-vs-bad', 'where-in-arch', 'how-step-by-step'],
  'good-vs-bad': ['good-impl', 'when-to-use', 'how-step-by-step'],
  'when-to-use': ['how-it-works', 'where-in-arch', 'how-step-by-step'],
  'where-in-arch': ['how-it-works', 'good-impl', 'how-step-by-step'],
  'how-step-by-step': ['good-impl', 'good-vs-bad', 'where-in-arch'],
});
const FOLLOW_UP_SHAPE_ORDER = Object.freeze([
  'how-it-works', 'when-to-use', 'how-step-by-step', 'why-important', 'good-impl', 'good-vs-bad', 'where-in-arch', 'what-is-it',
]);
const FOLLOW_UP_QUESTION = Object.freeze({
  'what-is-it': (name) => `What is ${name}, in plain English?`,
  'how-it-works': (name) => `How does ${name} actually work under the hood?`,
  'why-important': (name) => `Why does ${name} matter?`,
  'good-impl': (name) => `What does a good implementation of ${name} look like?`,
  'good-vs-bad': (name) => `What is the difference between a good and a bad ${name} setup?`,
  'when-to-use': (name) => `When should I use ${name}, and when should I skip it?`,
  'where-in-arch': (name) => `Where does ${name} fit in my app?`,
  'how-step-by-step': (name) => `How do I set up ${name} step by step?`,
});

export function goldBankFollowUps(entry) {
  if (!entry || typeof entry !== 'object') return [];
  const out = [];
  const add = (q) => {
    const text = typeof q === 'string' ? q.trim() : '';
    if (text && out.length < 3 && !out.includes(text)) out.push(text);
  };
  (Array.isArray(entry.followUps) ? entry.followUps : []).forEach(add);
  const name = String(entry.conceptName || '').trim();
  if (out.length < 3 && name && entry.conceptId) {
    const shapes = [...(FOLLOW_UP_NEXT_SHAPES[entry.shapeKey] || []), ...FOLLOW_UP_SHAPE_ORDER];
    for (const shape of shapes) {
      if (out.length >= 3) break;
      if (shape === entry.shapeKey) continue;
      if (!GOLD_BANK_INDEX.byConceptAndShape.has(`${entry.conceptId}::${shape}`)) continue;
      add(FOLLOW_UP_QUESTION[shape](name));
    }
  }
  return out;
}

/** "npm: ruflo (global CLI) · repo: ruvnet/ruflo" → "npm: ruflo" — the one install surface, as a chip. */
function packageChipOf(packageOrRepo) {
  const first = String(packageOrRepo || '').split('·')[0].replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  return first && first.length <= 48 ? first : null;
}

/**
 * 3-Tier $0-cost Q&A handler for POST /api/ask-brain.
 */
export async function answerAskBrain({
  question = '',
  eli15 = true,
  depth = null,
  mode = 'instant',
  cli = null,
  kbDir,
  cacheRoot,
  repoRoot,
  home = os.homedir(),
  cwd = process.cwd(),
  resolveBin = (cmd) => resolveBinDefault(cmd, { home }),
  runLocalCli = runLocalCliDefault,
} = {}) {
  const startedAt = Date.now();
  const cleanQuestion = String(question || '').trim().slice(0, 600);
  const eli15On = eli15 !== false;
  const resolvedDepth = ['eli15', 'builder', 'technical'].includes(depth)
    ? depth
    : (eli15On ? 'eli15' : 'technical');

  const detectedLocalClis = detectLocalClis({ home, resolveBin });
  if (!cleanQuestion) {
    return {
      ok: false,
      error: 'Ask a question in plain English or pick a starter chip.',
      detectedLocalClis,
    };
  }

  const cardsDir = resolveCardsDir({ kbDir, repoRoot });
  const { cards, cardsMap } = loadCardsCached(cardsDir);
  const availableList = getAvailableSetCached(kbDir, cards);

  const whatsNew = gatherWhatsNew({ cacheRoot, repoRoot, kbDir });
  const isWhatsNewIntent = /\b(what'?s\s+new|latest\s+(from\s+)?ruv|recent\s+(drop|repo|release)|buried\s+gem|hidden\s+gem)\b/i.test(cleanQuestion);
  const exactGem = matchWhatsNewItem(cleanQuestion, whatsNew);

  let matchedRepo = null;
  let matchedRepos = [];
  let matchConfidence = 'honest-abstain';
  let title = '';
  let eli15Summary = '';
  let builderSummary = '';
  let builderAnswer = null;
  let technicalSummary = '';
  let starterCommand = null;
  let citations = [];
  let questionShape = null;
  let goodVsBad = null;
  let whenToUse = null;
  let whenToSkip = null;
  let whereInApp = null;
  let starterCode = null;
  let verifiedCitations = null;
  let svgDiagram = null;
  let svgDiagramSimple = null;
  let packageChip = null;
  let deep = null;
  let suggestions = null;
  let followUps = null;
  let goldQuestionId = null;

  // The retrieval trace: each lane the question was actually put through, in order, with what it
  // returned. Deep mode prints this verbatim — it is a record of this request, not a description.
  const trace = [];
  const traced = (step, outcome, detail) => { trace.push({ step, outcome, detail }); };
  const questionTerms = contentTokens(cleanQuestion);
  traced('Read the question', 'info',
    `${questionTerms.length} content ${questionTerms.length === 1 ? 'term' : 'terms'}${questionTerms.length ? `: ${questionTerms.slice(0, 8).join(', ')}` : ''} · shape classified as ${detectQuestionShape(cleanQuestion).replace(/_/g, ' ')}`);
  traced('Release radar', (isWhatsNewIntent || exactGem) ? 'hit' : 'miss',
    isWhatsNewIntent ? 'the question matched the “what’s new” pattern'
      : exactGem ? `named a radar item: ${exactGem.name}`
        : `not a “what’s new” question, and none of ${whatsNew.newSolutions.length + whatsNew.buriedGems.length} radar items was named`);

  let diagramTarget = null;
  if (isWhatsNewIntent) {
    matchConfidence = 'whats-new';
    matchedRepo = 'ruvnet-brain';
    const topNew = whatsNew.newSolutions.slice(0, 3);
    const topGems = whatsNew.buriedGems.slice(0, 3);
    matchedRepos = [...topNew.map((x) => x.store || x.id), ...topGems.map((x) => x.parentRepo)];
    title = 'What’s New from rUv & Buried Gems Inside Core Repos';
    eli15Summary = `rUv keeps shipping specialized Rust & AI tools fast — recent standouts include ${topNew.map((x) => x.name).join(', ')}. Inside RuVector and Ruflo themselves, hidden gems like ${topGems.map((x) => x.name).join(', ')} give you typed LLM checks, risk-scored diffs, and overnight loop protection.`;
    builderSummary = `Recent verified solutions: ${topNew.map((x) => `${x.name} (${x.eli15})`).join(' · ')}. Open the What's New from rUv drawer below to try any item in one click.`;
    technicalSummary = `Grounded from ${whatsNew.newSolutions.length} recent repos (${topNew.map((x) => x.citationPath).join(', ')}) and ${whatsNew.buriedGems.length} buried crates/plugins (${topGems.map((x) => x.citationPath).join(', ')}).`;
    starterCommand = topGems[0]?.installOrExplore || 'npx ruvnet-brain --whats-new';
    citations = [...topNew.slice(0, 2), ...topGems.slice(0, 2)].map((item) => ({
      kind: item.category === 'buried-gem' ? 'crate' : 'repo',
      repo: item.parentRepo,
      path: item.citationPath,
      title: item.name,
      snippet: stripMarkdownForProse(item.technical),
    }));
  } else if (exactGem) {
    matchConfidence = 'card-hit';
    matchedRepo = exactGem.store || exactGem.parentRepo.toLowerCase();
    matchedRepos = [matchedRepo];
    title = `${exactGem.name} (${exactGem.parentRepo})`;
    eli15Summary = stripMarkdownForProse(exactGem.eli15);
    builderSummary = `${stripMarkdownForProse(exactGem.eli15)} Located in ${exactGem.parentRepo} (${exactGem.citationPath}).`;
    technicalSummary = `${stripMarkdownForProse(exactGem.technical)} Source path: ${exactGem.citationPath}. Upstream: ${exactGem.url}.`;
    starterCommand = exactGem.installOrExplore || null;
    const rawGemPath = String(exactGem.citationPath || '').trim();
    const isCardGemPath = /\/CARD\//i.test(rawGemPath);
    const gemRelPath = rawGemPath.toLowerCase().startsWith(`${matchedRepo.toLowerCase()}/`)
      ? rawGemPath.slice(matchedRepo.length + 1)
      : rawGemPath;
    const gemDir = (!isCardGemPath && gemRelPath.includes('/'))
      ? gemRelPath.slice(0, gemRelPath.lastIndexOf('/') + 1)
      : '';
    const gemHints = !isCardGemPath && gemRelPath
      ? [gemRelPath, gemDir ? `${gemDir}README.md` : null, gemDir ? `${gemDir}GROUND_TRUTH.md` : null, gemDir].filter(Boolean)
      : ['README.md', 'GROUND_TRUTH.md'];
    const primaryGemCite = !isCardGemPath && gemRelPath
      ? {
          kind: /\.(?:rs|ts|tsx|js|jsx|mjs|py)$/i.test(gemRelPath) ? 'source' : 'doc',
          repo: matchedRepo,
          path: `${matchedRepo}/${gemRelPath}`,
          title: exactGem.name,
          snippet: stripMarkdownForProse(exactGem.technical),
        }
      : {
          kind: exactGem.category === 'buried-gem' ? 'crate' : 'repo',
          repo: exactGem.parentRepo,
          path: exactGem.citationPath,
          title: exactGem.name,
          snippet: stripMarkdownForProse(exactGem.technical),
        };
    const supplemental = collectPrimerAndMetaCitations({
      repo: matchedRepo,
      kbDir,
      repoRoot,
      cardsMap,
      citationHints: gemHints,
    }).filter((c) => c.path !== primaryGemCite.path);
    citations = [primaryGemCite, ...supplemental].slice(0, 4);
  } else {
    const bankStats = goldAnswerBankStats();
    const gqExact = matchGoldQuestionExact(cleanQuestion);
    const goldHit = gqExact ? null : matchGoldBankEntry(cleanQuestion);
    const gqFuzzy = (gqExact || goldHit) ? null : matchGoldQuestionEntry(cleanQuestion);
    const conceptGuide = (gqExact || gqFuzzy) ? null : matchConceptGuide(cleanQuestion, availableList);

    if (gqExact) {
      traced('500-Question Gold Bank', 'hit',
        `exact question match · entry ${gqExact.id} chosen from ${bankStats.questionEntries} Fable-graded Q&As`);
    } else {
      traced('Gold Answer Bank', goldHit ? 'hit' : 'miss', goldHit
        ? `concept pattern “${goldHit.entry.conceptId}” matched · entry ${goldHit.entry.id} chosen from ${bankStats.goldEntries} · a deterministic pattern match, so there is no similarity score`
        : `none of the ${GOLD_BANK_CONCEPT_MATCHERS.length} concept patterns matched (${bankStats.goldEntries} entries)`);
      if (!goldHit) {
        traced('500-Question Gold Bank', gqFuzzy ? 'hit' : 'miss', gqFuzzy
          ? `entry ${gqFuzzy.entry.id} matched ${gqFuzzy.hits} terms (cosine ${gqFuzzy.cos.toFixed(2)}, coverage ${gqFuzzy.cov.toFixed(2)}) across ${bankStats.questionEntries} Fable-graded Q&As`
          : `no high-confidence match among ${bankStats.questionEntries} Fable-graded Q&As`);
      }
      if (!gqFuzzy) {
        traced('Curated concept guides', conceptGuide ? 'hit' : 'miss', conceptGuide
          ? `guide “${conceptGuide.id}” matched (${CONCEPT_GUIDE_BOOK.length} guides)${goldHit ? ' · used for its package and starter command' : ''}`
          : `none of ${CONCEPT_GUIDE_BOOK.length} guide patterns matched`);
      }
    }

    const gqHitEntry = gqExact || gqFuzzy?.entry || null;

    if (gqHitEntry) {
      const repoKey = String(gqHitEntry.matchedRepo || '').toLowerCase();
      const repoGuide = REPO_GUIDE_BOOK[repoKey] || null;
      matchConfidence = 'gold-bank';
      goldQuestionId = gqHitEntry.id || null;
      questionShape = detectQuestionShape(cleanQuestion);
      matchedRepo = gqHitEntry.matchedRepo || null;
      matchedRepos = [...new Set([
        ...(matchedRepo ? [matchedRepo] : []),
        ...(Array.isArray(gqHitEntry.relatedRepos) ? gqHitEntry.relatedRepos : []),
      ])].slice(0, 4);
      title = gqHitEntry.title || repoGuide?.title || `${matchedRepo || 'RuvNet'} — Verified Explainer`;
      packageChip = packageChipOf(repoGuide?.packageOrRepo || (matchedRepo ? `repo: ruvnet/${matchedRepo}` : ''));
      eli15Summary = stripMarkdownForProse(gqHitEntry.simple);
      builderAnswer = stripMarkdownForProse(gqHitEntry.builder);
      builderSummary = builderAnswer;
      technicalSummary = stripMarkdownForProse(gqHitEntry.deep) || builderAnswer;
      starterCommand = gqHitEntry.starterCommand || repoGuide?.starterCommand || null;
      verifiedCitations = Array.isArray(gqHitEntry.verifiedCitations) ? gqHitEntry.verifiedCitations : [];
      followUps = Array.isArray(gqHitEntry.followUps)
        ? gqHitEntry.followUps.filter((f) => typeof f === 'string' && f.trim()).slice(0, 3)
        : [];
      const bankedSvg = typeof gqHitEntry.svgDiagram === 'string' && gqHitEntry.svgDiagram.trim().startsWith('<svg')
        ? gqHitEntry.svgDiagram
        : null;
      svgDiagram = bankedSvg ? polishConceptDiagram(bankedSvg) : null;
      svgDiagramSimple = svgDiagram;
      const ids = technicalIdentifiers([gqHitEntry.deep, gqHitEntry.builder, gqHitEntry.starterCommand]);
      if (!ids.files.length && verifiedCitations.length) {
        ids.files = verifiedCitations.map((c) => `${c.repo}/${c.path}`).slice(0, 6);
      }
      deep = {
        lede: technicalSummary,
        surfaces: surfacesOf(repoGuide?.packageOrRepo || (matchedRepo ? `repo: ruvnet/${matchedRepo}` : '')),
        underTheHood: (builderAnswer && builderAnswer !== technicalSummary) ? builderAnswer : null,
        integration: [],
        usageCommands: starterCommand && isCommandText(starterCommand) ? [starterCommand] : [],
        identifiers: ids,
        walkthrough: null,
        basis: `From the 1,000-question Gold Answer Bank (${gqHitEntry.id}${gqHitEntry.domain ? ` · ${gqHitEntry.domain}` : ''}).`,
      };
      diagramTarget = repoGuide?.diagramTarget || null;
      citations = verifiedCitations.length
        ? verifiedCitations.map((c) => ({
            kind: 'source',
            repo: c.repo,
            path: c.path.startsWith(`${c.repo}/`) ? c.path : `${c.repo}/${c.path}`,
            title: `${title} — ${c.path}`,
            snippet: stripMarkdownForProse(c.role || ''),
          }))
        : collectPrimerAndMetaCitations({
            repo: matchedRepo,
            kbDir,
            repoRoot,
            cardsMap,
          });
    } else if (goldHit) {
      const ge = goldHit.entry;
      matchConfidence = 'gold-bank';
      questionShape = goldHit.questionShape;
      matchedRepo = ge.primaryRepo;
      matchedRepos = [...new Set([ge.primaryRepo, ...(ge.relatedRepos || [])])].slice(0, 4);
      // The concept's own name is the title. The package it ships as is a separate chip, so the
      // heading never reads "Ruflo — ruflo".
      const conceptLabel = String(ge.conceptName || '').trim();
      title = conceptGuide?.title || (conceptLabel ? conceptLabel.charAt(0).toUpperCase() + conceptLabel.slice(1) : ge.primaryRepo);
      packageChip = packageChipOf(conceptGuide?.packageOrRepo || REPO_GUIDE_BOOK[String(ge.conceptId || '').toLowerCase()]?.packageOrRepo);
      eli15Summary = stripMarkdownForProse(ge.eli15);
      builderAnswer = stripMarkdownForProse(ge.builder);
      builderSummary = builderAnswer;
      goodVsBad = ge.goodVsBad || null;
      whenToUse = Array.isArray(ge.whenToUse) ? ge.whenToUse : null;
      whenToSkip = Array.isArray(ge.whenToSkip) ? ge.whenToSkip : null;
      whereInApp = ge.whereInApp ? stripMarkdownForProse(ge.whereInApp) : null;
      starterCode = ge.starterCode || null;
      verifiedCitations = Array.isArray(ge.verifiedCitations) ? ge.verifiedCitations : [];
      followUps = goldBankFollowUps(ge);
      const bankedSvg = typeof ge.svgDiagram === 'string' && ge.svgDiagram.trim().startsWith('<svg')
        ? ge.svgDiagram
        : null;
      svgDiagram = bankedSvg ? polishConceptDiagram(bankedSvg, { conceptId: ge.conceptId }) : null;
      svgDiagramSimple = bankedSvg ? polishConceptDiagram(bankedSvg, { simple: true, conceptId: ge.conceptId, conceptName: conceptLabel }) : null;
      // Deep is its own content, not Builder with labels glued on: one technical statement here, and
      // the rest (under the hood, integration, commands, files, API names) as separate fields.
      deep = buildDeepFromBank(ge, { conceptGuide, starterCode });
      technicalSummary = stripMarkdownForProse(deep.lede) || builderAnswer;
      starterCommand = conceptGuide?.starterCommand
        || REPO_GUIDE_BOOK[matchedRepo?.toLowerCase()]?.starterCommand
        || `search_ruvnet: "How do I implement ${ge.conceptName}?"`;
      diagramTarget = conceptGuide?.diagramTarget || null;
      citations = verifiedCitations.length
        ? verifiedCitations.map((c) => ({
            kind: 'source',
            repo: c.repo,
            path: c.path.startsWith(`${c.repo}/`) ? c.path : `${c.repo}/${c.path}`,
            title: `${ge.conceptName} — ${c.path}`,
            snippet: stripMarkdownForProse(c.role || ''),
          }))
        : collectPrimerAndMetaCitations({
            repo: matchedRepo,
            kbDir,
            repoRoot,
            cardsMap,
            citationHints: conceptGuide?.citationHints || [],
          });
    } else if (conceptGuide) {
      matchConfidence = 'concept-guide';
      matchedRepo = conceptGuide.repo;
      matchedRepos = [...new Set([conceptGuide.repo, ...(conceptGuide.relatedRepos || [])])]
        .filter((r) => !availableList.length || availableList.includes(r))
        .slice(0, 4);
      if (!matchedRepos.length) matchedRepos = [matchedRepo];
      title = conceptGuide.title;
      packageChip = packageChipOf(conceptGuide.packageOrRepo);
      eli15Summary = stripMarkdownForProse(conceptGuide.eli15);
      builderSummary = stripMarkdownForProse(conceptGuide.builder);
      technicalSummary = stripMarkdownForProse(conceptGuide.technical) || builderSummary;
      deep = {
        lede: String(conceptGuide.technical || conceptGuide.builder || '').trim(),
        surfaces: surfacesOf(conceptGuide.packageOrRepo),
        underTheHood: null,
        integration: [],
        usageCommands: conceptGuide.starterCommand ? [conceptGuide.starterCommand] : [],
        identifiers: { commands: [], files: (conceptGuide.citationHints || []).filter((f) => !f.endsWith('/')).slice(0, 8), packages: [], apis: [] },
        walkthrough: null,
        basis: 'From the curated concept guide for this topic.',
      };
      starterCommand = conceptGuide.starterCommand;
      diagramTarget = conceptGuide.diagramTarget || null;
      citations = (Array.isArray(conceptGuide.verifiedCitations) && conceptGuide.verifiedCitations.length)
        ? conceptGuide.verifiedCitations.map((c) => ({
            kind: 'source',
            repo: c.repo,
            path: c.path.startsWith(`${c.repo}/`) ? c.path : `${c.repo}/${c.path}`,
            title: `${conceptGuide.title} — ${c.path}`,
            snippet: stripMarkdownForProse(c.role || ''),
          }))
        : collectPrimerAndMetaCitations({
            repo: matchedRepo,
            kbDir,
            repoRoot,
            cardsMap,
            citationHints: conceptGuide.citationHints || [],
          });
    } else {
      const cardHit = answerFromCards(cleanQuestion, cardsDir, { allowGuideAnswers: true, k: 1 });
      const routedForNamed = routeReposFromCards(cleanQuestion, cardsDir, availableList, { limit: 4 });
      traced('Capability cards', cardHit.hit ? 'hit' : 'miss', cardHit.hit
        ? `card for ${cardHit.repo} answered directly (${cards.length} cards)`
        : `no card answered directly (${cards.length} cards)`);
      const hasExplicitSingleRepo = (routedForNamed.namedRepos?.length || 0) === 1;
      const noviceHit = !cardHit.hit
        ? matchNoviceCardForQuestion(cleanQuestion, availableList, { kbDir, repoRoot })
        : null;
      const useNoviceHit = Boolean(
        noviceHit && (!hasExplicitSingleRepo || noviceHit.card.repo === routedForNamed.namedRepos[0]),
      );
      const routed = (cardHit.hit || useNoviceHit) ? { repos: [] } : routedForNamed;
      if (!cardHit.hit) {
        traced('Plain-English guide cards', useNoviceHit ? 'hit' : 'miss', noviceHit
          ? `${noviceHit.card.repo}: ${noviceHit.overlap} of ${questionTerms.length} question terms overlap (coverage ${noviceHit.coverage.toFixed(2)}, score ${noviceHit.score.toFixed(2)})${useNoviceHit ? '' : ' · set aside: the question names a different library'}`
          : 'no card shared at least 2 terms and 40% of the question');
        if (!useNoviceHit) {
          traced('Closest library', routedForNamed.repos?.length ? 'hit' : 'miss', routedForNamed.repos?.length
            ? `routed to ${routedForNamed.repos.slice(0, 4).join(', ')} of ${availableList.length} indexed libraries`
            : `no library was a confident match (${availableList.length} indexed)`);
        }
      }

      if (cardHit.hit) {
        matchedRepo = cardHit.repo;
        matchedRepos = [...new Set([cardHit.repo, ...(routed.repos || [])])].slice(0, 4);
        matchConfidence = 'card-hit';
      } else if (useNoviceHit) {
        const nc = noviceHit.card;
        matchedRepo = nc.repo;
        matchedRepos = [nc.repo];
        matchConfidence = 'concept-guide';
        const narrativeRaw = String(nc.text || '').split(/^##\s+Structured Target Map/m)[0];
        const plainParts = narrativeRaw.split(/^##\s+Where to Look/m)[0];
        const cleanPlain = stripMarkdownForProse(plainParts.replace(/^#\s+[^\n]+\n+/, ''));
        const cleanUse = stripMarkdownForProse(
          narrativeRaw.match(/^##\s+Where to Look[^\n]*\n([\s\S]*?)(?=\n## |$)/m)?.[1] || '',
        );
        title = stripMarkdownForProse(nc.title);
        eli15Summary = truncateSentence(cleanPlain, 380);
        builderSummary = cleanUse ? truncateSentence(cleanUse, 320) : truncateSentence(cleanPlain, 280);
        technicalSummary = [
          nc.targetPaths?.length ? `Verified paths: ${nc.targetPaths.slice(0, 3).join(', ')}.` : null,
          cleanUse ? truncateSentence(cleanUse, 360) : truncateSentence(cleanPlain, 360),
        ].filter(Boolean).join(' ');
        starterCommand = extractNoviceStarterCommand(nc, matchedRepo);
        citations = collectPrimerAndMetaCitations({
          repo: matchedRepo,
          kbDir,
          repoRoot,
          cardsMap,
          citationHints: nc.targetPaths || [],
        });
      } else if (routed.repos?.length) {
        matchedRepo = routed.repos[0];
        matchedRepos = routed.repos.slice(0, 4);
        matchConfidence = 'routed';
      } else if (/\bvector\s*store|embeddings?\b/i.test(cleanQuestion)) {
        matchedRepo = 'ruvector';
        matchedRepos = ['ruvector', 'agentdb', 'rulake'];
        matchConfidence = 'routed';
      } else if (/\bruflo\b/i.test(cleanQuestion)) {
        matchedRepo = 'ruflo';
        matchedRepos = ['ruflo', 'agentdb'];
        matchConfidence = 'routed';
      }

      if (matchedRepo && !eli15Summary) {
        const guide = REPO_GUIDE_BOOK[matchedRepo.toLowerCase()];
        const cardBody = cardsMap.get(matchedRepo.toLowerCase()) || cardHit?.text || '';
        const cleanCard = stripMarkdownForProse(cardBody);
        const firstTwo = cleanCard.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ') || cleanCard;

        title = guide?.title || `${matchedRepo} — RuvNet Capability`;
        packageChip = packageChipOf(guide?.packageOrRepo);
        eli15Summary = guide?.eli15
          || truncateSentence(firstTwo, 300)
          || `${matchedRepo} is part of the indexed RuvNet stack.`;
        builderSummary = guide?.builder
          || truncateSentence(cleanCard, 300);
        technicalSummary = [
          guide?.packageOrRepo ? `Surface: ${guide.packageOrRepo}.` : null,
          cleanCard ? truncateSentence(cleanCard, 480) : null,
        ].filter(Boolean).join(' ');
        starterCommand = guide?.starterCommand || (matchedRepo ? `search_ruvnet: "How do I integrate ${matchedRepo}?"` : null);
        citations = collectPrimerAndMetaCitations({ repo: matchedRepo, kbDir, repoRoot, cardsMap });
        if (!citations.length && cardHit?.path) {
          citations.push({
            kind: 'card',
            repo: matchedRepo,
            path: cardHit.path,
            title: `${matchedRepo} card`,
            snippet: truncateText(cleanCard, 200),
          });
        }
      } else if (!matchedRepo) {
        matchConfidence = 'honest-abstain';
        title = 'Outside the RuvNet Corpus (Honest Abstain)';
        eli15Summary = 'I didn’t find a confident match for that in RuvNet’s open-source repos, recipes, or talks — and RuvNet Brain is designed to say “I don’t know” rather than guess.';
        builderSummary = 'These are in the corpus — pick one to ask it:';
        // Clickable on the page: each is a question the corpus does have a grounded answer for.
        suggestions = [
          { label: 'Ruflo', hint: 'multi-agent swarms', question: 'What does Ruflo do?' },
          { label: 'RuVector', hint: '.rvf vector search', question: 'What is RuVector and when should I use it?' },
          { label: 'AgentDB', hint: 'cross-session memory', question: 'What is AgentDB and when should I use it?' },
          { label: 'MetaHarness', hint: 'model routing', question: 'What is MetaHarness and when should I use it?' },
          { label: 'AIMDS', hint: 'guardrails', question: 'What is AIMDS and when should I use it?' },
          { label: 'Agentic QE', hint: 'automated tests', question: 'What is Agentic QE and when should I use it?' },
          { label: 'Dynamic MinCut', hint: 'weakest-link detection', question: 'What is dynamic mincut?' },
        ];
        technicalSummary = 'Abstained after deterministic concept-guide, card-lane, and novice-card checks found insufficient evidence in kb/capability-cards.md and novice-translator.passages.jsonl.';
        starterCommand = null;
        citations = [];
      }
    }
  }

  citations = enrichCitations(citations, {
    kbDir,
    terms: questionTerms,
    questionShape: questionShape || detectQuestionShape(cleanQuestion),
  });
  if (citations.length) {
    const inIndex = citations.filter((c) => c?.provenance === 'indexed-file');
    const quoted = inIndex.filter((c) => c.excerpt);
    const scanned = citations.reduce((a, c) => a + (c?.match?.passagesScanned || 0), 0);
    traced('Check the sources against the installed index', inIndex.length ? 'hit' : 'info',
      `${inIndex.length} of ${citations.length} cited ${citations.length === 1 ? 'source is a file' : 'sources are files'} confirmed in the index`
      + (scanned ? ` · ${scanned} indexed ${scanned === 1 ? 'passage' : 'passages'} of those files compared with the question` : '')
      + (quoted.length ? ` · ${quoted.length} quoted` : ''));
    for (const c of citations) {
      if (!c?.match) continue;
      traced(`Passage picked · ${c.path}`, 'info',
        `${c.passage?.n ? `passage ${c.passage.n} of ${c.passage.total}` : `${c.passage?.total ?? '?'} passages, none quotable`} · shares ${c.match.terms} of ${c.match.of} question and role terms · ${c.match.passagesScanned} compared`);
    }
  } else {
    traced('Sources', 'miss', 'no source could be cited, so no answer was made up');
  }
  traced('Answer assembled', 'info', `${Math.max(1, Date.now() - startedAt)} ms on this machine · no model was called · $0`);

  const diagram = buildAskDiagramSvg({
    matchedRepo,
    matchConfidence,
    eli15: eli15On,
    tier: 1,
    citationsCount: citations.length,
    diagramTarget,
  });

  const evidenceBlock = citations.length
    ? citations.map((c, idx) => `[${idx + 1}] ${c.path}: ${c.snippet}`).join('\n')
    : 'No direct corpus passage matched; enforce honest abstention if outside RuvNet scope.';

  const copyPrompt = [
    `Answer the user's question clearly (${eli15On ? 'Explain Like I am 15 in friendly plain English, then give exact verified steps' : 'deep technical architecture with exact crate/package/API references'}).`,
    `User question: ${cleanQuestion}`,
    matchedRepo ? `Matched RuvNet component: ${matchedRepo}` : 'Matched component: none (abstain if unsupported)',
    `Grounded RuvNet Brain evidence:\n${evidenceBlock}`,
    starterCommand ? `Suggested starting command: ${starterCommand}` : '',
    'Rules: Cite only the grounded evidence above. Do not invent flags, packages, or benchmarks.',
  ].filter(Boolean).join('\n\n');

  const tier1Result = {
    ok: true,
    tier: 1,
    mode: 'instant',
    costUsd: 0,
    latencyMs: Math.max(1, Date.now() - startedAt),
    question: cleanQuestion,
    eli15: eli15On,
    depth: resolvedDepth,
    matchedRepo,
    matchedRepos,
    matchConfidence,
    questionShape,
    title,
    packageChip,
    eli15Summary,
    builderSummary,
    builderAnswer: builderAnswer ?? builderSummary,
    technicalSummary,
    deep,
    trace,
    suggestions,
    followUps,
    goldQuestionId,
    goodVsBad,
    whenToUse,
    whenToSkip,
    whereInApp,
    starterCode,
    starterCommand,
    verifiedCitations,
    answerBank: goldAnswerBankStats(),
    svgDiagram,
    svgDiagramSimple,
    diagramSvg: diagram.svg,
    diagramNodes: diagram.nodes,
    citations,
    detectedLocalClis,
    copyPrompt,
  };

  if (mode !== 'local-cli') {
    return tier1Result;
  }

  // Tier 2 (explicit user-triggered local CLI synthesis at $0 extra API cost)
  const selectedCli = (cli ? detectedLocalClis.find((c) => c.id === cli && c.readyForTier2) : null)
    || detectedLocalClis.find((c) => c.readyForTier2)
    || null;

  if (!selectedCli) {
    return {
      ...tier1Result,
      tier2Attempted: true,
      tier2Ok: false,
      fallbackReason: 'No signed-in local CLI (Claude Code, Codex, Antigravity, or Ollama) is ready on this machine. Use "Copy Grounded Prompt" to run this in any AI chat.',
      latencyMs: Math.max(1, Date.now() - startedAt),
    };
  }

  const binPath = resolveBin(selectedCli.command);
  if (!binPath) {
    return {
      ...tier1Result,
      tier2Attempted: true,
      tier2Ok: false,
      fallbackReason: `${selectedCli.name} binary could not be resolved on PATH. Falling back to instant grounded answer.`,
      latencyMs: Math.max(1, Date.now() - startedAt),
    };
  }

  const tailoredPrompt = `${copyPrompt}\n\nKeep the answer under 180 words, start with a clear 2-sentence takeaway, then 3 crisp next-step bullets tailored to the current workspace.`;
  const cliRun = await runLocalCli({
    cliId: selectedCli.id,
    binPath,
    prompt: tailoredPrompt,
    cwd,
    timeoutMs: 20_000,
  });

  if (!cliRun?.ok || !cliRun.text) {
    return {
      ...tier1Result,
      tier2Attempted: true,
      tier2Ok: false,
      cliUsed: selectedCli.id,
      cliName: selectedCli.name,
      fallbackReason: cliRun?.error || `${selectedCli.name} did not return a response; showing instant grounded Tier 1 answer.`,
      latencyMs: Math.max(1, Date.now() - startedAt),
    };
  }

  const tier2Diagram = buildAskDiagramSvg({
    matchedRepo,
    matchConfidence,
    eli15: eli15On,
    tier: 2,
    cliName: selectedCli.name,
    citationsCount: citations.length,
  });

  return {
    ...tier1Result,
    tier: 2,
    mode: 'local-cli',
    tier2Attempted: true,
    tier2Ok: true,
    cliUsed: selectedCli.id,
    cliName: selectedCli.name,
    tailoredAnswer: cliRun.text,
    diagramSvg: tier2Diagram.svg,
    diagramNodes: tier2Diagram.nodes,
    latencyMs: Math.max(1, Date.now() - startedAt),
  };
}

// ── Transparent "Keep Everything Updated" Inventory & Non-Mutating Check ────────────────────────
function summarizeRefreshDetail(rec) {
  if (!rec) return null;
  if (typeof rec.detail === 'string') return truncateText(rec.detail, 140);
  if (rec.detail && typeof rec.detail === 'object') {
    const parts = [];
    if (rec.detail.phase) parts.push(`phase: ${rec.detail.phase}`);
    if (rec.detail.terminalVerdict) parts.push(`verdict: ${rec.detail.terminalVerdict}`);
    const fileCount = rec.detail.storageDelta?.activeAfter?.fileCount;
    if (Number.isFinite(fileCount)) parts.push(`${fileCount.toLocaleString()} corpus files`);
    if (parts.length) return parts.join(' · ');
  }
  return rec.terminalVerdict || rec.status || null;
}

function latestRefreshRunReceipt(brainHome) {
  const dir = path.join(brainHome, 'refresh-runs');
  try {
    if (!fs.existsSync(dir)) return null;
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
    if (!files.length) return null;
    const rec = readJsonSafe(path.join(dir, files[files.length - 1]));
    if (!rec) return null;
    return {
      source: 'refresh-runs',
      runId: rec.runId || files[files.length - 1],
      status: rec.status || 'unknown',
      terminalVerdict: rec.terminalVerdict || null,
      startedAt: rec.startedAt || null,
      finishedAt: rec.finishedAt || null,
      detailSummary: summarizeRefreshDetail(rec),
    };
  } catch {
    return null;
  }
}

function schedulerArtifactPath(home) {
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'LaunchAgents', `${NIGHTLY_LABEL}.plist`);
  }
  if (process.platform === 'linux') {
    return path.join(home, '.config', 'systemd', 'user', `${NIGHTLY_LABEL}.timer`);
  }
  return `Task Scheduler (${NIGHTLY_LABEL})`;
}

function fileContainsBrainWiring(filePath) {
  const txt = readTextSafe(filePath);
  if (!txt) return false;
  return /ruvnet-brain|search_ruvnet|ruvnet-brain\.isovision\.ai/i.test(txt);
}

function detectEditorsInventory({
  home = os.homedir(),
  npmPrefix = null,
  resolveBin = (cmd) => resolveBinDefault(cmd, { home, npmPrefix }),
} = {}) {
  const globalLib = npmPrefix
    ? (process.platform === 'win32' ? path.join(npmPrefix, 'node_modules') : path.join(npmPrefix, 'lib', 'node_modules'))
    : path.join(home, '.npm-global', 'lib', 'node_modules');
  const claudePlugins = readJsonSafe(path.join(home, '.claude', 'plugins', 'installed_plugins.json'))?.plugins || {};
  const claudeBrainPlugin = Object.keys(claudePlugins).some((k) => k.startsWith('ruvnet-brain@'));
  const claudeCfgWired = fileContainsBrainWiring(path.join(home, '.claude', 'settings.json'))
    || fileContainsBrainWiring(path.join(home, '.claude.json'));
  const claudeBin = resolveBin('claude');
  const claudeInstalled = Boolean(claudeBin || fs.existsSync(path.join(home, '.claude')));
  const claudeVersion = installedVersion('@anthropic-ai/claude-code', globalLib)
    || readBinVersionFast(claudeBin);

  const codexBin = resolveBin('codex');
  const codexInstalled = Boolean(codexBin || fs.existsSync(path.join(home, '.codex')));
  const codexWired = fileContainsBrainWiring(path.join(home, '.codex', 'config.toml'))
    || fs.existsSync(path.join(home, '.codex', 'plugins', 'ruvnet-brain'));
  const codexVersion = readJsonSafe(path.join(home, '.codex', 'packages', 'standalone', 'current', 'codex-package.json'))?.version
    || installedVersion('@openai/codex', globalLib)
    || readBinVersionFast(codexBin);

  const agyBin = resolveBin('agy');
  const agyApp = '/Applications/Antigravity.app';
  const agyInstalled = Boolean(agyBin || fs.existsSync(agyApp) || fs.existsSync(path.join(home, '.gemini', 'antigravity')));
  const agyWired = fileContainsBrainWiring(path.join(home, '.gemini', 'antigravity', 'mcp_config.json'))
    || fileContainsBrainWiring(path.join(home, '.gemini', 'config', 'mcp_config.json'))
    || fileContainsBrainWiring(path.join(home, '.gemini', 'GEMINI.md'));

  const grokBin = resolveBin('grok') || (fs.existsSync(path.join(home, '.grok', 'bin', 'grok')) ? path.join(home, '.grok', 'bin', 'grok') : null);
  const grokInstalled = Boolean(grokBin || fs.existsSync(path.join(home, '.grok')));
  const grokWired = Boolean(claudeBrainPlugin && fileContainsBrainWiring(path.join(home, '.grok', 'AGENTS.md')));
  const grokVersion = readJsonSafe(path.join(home, '.grok', 'version.json'))?.version || readBinVersionFast(grokBin);

  const vscodeBin = resolveBin('code');
  const vscodeApp = '/Applications/Visual Studio Code.app';
  const vscodeInstalled = Boolean(vscodeBin || fs.existsSync(vscodeApp) || fs.existsSync(path.join(home, '.vscode')));
  const vscodeMcpPaths = [
    path.join(home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json'),
    path.join(home, '.config', 'Code', 'User', 'mcp.json'),
    path.join(home, '.vscode', 'mcp.json'),
  ];
  const vscodeWired = vscodeMcpPaths.some(fileContainsBrainWiring)
    || fileContainsBrainWiring(path.join(home, '.vscode', 'settings.json'));

  const cursorBin = resolveBin('cursor');
  const cursorApp = '/Applications/Cursor.app';
  const cursorInstalled = Boolean(cursorBin || fs.existsSync(cursorApp) || fs.existsSync(path.join(home, '.cursor')));
  const cursorWired = fileContainsBrainWiring(path.join(home, '.cursor', 'mcp.json'));

  const windsurfBin = resolveBin('windsurf');
  const windsurfApp = '/Applications/Windsurf.app';
  const windsurfInstalled = Boolean(windsurfBin || fs.existsSync(windsurfApp) || fs.existsSync(path.join(home, '.windsurf')) || fs.existsSync(path.join(home, '.codeium', 'windsurf')));
  const windsurfWired = fileContainsBrainWiring(path.join(home, '.codeium', 'windsurf', 'mcp_config.json'))
    || fileContainsBrainWiring(path.join(home, '.windsurf', 'mcp_config.json'));

  return [
    {
      id: 'claude-code',
      name: 'Claude Code',
      installed: claudeInstalled,
      version: claudeVersion,
      wiredToBrain: Boolean(claudeInstalled && (claudeBrainPlugin || claudeCfgWired)),
      configPath: '~/.claude/plugins/installed_plugins.json',
      wiringDetail: claudeBrainPlugin ? 'Plugin + MCP active' : claudeCfgWired ? 'MCP/hooks active' : 'Not wired yet',
      howToWire: 'npx ruvnet-brain@latest',
    },
    {
      id: 'codex',
      name: 'OpenAI Codex',
      installed: codexInstalled,
      version: codexVersion,
      wiredToBrain: Boolean(codexInstalled && codexWired),
      configPath: '~/.codex/config.toml',
      wiringDetail: codexWired ? 'Codex plugin / MCP active' : 'Not wired yet',
      howToWire: 'npx ruvnet-brain@latest --codex',
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      installed: agyInstalled,
      version: readMacAppPlistVersion(agyApp) || readBinVersionFast(agyBin, ['--version'], { allowSpawn: true }),
      wiredToBrain: Boolean(agyInstalled && agyWired),
      configPath: '~/.gemini/antigravity/mcp_config.json',
      wiringDetail: agyWired ? 'MCP + global rules active' : 'Not wired yet',
      howToWire: `Add ${HOSTED_MCP_URL} to mcp_config.json`,
      wireCopy: JSON.stringify({ mcpServers: { 'ruvnet-brain': { serverUrl: HOSTED_MCP_URL } } }),
    },
    {
      id: 'grok',
      name: 'Grok CLI',
      installed: grokInstalled,
      version: grokVersion,
      wiredToBrain: Boolean(grokInstalled && grokWired),
      configPath: '~/.grok/AGENTS.md',
      wiringDetail: grokWired ? 'Plugin + AGENTS.md active' : claudeBrainPlugin ? 'Plugin only (add --grok-agents-md)' : 'Not wired yet',
      howToWire: 'npx ruvnet-brain@latest --grok-agents-md',
      wireCopy: 'npx ruvnet-brain@latest --grok-agents-md',
    },
    {
      id: 'vscode',
      name: 'VS Code',
      installed: vscodeInstalled,
      version: readMacAppPlistVersion(vscodeApp) || readBinVersionFast(vscodeBin),
      wiredToBrain: Boolean(vscodeInstalled && vscodeWired),
      configPath: '~/Library/Application Support/Code/User/mcp.json',
      wiringDetail: vscodeWired ? 'MCP endpoint wired' : 'Installed · optional MCP wiring',
      howToWire: `Add ${HOSTED_MCP_URL} to User mcp.json`,
      wireCopy: JSON.stringify({ servers: { 'ruvnet-brain': { type: 'http', url: HOSTED_MCP_URL } } }),
    },
    {
      id: 'cursor',
      name: 'Cursor',
      installed: cursorInstalled,
      version: readMacAppPlistVersion(cursorApp) || readBinVersionFast(cursorBin),
      wiredToBrain: Boolean(cursorInstalled && cursorWired),
      configPath: '~/.cursor/mcp.json',
      wiringDetail: cursorWired ? 'MCP endpoint wired' : 'Not installed / optional',
      howToWire: `Add ${HOSTED_MCP_URL} to ~/.cursor/mcp.json`,
      wireCopy: JSON.stringify({ mcpServers: { 'ruvnet-brain': { url: HOSTED_MCP_URL } } }),
    },
    {
      id: 'windsurf',
      name: 'Windsurf',
      installed: windsurfInstalled,
      version: readMacAppPlistVersion(windsurfApp) || readBinVersionFast(windsurfBin),
      wiredToBrain: Boolean(windsurfInstalled && windsurfWired),
      configPath: '~/.codeium/windsurf/mcp_config.json',
      wiringDetail: windsurfWired ? 'MCP endpoint wired' : 'Installed · optional MCP wiring',
      howToWire: `Add ${HOSTED_MCP_URL} to mcp_config.json`,
      wireCopy: JSON.stringify({ mcpServers: { 'ruvnet-brain': { serverUrl: HOSTED_MCP_URL } } }),
    },
  ];
}

function detectClisAndMcps({
  home = os.homedir(),
  npmPrefix,
  repoRoot,
  resolveBin = (cmd) => resolveBinDefault(cmd, { home, npmPrefix }),
} = {}) {
  const globalLib = npmPrefix
    ? (process.platform === 'win32' ? path.join(npmPrefix, 'node_modules') : path.join(npmPrefix, 'lib', 'node_modules'))
    : path.join(home, '.npm-global', 'lib', 'node_modules');

  const pkgVer = (name) => {
    const v = installedVersion(name, globalLib);
    if (v) return v;
    if (name === 'ruvnet-brain' && repoRoot) {
      return readJsonSafe(path.join(repoRoot, 'package.json'))?.version || null;
    }
    return null;
  };

  const specs = [
    { id: 'ruvnet-brain', name: 'ruvnet-brain', kind: 'CLI + MCP', pkg: 'ruvnet-brain', bin: 'ruvnet-brain' },
    { id: 'ruflo', name: 'ruflo', kind: 'CLI + MCP', pkg: 'ruflo', bin: 'ruflo' },
    { id: 'agentic-qe', name: 'agentic-qe', kind: 'CLI + MCP', pkg: 'agentic-qe', bin: 'aqe' },
    { id: 'pi-brain', name: 'pi-brain', kind: 'MCP Server', pkg: 'pi-brain', bin: 'pi-brain' },
    { id: 'ruvector-rvf', name: '@ruvector/rvf', kind: 'SDK', pkg: '@ruvector/rvf', bin: null },
    { id: 'agentic-flow', name: 'agentic-flow', kind: 'CLI + Proxy', pkg: 'agentic-flow', bin: 'agentic-flow' },
    { id: 'metaharness-router', name: '@metaharness/router', kind: 'Router SDK', pkg: '@metaharness/router', bin: null },
  ];

  const items = specs.map((s) => {
    const binPath = s.bin ? resolveBin(s.bin) : null;
    const version = pkgVer(s.pkg) || (binPath ? readBinVersionFast(binPath) : null);
    const installed = Boolean(version || binPath);
    return {
      id: s.id,
      name: s.name,
      kind: s.kind,
      installed,
      version: version || (installed ? 'installed' : null),
      location: binPath ? binPath.replace(home, '~') : (installed ? 'npm global / package' : 'not installed'),
      status: installed ? 'installed' : 'absent',
    };
  });

  // Also detect MCP servers declared in Antigravity / Claude config without exposing env secrets
  const agyMcp = readJsonSafe(path.join(home, '.gemini', 'antigravity', 'mcp_config.json'))
    || readJsonSafe(path.join(home, '.gemini', 'config', 'mcp_config.json'))
    || {};
  const mcpServers = agyMcp.mcpServers && typeof agyMcp.mcpServers === 'object' ? Object.keys(agyMcp.mcpServers) : [];
  for (const srv of mcpServers) {
    if (!/ruvnet|ruflo|agentic-qe|pi-brain|rulake|ruvector/i.test(srv)) continue;
    if (items.some((i) => i.id === srv)) continue;
    items.push({
      id: srv,
      name: srv,
      kind: 'MCP Server',
      installed: true,
      version: 'configured',
      location: '~/.gemini/antigravity/mcp_config.json',
      status: 'installed',
    });
  }

  return items;
}

export function gatherUpdateInventory({
  home = os.homedir(),
  consoleRoot = home,
  brainHome = path.join(consoleRoot, '.cache', 'ruvnet-brain'),
  kbDir = path.join(brainHome, 'kb'),
  repoRoot,
  npmPrefix,
  env = process.env,
  resolveBin = (cmd) => resolveBinDefault(cmd, { home, npmPrefix }),
} = {}) {
  let sched;
  try {
    sched = nightlyStatus({
      identity: NIGHTLY_LABEL,
      brainHome,
      kbDir,
      cwd: home,
      env: { ...env, HOME: home, USERPROFILE: home, RUVNET_BRAIN_HOME: brainHome },
    });
  } catch {
    sched = { state: 'unknown', evidence: 'scheduler status unavailable', artifact: { supported: false } };
  }

  const reg = readNightlyRegistration({ brainHome, identity: NIGHTLY_LABEL });
  const refreshRun = latestRefreshRunReceipt(brainHome);
  let devReceipt = null;
  try {
    devReceipt = readDeveloperUpdateReceipt({ home, brainHome });
  } catch {
    devReceipt = null;
  }

  const lastRun = refreshRun || (devReceipt ? {
    source: 'developer-update-receipt',
    runId: devReceipt.runId || null,
    status: devReceipt.state || 'unknown',
    terminalVerdict: devReceipt.ok ? 'succeeded' : 'failed',
    startedAt: devReceipt.startedAt || null,
    finishedAt: devReceipt.finishedAt || null,
    detailSummary: devReceipt.error || (devReceipt.ok ? 'Completed successfully' : 'No error detail'),
  } : null);

  const scheduleTime = `${String(NIGHTLY_HOUR).padStart(2, '0')}:${String(NIGHTLY_MINUTE).padStart(2, '0')} local daily`;
  const scheduler = {
    label: NIGHTLY_LABEL,
    state: sched.state || 'unknown',
    scheduleTime,
    plistOrCronPath: (sched.artifact?.path || schedulerArtifactPath(home)).replace(home, '~'),
    registrationPath: reg.recordPath ? reg.recordPath.replace(home, '~') : `~/.cache/ruvnet-brain/scheduler/registration.json`,
    registrationOk: Boolean(reg.ok),
    lastRun,
    evidence: sched.evidence || '',
  };

  const editors = detectEditorsInventory({ home, npmPrefix, resolveBin });
  const clisAndMcps = detectClisAndMcps({ home, npmPrefix, repoRoot, resolveBin });

  let localCount = 0;
  try {
    if (kbDir && fs.existsSync(kbDir)) {
      localCount = fs.readdirSync(kbDir).filter((f) => f.endsWith('.big.rvf')).length;
    }
  } catch {
    localCount = 0;
  }
  const generations = readJsonSafe(path.join(kbDir, 'RVF-GENERATIONS.json'));
  const newestBuilt = generations?.stores
    ? Object.values(generations.stores).map((s) => s?.builtUtc).filter(Boolean).sort().pop() || null
    : null;
  const effSettings = loadEffectiveSettings(env.RUVNET_SETTINGS_FILE || path.join(consoleRoot, '.config', 'ruvnet-brain', 'settings.json'), { env });
  const corpusMode = effSettings?.values?.corpusMode || 'local';

  const knowledgeStores = {
    localCount,
    localRoot: kbDir.replace(home, '~'),
    brainVersion: generations?.brainVersion || null,
    releaseTag: generations?.releaseTag || null,
    lastBuiltUtc: newestBuilt,
    corpusMode,
    hostedUrl: HOSTED_MCP_URL,
    hostedSyncCadence: 'Every 5m (read-only)',
    answerBank: goldAnswerBankStats(),
    freshnessLabel: localCount > 0
      ? `${localCount} local RVF stores${newestBuilt ? ` · built ${newestBuilt.slice(0, 10)}` : ''}`
      : 'Hosted MCP ready · no local RVF bundle installed yet',
  };

  return {
    ok: true,
    checkedAt: new Date().toISOString(),
    scheduler,
    editors,
    clisAndMcps,
    knowledgeStores,
  };
}

const NPM_LATEST_URL = 'https://registry.npmjs.org/ruvnet-brain/latest';
const GITHUB_PACKAGE_URL = 'https://raw.githubusercontent.com/stuinfla/ruvnet-brain/main/package.json';

function cmpSemver(a, b) {
  const pa = String(a || '').replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

async function fetchJsonVersion(url, timeoutMs = 3_000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data?.version === 'string' && data.version ? data.version : null;
  } catch {
    return null;
  }
}

async function checkLatestPublishedDefault(timeoutMs = 3_500, env = process.env, consoleRoot = os.homedir()) {
  const enterprise = loadEnterprisePolicy({ env });
  if (enterprise.policy?.airgapped === true) {
    return { blocked: 'enterprise airgapped policy' };
  }
  const settingsFile = env.RUVNET_SETTINGS_FILE || path.join(consoleRoot, '.config', 'ruvnet-brain', 'settings.json');
  const eff = loadEffectiveSettings(settingsFile, { env });
  if (eff.policy?.airgapped === true) {
    return { blocked: 'enterprise airgapped policy' };
  }
  const [npmVer, ghVer] = await Promise.all([
    fetchJsonVersion(NPM_LATEST_URL, timeoutMs),
    fetchJsonVersion(GITHUB_PACKAGE_URL, timeoutMs),
  ]);
  if (ghVer && (!npmVer || cmpSemver(ghVer, npmVer) > 0)) {
    return { version: ghVer, source: 'github' };
  }
  if (npmVer) {
    return { version: npmVer, source: 'npm' };
  }
  return null;
}

export async function runUpdateCheckNow({
  home = os.homedir(),
  consoleRoot = home,
  brainHome = path.join(consoleRoot, '.cache', 'ruvnet-brain'),
  kbDir = path.join(brainHome, 'kb'),
  repoRoot,
  npmPrefix,
  receiptsFile,
  env = process.env,
  resolvePublished = (timeoutMs, envObj) => checkLatestPublishedDefault(timeoutMs, envObj, consoleRoot),
} = {}) {
  const pkg = readJsonSafe(path.join(repoRoot, 'package.json')) || {};
  const installedVer = pkg.version || null;
  const beforeInv = gatherUpdateInventory({ home, consoleRoot, brainHome, kbDir, repoRoot, npmPrefix, env });

  let published = null;
  let error = null;
  try {
    published = await resolvePublished(3_500, env);
  } catch (err) {
    error = err?.message || 'Unable to reach release check endpoint';
  }

  const blockedReason = published?.blocked || null;
  const latestVersion = blockedReason ? null : (published?.version || null);
  const updateAvailable = Boolean(installedVer && latestVersion && cmpSemver(latestVersion, installedVer) > 0);
  const checkedAt = new Date().toISOString();
  const afterFacts = {
    'Installed Brain': installedVer ? `v${installedVer}` : 'unknown',
    'Latest Published': blockedReason
      ? `skipped (${blockedReason})`
      : latestVersion ? `v${latestVersion} (${published?.source || 'remote'})` : 'offline / unreachable',
    'Update Available': updateAvailable ? `yes (v${latestVersion})` : (blockedReason ? 'policy-blocked' : 'no (current)'),
  };

  const receipt = receiptsFile ? recordReceipt(receiptsFile, buildReceipt({
    action: 'update-check',
    title: 'Check for RuvNet Brain updates',
    ok: !error,
    expectChange: false,
    before: { 'Installed Brain': installedVer ? `v${installedVer}` : 'unknown', 'Latest Published': 'not checked yet' },
    after: afterFacts,
    log: error || (blockedReason ? `Skipped: ${blockedReason}` : latestVersion ? `Checked ${published.source}: v${latestVersion}` : 'Offline or unreachable'),
    undoHow: 'Read-only check; nothing on disk was modified.',
  })) : null;

  return {
    ok: !error,
    checkedAt,
    installedVersion: installedVer,
    latestVersion,
    source: published?.source || null,
    blockedReason,
    updateAvailable,
    error,
    receipt,
    inventory: beforeInv,
  };
}

// ── Feedback capture + pre-filled GitHub Issue link ─────────────────────────────────────────────
const FEEDBACK_CATEGORIES = new Set(['idea', 'bug', 'question', 'praise']);
const FEEDBACK_PERSONAS = new Set(['novice', 'builder', 'engineer']);

export function buildFeedbackIssueUrl({ category = 'idea', persona = 'novice', message = '', page = 'console' } = {}) {
  const catLabel = { idea: 'Suggestion', bug: 'Bug', question: 'Question', praise: 'Feedback' }[category] || 'Feedback';
  const title = `[${catLabel}] ${truncateText(message, 72)}`;
  const bodyLines = [
    `Submitted from: RuvNet Brain ${page === 'explainer' ? 'Explainer' : 'Onboarding Console'}`,
    `Category: ${catLabel}`,
    `Perspective: ${persona}`,
    '',
    '### Details',
    String(message || '').trim(),
  ].join('\n');
  const params = new URLSearchParams({
    title,
    body: bodyLines,
  });
  return `${GITHUB_ISSUES_URL}?${params.toString()}`;
}

export function recordFeedback({ cacheRoot, receiptsFile, body = {} } = {}) {
  const rawMsg = typeof body.message === 'string' ? body.message.trim() : '';
  if (rawMsg.length < 3) {
    return { ok: false, status: 400, error: 'Please write at least a few words of feedback before submitting.' };
  }
  const message = rawMsg.slice(0, 2000);
  const category = FEEDBACK_CATEGORIES.has(body.category) ? body.category : 'idea';
  const persona = FEEDBACK_PERSONAS.has(body.persona) ? body.persona : 'novice';
  const page = body.page === 'explainer' ? 'explainer' : 'console';
  const savedAt = new Date().toISOString();
  const id = crypto.randomBytes(6).toString('hex');

  const MAX_FEEDBACK_ROWS = 200;
  const feedbackFile = path.join(cacheRoot, 'feedback-submissions.jsonl');
  fs.mkdirSync(path.dirname(feedbackFile), { recursive: true });
  const row = { id, savedAt, category, persona, page, message };
  fs.appendFileSync(feedbackFile, `${JSON.stringify(row)}\n`, 'utf8');
  try {
    const lines = fs.readFileSync(feedbackFile, 'utf8').trim().split('\n').filter(Boolean);
    if (lines.length > MAX_FEEDBACK_ROWS) {
      fs.writeFileSync(feedbackFile, `${lines.slice(-MAX_FEEDBACK_ROWS).join('\n')}\n`, 'utf8');
    }
  } catch { /* best-effort bounded rotation */ }

  const githubIssueUrl = buildFeedbackIssueUrl({ category, persona, message, page });
  const receipt = receiptsFile ? recordReceipt(receiptsFile, buildReceipt({
    action: 'feedback',
    title: `Saved ${category} feedback`,
    ok: true,
    expectChange: false,
    before: { Feedback: 'not saved' },
    after: { Feedback: `saved locally (${id})` },
    log: truncateText(message, 120),
    undoHow: `Local note appended to ~/.cache/ruvnet-brain/feedback-submissions.jsonl.`,
  })) : null;

  return {
    ok: true,
    id,
    savedAt,
    savedPath: '~/.cache/ruvnet-brain/feedback-submissions.jsonl',
    githubIssueUrl,
    receipt,
  };
}

// ── Question Compass + Browse All Guides Catalog (500 Gold Questions + 14 Flagship Concepts) ──
const ENGINE_LABELS = Object.freeze({
  ruvector: 'RuVector',
  ruflo: 'Ruflo',
  agentdb: 'AgentDB',
  metaharness: 'MetaHarness',
  cognitum: 'Cognitum',
  'ruvnet-brain': 'RuvNet Brain',
  ruvnet: 'RuvNet Stack',
  specialized: 'Specialized',
});

const ENGINE_ORDER = Object.freeze([
  'ruvector',
  'ruflo',
  'agentdb',
  'metaharness',
  'cognitum',
  'ruvnet-brain',
  'ruvnet',
  'specialized',
]);

const FLAGSHIP_STARTER_CONCEPT_IDS = new Set([
  'ruvnet-architecture',
  'ruflo',
  'rvf',
  'agentdb',
  'metaharness',
]);

function normalizeCatalogEngine(repo) {
  const r = String(repo || '').toLowerCase().trim();
  if (!r) return 'specialized';
  if (r === 'cognitum' || r.startsWith('cognitum-')) return 'cognitum';
  if (ENGINE_LABELS[r]) return r;
  return 'specialized';
}

let askCatalogCache = null;

function loadAskCatalogBase() {
  if (askCatalogCache) return askCatalogCache;
  const conceptItems = [];
  for (const [conceptId, entry] of GOLD_BANK_INDEX.byConceptDefault.entries()) {
    const guide = CONCEPT_GUIDE_BOOK.find((g) => g.id === conceptId);
    const repo = String(entry.primaryRepo || guide?.repo || 'ruvnet');
    const title = guide?.title || entry.conceptName || conceptId;
    const summary = truncateText(stripMarkdownForProse(entry.eli15 || ''), 165);
    conceptItems.push({
      id: `concept:${conceptId}`,
      kind: 'concept',
      conceptId,
      question: String(entry.question || `What is ${entry.conceptName}?`),
      title: String(title),
      matchedRepo: repo,
      engine: normalizeCatalogEngine(repo),
      category: 'Flagship Concepts',
      eli15Summary: summary,
      featured: FLAGSHIP_STARTER_CONCEPT_IDS.has(conceptId),
    });
  }

  const gqIdx = loadGoldQuestionsIndex();
  const questionItems = gqIdx.entries.map((e) => {
    const repo = String(e.matchedRepo || 'ruvnet-brain');
    return {
      id: String(e.id || ''),
      kind: 'question',
      conceptId: null,
      question: String(e.query || ''),
      title: String(e.title || ''),
      matchedRepo: repo,
      engine: normalizeCatalogEngine(repo),
      category: String(e.domain || e.category || 'Verified Guides'),
      eli15Summary: truncateText(stripMarkdownForProse(e.simple || ''), 165),
      featured: false,
    };
  });

  const items = [...conceptItems, ...questionItems];
  const countsByEngine = new Map();
  for (const it of items) {
    countsByEngine.set(it.engine, (countsByEngine.get(it.engine) || 0) + 1);
  }
  const engines = ENGINE_ORDER
    .filter((id) => countsByEngine.has(id))
    .map((id) => ({ id, label: ENGINE_LABELS[id], count: countsByEngine.get(id) }));

  askCatalogCache = {
    totalCount: items.length,
    conceptCount: conceptItems.length,
    questionCount: questionItems.length,
    engines,
    items,
  };
  return askCatalogCache;
}

function scoreCatalogItem(item, queryLower, tokens) {
  const q = item.question.toLowerCase();
  const t = item.title.toLowerCase();
  const r = item.matchedRepo.toLowerCase();
  const c = item.category.toLowerCase();
  const s = item.eli15Summary.toLowerCase();
  const allText = `${q} ${t} ${r} ${c} ${s}`;

  let score = item.kind === 'concept' ? 4 : 0;
  if (q.includes(queryLower)) score += 32;
  if (t.includes(queryLower)) score += 24;
  if (r === queryLower || r.includes(queryLower)) score += 20;
  if (c.includes(queryLower)) score += 10;
  if (s.includes(queryLower)) score += 6;

  let matchedTokens = 0;
  for (const tok of tokens) {
    if (!allText.includes(tok)) continue;
    matchedTokens++;
    if (q.includes(tok)) score += 9;
    if (t.includes(tok)) score += 7;
    if (r.includes(tok)) score += 7;
    if (c.includes(tok)) score += 3;
    if (s.includes(tok)) score += 2;
  }

  if (tokens.length > 0 && matchedTokens === 0) return -1;
  if (tokens.length >= 2 && matchedTokens === tokens.length) score += 16;
  else if (tokens.length >= 3 && matchedTokens < Math.ceil(tokens.length * 0.5)) return -1;

  return score;
}

export function getAskCatalog({ q = '', repo = '', limit = null } = {}) {
  const base = loadAskCatalogBase();
  const repoFilter = String(repo || '').trim().toLowerCase();
  const queryClean = String(q || '').trim().toLowerCase();
  const tokens = queryClean
    .split(/[^a-z0-9.+-]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);

  let pool = base.items;
  if (repoFilter && repoFilter !== 'all') {
    pool = pool.filter((it) => {
      if (it.engine === repoFilter) return true;
      if (it.matchedRepo.toLowerCase() === repoFilter) return true;
      if (repoFilter === 'cognitum' && it.matchedRepo.toLowerCase().startsWith('cognitum')) return true;
      return false;
    });
  }

  let ranked;
  if (queryClean.length >= 2) {
    const scored = [];
    for (let i = 0; i < pool.length; i++) {
      const it = pool[i];
      const sc = scoreCatalogItem(it, queryClean, tokens);
      if (sc > 0) scored.push({ it, sc, idx: i });
    }
    scored.sort((a, b) => (b.sc - a.sc) || (a.idx - b.idx));
    ranked = scored.map((x) => x.it);
  } else {
    ranked = pool;
  }

  const maxLimit = Number.isFinite(Number(limit)) && Number(limit) > 0
    ? Math.min(Number(limit), 1000)
    : null;
  const items = maxLimit ? ranked.slice(0, maxLimit) : ranked;

  return {
    ok: true,
    totalCount: base.totalCount,
    conceptCount: base.conceptCount,
    questionCount: base.questionCount,
    matchedCount: ranked.length,
    engines: base.engines,
    items,
  };
}

export function suggestAskCatalog({ q = '', repo = '', limit = 5 } = {}) {
  const queryClean = String(q || '').trim();
  const safeLimit = Number.isFinite(Number(limit)) && Number(limit) > 0
    ? Math.min(Number(limit), 20)
    : 5;
  if (queryClean.length < 2) {
    const base = loadAskCatalogBase();
    const repoFilter = String(repo || '').trim().toLowerCase();
    const featured = base.items.filter((it) => it.featured && (!repoFilter || repoFilter === 'all' || it.engine === repoFilter || it.matchedRepo.toLowerCase() === repoFilter));
    const fallbackPool = featured.length >= safeLimit
      ? featured
      : [...featured, ...base.items.filter((it) => !it.featured && (!repoFilter || repoFilter === 'all' || it.engine === repoFilter || it.matchedRepo.toLowerCase() === repoFilter))];
    return {
      ok: true,
      query: queryClean,
      totalCount: base.totalCount,
      matchedCount: fallbackPool.length,
      items: fallbackPool.slice(0, safeLimit),
    };
  }
  const cat = getAskCatalog({ q: queryClean, repo, limit: safeLimit });
  return {
    ok: true,
    query: queryClean,
    totalCount: cat.totalCount,
    matchedCount: cat.matchedCount,
    items: cat.items,
  };
}
