---
id: ADR-108
title: Hosted Read-Only MCP and Hetzner Production Infrastructure
status: Accepted
date: 2026-11-29
updated: 2026-11-29
impl: wired
authors: [Stuart Kerr, Antigravity]
tags: [hosted-mcp, hetzner, enterprise-policy, privacy, security, v5.5, blue-green, retrieval]
supersedes: [ADR-026, ADR-036, ADR-092]
relates: [ADR-054, ADR-055, ADR-085, ADR-086, ADR-103]
governs:
  - kb/hosted-worker.mjs
  - kb/hosted-frontend.mjs
  - plugin/mcp/hosted-proxy.mjs
  - plugin/scripts/enterprise-policy.mjs
  - infra/hetzner/*
  - scripts/hosted-quality-barrage.mjs
---

# ADR-108 — Hosted Read-Only MCP and Hetzner Production Infrastructure

**Status**: Accepted

**Related**: ADR-054, ADR-055, ADR-085, ADR-086, ADR-103

## Context

Prior releases shipped multi-gigabyte corpus bundles and local ONNX runtime models to every laptop, requiring long cold-start warmups and frequent client-side downloads. At the same time, enterprise users needed deterministic local/airgapped control, private stores (`kb/PRIVATE-STORES.json`) could never leave the user's machine, and the older telemetry (`ADR-036`), passthrough proxy trial (`ADR-026`), and unimplemented data-only split (`ADR-092`) drafts did not provide an operational production path.

v5.5 introduces a public, read-only hosted MCP endpoint at `https://ruvnet-brain.isovision.ai/mcp` backed by pull-only Hetzner infrastructure, paired with a fail-closed client thin proxy and enterprise policy layer so users get instant retrieval by default while retaining strict local, privacy, and airgapped guarantees.

## Decision

### 1. Hosted Read-Only Engine (`kb/hosted-worker.mjs`, `kb/hosted-frontend.mjs`)

- **`kb/hosted-worker.mjs`**: runs strictly in hosted read-only mode (`RUVNET_BRAIN_HOSTED=1`) over a Unix domain socket (`0600`). It exposes newline-delimited JSON-RPC methods (`health`, `freshness`, `search_ruvnet`, `shutdown`), fences out all private stores via `PRIVATE-STORES.json` and `filterHostedPublicRepos()` (returning empty results rather than falling back to unscoped search if all requested repos are rejected), filters passages through `guardPassages`, bounds RAM with `RUVNET_KB_LRU_MAX=12`, returns pure `buildReceipt` payloads without writing local `evidence.jsonl` or mutating model caches, and drains in-flight requests (`DEFAULT_DRAIN_TIMEOUT_MS = 30_000`) on `SIGTERM`/`SIGINT` or `shutdown`.
- **`kb/hosted-frontend.mjs`**: persistent non-blocking HTTP/SSE frontend serving `GET /livez`, `GET /readyz`, `GET /freshness`, `GET /mcp` (SSE keepalive), and `POST /mcp` (Streamable HTTP JSON-RPC `initialize`, `ping`, `tools/list`, `tools/call` for `search_ruvnet` with `readOnlyHint: true`). Protects workers with `heavySemaphore(1, { maxQueue: 32 })`, a bounded 256-entry / 5-min TTL LRU cache, zero-drop worker socket swapping (`swapWorker` + `SIGHUP` symlink reload with `45_000` ms drain), and buffered Upstash Redis counters (`rb:dau:<day>`, `rb:clients:<day>`, `rb:sources:<day>`, `rb:totals`) with HMAC-verified `X-Canary-Sig` / `X-Canary-Ts` canary exclusion.

### 2. Thin Proxy, Local Privacy, and Enterprise Governance (`plugin/mcp/hosted-proxy.mjs`, `plugin/scripts/enterprise-policy.mjs`)

`plugin/mcp/server.mjs` routes `search_ruvnet` through `resolveRoutingDecision()` in strict fail-closed precedence before any network I/O:

1. **Local off-switch (`brain-off`)**: checked first via `brainOffState()`; returns a zero-egress soft response (`ADR-054`).
2. **Enterprise & local mode**: `/etc/ruvnet-brain/policy.json` (overridable via `RUVNET_ENTERPRISE_POLICY_FILE`) always overrides `~/.config/ruvnet-brain/settings.json` (`mergeWithEnterprisePolicy`) and **fails closed** (`corpusMode: 'local'`, `advisorMode: 'read-only'`, `updatePolicy: 'manual'`, `airgapped: true`) if present on disk but unreadable or malformed. `airgapped: true` or `corpusMode: 'local'` keeps execution strictly local.
3. **Private-store fence**: `isPrivateStoreQuery()` detects `PRIVATE_STORES`, bundled/local `PRIVATE-STORES.json` names, and env overrides (`RUVNET_PRIVATE_STORES`) and routes locally with zero remote egress.
4. **Explicit-only hook fence**: `corpusMode: 'hosted-explicit-only'` blocks `source === 'hook'` remote calls using trusted hook provenance (`RUVNET_HOOK_SOURCE`, `RUVNET_HOOK_HOST`, `RUVNET_MCP_SOURCE=hook`) while permitting explicit user/agent calls.
5. **Isolated circuit breaker & Fourth Wall receipts**: `plugin/scripts/remote-circuit.mjs` applies `5m -> 1h -> 24h` backoff in `remote-circuit.json` (isolated from `hook-circuit.json`) and falls back locally when open. Successful hosted calls persist local receipts via `persistLocalGrounding()` into `evidence.jsonl` and `install-state.json` (`ADR-055` Fourth Wall).

### 3. Hetzner Pull-Only Blue/Green Infrastructure (`infra/hetzner/*`)

- **Edge & firewall**: `infra/hetzner/Caddyfile` terminates auto-TLS for `ruvnet-brain.isovision.ai` (with `ruvnetbrain.isovision.ai` and `brain.isovision.ai` 308 redirects) and reverse-proxies `127.0.0.1:8787` with `flush_interval -1` for SSE. `infra/hetzner/bootstrap.sh` enforces UFW default-deny incoming (`80/tcp`, `443/tcp` public only; SSH restricted to `tailscale0`), 4 GB swap, `unattended-upgrades`, and an unprivileged `ruvnet` system user.
- **Zero-CI-credential pull-only updates**: `ruvnet-corpus-pull.timer` (5-min) runs `flock`-guarded `infra/hetzner/corpus-pull.mjs`, which enforces ETag `304` fast-exit, Ed25519 signature verification over `corpus-manifest.json` (`scripts/build-corpus-manifest.mjs`), persistent `bad-tags.json` denylist, strict monotonic generation checks (`--allow-rollback` for manual overrides), private-store rejection, archive SHA-256 verification, and inactive-slot Unix-socket JSON-RPC `health`/`search_ruvnet` smoke probing before atomically flipping `current` / `worker-current.sock` and sending `SIGHUP` to `ruvnet-mcp-frontend.service`.
- **Worker isolation & self-healing**: `ruvnet-mcp-worker@.service` runs blue/green slots with `IPAddressDeny=any`, `IPAddressAllow=localhost`, `ReadOnlyPaths=/`, `ProtectSystem=strict`, `NoNewPrivileges=yes`, and `MemoryMax=3.2G`. `ruvnet-health-watchdog.timer` (2-min) runs `infra/hetzner/health-watchdog.mjs` to auto-restart an unhealthy frontend/worker once and alert via `ntfy` on unrecovered failures or stale (`>36h`) corpora.

### 4. Continuous Live Quality Gate (`scripts/hosted-quality-barrage.mjs`)

`scripts/hosted-quality-barrage.mjs` (wired to `npm run hosted:barrage` and biweekly `.github/workflows/hosted-quality-barrage.yml`) runs live `/livez` + `/readyz` checks, private-store zero-leak probes, and the sealed `data/retrieval-accuracy-oracle.json` barrage against `https://ruvnet-brain.isovision.ai/mcp`, alerting via `ntfy` on regression or any private leak.

## Principles Served and Traded

- **Serves**: P1/P2 (verifies the real public HTTPS endpoint via `hosted-quality-barrage.mjs`), P4 (user/enterprise `corpusMode` + fail-closed `/etc/ruvnet-brain/policy.json`), P6 (derived `/livez`, `/readyz`, `/freshness` endpoints), P7 (live caller wiring across `plugin/mcp/server.mjs`, systemd units, and CI), P8 (`brain-off` and automatic local circuit fallback).
- **Trades**: adds multi-component hosted infrastructure complexity compared to purely local bundles; bounded by pull-only zero-CI-credential isolation and local fallback.

## Consequences and Supersessions

- Supersedes **ADR-026** (Meta LLM Proxy passthrough trial replaced by `ADR-103` and the hosted/thin-proxy routing plane).
- Supersedes **ADR-036** (blocked client telemetry proposal replaced by server-side aggregate Upstash DAU/client/source counters with HMAC canary exclusion and zero user PII tracking).
- Supersedes **ADR-092** (proposed data-only split realized via signed blue/green corpus manifests pulled independently by `infra/hetzner/corpus-pull.mjs`).

## Currency log

| Date | What changed | Why (with referents) |
|---|---|---|
| 2026-11-29 | Recorded v5.5 Hosted Read-Only MCP, thin proxy/enterprise policy, Hetzner blue/green pull-only infra, and live quality barrage as Accepted. | Captures shipped v5.5 modules (`kb/hosted-worker.mjs`, `kb/hosted-frontend.mjs`, `plugin/mcp/hosted-proxy.mjs`, `plugin/scripts/enterprise-policy.mjs`, `infra/hetzner/corpus-pull.mjs`, `scripts/hosted-quality-barrage.mjs`) and closes `ADR-026`, `ADR-036`, and `ADR-092`. |
