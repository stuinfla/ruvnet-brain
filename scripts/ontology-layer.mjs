// scripts/ontology-layer.mjs — the code layer of an ontology: crates, npm packages, languages, roles, topics,
// shared dependencies, and the edges between them (ADR-111).
//
// It is corpus-agnostic: hand it manifests and file counts from anywhere (the installed corpus, or a folder of
// checkouts) and a set of store ids, and it returns entities, edges and the per-store fields derived from them.
// The edges are the single source of truth; the per-store fields are computed from them and the checker
// (scripts/ontology.mjs) refuses a snapshot where the two disagree. Pure: no file or clock access.
import path from 'node:path';
import { CONTAINER_FILE, RESOLUTIONS, pep503, scanManifest, scanPackageJson, scanPackageJsonRaw, scanPyproject, scanRequirements } from './ontology-manifests.mjs';
import { findCopies, COPY_MATCH, COPY_STAND_IN } from './ontology-copies.mjs';
import { buildConcepts, checkConcepts } from './ontology-concepts.mjs';
import { ROLES, classifyCrate, classifyNpm, classifyPypi, classifyStore } from './ontology-roles.mjs';

const SCOPES = ['normal', 'dev', 'build'];

/** A label is a topic when this many units carry it; a dependency is a node when this many units use it. */
export const MIN_TOPIC_UNITS = 8;
export const MIN_EXTERNAL_UNITS = 40;
const DESC_MAX = 160;

export const label = (n) => (n >= 0.8 ? 'high' : n >= 0.65 ? 'medium' : 'low');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (n) => String(n).toLowerCase().replace(/_/g, '-');
/** The key a dependency is matched on: PEP 503 for Python, the older rule for crates and npm. */
const nameKey = (eco, n) => (eco === 'pypi' ? pep503(n) : norm(n));
const ECOSYSTEM = { crate: 'crates.io', npm: 'npm', pypi: 'PyPI' };
const slug = (k) => String(k).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const by = (f) => (a, b) => (f(a) < f(b) ? -1 : f(a) > f(b) ? 1 : 0);
const clip = (s) => (s == null ? null : String(s).length > DESC_MAX ? `${String(s).slice(0, DESC_MAX - 1)}…` : String(s));
const add = (m, k, v) => (m.get(k) ?? m.set(k, new Set()).get(k)).add(v);
const push = (m, k, v) => (m.get(k) ?? m.set(k, []).get(k)).push(v);

function mkEdge(from, to, type, confidence, declared, evidence, extra = {}) {
  return { from, to, type, status: 'resolved', confidence, confidence_label: label(confidence), declared_by: [declared], evidence: [evidence], ...extra };
}

/** The one unit a Python manifest declares, or null. A requirements.txt names no package, so it is named after its directory. */
function readPypi(m, dir) {
  if (path.posix.basename(m.path) !== 'requirements.txt') {
    const p = scanPyproject(m.text);
    if (!p.name) return null;
    const deps = [...p.deps].map((n) => ({ name: n, real: n, kind: 'normal' })).concat([...p.optional].map((n) => ({ name: n, real: n, kind: 'normal', optional: true })), [...p.devDeps].map((n) => ({ name: n, real: n, kind: 'dev' })));
    return { eco: 'pypi', store: m.store, name: p.name, dir, manifest: m.path, version: p.version, description: p.description, license: null, publish: true, keywords: p.keywords, truncated: m.chunks > 1, bins: p.scripts, deps, requiresPython: p.requiresPython, flavor: 'pyproject' };
  }
  const named = dir === '.' ? m.store : path.posix.basename(dir);
  const deps = [...scanRequirements(m.text)].map((n) => ({ name: n, real: n, kind: 'normal' }));
  return { eco: 'pypi', store: m.store, name: named, dir, manifest: m.path, version: null, description: null, license: null, publish: true, keywords: [], truncated: m.chunks > 1, bins: [], deps, requiresPython: null, flavor: 'requirements' };
}

/** A requirements.txt beside a pyproject.toml that names a package adds to that package; it is not a second unit. */
function mergeRequirements(units) {
  const pkg = new Map(units.filter((u) => u.eco === 'pypi' && u.flavor === 'pyproject').map((u) => [`${u.store}|${u.dir}`, u]));
  return units.filter((u) => {
    const host = u.eco === 'pypi' && u.flavor === 'requirements' ? pkg.get(`${u.store}|${u.dir}`) : null;
    if (!host) return true;
    const have = new Set(host.deps.map((d) => d.real));
    for (const d of u.deps) if (!have.has(d.real)) host.deps.push(d);
    host.truncated = host.truncated || u.truncated;
    return false;
  });
}

/** Turn manifests into units (one per crate, npm package or Python package) without deciding anything about them yet. */
function readUnits(manifests, stores) {
  const units = [];
  let workspaceRoots = 0; let unreadable = 0;
  for (const m of manifests) {
    if (!stores.has(m.store)) continue;
    const dir = path.posix.dirname(m.path) === '.' ? '.' : path.posix.dirname(m.path);
    if (m.kind === 'cargo') {
      const c = scanManifest(m.text);
      if (!c.package) { if (c.workspace) workspaceRoots++; else unreadable++; continue; }
      const cut = m.chunks > 1;
      units.push({ eco: 'crate', store: m.store, name: c.package.name, dir, manifest: m.path, version: c.package.version ?? null, description: c.package.description ?? null, license: c.package.license ?? null, inherits: c.package.inherits ?? [], publish: c.package.publish, keywords: [...(c.package.keywords ?? []), ...(c.package.categories ?? [])], truncated: cut, lib: c.lib, bins: c.bins.map((b) => b.name).filter(Boolean), deps: c.deps, bare: c.bins.length });
    } else if (m.kind === 'pypi') {
      const u = readPypi(m, dir);
      if (!u) { unreadable++; continue; }
      units.push(u);
    } else {
      const p = m.format === 'raw' ? scanPackageJsonRaw(m.text) : scanPackageJson(m.text);
      if (!p?.name) { unreadable++; continue; }
      // the corpus writes the file name when a package.json has no "name": give it the name of where it lives instead
      const unnamed = p.name === 'package.json' || p.name === path.posix.basename(m.path);
      if (unnamed) p.name = dir === '.' ? m.store : path.posix.basename(dir);
      units.push({ eco: 'npm', store: m.store, name: p.name, dir, manifest: m.path, version: p.version, description: p.description, license: null, publish: true, keywords: p.keywords, truncated: false, bins: p.bins, scripts: p.scripts, deps: p.deps.map((n) => ({ name: n, real: n, kind: 'normal' })).concat(p.devDeps.map((n) => ({ name: n, real: n, kind: 'dev' }))), moduleType: p.moduleType, unnamed });
    }
  }
  const merged = mergeRequirements(units);
  return { units: merged, truncated: merged.filter((u) => u.truncated).length, workspaceRoots, unreadable };
}

export function buildCodeLayer({ manifests = [], files = {}, entries = {}, paths = {}, stores, privateNames = [], minTopicUnits = MIN_TOPIC_UNITS, minExternalUnits = MIN_EXTERNAL_UNITS }) {
  const storeSet = stores instanceof Set ? stores : new Set(stores);
  const res = privateNames.map((n) => new RegExp(`(^|[^A-Za-z0-9_-])${escapeRe(String(n))}($|[^A-Za-z0-9_-])`, 'i'));
  const leaks = (...vals) => vals.flat().some((v) => v != null && res.some((r) => r.test(String(v))));
  const stats = { private_name_units_dropped: 0, private_name_dependencies_dropped: 0, private_name_labels_dropped: 0 };

  const read = readUnits(manifests, storeSet);
  // a unit whose own manifest names a private store is dropped and counted, never published
  // Rust entry points by indexed path: a crate with src/main.rs (or src/bin/) is runnable, one with src/lib.rs is a library
  const binDirs = new Map(); const libDirs = new Map();
  for (const [store, list] of Object.entries(entries)) {
    for (const p of list) {
      const m = /^(?:(.*)\/)?src\/(main\.rs|lib\.rs|bin\/[^/]+\.rs)$/.exec(p); if (!m) continue;
      add(m[2] === 'lib.rs' ? libDirs : binDirs, store, m[1] ?? '.');
    }
  }
  // Dockerfile, compose file or Procfile by indexed path: a Python directory that has one is something that gets run
  const containerDirs = new Map();
  for (const [store, list] of Object.entries(entries)) for (const p of list) if (CONTAINER_FILE.test(p)) add(containerDirs, store, path.posix.dirname(p));
  const units = read.units.filter((u) => { const bad = leaks(u.name, u.dir, u.description, u.license, u.version, u.keywords); if (bad) stats.private_name_units_dropped++; return !bad; });
  units.sort(by((u) => `${u.eco}|${u.store}|${u.name}|${u.dir}`));

  // ids: crate:<store>/<name>, npm:<store>/<name>, pypi:<store>/<name>; the directory is added only when a store holds the name twice
  const group = new Map();
  for (const u of units) push(group, `${u.eco}|${u.store}|${u.name}`, u);
  for (const g of group.values()) for (const u of g) u.id = `${u.eco}:${u.store}/${u.name}${g.length > 1 ? `@${u.dir}` : ''}`;
  const byId = new Map(units.map((u) => [u.id, u]));
  if (byId.size !== units.length) throw new Error('two manifests produced the same unit id');

  // lookup tables for resolving a dependency to a unit
  const byDir = new Map(); const byName = new Map();
  // a requirements.txt is an install list, not a package: it depends on things, but nothing resolves to it
  for (const u of units) { if (u.flavor === 'requirements') continue; byDir.set(`${u.eco}|${u.store}|${u.dir}`, u); if (!u.unnamed) push(byName, `${u.eco}|${nameKey(u.eco, u.name)}`, u); }

  const edges = []; const edgeKey = new Map();
  const pushEdge = (e) => { const k = `${e.type}|${e.from}|${e.to}`; if (edgeKey.has(k)) return edgeKey.get(k); edgeKey.set(k, e); edges.push(e); return e; };

  // ---- copies: the same crate or package held by several stores ----
  const copies = findCopies(units);
  for (const l of copies.links) pushEdge(mkEdge(l.from, l.to, 'same_as', l.confidence, byId.get(l.from).manifest, l.evidence, { match: l.match }));

  // ---- depends_on: unit -> unit, plus the names nothing in the corpus holds ----
  let ambiguous = 0; let externalDeps = 0;
  const externalUse = new Map(); // `${eco}|${name}` -> Map(unit id -> Set(scopes))
  for (const u of units) {
    const found = new Map(); // target id -> { scopes, resolution, optional, names }
    const ext = new Set();
    for (const d of u.deps) {
      if (leaks(d.name, d.real)) { stats.private_name_dependencies_dropped++; continue; }
      let target = null; let resolution = null;
      if (d.path) {
        const t = byDir.get(`${u.eco}|${u.store}|${path.posix.normalize(path.posix.join(u.dir, d.path))}`);
        if (t && t.id !== u.id) { target = t; resolution = 'path'; }
      }
      if (!target) {
        const cand = (byName.get(`${u.eco}|${nameKey(u.eco, d.real)}`) ?? []).filter((t) => t.id !== u.id);
        const same = cand.filter((t) => t.store === u.store);
        if (same.length === 1) { target = same[0]; resolution = 'same-store-name'; }
        else if (same.length > 1) { ambiguous++; continue; }
        else if (cand.length === 1) { target = cand[0]; resolution = 'cross-store-name'; }
        else if (cand.length > 1) {
          // several stores hold this name: if every one is a close copy of a single canonical copy, depend on that one
          const canon = new Set(cand.map((t) => copies.canonicalOf.get(t.id)?.to.id ?? t.id));
          const alike = cand.every((t) => !copies.canonicalOf.has(t.id) || copies.canonicalOf.get(t.id).confidence >= COPY_STAND_IN);
          if (canon.size === 1 && alike && byId.get([...canon][0]).id !== u.id) { target = byId.get([...canon][0]); resolution = 'copy-canonical'; } else { ambiguous++; continue; }
        }
      }
      if (!target) {
        if (nameKey(u.eco, d.real) === nameKey(u.eco, u.name)) continue; // a package naming itself (a path dev-dependency back to itself)
        const k = `${u.eco}|${d.real}`;
        ext.add(d.real); if (!externalUse.has(k)) externalUse.set(k, new Map()); add(externalUse.get(k), u.id, d.kind); continue;
      }
      const f = found.get(target.id) ?? { scopes: new Set(), resolution, optional: true, names: new Set() };
      f.scopes.add(d.kind); f.optional = f.optional && !!d.optional; f.names.add(d.real);
      if (RESOLUTIONS[resolution] > RESOLUTIONS[f.resolution]) f.resolution = resolution;
      found.set(target.id, f);
    }
    u.external = [...ext].sort();
    externalDeps += ext.size;
    for (const [tid, f] of [...found].sort(by(([k]) => k))) {
      const scopes = ['normal', 'dev', 'build'].filter((s) => f.scopes.has(s));
      pushEdge(mkEdge(u.id, tid, 'depends_on', RESOLUTIONS[f.resolution], u.manifest, `lists ${[...f.names].sort().join(', ')} under ${scopes.join(', ')} (${f.resolution})`, { scopes, resolution: f.resolution, optional: f.optional }));
    }
  }
  const internalDeps = new Map();
  for (const e of edges) { const a = byId.get(e.from); if (a.store === byId.get(e.to).store) internalDeps.set(a.store, (internalDeps.get(a.store) ?? 0) + 1); }

  // ---- part_of: unit -> store ----
  for (const u of units) pushEdge(mkEdge(u.id, u.store, 'part_of', 1, u.manifest, u.flavor === 'requirements' ? `requirements.txt in ${u.dir}, an install list named after its directory` : `declares ${u.eco === 'crate' ? 'crate' : u.eco === 'pypi' ? 'Python package' : 'package'} ${u.name}`));

  // ---- roles: what kind of thing is it? ----
  const crateInput = (u) => {
    const fileBin = binDirs.get(u.store)?.has(u.dir); const fileLib = libDirs.get(u.store)?.has(u.dir);
    const declared = u.bins.length ? u.bins : (u.bare ? ['bin'] : []);
    return {
      name: u.name, dir: u.dir, version: u.version, publish: u.publish, description: u.description,
      lib: u.lib ? { ...u.lib, source: 'section' } : fileLib ? { procMacro: false, crateTypes: [], source: 'file' } : null,
      bins: declared.length ? declared : fileBin ? ['bin'] : [], binSource: declared.length ? 'section' : 'file',
      deps: new Set(u.deps.map((d) => norm(d.real))),
    };
  };
  const roleUse = new Set();
  const unitRoles = new Map();
  for (const u of units) {
    const input = u.eco === 'crate'
      ? crateInput(u)
      : u.eco === 'pypi'
        ? { name: u.name, dir: u.dir, description: u.description, scripts: u.bins, deps: new Set(u.deps.filter((d) => d.kind === 'normal' && !d.optional).map((d) => d.real)), devDeps: new Set(u.deps.filter((d) => d.kind === 'dev').map((d) => d.real)), bare: u.flavor === 'requirements', container: !!containerDirs.get(u.store)?.has(u.dir) }
      : { name: u.name, dir: u.dir, description: u.description, bins: u.bins, scripts: u.scripts ?? {}, deps: new Set(u.deps.filter((d) => d.kind === 'normal').map((d) => d.real)), devDeps: new Set(u.deps.filter((d) => d.kind === 'dev').map((d) => d.real)) };
    const found = u.eco === 'crate' ? classifyCrate(input) : u.eco === 'pypi' ? classifyPypi(input) : classifyNpm(input);
    u.classes = found.map((r) => (u.truncated ? { ...r, confidence: Math.min(r.confidence, 0.5), evidence: `${r.evidence} (manifest truncated, so a lower bound)` } : r));
    unitRoles.set(u.id, new Set(u.classes.map((r) => r.role)));
  }

  // ---- languages: indexed-file counts per store (not lines of code) ----
  const langUse = new Set(); const langByStore = new Map();
  for (const store of [...storeSet].sort()) {
    const counts = Object.entries(files[store] ?? {}).filter(([k]) => !k.startsWith('#')).sort(by(([k]) => k));
    const total = counts.reduce((n, [, c]) => n + c, 0);
    const list = counts.filter(([, c]) => c > 0).map(([language, c]) => ({ language, files: c, share: Math.round((c / total) * 1000) / 1000 })).sort((a, b) => b.files - a.files || (a.language < b.language ? -1 : 1));
    langByStore.set(store, list);
    for (const l of list) { langUse.add(l.language); pushEdge(mkEdge(store, `language:${l.language}`, 'written_in', 0.9, 'SOURCE.json', `${l.files} of ${total} indexed code files are ${l.language}`, { files: l.files, share: l.share })); }
  }

  // ---- store roles, from the units each store holds ----
  const unitsByStore = new Map();
  for (const u of units) push(unitsByStore, u.store, u);
  const storeRoles = new Map();
  for (const store of [...storeSet].sort()) {
    const mine = unitsByStore.get(store) ?? [];
    const f = files[store] ?? {};
    const got = classifyStore({ name: store, packages: mine.map((u) => ({ roles: unitRoles.get(u.id), description: u.description, keywords: u.keywords })), files: f, internalDeps: internalDeps.get(store) ?? 0 });
    storeRoles.set(store, got);
  }
  const addRole = (from, r, declared) => { roleUse.add(r.role); pushEdge(mkEdge(from, `role:${r.role}`, 'classified_as', r.confidence, declared, r.evidence, { rule: r.rule, method: 'rule' })); };
  for (const u of units) for (const r of u.classes) addRole(u.id, r, u.manifest);
  for (const [store, got] of storeRoles) for (const r of got) addRole(store, r, 'inferred from the packages and files of this store');
  const roleEntities = [];
  const need = new Set();
  for (const r of roleUse) for (let x = r; x; x = ROLES[x].parent) need.add(x);
  for (const r of [...need].sort()) {
    roleEntities.push({ id: `role:${r}`, kind: 'role', name: r, about: ROLES[r].about, parent: ROLES[r].parent });
    if (ROLES[r].parent) pushEdge(mkEdge(`role:${r}`, `role:${ROLES[r].parent}`, 'is_a', 1, 'scripts/ontology-roles.mjs', `${r} is a kind of ${ROLES[r].parent} in the role taxonomy`));
  }

  // ---- concepts: how it applies, what it is used as, how big it is, how finished it looks ----
  const dependents = new Map(); const internalByUnit = new Map();
  for (const e of edges) if (e.type === 'depends_on') { dependents.set(e.to, (dependents.get(e.to) ?? 0) + 1); if (byId.get(e.from).store === byId.get(e.to).store) internalByUnit.set(e.from, (internalByUnit.get(e.from) ?? 0) + 1); }
  const concepts = buildConcepts({ units, unitRoles, storeSet, files, paths, unitsByStore, dependents, internalByUnit });
  for (const c of concepts.edges) pushEdge(mkEdge(c.from, c.to, c.type, c.confidence, c.declared, c.evidence, c.extra));

  // ---- topics: keywords and categories shared by enough units ----
  const topicUnits = new Map();
  for (const u of units) for (const k of new Set(u.keywords.map(slug))) { if (k.length < 2 || k.length > 40 || /^\d+$/.test(k)) continue; if (leaks(k)) { stats.private_name_labels_dropped++; continue; } add(topicUnits, k, u.id); }
  const topicEntities = [];
  for (const [k, ids] of [...topicUnits].sort(by(([x]) => x))) {
    if (ids.size < minTopicUnits) continue;
    topicEntities.push({ id: `topic:${k}`, kind: 'topic', name: k });
    for (const id of [...ids].sort()) pushEdge(mkEdge(id, `topic:${k}`, 'tagged', 1, byId.get(id).manifest, `lists the keyword or category ${k}`));
  }

  // ---- shared external dependencies: nodes only when enough units use them ----
  const externalEntities = [];
  for (const [key, users] of [...externalUse].sort(by(([x]) => x))) {
    if (users.size < minExternalUnits) continue;
    const [eco, ...rest] = key.split('|'); const name = rest.join('|');
    if (leaks(name)) { stats.private_name_labels_dropped++; continue; }
    const id = `external:${eco === 'crate' ? 'crates' : eco}/${name}`;
    externalEntities.push({ id, kind: 'external', name, ecosystem: ECOSYSTEM[eco] });
    for (const [uid, kinds] of [...users].sort(by(([x]) => x))) {
      const scopes = ['normal', 'dev', 'build'].filter((s) => kinds.has(s));
      pushEdge(mkEdge(uid, id, 'uses', 1, byId.get(uid).manifest, `lists ${name} under ${scopes.join(', ')}`, { scopes }));
    }
  }

  const languageEntities = [...langUse].sort().map((l) => ({ id: `language:${l}`, kind: 'language', name: l }));
  const unitEntities = units.map((u) => ({
    id: u.id, kind: u.eco, name: u.name, store: u.store, dir: u.dir, version: u.version, description: clip(u.description), license: u.license,
    manifest_truncated: u.truncated, external_deps: u.external, roles: [...unitRoles.get(u.id)].sort(),
    ...(u.unnamed ? { unnamed: true } : {}), ...concepts.unitFields.get(u.id),
    ...(u.eco === 'npm' ? { module_type: u.moduleType ?? null } : u.eco === 'pypi' ? { requires_python: u.requiresPython ?? null, manifest_kind: u.flavor } : { publish: u.publish ?? true }),
  }));

  // ---- per-store fields, all computed from the edges above ----
  const storeFields = {};
  const depStores = new Map(); const depByStores = new Map();
  for (const e of edges) if (e.type === 'depends_on') { const a = byId.get(e.from).store; const b = byId.get(e.to).store; if (a !== b) { add(depStores, a, b); add(depByStores, b, a); } }
  for (const store of storeSet) {
    const mine = unitsByStore.get(store) ?? [];
    const langs = langByStore.get(store) ?? [];
    storeFields[store] = {
      crates: mine.filter((u) => u.eco === 'crate').map((u) => u.id).sort(), npm_packages: mine.filter((u) => u.eco === 'npm').map((u) => u.id).sort(), pypi_packages: mine.filter((u) => u.eco === 'pypi').map((u) => u.id).sort(),
      depends_on_stores: [...(depStores.get(store) ?? [])].sort(), depended_on_by_stores: [...(depByStores.get(store) ?? [])].sort(),
      languages: langs, primary_language: langs[0]?.language ?? null, code_files: langs.reduce((n, l) => n + l.files, 0), doc_files: files[store]?.['#docs'] ?? 0,
      roles: [...new Set(storeRoles.get(store).map((r) => r.role))].sort(), ...concepts.storeFields.get(store),
    };
  }
  const countKind = (k) => units.filter((u) => u.eco === k).length;
  return {
    entities: [...unitEntities, ...languageEntities, ...roleEntities, ...concepts.entities, ...topicEntities, ...externalEntities],
    edges, storeFields,
    stats: {
      crates: countKind('crate'), npm_packages: countKind('npm'), pypi_packages: countKind('pypi'), languages: languageEntities.length, roles: roleEntities.length, topics: topicEntities.length, externals: externalEntities.length,
      crate_dependency_edges: edges.filter((e) => e.type === 'depends_on' && e.from.startsWith('crate:')).length, npm_dependency_edges: edges.filter((e) => e.type === 'depends_on' && e.from.startsWith('npm:')).length, pypi_dependency_edges: edges.filter((e) => e.type === 'depends_on' && e.from.startsWith('pypi:')).length,
      stores_with_crates: Object.values(storeFields).filter((f) => f.crates.length).length, stores_with_npm: Object.values(storeFields).filter((f) => f.npm_packages.length).length, stores_with_pypi: Object.values(storeFields).filter((f) => f.pypi_packages.length).length,
      domains: concepts.entities.filter((e) => e.kind === 'domain').length, usages: concepts.entities.filter((e) => e.kind === 'usage').length, complexity_levels: concepts.entities.filter((e) => e.kind === 'complexity').length, completeness_levels: concepts.entities.filter((e) => e.kind === 'completeness').length,
      applies_in_edges: edges.filter((e) => e.type === 'applies_in').length, used_as_edges: edges.filter((e) => e.type === 'used_as').length, rated_edges: edges.filter((e) => e.type === 'rated').length,
      same_as_edges: copies.links.length, names_held_by_several_stores: new Set(copies.links.map((l) => l.to)).size, unnamed_packages: units.filter((u) => u.unnamed).length,
      ambiguous_dependencies: ambiguous, external_dependencies: externalDeps, truncated_manifests: read.truncated, workspace_roots: read.workspaceRoots, unreadable_manifests: read.unreadable, ...stats,
    },
  };
}

/** The checks that belong to the code layer, shared by every ontology built with buildCodeLayer. Returns failure strings. */
export function checkCodeLayer(o) {
  const f = []; const fail = (m) => f.push(m);
  const R = new Map((o.records ?? []).map((r) => [r.id, r])); const E = new Map((o.entities ?? []).map((e) => [e.id, e]));
  const seen = new Set((o.edges ?? []).map((e) => `${e.type}|${e.from}|${e.to}`));
  const UNIT_KINDS = ['crate', 'npm', 'pypi'];
  const unitById = new Map((o.entities ?? []).filter((e) => UNIT_KINDS.includes(e.kind)).map((c) => [c.id, c]));
  const kindOf = (id) => E.get(id)?.kind ?? (R.has(id) ? 'store' : null);
  for (const c of unitById.values()) {
    if (c.kind === 'pypi' && !['pyproject', 'requirements'].includes(c.manifest_kind)) fail(`${c.id}: manifest_kind must be pyproject or requirements`);
    if (!R.has(c.store)) fail(`${c.id}: store ${c.store} is not a record`);
    if (!c.id.startsWith(`${c.kind}:${c.store}/`)) fail(`${c.id}: id does not start with its store`);
    if (!Array.isArray(c.external_deps) || c.external_deps.some((x) => typeof x !== 'string')) fail(`${c.id}: external_deps must be a list of names`);
    if (!seen.has(`part_of|${c.id}|${c.store}`)) fail(`${c.id}: no part_of edge to its store`);
  }
  for (const e of (o.entities ?? []).filter((x) => x.kind === 'role')) {
    const def = ROLES[e.name];
    if (!def) fail(`role ${e.id}: not in the role taxonomy`);
    else if (e.parent !== def.parent || e.about !== def.about) fail(`role ${e.id}: differs from the taxonomy`);
  }
  const add = (m, k, v) => (m.get(k) ?? m.set(k, new Set()).get(k)).add(v);
  const copyFrom = new Map();
  const expUnits = new Map(); const expDeps = new Map(); const expBy = new Map(); const expRoles = new Map(); const expLangs = new Map();
  for (const e of o.edges ?? []) {
    const fk = kindOf(e.from); const tk = kindOf(e.to);
    if (e.type === 'part_of') {
      if (!unitById.has(e.from) || unitById.get(e.from).store !== e.to) fail(`part_of ${e.from} -> ${e.to}: must run from a crate or package to its own store`);
      else add(expUnits, e.to, e.from);
    } else if (e.type === 'depends_on') {
      if (!unitById.has(e.from) || !unitById.has(e.to) || fk !== tk) { fail(`depends_on ${e.from} -> ${e.to}: both ends must be crates, or both npm packages`); continue; }
      if (e.from === e.to) fail(`depends_on ${e.from}: a unit cannot depend on itself`);
      if (!Array.isArray(e.scopes) || !e.scopes.length || e.scopes.some((x) => !SCOPES.includes(x))) fail(`depends_on ${e.from} -> ${e.to}: scopes`);
      if (!(e.resolution in RESOLUTIONS) || e.confidence !== RESOLUTIONS[e.resolution] || (fk !== 'crate' && e.resolution === 'path')) fail(`depends_on ${e.from} -> ${e.to}: resolution and confidence disagree`);
      if (unitById.get(e.to).manifest_kind === 'requirements') fail(`depends_on ${e.from} -> ${e.to}: a requirements.txt is an install list, not a package, so nothing can depend on it`);
      const a = unitById.get(e.from).store; const b = unitById.get(e.to).store;
      if (a !== b) { add(expDeps, a, b); add(expBy, b, a); }
    } else if (e.type === 'written_in') {
      if (fk !== 'store' || tk !== 'language') fail(`written_in ${e.from} -> ${e.to}: must run from a store to a language`);
      else if (!Number.isInteger(e.files) || e.files < 1 || typeof e.share !== 'number' || e.share < 0 || e.share > 1) fail(`written_in ${e.from} -> ${e.to}: files and share`);
      else (expLangs.get(e.from) ?? expLangs.set(e.from, []).get(e.from)).push({ language: e.to.slice('language:'.length), files: e.files, share: e.share });
    } else if (e.type === 'classified_as') {
      const scope = tk === 'role' ? ROLES[E.get(e.to).name]?.scope : null;
      if (!(fk === 'store' || unitById.has(e.from)) || tk !== 'role') fail(`classified_as ${e.from} -> ${e.to}: must run from a store, crate or package to a role`);
      else if (scope === 'unit' && fk === 'store') fail(`classified_as ${e.from} -> ${e.to}: ${e.to} applies to crates and packages, not to a store`);
      else if (scope === 'store' && fk !== 'store') fail(`classified_as ${e.from} -> ${e.to}: ${e.to} applies to a store, not to a crate or package`);
      else add(expRoles, e.from, e.to.slice('role:'.length));
      if (e.method !== 'rule' || typeof e.rule !== 'string' || !e.rule) fail(`classified_as ${e.from} -> ${e.to}: must name the rule that decided it`);
      if (unitById.get(e.from)?.manifest_kind === 'requirements' && ['library', 'application', 'cli'].includes(e.to.slice('role:'.length)) && e.confidence > 0.5) fail(`classified_as ${e.from} -> ${e.to}: a requirements.txt is an install list, so its role cannot be above 0.5`);
    } else if (e.type === 'tagged') {
      if (!unitById.has(e.from) || tk !== 'topic') fail(`tagged ${e.from} -> ${e.to}: must run from a crate or package to a topic`);
    } else if (e.type === 'uses') {
      if (!unitById.has(e.from) || tk !== 'external') fail(`uses ${e.from} -> ${e.to}: must run from a crate or package to an external dependency`);
      else if (E.get(e.to).ecosystem !== ECOSYSTEM[fk]) fail(`uses ${e.from} -> ${e.to}: ecosystem does not match`);
      if (!Array.isArray(e.scopes) || !e.scopes.length || e.scopes.some((x) => !SCOPES.includes(x))) fail(`uses ${e.from} -> ${e.to}: scopes`);
    } else if (e.type === 'same_as') {
      const a = unitById.get(e.from); const b = unitById.get(e.to);
      if (!a || !b || a.kind !== b.kind) { fail(`same_as ${e.from} -> ${e.to}: both ends must be crates, or both npm packages`); continue; }
      if (a.store === b.store) fail(`same_as ${e.from} -> ${e.to}: copies must be in different stores`);
      if (a.name.toLowerCase() !== b.name.toLowerCase()) fail(`same_as ${e.from} -> ${e.to}: copies must share a name`);
      if (!(e.match in COPY_MATCH) || e.confidence !== COPY_MATCH[e.match]) fail(`same_as ${e.from} -> ${e.to}: match and confidence disagree`);
      if (a.unnamed || b.unnamed || a.manifest_kind === 'requirements' || b.manifest_kind === 'requirements') fail(`same_as ${e.from} -> ${e.to}: a package with no name of its own is not a copy of anything`);
      add(copyFrom, e.from, e.to);
    } else if (e.type === 'is_a') {
      if (fk !== 'role' || tk !== 'role' || ROLES[E.get(e.from)?.name]?.parent !== E.get(e.to)?.name) fail(`is_a ${e.from} -> ${e.to}: does not match the role taxonomy`);
    }
  }
  for (const [from, tos] of copyFrom) {
    if (tos.size > 1) fail(`same_as ${from}: a copy points at one canonical copy, not ${tos.size}`);
    for (const to of tos) if (copyFrom.has(to)) fail(`same_as ${from} -> ${to}: the canonical copy cannot itself be a copy`);
  }
  for (const e of o.edges ?? []) if (e.type === 'depends_on' && e.resolution === 'copy-canonical' && copyFrom.has(e.to)) fail(`depends_on ${e.from} -> ${e.to}: copy-canonical must land on the canonical copy`);
  const same = (got, want) => Array.isArray(got) && JSON.stringify(got) === JSON.stringify([...(want ?? [])].sort());
  const unitsOf = (id, kind) => [...(expUnits.get(id) ?? [])].filter((u) => unitById.get(u).kind === kind);
  // record fields must agree with the edges (the edges are the single store)
  for (const r of o.records ?? []) {
    if (!same(r.crates, unitsOf(r.id, 'crate'))) fail(`${r.id}.crates disagrees with the part_of edges`);
    if (!same(r.npm_packages, unitsOf(r.id, 'npm'))) fail(`${r.id}.npm_packages disagrees with the part_of edges`);
    if (!same(r.pypi_packages, unitsOf(r.id, 'pypi'))) fail(`${r.id}.pypi_packages disagrees with the part_of edges`);
    if (!same(r.depends_on_stores, expDeps.get(r.id))) fail(`${r.id}.depends_on_stores disagrees with the depends_on edges`);
    if (!same(r.depended_on_by_stores, expBy.get(r.id))) fail(`${r.id}.depended_on_by_stores disagrees with the depends_on edges`);
    const langs = (expLangs.get(r.id) ?? []).sort((a, b) => b.files - a.files || (a.language < b.language ? -1 : 1));
    if (JSON.stringify(r.languages) !== JSON.stringify(langs)) fail(`${r.id}.languages disagrees with the written_in edges`);
    if (r.primary_language !== (langs[0]?.language ?? null)) fail(`${r.id}.primary_language disagrees with the written_in edges`);
    if (r.code_files !== langs.reduce((n, l) => n + l.files, 0)) fail(`${r.id}.code_files disagrees with the written_in edges`);
    if (!Number.isInteger(r.doc_files) || r.doc_files < 0) fail(`${r.id}.doc_files must be a count`);
    if (!same(r.roles, expRoles.get(r.id))) fail(`${r.id}.roles disagrees with the classified_as edges`);
  }
  for (const u of unitById.values()) if (!same(u.roles, expRoles.get(u.id))) fail(`${u.id}.roles disagrees with the classified_as edges`);
  const kindCount = (k) => (o.entities ?? []).filter((e) => e.kind === k).length;
  const edgeN = (type, prefix) => (o.edges ?? []).filter((e) => e.type === type && e.from.startsWith(prefix)).length;
  for (const [key, want] of [['crates', kindCount('crate')], ['npm_packages', kindCount('npm')], ['pypi_packages', kindCount('pypi')], ['languages', kindCount('language')], ['roles', kindCount('role')], ['topics', kindCount('topic')], ['externals', kindCount('external')],
    ['same_as_edges', (o.edges ?? []).filter((e) => e.type === 'same_as').length], ['unnamed_packages', (o.entities ?? []).filter((e) => e.unnamed).length],
    ['crate_dependency_edges', edgeN('depends_on', 'crate:')], ['npm_dependency_edges', edgeN('depends_on', 'npm:')], ['pypi_dependency_edges', edgeN('depends_on', 'pypi:')],
    ['stores_with_crates', (o.records ?? []).filter((r) => r.crates?.length).length], ['stores_with_npm', (o.records ?? []).filter((r) => r.npm_packages?.length).length], ['stores_with_pypi', (o.records ?? []).filter((r) => r.pypi_packages?.length).length]]) {
    if (o.stats?.[key] !== want) fail(`stats.${key} is ${o.stats?.[key]}, the data says ${want}`);
  }
  return f.concat(checkConcepts(o));
}
