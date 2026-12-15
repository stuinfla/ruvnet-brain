// scripts/ontology-concepts.mjs — the concept layer: how a crate or package applies (domain), what it is used as
// (usage), how big it is (complexity) and how finished it looks (completeness). ADR-111, decision 12.
//
// Like the languages and the roles, each of these is a small FIXED table, so a unit points at a shared node and
// "everything that applies to vector search" is one lookup. Every edge names the rule that made it and the
// evidence behind it, and nothing comes from a model. Complexity and completeness are INDICATORS read from the
// indexed file list and the manifest: they say what the corpus can see, not how good the code is.
//
// Pure, like ontology-layer.mjs: no file or clock access. The layer calls buildConcepts and checkConcepts.
import path from 'node:path';
import { languageOf } from './ontology-manifests.mjs';

const by = (f) => (a, b) => (f(a) < f(b) ? -1 : f(a) > f(b) ? 1 : 0);
const r2 = (n) => Math.round(n * 100) / 100;
const push = (m, k, v) => (m.get(k) ?? m.set(k, []).get(k)).push(v);
const add = (m, k, v) => (m.get(k) ?? m.set(k, new Set()).get(k)).add(v);

/** Where a domain came from, and how sure that makes us. A second, different hit adds a little; nothing passes 0.9. */
export const DOMAIN_SOURCE = { keyword: 0.8, name: 0.75, description: 0.65, dependency: 0.6, 'store-name': 0.6 };
const BONUS = 0.05; const CAP = 0.9; const MAX_DOMAINS = 3;

/** terms: words in a name, description or keyword list. deps: package names that say the same thing. */
export const DOMAINS = {
  'vector-search': { about: 'Finding the nearest items in a large set: vector indexes, embeddings, similarity and retrieval.', terms: ['vector', 'vectors', 'hnsw', 'embedding', 'embeddings', 'similarity search', 'nearest neighbor', 'nearest neighbour', 'semantic search', 'vector database', 'diskann', 'quantization', 'rag'], deps: ['hnsw_rs', 'hnswlib', 'faiss', 'usearch', 'instant-distance', 'lancedb', 'chromadb', 'faiss-cpu'] },
  'ai-agents': { about: 'Software agents that plan, call tools and work together, and the swarms and orchestration around them.', terms: ['agent', 'agents', 'multi-agent', 'agentic', 'swarm', 'orchestration', 'autonomous'], deps: ['langchain', 'langgraph', 'crewai', 'autogen', 'llamaindex'] },
  'llm-inference': { about: 'Running or calling large language models: inference engines, model formats, prompts and completions.', terms: ['llm', 'llms', 'language model', 'inference', 'gguf', 'transformer', 'transformers', 'tokenizer', 'prompt', 'completion'], deps: ['candle-core', 'llama-cpp-2', 'openai', 'async-openai', '@anthropic-ai/sdk', 'ollama-rs', '@huggingface/transformers', 'transformers', 'anthropic'] },
  'machine-learning': { about: 'Learning from data: neural networks, training, adaptation and reinforcement learning.', terms: ['machine learning', 'neural', 'neural network', 'training', 'gradient', 'lora', 'reinforcement learning', 'deep learning', 'classifier', 'fine-tuning'], deps: ['burn', 'tch', 'onnxruntime', 'ort', 'tract-onnx', 'smartcore', 'tensorflow', 'torch', 'scikit-learn', 'sklearn'] },
  'mcp-tooling': { about: 'The Model Context Protocol: servers and tools that let an agent reach other software.', terms: ['mcp', 'model context protocol'], deps: ['rmcp', '@modelcontextprotocol/sdk', 'mcp', 'fastmcp'] },
  'cryptography-security': { about: 'Keeping data and systems safe: encryption, signatures, authentication and post-quantum schemes.', terms: ['crypto', 'cryptography', 'cryptographic', 'encryption', 'signature', 'signatures', 'post-quantum', 'zero-knowledge', 'zkp', 'authentication', 'security', 'ed25519', 'tls'], deps: ['ring', 'ed25519-dalek', 'aes-gcm', 'chacha20poly1305', 'rustls', 'argon2', 'pqcrypto', 'jsonwebtoken', 'bcrypt', 'cryptography'] },
  'distributed-p2p': { about: 'Many machines working as one: peer-to-peer networks, consensus, gossip, replication and federation.', terms: ['p2p', 'peer-to-peer', 'distributed', 'consensus', 'raft', 'gossip', 'federation', 'mesh', 'crdt', 'replication'], deps: ['libp2p', 'openraft', 'raft', 'yrs', 'automerge'] },
  quantum: { about: 'Quantum computing: circuits, qubits and simulators.', terms: ['quantum', 'qubit', 'qubits'], deps: ['qiskit', 'pennylane'] },
  'embedded-systems': { about: 'Code for small devices: firmware, microcontrollers and hardware control.', terms: ['embedded', 'firmware', 'esp32', 'microcontroller', 'no_std', 'iot', 'hardware'], deps: ['embedded-hal', 'esp-hal', 'esp-idf-svc', 'cortex-m', 'heapless', 'rppal', 'serialport'] },
  'sensing-signal': { about: 'Reading the physical world: sensors, radio and radar sensing, and signal processing.', terms: ['sensor', 'sensors', 'sensing', 'radar', 'wifi sensing', 'csi', 'signal processing', 'dsp', 'lidar', 'pose estimation', 'acoustic', 'sonar', 'presence detection', 'vital signs'], deps: ['rustfft', 'realfft', 'opencv'] },
  'science-simulation': { about: 'Modelling the natural world: simulation, physics, chemistry and bioinformatics.', terms: ['simulation', 'simulator', 'physics', 'scientific', 'genomics', 'bioinformatics', 'chemistry', 'solver'], deps: ['scipy'] },
  'graph-algorithms': { about: 'Nodes and edges: graph storage, search and partitioning algorithms.', terms: ['graph', 'graphs', 'mincut', 'min-cut', 'shortest path', 'pagerank', 'spanning tree', 'network flow'], deps: ['petgraph', 'networkx'] },
  'data-storage': { about: 'Keeping data: databases, key-value stores, caches and write-ahead logs.', terms: ['database', 'storage', 'sqlite', 'key-value', 'sql', 'wal', 'persistence', 'cache'], deps: ['rusqlite', 'sqlx', 'sled', 'redb', 'rocksdb', 'better-sqlite3', 'sqlite3', 'pg', 'redis', 'sqlalchemy', 'diesel'] },
  'web-browser': { about: 'Code that runs in the browser: WebAssembly, front-end apps and the page itself.', terms: ['wasm', 'webassembly', 'browser', 'frontend', 'front-end', 'dom', 'web ui'], deps: ['web-sys', 'react', 'react-dom', 'vue', 'svelte', 'next', 'vite'] },
  'developer-tools': { about: 'Tools for people who write software: compilers, linters, build and code generation.', terms: ['tooling', 'devtools', 'linter', 'compiler', 'build tool', 'code generation', 'codegen', 'developer tools'], deps: [] },
  'streaming-realtime': { about: 'Data in motion: streams, websockets, queues and event-driven pipelines.', terms: ['streaming', 'stream', 'real-time', 'realtime', 'websocket', 'event-driven', 'pub/sub', 'queue'], deps: ['tokio-tungstenite', 'ws', 'socket.io', 'kafkajs', 'rdkafka', 'lapin', 'nats'] },
};

export const USAGES = {
  'embedded-in-code': { about: 'Imported by other code. It is a part, and its users are other crates or packages.' },
  'command-line': { about: 'Run from a terminal by a person or a script.' },
  'standalone-app': { about: 'A program with its own entry point that runs on its own, such as an app or a desktop tool.' },
  'network-service': { about: 'A server that other programs call over a network.' },
  'agent-tool': { about: 'Offered to an AI agent as a tool, usually over MCP.' },
  'browser-runtime': { about: 'Runs inside a web page or an edge runtime, as WebAssembly or front-end code.' },
  'plugin-or-integration': { about: 'Plugs into something larger: an extension, an adapter or a connector.' },
  'learning-material': { about: 'Meant to be read and copied: a demo or sample.' },
  measurement: { about: 'Measures or checks other code: a benchmark or test helper. Not shipped as a product.' },
};

/** Size, by indexed source files (tests left out). `max` is the largest count at that level. */
export const COMPLEXITY = {
  tiny: { order: 1, max: 3, store_max: 10, about: 'A handful of source files: a single idea.' },
  small: { order: 2, max: 15, store_max: 100, about: 'One person can read it in an afternoon.' },
  medium: { order: 3, max: 60, store_max: 500, about: 'Several modules: it takes a day to find your way around.' },
  large: { order: 4, max: 250, store_max: 3000, about: 'Many modules and layers: it takes a week.' },
  huge: { order: 5, max: Infinity, store_max: Infinity, about: 'Hundreds or thousands of source files: a project in its own right.' },
};
/** Signs of a finished piece of work, by what the corpus holds. A count of signs, not a verdict on quality. */
export const COMPLETENESS = {
  stub: { order: 1, max: 2, about: 'Almost no signs of finish: little more than a manifest.' },
  early: { order: 2, max: 4, about: 'A few signs of finish. Usable by the author, not yet by others.' },
  working: { order: 3, max: 7, about: 'Documented and tested, with a version and a licence.' },
  polished: { order: 4, max: Infinity, about: 'Nearly every sign: tests, docs, examples, a changelog, CI and a 1.0 or later version.' },
};
export const CONCEPT_KINDS = { domain: DOMAINS, usage: USAGES, complexity: COMPLEXITY, completeness: COMPLETENESS };
export const CONCEPT_EDGES = ['applies_in', 'used_as', 'rated'];

const SIGNALS = { description: 1, license: 1, readme: 1, tests: 2, changelog: 1, docs: 1, examples: 1, ci: 1, 'version-0.1': 1, 'version-1.0': 1 };
const STORE_SIGNALS = ['readme', 'changelog', 'ci', 'tests', 'docs', 'examples', 'license', 'version-1.0'];
const STORE_LEVELS = { stub: 2, early: 4, working: 6 };
const levelOf = (table, n, key = 'max') => Object.entries(table).sort((a, b) => a[1].order - b[1].order).find(([, v]) => n <= v[key])[0];

const termRe = (t) => new RegExp(`(^|[^a-z0-9_])${t.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/[ -]/g, '[ -]')}(s|es)?($|[^a-z0-9_])`, 'i');
const DOMAIN_RE = Object.fromEntries(Object.entries(DOMAINS).map(([id, d]) => [id, d.terms.map((t) => [t, termRe(t)])]));

/** The domains a piece of text and a dependency list point at: [{ domain, confidence, rule, evidence }], strongest first. */
export function classifyDomain({ name = '', description = '', keywords = [], deps = [], storeName = false }) {
  const kw = (keywords ?? []).join(' | ').toLowerCase(); const nm = String(name).toLowerCase(); const ds = String(description ?? '').toLowerCase();
  const out = [];
  for (const [id, def] of Object.entries(DOMAINS)) {
    const hits = [];
    for (const [t, re] of DOMAIN_RE[id]) {
      if (storeName) { if (re.test(nm)) hits.push({ src: 'store-name', t }); continue; }
      if (re.test(kw)) hits.push({ src: 'keyword', t }); else if (re.test(nm)) hits.push({ src: 'name', t }); else if (re.test(ds)) hits.push({ src: 'description', t });
    }
    const dep = storeName ? null : (deps ?? []).find((d) => def.deps.includes(d));
    if (dep) hits.push({ src: 'dependency', t: dep });
    if (!hits.length) continue;
    const best = hits.reduce((a, h) => (DOMAIN_SOURCE[h.src] > DOMAIN_SOURCE[a.src] ? h : a));
    const more = new Set(hits.map((h) => `${h.src}:${h.t}`)).size - 1;
    const said = [...new Set(hits.map((h) => h.src))];
    out.push({ domain: id, confidence: r2(Math.min(CAP, DOMAIN_SOURCE[best.src] + BONUS * more)), rule: best.src, evidence: `${said.map((s) => `${s}: ${[...new Set(hits.filter((h) => h.src === s).map((h) => h.t))].slice(0, 3).join(', ')}`).join('; ')}` });
  }
  return out.sort((a, b) => b.confidence - a.confidence || (a.domain < b.domain ? -1 : 1)).slice(0, MAX_DOMAINS);
}

const SERVER_DEPS = new Set(['axum', 'actix-web', 'warp', 'rocket', 'hyper', 'tonic', 'tower-http', 'poem', 'express', 'fastify', 'koa', 'hono', '@nestjs/core', 'fastapi', 'flask', 'uvicorn', 'django', 'aiohttp']);
const MCP_DEPS = new Set(['rmcp', '@modelcontextprotocol/sdk', 'mcp', 'fastmcp']);
const PLUGIN_RE = /(^|[^a-z0-9])(plugin|plugins|extension|integration|adapter|connector|middleware)($|[^a-z0-9])/i;
const mk = (usage, confidence, rule, evidence) => ({ usage, confidence, rule, evidence });

/** What a unit is used as, from its roles, its dependencies and who depends on it: [{ usage, confidence, rule, evidence }]. */
export function classifyUsage({ name, description, roles, deps, dependents }) {
  const has = (r) => roles.has(r); const out = [];
  const lib = has('library') || ['binding', 'binding-wasm', 'binding-node', 'binding-python', 'binding-ffi', 'proc-macro'].some(has);
  if (has('example')) out.push(mk('learning-material', 0.8, 'role-example', 'its role is example'));
  if (has('benchmark') || has('test-support')) out.push(mk('measurement', 0.8, 'role-benchmark-or-test', `its role is ${has('benchmark') ? 'benchmark' : 'test-support'}`));
  if (has('cli')) out.push(mk('command-line', 0.85, 'role-cli', 'its role is cli'));
  const server = [...deps].find((d) => SERVER_DEPS.has(d));
  if (has('application') && !has('cli')) {
    if (server) out.push(mk('network-service', 0.7, 'app-server-dependency', `an application that depends on ${server}`));
    else out.push(mk('standalone-app', 0.6, 'role-application', 'its role is application, with no server dependency'));
  } else if (has('cli') && server) out.push(mk('network-service', 0.6, 'cli-server-dependency', `a command that depends on ${server}`));
  if (lib && !has('example') && !has('benchmark') && !has('test-support')) out.push(mk('embedded-in-code', has('library') && !dependents ? 0.6 : 0.8, 'role-library', dependents ? `a library; ${dependents} other crates or packages here depend on it` : 'a library; nothing else here depends on it'));
  if (has('binding-wasm')) out.push(mk('browser-runtime', 0.8, 'role-binding-wasm', 'its role is binding-wasm'));
  const mcp = [...deps].find((d) => MCP_DEPS.has(d));
  if (mcp) out.push(mk('agent-tool', 0.75, 'mcp-dependency', `depends on ${mcp}`));
  else if (/(^|[^a-z0-9])mcp($|[^a-z0-9])/i.test(String(name))) out.push(mk('agent-tool', 0.65, 'mcp-name', `its name says mcp`));
  if (PLUGIN_RE.test(`${name} ${description ?? ''}`)) out.push(mk('plugin-or-integration', 0.65, 'plugin-words', `its name or description says ${PLUGIN_RE.exec(`${name} ${description ?? ''}`)[2].toLowerCase()}`));
  return out;
}

const TEST_FILE = /(^|\/)(tests?|__tests__|spec|specs)\/|[._-](test|tests|spec)\.[a-z]+$|(^|\/)test_[^/]*$|_test\.(rs|go|py)$/i;
const README = /^readme/i; const CHANGELOG = /^(changelog|changes|history|release[-_ ]?notes)/i;
const EXAMPLES = /(^|\/)(examples?|demos?)\//i;
const CI = /^(\.github\/workflows\/|\.gitlab-ci\.yml$|\.circleci\/|azure-pipelines\.yml$)/;

/** What each unit and store holds, counted from the indexed file list: owners are the deepest unit directory above a file. */
export function inventory(units, paths) {
  const per = new Map(); const stores = new Map();
  const byStore = new Map(); for (const u of units) push(byStore, u.store, u);
  for (const [store, list] of Object.entries(paths ?? {})) {
    const dirs = new Map(); for (const u of byStore.get(store) ?? []) push(dirs, u.dir, u);
    const s = { code: 0, tests: 0, docs: 0, examples: 0, readme: false, changelog: false, ci: false };
    for (const p of list) {
      const lang = languageOf(p); const base = path.posix.basename(p);
      const isCode = !!lang && !lang.startsWith('#'); const isDoc = lang === '#docs';
      const test = isCode && TEST_FILE.test(p);
      if (CI.test(p)) s.ci = true;
      if (!p.includes('/') && README.test(base)) s.readme = true;
      if (!p.includes('/') && CHANGELOG.test(base)) s.changelog = true;
      const ex = isCode && !test && EXAMPLES.test(p);
      if (test) s.tests++; else if (ex) s.examples++; else if (isCode) s.code++;
      if (isDoc && !README.test(base) && !CHANGELOG.test(base)) s.docs++;
      let d = path.posix.dirname(p); let owners = null;
      for (;;) { if (dirs.has(d)) { owners = dirs.get(d); break; } if (d === '.' || d === '') break; d = path.posix.dirname(d); }
      if (!owners) continue;
      for (const u of owners) {
        const rel = u.dir === '.' ? p : p.slice(u.dir.length + 1);
        const a = per.get(u.id) ?? per.set(u.id, { src: 0, tests: 0, docs: 0, examples: 0, readme: false, changelog: false }).get(u.id);
        const exu = isCode && !test && EXAMPLES.test(rel);
        if (test) a.tests++; else if (exu) a.examples++; else if (isCode) a.src++;
        if (isDoc && !README.test(base) && !CHANGELOG.test(base)) a.docs++;
        if (!rel.includes('/') && README.test(base)) a.readme = true;
        if (!rel.includes('/') && CHANGELOG.test(base)) a.changelog = true;
      }
    }
    stores.set(store, s);
  }
  return { per, stores };
}

const major = (v) => { const m = /^v?(\d+)\.(\d+)/.exec(String(v ?? '')); return m ? [Number(m[1]), Number(m[2])] : null; };

/** The size of one unit: { level, confidence, measures } or null when the store's file list is not held. */
export function rateComplexity(inv, { internal = 0, external = 0, root = false, truncated = false }) {
  if (!inv || inv.src + inv.tests === 0) return null; // no source indexed under this directory: its size is unknown, not tiny
  const level = levelOf(COMPLEXITY, inv.src);
  const lo = Math.max(0, ...Object.values(COMPLEXITY).map((v) => v.max).filter((m) => m < inv.src));
  const hi = COMPLEXITY[level].max;
  const near = (lo > 0 && inv.src - lo <= Math.max(1, lo * 0.15)) || (Number.isFinite(hi) && hi - inv.src < Math.max(1, hi * 0.15));
  const confidence = root ? 0.5 : truncated || near ? 0.6 : 0.8;
  return { level, confidence, rule: 'indexed-source-files', evidence: `${inv.src} indexed source files, ${inv.tests} test files${root ? '; a root package also counts everything not in a nested package' : ''}`, measures: { source_files: inv.src, test_files: inv.tests, internal_dependencies: internal, external_dependencies: external } };
}

/** How many signs of finish a unit shows: { level, confidence, measures } or null when the store's file list is not held. */
export function rateCompleteness(inv, store, u) {
  if (!inv) return null;
  const v = major(u.version); const inh = new Set(u.inherits ?? []);
  const present = {
    description: !!u.description || inh.has('description'), license: !!u.license || inh.has('license'), readme: inv.readme, tests: inv.tests > 0, changelog: inv.changelog || !!store?.changelog,
    docs: inv.docs >= 3, examples: inv.examples > 0, ci: !!store?.ci, 'version-0.1': inh.has('version') || (!!v && (v[0] > 0 || v[1] > 0)), 'version-1.0': !!v && v[0] >= 1,
  };
  const score = Object.entries(present).reduce((n, [k, on]) => n + (on ? SIGNALS[k] : 0), 0);
  const has = Object.keys(present).filter((k) => present[k]); const lacks = Object.keys(present).filter((k) => !present[k]);
  return { level: levelOf(COMPLETENESS, score), confidence: u.truncated ? 0.5 : 0.7, rule: 'signs-of-finish', evidence: `${score} of ${Object.values(SIGNALS).reduce((a, b) => a + b, 0)} signs; lacks ${lacks.join(', ') || 'none'}${inh.size ? `; from the workspace root: ${[...inh].sort().join(', ')}` : ''}`, measures: { score, present: has, absent: lacks } };
}

/** Build the concept layer. Returns entities, edge descriptors and the derived fields; the layer wraps edges and merges fields. */
export function buildConcepts({ units, unitRoles, storeSet, files, paths, unitsByStore, dependents, internalByUnit }) {
  const edges = []; const unitFields = new Map(); const storeFields = new Map();
  const used = { domain: new Set(), usage: new Set(), complexity: new Set(), completeness: new Set() };
  const inv = inventory(units, paths);
  const unitDomains = new Map();
  const emit = (from, kind, id, c, declared, extra = {}) => { used[kind].add(id); const e = ({ from, to: `${kind}:${id}`, type: kind === 'domain' ? 'applies_in' : kind === 'usage' ? 'used_as' : 'rated', confidence: c.confidence, declared, evidence: c.evidence, extra: { rule: c.rule, ...extra } }); edges.push(e); return e; };
  for (const u of units) {
    const depNames = u.deps.filter((d) => d.kind === 'normal').map((d) => d.real);
    const dom = classifyDomain({ name: u.name, description: u.description, keywords: u.keywords, deps: depNames });
    unitDomains.set(u.id, dom.map((d) => emit(u.id, 'domain', d.domain, d, u.manifest)));
    const use = classifyUsage({ name: u.name, description: u.description, roles: unitRoles.get(u.id), deps: new Set(depNames), dependents: dependents.get(u.id) ?? 0 });
    for (const x of use) emit(u.id, 'usage', x.usage, x, u.manifest);
    const i = inv.per.get(u.id) ?? (inv.stores.has(u.store) ? { src: 0, tests: 0, docs: 0, examples: 0, readme: false, changelog: false } : null);
    const siblings = (unitsByStore.get(u.store) ?? []).length;
    const cx = rateComplexity(i, { internal: internalByUnit.get(u.id) ?? 0, external: u.external.length, root: u.dir === '.' && siblings > 1, truncated: u.truncated });
    if (cx) emit(u.id, 'complexity', cx.level, cx, u.manifest, { facet: 'complexity', measures: cx.measures });
    const cm = rateCompleteness(i, inv.stores.get(u.store), u);
    if (cm) emit(u.id, 'completeness', cm.level, cm, u.manifest, { facet: 'completeness', measures: cm.measures });
    unitFields.set(u.id, { domains: dom.map((d) => d.domain).sort(), usages: use.map((x) => x.usage).sort(), complexity: cx?.level ?? null, completeness: cm?.level ?? null });
  }
  // stores: what their units say, or (for a store with no units) what its own name says
  const declared = 'inferred from the packages and files of this store';
  for (const store of [...storeSet].sort()) {
    const mine = unitsByStore.get(store) ?? [];
    const doms = new Map();
    for (const u of mine) for (const e of unitDomains.get(u.id) ?? []) push(doms, e.to, e.confidence);
    const out = [];
    for (const [to, list] of [...doms].sort(by(([k]) => k))) {
      if (list.length < 2 && list.length / mine.length < 0.25) continue;
      out.push({ domain: to.slice('domain:'.length), confidence: r2(Math.min(CAP, list.reduce((a, b) => a + b, 0) / list.length)), rule: 'units', evidence: `${list.length} of ${mine.length} crates or packages in this store apply here` });
    }
    if (!mine.length) out.push(...classifyDomain({ name: store, storeName: true }));
    out.sort((a, b) => b.confidence - a.confidence || (a.domain < b.domain ? -1 : 1));
    const top = out.slice(0, MAX_DOMAINS);
    for (const d of top) emit(store, 'domain', d.domain, d, declared);
    const sInv = inv.stores.get(store);
    const f = files[store] ?? {};
    const code = Object.entries(f).filter(([k]) => !k.startsWith('#')).reduce((n, [, c]) => n + c, 0);
    const cx = Object.keys(f).length || sInv ? { level: levelOf(COMPLEXITY, code, 'store_max'), confidence: 0.7, rule: 'indexed-source-files', evidence: `${code} indexed code files in the store, ${mine.length} crates or packages`, measures: { code_files: code, units: mine.length } } : null;
    if (cx) emit(store, 'complexity', cx.level, cx, declared, { facet: 'complexity', measures: cx.measures });
    let cm = null;
    if (sInv) {
      const has = (k) => ({ readme: sInv.readme, changelog: sInv.changelog, ci: sInv.ci, tests: sInv.tests > 0, docs: sInv.docs >= 10, examples: sInv.examples > 0, license: mine.some((u) => u.license), 'version-1.0': mine.some((u) => (major(u.version) ?? [0])[0] >= 1) })[k];
      const on = STORE_SIGNALS.filter(has); const off = STORE_SIGNALS.filter((k) => !has(k));
      cm = { level: levelOf({ stub: { order: 1, max: STORE_LEVELS.stub }, early: { order: 2, max: STORE_LEVELS.early }, working: { order: 3, max: STORE_LEVELS.working }, polished: { order: 4, max: Infinity } }, on.length), confidence: 0.6, rule: 'signs-of-finish', evidence: `${on.length} of ${STORE_SIGNALS.length} store-wide signs; lacks ${off.join(', ') || 'none'}`, measures: { score: on.length, present: on, absent: off } };
      emit(store, 'completeness', cm.level, cm, declared, { facet: 'completeness', measures: cm.measures });
    }
    storeFields.set(store, { domains: top.map((d) => d.domain).sort(), complexity: cx?.level ?? null, completeness: cm?.level ?? null });
  }
  const entities = [];
  for (const kind of Object.keys(CONCEPT_KINDS)) for (const id of [...used[kind]].sort()) {
    const def = CONCEPT_KINDS[kind][id];
    entities.push({ id: `${kind}:${id}`, kind, name: id, about: def.about, ...(def.order ? { order: def.order } : {}) });
  }
  return { entities, edges, unitFields, storeFields };
}

const UNIT_KINDS = ['crate', 'npm', 'pypi'];
const EDGE_TARGET = { applies_in: 'domain', used_as: 'usage' };
const sameList = (got, want) => Array.isArray(got) && JSON.stringify(got) === JSON.stringify([...(want ?? [])].sort());

/** The checks that belong to the concept layer. Returns failure strings. */
export function checkConcepts(o) {
  const f = []; const fail = (m) => f.push(m);
  const R = new Map((o.records ?? []).map((r) => [r.id, r])); const E = new Map((o.entities ?? []).map((e) => [e.id, e]));
  const isUnit = (id) => UNIT_KINDS.includes(E.get(id)?.kind);
  for (const e of o.entities ?? []) {
    const table = CONCEPT_KINDS[e.kind]; if (!table) continue;
    const def = table[e.name];
    if (!def) fail(`${e.kind} ${e.id}: not in the ${e.kind} table`);
    else if (e.about !== def.about || (e.order ?? null) !== (def.order ?? null)) fail(`${e.kind} ${e.id}: differs from the ${e.kind} table`);
  }
  const want = { domains: new Map(), usages: new Map(), complexity: new Map(), completeness: new Map() };
  const seen = new Set();
  for (const e of o.edges ?? []) {
    if (!CONCEPT_EDGES.includes(e.type)) continue;
    const tk = E.get(e.to)?.kind; const fromStore = R.has(e.from);
    if (!fromStore && !isUnit(e.from)) { fail(`${e.type} ${e.from} -> ${e.to}: must start at a store, crate or package`); continue; }
    if (typeof e.rule !== 'string' || !e.rule) fail(`${e.type} ${e.from} -> ${e.to}: must name the rule that decided it`);
    if (typeof e.confidence !== 'number' || e.confidence < 0 || e.confidence > 1) fail(`${e.type} ${e.from} -> ${e.to}: confidence`);
    if (e.type === 'used_as' && fromStore) { fail(`used_as ${e.from} -> ${e.to}: applies to crates and packages, not to a store`); continue; }
    if (e.type === 'rated') {
      if (tk !== 'complexity' && tk !== 'completeness') { fail(`rated ${e.from} -> ${e.to}: must end at a complexity or completeness level`); continue; }
      if (e.facet !== tk) fail(`rated ${e.from} -> ${e.to}: facet ${e.facet} does not match ${tk}`);
      if (!e.measures || typeof e.measures !== 'object') fail(`rated ${e.from} -> ${e.to}: must carry what was measured`);
      const k = `${e.from}|${tk}`; if (seen.has(k)) fail(`rated ${e.from}: more than one ${tk} level`); seen.add(k);
      (want[tk].get(e.from) ?? want[tk].set(e.from, []).get(e.from)).push(E.get(e.to).name);
    } else {
      if (tk !== EDGE_TARGET[e.type]) { fail(`${e.type} ${e.from} -> ${e.to}: must end at a ${EDGE_TARGET[e.type]}`); continue; }
      if (e.type === 'applies_in') {
        const ok = fromStore ? ['units', 'store-name'] : Object.keys(DOMAIN_SOURCE).filter((x) => x !== 'store-name');
        if (!ok.includes(e.rule)) fail(`applies_in ${e.from} -> ${e.to}: rule ${e.rule} is not one a ${fromStore ? 'store' : 'crate or package'} can have`);
        const base = DOMAIN_SOURCE[e.rule]; if (base !== undefined && (e.confidence < base || e.confidence > CAP)) fail(`applies_in ${e.from} -> ${e.to}: confidence ${e.confidence} is outside what rule ${e.rule} allows`);
      }
      const bag = e.type === 'applies_in' ? want.domains : want.usages;
      (bag.get(e.from) ?? bag.set(e.from, []).get(e.from)).push(E.get(e.to).name);
    }
  }
  for (const [from, list] of want.domains) if (list.length > MAX_DOMAINS) fail(`${from}: ${list.length} domains, at most ${MAX_DOMAINS}`);
  const one = (m, id) => m.get(id)?.[0] ?? null;
  for (const r of o.records ?? []) {
    if (!sameList(r.domains, want.domains.get(r.id))) fail(`${r.id}.domains disagrees with the applies_in edges`);
    if ((r.complexity ?? null) !== one(want.complexity, r.id)) fail(`${r.id}.complexity disagrees with the rated edges`);
    if ((r.completeness ?? null) !== one(want.completeness, r.id)) fail(`${r.id}.completeness disagrees with the rated edges`);
  }
  for (const u of (o.entities ?? []).filter((e) => UNIT_KINDS.includes(e.kind))) {
    if (!sameList(u.domains, want.domains.get(u.id))) fail(`${u.id}.domains disagrees with the applies_in edges`);
    if (!sameList(u.usages, want.usages.get(u.id))) fail(`${u.id}.usages disagrees with the used_as edges`);
    if ((u.complexity ?? null) !== one(want.complexity, u.id)) fail(`${u.id}.complexity disagrees with the rated edges`);
    if ((u.completeness ?? null) !== one(want.completeness, u.id)) fail(`${u.id}.completeness disagrees with the rated edges`);
  }
  const n = (k) => (o.entities ?? []).filter((e) => e.kind === k).length; const t = (k) => (o.edges ?? []).filter((e) => e.type === k).length;
  for (const [key, v] of [['domains', n('domain')], ['usages', n('usage')], ['complexity_levels', n('complexity')], ['completeness_levels', n('completeness')], ['applies_in_edges', t('applies_in')], ['used_as_edges', t('used_as')], ['rated_edges', t('rated')]]) {
    if (o.stats?.[key] !== v) fail(`stats.${key} is ${o.stats?.[key]}, the data says ${v}`);
  }
  return f;
}
