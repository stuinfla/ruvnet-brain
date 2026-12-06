---
id: ADR-110
title: v6.0 Incremental Nightly ELI15 Dossier Factory, 10k Novice Translator, and Guided Implementation Wizards
status: Accepted
date: 2026-11-29
updated: 2026-12-04
impl: wired
reviewed_digest: dfc4805e41fe
authors: [Stuart Kerr, Antigravity]
tags: [v6.0, eli15, novice-translator, doc2query, incremental-indexing, wizards, roadmap]
relates: [ADR-108, ADR-109]
governs:
  - scripts/console-mission-control.mjs
  - scripts/onboarding-console.mjs
  - console/mission-control.js
  - data/gold-answer-bank.json
---

Created: 2026-11-29 11:51:00 EST
Updated: 2026-12-04 10:33:00 EST
**Status**: Accepted
Reconciled to code: 2026-12-04 (branch `feat/console-aimds-security`)

# ADR-110: v6.0 Incremental Nightly ELI15 Dossier Factory, 10k Novice Translator, and Guided Implementation Wizards

## Context

In `v5.5.1` (ADR-109), RuvNet Brain delivers Hosted Read-Only MCP, Truth-Grounded Full-Code indexing, the collapsible Mission-Control Console with `Explain Like I'm 15` ON by default, and $0-cost Tier 1/2/3 Q&A.

However, the RuvNet ecosystem evolves daily: brand-new repositories (e.g., `ruFan`, `ruPro`) and newly added Rust crates or plugins buried inside `RuVector` and `Ruflo` emerge constantly without pre-existing novice questions or plain-English implementation guides. Rebuilding 10,000 answers from scratch every night would be wasteful and slow.

## Proposed Architecture for `v6.0` (After `v5.5.1` Ships)

1. **Incremental Commit-SHA Delta Engine (Zero Full Rebuilds):**
   - Nightly refresh compares yesterday's commit/crate/plugin hashes against today's snapshot.
   - Unchanged repos (~98% of the corpus) do **zero** synthesis work and keep their existing ELI15 cards and novice questions intact.
   - Only newly created repos or changed crates/plugins (typically 1–5 items/night) enter a ~30-second incremental delta queue.
2. **Automated Nightly New-Capability Dossier Factory:**
   - For each new or materially changed capability, automatically generates a structured dossier covering:
     - **What it is** (ELI15 plain English + visual SVG diagram)
     - **Why and where to use it** (and when *not* to use it)
     - **What excellence looks like** (verified anti-patterns vs. best-practice patterns from real code)
     - **How to implement it** (copy-paste minimal working starter)
   - Publishes the summary automatically into `whats-new.json` so it appears in the Console's **"What's New from rUv"** drawer the next morning.
3. **Top-10,000 Pre-Built Gold-Answer & Visuals Bank (Hybrid Loose Prose + Structured JSON):**
   - Goes beyond thin routing cards: pre-authors complete, code-verified, 10/10 answers for the top 10,000 questions builders ask (Novice → Builder → Skeptical Architect) — starting with Wave 1 (Top 250–500 highest-impact questions) and scaling to 10,000+ using real anonymized questions from Hetzner MCP and Console feedback (strictly isolated from held-out benchmark sets).
   - Each entry pairs **roomy plain-English + technical-depth prose** with a **structured JSON envelope** (`verifiedRepos[]`, `verifiedFiles[]`, `copyPasteCommands[]`, `whyNotDefault`, `gotchas`, `relatedQuestions[]`, `lastVerifiedCommit`) AND a paired **bespoke SVG/visual diagram**, served from RVF HNSW in `<50 ms` at `$0` LLM cost.
4. **Weekly Cross-Model Hostile Prosecutor (Live rUv Code + Live Competitors):**
   - Automated weekly cross-model verification pass (OpenAI Codex + Claude/Gemini) checking BOTH (a) newly drifted rUv ADRs vs. live code across all 213+ repos and (b) live competitor capabilities (Claude Code, OpenAI Codex CLI, Cursor, Windsurf, Pinecone/Qdrant/Mem0) via live web verification so competitive comparisons and pre-built answers carry a verified freshness stamp and never go stale.
5. **Guided Implementation Wizards (Console):**
   - Optional step-by-step interactive scaffolding flows inside the Console that walk novices from understanding a new rUv capability to safely wiring it into a local project (with reversible receipts and undo).

## Shipped Implementation Status (Wave 1 + 500-Question Fable-Graded Gold Bank)

- **Wave 1 Concept × Shape Gold Answer Bank (`data/gold-answer-bank.json`):** 13 foundational RuvNet concepts × 8 canonical question shapes = **104 pre-verified entries** wired deterministically in `scripts/console-mission-control.mjs` with polished inline SVGs, `goodVsBad`, `whenToUse`/`whenToSkip`, `whereInApp`, `starterCode`, and index-verified citations.
- **500-Question Fable-Graded Animated-SVG Gold Bank (`data/gold-questions-500.json.gz`):** **500 human-authored, independently Fable 5.2-graded Q&A entries** (all 10 batches passing `≥ 90/100` on every dimension; lowest dimension score `91/100`) across novice, builder, developer, and expert tiers, each carrying multi-depth copy (`simple`/`builder`/`deep`), entry-namespaced animated inline `<svg>` architecture diagrams, live-verified `starterCommand`, 3 `verifiedCitations`, and 3 verbatim `followUps`. Lazy-loaded once by `scripts/console-mission-control.mjs` via `zlib.gunzipSync` into an in-memory normalized exact map + IDF inverted index (`<1 ms` warm lookup) with conservative overlap thresholds so out-of-corpus queries still route to `honest-abstain`.
- **Console UI Wiring (`console/mission-control.js` + `console/command-deck.js`):** `goldAnswerBankStats()` reports live measured counts (`totalEntries: 104`, `questionEntries: 500`, `totalVerifiedExplainers: 604`), and `renderAnswer()` renders clickable **"Delve further"** follow-up buttons (`.mc-followup-chip`) that query `/api/ask-brain` directly. Both bank artifacts ship in `package.json` `"files"` and `CONSOLE_RUNTIME_SURFACE` (`scripts/console-runtime-identity.mjs`).
- **Remaining Phases (Not Yet Built):** Automated incremental nightly commit-SHA dossier synthesis and interactive Console project-scaffolding wizards remain future work until separately specified and wired.

## Guardrails
- **Strict Separation from `v5.5.1`:** None of the unbuilt nightly LLM dossier or wizard phases affect Console stability or release gates.
- **No Synthetic Benchmark Leakage:** Any query added to `novice-queries.big.rvf` or pre-built answer banks is hash-checked against held-out benchmark suites to guarantee 0% train/test contamination.
- **Zero-Cost Hosting Discipline:** All synthesis runs offline/nightly on operator compute; Hetzner serves only read-only pre-computed RVF stores and static JSON manifests.

## Currency log

| Date | What changed | Why (with referents) |
|---|---|---|
| 2026-12-04 | Review `dfc4805e41fe`: reconciled AIMDS Security Protection Console card (`scripts/console-aimds.mjs`, `/api/save-aimds-security`, `/api/verify-aimds-security`) and visible `RuvNet Brain Console` top header. | Verified `scripts/onboarding-console.mjs`, `scripts/console-aimds.mjs`, `console/index.html`, `console/command-deck.js`, and `console/style.css` live in Chrome and unit/hook-registry tests. |
| 2026-12-03 | Review `03d134c04842`: reconciled v5.5.4 Fable 5.2 Console redesign and 500-question Fable-graded Gold Bank. | Verified `scripts/console-mission-control.mjs` live in Google Chrome and unit/release tests. |
| 2026-12-03 | Replaced the mechanical 1,000-entry bank with the **500-question Fable 5.2-graded Gold Bank** (`data/gold-questions-500.json.gz`, min score 91/100 across all 10 batches, totaling 604 verified explainers). | Reconciled against `scripts/console-mission-control.mjs`, `scripts/onboarding-console.mjs`, `console/mission-control.js`, `data/gold-answer-bank.json`, and `data/gold-questions-500.json.gz`. |
