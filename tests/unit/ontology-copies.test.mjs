// tests/unit/ontology-copies.test.mjs — ADR-111: the same crate or package held by several stores, and a
// package.json with no name of its own. Small manifests with the shapes the real corpus has.
import { describe, it, expect } from 'vitest';
import { buildCodeLayer, checkCodeLayer } from '../../scripts/ontology-layer.mjs';
import { findCopies } from '../../scripts/ontology-copies.mjs';

const stores = ['qudag', 'daa', 'synaptic', 'app', 'zeta', 'solo'];
const cargo = (store, dir, body) => ({ store, path: `${dir}/Cargo.toml`, kind: 'cargo', text: body, chunks: 1 });
const pkg = (name, extra = '', version = '0.3.0') => `[package]\nname = "${name}"\nversion = "${version}"\n${extra}`;
const npm = (store, dir, name, extra = '') => ({ store, path: dir === '.' ? 'package.json' : `${dir}/package.json`, kind: 'npm', text: `npm package: ${name}\nVersion: \nPath: package.json\nDescription: \n${extra}`, chunks: 1 });

const manifests = [
  cargo('qudag', 'core/crypto', `${pkg('qudag-crypto', 'description = "crypto"\n')}\n[dependencies]\nsha2 = "1"\n`),
  cargo('daa', 'qudag/core/crypto', `${pkg('qudag-crypto', 'description = "crypto"\n')}\n[dependencies]\nsha2 = "1"\n`),
  cargo('synaptic', 'src/crypto', `${pkg('qudag-crypto', 'description = "crypto"\n')}\n[dependencies]\nsha2 = "1"\nrand = "0.8"\n`),
  cargo('app', 'app', `${pkg('app-bin')}\n[[bin]]\nname = "app"\n\n[dependencies]\nqudag-crypto = "0.3"\nthing = "1"\n`),
  cargo('zeta', 'thing', `${pkg('thing', 'description = "one"\n')}`),
  cargo('daa', 'thing', `${pkg('thing', 'description = "two"\n', '9.9.9')}`),
  cargo('solo', 'only', pkg('only-one')),
  cargo('solo', 'other', pkg('thing', 'description = "three"\n', '1.0.0')),
  npm('qudag', '.', 'package.json', 'Dependencies: left-pad\n'),
  npm('daa', '.', 'package.json', 'Dependencies: left-pad\n'),
  npm('solo', 'web', 'package.json'),
];
const build = (m = manifests) => buildCodeLayer({ manifests: m, files: {}, entries: {}, stores, minTopicUnits: 99, minExternalUnits: 99 });
const asOntology = (c) => ({ records: stores.map((id) => ({ id, ...c.storeFields[id] })), entities: c.entities, edges: c.edges, stats: c.stats });
const sameAs = (c) => c.edges.filter((e) => e.type === 'same_as');

describe('the same crate in several stores', () => {
  const c = build();
  it('copies point at one canonical copy, chosen by a written rule', () => {
    const e = sameAs(c).filter((x) => x.to.startsWith('crate:qudag/qudag-crypto'));
    expect(e.map((x) => x.from).sort()).toEqual(['crate:daa/qudag-crypto@qudag/core/crypto', 'crate:synaptic/qudag-crypto@src/crypto'].map((x) => x.replace(/@.*/, '')).sort());
    expect(e[0].evidence[0]).toMatch(/named as a prefix of qudag-crypto/);
  });
  it('how alike the copies are sets the confidence: same manifest 0.9, same version but other dependencies 0.75, name only 0.5', () => {
    const by = Object.fromEntries(sameAs(c).filter((x) => x.to.includes('qudag-crypto')).map((x) => [x.from.split('/')[0].split(':')[1], [x.match, x.confidence]]));
    expect(by.daa).toEqual(['manifest', 0.9]);
    expect(by.synaptic).toEqual(['version', 0.75]);
    const thing = sameAs(c).filter((x) => x.to.includes('/thing'));
    expect(thing.every((x) => x.match === 'name' && x.confidence === 0.5)).toBe(true);
  });
  it('a dependency on a name held by close copies lands on the canonical copy, below a name match', () => {
    const d = c.edges.find((e) => e.type === 'depends_on' && e.from === 'crate:app/app-bin' && e.to.includes('qudag-crypto'));
    expect([d.resolution, d.confidence, d.to]).toEqual(['copy-canonical', 0.6, 'crate:qudag/qudag-crypto']);
  });
  it('a dependency on a name held by different projects stays ambiguous and gets no edge', () => {
    expect(c.edges.some((e) => e.type === 'depends_on' && e.from === 'crate:app/app-bin' && e.to.includes('/thing'))).toBe(false);
    expect(c.stats.ambiguous_dependencies).toBe(1);
  });
  it('a name held once, and a name held twice by one store, are not copies', () => {
    expect(findCopies([{ id: 'a', eco: 'crate', store: 's', name: 'x', deps: [] }, { id: 'b', eco: 'crate', store: 's', name: 'x', deps: [] }]).links).toEqual([]);
    expect(sameAs(c).some((x) => x.from.includes('only-one') || x.to.includes('only-one'))).toBe(false);
  });
  it('the counts are on the stats and the whole layer passes its own check', () => {
    expect(c.stats.same_as_edges).toBe(sameAs(c).length);
    expect(checkCodeLayer(asOntology(c))).toEqual([]);
  });
});

describe('Python packages', () => {
  const py = (store, dir, name, body = '') => ({ store, path: `${dir}/pyproject.toml`, kind: 'pyproject', text: `Config ${dir}/pyproject.toml:\n[project]\nname = "${name}"\nversion = "1.0.0"\n${body}`, chunks: 1 });
  it('a copy is matched on the lower-cased name, and a requirements list is never a copy', () => {
    const { links } = findCopies([
      { id: 'pypi:a/Foo', eco: 'pypi', store: 'a', name: 'Foo', version: '1', deps: [] },
      { id: 'pypi:b/foo', eco: 'pypi', store: 'b', name: 'foo', version: '1', deps: [] },
      { id: 'pypi:a/api', eco: 'pypi', store: 'a', name: 'api', flavor: 'requirements', deps: [] },
      { id: 'pypi:b/api', eco: 'pypi', store: 'b', name: 'api', flavor: 'requirements', deps: [] },
    ]);
    expect(links.map((l) => [l.from, l.match])).toEqual([['pypi:b/foo', 'manifest']].map(([f, m]) => [links[0].from, m]));
    expect(links).toHaveLength(1);
  });
});

describe('a package.json with no name', () => {
  const c = build();
  const un = c.entities.filter((e) => e.unnamed);
  it('is named after where it lives, and flagged', () => {
    expect(un.map((e) => e.id).sort()).toEqual(['npm:daa/daa', 'npm:qudag/qudag', 'npm:solo/web']);
    expect(c.stats.unnamed_packages).toBe(3);
  });
  it('is never a copy of another unnamed package, and nothing depends on it by name', () => {
    expect(sameAs(c).some((x) => x.from.startsWith('npm:') || x.to.startsWith('npm:'))).toBe(false);
  });
});

describe('the checker catches damage to the copy edges', () => {
  const damage = (mutate) => { const o = JSON.parse(JSON.stringify(asOntology(build()))); mutate(o); return checkCodeLayer(o); };
  it('a chain of copies', () => { expect(damage((o) => { const e = o.edges.find((x) => x.type === 'same_as'); o.edges.push({ ...e, from: e.to, to: o.edges.find((x) => x.type === 'same_as' && x.to !== e.to).to }); }).join()).toMatch(/canonical copy cannot itself be a copy|points at one/); });
  it('a copy inside the same store', () => { expect(damage((o) => { const e = o.edges.find((x) => x.type === 'same_as'); o.edges.find((x) => x === e).to = 'crate:daa/qudag-crypto'; }).join()).toMatch(/different stores|share a name|both ends/); });
  it('a confidence that does not match the match level', () => { expect(damage((o) => { o.edges.find((x) => x.type === 'same_as').confidence = 0.99; }).join()).toMatch(/match and confidence disagree/); });
  it('a copy-canonical dependency that lands on a copy', () => { expect(damage((o) => { const d = o.edges.find((x) => x.resolution === 'copy-canonical'); d.to = 'crate:daa/qudag-crypto'; }).join()).toMatch(/copy-canonical must land on the canonical copy|disagree|both ends/); });
  it('a count that does not match the edges', () => { expect(damage((o) => { o.stats.same_as_edges += 1; }).join()).toMatch(/same_as_edges/); });
});
