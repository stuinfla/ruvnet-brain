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

const GOLD_BANK_CONCEPT_MATCHERS = Object.freeze([
  { conceptId: 'dynamic-mincut', test: /\b(?:dynamic\s+min[- ]?cut|min[- ]?cut|stoer[- ]?wagner|witness\s*tree)\b/i },
  { conceptId: 'ewc-plus-plus', test: /\bewc(?:\+\+)?(?=$|[^a-z0-9])|\belastic\s+weight\s+consolidation\b|\bcatastrophic\s+forgetting\b/i },
  { conceptId: 'sona', test: /\bsona\b|\bself[- ]optimizing\s+neural\s+architecture\b/i },
  { conceptId: 'rabitq', test: /\brabitq\b|\b1[- ]bit\s+(?:binary\s+)?quantiz/i },
  { conceptId: 'rvf', test: /\brvf\b|\.rvf\b|\bruvector\s+format\b/i },
  { conceptId: 'hnsw', test: /\bhnsw\b|\bhierarchical\s+navigable\s+small\s+world\b/i },
  { conceptId: 'agentdb', test: /\bagentdb\b|\bagent\s*db\b/i },
  { conceptId: 'metaharness', test: /\bmeta[- ]?harness\b/i },
  { conceptId: 'aimds', test: /\baimds\b|\baidefence\b|\bprompt\s+injection\s+defense\b/i },
  { conceptId: 'ruflo', test: /\bruflo\b|\bclaude[- ]?flow\b/i },
]);

const GOLD_BANK_INDEX = (() => {
  const byConceptAndShape = new Map();
  const byConceptDefault = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(GOLD_BANK_PATH, 'utf8'));
    const entries = Array.isArray(raw?.entries) ? raw.entries : [];
    for (const entry of entries) {
      if (!entry?.conceptId || !entry?.shapeKey) continue;
      byConceptAndShape.set(`${entry.conceptId}::${entry.shapeKey}`, entry);
      if (entry.shapeKey === 'what-is-it' || !byConceptDefault.has(entry.conceptId)) {
        byConceptDefault.set(entry.conceptId, entry);
      }
    }
  } catch {
    // Bank is optional if absent in synthetic fixtures.
  }
  return { byConceptAndShape, byConceptDefault };
})();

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
    eli15: 'MetaHarness acts like a smart traffic cop for AI models: easy jobs go to fast, cheap models, and expensive frontier models only step in when a check fails — stretching your subscription 3× to 5×.',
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
});

const CONCEPT_GUIDE_BOOK = Object.freeze([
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
    relatedRepos: ['agentdb', 'ruvector', 'ruflo'],
    test: /\b(?:agentdb|agenticdb|reflexion[\s-]+episode|explainable\s+recall|episodic\s+memory)\b/i,
    title: 'AgentDB — Persistent Cognitive & Episodic Memory Across Sessions',
    diagramTarget: 'AgentDB Memory',
    packageOrRepo: 'npm: agentdb · Rust: crates/ruvector-core/src/agenticdb.rs',
    starterCommand: 'ruflo memory store --key "arch-note" --value "Use RVF + AgentDB" --namespace project',
    eli15: 'AgentDB is your AI’s structured long-term memory across separate chats. While .rvf files store portable vector knowledge, AgentDB remembers past wins and failures as episodic memories, tracks how facts link together via causal graphs, and explains why a memory was recalled.',
    builder: 'Use agentdb (and ruflo .swarm/memory.db) for persistent cross-session episodes, learned skills, and causal recall paired with a real semantic embedder (never rely on hash placeholders in production).',
    technical: 'Tracks ReflexionEpisode, PolicyMemoryStore, causal edges, and WitnessLog (crates/ruvector-core/src/agenticdb.rs, agentdb docs/architecture/BACKENDS.md and GNN_LEARNING.md).',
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
    eli15: 'MetaHarness acts like a smart traffic cop and test bench for your AI harness. Easy coding tasks go to fast, inexpensive models while expensive frontier models only step in if verification fails — stretching usage limits 3× to 5× without swapping your foundation model, and gating prompt/scaffolding tweaks behind replayable frozen benchmarks.',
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
    relatedRepos: ['ruvector', 'ruflo'],
    test: /\b(?:prime[\s-]*radiant|sheaf[\s-]*laplacian|coherence\s+(?:gating|gate|energy))\b/i,
    title: 'Prime-Radiant — Sheaf-Laplacian Coherence & Anti-Hallucination Gating',
    diagramTarget: 'Prime-Radiant Gate',
    packageOrRepo: 'Rust: crates/prime-radiant · crates/cognitum-gate-kernel',
    starterCommand: 'cargo add prime-radiant',
    eli15: 'Standard similarity search can pull back two paragraphs that sound relevant individually yet contradict each other. Prime-Radiant measures structural consistency across facts using sheaf-Laplacian energy and pairs with Cognitum Gate to issue Permit, Defer, or Deny verdicts before an AI hallucinates or acts on poisoned memory.',
    builder: 'Use crates/prime-radiant, crates/cognitum-gate-kernel, and crates/ruvector-memory-admission to detect contradictions and screen untrusted memory writes before they pollute agent context.',
    technical: 'Computes sheaf-Laplacian coherence energy (crates/prime-radiant/README.md, docs/adr/ADR-014-coherence-engine.md) and anytime-valid Permit/Defer/Deny receipts across cognitum-gate-kernel and ruvector-coherence.',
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

function matchNoviceCardForQuestion(question, availableList = [], { kbDir, repoRoot } = {}) {
  const cards = loadNoviceCardsCached({ kbDir, repoRoot });
  if (!cards.length) return null;
  const qTokens = contentTokens(question);
  if (qTokens.length < 2) return null;
  const avail = new Set((availableList || []).map((r) => String(r).toLowerCase()));
  let best = null;
  for (const card of cards) {
    if (avail.size && !avail.has(card.repo.toLowerCase())) continue;
    let overlap = 0;
    for (const t of qTokens) if (card.tokenSet.has(t)) overlap++;
    const coverage = overlap / qTokens.length;
    const isCurated = card.category && card.category !== 'capability';
    const score = overlap + (isCurated ? 0.5 : 0) + coverage;
    if (overlap >= 2 && coverage >= 0.4 && (!best || score > best.score)) {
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

function extractMetaEntryAtOffset(buf, pos, repo) {
  const start = Math.max(0, pos - 40);
  const end = Math.min(buf.length, pos + 2048);
  const chunk = buf.subarray(start, end).toString('utf8');
  const m = chunk.match(/\{"path":"([^"]+)","kind":"([^"]+)","title":"((?:\\.|[^"\\]){0,240})"[^}]*?"preview":"((?:\\.|[^"\\]){1,1000})"/);
  if (!m) return null;
  let preview = m[4];
  let title = m[3];
  try { preview = JSON.parse(`"${m[4]}"`); } catch { preview = m[4].replace(/\\n/g, ' ').replace(/\\"/g, '"'); }
  try { title = JSON.parse(`"${m[3]}"`); } catch { /* keep raw */ }
  return {
    kind: m[2] === 'source' ? 'code' : (m[2] === 'adr' ? 'adr' : 'doc'),
    repo,
    path: `${repo}/${m[1]}`,
    title: title || path.basename(m[1]),
    snippet: truncateText(stripMarkdownForProse(preview), 200),
  };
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
              push({
                kind: e.kind === 'source' ? 'code' : (e.kind === 'adr' ? 'adr' : 'doc'),
                repo,
                path: `${repo}/${e.path}`,
                title: e.title || path.basename(e.path),
                snippet: truncateText(stripMarkdownForProse(e.preview), 200),
              });
              if (found.length >= 3) break;
            }
          }
          if (found.length >= 3) break;
        }
        if (!found.length) {
          const fallback = entries.find((e) => e.kind === 'source') || entries[0];
          if (fallback) {
            push({
              kind: fallback.kind === 'source' ? 'code' : 'doc',
              repo,
              path: `${repo}/${fallback.path}`,
              title: fallback.title || path.basename(fallback.path),
              snippet: truncateText(stripMarkdownForProse(fallback.preview), 200),
            });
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
          const cand = {
            kind: m[2] === 'source' ? 'code' : 'doc',
            repo,
            path: `${repo}/${m[1]}`,
            title: m[3] || path.basename(m[1]),
            snippet: truncateText(stripMarkdownForProse(m[4].replace(/\\n/g, ' ').replace(/\\"/g, '"')), 200),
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
    citations = [
      {
        kind: exactGem.category === 'buried-gem' ? 'crate' : 'repo',
        repo: exactGem.parentRepo,
        path: exactGem.citationPath,
        title: exactGem.name,
        snippet: stripMarkdownForProse(exactGem.technical),
      },
      ...collectPrimerAndMetaCitations({ repo: matchedRepo, kbDir, repoRoot, cardsMap }),
    ].slice(0, 4);
  } else {
    const goldHit = matchGoldBankEntry(cleanQuestion);
    const conceptGuide = matchConceptGuide(cleanQuestion, availableList);
    if (goldHit) {
      const ge = goldHit.entry;
      matchConfidence = 'gold-bank';
      questionShape = goldHit.questionShape;
      matchedRepo = ge.primaryRepo;
      matchedRepos = [...new Set([ge.primaryRepo, ...(ge.relatedRepos || [])])].slice(0, 4);
      title = conceptGuide?.title || `${ge.conceptName} — ${ge.primaryRepo}`;
      eli15Summary = stripMarkdownForProse(ge.eli15);
      builderAnswer = stripMarkdownForProse(ge.builder);
      builderSummary = builderAnswer;
      goodVsBad = ge.goodVsBad || null;
      whenToUse = Array.isArray(ge.whenToUse) ? ge.whenToUse : null;
      whenToSkip = Array.isArray(ge.whenToSkip) ? ge.whenToSkip : null;
      whereInApp = ge.whereInApp ? stripMarkdownForProse(ge.whereInApp) : null;
      starterCode = ge.starterCode || null;
      verifiedCitations = Array.isArray(ge.verifiedCitations) ? ge.verifiedCitations : [];
      svgDiagram = typeof ge.svgDiagram === 'string' && ge.svgDiagram.trim().startsWith('<svg')
        ? ge.svgDiagram
        : null;
      technicalSummary = [
        whereInApp ? `Architecture placement: ${whereInApp}` : null,
        builderAnswer,
        verifiedCitations.length
          ? `Verified sources: ${verifiedCitations.map((c) => `${c.repo}/${c.path}`).join(', ')}.`
          : null,
      ].filter(Boolean).join(' ');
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
      eli15Summary = stripMarkdownForProse(conceptGuide.eli15);
      builderSummary = stripMarkdownForProse(conceptGuide.builder);
      technicalSummary = [
        conceptGuide.packageOrRepo ? `Surface: ${conceptGuide.packageOrRepo}.` : null,
        stripMarkdownForProse(conceptGuide.technical),
      ].filter(Boolean).join(' ');
      starterCommand = conceptGuide.starterCommand;
      diagramTarget = conceptGuide.diagramTarget || null;
      citations = collectPrimerAndMetaCitations({
        repo: matchedRepo,
        kbDir,
        repoRoot,
        cardsMap,
        citationHints: conceptGuide.citationHints || [],
      });
    } else {
      const cardHit = answerFromCards(cleanQuestion, cardsDir, { allowGuideAnswers: true, k: 1 });
      const routedForNamed = routeReposFromCards(cleanQuestion, cardsDir, availableList, { limit: 4 });
      const hasExplicitSingleRepo = (routedForNamed.namedRepos?.length || 0) === 1;
      const noviceHit = !cardHit.hit
        ? matchNoviceCardForQuestion(cleanQuestion, availableList, { kbDir, repoRoot })
        : null;
      const useNoviceHit = Boolean(
        noviceHit && (!hasExplicitSingleRepo || noviceHit.card.repo === routedForNamed.namedRepos[0]),
      );
      const routed = (cardHit.hit || useNoviceHit) ? { repos: [] } : routedForNamed;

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
        starterCommand = REPO_GUIDE_BOOK[matchedRepo]?.starterCommand || `search_ruvnet: "How do I use ${matchedRepo}?"`;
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
        builderSummary = 'Try asking about Dynamic MinCut, RuVector (.rvf vector search), AgentDB (cross-session memory), Ruflo (multi-agent swarms), MetaHarness (3×–5× model routing), AIMDS (guardrails), or Agentic QE (automated tests).';
        technicalSummary = 'Abstained after deterministic concept-guide, card-lane, and novice-card checks found insufficient evidence in kb/capability-cards.md and novice-translator.passages.jsonl.';
        starterCommand = null;
        citations = [];
      }
    }
  }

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
    eli15Summary,
    builderSummary,
    builderAnswer: builderAnswer ?? builderSummary,
    technicalSummary,
    goodVsBad,
    whenToUse,
    whenToSkip,
    whereInApp,
    starterCode,
    starterCommand,
    verifiedCitations,
    svgDiagram,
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
