Updated: 2026-11-29 09:07:00 EST | Version 1.0.0
Created: 2026-11-29 09:07:00 EST

# RuvNet Brain — Retrieval Quality Playbook (98%+ Recall Recipe)

This playbook records the exact, reproducible engineering recipe that gives RuvNet Brain its high recall (98%+ on named technical questions and 93%+ on plain-English novice questions) so it is **never** a one-off trick and never silently regresses when we rebuild or expand the corpus.

---

## 1. Why Naive RAG Fails on Large Codebases (and How We Beat It)

Standard "chunk files + embed + cosine top-k" RAG fails on multi-repo technical ecosystems for three structural reasons:
1. **Vocabulary mismatch (the novice gap):** Beginners describe *what they want to do* ("route cheap models automatically", "find flaky tests"), while source files only contain *implementation symbols* (`MetaHarness`, `agentic-qe`, `HNSW`).
2. **Cross-encoder bias against raw code:** Cross-encoders score crisp prose higher than raw TypeScript/Rust implementations, causing an agent to doubt that a capability exists even when the code is right there.
3. **Document collapse in long files & transcripts:** Large READMEs, ADRs, or hour-long video transcripts lose fine-grained facts when stuffed into a single document or poorly split.

RuvNet Brain solves all three with a **four-layer retrieval stack** stored in per-repo RVF binary files (`.big.rvf`) plus a unified concepts/cards layer.

---

## 2. The Exact 4-Layer Architecture

### Layer 1 — Dual-Model Asymmetric Embedding (`kb/forge-big.mjs`)
Every repository is walked file-by-file, chunked with semantic boundaries, and embedded into an HNSW index inside `<repo>.big.rvf` alongside its full-text sidecar `<repo>.passages.jsonl` and `<repo>.big.rvf.idmap.json`:
- **Primary computer-class model:** `Xenova/bge-base-en-v1.5` (768-dim, CLS pooling, **asymmetric**).
  - **CRITICAL:** Queries MUST be prefixed with `"Represent this sentence for searching relevant passages: "` while stored passages are NOT prefixed. Dropping this prefix degrades recall immediately.
- **Edge/Seed variant:** `Xenova/all-MiniLM-L6-v2` (384-dim, mean pooling, symmetric) for low-RAM edge devices.
- **Exact model binding:** Each `.big.rvf.embed.json` sidecar records the exact model ID, pooling mode, dimension, and query prefix so retrieval never silently mixes incompatible embeddings.

### Layer 2 — Novice Translation Layer (`capability-cards.md`, `kb/card-lane.mjs`, `concepts.big.rvf`)
This is what lifted plain-English ("by-description") recall from **33% → 93%+** and the capability-confidence gate from **84% → 100% (45/45)**:
- **Capability Cards (`capability-cards.md`):** One concise, plain-English capability statement per building block describing *what problem it solves* in user vocabulary, explicitly linked to the canonical repo and real source files.
- **Per-Repo Primers & L2 Concept Synthesis (`concepts.big.rvf`):** Prose primers grounded with ≥2 verified source citations (`EXISTS: <claim> → <file>`). Because the concepts store is tiny compared to the 200+ cold source stores, it rebuilds in seconds and unions automatically at query time.
- **Alias & Routing Hints (`kb/card-lane.mjs`):** Maps common phrasings, acronyms, and synonyms directly to candidate repos before full-corpus reranking.
- **Transcript Splitting (`scripts/ingest-agentics-videos.mjs`):** Long video transcripts (e.g., `agentics-videos`) are split into `00-overview.md` + timestamped chapter files (`01-000m00s.md`, `02-010m01s.md`, ...) and registered in `TRANSCRIPT_STORES` in `forge-ask-all.mjs` so spoken topics rank cleanly without document collapse.

### Layer 3 — Hybrid Candidate Generation + Cross-Encoder Reranking (`kb/forge-ask-all.mjs`, `kb/forge-rerank.mjs`)
Every query runs a deterministic 3-stage pipeline:
1. **Parallel candidate retrieval:** Dense HNSW vector search across relevant stores + BM25 lexical matching + symbol index routing (`build-symbols.mjs`) + `card-lane.mjs` capability routing.
2. **Cross-encoder reranking:** Top candidates are scored by `Xenova/ms-marco-MiniLM-L-6-v2` (local ONNX, zero API cost, deterministic).
3. **Full-document delivery (Fourth Wall contract):** Rather than returning chopped snippets that cause hallucinations, the MCP returns the winning full documents with `repo/path` headers, a `Searched N RuvNet repos (...)` banner, and structured `retrieval.results` citations.

### Layer 4 — Hosted LRU Memory Discipline (`kb/hosted-worker.mjs`)
On the Hetzner Ashburn VA server (`cpx31`, 8 GB RAM), loading all 213 stores simultaneously would consume ~3.0 GB+. Setting `RUVNET_KB_LRU_MAX=12` keeps the hot working set in RAM at **~1.5 GB** while sustaining **37 ms p50** and **<175 ms p95** latency across all 213 public stores.

---

## 3. Scaling to 10,000+ Novice Questions (`doc2query` Expansion — v5.5.1+)

Instead of hand-writing 500 questions, the hosted Hetzner architecture lets us scale novice translation cleanly without bloating user laptops:
1. **Offline `doc2query` generation:** For every key capability, ADR, and top-level module across the 213 public stores, generate 10–50 realistic beginner/practitioner questions (plain English, "how do I...", "what should I use for...", troubleshooting phrasing) — yielding **10,000+ question-to-source mappings**.
2. **Dedicated Query-Expansion Index (`novice-queries.big.rvf`):** Embed those synthetic questions with `bge-base-en-v1.5` into a separate hot index on Hetzner. At query time, a user's question matches *similar known questions* in `<15 ms`, boosting the exact underlying source documents before cross-encoder reranking.
3. **Strict Anti-Overfit Rule:** Never train or generate `doc2query` entries from the sealed held-out oracle (`data/retrieval-accuracy-oracle.json`). Keep the evaluation set strictly isolated so every score improvement is real.

---

## 4. Automated Quality Gates (Zero Silent Regressions)

| Gate | Cadence | Target | Threshold | Alerting |
|------|---------|--------|-----------|----------|
| `canonical-qa` | Every PR & push to `main` | Local corpus + plugin contract | 100% pass (3,930 checks) | GitHub CI + `ntfy` |
| `ruvnet-health-watchdog` | Every 2 minutes (Hetzner) | Localhost `/livez`, `/readyz`, worker socket | 0 consecutive failures | Auto-restart + `ntfy` |
| `hosted-quality-barrage` | Biweekly (1st & 15th) + manual | Live `https://ruvnet-brain.isovision.ai/mcp` (582-question oracle + private-store zero-leak probe) | **≥ 98.0% recall, 0 private leaks** | `ntfy` priority 5 alert |
| `corpus-watchdog` | Daily (GitHub Actions) | Corpus freshness & signature integrity | Pass | `ntfy` |

### Manual Re-Run Command
```bash
# Run the live hosted quality barrage on demand (full ~582-question oracle)
npm run hosted:barrage -- --url https://ruvnet-brain.isovision.ai --threshold 98

# Quick 50-question smoke check
npm run hosted:barrage -- --url https://ruvnet-brain.isovision.ai --limit 50
```
