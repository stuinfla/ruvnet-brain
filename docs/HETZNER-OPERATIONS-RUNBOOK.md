Updated: 2026-11-29 06:45:00 EST | Version 5.5.0 — Hetzner Cloud Hosted MCP Operations Runbook

# Hetzner Cloud Hosted MCP Operations Runbook

Production runbook for the public read-only hosted RuvNet Brain MCP endpoint at `https://ruvnet-brain.isovision.ai`.

---

## 1. Architecture Overview

| Component | Spec / Binding | Notes |
| --- | --- | --- |
| **Compute** | Hetzner Cloud **CPX31** (4 vCPU, 8 GB RAM, 160 GB NVMe, 3 TB/mo traffic, ~$15/mo) | Ubuntu 24.04 LTS + 4 GB swapfile + `unattended-upgrades` |
| **Upgrade Trigger** | Worker RSS **> 3.2 GB per slot** → resize to **CPX41** (8 vCPU, 16 GB RAM) | Enforced via `MemoryMax=3.2G` and `OOMScoreAdjust=+500` on `ruvnet-mcp-worker@.service` |
| **TLS & Edge** | **Caddy** (`infra/hetzner/Caddyfile`) | Auto-TLS for `ruvnet-brain.isovision.ai`, `reverse_proxy 127.0.0.1:8787`, `flush_interval -1` for SSE |
| **Frontend** | `ruvnet-mcp-frontend.service` (`127.0.0.1:8787`, `/opt/ruvnet-brain/kb/hosted-frontend.mjs`) | Unprivileged `ruvnet` user, routes MCP Streamable HTTP/SSE over `/var/lib/ruvnet-brain/run/worker-current.sock` |
| **Corpus Workers** | `ruvnet-mcp-worker@blue.service` & `ruvnet-mcp-worker@green.service` (`/opt/ruvnet-brain/kb/hosted-worker.mjs`) | `--socket /var/lib/ruvnet-brain/run/worker-%i.sock --kb-dir /var/lib/ruvnet-brain/slots/%i`, `ReadOnlyPaths=/`, `ReadWritePaths=/var/lib/ruvnet-brain/run`, `IPAddressDeny=any`, `IPAddressAllow=localhost`, `ProtectSystem=strict`, `NoNewPrivileges=yes`, `PrivateTmp=yes` |
| **Updater** | `ruvnet-corpus-pull.timer` (5-minute poll) → `ruvnet-corpus-pull.service` | Runs `flock`-guarded `infra/hetzner/corpus-pull.mjs` as `root` with ETag `If-None-Match` caching |
| **Network** | UFW default-deny incoming | Only `80/tcp` and `443/tcp` open publicly; SSH allowed **only** on `tailscale0` |

### Blue/Green Slot Layout (`/var/lib/ruvnet-brain`)

`/var/lib/ruvnet-brain`, `staging/`, `slots/`, `state.json`, and `bad-tags.json` are `root:root` (`0755`) so unprivileged `ruvnet` workers can read slots (`0755`/`0644`) but cannot mutate staging, symlinks, or updater state. Only `/var/lib/ruvnet-brain/run` is `ruvnet:ruvnet` (`0755`).

```text
/var/lib/ruvnet-brain/             # root:root 0755
├── current -> slots/blue          # Atomically flipped via symlink + rename(2)
├── staging/                       # root:root 0755 — verified zip staging
├── slots/                         # root:root 0755
│   ├── blue/                      # Extracted verified corpus slot A
│   └── green/                     # Extracted verified corpus slot B
├── run/                           # ruvnet:ruvnet 0755
│   ├── worker-blue.sock           # Unix domain socket for blue worker
│   ├── worker-green.sock          # Unix domain socket for green worker
│   └── worker-current.sock -> /var/lib/ruvnet-brain/run/worker-blue.sock
├── state.json                     # { currentSlot, currentGen, currentTag, builtAt, updatedAt }
├── bad-tags.json                  # Persistent denylist of post-auth failed release tags
├── etag.txt                       # Cached GitHub Releases ETag for 304 fast-exit
└── pull.lock                      # Atomic lockfile with stale-PID recovery
```

---

## 2. Zero-CI-Credential Pull-Only Security Model

The Hetzner server holds **zero GitHub tokens, zero SSH deploy keys, and zero CI write credentials**. GitHub Actions never pushes to the server and has no inbound network path to it.

Every 5 minutes, `ruvnet-corpus-pull.timer` pulls public release artifacts and enforces seven gates before traffic ever touches a new slot:

1. **ETag `If-None-Match` fast-path** — HTTP `304 Not Modified` exits immediately with zero downloads.
2. **Ed25519 signature verification** — verifies `corpus-manifest.json.sig` against the pinned public key at `/etc/ruvnet-brain/corpus-signing.pub.pem`. Forged or unauthenticated manifests abort immediately and fire an urgent `ntfy` alert **without** writing to `bad-tags.json` (preventing unauthenticated denylist poisoning DoS).
3. **Persistent `bad-tags.json` denylist** — any previously authenticated release tag that failed post-auth checks (private-store fence, SHA-256 mismatch, or smoke probe) is skipped without re-downloading, eliminating rollback flap loops.
4. **Strict monotonic generation check (`newGen > currentGen`)** — blocks replay and silent downgrade attacks unless an operator explicitly passes `--allow-rollback`.
5. **Private-store fence** — rejects any manifest containing `privateStores` / `PRIVATE_STORES` or any store name matching private patterns (`cognitum-api`, `cognitum-seed`, `cognitum-spoton`, `cognitum-trader*`, `cognitum-platform-docs`, `cognitum-v0-appliance`, `ruv-meetings`, `private-*`).
6. **SHA-256 archive integrity** — verifies the downloaded zip digest matches `manifest.zipSha256` before extracting to the inactive slot.
7. **Inactive-slot Unix-socket JSON-RPC smoke probe** — warms the inactive worker and sends newline-delimited JSON-RPC `health` and `search_ruvnet` probes over `/var/lib/ruvnet-brain/run/worker-<slot>.sock` before atomically flipping both `/var/lib/ruvnet-brain/current` and `/var/lib/ruvnet-brain/run/worker-current.sock`, signaling `SIGHUP` to `ruvnet-mcp-frontend.service`, and persisting `state.json`.

---

## 3. Five Copy-Paste Emergency Commands

Connect over Tailscale SSH (`ssh root@brain-hetzner`) and run as needed:

### 1. Check Health (`/livez`, `/readyz`, `/freshness`)

```bash
for ep in livez readyz freshness; do
  echo "=== /$ep ==="
  curl -fsS -w "\nHTTP %{http_code}\n" "https://ruvnet-brain.isovision.ai/$ep"
done && cat /var/lib/ruvnet-brain/state.json
```

### 2. Tail Systemd Logs (Frontend, Active Worker, Pull Updater)

```bash
journalctl -u ruvnet-mcp-frontend.service \
  -u 'ruvnet-mcp-worker@*.service' \
  -u ruvnet-corpus-pull.service \
  -n 100 -f
```

### 3. Force a Verified Corpus Pull Now

```bash
sudo systemctl start ruvnet-corpus-pull.service && \
  journalctl -u ruvnet-corpus-pull.service -n 40 --no-pager
```

### 4. Manual Rollback (Explicit `--allow-rollback` Override)

Use this when a bad release passed smoke probing and must be rolled back to a known-good signed release tag (`<GOOD_TAG>`):

```bash
GOOD_TAG="corpus-v5.5.0-known-good"
sudo /usr/bin/node /opt/ruvnet-brain/infra/hetzner/corpus-pull.mjs \
  --allow-rollback \
  --manifest-url "https://github.com/stuinfla/ruvnet-brain/releases/download/${GOOD_TAG}/corpus-manifest.json"
```

### 5. Full Server Rebuild (< 10 Minutes from Fresh Ubuntu 24.04 CPX31)

```bash
git clone https://github.com/stuinfla/ruvnet-brain.git /opt/ruvnet-brain && \
  sudo bash /opt/ruvnet-brain/infra/hetzner/bootstrap.sh && \
  sudo tailscale up --ssh && \
  sudo bash /opt/ruvnet-brain/infra/hetzner/bootstrap.sh && \
  sudo install -m 0644 /root/corpus-signing.pub.pem /etc/ruvnet-brain/corpus-signing.pub.pem && \
  sudo systemctl start ruvnet-corpus-pull.service && \
  sudo systemctl restart ruvnet-mcp-frontend.service
```

---

## 4. Cold Rollback Behavior & `ntfy` Early-Warning Alerts

### Honest 25–40s Cold Rollback Window

- **Automatic bad-release protection (0s downtime):** When a new release fails signature verification, private-store fencing, SHA-256 verification, or the inactive-slot smoke probe, the active slot is **never touched** — zero user-visible downtime occurs.
- **Manual cold rollback (25–40s window):** On CPX31 (8 GB RAM), keeping only the active worker resident leaves safe headroom below the 3.2 GB/slot cap. During an explicit manual rollback (`--allow-rollback`) or cold worker restart after an OOM event, reloading the RVF HNSW indexes and SQLite stores into the target slot takes **25–40 seconds**. During that window `/livez` stays `200 OK` while `/readyz` returns `503 Service Unavailable` so clients retry cleanly.

### `ntfy` Early-Warning Alerts

Configure `RUVNET_NTFY_URL` in `/etc/ruvnet-brain/env`. `corpus-pull.mjs` fires immediate `ntfy` notifications on:

| Trigger | Priority | Meaning & Operator Action |
| --- | --- | --- |
| **Forged / invalid Ed25519 signature** | `urgent` | Possible release tampering or key rotation mismatch. Active slot unchanged and `bad-tags.json` is NOT poisoned; inspect GitHub Release assets immediately. |
| **Private-store fence tripped** | `urgent` | A private store name appeared in a public manifest. Active slot unchanged; investigate `scripts/build-bundle.mjs` immediately. |
| **Archive SHA-256 mismatch** | `urgent` | Corrupted upload or partial release asset. Active slot unchanged; re-run nightly release build. |
| **Smoke probe failed** | `high` | New corpus failed Unix-socket JSON-RPC `health`/`search_ruvnet` on inactive slot. Tag recorded in `bad-tags.json` (no flap loop); inspect `journalctl -u ruvnet-mcp-worker@*`. |
| **Corpus stale (> 36 hours)** | `high` | `Date.now() - Date.parse(builtAt) > 36h`. Nightly corpus pipeline likely failed; check GitHub Actions and run Emergency Command #3 once fixed. |
