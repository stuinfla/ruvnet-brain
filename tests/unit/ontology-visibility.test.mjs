import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { auditVisibility, namedRepos } from '../../scripts/ontology-visibility.mjs';
import { loadKb, buildOntology, publicStoreNames } from '../../scripts/ontology.mjs';

const ROOT = path.resolve(__dirname, '../..');

describe('ontology visibility fence', () => {
  it('reports every repo that is not public, and any it could not check', () => {
    const vis = { 'a/pub': 'public', 'a/priv': 'private', 'a/int': 'internal' };
    const r = auditVisibility(['a/pub', 'a/priv', 'a/int', 'a/gone'], (n) => { if (!(n in vis)) throw new Error('404'); return vis[n]; });
    expect(r.notPublic).toEqual([{ repo: 'a/int', visibility: 'internal' }, { repo: 'a/priv', visibility: 'private' }]);
    expect(r.unknown).toEqual(['a/gone']);
  });

  it('reads repo names from repo entities and store records, once each', () => {
    const o = { entities: [{ kind: 'repo', name: 'a/x' }, { kind: 'owner', name: 'a' }], records: [{ source_repo: 'a/x' }, { source_repo: 'b/y' }, { source_repo: null }] };
    expect(namedRepos(o).sort()).toEqual(['a/x', 'b/y']);
  });

  it('stores in ontology/excluded-stores.json join the fence', () => {
    const kb = loadKb(path.join(ROOT, 'kb'));
    const extra = JSON.parse(fs.readFileSync(path.join(ROOT, 'ontology', 'excluded-stores.json'), 'utf8')).stores;
    expect(extra.length).toBeGreaterThan(0);
    for (const s of extra) expect(kb.privateStores.privateStores).toContain(s);
    const source = { stores: Object.fromEntries([...extra, 'open-one'].map((n) => [n, { kbName: n }])) };
    expect(publicStoreNames({ source, kb })).toEqual(['open-one']);
  });

  it('an excluded store and its units never reach the ontology', () => {
    const kb = loadKb(path.join(ROOT, 'kb'));
    const [hidden] = JSON.parse(fs.readFileSync(path.join(ROOT, 'ontology', 'excluded-stores.json'), 'utf8')).stores;
    const source = { brain_version: '0', release_tag: 'v0', corpus_built_utc: '2026-01-01T00:00:00Z', stores: Object.fromEntries([hidden, 'open-one'].map((n) => [n, { kbName: n, store_class: 'source', source_repo: `o/${n}`, source_origin: 'github', owner: 'o', source_commit: 'c' }])) };
    const o = buildOntology({ source, kb });
    expect(JSON.stringify(o)).not.toContain(hidden);
    expect(o.records.map((r) => r.id)).toEqual(['open-one']);
  });

  it('the committed ontology names no excluded store', () => {
    const text = fs.readFileSync(path.join(ROOT, 'ontology', 'ontology.public.json'), 'utf8');
    for (const s of JSON.parse(fs.readFileSync(path.join(ROOT, 'ontology', 'excluded-stores.json'), 'utf8')).stores) {
      expect(new RegExp(`(^|[^A-Za-z0-9_-])${s}($|[^A-Za-z0-9_-])`, 'i').test(text)).toBe(false);
    }
  });
});
