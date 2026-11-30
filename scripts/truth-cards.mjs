#!/usr/bin/env node
// scripts/truth-cards.mjs — deterministic, zero-LLM Code-Derived Ground-Truth Card generator.
//
// Walks every Rust crate (Cargo.toml) and npm/JS/TS package (package.json) in a repository,
// computes verified workspace status (preserving root Cargo.toml exclude comments), code footprint,
// real exported API symbols, dependencies vs optionalDependencies, and runtime stub/fallback hits,
// and emits bounded (<= 3,600 char) GROUND_TRUTH.md cards with kind: 'truth'.
//
//   node scripts/truth-cards.mjs --repo <dir> [--limit N] [--json]
import fs from 'node:fs';
import path from 'node:path';
import { isDirectInvocation } from '../plugin/scripts/entrypoint.mjs';

export const MAX_CARD_CHARS = 3600;

const ALWAYS_SKIP_DIRS = new Set([
  '.git', 'node_modules', 'target', 'dist', 'build', '.next', '.cache',
  'coverage', 'fixtures', '.venv', 'venv', '__pycache__', '.vite', 'vendor', 'pkg', 'stub',
]);
const UNIT_CODE_SKIP_DIRS = new Set(['docs']);
const CARGO_EXCLUDE_SEGMENTS = new Set(['fuzz', 'target', 'tests', 'benches']);
const PKG_EXCLUDE_SEGMENTS = new Set(['node_modules', 'dist', 'fixtures', 'tests']);
const PLATFORM_STUB_RE = /(?:^|\/)npm\/[^/]+\/package\.json$/;
const SRC_EXT_RE = /\.(rs|ts|tsx|mts|cts|js|mjs|cjs|jsx)$/i;
const DECL_OR_MIN_RE = /(\.d\.[cm]?ts|\.min\.[cm]?js)$/i;
const TEST_PATH_RE = /(?:^|\/)(?:tests?|__tests__)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const NON_PROD_SUBDIR_RE = /(?:^|\/)(?:examples?|benches)(?:\/|$)/i;
const ENTRY_FILE_RE = /(?:^|\/)(?:src\/(?:lib|main)|mod|index|src\/index)\.[cm]?[jt]sx?$|^(?:src\/)?(?:lib|main|mod)\.rs$/i;

const STUB_SIGNALS = [
  { label: 'unimplemented!(', test: (line) => /unimplemented!\s*\(/.test(line) },
  { label: 'todo!(', test: (line) => /todo!\s*\(/.test(line) },
  {
    label: 'Placeholder',
    test: (line) => /\bPlaceholder\b/.test(line) || /(?:\/\/|#|\/\*|\*)\s*placeholder\b/i.test(line),
  },
  { label: 'not yet implemented', test: (line) => /not yet implemented/i.test(line) },
  { label: 'createMockModule', test: (line) => /\bcreateMockModule\b/.test(line) },
  { label: 'JS fallback', test: (line) => /JS fallback/i.test(line) },
];

const toPosix = (p) => p.split(path.sep).join('/');
const normalizeRel = (p) => { const s = toPosix(p || '').replace(/^\.\//, '').replace(/\/+$/, ''); return s === '.' ? '' : s; };
const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

function stripInlineComment(line) {
  let quote = null, escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\' && quote === '"') { escaped = true; continue; }
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '#') return line.slice(0, i);
  }
  return line;
}

function pickCommentForPattern(pendingLines, pattern) {
  if (!pendingLines.length) return null;
  const base = path.posix.basename(pattern.replace(/\/\*+$/, '') || pattern);
  const idx = base ? pendingLines.findLastIndex((l) => new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`, 'i').test(l)) : -1;
  const text = (idx >= 0 ? pendingLines.slice(idx) : pendingLines).join(' ').replace(/\s+/g, ' ').trim();
  return text ? (text.length > 280 ? `${text.slice(0, 277)}...` : text) : null;
}

function parseTomlArrayWithComments(lines, startIdx) {
  const entries = [];
  let depth = 0, started = false, pendingComments = [], groupComment = null;
  for (let i = startIdx; i < lines.length; i += 1) {
    const raw = lines[i], trimmed = raw.trim();
    if (!started && raw.indexOf('[') < 0) break;
    if (started && /^\s*#/.test(raw)) { groupComment = null; pendingComments.push(trimmed.replace(/^#+\s?/, '').trim()); continue; }
    if (started && !trimmed) continue;
    for (let j = 0; j < raw.length; j += 1) {
      const ch = raw[j];
      if (ch === '#') break;
      if (ch === '[') { started = true; depth += 1; continue; }
      if (ch === ']') { depth -= 1; if (started && depth <= 0) return { entries, endIdx: i }; continue; }
      if ((ch === '"' || ch === "'") && started) {
        let k = j + 1, val = '';
        while (k < raw.length && raw[k] !== ch) {
          if (raw[k] === '\\' && ch === '"' && k + 1 < raw.length) { val += raw[k + 1]; k += 2; }
          else { val += raw[k]; k += 1; }
        }
        const pattern = normalizeRel(val);
        const comment = pendingComments.length ? pickCommentForPattern(pendingComments, pattern) : groupComment;
        if (pendingComments.length) { groupComment = comment; pendingComments = []; }
        if (pattern) entries.push({ pattern, comment, isGlob: pattern.includes('*') });
        j = k;
      }
    }
  }
  return { entries, endIdx: lines.length - 1 };
}

function matchWorkspaceList(list, unitDir) {
  let globMatch = null;
  for (const item of list) {
    if (!item.isGlob && item.pattern === unitDir) return item;
    if (item.isGlob && !globMatch) {
      const re = new RegExp(`^${item.pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '.__DS__.').replace(/\*/g, '[^/]+').replace(/\.__DS__\./g, '.*')}$`);
      if (re.test(unitDir)) globMatch = item;
    }
  }
  return globMatch;
}

export function parseCargoToml(text, fallbackVersion = '') {
  const lines = String(text || '').split(/\r?\n/);
  const result = {
    isPackage: false, isWorkspace: false, name: '', version: '', description: '',
    workspacePackageVersion: '', members: [], exclude: [], dependencies: [], optionalDependencies: [],
  };
  const reqDeps = new Set(), optDeps = new Set();
  let section = '';

  for (let i = 0; i < lines.length; i += 1) {
    const noComment = stripInlineComment(lines[i]).trim();
    if (!noComment) continue;
    const secMatch = noComment.match(/^\[([^\]]+)\]$/);
    if (secMatch && !noComment.startsWith('[[')) {
      section = secMatch[1].trim();
      if (section === 'package') result.isPackage = true;
      if (section === 'workspace') result.isWorkspace = true;
      continue;
    }
    if (noComment.startsWith('[[')) { section = noComment; continue; }

    if (section === 'package') {
      const m = noComment.match(/^(name|version|description)\s*=\s*"([^"]*)"/);
      if (m) result[m[1]] = m[2];
      else if (/^version\.workspace\s*=\s*true\b/.test(noComment) && !result.version) result.version = fallbackVersion;
    } else if (section === 'workspace.package') {
      const m = noComment.match(/^version\s*=\s*"([^"]*)"/);
      if (m) result.workspacePackageVersion = m[1];
    } else if (section === 'workspace') {
      const arrMatch = noComment.match(/^(members|exclude)\s*=\s*\[/);
      if (arrMatch) {
        const { entries, endIdx } = parseTomlArrayWithComments(lines, i);
        result[arrMatch[1]].push(...entries);
        i = endIdx;
      }
    } else {
      const subDep = section.match(/^(?:target\.[^.]+\.)?dependencies\.([A-Za-z0-9_-]+)$/);
      if (subDep) {
        const depName = subDep[1];
        if (/^optional\s*=\s*true\b/.test(noComment)) { reqDeps.delete(depName); optDeps.add(depName); }
        else if (!optDeps.has(depName)) reqDeps.add(depName);
        continue;
      }
      if (section === 'dependencies' || /^target\..+\.dependencies$/.test(section)) {
        const eq = noComment.indexOf('=');
        if (eq > 0) {
          const depName = noComment.slice(0, eq).trim().replace(/^["']|["']$/g, '');
          let rhs = noComment.slice(eq + 1);
          let depth = (rhs.match(/\{/g) || []).length - (rhs.match(/\}/g) || []).length;
          while (depth > 0 && i + 1 < lines.length) {
            i += 1;
            const next = stripInlineComment(lines[i]).trim();
            rhs += ` ${next}`;
            depth += (next.match(/\{/g) || []).length - (next.match(/\}/g) || []).length;
          }
          if (depName && !depName.includes('.')) {
            if (/\boptional\s*=\s*true\b/.test(rhs)) optDeps.add(depName);
            else reqDeps.add(depName);
          }
        }
      }
    }
  }
  result.dependencies = [...reqDeps];
  result.optionalDependencies = [...optDeps];
  return result;
}

const hasExcludedSegment = (relPosix, segmentSet) => relPosix.split('/').slice(0, -1).some((p) => segmentSet.has(p));

function readDirSorted(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); }
  catch { return []; }
}

function discoverUnits(repoRoot, skipSet) {
  const byDir = new Map();
  function walk(dir) {
    for (const entry of readDirSorted(dir)) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!skipSet.has(entry.name)) walk(abs); continue; }
      if (!entry.isFile() || (entry.name !== 'Cargo.toml' && entry.name !== 'package.json')) continue;
      const rel = normalizeRel(path.relative(repoRoot, abs));
      if (entry.name === 'Cargo.toml' && hasExcludedSegment(rel, CARGO_EXCLUDE_SEGMENTS)) continue;
      if (entry.name === 'package.json' && (hasExcludedSegment(rel, PKG_EXCLUDE_SEGMENTS) || PLATFORM_STUB_RE.test(rel))) continue;
      const unitDir = normalizeRel(path.dirname(rel));
      if (!byDir.has(unitDir)) byDir.set(unitDir, { repoRoot, unitDir, absDir: path.dirname(abs), cargoPath: null, pkgPath: null });
      if (entry.name === 'Cargo.toml') byDir.get(unitDir).cargoPath = abs;
      else byDir.get(unitDir).pkgPath = abs;
    }
  }
  walk(repoRoot);
  return [...byDir.values()].sort((a, b) => a.unitDir.localeCompare(b.unitDir));
}

const stripCommentsForSymbols = (text) => text
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/\/\/[^\n]*/g, '');

function filterRustProdLines(text) {
  const lines = text.split(/\r?\n/), prodLines = [];
  let pendingCfgTest = false, inCfgTestBlock = false, braceDepth = 0;
  for (let i = 0; i < lines.length; i += 1) {
    // Strip Rust // line comments while preserving #[cfg(test)] attributes (never strip TOML # here).
    const trimmed = lines[i].replace(/\/\/.*$/, '').trim();
    const delta = (trimmed.match(/\{/g) || []).length - (trimmed.match(/\}/g) || []).length;
    if (!inCfgTestBlock) {
      if (/^#\[cfg\(test\)\]/.test(trimmed)) { pendingCfgTest = true; continue; }
      if (pendingCfgTest) {
        if (/;\s*$/.test(trimmed) && !trimmed.includes('{')) { pendingCfgTest = false; continue; }
        if (trimmed.includes('{')) { braceDepth = delta; pendingCfgTest = false; if (braceDepth > 0) inCfgTestBlock = true; continue; }
        if (trimmed) continue;
      }
      prodLines.push({ lineNo: i + 1, line: lines[i] });
    } else if ((braceDepth += delta) <= 0) { inCfgTestBlock = false; braceDepth = 0; }
  }
  return prodLines;
}

function extractSymbols(cleanText, isRust, target) {
  let m;
  if (isRust) {
    for (const [re, kind] of [[/\bpub\s+(struct|enum|trait)\s+([A-Za-z_]\w*)/g, null], [/\bpub\s+(?:(?:async|unsafe|const)\s+)*fn\s+([a-z_]\w*)/g, 'fn']]) {
      while ((m = re.exec(cleanText))) {
        if (kind) target.fns.add(`fn ${m[1]}`);
        else target.types.add(`${m[1]} ${m[2]}`);
      }
    }
    return;
  }
  const rules = [
    [/\bexport\s+(?:default\s+)?(?:abstract\s+)?(class|enum)\s+([A-Za-z_$][\w$]*)/g, (x) => target.types.add(`${x[1]} ${x[2]}`)],
    [/\bexport\s+(?:default\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/g, (x) => target.fns.add(`fn ${x[1]}`)],
    [/\bexport\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?:[:=]|;|$)/g, (x) => target.consts.add(`const ${x[1]}`)],
    [/\bexport\s+(?:interface|type)\s+([A-Za-z_$][\w$]*)/g, (x) => target.ifaces.add(x[1])],
    [/\bmodule\.exports\.([A-Za-z_$][\w$]*)\s*=/g, (x) => target.consts.add(x[1])],
  ];
  for (const [re, push] of rules) while ((m = re.exec(cleanText))) push(m);
  for (const mRe of cleanText.matchAll(/\bexport\s*\{([^}]+)\}/g)) {
    for (const part of mRe[1].split(',')) {
      const as = part.trim().match(/(?:[A-Za-z_$][\w$]*\s+as\s+)?([A-Za-z_$][\w$]*)$/);
      if (as && as[1] !== 'default') target.consts.add(as[1]);
    }
  }
  for (const mCjs of cleanText.matchAll(/\bmodule\.exports\s*=\s*\{([^}]+)\}/g)) {
    for (const part of mCjs[1].split(',')) {
      const id = part.trim().split(':')[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(id)) target.consts.add(id);
    }
  }
}

function analyzeUnitCode(unit, allUnitDirs, skipSet) {
  const sourceFiles = [], testFiles = [];
  function walkUnit(dir) {
    for (const entry of readDirSorted(dir)) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skipSet.has(entry.name) || UNIT_CODE_SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        const subRel = normalizeRel(path.relative(unit.repoRoot, abs));
        if (subRel !== unit.unitDir && allUnitDirs.has(subRel)) continue;
        walkUnit(abs);
        continue;
      }
      if (!entry.isFile() || !SRC_EXT_RE.test(entry.name) || DECL_OR_MIN_RE.test(entry.name)) continue;
      const rel = toPosix(path.relative(unit.absDir, abs));
      (TEST_PATH_RE.test(rel) ? testFiles : sourceFiles).push({ abs, rel });
    }
  }
  walkUnit(unit.absDir);
  sourceFiles.sort((a, b) => (ENTRY_FILE_RE.test(a.rel) ? 0 : 1) - (ENTRY_FILE_RE.test(b.rel) ? 0 : 1) || a.rel.localeCompare(b.rel));

  const extCounts = {}, stubCounts = Object.fromEntries(STUB_SIGNALS.map((s) => [s.label, 0])), stubSamples = [];
  const symbols = { types: new Set(), fns: new Set(), consts: new Set(), ifaces: new Set() };
  let nonBlankLoc = 0, testFns = 0;

  for (const file of sourceFiles) {
    const raw = readText(file.abs);
    if (raw == null) continue;
    const ext = path.extname(file.rel).toLowerCase(), isRust = ext === '.rs';
    extCounts[ext] = (extCounts[ext] || 0) + 1;
    const lines = raw.split(/\r?\n/);
    for (const line of lines) if (line.trim()) nonBlankLoc += 1;
    if (isRust) testFns += (raw.match(/#\[(?:[\w:]+::)*test(?:\([^\)]*\))?\]|#\[wasm_bindgen_test\]/g) || []).length;
    if (NON_PROD_SUBDIR_RE.test(file.rel)) continue;

    const prodLines = isRust ? filterRustProdLines(raw) : lines.map((line, idx) => ({ lineNo: idx + 1, line }));
    for (const { lineNo, line } of prodLines) {
      const matched = [];
      for (const sig of STUB_SIGNALS) { if (sig.test(line)) { stubCounts[sig.label] += 1; matched.push(sig.label); } }
      if (matched.length && stubSamples.length < 6) {
        stubSamples.push(`${file.rel}:${lineNo} [${matched.join(', ')}]: ${line.trim().replace(/\s+/g, ' ').slice(0, 110)}`);
      }
    }
    extractSymbols(stripCommentsForSymbols(prodLines.map((p) => p.line).join('\n')), isRust, symbols);
  }

  for (const file of testFiles) {
    const raw = readText(file.abs);
    if (raw == null) continue;
    const re = file.rel.endsWith('.rs')
      ? /#\[(?:[\w:]+::)*test(?:\([^\)]*\))?\]|#\[wasm_bindgen_test\]/g
      : /(?:^|\n)\s*(?:it|test)(?:\.(?:only|skip|todo|concurrent|each))?\s*\(|Deno\.test\s*\(/g;
    testFns += (raw.match(re) || []).length;
  }

  return {
    sourceFileCount: sourceFiles.length, extCounts, nonBlankLoc,
    testFileCount: testFiles.length, testFnCount: testFns,
    orderedSymbols: [...symbols.types, ...symbols.fns, ...symbols.consts, ...symbols.ifaces],
    stubCounts, totalStubHits: Object.values(stubCounts).reduce((a, b) => a + b, 0), stubSamples,
  };
}

function computeWorkspaceStatus(unit, cargo, rootCargo, subWorkspaces) {
  if (!cargo) return unit.pkg?.private ? 'npm package (private)' : 'npm package';
  let parentWs = null;
  for (const ws of subWorkspaces) {
    if (unit.unitDir === ws.dir || !unit.unitDir.startsWith(`${ws.dir}/`)) continue;
    const relToWs = unit.unitDir.slice(ws.dir.length + 1);
    if (matchWorkspaceList(ws.members, relToWs) && !matchWorkspaceList(ws.exclude, relToWs)) { parentWs = ws; break; }
  }
  const rootExcl = rootCargo?.isWorkspace ? matchWorkspaceList(rootCargo.exclude, unit.unitDir) : null;
  const rootMemb = rootCargo?.isWorkspace ? matchWorkspaceList(rootCargo.members, unit.unitDir) : null;
  const exclSuffix = rootExcl?.comment ? ` — ${rootExcl.comment}` : '';

  if (unit.unitDir === '' && cargo.isWorkspace) return `workspace root (${cargo.members.length} members, ${cargo.exclude.length} exclude patterns)`;
  if (cargo.isWorkspace && !cargo.isPackage) {
    const base = `sub-workspace (${cargo.members.length} members)`;
    return rootExcl ? `${base}; excluded from root workspace${exclSuffix}` : base;
  }
  if (parentWs) {
    const base = `sub-workspace member (${parentWs.dir})`;
    return rootExcl ? `${base}; excluded from root workspace${exclSuffix}` : base;
  }
  if (rootMemb) return 'workspace member';
  if (rootExcl) return `EXCLUDED from root workspace${exclSuffix}`;
  if (rootCargo?.isWorkspace) return 'dangling / unlisted (not in root workspace members or exclude)';
  return unit.unitDir === '' ? 'root crate' : 'standalone crate';
}

const formatList = (items, limit) => !items.length ? 'none'
  : items.length > limit ? `${items.slice(0, limit).join(', ')}, ... (+${items.length - limit} more)` : items.join(', ');

function renderCard({ displayName, unitDirLabel, kindLabel, version, workspaceStatus, description, code, dependencies, optionalDependencies }) {
  const headerTitle = `GROUND TRUTH: ${displayName} (${unitDirLabel})`;
  const extText = Object.entries(code.extCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([ext, count]) => `${ext}: ${count}`).join(', ') || 'none';
  const activeStubs = Object.entries(code.stubCounts).filter(([, n]) => n > 0).map(([label, n]) => `\`${label}\` (${n})`);
  const stubSummary = code.totalStubHits === 0
    ? '0 hits (no unimplemented!, todo!, Placeholder, not yet implemented, createMockModule, JS fallback)'
    : `${code.totalStubHits} hit(s): ${activeStubs.join(', ')}`;

  const lines = [
    `# ${headerTitle}`, '',
    `Verified code-derived ground truth for \`${displayName}\` at \`${unitDirLabel}\` (${kindLabel}${version ? `, v${version}` : ''}).`,
  ];
  if (description) {
    const clean = String(description).replace(/\s+/g, ' ').trim();
    lines.push(`Description: ${clean.length > 220 ? `${clean.slice(0, 217)}...` : clean}`);
  }
  lines.push(
    '', '## Workspace & Build Status',
    `- **Kind:** ${kindLabel}`,
    `- **Workspace Status:** ${workspaceStatus}`,
    '', '## Code Footprint',
    `- **Source Files:** ${code.sourceFileCount} (${extText}), ${code.nonBlankLoc} non-blank LOC`,
    `- **Tests:** ${code.testFileCount} test file(s), ${code.testFnCount} test function(s)`,
    '', '## Runtime Dependencies & Integrity',
    `- **Dependencies (${dependencies.length}):** ${formatList(dependencies, 18)}`,
    `- **Optional Dependencies (${optionalDependencies.length}):** ${formatList(optionalDependencies, 15)}`,
    `- **Stub / Fallback Signals:** ${stubSummary}`,
    ...code.stubSamples.map((s) => `  - \`${s}\``),
  );

  const body = lines.join('\n');
  if (body.length > MAX_CARD_CHARS) return { title: headerTitle, text: `${body.slice(0, MAX_CARD_CHARS - 3).trimEnd()}...` };
  return { title: headerTitle, text: buildCardApiSection(body, code.orderedSymbols) };
}

function buildCardApiSection(body, orderedSymbols) {
  if (!orderedSymbols.length) {
    const emptyApi = '\n\n## Exported API Surface\n- **Exports:** none detected';
    return body.length + emptyApi.length <= MAX_CARD_CHARS ? `${body}${emptyApi}` : body;
  }
  const prefix = '\n\n## Exported API Surface\n- **Exports:** ';
  if (body.length + prefix.length + 12 > MAX_CARD_CHARS) return body;
  const budget = MAX_CARD_CHARS - body.length - prefix.length;
  const picked = [];
  let used = 0;
  for (const sym of orderedSymbols.slice(0, 40)) {
    const piece = picked.length ? `, ${sym}` : sym;
    const reserve = orderedSymbols.length > picked.length + 1 ? 18 : 0;
    if (used + piece.length + reserve > budget) break;
    picked.push(sym); used += piece.length;
  }
  if (!picked.length) return body;
  const omitted = orderedSymbols.length - picked.length;
  const candidate = `${body}${prefix}${picked.join(', ')}${omitted > 0 ? `, ... (+${omitted} more)` : ''}`;
  return candidate.length <= MAX_CARD_CHARS ? candidate : body;
}

export function buildTruthDocs(repoRoot, options = {}) {
  const root = path.resolve(repoRoot);
  if (!fs.existsSync(root)) return [];
  const skipSet = new Set(ALWAYS_SKIP_DIRS);
  if (Array.isArray(options.skipDirs)) for (const d of options.skipDirs) skipSet.add(d);

  const units = discoverUnits(root, skipSet);
  if (!units.length) return [];

  const rootCargoPath = path.join(root, 'Cargo.toml');
  const rootCargo = fs.existsSync(rootCargoPath) ? parseCargoToml(readText(rootCargoPath) || '') : null;
  const fallbackVersion = rootCargo?.workspacePackageVersion || '';
  const parsedCargoByDir = new Map(), subWorkspaces = [];

  for (const unit of units) {
    if (unit.cargoPath) {
      const parsed = parseCargoToml(readText(unit.cargoPath) || '', fallbackVersion);
      parsedCargoByDir.set(unit.unitDir, parsed);
      if (unit.unitDir !== '' && parsed.isWorkspace) subWorkspaces.push({ dir: unit.unitDir, members: parsed.members, exclude: parsed.exclude });
    }
    if (unit.pkgPath) {
      try { unit.pkg = JSON.parse(readText(unit.pkgPath) || '{}'); } catch { unit.pkg = null; }
    }
  }

  const allUnitDirs = new Set(units.map((u) => u.unitDir));
  return units.map((unit) => {
    const cargo = parsedCargoByDir.get(unit.unitDir) || null, pkg = unit.pkg || null;
    const unitDirLabel = unit.unitDir || '.';
    const docPath = unit.unitDir ? `${unit.unitDir}/GROUND_TRUTH.md` : 'GROUND_TRUTH.md';
    const crateName = cargo?.name || (cargo?.isWorkspace ? path.posix.basename(unit.unitDir || path.basename(root)) : '');
    const pkgName = typeof pkg?.name === 'string' ? pkg.name : '';
    const displayName = crateName && pkgName && crateName !== pkgName ? `${crateName} / ${pkgName}`
      : (crateName || pkgName || path.posix.basename(unit.unitDir || path.basename(root)));
    const kindLabel = cargo && pkg ? (cargo.isPackage ? 'Rust crate + npm package' : 'Cargo workspace + npm package')
      : cargo ? (cargo.isWorkspace && !cargo.isPackage ? 'Cargo workspace' : 'Rust crate') : 'npm package';
    const workspaceStatus = computeWorkspaceStatus(unit, cargo, rootCargo, subWorkspaces);
    const dependencies = [...new Set([...(cargo?.dependencies || []), ...Object.keys(pkg?.dependencies || {})])];
    const optionalDependencies = [...new Set([...(cargo?.optionalDependencies || []), ...Object.keys(pkg?.optionalDependencies || {})])];
    const code = analyzeUnitCode(unit, allUnitDirs, skipSet);
    const { title, text } = renderCard({
      displayName, unitDirLabel, kindLabel, version: cargo?.version || pkg?.version || '',
      workspaceStatus, description: pkg?.description || cargo?.description || '', code, dependencies, optionalDependencies,
    });
    return {
      path: docPath, text, kind: 'truth', title,
      meta: {
        unitDir: unitDirLabel, name: displayName, kindLabel, workspaceStatus,
        sourceFiles: code.sourceFileCount, nonBlankLoc: code.nonBlankLoc, testFiles: code.testFileCount,
        testFns: code.testFnCount, totalStubHits: code.totalStubHits, stubCounts: code.stubCounts,
      },
    };
  });
}

function main() {
  const argv = process.argv.slice(2);
  const get = (f, d = null) => { const i = argv.indexOf(f); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('Usage: node scripts/truth-cards.mjs --repo <dir> [--limit N] [--json]');
    return;
  }
  const repo = path.resolve(get('--repo', '.'));
  if (!fs.existsSync(repo)) { console.error(`Repository path not found: ${repo}`); process.exit(2); }
  const limitRaw = Number.parseInt(get('--limit', ''), 10);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : null;
  const fullDocs = buildTruthDocs(repo);
  const docs = limit ? fullDocs.slice(0, limit) : fullDocs;
  const publicDocs = docs.map(({ path: p, text, kind, title }) => ({ path: p, text, kind, title }));
  if (argv.includes('--json')) {
    const countIf = (pred) => fullDocs.filter(pred).length;
    console.log(JSON.stringify({
      repo, totalCards: fullDocs.length, returnedCards: publicDocs.length,
      rustCrates: countIf((d) => d.meta.kindLabel.includes('Rust')),
      npmPackages: countIf((d) => d.meta.kindLabel.includes('npm')),
      excludedCrates: countIf((d) => d.meta.workspaceStatus.includes('EXCLUDED')),
      subWorkspaceUnits: countIf((d) => d.meta.workspaceStatus.includes('sub-workspace')),
      danglingCrates: countIf((d) => d.meta.workspaceStatus.includes('dangling')),
      unitsWithStubs: countIf((d) => d.meta.totalStubHits > 0),
      totalStubHits: fullDocs.reduce((acc, d) => acc + d.meta.totalStubHits, 0),
      cards: publicDocs,
    }, null, 2));
    return;
  }
  console.log(`Generated ${fullDocs.length} ground-truth cards for ${repo} (showing ${publicDocs.length})`);
  for (const doc of publicDocs) console.log(`\n=== ${doc.path} (${doc.text.length} chars) ===\n${doc.text}`);
}

if (isDirectInvocation(import.meta.url)) main();
