#!/usr/bin/env node
// hook-shim.mjs — the Stable Spine's hook dispatcher (ADR-023, docs/INTELLIGENT-UPDATING.md §3).
//
// THE ONE JOB: make hook BEHAVIOR update without a Claude Code restart. CC freezes
// ${CLAUDE_PLUGIN_ROOT} at boot (a version-named cache dir), so any hook command pointing there is
// trapped at the boot-time version. This shim is the only thing hooks.json points at; it resolves
// the ACTIVE generation from ~/.cache/ruvnet-brain/active.json ONCE per invocation and executes the
// hook body from that immutable versions/<v>/ tree. Update = rewrite active.json (atomic, by
// scripts/update-apply.mjs) → the very next hook fire runs the new code. No restart.
//
// SHELL CONTRACT (this file is boot-frozen — treat as near-frozen ABI, per DDD-0003):
//   • Self-contained: node:fs/path/os/child_process/url builtins, plus the sibling
//     hook-shim-bash.mjs (bash-interpreter resolution, issue #38) — colocated in this same
//     boot-frozen scripts/ dir, never resolved from the spine. No imports from the hook BODY.
//   • Typed dispatch table (red-team findings 15/16/30): each hook declares its file, interpreter,
//     and mode. `blocking` hooks propagate their exact exit code; `advisory` hooks can never block
//     a turn — any failure,
//     including a missing file, exits 0.
//   • Containment (finding 13): a codeRoot is honored ONLY if it resolves under
//     ~/.cache/ruvnet-brain/versions/ — or is the explicit dev-mode checkout declared in
//     ~/.cache/ruvnet-brain/dev.json (finding 24).
//   • Loud fallback (finding 25): no spine / broken spine / missing body file → run the sibling in
//     ${CLAUDE_PLUGIN_ROOT} AND emit one stderr line naming the frozen fallback, so a broken spine
//     can never masquerade as health. First-install (spine never seeded) stays quiet.
//   • Per-invocation consistency (finding 14, accepted middle): active.json is read once; the whole
//     invocation runs from one immutable tree — a hook never straddles two generations.
//   • Brain OFF is a CONTRACT PER HOOK, not one early-exit (ADR-054 §3): each table entry declares
//     `offBehavior`, resolved ONCE per invocation against the sentinel (see BRAIN_OFF below).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { advisoryBudgetFor, recordContextBudget } from './hook-context-budget.mjs';
import { fileURLToPath } from 'node:url';
import { resolveBash, skipNoBash } from './hook-shim-bash.mjs';
import { developmentHooksSuspended } from './development-maintenance.mjs';
import { sessionStartDeadlineAt } from './session-start-budget.mjs';

const circuitModulePromise = import('./hook-circuit.mjs').catch((error) => {
  if (error?.code === 'ERR_MODULE_NOT_FOUND') return null;
  throw error;
});

if (developmentHooksSuspended()) process.exit(0);

const BRAIN_HOME = process.env.RUVNET_BRAIN_HOME || path.join(os.homedir(), '.cache', 'ruvnet-brain');
const ACTIVE = path.join(BRAIN_HOME, 'active.json');
const DEV = path.join(BRAIN_HOME, 'dev.json');
const VERSIONS = path.join(BRAIN_HOME, 'versions');
// fileURLToPath, not URL.pathname: on Windows, pathname yields "/C:/…" which path.resolve mangles
// into "C:\C:\…" — the fallback silently pointed at a nonexistent tree (issue #38).
const PLUGIN_ROOT = process.env.CLAUDE_PLUGIN_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ── BRAIN OFF (ADR-054 §2/§4) — resolved ONCE, here, for the whole invocation. ──────────────────
//
// A bare existsSync on the sentinel, on purpose and by contract. This file is BOOT-FROZEN, so it may
// not import scripts/brain-state.mjs (that module lives in the spine, outside this frozen tree, and
// an import of it would reintroduce exactly the version-straddling this shim exists to prevent).
// The duplication is deliberate and is held by test, not by comment: tests/unit/brain-off.test.mjs
// drives the REAL shim against the REAL sentinel path, so a drift between the two copies goes red.
//
// The read happens once and is carried through the rest of the invocation (ADR-054 §4, per-operation
// snapshot) — a hook must never straddle a mid-flight flip any more than it straddles two generations.
// statSync, not existsSync: existsSync does not throw on EACCES, it returns false — so an unreadable
// state directory reported "no sentinel" and silently switched a user's brain back on. Only genuine
// absence (ENOENT/ENOTDIR) means ON; every other error means we cannot tell, and "cannot tell" must
// not override a choice the user already made. Same rule, same codes, as scripts/brain-state.mjs.
const BRAIN_STATE_DIR = process.env.RUVNET_BRAIN_STATE_DIR || path.join(os.homedir(), '.config', 'ruvnet-brain');
let BRAIN_OFF = false;
try { fs.statSync(path.join(BRAIN_STATE_DIR, 'brain-off')); BRAIN_OFF = true; }
catch (e) { BRAIN_OFF = !(e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')); }

// Issue #592 Gap 2: per-project `scope: "off"` in owner-local project-dials.json silences ALL Brain
// hooks for that project (pure node:fs + path, preserving the boot-frozen ABI with zero extra imports).
function isProjectScopeOff() {
  try {
    const dialsFile = process.env.RUVNET_PROJECT_DIALS_FILE || path.join(BRAIN_STATE_DIR, 'project-dials.json');
    if (!fs.existsSync(dialsFile)) return false;
    const raw = JSON.parse(fs.readFileSync(dialsFile, 'utf8'));
    const projects = raw && typeof raw.projects === 'object' && !Array.isArray(raw.projects) ? raw.projects : null;
    if (!projects) return false;
    const cwdRaw = process.env.CLAUDE_PROJECT_DIR || process.cwd();
    const norm = (p) => {
      try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); }
    };
    const cwd = norm(cwdRaw);
    let bestLen = -1;
    let bestDial = null;
    for (const [key, dial] of Object.entries(projects)) {
      if (!dial || typeof dial !== 'object') continue;
      const target = norm(key);
      if (cwd === target || cwd.startsWith(target.endsWith(path.sep) ? target : `${target}${path.sep}`)) {
        if (target.length > bestLen) {
          bestLen = target.length;
          bestDial = dial;
        }
      }
    }
    return bestDial?.scope === 'off';
  } catch {
    return false;
  }
}
if (isProjectScopeOff()) process.exit(0);

// The dispatch table — hook id → { file (relative to <codeRoot>/plugin/scripts), interpreter, mode,
// offBehavior }. Adding a hook here is a SHELL change (requiresRestart); changing a BODY never is.
//
// `offBehavior` is the per-plane OFF contract (ADR-054 §3), as DATA rather than as ifs scattered
// through nine scripts. Both duel reviewers converged on why one boolean kill-switch is wrong: it
// either lies about being off (something keeps speaking) or it over-kills (it removes protections
// that have nothing to do with retrieval). So each hook states its own answer:
//
//   'silence' — this hook exists to advertise, ground, or learn. Off means it does not run at all
//               and writes ZERO bytes. Nothing downstream can tell it apart from not being installed.
//   'run'     — this protection/audit remains relevant without retrieval. route-dispatch records
//               inherited-model fan-out; design-wall stops an ungraded surface shipping;
//               protect-state guards the user's own consent record.
//               None becomes acceptable because retrieval is off.
//   'partial' — the hook splits INTERNALLY. session-start-core still runs the auto-updater heartbeat, the
//               GONG health alarm and the SLA banner (an off machine must still receive fixes,
//               otherwise the fix for an off-state bug can never arrive) while suppressing every
//               advertising byte. The snapshot is forwarded as RUVNET_BRAIN_OFF so the body reads
//               ONE resolved answer instead of racing the filesystem again mid-run.
const TABLE = {
  'session-start':    { file: 'session-start-core.mjs', interpreter: 'node', mode: 'advisory', offBehavior: 'partial' },
  'ground-ruvnet':    { file: 'ground-ruvnet.sh',    interpreter: 'bash', mode: 'advisory', offBehavior: 'silence', stdinBytes: 32768 },
  // Capacity advice is a Brain prompt hint; OFF must not execute its resource probes or steer work.
  'capacity-aware-parallel-work': { file: 'capacity-aware-parallel-work.mjs', interpreter: 'node', mode: 'advisory', offBehavior: 'silence', stdinBytes: 32768 },
  // ADR-063 / issue #103: `blocking` so an opt-in refusal can actually reach the host. The hook
  // still exits 0 for every user at the shipped default (managedMemoryBoundary=advise), so this
  // changes the CEILING of what it may do, not what it does.
  'hijack-ruvnet':    { file: 'hijack-ruvnet.sh',    interpreter: 'bash', mode: 'blocking', offBehavior: 'silence' },
  // Claude Code 2.1.220 consumes Agent/Task PreToolUse results after tool_dispatch_end (#84).
  // A refusal here would be late and therefore false enforcement; retain only bounded audit.
  'route-dispatch':   { file: 'route-dispatch.sh',   interpreter: 'bash', mode: 'advisory', offBehavior: 'run', stdinBytes: 65536 },
  'ground-before-write': { file: 'ground-before-write.sh', interpreter: 'bash', mode: 'blocking', offBehavior: 'run', stdinBytes: 65536 },
  'grounding-stamp': { file: 'grounding-stamp.sh', interpreter: 'bash', mode: 'advisory', offBehavior: 'silence' },
  'verify-interface': { file: 'verify-interface.sh', interpreter: 'bash', mode: 'advisory', offBehavior: 'silence' },
  'design-wall':      { file: 'design-wall.sh',      interpreter: 'bash', mode: 'blocking', offBehavior: 'run', stdinBytes: 65536 },
  // The consent guard (ADR-054 §3): it protects the OFF state itself, so it is the one hook that
  // matters MORE while the brain is off. 'run', permanently.
  'protect-state':    { file: 'protect-brain-state.sh', interpreter: 'bash', mode: 'blocking', offBehavior: 'run', stdinBytes: 65536 },
  // THE REFUSAL CHOKEPOINT (ADR-067). ONE PreToolUse decision, composed from every policy that could
  // refuse, with declared precedence and ONE reason. It replaces four independent hooks that could
  // each exit 2 on the same Write with no precedence and no shared context — the concrete form of
  // "constraints that collapse on each other". Same shape as 'unprompted-speech' one layer up: that
  // one is the sole writer of unprompted BYTES, this one is the sole author of a REFUSAL. The four
  // policies it consults are unchanged and still individually tested; the gate only composes them.
  'decision-gate':    { file: 'decision-gate.mjs',   interpreter: 'node', mode: 'blocking', offBehavior: 'run', stdinBytes: 1048576 },
  // H5 CORRECTION (2026-09-26): a first pass removed these two TABLE entries as "retired dead code",
  // since neither id is dispatched by plugin/hooks/hooks.json, plugin/hooks/codex-hooks.json, or this
  // repo's .claude/settings.json. That broke a REAL test:
  // tests/integration/codex-dispatch-cwd-divergence.test.mjs fires the genuine
  // codex-hook.mjs -> codex-hook-adapter.mjs -> hook-shim.mjs 'learn-capture' chain to prove a real,
  // shipped cross-host CWD-divergence fix (learn-capture.sh's project-containment check, #85/#107) —
  // it needs the id to actually resolve through this TABLE, exactly as continuity-hook-policy.mjs's
  // own header already says: "remains reachable through hook-shim's dispatch table by explicit
  // invocation". Restored. wired-check.mjs's H6 fix does not depend on these keys existing either
  // way — it stopped trusting hook-shim.mjs as a blind generic spawner, not their presence here.
  'learn-capture':    { file: 'learn-capture.mjs',   interpreter: 'node', mode: 'advisory', offBehavior: 'silence', stdinBytes: 65536 },
  // 1 MiB, not 64 KiB: the Stop payload now carries `last_assistant_message`, and a long closing
  // message truncated mid-JSON would parse as `{}` and silently drop the whole capture.
  'session-snapshot': { file: 'session-snapshot-hook.mjs', interpreter: 'node', mode: 'advisory', offBehavior: 'run', stdinBytes: 1048576 },
  'md-stamp':         { file: 'md-stamp.mjs',        interpreter: 'node', mode: 'advisory', offBehavior: 'silence' },
  // THE EXTERNAL-SIGNAL WATCH PLANE, W1 OBSERVED (ADR-058 §D3; DDD-0013 Context 2). PostToolUse,
  // matcher ^Bash$ (anchored — an unanchored matcher is F3/F4). Classifies gh/vercel/netlify/npm
  // publish/git push in EXECUTABLE POSITION (hook-input.mjs's findInvocations(), never a grep) and,
  // on a successful `git push`, opens a pending CI-verdict debt that scripts/signal-watch.mjs (a
  // SEPARATE process, SEPARATE cadence) resolves later via `gh run list`. offBehavior 'silence' per
  // the ADR's explicit instruction: this plane observes and advises, it never guards money or
  // honesty on its own — the git-push debt it opens is only ever SURFACED (never gated) by
  // session-start-core.mjs, and that surfacing already lives under SessionStart's 'partial' contract.
  'signal-watch':     { file: 'signal-watch.mjs',    interpreter: 'node', mode: 'advisory', offBehavior: 'silence' },
  'routing-outcome':  { file: 'routing-outcome-capture.mjs', interpreter: 'node', mode: 'advisory', offBehavior: 'run' },
  // Claude Code's synchronous TeammateIdle boundary can prevent a worker slot from going unused
  // while its host-owned shared ledger has ready work. The body is read-only and fail-open; exit 2
  // is reserved for one proved, unassigned, dependency-ready task. Codex has no equivalent event.
  'swarm-slot-recycler': { file: 'swarm-slot-recycler.mjs', interpreter: 'node', mode: 'blocking', offBehavior: 'run', stdinBytes: 65536 },
  // The unprompted-speech chokepoint (ADR-040 / DDD-0004). ONE runtime is the sole writer of
  // user-facing bytes for every unprompted hook: it spawns the real producers (anticipate, lesson)
  // in candidate mode, applies the per-channel policy, and writes the final envelope itself. `channel`
  // marks it as the unprompted seam. It is mode:'blocking' on purpose — the runtime decides its own
  // exit code, and an opted-in lesson BLOCK must propagate as exit 2 (an advisory delivery is exit 0
  // and passes straight through; a spawn error is exit 1, which CC treats as a non-blocking notice).
  // The CC event name is forwarded to the runtime as an extra argv (see runHook's arg plumbing).
  // Issue #577: 1 MiB stdin ceiling matches unprompted-runtime.mjs / lesson-hooks.sh / hook-input.mjs
  // so valid JSON payloads up to 1 MiB are never truncated at 64 KiB before dispatch.
  'unprompted-speech': { file: 'unprompted-runtime.mjs', interpreter: 'node', mode: 'blocking', channel: 'unprompted', offBehavior: 'silence', stdinBytes: 1048576 },
  // THE LIFECYCLE PLANE (ADR-055 §2, build item 1). Stop was the ONE registered hook that bypassed
  // this table entirely — hooks.json pointed straight at continuation-gate.mjs, so it had no mode,
  // no offBehavior, and no spine resolution, contradicting this file's own `_note` and leaving
  // ADR-054's off-contract undefined for the only event that can force a turn to continue
  // (ADR-055 F5/F14). Routing it here costs nothing behaviourally — `mode:'advisory'` forces exit 0
  // exactly as the `|| true` it replaces did — and buys the two things F5 was about: a hot body via
  // the spine, and a declared answer to "what happens when the brain is off".
  //
  // offBehavior 'run', DECIDED (ADR-055 left this open by name: "Stop — undecided today, F5).
  // ADR-054's rule is the discriminator, applied literally: 'silence' is for hooks whose job is to
  // ADVERTISE, GROUND, or LEARN; 'run' is for walls that guard money or honesty rather than
  // retrieval. The continuation gate does none of the first three — it reads the user's own work
  // ledger, needs no corpus, no network and no brain — and it does the last: ADR-043 exists because
  // a turn ending clean on an open commitment is a dishonest turn. Switching retrieval off is not
  // consent to abandon work mid-goal, and a gate that disarmed itself there would be the ADR-054
  // over-kill failure exactly.
  // FORWARD NOTE, deliberately not pre-declared: ADR-055 §3.4 gives this gate a SECOND input —
  // grounding debt — which IS brain-dependent. When build item 6 lands, this entry becomes
  // 'partial' (work-ledger retained, grounding-debt bytes suppressed). Declaring 'partial' today
  // would declare a split that does not exist, which is the ceremony ADR-055 §4 refuses by name.
  'continuation-gate': { file: 'continuation-gate.mjs', interpreter: 'node', mode: 'advisory', offBehavior: 'run' },
  // THE "ANSWERED WITHOUT SEARCHING" PAIR (2026-09-12). ground-ruvnet's Gate 1 is a prompt-level
  // directive ("call search_ruvnet before asserting"), and a directive is advisory — nothing
  // checked whether the model actually complied before the turn ended. grounding-turn-mark records
  // Gate 1 firing at UserPromptSubmit (Stop's own payload carries no prompt text); grounding-turn-
  // gate reads that marker at Stop and forces continuation if no search_ruvnet call was recorded in
  // between (reusing grounding-stamp.sh's existing stamp evidence — see that file's own header).
  // Both are mode:'advisory' for the same reason continuation-gate is: a UserPromptSubmit hook's
  // silence contract has nothing to block, and Stop's own forcing mechanism is the stdout envelope,
  // not the exit code. offBehavior:'silence' on both — ADR-054's own discriminator names GROUNDING
  // as one of the three jobs 'silence' exists for, matching ground-ruvnet's classification exactly;
  // with the brain off there is no search_ruvnet to call, so forcing this would be hostile, not
  // enforcement (the same reasoning ground-before-write.sh's own BRAIN_OFF check already applies).
  'grounding-turn-mark': { file: 'grounding-turn-mark.mjs', interpreter: 'node', mode: 'advisory', offBehavior: 'silence' },
  'grounding-turn-gate': { file: 'grounding-turn-gate.mjs', interpreter: 'node', mode: 'advisory', offBehavior: 'silence' },
};

const hookId = process.argv[2];
// Native Claude supplies this exact registered plugin root; do not guess a host from absence.
if (['session-snapshot', 'continuation-gate', 'grounding-turn-mark', 'grounding-stamp', 'grounding-turn-gate'].includes(hookId)
    && process.env.RUVNET_HOOK_HOST === undefined && process.env.CLAUDE_PLUGIN_ROOT) {
  try {
    const ownPluginRoot = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
    if (fs.realpathSync(process.env.CLAUDE_PLUGIN_ROOT) === ownPluginRoot) process.env.RUVNET_HOOK_HOST = 'claude';
  } catch { /* Missing or mismatched native registration remains unknown. */ }
}


const entry = TABLE[hookId];
if (!entry) {
  process.stderr.write(`[hook-shim] unknown hook id: ${JSON.stringify(hookId)} — known: ${Object.keys(TABLE).join(', ')}\n`);
  process.exit(0); // an unknown id is a shell bug, but it must never block the user's turn
}

// The 'silence' contract, enforced before ANY work: no spine resolution, no spawn, no stderr — not
// even the loud-fallback line, because a broken spine is not news to a user who switched the brain
// off. Exit 0 unconditionally: a silenced hook is the absence of a hook, and the absence of a hook
// never blocks a turn. An unknown/absent offBehavior defaults to running, so a future entry that
// forgets to declare one fails toward the pre-ADR-054 behaviour rather than toward silent death.
if (BRAIN_OFF && entry.offBehavior === 'silence') process.exit(0);

// QUIET BY DEFAULT (owner, 2026-10-15). These advisory hooks only ever add text to a turn (advocacy offers,
// "ADRs are living plans", MetaHarness/QE offers, parallel-work sizing, the answered-without-searching
// nudge). None of them blocks or protects anything, and together they were the constant noise on every
// prompt. They stay registered and run only when RUVNET_STOP_NUDGES=full, so nothing is deleted and the
// tests still exercise them. The blocking hooks (decision-gate), the grounding directive and the silent
// capture hooks are unaffected.
// unprompted-speech is not exited (2026-10-25): its lesson channel is the only route a recorded correction
// takes to the next prompt, and exiting it whole silenced every learned lesson from 4.7.8 (D4 wire: 0 bytes).
// Quiet runs only its lesson/alarm producers; advocacy, promotion and anticipate offers stay silent.
function readAdvocacySetting(fallbackOnCorrupt = 1) {
  try {
    const sf = process.env.RUVNET_SETTINGS_FILE || path.join(process.env.HOME || os.homedir(), '.config', 'ruvnet-brain', 'settings.json');
    const st = JSON.parse(fs.readFileSync(sf, 'utf8'));
    const raw = st?.settings?.advocacy ?? st?.advocacy;
    if (raw === 'all') return 5;
    if (raw === 'important-only') return 3;
    if (raw === 'off') return 1;
    if (raw === undefined || raw === null) return 5;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallbackOnCorrupt;
  } catch (err) {
    return (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) ? 5 : fallbackOnCorrupt;
  }
}

const NUDGES_FULL = String(process.env.RUVNET_STOP_NUDGES || '').toLowerCase() === 'full';
const QUIET_BY_DEFAULT = new Set(['capacity-aware-parallel-work', 'grounding-turn-gate']);
if (QUIET_BY_DEFAULT.has(hookId) && !NUDGES_FULL) {
  const allowHighCapacity = hookId === 'capacity-aware-parallel-work'
    && process.env.RUVNET_STOP_NUDGES === undefined
    && readAdvocacySetting(3) >= 4;
  if (!allowHighCapacity) process.exit(0);
}
// Honor user's settings.json advocacy >= 2 (default is 5 = High per user-settings.mjs) when RUVNET_STOP_NUDGES is unset in env.
// LEVEL_POLICY inside unprompted-runtime.mjs enforces exact L1/L2/L3/L4-5 gating; never silently drop L2/L3 here.
let PROACTIVE_DIAL = false;
if (hookId === 'unprompted-speech' && process.env.RUVNET_STOP_NUDGES === undefined) {
  if (readAdvocacySetting(1) >= 2) PROACTIVE_DIAL = true;
}
const QUIET_SPEECH_CHANNELS = hookId === 'unprompted-speech' && !NUDGES_FULL && !PROACTIVE_DIAL ? 'lesson,alarm' : null;

// Read a bounded payload before dispatch. The ground body owns the quiet-prompt
// decision because it resolves canonical memory beyond the hook process's cwd.
let hookInput = null;
function readHookInput(limit) {
  return new Promise((resolve) => {
    const chunks = [];
    let bytes = 0;
    let settled = false;
    let idle;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(idle);
      process.stdin.pause();
      resolve(Buffer.concat(chunks));
    };
    const armIdle = () => {
      clearTimeout(idle);
      // Claude closes stdin immediately. The short idle boundary exists for malformed hosts and
      // selfcheck's intentionally-held pipe, so neither can freeze this already-running shim.
      idle = setTimeout(finish, 100);
      idle.unref?.();
    };
    process.stdin.on('data', (chunk) => {
      if (bytes < limit) {
        const kept = chunk.subarray(0, limit - bytes);
        chunks.push(kept);
        bytes += kept.length;
      }
      armIdle();
    });
    process.stdin.once('end', finish);
    process.stdin.once('error', finish);
    armIdle();
    process.stdin.resume();
  });
}

/**
 * THE LOUD FALLBACK, ONCE — not once per hook fire (2026-08-14).
 *
 * Finding 25 is right that a broken spine must never masquerade as health, and the message below is
 * KEPT verbatim for that reason. What was wrong was the CADENCE. Both fallback lines were written on
 * EVERY invocation, and this shim is registered ~19 times across the two manifests, on
 * UserPromptSubmit / PreToolUse / PostToolUse / Stop. Measured on a seeded-but-broken spine: five
 * consecutive fires of ONE hook id produced five identical stderr lines; a single prompt that runs a
 * few tools fires far more than five. stderr is precisely what a host renders as "hook error", so a
 * broken spine did not report itself once — it reported itself as the owner's literal complaint,
 * "a ton of hook errors".
 *
 * Loudness is a fair design choice. Loudness PER INVOCATION is not information; it is noise that
 * gets the whole surface muted, which is how a real warning stops being read.
 *
 * KEYED BY GENERATION + KIND, in a marker file — the same shape as skipNoBash's notice, and for the
 * same reason. The key changes when the spine changes, so a NEW breakage always announces itself
 * even if an older one was already reported.
 *
 * WHY A TTL RATHER THAN A TRUE SESSION ID, stated plainly rather than implied: no session identifier
 * reaches this dispatcher. Claude Code does not set CLAUDE_SESSION_ID (the learning hook documented the
 * same finding), and the only place `session_id` exists is the stdin payload — which the majority of
 * these table entries deliberately never read. So the window is an approximation of a session, not a
 * claim to be one: it bounds a persistent breakage to roughly one line per working session instead
 * of one per tool call, and re-announces it in tomorrow's session rather than going silent forever.
 * Never let it block or fail: a notice we could not record is still worth saying.
 */
const NOTICE_FILE = path.join(BRAIN_HOME, '.spine-fallback-notice');
const NOTICE_TTL_MS = Number(process.env.RUVNET_SPINE_NOTICE_TTL_MS ?? 4 * 3600_000);
function warnOnce(key, message) {
  try {
    const prev = JSON.parse(fs.readFileSync(NOTICE_FILE, 'utf8'));
    const at = Date.parse(prev?.at || '');
    // Same breakage, still inside the window → already said. Anything else (different key, no
    // marker, unparseable marker, expired window) falls through and speaks.
    if (prev?.key === key && Number.isFinite(at) && (Date.now() - at) <= NOTICE_TTL_MS) return;
  } catch { /* no marker yet, or unreadable → say it */ }
  try {
    fs.mkdirSync(BRAIN_HOME, { recursive: true });
    fs.writeFileSync(NOTICE_FILE, JSON.stringify({ key, at: new Date().toISOString() }) + '\n');
  } catch { /* best effort — an unrecordable claim must not cost us the warning */ }
  process.stderr.write(message);
}

/** Resolve the active code root. Returns { root, source } or null (→ fallback). */
function resolveCodeRoot() {
  // Dev mode wins when explicitly declared and the target still looks like the checkout it names.
  try {
    const dev = JSON.parse(fs.readFileSync(DEV, 'utf8'));
    if (dev && dev.codeRoot && fs.existsSync(path.join(dev.codeRoot, 'scripts'))) {
      return { root: dev.codeRoot, source: 'dev', version: dev.version || '' };
    }
  } catch { /* no dev mode */ }
  try {
    const active = JSON.parse(fs.readFileSync(ACTIVE, 'utf8'));
    if (!active || typeof active.codeRoot !== 'string') return null;
    const root = path.isAbsolute(active.codeRoot) ? active.codeRoot : path.join(BRAIN_HOME, active.codeRoot);
    const real = fs.realpathSync(root);
    // Containment: only ever execute from the immutable version store.
    if (!real.startsWith(fs.realpathSync(VERSIONS) + path.sep)) return null;
    return { root: real, source: `gen ${active.generation ?? '?'}`, version: active.version || '' };
  } catch { return null; }
}

/**
 * A FAILED ADVISORY BODY IS RECORDED, NEVER SILENT (ADR-106). Advisory bodies return 0 to the host
 * whatever happened (below), and the host shows no stderr on exit 0 — so a crashed Stop gate used to
 * leave no trace anywhere (measured 2026-10-11: a throwing continuation-gate body → shim exit 0,
 * 0 bytes, nothing on disk). One bounded JSONL line per failure, read and summarized ONCE by
 * SessionStart (hook-failures.mjs owns the reader and the file name; tests/unit/hook-failures.test.mjs
 * holds the two copies of the name together, the same way brain-off.test.mjs holds the sentinel).
 * Inlined, not imported, because this file is boot-frozen. Never throws, never prints.
 */
function recordFailure(fields) {
  try {
    const file = path.join(BRAIN_HOME, 'hook-failures.jsonl');
    fs.mkdirSync(BRAIN_HOME, { recursive: true });
    try { if (fs.statSync(file).size > 256 * 1024) fs.renameSync(file, `${file}.1`); } catch { /* absent */ }
    fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), hook: hookId, ...fields })}\n`, { mode: 0o600 });
  } catch { /* an unrecordable failure must not become a second one */ }
}

/**
 * THE WATCHDOG (ADR-106). The host kills a hook at its registered timeout and DISCARDS its output
 * (measured: "UserPromptSubmit hook … timed out after 10s — output discarded"). So the shim stops the
 * body itself 1.5 s before the registered timeout of THIS command (read from the frozen manifest it
 * was registered from; under Codex the stable wrapper owns the kill instead), records one
 * `timed-out-internally` line in the failure ledger, writes NOTHING partial, and exits 0. SessionStart
 * then reports it once. stdout is captured and forwarded only when the body finished on its own.
 */
const WATCHDOG_MARGIN_MS = 1500;
function registeredTimeoutMs(extraArgs) {
  try {
    // Under Codex the stable wrapper already owns a process-group kill below the host timeout
    // (codex-hook-wrapper.mjs); a second, shorter watchdog here would pre-empt it and orphan the
    // body's own children. So the watchdog is Claude's, where nothing else stands before the host.
    if (process.env.RUVNET_CODEX_BUDGET_MS || process.env.RUVNET_HOOK_HOST === 'codex') return Infinity;
    const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8'));
    const want = ['hook-shim.mjs"', hookId, ...extraArgs].join(' ');
    let best = Infinity;
    for (const groups of Object.values(manifest.hooks || {})) {
      for (const g of groups || []) for (const h of g.hooks || []) {
        const c = String(h.command || '').replace(/\s+\|\|\s+true\s*$/, '');
        if ((c.endsWith(want) || c.includes(`${want} `)) && Number.isFinite(h.timeout)) best = Math.min(best, h.timeout * 1000);
      }
    }
    return best;
  } catch { return Infinity; }
}

function readPluginVersion(root) {
  if (!root) return '';
  for (const rel of ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json', 'package.json']) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
      if (typeof data?.version === 'string' && data.version.trim()) return data.version.trim();
    } catch { /* missing */ }
  }
  return '';
}

function parseHookPayloadMeta(buf) {
  if (!buf || !buf.length) return {};
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const cwd = typeof parsed.cwd === 'string' && parsed.cwd.trim() ? parsed.cwd.trim() : '';
    const turnId = typeof parsed.turn_id === 'string' && parsed.turn_id.trim()
      ? parsed.turn_id.trim()
      : (typeof parsed.prompt_id === 'string' && parsed.prompt_id.trim() ? parsed.prompt_id.trim() : '');
    return { cwd, turnId };
  } catch { return {}; }
}

// Run one hook body. No shell is ever involved: spawnSync with an argument array, interpreter
// chosen from the typed table — never from input.
function runHook(file, activeVersion = '', circuitCtx = null) {
  if (!fs.existsSync(file)) return 0; // nothing to run — never invent a failure
  try { if (QUIET_SPEECH_CHANNELS && !fs.readFileSync(file, 'utf8').includes('RUVNET_UNPROMPTED_CHANNELS')) return 0; } catch { return 0; } // quiet + a <=4.7.20 spine body that ignores the narrowing (it would speak advocacy) → the old whole-hook quiet exit
  let cmd;
  if (entry.interpreter === 'node') {
    cmd = process.execPath;
  } else {
    cmd = resolveBash();
    // No bash on this machine (issue #38, typically win32 without Git for Windows): skip the hook
    // rather than spawnSync ENOENT on every tool call. Both blocking and advisory modes return 0 —
    // an unsupported platform must not degrade the session.
    if (!cmd) return skipNoBash(BRAIN_HOME);
  }
  // Forward any argv AFTER the hook id to the hook body. Every current hooks.json line calls
  // `hook-shim.mjs <id>` with no trailing args, so slice(3) is empty and their behavior is unchanged.
  // The unprompted-speech chokepoint uses this to receive the CC event name:
  // `hook-shim.mjs unprompted-speech UserPromptSubmit` → `unprompted-runtime.mjs UserPromptSubmit`.
  const extraArgs = process.argv.slice(3);
  // Forward the ONE resolved OFF snapshot to a 'partial' body (ADR-054 §4). The native SessionStart
  // core also reads the sentinel because the POSIX compatibility launcher and bare installs invoke
  // it outside this shim. Passing the snapshot means the two readings cannot disagree within one
  // invocation if the user flips the switch while the hook is mid-run.
  const env = {
    ...process.env,
    // The node running THIS shim, for bash bodies that need node (grounding-stamp.sh's verdict) on a
    // machine where `node` is not on the PATH the host hands its hooks. Additive: older bodies ignore it.
    RUVNET_NODE_BIN: process.execPath,
    ...(['unprompted-speech', 'ground-ruvnet', 'decision-gate'].includes(hookId) ? { RUVNET_HOOK_CONTEXT_BUDGET: '1' } : {}),
    ...(QUIET_SPEECH_CHANNELS ? { RUVNET_UNPROMPTED_CHANNELS: QUIET_SPEECH_CHANNELS } : {}),
    ...(activeVersion ? { RUVNET_BRAIN_ACTIVE_VERSION: activeVersion } : {}),
    ...(BRAIN_OFF && entry.offBehavior === 'partial' ? { RUVNET_BRAIN_OFF: '1' } : {}),
  };
  const io = hookInput !== null
    ? { stdio: ['pipe', 'pipe', 'inherit'], input: hookInput }
    : { stdio: ['inherit', 'pipe', 'inherit'] };
  const registered = registeredTimeoutMs(extraArgs);
  const watchdog = Number.isFinite(registered) ? Math.max(500, registered - WATCHDOG_MARGIN_MS) : undefined;
  let sessionTimeout;
  if (hookId === 'session-start') {
    try {
      // The restore plans inside the watchdog, so it finishes cleanly instead of being killed mid-write.
      if (watchdog) env.RUVNET_SESSION_START_DEADLINE_AT = String(Math.min(Number(env.RUVNET_SESSION_START_DEADLINE_AT) || Infinity, Date.now() + watchdog));
      const deadlineAt = sessionStartDeadlineAt({ host: env.RUVNET_HOOK_HOST || 'claude', env,
        startedAt: performance.timeOrigin, pluginRoot: path.resolve(path.dirname(file), '..') });
      env.RUVNET_SESSION_START_DEADLINE_AT = String(deadlineAt);
      sessionTimeout = Math.floor(deadlineAt - Date.now());
      if (sessionTimeout < 1) throw new Error('SessionStart deadline exhausted before restore');
    } catch (error) {
      process.stderr.write(`[RuvNet Brain — PROJECT CONTINUITY UNKNOWN] ${error.message}; restoration was not attempted.\n`);
      return 0;
    }
  }
  if (advisoryBudgetFor(hookId, extraArgs[0] || '') === null) recordContextBudget({ handler: hookId, event: extraArgs[0] || hookId, scope: 'unknown-unframed-context-unchanged' }, env);
  const limit = Math.min(sessionTimeout || Infinity, watchdog || Infinity);
  const r = spawnSync(cmd, [file, ...extraArgs], { ...io, env, maxBuffer: 16 * 1024 * 1024,
    ...(Number.isFinite(limit) ? { timeout: limit, killSignal: 'SIGKILL' } : {}) });
  const timedOut = r.error?.code === 'ETIMEDOUT' || (r.signal === 'SIGKILL' && Number.isFinite(limit));
  if (timedOut) {
    recordFailure({ event: extraArgs[0] || '', error: 'timed-out-internally', limitMs: limit, signal: r.signal || null });
    circuitCtx?.circuit.recordHookStrike({ ...circuitCtx, timedOut: true, signal: r.signal || 'SIGKILL', error: 'timed-out-internally' });
    return 0; // nothing partial reaches the host; a killed body never refuses
  }
  if (r.stdout?.length) {
    // Synchronous, because process.exit() follows and an async pipe write could be cut off.
    for (let off = 0, spins = 0; off < r.stdout.length && spins < 2000;) {
      try { off += fs.writeSync(1, r.stdout, off); } catch (e) { if (e.code !== 'EAGAIN') break; spins += 1; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); }
    }
  }
  if (r.error) {
    recordFailure({ event: extraArgs[0] || '', error: String(r.error.code || r.error.message).slice(0, 120), signal: r.signal || null });
    circuitCtx?.circuit.recordHookStrike({ ...circuitCtx, error: r.error.code || r.error.message, signal: r.signal || null, status: r.status ?? null });
    process.stderr.write(`[hook-shim] ${entry.file}: ${r.error.message}\n`);
    return entry.mode === 'blocking' ? 1 : 0;
  }
  if (r.signal || (entry.mode !== 'blocking' && r.status !== 0)) {
    recordFailure({ event: extraArgs[0] || '', status: r.status, signal: r.signal || null });
  }
  if (r.signal || (r.status !== 0 && r.status !== 2)) {
    circuitCtx?.circuit.recordHookStrike({ ...circuitCtx, status: r.status ?? null, signal: r.signal || null });
  } else {
    circuitCtx?.circuit.recordHookSuccess(circuitCtx);
  }
  // Blocking hooks: the exit code IS the contract — ground-before-write, design-wall, protect-state,
  // and hijack-ruvnet at an opted-in managedMemoryBoundary (ADR-063). Advisory hooks: always 0.
  //
  // This comment used to cite "route-dispatch's exit-2 wall" as the example. That was FALSE and had
  // to go (issue #84): route-dispatch is `mode: 'advisory'` in the table above, and it is advisory
  // for a measured reason — Claude Code registers PreToolUse:Agent/Task hooks asynchronously and
  // consumes the result ~140ms AFTER tool_dispatch_end, so an exit-2 there arrives after the
  // subagent has already run. A comment naming an advisory hook as the canonical wall is exactly the
  // kind of internal contradiction that later gets read as a capability we ship. We do not.
  return entry.mode === 'blocking' ? (r.status ?? 0) : 0;
}

async function dispatchHook() {
  const circuit = await circuitModulePromise;
  const fallbackFile = path.join(PLUGIN_ROOT, 'scripts', entry.file);
  const spine = resolveCodeRoot();
  const effectiveVersion = spine?.version || process.env.RUVNET_BRAIN_ACTIVE_VERSION || readPluginVersion(spine?.root) || readPluginVersion(PLUGIN_ROOT) || 'unknown';
  const payloadMeta = parseHookPayloadMeta(hookInput);
  const circuitCtx = circuit ? {
    circuit,
    brainHome: BRAIN_HOME,
    host: process.env.RUVNET_HOOK_HOST || 'claude',
    hookId,
    mode: entry.mode,
    version: effectiveVersion,
    projectDir: payloadMeta.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd(),
    turnId: payloadMeta.turnId || '',
    invocationId: process.env.RUVNET_HOOK_INVOCATION_ID || crypto.randomUUID(),
  } : null;
  if (circuitCtx && process.env.RUVNET_HOOK_CIRCUIT_CHECKED !== '1') {
    try {
      const verdict = circuit.checkHookCircuit(circuitCtx);
      if (!verdict.allowed) return 0;
    } catch { /* circuit must never break the hook path */ }
  }
  if (spine) {
    // codeRoot IS a plugin-payload root (versions/<v>/ mirrors the plugin dir: scripts/, hooks/, mcp/).
    const spineFile = path.join(spine.root, 'scripts', entry.file);
    if (fs.existsSync(spineFile)) {
      return runHook(spineFile, spine.version, circuitCtx);
    }
    // Spine resolved but the body file is missing — fall back LOUDLY (finding 25), once per
    // generation. The key omits entry.file on purpose: one broken generation is ONE piece of news,
    // and keying per hook would put ~19 identical diagnoses of the same fault on the user's screen.
    warnOnce(`missing-body:${spine.source}`,
      `[hook-shim] spine (${spine.source}) missing ${entry.file} — falling back to frozen plugin\n`);
    return runHook(fallbackFile, '', circuitCtx);
  }
  // No spine at all. First-install is the normal quiet case; a previously-seeded-but-broken spine
  // still lands here — the seed marker distinguishes them so breakage is loud, first-run silent.
  if (fs.existsSync(path.join(BRAIN_HOME, '.spine-seeded'))) {
    warnOnce('no-spine',
      `[hook-shim] spine unreadable — running frozen plugin fallback (run: node scripts/update-apply.mjs --doctor)\n`);
  }
  return runHook(fallbackFile, '', circuitCtx);
}

if (entry.stdinBytes) {
  readHookInput(entry.stdinBytes).then(async (input) => {
    hookInput = input;
    // The body resolves canonical project memory before its quiet return. A cwd-only
    // preflight here would hide eligible memory in nested directories and worktrees.
    process.exit(await dispatchHook());
  }).catch(async () => {
    hookInput = Buffer.alloc(0);
    process.exit(await dispatchHook());
  });
} else {
  process.exit(await dispatchHook());
}
