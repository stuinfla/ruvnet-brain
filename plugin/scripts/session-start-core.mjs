#!/usr/bin/env node
// The one host-neutral SessionStart authority. A Windows incident—Git Bash consumed the hook's
// latency budget before the shell body reached its first instruction—motivated moving every host
// onto this dependency-free core. It runs from both the frozen plugin and a Stable Spine generation;
// session-start.sh remains only a compatibility launcher for callers that still invoke that path.
//
// 2026-09-11 REWRITE (latency + scoping + banner-truth pass, two-reviewer-corrected):
//   - Stage bodies moved into small sibling modules (session-start-{fsutil,health,signals,
//     issue-alert,repo-identity,update-plane,hook-description,trace,budget}.mjs) so this file stays
//     under 500 lines. `announceVersion` and `commandExists` were dead code (defined, never called,
//     never tested anywhere) and were deleted rather than relocated.
//   - Every stage now runs under session-start-trace.mjs's stage()/stageAsync(), budgeted by
//     session-start-budget.mjs's STAGE_BUDGETS_MS (the derived-sum contract enforced by
//     tests/unit/session-start-budget.test.mjs). A stage that would blow the shared deadline is
//     SKIPPED with an always-written stderr note instead of risking the whole hook getting killed by
//     its own hooks.json watchdog with zero output (the exact failure this pass started from).
//   - The maintainer-only open-issue detail moved OUT of this hook entirely; SessionStart may print
//     at most a one-line pointer (session-start-issue-alert.mjs), gated by BOTH the per-user
//     entitlement file AND the current project's git remote being the entitled repo (fixed constant,
//     session-start-repo-identity.mjs) — closing a real leak where the alert surfaced in unrelated
//     projects.
//   - LOCAL installation-integrity conditions (split plugin/bundle generation, retrieval down) are
//     NOT maintainer-only: they are delivered to every user, worded for the user, through the same
//     always-shown alarm mechanism as the existing HEALTH ALARM.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { restore as restoreFromRuflo } from './ruflo-memory-hooks.mjs';
import { turnRecordingStatus } from './turn-outcome-capture.mjs';
import {
  read, json, exists, mkdir, write, runNode,
} from './session-start-fsutil.mjs';
import { maintainerIssueEntitlement, surfaceIssuePointer, surfaceNtfyAlerts } from './session-start-issue-alert.mjs';
import { surfaceSignals } from './session-start-signals.mjs';
import { failureLine, FAILURE_LINE_PREFIX } from './hook-failures.mjs';
import { claimMutedHookNotices, MUTED_NOTICE_PREFIX } from './hook-circuit.mjs';
import { brainState, health, knowledgeCurrency, mcpReadiness, KNOWLEDGE_LINE_PREFIX } from './session-start-health.mjs';
import { stableSpine, heartbeat, knowledgeAutoUpdate, footprintCheck } from './session-start-update-plane.mjs';
import { CODEX_OVERNIGHT_PREFIX } from './codex-overnight-notice.mjs';
import { FOOTPRINT_LINE_PREFIX } from './brain-confirmation.mjs';
import { describeLifecycleHooks, readHookContracts } from './session-start-hook-description.mjs';
import { createStageTracer } from './session-start-trace.mjs';
import { sessionStartDeadlineAt, sessionStartRestoreBudgetMs, STAGE_BUDGETS_MS } from './session-start-budget.mjs';
import { loadSettings } from './user-settings.mjs';
import { sessionStartProofRecorder } from './session-start-proof.mjs';
import { ALIAS_NOTICE, probeCodexConsoleAlias, readSessionSource } from './codex-console-alias.mjs';
import { trackRetiredLocalKb } from './local-kb-reclaim.mjs';
import { pingSessionTelemetryIfOptedIn } from './session-telemetry.mjs';
import { isDirectInvocation } from './entrypoint.mjs';

// Re-exported for callers/tests that import the entitlement check directly from this file's own
// long-standing public surface (tests/unit/session-start-core-parity.test.mjs).
export { maintainerIssueEntitlement };

const meter = ({ env, cwd, stateDir, output }) => {
  if (env.RUVNET_BRAIN_METER === '0') return;
  const ledgerDir = env.XDG_CACHE_HOME
    ? path.join(env.XDG_CACHE_HOME, 'ruvnet-brain')
    : stateDir;
  const entry = {
    ts: new Date().toISOString(),
    source: 'hook',
    class: 'session-start',
    bytes: Buffer.byteLength(output, 'utf8'),
    cwd,
  };
  try {
    mkdir(ledgerDir);
    fs.appendFileSync(path.join(ledgerDir, 'token-ledger.jsonl'), `${JSON.stringify(entry)}\n`);
  } catch { /* metering never blocks */ }
};

/**
 * ground-ruvnet.sh sends each long block once per session and a one-line form after that (4.5). A
 * SessionStart — startup, resume, clear, or compact — is exactly when the earlier full text may have
 * left the model's context, so touching injected/.reset makes every block go out in full once more.
 * No session id reaches this hook, so the reset is global: another window re-receives its blocks once,
 * which errs toward delivering. Per-session marker dirs older than 3 days are pruned. Never throws.
 */
export function resetInjectionDedupe(stateDir, now = Date.now()) {
  const base = path.join(stateDir, 'injected');
  try {
    fs.mkdirSync(base, { recursive: true });
    fs.writeFileSync(path.join(base, '.reset'), `${new Date(now).toISOString()}\n`);
    for (const name of fs.readdirSync(base)) {
      if (name.startsWith('.')) continue;
      const dir = path.join(base, name);
      try { if (now - fs.statSync(dir).mtimeMs > 3 * 86_400_000) fs.rmSync(dir, { recursive: true, force: true }); } catch { /* raced */ }
    }
  } catch { /* an unwritable cache only costs dedupe, never the session */ }
}

export async function runSessionStart({
  env = process.env,
  cwd = process.cwd(),
  stdout = process.stdout,
  stderr = process.stderr,
  platform = process.platform,
  restoreContinuity = restoreFromRuflo,
  runHeartbeat = true,
  sessionSource = 'startup',
  probeConsoleAlias = probeCodexConsoleAlias,
  startedAt = Date.now(),
  deadlineAt = Infinity,
} = {}) {
  const hookDeadlineAt = Math.min(deadlineAt, sessionStartDeadlineAt({ host: env.RUVNET_HOOK_HOST || 'claude', env, startedAt }));
  const lines = [];
  // SessionStart is context plumbing, not an instruction channel. Keep factual, actionable
  // health/CI/issue signals and the single status line; suppress response scripts, setup
  // questions, promotional copy, and injected "tell the user" prose. This preserves #198's
  // maintainer alarms without recreating the unsolicited Claude Code hook noise.
  const isSafeStatus = (line) => {
    const s = String(line);
    return s.startsWith('🚨')
      || s === ALIAS_NOTICE
      || s.startsWith('[RuvNet Brain — HEALTH ALARM')
      || s.startsWith('[RuvNet Brain — SEARCH IS DOWN')
      || s.startsWith('[RuvNet Brain — INSTALL ALARM')
      || s.startsWith('[RuvNet Brain — NIGHTLY FAILED')
      || s.startsWith(KNOWLEDGE_LINE_PREFIX)
      || s.startsWith(FOOTPRINT_LINE_PREFIX)
      || s.startsWith('[RuvNet Brain — OPEN ISSUES')
      || s.startsWith('[RuvNet Brain — NTFY:')
      || s.startsWith('[RuvNet Brain — JOBS:')
      || s.startsWith('[RuvNet Brain — TURN CAPTURE]')
      || s.startsWith(CODEX_OVERNIGHT_PREFIX)
      || /\bopen issue\(s\)/i.test(s)
      || /^\[RuvNet Brain — external signal/i.test(s)
      || (s.startsWith('Workflow ') && !/\b(Say it plainly|offer to look|ask only|run:|invoke)\b/i.test(s))
      || s.startsWith('[RuvNet Brain — grounding not yet PROVEN')
      || s.startsWith('The last check (')
      || s.startsWith('[RuvNet Brain — update available')
      || s.startsWith('[RuvNet Brain — v')
      || s.startsWith('Tell the user ONE line: "🧠 RuvNet Brain v')
      || s.startsWith('[RuvNet Brain — brain OFF by your setting')
      || s.startsWith('[RuvNet Brain — new in v')
      || s.startsWith('[RuvNet Brain — first session initialized]')
      || s.startsWith('[RuvNet Brain — FIRST LOAD')
      || s.startsWith('Offer ONCE:')
      || s.startsWith('[RuvNet Brain — MetaHarness routing')
      || s.startsWith('On yes ask only')
      || (s.startsWith('  in ') && s.includes('model-router-setup.mjs'))
      || s.startsWith("  the router isn't installed here")
      || s.startsWith('On no or silence:')
      || s.startsWith('[RuvNet Brain — one-time setup question]')
      || s.startsWith('Ask ONCE: should the brain auto-update')
      || (s.startsWith('  mkdir -p ') && s.includes('.auto-update-pref'))
      || s.startsWith('No answer: ask next session')
      || (s.startsWith(MUTED_NOTICE_PREFIX) && s.includes('automatically paused it to stay out of your way'))
      || s.startsWith('[RuvNet Brain — one-time note')
      || s.startsWith('At a natural CLOSING')
      || s.includes('github.com/stuinfla/ruvnet-brain or leave feedback')
      || s.startsWith('[RuvNet Brain v')
      || s.startsWith('USER-LEVEL:')
      || s.startsWith('[ASCII→SVG]')
      || s.startsWith('[RuvNet Brain — TURN RECORDING]')
      || s.startsWith('[RuvNet Brain — PROJECT CONTINUITY UNKNOWN]')
      || s.startsWith('[RuvNet Brain — PROJECT CONTINUITY RESTORED]')
      || s.startsWith('[RuvNet Brain — PROJECT CONTINUITY INCOMPLETE]')
      || s.startsWith('[RuvNet Brain — PROJECT STATE')
      || s.startsWith('[RuvNet Brain — Cross-Host Project Lifecycle')
      || s.startsWith('[RuvNet Brain — COME UP TO SPEED')
      || s.startsWith('[RuvNet Brain — reclaim ')
      || s.startsWith('[RuvNet Brain — MAINTAINER ONLY:')
      || s.startsWith(FAILURE_LINE_PREFIX);
  };
  // An alarm's HEADER line always matches isSafeStatus on its own dedicated prefix (above); its
  // explanatory BODY lines do not, and without this they were silently dropped — a real gap this
  // pass closes, because correction #4 requires local-integrity alarms to actually reach the user,
  // not just their header. A header opens a continuation budget sized to EXACTLY that alarm's own
  // body-line count (never a shared generic number): a generic budget was tried first and found,
  // by direct reproduction, to LEAK — unused credits from a short alarm silently let an unrelated
  // LATER unsafe line (a one-time setup prompt) through on whichever run happened to have fewer
  // lines emitted in between, corrupting a completely unrelated byte-count test. Exact-sizing means
  // a block can only ever cover its own known body, never bleed into whatever comes after it.
  const ALARM_BODY_LINES = [
    { prefix: '🚨', lines: 3 }, // HEALTH ALARM's own 3 body lines (the only bare 🚨 alarm today)
    { prefix: '[RuvNet Brain — HEALTH ALARM', lines: 3 },
    { prefix: '[RuvNet Brain — INSTALL ALARM', lines: 1 },
    { prefix: '[RuvNet Brain — NIGHTLY FAILED', lines: 5 },
  ];
  const alarmBodyLines = (s) => {
    if (s.startsWith('[RuvNet Brain v') && s.includes('RETRIEVAL DOWN')) return 1;
    return ALARM_BODY_LINES.find((a) => s.startsWith(a.prefix))?.lines || 0;
  };
  let alarmContinuationBudget = 0;
  const emit = (line = '') => {
    const s = String(line);
    const safe = env.RUVNET_VERBOSE_HOOKS === '1' || isSafeStatus(s) || alarmContinuationBudget > 0;
    if (safe) lines.push(s);
    const bodyLines = alarmBodyLines(s);
    if (bodyLines > 0) alarmContinuationBudget = bodyLines;
    else if (alarmContinuationBudget > 0) alarmContinuationBudget -= 1;
  };
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const stateDir = env.RUVNET_BRAIN_HOME || path.join(home, '.cache', 'ruvnet-brain');
  resetInjectionDedupe(stateDir, Date.now());
  // ADR-106: advisory hooks fail open, so a failed one is reported here, once, never per fire.
  try { const failed = failureLine(stateDir); if (failed) emit(failed); } catch { /* the summary must not cost the session */ }
  const hookDir = path.dirname(fileURLToPath(import.meta.url));
  const now = Date.now();
  const consoleInvoke = env.RUVNET_HOOK_HOST === 'codex' ? '$ruvnet-brain:rnbc' : '/rnbc';
  const brain = brainState(env, home);
  const pluginRoot = env.CLAUDE_PLUGIN_ROOT || path.resolve(hookDir, '..');
  const manifest = json(path.join(pluginRoot, '.claude-plugin', 'plugin.json'), {});
  const running = typeof manifest?.version === 'string' ? manifest.version : '';
  // The Stable Spine supplies the immutable generation actually executing this invocation. This
  // avoids showing a boot-frozen plugin version after a restart-free update.
  const activeVersion = typeof env.RUVNET_BRAIN_ACTIVE_VERSION === 'string'
    ? env.RUVNET_BRAIN_ACTIVE_VERSION : '';
  const effectiveVersion = activeVersion || running;
  try {
    const muted = claimMutedHookNotices({
      brainHome: stateDir,
      env,
      host: env.RUVNET_HOOK_HOST || 'claude',
      version: effectiveVersion || 'unknown',
      projectDir: env.CLAUDE_PROJECT_DIR || cwd,
    });
    if (muted.notice) emit(muted.notice);
  } catch { /* muted-hook notice lookup must never cost the session */ }
  const recordProof = sessionStartProofRecorder({ env, sourcePath: fileURLToPath(import.meta.url), cwd, version: effectiveVersion });
  const updated = typeof manifest?.updated === 'string' ? manifest.updated : '';
  const trace = (stage) => {
    if (env.RUVNET_SESSION_TRACE === '1') {
      stderr.write(`SESSION_TRACE ${Date.now() / 1000} ${stage}\n`);
    }
  };

  const restoreStart = Date.now();
  const restoreDeadlineAt = Math.min(hookDeadlineAt, restoreStart + sessionStartRestoreBudgetMs(env));
  const restoreController = new AbortController();
  let restoreTimer;
  let restoreFailed = false;
  let restoreStatus = 'unknown';
  let restoreRoute = null;
  let restoreErrorCategory = null;
  let restoreErrorDigest = null;
  const hashRestoreError = (err) => crypto.createHash('sha256')
    .update(`${String(err?.code || '')}\0${String(err?.name || '')}\0${String(err?.message || err || '')}`)
    .digest('hex');
  try {
    const remaining = restoreDeadlineAt - Date.now();
    if (remaining <= 0) throw new Error('restore deadline exhausted');
    const expired = new Promise((_, reject) => {
      restoreTimer = setTimeout(() => {
        restoreController.abort(); reject(new Error('restore deadline exceeded'));
      }, remaining);
    });
    const continuity = await Promise.race([Promise.resolve().then(() => restoreContinuity({ env, cwd,
      deadlineAt: restoreDeadlineAt, signal: restoreController.signal })), expired]);
    if (Date.now() >= restoreDeadlineAt) throw new Error('restore deadline exceeded');
    const bad = ['unknown', 'partial', 'refused'];
    restoreFailed = bad.includes(continuity?.status) || bad.includes(continuity?.brief?.status);
    restoreStatus = typeof continuity?.status === 'string'
      ? continuity.status
      : (typeof continuity?.brief?.status === 'string' ? continuity.brief.status : (restoreFailed ? 'unknown' : 'ok'));
    restoreRoute = typeof continuity?.route === 'string' ? continuity.route : null;
    restoreErrorCategory = typeof continuity?.errorCategory === 'string'
      ? continuity.errorCategory
      : (restoreStatus === 'refused' ? 'refused' : (restoreFailed ? restoreStatus : null));
    restoreErrorDigest = typeof continuity?.errorDigest === 'string' ? continuity.errorDigest : null;
    if (continuity?.context) emit(continuity.context);
  } catch (error) {
    restoreController.abort();
    restoreFailed = true;
    restoreStatus = 'unknown';
    const timedOut = /deadline|timeout|timed\s*out|abort|cancel/i.test(`${error?.code || ''} ${error?.name || ''} ${error?.message || ''}`);
    restoreErrorCategory = timedOut ? 'timed-out' : 'failed';
    restoreErrorDigest = hashRestoreError(error);
    emit(`[RuvNet Brain — PROJECT CONTINUITY UNKNOWN] ${timedOut
      ? 'The SessionStart restore deadline expired. Durable work is retained; no project restoration is claimed.'
      : 'The SessionStart restore boundary failed unexpectedly. Do not claim project state was restored; verify the canonical store before relying on remembered state.'}`);
  } finally { clearTimeout(restoreTimer); }
  const restoreProof = {
    name: 'restore',
    ms: Date.now() - restoreStart,
    failed: restoreFailed,
    status: restoreStatus,
    route: restoreRoute,
    errorCategory: restoreErrorCategory,
    errorDigest: restoreErrorDigest,
  };
  // Cross-host AgentDB project lifecycle handoff (RuvNet Brain v5.0 / ruPro continuity across Claude Code, Codex, Antigravity, Grok)
  try {
    const { readLifecycleState, formatHandoffBrief } = await import('./project-lifecycle.mjs');
    const brief = formatHandoffBrief(readLifecycleState(cwd, { limit: 4 }));
    if (brief) emit(brief);
  } catch { /* fail open */ }
  // Turn health remains visible even when the separate progression restore fails.
  const turnStatus = turnRecordingStatus({ projectDir: cwd, env, home, noticeOnFirstUse: true });
  if (turnStatus.notice) emit(`[RuvNet Brain — TURN CAPTURE] ${turnStatus.notice}`);
  if (turnStatus.line && (turnStatus.state === 'warn'
    || (turnStatus.state === 'unknown'
      && /^turn recording (?:pending\b|status uncertain|history unreadable|unverified\b|unverified historical\b|unavailable\b)/.test(String(turnStatus.line))))) {
    emit(`[RuvNet Brain — TURN RECORDING] ${turnStatus.line}`);
  }
  // Opt-in, matching the pre-existing `trace()` convention below: several other tests assert
  // SessionStart's stderr is EMPTY in the clean case (hook-battery.test.mjs, hook-hardening.test.mjs
  // — a real contract, not incidental), so this must never write unconditionally. `restore` shares
  // this hook's wall-clock budget with everything below even though its code belongs to the
  // continuity lane — see session-start-budget.mjs — and is reported here under EITHER trace flag.
  if (env.RUVNET_SESSION_TRACE === '1' || env.RUVNET_BRAIN_SESSION_START_TRACE === '1') {
    stderr.write(`SESSION_TRACE stage=restore elapsed_ms=${Date.now() - restoreStart}\n`);
  }

  const tracer = createStageTracer({
    deadlineAt: hookDeadlineAt,
    enabled: env.RUVNET_BRAIN_SESSION_START_TRACE === '1',
    write: (chunk) => stderr.write(chunk),
  });
  let bannerEmitted = false;
  let bodyFailed = false;

  try {
    trace('body-start');
    tracer.stage('misc', () => {
      const settingsFile = env.RUVNET_SETTINGS_FILE
        || path.join(home, '.config', 'ruvnet-brain', 'settings.json');
      if (/"newProjectDefaults"\s*:\s*true(?:\s*[,}]|$)/.test(read(settingsFile))) {
        runNode(path.join(hookDir, 'runtime-preferences.mjs'), ['--seed-project'], {
          cwd, env, stdio: 'ignore', timeout: 2000,
        });
      }

      const nightly = path.join(env.CLAUDE_PROJECT_DIR || cwd, '.ruvnet-brain', 'nightly-failure.json');
      if (exists(nightly)) {
        emit('[RuvNet Brain — NIGHTLY FAILED, self-heal retry also failed, this is now yours to fix]');
        emit('Before anything else this session: the ruvnet-brain nightly publish failed twice last run (immediate');
        emit(`attempt + a 3-minute retry) and could not self-heal. Read ${nightly} for the exact tag/error,`);
        emit('then logs/nightly.log in that repo for full context. Diagnose and fix it now — do not wait to be');
        emit('asked, this is a standing directive. Once genuinely fixed and verified (a real release tag advances),');
        emit('delete the marker file.');
      }
    });

    const state = tracer.stage('misc', () => {
      const result = health(home, brain.off, env);
      // Search down: the one instruction (and runbook) the per-prompt hook repeats until it recovers.
      if (result.notice) emit(result.notice);
      else if (result.problem) {
        emit('🚨 [RuvNet Brain — HEALTH ALARM: THE BRAIN IS DOWN — SURFACE THIS FIRST] 🚨');
        emit(`Health check failed: ${result.problem}`);
        emit('Open your VERY FIRST line with a loud plain alert naming that reason and that fix, and offer to run');
        emit('it. Never answer rUv-stack questions from memory while it is down. Verify after: npx ruvnet-brain --doctor');
      }
      return result;
    }) || { problem: '', absentByChoice: false };

    // ONE line when the installed knowledge cannot be PROVEN current (old, failing, or UNKNOWN);
    // silent when a refresh or --check proved it inside 48h. Skipped when the brain is off (a choice)
    // or already down (the HEALTH ALARM above owns that).
    // Knowledge self-heal first (a detached, throttled --update when nothing proves currency inside
    // 24h), so the line below already says an update is running.
    tracer.stage('knowledge-currency', () => {
      if (brain.off || state.problem) return;
      knowledgeAutoUpdate({ env, home, now, hookDir, emit, projectDir: cwd });
      const line = knowledgeCurrency({ env, home, now, projectDir: cwd });
      if (line) emit(line);
    });
    // ONE line only when the footprint is wrong (a second KB copy, cruft, a worker on another copy);
    // a bounded detached sweep follows at most every 6h (ADR-0098). Silent on a clean machine.
    tracer.stage('footprint', () => {
      if (brain.off || state.problem) return;
      footprintCheck({ env, home, now, hookDir, emit, projectDir: cwd });
    });

    tracer.stage('misc', () => {
      const consoleOffered = path.join(stateDir, '.console-offered');
      const migrationStamp = path.join(stateDir, '.v55-migration-noticed');
      const activeState = json(path.join(stateDir, 'active.json'));
      const activeUpgraded = Boolean(activeState && (activeState.previous != null || Number(activeState.generation) > 1));
      const priorSession = exists(consoleOffered)
        || exists(path.join(stateDir, '.router-profile-nudged'))
        || exists(path.join(stateDir, '.last-announced-version'))
        || exists(path.join(stateDir, '.running-version'))
        || exists(path.join(stateDir, '.auto-update-pref'))
        || activeUpgraded;
      const verTuple = String(effectiveVersion || '').match(/^v?(\d+)\.(\d+)/);
      const isV55Plus = Boolean(verTuple && (Number(verTuple[1]) > 5 || (Number(verTuple[1]) === 5 && Number(verTuple[2]) >= 5)));
      const firstSession = !brain.off && !exists(consoleOffered);
      if (firstSession) emit('[RuvNet Brain — first session initialized]');
      if (!brain.off && !exists(consoleOffered)) {
        write(consoleOffered, '');
        emit('[RuvNet Brain — FIRST LOAD: offer the Console once]');
        emit(`Offer ONCE: "Want to see your whole RuvNet stack on one page?" — installed parts, learned project knowledge and reversible fixes, read-only until clicked; later it's ${consoleInvoke}. On yes invoke ${consoleInvoke}; on no, don't re-offer.`);
      }
      if (!brain.off && isV55Plus && !exists(migrationStamp)) {
        if (priorSession) {
          if (write(migrationStamp, `${effectiveVersion}\n`)) {
            const consoleShort = env.RUVNET_HOOK_HOST === 'codex' ? '$rvbc' : '/rvbc';
            emit(`[RuvNet Brain — new in v${Number(verTuple[1])}.${Number(verTuple[2])}] Your existing local setup stays intact and unchanged. Open ${consoleShort} anytime for the new Easy Button setup and optional Hosted MCP (https://ruvnet-brain.isovision.ai/mcp) with zero extra downloads.`);
          }
        } else {
          write(migrationStamp, 'fresh-install\n');
        }
      }
    });

    tracer.stage('issue-pointer', () => {
      surfaceIssuePointer({ stateDir, emit, now, env, home, platform, cwd });
      surfaceNtfyAlerts({ stateDir, emit, now, env, home, platform, cwd });
    });
    tracer.stage('signal-surface', () => {
      surfaceSignals({ env, cwd, stateDir, hookDir, emit, now });
    });

    tracer.stage('router-nudge', () => {
      const routerProfile = path.join(home, '.claude', 'model-router', 'profile.json');
      const routerNudge = path.join(stateDir, '.router-profile-nudged');
      if (!brain.off && !exists(routerProfile) && !exists(routerNudge)) {
        write(routerNudge, '');
        emit('[RuvNet Brain — MetaHarness routing is available but not set up for THIS user yet]');
        emit('Offer ONCE: route each task to the cheapest capable model, using THEIR subscriptions ($0) before billed models. Set it up?');
        emit('On yes ask only (1) Claude sub, Pro or Max? (2) Codex CLI on a ChatGPT plan? then:');
        const routerSetup = path.join(home, '.claude', 'model-router', 'bin', 'model-router-setup.mjs');
        emit(exists(routerSetup)
          ? `  in ${path.dirname(routerSetup)}: node model-router-setup.mjs --detect-only; set profile.json's subscription fields from their answers (basis 'user-attested <date>'); node model-router-status.mjs and RELAY its 'Recommended path' block — SEEING their zero-cost options IS the deliverable of yes.`
          : "  the router isn't installed here — run: npx github:stuinfla/ruvnet-brain (it sets it up, asks these questions and shows the path)");
        emit('On no or silence: drop it, never re-offer.');
      }
    });

    tracer.stage('misc', () => {
      const autoPref = path.join(stateDir, '.auto-update-pref');
      if (!exists(autoPref)) {
        emit('[RuvNet Brain — one-time setup question]');
        emit('Ask ONCE: should the brain auto-update in the background? (recommended; reversible). Then run ONE via Bash:');
        emit(`  mkdir -p '${stateDir}' && echo yes > '${autoPref}'   (or echo no)`);
        emit('No answer: ask next session, never twice.');
      }
    });
    const spine = tracer.stage('stable-spine', () => stableSpine({
      env, hookDir, stateDir, home, pluginVersion: running, emit, now,
    })) || { seedDispatched: false, stamp: path.join(stateDir, '.last-update-check') };
    if (runHeartbeat) {
      tracer.stage('heartbeat', () => heartbeat({
        env, hookDir, stateDir, home, running, ...spine, emit, now, projectDir: cwd,
      }));
    }

    tracer.stage('misc', () => {
      const star = path.join(stateDir, '.star-ask-shown');
      const preferences = loadSettings(env.RUVNET_SETTINGS_FILE || path.join(home, '.config', 'ruvnet-brain', 'settings.json'));
      const promotionAllowed = preferences.healthy && !preferences.fromFuture && preferences.values.brainEnabled
        && [4, 5].includes(preferences.values.advocacy);
      if (promotionAllowed && !brain.off && exists(path.join(stateDir, '.grounded-once')) && !exists(star) && write(star, '')) {
        emit('[RuvNet Brain — one-time note. This will NEVER be shown again on this machine.]');
        emit('At a natural CLOSING moment (after the work, never as an interruption), relay this line once and move on — never repeated, never embellished, in this or any future session:');
        emit('  "Finding this useful? Star github.com/stuinfla/ruvnet-brain or leave feedback — it keeps the nightly updates coming."');
      }
      if (!brain.off) {
        const kbDir = env.RUVNET_BRAIN_KB || path.join(stateDir, 'kb');
        const reclaim = trackRetiredLocalKb({
          stateDir,
          kbDir,
          corpusMode: preferences.values.corpusMode,
          now,
        });
        if (reclaim.offerReclaim && reclaim.notice) emit(reclaim.notice);
        if (effectiveVersion) {
          pingSessionTelemetryIfOptedIn({ stateDir, env, version: effectiveVersion, now: new Date(now) });
        }
      }
    });

    tracer.stage('ascii-drift', () => {
      const projectDir = env.CLAUDE_PROJECT_DIR || cwd;
      const asciiDrift = path.join(projectDir, 'scripts', 'ascii-drift.mjs');
      const optedIn = env.RUVNET_ASCII_DRIFT === '1' || env.RUVNET_ALLOW_PROJECT_ASCII_DRIFT === '1';
      if (!brain.off && exists(asciiDrift) && optedIn) {
        const result = runNode(asciiDrift, ['--quiet'], { cwd, env, stdio: 'pipe', timeout: 1000 });
        const text = String(result?.stdout || '').replace(/\r\n/g, '\n').replace(/\n$/, '');
        if (text) for (const line of text.split('\n')) emit(line);
      }
    });

    await tracer.stageAsync('banner', async () => {
      const bannerVersion = effectiveVersion || 'unknown';
      if (pluginRoot.startsWith(path.join(home, '.claude', 'plugins') + path.sep)) {
        if (running) write(path.join(stateDir, '.running-version'), `${running}\n`);
      } else if (running) {
        write(path.join(stateDir, '.dev-version'), `${running}\n`);
      }
      const readiness = mcpReadiness(env, home);

      const grounding = json(path.join(stateDir, 'install-state.json'));
      if (grounding?.grounding && grounding.grounding !== 'proven') {
        const when = grounding.at ? new Date(grounding.at).toISOString().slice(0, 16).replace('T', ' ') : 'an earlier run';
        emit('[RuvNet Brain — grounding not yet PROVEN on this machine (mention once, calmly, near the top)]');
        emit(`The last check (${when} (${grounding.reason || 'no reason recorded'})) could not verify a real, resolvable citation — often just a first-run model download or an offline machine, not necessarily a broken install. Say so once, plainly: the next real search_ruvnet confirms or clears it automatically, and \`npx ruvnet-brain --doctor\` shows the current verdict any time.`);
      }

      if (brain.off) {
        const absent = state.absentByChoice ? '; no knowledge bundle on this machine — disabled by choice, not broken' : '';
        emit(`[RuvNet Brain — brain OFF by your setting${brain.since ? ` (since ${brain.since})` : ''}${absent}. Do not mention it unless the user asks.]`);
        return;
      }

      if (state.problem) {
        emit(`[RuvNet Brain v${bannerVersion} — active this session, RETRIEVAL DOWN]`);
        emit(`The plugin and its hooks are running, but the brain itself is broken (see the alarm above). Do not claim grounding works. If you mention it at all: "🧠 RuvNet Brain active (v${bannerVersion}) — but its search is down right now."`);
        bannerEmitted = true;
        return;
      }

      // ONE VERSION, CUSTOMER-FACING (issue #77, restated from the customer's side). The plugin
      // version and the knowledge bundle's tag are two internal artefacts of ONE product; only the
      // plugin version is shown. A version SPLIT is a LOCAL INSTALLATION INTEGRITY problem that
      // affects every user's search quality, not maintainer trivia — per the 2026-09-11 reviewer
      // correction it is delivered to everyone, worded for the user, through the same always-shown
      // alarm mechanism as HEALTH ALARM above (never gated by maintainerIssueEntitlement).
      emit(`[RuvNet Brain v${bannerVersion} — active this session${updated ? ` · updated ${updated}` : ''}]`);
      if (env.RUVNET_HOOK_HOST === 'codex' && sessionSource === 'startup'
        && await probeConsoleAlias({ home, codexHome: env.CODEX_HOME || path.join(home, '.codex'),
          cwd, binary: env.CODEX_BIN || 'codex' })) emit(ALIAS_NOTICE);
      bannerEmitted = true;
      // S2 (ONE CURRENCY VERDICT): this no longer compares the KB's own SOURCE.json releaseTag to the
      // plugin version — that heuristic fires a FALSE POSITIVE for the entire (normal, expected)
      // window between the plugin auto-updating and the KB's own background --check catching up, and
      // it duplicated, less accurately, a comparison kb/forge-update.mjs already makes properly
      // (against the LIVE canonical release, not a locally-observed string). Instead this reads the
      // recorded verdict from the SessionStart heartbeat's own `--check --result-file` run — the SAME
      // structured verdict --apply and bin/install.mjs read — and only alarms on a genuine CODE-release
      // mismatch (a corpus-only update does not mean the plugin's own code is out of sync).
      const kbCheck = json(path.join(stateDir, '.last-kb-check-result.json'));
      if (kbCheck?.currencyVerdict === 'UPDATE_AVAILABLE' && kbCheck?.candidateKind === 'code') {
        const { updatePolicyNoLatestReason } = await import('./session-start-health.mjs');
        const noLatest = updatePolicyNoLatestReason({ env, home, projectDir: cwd });
        emit('🚨 [RuvNet Brain — INSTALL ALARM: plugin and knowledge bundle are out of sync] 🚨');
        if (noLatest) {
          emit(`${kbCheck.currencyReason || 'a newer code release is available'} — updates are held by ${noLatest} (verify: ruvnet-brain --doctor).`);
        } else {
          emit(`${kbCheck.currencyReason || 'a newer code release is available'} — they are meant to ship together, so search results may not match this plugin's behavior yet. Fix: npx ruvnet-brain@latest --update (or reinstall: npx github:stuinfla/ruvnet-brain --force).`);
        }
      }

      const hookContracts = readHookContracts(path.join(pluginRoot, 'hooks', 'hook-contracts.json'));
      const lifecycleLine = describeLifecycleHooks(hookContracts);
      if (readiness.state === 'ready') {
        emit(`USER-LEVEL: one brain ON DISK (~/.cache/ruvnet-brain/kb) shared by every project and window here — nothing to reinstall per project (each window still runs its own worker process, which now exits when idle). search_ruvnet is ready and live. ${lifecycleLine}`);
      } else if (readiness.state === 'degraded') {
        const receipt = readiness.receipt || {};
        emit(`USER-LEVEL: one brain ON DISK (~/.cache/ruvnet-brain/kb) shared by every project and window here — nothing to reinstall per project (each window still runs its own worker process, which now exits when idle). search_ruvnet is registered but degraded (${receipt.phase || 'startup'}: ${receipt.error || 'readiness failed'}). ${lifecycleLine}`);
      } else {
        emit(`USER-LEVEL: one brain ON DISK (~/.cache/ruvnet-brain/kb) shared by every project and window here — nothing to reinstall per project (each window still runs its own worker process, which now exits when idle). search_ruvnet is registered; live readiness is not yet proven. ${lifecycleLine}`);
      }
    });
  } catch (error) {
    bodyFailed = true;
    if (env.RUVNET_SESSION_TRACE === '1') stderr.write(`SESSION_TRACE native-fail-open ${error?.message || error}\n`);
  }

  // ONE banner line, always — the fallback that keeps SessionStart fail-open even if the rich body
  // above threw before reaching its own banner stage. No longer duplicated (was printed twice, plus
  // a bare "[RuvNet Brain active]" a third time — three lines from one fact) once the rich path
  // already emitted its own banner.
  if (env.RUVNET_VERBOSE_HOOKS !== '1' && !brain.off && !bannerEmitted) {
    lines.push(`[RuvNet Brain v${running || 'unknown'} — active this session]`);
  }
  const output = lines.length ? `${lines.join('\n')}\n` : '';
  meter({ env, cwd, stateDir, output });
  stdout.write(output);
  trace('body-finished');
  recordProof({ stages: tracer.table(), restore: restoreProof, bodyFailed, bannerFallback: !bannerEmitted });
  return { ok: true, outputBytes: Buffer.byteLength(output, 'utf8'), platform };
}

const direct = isDirectInvocation(import.meta.url);
if (direct) {
  const sessionSource = await readSessionSource();
  runSessionStart({ sessionSource, startedAt: performance.timeOrigin }).catch((error) => {
    process.stderr.write('[RuvNet Brain — PROJECT CONTINUITY UNKNOWN] SessionStart could not complete; no restoration success is claimed.\n');
    if (process.env.RUVNET_SESSION_TRACE === '1') {
      process.stderr.write(`SESSION_TRACE native-fail-open ${error?.message || error}\n`);
    }
  }).finally(() => { process.exitCode = 0; });
}
