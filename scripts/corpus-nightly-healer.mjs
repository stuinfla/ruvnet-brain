#!/usr/bin/env node
/**
 * Autonomous self-healing nightly corpus doctor (`com.ruvnet.corpus-nightly-healer`).
 *
 * Runs daily at 06:15 ET (after the 01:17 ET dispatch, 03:30 ET local refresh, and 05:17 ET retry)
 * and again at 18:15 ET. Unlike a passive alert-only check, this script actively diagnoses and
 * repairs every recoverable failure across ALL surfaces before escalating:
 *
 *   1. Local LaunchAgent guard: verifies `com.ruvnet.brain-update` is loaded in launchd; if
 *      unloaded, bootstraps `~/Library/LaunchAgents/com.ruvnet.brain-update.plist` immediately.
 *   2. GitHub pipeline heal (always strips stale GITHUB_TOKEN so `gh` uses ~/.config/gh/hosts.yml):
 *      - If newest published code release vX.Y.Z is missing `public-verification-aggregate.json`
 *        (the exact trap that silently stalled corpus-nightly-dispatch for 4 days), dispatches
 *        `recover-public-verification.yml` (rate-limited to 1 attempt / 12h per tag).
 *      - If newest code release IS install-verified AND `releases/latest` is > 28h old AND no
 *        corpus build is currently queued/in_progress, dispatches `corpus-nightly-dispatch.yml`
 *        (rate-limited to 1 attempt / 12h).
 *   3. Local Mac KB catch-up: if GitHub `releases/latest` is newer/fresher than the local KB,
 *      runs the local non-interactive refresh immediately so this Mac is never behind GitHub.
 *   4. Re-runs `corpus-freshness-check.mjs` to update `~/.cache/ruvnet-brain/corpus-freshness-status.json`.
 *   5. Writes a structured receipt (`~/.cache/ruvnet-brain/corpus-healer-receipt.json`) and ONLY
 *      notifies Stuart (ntfy + macOS desktop notification) if a surface remains unhealthy after
 *      auto-healing, naming the exact root cause and required action.
 *
 * Usage:
 *   node scripts/corpus-nightly-healer.mjs [--dry-run] [--json] [--notify]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDirectInvocation } from '../plugin/scripts/entrypoint.mjs';
import { NIGHTLY_LABEL } from '../plugin/scripts/nightly-scheduler.mjs';
import { runFreshnessCheck } from './corpus-freshness-check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = os.homedir();
const DEFAULT_BRAIN_HOME = process.env.RUVNET_BRAIN_HOME || path.join(HOME, '.cache', 'ruvnet-brain');
const DEFAULT_REPO = process.env.RUVNET_BRAIN_REPO || 'stuinfla/ruvnet-brain';
const BRAIN_UPDATE_LABEL = NIGHTLY_LABEL;
const CODE_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)$/;
const AUTO_DISPATCH_COOLDOWN_MS = 12 * 3_600_000;
const STALE_TRIGGER_HOURS = 28;

function cleanGhEnv(env = process.env) {
  const next = { ...env };
  delete next.GITHUB_TOKEN;
  delete next.GH_TOKEN;
  return next;
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}

export function semverDesc(a, b) {
  const ma = CODE_TAG_RE.exec(a);
  const mb = CODE_TAG_RE.exec(b);
  if (!ma || !mb) return 0;
  return (Number(mb[1]) - Number(ma[1])) || (Number(mb[2]) - Number(ma[2])) || (Number(mb[3]) - Number(ma[3]));
}

export function ensureLaunchAgentLoaded({
  platform = process.platform,
  uid = typeof process.getuid === 'function' ? process.getuid() : 501,
  plistPath = path.join(HOME, 'Library', 'LaunchAgents', `${BRAIN_UPDATE_LABEL}.plist`),
  dryRun = false,
  runCmd = spawnSync,
} = {}) {
  if (platform !== 'darwin') return { checked: false, status: 'skipped-non-macos', healed: false };
  if (!fs.existsSync(plistPath)) {
    return { checked: true, status: 'plist-missing', healed: false, detail: `Missing ${plistPath}` };
  }
  const target = `gui/${uid}/${BRAIN_UPDATE_LABEL}`;
  const probe = runCmd('launchctl', ['print', target], { encoding: 'utf8', timeout: 8000 });
  if (probe.status === 0) {
    return { checked: true, status: 'loaded', healed: false };
  }
  if (dryRun) {
    return { checked: true, status: 'would-bootstrap', healed: false, detail: `Unloaded: would bootstrap ${plistPath}` };
  }
  const boot = runCmd('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { encoding: 'utf8', timeout: 10000 });
  const recheck = runCmd('launchctl', ['print', target], { encoding: 'utf8', timeout: 8000 });
  if (recheck.status === 0) {
    return { checked: true, status: 'reloaded', healed: true, detail: `Bootstrapped unloaded ${BRAIN_UPDATE_LABEL}` };
  }
  return {
    checked: true,
    status: 'reload-failed',
    healed: false,
    detail: (boot.stderr || boot.stdout || `exit ${boot.status}`).trim().slice(0, 240),
  };
}

export function decideGithubHeal({
  releases = [],
  activeRuns = [],
  latestAgeHours = null,
  priorState = {},
  nowMs = Date.now(),
} = {}) {
  const publishedCode = releases
    .filter((r) => r && !r.draft && !r.prerelease && CODE_TAG_RE.test(String(r.tag_name || '')))
    .sort((a, b) => semverDesc(a.tag_name, b.tag_name));
  const newestCode = publishedCode[0] || null;
  if (!newestCode) {
    return { action: 'none', reason: 'no published code release found' };
  }
  const hasAggregate = (newestCode.assets || []).some((a) => a && a.name === 'public-verification-aggregate.json' && a.size > 0);
  const hasActive = (name) => activeRuns.some((r) => r && String(r.workflowName || r.name || '').includes(name)
    && ['queued', 'in_progress', 'waiting'].includes(String(r.status || '')));

  if (!hasAggregate) {
    if (hasActive('recover-public-verification') || hasActive('protected-release')) {
      return { action: 'wait', reason: `${newestCode.tag_name} missing aggregate, but recovery/release run is already active`, tag: newestCode.tag_name };
    }
    const lastRecover = priorState?.lastRecoverByTag?.[newestCode.tag_name] || 0;
    if (nowMs - lastRecover < AUTO_DISPATCH_COOLDOWN_MS) {
      return {
        action: 'escalate',
        reason: `${newestCode.tag_name} still missing public-verification-aggregate.json after auto-recovery attempt; needs a new code release with passing 3-OS verification`,
        tag: newestCode.tag_name,
      };
    }
    return {
      action: 'dispatch-recover-verification',
      tag: newestCode.tag_name,
      reason: `Newest code release ${newestCode.tag_name} lacks public-verification-aggregate.json (blocks corpus-nightly-dispatch)`,
    };
  }

  if (latestAgeHours !== null && latestAgeHours > STALE_TRIGGER_HOURS) {
    if (hasActive('corpus-nightly-dispatch') || hasActive('protected-release')) {
      return { action: 'wait', reason: `GitHub latest is ${latestAgeHours}h old, but a corpus run is already in progress` };
    }
    const lastDispatch = priorState?.lastCorpusDispatchMs || 0;
    if (nowMs - lastDispatch < AUTO_DISPATCH_COOLDOWN_MS) {
      return {
        action: 'escalate',
        reason: `GitHub latest is still ${latestAgeHours}h old despite auto-dispatch within the last 12h`,
      };
    }
    return {
      action: 'dispatch-corpus-nightly',
      tag: newestCode.tag_name,
      reason: `GitHub latest is ${latestAgeHours}h old (> ${STALE_TRIGGER_HOURS}h) and ${newestCode.tag_name} is install-verified`,
    };
  }

  return { action: 'none', reason: `GitHub pipeline healthy (${newestCode.tag_name} install-verified, latest age ${latestAgeHours ?? 'unknown'}h)` };
}

function ghJson(args, { runCmd = spawnSync, env = process.env } = {}) {
  const res = runCmd('gh', args, { encoding: 'utf8', env: cleanGhEnv(env), timeout: 20_000, maxBuffer: 16 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error(`gh ${args.slice(0, 3).join(' ')} failed: ${(res.stderr || res.stdout || `exit ${res.status}`).trim().slice(0, 240)}`);
  }
  return JSON.parse(res.stdout);
}

export async function runNightlyHealer({
  brainHome = DEFAULT_BRAIN_HOME,
  repo = DEFAULT_REPO,
  dryRun = false,
  notify = false,
  nowMs = Date.now(),
  runCmd = spawnSync,
} = {}) {
  const kbDir = path.join(brainHome, 'kb');
  const statePath = path.join(brainHome, 'corpus-healer-state.json');
  const receiptPath = path.join(brainHome, 'corpus-healer-receipt.json');
  const priorState = readJsonSafe(statePath) || { lastRecoverByTag: {}, lastCorpusDispatchMs: 0 };
  const actions = [];

  // 1. Ensure local nightly brain-update LaunchAgent is loaded
  const launchd = ensureLaunchAgentLoaded({ dryRun, runCmd });
  if (launchd.healed) actions.push(`Reloaded LaunchAgent ${BRAIN_UPDATE_LABEL}`);

  // 2. Baseline freshness check
  const before = await runFreshnessCheck({ brainHome, kbDir, nowMs, notify: false });

  // 3. Inspect GitHub pipeline and auto-heal if needed
  let githubHeal = { action: 'none', reason: 'not evaluated' };
  try {
    const releases = ghJson(['api', `repos/${repo}/releases?per_page=15`], { runCmd });
    const activeRuns = ghJson(['run', 'list', '--repo', repo, '--limit', '10', '--json', 'workflowName,status,conclusion,databaseId'], { runCmd });
    githubHeal = decideGithubHeal({
      releases,
      activeRuns,
      latestAgeHours: before.surfaces.github.ageHours,
      priorState,
      nowMs,
    });
    if (!dryRun && githubHeal.action === 'dispatch-recover-verification') {
      const r = runCmd('gh', ['workflow', 'run', 'recover-public-verification.yml', '--repo', repo, '-f', `tag=${githubHeal.tag}`], {
        encoding: 'utf8', env: cleanGhEnv(), timeout: 20_000,
      });
      if (r.status === 0) {
        actions.push(`Dispatched recover-public-verification.yml for ${githubHeal.tag}`);
        priorState.lastRecoverByTag = { ...(priorState.lastRecoverByTag || {}), [githubHeal.tag]: nowMs };
      } else {
        githubHeal.dispatchError = (r.stderr || r.stdout || `exit ${r.status}`).trim().slice(0, 240);
      }
    } else if (!dryRun && githubHeal.action === 'dispatch-corpus-nightly') {
      const r = runCmd('gh', ['workflow', 'run', 'corpus-nightly-dispatch.yml', '--repo', repo], {
        encoding: 'utf8', env: cleanGhEnv(), timeout: 20_000,
      });
      if (r.status === 0) {
        actions.push('Dispatched corpus-nightly-dispatch.yml');
        priorState.lastCorpusDispatchMs = nowMs;
      } else {
        githubHeal.dispatchError = (r.stderr || r.stdout || `exit ${r.status}`).trim().slice(0, 240);
      }
    }
  } catch (err) {
    githubHeal = { action: 'error', reason: err.message };
  }

  // 4. Local KB catch-up if GitHub latest is fresh & newer than local
  let localHeal = { attempted: false, ok: before.surfaces.local.ok };
  const ghTag = before.surfaces.github.tag;
  const localTag = before.surfaces.local.releaseTag;
  const ghFresh = before.surfaces.github.ok;
  if (!before.surfaces.local.ok && ghFresh && (ghTag !== localTag || before.surfaces.local.ageHours > 30)) {
    const updater = path.join(kbDir, 'forge-update.mjs');
    if (fs.existsSync(updater)) {
      if (dryRun) {
        localHeal = { attempted: false, status: 'would-update-local' };
      } else {
        const up = runCmd(process.execPath, [updater, '--apply', '--non-interactive'], {
          cwd: kbDir, encoding: 'utf8', timeout: 5 * 60_000, env: cleanGhEnv(),
        });
        localHeal = { attempted: true, ok: up.status === 0, exitCode: up.status };
        if (up.status === 0) actions.push(`Refreshed local KB to ${ghTag || 'latest'}`);
      }
    }
  }

  // 5. Re-run freshness check to record post-heal truth (and notify ONLY if still unhealthy after auto-heal)
  const after = (actions.length > 0 && !dryRun) || notify
    ? await runFreshnessCheck({ brainHome, kbDir, nowMs: Date.now(), notify: Boolean(notify && !dryRun) })
    : before;

  if (!dryRun) {
    writeJsonAtomic(statePath, priorState);
  }

  const receipt = {
    schemaVersion: 1,
    checkedAt: new Date(nowMs).toISOString(),
    dryRun,
    ok: after.corpusOk,
    launchd,
    githubHeal,
    localHeal,
    actions,
    remainingCorpusProblems: after.corpusProblems,
    remainingIssueProblems: after.issueProblems,
  };
  if (!dryRun) {
    writeJsonAtomic(receiptPath, receipt);
  }

  return receipt;
}

if (isDirectInvocation(import.meta.url)) {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes('--dry-run');
  const notify = argv.includes('--notify');
  const asJson = argv.includes('--json');
  const receipt = await runNightlyHealer({ dryRun, notify });
  if (asJson) {
    console.log(JSON.stringify(receipt, null, 2));
  } else if (receipt.ok) {
    console.log(`CORPUS HEALER OK${receipt.actions.length ? ` (healed: ${receipt.actions.join('; ')})` : ''}`);
  } else {
    console.error(`CORPUS HEALER NEEDS ATTENTION: ${receipt.remainingCorpusProblems.join('; ')}`);
    if (receipt.actions.length) console.error(`  Actions taken: ${receipt.actions.join('; ')}`);
    if (receipt.githubHeal?.reason) console.error(`  Diagnosis: ${receipt.githubHeal.reason}`);
    process.exit(1);
  }
}
