// tests/unit/ontology.test.mjs — ADR-111: the public ontology is derived, fenced, deterministic and checkable.
//
// The fixture has a private store, an alias group for that private store, a store whose source is a
// path on a developer machine, an exact npm entry beside a wildcard, and an alias to a store the corpus
// does not have. Each is something the real data has or can have; each test names the rule it pins.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOntology, checkOntology, describe as describeNode, find, neighbors, packageOwner, loadKb } from '../../scripts/ontology.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const source = {
  brainVersion: '9.9.9', releaseTag: 'v9.9.9', builtUtc: '2026-01-01T00:00:00.000Z',
  stores: {
    alpha: { sourceRepo: 'https://github.com/acme/alpha', sourceCommit: 'aaa', contentOrigin: 'inherited', builtUtc: '2026-01-01T00:00:00.000Z' },
    beta: { sourceRepo: 'https://github.com/acme/beta.git', sourceCommit: 'bbb', contentOrigin: 'built-this-generation', builtUtc: '2026-01-02T00:00:00.000Z' },
    gamma: { sourceRepo: 'file:///Users/someone/code/gamma', sourceCommit: 'ccc' },
    'secret-one': { sourceRepo: 'https://github.com/acme/secret-one', sourceCommit: 'sss' },
  },
};
const kb = {
  privateStores: { privateStores: ['secret-one', 'secret-two'] },
  publicStoreClasses: { derived: [{ store: 'beta' }] },
  externalSources: { sources: [{ store: 'gamma', repository: 'acme/gamma' }] },
  packageOwners: { '//': 'comment', '@acme/*': 'alpha', '@acme/special': 'beta', '@secret/*': 'secret-one' },
  repoAliases: { alpha: ['AL', 'al', 'Alpha-X'], 'secret-two': ['hush'], missing: ['ghost'] },
  noCorpusRepos: { dormant: { reason: 'only a README', pushedAt: '2024-01-01', evidence: { method: 'gh api repos/acme/dormant/git/trees/HEAD' } } },
  capability: { alpha: { repo: 'alpha', questions: [{ q: 'Can alpha index vectors?', truth: 'yes' }, { q: 'Does alpha send email?', truth: 'no' }] } },
  l2Topics: { alpha: [{ slug: 'alpha-docs', q: 'Where are alpha docs?' }] },
};
const build = () => buildOntology({ source, kb, sourceSha256: 'deadbeef' });
const clone = (o) => JSON.parse(JSON.stringify(o));
const PRIVATE = kb.privateStores.privateStores;

describe('build: what goes in, what never does', () => {
  const o = build();
  it('reads only public stores and counts what the fence removed', () => {
    expect(o.records.map((r) => r.id)).toEqual(['alpha', 'beta', 'gamma']);
    expect(o.source.stores_read).toBe(4);
    expect(o.source.private_stores_excluded).toBe(1);
  });
  it('never writes a private store name anywhere, including its packages and aliases', () => {
    const text = JSON.stringify(o);
    for (const p of PRIVATE) expect(text.includes(p), `${p} leaked`).toBe(false);
    expect(text.includes('@secret/*')).toBe(false);
    expect(text.includes('hush')).toBe(false);
    expect(o.stats.private_alias_groups_dropped).toBe(1);
  });
  it('never writes a path from a developer machine; that store keeps the public repo from external-sources', () => {
    const text = JSON.stringify(o);
    expect(text).not.toMatch(/file:\/\//);
    expect(text).not.toMatch(/\/Users\//);
    const g = o.records.find((r) => r.id === 'gamma');
    expect(g.source_repo).toBe('acme/gamma');
  });
  it('a store with no usable source says so instead of inventing one', () => {
    const k2 = { ...kb, externalSources: { sources: [] } };
    const g = buildOntology({ source, kb: k2 }).records.find((r) => r.id === 'gamma');
    expect(g.source_repo).toBeNull();
    expect(g.source_origin).toBe('local-checkout');
  });
  it('an alias to a store the corpus lacks is reported, not turned into an edge', () => {
    expect(o.skipped.aliases).toEqual([{ target: 'missing', aliases: 1, reason: 'target is not a store in this corpus' }]);
    expect(o.entities.some((e) => e.id === 'alias:ghost')).toBe(false);
  });
  it('aliases that differ only by case are one alias with its variants', () => {
    const a = o.entities.find((e) => e.id === 'alias:al');
    expect(a.variants).toEqual(['AL', 'al']);
    expect(o.records.find((r) => r.id === 'alpha').aliases).toEqual(['al', 'alpha-x']);
  });
  it('classes, capabilities, topics and no-corpus repos carry through', () => {
    expect(o.records.find((r) => r.id === 'beta').store_class).toBe('derived');
    const a = o.records.find((r) => r.id === 'alpha');
    expect(a.capabilities).toEqual([{ question: 'Can alpha index vectors?', truth: 'yes' }, { question: 'Does alpha send email?', truth: 'no' }]);
    expect(a.topics).toEqual([{ slug: 'alpha-docs', question: 'Where are alpha docs?' }]);
    expect(o.entities.find((e) => e.id === 'repo:acme/dormant').no_corpus.reason).toBe('only a README');
  });
  it('is deterministic: the same inputs give the same bytes', () => {
    expect(JSON.stringify(build())).toBe(JSON.stringify(build()));
  });
  it('refuses to build without the private-store fence', () => {
    expect(() => buildOntology({ source, kb: { ...kb, privateStores: null } })).toThrow(/fence/);
  });
});

describe('check: valid input passes and every kind of damage is caught', () => {
  const good = build();
  it('the fixture build is valid', () => { expect(checkOntology(good, { privateStores: PRIVATE })).toEqual([]); });

  const damage = {
    'an edge to nothing': (o) => { o.edges[0].to = 'repo:nobody/nothing'; },
    'a duplicate edge': (o) => { o.edges.push({ ...o.edges[0] }); o.stats.edges++; },
    'a wrong confidence label': (o) => { o.edges[0].confidence_label = 'low'; },
    'an edge with no provenance': (o) => { o.edges[0].evidence = []; },
    'a record package with no edge': (o) => { o.records[0].packages.push('@acme/ghost'); },
    'an alias list that disagrees with edges': (o) => { o.records[0].aliases.push('invented'); },
    'a private store injected': (o) => { o.records.push({ ...o.records[0], id: 'secret-one' }); o.stats.stores++; },
    'a private name hidden in a note': (o) => { o.edges[0].evidence = ['copied from secret-two']; },
    'a local file path': (o) => { o.records[0].source_repo = 'file:///Users/x/y'; },
    'an entity in no edge': (o) => { o.entities.push({ id: 'owner:lonely', kind: 'owner', name: 'lonely' }); o.stats.entities++; },
    'a bad edge type': (o) => { o.edges[0].type = 'bogus'; },
    'stats that do not match': (o) => { o.stats.stores = 99; },
    'an unknown schema version': (o) => { o.schema_version = '0.1'; },
  };
  for (const [name, mutate] of Object.entries(damage)) {
    it(`catches ${name}`, () => {
      const o = clone(good);
      mutate(o);
      expect(checkOntology(o, { privateStores: PRIVATE }).length, `${name} went unnoticed`).toBeGreaterThan(0);
    });
  }
});

describe('query: what an agent asks', () => {
  const o = build();
  it('an exact npm entry beats the scope wildcard', () => {
    expect(packageOwner(o, '@acme/special')).toEqual({ store: 'beta', via: '@acme/special' });
    expect(packageOwner(o, '@acme/other')).toEqual({ store: 'alpha', via: '@acme/*' });
    expect(packageOwner(o, '@nobody/x')).toBeNull();
  });
  it('find ranks an alias and a store id above a text mention', () => {
    expect(find(o, 'AL')[0]).toEqual({ id: 'alpha', why: 'alias al' });
    expect(find(o, 'alpha')[0].why).toBe('store id');
    expect(find(o, 'index vectors')[0].id).toBe('alpha');
    expect(find(o, '')).toEqual([]);
  });
  it('neighbors and describe follow the edges', () => {
    expect(neighbors(o, 'alpha')).toEqual(['alias:al', 'alias:alpha-x', 'package:@acme/*', 'repo:acme/alpha']);
    expect(describeNode(o, 'owner:acme').edges.length).toBeGreaterThan(0);
    expect(describeNode(o, 'nope')).toBeNull();
  });
});

describe('the committed snapshot', () => {
  const file = path.join(ROOT, 'ontology', 'ontology.public.json');
  const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  const realKb = loadKb(path.join(ROOT, 'kb'));
  it('passes the checker against the real private-store fence', () => {
    expect(checkOntology(snap, { privateStores: realKb.privateStores.privateStores })).toEqual([]);
  });
  it('is not empty, and says which corpus release it was read from', () => {
    expect(snap.stats.stores).toBeGreaterThan(100);
    expect(snap.source.release_tag).toMatch(/^v\d+\.\d+\.\d+/);
    expect(snap.source.source_sha256).toMatch(/^[0-9a-f]{64}$/);
  });
  it('every package owner named in kb/package-owners.json is a store in the snapshot', () => {
    for (const [pkg, store] of Object.entries(realKb.packageOwners)) {
      if (pkg === '//') continue;
      expect(snap.records.some((r) => r.id === store && r.packages.includes(pkg)), `${pkg} -> ${store}`).toBe(true);
    }
  });
});
