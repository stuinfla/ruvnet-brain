// tests/unit/ontology-pypi.test.mjs — ADR-111: Python packages (pyproject.toml, requirements.txt) as units of the code layer.
// Fixtures have the shapes the real corpus has: PEP 621 and Poetry manifests, a requirements.txt that names no package
// (named after its directory), one beside a pyproject, a Dockerfile, a cut-short manifest, a name held in two stores
// (ambiguous), and a package and a dependency named like a private store.
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildOntology, checkOntology, find, members, unitInfo } from '../../scripts/ontology.mjs';
import { MIN_EXTERNAL_UNITS } from '../../scripts/ontology-layer.mjs';
import { pep503, readCorpus, scanPyproject, scanRequirements } from '../../scripts/ontology-manifests.mjs';
import { ROLES, classifyPypi } from '../../scripts/ontology-roles.mjs';

const PEP621 = `Config poker/pyproject.toml:
[build-system]
requires = ["setuptools>=61.0"]
build-backend = "setuptools.build_meta"

[project]
name = "poker_bot"
version = "0.1.0"
description = "A poker decision assistant"
requires-python = ">=3.8"
keywords = ["poker", "ai"]
dependencies = [
    "numpy",
    "Dspy_AI[all]>=2.0",   # an extra and a comment
    "phoenix-ai==0.2.0; python_version < '3.13'",
    "tool @ https://example.com/tool.whl",
]

[project.optional-dependencies]
dev = ["pytest>=7", "mypy"]
api = ["fastapi>=0.95"]

[project.scripts]
poker-bot = "poker_bot:main"
poker-sim = "poker_bot.sim:main"

[tool.pytest.ini_options]
testpaths = ["tests"]
`;
const POETRY = `[tool.poetry]
name = "python-template"
version = "0.1.0"
description = ""
authors = ["Your Name <you@example.com>"]

[tool.poetry.dependencies]
python = ">=3.10.0,<3.11"
Flask = "^2.1.3"
sentence_transformers = "^2.2.2"
spacy = { version = "^3.5", optional = true }
replit = {extras = ["a", "b"], version = "^1.5.9"}

[tool.poetry.dev-dependencies]
debugpy = "^1.6.2"

[tool.poetry.group.docs.dependencies]
sphinx = "*"

[tool.poetry.scripts]
serve = "app:run"

[build-system]
requires = ["poetry-core>=1.0.0"]
build-backend = "poetry.core.masonry.api"
`;
const REQS = `# Core
Flask==2.0.1  # web
requests[security]>=2.0 ; python_version >= "3.8"
-r base.txt
-e git+https://github.com/x/y.git#egg=y
https://example.com/pkg.whl
./local/pkg
numpy==1.26.0 \\
    --hash=sha256:aaaa \\
    --hash=sha256:bbbb
PyYAML
Some_Pkg.name>=1,<2
Install with pip
`;

describe('scanPyproject', () => {
  it('reads PEP 621: name, scripts, dependencies with extras and markers stripped, dev and optional extras', () => {
    const p = scanPyproject(PEP621);
    expect(p).toMatchObject({ name: 'poker_bot', version: '0.1.0', requiresPython: '>=3.8', buildBackend: 'setuptools.build_meta', keywords: ['poker', 'ai'], scripts: ['poker-bot', 'poker-sim'] });
    expect([...p.deps].sort()).toEqual(['dspy-ai', 'numpy', 'phoenix-ai', 'tool']);
    expect([...p.devDeps].sort()).toEqual(['mypy', 'pytest']);
    expect([...p.optional]).toEqual(['fastapi']);
  });
  it('reads Poetry: dependencies minus python, optional ones apart, dev-dependencies and groups, scripts', () => {
    const p = scanPyproject(POETRY);
    expect(p).toMatchObject({ name: 'python-template', version: '0.1.0', scripts: ['serve'], buildBackend: 'poetry.core.masonry.api' });
    expect([...p.deps].sort()).toEqual(['flask', 'replit', 'sentence-transformers']);
    expect([...p.optional]).toEqual(['spacy']);
    expect([...p.devDeps].sort()).toEqual(['debugpy', 'sphinx']);
  });
  it('a file of tool settings names no package, and odd or cut-short input never throws', () => {
    expect(scanPyproject('[tool.pytest.ini_options]\ntestpaths = ["tests"]\n').name).toBeNull();
    for (const bad of [null, undefined, '', '[[[', '\u0000\u0001', '[project]\nname = "x"\ndependencies = [\n  "a>=1",\n  "b>', '[project\nname']) expect(() => scanPyproject(bad)).not.toThrow();
    const cut = scanPyproject('[project]\nname = "x"\ndependencies = [\n  "a>=1",\n  "b>');
    expect(cut.name).toBe('x');
    expect([...cut.deps]).toEqual(['a']); // the dependency the text cut in half is not guessed
  });
});

describe('scanRequirements', () => {
  it('keeps distribution names; drops comments, options, URLs, paths, hashes, extras, specifiers and prose', () => {
    expect([...scanRequirements(REQS)].sort()).toEqual(['flask', 'numpy', 'pyyaml', 'requests', 'some-pkg-name']);
    expect(() => scanRequirements(null)).not.toThrow();
    expect(scanRequirements('# only a comment\n').size).toBe(0);
  });
});

describe('PEP 503 names', () => {
  it('lowercases and collapses runs of - _ . into one -', () => {
    expect(pep503('Foo_Bar.baz--qux')).toBe('foo-bar-baz-qux');
    expect(pep503('Dspy_AI')).toBe('dspy-ai');
    expect(pep503('zope.interface')).toBe(pep503('Zope_Interface'));
  });
});

// ---- a fixture ontology ----
const source = {
  brainVersion: '9.9.9', releaseTag: 'v9.9.9', builtUtc: '2026-01-01T00:00:00.000Z',
  stores: Object.fromEntries(['pyalpha', 'pybeta', 'pygamma', 'secret-one'].map((s) => [s, { sourceRepo: `https://github.com/acme/${s}`, sourceCommit: 'a' }])),
};
const kb = { privateStores: { privateStores: ['secret-one', 'secret-two'] } };
const PRIVATE = kb.privateStores.privateStores;
const dirOf = (d) => (d === '.' ? '' : `${d}/`);
const py = (store, dir, body, chunks = 1) => ({ store, path: `${dirOf(dir)}pyproject.toml`, kind: 'pypi', text: body, chunks });
const req = (store, dir, body, chunks = 1) => ({ store, path: `${dirOf(dir)}requirements.txt`, kind: 'pypi', text: body, chunks });
const proj = (name, extra = '') => `[project]\nname = "${name}"\nversion = "1.0.0"\n${extra}`;
const manifests = [
  py('pyalpha', '.', proj('pyalpha-core', 'dependencies = ["numpy"]\n')),
  req('pyalpha', '.', 'requests==2.0\nPyalpha_Core\n'),
  py('pyalpha', 'app', proj('Pyalpha_App', 'dependencies = ["Pyalpha.Core>=1", "fastapi[all]"]\n[project.optional-dependencies]\ndev = ["pytest"]\n')),
  py('pyalpha', 'cli', proj('pyalpha-cli', 'dependencies = ["pyalpha-core", "click", "Zope_Thing"]\n[project.scripts]\nalpha = "alpha:main"\n')),
  req('pyalpha', 'svc', 'flask\nrequests\n'),
  req('pyalpha', 'worker', 'celery\n'),
  py('pyalpha', 'dupa', proj('shared_name')),
  py('pyalpha', 'zt', proj('Zope.Thing')),
  py('pybeta', 'x', proj('pybeta-x', 'dependencies = ["pyalpha-cli", "svc"]\n')),
  py('pybeta', 'y', proj('shared-name')),
  py('pygamma', 'g', proj('pygamma', 'dependencies = ["SHARED.NAME", "secret-two", "numpy"]\n')),
  py('pygamma', 'big', `${proj('pygamma-big', '[project.scripts]\nbig = "big:main"\n')}`, 2),
  py('pygamma', 'tool', proj('secret-one')),
  py('pygamma', 'settings', '[tool.pytest.ini_options]\ntestpaths = ["tests"]\n'),
  py('pygamma', 'benchmarks/speed', proj('speed')),
  py('secret-one', 'hidden', proj('hidden')),
];
const files = { pyalpha: { python: 12 }, pybeta: { python: 3 }, pygamma: { python: 5 }, 'secret-one': { python: 9 } };
const entries = { pyalpha: ['worker/Dockerfile', 'svc/README.md'] };
const build = (extra = {}) => buildOntology({ source, kb, sourceSha256: 'dead', manifests, files, entries, ...extra });
const clone = (o) => JSON.parse(JSON.stringify(o));
const edge = (o, type, from, to) => o.edges.find((e) => e.type === type && e.from === from && e.to === to);

describe('pypi units', () => {
  const o = build();
  const ids = o.entities.filter((e) => e.kind === 'pypi').map((e) => e.id);
  it('become entities pypi:<store>/<name>, part_of their store; a private store and a settings-only file give none', () => {
    expect(ids).toEqual(expect.arrayContaining(['pypi:pyalpha/pyalpha-core', 'pypi:pyalpha/Pyalpha_App', 'pypi:pyalpha/svc', 'pypi:pyalpha/worker', 'pypi:pybeta/pybeta-x']));
    expect(ids.some((i) => i.includes('hidden'))).toBe(false);
    expect(o.stats.pypi_packages).toBe(ids.length);
    expect(o.stats.unreadable_manifests).toBe(1);
    expect(edge(o, 'part_of', 'pypi:pyalpha/Pyalpha_App', 'pyalpha')).toBeTruthy();
    expect(o.records.find((r) => r.id === 'pyalpha').pypi_packages).toEqual(expect.arrayContaining(['pypi:pyalpha/svc']));
  });
  it('a requirements.txt names no package: it is named after its directory (the store for a root file)', () => {
    const svc = o.entities.find((e) => e.id === 'pypi:pyalpha/svc');
    expect(svc).toMatchObject({ name: 'svc', manifest_kind: 'requirements', dir: 'svc' });
    expect(edge(o, 'part_of', svc.id, 'pyalpha').evidence[0]).toMatch(/install list/);
    const root = build({ manifests: [req('pybeta', '.', 'flask\n')] });
    expect(root.entities.find((e) => e.kind === 'pypi')).toMatchObject({ id: 'pypi:pybeta/pybeta', manifest_kind: 'requirements' });
  });
  it('a requirements.txt beside a pyproject that names a package adds to that package, not a second unit', () => {
    expect(ids.filter((i) => i.startsWith('pypi:pyalpha/pyalpha-core'))).toEqual(['pypi:pyalpha/pyalpha-core']);
    expect(unitInfo(o, 'pyalpha-core', 'pypi')[0].external_deps).toEqual(['numpy', 'requests']);
  });
  it('a dependency resolves by PEP 503 name: same store 0.9, other store 0.65, extras and case ignored', () => {
    const a = edge(o, 'depends_on', 'pypi:pyalpha/Pyalpha_App', 'pypi:pyalpha/pyalpha-core');
    expect([a.resolution, a.confidence, a.scopes]).toEqual(['same-store-name', 0.9, ['normal']]);
    expect(edge(o, 'depends_on', 'pypi:pyalpha/pyalpha-cli', 'pypi:pyalpha/pyalpha-core')).toBeTruthy();
    const b = edge(o, 'depends_on', 'pypi:pybeta/pybeta-x', 'pypi:pyalpha/pyalpha-cli');
    expect([b.resolution, b.confidence, b.confidence_label]).toEqual(['cross-store-name', 0.65, 'medium']);
    expect(edge(o, 'depends_on', 'pypi:pyalpha/pyalpha-cli', 'pypi:pyalpha/Zope.Thing')).toMatchObject({ resolution: 'same-store-name' }); // Zope_Thing is Zope.Thing
    expect(o.stats.pypi_dependency_edges).toBe(4);
    expect(o.records.find((r) => r.id === 'pybeta').depends_on_stores).toEqual(['pyalpha']);
    expect(o.records.find((r) => r.id === 'pyalpha').depended_on_by_stores).toEqual(['pybeta']);
  });
  it('a dev dependency keeps its scope; a requirements.txt is never the target of a dependency', () => {
    expect(unitInfo(o, 'Pyalpha_App', 'pypi')[0].external_deps).toEqual(['fastapi', 'pytest']);
    expect(edge(o, 'depends_on', 'pypi:pyalpha/Pyalpha_App', 'pypi:pyalpha/pyalpha-core').scopes).toEqual(['normal']);
    expect(o.edges.some((e) => e.type === 'depends_on' && e.to === 'pypi:pyalpha/svc')).toBe(false);
    expect(unitInfo(o, 'pybeta-x', 'pypi')[0].external_deps).toEqual(['svc']);
  });
  it('a name held in two other stores gets no edge and is counted', () => {
    expect(o.edges.some((e) => e.type === 'depends_on' && e.from === 'pypi:pygamma/pygamma')).toBe(false);
    expect(o.stats.ambiguous_dependencies).toBe(1);
  });
  it('a manifest cut short is marked and its roles are capped at 0.5', () => {
    const big = o.entities.find((e) => e.id === 'pypi:pygamma/pygamma-big');
    expect(big.manifest_truncated).toBe(true);
    expect(edge(o, 'classified_as', big.id, 'role:cli').confidence).toBeLessThanOrEqual(0.5);
    expect(o.stats.truncated_manifests).toBe(1);
  });
  it('is deterministic and passes its own checker', () => {
    expect(JSON.stringify(build())).toBe(JSON.stringify(build()));
    expect(checkOntology(o, { privateStores: PRIVATE })).toEqual([]);
  });
  it('a merged requirements.txt that the corpus cut short makes the package a lower bound', () => {
    const cut = build({ manifests: [py('pyalpha', '.', proj('lowbound')), req('pyalpha', '.', 'a\n', 2)] });
    expect(cut.entities.find((e) => e.id === 'pypi:pyalpha/lowbound').manifest_truncated).toBe(true);
  });
});

describe('pypi private names: dropped and counted, never written', () => {
  const o = build();
  it('a package named like a private store, and a dependency on one, are dropped', () => {
    expect(o.stats.private_name_units_dropped).toBe(1);
    expect(o.stats.private_name_dependencies_dropped).toBe(1);
    expect(JSON.stringify(o)).not.toMatch(/secret-(one|two)/);
  });
  it('a private keyword never reaches the output', () => {
    const m2 = [...manifests]; for (let i = 0; i < 8; i++) m2.push(py('pygamma', `k${i}`, proj(`k-${i}`, 'keywords = ["secret-two", "vector"]\n')));
    const o2 = build({ manifests: m2 });
    expect(JSON.stringify(o2)).not.toMatch(/secret-two/);
    expect(o2.stats.private_name_units_dropped).toBeGreaterThan(1); // the unit that carries the name is dropped whole
  });
});

describe('pypi roles', () => {
  const o = build();
  const roles = (id) => o.entities.find((e) => e.id === id).roles;
  const rule = (id, role) => edge(o, 'classified_as', id, `role:${role}`);
  it('console entry points make a cli; a web framework dependency an application; otherwise a library', () => {
    expect(roles('pypi:pyalpha/pyalpha-cli')).toEqual(['cli']);
    expect(rule('pypi:pyalpha/pyalpha-cli', 'cli').rule).toBe('console-scripts');
    expect(roles('pypi:pyalpha/Pyalpha_App')).toEqual(['application']);
    expect(roles('pypi:pyalpha/pyalpha-core')).toEqual(['library']);
    expect(roles('pypi:pygamma/speed')).toEqual(['benchmark']);
  });
  it('a bare requirements.txt gets lower confidence and says it is an install list', () => {
    const svc = rule('pypi:pyalpha/svc', 'application');
    expect(svc.confidence).toBeLessThanOrEqual(0.5);
    expect(svc.evidence[0]).toMatch(/install list/);
    expect(rule('pypi:pyalpha/pyalpha-core', 'library').confidence).toBeGreaterThan(0.5);
    const lib = classifyPypi({ name: 'x', dir: 'x', deps: new Set(), devDeps: new Set(), scripts: [], bare: true });
    expect(lib).toEqual([expect.objectContaining({ role: 'library', rule: 'requirements-install-list', confidence: 0.35 })]);
  });
  it('a Dockerfile beside the manifest makes it an application, and only beside it', () => {
    expect(rule('pypi:pyalpha/worker', 'application').rule).toBe('container-file');
    expect(roles('pypi:pyalpha/svc')).toEqual(['application']); // web framework (flask), not the container rule
  });
  it('click, typer and the like make a cli without console scripts; a dev-only web dependency does not make an application', () => {
    const r = (c) => classifyPypi({ dir: 'd', deps: new Set(), devDeps: new Set(), scripts: [], ...c });
    expect(r({ name: 'a', deps: new Set(['typer']) }).map((x) => x.role)).toEqual(['cli']);
    expect(r({ name: 'a', devDeps: new Set(['fastapi']) }).map((x) => x.role)).toEqual(['library']);
    expect(r({ name: 'a', deps: new Set(['django']), scripts: ['manage'] }).map((x) => x.role).sort()).toEqual(['application', 'cli']);
    expect(r({ name: 'a-demo' }).map((x) => x.role)).toEqual(['example']);
    expect(r({ name: 'a', description: 'an experimental toy' }).map((x) => x.role).sort()).toEqual(['experiment', 'library']);
  });
  it('every classification names its rule and evidence, and every role is in the taxonomy', () => {
    for (const e of o.edges.filter((x) => x.type === 'classified_as' && x.from.startsWith('pypi:'))) {
      expect(e.rule && e.evidence[0] && ROLES[e.to.slice(5)], e.from).toBeTruthy();
    }
  });
});

describe('pypi shared dependencies', () => {
  it('a dependency used by enough units becomes an external node with the PyPI ecosystem', () => {
    const m2 = [...manifests]; for (let i = 0; i < MIN_EXTERNAL_UNITS; i++) m2.push(py('pygamma', `u${i}`, proj(`u-${i}`, 'dependencies = ["Pydantic_Core"]\n')));
    const o = build({ manifests: m2 });
    expect(o.entities.find((e) => e.id === 'external:pypi/pydantic-core')).toMatchObject({ ecosystem: 'PyPI' });
    expect(edge(o, 'uses', 'pypi:pygamma/u-0', 'external:pypi/pydantic-core').scopes).toEqual(['normal']);
    expect(checkOntology(o, { privateStores: PRIVATE })).toEqual([]);
  });
});

describe('check: damage to the pypi layer is caught', () => {
  const m2 = [...manifests]; for (let i = 0; i < MIN_EXTERNAL_UNITS; i++) m2.push(py('pygamma', `u${i}`, proj(`u-${i}`, 'dependencies = ["pydantic-core"]\n')));
  const good = build({ manifests: m2 });
  const pdep = (o) => o.edges.find((e) => e.type === 'depends_on' && e.from.startsWith('pypi:'));
  const damage = {
    'a record whose pypi_packages disagree with the part_of edges': (o) => { o.records.find((r) => r.id === 'pyalpha').pypi_packages.pop(); },
    'a record with no pypi_packages field': (o) => { delete o.records.find((r) => r.id === 'pyalpha').pypi_packages; },
    'a pypi package count that does not match stats': (o) => { o.stats.pypi_packages++; },
    'a pypi dependency edge count that does not match stats': (o) => { o.stats.pypi_dependency_edges--; },
    'a stores_with_pypi count that does not match stats': (o) => { o.stats.stores_with_pypi++; },
    'a pypi package depending on a crate': (o) => { o.entities.push({ id: 'crate:pyalpha/c', kind: 'crate', name: 'c', store: 'pyalpha', dir: '.', version: null, description: null, license: null, manifest_truncated: false, external_deps: [], roles: [], publish: true }); pdep(o).to = 'crate:pyalpha/c'; },
    'a pypi dependency resolved by path': (o) => { const e = pdep(o); e.resolution = 'path'; e.confidence = 1; },
    'a pypi dependency whose resolution and confidence disagree': (o) => { pdep(o).confidence = 0.5; },
    'a dependency on a requirements.txt': (o) => { pdep(o).to = 'pypi:pyalpha/svc'; },
    'a manifest_kind outside pyproject and requirements': (o) => { o.entities.find((e) => e.id === 'pypi:pyalpha/svc').manifest_kind = 'setup.py'; },
    'a requirements.txt given a confident role': (o) => { const e = edge(o, 'classified_as', 'pypi:pyalpha/svc', 'role:application'); e.confidence = 0.9; e.confidence_label = 'high'; },
    'a pypi unit in the wrong store': (o) => { o.edges.find((e) => e.type === 'part_of' && e.from.startsWith('pypi:')).to = 'pygamma'; },
    'a pypi external with the wrong ecosystem': (o) => { o.entities.find((e) => e.id === 'external:pypi/pydantic-core').ecosystem = 'npm'; },
    'a pypi unit whose roles disagree with its edges': (o) => { o.entities.find((e) => e.id === 'pypi:pyalpha/pyalpha-core').roles = ['cli']; },
    'a pypi id that does not start with its store': (o) => { const e = o.entities.find((x) => x.id === 'pypi:pyalpha/svc'); e.store = 'pybeta'; },
  };
  for (const [name, mutate] of Object.entries(damage)) {
    it(`catches ${name}`, () => {
      const o = clone(good); mutate(o);
      expect(checkOntology(o, { privateStores: PRIVATE }).length, `${name} went unnoticed`).toBeGreaterThan(0);
    });
  }
  it('the undamaged fixture passes', () => { expect(checkOntology(clone(good), { privateStores: PRIVATE })).toEqual([]); });
});

describe('query: pypi', () => {
  const o = build();
  it('unitInfo finds a package by any spelling of its name and shows what needs it', () => {
    const [c] = unitInfo(o, 'PYALPHA.core', 'pypi');
    expect(c).toMatchObject({ id: 'pypi:pyalpha/pyalpha-core', manifest_kind: 'pyproject' });
    expect(c.depended_on_by.map((d) => d.unit).sort()).toEqual(['pypi:pyalpha/Pyalpha_App', 'pypi:pyalpha/pyalpha-cli']);
    expect(unitInfo(o, 'pyalpha-core', 'crate')).toBeNull();
  });
  it('find and members reach Python packages', () => {
    expect(find(o, 'pyalpha_cli')[0]).toEqual({ id: 'pypi:pyalpha/pyalpha-cli', why: 'Python package in pyalpha' });
    expect(members(o, 'cli')[0].pypi_packages).toEqual(['pypi:pyalpha/pyalpha-cli', 'pypi:pygamma/pygamma-big']);
  });
});

describe('readCorpus reads Python manifests from passages', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'onto-py-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it('strips the "Config <path>:" header, marks a second chunk, and reports Dockerfiles', async () => {
    const line = (p, text) => JSON.stringify({ id: `c:${p}:${text.length}`, path: p, title: p, text });
    writeFileSync(path.join(dir, 'pystore.passages.jsonl'), [
      line('svc/pyproject.toml', 'Config svc/pyproject.toml:\n[project]\nname = "svc"\ndependencies = ["a",'),
      line('svc/pyproject.toml', '  "b"]\n'),
      line('requirements.txt', 'flask\n'),
      line('Dockerfile', 'FROM python'),
      line('app.py', 'print(1)'),
    ].join('\n'));
    const got = await readCorpus(dir, ['pystore']);
    expect(got.manifests.map((m) => [m.path, m.kind, m.chunks])).toEqual([['requirements.txt', 'pypi', 1], ['svc/pyproject.toml', 'pypi', 2]]);
    expect(got.manifests[1].text.startsWith('[project]')).toBe(true);
    expect(got.entries.pystore).toEqual(['Dockerfile']);
    expect(got.files.pystore).toEqual({ '#docs': 1, python: 1 });
    const o = build({ source: { stores: { pystore: { sourceRepo: 'https://github.com/acme/pystore' } } }, manifests: got.manifests, files: got.files, entries: got.entries });
    expect(o.entities.find((e) => e.id === 'pypi:pystore/svc')).toMatchObject({ manifest_truncated: true });
    expect(o.entities.find((e) => e.id === 'pypi:pystore/pystore')).toMatchObject({ manifest_kind: 'requirements' });
  });
});
