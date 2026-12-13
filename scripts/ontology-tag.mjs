#!/usr/bin/env node
// scripts/ontology-tag.mjs — put the ontology onto the search index's chunks (ADR-111).
//
//   node scripts/ontology-tag.mjs --store ruvector --out DIR [--ontology FILE] [--corpus DIR]
//   node scripts/ontology-tag.mjs --all --out DIR
//
// A search store (<store>.meta.json) lists every chunk with its path and kind. The ontology knows which
// crate or package owns each directory. This joins the two: each chunk whose path sits inside a unit's
// directory gets that unit's id and roles. Nothing is embedded again, so the vectors and the .rvf file
// are untouched; only a copy of the meta file gains two fields per chunk.
//
// It never writes into the corpus it reads: --out is required and may not be inside --corpus.
//
// roleRank() is a proposal for a search worker, not wired into search: it moves hits from examples,
// experiments, benchmarks and test support behind the rest, keeping each group's own order.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEMOTED_ROLES = ['example', 'experiment', 'benchmark', 'test-support'];

/** The units of one store that have a directory, deepest first so a nested unit wins over its parent. */
export function unitsOf(ontology, store) {
  return ontology.entities
    .filter((e) => (e.kind === 'crate' || e.kind === 'npm') && e.store === store && e.dir)
    .sort((a, b) => b.dir.length - a.dir.length || (a.id < b.id ? -1 : 1));
}

/** The unit whose directory holds this path, or null. A unit at the repo root (no dir) owns nothing here. */
export function ownerOf(units, filePath) {
  return units.find((u) => filePath === u.dir || filePath.startsWith(`${u.dir}/`)) ?? null;
}

/** A copy of a store's meta with `unit` and `roles` added to each chunk that sits inside a unit. */
export function tagMeta(meta, ontology, store) {
  const units = unitsOf(ontology, store);
  const entries = {};
  let tagged = 0;
  for (const [id, v] of Object.entries(meta.entries ?? {})) {
    const u = ownerOf(units, v.path);
    if (u) { entries[id] = { ...v, unit: u.id, roles: u.roles ?? [] }; tagged++; } else entries[id] = { ...v };
  }
  const total = Object.keys(entries).length;
  return { ...meta, entries, ontology: { store, units: units.length, tagged, total, ontology_schema: ontology.schema_version } };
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
export function tagStore({ store, ontology, corpusDir, outDir }) {
  if (inside(outDir, corpusDir)) throw new Error(`--out must not be inside the corpus (${corpusDir}); the installed index is never modified`);
  const metaFile = path.join(corpusDir, `${store}.meta.json`);
  if (!fs.existsSync(metaFile)) throw new Error(`no ${store}.meta.json in ${corpusDir}`);
  const out = tagMeta(JSON.parse(fs.readFileSync(metaFile, 'utf8')), ontology, store);
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `${store}.meta.tagged.json`);
  fs.writeFileSync(file, JSON.stringify(out));
  return { file, ...out.ontology };
}

function main(argv) {
  const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const ontology = JSON.parse(fs.readFileSync(arg('--ontology') ?? path.join(root, 'ontology', 'ontology.public.json'), 'utf8'));
  const corpusDir = arg('--corpus') ?? path.join(os.homedir(), '.cache', 'ruvnet-brain', 'kb');
  const outDir = arg('--out');
  if (!outDir) { console.error('usage: ontology-tag.mjs (--store NAME | --all) --out DIR [--ontology FILE] [--corpus DIR]'); return 2; }
  const stores = argv.includes('--all')
    ? [...new Set(ontology.entities.filter((e) => (e.kind === 'crate' || e.kind === 'npm') && e.dir).map((e) => e.store))].sort()
    : [arg('--store')].filter(Boolean);
  if (!stores.length) { console.error('give --store NAME or --all'); return 2; }
  for (const store of stores) {
    const r = tagStore({ store, ontology, corpusDir, outDir });
    console.log(`${store}: ${r.tagged} of ${r.total} chunks tagged, ${r.units} units → ${r.file}`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
