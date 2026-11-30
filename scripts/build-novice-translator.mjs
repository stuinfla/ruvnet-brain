#!/usr/bin/env node
/**
 * scripts/build-novice-translator.mjs
 *
 * Strictly zero-leakage builder for the RuVector + Ruflo Novice & Value Translator RVF store.
 * Every card carries a hybrid payload:
 *   1. Loose, breathable plain-English narrative (problem, status-quo contrast, what breaks without
 *      it, everyday intents, commands, and honest boundaries) so Claude / Antigravity / humans read
 *      clear conceptual answers immediately.
 *   2. A compact, valid JSON block (`verifiedTargets` + `capability` + `plainEnglishSummary` +
 *      `vsStatusQuo` + `keyUnits`) synced to paths verified in the target repository stores.
 *
 * Derives cards strictly from:
 *   - RuVector source repo (`README.md`, `Cargo.toml`, `docs/`, `crates/<crate>/...`, `npm/packages/...`)
 *   - Ruflo source repo (`README.md`, `docs/`, `v3/@claude-flow/<pkg>/...`, `plugins/ruflo-<name>/...`)
 *
 * Never reads any benchmark or held-out test questions when building cards.
 * Supports `--check-leakage [<file>...]` post-build to prove 0 verbatim leakage via token Jaccard.
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadRvf, loadTransformers, chooseModelCache } from '../kb/resolve-deps.mjs';
import { materializeModelRevision, modelCacheReady } from '../kb/model-requirements.mjs';
import { persistAndVerifyRvfIndex } from '../kb/rvf-index.mjs';
import { reconcileStoreIds, readStoredIds } from '../kb/forge-big.mjs';
import { isDirectInvocation } from '../plugin/scripts/entrypoint.mjs';

const MODEL = 'Xenova/bge-base-en-v1.5';
const MODEL_REVISION = '4d6cd88e18e51a5e020c2c305726d76ada9c03cf';
const DIM = 768;
const POOLING = 'cls';
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

const DEFAULT_LEAKAGE_BENCHMARKS = [
  '/tmp/ruvector-200q-ab/questions-200.json',
  '/tmp/ruflo-200q-ab/questions-200.json',
  'data/heldout-500-v55.json',
];

function parseCliArgs(argv) {
  const get = (flag, def = null) => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
  };
  const getMany = (flag) => {
    const out = [];
    let bareFlag = false;
    for (let i = 0; i < argv.length; i += 1) {
      if (argv[i] !== flag) continue;
      if (argv[i + 1] && !argv[i + 1].startsWith('--')) out.push(argv[i + 1]);
      else bareFlag = true;
    }
    if (bareFlag && !out.length) {
      for (const def of DEFAULT_LEAKAGE_BENCHMARKS) {
        if (fs.existsSync(def)) out.push(def);
      }
    }
    return out;
  };
  return {
    outDir: path.resolve(get('--out-dir', '/tmp/novice-translator-v2')),
    kbDir: get('--kb-dir', null) ? path.resolve(get('--kb-dir', null)) : null,
    ruvectorRepo: path.resolve(get('--ruvector-repo', '/Users/stuartkerr/Code/RuVector_Clean')),
    rufloRepo: path.resolve(get('--ruflo-repo', '/tmp/ruflo-200q-ab/ruflo-repo')),
    ruvectorPassages: get('--ruvector-passages', null),
    rufloPassages: get('--ruflo-passages', null),
    leakageFiles: getMany('--check-leakage'),
    skipEmbed: argv.includes('--skip-embed'),
  };
}

function fileExistsInRepoOrStore(repoDir, storePaths, relPath) {
  if (storePaths) return storePaths.has(relPath);
  if (repoDir && fs.existsSync(path.join(repoDir, relPath))) return true;
  return false;
}

function inferTargetRole(relPath) {
  const p = String(relPath || '');
  if (p === 'GROUND_TRUTH.md' || p.endsWith('/GROUND_TRUTH.md')) return 'implementation_truth';
  if (/(?:^|\/)(?:Cargo\.toml|package\.json|plugin\.json)$/i.test(p)) return 'manifest';
  if (/\/docs\/adr\/|^docs\/adr\//i.test(p)) return 'adr';
  if (/^docs\/benchmarks\//i.test(p)) return 'benchmark';
  if (/\.(?:rs|ts|tsx|js|jsx|mjs|py)$/i.test(p)) return 'source';
  return 'doc';
}

function readFirstParagraphs(file, maxChars = 420) {
  try {
    const raw = fs.readFileSync(file, 'utf8')
      .replace(/^---[\s\S]*?---/, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/```[\s\S]*?```/g, ' ');
    const lines = raw.split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('|') && !l.startsWith('---') && !/^[*_]{2,}$/.test(l));
    return lines.join(' ').replace(/\s+/g, ' ').trim().slice(0, maxChars);
  } catch {
    return '';
  }
}

export function makeCard({
  id,
  repo,
  category,
  slug,
  title,
  capability = '',
  plainEnglish,
  vsStatusQuo = '',
  whatBreaksWithout = '',
  intents,
  whenToUse,
  concreteSolution,
  boundaries,
  targetPaths,
  keyUnits = [],
  keywords,
}) {
  return {
    id,
    repo,
    category,
    slug,
    path: `NOVICE_CARD/${repo}/${slug}.md`,
    title: String(title).trim(),
    capability: capability || String(title).trim(),
    plainEnglish: String(plainEnglish || '').trim(),
    vsStatusQuo: String(vsStatusQuo || '').trim(),
    whatBreaksWithout: String(whatBreaksWithout || '').trim(),
    intents: intents || [],
    whenToUse: String(whenToUse || '').trim(),
    concreteSolution: String(concreteSolution || '').trim(),
    boundaries: String(boundaries || '').trim(),
    targetPaths: targetPaths || [],
    keyUnits: keyUnits || [],
    keywords: keywords || [],
  };
}

export function finalizeCard(card, validTargetPaths) {
  const verifiedTargets = validTargetPaths.map((p) => ({ path: p, role: inferTargetRole(p) }));
  const intentBullets = (card.intents || []).map((i) => `- ${i}`).join('\n');
  const structuredJson = {
    cardId: card.id,
    repo: card.repo,
    category: card.category,
    capability: card.capability,
    keyUnits: card.keyUnits?.length ? card.keyUnits : undefined,
    verifiedTargets,
    keyTerms: card.keywords || [],
  };

  // Loose, roomy plain-English narrative comes FIRST (cleanly inside the 512-token CE window),
  // followed by verified entry points, honest boundaries, and the compact structured JSON map.
  const sections = [
    `# ${card.title}`,
    '',
    card.plainEnglish,
    '',
  ];
  if (card.vsStatusQuo || card.whatBreaksWithout) {
    sections.push(
      '## Why Not Just Stick With the Status Quo?',
      [card.vsStatusQuo, card.whatBreaksWithout].filter(Boolean).join(' '),
      '',
    );
  }
  if (intentBullets) {
    sections.push('## Everyday Needs Covered', intentBullets, '');
  }
  if (card.whenToUse || card.concreteSolution) {
    sections.push(
      '## Where to Look & When to Use It',
      [card.whenToUse, card.concreteSolution].filter(Boolean).join('\n\n'),
      '',
    );
  }
  if (card.boundaries) {
    sections.push('## Honest Scope & Boundaries', card.boundaries, '');
  }
  sections.push(
    '## Structured Target Map (JSON)',
    '```json',
    JSON.stringify(structuredJson, null, 2),
    '```',
  );

  const text = sections.join('\n');
  const embedText = [
    card.title,
    card.plainEnglish,
    card.vsStatusQuo ? `Compared to alternatives: ${card.vsStatusQuo}` : '',
    card.whatBreaksWithout ? `Problems solved: ${card.whatBreaksWithout}` : '',
    `User needs: ${(card.intents || []).join(' | ')}`,
    card.whenToUse || '',
    `Terms: ${(card.keywords || []).join(', ')}`,
  ].filter(Boolean).join('\n').slice(0, 2000);

  return {
    id: card.id,
    repo: card.repo,
    category: card.category,
    path: card.path,
    title: card.title,
    embedText,
    text,
    intents: card.intents,
    targetPaths: validTargetPaths,
    verifiedTargets,
    keywords: card.keywords,
  };
}

/**
 * Curated plain-English Novice, Comparison, and Skeptical-Value cards grounded strictly in
 * RuVector_Clean and ruflo-repo documentation, GROUND_TRUTH cards, and manifests.
 */
function buildCuratedCards() {
  const ruvectorCards = [
    makeCard({
      id: 'nv-ruvector-001',
      repo: 'ruvector',
      category: 'novice',
      slug: 'persistent-local-memory-no-server',
      title: 'Persistent Local Semantic Memory Without Running a Database Server',
      capability: 'Embedded on-disk vector storage and local semantic embeddings',
      plainEnglish: 'Save notes, conversation context, user preferences, and application facts directly in a local file on your machine with no external database server, no Docker container, and no cloud API dependency. When your Node.js, Rust, or Python app restarts later, it opens that same file and searches stored memories by meaning instead of exact word matches.',
      vsStatusQuo: 'Plain JSON or SQLite text tables only find exact substrings, while hosted vector services add network hops, API keys, and monthly bills. RuVector embeds `OnnxEmbedder` and `VectorDB` straight inside your process.',
      whatBreaksWithout: 'AI assistants forget past user choices and architecture context on every restart, or teams waste hours standing up Postgres/Docker just to store a few thousand embeddings.',
      intents: [
        'remember facts and user decisions across process restarts without a cloud vector service',
        'search my own notes or app records by meaning locally in Node.js, Rust, or Python',
        'store local embeddings on disk with zero Docker or database server setup',
        'keep persistent agent memory inside a single project folder',
      ],
      whenToUse: 'Choose `ruvector` (`VectorDB` + `OnnxEmbedder`) or Rust `ruvector-core` when you want fast embedded local semantic memory inside a CLI, desktop app, or single-node backend.',
      concreteSolution: 'Node.js: `npm install ruvector`, then `OnnxEmbedder` + `VectorDB({ dimensions: 384, storagePath: "./agent-memory.db" })`, or CLI `npx ruvector hooks remember --semantic` and `npx ruvector hooks recall --semantic`. Rust: `cargo add ruvector-core --no-default-features --features storage`. Python: `crates/ruvector-py` `Collection.create` / `save` / `load`.',
      boundaries: 'Opening a persisted HNSW database in `ruvector-core` enumerates stored vectors on startup; measure cold-start latency at your dataset scale and keep one embedding model/dimension per store.',
      targetPaths: ['crates/ruvector-core/README.md', 'crates/ruvector-core/GROUND_TRUTH.md', 'docs/guides/GETTING_STARTED.md', 'npm/packages/ruvector/README.md', 'docs/guides/BASIC_TUTORIAL.md', 'README.md'],
      keyUnits: ['crates/ruvector-core', 'npm/packages/ruvector'],
      keywords: ['VectorDB', 'OnnxEmbedder', 'storagePath', 'ruvector-core', 'HNSW', 'persistent memory', 'redb'],
    }),
    makeCard({
      id: 'nv-ruvector-002',
      repo: 'ruvector',
      category: 'novice',
      slug: 'single-file-portable-vector-store-rvf',
      title: 'Single-File Portable Vector Container (RVF): SQLite-Style Portability for AI Memory',
      capability: 'RuVector Format (.rvf) crash-safe portable binary container',
      plainEnglish: 'Pack your embeddings, metadata, HNSW search graph, optional tamper-evident witness logs, and even a tiny WebAssembly query microkernel inside one single `.rvf` file. Just like SQLite for tables, you can copy an `.rvf` file between machines, ship it with an app, query it immediately via progressive loading, and survive sudden power loss cleanly.',
      vsStatusQuo: 'Traditional vector stores scatter shards, WAL directories, and config files across a server volume. Moving a collection requires dumps and restores; RVF is one self-contained binary artifact.',
      whatBreaksWithout: 'Multi-file index folders drift or corrupt on partial copies and abrupt crashes, and huge indexes stall startup until the entire graph finishes loading into RAM.',
      intents: [
        'keep vector embeddings and search index inside one single portable file I can copy anywhere',
        'SQLite-equivalent single binary file format for vector search with no daemon',
        'crash-safe local vector storage that will not corrupt if killed mid-write',
        'start answering queries immediately before a big index finishes loading (progressive search)',
      ],
      whenToUse: 'Use RVF (`crates/rvf`, `@ruvector/rvf`, `@ruvector/rvf-node`) whenever portability, crash safety, progressive instant boot (Layer A routing up to 95%+ recall), or single-artifact distribution matters.',
      concreteSolution: 'TypeScript/Node: `npm install @ruvector/rvf @ruvector/rvf-node` (`RvfDatabase.create`, `ingestBatch`, `query`), or `@ruvector/rvf-mcp-server`. Rust: `crates/rvf/rvf-runtime` (`RvfStore::create`, `ingest_batch`, `query`, `derive`). Browser: `@ruvector/rvf` `"wasm"` backend (5.5 KB microkernel).',
      boundaries: 'RVF is its own Rust workspace (`crates/rvf`) excluded from the root `Cargo.toml` build because it targets `no_std`, WASM, kernel, and eBPF surfaces separately.',
      targetPaths: ['crates/rvf/README.md', 'crates/rvf/GROUND_TRUTH.md', 'crates/rvf/rvf-runtime/src/store.rs', 'npm/packages/rvf/README.md', 'npm/packages/rvf-node/README.md', 'crates/rvf/Cargo.toml'],
      keyUnits: ['crates/rvf', 'crates/rvf/rvf-runtime', '@ruvector/rvf'],
      keywords: ['RVF', 'RvfStore', 'RvfDatabase', 'single file', 'portable', 'progressive loading', 'INDEX_SEG', 'WITNESS_SEG'],
    }),
    makeCard({
      id: 'nv-ruvector-003',
      repo: 'ruvector',
      category: 'novice',
      slug: 'shrink-ram-vector-quantization-compression',
      title: 'Cut Vector RAM Usage 4x to 16x With Scalar Int8 & Product Quantization',
      capability: 'Memory compression via scalar int8, Product Quantization, binary codes, and two-stage rescore accuracy',
      plainEnglish: 'Raw 32-bit float (`f32`) embeddings take 4 bytes per dimension and quickly exhaust laptop or container memory once you cross hundreds of thousands of items. RuVector cuts memory footprint from `2x` (`f16` half-precision) to `4x` (scalar `int8`/`uint8`), `8x–16x` (Product Quantization `PQ` / `IVF+PQ`), and `32x` (`RaBitQ` 1-bit binary), while recovering accuracy (`recall@10`) using Asymmetric Distance Computation (`ADC`) and exact/high-precision second-stage rescoring—plus adaptive 3/5/7/8-bit temporal tensor codecs with SIMD (`SimSIMD`).',
      vsStatusQuo: 'Keeping uncompressed float32 vectors in RAM forces small teams onto expensive high-memory cloud VMs, while naive quantization destroys retrieval accuracy.',
      whatBreaksWithout: 'Processes hit out-of-memory kills or swap-thrash disk whenever vector counts scale up on developer laptops or edge VPS nodes.',
      intents: [
        'reduce RAM and storage footprint for large vector collections by 4x to 32x without losing search quality',
        'fit hundreds of thousands or millions of embeddings into modest laptop or VPS memory',
        'compress vector embeddings using int8 scalar, f16 half-precision, PQ, or binary quantization',
        'trade precision vs RAM cleanly with two-stage rescoring and tiered temporal codecs',
      ],
      whenToUse: 'Use `crates/ruvector-pq-search` for 8–16x Asymmetric Distance Computation (`Flat PQ`, `IVF+PQ`, `Residual PQ`), scalar int8 (`uint8`) for 4x compression, `crates/ruvector-rabitq` for 32x binary with theoretical bounds, `crates/rvf/rvf-quant` for RVF quantization tiers, or `crates/ruvector-temporal-tensor` for hot/warm/cold aging.',
      concreteSolution: 'Measured scalar int8 gives 4x memory reduction (`~64 ns` distance at 384D). `crates/ruvector-pq-search` exposes `Flat PQ`, `IVF+PQ`, and `Residual PQ`. `crates/rvf/rvf-quant` adds RVF `QUANT_SEG` temperature-tiered quantization. `crates/ruvector-temporal-tensor` compresses aging tensors (`3/5/7/8-bit`). `crates/ruvector-turboquant` adds 2/3/4-bit Lloyd-Max codes.',
      boundaries: 'Compressing embeddings reduces precision; keep a compact top-k rescore step or scalar int8/4x for accuracy-critical recall. Also note (`README.md`): `DbOptions.quantization` in `ruvector-core` is persisted as config metadata only and does NOT physically compress core indexes—use the dedicated quantization crates or RVF tiers.',
      targetPaths: ['crates/ruvector-pq-search/README.md', 'crates/ruvector-pq-search/GROUND_TRUTH.md', 'crates/rvf/rvf-quant/GROUND_TRUTH.md', 'crates/ruvector-rabitq/GROUND_TRUTH.md', 'crates/ruvector-temporal-tensor/README.md', 'crates/ruvector-turboquant/GROUND_TRUTH.md', 'docs/benchmarks/BENCHMARK_COMPARISON.md', 'crates/ruvector-core/src/quantization.rs'],
      keyUnits: ['crates/ruvector-pq-search', 'crates/rvf/rvf-quant', 'crates/ruvector-temporal-tensor', 'crates/ruvector-turboquant'],
      keywords: ['quantization', 'scalar int8', 'uint8', 'f16', 'Product Quantization', 'recall', 'rescore', 'ADC', '4x memory reduction', '8-16x compression', 'temporal-tensor', 'TurboQuant'],
    }),
    makeCard({
      id: 'nv-ruvector-024',
      repo: 'ruvector',
      category: 'novice',
      slug: 'extreme-32x-binary-compression-rabitq',
      title: 'Extreme 32x 1-Bit Vector Compression With Theoretical Error Bounds (`RaBitQ`)',
      capability: '32x binary vector compression using randomized rotation quantization (RaBitQ)',
      plainEnglish: 'When even 4x or 8x compression is not enough, `RaBitQ` shrinks each vector dimension down to 1 single bit (32x smaller than 32-bit floats!) after an orthogonal rotation that gives provable mathematical distance bounds—so a fast binary scan narrows candidates via Hamming popcount, and optional exact reranking restores high recall.',
      vsStatusQuo: 'Naive sign-bit hashing loses distance calibration and drops accuracy unpredictably; `RaBitQ` keeps rigorous error bounds and pairs cleanly with exact top-k rescoring.',
      whatBreaksWithout: 'Memory-constrained edge devices and multi-million vector caches run out of RAM or pay steep SSD I/O penalties scanning uncompressed candidates.',
      intents: [
        'compress vectors up to 32x with 1-bit binary quantization without destroying search accuracy',
        'run ultra-fast Hamming distance candidate scans in Rust or browser WebAssembly',
        'pair 1-bit binary filtering with exact float rescoring for tight memory budgets',
      ],
      whenToUse: 'Use `crates/ruvector-rabitq` (or `@ruvector/rabitq-wasm` / `crates/ruvector-edge-quant`) when memory footprint is tightly capped and you want 32x compression with calibrated bounds.',
      concreteSolution: 'Rust: `crates/ruvector-rabitq` (`src/lib.rs`). WASM/Browser: `crates/ruvector-rabitq-wasm` and `npm/packages/rabitq-wasm`. Edge: `crates/ruvector-edge-quant`. Binary distance measured at `~33 ns` at 384D (`BENCHMARK_COMPARISON.md`).',
      boundaries: 'Pure 1-bit binary retrieval without reranking trades ~10% recall (`BENCHMARK_COMPARISON.md`); always evaluate with exact top-k reranking on your recall target.',
      targetPaths: ['crates/ruvector-rabitq/GROUND_TRUTH.md', 'crates/ruvector-rabitq/src/lib.rs', 'crates/ruvector-rabitq/Cargo.toml', 'npm/packages/rabitq-wasm/README.md', 'docs/benchmarks/BENCHMARK_COMPARISON.md'],
      keyUnits: ['crates/ruvector-rabitq', '@ruvector/rabitq-wasm', 'crates/ruvector-edge-quant'],
      keywords: ['RaBitQ', '32x compression', '1-bit quantization', 'Hamming distance', 'binary quantization', 'error bounds'],
    }),
    makeCard({
      id: 'nv-ruvector-004',
      repo: 'ruvector',
      category: 'novice',
      slug: 'browser-offline-edge-wasm-ai',
      title: 'Offline, Air-Gapped & Client-Side Browser Vector Search in WebAssembly',
      capability: 'Zero-backend WebAssembly vector, SQL/Cypher/SPARQL, and edge execution',
      plainEnglish: 'Run semantic vector search, SQL/SPARQL/Cypher queries, and neural routing completely inside a user’s web browser or an offline/air-gapped device with zero backend servers, zero outbound network calls, and zero API bills. Sensitive user notes stay 100% on the local machine.',
      vsStatusQuo: 'Sending private browser notes to a remote vector API leaks user data over the network, adds latency, and breaks whenever internet drops.',
      whatBreaksWithout: 'Privacy-sensitive desktop/web apps cannot operate offline or in air-gapped environments, and developers pay server hosting bills just to index client-side documents.',
      intents: [
        'run vector similarity search directly inside a web browser using WebAssembly',
        'build an offline-first or air-gapped AI search app with zero internet calls or API keys',
        'query local embeddings with SQL, Cypher, or SPARQL on edge hardware or Workers',
        'tiny sub-15KB WebAssembly HNSW search kernel for embedded or browser apps',
      ],
      whenToUse: 'Use `rvlite` for all-in-one browser SQL/SPARQL/Cypher + vectors, `@ruvector/wasm-unified` for full browser WASM primitives, or `crates/micro-hnsw-wasm` (11.8 KB) / `@ruvector/rvf` `"wasm"` backend (5.5 KB) when bundle bytes matter.',
      concreteSolution: 'Browser/Edge: `npm install rvlite` or `npm install @ruvector/wasm-unified`. Micro-kernels: `crates/micro-hnsw-wasm` and `crates/rvf/rvf-wasm`. Browser LLM: `@ruvector/ruvllm-wasm` (WebGPU). For air-gapped Node.js, pre-populate the `all-MiniLM-L6-v2` ONNX model cache before disconnecting.',
      boundaries: 'Browser persistence across page reloads must be tested explicitly (e.g. IndexedDB). Air-gapped Node.js deployments must pre-seed the ONNX embedding model first (`README.md` FAQ).',
      targetPaths: ['npm/packages/rvlite/README.md', 'npm/packages/rvlite/GROUND_TRUTH.md', 'npm/packages/ruvector-wasm-unified/README.md', 'crates/micro-hnsw-wasm/GROUND_TRUTH.md', 'docs/guides/wasm-api.md', 'npm/packages/rvlite/package.json'],
      keyUnits: ['rvlite', '@ruvector/wasm-unified', 'crates/micro-hnsw-wasm', '@ruvector/rvf'],
      keywords: ['WASM', 'WebAssembly', 'browser', 'offline', 'air-gapped', 'rvlite', 'WebGPU', 'IndexedDB', 'zero server'],
    }),
    makeCard({
      id: 'nv-ruvector-005',
      repo: 'ruvector',
      category: 'comparison',
      slug: 'compare-ruvector-vs-pgvector-pinecone-qdrant-faiss-chroma',
      title: 'RuVector vs pgvector, Pinecone, Qdrant, Milvus, FAISS, Chroma & SQLite',
      capability: 'Architectural tradeoffs vs hosted vector clouds, dedicated servers, and pgvector',
      plainEnglish: 'Deciding between RuVector and traditional vector stores comes down to infrastructure and capabilities: Pinecone charges ongoing cloud SaaS fees; Qdrant and Milvus require managing separate vector server clusters; FAISS is a bare in-memory index without persistence/metadata/SQL; `pgvector` stays inside Postgres but lacks built-in local embeddings, hybrid BM25, Cypher graphs, and self-healing checks. RuVector gives you either a zero-server single `.rvf` file/embedded library OR a drop-in Postgres upgrade (`ruvector-postgres`).',
      vsStatusQuo: 'Teams either overpay for managed vector clouds on modest workloads or bolt together multiple separate tools (Postgres + Pinecone + Neo4j) with painful sync bugs.',
      whatBreaksWithout: 'Duplicating operational records into an external vector server creates eventual-consistency staleness, permission drift, and extra ops burden.',
      intents: [
        'how does RuVector or RVF compare against Pinecone, Qdrant, Milvus, FAISS, or Chroma',
        'why choose ruvector-postgres instead of standard pgvector inside PostgreSQL',
        'replace an external cloud vector subscription with an embedded local store',
        'compare embedded RVF single files against standalone vector database servers',
      ],
      whenToUse: 'Keep relational apps inside `crates/ruvector-postgres`; use `@ruvector/rvf` or `VectorDB` when you want zero server infrastructure, local-first portability, COW branching, or cryptographic witnesses.',
      concreteSolution: '1) Postgres track: `crates/ruvector-postgres` (`ruvnet/ruvector-postgres` Docker / `@ruvector/postgres-cli`) drops in for `pgvector` with 143+ SQL functions, 6 fastembed local models, Cypher+SPARQL in SQL, and BM25 hybrid RRF. 2) Embedded/Single-File track: `crates/rvf` (`@ruvector/rvf`) adds COW branching (2.6 ms for 10K vectors) and SHAKE-256 witness chains vs multi-file FAISS/Chroma.',
      boundaries: 'RuVector explicitly removed unverified third-party multiplier claims in `docs/benchmarks/BENCHMARK_COMPARISON.md` ("We do not currently have verified comparative benchmarks against other vector databases")—benchmark on your own hardware and recall target.',
      targetPaths: ['docs/benchmarks/BENCHMARK_COMPARISON.md', 'crates/ruvector-postgres/GROUND_TRUTH.md', 'crates/rvf/GROUND_TRUTH.md', 'crates/ruvector-postgres/README.md', 'crates/rvf/README.md', 'README.md'],
      keyUnits: ['crates/ruvector-postgres', 'crates/rvf', 'crates/ruvector-core'],
      keywords: ['pgvector', 'Pinecone', 'Qdrant', 'FAISS', 'Milvus', 'Chroma', 'SQLite', 'ruvector-postgres', 'RVF', 'comparison'],
    }),
    makeCard({
      id: 'nv-ruvector-006',
      repo: 'ruvector',
      category: 'novice',
      slug: 'stop-hallucinations-coherence-gates-prime-radiant',
      title: 'Stop Contradictions & Hallucinations With Coherence Gating (`Prime-Radiant` & `Cognitum Gate`)',
      capability: 'Sheaf-Laplacian structural coherence gating, admission screening, and anytime-valid permit/defer/deny checks',
      plainEnglish: 'Vector similarity alone cannot tell if retrieved facts contradict each other or if untrusted inputs are poisoning an agent’s context. RuVector adds mathematical structural coherence gates (`prime-radiant`, `cognitum-gate-kernel`, `ruvector-coherence`, `ruvector-memory-admission`) that compute consistency energy before an AI acts and issue fast permit/defer/deny decisions.',
      vsStatusQuo: 'Standard RAG pipelines blindly pass top-k chunks to an LLM and hope the model notices contradictions in the context window.',
      whatBreaksWithout: 'Poisoned writes or contradictory retrieved passages cause AI agents to hallucinate or take wrong high-stakes actions cleanly.',
      intents: [
        'detect contradictory memories and prevent AI hallucinations before acting',
        'block poisoned or inconsistent writes with memory admission gates',
        'gate agent actions with fast permit/defer/deny coherence checks',
      ],
      whenToUse: 'Use `crates/prime-radiant`, `crates/cognitum-gate-kernel`, `crates/cognitum-gate-tilezero`, and `crates/ruvector-mincut-gated-transformer` for coherence/hallucination gating, and `crates/ruvector-memory-admission` for write poisoning prevention.',
      concreteSolution: '`crates/prime-radiant` (`README.md`, `GROUND_TRUTH.md`, `docs/adr/ADR-014-coherence-engine.md`) computes sheaf-Laplacian structural energy. `crates/cognitum-gate-kernel`, `crates/cognitum-gate-tilezero`, and `crates/mcp-gate` issue fast permit/defer/deny gates; `crates/ruvector-memory-admission` screens untrusted writes.',
      boundaries: 'Coherence gates measure mathematical consistency; pair with explicit access control (`README.md` Security) and retrieval receipts (`ruvector-retrieval-receipt`) for provenance.',
      targetPaths: ['crates/prime-radiant/GROUND_TRUTH.md', 'crates/prime-radiant/README.md', 'crates/cognitum-gate-kernel/GROUND_TRUTH.md', 'crates/ruvector-coherence/GROUND_TRUTH.md', 'crates/ruvector-memory-admission/GROUND_TRUTH.md', 'crates/ruvector-mincut-gated-transformer/GROUND_TRUTH.md', 'docs/adr/ADR-014-coherence-engine.md'],
      keyUnits: ['crates/prime-radiant', 'crates/cognitum-gate-kernel', 'crates/ruvector-memory-admission', 'crates/ruvector-coherence'],
      keywords: ['hallucination', 'prime-radiant', 'coherence gate', 'sheaf Laplacian', 'memory-admission', 'contradiction', 'permit defer deny'],
    }),
    makeCard({
      id: 'nv-ruvector-007',
      repo: 'ruvector',
      category: 'novice',
      slug: 'knowledge-graph-cypher-sparql-multi-hop-rag',
      title: 'Knowledge Graphs, Multi-Hop Relationships & Neo4j Cypher / SPARQL Queries',
      capability: 'Property graph, hypergraph, Cypher/SPARQL querying, and KGE link prediction',
      plainEnglish: 'Flat vector search only finds paragraphs that sound similar; it misses multi-step connections like "which team owns the service that calls this API?" RuVector pairs vector search with a Neo4j-style Cypher graph and hypergraph engine—so agents can traverse relationships, run SPARQL/SQL/Cypher locally or in-browser, and reconstruct connected context.',
      vsStatusQuo: 'Running a separate Neo4j cluster plus a vector store requires synchronizing two databases and maintaining duplicate schemas.',
      whatBreaksWithout: 'Agents answer multi-hop entity questions with isolated fragments instead of following causal chains, dependencies, and ownership links.',
      intents: [
        'combine vector search with a knowledge graph for multi-hop entity questions',
        'run Neo4j Cypher, SQL, or SPARQL graph queries locally in Rust, Node.js, or browser WASM',
        'reconstruct connected Cue+Tag+Content graph memory instead of flat text chunks',
        'predict missing relationships in a knowledge graph (HolE / RotatE embeddings)',
      ],
      whenToUse: 'Use `crates/ruvector-graph` (`@ruvector/graph-node` / `@ruvector/graph-wasm`) for Cypher hypergraphs, `rvlite` for embedded SQL+SPARQL+Cypher, `@ruvector/kge` for link prediction, and `examples/mragent` for graph memory reconstruction.',
      concreteSolution: 'Rust/Node: `crates/ruvector-graph` + `@ruvector/graph-node` (`docs/api/CYPHER_REFERENCE.md`). Browser/Edge: `rvlite` and `@ruvector/graph-wasm`. Link prediction: `@ruvector/kge` (`crates/ruvector-kge`). Graph condensation: `crates/ruvector-graph-condense`.',
      boundaries: 'Evaluate KGE-predicted links separately from stored ground-truth facts (`README.md`). Graph reconstruction (MRAgent) is an explicit pattern, not enabled automatically inside `VectorDB::search`.',
      targetPaths: ['crates/ruvector-graph/README.md', 'crates/ruvector-graph/GROUND_TRUTH.md', 'docs/api/CYPHER_REFERENCE.md', 'npm/packages/rvlite/README.md', 'docs/gnn/GRAPH_INTEGRATION_SUMMARY.md', 'crates/ruvector-postgres/docs/GRAPH_QUICK_REFERENCE.md'],
      keyUnits: ['crates/ruvector-graph', '@ruvector/graph-node', 'rvlite', '@ruvector/kge'],
      keywords: ['knowledge graph', 'Cypher', 'SPARQL', 'hypergraph', 'multi-hop', 'ruvector-graph', 'KGE', 'MRAgent'],
    }),
    makeCard({
      id: 'nv-ruvector-008',
      repo: 'ruvector',
      category: 'novice',
      slug: 'self-learning-from-feedback-sona-ewc',
      title: 'Adapt AI Routing & Ranking From Feedback Without GPU Fine-Tuning (`SONA` + `EWC++`)',
      capability: 'Sub-millisecond MicroLoRA adaptation, EWC++ forgetting protection, and ReasoningBank',
      plainEnglish: 'Retraining a model on GPUs every time users click thumbs-up or thumbs-down is slow, costly, and risks wiping out older behavior. `SONA` (Self-Optimizing Neural Architecture) updates tiny LoRA adapter weights on CPU in under a millisecond as outcomes arrive—at zero cloud training cost—while `EWC++` locks down important earlier knowledge.',
      vsStatusQuo: 'Traditional fine-tuning takes hours on GPU clusters and requires maintaining custom model checkpoints for minor domain preferences.',
      whatBreaksWithout: 'AI search and routing stay frozen with day-one mistakes forever, or naive online weight updates suffer catastrophic forgetting.',
      intents: [
        'make AI ranking and routing learn automatically from user feedback and task outcomes',
        'adapt embeddings or routing weights locally without GPU retraining costs',
        'prevent catastrophic forgetting when learning new domain tasks online',
        'store successful trajectories and reuse winning approaches (ReasoningBank)',
      ],
      whenToUse: 'Use `crates/sona` (`@ruvector/sona`) for outcome-driven routing, adaptive ranking, and trajectory reuse.',
      concreteSolution: 'Rust: `cargo add ruvector-sona` (`crates/sona/src/ewc.rs`, `src/lora.rs`, `src/reasoning_bank.rs`). Node: `npm install @ruvector/sona`. Two-Tier LoRA (`MicroLoRA` instant updates `<1 ms` + `BaseLoRA`), `EWC++` consolidation, and `ReasoningBank` trajectory storage.',
      boundaries: 'Reading or querying memory NEVER mutates weights automatically (`README.md` FAQ #2). You must explicitly record outcome signals and evaluate candidate policies against a baseline.',
      targetPaths: ['crates/sona/README.md', 'crates/sona/GROUND_TRUTH.md', 'crates/sona/src/lib.rs', 'crates/sona/src/ewc.rs', 'crates/sona/src/lora.rs', 'npm/packages/sona/README.md', 'npm/packages/sona/package.json', 'docs/guides/AGENTICDB_QUICKSTART.md'],
      keyUnits: ['crates/sona', '@ruvector/sona'],
      keywords: ['SONA', 'MicroLoRA', 'EWC++', 'elastic weight consolidation', 'ReasoningBank', 'catastrophic forgetting', 'trajectory', 'self-learning'],
    }),
    makeCard({
      id: 'nv-ruvector-009',
      repo: 'ruvector',
      category: 'novice',
      slug: 'hybrid-search-filtered-ann-better-rag-accuracy',
      title: 'Hybrid Keyword + Vector Search & Selective Metadata Filtering Without Recall Collapse',
      capability: 'BM25 + ANN hybrid fusion and predicate-aware ACORN filtered HNSW',
      plainEnglish: 'Pure semantic vectors often miss exact part numbers, error codes, or user IDs—and standard post-filtering fails badly when a metadata filter (like `tenant = acme` or `status = open`) matches only 1% of your data, because the top-k vector scan gets emptied out after filtering. RuVector combines BM25 keywords with vector similarity (`HybridSearch`) and weaves filter checks directly inside HNSW graph hops (`ACORN`).',
      vsStatusQuo: 'Post-filtering returns fewer than `k` results (or 0 results!) on selective filters, while pure dense search ignores exact IDs and codes.',
      whatBreaksWithout: 'Multi-tenant or date-filtered queries silently drop valid matches, and users searching exact SKUs or error strings get irrelevant fuzzy paragraphs.',
      intents: [
        'combine exact keyword matching (BM25) with semantic vector similarity',
        'filter vector search by metadata tags, tenants, or dates without losing recall',
        'fix selective filter queries returning too few or zero results in HNSW',
      ],
      whenToUse: 'Use `crates/ruvector-acorn` (`@ruvector/acorn-wasm`) for selective metadata filters (`2–1000x` QPS over post-filtering) and `crates/ruvector-hybrid` / `ruvector-filter` for BM25 + ANN fusion.',
      concreteSolution: 'Rust: `crates/ruvector-acorn` (`src/lib.rs`) for predicate-agnostic filtered HNSW, `crates/ruvector-hybrid` (`src/lib.rs`) for BM25 + RRF fusion, and `examples/rvf/examples/filtered_search.rs` / `crates/ruvector-core/src/vector_db/filtered.rs`.',
      boundaries: 'Per `README.md` Known Boundaries #3 & issue #707: core `VectorDB` metadata filtering post-narrows candidates (use `ACORN` for selective filters), and JS `HybridSearch` is not exported directly from root `ruvector` yet.',
      targetPaths: ['crates/ruvector-acorn/GROUND_TRUTH.md', 'crates/ruvector-acorn/src/lib.rs', 'crates/ruvector-hybrid/GROUND_TRUTH.md', 'docs/guides/ADVANCED_FEATURES.md', 'examples/rvf/examples/filtered_search.rs', 'crates/ruvector-filter/GROUND_TRUTH.md'],
      keyUnits: ['crates/ruvector-acorn', 'crates/ruvector-hybrid', 'crates/ruvector-filter'],
      keywords: ['hybrid search', 'BM25', 'ACORN', 'filtered search', 'metadata filter', 'selective filter', 'RRF'],
    }),
    makeCard({
      id: 'nv-ruvector-025',
      repo: 'ruvector',
      category: 'novice',
      slug: 'bounded-context-mmr-maxsim-matryoshka-rag',
      title: 'Fit Coherent Context Into Token Budgets (`Bounded RAG`), Deduplicate (`MMR`) & Fine Rerank (`MaxSim` / `Matryoshka`)',
      capability: 'Token-budgeted graph RAG, MMR diversity, ColBERT MaxSim, and Matryoshka funnel search',
      plainEnglish: 'Dumping 20 nearly identical vector chunks into an LLM prompt wastes money and drowns out key facts. RuVector trims redundant results (`MMR`), selects coherent context slices within strict token budgets (`ruvector-bounded-rag`), runs coarse-to-fine short-prefix scanning (`Matryoshka`), and performs phrase-level late interaction (`MaxSim`) for razor-sharp RAG precision.',
      vsStatusQuo: 'Naive top-k RAG fills the LLM context window with repeated overlapping chunks from one noisy file.',
      whatBreaksWithout: 'Prompts blow past token budgets, miss critical secondary evidence, and cause "lost in the middle" LLM errors.',
      intents: [
        'avoid retrieving ten redundant copies of the same paragraph (MMR diversity)',
        'keep RAG retrieved context inside a strict token budget without losing coherence',
        'use ColBERT multi-vector MaxSim late interaction or Matryoshka coarse-to-fine search',
        'organize retrieval around semantic clusters (Cluster RAG)',
      ],
      whenToUse: 'Use `crates/ruvector-bounded-rag` for strict context-budget optimization, `crates/ruvector-maxsim` for ColBERT late interaction, `crates/ruvector-matryoshka` for nested dimension funnels, and `crates/ruvector-cluster-rag` for clustered retrieval.',
      concreteSolution: '`crates/ruvector-bounded-rag` (`README.md`, `src/lib.rs`), `crates/ruvector-maxsim` (`GROUND_TRUTH.md`), `crates/ruvector-matryoshka` (`README.md`), `crates/ruvector-cluster-rag` (`README.md`), and `MMR` in `docs/guides/ADVANCED_FEATURES.md`.',
      boundaries: 'These specialized retrieval strategies are standalone crates/modules rather than enabled automatically inside default `VectorDB::search`.',
      targetPaths: ['crates/ruvector-bounded-rag/README.md', 'crates/ruvector-bounded-rag/GROUND_TRUTH.md', 'crates/ruvector-maxsim/GROUND_TRUTH.md', 'crates/ruvector-matryoshka/README.md', 'crates/ruvector-cluster-rag/README.md'],
      keyUnits: ['crates/ruvector-bounded-rag', 'crates/ruvector-maxsim', 'crates/ruvector-matryoshka', 'crates/ruvector-cluster-rag'],
      keywords: ['bounded RAG', 'token budget', 'MMR', 'diversity', 'MaxSim', 'ColBERT', 'Matryoshka', 'Cluster RAG'],
    }),
    makeCard({
      id: 'nv-ruvector-010',
      repo: 'ruvector',
      category: 'novice',
      slug: 'cheap-local-classification-routing-typesafe-tinydancer',
      title: 'Cut LLM API Bills With 4ms Local Typed Classification (`typesafe`) & Neural Intent Routing',
      capability: 'System 0 local structured decisions, abstention, and FastGRNN/SIMD agent routing',
      plainEnglish: 'Paying a frontier LLM API for routine triage—like routing support tickets, flagging urgency, picking a workflow intent, or scoring confidence—costs orders of magnitude too much and adds 200+ ms per hop. `@ruvector/typesafe` makes calibrated local `choice`, `score`, and `noul` decisions in 4–10 ms on CPU with built-in abstention when unsure, while `@ruvector/tiny-dancer` and `@ruvector/router` route agent tasks cleanly.',
      vsStatusQuo: 'Calling GPT/Claude JSON mode for every classification or routing step racks up latency and token spend on simple categorical work.',
      whatBreaksWithout: 'Every user message hits an external LLM endpoint before your router even decides which lightweight tool or queue should handle it.',
      intents: [
        'classify support tickets, urgency, or user intents locally in milliseconds instead of calling cloud LLMs',
        'return typed structured choices or confidence scores with safe abstention when uncertain',
        'save money on LLM API costs by routing simple requests locally',
        'fast neural routing with circuit breakers (Tiny Dancer / Router)',
      ],
      whenToUse: 'Use `@ruvector/typesafe` for calibrated ticket triage/classification, `@ruvector/tiny-dancer` for FastGRNN uncertainty-aware routing, and `@ruvector/router` for SIMD HNSW intent matching.',
      concreteSolution: '`npm install @ruvector/typesafe` (`4–10 ms` p95 ONNX vs `231 ms` hosted Jev replay, `77.3–84.0%` measured accuracy on 150-ticket split). `npm install @ruvector/tiny-dancer` (`crates/ruvector-tiny-dancer-core`). `npm install @ruvector/router` (`crates/ruvector-router-core`).',
      boundaries: 'The default hash embedder in `@ruvector/typesafe` is a test double only—always enable the ONNX/WASM embedder for production calibration (`README.md`).',
      targetPaths: ['npm/packages/typesafe/README.md', 'npm/packages/typesafe/GROUND_TRUTH.md', 'crates/ruvector-typesafe-core/src/lib.rs', 'npm/packages/tiny-dancer/README.md', 'npm/packages/router/README.md', 'npm/packages/typesafe/package.json'],
      keyUnits: ['@ruvector/typesafe', '@ruvector/tiny-dancer', '@ruvector/router'],
      keywords: ['typesafe', 'tiny-dancer', 'router', 'classification', 'intent routing', 'abstention', 'cost reduction', 'FastGRNN'],
    }),
    makeCard({
      id: 'nv-ruvector-011',
      repo: 'ruvector',
      category: 'novice',
      slug: 'multi-tenant-isolation-cow-branching-rollback',
      title: 'Multi-Tenant Memory Isolation, Copy-on-Write Branching & Instant Safe Rollback',
      capability: 'RVF COW branching, schema collections, capability-gated ANN, and checksummed snapshots',
      plainEnglish: 'Give every tenant, user, or risky experiment its own isolated vector workspace without duplicating gigabytes of shared base embeddings. RVF branches an index in ~2.6 ms storing only deltas (`COW_MAP`), lets agents test untrusted web ingests in a disposable branch with instant rollback, and pairs with capability access masks and schemas.',
      vsStatusQuo: 'Copying a whole collection per user or experiment multiplies storage bills, while sharing one un-branched index lets a bad ingest poison production.',
      whatBreaksWithout: 'Tenants risk seeing leaked context, or one poisoned ingestion forces an expensive full rebuild from raw documents.',
      intents: [
        'give each customer or tenant isolated memory without paying for duplicate full copies',
        'branch a vector database like git to test risky ingests and roll back instantly',
        'enforce per-user capability permissions directly inside HNSW vector search',
        'create checksummed backups and snapshots of vector collections',
      ],
      whenToUse: 'Use RVF COW branching (`crates/rvf`) for lightweight per-user/experiment forks, `ruvector-collections` for namespaces, `ruvector-capgated` for capability bitmasks, and `ruvector-snapshot` for archive backups.',
      concreteSolution: 'RVF `derive` / COW (`COW_MAP` + `MEMBERSHIP`): branching 1M vectors with 100 edits uses ~2.5 MB vs 512 MB full copy (`~2.6 ms` at 10K vectors). `crates/ruvector-capgated` embeds 64-bit capability masks into HNSW. `crates/ruvector-collections` isolates schemas; `crates/ruvector-snapshot` writes checksummed snapshots.',
      boundaries: 'Collections and filters organize data, not full authorization (`README.md` Security #2). Deleting from a live store does not erase old snapshots or COW branches automatically.',
      targetPaths: ['crates/rvf/README.md', 'crates/rvf/GROUND_TRUTH.md', 'crates/ruvector-capgated/GROUND_TRUTH.md', 'crates/ruvector-collections/GROUND_TRUTH.md', 'crates/ruvector-snapshot/GROUND_TRUTH.md', 'crates/ruvector-capgated/README.md'],
      keyUnits: ['crates/rvf', 'crates/ruvector-capgated', 'crates/ruvector-collections', 'crates/ruvector-snapshot'],
      keywords: ['copy-on-write', 'COW branching', 'multi-tenant', 'rollback', 'capability-gated', 'collections', 'snapshot'],
    }),
    makeCard({
      id: 'nv-ruvector-012',
      repo: 'ruvector',
      category: 'novice',
      slug: 'disk-scale-diskann-and-streaming-lsm-writes',
      title: 'Search Beyond RAM on SSD (`DiskANN`) & Handle High-Rate Streaming Writes (`LSM-ANN`)',
      capability: 'SSD-backed Vamana/DiskANN search and log-structured merge ANN ingestion',
      plainEnglish: 'When your vector dataset grows larger than available RAM, keeping the whole HNSW graph in memory crashes or gets wildly expensive. `DiskANN` keeps compressed routing vectors in RAM and reads full vectors from SSD cleanly, while `LSM-ANN` absorbs bursty real-time writes into a fast mutable buffer and compacts in the background without blocking readers.',
      vsStatusQuo: 'Standard in-memory HNSW stalls on heavy concurrent writes and hits OOM once datasets outgrow host RAM.',
      whatBreaksWithout: 'Write spikes freeze search latency, and large archives require giant memory-optimized cloud boxes.',
      intents: [
        'scale vector search onto SSD when the index is too big to fit in RAM (DiskANN)',
        'ingest high-speed streaming vector writes without blocking concurrent queries (LSM-ANN)',
        'balance SSD read IOPS and recall with Vamana + Product Quantization',
      ],
      whenToUse: 'Use `crates/ruvector-diskann` (`@ruvector/diskann`) for read-heavy SSD-scale indexes and `crates/ruvector-lsm-ann` for high-throughput streaming event logs.',
      concreteSolution: '`npm install @ruvector/diskann` (`crates/ruvector-diskann` + `crates/ruvector-diskann-node`) implements DiskANN/Vamana SSD ANN. `crates/ruvector-lsm-ann` separates mutable L0 memory from background L1/L2 compaction (`cargo run --release -p ruvector-lsm-ann --bin benchmark`).',
      boundaries: 'Always measure DiskANN SSD IOPS and LSM compaction intervals under your actual concurrency and recall requirements (`README.md`).',
      targetPaths: ['crates/ruvector-diskann/GROUND_TRUTH.md', 'npm/packages/diskann/README.md', 'crates/ruvector-lsm-ann/README.md', 'crates/ruvector-lsm-ann/GROUND_TRUTH.md', 'crates/ruvector-lsm-ann/src/lib.rs'],
      keyUnits: ['crates/ruvector-diskann', '@ruvector/diskann', 'crates/ruvector-lsm-ann'],
      keywords: ['DiskANN', 'Vamana', 'SSD', 'LSM-ANN', 'streaming writes', 'compaction', 'beyond RAM'],
    }),
    makeCard({
      id: 'nv-ruvector-026',
      repo: 'ruvector',
      category: 'novice',
      slug: 'query-cache-temporal-recency-memory-admission',
      title: 'Cache Repeated Queries, Prefer Fresh Memories & Block Noisy Writes',
      capability: 'Semantic query caching, temporal coherence decay, and mincut memory admission control',
      plainEnglish: 'Three practical memory headaches hit every production agent: users ask the same questions thousands of times an hour, outdated old notes outrank fresh updates, and low-value noise floods storage. RuVector adds exact + cosine semantic query caching (`ruvector-query-cache`), recency-plus-coherence decay (`ruvector-temporal-coherence`), and structural admission filtering (`ruvector-memory-admission`).',
      vsStatusQuo: 'Re-running full ANN search on every repeated query wastes CPU, while chronological tie-breaks still let obsolete facts rank beside current truth.',
      whatBreaksWithout: 'Compute burns on duplicate searches, agents recall stale deprecated configs, and noisy observations bloat the index.',
      intents: [
        'cache repeated or semantically similar vector queries for sub-millisecond read hits',
        'automatically favor newer fresh memories over stale outdated ones (temporal decay)',
        'filter out noisy or low-coherence memories before admitting them to storage',
      ],
      whenToUse: 'Use `crates/ruvector-query-cache` for repetitive workloads, `crates/ruvector-temporal-coherence` (`ADR-211`) for time-sensitive recall, and `crates/ruvector-memory-admission` to screen incoming writes.',
      concreteSolution: '`crates/ruvector-query-cache` (`README.md`, `src/lib.rs`) combines exact-hash and bounded cosine semantic caching. `crates/ruvector-temporal-coherence` (`cargo run --release -p ruvector-temporal-coherence --bin tcd-benchmark`) pairs recency decay with coherence gating. `crates/ruvector-memory-admission` gates writes via global min-cut.',
      boundaries: 'Per `README.md` Known Boundaries #5: `ruvector-temporal-coherence` currently builds an exact pairwise coherence graph aimed at moderate memory sets.',
      targetPaths: ['crates/ruvector-query-cache/README.md', 'crates/ruvector-query-cache/GROUND_TRUTH.md', 'crates/ruvector-temporal-coherence/GROUND_TRUTH.md', 'crates/ruvector-memory-admission/README.md', 'crates/ruvector-memory-admission/GROUND_TRUTH.md'],
      keyUnits: ['crates/ruvector-query-cache', 'crates/ruvector-temporal-coherence', 'crates/ruvector-memory-admission'],
      keywords: ['query cache', 'semantic cache', 'temporal coherence', 'recency decay', 'memory admission', 'freshness'],
    }),
    makeCard({
      id: 'nv-ruvector-013',
      repo: 'ruvector',
      category: 'novice',
      slug: 'agenticdb-episodes-skills-causal-shared-brain',
      title: 'AgenticDB & Shared Brain: Episodic Memory, Learned Skills, Causal Explanations & Cross-Session Sharing',
      capability: 'Typed AgenticDB tables (episodes, skills, causal edges, witness logs), agent memory, and Shared Brain MCP',
      plainEnglish: 'AI agents need more than undifferentiated text chunks—they need to store past successes and failures as structured episodes (`ReflexionEpisode`), save reusable skills/workflows (`PolicyMemoryStore`), trace *why* a fact caused an outcome (`CausalEdge`), manage conversation state, and optionally share patterns across coding sessions via `mcp-brain` (`@ruvector/pi-brain`). Note carefully: in Rust, `AgenticDB` itself defaults to deterministic hash-based placeholder vectors unless you wire a real semantic embedder (`OnnxEmbedder` / `ADR-210`).',
      vsStatusQuo: 'Flat document chunks cannot separate failed experiments from proven skills, trace causal outcomes, or share vetted lessons across tools.',
      whatBreaksWithout: 'Agents keep repeating old mistakes, rely on toy hash vectors without realizing it, or lose learned lessons between sessions.',
      intents: [
        'remember agent task successes and failures as episodic reflexion memory across sessions',
        'store reusable agent skills, conversations, and causal explanations separately from raw text',
        'know whether AgenticDB uses real semantic embeddings or hash placeholders out of the box',
        'share vetted patterns across AI coding sessions through a collective brain MCP server',
      ],
      whenToUse: 'Use `ruvector-core::AgenticDB` (paired with a real semantic embedder like `OnnxEmbedder`) for episodes/skills/causal graphs/witnesses, `crates/ruvector-agent-memory` for three-tier memory with compaction, and `crates/mcp-brain` (`@ruvector/pi-brain`) for cross-session MCP sharing.',
      concreteSolution: '`crates/ruvector-core/src/agenticdb.rs` (`docs/guides/AGENTICDB_QUICKSTART.md`, `docs/guides/AGENTICDB_API.md`) implements `AgenticDB` with `ReflexionEpisode`, `PolicyMemoryStore`, `SessionStateIndex`, and hash-linked `WitnessLog`. `crates/ruvector-agent-memory` adds conformal bounds & compaction; `crates/mcp-brain` exposes shared brain search/share/vote over MCP.',
      boundaries: '`crates/ruvector-core/src/agenticdb.rs` explicitly warns `PLACEHOLDER EMBEDDINGS — HASH-BASED` for `generate_text_embedding()`—pass real semantic embeddings (`docs/adr/ADR-210-default-on-semantic-embeddings-minilm.md`) in production. Shared Brain (`mcp-brain`) is optional (`README.md` Security #5). `ruvllm::context::AgenticMemory` is in-memory only.',
      targetPaths: ['crates/ruvector-core/src/agenticdb.rs', 'docs/guides/AGENTICDB_QUICKSTART.md', 'docs/guides/AGENTICDB_API.md', 'crates/mcp-brain/GROUND_TRUTH.md', 'crates/ruvector-agent-memory/GROUND_TRUTH.md', 'docs/adr/ADR-210-default-on-semantic-embeddings-minilm.md', 'crates/mcp-brain/README.md', 'crates/ruvector-core/GROUND_TRUTH.md'],
      keyUnits: ['crates/ruvector-core/src/agenticdb.rs', 'crates/ruvector-agent-memory', 'crates/mcp-brain', '@ruvector/pi-brain'],
      keywords: ['AgenticDB', 'ReflexionEpisode', 'causal', 'explainable recall', 'WitnessLog', 'placeholder embeddings', 'semantic embeddings', 'mcp-brain', 'agent-memory'],
    }),
    makeCard({
      id: 'nv-ruvector-014',
      repo: 'ruvector',
      category: 'novice',
      slug: 'ruvector-overview-getting-started-top-capabilities',
      title: 'What Is RuVector? Quick-Start Tracks, System 0/1/2 Map & How to Pick Your Package',
      capability: 'Platform overview, 4 installation tracks, and modular package selection',
      plainEnglish: 'RuVector is a Rust-powered local AI memory, vector search, graph, and typed-decision toolkit—usable from Node.js (`npm install ruvector`), Rust (`ruvector-core`), Python, PostgreSQL (`ruvector-postgres`), and WebAssembly (`rvlite`, `@ruvector/wasm`). Start with the one narrow track your project needs rather than trying to install all 200+ monorepo crates at once.',
      vsStatusQuo: 'Beginners often get lost trying to install an entire monorepo or assuming `npm install ruvector` bundles every experimental crate.',
      whatBreaksWithout: 'Newcomers pick the wrong package (e.g. root `ruvector` when they actually want `@ruvector/typesafe`, `rvlite`, or `@ruvector/rvf`) or hit missing optional native features.',
      intents: [
        'what is RuVector in plain English and how do I get started step by step',
        'which RuVector package should I install for Node.js, Rust, Python, Postgres, or browser',
        'top capabilities of RuVector and how System 0, System 1, and System 2 fit together',
        'connect RuVector MCP server to Claude Code or Cursor cleanly',
      ],
      whenToUse: 'Start here whenever orienting to RuVector for the first time or mapping an application goal to its exact package and guide.',
      concreteSolution: '4 Quick-Start Tracks (`README.md`): (1) Node.js `npm install ruvector && npx ruvector info`; (2) Read-only MCP `RUVECTOR_MCP_PROFILE=readonly npx ruvector mcp start`; (3) Python source build in `crates/ruvector-py`; (4) Rust `cargo add ruvector-core`. Or `@ruvector/all` for the curated JS bundle (`npm/packages/all/README.md`).',
      boundaries: 'RuVector is a multi-workspace monorepo; `npm install ruvector` does NOT install `@ruvector/typesafe`, `@ruvector/rvf`, or `ruvector-postgres` automatically (`README.md` Known Boundaries #1).',
      targetPaths: ['README.md', 'docs/guides/GETTING_STARTED.md', 'docs/INDEX.md', 'npm/packages/all/README.md', 'GROUND_TRUTH.md', 'docs/REPO_STRUCTURE.md'],
      keyUnits: ['ruvector', 'ruvector-core', '@ruvector/all'],
      keywords: ['getting started', 'quickstart', 'System 0', 'System 1', 'System 2', 'npm install ruvector', '@ruvector/all', 'tracks'],
    }),
    makeCard({
      id: 'nv-ruvector-015',
      repo: 'ruvector',
      category: 'novice',
      slug: 'quantum-safe-signed-installers-tee-microhypervisor',
      title: 'Tamper-Evident Witness Chains, Post-Quantum Signatures (`ML-DSA-65`), TEE Attestation & `RVForge`',
      capability: 'Tamper-evident RVF crypto/witness segments, post-quantum ML-DSA-65 signing, TEE quotes, RVForge, and RVM',
      plainEnglish: 'Detect unauthorized tampering in stored AI memory and protect long-lived vector archives against future quantum attacks (`ML-DSA-65` FIPS 204 + `SLH-DSA`). `rvf-crypto` + `WITNESS_SEG` provide tamper-evident audit chains, bind confidential hardware TEE attestation into `.rvf` files, build signed desktop installers (`@ruvector/rvforge`), and isolate execution via `rvm`.',
      vsStatusQuo: 'Ordinary vector files allow silent record tampering without cryptographic audit detection, and classic RSA/Ed25519 keys lack post-quantum longevity.',
      whatBreaksWithout: 'Silent edits to stored embeddings go undetected, or regulated deployments lack quantum-resistant, tamper-evident provenance.',
      intents: [
        'detect whether stored AI vectors or witness logs were tampered with after writing',
        'sign AI artifacts with post-quantum cryptography (ML-DSA-65 / SLH-DSA)',
        'package a portable RVF store into a signed desktop installer for non-technical users',
        'bind Intel SGX, AMD SEV-SNP, or TDX attestation records into vector containers',
      ],
      whenToUse: 'Use `crates/rvf/rvf-crypto` (`CRYPTO_SEG` + `WITNESS_SEG`) and `crates/rvf` for tamper-evident post-quantum signing, `@ruvector/rvforge` (`crates/rvf-forge-core`) for signed installers, and `crates/rvm` for microhypervisor partitioning.',
      concreteSolution: '`crates/rvf/rvf-crypto` (`GROUND_TRUTH.md`, `README.md`) + `crates/rvf/GROUND_TRUTH.md` support `ML-DSA-65` (FIPS 204), `SLH-DSA-128s`, Ed25519, `WITNESS_SEG` audit chains, and SGX/SEV-SNP/TDX/CCA attestation. `npm/packages/rvforge` builds signed installers; `crates/rvm` runs the microhypervisor.',
      boundaries: 'Tamper-evident witness chains detect modification—they do NOT encrypt plaintext (`README.md` Security #3). `crates/rvforge-reader` (Tauri app) and `crates/rvf` live outside the root Cargo workspace (`Cargo.toml`).',
      targetPaths: ['crates/rvf/rvf-crypto/GROUND_TRUTH.md', 'crates/rvf/GROUND_TRUTH.md', 'crates/rvf/rvf-crypto/README.md', 'crates/ruvector-proof-gate/GROUND_TRUTH.md', 'npm/packages/rvforge/README.md', 'crates/rvm/GROUND_TRUTH.md', 'crates/rvm/README.md'],
      keyUnits: ['crates/rvf/rvf-crypto', 'crates/rvf', '@ruvector/rvforge', 'crates/rvm'],
      keywords: ['ML-DSA-65', 'post-quantum', 'quantum-resistant', 'tamper-evident', 'WITNESS_SEG', 'RVForge', 'RVM', 'TEE attestation'],
    }),
    makeCard({
      id: 'nv-ruvector-027',
      repo: 'ruvector',
      category: 'novice',
      slug: 'sublinear-graph-solvers-mincut-pagerank',
      title: 'Sublinear `O(log n)` Graph Solvers, PageRank Centrality & Dynamic Global Min-Cut',
      capability: 'Sublinear sparse/PageRank solvers and exact dynamic graph min-cut',
      plainEnglish: 'Running classic matrix math or full graph PageRank on huge dependency or knowledge graphs gets prohibitively slow as graphs grow. RuVector includes sublinear-time sparse linear & PageRank solvers (`O(log n)` to `O(sqrt n)`) and exact dynamic global min-cut algorithms that detect weak structural bottlenecks in real time as edges change.',
      vsStatusQuo: 'Recomputing full power-iteration PageRank or dense matrix inversions on every graph update scales poorly on large code or knowledge graphs.',
      whatBreaksWithout: 'Graph centrality ranking and bottleneck/partition detection lag behind live updates on large graphs.',
      intents: [
        'run fast O(log n) sparse linear solvers or PageRank centrality on large graphs',
        'compute dynamic global minimum cut to find weak graph links or partition clusters',
        'use sublinear graph solvers from Rust, Node.js, or WebAssembly',
      ],
      whenToUse: 'Use `crates/ruvector-solver` (`@ruvector/solver`) for sublinear sparse/PageRank computation and `crates/ruvector-mincut` for exact dynamic global min-cut.',
      concreteSolution: 'Rust: `crates/ruvector-solver` (`src/lib.rs`) and `crates/ruvector-mincut` (`src/lib.rs`). JS/WASM: `crates/ruvector-solver-node`, `crates/ruvector-solver-wasm`, `npm/packages/mincut-wasm`.',
      boundaries: 'Check solver convergence tolerances and edge-weight assumptions against your specific graph topology.',
      targetPaths: ['crates/ruvector-solver/README.md', 'crates/ruvector-solver/GROUND_TRUTH.md', 'crates/ruvector-solver/src/lib.rs', 'crates/ruvector-mincut/README.md', 'crates/ruvector-mincut/src/lib.rs', 'crates/ruvector-mincut/docs/ALGORITHMS.md'],
      keyUnits: ['crates/ruvector-solver', 'crates/ruvector-mincut', '@ruvector/mincut-wasm'],
      keywords: ['sublinear solver', 'PageRank', 'O(log n)', 'mincut', 'global min-cut', 'sparse linear solver'],
    }),
    makeCard({
      id: 'nv-ruvector-028',
      repo: 'ruvector',
      category: 'novice',
      slug: 'simd-benchmarks-profiling-metrics-reproducible',
      title: 'SIMD Distance Speed, Reproducible Benchmarks & Performance Profiling (`SimSIMD` / `ruvector-profiler`)',
      capability: 'SIMD-accelerated distance metrics, reproducible benchmark harnesses, and latency/memory profiling',
      plainEnglish: 'Measure real throughput, p50/p95/p99 latency, and recall together on your actual hardware instead of trusting cherry-picked marketing slides. RuVector uses SimSIMD (AVX2 / AVX-512 / NEON) for nanosecond vector distances (`22–47 ns` at 128D–384D) and ships reproducible Rust/TS benchmark suites and profilers right beside the crates.',
      vsStatusQuo: 'Hand-rolled JavaScript cosine loops are orders of magnitude slower than SIMD native code, while synthetic vendor benchmarks hide recall settings.',
      whatBreaksWithout: 'Teams tune blind without knowing whether latency comes from embedding generation, distance calculation, HNSW graph traversal, or memory rebuilds.',
      intents: [
        'benchmark RuVector search latency, QPS, and recall reproducibly on my own hardware',
        'profile vector database memory, latency percentiles, and bottlenecks',
        'accelerate cosine, dot product, and Euclidean distances with SimSIMD',
      ],
      whenToUse: 'Run `cargo bench -p ruvector-core` or inspect `crates/ruvector-profiler`, `crates/ruvector-metrics`, and `docs/benchmarks/BENCHMARKING_GUIDE.md` whenever validating speed vs recall.',
      concreteSolution: 'Benchmarks & SIMD: `crates/ruvector-core/src/simd_intrinsics.rs`, `docs/benchmarks/BENCHMARK_COMPARISON.md`, `docs/benchmarks/BENCHMARKING_GUIDE.md`, `cargo bench -p ruvector-core`. Profiling/Telemetry: `crates/ruvector-profiler` (`GROUND_TRUTH.md`), `crates/ruvector-metrics` (`GROUND_TRUTH.md`), `crates/ruvector-core/GROUND_TRUTH.md`.',
      boundaries: 'A latency figure without its dimension, dataset size, hardware, and recall target is incomplete (`README.md` Reproduce the Evidence).',
      targetPaths: ['crates/ruvector-profiler/GROUND_TRUTH.md', 'crates/ruvector-core/src/simd_intrinsics.rs', 'docs/benchmarks/BENCHMARK_COMPARISON.md', 'crates/ruvector-core/GROUND_TRUTH.md', 'crates/ruvector-metrics/GROUND_TRUTH.md', 'docs/benchmarks/BENCHMARKING_GUIDE.md'],
      keyUnits: ['crates/ruvector-profiler', 'crates/ruvector-core', 'crates/ruvector-metrics'],
      keywords: ['SimSIMD', 'benchmark', 'latency', 'QPS', 'recall', 'profiler', 'AVX2', 'NEON'],
    }),
    makeCard({
      id: 'nv-ruvector-029',
      repo: 'ruvector',
      category: 'novice',
      slug: 'local-onnx-embeddings-offline-models-reembed',
      title: 'Generate Embeddings Locally With Zero OpenAI Fees (`OnnxEmbedder` & Offline Models)',
      capability: 'Local ONNX semantic embeddings, offline model pre-seeding, and store re-embedding',
      plainEnglish: 'Turn plain text into 384-dimensional semantic vectors locally on your CPU using `OnnxEmbedder` (`all-MiniLM-L6-v2` by default) or `ruvector-embed-core`—paying $0 per embedding API call and keeping private text on your own hardware. Also supports custom external embedding providers and safe `reembed` migration.',
      vsStatusQuo: 'Calling hosted embedding APIs for every document and query leaks proprietary text and adds network round-trips plus recurring fees.',
      whatBreaksWithout: 'Offline setups fail if the embedding model isn’t cached ahead of time, or mixing hash embeddings with semantic vectors corrupts similarity distances.',
      intents: [
        'generate text embeddings locally without OpenAI API keys or cloud fees',
        'pre-download and cache embedding models for air-gapped or offline operation',
        'upgrade an existing hash-embedded store to semantic ONNX vectors cleanly',
      ],
      whenToUse: 'Use `OnnxEmbedder` in Node.js (`ruvector`), `crates/ruvector-embed-core` in Rust, or `npx ruvector hooks reembed` when migrating an older store.',
      concreteSolution: '`docs/adr/ADR-210-default-on-semantic-embeddings-minilm.md`, `crates/ruvector-embed-core/README.md`, `crates/ruvector-core/src/embeddings.rs`, `examples/onnx-embeddings/README.md`, `npx ruvector hooks stats` / `reembed`.',
      boundaries: 'The first semantic CLI command downloads `all-MiniLM-L6-v2` unless pre-cached; never mix different embedding models or dimensions inside the same store (`README.md`).',
      targetPaths: ['crates/ruvector-core/docs/EMBEDDINGS.md', 'crates/ruvector-embed-core/GROUND_TRUTH.md', 'npm/packages/ruvector/src/core/onnx/GROUND_TRUTH.md', 'docs/adr/ADR-210-default-on-semantic-embeddings-minilm.md', 'crates/ruvector-embed-core/README.md', 'examples/onnx-embeddings/README.md'],
      keyUnits: ['crates/ruvector-embed-core', 'crates/ruvector-core/src/embeddings.rs'],
      keywords: ['OnnxEmbedder', 'all-MiniLM-L6-v2', 'local embeddings', 'offline model', 'reembed', 'EmbeddingProvider'],
    }),
    makeCard({
      id: 'nv-ruvector-030',
      repo: 'ruvector',
      category: 'novice',
      slug: 'server-mode-cloud-scaling-rulake-federation',
      title: 'HTTP Vector Service (`ruvector-server`), Cloud Auto-Scaling & External Data Lakes (`rulake`)',
      capability: 'Dedicated server deployment, cloud autoscaling, and lake/warehouse query federation',
      plainEnglish: 'When you actually DO want a shared HTTP microservice across multiple backend workers—or want to connect vector memory to an existing data lake/warehouse with fresh/eventual/frozen read consistency—RuVector provides `ruvector-server`, Cloud Run burst-scaling templates, and `ruvector-rulake`.',
      vsStatusQuo: 'Rewriting an embedded store into a network service from scratch wastes weeks, and copying a whole data lake into a vector DB causes drift.',
      whatBreaksWithout: 'Multi-container microservices fight over single-process file locks, or stale lake extracts serve outdated figures.',
      intents: [
        'run RuVector as a shared HTTP vector service for multiple application instances',
        'deploy RuVector on Cloud Run with burst scaling',
        'query heterogeneous external data lakes with consistency guarantees (rulake)',
      ],
      whenToUse: 'Use `crates/ruvector-server` or `crates/rvf/rvf-server` when multiple remote services need shared HTTP access, and `crates/ruvector-rulake` when federating over existing warehouses/lakes.',
      concreteSolution: '`crates/ruvector-server` (`README.md`, `GROUND_TRUTH.md`), `crates/rvf/rvf-server` (`GROUND_TRUTH.md`, `README.md`), `crates/ruvector-cluster` (`GROUND_TRUTH.md`), `crates/ruvector-rulake` (`GROUND_TRUTH.md`), `docs/cloud-architecture/DEPLOYMENT_GUIDE.md`, and `examples/google-cloud/README.md`.',
      boundaries: 'Adding an HTTP server or hosted plane creates a network service boundary requiring explicit authentication and TLS (`README.md` Deployment Surfaces).',
      targetPaths: ['crates/ruvector-cluster/GROUND_TRUTH.md', 'crates/ruvector-server/README.md', 'crates/ruvector-server/GROUND_TRUTH.md', 'crates/rvf/rvf-server/GROUND_TRUTH.md', 'docs/cloud-architecture/DEPLOYMENT_GUIDE.md', 'assets/ruvector/ruvector-walkthrough.md', 'crates/ruvector-raft/GROUND_TRUTH.md', 'crates/ruvector-rulake/GROUND_TRUTH.md'],
      keyUnits: ['crates/ruvector-server', 'crates/rvf/rvf-server', 'crates/ruvector-cluster', 'crates/ruvector-rulake'],
      keywords: ['ruvector-server', 'HTTP service', 'Cloud Run', 'burst scaling', 'rulake', 'data lake'],
    }),
    makeCard({
      id: 'nv-ruvector-031',
      repo: 'ruvector',
      category: 'skeptical_value',
      slug: 'honest-boundaries-production-vs-research-crates',
      title: 'What Is Production-Ready vs Experimental or Excluded in RuVector? (Honest Boundaries)',
      capability: 'Transparent audit of workspace exclusions, non-automatic research crates, and known limits',
      plainEnglish: 'With 200+ crates in the monorepo, a smart engineer asks: which pieces are rock-solid core vs research prototypes or separate builds? RuVector documents 11 exact Known Boundaries right in `README.md`: e.g., `VectorDB` + `RVF` + `SONA` + `typesafe` work today, whereas `DbOptions.quantization` is config-only in core, `ruvllm::AgenticMemory` lacks native save/load, `replication`/`raft` are local primitives, and `agentic-robotics-*` / `ruvector-postgres` / `rvf` sit outside the root Cargo workspace.',
      vsStatusQuo: 'Most AI repositories bury unimplemented options and non-building research folders under hype.',
      whatBreaksWithout: 'Teams install `ruvector` expecting `DbOptions.quantization` to shrink RAM or expecting `GNN`/`Darwin` to run automatically inside `VectorDB::search`.',
      intents: [
        'what are the honest limitations and known boundaries of RuVector right now',
        'which RuVector crates are production-ready vs research or excluded from root Cargo build',
        'does VectorDB automatically enable GNN reranking, compaction, or replication',
      ],
      whenToUse: 'Read before making architectural commitments or claiming capabilities in production reviews.',
      concreteSolution: 'Inspect `README.md` ("Known boundaries" #1–#11 & "Security and governance"), root `Cargo.toml` `exclude = [...]` comments (#859), root `GROUND_TRUTH.md`, and `docs/benchmarks/BENCHMARK_COMPARISON.md` ("Important Disclaimer").',
      boundaries: 'Every specialized crate has its own `GROUND_TRUTH.md` verified against `Cargo.toml` and `src/`—check it before assuming root-workspace compilation.',
      targetPaths: ['README.md', 'GROUND_TRUTH.md', 'Cargo.toml', 'docs/benchmarks/BENCHMARK_COMPARISON.md', 'crates/ruvector-core/GROUND_TRUTH.md'],
      keyUnits: ['README.md', 'Cargo.toml', 'GROUND_TRUTH.md'],
      keywords: ['known boundaries', 'limitations', 'excluded', 'production ready', 'research', 'honest', 'workspace'],
    }),
    makeCard({
      id: 'nv-ruvector-032',
      repo: 'ruvector',
      category: 'novice',
      slug: 'adaptive-ann-hnsw-repair-delta-verified-indexes',
      title: 'Self-Healing HNSW Indexes, Adaptive Search, Delta Compression & Proof-Carrying Vectors',
      capability: 'Adaptive ANN routing, HNSW graph repair, delta-compressed updates, and formal vector proofs',
      plainEnglish: 'Long-lived vector indexes degrade over thousands of deletes/inserts (orphaned HNSW links), waste bandwidth storing near-identical vector revisions, or lack formal dimension/invariant proofs. RuVector includes HNSW graph repair (`ruvector-hnsw-repair`), workload-adaptive ANN (`ruvector-adaptive-ann`), delta-encoded updates (`ruvector-delta-core`/`index`), and Lean/type-checked proof-carrying vector operations (`ruvector-verified`).',
      vsStatusQuo: 'Conventional HNSW requires periodic costly full rebuilds after heavy deletes and stores full duplicate vectors on minor edits.',
      whatBreaksWithout: 'Recall quietly erodes after deletions, or dimension mismatches trigger runtime panics in production pipelines.',
      intents: [
        'repair degraded HNSW graphs after heavy deletions without a full index rebuild',
        'store incremental vector deltas instead of re-writing full embeddings',
        'verify vector dimensions and pipeline invariants with proof-carrying attestations',
        'adapt ANN search parameters automatically to query difficulty',
      ],
      whenToUse: 'Use `crates/ruvector-hnsw-repair`, `crates/ruvector-adaptive-ann`, `crates/ruvector-delta-core` / `delta-index`, and `crates/ruvector-verified` for long-lived, mutation-heavy, or formally verified pipelines.',
      concreteSolution: '`crates/ruvector-hnsw-repair` (`GROUND_TRUTH.md`, `src/lib.rs`), `crates/ruvector-adaptive-ann` (`README.md`, `GROUND_TRUTH.md`), `crates/ruvector-delta-core` (`GROUND_TRUTH.md`), `crates/ruvector-verified` (`README.md`, `GROUND_TRUTH.md`).',
      boundaries: 'Verify integration with your chosen persistence container (`ruvector-core` vs `rvf`) before assuming automatic background repair.',
      targetPaths: ['crates/ruvector-adaptive-ann/README.md', 'crates/ruvector-adaptive-ann/GROUND_TRUTH.md', 'crates/ruvector-hnsw-repair/GROUND_TRUTH.md', 'crates/ruvector-verified/README.md', 'crates/ruvector-delta-core/GROUND_TRUTH.md'],
      keyUnits: ['crates/ruvector-adaptive-ann', 'crates/ruvector-hnsw-repair', 'crates/ruvector-delta-core', 'crates/ruvector-verified'],
      keywords: ['HNSW repair', 'adaptive ANN', 'delta compression', 'ruvector-verified', 'proof-carrying', 'deletes'],
    }),
    makeCard({
      id: 'nv-ruvector-033',
      repo: 'ruvector',
      category: 'novice',
      slug: 'robotics-edge-npu-hailo-mmwave-rvagent',
      title: 'Edge Hardware, Robotics, Hailo-8 NPUs, Radar Sensing (`mmWave`) & Rust `rvAgent` Runtime',
      capability: 'Embedded robotics, Hailo NPU acceleration, radar sensing, and Rust agent runtime',
      plainEnglish: 'Take vector intelligence onto physical hardware and standalone Rust agent binaries: run inference on Raspberry Pi 5 + Hailo-8 NPUs (`ruvector-hailo`), process mmWave radar streams (`ruvector-mmwave`), build real-time robotics control loops (`agentic-robotics-*`), or embed the Rust `rvAgent` runtime with MCP/A2A/WASM support.',
      vsStatusQuo: 'Python agent stacks and heavy cloud vector clients do not fit onto deterministic robotics controllers or embedded edge NPUs.',
      whatBreaksWithout: 'Edge devices depend on flaky Wi-Fi round-trips to cloud servers for perception and memory.',
      intents: [
        'run vector embeddings on Hailo-8 NPU hardware or Raspberry Pi 5',
        'process mmWave radar or robotics telemetry locally in Rust',
        'embed a pure-Rust AI agent runtime with MCP, subagents, and WASM sandboxing (rvAgent)',
      ],
      whenToUse: 'Use `crates/rvAgent` for Rust agent runtimes, `crates/ruvector-hailo` (`--features hailo`) for Hailo NPU edge boards, `crates/ruvector-mmwave` for radar sensing, and `crates/agentic-robotics-core` in its own workspace.',
      concreteSolution: '`crates/rvAgent/README.md` (`rvagent-core`, `rvagent-mcp`, `rvagent-wasm`), `crates/ruvector-hailo/README.md`, `crates/ruvector-mmwave/README.md`, `crates/agentic-robotics-core/README.md`.',
      boundaries: 'Per `Cargo.toml`: `agentic-robotics-*` crates are excluded from the root workspace build (#859) and build in their own scope; `hailo` feature requires Hailo runtime libraries on Pi 5 + AI HAT+.',
      targetPaths: ['crates/rvAgent/README.md', 'crates/rvAgent/rvagent-core/GROUND_TRUTH.md', 'crates/ruvector-hailo/README.md', 'crates/ruvector-mmwave/README.md', 'crates/agentic-robotics-core/GROUND_TRUTH.md'],
      keyUnits: ['crates/rvAgent', 'crates/ruvector-hailo', 'crates/ruvector-mmwave', 'crates/agentic-robotics-core'],
      keywords: ['Hailo', 'NPU', 'mmWave', 'robotics', 'rvAgent', 'Raspberry Pi', 'embedded'],
    }),
    makeCard({
      id: 'nv-ruvector-016',
      repo: 'ruvector',
      category: 'novice',
      slug: 'sparse-vectors-maxsim-matryoshka-sparse-inference',
      title: 'Sparse Term Vectors (`SparseVec`) & PowerInfer-Style Sparse Neural Speedups',
      capability: 'Sparse vector indexing and activation-sparsity neural inference acceleration',
      plainEnglish: 'Pair dense semantic embeddings with exact sparse term vectors (`SparseVec` inside Postgres/hybrid pipelines) so product codes, acronyms, and rare symbols rank accurately—and run CPU neural inference 2x–10x faster by skipping inactive neurons (`ruvector-sparse-inference`).',
      vsStatusQuo: 'Dense embeddings blur exact identifiers, and standard neural FFN inference computes every weight matrix row even when 80% of activations are near zero.',
      whatBreaksWithout: 'Technical queries miss exact part numbers, and CPU inference wastes cycles on zeroed-out neuron weights.',
      intents: [
        'store and query sparse vectors (`SparseVec`) alongside dense embeddings',
        'accelerate CPU neural inference by skipping inactive neurons (PowerInfer-style locality)',
        'run 3/5/7-bit precision lanes for lightweight sparse FFN execution',
      ],
      whenToUse: 'Use `crates/ruvector-sparse-inference` for fast CPU FFN inference and `SparseVec` in `ruvector-postgres` for exact sparse-plus-dense SQL retrieval.',
      concreteSolution: '`crates/ruvector-sparse-inference` (`README.md`, `GROUND_TRUTH.md`, `src/lib.rs`) delivers `2x–10x` speedups via activation locality. Postgres sparse vectors: `docs/postgres/SPARSEVEC_QUICKSTART.md`.',
      boundaries: 'Note `crates/ruvector-sparse-inference-wasm` is excluded from root Cargo build due to API drift (#859).',
      targetPaths: ['crates/ruvector-sparse-inference/README.md', 'crates/ruvector-sparse-inference/GROUND_TRUTH.md', 'crates/ruvector-sparse-inference/src/lib.rs', 'docs/postgres/SPARSEVEC_QUICKSTART.md'],
      keyUnits: ['crates/ruvector-sparse-inference', 'crates/ruvector-postgres'],
      keywords: ['sparse vectors', 'SparseVec', 'sparse inference', 'activation locality', 'PowerInfer'],
    }),
    makeCard({
      id: 'nv-ruvector-017',
      repo: 'ruvector',
      category: 'novice',
      slug: 'gnn-reranking-hyperbolic-trees-contrastive-ai',
      title: 'Hyperbolic Tree Embeddings, GNN Reranking & Contrastive AI Training',
      capability: 'Poincare/Lorentz hyperbolic HNSW, GNN candidate reranking, and InfoNCE/triplet losses',
      plainEnglish: 'Standard flat Euclidean/cosine space flattens tree hierarchies—crushing parent categories and leaf nodes together. RuVector offers hyperbolic Poincare/Lorentz HNSW for deep taxonomies, Graph Neural Network (`GNN`) candidate reranking over connected results, and contrastive `InfoNCE`/triplet loss primitives so domain representations separate cleanly.',
      vsStatusQuo: 'Flat cosine search struggles on deep org charts, ontologies, and dependency trees unless given exponentially many dimensions.',
      whatBreaksWithout: 'Hierarchical queries confuse broad parent concepts with specific leaves, or noisy graph neighbors outrank structural matches.',
      intents: [
        'embed deep hierarchies, org charts, or taxonomies in hyperbolic space (Poincare / Lorentz)',
        'rerank top-k vector candidates using Graph Neural Networks (GNN)',
        'train contrastive embeddings with InfoNCE and triplet losses in Rust',
      ],
      whenToUse: 'Use `crates/ruvector-hyperbolic-hnsw` for trees/taxonomies, `crates/ruvector-gnn` / `ruvector-gnn-rerank` for learned graph reranking, and `crates/ruvector-cnn` for contrastive training.',
      concreteSolution: '`crates/ruvector-hyperbolic-hnsw` (`GROUND_TRUTH.md`), `crates/ruvector-gnn` (`README.md`, `GROUND_TRUTH.md`), `crates/ruvector-gnn-rerank` (`GROUND_TRUTH.md`), `docs/gnn/GRAPH_INTEGRATION_SUMMARY.md`, `crates/ruvector-cnn/src/contrastive/mod.rs`.',
      boundaries: 'Per `README.md` Known Boundaries #9: GNN reranking and contrastive losses are explicit integration primitives—not enabled automatically in `VectorDB::search`. `ruvector-hyperbolic-hnsw` is built separately from root workspace.',
      targetPaths: ['crates/ruvector-gnn/README.md', 'crates/ruvector-gnn/GROUND_TRUTH.md', 'crates/ruvector-hyperbolic-hnsw/GROUND_TRUTH.md', 'docs/gnn/GRAPH_INTEGRATION_SUMMARY.md', 'crates/ruvector-cnn/README.md'],
      keyUnits: ['crates/ruvector-gnn', 'crates/ruvector-gnn-rerank', 'crates/ruvector-hyperbolic-hnsw', 'crates/ruvector-cnn'],
      keywords: ['hyperbolic', 'Poincare', 'Lorentz', 'GNN', 'rerank', 'contrastive AI', 'InfoNCE', 'taxonomy'],
    }),
    makeCard({
      id: 'nv-ruvector-018',
      repo: 'ruvector',
      category: 'novice',
      slug: 'neural-attention-kernels-mincut-gated-transformers',
      title: '46 Custom Attention Kernels & Coherence-Gated Early-Exit Compute Savings',
      capability: 'Flash, linear, graph, hyperbolic, and optimal-transport attention plus mincut-gated transformers',
      plainEnglish: 'Full dense quadratic attention wastes memory and cycles when context is sparse or already coherent. `ruvector-attention` bundles 46 SIMD-accelerated attention kernels across 7 mathematical families, and `ruvector-mincut-gated-transformer` skips deep transformer layers early whenever structural coherence indicates the prediction is already settled.',
      vsStatusQuo: 'Uniform full-depth attention pays worst-case quadratic compute even on easy tokens.',
      whatBreaksWithout: 'Long-context inference stalls on latency and memory bandwidth.',
      intents: [
        'use Flash Attention, linear attention, or graph attention kernels in Rust or WASM',
        'cut transformer inference cost with coherence-gated early-exit layer skipping',
        'experiment with Wasserstein optimal-transport or hyperbolic attention',
      ],
      whenToUse: 'Use `crates/ruvector-attention` (`@ruvector/attention`) for specialized attention math and `crates/ruvector-mincut-gated-transformer` for coherence-driven early-exit execution.',
      concreteSolution: '`crates/ruvector-attention` (`README.md`, `GROUND_TRUTH.md`, `src/lib.rs`), `crates/ruvector-mincut-gated-transformer` (`README.md`, `GROUND_TRUTH.md`), `npm/packages/attention/README.md`.',
      boundaries: 'Note `crates/ruvector-attention-cli` is excluded from root workspace builds due to API drift (#859).',
      targetPaths: ['crates/ruvector-attention/README.md', 'crates/ruvector-attention/GROUND_TRUTH.md', 'crates/ruvector-attention/src/lib.rs', 'crates/ruvector-mincut-gated-transformer/README.md', 'crates/ruvector-mincut-gated-transformer/GROUND_TRUTH.md'],
      keyUnits: ['crates/ruvector-attention', 'crates/ruvector-mincut-gated-transformer'],
      keywords: ['Flash Attention', 'linear attention', '46 mechanisms', 'mincut-gated', 'early exit', 'SIMD'],
    }),
    makeCard({
      id: 'nv-ruvector-019',
      repo: 'ruvector',
      category: 'novice',
      slug: 'postgresql-pgvector-dropin-zero-copy-sql',
      title: 'Drop-In PostgreSQL Vector Upgrade (`ruvector-postgres`): 143+ SQL Functions & Local Embeddings',
      capability: 'pgrx PostgreSQL extension replacing pgvector with local models, BM25, Cypher, and zero-copy',
      plainEnglish: 'Keep your system of record inside PostgreSQL while upgrading past plain `pgvector`: get 143+ SQL functions, 6 built-in local fastembed models (generating vectors inside SQL with zero OpenAI calls), hybrid BM25 + vector RRF search, Cypher/SPARQL graphs, Stoer-Wagner index self-healing, and zero-copy memory operations.',
      vsStatusQuo: 'Standard `pgvector` leaves you calling external embedding APIs in app code and syncing separate search/graph engines for hybrid or relationship queries.',
      whatBreaksWithout: 'Embedding sync lags behind Postgres transactions, or joining business filters with external vector IDs creates authorization mismatches.',
      intents: [
        'upgrade pgvector inside PostgreSQL with built-in local embeddings and hybrid BM25 search',
        'run SQL vector similarity, Cypher graph queries, and SPARQL inside one Postgres instance',
        'keep ACID transactions and row-level security together with vector retrieval',
      ],
      whenToUse: 'Use `crates/ruvector-postgres` (`ruvnet/ruvector-postgres` Docker image or `@ruvector/postgres-cli`) whenever PostgreSQL 14–17 is already your primary database.',
      concreteSolution: 'Docker `ruvnet/ruvector-postgres:latest` or `crates/ruvector-postgres` (`pgrx`): 143+ SQL functions, 6 fastembed models, `SparseVec`, zero-copy operators (`docs/postgres/zero-copy/ZERO_COPY_IMPLEMENTATION.md`), parallel queries (`docs/postgres/parallel-query-guide.md`).',
      boundaries: '`crates/ruvector-postgres` uses `pgrx` (`cargo-pgrx`) and is intentionally excluded from root `Cargo.toml` workspace builds.',
      targetPaths: ['crates/ruvector-postgres/README.md', 'crates/ruvector-postgres/GROUND_TRUTH.md', 'docs/postgres/zero-copy/ZERO_COPY_IMPLEMENTATION.md', 'docs/postgres/operator-quick-reference.md', 'docs/postgres/parallel-query-guide.md'],
      keyUnits: ['crates/ruvector-postgres', '@ruvector/postgres-cli'],
      keywords: ['PostgreSQL', 'pgvector', '143 SQL functions', 'zero-copy', 'fastembed', 'pgrx', 'Docker'],
    }),
    makeCard({
      id: 'nv-ruvector-020',
      repo: 'ruvector',
      category: 'novice',
      slug: 'bio-inspired-nervous-system-spiking-anomaly',
      title: 'Event-Driven Spiking Networks & Bio-Inspired Nervous System (`ruvector-nervous-system`)',
      capability: 'Five-layer event-driven spiking neural nets, Hopfield associative memory, HDC, and one-shot BTSP',
      plainEnglish: 'Instead of running heavy dense matrix multiplies constantly on quiet sensor streams, RuVector’s bio-inspired nervous system processes only meaningful changes as sparse spikes—reacting in microseconds, learning patterns in one shot (`BTSP`), and cutting idle power/compute close to zero.',
      vsStatusQuo: 'Polling heavy neural models every frame wastes power and saturates edge CPUs when nothing interesting is happening.',
      whatBreaksWithout: 'Battery-powered or latency-critical robotics/telemetry loops miss microsecond reflex thresholds.',
      intents: [
        'detect streaming telemetry or sensor anomalies in microseconds with sparse spikes',
        'run Hopfield associative memory or Hyperdimensional Computing (HDC) in Rust',
        'learn new patterns from a single shot (`BTSP`) on low-energy edge devices',
      ],
      whenToUse: 'Use `crates/ruvector-nervous-system` and `examples/spiking-network` for real-time telemetry, anomaly reflexes, and neuromorphic edge pipelines.',
      concreteSolution: '`crates/ruvector-nervous-system` (`README.md`, `GROUND_TRUTH.md`, `src/lib.rs`): 5 layers (Event Bus / Sparse Spikes, K-WTA / Dendritic gates, Hopfield + HDC memory, BTSP one-shot + E-prop online learning, Global Workspace coherence).',
      boundaries: 'Specialized Rust crate; benchmark spike rate and Hopfield capacity against your sensor workload.',
      targetPaths: ['crates/ruvector-nervous-system/README.md', 'crates/ruvector-nervous-system/GROUND_TRUTH.md', 'crates/ruvector-nervous-system/src/lib.rs', 'examples/spiking-network/GROUND_TRUTH.md', 'examples/spiking-network/src/lib.rs'],
      keyUnits: ['crates/ruvector-nervous-system', 'examples/spiking-network'],
      keywords: ['nervous system', 'spiking neural network', 'Hopfield', 'HDC', 'BTSP', 'one-shot', 'microseconds'],
    }),
    makeCard({
      id: 'nv-ruvector-021',
      repo: 'ruvector',
      category: 'novice',
      slug: 'ruvllm-local-gguf-metal-cuda-agentic-memory',
      title: 'Run Local GGUF LLMs on Mac Metal, CUDA & WebGPU With Compressed KV Cache (`RuvLLM`)',
      capability: 'Local open-weight GGUF inference with TurboQuant KV cache and speculative decoding',
      plainEnglish: 'Run open-weight GGUF language models directly inside your Rust, Node.js, or WebGPU browser application—with Apple Silicon Metal and NVIDIA CUDA acceleration, 2–4 bit KV-cache compression (`6–8x` memory savings), speculative decoding, and instant SONA LoRA task adapters, paying $0 per token.',
      vsStatusQuo: 'Cloud LLM APIs charge per token and ship sensitive context off-device, while unmanaged local runners chew through RAM on long KV caches.',
      whatBreaksWithout: 'Long local prompts hit VRAM/unified-memory limits quickly or require managing a separate Ollama daemon.',
      intents: [
        'run open-weight GGUF LLMs locally on Mac Apple Silicon Metal, CUDA, or browser WebGPU',
        'shrink LLM KV-cache memory usage cleanly using 2-4 bit quantization',
        'accelerate local token generation with speculative decoding and LoRA adapters',
      ],
      whenToUse: 'Use `crates/ruvllm` (`@ruvector/ruvllm`, `@ruvector/ruvllm-wasm`, `ruvllm-cli`) when you want private, zero-token-cost local LLM inference paired with RuVector.',
      concreteSolution: 'Rust: `cargo add ruvllm` (`CandleBackend`, `mistral-rs` PagedAttention). Node: `npm install @ruvector/ruvllm` / `ruvllm-cli`. Browser: `@ruvector/ruvllm-wasm`. TurboQuant 2–4 bit KV cache + Flash Attention 2 + 5 task LoRA adapters.',
      boundaries: 'Per `README.md` Known Boundaries #2: `ruvllm::context::AgenticMemory` currently runs in-memory without native `VectorDB` save/load consolidation; persist durable records in `VectorDB` or `AgenticDB`.',
      targetPaths: ['crates/ruvllm/README.md', 'crates/ruvllm/GROUND_TRUTH.md', 'npm/packages/ruvllm/README.md', 'crates/ruvllm/src/context/agentic_memory.rs', 'examples/ruvLLM/README.md'],
      keyUnits: ['crates/ruvllm', '@ruvector/ruvllm', '@ruvector/ruvllm-wasm'],
      keywords: ['RuvLLM', 'GGUF', 'Metal', 'CUDA', 'WebGPU', 'KV-cache', 'speculative decoding', 'AgenticMemory'],
    }),
    makeCard({
      id: 'nv-ruvector-022',
      repo: 'ruvector',
      category: 'novice',
      slug: 'conformal-prediction-bounded-recall-memory-compaction',
      title: 'Mathematical Confidence Sets (Conformal Prediction) & Automatic Memory Compaction',
      capability: 'Uncertainty-calibrated abstention, LRU/LFU/coherence eviction, and bounded recall budgets',
      plainEnglish: 'Plain top-k vector search always returns `k` items even when none of them actually match—tricking downstream agents into bad guesses. RuVector pairs Conformal Prediction calibrated confidence sets (knowing mathematically when to abstain) with LRU/LFU/coherence compaction (`ruvector-agent-memory`) and strictly latency/budget-capped recall (`ruvector-recall-bounded`).',
      vsStatusQuo: 'Arbitrary cosine thresholds break across domains, and unbounded agent memory grows endlessly until OOM.',
      whatBreaksWithout: 'Agents act confidently on garbage bottom-of-barrel matches, or long-running agents leak RAM indefinitely.',
      intents: [
        'get calibrated mathematical confidence guarantees or abstain when AI matches are weak',
        'evict stale or redundant memories automatically under strict capacity caps (LRU/LFU/coherence)',
        'bound retrieval latency and memory footprints deterministically',
      ],
      whenToUse: 'Use Conformal Prediction (`docs/guides/ADVANCED_FEATURES.md`) when false positives are expensive, and `crates/ruvector-agent-memory` / `crates/ruvector-recall-bounded` for bounded footprints.',
      concreteSolution: '`crates/ruvector-agent-memory` (`GROUND_TRUTH.md`, `src/lib.rs`, `ADR-252-agent-memory-compaction.md`), `crates/ruvector-recall-bounded` (`README.md`, `GROUND_TRUTH.md`), `crates/ruvector-coherence` (`GROUND_TRUTH.md`), `docs/guides/ADVANCED_FEATURES.md`.',
      boundaries: 'Per `README.md` Known Boundaries #6: agent-memory compaction is NOT automatically wired into default core/MCP/RVF persistence paths yet—call its crate primitives explicitly.',
      targetPaths: ['crates/ruvector-agent-memory/GROUND_TRUTH.md', 'crates/ruvector-agent-memory/src/lib.rs', 'crates/ruvector-recall-bounded/README.md', 'crates/ruvector-recall-bounded/GROUND_TRUTH.md', 'docs/guides/ADVANCED_FEATURES.md'],
      keyUnits: ['crates/ruvector-agent-memory', 'crates/ruvector-recall-bounded', 'crates/ruvector-coherence'],
      keywords: ['conformal prediction', 'uncertainty', 'memory compaction', 'LRU', 'LFU', 'bounded recall', 'abstention'],
    }),
    makeCard({
      id: 'nv-ruvector-023',
      repo: 'ruvector',
      category: 'novice',
      slug: 'python-sdk-collections-portfolio-bindings',
      title: 'Using RuVector From Python & NumPy (`ruvector-py` & Companion Portfolio)',
      capability: 'PyO3 Python bindings for VectorDB collections, graphs, attention, SONA, and RVF',
      plainEnglish: 'Bring Rust-speed vector search, local `.save()`/`.load()` persistence, metadata filtering, property graphs, and attention ranking directly into Python and NumPy workflows—without deploying a separate server or fighting C++ dependency hell.',
      vsStatusQuo: 'Pure-Python loops bottleneck on similarity math, while server-based vector clients add infrastructure to notebook and ML pipelines.',
      whatBreaksWithout: 'Python scripts need a clean local persistence layer over NumPy arrays without spinning up containers.',
      intents: [
        'use RuVector local vector collections directly from Python and NumPy',
        'save and reload local vector stores in Python without an external database server',
        'access RuVector graph, attention, SONA, or RVF modules from Python',
      ],
      whenToUse: 'Use `crates/ruvector-py` (`docs/python/README.md`) for core Python `Collection` workflows, and inspect `python/portfolio/README.md` for companion bindings.',
      concreteSolution: 'Source install in `crates/ruvector-py` via `maturin develop --release`; Python API exposes `Collection.create(dim)`, `insert(vector, metadata)`, `search(vector, k)`, `save(path)`, `load(path)`. Companion portfolio documented in `python/portfolio/README.md`.',
      boundaries: 'Per `README.md` Track 3 & `python/portfolio/README.md`: the base `ruvector` Python path documents a source build (`maturin`) and companion `0.2.0` portfolio wheels are release candidates until published artifacts are verified.',
      targetPaths: ['docs/python/README.md', 'crates/ruvector-py/README.md', 'crates/ruvector-py/GROUND_TRUTH.md', 'python/portfolio/README.md', 'README.md'],
      keyUnits: ['crates/ruvector-py', 'python/portfolio'],
      keywords: ['Python', 'maturin', 'NumPy', 'Collection', 'ruvector-py', 'python portfolio', 'PyPI'],
    }),
    makeCard({
      id: 'nv-ruvector-034',
      repo: 'ruvector',
      category: 'novice',
      slug: 'signed-retrieval-receipts-audit-provenance',
      title: 'Signed Retrieval Receipts & Recall Provenance: Prove Which Sources Backed Every RAG Result',
      capability: 'Cryptographically anchored retrieval receipts, Merkle audit logs, and proof-carrying RAG verification',
      plainEnglish: 'When an agent acts on retrieved documents, teams need proof of *which* exact indexed records backed an answer—not trust on faith. `ruvector-retrieval-receipt` (`ADR-304`, `ADR-340`), `ruvector-proof-gate`, and `ruvector-verified` anchor and sign top-k retrieval receipts against Merkle write state so every search result can prove its exact source provenance.',
      vsStatusQuo: 'Plain vector stores log query latency at best, with zero verifiable proof tying an LLM prompt back to exact stored record digests.',
      whatBreaksWithout: 'Regulated or high-stakes AI workflows cannot audit which source chunk influenced a decision or prove nothing was modified.',
      intents: [
        'prove cryptographically which indexed records backed a vector search or RAG response',
        'audit recall provenance with signed batched retrieval receipts and Merkle write logs',
        'verify vector pipeline state digests against ingestion witnesses cleanly',
      ],
      whenToUse: 'Use `crates/ruvector-retrieval-receipt` (`ADR-304`, `ADR-340`), `crates/ruvector-proof-gate`, and `crates/ruvector-verified` whenever RAG retrieval needs verifiable cryptographic auditability.',
      concreteSolution: '`crates/ruvector-retrieval-receipt/README.md`, `crates/ruvector-retrieval-receipt/GROUND_TRUTH.md`, `crates/ruvector-proof-gate/GROUND_TRUTH.md`, `crates/ruvector-verified/GROUND_TRUTH.md`, `docs/adr/ADR-304-retrieval-receipts.md`, `docs/adr/ADR-340-signed-retrieval-receipt-anchoring.md`, `docs/research/nightly/2026-08-13-retrieval-receipts/README.md`, `crates/ruvector-retrieval-receipt/src/lib.rs`.',
      boundaries: 'Receipts prove retrieval provenance against indexed store state; inspect signature verification hooks explicitly (`README.md` Security #3).',
      targetPaths: ['crates/ruvector-retrieval-receipt/GROUND_TRUTH.md', 'crates/ruvector-retrieval-receipt/README.md', 'crates/ruvector-proof-gate/GROUND_TRUTH.md', 'crates/ruvector-verified/GROUND_TRUTH.md', 'docs/research/nightly/2026-08-13-retrieval-receipts/README.md', 'docs/adr/ADR-304-retrieval-receipts.md', 'docs/adr/ADR-340-signed-retrieval-receipt-anchoring.md', 'crates/ruvector-retrieval-receipt/src/lib.rs'],
      keyUnits: ['crates/ruvector-retrieval-receipt', 'crates/ruvector-proof-gate', 'crates/ruvector-verified', 'ADR-304-retrieval-receipts.md'],
      keywords: ['retrieval receipt', 'signed receipt', 'recall provenance', 'state anchor', 'proof-gate', 'Merkle', 'audit trail', 'ADR-304'],
    }),
    makeCard({
      id: 'nv-ruvector-035',
      repo: 'ruvector',
      category: 'novice',
      slug: 'distributed-vector-cluster-raft-replication-sharding',
      title: 'Scale Beyond One Machine: Sharded Vector Clusters, Raft Consensus & Multi-Node Replication',
      capability: 'Distributed vector sharding, Raft metadata consensus, and replica synchronization primitives',
      plainEnglish: 'When a single machine is not enough for availability or throughput, RuVector includes distributed clustering (`ruvector-cluster`), Raft consensus (`ruvector-raft`), and replica synchronization (`ruvector-replication`) crates alongside `ruvector-server`—with honest documentation showing what is single-process library code vs multi-node cluster orchestration.',
      vsStatusQuo: 'Embedded single-file stores stay bounded to one node unless paired with sharding and consensus primitives.',
      whatBreaksWithout: 'Teams hit availability bottlenecks or assume automatic replication exists in core `VectorDB` without wiring cluster crates.',
      intents: [
        'shard and replicate RuVector indexes across multiple server nodes',
        'use Raft consensus and replication primitives for high availability',
        'understand which distributed clustering features are standalone crates vs automatic in VectorDB',
      ],
      whenToUse: 'Use `crates/ruvector-cluster`, `crates/ruvector-raft`, `crates/ruvector-replication`, and `crates/ruvector-server` when architecting multi-node vector deployments.',
      concreteSolution: '`crates/ruvector-cluster/README.md`, `crates/ruvector-cluster/GROUND_TRUTH.md`, `crates/ruvector-raft/GROUND_TRUTH.md`, `crates/ruvector-replication/GROUND_TRUTH.md`, `crates/ruvector-server/README.md`, `docs/cloud-architecture/DEPLOYMENT_GUIDE.md`.',
      boundaries: 'Per `README.md` Known Boundaries: Raft/replication/cluster are standalone integration crates, not active automatically inside single-node `VectorDB`.',
      targetPaths: ['crates/ruvector-cluster/README.md', 'crates/ruvector-cluster/GROUND_TRUTH.md', 'crates/ruvector-raft/GROUND_TRUTH.md', 'crates/ruvector-replication/GROUND_TRUTH.md', 'crates/ruvector-server/README.md', 'docs/cloud-architecture/DEPLOYMENT_GUIDE.md'],
      keyUnits: ['crates/ruvector-cluster', 'crates/ruvector-raft', 'crates/ruvector-replication', 'crates/ruvector-server'],
      keywords: ['cluster', 'sharding', 'Raft', 'replication', 'distributed', 'multi-node', 'high availability'],
    }),
    makeCard({
      id: 'nv-ruvector-036',
      repo: 'ruvector',
      category: 'novice',
      slug: 'dynamic-mincut-structural-integrity-coherence-gate',
      title: 'Dynamic Global Minimum Cut (`ruvector-mincut`): Live Graph Fractures, Witness Trees & Coherence Gates',
      capability: 'Maintains exact global minimum cuts across edge insertions/deletions and drives structural Permit/Defer/Deny coherence gating',
      plainEnglish: 'Dynamic mincut continuously calculates the cheapest set of connections whose removal would split an active, changing graph into disconnected halves—updating via `DynamicMinCut` and sparse Stoer-Wagner cuts as edges are added or deleted. It matters because weak structural cuts expose single points of failure before outages, reveal communication bottlenecks across multi-agent swarms, guide safe neural-network pruning, and power RuVector’s Anytime-Valid Coherence Gate (`Permit` / `Defer` / `Deny`) so autonomous agents pause whenever knowledge graphs split or turn unstable.',
      vsStatusQuo: 'Recomputing full static graph cuts from scratch after every mutation stalls live telemetry, and plain vector similarity cannot tell whether an agent’s dependency graph is fracturing into contradictory islands.',
      whatBreaksWithout: 'Network single-points-of-failure go undetected until cascading outages occur, multi-agent graphs bottle-neck unnoticed, and autonomous pipelines keep executing despite incoherent structural splits.',
      intents: [
        'understand how dynamic global minimum cut monitors changing graphs in real time',
        'detect structural bottlenecks, graph fractures, and single points of failure automatically',
        'use WitnessTree partition certificates and anytime-valid coherence gating before AI actions',
        'integrate exact DynamicMinCut over Rust or WebAssembly as edges insert and delete',
      ],
      whenToUse: 'Use `crates/ruvector-mincut` (`MinCutBuilder::new().exact()`, `insert_edge`, `delete_edge`, `min_cut_value`, `partition`) or `npm/packages/mincut-wasm` whenever structural connectivity, bottleneck detection, or coherence gating depends on live graph topology.',
      concreteSolution: 'Rust: `crates/ruvector-mincut` (`README.md`, `src/lib.rs`, `docs/ARCHITECTURE.md`, `docs/ALGORITHMS.md`, `docs/witness-trees.md`). Coherence gating: `crates/ruvector-mincut/docs/adr/ADR-001-anytime-valid-coherence-gate.md` + `crates/ruvector-mincut-gated-transformer`.',
      boundaries: 'Per `crates/ruvector-mincut/README.md`: `DynamicMinCut` falls back to exact polynomial Stoer-Wagner recomputation on structural shifts; it has not proven the arXiv:2512.13105 subpolynomial bound, and `MinCutBuilder::approximate()` keeps the exact solver.',
      targetPaths: [
        'crates/ruvector-mincut/README.md',
        'crates/ruvector-mincut/src/lib.rs',
        'crates/ruvector-mincut/Cargo.toml',
        'crates/ruvector-mincut/docs/ARCHITECTURE.md',
        'crates/ruvector-mincut/docs/ALGORITHMS.md',
        'crates/ruvector-mincut/docs/guide/02-core-concepts.md',
        'crates/ruvector-mincut/docs/witness-trees.md',
        'crates/ruvector-mincut/docs/adr/ADR-001-anytime-valid-coherence-gate.md',
      ],
      keyUnits: ['crates/ruvector-mincut', 'DynamicMinCut', 'WitnessTree', 'MinCutBuilder'],
      keywords: ['dynamic mincut', 'minimum cut', 'min-cut', 'DynamicMinCut', 'Stoer-Wagner', 'WitnessTree', 'coherence gate', 'graph partition', 'bottleneck'],
    }),
    makeCard({
      id: 'nv-ruvector-037',
      repo: 'ruvector',
      category: 'novice',
      slug: 'ewc-plus-plus-catastrophic-forgetting-protection',
      title: 'Elastic Weight Consolidation (`EWC++`) Inside `SONA`: Prevent Catastrophic Forgetting During Online Learning',
      capability: 'Fisher-information parameter locking so live LoRA routing updates never wipe prior skills',
      plainEnglish: 'When an adaptive AI system updates weights on new user feedback in production, ordinary gradient updates slowly overwrite earlier skills—a failure called catastrophic forgetting. `EWC++` inside `SONA` estimates which adapter parameters were crucial for past successes (via online Fisher information diagnostics) and penalizes drifting away from them while learning new tasks continuously.',
      vsStatusQuo: 'Naive online fine-tuning fixes today’s failure case at the cost of quietly breaking last month’s workflows.',
      whatBreaksWithout: 'Continuous routing and ranking adapters oscillate and forget older domains whenever workloads shift.',
      intents: [
        'protect existing agent skills while learning from new feedback online',
        'understand Fisher-information regularization in EWC++',
        'combine instant MicroLoRA updates with continual-learning consolidation',
      ],
      whenToUse: 'Enable `EWC++` inside `crates/sona` (`@ruvector/sona`) whenever an agent learns across sequential domains over weeks or months.',
      concreteSolution: '`crates/sona/src/ewc.rs`, `crates/sona/src/lora.rs`, `crates/sona/src/engine.rs`, `crates/sona/README.md`.',
      boundaries: 'Continual learning only runs when explicit feedback outcomes are recorded and consolidated; read queries never alter weights.',
      targetPaths: ['crates/sona/src/ewc.rs', 'crates/sona/README.md', 'crates/sona/GROUND_TRUTH.md', 'crates/sona/src/lora.rs', 'crates/sona/src/lib.rs'],
      keyUnits: ['crates/sona/src/ewc.rs', '@ruvector/sona'],
      keywords: ['EWC++', 'elastic weight consolidation', 'catastrophic forgetting', 'Fisher information', 'SONA', 'MicroLoRA', 'continual learning'],
    }),
    makeCard({
      id: 'nv-ruvector-038',
      repo: 'ruvector',
      category: 'novice',
      slug: 'witness-chain-cryptographic-provenance-audit',
      title: 'Cryptographic Witness Chains (`WITNESS_SEG`): Hash-Linked Tamper-Evident Audit Trails for AI Memory',
      capability: 'Append-only SHAKE-256 hash-chained witness records embedded inside RVF binary stores and AgenticDB logs',
      plainEnglish: 'A witness chain is a tamper-evident linked receipt ledger baked right inside `.rvf` files (`WITNESS_SEG`) and `AgenticDB` (`WitnessLog`): each memory ingest, query provenance entry, or state transformation hashes the previous digest into the next record using SHAKE-256, making silent retroactive edits immediately detectable.',
      vsStatusQuo: 'Mutable SQL rows and plain JSON logs let bugs or adversaries alter historical AI memory with zero cryptographic proof.',
      whatBreaksWithout: 'Regulated systems and autonomous agents cannot prove which stored facts existed before a decision or detect silent corruption.',
      intents: [
        'verify stored vectors and retrieval records with tamper-evident hash chains',
        'understand how WITNESS_SEG and WitnessLog prevent silent memory modification',
        'pair SHAKE-256 witness chains with post-quantum signatures and retrieval receipts',
      ],
      whenToUse: 'Use `crates/rvf/rvf-crypto` (`WITNESS_SEG`) and `crates/ruvector-core/src/agenticdb.rs` (`WitnessLog`) whenever AI memory requires verifiable integrity.',
      concreteSolution: '`crates/rvf/rvf-crypto/src/lib.rs` (`create_witness_chain`, `verify_witness_chain`), `crates/rvf/rvf-crypto/GROUND_TRUTH.md`, `crates/ruvector-core/src/agenticdb.rs` (`WitnessLog`), `crates/ruvector-retrieval-receipt/src/lib.rs`.',
      boundaries: 'Witness chains prove tamper-evidence and sequence integrity; they do not encrypt stored plaintext on their own (`README.md` Security #3).',
      targetPaths: ['crates/rvf/rvf-crypto/GROUND_TRUTH.md', 'crates/rvf/rvf-crypto/README.md', 'crates/rvf/rvf-crypto/src/lib.rs', 'crates/ruvector-core/src/agenticdb.rs', 'crates/ruvector-retrieval-receipt/GROUND_TRUTH.md'],
      keyUnits: ['crates/rvf/rvf-crypto', 'WITNESS_SEG', 'WitnessLog'],
      keywords: ['witness chain', 'WITNESS_SEG', 'WitnessLog', 'SHAKE-256', 'tamper-evident', 'provenance', 'cryptographic audit'],
    }),
    makeCard({
      id: 'nv-ruvector-039',
      repo: 'ruvector',
      category: 'novice',
      slug: 'hnsw-hierarchical-navigable-small-world-core-indexing',
      title: 'Core HNSW Indexing (`ruvector-core`): Sub-Millisecond Multi-Layer Nearest-Neighbor Vector Search',
      capability: 'Hierarchical Navigable Small World graph indexing with SimSIMD acceleration in local Rust/RVF stores',
      plainEnglish: 'Comparing every new query embedding against millions of stored vectors one by one gets linearly slower as data grows. HNSW (`Hierarchical Navigable Small World`) builds a multi-layer shortcut graph where top layers make giant hops across coarse clusters and lower layers zoom in to the exact nearest neighbors in sub-millisecond time—powering default vector search inside `crates/ruvector-core` and `.rvf` containers.',
      vsStatusQuo: 'Brute-force flat scans burn CPU across 100% of vectors on every query, while centralized cloud indexes add network round-trips.',
      whatBreaksWithout: 'Interactive semantic retrieval slows down dramatically past a few hundred thousand embeddings or forces remote database infrastructure.',
      intents: [
        'understand how HNSW graph indexing accelerates vector similarity search',
        'locate the core HNSW index implementation and SimSIMD distance kernels in RuVector',
        'configure ef_construction, M, and cosine/inner-product metrics in VectorDB',
      ],
      whenToUse: 'Default index engine in `crates/ruvector-core` (`src/index/hnsw.rs`) and `@ruvector/rvf`; pair with `crates/ruvector-hnsw-repair` on heavy-deletion workloads.',
      concreteSolution: '`crates/ruvector-core/src/index/hnsw.rs` (`HnswIndex`), `crates/ruvector-core/README.md`, `crates/ruvector-core/GROUND_TRUTH.md`, `crates/ruvector-core/Cargo.toml`, `crates/ruvector-core/benches/hnsw_search.rs`.',
      boundaries: 'For selective metadata filters (<5% selectivity), pair HNSW with ACORN (`crates/ruvector-acorn`); datasets exceeding RAM use DiskANN (`crates/ruvector-diskann`).',
      targetPaths: ['crates/ruvector-core/src/index/hnsw.rs', 'crates/ruvector-core/README.md', 'crates/ruvector-core/GROUND_TRUTH.md', 'crates/ruvector-core/Cargo.toml', 'crates/ruvector-core/benches/hnsw_search.rs'],
      keyUnits: ['crates/ruvector-core', 'HnswIndex', 'src/index/hnsw.rs'],
      keywords: ['HNSW', 'Hierarchical Navigable Small World', 'approximate nearest neighbor', 'SimSIMD', 'vector index', 'ef_construction'],
    }),
  ];

  const rufloCards = [
    makeCard({
      id: 'nv-ruflo-001',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'why-ruflo-vs-claude-code-codex-native-subagents-hooks',
      title: 'Why Add Ruflo When Claude Code, Codex, or Antigravity Already Has Subagents & Hooks?',
      capability: 'Persistent cross-session memory, collision-free claims/worktrees, cost routing, and safety gates on top of native coding agents',
      plainEnglish: 'Be honest first: if you only need a quick two-line edit or one isolated helper with nothing to install, built-in Claude Code or Codex subagents are simpler and already enough. Ruflo earns its keep when projects span multiple sessions, multiple concurrent agents, strict cost/quality rules, or compliance gates—adding shared cross-session AgentDB HNSW memory, atomic issue claims + git worktree isolation, 3-tier model cost routing + $0 AST codemods, AIDefence injection/PII gates, MetaHarness readiness audits, and cross-machine federation.',
      vsStatusQuo: 'Native coding-agent sessions start cold with no cross-session semantic memory, let parallel agents clobber the same files without claims, and lack automated 3-tier cost routing or PII/injection write gates.',
      whatBreaksWithout: 'Agents waste tokens re-exploring your repo every morning, overwrite concurrent edits in shared trees, and have no verifiable ledger of what worked or failed.',
      intents: [
        'why bother installing Ruflo if Claude Code or Codex already has subagents and hooks',
        'what concrete capabilities does Ruflo add that native coding assistants lack',
        'is Ruflo just redundant wrapper bloat or does it solve real engineering problems',
        'when are built-in subagents enough vs when does Ruflo actually pay off',
      ],
      whenToUse: 'Keep native subagents for tiny isolated one-offs; add Ruflo (starting zero-files with `ruflo-core@ruflo` or full `npx ruflo init`) when work spans sessions, parallel agents, strict guardrails, or cost control.',
      concreteSolution: 'Zero-workspace-files trial: `/plugin marketplace add ruvnet/ruflo` -> `/plugin install ruflo-core@ruflo`. Full setup: `npx ruflo@latest init` (or `--codex` / `--grok`). Backed by `docs/compare.md`, `v3/@claude-flow/cli`, `v3/@claude-flow/hooks`, and `v3/@claude-flow/memory`.',
      boundaries: 'Ruflo is an orchestration harness, not replacement LLM weights; spawning extra parallel agents blindly without scoped tasks increases token spend (`docs/ruflo-explained.md` §12).',
      targetPaths: ['docs/compare.md', 'docs/ruflo-explained.md', 'docs/STATUS.md', 'v3/@claude-flow/cli/GROUND_TRUTH.md', 'v3/@claude-flow/memory/GROUND_TRUTH.md', 'README.md'],
      keyUnits: ['@claude-flow/cli', '@claude-flow/hooks', 'ruflo-core'],
      keywords: ['Claude Code subagents', 'hooks', 'why Ruflo', 'AgentDB', 'swarms', 'compare', 'value', 'not bloat'],
    }),
    makeCard({
      id: 'nv-ruflo-002',
      repo: 'ruflo',
      category: 'comparison',
      slug: 'ruflo-vs-crewai-langgraph-autogen-comparison',
      title: 'Ruflo vs CrewAI, LangGraph & AutoGen: Harness Inside Your Editor vs Python App Frameworks',
      capability: 'Side-by-side comparison of TypeScript/MCP coding harness vs Python agent SDKs',
      plainEnglish: 'CrewAI, LangGraph, and AutoGen solve a different problem: they are Python libraries for building a brand-new standalone backend application where your Python code calls LLM APIs. Ruflo is a TypeScript/Node.js MCP harness (`npx ruflo init` / `mcp start`) that plugs straight into Claude Code, OpenAI Codex, Grok, and Claude Desktop—giving your coding assistant shared HNSW memory, swarms, hooks, and safety gates without writing an agent runtime.',
      vsStatusQuo: 'Forcing software teams to build a custom Python LangGraph/CrewAI service just to coordinate coding agents inside their repo wastes weeks and leaves their editor tools disconnected.',
      whatBreaksWithout: 'Teams confuse an IDE/CLI coding harness with a Python app SDK, or pay ~35s cold startups instead of `@claude-flow/cli-core`’s ~1.5s fast boot.',
      intents: [
        'how does Ruflo differ from CrewAI, LangGraph, or AutoGen',
        'when should I choose Ruflo instead of Python frameworks like LangGraph or CrewAI',
        'Ruflo cold-start speed and memory efficiency compared to LangGraph and CrewAI',
        'agent coding harness inside Claude Code vs standalone Python agent framework',
      ],
      whenToUse: 'Choose Ruflo when working inside Claude Code or Codex on real repos; choose LangGraph/CrewAI when authoring custom Python server applications (note AutoGen is archived by Microsoft in favor of Microsoft Agent Framework).',
      concreteSolution: 'Matrix in `docs/compare.md`. Lightweight core: `v3/@claude-flow/cli-core` (`~1.5s` vs `~35s`, `22.9x` cold-cache speedup). SOTA comparator metrics in `README.md` (`1.3x–1953x` startup/turn/RSS across darwin-arm64 and linux-x64).',
      boundaries: 'Per `docs/IMPROVEMENT-ROADMAP.md` Item 3 (#2125): SOTA M5 real-model evaluation requires a live/replay API harness—published structural benchmarks test plumbing, latency, and RSS.',
      targetPaths: ['docs/compare.md', 'v3/@claude-flow/cli-core/GROUND_TRUTH.md', 'v3/@claude-flow/swarm/GROUND_TRUTH.md', 'v3/@claude-flow/memory/GROUND_TRUTH.md', 'docs/STATUS.md', 'README.md'],
      keyUnits: ['docs/compare.md', '@claude-flow/cli-core'],
      keywords: ['CrewAI', 'LangGraph', 'AutoGen', 'comparison', 'benchmark', 'cli-core', 'MCP server', 'harness'],
    }),
    makeCard({
      id: 'nv-ruflo-003',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'roi-cost-savings-model-routing-token-optimization',
      title: 'Does Ruflo Actually Save Money or Burn More Tokens? (3-Tier Routing, $0 Codemods & Budget Stops)',
      capability: 'Real cost reduction via $0 AST transforms, Thompson-sampling tier routing, TokenOptimizer, and hard budget guards',
      plainEnglish: 'Skeptical truth: spawning 5 Opus agents blindly WILL cost *more* money, not less (`docs/ruflo-explained.md` §12). Ruflo pays for itself through four concrete mechanisms: (1) skipping repeated codebase re-reads via persistent HNSW memory + `TokenOptimizer`, (2) executing simple edits at `$0` in ~1 ms via deterministic AST codemods (`hooks_codemod`), (3) routing easy tasks to cheaper models via Thompson sampling (`Beta(α,β)`), and (4) enforcing hard spend caps + MAD burn-loop alerts (`ruflo-cost-tracker`).',
      vsStatusQuo: 'Default single-session coding runs frontier models at max cost even for trivial `var`-to-`const` refactors, repeats the same file reads every morning, and has no circuit breaker for runaway loops.',
      whatBreaksWithout: 'Agent loops silently burn hundreds of dollars overnight, or simple mechanical fixes consume frontier-tier latency and tokens.',
      intents: [
        'how does Ruflo save money on Claude or OpenAI bills instead of multiplying token spend',
        'does multi-agent orchestration actually pay for itself on real coding work',
        'route easy tasks to cheap models or zero-cost AST transforms automatically',
        'track token spend, compare counterfactual baselines, and stop runaway burn loops',
      ],
      whenToUse: 'Use 3-tier routing (`model-router.ts`, `enhanced-model-router.ts`, `hooks_route` / `hooks_codemod`), `TokenOptimizer` (`@claude-flow/integration`), and `plugins/ruflo-cost-tracker` + `ADR-508` cost ladders whenever controlling API cost-per-accepted-result.',
      concreteSolution: 'Tier 1 `$0` ~1ms AST codemods (`hooks_codemod`); Tier 2 Haiku (~500ms); Tier 3 Sonnet/Opus (>30% complexity). Shipped `v3/@claude-flow/cli/src/ruvector/model-router.ts` uses lexical complexity + Thompson-sampling Beta-Bernoulli bandit (`ADR-026` note #2329, `ADR-149`). `plugins/ruflo-cost-tracker` (`cost counterfactual`, MAD `cost anomaly`, 10x `cost burn`, `50/75/90/100%` `ADR-508` budget stops) + `v3/@claude-flow/cli/src/services/global-ai-budget.ts`.',
      boundaries: 'Parallel agents trade slightly higher token usage for faster wall-clock completion; measure **cost per accepted result** (`docs/ruflo-explained.md` §12, `docs/compare.md`).',
      targetPaths: ['v3/@claude-flow/cli/src/ruvector/model-router.ts', 'v3/@claude-flow/cli/src/ruvector/enhanced-model-router.ts', 'v3/implementation/adrs/ADR-026-agent-booster-model-routing.md', 'plugins/ruflo-cost-tracker/README.md', 'v3/@claude-flow/integration/src/token-optimizer.ts', 'v3/docs/adr/ADR-508-cost-ladder-gateway-budgets.md', 'v3/docs/adr/ADR-149-per-model-cost-optimal-routing.md', 'docs/compare.md'],
      keyUnits: ['model-router.ts', 'enhanced-model-router.ts', 'plugins/ruflo-cost-tracker', 'ADR-508-cost-ladder-gateway-budgets.md'],
      keywords: ['cost savings', 'ROI', '3-tier routing', 'Thompson sampling', 'hooks_codemod', 'cost-tracker', 'budget', 'TokenOptimizer'],
    }),
    makeCard({
      id: 'nv-ruflo-004',
      repo: 'ruflo',
      category: 'novice',
      slug: 'ruflo-overview-getting-started-top-10-capabilities',
      title: 'What Is Ruflo? Plain-English Workshop Guide, Install Paths & Top Capabilities',
      capability: 'Beginner orientation, plugin-only vs full CLI install, and ecosystem map',
      plainEnglish: 'Think of Ruflo as an organized workshop wrapped around Claude Code or Codex. Your AI model still does the thinking; Ruflo supplies the project notebook (persistent HNSW memory), specialized workbenches (roles & worktree isolation), safety guards (AIDefence & budget caps), and quality checklists (SPARC, test gaps, MetaHarness) so multi-step engineering does not drift or lose context.',
      vsStatusQuo: 'Raw chat windows treat every conversation like a disposable scratchpad with no persistent memory, team handoffs, or verification harness.',
      whatBreaksWithout: 'Newcomers install everything blindly or confuse skills, MCP servers, and CLI hooks (`docs/ruflo-explained.md` §2).',
      intents: [
        'what is Ruflo in plain English and how do I try it safely on a project',
        'top capabilities of Ruflo and where to start as a beginner',
        'difference between zero-file Claude Code plugins and full npx ruflo init',
        'step-by-step first task to test Ruflo without modifying important files',
      ],
      whenToUse: 'Start with a read-only project review or `/plugin install ruflo-core@ruflo` (zero workspace files), then run `npx ruflo@latest init` (or `init wizard`) when you want full hooks and memory.',
      concreteSolution: 'Path A (Zero workspace files): `/plugin marketplace add ruvnet/ruflo` + `/plugin install ruflo-core@ruflo`. Path B (Full): `npx ruflo@latest init` (adds `.claude/`, `.claude-flow/`, `CLAUDE.md`, MCP server, hooks). Architecture & counts: `docs/STATUS.md`, `v3/GROUND_TRUTH.md`, `docs/ruflo-explained.md`.',
      boundaries: 'Do not install all 33+ plugins blindly—start with `ruflo-core` and add only the capability you can name (`docs/ruflo-explained.md`).',
      targetPaths: ['README.md', 'docs/ruflo-explained.md', 'docs/STATUS.md', 'v3/GROUND_TRUTH.md', 'docs/USERGUIDE.md', 'CLAUDE.md'],
      keyUnits: ['ruflo-core', 'v3', 'docs/ruflo-explained.md'],
      keywords: ['getting started', 'top 10', 'ruflo init', 'ruflo-core', 'plugin marketplace', 'workshop', 'quickstart'],
    }),
    makeCard({
      id: 'nv-ruflo-005',
      repo: 'ruflo',
      category: 'novice',
      slug: 'coordinate-parallel-agents-prevent-conflicts-drift',
      title: 'Run Parallel Coding Agents Without File Overwrites, Duplicate Work, or Goal Drift',
      capability: 'Git worktree isolation, atomic issue claims, workspace leases, and hierarchical anti-drift coordination',
      plainEnglish: 'Letting multiple AI coding agents edit the same directory concurrently causes silent file overwrites and wasted duplicate effort. Ruflo prevents collisions by giving writers isolated git worktrees + scoped workspace leases, letting agents claim/hand off/steal discrete issues atomically (`@claude-flow/claims`), and using a hierarchical Queen coordinator to verify edits against specs.',
      vsStatusQuo: 'Ad-hoc background subagents run blind in one checkout, race on shared files, and quietly drift away from the acceptance criteria.',
      whatBreaksWithout: 'Agents overwrite each other’s patches, break shared lockfiles, or two agents fix the same bug twice.',
      intents: [
        'run multiple AI coding agents in parallel without them overwriting each other’s files',
        'prevent multi-agent goal drift so swarms stay aligned with specs',
        'claim, hand off, or rebalance tasks atomically across parallel agents',
        'isolate concurrent writers cleanly using git worktrees and leases',
      ],
      whenToUse: 'Use for 3+ file features, parallel module work, or independent research+build+test lanes; skip swarms for tiny 1-2 line edits.',
      concreteSolution: '`v3/@claude-flow/claims` (`GROUND_TRUTH.md`, 17 MCP tools for atomic claim/handoff/steal), `v3/@claude-flow/swarm` (`GROUND_TRUTH.md`, hierarchical/mesh/ring/adaptive topologies), `v3/@claude-flow/cli/src/services/workspace-lease.ts`, `plugins/ruflo-swarm/README.md`, and Mission Control `/ruflo`.',
      boundaries: 'Never allow two writing agents in the same worktree; only a designated integration agent edits shared manifests or lockfiles (`CLAUDE.md`).',
      targetPaths: ['v3/@claude-flow/claims/GROUND_TRUTH.md', 'v3/@claude-flow/swarm/GROUND_TRUTH.md', 'v3/@claude-flow/cli/src/services/workspace-lease.ts', 'v3/@claude-flow/claims/README.md', 'plugins/ruflo-swarm/README.md'],
      keyUnits: ['@claude-flow/claims', '@claude-flow/swarm', 'workspace-lease.ts'],
      keywords: ['swarm', 'worktree isolation', 'claims', 'anti-drift', 'workspace lease', 'parallel agents', 'collision'],
    }),
    makeCard({
      id: 'nv-ruflo-006',
      repo: 'ruflo',
      category: 'novice',
      slug: 'persistent-project-memory-across-sessions',
      title: 'Persistent Project Memory Across Sessions (AgentDB HNSW, `sql.js` Fallback & Encryption at Rest)',
      capability: 'Durable `.swarm/memory.db` semantic recall, consolidation, cross-Node compatibility, and AES-256-GCM encryption',
      plainEnglish: 'Stop re-explaining your repo’s architecture, database schema, and yesterday’s bug fixes every time you open a fresh session. Ruflo stores decisions, episodes, and patterns in a local `.swarm/memory.db` searchable by meaning (`HNSW` + `FTS5` hybrid fallback), works cleanly across Node 20–26 via automatic `sql.js` fallback, and supports AES-256-GCM encryption at rest.',
      vsStatusQuo: 'Chat context evaporates when a session closes, and naive C++ SQLite addons crash on newer Node versions.',
      whatBreaksWithout: 'Developers pay repeated exploration tokens every session, or native `better-sqlite3` compile failures block team adoption.',
      intents: [
        'remember codebase architecture and past bug root causes across separate chat sessions',
        'search stored project knowledge by meaning instead of exact grep',
        'avoid better-sqlite3 native build crashes on newer Node.js versions',
        'encrypt stored project memory and session logs on disk',
      ],
      whenToUse: 'Use `@claude-flow/memory` (`ruflo memory store/search`) + `.claude/helpers/auto-memory-hook.mjs` in any multi-session repository; set `CLAUDE_FLOW_ENCRYPT_AT_REST=1` when memory stores need AES-256-GCM encryption.',
      concreteSolution: '`v3/@claude-flow/memory` (`GROUND_TRUTH.md`, `README.md`, `MemoryService`), `.claude/helpers/auto-memory-hook.mjs`, `v3/implementation/adrs/ADR-048-auto-memory-integration.md`, `v3/@claude-flow/cli/src/memory/memory-bridge.ts`, `v3/docs/adr/ADR-096-encryption-at-rest.md`, `plugins/ruflo-rag-memory/README.md`, `plugins/ruflo-agentdb/README.md`.',
      boundaries: 'If `@claude-flow/embeddings` is unavailable, `MemoryService` degrades to FTS5 keyword search. Never store plaintext secrets or API keys in memory (`CLAUDE.md`).',
      targetPaths: ['v3/@claude-flow/memory/GROUND_TRUTH.md', '.claude/helpers/auto-memory-hook.mjs', 'v3/implementation/adrs/ADR-048-auto-memory-integration.md', 'v3/@claude-flow/memory/README.md', 'v3/@claude-flow/cli/src/memory/memory-bridge.ts', 'v3/docs/adr/ADR-096-encryption-at-rest.md', 'plugins/ruflo-rag-memory/README.md', 'plugins/ruflo-agentdb/README.md'],
      keyUnits: ['@claude-flow/memory', 'auto-memory-hook.mjs', 'memory-bridge.ts', 'ruflo-rag-memory'],
      keywords: ['MemoryService', 'AgentDB', 'memory search', 'sql.js', 'encryption at rest', 'RFE1', 'persistent memory'],
    }),
    makeCard({
      id: 'nv-ruflo-007',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'security-guardrails-aidefence-prompt-injection-pii',
      title: 'Real Security Guardrails vs Prompt Injection, Secret Leaks & Shell Exploits (`AIDefence` + Host Hardening)',
      capability: '3-gate PII/secret/injection screening, env-hijack prevention, shell-free subprocesses, and 0600 permissions',
      plainEnglish: 'Giving an AI coding tool web access, MCP tools, and persistent memory raises valid security skepticism: could malicious text inject instructions, leak API keys into `.swarm/memory.db`, or hijack `LD_PRELOAD`? Ruflo enforces a 3-gate `AIDefence` pipeline (`aidefence_has_pii`, `aidefence_scan`, `aidefence_is_safe`), strips loader-hijack env vars (`validateEnv`), runs shell-free `execFileSync`, enforces `0600` store permissions, and caps MCP stdin at 10 MB.',
      vsStatusQuo: 'Most agent plugins pass untrusted issue bodies directly into prompts and memory stores or shell out with string-interpolated `exec()`.',
      whatBreaksWithout: 'Prompt injections hijack tool calls, secrets persist into shared memory, or untrusted repo inputs exploit shell/env boundaries.',
      intents: [
        'defend AI coding agents against prompt injection in untrusted issues or web pages',
        'detect and redact PII or API secrets before saving into agent memory',
        'harden MCP servers against command injection, path traversal, and LD_PRELOAD hijacks',
        'put a safety watchdog on unattended overnight or scheduled loop tasks',
      ],
      whenToUse: 'Enable `@claude-flow/security`, `@claude-flow/aidefence` / `plugins/ruflo-aidefence`, and `plugins/ruflo-protector` (Project Anatole) whenever agents touch untrusted external issues, shell commands, shared memory, or unattended loops.',
      concreteSolution: '`v3/@claude-flow/security` (`GROUND_TRUTH.md`, `README.md`), `v3/@claude-flow/aidefence` (`GROUND_TRUTH.md`), `plugins/ruflo-protector/README.md` (Project Anatole OWASP watchdog), `v3/docs/adr/ADR-346-multi-layer-agent-security.md`, `SECURITY.md`, `v3/@claude-flow/cli/src/mcp-tools/security-tools.ts`, `docs/STATUS.md` (`audit_1776853149979`).',
      boundaries: 'Security tools complement—never replace—OS sandboxing, least-privilege tokens, and explicit human approval for spend, network, or destructive actions (`docs/ruflo-explained.md` §3).',
      targetPaths: ['v3/@claude-flow/security/GROUND_TRUTH.md', 'v3/@claude-flow/security/README.md', 'plugins/ruflo-protector/README.md', 'v3/@claude-flow/aidefence/GROUND_TRUTH.md', 'v3/docs/adr/ADR-346-multi-layer-agent-security.md', 'SECURITY.md', 'plugins/ruflo-aidefence/README.md', 'v3/@claude-flow/cli/src/security/builtin-aidefence.ts'],
      keyUnits: ['@claude-flow/security', '@claude-flow/aidefence', 'plugins/ruflo-protector', 'ADR-346-multi-layer-agent-security.md'],
      keywords: ['AIDefence', 'prompt injection', 'PII', 'security', 'validateEnv', 'execFileSync', 'ruflo-protector', 'Anatole', '0600'],
    }),
    makeCard({
      id: 'nv-ruflo-008',
      repo: 'ruflo',
      category: 'novice',
      slug: 'automated-hooks-background-workers-orchestration',
      title: 'Lifecycle Hooks, 12 Background Workers & Automated Repository Maintenance',
      capability: '17 event lifecycle hooks, 12 background optimization/audit workers, and headless worker execution',
      plainEnglish: 'Instead of manually remembering to trigger route lookups, run background security audits, or consolidate memory after every coding task, Ruflo attaches 17 lifecycle hooks (`pre-task`, `post-edit`, `session-start`, `session-end`, `route`) and 12 background workers (`audit`, `testgaps`, `optimize`, `consolidate`, `benchmark`, `map`, `deepdive`, etc.) that run hygiene automatically.',
      vsStatusQuo: 'Manual end-of-sprint checklists catch security issues, stale docs, and consolidation gaps days after the work was merged.',
      whatBreaksWithout: 'Agents waste turns rediscovering context or skip background security and consolidation passes completely.',
      intents: [
        'run background security audits, optimization checks, and memory consolidation automatically',
        'trigger pre/post-edit validation, session-start/end persistence, and task routing hooks',
        'execute headless background workers cleanly without blocking interactive sessions',
      ],
      whenToUse: 'Use `v3/@claude-flow/hooks` (`hooks-tools.ts`) for automated task/edit hooks and `worker-daemon.ts` / `headless-worker-executor.ts` for opt-in background workers.',
      concreteSolution: '`v3/@claude-flow/hooks` (`GROUND_TRUTH.md`, `README.md`), `v3/@claude-flow/cli/src/commands/hooks.ts`, `v3/@claude-flow/cli/src/services/worker-daemon.ts`, `v3/@claude-flow/cli/src/services/headless-worker-executor.ts`, `v3/@claude-flow/cli/src/mcp-tools/hooks-tools.ts`, `v3/docs/adr/ADR-098-plugin-capability-sync-and-optimization.md`, `v3/implementation/adrs/ADR-020-headless-worker-integration.md`.',
      boundaries: 'Never trust a background worker output without checking the actual command/test receipt (`docs/ruflo-explained.md` §13).',
      targetPaths: ['v3/@claude-flow/hooks/GROUND_TRUTH.md', 'v3/@claude-flow/cli/src/commands/hooks.ts', 'v3/@claude-flow/cli/src/services/worker-daemon.ts', 'v3/@claude-flow/cli/src/services/headless-worker-executor.ts', 'v3/@claude-flow/cli/src/mcp-tools/hooks-tools.ts', 'v3/@claude-flow/hooks/README.md', 'v3/docs/adr/ADR-098-plugin-capability-sync-and-optimization.md', 'v3/implementation/adrs/ADR-020-headless-worker-integration.md'],
      keyUnits: ['@claude-flow/hooks', 'worker-daemon.ts', 'headless-worker-executor.ts', 'hooks-tools.ts'],
      keywords: ['hooks', 'background workers', 'worker-daemon', 'headless worker', 'pre-task', 'post-edit', 'audit', 'consolidate'],
    }),
    makeCard({
      id: 'nv-ruflo-009',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'metaharness-audit-readiness-guidance-drift',
      title: 'Verify Your Agent Setup Before Shipping (`MetaHarness` Readiness Score, `mcp-scan` & `ruflo eject`)',
      capability: '0–100 readiness grading, MCP threat modeling, config drift detection, and standalone export',
      plainEnglish: 'How do you prove your AI agent setup and MCP servers are actually secure, consistent, and not silently regressing over time? MetaHarness audits your setup (`score`, `genome`, `mcp-scan --fail-on high`, `threat-model`, `oia-audit`, `drift-from-history`), and `ruflo eject` exports a configured project into a clean standalone toolkit under your own name.',
      vsStatusQuo: 'Teams ship `.mcp.json` and agent prompts on vibes with zero automated threat modeling or regression snapshots.',
      whatBreaksWithout: 'A silent MCP config change introduces tool-poisoning risks or breaks agent instructions weeks later with no diff audit.',
      intents: [
        'grade my AI agent configuration and MCP servers for security risks and readiness',
        'detect silent config drift or prompt regressions over git history',
        'export a configured Ruflo project into a standalone toolkit without Ruflo branding (`eject`)',
      ],
      whenToUse: 'Run `npx ruflo metaharness oia-audit` and `mcp-scan --fail-on high` before team rollout or CI release.',
      concreteSolution: '`docs/metaharness-user-guide.md`, `v3/@claude-flow/cli/src/commands/metaharness.ts`, `v3/@claude-flow/cli/src/commands/eject.ts`, `v3/@claude-flow/cli/src/mcp-tools/metaharness-tools.ts`, `plugins/ruflo-metaharness/README.md`.',
      boundaries: 'A high MetaHarness score is a structural diagnostic, not proof of task accuracy (`docs/ruflo-explained.md` §3)—always test against real workloads.',
      targetPaths: ['docs/metaharness-user-guide.md', 'v3/@claude-flow/cli/src/commands/doctor.ts', 'v3/@claude-flow/cli/src/commands/verify.ts', 'v3/@claude-flow/cli/src/commands/metaharness.ts', 'verification/CAPABILITIES.md', 'docs/STATUS.md'],
      keyUnits: ['metaharness.ts', 'eject.ts', 'metaharness-tools.ts', 'ruflo-metaharness'],
      keywords: ['MetaHarness', 'oia-audit', 'mcp-scan', 'drift-from-history', 'ruflo eject', 'readiness score', 'threat-model'],
    }),
    makeCard({
      id: 'nv-ruflo-010',
      repo: 'ruflo',
      category: 'novice',
      slug: 'dual-mode-claude-codex-grok-desktop-clients',
      title: 'Avoid Vendor Lock-In: Share One Brain Across Claude Code, OpenAI Codex, Grok & Desktop Clients',
      capability: 'Cross-assistant MCP server, Codex AGENTS.md generation, dual-model review, and multi-provider routing',
      plainEnglish: 'You do not have to lock your workflow to one AI vendor. Ruflo exposes the same MCP tools and shared AgentDB memory to Claude Code, OpenAI Codex CLI (`init --codex`), Grok Build (`init --grok`), Claude Desktop, and authenticated remote endpoints—plus lets Claude and Codex collaborate in dual mode so a second model family cross-checks high-stakes plans.',
      vsStatusQuo: 'Switching between Claude Code, Codex, and desktop apps forces you to rebuild memory, rules, and tooling separately in every client.',
      whatBreaksWithout: 'Teams get locked into one provider or lose shared context whenever engineers switch CLI tools.',
      intents: [
        'use one shared Ruflo memory and MCP server across Claude Code, OpenAI Codex, and Grok',
        'run Claude and Codex together for dual-model adversarial review',
        'generate and validate AGENTS.md and Codex configuration automatically',
        'connect Claude Desktop or hosted web clients safely to Ruflo MCP tools',
      ],
      whenToUse: 'Use `v3/@claude-flow/codex` (`npx ruflo init --codex` / `npx @claude-flow/codex dual run`) and `@claude-flow/providers` when using multiple models or assistants.',
      concreteSolution: '`v3/@claude-flow/codex` (`GROUND_TRUTH.md`, `README.md`, `src/initializer.ts`), `AGENTS.md`, `CLAUDE.md`, `GROUND_TRUTH.md`, `plugins/ruflo-swarm/.codex-plugin/plugin.json`, `v3/implementation/adrs/ADR-027-codex-integration.md`, `v3/docs/adr/ADR-490-three-host-e2e-integration-loop.md`, `docs/e2e-host-matrix.md`.',
      boundaries: 'Hosted web apps (ChatGPT / Grok web) require an authenticated remote HTTPS MCP server—never expose unauthenticated local tunnels (`docs/ruflo-explained.md` §8).',
      targetPaths: ['v3/@claude-flow/codex/GROUND_TRUTH.md', 'v3/@claude-flow/codex/src/initializer.ts', 'v3/@claude-flow/codex/README.md', 'AGENTS.md', 'CLAUDE.md', 'GROUND_TRUTH.md', 'docs/e2e-host-matrix.md', 'plugins/ruflo-swarm/.codex-plugin/plugin.json'],
      keyUnits: ['@claude-flow/codex', '@claude-flow/providers'],
      keywords: ['Codex', 'AGENTS.md', 'dual-mode', 'Grok', 'Claude Desktop', 'ChatGPT', 'vendor lock-in', 'multi-provider'],
    }),
    makeCard({
      id: 'nv-ruflo-011',
      repo: 'ruflo',
      category: 'novice',
      slug: 'sparc-living-adrs-and-team-gates',
      title: 'Structured SPARC Engineering, Living ADRs & Pre-Merge Team Gateway Checklists',
      capability: '5-stage Specification-to-Completion workflow, ADR drift checks, DDD scaffolding, and merge gates',
      plainEnglish: 'When AI agents dive straight into coding from a vague one-sentence prompt, they produce brittle patches and ignore past architectural decisions. Ruflo gives teams the 5-phase `SPARC` workflow (Specification -> Pseudocode -> Architecture -> Refinement -> Completion), living ADRs reconciled against live code (`ruflo-adr`), and strict pre-merge checklists.',
      vsStatusQuo: 'Ad-hoc chat coding leaves behind contradictory ADRs, untested edge cases, and undocumented architectural shortcuts.',
      whatBreaksWithout: 'Teams spend more time cleaning up AI-generated spaghetti and stale architecture docs than shipping.',
      intents: [
        'follow a structured step-by-step workflow from specification to finished tested code (SPARC)',
        'keep Architecture Decision Records (ADRs) reconciled with actual live implementation',
        'enforce pre-merge team quality gates and clean agent handoffs',
        'scaffold Domain-Driven Design bounded contexts cleanly',
      ],
      whenToUse: 'Use `plugins/ruflo-sparc`, `plugins/ruflo-adr`, `plugins/ruflo-ddd`, and `docs/TEAM-GATEWAY-CHECKLIST.md` on structured features and team codebases (skip heavy ceremony for tiny 2-line fixes).',
      concreteSolution: '`plugins/ruflo-sparc/README.md`, `plugins/ruflo-adr/README.md`, `plugins/ruflo-ddd/README.md`, `docs/TEAM-GATEWAY-CHECKLIST.md`, `v3/@claude-flow/cli/src/commands/init.ts`.',
      boundaries: 'Apply SPARC and DDD when structure clarifies complex work—avoid wrapping trivial scripts in heavy process (`docs/ruflo-explained.md` §3).',
      targetPaths: ['plugins/ruflo-sparc/README.md', 'plugins/ruflo-adr/README.md', 'docs/TEAM-GATEWAY-CHECKLIST.md', 'plugins/ruflo-ddd/README.md', 'v3/@claude-flow/cli/src/commands/init.ts'],
      keyUnits: ['plugins/ruflo-sparc', 'plugins/ruflo-adr', 'plugins/ruflo-ddd'],
      keywords: ['SPARC', 'ADR', 'living documentation', 'DDD', 'quality gates', 'team checklist', 'workflow'],
    }),
    makeCard({
      id: 'nv-ruflo-012',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'does-self-learning-actually-work-sona-reasoningbank-arena',
      title: 'Is Ruflo "Self-Learning" Real or Marketing Hype? (SONA, ReasoningBank, RL & Arena)',
      capability: 'Verified-outcome learning loop (exit codes, ADR-502/503), lightweight local adaptation (SONA + EWC++), ReasoningBank, and Arena tournaments',
      plainEnglish: 'Plain-English reality check: Ruflo does NOT silently retrain Anthropic’s or OpenAI’s frontier model weights. Instead, "self-learning" works via concrete, falsifiable loops: (1) training ONLY from **verified real test/build/typecheck/lint exit codes** (`ADR-502` + anti-gaming rules `ADR-503`), (2) logging proven strategies into `ReasoningBank` (`reasoningbank-adapter.ts`) and lightweight local routing weights (`@claude-flow/neural` `SONAManager` + `EWC++`), and (3) competing strategies against baselines in `ruflo-arena` before promotion.',
      vsStatusQuo: 'Many frameworks advertise "self-improving agents" while only dumping unverified chat logs back into context or training on noisy LLM self-praise.',
      whatBreaksWithout: 'Agents repeat yesterday’s mistakes forever, or poison memory by reinforcing verbose answers whose tests actually failed.',
      intents: [
        'is Ruflo self-learning actually real engineering or just marketing hype',
        'how do SONA, ReasoningBank, EWC++, and verified test outcomes actually improve results over time',
        'prevent agents from gaming self-learning reward loops without passing real tests',
        'benchmark competing agent strategies against each other in Arena tournaments',
      ],
      whenToUse: 'Use `v3/@claude-flow/neural` (`SONAManager`, `ReasoningBank`, `reasoningbank-adapter.ts`), `ADR-502`/`503` verified-outcome learning hooks, and `plugins/ruflo-arena` when gating lessons on real command exit status.',
      concreteSolution: '`v3/@claude-flow/neural` (`GROUND_TRUTH.md`, `README.md`, `src/reasoningbank-adapter.ts`), `v3/@claude-flow/cli/src/memory/intelligence.ts`, `v3/docs/adr/ADR-502-verified-outcome-learning-loop.md`, `v3/docs/adr/ADR-503-learning-loop-gaming-defences.md`, `docs/reviews/intelligence-system-audit-2026-05-29.md`, `plugins/ruflo-arena/GROUND_TRUTH.md`.',
      boundaries: 'Reading memory alone teaches nothing; real exit-code verification and anti-gaming checks (`ADR-503`) are required, and ADR-113 R-3 automatic `SKILL.md` emission remains tracked on `docs/IMPROVEMENT-ROADMAP.md`.',
      targetPaths: ['v3/@claude-flow/neural/GROUND_TRUTH.md', 'v3/docs/adr/ADR-502-verified-outcome-learning-loop.md', 'v3/docs/adr/ADR-503-learning-loop-gaming-defences.md', 'v3/@claude-flow/neural/src/reasoningbank-adapter.ts', 'v3/@claude-flow/cli/src/memory/intelligence.ts', 'docs/reviews/intelligence-system-audit-2026-05-29.md', 'v3/@claude-flow/neural/README.md', 'plugins/ruflo-arena/GROUND_TRUTH.md'],
      keyUnits: ['@claude-flow/neural', 'intelligence.ts', 'ADR-502-verified-outcome-learning-loop.md', 'plugins/ruflo-arena'],
      keywords: ['self-learning', 'SONA', 'ReasoningBank', 'EWC++', 'verified outcome', 'anti-gaming', 'ruflo-arena', 'honest'],
    }),
    makeCard({
      id: 'nv-ruflo-013',
      repo: 'ruflo',
      category: 'novice',
      slug: 'multi-machine-federation-cloud-desktops-iot',
      title: 'Cross-Machine Agent Federation, PII Stripping, Hop Circuit Breakers & Cloud Desktops (`ruOS`)',
      capability: 'Zero-trust mTLS/Ed25519 & Nostr federation, 14-type PII pipeline, and hop/budget circuit breakers',
      plainEnglish: 'Let agents running on your laptop, Linux build server, cloud desktop (`ruOS`), or Cognitum Seed IoT hardware collaborate securely across machines. Peers authenticate via mTLS + Ed25519 (or signed NIP-42 Nostr on `x.ruv.io`), every outbound payload runs through a 14-type PII redaction/blocking pipeline, and ADR-097 enforces `maxHops: 8` + budget circuit breakers.',
      vsStatusQuo: 'Ad-hoc webhooks or shared cloud queues between hosts leak sensitive data and have no cryptographic peer identity or loop bounds.',
      whatBreaksWithout: 'Agents on different machines duplicate work, leak local PII across networks, or get stuck in infinite cross-host delegation loops.',
      intents: [
        'let AI agents on separate laptops, servers, or cloud desktops collaborate securely',
        'strip PII automatically before agents send messages across machines',
        'prevent infinite cross-machine delegation loops with hop and budget limits',
        'connect IoT or cloud desktop nodes (ruOS / Cognitum Seed) into an agent swarm',
      ],
      whenToUse: 'Use `plugins/ruflo-federation` / `v3/@claude-flow/plugin-agent-federation` for private mTLS/HTTP meshes, `plugins/ruflo-x-gateway` for signed Nostr federation, and `plugins/ruflo-ruos` / `plugin-iot-cognitum` for remote/edge nodes.',
      concreteSolution: '`plugins/ruflo-federation/README.md`, `v3/@claude-flow/plugin-agent-federation` (`GROUND_TRUTH.md`), `plugins/ruflo-x-gateway` (`GROUND_TRUTH.md`), `v3/@claude-flow/cli/src/commands/federation.ts`, `docs/federation/README.md`, `v3/docs/adr/ADR-097-federation-budget-circuit-breaker.md`, `v3/docs/adr/ADR-405-ruos-desktops-as-swarm-hosts.md`.',
      boundaries: 'Never put secrets in federation payloads. Per `docs/STATUS.md`, ADR-097 Phases 2–4 (peer suspension & cost rollup) remain deferred.',
      targetPaths: ['v3/@claude-flow/plugin-agent-federation/GROUND_TRUTH.md', 'v3/@claude-flow/plugin-agent-federation/src/plugin.ts', 'plugins/ruflo-federation/README.md', 'docs/federation/README.md', 'plugins/ruflo-x-gateway/GROUND_TRUTH.md', 'plugins/ruflo-ruos/README.md', 'v3/@claude-flow/cli/src/commands/federation.ts', 'v3/docs/adr/ADR-097-federation-budget-circuit-breaker.md'],
      keyUnits: ['plugins/ruflo-federation', '@claude-flow/plugin-agent-federation', 'plugins/ruflo-x-gateway', 'federation.ts'],
      keywords: ['federation', 'mTLS', 'Ed25519', 'PII pipeline', 'circuit breaker', 'maxHops', 'ruOS', 'IoT'],
    }),
    makeCard({
      id: 'nv-ruflo-014',
      repo: 'ruflo',
      category: 'novice',
      slug: 'mission-control-console-tui-browser-watermark',
      title: 'Human Oversight & Kill Switch: Mission Control (`/ruflo`), Terminal UI, Browser QA & Watermarking',
      capability: 'Visual Mission Control console with tiered permissions, standalone TUI, Playwright browser QA, and SynthID watermarking',
      plainEnglish: 'Skeptical of giving autonomous agents a blank check? Ruflo gives you a visual Mission Control cockpit (`/ruflo` in Claude Code or standalone `npx ruflo tui`) showing active agents, token spend, and a live action log—defaulting to `read + ask` with a one-click **"Take back control"** override—plus Playwright browser testing (`@claude-flow/browser`) and WASM output watermarking (`@claude-flow/watermark`).',
      vsStatusQuo: 'Background agent loops normally run as opaque terminal scroll with no permission slider or instant revocation UI.',
      whatBreaksWithout: 'Humans cannot see what agents spent or stop an off-track swarm cleanly without killing the entire session.',
      intents: [
        'watch what my AI agents are doing, spending, and changing in real time',
        'enforce read/write permission levels and pause or revoke agent control immediately',
        'automate end-to-end browser QA and Playwright web testing with agents',
        'detect or embed watermarks in AI-generated text via WASM',
      ],
      whenToUse: 'Open `/ruflo` or `npx ruflo tui --plain` to supervise active runs; use `@claude-flow/browser` for web verification and `@claude-flow/watermark` for text provenance.',
      concreteSolution: '`plugins/ruflo-console/README.md`, `v3/@claude-flow/browser/GROUND_TRUTH.md`, `v3/@claude-flow/watermark/GROUND_TRUTH.md`, `plugins/ruflo-browser/README.md`, `README.md` (Mission Control).',
      boundaries: 'Review console mods before enabling because mods run under your account permissions; network, spend, and destructive actions always prompt even under `auto` (`README.md`).',
      targetPaths: ['plugins/ruflo-console/README.md', 'v3/@claude-flow/browser/GROUND_TRUTH.md', 'v3/@claude-flow/watermark/GROUND_TRUTH.md', 'plugins/ruflo-browser/README.md', 'README.md'],
      keyUnits: ['plugins/ruflo-console', '@claude-flow/browser', '@claude-flow/watermark'],
      keywords: ['Mission Control', '/ruflo', 'ruflo tui', 'Claude control', 'Take back control', 'browser', 'Playwright', 'watermark'],
    }),
    makeCard({
      id: 'nv-ruflo-015',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'cryptographic-verification-status-honesty-and-limits',
      title: 'Trust But Verify: Cryptographic `ruflo verify`, `ruflo doctor` & Honest Current Status',
      capability: 'Ed25519 commit-keyed file verification, environment diagnostics, and transparent pending-item list',
      plainEnglish: 'Never take an agent’s word—or marketing tool counts—on faith. Run `npx ruflo doctor` to inspect actual memory, embedder, config, and encryption health (`unknown` vs `healthy`), and run `npx ruflo verify` to recompute SHA-256 hashes and verify Ed25519 signatures against signed commit witnesses so you know your installed files match what was built.',
      vsStatusQuo: 'Ordinary npm CLI tools give you zero cryptographic proof that installed runtime files haven’t drifted or been tampered with.',
      whatBreaksWithout: 'Broken dependencies or missing embedders fail silently until mid-task, or supply-chain edits go unnoticed.',
      intents: [
        'verify cryptographically that installed Ruflo files match signed build witnesses',
        'diagnose whether memory, MCP, and encryption are actually healthy on my machine',
        'understand what the 323 tool count means vs what is verified locally',
      ],
      whenToUse: 'Run `npx ruflo doctor` and `npx ruflo verify` immediately after installation or upgrades (`docs/STATUS.md`, `docs/ruflo-explained.md` §13).',
      concreteSolution: '`v3/@claude-flow/cli/src/commands/doctor.ts`, `v3/@claude-flow/cli/src/commands/doctor-provenance.ts`, `verification/README.md`, `docs/STATUS.md`, `docs/doctor-json.md`.',
      boundaries: '`ruflo doctor --fix` prints recommended fix commands rather than silently mutating everything (`docs/ruflo-explained.md` §13). On source-only checkouts without built `dist`, witness check reports missing dist artifacts (#2047).',
      targetPaths: ['docs/STATUS.md', 'verification/README.md', 'v3/@claude-flow/cli/src/commands/doctor.ts', 'v3/@claude-flow/cli/src/commands/doctor-provenance.ts', 'docs/doctor-json.md'],
      keyUnits: ['doctor.ts', 'doctor-provenance.ts', 'verification/README.md'],
      keywords: ['ruflo verify', 'ruflo doctor', 'Ed25519', 'witness', 'provenance', 'STATUS.md', 'system_health'],
    }),
    makeCard({
      id: 'nv-ruflo-016',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'autopilot-loop-workers-overnight-recovery-cache-aware',
      title: 'Long-Running `/loop` Workflows, Background Daemon Workers & Cache-Safe Crash Recovery',
      capability: 'Checkpoint persistence, opt-in background daemon workers, cache-warm 270s wakeup loops, and unattended supervision',
      plainEnglish: 'Overnight or background agent jobs fail in two annoying ways: a crash wipes progress, or naive timers let Anthropic prompt caches expire every 5 minutes (re-paying full input-token price) or leave runaway daemon workers spinning. `ruflo-autopilot` checkpoints state across restarts, `ruflo-loop-workers` schedules under a **270-second** cache-warm heartbeat (`ruflo-loop`, `ruflo-schedule`), `worker-daemon.ts` gates background daemon workers cleanly on explicit opt-in, and `ruflo-protector` prevents stalls.',
      vsStatusQuo: 'Naive cron scripts blow prompt caches every iteration, auto-spawn uncontrolled background daemons, and lose all progress on crash.',
      whatBreaksWithout: 'Long jobs re-pay full prompt-cache prefill costs on every tick or silently waste compute in orphaned background workers.',
      intents: [
        'resume long multi-step coding checklists cleanly after session limits or crashes',
        'keep Anthropic prompt caches warm on scheduled background loop ticks',
        'control background daemon workers cleanly via explicit opt-in and status checks',
        'supervise unattended autonomous loops so runaway tasks stop cleanly',
      ],
      whenToUse: 'Use `plugins/ruflo-autopilot`, `plugins/ruflo-loop-workers`, `worker-daemon.ts`, and `plugins/ruflo-protector` when a task has an explicit check, opt-in daemon policy, budget cap, and stopping rule.',
      concreteSolution: '`plugins/ruflo-autopilot/README.md`, `plugins/ruflo-loop-workers/README.md` (`/ruflo-loop`, `/ruflo-schedule`), `v3/@claude-flow/cli/src/services/worker-daemon.ts`, `v3/@claude-flow/cli/src/commands/autopilot.ts`, `v3/@claude-flow/cli/src/autopilot-state.ts`, `v3/implementation/adrs/ADR-072-autopilot-persistent-completion.md`, `v3/docs/adr/ADR-470-autopilot-completion-and-live-run.md`, `docs/validation/managed-loop-e2e.md`.',
      boundaries: 'Never start open-ended loops without a budget cap and concrete stopping condition (`docs/ruflo-explained.md`); background daemon workers stay opt-in.',
      targetPaths: ['plugins/ruflo-autopilot/README.md', 'plugins/ruflo-loop-workers/README.md', 'v3/@claude-flow/cli/src/services/worker-daemon.ts', 'plugins/ruflo-mods/hooks/loop/transcript.ts', 'v3/@claude-flow/cli/src/commands/autopilot.ts', 'v3/implementation/adrs/ADR-072-autopilot-persistent-completion.md', 'v3/docs/adr/ADR-470-autopilot-completion-and-live-run.md', 'docs/validation/managed-loop-e2e.md'],
      keyUnits: ['plugins/ruflo-autopilot', 'plugins/ruflo-loop-workers', 'worker-daemon.ts', 'autopilot-state.ts'],
      keywords: ['autopilot', 'loop-workers', 'worker-daemon', 'daemon', '270s', 'prompt cache', 'ruflo-schedule', 'crash recovery'],
    }),
    makeCard({
      id: 'nv-ruflo-017',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'sandboxed-wasm-agents-jujutsu-audit-retention',
      title: 'Run Untrusted Agent Code in WASM Sandboxes (`rvagent`), Score PR Diff Risk & Enforce Audit Logs',
      capability: 'Zero-filesystem local WASM sandboxes, diff risk scoring, and fail-closed MCP audit retention',
      plainEnglish: 'Do not hand an experimental agent unrestricted disk access. Run untrusted logic inside a zero-filesystem local WASM sandbox (`wasm_agent_*` / `rvagent`) with zero API keys required, score git diffs and pick reviewers automatically (`ruflo-jujutsu`), and require fail-closed locked MCP audit logs (`RUFLO_MCP_ENFORCE_POLICY=1`).',
      vsStatusQuo: 'Agents executing arbitrary scripts directly on your host filesystem leave no tamper-resistant tool ledger or diff risk score.',
      whatBreaksWithout: 'Risky patches land without senior review, or compliance audits have no locked record of which MCP tools ran.',
      intents: [
        'execute untrusted agent code in an isolated local WASM sandbox with no disk access',
        'score git diff risk and recommend reviewers before merging pull requests',
        'enforce fail-closed MCP audit logging and file rotation for compliance',
      ],
      whenToUse: 'Use `plugins/ruflo-agent` (`wasm_agent_create` / `managed_agent_*`), `plugins/ruflo-jujutsu` for PR risk scoring, and `docs/mcp-audit-retention.md` (`policy-enforcer.ts`) for enforced MCP audit logs.',
      concreteSolution: '`plugins/ruflo-agent/README.md`, `v3/@claude-flow/cli/src/mcp-tools/wasm-agent-tools.ts`, `v3/docs/adr/ADR-115-managed-agents-rvagent-backend.md`, `plugins/ruflo-agent/docs/adrs/0003-managed-dynamic-workflows.md`, `v3/docs/adr/ADR-346-multi-layer-agent-security.md`, `docs/mcp-audit-retention.md`, `v3/@claude-flow/cli/src/mcp-tools/policy-enforcer.ts`, `plugins/ruflo-jujutsu/README.md`.',
      boundaries: 'Managed cloud containers (`managed_agent_*`, `ADR-115`) require `ANTHROPIC_API_KEY`; WASM sandboxes work offline. Audit policy enforcement covers stdio MCP dispatch (`docs/mcp-audit-retention.md`).',
      targetPaths: ['plugins/ruflo-agent/README.md', 'v3/@claude-flow/cli/src/mcp-tools/wasm-agent-tools.ts', 'v3/docs/adr/ADR-115-managed-agents-rvagent-backend.md', 'plugins/ruflo-agent/docs/adrs/0003-managed-dynamic-workflows.md', 'v3/docs/adr/ADR-346-multi-layer-agent-security.md', 'docs/mcp-audit-retention.md', 'v3/@claude-flow/cli/src/mcp-tools/policy-enforcer.ts', 'plugins/ruflo-jujutsu/README.md'],
      keyUnits: ['plugins/ruflo-agent', 'wasm-agent-tools.ts', 'policy-enforcer.ts', 'plugins/ruflo-jujutsu'],
      keywords: ['WASM sandbox', 'rvagent', 'managed_agent', 'auditLog', 'fail-closed', 'ruflo-jujutsu', 'diff risk'],
    }),
    makeCard({
      id: 'nv-ruflo-018',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'modular-zero-bloat-install-vs-full-init-cli-core',
      title: 'Worried About Bloat or Slow Startup? Zero-File Plugins, Fast `cli-core` (22.9x Speedup) & Modular Setup',
      capability: 'Zero-workspace-file plugin trial, 1.5s lightweight cli-core boot, and pure-WASM SQLite fallback',
      plainEnglish: 'You do not have to pollute your repo with dozens of files or wait 35 seconds for `npx` to boot just to get value from Ruflo. Choose `/plugin install ruflo-core@ruflo` for **zero files in your git workspace**, load only the single plugin you need, and get ~1.5s startup from `@claude-flow/cli-core` (22.9x faster than full cold load) with automatic `sql.js` fallback so native SQLite builds never break.',
      vsStatusQuo: 'Heavy monolith frameworks dump boilerplates everywhere and fail on Node 24/26 or Windows native addon compilation.',
      whatBreaksWithout: 'Teams reject helpful tooling because initial `init` feels invasive or slow on cold cache.',
      intents: [
        'try Ruflo without adding config files or clutter into my git repository',
        'is Ruflo bloated or slow on cold startup compared to lightweight CLI tools',
        'install only one specific plugin instead of a 48-plugin monolith',
        'run cleanly on Windows PowerShell and newer Node versions without native C++ errors',
      ],
      whenToUse: 'Use plugin-only (`ruflo-core@ruflo`) for zero repo footprint; use `@claude-flow/cli-core` or `npx ruflo@latest init wizard` when you want full hooks and cross-platform setup.',
      concreteSolution: '`v3/@claude-flow/cli-core` (`GROUND_TRUTH.md`, `README.md` — `~1.5s` vs `~35s` cold cache), `README.md` ("Two different install paths" #1744), `docs/ruflo-explained.md` §5, `v3/@claude-flow/cli/GROUND_TRUTH.md`.',
      boundaries: 'Plugin-only installs other than `ruflo-core` do not auto-register workspace hooks or `.claude-flow/` daemons (`README.md` #1744).',
      targetPaths: ['v3/@claude-flow/cli-core/GROUND_TRUTH.md', 'v3/@claude-flow/cli-core/README.md', 'README.md', 'docs/ruflo-explained.md', 'v3/@claude-flow/cli/GROUND_TRUTH.md'],
      keyUnits: ['@claude-flow/cli-core', 'ruflo-core', '@claude-flow/cli'],
      keywords: ['zero files', 'modular plugins', 'cli-core', 'startup speed', '22.9x', 'sql.js', 'wizard', 'no bloat'],
    }),
    makeCard({
      id: 'nv-ruflo-019',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'honest-quality-sweep-roadmap-known-gaps-vs-hype',
      title: 'What Is Actually Shipped vs Open Gaps & Skipped Tests in Ruflo? (Quality Sweep & Roadmap)',
      capability: 'Openly documented audit of 11 codebase territories, 46 documented test skips, and unfinished roadmap items',
      plainEnglish: 'Healthy skepticism asks: what is broken or unfinished right now? Ruflo documents its own open engineering backlog candidly in `docs/QUALITY-SWEEP.md` and `docs/IMPROVEMENT-ROADMAP.md`—including 1,999 passing tests + 46 documented skips (with 4 integration bugs tracked in #1872), source-mode witness drift (#2047), pending skill-emission ADR-113 R-3, Windows daemon IPC detachment (#1766), and missing M5 real-model SOTA validation (#2125).',
      vsStatusQuo: 'Most frameworks hide skipped tests, stubbed handlers (`coordination_orchestrate` `_note`), and missing live-model benchmarks behind glossy badges.',
      whatBreaksWithout: 'Engineers evaluating production adoption hit surprises on Windows daemons, source-checkout `ruflo verify`, or stubbed handlers.',
      intents: [
        'what are Ruflo’s real open bugs, skipped tests, and unfinished features right now',
        'what did the Ruflo quality sweep audit find and fix vs defer',
        'are any MCP tools honest stubs or placeholders in Ruflo',
      ],
      whenToUse: 'Read `docs/QUALITY-SWEEP.md`, `docs/IMPROVEMENT-ROADMAP.md`, and `docs/STATUS.md` during due diligence or engineering triage.',
      concreteSolution: '`docs/QUALITY-SWEEP.md` (T1–T11 territory audit: 323 MCP tools, 45 CLI commands, 33 plugins, dep dedup #1147/#2018, protobufjs CVE override, T5 stub audit), `docs/IMPROVEMENT-ROADMAP.md`, `docs/STATUS.md`, `GROUND_TRUTH.md`.',
      boundaries: 'Real-model comparator milestone M5 (#2125) needs an API key or golden-replay harness rather than structural plumbing alone.',
      targetPaths: ['docs/QUALITY-SWEEP.md', 'docs/IMPROVEMENT-ROADMAP.md', 'docs/STATUS.md', 'GROUND_TRUTH.md', 'docs/harness-origins.md'],
      keyUnits: ['docs/QUALITY-SWEEP.md', 'docs/IMPROVEMENT-ROADMAP.md', 'docs/STATUS.md'],
      keywords: ['QUALITY-SWEEP', 'IMPROVEMENT-ROADMAP', 'skipped tests', 'honest limitations', 'stubs', 'due diligence'],
    }),
    makeCard({
      id: 'nv-ruflo-020',
      repo: 'ruflo',
      category: 'novice',
      slug: 'observability-traces-metrics-goals-workflows',
      title: 'Trace Agent Runs (`OpenTelemetry` Spans), Plan Goals & Run Tenant-Isolated Workflows',
      capability: 'Structured observability spans, p50/p95 latency metrics, goal decomposition, and tenant-isolated teams',
      plainEnglish: 'Gain full visibility into multi-agent runs with OpenTelemetry-compatible span trees, latency histograms, and token telemetry (`ruflo-observability`), break big objectives into checkable milestones (`ruflo-goals`), reuse multi-step task templates (`ruflo-workflows`), and isolate tenants cleanly (`ruflo-ai-team`).',
      vsStatusQuo: 'Uncorrelated console logs make debugging multi-agent failures and latency bottlenecks guesswork.',
      whatBreaksWithout: 'Teams cannot tell which sub-step burned latency/tokens or reuse proven multi-step pipelines reliably.',
      intents: [
        'trace multi-agent steps and inspect latency or token metrics in one dashboard',
        'decompose large goals into milestones and reusable workflow templates',
        'run tenant-isolated agent teams with verifiable evidence handoffs',
      ],
      whenToUse: 'Use `plugins/ruflo-observability`, `plugins/ruflo-workflows`, `plugins/ruflo-goals`, `plugins/ruflo-ai-team`, and `v3/@claude-flow/performance`.',
      concreteSolution: '`plugins/ruflo-observability/README.md` (`/observe trace|metrics|logs`), `plugins/ruflo-ai-team/GROUND_TRUTH.md`, `plugins/ruflo-workflows/README.md`, `v3/@claude-flow/performance/GROUND_TRUTH.md`, `v3/@claude-flow/cli/src/mcp-tools/workflow-tools.ts`.',
      boundaries: 'Per `plugins/ruflo-observability/README.md`: Ruflo does not emit automatic background spans into the `observability` namespace unless your hooks/agents call `memory_store` with span payloads.',
      targetPaths: ['plugins/ruflo-observability/README.md', 'plugins/ruflo-ai-team/GROUND_TRUTH.md', 'v3/@claude-flow/performance/GROUND_TRUTH.md', 'v3/@claude-flow/cli/src/mcp-tools/workflow-tools.ts', 'plugins/ruflo-workflows/README.md'],
      keyUnits: ['plugins/ruflo-observability', 'plugins/ruflo-ai-team', '@claude-flow/performance', 'workflow-tools.ts'],
      keywords: ['observability', 'OpenTelemetry', 'spans', 'traces', 'workflows', 'goals', 'ruflo-ai-team'],
    }),
    makeCard({
      id: 'nv-ruflo-021',
      repo: 'ruflo',
      category: 'novice',
      slug: 'ruvector-knowledge-graph-agentdb-bridge-inside-ruflo',
      title: 'Code Knowledge Graphs, Sublinear Graph Intelligence & RuVector Tools Inside Ruflo',
      capability: 'In-workflow RuVector HNSW/DiskANN/RVF/SONA tools and ADR-123 sublinear graph intelligence',
      plainEnglish: 'Bring RuVector’s high-speed vector search, sublinear PageRank, spectral/Louvain code clustering, hyperbolic projections, `.rvf` single-file stores, and entity-relation knowledge graphs straight into your Ruflo coding workflow through dedicated plugins.',
      vsStatusQuo: 'Agents grep blindly across thousands of source files without dependency maps, PageRank centrality, or semantic code clustering.',
      whatBreaksWithout: 'Agents miss upstream/downstream impact across modules or rebuild custom vector integrations.',
      intents: [
        'cluster source modules and map code dependencies with graph intelligence inside Claude Code',
        'use RuVector HNSW, DiskANN, RVF, and SONA tools directly inside Ruflo',
        'build entity-relationship knowledge graphs alongside agent memory',
      ],
      whenToUse: 'Use `plugins/ruflo-ruvector`, `plugins/ruflo-graph-intelligence` (ADR-123), `plugins/ruflo-knowledge-graph`, `plugins/ruflo-agentdb`, and `plugins/ruflo-rvf`.',
      concreteSolution: '`plugins/ruflo-ruvector/README.md` (`/vector-setup`, `/vector-cluster`, 103+ tools), `plugins/ruflo-graph-intelligence/GROUND_TRUTH.md` (sublinear PageRank & delta updates), `plugins/ruflo-knowledge-graph/README.md`, `plugins/ruflo-agentdb/README.md`, `plugins/ruflo-rvf/README.md`.',
      boundaries: 'Pin `ruvector@0.3.13` as documented in `plugins/ruflo-ruvector/README.md`, and install external plugins (`agentdb@ruflo`, `agentic-flow@ruflo`) from one marketplace only to prevent duplicate hook loading.',
      targetPaths: ['plugins/ruflo-ruvector/README.md', 'plugins/ruflo-graph-intelligence/GROUND_TRUTH.md', 'plugins/ruflo-knowledge-graph/README.md', 'plugins/ruflo-agentdb/README.md', 'plugins/ruflo-rvf/README.md'],
      keyUnits: ['plugins/ruflo-ruvector', 'plugins/ruflo-graph-intelligence', 'plugins/ruflo-knowledge-graph', 'plugins/ruflo-rvf'],
      keywords: ['ruflo-ruvector', 'knowledge graph', 'graph intelligence', 'PageRank', 'clustering', 'DiskANN', 'AgentDB'],
    }),
    makeCard({
      id: 'nv-ruflo-022',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'progressive-tool-discovery-mcp-323-tools-not-overwhelming',
      title: '323 MCP Tools Sounds Overwhelming—Do I Have to Learn Them All? (Routing & Standalone MCP)',
      capability: 'Automatic hook/router tool selection, lazy tool loading, and standalone @claude-flow/mcp server',
      plainEnglish: 'A natural skeptical reaction is: "323 MCP tools?! Won’t that blow up my prompt context and force me to memorize commands?" You never memorize them (`docs/STATUS.md`): normal Claude Code / Codex work runs through hooks and `hooks_route`, while `@claude-flow/mcp` handles schema validation, rate limiting, connection pooling, and stdio/HTTP/WebSocket transports cleanly.',
      vsStatusQuo: 'Raw MCP tool dumps flood LLM tool schemas and confuse model tool selection.',
      whatBreaksWithout: 'Humans waste time hunting flag docs, or unvalidated MCP transports crash on malformed payloads.',
      intents: [
        'do I need to learn all 323 Ruflo MCP tools or does routing handle them automatically',
        'does exposing hundreds of MCP tools bloat context or slow down Claude Code',
        'how does Ruflo’s standalone MCP server validate schemas, rate-limit, and pool connections',
      ],
      whenToUse: 'Use `npx ruflo mcp start` (or `@claude-flow/mcp` directly) and let hooks route normal sessions automatically; call `npx ruflo mcp tools` only when inspecting.',
      concreteSolution: '`v3/@claude-flow/mcp/GROUND_TRUTH.md`, `v3/docs/adr/ADR-112-mcp-tool-discoverability.md`, `scripts/audit-cli-mcp-tools.mjs`, `v3/@claude-flow/mcp/src/tool-registry.ts`, `v3/@claude-flow/cli/src/mcp-tools/index.ts`, `v3/@claude-flow/cli/src/commands/mcp.ts`, `docs/STATUS.md`.',
      boundaries: 'Tool counts reflect the total registered interface surface across optional modules, not that every subsystem is active in an uninitialized directory (`docs/ruflo-explained.md` §13).',
      targetPaths: ['v3/@claude-flow/mcp/GROUND_TRUTH.md', 'v3/docs/adr/ADR-112-mcp-tool-discoverability.md', 'scripts/audit-cli-mcp-tools.mjs', 'v3/@claude-flow/mcp/src/tool-registry.ts', 'v3/@claude-flow/cli/src/mcp-tools/index.ts', 'v3/@claude-flow/cli/src/commands/mcp.ts', 'docs/STATUS.md'],
      keyUnits: ['@claude-flow/mcp', 'tool-registry.ts', 'mcp.ts'],
      keywords: ['323 MCP tools', 'tool registry', 'progressive discovery', 'routing', 'overwhelming', 'rate limiter', 'schema validator'],
    }),
    makeCard({
      id: 'nv-ruflo-023',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'compiled-guidance-control-plane-enforce-claude-md-rules',
      title: 'Why Do Coding Agents Ignore `CLAUDE.md` Rules? Enforceable Guidance Control Plane (`@claude-flow/guidance`)',
      capability: 'Rule compilation, WASM guidance kernel enforcement, adversarial checks, and policy gates',
      plainEnglish: 'Plain markdown rules in `CLAUDE.md` are polite suggestions—once a chat gets long, LLMs routinely forget or ignore them. `@claude-flow/guidance` compiles project rules into a structured control plane backed by a Rust/WASM kernel, retrieves only relevant constraints per task, and enforces policy gates at tool boundaries.',
      vsStatusQuo: 'Stuffing a 500-line `CLAUDE.md` into every prompt wastes context tokens and still fails under attention drift.',
      whatBreaksWithout: 'Agents ignore security rules, commit unreviewed files, or violate project architecture mid-session.',
      intents: [
        'stop AI coding agents from silently ignoring CLAUDE.md instructions in long sessions',
        'compile and enforce agent behavioral rules instead of relying on passive markdown prompts',
        'retrieve only task-relevant rules without wasting context window space',
      ],
      whenToUse: 'Use `v3/@claude-flow/guidance` (`npx ruflo guidance ...` and `guidance_*` MCP tools) whenever rule compliance matters across multi-step sessions.',
      concreteSolution: '`v3/@claude-flow/guidance/GROUND_TRUTH.md`, `v3/@claude-flow/guidance/README.md`, `v3/@claude-flow/guidance/src/index.ts`, `v3/@claude-flow/guidance/docs/guides/getting-started.md`, `v3/@claude-flow/guidance/docs/adrs/ADR-G001-guidance-control-plane.md`, `v3/implementation/adrs/ADR-045-guidance-system-v31-integration.md`, `v3/@claude-flow/cli/src/commands/guidance.ts`.',
      boundaries: 'Guidance gates work alongside—not instead of—git branch protections, least-privilege tokens, and automated test suites.',
      targetPaths: ['v3/@claude-flow/guidance/GROUND_TRUTH.md', 'v3/@claude-flow/guidance/README.md', 'v3/@claude-flow/guidance/src/index.ts', 'v3/@claude-flow/cli/src/commands/guidance.ts', 'v3/@claude-flow/cli/src/mcp-tools/guidance-tools.ts', 'v3/@claude-flow/guidance/docs/adrs/ADR-G001-guidance-control-plane.md', 'v3/implementation/adrs/ADR-045-guidance-system-v31-integration.md', 'v3/@claude-flow/guidance/docs/guides/getting-started.md'],
      keyUnits: ['@claude-flow/guidance', 'guidance-tools.ts', 'ADR-G001-guidance-control-plane.md'],
      keywords: ['guidance', 'control plane', 'enforce rules', 'CLAUDE.md', 'WASM kernel', 'policy enforcement'],
    }),
    makeCard({
      id: 'nv-ruflo-024',
      repo: 'ruflo',
      category: 'novice',
      slug: 'agenticow-copy-on-write-memory-branching-speculative',
      title: 'Speculative Agent Memory Branching & Instant Rollback (`AgenticOW` / Swarm Memory Branches)',
      capability: 'Copy-on-write memory checkpoints, diffs, lineage, speculation, and rollback without full DB copies',
      plainEnglish: 'Before letting an experimental agent refactor or ingest untrusted data into project memory, fork a Copy-on-Write branch (`AgenticOW`) in milliseconds with near-zero storage overhead, inspect the diff, promote only verified changes, or roll back instantly if the experiment goes wrong.',
      vsStatusQuo: 'Mutating a shared `.swarm/memory.db` in place means one bad run corrupts everyone’s memory, while copying full DBs per experiment wastes disk and time.',
      whatBreaksWithout: 'Risky speculative branches pollute long-term project memory with false conclusions.',
      intents: [
        'branch agent memory cleanly for speculative experiments and roll back bad writes',
        'diff and promote memory changes across agent branches without copying whole databases',
        'checkpoint memory before risky multi-agent runs',
      ],
      whenToUse: 'Use `agenticow_*` MCP tools (`agenticow_branch`, `checkpoint`, `diff`, `promote`, `rollback`, `speculate`) and `swarm-memory-branches.ts` for reversible memory experiments.',
      concreteSolution: '`docs/agenticow/findings.md`, `v3/@claude-flow/cli/src/mcp-tools/agenticow-tools.ts`, `v3/@claude-flow/cli/src/mcp-tools/agenticow-speculate-tools.ts`, `v3/@claude-flow/cli/src/services/swarm-memory-branches.ts`, `plugins/ruflo-rvf/README.md`.',
      boundaries: 'Check branch cleanup policy so stale speculative forks do not linger indefinitely.',
      targetPaths: ['v3/docs/adr/ADR-170-agenticow-cow-memory-substrate.md', 'v3/@claude-flow/cli/src/services/swarm-memory-branches.ts', 'v3/@claude-flow/cli/src/mcp-tools/agenticow-tools.ts', 'docs/agenticow/findings.md', 'plugins/ruflo-rvf/README.md', 'v3/@claude-flow/memory/GROUND_TRUTH.md'],
      keyUnits: ['agenticow-tools.ts', 'agenticow-speculate-tools.ts', 'swarm-memory-branches.ts'],
      keywords: ['AgenticOW', 'copy-on-write', 'memory branch', 'checkpoint', 'rollback', 'speculate', 'diff'],
    }),
    makeCard({
      id: 'nv-ruflo-025',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'context-delegation-budget-avoid-context-bloat',
      title: 'Stop Context Bloat: Bounded Delegation, Progressive Tool Discovery, `TokenOptimizer` & Compaction',
      capability: 'Delegated context reads (97.6% coordinator payload drop), progressive MCP discovery, TokenOptimizer, and compaction bridges',
      plainEnglish: 'Multi-agent setups often fail because loading hundreds of MCP schemas, huge `CLAUDE.md` files, and megabytes of raw search output floods the main LLM prompt—causing context rot, truncation, and bloated bills. Ruflo keeps prompts lean via bounded `delegateContextRead` (`ADR-521`/`522`, cutting coordinator payload ~97.6% on large analysis reads while returning cited facts), progressive MCP discovery (`ADR-112`), `TokenOptimizer`, and compaction snapshots (`ADR-051`).',
      vsStatusQuo: 'Forwarding raw tool logs and stuffing every rule + tool schema into the coordinator context triggers premature compaction and sky-high token bills.',
      whatBreaksWithout: 'Models lose track of the core objective ("context rot") and pay bloated input-token charges on every turn.',
      intents: [
        'prevent multi-agent workflows and MCP tools from bloating my main LLM context window',
        'delegate heavy file exploration cleanly while keeping cited source evidence',
        'understand whether bounded context delegation actually lowers total billed cost or adds overhead',
        'compress prompts and retrieve only task-relevant rules and tools progressively',
      ],
      whenToUse: 'Use `context-delegation.ts` (`delegateContextRead`), `@claude-flow/mcp` progressive discovery, `TokenOptimizer`, and `context-plan` whenever keeping coordinator prompts lean matters.',
      concreteSolution: '`v3/@claude-flow/cli/src/services/context-delegation.ts`, `docs/benchmarks/context-delegation.md` (300 paired samples: 97.6% coordinator reduction, +3.8% aggregate bytes), `v3/docs/adr/ADR-521-bounded-context-delegation.md`, `v3/docs/adr/ADR-522-mods-automatic-context-delegation.md`, `v3/@claude-flow/integration/src/token-optimizer.ts`, `v3/@claude-flow/cli/src/commands/context-plan.ts`.',
      boundaries: 'Per `docs/benchmarks/context-delegation.md`: coordinator byte reduction is NOT automatic billed dollar savings (total transport rises ~3.8% unless a cheaper worker runs cleanly); automatic interception remains `off` by default and live API savings remain gated on real provider runs.',
      targetPaths: ['v3/@claude-flow/cli/src/services/context-delegation.ts', 'docs/benchmarks/context-delegation.md', 'v3/docs/adr/ADR-521-bounded-context-delegation.md', 'v3/docs/adr/ADR-522-mods-automatic-context-delegation.md', 'v3/@claude-flow/integration/src/token-optimizer.ts', 'v3/@claude-flow/cli/src/commands/context-plan.ts', 'v3/@claude-flow/mcp/GROUND_TRUTH.md', 'v3/implementation/adrs/ADR-051-infinite-context-compaction-bridge.md'],
      keyUnits: ['context-delegation.ts', 'context-plan.ts', '@claude-flow/guidance', '@claude-flow/mcp', 'token-optimizer.ts'],
      keywords: ['context delegation', 'context window', 'token budget', 'context bloat', 'compaction', 'TokenOptimizer', 'progressive discovery', 'guidance'],
    }),
    makeCard({
      id: 'nv-ruflo-026',
      repo: 'ruflo',
      category: 'novice',
      slug: 'local-embeddings-hybrid-rrf-beir-retrieval',
      title: 'Local Embeddings (`@claude-flow/embeddings`) & Hybrid RRF Retrieval Benchmarks (`BEIR`)',
      capability: 'Multi-provider embeddings (local ONNX Transformers.js / OpenAI / hyperbolic) and BEIR-measured hybrid RRF retrieval',
      plainEnglish: 'Generate embeddings locally inside Ruflo using `@claude-flow/embeddings` (`Transformers.js` / ONNX, hyperbolic projections, smart chunking) with zero external API calls—and inspect real BEIR retrieval benchmarks (`ArguAna`, `NFCorpus`, `SciDocs`, `SciFact`) comparing BGE dense, Lucene BM25, hybrid RRF, and cross-encoder reranking.',
      vsStatusQuo: 'Relying blindly on one embedding provider or unmeasured cosine search misses exact terms and fails offline.',
      whatBreaksWithout: 'Semantic search fails silently in offline environments or misranks exact identifier queries.',
      intents: [
        'run local semantic embeddings inside Ruflo with zero OpenAI embedding API cost',
        'chunk documents cleanly and use hybrid BM25 + vector RRF + reranking',
        'see real measured BEIR retrieval benchmarks across dense, BM25, and hybrid RRF',
      ],
      whenToUse: 'Use `v3/@claude-flow/embeddings` for local/multi-provider embeddings and `docs/benchmarks/BEIR-MATRIX.md` when tuning hybrid retrieval quality.',
      concreteSolution: '`v3/@claude-flow/embeddings/GROUND_TRUTH.md`, `v3/@claude-flow/embeddings/src/embedding-service.ts`, `v3/@claude-flow/embeddings/README.md`, `v3/@claude-flow/cli/src/mcp-tools/embeddings-tools.ts`, `docs/benchmarks/BEIR-MATRIX.md`.',
      boundaries: 'If `@claude-flow/embeddings` isn’t installed or model cache is cold offline, `MemoryService` gracefully falls back to FTS5 keyword search (`docs/STATUS.md`).',
      targetPaths: ['v3/@claude-flow/embeddings/GROUND_TRUTH.md', 'v3/@claude-flow/embeddings/src/embedding-service.ts', 'docs/benchmarks/BEIR-MATRIX.md', 'v3/@claude-flow/cli/src/mcp-tools/embeddings-tools.ts', 'v3/@claude-flow/embeddings/README.md'],
      keyUnits: ['@claude-flow/embeddings', 'embedding-service.ts', 'BEIR-MATRIX.md'],
      keywords: ['embeddings', 'Transformers.js', 'ONNX', 'BEIR', 'hybrid RRF', 'rerank', 'chunking', 'hyperbolic'],
    }),
    makeCard({
      id: 'nv-ruflo-027',
      repo: 'ruflo',
      category: 'novice',
      slug: 'hive-mind-consensus-swarm-topologies-fault-tolerance',
      title: 'Hive-Mind Consensus, Swarm Topologies & Fault-Tolerant Multi-Agent Voting',
      capability: 'Hierarchical, mesh, ring, and adaptive topologies plus Raft/Byzantine/CRDT/Gossip consensus',
      plainEnglish: 'When multiple specialized agents disagree on an architecture change, security fix, or release decision, how do they reconcile? `@claude-flow/swarm` and the `hive-mind_*` tools organize agents into hierarchical, mesh, ring, or adaptive topologies and coordinate votes via ConsensusEngine protocols (Raft, Byzantine, Gossip, CRDT) so conflicting views resolve cleanly.',
      vsStatusQuo: 'Raw parallel prompts just output contradictory summaries and leave the human to manually reconcile them.',
      whatBreaksWithout: 'Agents contradict each other or accept a buggy majority without structured leader/consensus resolution.',
      intents: [
        'choose between hierarchical, mesh, ring, and adaptive swarm topologies',
        'resolve multi-agent disagreements with consensus voting (Raft, Byzantine, Hive-Mind)',
        'coordinate larger swarms cleanly with anti-drift Queen supervision',
      ],
      whenToUse: 'Use `hierarchical` topology (default) to prevent drift on coding tasks; use `hive-mind_*` consensus when explicit multi-agent voting/quorum is needed.',
      concreteSolution: '`v3/@claude-flow/swarm` (`GROUND_TRUTH.md`, `src/queen-coordinator.ts`, `README.md`, `src/consensus/raft.ts`, `src/consensus/byzantine.ts`), `v3/implementation/v3-migration/HIVE-MIND-MIGRATION.md`, `plugins/ruflo-swarm/README.md`, `v3/docs/adr/ADR-334-hierarchical-consensus-topology.md`.',
      boundaries: 'Per `docs/IMPROVEMENT-ROADMAP.md` Item 8 (#2030): `hive-mind_*` ConsensusEngine concurrency stress tests are still flagged for expanded multi-caller validation.',
      targetPaths: ['v3/@claude-flow/swarm/GROUND_TRUTH.md', 'v3/@claude-flow/swarm/src/queen-coordinator.ts', 'v3/@claude-flow/swarm/README.md', 'v3/implementation/v3-migration/HIVE-MIND-MIGRATION.md', 'v3/@claude-flow/swarm/src/consensus/raft.ts', 'v3/@claude-flow/swarm/src/consensus/byzantine.ts', 'plugins/ruflo-swarm/README.md', 'v3/docs/adr/ADR-334-hierarchical-consensus-topology.md'],
      keyUnits: ['@claude-flow/swarm', 'queen-coordinator.ts', 'plugins/ruflo-swarm', 'raft.ts'],
      keywords: ['hive-mind', 'consensus', 'Raft', 'Byzantine', 'swarm topologies', 'hierarchical', 'mesh', 'Queen'],
    }),
    makeCard({
      id: 'nv-ruflo-028',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'closed-loop-harness-flywheel-frozen-eval-replay-receipts',
      title: 'Evolve Agent Scaffolding Safely Without Regressing (`Flywheel`, Frozen Eval & Replay Receipts)',
      capability: 'Receipt-backed harness evolution with held-out frozen evaluation and rollback guarantees',
      plainEnglish: 'Skeptical rule #1 of agent optimization: better-sounding prompts often perform *worse* (`docs/ruflo-explained.md` §3). Ruflo’s harness flywheel tests candidate scaffolding, retry, and routing policy edits against a frozen held-out benchmark (`harness-frozen-eval.ts`) without changing foundation model weights, records deterministic replay receipts, and only promotes verified winners.',
      vsStatusQuo: 'Hand-tweaking agent prompts without frozen eval gates quietly breaks previously working cases.',
      whatBreaksWithout: 'Every prompt tweak fixes one bug while causing silent regressions across unrelated tasks.',
      intents: [
        'improve agent prompts and harness policies without changing foundation model weights',
        'require frozen benchmark proof and replayable receipts before promoting harness changes',
        'roll back bad harness policy updates deterministically',
      ],
      whenToUse: 'Use `harness-flywheel.ts`, `harness-frozen-eval.ts`, `harness-replay.ts`, and `harness-qualification.ts` when iterating on agent scaffolding.',
      concreteSolution: '`v3/@claude-flow/cli/src/services/harness-flywheel.ts`, `harness-frozen-eval.ts`, `harness-replay.ts`, `harness-qualification.ts`, and `v3/@claude-flow/cli/src/commands/harness.ts`.',
      boundaries: 'Candidate changes never self-promote or bypass frozen baseline gates (`CLAUDE.md` Concurrency and Authority Invariants).',
      targetPaths: ['v3/@claude-flow/cli/src/services/harness-flywheel.ts', 'v3/@claude-flow/cli/src/services/harness-frozen-eval.ts', 'v3/@claude-flow/cli/src/services/harness-replay.ts', 'v3/@claude-flow/cli/src/services/harness-qualification.ts', 'v3/@claude-flow/cli/src/commands/harness.ts'],
      keyUnits: ['harness-flywheel.ts', 'harness-frozen-eval.ts', 'harness-replay.ts', 'harness.ts'],
      keywords: ['flywheel', 'frozen eval', 'harness evolution', 'replay receipts', 'rollback', 'qualification'],
    }),
    makeCard({
      id: 'nv-ruflo-029',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'safe-rollout-reversibility-version-pinning-uninstall',
      title: 'Is Adopting Ruflo Safe & Reversible? (Version Pinning, Zero-File Trial & Clean Rollback)',
      capability: 'Reversible adoption paths, exact version pinning, deployment gates, and clean uninstallation',
      plainEnglish: 'Adopting an agent framework shouldn’t trap your repo. You can try Ruflo with zero repo files (`/plugin install ruflo-core@ruflo`), test `npx ruflo init --dry-run` first on a disposable branch, pin exact releases (`ruflo@3.38.23` or `/plugin install ruflo-core@0.1.0@ruflo`) so updates never surprise CI, and remove `.claude-flow/` cleanly anytime.',
      vsStatusQuo: 'Unpinned `@latest` hooks break silently mid-week, and invasive installers leave orphaned background daemons.',
      whatBreaksWithout: 'Teams hesitate to try orchestration tools because they fear irreversible workspace pollution or breaking builds.',
      intents: [
        'is adopting Ruflo reversible or will it lock my repo into custom plumbing',
        'how do I preview init changes safely and pin Ruflo versions for production stability',
        'manage releases and package deployments cleanly with @claude-flow/deployment',
      ],
      whenToUse: 'Use plugin-only trial or `init --dry-run` on a test branch first; pin exact versions in CI/hooks (`docs/ruflo-explained.md` §5).',
      concreteSolution: '`README.md` ("Two different install paths"), `docs/ruflo-explained.md` §4–5, `v3/@claude-flow/cli/src/commands/init.ts`, `v3/@claude-flow/deployment/GROUND_TRUTH.md`, `plugins/ruflo-core/README.md`.',
      boundaries: 'Review generated `.claude/`, `.claude-flow/`, and `CLAUDE.md` diffs before committing to shared branches (`docs/ruflo-explained.md` §6).',
      targetPaths: ['README.md', 'docs/ruflo-explained.md', 'v3/@claude-flow/cli/src/commands/init.ts', 'v3/@claude-flow/deployment/GROUND_TRUTH.md', 'plugins/ruflo-core/README.md', 'v3/@claude-flow/cli/src/commands/eject.ts'],
      keyUnits: ['init.ts', '@claude-flow/deployment', 'plugins/ruflo-core'],
      keywords: ['reversible', 'dry-run', 'pin versions', 'safe adoption', 'deployment', 'rollback', 'uninstall'],
    }),
    makeCard({
      id: 'nv-ruflo-030',
      repo: 'ruflo',
      category: 'novice',
      slug: 'domain-plugins-security-audit-code-intel-rure-prime-radiant',
      title: 'Specialized Plugins: Code Intelligence, Prime-Radiant Coherence, Security Audits & Static App Analysis (`ruRE`)',
      capability: 'Modular domain plugins for CVE/security scanning, Prime-Radiant math, code intel, and authorized binary/asar inspection',
      plainEnglish: 'Beyond core swarms and memory, Ruflo ships modular domain plugins you can opt into selectively: `ruflo-security-audit` for CVE & vulnerability checks, `v3/plugins/code-intelligence` and `prime-radiant` for structural coherence/code maps, `ruflo-rure` for authorized static inspection of local JS/Electron/asar/CUDA/WASM binaries, plus optional domain packs.',
      vsStatusQuo: 'Teams stitch together disconnected static analyzers, vulnerability scanners, and code mappers without shared memory.',
      whatBreaksWithout: 'Security findings and code maps stay siloed from the coding swarm.',
      intents: [
        'scan repositories for security vulnerabilities, CVEs, and unsafe patterns with Ruflo',
        'analyze authorized local Electron asar, JS, or binary apps with file and line evidence (ruRE)',
        'use Prime-Radiant coherence or code-intelligence plugins inside V3 swarms',
      ],
      whenToUse: 'Install only the specific domain plugin your task needs (`plugins/ruflo-security-audit`, `plugins/ruflo-rure`, `v3/plugins/code-intelligence`, `v3/plugins/prime-radiant`).',
      concreteSolution: '`plugins/ruflo-security-audit/README.md`, `plugins/ruflo-rure/README.md`, `v3/@claude-flow/cli/src/mcp-tools/rure-tools.ts`, `v3/plugins/code-intelligence/GROUND_TRUTH.md`, `v3/plugins/prime-radiant/GROUND_TRUTH.md`.',
      boundaries: 'Optional domain packs (`ruflo-market-data`, `ruflo-iot-cognitum`) are extensions, not prerequisites (`docs/ruflo-explained.md` §3). Use `ruflo-rure` strictly on local apps you are authorized to study.',
      targetPaths: ['plugins/ruflo-security-audit/README.md', 'plugins/ruflo-rure/README.md', 'v3/@claude-flow/cli/src/mcp-tools/rure-tools.ts', 'v3/plugins/code-intelligence/GROUND_TRUTH.md', 'v3/plugins/prime-radiant/GROUND_TRUTH.md'],
      keyUnits: ['ruflo-security-audit', 'ruflo-rure', 'rure-tools.ts', 'code-intelligence'],
      keywords: ['security audit', 'CVE', 'ruRE', 'asar', 'code intelligence', 'prime-radiant', 'plugins'],
    }),
    makeCard({
      id: 'nv-ruflo-031',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'agent-booster-zero-cost-wasm-codemods-and-router-tiers',
      title: 'Skip Expensive LLM Edits Completely With $0 AST Codemods (`Agent Booster`) & Centroid Routing',
      capability: 'Deterministic <1ms WASM AST code transforms plus Q-learning & centroid model routing',
      plainEnglish: 'Skeptical developers ask why a simple rename, `var`-to-`const`, type annotation, or error-handler wrap should even hit an expensive cloud LLM API. Ruflo’s Tier-1 Agent Booster runs deterministic AST code transforms locally at `$0` cost and ~1 ms latency, reserving Tier-2 Haiku and Tier-3 Sonnet/Opus strictly for genuine reasoning steps via `enhanced-model-router` and `q-learning-router`.',
      vsStatusQuo: 'Standard coding assistants burn full LLM round-trips and 1–3 seconds per file even for deterministic mechanical edits.',
      whatBreaksWithout: 'Large repo migrations and boilerplate fixes cost unnecessary API spend and hit rate limits.',
      intents: [
        'handle simple mechanical code transforms locally at zero LLM API cost',
        'route straightforward tasks to cheap fast models instead of always using frontier models',
        'benchmark deterministic codemods and tiered routing latency cleanly',
      ],
      whenToUse: 'Use `hooks_codemod` / `hooks_route` (`v3/implementation/adrs/ADR-026-agent-booster-model-routing.md`, `enhanced-model-router.ts`) for mechanical edits and tiered dispatch.',
      concreteSolution: '`v3/implementation/adrs/ADR-026-agent-booster-model-routing.md`, `v3/@claude-flow/cli/src/ruvector/enhanced-model-router.ts`, `v3/@claude-flow/cli/src/ruvector/q-learning-router.ts`, `v3/@claude-flow/cli/scripts/benchmark-codemods.mjs`, `plugins/ruflo-cost-tracker/docs/adrs/0002-agentic-flow-and-agent-booster-integration.md`.',
      boundaries: 'Deterministic AST codemods handle structural transforms; non-trivial business logic still routes up to Tier 2/3 LLMs.',
      targetPaths: ['v3/implementation/adrs/ADR-026-agent-booster-model-routing.md', 'v3/@claude-flow/cli/src/ruvector/enhanced-model-router.ts', 'v3/@claude-flow/cli/src/ruvector/q-learning-router.ts', 'v3/@claude-flow/cli/scripts/benchmark-codemods.mjs', 'plugins/ruflo-cost-tracker/docs/adrs/0002-agentic-flow-and-agent-booster-integration.md'],
      keyUnits: ['enhanced-model-router.ts', 'q-learning-router.ts', 'ADR-026-agent-booster-model-routing.md'],
      keywords: ['Agent Booster', 'codemods', 'zero cost', '$0', 'enhanced-model-router', 'centroid', 'Q-learning', 'AST'],
    }),
    makeCard({
      id: 'nv-ruflo-032',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'context-compaction-token-optimizer-survivable-long-runs',
      title: 'Survive Context Compaction & Session Resets Without Losing Plans (`compact-snapshots`, `ADR-505`, `TokenOptimizer`)',
      capability: 'Pre-compaction workspace snapshots, post-compaction state reload, context compression, and token optimization',
      plainEnglish: 'Long Claude Code / agent sessions eventually hit context limits and auto-compact—often wiping out active file lists, rules, open goals, and work-in-progress state. Ruflo takes an explicit pre-compaction snapshot and reloads structured state immediately afterward (`ADR-505`, `compact-snapshots.ts`, `ADR-051`), while `TokenOptimizer` and `message-compressor.ts` trim bloated swarm chatter.',
      vsStatusQuo: 'When context compacts or resets in plain chat sessions, agents suffer sudden amnesia and burn extra tokens re-reading files from scratch.',
      whatBreaksWithout: 'Mid-session compaction erases active task plans, causes repeated duplicate work, and drops project constraints.',
      intents: [
        'stop context compaction or window resets from wiping out active plans and session state',
        'snapshot and reload vital coding context cleanly across long sessions or restarts',
        'compress swarm messages and reduce redundant prompt token bloat automatically',
      ],
      whenToUse: 'Use `compact-snapshots` (`plugins/ruflo-mods`, `ADR-505`), `ADR-051` compaction bridge, `TokenOptimizer`, and `message-compressor` on long sessions and multi-agent runs.',
      concreteSolution: '`v3/docs/adr/ADR-505-compaction-snapshot-and-reload.md`, `v3/@claude-flow/cli/src/mods/compact-snapshots.ts`, `plugins/ruflo-mods/hooks/compact-snapshot/index.ts`, `v3/implementation/adrs/ADR-051-infinite-context-compaction-bridge.md`, `v3/@claude-flow/integration/src/token-optimizer.ts`, `v3/@claude-flow/cli/src/swarm/message-compressor.ts`.',
      boundaries: 'Compaction snapshots store concise structured state rather than unbounded raw conversation logs.',
      targetPaths: ['v3/docs/adr/ADR-505-compaction-snapshot-and-reload.md', 'v3/@claude-flow/cli/src/mods/compact-snapshots.ts', 'plugins/ruflo-mods/hooks/compact-snapshot/index.ts', 'v3/implementation/adrs/ADR-051-infinite-context-compaction-bridge.md', 'v3/@claude-flow/integration/src/token-optimizer.ts', 'v3/@claude-flow/cli/src/swarm/message-compressor.ts'],
      keyUnits: ['compact-snapshots.ts', 'ADR-505-compaction-snapshot-and-reload.md', 'token-optimizer.ts', 'message-compressor.ts'],
      keywords: ['compaction', 'session reset', 'context loss', 'TokenOptimizer', 'compact-snapshots', 'message-compressor', 'ADR-505', 'ADR-051'],
    }),
    makeCard({
      id: 'nv-ruflo-033',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'quality-sweep-no-mock-honesty-and-benchmark-integrity',
      title: 'Separating Real Shipped Code From Hype: Quality Sweep, Benchmark Integrity & Witness Proofs',
      capability: 'Repo-wide stub/placeholder audit, reproducible benchmark integrity (ADR-169), and Ed25519 witness receipts',
      plainEnglish: 'Any skeptical engineer reviewing a large agent codebase asks: are these features real or just mocked placeholders and inflated benchmarks? Ruflo documents its exact `1999 passing | 46 skipped` test baseline in `docs/QUALITY-SWEEP.md`, calls out every stub/deferred item transparently in `docs/IMPROVEMENT-ROADMAP.md` & `docs/STATUS.md`, enforces honest benchmark rules (`ADR-169`, `BEIR-MATRIX.md`, `longmemeval`), and signs runtime artifacts via witness receipts.',
      vsStatusQuo: 'Marketing READMEs rarely admit which tests are skipped, which stubs exist, or how retrieval benchmarks actually compare.',
      whatBreaksWithout: 'Teams mistake unimplemented placeholders or synthetic scores for production-proven capabilities.',
      intents: [
        'audit whether Ruflo claims are real shipped code or mocked placeholders and hype',
        'check real test baselines, known skipped suites, and honest open roadmap gaps',
        'inspect reproducible retrieval and long-memory benchmarks (BEIR, LongMemEval, ADR-169)',
      ],
      whenToUse: 'Inspect `docs/QUALITY-SWEEP.md`, `docs/STATUS.md`, `docs/IMPROVEMENT-ROADMAP.md`, and `v3/docs/adr/ADR-169-benchmark-reporting-integrity-standard.md` before adopting in production.',
      concreteSolution: '`docs/QUALITY-SWEEP.md`, `docs/STATUS.md`, `docs/IMPROVEMENT-ROADMAP.md`, `v3/docs/adr/ADR-169-benchmark-reporting-integrity-standard.md`, `docs/benchmarks/BEIR-MATRIX.md`, `v3/docs/spec/witness-receipt-contract.md`.',
      boundaries: 'Per `docs/IMPROVEMENT-ROADMAP.md`: always check whether specific optional plugins or source-only checkouts require build/dist artifacts (#2047) or live API keys (#2125).',
      targetPaths: ['docs/QUALITY-SWEEP.md', 'docs/STATUS.md', 'docs/IMPROVEMENT-ROADMAP.md', 'v3/docs/adr/ADR-169-benchmark-reporting-integrity-standard.md', 'v3/docs/spec/witness-receipt-contract.md', 'docs/benchmarks/BEIR-MATRIX.md'],
      keyUnits: ['docs/QUALITY-SWEEP.md', 'docs/IMPROVEMENT-ROADMAP.md', 'ADR-169-benchmark-reporting-integrity-standard.md'],
      keywords: ['quality sweep', 'placeholder', 'mocked', 'test baseline', 'honesty', 'ADR-169', 'witness', 'benchmark integrity'],
    }),
    makeCard({
      id: 'nv-ruflo-034',
      repo: 'ruflo',
      category: 'novice',
      slug: 'portable-rvf-memory-and-managed-memory-scaling',
      title: 'Portable `.rvf` Knowledge Stores & Managed Memory Inside Ruflo (`ruflo-rvf`)',
      capability: 'Zero-server RVF vector storage, COW snapshots, and managed multi-project memory bridge',
      plainEnglish: 'Store Ruflo’s project memory and retrieval knowledge inside single-file `.rvf` binary containers with zero external Docker or Postgres servers (`plugins/ruflo-rvf`), queryable via `docs/recipes/rvf-mcp-search.md`, and coordinated cleanly across repositories through `memory-bridge` and `managed-memory-worker`.',
      vsStatusQuo: 'Running separate PostgreSQL/Docker vector databases for every local coding project creates heavy ops friction.',
      whatBreaksWithout: 'Engineers abandon shared memory because keeping database daemons running per project breaks onboarding.',
      intents: [
        'store Ruflo semantic knowledge in portable zero-daemon RVF files',
        'scale project memory cleanly across multiple repositories without external database infrastructure',
        'bridge sql.js, AgentDB, and RVF retrieval seamlessly inside Ruflo',
      ],
      whenToUse: 'Use `plugins/ruflo-rvf`, `v3/@claude-flow/memory` (`rvf-backend.ts`), `v3/@claude-flow/cli/src/commands/appliance.ts`, and `docs/recipes/rvf-mcp-search.md` when packaging portable knowledge or multi-repo memory.',
      concreteSolution: '`plugins/ruflo-rvf/README.md`, `v3/@claude-flow/memory/src/rvf-backend.ts`, `v3/@claude-flow/memory/src/rvf-migration.ts`, `v3/@claude-flow/cli/src/appliance/rvfa-builder.ts`, `v3/@claude-flow/memory/GROUND_TRUTH.md`, `docs/recipes/rvf-mcp-search.md`, `v3/implementation/adrs/ADR-057-rvf-native-storage-backend.md`, `v3/implementation/adrs/ADR-058-self-contained-ruflo-rvf-appliance.md`.',
      boundaries: 'Keep project checkpoints in `<project>/.swarm/memory.db` and reserve `.rvf` files for vector/KB artifacts (`CLAUDE.md`).',
      targetPaths: ['v3/@claude-flow/memory/src/rvf-backend.ts', 'plugins/ruflo-rvf/README.md', 'v3/@claude-flow/memory/GROUND_TRUTH.md', 'plugins/ruflo-rvf/.claude-plugin/plugin.json', 'docs/recipes/rvf-mcp-search.md', 'v3/implementation/adrs/ADR-057-rvf-native-storage-backend.md', 'v3/implementation/adrs/ADR-058-self-contained-ruflo-rvf-appliance.md', 'v3/@claude-flow/memory/src/rvf-migration.ts'],
      keyUnits: ['plugins/ruflo-rvf', 'rvf-backend.ts', 'rvfa-builder.ts', '@claude-flow/memory'],
      keywords: ['ruflo-rvf', 'RVF', 'rvfa', 'portable memory', 'memory-bridge', 'rvf-backend', 'zero daemon'],
    }),
    makeCard({
      id: 'nv-ruflo-035',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'zero-compile-sqljs-fallback-better-sqlite3-node-compat',
      title: 'Zero C++ Build Errors Across Node 20–26: Automatic `sql.js` Fallback vs `better-sqlite3`',
      capability: 'Cross-Node SQLite compatibility without native C++ compiler toolchains',
      plainEnglish: 'Many developers hesitate to try Node.js memory tools because `better-sqlite3` native C++ compilation breaks across Node versions or missing Xcode/GCC toolchains. Ruflo provides `DatabaseProvider` + `SqlJsBackend` (`sqljs-backend.ts`) alongside `memory-initializer.ts`, `shared-sqlite.ts`, and `ADR-086` overrides—so `.swarm/memory.db` works cleanly across Node 20–26 and Windows even when native addons cannot compile.',
      vsStatusQuo: 'Native-only SQLite packages fail `npm install` on fresh CI containers, Windows, or newer Node releases without build tools.',
      whatBreaksWithout: 'Developers hit fatal `node-gyp` build errors before running a single command.',
      intents: [
        'avoid better-sqlite3 native C++ build errors on newer Node.js versions',
        'fall back gracefully to pure JavaScript sql.js memory storage without build tools',
        'share one SQLite handle safely across AgentDB and CLI without duplicate native module copies',
      ],
      whenToUse: 'Works out of the box in `v3/@claude-flow/memory` (`database-provider.ts` / `sqljs-backend.ts`) and `v3/@claude-flow/cli/src/memory`; inspect with `npx ruflo doctor`.',
      concreteSolution: '`v3/@claude-flow/memory/src/sqljs-backend.ts`, `v3/@claude-flow/memory/src/database-provider.ts`, `v3/@claude-flow/cli/src/memory/memory-initializer.ts`, `v3/@claude-flow/cli/src/memory/shared-sqlite.ts`, `v3/implementation/research/sqljs-implementation-guide.md`, `v3/docs/adr/ADR-086-silent-fallback-and-bootstrap.md`, `scripts/audit-better-sqlite3-override.mjs`.',
      boundaries: 'If native `better-sqlite3` is unavailable, WASM `sql.js` handles persistence with zero C++ build requirements.',
      targetPaths: ['v3/@claude-flow/memory/src/sqljs-backend.ts', 'v3/@claude-flow/memory/src/database-provider.ts', 'v3/@claude-flow/cli/src/memory/memory-initializer.ts', 'v3/@claude-flow/cli/src/memory/shared-sqlite.ts', 'v3/@claude-flow/memory/GROUND_TRUTH.md', 'v3/docs/adr/ADR-086-silent-fallback-and-bootstrap.md', 'v3/implementation/research/sqljs-implementation-guide.md', 'scripts/audit-better-sqlite3-override.mjs'],
      keyUnits: ['sqljs-backend.ts', 'database-provider.ts', 'memory-initializer.ts', 'shared-sqlite.ts'],
      keywords: ['better-sqlite3', 'sql.js', 'node-gyp', 'Node.js', 'fallback', 'ADR-086', 'build error', 'database-provider'],
    }),
    makeCard({
      id: 'nv-ruflo-036',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'plugin-marketplace-trust-userconfig-secrets-supply-chain',
      title: 'Plugin Security & Supply Chain: Scoped Secrets (`userConfig`), Hook Scanning & Package Provenance',
      capability: 'Marketplace signing/scan gates, non-.env secret isolation, SessionStart hook scanning, and CVE hygiene',
      plainEnglish: 'Skeptical of installing third-party AI plugins or exposing `.env` API keys to hook scripts? Ruflo enforces `modTrust` marketplace signature checks & `settings-risk-scanner` against malicious `SessionStart` hooks and unsafe tool allowlists, isolates plugin secrets via `userConfig` (`sensitive: true`, `ADR-506`), verifies npm release provenance (`ADR-545`), and runs `mcp-scan` + Socket baseline monitoring.',
      vsStatusQuo: 'Most plugin ecosystems execute unverified community hook scripts with full shell permissions and read plaintext keys out of shared process environments.',
      whatBreaksWithout: 'Malicious plugin hooks hijack agent sessions on boot, weak command denylists get bypassed, or plugins exfiltrate `.env` API keys.',
      intents: [
        'verify third-party plugins and marketplace hooks are signed and scanned before execution',
        'keep API secrets out of plain .env files and insecure environment variables',
        'audit supply-chain provenance, Socket baselines, and CVE posture in Ruflo',
        'protect coding agent settings from malicious SessionStart hooks and allowlist bypasses',
      ],
      whenToUse: 'Review `ADR-509` (`modTrust`), `ADR-506` (`userConfig` secrets), `ADR-545` (supply-chain provenance), and `.github/supply-chain/README.md` before trusting third-party plugins.',
      concreteSolution: '`v3/docs/adr/ADR-506-plugin-userconfig-secrets.md`, `v3/docs/adr/ADR-509-plugin-trust-signing-and-scan.md`, `v3/docs/adr/ADR-545-supply-chain-provenance-and-pinning.md`, `.github/supply-chain/README.md`, `docs/security/socket-baseline.md`, `v3/docs/adr/ADR-165-security-cve-posture-review.md`, `v3/docs/adr/ADR-166-mcp-bridge-unauthenticated-rce-remediation.md`.',
      boundaries: 'Never commit secrets or `.env` files, and always inspect third-party marketplace manifests and network permissions manually (`ADR-509`).',
      targetPaths: ['v3/docs/adr/ADR-506-plugin-userconfig-secrets.md', 'v3/docs/adr/ADR-509-plugin-trust-signing-and-scan.md', 'v3/docs/adr/ADR-545-supply-chain-provenance-and-pinning.md', '.github/supply-chain/README.md', 'docs/security/socket-baseline.md', 'v3/docs/adr/ADR-165-security-cve-posture-review.md', 'v3/docs/adr/ADR-166-mcp-bridge-unauthenticated-rce-remediation.md', 'plugins/ruflo-mods/README.md'],
      keyUnits: ['ADR-506-plugin-userconfig-secrets.md', 'ADR-509-plugin-trust-signing-and-scan.md', 'ADR-545-supply-chain-provenance-and-pinning.md', '.github/supply-chain'],
      keywords: ['plugin trust', 'userConfig', 'secrets', 'supply chain', 'provenance', 'SessionStart', 'settings-risk-scanner', 'CVE', 'Socket'],
    }),
    makeCard({
      id: 'nv-ruflo-037',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'ruflo-mods-lightweight-in-process-function-hooks',
      title: 'Lightweight Claude Code Mods (`ruflo-mods`): In-Process Function Hooks Without Heavy Daemons',
      capability: 'Zero-daemon in-process function hooks in Claude Code (>=2.1.287) with safe incremental opt-in',
      plainEnglish: 'Worried Ruflo needs heavy background daemons or subprocess startup latency on every hook event? `ruflo-mods` runs as lightweight in-process JavaScript function hooks (`ADR-404`) inside modern Claude Code sessions—merging cleanly via `ruflo init upgrade --mods` without overwriting your custom settings, powering compaction carry-over, cost ladders, and Project Anatole supervision.',
      vsStatusQuo: 'Subprocess shell hooks spawn Node processes repeatedly on every tool event, adding latency and fragile glue scripts.',
      whatBreaksWithout: 'Engineers skip helpful guardrails and compaction protection because spawning external daemons feels too heavyweight.',
      intents: [
        'use lightweight in-process hooks instead of heavy background daemons',
        'enable Ruflo function hooks cleanly without overwriting existing Claude Code settings',
        'combine mods with Project Anatole safety watchdog and compaction snapshots',
      ],
      whenToUse: 'Use `plugins/ruflo-mods` (`ruflo mods install` / `ruflo init upgrade --mods`) on Claude Code >= 2.1.287.',
      concreteSolution: '`plugins/ruflo-mods/README.md`, `v3/docs/adr/ADR-404-claude-code-mods-function-hooks.md`, `v3/@claude-flow/cli/src/commands/mods.ts`, `v3/docs/adr/ADR-491-ruflo-mods-host-integration-claude-and-codex.md`, `v3/docs/adr/ADR-522-mods-automatic-context-delegation.md`, `plugins/ruflo-protector/README.md`.',
      boundaries: 'Because function hooks run in-process under your client permissions, always inspect mod scopes (`ADR-450` threat model). `ADR-491` notes Codex adapter support stays narrower than Claude Code.',
      targetPaths: ['plugins/ruflo-mods/README.md', 'v3/docs/adr/ADR-404-claude-code-mods-function-hooks.md', 'v3/@claude-flow/cli/src/commands/mods.ts', 'v3/docs/adr/ADR-491-ruflo-mods-host-integration-claude-and-codex.md', 'v3/docs/adr/ADR-522-mods-automatic-context-delegation.md', 'plugins/ruflo-protector/README.md'],
      keyUnits: ['plugins/ruflo-mods', 'mods.ts', 'ADR-404-claude-code-mods-function-hooks.md'],
      keywords: ['ruflo-mods', 'function hooks', 'zero daemon', 'in-process', 'ADR-404', 'Project Anatole'],
    }),
    makeCard({
      id: 'nv-ruflo-038',
      repo: 'ruflo',
      category: 'novice',
      slug: 'automated-testgen-agentic-qe-verification',
      title: 'Automated Test Generation, Agentic QE Verification & Anti-Hallucination QA (`ruflo-testgen`)',
      capability: 'Risk-weighted test generation, Agentic QE quality gates, test intelligence, and live verification discipline',
      plainEnglish: 'AI coding agents frequently claim "done" with superficial smoke checks or broken mocks. Ruflo separates implementation from verification using `@claude-flow/testing`, `plugins/ruflo-testgen`, `v3/plugins/test-intelligence`, and Agentic QE (`ADR-030`)—prioritizing coverage gaps, validating real assertions instead of trivial `expect(true)` tests, and cross-checking baseline metrics.',
      vsStatusQuo: 'Letting the same coding prompt approve its own unverified patches lets subtle regressions and stubbed tests slip into main.',
      whatBreaksWithout: 'Test suites report green while core error paths, edge cases, and real integrations remain completely untested.',
      intents: [
        'automatically find untested code paths and generate meaningful regression tests',
        'separate QA verification from implementation so agents prove code actually runs',
        'integrate Agentic QE quality gates and risk-weighted test intelligence cleanly',
      ],
      whenToUse: 'Use `plugins/ruflo-testgen`, `v3/@claude-flow/testing`, and `v3/plugins/test-intelligence` before merging non-trivial features.',
      concreteSolution: '`plugins/ruflo-testgen/README.md`, `v3/@claude-flow/testing/GROUND_TRUTH.md`, `v3/@claude-flow/cli/src/mcp-tools/testgen-tools.ts`, `v3/implementation/adrs/ADR-030-agentic-qe-integration.md`, `v3/plugins/test-intelligence/GROUND_TRUTH.md`, `docs/QUALITY-SWEEP.md`, `verification/CAPABILITIES.md`.',
      boundaries: 'Never trust generated tests until you execute the actual test runner and inspect real failing/passing output (`docs/ruflo-explained.md` §3).',
      targetPaths: ['plugins/ruflo-testgen/README.md', 'v3/@claude-flow/testing/GROUND_TRUTH.md', 'v3/@claude-flow/cli/src/mcp-tools/testgen-tools.ts', 'v3/implementation/adrs/ADR-030-agentic-qe-integration.md', 'v3/plugins/test-intelligence/GROUND_TRUTH.md', 'docs/QUALITY-SWEEP.md', 'verification/CAPABILITIES.md'],
      keyUnits: ['plugins/ruflo-testgen', '@claude-flow/testing', 'testgen-tools.ts', 'test-intelligence'],
      keywords: ['ruflo-testgen', 'Agentic QE', 'test generation', 'coverage gaps', 'TDD', 'verification', 'quality gates'],
    }),
    makeCard({
      id: 'nv-ruflo-039',
      repo: 'ruflo',
      category: 'skeptical_value',
      slug: 'why-agentdb-vector-search-instead-of-plain-grep-ripgrep',
      title: 'Why Use AgentDB Vector Search + Hybrid RRF Instead of Plain `grep` / `ripgrep` or Markdown Notes?',
      capability: 'Benchmarked hybrid BGE + BM25 RRF retrieval (BEIR) and verified AgentDB HNSW over keyword-only grep',
      plainEnglish: 'Fair skeptical question: `grep` / `ripgrep` is instant on exact symbol names, so why bother with `AgentDB` vectors? Keyword grep fails when you describe a problem conceptually ("prevent runaway token loops") rather than knowing the exact internal identifier (`ADR-097` or `TokenOptimizer`). Ruflo combines BM25/exact lookup with HNSW semantic vectors + reranking (`BEIR-MATRIX.md`), verified cleanly in `AGENTDB-HNSW-4249-VERIFICATION.md`—improving recall over BM25/grep alone.',
      vsStatusQuo: 'Pure `grep`/`ripgrep` or raw markdown files miss conceptual matches and synonyms, while pure embeddings miss exact identifiers.',
      whatBreaksWithout: 'Agents waste repeated full-repo searches guessing filenames or re-inventing existing code they failed to grep.',
      intents: [
        'why bother with AgentDB vector HNSW memory if ripgrep and markdown files are simpler',
        'see measured BEIR retrieval benchmarks comparing BM25 keyword search vs hybrid RRF',
        'verify whether AgentDB HNSW retrieval wiring actually works without throwing controller errors',
      ],
      whenToUse: 'Use `grep`/exact lookup for exact identifiers, and `AgentDB` (`agentdb-backend.ts`) hybrid semantic + keyword retrieval when phrasing differs from symbol names.',
      concreteSolution: '`docs/benchmarks/BEIR-MATRIX.md` (measured BEIR nDCG@10 vs BM25 baseline), `v3/@claude-flow/memory/docs/AGENTDB-HNSW-4249-VERIFICATION.md`, `v3/@claude-flow/memory/src/agentdb-backend.ts`, `v3/@claude-flow/memory/GROUND_TRUTH.md`, `v3/docs/adr/ADR-341-multi-signal-memory-retrieval.md`, `v3/docs/adr/ADR-089-three-dataset-beir-and-upstream.md`, `CHANGELOG.md`.',
      boundaries: 'Vector search still misses rare exact identifiers unless paired with lexical/BM25 matching—and always measure retrieval quality rather than trusting raw cosine similarity (`docs/benchmarks/BEIR-MATRIX.md`).',
      targetPaths: ['docs/benchmarks/BEIR-MATRIX.md', 'v3/@claude-flow/memory/docs/AGENTDB-HNSW-4249-VERIFICATION.md', 'v3/@claude-flow/memory/GROUND_TRUTH.md', 'v3/@claude-flow/memory/src/agentdb-backend.ts', 'v3/docs/adr/ADR-341-multi-signal-memory-retrieval.md', 'v3/docs/adr/ADR-089-three-dataset-beir-and-upstream.md', 'CHANGELOG.md', 'docs/IMPROVEMENT-ROADMAP.md'],
      keyUnits: ['docs/benchmarks/BEIR-MATRIX.md', 'AGENTDB-HNSW-4249-VERIFICATION.md', 'agentdb-backend.ts', '@claude-flow/memory'],
      keywords: ['grep', 'ripgrep', 'AgentDB', 'HNSW', 'BEIR', 'hybrid RRF', 'BM25', 'markdown notes', 'semantic search'],
    }),
    makeCard({
      id: 'nv-ruflo-040',
      repo: 'ruflo',
      category: 'novice',
      slug: 'aimds-aidefence-inbound-outbound-ai-guardrail',
      title: 'AIMDS & `AIDefence`: Inbound Prompt-Injection Defense & Outbound Secret/PII Screening',
      capability: 'AI Manipulation Defense System (@claude-flow/aidefence) protecting LLM boundaries in both directions',
      plainEnglish: 'AIMDS (AI Manipulation Defense System, shipped as `@claude-flow/aidefence`) acts as a two-way security boundary around every user-facing AI surface. On the way in, it checks user text and untrusted fetched documents for prompt-injection and jailbreak attempts (`isSafe()`, `checkThreats()`); on the way out, it screens model replies and memory writes for leaked PII, API keys, and tokens.',
      vsStatusQuo: 'System prompts alone are routinely overridden by malicious inputs, and guarding only inputs still lets models echo secrets out.',
      whatBreaksWithout: 'Public chatbots, web-browsing agents, and shared memory stores remain exposed to jailbreak hijacks and credential leaks.',
      intents: [
        'protect an LLM app against prompt injection, jailbreaks, and untrusted web text',
        'screen AI outputs and memory writes for leaked secrets and PII with AIMDS',
        'wire @claude-flow/aidefence createAIDefence into middleware and MCP gates',
      ],
      whenToUse: 'Use `@claude-flow/aidefence` (`v3/@claude-flow/aidefence`, `plugins/ruflo-aidefence`) on every LLM surface exposed to untrusted users or third-party pages.',
      concreteSolution: '`v3/@claude-flow/aidefence/GROUND_TRUTH.md`, `plugins/ruflo-aidefence/README.md`, `v3/@claude-flow/cli/src/security/builtin-aidefence.ts`, `v3/docs/adr/ADR-346-multi-layer-agent-security.md`.',
      boundaries: 'AIMDS complements OS sandboxing, scoped tokens, and authorization gates rather than replacing them (`SECURITY.md`).',
      targetPaths: [
        'v3/@claude-flow/aidefence/GROUND_TRUTH.md',
        'plugins/ruflo-aidefence/README.md',
        'v3/@claude-flow/cli/src/security/builtin-aidefence.ts',
        'v3/@claude-flow/security/GROUND_TRUTH.md',
        'v3/docs/adr/ADR-346-multi-layer-agent-security.md',
      ],
      keyUnits: ['v3/@claude-flow/aidefence', '@claude-flow/aidefence', 'builtin-aidefence.ts'],
      keywords: ['AIMDS', 'AIDefence', 'prompt injection', 'jailbreak', 'PII screening', 'security guardrail', '@claude-flow/aidefence'],
    }),
  ];

  return [...ruvectorCards, ...rufloCards];
}

function buildEcosystemCards(storePathsByRepo) {
  const candidates = [
    makeCard({
      id: 'nv-agentdb-001',
      repo: 'agentdb',
      category: 'novice',
      slug: 'agentdb-cognitive-memory-causal-episodes-vs-rvf',
      title: 'AgentDB Cognitive Database: Persistent Agent Episodes, Causal Memory & Backends (`agentdb`)',
      capability: 'Structured episodic memory, causal reasoning graphs, skills, and GNN-augmented recall across sessions',
      plainEnglish: 'AgentDB gives AI agents structured long-term memory that survives restarts—storing episodic experiences, causal cause-and-effect chains, reusable skills, and explainable recall receipts rather than flat undifferentiated text blobs. Alongside RVF (which packages portable binary vector collections), AgentDB tracks operational agent history and relational memory backends.',
      vsStatusQuo: 'Stateless session transcripts forget past mistakes on reset, and bare cosine search returns chunks with no causal explanation.',
      whatBreaksWithout: 'Agents repeat solved failures every morning and cannot justify which prior observation triggered a decision.',
      intents: [
        'persist structured agent episodes, learned skills, and causal relationships across sessions',
        'compare AgentDB cognitive state vs portable binary RVF vector files',
        'explain why specific agent memories were recalled during reasoning',
      ],
      whenToUse: 'Use `agentdb` whenever agents need durable episodic memory, causal links, skill libraries, and cross-session continuity.',
      concreteSolution: '`README.md`, `docs/architecture/BACKENDS.md`, `docs/architecture/GNN_LEARNING.md`, `docs/architecture/MCP_TOOLS.md`, `src/backends/README.md`.',
      boundaries: 'Pair AgentDB structured records with a real semantic embedder rather than synthetic hash fallback (`docs/architecture/BACKENDS.md`).',
      targetPaths: ['README.md', 'docs/architecture/BACKENDS.md', 'docs/architecture/GNN_LEARNING.md', 'docs/architecture/MCP_TOOLS.md', 'src/backends/README.md'],
      keyUnits: ['agentdb', 'BACKENDS.md', 'GNN_LEARNING.md'],
      keywords: ['AgentDB', 'episodic memory', 'causal graph', 'explainable recall', 'GNN', 'persistent memory'],
    }),
    makeCard({
      id: 'nv-metaharness-001',
      repo: 'metaharness',
      category: 'novice',
      slug: 'metaharness-2-stage-routing-darwin-harness-factory',
      title: 'MetaHarness: 2-Stage Cost Routing, Cache Protection & Darwin Harness Evolution (`metaharness`)',
      capability: 'Harness generator, cheap-first failure-escalating routing, prompt-cache preservation, and replayable Darwin flywheel evolution',
      plainEnglish: 'MetaHarness treats AI scaffolding itself as a testable artifact: it generates custom host-agnostic harnesses, keeps developer prompt-cache prefixes warm, routes easy requests to cheap fast models (escalating to frontier models only on failed verification checks), and tests Darwin scaffolding mutations against frozen benchmarks with replayable evidence.',
      vsStatusQuo: 'Teams hardcode top-tier models for trivial work and tweak prompts without held-out regression checks.',
      whatBreaksWithout: 'Token budgets burn rapidly on routine steps and prompt edits quietly degrade behavior elsewhere.',
      intents: [
        'route easy requests to cheap models and escalate only when checks fail',
        'evolve agent harness scaffolding safely behind replayable frozen benchmarks',
        'audit agent harness readiness and generate host-portable configurations',
      ],
      whenToUse: 'Use `metaharness` / `agent-harness-generator` when optimizing model cost-vs-quality, prompt caching, and benchmarked harness generation.',
      concreteSolution: '`README.md`, `docs/ARCHITECTURE.md`, `docs/visual-walkthrough.md`, `packages/agent-harness-generator-lib/README.md`.',
      boundaries: 'Darwin candidates cannot promote themselves or expand their safety bounds without benchmark proof (`docs/ARCHITECTURE.md`).',
      targetPaths: ['README.md', 'docs/ARCHITECTURE.md', 'docs/visual-walkthrough.md', 'packages/agent-harness-generator-lib/README.md'],
      keyUnits: ['metaharness', 'agent-harness-generator-lib', 'docs/ARCHITECTURE.md'],
      keywords: ['MetaHarness', 'model routing', 'escalation', 'Darwin', 'prompt cache', 'harness factory', 'flywheel'],
    }),
    makeCard({
      id: 'nv-qudag-001',
      repo: 'qudag',
      category: 'novice',
      slug: 'qudag-quantum-resistant-dag-anonymous-routing',
      title: 'QuDAG: Quantum-Resistant DAG Communication & Post-Quantum Crypto (`ML-KEM`, `ML-DSA`)',
      capability: 'Post-quantum encrypted, multi-hop anonymous agent messaging built on DAG consensus and ML-KEM/ML-DSA',
      plainEnglish: 'QuDAG protects agent-to-agent and peer-to-peer mesh traffic even against future quantum computers capable of breaking RSA or classic elliptic curves. It pairs NIST post-quantum primitives (`ML-KEM` key encapsulation and `ML-DSA` signatures) with DAG-ordered messaging and anonymous multi-hop onion routing.',
      vsStatusQuo: 'Standard TLS/RSA handshakes and clear-header queues expose metadata and remain vulnerable to harvest-now-decrypt-later quantum threats.',
      whatBreaksWithout: 'Sensitive distributed agent meshes leak communication patterns or lose cryptographic confidentiality long-term.',
      intents: [
        'secure distributed agent messaging against future quantum attacks using ML-KEM and ML-DSA',
        'route agent and node traffic anonymously with multi-hop privacy and DAG ordering',
        'check implementation status of QuDAG cryptography and DAG modules cleanly',
      ],
      whenToUse: 'Explore `qudag` (`core/crypto`, `core/dag`) when researching post-quantum cryptography and anonymous peer-to-peer agent routing.',
      concreteSolution: '`README.md`, `CLAUDE.md`, `core/crypto/README.md`, `core/crypto/docs/ML-KEM.md`, `core/crypto/docs/ML_DSA_IMPLEMENTATION.md`, `core/dag/MODULE_STATUS.md`.',
      boundaries: 'Per `README.md`: QuDAG v2 branch explicitly labels release status as an engineering preview rather than production-qualified.',
      targetPaths: ['README.md', 'CLAUDE.md', 'core/crypto/README.md', 'core/crypto/docs/ML-KEM.md', 'core/crypto/docs/ML_DSA_IMPLEMENTATION.md', 'core/dag/MODULE_STATUS.md'],
      keyUnits: ['qudag', 'core/crypto', 'core/dag'],
      keywords: ['QuDAG', 'post-quantum', 'ML-KEM', 'ML-DSA', 'DAG', 'anonymous routing', 'onion routing', 'quantum-resistant'],
    }),
    makeCard({
      id: 'nv-safla-001',
      repo: 'safla',
      category: 'novice',
      slug: 'safla-self-aware-feedback-loop-architecture',
      title: 'SAFLA: Self-Aware Feedback Loop Algorithm for Autonomous Evaluation & Adaptation',
      capability: 'Operational, meta-cognitive, and self-modification feedback architecture with novelty/divergence monitoring',
      plainEnglish: 'SAFLA (Self-Aware Feedback Loop Algorithm) equips AI agents with structured self-monitoring instead of blind one-shot execution. Through operational execution, meta-cognitive evaluation (tracking error divergence and novelty), and controlled strategy adjustment, agents detect drift early and recover automatically.',
      vsStatusQuo: 'Open-loop agent pipelines repeat failing steps or drift off course without monitoring their own output quality.',
      whatBreaksWithout: 'Autonomous sessions get stuck in silent failure loops with no telemetry on declining accuracy or novelty.',
      intents: [
        'give an AI agent self-monitoring, divergence detection, and feedback adaptation loops',
        'understand how operational and meta-cognitive layers work inside SAFLA',
        'detect execution errors early and adapt strategy safely',
      ],
      whenToUse: 'Use `safla` when designing meta-cognitive evaluation loops, self-monitoring agents, and divergence detection.',
      concreteSolution: '`README.md`, `CLAUDE.md`, `docs/AGENT_CAPABILITIES.md`.',
      boundaries: 'Inspect exact module tests and validation state in `docs/AGENT_CAPABILITIES.md` before relying on autonomous self-modification in production.',
      targetPaths: ['README.md', 'CLAUDE.md', 'docs/AGENT_CAPABILITIES.md'],
      keyUnits: ['safla', 'docs/AGENT_CAPABILITIES.md'],
      keywords: ['SAFLA', 'self-aware feedback loop', 'meta-cognitive', 'self-optimization', 'divergence', 'adaptation'],
    }),
    makeCard({
      id: 'nv-sparc-001',
      repo: 'sparc',
      category: 'novice',
      slug: 'sparc-five-phase-evidence-gated-workflow',
      title: 'SPARC: Evidence-Gated 5-Phase AI Engineering Workflow (`Spec -> Pseudocode -> Architecture -> Refinement -> Completion`)',
      capability: 'Executable 5-stage engineering state machine with quality gates between phases',
      plainEnglish: 'SPARC keeps AI coding disciplined by splitting feature builds into five explicit checkpoints—Specification, Pseudocode, Architecture, Refinement, and Completion—so design contracts, edge cases, and tests get nailed down before final implementation.',
      vsStatusQuo: 'One-shot prompt coding skips architecture review and drops edge cases straight into brittle patches.',
      whatBreaksWithout: 'Large AI-authored changes accumulate inconsistent abstractions, missing specs, and untested code.',
      intents: [
        'follow a step-by-step AI development workflow from written spec to tested code',
        'enforce stage gates between specification, pseudocode, architecture, refinement, and completion',
        'use SPARC via CLI or MCP state machine tools cleanly',
      ],
      whenToUse: 'Use `sparc` when executing non-trivial features or architectural changes that benefit from upfront specification and verification gates.',
      concreteSolution: '`README.md`, `package.json`, `docs/User_Guide.md`, `docs/EVIDENCE_ATTESTATION.md`, `src/cli.ts`, `src/domain.ts`.',
      boundaries: 'Skip heavy SPARC ceremony for trivial 1–2 line edits where a focused diff and test suffice.',
      targetPaths: ['README.md', 'package.json', 'docs/User_Guide.md', 'docs/EVIDENCE_ATTESTATION.md', 'src/cli.ts', 'src/domain.ts'],
      keyUnits: ['sparc', 'src/cli.ts', 'docs/User_Guide.md'],
      keywords: ['SPARC', 'Specification', 'Pseudocode', 'Architecture', 'Refinement', 'Completion', 'quality gates', 'workflow'],
    }),
    makeCard({
      id: 'nv-sublinear-001',
      repo: 'sublinear-time-solver',
      category: 'novice',
      slug: 'sublinear-time-solver-sparse-pagerank-nanosecond',
      title: 'Sublinear-Time Algorithms (`sublinear-time-solver`): `O(log n)` Sparse Linear Systems, Temporal Prediction & Scheduler',
      capability: 'Sublinear-time diagonally dominant linear solvers, WASM kernels, nanosecond scheduling, and temporal prediction',
      plainEnglish: 'Standard dense matrix and graph linear solvers slow to a crawl (`O(n^2)` or `O(n^3)`) as matrices hit millions of rows. Sublinear algorithms focus work strictly on the tiny local neighborhood around queried targets (`O(log n)` / sublinear scaling on diagonally dominant sparse systems)—delivering fast Rust/WASM linear solving, PageRank updates, temporal lookahead, and nanosecond-precision task scheduling.',
      vsStatusQuo: 'Inverting huge sparse graphs globally wastes compute touching millions of irrelevant zero/far entries on every query.',
      whatBreaksWithout: 'Graph PageRank, large system state estimation, and ultra-low-latency schedulers miss real-time deadlines as scale grows.',
      intents: [
        'solve large sparse diagonally-dominant linear systems in sublinear time',
        'compute local queries in O(log n) without scanning an entire matrix',
        'schedule tasks at nanosecond resolution and expose sublinear tools over MCP',
      ],
      whenToUse: 'Use `sublinear-time-solver` (Rust + WASM + MCP, or `crates/ruvector-solver` inside RuVector) whenever matrix/graph scale breaks quadratic solvers.',
      concreteSolution: '`README.md`, `crates/nanosecond-scheduler/README.md`, `crates/nanosecond-scheduler/PERFORMANCE.md`, `crates/bit-parallel-search/bit-parallel-search/FINAL_VERIFIED_ALGORITHMS.md`.',
      boundaries: 'Sublinear complexity guarantees depend on structural assumptions like diagonal dominance or sparsity (`FINAL_VERIFIED_ALGORITHMS.md`).',
      targetPaths: [
        'README.md',
        'crates/nanosecond-scheduler/README.md',
        'crates/nanosecond-scheduler/PERFORMANCE.md',
        'crates/bit-parallel-search/bit-parallel-search/FINAL_VERIFIED_ALGORITHMS.md',
      ],
      keyUnits: ['sublinear-time-solver', 'crates/nanosecond-scheduler', 'crates/bit-parallel-search'],
      keywords: ['sublinear', 'O(log n)', 'sparse linear solver', 'diagonally dominant', 'nanosecond scheduler', 'temporal prediction', 'WASM'],
    }),
  ];

  return candidates.filter((c) => storePathsByRepo.has(c.repo));
}

/**
 * Layer 2: Deterministically derive plain-English capability cards from real crate/package/plugin
 * manifests and READMEs inside RuVector_Clean and ruflo-repo, verifying every targetPath against
 * the store sidecars when supplied.
 */
function buildAutoDerivedCards({ ruvectorRepo, rufloRepo, ruvStorePaths, rufStorePaths }) {
  const cards = [];
  const seenKey = new Set();

  // 1) RuVector crates
  const cratesDir = path.join(ruvectorRepo, 'crates');
  if (fs.existsSync(cratesDir)) {
    for (const d of fs.readdirSync(cratesDir).sort()) {
      if (/-wasm$|-ffi$|-node$|-sys$|-bench$|-py$/i.test(d)) continue;
      if (/^ruvector-edge-/.test(d)) continue;
      const ct = path.join(cratesDir, d, 'Cargo.toml');
      if (!fs.existsSync(ct)) continue;
      const raw = fs.readFileSync(ct, 'utf8');
      const desc = (raw.match(/^description\s*=\s*"([^"]+)"/m) || [])[1] || '';
      if (!desc || desc.length < 24) continue;
      const readmeRel = `crates/${d}/README.md`;
      const truthRel = `crates/${d}/GROUND_TRUTH.md`;
      const cargoRel = `crates/${d}/Cargo.toml`;
      const libRel = `crates/${d}/src/lib.rs`;
      const targetPaths = [readmeRel, truthRel, libRel, cargoRel, 'README.md']
        .filter((p) => fileExistsInRepoOrStore(ruvectorRepo, ruvStorePaths, p));
      if (!targetPaths.length) continue;
      const summary = fs.existsSync(path.join(ruvectorRepo, readmeRel))
        ? readFirstParagraphs(path.join(ruvectorRepo, readmeRel), 360)
        : '';
      const key = `ruvector::${d}`;
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      cards.push(makeCard({
        id: `nv-auto-ruv-${d}`,
        repo: 'ruvector',
        category: 'capability',
        slug: `pkg-${d}`,
        title: `${d}: Plain-English Capability Guide`,
        capability: desc,
        plainEnglish: `${desc}. ${summary}`.trim(),
        vsStatusQuo: `Provides a focused Rust crate (${d}) instead of pulling in an unrelated heavyweight external service.`,
        intents: [
          `what problem does ${d} solve in plain English`,
          `when to use ${d} in a RuVector application`,
        ],
        whenToUse: `Reach for ${d} when your application needs: ${desc}.`,
        concreteSolution: `Verified Rust crate path: \`crates/${d}\` (manifest \`crates/${d}/Cargo.toml\`).`,
        targetPaths,
        keyUnits: [`crates/${d}`],
        keywords: [d, ...desc.split(/[^a-zA-Z0-9_-]+/).filter((w) => w.length >= 4).slice(0, 8)],
      }));
    }
  }

  // 2) Ruflo v3/@claude-flow packages
  const v3Dir = path.join(rufloRepo, 'v3/@claude-flow');
  if (fs.existsSync(v3Dir)) {
    for (const d of fs.readdirSync(v3Dir).sort()) {
      const pj = path.join(v3Dir, d, 'package.json');
      if (!fs.existsSync(pj)) continue;
      let pkg;
      try { pkg = JSON.parse(fs.readFileSync(pj, 'utf8')); } catch { continue; }
      if (!pkg?.description || pkg.description.length < 20) continue;
      const readmeRel = `v3/@claude-flow/${d}/README.md`;
      const truthRel = `v3/@claude-flow/${d}/GROUND_TRUTH.md`;
      const pkgRel = `v3/@claude-flow/${d}/package.json`;
      const srcIndexRel = `v3/@claude-flow/${d}/src/index.ts`;
      const targetPaths = [readmeRel, truthRel, srcIndexRel, pkgRel, 'README.md']
        .filter((p) => fileExistsInRepoOrStore(rufloRepo, rufStorePaths, p));
      if (!targetPaths.length) continue;
      const summary = fs.existsSync(path.join(rufloRepo, readmeRel))
        ? readFirstParagraphs(path.join(rufloRepo, readmeRel), 340)
        : '';
      cards.push(makeCard({
        id: `nv-auto-ruf-v3-${d}`,
        repo: 'ruflo',
        category: 'capability',
        slug: `pkg-${d}`,
        title: `${pkg.name || d}: Plain-English Capability Guide`,
        capability: pkg.description,
        plainEnglish: `${pkg.description}. ${summary}`.trim(),
        vsStatusQuo: `Modular Ruflo V3 package (${pkg.name || d}) integrated cleanly via MCP and CLI.`,
        intents: [
          `what does ${pkg.name || d} add to Ruflo`,
          `how to use ${d} in a Ruflo workflow`,
        ],
        whenToUse: `Use ${pkg.name || d} for: ${pkg.description}.`,
        concreteSolution: `Verified package path: \`v3/@claude-flow/${d}\`.`,
        targetPaths,
        keyUnits: [`v3/@claude-flow/${d}`],
        keywords: [pkg.name || d, d, ...pkg.description.split(/[^a-zA-Z0-9_-]+/).filter((w) => w.length >= 4).slice(0, 8)],
      }));
    }
  }

  // 3) Ruflo plugins/*
  const plDir = path.join(rufloRepo, 'plugins');
  if (fs.existsSync(plDir)) {
    for (const d of fs.readdirSync(plDir).sort()) {
      const rm = path.join(plDir, d, 'README.md');
      if (!fs.existsSync(rm)) continue;
      const summary = readFirstParagraphs(rm, 420);
      if (!summary || summary.length < 30) continue;
      const readmeRel = `plugins/${d}/README.md`;
      const truthRel = `plugins/${d}/GROUND_TRUTH.md`;
      const pluginJsonRel = `plugins/${d}/.claude-plugin/plugin.json`;
      const pkgRel = `plugins/${d}/package.json`;
      const hookCmdRel = `plugins/${d}/hooks/command.ts`;
      const targetPaths = [readmeRel, truthRel, pkgRel, 'docs/STATUS.md', 'docs/ruflo-explained.md', 'README.md']
        .filter((p) => fileExistsInRepoOrStore(rufloRepo, rufStorePaths, p));
      if (!targetPaths.length) continue;
      cards.push(makeCard({
        id: `nv-auto-ruf-pl-${d}`,
        repo: 'ruflo',
        category: 'capability',
        slug: `plugin-${d}`,
        title: `${d} Plugin: Plain-English Overview & Install`,
        capability: summary.slice(0, 140),
        plainEnglish: summary,
        vsStatusQuo: `Opt-in plugin (${d}) installed on demand rather than bloating every project.`,
        intents: [
          `what does the ${d} plugin do in plain English`,
          `when and how should I install ${d}`,
        ],
        whenToUse: `Install \`/plugin install ${d}@ruflo\` when your workflow needs this capability.`,
        concreteSolution: `Plugin path: \`plugins/${d}/README.md\`.`,
        targetPaths,
        keyUnits: [`plugins/${d}`],
        keywords: [d, ...summary.split(/[^a-zA-Z0-9_-]+/).filter((w) => w.length >= 4).slice(0, 8)],
      }));
    }
  }

  return cards;
}

function tokenizeForLeakage(str) {
  return new Set(
    String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter((w) => w.length >= 3),
  );
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter += 1;
  return inter / (a.size + b.size - inter);
}

/**
 * Automated post-build anti-leakage audit. Computes max token Jaccard similarity and exact
 * substring matches without ever printing any benchmark question text.
 */
export function runAntiLeakageAudit(cards, questionFiles) {
  const cardProbes = [];
  for (const c of cards) {
    cardProbes.push({ id: c.id, kind: 'title', text: c.title, toks: tokenizeForLeakage(c.title) });
    for (const intent of (c.intents || [])) {
      cardProbes.push({ id: c.id, kind: 'intent', text: intent, toks: tokenizeForLeakage(intent) });
    }
  }

  const report = [];
  for (const qFile of questionFiles) {
    if (!fs.existsSync(qFile)) {
      report.push({ file: qFile, missing: true });
      continue;
    }
    const raw = JSON.parse(fs.readFileSync(qFile, 'utf8'));
    const items = Array.isArray(raw) ? raw : (raw.questions || raw.cases || []);
    const qStrings = items
      .map((item) => (typeof item === 'string' ? item : (item.query || item.question || item.prompt || '')))
      .filter(Boolean);

    let maxJaccard = 0;
    let exactSubstrings = 0;
    let over50 = 0;
    let over65 = 0;
    const allScores = [];
    for (const qText of qStrings) {
      const qNorm = qText.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
      const qToks = tokenizeForLeakage(qText);
      for (const p of cardProbes) {
        const pNorm = p.text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (qNorm.length >= 24 && pNorm.length >= 24 && (pNorm.includes(qNorm) || qNorm.includes(pNorm))) {
          exactSubstrings += 1;
        }
        const sim = jaccard(p.toks, qToks);
        allScores.push(sim);
        if (sim > maxJaccard) maxJaccard = sim;
        if (sim >= 0.50) over50 += 1;
        if (sim >= 0.65) over65 += 1;
      }
    }
    allScores.sort((a, b) => a - b);
    const p99 = allScores.length ? allScores[Math.floor(0.99 * (allScores.length - 1))] : 0;
    report.push({
      file: path.basename(qFile),
      questionCount: qStrings.length,
      probeCount: cardProbes.length,
      pairsChecked: qStrings.length * cardProbes.length,
      maxJaccard: Number(maxJaccard.toFixed(4)),
      p99Jaccard: Number(p99.toFixed(4)),
      pairsGe050: over50,
      pairsGe065: over65,
      exactSubstringMatches: exactSubstrings,
      zeroVerbatimLeakage: exactSubstrings === 0 && maxJaccard < 0.65,
    });
  }
  return report;
}

async function buildStore({ outDir, cards, skipEmbed }) {
  fs.mkdirSync(outDir, { recursive: true });
  const name = 'novice-translator';
  const passagesFile = path.join(outDir, `${name}.passages.jsonl`);
  const metaFile = path.join(outDir, `${name}.meta.json`);
  const rvfFile = path.join(outDir, `${name}.big.rvf`);

  const tmpPassages = `${passagesFile}.tmp`;
  fs.writeFileSync(tmpPassages, cards.map((c) => JSON.stringify(c)).join('\n') + '\n');
  fs.renameSync(tmpPassages, passagesFile);

  const metaEntries = {};
  for (const c of cards) {
    metaEntries[c.id] = {
      id: c.id,
      repo: c.repo,
      category: c.category,
      path: c.path,
      title: c.title,
      kind: 'doc',
      targetPaths: c.targetPaths,
      verifiedTargets: c.verifiedTargets,
      keywords: c.keywords,
      preview: c.text.slice(0, 480),
    };
  }
  const tmpMeta = `${metaFile}.tmp`;
  fs.writeFileSync(tmpMeta, JSON.stringify({
    version: 2,
    model: MODEL,
    revision: MODEL_REVISION,
    dimensions: DIM,
    generated: new Date().toISOString(),
    cardCount: cards.length,
    entries: metaEntries,
  }, null, 2) + '\n');
  fs.renameSync(tmpMeta, metaFile);

  if (skipEmbed) {
    return { passagesFile, metaFile, rvfFile: null, cardCount: cards.length };
  }

  const { T, via } = await loadTransformers();
  const cache = chooseModelCache();
  materializeModelRevision(cache, MODEL, MODEL_REVISION);
  T.env.localModelPath = cache;
  T.env.cacheDir = cache;
  T.env.allowRemoteModels = !modelCacheReady(cache, MODEL);
  console.log(`[novice-build] embedder via ${via} | ${MODEL}@${MODEL_REVISION} | cache ${cache} (${T.env.allowRemoteModels ? 'remote' : 'local'})`);
  const fe = await T.pipeline('feature-extraction', MODEL, { quantized: true, revision: MODEL_REVISION });
  materializeModelRevision(cache, MODEL, MODEL_REVISION);

  const { mod: rvfMod } = loadRvf();
  const RvfDatabase = rvfMod.RvfDatabase;
  const tmpRvf = `${rvfFile}.tmp`;
  for (const f of [tmpRvf, `${tmpRvf}.idmap.json`]) fs.rmSync(f, { force: true });

  const db = await RvfDatabase.create(tmpRvf, { dimensions: DIM, metric: 'cosine', overwrite: true });
  const BATCH = 24;
  let accepted = 0;
  let rejected = 0;
  for (let i = 0; i < cards.length; i += BATCH) {
    const slice = cards.slice(i, i + BATCH);
    const out = await fe(slice.map((c) => c.embedText || c.text), { pooling: POOLING, normalize: true });
    const dim = out.dims[1];
    if (dim !== DIM) throw new Error(`Embedding dimension ${dim} !== ${DIM}`);
    const vecBatch = [];
    for (let j = 0; j < slice.length; j += 1) {
      vecBatch.push({
        id: slice[j].id,
        vector: Array.from(out.data.slice(j * dim, (j + 1) * dim)),
      });
    }
    const res = await db.ingestBatch(vecBatch);
    accepted += res.accepted || 0;
    rejected += res.rejected || 0;
  }

  const status = await db.status();
  const indexProof = await persistAndVerifyRvfIndex({
    db,
    dimensions: DIM,
    rvfPath: tmpRvf,
    RvfDatabase,
  });
  const recon = reconcileStoreIds({
    expectedIds: cards.map((c) => String(c.id)),
    storedIds: readStoredIds(tmpRvf),
    totalVectors: status.totalVectors,
    accepted,
    rejected,
    dupes: 0,
  });
  console.log(recon.report);
  if (!recon.ok) {
    for (const f of [tmpRvf, `${tmpRvf}.idmap.json`]) fs.rmSync(f, { force: true });
    throw new Error('Novice translator RVF id reconciliation failed');
  }

  fs.renameSync(tmpRvf, rvfFile);
  if (fs.existsSync(`${tmpRvf}.idmap.json`)) fs.renameSync(`${tmpRvf}.idmap.json`, `${rvfFile}.idmap.json`);
  fs.writeFileSync(`${rvfFile}.embed.json`, JSON.stringify({
    model: MODEL,
    revision: MODEL_REVISION,
    dimensions: DIM,
    metric: 'cosine',
    pooling: POOLING,
    normalize: true,
    queryPrefix: QUERY_PREFIX,
    note: 'Novice & Value Translator v2 (hybrid loose prose + JSON, asymmetric bge-base-en-v1.5).',
    builtFrom: path.basename(passagesFile),
    generated: new Date().toISOString(),
  }, null, 2) + '\n');

  console.log(`[novice-build] OK -> ${rvfFile} (${cards.length} cards, index=${JSON.stringify(indexProof)})`);
  return { passagesFile, metaFile, rvfFile, cardCount: cards.length };
}

function loadPathSetFromPassages(file) {
  if (!file || !fs.existsSync(file)) return null;
  const set = new Set();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      const p = JSON.parse(s).path;
      if (p) set.add(p);
    } catch { /* ignore */ }
  }
  return set;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseCliArgs(argv);
  const ruvPassFile = opts.ruvectorPassages || (opts.kbDir && fs.existsSync(path.join(opts.kbDir, 'ruvector.passages.jsonl')) ? path.join(opts.kbDir, 'ruvector.passages.jsonl') : null);
  const rufPassFile = opts.rufloPassages || (opts.kbDir && fs.existsSync(path.join(opts.kbDir, 'ruflo.passages.jsonl')) ? path.join(opts.kbDir, 'ruflo.passages.jsonl') : null);
  const ruvStorePaths = loadPathSetFromPassages(ruvPassFile);
  const rufStorePaths = loadPathSetFromPassages(rufPassFile);
  const storePathsByRepo = new Map();
  if (ruvStorePaths) storePathsByRepo.set('ruvector', ruvStorePaths);
  if (rufStorePaths) storePathsByRepo.set('ruflo', rufStorePaths);
  if (opts.kbDir) {
    for (const r of ['agentdb', 'metaharness', 'qudag', 'safla', 'sparc', 'sublinear-time-solver']) {
      const ps = loadPathSetFromPassages(path.join(opts.kbDir, `${r}.passages.jsonl`));
      if (ps && ps.size) storePathsByRepo.set(r, ps);
    }
  }

  const curated = [
    ...buildCuratedCards(),
    ...buildEcosystemCards(storePathsByRepo),
  ];
  const auto = buildAutoDerivedCards({
    ruvectorRepo: opts.ruvectorRepo,
    rufloRepo: opts.rufloRepo,
    ruvStorePaths,
    rufStorePaths,
  });
  const cards = [...curated, ...auto].map((c) => {
    const repoDir = c.repo === 'ruvector' ? opts.ruvectorRepo : (c.repo === 'ruflo' ? opts.rufloRepo : null);
    const storePaths = storePathsByRepo.get(c.repo) || null;
    const validTargets = c.targetPaths.filter((p) => fileExistsInRepoOrStore(repoDir, storePaths, p));
    if (!validTargets.length) {
      throw new Error(`Card ${c.id} has zero valid targetPaths (${c.targetPaths.join(', ')})`);
    }
    return finalizeCard(c, validTargets);
  });

  console.log(`[novice-build] Prepared ${cards.length} hybrid cards (${curated.length} curated + ${auto.length} auto-derived; ruvector=${cards.filter((c) => c.repo === 'ruvector').length}, ruflo=${cards.filter((c) => c.repo === 'ruflo').length}, ecosystem=${cards.filter((c) => !['ruvector', 'ruflo'].includes(c.repo)).length})`);

  const built = await buildStore({ outDir: opts.outDir, cards, skipEmbed: opts.skipEmbed });

  if (opts.leakageFiles.length) {
    const leakage = runAntiLeakageAudit(cards, opts.leakageFiles);
    console.log('[novice-build] ANTI-LEAKAGE AUDIT:', JSON.stringify(leakage, null, 2));
    const failed = leakage.filter((r) => !r.missing && !r.zeroVerbatimLeakage);
    if (failed.length) {
      throw new Error(`Anti-leakage audit FAILED for: ${failed.map((f) => f.file).join(', ')}`);
    }
  }
  return built;
}

if (isDirectInvocation(import.meta.url)) {
  main().catch((err) => {
    console.error('[novice-build] FATAL:', err?.stack || err?.message || err);
    process.exit(1);
  });
}
