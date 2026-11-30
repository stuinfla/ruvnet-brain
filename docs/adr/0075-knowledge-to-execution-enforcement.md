---
id: ADR-075
title: Knowledge-to-execution enforcement is a mandatory policy boundary
status: Accepted
date: 2026-08-30
updated: 2026-11-29
reviewed_digest: a4d08be80909
version: 1.1.3
impl: wired
authors: [Stuart Kerr, Codex]
tags: [architecture, enforcement, routing, swarms, adr, ddd, qa, release]
supersedes: []
relates: [ADR-009, ADR-012, ADR-020, ADR-034, ADR-055, ADR-061, ADR-067, ADR-070, ADR-072, ADR-074]
governs:
  - plugin/skills/ruvnet-brain/SKILL.md
  - plugin/skills/ruvnet-brain/PLAYBOOK.md
  - plugin/hooks/hooks.json
  - plugin/hooks/codex-hooks.json
  - plugin/scripts/ground-ruvnet.sh
  - plugin/scripts/ground-before-write.sh
  - plugin/scripts/route-dispatch.sh
  - plugin/scripts/decision-gate.mjs
  - scripts/qa-runner.mjs
  - bin/install.mjs
  - scripts/doc-currency.mjs
  - scripts/convergence-manifest.mjs
  - tests/unit/execution-policy.test.mjs
---

# ADR-075 — Knowledge-to-execution enforcement is a mandatory policy boundary

**Status**: Accepted (2026-08-30)

## Context

RuvNet Brain exists to turn current RuvNet knowledge, project decisions, and user constraints
into correct development behavior. The current repository contains the right instructions, but
they are not all executable obligations. A live audit exposed the failure mode: the Brain knew
that Ruflo coordinates while native Claude/Codex subscription agents execute, yet a caller could
still select Ruflo's API-backed `agent_execute` endpoint. The guidance was correct; the action
selection was not bound to it.

This is not solved by adding more prompt text. The system currently has several distinct layers:

| Area | Current behavior | Failure exposed |
|---|---|---|
| Source grounding | Retrieves and cites source for recognized RuvNet questions | Retrieval does not create an action precondition |
| Host routing | `route-dispatch.sh` records dispatches | It is advisory because some hosts consume the result after dispatch |
| Swarm use | Skills recommend parallel Ruflo swarms | No deterministic rule classifies when a swarm is required |
| Provider choice | ADR-061 documents native subscription execution | No single preflight binds a registered role to that executor |
| ADR currency | `doc-currency.mjs` detects governed-file drift | DDDs lack equivalent machine-readable lifecycle metadata; semantic agreement remains manual |
| QA | `qa-runner.mjs` provides PR/release lanes | The architecture-to-test graph is split across scripts and workflows |

The consequence is a knowledge/behavior split: a capable host can know the correct rule and still
take a different path. That is precisely the class of failure this product must eliminate.

## Decision

Create one executable `ExecutionPolicy` boundary shared by hooks, CLI orchestration, and release
receipts. It does not replace Ruflo, host CLIs, or the existing gates. It decides whether an
action is eligible and which existing executor is allowed.

### 1. Every consequential action receives a policy decision

The policy classifies actions as `read`, `write`, `delegate`, `release`, or `external`. It records
the task fingerprint, source-grounding receipt, project memory recall status, selected host,
executor, swarm requirement, ADR/DDD scope, and QA lane. Missing required evidence yields
`UNKNOWN` or `REFUSE`; it never silently becomes an allow.

### 2. Delegation is host-aware and spend-safe

For ordinary swarm work, Ruflo `swarm_init` and `agent_spawn` remain the coordination ledger.
Execution must use the active host's native subscription executor: Claude Code Task or Codex
collaboration agents. `agent_execute`, SDK/API calls, and OpenRouter are provider-backed paths
and require explicit metered-spend authorization. Grok remains unsupported until an equivalent
host adapter and final-answer boundary exist.

The policy must refuse an API-backed executor when a native host is available but was not selected,
and must refuse a native claim when no native host is actually authenticated. It must expose the
reason and the allowed next executor in a machine-readable receipt.

### 3. Parallelizable development defaults to a Ruflo swarm

The policy marks a task `swarm-required` when it has independent workstreams, crosses three or
more files, changes architecture/QA/release behavior, or explicitly requests a swarm. A task may
be `single-agent` only when the policy records a deterministic reason such as one-file sequential
work or a host capability limitation. The decision is auditable; it is not a prose suggestion.

### 4. ADR and DDD state is part of the action precondition

Every action touching governed code must resolve the governing ADR/DDD set before execution. Each
document must have machine-readable status, date, updated, implementation state, and governed
paths. A governed code change without a same-change reconciliation receipt is refused at the
earliest available boundary. Superseded decisions remain historical but cannot continue to govern
active code. Unbuilt decisions remain explicit and cannot be reported as implemented.

### 5. Architecture decisions require a live dual-seat adversarial review

Any new or materially changed ADR/DDD must first have a source-research receipt, then two
independent adversarial reviews: one from the current authenticated Anthropic/Claude seat and one
from the current authenticated OpenAI/Codex seat. The system resolves the best available model on
each seat at run time and records the exact model IDs, dates, source inputs, disagreements, and
final synthesis. Names such as “Fable 5” or “GPT-5.6-Sol” are historical labels, not permanent
configuration.

If only one seat is available, the result is `DEGRADED` and may inform implementation but cannot be
represented as a completed dual review. A provider API call is never substituted for a native seat
without explicit metered-spend authorization. The final ADR must distinguish research evidence,
adversarial objections, synthesized decision, and unresolved disagreement.

### 6. QA is generated from the same policy inventory

The canonical QA runner owns the release graph. Every test directory and workflow must declare
whether it is required, conditional, manual, held, or retired, with a reason and an owner. A test
that is present but absent from the graph is a failure; a test that is intentionally not required
must be represented as an explicit non-pass state. PR and release lanes may differ in cost, but
the release receipt must enumerate every omitted lane and why it is not release-blocking.

### 7. Receipts are the durable bridge between knowing and doing

The policy decision, source-grounding identity, memory recall key, executor, test evidence, and
result are appended to the project AgentDB memory and bound to the source identity manifest.
Receipts are evidence, not authority: publication still requires the protected release workflow.

### 8. One published generation is the only version presented as current

The published npm/GitHub release is the canonical generation. Host plugin caches, the Stable Spine,
MCP runtime, status markers, and user-facing version claims must converge to that exact version; a
development checkout is an explicit, temporary exception and must never be presented as the
published current version. A missing optional KB asset may degrade knowledge refresh, but it may not
strand executable host behavior on an older generation. The updater must report the degraded KB
plane and continue the executable host-sync transaction, while the release gate keeps publication
red until all required assets exist.

## Failure semantics

- Missing source grounding for a RuvNet-shaped consequential action: `UNKNOWN`/refuse before write.
- API-backed executor selected for ordinary native-host work: `REFUSE` with native route.
- Parallelizable task without a swarm decision: `REFUSE` until classified.
- ADR/DDD governed code moved without reconciliation: `REFUSE` at edit or push, whichever is first.
- Test outside the QA graph: `FAIL` in canonical QA.
- Native host unavailable: `DEGRADED`, never an invented provider or fake agent result.
- Policy implementation unavailable: preserve the existing safe hook behavior and emit a diagnostic;
  never claim enforcement that did not run.

## Acceptance criteria

1. A fixture that requests a Ruflo swarm with authenticated native Claude/Codex state produces a
   `swarm-required` decision and names the native executor; selecting API-backed `agent_execute`
   produces a refusal without making a provider call.
2. A three-file architecture task, a one-file sequential fix, and an explicit swarm request each
   produce deterministic decisions with reasons and no prompt interpretation.
3. Mutating a governed ADR, DDD, or source file without its reconciliation receipt makes the
   earliest available gate fail and identifies the exact document/path pair.
4. The QA inventory detects a newly added test file and a newly added workflow that are absent
   from the canonical graph; intentional manual/held/retired entries remain visible and non-green.
5. Packed Claude and Codex hook paths preserve the same policy decision and receipt shape; an
   unsupported host is reported as unsupported rather than silently treated as native.
6. A complete policy receipt round-trips through the project `.swarm/memory.db` at the exact path
   and binds to the convergence manifest source identity.
7. A changed ADR/DDD cannot receive a `dual-review-complete` receipt unless both native seats
   produced independently identifiable review outputs from the same source-research input; a
   one-seat or provider-backed run is visibly `DEGRADED`.
8. A host-only update with a missing KB asset still converges the executable plugin/spine to the
   exact published npm version, records `kb-refresh: DEGRADED`, and never reports the older active
   version as current.

## Current implementation status

`Accepted, built with follow-on criteria.` The execution classifier and callable evidence preflight
exist, with unit coverage in the shared QA lane inventory. QA preserves dependency failures, partial
selections, source-byte identity, and explicit UNKNOWN runtime results; those receipts do not
establish complete cross-host enforcement or exhaustive workflow coverage. Source-bound document
review records examination without asserting normative agreement. Explicit host-only repair
synchronizes executable hosts without changing KB bytes, but returns before producing the degraded-KB
refresh receipt required by acceptance criterion 8. That criterion remains unmet. Cross-host dispatch,
complete reconciliation and dual-seat receipt enforcement, exhaustive architecture-to-test coverage,
and public release proof remain outstanding.

## Currency log
| 2026-11-29 | Review `a4d08be80909` (v5.5 reconciliation): decision unchanged and `impl:` updated from `built` to derived `wired`. `plugin/scripts/decision-gate.mjs` raised decision transport to 1 MiB (`1397b4bd`), `plugin/scripts/ground-ruvnet.sh` added `codebase-recommender` Gate 3c (`61f00466`), search-outage notice (`ac8d0442`), and enterprise portability (`6d135628`), `plugin/hooks/hooks.json` and `plugin/hooks/codex-hooks.json` raised `SessionStart` budget (`8a58dac2`), and `bin/install.mjs` added v5.4/v5.5 hosted/enterprise modes without weakening grounding gates. | Reviewed `git diff 69ba653b..HEAD` across `plugin/scripts/decision-gate.mjs`, `plugin/scripts/ground-ruvnet.sh`, `plugin/scripts/ground-before-write.sh`, `plugin/hooks/hooks.json`, `plugin/hooks/codex-hooks.json`, and `bin/install.mjs`. |
| 2026-10-26 | Review (4.7.21): decision unchanged. `plugin/scripts/decision-gate.mjs` shrank by moving two reporters (no behaviour change on the allow path); `bin/install.mjs` changes are update-exit semantics, not enforcement; `scripts/doc-currency.mjs` untouched in behaviour. | `plugin/scripts/decision-gate.mjs`, `bin/install.mjs`. |
| 2026-10-25 | Review `a03380ca811d` (4.7.21): decision unchanged; the write gate and grounding policy are untouched. `plugin/scripts/ground-ruvnet.sh` turns its three optional offers (AgentDB memory, the flywheel, a ruflo version behind) from questions into one-time statements and adds that the advice grants no authority to install or update anything (#489); `plugin/skills/ruvnet-brain/SKILL.md` and `plugin/skills/ruvnet-brain/PLAYBOOK.md` make the same change to the recommend-first line. `plugin/scripts/decision-gate.mjs` and `scripts/doc-currency.mjs`: entry-point sweep only. `bin/install.mjs` now says the allowlisted lifecycle hooks run (grounding reminders, the write gate, continuity snapshots) and counts them from the shipped manifests instead of saying none run (#400), which matches the hooks this ADR wires. | Reviewed diffs 320b778b..63ca7c0d for `plugin/scripts/ground-ruvnet.sh`, `plugin/skills/ruvnet-brain/SKILL.md`, `plugin/skills/ruvnet-brain/PLAYBOOK.md`, `plugin/scripts/decision-gate.mjs`, `scripts/doc-currency.mjs` and `bin/install.mjs`. |
| 2026-10-24 | Review `0c9a2ad51960` (4.7.18): decision unchanged. `bin/install.mjs` moved | The 4.7.18 changes to it are Codex snapshot retry/repair during wiring, a recorded reason on every failed host sync, and an early refusal for a stale source checkout running `--update`. No grounding, routing or enforcement hook changed. Source: `bin/install.mjs`. |
| 2026-09-27 | Currency review: decision unchanged. Motion: ground-ruvnet.sh checkpoint-staleness inlining, decision-gate dead-route removal, and this session's install.mjs fixes. Knowledge-to-execution enforcement itself is unchanged. | Reviewed `plugin/skills/ruvnet-brain/SKILL.md`, `plugin/skills/ruvnet-brain/PLAYBOOK.md`, `plugin/hooks/hooks.json`, `plugin/hooks/codex-hooks.json`, `plugin/scripts/ground-ruvnet.sh`, `plugin/scripts/ground-before-write.sh` against the commits listed above; reviewed_digest 61f7868f367e. |

| 2026-09-19 | Reviewed current source and normative claims; the detailed September 19 findings below retain their stated runtime limitations. reviewed_digest c3ed97fa9160. | `plugin/skills/ruvnet-brain/SKILL.md`, `plugin/skills/ruvnet-brain/PLAYBOOK.md`, `plugin/hooks/hooks.json`; source consistency review only, no new deployment or acceptance claim. |

| 2026-09-19 | Source review: capacity-aware-parallel-work emits context only; it neither authorizes nor executes delegation. Installer validates release/runtime identity. Doc-currency caches repeated caller lookups within one evaluation only, recomputing on each invocation. None of these changes grants action capabilities or replaces exact-source QA receipts; live publication is not established. | Reviewed current governed-source diffs; this row records source consistency, not renewed runtime acceptance. |
| 2026-09-12 | Currency review at commit dae83538: decision unchanged — `plugin/scripts/decision-gate.mjs` and `ground-ruvnet.sh` are byte-unchanged; this ADR's write-time enforcement is unaffected. The hook-parity fork extended `hooks.json`/`codex-hooks.json` with Codex's `apply_patch` matcher on the SAME `decision-gate` route (no new gate, same enforcement code, one more matched tool name on Codex) and added a separate, independent Stop-time pair (`grounding-turn-mark`/`grounding-turn-gate`) that closes the different gap this ADR's currency log doesn't cover (an ungrounded plain-text answer that never calls a write tool). `plugin/skills/ruvnet-brain/SKILL.md`, `PLAYBOOK.md`, `ground-before-write.sh`, `route-dispatch.sh`, `bin/install.mjs` did not move in this fork's diff. | Reviewed `plugin/hooks/hooks.json`/`codex-hooks.json`'s diff directly (merge-base `13cfc38b`..`ef2b8e12`) and confirmed `decision-gate.mjs`/`ground-ruvnet.sh` are unchanged. |

| 2026-09-11 | Currency review at commit 7296c984: decision unchanged and its primitives now registered. `7b8e6e73` wired `plugin/scripts/ground-ruvnet.sh` (UserPromptSubmit), the `decision-gate.mjs` write route (PreToolUse on Write, Edit, MultiEdit and NotebookEdit, composing `ground-before-write.sh`) and `grounding-stamp` (PostToolUse) into the continuity plane with hook-contracts v5. The integration owner's own probe on main: a rUv-stack prompt → a 1,310-byte directive; an unrelated prompt → silence; an ungrounded `.mjs` naming agentdb → exit 2 BLOCKED; a payload carrying the real `Searched <n> RuvNet repos` banner → a per-term stamp → the same write exits 0; a different ungrounded product → exit 2; `RUVNET_SKIP_GROUNDING_CHECK=1` → 0. `ground-before-write` is opt-in on `~/.claude/model-router/profile.json`. `bin/install.mjs` `dc18fadc` and `09079037` (2026-09-09, no false restart requirement); skills `60f269ad` pre-session. `scripts/doc-currency.mjs`, `scripts/convergence-manifest.mjs`, `plugin/scripts/route-dispatch.sh`, `scripts/qa-runner.mjs`, `tests/unit/execution-policy.test.mjs` did not move. §4's same-change reconciliation is what this row is. | Reviewed `plugin/hooks/hooks.json`, `plugin/scripts/ground-ruvnet.sh`, `plugin/scripts/ground-before-write.sh`, `plugin/scripts/decision-gate.mjs`. reviewed_digest 685935ca744e. |
| 2026-09-07 | Reviewed cross-platform scheduler lifecycle preserves owned paths and blocks uninstall when scheduler removal cannot be verified; registration alone is not execution proof; source digest 5f5c219fe670. | `bin/install.mjs`; source review only, hosted and public acceptance remain pending. |

| 2026-09-07 | Reviewed recovery source and corrected implementation boundaries; source digest 8cca58828c62. | `scripts/qa-runner.mjs`; source examination only, no renewed runtime or publication verification. |
| 2026-08-31 | Added the executable preflight: consequential delegation now requires fresh successful Brain grounding plus an exact append-only project AgentDB checkpoint receipt before routing, and API-backed execution remains refused when a native host is available. | `scripts/execution-preflight.mjs`; `scripts/execution-policy.mjs`; `tests/unit/execution-preflight.test.mjs`; canonical contract lane. |
| 2026-08-31 | Reconciled after the canonical QA runner changed from serial fail-fast execution to concurrent independent-lane collection. | `scripts/qa-runner.mjs` now preserves this ADR's enforcement boundary while ensuring one failed lane cannot hide later policy failures; `tests/unit/qa-runner-concurrency.test.mjs` locks that behavior. |


| 2026-08-30 | Created after a live audit showed that correct Brain guidance could still be bypassed by selecting Ruflo's API-backed executor instead of the native subscription executor. | `plugin/skills/ruvnet-brain/SKILL.md`, `docs/adr/0061-subscription-only-dual-host-deliberation.md`, `plugin/scripts/route-dispatch.sh`, and the failed Ruflo execution receipt in the session record. |
