// structured-response.mjs — Cognitum-inspired additive `structuredContent.advisory` + `_meta`
// + advisory modes (`auto | explain | recommend | operate`) for RuvNet Brain's `search_ruvnet`.
//
// NON-NEGOTIABLE INVARIANTS:
//   1. NEVER clobber upstream `result.structuredContent` keys (`answer`, `retrieval`, `grounding`,
//      `implementation`, `cardLane`, `relatedSources`, `routing`, `sourceDiscovery`).
//   2. NEVER mutate `isError: true`, `disabled: true`, GONG outage, or non-plain-object/Array results.
//   3. NEVER parse `----- full document -----` body text for citations or status (prevents document-body
//      injection forgery proven by `retrieval-result-boundary.test.mjs`).

export const VALID_MODES = new Set(['auto', 'explain', 'recommend', 'operate']);

const GONG_RE = /🚨🚨🚨\s*RUVNET BRAIN IS DOWN|^search_ruvnet error:/i;

const LIVE_DELEGATION_RULES = [
  {
    tool: 'catalog_browse',
    pattern: /\b(cognitum\s+seed|seed\s+appliance)\b.*\b(price|cost|buy|order|availab|stock|catalog)\b|\b(catalog_browse|seed\s+price)\b/i,
    reason: 'Live Seed hardware pricing and availability are authoritative on Cognitum MCP (catalog_browse), not static repo snapshots.',
  },
  {
    tool: 'fleet_status',
    pattern: /\b(cognitum|seed)\b.*\b(fleet|device\s+status|online\s+devices|ota\s+status)\b|\bfleet_status\b/i,
    reason: 'Live Seed fleet and device health are authoritative on Cognitum MCP (fleet_status).',
  },
  {
    tool: 'webhooks_public_key_list',
    pattern: /\b(cognitum)\b.*\b(webhook|public\s+key|ed25519\s+signature)\b|\bwebhooks_public_key_list\b/i,
    reason: 'Live platform Ed25519 webhook signing keys are authoritative on Cognitum MCP (webhooks_public_key_list).',
  },
  {
    tool: 'cognitum_overview',
    pattern: /\b(cognitum)\b.*\b(account|usage|billing|tier\s+mix|api\s+health)\b|\b(cognitum_overview|usage_list)\b/i,
    reason: 'Live tenant account, usage, and API health are authoritative on Cognitum MCP (cognitum_overview / usage_list).',
  },
];

/**
 * Infer the best advisory mode when the caller passes `auto` or omits `mode`.
 * Precedence: explicit recommend/explain question intent beats raw technical nouns
 * (e.g. "What is the difference between crate A and module B?" -> explain).
 */
export function inferMode(query, requestedMode = 'auto') {
  const req = VALID_MODES.has(requestedMode) ? requestedMode : 'auto';
  if (req !== 'auto') return req;
  const q = String(query || '').trim();
  if (/\b(which\s+(tool|package|repo|library)|what\s+should\s+i\s+use|recommend|instead\s+of\s+(pinecone|qdrant|chroma|weaviate|pgvector)|best\s+way\s+to\s+build|i\s+need\s+to\s+(search|store|coordinate|route|cache|test))\b/i.test(q)) {
    return 'recommend';
  }
  if (/\b(what\s+is|who\s+is\s+it\s+for|how\s+do(es)?\s+.*\bfit\s+together|i\s+just\s+installed|i\s+am\s+lost|explain|difference\s+between|versus|vs\.?)\b/i.test(q)) {
    return 'explain';
  }
  if (/\b(crate|module|src\/|file\s+path|implemented|not\s+merely\s+proposed|proven|sha|digest|line\s+number|exact\s+code|code\s+path|verify|command\s+to\s+run)\b/i.test(q)) {
    return 'operate';
  }
  return 'operate';
}

export function detectLiveDelegationHint(query) {
  const q = String(query || '');
  for (const rule of LIVE_DELEGATION_RULES) {
    if (rule.pattern.test(q)) {
      return { target: 'cognitum-mcp', tool: rule.tool, reason: rule.reason };
    }
  }
  return null;
}

/**
 * Strip untrusted document bodies (`----- full document -----` / `----- grounded summary -----`)
 * so header parsing can NEVER be forged by text inside retrieved source files.
 */
function headerOnlyText(raw) {
  const text = String(raw || '');
  const idx = text.search(/^-----\s*(?:full document|grounded summary)\s*-----/im);
  return idx >= 0 ? text.slice(0, idx) : text;
}

/**
 * Derive typed lane, evidenceStatus, and ranked results from upstream `structuredContent` first,
 * falling back to header-only prose parsing only when upstream structured fields are absent.
 */
export function parseSearchResult(result) {
  const raw = Array.isArray(result?.content)
    ? result.content.map((c) => (c && typeof c.text === 'string' ? c.text : '')).join('\n')
    : '';
  const sc = result?.structuredContent && typeof result.structuredContent === 'object' && !Array.isArray(result.structuredContent)
    ? result.structuredContent
    : null;

  const isDisabled = Boolean(result?.disabled || result?._meta?.disabled);
  const isError = Boolean(result?.isError || GONG_RE.test(raw));
  if (isDisabled) {
    return { lane: 'disabled', evidenceStatus: 'DISABLED', abstained: true, snapshotAgeDays: { newest: null, oldest: null }, topRepo: null, results: [] };
  }
  if (isError) {
    return { lane: 'error', evidenceStatus: 'ERROR', abstained: true, snapshotAgeDays: { newest: null, oldest: null }, topRepo: null, results: [] };
  }

  const hdr = headerOnlyText(raw);
  const declined = /^NO SEARCH WAS RUN\b/i.test(hdr);
  const noResults = /\(no results\b|THIS QUERY found nothing/i.test(hdr);
  const fastLane = Boolean(sc?.cardLane?.hit) || /^⚡\s*FAST LANE\b/im.test(hdr);
  const lane = declined ? 'declined' : fastLane ? 'fast-card' : 'hybrid-deep';

  // Prefer structured upstream retrieval results over prose parsing
  let results = [];
  if (Array.isArray(sc?.retrieval?.results)) {
    results = sc.retrieval.results.map((r, i) => ({
      rank: Number.isFinite(r?.rank) ? r.rank : i + 1,
      repo: String(r?.repo || ''),
      path: r?.path ? String(r.path) : null,
      score: Number.isFinite(r?.score) ? r.score : (Number.isFinite(r?.ce) ? r.ce : null),
      evidence: String(r?.evidence || (fastLane ? 'curated-capability-card' : 'rvf-passage')),
    })).filter((r) => r.repo);
  } else {
    const blockRe = /^#(\d+)\s+repo=(\S+)([^\n]*)(?:\npath\s*:\s*([^\n]+))?/gm;
    let m;
    while ((m = blockRe.exec(hdr)) !== null) {
      const metaLine = m[3] || '';
      const scoreMatch = metaLine.match(/(?:ce=|relevance\s+)(-?[\d.]+)/);
      const evMatch = metaLine.match(/evidence=([^\s)]+)/);
      results.push({
        rank: Number(m[1]),
        repo: m[2],
        path: m[4] ? m[4].trim() : null,
        score: scoreMatch ? Number(scoreMatch[1]) : null,
        evidence: evMatch ? evMatch[1] : (fastLane ? 'curated-capability-card' : 'rvf-passage'),
      });
    }
  }

  const thin = /⚠\s*EVIDENCE:\s*(?:THIN|INSUFFICIENT_EVIDENCE)/i.test(hdr) || noResults;
  const implStatus = String(sc?.implementation?.status || '').toUpperCase();
  const proven = implStatus === 'PROVEN' || /✅\s*IMPLEMENTATION EVIDENCE:\s*PROVEN/i.test(hdr);
  const proposedOnly = !proven && (implStatus === 'PROPOSED' || implStatus === 'NOT_PROVEN' || /^(?:⚠|!)\s*.*(?:PROPOSED ONLY|NOT PROVEN)/im.test(hdr));

  let evidenceStatus = 'GROUNDED';
  if (declined) evidenceStatus = 'ABSTAINED';
  else if (thin || results.length === 0) evidenceStatus = 'THIN_EVIDENCE';
  else if (proven) evidenceStatus = 'PROVEN_CODE';
  else if (proposedOnly) evidenceStatus = 'PROPOSED_ADR';
  else if (fastLane) evidenceStatus = 'CURATED_CARD';

  const ageMatch = hdr.match(/newest store\s+([\d.]+)d old,\s+oldest\s+([\d.]+)d/i);
  const snapshotAgeDays = ageMatch
    ? { newest: Number(ageMatch[1]), oldest: Number(ageMatch[2]) }
    : { newest: null, oldest: null };

  return {
    lane,
    evidenceStatus,
    abstained: declined || thin || results.length === 0,
    snapshotAgeDays,
    topRepo: results[0]?.repo || null,
    results,
  };
}

function buildModeGuidance(effectiveMode, parsed, liveDelegationHint) {
  if (liveDelegationHint) {
    return `Live operational state detected: verify via Cognitum MCP \`${liveDelegationHint.tool}\` (${liveDelegationHint.reason})`;
  }
  if (parsed.evidenceStatus === 'ABSTAINED' || parsed.evidenceStatus === 'THIN_EVIDENCE') {
    return 'Evidence is thin or declined: do not fabricate capabilities or claim absence; narrow the query or inspect source directly.';
  }
  if (effectiveMode === 'explain') {
    return 'Explain mode: lead with the plain-English mental model and how the pieces fit together before citing file paths.';
  }
  if (effectiveMode === 'recommend') {
    return 'Recommend mode: name the best-fit RuvNet tool, explain why it fits this use case, and state one concrete first step.';
  }
  if (parsed.evidenceStatus === 'PROPOSED_ADR') {
    return 'Operate mode: evidence reflects a PROPOSED ADR/design doc, not verified shipped code — state that distinction explicitly.';
  }
  return 'Operate mode: ground concrete actions in the exact cited repository, file path, and verified symbols above.';
}

/**
 * Enrich a `search_ruvnet` MCP tool result with additive `structuredContent.advisory` and `_meta`.
 * Preserves ALL upstream `structuredContent` fields (`answer`, `retrieval`, `grounding`, `cardLane`, etc.)
 * and NEVER mutates error, outage, disabled, or non-plain-object responses.
 */
export function enrichSearchResult(result, { query = '', mode = 'auto' } = {}) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;

  const parsed = parseSearchResult(result);
  // Never mutate error, GONG outage, or disabled responses
  if (parsed.lane === 'error' || parsed.lane === 'disabled') {
    return result;
  }

  const requestedMode = VALID_MODES.has(mode) ? mode : 'auto';
  const effectiveMode = inferMode(query, requestedMode);
  const liveDelegationHint = detectLiveDelegationHint(query);
  const modeGuidance = buildModeGuidance(effectiveMode, parsed, liveDelegationHint);

  const advisory = {
    schemaVersion: '1.0',
    query: String(query || ''),
    requestedMode,
    effectiveMode,
    lane: parsed.lane,
    evidenceStatus: parsed.evidenceStatus,
    abstained: parsed.abstained,
    snapshotAgeDays: parsed.snapshotAgeDays,
    topRepo: parsed.topRepo,
    results: parsed.results,
    liveDelegationHint,
    modeGuidance,
  };

  const existingSc = result.structuredContent && typeof result.structuredContent === 'object' && !Array.isArray(result.structuredContent)
    ? result.structuredContent
    : {};

  // Merge additively so upstream `answer`, `retrieval`, `grounding`, `implementation`, `cardLane`, etc. remain 100% intact!
  const structuredContent = {
    ...existingSc,
    advisory,
  };

  const _meta = {
    ...(result._meta && typeof result._meta === 'object' && !Array.isArray(result._meta) ? result._meta : {}),
    'ruvnet/kind': 'search',
    'ruvnet/lane': parsed.lane,
    'ruvnet/mode': effectiveMode,
    'ruvnet/evidenceStatus': parsed.evidenceStatus,
  };

  // Preserve original content byte-for-byte in default 'auto' mode; append concise mode footer only when explicit mode requested.
  let content = result.content;
  if (requestedMode !== 'auto' && Array.isArray(result.content) && result.content.length > 0 && typeof result.content[0]?.text === 'string') {
    const first = { ...result.content[0], text: `${result.content[0].text}\n\n[mode=${effectiveMode} | status=${parsed.evidenceStatus}] ${modeGuidance}` };
    content = [first, ...result.content.slice(1)];
  }

  return {
    ...result,
    content,
    structuredContent,
    _meta,
  };
}
