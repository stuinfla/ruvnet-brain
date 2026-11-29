import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

import {
  distillLearning,
  parseDistillDetails,
  parseDistillRunSummary,
} from '../../plugin/scripts/learning-store.mjs';
import {
  MAX_BACKUP_RETENTION,
  healAgentDbFleet,
  pruneBackups,
  restoreSqliteBackup,
  sha256File,
  sqliteIntegrityCheck,
  syncVersionManifest,
  walSafeBackup,
} from '../../scripts/health-repair.mjs';
import {
  HANDLED_UNDO_KINDS,
  apply,
  consoleRootFromEnvironment,
  receiptedApply,
  undo,
} from '../../scripts/onboarding-console.mjs';
import {
  REMEDIES,
  UNDO_KINDS,
  assertRegistryClosure,
  planFor,
} from '../../scripts/remedy-registry.mjs';
import {
  createSuiteUpdater,
  coordinatorSourceIdentity,
} from '../../scripts/console-suite-update.mjs';
import {
  reconcileMcp,
  readRepoPinnedPackages,
  resolveToolBinary,
} from '../../scripts/reconcile-project.mjs';
import { findShadows, purgeShadows } from '../../scripts/stack-sync.mjs';
import { consoleFixtureEnvironment } from '../helpers/console-fixture-environment.mjs';
import { makeRunner } from './helpers/console-child.mjs';

const REPO = path.resolve(import.meta.dirname, '../..');
const CONSOLE_SCRIPT = path.join(REPO, 'scripts', 'onboarding-console.mjs');
const HEALTH_REPAIR_SCRIPT = path.join(REPO, 'scripts', 'health-repair.mjs');

const cleanupDirs = [];
const cleanupChildren = [];

function mkTmp(prefix = 'v541-remedies-') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (cleanupChildren.length) {
    const child = cleanupChildren.pop();
    try { if (child && !child.killed) child.kill('SIGKILL'); } catch { /* ignore */ }
  }
  while (cleanupDirs.length) {
    const dir = cleanupDirs.pop();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function sql(db, query) {
  return execFileSync('sqlite3', [db], {
    input: `.timeout 5000\n${query}\n`,
    encoding: 'utf8',
  }).trim();
}

function seedV3AgentDb(file, { realRows = 120, noiseRows = 0, patterns = 1 } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const now = Date.now();
  const stmts = [
    'PRAGMA journal_mode=WAL;',
    'CREATE TABLE IF NOT EXISTS memory_entries (id TEXT PRIMARY KEY, key TEXT, value TEXT, namespace TEXT, status TEXT, tags TEXT, metadata TEXT, type TEXT, created_at INTEGER, updated_at INTEGER, access_count INTEGER DEFAULT 0, last_accessed_at INTEGER, embedding BLOB);',
    'CREATE INDEX IF NOT EXISTS idx_memory_ns ON memory_entries(namespace);',
    'CREATE TABLE IF NOT EXISTS reasoning_patterns (id TEXT PRIMARY KEY, name TEXT);',
    'CREATE TABLE IF NOT EXISTS episodes (id TEXT PRIMARY KEY, created_at INTEGER);',
  ];
  for (let i = 0; i < realRows; i++) {
    stmts.push(`INSERT INTO memory_entries (id, key, value, namespace, created_at, updated_at, embedding) VALUES ('r-${i}', 'key-${i}', 'val-${i}', 'default', ${now - 3600_000}, ${now - 3600_000}, X'01020304');`);
  }
  for (let i = 0; i < noiseRows; i++) {
    const ns = i % 2 === 0 ? 'hooks:pre-bash' : 'command-history';
    stmts.push(`INSERT INTO memory_entries (id, key, value, namespace, created_at, updated_at, embedding) VALUES ('n-${i}', 'noise-${i}', 'noise', '${ns}', ${now - 3600_000}, ${now - 3600_000}, NULL);`);
  }
  for (let i = 0; i < patterns; i++) {
    stmts.push(`INSERT INTO reasoning_patterns (id, name) VALUES ('p-${i}', 'pattern-${i}');`);
  }
  sql(file, stmts.join(' '));
  return file;
}

function reserveLoopbackPort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function rawHttpRequest({ host = '127.0.0.1', port, method = 'GET', path: reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const reqHeaders = { ...headers };
    if (payload != null && !reqHeaders['content-length'] && !reqHeaders['Content-Length']) {
      reqHeaders['content-length'] = String(Buffer.byteLength(payload));
    }
    const req = http.request({ host, port, method, path: reqPath, headers: reqHeaders }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.once('error', reject);
    req.setTimeout(15_000, () => req.destroy(new Error(`HTTP ${method} ${reqPath} timed out`)));
    if (payload != null) req.write(payload);
    req.end();
  });
}

describe('v9.9.1 defect 1: Localhost Console CSRF & DNS-rebinding guard', () => {
  it('(a) enforces loopback Host allowlist, rejects foreign/cross-site Origin with 403, never sets ACAO:*, and accepts X-Console-Token OR body.token', async () => {
    const root = mkTmp('v541-csrf-');
    const proj = path.join(root, 'Code', 'csrf-proj');
    fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.claude', 'settings.json'), '{}\n');

    const port = await reserveLoopbackPort();
    const env = consoleFixtureEnvironment(root, {
      extras: {
        CONSOLE_PORT: String(port),
        RUVNET_CONSOLE_DISABLE_BACKGROUND_REFRESH: '1',
      },
    });
    const kbDir = env.RUVNET_BRAIN_KB;
    fs.mkdirSync(kbDir, { recursive: true });
    fs.writeFileSync(path.join(kbDir, 'live-store.big.rvf'), 'live-rvf');
    fs.writeFileSync(path.join(kbDir, 'RVF-GENERATIONS.json'), JSON.stringify({
      schemaVersion: 2,
      kind: 'ruvnet-brain-runtime-generation-ledger',
      brainVersion: '0.0.1',
      releaseTag: 'v0.0.1',
      stores: {
        'stale-deleted-store': { file: 'stale-deleted-store.big.rvf', bytes: 10 },
      },
    }));
    const serverProc = spawn(process.execPath, [CONSOLE_SCRIPT, '--serve'], {
      cwd: proj,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    cleanupChildren.push(serverProc);

    // Wait for HTML + extract CSRF token
    let token = null;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !token) {
      try {
        const res = await rawHttpRequest({ port, method: 'GET', path: '/', headers: { Host: `127.0.0.1:${port}` } });
        if (res.status === 200) {
          expect(res.headers['access-control-allow-origin']).toBeUndefined();
          const m = res.body.match(/window\.__CONSOLE_TOKEN__=("[0-9a-f]{48}")/);
          if (m) token = JSON.parse(m[1]);
        }
      } catch { /* retrying until listener up */ }
      if (!token) await new Promise((r) => setTimeout(r, 80));
    }
    expect(token).toBeTruthy();

    // Verify receipt confirms port & localhost Host works on same port
    const localHostGet = await rawHttpRequest({ port, method: 'GET', path: '/api/runtime', headers: { Host: `localhost:${port}` } });
    expect(localHostGet.status).toBe(200);
    expect(localHostGet.headers['access-control-allow-origin']).toBeUndefined();
    const runtimeInfo = JSON.parse(localHostGet.body);
    expect(runtimeInfo.port).toBe(port);

    // Foreign / spoofed Host headers (DNS rebinding) get 403 on GET and POST
    for (const badHost of [`evil.com:${port}`, 'evil.com', `127.0.0.1:${port + 1}`, '127.0.0.1', '[::1]:7411']) {
      const rGet = await rawHttpRequest({ port, method: 'GET', path: '/api/runtime', headers: { Host: badHost } });
      expect(rGet.status, `GET with Host=${badHost}`).toBe(403);
      const rPost = await rawHttpRequest({
        port, method: 'POST', path: '/api/save-advocacy',
        headers: { Host: badHost, 'Content-Type': 'application/json', 'X-Console-Token': token },
        body: { token, values: { advocacy: 3 } },
      });
      expect(rPost.status, `POST with Host=${badHost}`).toBe(403);
    }

    // Foreign Origins / Sec-Fetch-Site: cross-site get 403 even WITH valid token
    for (const badOrigin of ['https://evil.com', 'http://evil.com', `http://127.0.0.1:${port + 1}`, 'null', `http://localhost:${port}`]) {
      const r = await rawHttpRequest({
        port, method: 'POST', path: '/api/save-advocacy',
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: badOrigin,
          'Content-Type': 'application/json',
          'X-Console-Token': token,
        },
        body: { token, values: { advocacy: 3 } },
      });
      expect(r.status, `POST with Host=127.0.0.1:${port} & Origin=${badOrigin}`).toBe(403);
    }

    const crossSite = await rawHttpRequest({
      port, method: 'POST', path: '/api/save-advocacy',
      headers: {
        Host: `127.0.0.1:${port}`,
        'Sec-Fetch-Site': 'cross-site',
        'Content-Type': 'application/json',
        'X-Console-Token': token,
      },
      body: { values: { advocacy: 3 } },
    });
    expect(crossSite.status).toBe(403);

    // Missing/wrong CSRF token rejected with 403
    const missingTok = await rawHttpRequest({
      port, method: 'POST', path: '/api/save-advocacy',
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' },
      body: { values: { advocacy: 3 } },
    });
    expect(missingTok.status).toBe(403);

    const wrongHeaderTok = await rawHttpRequest({
      port, method: 'POST', path: '/api/save-advocacy',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
        'X-Console-Token': 'wrong-token',
        'Content-Type': 'application/json',
      },
      body: { token, values: { advocacy: 3 } },
    });
    expect(wrongHeaderTok.status).toBe(403);

    // Valid POST using X-Console-Token header only (no body.token) succeeds
    const byHeader = await rawHttpRequest({
      port, method: 'POST', path: '/api/save-advocacy',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
        'X-Console-Token': token,
        'Content-Type': 'application/json',
      },
      body: { values: { advocacy: 4 } },
    });
    expect(byHeader.status).toBe(200);
    expect(byHeader.headers['access-control-allow-origin']).toBeUndefined();
    expect(JSON.parse(byHeader.body).ok).toBe(true);

    // Valid POST using backwards-compatible body.token with localhost:<port> Origin succeeds
    const byBody = await rawHttpRequest({
      port, method: 'POST', path: '/api/save-advocacy',
      headers: {
        Host: `localhost:${port}`,
        Origin: `http://localhost:${port}`,
        'Content-Type': 'application/json',
      },
      body: { token, values: { advocacy: 2 } },
    });
    expect(byBody.status).toBe(200);
    expect(JSON.parse(byBody.body).ok).toBe(true);

    // Proof-of-life detects version-sync; POST /api/heal-problem (with X-Console-Token) removes stale RVF entry and clears alarm
    const polBefore = JSON.parse((await rawHttpRequest({ port, method: 'GET', path: '/api/proof-of-life', headers: { Host: `127.0.0.1:${port}` } })).body);
    expect(polBefore.problems.some((p) => p.id === 'version-sync')).toBe(true);

    const healRes = await rawHttpRequest({
      port, method: 'POST', path: '/api/heal-problem',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
        'X-Console-Token': token,
        'Content-Type': 'application/json',
      },
      body: { id: 'version-sync' },
    });
    expect(healRes.status).toBe(200);
    const healBody = JSON.parse(healRes.body);
    expect(healBody.ok).toBe(true);
    expect(healBody.receipt?.verdict).toBe('changed');

    const polAfter = JSON.parse((await rawHttpRequest({ port, method: 'GET', path: '/api/proof-of-life', headers: { Host: `127.0.0.1:${port}` } })).body);
    expect(polAfter.problems.some((p) => p.id === 'version-sync')).toBe(false);
    const updatedManifest = JSON.parse(fs.readFileSync(path.join(kbDir, 'RVF-GENERATIONS.json'), 'utf8'));
    expect(Object.keys(updatedManifest.stores)).toEqual(['live-store']);
  }, 30_000);
});

describe('v9.9.1 defect 2: distillLearning() & learning:train honest progress', () => {
  it('(b) distillLearning() returns patternDelta, snapshot, and handles deduplicated 0-new-pattern runs', () => {
    const tmp = mkTmp('v541-distill-');
    const proj = path.join(tmp, 'proj');
    const db = path.join(proj, '.swarm', 'memory.db');
    fs.mkdirSync(path.dirname(db), { recursive: true });
    fs.writeFileSync(db, 'SQLite format 3\0');

    const statusTable = (patterns, rowid, ts) => `Memory Distillation Status
+--------------------+------+
| Table              | Rows |
+--------------------+------+
| episodes           | 10   |
| reasoning_patterns | ${patterns}   |
+--------------------+------+
distill_state cursor
+----------------------+------------+--------------------------+
| Namespace            | Last Rowid | Last Run                 |
+----------------------+------------+--------------------------+
| learning-observat... | ${rowid}      | ${ts} |
+----------------------+------------+--------------------------+`;

    // Case 1: new patterns created
    let step = 0;
    const resNew = distillLearning('/fake/ruflo', { enabled: true, scope: 'project', home: tmp, projectDir: proj }, {
      run: (_bin, args) => {
        if (args[1] === 'backup') {
          const dir = args[args.indexOf('--dir') + 1];
          const snap = path.join(dir, 'memory-2026.db');
          fs.writeFileSync(snap, 'SQLite format 3\0snap');
          return { status: 0, stdout: `Backup written: ${snap}` };
        }
        if (args[1] === 'distill' && args[2] === 'status') {
          step++;
          return { status: 0, stdout: step === 1 ? statusTable(3, 10, '2026-11-28T00:00:00.000Z') : statusTable(5, 14, '2026-11-29T00:00:00.000Z') };
        }
        if (args[1] === 'distill' && args[2] === 'run') {
          return { status: 0, stdout: '| Processed | 4 |\n| Episodes | 4 |\n| Patterns | 2 |' };
        }
        return { status: 1, stdout: '' };
      },
    });
    expect(resNew.completed).toBe(true);
    expect(resNew.patternDelta).toBe(2);
    expect(resNew.patternsBefore).toBe(3);
    expect(resNew.patternsAfter).toBe(5);
    expect(resNew.cursorDelta).toBe(4);
    expect(resNew.deduplicated).toBe(false);
    expect(resNew.progressed).toBe(true);
    expect(resNew.snapshot).toMatch(/memory-2026\.db$/);

    // Case 2: observations processed & deduplicated -> 0 new patterns needed (not a failure!)
    let step2 = 0;
    const resDedup = distillLearning('/fake/ruflo', { enabled: true, scope: 'project', home: tmp, projectDir: proj }, {
      run: (_bin, args) => {
        if (args[1] === 'backup') {
          const dir = args[args.indexOf('--dir') + 1];
          const snap = path.join(dir, 'memory-2026-2.db');
          fs.writeFileSync(snap, 'SQLite format 3\0snap2');
          return { status: 0, stdout: `Backup written: ${snap}` };
        }
        if (args[1] === 'distill' && args[2] === 'status') {
          step2++;
          return { status: 0, stdout: step2 === 1 ? statusTable(5, 14, '2026-11-29T00:00:00.000Z') : statusTable(5, 19, '2026-11-29T01:00:00.000Z') };
        }
        if (args[1] === 'distill' && args[2] === 'run') {
          return { status: 0, stdout: '| Processed | 5 |\n| Episodes | 5 |\n| Patterns | 0 |' };
        }
        return { status: 1, stdout: '' };
      },
    });
    expect(resDedup.completed).toBe(true);
    expect(resDedup.patternDelta).toBe(0);
    expect(resDedup.processedObservations).toBe(5);
    expect(resDedup.cursorDelta).toBe(5);
    expect(resDedup.deduplicated).toBe(true);
    expect(resDedup.progressed).toBe(true);
    expect(resDedup.snapshot).toBeTruthy();

    // Sanity check parsers directly
    expect(parseDistillDetails(statusTable(7, 42, '2026-11-29T02:00:00.000Z'))).toMatchObject({
      cursorKnown: true, lastRowid: 42, patterns: 7, episodes: 10,
    });
    expect(parseDistillRunSummary('| Processed | 8 |\n| Patterns | 0 |')).toMatchObject({ processed: 8, patterns: 0 });
  });

  it('health-repair --train-learning succeeds when observations are processed & deduplicated (0 new patterns)', () => {
    const tmp = mkTmp('v541-train-cli-');
    const proj = path.join(tmp, 'proj');
    const db = path.join(proj, '.swarm', 'memory.db');
    fs.mkdirSync(path.dirname(db), { recursive: true });
    fs.writeFileSync(db, 'SQLite format 3\0');

    const fakeRuflo = path.join(tmp, 'fake-ruflo.mjs');
    const stateFile = path.join(tmp, 'distill-state.json');
    fs.writeFileSync(stateFile, JSON.stringify({ step: 0 }));
    fs.writeFileSync(fakeRuflo, `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, 'utf8'));
if (args[1] === 'backup') {
  const dir = args[args.indexOf('--dir') + 1];
  fs.mkdirSync(dir, { recursive: true });
  const f = dir + '/memory-bk.db';
  fs.writeFileSync(f, 'SQLite format 3\\0bk');
  console.log(f);
  process.exit(0);
}
if (args[1] === 'distill' && args[2] === 'status') {
  const after = state.step > 0;
  console.log(\`| Table | Rows |\\n| episodes | 10 |\\n| reasoning_patterns | 3 |\\ndistill_state cursor\\n| Namespace | Last Rowid | Last Run |\\n| learning-observat... | \${after ? 25 : 20} | \${after ? '2026-11-29T02:00:00.000Z' : '2026-11-28T00:00:00.000Z'} |\`);
  process.exit(0);
}
if (args[1] === 'distill' && args[2] === 'run') {
  state.step = 1;
  fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(state));
  console.log('| Processed | 5 |\\n| Episodes | 5 |\\n| Patterns | 0 |');
  process.exit(0);
}
process.exit(0);
`);
    fs.chmodSync(fakeRuflo, 0o755);

    const res = spawnSync(process.execPath, [HEALTH_REPAIR_SCRIPT, '--train-learning', '--project', proj], {
      cwd: proj,
      env: { ...process.env, HOME: tmp, USERPROFILE: tmp, RUFLO_BIN: fakeRuflo, RUVNET_BRAIN_PROJECT_DIR: proj },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(res.status, res.stderr || res.stdout).toBe(0);
    expect(res.stdout).toMatch(/deduplicated/i);
  });
});

describe('v9.9.1 defect 3: Prove-or-don\'t-offer post-fix verification in receiptedApply', () => {
  it('(c) removes learning: exemption and sets ok:false + verdict:failed when defect persists after apply', () => {
    const tmp = mkTmp('v541-prove-');
    const proj = path.join(tmp, 'Code', 'stale-learn-proj');
    const db = path.join(proj, '.swarm', 'memory.db');
    fs.mkdirSync(path.dirname(db), { recursive: true });
    fs.writeFileSync(db, 'SQLite format 3\0');

    // Fake ruflo with observations MORE RECENT than the updated distill time -> learning:train stays detected after apply!
    const oldDistill = '2026-11-20T00:00:00.000Z';
    const slightlyNewerDistill = '2026-11-21T00:00:00.000Z';
    const staleObsTime = Date.parse('2026-11-24T00:00:00.000Z'); // > 2 days ago AND newer than slightlyNewerDistill!
    const stateFile = path.join(tmp, 'fake-ruflo-state.json');
    fs.writeFileSync(stateFile, JSON.stringify({ ran: false }));

    const fakeRuflo = path.join(tmp, 'fake-ruflo.mjs');
    fs.writeFileSync(fakeRuflo, `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
const st = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, 'utf8'));
if (args[1] === 'list') {
  console.log(JSON.stringify([
    { key: 'workflow-1', namespace: 'learning-observations', createdAt: ${staleObsTime} },
    { key: 'workflow-2', namespace: 'learning-observations', createdAt: ${staleObsTime + 1000} }
  ]));
  process.exit(0);
}
if (args[1] === 'backup') {
  const dir = args[args.indexOf('--dir') + 1];
  fs.mkdirSync(dir, { recursive: true });
  const snap = dir + '/memory-snap.db';
  fs.writeFileSync(snap, 'SQLite format 3\\0snap');
  console.log(snap);
  process.exit(0);
}
if (args[1] === 'distill' && args[2] === 'status') {
  const ts = st.ran ? ${JSON.stringify(slightlyNewerDistill)} : ${JSON.stringify(oldDistill)};
  const rowid = st.ran ? 11 : 10;
  console.log(\`| Table | Rows |\\n| episodes | 2 |\\n| reasoning_patterns | 1 |\\ndistill_state cursor\\n| Namespace | Last Rowid | Last Run |\\n| learning-observat... | \${rowid} | \${ts} |\`);
  process.exit(0);
}
if (args[1] === 'distill' && args[2] === 'run') {
  st.ran = true;
  fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(st));
  console.log('| Processed | 1 |\\n| Episodes | 1 |\\n| Patterns | 0 |');
  process.exit(0);
}
process.exit(0);
`);
    fs.chmodSync(fakeRuflo, 0o755);

    const runner = makeRunner(tmp);
    const out = runner.runJSON(`
      process.chdir(${JSON.stringify(proj)});
      const m = await import(${JSON.stringify('file://' + CONSOLE_SCRIPT)});
      const res = m.receiptedApply(['learning:train'], { 'learning:train': 'Train learner' });
      console.log(JSON.stringify(res));
    `, {
      RUFLO_BIN: fakeRuflo,
      RUVNET_BRAIN_PROJECT_DIR: proj,
    });

    expect(out.results).toHaveLength(1);
    const item = out.results[0];
    expect(item.skipped).toBeFalsy();
    // Critical proof: previously `cached = r.id.startsWith('learning:')` left this ok:true!
    expect(item.ok).toBe(false);
    expect(item.log).toMatch(/Post-fix verification failed/i);
    expect(item.receipt.ok).toBe(false);
    expect(item.receipt.verdict).toBe('failed');
    expect(item.receipt.facts[0]).toMatchObject({
      fact: 'The problem this fixes, still detected on your machine',
      before: 'yes',
      after: 'yes',
      changed: false,
    });
  }, 20_000);
});

describe('v9.9.1 defect 4: WAL-safe SQLite backups, verified restore, digest binding, undo token consumption & retention cap', () => {
  it('(d) captures uncommitted WAL rows via .backup, verifies integrity_check, caps retention at 5, restores atomically clearing stale -wal/-shm, and consumes undo token', async () => {
    const tmp = mkTmp('v541-wal-');
    const proj = path.join(tmp, 'Code', 'wal-proj');
    const db = path.join(proj, '.swarm', 'memory.db');
    seedV3AgentDb(db, { realRows: 10, patterns: 1 });
    sql(db, 'PRAGMA wal_checkpoint(TRUNCATE);');

    // Pin a live SQLite reader transaction so subsequent writes remain in -wal uncheckpointed on disk
    const holder = spawn('sqlite3', [db], { stdio: ['pipe', 'pipe', 'pipe'] });
    cleanupChildren.push(holder);
    holder.stdin.write('BEGIN; SELECT COUNT(*) FROM memory_entries;\n');
    await new Promise((resolve) => setTimeout(resolve, 250));

    sql(db, "PRAGMA wal_autocheckpoint=0; INSERT INTO memory_entries (id, key, value, namespace, embedding) VALUES ('wal-only', 'wal-key', 'wal-value', 'default', X'0102');");
    expect(fs.existsSync(`${db}-wal`)).toBe(true);
    expect(fs.statSync(`${db}-wal`).size).toBeGreaterThan(0);

    // Proof that raw fs.copyFileSync would miss 'wal-key' because it sits uncheckpointed in -wal while holder is active
    const rawCopy = path.join(tmp, 'raw-copy.db');
    fs.copyFileSync(db, rawCopy);
    expect(sql(rawCopy, "SELECT COUNT(*) FROM memory_entries WHERE key='wal-key';")).toBe('0'); // sync-version-ignore: SQLite row-count string fixture

    const backupDir = path.join(proj, '.swarm', 'backups');
    const backups = [];
    for (let i = 1; i <= 7; i++) {
      const target = path.join(backupDir, `memory.db.bak-${String(i).padStart(2, '0')}`);
      const bk = walSafeBackup(db, target, {
        maxKeep: MAX_BACKUP_RETENTION,
        retentionDir: backupDir,
        retentionMatch: (n) => n.startsWith('memory.db.bak-'),
      });
      expect(bk.integrityOk).toBe(true);
      expect(bk.sha256).toMatch(/^[a-f0-9]{64}$/);
      backups.push(bk);
    }

    // Release reader after WAL-safe backups completed so restore tests can delete/replace sidecars cleanly
    holder.stdin.write('COMMIT;\n.quit\n');
    await new Promise((resolve) => holder.once('exit', resolve));

    // Retention cap: max 5 newest retained on disk
    const surviving = fs.readdirSync(backupDir).filter((n) => n.startsWith('memory.db.bak-')).sort();
    expect(surviving).toHaveLength(5);
    expect(surviving[0]).toBe('memory.db.bak-03');
    expect(surviving[4]).toBe('memory.db.bak-07');

    // Verify the backup holds the uncheckpointed WAL row cleanly on its own
    const newest = backups[backups.length - 1];
    expect(sqliteIntegrityCheck(newest.backup)).toBe('ok');
    expect(sql(newest.backup, "SELECT value FROM memory_entries WHERE key='wal-key';")).toBe('wal-value');

    // Tampered digest refusal: must NOT overwrite DB or delete existing -wal/-shm sidecars
    sql(db, "DELETE FROM memory_entries WHERE key='wal-key';");
    fs.writeFileSync(`${db}-shm`, 'stale-shm-marker');
    expect(() => restoreSqliteBackup(newest.backup, db, { expectedSha256: '0'.repeat(64) })).toThrow(/digest mismatch/i);
    expect(fs.existsSync(`${db}-shm`)).toBe(true);

    // Valid atomic restore brings 'wal-key' back, clears stale -wal/-shm sidecars, passes integrity_check
    const restored = restoreSqliteBackup(newest.backup, db, { expectedSha256: newest.sha256 });
    expect(restored.ok).toBe(true);
    expect(fs.existsSync(`${db}-wal`)).toBe(false);
    expect(fs.existsSync(`${db}-shm`)).toBe(false);
    expect(sqliteIntegrityCheck(db)).toBe('ok');
    expect(sql(db, "SELECT value FROM memory_entries WHERE key='wal-key';")).toBe('wal-value');

    // Also test onboarding-console undo() consumes undoToken for restore-store-backups
    const receiptFile = path.join(tmp, '.cache', 'ruvnet-brain', 'undo', 'fleet-receipt.json');
    fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
    fs.writeFileSync(receiptFile, JSON.stringify({
      stores: [{ db, name: 'wal-proj', backupDir, snapshot: newest.backup, snapshotSha256: newest.sha256 }],
    }));

    const runner = makeRunner(tmp);
    const undoOut = runner.runJSON(`
      const fs = await import('node:fs');
      const path = await import('node:path');
      const crypto = await import('node:crypto');
      const journal = path.join(${JSON.stringify(tmp)}, '.cache', 'ruvnet-brain', 'console-undo.jsonl');
      fs.mkdirSync(path.dirname(journal), { recursive: true });
      const tok = crypto.randomBytes(8).toString('hex');
      fs.appendFileSync(journal, JSON.stringify({ token: tok, at: new Date().toISOString(), kind: 'restore-store-backups', id: 'agentdb-fleet', receipt: ${JSON.stringify(receiptFile)} }) + '\\n');
      const m = await import(${JSON.stringify('file://' + CONSOLE_SCRIPT)});
      const first = m.undo(tok);
      const second = m.undo(tok);
      console.log(JSON.stringify({ first, second }));
    `);
    expect(undoOut.first.ok).toBe(true);
    expect(undoOut.second.ok).toBe(false);
    expect(undoOut.second.log).toMatch(/already been used/i);
  });

  it('pruneBackups handles maxKeep directly', () => {
    const dir = mkTmp('v541-prune-');
    for (let i = 0; i < 8; i++) {
      const p = path.join(dir, `memory.db.rescue-2026-11-29T00-00-0${i}Z`);
      fs.writeFileSync(p, String(i));
    }
    const removed = pruneBackups(dir, (n) => n.startsWith('memory.db.rescue-'), 5);
    expect(removed).toHaveLength(3);
    expect(fs.readdirSync(dir)).toHaveLength(5);
  });
});

describe('v9.9.1 defect 5: version-sync, agentdb-fleet, and purge:shadows in registry & loop-free', () => {
  it('remedy-registry includes version-sync and agentdb-fleet with closure & undo integrity', () => {
    const closure = assertRegistryClosure(
      ['version-sync', 'agentdb-fleet', 'purge:shadows'],
      HANDLED_UNDO_KINDS
    );
    expect(closure.orphanIds).toEqual([]);
    expect(closure.ambiguousIds).toEqual([]);
    expect(closure.unhandledUndoKinds).toEqual([]);

    const vs = planFor('version-sync');
    expect(vs.exec.script).toBe('scripts/health-repair.mjs');
    expect(vs.exec.args).toContain('--version-sync');
    expect(vs.exec.needsReceipt).toBe(true);
    expect(vs.undo.kind).toBe(UNDO_KINDS.NONE);

    const af = planFor('agentdb-fleet');
    expect(af.exec.script).toBe('scripts/health-repair.mjs');
    expect(af.exec.args).toContain('--agentdb-fleet');
    expect(af.exec.needsReceipt).toBe(true);
    expect(af.undo.kind).toBe(UNDO_KINDS.RESTORE_STORE_BACKUPS);

    expect(REMEDIES.find((r) => r.key === 'purge-shadows').plan().args).toContain('--purge-shadows');
  });

  it('(e) version-sync reconciles BOTH added and removed .big.rvf stores under lock and writes verified receipt', () => {
    const tmp = mkTmp('v541-vsync-');
    const kbDir = path.join(tmp, 'kb');
    const repoDir = path.join(tmp, 'repo');
    const receiptPath = path.join(tmp, 'undo', 'vsync-receipt.json');
    fs.mkdirSync(kbDir, { recursive: true });
    fs.mkdirSync(repoDir, { recursive: true });

    fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ version: '9.9.1' }));
    fs.writeFileSync(path.join(kbDir, 'real-one.big.rvf'), 'rvf-content-1');
    fs.writeFileSync(path.join(kbDir, 'added-two.big.rvf'), 'rvf-content-2');
    // Manifest has outdated version + a removed stale store ('removed-ghost') and misses 'added-two'
    fs.writeFileSync(path.join(kbDir, 'RVF-GENERATIONS.json'), JSON.stringify({
      schemaVersion: 2,
      kind: 'ruvnet-brain-runtime-generation-ledger',
      brainVersion: '5.3.0',
      releaseTag: 'v5.3.0',
      stores: {
        'real-one': { file: 'real-one.big.rvf', bytes: 1, sha256: 'stale' },
        'removed-ghost': { file: 'removed-ghost.big.rvf', bytes: 999, sha256: 'deadbeef' },
      },
    }));

    const out = syncVersionManifest({ kbDir, repoDir, receiptPath });
    expect(out.ok).toBe(true);
    expect(out.verified).toBe(true);
    expect(out.brainVersion).toBe('9.9.1'); // sync-version-ignore: synthetic test fixture version
    expect(out.releaseTag).toBe('v9.9.1');
    expect(out.added).toEqual(['added-two']);
    expect(out.removed).toEqual(['removed-ghost']);
    expect(out.storeCount).toBe(2);

    const updated = JSON.parse(fs.readFileSync(path.join(kbDir, 'RVF-GENERATIONS.json'), 'utf8'));
    expect(Object.keys(updated.stores).sort()).toEqual(['added-two', 'real-one']);
    expect(updated.stores['removed-ghost']).toBeUndefined();
    expect(updated.stores['added-two'].sha256).toBe(sha256File(path.join(kbDir, 'added-two.big.rvf')));

    const rec = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    expect(rec.manifestSha256).toBe(sha256File(path.join(kbDir, 'RVF-GENERATIONS.json')));
  });

  it('agentdb-fleet repairs noisy v3 stores, skips pre-v3 archives, and quarantines unrepairable corrupt DBs without looping', () => {
    const tmp = mkTmp('v541-fleet-');
    const cacheRoot = path.join(tmp, '.cache', 'ruvnet-brain');
    const receiptPath = path.join(tmp, 'undo', 'fleet.json');

    // 1. Fixable v3 store with 120 real + 600 unembedded noise rows
    const noisyDb = path.join(tmp, 'proj-noisy', '.swarm', 'memory.db');
    seedV3AgentDb(noisyDb, { realRows: 120, noiseRows: 600, patterns: 2 });

    // 2. Pre-v3 legacy archive DB (lacks reasoning_patterns & namespace column)
    const legacyDb = path.join(tmp, 'proj-legacy', '.swarm', 'memory.db');
    fs.mkdirSync(path.dirname(legacyDb), { recursive: true });
    const legacyInserts = ['CREATE TABLE memory_entries(key TEXT, value TEXT, embedding BLOB);'];
    for (let i = 0; i < 150; i++) legacyInserts.push(`INSERT INTO memory_entries VALUES ('k-${i}', 'v', NULL);`);
    sql(legacyDb, legacyInserts.join(' '));

    // 3. Unrepairable unreadable corrupt file
    const corruptDb = path.join(tmp, 'proj-corrupt', '.swarm', 'memory.db');
    fs.mkdirSync(path.dirname(corruptDb), { recursive: true });
    fs.writeFileSync(corruptDb, 'not a sqlite file at all — corrupt bytes');

    const res1 = healAgentDbFleet({
      dbs: [noisyDb, legacyDb, corruptDb],
      receiptPath,
      cacheRoot,
    });
    expect(res1.ok).toBe(true);
    expect(res1.repaired).toHaveLength(1);
    expect(res1.repaired[0].db).toBe(noisyDb);
    expect(res1.repaired[0].deletedRows).toBe(600);
    expect(res1.skippedPreV3.map((x) => x.db)).toEqual([legacyDb]);
    expect(res1.quarantined.map((x) => x.db)).toEqual([corruptDb]);

    const rec = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    expect(rec.stores[0].snapshotSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(sqliteIntegrityCheck(noisyDb)).toBe('ok');

    // Second run must be a clean no-op (quarantined DB skipped, noisy DB clean, legacy skipped — ZERO loop!)
    const res2 = healAgentDbFleet({
      dbs: [noisyDb, legacyDb, corruptDb],
      cacheRoot,
    });
    expect(res2.ok).toBe(true);
    expect(res2.repaired).toHaveLength(0);
    expect(res2.quarantined).toHaveLength(0);
    expect(res2.skippedQuarantined).toEqual([corruptDb]);
    expect(res2.skippedPreV3.map((x) => x.db)).toEqual([legacyDb]);
  });

  it('purge:shadows scopes findShadows to FAMILY-owned npx caches and deletes stale ones cleanly', () => {
    const tmp = mkTmp('v541-shadows-');
    const npxCache = path.join(tmp, '_npx');
    const lib = path.join(tmp, 'lib', 'node_modules');
    fs.mkdirSync(path.join(lib, 'ruflo'), { recursive: true });
    fs.writeFileSync(path.join(lib, 'ruflo', 'package.json'), JSON.stringify({ name: 'ruflo', version: '3.50.0' }));

    // Cache A: owned FAMILY stale shadow (ruflo@3.20.0) -> SHOULD BE FOUND & PURGED
    const ownedDir = path.join(npxCache, 'aaa111');
    fs.mkdirSync(path.join(ownedDir, 'node_modules', 'ruflo'), { recursive: true });
    fs.writeFileSync(path.join(ownedDir, 'package.json'), JSON.stringify({ dependencies: { ruflo: '3.20.0' } }));
    fs.writeFileSync(path.join(ownedDir, 'node_modules', 'ruflo', 'package.json'), JSON.stringify({ name: 'ruflo', version: '3.20.0' }));

    // Cache B: third-party unrelated package pulling ruflo transitively -> MUST BE IGNORED (no loop!)
    const foreignDir = path.join(npxCache, 'bbb222');
    fs.mkdirSync(path.join(foreignDir, 'node_modules', 'ruflo'), { recursive: true });
    fs.writeFileSync(path.join(foreignDir, 'package.json'), JSON.stringify({ dependencies: { 'unrelated-cli': '^1.0.0' } }));
    fs.writeFileSync(path.join(foreignDir, 'node_modules', 'ruflo', 'package.json'), JSON.stringify({ name: 'ruflo', version: '3.10.0' }));

    const found = findShadows(npxCache, lib);
    expect(found).toHaveLength(1);
    expect(found[0].dir).toBe(ownedDir);

    const purged = purgeShadows({ npxCache, lib, isBusy: () => false });
    expect(purged.ok).toBe(true);
    expect(purged.removed).toEqual([ownedDir]);
    expect(purged.remaining).toBe(0);
    expect(fs.existsSync(ownedDir)).toBe(false);
    expect(fs.existsSync(foreignDir)).toBe(true);
  });
});

describe('v9.9.1 defect 6: Enterprise-safe mutations & opt-out preservation', () => {
  it('(f) console-suite-update preserves existing developer-update-config.json opt-outs unless explicitly passed', () => {
    const home = mkTmp('v541-suite-');
    const brainHome = path.join(home, '.cache', 'ruvnet-brain');
    const runner = path.join(home, 'developer-update.mjs');
    fs.writeFileSync(runner, '// runner');
    for (const name of ['policy', 'lock', 'maintenance', 'cleanup']) {
      fs.writeFileSync(path.join(home, `developer-update-${name}.mjs`), '// helper');
    }
    fs.writeFileSync(path.join(home, 'plugin-artifact-proof.mjs'), '// verifier');
    fs.writeFileSync(path.join(home, 'entrypoint.mjs'), '// entrypoint');

    const configFile = path.join(brainHome, 'developer-update-config.json');
    fs.mkdirSync(brainHome, { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify({
      channel: 'latest',
      scope: 'ruvnet',
      homebrew: false,
      uv: false,
      cargo: true,
      native: false,
      customField: 'keep-me',
    }));

    let configObj = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    const spawnChild = () => {
      const c = new EventEmitter();
      c.pid = 424242;
      c.unref = () => {};
      return c;
    };
    const adapter = createSuiteUpdater({
      home,
      brainHome,
      runner,
      processAlive: () => false,
      spawnChild,
      nightly: { status: () => ({ state: 'off' }), enable: () => ({ ok: true, after: { state: 'on' } }) },
      markNightly: () => ({ ok: true }),
      policy: {
        atomic: (f, v) => fs.writeFileSync(f, JSON.stringify(v)),
        readDeveloperUpdateConfig: () => configObj,
        writeDeveloperUpdateConfig: (v) => { configObj = v; fs.writeFileSync(configFile, JSON.stringify(v)); },
        readDeveloperUpdateReceipt: () => null,
        sharedLockStatus: () => ({ state: 'idle' }),
        ...coordinatorSourceIdentity(runner),
      },
    });

    // Validation rejects invalid opt-out overrides
    expect(adapter.start('alpha', { homebrew: 'yes' }).status).toBe(400);
    expect(adapter.start('alpha', { scope: 'invalid' }).status).toBe(400);

    // Calling start('alpha') without explicit opt-out fields preserves all existing opt-outs
    const started = adapter.start('alpha');
    expect(started.ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(configFile, 'utf8'))).toMatchObject({
      channel: 'alpha',
      scope: 'ruvnet',
      homebrew: false,
      uv: false,
      cargo: true,
      native: false,
      customField: 'keep-me',
    });
  });

  it('reconcile-project prefers project-local ./node_modules/.bin, PATH, and mise shims over ~/.npm-global and respects repo-pinned MCPs', () => {
    const tmp = mkTmp('v541-reconcile-');
    const fakeHome = path.join(tmp, 'home');
    const proj = path.join(tmp, 'proj');
    const localBin = path.join(proj, 'node_modules', '.bin');
    const pathBin = path.join(tmp, 'path-bin');
    const miseBin = path.join(fakeHome, '.local', 'share', 'mise', 'shims');
    const npmGlobalBin = path.join(fakeHome, '.npm-global', 'bin');
    for (const dir of [localBin, pathBin, miseBin, npmGlobalBin]) {
      fs.mkdirSync(dir, { recursive: true });
      const bin = path.join(dir, 'ruflo');
      fs.writeFileSync(bin, '#!/bin/sh\nexit 0\n');
      fs.chmodSync(bin, 0o755);
    }

    expect(resolveToolBinary('ruflo', { projectDir: proj, env: { PATH: pathBin }, home: fakeHome }))
      .toEqual({ command: path.join(localBin, 'ruflo'), source: 'local-bin' });

    fs.rmSync(path.join(localBin, 'ruflo'));
    expect(resolveToolBinary('ruflo', { projectDir: proj, env: { PATH: pathBin }, home: fakeHome }))
      .toEqual({ command: path.join(pathBin, 'ruflo'), source: 'path' });

    expect(resolveToolBinary('ruflo', { projectDir: proj, env: { PATH: '' }, home: fakeHome }))
      .toEqual({ command: path.join(miseBin, 'ruflo'), source: 'mise' });

    // Repo-pinned package in package.json without local .bin is KEPT instead of deleted/rewritten globally
    fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ dependencies: { ruflo: '^3.50.0' } }));
    expect(readRepoPinnedPackages(proj).has('ruflo')).toBe(true);
    const mcpFile = path.join(proj, '.mcp.json');
    fs.writeFileSync(mcpFile, JSON.stringify({
      mcpServers: {
        'claude-flow': { command: 'npx', args: ['-y', 'ruflo@3.50.0', 'mcp', 'start'] },
      },
    }));
    const changes = [];
    const res = reconcileMcp(mcpFile, true, changes, { projectDir: proj, env: { PATH: pathBin }, home: fakeHome });
    expect(res.touched).toBe(false);
    expect(changes.some((c) => c.includes('KEEP') && c.includes('repo-pinned'))).toBe(true);
    expect(JSON.parse(fs.readFileSync(mcpFile, 'utf8')).mcpServers['claude-flow']).toBeDefined();
  });
});
