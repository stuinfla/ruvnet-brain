---
id: ADR-089
title: Doctor verifies the installed search engine separately from the validator
status: Accepted
reviewed_digest: 0459b4e7e8c8
date: 2026-09-19
updated: 2026-11-29
version: 1.0.4
governs:
  - scripts/installed-brain-health.mjs
  - bin/install.mjs
  - tests/unit/installed-brain-health.test.mjs
relates: [ADR-058, ADR-086]
---

# Installed search identity health

**Status**: Accepted (implemented in the candidate, public-install qualification pending)
**Date**: 2026-09-19 (updated 2026-09-20)

The live installation had package and validator identity for one release while SOURCE.json and
search-engine files belonged to an older release. RUNTIME-IDENTITY.json intentionally pins the
trusted validator, so its valid hash alone cannot establish which search fixes are active.

Doctor now reads the source runtime identity, validator pin and package independently, reports
their values, and fails on missing identity, a validator/source mismatch, an engine behind the
package, missing search executables or contradictory source version fields. A coherent engine
ahead of the invoking package remains valid; a corpus content address is never ordered as semver.
Observed search-file hashes and every additional runtime file listed by the archive are compared with the installed archive manifest, detecting changed code even when version labels stay unchanged. Missing, duplicate or invalid file identities fail health. This local-manifest consistency check is not independent release authentication; the signed artifact and public-install gates retain that responsibility.

A resolving citation is also insufficient for the fixed answerable smoke question when the
retriever explicitly reports thin/insufficient evidence or unproven required implementation.
Doctor fails that live result directly even when persisted self-check state cannot be loaded.
Warmup no longer promises an instant first answer.

The live grounding smoke uses a fixed question against the installed Brain's own KB package
manifest, explicitly scopes retrieval to `ruvnet-brain`, requests a dense pool of eight, and passes
`--bounded` so it cannot fall through to an all-store rerank. Additional exact-identifier rescue
candidates may be added beyond that pool. It still resolves a citation
and rejects thin evidence; its timing and result measure the installed search/citation path, while
open-ended discovery quality is measured separately.

Tests exercise real disposable source/validator files, changed bytes, missing identities, ahead
versions and corpus tags, plus explicit weak-evidence counterexamples. Installed customer and
public-artifact verification remain release gates; these tests do not prove answer correctness.

## Currency log

| 2026-12-04 | Reviewed 0459b4e7e8c8 against upstream1bfece6f baseline plus final updater-admission delta. | Independent bounded review read bin/install.mjs, updater/validator/recovery/race/host fixtures, release inventory and canonical QA diagnostics; L1 stale diagnostic fixed. Actual review coverage and limits persisted in canonical AgentDB architecture-reviews/brain-update-preflight-20261204. Affected73/73 and broader60/60 tests pass, counts overlap; final malformed-pin helper suite20/20 passes. Baseline architecture inherited; no full governed semantic reread or public/platform acceptance claimed. |

2026-12-04 candidate repair: `bin/install.mjs` now refuses updater/validator preflight
when SOURCE, installed-runtime pin or active generation identifies a newer runtime
than invoking package. Refusal is checked before update branches and again under
refresh lock; `ensureUpdaterPrerequisites` guards direct callers before placement.
Malformed/conflicting identity fails closed. Strict search/validator/archive checks
remain unchanged. Regression reproduced old-package preflight mutation before fix;
Later integration on upstream `1bfece6f` binds prerequisite version to invoking package
payload, validates existing runtime pins, recovers interrupted newer trees before
refusing and terminates on prerequisite failure. The seven affected suites pass
73/73 tests, including two real process owners and exact lock/receipt preservation.
Host-verdict fixtures retain assertions with required runtime paths and real staging
validation; full runtime payload remains covered separately. Independent bounded
source review passes; protected publication/install aggregate and platform acceptance
remain open. Candidate not installed or published.
| 2026-11-29 | Review `274865033b3e` (v5.5 reconciliation): decision unchanged — doctor continues checking search identity and smoke grounding separately from the validator. `scripts/installed-brain-health.mjs` added `doctorSmokeTarget()` (`5951a690`) for single-store (`ruvector`/dynamic) installs, while `bin/install.mjs` added v5.4/v5.5 enterprise/hosted checks and POSIX installer parity without weakening doctor smoke or validator checks. | Reviewed `git diff c5833009..HEAD` across `scripts/installed-brain-health.mjs`, `bin/install.mjs`, and `tests/unit/installed-brain-health.test.mjs`. |
| 2026-10-25 | Review `5feea3fb9d15` (4.7.21): decision unchanged; installed search identity and smoke evidence are still checked separately from the validator, and `scripts/installed-brain-health.mjs` did not move. `bin/install.mjs` moved for Codex hook trust and app-server reload (#492), Grok reporting (#301), `--clean --archive` (#335), the per-project Claude install report (#420 item 4), real hook counts (#400) and the entry-point helper; the doctor gains two advisory lines (Grok, per-project installs) that never fail the verdict. | Reviewed the `bin/install.mjs` diff 320b778b..63ca7c0d. |
| 2026-10-24 | Review `6b4b80ed16af` (4.7.18): decision unchanged. `bin/install.mjs` moved | The changes are in Codex host wiring (snapshot retry/repair), the host-sync failure reason and an early refusal for a stale source checkout; none touches installed search identity, worker readiness or the KB path a search opens. Source: `bin/install.mjs`. |
| 2026-09-27 | Currency review: decision unchanged. Motion: this session's own install.mjs fixes (macOS doctor-smoke deadline, serverDependencies parsing, corpus-currency verdict consolidation) -- exactly the installed-search-identity-health machinery this ADR governs, being repaired, not redesigned. | Reviewed `scripts/installed-brain-health.mjs`, `bin/install.mjs`, `tests/unit/installed-brain-health.test.mjs` against the commits listed above; reviewed_digest 521b3360b4a5. |

| Date | Change | Evidence |
|---|---|---|
| 2026-09-19 | Extended byte consistency to transitive runtime helpers listed by the archive. | `scripts/installed-brain-health.mjs` reuses `scripts/approved-runtime.mjs` runtime classification; helper-byte tampering regression. |
| 2026-09-19 | Added installed archive-manifest equality checks for the four search entrypoints. | `scripts/installed-brain-health.mjs`, `tests/unit/installed-brain-health.test.mjs`; unchanged-version code drift must fail. |
| 2026-09-19 | Implemented separate installed identity and smoke-evidence diagnostics; release authentication remains outside this helper. | `scripts/installed-brain-health.mjs`, `bin/install.mjs`, `tests/unit/installed-brain-health.test.mjs`; focused tests passed, public qualification pending. |
| 2026-09-20 | Replaced the broad health smoke with a named, bounded manifest lookup after the old query entered costly corpus fallback. Candidate run against the installed 4.3.22 cache returned the expected package manifest in 6.1s using one repo and dense pool 8; exact-identifier rescue can add candidates beyond that pool. Release/install qualification remains pending. | `scripts/installed-brain-health.mjs`, `bin/install.mjs`, `tests/unit/installed-brain-health.test.mjs`; exact invocation and result recorded in the 2026-09-20 repair session. |
