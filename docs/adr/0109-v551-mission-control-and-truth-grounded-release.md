---
id: ADR-109
title: v5.5.1 Mission-Control Console, Truth-Grounded Retrieval, and Prime-Time Release Boundary
status: Accepted
date: 2026-11-29
updated: 2026-12-04
impl: wired
reviewed_digest: 765449ef1b71
authors: [Stuart Kerr, Antigravity]
tags: [v5.5.1, console, explainer, truth-cards, eli15, progressive-disclosure, release-boundary]
relates: [ADR-108, ADR-110]
governs:
  - scripts/truth-cards.mjs
  - scripts/full-hints.mjs
  - scripts/onboarding-console.mjs
  - console/*
  - explainer/index.html
  - explainer/main.js
---

Created: 2026-11-29 11:51:00 EST
Updated: 2026-12-04 10:33:00 EST
**Status**: Accepted
Reconciled to code: 2026-12-04 (branch `feat/console-aimds-security`)

# ADR-109: v5.5.1 Mission-Control Console, Truth-Grounded Retrieval, and Prime-Time Release Boundary

## Context

`v5.5.0` shipped the split Hosted Read-Only MCP (`https://ruvnet-brain.isovision.ai/mcp`) + Thin Local Companion architecture (ADR-108). Before promoting RuvNet Brain broadly to existing users, new users, rUv, and Adrian Cockcroft (`ruPro`), four high-impact gaps must be closed cleanly without pulling `v6.0` autonomous-factory complexity into this release:

1. **Code-vs-ADR Ground Truth:** Upstream repos (`RuVector`, `Ruflo`) contain ADR drift, colliding ADR numbers, and crates omitted from older hint lists. Retrieval must index actual `Cargo.toml` / `package.json` ground truth (`GROUND_TRUTH.md`) alongside full source code and official public Cognitum docs.
2. **Confidence-Building Mission-Control Console:** Novices are intimidated by deeply technical RuvNet jargon, while Agentic Engineers need full drill-down transparency. The Console must be visual-first (clean SVG diagrams + interactive tooltips, zero walls of prose), calm on the surface via collapsible progressive disclosure, and operate at **$0.00 LLM API cost to the maintainer**.
3. **Transparent Updates & New-Drop Discovery:** Users need to see the exact nightly job schedule plus every editor, CLI, MCP, and RuvNet store kept updated, as well as a clear radar of brand-new rUv repos and buried crates/plugins.
4. **End-to-End Walkthrough & Rollout Gate:** Nothing rolls out externally until the Console, Explainer page (`isovision.ai/ruvnet-brain`), 500-question Novice→Expert proof, rUv/Adrian Handoff Kit, and Messaging Strategy are visually reviewed and approved live by Stuart Kerr.

## Decision — Exact `v5.5.1` Scope (IN vs. OUT)

### IN `v5.5.1` (Must ship & pass live verification)
1. **Truth-Grounded Corpus Upgrade:**
   - Verified `GROUND_TRUTH.md` + full-code indexing (`scripts/truth-cards.mjs`, `scripts/full-hints.mjs`) proven via RuVector 10-question Before-vs-After A/B test, then scaled across the 213 public repos + `cognitum-public-docs.big.rvf` and synced to Hetzner.
2. **Mission-Control Console Upgrades (Collapsible, Visual-First, $0 API Cost):**
   - **Ask RuvNet Brain** with **`☑ Explain Like I'm 15` checked ON by default** (toggleable to Builder / Deep Technical), inline SVG architecture diagrams with tooltips, and **3-Tier $0-Cost Engine** (Tier 1 instant grounded card/passage answer; Tier 2 optional synthesis via the user's own already-signed-in local CLI `claude` / `codex` / `agy` / `ollama`; Tier 3 one-click grounded prompt copy).
   - **Transparent "Keep Everything Updated" Collapsible Cockpit** (nightly `launchd`/cron schedule, last run receipt, Run Now, and full live inventory of VS Code, Claude Code, Codex, Antigravity, Grok, CLIs, MCPs, and RuvNet stores).
   - **"New rUv Capabilities Radar" Collapsible Drawer** (`data/whats-new.json` surfacing new repos + buried crates/plugins with plain-English 1-liners and Ask/Install actions).
   - **Built-in "Send Feedback / Suggest Idea" Button** on both Console and Explainer.
3. **Dual-Persona Visual Review Gate (≥96/100 across ≥3 rounds):**
   - Screenshot-verified desktop & mobile walkthroughs as both **Novice** (ELI15 ON) and **Agentic Engineer** (Deep Technical expanded) on Console and Explainer before promotion from `feat/v5.5.1-wave2` → `main` → Production.
4. **500-Question Brand-New Held-Out Benchmark + rUv & Adrian (`ruPro`) Handoff Kit + Rollout Messaging Strategy:**
   - Full 500Q retest on upgraded Hetzner vs. Cognitum MCP (Fair 2-Step), interactive Novice→Expert HTML chart, rUv ADR-Drift Gift Pack, air-gapped `--profile enterprise` Nutanix callout, and staged messaging (existing-user in-app notice → rUv/Adrian handoff → community launch only after approval).

### EXPLICITLY OUT of `v5.5.1` (Deferred to `v6.0` — see ADR-110)
- Automated nightly LLM dossier generation for brand-new rUv repos (`ruFan`, etc.).
- Full 10,000-way Novice Translator (`novice-queries.big.rvf`) trained on live anonymized query demand.
- Interactive step-by-step project scaffolding ("Guided Implementation Wizards") inside the Console.

## Consequences
- Keeps `v5.5.1` lean, deterministic, and shippable without destabilizing the hosted infrastructure.
- Gives Stuart and every future agent an explicit contract: whenever a `v6.0` capability is requested during `v5.5.1`, flag the ADR-109 vs. ADR-110 boundary clearly before expanding scope.

## Currency log

| Date | What changed | Why (with referents) |
|---|---|---|
| 2026-12-04 | Review `765449ef1b71`: reconciled AIMDS Security Protection Console card (`scripts/console-aimds.mjs`, `/api/save-aimds-security`, `/api/verify-aimds-security`) and visible `RuvNet Brain Console` top header. | Verified `scripts/onboarding-console.mjs`, `scripts/console-aimds.mjs`, `console/index.html`, `console/command-deck.js`, and `console/style.css` live in Chrome and unit/hook-registry tests. |
| 2026-12-03 | Review `2eba43fbf5bd`: reconciled v5.5.4 Fable 5.2 Console redesign and 500-question Fable-graded Gold Bank. | Verified `console/mission-control.js` live in Google Chrome and unit/release tests. |
| 2026-12-02 | Review `557d7756b952`: fixed invalid `docs/explainer/*` glob to `explainer/index.html` and `explainer/main.js`, updated `impl: wired`, and reconciled Console/Explainer updates on `feat/fable52-console-redesign`. | Reconciled against `scripts/onboarding-console.mjs`, `scripts/truth-cards.mjs`, `scripts/full-hints.mjs`, `console/CONTRACT.md`, `explainer/index.html`, and `explainer/main.js`. |
