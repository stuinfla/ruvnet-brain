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
import { spawn, spawnSync } from 'node:child_process';
import { answerFromCards, loadCards, parseCards, routeReposFromCards } from '../kb/card-lane.mjs';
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
} = {}) {
  const abstain = matchConfidence === 'honest-abstain';
  const targetTitle = abstain
    ? 'Outside RuvNet'
    : (REPO_GUIDE_BOOK[matchedRepo]?.diagramTarget || (matchedRepo ? `${matchedRepo}` : 'RuvNet Stack'));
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

function extractRepresentativeMetaCitation(metaPath, repo) {
  let stat;
  try {
    stat = fs.statSync(metaPath);
  } catch {
    return null;
  }
  const cacheKey = `${metaPath}:${stat.mtimeMs}`;
  if (META_CITATION_CACHE.has(cacheKey)) return META_CITATION_CACHE.get(cacheKey);

  let found = null;
  try {
    if (stat.size <= 512 * 1024) {
      const meta = readJsonSafe(metaPath);
      if (meta?.entries && typeof meta.entries === 'object') {
        const entries = Object.values(meta.entries);
        const src = entries.find((e) => e?.path && e?.preview && e.kind === 'source')
          || entries.find((e) => e?.path && e?.preview);
        if (src) {
          found = {
            kind: src.kind === 'source' ? 'code' : 'doc',
            repo,
            path: `${repo}/${src.path}`,
            title: src.title || path.basename(src.path),
            snippet: truncateText(src.preview, 200),
          };
        }
      }
    } else {
      // Fast bounded read (first 512 KB) so 10-20 MB meta files resolve in a few ms without full parse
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
            snippet: truncateText(m[4].replace(/\\n/g, ' ').replace(/\\"/g, '"'), 200),
          };
          if (m[2] === 'source') { found = cand; break; }
          if (!fallback) fallback = cand;
        }
        if (!found) found = fallback;
      }
    }
  } catch {
    found = null;
  }
  META_CITATION_CACHE.set(cacheKey, found);
  return found;
}

function collectPrimerAndMetaCitations({ repo, kbDir, repoRoot, cardsMap }) {
  const citations = [];
  if (!repo) return citations;

  const cardText = cardsMap?.get(repo.toLowerCase());
  if (cardText) {
    citations.push({
      kind: 'card',
      repo,
      path: `${repo}/CARD/${repo}-card`,
      title: `${repo} capability card`,
      snippet: truncateText(cardText, 210),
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
      citations.push({
        kind: 'primer',
        repo,
        path: `kb/${repo}-primer.md`,
        title: `${repo} architecture primer`,
        snippet: truncateText(lines.slice(0, 3).join(' '), 220),
      });
      break;
    }
  }

  if (kbDir) {
    const metaCitation = extractRepresentativeMetaCitation(path.join(kbDir, `${repo}.meta.json`), repo);
    if (metaCitation) citations.push(metaCitation);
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
  let technicalSummary = '';
  let starterCommand = null;
  let citations = [];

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
      snippet: item.technical,
    }));
  } else if (exactGem) {
    matchConfidence = 'card-hit';
    matchedRepo = exactGem.store || exactGem.parentRepo.toLowerCase();
    matchedRepos = [matchedRepo];
    title = `${exactGem.name} (${exactGem.parentRepo})`;
    eli15Summary = exactGem.eli15;
    builderSummary = `${exactGem.eli15} Located in ${exactGem.parentRepo} (${exactGem.citationPath}).`;
    technicalSummary = `${exactGem.technical} Source path: ${exactGem.citationPath}. Upstream: ${exactGem.url}.`;
    starterCommand = exactGem.installOrExplore || null;
    citations = [
      {
        kind: exactGem.category === 'buried-gem' ? 'crate' : 'repo',
        repo: exactGem.parentRepo,
        path: exactGem.citationPath,
        title: exactGem.name,
        snippet: exactGem.technical,
      },
      ...collectPrimerAndMetaCitations({ repo: matchedRepo, kbDir, repoRoot, cardsMap }),
    ].slice(0, 4);
  } else {
    const cardHit = answerFromCards(cleanQuestion, cardsDir, { allowGuideAnswers: true, k: 1 });
    const routed = cardHit.hit
      ? { repos: [] }
      : routeReposFromCards(cleanQuestion, cardsDir, availableList, { limit: 4 });

    if (cardHit.hit) {
      matchedRepo = cardHit.repo;
      matchedRepos = [...new Set([cardHit.repo, ...(routed.repos || [])])].slice(0, 4);
      matchConfidence = 'card-hit';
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

    if (matchedRepo) {
      const guide = REPO_GUIDE_BOOK[matchedRepo.toLowerCase()];
      const cardBody = cardsMap.get(matchedRepo.toLowerCase()) || cardHit?.text || '';
      const cleanCard = cardBody.replace(/\(Auto-derived from[\s\S]*?\)\s*$/i, '').trim();
      const firstSentence = cleanCard.split(/(?<=[.!?])\s+/)[0] || cleanCard;

      title = guide?.title || `${matchedRepo} — RuvNet Capability`;
      eli15Summary = guide?.eli15
        || `${matchedRepo} helps you ${truncateSentence(firstSentence, 240).replace(/^[^a-z0-9]+/i, '')}`;
      builderSummary = guide?.builder
        || truncateSentence(cleanCard, 280);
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
    } else {
      matchConfidence = 'honest-abstain';
      title = 'Outside the RuvNet Corpus (Honest Abstain)';
      eli15Summary = 'I didn’t find a confident match for that in RuvNet’s open-source repos, recipes, or talks — and RuvNet Brain is designed to say “I don’t know” rather than guess.';
      builderSummary = 'Try asking about RuVector (.rvf vector search), AgentDB (cross-session memory), Ruflo (multi-agent swarms), MetaHarness (3×–5× model routing), AIMDS (guardrails), or Agentic QE (automated tests).';
      technicalSummary = 'Abstained after deterministic card-lane overlap and route checks found insufficient evidence in kb/capability-cards.md and data/whats-new.json.';
      starterCommand = null;
      citations = [];
    }
  }

  const diagram = buildAskDiagramSvg({
    matchedRepo,
    matchConfidence,
    eli15: eli15On,
    tier: 1,
    citationsCount: citations.length,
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
    title,
    eli15Summary,
    builderSummary,
    technicalSummary,
    starterCommand,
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

  const feedbackFile = path.join(cacheRoot, 'feedback-submissions.jsonl');
  fs.mkdirSync(path.dirname(feedbackFile), { recursive: true });
  const row = { id, savedAt, category, persona, page, message };
  fs.appendFileSync(feedbackFile, `${JSON.stringify(row)}\n`, 'utf8');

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
