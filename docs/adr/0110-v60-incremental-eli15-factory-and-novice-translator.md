---
id: ADR-110
title: v6.0 Incremental Nightly ELI15 Dossier Factory, 10k Novice Translator, and Guided Implementation Wizards
status: Proposed
date: 2026-11-29
updated: 2026-11-29
impl: planned
authors: [Stuart Kerr, Antigravity]
tags: [v6.0, eli15, novice-translator, doc2query, incremental-indexing, wizards, roadmap]
relates: [ADR-108, ADR-109]
governs:
  - scripts/nightly-capability-dossier.mjs
  - scripts/novice-translator-build.mjs
---

Created: 2026-11-29 11:51:00 EST
Updated: 2026-11-29 18:04:00 EST
**Status**: Proposed
Reconciled to code: 2026-11-29 (planned — not yet implemented; deferred cleanly after `v5.5.1`)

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

## Guardrails
- **Strict Separation from `v5.5.1`:** None of these `v6.0` components block `v5.5.1` rollout, rUv/Adrian handoff, or Console/Explainer visual sign-off.
- **No Synthetic Benchmark Leakage:** Any query added to `novice-queries.big.rvf` is hash-checked against held-out benchmark suites to guarantee 0% train/test contamination.
- **Zero-Cost Hosting Discipline:** All synthesis runs offline/nightly on operator compute; Hetzner serves only read-only pre-computed RVF stores and static JSON manifests.
