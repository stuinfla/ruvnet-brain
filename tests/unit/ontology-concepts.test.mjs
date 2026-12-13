// tests/unit/ontology-concepts.test.mjs — ADR-111 decision 12: domain, usage, complexity and completeness as
// first-class nodes. The rules are checked one at a time, then through a built ontology, and each check the
// validator makes is proven to bite by damaging a good snapshot.
import { describe, it, expect } from 'vitest';
import { buildOntology, checkOntology, members } from '../../scripts/ontology.mjs';
import { COMPLEXITY, DOMAINS, classifyDomain, classifyUsage, inventory, rateComplexity, rateCompleteness } from '../../scripts/ontology-concepts.mjs';
import { scanManifest } from '../../scripts/ontology-manifests.mjs';

describe('domain: where a package applies', () => {
  it('a keyword beats a name beats a description beats a dependency, and a second kind of hit adds a little', () => {
    const kw = classifyDomain({ name: 'x', keywords: ['hnsw'] });
    expect(kw[0]).toMatchObject({ domain: 'vector-search', confidence: 0.8, rule: 'keyword' });
    expect(classifyDomain({ name: 'vector-thing' })[0]).toMatchObject({ confidence: 0.75, rule: 'name' });
    expect(classifyDomain({ name: 'x', description: 'a vector index' })[0]).toMatchObject({ confidence: 0.65, rule: 'description' });
    expect(classifyDomain({ name: 'x', deps: ['hnsw_rs'] })[0]).toMatchObject({ confidence: 0.6, rule: 'dependency' });
    expect(classifyDomain({ name: 'x', keywords: ['hnsw'], deps: ['hnsw_rs'] })[0].confidence).toBe(0.85);
  });
  it('never passes 0.9, never names more than three, and says nothing when nothing matches', () => {
    const many = classifyDomain({ name: 'x', keywords: ['vector', 'hnsw', 'embedding', 'rag', 'quantization', 'diskann'], description: 'agents, crypto, quantum, wasm, sqlite' });
    expect(Math.max(...many.map((d) => d.confidence))).toBe(0.9);
    expect(many.length).toBe(3);
    expect(classifyDomain({ name: 'plain-thing', description: 'does stuff' })).toEqual([]);
  });
  it('matches whole words, so a word inside another does not count', () => {
    expect(classifyDomain({ name: 'x', description: 'a drag and drop widget' })).toEqual([]); // "rag" in "drag"
    expect(classifyDomain({ name: 'x', description: 'a RAG pipeline' })[0].domain).toBe('vector-search');
  });
  it('a store with no crates is read from its own name only, at 0.6', () => {
    expect(classifyDomain({ name: 'quantum-notes', storeName: true })[0]).toMatchObject({ domain: 'quantum', confidence: 0.6, rule: 'store-name' });
    expect(classifyDomain({ name: 'notes', description: 'quantum', storeName: true })).toEqual([]);
  });
  it('every domain has words and a plain sentence', () => {
    for (const [id, d] of Object.entries(DOMAINS)) { expect(d.about.length, id).toBeGreaterThan(20); expect(d.terms.length, id).toBeGreaterThan(0); }
  });
});

describe('usage: what it is used as', () => {
  const u = (roles, deps = [], extra = {}) => classifyUsage({ name: 'n', description: '', roles: new Set(roles), deps: new Set(deps), dependents: 0, ...extra }).map((x) => x.usage);
  it('reads the role first', () => {
    expect(u(['library'])).toEqual(['embedded-in-code']);
    expect(u(['cli', 'application'])).toContain('command-line');
    expect(u(['example'])).toEqual(['learning-material']);
    expect(u(['benchmark'])).toEqual(['measurement']);
    expect(u(['binding', 'binding-wasm', 'library'])).toEqual(expect.arrayContaining(['browser-runtime', 'embedded-in-code']));
  });
  it('an application is a service only when it depends on a server', () => {
    expect(u(['application'])).toEqual(['standalone-app']);
    expect(u(['application'], ['axum'])).toEqual(['network-service']);
  });
  it('an example or a benchmark is not also called embedded-in-code', () => {
    expect(u(['example', 'library'])).not.toContain('embedded-in-code');
  });
  it('MCP and plugin words add an agent-tool or a plugin usage', () => {
    expect(u(['library'], ['rmcp'])).toContain('agent-tool');
    expect(classifyUsage({ name: 'cool-mcp', description: '', roles: new Set(['application']), deps: new Set(), dependents: 0 }).map((x) => x.usage)).toContain('agent-tool');
    expect(classifyUsage({ name: 'x', description: 'A Vite plugin for things', roles: new Set(['library']), deps: new Set(), dependents: 0 }).map((x) => x.usage)).toContain('plugin-or-integration');
  });
  it('a library nothing depends on is said so, and rated lower than one that is used', () => {
    const alone = classifyUsage({ name: 'n', roles: new Set(['library']), deps: new Set(), dependents: 0 })[0];
    const used = classifyUsage({ name: 'n', roles: new Set(['library']), deps: new Set(), dependents: 12 })[0];
    expect(alone.confidence).toBeLessThan(used.confidence);
    expect(used.evidence).toMatch(/12 other/);
  });
});

describe('inventory: what each unit holds, from the indexed file list', () => {
  const units = [
    { id: 'crate:s/outer', store: 's', dir: 'crates/outer' },
    { id: 'crate:s/inner', store: 's', dir: 'crates/outer/inner' },
    { id: 'npm:s/root', store: 's', dir: '.' },
  ];
  const paths = { s: [
    'README.md', '.github/workflows/ci.yml', 'CHANGELOG.md', 'docs/x.md',
    'crates/outer/README.md', 'crates/outer/src/lib.rs', 'crates/outer/tests/a.rs', 'crates/outer/examples/e.rs',
    'crates/outer/inner/src/lib.rs', 'crates/outer/inner/src/x_test.rs', 'crates/outer/inner/docs/a.md',
    'app/main.ts', 'app/main.test.ts',
  ] };
  const inv = inventory(units, paths);
  it('the deepest unit directory owns a file, so a nested crate is not counted twice', () => {
    expect(inv.per.get('crate:s/outer')).toMatchObject({ src: 1, tests: 1, examples: 1, readme: true });
    expect(inv.per.get('crate:s/inner')).toMatchObject({ src: 1, tests: 1, docs: 1, readme: false });
  });
  it('a package at the repo root owns what no nested unit owns', () => {
    expect(inv.per.get('npm:s/root')).toMatchObject({ src: 1, tests: 1, readme: true, changelog: true });
  });
  it('CI and a changelog at the root belong to the store', () => {
    expect(inv.stores.get('s')).toMatchObject({ ci: true, changelog: true, readme: true, code: 3, tests: 3, examples: 1 });
  });
  it('a store with no file list has no inventory', () => {
    expect(inventory(units, {}).stores.size).toBe(0);
  });
});

describe('complexity and completeness', () => {
  const c = (src, tests = 0, extra = {}) => rateComplexity({ src, tests }, extra);
  it('size runs tiny to huge on the thresholds', () => {
    expect(c(1).level).toBe('tiny'); expect(c(3).level).toBe('tiny'); expect(c(4).level).toBe('small');
    expect(c(15).level).toBe('small'); expect(c(16).level).toBe('medium'); expect(c(60).level).toBe('medium');
    expect(c(61).level).toBe('large'); expect(c(250).level).toBe('large'); expect(c(251).level).toBe('huge');
    for (const [level, d] of Object.entries(COMPLEXITY)) expect(d.about.length, level).toBeGreaterThan(10);
  });
  it('no indexed source at all means unknown, not tiny', () => {
    expect(c(0, 0)).toBeNull();
    expect(rateComplexity(null, {})).toBeNull();
  });
  it('a count close to a line is less sure, and a root package is least sure', () => {
    expect(c(30).confidence).toBe(0.8);
    expect(c(15).confidence).toBe(0.6);
    expect(c(16).confidence).toBe(0.6);
    expect(c(30, 0, { root: true }).confidence).toBe(0.5);
    expect(c(30, 0, { truncated: true }).confidence).toBe(0.6);
  });
  it('the evidence carries the numbers it measured', () => {
    expect(c(8, 3, { internal: 2, external: 5 }).measures).toEqual({ source_files: 8, test_files: 3, internal_dependencies: 2, external_dependencies: 5 });
  });
  const bare = { src: 1, tests: 0, docs: 0, examples: 0, readme: false, changelog: false };
  const full = { src: 9, tests: 2, docs: 5, examples: 1, readme: true, changelog: true };
  it('signs of finish run stub to polished', () => {
    expect(rateCompleteness(bare, { ci: false }, { version: null }).level).toBe('stub');
    expect(rateCompleteness({ ...bare, readme: true }, { ci: false }, { description: 'x', version: '0.1.0' }).level).toBe('early');
    expect(rateCompleteness({ ...bare, readme: true, tests: 2 }, { ci: false }, { description: 'x', license: 'MIT', version: '0.1.0' }).level).toBe('working');
    expect(rateCompleteness(full, { ci: true }, { description: 'x', license: 'MIT', version: '1.2.0' }).level).toBe('polished');
  });
  it('lists what is missing and what was measured, and never passes 0.7', () => {
    const r = rateCompleteness({ ...bare, readme: true }, { ci: false }, { description: 'x', version: '0.1.0' });
    expect(r.measures.absent).toEqual(expect.arrayContaining(['license', 'tests', 'ci']));
    expect(r.evidence).toMatch(/lacks .*license/);
    expect(r.confidence).toBeLessThanOrEqual(0.7);
    expect(rateCompleteness(bare, {}, { truncated: true }).confidence).toBe(0.5);
  });
  it('a version or licence set by the workspace root is not reported as missing', () => {
    const inherited = scanManifest('[package]\nname = "a"\nversion.workspace = true\nlicense.workspace = true\n').package;
    expect(inherited.inherits).toEqual(['version', 'license']);
    const r = rateCompleteness({ ...bare, readme: true }, { ci: false }, { description: 'x', version: null, inherits: inherited.inherits });
    expect(r.measures.present).toEqual(expect.arrayContaining(['license', 'version-0.1']));
    expect(r.measures.absent).not.toContain('license');
    expect(r.evidence).toMatch(/from the workspace root: license, version|from the workspace root: version, license/);
  });
});

// ---- through a built ontology ----
const source = { brainVersion: '9.9.9', releaseTag: 'v9.9.9', builtUtc: '2026-01-01T00:00:00.000Z', stores: { alpha: { sourceRepo: 'https://github.com/acme/alpha', sourceCommit: 'a' }, 'quantum-notes': { sourceRepo: 'https://github.com/acme/quantum-notes', sourceCommit: 'q' } } };
const kb = { privateStores: { privateStores: ['secret-one'] } };
const cargo = (dir, body) => ({ store: 'alpha', path: `${dir}/Cargo.toml`, kind: 'cargo', text: body, chunks: 1 });
const manifests = [
  cargo('crates/core', '[package]\nname = "core-lib"\nversion = "1.0.0"\ndescription = "Vector index"\nlicense = "MIT"\nkeywords = ["hnsw"]\n[lib]\n[dependencies]\nhnsw_rs = "1"\n'),
  cargo('crates/app', '[package]\nname = "alpha-app"\nversion = "0.2.0"\n[[bin]]\nname = "alpha"\n[dependencies]\ncore-lib = { path = "../core" }\nclap = "4"\n'),
  cargo('crates/dark', '[package]\nname = "dark"\nversion = "0.1.0"\n[lib]\n'),
];
const files = { alpha: { rust: 9, '#docs': 4 }, 'quantum-notes': { '#docs': 3 } };
const paths = { alpha: [
  '.github/workflows/ci.yml', 'CHANGELOG.md',
  'crates/core/Cargo.toml', 'crates/core/README.md', 'crates/core/src/lib.rs', 'crates/core/src/a.rs', 'crates/core/tests/t.rs',
  'crates/app/Cargo.toml', 'crates/app/src/main.rs',
  'crates/dark/Cargo.toml', 'crates/dark/README.md',
], 'quantum-notes': ['README.md', 'a.md'] };
const build = (extra = {}) => buildOntology({ source, kb, sourceSha256: 'dead', manifests, files, entries: { alpha: ['crates/app/src/main.rs', 'crates/core/src/lib.rs'] }, paths, ...extra });
const clone = (o) => JSON.parse(JSON.stringify(o));
const unit = (o, id) => o.entities.find((e) => e.id === id);

describe('the concept layer in a built ontology', () => {
  const o = build();
  it('passes its own checker and builds the same bytes twice', () => {
    expect(checkOntology(o)).toEqual([]);
    expect(JSON.stringify(build())).toBe(JSON.stringify(o));
  });
  it('a unit carries its domains, usages, size and finish as fields that the edges agree with', () => {
    expect(unit(o, 'crate:alpha/core-lib')).toMatchObject({ domains: ['vector-search'], usages: ['embedded-in-code'], complexity: 'tiny', completeness: 'polished' });
    expect(unit(o, 'crate:alpha/alpha-app')).toMatchObject({ usages: ['command-line'], complexity: 'tiny' });
  });
  it('a crate with no source indexed has no size, but still has a finish rating', () => {
    expect(unit(o, 'crate:alpha/dark').complexity).toBeNull();
    expect(unit(o, 'crate:alpha/dark').completeness).not.toBeNull();
  });
  it('a library that another crate depends on counts its dependents', () => {
    const e = o.edges.find((x) => x.type === 'used_as' && x.from === 'crate:alpha/core-lib');
    expect(e.evidence.join()).toMatch(/1 other crates or packages here depend on it/);
  });
  it('a store takes its domains from its units, or from its own name when it has none', () => {
    expect(o.records.find((r) => r.id === 'alpha').domains).toEqual(['vector-search']);
    const q = o.edges.find((x) => x.from === 'quantum-notes' && x.type === 'applies_in');
    expect(q).toMatchObject({ to: 'domain:quantum', rule: 'store-name', confidence: 0.6 });
  });
  it('members() lists everything that applies to a domain, grouped', () => {
    const g = members(o, 'vector-search')[0];
    expect(g.kind).toBe('domain'); expect(g.crates).toEqual(['crate:alpha/core-lib']); expect(g.stores).toContain('alpha');
  });
  it('only the concepts in use become nodes', () => {
    const names = o.entities.filter((e) => e.kind === 'domain').map((e) => e.name);
    expect(names).toEqual(['quantum', 'vector-search']);
  });
});

describe('the checker refuses a damaged concept layer', () => {
  const good = build();
  const bad = (name, mutate, pattern) => it(name, () => { const o = clone(good); mutate(o); const f = checkOntology(o).join('\n'); expect(f).toMatch(pattern); });
  const rated = (o, from, facet) => o.edges.find((e) => e.type === 'rated' && e.from === from && e.facet === facet);
  bad('a domain that is not in the table', (o) => { o.entities.push({ id: 'domain:made-up', kind: 'domain', name: 'made-up', about: 'x' }); o.stats.domains++; }, /not in the domain table/);
  bad('a changed sentence in a usage', (o) => { o.entities.find((e) => e.kind === 'usage').about = 'edited'; }, /differs from the usage table/);
  bad('a rated edge with the wrong facet', (o) => { rated(o, 'crate:alpha/core-lib', 'completeness').facet = 'complexity'; }, /facet complexity does not match completeness/);
  bad('two size levels on one crate', (o) => { const e = clone(rated(o, 'crate:alpha/core-lib', 'complexity')); e.to = 'complexity:large'; o.entities.push({ id: 'complexity:large', kind: 'complexity', name: 'large', about: COMPLEXITY.large.about, order: 4 }); o.edges.push(e); o.stats.rated_edges++; o.stats.complexity_levels++; }, /more than one complexity level/);
  bad('a rated edge with nothing measured', (o) => { delete rated(o, 'crate:alpha/core-lib', 'complexity').measures; }, /must carry what was measured/);
  bad('a used_as edge from a store', (o) => { const e = clone(o.edges.find((x) => x.type === 'used_as')); e.from = 'alpha'; o.edges.push(e); o.stats.used_as_edges++; }, /not to a store/);
  bad('a domain rule a crate cannot have', (o) => { o.edges.find((x) => x.type === 'applies_in' && x.from === 'crate:alpha/core-lib').rule = 'units'; }, /rule units is not one a crate or package can have/);
  bad('a domain confidence the rule cannot give', (o) => { const e = o.edges.find((x) => x.type === 'applies_in' && x.from === 'crate:alpha/core-lib'); e.rule = 'keyword'; e.confidence = 0.5; }, /outside what rule keyword allows/);
  bad('an edge with no rule', (o) => { delete o.edges.find((x) => x.type === 'rated').rule; }, /must name the rule/);
  bad('a unit field that disagrees with its edges', (o) => { unit(o, 'crate:alpha/core-lib').completeness = 'stub'; }, /crate:alpha\/core-lib\.completeness disagrees/);
  bad('a store field that disagrees with its edges', (o) => { o.records.find((r) => r.id === 'alpha').domains = ['quantum']; }, /alpha\.domains disagrees/);
  bad('a count that is wrong', (o) => { o.stats.applies_in_edges += 1; }, /stats\.applies_in_edges/);
  bad('four domains on one crate', (o) => { for (const d of ['quantum', 'ai-agents', 'data-storage']) { const e = clone(o.edges.find((x) => x.type === 'applies_in' && x.from === 'crate:alpha/core-lib')); e.to = `domain:${d}`; o.edges.push(e); if (!o.entities.some((x) => x.id === `domain:${d}`)) { o.entities.push({ id: `domain:${d}`, kind: 'domain', name: d, about: DOMAINS[d].about }); o.stats.domains++; } o.stats.applies_in_edges++; } }, /domains, at most 3/);
});
