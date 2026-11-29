#!/usr/bin/env node
// reconcile-project.mjs — THE one policy for how a project launches rUv's stack, encoded once.
//
// WHY (2026-07-14, the day the whole disease was finally mapped):
// Four generations of `claude-flow init`, publishing the same product under three names
// (claude-flow, @claude-flow/cli, ruflo — ADR-046's deliberate dual-umbrella), wrote 165 npx hook
// commands and 26 npx MCP servers across this machine's projects. Every one of them launches rUv's
// product through npx — a fresh download into a temp cache — instead of the ONE global binary.
// That single pattern produced every symptom of the day: shadow package copies that "came back"
// after every purge, 72 orphaned daemons (PPID 1, >24h old), sessions running TWO ruflo MCP
// servers at once, thousands of junk telemetry rows drowning AgentDB, and version drift the
// update-nag couldn't see. rUv's CURRENT init (v3.30.1, read from the shipped tarball) still
// plants the npx MCP form — so this tool is not a one-time migration, it is the STANDING policy,
// run nightly, healing anything that re-plants within 24 hours.
//
// THE POLICY (one sentence): a project launches ruflo hooks through the ONE shared handler
// (~/.claude/helpers/hook-handler.cjs — verified present and working), inherits the ONE global
// MCP server (~/.claude.json), and contains no npx invocation of any rUv package, no dead hook,
// and no empty hook.
//
// DISCIPLINE (the day's lessons, enforced in code):
//  - backup before touching; strict-JSON re-parse after writing; report every change
//  - UNKNOWN is never PASS: a file that cannot be parsed (even after trailing-comma repair) is
//    reported loudly and skipped — never guessed at
//  - idempotent: the canonical forms it writes do not match its own npx patterns, so a second
//    run reports zero changes (this is asserted by the test suite)
//  - out-of-scope products (agentic-payments) and compound commands with live fallbacks are
//    FLAGGED, not silently "fixed" — surgical changes only

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findProjects } from '../plugin/scripts/memory-doctor.mjs';
import { isDirectInvocation } from '../plugin/scripts/entrypoint.mjs';

const HOME = os.homedir();

function isExecutableFile(candidate) {
  try {
    if (!fs.statSync(candidate).isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve a tool binary in enterprise-safe priority order:
 *   1. Project-local `./node_modules/.bin/<name>`
 *   2. Active `PATH` (covers mise/nvm/volta/Homebrew/system installs)
 *   3. `~/.local/share/mise/shims/<name>`
 *   4. `$npm_config_prefix/bin` or `~/.npm-global/bin` fallback
 */
export function resolveToolBinary(name, { projectDir = null, env = process.env, home = HOME } = {}) {
  const suffixes = process.platform === 'win32' ? ['.cmd', '.exe', ''] : [''];
  if (projectDir) {
    const localDir = path.join(projectDir, 'node_modules', '.bin');
    for (const ext of suffixes) {
      const cand = path.join(localDir, `${name}${ext}`);
      if (isExecutableFile(cand)) return { command: cand, source: 'local-bin' };
    }
  }
  for (const dir of String(env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const ext of suffixes) {
      const cand = path.join(dir, `${name}${ext}`);
      if (isExecutableFile(cand)) return { command: cand, source: 'path' };
    }
  }
  const miseShims = path.join(home, '.local', 'share', 'mise', 'shims');
  for (const ext of suffixes) {
    const cand = path.join(miseShims, `${name}${ext}`);
    if (isExecutableFile(cand)) return { command: cand, source: 'mise' };
  }
  const prefixBins = [
    env.npm_config_prefix ? path.join(env.npm_config_prefix, process.platform === 'win32' ? '' : 'bin') : null,
    path.join(home, '.npm-global', 'bin'),
  ].filter(Boolean);
  for (const dir of prefixBins) {
    for (const ext of suffixes) {
      const cand = path.join(dir, `${name}${ext}`);
      if (isExecutableFile(cand)) return { command: cand, source: 'npm-global' };
    }
  }
  return { command: name, source: 'fallback' };
}

export function readRepoPinnedPackages(projectDir) {
  const pinned = new Set();
  if (!projectDir) return pinned;
  const pjPath = path.join(projectDir, 'package.json');
  if (!fs.existsSync(pjPath)) return pinned;
  try {
    const pkg = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      if (pkg && typeof pkg[field] === 'object' && pkg[field]) {
        for (const dep of Object.keys(pkg[field])) pinned.add(dep);
      }
    }
  } catch { /* ignore malformed package.json */ }
  return pinned;
}

const HANDLER = (verb) =>
  `sh -c 'D="\${CLAUDE_PROJECT_DIR:-.}"; [ -f "$D/.claude/helpers/hook-handler.cjs" ] || D="\${HOME}"; exec node "$D/.claude/helpers/hook-handler.cjs" ${verb}'`;
const STATUSLINE =
  `sh -c 'D="\${CLAUDE_PROJECT_DIR:-.}"; [ -f "$D/.claude/helpers/statusline.cjs" ] || D="\${HOME}"; exec node "$D/.claude/helpers/statusline.cjs"'`;

// Any npx invocation of the ruflo product family or ruvector. agentic-payments is DELIBERATELY
// absent: different product, flagged for a separate decision rather than silently rewritten.
const NPX_RUV = /npx\s+(?:-y\s+|--yes\s+)?(?:@claude-flow\/[\w-]+|claude-flow|ruflo|ruvector|ruv-swarm|flow-nexus|metaharness|@metaharness\/[\w-]+|agentic-qe|aqe)(?:@[\w.-]+)?/;
const GLOBAL_BINS = new Set(['ruv-swarm', 'flow-nexus']);

// npx `hooks <verb>` → the shared handler's verb. Mappings chosen from rUv's own current template
// (the healthy projects use exactly these verbs). daemon-start hooks are DROPPED outright: the
// global `ruflo daemon` self-manages (12h TTL); session-spawned npx daemons are how 72 orphans
// accumulated.
const VERB_MAP = [
  [/hooks\s+pre-command\b/, 'pre-bash'],
  [/hooks\s+post-command\b/, 'post-bash'],
  [/hooks\s+pre-bash\b/, 'pre-bash'],
  [/hooks\s+post-bash\b/, 'post-bash'],
  [/hooks\s+pre-edit\b/, 'pre-edit'],
  [/hooks\s+post-edit\b/, 'post-edit'],
  [/hooks\s+pre-task\b/, 'route'],
  [/hooks\s+post-task\b/, 'post-task'],
  [/hooks\s+task-completed\b/, 'post-task'],
  [/hooks\s+session-end\b/, 'session-end'],
  [/hooks\s+session-restore\b/, 'session-restore'],
  [/hooks\s+session-start\b/, 'session-restore'],
  [/hooks\s+route\b/, 'route'],
  [/hooks\s+suggest-context\b/, 'route'],
  [/hooks\s+notify\b/, 'notify'],
  [/hooks\s+track-notification\b/, 'notify'],
  [/memory\s+store\s+--namespace\s+notifications\b/, 'notify'],
  [/hooks\s+pre-compact\s+--auto\b/, 'compact-auto'],
  [/hooks\s+pre-compact\b/, 'compact-manual'],
];

function rewriteHookCommand(cmd, log) {
  if (!NPX_RUV.test(cmd)) return cmd;
  if (/daemon\s+start/.test(cmd)) { log('DROP  npx daemon-start hook (global daemon self-manages)'); return null; }
  if (/hooks\s+statusline/.test(cmd)) { log('REWRITE statusline -> shared statusline.cjs'); return STATUSLINE; }
  if (/hooks\s+teammate-idle/.test(cmd)) { log('DROP  npx teammate-idle (no handler equivalent; advisory-only hook)'); return null; }
  for (const [re, verb] of VERB_MAP) {
    if (re.test(cmd)) { log(`REWRITE npx hook -> handler ${verb}`); return HANDLER(verb); }
  }
  log(`FLAG  npx-rUv command with no mapping — left untouched, needs a human: ${cmd.slice(0, 90)}`);
  return cmd;
}

// A command is DEAD only when its sole action is a script that does not exist. Compound commands
// with live fallbacks (`x.js || npm run y || true`) are flagged, never dropped — surgical only.
function isDeadOrEmpty(cmd, projDir, log) {
  if (!cmd || !cmd.trim()) { log('DROP  empty-string hook'); return true; }
  if (/\|\|/.test(cmd.replace(/\|\|\s*true\s*$/, ''))) return false; // has a real fallback
  const m = cmd.match(/^(?:\/bin\/)?(?:bash|sh)?\s*(?:-c\s*)?["']?\s*((?:"?\$CLAUDE_PROJECT_DIR"?|~|\.|\/)[^\s"';|&]+\.(?:sh|mjs|cjs|js|py))/);
  if (!m) return false;
  const resolved = m[1]
    .replace(/^"?\$CLAUDE_PROJECT_DIR"?/, projDir)
    .replace(/^\$\{CLAUDE_PLUGIN_ROOT\}/, ' ') // unresolvable → cannot verify → not dead
    .replace(/^~/, HOME)
    .replace(/^\./, projDir);
  if (resolved.includes(' ')) return false;
  if (!fs.existsSync(resolved)) { log(`DROP  dead hook (script missing): ${m[1].slice(0, 70)}`); return true; }
  return false;
}

// Tolerant read: strict JSON first; then trailing-comma repair (the exact corruption found in the
// four broken files — same template, `,]`/`,}` syntax). Anything still unparseable is SKIPPED and
// reported — never guessed.
function readConfig(file) {
  const raw = fs.readFileSync(file, 'utf8');
  try { return { json: JSON.parse(raw), repaired: false }; } catch { /* try repair */ }
  let fixed = raw.replace(/,(\s*[}\]])/g, '$1');
  try { return { json: JSON.parse(fixed), repaired: true }; } catch { /* second repair below */ }
  // MISSING commas between members (Red Clover Inn's exact corruption): a simple value at end of
  // line, next line opens a new key. Insert the comma; repeat until stable; then strict-parse.
  let prev;
  do { prev = fixed; fixed = fixed.replace(/("(?:[^"\\]|\\.)*"\s*:\s*(?:"(?:[^"\\]|\\.)*"|true|false|null|-?[\d.]+))(\s*\n\s*")/g, '$1,$2'); } while (fixed !== prev);
  try { return { json: JSON.parse(fixed), repaired: true }; } catch { return { json: null, repaired: false }; }
}

export function reconcileSettings(file, projDir, apply, changes) {
  const log = (m) => changes.push(`    ${m}`);
  const { json: s, repaired } = readConfig(file);
  if (!s) { changes.push(`    ⛔ UNPARSEABLE even after repair — SKIPPED (human needed): ${file}`); return { touched: false, skipped: true }; }
  if (repaired) log('REPAIR broken JSON (trailing commas — the corrupt claude-flow template)');
  let touched = repaired;

  // hooks: walk every event group, rewrite/drop commands
  if (s.hooks && typeof s.hooks === 'object') {
    for (const [event, groups] of Object.entries(s.hooks)) {
      const list = Array.isArray(groups) ? groups : [groups]; // tolerate the old object shape
      for (const g of list) {
        const hookArr = Array.isArray(g?.hooks) ? g.hooks : (g && typeof g === 'object' && g.command ? [g] : []);
        for (let i = hookArr.length - 1; i >= 0; i--) {
          const h = hookArr[i];
          if (typeof h?.command !== 'string') continue;
          if (isDeadOrEmpty(h.command, projDir, log)) { hookArr.splice(i, 1); touched = true; continue; }
          const nu = rewriteHookCommand(h.command, log);
          if (nu === null) { hookArr.splice(i, 1); touched = true; }
          else if (nu !== h.command) { h.command = nu; touched = true; }
        }
      }
      // prune emptied structures
      if (Array.isArray(groups)) {
        s.hooks[event] = groups.filter((g) => (Array.isArray(g?.hooks) ? g.hooks.length : (g?.command)));
        if (s.hooks[event].length === 0) { delete s.hooks[event]; touched = true; }
      }
    }
  }
  if (s.statusLine?.command && NPX_RUV.test(s.statusLine.command)) {
    log('REWRITE statusLine -> shared statusline.cjs'); s.statusLine.command = STATUSLINE; touched = true;
  }
  // permissions: the product's own npx allowlist entries (verified: zero custom ones anywhere)
  if (Array.isArray(s.permissions?.allow)) {
    const before = s.permissions.allow.length;
    s.permissions.allow = s.permissions.allow.filter((p) => !NPX_RUV.test(p));
    if (s.permissions.allow.length !== before) { log(`REMOVE ${before - s.permissions.allow.length} npx-rUv allowlist entr(ies)`); touched = true; }
  }
  // a server we delete from .mcp.json must not stay pinned by name here
  if (Array.isArray(s.enabledMcpjsonServers)) {
    const before = s.enabledMcpjsonServers.length;
    s.enabledMcpjsonServers = s.enabledMcpjsonServers.filter((n) => n !== 'claude-flow');
    if (s.enabledMcpjsonServers.length !== before) { log('REMOVE claude-flow from enabledMcpjsonServers (server now inherited globally)'); touched = true; }
  }

  if (touched && apply) {
    fs.copyFileSync(file, `${file}.bak-reconcile-${STAMP}`);
    fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n');
    JSON.parse(fs.readFileSync(file, 'utf8')); // verify what we wrote
  }
  return { touched, skipped: false };
}

const STAMP = process.env.RECONCILE_STAMP || 'run';

export function reconcileMcp(file, apply, changes, { projectDir = path.dirname(file), env = process.env, home = HOME } = {}) {
  const log = (m) => changes.push(`    ${m}`);
  const { json: j, repaired } = readConfig(file);
  if (!j) { changes.push(`    ⛔ UNPARSEABLE .mcp.json — SKIPPED: ${file}`); return { touched: false, skipped: true }; }
  let touched = repaired;
  const pinned = readRepoPinnedPackages(projectDir);
  for (const [name, v] of Object.entries(j.mcpServers || {})) {
    const full = [v.command, ...(v.args || [])].join(' ');
    if (!/\bnpx\b/.test(full)) continue;
    if (/agentic-payments/.test(full)) { log(`FLAG  npx agentic-payments MCP — different product, needs a separate decision`); continue; }
    if (!NPX_RUV.test(full)) { log(`FLAG  non-rUv npx MCP left alone: ${name}`); continue; }
    // strip npx/-y/pkg@tag, keep whatever remains
    const rest = (v.args || []).filter((a) => !/^(-y|--yes)$/.test(a) && !/^(@claude-flow\/[\w-]+|claude-flow|ruflo|ruvector|ruv-swarm|flow-nexus|metaharness|@metaharness\/[\w-]+|agentic-qe|aqe)(@[\w.-]+)?$/.test(a));
    const pkgMatch = full.match(/npx\s+(?:-y\s+|--yes\s+)?((?:@claude-flow\/[\w-]+|claude-flow|ruflo|ruvector|ruv-swarm|flow-nexus|metaharness|@metaharness\/[\w-]+|agentic-qe|aqe))/);
    const matchedPkg = pkgMatch?.[1] || '';
    const isRuvector = matchedPkg === 'ruvector';
    const other = GLOBAL_BINS.has(matchedPkg) ? matchedPkg : null;
    const binName = other || (isRuvector ? 'ruvector' : matchedPkg === 'agentic-qe' || matchedPkg === 'aqe' ? 'aqe' : 'ruflo');
    const isPinned = Boolean(
      matchedPkg && (
        pinned.has(matchedPkg)
        || (['claude-flow', '@claude-flow/cli', 'ruflo'].includes(matchedPkg)
          && (pinned.has('ruflo') || pinned.has('@claude-flow/cli') || pinned.has('claude-flow')))
      )
    );
    const resolved = resolveToolBinary(binName, { projectDir, env, home });

    if (isPinned) {
      log(`KEEP  mcp server "${name}" (repo-pinned dependency "${matchedPkg}" in package.json)`);
      continue;
    }
    if (resolved.source === 'local-bin') {
      log(`REWRITE mcp server "${name}" -> repo-local ${resolved.command}`);
      j.mcpServers[name] = { ...v, command: resolved.command, args: rest }; touched = true; continue;
    }
    if (other) {
      log(`REWRITE mcp server "${name}" -> ${other} binary (${resolved.source}: ${resolved.command})`);
      j.mcpServers[name] = { ...v, command: resolved.command, args: rest }; touched = true; continue;
    }
    if (!isRuvector && rest.join(' ') === 'mcp start') {
      log(`DELETE mcp server "${name}" (exact duplicate of the global ruflo server — now inherited)`);
      delete j.mcpServers[name]; touched = true;
    } else {
      log(`REWRITE mcp server "${name}" -> ${resolved.source} binary ${resolved.command} (custom args preserved: ${rest.join(' ').slice(0, 50)})`);
      j.mcpServers[name] = { ...v, command: resolved.command, args: rest }; touched = true;
    }
  }
  if (touched && apply) {
    fs.copyFileSync(file, `${file}.bak-reconcile-${STAMP}`);
    fs.writeFileSync(file, JSON.stringify(j, null, 2) + '\n');
    JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  return { touched, skipped: false };
}

// ── sweep enumeration: every dir with a Claude config, vendored trees excluded ──

if (isDirectInvocation(import.meta.url)) {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const projArg = args.includes('--project') ? args[args.indexOf('--project') + 1] : null;

  const targets = projArg ? [path.resolve(projArg)] : findProjects(path.join(HOME, 'Code'));
  let touchedCount = 0, skippedCount = 0, flaggedLines = [];
  for (const proj of targets) {
    const changes = [];
    let t = false, sk = false;
    for (const f of ['.claude/settings.json', '.claude/settings.local.json']) {
      const p = path.join(proj, f);
      if (!fs.existsSync(p)) continue;
      const r = reconcileSettings(p, proj, apply, changes);
      t = t || r.touched; sk = sk || r.skipped;
    }
    const mcp = path.join(proj, '.mcp.json');
    if (fs.existsSync(mcp)) { const r = reconcileMcp(mcp, apply, changes, { projectDir: proj }); t = t || r.touched; sk = sk || r.skipped; }
    if (changes.length) {
      console.log(`${t ? (apply ? '✏️ ' : '→ ') : '  '}${proj.replace(HOME + '/Code/', '')}`);
      changes.forEach((c) => console.log(c));
      flaggedLines.push(...changes.filter((c) => c.includes('FLAG') || c.includes('⛔')));
    }
    if (t) touchedCount++;
    if (sk) skippedCount++;
  }
  console.log(`\n${apply ? 'APPLIED' : 'DRY-RUN'}: ${touchedCount} project(s) ${apply ? 'changed' : 'would change'} of ${targets.length} scanned · skipped(unparseable): ${skippedCount} · flags: ${flaggedLines.length}`);
  process.exit(skippedCount ? 1 : 0);
}
