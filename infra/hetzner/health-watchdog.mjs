#!/usr/bin/env node
// infra/hetzner/health-watchdog.mjs — Self-healing Hetzner MCP server watchdog.
// Runs every 2 minutes via ruvnet-health-watchdog.timer:
//   1. Checks /livez, /readyz, and /freshness on the local frontend (127.0.0.1:8787).
//   2. If /readyz fails, attempts ONE bounded self-heal restart of the active worker slot
//      (ruvnet-mcp-worker@<slot>) and re-probes /readyz before paging ntfy.
//   3. If /freshness exceeds 36h, triggers a corpus-pull check and pages ntfy if still stale.
//   4. Checks disk usage on /var/lib/ruvnet-brain (>85% warning, >92% urgent ntfy).

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sendNtfyAlert, checkFreshness, DEFAULT_DATA_DIR, DEFAULT_FRESHNESS_MAX_AGE_MS } from './corpus-pull.mjs';

export async function probeJson(url, { fetchFn = globalThis.fetch, timeoutMs = 5000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { signal: controller.signal });
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    return { ok: res.ok, status: res.status, body };
  } catch (err) {
    return { ok: false, status: 0, error: String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

export function readActiveSlot(dataDir = DEFAULT_DATA_DIR) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
    if (raw?.currentSlot === 'blue' || raw?.currentSlot === 'green') return raw.currentSlot;
  } catch { /* fall through */ }
  return 'blue';
}

export async function runWatchdogCheck({
  baseUrl = process.env.RUVNET_FRONTEND_URL || 'http://127.0.0.1:8787',
  dataDir = process.env.RUVNET_DATA_DIR || DEFAULT_DATA_DIR,
  ntfyTarget = process.env.RUVNET_NTFY_URL || process.env.NTFY_TOPIC || '',
  maxAgeMs = DEFAULT_FRESHNESS_MAX_AGE_MS,
  fetchFn = globalThis.fetch,
  restartServiceFn = (unit) => execFileSync('systemctl', ['restart', unit], { stdio: 'ignore', timeout: 15000 }),
  nowMs = Date.now(),
} = {}) {
  const base = baseUrl.replace(/\/$/, '');
  const actions = [];
  const alerts = [];

  const livez = await probeJson(`${base}/livez`, { fetchFn });
  if (!livez.ok) {
    actions.push('restart:ruvnet-mcp-frontend.service');
    let healed = false;
    try {
      await restartServiceFn('ruvnet-mcp-frontend.service');
      const retry = await probeJson(`${base}/livez`, { fetchFn });
      healed = retry.ok;
    } catch { healed = false; }
    if (!healed) {
      const msg = `Frontend /livez failed (${livez.error || `HTTP ${livez.status}`}) and self-heal restart did not recover.`;
      alerts.push(msg);
      if (ntfyTarget) {
        await sendNtfyAlert(ntfyTarget, {
          title: 'RuvNet Brain Hosted MCP DOWN',
          message: msg,
          priority: 'urgent',
          tags: ['rotating_light', 'skull'],
          fetchFn,
        });
      }
      return { ok: false, healed: false, livez, readyz: null, freshness: null, actions, alerts };
    }
  }

  let readyz = await probeJson(`${base}/readyz`, { fetchFn });
  let healed = false;
  if (!readyz.ok) {
    const slot = readActiveSlot(dataDir);
    const unit = `ruvnet-mcp-worker@${slot}.service`;
    actions.push(`restart:${unit}`);
    try {
      await restartServiceFn(unit);
      readyz = await probeJson(`${base}/readyz`, { fetchFn });
      healed = readyz.ok;
    } catch { healed = false; }
    if (!readyz.ok) {
      const msg = `Worker /readyz failed (${readyz.error || `HTTP ${readyz.status}`}); auto-restart of ${unit} did not recover.`;
      alerts.push(msg);
      if (ntfyTarget) {
        await sendNtfyAlert(ntfyTarget, {
          title: 'RuvNet Brain Worker Unhealthy',
          message: msg,
          priority: 'high',
          tags: ['warning'],
          fetchFn,
        });
      }
    }
  }

  const freshnessRes = await probeJson(`${base}/freshness`, { fetchFn });
  let freshness = { ok: true, stale: false, ageHours: 0 };
  if (freshnessRes.ok && freshnessRes.body?.builtAt) {
    freshness = await checkFreshness(freshnessRes.body.builtAt, {
      maxAgeMs,
      nowMs,
      ntfyTarget,
      fetchImpl: fetchFn,
      stateDir: dataDir,
    });
    if (freshness.stale) {
      alerts.push(`Corpus is stale (${freshness.ageHours}h old; limit ${Math.round(maxAgeMs / 3600000)}h).`);
    }
  }

  const ok = Boolean(readyz.ok && !freshness.stale && alerts.length === 0);
  return { ok, healed, livez, readyz, freshness, actions, alerts };
}

const isDirect = import.meta.url === `file://${process.argv[1]}`;
if (isDirect) {
  const result = await runWatchdogCheck();
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}
