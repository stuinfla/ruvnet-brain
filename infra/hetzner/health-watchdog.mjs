#!/usr/bin/env node
// infra/hetzner/health-watchdog.mjs — Self-healing Hetzner MCP server watchdog.
// Runs every 2 minutes via ruvnet-health-watchdog.timer:
//   1. Checks /livez, /readyz, and /freshness on the local frontend (127.0.0.1:8787).
//   2. Acquires pull.lock before any repair/failover so it can never race corpus-pull.mjs.
//   3. If /livez fails, restarts ruvnet-mcp-frontend.service (isolated from workers) and polls
//      /livez with bounded wait before paging.
//   4. If /readyz fails, prefers zero-downtime failover to the warm standby slot (probe standby ->
//      atomic symlink flip -> SIGHUP frontend reload -> verify /readyz -> persist state.json ->
//      non-blocking restart of unhealthy old slot), with automatic symlink rollback if reload fails.
//      Falls back to bounded restart + warmup poll of the active slot if standby is unavailable.
//   5. Deduplicates alerts with a 1h cooldown and sends ONE recovery notice once healthy again
//      (clearing alert state only after delivery succeeds).
//   6. Shares freshness-alert-state.json cooldown (6h) with corpus-pull.mjs so stale alerts never spam.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  acquireLock,
  releaseLock,
  sendNtfyAlert,
  checkFreshness,
  defaultSmokeProbe,
  DEFAULT_DATA_DIR,
  DEFAULT_FRESHNESS_MAX_AGE_MS,
  DEFAULT_LOCK_STALE_MS,
} from './corpus-pull.mjs';

export const DEFAULT_HEAL_WAIT_MS = 20_000;
export const DEFAULT_POLL_INTERVAL_MS = 500;
export const DEFAULT_ALERT_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function isCorpusPullActive(dataDir = DEFAULT_DATA_DIR, { nowMs = Date.now(), staleMs = DEFAULT_LOCK_STALE_MS, isPidAliveFn = isPidAlive } = {}) {
  const lockPath = path.join(dataDir, 'pull.lock');
  if (!fs.existsSync(lockPath)) return false;
  const existing = readJsonSafe(lockPath, null);
  if (!existing) {
    // Lock file just created (between openSync 'wx' and writeFileSync) — treat as active if < 10s old.
    try {
      const mtimeMs = fs.statSync(lockPath).mtimeMs;
      return (nowMs - mtimeMs) < 10_000;
    } catch {
      return false;
    }
  }
  const acquiredAtMs = existing.acquiredAt ? Date.parse(existing.acquiredAt) : NaN;
  if (!Number.isFinite(acquiredAtMs) || (nowMs - acquiredAtMs) > staleMs) return false;
  return Boolean(existing.pid && isPidAliveFn(existing.pid));
}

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

export async function waitForProbe(url, {
  fetchFn = globalThis.fetch,
  timeoutMs = 5000,
  waitMs = DEFAULT_HEAL_WAIT_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  const deadline = Date.now() + Math.max(0, waitMs);
  let last = await probeJson(url, { fetchFn, timeoutMs: Math.min(timeoutMs, Math.max(500, waitMs || timeoutMs)) });
  while (!last.ok && Date.now() < deadline) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleepFn(Math.min(pollIntervalMs, remaining));
    const left = Math.max(500, deadline - Date.now());
    last = await probeJson(url, { fetchFn, timeoutMs: Math.min(timeoutMs, left) });
  }
  return last;
}

export function readActiveSlot(dataDir = DEFAULT_DATA_DIR) {
  const raw = readJsonSafe(path.join(dataDir, 'state.json'), null);
  if (raw?.currentSlot === 'blue' || raw?.currentSlot === 'green') return raw.currentSlot;
  return 'blue';
}

export function standbySlotFor(slot) {
  return slot === 'blue' ? 'green' : 'blue';
}

function atomicSymlink(target, linkPath) {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  const tmpLink = `${linkPath}.next.${process.pid}.${Date.now()}`;
  try { fs.unlinkSync(tmpLink); } catch { /* ignore */ }
  fs.symlinkSync(target, tmpLink);
  fs.renameSync(tmpLink, linkPath);
}

export function flipSlotSymlinks(dataDir, nextSlot) {
  const nextSlotDir = path.join(dataDir, 'slots', nextSlot);
  if (!fs.existsSync(nextSlotDir)) {
    throw new Error(`standby slot directory missing: ${nextSlotDir}`);
  }
  const runDir = path.join(dataDir, 'run');
  const nextSocket = path.join(runDir, `worker-${nextSlot}.sock`);
  atomicSymlink(nextSocket, path.join(runDir, 'worker-current.sock'));
  atomicSymlink(path.join('slots', nextSlot), path.join(dataDir, 'current'));
}

export function persistFailoverState(dataDir, nextSlot, { nowMs = Date.now() } = {}) {
  const slotDir = path.join(dataDir, 'slots', nextSlot);
  const manifest = readJsonSafe(path.join(slotDir, 'manifest.json'), null);
  const source = readJsonSafe(path.join(slotDir, 'SOURCE.json'), null);
  const statePath = path.join(dataDir, 'state.json');
  const prev = readJsonSafe(statePath, {});
  const gen = Number.isInteger(manifest?.gen) ? manifest.gen : 0;
  const tag = manifest?.tag || source?.corpusReleaseTag || source?.releaseTag || prev.currentTag || null;
  const builtAt = manifest?.builtAt || source?.builtUtc || source?.builtAt || prev.builtAt || null;
  writeJsonAtomic(statePath, {
    ...prev,
    currentSlot: nextSlot,
    currentGen: gen,
    currentTag: tag,
    builtAt,
    failoverAt: new Date(nowMs).toISOString(),
  });
}

async function emitDedupedAlert(dataDir, kind, ntfyTarget, payload, {
  nowMs = Date.now(),
  cooldownMs = DEFAULT_ALERT_COOLDOWN_MS,
  fetchFn = globalThis.fetch,
} = {}) {
  if (!ntfyTarget) return { sent: false, suppressed: false };
  const statePath = path.join(dataDir, 'watchdog-alert-state.json');
  const prev = readJsonSafe(statePath, null);
  if (prev && prev.kind === kind && (nowMs - Number(prev.lastAlertMs || 0)) < cooldownMs) {
    return { sent: false, suppressed: true };
  }
  const res = await sendNtfyAlert(ntfyTarget, { ...payload, fetchImpl: fetchFn });
  if (res.sent) {
    try {
      writeJsonAtomic(statePath, {
        kind,
        sinceMs: prev?.kind === kind && Number.isFinite(prev.sinceMs) ? prev.sinceMs : nowMs,
        lastAlertMs: nowMs,
        title: payload.title,
      });
    } catch { /* best-effort */ }
  }
  return { sent: Boolean(res.sent), suppressed: false };
}

async function clearAndNotifyRecovery(dataDir, ntfyTarget, {
  nowMs = Date.now(),
  fetchFn = globalThis.fetch,
  detail = 'Hosted MCP search is healthy again.',
} = {}) {
  const statePath = path.join(dataDir, 'watchdog-alert-state.json');
  const prev = readJsonSafe(statePath, null);
  if (!prev) return false;
  if (!ntfyTarget) {
    try { fs.unlinkSync(statePath); } catch { /* ignore */ }
    return false;
  }
  const downMin = Number.isFinite(prev.sinceMs) ? Math.max(1, Math.round((nowMs - prev.sinceMs) / 60_000)) : null;
  const res = await sendNtfyAlert(ntfyTarget, {
    title: 'Recovered: RuvNet Brain Hosted MCP healthy',
    message: downMin ? `${detail} (was degraded ~${downMin}m).` : detail,
    priority: 'default',
    tags: ['white_check_mark'],
    fetchImpl: fetchFn,
  });
  if (res.sent) {
    try { fs.unlinkSync(statePath); } catch { /* ignore */ }
  }
  return Boolean(res.sent);
}

export async function runWatchdogCheck({
  baseUrl = process.env.RUVNET_FRONTEND_URL || 'http://127.0.0.1:8787',
  dataDir = process.env.RUVNET_DATA_DIR || DEFAULT_DATA_DIR,
  ntfyTarget = process.env.RUVNET_NTFY_URL || process.env.NTFY_TOPIC || '',
  maxAgeMs = DEFAULT_FRESHNESS_MAX_AGE_MS,
  healWaitMs = DEFAULT_HEAL_WAIT_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  alertCooldownMs = DEFAULT_ALERT_COOLDOWN_MS,
  fetchFn = globalThis.fetch,
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
  restartServiceFn = (unit, { noBlock = false } = {}) => execFileSync(
    'systemctl',
    noBlock ? ['--no-block', 'restart', unit] : ['restart', unit],
    { stdio: 'ignore', timeout: 25_000 },
  ),
  reloadFrontendFn = () => execFileSync('systemctl', ['reload', 'ruvnet-mcp-frontend.service'], { stdio: 'ignore', timeout: 10_000 }),
  probeSlotFn = ({ slot, dataDir: dir }) => defaultSmokeProbe({ slot, dataDir: dir, timeoutMs: 10_000 }),
  isPidAliveFn = isPidAlive,
  nowMs = Date.now(),
} = {}) {
  const base = baseUrl.replace(/\/$/, '');
  const actions = [];
  const alerts = [];

  if (isCorpusPullActive(dataDir, { nowMs, isPidAliveFn })) {
    return {
      ok: true,
      healed: false,
      skipped: 'corpus-pull-in-progress',
      livez: null,
      readyz: null,
      freshness: null,
      actions,
      alerts,
    };
  }

  let healed = false;
  let livez = await probeJson(`${base}/livez`, { fetchFn });
  let readyz = livez.ok ? await probeJson(`${base}/readyz`, { fetchFn }) : null;

  // Only acquire pull.lock when a repair/failover is actually needed, eliminating TOCTOU with corpus-pull.mjs.
  if (!livez.ok || !readyz?.ok) {
    const lockPath = path.join(dataDir, 'pull.lock');
    const lock = acquireLock(lockPath, { nowMs });
    if (!lock.acquired) {
      return {
        ok: true,
        healed: false,
        skipped: 'corpus-pull-in-progress',
        livez,
        readyz,
        freshness: null,
        actions,
        alerts,
      };
    }

    try {
      if (!livez.ok) {
        actions.push('restart:ruvnet-mcp-frontend.service');
        try {
          await restartServiceFn('ruvnet-mcp-frontend.service');
          livez = await waitForProbe(`${base}/livez`, { fetchFn, waitMs: healWaitMs, pollIntervalMs, sleepFn });
          healed = livez.ok;
        } catch {
          healed = false;
        }
        if (!livez.ok) {
          const msg = `Frontend /livez failed (${livez.error || `HTTP ${livez.status}`}) and self-heal restart did not recover.`;
          alerts.push(msg);
          await emitDedupedAlert(dataDir, 'frontend-down', ntfyTarget, {
            title: 'RuvNet Brain Hosted MCP DOWN',
            message: msg,
            priority: 'urgent',
            tags: ['rotating_light', 'skull'],
          }, { nowMs, cooldownMs: alertCooldownMs, fetchFn });
          return { ok: false, healed: false, livez, readyz: null, freshness: null, actions, alerts };
        }
        readyz = await probeJson(`${base}/readyz`, { fetchFn });
      }

      if (!readyz.ok) {
        const activeSlot = readActiveSlot(dataDir);
        const standbySlot = standbySlotFor(activeSlot);
        let recovered = false;

        // 1. Prefer zero-downtime failover to the warm standby slot when it passes smoke probe.
        try {
          const standbyProbe = await probeSlotFn({ slot: standbySlot, dataDir });
          if (standbyProbe?.ok) {
            actions.push(`failover:${activeSlot}->${standbySlot}`);
            let flipped = false;
            try {
              flipSlotSymlinks(dataDir, standbySlot);
              flipped = true;
              await reloadFrontendFn();
              readyz = await waitForProbe(`${base}/readyz`, { fetchFn, waitMs: healWaitMs, pollIntervalMs, sleepFn });
              if (readyz.ok) {
                persistFailoverState(dataDir, standbySlot, { nowMs });
                recovered = true;
                healed = true;
                const oldUnit = `ruvnet-mcp-worker@${activeSlot}.service`;
                actions.push(`restart-standby:${oldUnit}`);
                try { await restartServiceFn(oldUnit, { noBlock: true }); } catch { /* best-effort warm repair */ }
              }
            } finally {
              if (flipped && !recovered) {
                try {
                  flipSlotSymlinks(dataDir, activeSlot);
                  await reloadFrontendFn();
                } catch { /* best-effort rollback */ }
              }
            }
          }
        } catch { /* fall through to active-slot restart */ }

        // 2. Fall back to bounded restart + warmup wait on the active slot.
        if (!recovered) {
          const unit = `ruvnet-mcp-worker@${activeSlot}.service`;
          actions.push(`restart:${unit}`);
          try {
            await restartServiceFn(unit);
            readyz = await waitForProbe(`${base}/readyz`, { fetchFn, waitMs: healWaitMs, pollIntervalMs, sleepFn });
            healed = readyz.ok;
          } catch {
            healed = false;
          }
        }

        if (!readyz.ok) {
          const msg = `Worker /readyz failed (${readyz.error || `HTTP ${readyz.status}`}); failover and auto-restart did not recover.`;
          alerts.push(msg);
          await emitDedupedAlert(dataDir, 'worker-unhealthy', ntfyTarget, {
            title: 'RuvNet Brain Worker Unhealthy',
            message: msg,
            priority: 'high',
            tags: ['warning'],
          }, { nowMs, cooldownMs: alertCooldownMs, fetchFn });
        }
      }
    } finally {
      releaseLock(lockPath);
    }
  }

  if (readyz.ok) {
    await clearAndNotifyRecovery(dataDir, ntfyTarget, {
      nowMs,
      fetchFn,
      detail: healed
        ? `Hosted MCP self-healed (${actions.join(', ')}) and /readyz is green.`
        : 'Hosted MCP /livez and /readyz are green.',
    });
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
      alerts.push(`Corpus is stale (${(freshness.ageMs / 3_600_000).toFixed(1)}h old; limit ${Math.round(maxAgeMs / 3_600_000)}h).`);
    }
  }

  const ok = Boolean(readyz.ok && !freshness.stale && alerts.length === 0);
  return { ok, healed, livez, readyz, freshness, actions, alerts };
}

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectInvocation()) {
  const result = await runWatchdogCheck();
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}
