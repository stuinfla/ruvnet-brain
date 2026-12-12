import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { trackRetiredLocalKb, reclaimRetiredLocalKb } from '../../plugin/scripts/local-kb-reclaim.mjs';
import { pingSessionTelemetryIfOptedIn } from '../../plugin/scripts/session-telemetry.mjs';

const INSTALL_MJS = path.resolve(process.cwd(), 'bin/install.mjs');
const FORGE_GUARD_MJS = path.resolve(process.cwd(), 'kb/forge-guard.mjs');

function makeValidRvfBytes(size = 128) {
  const buf = Buffer.alloc(size, 0);
  buf.write('SFVR', 0, 'ascii');
  return buf;
}

describe('4.7 -> 5.x upgrade, fast-batch guard, 30-day reclaim & personal memory preservation', () => {
  it('bin/install.mjs trusts signature-verified releaseTag version even when PACKAGE_VERSION is older (e.g. 5.0.0 -> 5.5.2)', async () => {
    const src = fs.readFileSync(INSTALL_MJS, 'utf8');
    expect(src).toContain('resolveExpectedBundleVersion({ releaseTag, stageDir })');
    expect(src).not.toContain('versionSatisfies(PACKAGE_VERSION, releaseTag.slice(1))');
    process.env.RUVNET_BRAIN_IMPORT_ONLY = '1';
    const { resolveExpectedBundleVersion } = await import('../../bin/install.mjs');
    const newer = '5.5.2';
    expect(resolveExpectedBundleVersion({ releaseTag: `v${newer}`, packageVersion: '5.0.0' })).toBe(newer);
  });

  it('uninstallAll preserves real SOURCE.json updateManaged:false stores (kbName + real sidecars) and .swarm/ even on repeat runs', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rnb-uninstall-preserve-'));
    const kbDir = path.join(tmpHome, '.cache', 'ruvnet-brain', 'kb');
    const preserveDir = path.join(tmpHome, '.cache', 'ruvnet-brain', 'preserved-personal-assets');

    // Pre-populate preserved-personal-assets/.swarm to prove repeat runs NEVER silently lose .swarm/
    fs.mkdirSync(path.join(preserveDir, '.swarm'), { recursive: true });
    fs.writeFileSync(path.join(preserveDir, '.swarm', 'memory.db'), 'OLD_BACKUP');

    fs.mkdirSync(path.join(kbDir, '.swarm'), { recursive: true });
    fs.writeFileSync(path.join(kbDir, 'forge-ask.mjs'), '// marker\n');
    // Real SOURCE.json schema: `stores` object keyed by store name with `kbName`
    fs.writeFileSync(path.join(kbDir, 'SOURCE.json'), JSON.stringify({
      releaseTag: 'v9.9.1',
      stores: {
        'ruvnet-brain': { kbName: 'ruvnet-brain' },
        'my-personal-agentdb': { kbName: 'my-personal-agentdb', updateManaged: false },
      },
    }));
    fs.writeFileSync(path.join(kbDir, 'RVF-GENERATIONS.json'), JSON.stringify({
      stores: { 'my-personal-agentdb': { generationId: 'gen-personal-1' } },
    }));
    fs.writeFileSync(path.join(kbDir, 'my-personal-agentdb.big.rvf'), 'PERSONAL_RVF_BYTES');
    fs.writeFileSync(path.join(kbDir, 'my-personal-agentdb.big.rvf.idmap.json'), '["p1"]');
    fs.writeFileSync(path.join(kbDir, 'my-personal-agentdb.big.rvf.embed.json'), '{"model":"Xenova/bge-base-en-v1.5","dim":768}');
    fs.writeFileSync(path.join(kbDir, '.swarm', 'memory.db'), 'NEW_PERSONAL_AGENTDB_BYTES');

    try {
      execFileSync(process.execPath, [INSTALL_MJS, '--uninstall', '--yes'], {
        env: { ...process.env, HOME: tmpHome, RUVNET_BRAIN_KB: kbDir },
        stdio: 'pipe',
      });
    } catch {
      // ignore non-zero if optional host tools absent; check filesystem state
    }

    expect(fs.existsSync(kbDir)).toBe(false);
    expect(fs.readFileSync(path.join(preserveDir, 'my-personal-agentdb.big.rvf'), 'utf8')).toBe('PERSONAL_RVF_BYTES');
    expect(fs.readFileSync(path.join(preserveDir, 'my-personal-agentdb.big.rvf.idmap.json'), 'utf8')).toBe('["p1"]');
    expect(fs.readFileSync(path.join(preserveDir, 'my-personal-agentdb.big.rvf.embed.json'), 'utf8')).toContain('bge-base-en-v1.5');
    expect(fs.readFileSync(path.join(preserveDir, '.swarm', 'memory.db'), 'utf8')).toBe('NEW_PERSONAL_AGENTDB_BYTES');
    const meta = JSON.parse(fs.readFileSync(path.join(preserveDir, 'PRESERVED-META.json'), 'utf8'));
    expect(meta.stores['my-personal-agentdb']).toMatchObject({ kbName: 'my-personal-agentdb', updateManaged: false });
    expect(meta.rvfGenerations['my-personal-agentdb']).toEqual({ generationId: 'gen-personal-1' });

    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('forge-guard.mjs fast-batch mode validates SFVR + idmap + embed.json in <1s and rejects bad magic or missing embed/idmap', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rnb-fast-guard-'));
    try {
      const name = 'cognitum-learn-site';
      const passage = 'This is a complete passage with plenty of real content to pass the truncation gate.';
      fs.writeFileSync(path.join(tmpDir, `${name}.big.rvf`), makeValidRvfBytes(128));
      fs.writeFileSync(path.join(tmpDir, `${name}.big.rvf.idmap.json`), JSON.stringify(['p1']));
      fs.writeFileSync(path.join(tmpDir, `${name}.big.rvf.embed.json`), JSON.stringify({ model: 'Xenova/bge-base-en-v1.5', dim: 768 }));
      fs.writeFileSync(path.join(tmpDir, `${name}.passages.jsonl`), `${JSON.stringify({ id: 'p1', text: passage })}\n`);
      fs.writeFileSync(path.join(tmpDir, `${name}.meta.json`), JSON.stringify({
        name,
        model: 'Xenova/bge-base-en-v1.5',
        entries: { p1: { preview: passage.slice(0, 40) } },
      }));

      const t0 = Date.now();
      const out = execFileSync(process.execPath, [FORGE_GUARD_MJS, '--dir', tmpDir, '--name', name], {
        env: { ...process.env, FORGE_UPDATE_VALIDATION: '1', RUVNET_REFRESH_RUN_TOKEN: 'test-token' },
        encoding: 'utf8',
      });
      const elapsedMs = Date.now() - t0;
      expect(out).toContain('=== OVERALL: PASS ===');
      expect(out).toContain('SFVR');
      expect(elapsedMs).toBeLessThan(2000);

      // Corrupt magic bytes (128 bytes of garbage) must FAIL fast-batch validation
      fs.writeFileSync(path.join(tmpDir, `${name}.big.rvf`), Buffer.alloc(128, 0x52));
      expect(() => execFileSync(process.execPath, [FORGE_GUARD_MJS, '--dir', tmpDir, '--name', name], {
        env: { ...process.env, FORGE_UPDATE_VALIDATION: '1', RUVNET_REFRESH_RUN_TOKEN: 'test-token' },
        stdio: 'pipe',
      })).toThrow();

      // Restore valid SFVR but delete embed.json -> must FAIL on --variant big
      fs.writeFileSync(path.join(tmpDir, `${name}.big.rvf`), makeValidRvfBytes(128));
      fs.unlinkSync(path.join(tmpDir, `${name}.big.rvf.embed.json`));
      expect(() => execFileSync(process.execPath, [FORGE_GUARD_MJS, '--dir', tmpDir, '--name', name], {
        env: { ...process.env, FORGE_UPDATE_VALIDATION: '1', RUVNET_REFRESH_RUN_TOKEN: 'test-token' },
        stdio: 'pipe',
      })).toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('30-day retired local KB offer -> reclaim deletes managed stock KB, preserves real SOURCE.json personal stores + .swarm, and knows old KB is gone', () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rnb-reclaim-'));
    const kbDir = path.join(stateDir, 'kb');
    try {
      fs.mkdirSync(path.join(kbDir, '.swarm'), { recursive: true });
      fs.writeFileSync(path.join(kbDir, 'SOURCE.json'), JSON.stringify({
        releaseTag: 'v9.9.4',
        stores: {
          'ruvnet-brain': { kbName: 'ruvnet-brain' },
          'my-personal-memory': { kbName: 'my-personal-memory', updateManaged: false },
        },
      }));
      fs.writeFileSync(path.join(kbDir, 'ruvnet-brain.big.rvf'), makeValidRvfBytes(4096));
      fs.writeFileSync(path.join(kbDir, 'ruvnet-brain.big.rvf.idmap.json'), '["1"]');
      fs.writeFileSync(path.join(kbDir, 'ruvnet-brain.big.rvf.embed.json'), '{"model":"bge","dim":768}');
      fs.writeFileSync(path.join(kbDir, 'ruvnet-brain.passages.jsonl'), '{"id":"1","text":"stock"}\n');
      fs.writeFileSync(path.join(kbDir, 'my-personal-memory.big.rvf'), 'MY_PERSONAL_VECTOR_STORE');
      fs.writeFileSync(path.join(kbDir, 'my-personal-memory.big.rvf.idmap.json'), '["m1"]');
      fs.writeFileSync(path.join(kbDir, '.swarm', 'memory.db'), 'MY_PERSONAL_SWARM_DB');

      const day0 = Date.parse('2026-11-01T00:00:00Z');
      // Local mode returns immediately without touching stamp
      expect(trackRetiredLocalKb({ stateDir, kbDir, corpusMode: 'local', now: day0 }).status).toBe('local-active');
      expect(fs.existsSync(path.join(stateDir, 'retired-local-kb.json'))).toBe(false);

      const r0 = trackRetiredLocalKb({ stateDir, kbDir, corpusMode: 'hosted', now: day0 });
      expect(r0.status).toBe('waiting');
      expect(r0.offerReclaim).toBe(false);

      const day31 = Date.parse('2026-12-02T00:00:00Z');
      const r31 = trackRetiredLocalKb({ stateDir, kbDir, corpusMode: 'hosted', now: day31 });
      expect(r31.status).toBe('offer-reclaim');
      expect(r31.offerReclaim).toBe(true);
      expect(r31.notice).toContain('--reclaim-local-kb');

      const reclaimed = reclaimRetiredLocalKb({ stateDir, kbDir, now: day31 });
      expect(reclaimed.ok).toBe(true);
      expect(reclaimed.freedBytes).toBeGreaterThan(4000);
      expect(reclaimed.preservedStores).toEqual(['my-personal-memory']);
      expect(reclaimed.preservedSwarm).toBe(true);

      // Stock store & sidecars deleted; personal memories + sidecars survive BOTH in kbDir and preserved-personal-assets
      expect(fs.existsSync(path.join(kbDir, 'ruvnet-brain.big.rvf'))).toBe(false);
      expect(fs.existsSync(path.join(kbDir, 'ruvnet-brain.big.rvf.idmap.json'))).toBe(false);
      expect(fs.readFileSync(path.join(kbDir, 'my-personal-memory.big.rvf'), 'utf8')).toBe('MY_PERSONAL_VECTOR_STORE');
      expect(fs.readFileSync(path.join(kbDir, 'my-personal-memory.big.rvf.idmap.json'), 'utf8')).toBe('["m1"]');
      expect(fs.readFileSync(path.join(kbDir, '.swarm', 'memory.db'), 'utf8')).toBe('MY_PERSONAL_SWARM_DB');
      expect(fs.readFileSync(path.join(stateDir, 'preserved-personal-assets', 'my-personal-memory.big.rvf'), 'utf8')).toBe('MY_PERSONAL_VECTOR_STORE');
      const updatedSource = JSON.parse(fs.readFileSync(path.join(kbDir, 'SOURCE.json'), 'utf8'));
      expect(updatedSource.stores['my-personal-memory']).toMatchObject({ kbName: 'my-personal-memory', updateManaged: false });
      expect(updatedSource.stores['ruvnet-brain']).toBeUndefined();

      // System now knows the old local KB is gone and never nags again
      const after = trackRetiredLocalKb({ stateDir, kbDir, corpusMode: 'hosted', now: day31 + 86_400_000 });
      expect(after.status).toBe('gone');
      expect(after.gone).toBe(true);
      expect(after.offerReclaim).toBe(false);
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('pingSessionTelemetryIfOptedIn flushes accumulated counts (no starvation) with unique aid and AbortSignal timeout', () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rnb-sess-tel-'));
    try {
      const calls = [];
      const fetchFn = (url, opts) => { calls.push({ url, opts }); return Promise.resolve({ ok: true }); };
      const now = new Date('2026-12-04T10:00:00Z');

      // No consent -> silent
      expect(pingSessionTelemetryIfOptedIn({ stateDir, env: {}, version: '9.9.4', now, fetchFn })).toBe(false);
      expect(calls).toHaveLength(0);

      // Seed prior day's queued search count to prove SessionStart flushes it instead of starving it
      fs.writeFileSync(path.join(stateDir, '.telemetry-consent'), 'yes\n');
      fs.writeFileSync(path.join(stateDir, '.telemetry-queue.json'), JSON.stringify({
        day: '2026-12-03',
        lastSent: '2026-12-03',
        counts: { search: 7, session: 0, console: 2 },
      }));

      expect(pingSessionTelemetryIfOptedIn({ stateDir, env: {}, version: '9.9.4', now, fetchFn })).toBe(true);
      expect(calls).toHaveLength(3);
      const bodies = calls.map((c) => JSON.parse(c.opts.body));
      const aid = bodies[0].aid;
      expect(aid).toMatch(/^[a-f0-9]{32}$/);
      expect(bodies).toContainEqual({ event: 'search', v: 'v9.9.4', n: 7, aid });
      expect(bodies).toContainEqual({ event: 'session', v: 'v9.9.4', n: 1, aid });
      expect(bodies).toContainEqual({ event: 'console', v: 'v9.9.4', n: 2, aid });
      expect(calls[0].opts.signal).toBeInstanceOf(AbortSignal);

      // Second call same day -> deduped
      expect(pingSessionTelemetryIfOptedIn({ stateDir, env: {}, version: '9.9.4', now, fetchFn })).toBe(false);
      expect(calls).toHaveLength(3);
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  });
});
