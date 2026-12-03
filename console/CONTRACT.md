Updated: 2026-12-02 14:05:00 EST | Version 5.5.3
Created: 2026-07-15
**Status**: Accepted

# Onboarding Console — API + data contract (v1)

Reconciled to code: 2026-12-02 against `scripts/onboarding-console.mjs` and `scripts/console-mission-control.mjs`.
The single source of truth both the backend (`scripts/onboarding-console.mjs`) and the
frontend (`console/index.html` + `app.js` + `style.css` + `mission-control.js` + `command-deck.js`) build against. Implements ADR-0013
and DDD-0002. **The ordering is the design: Mirror → Explain → Recommend → (consent) Apply → Undo.**

The server binds `127.0.0.1` only and mints a random `token` per launch. Every mutating request
must echo the token. The page receives the token inlined at render time (`window.__CONSOLE_TOKEN__`).
A GET with a wrong/absent token still serves read-only state; a POST with a wrong token is `403`.

---

## Coordinated developer updates

`GET /api/suite-update` reads the installed coordinator's canonical policy, latest receipt,
and shared ownership lock on every request. It never starts an update or writes a policy.
The same live `suiteUpdate` field decorates `/api/state` and `/api/activity`; it is not persisted
inside their heavier measurement caches.

The response distinguishes `never-run`, `running`, `succeeded`, `failed`, `interrupted`,
`checked`, and `unavailable`. A scheduled job or a saved setting cannot prove a completed run.
A check-only receipt cannot prove an apply. The public card shows the saved release policy and
scope; Latest is recommended, Alpha uses published Ruv alpha tags with Latest fallback, and
other providers retain their release policies. Newer installed versions remain preserved.

`POST /api/suite-update` requires the existing per-launch token and rejects a supplied Origin
that differs from this loopback server. The body contains only `channel: "latest" | "alpha"`.
An explicit **Keep all tools updated** click saves that channel and opts existing installations
into scope `all`, including supported Homebrew, uv, Cargo, and native inventories. It enables the
existing canonical nightly job through the same installer scheduler adapter, verifies enforcement,
mirrors the nightly choice, and then runs one immediate update. Reads never enroll a scheduler. It preserves
cleanup and managed-callback preferences, never installs a missing provider, and never changes
project dependencies. An invalid channel or non-idle shared lock returns a refusal before
policy mutation or child execution.

The server starts the shipped coordinator with its own Node interpreter, a fixed user-home
working directory and explicit Brain home. The coordinator acquires the shared lock. The adapter
records an asynchronous launch receipt and accepts success only from a completed apply receipt
matching the child's PID, exact coordinator source hash, and complete five-module execution snapshot. Activity polls this live read model;
launch failure, interrupted execution, and a failed provider are distinct from success.

The nightly Settings control uses the same coordinator through the installer's existing scheduler
adapter. Schedule enforcement and the last completed receipt remain separate measured facts.

## Refresh settlement

A fresh state response is painted directly from the snapshot that satisfied the freshness poller;
no second fetch can substitute an older or withdrawn state. Stack, capability, and memory cards
keep waiting when their own cache is warming or stale. Each fresh recommendation source replaces
its previous source snapshot, so resolved proposals disappear and changed evidence is repainted.
The header describes the machine reading's age, without claiming all independent cards finished.
A forced refresh during an active measurement queues one follow-up in the same project scope.
While it waits, caches from the earlier writer remain stale. When that writer exits, its late
snapshots are withdrawn before the follow-up begins, so a pre-mutation scan cannot settle a
post-mutation request. Repeated requests coalesce into that one follow-up.

## GET `/api/state` — fast sections (no network)

Returns in well under a second. `memory.fleet` is **`null` here by design** — scanning every memory
store on the machine costs ~90ms each and a real machine has 100+, which is far too slow to sit in
front of the page's first paint. The fleet arrives separately from `GET /api/memory`.

`GET /api/state?fast=1` replays the last good gather from disk (~3ms) so a repeat load paints
instantly, then the live call replaces it. The cached copy never contains `token` — that is minted
per server run and spliced in on read.

```jsonc
{
  "token": "…",
  "generatedAt": "2026-07-14T…Z",
  "host": { "user": "stuartkerr", "platform": "darwin", "node": "v22…", "npmPrefix": "~/.npm-global" },
  "sections": {
    "wiring": {
      "summary": { "npx": 190, "global": 12, "mcp": 6, "plugin": 5, "projectsWithNpx": 16 },
      "sites": [
        { "scope": "project", "project": "ruvnet-brain", "file": ".claude/settings.json",
          "event": "PreToolUse", "matcher": "Bash", "spec": "npx @claude-flow/cli@latest hooks …",
          "mechanism": "NPX" }
      ]
    },
    "memory": {
      "fleet": [
        { "name": "ruvnet-brain", "total": 1023, "embedded": 1021, "coverPct": 99.8,
          "patterns": 456, "learns": true, "findings": [] }
      ],
      "health": {
        "project": "ruvnet-brain", "score": 92, "summary": "learns; recall-quality not probed",
        "dimensions": [
          { "key": "liveness", "label": "Liveness", "status": "ok",
            "detail": "store→search round-trip works on the live path", "deduction": 0 },
          { "key": "coverage", "label": "Coverage", "status": "ok", "detail": "checkpoint present, <1d old", "deduction": 0 },
          { "key": "recallQuality", "label": "Recall quality", "status": "notTested",
            "detail": "no embedding round-trip run this session", "deduction": 0 },
          { "key": "compactionSurvival", "label": "Compaction survival", "status": "ok",
            "detail": "PreCompact snapshot present", "deduction": 0 },
          { "key": "sessionSurfacing", "label": "Session surfacing", "status": "ok",
            "detail": "SessionStart hook surfaces state", "deduction": 0 }
        ],
        "notTested": ["recallQuality"]
      }
    },
    "savings": {
      "totals": { "count": 3, "usdSaved": 0.42, "msSaved": 18400 },   // null ⇒ render "nothing measured yet"
      "note": "receipts only — no modelled or projected savings",
      "receipts": [
        { "at": "2026-07-13T…Z", "capability": "model-routing", "task": "…",
          "chosenTier": "haiku", "baselineTier": "opus", "measuredMs": 4200, "measuredUsd": 0.14 }
      ]
    },
    "config": {
      "path": "~/.claude/ruvnet-brain/config.json",
      "exists": true,
      "values": { "openrouterKey": true, "nightly": true, "routing": "auto", "qeFleet": false },
      "schema": [
        { "key": "openrouterKey", "label": "OpenRouter API key", "type": "secret",
          "help": "Unlocks cheap-model routing + the self-improvement loop", "secret": true },
        { "key": "nightly", "label": "Nightly brain refresh", "type": "bool",
          "help": "Rebuild the KB from pinned SHAs overnight" },
        { "key": "routing", "label": "Token-smart routing", "type": "enum",
          "options": ["auto", "off"], "help": "Route cheap tasks to smaller models" },
        { "key": "qeFleet", "label": "On-demand QE fleet", "type": "bool",
          "help": "Agentic-QE test fleet, spun up on request" }
      ]
    },
    "recommendations": [ /* Recommendation[] — non-stack, e.g. de-npx a project */ ]
  }
}
```

## GET `/api/memory` — the across-your-projects fleet scan (slow, ~7–10s)

```jsonc
{ "fleet": [ { "name": "ruvnet-brain", "total": 1023, "embedded": 1021, "coverPct": 99.8, … } ] }
```

Split out of `/api/state` so it cannot block first paint. The page renders memory health immediately
and merges this list into the same card once it lands.

## GET `/api/stack` — the network audit (slow, ~5–20s; page loads a skeleton first)

```jsonc
{
  "packages": [
    { "name": "ruflo", "installed": "3.30.2", "target": "3.30.2", "tag": "alpha", "state": "CURRENT" }
    // state ∈ CURRENT | BEHIND | AHEAD | BROKEN | UNRESOLVED
  ],
  "shadows": [
    { "name": "@ruvector/rvf", "version": "0.1.9", "global": "0.2.3", "dir": "~/.npm/_npx/…", "stale": true }
  ],
  "summary": { "total": 40, "behind": 0, "broken": 1, "ahead": 0, "current": 38, "shadows": 15, "stale": 15 },
  "recommendations": [ /* Recommendation[] — sync BEHIND, purge stale shadows */ ]
}
```

## Recommendation — the aggregate the whole page is built around

**A Recommendation CANNOT exist without non-empty `evidence`, a `cost`, and an `undo`.** The
backend factory throws otherwise (DDD invariant, schema-enforced). The UI must render all four.

```jsonc
{
  "id": "sync-stack",
  "title": "Sync 1 stale shadow of @ruvector/rvf",
  "rationale": "A second copy in the npx cache preempts your global binary and quietly serves 0.1.9.",
  "severity": "IMPORTANT",                       // INFO | SUGGESTED | IMPORTANT
  "touchesMachine": true,                        // ⇐ if true, the UI MUST show plainImpact + require an explicit confirm
  "plainImpact": "This removes an extra, out-of-date copy of a tool sitting in a temporary folder on your computer. Your main copy is newer and stays untouched. Nothing you use will stop working — the temporary copy rebuilds itself automatically the next time it's needed. Fully reversible.",
  "evidence": [ { "observed": "@ruvector/rvf@0.1.9 in ~/.npm/_npx while global is 0.2.3", "source": "stack-sync findShadows" } ],
  "cost": { "time": "~0s", "latency": "none", "usd": 0, "risk": "low" },
  "change": { "kind": "run-script", "human": "purge the stale npx shadow", "cmd": "node scripts/stack-sync.mjs --sync" },
  "undo":   { "kind": "restore-dir", "human": "npx re-resolves on next use; backup kept at <dir>.bak-<ts>" }
}
```

**`touchesMachine` and `plainImpact` are load-bearing.** `touchesMachine: false` means the action
only writes RuvNet-Brain's own settings file in your user folder and changes nothing about how your
computer runs other software (e.g. Save Settings). `touchesMachine: true` means it installs, removes,
or rewires something the rest of your system uses — those **must** render `plainImpact` (jargon-free,
says what happens + why it's safe + that it's reversible) and a distinct "this changes your computer"
confirm step before Apply is allowed. Write `plainImpact` for a smart person who has never heard of npx.

## POST `/api/apply` — the ONLY writer (consent-gated)

Request: `{ "token", "ids": ["sync-stack", …], "preStateHash": "…" }`
Behavior (DDD Change Plan invariants): **re-read the world**, abort with `worldMoved` if `preStateHash`
no longer matches, **record the inverse first**, back up every mutated file to `<file>.bak-<ts>`, then run.
Response: `{ "results": [ { "id", "ok", "undoToken", "log" } ] }`

## POST `/api/save-config` — save Settings at user level

Request: `{ "token", "values": { … } }` → writes `~/.claude/ruvnet-brain/config.json`
(backup first, undo recorded). Response: `{ "ok", "backup", "undoToken" }`

## POST `/api/undo` — reverse a prior apply/save

Request: `{ "token", "undoToken" }` → Response: `{ "ok", "log", "receipt" }`

## Receipts — what every click did (ADR-0013 amendment 2026-10-30)

Every mutating POST above (`/api/apply` per result, `/api/save-config`, `/api/save-advocacy`,
`/api/save-brain-power`, `/api/save-brain-profile`, `/api/undo`, `/api/set-lesson`, `/api/suite-update`)
adds a `receipt` to its response:

```jsonc
{ "id": "a1b2c3d4e5f6", "at": "2026-10-31T00:34:49.000Z", "action": "brain-power",
  "title": "Turn the brain off", "ok": true,
  "verdict": "changed",            // changed | no-change | unverified | failed — derived from before vs after
  "headline": "Turn the brain off — done. 2 things changed, read back from your machine.",
  "facts": [ { "fact": "Brain", "before": "on", "after": "off", "changed": true } ],
  "log": "…", "undoToken": null, "undoHow": "Flip the switch back on — that deletes the switch file." }
```

`before` and `after` are separate reads of the authoritative store, never the request echoed. A receipt
that says ok with nothing changed (and a change expected) is `unverified` and is rendered as NOT done.
A 403 records nothing. `/api/apply` accepts an optional `titles: { id: title }` used only for wording.

`GET /api/receipts` → `{ "receipts": [ …newest first, each with "undoUsed" ], "path" }`, read from
`~/.cache/ruvnet-brain/console-receipts.jsonl` (last 200 kept). The page renders it in "What your clicks
did" and beside each control (`console/receipts.js`), re-attached after any repaint.

---

## Additional live routes (`scripts/onboarding-console.mjs`)

### Read-only GET routes (no token required)

- `GET /`, `GET /scope`, `GET /tips`, `GET /universe`, `GET /tech`, `GET /story` — serve the console HTML surfaces (with per-launch `window.__CONSOLE_TOKEN__` injected into `index.html`) and `/assets/video/*` local range-streamed media.
- `GET /api/runtime` — active server runtime identity & PID/directory metadata (`503` while warming).
- `GET /api/capabilities` — cached per-project audit of installed Brain capabilities (`auditAll()`).
- `GET /api/activity` — recent session/audit activity decorated with `suiteUpdate: suiteUpdater.state()`.
- `GET /api/lessons` — live read of rules/lessons in force.
- `GET /api/trust` — evidence-backed trust summary and corpus freshness probe.
- `GET /api/scope` — live read-only listing of installed Brain scope from disk receipts.
- `GET /api/proactive?dir=<workspace-rel>&prompt=<text>` — read-only proactive recommendation preview confined to `cwd`.
- `GET /api/lifecycle?dir=<workspace-rel>` — reads cross-host `.swarm/lifecycle-latest.json` checkpoints confined to `cwd`.
- `GET /api/hygiene/scan?dir=<workspace-rel>` — scans codebase hygiene (`scanHygiene`) and Markdown timestamps/links (`auditMarkdownDocs`) confined to `cwd`.
- `GET /api/proof-of-life` — runs `detectProofOfLife()` verifying local stores, memory stores, and version consistency.
- `GET /api/routing-windows` — returns measured MetaHarness routing decisions, counts, and receipt-backed cost telemetry across `24h`, `7d`, `30d`, and `all` windows (`gatherRoutingWindows()`).
- `GET /api/living-sources` — enumerates live knowledge stores (`x-ruv-io`, `agentics-friday-talks`, `ruv-gists`, `ruv-linkedin`) with file sizes and sampled items.
- `GET /api/update-inventory` — non-mutating inventory of editors, CLIs/MCPs, nightly scheduler state, and `answerBank` stats (`goldEntries: 104`, `questionEntries: 1000`, `totalVerifiedExplainers: 1104`).
- `GET /api/whats-new` — curated recent RuvNet repos and buried crates grounded from `data/whats-new.json`.
- `GET /api/ask-story?q=<text>` — plain-English query router mapped to flagship Story Universe topics and local `.meta.json` citations.

### Token- & Origin-guarded POST routes (require per-launch `token` + loopback Origin)

- `POST /api/ask-brain` (alias `POST /api/ask`) — 3-tier `$0` local Q&A handler (`answerAskBrain()`) returning `simple`/`builder`/`deep`, `svgDiagram`, `starterCommand`, enriched `citations`, and three `followUps` on every Gold Bank answer (the entry's own, or — for a concept answer that names none — the same concept's other answer shapes asked in plain English), or `honest-abstain` (`followUps: null`) when unsupported.
- `POST /api/update-check` — explicit, non-mutating upstream version check (`runUpdateCheckNow()`).
- `POST /api/feedback` — appends local feedback to `feedback-submissions.jsonl` and returns a pre-filled GitHub Issue link (`recordFeedback()`).
- `POST /api/save-advocacy` (alias `POST /api/save-user-settings`) — persists user proactivity level (`Off` / `Low` / `High`) with receipt.
- `POST /api/save-brain-power` — toggles Brain active/passive sentinel state with before/after receipt.
- `POST /api/save-brain-profile` — applies the selected Brain profile preset with before/after receipt.
- `POST /api/refresh` — expires cached `STATE_CACHE`, `STACK_CACHE`, `MEMORY_CACHE`, `CAPABILITY_CACHE` and kicks a detached refresh child.
- `POST /api/set-lesson` — toggles or edits a learned lesson rule with before/after receipt.
- `POST /api/heal-problem` — repairs `version-sync` or `agentdb-fleet` proof-of-life findings with receipt and optional undo token.
- `POST /api/tts` — local-env ElevenLabs proxy (`ELEVENLABS_API_KEY`); fails closed (`503`) if unconfigured.
- `POST /api/lifecycle/checkpoint` — records a cross-host lifecycle checkpoint confined to `cwd`.
- `POST /api/hygiene/docs` — dry-run or `--apply` Markdown timestamp sync (`syncMarkdownDocs()`) confined to `cwd`.
- `POST /api/hygiene/clean` — dry-run or `--apply` safe hygiene cleanup (`cleanHygiene()`) confined to `cwd`.
- `POST /api/runtime/shutdown` — requires internal `controlToken` to gracefully close the active server instance.

## Section order on the page (progressive disclosure — each collapsible, each independently useful)

1. **Your stack** — installed / current / duplicated / broken (from `/api/stack`)
2. **How it's wired** — npx vs global, where (from wiring)
3. **What we'd suggest** — the Recommendation cards (evidence · cost · undo · Apply/Skip)
4. **Is your memory actually working?** — the 0–100 health score with named deductions
5. **MetaHarness / Agentic-QE savings** — receipts only, or an honest "nothing measured yet"
6. **Settings** — the editable form, one **Save** button, writes at user level

## Design law (from ADR-0013)
- Read-only by default. Opening the page changes nothing.
- Existing choices are data, not errors. `AHEAD` is legal. `NPX` is shown with its tradeoff, never labelled "wrong".
- Every number traces to a receipt or an observation. No "up to 90%". No estimates.
- Nothing above `SUGGESTED` severity for anything not measured on THIS machine.
