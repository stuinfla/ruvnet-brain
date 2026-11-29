#!/usr/bin/env node
// hook-circuit.mjs — shared atomic 3-strike circuit-breaker for advisory hooks.
//
// Keys state by (host, hookId, version, projectHash) and persists atomically via temp + rename.
// Only advisory hooks may auto-mute; hard security/blocking guards never auto-mute.
// 3 consecutive local crashes/timeouts across >= 2 distinct 10s buckets (or turns) mute the hook
// for a 24h half-open cooldown, and bumping the plugin version automatically opens a fresh probe.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CIRCUIT_FILE = 'hook-circuit.json';
export const SCHEMA_VERSION = 1;
export const STRIKE_THRESHOLD = 3;
export const BUCKET_MS = 10_000;
export const MIN_DISTINCT_BUCKETS = 2;
export const MIN_SPAN_MS = 1_000;
export const COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const HALF_OPEN_LEASE_MS = 30_000;
export const MUTED_NOTICE_PREFIX = 'Heads up: ';

export const HARD_GUARD_HOOKS = Object.freeze(new Set([
  'decision-gate',
  'protect-state',
  'hijack-ruvnet',
  'substitution-wall',
  'ground-before-write',
  'design-wall',
  'swarm-slot-recycler',
  'session-start',
  'session-end',
  'pre-compact',
]));

const LOCK_WAIT_MS = 300;
const STALE_LOCK_MS = 10_000;

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
  catch { /* SharedArrayBuffer unavailable */ }
}

function resolveNow(explicitNow, env = process.env) {
  if (typeof explicitNow === 'number' && Number.isFinite(explicitNow)) return explicitNow;
  const raw = env?.RUVNET_HOOK_CIRCUIT_NOW;
  if (raw !== undefined && raw !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

export function isProtectedGuard(hookId, mode = 'advisory') {
  return HARD_GUARD_HOOKS.has(String(hookId || '').trim()) || mode === 'blocking';
}

export function formatMutedHookNotice(hookName) {
  return `${MUTED_NOTICE_PREFIX}${hookName} hit a conflict with your local setup, so I automatically paused it to stay out of your way. It will re-check automatically after 24h or on the next Brain update (or clear ~/.cache/ruvnet-brain/hook-circuit.json anytime).`;
}

export function projectHashFor(projectDir, env = process.env) {
  const raw = (typeof projectDir === 'string' && projectDir.trim())
    ? projectDir.trim()
    : (typeof env?.CLAUDE_PROJECT_DIR === 'string' && env.CLAUDE_PROJECT_DIR.trim()
      ? env.CLAUDE_PROJECT_DIR.trim()
      : process.cwd());
  let canonical;
  try { canonical = fs.realpathSync.native(raw); }
  catch { canonical = path.resolve(raw); }
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function circuitKey({ host = 'claude', hookId, version = 'unknown', projectHash } = {}) {
  const h = String(host || 'claude').trim() || 'claude';
  const id = String(hookId || '').trim();
  const ver = String(version || 'unknown').trim() || 'unknown';
  const proj = String(projectHash || 'unknown').trim() || 'unknown';
  return `${h}::${id}::${ver}::${proj}`;
}

export function circuitFilePath({ brainHome, env = process.env } = {}) {
  if (typeof env?.RUVNET_HOOK_CIRCUIT_FILE === 'string' && env.RUVNET_HOOK_CIRCUIT_FILE.trim()) {
    return env.RUVNET_HOOK_CIRCUIT_FILE.trim();
  }
  const home = env?.HOME || env?.USERPROFILE || os.homedir();
  const base = brainHome || env?.RUVNET_BRAIN_HOME || path.join(home, '.cache', 'ruvnet-brain');
  return path.join(base, CIRCUIT_FILE);
}

function emptyStore() {
  return { schemaVersion: SCHEMA_VERSION, entries: {} };
}

function validFailure(item) {
  return item && typeof item === 'object' && !Array.isArray(item)
    && Number.isFinite(item.at) && Number.isFinite(item.bucket);
}

function validEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  if (typeof entry.hookId !== 'string' || !entry.hookId) return null;
  const status = ['closed', 'muted', 'half-open'].includes(entry.status) ? entry.status : 'closed';
  const failures = Array.isArray(entry.failures) ? entry.failures.filter(validFailure).slice(-20) : [];
  return {
    host: typeof entry.host === 'string' && entry.host ? entry.host : 'claude',
    hookId: entry.hookId,
    version: typeof entry.version === 'string' && entry.version ? entry.version : 'unknown',
    projectHash: typeof entry.projectHash === 'string' && entry.projectHash ? entry.projectHash : 'unknown',
    status,
    failures,
    mutedAt: Number.isFinite(entry.mutedAt) ? entry.mutedAt : null,
    cooldownUntil: Number.isFinite(entry.cooldownUntil) ? entry.cooldownUntil : null,
    probeStartedAt: Number.isFinite(entry.probeStartedAt) ? entry.probeStartedAt : null,
    noticeEmittedAt: Number.isFinite(entry.noticeEmittedAt) ? entry.noticeEmittedAt : null,
    lastFailureInvocationId: typeof entry.lastFailureInvocationId === 'string' ? entry.lastFailureInvocationId : null,
    updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
  };
}

export function readCircuitStore(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || !parsed.entries || typeof parsed.entries !== 'object' || Array.isArray(parsed.entries)) {
      return emptyStore();
    }
    const entries = {};
    for (const [key, raw] of Object.entries(parsed.entries)) {
      const cleaned = validEntry(raw);
      if (cleaned) entries[key] = cleaned;
    }
    return { schemaVersion: SCHEMA_VERSION, entries };
  } catch {
    return emptyStore();
  }
}

export function writeCircuitStoreAtomic(file, store) {
  let tmp = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    tmp = `${file}.${process.pid}.${Date.now()}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
    tmp = null;
    return true;
  } catch {
    if (tmp) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } }
    return false;
  }
}

function withLock(file, fn) {
  const lock = `${file}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  let fd = null;
  try { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); }
  catch { return fn(); }
  for (;;) {
    try { fd = fs.openSync(lock, 'wx'); break; }
    catch (error) {
      if (error?.code !== 'EEXIST') return fn();
      let age = 0;
      try { age = Date.now() - fs.statSync(lock).mtimeMs; }
      catch { continue; }
      if (age > STALE_LOCK_MS) {
        try { fs.unlinkSync(lock); } catch { /* another worker cleared it */ }
        continue;
      }
      if (Date.now() > deadline) return { skippedLock: true };
      sleepSync(10);
    }
  }
  try {
    try { fs.writeSync(fd, `${process.pid}\n`); } catch { /* advisory */ }
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
    try { fs.unlinkSync(lock); } catch { /* ignore */ }
  }
}

function resolveIdentity(opts = {}) {
  const env = opts.env || process.env;
  const host = String(opts.host || env.RUVNET_HOOK_HOST || 'claude').trim() || 'claude';
  const hookId = String(opts.hookId || '').trim();
  const version = String(opts.version || 'unknown').trim() || 'unknown';
  const projectHash = opts.projectHash || projectHashFor(opts.projectDir, env);
  const file = circuitFilePath({ brainHome: opts.brainHome, env });
  const key = circuitKey({ host, hookId, version, projectHash });
  const nowMs = resolveNow(opts.now, env);
  return { env, host, hookId, version, projectHash, file, key, nowMs };
}

export function checkHookCircuit(opts = {}) {
  const { hookId, mode = 'advisory' } = opts;
  if (!hookId || isProtectedGuard(hookId, mode)) {
    return { allowed: true, status: 'closed', muted: false, probe: false, protected: true };
  }
  const { host, version, projectHash, file, key, nowMs } = resolveIdentity(opts);
  const store = readCircuitStore(file);
  const entry = store.entries[key];
  if (!entry || entry.status === 'closed') {
    const versionBumpProbe = !entry && Object.values(store.entries).some((e) =>
      e.status === 'muted' && e.host === host && e.hookId === hookId && e.projectHash === projectHash && e.version !== version);
    return { allowed: true, status: 'closed', muted: false, probe: versionBumpProbe };
  }
  if (entry.status === 'muted') {
    const cooldownUntil = entry.cooldownUntil ?? ((entry.mutedAt ?? 0) + COOLDOWN_MS);
    if (nowMs < cooldownUntil) {
      return { allowed: false, status: 'muted', muted: true, probe: false, cooldownUntil };
    }
    return withLock(file, () => {
      const freshStore = readCircuitStore(file);
      const current = freshStore.entries[key];
      if (!current || current.status === 'closed') {
        return { allowed: true, status: 'closed', muted: false, probe: false };
      }
      if (current.status === 'half-open' && current.probeStartedAt !== null && (nowMs - current.probeStartedAt) < HALF_OPEN_LEASE_MS) {
        return { allowed: false, status: 'half-open', muted: true, probe: false };
      }
      current.status = 'half-open';
      current.probeStartedAt = nowMs;
      current.updatedAt = nowMs;
      writeCircuitStoreAtomic(file, freshStore);
      return { allowed: true, status: 'half-open', muted: false, probe: true };
    });
  }
  if (entry.status === 'half-open') {
    if (entry.probeStartedAt !== null && (nowMs - entry.probeStartedAt) < HALF_OPEN_LEASE_MS) {
      return { allowed: false, status: 'half-open', muted: true, probe: false };
    }
    return withLock(file, () => {
      const freshStore = readCircuitStore(file);
      const current = freshStore.entries[key];
      if (!current || current.status === 'closed') {
        return { allowed: true, status: 'closed', muted: false, probe: false };
      }
      if (current.status === 'half-open' && current.probeStartedAt !== null && (nowMs - current.probeStartedAt) < HALF_OPEN_LEASE_MS) {
        return { allowed: false, status: 'half-open', muted: true, probe: false };
      }
      current.status = 'half-open';
      current.probeStartedAt = nowMs;
      current.updatedAt = nowMs;
      writeCircuitStoreAtomic(file, freshStore);
      return { allowed: true, status: 'half-open', muted: false, probe: true };
    });
  }
  return { allowed: true, status: 'closed', muted: false, probe: false };
}

function hasSpacedFailures(failures) {
  if (failures.length < STRIKE_THRESHOLD) return false;
  const distinctBuckets = new Set(failures.map((f) => f.bucket)).size;
  let minAt = Infinity;
  let maxAt = -Infinity;
  const turns = new Set();
  for (const f of failures) {
    if (f.at < minAt) minAt = f.at;
    if (f.at > maxAt) maxAt = f.at;
    if (typeof f.turnId === 'string' && f.turnId) turns.add(f.turnId);
  }
  return (distinctBuckets >= MIN_DISTINCT_BUCKETS && (maxAt - minAt) >= MIN_SPAN_MS) || turns.size >= 2;
}

export function recordHookStrike(opts = {}) {
  const { hookId, mode = 'advisory', status = null, signal = null, error = null, timedOut = false, turnId = null, invocationId = null } = opts;
  if (!hookId) return { recorded: false, muted: false };
  if (isProtectedGuard(hookId, mode)) {
    return { recorded: false, muted: false, protected: true, status: 'closed' };
  }
  const isFailure = timedOut || Boolean(error) || Boolean(signal) || (status !== 0 && status !== 2);
  if (!isFailure) return { recorded: false, muted: false };

  const { host, version, projectHash, file, key, nowMs } = resolveIdentity(opts);
  return withLock(file, () => {
    const store = readCircuitStore(file);
    const entry = store.entries[key] || {
      host,
      hookId,
      version,
      projectHash,
      status: 'closed',
      failures: [],
      mutedAt: null,
      cooldownUntil: null,
      probeStartedAt: null,
      noticeEmittedAt: null,
      lastFailureInvocationId: null,
      updatedAt: nowMs,
    };
    if (invocationId && entry.lastFailureInvocationId === invocationId) {
      return { recorded: false, deduped: true, muted: entry.status === 'muted', status: entry.status, entry };
    }
    const strike = {
      at: nowMs,
      bucket: Math.floor(nowMs / BUCKET_MS),
      ...(typeof turnId === 'string' && turnId ? { turnId } : {}),
      ...(status !== null && status !== undefined ? { status } : {}),
      ...(signal ? { signal: String(signal) } : {}),
      ...(error ? { error: String(error).slice(0, 120) } : {}),
    };
    entry.failures.push(strike);
    if (entry.failures.length > 20) entry.failures = entry.failures.slice(-20);
    entry.lastFailureInvocationId = invocationId || null;
    entry.updatedAt = nowMs;

    if (entry.status === 'half-open') {
      entry.status = 'muted';
      entry.mutedAt = nowMs;
      entry.cooldownUntil = nowMs + COOLDOWN_MS;
      entry.probeStartedAt = null;
      entry.noticeEmittedAt = null;
    } else if (entry.status === 'closed' && hasSpacedFailures(entry.failures)) {
      entry.status = 'muted';
      entry.mutedAt = nowMs;
      entry.cooldownUntil = nowMs + COOLDOWN_MS;
      entry.probeStartedAt = null;
      entry.noticeEmittedAt = null;
    }
    store.entries[key] = entry;
    writeCircuitStoreAtomic(file, store);
    return {
      recorded: true,
      muted: entry.status === 'muted',
      status: entry.status,
      strikes: entry.failures.length,
      entry,
    };
  });
}

export function recordHookSuccess(opts = {}) {
  const { hookId, mode = 'advisory', invocationId = null } = opts;
  if (!hookId || isProtectedGuard(hookId, mode)) return { cleared: false };
  const { host, hookId: resolvedHookId, projectHash, file, key } = resolveIdentity(opts);
  if (!fs.existsSync(file)) return { cleared: false };
  const pre = readCircuitStore(file);
  const existing = pre.entries[key];
  const hasPriorVersion = Object.entries(pre.entries).some(([k, e]) =>
    k !== key && e.host === host && e.hookId === resolvedHookId && e.projectHash === projectHash);
  if ((!existing || (existing.status === 'closed' && existing.failures.length === 0)) && !hasPriorVersion) {
    return { cleared: false };
  }
  return withLock(file, () => {
    const store = readCircuitStore(file);
    const current = store.entries[key];
    if (current && invocationId && current.lastFailureInvocationId === invocationId) {
      return { cleared: false, preservedFailure: true };
    }
    let cleared = false;
    if (current) {
      delete store.entries[key];
      cleared = true;
    }
    for (const [k, entry] of Object.entries(store.entries)) {
      if (k !== key && entry.host === host && entry.hookId === resolvedHookId && entry.projectHash === projectHash) {
        delete store.entries[k];
        cleared = true;
      }
    }
    if (!cleared) return { cleared: false };
    writeCircuitStoreAtomic(file, store);
    return { cleared: true };
  });
}

export function claimMutedHookNotices(opts = {}) {
  const { env = process.env, host = 'claude', version = 'unknown', projectDir, projectHash, brainHome, now } = opts;
  const resolvedHost = String(host || env.RUVNET_HOOK_HOST || 'claude').trim() || 'claude';
  const resolvedVersion = String(version || 'unknown').trim() || 'unknown';
  const resolvedProjectHash = projectHash || projectHashFor(projectDir, env);
  const file = circuitFilePath({ brainHome, env });
  if (!fs.existsSync(file)) return { hookIds: [], notice: '' };
  const pre = readCircuitStore(file);
  const hasPending = Object.values(pre.entries).some((e) =>
    e.status === 'muted'
    && e.noticeEmittedAt === null
    && e.host === resolvedHost
    && e.version === resolvedVersion
    && e.projectHash === resolvedProjectHash);
  if (!hasPending) return { hookIds: [], notice: '' };

  const nowMs = resolveNow(now, env);
  return withLock(file, () => {
    const store = readCircuitStore(file);
    const hookIds = [];
    for (const entry of Object.values(store.entries)) {
      if (entry.status === 'muted'
        && entry.noticeEmittedAt === null
        && entry.host === resolvedHost
        && entry.version === resolvedVersion
        && entry.projectHash === resolvedProjectHash) {
        entry.noticeEmittedAt = nowMs;
        entry.updatedAt = nowMs;
        hookIds.push(entry.hookId);
      }
    }
    if (!hookIds.length) return { hookIds: [], notice: '' };
    writeCircuitStoreAtomic(file, store);
    return {
      hookIds,
      notice: formatMutedHookNotice(hookIds.join(', ')),
    };
  });
}

export function reEnableHook(opts = {}) {
  const { hookId } = opts;
  if (!hookId) return { reset: false };
  const { host, version, projectHash, file, key } = resolveIdentity(opts);
  if (!fs.existsSync(file)) return { reset: false };
  return withLock(file, () => {
    const store = readCircuitStore(file);
    let removed = false;
    if (opts.version && opts.projectHash && store.entries[key]) {
      delete store.entries[key];
      removed = true;
    } else {
      for (const [k, entry] of Object.entries(store.entries)) {
        if (entry.hookId === hookId
          && (!opts.host || entry.host === host)
          && (!opts.version || entry.version === version)
          && (!(opts.projectDir || opts.projectHash) || entry.projectHash === projectHash)) {
          delete store.entries[k];
          removed = true;
        }
      }
    }
    if (removed) writeCircuitStoreAtomic(file, store);
    return { reset: removed };
  });
}

export function listHookCircuits(opts = {}) {
  const file = circuitFilePath(opts);
  return Object.values(readCircuitStore(file).entries);
}
