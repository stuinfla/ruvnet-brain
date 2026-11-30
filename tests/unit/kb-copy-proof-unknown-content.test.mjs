import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INSTALLER_WRITTEN, kbCopyProof } from '../../plugin/scripts/kb-copy-proof.mjs';
import { sweepFootprint } from '../../plugin/scripts/brain-footprint.mjs';

const roots = [];
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const put = (root, name, value) => {
  const file = path.join(root, name); fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
};
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-unknown-proof-')); roots.push(root);
  const home = path.join(root, 'home'), brainHome = path.join(home, '.cache', 'ruvnet-brain');
  const liveDir = path.join(brainHome, 'kb'), copyDir = path.join(brainHome, 'kb.install-preserved-test');
  for (const dir of [liveDir, copyDir]) put(dir, 'SOURCE.json', { stores: [{ kbName: 'agentdb', updateManaged: true }] });
  put(liveDir, 'agentdb.big.rvf', 'new public bytes'); put(copyDir, 'agentdb.big.rvf', 'old public bytes');
  return { root, home, brainHome, liveDir, copyDir };
}
const witness = (dir, file) => {
  const bytes = fs.readFileSync(path.join(dir, file));
  put(dir, 'ARCHIVE-MANIFEST.json', { files: [{ path: file, bytes: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex') }] });
};

describe('unknown-content preservation during KB copy reclamation (#335)', () => {
  // Review round 2 (Opus #5): the installer places these with the updater; an older copy's placed version differs from
  // the live one and is in no bundle manifest, so it was kept as unique and the ~745 MB copy was never reclaimed.
  it.each(['forge-guard-injection.mjs', 'download-retry.mjs'])('an older installer-placed %s does not keep a copy', (name) => {
    const f = fixture(); put(f.copyDir, name, '// placed by an older package\n'); put(f.liveDir, name, '// placed by this package\n');
    expect(kbCopyProof(f)).toMatchObject({ disposable: true, unique: [] });
  });
  it('every file bin/install.mjs places with the updater is exempt as installer-written', () => {
    const source = fs.readFileSync(new URL('../../bin/install.mjs', import.meta.url), 'utf8');
    const list = source.match(/const UPDATER_FILES = \[([^\]]*)\]/)?.[1];
    expect(list).toBeTruthy();
    const placed = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(placed.length).toBeGreaterThanOrEqual(9);
    expect(placed.filter((name) => !INSTALLER_WRITTEN.has(name))).toEqual([]);
    expect(INSTALLER_WRITTEN.has('coverage-integrity.mjs')).toBe(true); // placeTrustedCoverageValidator
    expect(INSTALLER_WRITTEN.has('INSTALLED-PROFILE.json')).toBe(true); // #536 / #530
  });
  it('retains same-length differing unknown bytes at an existing live pathname', () => {
    const f = fixture(); put(f.copyDir, 'user-notes.txt', 'older'); put(f.liveDir, 'user-notes.txt', 'newer');
    expect(kbCopyProof(f)).toMatchObject({ disposable: false, unique: [{ file: 'user-notes.txt' }] });
  });
  it('accepts identical unknown regular bytes and existing governed public artifacts', () => {
    const f = fixture(); for (const dir of [f.liveDir, f.copyDir]) put(dir, 'user-notes.txt', 'same');
    put(f.copyDir, 'agentdb.big.meta.json', 'old public metadata');
    expect(kbCopyProof(f)).toMatchObject({ disposable: true, unique: [] });
  });
  it.each(['missing', 'directory', 'symlink'])('retains unknown bytes when live has a %s destination', (kind) => {
    const f = fixture(); put(f.copyDir, 'user-notes.txt', 'original');
    if (kind === 'directory') fs.mkdirSync(path.join(f.liveDir, 'user-notes.txt'));
    if (kind === 'symlink') {
      // Deterministic leaf-link type avoids requiring Windows symlink privilege; content is identical.
      put(f.liveDir, 'user-notes.txt', 'original'); const original = fs.lstatSync;
      vi.spyOn(fs, 'lstatSync').mockImplementation((file, ...args) => file === path.join(f.liveDir, 'user-notes.txt')
        ? { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false } : original(file, ...args));
    }
    expect(kbCopyProof(f).disposable).toBe(false);
  });
  it('does not follow a live ancestor symlink even to byte-identical unknown content', () => {
    const f = fixture(); put(f.copyDir, 'notes/user.txt', 'original'); put(f.root, 'outside/user.txt', 'original');
    fs.symlinkSync(path.join(f.root, 'outside'), path.join(f.liveDir, 'notes'), process.platform === 'win32' ? 'junction' : 'dir');
    expect(kbCopyProof(f)).toMatchObject({ disposable: false, unique: [{ file: path.join('notes', 'user.txt'), why: expect.stringContaining('ancestor') }] });
  });
  it('does not traverse a copy ancestor symlink', () => {
    const f = fixture(); put(f.liveDir, 'notes/user.txt', 'original'); put(f.root, 'outside/user.txt', 'original');
    fs.symlinkSync(path.join(f.root, 'outside'), path.join(f.copyDir, 'notes'), process.platform === 'win32' ? 'junction' : 'dir');
    expect(kbCopyProof(f).disposable).toBe(false);
  });
  it('retains differing nested unknown content', () => {
    const f = fixture(); put(f.copyDir, 'notes/user.txt', 'original'); put(f.liveDir, 'notes/user.txt', 'changed');
    expect(kbCopyProof(f).unique.map(u => u.file)).toContain(path.join('notes', 'user.txt'));
  });
  it.each(['liveDir', 'copyDir'])('private fence in %s precedes public manifest authority', (side) => {
    const f = fixture(); put(f[side], 'PRIVATE-STORES.json', { privateStores: ['agentdb'] });
    witness(f.copyDir, 'agentdb.big.rvf');
    expect(kbCopyProof(f).unique.map(u => u.file)).toContain('agentdb.big.rvf');
  });
  it.each(['copyDir', 'liveDir'])('updateManaged:false alias in %s precedes reinstallable node_modules exemption', (side) => {
    const f = fixture(); put(f[side], 'SOURCE.json', { stores: [{ kbName: 'private', updateManaged: false }] });
    put(f[side], 'RVF-GENERATIONS.json', { stores: { private: { file: 'node_modules/alias.rvf' } } });
    put(f.copyDir, 'node_modules/alias.rvf', 'sole private bytes'); witness(f.copyDir, 'node_modules/alias.rvf');
    expect(kbCopyProof(f).unique.map(u => u.file)).toContain(path.join('node_modules', 'alias.rvf'));
  });
  it.each(['SOURCE.json', 'RVF-GENERATIONS.json', 'repo-aliases.json', 'unknown.metadata.json'])('retains unowned differing/copy-only %s', (file) => {
    const f = fixture(); const value = file === 'SOURCE.json' ? { stores: [{ kbName: 'private', updateManaged: false }], privateNote: 'original' }
      : file === 'RVF-GENERATIONS.json' ? { stores: { private: { file: 'private.rvf' } } } : { privateAlias: ['private'] };
    put(f.copyDir, file, value);
    expect(kbCopyProof(f).unique.map(u => u.file)).toContain(file);
  });
  it.each(['PRIVATE-STORES.json', 'SOURCE.json', 'RVF-GENERATIONS.json', 'repo-aliases.json'])('malformed %s fails closed', (file) => {
    const f = fixture(); put(f.copyDir, file, '{malformed');
    expect(kbCopyProof(f)).toMatchObject({ disposable: false, reason: expect.stringContaining('metadata') });
  });
  it.each(['agentdb', null])('malformed private fence shape %s fails closed despite a public manifest', (privateStores) => {
    const f = fixture(); put(f.copyDir, 'PRIVATE-STORES.json', { privateStores }); witness(f.copyDir, 'agentdb.big.rvf');
    expect(kbCopyProof(f).disposable).toBe(false);
  });
  it.each([null, 'not-a-store', 42, []])('malformed SOURCE map value %s cannot erase private membership', (value) => {
    const f = fixture(); put(f.copyDir, 'SOURCE.json', { stores: { private: value } });
    expect(kbCopyProof(f)).toMatchObject({ disposable: false, reason: expect.stringContaining('metadata') });
  });
  it('unreadable copy enumeration cannot become an empty disposable inventory', () => {
    const f = fixture(), original = fs.readdirSync;
    vi.spyOn(fs, 'readdirSync').mockImplementation((dir, ...args) => {
      if (dir === f.copyDir) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return original(dir, ...args);
    });
    expect(kbCopyProof(f)).toMatchObject({ disposable: false, reason: expect.stringContaining('unreadable copy') });
  });
  it('a special file type keeps the copy', () => {
    const f = fixture(); put(f.copyDir, 'special', 'placeholder'); const original = fs.lstatSync;
    vi.spyOn(fs, 'lstatSync').mockImplementation((file, ...args) => file === path.join(f.copyDir, 'special')
      ? { isSymbolicLink: () => false, isDirectory: () => false, isFile: () => false } : original(file, ...args));
    expect(kbCopyProof(f)).toMatchObject({ disposable: false, reason: expect.stringContaining('unsupported file type') });
  });
  it('real sweep keeps differing unknown bytes while removing only a separate proven duplicate', () => {
    const f = fixture(); put(f.copyDir, 'user-notes.txt', 'older'); put(f.liveDir, 'user-notes.txt', 'newer');
    const duplicate = path.join(f.brainHome, 'kb.install-preserved-duplicate'); fs.mkdirSync(duplicate);
    for (const file of ['SOURCE.json', 'agentdb.big.rvf']) fs.copyFileSync(path.join(f.liveDir, file), path.join(duplicate, file));
    const result = sweepFootprint({ apply: true, home: f.home, env: { HOME: f.home } });
    expect(result.errors).toEqual([]); expect(fs.existsSync(duplicate)).toBe(false);
    expect(fs.readFileSync(path.join(f.copyDir, 'user-notes.txt'), 'utf8')).toBe('older');
    expect(fs.readFileSync(path.join(f.liveDir, 'user-notes.txt'), 'utf8')).toBe('newer');
  });

  it('disposes an older copy whose SOURCE.json differs only by installer/updater corpus stamps, while keeping tampered SOURCE.json (#536)', () => {
    const f = fixture();
    const baseSource = { brainVersion: '5.1.1', releaseTag: 'v5.1.1', stores: { agentdb: { kbName: 'agentdb', updateManaged: true } } };
    const canonical = `${JSON.stringify(baseSource, null, 2)}\n`;
    put(f.copyDir, 'SOURCE.json', canonical);
    witness(f.copyDir, 'SOURCE.json');
    put(f.copyDir, 'ARCHIVE-MANIFEST.json', {
      files: ['SOURCE.json', 'agentdb.big.rvf'].map((file) => {
        const bytes = fs.readFileSync(path.join(f.copyDir, file));
        return { path: file, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
      }),
    });
    // Updater stamps corpusReleaseTag & corpusGeneration after extraction:
    put(f.copyDir, 'SOURCE.json', `${JSON.stringify({
      ...baseSource,
      corpusReleaseTag: `corpus-sha256-${'a'.repeat(64)}`,
      corpusGeneration: '2026-11-25T00:00:00.000Z',
    }, null, 2)}\n`);
    expect(kbCopyProof(f)).toMatchObject({ disposable: true, unique: [] });

    // Adding any non-stamp user/custom field must STILL keep SOURCE.json in unique:
    put(f.copyDir, 'SOURCE.json', `${JSON.stringify({
      ...baseSource,
      corpusReleaseTag: `corpus-sha256-${'a'.repeat(64)}`,
      privateNote: 'do not drop me',
    }, null, 2)}\n`);
    expect(kbCopyProof(f).unique.map((u) => u.file)).toContain('SOURCE.json');

    // Stamped SOURCE.json WITH an identical private-store overlay entry (matches liveDir) is also disposable,
    // while differing private-store metadata stays retained:
    const privateEntry = { kbName: 'notes', updateManaged: false, builtUtc: '2026-11-25T00:00:00.000Z' };
    put(f.liveDir, 'PRIVATE-STORES.json', { privateStores: ['notes'] });
    put(f.liveDir, 'notes.big.rvf', 'private-bytes');
    put(f.liveDir, 'SOURCE.json', `${JSON.stringify({
      brainVersion: '5.1.1',
      stores: { notes: privateEntry },
    }, null, 2)}\n`);
    put(f.copyDir, 'PRIVATE-STORES.json', { privateStores: ['notes'] });
    put(f.copyDir, 'notes.big.rvf', 'private-bytes');
    put(f.copyDir, 'SOURCE.json', `${JSON.stringify({
      ...baseSource,
      stores: { ...baseSource.stores, notes: privateEntry },
      corpusReleaseTag: `corpus-sha256-${'a'.repeat(64)}`,
      corpusGeneration: '2026-11-25T00:00:00.000Z',
    }, null, 2)}\n`);
    expect(kbCopyProof(f)).toMatchObject({ disposable: true, unique: [] });

    put(f.copyDir, 'SOURCE.json', `${JSON.stringify({
      ...baseSource,
      stores: { ...baseSource.stores, notes: { ...privateEntry, builtUtc: '2026-11-20T00:00:00.000Z' } },
      corpusReleaseTag: `corpus-sha256-${'a'.repeat(64)}`,
    }, null, 2)}\n`);
    expect(kbCopyProof(f).unique.map((u) => u.file)).toContain('SOURCE.json');
  });

  it('disposes a RuVector Only copy whose capability-cards and RVF-GENERATIONS match its manifest after profiling (#536)', async () => {
    const f = fixture();
    const baseSource = {
      brainVersion: '5.1.1',
      releaseTag: 'v5.1.1',
      stores: { ruvector: { kbName: 'ruvector', updateManaged: true }, agentdb: { kbName: 'agentdb', updateManaged: true } },
    };
    const publicLedger = {
      schemaVersion: 2,
      kind: 'ruvnet-brain-public-generation-ledger',
      brainVersion: '5.1.1',
      releaseTag: 'v5.1.1',
      sourceSnapshot: 'b'.repeat(40),
      stores: { ruvector: { file: 'ruvector.big.rvf' }, agentdb: { file: 'agentdb.big.rvf' } },
    };
    const cards = '# Capability Cards\n\n## ruvector\nVector search.\n\n## agentdb\nAgent memory.\n';
    for (const dir of [f.liveDir, f.copyDir]) {
      put(dir, 'SOURCE.json', `${JSON.stringify(baseSource, null, 2)}\n`);
      put(dir, 'PRIVATE-STORES.json', `${JSON.stringify({ privateStores: [] }, null, 2)}\n`);
      put(dir, 'ruvector.big.rvf', dir === f.liveDir ? 'live-rv' : 'old-rv');
    }
    put(f.copyDir, 'PUBLIC-RVF-GENERATIONS.json', `${JSON.stringify(publicLedger, null, 2)}\n`);
    put(f.copyDir, 'RVF-GENERATIONS.json', `${JSON.stringify({ ...publicLedger, kind: 'ruvnet-brain-runtime-generation-ledger' }, null, 2)}\n`);
    put(f.copyDir, 'capability-cards.md', cards);
    put(f.copyDir, 'ARCHIVE-MANIFEST.json', {
      files: ['SOURCE.json', 'PUBLIC-RVF-GENERATIONS.json', 'RVF-GENERATIONS.json', 'capability-cards.md', 'ruvector.big.rvf'].map((file) => {
        const bytes = fs.readFileSync(path.join(f.copyDir, file));
        return { path: file, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
      }),
    });
    const { applyBrainProfile } = await import('../../kb/brain-profile.mjs');
    applyBrainProfile(f.copyDir, 'ruvector');
    expect(kbCopyProof(f)).toMatchObject({ disposable: true, unique: [] });

    // User-added card section in copy's capability-cards.md must still keep the copy:
    fs.appendFileSync(path.join(f.copyDir, 'capability-cards.md'), '\n## custom-private\nKeep me.\n');
    expect(kbCopyProof(f).unique.map((u) => u.file)).toContain('capability-cards.md');
  });

  it('rescues the newest tail of an oversized update.log and invalidates stale rule-2 proof cache entries (#536)', () => {
    const f = fixture();
    const head = Buffer.alloc(2 * 1024 * 1024, 0x41);
    const tail = Buffer.from('TAIL-LOG-ENTRY\n');
    put(f.copyDir, 'update.log', Buffer.concat([head, tail]));
    put(f.home, '.cache/ruvnet-brain/.footprint-proof-cache.json', {
      schemaVersion: 2,
      entries: {
        [f.copyDir]: { rule: 2, copy: 'stale', live: 'stale', reason: 'cached under old rule', unique: [{ file: 'update.log', why: 'old rule' }] },
      },
    });
    const proof = kbCopyProof(f);
    expect(proof).toMatchObject({ disposable: true, unique: [] });
    expect(proof.rescue).toEqual([expect.objectContaining({ file: 'update.log', bytes: 2 * 1024 * 1024, tail: true })]);

    const swept = sweepFootprint({ apply: true, home: f.home, env: { HOME: f.home } });
    expect(swept.errors).toEqual([]);
    expect(fs.existsSync(f.copyDir)).toBe(false);
    const rescued = fs.readFileSync(path.join(f.brainHome, 'kb-copy-rescued', path.basename(f.copyDir), 'update.log'));
    expect(rescued.length).toBe(2 * 1024 * 1024);
    expect(rescued.toString('utf8').endsWith('TAIL-LOG-ENTRY\n')).toBe(true);
  });

  it('matchesOverlayPrivateStores handles both canonical privateStores and legacy stores fences plus INSTALLED-PROFILE.json (#536)', () => {
    for (const key of ['privateStores', 'stores']) {
      const f = fixture();
      const emptyFence = `${JSON.stringify({ [key]: [] }, null, 2)}\n`;
      put(f.copyDir, 'PRIVATE-STORES.json', emptyFence);
      put(f.copyDir, 'ARCHIVE-MANIFEST.json', {
        files: ['SOURCE.json', 'agentdb.big.rvf', 'PRIVATE-STORES.json'].map((file) => {
          const bytes = fs.readFileSync(path.join(f.copyDir, file));
          return { path: file, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
        }),
      });
      // Both copyDir and liveDir add the private overlay entry; copyDir also carries INSTALLED-PROFILE.json.
      put(f.liveDir, 'PRIVATE-STORES.json', `${JSON.stringify({ [key]: ['notes'] }, null, 2)}\n`);
      put(f.liveDir, 'notes.big.rvf', 'private-bytes');
      put(f.copyDir, 'PRIVATE-STORES.json', `${JSON.stringify({ [key]: ['notes'] }, null, 2)}\n`);
      put(f.copyDir, 'notes.big.rvf', 'private-bytes');
      put(f.copyDir, 'INSTALLED-PROFILE.json', JSON.stringify({ profile: 'ruvector' }));
      expect(kbCopyProof(f), key).toMatchObject({ disposable: true, unique: [] });

      // Non-empty baseline private fence (like shipped kb/PRIVATE-STORES.json) plus appended overlay entry in both:
      const baseline = ['cognitum-api', 'cognitum-platform-docs', 'ruv-meetings'];
      put(f.copyDir, 'PRIVATE-STORES.json', `${JSON.stringify({ [key]: baseline }, null, 2)}\n`);
      put(f.copyDir, 'ARCHIVE-MANIFEST.json', {
        files: ['SOURCE.json', 'agentdb.big.rvf', 'PRIVATE-STORES.json'].map((file) => {
          const bytes = fs.readFileSync(path.join(f.copyDir, file));
          return { path: file, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
        }),
      });
      put(f.liveDir, 'PRIVATE-STORES.json', `${JSON.stringify({ [key]: [...baseline, 'notes'] }, null, 2)}\n`);
      put(f.copyDir, 'PRIVATE-STORES.json', `${JSON.stringify({ [key]: [...baseline, 'notes'] }, null, 2)}\n`);
      expect(kbCopyProof(f), `${key}-baseline`).toMatchObject({ disposable: true, unique: [] });

      // An overlay entry absent from liveDir must STILL keep PRIVATE-STORES.json:
      put(f.copyDir, 'PRIVATE-STORES.json', `${JSON.stringify({ [key]: [...baseline, 'notes', 'orphan'] }, null, 2)}\n`);
      expect(kbCopyProof(f).unique.map((u) => u.file), key).toContain('PRIVATE-STORES.json');
    }
  });
});
