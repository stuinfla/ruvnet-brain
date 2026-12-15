import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TAG_FORMAT, checkTags, ownerOf, roleRank, tagMeta, tagStore, unitsOf } from '../../scripts/ontology-tag.mjs';

const unit = (kind, store, name, dir, roles) => ({ id: `${kind}:${store}/${name}`, kind, name, store, dir, roles });
const ontology = {
  schema_version: '1.1',
  source: { brain_version: '9.9.9', release_tag: 'v9.9.9', source_sha256: 'aa' },
  entities: [
    unit('crate', 's', 'core', 'crates/core', ['library']),
    unit('crate', 's', 'core-inner', 'crates/core/inner', ['experiment']),
    unit('crate', 's', 'demo', 'examples/demo', ['example']),
    unit('crate', 'other', 'demo', 'x/demo', ['example']),
    unit('npm', 's', 'rootpkg', '', ['library']),
    unit('crate', 'other', 'x', 'crates/x', ['library']),
    { id: 's', kind: 'repo' },
  ],
  edges: [{ type: 'same_as', from: 'crate:s/demo', to: 'crate:other/demo' }],
};
const meta = () => ({
  model: 'm',
  entries: {
    a: { path: 'crates/core/src/lib.rs', kind: 'source' },
    b: { path: 'crates/core/inner/src/lib.rs', kind: 'source' },
    c: { path: 'crates/core-other/src/lib.rs', kind: 'source' },
    d: { path: 'README.md', kind: 'doc' },
    e: { path: 'examples/demo/main.rs', kind: 'source' },
  },
});

describe('tagging chunks with the ontology', () => {
  it('uses only the units of that store that have a directory, deepest first', () => {
    expect(unitsOf(ontology, 's').map((u) => u.name)).toEqual(['core-inner', 'demo', 'core']);
  });
  it('the deepest unit owns a path, and a name that only shares a prefix owns nothing', () => {
    const us = unitsOf(ontology, 's');
    expect(ownerOf(us, 'crates/core/inner/src/lib.rs').name).toBe('core-inner');
    expect(ownerOf(us, 'crates/core/src/lib.rs').name).toBe('core');
    expect(ownerOf(us, 'crates/core-other/src/lib.rs')).toBeNull();
    expect(ownerOf(us, 'README.md')).toBeNull();
  });
  it('adds unit and roles to chunks inside a unit, leaves the rest and the input unchanged', () => {
    const m = meta();
    const out = tagMeta(m, ontology, 's');
    expect(out.entries.a).toMatchObject({ unit: 'crate:s/core', roles: ['library'], kind: 'source' });
    expect(out.entries.b.unit).toBe('crate:s/core-inner');
    expect(out.entries.e.canonical).toBe('crate:other/demo');
    expect(out.entries.a.canonical).toBeUndefined();
    expect(out.entries.c.unit).toBeUndefined();
    expect(out.entries.d.unit).toBeUndefined();
    expect(out.ontology).toEqual({ tag_format: TAG_FORMAT, store: 's', units: 3, tagged: 3, total: 5, ontology_schema: '1.1', ontology_sha256: null, meta_sha256: null, corpus: { brain_version: '9.9.9', release_tag: 'v9.9.9', source_sha256: 'aa' } });
    expect(m).toEqual(meta());
  });
  it('moves example, experiment, benchmark and test-support behind the rest, keeping each group in order', () => {
    const rs = ['examples/demo/main.rs', 'crates/core/src/lib.rs', 'crates/core/inner/x.rs', 'README.md'].map((p) => ({ path: p }));
    expect(roleRank(rs, ontology, 's').map((r) => r.path)).toEqual(['crates/core/src/lib.rs', 'README.md', 'examples/demo/main.rs', 'crates/core/inner/x.rs']);
  });
  it('says what it was built from, and the hashes are of the real files', () => {
    const corpus = fs.mkdtempSync(path.join(os.tmpdir(), 'tag-corpus-'));
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tag-out-'));
    fs.writeFileSync(path.join(corpus, 's.meta.json'), JSON.stringify(meta()));
    const r = tagStore({ store: 's', ontology, corpusDir: corpus, outDir: out, ontologySha256: 'f'.repeat(64) });
    const t = JSON.parse(fs.readFileSync(r.file, 'utf8')).ontology;
    expect(t.meta_sha256).toBe(createHash('sha256').update(fs.readFileSync(path.join(corpus, 's.meta.json'))).digest('hex'));
    expect(t.ontology_sha256).toBe('f'.repeat(64));
  });
  describe('staleness', () => {
    const fresh = () => tagMeta(meta(), ontology, 's', { ontologySha256: 'abc' });
    it('current tags pass', () => { expect(checkTags(fresh(), ontology, { ontologySha256: 'abc' })).toEqual([]); });
    it('a different ontology file, schema or corpus receipt is reported', () => {
      expect(checkTags(fresh(), ontology, { ontologySha256: 'zzz' }).join()).toMatch(/different ontology file/);
      expect(checkTags(fresh(), { ...ontology, schema_version: '2.0' }).join()).toMatch(/schema 1.1, this ontology is 2.0/);
      expect(checkTags(fresh(), { ...ontology, source: { ...ontology.source, source_sha256: 'bb' } }).join()).toMatch(/different corpus receipt/);
    });
    it('a unit that left the ontology, a changed role, a new unit and a wrong count are reported', () => {
      const gone = { ...ontology, entities: ontology.entities.filter((e) => e.name !== 'demo') };
      expect(checkTags(fresh(), gone).join()).toMatch(/crate:s\/demo is not in the ontology/);
      const reroled = { ...ontology, entities: ontology.entities.map((e) => (e.name === 'core' ? { ...e, roles: ['application'] } : e)) };
      expect(checkTags(fresh(), reroled).join()).toMatch(/roles \["library"\] differ/);
      const grown = { ...ontology, entities: [...ontology.entities, unit('crate', 's', 'late', 'crates/core-other', ['library'])] };
      expect(checkTags(fresh(), grown).join()).toMatch(/now sits inside a unit but carries no tag/);
      const noCopy = { ...ontology, edges: [] };
      expect(checkTags(fresh(), noCopy).join()).toMatch(/canonical copy crate:other\/demo differs/);
      const t = fresh(); t.ontology.tagged = 99;
      expect(checkTags(t, ontology).join()).toMatch(/says 99, 3 chunks carry a tag/);
    });
    it('a file with no ontology block, or an old tag format, is not accepted', () => {
      expect(checkTags({ entries: {} }, ontology)).toEqual(['not a tagged meta: no ontology block']);
      const t = fresh(); t.ontology.tag_format = 0;
      expect(checkTags(t, ontology).join()).toMatch(/tag_format 0/);
    });
  });
  it('writes a copy to --out and refuses to write inside the corpus', () => {
    const corpus = fs.mkdtempSync(path.join(os.tmpdir(), 'tag-corpus-'));
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tag-out-'));
    fs.writeFileSync(path.join(corpus, 's.meta.json'), JSON.stringify(meta()));
    const r = tagStore({ store: 's', ontology, corpusDir: corpus, outDir: out });
    expect(r.tagged).toBe(3);
    expect(JSON.parse(fs.readFileSync(r.file, 'utf8')).entries.a.unit).toBe('crate:s/core');
    expect(() => tagStore({ store: 's', ontology, corpusDir: corpus, outDir: path.join(corpus, 'sub') })).toThrow(/inside the corpus/);
    expect(() => tagStore({ store: 'nope', ontology, corpusDir: corpus, outDir: out })).toThrow(/no nope.meta.json/);
    expect(fs.readdirSync(corpus)).toEqual(['s.meta.json']);
  });
});
