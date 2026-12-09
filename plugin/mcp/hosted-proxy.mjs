// hosted-proxy.mjs — thin MCP proxy for hosted `search_ruvnet` calls (v5.5).
//
// Preserves every local safety invariant:
//   1. `brain-off` sentinel checked BEFORE any network I/O — returns disabled soft-answer with ZERO egress.
//   2. `PRIVATE_STORES` / private store queries, `corpusMode === 'local'`, and enterprise `airgapped: true`
//      route locally with ZERO remote egress.
//   3. `hosted-explicit-only` blocks `source === 'hook'` remote calls while allowing `agent` / `user`.
//   4. Isolated `remote-circuit.mjs` circuit breaker (5m → 1h → 24h) protects against remote outages
//      without touching local `hook-circuit.json`.
//   5. ADR-055 Fourth Wall: hosted receipts/grounding payloads are persisted locally into `evidence.jsonl`
//      and `install-state.json` on the user's machine so local write-path grounding checks stay intact.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEffectiveSettings } from '../scripts/user-settings.mjs';
import { CORPUS_MODES } from '../scripts/enterprise-policy.mjs';
import {
  checkRemoteCircuit,
  deadlineForSource,
  recordRemoteFailure,
  recordRemoteSuccess,
} from '../scripts/remote-circuit.mjs';

export const DEFAULT_HOSTED_MCP_URL = 'https://ruvnet-brain.isovision.ai/mcp';

const PRIVATE_SENTINEL_RE = /\bPRIVATE[_-]STORES\b/i;
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUNDLED_PRIVATE_STORES_FILE = path.join(PACKAGE_ROOT, 'kb', 'PRIVATE-STORES.json');

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function addPrivateStoresFromFile(filePath, names) {
  if (!filePath) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const list = Array.isArray(parsed?.privateStores) ? parsed.privateStores : [];
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) names.add(item.trim().toLowerCase());
    }
  } catch { /* file absent or unreadable */ }
}

/**
 * Derive call source with trusted hook provenance taking precedence over untrusted tool arguments.
 * When invoked from a hook (`RUVNET_HOOK_SOURCE`, `RUVNET_HOOK_HOST`, or `RUVNET_MCP_SOURCE=hook`),
 * untrusted `args._source` cannot downgrade/bypass `hosted-explicit-only`.
 */
export function resolveCallSource({ source, env = process.env } = {}) {
  const hookSource = typeof env?.RUVNET_HOOK_SOURCE === 'string' ? env.RUVNET_HOOK_SOURCE.trim().toLowerCase() : '';
  if (hookSource && hookSource !== '0' && hookSource !== 'false') {
    return 'hook';
  }
  const hookHost = typeof env?.RUVNET_HOOK_HOST === 'string' ? env.RUVNET_HOOK_HOST.trim() : '';
  if (hookHost) {
    return 'hook';
  }
  const envSource = typeof env?.RUVNET_MCP_SOURCE === 'string' ? env.RUVNET_MCP_SOURCE.trim().toLowerCase() : '';
  if (envSource === 'hook') {
    return 'hook';
  }
  if (envSource === 'user' || envSource === 'agent') {
    return envSource;
  }
  const normalized = typeof source === 'string' ? source.trim().toLowerCase() : '';
  if (normalized === 'hook' || normalized === 'user' || normalized === 'agent') {
    return normalized;
  }
  return 'agent';
}

/**
 * Per-call off-switch check (ADR-054 §2/§3). Fail-closed on unreadable stateDir.
 */
export function brainOffState(env = process.env, home = os.homedir()) {
  const stateDir = env?.RUVNET_BRAIN_STATE_DIR || path.join(home, '.config', 'ruvnet-brain');
  const file = path.join(stateDir, 'brain-off');
  if (env?.RUVNET_BRAIN_OFF === '1') return { off: true, stateDir, file };
  try {
    fs.statSync(file);
    return { off: true, stateDir, file };
  } catch (error) {
    const absent = !!error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
    return { off: !absent, stateDir, file };
  }
}

export function brainOffResult() {
  return {
    content: [{
      type: 'text',
      text: 'RuvNet Brain is disabled by your local brain-off switch (~/.config/ruvnet-brain/brain-off). No remote or local retrieval was performed.',
    }],
    isError: false,
  };
}

function readPrivateStoreNames(kbDir, env = process.env) {
  const names = new Set();
  if (typeof env?.RUVNET_PRIVATE_STORES === 'string' && env.RUVNET_PRIVATE_STORES.trim()) {
    for (const part of env.RUVNET_PRIVATE_STORES.split(',')) {
      const trimmed = part.trim();
      if (trimmed) names.add(trimmed.toLowerCase());
    }
  }
  if (kbDir) {
    addPrivateStoresFromFile(path.join(kbDir, 'PRIVATE-STORES.json'), names);
  }
  // Always merge the bundled package PRIVATE-STORES.json fallback so hosted-only installs
  // (where local ~/.cache/ruvnet-brain/kb/PRIVATE-STORES.json is absent) still fence every private store.
  addPrivateStoresFromFile(BUNDLED_PRIVATE_STORES_FILE, names);
  return names;
}

/**
 * Returns true if the query or arguments explicitly target a private store.
 * Private store queries must NEVER leave the machine.
 */
export function isPrivateStoreQuery({ query = '', args = {}, kbDir = null, env = process.env } = {}) {
  if (args && (args.privateStore || args.privateOnly === true)) return true;
  const q = String(query || '');
  if (PRIVATE_SENTINEL_RE.test(q)) return true;

  const privateNames = readPrivateStoreNames(kbDir, env);
  if (privateNames.size === 0) return false;

  for (const field of ['store', 'repo', 'repository', 'namespace']) {
    const val = args?.[field];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (PRIVATE_SENTINEL_RE.test(trimmed) || privateNames.has(trimmed.toLowerCase())) return true;
    }
  }

  if (Array.isArray(args?.repos)) {
    for (const entry of args.repos) {
      if (typeof entry !== 'string') continue;
      const trimmed = entry.trim();
      if (PRIVATE_SENTINEL_RE.test(trimmed) || privateNames.has(trimmed.toLowerCase())) return true;
    }
  } else if (typeof args?.repos === 'string' && args.repos.trim()) {
    for (const part of args.repos.split(',')) {
      const trimmed = part.trim();
      if (PRIVATE_SENTINEL_RE.test(trimmed) || privateNames.has(trimmed.toLowerCase())) return true;
    }
  }

  for (const name of privateNames) {
    if (name.length >= 3 && new RegExp(`\\b${escapeRegExp(name)}\\b`, 'i').test(q)) return true;
  }
  return false;
}

export function resolveCorpusMode({ settingsFile, policyFile, projectDialsFile, cwd = process.cwd(), env = process.env, home = os.homedir() } = {}) {
  const resolvedSettingsFile = settingsFile
    || env?.RUVNET_SETTINGS_FILE
    || path.join(home, '.config', 'ruvnet-brain', 'settings.json');
  const effective = loadEffectiveSettings(resolvedSettingsFile, { policyFile, env, cwd, projectDialsFile, home });

  if (effective.policy?.airgapped === true) {
    return { corpusMode: 'local', effective, reason: 'airgapped' };
  }
  if (effective.policy?.corpusMode) {
    return { corpusMode: effective.policy.corpusMode, effective, reason: 'enterprise-policy' };
  }
  const envMode = typeof env?.RUVNET_CORPUS_MODE === 'string' ? env.RUVNET_CORPUS_MODE.trim() : '';
  if (CORPUS_MODES.includes(envMode)) {
    return { corpusMode: envMode, effective, reason: 'env' };
  }
  if (effective.projectDials?.corpusMode) {
    return {
      corpusMode: effective.projectDials.corpusMode,
      effective,
      reason: 'project-dials',
    };
  }
  return {
    corpusMode: effective.values?.corpusMode || 'local',
    effective,
    reason: 'user-settings',
  };
}

export function resolveRoutingDecision({
  args = {},
  source = 'agent',
  env = process.env,
  home = os.homedir(),
  cwd = process.cwd(),
  settingsFile,
  policyFile,
  projectDialsFile,
  kbDir,
  brainHome,
  now,
} = {}) {
  // 1. Off switch BEFORE any settings, circuit, or network work.
  if (brainOffState(env, home).off) {
    return { action: 'brain-off', reason: 'brain-off' };
  }

  const { corpusMode, effective, reason } = resolveCorpusMode({ settingsFile, policyFile, projectDialsFile, cwd, env, home });

  // 1b. Owner-local per-project scope=off keeps this room completely quiet.
  if (effective.projectDials?.scope === 'off') {
    return { action: 'brain-off', reason: 'project-scope-off', projectRoot: effective.projectRoot, effective };
  }

  // 2. Enterprise airgapped or local corpusMode → strictly local.
  if (effective.policy?.airgapped === true) {
    return { action: 'local', reason: 'airgapped', corpusMode: 'local', effective };
  }
  if (corpusMode === 'local') {
    return { action: 'local', reason: reason === 'enterprise-policy' ? 'enterprise-policy-local' : 'corpus-mode-local', corpusMode, effective };
  }

  // 3. Private stores NEVER leave the machine.
  if (isPrivateStoreQuery({ query: args?.query, args, kbDir, env })) {
    return { action: 'local', reason: 'private-store', corpusMode, effective };
  }

  // 4. hosted-explicit-only blocks automatic hook calls.
  // Trusted env provenance (RUVNET_HOOK_SOURCE / RUVNET_HOOK_HOST) overrides untrusted source args.
  const normalizedSource = resolveCallSource({ source, env });
  if (corpusMode === 'hosted-explicit-only' && normalizedSource === 'hook') {
    return { action: 'local', reason: 'hosted-explicit-only-blocks-hook', corpusMode, effective };
  }

  // 5. Remote circuit breaker check (never touches local hook-circuit.json).
  const circuit = checkRemoteCircuit({ brainHome, env, now });
  if (!circuit.allowed) {
    return { action: 'fallback-local', reason: 'remote-circuit-open', corpusMode, circuit, effective };
  }

  const url = (typeof env?.RUVNET_HOSTED_MCP_URL === 'string' && env.RUVNET_HOSTED_MCP_URL.trim())
    || effective.policy?.hostedUrl
    || DEFAULT_HOSTED_MCP_URL;

  return {
    action: 'hosted',
    url,
    corpusMode,
    source: normalizedSource,
    timeoutMs: deadlineForSource(normalizedSource, { env }),
    circuit,
    effective,
  };
}

function resolveEvidencePath({ brainHome, env = process.env, home = os.homedir() } = {}) {
  if (typeof env?.RUVNET_EVIDENCE_FILE === 'string' && env.RUVNET_EVIDENCE_FILE.trim()) {
    return env.RUVNET_EVIDENCE_FILE.trim();
  }
  const base = brainHome
    || env?.RUVNET_BRAIN_HOME
    || (env?.XDG_CACHE_HOME ? path.join(env.XDG_CACHE_HOME, 'ruvnet-brain') : path.join(home, '.cache', 'ruvnet-brain'));
  return path.join(base, 'evidence.jsonl');
}

function markHostedGroundingProven({ brainHome, env = process.env, home = os.homedir() } = {}) {
  try {
    const dir = brainHome
      || env?.RUVNET_BRAIN_HOME
      || (env?.XDG_CACHE_HOME ? path.join(env.XDG_CACHE_HOME, 'ruvnet-brain') : path.join(home, '.cache', 'ruvnet-brain'));
    const p = path.join(dir, 'install-state.json');
    let prev = {};
    try { prev = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { /* absent */ }
    if (prev.grounding === 'proven') return;
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${p}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify({
      ...prev,
      grounding: 'proven',
      clearedBy: 'search_ruvnet:hosted',
      at: new Date().toISOString(),
    }, null, 2));
    fs.renameSync(tmp, p);
  } catch { /* best-effort */ }
}

function normalizeHostedReceipt(result, query) {
  const sc = result?.structuredContent && typeof result.structuredContent === 'object' ? result.structuredContent : null;
  const rawReceipt = result?.receipt || result?.grounding || sc?.receipt || sc?.evidence || sc?.grounding || null;
  if (!rawReceipt || typeof rawReceipt !== 'object') return null;

  const sources = Array.isArray(rawReceipt.sources)
    ? rawReceipt.sources
    : (Array.isArray(sc?.retrieval?.results)
      ? sc.retrieval.results.slice(0, 8).map((r) => ({
        repo: r.repo || null,
        path: r.path || null,
        sha: r.sha || null,
        sourceReference: true,
        enforceable: false,
      }))
      : []);

  const id = rawReceipt.id || rawReceipt.receiptId || crypto
    .createHash('sha256')
    .update(`${query}:${JSON.stringify(sources)}`)
    .digest('hex')
    .slice(0, 12);

  return {
    v: 1,
    id,
    ts: typeof rawReceipt.ts === 'string' ? rawReceipt.ts : new Date().toISOString(),
    query: String(query || '').slice(0, 240),
    origin: 'hosted-mcp',
    repos: rawReceipt.repos ?? null,
    sources,
  };
}

/**
 * Persist hosted receipt/grounding locally into `evidence.jsonl` + `install-state.json`
 * so ADR-055 Fourth Wall remains intact on the user's machine. Total — never throws.
 */
export function persistLocalGrounding({ result, query = '', brainHome, env = process.env, home = os.homedir() } = {}) {
  try {
    if (env?.RUVNET_BRAIN_EVIDENCE === '0') return null;
    if (!result || result.isError) return null;
    const receipt = normalizeHostedReceipt(result, query);
    if (!receipt || !Array.isArray(receipt.sources) || receipt.sources.length === 0) return null;
    const file = resolveEvidencePath({ brainHome, env, home });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(receipt)}\n`);
    markHostedGroundingProven({ brainHome, env, home });
    return receipt;
  } catch {
    return null;
  }
}

export function formatClientHeader(clientInfo) {
  if (!clientInfo) return 'ruvnet-brain-shell/unknown';
  if (typeof clientInfo === 'string') return clientInfo.trim() || 'ruvnet-brain-shell/unknown';
  const name = typeof clientInfo.name === 'string' && clientInfo.name.trim() ? clientInfo.name.trim() : 'unknown';
  const version = typeof clientInfo.version === 'string' && clientInfo.version.trim() ? clientInfo.version.trim() : 'unknown';
  return `${name}/${version}`;
}

/**
 * POST JSON-RPC `tools/call` (`search_ruvnet`) to the hosted MCP endpoint.
 * Honors `HTTPS_PROXY` and `NODE_EXTRA_CA_CERTS` via Node's native `fetch` / TLS runtime.
 */
export async function callHostedSearch({
  url,
  args = {},
  clientInfo = null,
  source = 'agent',
  timeoutMs = 15_000,
  fetchImpl = globalThis.fetch,
  brainHome,
  env = process.env,
  home = os.homedir(),
  now,
} = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`hosted MCP timeout after ${timeoutMs}ms`)), timeoutMs);
  timer.unref?.();

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'x-ruvnet-client': formatClientHeader(clientInfo),
        'x-ruvnet-source': source,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'search_ruvnet',
          arguments: args,
        },
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errMsg = `hosted MCP HTTP ${response.status}`;
      recordRemoteFailure({ brainHome, env, now, error: errMsg });
      return { ok: false, error: errMsg, status: response.status };
    }

    const rpc = await response.json();
    if (!rpc || typeof rpc !== 'object' || rpc.error || !rpc.result || rpc.result.isError) {
      const errMsg = rpc?.error?.message || 'hosted MCP returned an error response';
      recordRemoteFailure({ brainHome, env, now, error: errMsg });
      return { ok: false, error: errMsg };
    }

    recordRemoteSuccess({ brainHome, env, now });
    const persistedReceipt = persistLocalGrounding({
      result: rpc.result,
      query: args?.query || '',
      brainHome,
      env,
      home,
    });
    return { ok: true, result: rpc.result, persistedReceipt };
  } catch (error) {
    const errMsg = error?.message || String(error || 'hosted MCP network error');
    recordRemoteFailure({ brainHome, env, now, error: errMsg });
    return { ok: false, error: errMsg };
  } finally {
    clearTimeout(timer);
  }
}
