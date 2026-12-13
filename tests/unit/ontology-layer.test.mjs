// tests/unit/ontology-layer.test.mjs — ADR-111: the code layer (crates, npm packages, languages, roles, topics,
// shared dependencies). Fixtures are small manifests with the shapes the real corpus has: a path dependency, a
// name held once in the store, a name held once in the corpus, a name held twice (ambiguous), a duplicate name in
// two directories, a cut-short manifest, a crate named like a private store, and a private store's own manifest.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildOntology, checkOntology, find, loadKb, members, unitInfo } from '../../scripts/ontology.mjs';
import { MIN_EXTERNAL_UNITS, MIN_TOPIC_UNITS } from '../../scripts/ontology-layer.mjs';
import { languageOf, scanManifest, scanPackageJson, scanPackageJsonRaw } from '../../scripts/ontology-manifests.mjs';
import { ROLES, classifyCrate, classifyNpm, classifyStore } from '../../scripts/ontology-roles.mjs';

const source = {
  brainVersion: '9.9.9', releaseTag: 'v9.9.9', builtUtc: '2026-01-01T00:00:00.000Z',
  stores: {
    alpha: { sourceRepo: 'https://github.com/acme/alpha', sourceCommit: 'a' },
    beta: { sourceRepo: 'https://github.com/acme/beta', sourceCommit: 'b' },
    gamma: { sourceRepo: 'https://github.com/acme/gamma', sourceCommit: 'c' },
    docsonly: { sourceRepo: 'https://github.com/acme/docsonly', sourceCommit: 'd' },
    'secret-one': { sourceRepo: 'https://github.com/acme/secret-one', sourceCommit: 's' },
  },
};
const kb = { privateStores: { privateStores: ['secret-one', 'secret-two'] } };
const PRIVATE = kb.privateStores.privateStores;

const cargo = (store, dir, body, chunks = 1) => ({ store, path: `${dir}/Cargo.toml`.replace(/^\.\//, ''), kind: 'cargo', text: body, chunks });
const pkgJson = (store, dir, lines) => ({ store, path: `${dir}/package.json`.replace(/^\.\//, ''), kind: 'npm', text: lines.join('\n'), chunks: 1 });
const pkg = (name, extra = '') => `[package]\nname = "${name}"\nversion = "0.3.0"\n${extra}`;

const manifests = [
  cargo('alpha', '.', '[workspace]\nmembers = ["crates/*"]\n'),
  cargo('alpha', 'crates/core', `${pkg('core-lib', 'description = "Core things"\nkeywords = ["vector", "hnsw"]\n')}\n[lib]\n\n[dependencies]\nserde = { version = "1", features = ["derive"] }\n`),
  cargo('alpha', 'crates/app', `${pkg('alpha-app')}\n[[bin]]\nname = "alpha"\n\n[dependencies]\ncore-lib = { path = "../core" }\nclap = "4"\nserde = "1"\n\n[dev-dependencies]\ntempfile = "3"\n`),
  cargo('alpha', 'crates/util', pkg('util')),
  cargo('alpha', 'tools/util', pkg('util')),
  cargo('alpha', 'crates/shared', pkg('shared')),
  cargo('alpha', 'crates/wasm', `${pkg('alpha-wasm')}\n[lib]\ncrate-type = ["cdylib"]\n\n[dependencies]\nwasm-bindgen = "0.2"\n`),
  cargo('alpha', 'crates/macros', `${pkg('alpha-macros')}\n[lib]\nproc-macro = true\n`),
  cargo('alpha', 'benches/speed', pkg('alpha-bench')),
  cargo('alpha', 'examples/hello', pkg('alpha-hello', 'publish = false\n')),
  cargo('beta', 'core', `${pkg('beta-core')}\n[dependencies]\ncore-lib = "0.3"\nshared = "1"\n`),
  cargo('beta', 'big', `${pkg('beta-big')}\n[[bin]]\nname = "big"\n`, 2),
  cargo('gamma', 'shared', pkg('shared', 'description = "A different project that shares the name"\n')),
  cargo('gamma', 'tool', pkg('secret-one')),
  cargo('gamma', 'thing', `${pkg('gamma-thing')}\n[dependencies]\nsecret-two = "1"\nserde = "1"\n`),
  cargo('secret-one', 'hidden', pkg('hidden')),
  pkgJson('alpha', 'cli', ['npm package: alpha-cli', 'Version: 1.0.0', 'Bin: alpha', 'Dependencies: commander, lodash', 'Keywords: vector, cli']),
  pkgJson('beta', 'lib', ['npm package: @acme/lib', 'Version: 1.0.0', 'Description: A library', 'Keywords: vector']),
  pkgJson('beta', 'web', ['npm package: @acme/web', 'Version: 2.0.0', 'Scripts:', '  start: node server.js', '  dev: vite', 'Dependencies: react, @acme/lib', 'DevDependencies: vitest']),
];
const files = { alpha: { rust: 8, typescript: 2, '#docs': 5 }, beta: { typescript: 4 }, gamma: { rust: 3 }, docsonly: { '#docs': 9 }, 'secret-one': { rust: 99 } };
const entries = { alpha: ['crates/app/src/main.rs', 'crates/core/src/lib.rs', 'crates/util/src/lib.rs', 'crates/shared/src/lib.rs'], gamma: ['thing/src/main.rs'] };
const build = (extra = {}) => buildOntology({ source, kb, sourceSha256: 'dead', manifests, files, entries, ...extra });
const clone = (o) => JSON.parse(JSON.stringify(o));
const edge = (o, type, from, to) => o.edges.find((e) => e.type === type && e.from === from && e.to === to);

describe('units: what is a crate, what is a package, and how they link', () => {
  const o = build();
  const ids = o.entities.filter((e) => e.kind === 'crate' || e.kind === 'npm').map((e) => e.id);
  it('every manifest of a public store becomes one unit; a workspace root and a private store do not', () => {
    expect(o.stats.crates).toBe(13); // 14 manifests with a package in public stores, less the crate named like a private store
    expect(o.stats.workspace_roots).toBe(1);
    expect(ids.some((i) => i.includes('hidden'))).toBe(false);
    expect(o.stats.npm_packages).toBe(3);
  });
  it('a name held twice in one store keeps its directory in the id; otherwise the id is plain', () => {
    expect(ids).toContain('crate:alpha/util@crates/util');
    expect(ids).toContain('crate:alpha/util@tools/util');
    expect(ids).toContain('crate:alpha/core-lib');
  });
  it('a path dependency is certain; a name held once in the store is 0.9; held once in the corpus is 0.65', () => {
    const p = edge(o, 'depends_on', 'crate:alpha/alpha-app', 'crate:alpha/core-lib');
    expect([p.resolution, p.confidence, p.confidence_label]).toEqual(['path', 1, 'high']);
    const c = edge(o, 'depends_on', 'crate:beta/beta-core', 'crate:alpha/core-lib');
    expect([c.resolution, c.confidence, c.confidence_label]).toEqual(['cross-store-name', 0.65, 'medium']);
    const n = edge(o, 'depends_on', 'npm:beta/@acme/web', 'npm:beta/@acme/lib');
    expect([n.resolution, n.confidence]).toEqual(['same-store-name', 0.9]);
  });
  it('a name held in two places gets no edge and is counted', () => {
    expect(o.edges.some((e) => e.type === 'depends_on' && e.from === 'crate:beta/beta-core' && e.to.endsWith('/shared'))).toBe(false);
    expect(o.stats.ambiguous_dependencies).toBe(1);
  });
  it('scopes are kept, and what the corpus does not hold stays a name on the unit', () => {
    const app = o.entities.find((e) => e.id === 'crate:alpha/alpha-app');
    expect(app.external_deps).toEqual(['clap', 'serde', 'tempfile']);
    expect(edge(o, 'depends_on', 'crate:alpha/alpha-app', 'crate:alpha/core-lib').scopes).toEqual(['normal']);
  });
  it('store fields come from the edges: units, store-to-store ties', () => {
    const alpha = o.records.find((r) => r.id === 'alpha'); const beta = o.records.find((r) => r.id === 'beta');
    expect(alpha.crates).toContain('crate:alpha/core-lib');
    expect(beta.depends_on_stores).toEqual(['alpha']);
    expect(alpha.depended_on_by_stores).toEqual(['beta']);
    expect(beta.npm_packages).toEqual(['npm:beta/@acme/lib', 'npm:beta/@acme/web']);
  });
  it('a manifest cut short is marked and its roles are capped', () => {
    const big = o.entities.find((e) => e.id === 'crate:beta/beta-big');
    expect(big.manifest_truncated).toBe(true);
    expect(edge(o, 'classified_as', big.id, 'role:application').confidence).toBeLessThanOrEqual(0.5);
    expect(o.stats.truncated_manifests).toBe(1);
  });
  it('is deterministic and passes its own checker', () => {
    expect(JSON.stringify(build())).toBe(JSON.stringify(build()));
    expect(checkOntology(o, { privateStores: PRIVATE })).toEqual([]);
  });
});

describe('private names: dropped and counted, never written', () => {
  const o = build();
  it('a crate named like a private store, and a dependency on one, are dropped', () => {
    expect(o.stats.private_name_units_dropped).toBe(1);
    expect(o.stats.private_name_dependencies_dropped).toBe(1);
    expect(JSON.stringify(o)).not.toMatch(/secret-(one|two)/);
  });
  it('a private keyword never becomes a topic', () => {
    const m2 = [...manifests]; for (let i = 0; i < MIN_TOPIC_UNITS; i++) m2.push(cargo('gamma', `k${i}`, pkg(`k-${i}`, 'keywords = ["secret-two", "vector"]\n')));
    const o2 = buildOntology({ source, kb, manifests: m2, files, entries });
    expect(JSON.stringify(o2)).not.toMatch(/secret-two/);
    expect(o2.stats.private_name_units_dropped).toBeGreaterThan(1);
  });
});

describe('languages, topics and shared dependencies', () => {
  const o = build();
  it('languages are indexed-file counts per store, with a share, and docs are counted apart', () => {
    const a = o.records.find((r) => r.id === 'alpha');
    expect(a.languages).toEqual([{ language: 'rust', files: 8, share: 0.8 }, { language: 'typescript', files: 2, share: 0.2 }]);
    expect([a.primary_language, a.code_files, a.doc_files]).toEqual(['rust', 10, 5]);
    expect(edge(o, 'written_in', 'alpha', 'language:rust')).toMatchObject({ files: 8, share: 0.8 });
    expect(o.records.find((r) => r.id === 'docsonly')).toMatchObject({ languages: [], primary_language: null, code_files: 0, doc_files: 9 });
  });
  it('a keyword becomes a topic only when enough units carry it', () => {
    expect(o.entities.some((e) => e.id === 'topic:vector')).toBe(false);
    const m2 = [...manifests]; for (let i = 0; i < MIN_TOPIC_UNITS; i++) m2.push(cargo('gamma', `k${i}`, pkg(`k-${i}`, 'keywords = ["Vector Search"]\n')));
    const o2 = buildOntology({ source, kb, manifests: m2, files, entries });
    expect(o2.entities.some((e) => e.id === 'topic:vector-search')).toBe(true);
    expect(o2.edges.filter((e) => e.type === 'tagged' && e.to === 'topic:vector-search')).toHaveLength(MIN_TOPIC_UNITS);
    expect(checkOntology(o2, { privateStores: PRIVATE })).toEqual([]);
  });
  it('a dependency becomes a node only when enough units use it, and keeps its scopes', () => {
    expect(o.entities.some((e) => e.kind === 'external')).toBe(false);
    const m2 = [...manifests]; for (let i = 0; i < MIN_EXTERNAL_UNITS; i++) m2.push(cargo('gamma', `u${i}`, `${pkg(`u-${i}`)}\n[dependencies]\nrand = "0.8"\n[dev-dependencies]\nrand = "0.8"\n`));
    const o2 = buildOntology({ source, kb, manifests: m2, files, entries });
    expect(o2.entities.find((e) => e.id === 'external:crates/rand')).toMatchObject({ ecosystem: 'crates.io' });
    expect(edge(o2, 'uses', 'crate:gamma/u-0', 'external:crates/rand').scopes).toEqual(['normal', 'dev']);
    expect(checkOntology(o2, { privateStores: PRIVATE })).toEqual([]);
  });
});

describe('roles: what kind of thing is it', () => {
  const o = build();
  const roles = (id) => o.entities.find((e) => e.id === id).roles;
  it('crates', () => {
    expect(roles('crate:alpha/alpha-app')).toEqual(['cli']);
    expect(roles('crate:alpha/alpha-wasm')).toEqual(['binding-wasm']);
    expect(roles('crate:alpha/alpha-macros')).toEqual(['proc-macro']);
    expect(roles('crate:alpha/alpha-bench')).toEqual(['benchmark']);
    expect(roles('crate:alpha/alpha-hello')).toEqual(['example']);
    expect(roles('crate:alpha/core-lib')).toEqual(['library']);
    expect(roles('crate:gamma/gamma-thing')).toEqual(['application']); // src/main.rs is indexed
  });
  it('npm packages', () => {
    expect(roles('npm:alpha/alpha-cli')).toEqual(['cli']);
    expect(roles('npm:beta/@acme/web')).toEqual(['application']);
    expect(roles('npm:beta/@acme/lib')).toEqual(['library']);
  });
  it('a crate with both a library and a binary is both, and says why', () => {
    const c = classifyCrate({ name: 'both', dir: 'x', deps: new Set(), lib: { source: 'section', crateTypes: [] }, bins: ['b'] });
    expect(c.map((r) => r.role).sort()).toEqual(['application', 'library']);
    expect(c.every((r) => r.rule && r.evidence && r.confidence > 0)).toBe(true);
  });
  it('a wasm or C-ABI dependency alone does not make a binding (a library that also builds for wasm stays a library)', () => {
    const role = (c) => classifyCrate({ dir: 'x', lib: { source: 'section', crateTypes: [] }, bins: [], ...c }).map((r) => r.role);
    const wasmDep = new Set(['wasm-bindgen']);
    expect(role({ name: 'core-algo', deps: wasmDep })).toEqual(['library']);
    expect(role({ name: 'core-algo', deps: wasmDep, lib: { source: 'section', crateTypes: ['cdylib'] } })).toEqual(['binding-wasm']);
    expect(role({ name: 'core-algo-wasm', deps: wasmDep })).toEqual(['binding-wasm']);
    expect(role({ name: 'core-algo', deps: new Set(['napi']) })).toEqual(['library']);
    expect(role({ name: 'core-algo', deps: new Set(['napi']), lib: { source: 'section', crateTypes: ['cdylib'] } })).toEqual(['binding-node']);
    expect(role({ name: 'core-algo', deps: new Set(['pyo3']) })).toEqual(['library']);
    expect(role({ name: 'core-algo-py', deps: new Set(['pyo3']) })).toEqual(['binding-python']);
    expect(role({ name: 'router-core', deps: new Set(), lib: { source: 'section', crateTypes: ['lib', 'staticlib'] } })).toEqual(['library']);
    expect(role({ name: 'sdk', deps: new Set(), lib: { source: 'section', crateTypes: ['staticlib'] } })).toEqual(['binding-ffi']);
    expect(role({ name: 'sdk-ffi', deps: new Set(), lib: { source: 'section', crateTypes: ['lib', 'cdylib'] } })).toEqual(['binding-ffi']);
  });
  it('a store is a monorepo at ten packages, content when it is documents, and every role is in the taxonomy', () => {
    const many = Array.from({ length: 10 }, () => ({ roles: new Set(['library']), description: 'x', keywords: [] }));
    expect(classifyStore({ name: 's', packages: many, files: {}, internalDeps: 0 }).map((r) => r.role)).toContain('monorepo');
    expect(o.records.find((r) => r.id === 'docsonly').roles).toEqual(['content']);
    for (const e of o.edges.filter((x) => x.type === 'classified_as')) expect(ROLES[e.to.slice(5)], e.to).toBeTruthy();
  });
  it('a framework needs the word and the evidence, not the word alone', () => {
    const lib = (d) => ({ roles: new Set(['library']), description: d, keywords: [] });
    const word = classifyStore({ name: 's', packages: Array.from({ length: 10 }, () => lib('an agent framework')), files: {}, internalDeps: 6 });
    expect(word.map((r) => r.role)).toContain('framework');
    expect(classifyStore({ name: 's', packages: [lib('a framework')], files: {}, internalDeps: 0 }).map((r) => r.role)).not.toContain('framework');
  });
  it('a marked experiment is flagged by its own words', () => {
    expect(classifyNpm({ name: 'x-poc', dir: 'x', bins: [], scripts: {}, deps: new Set(), devDeps: new Set(), description: 'a prototype' }).map((r) => r.role)).toContain('experiment');
  });
});

describe('check: damage to the code layer is caught', () => {
  const good = build();
  const damage = {
    'an unknown scope': (o) => { o.edges.find((e) => e.type === 'depends_on').scopes = ['sideways']; },
    'a resolution that does not match its confidence': (o) => { o.edges.find((e) => e.type === 'depends_on').confidence = 0.5; },
    'a crate depending on an npm package': (o) => { o.edges.find((e) => e.type === 'depends_on').to = 'npm:beta/@acme/lib'; },
    'a unit in the wrong store': (o) => { o.edges.find((e) => e.type === 'part_of').to = 'gamma'; },
    'a role outside the taxonomy': (o) => { const e = o.edges.find((x) => x.type === 'classified_as'); o.entities.push({ id: 'role:wizard', kind: 'role', name: 'wizard', about: 'x', parent: null }); e.to = 'role:wizard'; },
    'a store-only role on a crate': (o) => { o.edges.find((x) => x.type === 'classified_as' && x.from.startsWith('crate:')).to = 'role:content'; },
    'a role with no rule': (o) => { delete o.edges.find((x) => x.type === 'classified_as').rule; },
    'a language count that disagrees': (o) => { o.records.find((r) => r.id === 'alpha').languages[0].files = 1; },
    'a share above one': (o) => { o.edges.find((x) => x.type === 'written_in').share = 1.5; },
    'a primary language that disagrees': (o) => { o.records.find((r) => r.id === 'alpha').primary_language = 'go'; },
    'a unit whose roles disagree with its edges': (o) => { o.entities.find((e) => e.id === 'crate:alpha/core-lib').roles = ['cli']; },
    'a store whose units disagree with its edges': (o) => { o.records.find((r) => r.id === 'alpha').crates.pop(); },
    'a store-to-store tie with no edge': (o) => { o.records.find((r) => r.id === 'gamma').depends_on_stores = ['alpha']; },
    'an is_a that contradicts the taxonomy': (o) => { o.edges.find((x) => x.type === 'is_a').to = 'role:benchmark'; },
    'a unit count that does not match stats': (o) => { o.stats.crates++; },
    'a unit with no part_of edge': (o) => { o.edges.splice(o.edges.findIndex((x) => x.type === 'part_of'), 1); o.stats.edges--; },
  };
  for (const [name, mutate] of Object.entries(damage)) {
    it(`catches ${name}`, () => {
      const o = clone(good); mutate(o);
      expect(checkOntology(o, { privateStores: PRIVATE }).length, `${name} went unnoticed`).toBeGreaterThan(0);
    });
  }
});

describe('query: crates, packages, roles, languages', () => {
  const o = build();
  it('unitInfo shows what a crate needs and what needs it', () => {
    const [c] = unitInfo(o, 'core-lib', 'crate');
    expect(c.depended_on_by.map((d) => d.unit).sort()).toEqual(['crate:alpha/alpha-app', 'crate:beta/beta-core']);
    expect(c.roles).toEqual(['library']);
    expect(unitInfo(o, 'nope')).toBeNull();
  });
  it('members lists what has a role or a language', () => {
    const [r] = members(o, 'cli');
    expect(r.crates).toEqual(['crate:alpha/alpha-app']); expect(r.npm_packages).toEqual(['npm:alpha/alpha-cli']);
    const [l] = members(o, 'rust');
    expect(l.stores).toEqual(['alpha', 'gamma']);
    expect(members(o, 'library')[0].kinds_of_it).toEqual(expect.arrayContaining(['role:binding', 'role:proc-macro']));
  });
  it('find reaches crates, packages, owners and roles by name', () => {
    expect(find(o, 'core-lib')[0]).toEqual({ id: 'crate:alpha/core-lib', why: 'crate in alpha' });
    expect(find(o, '@acme/web')[0].why).toBe('npm package in beta');
    expect(find(o, 'binding-wasm')[0]).toEqual({ id: 'role:binding-wasm', why: 'role' });
  });
});

describe('scanners', () => {
  it('reads inline tables, multi-line arrays, dependency tables, renames, workspace flags and target tables', () => {
    const c = scanManifest(`[package]\nname = "x"\nversion = "1.0.0"\nkeywords = [\n  "a", # one\n  "b",\n]\n[dependencies]\nfoo = { version = "1", optional = true }\nbar.workspace = true\nbaz = { package = "real-baz", path = "../baz" }\n[dependencies.table]\nversion = "2"\npath = "../t"\n[target.'cfg(unix)'.dependencies]\nlibc = "0.2"\n[build-dependencies]\ncc = "1"\n[dev-dependencies]\nproptest = "1"\n[[bin]]\nname = "tool"\n[lib]\nproc-macro = true\ncrate-type = ["cdylib"]\n`);
    expect(c.package).toMatchObject({ name: 'x', version: '1.0.0', keywords: ['a', 'b'] });
    const d = Object.fromEntries(c.deps.map((x) => [x.name, x]));
    expect(d.foo).toMatchObject({ kind: 'normal', optional: true });
    expect(d.bar.workspace).toBe(true);
    expect(d.baz).toMatchObject({ real: 'real-baz', path: '../baz' });
    expect(d.table).toMatchObject({ path: '../t' });
    expect(d.libc).toMatchObject({ target: true });
    expect(d.cc.kind).toBe('build'); expect(d.proptest.kind).toBe('dev');
    expect(c.bins).toEqual([{ name: 'tool' }]);
    expect(c.lib).toEqual({ procMacro: true, crateTypes: ['cdylib'] });
  });
  it('a workspace root has no package; text with a `#` in a string is not a comment', () => {
    expect(scanManifest('[workspace]\nmembers = ["a", "b"]\n')).toMatchObject({ package: null, workspace: { members: ['a', 'b'] } });
    expect(scanManifest('[package]\nname = "a#b"\nversion = "1"\n').package.name).toBe('a#b');
  });
  it('reads the corpus package summary and a real package.json the same way', () => {
    const a = scanPackageJson('npm package: p\nVersion: 1\nBin: p, q\nScripts:\n  start: node x\nDependencies: a, b\nDevDependencies: c\nKeywords: k1, k2');
    const b = scanPackageJsonRaw(JSON.stringify({ name: 'p', version: '1', bin: { p: 'x', q: 'y' }, scripts: { start: 'node x' }, dependencies: { a: '1', b: '1' }, devDependencies: { c: '1' }, keywords: ['k1', 'k2'] }));
    expect(a).toEqual(b);
    expect(scanPackageJson('not a package')).toBeNull();
    expect(scanPackageJsonRaw('{bad')).toBeNull();
  });
  it('languageOf counts source by extension, documents apart, and ignores vendored and build folders', () => {
    expect(languageOf('src/a.rs')).toBe('rust'); expect(languageOf('a/b.tsx')).toBe('typescript'); expect(languageOf('README.md')).toBe('#docs');
    expect(languageOf('node_modules/x/y.js')).toBeNull(); expect(languageOf('a/target/b.rs')).toBeNull(); expect(languageOf('data.json')).toBeNull();
  });
});

describe('the committed snapshot carries the code layer', () => {
  const snap = JSON.parse(readFileSync(new URL('../../ontology/ontology.public.json', import.meta.url), 'utf8'));
  const real = loadKb(new URL('../../kb', import.meta.url).pathname);
  it('has crates, npm packages, languages and roles, and passes the checker', () => {
    expect(snap.stats.crates).toBeGreaterThan(1000); expect(snap.stats.npm_packages).toBeGreaterThan(400);
    expect(snap.stats.languages).toBeGreaterThan(5); expect(snap.stats.roles).toBeGreaterThan(8);
    expect(checkOntology(snap, { privateStores: real.privateStores.privateStores })).toEqual([]);
  });
  it('every role in it is a real role, and every private store is absent', () => {
    for (const e of snap.entities.filter((x) => x.kind === 'role')) expect(ROLES[e.name]).toBeTruthy();
    for (const p of real.privateStores.privateStores) expect(JSON.stringify(snap).toLowerCase().includes(p.toLowerCase()), p).toBe(false);
  });
});
