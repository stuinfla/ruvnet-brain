/**
 * kb/novice-translator.mjs — Zero-leakage Plain-English Novice & Value Translator lookup lane.
 *
 * When a `novice-translator.big.rvf` store is present in `dir` or `noviceDir`, and the incoming
 * query is a plain-English / conceptual / comparison / value question (not a concrete crate-path
 * truth-check or exact identifier/ADR/member lookup), queries `novice-translator.big.rvf` via HNSW,
 * extracts the matched translation cards and their grounded repository target paths, and returns
 * both the plain-English cards and real target passages from the repository store for reranking.
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadRvf } from './resolve-deps.mjs';
import { exactIdentifiers } from './identifier-lane.mjs';

export const NOVICE_STORE_BASENAME = 'novice-translator';
export const NOVICE_BGE_CFG = Object.freeze({
  model: 'Xenova/bge-base-en-v1.5',
  dimensions: 768,
  pooling: 'cls',
  normalize: true,
  queryPrefix: 'Represent this sentence for searching relevant passages: ',
});

const STORE_CACHE_MAX = 8;
const _storeCache = new Map(); // rvfPath -> { mtimeMs, size, passagesMtimeMs, db, cards, byId }
const _docCache = new Map(); // `${pf}|${mtimeMs}|${size}|${path}` -> doc | null
const DOC_CACHE_MAX = 512;
const _repoOffsetIndexCache = new Map(); // `${pf}|${mtimeMs}|${size}` -> Map<path, Array<[start, end]>>
const REPO_OFFSET_CACHE_MAX = 8;
const _warmIndexWeak = new WeakMap(); // warmPassages array -> Map<path, Array<row>>

const VALUE_OR_COMPARISON_RE =
  /\b(?:why|worth|compare|comparison|versus|vs\.?|instead\s+of|already\s+has|already\s+have|pay\s+for\s+itself|save\s+money|save\s+time|beginner|plain\s+english|top\s+\d+|better\s+than|difference\s+between|when\s+should|how\s+does\s+(?:it|this)\s+help|without\s+running|without\s+a\s+cloud|overkill|overhead|hype|skeptic\w*|real\s+(?:benefit|difference|value|enforcement|problem)|real[- ]world|practical\w*|in\s+practice|day-to-day|do\s+i\s+(?:even\s+)?need|why\s+add|why\s+bother|why\s+not\s+just|or\s+just|just\s+(?:prompts?|markdown|a\s+prompt|another|wrapper)|on\s+top\s+of|pay\s+off|cheaper|faster|vaporware|snake\s+oil|marketing(?:\s+hype)?|actually\s+(?:save|help|worth|faster|cheaper|better|work|reduce|cut|lower|prevent|stop|block|enforce\w*|guard|protect|matter|pay|scale|improve|do|check\w*|need\w*|run\w*|add\w*|change\w*)|really\s+(?:need|save|help|worth|prevent|enforce\w*|stop|matter|work|do)|production[- ]ready|lock[- ]?in|bloat|learning\s+curve|replac(?:e|es|ing)|pros?\s+(?:and|&|vs)\s+cons?|trade[- ]?offs?|downsides?|drawbacks?|caveats?|limitations?|gotchas?|hidden\s+costs?|token\s+(?:burn|overhead|savings?|budget)|burn\s+tokens?|safe\s+to\s+(?:use|install|run|enable|try)|trust\w*|reversib\w*|uninstall\w*|ignored?\s+(?:instructions?|rules?))\b/i;

const NOVICE_PROSE_INTENT_RE =
  /^(?:how|why|can|can't|could|couldn't|should|shouldn't|do|don't|does|doesn't|is|isn't|are|aren't|what|when|where|which|will|won't|would|wouldn't|has|hasn't|have|haven't|if|before|suppose|assuming|given)\b|\b(?:how\s+(?:do|does|can|would|to)|why\s+(?:do|does|should|would|not|bother|use|add|need|keep|stop)|what\s+(?:stops|prevents|happens|makes|does|do|is\s+the\s+(?:point|difference))|(?:does|do|can|could|would|will|is|are)\s+(?:it|this|that|there|ruflo|ruvector|@)|explain|plain\s+english|without\s+running|without\s+a\s+cloud|instead\s+of|on\s+my\s+(?:mac|laptop|machine|computer)|in\s+plain\s+english|why\s+bother|why\s+not\s+just|what\s+stops|how\s+does\s+it\s+prevent|worth\s+adding)\b/i;

const CONCRETE_TRUTH_OR_CODE_RE =
  /\b(?:compil(?:e|es|ing|ed)|build\s+errors?|compile\s+errors?|does\s+not\s+build|doesn'?t\s+build|exclud(?:e|ed|es|ing)|dangling|workspace\s+members?|unimplemented!?|todo!?|placeholder|hardcoded|mock(?:ed)?|not\s+yet\s+implemented|how\s+many\s+tests?|test\s+files?|test\s+functions?|actually\s+(?:built|shipped|implemented|exist|exists|compute|computes))\b/i;

const CONCRETE_PATH_RE =
  /(?:^|[\s(`"'])(?:crates|src|examples|npm|packages|plugins|edge|v3|v2|docs|scripts|tests|bin|kb|plugin)\/[a-z0-9_.@-]+/i;

// Ecosystem/runtime names ending in `.js` (e.g. Node.js, Next.js) are prose platforms, not source files.
const JS_ECOSYSTEM_PROPER_RE =
  /\b(?:node|next|nuxt|vue|react|svelte|solid|three|p5|d3|chart|express|nest|astro|bun|deno)\.js\b/gi;

const CONCRETE_FILE_RE =
  /\b(?:Cargo\.toml|package\.json|pyproject\.toml|GROUND_TRUTH\.md)\b|\b[a-z0-9_-]+\.(?:rs|ts|tsx|js|jsx|mjs|py|toml|yaml|yml|lock)\b/i;

// Hyphenated crate/package prefixes indicate an exact unit lookup unless followed by prose modifiers.
const CONCRETE_HYPHEN_UNIT_RE =
  /\b(?:ruvector|ruflo|ruvllm|photonlayer|agentdb|rvf|qudag|ruvix|rvlite|cognitum|neural-trader|agentic-robotics)-(?!(?:based|backed|powered|style|like|level|specific|native|driven|only|free|first|ready|aware|safe|compatible|friendly|managed|hosted|enabled|focused|related|oriented|container|file|binary|store|index|search|memory|swarm|workflow|workflows|session|sessions|coordinated|orchestrated|format|side|grade|scale|wide|centric|heavy|light|chip|hardware)\b)[a-z0-9-]+\b/i;

// Mainstream language/runtime/competitor/umbrella proper nouns that trigger identifier-lane's PASCAL
// detector in plain-English and comparison queries without being a source-symbol lookup.
const PROSE_TECH_PASCAL_RE = new Set([
  'typescript', 'javascript', 'webassembly', 'webgpu', 'graphql', 'postgresql', 'pgvector',
  'chromadb', 'duckdb', 'mongodb', 'lancedb', 'indexeddb', 'sqlite', 'fastapi', 'fastembed',
  'devtools', 'pytorch', 'tensorflow', 'langgraph', 'langchain', 'llamaindex', 'litellm',
  'openrouter', 'crewai', 'autogen', 'openai', 'chatgpt', 'deepseek', 'github', 'gitlab',
  'cloudflare', 'anthropic', 'huggingface', 'docker', 'kubernetes', 'pinecone', 'powerinfer',
  'macos', 'iphone', 'grpc', 'ruvector', 'ruflo', 'ruvnet', 'cognitum', 'opentelemetry',
  'weaviate', 'qdrant', 'milvus', 'faiss', 'treesitter', 'antigravity',
]);

const VALUE_CONCEPT_PASCAL_RE = new Set([
  'agentdb', 'agenticdb', 'agenticqe', 'agenticflow', 'claudeflow', 'metaharness', 'ruvllm',
  'diskann', 'aidefence', 'reasoningbank', 'microlora', 'tinydancer', 'agentic', 'mincut',
  'dynamicmincut', 'rabitq', 'turboquant', 'sparc', 'agenticow', 'primeradiant', 'longmemeval',
  'tokenoptimizer', 'claudecode', 'openclaw', 'hivemind', 'agentbooster', 'pageagent', 'fastgrnn',
  'autopilot', 'rulake', 'maxsim', 'matryoshka', 'qudag', 'safla', 'aimds', 'sona', 'ewc',
]);

// User-facing instruction files, host domains, and high-level config nouns that commonly appear
// in plain-English & skeptical-value comparisons without naming a specific TypeScript/Rust symbol.
const PROSE_DOC_OR_HOST_FILES = new Set([
  'claude.md', 'agents.md', 'skill.md', 'gemini.md', 'memory.md', 'soul.md',
  'userguide.md', 'changelog.md', 'status.md', 'roadmap.md', 'security.md', 'quality-sweep.md',
  'x.ruv.io', 'ruv.io', 'github.com', 'npmjs.com',
]);

const VALUE_JSON_CONFIG_FILES = new Set([
  'settings.json', 'plugin.json', '.mcp.json', 'mcp.json', 'hooks.json', 'config.json',
]);

const VALUE_CONFIG_CAMEL_ALLOW = new Set([
  'userconfig', 'modtrust', 'compactcarry', 'claudecode', 'agentdb', 'agenticdb',
  'openai', 'chatgpt', 'github', 'gitlab', 'antigravity',
  'autoapprove', 'sessionstart', 'pretooluse', 'posttooluse', 'settingsriskscanner', 'mcpbridge',
]);

export function clearNoviceTranslatorCache() {
  for (const entry of _storeCache.values()) {
    if (entry?.db?.close) {
      Promise.resolve(entry.db.close()).catch(() => {});
    }
  }
  _storeCache.clear();
  _docCache.clear();
  _repoOffsetIndexCache.clear();
}

export function resolveNoviceDir(dir, noviceDir = null, env = process.env) {
  const candidates = [
    noviceDir,
    env?.KB_NOVICE_DIR,
    dir,
  ]
    .map((d) => (typeof d === 'string' && d.trim() ? path.resolve(d.trim()) : null))
    .filter(Boolean);

  for (const cand of candidates) {
    const rvf = path.join(cand, `${NOVICE_STORE_BASENAME}.big.rvf`);
    const passages = path.join(cand, `${NOVICE_STORE_BASENAME}.passages.jsonl`);
    if (fs.existsSync(rvf) && fs.existsSync(passages)) return cand;
  }
  return null;
}

export function hasNoviceTranslatorStore(dir, noviceDir = null) {
  return resolveNoviceDir(dir, noviceDir) !== null;
}

const CODE_STRUCT_PASCAL_RE = new Set([
  'rvfdatabase', 'rvfstore', 'vectordb', 'hnswindex', 'memoryservice', 'onnxembedder',
  'semanticrouter', 'witnesslog', 'reflexionepisode', 'policymemorystore', 'sparsevec',
  'neuralrouter', 'microhnsw', 'sonamanager', 'patternlearner',
]);

export function diagnoseNoviceTranslatorGate(query, { pooledAll = [] } = {}) {
  const text = String(query || '').trim();
  if (text.length < 6) return { allowed: false, reason: 'too_short' };
  const isValue = VALUE_OR_COMPARISON_RE.test(text);
  const isProse = NOVICE_PROSE_INTENT_RE.test(text);
  const isValueOrProse = isValue || isProse;
  const truthStatusAsk = /\b(?:ship|shipped|built|implement\w*|stub\w*|placeholder\w*|compil\w*|exist\w*|wired|wiring|in\s+truth|verify\s+whether)\b/i.test(text);
  const technicalAsk = /\b(?:latest\s+version|changelog|package\.json|source\s+files?|exports?|api\s+signature|typecheck|dependenc\w*|imports?)\b/i.test(text);
  if (/@[a-z0-9][a-z0-9._-]*\/[a-z0-9._-]+/i.test(text)) {
    const allowScoped = (isValue || (isProse && !truthStatusAsk)) && !technicalAsk && !CONCRETE_TRUTH_OR_CODE_RE.test(text);
    if (!allowScoped) return { allowed: false, reason: 'scoped_pkg' };
  }
  if (/\bADR[-\s_]?\d{1,4}\b/i.test(text)) return { allowed: false, reason: 'adr_ref' };
  if (/\b([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*\(/.test(text)) return { allowed: false, reason: 'member_call' };
  const textWithoutJsEco = text.replace(JS_ECOSYSTEM_PROPER_RE, ' ');
  if (CONCRETE_PATH_RE.test(text) || CONCRETE_FILE_RE.test(textWithoutJsEco)) {
    return { allowed: false, reason: 'concrete_path_or_file' };
  }
  const textNoUrls = text.replace(/https?:\/\/\S+/gi, ' ');
  for (const m of textNoUrls.matchAll(/(?:^|[\s(`"'])([a-z0-9_.-]+(?:\/[a-z0-9_.-]+){2,})(?=$|[\s)`"',.:;!?])/gi)) {
    const segs = m[1].split('/');
    const looksLikeFilePath = segs.length >= 4
      || /\.[a-z]{1,6}$/i.test(segs[segs.length - 1])
      || segs.some((s) => /[-_]/.test(s) || /^\./.test(s));
    if (looksLikeFilePath) return { allowed: false, reason: 'slash_path' };
  }
  if (CONCRETE_HYPHEN_UNIT_RE.test(text)) return { allowed: false, reason: 'hyphen_unit' };
  if (CONCRETE_TRUTH_OR_CODE_RE.test(text)) {
    const nativeAddonInstallIssue = /\b(?:better-sqlite3|native\s+addon|c\+\+|node\.?js|mac|windows|linux)\b/i.test(text)
      && /\b(?:compil\w*|build\s+errors?|native)\b/i.test(text)
      && !/\b(?:crates|workspace|excluded|placeholder|stub|mock|how\s+many\s+tests)\b/i.test(text);
    if (!nativeAddonInstallIssue) return { allowed: false, reason: 'concrete_truth_or_code' };
  }

  if (Array.isArray(pooledAll) && pooledAll.length) {
    if (pooledAll.some((c) => c?._exactAdr || c?._quotedClaims || c?._inventory || c?._sourceDetail)) {
      return { allowed: false, reason: 'pool_exact_flag' };
    }
    if (pooledAll.some((c) => c?._exactIdentifier)) {
      const ids = exactIdentifiers(text);
      if (!ids.length) return { allowed: false, reason: 'pool_exact_identifier_mock' };
      const camelTokens = new Set([...text.matchAll(/\b[a-z]+[A-Z][A-Za-z0-9]*\b/g)].map((m) => m[0].toLowerCase()));
      const CODE_METHOD_CAMEL_RE = /^(?:get|set|is|has|can|should|compute|calc|validate|verify|create|make|build|init|run|exec|load|save|read|write|parse|format|encode|decode|serialize|deserialize|apply|select|search|query|route|filter|merge|split|append|delete|remove|update|register|dispatch|handle|process|render|check|scan|audit|ensure|resolve|find|fetch|send|emit|delegate)[A-Z]/;
      const codeCamelTokens = new Set(
        [...text.matchAll(/\b[a-z]+[A-Z][A-Za-z0-9]*\b/g)]
          .map((m) => m[0])
          .filter((raw) => CODE_METHOD_CAMEL_RE.test(raw) || !isValue || truthStatusAsk || technicalAsk)
          .map((raw) => raw.toLowerCase()),
      );
      const isCanonicalConflict = /\bagentdb-memory\.db\b|\bcanonical\b/i.test(text);
      const hasCodeIdentifier = ids.some((tok) => {
        if (PROSE_TECH_PASCAL_RE.has(tok)) return false;
        if (isValueOrProse && (
          VALUE_CONCEPT_PASCAL_RE.has(tok)
          || PROSE_DOC_OR_HOST_FILES.has(tok)
          || (isValue && !truthStatusAsk && !technicalAsk && (
            VALUE_CONFIG_CAMEL_ALLOW.has(tok)
            || VALUE_JSON_CONFIG_FILES.has(tok)
            || tok.endsWith('.json')
            || (camelTokens.has(tok) && !codeCamelTokens.has(tok))
          ))
          || (!truthStatusAsk && !technicalAsk && !isCanonicalConflict && tok === 'memory.db')
          || tok.startsWith('@') // already gated by the scoped_pkg check above
        )) return false;
        if (isValueOrProse
          && /^[a-z0-9]+$/i.test(tok)
          && !camelTokens.has(tok)
          && !tok.includes('.')
          && !tok.includes('_')
          && !tok.startsWith('#')
          && !tok.startsWith('@')
          && !CODE_STRUCT_PASCAL_RE.has(tok)) {
          return false;
        }
        return true;
      });
      if (hasCodeIdentifier) return { allowed: false, reason: 'pool_exact_identifier' };
    }
    if (pooledAll.some((c) => c?._truthCard)
      && /\b(?:build|built|ship|shipped|implement\w*|compil\w*|exist\w*|work\s+cleanly|test\w*|workspace)\b/i.test(text)
      && !VALUE_OR_COMPARISON_RE.test(text)) {
      return { allowed: false, reason: 'pool_truth_card_build' };
    }
  }
  return { allowed: true, reason: 'allowed' };
}

export function shouldUseNoviceTranslator(query, opts = {}) {
  return diagnoseNoviceTranslatorGate(query, opts).allowed;
}

function getRvfDatabaseCtor(RvfDatabase = null) {
  if (RvfDatabase) return RvfDatabase;
  try {
    return loadRvf()?.mod?.RvfDatabase || null;
  } catch {
    return null;
  }
}

async function openNoviceStore(nd, RvfDatabase = null) {
  const rvfPath = path.join(nd, `${NOVICE_STORE_BASENAME}.big.rvf`);
  const passagesPath = path.join(nd, `${NOVICE_STORE_BASENAME}.passages.jsonl`);
  if (!fs.existsSync(rvfPath) || !fs.existsSync(passagesPath)) return null;
  const rStat = fs.statSync(rvfPath);
  const pStat = fs.statSync(passagesPath);
  const cached = _storeCache.get(rvfPath);
  if (
    cached
    && cached.mtimeMs === rStat.mtimeMs
    && cached.size === rStat.size
    && cached.passagesMtimeMs === pStat.mtimeMs
  ) {
    _storeCache.delete(rvfPath);
    _storeCache.set(rvfPath, cached);
    return cached;
  }
  if (cached?.db?.close) {
    Promise.resolve(cached.db.close()).catch(() => {});
  }

  const ctor = getRvfDatabaseCtor(RvfDatabase);
  if (!ctor) return null;
  const openFn = typeof ctor.openReadonly === 'function'
    ? (p) => ctor.openReadonly(p)
    : (p) => ctor.open(p);

  const cards = [];
  const byId = new Map();
  for (const line of fs.readFileSync(passagesPath, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      const rec = JSON.parse(s);
      cards.push(rec);
      if (rec?.id != null) byId.set(String(rec.id), rec);
    } catch { /* ignore malformed row */ }
  }
  const db = await openFn(rvfPath);
  const entry = {
    rvfPath,
    mtimeMs: rStat.mtimeMs,
    size: rStat.size,
    passagesMtimeMs: pStat.mtimeMs,
    db,
    cards,
    byId,
  };
  while (_storeCache.size >= STORE_CACHE_MAX) {
    const oldest = _storeCache.keys().next().value;
    if (oldest === undefined) break;
    const old = _storeCache.get(oldest);
    if (old?.db?.close) Promise.resolve(old.db.close()).catch(() => {});
    _storeCache.delete(oldest);
  }
  _storeCache.set(rvfPath, entry);
  return entry;
}

export async function queryNoviceTranslator({
  dir,
  noviceDir = null,
  query,
  queryVec = null,
  embedFn = null,
  RvfDatabase = null,
  repos = null,
  k = 2,
  maxDist = 0.44,
} = {}) {
  const nd = resolveNoviceDir(dir, noviceDir);
  if (!nd) return { cards: [], matchedMs: 0 };
  const t0 = Date.now();
  const store = await openNoviceStore(nd, RvfDatabase);
  if (!store?.db || !store.cards.length) return { cards: [], matchedMs: Date.now() - t0 };

  let vec = queryVec;
  if (!vec && typeof embedFn === 'function') {
    vec = await embedFn(String(query || ''), NOVICE_BGE_CFG);
  }
  if (!vec) return { cards: [], matchedMs: Date.now() - t0 };

  const allowedRepos = Array.isArray(repos) && repos.length
    ? new Set(repos.map((r) => String(r || '').toLowerCase()))
    : null;
  const rawHits = await store.db.query(Array.from(vec), Math.max(k * 16, 48));
  const pool = [];
  const seen = new Set();
  for (const h of rawHits || []) {
    const dist = Number(h?.distance ?? h?.score ?? 1);
    if (!Number.isFinite(dist) || dist > maxDist) continue;
    const idStr = String(h?.id ?? '');
    const card = store.byId.get(idStr) || (/^\d+$/.test(idStr) ? store.cards[Number(idStr) - 1] : null);
    if (!card?.path || !card?.repo) continue;
    if (allowedRepos && !allowedRepos.has(String(card.repo).toLowerCase())) continue;
    if (seen.has(card.id || card.path)) continue;
    seen.add(card.id || card.path);
    const isCurated = card.category && card.category !== 'capability';
    const effDist = dist - (isCurated ? 0.06 : 0);
    pool.push({ card: { ...card, _distance: dist }, effDist });
  }
  pool.sort((a, b) => a.effDist - b.effDist || a.card._distance - b.card._distance);
  const cards = pool.slice(0, k).map((p) => p.card);
  return { cards, matchedMs: Date.now() - t0 };
}

function inferDocKind(relPath) {
  const p = String(relPath || '');
  if (p === 'GROUND_TRUTH.md' || p.endsWith('/GROUND_TRUTH.md')) return 'truth';
  if (/\/docs\/adr\/|^docs\/adr\//i.test(p)) return 'adr';
  if (/\.(?:rs|ts|tsx|js|jsx|mjs|py)$/i.test(p)) return 'source';
  if (/(?:^|\/)(?:Cargo\.toml|package\.json)$/i.test(p)) return 'manifest';
  return 'doc';
}

const MAX_TARGET_DOC_CHARS = 12000;
const PATH_PREFIX_BUF = Buffer.from('"path":"');
const PATH_SPACED_PREFIX_BUF = Buffer.from('"path": "');

function buildJoinedDoc(tp, chunks) {
  if (!chunks?.length) return null;
  let joined = '';
  let count = 0;
  let truncated = false;
  for (const c of chunks) {
    const t = String(c?.text || '');
    if (!t) continue;
    if (joined.length + t.length + 2 > MAX_TARGET_DOC_CHARS) {
      const rem = MAX_TARGET_DOC_CHARS - joined.length - (joined ? 2 : 0);
      if (rem > 120) {
        joined += (joined ? '\n\n' : '') + t.slice(0, rem);
        count += 1;
      }
      truncated = true;
      break;
    }
    joined += (joined ? '\n\n' : '') + t;
    count += 1;
  }
  if (!joined) return null;
  return {
    path: tp,
    title: chunks[0].title || tp,
    kind: chunks[0].kind || inferDocKind(tp),
    fullText: joined,
    text: joined,
    chunksJoined: count,
    truncated,
  };
}

function fastPathFromLine(buf, start, end) {
  let idx = buf.indexOf(PATH_PREFIX_BUF, start);
  let valStart = -1;
  if (idx >= 0 && idx < end) {
    valStart = idx + PATH_PREFIX_BUF.length;
  } else {
    idx = buf.indexOf(PATH_SPACED_PREFIX_BUF, start);
    if (idx >= 0 && idx < end) valStart = idx + PATH_SPACED_PREFIX_BUF.length;
  }
  if (valStart >= 0) {
    const quoteIdx = buf.indexOf(0x22, valStart);
    if (quoteIdx > valStart && quoteIdx < end) {
      const slice = buf.slice(valStart, quoteIdx);
      if (!slice.includes(0x5c)) return slice.toString('utf8');
    }
  }
  try {
    const parsed = JSON.parse(buf.toString('utf8', start, end).replace(/\r$/, ''));
    return typeof parsed?.path === 'string' ? parsed.path : null;
  } catch {
    return null;
  }
}

function getRepoOffsetIndex(pf, stat) {
  const indexKey = `${pf}|${stat.mtimeMs}|${stat.size}`;
  const existing = _repoOffsetIndexCache.get(indexKey);
  if (existing) {
    _repoOffsetIndexCache.delete(indexKey);
    _repoOffsetIndexCache.set(indexKey, existing);
    return existing;
  }
  const buf = fs.readFileSync(pf);
  const byPath = new Map();
  let start = 0;
  while (start < buf.length) {
    let end = buf.indexOf(0x0a, start);
    if (end < 0) end = buf.length;
    if (end > start) {
      const p = fastPathFromLine(buf, start, end);
      if (p) {
        let offsets = byPath.get(p);
        if (!offsets) {
          offsets = [];
          byPath.set(p, offsets);
        }
        offsets.push(start, end);
      }
    }
    start = end + 1;
  }
  while (_repoOffsetIndexCache.size >= REPO_OFFSET_CACHE_MAX) {
    const oldest = _repoOffsetIndexCache.keys().next().value;
    if (oldest === undefined) break;
    _repoOffsetIndexCache.delete(oldest);
  }
  _repoOffsetIndexCache.set(indexKey, byPath);
  return byPath;
}

function rememberDocCache(key, doc) {
  while (_docCache.size >= DOC_CACHE_MAX) {
    const oldest = _docCache.keys().next().value;
    if (oldest === undefined) break;
    _docCache.delete(oldest);
  }
  _docCache.set(key, doc);
}

export function loadTargetRepoPassages({
  dir,
  repo,
  targetPaths = [],
  warmPassages = null,
} = {}) {
  const uniquePaths = [...new Set((targetPaths || []).filter(Boolean))];
  if (!dir || !repo || !uniquePaths.length) return [];

  if (Array.isArray(warmPassages) && warmPassages.length) {
    let byPath = _warmIndexWeak.get(warmPassages);
    if (!byPath) {
      byPath = new Map();
      for (const p of warmPassages) {
        if (!p?.path) continue;
        let arr = byPath.get(p.path);
        if (!arr) {
          arr = [];
          byPath.set(p.path, arr);
        }
        arr.push(p);
      }
      _warmIndexWeak.set(warmPassages, byPath);
    }
    return uniquePaths.map((tp) => buildJoinedDoc(tp, byPath.get(tp))).filter(Boolean);
  }

  const big = path.join(dir, `${repo}.big.passages.jsonl`);
  const small = path.join(dir, `${repo}.passages.jsonl`);
  const pf = fs.existsSync(big) ? big : small;
  if (!fs.existsSync(pf)) return [];

  let stat;
  try { stat = fs.statSync(pf); } catch { return []; }

  const out = new Array(uniquePaths.length).fill(null);
  const missing = [];
  for (let i = 0; i < uniquePaths.length; i += 1) {
    const tp = uniquePaths[i];
    const docKey = `${pf}|${stat.mtimeMs}|${stat.size}|${tp}`;
    if (_docCache.has(docKey)) {
      const cached = _docCache.get(docKey);
      _docCache.delete(docKey);
      _docCache.set(docKey, cached);
      out[i] = cached;
    } else {
      missing.push({ idx: i, tp, docKey });
    }
  }

  if (missing.length) {
    const byPath = getRepoOffsetIndex(pf, stat);
    const fd = fs.openSync(pf, 'r');
    try {
      for (const { idx, tp, docKey } of missing) {
        const offsets = byPath.get(tp);
        if (!offsets?.length) {
          rememberDocCache(docKey, null);
          continue;
        }
        const chunks = [];
        for (let j = 0; j < offsets.length; j += 2) {
          const start = offsets[j];
          const len = offsets[j + 1] - start;
          if (len <= 0) continue;
          const lineBuf = Buffer.allocUnsafe(len);
          fs.readSync(fd, lineBuf, 0, len, start);
          try {
            const parsed = JSON.parse(lineBuf.toString('utf8').replace(/\r$/, '').trim());
            if (parsed?.path === tp) chunks.push(parsed);
          } catch { /* ignore malformed row */ }
        }
        const doc = buildJoinedDoc(tp, chunks);
        rememberDocCache(docKey, doc);
        out[idx] = doc;
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  return out.filter(Boolean);
}

export async function noviceTranslatorCandidates({
  dir,
  noviceDir = null,
  query,
  queryVec = null,
  embedFn = null,
  RvfDatabase = null,
  repos = null,
  pooledAll = [],
  lookupWarmPassages = null,
  maxCards = 2,
  maxTargetsPerCard = 4,
  maxDist = 0.44,
} = {}) {
  if (!shouldUseNoviceTranslator(query, { pooledAll })) {
    return { candidates: [], matchedCards: 0, matchedTargets: 0, lookupMs: 0 };
  }
  const t0 = Date.now();
  const { cards } = await queryNoviceTranslator({
    dir,
    noviceDir,
    query,
    queryVec,
    embedFn,
    RvfDatabase,
    repos,
    k: maxCards,
    maxDist,
  });
  if (!cards.length) {
    return { candidates: [], matchedCards: 0, matchedTargets: 0, lookupMs: Date.now() - t0 };
  }

  const candidates = [];
  const targetByKey = new Map();
  for (const c of pooledAll || []) {
    const k = `${String(c?.repo || '').toLowerCase()}::${c?.path || ''}`;
    if (!targetByKey.has(k)) targetByKey.set(k, c);
  }
  const seenKeys = new Set(targetByKey.keys());
  let matchedTargets = 0;

  for (let cardIdx = 0; cardIdx < cards.length; cardIdx += 1) {
    const card = cards[cardIdx];
    const cardKey = `${card.repo.toLowerCase()}::${card.path}`;
    if (!seenKeys.has(cardKey)) {
      seenKeys.add(cardKey);
      candidates.push({
        repo: card.repo,
        path: card.path,
        title: card.title,
        kind: 'doc',
        fullText: card.text,
        text: card.text,
        chunksJoined: 1,
        bestDistance: card._distance,
        distance: card._distance,
        _lane: 'novice-translator',
        _noviceCard: true,
        _noviceId: card.id,
        _noviceCategory: card.category || 'novice',
        _noviceDist: card._distance,
        _srcRank: cardIdx,
      });
    }

    const warmPassages = typeof lookupWarmPassages === 'function' ? lookupWarmPassages(card.repo) : null;
    const targetPaths = (card.targetPaths || []).slice(0, maxTargetsPerCard);
    const targets = loadTargetRepoPassages({
      dir,
      repo: card.repo,
      targetPaths,
      warmPassages,
    });
    for (let tIdx = 0; tIdx < targets.length; tIdx += 1) {
      const target = targets[tIdx];
      const tKey = `${card.repo.toLowerCase()}::${target.path}`;
      const existing = targetByKey.get(tKey);
      if (existing) {
        if (!Array.isArray(existing._noviceLinks)) existing._noviceLinks = [];
        if (!existing._noviceLinks.some((l) => l.cardId === card.id)) {
          existing._noviceLinks.push({ cardId: card.id, order: tIdx, dist: card._distance });
        }
        if (!existing._noviceTarget) {
          existing._noviceTarget = true;
          existing._noviceSourceCardId = card.id;
          existing._noviceTargetOrder = tIdx;
          existing._noviceDist = card._distance;
          matchedTargets += 1;
        }
        continue;
      }
      if (seenKeys.has(tKey)) continue;
      seenKeys.add(tKey);
      matchedTargets += 1;
      const cand = {
        repo: card.repo,
        path: target.path,
        title: target.title,
        kind: target.kind || 'doc',
        fullText: target.fullText,
        text: target.fullText,
        chunksJoined: target.chunksJoined,
        truncated: target.truncated,
        bestDistance: card._distance,
        distance: card._distance,
        _lane: 'novice-translator',
        _noviceTarget: true,
        _noviceInjectedOnly: true,
        _noviceSourceCardId: card.id,
        _noviceTargetOrder: tIdx,
        _noviceLinks: [{ cardId: card.id, order: tIdx, dist: card._distance }],
        _noviceDist: card._distance,
        _srcRank: tIdx,
      };
      targetByKey.set(tKey, cand);
      candidates.push(cand);
    }
  }

  return {
    candidates,
    matchedCards: cards.length,
    matchedTargets,
    lookupMs: Date.now() - t0,
  };
}
