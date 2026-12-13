import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ownerOf, roleRank, tagMeta, tagStore, unitsOf } from '../../scripts/ontology-tag.mjs';

const unit = (kind, store, name, dir, roles) => ({ id: `${kind}:${store}/${name}`, kind, name, store, dir, roles });
const ontology = {
  schema_version: '1.1',
  entities: [
    unit('crate', 's', 'core', 'crates/core', ['library']),
    unit('crate', 's', 'core-inner', 'crates/core/inner', ['experiment']),
    unit('crate', 's', 'demo', 'examples/demo', ['example']),
    unit('npm', 's', 'rootpkg', '', ['library']),
    unit('crate', 'other', 'x', 'crates/x', ['library']),
    { id: 's', kind: 'repo' },
  ],
  edges: [],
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
    expect(out.entries.c.unit).toBeUndefined();
    expect(out.entries.d.unit).toBeUndefined();
    expect(out.ontology).toEqual({ store: 's', units: 3, tagged: 3, total: 5, ontology_schema: '1.1' });
    expect(m).toEqual(meta());
  });
  it('moves example, experiment, benchmark and test-support behind the rest, keeping each group in order', () => {
    const rs = ['examples/demo/main.rs', 'crates/core/src/lib.rs', 'crates/core/inner/x.rs', 'README.md'].map((p) => ({ path: p }));
    expect(roleRank(rs, ontology, 's').map((r) => r.path)).toEqual(['crates/core/src/lib.rs', 'README.md', 'examples/demo/main.rs', 'crates/core/inner/x.rs']);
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
