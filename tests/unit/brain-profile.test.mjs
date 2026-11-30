import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  PROFILE_COMPLETE,
  PROFILE_RUVECTOR,
  applyBrainProfile,
  discoverStoreFamilies,
  measureBrainProfile,
  readBrainProfile,
  restoreCompleteProfile,
} from '../../kb/brain-profile.mjs';
import {
  coverageGenerationFor,
  releaseCoverageGenerationFor,
  validateCoverageDirectory,
  validatePublicInventory,
} from '../../plugin/scripts/coverage-integrity.mjs';
import { doctorSmokeArgs, RUVECTOR_SMOKE_QUERY } from '../../scripts/installed-brain-health.mjs';

let root;
let source;
let installed;

function writeBundle(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SOURCE.json'), JSON.stringify({ stores: {
    ruvector: { kbName: 'ruvector' }, ruflo: { kbName: 'ruflo' },
  } }));
  fs.writeFileSync(path.join(dir, 'PRIVATE-STORES.json'), JSON.stringify({ privateStores: [] }));
  for (const [name, size] of Object.entries({
    'ruvector.rvf': 50,
    'ruvector.big.rvf': 100,
    'ruvector.idmap.json': 10,
    'ruflo.rvf': 70,
    'ruflo.big.rvf': 140,
    'ruflo.idmap.json': 10,
  })) fs.writeFileSync(path.join(dir, name), Buffer.alloc(size, 1));
  fs.writeFileSync(path.join(dir, 'ruvector-primer.md'), 'ruvector primer');
  fs.writeFileSync(path.join(dir, 'ruflo-primer.md'), 'ruflo primer');
  fs.writeFileSync(path.join(dir, 'forge-mcp-all.mjs'), '// shared reader');
  fs.writeFileSync(path.join(dir, 'capability-cards.md'), [
    '# Capability Cards',
    '',
    'Shared introduction.',
    '',
    '## ruflo',
    'Orchestration.',
    '',
    '## ruvector',
    'Vector search.',
    '',
    '## agentdb',
    'Memory.',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'RVF-GENERATIONS.json'), JSON.stringify({
    stores: { ruflo: { release: 'x' }, ruvector: { release: 'x' } },
  }));
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-profile-'));
  source = path.join(root, 'complete');
  installed = path.join(root, 'installed');
  writeBundle(source);
  fs.cpSync(source, installed, { recursive: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('brain storage profiles', () => {
  it('preserves private, local and unlisted families and arbitrary managed-name siblings', () => {
    const sourceFile = path.join(installed, 'SOURCE.json');
    const policy = JSON.parse(fs.readFileSync(sourceFile));
    policy.stores.tenant = { kbName: 'tenant', updateManaged: false };
    policy.stores.secret = { kbName: 'secret' };
    fs.writeFileSync(sourceFile, JSON.stringify(policy));
    fs.writeFileSync(path.join(installed, 'PRIVATE-STORES.json'), JSON.stringify({ privateStores: ['SECRET'] }));
    const preserved = ['tenant.rvf', 'secret.rvf', 'local.rvf', 'ruflo.private-notes'];
    for (const name of preserved) fs.writeFileSync(path.join(installed, name), `private:${name}`);
    fs.mkdirSync(path.join(installed, 'ruflo'));
    fs.writeFileSync(path.join(installed, 'ruflo', 'notes'), 'private directory');
    const ledgerFile = path.join(installed, 'RVF-GENERATIONS.json');
    const ledger = JSON.parse(fs.readFileSync(ledgerFile));
    ledger.stores.tenant = { private: true };
    ledger.stores.local = { local: true };
    fs.writeFileSync(ledgerFile, JSON.stringify(ledger));
    applyBrainProfile(installed, PROFILE_RUVECTOR);
    for (const name of preserved) expect(fs.readFileSync(path.join(installed, name), 'utf8')).toBe(`private:${name}`);
    expect(fs.readFileSync(path.join(installed, 'ruflo', 'notes'), 'utf8')).toBe('private directory');
    expect(JSON.parse(fs.readFileSync(ledgerFile)).stores.tenant).toEqual({ private: true });
    expect(JSON.parse(fs.readFileSync(ledgerFile)).stores.local).toEqual({ local: true });
    expect(fs.existsSync(path.join(installed, 'ruflo.rvf'))).toBe(false);
  });

  it.each(['SOURCE.json', 'PRIVATE-STORES.json', 'RVF-GENERATIONS.json'])('rejects corrupt %s before deleting files', (name) => {
    fs.writeFileSync(path.join(installed, name), '{broken');
    expect(() => applyBrainProfile(installed, PROFILE_RUVECTOR)).toThrow();
    expect(fs.existsSync(path.join(installed, 'ruflo.rvf'))).toBe(true);
    expect(fs.existsSync(path.join(installed, 'ruflo.big.rvf'))).toBe(true);
  });

  it('applies RuVector Only to a brain whose published store names contain a dot (dspy.ts, ruv.io)', () => {
    // MEASURED 2026-09-30 (scripts/customer-state-matrix.mjs, profile=ruvector): every installed release from
    // 4.3.28 through 4.3.39 ships stores `dspy.ts` and `ruv.io`. The ownership name rule rejected the dot, so
    // applyBrainProfile threw "invalid SOURCE store ownership" on every real brain: the Console's RuVector
    // Only switch, the installer's profile re-apply, and forge-update's prepareCandidate for a ruvector customer.
    const source = JSON.parse(fs.readFileSync(path.join(installed, 'SOURCE.json'), 'utf8'));
    source.stores['dspy.ts'] = { kbName: 'dspy.ts' };
    fs.writeFileSync(path.join(installed, 'SOURCE.json'), JSON.stringify(source));
    fs.writeFileSync(path.join(installed, 'dspy.ts.big.rvf'), Buffer.alloc(30, 1));
    const ledger = JSON.parse(fs.readFileSync(path.join(installed, 'RVF-GENERATIONS.json'), 'utf8'));
    ledger.stores['dspy.ts'] = { release: 'x' };
    fs.writeFileSync(path.join(installed, 'RVF-GENERATIONS.json'), JSON.stringify(ledger));
    const result = applyBrainProfile(installed, PROFILE_RUVECTOR);
    expect(result.removedStores.sort()).toEqual(['dspy.ts', 'ruflo']);
    expect(discoverStoreFamilies(installed)).toEqual(['ruvector']);
    // The rule still refuses names that could walk out of the brain.
    for (const bad of ['..', '../ruflo', '.hidden', 'a/b']) {
      const copy = JSON.parse(fs.readFileSync(path.join(installed, 'SOURCE.json'), 'utf8'));
      copy.stores[bad] = { kbName: bad };
      fs.writeFileSync(path.join(installed, 'SOURCE.json'), JSON.stringify(copy));
      expect(() => applyBrainProfile(installed, PROFILE_RUVECTOR), bad).toThrow(/invalid SOURCE store ownership/);
      delete copy.stores[bad];
      fs.writeFileSync(path.join(installed, 'SOURCE.json'), JSON.stringify(copy));
    }
  });

  it('treats public-ledger stores that SOURCE.json does not list (concepts, ruv-gists) as managed', () => {
    // MEASURED 2026-09-30: every release ships `concepts` and `ruv-gists` in PUBLIC-RVF-GENERATIONS.json but
    // not in SOURCE.json stores. RuVector Only kept them as "unlisted", and kb/forge-update.mjs's profiled
    // validation (expected families = ruvector + private) then refused every ruvector customer's update with
    // "profiled tree has an unselected store family: concepts".
    fs.writeFileSync(path.join(installed, 'concepts.big.rvf'), Buffer.alloc(30, 1));
    fs.writeFileSync(path.join(installed, 'PUBLIC-RVF-GENERATIONS.json'), JSON.stringify({ stores: {
      ruvector: { release: 'x' }, ruflo: { release: 'x' }, concepts: { release: 'x' } } }));
    const ledger = JSON.parse(fs.readFileSync(path.join(installed, 'RVF-GENERATIONS.json'), 'utf8'));
    ledger.stores.concepts = { release: 'x' };
    fs.writeFileSync(path.join(installed, 'RVF-GENERATIONS.json'), JSON.stringify(ledger));
    fs.writeFileSync(path.join(installed, 'local-notes.big.rvf'), Buffer.alloc(30, 1)); // unlisted anywhere: kept
    const result = applyBrainProfile(installed, PROFILE_RUVECTOR);
    expect(result.removedStores.sort()).toEqual(['concepts', 'ruflo']);
    expect(discoverStoreFamilies(installed)).toEqual(['local-notes', 'ruvector']);
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(installed, 'RVF-GENERATIONS.json'), 'utf8')).stores)).toEqual(['ruvector']);
  });

  it('TEETH: a public-ledger store that is fenced private or opted out of updates is never removed', () => {
    const source = JSON.parse(fs.readFileSync(path.join(installed, 'SOURCE.json'), 'utf8'));
    source.stores.mine = { kbName: 'mine', updateManaged: false };
    fs.writeFileSync(path.join(installed, 'SOURCE.json'), JSON.stringify(source));
    fs.writeFileSync(path.join(installed, 'PRIVATE-STORES.json'), JSON.stringify({ privateStores: ['Fenced'] }));
    for (const name of ['mine', 'fenced']) fs.writeFileSync(path.join(installed, `${name}.big.rvf`), Buffer.alloc(30, 1));
    fs.writeFileSync(path.join(installed, 'PUBLIC-RVF-GENERATIONS.json'), JSON.stringify({ stores: {
      ruvector: {}, ruflo: {}, mine: {}, fenced: {} } }));
    const result = applyBrainProfile(installed, PROFILE_RUVECTOR);
    expect(result.removedStores).toEqual(['ruflo']);
    expect(discoverStoreFamilies(installed)).toEqual(['fenced', 'mine', 'ruvector']);
  });

  it('rejects missing ownership before deletion', () => {
    fs.unlinkSync(path.join(installed, 'SOURCE.json'));
    expect(() => applyBrainProfile(installed, PROFILE_RUVECTOR)).toThrow(/ownership|SOURCE/);
    expect(fs.existsSync(path.join(installed, 'ruflo.rvf'))).toBe(true);
  });

  it('rejects symlink artifacts before any family deletion', () => {
    fs.unlinkSync(path.join(installed, 'ruflo.idmap.json'));
    fs.symlinkSync(path.join(source, 'ruflo.idmap.json'), path.join(installed, 'ruflo.idmap.json'));
    expect(() => applyBrainProfile(installed, PROFILE_RUVECTOR)).toThrow(/symbolic|regular/);
    expect(fs.existsSync(path.join(installed, 'ruflo.rvf'))).toBe(true);
    expect(fs.existsSync(path.join(source, 'ruflo.idmap.json'))).toBe(true);
  });

  it('refuses restoration over a same-name private store without changing any bytes', () => {
    const sourceFile = path.join(installed, 'SOURCE.json');
    const policy = JSON.parse(fs.readFileSync(sourceFile));
    policy.stores.ruflo.updateManaged = false;
    fs.writeFileSync(sourceFile, JSON.stringify(policy));
    fs.writeFileSync(path.join(installed, 'ruflo.rvf'), 'private override');
    expect(() => restoreCompleteProfile(installed, source)).toThrow(/private|ownership/);
    expect(fs.readFileSync(path.join(installed, 'ruflo.rvf'), 'utf8')).toBe('private override');
  });

  it('preserves unlisted generation metadata when restoring managed families', () => {
    const ledgerFile = path.join(installed, 'RVF-GENERATIONS.json');
    const ledger = JSON.parse(fs.readFileSync(ledgerFile));
    ledger.stores.tenant = { private: true };
    fs.writeFileSync(ledgerFile, JSON.stringify(ledger));
    restoreCompleteProfile(installed, source);
    expect(JSON.parse(fs.readFileSync(ledgerFile)).stores.tenant).toEqual({ private: true });
  });
  it('preserves private capability cards through filtering and restoration', () => {
    const cards = path.join(installed, 'capability-cards.md');
    fs.appendFileSync(cards, '\n## tenant\nPrivate capability.\n');
    applyBrainProfile(installed, PROFILE_RUVECTOR);
    expect(fs.readFileSync(cards, 'utf8')).toContain('Private capability.');
    restoreCompleteProfile(installed, source);
    expect(fs.readFileSync(cards, 'utf8')).toContain('Private capability.');
  });

  it('rejects malformed capability cards before deleting any managed artifact', () => {
    fs.writeFileSync(path.join(installed, 'capability-cards.md'), '# no RuVector card');
    expect(() => applyBrainProfile(installed, PROFILE_RUVECTOR)).toThrow();
    expect(fs.existsSync(path.join(installed, 'ruflo.rvf'))).toBe(true);
  });

  it('rejects an unknown restoration collision before overwriting an earlier managed family', () => {
    const policyFile = path.join(installed, 'SOURCE.json');
    const policy = JSON.parse(fs.readFileSync(policyFile));
    delete policy.stores.ruvector;
    fs.writeFileSync(policyFile, JSON.stringify(policy));
    fs.writeFileSync(path.join(installed, 'ruflo.rvf'), 'original managed bytes');
    expect(() => restoreCompleteProfile(installed, source)).toThrow(/ownership/);
    expect(fs.readFileSync(path.join(installed, 'ruflo.rvf'), 'utf8')).toBe('original managed bytes');
  });

  it.each([
    ['SOURCE.json', { stores: { ruflo: { updateManaged: 'false' } } }],
    ['SOURCE.json', { stores: [{ kbName: '../escape' }] }],
    ['SOURCE.json', { stores: [{ kbName: 'ruflo' }, { kbName: 'RUFLO' }] }],
    ['PRIVATE-STORES.json', { privateStores: 'secret' }],
  ])('rejects malformed ownership schema in %s before mutation', (name, data) => {
    fs.writeFileSync(path.join(installed, name), JSON.stringify(data));
    expect(() => applyBrainProfile(installed, PROFILE_RUVECTOR)).toThrow(/ownership/);
    expect(fs.existsSync(path.join(installed, 'ruflo.rvf'))).toBe(true);
  });

  it('reports a partial managed-file I/O failure without deleting private data or claiming ledger completion', () => {
    const privateFile = path.join(installed, 'tenant.rvf');
    fs.writeFileSync(privateFile, 'private bytes');
    const ledgerFile = path.join(installed, 'RVF-GENERATIONS.json');
    const before = fs.readFileSync(ledgerFile, 'utf8');
    const unlink = fs.unlinkSync;
    let calls = 0;
    vi.spyOn(fs, 'unlinkSync').mockImplementation((file) => {
      if (++calls === 2) throw new Error('injected unlink failure');
      return unlink(file);
    });
    expect(() => applyBrainProfile(installed, PROFILE_RUVECTOR)).toThrow('injected unlink failure');
    expect(calls).toBe(2);
    expect(fs.readFileSync(privateFile, 'utf8')).toBe('private bytes');
    expect(fs.readFileSync(ledgerFile, 'utf8')).toBe(before);
  });

  it('refuses a restoration symlink before copying any artifact', () => {
    fs.unlinkSync(path.join(installed, 'ruvector.rvf'));
    const privateFile = path.join(root, 'private-rvf');
    fs.writeFileSync(privateFile, 'private bytes');
    fs.symlinkSync(privateFile, path.join(installed, 'ruvector.rvf'));
    fs.writeFileSync(path.join(installed, 'ruflo.rvf'), 'before');
    expect(() => restoreCompleteProfile(installed, source)).toThrow(/regular/);
    expect(fs.readFileSync(privateFile, 'utf8')).toBe('private bytes');
    expect(fs.readFileSync(path.join(installed, 'ruflo.rvf'), 'utf8')).toBe('before');
  });
  it('defaults safely and reads a durable RuVector choice', () => {
    const settings = path.join(root, 'settings.json');
    expect(readBrainProfile({ env: { RUVNET_SETTINGS_FILE: settings } })).toBe(PROFILE_COMPLETE);
    fs.writeFileSync(settings, JSON.stringify({ settings: { brainProfile: PROFILE_RUVECTOR } }));
    expect(readBrainProfile({ env: { RUVNET_SETTINGS_FILE: settings } })).toBe(PROFILE_RUVECTOR);
  });

  it('physically keeps only the RuVector family and filters shared indexes', () => {
    const before = measureBrainProfile(installed);
    const result = applyBrainProfile(installed, PROFILE_RUVECTOR);

    expect(before.stores).toEqual(['ruflo', 'ruvector']);
    expect(result.stores).toEqual(['ruvector']);
    expect(result.removedStores).toEqual(['ruflo']);
    expect(result.bytesFreed).toBeGreaterThan(200);
    expect(fs.existsSync(path.join(installed, 'forge-mcp-all.mjs'))).toBe(true);
    expect(fs.existsSync(path.join(installed, 'ruflo.big.rvf'))).toBe(false);
    expect(fs.readFileSync(path.join(installed, 'capability-cards.md'), 'utf8')).toContain('## ruvector');
    expect(fs.readFileSync(path.join(installed, 'capability-cards.md'), 'utf8')).not.toContain('## ruflo');
    const ledger = JSON.parse(fs.readFileSync(path.join(installed, 'RVF-GENERATIONS.json'), 'utf8'));
    expect(Object.keys(ledger.stores)).toEqual(['ruvector']);
  });

  it('is idempotent and does not replace the complete-card backup with the filtered copy', () => {
    applyBrainProfile(installed, PROFILE_RUVECTOR);
    const second = applyBrainProfile(installed, PROFILE_RUVECTOR);
    expect(second.removed).toEqual([]);
    expect(fs.readFileSync(path.join(installed, 'capability-cards.complete.md'), 'utf8')).toContain('## ruflo');
  });

  it('restores the complete profile from the signed full-bundle source', () => {
    applyBrainProfile(installed, PROFILE_RUVECTOR);
    const restored = restoreCompleteProfile(installed, source);

    expect(restored.stores).toEqual(['ruflo', 'ruvector']);
    expect(discoverStoreFamilies(installed)).toEqual(['ruflo', 'ruvector']);
    expect(fs.readFileSync(path.join(installed, 'capability-cards.md'), 'utf8')).toContain('## ruflo');
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(installed, 'RVF-GENERATIONS.json'), 'utf8')).stores))
      .toEqual(['ruflo', 'ruvector']);
  });

  it('points doctorSmokeArgs to ruvector after applying the RuVector Only profile (#530)', () => {
    applyBrainProfile(installed, PROFILE_RUVECTOR);
    expect(doctorSmokeArgs(installed)).toEqual([
      'forge-ask-all.mjs', '--dir', installed, '--q', RUVECTOR_SMOKE_QUERY,
      '--repos', 'ruvector', '--k', '3', '--pool', '8', '--bounded',
    ]);
  });

  it('writes INSTALLED-PROFILE.json so validateCoverageDirectory accepts PROFILED ruvector (including with derived stores) and keeps receipt while stores remain absent (#530)', () => {
    const dir = path.join(root, 'coverage-profile');
    const full = path.join(root, 'coverage-full');
    fs.mkdirSync(dir, { recursive: true });
    const version = '9.9.9-test';
    const sourceSnapshot = 'd'.repeat(40);
    const repoStores = ['ruflo', 'ruvector'];
    const allStores = ['concepts', 'ruflo', 'ruvector'];
    fs.writeFileSync(path.join(dir, 'SOURCE.json'), JSON.stringify({
      brainVersion: version,
      stores: { ruflo: { kbName: 'ruflo', sourceCommit: 'a'.repeat(40) }, ruvector: { kbName: 'ruvector', sourceCommit: 'b'.repeat(40) } },
    }));
    const publicLedger = {
      schemaVersion: 2, kind: 'ruvnet-brain-public-generation-ledger',
      brainVersion: version, releaseTag: `v${version}`, sourceSnapshot, stores: {},
    };
    for (const name of allStores) {
      const bytes = Buffer.alloc(128, name === 'ruvector' ? 3 : 5);
      fs.writeFileSync(path.join(dir, `${name}.big.rvf`), bytes);
      publicLedger.stores[name] = {
        file: `${name}.big.rvf`, sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        bytes: bytes.length, sourceCommit: name === 'ruvector' ? 'b'.repeat(40) : name === 'ruflo' ? 'a'.repeat(40) : null,
        model: 'fixture-model', dimensions: 384, builtUtc: '2026-10-01T00:00:00.000Z',
      };
    }
    const pubBytes = Buffer.from(`${JSON.stringify(publicLedger)}\n`);
    fs.writeFileSync(path.join(dir, 'PUBLIC-RVF-GENERATIONS.json'), pubBytes);
    fs.writeFileSync(path.join(dir, 'RVF-GENERATIONS.json'), `${JSON.stringify({ ...publicLedger, kind: 'ruvnet-brain-runtime-generation-ledger' })}\n`);
    fs.writeFileSync(path.join(dir, 'PRIVATE-STORES.json'), JSON.stringify({ privateStores: [] }));
    fs.writeFileSync(path.join(dir, 'capability-cards.md'), '## ruflo\nOrchestration.\n## ruvector\nVector search.\n');
    const conceptsPassages = `${JSON.stringify({ path: 'CARD.md', text: 'concepts' })}\n`;
    fs.writeFileSync(path.join(dir, 'concepts.passages.jsonl'), conceptsPassages);
    fs.writeFileSync(path.join(dir, 'concepts.receipt.json'), JSON.stringify({
      schemaVersion: 1,
      kind: 'ruvnet-brain-derived-store-receipt',
      store: 'concepts',
      inputs: [{ path: 'capability-cards.md', sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'capability-cards.md'))).digest('hex') }],
      passagesSha256: crypto.createHash('sha256').update(conceptsPassages).digest('hex'),
    }));
    fs.writeFileSync(path.join(dir, 'public-store-classes.json'), JSON.stringify({
      schemaVersion: 1,
      derived: [{ store: 'concepts', receipt: 'concepts.receipt.json' }],
    }));
    const rows = repoStores.map((name) => ({
      key: `repo:${name}`, kind: 'repository', name, url: `https://github.com/ruvnet/${name}`,
      status: 'CURRENT', disposition: 'eligible', upstream: {}, artifact: { store: name }, reasons: [],
    }));
    const enumerationReceipt = {
      schemaVersion: 1, terminal: true, duplicateKeys: 0,
      repositories: { expected: rows.length, pages: [] }, gists: { expected: 0, pages: [] },
    };
    const generatorSourceSha = 'a'.repeat(64);
    const snapshotRoot = 'b'.repeat(64);
    const sourceObservationSha256 = 'c'.repeat(64);
    const policy = { policyDispositionDigests: [], exemptionDigests: [] };
    const corpus = {
      schemaVersion: 1, kind: 'ruvnet-brain-corpus-coverage', generatorSourceSha, snapshotRoot,
      sourceObservationSha256, rows, enumerationReceipt, policy,
      totals: { rows: rows.length, repositories: rows.length, gists: 0, byStatus: { CURRENT: rows.length } },
    };
    corpus.coverageGeneration = coverageGenerationFor({
      generatorSourceSha, snapshotRoot, sourceObservationSha256, rows, enumerationReceipt,
      policyDispositionDigests: [], exemptionDigests: [],
    });
    const corpusBytes = `${JSON.stringify(corpus, null, 2)}\n`;
    fs.writeFileSync(path.join(dir, 'CORPUS-COVERAGE.json'), corpusBytes);
    const publicInventory = validatePublicInventory({ assetsDir: dir, coverage: corpus, ledger: publicLedger });
    const release = {
      ...structuredClone(corpus),
      kind: 'ruvnet-brain-release-coverage',
      releaseIdentity: { version, tag: `v${version}`, sourceSnapshot },
      corpusSeed: { tag: `corpus-sha256-${'e'.repeat(64)}`, archiveSha256: 'e'.repeat(64), archiveBytes: 1, receiptSha256: 'f'.repeat(64) },
      corpusCoverage: { file: 'CORPUS-COVERAGE.json', sha256: crypto.createHash('sha256').update(corpusBytes).digest('hex'), coverageGeneration: corpus.coverageGeneration },
      generationLedger: { file: 'PUBLIC-RVF-GENERATIONS.json', sha256: crypto.createHash('sha256').update(pubBytes).digest('hex'), bytes: pubBytes.length, storeCount: allStores.length },
      publicInventoryPartitionSha256: publicInventory.partitionSha256,
      installedProjectionSchema: 2,
    };
    delete release.coverageGeneration;
    release.releaseCoverageGeneration = releaseCoverageGenerationFor(release);
    fs.writeFileSync(path.join(dir, 'COVERAGE.json'), JSON.stringify(release));
    fs.cpSync(dir, full, { recursive: true });

    expect(validateCoverageDirectory(dir, { expectedVersion: version })).toMatchObject({ valid: true, coverageState: 'COMPLETE' });

    applyBrainProfile(dir, PROFILE_RUVECTOR);
    const receiptPath = path.join(dir, 'INSTALLED-PROFILE.json');
    expect(fs.existsSync(receiptPath)).toBe(true);
    expect(JSON.parse(fs.readFileSync(receiptPath, 'utf8'))).toMatchObject({
      schemaVersion: 1,
      kind: 'ruvnet-brain-installed-profile',
      profile: 'ruvector',
      state: 'PROFILED',
      selectedPublicStores: ['ruvector'],
    });
    expect(validateCoverageDirectory(dir, { expectedVersion: version })).toMatchObject({
      valid: true,
      failures: [],
      coverageState: 'PROFILED',
    });
    expect(validateCoverageDirectory(dir, { expectedVersion: version, requireCompleteProfile: true }).valid).toBe(false);

    // Calling applyBrainProfile('complete') while non-ruvector stores are absent must NOT corrupt PROFILED state.
    applyBrainProfile(dir, PROFILE_COMPLETE);
    expect(fs.existsSync(receiptPath)).toBe(true);
    expect(validateCoverageDirectory(dir, { expectedVersion: version })).toMatchObject({ valid: true, coverageState: 'PROFILED' });

    restoreCompleteProfile(dir, full);
    expect(fs.existsSync(receiptPath)).toBe(false);
    expect(validateCoverageDirectory(dir, { expectedVersion: version, requireCompleteProfile: true })).toMatchObject({
      valid: true,
      failures: [],
      coverageState: 'COMPLETE',
    });

    // When all complete stores ARE present on disk, applyBrainProfile('complete') cleanly drops stale receipt.
    fs.writeFileSync(receiptPath, JSON.stringify({ profile: 'ruvector' }));
    applyBrainProfile(dir, PROFILE_COMPLETE);
    expect(fs.existsSync(receiptPath)).toBe(false);
  });
});
