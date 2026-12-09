---
id: ADR-013
title: The Onboarding Console — RuvNet Brain becomes a mirror, an advisor, and only then a configurator
status: Accepted
date: 2026-07-14
updated: 2026-12-08
authors: [Stuart Kerr, Claude Code]
tags: [onboarding, ux, config, stack, memory-health, savings, safety, coverage]
supersedes: []
related: [ADR-0012 (grounding gate), ADR-0069 (artifact-bound source coverage), ruflo/plugins/ruflo-ruvector ADR-0001 (pin + smoke-test contract)]
governs:
  - scripts/onboarding-console.mjs
  - scripts/console-runtime-identity.mjs
  - scripts/console-receipts.mjs
  - console/*
  - plugin/commands/configure.md
created_at: 2026-07-14T17:28:48-04:00
created_at_source: derived-from-git
updated_at: 2026-12-08T22:28:00-05:00
updated_at_source: authored-current
reviewed_digest: f5598143a870
---

# ADR-013: The Onboarding Console

**Status**: Accepted

The Console is implemented. Decision status and implementation state are
separate axes: `Accepted` records the architectural decision, while the governed runtime and tests
establish what is built.
**Date**: 2026-07-14
**Updated**: 2026-07-18 — recorded that the console shipped and is live (`/configure` / `/rvbc`,
served from `scripts/onboarding-console.mjs`). That revision used `Implemented` as the decision status;
the 2026-08-21 currency pass corrected the decision axis to `Accepted` while retaining implementation
truth in the governed runtime, tests, and this record.

**Updated 2026-07-30** — the Settings surface now distinguishes a working control from a persisted
preference. A choice is interactive only when a runtime consumes it and the effect can be verified;
declared-but-unenforced choices remain named with the missing path instead of appearing as switches.

**Updated 2026-08-01** — issue #79 exposed that a detached Console process could outlive an update
and pass the old branded-root probe while retaining an incompatible API router. The server-side
lifecycle contract is now explicit: each project scope has a mode-0600 instance receipt, the live
server exposes a non-secret `/api/runtime` identity, reuse requires an exact API/source identity
match, and only a receipt-proven instance accepts token-authenticated graceful shutdown. A legacy or
foreign listener is never killed; the current Console binds a free port and persists that instance
for subsequent reuse. The issue #79 transaction now stages and syntax-verifies `.console-runtime`
before host activation, persists its exact version/source identity, activates it only after host and
Stable Spine convergence, and restores the prior runtime if activation or receipt finalization fails.
The convergence receipt reports `pending-console-restart` when an owned instance still serves older
bytes; the next launch uses the receipt/token lifecycle above to replace it safely. The running
Console reads its version from that staged `runtime-identity.json` before consulting any host plugin
registry, so a Codex-only installation has a valid ownership receipt and can replace stale bytes on
the same URL. Real-browser acceptance builds both candidates through the installer's canonical
runtime transaction rather than a parallel hand-maintained fixture manifest.

**Updated 2026-08-02** — Console integrity issues #83, #85, #86, and #87 make four trust boundaries
explicit. Bundled maintainer lessons carry imported-owner provenance, legacy fingerprints are
quarantined, and imported/demonstration rows cannot become personal policy. Compaction survival now
requires a fresh structurally valid versioned snapshot (with validated Ruflo legacy migration paths),
not arbitrary file existence. The packed and staged Console runtime must contain a valid provider
catalog; native boolean provider detection remains visible with an explicit degraded state if that
catalog cannot load. Finally, normal installs add reviewed subscription-covered managed models to an
existing user catalog without overwriting user rows or adding metered authority, while the Console
shows the complete launchable development inventory and marks the latest routing receipt separately.

**Updated 2026-08-01** — issue #81 identified the residual project-discovery split left after issue #19.
`scripts/memory-doctor.mjs` now owns the common and configured candidate-root policy, canonical
root/store de-duplication, scoped explicit-root behavior, and display naming. The standalone doctor
and Console import that same policy, so a machine-wide fleet count can no longer mean `~/Code` on
one surface while the Console scans `~/source`, `~/work`, or user-configured roots on another.

**Updated 2026-08-21, corrected 2026-09-11** — This section originally described a third Console
Coverage page (`console/coverage.html`/`.css`/`.js`, a `GET /api/coverage` route, and an installed
`/ruvnet-brain:coverage` terminal command backed by `plugin/scripts/coverage.mjs`) as already
delivered. A source-bound currency review found none of those five paths exist anywhere in this
repository's git history — they were designed here but never built. The actual, still-open decision
for that sub-feature is **ADR-0069 (Source coverage is artifact-bound, complete, and
release-blocking)**, whose own `status: Proposed` and `governs:` list (which includes the same five
paths) confirms it is unbuilt as of this review, not this ADR. `governs:` above has been corrected
to drop the two literal entries (`plugin/commands/coverage.md`, `plugin/scripts/coverage.mjs`) this
ADR never actually built; the historical Currency-log row below is left as the record of what was
believed at the time, not restated as current fact. Everything else this ADR governs — the primary
Console and How to Use It pages, `scripts/onboarding-console.mjs`, `scripts/console-runtime-identity.mjs`
— remains built and live, unaffected by this correction.

## Context

RuvNet Brain is a passive knowledge base. It answers when asked. Everything else about
adopting rUv's stack — what to install, where it lives, whether it is current, whether it is
even *working* — is left to the user, and the evidence says the user cannot see it.

We know this because we just measured a machine that has been carefully tended for months
(2026-07-14, Stuart's M3 Max — the most RuvNet-literate machine in existence outside rUv's own):

| Finding | Measured |
|---|---|
| Global stack packages | 40 |
| Behind the registry | **0** |
| **Broken installs** (present, no readable version) | **1** (`@ruvector/edge-net` — half-written, `sharp` orphan inside) |
| **Stale shadow copies in the npx cache** | **15** — incl. `@ruvector/rvf@0.1.9` while global was `0.2.3` |
| **Global installers fighting each other** | **2** — nightly `@alpha` vs hourly `@latest` |
| **`npx <pkg>@tag` calls wired into tool-use hooks** | **~190, across 16 projects** |
| Package specs in use for the same tool | **3** (`@claude-flow/cli@latest`, `claude-flow@alpha`, bare `claude-flow`) |
| Places comparing versions with `!=` (fires in EITHER direction) | **3** — one of which *executes* `npm install -g` |

None of this was visible to the operator. Every command "worked". Every `--version` printed a
plausible number. The update nag was confidently telling him to **downgrade**.

Two facts make this a product problem rather than one man's mess:

1. **The user did not write those 190 npx hooks. `init` did.** They are the ecosystem's default.
   Every RuvNet user on earth has this configuration, therefore every RuvNet user has the shadow
   risk, the per-call npx latency, and no single place to answer "what am I actually running?"

2. **npx does not merely fail to catch drift — it manufactures the illusion of currency.** It runs
   its own private copy from `~/.npm/_npx`. The command succeeds, the version string is new, and
   the binary the MCP server actually executes quietly rots. A check that cannot fail protects
   nothing; a check that *reports health while broken* is worse than no check.

Meanwhile the capabilities that would most help a newcomer — MetaHarness routing, Agentic-QE,
AgentDB memory — are invisible until someone tells you they exist, and unverifiable after that.

### The constraint that shapes everything

Hundreds of people will use this. **Many are far more advanced than we are, and we do not know how
they are using it.** A configurator that assumes their setup is wrong, mutates it to match our
opinion, or presents a single "Fix everything" button is a configurator they will uninstall — and
they will be *right* to. Heavy-handedness is not a UX flaw here; it is a correctness flaw, because
we do not have the information required to be confident.

## Decision

Build the **Onboarding Console**: a locally-served, static web page that RuvNet Brain renders from
real machine state. It obeys one ordering, and the ordering is the whole design:

> **Mirror → Explain → Recommend → (only on explicit consent) Apply → Undo.**

### The five principles (each exists to kill a specific failure)

1. **Read-only by default.** The page renders without changing anything. Opening it can never alter
   a working setup. *Kills: the configurator that breaks the expert's machine on first launch.*

2. **Accuracy earns the right to advise.** The first thing a user sees is not our recommendation —
   it is **their own setup, described more accurately than they could describe it themselves**,
   including things they did not know (a shadow copy shadowing their global; 1.4s of npx resolution
   on every tool call). *Kills: the advice nobody trusts because the tool clearly doesn't understand
   their machine.*

3. **Existing choices are data, not errors.** If someone deliberately runs npx everywhere, we do not
   say "wrong". We show the tradeoff with numbers and let them choose. *Kills: condescension toward
   users who know more than us.*

4. **Every recommendation carries evidence, cost, and a reversal.** No item may appear without:
   what we observed, what changes, what it costs (time/latency/$), and the exact undo. A change with
   no recorded inverse may not be offered. *Kills: the irreversible "helpful" mutation.*

5. **Every number traces to a receipt.** No estimated savings. No "up to 90%". If we cannot show the
   measurement, the number does not appear. *Kills: the dashboard that inflates its own value —
   the exact sin our own scoring rule (no inflated scores) already forbids.*

### Sections (progressive disclosure — each collapsed, each independently useful)

| # | Section | Answers | Powered by |
|---|---|---|---|
| 1 | **Your stack** | What is installed, is it current, is there more than one copy, is anything broken? | `scripts/stack-sync.mjs --audit` (built, working) |
| 2 | **How it's wired** | Do your tools resolve via npx (slow, shadow-prone) or a global binary? Where? | hook/MCP surface scan |
| 3 | **What we'd suggest** | Ranked, evidenced proposals — each with diff, cost, undo | Recommendation engine |
| 4 | **Is your memory actually working?** | Not "is AgentDB up" — *does recall return the right things after a compact?* | Memory-health probes |
| 5 | **MetaHarness** | What it does; the zero-cost setup for *your* harness; what it has actually saved you | Savings ledger (receipts only) |
| 6 | **Agentic-QE** | Same shape: what it is, your setup, your receipts | Savings ledger |

Sections 5–6 are the template: **explain → personalize → prove.** New capabilities plug in as new
sections without redesigning the page.

### The delivery-mechanism question, answered

Stuart asked: plugins? global installs? npx everywhere? a post-prompt processor? Our recommendation,
grounded in what we measured rather than taste:

| Thing | Mechanism | Why |
|---|---|---|
| **CLIs the hooks/MCP execute** | **Global install, one copy, nightly synced** | npx demonstrably shadows and lies (15 stale copies found). A global binary is one path, one version, verifiable. |
| **Skills / agents / hooks / commands** | **Plugin** | Per-user, versioned, reversible, no PATH surgery. |
| **Model-facing tools** | **MCP server pointed at the absolute global binary** | Never `npx` in an MCP command: it re-resolves on every launch. |
| **Prompt optimization** | **Advisory injection + an explicit command. NOT a silent rewriter.** | See below. |

**We recommend AGAINST a silent post-prompt processor that rewrites the user's prompt.** It is the
purest form of heavy-handedness: it changes what the user said, invisibly, and it will mangle the
carefully-worded prompts of exactly the advanced users we must not break. Instead: keep the advisory
context injection (which adds, never replaces) and offer an explicit, invocable optimizer the user
chooses to run. *The user's words are theirs.*

### Section 4 deserves its own note: memory health is a QUALITY question

"Is AgentDB working" is a liveness check and it is nearly useless — the store answered fine
throughout the 2026-05-31 incident where memory was reported broken three times and never was.
The question that matters is **does recall return the right things when it counts**:

- **Liveness** — does a real store→search round-trip work on the path actually in use?
- **Coverage** — does this project have a checkpoint at all, and how stale is it?
- **Recall quality** — given a synthetic question about the project, does top-k actually contain the
  checkpoint? (This is *measurable*, and nobody measures it.)
- **Compaction survival** — was a PreCompact snapshot written?
- **Session surfacing** — does session start actually put the project's state in front of the model?

Score 0–100 with **named deductions and evidence per deduction**. A known-broken dimension caps the
score. No dimension may be scored from an assumption.

## Consequences

**Positive.** A newcomer gets an onboarding ramp instead of a wall. An expert gets a mirror that
tells them something true they did not know, and never touches their machine without consent. Every
capability becomes discoverable and *provable* rather than folkloric.

**Negative.** Read-only-by-default plus per-item consent means adoption is slower than a "Fix
everything" button would give us. That is the correct trade: we do not have the information required
to be confident about a stranger's machine, and pretending otherwise is how we earn a reputation for
breaking things.

**Risk we are accepting.** The page reports on a machine it does not control. Between render and
apply, state can change (a nightly job, another window). Therefore **apply re-reads state and
re-verifies before mutating**, and refuses if the world moved. Stale-read-then-write is how the
concurrent-session clobber happened on 2026-07-12; we do not repeat it.

## Amendment (2026-07-14) — plain-English machine impact is a first-class principle

Added during implementation, at Stuart's direction: *"Don't do anything to the machine without
explicitly explaining, in plain words, what it does. Most people don't know how this is set up on
their computer; they just want it to work."* This becomes **principle 6**:

6. **Anything that touches the machine explains itself in plain English, first.** Every recommendation
   carries a `touchesMachine` flag and, when true, a jargon-free `plainImpact` that says what happens to
   the computer, why it is safe, and that it is reversible — written for a smart person who has never
   heard of npx. The UI renders that impact and requires an explicit confirm before applying. Actions
   that only write RuvNet Brain's own user-level settings file (`touchesMachine:false`) say so plainly.
   The recommendation factory *refuses to construct* a machine-touching rec without a `plainImpact`.

## Verification — status at implementation (2026-07-14)

1. `stack-sync --audit` exits non-zero on a machine with drift and zero on a clean one. **✅ Done** — pre-existing, verified live.
2. The console renders with **zero writes**. **✅ Done by construction** — the render path (`gatherState`) uses only read helpers and opens no file for writing; the ONLY writer is the authenticated apply/save POST path. *(The stack audit reaches the npm registry over the network but mutates no user file.)* A read-only-filesystem proof test is filed as a follow-up.
3. Every recommendation object fails schema validation if it lacks `evidence`, `cost`, or `undo` (and, per principle 6, `plainImpact` when it touches the machine). **✅ Done + tested** — `makeRecommendation` throws; `scripts/console-engine.test.mjs` (15 cases) proves each rejection.
4. Memory-health scoring refuses to emit a score for any dimension it did not actually probe. **✅ Done + tested** — untested dimensions land in `notTested[]`, contribute to neither numerator nor denominator, and a fully-unprobed report scores `null`, never a number.

## Implementation (2026-07-14)

- **Engine (pure, no I/O):** `scripts/console-engine.mjs` — the schema-enforced `makeRecommendation`
  factory, the stack/wiring recommendation builders, and `scoreMemoryHealth`. Tested by table.
- **Server (the only writer):** `scripts/onboarding-console.mjs` — read-only state assembly over the
  existing engines (`stack-sync.auditModel`, `memory-doctor.diagnose`, a read-only wiring survey),
  a 127.0.0.1 token-gated HTTP server, and an apply/save/undo path that **re-verifies before writing,
  journals the inverse first, and dispatches to the already-safe `stack-sync --sync` /
  `reconcile-project --apply` scripts rather than re-implementing any mutation.**
- **UI:** `console/index.html` + `app.js` + `style.css` — the six progressive-disclosure sections,
  theme-aware, offline/self-contained, built to the frozen contract in `console/CONTRACT.md`, with a
  generated hero (`console/assets/hero.webp`).
- **Trigger:** `plugin/commands/configure.md` → `/ruvnet-brain:configure`; plus repo-local
  `.claude/commands/configure.md` → `/configure`. Both launch `onboarding-console.mjs --serve --open`.
- **Proven live:** `--print-state` returns real data from this machine (773 wiring sites across 12
  projects, 104 memory stores, memory health 100/100 on 4 probed dims); `--print-stack` returns the
  real 39-package audit; the 15 engine tests pass.
- **Public installation:** implemented. `beginConsoleRuntimeTransaction()` stages the complete
  `CONSOLE_RUNTIME_SURFACE` under the installed KB, validates it, binds its byte digest into
  `runtime-identity.json`, and activates it only after host convergence. The Coverage page travels
  inside that same runtime; the coverage ledger itself travels inside the knowledge bundle as
  `COVERAGE.json` and `COVERAGE.md`.

## Amendment (2026-09-11) — the coverage page exists, as `console/scope.*`

The page the 2026-09-11 currency row below called "ADR-0069's, still unbuilt" was built later the same
day under the name **scope**: `console/scope.html`, `console/scope.js`, `console/scope.css`, served at
`/scope` with `GET /api/scope` (`gatherScope()`/`computeScope()` in `scripts/onboarding-console.mjs`;
`447bd8a9` tests first, `807fbe30`, `d9b631b5`, merged at `1f956632`). Under this ADR's ordering it is a
**Mirror-only** surface: it reads the installed `COVERAGE.json` and `RVF-GENERATIONS.json`, renders every
repo and gist with rUv's last change beside the date the brain read it, states its own as-of date first,
and offers no Apply. Its data rule — covered-and-current ⇔ `artifact.sourceCommit === upstream.sha`;
dates `upstream.committedAt` (repos) / `updatedAt` (gists) against `artifact.ingestedAt ??
RVF-GENERATIONS.stores[x].builtUtc`; never the shipped `status` field — is ADR-0069's and is recorded
there. The `console/*` glob already governs the new files, so `governs:` does not change. The
2026-07-14 sentence under *Implementation* ("The Coverage page travels inside that same runtime") is true
again under the new name: `CONSOLE_RUNTIME_SURFACE` lists `console/` whole.

## Amendment (2026-10-30) — every click leaves a receipt: before → after, read back from the machine

The owner clicked through the Console and saw no evidence that anything had worked: "even if they
work, they're not showing me that they've worked — completely insufficient." Driven button by button
on an isolated Console (fixture HOME, packed runtime, `agent-browser`), the defects were concrete:
Brain power and Brain profile wrote their success note and then repainted the card from `/api/state`
in the same tick, which rebuilt the note's slot empty; the lesson switches did the same through
`loadLessons()`; an applied recommendation's panel — its log and its only Undo button — was deleted
~30 s later when the re-measure landed and the proposal was (correctly) no longer detected, leaving the
journalled undo unreachable; Settings said "Saved." beside the field it had just saved, which still
read "Not chosen yet" (and the undo note said "Reload to see"); a memory store whose count query could
not run was summed as 0, so the page said "0 projects machine-wide" beside a memory card listing that
project; "Off since" printed the UTC date; a small installed brain printed "0 MB"; and a long freshness
reading pushed the header's controls over the brand and version.

Decision, added to the five principles: **evidence of a change is part of the change.**

1. Every mutating endpoint (`/api/save-brain-power`, `/api/save-brain-profile`, `/api/save-config`,
   `/api/save-advocacy`, `/api/apply`, `/api/undo`, `/api/set-lesson`, `/api/suite-update`) reads the
   authoritative store for what it writes BEFORE writing and again AFTER — the sentinel, the RVFs on
   disk, `config.json`, `settings.json`, the lesson store, the detector that raised the proposal — and
   returns a `receipt` (`scripts/console-receipts.mjs`). The verdict is derived from the two reads,
   never from the endpoint's own `ok`: `changed`, `no-change` (nothing needed changing), `unverified`
   (said ok, nothing moved — shown as NOT done) or `failed`. A forged token records nothing.
2. Receipts are appended to `~/.cache/ruvnet-brain/console-receipts.jsonl` (bounded to 200) and served
   newest-first by `GET /api/receipts`, with a spent undo marked from the undo journal. The page shows
   them in a "What your clicks did" card under Brain power, and beside the control that made them
   (`console/receipts.js`), re-attached by a MutationObserver to any `data-receipt-slot` so a repaint
   cannot erase them. Times are local, with the zone.
3. The page refreshes to match: Settings repaints from the files after a save or undo; an applied
   recommendation card is kept as evidence after the re-measure and says what the re-measure found.
4. Unknown is never 0: an unreadable store is a project of unknown size and the machine total is a
   floor (`N+`).

Tests that failed on 4.7.25: `tests/unit/console-receipts.test.mjs`,
`tests/integration/console-receipts-endpoint.test.mjs` (4/4 red on 4.7.25),
`tests/acceptance/console-receipts-visible.acceptance.test.mjs` (4/4 red on 4.7.25, in a browser).
The click-everything ledger test now also clicks every receipt control.

## Currency log
| 2026-12-08 | Review `f5598143a870` (feat/console-studio rationalization): added global `[Novice | Builder | Expert]` depth switch, live 6-point Setup Confidence Checklist and 4-stage visual walkthrough on Overview, consolidated 4 learning tabs under `Learn & Train` with Level-2 drill-downs (`RuVector` 12 engines, `Ruflo` 6, `AgentDB` 6, `MetaHarness & Meta-LLM` 6), upgraded `My Project` with a 5-layer live Architecture & Gap Map, added the `MetaHarness vs. Meta Proxy vs. Meta-LLM` comparison card, and added a `file://` live-server guard banner. Reconciled to code: 2026-12-08. | Verified `console/index.html`, `console/command-deck.js`, `console/style.css`, `console/visual-stack.js`, `console/v5-workspace.js`, `scripts/console-tts.mjs`, and `tests/unit/v541-console-ui-security.test.mjs` live in Google Chrome across all pages/tabs and unit/single-source checks. |
| 2026-12-02 | Review `5404e017f182` (Stage 4 reconciliation): decision unchanged — Mirror → Explain → Recommend → (consent) Apply → Undo ordering, token-guarded POSTs, and receipt verification remain intact across `feat/fable52-console-redesign`. | Reconciled `scripts/console-runtime-identity.mjs` (shipping both Gold Answer Bank JSON files), `console/mission-control.js` ("Delve further" follow-ups), `console/command-deck.js` (4-row proactivity dial meter and deduplicated `/api/state` & `/api/proof-of-life`), `console/CONTRACT.md`, `console/app.js`, and `console/style.css`. |
| 2026-11-29 | Review `5dfa3721aeff` (v5.5 reconciliation): decision unchanged — the Console remains a mirror and advisor before a configurator. Across v5.2–v5.5 (`926b597e`, `5fa3fc39`, `bafe8904`, plus v5.3/v5.4 Command Deck & Living Atlas updates), `scripts/onboarding-console.mjs` and the `console/` UI hardened localhost CSRF checks, WAL-safe SQLite backups, the interactive Proactive AI Coach selector, and the v5.5 Knowledge Source / Enterprise Policy lock surface (`ADR-108`) without dropping receipt-backed Apply/Undo guarantees. | Reviewed `git diff aedb5a53..HEAD` across `scripts/onboarding-console.mjs`, `scripts/console-runtime-identity.mjs`, `console/command-deck.js`, `console/app.js`, `console/index.html`, `console/universe.html`, `console/v5-workspace.js`, and `console/CONTRACT.md`. |
| 2026-10-30 | Review (4.7.27): one defect found by running 4.7.26 on the owner's machine — switching a lesson off rebuilt its row into the collapsed "switched off" group a moment after the click, and the receipt was revealed only in the first (discarded) row, so the evidence and the box that undoes it were folded out of sight. `console/receipts.js` now opens the folds around every slot a receipt lands in during the click's own repaints (20 s), never on a later background repaint. | `tests/acceptance/console-receipts-visible.acceptance.test.mjs` lesson case fails on 4.7.26's `console/receipts.js` and passes on these bytes. |
| 2026-10-30 | Review (4.7.26): decision unchanged and extended — the amendment above adds receipts. `scripts/onboarding-console.mjs` routes every mutating endpoint through before/after probes and serves `GET /api/receipts`; new `scripts/console-receipts.mjs`; new `console/receipts.js`; `console/app.js` attaches receipts, keeps applied cards, repaints Settings, prints local times and KB sizes; `console/activity.js` and `refreshFleetCache` report unreadable stores as unknown; `console/style.css` header and receipt styles; `console/CONTRACT.md` documents `receipt` and `/api/receipts`. | Driven in a browser on an isolated Console before and after; the three new test files fail on 4.7.25 and pass on these bytes. |
| 2026-10-25 | Review `d59ce9988da9` (4.7.21): decision unchanged; the console stays a mirror and advisor first. `scripts/onboarding-console.mjs` moved twice: the session-surfacing memory probe no longer passes on any `.claude/hooks` folder and also recognises the enabled `ruvnet-brain` plugin's own SessionStart hook (Dream Cycle #322 port), and Apply on the quiet-learner card counts as progress only when `ruflo memory distill status` shows the last distillation moved forward (#377). | Reviewed the `scripts/onboarding-console.mjs` diff 320b778b..63ca7c0d (be30a804, d441061b); no other governed file moved. |
| 2026-09-27 | Currency review: decision unchanged. Motion since last review: a worktree merge, an orphaned-file deletion sweep, and a learner-scope read fix in onboarding-console.mjs. None touch the console's mirror/advisor/configurator ordering. | Reviewed `scripts/onboarding-console.mjs`, `scripts/console-runtime-identity.mjs`, `console/CONTRACT.md`, `console/activity.js`, `console/app.js`, `console/architecture.html` against the commits listed above; reviewed_digest c8c5b7ca0fa8. |

| 2026-09-16 | Re-read the Console runtime and client after the continuity consistency repair. Resolver refusal is UNKNOWN rather than a guessed store read; refresh responses and the client expose settled, failed, and already-running states. | Reviewed `scripts/onboarding-console.mjs` and `console/app.js`; the regression uses the real spawned server and rendered page token. Recall quality remains unclaimed when unprobed. reviewed_digest b957f4e6d0c8. |

| 2026-09-11 | Currency review at commit 7296c984: decision unchanged and reinforced; one amendment recorded above (the scope page). Motion since a5584de3: seven Mirror-truth fixes to the cards — `c98b64d5` the Complete-Brain card measures the installed root (184 stores / 979 MB) instead of a dev-only restore path that read 0 MB; `95506827` memory health scores the canonical `.swarm/memory.db` and labels the coordination store it does not score; `65762b4f` nightly renders choice, enforcement and last run as three facts instead of one boolean; `d61c05d3` the gates survey reads the hooks the host loads and lists six on-disk blocking gates with no registration; `31cb432f` wiring counts the plugins Claude Code has enabled; `17eb6d48` trust labels KB generation, running brain and installed plugin and says when they differ; `ec85ac68` savings keeps the sign of msSaved and counts unmeasured rows — plus `8747d2f8` (gatherSavings' REPO-relative legacy ledger made injectable so a fixture cannot read the owner's 2026-07-14 rows) and the scope page `447bd8a9` / `807fbe30` / `d9b631b5` merged at `1f956632`. Every change makes Mirror render measured state; none adds an Apply or weakens consent; each landed with a test that failed on the prior code. | Reviewed `scripts/onboarding-console.mjs`, `console/app.js`, `console/index.html`, `console/scope.html`; the page's data rule is ADR-0069's. reviewed_digest b957f4e6d0c8. |
| 2026-09-11 | Currency review at commit 2eef2024: decision unchanged for the built console; code drifted only in a duplicated, unbuilt `governs:` claim, corrected in the text above (not the status). The two governed drift commits since 2026-08-30 (`6a6ba72f`, `e7a84b71`) touch `scripts/console-runtime-identity.mjs` and `scripts/onboarding-console.mjs` and are testability/release-qualification only (a snapshot clock injected for tests; more files added to `CONSOLE_RUNTIME_SURFACE`'s digest list) — no architectural change. Separately found: `plugin/commands/coverage.md` and `plugin/scripts/coverage.mjs` never existed in this repo's git history (`git log --all` on both is empty), yet were both claimed built here since 2026-08-21; removed them from `governs:` and corrected the prose — that sub-feature is ADR-0069's (status Proposed, still unbuilt). | Reviewed `scripts/onboarding-console.mjs` and `scripts/console-runtime-identity.mjs`; cross-checked ADR-0069's own `governs:`/`status` for the coverage-page claim. reviewed_digest b957f4e6d0c8. |
| 2026-08-30 | The configurator documentation now reflects the live settings form: ordinary user preferences have runtime consumers and are served through the shared save path. | `console/app.js`, `scripts/onboarding-console.mjs`, and `plugin/scripts/runtime-preferences.mjs` are the current implementation boundary. |

| Date | What changed | Why (with referents) |
|---|---|---|
| 2026-12-04 | Review `75bb5fa388fe`: reconciled AIMDS Security Protection Console card (`scripts/console-aimds.mjs`, `/api/save-aimds-security`, `/api/verify-aimds-security`) and visible `RuvNet Brain Console` top header. | Verified `scripts/onboarding-console.mjs`, `scripts/console-aimds.mjs`, `console/index.html`, `console/command-deck.js`, and `console/style.css` live in Chrome and unit/hook-registry tests. |
| 2026-12-03 | Review `981694797494`: reconciled v5.5.4 Fable 5.2 Console redesign and 500-question Fable-graded Gold Bank. | Verified `scripts/onboarding-console.mjs` live in Google Chrome and unit/release tests. |
| 2026-08-21 | Added the third Coverage page, installed-ledger API, terminal command, and their two-track lifecycle contract; corrected decision status to `Accepted` while retaining the implemented runtime truth. | `console/coverage.html`, `console/coverage.js`, `scripts/onboarding-console.mjs`, `scripts/console-runtime-identity.mjs`, `plugin/commands/coverage.md`, and `plugin/scripts/coverage.mjs` now expose one installed `COVERAGE.json` projection without creating another mutable source of facts. |
| 2026-08-02 | Recorded the shipped provider, runtime-identity, compaction, provenance, and project-discovery trust boundaries. | Issues #79, #81, #83, #85, #86, and #87 changed the governed Console runtime and its acceptance boundaries. |
