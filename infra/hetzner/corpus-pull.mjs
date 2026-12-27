#!/usr/bin/env node
/**
 * Pull-only, Ed25519-verified blue/green corpus updater for Hetzner Cloud hosted MCP.
 * Zero external npm dependencies — uses only Node.js built-in modules.
 *
 * Security invariants:
 *   1. Pull-only: server holds zero GitHub/CI write credentials.
 *   2. Ed25519 signature verification over raw manifest bytes before any action.
 *   3. Strict monotonic generation check (newGen > currentGen) unless --allow-rollback.
 *   4. Persistent bad-tags.json denylist eliminates rollback flap loops.
 *   5. Private-store fence rejects any manifest mentioning private/fenced stores.
 *   6. SHA-256 verification of downloaded corpus archive before extraction.
 *   7. Inactive-slot smoke probe must pass before atomic `current` symlink flip.
 *   8. 36-hour freshness watchdog emits ntfy staleness alert.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const DEFAULT_DATA_DIR = '/var/lib/ruvnet-brain';
export const DEFAULT_FRESHNESS_MAX_AGE_MS = 36 * 3600 * 1000;
export const DEFAULT_LOCK_STALE_MS = 30 * 60 * 1000;

export const DEFAULT_PRIVATE_STORES = Object.freeze([
  'cognitum-api',
  'cognitum-platform-docs',
  'cognitum-seed',
  'cognitum-spoton',
  'cognitum-trader',
  'cognitum-trader-jackishim',
  'cognitum-v0-appliance',
  'ruv-meetings',
]);

const PRIVATE_STORE_PATTERNS = [
  /^private[-_]/i,
  /[-_]private$/i,
  /^ruv-meetings$/i,
  /^cognitum-(?:api|platform-docs|seed|spoton|trader|v0-appliance)(?:$|[-_])/i,
];

/**
 * Atomic JSON write using temp file + rename.
 */
function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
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

/**
 * Acquire an exclusive lockfile with stale-PID detection (portable flock equivalent).
 */
export function acquireLock(lockPath, { staleMs = DEFAULT_LOCK_STALE_MS, nowMs = Date.now() } = {}) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const payload = JSON.stringify({ pid: process.pid, acquiredAt: new Date(nowMs).toISOString() });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(fd, `${payload}\n`, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      return { acquired: true, lockPath };
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      const existing = readJsonSafe(lockPath, null);
      const acquiredAtMs = existing?.acquiredAt ? Date.parse(existing.acquiredAt) : NaN;
      const isExpired = !Number.isFinite(acquiredAtMs) || (nowMs - acquiredAtMs) > staleMs;
      const alive = existing?.pid ? isPidAlive(existing.pid) : false;

      if (!alive || isExpired) {
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // Another process may have just cleared it.
        }
        continue;
      }
      return { acquired: false, reason: 'locked', holder: existing };
    }
  }
  return { acquired: false, reason: 'locked-race' };
}

export function releaseLock(lockPath) {
  try {
    fs.unlinkSync(lockPath);
  } catch {
    // Ignore if already removed.
  }
}

/**
 * Check whether a release tag is recorded in bad-tags.json.
 */
export function isBadTag(badTagsPath, tag) {
  if (!tag || typeof tag !== 'string') return false;
  const data = readJsonSafe(badTagsPath, { badTags: {} });
  if (Array.isArray(data)) return data.includes(tag);
  if (Array.isArray(data?.tags)) return data.tags.includes(tag);
  return Boolean(data?.badTags && Object.prototype.hasOwnProperty.call(data.badTags, tag));
}

/**
 * Persist a failed/rejected release tag into bad-tags.json so subsequent polls skip it.
 */
export function recordBadTag(badTagsPath, tag, reason = 'rejected', { nowMs = Date.now() } = {}) {
  if (!tag || typeof tag !== 'string') return null;
  const existing = readJsonSafe(badTagsPath, { badTags: {} });
  const badTags = (existing && typeof existing.badTags === 'object' && !Array.isArray(existing.badTags))
    ? { ...existing.badTags }
    : {};
  badTags[tag] = {
    reason: String(reason),
    recordedAt: new Date(nowMs).toISOString(),
  };
  const updated = { badTags };
  writeJsonAtomic(badTagsPath, updated);
  return updated;
}

/**
 * Inspect a manifest for any private-store leakage.
 * Rejects non-empty privateStores / PRIVATE_STORES fields or store names matching private fences.
 */
export function findPrivateStoreViolations(manifest, { privateStores = DEFAULT_PRIVATE_STORES } = {}) {
  const violations = [];
  if (!manifest || typeof manifest !== 'object') {
    return ['invalid-manifest-object'];
  }

  if (Array.isArray(manifest.privateStores) && manifest.privateStores.length > 0) {
    violations.push(`manifest.privateStores non-empty: ${manifest.privateStores.join(', ')}`);
  }
  if (Array.isArray(manifest.PRIVATE_STORES) && manifest.PRIVATE_STORES.length > 0) {
    violations.push(`manifest.PRIVATE_STORES non-empty: ${manifest.PRIVATE_STORES.join(', ')}`);
  }

  const fenceSet = new Set(
    [...DEFAULT_PRIVATE_STORES, ...(Array.isArray(privateStores) ? privateStores : [])]
      .map((s) => String(s).toLowerCase()),
  );

  const listedStores = [
    ...(Array.isArray(manifest.publicStores) ? manifest.publicStores : []),
    ...(Array.isArray(manifest.stores) ? manifest.stores : []),
  ];

  for (const rawName of listedStores) {
    const name = String(rawName).trim();
    const lower = name.toLowerCase();
    if (fenceSet.has(lower)) {
      violations.push(`fenced-private-store:${name}`);
      continue;
    }
    if (PRIVATE_STORE_PATTERNS.some((re) => re.test(name))) {
      violations.push(`private-pattern-match:${name}`);
    }
  }

  return violations;
}

/**
 * Verify an Ed25519 signature over raw manifest bytes and validate required schema fields.
 */
export function verifySignedManifest(manifestBytes, signatureBytes, publicKeyPem) {
  if (!manifestBytes || !signatureBytes || !publicKeyPem) {
    return { valid: false, error: 'missing-verification-input' };
  }

  const rawBuf = Buffer.isBuffer(manifestBytes)
    ? manifestBytes
    : Buffer.from(manifestBytes, typeof manifestBytes === 'string' ? 'utf8' : undefined);

  let sigBuf;
  if (Buffer.isBuffer(signatureBytes)) {
    sigBuf = signatureBytes;
  } else if (signatureBytes instanceof Uint8Array) {
    sigBuf = Buffer.from(signatureBytes);
  } else if (typeof signatureBytes === 'string') {
    sigBuf = Buffer.from(signatureBytes.trim(), 'base64');
  } else {
    return { valid: false, error: 'invalid-signature-type' };
  }

  let verified = false;
  try {
    verified = crypto.verify(null, rawBuf, publicKeyPem, sigBuf);
  } catch (err) {
    return { valid: false, error: `crypto-verify-error:${err.message}` };
  }

  if (!verified) {
    return { valid: false, error: 'invalid-ed25519-signature' };
  }

  let manifest;
  try {
    manifest = JSON.parse(rawBuf.toString('utf8'));
  } catch (err) {
    return { valid: false, error: `invalid-manifest-json:${err.message}` };
  }

  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, error: 'manifest-not-object' };
  }
  if (typeof manifest.tag !== 'string' || !manifest.tag.trim()) {
    return { valid: false, error: 'missing-manifest-tag' };
  }
  if (!Number.isInteger(manifest.gen) || manifest.gen < 1) {
    return { valid: false, error: 'invalid-manifest-gen' };
  }
  if (typeof manifest.zipSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(manifest.zipSha256)) {
    return { valid: false, error: 'invalid-manifest-zipSha256' };
  }
  if (typeof manifest.builtAt !== 'string' || !Number.isFinite(Date.parse(manifest.builtAt))) {
    return { valid: false, error: 'invalid-manifest-builtAt' };
  }
  if (!Array.isArray(manifest.publicStores)) {
    return { valid: false, error: 'invalid-manifest-publicStores' };
  }

  return { valid: true, manifest };
}

/**
 * Send an operational alert to an ntfy topic URL or injectable alert callback.
 */
export async function sendNtfyAlert(ntfyTarget, {
  title,
  message,
  priority = 'high',
  tags = ['warning'],
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!ntfyTarget) return { sent: false, reason: 'no-target' };
  const payload = { title, message, priority, tags };

  if (typeof ntfyTarget === 'function') {
    try {
      await ntfyTarget(payload);
      return { sent: true };
    } catch (err) {
      return { sent: false, error: err.message };
    }
  }

  if (typeof ntfyTarget === 'string' && typeof fetchImpl === 'function') {
    try {
      const res = await fetchImpl(ntfyTarget, {
        method: 'POST',
        headers: {
          Title: String(title || 'ruvnet-brain alert'),
          Priority: String(priority),
          Tags: Array.isArray(tags) ? tags.join(',') : String(tags),
          'Content-Type': 'text/plain; charset=utf-8',
        },
        body: String(message || ''),
        signal: AbortSignal.timeout(8000),
      });
      return { sent: Boolean(res?.ok), status: res?.status };
    } catch (err) {
      return { sent: false, error: err.message };
    }
  }

  return { sent: false, reason: 'unsupported-target' };
}

/**
 * Freshness watchdog: alerts via ntfy if corpus age exceeds 36 hours (configurable).
 * When `stateDir` is provided, enforces a cooldown (default 6h) so repeated watchdog ticks
 * do not flood ntfy with hundreds of identical alerts, and resets automatically once fresh.
 */
export const DEFAULT_FRESHNESS_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;

export async function checkFreshness(builtAt, {
  nowMs = Date.now(),
  maxAgeMs = DEFAULT_FRESHNESS_MAX_AGE_MS,
  ntfyTarget = null,
  fetchImpl = globalThis.fetch,
  stateDir = null,
  cooldownMs = DEFAULT_FRESHNESS_ALERT_COOLDOWN_MS,
} = {}) {
  const alertStatePath = stateDir ? path.join(stateDir, 'freshness-alert-state.json') : null;
  const readAlertState = () => {
    if (!alertStatePath) return null;
    try { return JSON.parse(fs.readFileSync(alertStatePath, 'utf8')); } catch { return null; }
  };
  const writeAlertState = (obj) => {
    if (!alertStatePath) return;
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      writeJsonAtomic(alertStatePath, obj);
    } catch { /* best-effort */ }
  };
  const clearAlertState = () => {
    if (!alertStatePath) return;
    try { if (fs.existsSync(alertStatePath)) fs.unlinkSync(alertStatePath); } catch { /* best-effort */ }
  };

  const builtMs = typeof builtAt === 'string' ? Date.parse(builtAt) : NaN;
  if (!Number.isFinite(builtMs)) {
    const prev = readAlertState();
    const withinCooldown = prev && prev.kind === 'unknown' && (nowMs - Number(prev.lastAlertMs || 0)) < cooldownMs;
    if (withinCooldown) {
      return { stale: true, ageMs: Infinity, maxAgeMs, alerted: false, suppressed: true };
    }
    const alert = await sendNtfyAlert(ntfyTarget, {
      title: 'ruvnet-brain corpus freshness unknown',
      message: `Invalid or missing corpus builtAt timestamp: ${String(builtAt)}`,
      priority: 'high',
      tags: ['rotating_light', 'clock'],
      fetchImpl,
    });
    if (alert.sent) writeAlertState({ kind: 'unknown', builtAt: String(builtAt), lastAlertMs: nowMs });
    return { stale: true, ageMs: Infinity, maxAgeMs, alerted: alert.sent, suppressed: false };
  }

  const ageMs = Math.max(0, nowMs - builtMs);
  const stale = ageMs > maxAgeMs;
  let alerted = false;
  let suppressed = false;

  if (!stale) {
    clearAlertState();
  } else if (ntfyTarget) {
    const prev = readAlertState();
    const withinCooldown = prev
      && prev.kind === 'stale'
      && prev.builtAt === builtAt
      && (nowMs - Number(prev.lastAlertMs || 0)) < cooldownMs;
    if (withinCooldown) {
      suppressed = true;
    } else {
      const ageHours = (ageMs / 3600000).toFixed(1);
      const maxHours = (maxAgeMs / 3600000).toFixed(1);
      const alert = await sendNtfyAlert(ntfyTarget, {
        title: 'ruvnet-brain corpus stale alert',
        message: `Active corpus builtAt=${builtAt} is ${ageHours}h old (threshold ${maxHours}h). Check nightly release pipeline.`,
        priority: 'high',
        tags: ['warning', 'hourglass'],
        fetchImpl,
      });
      alerted = alert.sent;
      if (alerted) writeAlertState({ kind: 'stale', builtAt, lastAlertMs: nowMs });
    }
  }

  return { stale, ageMs, maxAgeMs, alerted, suppressed };
}

function defaultExtractArchive(zipPath, destDir) {
  execFileSync('unzip', ['-qo', zipPath, '-d', destDir], { stdio: 'pipe' });
}

function sendUnixJsonRpc(socketPath, requestObj, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buffer = '';
    const client = net.createConnection(socketPath);

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        client.destroy();
      } catch {
        // Ignore cleanup errors.
      }
      if (err) reject(err);
      else resolve(value);
    };

    const timer = setTimeout(() => {
      finish(new Error(`unix socket RPC ${requestObj.method} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    client.setEncoding('utf8');
    client.on('error', (err) => finish(err));
    client.on('close', () => {
      if (!settled) {
        finish(new Error(`unix socket closed before responding to ${requestObj.method}`));
      }
    });
    client.on('connect', () => {
      client.write(`${JSON.stringify(requestObj)}\n`);
    });
    client.on('data', (chunk) => {
      buffer += chunk;
      const newlineIdx = buffer.indexOf('\n');
      if (newlineIdx === -1) return;
      const line = buffer.slice(0, newlineIdx).trim();
      if (!line) {
        finish(new Error(`empty JSON-RPC response for ${requestObj.method}`));
        return;
      }
      try {
        finish(null, JSON.parse(line));
      } catch (err) {
        finish(new Error(`invalid JSON-RPC response for ${requestObj.method}: ${err.message}`));
      }
    });
  });
}

/**
 * Probe an inactive worker over its Unix domain socket using newline-delimited JSON-RPC.
 * Requires both `health` (ok === true) and `search_ruvnet` to succeed.
 * Never throws; catches ECONNREFUSED, ENOENT, timeouts, and protocol errors cleanly.
 */
export async function defaultSmokeProbe({
  slot,
  socketPath,
  dataDir = DEFAULT_DATA_DIR,
  timeoutMs = 45000,
} = {}) {
  const targetSocket = socketPath || path.join(dataDir, 'run', `worker-${slot}.sock`);
  if (!targetSocket) {
    return { ok: false, error: `no worker socket configured for slot ${slot}`, detail: `no worker socket configured for slot ${slot}` };
  }

  try {
    const healthResp = await sendUnixJsonRpc(
      targetSocket,
      { id: 1, method: 'health' },
      timeoutMs,
    );
    if (!healthResp || healthResp.error || !healthResp.result || healthResp.result.ok !== true) {
      const msg = healthResp?.error?.message
        || `health check failed (ok=${String(healthResp?.result?.ok)}, status=${String(healthResp?.result?.status)})`;
      return { ok: false, error: msg, detail: msg };
    }

    const searchResp = await sendUnixJsonRpc(
      targetSocket,
      { id: 2, method: 'search_ruvnet', params: { query: 'ruvector', limit: 1 } },
      timeoutMs,
    );
    if (!searchResp || searchResp.error || !searchResp.result || typeof searchResp.result !== 'object') {
      const msg = searchResp?.error?.message || 'search_ruvnet probe missing valid result';
      return { ok: false, error: msg, detail: msg };
    }

    return {
      ok: true,
      detail: 'unix-socket-health-and-search-ok',
      health: healthResp.result,
      search: searchResp.result,
    };
  } catch (err) {
    const msg = err?.message || String(err);
    return { ok: false, error: msg, detail: msg };
  }
}

function tryExtractTagFromRaw(rawBytes) {
  try {
    const parsed = JSON.parse(Buffer.from(rawBytes).toString('utf8'));
    return typeof parsed?.tag === 'string' && parsed.tag.trim() ? parsed.tag.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Execute a single lock-guarded, pull-only corpus update cycle.
 */
export async function pullCorpusOnce({
  dataDir = DEFAULT_DATA_DIR,
  manifestUrl,
  signatureUrl = null,
  archiveUrl = null,
  publicKeyPem,
  allowRollback = false,
  privateStores = DEFAULT_PRIVATE_STORES,
  ntfyTarget = null,
  freshnessMaxAgeMs = DEFAULT_FRESHNESS_MAX_AGE_MS,
  nowMs = Date.now(),
  fetchImpl = globalThis.fetch,
  extractArchive = defaultExtractArchive,
  warmWorker = null,
  smokeProbe = defaultSmokeProbe,
  reloadFrontend = null,
  socketForSlot = null,
  probeUrlForSlot = null,
} = {}) {
  const lockPath = path.join(dataDir, 'pull.lock');
  const statePath = path.join(dataDir, 'state.json');
  const badTagsPath = path.join(dataDir, 'bad-tags.json');
  const etagPath = path.join(dataDir, 'etag.txt');
  const slotsDir = path.join(dataDir, 'slots');
  const stagingDir = path.join(dataDir, 'staging');
  const runDir = path.join(dataDir, 'run');
  const currentLink = path.join(dataDir, 'current');
  const currentSocketLink = path.join(runDir, 'worker-current.sock');

  const lock = acquireLock(lockPath, { nowMs });
  if (!lock.acquired) {
    return { status: 'locked', reason: lock.reason, holder: lock.holder };
  }

  try {
    fs.mkdirSync(slotsDir, { recursive: true });
    const state = readJsonSafe(statePath, {
      currentSlot: null,
      currentGen: 0,
      currentTag: null,
      builtAt: null,
      updatedAt: null,
    });

    const cachedEtag = fs.existsSync(etagPath) ? fs.readFileSync(etagPath, 'utf8').trim() : '';
    const headers = { 'User-Agent': 'ruvnet-brain-corpus-pull' };
    if (cachedEtag && !allowRollback) {
      headers['If-None-Match'] = cachedEtag;
    }

    const manifestRes = await fetchImpl(manifestUrl, { headers });
    if (manifestRes.status === 304) {
      const freshness = state.builtAt
        ? await checkFreshness(state.builtAt, { nowMs, maxAgeMs: freshnessMaxAgeMs, ntfyTarget, fetchImpl, stateDir: dataDir })
        : null;
      return {
        status: 'not-modified',
        currentSlot: state.currentSlot,
        currentGen: state.currentGen,
        currentTag: state.currentTag,
        freshness,
      };
    }

    if (!manifestRes.ok) {
      return { status: 'error', reason: `manifest-http-${manifestRes.status}` };
    }

    const responseEtag = manifestRes.headers?.get?.('etag') || null;
    const manifestBytes = Buffer.from(await manifestRes.arrayBuffer());

    const resolvedSigUrl = signatureUrl || `${manifestUrl}.sig`;
    const sigRes = await fetchImpl(resolvedSigUrl, {
      headers: { 'User-Agent': 'ruvnet-brain-corpus-pull' },
    });
    if (!sigRes.ok) {
      // NEVER record an unauthenticated tag into bad-tags.json (prevents denylist poisoning DoS).
      const rawTag = tryExtractTagFromRaw(manifestBytes);
      await sendNtfyAlert(ntfyTarget, {
        title: 'ruvnet-brain signature fetch failed',
        message: `Failed to fetch Ed25519 signature (${sigRes.status}) for ${rawTag || manifestUrl}`,
        priority: 'urgent',
        tags: ['rotating_light', 'lock'],
        fetchImpl,
      });
      return { status: 'aborted', reason: 'signature-fetch-failed', tag: rawTag };
    }

    const sigBytes = Buffer.from(await sigRes.arrayBuffer());
    const verified = verifySignedManifest(manifestBytes, sigBytes, publicKeyPem);

    if (!verified.valid) {
      // NEVER record an unauthenticated tag into bad-tags.json (prevents denylist poisoning DoS).
      const rawTag = tryExtractTagFromRaw(manifestBytes);
      await sendNtfyAlert(ntfyTarget, {
        title: 'ruvnet-brain forged or invalid manifest rejected',
        message: `Ed25519 verification failed (${verified.error}) for tag=${rawTag || 'unknown'}. Active slot unchanged.`,
        priority: 'urgent',
        tags: ['rotating_light', 'shield'],
        fetchImpl,
      });
      return {
        status: 'aborted',
        reason: verified.error || 'invalid-signature',
        tag: rawTag,
        activeSlot: state.currentSlot,
      };
    }

    const { manifest } = verified;

    // 1. Check persistent bad-tags denylist before downloading anything
    if (isBadTag(badTagsPath, manifest.tag)) {
      return {
        status: 'skipped-bad-tag',
        tag: manifest.tag,
        gen: manifest.gen,
        activeSlot: state.currentSlot,
      };
    }

    // 2. Enforce strict generation monotonicity (unless explicit --allow-rollback)
    const currentGen = Number.isInteger(state.currentGen) ? state.currentGen : 0;
    if (!allowRollback && manifest.gen <= currentGen) {
      return {
        status: 'aborted',
        reason: 'stale-or-replay-gen',
        currentGen,
        candidateGen: manifest.gen,
        tag: manifest.tag,
        activeSlot: state.currentSlot,
      };
    }

    // 3. Enforce private-store fence
    const privateViolations = findPrivateStoreViolations(manifest, { privateStores });
    if (privateViolations.length > 0) {
      recordBadTag(badTagsPath, manifest.tag, `private-store-violation:${privateViolations.join(';')}`, { nowMs });
      await sendNtfyAlert(ntfyTarget, {
        title: 'ruvnet-brain private store fence tripped',
        message: `Rejected tag=${manifest.tag}: ${privateViolations.join(', ')}. Active slot unchanged.`,
        priority: 'urgent',
        tags: ['rotating_light', 'no_entry'],
        fetchImpl,
      });
      return {
        status: 'aborted',
        reason: 'private-store-violation',
        violations: privateViolations,
        tag: manifest.tag,
        activeSlot: state.currentSlot,
      };
    }

    // 4. Download archive and verify SHA-256
    const resolvedArchiveUrl = archiveUrl || manifest.zipUrl;
    if (!resolvedArchiveUrl) {
      recordBadTag(badTagsPath, manifest.tag, 'missing-archive-url', { nowMs });
      return { status: 'aborted', reason: 'missing-archive-url', tag: manifest.tag };
    }

    const zipRes = await fetchImpl(resolvedArchiveUrl, {
      headers: { 'User-Agent': 'ruvnet-brain-corpus-pull' },
    });
    if (!zipRes.ok) {
      return { status: 'error', reason: `archive-http-${zipRes.status}`, tag: manifest.tag };
    }

    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    const actualSha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
    const expectedSha256 = manifest.zipSha256.toLowerCase();

    if (actualSha256 !== expectedSha256) {
      recordBadTag(badTagsPath, manifest.tag, `sha256-mismatch:${actualSha256}`, { nowMs });
      await sendNtfyAlert(ntfyTarget, {
        title: 'ruvnet-brain archive SHA-256 mismatch',
        message: `Tag=${manifest.tag} expected ${expectedSha256} but got ${actualSha256}. Active slot unchanged.`,
        priority: 'urgent',
        tags: ['rotating_light', 'x'],
        fetchImpl,
      });
      return {
        status: 'aborted',
        reason: 'sha256-mismatch',
        expectedSha256,
        actualSha256,
        tag: manifest.tag,
        activeSlot: state.currentSlot,
      };
    }

    // 5. Stage into inactive blue/green slot
    const inactiveSlot = state.currentSlot === 'blue' ? 'green' : 'blue';
    const slotDir = path.join(slotsDir, inactiveSlot);
    fs.mkdirSync(stagingDir, { recursive: true });
    const stagingZip = path.join(stagingDir, `staging-${inactiveSlot}-${process.pid}.zip`);

    fs.writeFileSync(stagingZip, zipBuf);
    try {
      fs.rmSync(slotDir, { recursive: true, force: true });
      fs.mkdirSync(slotDir, { recursive: true });
      await extractArchive(stagingZip, slotDir);
    } finally {
      try {
        fs.unlinkSync(stagingZip);
      } catch {
        // Ignore cleanup errors.
      }
    }

    // 6. Warm inactive worker (optional) and run Unix-socket JSON-RPC smoke probe
    const slotSocket = typeof socketForSlot === 'function'
      ? socketForSlot(inactiveSlot)
      : path.join(runDir, `worker-${inactiveSlot}.sock`);

    if (typeof warmWorker === 'function') {
      await warmWorker({ slot: inactiveSlot, slotDir, socketPath: slotSocket, manifest });
    }

    const probeUrl = typeof probeUrlForSlot === 'function' ? probeUrlForSlot(inactiveSlot) : null;
    let probeResult;
    try {
      probeResult = await smokeProbe({
        slot: inactiveSlot,
        slotDir,
        socketPath: slotSocket,
        dataDir,
        manifest,
        probeUrl,
        fetchImpl,
      });
    } catch (err) {
      const msg = err?.message || String(err);
      probeResult = { ok: false, error: msg, detail: msg };
    }

    if (!probeResult?.ok) {
      const detail = probeResult?.detail || probeResult?.error || 'smoke-probe-failed';
      recordBadTag(badTagsPath, manifest.tag, `smoke-probe-failed:${detail}`, { nowMs });
      await sendNtfyAlert(ntfyTarget, {
        title: 'ruvnet-brain smoke probe failed',
        message: `Tag=${manifest.tag} failed smoke probe on slot=${inactiveSlot} (${detail}). Recorded in bad-tags.json; active slot=${state.currentSlot || 'none'} untouched.`,
        priority: 'high',
        tags: ['rotating_light', 'test_tube'],
        fetchImpl,
      });
      return {
        status: 'aborted',
        reason: 'smoke-probe-failed',
        detail,
        tag: manifest.tag,
        activeSlot: state.currentSlot,
      };
    }

    // 7. Atomically flip BOTH `current` dir symlink AND `run/worker-current.sock` symlink
    const nextLink = `${currentLink}.next.${process.pid}`;
    try {
      fs.unlinkSync(nextLink);
    } catch {
      // Ignore if not present.
    }
    fs.symlinkSync(path.join('slots', inactiveSlot), nextLink);
    fs.renameSync(nextLink, currentLink);

    fs.mkdirSync(runDir, { recursive: true });
    const nextSocketLink = `${currentSocketLink}.next.${process.pid}`;
    try {
      fs.unlinkSync(nextSocketLink);
    } catch {
      // Ignore if not present.
    }
    fs.symlinkSync(slotSocket, nextSocketLink);
    fs.renameSync(nextSocketLink, currentSocketLink);

    // 8. Signal frontend reload (SIGHUP) — MUST succeed before persisting state.json
    if (typeof reloadFrontend === 'function') {
      await reloadFrontend({
        slot: inactiveSlot,
        slotDir,
        socketPath: slotSocket,
        currentSocketLink,
        manifest,
      });
    }

    // 9. Persist updated state and ETag (only after reload succeeds)
    const newState = {
      currentSlot: inactiveSlot,
      currentGen: manifest.gen,
      currentTag: manifest.tag,
      builtAt: manifest.builtAt,
      updatedAt: new Date(nowMs).toISOString(),
    };
    writeJsonAtomic(statePath, newState);
    if (responseEtag) {
      fs.writeFileSync(etagPath, `${responseEtag}\n`, 'utf8');
    }

    // 10. Check corpus freshness
    const freshness = await checkFreshness(manifest.builtAt, {
      nowMs,
      maxAgeMs: freshnessMaxAgeMs,
      ntfyTarget,
      fetchImpl,
      stateDir: dataDir,
    });

    return {
      status: 'updated',
      slot: inactiveSlot,
      previousSlot: state.currentSlot,
      gen: manifest.gen,
      tag: manifest.tag,
      builtAt: manifest.builtAt,
      freshness,
    };
  } finally {
    releaseLock(lockPath);
  }
}

function parseCliArgs(argv) {
  const args = {
    dataDir: process.env.RUVNET_DATA_DIR || DEFAULT_DATA_DIR,
    manifestUrl: process.env.RUVNET_MANIFEST_URL || '',
    signatureUrl: process.env.RUVNET_SIGNATURE_URL || null,
    archiveUrl: process.env.RUVNET_ARCHIVE_URL || null,
    publicKeyPath: process.env.RUVNET_SIGNING_PUBKEY || '/etc/ruvnet-brain/corpus-signing.pub.pem',
    ntfyTarget: process.env.RUVNET_NTFY_URL || null,
    allowRollback: false,
    manageSystemd: process.env.RUVNET_MANAGE_SYSTEMD !== '0',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--allow-rollback') args.allowRollback = true;
    else if (flag === '--data-dir' && argv[i + 1]) args.dataDir = argv[++i];
    else if (flag === '--manifest-url' && argv[i + 1]) args.manifestUrl = argv[++i];
    else if (flag === '--signature-url' && argv[i + 1]) args.signatureUrl = argv[++i];
    else if (flag === '--archive-url' && argv[i + 1]) args.archiveUrl = argv[++i];
    else if (flag === '--pubkey' && argv[i + 1]) args.publicKeyPath = argv[++i];
    else if (flag === '--ntfy-url' && argv[i + 1]) args.ntfyTarget = argv[++i];
  }
  return args;
}

async function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.manifestUrl) {
    console.error('ERROR: --manifest-url or RUVNET_MANIFEST_URL is required');
    process.exit(2);
  }
  const publicKeyPem = fs.readFileSync(opts.publicKeyPath, 'utf8');

  const result = await pullCorpusOnce({
    dataDir: opts.dataDir,
    manifestUrl: opts.manifestUrl,
    signatureUrl: opts.signatureUrl,
    archiveUrl: opts.archiveUrl,
    publicKeyPem,
    allowRollback: opts.allowRollback,
    ntfyTarget: opts.ntfyTarget,
    socketForSlot: (slot) => path.join(opts.dataDir, 'run', `worker-${slot}.sock`),
    warmWorker: opts.manageSystemd
      ? async ({ slot, socketPath }) => {
          try { fs.unlinkSync(socketPath); } catch { /* ignore stale socket */ }
          execFileSync('systemctl', ['restart', `ruvnet-mcp-worker@${slot}.service`], { stdio: 'inherit' });
          const deadline = Date.now() + 15000;
          while (Date.now() < deadline) {
            if (fs.existsSync(socketPath)) return;
            await new Promise((r) => setTimeout(r, 100));
          }
        }
      : null,
    reloadFrontend: opts.manageSystemd
      ? () => {
          execFileSync('systemctl', ['reload-or-restart', 'ruvnet-mcp-frontend.service'], { stdio: 'inherit' });
        }
      : null,
  });

  console.log(JSON.stringify(result, null, 2));
  if (result.status === 'error' || result.status === 'aborted') {
    process.exitCode = 1;
  }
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
  runCli().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
