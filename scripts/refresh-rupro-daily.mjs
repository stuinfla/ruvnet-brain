#!/usr/bin/env node
// refresh-rupro-daily.mjs — Incremental daily refresh of private cognitum-one/ruflo-ui ("RuPro")
// into the local RuvNet Brain KB (~/.cache/ruvnet-brain/kb/cognitum-ruflo-ui.big.rvf).
//
// Safe & fast:
//   - Fences cognitum-ruflo-ui in PRIVATE-STORES.json BEFORE any write.
//   - Pulls latest cognitum-one/ruflo-ui into a clean local staging clone, excluding noisy
//     CI evidence/fixture dumps so retrieval stays sharp and incremental updates finish in seconds.
//   - Uses kb/forge-refresh.mjs (exact same bge-768 RVF pipeline) + scripts/build-symbols.mjs.
//   - Stamps updateManaged:false + origin:'local-ingest' so public Brain updates preserve it.
//
// Usage:
//   node scripts/refresh-rupro-daily.mjs [--shards 4]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FULL_HINTS } from './full-hints.mjs';
import { storeRoot } from '../kb/store-root.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (f, d) => { const i = process.argv.indexOf(f); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const SHARDS = arg('--shards', process.env.RUVNET_BIG_SHARDS || '4');
const CLONE_DIR = path.join(ROOT, 'clones', 'ruflo-ui');
const KB_DIR = storeRoot();

const KEEP_IMPL_DOCS = [
  'guided-workflows.md',
  'remote-access.md',
  'ruos-tool-surfaces.md',
  'library-plugin-architecture.md',
  'mobile-build.md',
  'coverage.md',
];

const PRUNE_PATHS = [
  'docs/evidence',
  'apps/simulator',
  'tests',
  'overlays',
  '.claude',
  '.github',
];

function run(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: 'inherit', ...opts });
}

function rmSafe(target) {
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true });
  }
}

console.log(`[rupro-refresh] target KB: ${KB_DIR}`);
fs.mkdirSync(path.dirname(CLONE_DIR), { recursive: true });

if (!fs.existsSync(path.join(CLONE_DIR, '.git'))) {
  console.log('[rupro-refresh] cloning cognitum-one/ruflo-ui (shallow)...');
  run('git', ['clone', '--depth', '1', 'https://github.com/cognitum-one/ruflo-ui', CLONE_DIR]);
} else {
  console.log('[rupro-refresh] fetching latest cognitum-one/ruflo-ui...');
  run('git', ['-C', CLONE_DIR, 'fetch', '--depth', '1', 'origin']);
  run('git', ['-C', CLONE_DIR, 'reset', '--hard', 'origin/HEAD']);
}

// Keep curated implementation docs, prune bulky CI evidence/fixture noise from local staging view.
const implDir = path.join(CLONE_DIR, 'docs', 'implementation');
const keepDir = path.join(CLONE_DIR, 'docs', 'implementation-keep');
if (fs.existsSync(implDir)) {
  fs.mkdirSync(keepDir, { recursive: true });
  for (const file of KEEP_IMPL_DOCS) {
    const src = path.join(implDir, file);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(keepDir, file));
  }
  rmSafe(implDir);
  fs.renameSync(keepDir, implDir);
}
for (const rel of PRUNE_PATHS) {
  rmSafe(path.join(CLONE_DIR, rel));
}

const full = FULL_HINTS['cognitum-ruflo-ui'] || 'apps/installer,packages,services,scripts,library-plugins,service-plugins,config,tools,docs/adr,docs/user-guide,docs/development,docs/installer,docs/product,docs/ddd';
// Ensure private fence & RuPro aliases exist in live KB BEFORE ingest so updater preserves it.
const liveFencePath = path.join(KB_DIR, 'PRIVATE-STORES.json');
try {
  const fence = fs.existsSync(liveFencePath) ? JSON.parse(fs.readFileSync(liveFencePath, 'utf8')) : { privateStores: [] };
  if (!Array.isArray(fence.privateStores)) fence.privateStores = [];
  if (!fence.privateStores.includes('cognitum-ruflo-ui')) {
    fence.privateStores.push('cognitum-ruflo-ui');
    fence.privateStores.sort();
    fs.writeFileSync(liveFencePath, `${JSON.stringify(fence, null, 2)}\n`);
  }
} catch { /* non-fatal */ }

const liveAliasPath = path.join(KB_DIR, 'repo-aliases.json');
try {
  const aliases = fs.existsSync(liveAliasPath) ? JSON.parse(fs.readFileSync(liveAliasPath, 'utf8')) : {};
  aliases['cognitum-ruflo-ui'] = ['rupro', 'RuPro', 'ruPro', 'RuotPro', 'ruflo-ui', 'RuFlo UI', 'cognitum ruflo-ui', 'cognitum rupro'];
  fs.writeFileSync(liveAliasPath, `${JSON.stringify(aliases, null, 2)}\n`);
} catch { /* non-fatal */ }

run(process.execPath, [
  path.join(ROOT, 'scripts', 'ingest-repo.mjs'),
  '--name', 'cognitum-ruflo-ui',
  '--org', 'cognitum-one',
  '--source', CLONE_DIR,
  '--full', full,
], {
  cwd: ROOT,
  env: { ...process.env, RUVNET_BIG_SHARDS: String(SHARDS) },
});

console.log('[rupro-refresh] done — cognitum-ruflo-ui is current and searchable.');
