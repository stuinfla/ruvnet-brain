#!/usr/bin/env node
// unprompted-runtime.mjs — THE enforcement chokepoint for unprompted speech (ADR-040 / DDD-0004 §"The
// enforcement chokepoint"). This is the CORE of the 4.0 dial-scope work. Read this header as the
// contract every producer, test, and later hooks.json rewrite must build to.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────────
// WHY THIS FILE EXISTS. DDD-0004 states the invariant verbatim: "Every unprompted utterance passes
// through ONE runtime that reads the level and the DismissalLedger and alone decides whether bytes
// reach the user. An emitter returns a structured candidate; it never writes user-facing bytes
// directly. Raw text from an emitter is a protocol violation — dropped, not forwarded." Until this
// build no such runtime existed: anticipate.sh read the dial itself, lesson-gate read no dial at all,
// and both were wired BARE in hooks.json (`bash … || true`) instead of through the shim. This file is
// that ONE runtime. It is the SOLE writer of user-facing bytes for unprompted hooks.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────────
// THE SEAM (build to THIS — do not invent a parallel one).
//
// INVOCATION. hook-shim.mjs dispatches this file under the single id 'unprompted-speech', forwarding
// the Claude Code event name as argv:
//     node hook-shim.mjs unprompted-speech <CCEventName>   →   node unprompted-runtime.mjs <CCEventName>
// <CCEventName> is the token hooks.json passes (a real CC event like "UserPromptSubmit", or an
// internal sub-event like "PreToolUse-bash"/"PreToolUse-write" that distinguishes which producer to
// run — the same tokens lesson-hooks.sh already switches on). The CC hook JSON payload arrives on this
// process's stdin, exactly as it would for a bare hook.
//
// PRODUCER CANDIDATE MODE. For the given event the runtime spawns the real producer(s) as CAPTURED
// child processes (stdio piped, NEVER inherited) with env RUVNET_EMIT_CANDIDATES=1 and the payload on
// their stdin. A producer in candidate mode writes ZERO user-facing bytes and instead prints ONE JSON
// object per line to stdout:
//     {"channel":"advocacy|promotion|lesson|alarm","effect":"advisory|block","copy":"<text>","hookEventName":"<CCevent>"}
// advocacy/promotion candidates additionally carry: "findingId","severity","observationHash".
// With RUVNET_EMIT_CANDIDATES unset a producer behaves EXACTLY as today (its own CLI/direct output) —
// candidate mode is purely additive. The runtime captures every producer's stdout, discards its
// stderr, and never lets a producer touch the real process streams.
//
// PER-CHANNEL POLICY (applied by the runtime to each parsed candidate, keyed on the candidate's own
// `channel`, never on which producer emitted it):
//   advocacy  → honour the advocacy dial (settings `.settings.advocacy`) AND the DismissalLedger
//               (advocacy-outcomes.shouldStillOffer). Off ⇒ dropped. Suppressed ⇒ dropped. On delivery
//               the runtime records the OFFERED denominator centrally via advocacy-outcomes.record.
//               The real modules are reused — suppression is NOT hand-rolled here.
//   promotion → onboarding policy + advocacy level: delivered only at advocacy `all` (DDD-0004's
//               "silenced by anything below all"); the once-per-install / never-repeat part is the
//               promotion producer's own job (it emits a candidate only when it is due).
//   lesson    → NEVER the advocacy dial. The lesson producer (lesson-gate via lesson-hooks) owns its
//               frequency cap, project scope, and blocking opt-in. `effect:'advisory'` is delivered as
//               a nudge; `effect:'block'` becomes exit 2 with the reason on stderr and byte-empty
//               stdout — an opted-in refusal is never swallowed.
//   alarm     → always delivered. Not gated by anything. Silence here = a broken install looking healthy.
//
// WHO ACTUALLY READS THE ADVISORY PATH — a precision this file's own wording keeps blurring, and the
// blur causes a real authoring mistake. "User-facing bytes" is right about OWNERSHIP (these are the
// only bytes that leave the hook) and wrong about AUDIENCE on the advisory path: `additionalContext`
// is injected into the MODEL's context window, not printed to the user's terminal. So an advisory
// `copy` that reads as finished user-facing prose produces a sentence the user never sees and a model
// that may or may not paraphrase it. An advisory candidate should be written as ONE INSTRUCTION TO
// THE MODEL, with any user-facing sentence quoted inside it (see advocacy-route.mjs for the shape).
// The BLOCK path is different and unchanged: exit 2's stderr becomes the refusal the user is shown.
// Consequence for measurement: a test at this boundary proves CANDIDATE DELIVERED. Whether the user
// ever saw a sentence is the model's behaviour and is only observable in a real-host run.
//
// DELIVERY (the runtime writes the final envelope to the REAL streams, itself):
//   advisory → exit 0, stdout = {"hookSpecificOutput":{"hookEventName":…, "additionalContext":…}}.
//   block    → exit 2, reason on stderr, stdout byte-empty.
// A block (only ever from the lesson channel) dominates: if any block survives policy, advisories are
// discarded and the runtime exits 2. Otherwise every surviving advisory copy is concatenated into ONE
// additionalContext string under ONE envelope (two JSON documents on stdout parse as neither).
//
// THE DROP RULE that makes "raw bytes are a protocol violation" mechanically true: on the ADVISORY
// path, invalid JSON / a non-object / an unknown channel / an unknown effect / a missing copy / a
// missing required advocacy field is SILENTLY dropped. A rogue producer that prints raw bytes instead
// of candidate JSON therefore reaches NEITHER user stream. A block is only ever produced by a VALID
// lesson candidate with `effect:'block'`; raw bytes can never manufacture a refusal.
//
// FAIL-SAFE. This never throws out to the caller. Any internal failure resolves toward SILENCE (exit
// 0, empty stdout) — never toward speaking, and never toward a spurious refusal.
//
// NON-NEGOTIABLE INVARIANTS (each proven by a test that breaks it):
//   1. An opted-in BLOCK lesson still exits 2 with byte-empty stdout.
//   2. advocacy=off ⇒ an advocacy candidate yields exit 0 and byte-EXACT stdout === "".
//   3. A rogue producer printing raw bytes ⇒ nothing reaches either user stream on the advisory path.
//   4. (Registry-test territory, not this file) a bare unprompted line in hooks.json fails the test.
// ─────────────────────────────────────────────────────────────────────────────────────────────────

import fs from 'node:fs';
import os from 'node:os';
import { contextBlock, contextFrame, emitOwnedContext, selectContextFrame, recordContextBudget } from './hook-context-budget.mjs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readStdinBounded, isHarnessGenerated } from './hook-input.mjs';
import { resolveBash } from './hook-shim-bash.mjs';
import { ADVISORY_CONTRACT } from './advisory-contract.mjs';

// WHERE THIS FILE'S SIBLINGS LIVE. Resolved from THIS file's own location so it is correct under the
// Stable Spine (an immutable versions/<gen> tree) and in a dev checkout alike — hook-shim.mjs has
// already chosen the tree by the time it dispatches this body.
//
// THIS USED TO ALSO COMPUTE `CODE_ROOT = SCRIPTS_DIR/../..`, and that line was WRONG in exactly the
// way anticipate.sh's was (PR #114): it assumed `scripts/` is a sibling of `plugin/`, which holds
// ONLY in a git checkout. Both shipped layouts flatten the `plugin/` level —
//
//   ~/.cache/ruvnet-brain/versions/<gen>/scripts/…        → ../.. = …/versions
//   ~/.claude/plugins/cache/…/<ver>/scripts/…             → ../.. = …/ruvnet-brain
//   <src>/plugin/scripts/…                                → ../.. = <src>            ← only this one
//
// — so `$CODE_ROOT/scripts/user-settings.mjs` pointed at nothing on every real install. Both consumers
// (the 1–5 advocacy dial and the DismissalLedger, wired at SETTINGS_MODULE/ADVOCACY_MODULE below)
// `catch` an import failure and fall back to defaults, so the dial was silently UNREAD for every user
// while the code read as if it were honoured. Same defect class, same fix: the modules are SIBLINGS of
// this file inside the payload, so name them from SCRIPTS_DIR and never reach outside it.
const SELF = fileURLToPath(import.meta.url);
const SCRIPTS_DIR = path.dirname(SELF);                     // the payload's scripts/ dir, whatever its parent

// The CC event name the shim forwarded. No event → nothing to run; stay silent.
const EVENT = process.argv[2] || '';

// Bound the whole runtime well under this hook's DECLARED timeout (hooks.json: 'unprompted-speech' is
// 9s; codex-hooks.json: 10s host, 9000ms outer — it was 3s when this budget was first set) — producers run sequentially and
// each has its own internal watchdog, but a backstop timeout here means a wedged producer can never
// hang the turn. Found live 2026-09-27: the old 4000ms default left NO real margin under a 3000ms
// declared timeout once Node startup + per-producer spawnSync overhead is counted, and slower
// per-process-spawn hosts (Windows CI) pushed measured wall-clock to 83% of budget — selfcheck.mjs's
// own 80%-margin rule exists exactly to catch a hook running this close to its declared contract.
// 2000ms leaves real headroom (Node/import startup + the 80% margin check at 2400ms) on every host,
// not just a Windows-specific patch.
const PRODUCER_TIMEOUT_MS = Number(process.env.RUVNET_UNPROMPTED_TIMEOUT_MS) || 2000;
const MAX_BUFFER = 1 << 20;

const VALID_CHANNELS = new Set(['advocacy', 'promotion', 'lesson', 'alarm']);
const VALID_EFFECTS = new Set(['advisory', 'block']);
// QUIET BY DEFAULT, ENFORCED HERE (4.7.21 review F1). Unless RUVNET_STOP_NUDGES=full, this run is narrowed
// to lesson + alarm: lesson producers still run and deliver, advocacy/promotion producers are never spawned.
// The shim also exports RUVNET_UNPROMPTED_CHANNELS, but the shim is boot-frozen and this body is hot-updated,
// so the quiet promise must not depend on which shim generation happens to dispatch it. An explicit
// RUVNET_UNPROMPTED_CHANNELS still wins (the shim's own narrowing, or a caller that names channels).
const QUIET_DEFAULT_CHANNELS = 'lesson,alarm';
const NUDGES_FULL = String(process.env.RUVNET_STOP_NUDGES || '').toLowerCase() === 'full';
let PROACTIVE_DIAL = false;
if (process.env.RUVNET_STOP_NUDGES === undefined) {
  try {
    const sf = process.env.RUVNET_SETTINGS_FILE || path.join(process.env.HOME || os.homedir(), '.config', 'ruvnet-brain', 'settings.json');
    const st = JSON.parse(fs.readFileSync(sf, 'utf8'));
    const raw = st?.settings?.advocacy;
    const lvl = raw === 'all' ? 5 : raw === 'important-only' ? 3 : raw === 'off' ? 1 : Number(raw ?? 5);
    if (lvl >= 2) PROACTIVE_DIAL = true;
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) PROACTIVE_DIAL = true;
  }
}
const CHANNEL_LIST = process.env.RUVNET_UNPROMPTED_CHANNELS || (NUDGES_FULL || PROACTIVE_DIAL ? '' : QUIET_DEFAULT_CHANNELS);
const ALLOWED_CHANNELS = CHANNEL_LIST
  ? new Set(CHANNEL_LIST.split(',').map((c) => c.trim()).filter((c) => VALID_CHANNELS.has(c)))
  : VALID_CHANNELS;

/** Exit 0 with byte-empty stdout — the fail-safe and the "nothing to say" path. */
function silent() { process.exit(0); }

// ── Producer registry: CC event token → the producers to spawn in candidate mode ──────────────────
// Each producer is an argv array + whether it is fed the payload on stdin. The channel is NOT declared
// here — it travels on each emitted candidate, so one producer may legitimately emit more than one
// channel and the runtime still routes every line by its own `channel`.
//
// Producers are the adapters that already own event→trigger mapping and payload parsing (lesson-hooks
// maps "PreToolUse-bash" → the mutate-machine trigger and pulls session_id/command off stdin;
// anticipate reads the prompt off stdin). Keeping that mapping in the producer layer is deliberate:
// this core file decides WHETHER bytes reach the user, not WHAT each producer looks for.
//
// TEST SEAM: RUVNET_UNPROMPTED_PRODUCERS, when set to a JSON array of {argv:[...],feedStdin:bool},
// REPLACES the built-in registry for every event — so a test can inject a fake block-emitter, an
// advocacy-emitter, or a rogue raw-bytes emitter without touching real producers.
// `channels` binds each producer to the ONLY channels it is authorised to emit (GPT-5.6-Sol anti-spoof).
// Without it, any producer could emit `{channel:'alarm'}` (always-delivered) or `lesson:block` (force
// exit 2) and bypass its intended per-channel policy — defeating the whole point of the chokepoint.
// BASH COMES FROM THE RESOLVER, NEVER A LITERAL. Found 2026-08-13 by an adversarial audit: with
// `/bin/bash` hardcoded here, win32 has no such file, spawnSync errors, the fail-closed filter at
// `!r.error && r.status === 0` discards every candidate, and the runtime exits 0 through silent().
// That is the ENTIRE unprompted plane — every lesson delivery, every advocacy card, every promotion
// — dead on Windows and indistinguishable from "nothing to say". The invariant tests all inject
// producers through the RUVNET_UNPROMPTED_PRODUCERS seam, so they stay green while the real registry
// is broken: a suite that cannot fail on the shipped path. resolveBash() has handled this since
// issue #38 and sat one import away.
const BASH = resolveBash();
const ANTICIPATE = BASH
  ? { argv: [BASH, path.join(SCRIPTS_DIR, 'anticipate.sh')], feedStdin: true, channels: ['advocacy', 'promotion'] }
  : null;
const lesson = (subEvent) => (BASH
  ? { argv: [BASH, path.join(SCRIPTS_DIR, 'lesson-hooks.sh'), subEvent], feedStdin: true, channels: ['lesson'] }
  : null);

// THE RECOMMENDATION PRODUCER (advocacy-route.mjs). It answers a DIFFERENT question from anticipate:
// anticipate asks "what is installed here and switched OFF?", the route asks "what does rUv already
// ship that would materially help THIS ordinary request?" — the second is unreachable through the
// first, because anticipate's SILENCE RULE 1 makes an 'absent' capability silent by design and
// goal-match.mjs's GLOBAL_VETO rejects `customers`/`production`/`deploy` prompts outright.
// It is bound to the advocacy channel ONLY: it can never emit a lesson block or an alarm.
// process.execPath, not 'node' — the same reason resolveBash() exists: a PATH lookup that fails on
// one host is a producer that is dead there and indistinguishable from "nothing to say".
const ADVOCACY_ROUTE = { argv: [process.execPath, path.join(SCRIPTS_DIR, 'advocacy-route.mjs')], feedStdin: true, channels: ['advocacy'] };
const CONVERSATION_OBSERVER = { argv: [process.execPath, path.join(SCRIPTS_DIR, 'conversation-observer.mjs')], feedStdin: true, channels: ['advocacy'] };

// Order fast pure-Node producers before bash-spawned producers so bash startup never starves advocacy/observer.
const BUILTIN_REGISTRY = {
  'UserPromptSubmit': [ADVOCACY_ROUTE, CONVERSATION_OBSERVER, lesson('UserPromptSubmit'), ANTICIPATE].filter(Boolean),
  'PreToolUse-write': [lesson('PreToolUse-write')].filter(Boolean),
  'PreToolUse-bash':  [lesson('PreToolUse-bash')].filter(Boolean),
  'PreToolUse-push':  [lesson('PreToolUse-push')].filter(Boolean),
};

function resolveProducers(event) {
  const override = process.env.RUVNET_UNPROMPTED_PRODUCERS;
  if (override) {
    try {
      const specs = JSON.parse(override);
      if (Array.isArray(specs)) {
        return specs
          .filter((s) => s && Array.isArray(s.argv) && s.argv.length && s.argv.every((a) => typeof a === 'string'))
          .map((s) => ({
            argv: s.argv,
            feedStdin: s.feedStdin !== false,
            // The test seam may declare `channels` to exercise the anti-spoof; absent, it defaults to all
            // (a test injects a trusted fake). Production spoof-protection lives on the built-in entries.
            channels: Array.isArray(s.channels) ? s.channels.filter((c) => VALID_CHANNELS.has(c)) : [...VALID_CHANNELS],
          }));
      }
    } catch { /* malformed override → fall through to the built-in registry */ }
  }
  return BUILTIN_REGISTRY[event] || [];
}

// ── Read the payload ONCE, forward the same bytes to every producer ────────────────────────────────
// Claude Code pipes the hook JSON and closes stdin, so a synchronous read to EOF is safe and simplest.
// GUARD: an interactive/attached stdin (a TTY) is NOT piped and would block readFileSync(0) forever —
// so read only when fd 0 is a real pipe/file. A manual run with no redirect yields empty, not a hang.
let payload = Buffer.alloc(0);
if (!process.stdin.isTTY) {
  try { payload = await readStdinBounded({ maxBytes: 1048576 }); } catch { payload = Buffer.alloc(0); }
}

// AN UNPROMPTED UTTERANCE MUST BE OCCASIONED BY A REAL EVENT (fixed 2026-07-27).
//
// Measured on origin/main, the same runtime, three inputs:
//
//     empty stdin  -> 2453 bytes, exit 0
//     garbage      -> 2453 bytes
//     real payload -> 0 bytes
//
// Read those together: it was silent when a real event arrived and spoke when none did. The producers
// downstream match triggers that are true unconditionally (report-status, claim-done), so with no
// payload to constrain them they emit on every fire — payload-independent speech, which is noise with
// a JSON envelope around it, injected into the user's context.
//
// The header already commits to the shape of this: "never speak on a guess" is why an unknown event
// stays silent. A payload that is absent, truncated, or not a JSON object is the same class of
// not-knowing, and resolves the same way — toward silence, per the FAIL-SAFE rule above. Claude Code
// always writes a JSON object and closes, so no real fire is affected; the test seam's fixtures all
// pass a real payload for the same reason.
let event = null;
try {
  const parsed = JSON.parse(payload.toString('utf8'));
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) event = parsed;
} catch { /* not JSON → no occasion → silence, below */ }
if (!event) silent();

// H2: a background task notification, slash-command scaffold, or other harness-authored message
// arrives on UserPromptSubmit exactly like real user text (wrapped in tags such as
// <task-notification>, <local-command-caveat>, <system-reminder>, ...). None of that is something a
// user typed, so no producer here should react to it — an advocacy nudge, a lesson prompt, or a
// promotion offer fired at the harness's own bookkeeping is noise on every background-task turn.
// PreToolUse payloads carry no `prompt`/`user_prompt`/`input` field, so this is a no-op for them.
{
  const promptText = event.prompt ?? event.user_prompt ?? event.input;
  if (typeof promptText === 'string' && isHarnessGenerated(promptText)) silent();
}

const producers = resolveProducers(EVENT).filter((p) => p.channels.some((c) => ALLOWED_CHANNELS.has(c)));
if (!producers.length) silent();   // unknown event, or nothing wired for it — never speak on a guess

// ── Spawn producers as CAPTURED children, collect candidate lines ──────────────────────────────────
// stdio is piped (input buffer for stdin; stdout/stderr captured into the result). NOTHING a producer
// writes touches the real streams — that is what makes the runtime the sole writer, and what drops a
// rogue producer's raw bytes before they can reach a terminal.
// ONE global deadline for ALL producers combined (GPT-5.6-Sol): sequential per-producer timeouts could
// otherwise sum past the 5s hook budget. Each producer gets only the remaining budget; once it is spent,
// no further producer runs. rawLines carries each line WITH its producer's authorised channel set.
const rawLines = [];   // { s, channels }
const DEADLINE = Date.now() + PRODUCER_TIMEOUT_MS;
for (let i = 0; i < producers.length; i++) {
  const p = producers[i];
  if (!p?.argv?.[0]) continue;
  const remaining = DEADLINE - Date.now();
  if (remaining <= 0) break;                 // global budget spent → run no more producers
  const remainingProducers = producers.length - i;
  const producerTimeout = remainingProducers === 1
    ? remaining
    : Math.min(remaining, Math.max(250, Math.floor(remaining * (p.channels.includes('lesson') ? 0.65 : 0.35))));
  let out = '';
  try {
    // Build env for the spawned producer. advocacy-route.mjs needs RUVNET_ADVOCACY_ROUTE_BUDGET_MS
    // to self-limit under concurrent load; pass explicit caller budget or derive from slice.
    const producerEnv = {
      ...process.env,
      RUVNET_EMIT_CANDIDATES: '1',
      RUVNET_ADVOCACY_ROUTE_BUDGET_MS: process.env.RUVNET_ADVOCACY_ROUTE_BUDGET_MS
        || String(Math.max(100, producerTimeout - 100)),
    };
    const r = spawnSync(p.argv[0], p.argv.slice(1), {
      input: p.feedStdin ? payload : Buffer.alloc(0),
      env: producerEnv,
      timeout: producerTimeout,
      maxBuffer: MAX_BUFFER,
    });
    // Never forward producer diagnostics verbatim: lesson failures may include private paths.
    // Preserve the fact that memory degraded AND record the sanitized producer failure tuple
    // (issue #573: errorCode, status, signal, stderrBytes) without leaking paths or raw stderr.
    if (p.channels.includes('lesson') && (r.error || r.signal || r.status !== 0 || r.stderr?.length)) {
      const failureTuple = {
        producer: path.basename(p.argv[1] || p.argv[0] || 'lesson'),
        errorCode: r.error?.code || null,
        status: r.status ?? null,
        signal: r.signal || null,
        stderrBytes: r.stderr ? Buffer.byteLength(r.stderr) : 0,
      };
      const tupleSummary = [
        failureTuple.errorCode ? `error=${failureTuple.errorCode}` : null,
        failureTuple.signal ? `signal=${failureTuple.signal}` : null,
        failureTuple.status !== null ? `status=${failureTuple.status}` : null,
        failureTuple.stderrBytes > 0 ? `stderrBytes=${failureTuple.stderrBytes}` : null,
      ].filter(Boolean).join(', ');
      rawLines.push({ s: JSON.stringify({ channel: 'lesson', effect: 'advisory',
        hookEventName: event,
        diagnostic: failureTuple,
        copy: `Project lessons could not be fully loaded (${tupleSummary || 'producer error'}). Learning context is incomplete; verify relevant project decisions before consequential changes.` }), channels: ['lesson'] });
    }
    // FAIL CLOSED (GPT-5.6-Sol): a producer that errored, exited non-zero, was signalled (a timeout kill),
    // or overflowed maxBuffer has UNTRUSTWORTHY partial output — discard it, never deliver a fragment.
    if (!r.error && r.status === 0 && !r.signal && r.stdout) out = r.stdout.toString('utf8');
  } catch { out = ''; }   // a failed spawn contributes no candidates — never a failure of the turn
  for (const line of out.split('\n')) {
    const s = line.trim();
    if (s) rawLines.push({ s, channels: p.channels });
  }
}

// ── Parse candidates. Anything that is not a well-formed candidate object is dropped here, which is
// where the "raw bytes are a protocol violation" guarantee is actually enforced. ───────────────────
const MAX_COPY = 8192;   // a real advisory is short; cap so a rogue/buggy 900KB emission cannot bloat delivery
const candidates = [];
for (const { s, channels } of rawLines) {
  let c;
  try { c = JSON.parse(s); } catch { continue; }              // not JSON → drop (a rogue's raw line)
  if (!c || typeof c !== 'object' || Array.isArray(c)) continue;
  if (!VALID_CHANNELS.has(c.channel)) continue;               // unknown/absent channel → drop
  if (!ALLOWED_CHANNELS.has(c.channel)) continue;             // narrowed by the shim's quiet default → drop
  if (!channels.includes(c.channel)) continue;                // ANTI-SPOOF (GPT-5.6-Sol): this producer is
                                                              // not authorised for this channel → drop
  if (!VALID_EFFECTS.has(c.effect)) continue;                 // unknown/absent effect → drop
  if (typeof c.copy !== 'string' || !c.copy.trim()) continue; // nothing to say → drop
  if (process.env.RUVNET_HOOK_CONTEXT_BUDGET !== '1') c.copy = c.copy.slice(0, MAX_COPY);                         // cap size; delivery below is synchronous
  candidates.push(c);
}
if (!candidates.length) silent();

// ── Lazy access to the REAL dial read and the REAL DismissalLedger. Reused, not re-implemented. ────
// The dial comes from user-settings.loadSettings() (the versioned-envelope reader that honours
// RUVNET_SETTINGS_FILE); suppression comes from advocacy-outcomes.shouldStillOffer()/record(). Both
// are loaded only if an advocacy/promotion candidate is actually present, so a lesson- or alarm-only
// event pays nothing for them.
// SIBLINGS, not `$CODE_ROOT/scripts/…` — see the SCRIPTS_DIR note at the top of this file for the
// measured layouts that made the old path resolve to nothing on every shipped install.
const SETTINGS_MODULE = process.env.RUVNET_USER_SETTINGS_MODULE || path.join(SCRIPTS_DIR, 'user-settings.mjs');
const ADVOCACY_MODULE = process.env.RUVNET_ADVOCACY_OUTCOMES_MODULE || path.join(SCRIPTS_DIR, 'advocacy-outcomes.mjs');

// THE 1–5 DIAL (ADR-052). This runtime is the SINGLE enforcement chokepoint (DDD-0004): the level maps
// to exactly what each channel is allowed to deliver, and no producer decides. LEVEL_POLICY is the one
// source of truth for that mapping — it is mirrored in the human copy of user-settings.mjs's `levels`,
// and the two must move together.
//   1 Only-when-I-ask : nothing unprompted (alarms still fire)
//   2 Critical-only   : advocacy for HIGH-severity findings only; no promotions
//   3 Balanced        : advocacy for relevant findings; no promotions          ← default
//   4 Proactive       : advocacy + lesson-promotion nudges
//   5 Maximum help    : advocacy + promotions (broadest)
const LEVEL_POLICY = {
  1: { advocacy: false, promotion: false, severityFloor: null },
  2: { advocacy: true,  promotion: false, severityFloor: 'high' },
  3: { advocacy: true,  promotion: false, severityFloor: null },
  4: { advocacy: true,  promotion: true,  severityFloor: null },
  5: { advocacy: true,  promotion: true,  severityFloor: null },
};
const LEGACY_LEVEL = { off: 1, 'important-only': 3, all: 4 };   // defensive: map a raw pre-migration value too

let _level;
async function advocacyLevel() {
  if (_level !== undefined) return _level;
  // Default 5 (High / Active Architect) — matches user-settings' default.
  _level = 5;
  try {
    const m = await import(pathToFileURL(SETTINGS_MODULE).href);
    if (typeof m.loadSettings === 'function') {
      const settings = m.loadSettings();
      if (!settings.healthy || settings.fromFuture || settings.errors?.length) return (_level = 1);
      const v = settings.values?.advocacy;   // loadSettings already migrates legacy strings → 1-5
      const n = typeof v === 'number' ? v : LEGACY_LEVEL[v];
      if (Number.isInteger(n) && n >= 1 && n <= 5) _level = n;
    }
  } catch { _level = 1; } // Unavailable preferences cannot authorize optional speech.
  return _level;
}
async function policy() { return LEVEL_POLICY[await advocacyLevel()] || LEVEL_POLICY[5]; }

let _ledger = null;      // { shouldStillOffer, record, ACTIONS } or null if unavailable
let _ledgerTried = false;
async function ledger() {
  if (_ledgerTried) return _ledger;
  _ledgerTried = true;
  try {
    const m = await import(pathToFileURL(ADVOCACY_MODULE).href);
    if (typeof m.shouldStillOffer === 'function' && typeof m.record === 'function' && m.ACTIONS) {
      _ledger = { shouldStillOffer: m.shouldStillOffer, record: m.record, ACTIONS: m.ACTIONS };
    }
  } catch { _ledger = null; }
  return _ledger;
}

// ── Apply per-channel policy ───────────────────────────────────────────────────────────────────────
const advisories = [];   // { copy, hookEventName }
const budgetDeferredIds = [];
const framedBlock = (a) => contextBlock(a.copy, { id: a.channel, critical: a.channel === 'alarm' });
const hasAdvisoryRoom = (copy, channel) => {
  if (process.env.RUVNET_HOOK_CONTEXT_BUDGET !== '1' || channel === 'alarm') return true;
  const candidate = framedBlock({ copy, channel });
  const selected = selectContextFrame(contextFrame('unprompted-speech', EVENT.split('-')[0], [...advisories.map(framedBlock), candidate]));
  if (selected.frame.blocks.some((block) => block.id === candidate.id)) return true;
  budgetDeferredIds.push(candidate.id); return false;
};
const blocks = [];       // reason strings

for (const c of candidates) {
  const hookEventName = typeof c.hookEventName === 'string' && c.hookEventName.trim() ? c.hookEventName.trim() : null;
  const copy = c.copy.trim();

  switch (c.channel) {
    case 'alarm':
      // Always delivered, never gated. Alarms inform; they do not refuse — a stray block effect on an
      // alarm is treated as advisory rather than allowed to refuse the user's work.
      if (hasAdvisoryRoom(copy, c.channel)) advisories.push({ copy, hookEventName, channel: c.channel });
      break;

    case 'lesson':
      if (c.effect === 'block') {
        // The lesson producer only emits effect:'block' for a lesson the user personally opted into
        // (blocking-optin.json). The runtime propagates that refusal untouched — it never invents one
        // and never swallows one.
        blocks.push(copy);
      } else {
        if (hasAdvisoryRoom(copy, c.channel)) advisories.push({ copy, hookEventName, channel: c.channel });
      }
      break;

    case 'promotion': {
      // DDD-0004's three-channels table + ADR-052's 1–5 dial: lesson-promotion nudges are delivered
      // only at levels 4–5 (Proactive / Maximum). A block effect from promotion is a protocol
      // violation → drop it.
      if (c.effect !== 'advisory') break;
      if (!(await policy()).promotion) break;   // levels 1–3 ⇒ no promotion nudges
      if (hasAdvisoryRoom(copy, c.channel)) advisories.push({ copy, hookEventName, channel: c.channel });
      break;
    }

    case 'advocacy': {
      // The dial AND the DismissalLedger, enforced centrally on the candidate — this is the chokepoint's
      // whole point: even a naive or rogue producer that emits an advocacy candidate is dropped when the
      // dial is off or the finding is suppressed.
      if (c.effect !== 'advisory') break;                    // advocacy cannot block
      const findingId = typeof c.findingId === 'string' && c.findingId.trim() ? c.findingId.trim() : '';
      if (!findingId) break;                                 // malformed advocacy candidate → drop
      const severity = typeof c.severity === 'string' && c.severity.trim() ? c.severity.trim() : null;
      const pol = await policy();
      if (!pol.advocacy) break;                              // level 1 ⇒ nothing (INVARIANT 2: exit 0, stdout "")
      if (pol.severityFloor === 'high' && severity !== 'high' && severity !== 'critical') break;   // level 2 ⇒ high-severity only
      const led = await ledger();
      if (!led) break;                                       // cannot verify the ledger → stay silent (safe)
      const stateHash = typeof c.observationHash === 'string' && c.observationHash.trim() ? c.observationHash.trim() : null;
      let offer = true;
      try { offer = led.shouldStillOffer(findingId, { severity, stateHash }); } catch { offer = false; }
      if (!offer) break;                                     // dismissed / budget spent → drop
      if (!hasAdvisoryRoom(copy, c.channel)) break;
      // Persist the OFFERED denominator before delivery. A recommendation whose delivery receipt was
      // not durably written cannot participate in the later applied/dismissed lifecycle; emitting it
      // anyway would create a card the next prompt cannot resolve and would make precision lie.
      let receipt;
      try { receipt = led.record({ id: findingId, action: led.ACTIONS.OFFERED, severity, stateHash }); }
      catch { receipt = null; }
      if (!receipt?.ok) break;
      advisories.push({ copy, hookEventName, channel: c.channel });
      break;
    }

    default:
      break;   // unreachable — VALID_CHANNELS already filtered
  }
}

// ── Deliver. A surviving block dominates everything. ───────────────────────────────────────────────
if (blocks.length) {
  // Exit 2: stdout is ignored by the harness and MUST be byte-empty; stderr becomes the model's refusal
  // reason. SYNCHRONOUS write (GPT-5.6-Sol) — process.exit() after an async write drops buffered bytes on a
  // pipe (measured 900KB→8KB). Advisories collected this pass are discarded: a refusal supersedes.
  try { fs.writeSync(2, blocks.join('\n') + '\n'); } catch { /* nothing else to do at the boundary */ }
  process.exit(2);
}

if (!advisories.length && !budgetDeferredIds.length) silent();
if (budgetDeferredIds.length) {
  recordContextBudget({ handler: 'unprompted-speech', event: EVENT.split('-')[0], scope: 'pre-offer-budget-deferral', deferredCount: budgetDeferredIds.length, deferredIds: budgetDeferredIds.slice(0, 8) });

}

// hookEventName MUST name the firing CC event or the harness discards the envelope. DERIVE it from the
// runtime's own EVENT (GPT-5.6-Sol) rather than trusting a producer-stamped value — the runtime knows the
// real event and a producer must not be able to restamp it. "PreToolUse-bash" → "PreToolUse".
const hookEventName = EVENT ? EVENT.split('-')[0] : 'UserPromptSubmit';

// SYNCHRONOUS write — the truncation fix on the byte-owner itself (see the block path above).
if (!advisories.length) silent();
// #489: optional recommendations carry the advisory contract into the model-visible context, once,
// so a suggestion is never promoted into a question/approval dialog. Alarms and lessons are not offers.
const delivered = advisories.some((a) => a.channel === 'advocacy')
  ? [...advisories, { copy: ADVISORY_CONTRACT, channel: 'advisory-contract' }] : advisories;
const additionalContext = delivered.map((a) => a.copy).join('\n\n');
try { fs.writeSync(1, process.env.RUVNET_HOOK_CONTEXT_BUDGET === '1'
  ? emitOwnedContext(contextFrame('unprompted-speech', hookEventName, delivered.map((a) => contextBlock(a.copy, { id: a.channel, critical: a.channel === 'alarm' }))))
  : JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext } })); }
catch { /* if even the final write fails, silence is the fail-safe */ }
process.exit(0);
