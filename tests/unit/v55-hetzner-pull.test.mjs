import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  verifySignedManifest,
  pullCorpusOnce,
  isBadTag,
  recordBadTag,
  checkFreshness,
  defaultSmokeProbe,
} from '../../infra/hetzner/corpus-pull.mjs';
import { resolveBash } from '../../plugin/scripts/hook-shim-bash.mjs';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const BOOTSTRAP_SH = path.join(ROOT, 'infra', 'hetzner', 'bootstrap.sh');

function makeKeypair() {
  return crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function signManifest(manifestObj, privateKeyPem) {
  const bytes = Buffer.from(JSON.stringify(manifestObj), 'utf8');
  const sig = crypto.sign(null, bytes, privateKeyPem);
  return { bytes, sig };
}

function makeFakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, headers: opts.headers || {} });
    const handler = routes[url];
    if (!handler) {
      return {
        ok: false,
        status: 404,
        headers: { get: () => null },
        arrayBuffer: async () => new ArrayBuffer(0),
        text: async () => 'Not Found',
      };
    }
    const res = typeof handler === 'function' ? await handler(opts) : handler;
    const bodyBuf = Buffer.isBuffer(res.body)
      ? res.body
      : Buffer.from(res.body ?? '', 'utf8');
    const hdrs = res.headers || {};
    const lowerHdrs = Object.fromEntries(
      Object.entries(hdrs).map(([k, v]) => [k.toLowerCase(), v]),
    );
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      headers: {
        get: (k) => lowerHdrs[String(k).toLowerCase()] ?? null,
      },
      arrayBuffer: async () => bodyBuf.buffer.slice(bodyBuf.byteOffset, bodyBuf.byteOffset + bodyBuf.byteLength),
      text: async () => bodyBuf.toString('utf8'),
    };
  };
  return { fetchImpl, calls };
}

function startUnixWorkerMock(socketPath, handler) {
  fs.mkdirSync(path.dirname(socketPath), { recursive: true });
  try {
    fs.unlinkSync(socketPath);
  } catch {
    // Ignore if absent.
  }
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk;
      let idx = buf.indexOf('\n');
      while (idx !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) {
          const req = JSON.parse(line);
          const resp = handler(req);
          if (resp !== null && resp !== undefined) {
            socket.write(`${JSON.stringify(resp)}\n`);
          }
        }
        idx = buf.indexOf('\n');
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      resolve({
        socketPath,
        close: () => new Promise((res) => server.close(() => res())),
      });
    });
  });
}

describe('Hetzner pull-only corpus updater (v5.5)', () => {
  let tmpDir;
  let keys;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvnet-hetzner-pull-'));
    keys = makeKeypair();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects forged Ed25519 signature, fires ntfy alert, leaves active slot untouched, and does NOT poison bad-tags.json', async () => {
    const attackerKeys = makeKeypair();
    const archiveBytes = Buffer.from('fake-zip-bytes', 'utf8');
    const zipSha256 = crypto.createHash('sha256').update(archiveBytes).digest('hex');

    // Seed an existing active blue slot
    fs.mkdirSync(path.join(tmpDir, 'slots', 'blue'), { recursive: true });
    fs.symlinkSync(path.join('slots', 'blue'), path.join(tmpDir, 'current'));
    fs.writeFileSync(
      path.join(tmpDir, 'state.json'),
      JSON.stringify({ currentSlot: 'blue', currentGen: 5, currentTag: 'gen-five', builtAt: new Date().toISOString() }),
    );

    const forgedManifest = {
      tag: 'corpus-forged-tag',
      gen: 6,
      zipSha256,
      zipUrl: 'https://example.test/corpus.zip',
      builtAt: new Date().toISOString(),
      publicStores: ['ruflo', 'ruvector'],
    };
    const { bytes, sig } = signManifest(forgedManifest, attackerKeys.privateKey);

    expect(verifySignedManifest(bytes, sig, keys.publicKey).valid).toBe(false);

    const alerts = [];
    const { fetchImpl } = makeFakeFetch({
      'https://example.test/manifest.json': { status: 200, body: bytes },
      'https://example.test/manifest.json.sig': { status: 200, body: sig },
    });

    const result = await pullCorpusOnce({
      dataDir: tmpDir,
      manifestUrl: 'https://example.test/manifest.json',
      publicKeyPem: keys.publicKey,
      ntfyTarget: (payload) => alerts.push(payload),
      fetchImpl,
    });

    expect(result.status).toBe('aborted');
    expect(result.reason).toBe('invalid-ed25519-signature');
    expect(isBadTag(path.join(tmpDir, 'bad-tags.json'), 'corpus-forged-tag')).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'bad-tags.json'))).toBe(false);
    expect(alerts.length).toBe(1);
    expect(alerts[0].priority).toBe('urgent');
    expect(fs.readlinkSync(path.join(tmpDir, 'current'))).toBe(path.join('slots', 'blue'));
  });

  it('aborts cleanly on same or older gen replay', async () => {
    fs.mkdirSync(path.join(tmpDir, 'slots', 'blue'), { recursive: true });
    fs.symlinkSync(path.join('slots', 'blue'), path.join(tmpDir, 'current'));
    fs.writeFileSync(
      path.join(tmpDir, 'state.json'),
      JSON.stringify({ currentSlot: 'blue', currentGen: 10, currentTag: 'gen-ten', builtAt: new Date().toISOString() }),
    );

    const archiveBytes = Buffer.from('replay-zip', 'utf8');
    const zipSha256 = crypto.createHash('sha256').update(archiveBytes).digest('hex');

    for (const candidateGen of [10, 9]) {
      const manifest = {
        tag: `corpus-replay-${candidateGen}`,
        gen: candidateGen,
        zipSha256,
        zipUrl: 'https://example.test/corpus.zip',
        builtAt: new Date().toISOString(),
        publicStores: ['ruflo'],
      };
      const { bytes, sig } = signManifest(manifest, keys.privateKey);
      const { fetchImpl, calls } = makeFakeFetch({
        'https://example.test/manifest.json': { status: 200, body: bytes },
        'https://example.test/manifest.json.sig': { status: 200, body: sig },
      });

      const res = await pullCorpusOnce({
        dataDir: tmpDir,
        manifestUrl: 'https://example.test/manifest.json',
        publicKeyPem: keys.publicKey,
        fetchImpl,
      });

      expect(res.status).toBe('aborted');
      expect(res.reason).toBe('stale-or-replay-gen');
      expect(calls.some((c) => c.url.endsWith('.zip'))).toBe(false);
    }
  });

  it('aborts and records bad-tags.json when manifest lists a private store', async () => {
    const archiveBytes = Buffer.from('leaked-zip', 'utf8');
    const zipSha256 = crypto.createHash('sha256').update(archiveBytes).digest('hex');
    const manifest = {
      tag: 'corpus-private-leak',
      gen: 2,
      zipSha256,
      zipUrl: 'https://example.test/corpus.zip',
      builtAt: new Date().toISOString(),
      publicStores: ['ruflo', 'cognitum-trader'],
    };
    const { bytes, sig } = signManifest(manifest, keys.privateKey);
    const alerts = [];
    const { fetchImpl, calls } = makeFakeFetch({
      'https://example.test/manifest.json': { status: 200, body: bytes },
      'https://example.test/manifest.json.sig': { status: 200, body: sig },
    });

    const res = await pullCorpusOnce({
      dataDir: tmpDir,
      manifestUrl: 'https://example.test/manifest.json',
      publicKeyPem: keys.publicKey,
      ntfyTarget: (p) => alerts.push(p),
      fetchImpl,
    });

    expect(res.status).toBe('aborted');
    expect(res.reason).toBe('private-store-violation');
    expect(isBadTag(path.join(tmpDir, 'bad-tags.json'), 'corpus-private-leak')).toBe(true);
    expect(alerts.length).toBe(1);
    expect(calls.some((c) => c.url.endsWith('.zip'))).toBe(false);
  });

  it('aborts on real Unix-socket smoke probe failure, records bad-tags.json, keeps active slot, and skips same tag on next poll', async () => {
    fs.mkdirSync(path.join(tmpDir, 'slots', 'blue'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'run'), { recursive: true });
    const blueSock = path.join(tmpDir, 'run', 'worker-blue.sock');
    const greenSock = path.join(tmpDir, 'run', 'worker-green.sock');
    fs.symlinkSync(path.join('slots', 'blue'), path.join(tmpDir, 'current'));
    fs.symlinkSync(blueSock, path.join(tmpDir, 'run', 'worker-current.sock'));
    fs.writeFileSync(
      path.join(tmpDir, 'state.json'),
      JSON.stringify({ currentSlot: 'blue', currentGen: 3, currentTag: 'gen-three', builtAt: new Date().toISOString() }),
    );

    // Real Unix domain socket worker that fails health check
    const failingWorker = await startUnixWorkerMock(greenSock, (req) => {
      if (req.method === 'health') {
        return { jsonrpc: '2.0', id: req.id, result: { ok: false, status: 'warming' } };
      }
      return { jsonrpc: '2.0', id: req.id, error: { code: -32002, message: 'worker warming' } };
    });

    try {
      const archiveBytes = Buffer.from('broken-corpus-zip', 'utf8');
      const zipSha256 = crypto.createHash('sha256').update(archiveBytes).digest('hex');
      const manifest = {
        tag: 'corpus-bad-smoke',
        gen: 4,
        zipSha256,
        zipUrl: 'https://example.test/corpus-bad.zip',
        builtAt: new Date().toISOString(),
        publicStores: ['ruflo', 'ruvector'],
      };
      const { bytes, sig } = signManifest(manifest, keys.privateKey);
      const alerts = [];
      let zipDownloads = 0;

      const { fetchImpl } = makeFakeFetch({
        'https://example.test/manifest.json': { status: 200, body: bytes },
        'https://example.test/manifest.json.sig': { status: 200, body: sig },
        'https://example.test/corpus-bad.zip': () => {
          zipDownloads += 1;
          return { status: 200, body: archiveBytes };
        },
      });

      const first = await pullCorpusOnce({
        dataDir: tmpDir,
        manifestUrl: 'https://example.test/manifest.json',
        publicKeyPem: keys.publicKey,
        ntfyTarget: (p) => alerts.push(p),
        fetchImpl,
        extractArchive: (_zip, dest) => fs.writeFileSync(path.join(dest, 'extracted.ok'), '1'),
        // Uses defaultSmokeProbe over the real Unix socket!
      });

      expect(first.status).toBe('aborted');
      expect(first.reason).toBe('smoke-probe-failed');
      expect(zipDownloads).toBe(1);
      expect(isBadTag(path.join(tmpDir, 'bad-tags.json'), 'corpus-bad-smoke')).toBe(true);
      expect(alerts.length).toBe(1);
      expect(fs.readlinkSync(path.join(tmpDir, 'current'))).toBe(path.join('slots', 'blue'));
      expect(fs.readlinkSync(path.join(tmpDir, 'run', 'worker-current.sock'))).toBe(blueSock);

      // Second poll of the exact same tag must skip without re-downloading the archive
      const second = await pullCorpusOnce({
        dataDir: tmpDir,
        manifestUrl: 'https://example.test/manifest.json',
        publicKeyPem: keys.publicKey,
        ntfyTarget: (p) => alerts.push(p),
        fetchImpl,
        extractArchive: () => {
          throw new Error('must not extract skipped bad tag');
        },
      });

      expect(second.status).toBe('skipped-bad-tag');
      expect(zipDownloads).toBe(1);
    } finally {
      await failingWorker.close();
    }
  });

  it('defaultSmokeProbe returns { ok: false, error } cleanly on ECONNREFUSED/ENOENT without throwing', async () => {
    const missingSocket = path.join(tmpDir, 'run', 'does-not-exist.sock');
    const res = await defaultSmokeProbe({ slot: 'green', socketPath: missingSocket, timeoutMs: 500 });
    expect(res.ok).toBe(false);
    expect(typeof res.error).toBe('string');
    expect(res.error.length).toBeGreaterThan(0);
  });

  it('verifies SHA-256, probes real Unix socket, flips BOTH current and worker-current.sock symlinks, reloads frontend, and updates state.json', async () => {
    fs.mkdirSync(path.join(tmpDir, 'slots', 'blue'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'run'), { recursive: true });
    const blueSock = path.join(tmpDir, 'run', 'worker-blue.sock');
    const greenSock = path.join(tmpDir, 'run', 'worker-green.sock');
    fs.symlinkSync(path.join('slots', 'blue'), path.join(tmpDir, 'current'));
    fs.symlinkSync(blueSock, path.join(tmpDir, 'run', 'worker-current.sock'));
    fs.writeFileSync(
      path.join(tmpDir, 'state.json'),
      JSON.stringify({ currentSlot: 'blue', currentGen: 1, currentTag: 'gen-one', builtAt: new Date().toISOString() }),
    );

    const seenMethods = [];
    const healthyWorker = await startUnixWorkerMock(greenSock, (req) => {
      seenMethods.push(req.method);
      if (req.method === 'health') {
        return { jsonrpc: '2.0', id: req.id, result: { ok: true, status: 'ready' } };
      }
      if (req.method === 'search_ruvnet') {
        return { jsonrpc: '2.0', id: req.id, result: { query: req.params?.query, results: [{ title: 'ruvector' }] } };
      }
      return { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'unknown method' } };
    });

    try {
      const archiveBytes = Buffer.from('verified-corpus-archive-payload', 'utf8');
      const zipSha256 = crypto.createHash('sha256').update(archiveBytes).digest('hex');
      const builtAt = new Date().toISOString();
      const manifest = {
        tag: 'corpus-good-next',
        gen: 2,
        zipSha256,
        zipUrl: 'https://example.test/corpus-good.zip',
        builtAt,
        publicStores: ['ruflo', 'ruvector', 'cognitum-cogs'],
      };
      const { bytes, sig } = signManifest(manifest, keys.privateKey);
      const { fetchImpl } = makeFakeFetch({
        'https://example.test/manifest.json': { status: 200, body: bytes, headers: { ETag: '"etag-gen-two"' } },
        'https://example.test/manifest.json.sig': { status: 200, body: sig },
        'https://example.test/corpus-good.zip': { status: 200, body: archiveBytes },
      });

      let reloadedSlot = null;
      let stateDuringReload = null;
      const res = await pullCorpusOnce({
        dataDir: tmpDir,
        manifestUrl: 'https://example.test/manifest.json',
        publicKeyPem: keys.publicKey,
        fetchImpl,
        extractArchive: (_zip, dest) => {
          fs.writeFileSync(path.join(dest, 'corpus.marker'), 'green-payload');
        },
        reloadFrontend: async ({ slot }) => {
          reloadedSlot = slot;
          // state.json must NOT be updated before reloadFrontend succeeds
          stateDuringReload = JSON.parse(fs.readFileSync(path.join(tmpDir, 'state.json'), 'utf8'));
        },
      });

      expect(res.status).toBe('updated');
      expect(res.slot).toBe('green');
      expect(res.previousSlot).toBe('blue');
      expect(seenMethods).toEqual(['health', 'search_ruvnet']);
      expect(reloadedSlot).toBe('green');
      expect(stateDuringReload.currentSlot).toBe('blue');
      expect(fs.readlinkSync(path.join(tmpDir, 'current'))).toBe(path.join('slots', 'green'));
      expect(fs.readlinkSync(path.join(tmpDir, 'run', 'worker-current.sock'))).toBe(greenSock);

      const state = JSON.parse(fs.readFileSync(path.join(tmpDir, 'state.json'), 'utf8'));
      expect(state.currentSlot).toBe('green');
      expect(state.currentGen).toBe(2);
      expect(state.currentTag).toBe('corpus-good-next');
      expect(state.builtAt).toBe(builtAt);
      expect(fs.readFileSync(path.join(tmpDir, 'etag.txt'), 'utf8').trim()).toBe('"etag-gen-two"');
    } finally {
      await healthyWorker.close();
    }
  });

  it('triggers ntfy freshness alert when corpus is older than 36 hours', async () => {
    const nowMs = Date.now();
    const staleBuiltAt = new Date(nowMs - (37 * 3600 * 1000)).toISOString();
    const freshBuiltAt = new Date(nowMs - (2 * 3600 * 1000)).toISOString();
    const alerts = [];

    const freshRes = await checkFreshness(freshBuiltAt, {
      nowMs,
      ntfyTarget: (p) => alerts.push(p),
    });
    expect(freshRes.stale).toBe(false);
    expect(freshRes.alerted).toBe(false);
    expect(alerts.length).toBe(0);

    const staleRes = await checkFreshness(staleBuiltAt, {
      nowMs,
      ntfyTarget: (p) => alerts.push(p),
    });
    expect(staleRes.stale).toBe(true);
    expect(staleRes.alerted).toBe(true);
    expect(alerts.length).toBe(1);
    expect(alerts[0].title).toMatch(/stale/i);

    // Cooldown suppression: repeated calls within 6h for the same stale builtAt must not flood ntfy
    const cooldownDir = path.join(tmpDir, 'freshness-cooldown');
    const cAlerts = [];
    const first = await checkFreshness(staleBuiltAt, {
      nowMs,
      stateDir: cooldownDir,
      ntfyTarget: (p) => cAlerts.push(p),
    });
    expect(first.alerted).toBe(true);
    expect(first.suppressed).toBe(false);
    const second = await checkFreshness(staleBuiltAt, {
      nowMs: nowMs + 5 * 60 * 1000,
      stateDir: cooldownDir,
      ntfyTarget: (p) => cAlerts.push(p),
    });
    expect(second.stale).toBe(true);
    expect(second.alerted).toBe(false);
    expect(second.suppressed).toBe(true);
    expect(cAlerts.length).toBe(1);
    const afterCooldown = await checkFreshness(staleBuiltAt, {
      nowMs: nowMs + 6 * 3600 * 1000 + 1000,
      stateDir: cooldownDir,
      ntfyTarget: (p) => cAlerts.push(p),
    });
    expect(afterCooldown.alerted).toBe(true);
    expect(cAlerts.length).toBe(2);
    // Fresh corpus resets the cooldown state
    const recovered = await checkFreshness(freshBuiltAt, {
      nowMs: nowMs + 7 * 3600 * 1000,
      stateDir: cooldownDir,
      ntfyTarget: (p) => cAlerts.push(p),
    });
    expect(recovered.stale).toBe(false);
    expect(fs.existsSync(path.join(cooldownDir, 'freshness-alert-state.json'))).toBe(false);
  });

  it('recordBadTag persists entries readable by isBadTag', () => {
    const badTagsPath = path.join(tmpDir, 'bad-tags.json');
    expect(isBadTag(badTagsPath, 'tag-alpha')).toBe(false);
    recordBadTag(badTagsPath, 'tag-alpha', 'smoke-failed');
    expect(isBadTag(badTagsPath, 'tag-alpha')).toBe(true);
  });

  it('returns not-modified on 304 ETag hit without downloading signature or archive', async () => {
    fs.writeFileSync(path.join(tmpDir, 'etag.txt'), '"cached-etag-v1"\n', 'utf8');
    fs.writeFileSync(
      path.join(tmpDir, 'state.json'),
      JSON.stringify({ currentSlot: 'blue', currentGen: 7, currentTag: 'gen-seven', builtAt: new Date().toISOString() }),
    );
    const { fetchImpl, calls } = makeFakeFetch({
      'https://example.test/manifest.json': (opts) => ({
        status: opts.headers['If-None-Match'] === '"cached-etag-v1"' ? 304 : 200,
        body: '',
      }),
    });

    const res = await pullCorpusOnce({
      dataDir: tmpDir,
      manifestUrl: 'https://example.test/manifest.json',
      publicKeyPem: keys.publicKey,
      fetchImpl,
    });

    expect(res.status).toBe('not-modified');
    expect(res.currentGen).toBe(7);
    expect(calls.length).toBe(1);
    expect(calls[0].headers['If-None-Match']).toBe('"cached-etag-v1"');
  });

  it('aborts and records bad-tags.json on archive SHA-256 mismatch', async () => {
    const expectedSha = crypto.createHash('sha256').update(Buffer.from('expected')).digest('hex');
    const manifest = {
      tag: 'corpus-corrupt-zip',
      gen: 8,
      zipSha256: expectedSha,
      zipUrl: 'https://example.test/corrupt.zip',
      builtAt: new Date().toISOString(),
      publicStores: ['ruflo'],
    };
    const { bytes, sig } = signManifest(manifest, keys.privateKey);
    const alerts = [];
    const { fetchImpl } = makeFakeFetch({
      'https://example.test/manifest.json': { status: 200, body: bytes },
      'https://example.test/manifest.json.sig': { status: 200, body: sig },
      'https://example.test/corrupt.zip': { status: 200, body: Buffer.from('tampered-bytes') },
    });

    const res = await pullCorpusOnce({
      dataDir: tmpDir,
      manifestUrl: 'https://example.test/manifest.json',
      publicKeyPem: keys.publicKey,
      ntfyTarget: (p) => alerts.push(p),
      fetchImpl,
    });

    expect(res.status).toBe('aborted');
    expect(res.reason).toBe('sha256-mismatch');
    expect(isBadTag(path.join(tmpDir, 'bad-tags.json'), 'corpus-corrupt-zip')).toBe(true);
    expect(alerts.length).toBe(1);
  });

  it('bootstrap.sh passes bash -n syntax validation', () => {
    const bash = resolveBash();
    if (!bash) return;
    const check = spawnSync(bash, ['-n', BOOTSTRAP_SH], { encoding: 'utf8' });
    expect(check.status, check.stderr).toBe(0);
  });
});
