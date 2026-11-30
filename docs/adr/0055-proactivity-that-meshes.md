---
id: ADR-055
title: Proactivity that meshes — one decision law, four planes, substance-bound enforcement, learning bound to outcomes
status: Accepted
date: 2026-07-27
updated: 2026-11-29
version: 1.0.3
reviewed_digest: 2fa2676ffd68
impl: built
authors: [Stuart Kerr, Claude Fable 5, GPT-5.6 (codex, read-only)]
tags: [proactivity, hooks, mesh, fourth-wall, learning, grounding, qa]
supersedes: []
relates: [ADR-012, ADR-017, ADR-023, ADR-028, ADR-030, ADR-040, ADR-043, ADR-050, ADR-052, ADR-053, ADR-054]
governs:
  - plugin/hooks/hooks.json
  - plugin/hooks/codex-hooks.json
  - plugin/hooks/hook-contracts.json
  - plugin/scripts/continuity-hook-policy.mjs
  - plugin/scripts/hook-shim.mjs
  - plugin/scripts/capacity-aware-parallel-work.mjs
  # NARROWED 2026-08-19. These were `plugin/scripts/*.mjs` and `*.sh` — wildcards over EVERY
  # script, so any hook change anywhere made this ADR presumed-stale. It blocked five pushes
  # across three sessions, each time demanding a currency row about code this decision does not
  # actually decide. A governs list that matches everything carries no information: it cannot
  # distinguish "the proactivity contract drifted" from "somebody edited a refusal policy".
  # The REFUSAL policies (spend-guard, identifier-preflight, degradation-watch, adr-currency,
  # ground-before-write, protect-brain-state, hijack-ruvnet, design-wall) belong to ADR-067,
  # which governs them explicitly. This ADR keeps the surface that carries PROACTIVE speech.
  - plugin/scripts/anticipate.sh
  - plugin/scripts/unprompted-runtime.mjs
  - plugin/scripts/ground-ruvnet.sh
  - plugin/scripts/continuation-gate.mjs
  - plugin/scripts/lesson-hooks.sh
  - plugin/scripts/lesson-gate.mjs
  - plugin/scripts/lesson-store.mjs
  - plugin/scripts/lesson-bridge.mjs
  - plugin/scripts/signal-watch.mjs
  - plugin/scripts/capability-registry.mjs
  - plugin/scripts/session-start-core.mjs
  - kb/forge-mcp-all.mjs
  - kb/forge-evidence.mjs
  - tests/mesh/*.mjs
  - tests/unit/capacity-aware-parallel-work.test.mjs
  - tests/experience/*.json
  - tests/experience/*.mjs
---

# ADR-055: Proactivity that meshes

**Status**: Accepted (duel-verified two-sided 2026-07-27 — full record below, incl. the first run's process failure)
**Date**: 2026-07-27
**Related**: ADR-012, ADR-017, ADR-023, ADR-028, ADR-030, ADR-040, ADR-043, ADR-050, ADR-052, ADR-053, ADR-054


> **Reviewed 2026-08-04 (4.0.9).** Governed code moved: two new modules under `plugin/scripts/` — `ruflo-bin.mjs` (one resolver for the global ruflo, issues #99/#105) and `project-identity.mjs` (one answer to "which directory is this", issues #85/#107) — plus `session-snapshot-hook.mjs` rewired onto the latter. Checked against this decision: both are consolidations of logic the mesh already performed at several sites, adding no hook, no event and no new proactive surface. Nothing here is contradicted or superseded.


> **Reviewed 2026-08-04 (4.0.10).** Governed code moved: plugin/scripts/continuation-gate.mjs now derives open work from open-issues.json in addition to the self-reported ledger, because the ledger had been empty since 2026-07-25 and the gate was therefore silent for ten days — a guard armed only by the model remembering to arm it. Checked against this decision: it strengthens the proactivity contract this ADR states and adds no hook, event or new surface.


> **Reviewed 2026-08-05 (4.0.15-dev).** Governed code moved: plugin/scripts/hijack-ruvnet.sh's managed-memory advisory now matches an executable invocation against a managed store rather than a flat payload string (issue #102). The old bracket expression `[^\n]` is {backslash,n} negated in POSIX ERE, so every sqlite3 flag containing an n defeated it, and prose mentioning sqlite tripped it. Checked against this decision: the advisory's channel, dial-independence and fail-open posture are unchanged — this makes it fire on the right input, and stop firing at people already using the sanctioned tool.

> **Reviewed 2026-08-06 (ADR-063).** Governed code moved for ADR-063 / issue #103: plugin/scripts/hijack-ruvnet.sh can now REFUSE a direct invocation against a Ruflo-managed store, hook-shim.mjs declares it mode:'blocking' and codex-hook-wrapper.mjs adds it to blockingHooks, and runtime-preferences.mjs reads the new managedMemoryBoundary setting. Checked against this decision: the shipped default is `advise`, which reaches none of the enforcement path, so behaviour is byte-identical for anyone who changes nothing; the hook's fail-open posture and its speech channel are unchanged. This raises the CEILING of what the hook may do, not what it does. No clause contradicted.

## Current implementation checkpoint — 2026-07-28 recovery candidate

This checkpoint supersedes present-tense implementation claims in the dated incident and build
history below; it does not rewrite that history.

- **Interface enforcement moved to structure, not reconstructed Bash.** Commit `e089074` adds
  `plugin/mcp/managed-cli-interface.mjs` and the `ruvnet_cli_help` → `ruvnet_cli_run` protocol
  boundary: seven enumerated executables, literal argv, `shell:false`, and a fresh successful-help
  prerequisite. Commit `4ad464e` makes `plugin/scripts/verify-interface.sh` advisory-only and
  registers it as advisory with `|| true`; raw Bash cannot produce an interface refusal.
- **The signal and routing planes now record observable outcomes without inventing quality.**
  Commit `2984783` makes `scripts/release-vector.mjs` execute the red→surface→dedupe→green→silence
  D3 lifecycle and its four mutants. Commit `27cca88` wires
  `plugin/scripts/routing-outcome-capture.mjs` and records linked terminal observations with
  `verified:false`; model success is not silently promoted to artifact correctness.
- **Retrieval evidence now reaches the candidate pool and receipt boundary.** Commit `859a16d`
  adds exact package, inventory, quoted-claim, ADR, and backend rescue candidates in
  `kb/forge-ask-all.mjs`, then carries their evidence through `kb/forge-mcp-all.mjs` and
  `kb/forge-evidence.mjs`. This closes the current exact-evidence routing gap; it does not claim
  every open-world query can yield a deterministic blocking fact.
- **Consent remains fail-safe.** Commit `63e5e67` makes an `assumed:` router profile insufficient
  to activate dispatch auditing. The later raw-interface demotion in `4ad464e` narrows that rule:
  route-dispatch still requires confirmed consent; interface guidance is nonblocking regardless.

The ADR is `impl: wired`, not a claim that every aspirational dispatcher in §2 exists. The shipped
registries, protocol boundary, evidence path, and release detectors are connected. Remaining
limitations are explicit in ADR-058: no published-artifact/WSL2 proof, no external two-grader ≥95
verdict, and D4's win-twice promotion bar remains unexercised.

## Context — the owner's overnight mandate, verbatim in spirit

*"Come up with the definitive ADR for what it takes so this thing acts TRULY PROACTIVE, leverages
ALL the learning we've done, and forces it across ALL projects in a HEALTHY way. No brittle hooks.
Thoroughly reviewed and tested individually AND holistically — the entire system hangs together,
no points of conflict in any hooks, they all mesh."* Bar: **anything satisfiable by ritual is
worthless; a test that cannot fail is not a test.**

The design law is the day's measured taxonomy (2026-07-26/27): every gate binding to SUBSTANCE
held (version-sync, gate C++, design wall, verify-interface, timeout lint); every gate binding to
CEREMONY was theater (the grounding stamp records that a search RAN, never what it RETURNED —
"The Brain did its job. I ignored it."). The founding failure this ADR closes: the brain returned
rUv's own local-WASM browser example (`ruvector/examples/rvf/scripts/rvf-browser.html` — `npm
install @ruvector/rvf-wasm`, fully local); hours later the model wrote browser code importing the
runtime from `esm.sh`, contradicting both the returned source and the product's
nothing-leaves-your-device premise. Every gate stayed green. GPT-5.6 replayed that exact write
against the live gate during this duel and measured `LIVE_GATE_EXIT=0`.

## §1 The decision law — when the brain BLOCKS vs INTERRUPTS vs ADVISES

Stated in terms of what evidence the machine holds, never in terms of how important a rule feels.
Both duelists converged on this independently; the wording below is the merge.

**BLOCK (exit 2) is lawful iff ALL of:**
1. A **deterministic detector** connects the exact proposed action to **contradictory held
   evidence**: money (undeclared model on dispatch), honesty (push without bump; ungraded visual),
   consent (the user's own state record), or **explicit contradiction of
   grounded source or user policy** (§3).
2. **Malfunction ≠ decision.** Exit 2 is a decision; parse/dependency/timeout/state failures
   permit the action and record degraded health — they never manufacture a refusal
   (the lesson-hooks.sh codification, now law for every plane).
3. The refusal **carries the evidence** — source span, receipt, violated fact — and the compliant
   replacement, so compliance is cheaper than defiance (route-dispatch.sh's refusal is the house
   style).
4. A decision **receipt is durably written before refusing** (gate-receipt.sh).
5. A **visible override exists and writes its own receipt** (see §3.5 for the two override
   regimes and the recorded disagreement).
6. The detector has a **known-good corpus, an incident replay, and mutation proof** (§8).

**"Not found in retrieval" is never sufficient to block** (GPT-5.6's correction, adopted — see
§3.3).

**INTERRUPT (unsolicited mid-session bytes)** only through the speech chokepoint
(`unprompted-runtime.mjs`), which enforces: the user's 1–5 dial (ADR-052), per-channel policy,
the DismissalLedger with severity-weighted budgets, session frequency caps, the precision ledger,
and ONE combined output envelope. Interrupts fire when: an **observable** plan, delegation,
write, or command drifts from a current grounding receipt; a ratified lesson matches the present
decision; a dormant installed capability directly serves the stated goal; deterministic grounding
debt remains after an opaque mutation. Interruptions advise — they never gain blocking power from
severity prose.

**ADVISE (passive always-on bytes)** is the residual and must shrink. Every speaker declares its
output budget and owner; unmeasured or redundant advice moves to silence, not up to blocking.
Every always-on byte is context tax the token-ledger must show.

**Promotion and demotion are asymmetric by design (converged, near-verbatim in both verdicts):**
- silent → advisory: requires a detector fixture and a measurable outcome.
- advisory → interrupt: requires the precision floor and a user-controlled channel.
- interrupt → block: requires **human ratification** + deterministic evidence + incident replay +
  known-good corpus + killed detector mutants. **Never automatic.** An agent may never promote
  its own speech (the ADR-054 consent architecture applied to proactivity itself).
- Advisory/interrupt detectors **auto-demote** when adjudicated trailing precision over the last
  20 outcomes falls below 0.60 (ADR-028's floor) — and the demotion is **announced at
  session-start**; a silent demotion is the ADR-050 failure shape.
- Blocking detectors enter a **loud circuit-open state** (advisory-only) after two CONFIRMED
  false blocks within the trailing 20 adjudicated outcomes (GPT-5.6). **An override alone is not
  a false-positive verdict** — only adjudication (§4) is.

## §2 Four planes, one chokepoint each — the mesh topology

| Plane | Chokepoint (end state) | What feeds it |
|---|---|---|
| **Speech** | `unprompted-runtime.mjs` (exists) | anticipate, lesson-hooks, grounding-drift (§3.6); ground-ruvnet's footer becomes a candidate |
| **Mutation** (Write/Edit/MultiEdit/NotebookEdit) | `implementation-guard.mjs` — ONE registration, ONE parse | consent (protect-state), grounding gate, fourth-wall detectors D1–D5 |
| **Execution** (Bash / Task / Agent) | structured MCP boundary for managed CLI calls; existing registered execution guards for the remaining walls | route-dispatch, design-wall, version-bump, package/network checks; legacy verify-interface is advisory |
| **Lifecycle** (Stop / SessionEnd) | continuation-gate **via the shim**; ONE SessionEnd coordinator | work-ledger debt, grounding debt, learning flush, autocapture ordering |

Detector modules stay small and independently testable; consolidation is at the parse/decision
boundary, never a monolith (GPT-5.6's framing, adopted). Staging (Fable's, adopted): shared-parse
first (a body change, no restart), single-dispatcher-per-plane second (a SHELL change,
`requiresRestart`, honestly flagged per ADR-023). The load-bearing invariant is M2
(single-blocker), not the dispatcher count.

## §3 The fourth wall (issue #46) — substance-bound grounding

### 3.1 The GroundingReceipt originates AT RETRIEVAL, not in a PostToolUse regex

**Recorded disagreement, resolved on evidence.** Fable's draft extracted substance from the tool
RESULT text in the PostToolUse stamp hook. GPT-5.6: the producer (`kb/forge-mcp-all.mjs`) holds
the actual source documents and MCP supports `outputSchema`/`structuredContent`; PostToolUse
regex-mining of a JSON-encoded prose payload is fragile — this repo's own `grounding-stamp.sh`
header already documents the quote-escaping pain of exactly that. **GPT's position wins.**
`search_ruvnet` emits a typed, content-addressed receipt in `structuredContent` (prose retained
for the model); the PostToolUse hook shrinks to the thin bridge that persists it, append-only, to
`evidence.jsonl` (mirrored asynchronously to AgentDB — never in the hot path).

Receipt facts (each carrying value, authority, source path, span, span hash, confidence class
`explicit|derived|ambiguous`): package names and roles; exact install commands; import/export
names and signatures; **explicit negative facts** ("does not export X"); implementation
alternatives; conflicting source claims; and network posture as FOUR independent fields —
runtime execution (local|remote), backend required, data egress, artifact delivery
(bundled | optional-CDN | required-remote). Extraction is deterministic (manifests, imports,
exports, install commands, URLs); an LLM summary never becomes a hard fact. Validity binds to
corpus/source hashes — not to an arbitrary 24-hour ritual (ADR-012's stamp survives only as the
recency layer beneath this; its "mechanically enforced grounding" claim is narrowed by this ADR).

### 3.2 User-owned project policy resolves source-internal ambiguity

GPT-5.6's find, verified in source: `rvf-browser.html` itself mentions CDN delivery as an
alternative alongside the local package — so "the source says local" is NOT a deterministic
verdict on its own, and Fable's draft D1 was a latent false-positive machine. A user-owned
`.ruvnet/implementation-policy.json` (`network.runtimeOrigins: "bundled-only"`,
`dataEgress: "deny"`, `preferredImplementations`) selects among source-supported options. The
agent cannot modify this file through ordinary mutation tools (same wall class as
protect-brain-state.sh).

### 3.3 Deterministic detectors (converged set; hard-block only on contradiction)

- **D1 GROUNDING-NET**: a new executable remote origin is introduced where the selected
  implementation is local and policy requires bundled delivery. Replays the esm.sh incident.
- **D2 GROUNDING-PKG**: a new dependency/import contradicts the package selected by receipt +
  policy.
- **D3 GROUNDING-API**: a symbol is **explicitly absent** from an authoritative closed export/
  type set, or carries an explicit negative fact. **GPT-5.6's correction, adopted over Fable's
  draft: absence from top-k retrieval is ADVISORY only. Retrieval silence is not contradiction.**
- **D4 GROUNDING-POLICY**: the edit violates a user-owned invariant (e.g. data egress).
- **D5 GROUNDING-RECEIPT**: receipt missing, tampered, cross-session, or referencing changed
  source hashes.

Advisory-only, never blocking: API shapes merely unfound; unresolved implementation
alternatives; semantic drift without a deterministic contradiction; unsupported parsers;
conflicting authorities with no selected policy.

### 3.4 Where it binds

- **PreToolUse (mutation plane)**: reconstruct the post-edit file (`change-image`), run D1–D5,
  refuse with the receipt evidence verbatim in the refusal.
- **PreToolUse (execution plane)**: deterministic package installs, remote imports, heredocs,
  obvious generators. Arbitrary shell cannot be fully understood pre-execution — say so, don't
  pretend (the protect-brain-state.sh honesty rule).
- **PostToolUse**: audit the ACTUAL changed artifact after opaque Bash/generator operations; on
  an escaped contradiction, open a **grounding-debt** record and inject the exact repair.
- **Stop**: NO second Stop hook (converged). continuation-gate consumes grounding debt with its
  existing loop protections — the turn cannot end clean while deterministic debt remains.
- **pre-commit / pre-push / CI**: the same detector engine over the actual git diff — catches
  what no hook can.

### 3.5 Overrides — the one open disagreement, both positions recorded

Converged: overrides are scoped (detector + receipt hash + diff hash + file), one-use,
expiring (~15 min), loud, append-only receipted, adjudicated later, and never a persistent
environment variable (the blanket `RUVNET_SKIP_GROUNDING_CHECK=1` regime is retired for the
fourth wall). **Disagreement**: GPT-5.6 requires an interactive human terminal to mint one;
Fable refuses that clause — the owner's standing flow is authorized autonomous runs
("finish the loop — don't ask"), and a human-terminal-only override during a sanctioned
overnight run trains exactly the workaround culture the false-positive discipline exists to
prevent. **Resolution shipped**: token mintable in-band with a mandatory stated reason, every
mint receipted and adjudicated; if adjudication ever shows in-band minting laundering bad
overrides, the human-terminal clause is the pre-agreed escalation. Existing walls
(design-wall, version-bump) keep their in-band skip tokens + receipts until
precision data justifies migrating them.

### 3.6 The interrupt tier

A `grounding-drift` producer joins the speech chokepoint: it speaks only when an observable
action or delegation departs from a current receipt, when grounding debt is unresolved, or when
a receipt went stale because source changed. It cannot interrupt private planning — it
interrupts the first observable expression of the plan. Copy pattern: "You are departing from
receipt <id>. Selected: X. Your action introduces Y. Use Z. Evidence: <paths>."

### 3.7 Explicitly NOT built (converged refusals, by name)

1. No LLM judge in any blocking path (unmeasured error rate; latency; trains overrides). An
   OPTIONAL advisory judge on UNKNOWN only — cached, 2s cap, failure = skip — is permitted
   post-v1, never in v1 (GPT proposes; Fable defers; deferral shipped).
2. No prose-to-prose comparison as authority. The binding unit is a typed fact with evidence.
3. No blocking on retrieval absence.
4. No CDN/package allowlists standing in for selected evidence (allowlists are ceremony).
5. No AgentDB, network, or model dependency in the hot path — local receipt + policy files only.
6. No automatic detector promotion.
7. No claim that AIMDS/agentic-flow/RedBlue already solve source compliance: AIMDS LTL verifies
   propositions AFTER deterministic propositions exist (offline/Stop layer, post-v1); RedBlue
   attacks the finished wall offline; agentic-flow transports outcomes. None decides compliance.
8. No claim of an OS security boundary: a sufficiently empowered Bash process can forge local
   state. Defense in depth, honestly scoped.
9. No Task-prompt content-scanning by hard detectors in v1 (Fable's refusal of GPT's Task
   matcher, recorded): free prose of a subagent brief under string detectors is a
   false-positive machine; delegation drift is the interrupt tier's job (§3.6).
10. No "rUv over your shoulder" product claim while the wall is inert: the console reports one
    of `SUBSTANCE-BOUND | SEARCH-ONLY | OFF` (GPT-5.6). Measured status at ADR time:
    **SEARCH-ONLY** — the incident write passes the live gate.

### 3.8 Build status — §3 as shipped (2026-07-27, issue #46, v3.9.88-dev)

**Implemented** (build items 4 and 5 of the ranked order): the retrieval-side receipt
(`kb/forge-evidence.mjs`, called from `forge-mcp-all.mjs`'s success path only, also returned as
`structuredContent.grounding`), the substance stage in `ground-before-write.sh` after its recency
wall, detectors D1/D2/D3 plus the D4 policy cases in `plugin/scripts/grounding-substance.mjs`, the
user-owned `.ruvnet/implementation-policy.json`, and the in-band reasoned override with its own
receipt ledger. `grounding-stamp.sh` now derives the §3.7.10 mode from the evidence ledger's own
mtime rather than asserting it.

**Measured**: the incident replay exits 0 on `origin/main` (independently re-run: zero bytes on
both streams, no receipt, with genuinely fresh real stamps) and exits 2 on this branch carrying the
source path, the install command and the source's own words. 20 real historical writes from this
repo's git log, the compliant local install, a source-carried CDN origin, a comment discussing
esm.sh, an unretrieved API shape, and every empty/absent/torn/stale ledger shape all exit 0.
Each detector is proven load-bearing by disabling it and watching its own bad write pass.

**Deviations from §3 as written, each deliberate:**
1. **Persistence lives in the producer, not a PostToolUse bridge.** §3.1 assigns extraction to the
   producer (adopted) and persistence to a thin bridge. The producer already holds both the
   documents and the filesystem, so a bridge would add a second process, a second parse of the same
   escaped prose, and a failure mode where an uninstalled hook silently means no receipts ever. The
   typed receipt is still emitted in `structuredContent`, so the bridge remains buildable and any
   other host can consume it without re-mining prose — which was §3.1's actual purpose.
2. **Binding is at the PreToolUse mutation plane only.** §3.4's execution-plane, PostToolUse-audit,
   Stop-debt and CI-diff bindings are build item 6 and are not in this change.
3. **D5 (receipt integrity) is not implemented.** Its blocking form needs the outcome ledger and
   adjudication of build item 7; a D5 blocking on "the ledger looks odd" would be malfunction
   manufacturing a refusal, which §1.2 forbids. Absent or unreadable evidence is treated as no
   evidence, i.e. permitted.
4. **The stage is invoked from `ground-before-write.sh` rather than `implementation-guard.mjs`.**
   The §2 plane dispatchers are build item 3 and must land after battery v2 (item 2); wiring a new
   registration ahead of them is the out-of-order change the ranked build order exists to prevent.
   The recency wall's pure-bash contract is preserved and still asserted — the substance stage is
   the only part allowed a dependency, and it fails open on a missing node or checker (both proven
   by breaking them, not by comment).

### 3.9 A currency finding, not a decision (found 2026-07-27, re-verifying this ADR against later code)

**The capability-card fast lane reopens the exact gap §3.1 closed, for the questions it answers.**
`kb/card-lane.mjs` was wired into `kb/forge-mcp-all.mjs`'s `search_ruvnet` handler the same day
(commit `2f9726d`, timestamped AFTER this ADR's last commit) as a first responder tried on EVERY
query, BEFORE `searchAll()`. Read at `kb/forge-mcp-all.mjs`: a card-lane hit returns immediately
with `structuredContent: { cardLane: {...} }` — the branch returns before the code that calls
`evidence.recordAnswer()` (the line that emits the typed GroundingReceipt this section is about) is
ever reached. `kb/card-lane.mjs` itself has no receipt/evidence code of its own (grepped: zero
hits). So **a card-lane-answered query gets no GroundingReceipt at all**, and D1-D5 in
`plugin/scripts/grounding-substance.mjs` have nothing to check a following write against for that
query — permitted by §1.2's "malfunction ≠ decision" (no evidence reads as no contradiction), which
is the correct rule for a genuinely absent receipt but was written assuming every success path
produces one.

This matters because card-lane's own stated purpose — "does rUv already ship X? which tool do I
reach for?" — is the SAME question class as the founding incident (a question about whether
`rvf-wasm` exists locally, answered correctly, then contradicted in the write with zero enforcement).
The fast lane was built to make exactly that class of question fast; it was not built with the
fourth wall in mind, and nothing in its own commit or `card-lane.mjs`'s header mentions evidence
emission. This is not one of the four deliberate deviations in §3.8 — those describe scope not yet
built; this is a regression risk in scope §3.1 already claims is complete. Not fixed here (out of
scope for a doc-currency pass — this file records what the code does, it does not patch it): either
`kb/card-lane.mjs`'s hit path needs its own call into `kb/forge-evidence.mjs`, or the D1-D5 gate
needs to treat "answered via card lane, no receipt" as its own class rather than silently falling
back to "permitted".

**2026-07-28 live recheck:** the early-return omission above was subsequently fixed in
`kb/forge-mcp-all.mjs` (commit `430319e`): the card lane awaits `evidenceReady`, calls
`recordAnswer()`, and exposes the same `structuredContent.grounding` shape as the heavy lane.
The broader guarantee is still incomplete, however. A correct card hit whose prose contains no
fact recognized by `forge-evidence.mjs` produces no sources and therefore no grounding receipt.
The top-100 real-MCP smoke reproduced that exact state for the RuVector/HNSW card: cited file
present and answer correctly routed in 86ms, but `structuredContent.grounding` absent. The
remaining work is typed capability-card facts (or an explicit non-enforceable receipt class), not
another call-site bridge.

## §4 Learning that changes behavior — buildable vs ceremony, honestly split

**Real today (measured):** 27 Tier-1 lessons load every session (global-memory sqlite, read
live); gate-blocks.jsonl records catches; advocacy-outcomes has offered/dismissed with severity
budgets; dispatch-log.jsonl; the SONA queue with level-triggered flush; lesson-gate with owner
ratification; version-bump-gate already splices lesson text into refusals — the one existing
lesson→enforcement wire, and the template.

**One canonical outcome ledger** (GPT-5.6's schema, adopted): detectorId, channel, evidenceHash,
actionHash, decision, override, outcome, adjudicationSource, policyVersion, timestamp. Outcome
classes: `acted | ignored | overridden | confirmed_tp | confirmed_fp | intentional_exception |
unadjudicated`.

**Buildable now, deterministic:** (1) ACTED detection — the advised action observably follows the
offer within the session; (2) override adjudication where a machine verdict exists —
`--ci-override` receipts joined to the CI conclusion of that exact SHA (gate C++ v2 already
fetches it); where no machine verdict exists the row stays **unadjudicated, never scored**;
(3) contested-block detection (block + same action + skip token ≤60s); (4) the demotion/
circuit-open arithmetic of §1, loud.

**Ceremony, refused by name (converged):** "detectors tune themselves from prose lessons";
automatic promotion; any learned component weakening a hard gate online. A confirmed false
positive GENERATES a proposed scoped detector/policy change plus a new known-good fixture; the
change ships only if the corpus stays green, the incident replay still refuses, and all mutants
die. That is real learning. A prose lesson never creates a bespoke hook — gates scale with
decision planes, not lesson count (ADR-030).

## §5 Machine-wide propagation — how a lesson becomes enforcement

- **Tier 0**: global instructions (CLAUDE.md) — settled invariants, always loaded.
- **Tier 1**: machine global-memory — cross-project lessons (27 live), char-budgeted, loud
  cap-trip.
- **Tier 2**: per-project AgentDB — decisions, history, candidates.
- **Tier E (the missing rung, now explicit)**: enforcement definitions consumed by the four
  plane chokepoints as DATA — each carrying scope, source lesson IDs, detector version, effect
  ceiling, policy deps, known-good fixture, incident fixture, owner ratification, expiry/review
  (GPT-5.6's definition record, adopted).
- **Distribution tier**: `plugin/hooks/hooks.json` + packed artifact + active-generation spine —
  the ONLY channel that reaches other machines. Therefore the write wall
  (ground-before-write + grounding-stamp/receipt bridge) and the dispatch audit (route-dispatch,
  matcher `Task|Agent`, anchored) move from this machine's `~/.claude/settings.json` into the
  shipped plugin (opt-in via profile.json preserved — the gates already self-gate);
  marketplace-clone direct paths are retired; user settings keep machine-specific reminders
  only. SHELL change, `requiresRestart`, honestly flagged.

## §6 Per-hook contract (every registration, every layer)

`event · matcher (anchored) · layer · codeRoot · mode (advisory|blocking) · offBehavior
(silence|run|partial) · failureBehavior · timeoutSeconds (explicit) · warmP95BudgetMs ·
coldBudgetMs · stdoutCapBytes · stateRead · stateWritten · dependencies · reachesStrangers ·
owner` — shim-table entries carry it natively; out-of-shim hooks carry it in a checked-in
`hook-contracts.json`; the mesh lint fails any registration absent from both. Rules: prompt-path
timeout ≤5s, warm p95 <500ms, cold <2s (named startup exceptions must be measured); declared
timeout ≥ the body's statically derived worst case; plugin advisory stdout ≤4KB; exit 2 means
decision, crashes never do; one code generation per subsystem invocation; no state path with
concurrent writers and no coordinator.

## §7 Holistic mesh invariants (merged set — GPT's 15 ⊇ Fable's M1–M8)

1. **Registry completeness**: every active user, project, and enabled-plugin hook enumerated —
   six registries on this machine today, not one.
2. **One blocker** per (event, tool) pair — one decision aggregator, never competing blocking
   handlers from different code copies.
3. **One code generation** per subsystem invocation (kills the learn-capture straddle, F7).
4. **Off totality**: observable `run|silence|partial` under brain-OFF for every handler,
   including Stop (undecided today — F5).
5. **Timeout totality**: no missing timeout, no unit ambiguity — any value >60 is a wrong-unit
   bug by fiat.
6. **Budget integrity**: body worst-case fits the host timeout (kills F11).
7. **Speech ownership**: no plugin-layer unsolicited bytes bypass the chokepoint; out-of-plugin
   speakers enumerated + grandfathered explicitly (the honest form of F9).
8. **State ownership**: one writer/coordinator per state path (kills F10/F21).
9. **Decision precedence**: block > advisory > silence; no two modules emit contradictory final
   decisions.
10. **Load honesty**: budgets hold at 20 concurrent full-chain firings (flakiness observed twice
    under parallel load; a serially-passing suite is lying).
11. **Coexistence**: foreign hooks before/after ours fire exactly once; unrelated config stays
    byte-equivalent (ADR-053 §2.8).
12. **Broken-world**: advisory hooks silent; blockers emit only documented decisions.
13. **Packed-path fidelity**: tests execute the literal registered command from the packed
    layout — never the body directly (the adjacent-door defect, F16).
14. **Cross-host validity**: Claude Code AND Codex parsers accept shipped hook metadata (F17).
15. **Falsifiability**: every invariant has a seeded violating fixture that turns the suite red.

## §8 The mesh test suite — specified so it can fail

> **STATUS 2026-07-27.** The registry census + contract lint (build item 1) and battery v2 (build
> item 2) are shipped; `node scripts/hook-registry.mjs --lint --machine=0` is **clean on all 16
> repo-owned registrations** while the full machine-wide run stays honestly red on 52 machine-local
> findings (user layer + third-party), which is the intended split — we lint what we own and merely
> report what we do not. **Mutation proof is real, not claimed**: each of the seven battery
> assertions (hang, exit-code, stdout cap, orphan, latency margin, stderr trace, missing timeout) is
> individually disabled by rewriting `scripts/selfcheck.mjs`'s SOURCE into a temporary module, and
> its fixture is proven to go GREEN under the mutant before the mutant is deleted — an assertion
> that cannot be shown to be load-bearing is dead code, and the suite fails if any mutant survives.
> Still specified-but-unbuilt here: 20× concurrent load, broken-world sweep, OFF matrix,
> update-while-firing, fourth-wall replay, and the packed-artifact CI lane.

Registry census over all six registries; contract lint (M1–M9); battery v2 per ADR-053 §2 —
every literal registration with `CLAUDE_PLUGIN_ROOT` substituted to the packed layout, four
stdin regimes including **held-open** under an external process-group watchdog; broken-world
sweep; stream discipline; 20× concurrent full-chain load with warm/cold/p95 budgets;
coexistence sentinels; OFF matrix; single-refusal; update-while-firing; fourth-wall incident
replay (must REFUSE) + known-good corpus (local wrapper, direct rvf-wasm, human-selected CDN,
unrelated URLs, comments discussing esm.sh, unknown-but-not-disproved shapes advisory,
explicitly-absent symbol refused) + **mutation proof** (break each detector and each invariant
independently; every mutant killed or no release); artifact proof (packed install ubuntu +
windows, Codex/Claude parser smoke); exact-SHA gate C++ v2. **Run against today's machine the
census/lint suite is born red** (appendix B) — which is the proof it works.

## Ranked build order (converged; user-pain-avoided ordering; red-first per item)

1. **Merged-registry census + contract lint** (M1–M9). Red first: born red on F5, F6, F16–F19
   (the user-layer timeout fixes of 03:00 become regression fixtures, not findings).
2. **Hook battery v2** before changing any registration. Red first: held-open stdin exceeds
   budget today (F20); packed-literal cases expose the adjacent-door gap (F16).
   **SHIPPED 2026-07-27 (`scripts/selfcheck.mjs`, `tests/unit/selfcheck-battery.test.mjs`, 32
   tests, `npx ruvnet-brain --doctor --hooks`).** It reads the **INSTALLED** hooks.json — the packed
   cache copy Claude Code actually booted, never the checkout preimage — which is F16 closed at
   cause rather than tested around. F20 is **confirmed red and measured**: `ground-ruvnet`,
   `learn-flush`, `route-dispatch`, `design-wall`, `verify-interface`, `protect-brain-state`,
   `hijack-ruvnet`, `learn-capture` and `unprompted-runtime` each hang on at least one of the four
   regimes, and `session-start` emits 8923 bytes against a 4096 cap. **`session-start`'s two findings
   are CLOSED as of 2026-07-27** (branch `feat/advocacy-dial-1-5`): the flood and the `orphan` the
   stranger-matrix reported alongside it. Measured through the same door (`scripts/ci/
   stranger-scenario.mjs --scenario healthy`, a `npm pack` install into a virgin HOME): **10652/9127
   bytes → 3663 bytes, all four regimes × both sources, zero contract violations**, verdict line
   `✓ Self-check passed`. THE PLAYBOOK's full text moved to
   `plugin/skills/ruvnet-brain/PLAYBOOK.md` and the hook now injects a directive plus a pointer;
   the three background jobs moved out of the hook's process group through the new
   `plugin/scripts/detach.mjs`, each with an explicit TTL and a receipt. Both guards were proven
   live by mutation: +5KB of filler reproduces 8× `stdout-flood`, and a bare `&` job that outlives
   the parent reproduces 8× `orphan` with `survivors=true`. The remaining `session-start` items in
   the table below (the other hooks' hangs, F3) are untouched and still item 3's.
   Every finding was reproduced
   with plain `timeout` + pipes independently of the checker (details in ADR-053 §2). F3 also
   reproduces here as a `double-registration` violation, from `lintM1` — reused, not reimplemented.
   Per this ordering the findings are **recorded, not fixed**; item 3 closes them.
   Two deliberate scope refusals in that implementation, both from §6: the user's own hooks and
   third-party plugins are **enumerated and reported but never executed** and never counted as
   violations — inventing a verdict for someone else's hook is the fiction §6 refuses by name.
   Contracts are **parsed** from the shim dispatch TABLE + `hook-contracts.json` (via
   `scripts/hook-registry.mjs`), never hand-copied, so a drifted list cannot turn a regression green.
3. **Four plane dispatchers**: Stop through the shim with a decided offBehavior; stale project
   Stop override deleted; duplicate Task/Stop blockers removed; one parse per event; learn-flush
   budget rebalanced (F11) and flush path spine-resolved (F7).
4. **GroundingReceipt at retrieval** (`forge-mcp-all.mjs` structuredContent + evidence store).
   Red first: incident fixture proves the term/timestamp stamp carries no substance.
5. **D1–D5 + policy file + scoped one-use override.** Red first: the esm.sh write passes today
   (measured, `LIVE_GATE_EXIT=0`) and must refuse after; known-good corpus zero hard false
   blocks; mutants killed.
6. **PostToolUse grounding debt + continuation-gate consumption + diff-level CI detector.** Red
   first: an opaque Bash generator introducing the contradiction escapes today; afterwards it
   must hold Stop until repaired or overridden.
7. **Outcome adjudication + loud demotion/circuit-open.** Red first: precision-0.2 fixture must
   demote AND announce; a suppressed announcement fails the test; unadjudicated overrides must
   not score.
8. **Distribute the walls** (plugin hooks.json, `Task|Agent` anchored; retire clone paths;
   installer/uninstaller updated). Red first: fresh packed stranger install, Agent-named
   undeclared dispatch + contradicting write — both pass today, both must refuse exactly once.
9. **Speech-plane honesty**: ground-ruvnet footer as a candidate; out-of-plugin speakers
   enumerated in hook-contracts.json. Red first: M7 lint red on the current footer bypass.
10. **Ship only through artifact + exact-SHA gates** (ADR-053 §3/§4). ADR-055 moves to
    Implemented only when the packed live path refuses the original incident.

## Consequences

- The grounding claim becomes honest: console states `SUBSTANCE-BOUND | SEARCH-ONLY | OFF`.
  At ADR time it had to say SEARCH-ONLY. Since §3.8 (v3.9.88-dev) a machine whose bundle carries
  the substance writer reports SUBSTANCE-BOUND, and one whose bundle predates it still reports
  SEARCH-ONLY — derived from the evidence ledger's mtime, never asserted. The ADR itself stays
  Accepted rather than Implemented until the packed live path refuses the original incident
  (ranked build order item 10).
- ADR-012 is narrowed (its stamp = recency layer only), not superseded; ADR-023's spine charter
  is finally total (Stop included); ADR-054's off-contract becomes machine-readable for every
  registration, not just the shim's eleven.
- Two SHELL changes (plane dispatchers; distributed walls) are `requiresRestart` — flagged,
  rare, honest per ADR-023 §4.
- The mesh suite is born red; the census appendix is its first fixture set.

---

## Appendix A — Hook census (this machine, 2026-07-27, post-03:00 fixes; spine gen 22 = 3.9.85-dev)

> **Known stale as of the 2026-07-27 re-verification, flagged rather than silently left wrong:**
> `plugin/hooks/hooks.json` gained a 16th plugin-layer registration the same day, after this census
> was written — `signal-watch` (PostToolUse, matcher `^Bash$`, advisory, silence, 5s; commit
> `1978088`, ADR-058 §D3's external-signal watch plane). The counts below (15 plugin-layer / 42
> total) are therefore off by at least one (16 / 43) and the per-event chain counts under
> "Per-event chains" that include Bash/PostToolUse are undercounted by the same one hook. Not
> re-measured or re-timed here — a full re-audit of this appendix is its own piece of work, not a
> doc-currency fix — but the discrepancy is real and should not be read as current.

**42 active handler registrations across six registries** (GPT-5.6 count, spot-verified):
RuvNet Brain plugin 15 · user settings 11 · project settings 2 · security-guidance 9 ·
vercel 4 · superpowers 1.

**Layer P — `plugin/hooks/hooks.json`** (ships to every installer; bodies hot via spine):
P1/P2 SessionStart startup|resume → session-start (advisory, partial, 5s). P3 UserPromptSubmit
`.*` → ground-ruvnet (advisory, silence, 5s; warm 153–181ms). P4 UserPromptSubmit `*` →
unprompted-speech (blocking, silence, 5s; warm 225–265ms). P5 PreToolUse `Write|Edit|Bash` →
hijack-ruvnet (advisory, silence, 5s; 69–73ms). P6 PreToolUse `Task|Agent` → route-dispatch (advisory audit,
run, 5s). P7 PreToolUse `^(Write|Edit|MultiEdit|NotebookEdit)$` → protect-state (blocking, run,
5s; 61–65ms). P8/P9 PreToolUse `Bash` → verify-interface / design-wall (blocking, run, 5s;
201–204 / 170–175ms). P10/P11 PreToolUse write/bash → unprompted-speech (blocking, silence, 5s;
236–241 / 261–368ms). P12 PostToolUse `Write|Edit|MultiEdit|Bash` → learn-capture (advisory,
silence, 5s). P13 PostToolUse `Write|Edit|MultiEdit` → md-stamp (advisory, silence, 5s). P14
SessionEnd `.*` → learn-flush (advisory, silence, 30s). P15 Stop `*` → continuation-gate
**direct, NOT via shim** (`|| true`, 10s; 52ms).

**Layer U — `~/.claude/settings.json`** (this machine only; installer writes none of these):
U1–U3 SessionStart date-awareness (3s) / architecture-reminder (3s) / agentdb-ensure (5s — also
loads the 27 Tier-1 lessons). U4 PreToolUse `(Edit|Write|Bash)` config-aware-hook (2s). U5
PreToolUse `Write|Edit|MultiEdit` → marketplace-clone ground-before-write (5s). U6 PreToolUse
`Task|Agent` → marketplace-clone route-dispatch (**5s — fixed 03:00 tonight; was ABSENT → 600s
default**). U7 PostToolUse `(Write|Edit|MultiEdit)` adr-qa-auto (3s; python3). U8 PostToolUse
`.*search_ruvnet` → marketplace-clone grounding-stamp (5s). U9 UserPromptSubmit git-push-age
(2s; 80–86ms). U10/U11 PreCompact + SessionEnd agentdb-autocapture (30s each). **All Layer-U
timeouts were milliseconds-intent values (2000/3000/5000/30000) in a seconds field until tonight
— fixed 03:00 with backup; live doc verified: timeout is seconds, default 600 (30 on
UserPromptSubmit).**

**Layer J — project `.claude/settings.json`**: J1 PreToolUse `Bash` version-bump-gate (5s; 5ms).
J2 Stop → repo continuation-gate (10s) — its own `_note` says remove at spine ≥3.9.34; spine is
3.9.85.

**Layer T — third-party plugins (GPT-5.6's find, verified at file:line)**: security-guidance
2.0.6 — 9 handlers incl. SessionStart `timeout: 180` (hooks.json:10) and a Stop reviewer with
`asyncRewake: true` (hooks.json:81-87); vercel 0.45.1 — 4 handlers, no timeouts; superpowers
6.2.0 — 1 handler, no timeout. Thirteen third-party handlers default to 600s.

**Layer D — dead inventory**: 7 unregistered gate scripts in `~/.claude/hooks/` + `archive/`;
`kling-preflight.sh` skill-owned (ADR-0014); ~30 other projects carry their own settings hooks.

**Per-event chains (this repo)** — hooks fire in PARALLEL (live doc, verbatim: "All matching
hooks run in parallel, and identical handlers are deduplicated automatically" — none of the
duplicates below are identical, so none dedupe): Bash = 6 hooks, warm wall ≈ 330–370ms, CPU sum
≈ 0.83s; Write/Edit = 5; Task/Agent = 2 blocking from two code copies; UserPromptSubmit = 3
(+ security-guidance + vercel layers); Stop = 3 behaviors (P15 + J2 + security asyncRewake);
SessionStart worst-case is security-guidance's 180s; SessionEnd = 3 concurrent state writers.

## Appendix B — Conflict matrix (Fable F1–F15; GPT-5.6 additions F16–F23; convergence marked)

- **F1** Timeout-unit schism, user layer — **fixed 03:00 tonight; now a regression fixture.**
- **F2** Untimed blocking route-dispatch (user layer, 600s default) — the ADR-053 duel find
  recreated one layer up — **fixed 03:00 tonight; regression fixture.** (Both duelists.)
- **F3** Subagent-hook matcher split — **fixed 2026-07-28; regression fixture.** The redundant
  user-layer dispatch registration was removed, leaving the shipped plugin's anchored registration
  as the single audit. The merged-registry test now fails if a second copy reappears. (Both.)
- **F4** Anchoring inconsistency inside hooks.json (`^(...)$` at :71/:101/:111 vs unanchored
  :51/:123); NotebookEdit hits hijack/learn-capture by substring accident. (Fable.)
- **F5** Stop bypasses the spine — no table entry, no mode, no offBehavior; contradicts the
  file's own `_note`. (Both.)
- **F6** Double continuation-gate from two code roots, deduped only by a shared cooldown-lock
  path — incidental, not contractual; J2's removal condition satisfied 50 versions ago. (Both.)
- **F7** learn-capture.sh:103 resolves its background flush from `CLAUDE_PLUGIN_ROOT`/clone,
  never the spine — version-straddling inside the learning pipeline. (Both.)
- **F8** The write wall is not distributed: user-settings-only, marketplace-clone paths,
  installer writes none of it; SECURITY.md says so honestly. (Both.)
- **F9** "Sole writer of unprompted bytes" is true only inside the plugin layer — ≥9 machine
  speakers outside any dial/ledger. (Both.)
- **F10** SessionEnd two-writer collision (learn-flush + autocapture; GPT adds vercel cleanup —
  F21). (Both.)
- **F11** learn-flush worst case 48s (8 × 6s, learn-flush.mjs:20,55) inside a 30s timeout
  (hooks.json:151). (Both.)
- **F12** Per-Bash CPU tax ≈0.83s, same payload parsed ~10×; verify-interface/design-wall spawn
  node 3–4× each for field extraction. (Fable; GPT's parse-once dispatchers are the cure.)
- **F13** The 24h stamp remains ceremony post-fix: recency + genuine result, never obedience;
  one stamped search opens a day of contradicting writes. (Both — the founding finding.)
- **F14** Off-contract coverage: `offBehavior` exists only for the shim's 11; Stop/user/project/
  third-party undeclared. (Fable.)
- **F15** Consent wall's documented Bash hole (protect-brain-state.sh:18-22). (Both.)
- **F16** (GPT) The test suite cannot see the merged registry — `PLUGIN_HOOKS_JSON` points only
  at the brain's file (hook-contract.test.mjs:46); the existing battery tests bodies directly,
  not the literal registered command (hook-battery.test.mjs) — the adjacent door.
- **F17** (GPT) Codex's plugin hook parser rejects `hooks.json`'s `_note` field ("unknown field
  '_note'", recorded in the duel-46 rerun transcript) — cross-host metadata validity was never
  tested.
- **F18** (GPT, verified) Thirteen third-party handlers with no timeout (600s default);
  security-guidance SessionStart carries an explicit 180s — dominating every cold start on this
  machine.
- **F19** (GPT, verified) Three independent Stop behaviors (brain, project, security-guidance
  `asyncRewake`) can continue or rewake the same completed turn.
- **F20** (GPT, verified against source) `unprompted-runtime.mjs` reads stdin
  (`fs.readFileSync(0)`, :153) BEFORE any deadline exists (:167) — a held-open stdin defeats the
  internal budget entirely and eats the host's full 5s on every prompt. The canonical-hang class
  of ADR-053 §2.2, live in the newest chokepoint.
- **F21** (GPT) SessionEnd lifecycle ordering: brain learn-flush + user autocapture + vercel
  cleanup run concurrently with no coordinator (M9).
- **F22** (GPT, verified in source) `rvf-browser.html` itself offers a CDN alternative — network
  posture cannot be a store-level verdict; policy file required (§3.2). This finding reshaped
  D1.
- **F23** (issue #48, verified in current source) Interface verification still governs at an
  unstructured boundary. The issue-#44 `commandNodes()` classifier is materially safer than the
  four regex generations it replaced, but raw Bash remains a string language whose executable
  structure must be inferred. Long-term, managed ecosystem commands move to a finite,
  name-addressable tool surface with an explicit safe default for unknown names; shell parsing
  shrinks to the unavoidable raw-Bash remainder. Until executable boundary-migration tests land,
  this remains open and blocks a claim that the architecture has eliminated the defect class.

**Post-authoring status (found 2026-07-27, re-verifying this ADR against later code — commit
`95cf72e`, "the D9 hook-hardening pass"):** F20 (held-open-stdin hang, confirmed red in ADR-053 §2
and named here as blocked on build item 3) and F11 (learn-flush's 48s-worst-case-inside-a-30s-
timeout) are **both now fixed**, but NOT via item 3 (the four-plane dispatchers, which have not
landed — hooks.json still carries the same per-entry table structure, no unified dispatcher) as
this ADR's ranked build order predicted. They were closed directly, per-body, in a separate
hardening pass: 11 hook bodies (`design-wall`, `verify-interface`, `protect-state`,
`route-dispatch`, `version-bump-gate`, `learn-capture`, `ground-before-write`, `grounding-stamp`,
`lesson-hooks`, `ground-ruvnet`, `hijack-ruvnet`) now return in 1.9-3.5s against held-open stdin
(measured, per that commit's message); `learn-flush` is now deadline-aware (18s) with per-call
timeout clamped to the remaining budget. The fix arrived out of the sequence this ADR's build
order assumed, but the fixes themselves are real and measured — worth recording so the build
order isn't read as still-blocking work that has, in fact, already landed.

## Adversarial duel record (2026-07-27, per the standing order)

**Process failure, recorded because the record is the point:** the first GPT-5.6 run produced
nothing twice — both output files were 39-byte stubs reading "Reading additional input from
stdin..." (codex launched with stdin never closed, 00:02 and 01:17). The Fable side proceeded
solo, was marked "not independently duel-verified", and the GPT runs were RERUN with the brief
delivered correctly (transcripts: `duel-46-gpt-r2.out`, 1.5MB; `overnight-gpt-r2.out`, 3.3MB).
This ADR is the two-sided synthesis. During the same night, the two live user-layer defects both
sides ranked most urgent (F1/F2) were fixed at 03:00 with backup; the ADR records them as
regression fixtures rather than open findings.

**Converged independently (the decision):** the block/interrupt/advise law bound to substance
with malfunction ≠ decision; asymmetric promotion (human-ratified) vs automatic loud demotion at
the 0.60 floor; four planes, one chokepoint each, parse-once; deterministic contradiction
detectors only in the hot path — no LLM judge, no allowlists, no retrieval-absence blocks; no
second Stop hook — grounding debt through continuation-gate; the same detector engine at
commit/push/CI; the wall distributed via the plugin, clone paths retired; one canonical outcome
ledger with unadjudicated rows never scored; the mesh suite born red, battery v2 with held-open
stdin under an external watchdog, 20× load honesty, mutation proof; per-hook contracts across
every registry. The conflict matrix converged on F2/F3/F5–F9/F10/F11/F13/F15 from the same
file:lines.

**GPT-5.6 found, Fable missed (folded in with attribution):** the three third-party registries
and the 42-registration count (F18); the Codex `_note` rejection (F17); the held-open-stdin hole
in the newest chokepoint (F20); the merged-registry blindness of the existing tests (F16); the
triple-Stop interaction (F19); the receipt-at-retrieval architecture over PostToolUse prose
mining (§3.1); the D3 authority correction — retrieval silence is not contradiction (§3.3); the
user-owned policy file dissolving the source's own CDN ambiguity (F22 → §3.2); receipt-integrity
D5; the circuit-open state for blocking detectors; the SUBSTANCE-BOUND/SEARCH-ONLY/OFF console
honesty state; the enforcement-definition record for Tier E.

**Fable found, GPT missed:** the anchoring inconsistency and NotebookEdit substring accidents
(F4); the measured warm latencies and the per-Bash CPU sum (F12); the offBehavior coverage gap
as a totality requirement (F14 → M4); the wrong-unit-by-fiat rule (any timeout >60 fails);
the staged consolidation path (shared parse before SHELL-change dispatchers).

**Resolved disagreements (both positions recorded above):** receipt origin — GPT's
retrieval-boundary receipt adopted over Fable's PostToolUse extraction, on the evidence of this
repo's own quote-escaping history (§3.1); D3 authority — GPT's correction adopted (§3.3);
consolidation depth — GPT's end-state via Fable's staging (§2); advisory LLM judge — deferred
past v1 (§3.7.1); override human-terminal requirement — Fable's refusal shipped with GPT's
clause as the pre-agreed escalation (§3.5); Task-prompt scanning — Fable's refusal shipped,
delegation drift goes to the interrupt tier (§3.7.9).

## Capacity-aware independent-work advisory (2026-09-19)

The shared UserPromptSubmit plane may add a context-only recommendation for clearly substantial,
independently splittable work. It uses bounded local memory-pressure percentage, swap, compressor
bytes, and normalized one-minute system load per logical CPU. The normalized-load value is a CPU
pressure proxy, not measured CPU utilization. Trivial prompts exit silently before any capacity
probe; incomplete probes fail open to a serial recommendation.

Resource headroom limits concurrency, but it does not prove that agent tools or runtime slots exist.
When a trustworthy total runtime cap is present in host metadata, it is the hard limit; lower
configured worker counts and the number of independent work units further reduce the recommendation.
If the host cap is unknown, the advisory uses four total agents as a conservative ceiling, explicitly
labels the runtime limit unknown, and tells the coordinator to inspect the live tool/harness cap
before dispatch. Four is not a universal ceiling. This hook adds context only: it never spawns a
worker, calls a paid execution API, blocks a turn, or claims that work is running. The coordinator
must launch real non-overlapping worker tasks through available tools and verify their results.

## Currency log
| 2026-11-29 | Review `2fa2676ffd68` (v5.5 reconciliation): decision unchanged — the four-plane mesh and block/interrupt/advise contract remain intact (`impl: built` stays capped by uncalled experience fixtures). `plugin/scripts/capacity-aware-parallel-work.mjs`, `plugin/scripts/unprompted-runtime.mjs`, `plugin/scripts/hook-shim.mjs`, `plugin/hooks/hooks.json`, `plugin/hooks/codex-hooks.json`, and `kb/forge-mcp-all.mjs` added High (`5`) default proactivity, multi-turn `conversation-observer.mjs` (`30778418`), atomic 3-strike `hook-circuit.mjs` (`6d135628`), 16s SessionStart budget (`8a58dac2`), and v5.5 pure `formatCompactReceipt` in `kb/forge-evidence.mjs` (`e7f4a178`, `ADR-108` hosted Fourth Wall persistence). | Reviewed `git diff bb48f5a1..HEAD` across `plugin/hooks/hooks.json`, `plugin/hooks/codex-hooks.json`, `plugin/hooks/hook-contracts.json`, `plugin/scripts/hook-shim.mjs`, `plugin/scripts/unprompted-runtime.mjs`, `plugin/scripts/capacity-aware-parallel-work.mjs`, `plugin/scripts/continuation-gate.mjs`, `plugin/scripts/session-start-core.mjs`, `kb/forge-mcp-all.mjs`, and `kb/forge-evidence.mjs`. |
| 2026-10-25 | Review `ab7d474643fb` (4.7.20): decision unchanged. `plugin/scripts/session-start-core.mjs` admits one maintainer-gated NTFY count line (no message text, so a public topic cannot put words into a session); no proactive behaviour changed. | Reviewed the `plugin/scripts/session-start-core.mjs` diff 5b1f5c59..HEAD; session-start-core-parity covers the line and its entitlement gate. |
| 2026-10-19 | Dream Cycle (memory-durability): decision unchanged. `plugin/scripts/continuation-gate.mjs`'s `save()` moved — `fs.writeFileSync(LEDGER, ...)` replaced with `writeAtomic(LEDGER, ...)` (imported from `plugin/scripts/user-settings.mjs`) | `writeFileSync` truncates the work-ledger in place before writing the new bytes; a process killed between those two steps (this gate fires on every Stop, so it is killed often, not rarely) left the ledger empty, and `load()`'s catch-all silently read that as "nothing was ever committed" — discarding every item a prior turn agreed to do. Pure durability fix, same house pattern already governing nothing new: no hook, matcher, timeout, silence rule or dial in this mesh changed, and what the gate may force is unchanged. Source: `plugin/scripts/continuation-gate.mjs`, `tests/unit/continuation-gate-ledger-write-safety.test.mjs` (new; red on the removed `writeFileSync`, green on `writeAtomic`, reproduced via `git stash`). |
| 2026-10-15 | Review `5d2c050f38c2`: decision unchanged. `plugin/scripts/continuation-gate.mjs` moved in 4.7.9 | The observed-work advisory line (open SLA-breach issues, red CI, open PRs, security alerts) is printed only under `RUVNET_STOP_NUDGES=full`; what the gate may force is unchanged. No claim-audit rule, receipt or verdict changed. Source: `plugin/scripts/continuation-gate.mjs`, `tests/unit/continuation-gate-quiet-default.test.mjs`. |
| 2026-10-15 | Review `17ce0172df1b`: decision unchanged. `plugin/scripts/hook-shim.mjs` and `plugin/scripts/agentdb-recall.mjs` moved in 4.7.8 | The per-prompt advisory hooks (`unprompted-speech`, `capacity-aware-parallel-work`, `grounding-turn-gate`) are silent through the shim unless `RUVNET_STOP_NUDGES=full`, and a timed-out or unavailable AgentDB recall is silent by default. No registration, matcher, timeout, mode or offBehavior changed; the blocking decision-gate, the grounding directive and the silent capture hooks are untouched. Source: `plugin/scripts/hook-shim.mjs`, `tests/unit/continuation-gate-quiet-default.test.mjs`. |
| 2026-10-15 | Review `529c46dd7208`: decision unchanged. `plugin/scripts/continuation-gate.mjs` moved in 4.7.7 | An assistant promise whose completion verdict cannot be PASS was forced at every Stop forever; it is now forced at most three times, counted beside the ledger, then retained as deferred and never marked completed, and the gate is quiet by default unless `RUVNET_STOP_NUDGES=full` (only an explicit user objective or a capability claim contradicted by typed evidence still speaks). No claim-audit rule, evidence receipt or verdict changed; a completion claim is still never marked verified by prose. Source: `plugin/scripts/continuation-gate.mjs`, `tests/unit/continuation-gate-quiet-default.test.mjs`. |
| 2026-09-27 | Currency review: decision unchanged. Motion: hook-shim TABLE corrections and a UserPromptSubmit fix so hooks stop firing on harness-generated messages -- the latter directly serves this ADR's meshing goal rather than contradicting it. | Reviewed `plugin/hooks/hooks.json`, `plugin/hooks/codex-hooks.json`, `plugin/hooks/hook-contracts.json`, `plugin/scripts/continuity-hook-policy.mjs`, `plugin/scripts/hook-shim.mjs`, `plugin/scripts/capacity-aware-parallel-work.mjs` against the commits listed above; reviewed_digest dc38f53f369a. |
| 2026-09-19 | Reviewed and added the narrowly classified `capacity-aware-parallel-work` UserPromptSubmit context advisory on Claude and Codex. It samples memory pressure, swap, compressor bytes, and load-per-core only for substantial work; unknown measurements default to serial, unknown runtime capacity has a conservative four-total-agent ceiling, and any reported runtime cap, configured worker ceiling, or identified work-unit count can only lower the recommendation. No agent spawn or user-facing speech is performed by the hook. The source also requires real tool availability and completion evidence before a coordinator claims workers ran. reviewed_digest 51b1698e64f7. | Reviewed `plugin/scripts/capacity-aware-parallel-work.mjs`, `plugin/scripts/hook-shim.mjs`, `plugin/scripts/continuity-hook-policy.mjs`, `plugin/hooks/hook-contracts.json`, `plugin/hooks/hooks.json`, `plugin/hooks/codex-hooks.json`, and `tests/unit/capacity-aware-parallel-work.test.mjs`; `node scripts/hook-retirement-check.mjs` PASS and capacity-focused Vitest 7/7 PASS. |
| 2026-09-12 | Currency review at commit 55f98705: decision unchanged. Two governed paths moved: `plugin/hooks/hooks.json`/`codex-hooks.json` (`ef2b8e12`, this session's hook-parity work — Codex write-route parity and the new grounding-turn-gate Stop pair; unrelated to proactivity/mesh semantics) and `kb/forge-mcp-all.mjs` (`55f98705`, a card-lane routing fix — an explicit-`k` check so an omitted `k` reaches the fast card lane instead of always deferring to source retrieval; a retrieval-latency bugfix, not a proactivity/mesh change). The other governed paths in the drift window did not move. | Reviewed `plugin/hooks/hooks.json`, `codex-hooks.json`, `kb/forge-mcp-all.mjs` diffs in full against commits `ef2b8e12` and `55f98705`. |
| 2026-09-11 | Currency review at commit 7296c984: decision unchanged; the plane re-converged toward §2 and Appendix A. `plugin/hooks/hooks.json`: `76632b15` dropped four registrations (`unprompted-speech`; `session-snapshot` at Stop, PreCompact and SessionEnd) and added `PostEdit`, which is not a host event; `9c45d408` restored 85f584b2; `7b8e6e73` registered `ground-ruvnet` at UserPromptSubmit — where Appendix A's 2026-07-27 census already had it before `00526b12` retired it — plus `decision-gate write` (PreToolUse, ADR-067) and `grounding-stamp` (PostToolUse); `hooks:check` PASS with nine registrations. `codex-hooks.json` likewise (+6/−1 vs 85f584b2). `plugin/scripts/unprompted-runtime.mjs` +10/−2 vs 85f584b2 (`1380c98b` passes RUVNET_ADVOCACY_ROUTE_BUDGET_MS explicitly, a no-op; 27/27 tests). `session-start-core.mjs` identical to 85f584b2. `ground-ruvnet.sh` itself did not move. §1's block / interrupt / advise law is untouched; the second UserPromptSubmit owner is recorded as ADR-040's amendment. | Reviewed `plugin/hooks/hooks.json`, `plugin/hooks/codex-hooks.json`, `plugin/scripts/unprompted-runtime.mjs`, `plugin/scripts/ground-ruvnet.sh`. reviewed_digest 9a057f3b2269. |
| 2026-09-09 | Reviewed the governed proactivity surface after the North Star D2/D5 repairs; the weakest governed members are the experience test fixtures, which are built but have no production caller, so the stored implementation claim is now honestly `built`. | Source digest 89b16f14daff; tests/experience/scenarios.json; tests/experience/report.test.mjs; tests/mesh/coexistence.test.mjs. |
| 2026-08-30 | SessionStart now emits factual health/action state only and suppresses the active footer when the brain is off. CI signal details are phrased as evidence, not response instructions, so quiet mode retains the workflow, conclusion, and inspection command. | `plugin/scripts/session-start-core.mjs` and `tests/unit/session-start-core-parity.test.mjs` close the noisy-hook path reported by the user; `tests/unit/signal-lifecycle.test.mjs` protects the evidence line. |
| 2026-08-12 | **The flywheel advisory now distinguishes CONFIGURED from OPERATIONAL (issue #138). No hook, threshold, silence rule or dial changes — one advisory's PREDICATE and copy do.** | `ground-ruvnet.sh` treated any occurrence of `RUFLO_HARNESS_LOOP` in `.claude/settings.json` as proof the flywheel was on, then went silent. Verified against rUv's source at `f35c545`, not recalled: `harness-worker.ts:41` tests `process.env.RUFLO_HARNESS_LOOP` inside the DAEMON process, and `:54` returns `reason: 'opt-in required'` when it is absent — so a settings file proved only that a file mentions a name. The result was a false ENABLED, which is worse than a false disabled because nobody goes looking. The detector now has three states (off / declared / on) and only the process environment proves the third; the advisory fires on `declared` and says "Configured is not operational". The guidance also gained the second, non-optional gate — the hash-pinned project anchor `.claude/eval/flywheel-anchor.manifest.json` (`harness-project-anchor.ts:186`, `:32`; ruflo #2840 / PR #2848) — without which a downstream repo fails closed, so the previous "TURN IT ON" could not produce a working setup. Both data gates are now stated (12 patterns to harvest, 20 held-out tasks to generate) and the user is told how to VERIFY (`ruflo hooks intelligence --status`) rather than trust a proxy. Same shape as #136: a surface reporting a proxy as if it were the answer. Guarded by `tests/unit/flywheel-configured-vs-operational.test.mjs`, mutation-proved — restoring `FLYWHEEL=on` for the declared case fails the TEETH case. |
| 2026-08-10 | **PreToolUse speech now routes through the decision gate; no hook, threshold, silence rule or dial changes.** | ADR-067 made one process the sole author of a refusal AND the forwarder of the advisory envelope on the write path, so there is now one place that can speak or refuse instead of two racing. The mesh's own producers are untouched; `tests/integration/unprompted-speech-registry.test.mjs` still proves no bare producer can be wired. Side effect worth recording: the gate's anchored matchers retired two known F4 defects (`Write|Edit|Bash` and bare `Bash` were unanchored and selected tools nobody chose). |
| 2026-08-10 | `plugin/scripts/lesson-bridge.mjs` gained a Windows-safe entrypoint guard. **No hook, threshold, silence rule or dial in the mesh changes.** | The file is a CLI run by the nightly, not a hook, and the change is confined to how it answers "am I the entrypoint" — `fileURLToPath` instead of `URL().pathname`, and a `try` around `realpathSync`, matching `hook-input.mjs:538`. It fired as `ENOENT: lstat 'D:\D:'` in windows-unit, failing the importing SUITE rather than any assertion. Swept across every shipped `.mjs` and pinned by `tests/unit/entrypoint-guard-safety.test.mjs`; nothing the mesh emits, suppresses, or times was touched. |
| 2026-08-06 | The continuation gate gained two SOURCES — open PRs and GitHub security alerts. No hook, threshold, silence rule or dial in the mesh changes; the gate simply stops being blind to two kinds of outstanding work. | The gate had three inputs: ledger items registered via `--commit-to`, issue-SLA breaches, and red CI. PRs #117, #118 and #119 were opened, every required check passed, and at the Stop boundary it said nothing — correctly by its own logic, since `open` was genuinely empty. The `|| true` on its registration is NOT the cause and is harmless: it delivers via `additionalContext` and exits 0 (`continuation-gate.mjs:336-344`), never via its exit code. `openPrWork()` treats green as merge-it and red as fix-it, and keeps `pending` SILENT because a run in flight is not yet evidence — the same discipline `redCiOpenWork()` already applies. `securityAlertWork()` surfaces Dependabot/secret-scanning/code-scanning at HIGH+CRITICAL only, with secret-scanning always, because the owner had been relaying those from GitHub emails by hand. Producer is `issue-watch.mjs`, which already writes the artifact the gate reads — no second writer, no network call at the Stop boundary. Proven live: it wrote `prs:[#119:failing]` and that is how the release-qe orphan on #119 was found. 25/25 across all three gate suites. |
| 2026-08-06 | `anticipate.sh`'s hard watchdog now forks its `sleep` as its OWN child and reaps it. No behaviour in the mesh changes; what changes is that the hook leaves no process behind. | Waking L4 made the watchdog reachable for the first time on a real install, and `release-qe` immediately failed the orphan contract in BOTH stdin regimes: `left descendants alive after SIGTERM to its process group`. `kill` signalled the subshell while the `sleep` it forked was orphaned; `selfcheck.mjs` §5 uses `WATCHDOG_GRACE_MS = 2000`, the SAME 2000ms as the sleep, so it always outlived the probe by the spawn delta — deterministic on ubuntu, green on macOS, and both CI runs failed identically. Measured with unique markers on a fresh baseline: old form leaves 1 orphaned sleep, new form leaves 0. A `trap`-based variant was tried FIRST and measured WORSE (it defeats the shell's exec optimisation and leaked where the original did not); it was reverted rather than shipped. |
| 2026-08-06 | The proactive mesh's own modules moved INTO the payload (`plugin/scripts/`), and `scripts/` now holds `export *` shims. The mesh contract is unchanged — every hook, threshold, silence rule and dial behaves identically; what changed is that on a real install they now EXIST. | ADR-065. Only `plugin/` reaches a user (`marketplace.json` `"source": "./plugin"`; `stagePayload()` copies it verbatim) and every shipped layout flattens it, so `goal-match.mjs`, `capability-registry.mjs` and `advocacy-outcomes.mjs` — which lived only in repo-root `scripts/` — resolved to nothing. Measured on an install-shaped flattened fixture with no module env vars: `main` → `anticipate.sh --status` prints `advocacy-outcomes module not found at <fixture>/../../scripts/advocacy-outcomes.mjs` (the `$SELF_DIR/../..` overshoot); after the move the same fixture renders the real dismissal ledger. `unprompted-runtime.mjs:85` carried the identical `CODE_ROOT` overshoot for `user-settings.mjs` (the 1–5 dial) and `advocacy-outcomes.mjs` (the ledger), both of which `catch` to defaults — so the dial was silently unread on every real install; it now resolves from `SCRIPTS_DIR`. Guarded by `tests/unit/payload-self-contained.test.mjs`, proven to fail by removing a module from the payload: `plugin/scripts/anticipate.sh → goal-match.mjs … degrades to SILENCE`. |
| 2026-08-06 | **REVERTED, not fixed.** The `readable`-drain approach to the Windows held-open pipe is withdrawn from `hook-input.mjs`; `readStdinBounded` stays exactly as it is on `main`. Two independently-measured failures, in opposite directions, from the same root cause. | **Attempt 1 (`onData` on the read chunk) FAILED OPEN.** `read()` itself emits `data`, so every byte was counted twice: a 79-byte envelope returned as **158 bytes** of the payload concatenated with itself, `JSON.parse` threw, every gate field read `''`, and the PreToolUse wall waved commands through on every Windows invocation. CI surfaced it only as 30 downstream assertions in `codex-lifecycle-hooks` and `continuation-gate` (`expected '' to contain 'ruvnet_cli_help'`), run `30858227845`. **Attempt 2 (drain only) HUNG.** Measured against a held-open pipe with `platform` forced: `main` exits in 118ms, the drain-only version **never exits (>2000ms)** — reproducing `routing-outcome-capture.test.mjs > the registered observer exits when the host leaves stdin open`, `expected true to be false` (i.e. `timedOut`), windows-unit job `92610172373`. **Common root cause:** attaching a `readable` listener pins stdin in paused mode permanently — `resume()` computes `flowing = !readableListening` and cannot undo it — so the drain becomes the only byte path AND the stream's exit lifecycle changes. That is a lifecycle change, not a parsing tweak, and it cannot be corrected by a one-line edit. The original intermittent `SessionStart: waited for stdin EOF` symptom remains OPEN and needs a design that does not attach `readable` to `process.stdin`. Recording the two measurements so the next attempt does not rediscover them. |
| 2026-08-03 | Bounded the shared hook-input parser on Windows inherited pipes by draining readable bytes and polling until the existing idle/empty deadlines. | Post-merge main CI run `30847567626` failed only `swarm-slot-recycler.test.mjs` on Windows because the held-open envelope was not surfaced through `data`. **Superseded by the 2026-08-06 row: this approach was measured to fail in both directions and was reverted; it never reached `main`.** |
| 2026-08-03 | Re-read the proactive hook mesh after the Codex staged-host correction; no contract change. | PR #100 exact-SHA release evidence is green; Windows unit remains the sole required red lane. |

| Date | What changed | Why (with referents) |
|---|---|---|
| 2026-08-19 | **Two governed hooks changed later the same day, and BOTH moved TOWARD this document.** | (1) The timeout rule in §Gate requires `timeout <= 5s`; the two decision-gate PreToolUse entries had been at 10s since 2026-08-14 and are now back to 5s, so `hooks.json` is compliant with this ADR again — re-measured ~415ms through the full registered path `hook-shim.mjs decision-gate write`, twelve times the headroom (ADR-067, 2026-08-19). (2) `ground-ruvnet.sh` was emitting literal backslashes into the injected prompt: its MEMORY DIAGNOSIS guidance escaped its backticks inside a QUOTED heredoc (`cat <<'EOF'`), where nothing is substituted, so every memory-diagnosis turn shipped `\\`ruflo memory retrieve ...\\`` verbatim to the model. Advisory stdout content only — exit codes, matchers and failure modes unchanged (`tests/unit/issue-66-memory-detection.test.mjs`). |
| 2026-08-19 | **Two of my own regressions caught by the integration suite, both from conflating states.** | (1) `ingest-repo.test.mjs` required `--out \\.` — the tool's own cwd — which was the READER/WRITER SPLIT: ingest wrote to the checkout while forge-mcp-all reads `storeRoot()`. That split is why three repos ingested cleanly on 2026-08-12, each printed "searchable now", and none could be found. The assertion now checks the RELATIONSHIP (`--out` equals the root retrieval reads) rather than a literal, because a test that pins a hardcode defends the defect — the same correction #139 forced on the learner-scope test. (2) `learn-capture.sh` was made to require an existing `.swarm` to stop it planting one in every repo the user opened; that ALSO broke a legitimate first capture in a project that had explicitly opted in, and `learning-scope-policy` went red. Presence of `.swarm` answers "has Ruflo run here", not "did this project ask for learning". The discriminator is now whether the scope was CONFIGURED rather than defaulted — and it had to move BEFORE the preferences fallback, because `runtime-preferences --learning-scope` RESOLVES the default and returns "project" against an empty config root (measured), so reading it afterwards reported "configured" always and let the mutation straight back in. Both invariants now hold together: 37/38 integration files, 260 passing. |
| 2026-08-19 | **`governs:` narrowed from two wildcards to the eleven files this decision actually decides.** | It listed `plugin/scripts/*.mjs` and `*.sh` — every script in the plugin — so ANY hook edit anywhere made this ADR presumed-stale. It blocked five pushes across three sessions, each demanding a currency row about code this decision does not govern. A list that matches everything carries no information: it cannot distinguish "the proactivity contract drifted" from "somebody edited a refusal policy". The refusal policies belong to ADR-067, which names them explicitly; this ADR keeps the surface that carries PROACTIVE speech. Narrowing REDUCES coverage, which is the real trade — the defence is that ADR-067 now owns what left, so nothing became ungoverned, it became correctly governed. Also in this window: issue #140's fix removed raw-SQLite guidance from `ground-ruvnet.sh`'s per-turn MEMORY DIAGNOSIS prompt, the highest-traffic instruction surface here. |
| 2026-08-19 | **Codex host parity landed, and the Dream Machine now owns this repo's nights.** | The Codex adapter no longer diverges from Claude Code: `codex-hooks.json` wired policies individually and never invoked decision-gate, so identifier-preflight, degradation-watch, spend-guard and adr-currency existed on one host and were unreachable on the other. Also corrected: the Codex learn-flush wrapper budget was 2500ms against a measured 2.8-6.6s runtime, so the wrapper SIGKILLed it and exited 0 silently — Codex lessons plausibly never flushed, invisibly. Separately, ADR-068 adopts ruvnet/dream-machine as the nightly evolution engine; its rotation surfaces are the five places this repo demonstrably broke in the last week (cross-host conformance, brain currency, enforcement integrity, grounding quality, memory durability) rather than the scaffold's generic defaults, and `autoMerge:false` keeps this surface's gates from becoming a formality. Also: managed memory is now verified through `ruflo memory retrieve` rather than raw SQLite (#140), which removes the last instruction in shipped guidance that told an agent to bypass the managed-memory boundary this ADR's hooks enforce. |
| 2026-08-14 | **Both hosts now pass a conformance gate in a project the plugin does not own — 5/5.** | The owner's "ton of hook errors" had five causes, all on this surface. (1) TIMEOUT STRADDLE, the direct one: hooks.json declared 5s while decision-gate self-capped at 4000ms, and 6 of 14 audited runs exceeded 5s — up to 5700ms, a plain `ls -la` at 5109ms. The host kills an over-timeout hook and renders it as a FAILED hook; the gate was never refusing, it was being killed. Manifest now 10s and the relationship is ASSERTED (DEFAULT_BUDGET_MS + MIN_HEADROOM_MS vs the value read out of hooks.json), measured 543ms after. (2) UNRELATED-PROJECT MUTATION: session-snapshot and learn-capture created `.swarm/` in every repo opened. `.swarm` is Ruflo's convention — its PRESENCE is the project's opt-in, so writing into an existing store is participation and conjuring one is trespass (ADR-058 D5). (3) HOST DIVERGENCE: Codex never invoked decision-gate, leaving three policies unreachable; now wired and asserted. AND THE GATE WAS GRADING THE WRONG ARTIFACT — it dispatched through hook-shim, which resolves the spine from $RUVNET_BRAIN_HOME, so it measured the INSTALLED 4.0.52-dev and reported already-fixed defects as live. It now forces the frozen-plugin fallback, the path a fresh install takes. |
| 2026-08-14 | **A both-hosts hook conformance gate now runs every registered hook in a project this plugin does not own.** | The owner's standing instruction after the cross-project hook failures: always check all the hooks before production, for BOTH Codex and Claude Code, every time. So it is a test rather than a promise — `tests/integration/hook-conformance-both-hosts.test.mjs` fires every command in both manifests inside a stranger project and asserts RESTRAINT, not capability: exit 0 or 2, nothing on stderr, nothing created in the working tree, finishing inside the host's own timeout. None of the audit's cross-project findings was catchable before, because every existing test ran the hooks INSIDE this repo, on this machine, on one host — they proved the hooks work where they were written. It failed on its first run, which is the point: 4 hooks still create `.swarm/` in a stranger's tree, and Codex never invokes decision-gate so three policies are unreachable there. Both are now permanently caught rather than rediscovered by the owner. Also in this window: degradation-watch's spawn-ENOENT no longer reads as "your memory store is broken" — on a machine without `ruflo` that refused EVERY `git push`. |
| 2026-08-13 | **Cross-project misbehaviour in two hooks on this surface, fixed; and the coarse `governs:` list predicted in the previous row has now blocked twice in one evening.** | `degradation-watch` was probing `cwd/.swarm/memory.db` machine-wide, creating a `.swarm` directory and writing a probe row into ANY repo the user was standing in (ADR-058 D5: never touch what we do not own) — now a scratch db in tmpdir, which also closes the absent-store hole. `identifier-preflight` treated one configured Codex model as a complete allowlist and would have falsely refused `o3`; it now refuses only a near-miss typo. Both found by an adversarial hook audit rather than by a test, which is the real finding: NOTHING IN CI RUNS THESE HOOKS IN A PROJECT THAT IS NOT THIS ONE, on either host. That gap is being closed with a conformance gate rather than another currency row. |
| 2026-08-13 | **Two more refusal policies now sit on the hook surface this ADR governs: `identifier-preflight` (bash) and `adr-currency` (write).** | Both close SILENT failures rather than adding friction. `identifier-preflight` refuses a command naming a model this machine's CLI does not accept — `codex exec --model gpt-5.6` (correct: `gpt-5.6-sol`) printed a 400 and EXITED 0 into a redirected file, so a 50-minute audit produced nothing and there was no exit code to catch. `adr-currency` moves the ADR check from push-time to edit-time: it refuses writing MORE code governed by a document already stale from the last round, because a gate at the end cannot shape work, only penalise it, and it trains running at the wall. Both fail OPEN on anything they cannot positively determine, which is the constraint an adversarial review imposed after finding a sibling hook turning a missing `sqlite3` into a confident claim that the memory store was corrupt. NOTE FOR A FUTURE PASS, surfaced by this very check: this ADR governs ~70 paths, so essentially any hook change makes it presumed-stale and every such change lands here. That is a signal the `governs:` list is too coarse to be informative, not that the rule is wrong. |
| 2026-08-13 | **The `ship` trigger reached a real push for the first time, and two policies joined the refusal gate.** | `lesson-hooks.sh` carried `PreToolUse-push) TRIGGERS="ship"` and nothing has ever sent that token: hooks.json emits only `unprompted-speech UserPromptSubmit`, and `decision-gate.mjs` maps every PreToolUse to exactly `PreToolUse-bash` or `PreToolUse-write`. So `git push` always arrived as `mutate-machine`, and FIVE ratified ship lessons had never fired once — including `G-remote-ci-gates-shipping` and `G-test-the-artifact-not-the-checkout`, the two that would have spoken before a test shipped that broke windows-unit and red-lit an unrelated dependabot PR. `ship` now rides the bash payload, whose command text this dispatcher already extracts. Proven at the process boundary: `git push` and `npm publish` deliver, `ls`/`git status`/`grep` do not. **OPEN, from an adversarial review:** the match is a glob over raw command text — a proxy, and the exact mistake this session is about. `git -C <abs> push` matches nothing while `grep -n "npm publish" docs/` matches; the repo owns the correct instrument (`hook-input.mjs findInvocations()`, executable position, "never a grep"). Also unfixed: `wired-check`'s Check C still greps this file's case labels, so deleting the dead `PreToolUse-push` branch would make the audit report ship inert while it actually fires. |
| 2026-08-08 | **Re-read after the #125/#126/#127 Console-honesty fixes; the proactive mesh is unchanged.** | Three governed surfaces moved, all for the same reason and none of them a mesh change. `plugin/scripts/capability-registry.mjs` stops reporting quarantined imported-owner lessons as "awaiting your ratification" (they can never be ratified; it now delegates to the store's own `pending()`). `plugin/scripts/update-apply.mjs` treats an ACTIVE spine already at or above the requested version as converged instead of a failed sync — selection stays EXACT so issue #64 does not regress, and a test now asserts that in source. `scripts/onboarding-console.mjs` resolves the project memory store by asking the filesystem rather than hard-coding one filename. Each removes a false statement from a surface; none alters a hook, a threshold, a channel, or what the mesh may say. |
| 2026-08-08 | **Re-read after PR #124 and the #123 convergence fix; the proactive mesh is unchanged.** | Governed files moved for two unrelated reasons: PR #124 hardens the private RVF overlay updater against symlink attack and fixes closed on corrupt inventories, and the #123 fix makes host convergence order versions instead of equating them, so a `-dev` install ahead of the published release is no longer reported as broken. Neither changes a hook, a threshold, a channel, or what the mesh is allowed to say — one is filesystem safety, the other is a comparison operator. The gate's fail-open posture and loop-safety guards are untouched. |
| 2026-08-03 | Re-read the governed hook mesh after the 4.0.8 held-open-input and offline integration-guard repairs. | The four-plane decision law, hook registrations, and fail-open behavior remain unchanged; `plugin/scripts/codex-hook-wrapper.mjs` adds bounded polling and `tests/integration/reader-deadlock-regression.test.mjs` makes the documented unavailable-model path a loud skip. Commits `640ae01` and `1e728b0`. |
| 2026-08-02 | Re-read the governed hook mesh after the 4.0.8 held-open-stdin repair; decision-plane semantics and OFF behavior are unchanged. | ADR-062 and `plugin/scripts/codex-hook-wrapper.mjs` add a bounded idle-input boundary for all packaged Codex lifecycle hooks; `plugin/hooks/codex-hooks.json` routes every registration through it. Focused installed-entrypoint tests cover JSON, EOF, large input, and held-open stdin. |
| 2026-08-02 | Kept SessionStart below its byte budget while restoring the build-only L4 behavioral contract in the prompt hook. The four-plane decision law, Brain-OFF split, consent boundary, and outcome-only learning rule remain unchanged. | `plugin/scripts/session-start-core.mjs` remains compact; `plugin/scripts/ground-ruvnet.sh` now carries one concise build-only contract line instead of depending on prose removed from SessionStart. `scripts/behavioral-l1-l4.mjs` and the SessionStart byte probe are the paired acceptance boundaries. |
| 2026-08-02 | Re-read the final 4.0.7 lesson, SessionStart, hook, and swarm changes. The four-plane decision law, Brain-OFF split, bounded advisory routing, consent boundary, and outcome-only learning rule remain unchanged. | Commits `3668b1b`, `00110e5`, `67b283e`, and `5a638f6` add lesson provenance, private maintainer alerts, completed-slot recycling, and runtime/provider identity through governed hook and SessionStart paths. The new receipts do not promote host completion to artifact correctness, and the advisory dispatch hook still cannot claim a blocking boundary. Exact-SHA and packed-host QE remain release gates. |
| 2026-08-02 | Corrected `route-dispatch` from a claimed blocking wall to a bounded, silent audit. The registration and shim are advisory, and omitted-model calls record `enforcement: advisory-host-timing` while always exiting 0. | Claude Code 2.1.220 registers Agent/Task `PreToolUse` asynchronously and checks the result only after `tool_dispatch_end` (ruvnet-brain #84; Anthropic #83195). An exit-2 result at that point cannot stop an already-completed dispatch. Focused subprocess tests prove the registered hook returns inside its declared timeout and does not consume or alter a foreign hook process. |
| 2026-08-02 | Re-read the governed lesson-delivery surface after the source-bound learning replay correction. The four-plane decision law, Brain-OFF behavior, hook registrations, consent boundary, and outcome-only learning rule are unchanged. Lesson delivery is now tested against the direct command form that the stored correction actually requires, with fixture configuration isolated from the operator's real home. | Commits `613a10e`, `71de57b`, `fddd49f`, and `711ff31` change `plugin/scripts/lesson-store.mjs`, `plugin/scripts/lesson-gate.mjs`, `plugin/scripts/lesson-presentation.mjs`, and `plugin/scripts/lesson-command-scope.mjs`; they add direct-action acceptance, split the lesson gate into bounded modules, honor `RUVNET_CONFIG_ROOT`, and redact host paths before proof hashing. Exact merged candidate `1e51f06` passed the 96/96 focused replay suite, the source-bound portfolio check, all four causal mutants, 2,778 unit tests, and 238 integration/browser tests. This is candidate evidence only: it does not establish published-artifact, Windows/WSL2, independent-writer/verifier, or two-grader >=95 proof. |
| 2026-08-01 | Re-read the governed mesh after bounded hook stdin and truthful MCP readiness changed two transport surfaces. The four-plane decision law, handler modes, OFF behavior, receipts, learning boundary, and single-source hook bodies remain unchanged. | `plugin/scripts/hook-shim.mjs` now captures at most 64 KiB for `route-dispatch`, `ground-before-write`, `design-wall`, `protect-state`, and `unprompted-speech`, then spawns each consumer with finite closed input; the existing 32 KiB quiet-prompt path keeps its classifier. Integration commit `b606900` makes `plugin/scripts/session-start-core.mjs` say `registered`, `ready`, or `degraded` from a process-checked readiness receipt instead of treating registration as grounding proof. OFF-silent handlers still exit before any read, and the OFF SessionStart branch still suppresses advertising. Issue #80's focused hook suite and #78's 138/138 focused tests are not proof that the still-open 20x load/broken-world matrix, packed hosts, or every foreign hook is green. |
| 2026-07-31 | Restored stdout-budget headroom in the native SessionStart authority by shortening only redundant onboarding prose. The Console, routing, and auto-update offers retain the same one-time triggers, choices, commands, and no-repeat behavior. | The old packed candidate exceeded the 4,096-byte contract by 33 bytes on macOS and 22 bytes on Ubuntu. The corrected real packed macOS scenario passed all 76 registered hook firings; focused SessionStart/console tests passed 106/106, the plugin battery passed 60/60, and the registered latency gate passed at 208ms cold, 143ms p95, and 146ms max. |
| 2026-07-31 | SessionStart now executes through one host-neutral native Node authority instead of paying Git Bash startup cost on Windows; the four-plane decision law, OFF split, stdout, stamps, ledgers, and detached-maintenance contract remain unchanged. The obsolete `plugin/scripts/finalize-token-meter.mjs` helper was removed rather than leaving a second, unwired meter implementation: the native authority now owns the same exact-byte user-level ledger directly. | The root-cause trace separated **4709ms of pre-body Git Bash variance** from an **879ms hook body**. `plugin/scripts/session-start-core.mjs` now exports `runSessionStart`; `plugin/scripts/hook-shim.mjs` selects that Node authority on every host; `plugin/scripts/session-start.sh` is only a fail-open compatibility trampoline. Native parity passed **5/5**, including first-run state, alarms/signals, both OFF cases, and no-Bash authority selection; the adjacent focused suite passed **141/141**. The unchanged local registered hard gate measured cold **250ms**, p95 **205ms**, max **220ms**. **Windows packed CI is still pending**, so this row does not claim the exact packed Windows journey is green. |
| 2026-07-31 | First-session Stable-Spine seeding and update detection now run sequentially in one detached worker; the four-plane decision law, hook output, and outcome receipts are unchanged. | Main stranger run `30603476401` measured two cold detachers at 4597ms. PR #71 core job `91073195901` then rejected simply deferring maintenance because ADR-054 requires updates while Brain OFF. Commit `0f68737` adds `plugin/scripts/first-session-worker.mjs`; focused acceptance passed 70/70 and the real registered SessionStart measured cold 249ms, p95 182ms, max 192ms. |
| 2026-07-30 | The Windows detached supervisor now severs stdout and stderr explicitly at PowerShell's native `Start-Process` boundary. The process lifetime, TTL, receipt, and four-plane decision law are unchanged. | PR #68 job `91056188408` showed the packed PowerShell SessionStart body completed but the checker did not receive `close` before its five-second watchdog, consistent with a descendant retaining a capture handle; the job did not instrument exact handle ownership. `plugin/scripts/detach.mjs` now prevents supervisor stream inheritance with distinct files; `tests/unit/hook-battery.test.mjs` pins both redirects, and the unchanged packed Windows stranger gate remains the acceptance authority. |
| 2026-07-30 | Re-read the governed mesh after the default-off SessionStart seed guard and strict cross-platform UX oracle correction. The four-plane decision law, grounding receipts, hook registrations, and outcome-bound learning paths are unchanged. | `plugin/scripts/session-start.sh` skips a Node launch unless `newProjectDefaults` is explicitly true, while `tests/ux/render-probe.mjs` changes only the external acceptance oracle. `npm run qe:ux` passed at candidate `ba53fc9`: cold 334ms, p95 195ms, max 195ms, Fix All 1588ms. |
| 2026-07-29 | Re-read the full governed hook, mesh, retrieval, and experience surface after the 4.0.0 hardening commit. The decision law is unchanged; dual-host updating, worker retirement, and stored Agentic-QE tests strengthen its enforcement and proof. | Commit `e20cdf2`; governed paths include `plugin/scripts/host-update.mjs`, `plugin/scripts/detach.mjs`, `kb/forge-mcp-all.mjs`, `tests/mesh/coexistence.test.mjs`, and `tests/experience/scenarios.json`. The mesh suite, live Ruflo learning replay, and Agentic-QE gates recorded in `docs/qe/AGENTIC-QE-4.0-MASTER-PLAN.md` pass. |
| 2026-07-29 | The `cmd start /b` candidate also retained the cold hook's capture handle, so Windows maintenance supervision now crosses PowerShell's native `Start-Process` boundary with hidden independent processes. Job arguments continue to travel as a base64 JSON environment payload, so user/log paths never enter the PowerShell command. POSIX keeps the existing `setsid` path. | PR #58 run `30424023167`, Windows job `90486434201`, showed the body finished in 0.98s while the watchdog returned at 7.18s. The unchanged cold hard gate remains the acceptance test for governed source `plugin/scripts/detach.mjs`. |
| 2026-07-29 | An unrelated prompt now exits before stack-currency and project-state scans when neither prompt intent nor project state can produce any advisory. The prefilter deliberately over-approximates every downstream gate; Ruflo projects and autonomous mode always retain the established full path. | PR #58 run `30424223276`, Windows PowerShell job `90487025753`, found `ground-ruvnet.sh` exceeding its declared 5s timeout on the literal unrelated `selfcheck probe` while cold seed maintenance was active. Governed source `plugin/scripts/ground-ruvnet.sh`; packed-install stranger acceptance remains unchanged. |
| 2026-07-29 | The registered Node shim now performs the same conservative quiet-prompt classification before starting Git Bash. It bounds and forwards stdin to the unchanged shell body for every relevant or project-state-driven prompt; only a provably silent prompt skips the Windows interpreter startup. | PR #58 run `30424458501`, Windows PowerShell job `90487744537`, proved the shell-level fast path still took 4209ms because Node, Git Bash, and jq had already started. Governed source `plugin/scripts/hook-shim.mjs`; the unchanged packed-install stranger gate remains acceptance. |
| 2026-07-29 | Windows maintenance supervision crossed the native `cmd start /b` candidate boundary; job arguments travelled as a base64 JSON environment payload so user/log paths never entered a shell command. POSIX retained the existing `setsid` path. This candidate did not pass the next exact-SHA Windows run and was superseded by the row above. | `windowsHide` alone did not close the inherited hook capture handle: PR #58 run `30423859369` again showed the body finished in 0.86s while the watchdog returned at 7.18s. Governed source `plugin/scripts/detach.mjs`. |
| 2026-07-29 | The detached maintenance launcher now hides both Windows console processes while retaining independent process groups, ignored/log-file stdio, TTLs, and receipts. | PR #58 run `30423673957` traced `plugin/scripts/session-start.sh` finishing in about 0.91s while the external watchdog did not receive process closure until 7.16s; governed source `plugin/scripts/detach.mjs`. |
| 2026-07-29 | Added opt-in stage tracing around the Stable Spine seed, heartbeat dispatch, and token-meter finalizer. It emits only when `RUVNET_SESSION_TRACE=1`, uses Bash builtins, and does not alter the four-plane decision law or production output. | PR #58 Windows job `90484507774` proved the cold first fire still exceeded five seconds after state isolation; source `plugin/scripts/session-start.sh`. |
| 2026-07-29 | Re-read the governed mesh at PR #57’s exact head. Cross-platform hook resolution now handles compact manifests and native Windows backslash script paths without adding a startup subprocess; D4’s two-lesson treated/control portfolio remains current by its load-bearing-path rule. A new hard-gate correction isolates both Windows home authorities and refuses to hide a timed-out cold SessionStart as an untimed warm-up. | Commits `4be2530` and `989e19a`; GitHub runs `30422382956`, `30422382965`, `30422382970`, and `30422383092`; source paths `plugin/scripts/session-start.sh`, `scripts/qe/session-start-gate.mjs`, and `tests/unit/session-start-gate.test.mjs`. |
| 2026-07-28 | Re-read the governed mesh after the recovery candidate changed cross-platform signal mutants and scenario-to-workflow proof. The changes strengthen execution evidence without changing the four-plane decision law; the D4 two-win portfolio remains explicitly UNKNOWN after its independent control reproduced the proposed command form. | Commits `fa55f24`, `d065f49`, `8137f17`, `cfa10a9`, and `ea8faaa`; the focused learning harness passes 57/57, fixture-daemon census is empty, and the release vector reports D1-D3/D5-D8 PASS with D4 UNKNOWN rather than promoting an inconclusive replay. |
| 2026-07-28 | Recovery reconciled the mesh with the structured CLI boundary, executable D3 signal proof, outcome-only routing receipts, and exact-evidence retrieval. `impl:` is now `wired`; the machine-local `~/.claude/settings.json` census was removed from `governs:` because it is historical environment evidence, not a source artifact this ADR can currency-check. | Commits `e089074` and `4ad464e` move interface authorization into `plugin/mcp/managed-cli-interface.mjs` and make `plugin/scripts/verify-interface.sh` permanently advisory. Commit `2984783` makes `scripts/release-vector.mjs` run `tests/unit/signal-lifecycle.test.mjs` plus `tests/mutation/signal-watch-mutation.test.mjs`. Commit `27cca88` adds `plugin/scripts/routing-outcome-capture.mjs` with `verified:false`. Commit `859a16d` updates `kb/forge-ask-all.mjs`, `kb/forge-mcp-all.mjs`, and `kb/forge-evidence.mjs` so exact rescued evidence produces receipts. Commit `63e5e67` requires confirmed rather than assumed router consent. These are source/path referents, not an external score; published-artifact, WSL2, D4 win-twice, and two-grader proof remain open in ADR-058. |
| 2026-07-28 | Successful `search_ruvnet` events now stamp grounding through the shipped shim on both Claude and Codex; linked worktrees recognize the primary worktree's AgentDB; the obsolete user-level duplicate stamp was removed. | The release check for SHA `879b928` passed only on the maintainer HOME because `grounding-stamp.sh` was globally wired but absent from the shipped registries. `tests/unit/hook-shim.test.mjs` and `worktree-memory-detection.test.mjs` now prove the portable boundaries, and the merged hook lint proves the stamp is registered once. |
| 2026-07-28 | **The lifecycle plane now has a Codex host adapter instead of feeding Claude contracts directly to Codex.** | Commit `c466c2a`, issue #52. Live Codex 0.145.0 first rejected the shared hook file's `_note`, proving zero Brain handlers loaded. The dedicated Codex registration now routes every event through `~/.cache/ruvnet-brain/codex-hook.mjs`, which resolves the active immutable generation on every firing and invokes `plugin/scripts/codex-hook-adapter.mjs`; the shared hook bodies remain the one implementation. SessionStart returned valid context in 0.527s. A real Stop ledger replay returned Codex `decision:"block"` plus the continuation reason in 1.172s. This changes host transport, not §1's decision law or the four-plane topology. Focused packaging/adapter/upgrade tests pass 52/52. |
| 2026-07-28 | Added an advisory `PostToolUse` observer for explicitly model-routed `Task` and `Agent` dispatches. It records a privacy-preserving `dispatch-observation-v1` row (`model`, terminal host status, success boolean, prompt hash, `verified:false`) and never emits MetaHarness `{embedding,scores}` training data. The PreToolUse declaration now carries `toolUseId`/`sessionId`, so the observer joins the terminal event to the exact dispatch and records whether its model matches. Sanitized fixtures from the live Claude hook-log envelope lock both parser and join. | The router previously accumulated decisions and synthetic k-NN rows but almost no real dispatch outcomes. Host completion is useful operational evidence, but it is not proof that the artifact was correct; separating a linked observation from later verified adjudication prevents the learning loop from training on a false quality label. |
| 2026-07-28 | **F3's shipped matcher completed:** plugin `route-dispatch` changed from unanchored `Task` to `^(Task\|Agent)$`; the temporary matcher-allowlist exception was removed; a merged-registry regression now proves Task and Agent are covered while TaskStop is not. The routing-outcome summary was also corrected to distinguish observed `{model,success}` rows from MetaHarness `{embedding,scores}` training rows. | GPT-5.6 re-read found the ADR promised the anchored dual-tool matcher while the shipped registry still declared only `Task`. The same audit found 17 valid k-NN training rows were being counted as `undefined`-model failures by the legacy summary, making a learning store look corrupt when it was heterogeneous by design. |
| 2026-07-28 | **F3 closed on the live merged mesh.** Removed the redundant user-layer route-dispatch registration from both Claude and Codex registries; retained the shipped plugin registration; changed the F3 machine assertion from `it.fails` to a positive regression test. Also anchored the four user-owned tool matchers in each registry so `NotebookEdit`/substring matches cannot fire accidentally. | The live registry lint turned red after the duplicate was removed because the old expected-failure assertion correctly detected that Appendix B had become stale. The repaired test now proves one blocking dispatch wall. Matcher anchoring removes four user-owned F3/F4 findings per registry without editing third-party plugin files. |
| 2026-07-27 | `governs:` changed: `plugin/scripts/` → `plugin/scripts/*.mjs` + `plugin/scripts/*.sh`; `tests/experience/` → `tests/experience/*.json` + `tests/experience/*.mjs` | `doc-currency.mjs` flagged both as `governs-directory` (a directory's tree object mass-expires on any file changing anywhere under it). Both globs expand via `git ls-files` to the real tracked files in each directory today, preserving this ADR's actual governance scope (effectively the whole scripts directory plus the experience-QA fixtures) in a form the tool can diff per-blob |
| 2026-07-27 | **DIVERGED, found and documented — §3.9 added.** `kb/card-lane.mjs`, wired as a first responder in `kb/forge-mcp-all.mjs` (`2f9726d`, after this ADR's last commit `b73176a`), returns a cited answer WITHOUT calling `evidence.recordAnswer()` — no GroundingReceipt is emitted for a card-lane hit, reopening the gap §3.1 was written to close, for the same class of question (capability/package existence) the founding esm.sh incident was about. Not fixed here — this pass records what the code does | Re-verification found this by reading `kb/forge-mcp-all.mjs`'s diff at `2f9726d` line-by-line against §3.1's "emits ... on the success path" claim: the card-lane branch returns before `evidence.recordAnswer()` is ever reached, and `kb/card-lane.mjs` has no evidence code of its own (grepped) |
| 2026-07-27 | Appendix A flagged stale (not re-measured) — `signal-watch` is a 16th plugin-layer hook (`1978088`) added after the census was written; the 15/42 counts are undercounts | Same re-verification pass; a full appendix re-audit is separate work, so the discrepancy is recorded rather than silently left to read as current |
| 2026-07-27 | Re-checked `kb/forge-evidence.mjs` (no commits since this ADR's last commit) and `plugin/hooks/hooks.json`'s other changes (D8 grounding-unproven surfacer, `987590a`/`a285fcd`) — additive, unrelated to §3's receipt contract | Completes the presumed-stale re-read across all 3 non-glob governed paths |
| 2026-07-28 | **Appendix B's five machine-local findings moved from permanent RED to `it.fails` in `tests/unit/hook-registry-lint.test.mjs`.** An independent grading scored D7 78/100 with this deduction: *"Red-is-normal. 6 failing tests in the committed unit suite on the certifying machine, 5 of them permanently expected red and not marked `test.fails`/skipped-with-reason — so a genuinely new red arrives pre-camouflaged."* It is right, and it is this ADR's own §4 ceremony rule turned back on the ADR: a red that can never go green stops carrying information. F3, F18, F3/F4, F14 and F19 now assert exactly what they asserted before, byte for byte, under `it.fails` — polarity verified live on vitest 4.1.10 both ways before being relied on (`body throws → "expected fail"`, `body passes → "Error: Expect test to fail"`). That is the polarity this situation wants: while the documented condition holds the suite is green and quiet, and the moment the OWNER acts the test goes RED and says appendix B no longer describes this machine. The diagnostic was NOT lost to the swallowed throw — each case records its findings and owner action before asserting, and the block prints the full report to stderr on every run (measured: vitest's default reporter drops `console.log` on a passing file, so `console.log` would have been a silent no-op). The block is now skipped **with a stated reason** wherever the mesh carries no user-layer or third-party registrations, so a contributor no longer inherits five findings about somebody else's laptop; the skip predicate keys on the machine's SHAPE, never on whether the findings hold, because a skip keyed to the findings could never go red. The **sixth** red — the code-copy mirror count — is a TRUE POSITIVE and was deliberately NOT moved: it became directional instead. A mirror BEHIND the repo is the normal, self-clearing state of any checkout holding an unpublished registration, so it is reported to stderr and does not fail; a mirror AHEAD is a genuine local defect (publishing from that tree would regress the shipped registry) and stays a hard red. Both guards proven by mutant: an `it.fails` body made to pass fails with `Error: Expect test to fail`; a simulated AHEAD mirror fails with the AHEAD message | Suite counts on this machine, measured before and after with `npx vitest run tests/unit`: **before `6 failed / 2213 passed / 3 expected fail (2395)` → after `2 failed / 2215 passed / 8 expected fail (2398)`.** All six hook-registry reds are gone; the five moved to `expected fail` (3→8) and the sixth passes as a directional check. The two remaining failures are a DIFFERENT file — `tests/unit/release-vector.test.mjs`, both `Test timed out in 20000ms`, zero assertion failures — and are **pre-existing and unrelated**, proven by A/B: with the new lifecycle test file removed the same two still fail (`2 failed / 2212 passed`), and the file passes 15/15 in 13.1s when run alone. Measured cause: `node scripts/release-vector.mjs` takes **9.55s** standalone, and that test spawns it inside vitest's 20s budget while the rest of the suite competes for CPU — the same spawn-latency class `vitest.config.mjs` already documents twice, now on a third file. Recorded, not fixed here: it is outside this row's change and a timeout raise should be made against a measurement of that gate's real cost, not at the end of an unrelated pass. No assertion was weakened and no test was deleted — the only behaviour change in the file is where the diagnostic is printed and which colour "documented, not ours to fix" is rendered in. `tests/unit/hook-registry-lint.test.mjs` is not itself a `governs:` path here, but it is the artifact of this ADR's build item 1 and the enforcement surface for appendix B, so the change is recorded here rather than left to be rediscovered from a diff |
| 2026-07-27 | `governs:` changed again: `tests/mesh/` → `tests/mesh/*.mjs`. Appendix B gained the "Post-authoring status" F20/F11 note (fixed, out of the predicted sequence) | Between this re-read's earlier passes and this one, `tests/mesh/coexistence.test.mjs` was committed (`314be33`, ADR-058 D5) — `tests/mesh` flipped from untracked-on-disk to a real git tree, so the directory-glob fix applied to `tests/experience/` and `plugin/scripts/` earlier needed to be applied here too. Re-walked the full broadened `plugin/scripts/*` commit range (`3aa228b`, `61f9f9d`, `95cf72e`, `ecb317c`) and found `95cf72e` ("D9 hook-hardening pass") measurably fixes F20 and F11, both previously "recorded, not fixed" in this document's own build order — recorded here rather than left silently stale |
| 2026-08-27 | Dream Cycle 2026-08-27, DEEP=enforcement-integrity. `plugin/scripts/lesson-hooks.sh`'s `ship`-trigger dispatch (line ~209) required a literal single space between `npm`/`yarn`/`pnpm`/`gh` and their verb, so a tab, doubled space, or wrapped newline in the real Bash command text (plausible from templated/agent-generated commands) was silently NOT recognized as shipping — while `plugin/scripts/degradation-watch.mjs`'s independent `DEPENDENT_COMMANDS` definition of the same event (already `\s+`-tolerant) correctly caught it, so the memory-durability safety refusal fired but the ship lesson dispatch did not, for the exact same command. Widened the bash-side pattern to `[[:space:]]+` and, in the first cut, normalized embedded newlines/tabs to spaces via `tr` **after** `sed`'s quote-stripping. **An independent adversarial critic pass caught that first cut reopening the same defect class in a new shape**, live-reproduced through the real dispatcher: `sed` (no `-z`) is line-oriented, so a double-quoted string that legitimately SPANS a real newline (a multi-line commit message) was never stripped — its open/close quotes landed on different sed-internal "lines" — and running `tr` afterward then collapsed that leftover embedded newline into a space, joining words like "npm"/"publish" that were meant to stay inside the quotes into an unquoted, matching phrase. Fixed by reordering: `tr` now runs BEFORE `sed`, so the whole command becomes one logical line first and the existing quote-stripping regexes span it correctly, same as they already did for single-line quotes. | `tests/unit/lesson-gate.test.mjs`'s existing `describe('the two ship definitions agree', ...)` — the parity test this repo's own comments say exists specifically to prevent this drift — passed on unmodified `main` with 7 cases, none carrying irregular whitespace. Extended with 4 whitespace-variant cases (reverting only the `lesson-hooks.sh` pattern reproduces `AssertionError: lesson-hooks.sh: npm  publish: expected false to be true`) plus 1 TEETH case for the critic-caught regression (`git commit -m "release notes\nnpm\npublish is unaffected by this change"` must stay `false`); all 61/61 tests in the file pass on the corrected candidate. Regression suite (`test:unit` 3403/3592 pass, `test:integration` 240/313 pass) byte-identical to the pre-existing baseline both before and after the reorder. PR: dream/2026-08-27-enforcement-integrity. |
