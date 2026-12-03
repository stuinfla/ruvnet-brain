---
id: ADR-054
title: Brain on/off and per-part scope — a user-controlled brain that can never silently lie about being off
status: Accepted
date: 2026-07-26
updated: 2026-12-02
reviewed_digest: ce716fc8c1a2
version: 1.1.7
impl: built
verified: 2026-07-31
verified_digest: 7e4e5c249715
authors: [Stuart Kerr, Claude Code]
tags: [settings, console, scope, retrieval, hooks, honesty]
supersedes: []
relates: [ADR-052, ADR-053, ADR-023]
governs:
  - scripts/user-settings.mjs
  - kb/forge-ask-all.mjs
  - plugin/mcp/server.mjs
  - plugin/scripts/hook-shim.mjs
  - plugin/scripts/session-start-core.mjs
  - scripts/onboarding-console.mjs
  - kb/brain-profile.mjs
  - kb/forge-update.mjs
  - bin/install.mjs
created_at: 2026-07-26T20:19:14-04:00
created_at_source: derived-from-git
updated_at: 2026-08-21T08:10:43-04:00
updated_at_source: authored-current
---

# ADR-054: Brain on/off and per-part scope

**Status**: Accepted (reconciled 2026-11-29; master switch, storage profiles, and fail-closed v5.5 local/enterprise/hosted precedence)
**Date**: 2026-07-26
**Related**: ADR-052 (proactivity-you-control), ADR-053 (experience QA), ADR-023 (stable spine)

> **Reviewed 2026-09-04 (4.3.9 candidate).** `forge-ask-all` now treats the explicit query-local
> grammar `in [the] <deployed repo> project|repo|repository` as a hard constraint over every
> matching deployed repository. Generic short nouns remain non-scoping. This named-repository
> query constraint is distinct from the persistent per-family scope rejected in section 1; it does
> not change the master-switch or profile decision. Exact sealed replay passed 19/19; public-host
> verification is still pending.

> **Current verification status (2026-08-01): expired.** The stored digest below predates the
> candidate's Console runtime-identity, MCP readiness, installed What's New, and hook-stdin
> transport changes. Source review found no decision reversal, but the full eight-gate multi-host
> verification was not rerun in this document-currency lane. The historical `verified` fields are
> retained as the last proved checkpoint; they are not a current-candidate verdict.

> **Implemented 2026-07-26, v3.9.84-dev.** v1 = ON/OFF only; per-family scope stays measure-first per
> §1 and NO scope plumbing was built. All 8 gate tests live in `tests/unit/brain-off.test.mjs` (54
> assertions, green); gates 1 and 3 were written and RUN RED first and their verbatim failing output
> is recorded in that file's header. Surfaces: `scripts/brain-state.mjs` (the sentinel),
> `scripts/user-settings.mjs` (`brainEnabled` mirror), `plugin/scripts/hook-shim.mjs` (per-entry
> `offBehavior`), `session-start-core.mjs` (internal split; `session-start.sh` is only a compatibility
> launcher), `ground-before-write.sh`, `grounding-stamp.sh`
> (stamp-on-result), `plugin/scripts/protect-brain-state.sh` + `hooks.json` (the consent guard —
> a SHELL change, requiresRestart, flagged), `kb/forge-mcp-all.mjs` (disabled soft answer),
> `bin/install.mjs` (uninstall removes the sentinel), and the console's own on/off section.
> One finding the build added to the design: `fs.existsSync` / `[ -f ]` return FALSE rather than
> throwing on an unreadable state directory, so the first draft of the sentinel reader reproduced the
> very fail-open polarity §2 chose the sentinel to dissolve. Gate 5 caught it. All five readers now
> treat only genuine absence (ENOENT/ENOTDIR, or a readable dir with no file) as ON.


> **Reviewed 2026-08-04 (4.0.9).** Governed code moved: `bin/install.mjs` now exits non-zero when `--update` lands nothing (issue #106), `kb/forge-update.mjs` releases its rollback on the no-op path and keeps it on the damaged path (#108), and `scripts/health-repair.mjs` no longer reports a hollow "fed 0" (#104). Checked against this decision: these changes implement its honesty requirement — no clause here is contradicted or superseded.


> **Reviewed 2026-08-04 (4.0.9).** Governed code moved: `bin/install.mjs` and `scripts/onboarding-console.mjs` for the console runtime generation identity (#76/#79), plus `kb/forge-update.mjs` for the no-op update verdict (#106/#108). Checked against this decision: on/off semantics and scope resolution are untouched; both changes concern whether a runtime or a bundle is CURRENT, not whether the brain is enabled or what scope it answers in.

> **Reviewed 2026-08-06 (ADR-063).** Governed code moved for ADR-063 / issue #103: plugin/scripts/hijack-ruvnet.sh can now REFUSE a direct invocation against a Ruflo-managed store, hook-shim.mjs declares it mode:'blocking' and codex-hook-wrapper.mjs adds it to blockingHooks, and runtime-preferences.mjs reads the new managedMemoryBoundary setting. Checked against this decision: the shipped default is `advise`, which reaches none of the enforcement path, so behaviour is byte-identical for anyone who changes nothing; the hook's fail-open posture and its speech channel are unchanged. This raises the CEILING of what the hook may do, not what it does. No clause contradicted.

## Context

A user feature request (2026-07-26, relayed by the owner): (1) turn RuvNet-Brain on and off;
(2) turn parts of it on and off — their use case is a RuVector-only brain, with the bet that a
scoped brain answers RuVector questions better. The precedent is rUv's own cognitum-learn: one
`.rvf` per topic, queried per-topic. Our corpus is ALREADY one store per repo, discovered by
readdir at query time (`kb/forge-ask-all.mjs`), so scope is a query-time filter, not a rebuild.

The owner's build mandate: review every angle; **nothing bad may happen because something can be
turned off**. That inverts the usual feature framing — the design's primary artifact is the risks
register below, and the duel's brief is to attack it.

## Decision (v2 — the duel's converged design; v1 draft superseded in place)

### 1. v1 ships ON/OFF ONLY. Per-family scope is measure-first, build-second.

Both reviewers independently: scope-as-store-filter cannot keep the honesty invariant (the
`concepts` meta-store holds every repo's primers; `searchAll()` bypasses discovery when callers
pass repos; scope is provenance-based while the user's expectation is subject-based — a RuVector
question's best evidence may live in a ruflo ADR or a meeting transcript). So: the requester's
RuVector-only bet is MEASURED FIRST with the mechanism that already exists (`KB_REPOS` /
`searchAll({repos})` + the eval harness), scoring completeness, recall, abstention and cross-repo
slices — not just on-domain precision (which can improve while answers get worse). Only a real
positive result triggers the scope build, and then as RERANK BIAS with labeled out-of-scope
results (search everything, prefer in-scope, mark the rest), path-level for `concepts`,
multi-family membership allowed. No aggregate "+N%" marketing number in the console — slices or
nothing.

### 2. OFF's enforcement artifact is a SENTINEL FILE, not settings JSON

`~/.config/ruvnet-brain/brain-off` (reason + timestamp inside; created/removed atomically by the
console). Present = off, absent = on — no third state. Readable by `[ -f ]` from bash-3.2 gates,
`fs.existsSync` from any node vintage, any code age. This dissolves the duel's worst findings:
older `validate()` deleting unknown settings keys and silently re-enabling (skew), corrupt/EACCES
settings failing open, and bash gates that cannot parse JSON. `settings.json` keeps a mirror key
as the UI record; the sentinel is the switch; when they disagree the sentinel wins and the console
shows the disagreement.

### 3. OFF is a CONTRACT PER PLANE, never one early-exit

A single boolean kill-switch either lies about "off" or removes protections unrelated to the
brain. These rules describe Brain OFF while development maintenance is inactive. A valid repository
maintenance suspension separately stops shared hook bodies before their per-plane OFF rules,
including protection, update, capture, and continuation. It does not change the sentinel or authorize
publication; explicit QA and publication retain their own gates. See
`docs/DEVELOPMENT-MAINTENANCE.md`. The contract, per plane:
- **Retrieval**: `search_ruvnet` soft-answers "disabled by the user's setting — tell the USER to
  use /rvbc" (never instructions the model could follow to re-enable it; agent-initiated flips
  are a consent violation, and a PreToolUse guard blocks agent writes to the sentinel/settings
  paths). The soft result must carry machine-readable `disabled:true` so telemetry never counts
  it as success or outage.
- **Hooks — per-entry `offBehavior` in the shim's table** (silence / run / partial): advertising,
  grounding, and the advisory legacy `verify-interface` notice go silent; the NON-brain safety
  non-retrieval protections (route-dispatch cost audit and design-wall) STAY ON — they guard money and honesty, not
  retrieval. Issue #48 moved interface enforcement to structured MCP arguments.
- **session-start splits internally**: auto-updater heartbeat, GONG health alarm and SLA banner
  keep running (an off machine must still receive fixes — otherwise the fix for an off-state bug
  can never arrive); ALL advertising dies; exactly ONE dim state line remains: "brain OFF by your
  setting (since <date>)" — legibility, not advertising, resolving the silence-vs-legibility
  contradiction both reviewers flagged.
- **Brain-DEPENDENT gates disarm via the sentinel**: `ground-before-write.sh` (wired in the
  USER's settings.json, outside the shim — both reviewers caught that the drafted chokepoint
  never reached it) checks `[ -f brain-off ]` first and degrades to a one-line advisory.
- **Stamps**: `grounding-stamp.sh` stamps ONLY on a successful grounded result (today it stamps
  from the QUERY, so a refusal minted a valid 24h stamp and the gate silently stopped meaning
  anything — the duel's stamp-from-refusal find, fixed as part of this ADR).
- **Maintenance is its own visible toggle**: default keeps the nightly running while off (quiet),
  disclosed in the console ("off — still auto-updating; click to pause updates too"), honoring
  both reviewers' halves of the one genuine disagreement.
- **Health**: the GONG and doctor consult the sentinel — absent-KB-while-off is
  "disabled by choice", never "THE BRAIN IS DOWN".

### 4. State is SNAPSHOTTED per operation and legible everywhere

Every search/hook invocation resolves {sentinel, settings generation} once and carries it through
(no mixed-state receipts mid-flip). The MCP parent is boot-frozen and will not re-read state
mid-session for its cached tool description — accepted residual, disclosed in the console
("Codex sees the change at its next restart"). Doctor, console, session-start line, and the
`scope-changed`/`off-changed` ledger (host, resolved settings path, generation, old/new state)
make OFF diagnosable by support in one read.

### 5. Defaults and lifecycle

Default ON, all scope — zero change for existing users. Uninstall REMOVES the sentinel (a
reinstall must never boot silently dead — the duel's inherited-invisible-OFF find). `--update`
and the nightly never touch the sentinel.

### 6. Storage profile: Complete Brain or RuVector Only

The 2026-07-28 profile selector is a disk-footprint control, not the hard query-scope mechanism
rejected in §1 and not a claim that hiding cross-repository evidence improves answer quality.
`kb/brain-profile.mjs` derives the real state from installed RVF families. **Complete Brain** keeps
every public per-repository RVF in the signed release. **RuVector Only** keeps the shared reader plus
the RuVector RVF family. Removal of other public families requires ownership in `SOURCE.json` and
exclusion from `PRIVATE-STORES.json`. Discovery and filename prefixes are not deletion authority.
Removal is limited to recognized regular artifacts; private and unknown artifacts, capability cards,
and ledger entries remain. Complete restoration requires public ownership in both source and
destination and preserves destination private and unknown metadata. Invalid ownership metadata or
affected symlink/directory artifacts fail before profile mutation.

The console changes the files first and saves the preference second; if the mirror write fails, it
reports the half-failure and the on-disk RVFs remain authoritative. Complete restore copies from the
full release bundle. Fresh installs and `forge-update.mjs` reapply the durable selection after
verified extraction. The rollback reclaimer may ignore stores intentionally removed by the selected
public profile, but it still keeps any backup containing an unknown private/local RVF, except after an explicit `--clean --archive`: then a backup whose every regular-file byte survives in live or in `kb.archive/` is released, and the private bytes remain in `kb.archive/` (4.7.21, #335).

## Risks register — superseded by the duel record

The v1 register (R1-R10) stands as history; the duel produced 27 (Fable) + 42 (GPT-5.6) findings
that reshaped the design above. The load-bearing changes: sentinel over settings (skew/corruption
fail-open), per-plane contract over kill-switch, stamp-on-result over stamp-on-query, measure-first
over scope plumbing, safety walls exempt from off.

## The 8 tests that gate the build (merged, ranked; each must fail on broken code)

1. Skew round-trip: previous release's `saveSettings` cannot flip OFF back on (sentinel survives).
2. Real-wiring gate disarm: brain off ⇒ a rUv-domain Write through the USER-wired
   ground-before-write does not block; verify-interface is silent; route-dispatch emits its advisory
   cost audit and design-wall retains its blocking behavior, with development maintenance inactive.
3. Stamp-from-refusal: a disabled/out-of-scope soft-answer mints NO grounding stamp.
4. session-start split: off ⇒ zero advertising bytes, one state line; updater + GONG demonstrably still run.
5. Fail-polarity matrix: corrupt/absent/EACCES/future settings never silently re-enable; sentinel decides.
6. Mid-session flip: next hook fire silent AND next tools/call soft-answers, both directions, no restart.
7. Multi-host: flip in Claude Code console; Codex + second window get coherent, disclosed state.
8. Uninstall/reinstall: sentinel removed; first session after reinstall is alive and says so.

## Adversarial duel record (2026-07-26)

Fable 5 (fresh context, code-grounded, 27 findings) × GPT-5.6-Sol (codex exec read-only, 42
findings), identical negative-ramifications briefs per the owner's mandate. CONVERGED,
independently: (1) one-boolean master-off lies or over-kills — per-plane contract; (2) versioned
settings JSON cannot enforce OFF (older validate() deletes unknown keys → silent re-enable;
corrupt/EACCES/fromFuture all fail toward ON — wrong polarity for consent) → sentinel file;
(3) grounding stamps mint from the QUERY, so refusals opened the write-gate — stamp on result;
(4) the drafted chokepoints were structurally false (ground-before-write outside the shim; Stop
hook direct; searchAll bypasses discovery; MCP parent frozen); (5) do not build scope as a store
filter — measure first; subject-vs-provenance mismatch, the unscopable concepts store, vendored
copies becoming canonical, and calibration shift make naive scoping degrade answers in ways an
on-domain precision eval cannot see; (6) off must not suppress the updater/alarms (Fable) yet
background work while "off" must be disclosed and pausable (GPT) — resolved as a separate visible
maintenance toggle. Notable singles — Fable: agent can flip the switch back on (guard the path;
never tell the model the re-enable mechanism); uninstall preserving settings boots a silently dead
reinstall. GPT-5.6: cross-session authority leakage and per-operation state snapshots;
RUVNET_SETTINGS_FILE env splits; telemetry must never count disabled soft-answers as success or
failure. v1 draft's Decision + risks register superseded above; Context stands.

## Recovery source review — 2026-09-07

Update applies the selected profile to a staged candidate after restoring the private overlay, then
validates before and after activation. Fresh-install activation separately rejects declared private
overlays and preserves the prior generation as unclassified data instead of deleting it. This
source review does not renew the expired verification or prove the native-host acceptance criteria.

## Currency log
| 2026-12-02 | Review `ce716fc8c1a2`: decision unchanged — Brain ON/OFF sentinel authority, fail-closed policy precedence, and scope semantics remain intact on `feat/fable52-console-redesign` (no ON/OFF or sentinel paths modified in the Console redesign). | Reviewed `scripts/onboarding-console.mjs`, `scripts/user-settings.mjs`, `kb/forge-ask-all.mjs`, `plugin/mcp/server.mjs`, `plugin/scripts/hook-shim.mjs`, `plugin/scripts/session-start-core.mjs`, `kb/brain-profile.mjs`, `kb/forge-update.mjs`, and `bin/install.mjs`. |
| 2026-11-29 | Review `92359c58f379` (v5.5 reconciliation): decision unchanged — `plugin/mcp/server.mjs` still evaluates `brainOffState()` first in `resolveRoutingDecision()` precedence ahead of enterprise policy, private-store fencing, and Hosted Read-Only MCP (`ADR-108`), returning a zero-egress soft answer when off. `plugin/scripts/hook-shim.mjs` integrates atomic 3-strike `hook-circuit.mjs` protection while keeping `offBehavior: 'silence'` ahead of circuit/dial gating; `bin/install.mjs`, `kb/forge-ask-all.mjs`, `kb/forge-update.mjs`, `plugin/scripts/session-start-core.mjs`, and `scripts/onboarding-console.mjs` preserve ON/OFF sentinel and profile controls; fixed invalid `impl: verification-expired` metadata to `impl: built` while retaining historical `verified:` fields. | Reviewed `git diff 69ba653b..HEAD` across `plugin/mcp/server.mjs`, `plugin/scripts/hook-shim.mjs`, `plugin/scripts/session-start-core.mjs`, `kb/forge-ask-all.mjs`, `kb/forge-update.mjs`, `scripts/onboarding-console.mjs`, and `bin/install.mjs` alongside `docs/adr/0108-hosted-readonly-mcp-and-hetzner-infra.md`. |
| 2026-10-26 | Review `9bf8cf55a53a` (fix/learning-replay-daily): decision unchanged. `plugin/scripts/hook-shim.mjs` no longer exits `unprompted-speech` whole in quiet mode; it runs only the lesson/alarm producers (`RUVNET_UNPROMPTED_CHANNELS`). The Brain-OFF `silence` exit still runs first, so an OFF brain says nothing. | Reviewed the `plugin/scripts/hook-shim.mjs` and `plugin/scripts/unprompted-runtime.mjs` diff; `tests/unit/continuation-gate-quiet-default.test.mjs`; `npm run learning:replay:wire` (brain-off control silent). |
| 2026-10-25 | Review `d8c2d50bf07b` (4.7.21): on/off and per-part scope handling unchanged; one retention sentence now has an exception the owner should ratify. `kb/forge-update.mjs` (#335, review A): after an explicit `npx ruvnet-brain --clean --archive`, `reclaimBackups` releases a backup whose every regular-file byte survives at the same path in live or in a `kb.archive/` tree, before and regardless of the store-inventory checks. So the sentence that the rollback reclaimer still keeps any backup containing an unknown private/local RVF no longer holds literally once such an archive exists; the private bytes stay in `kb.archive/`, which is never removed automatically, so nothing private is lost. `kb/forge-ask-all.mjs` `corpusAgeFor` reads the recorded `builtUtc` before file mtime (Dream #359). `scripts/onboarding-console.mjs`: plugin-aware session-hook probe and quiet-learner progress check. `bin/install.mjs`: #492, #301, #335, #420 item 4, #400 (the summary now states that the allowlisted lifecycle hooks run). `plugin/scripts/session-start-core.mjs`: entry-point sweep only. | Reviewed diffs 320b778b..63ca7c0d for `kb/forge-update.mjs`, `kb/forge-ask-all.mjs`, `scripts/onboarding-console.mjs`, `bin/install.mjs` and `plugin/scripts/session-start-core.mjs`; CONTRIBUTING.md 1.5.1 documents the archive rule. |
| 2026-10-25 | Review `324748827666` (4.7.20): decision unchanged. `plugin/scripts/session-start-core.mjs` only adds `[RuvNet Brain — NTFY:` to the status allow-list for a maintainer-only, counts-only alert line; on/off and scope handling are untouched. | Reviewed the `plugin/scripts/session-start-core.mjs` diff 5b1f5c59..HEAD (one line). |
| 2026-10-24 | Review `ebcaf007ff14` (4.7.18): decision unchanged. `bin/install.mjs` moved | The 4.7.18 changes to it are Codex snapshot retry/repair during wiring, a recorded reason on every failed host sync, and an early refusal for a stale source checkout running `--update`. The on/off switch and scope handling are untouched. Source: `bin/install.mjs`. |
| 2026-10-01 | Currency review (4.5, keyword lane off by default): decision unchanged. `kb/keyword-lane.mjs` gains `keywordLaneEnabled()`, and `kb/forge-ask-all.mjs` adds keyword candidates only when RUVNET_BRAIN_KEYWORD_LANE=1. Brain on/off and per-part scope handling are untouched. reviewed_digest 75556bed3285. | Reviewed `kb/forge-ask-all.mjs` and `kb/keyword-lane.mjs` against `evals/runs/2026-10-01-retrieval-4.5/e2-mitigation/cost-sim.jsonl`. |
| 2026-10-01 | Currency review (4.5 merge of 4.4.1): decision unchanged. The governed files changed only by merging the 4.4.1 release and by retrieval-only edits to `kb/forge-ask-all.mjs`: the keyword lane, the quoted-claim merge, the flag-gated learned judge, and dropping store names from identifier widening. Brain on/off and per-part scope handling are untouched. reviewed_digest 7af69131d535. | Reviewed `kb/forge-ask-all.mjs` and `bin/install.mjs` against `evals/runs/2026-10-01-retrieval-4.5/e2e3-f725e0e7/recall.json`. |
| 2026-10-01 | Currency review (4.5): decision unchanged. `kb/forge-ask-all.mjs` changed only inside retrieval: the keyword lane, the quoted-claim merge and a flag-gated learned judge. Brain on/off and per-part scope handling are untouched. reviewed_digest 9303ba1e555f. | Reviewed `kb/forge-ask-all.mjs` against `evals/runs/2026-10-01-retrieval-4.5/e2e3-f725e0e7/recall.json`. |
| 2026-10-01 | Currency review (4.4 routing and 4.4.1 apostrophes): decision unchanged. `kb/forge-ask-all.mjs` changed only in source routing: the tie-break, the metadata index, the rUv provenance shape and apostrophe folding. Brain on/off and per-part scope handling are untouched. reviewed_digest 63273ddf3e8a. | Reviewed `kb/forge-ask-all.mjs` against `evals/runs/2026-10-01-routing-4.4.1/README.md`. |
| 2026-10-01 | Dream Cycle (brain-currency): `kb/forge-ask-all.mjs`'s `corpusAgeFor()` now prefers each store's recorded `builtUtc` from `RVF-GENERATIONS.json` over `fs.statSync().mtimeMs`, so a fresh clone/npm-install (which resets every file's mtime) no longer reports a near-zero corpus age regardless of true build age. Pure staleness-measurement fix; no on/off sentinel, scope-suppression, `brainEnabled`, `offBehavior`, or profile logic touched (grepped the diff directly: zero hits). Decision unchanged. | Reviewed `git diff 94bd932 -- kb/forge-ask-all.mjs` in full; grepped for `brainEnabled`/`sentinel`/`off-state`/`offBehavior`/`disabled`, same method as the 2026-09-11/09-13/09-19 rows above. |
| 2026-09-27 | Currency review: decision unchanged. Motion: retrieval scoping fixes in forge-ask-all.mjs, hook-shim TABLE corrections, corpus-currency consolidation, and the same onboarding-console/install.mjs fixes seen elsewhere. None change the on/off or scope semantics this ADR governs. | Reviewed `scripts/user-settings.mjs`, `kb/forge-ask-all.mjs`, `plugin/mcp/server.mjs`, `plugin/scripts/hook-shim.mjs`, `plugin/scripts/session-start-core.mjs`, `scripts/onboarding-console.mjs` against the commits listed above; reviewed_digest 1e0dac253cc3. |

| 2026-09-19 | Reviewed current source and normative claims; the detailed September 19 findings below retain their stated runtime limitations. reviewed_digest 910e8bb8c064. | `scripts/user-settings.mjs`, `kb/forge-ask-all.mjs`, `plugin/mcp/server.mjs`; source consistency review only, no new deployment or acceptance claim. |

| 2026-09-19 | Replaced the earlier same-day family override and exact-template positive reply with a separate related-documentation supplement (ADR-090). Primary routing, ranked results, OFF controls, and CE settings retain their existing authority. Source review does not renew expired runtime verification. | Reviewed forge-ask-all, forge-mcp-all, grounded-response and capability tests; supplements are separately guarded and never enter primary grounding receipts. |
| 2026-09-19 | Currency review for retrieval generalization: `kb/forge-ask-all.mjs` adds a SHA-bound reviewed passage only as a candidate for matched capability-family queries; exact reviewed templates remain the sole no-rerank reply path. No brainEnabled/sentinel, per-part scope, OFF-state, maintenance, or profile logic changed. Focused retrieval unit tests do not rerun ADR-054's host/runtime OFF gates; `impl: verification-expired` remains unchanged. | Reviewed the actual `forge-ask-all.mjs` diff and capability-discovery tests. Confirmed edits are limited to candidate selection and do not touch OFF/scope authority. No global digest or runtime verification renewed. |
| 2026-09-13 | `kb/forge-ask-all.mjs` moved twice tonight (aca43039, 1efcf536): a negative-cross-encoder-score prune exemption for name-boosted candidates (root cause 1 of issue #286), and a document-noun exclusion in `CODE_INTENT_RE`/`IMPL_INTENT_RE` (root cause 2). Both are retrieval-ranking/intent-classification fixes with no interaction with this ADR's decision — no on/off sentinel, scope-suppression, or `wasBrainOff`/`offBehavior` logic was touched. Decision unchanged. `scripts/user-settings.mjs`, `plugin/mcp/server.mjs`, `plugin/scripts/hook-shim.mjs`, `plugin/scripts/session-start-core.mjs`, `scripts/onboarding-console.mjs`, `kb/brain-profile.mjs`, `kb/forge-update.mjs`, `bin/install.mjs` did not move. | Reviewed both `kb/forge-ask-all.mjs` diffs (`aca43039`, `1efcf536`) in full for on/off or scope-related surface; none found. reviewed_digest ed958558e10b. |
| 2026-09-12 | Currency review at commit dae83538: decision unchanged. The hook-parity fork added `grounding-turn-mark`/`grounding-turn-gate` to `plugin/scripts/hook-shim.mjs`'s TABLE and registered Codex `PreToolUse`/`PostToolUse` in `hooks.json`/`codex-hooks.json`; both new hooks read `wasBrainOff`/`offBehavior:'silence'` the same way `ground-ruvnet` already does — no new on/off surface, no change to the sentinel file or the console power section. `bin/install.mjs`, `kb/forge-update.mjs`, `kb/brain-profile.mjs`, `scripts/onboarding-console.mjs`, `plugin/mcp/server.mjs`, `scripts/user-settings.mjs`, `kb/forge-ask-all.mjs`, `plugin/scripts/session-start-core.mjs` did not move in this fork's diff. | Reviewed `plugin/scripts/hook-shim.mjs`'s new TABLE entries and `hooks.json`/`codex-hooks.json`'s new registrations directly; diff read in full. |
| 2026-09-12 | Currency review at commit 5f919c52: decision unchanged — ON/OFF only, the sentinel file, the console as the one flipping surface; nothing in the drift touches brain power. Two governed paths moved since 7296c984: `kb/forge-update.mjs` in `9fda9e1b` (private-overlay capture walks the KB root with `{ strict: false }` so the installer's own `node_modules/.bin/*` symlinks no longer abort preflight; `.rvf` symlinks still throw) and in `5f919c52` (`prepareCandidate` carries the LIVE `coverage-integrity.mjs` into the candidate); `bin/install.mjs` in `5f919c52` (`placeTrustedCoverageValidator()` / `ensureUpdaterPrerequisites()` — the installer now places the validator the updater demands, in `unzipInto()` and before the `--update` child spawns). Measured 2026-09-12: no production path had ever placed that file, so every 4.3.21 `--update` died in the updater and fell back to a fresh install — the fallback this ADR's on/off sentinel rides through unchanged. | Reviewed both `kb/forge-update.mjs` diffs and the `bin/install.mjs` diff in full; the on/off sentinel and `scripts/onboarding-console.mjs` power section are untouched. reviewed_digest 5c06d958d005. |
| 2026-09-11 | Currency review at commit 7296c984: decision unchanged — ON/OFF only, sentinel file, the console as the one flipping surface; brain power measured CORRECT in the 2026-09-11 console audit. `plugin/mcp/server.mjs` restored to 85f584b2 (`0bb13a0f`; kill-on-timeout back). `plugin/scripts/hook-shim.mjs` +3 orphan TABLE entries (`8afdf656`) then −3 (`689ecfd4`) — identical to 85f584b2. `plugin/scripts/session-start-core.mjs` identical to 85f584b2 (`1de708e3`). `kb/forge-update.mjs` / `bin/install.mjs` `dc18fadc` (retention rule; private-fenced stores pinned). `scripts/onboarding-console.mjs`: the card fixes, including `c98b64d5` — the Complete-Brain profile card now measures the installed root instead of a dev-only `dist/` path that read 0 MB, and names the restore mechanism instead of a rescued `available` flag; `saveBrainProfile`'s `--restore-complete` path is unchanged. `scripts/user-settings.mjs`, `kb/forge-ask-all.mjs`, `kb/brain-profile.mjs` did not move today. | Reviewed `plugin/mcp/server.mjs`, `plugin/scripts/hook-shim.mjs`, `scripts/onboarding-console.mjs`. reviewed_digest 9847b322a634. |
| 2026-09-12 | Currency review at commit 40d8c16b: decision unchanged — ON/OFF, the sentinel file, and the console as the one flipping surface are untouched. The only governed path this commit moved is `scripts/onboarding-console.mjs`, and only its coverage-page region: rows now carry a bounded `desc` (the installed `capability-cards.md` first line for repos, file names for gists) so the page's search can match what a repo does. No ON/OFF, profile, or scope-sentinel code changed. | Reviewed `scripts/onboarding-console.mjs` (`40d8c16b`: gatherScope / computeScope / scopeDesc / parseCapabilityCards only, diff read in full); `console/index.html` moved `#card-trust` into a closed maintainer `<details>` with its ids unchanged. reviewed_digest fcbc5d8c4981. |
| 2026-09-11 | Currency review at commit 2eef2024: decision unchanged. `kb/forge-ask-all.mjs` (`ccaea57a`, `c5eb2abc`, 72+44 lines) grepped for `brainEnabled`/sentinel/off-state/`offBehavior`/`disabled`: zero hits in either diff, matching this ADR's own established method (see the 2026-07-27 row). `plugin/mcp/server.mjs` (`76e9a6ab`) only reworded the brain-unavailable runtime error string; it does not touch the boot-frozen tool-description claim in §4. `kb/forge-update.mjs` (`a9d2c65b`) widened the backup-sweep prefix allowlist (issue #235); unrelated to on/off or scope. The remaining five drift commits touch only `bin/install.mjs`/`plugin/scripts/session-start-core.mjs` plumbing already reviewed under ADR-013/034/049/051. | Grepped both `forge-ask-all.mjs` diffs directly; read the `server.mjs` and `forge-update.mjs` diffs in full. reviewed_digest dd03656c0235. |
| 2026-09-07 | Reviewed nightly registration and removal retain explicit user scope and fail closed on removal errors; existing OFF and maintenance profile boundaries remain separate; source digest 6412e6027a0a. | `bin/install.mjs`; source review only, hosted and public acceptance remain pending. |

| 2026-09-07 | Reviewed recovery source and corrected the implementation boundaries described above; source digest 8c12af14dfc2. | `kb/brain-profile.mjs`; local source examination only, no renewed runtime or publication verification. |
| 2026-08-30 | The Stable Spine now passes the active generation version into the SessionStart body, so restart-free updates report the generation actually executing without changing Brain OFF semantics. | `plugin/scripts/hook-shim.mjs`, `plugin/scripts/session-start-core.mjs`, `tests/unit/hook-shim.test.mjs`; OFF remains per-hook and fail-closed. |
| 2026-08-30 | The SessionStart active footer is suppressed when the brain is off, while factual health and continuity state remains available. | `plugin/scripts/session-start-core.mjs` and `tests/unit/session-start-core-parity.test.mjs` bind the visible status to the off/on state. |

| date | why |
|---|---|
| 2026-09-19 | Reviewed retrieval integration: preserve existing same-path evidence instead of replacing it with a short catalog excerpt; preserve source order in the catalog excerpt. No OFF/scope or cascade-default changes, and no latency or installed-runtime claim. | `kb/forge-ask-all.mjs`; `tests/unit/capability-discovery.test.mjs`; reviewed_digest a90d980ad3e7. |

| 2026-08-30 | Rechecked plugin/scripts/session-start-core.mjs in 05cabf0: the host-facing session banner is limited to one status line by default; diagnostics remain internal. |
| Date | What changed | Why (with referents) |
|---|---|---|
| 2026-08-22 | **A read-only public-registry probe joined the existing explicit MCP interface tools; Brain OFF and scope semantics are unchanged.** | `plugin/mcp/server.mjs` now dispatches `ruvnet_registry_latest` in the parent alongside `ruvnet_cli_help`/`ruvnet_cli_run`. It runs only after an explicit tool call, starts no search worker, performs no install or update, writes no setting or OFF sentinel, and cannot change retrieval scope. This is maintenance/interface evidence, not background Brain activity; `tests/unit/brain-off.test.mjs` remains the focused OFF boundary. |
| 2026-08-21 | **Re-read after the rollback-inventory identity fix; the off-switch and scope decisions are unchanged.** | `bin/install.mjs` formerly keyed an undeclared RVF as `file:<path>` while the live generation keyed the same artifact as `store:<name>`, falsely classifying identical local stores as missing and retaining full-KB backups indefinitely. Inventory identity is now the normalized governed artifact path in both cases; true only-copy stores still fail closed. |
| 2026-08-13 | **Learning SCOPE is now resolved by one function that the writer and both readers share.** | Issue #139 (@ObiWanKenobi): #136 read the learner at `cwd: SYSTEM_HOME`, its fix changed that to `cwd: process.cwd()`, and BOTH are hardcodes — the second is right only because `project` is the default, and inverts under `RUVNET_LEARNING_SCOPE=user` (the flush feeds `~/.claude-flow/neural` while the console reads `<project>/.claude-flow/neural`). Newly dangerous rather than merely wrong: ruflo v3.38.9 made `hooks intelligence --train` REAL (ruvnet/ruflo#2940 was a no-op), so training the wrong store now moves ITS `lastAdaptation` to 0s and the stale card SILENTLY SELF-CLEARS while the operator's real learner is untouched. `learningScope()` / `learnerCwd()` now live in runtime-preferences.mjs beside the preferences they read; learn-flush, onboarding-console and health-repair all call them. This same fact scattered across files has now arrived as #104, #134, #136 and #139 — it agreed by coincidence, and now agrees by construction. |
| 2026-08-10 | **Re-read after #128/#129; the on/off contract and every scope rule are unchanged.** | `bin/install.mjs` and `plugin/scripts/hook-shim.mjs` are governed here. Neither change touches the sentinel, `brain-state.mjs`, or any per-part scope: `prunePluginGenerations()` (issue #128) only removes directories under a registered `installPath`'s parent, and the sentinel lives in `~/.config/ruvnet-brain`, outside that tree. It moves *toward* this ADR: a stale generation ships its own boot-frozen `hook-shim.mjs`, and this ADR's per-invocation contract assumes one generation answers. #129 changes which command a scheduler runs; it reads no brain state. |
| 2026-08-10 | **Re-read after #130/#131; the off-switch and scope decisions are unchanged.** | The update rail now takes ONE rollback snapshot per run instead of one per behind store, and the symlink guard is per-caller so an npm `.bin` link no longer makes every backup inventory unreadable (63 backups / ~72GB had accumulated). Neither touches the sentinel read, the per-operation snapshot, or the soft answer. |
| 2026-08-08 | **Re-read after the RVF private-overlay hardening (PR #124); the off-switch and scope decisions are unchanged.** | `bin/install.mjs`, `kb/forge-update.mjs` and `kb/forge-mcp-all.mjs` are governed here and moved in that PR. The change hardens the PRIVATE OVERLAY UPDATER against symlink attack — direct, ancestor and dangling — validates every overlay generation and sidecar as a contained regular file, fails closed on corrupt backup inventories, and makes retirement idempotent. None of that touches the brain's OFF switch, its per-call sentinel read, or the soft answer: those remain read per operation and never cached. A safer updater is orthogonal to what the brain is permitted to answer. |
| 2026-08-10 | **The consent guard is now the FIRST policy of the ADR-067 decision gate; the on/off contract is unchanged.** | `protect-brain-state.sh` is no longer its own registration — decision-gate consults it ahead of every other wall, which is this ADR §3's rule made structural rather than incidental. `tests/unit/brain-off.test.mjs` asserts that ordering directly. `plugin/mcp/server.mjs` also changed: readiness is per-process (#133), which touches no sentinel and no scope. |
| 2026-08-06 | `user-settings.mjs` moved from `scripts/` into `plugin/scripts/`; `scripts/` keeps an `export *` shim. The on/off contract and every scope rule are UNCHANGED — the module is byte-identical, only its home moved. | ADR-065: only `plugin/` reaches a user (`marketplace.json` `"source": "./plugin"`; `update-apply.mjs` `stagePayload()` copies it verbatim) and every shipped layout flattens it, so this file was unreachable on real installs. `unprompted-runtime.mjs:238` — the consumer that reads the 1–5 dial this ADR governs — resolved it through a `CODE_ROOT` overshoot and `catch`-ed to defaults, so the dial was silently unread wherever the Brain actually ships. Re-read against this ADR: no contract change, the control simply now exists where it is looked for. |
| 2026-08-07 | **Re-read after the #123 convergence fix in `bin/install.mjs`; the on/off and scope decisions are unchanged.** | Host convergence compared `installed === PACKAGE_VERSION`, so an install AHEAD of the published release (a `-dev` build) was reported as broken: `--update` exited 1 and `--doctor` printed FAILING while every check was green, and the prescribed repair was a no-op. Six comparisons now order rather than equate, delegating to `scripts/stack-sync.mjs` cmpVersion. This ADR governs the brain's OFF switch and scope boundary — the sentinel read, the per-operation snapshot, the soft answer — none of which is touched by how two version strings are compared. The off-switch path in this file is unchanged and still read per call, never cached. |
| 2026-08-02 | Re-read the governed installer after the 4.0.8 public host-proof change; Brain ON/OFF and scope semantics are unchanged. | Commit `8608cfd` changes `bin/install.mjs` only at the `--doctor --hooks` failure boundary. Three isolated publication fixtures exercise installed behavior without changing persisted Brain scope or user preferences. |
| 2026-08-02 | Re-read every final 4.0.7 change touching the installer, hook shim, SessionStart core, and Console. Sentinel authority, per-plane OFF behavior, maintenance choice, and Complete/RuVector profile semantics remain unchanged; `impl: verification-expired` remains honest. | Commits `28baa9c`, `3668b1b`, `00110e5`, `67b283e`, `5a638f6`, and `78e897b` make dispatch timing truthful, keep maintainer issue alerts private, recycle completed swarm slots, expose provider/runtime identity, and harden remote release recovery. Each path still resolves Brain-OFF before user-facing activity and none writes or overrides the sentinel. This re-read does not rerun the eight multi-host OFF gates or mint a new digest. |
| 2026-08-02 | Re-read the Console's timing receipt and explicit fixture-root boundary. They do not change sentinel authority, the `brainEnabled` mirror, per-plane OFF behavior, maintenance choice, or Complete/RuVector profile semantics; `impl: verification-expired` remains honest. | Commit `7b8b41d` only exposes aggregate timing for the existing apply path. Commit `8f06287` adds `RUVNET_CONSOLE_ROOT` for console-owned config/state/cache/discovery in isolated tests, with production retaining `os.homedir()` and global binaries/credentials left on the system home. `scripts/brain-state.mjs` still owns the sentinel through its existing explicit `RUVNET_BRAIN_STATE_DIR` seam. The focused root/timing tests and local browser trials do not rerun this ADR's eight multi-host OFF gates, so no new `verified` date or digest is claimed. |
| 2026-08-01 | Added the exact-candidate Console runtime to the installer/update convergence transaction; `impl: verification-expired` remains honest. | Issue #79 changes `bin/install.mjs` delivery only: staged syntax verification, atomic activation/rollback, persisted runtime identity, and pending-restart reporting. It does not read, write, remove, or override `~/.config/ruvnet-brain/brain-off`, `brainEnabled`, maintenance choice, or the Complete/RuVector profile. Focused transaction/lifecycle tests cover the delivery behavior; the eight multi-host OFF gates were not rerun here. |
| 2026-08-01 | Re-read every governed path changed on the clean integration candidate and deliberately downgraded `impl:` from `verified` to `verification-expired`; the master-switch, sentinel precedence, per-plane OFF law, maintenance behavior, and storage-profile decision remain unchanged in source. | `plugin/scripts/hook-shim.mjs` now bounds and closes stdin for five blocking consumers while preserving the pre-read OFF-silence exit and every `offBehavior` value. `scripts/onboarding-console.mjs` adds scoped runtime ownership/replacement without changing sentinel or profile writes. `bin/install.mjs`, `plugin/mcp/server.mjs`, and `plugin/scripts/session-start-core.mjs` add installed What's New and truthful `registered | ready | degraded` MCP readiness (integration commit `b606900`); the OFF branch still suppresses advertising and preserves maintenance. The stored `verified_digest: 7e4e5c249715` no longer recomputes, and neither this lane nor #78's 138/138 focused tests reran gates 1-8 across both hosts; verification therefore stays expired. |
| 2026-07-31 | Trimmed redundant first-load wording in the native SessionStart authority to restore cross-platform stdout headroom; no state, OFF behavior, sentinel precedence, or offered choice changed. | The old PR-head packed stranger jobs measured 4,129 bytes on macOS and 4,118 bytes on Ubuntu against the 4,096-byte contract. The corrected real packed macOS scenario passed all 76 registered hook firings, focused SessionStart/OFF/console tests passed 106/106, the plugin battery passed 60/60, and the registered wall-time gate passed at 208ms cold, 143ms p95, and 146ms max. |
| 2026-07-31 | Re-verified the complete OFF/partial/safety contract after SessionStart moved to one host-neutral Node authority. Governance now includes `plugin/scripts/session-start-core.mjs`, where the internal OFF split actually runs; `plugin/scripts/session-start.sh` is only a fail-open compatibility launcher. | Commit `5d0fe75` keeps `hook-shim.mjs`'s `offBehavior: partial` entry and forwards the resolved `RUVNET_BRAIN_OFF` snapshot into the core. Exact shell/core parity passed 5/5, including OFF with an absent KB and OFF with a present-but-broken KB; the broader SessionStart regression set passed 165/165. No master-switch, sentinel-precedence, storage-profile, maintenance, or consent decision changed. |
| 2026-07-31 | Re-verified the brain on/off and storage-profile contract after closing the release-oracle regressions. | Commit `14f654e` changes governed `kb/forge-ask-all.mjs` only in source-backed query classification, capability-card supplementation, and replayable-promotion evidence selection. It does not change `brainEnabled`, sentinel precedence, profile selection, or off-state behavior. The impacted broad gate passed 273/273, the production Top-100 gate passed 100/100 semantic and grounded/routed with 0 errors and a 3.723s maximum, and the exact rebuilt archive audited 63/63 RVFs with zero index failures; computed digest `f6d3dce9ad77`. |
| 2026-07-30 | Re-verified the brain on/off and storage-profile contract after source-grounded retrieval and release-artifact hardening. | Commit `8d20687` changes governed `kb/forge-ask-all.mjs` only in query classification, evidence selection, and bounded source retrieval. It does not change `brainEnabled`, sentinel precedence, profile selection, or off-state behavior. The production Top-100 gate passed 100/100 semantic and 100/100 grounded/routed; focused release tests passed 143/143 and `npm test` passed 60/60; computed digest `49285cc2b9d2`. |
| 2026-07-30 | Re-verified the master-off and profile authority after the Fix All validator was narrowed by remedy family. | `scripts/onboarding-console.mjs` changes only which recommendation builder revalidates a selected remedy; it does not change `brainEnabled`, sentinel precedence, storage profiles, or off-state behavior. Focused console acceptance and `npm test` passed at candidate `ba53fc9`; computed digest `1d7ac1da0d47`. |
| 2026-07-30 | Re-verified the sentinel master-off and per-plane authority after 4.0.2 preferences, project-default seeding, Console persistence, and MCP readiness warmup. | `scripts/user-settings.mjs`, `plugin/scripts/hook-shim.mjs`, and `kb/brain-profile.mjs` retain sentinel authority. New preference controls are subordinate runtime choices; `plugin/scripts/session-start.sh` seeds nonsecrets once and never copies or overrides the sentinel. `bin/install.mjs` Console persistence and `plugin/mcp/server.mjs` readiness warmup do not change off-state authority. |
| 2026-07-29 | Re-verified the complete governed set for the 4.0.0 release candidate and refreshed the machine-derived digest; the brain-off, sentinel-authority, storage-profile, and maintenance boundaries are unchanged. | Commit `e20cdf2` changed governed runtime files for worker retirement, host parity, and release hardening. The contract remains exercised by `tests/unit/brain-off.test.mjs`, the live console inspection, and the release QE evidence in `docs/qe/AGENTIC-QE-4.0-MASTER-PLAN.md`; computed digest `b5b3ea58d448`. |
| 2026-07-29 | Re-verified ADR-054 after the three governed-code commits since `4ad464e`; no architecture change required. | Commit `79573ff` changes only quiet-prompt classification/dispatch in `plugin/scripts/hook-shim.mjs`; the brain-off silence exit remains before the new fast path. Commit `c2d5ef0` makes `bin/install.mjs` count canonical `*.big.rvf` stores. Commit `ebe51a5` makes Codex wiring honor `CODEX_HOME` and decode quoted server paths; neither installer change touches sentinel lifecycle or profile reapplication. `tests/unit/brain-off.test.mjs`, `tests/unit/hook-shim-ground-fast.test.mjs`, `tests/unit/codex-wiring.test.mjs`, and `tests/integration/install-smoke.mjs` passed on 2026-07-29. |
| 2026-07-28 | Re-read the installer after making stale/current integration tests independent of GitHub API quota; the brain-state contract is unchanged. | Commit `2f420e7` adds a `RUVNET_BRAIN_TEST_LATEST_TAG` seam that is reachable only with the existing `RUVNET_BRAIN_TEST=1` guard. Production release resolution, the OFF sentinel, profile selection, and uninstall behavior are unchanged; `tests/integration/stale-install-trap.test.mjs` now proves stale/current behavior without a live unauthenticated API call. |
| 2026-07-28 | Re-read the on/off and profile paths after the Codex, grounding-stamp, installer-cache, and heavy-reader repairs; no consent or profile decision changed. | Commit `306e9b3` changes `bin/install.mjs`, `plugin/scripts/hook-shim.mjs`, and `kb/forge-ask.mjs` only to make host wiring portable and align model reads/downloads with the declared cache. `brainEnabled`, the sentinel authority, maintenance control, and Complete/RuVector profile selection are untouched. |
| 2026-07-28 | Added the Complete Brain / RuVector Only storage profile to the console and installer/update paths | The 2026-07-28 owner request is implemented in `kb/brain-profile.mjs`; it uses ADR-006's per-repo RVF boundary and does not revive the rejected claim that hard query scoping is a relevance improvement. |
| 2026-07-27 | **Re-read against the governed code; NO change required — every claim still holds.** | Flagged `presumed-stale`: 10 commits (1d) after this document's last commit (`3501ef4`), across all 5 governed files. Checked each: (1) `scripts/user-settings.mjs` — `61f9f9d` (the ADR-052 1-5 advocacy dial) only rewrites the `advocacy` schema entry; grepped `brainEnabled` — the key, its sentinel-authority comment, and the sentinel-wins-on-disagreement rule are untouched, and the enum-migration code it adds doesn't reach the boolean branch `brainEnabled` uses. (2) `kb/forge-ask-all.mjs` — `71b0be2` (symlink main-entry fix) and `a44899b`/`1a6b54d` (cross-encoder pool cap, shipped OFF by default) are unrelated to the on/off contract; grepped `disabled` — no hits in this file (the `disabled:true` soft-answer this ADR describes lives in `kb/forge-mcp-all.mjs`, governed separately). (3) `plugin/mcp/server.mjs` — `879d88e` fixes a timeout-outage health-reporting bug, does not touch the boot-frozen tool-description claim in §4. (4) `plugin/scripts/hook-shim.mjs` — `920f9ba` (mesh census) adds new table entries but the `offBehavior: silence\|run\|partial` contract and the existing 11 entries' values are byte-identical. (5) `scripts/onboarding-console.mjs` — `408b01c` moved the on/off switch from a collapsed checkbox to its own always-open card FIRST on the page (commit message: "ADR-054's on/off switch was rendered... below the things it governs, behind a chevron. It is now its own always-open card FIRST"); this is a UI relocation, not a contract change — the three redundant state channels, consent-gated OFF with downside copy, off-since-date, maintenance disclosure, and sentinel-vs-mirror disagreement line this ADR requires are all still present, just promoted to the top of the page |
| 2026-07-27 | Re-verified against `kb/forge-ask-all.mjs`, which moved under the two-stage cascade | In `kb/forge-ask-all.mjs`, the cascade adds `cascadeRerankPool` and two env-read defaults; it touches **zero** brain-off lines — measured, not assumed (`git diff` over the governed path, filtered for brain-off/sentinel/offState/disabled: 0 changed lines). The off switch, the per-call read and the sentinel authority are untouched. |


## Amendment 2026-10-05: conversational grounding trigger scope (#320)

`groundingScope` is a user preference in `~/.config/ruvnet-brain/settings.json`, separate
from `brainProfile`, the master switch, and retrieval eligibility. Its default is `"all"`;
a nonempty list of known product terms narrows only Gate 1's prompt directive and corresponding
turn marker/Stop checks. For example, inside the existing `settings` object:

```json
"groundingScope": ["ruvector", "metaharness"]
```

RuVector includes RVF and ruvector-postgres; Ruflo includes claude-flow. Unknown terms,
wrong types and empty lists report validation errors and retain default-all enforcement.
This is a hand-editable setting; no new console control is claimed. Existing owner preferences
are preserved through the ordinary atomic settings save/undo contract.

The turn marker records the validated scope for that episode. Queued prompts merge scopes
conservatively without moving the original boundary. The separate capability-assertion audit
also respects excluded rUv subjects, so questions about the user's excluded fork do not recreate
the same Brain-only demand through another classifier. Non-rUv capability evidence checks
and independently meaningful architecture/build guidance remain unchanged.

`search_ruvnet` remains available and searches the same installed repositories; no retrieval,
repo selection, storage profile, consent sentinel, product stamp or dangerous write/managed-memory
safety behavior changes. This does not approve an unsafe AgentDB write merely because AgentDB
is excluded from conversational prompts. The source repair and disposable registered-command
acceptance are bounded evidence, not proof of delivery in every existing native host session.
