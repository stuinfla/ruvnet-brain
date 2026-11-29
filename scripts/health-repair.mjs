#!/usr/bin/env node
/**
 * health-repair.mjs — the EXECUTOR behind the console's health recommendations.
 *
 * The console used to detect a corrupt memory store, score it 49/100, render it into a card, and
 * offer nothing. Stuart, 2026-07-21: "when it finds a problem, the fact that it didn't recommend a
 * fix is unconscionable." This is the other half — the part that actually repairs.
 *
 * Actions matching remedy-registry.mjs:
 *
 *   --repair-memory   REINDEX a corrupt AgentDB store (index damage, never data loss)
 *   --train-learning  run one training cycle
 *   --distill-fleet   distill embedded-but-unmined stores (snapshots each first)
 *   --version-sync    reconcile RVF-GENERATIONS.json with live .big.rvf stores on disk
 *   --agentdb-fleet   snapshot, purge unembedded telemetry noise, and REINDEX fixable AgentDB stores
 *
 * DISCIPLINE, learned the hard way tonight:
 *   • Back up BEFORE touching, using sqlite's own .backup — `cp` on a live WAL database silently
 *     truncates the newest transactions (standing lesson, proven by experiment).
 *   • Count rows before AND after, and refuse to report success if they differ.
 *   • Never hand-roll learning: the flush/train paths shell out to rUv's own `ruflo hooks`.
 *   • Every result is DERIVED from a re-measurement, never asserted from an exit code.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { findStores, diagnose } from './memory-doctor.mjs';
import { distillLearning } from '../plugin/scripts/learning-store.mjs';
import { learningContext } from '../plugin/scripts/runtime-preferences.mjs';
import { resolveRuflo } from '../plugin/scripts/ruflo-bin.mjs';
import { projectDirectory } from '../plugin/scripts/project-identity.mjs';
import { isDirectInvocation } from '../plugin/scripts/entrypoint.mjs';
import { withLock, writeAtomic } from './user-settings.mjs';
import { newestSnapshot, snapshotInventory, MTIME_GRACE_MS } from './snapshot-freshness.mjs';

const HOME = os.homedir();
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUFLO_ENV = { ...process.env, RUFLO_DAEMON_AUTOSTART: '0', CLAUDE_FLOW_AUTO_UPDATE: 'false' };

export const MAX_BACKUP_RETENTION = 5;
export const AGENTDB_NOISE_NAMESPACES = Object.freeze([
  'hooks:pre-bash',
  'hooks:post-bash',
  'hooks:pre-edit',
  'hooks:post-edit',
  'command-history',
  'command-results',
  'performance-metrics',
  'notifications',
]);
const NOISE_SQL_LIST = AGENTDB_NOISE_NAMESPACES.map((ns) => `'${ns}'`).join(',');

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const argValue = (f) => {
  const idx = argv.indexOf(f);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
};
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

const sqlite = (db, sql) => execFileSync('sqlite3', [db, '.timeout 5000', sql], {
  encoding: 'utf8',
  timeout: 120_000,
}).trim();

const sqliteReadOnly = (db, sql) => {
  const wal = fs.existsSync(`${db}-wal`) || fs.existsSync(`${db}-shm`);
  const uri = `file:${encodeURI(db)}?mode=ro${wal ? '' : '&immutable=1'}`;
  return execFileSync('sqlite3', [uri, sql], {
    encoding: 'utf8',
    timeout: 20_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
};

const escapeDotString = (value) => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const escapeSqlString = (value) => String(value).replace(/'/g, "''");

export function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytes;
    while ((bytes = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytes));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function sqliteIntegrityCheck(db) {
  const raw = execFileSync('sqlite3', [db, '.timeout 5000', 'PRAGMA integrity_check;'], {
    encoding: 'utf8',
    timeout: 60_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  return raw.split('\n')[0] || 'unknown';
}

export function pruneBackups(dir, matchFn, maxKeep = MAX_BACKUP_RETENTION) {
  if (!Number.isInteger(maxKeep) || maxKeep < 1 || !dir || !fs.existsSync(dir)) return [];
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch { return []; }
  const candidates = [];
  for (const name of entries) {
    if (name.startsWith('.') || /-(?:wal|shm|journal)$/i.test(name) || !matchFn(name)) continue;
    const full = path.join(dir, name);
    try {
      const st = fs.lstatSync(full);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      candidates.push({ path: full, name, mtimeMs: st.mtimeMs });
    } catch { /* ignore transient entry */ }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  const removed = [];
  for (const victim of candidates.slice(maxKeep)) {
    try {
      fs.unlinkSync(victim.path);
      for (const suffix of ['-wal', '-shm', '-journal']) {
        try { fs.rmSync(`${victim.path}${suffix}`, { force: true }); } catch { /* ignore */ }
      }
      removed.push(victim.path);
    } catch { /* best-effort retention trim */ }
  }
  return removed;
}

/**
 * WAL-safe SQLite online backup: runs `.backup` with `.timeout 5000` into a hidden staged file,
 * falls back to `VACUUM INTO` if needed, normalizes away WAL sidecars, verifies `PRAGMA integrity_check`
 * === 'ok' (unless `allowCorruptSource` permits retaining an exact `.backup` of an already-corrupt DB
 * when `VACUUM INTO` cannot rebuild it), atomically renames into place, and trims backup retention.
 */
export function walSafeBackup(srcDb, destDb, {
  allowCorruptSource = false,
  maxKeep = MAX_BACKUP_RETENTION,
  retentionDir = path.dirname(destDb),
  retentionMatch = null,
} = {}) {
  if (!srcDb || !fs.existsSync(srcDb)) throw new Error(`source DB not found: ${srcDb}`);
  const srcStat = fs.lstatSync(srcDb);
  if (!srcStat.isFile() || srcStat.isSymbolicLink()) throw new Error(`source DB is not a regular file: ${srcDb}`);

  fs.mkdirSync(path.dirname(destDb), { recursive: true });
  const tmpDest = path.join(
    path.dirname(destDb),
    `.${path.basename(destDb)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  );
  const cleanupStaged = () => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      try { fs.rmSync(`${tmpDest}${suffix}`, { force: true }); } catch { /* clean */ }
    }
  };
  const finalizeStagedIntegrity = () => {
    try { sqlite(tmpDest, 'PRAGMA journal_mode=DELETE;'); } catch { /* corrupt backups may refuse mode switch */ }
    for (const suffix of ['-wal', '-shm', '-journal']) {
      try { fs.rmSync(`${tmpDest}${suffix}`, { force: true }); } catch { /* clean */ }
    }
    const ic = sqliteIntegrityCheck(tmpDest);
    for (const suffix of ['-wal', '-shm', '-journal']) {
      try { fs.rmSync(`${tmpDest}${suffix}`, { force: true }); } catch { /* clean */ }
    }
    return ic;
  };

  const tryOnlineBackup = () => {
    cleanupStaged();
    execFileSync('sqlite3', [srcDb, '.timeout 5000', `.backup "${escapeDotString(tmpDest)}"`], {
      encoding: 'utf8',
      timeout: 120_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return finalizeStagedIntegrity();
  };

  const tryVacuumInto = () => {
    cleanupStaged();
    execFileSync('sqlite3', [srcDb, 'PRAGMA busy_timeout=5000;', `VACUUM INTO '${escapeSqlString(tmpDest)}';`], {
      encoding: 'utf8',
      timeout: 120_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return finalizeStagedIntegrity();
  };

  let method = 'backup';
  let integrity = null;
  let backupErr = null;
  try {
    try {
      integrity = tryOnlineBackup();
    } catch (e) {
      backupErr = e;
      integrity = null;
    }

    if (integrity !== 'ok') {
      let vacuumIntegrity = null;
      let vacuumErr = null;
      try {
        vacuumIntegrity = tryVacuumInto();
      } catch (e) {
        vacuumErr = e;
      }

      if (vacuumIntegrity === 'ok') {
        method = 'vacuum-into';
        integrity = 'ok';
      } else if (allowCorruptSource) {
        // An unrepairably corrupt DB may fail integrity_check even after .backup and refuse VACUUM INTO;
        // retain the .backup copy so REINDEX still has a pre-repair snapshot on disk.
        method = 'backup';
        try {
          integrity = tryOnlineBackup();
        } catch (e) {
          throw new Error(`backup failed: ${e.message}${vacuumErr ? `; VACUUM INTO failed: ${vacuumErr.message}` : ''}`);
        }
        if (!fs.existsSync(tmpDest) || fs.statSync(tmpDest).size === 0) {
          throw new Error(`backup produced empty output (${integrity || 'unknown'})`);
        }
      } else {
        const detail = vacuumErr?.message || backupErr?.message || `integrity_check returned ${integrity || vacuumIntegrity || 'unknown'}`;
        throw new Error(`WAL-safe backup verification failed: ${detail}`);
      }
    }

    fs.renameSync(tmpDest, destDb);
    for (const suffix of ['-wal', '-shm', '-journal']) {
      try { fs.rmSync(`${destDb}${suffix}`, { force: true }); } catch { /* clean */ }
    }
  } finally {
    cleanupStaged();
  }

  const sha256 = sha256File(destDb);
  if (retentionMatch && maxKeep > 0) {
    pruneBackups(retentionDir, retentionMatch, maxKeep);
  }
  return { backup: destDb, sha256, integrityOk: integrity === 'ok', integrity, method };
}

/**
 * Verify backup integrity (and optional SHA-256 receipt digest), stage a clean SQLite copy in the
 * target's directory via `.backup` / `VACUUM INTO`, atomically rename over `targetDb`, and remove
 * stale `-wal`/`-shm` sidecars ONLY after the verified atomic restore succeeds.
 */
export function restoreSqliteBackup(backupPath, targetDb, { expectedSha256 = null, allowCorruptBackup = false } = {}) {
  if (!backupPath || !fs.existsSync(backupPath)) throw new Error(`backup not found: ${backupPath}`);
  const st = fs.lstatSync(backupPath);
  if (!st.isFile() || st.isSymbolicLink()) throw new Error(`backup is not a regular file: ${backupPath}`);

  const actualSha = sha256File(backupPath);
  if (expectedSha256 && actualSha !== expectedSha256) {
    throw new Error(`backup digest mismatch (expected ${expectedSha256.slice(0, 12)}, got ${actualSha.slice(0, 12)})`);
  }

  if (!allowCorruptBackup) {
    let integrity;
    try {
      integrity = sqliteIntegrityCheck(backupPath);
    } catch (e) {
      throw new Error(`backup could not be verified: ${e.message}`);
    }
    if (integrity !== 'ok') {
      throw new Error(`backup failed PRAGMA integrity_check (${integrity})`);
    }
  } else {
    // Still verify SQLite magic header when restoring a known pre-repair corrupt-index snapshot.
    const fd = fs.openSync(backupPath, 'r');
    try {
      const hdr = Buffer.alloc(16);
      const n = fs.readSync(fd, hdr, 0, 16, 0);
      if (n < 16 || hdr.toString('utf8') !== 'SQLite format 3\0') {
        throw new Error('backup does not have a valid SQLite header');
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  fs.mkdirSync(path.dirname(targetDb), { recursive: true });
  const staged = path.join(
    path.dirname(targetDb),
    `.${path.basename(targetDb)}.restore-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`
  );
  try {
    if (allowCorruptBackup) {
      fs.copyFileSync(backupPath, staged);
    } else {
      walSafeBackup(backupPath, staged, { allowCorruptSource: false, maxKeep: 0 });
    }
    fs.renameSync(staged, targetDb);
  } finally {
    try { if (fs.existsSync(staged)) fs.rmSync(staged, { force: true }); } catch { /* ignore */ }
  }

  // Remove stale WAL/SHM sidecars ONLY after verified atomic restore of the main DB file.
  for (const suffix of ['-wal', '-shm']) {
    try { fs.rmSync(`${targetDb}${suffix}`, { force: true }); } catch { /* ignore */ }
  }

  if (!allowCorruptBackup) {
    const finalIntegrity = sqliteIntegrityCheck(targetDb);
    if (finalIntegrity !== 'ok') {
      throw new Error(`restored store failed PRAGMA integrity_check (${finalIntegrity})`);
    }
  }
  return { ok: true, db: targetDb, backup: backupPath, sha256: sha256File(targetDb), backupSha256: actualSha };
}

export function hasV3AgentDbSchema(dbPath) {
  if (!dbPath || !fs.existsSync(dbPath)) return false;
  try {
    const tables = sqliteReadOnly(
      dbPath,
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('memory_entries','reasoning_patterns');"
    ).split('\n').map((s) => s.trim()).filter(Boolean);
    if (!tables.includes('memory_entries') || !tables.includes('reasoning_patterns')) {
      return false;
    }
    const cols = sqliteReadOnly(dbPath, 'PRAGMA table_info(memory_entries);')
      .split('\n').map((line) => line.split('|')[1]?.trim()).filter(Boolean);
    return cols.includes('namespace') && cols.includes('embedding');
  } catch {
    return false;
  }
}

function unembeddedNoiseCount(dbPath) {
  try {
    const raw = sqliteReadOnly(
      dbPath,
      `SELECT count(*) FROM memory_entries WHERE namespace IN (${NOISE_SQL_LIST}) AND (embedding IS NULL OR length(embedding)=0);`
    );
    const n = parseInt(raw, 10);
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

export function quarantineFilePath(dbPath) {
  return `${dbPath}.quarantined.json`;
}

function cacheQuarantineLedger(cacheRoot) {
  return cacheRoot ? path.join(cacheRoot, 'quarantined-stores.json') : null;
}

export function readQuarantineRecord(dbPath, cacheRoot = null) {
  if (!dbPath) return null;
  let currentStat = null;
  try { currentStat = fs.lstatSync(dbPath); } catch { return null; }
  const matchesCurrent = (rec) => {
    if (!rec || typeof rec !== 'object') return false;
    if (rec.mtimeMs !== undefined && rec.size !== undefined) {
      return rec.mtimeMs === currentStat.mtimeMs && rec.size === currentStat.size;
    }
    return true;
  };
  const sidecar = quarantineFilePath(dbPath);
  if (fs.existsSync(sidecar)) {
    try {
      const rec = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
      if (matchesCurrent(rec)) return rec;
    } catch { /* ignore unreadable sidecar */ }
  }
  const ledger = cacheQuarantineLedger(cacheRoot);
  if (ledger && fs.existsSync(ledger)) {
    try {
      const map = JSON.parse(fs.readFileSync(ledger, 'utf8'));
      const rec = map?.[path.resolve(dbPath)];
      if (matchesCurrent(rec)) return rec;
    } catch { /* ignore unreadable ledger */ }
  }
  return null;
}

export function isQuarantinedStore(dbPath, cacheRoot = null) {
  return Boolean(readQuarantineRecord(dbPath, cacheRoot));
}

export function writeQuarantineRecord(dbPath, info, cacheRoot = null) {
  let st = null;
  try { st = fs.lstatSync(dbPath); } catch { /* missing */ }
  const record = {
    db: path.resolve(dbPath),
    at: new Date().toISOString(),
    mtimeMs: st?.mtimeMs ?? null,
    size: st?.size ?? null,
    ...info,
  };
  let wroteSidecar = false;
  try {
    writeAtomic(quarantineFilePath(dbPath), `${JSON.stringify(record, null, 2)}\n`);
    wroteSidecar = true;
  } catch { /* fall back to cache ledger if DB dir is read-only */ }
  const ledger = cacheQuarantineLedger(cacheRoot);
  if (ledger) {
    try {
      fs.mkdirSync(path.dirname(ledger), { recursive: true });
      withLock(ledger, () => {
        let map = {};
        try { map = JSON.parse(fs.readFileSync(ledger, 'utf8')) || {}; } catch { map = {}; }
        map[path.resolve(dbPath)] = record;
        writeAtomic(ledger, `${JSON.stringify(map, null, 2)}\n`);
      });
    } catch { /* best-effort ledger update */ }
  }
  return { wroteSidecar, record };
}

/**
 * Shared detector + executor predicate for `agentdb-fleet`.
 * Excludes backups, unreadable/schemaless/pre-v3 archives, and quarantined unrepairable stores.
 */
export function isFixableAgentDbStore(f, { cacheRoot = null } = {}) {
  if (!f || f.unreadable || f.schemaless || f.legacySchema) return false;
  if (Number(f.total || 0) <= 100) return false;
  const label = String(f.name || f.db || '');
  if (/\/backups?\//i.test(label) || /\.(?:rescue|bak)-/i.test(String(f.db || ''))) return false;
  if (f.db && isQuarantinedStore(f.db, cacheRoot)) return false;
  const noiseCount = f.unembeddedNoise ?? f.noise ?? 0;
  const isCorrupt = (f.findings || []).some((msg) => /CORRUPT/i.test(msg))
    || (Boolean(f.integrity) && f.integrity !== 'ok');
  return noiseCount > 500 || isCorrupt;
}

/** Every AgentDB store this repo knows about: the project's own, plus any passed explicitly. */
function resolveDb() {
  const explicit = argValue('--db');
  if (explicit) return explicit;
  return path.join(process.cwd(), '.swarm', 'memory.db');
}

/**
 * REINDEX a corrupt store. Index corruption ("wrong # of entries in index X") means the indexes
 * drifted from the table; the rows themselves are intact, so rebuilding indexes FROM the table is
 * lossless.
 */
function repairMemory() {
  const db = resolveDb();
  if (!fs.existsSync(db)) return { ok: false, log: `no memory store at ${db.replace(HOME, '~')}` };

  const before = sqlite(db, 'PRAGMA integrity_check;').split('\n')[0];
  if (before === 'ok') return { ok: true, log: 'store was already clean — nothing to repair', noop: true };

  const rowsBefore = Number(sqlite(db, 'SELECT COUNT(*) FROM memory_entries;'));
  const receiptPath = argValue('--receipt');
  if (receiptPath) {
    try {
      fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
      writeAtomic(receiptPath, JSON.stringify({ at: new Date().toISOString(), db, status: 'pending' }, null, 2));
    } catch (e) {
      return { ok: false, log: `refusing to repair — receipt path could not be written: ${e.message}` };
    }
  }

  // Backup FIRST via WAL-safe sqlite online backup / VACUUM INTO (never cp — a live WAL db loses transactions).
  const backup = `${db}.rescue-${stamp()}`;
  let bk;
  try {
    bk = walSafeBackup(db, backup, {
      allowCorruptSource: true,
      maxKeep: MAX_BACKUP_RETENTION,
      retentionMatch: (name) => name.startsWith(`${path.basename(db)}.rescue-`),
    });
  } catch (e) {
    return { ok: false, log: `refusing to repair — could not back up first: ${e.message}` };
  }

  if (receiptPath) {
    try {
      writeAtomic(receiptPath, JSON.stringify({
        at: new Date().toISOString(),
        db,
        backup,
        backupSha256: bk.sha256,
        integrityOk: bk.integrityOk,
        method: bk.method,
      }, null, 2));
    } catch (e) {
      return { ok: false, log: `refusing to repair — backup receipt could not be written: ${e.message}`, backup };
    }
  }

  try { sqlite(db, 'REINDEX;'); }
  catch (e) { return { ok: false, log: `REINDEX failed: ${e.message}. Your backup is at ${backup.replace(HOME, '~')}`, backup }; }

  // PROVE it, rather than trusting REINDEX's exit code.
  const after = sqlite(db, 'PRAGMA integrity_check;').split('\n')[0];
  const rowsAfter = Number(sqlite(db, 'SELECT COUNT(*) FROM memory_entries;'));

  if (after !== 'ok') return { ok: false, log: `still corrupt after REINDEX: ${after}. Backup: ${backup.replace(HOME, '~')}`, backup };
  if (rowsAfter !== rowsBefore) {
    return { ok: false, log: `ROW COUNT CHANGED (${rowsBefore} → ${rowsAfter}) — treating as data loss. Restore: ${backup.replace(HOME, '~')}`, backup };
  }
  return {
    ok: true,
    log: `repaired — integrity ok, ${rowsAfter} entries intact (was ${rowsBefore}). Backup: ${backup.replace(HOME, '~')} (sha256 ${bk.sha256.slice(0, 12)})`,
    backup,
    backupSha256: bk.sha256,
  };
}

/** One explicit training cycle in the same learner the Console measures. */
function trainLearning() {
  const requestedProject = argValue('--project');
  const project = learningContext({ cwd: requestedProject || process.env.RUVNET_BRAIN_PROJECT_DIR || projectDirectory() }).projectDir;
  const context = learningContext({ cwd: project });
  if (!context.enabled) return { ok: true, noop: true, log: 'learning is switched off — queued evidence and learner are untouched' };
  const ruflo = resolveRuflo();
  if (!ruflo) return { ok: false, log: 'ruflo is not on this machine — install it with `npm i -g ruflo@latest` to enable learning' };
  try {
    const evidence = distillLearning(ruflo, context, {
      deadline: Date.now() + 30_000,
      maxStepMs: 12_000,
      allowed: () => {
        const current = learningContext({ cwd: project });
        return current.enabled && current.scope === context.scope && current.queueDir === context.queueDir;
      },
    });
    const delta = Number(evidence.patternDelta);
    const hasNewPatterns = evidence.completed && Number.isFinite(delta) && delta > 0;
    const verified = Boolean(evidence.completed && (hasNewPatterns || evidence.deduplicated || evidence.progressed));
    let log;
    if (hasNewPatterns) {
      log = `verified ${delta} new structural pattern${delta === 1 ? '' : 's'} in ${evidence.db}; no ratified lessons claimed; snapshot ${evidence.snapshot || 'retained'}`;
    } else if (verified) {
      const processed = evidence.processedObservations ?? evidence.cursorDelta ?? 'eligible';
      log = `verified distillation progress in ${evidence.db} (${processed} observation(s) processed and deduplicated into existing patterns — 0 new patterns needed); no ratified lessons claimed; snapshot ${evidence.snapshot || 'retained'}`;
    } else {
      log = `distillation returned without measurable pattern or cursor progress in ${evidence.db}; recorded observations remain separate; snapshot retained`;
    }
    return { ok: verified, log, evidence };
  } catch (e) {
    return { ok: false, log: `canonical distillation unavailable (${e?.message || 'error'}); observations and pending queue retained` };
  }
}

/**
 * Distill every store that is embedded but has never been mined into patterns.
 */
function distillFleet() {
  const ruflo = resolveRuflo();
  if (!ruflo) return { ok: false, log: 'ruflo is not on this machine — install it with `npm i -g ruflo@latest` to distill' };

  const scope = has('--root') && argValue('--root') ? path.resolve(argValue('--root')) : null;
  const targets = [];
  const corrupt = [];
  let found = [];
  try { found = scope ? findStores(scope) : findStores(); } catch { found = []; }
  for (const db of found) {
    const resolved = path.resolve(db);
    let d;
    try { d = diagnose(resolved); } catch { continue; }
    if (d.unreadable || d.schemaless || !d.total) continue;
    if (d.cover < 0.5 || (d.patterns ?? 0) > 0) continue;
    if (d.integrity && d.integrity !== 'ok') { corrupt.push(d.name); continue; }
    targets.push({ db: resolved, name: d.name, before: d.patterns ?? 0 });
  }
  const corruptNote = corrupt.length
    ? ` ${corrupt.length} store${corrupt.length === 1 ? ' was' : 's were'} skipped as corrupt and must be repaired before ${corrupt.length === 1 ? 'it' : 'they'} can be distilled: ${corrupt.slice(0, 5).join(', ')}${corrupt.length > 5 ? '…' : ''}.`
    : '';
  if (!targets.length) {
    return { ok: !corrupt.length, log: `no stores were distillable — every embedded store already has patterns.${corruptNote}`, noop: true };
  }

  const done = [];
  const failed = [];
  const receiptPath = argValue('--receipt') || null;
  const receipt = [];
  const writeReceipt = () => {
    if (!receiptPath) return true;
    try {
      fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
      writeAtomic(receiptPath, JSON.stringify({ at: new Date().toISOString(), stores: receipt }, null, 2));
      return true;
    } catch { return false; }
  };

  for (const t of targets) {
    const dir = path.join(path.dirname(t.db), 'backups');
    const backupStartedAt = Date.now();
    let priorSnapshots;
    try { priorSnapshots = snapshotInventory(dir); }
    catch (error) { failed.push(`${t.name}: refused to distill — ${error.message}`); continue; }
    try { execFileSync(ruflo, ['memory', 'backup', '--db', t.db, '--dir', dir, '--keep', String(MAX_BACKUP_RETENTION)], { env: RUFLO_ENV, stdio: 'ignore', timeout: 300_000 }); }
    catch (e) { failed.push(`${t.name}: refused to distill — snapshot failed (${String(e.message).slice(0, 80)})`); continue; }
    const snapshot = newestSnapshot(dir, backupStartedAt, MTIME_GRACE_MS, priorSnapshots);
    if (!snapshot) {
      failed.push(`${t.name}: refused to distill — snapshot reported success but no fresh file landed in ${dir}`);
      continue;
    }
    pruneBackups(dir, (n) => /\.(db|sqlite|bak)$/i.test(n) || /memory.*\d/.test(n), MAX_BACKUP_RETENTION);
    const snapshotSha256 = sha256File(snapshot);
    receipt.push({ db: t.db, name: t.name, backupDir: dir, snapshot, snapshotSha256 });
    if (!writeReceipt()) {
      failed.push(`${t.name}: refused to distill — requested undo receipt could not be written`);
      continue;
    }

    try {
      execFileSync(ruflo, ['memory', 'distill', 'run', '--db', t.db, '--judge', 'structural', '--budget-usd', '0'],
        { env: RUFLO_ENV, stdio: 'ignore', timeout: 1_800_000 });
    } catch (e) { failed.push(`${t.name}: distill failed (${String(e.message).slice(0, 80)}); snapshot kept in ${dir.replace(HOME, '~')}`); continue; }

    let after = t.before;
    try { after = Number(sqlite(t.db, 'SELECT count(*) FROM reasoning_patterns;')) || 0; } catch { /* unreadable */ }
    if (after > t.before) done.push(`${t.name}: +${after - t.before} patterns`);
    else failed.push(`${t.name}: ran but produced no new patterns (still ${after})`);
  }

  const log = [
    done.length ? `distilled ${done.length} store${done.length === 1 ? '' : 's'} — ${done.join(', ')}` : 'no store gained patterns',
    failed.length ? `${failed.length} did not: ${failed.join('; ')}` : '',
    corruptNote.trim(),
  ].filter(Boolean).join('. ');
  return { ok: done.length > 0, log };
}

/**
 * Reconcile RVF-GENERATIONS.json against live `*.big.rvf` files on disk (both added AND removed)
 * atomically under `withLock`, write an optional receipt, and perform an immediate re-check.
 */
export function syncVersionManifest({
  kbDir = process.env.RUVNET_BRAIN_KB || path.join(process.env.RUVNET_CONSOLE_ROOT || HOME, '.cache', 'ruvnet-brain', 'kb'),
  repoDir = REPO,
  receiptPath = null,
} = {}) {
  const genPath = path.join(kbDir, 'RVF-GENERATIONS.json');
  const pkgPath = path.join(repoDir, 'package.json');
  const pkgVer = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || '';
  if (!pkgVer) return { ok: false, log: `missing version in ${pkgPath}` };
  if (!fs.existsSync(kbDir)) return { ok: false, log: `KB directory not found: ${kbDir}` };

  fs.mkdirSync(kbDir, { recursive: true });
  const held = withLock(genPath, () => {
    let gen = null;
    if (fs.existsSync(genPath)) {
      try { gen = JSON.parse(fs.readFileSync(genPath, 'utf8')); } catch { gen = null; }
    }
    if (!gen || typeof gen !== 'object' || Array.isArray(gen)) {
      gen = {
        schemaVersion: 2,
        kind: 'ruvnet-brain-runtime-generation-ledger',
        brainVersion: pkgVer,
        releaseTag: `v${pkgVer}`,
        sourceSnapshot: null,
        stores: {},
      };
    }
    gen.stores = gen.stores && typeof gen.stores === 'object' && !Array.isArray(gen.stores) ? { ...gen.stores } : {};

    const rvfFiles = fs.readdirSync(kbDir).filter((f) => f.endsWith('.big.rvf')).sort();
    const onDisk = new Map();
    for (const f of rvfFiles) {
      onDisk.set(f.replace(/\.big\.rvf$/, ''), f);
    }

    const added = [];
    const removed = [];
    for (const [name, f] of onDisk) {
      const full = path.join(kbDir, f);
      const st = fs.statSync(full);
      const prev = gen.stores[name];
      if (!prev) {
        gen.stores[name] = {
          file: f,
          sha256: sha256File(full),
          bytes: st.size,
          model: 'Xenova/bge-base-en-v1.5',
          dimensions: 768,
          sourceCommit: null,
          builtUtc: st.mtime.toISOString(),
        };
        added.push(name);
      } else {
        const changedBytes = prev.bytes !== st.size || !prev.sha256 || prev.file !== f;
        gen.stores[name] = {
          ...prev,
          file: f,
          bytes: st.size,
          ...(changedBytes ? { sha256: sha256File(full) } : {}),
        };
      }
    }

    for (const name of Object.keys(gen.stores)) {
      if (!onDisk.has(name)) {
        delete gen.stores[name];
        removed.push(name);
      }
    }

    gen.brainVersion = pkgVer;
    gen.releaseTag = `v${pkgVer}`;
    writeAtomic(genPath, `${JSON.stringify(gen, null, 2)}\n`);
    return { added, removed, diskNames: [...onDisk.keys()].sort() };
  });

  if (held.timedOut) {
    return { ok: false, log: `could not acquire lock on ${genPath} within timeout` };
  }

  // Immediate post-write re-check against disk reality.
  const recheckGen = JSON.parse(fs.readFileSync(genPath, 'utf8'));
  const diskAfter = fs.readdirSync(kbDir).filter((f) => f.endsWith('.big.rvf')).map((f) => f.replace(/\.big\.rvf$/, '')).sort();
  const manifestAfter = Object.keys(recheckGen.stores || {}).sort();
  const verified = recheckGen.brainVersion === pkgVer
    && recheckGen.releaseTag === `v${pkgVer}`
    && diskAfter.length === manifestAfter.length
    && diskAfter.every((n, i) => n === manifestAfter[i]);

  const result = {
    ok: verified,
    kind: 'version-sync',
    at: new Date().toISOString(),
    kbDir,
    genPath,
    brainVersion: pkgVer,
    releaseTag: `v${pkgVer}`,
    storeCount: diskAfter.length,
    manifestCount: manifestAfter.length,
    added: held.value.added,
    removed: held.value.removed,
    manifestSha256: sha256File(genPath),
    verified,
    log: verified
      ? `Synced ${diskAfter.length} RVF store(s) to v${pkgVer} (${held.value.added.length} added, ${held.value.removed.length} removed).`
      : `Post-sync recheck failed for ${genPath}: manifest has ${manifestAfter.length} vs ${diskAfter.length} on disk.`,
  };

  if (receiptPath) {
    fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
    writeAtomic(receiptPath, `${JSON.stringify(result, null, 2)}\n`);
  }
  return result;
}

/**
 * Snapshot, purge unembedded telemetry noise, and REINDEX fixable v3 AgentDB stores.
 * Skips pre-v3 archived schemas cleanly and quarantines unrepairable corrupt DBs so they never loop.
 */
export function healAgentDbFleet({
  root = null,
  dbs = null,
  receiptPath = null,
  cacheRoot = path.join(process.env.RUVNET_CONSOLE_ROOT || HOME, '.cache', 'ruvnet-brain'),
} = {}) {
  let found = [];
  if (Array.isArray(dbs)) found = dbs;
  else {
    try { found = root ? findStores(path.resolve(root)) : findStores(); } catch { found = []; }
  }

  const repaired = [];
  const quarantined = [];
  const skippedPreV3 = [];
  const skippedQuarantined = [];
  const failed = [];
  const receiptStores = [];

  const flushReceipt = () => {
    if (!receiptPath) return true;
    try {
      fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
      writeAtomic(receiptPath, `${JSON.stringify({
        at: new Date().toISOString(),
        stores: receiptStores,
        repaired,
        quarantined,
        skippedPreV3,
        skippedQuarantined,
        failed,
      }, null, 2)}\n`);
      return true;
    } catch {
      return false;
    }
  };

  if (receiptPath && !flushReceipt()) {
    return { ok: false, log: `refusing to heal fleet — receipt path ${receiptPath} could not be written`, repaired, quarantined, skippedPreV3, skippedQuarantined, failed };
  }

  for (const rawDb of found) {
    const dbPath = path.resolve(rawDb);
    if (!fs.existsSync(dbPath)) continue;
    if (isQuarantinedStore(dbPath, cacheRoot)) {
      skippedQuarantined.push(dbPath);
      continue;
    }

    let d;
    try { d = diagnose(dbPath); }
    catch (e) {
      failed.push({ db: dbPath, error: e.message });
      continue;
    }
    if (d.unreadable) {
      const q = writeQuarantineRecord(dbPath, { reason: `unreadable: ${d.unreadable}`, stage: 'diagnose' }, cacheRoot);
      quarantined.push({ db: dbPath, name: d.name, reason: q.record.reason });
      continue;
    }
    if (d.schemaless || !hasV3AgentDbSchema(dbPath)) {
      skippedPreV3.push({ db: dbPath, name: d.name });
      continue;
    }

    const noise = unembeddedNoiseCount(dbPath);
    const entry = {
      name: d.name,
      db: dbPath,
      total: d.total,
      noise: d.noise,
      unembeddedNoise: noise,
      integrity: d.integrity,
      findings: d.findings,
      legacySchema: false,
    };
    if (!isFixableAgentDbStore(entry, { cacheRoot })) continue;

    const isCorrupt = Boolean(d.integrity && d.integrity !== 'ok');
    const bak = `${dbPath}.bak-heal-${stamp()}`;
    let bk;
    try {
      bk = walSafeBackup(dbPath, bak, {
        allowCorruptSource: isCorrupt,
        maxKeep: MAX_BACKUP_RETENTION,
        retentionMatch: (name) => name.startsWith(`${path.basename(dbPath)}.bak-heal-`),
      });
    } catch (e) {
      failed.push({ db: dbPath, name: d.name, error: `backup failed: ${e.message}` });
      continue;
    }

    receiptStores.push({
      db: dbPath,
      name: d.name,
      backupDir: path.dirname(bak),
      snapshot: bak,
      snapshotSha256: bk.sha256,
    });
    if (receiptPath && !flushReceipt()) {
      failed.push({ db: dbPath, name: d.name, error: 'receipt write failed before mutation' });
      continue;
    }

    let deletedRows = 0;
    const beforeTotal = Number(d.total || 0);
    let mutationError = null;
    try {
      if (noise > 500) {
        const beforeNoise = unembeddedNoiseCount(dbPath);
        sqlite(dbPath, `BEGIN IMMEDIATE; DELETE FROM memory_entries WHERE namespace IN (${NOISE_SQL_LIST}) AND (embedding IS NULL OR length(embedding)=0); COMMIT;`);
        const afterNoise = unembeddedNoiseCount(dbPath);
        deletedRows = Math.max(0, beforeNoise - afterNoise);
      }
      sqlite(dbPath, 'REINDEX;');
      const midIc = sqliteIntegrityCheck(dbPath);
      if (midIc === 'ok') {
        sqlite(dbPath, 'VACUUM;');
      }
    } catch (e) {
      mutationError = e.message;
    }

    let afterIc = 'unknown';
    try { afterIc = sqliteIntegrityCheck(dbPath); } catch (e) { afterIc = e.message; }
    const remainingNoise = unembeddedNoiseCount(dbPath);

    if (afterIc !== 'ok') {
      const reason = mutationError ? `${mutationError}; integrity=${afterIc}` : `still corrupt after REINDEX (${afterIc})`;
      // Remove quarantined store from restore-store-backups receipt so fleet undo doesn't fail on an unrepairable DB
      const idx = receiptStores.findIndex((s) => s.db === dbPath);
      if (idx >= 0) {
        receiptStores.splice(idx, 1);
        flushReceipt();
      }
      writeQuarantineRecord(dbPath, { reason, backup: bak, backupSha256: bk.sha256 }, cacheRoot);
      quarantined.push({ db: dbPath, name: d.name, reason, backup: bak, backupSha256: bk.sha256 });
      continue;
    }
    if (mutationError) {
      failed.push({ db: dbPath, name: d.name, error: mutationError, backup: bak });
      continue;
    }
    if (remainingNoise > 500) {
      failed.push({ db: dbPath, name: d.name, error: `${remainingNoise} unembedded noise rows remain after cleanup`, backup: bak });
      continue;
    }

    const afterTotal = Number(sqlite(dbPath, 'SELECT COUNT(*) FROM memory_entries;')) || 0;
    repaired.push({
      db: dbPath,
      name: d.name,
      deletedRows,
      beforeTotal,
      afterTotal,
      integrity: afterIc,
      backup: bak,
      backupSha256: bk.sha256,
    });
  }

  flushReceipt();
  const ok = failed.length === 0;
  const parts = [];
  if (repaired.length) parts.push(`repaired ${repaired.length} store(s)`);
  if (quarantined.length) parts.push(`quarantined ${quarantined.length} unrepairable store(s)`);
  if (skippedPreV3.length) parts.push(`skipped ${skippedPreV3.length} pre-v3 archive(s)`);
  if (skippedQuarantined.length) parts.push(`skipped ${skippedQuarantined.length} already-quarantined store(s)`);
  if (failed.length) parts.push(`${failed.length} failed (${failed.map((f) => `${f.name || f.db}: ${f.error}`).join('; ')})`);
  const log = parts.length ? parts.join(' · ') : 'no fixable AgentDB stores needed repair';
  return { ok, repaired, quarantined, skippedPreV3, skippedQuarantined, failed, stores: receiptStores, log };
}

if (isDirectInvocation(import.meta.url)) {
  const action = has('--repair-memory') ? repairMemory
    : has('--train-learning') ? trainLearning
      : has('--distill-fleet') ? distillFleet
        : has('--version-sync') ? () => syncVersionManifest({
          ...(argValue('--kb-dir') ? { kbDir: argValue('--kb-dir') } : {}),
          ...(argValue('--repo') ? { repoDir: argValue('--repo') } : {}),
          ...(argValue('--receipt') ? { receiptPath: argValue('--receipt') } : {}),
        })
          : has('--agentdb-fleet') ? () => healAgentDbFleet({
            ...(argValue('--root') ? { root: argValue('--root') } : {}),
            ...(argValue('--db') ? { dbs: [argValue('--db')] } : {}),
            ...(argValue('--receipt') ? { receiptPath: argValue('--receipt') } : {}),
            ...(argValue('--cache-root') ? { cacheRoot: argValue('--cache-root') } : {}),
          })
            : null;

  if (!action) {
    console.log('health-repair — repair actions behind the console\'s health recommendations\n');
    console.log('  --repair-memory [--db <path>]   REINDEX a corrupt AgentDB store (backs up first, proves row count)');
    console.log('  --train-learning                run one training cycle');
    console.log('  --distill-fleet [--root <dir>]  distill embedded-but-unmined stores (snapshots each first)');
    console.log('  --version-sync [--kb-dir <dir>] reconcile RVF-GENERATIONS.json to live .big.rvf stores');
    console.log('  --agentdb-fleet [--root <dir>]  snapshot, clean unembedded telemetry noise, REINDEX v3 stores');
    process.exit(2);
  }

  const res = action();
  console.log(res.log);
  process.exit(res.ok ? 0 : 1);
}
