#!/usr/bin/env node
/**
 * ingest-cognitum-public-docs.mjs — Public Cognitum MCP documentation ingester & recall gate.
 *
 * Fetches all public `cognitum://` Markdown resources from https://api.cognitum.one/v1/mcp/sse
 * (`resources/list` + `resources/read`), writes clean Markdown files under
 * `~/.cache/ruvnet-brain/cognitum-public-docs-src/`, builds `cognitum-public-docs.big.rvf` into
 * the active RuvNet Brain store root (`~/.cache/ruvnet-brain/kb/`) using `Xenova/bge-base-en-v1.5`
 * via `kb/forge-refresh.mjs`, stamps update-safe metadata (`updateManaged: false` in SOURCE.json,
 * capability card, repo aliases), and verifies recall against the built store.
 *
 * PUBLIC-ONLY BOUNDARY:
 *   All `cognitum://` resources exposed by https://api.cognitum.one/v1/mcp/sse are 100% public
 *   documentation. This store (`cognitum-public-docs`) is strictly separate from
 *   `kb/PRIVATE-STORES.json` and contains zero private source code.
 *
 * Usage:
 *   node scripts/ingest-cognitum-public-docs.mjs                # sync, forge .big.rvf, stamp & verify
 *   node scripts/ingest-cognitum-public-docs.mjs --dry-run      # fetch & validate all resources without writing
 *   node scripts/ingest-cognitum-public-docs.mjs --full         # force re-write & re-forge even if unchanged
 *   node scripts/ingest-cognitum-public-docs.mjs --verify-only  # run recall gate against existing store
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { storeRoot } from '../kb/store-root.mjs';
import { isDirectInvocation } from '../plugin/scripts/entrypoint.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const KB_TOOLS = path.join(ROOT, 'kb');
export const STORE_NAME = 'cognitum-public-docs';
export const DEFAULT_MCP_URL = 'https://api.cognitum.one/v1/mcp/sse';
export const RECALL_GATE_PCT = 98.0;

export const CAPABILITY_CARD_BODY =
  'Official public Cognitum One platform and Seed appliance documentation '
  + '(`https://api.cognitum.one/v1/mcp/sse`, 12 public `cognitum://` Markdown resources). '
  + 'Covers the Cognitum Seed ARM edge AI appliance overview and quickstart, authentication '
  + '(`cog_` API keys, Ed25519 device signatures, bearer tokens, OAuth permissions), official '
  + 'SDK references (`@cognitum/sdk` for Node.js/TypeScript, `cognitum` PyPI package for Python, '
  + 'and `cognitum-rs` crate for Rust), REST API endpoints and rate limits, MCP tools reference '
  + '(`health_check`, `catalog_browse`, `lead_subscribe`, `order_status`, `contact_send`, '
  + '`security_verify`, `fleet_status`, `docs_search`), error codes and retry strategies, Seed '
  + 'device lifecycle and OTA firmware updates, security best practices, and `pi.ruv.io` Brain '
  + 'federated intelligence integration. Reach for this store for public Cognitum SDK usage, '
  + 'REST/MCP APIs, Seed OTA workflows, and error handling — strictly public documentation, '
  + 'separate from private repositories.';

export const REPO_ALIASES = [
  'cognitum docs',
  'cognitum public docs',
  'cognitum documentation',
  '@cognitum/sdk',
  'cognitum-rs',
  'api.cognitum.one',
  'cognitum mcp',
  'cognitum sdk',
];

export function defaultSrcDir(home = process.env.HOME || os.homedir() || '/tmp') {
  return path.join(home, '.cache', 'ruvnet-brain', 'cognitum-public-docs-src');
}

export function parseCliArgs(argv = process.argv.slice(2), env = process.env) {
  const argValue = (flag, fallback) => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && argv[idx + 1] && !argv[idx + 1].startsWith('--') ? argv[idx + 1] : fallback;
  };
  return {
    help: argv.includes('--help') || argv.includes('-h'),
    dryRun: argv.includes('--dry-run'),
    full: argv.includes('--full'),
    verifyOnly: argv.includes('--verify-only'),
    mcpUrl: argValue('--url', env.COGNITUM_MCP_URL || DEFAULT_MCP_URL),
    srcDir: path.resolve(argValue('--src-dir', env.COGNITUM_DOCS_SRC_DIR || defaultSrcDir())),
    kbOut: path.resolve(argValue('--out', storeRoot(env))),
  };
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

/**
 * Parse either a plain JSON-RPC payload or an SSE-framed `data: {...}` stream
 * and return the matching JSON-RPC response object.
 */
export function parseRpcPayload(rawBody, contentType = '', expectedId = null) {
  const body = String(rawBody || '').trim();
  if (!body) throw new Error('Empty JSON-RPC response body');

  if (!/text\/event-stream/i.test(contentType) && body.startsWith('{')) {
    const parsed = JSON.parse(body);
    if (parsed.error) {
      throw new Error(`MCP JSON-RPC error ${parsed.error.code ?? 'unknown'}: ${parsed.error.message || JSON.stringify(parsed.error)}`);
    }
    return parsed;
  }

  const messages = [];
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const data = trimmed.slice('data:'.length).trim();
    if (!data || data === '[DONE]') continue;
    try {
      messages.push(JSON.parse(data));
    } catch {
      // Ignore non-JSON SSE heartbeat/comment frames.
    }
  }
  const match =
    (expectedId != null && messages.find((m) => m?.id === expectedId && (m.result !== undefined || m.error !== undefined)))
    || messages.find((m) => m?.result !== undefined || m?.error !== undefined);
  if (!match) {
    throw new Error('Could not find JSON-RPC result in SSE response');
  }
  if (match.error) {
    throw new Error(`MCP JSON-RPC error ${match.error.code ?? 'unknown'}: ${match.error.message || JSON.stringify(match.error)}`);
  }
  return match;
}

export async function rpcCall(mcpUrl, method, params = {}, id = 1, { timeoutMs = 30_000, fetchImpl = globalThis.fetch } = {}) {
  const res = await fetchImpl(mcpUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'user-agent': 'ruvnet-brain-cognitum-public-docs/1.0',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${method} returned HTTP ${res.status}: ${text.slice(0, 240)}`);
  }
  const payload = parseRpcPayload(text, res.headers.get('content-type') || '', id);
  if (!payload || payload.result === undefined) {
    throw new Error(`${method} returned no result payload`);
  }
  return payload.result;
}

/** Map `cognitum://guide/sdk/node` -> `guide/sdk/node.md` safely (rejecting path traversal). */
export function uriToRelativePath(uri) {
  const raw = String(uri || '').trim();
  if (!raw.startsWith('cognitum://')) {
    throw new Error(`Refusing non-cognitum resource URI: ${raw}`);
  }
  const suffix = raw.slice('cognitum://'.length).replace(/^\/+|\/+$/g, '');
  if (!suffix) throw new Error(`Empty path in resource URI: ${raw}`);
  const segments = suffix.split('/').filter(Boolean);
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || !/^[a-z0-9][a-z0-9._-]*$/i.test(seg)) {
      throw new Error(`Unsafe URI segment "${seg}" in ${raw}`);
    }
  }
  const last = segments[segments.length - 1];
  segments[segments.length - 1] = last.endsWith('.md') ? last : `${last}.md`;
  return segments.join('/');
}

/** Render clean Markdown while preserving line-1 `# H1` so `forge-corpus.mjs` extracts exact titles. */
export function renderMarkdownDoc(doc, mcpUrl = DEFAULT_MCP_URL) {
  const normalized = String(doc.text || '').replace(/\r\n/g, '\n').trim();
  const lines = normalized.split('\n');
  const hasH1 = /^#\s+/.test(lines[0] || '');
  const heading = hasH1 ? lines[0] : `# ${doc.name || doc.uri}`;
  const rest = hasH1 ? lines.slice(1).join('\n').replace(/^\n+/, '') : normalized;
  const banner = [
    `> **Source:** Cognitum Public MCP Documentation (${mcpUrl})`,
    `> **Resource URI:** \`${doc.uri}\` | **Name:** ${doc.name || path.basename(doc.relPath, '.md')} | **MIME:** \`${doc.mimeType || 'text/markdown'}\` | **Visibility:** Public documentation`,
  ].join('\n');
  return `${heading}\n\n${banner}\n\n${rest}\n`;
}

/**
 * Fetch and validate all public `cognitum://` documentation resources via `resources/list` + `resources/read`.
 */
export async function fetchCognitumPublicDocs(mcpUrl = DEFAULT_MCP_URL, { fetchImpl = globalThis.fetch, timeoutMs = 30_000 } = {}) {
  const listResult = await rpcCall(mcpUrl, 'resources/list', {}, 1, { fetchImpl, timeoutMs });
  const listed = Array.isArray(listResult?.resources) ? listResult.resources : [];
  const publicResources = listed.filter((r) => r && typeof r.uri === 'string' && r.uri.startsWith('cognitum://'));
  if (!publicResources.length) {
    throw new Error(`resources/list at ${mcpUrl} returned 0 public cognitum:// resources`);
  }

  const docs = [];
  for (let i = 0; i < publicResources.length; i++) {
    const meta = publicResources[i];
    const relPath = uriToRelativePath(meta.uri);
    const readResult = await rpcCall(mcpUrl, 'resources/read', { uri: meta.uri }, i + 2, { fetchImpl, timeoutMs });
    const contents = Array.isArray(readResult?.contents) ? readResult.contents : [];
    const content =
      contents.find((c) => c?.uri === meta.uri && typeof c.text === 'string')
      || contents.find((c) => typeof c?.text === 'string');
    if (!content || !content.text.trim()) {
      throw new Error(`resources/read returned empty text for ${meta.uri}`);
    }
    const text = content.text;
    const h1 = (text.match(/^#\s+(.+)$/m)?.[1] || meta.name || relPath).trim();
    const mimeType = content.mimeType || meta.mimeType || 'text/markdown';
    docs.push({
      uri: meta.uri,
      name: meta.name || h1,
      description: meta.description || '',
      mimeType,
      relPath,
      h1,
      text,
      bytes: Buffer.byteLength(text, 'utf8'),
      sha256: sha256Text(text),
    });
  }
  return docs;
}

function walkMarkdownFiles(dir, prefix = '', out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? path.posix.join(prefix, entry.name) : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdownFiles(full, rel, out);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(rel);
    }
  }
  return out;
}

function pruneEmptyDirs(dir, keepRoot = true) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith('.')) {
      pruneEmptyDirs(path.join(dir, entry.name), false);
    }
  }
  if (!keepRoot && fs.readdirSync(dir).length === 0) {
    fs.rmdirSync(dir);
  }
}

/** Write clean Markdown files under `srcDir` and remove any stale `.md` files from prior syncs. */
export function writeSourceDocs(srcDir, docs, mcpUrl = DEFAULT_MCP_URL) {
  fs.mkdirSync(srcDir, { recursive: true });
  const expectedRelPaths = new Set();
  let written = 0;

  for (const doc of docs) {
    expectedRelPaths.add(doc.relPath);
    const dest = path.join(srcDir, doc.relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const rendered = renderMarkdownDoc(doc, mcpUrl);
    const prev = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
    if (prev !== rendered) {
      fs.writeFileSync(dest, rendered, 'utf8');
      written++;
    }
  }

  let removed = 0;
  for (const existingRel of walkMarkdownFiles(srcDir)) {
    if (!expectedRelPaths.has(existingRel)) {
      fs.unlinkSync(path.join(srcDir, existingRel));
      removed++;
    }
  }
  pruneEmptyDirs(srcDir, true);
  return { written, removed, total: docs.length };
}

/**
 * Resolve native/ONNX dependency env vars so `forge-refresh.mjs` and `corpus-qa.mjs` work from
 * either the primary repo checkout, a git worktree, or an installed `~/.cache/ruvnet-brain/kb`.
 */
export function resolveForgeEnv(kbOut, baseEnv = process.env) {
  const env = { ...baseEnv };
  if (!env.RUVNET_BIG_SHARDS) env.RUVNET_BIG_SHARDS = '1';

  const defaultKbOut = storeRoot(baseEnv);
  const moduleRoots = [
    path.join(KB_TOOLS, 'node_modules'),
    path.join(kbOut, 'node_modules'),
    path.join(ROOT, 'node_modules'),
    path.join(defaultKbOut, 'node_modules'),
  ];
  if (!env.RVF_MODULE_PATH) {
    const rvfRoot = moduleRoots.find((dir) => fs.existsSync(path.join(dir, '@ruvector', 'rvf')));
    if (rvfRoot) env.RVF_MODULE_PATH = rvfRoot;
  }
  if (!env.XENOVA_PATH) {
    const xenovaPkg = moduleRoots
      .map((dir) => path.join(dir, '@xenova', 'transformers'))
      .find((dir) => fs.existsSync(path.join(dir, 'src', 'transformers.js')));
    if (xenovaPkg) env.XENOVA_PATH = xenovaPkg;
  }
  if (!env.KB_MODEL_CACHE) {
    const modelCandidates = [
      path.join(path.dirname(kbOut), 'models'),
      path.join(path.dirname(defaultKbOut), 'models'),
    ];
    const cachedModels = modelCandidates.find((dir) =>
      fs.existsSync(path.join(dir, 'Xenova', 'bge-base-en-v1.5')));
    if (cachedModels) env.KB_MODEL_CACHE = cachedModels;
  }
  return env;
}

/**
 * Stamp update-safe SOURCE.json (`updateManaged: false`), capability-cards.md, and repo-aliases.json.
 * Strictly public: never modifies `PRIVATE-STORES.json`.
 */
export function stampBrainMetadata(kbOut, resourceCount, mcpUrl = DEFAULT_MCP_URL) {
  fs.mkdirSync(kbOut, { recursive: true });

  // 1. SOURCE.json (updateManaged: false prevents nightly forge-update.mjs from wiping this store)
  const sourceJsonPath = path.join(kbOut, 'SOURCE.json');
  let src = { builder: 'rvf-kb-forge', stores: {} };
  if (fs.existsSync(sourceJsonPath)) {
    try { src = JSON.parse(fs.readFileSync(sourceJsonPath, 'utf8')); } catch { src = { builder: 'rvf-kb-forge', stores: {} }; }
  }
  src.stores ||= {};
  src.stores[STORE_NAME] = {
    ...(src.stores[STORE_NAME] || {}),
    kbName: STORE_NAME,
    origin: 'local-ingest',
    updateManaged: false,
    url: mcpUrl,
    resources: resourceCount,
    updatedAt: new Date().toISOString(),
    description: 'Public Cognitum One platform & Seed documentation fetched from https://api.cognitum.one/v1/mcp/sse (SDKs, REST API, MCP tools, errors, devices, auth, security, pi.ruv.io Brain).',
  };
  fs.writeFileSync(sourceJsonPath, `${JSON.stringify(src, null, 2)}\n`, 'utf8');

  // 2. capability-cards.md (append cleanly at end if absent; keeps existing public bytes intact)
  const cardPath = path.join(kbOut, 'capability-cards.md');
  const cardSection = `## ${STORE_NAME}\n${CAPABILITY_CARD_BODY}\n`;
  if (fs.existsSync(cardPath)) {
    const existingCards = fs.readFileSync(cardPath, 'utf8');
    if (!new RegExp(`^##\\s+${STORE_NAME}\\b`, 'm').test(existingCards)) {
      const prefix = existingCards.trimEnd();
      fs.writeFileSync(cardPath, `${prefix ? `${prefix}\n\n` : ''}${cardSection}`, 'utf8');
    }
  } else {
    fs.writeFileSync(cardPath, `# Capability Cards\n\n${cardSection}`, 'utf8');
  }

  // 3. repo-aliases.json
  const aliasPath = path.join(kbOut, 'repo-aliases.json');
  let aliases = {};
  if (fs.existsSync(aliasPath)) {
    try { aliases = JSON.parse(fs.readFileSync(aliasPath, 'utf8')); } catch { aliases = {}; }
  }
  aliases[STORE_NAME] = [...REPO_ALIASES];
  fs.writeFileSync(aliasPath, `${JSON.stringify(aliases, null, 2)}\n`, 'utf8');
}

function buildRecallCases(docs) {
  return docs.map((doc) => ({
    relPath: doc.relPath,
    uri: doc.uri,
    query: `Cognitum ${doc.name} ${doc.description}`.trim(),
  }));
}

/** Verify every ingested public Cognitum doc is retrievable via the RuvNet Brain search pipeline. */
export async function verifyRecall(kbOut, srcDir, docs, env = process.env) {
  const askAllFile = fs.existsSync(path.join(kbOut, 'forge-ask-all.mjs'))
    ? path.join(kbOut, 'forge-ask-all.mjs')
    : path.join(KB_TOOLS, 'forge-ask-all.mjs');

  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && process.env[k] === undefined) process.env[k] = v;
  }

  const { searchAll } = await import(pathToFileURL(askAllFile).href);
  const cases = buildRecallCases(docs);
  let hit1 = 0;
  let hit5 = 0;
  const results = [];

  console.log(`\n[${STORE_NAME}] === RUNNING RECALL GATE (${cases.length} public docs, target >=${RECALL_GATE_PCT}%) ===`);
  for (const tc of cases) {
    const res = await searchAll({ dir: kbOut, repos: [STORE_NAME], query: tc.query, k: 5 });
    const rows = res.results || [];
    const idx = rows.findIndex((r) => r.path === tc.relPath);
    if (idx === 0) hit1++;
    if (idx >= 0) hit5++;
    results.push({ uri: tc.uri, path: tc.relPath, rank: idx + 1, pass: idx >= 0, top1: rows[0]?.path || 'none' });
    console.log(`  ${idx >= 0 ? 'PASS' : 'FAIL'} rank=#${idx + 1} ${tc.uri} -> ${tc.relPath} (top1=${rows[0]?.path || 'none'})`);
  }

  const pct = Number(((hit5 * 100) / cases.length).toFixed(2));
  const report = {
    timestamp: new Date().toISOString(),
    store: STORE_NAME,
    kbOut,
    gatePct: RECALL_GATE_PCT,
    passed: pct >= RECALL_GATE_PCT,
    hit1,
    hit5,
    total: cases.length,
    pct,
    results,
  };
  const stateDir = path.join(srcDir, '.cache');
  fs.mkdirSync(stateDir, { recursive: true });
  const reportFile = path.join(stateDir, 'last-recall-report.json');
  fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`[${STORE_NAME}] RECALL@5: ${hit5}/${cases.length} (${pct}%, Hit@1=${hit1}/${cases.length}) — ${report.passed ? 'PASS' : 'FAIL'}`);
  console.log(`[${STORE_NAME}] Receipt: ${reportFile}`);
  if (!report.passed) {
    throw new Error(`Recall gate FAILED: ${pct}% < ${RECALL_GATE_PCT}%`);
  }
  return report;
}

function cacheSnapshotMatches(cacheFile, docs, srcDir) {
  if (!fs.existsSync(cacheFile)) return false;
  try {
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (cached.schemaVersion !== 1 || !Array.isArray(cached.docs)) return false;
    if (cached.docs.length !== docs.length) return false;
    const prevByUri = new Map(cached.docs.map((d) => [d.uri, d]));
    return docs.every((d) => {
      const prev = prevByUri.get(d.uri);
      return prev
        && prev.sha256 === d.sha256
        && prev.relPath === d.relPath
        && fs.existsSync(path.join(srcDir, d.relPath));
    });
  } catch {
    return false;
  }
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseCliArgs(argv);
  if (opts.help) {
    console.log([
      `Usage: node scripts/ingest-cognitum-public-docs.mjs [options]`,
      '',
      'Options:',
      `  --dry-run         Fetch & validate all cognitum:// resources without writing to KB`,
      `  --full            Force re-write and re-forge even if content hashes match`,
      `  --verify-only     Verify recall against existing ${STORE_NAME}.big.rvf`,
      `  --url <url>       Override MCP SSE endpoint (default: ${DEFAULT_MCP_URL})`,
      `  --src-dir <dir>   Override markdown staging dir (default: ${defaultSrcDir()})`,
      `  --out <dir>       Override KB output dir (default: ${storeRoot()})`,
    ].join('\n'));
    return;
  }

  const stateDir = path.join(opts.srcDir, '.cache');
  const cacheFile = path.join(stateDir, 'capture-cache.json');
  if (opts.verifyOnly) {
    if (!fs.existsSync(cacheFile)) {
      throw new Error(`--verify-only requires an existing capture cache at ${cacheFile}`);
    }
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    const env = resolveForgeEnv(opts.kbOut);
    stampBrainMetadata(opts.kbOut, cached.docs.length, opts.mcpUrl);
    await verifyRecall(opts.kbOut, opts.srcDir, cached.docs, env);
    return;
  }

  console.log(`[${STORE_NAME}] querying ${opts.mcpUrl} (resources/list + resources/read)…`);
  const docs = await fetchCognitumPublicDocs(opts.mcpUrl);
  const totalBytes = docs.reduce((sum, d) => sum + d.bytes, 0);

  if (opts.dryRun) {
    console.log(`[${STORE_NAME}] DRY RUN — validated ${docs.length} public resources (${totalBytes.toLocaleString()} bytes, ${(totalBytes / 1024).toFixed(1)} KB); wrote nothing to disk.`);
    for (let i = 0; i < docs.length; i++) {
      const d = docs[i];
      console.log(`  ${String(i + 1).padStart(2)}. ${d.uri.padEnd(30)} | ${String(d.bytes).padStart(5)} B | ${d.relPath.padEnd(24)} | ${d.h1}`);
    }
    return;
  }

  const rvfFile = path.join(opts.kbOut, `${STORE_NAME}.big.rvf`);
  const embedFile = `${rvfFile}.embed.json`;
  const passagesFile = path.join(opts.kbOut, `${STORE_NAME}.passages.jsonl`);
  const artifactsExist = fs.existsSync(rvfFile) && fs.existsSync(embedFile) && fs.existsSync(passagesFile);

  if (!opts.full && artifactsExist && cacheSnapshotMatches(cacheFile, docs, opts.srcDir)) {
    stampBrainMetadata(opts.kbOut, docs.length, opts.mcpUrl);
    console.log(`[${STORE_NAME}] up to date (${docs.length} public resources, ${totalBytes} bytes) — no rebuild needed.`);
    return;
  }

  const syncStats = writeSourceDocs(opts.srcDir, docs, opts.mcpUrl);
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(cacheFile, `${JSON.stringify({
    schemaVersion: 1,
    mcpUrl: opts.mcpUrl,
    capturedAt: new Date().toISOString(),
    totalBytes,
    docs: docs.map(({ uri, name, description, mimeType, relPath, h1, bytes, sha256 }) => ({
      uri, name, description, mimeType, relPath, h1, bytes, sha256,
    })),
  }, null, 2)}\n`, 'utf8');
  console.log(`[${STORE_NAME}] staged ${syncStats.total} markdown files in ${opts.srcDir} (written=${syncStats.written}, removed=${syncStats.removed})`);

  const env = resolveForgeEnv(opts.kbOut);
  console.log(`[${STORE_NAME}] forging bge-768 RVF store into ${opts.kbOut}…`);
  execFileSync(
    process.execPath,
    [
      'forge-refresh.mjs',
      '--repo', opts.srcDir,
      '--out', opts.kbOut,
      '--name', STORE_NAME,
      '--full', '.',
    ],
    { cwd: KB_TOOLS, stdio: 'inherit', env },
  );

  stampBrainMetadata(opts.kbOut, docs.length, opts.mcpUrl);
  await verifyRecall(opts.kbOut, opts.srcDir, docs, env);
  console.log(`[${STORE_NAME}] DONE — ${docs.length} public resources (${(totalBytes / 1024).toFixed(1)} KB) forged & verified in ${rvfFile}`);
}

if (isDirectInvocation(import.meta.url)) {
  main().catch((err) => {
    console.error(`[${STORE_NAME}] ERROR: ${err?.stack || err?.message || err}`);
    process.exit(1);
  });
}
