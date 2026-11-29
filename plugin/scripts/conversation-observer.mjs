#!/usr/bin/env node
// conversation-observer.mjs — Proactive Cross-Host Multi-Turn Conversation Observer (ADR-040 / DDD-0004).
//
// WHY THIS EXISTS: Single-turn prompt matchers miss architectural themes that build across multiple
// back-and-forth turns — or across hosts (Claude Code -> Codex -> Antigravity) inside the same project.
// HAND-ROLLED: lightweight multi-turn keyword observer that ONLY recommends RuvNet tools, never implements them. REAL TOOL: agentic-qe
//
// HARDENED ANTI-NAG, DIAL-RESPECTING & PRIVACY CONTRACT (SILENCE BY DEFAULT):
//   1. ZERO plaintext prompt persistence: state stores ONLY closed-vocabulary architectural signal
//      tags (e.g. `A:conv-vector-scale`) + timestamps — never raw user prompts, secrets, or PII.
//   2. Cross-host project continuity: merges a project-scoped tag window (`project-<cwdHash>.json`,
//      4-hour TTL) with the session window so switching Claude Code <-> Codex <-> Antigravity in
//      the same project carries multi-turn awareness seamlessly.
//   3. Bound to the ONE unified 5-level Advocacy Dial (`0=Off, 1=Minimal, 2=Balanced, 3=Helpful, 4=Proactive`):
//      - Level 0 or 1: 100% silent — never pushes anything on people who don't want it.
//      - Level 2 (default): 5-turn cooldown, max 1 offer/session.
//      - Level 3: 3-turn cooldown, max 1 offer/session.
//      - Level 4: 2-turn cooldown, up to 2 offers/session.
//   4. Warm, non-pushy offer format: every suggestion starts with an optional plain-English 1-paragraph
//      concept explanation + a direct RuvNet Brain Console (`/rnbc`) Living Atlas / Visual Guide link
//      so users can see interactive visuals & explainer videos outside a cramped terminal.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readStdinBounded, isHarnessGenerated } from './hook-input.mjs';
import { loadOutcomes, OUTCOMES_PATH, ACTIONS } from './advocacy-outcomes.mjs';
import { isDirectInvocation } from './entrypoint.mjs';

export const MAX_WINDOW_TURNS = 8;
export const DEFAULT_COOLDOWN_TURNS = 5;
export const MIN_TURNS_FOR_OBSERVATION = 2;
export const PROJECT_WINDOW_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours cross-host continuity
export const CONSOLE_BASE_URL = 'http://127.0.0.1:7411';

const TRIVIAL_PROMPT_RE = /^(?:ok(?:ay)?|yes|no|yep|nope|sure|thanks?|thx|cool|great|nice|got it|go ahead|do it|continue|commit(?:\s+and\s+push)?|push\s+it|git\s+\w+|run\s+tests?|looks?\s+good|lgtm|approved?|ship\s+it|done)[.!?\s]*$/i;

/**
 * Normalize the user's proactivity setting into 3 clean human buckets:
 *   - 'off'  (or 0):   100% silent — never pushes anything on people who don't want it.
 *   - 'low'  (or 1-2): Subtle/occasional — 5-turn cooldown, max 1 gentle offer/session + /rnbc visual guide link.
 *   - 'high' (or 3-5): Proactive partner — 2-turn cooldown, up to 2 offers/session + active compute-bounded Ruflo offers.
 */
export function normalizeProactivityTier(value) {
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    if (s === 'off' || s === '0' || s === '1' || s === 'none') return 'off';
    if (s === 'low' || s === 'subtle' || s === 'minimal' || s === 'balanced' || s === 'important-only' || s === '2' || s === '3') return 'low';
    if (s === 'high' || s === 'proactive' || s === 'helpful' || s === 'all' || s === '4' || s === '5') return 'high';
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return 'low';
  if (n <= 1) return 'off';
  if (n <= 3) return 'low';
  return 'high';
}

export function observerPolicyForDial(level) {
  const tier = normalizeProactivityTier(level);
  if (tier === 'off') return { tier, enabled: false, cooldownTurns: Infinity, maxOffersPerSession: 0 };
  if (tier === 'low') return { tier, enabled: true, cooldownTurns: 5, maxOffersPerSession: 1 };
  return { tier, enabled: true, cooldownTurns: 2, maxOffersPerSession: 2 };
}

function readAdvocacyDialLevel(env = process.env) {
  if (env.RUVNET_ADVOCACY_LEVEL !== undefined) return normalizeProactivityTier(env.RUVNET_ADVOCACY_LEVEL);
  const settingsFile = env.RUVNET_SETTINGS_FILE || path.join(os.homedir(), '.config', 'ruvnet-brain', 'settings.json');
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    const val = raw?.settings?.advocacy ?? raw?.advocacy;
    if (val !== undefined) return normalizeProactivityTier(val);
  } catch { /* default high */ }
  return 'high';
}

export const CONVERSATION_PATTERNS = [
  {
    id: 'conv-vector-scale',
    findingId: 'conversation-observer:vector-scale',
    tool: 'ruvector / rulake',
    concept: 'memory',
    dimensionA: /\b(vector\s+(?:index|store|search|db|database)|embeddings?|hnsw|semantic\s+search|rag\s+pipeline|pinecone|qdrant|chroma|pgvector)\b/i,
    dimensionB: /\b(slow|latency|ram|memory\s+limit|ssd|on\s+disk|billion|million|cache|repeat(?:ed|ing)\s+quer|scale|scaling|bill|cost)\b/i,
    explanation: 'Hey, we think RuVector (RVF) + RuLake could help here — totally optional. Instead of paying for a separate hosted vector database server and hitting latency on repeated queries, RVF packs an HNSW/DiskANN vector index into a single local binary file right on disk (sub-millisecond lookups, zero server ops), and RuLake sits in front as a semantic read cache so similar repeat questions answer instantly.',
    nextAction: 'Ask `search_ruvnet` for `ruvector RVF HNSW` or `rulake` for drop-in examples.',
    undo: 'Skip anytime, or dial down proactivity in `/rnbc`.',
  },
  {
    id: 'conv-agent-coordination',
    findingId: 'conversation-observer:agent-coordination',
    tool: 'ruflo',
    concept: 'teamwork',
    dimensionA: /\b(multi[- ]agent|several\s+(?:coding\s+)?agents|subagents?|agent\s+swarm|parallel\s+agents|coding\s+agents|llm\s+agents)\b/i,
    dimensionB: /\b(drift|conflict|coordinat|handoff|overwrit|orchestrat|topology|consensus|out\s+of\s+sync)\b/i,
    explanation: 'Hey, we think Ruflo hierarchical swarm orchestration could help here — totally optional. When several coding agents work in parallel without a shared coordinator, they drift and overwrite each other; Ruflo puts one queen coordinator in charge of specialized workers with isolated scopes and shared AgentDB state so your machine fans out work cleanly up to its safe CPU/RAM ceiling.',
    nextAction: 'Run `ruflo swarm init --topology hierarchical` or ask `search_ruvnet` for `ruflo swarm`.',
    undo: 'Skip anytime, or dial down proactivity in `/rnbc`.',
  },
  {
    id: 'conv-session-memory',
    findingId: 'conversation-observer:session-memory',
    tool: 'agentdb / ruflo memory',
    concept: 'memory',
    dimensionA: /\b(coding\s+session|agent\s+session|context\s+window|compact(?:ion)?|across\s+sessions|claude\s+session|ai\s+memory|agent\s+memory)\b/i,
    dimensionB: /\b(forg[eo]t|lost\s+context|re-?explain|persist\s+(?:project\s+)?state|remember\s+(?:our\s+)?(?:decision|lesson)|checkpoint)\b/i,
    explanation: 'Hey, we think AgentDB (`ruflo memory`) could help here — totally optional. Rather than re-explaining architectural decisions every time a chat compacts or you switch between Claude Code, Codex, and Antigravity, AgentDB stores structured project checkpoints and distilled lessons locally in `.swarm/memory.db` and restores them automatically at SessionStart.',
    nextAction: 'Run `ruflo memory store --key project-state-current --value "..."` in your repo.',
    undo: 'Skip anytime, or dial down proactivity in `/rnbc`.',
  },
  {
    id: 'conv-quality-gates',
    findingId: 'conversation-observer:quality-gates',
    tool: 'agentic-qe',
    concept: 'teamwork',
    dimensionA: /\b(test\s+suite|unit\s+tests?|integration\s+tests?|qa\s+pipeline|qe\s+agents?|test\s+coverage)\b/i,
    dimensionB: /\b(flaky\s+tests?|coverage\s+gaps?|untested\s+paths?|blind\s+spots?|defect\s+predict|mutation\s+test)\b/i,
    explanation: 'Hey, we think Agentic QE could help here — totally optional. Instead of chasing flat line-coverage numbers while flaky tests hide real regressions, Agentic QE runs O(log n) sublinear coverage-gap analysis and defect prediction to pinpoint the exact high-risk untested code paths first.',
    nextAction: 'Ask `search_ruvnet` for `agentic-qe coverage gap analysis`.',
    undo: 'Skip anytime, or dial down proactivity in `/rnbc`.',
  },
  {
    id: 'conv-model-routing',
    findingId: 'conversation-observer:model-routing',
    tool: 'metaharness / agentic-flow',
    concept: 'smarter',
    dimensionA: /\b(llm\s+(?:call|api|cost|bill|routing)|model\s+(?:tier|routing)|anthropic|openrouter|gemini|token\s+(?:spend|cost|budget))\b/i,
    dimensionB: /\b(expensive|cost|bill|budget|cheap(?:er)?\s+model|tier(?:ed)?|escalat|fallback\s+model|route\s+easy)\b/i,
    explanation: 'Hey, we think MetaHarness / Agentic-Flow tiered model routing could help here — totally optional. Sending every routine lookup to a frontier model burns budget unnecessarily; MetaHarness routes straightforward steps to fast, low-cost tiers and escalates to heavy reasoning models only when complexity or verification demands it (often cutting spend 60%+ with zero quality loss).',
    nextAction: 'Ask `search_ruvnet` for `metaharness model routing`.',
    undo: 'Skip anytime, or dial down proactivity in `/rnbc`.',
  },
  {
    id: 'conv-llm-security',
    findingId: 'conversation-observer:llm-security',
    tool: 'aimds / guardrail',
    concept: 'security',
    dimensionA: /\b(llm\s+(?:input|app|agent)|ai\s+agent|untrusted\s+prompt|system\s+prompt)\b/i,
    dimensionB: /\b(prompt\s+injection|jailbreak|exfiltrat|guardrail|manipulation\s+defense)\b/i,
    explanation: 'Hey, we think AIMDS (AI Manipulation Defense System) could help here — totally optional. When an LLM app touches untrusted customer input or external tools, AIMDS adds lightweight inbound prompt-injection screening and outbound data-exfiltration guardrails right at the boundary before anything executes.',
    nextAction: 'Ask `search_ruvnet` for `aimds prompt injection`.',
    undo: 'Skip anytime, or dial down proactivity in `/rnbc`.',
  },
  {
    id: 'conv-cognitum-live',
    findingId: 'conversation-observer:cognitum-live',
    tool: 'cognitum-mcp',
    concept: 'security',
    dimensionA: /\b(cognitum|seed\s+device|seed\s+appliance|pi\.ruv\.io)\b/i,
    dimensionB: /\b(price|order|fleet\s+status|ota\s+update|ed25519|webhook\s+key|live\s+status|usage_list)\b/i,
    explanation: 'Hey, for live Cognitum Seed availability, fleet device status, OTA updates, or Ed25519 webhook signing keys, we recommend querying the hosted Cognitum MCP control plane (`catalog_browse`, `fleet_status`, `webhooks_public_key_list`) alongside local RuvNet Brain — static snapshots cover architecture, while Cognitum MCP holds live operational truth.',
    nextAction: 'Connect `https://api.cognitum.one/v1/mcp` or call `catalog_browse` / `fleet_status`.',
    undo: 'Skip anytime to stay strictly offline.',
  },
  {
    id: 'conv-sparc-workflow',
    findingId: 'conversation-observer:sparc-workflow',
    tool: 'sparc',
    concept: 'teamwork',
    dimensionA: /\b(spec(?:ification)?|architecture\s+plan|pseudocode|greenfield\s+app|new\s+feature\s+design)\b/i,
    dimensionB: /\b(step[- ]by[- ]step|structured\s+workflow|skipping\s+design|coding\s+too\s+early|scope\s+creep|disciplined\s+build)\b/i,
    explanation: 'Hey, we think SPARC (Specification → Pseudocode → Architecture → Refinement → Completion) could help here — totally optional. Instead of jumping straight into messy code and refactoring twice, SPARC locks a concise spec and architecture blueprint first so every coding step stays focused and testable.',
    nextAction: 'Ask `search_ruvnet` for `sparc methodology phases`.',
    undo: 'Skip anytime, or dial down proactivity in `/rnbc`.',
  },
  {
    id: 'conv-ruview-sensing',
    findingId: 'conversation-observer:ruview-sensing',
    tool: 'ruview',
    concept: 'security',
    dimensionA: /\b(wi-?fi\s+sensing|csi\s+signal|spatial\s+sensing|rf\s+sensing|occupancy\s+detection|pose\s+estimation)\b/i,
    dimensionB: /\b(without\s+cameras?|privacy[- ]preserving|through[- ]wall|edge\s+sensor|room\s+presence|real[- ]time\s+tracking)\b/i,
    explanation: 'Hey, we think RuView could help here — totally optional. RuView turns standard Wi-Fi Channel State Information (CSI) into real-time, camera-free spatial sensing and occupancy/pose awareness directly at the edge with zero video privacy risk.',
    nextAction: 'Ask `search_ruvnet` for `ruview wifi csi sensing`.',
    undo: 'Skip anytime, or dial down proactivity in `/rnbc`.',
  },
  {
    id: 'conv-qudag-security',
    findingId: 'conversation-observer:qudag-security',
    tool: 'qudag',
    concept: 'security',
    dimensionA: /\b(quantum[- ]resistant|post[- ]quantum|anonymous\s+messaging|peer[- ]to[- ]peer\s+dag|p2p\s+agent\s+network)\b/i,
    dimensionB: /\b(ml[- ]kem|ml[- ]dsa|zero[- ]trust|encrypted\s+routing|consensus|tamper[- ]proof|onion\s+routing)\b/i,
    explanation: 'Hey, we think QuDAG could help here — totally optional. QuDAG provides a quantum-resistant DAG messaging and consensus fabric (ML-KEM / ML-DSA) so distributed agents can coordinate anonymously and tamper-evidently without a central broker.',
    nextAction: 'Ask `search_ruvnet` for `qudag quantum resistant dag`.',
    undo: 'Skip anytime, or dial down proactivity in `/rnbc`.',
  },
  {
    id: 'conv-safla-learning',
    findingId: 'conversation-observer:safla-learning',
    tool: 'safla',
    concept: 'smarter',
    dimensionA: /\b(self[- ]improving\s+agent|feedback\s+loop|continuous\s+learning|sona|ewc\+\+|catastrophic\s+forgetting)\b/i,
    dimensionB: /\b(learn\s+from\s+mistakes|adapt\s+over\s+time|verdict|distill|consolidat|flywheel|get\s+smarter)\b/i,
    explanation: 'Hey, we think SAFLA (Self-Aware Feedback Loop Algorithm) could help here — totally optional. SAFLA closes the 4-step Retrieve → Judge → Distill → Consolidate loop (with EWC++ to prevent catastrophic forgetting) so your agents measurably improve from real outcomes instead of repeating past errors.',
    nextAction: 'Ask `search_ruvnet` for `safla self-aware feedback loop`.',
    undo: 'Skip anytime, or dial down proactivity in `/rnbc`.',
  },
];

function extractSignalTags(text) {
  const tags = [];
  for (const pat of CONVERSATION_PATTERNS) {
    if (pat.dimensionA.test(text)) tags.push(`A:${pat.id}`);
    if (pat.dimensionB.test(text)) tags.push(`B:${pat.id}`);
  }
  return tags;
}

function stateDir(env = process.env) {
  return env.RUVNET_BRAIN_STATE_DIR || path.join(os.homedir(), '.cache', 'ruvnet-brain', 'state');
}

function stateFileFor(prefix, key, env = process.env) {
  const hash = crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 16);
  return path.join(stateDir(env), 'conversation-observer', `${prefix}-${hash}.json`);
}

function sanitizeState(raw, now = Date.now(), ttlMs = null) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { turnCount: 0, lastSuggestedTurn: -999, suggestedIds: [], turns: [] };
  }
  const turns = Array.isArray(raw.turns)
    ? raw.turns
        .filter((t) => t && typeof t === 'object' && Array.isArray(t.tags))
        .filter((t) => !ttlMs || !Number.isFinite(t.ts) || (now - t.ts) <= ttlMs)
        .map((t) => ({
          turn: Number(t.turn) || 0,
          ts: Number.isFinite(t.ts) ? t.ts : now,
          tags: t.tags.filter((x) => typeof x === 'string'),
        }))
        .slice(-MAX_WINDOW_TURNS)
    : [];
  const suggestedIds = Array.isArray(raw.suggestedIds)
    ? raw.suggestedIds.filter((x) => typeof x === 'string')
    : [];
  return {
    turnCount: Number.isFinite(raw.turnCount) ? raw.turnCount : 0,
    lastSuggestedTurn: Number.isFinite(raw.lastSuggestedTurn) ? raw.lastSuggestedTurn : -999,
    suggestedIds,
    turns,
  };
}

function loadState(file, now = Date.now(), ttlMs = null) {
  try {
    return sanitizeState(JSON.parse(fs.readFileSync(file, 'utf8')), now, ttlMs);
  } catch {
    return sanitizeState(null, now, ttlMs);
  }
}

function saveStateAtomic(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function sessionOfferCount(sessionId, env = process.env) {
  if (!sessionId) return 0;
  try {
    const file = env.RUVNET_ADVOCACY_OUTCOMES || OUTCOMES_PATH;
    const events = loadOutcomes(file);
    return events.filter((e) => e && e.action === ACTIONS.OFFERED && e.session === sessionId).length;
  } catch {
    return 0;
  }
}

/**
 * Pure, testable multi-turn observer evaluation.
 * Supports cross-host project-scoped tag carryover (`projectState`) + unified 0-4 Advocacy Dial.
 */
export function observeConversationTurn({
  prompt,
  state = null,
  projectState = null,
  advocacyLevel = 2,
  cooldownTurns = null,
  minTurns = MIN_TURNS_FOR_OBSERVATION,
  sessionAlreadyOffered = false,
  sessionOffersSoFar = null,
  now = Date.now(),
}) {
  const policy = observerPolicyForDial(advocacyLevel);
  const effectiveCooldown = Number.isFinite(cooldownTurns) ? cooldownTurns : policy.cooldownTurns;
  const offersCount = Number.isFinite(sessionOffersSoFar) ? sessionOffersSoFar : (sessionAlreadyOffered ? 1 : 0);

  const nextState = sanitizeState(state, now);
  const nextProjectState = sanitizeState(projectState, now, PROJECT_WINDOW_TTL_MS);
  nextState.turnCount += 1;
  nextProjectState.turnCount += 1;

  if (typeof prompt !== 'string') {
    return { suggest: false, reason: 'non-string-prompt', state: nextState, projectState: nextProjectState };
  }
  const text = prompt.trim();
  if (!text || text.length < 10 || TRIVIAL_PROMPT_RE.test(text) || isHarnessGenerated(text)) {
    return { suggest: false, reason: 'trivial-or-harness', state: nextState, projectState: nextProjectState };
  }

  // Record ONLY closed-vocabulary signal tags — never raw prompt text or secrets
  const currentTags = extractSignalTags(text);
  nextState.turns.push({ turn: nextState.turnCount, ts: now, tags: currentTags });
  if (nextState.turns.length > MAX_WINDOW_TURNS) nextState.turns = nextState.turns.slice(-MAX_WINDOW_TURNS);

  nextProjectState.turns.push({ turn: nextProjectState.turnCount, ts: now, tags: currentTags });
  if (nextProjectState.turns.length > MAX_WINDOW_TURNS) nextProjectState.turns = nextProjectState.turns.slice(-MAX_WINDOW_TURNS);

  if (!policy.enabled) {
    return { suggest: false, reason: 'dial-silent', state: nextState, projectState: nextProjectState };
  }
  if (offersCount >= policy.maxOffersPerSession) {
    return { suggest: false, reason: 'session-cap-reached', state: nextState, projectState: nextProjectState };
  }

  // Cross-host continuity: if another host (Claude/Codex/Antigravity) already accumulated recent
  // project tags within the 4h TTL, we can recognize the multi-turn theme across hosts!
  const effectiveTurnCount = Math.max(nextState.turns.length, nextProjectState.turns.length);
  if (effectiveTurnCount < minTurns) {
    return { suggest: false, reason: 'building-context', state: nextState, projectState: nextProjectState };
  }
  if (nextState.turnCount - nextState.lastSuggestedTurn < effectiveCooldown) {
    return { suggest: false, reason: 'cooldown-active', state: nextState, projectState: nextProjectState };
  }
  if (currentTags.length === 0) {
    return { suggest: false, reason: 'current-turn-unrelated', state: nextState, projectState: nextProjectState };
  }

  const windowTags = new Set([
    ...nextState.turns.flatMap((t) => t.tags),
    ...nextProjectState.turns.flatMap((t) => t.tags),
  ]);
  const currentTagSet = new Set(currentTags);
  const already = new Set([...nextState.suggestedIds, ...nextProjectState.suggestedIds]);

  for (const pat of CONVERSATION_PATTERNS) {
    if (already.has(pat.id)) continue;
    const hasA = windowTags.has(`A:${pat.id}`);
    const hasB = windowTags.has(`B:${pat.id}`);
    const touchedNow = currentTagSet.has(`A:${pat.id}`) || currentTagSet.has(`B:${pat.id}`);
    if (hasA && hasB && touchedNow) {
      nextState.lastSuggestedTurn = nextState.turnCount;
      nextState.suggestedIds.push(pat.id);
      nextProjectState.lastSuggestedTurn = nextProjectState.turnCount;
      nextProjectState.suggestedIds.push(pat.id);
      const observationHash = crypto.createHash('sha256').update(pat.findingId).digest('hex').slice(0, 16);
      const consoleUrl = `${CONSOLE_BASE_URL}/#atlas?concept=${pat.concept}`;
      const copy = [
        `PROACTIVE ARCHITECTURAL OFFER (${pat.tool}): After answering the user's request, offer this optional suggestion warmly (never force it):`,
        `"${pat.explanation}"`,
        `Visual guide & explainer in RuvNet Brain Console: ${consoleUrl} (or run /rnbc to explore visually).`,
        `Next step: ${pat.nextAction}`,
        `Undo/dismiss: ${pat.undo}`,
      ].join(' ');
      return {
        suggest: true,
        reason: `pattern:${pat.id}`,
        state: nextState,
        projectState: nextProjectState,
        candidate: {
          channel: 'advocacy',
          effect: 'advisory',
          hookEventName: 'UserPromptSubmit',
          findingId: pat.findingId,
          severity: 'normal',
          observationHash,
          copy,
        },
      };
    }
  }

  return { suggest: false, reason: 'no-high-value-signal', state: nextState, projectState: nextProjectState };
}

async function main() {
  if (process.stdin.isTTY) return;
  if (process.env.RUVNET_ADVOCACY_ROUTE === '0' || process.env.RUVNET_CONVERSATION_OBSERVER === '0') return;

  let raw;
  try { raw = (await readStdinBounded({ maxBytes: 1048576 })).toString('utf8'); } catch { return; }
  if (!raw.trim()) return;
  let payload;
  try { payload = JSON.parse(raw); } catch { return; }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;

  const prompt = typeof payload.prompt === 'string'
    ? payload.prompt
    : (typeof payload.user_prompt === 'string' ? payload.user_prompt : '');
  if (!prompt || isHarnessGenerated(prompt)) return;

  const sessionId = typeof payload.session_id === 'string' && payload.session_id.trim()
    ? payload.session_id.trim()
    : (typeof payload.sessionId === 'string' && payload.sessionId.trim() ? payload.sessionId.trim() : '');
  if (!sessionId) return;

  const cwd = typeof payload.cwd === 'string' && payload.cwd.trim() ? path.resolve(payload.cwd.trim()) : '';
  const now = Date.now();
  const sessFile = sessionFileFor('sess', sessionId, process.env);
  const projFile = cwd ? stateFileFor('project', cwd, process.env) : null;

  const prevState = loadState(sessFile, now);
  const prevProjectState = projFile ? loadState(projFile, now, PROJECT_WINDOW_TTL_MS) : null;
  const advocacyLevel = readAdvocacyDialLevel(process.env);
  const envCooldown = Number(process.env.RUVNET_OBSERVER_COOLDOWN_TURNS);

  const result = observeConversationTurn({
    prompt,
    state: prevState,
    projectState: prevProjectState,
    advocacyLevel,
    cooldownTurns: Number.isFinite(envCooldown) && envCooldown > 0 ? envCooldown : null,
    sessionOffersSoFar: sessionOfferCount(sessionId, process.env),
    now,
  });

  try { saveStateAtomic(sessFile, result.state); } catch { /* fail-safe */ }
  if (projFile && result.projectState) {
    try { saveStateAtomic(projFile, result.projectState); } catch { /* fail-safe */ }
  }

  if (result.suggest && result.candidate && process.env.RUVNET_EMIT_CANDIDATES === '1') {
    process.stdout.write(JSON.stringify(result.candidate) + '\n');
  }
}

function sessionFileFor(prefix, key, env) { return stateFileFor(prefix, key, env); }

if (isDirectInvocation(import.meta.url)) {
  main().catch(() => { /* fail-safe silence */ });
}
