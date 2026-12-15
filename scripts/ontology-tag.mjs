#!/usr/bin/env node
// scripts/ontology-tag.mjs — put the ontology onto the search index's chunks (ADR-111).
//
//   node scripts/ontology-tag.mjs --store ruvector --out DIR [--ontology FILE] [--corpus DIR]
//   node scripts/ontology-tag.mjs --all --out DIR
//   node scripts/ontology-tag.mjs --check TAGGED.meta.tagged.json [--ontology FILE]
//
// A search store (<store>.meta.json) lists every chunk with its path and kind. The ontology knows which
// crate or package owns each directory. This joins the two: each chunk whose path sits inside a unit's
// directory gets that unit's id and roles. Nothing is embedded again, so the vectors and the .rvf file
// are untouched; only a copy of the meta file gains two fields per chunk.
//
// It never writes into the corpus it reads: --out is required and may not be inside --corpus.
//
// The output says what it was built from, so a consumer can tell when it has gone stale:
//   ontology.tag_format        2; changes when the shape of a tag changes
//   ontology.ontology_schema   the schema_version of the ontology that was used
//   ontology.ontology_sha256   SHA-256 of that ontology file, byte for byte
//   ontology.corpus            brain_version, release_tag and source_sha256 of the corpus the ontology was read from
//   ontology.meta_sha256       SHA-256 of the meta.json that was tagged
// A chunk inside a unit that is a copy of another store's unit (same_as) also carries `canonical`, the id of the
// canonical copy, so a search can fold hits from vendored copies into one.
// checkTags() compares a tagged file with an ontology and lists what no longer agrees.
//
// roleRank() is a proposal for a search worker, not wired into search: it moves hits from examples,
// experiments, benchmarks and test support behind the rest, keeping each group's own order.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TAG_FORMAT = 2; // 2: a chunk also carries the domains and usages of the unit that owns it
const sha256 = (x) => createHash('sha256').update(x).digest('hex');
const UNIT_KINDS = ['crate', 'npm', 'pypi'];
export const DEMOTED_ROLES = ['example', 'experiment', 'benchmark', 'test-support'];

/** The units of one store that have a directory, deepest first so a nested unit wins over its parent. */
/** copy unit id -> canonical unit id, from the same_as edges. */
export function canonicalMap(ontology) {
  return new Map(ontology.edges.filter((e) => e.type === 'same_as').map((e) => [e.from, e.to]));
}

export function unitsOf(ontology, store) {
  return ontology.entities
    .filter((e) => UNIT_KINDS.includes(e.kind) && e.store === store && e.dir)
    .sort((a, b) => b.dir.length - a.dir.length || (a.id < b.id ? -1 : 1));
}

/** The unit whose directory holds this path, or null. A unit at the repo root (no dir) owns nothing here. */
export function ownerOf(units, filePath) {
  return units.find((u) => filePath === u.dir || filePath.startsWith(`${u.dir}/`)) ?? null;
}

/**
 * A copy of a store's meta with `unit`, `roles`, `domains` and `usages` added to each chunk that sits inside a unit, and an
 * `ontology` block saying what it was built from. `from` carries the file hashes the caller computed.
 */
export function tagMeta(meta, ontology, store, from = {}) {
  const units = unitsOf(ontology, store);
  const canon = canonicalMap(ontology);
  const entries = {};
  let tagged = 0;
  for (const [id, v] of Object.entries(meta.entries ?? {})) {
    const u = ownerOf(units, v.path);
    if (u) { entries[id] = { ...v, unit: u.id, roles: u.roles ?? [], domains: u.domains ?? [], usages: u.usages ?? [], ...(canon.has(u.id) ? { canonical: canon.get(u.id) } : {}) }; tagged++; } else entries[id] = { ...v };
  }
  const total = Object.keys(entries).length;
  const src = ontology.source ?? {};
  return {
    ...meta, entries,
    ontology: {
      tag_format: TAG_FORMAT, store, units: units.length, tagged, total, ontology_schema: ontology.schema_version,
      ontology_sha256: from.ontologySha256 ?? null, meta_sha256: from.metaSha256 ?? null,
      corpus: { brain_version: src.brain_version ?? null, release_tag: src.release_tag ?? null, source_sha256: src.source_sha256 ?? null },
    },
  };
}

/** What no longer agrees between a tagged meta and an ontology. An empty list means the tags are current. */
export function checkTags(tagged, ontology, { ontologySha256 = null } = {}) {
  const f = []; const t = tagged.ontology;
  if (!t) return ['not a tagged meta: no ontology block'];
  if (t.tag_format !== TAG_FORMAT) f.push(`tag_format ${t.tag_format} is not ${TAG_FORMAT}`);
  if (t.ontology_schema !== ontology.schema_version) f.push(`built with ontology schema ${t.ontology_schema}, this ontology is ${ontology.schema_version}`);
  if (ontologySha256 && t.ontology_sha256 && t.ontology_sha256 !== ontologySha256) f.push('built from a different ontology file (SHA-256 differs): run the tagger again');
  const src = ontology.source ?? {};
  if (t.corpus?.source_sha256 && src.source_sha256 && t.corpus.source_sha256 !== src.source_sha256) f.push('the ontology was rebuilt from a different corpus receipt');
  const units = new Map(unitsOf(ontology, t.store).map((u) => [u.id, u]));
  const canon = canonicalMap(ontology);
  let tagged_ = 0;
  for (const [id, v] of Object.entries(tagged.entries ?? {})) {
    if (v.unit === undefined) { if (ownerOf([...units.values()], v.path)) f.push(`${id}: ${v.path} now sits inside a unit but carries no tag`); continue; }
    tagged_++;
    const u = units.get(v.unit);
    if (!u) f.push(`${id}: unit ${v.unit} is not in the ontology`);
    else if (JSON.stringify(v.roles) !== JSON.stringify(u.roles ?? [])) f.push(`${id}: roles ${JSON.stringify(v.roles)} differ from the ontology's ${JSON.stringify(u.roles ?? [])}`);
    else if (JSON.stringify(v.domains) !== JSON.stringify(u.domains ?? []) || JSON.stringify(v.usages) !== JSON.stringify(u.usages ?? [])) f.push(`${id}: domains or usages differ from the ontology's`);
    else if ((v.canonical ?? null) !== (canon.get(v.unit) ?? null)) f.push(`${id}: canonical copy ${v.canonical ?? 'none'} differs from the ontology's ${canon.get(v.unit) ?? 'none'}`);
    if (f.length > 20) { f.push('... and more'); break; }
  }
  if (t.tagged !== tagged_ && f.length <= 20) f.push(`ontology.tagged says ${t.tagged}, ${tagged_} chunks carry a tag`);
  return f;
}

/** Results ({ path }) with demoted-role units behind the rest, each group in its original order. */
export function roleRank(results, ontology, store, demoted = DEMOTED_ROLES) {
  const units = unitsOf(ontology, store);
  const isDemoted = (r) => (ownerOf(units, r.path)?.roles ?? []).some((x) => demoted.includes(x));
  return [...results.filter((r) => !isDemoted(r)), ...results.filter(isDemoted)];
}

/** The real path of a path that may not exist yet: the real path of its nearest existing ancestor, plus the rest. */
function realish(p) {
  let cur = path.resolve(p); const rest = [];
  while (!fs.existsSync(cur)) { rest.unshift(path.basename(cur)); cur = path.dirname(cur); }
  return path.join(fs.realpathSync(cur), ...rest);
}

function inside(child, parent) {
  const rel = path.relative(realish(parent), realish(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Tag one store's meta file and write the copy to outDir; refuses an outDir inside the corpus. */
export function tagStore({ store, ontology, corpusDir, outDir, ontologySha256 = null }) {
  if (inside(outDir, corpusDir)) throw new Error(`--out must not be inside the corpus (${corpusDir}); the installed index is never modified`);
  const metaFile = path.join(corpusDir, `${store}.meta.json`);
  if (!fs.existsSync(metaFile)) throw new Error(`no ${store}.meta.json in ${corpusDir}`);
  const metaText = fs.readFileSync(metaFile);
  const out = tagMeta(JSON.parse(metaText.toString('utf8')), ontology, store, { ontologySha256, metaSha256: sha256(metaText) });
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `${store}.meta.tagged.json`);
  fs.writeFileSync(file, JSON.stringify(out));
  return { file, ...out.ontology };
}

function main(argv) {
  const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const ontologyText = fs.readFileSync(arg('--ontology') ?? path.join(root, 'ontology', 'ontology.public.json'));
  const ontology = JSON.parse(ontologyText.toString('utf8'));
  const ontologySha256 = sha256(ontologyText);
  if (arg('--check')) {
    const problems = checkTags(JSON.parse(fs.readFileSync(arg('--check'), 'utf8')), ontology, { ontologySha256 });
    for (const p of problems) console.error(`stale: ${p}`);
    console.log(problems.length ? `${problems.length} problem(s)` : 'OK: the tags agree with the ontology');
    return problems.length ? 1 : 0;
  }
  const corpusDir = arg('--corpus') ?? path.join(os.homedir(), '.cache', 'ruvnet-brain', 'kb');
  const outDir = arg('--out');
  if (!outDir) { console.error('usage: ontology-tag.mjs (--store NAME | --all) --out DIR [--ontology FILE] [--corpus DIR]'); return 2; }
  const stores = argv.includes('--all')
    ? [...new Set(ontology.entities.filter((e) => UNIT_KINDS.includes(e.kind) && e.dir).map((e) => e.store))].sort()
    : [arg('--store')].filter(Boolean);
  if (!stores.length) { console.error('give --store NAME or --all'); return 2; }
  for (const store of stores) {
    const r = tagStore({ store, ontology, corpusDir, outDir, ontologySha256 });
    console.log(`${store}: ${r.tagged} of ${r.total} chunks tagged, ${r.units} units → ${r.file}`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
