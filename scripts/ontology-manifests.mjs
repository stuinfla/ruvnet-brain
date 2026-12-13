// scripts/ontology-manifests.mjs — what the public ontology reads out of the installed corpus (ADR-111).
//
// Three things, all from the passages the brain already indexes: Cargo.toml manifests (scanManifest), the
// summarised package.json passages (scanPackageJson), and the list of indexed file paths, which gives each
// store a language mix. Pure functions take text and return data, so tests feed fixtures. Only readCorpus
// touches disk, and it is handed stores that already passed the private-store fence.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const DEP_SECTION = { dependencies: 'normal', 'dev-dependencies': 'dev', 'build-dependencies': 'build' };
export const SCOPES = ['normal', 'dev', 'build'];
export const RESOLUTIONS = { path: 1, 'same-store-name': 0.9, 'cross-store-name': 0.65, 'copy-canonical': 0.6 };

/** Drop a trailing `# comment` that sits outside quotes. */
function stripComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '\\' && q === '"') i++; else if (c === q) q = null; }
    else if (c === '"' || c === "'") q = c;
    else if (c === '#') return line.slice(0, i);
  }
  return line;
}
/** Net change in [ { nesting for a fragment, ignoring quoted text. */
function depthDelta(s) {
  let d = 0; let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '\\' && q === '"') i++; else if (c === q) q = null; }
    else if (c === '"' || c === "'") q = c;
    else if (c === '[' || c === '{') d++;
    else if (c === ']' || c === '}') d--;
  }
  return d;
}
/** Split a dotted TOML key on dots outside quotes, and unquote each part. */
function splitKey(s) {
  const parts = []; let cur = ''; let q = null;
  for (const c of s.trim()) {
    if (q) { if (c === q) q = null; else cur += c; }
    else if (c === '"' || c === "'") q = c;
    else if (c === '.') { parts.push(cur.trim()); cur = ''; }
    else cur += c;
  }
  parts.push(cur.trim());
  return parts;
}
const str = (v, key) => { const m = new RegExp(`(?:^|[{,\\s])${key}\\s*=\\s*["']([^"']*)["']`).exec(v); return m ? m[1] : null; };
const quoted = (v) => [...String(v).matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
const flag = (v, key) => new RegExp(`(?:^|[{,\\s])${key}\\s*=\\s*true`).test(v);

/** Remove the indexer's own header ("Rust crate / manifest: ...") so only the manifest text is left. */
export function stripHeader(text) {
  if (!text.startsWith('Rust crate / manifest')) return text;
  const i = text.indexOf('\n\n');
  return i >= 0 ? text.slice(i + 2) : '';
}

/**
 * Read what the ontology needs from a Cargo.toml: the package name and version, the workspace members, and
 * every dependency with its scope, path, rename and flags. It is a scanner, not a full TOML parser: it
 * follows sections and bracket nesting, which is enough for manifests and is cross-checked against a real
 * TOML parser during development.
 */
export function scanManifest(text) {
  const out = { package: null, workspace: null, lib: null, bins: [], deps: [] };
  const lines = String(text).split(/\r?\n/);
  let section = { kind: 'other' };
  let cur = null; // dependency being built from a [dependencies.foo] table
  const addDep = (name, kind, target, v, viaTable) => {
    const d = { name, real: str(v, 'package') ?? name, kind, target, path: str(v, 'path'), optional: flag(v, 'optional'), workspace: flag(v, 'workspace') };
    out.deps.push(d);
    return viaTable ? d : null;
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = stripComment(lines[i]).trim();
    if (!raw) continue;
    const h = /^\[\[?\s*([^\]]+?)\s*\]\]?$/.exec(raw);
    if (h && !/^[A-Za-z0-9_"'.-]+\s*=/.test(raw)) {
      cur = null;
      const segs = splitKey(h[1]);
      const [a, b] = segs;
      const tail = segs[segs.length - 1];
      const isTarget = a === 'target';
      const depAt = segs.findIndex((s) => s in DEP_SECTION);
      if (a === 'lib' && segs.length === 1) { out.lib = out.lib ?? { procMacro: false, crateTypes: [] }; section = { kind: 'lib' }; }
      else if (a === 'bin' && segs.length === 1 && raw.startsWith('[[')) { out.bins.push({ name: null }); section = { kind: 'bin' }; }
      else if (a === 'package' && segs.length === 1) section = { kind: 'package' };
      else if (a === 'workspace' && segs.length === 1) section = { kind: 'workspace' };
      else if (a === 'workspace' && b === 'package') section = { kind: 'other' };
      else if (a === 'workspace' && b === 'dependencies' && segs.length === 2) section = { kind: 'other' };
      else if (a === 'workspace' && b === 'dependencies' && segs.length === 3) section = { kind: 'other' };
      else if (depAt >= 0 && (depAt === 0 || isTarget)) {
        const kind = DEP_SECTION[segs[depAt]];
        if (depAt === segs.length - 1) section = { kind: 'deps', depKind: kind, target: isTarget };
        else if (depAt === segs.length - 2) { cur = addDep(tail, kind, isTarget, '', true); section = { kind: 'dep-table' }; }
        else section = { kind: 'other' };
      } else section = { kind: 'other' };
      continue;
    }
    const kv = /^([A-Za-z0-9_"'.\-\s]+?)\s*=\s*(.*)$/.exec(raw);
    if (!kv) continue;
    let value = kv[2];
    let depth = depthDelta(value);
    while (depth > 0 && i + 1 < lines.length) { i++; const l = stripComment(lines[i]); value += ` ${l}`; depth += depthDelta(l); }
    const triple = (value.match(/"""|'''/g) ?? []).length;
    if (triple % 2 === 1) { while (i + 1 < lines.length) { i++; if (/"""|'''/.test(lines[i])) break; } }
    const key = splitKey(kv[1]);
    if (section.kind === 'package' && key.length === 1) {
      if (key[0] === 'name') out.package = { ...(out.package ?? {}), name: str(`x=${value}`, 'x') };
      else if (key[0] === 'version') out.package = { ...(out.package ?? {}), version: str(`x=${value}`, 'x') };
      else if (key[0] === 'description') out.package = { ...(out.package ?? {}), description: str(`x=${value}`, 'x') };
      else if (key[0] === 'license') out.package = { ...(out.package ?? {}), license: str(`x=${value}`, 'x') };
      else if (key[0] === 'keywords') out.package = { ...(out.package ?? {}), keywords: quoted(value) };
      else if (key[0] === 'categories') out.package = { ...(out.package ?? {}), categories: quoted(value) };
      else if (key[0] === 'publish') out.package = { ...(out.package ?? {}), publish: !/false/.test(value) };
    } else if (section.kind === 'package' && key.length === 2 && key[1] === 'workspace' && /true/.test(value)) {
      // `version.workspace = true` and the like: the value lives in the workspace root, which this manifest does not hold
      out.package = { ...(out.package ?? {}), inherits: [...(out.package?.inherits ?? []), key[0]] };
    } else if (section.kind === 'lib' && key.length === 1) {
      if (key[0] === 'proc-macro' || key[0] === 'proc_macro') out.lib.procMacro = /true/.test(value);
      else if (key[0] === 'crate-type' || key[0] === 'crate_type') out.lib.crateTypes = quoted(value);
    } else if (section.kind === 'bin' && key.length === 1 && key[0] === 'name') {
      out.bins[out.bins.length - 1].name = str(`x=${value}`, 'x');
    } else if (section.kind === 'workspace' && key[0] === 'members') {
      out.workspace = { members: [...value.matchAll(/["']([^"']+)["']/g)].map((m) => m[1]) };
    } else if (section.kind === 'deps') {
      if (key.length === 1) addDep(key[0], section.depKind, section.target, value, false);
      else { const d = out.deps.filter((x) => x.name === key[0] && x.kind === section.depKind).pop() ?? addDep(key[0], section.depKind, section.target, '', true); if (key[1] === 'path') d.path = str(`x=${value}`, 'x'); else if (key[1] === 'package') d.real = str(`x=${value}`, 'x') ?? d.real; else if (key[1] === 'optional') d.optional = /true/.test(value); else if (key[1] === 'workspace') d.workspace = /true/.test(value); }
    } else if (section.kind === 'dep-table' && cur && key.length === 1) {
      if (key[0] === 'path') cur.path = str(`x=${value}`, 'x');
      else if (key[0] === 'package') cur.real = str(`x=${value}`, 'x') ?? cur.real;
      else if (key[0] === 'optional') cur.optional = /true/.test(value);
      else if (key[0] === 'workspace') cur.workspace = /true/.test(value);
    }
  }
  if (out.package && !out.package.name) out.package = null;
  return out;
}

const label = (text, name) => { const m = new RegExp(`^${name}:[ \\t]*(.*)$`, 'm').exec(text); return m ? m[1].trim() : ''; };
const list = (v) => v.split(',').map((x) => x.trim()).filter(Boolean);

/**
 * Read the package.json summary the corpus keeps: `npm package: NAME`, Version, Description, Bin, Module type,
 * Scripts (indented lines), Dependencies, DevDependencies, Keywords. Returns null if this is not such a passage.
 */
export function scanPackageJson(text) {
  const t = String(text);
  const m = /^npm package:[ \t]*(.+)$/m.exec(t);
  if (!m) return null;
  const scripts = {};
  const sm = /^Scripts:[ \t]*\n((?:[ \t]+.+\n?)*)/m.exec(t);
  if (sm) for (const l of sm[1].split('\n')) { const x = /^\s+([^:]+):\s*(.*)$/.exec(l); if (x) scripts[x[1].trim()] = x[2].trim(); }
  return {
    name: m[1].trim(), version: label(t, 'Version') || null, description: label(t, 'Description') || null,
    bins: list(label(t, 'Bin')), moduleType: label(t, 'Module type') || null, scripts,
    deps: list(label(t, 'Dependencies')), devDeps: list(label(t, 'DevDependencies')), keywords: list(label(t, 'Keywords')),
  };
}

/** The same fields as scanPackageJson, read from a real package.json file (used for a folder of checkouts). */
export function scanPackageJsonRaw(text) {
  let j; try { j = JSON.parse(String(text)); } catch { return null; }
  if (!j || typeof j.name !== 'string') return null;
  const names = (o) => (o && typeof o === 'object' ? Object.keys(o).sort() : []);
  const bin = typeof j.bin === 'string' ? [j.name] : names(j.bin);
  const scripts = {}; for (const [k, v] of Object.entries(j.scripts ?? {})) scripts[k] = String(v);
  return { name: j.name, version: typeof j.version === 'string' ? j.version : null, description: typeof j.description === 'string' ? j.description : null, bins: bin, moduleType: typeof j.type === 'string' ? j.type : null, scripts, deps: names(j.dependencies), devDeps: names(j.devDependencies), keywords: Array.isArray(j.keywords) ? j.keywords.filter((k) => typeof k === 'string') : [] };
}

// ---- Python (PyPI) packages: pyproject.toml and requirements.txt ----

/** PEP 503 name normalisation: lowercase, and every run of `-`, `_` and `.` becomes one `-`. */
export const pep503 = (n) => String(n).toLowerCase().replace(/[-_.]+/g, '-').replace(/^-+|-+$/g, '');

/** The string literals of a TOML value, in order (`"` escapes honoured, `'` literal). A string the text cuts short is dropped. */
function tomlStrings(v) {
  const out = []; const s = String(v);
  for (let i = 0; i < s.length; i++) {
    const q = s[i];
    if (q !== '"' && q !== "'") continue;
    let cur = ''; let j = i + 1; let closed = false;
    for (; j < s.length; j++) {
      if (s[j] === '\\' && q === '"') { cur += s[j + 1] ?? ''; j++; continue; }
      if (s[j] === q) { closed = true; break; }
      cur += s[j];
    }
    if (!closed) break;
    out.push(cur); i = j;
  }
  return out;
}

/** The distribution name at the start of a requirement (`fastapi[all]>=0.1; python_version<"3.9"` -> fastapi), or null for a URL, path, option or prose. */
function requirementName(spec) {
  const m = /^\s*([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(?:\[[^\]]*\])?\s*(?=$|[<>=!~;@(,])/.exec(String(spec));
  return m ? pep503(m[1]) : null;
}

const DEV_GROUP = /^(dev|test|doc|lint|typing|ci|qa|style|bench)/i;

/**
 * Read what the ontology needs from a pyproject.toml: [project] (PEP 621) or [tool.poetry], the console scripts, the
 * dependencies (names normalised by PEP 503), the dev groups and the optional extras. A scanner like scanManifest, not
 * a TOML parser, and it never throws: a passage the corpus cut short just yields what came before the cut.
 * name is null when the file names no package (a file of tool settings only).
 */
export function scanPyproject(text) {
  const out = { name: null, version: null, description: null, scripts: [], deps: new Set(), devDeps: new Set(), optional: new Set(), keywords: [], requiresPython: null, buildBackend: null };
  try {
    const lines = String(text ?? '').split(/\r?\n/);
    let sec = ''; const scripts = new Set(); let poetryTable = null;
    const put = (set, value) => { for (const s of tomlStrings(value)) { const n = requirementName(s); if (n) set.add(n); } };
    const first = (v) => tomlStrings(v)[0] ?? null;
    for (let i = 0; i < lines.length; i++) {
      const raw = stripComment(lines[i]).trim();
      if (!raw) continue;
      const h = /^\[\[?\s*([^\]]+?)\s*\]\]?$/.exec(raw);
      if (h && !/^[A-Za-z0-9_"'.-]+\s*=/.test(raw)) {
        sec = splitKey(h[1]).join('.'); poetryTable = null;
        const t = /^tool\.poetry\.dependencies\.(.+)$/.exec(sec);
        if (t) { poetryTable = pep503(t[1]); out.deps.add(poetryTable); }
        continue;
      }
      const kv = /^([A-Za-z0-9_"'.\-\s]+?)\s*=\s*(.*)$/.exec(raw);
      if (!kv) continue;
      let value = kv[2]; let depth = depthDelta(value);
      while (depth > 0 && i + 1 < lines.length) { i++; const l = stripComment(lines[i]); value += ` ${l}`; depth += depthDelta(l); }
      if (((value.match(/"""|'''/g)) ?? []).length % 2 === 1) { while (i + 1 < lines.length) { i++; if (/"""|'''/.test(lines[i])) break; } }
      const key = splitKey(kv[1]).join('.');
      if (sec === 'project' || sec === 'tool.poetry') {
        if (key === 'name') out.name = first(value) ?? out.name;
        else if (key === 'version') out.version = first(value) ?? out.version;
        else if (key === 'description') out.description = first(value) ?? out.description;
        else if (key === 'keywords') out.keywords = tomlStrings(value);
        else if (key === 'requires-python') out.requiresPython = first(value);
        else if (key === 'dependencies' && sec === 'project') put(out.deps, value);
      } else if (sec === 'build-system') { if (key === 'build-backend') out.buildBackend = first(value); }
      else if (sec === 'project.scripts' || sec === 'project.gui-scripts' || sec === 'tool.poetry.scripts') { if (key) scripts.add(key); }
      else if (sec === 'project.optional-dependencies') put(DEV_GROUP.test(key) ? out.devDeps : out.optional, value);
      else if (sec === 'dependency-groups' || sec === 'tool.pdm.dev-dependencies') put(out.devDeps, value);
      else if (sec === 'tool.uv' && key === 'dev-dependencies') put(out.devDeps, value);
      else if (sec === 'tool.poetry.dependencies') {
        const n = pep503(key.split('.')[0]);
        if (n && n !== 'python') (/\boptional\s*=\s*true\b/.test(value) ? out.optional : out.deps).add(n);
      } else if (poetryTable && key === 'optional' && /true/.test(value)) { out.deps.delete(poetryTable); out.optional.add(poetryTable); }
      else if (sec === 'tool.poetry.dev-dependencies') { const n = pep503(key.split('.')[0]); if (n && n !== 'python') out.devDeps.add(n); }
      else if (/^tool\.poetry\.group\.[^.]+\.dependencies$/.test(sec)) {
        const g = sec.split('.')[3]; const n = pep503(key.split('.')[0]);
        if (n && n !== 'python') (g === 'main' ? out.deps : DEV_GROUP.test(g) ? out.devDeps : out.optional).add(n);
      }
    }
    out.scripts = [...scripts].sort();
    // the strongest scope wins when a name is listed twice
    for (const n of out.deps) { out.devDeps.delete(n); out.optional.delete(n); }
    for (const n of out.devDeps) out.optional.delete(n);
  } catch { /* an odd file yields what was read so far */ }
  return out;
}

/** The distribution names in a requirements.txt: comments, options (-r, -e, --hash), URLs and paths are dropped, and so are extras and version specifiers. */
export function scanRequirements(text) {
  const deps = new Set();
  try {
    for (const l of String(text ?? '').split(/\r?\n/)) {
      const line = l.replace(/(^|\s)#.*$/, '').replace(/\\\s*$/, '').trim();
      if (!line || line.startsWith('-') || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(line) || /^[./~]/.test(line)) continue;
      const n = requirementName(line);
      if (n) deps.add(n);
    }
  } catch { /* odd input yields what was read so far */ }
  return deps;
}

/** Remove the indexer's own header ("Config <path>:") from a pyproject.toml passage. */
export const stripConfigHeader = (text) => String(text).replace(/^Config [^\n]*:\n/, '');

/** A Dockerfile, compose file or Procfile: the marker that a Python directory is something that gets run. */
export const CONTAINER_FILE = /(^|\/)(Dockerfile|docker-compose\.ya?ml|Procfile)$/;

// File extension -> language. Docs and config files are counted apart, never as a language.
const LANGUAGE = {
  rs: 'rust', ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  py: 'python', go: 'go', c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', java: 'java', kt: 'kotlin', swift: 'swift', rb: 'ruby', php: 'php',
  sh: 'shell', bash: 'shell', zsh: 'shell', sol: 'solidity', cs: 'csharp', lua: 'lua', zig: 'zig', html: 'html', css: 'css', scss: 'css', sql: 'sql', ex: 'elixir', exs: 'elixir', dart: 'dart', r: 'r',
  tf: 'terraform', tfvars: 'terraform', vue: 'vue', svelte: 'svelte', sv: 'systemverilog', svh: 'systemverilog',
};
const DOCS = new Set(['md', 'mdx', 'txt', 'rst']);
const SKIP_DIR = /(^|\/)(node_modules|target|vendor|dist|build|\.git)\//;
/** Classify one indexed path: a language name, '#docs', or null (config, data, vendored). */
export function languageOf(p) {
  const clean = String(p).split('#')[0];
  if (SKIP_DIR.test(clean)) return null;
  const ext = path.posix.extname(clean).slice(1).toLowerCase();
  if (LANGUAGE[ext]) return LANGUAGE[ext];
  return DOCS.has(ext) ? '#docs' : null;
}

/** The "path" field of a passage line without parsing the whole (large) JSON line. */
function pathOf(line) {
  const i = line.lastIndexOf('"path":"');
  if (i < 0) return null;
  let j = i + 8;
  while (j < line.length && !(line[j] === '"' && line[j - 1] !== '\\')) j++;
  try { return JSON.parse(line.slice(i + 7, j + 1)); } catch { return null; }
}

/**
 * Stream `<store>.passages.jsonl` for each (already fenced) store and return:
 *   manifests  one per (store, path) for Cargo.toml, package.json, pyproject.toml and requirements.txt; a manifest longer than one passage is cut,
 *              only its first passage is kept and `chunks` says how many there were
 *   entries    per store: indexed Rust entry points and container files (Dockerfile, compose file, Procfile)
 *   files      per store: { <language|'#docs'>: number of distinct indexed files }
 *   paths      per store: every distinct indexed file path, sorted (the concept layer counts tests, docs and examples from it)
 */
export async function readCorpus(corpusDir, stores) {
  const manifests = []; const files = {}; const entries = {}; const paths = {};
  for (const store of [...stores].sort()) {
    const file = path.join(corpusDir, `${store}.passages.jsonl`);
    if (!fs.existsSync(file)) continue;
    const byPath = new Map(); const seen = new Set(); const counts = {}; const entry = new Set(); const all = [];
    const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
    for await (const line of rl) {
      const p = pathOf(line);
      if (!p) continue;
      const clean = p.split('#')[0];
      if (!seen.has(clean)) { seen.add(clean); all.push(clean); const lang = languageOf(clean); if (lang) counts[lang] = (counts[lang] ?? 0) + 1; if (ENTRY_FILE.test(clean) || CONTAINER_FILE.test(clean)) entry.add(clean); }
      const base = path.posix.basename(p);
      const kind = MANIFEST_KIND[base];
      if (!kind) continue;
      const have = byPath.get(p);
      if (have) { have.chunks++; continue; }
      let d; try { d = JSON.parse(line); } catch { continue; }
      const raw = String(d.text ?? '');
      byPath.set(p, { store, path: p, kind, text: kind === 'cargo' ? stripHeader(raw) : base === 'pyproject.toml' ? stripConfigHeader(raw) : raw, chunks: 1 });
    }
    manifests.push(...[...byPath.values()].sort((a, b) => a.path.localeCompare(b.path)));
    files[store] = Object.fromEntries(Object.entries(counts).sort());
    entries[store] = [...entry].sort();
    paths[store] = all.sort();
  }
  return { manifests, files, entries, paths };
}

/** Manifest file name -> the kind of unit it declares. */
const MANIFEST_KIND = { 'Cargo.toml': 'cargo', 'package.json': 'npm', 'pyproject.toml': 'pypi', 'requirements.txt': 'pypi' };

/** A Rust crate's entry points, by indexed path: src/main.rs, src/bin/*.rs and src/lib.rs. They say what a crate is when its manifest does not. */
export const ENTRY_FILE = /(^|\/)src\/(main\.rs|lib\.rs|bin\/[^/]+\.rs)$/;

const SKIP_NAMES = new Set(['node_modules', 'target', 'vendor', 'dist', 'build', '.git', '.next', '.venv', '__pycache__', 'coverage']);
/**
 * The same output as readCorpus, read from a folder of checkouts: `root/<store>/...`. It does not follow symlinks
 * and skips dependency and build folders. Manifests carry format 'raw' because they are the real files.
 */
export function readTrees(root, stores) {
  const manifests = []; const files = {}; const entries = {}; const paths = {};
  for (const store of [...stores].sort()) {
    const base = path.join(root, store);
    if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) continue;
    const counts = {}; const entry = []; const all = [];
    const walk = (dir, rel) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (ent.isSymbolicLink()) continue;
        const r = rel ? `${rel}/${ent.name}` : ent.name;
        if (ent.isDirectory()) { if (!SKIP_NAMES.has(ent.name)) walk(path.join(dir, ent.name), r); continue; }
        if (!ent.isFile()) continue;
        all.push(r);
        const lang = languageOf(r);
        if (lang) counts[lang] = (counts[lang] ?? 0) + 1;
        if (ENTRY_FILE.test(r) || CONTAINER_FILE.test(r)) entry.push(r);
        const kind = MANIFEST_KIND[ent.name];
        if (!kind) continue;
        const full = path.join(dir, ent.name);
        if (fs.statSync(full).size > 1_000_000) continue;
        manifests.push({ store, path: r, kind, format: 'raw', text: fs.readFileSync(full, 'utf8'), chunks: 1 });
      }
    };
    walk(base, '');
    files[store] = Object.fromEntries(Object.entries(counts).sort());
    entries[store] = entry.sort();
    paths[store] = all.sort();
  }
  return { manifests, files, entries, paths };
}
