// remote-circuit.mjs — half-open time-recovering circuit breaker for remote hosted MCP calls ONLY.
//
// Deliberately isolated from local `hook-circuit.mjs` (`hook-circuit.json` is never touched here):
// network outages to the hosted MCP endpoint must never mute local advisory hooks, and local hook
// failures must never trip remote retrieval.
//
// Backoff ladder on consecutive remote failures:
//   failure 1  →  5m   (300_000 ms)
//   failure 2  →  1h   (3_600_000 ms)
//   failure 3+ →  24h  (86_400_000 ms)
// After cooldown expires, one half-open probe is allowed; any successful remote response resets
// the circuit immediately to `closed` (consecutiveFailures = 0).

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const REMOTE_CIRCUIT_FILE = 'remote-circuit.json';
export const SCHEMA_VERSION = 1;
export const REMOTE_HOOK_DEADLINE_MS = 1500;
export const DEFAULT_REMOTE_CALL_DEADLINE_MS = 15_000;
export const HALF_OPEN_LEASE_MS = 15_000;

export const BACKOFF_LADDER_MS = Object.freeze([
  5 * 60_000,       // 5m  (300_000 ms)
  60 * 60_000,      // 1h  (3_600_000 ms)
  24 * 60 * 60_000, // 24h (86_400_000 ms)
]);

function resolveNow(explicitNow, env = process.env) {
  if (typeof explicitNow === 'number' && Number.isFinite(explicitNow)) return explicitNow;
  const raw = env?.RUVNET_REMOTE_CIRCUIT_NOW;
  if (raw !== undefined && raw !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

export function remoteCircuitFilePath({ brainHome, file, env = process.env } = {}) {
  if (typeof file === 'string' && file.trim()) return file.trim();
  if (typeof env?.RUVNET_REMOTE_CIRCUIT_FILE === 'string' && env.RUVNET_REMOTE_CIRCUIT_FILE.trim()) {
    return env.RUVNET_REMOTE_CIRCUIT_FILE.trim();
  }
  const home = env?.HOME || env?.USERPROFILE || os.homedir();
  const base = brainHome || env?.RUVNET_BRAIN_HOME || path.join(home, '.cache', 'ruvnet-brain');
  return path.join(base, REMOTE_CIRCUIT_FILE);
}

export function backoffForFailures(consecutiveFailures) {
  const n = Math.max(1, Math.floor(Number(consecutiveFailures) || 1));
  return BACKOFF_LADDER_MS[Math.min(n - 1, BACKOFF_LADDER_MS.length - 1)];
}

export function deadlineForSource(source = 'agent', { env = process.env } = {}) {
  if (source === 'hook') {
    const override = Number(env?.RUVNET_REMOTE_HOOK_DEADLINE_MS);
    return Number.isFinite(override) && override > 0 ? override : REMOTE_HOOK_DEADLINE_MS;
  }
  const override = Number(env?.RUVNET_REMOTE_CALL_DEADLINE_MS);
  return Number.isFinite(override) && override > 0 ? override : DEFAULT_REMOTE_CALL_DEADLINE_MS;
}

function defaultState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    state: 'closed',
    consecutiveFailures: 0,
    openedAt: null,
    cooldownUntil: null,
    probeStartedAt: null,
    lastError: null,
    updatedAt: 0,
  };
}

export function readRemoteCircuit(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaultState();
    const state = ['closed', 'open', 'half-open'].includes(parsed.state) ? parsed.state : 'closed';
    const consecutiveFailures = Number.isInteger(parsed.consecutiveFailures) && parsed.consecutiveFailures >= 0
      ? parsed.consecutiveFailures
      : 0;
    return {
      schemaVersion: SCHEMA_VERSION,
      state,
      consecutiveFailures,
      openedAt: Number.isFinite(parsed.openedAt) ? parsed.openedAt : null,
      cooldownUntil: Number.isFinite(parsed.cooldownUntil) ? parsed.cooldownUntil : null,
      probeStartedAt: Number.isFinite(parsed.probeStartedAt) ? parsed.probeStartedAt : null,
      lastError: typeof parsed.lastError === 'string' ? parsed.lastError : null,
      updatedAt: Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
    };
  } catch {
    return defaultState();
  }
}

export function writeRemoteCircuitAtomic(file, record) {
  let tmp = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    tmp = `${file}.${process.pid}.${Date.now()}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
    tmp = null;
    return true;
  } catch {
    if (tmp) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
    return false;
  }
}

export function checkRemoteCircuit(opts = {}) {
  const env = opts.env || process.env;
  const file = remoteCircuitFilePath(opts);
  const nowMs = resolveNow(opts.now, env);
  const current = readRemoteCircuit(file);

  if (current.state === 'closed') {
    return {
      allowed: true,
      state: 'closed',
      probe: false,
      consecutiveFailures: current.consecutiveFailures,
      cooldownUntil: null,
      file,
    };
  }

  if (current.state === 'open') {
    const cooldownUntil = current.cooldownUntil ?? ((current.openedAt ?? 0) + backoffForFailures(current.consecutiveFailures));
    if (nowMs < cooldownUntil) {
      return {
        allowed: false,
        state: 'open',
        probe: false,
        consecutiveFailures: current.consecutiveFailures,
        cooldownUntil,
        remainingMs: Math.max(0, cooldownUntil - nowMs),
        lastError: current.lastError,
        file,
      };
    }
    const next = {
      ...current,
      state: 'half-open',
      probeStartedAt: nowMs,
      updatedAt: nowMs,
    };
    writeRemoteCircuitAtomic(file, next);
    return {
      allowed: true,
      state: 'half-open',
      probe: true,
      consecutiveFailures: next.consecutiveFailures,
      cooldownUntil,
      file,
    };
  }

  // state === 'half-open'
  if (current.probeStartedAt !== null && (nowMs - current.probeStartedAt) < HALF_OPEN_LEASE_MS) {
    return {
      allowed: false,
      state: 'half-open',
      probe: false,
      consecutiveFailures: current.consecutiveFailures,
      cooldownUntil: current.cooldownUntil,
      file,
    };
  }

  const next = {
    ...current,
    state: 'half-open',
    probeStartedAt: nowMs,
    updatedAt: nowMs,
  };
  writeRemoteCircuitAtomic(file, next);
  return {
    allowed: true,
    state: 'half-open',
    probe: true,
    consecutiveFailures: next.consecutiveFailures,
    cooldownUntil: next.cooldownUntil,
    file,
  };
}

export function recordRemoteFailure(opts = {}) {
  const env = opts.env || process.env;
  const file = remoteCircuitFilePath(opts);
  const nowMs = resolveNow(opts.now, env);
  const current = readRemoteCircuit(file);
  const consecutiveFailures = current.consecutiveFailures + 1;
  const backoffMs = backoffForFailures(consecutiveFailures);
  const next = {
    schemaVersion: SCHEMA_VERSION,
    state: 'open',
    consecutiveFailures,
    openedAt: nowMs,
    cooldownUntil: nowMs + backoffMs,
    probeStartedAt: null,
    lastError: opts.error ? String(opts.error).slice(0, 200) : current.lastError,
    updatedAt: nowMs,
  };
  writeRemoteCircuitAtomic(file, next);
  return {
    ...next,
    backoffMs,
    file,
  };
}

export function recordRemoteSuccess(opts = {}) {
  const env = opts.env || process.env;
  const file = remoteCircuitFilePath(opts);
  const nowMs = resolveNow(opts.now, env);
  const next = {
    ...defaultState(),
    updatedAt: nowMs,
  };
  writeRemoteCircuitAtomic(file, next);
  return {
    ...next,
    file,
  };
}

export function resetRemoteCircuit(opts = {}) {
  return recordRemoteSuccess(opts);
}
