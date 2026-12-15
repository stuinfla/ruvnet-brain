#!/usr/bin/env node
// scripts/ontology.mjs — the public brain's ontology: build it, check it, ask it. ADR-111.
//
//   node scripts/ontology.mjs build [--source SOURCE.json] [--corpus DIR] [--kb DIR] [--out FILE] [--no-crates]
//   node scripts/ontology.mjs check [FILE]
//   node scripts/ontology.mjs query find <text> | store <name> | crate <name> | npm <name> | pypi <name> | role|language|topic|domain|usage|complexity|completeness <name> | package <name> | neighbors <id>  [--json]
//
// The ontology is DERIVED, never hand-edited. It reads the corpus receipt (SOURCE.json: one entry per
// public store), the tracked kb/ metadata and the Cargo.toml, package.json, pyproject.toml and requirements.txt files held in the installed corpus, and writes
// ontology/ontology.public.json. Rebuilding from the same inputs gives the same bytes. Stores named in
// kb/PRIVATE-STORES.json are never read.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCodeLayer, checkCodeLayer, label, MIN_EXTERNAL_UNITS, MIN_TOPIC_UNITS } from './ontology-layer.mjs';
import { pep503, readCorpus } from './ontology-manifests.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_OUT = path.join(ROOT, 'ontology', 'ontology.public.json');
export const SCHEMA_VERSION = '1.2';
export const EDGE_TYPES = ['built_from', 'owned_by', 'publishes', 'alias_of', 'part_of', 'depends_on', 'written_in', 'classified_as', 'tagged', 'uses', 'is_a', 'same_as', 'applies_in', 'used_as', 'rated'];
export const ENTITY_KINDS = ['repo', 'owner', 'package', 'alias', 'crate', 'npm', 'pypi', 'language', 'role', 'topic', 'external', 'domain', 'usage', 'complexity', 'completeness'];
const UNIT_KINDS = ['crate', 'npm', 'pypi'];
const UNIT_LABEL = { crate: 'crate', npm: 'npm package', pypi: 'Python package' };
/** Two names of one unit are the same when they match as written, or (a Python package) by PEP 503. */
const sameName = (kind, a, b) => a === b || (kind === 'pypi' && pep503(a) === pep503(b));

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const readOpt = (p) => { try { return readJson(p); } catch { return null; } };
const sha256 = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const GH = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/;

/** The stores the fence lets through: the only ones whose manifests may be read. */
export function publicStoreNames({ source, kb }) {
  const priv = new Set((kb.privateStores?.privateStores ?? []).map((s) => String(s).toLowerCase()));
  if (!Array.isArray(kb.privateStores?.privateStores)) throw new Error('kb/PRIVATE-STORES.json has no privateStores array; refusing to build without the fence');
  const raw = source.stores;
  return (Array.isArray(raw) ? raw.map((s) => s.kbName ?? s.name) : Object.keys(raw)).sort().filter((n) => !priv.has(n.toLowerCase()));
}

/** Pure: build the ontology from already-loaded inputs. No file or clock access, so tests can feed fixtures. */
export function buildOntology({ source, kb, sourceSha256 = null, manifests = [], files = {}, entries = {}, paths = {} }) {
  const priv = new Set((kb.privateStores?.privateStores ?? []).map((s) => String(s).toLowerCase()));
  if (!Array.isArray(kb.privateStores?.privateStores)) throw new Error('kb/PRIVATE-STORES.json has no privateStores array; refusing to build without the fence');
  const rawStores = source.stores;
  const names = (Array.isArray(rawStores) ? rawStores.map((s) => s.kbName ?? s.name) : Object.keys(rawStores)).sort();
  const entry = (n) => (Array.isArray(rawStores) ? rawStores.find((s) => (s.kbName ?? s.name) === n) : rawStores[n]);
  const stores = names.filter((n) => !priv.has(n.toLowerCase()));
  const excludedPrivate = names.length - stores.length;
  const storeSet = new Set(stores);

  const derived = new Set((kb.publicStoreClasses?.derived ?? []).map((d) => d.store));
  const extRepo = new Map((kb.externalSources?.sources ?? []).map((s) => [s.store, s.repository]));
  const ents = new Map(); // id -> entity
  const edges = [];
  const edge = (from, to, type, evidence) => edges.push({ from, to, type, status: 'resolved', confidence: 1, confidence_label: 'high', declared_by: [evidence.file], evidence: [evidence.note] });
  const ent = (id, kind, extra = {}) => { if (!ents.has(id)) ents.set(id, { id, kind, ...extra }); return ents.get(id); };

  const pkgByStore = new Map();
  for (const [pkg, store] of Object.entries(kb.packageOwners ?? {})) {
    if (pkg === '//' || !storeSet.has(store)) continue;
    (pkgByStore.get(store) ?? pkgByStore.set(store, []).get(store)).push(pkg);
  }
  const aliasByStore = new Map();
  const skippedAliases = [];
  let privateAliasGroupsDropped = 0; // counted, never named: the ontology must not mention a private store
  for (const [target, list] of Object.entries(kb.repoAliases ?? {})) {
    if (priv.has(target.toLowerCase())) { privateAliasGroupsDropped++; continue; }
    if (!storeSet.has(target)) { skippedAliases.push({ target, aliases: list.length, reason: 'target is not a store in this corpus' }); continue; }
    aliasByStore.set(target, list);
  }
  const capByStore = new Map(Object.entries(kb.capability ?? {}).filter(([r]) => storeSet.has(r)).map(([r, d]) => [r, (d.questions ?? []).map((q) => ({ question: q.q, truth: q.truth })).sort((a, b) => a.question.localeCompare(b.question))]));
  const topicsByStore = new Map(Object.entries(kb.l2Topics ?? {}).filter(([r]) => storeSet.has(r)).map(([r, l]) => [r, l.map((t) => ({ slug: t.slug, question: t.q })).sort((a, b) => a.slug.localeCompare(b.slug))]));

  const records = stores.map((name) => {
    const s = entry(name);
    const m = GH.exec(s.sourceRepo ?? '');
    const repoId = m ? `${m[1]}/${m[2]}` : (extRepo.get(name) ?? null);
    const [owner] = repoId ? repoId.split('/') : [null];
    // a local checkout path (file://...) is a fact about one machine, not about the project: never published
    const origin = m ? 'github' : (repoId ? 'github' : 'local-checkout');
    const rec = {
      id: name, kind: 'store', store_class: derived.has(name) ? 'derived' : 'source',
      source_repo: repoId, source_origin: origin, owner, source_commit: s.sourceCommit ?? null,
      content_origin: s.contentOrigin ?? null, built_utc: s.builtUtc ?? null,
      packages: (pkgByStore.get(name) ?? []).sort(),
      aliases: [...new Set((aliasByStore.get(name) ?? []).map((a) => a.toLowerCase()))].sort(),
      capabilities: capByStore.get(name) ?? [], topics: topicsByStore.get(name) ?? [],
    };
    const ev = { file: 'SOURCE.json', note: `SOURCE.json stores.${name}.sourceRepo` };
    if (repoId) {
      ent(`repo:${repoId}`, 'repo', { name: repoId, owner });
      ent(`owner:${owner}`, 'owner', { name: owner });
      edge(name, `repo:${repoId}`, 'built_from', { ...ev, note: `${ev.note}${m ? '' : ' (from kb/external-sources.json)'}` });
      edge(`repo:${repoId}`, `owner:${owner}`, 'owned_by', { file: 'SOURCE.json', note: 'owner is the first path segment of the repository' });
    }
    for (const pkg of rec.packages) { ent(`package:${pkg}`, 'package', { name: pkg, wildcard: pkg.endsWith('/*') }); edge(name, `package:${pkg}`, 'publishes', { file: 'kb/package-owners.json', note: `package-owners.json maps ${pkg} to ${name}` }); }
    const seen = new Map();
    for (const a of aliasByStore.get(name) ?? []) { const k = a.toLowerCase(); (seen.get(k) ?? seen.set(k, []).get(k)).push(a); }
    for (const [k, variants] of [...seen].sort()) { ent(`alias:${k}`, 'alias', { name: k, variants: [...new Set(variants)].sort() }); edge(`alias:${k}`, name, 'alias_of', { file: 'kb/repo-aliases.json', note: `repo-aliases.json lists ${variants[0]} under ${name}` }); }
    return rec;
  });

  // repos with no corpus at all: kept so a question about them can be answered "skipped, and why"
  for (const [name, v] of Object.entries(kb.noCorpusRepos ?? {})) {
    if (name === '//' || priv.has(name.toLowerCase()) || storeSet.has(name)) continue;
    const m = /repos\/([^/]+)\/([^/]+)\//.exec(v.evidence?.method ?? '');
    if (!m) continue;
    const id = `repo:${m[1]}/${m[2]}`;
    ent(id, 'repo', { name: `${m[1]}/${m[2]}`, owner: m[1], no_corpus: { reason: v.reason, pushed_at: v.pushedAt ?? null } });
    ent(`owner:${m[1]}`, 'owner', { name: m[1] });
    edge(id, `owner:${m[1]}`, 'owned_by', { file: 'kb/no-corpus-repos.json', note: 'owner from the recorded GitHub tree request' });
  }

  // the code layer: crates and npm packages are the units that depend on other things, so store-to-store ties
  // are derived from them; languages, roles, topics and shared dependencies hang off the same units
  const layer = buildCodeLayer({ manifests, files, entries, paths, stores: storeSet, privateNames: [...priv] });
  for (const e of layer.entities) ents.set(e.id, e);
  edges.push(...layer.edges);
  for (const r of records) Object.assign(r, layer.storeFields[r.id]);

  const entities = [...ents.values()].sort((a, b) => a.id.localeCompare(b.id));
  const sortedEdges = edges.sort((a, b) => (a.from + a.to + a.type).localeCompare(b.from + b.to + b.type));
  return {
    schema_version: SCHEMA_VERSION,
    kind: 'ruvnet-brain-public-ontology',
    source: { brain_version: source.brainVersion ?? null, release_tag: source.releaseTag ?? null, corpus_built_utc: source.builtUtc ?? null, source_sha256: sourceSha256, stores_read: names.length, private_stores_excluded: excludedPrivate, manifests_read: manifests.filter((m) => storeSet.has(m.store)).length },
    conventions: {
      join_key: 'A store id is the stable key other brains join on: a record id here equals `public_store` in a downstream ontology.',
      confidence: 'numeric 0..1; label: >=0.8 high, >=0.65 medium, else low. Edges read from a tracked file are 1.0. A depends_on edge is 1.0 when a Cargo path dependency lands on a crate in the same store, 0.9 when a name is held once in the same store, 0.65 when it is held once in the whole corpus. A name held in several places is counted as ambiguous and gets no edge. A role (classified_as) is an inference by a named rule and carries that rule and its evidence; a manifest cut short caps it at 0.5.',
      edge_endpoints: 'a store id, or <kind>:<name> for repo, owner, package, alias, language, role, topic. A crate is crate:<store>/<name>, an npm package npm:<store>/<name> and a Python package pypi:<store>/<name> (with @<dir> when a store holds the name twice). A shared dependency is external:<crates|npm>/<name>.',
      units: `Crates, npm packages and Python packages come from the Cargo.toml, package.json, pyproject.toml and requirements.txt passages of the installed corpus. A requirements.txt names no package, so its unit is named after its directory, takes lower-confidence roles, and cannot be the target of a dependency; one beside a pyproject.toml that names a package is merged into that package. Python names are matched by PEP 503 normalisation. A manifest longer than one passage is scanned from its first passage only and marked manifest_truncated, so its dependency list is a lower bound. Dependencies on things the corpus does not hold are listed by name on the unit (external_deps); a dependency used by at least ${MIN_EXTERNAL_UNITS} units also becomes an external node, and a keyword carried by at least ${MIN_TOPIC_UNITS} units becomes a topic.`,
      languages: 'written_in counts indexed FILES per language, by extension (documents are counted apart, as doc_files). It is not lines of code, and it covers what the corpus indexed, which is not always every file.',
      concepts: 'domain, usage, complexity and completeness are fixed tables in scripts/ontology-concepts.mjs. applies_in (to a domain) comes from whole words in keywords, name and description and from well-known dependencies; used_as from roles, dependencies and dependents; rated from the indexed file list (complexity: source files, tests and examples apart) and from signs of finish (completeness). They are indicators of what the corpus can see, not verdicts on quality; a unit with no source indexed has no complexity. Each edge names its rule and what it measured.',
      roles: 'Roles are inferred by rules in scripts/ontology-roles.mjs from manifests and file mixes, never curated. A unit is a library, application, cli, binding, proc-macro, benchmark, example, test-support or experiment (a Python package is a cli, application or library); a store may also be a monorepo, framework or content. Each classified_as edge names its rule and evidence.',
      derived: 'Generated by scripts/ontology.mjs. Do not edit; fix the input file and rebuild.',
      privacy: 'Stores in kb/PRIVATE-STORES.json are never read. Paths on a developer machine are never written; such a store gets source_origin local-checkout and no source_repo.',
    },
    stats: { stores: records.length, entities: entities.length, edges: sortedEdges.length, skipped_alias_groups: skippedAliases.length, private_alias_groups_dropped: privateAliasGroupsDropped, ...layer.stats },
    records, entities, edges: sortedEdges, skipped: { aliases: skippedAliases },
  };
}

/** Stable text form: records pretty-printed, one entity or edge per line (the file is big, and a diff is readable per line). */
export function serialize(o) {
  const compact = new Set(['entities', 'edges']);
  const parts = Object.entries(o).map(([k, v]) => (compact.has(k) ? `${JSON.stringify(k)}: [\n${v.map((x) => ` ${JSON.stringify(x)}`).join(',\n')}\n]` : `${JSON.stringify(k)}: ${JSON.stringify(v, null, 1)}`));
  return `{\n${parts.join(',\n')}\n}\n`;
}

/** Read the tracked kb/ metadata (the files are optional; a missing one just yields fewer facts). */
export function loadKb(kbDir) {
  const j = (f) => readOpt(path.join(kbDir, f));
  const byRepo = (prefix) => Object.fromEntries(fs.existsSync(kbDir) ? fs.readdirSync(kbDir).filter((f) => f.startsWith(prefix) && f.endsWith('.json')).sort().map((f) => [f.slice(prefix.length, -5), readJson(path.join(kbDir, f))]) : []);
  const cap = byRepo('capability.');
  // Stores whose source repository turned out not to be public (scripts/ontology-visibility.mjs) are fenced out of the
  // ontology too, without changing what the corpus build reads from kb/PRIVATE-STORES.json.
  const fenced = j('PRIVATE-STORES.json');
  const extra = readOpt(path.join(kbDir, '..', 'ontology', 'excluded-stores.json'))?.stores;
  const privateStores = fenced && Array.isArray(fenced.privateStores) && Array.isArray(extra) ? { ...fenced, privateStores: [...new Set([...fenced.privateStores, ...extra])] } : fenced;
  return {
    privateStores, publicStoreClasses: j('public-store-classes.json'), externalSources: j('external-sources.json'),
    packageOwners: j('package-owners.json'), repoAliases: j('repo-aliases.json'), noCorpusRepos: j('no-corpus-repos.json'),
    capability: Object.fromEntries(Object.entries(cap).map(([k, v]) => [v.repo ?? k, v])), l2Topics: byRepo('l2-topics.'),
  };
}

/** Returns an array of failure strings (empty = valid). `privateStores` is optional extra input for the fence check. */
export function checkOntology(o, { privateStores = [] } = {}) {
  const f = [];
  const fail = (m) => f.push(m);
  if (o.schema_version !== SCHEMA_VERSION) fail(`schema_version ${o.schema_version} != ${SCHEMA_VERSION}`);
  const R = new Map((o.records ?? []).map((r) => [r.id, r]));
  const E = new Map((o.entities ?? []).map((e) => [e.id, e]));
  if (R.size !== (o.records ?? []).length) fail('duplicate store ids');
  if (E.size !== (o.entities ?? []).length) fail('duplicate entity ids');
  for (const id of R.keys()) if (E.has(id)) fail(`id ${id} is both a store and an entity`);
  const priv = new Set(privateStores.map((s) => s.toLowerCase()));
  const text = JSON.stringify(o);
  // a private store name must not appear anywhere (ids, aliases, notes), not just as a record id
  for (const p of priv) if (new RegExp(`(^|[^A-Za-z0-9_-])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9_-])`, 'i').test(text)) fail('a private store name is present in the ontology');
  if (/file:\/\//.test(text) || /\/Users\//.test(text)) fail('a local file path leaked into the ontology');
  for (const e of o.entities ?? []) {
    if (!ENTITY_KINDS.includes(e.kind)) fail(`entity ${e.id}: bad kind ${e.kind}`);
    if (!e.id.startsWith(`${e.kind}:`)) fail(`entity ${e.id}: id must start with "${e.kind}:"`);
  }
  const ok = (x) => R.has(x) || E.has(x);
  const seen = new Set();
  const out = new Map(), inn = new Map();
  for (const e of o.edges ?? []) {
    if (!EDGE_TYPES.includes(e.type)) fail(`edge ${e.from} -> ${e.to}: bad type ${e.type}`);
    if (!ok(e.from) || !ok(e.to)) fail(`edge ${e.from} -> ${e.to}: endpoint does not resolve`);
    if (typeof e.confidence !== 'number' || e.confidence < 0 || e.confidence > 1 || e.confidence_label !== label(e.confidence)) fail(`edge ${e.from} -> ${e.to}: confidence/label`);
    if (!e.declared_by?.length || !e.evidence?.length) fail(`edge ${e.from} -> ${e.to}: no provenance`);
    const k = `${e.type}|${e.from}|${e.to}`;
    if (seen.has(k)) fail(`duplicate edge ${k}`); seen.add(k);
    (out.get(e.from) ?? out.set(e.from, []).get(e.from)).push(e);
    (inn.get(e.to) ?? inn.set(e.to, []).get(e.to)).push(e);
  }
  f.push(...checkCodeLayer(o));
  // record fields must agree with the edges (the edges are the single store)
  for (const r of o.records ?? []) {
    const has = (type, to) => seen.has(`${type}|${r.id}|${to}`);
    for (const p of r.packages) if (!has('publishes', `package:${p}`)) fail(`${r.id}.packages ${p}: no publishes edge`);
    for (const a of r.aliases) if (!seen.has(`alias_of|alias:${a}|${r.id}`)) fail(`${r.id}.aliases ${a}: no alias_of edge`);
    if (r.source_repo && !has('built_from', `repo:${r.source_repo}`)) fail(`${r.id}: source_repo ${r.source_repo} has no built_from edge`);
    if (!r.source_repo && (out.get(r.id) ?? []).some((e) => e.type === 'built_from')) fail(`${r.id}: built_from edge but no source_repo`);
    if (!['source', 'derived'].includes(r.store_class)) fail(`${r.id}: store_class ${r.store_class}`);
    if (!['github', 'local-checkout'].includes(r.source_origin)) fail(`${r.id}: source_origin ${r.source_origin}`);
    for (const c of r.capabilities) if (!['yes', 'no'].includes(c.truth)) fail(`${r.id}: capability truth ${c.truth}`);
  }
  const edgeCount = { publishes: 0, alias_of: 0 };
  for (const e of o.edges ?? []) if (e.type in edgeCount) edgeCount[e.type]++;
  if (edgeCount.publishes !== (o.records ?? []).reduce((n, r) => n + r.packages.length, 0)) fail('publishes edges and record.packages disagree in number');
  if (edgeCount.alias_of !== (o.records ?? []).reduce((n, r) => n + r.aliases.length, 0)) fail('alias_of edges and record.aliases disagree in number');
  for (const e of o.entities ?? []) if (!(inn.get(e.id)?.length || out.get(e.id)?.length)) fail(`entity ${e.id} is in no edge`);
  if (o.stats?.stores !== (o.records ?? []).length || o.stats?.edges !== (o.edges ?? []).length || o.stats?.entities !== (o.entities ?? []).length) fail('stats do not match the arrays');
  return f;
}

// ---- query (what an agent calls) ----
const glob = (pat, name) => (pat.endsWith('/*') ? name.startsWith(pat.slice(0, -1)) : pat === name);
export function describe(o, id) {
  const rec = (o.records ?? []).find((r) => r.id === id) ?? (o.entities ?? []).find((e) => e.id === id) ?? null;
  if (!rec) return null;
  return { ...rec, edges: o.edges.filter((e) => e.from === id || e.to === id).map((e) => ({ type: e.type, from: e.from, to: e.to })) };
}
export function neighbors(o, id) { return [...new Set(o.edges.filter((e) => e.from === id || e.to === id).map((e) => (e.from === id ? e.to : e.from)))].sort(); }
/** Owner store of an npm package: an exact entry wins over an @scope/* wildcard (same rule as kb/package-owners.json). */
export function packageOwner(o, name) {
  const hits = (o.records ?? []).flatMap((r) => r.packages.filter((p) => glob(p, name)).map((p) => ({ store: r.id, via: p })));
  return hits.find((h) => h.via === name) ?? hits[0] ?? null;
}
export function find(o, text) {
  const q = String(text).trim().toLowerCase();
  if (!q) return [];
  const out = [];
  for (const r of o.records ?? []) {
    if (r.id.toLowerCase() === q) out.push({ rank: 0, id: r.id, why: 'store id' });
    else if (r.aliases.includes(q)) out.push({ rank: 0, id: r.id, why: `alias ${q}` });
    else if (r.packages.some((p) => glob(p, text.trim()))) out.push({ rank: 1, id: r.id, why: `publishes ${r.packages.find((p) => glob(p, text.trim()))}` });
    else if ((r.source_repo ?? '').toLowerCase() === q) out.push({ rank: 1, id: r.id, why: 'source repo' });
    else if (r.id.toLowerCase().includes(q)) out.push({ rank: 2, id: r.id, why: 'store name contains' });
    else {
      const c = r.capabilities.find((x) => x.question.toLowerCase().includes(q)) ?? r.topics.find((x) => x.question.toLowerCase().includes(q));
      if (c) out.push({ rank: 3, id: r.id, why: `mentions: ${c.question}` });
    }
  }
  // everything else is findable by name too, so `find ruvnet` shows the store, the repo and the owner
  const base = (n) => n.toLowerCase().split('/').pop();
  let unitHits = 0;
  for (const e of o.entities ?? []) {
    const n = e.name.toLowerCase();
    if (e.kind === 'owner' && n === q) out.push({ rank: 1, id: e.id, why: 'owner' });
    else if (e.kind === 'repo' && (n === q || base(e.name) === q)) out.push({ rank: 1, id: e.id, why: 'repo' });
    else if (UNIT_KINDS.includes(e.kind) && sameName(e.kind, n, q)) out.push({ rank: 1, id: e.id, why: `${UNIT_LABEL[e.kind]} in ${e.store}` });
    else if (UNIT_KINDS.includes(e.kind) && n.includes(q) && unitHits < 20) { unitHits++; out.push({ rank: 3, id: e.id, why: `${UNIT_LABEL[e.kind]} in ${e.store}, name contains` }); }
    else if (['language', 'role', 'topic', 'external', 'domain', 'usage', 'complexity', 'completeness'].includes(e.kind) && n === q) out.push({ rank: 1, id: e.id, why: e.kind });
  }
  return out.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id)).map(({ rank, ...x }) => x);
}
/** Every crate, npm package or Python package with this name (a name can live in several stores): what it is, what it needs, what needs it. */
export function unitInfo(o, name, kind = null) {
  const q = String(name).trim().toLowerCase();
  const units = (o.entities ?? []).filter((e) => (kind ? e.kind === kind : UNIT_KINDS.includes(e.kind)) && (sameName(e.kind, e.name.toLowerCase(), q) || e.id.toLowerCase() === q));
  if (!units.length) return null;
  const byId = new Map((o.entities ?? []).map((c) => [c.id, c]));
  const links = (id, dir) => o.edges.filter((e) => e.type === 'depends_on' && e[dir === 'out' ? 'from' : 'to'] === id).map((e) => { const other = dir === 'out' ? e.to : e.from; return { unit: other, store: byId.get(other).store, scopes: e.scopes, resolution: e.resolution }; });
  const targets = (id, type) => o.edges.filter((e) => e.type === type && e.from === id).map((e) => e.to.replace(/^[a-z]+:/, ''));
  return units.map((c) => ({
    id: c.id, kind: c.kind, store: c.store, dir: c.dir, version: c.version, description: c.description, manifest_truncated: c.manifest_truncated,
    ...(c.kind === 'pypi' ? { manifest_kind: c.manifest_kind, requires_python: c.requires_python } : {}),
    roles: c.roles, topics: targets(c.id, 'tagged'), shared_dependencies: targets(c.id, 'uses'),
    depends_on: links(c.id, 'out'), depended_on_by: links(c.id, 'in'), external_deps: c.external_deps,
  }));
}
export const crateInfo = (o, name) => unitInfo(o, name, 'crate');
/** Everything that points at a language, role, topic or shared dependency, grouped by what it is. */
export function members(o, name) {
  const q = String(name).trim().toLowerCase();
  const target = (o.entities ?? []).filter((e) => ['language', 'role', 'topic', 'external', 'domain', 'usage', 'complexity', 'completeness'].includes(e.kind) && (e.name.toLowerCase() === q || e.id.toLowerCase() === q));
  if (!target.length) return null;
  return target.map((t) => {
    const into = o.edges.filter((e) => e.to === t.id && e.type !== 'is_a');
    const kids = o.edges.filter((e) => e.to === t.id && e.type === 'is_a').map((e) => e.from);
    const group = {};
    for (const e of into) { const k = (o.records ?? []).some((r) => r.id === e.from) ? 'stores' : { crate: 'crates', npm: 'npm_packages', pypi: 'pypi_packages' }[e.from.split(':')[0]]; (group[k] ??= []).push(e.from); }
    for (const v of Object.values(group)) v.sort();
    return { id: t.id, kind: t.kind, about: t.about ?? null, kinds_of_it: kids.sort(), ...group };
  });
}

// ---- CLI ----
function arg(name, dflt) { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; }
const VALUE_FLAGS = new Set(['--source', '--corpus', '--kb', '--out']);
function positionals() {
  const a = process.argv.slice(2);
  const out = [];
  for (let i = 0; i < a.length; i++) { if (VALUE_FLAGS.has(a[i])) { i++; continue; } if (!a[i].startsWith('--')) out.push(a[i]); }
  return out;
}
async function main() {
  const [cmd, ...rest] = positionals();
  const json = process.argv.includes('--json');
  if (cmd === 'build') {
    const sourcePath = arg('--source', path.join(os.homedir(), '.cache', 'ruvnet-brain', 'kb', 'SOURCE.json'));
    const kbDir = arg('--kb', path.join(ROOT, 'kb'));
    const out = arg('--out', DEFAULT_OUT);
    if (!fs.existsSync(sourcePath)) { console.error(`no corpus receipt at ${sourcePath}; pass --source <SOURCE.json> (it must list stores)`); process.exit(2); }
    const source = readJson(sourcePath);
    if (!source.stores) { console.error(`${sourcePath} has no "stores" entry; use the SOURCE.json from an installed corpus`); process.exit(2); }
    const kb = loadKb(kbDir);
    // manifests come from the installed corpus, only for stores the fence lets through
    const corpusDir = arg('--corpus', path.dirname(sourcePath));
    if (!process.argv.includes('--no-crates') && !fs.existsSync(corpusDir)) { console.error(`no corpus at ${corpusDir}; pass --corpus <dir> or --no-crates`); process.exit(2); }
    const { manifests, files, entries, paths } = process.argv.includes('--no-crates') ? { manifests: [], files: {}, entries: {}, paths: {} } : await readCorpus(corpusDir, publicStoreNames({ source, kb }));
    const o = buildOntology({ source, kb, sourceSha256: sha256(sourcePath), manifests, files, entries, paths });
    const problems = checkOntology(o, { privateStores: kb.privateStores.privateStores });
    if (problems.length) { console.error(`refusing to write: ${problems.length} problem(s)\n  ${problems.slice(0, 20).join('\n  ')}`); process.exit(1); }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, serialize(o));
    console.log(`wrote ${path.relative(ROOT, out)}: ${o.stats.stores} stores, ${o.stats.crates} crates, ${o.stats.npm_packages} npm packages, ${o.stats.pypi_packages} Python packages, ${o.stats.entities} entities, ${o.stats.edges} edges (corpus ${o.source.release_tag}, ${o.source.private_stores_excluded} private excluded)`);
    return;
  }
  const file = cmd === 'check' ? (rest[0] ?? DEFAULT_OUT) : DEFAULT_OUT;
  if (!fs.existsSync(file)) { console.error(`no ontology at ${file}; run: node scripts/ontology.mjs build`); process.exit(2); }
  const o = readJson(file);
  if (cmd === 'check') {
    const priv = loadKb(path.join(ROOT, 'kb')).privateStores?.privateStores ?? [];
    const p = checkOntology(o, { privateStores: priv });
    if (p.length) { console.log(`FAIL ${p.length}\n  ${p.slice(0, 40).join('\n  ')}`); process.exit(1); }
    console.log(`OK: ${o.stats.stores} stores, ${o.stats.crates} crates, ${o.stats.npm_packages} npm packages, ${o.stats.pypi_packages} Python packages, ${o.stats.entities} entities, ${o.stats.edges} edges (corpus ${o.source.release_tag})`);
    return;
  }
  if (cmd === 'query') {
    const [sub, ...tail] = rest;
    const val = tail.join(' ');
    let res;
    if (sub === 'find') res = find(o, val);
    else if (sub === 'store' || sub === 'neighbors' || sub === 'describe') res = sub === 'neighbors' ? neighbors(o, val) : describe(o, val);
    else if (sub === 'package') res = packageOwner(o, val);
    else if (sub === 'crate') res = unitInfo(o, val, 'crate');
    else if (sub === 'npm') res = unitInfo(o, val, 'npm');
    else if (sub === 'pypi') res = unitInfo(o, val, 'pypi');
    else if (sub === 'unit') res = unitInfo(o, val);
    else if (['role', 'language', 'topic', 'external', 'domain', 'usage', 'complexity', 'completeness', 'members'].includes(sub)) res = members(o, val);
    else { console.error('usage: query find <text> | store <name> | crate <name> | npm <name> | pypi <name> | role|language|topic|external|domain|usage|complexity|completeness <name> | package <npm name> | neighbors <id>  [--json]'); process.exit(2); }
    if (res === null || (Array.isArray(res) && !res.length)) { console.log(json ? 'null' : `no match for "${val}"`); process.exit(1); }
    console.log(json || typeof res !== 'object' ? JSON.stringify(res, null, 1) : Array.isArray(res) ? res.map((x) => (x.why ? `${x.id}\t${x.why}` : typeof x === 'string' ? x : JSON.stringify(x, null, 1))).join('\n') : JSON.stringify(res, null, 1));
    return;
  }
  console.error('usage: node scripts/ontology.mjs build | check [FILE] | query <find|store|crate|npm|pypi|unit|role|language|topic|external|package|neighbors> <value> [--json]');
  process.exit(2);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
