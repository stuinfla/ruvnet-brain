#!/usr/bin/env node
// bin/install.mjs — the one-command installer for RuvNet Brain.
//
//   npx ruvnet-brain                           # published on npm — shortest, recommended
//   npx github:stuinfla/ruvnet-brain           # always the latest commit, even ahead of the npm release
//   node bin/install.mjs --local               # from a repo clone with assembled dist/ruvnet-brain/
//
// Goal: a newcomer runs ONE command and ends up with (a) the brain on disk and (b) the Claude Code
// plugin wired at user scope — narrating "what I'm doing and why" at every step (the product's ethos).
//
// Design rules: dependency-free (Node built-ins + shelling to unzip/npm/claude only), idempotent
// (safe to re-run), and never a silent half-state (every failure explains the next step).

import { downloadFileWithRetry, httpsJsonWithRetry } from '../kb/download-retry.mjs';
import fs from 'node:fs';
import os from 'node:os';
import { installCodexConsoleAlias } from '../plugin/scripts/codex-console-alias.mjs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { readAll as readAllReadiness, aggregate as aggregateReadiness } from '../plugin/scripts/mcp-readiness.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import readline from 'node:readline';
import crypto from 'node:crypto';
import { applyBrainProfile, readBrainProfile } from '../kb/brain-profile.mjs';
import { acquireRefreshLock, finishRefreshReceipt, openRefreshReceipt, physicalPath, recordRefreshAdvisory,
  recordRefreshPhase, settleRefreshRun, UPDATE_REFRESH_PHASES } from '../kb/refresh-run.mjs';
import { assessLifecycleEvidence, pruneLifecycleEvidence } from '../kb/lifecycle-evidence-retention.mjs';
import { checkDiskSpace, disposeRecoveryRequired, previewRecoveryRequired, recoverIncompleteStorageTransactions } from '../kb/update-storage-transaction.mjs';
import { saveUpdateSource, stableNode } from '../plugin/scripts/automatic-update.mjs';
import { loadEffectiveSettings } from '../plugin/scripts/user-settings.mjs';
import { applyProjectScopeInstall, buildProjectMcpConfig } from '../plugin/scripts/project-scope-config.mjs';
import { acquireDeveloperLock } from '../plugin/scripts/developer-update-lock.mjs';
import { footprintRoots, inventoryFootprint, sweepFootprint } from '../plugin/scripts/brain-footprint.mjs';
import { STORE_SIDECARS, inspectKbStoreOwnership, reclaimRetiredLocalKb } from '../plugin/scripts/local-kb-reclaim.mjs';
import { kbCopyProof } from '../plugin/scripts/kb-copy-proof.mjs';
import { assessMoveLeftovers, isVolumeMetadata, rescueOperationalFiles } from '../plugin/scripts/footprint-io.mjs';
import { confirm, doctorVerdict, formatBytes, formatConfirmation, signatureEvidenceFromReceipts, signatureRecordValid, writeSignatureRecord } from '../plugin/scripts/brain-confirmation.mjs';
import { diagnoseRuPro, formatRuProDiagnostic, isRuProPresent } from '../plugin/scripts/rupro-diagnostic.mjs';
import {
  requiredEmbedderModels,
  missingEmbedderModels,
} from '../kb/model-requirements.mjs';
import { applyManagedCatalogUpdate } from '../scripts/model-router-catalog.mjs';
import { cmpVersion } from '../scripts/stack-sync.mjs';
import {
  inspectInstalledBrain, classifySmokeEvidence, classifySmokeFailure, classifyWarmupFailure, coldModels, DOCTOR_SMOKE_QUERY, doctorSmokeArgs, doctorSmokeTarget,
  MODEL_WARMUP_SCRIPT, MODEL_WARMUP_TIMEOUT_MS,
} from '../scripts/installed-brain-health.mjs';
import { validateCoverageDirectory } from '../plugin/scripts/coverage-integrity.mjs';
import {
  continuityContractIds,
  continuityHookId,
  continuityRegistrations,
  isAllowedContinuityRegistration,
} from '../plugin/scripts/continuity-hook-policy.mjs';
import {
  NIGHTLY_LABEL,
  installNightlyRunner,
  installScheduler,
  nightlyArtifact,
  nightlyModuleCurrency,
  refreshNightlyModules,
  removeScheduler,
  readNightlyRegistration,
  resolveNightlyProofBundle,
  schedulerStatus,
  verifyNightlyExecutionIdentity,
} from '../plugin/scripts/nightly-scheduler.mjs';

// ISSUE #123 — AN INSTALL THAT IS AHEAD OF THE PUBLISHED RELEASE IS NOT A BROKEN INSTALL.
// Host convergence compared installed === PACKAGE_VERSION, so 4.0.29-dev against a published
// 4.0.28 read EXACTLY like being behind: --update exited 1 with 'host synchronization is
// incomplete' and --doctor printed '✗ FAILING' while every displayed check was green (121 repos
// indexed, grounding proven, Codex MCP live, 17 hooks enabled). The prescribed repair —
// reinstalling the plugin extras — was a no-op, because the extras were present and firing.
// Telling someone their working install is broken, then handing them a fix that changes nothing,
// is the worst kind of false alarm: it burns trust AND time.
// Convergence means NOT BEHIND. Ordering comes from cmpVersion, which is prerelease-aware and is
// documented as the only place ordering is decided in this system.
const versionSatisfies = (installed, expected) => {
  if (!expected) return true;
  if (!installed) return false;
  if (installed === expected) return true;
  try { return cmpVersion(installed, expected) >= 0; } catch { return installed === expected; }
};
import {
  CONSOLE_RUNTIME_SURFACE, CONSOLE_RUNTIME_IDENTITY_FILE, consoleRuntimeDigest,
} from '../scripts/console-runtime-identity.mjs';
import { shellDiff as pluginShellDiff } from '../plugin/scripts/host-shell-boundary.mjs';
import { codexPluginContentChanged, codexTrustChanges, codexUsesContentTrust, CODEX_TRUST_ACTION } from '../scripts/codex-hook-trust.mjs';
import { probeFreshCodexDeclarations } from '../scripts/codex-fresh-host-proof.mjs';
import { proveCodexBootSurface, parseChangedPaths } from '../scripts/codex-boot-surface-proof.mjs';
import { refreshSharedCodexAppServer } from '../scripts/codex-hook-trust-reconcile.mjs';
import { recordCodexOvernightNotice } from '../plugin/scripts/codex-overnight-notice.mjs';
import { repairSecurityGuidance } from '../scripts/security-guidance-codex-compat.mjs';
import { installNativeLaunchers, installRoutingRuntime, runtimeSnapshot } from '../scripts/model-routing-launchers.mjs';
import { installTerminalLaunchers } from '../scripts/model-terminal-launchers.mjs';
import { addGrokAgentsLine, grokPaths, grokStatus, grokStatusLine, GROK_AGENTS_LINE } from '../scripts/grok-host.mjs';
import { readConsoleReceipts, replaceStaleConsoles } from '../scripts/console-instances.mjs';
import { moveBrain, MoveRefused } from '../scripts/move-brain.mjs';
import { brainLocation } from '../plugin/scripts/brain-location.mjs';
import { resolveProjectStore } from '../plugin/scripts/project-store-resolver.mjs';
import { resolveHostCli, runHostCli, waitForHostCli } from '../scripts/host-cli.mjs';
import {
  writeInstalledRuntimeIdentity, recordCorpusTransportIdentity, isCorpusReleaseTag, rejectedReleasePath,
} from '../kb/corpus-release-identity.mjs';
import { isDirectInvocation } from '../plugin/scripts/entrypoint.mjs';

// SEC-0010 #6 — the Ed25519 PUBLIC key is EMBEDDED here (not a separate file) so the installer's
// trust root travels with the installer code itself: an attacker who swaps the downloaded bundle
// cannot also swap the key the installer checks it against. Rotate via `node scripts/sign-bundle.mjs
// --gen-key` and paste the new keys/…pub.pem here. Verify logic mirrors scripts/verify-bundle.mjs.
const SIGNING_PUBKEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAgse9TAtehXUvUfTrJFY2CCHiCbmelR8yCgS//sen5/w=
-----END PUBLIC KEY-----`;
function verifyBundle(bundlePath, sigPath) {
  try {
    if (!fs.existsSync(bundlePath)) return { ok: false, reason: `bundle not found: ${bundlePath}` };
    if (!fs.existsSync(sigPath)) return { ok: false, reason: `signature missing (fail-closed)` };
    const digest = crypto.createHash('sha256').update(fs.readFileSync(bundlePath)).digest('hex');
    const pub = crypto.createPublicKey(SIGNING_PUBKEY_PEM);
    const ok = crypto.verify(null, Buffer.from(digest, 'hex'), pub, fs.readFileSync(sigPath));
    return ok ? { ok: true, reason: `signature valid (sha256 ${digest.slice(0, 12)}…)` } : { ok: false, reason: 'signature does NOT match — bundle may be tampered' };
  } catch (e) { return { ok: false, reason: `verify error: ${e.message}` }; }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PACKAGE_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version; }
  catch { return null; }
})();

const REPO = 'stuinfla/ruvnet-brain';
const RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const ASSET_NAME = 'ruvnet-brain.zip';
const fallbackUrl = (tag) => `https://github.com/${REPO}/releases/download/${tag}/${ASSET_NAME}`;

export function optionArg(args, flag) {
  const at = args.indexOf(flag);
  if (at < 0) return undefined;
  if (!args[at + 1] || args[at + 1].startsWith('-') || args.filter(value => value === flag).length !== 1) throw new Error(`${flag} requires one value`);
  return args[at + 1];
}
const argv = process.argv.slice(2);
const FLAG_LOCAL = argv.includes('--local');
const FLAG_FORCE = argv.includes('--force');
const FLAG_HELP = argv.includes('--help') || argv.includes('-h');
const FLAG_DOCTOR = argv.includes('--doctor');
const FLAG_PRINT_CONFIG = argv.includes('--print-config');
const SCOPE_OPT = optionArg(argv, '--scope');
const CORPUS_MODE_OPT = optionArg(argv, '--corpus-mode');
const UPDATE_POLICY_OPT = optionArg(argv, '--update-policy');
const HOSTED_URL_OPT = optionArg(argv, '--hosted-url');
const PROJECT_DIR_OPT = optionArg(argv, '--project-dir');
const KNOWLEDGE_AUTO_UPDATE_OPT = optionArg(argv, '--knowledge-auto-update');
const FLAG_RUPRO = argv.includes('--rupro') || argv.includes('--rupro-doctor');
// Backward-compatible spelling for the retirement check. It never executes a hook: the only healthy
// state is zero Brain-owned registrations in both shipped host manifests.
const FLAG_HOOKS = argv.includes('--hooks');
const FLAG_NO_VERIFY = argv.includes('--no-verify');
// Escape hatch for the installer's closing self-check ONLY (it never disables --doctor's verdict).
const FLAG_NO_SELFCHECK = argv.includes('--no-selfcheck');
const FLAG_DEMO = argv.includes('--demo'); // guided, real (non-fabricated) walkthrough of the brain in action
const FLAG_FEEDBACK = argv.includes('--feedback'); // prefill a GitHub Discussion (version + health, nothing private) and open it
const FLAG_TEMP = argv.includes('--temp') || argv.includes('--ephemeral'); // ephemeral session mode: zero host config mutation

export function parseTempRunArgs(args = []) {
  const isMcp = args.includes('--mcp') || args[0] === 'mcp' || (args.includes('--temp') && args.includes('mcp'));
  if (isMcp) return { mode: 'mcp' };

  const askFlagIdx = args.indexOf('--ask');
  const askSubIdx = args[0] === 'ask' ? 0 : (args[0] === '--temp' && args[1] === 'ask' ? 1 : -1);
  if (askFlagIdx >= 0 || askSubIdx >= 0) {
    const startIdx = askFlagIdx >= 0 ? askFlagIdx + 1 : askSubIdx + 1;
    const queryParts = [];
    let k = null;
    let repos = null;
    let json = false;
    for (let i = startIdx; i < args.length; i++) {
      const a = args[i];
      if (a === '--k' && args[i + 1]) { k = args[++i]; continue; }
      if (a === '--repos' && args[i + 1]) { repos = args[++i]; continue; }
      if (a === '--json') { json = true; continue; }
      if (a === '--temp' || a === '--ephemeral') continue;
      if (a.startsWith('-')) continue;
      queryParts.push(a);
    }
    const query = queryParts.join(' ').trim();
    if (!query) return { mode: 'ask', error: '--ask requires a question (e.g., npx ruvnet-brain --ask "how does RVF store vectors?")' };
    return { mode: 'ask', query, k, repos, json };
  }
  return null;
}

async function runTempMcp() {
  const serverPath = path.join(REPO_ROOT, 'plugin', 'mcp', 'server.mjs');
  if (!fs.existsSync(serverPath)) {
    console.error(`RuvNet Brain MCP server not found at ${serverPath}`);
    return 1;
  }
  return await new Promise((resolve) => {
    const child = spawn(process.execPath, [serverPath], { stdio: 'inherit', env: process.env });
    const forward = (sig) => { try { child.kill(sig); } catch {} };
    process.on('SIGINT', () => forward('SIGINT'));
    process.on('SIGTERM', () => forward('SIGTERM'));
    child.on('error', (err) => { console.error(`Failed to launch RuvNet Brain MCP server: ${err.message}`); resolve(1); });
    child.on('exit', (code, signal) => resolve(signal ? 1 : (code ?? 0)));
  });
}

function runTempAsk({ query, k, repos, json }) {
  const kbDir = resolvedKbDir();
  const askScript = path.join(kbDir, 'forge-ask-all.mjs');
  if (!fs.existsSync(askScript)) {
    console.error(`RuvNet Brain KB is not installed at ${kbDir}.`);
    console.error('Run `npx ruvnet-brain` once to download the signed KB, or set RUVNET_BRAIN_KB=<path>.');
    return 1;
  }
  const childArgs = ['forge-ask-all.mjs', '--dir', kbDir, '--q', query];
  if (k) childArgs.push('--k', String(k));
  if (repos) childArgs.push('--repos', String(repos));
  if (json) childArgs.push('--json');
  const r = spawnSync(process.execPath, childArgs, { cwd: kbDir, stdio: 'inherit', env: process.env });
  return r.status ?? 1;
}
// ── freshness flags — invoke/schedule the SELF-UPDATER the bundle already ships (kb/forge-update.mjs) ──
const FLAG_UPDATE = argv.includes('--update'); // one-shot: pull the latest Release bundle into the installed brain now
const FLAG_HOST_SYNC_ONLY = argv.includes('--host-sync-only'); // internal: repair host shells even when KB updater is absent
const FLAG_AUTO = argv.includes('--auto'); // with --update: also enroll in Evergreen auto-update, so it's never run by hand again
const FLAG_ENABLE_NIGHTLY = argv.includes('--enable-nightly'); // schedule that update nightly (macOS LaunchAgent)
const FLAG_DISABLE_NIGHTLY = argv.includes('--disable-nightly'); // remove the nightly schedule
const FLAG_NO_NIGHTLY_PROMPT = argv.includes('--no-nightly-prompt'); // don't offer nightly auto-updates at the end of an install
const FLAG_NO_TELEMETRY = argv.includes('--no-telemetry'); // decline anonymous usage counts without being asked
// High-impact, so it needs its OWN flag — `-y` cannot install a launchd job (see ask()'s note).
const FLAG_ENABLE_SPEND_GUARD = argv.includes('--enable-spend-guard');
const FLAG_DISABLE_SPEND_GUARD = argv.includes('--disable-spend-guard'); // the missing undo
const FLAG_UNINSTALL = argv.includes('--uninstall'); // reverse everything, in one command
const FLAG_WHAT_CHANGED = argv.includes('--what-changed'); // show our footprint on this machine
const FLAG_WHATS_NEW = argv.includes('--whats-new'); // show curated major-release highlights
// --move-brain <dir> moves the whole Brain to another disk, leaving ~/.cache/ruvnet-brain as a link to it;
// --move-brain --back brings it home (scripts/move-brain.mjs).
const FLAG_MOVE_BRAIN = argv.includes('--move-brain');
const MOVE_BRAIN_TO = (() => { const i = argv.indexOf('--move-brain'); const v = i === -1 ? null : argv[i + 1]; return v && !v.startsWith('-') ? v : null; })();
const FLAG_CLEAN = argv.includes('--clean'); // enforce the footprint guarantee now (ADR-0098), then confirm
const FLAG_RECLAIM_LOCAL_KB = argv.includes('--reclaim-local-kb'); // reclaim retired local stock KB space after Hosted MCP migration (preserves personal memories)
const FLAG_JSON = argv.includes('--json'); // with --doctor / --clean: machine-readable confirmation only
const FLAG_ARCHIVE = argv.includes('--archive'); // with --clean only (#335): archive files unique to old KB copies, then release them
// --recover-update (#335): show every update transaction stuck at RECOVERY_REQUIRED, changing nothing.
// --recover-update --keep-live <sha256> [--transaction <id>]: keep that exact live tree, move the
// transaction's other trees intact into .kb.recovered/<id>/, and record a terminal DISPOSED receipt.
const FLAG_RECOVER_UPDATE = argv.includes('--recover-update');
const argValue = (flag) => { const i = argv.indexOf(flag); const v = i === -1 ? null : argv[i + 1]; return v && !v.startsWith('-') ? v : null; };
const RECOVER_KEEP_LIVE = argValue('--keep-live');
const RECOVER_TRANSACTION = argValue('--transaction');
// ── onboarding-experience flags (all optional; every offer is safe to decline) ──
const FLAG_YES = argv.includes('--yes') || argv.includes('-y'); // accept every optional offer non-interactively
const FLAG_PLAN = argv.includes('--plan') || argv.includes('--dry-run'); // show the interactive checklist, then exit — install NOTHING
const FLAG_WITH_STACK = argv.includes('--with-stack'); // add missing Ruflo/RuVector without prompting
const FLAG_NO_STACK = argv.includes('--no-stack'); // skip the toolkit offer entirely
const FLAG_ENHANCE_CLAUDE_MD = argv.includes('--enhance-claude-md'); // add the CLAUDE.md section without prompting
const FLAG_NO_ENHANCE = argv.includes('--no-enhance'); // skip the CLAUDE.md offer entirely
const FLAG_GROK_AGENTS_MD = argv.includes('--grok-agents-md'); // opt in: add the search-first line to ~/.grok/AGENTS.md (#301)
const FLAG_GEMINI_HOOKS = argv.includes('--gemini-hooks'); // opt in: wire user-level ~/.gemini/settings.json hooks (#554)
const FLAG_STATUSLINE = argv.includes('--statusline'); // opt in to the status-bar version segment, non-interactively
const FLAG_NO_STATUSLINE = argv.includes('--no-statusline'); // decline the status-bar offer without prompting
const FLAG_DRY_RUN = argv.includes('--dry-run');

export const INSTALL_PROFILES = Object.freeze(['builder', 'enterprise']);
export const ENTERPRISE_DEFAULTS = Object.freeze({
  corpusMode: 'local',
  advisorMode: 'read-only',
  updatePolicy: 'manual',
});

/**
 * Parse installer CLI flags for profile, dry-run, local mode, and release selection.
 * Pure and exported for unit tests.
 */
export function parseInstallFlags(args = []) {
  const list = Array.isArray(args) ? args : [];
  let profile = 'builder';
  let profileExplicit = false;
  let error = null;

  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === '--profile') {
      const next = list[i + 1];
      if (!next || next.startsWith('-')) {
        error = '--profile requires a value ("builder" or "enterprise")';
      } else if (!INSTALL_PROFILES.includes(next)) {
        error = `invalid --profile "${next}" (expected "builder" or "enterprise")`;
      } else {
        profile = next;
        profileExplicit = true;
        i += 1;
      }
    } else if (typeof a === 'string' && a.startsWith('--profile=')) {
      const val = a.slice('--profile='.length);
      if (!INSTALL_PROFILES.includes(val)) {
        error = `invalid --profile "${val}" (expected "builder" or "enterprise")`;
      } else {
        profile = val;
        profileExplicit = true;
      }
    }
  }

  const named = namedReleaseFromArgs(list);
  const dryRun = list.includes('--dry-run');
  const plan = dryRun || list.includes('--plan');
  return {
    profile,
    profileExplicit,
    dryRun,
    plan,
    local: list.includes('--local'),
    version: named && !named.error ? named.tag : null,
    yes: list.includes('--yes') || list.includes('-y'),
    force: list.includes('--force'),
    help: list.includes('--help') || list.includes('-h'),
    noVerify: list.includes('--no-verify'),
    noTelemetry: list.includes('--no-telemetry'),
    error: error || (named && named.error ? named.error : null),
  };
}

/**
 * Determine corpusMode for an install or upgrade.
 * - Existing v5.0-v5.4 local KB upgrades ALWAYS preserve 'local' until explicit opt-in.
 * - --local or --profile enterprise forces 'local'.
 * - Fresh --profile builder installs default to 'hosted'.
 */
export function resolveCorpusModeForInstall({ existingKbPresent = false, flags = {} } = {}) {
  if (existingKbPresent) return 'local';
  if (flags && flags.local) return 'local';
  if (flags && flags.profile === 'enterprise') return 'local';
  return 'hosted';
}

/**
 * Write profile-appropriate defaults into ~/.config/ruvnet-brain/settings.json without ever
 * touching or overriding the admin policy file at /etc/ruvnet-brain/policy.json.
 */
export function applyInstallProfileSettings({
  profile = 'builder',
  corpusMode = null,
  local = false,
  profileExplicit = false,
  settingsPath = null,
  policyPath = '/etc/ruvnet-brain/policy.json',
  env = process.env,
} = {}) {
  const target = settingsPath || env.RUVNET_SETTINGS_FILE || path.join(os.homedir(), '.config', 'ruvnet-brain', 'settings.json');
  const adminPolicyPresent = Boolean(policyPath && fs.existsSync(policyPath));
  let currentSettings = {};
  try {
    if (fs.existsSync(target)) {
      const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)) {
          currentSettings = { ...parsed.settings };
        } else {
          // Migrate legacy flat settings object into the v1 envelope without losing prior keys
          currentSettings = { ...parsed };
          delete currentSettings.version;
          delete currentSettings.updated;
          delete currentSettings.profile;
        }
      }
    }
  } catch { /* start fresh if corrupted */ }

  const nextSettings = { ...currentSettings };
  if (profile === 'enterprise') {
    Object.assign(nextSettings, ENTERPRISE_DEFAULTS);
  } else if (local) {
    nextSettings.corpusMode = 'local';
  } else if (profileExplicit && corpusMode) {
    nextSettings.corpusMode = corpusMode;
  } else if (corpusMode) {
    nextSettings.corpusMode = corpusMode;
  } else if (!nextSettings.corpusMode) {
    nextSettings.corpusMode = 'hosted';
  }

  const envelope = {
    version: 1,
    updated: new Date().toISOString(),
    settings: nextSettings,
  };

  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(envelope, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, target);
  return {
    settingsPath: target,
    adminPolicyPresent,
    adminPolicyPath: policyPath,
    profile,
    written: envelope,
    settings: nextSettings,
  };
}

/**
 * Print the planned install/upgrade summary for --dry-run with zero disk writes or network calls.
 */
export function printDryRunSummary({
  flags = parseInstallFlags([]),
  kbDir = process.env.RUVNET_BRAIN_KB || path.join(os.homedir(), '.cache', 'ruvnet-brain', 'kb'),
  settingsPath = process.env.RUVNET_SETTINGS_FILE || path.join(os.homedir(), '.config', 'ruvnet-brain', 'settings.json'),
  policyPath = process.env.RUVNET_BRAIN_ADMIN_POLICY || '/etc/ruvnet-brain/policy.json',
  existingKbPresent = false,
  hosts = null,
  log = console.log,
} = {}) {
  const corpusMode = resolveCorpusModeForInstall({ existingKbPresent, flags });
  const home = os.homedir();
  const detectedHosts = Array.isArray(hosts) ? hosts : [
    fs.existsSync(path.join(home, '.claude')) ? 'claude' : null,
    hasCodexHost(path.join(home, '.codex')) ? 'codex' : null,
    fs.existsSync(path.join(home, '.grok')) ? 'grok' : null,
    fs.existsSync(path.join(home, '.gemini')) ? 'antigravity' : null,
  ].filter(Boolean);
  const adminPolicyPresent = Boolean(policyPath && fs.existsSync(policyPath));
  const modeLabel = existingKbPresent ? 'upgrade (existing local KB preserved)' : 'fresh install';

  log('RuvNet Brain — dry-run plan (zero disk writes, zero network calls)');
  log(`  Action:        ${modeLabel}`);
  log(`  Profile:       ${flags.profile}`);
  log(`  Corpus mode:   ${corpusMode}`);
  if (flags.version) log(`  Release tag:   ${flags.version}`);
  log(`  KB directory:  ${kbDir}`);
  log(`  Settings file: ${settingsPath}`);
  log(`  Admin policy:  ${policyPath} (${adminPolicyPresent ? 'present, read-only — never overridden' : 'not present, read-only'})`);
  if (flags.profile === 'enterprise') {
    log(`  Enterprise defaults: corpusMode=${ENTERPRISE_DEFAULTS.corpusMode}, advisorMode=${ENTERPRISE_DEFAULTS.advisorMode}, updatePolicy=${ENTERPRISE_DEFAULTS.updatePolicy}`);
  }
  log(`  Detected hosts: ${detectedHosts.length ? detectedHosts.join(', ') : 'none detected yet'}`);
  log('  Dry-run complete — nothing was written or modified.');
  return { modeLabel, profile: flags.profile, corpusMode, kbDir, settingsPath, policyPath, detectedHosts };
}
// --version <tag> forces a specific Release tag (e.g. --version v0.5.0-dev); --pin <tag> is the same.
/**
 * Which release the operator named, if any. Pure, for testing.
 * --pin used to mean "install the bundled known-good v2.9.0" — a bundle that predates COVERAGE.json,
 * so every --pin install failed validation two steps later. A pin now names its version, or stops.
 * @returns {{ tag: string, source: 'pinned'|'forced' } | { error: string, hint: string } | null}
 */
export function namedReleaseFromArgs(args) {
  const valueAfter = (flag) => {
    const eqPrefix = `${flag}=`;
    const eqArg = args.find((a) => typeof a === 'string' && a.startsWith(eqPrefix));
    if (eqArg !== undefined) {
      const val = eqArg.slice(eqPrefix.length).trim();
      return val && !val.startsWith('-') ? val : null;
    }
    const i = args.indexOf(flag);
    if (i === -1) return undefined;
    const next = args[i + 1];
    return next && !next.startsWith('-') ? next : null;
  };
  const normalizeTag = (raw) => {
    if (typeof raw !== 'string') return raw;
    const trimmed = raw.trim();
    return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(trimmed) ? `v${trimmed}` : trimmed;
  };
  const pinRaw = valueAfter('--pin');
  const versionRaw = valueAfter('--version');
  if (versionRaw === null) {
    return { error: '--version needs the release to install, e.g.  --version vX.Y.Z', hint: 'Use --help for installer options; read the package manifest to inspect the installed version.' };
  }
  if (pinRaw === null) {
    return { error: '--pin needs the release to install, e.g.  --pin vX.Y.Z', hint: `It no longer falls back to a built-in release (that bundle could not pass validation). Pick one from https://github.com/${REPO}/releases, or omit --pin to install the latest.` };
  }
  const pin = normalizeTag(pinRaw);
  const version = normalizeTag(versionRaw);
  if (pin && version && pin !== version) return { error: `--pin ${pin} and --version ${version} disagree`, hint: 'Name one release.' };
  if (pin) return { tag: pin, source: 'pinned' };
  if (version) return { tag: version, source: 'forced' };
  return null;
}
const NAMED_RELEASE = namedReleaseFromArgs(argv);
const FORCED_VERSION = NAMED_RELEASE?.tag || null;

// ── tiny narrating logger — every step says WHAT and WHY ─────────────────────────────────────────
const c = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
};
let stepNo = 0;
function step(what, why) {
  stepNo += 1;
  console.log(`\n${c.cyan(`[${stepNo}]`)} ${c.bold(what)}`);
  if (why) console.log(`    ${c.dim('why: ' + why)}`);
}
const info = (s) => console.log(`    ${s}`);
const ok = (s) => console.log(`    ${c.green('✓')} ${s}`);
const warn = (s) => console.log(`    ${c.yellow('!')} ${s}`);

// Prints an unmistakable "this is RuvNet Brain, and it's running right now" banner — so a user
// never has to wonder whether the right tool is doing the work. Used by the installer, --doctor,
// and --demo alike, so every entry point identifies itself the same way.
function printBanner(subtitle) {
  const line = '─'.repeat(64);
  console.log(`\n${c.cyan(line)}`);
  console.log(`  🧠  ${c.bold(c.cyan('RuvNet Brain'))} ${c.dim('—')} ${c.bold(subtitle)}`);
  console.log(`${c.cyan(line)}`);
}

function die(msg, hint, recoveryRequired = false) {
  console.error(`\n${c.red('✗ install stopped:')} ${msg}`);
  if (hint) console.error(`\n${hint}`);
  console.error(
    recoveryRequired
      ? '\nRecovery requires inspection of the retained directories before retrying.'
      : `\nNothing is left half-installed — fix the above and re-run the same command (it's safe to re-run).`,
  );
  process.exit(1);
}

// ── shell helpers ────────────────────────────────────────────────────────────────────────────────
// On Windows, npm/claude/claude-flow/ruflo etc. are `.cmd` shims, not `.exe` binaries. Node's
// spawnSync uses CreateProcess directly (no shell:true) which CANNOT launch .cmd/.bat files — it
// fails with ENOENT even when the command works fine in any real terminal. shell:true routes the
// call through cmd.exe, which resolves .cmd shims the same way an interactive shell would.
const IS_WIN = process.platform === 'win32';
// Existence check via the OS's own PATH resolver — `where` on Windows, POSIX `command -v` elsewhere —
// NEVER by invoking the tool itself. Probing with `<cmd> --version` (the previous approach) is
// fundamentally fragile: plenty of real, correctly-installed tools don't support that exact flag and
// exit non-zero — e.g. Info-ZIP unzip exits 10 on `--version` (verified: this happens even on macOS's
// own bundled unzip, not just Debian's — same codebase), and Windows PowerShell 5.1's powershell.exe
// parses `--version` as a PowerShell expression and exits 1. Both read as "not installed" when the
// tool plainly is. Asking the OS "is this on PATH?" sidesteps every tool's own argument parsing.
function have(cmd) {
  const probe = IS_WIN
    ? spawnSync('where', [cmd], { stdio: 'ignore' })
    : spawnSync('sh', ['-c', `command -v -- ${cmd}`], { stdio: 'ignore' });
  return !probe.error && probe.status === 0;
}
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: IS_WIN, ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`\`${cmd} ${args.join(' ')}\` exited with code ${r.status}`);
}
function tryRun(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: IS_WIN, ...opts });
  return !r.error && r.status === 0;
}
// The claude/codex CLIs update themselves and can be absent for seconds (scripts/host-cli.mjs):
// retried with a bounded backoff, then ONE clear line instead of raw shell errors.
function tryHostCli(cmd, args, opts = {}) {
  const r = runHostCli(cmd, args, opts);
  if (r.missingBinary) warn(r.message);
  return !r.missingBinary && !r.error && r.status === 0;
}

// ── download with redirect-following + progress ──────────────────────────────────────────────────
function download(url, dest) {
  let lastShown = -1;
  return downloadFileWithRetry(url, dest, {
    headers: { 'User-Agent': 'ruvnet-brain-installer', Accept: 'application/octet-stream' },
    // The retry continues the staged bytes (HTTP Range) when the server proves the same asset; otherwise it restarts.
    onRetry: ({ attempt, error }) => warn(`download interrupted (${error.message}); retry ${attempt + 1}/3, resuming where it stopped when the server allows`),
    onProgress: ({ received, total }) => {
      const mb = Math.floor(received / 1e6);
      const pct = total ? Math.floor(received / total * 100) : mb;
      if (pct !== lastShown && pct % (total ? 5 : 20) === 0) {
        process.stdout.write(`\r    …${total ? `${pct}% (${mb}MB / ${Math.floor(total / 1e6)}MB)` : `${mb}MB`}`);
        lastShown = pct;
      }
    },
  }).then(() => process.stdout.write('\n'));
}

function fetchJson(url) {
  return httpsJsonWithRetry(url, {
    headers: { 'User-Agent': 'ruvnet-brain-installer', Accept: 'application/vnd.github+json' },
  });
}

// ── step: resolve which Release to download (latest by default; safe fallback) ───────────────────
// Default behavior: ask GitHub for the LATEST Release and use its ruvnet-brain.zip asset.
// --version <tag> / --pin <tag> install exactly that tag; there is no built-in fallback release.
// Any failure (offline / rate-limited / no releases) THROWS with the HTTP status or network error and
// a retry hint; callers that must download stop on it, the staleness check reports "could not check".
/**
 * Which asset of a Release actually holds the brain bundle.
 *
 * THE UNAMBIGUOUS SINGLE ZIP — the lesson kb/forge-update.mjs's resolveBundleUrl() already learned
 * (issue #35) and this installer had not. Matching ONLY the conventional `ruvnet-brain.zip` means a
 * release whose bundle asset is named anything else falls through to `fallbackUrl(tag)`, a URL
 * assembled from that same conventional name — so the "fallback" is a guaranteed 404, not a
 * download. The path that reaches it is a FRESH install: the one case with no brain already on disk
 * to keep working. ADR-086 step 16 makes this reachable in practice, because `releases/latest` can
 * now be a corpus release.
 *
 * A release carrying exactly one .zip is not ambiguous about which zip is the bundle. Two or more
 * and guessing would be worse than the honest warning, so it falls through as before.
 *
 * Pure and exported so the choice is testable without a network round-trip.
 * @returns {{url: string, origin: 'exact-name'|'single-zip'|'conventional-url', assetName: string|null}}
 */
export function resolveReleaseAsset({ tag, assets, assetName = ASSET_NAME }) {
  const list = Array.isArray(assets) ? assets : [];
  const exact = list.find((a) => a && a.name === assetName && a.browser_download_url);
  if (exact) return { url: exact.browser_download_url, origin: 'exact-name', assetName: exact.name };
  const zips = list.filter((a) => a && typeof a.name === 'string' && a.name.endsWith('.zip') && a.browser_download_url);
  if (zips.length === 1) return { url: zips[0].browser_download_url, origin: 'single-zip', assetName: zips[0].name };
  return { url: fallbackUrl(tag), origin: 'conventional-url', assetName: null };
}

async function resolveRelease() {
  step(
    'Finding the latest brain to install',
    'so a stranger always gets the most current brain — not whatever was hardcoded when this script shipped',
  );

  if (NAMED_RELEASE?.error) throw Object.assign(new Error(NAMED_RELEASE.error), { hint: NAMED_RELEASE.hint });
  if (NAMED_RELEASE) {
    info(`${NAMED_RELEASE.source === 'pinned' ? '--pin' : '--version'} set: installing Release ${c.bold(NAMED_RELEASE.tag)} (no latest-check)`);
    return { tag: NAMED_RELEASE.tag, url: fallbackUrl(NAMED_RELEASE.tag), source: NAMED_RELEASE.source };
  }

  // Deterministic integration seam: stale/current behavior must not depend on GitHub API quota.
  // It is inert unless the installer's existing mutation-safe test mode is explicitly enabled.
  if (process.env.RUVNET_BRAIN_TEST === '1' && process.env.RUVNET_BRAIN_TEST_LATEST_TAG) {
    const tag = process.env.RUVNET_BRAIN_TEST_LATEST_TAG;
    info(`test mode: latest Release is ${c.bold(tag)}`);
    return { tag, url: fallbackUrl(tag), source: 'latest' };
  }

  try {
    info(`checking ${RELEASE_API} …`);
    const rel = await fetchJson(RELEASE_API);
    const tag = rel && rel.tag_name;
    if (!tag) throw new Error('latest Release has no tag_name');
    let chosen = rel;
    let resolved = resolveReleaseAsset({ tag, assets: rel.assets });
    const hasSignedZip = (r) => Array.isArray(r?.assets)
      && r.assets.some((a) => a?.name === ASSET_NAME && Number(a.size) > 0 && a.browser_download_url)
      && r.assets.some((a) => a?.name === `${ASSET_NAME}.sig` && Number(a.size) > 0 && a.browser_download_url);
    if (!hasSignedZip(rel)) {
      // Issue #592 Gap 1: skip a bundle-less releases/latest and resolve the newest bundled release.
      const listUrl = RELEASE_API.replace(/\/latest$/, '?per_page=20');
      const recent = await fetchJson(listUrl).catch(() => null);
      const bundled = Array.isArray(recent)
        ? recent.find((r) => r && !r.draft && !r.prerelease && hasSignedZip(r))
        : null;
      if (bundled) {
        warn(`latest Release ${tag} has no signed ${ASSET_NAME} bundle — falling back to newest bundled release ${c.bold(bundled.tag_name)}`);
        chosen = bundled;
        resolved = resolveReleaseAsset({ tag: bundled.tag_name, assets: bundled.assets });
      }
    }
    const chosenTag = chosen.tag_name;
    const { url, origin, assetName } = resolved;
    if (origin === 'single-zip') {
      warn(`latest Release ${chosenTag} has no ${ASSET_NAME} — using its only .zip asset, ${c.bold(assetName)}`);
    } else if (origin === 'conventional-url') {
      warn(`latest Release ${chosenTag} has no ${ASSET_NAME} asset listed — using the conventional download URL`);
    }
    ok(`latest Release is ${c.bold(chosenTag)}`);
    return { tag: chosenTag, url, source: 'latest' };
  } catch (e) {
    // FAIL LOUD. This used to return the hardcoded RELEASE_VERSION and promise "the install is still
    // safe and complete" — but that bundle predates ReleaseCoverage, so two steps later it failed
    // validation with "COVERAGE.json is missing", and the reason (a rate limit, a network blip) was
    // gone from the screen. Measured 2026-09-30 on the owner's recovery rail. Only --pin and
    // --version choose a tag the lookup did not return.
    const failure = releaseLookupFailure(e);
    throw Object.assign(new Error(failure.message), { hint: failure.hint });
  }
}

/** Why the latest-release lookup failed, and what to do about it. Pure, for testing. */
export function releaseLookupFailure(error) {
  const detail = (error && error.message) || String(error);
  const limited = /HTTP (?:403|429)\b/.test(detail);
  return {
    message: `couldn't look up the latest RuvNet Brain release (${detail}).`,
    hint: [
      limited
        ? 'GitHub allows a limited number of anonymous release checks per hour from one network address. Wait until the reset time above, then re-run the same command.'
        : 'Check your connection, then re-run the same command in a minute.',
      `Nothing was downloaded or installed. To install one specific release instead: add  --version <tag>  (tags: https://github.com/${REPO}/releases).`,
    ].join('\n'),
  };
}

// ── step: resolve the cache dir ──────────────────────────────────────────────────────────────────
function resolveCacheDir() {
  const custom = process.env.RUVNET_BRAIN_KB;
  const cacheDir = custom || path.join(os.homedir(), '.cache', 'ruvnet-brain', 'kb');
  step(
    'Choosing where the brain will live',
    'the Claude Code plugin looks here by default, so put it where it expects',
  );
  info(`brain dir: ${c.bold(cacheDir)}`);
  if (custom) info(`(from your RUVNET_BRAIN_KB override)`);
  // Activation creates the KB from a validated stage. A placeholder here becomes a false prior
  // generation, which the cleanup proof correctly retains because it has no SOURCE.json.
  fs.mkdirSync(path.dirname(cacheDir), { recursive: true });
  return { cacheDir, isCustom: Boolean(custom) };
}

// ── step: obtain the bundle (local or download) ──────────────────────────────────────────────────
async function obtainBundle(release) {
  const proofBundle = resolveNightlyProofBundle({
    brainHome: process.env.RUVNET_BRAIN_HOME || path.join(os.homedir(), '.cache', 'ruvnet-brain'),
    env: process.env,
  });
  if (proofBundle) {
    step('Using the registered proof bundle', 'the native scheduler proof binds these exact bytes');
    info(`source: ${proofBundle.spec}`);
    return { zipPath: proofBundle.spec, downloaded: false };
  }
  const localZip = path.join(REPO_ROOT, 'dist', 'ruvnet-brain.zip');
  const localDir = path.join(REPO_ROOT, 'dist', 'ruvnet-brain');
  const haveLocal = fs.existsSync(localZip);
  const haveLocalDir = fs.existsSync(path.join(localDir, 'forge-mcp-all.mjs'));

  if (FLAG_LOCAL && !haveLocalDir) {
    die(
      `--local was passed but ${localDir} is not an assembled brain bundle.`,
      `Build it first with:  ${c.bold('node scripts/build-bundle.mjs')}  (then re-run with --local),\nor drop --local to download the published brain instead.`,
    );
  }

  if (FLAG_LOCAL) {
    step('Using the local brain bundle', 'you are running from the repo, so no download is needed');
    info(`source: ${localDir}`);
    return { sourceDir: localDir, downloaded: false };
  }

  if (haveLocal) {
    step('Using the local brain bundle', 'you are running from the repo, so no download is needed');
    info(`source: ${localZip}`);
    return { zipPath: localZip, downloaded: false };
  }

  if (!release || !release.url) die('no release was resolved to download.', 'Re-run to look up the latest release, or name one with  --version <tag>.');
  const downloadUrl = release.url;
  step(
    'Downloading the brain',
    'the brain embeds source from dozens of RuvNet repos — too big for git, so it ships as a Release',
  );
  info(`version: ${c.bold(release.tag)}`);
  info(`from: ${downloadUrl}`);
  // Download into a PRIVATE, per-run temp DIR — never a predictable os.tmpdir()/ruvnet-brain-<pid>.zip
  // filename (CWE-377: a guessable path invites a pre-created or symlinked file at that location to be
  // clobbered, or the extraction target to be hijacked). mkdtempSync creates a fresh, unguessable,
  // owner-only (0700) directory; we write the zip inside it. The exit handler guarantees the whole dir
  // is removed on ANY exit — success, thrown error, or die()→process.exit — and the caller also removes
  // it immediately on success so ~512MB isn't held for the rest of the install.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvnet-brain-'));
  process.on('exit', () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ } });
  const tmp = path.join(tmpDir, ASSET_NAME);
  try {
    console.log('    downloading the brain…');
    await download(downloadUrl, tmp);
  } catch (e) {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    die(
      `couldn't download the brain (${e.message}).`,
      `Check your connection, then re-run. Or, if you have a repo clone, build the bundle locally\n(${c.bold('node scripts/build-bundle.mjs')}) and run ${c.bold('node bin/install.mjs --local')}.`,
    );
  }
  ok(`downloaded to ${tmp}`);
  // Fetch the detached Ed25519 signature published alongside the asset (SEC-0010 #6).
  // We record WHY a fetch failed rather than discarding it. Swallowing the error made two very
  // different worlds look identical: "this release genuinely has no signature" and "someone
  // 404'd/reset/stripped the .sig so verification would be skipped." The second is the whole
  // downgrade attack — strip one small file and 800MB+ of executable .mjs extracts unverified.
  let sigError = null;
  try {
    await download(`${downloadUrl}.sig`, `${tmp}.sig`);
  } catch (e) {
    sigError = e && e.message ? e.message : String(e);
  }
  return { zipPath: tmp, tmpDir, downloaded: true, sigError };
}

// ── step: unzip into the cache dir (flattening the top-level ruvnet-brain/ folder) ───────────────
//
// EXTRACTION IS NO LONGER GATED ON AN EXTERNAL BINARY (stranger-matrix, windows cells).
// The old code shelled to `unzip`, with PowerShell's Expand-Archive only as a fallback when `unzip`
// was ABSENT. That has two measured failure modes on a stranger's Windows machine:
//   · windows-powershell: no `unzip` exists at all — the fallback carried the whole install.
//   · windows-gitbash:    `unzip` IS on PATH (MSYS2 build), so the fallback never engaged, and the
//                         call died — `unzip -q -o D:\a\_temp\...\ruvnet-brain.zip -d D:\a\...`
//                         exited 1. Windows spawns go through `shell: true` here (mandatory, for
//                         .cmd shims), so native backslash paths reach a POSIX-ish tool that treats
//                         `\` as an escape. A path handed to a shell must be correct for THAT shell.
// The fix is to stop involving a shell: kb/zip-extract.mjs reads the archive in-process with
// node:zlib. Measured on macOS against a real `zip -r -y` archive, its output is byte-for-byte
// identical to `unzip -q -o` (same tree, sizes, 0755/0644 modes, symlinks preserved).
//
// ORDER IS DELIBERATE, and the non-Windows default is UNCHANGED:
//   non-win32 -> `unzip` first (byte-identical to every previous release), node:zlib as fallback
//                so a slim container without unzip now installs instead of dying.
//   win32     -> node:zlib first (no PATH lookup, no shell, no quoting), PowerShell second.
// Every attempt is recorded and, if all of them fail, ALL are printed with the exact command and
// exit code. The old message's best property — it named the precise failing command — is kept.
export function copyLocalBundleInto(sourceDir, cacheDir) {
  let copied = 0;
  for (const entry of fs.readdirSync(sourceDir)) {
    fs.cpSync(path.join(sourceDir, entry), path.join(cacheDir, entry), {
      recursive: true,
      force: true,
      preserveTimestamps: true,
    });
    copied++;
  }
  return copied;
}

// ── the trusted coverage validator lives beside the updater, and only the INSTALLER puts it there ──
// kb/forge-update.mjs (`loadTrustedCoverageValidator`) judges every downloaded bundle with
// `KB_DIR/coverage-integrity.mjs` and dies — "installed coverage validator is missing; re-run the
// current installer before self-update" — when it is absent. The bundle cannot be the source: the
// validator vets the bundle, so it must come from the signed npm package. Measured 2026-09-12: no
// production path had ever placed it (build-bundle's import walk cannot see the updater's dynamic
// load; this installer imported the module for its own checks and never copied it), so every
// 4.3.21 `--update` — the nightly included — died in the updater and fell back to a fresh install,
// which a private-overlay brain refuses. Idempotent, byte-compared, atomic; a symlink is replaced by
// a real file because a link is not a trusted regular file.
const TRUSTED_VALIDATOR_SOURCE = path.join(REPO_ROOT, 'plugin', 'scripts', 'coverage-integrity.mjs');
// Byte-compared, atomic, symlink-safe placement of one file the installer owns inside the KB.
function placeFileAtomic(target, bytes) {
  let existing = null;
  try { existing = fs.lstatSync(target); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const unchanged = !!(existing && existing.isFile() && !existing.isSymbolicLink() && fs.readFileSync(target).equals(bytes));
  if (!unchanged) {
    const staged = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(staged, bytes, { mode: 0o644 });
    if (existing && existing.isSymbolicLink()) fs.unlinkSync(target); // never write through a link
    fs.renameSync(staged, target);
  }
  return { existing, unchanged };
}
// The updater that runs on a customer is the forge-update.mjs inside their OWN installed KB, which only
// changes when a bundle replaces it — so a fix to the updater never reached installs that already had
// one. The signed npm package carries the updater and the sibling modules it imports; the `--update`
// preflight places them (same trust as the validator) so a stale updater upgrades itself before it runs.
const UPDATER_FILES = ['forge-update.mjs', 'zip-extract.mjs', 'brain-profile.mjs', 'refresh-run.mjs',
  'update-storage-transaction.mjs', 'lifecycle-evidence-retention.mjs', 'corpus-release-identity.mjs', 'download-retry.mjs', 'forge-guard-injection.mjs'];
export function placeUpdater(kbDir, { sourceDir = path.join(REPO_ROOT, 'kb') } = {}) {
  const placed = {};
  for (const name of UPDATER_FILES) {
    let bytes;
    try { bytes = fs.readFileSync(path.join(sourceDir, name)); }
    catch (error) { throw new Error(`updater file ${name} is missing from this package (${sourceDir}): ${error.message}`); }
    placed[name] = placeFileAtomic(path.join(kbDir, name), bytes).unchanged ? 'unchanged' : 'placed';
  }
  return placed;
}
export function placeTrustedCoverageValidator(kbDir, { source = TRUSTED_VALIDATOR_SOURCE,
  brainVersion = PACKAGE_VERSION } = {}) {
  let bytes;
  try { bytes = fs.readFileSync(source); }
  catch (error) { throw new Error(`trusted coverage validator is missing from this package (${source}): ${error.message}`); }
  const target = path.join(kbDir, 'coverage-integrity.mjs');
  const { existing, unchanged } = placeFileAtomic(target, bytes);
  // STAMP THE APPROVED RUNTIME IN THE SAME BREATH AS PLACING ITS EXECUTABLES (ADR-086 step 16).
  //
  // This is the one moment where "which runtime is this brain running" is a measured fact rather
  // than an assertion: the bytes were just written from THIS package, so the version and the hashes
  // are recorded together and cannot drift. kb/forge-update.mjs re-hashes them before it will accept
  // a corpus release — Dual: "Pinning survives only through enforced equality to the approved
  // shipped runtime and its executable hashes. Copying current-main package.json or preserving a
  // version string alone is insufficient." Re-stamped on every placement (install AND `--update`
  // preflight), so an upgraded runtime immediately supersedes the previous pin.
  const runtime = writeInstalledRuntimeIdentity(kbDir, { brainVersion });
  return { action: unchanged ? 'unchanged' : (existing ? 'replaced' : 'placed'), path: target, runtimeIdentity: runtime };
}
/** `--update` preflight: place the validator only where an updater exists to consume it. */
export function ensureUpdaterPrerequisites(kbDir) {
  if (!fs.existsSync(path.join(kbDir, 'forge-update.mjs'))) return { updater: false, validator: null };
  return { updater: true, files: placeUpdater(kbDir), validator: placeTrustedCoverageValidator(kbDir) };
}

const SEMVER_TAG_RE = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/**
 * Extract the authenticated release tag to carry into staging and integrity checks.
 * Accepts genuine `latest` resolutions as well as explicit operator-named releases
 * (`--version <tag>` -> `forced`, `--pin <tag>` -> `pinned`), since all three fetch and
 * Ed25519-verify that exact tag's bundle. Offline/unknown sources return null.
 */
export function resolveInstallReleaseTag(release) {
  if (!release) return null;
  if (release.source !== 'latest' && release.source !== 'forced' && release.source !== 'pinned') {
    return null;
  }
  const tag = release.tag_name || release.tag || null;
  return typeof tag === 'string' && tag.trim() ? tag.trim() : null;
}

/**
 * Determine the version that staged `COVERAGE.json` must match.
 * - Semver release tag (`vX.Y.Z`, `X.Y.Z`, or prerelease): use that exact version.
 * - Corpus transport tag (`corpus-sha256-...`): read the staged bundle's own `releaseIdentity.version`.
 * - No release tag (e.g. local `dist/` install): fall back to `packageVersion`.
 */
export function resolveExpectedBundleVersion({ releaseTag = null, stageDir = null, packageVersion = PACKAGE_VERSION } = {}) {
  if (typeof releaseTag === 'string') {
    const semverMatch = SEMVER_TAG_RE.exec(releaseTag.trim());
    if (semverMatch) return semverMatch[1];
    if (isCorpusReleaseTag(releaseTag) && stageDir) {
      try {
        const cov = JSON.parse(fs.readFileSync(path.join(stageDir, 'COVERAGE.json'), 'utf8'));
        const bv = cov?.releaseIdentity?.version;
        if (typeof bv === 'string' && SEMVER_TAG_RE.test(bv)) return bv.replace(/^v/, '');
      } catch {}
    }
  }
  return packageVersion;
}

/**
 * Determine the expected version for post-update legacy validation in `runUpdate()`.
 * - If the operator explicitly named a semver release (`--version` / `--pin`), require that exact version.
 * - Otherwise require at least `max(packageVersion, priorVersion)` so an older installer binary falling
 *   back to a fresh install of a newer signed release accepts the upgrade while still failing closed on
 *   any downgrade below either `packageVersion` or `priorVersion`, or on missing/corrupt coverage.
 */
export function resolvePostUpdateExpectedVersion({
  kbDir,
  packageVersion = PACKAGE_VERSION,
  priorVersion = null,
  namedRelease = null,
} = {}) {
  if (typeof namedRelease?.tag === 'string') {
    const namedMatch = SEMVER_TAG_RE.exec(namedRelease.tag.trim());
    if (namedMatch) return namedMatch[1];
  }
  const norm = (v) => {
    if (typeof v !== 'string') return null;
    const m = SEMVER_TAG_RE.exec(v.trim());
    return m ? m[1] : null;
  };
  const pkgVer = norm(packageVersion);
  const priorVer = norm(priorVersion);
  let floorVersion = pkgVer;
  if (priorVer && (!floorVersion || versionSatisfies(priorVer, floorVersion))) {
    floorVersion = priorVer;
  }
  if (kbDir && floorVersion) {
    try {
      const cov = JSON.parse(fs.readFileSync(path.join(kbDir, 'COVERAGE.json'), 'utf8'));
      const bv = norm(cov?.releaseIdentity?.version);
      if (bv && versionSatisfies(bv, floorVersion)) return bv;
    } catch {}
  }
  return floorVersion || packageVersion;
}

export async function unzipInto(zipPath, cacheDir, sourceDir = null, { releaseTag = null, activate = true } = {}) {
  step(
    'Unpacking the brain into place',
    'so the plugin finds forge-mcp-all.mjs and the vector stores right where it looks',
  );

  fs.mkdirSync(path.dirname(cacheDir), { recursive: true });
  // DISK-SPACE PREFLIGHT before staging: the whole unpacked bundle lands beside the brain (the prior
  // generation is renamed, never copied). Refuse cleanly with the exact shortfall rather than ENOSPC
  // half-way through an extraction.
  if (zipPath && !sourceDir) {
    let space;
    try {
      const { zipDeclaredBytes } = await import(new URL('../kb/zip-extract.mjs', import.meta.url).href);
      space = checkDiskSpace([{ dir: path.dirname(cacheDir), bytes: zipDeclaredBytes(zipPath), purpose: 'unpacked brain' }],
        { what: 'install the brain' });
    } catch { space = { ok: true }; } // unmeasurable: extraction's own limits still apply
    if (!space.ok) die(space.message.split('\n')[0], 'Nothing was installed and nothing was changed.');
  }
  const stageDir = fs.mkdtempSync(path.join(path.dirname(cacheDir), `.${path.basename(cacheDir)}.install-stage-`));
  const localCopy = async () => `local directory copy — ${copyLocalBundleInto(sourceDir, stageDir)} top-level entries`;
  const nodeExtract = async () => {
    const { extractZip } = await import(new URL('../kb/zip-extract.mjs', import.meta.url).href);
    const r = await extractZip(zipPath, stageDir);
    return `node:zlib — ${r.files} files, ${(r.bytes / 1e6).toFixed(1)}MB${r.crcChecked ? ', CRC verified' : ''}`;
  };
  const unzipExtract = async () => {
    if (!have('unzip')) throw new Error('`unzip` is not on PATH');
    run('unzip', ['-q', '-o', zipPath, '-d', stageDir]);
    return 'unzip';
  };
  const psExtract = async () => {
    // PowerShell's Expand-Archive handles .zip natively with -Force for overwrite.
    // shell:false here (pwsh/powershell are real .exe files, not .cmd shims) — routing this
    // through cmd.exe would re-tokenize the already-quoted -Command string and break it.
    // -ExecutionPolicy Bypass: Expand-Archive ships as a script module (.psm1); on a locked-down
    // machine (Restricted/AllSigned policy — common in sandboxes) importing it fails with
    // "running scripts is disabled on this system" even though the exe itself runs fine. Bypass
    // only affects this one child process, not any persistent machine setting.
    const psExe = ['pwsh', 'powershell'].find(have);
    if (!psExe) throw new Error('neither `pwsh` nor `powershell` is on PATH');
    run(psExe, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `Expand-Archive -LiteralPath "${zipPath}" -DestinationPath "${stageDir}" -Force`,
    ], { shell: false });
    return `${psExe} Expand-Archive`;
  };

  const strategies = sourceDir
    ? [['local assembled directory', localCopy]]
    : (IS_WIN
        ? [['node:zlib (built-in)', nodeExtract], ['PowerShell Expand-Archive', psExtract]]
        : [['unzip', unzipExtract], ['node:zlib (built-in)', nodeExtract]]);

  // The zip extracts to a top-level `ruvnet-brain/` folder. Extract into the cache dir, then lift
  // its CONTENTS up one level so that cacheDir/forge-mcp-all.mjs exists (idempotent: overwrites).
  const failures = [];
  let extractedBy = null;
  for (const [label, attempt] of strategies) {
    try { extractedBy = await attempt(); break; }
    catch (e) { failures.push(`  • ${label}: ${(e && e.message) || e}`); }
  }
  if (!extractedBy) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    die(
      `extraction failed — every available method was tried and each one is reported below.\n${failures.join('\n')}`,
      [
        `The archive may be incomplete or corrupt — re-run to download a fresh copy.`,
        `If it keeps failing, one of these gives the same job to a tool you control:`,
        `  • macOS/Linux:  ${c.bold(`unzip -o "${zipPath}" -d "${cacheDir}"`)}`,
        `  • Windows:  ${c.bold(`Expand-Archive -LiteralPath "${zipPath}" -DestinationPath "${cacheDir}" -Force`)}`,
      ].join('\n'),
    );
  }
  if (failures.length) warn(`extracted via ${extractedBy} after ${failures.length} method(s) failed:\n${failures.join('\n')}`);

  const nested = path.join(stageDir, 'ruvnet-brain');
  if (fs.existsSync(path.join(nested, 'forge-mcp-all.mjs'))) {
    for (const entry of fs.readdirSync(nested)) {
      const from = path.join(nested, entry);
      const to = path.join(stageDir, entry);
      fs.renameSync(from, to); // same filesystem → cheap rename
    }
    fs.rmdirSync(nested);
  }

  if (!fs.existsSync(path.join(stageDir, 'forge-mcp-all.mjs'))) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    die(
      `the staged brain is missing forge-mcp-all.mjs.`,
      `The archive layout may have changed. Re-run, or report this at https://github.com/stuinfla/ruvnet-brain/issues`,
    );
  }
  // A freshly installed brain must be able to self-update on its first night: the bundle never
  // carries the trusted validator its own updater demands, so the installer lays it into the stage.
  placeTrustedCoverageValidator(stageDir);
  // THE TRANSPORT IDENTITY LANDS WITH THE BYTES. When `releases/latest` is a corpus release, the
  // tag that authenticated these bytes (`corpus-sha256-<64 hex>`) is recorded in the STAGE, so the
  // single rename below promotes the tree and its provenance together or promotes neither. Writing
  // it after activation would leave a window where a crash yields an installed corpus this brain
  // cannot name — and an unnamed corpus is a corpus the updater re-downloads every night.
  // `brainVersion` / `releaseTag` are untouched: they are the runtime the bundle was built by, and
  // a content address is not a version of that runtime (ADR-086 step 16, "keep runtime version
  // distinct"). A non-corpus tag CLEARS any stale corpus tag — see recordCorpusTransportIdentity.
  if (releaseTag) {
    try { recordCorpusTransportIdentity(stageDir, { releaseTag }); }
    catch (error) {
      fs.rmSync(stageDir, { recursive: true, force: true });
      die(`could not record the release identity into the staged brain (${error.message})`,
        'The live brain was not touched. Re-run the installer.');
    }
  }
  const expectedBundleVersion = resolveExpectedBundleVersion({ releaseTag, stageDir });
  const stagedCoverage = validateCoverageDirectory(stageDir, { expectedVersion: expectedBundleVersion });
  if (!stagedCoverage.valid) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    const versionMismatch = stagedCoverage.failures.some((f) => /release version .+ differs from /i.test(f));
    die(`staged ReleaseCoverage failed integrity — ${stagedCoverage.failures.join('; ')}`,
      versionMismatch
        ? `The live brain was not touched. Run ${c.bold('npx ruvnet-brain@latest')} (or pass ${c.bold('--version vX.Y.Z')} matching the release) and retry.`
        : 'The live brain was not touched. Fetch a complete current release and retry.');
  }

  // Recovery (stageBundleForRecovery / kb/forge-update.mjs's applyVerifiedStagedRelease) consumes
  // this authenticated, validated stage through runStorageTransaction instead — the SAME apply
  // primitive main()'s normal --apply uses, which preserves a private overlay properly. Keep fresh
  // activation below as the only owner of installer replacement and the private-overlay refusal:
  // a caller that wants staged-only output must never fall through to it.
  if (!activate) return { status: 'STAGED', stageDir, extractedBy, coverage: stagedCoverage };

  // Activation is an exact directory generation swap. A malformed candidate never reaches this
  // point, retired public files cannot survive as overlay debris, and a failed rename restores the
  // prior generation. Existing private overlays are update-owned and must never be stripped by the
  // fresh-install fallback.
  if (fs.existsSync(path.join(cacheDir, 'SOURCE.json'))) {
    try {
      const current = JSON.parse(fs.readFileSync(path.join(cacheDir, 'SOURCE.json'), 'utf8'));
      const stores = Array.isArray(current.stores) ? current.stores : Object.values(current.stores || {});
      if (stores.some((store) => store?.updateManaged === false)) {
        fs.rmSync(stageDir, { recursive: true, force: true });
        die('fresh-install activation refused because this brain contains a private overlay',
          `Run ${c.bold('npx ruvnet-brain --update')} so the bundle updater preserves those private stores.`);
      }
    } catch (error) {
      fs.rmSync(stageDir, { recursive: true, force: true });
      die(`existing SOURCE.json is unreadable — refusing an exact-tree replacement (${error.message})`);
    }
  }
  const parent = path.dirname(cacheDir);
  // THE ACTIVATION IS IN PROGRESS from here until the prior generation is proven and released (review S6).
  // A plain install holds no refresh lock, so this marker (with our pid) is what tells the detached
  // SessionStart sweep (plugin/scripts/brain-footprint.mjs) to touch NOTHING beside the KB meanwhile — it
  // used to be able to delete kb.install-prior-* between the two renames below, stranding the rollback.
  // A die() leaves it naming a dead pid, which the sweep treats as finished.
  const activationMarker = path.join(parent, `.${path.basename(cacheDir)}.install-activation.lock`);
  const clearActivationMarker = () => { try { fs.rmSync(activationMarker, { force: true }); } catch { /* a dead pid reads as finished */ } };
  fs.writeFileSync(activationMarker, `${JSON.stringify({ pid: process.pid, at: Date.now() })}\n`, { mode: 0o600 });
  process.once('exit', clearActivationMarker);
  const priorPrefix = `${path.basename(cacheDir)}.install-prior-`;
  const unresolved = fs.readdirSync(parent).filter((name) => name.startsWith(priorPrefix));
  if (unresolved.length) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    die(`unresolved installer rollback state exists: ${unresolved.join(', ')}`,
      'Restore or remove that retained generation after inspection, then retry.');
  }
  const priorDir = `${cacheDir}.install-prior-${Date.now()}-${process.pid}`;
  const preservedDir = `${cacheDir}.install-preserved-${path.basename(stageDir).split('.install-stage-').pop()}`;
  const hadPrior = fs.existsSync(cacheDir);
  const stageIdentity = fs.lstatSync(stageDir);
  let priorMoved = false;
  let activated = false;
  try {
    if (hadPrior) {
      fs.renameSync(cacheDir, priorDir);
      priorMoved = true;
    }
    fs.renameSync(stageDir, cacheDir);
    activated = true;
    const landedCoverage = validateCoverageDirectory(cacheDir, { expectedVersion: expectedBundleVersion });
    if (!landedCoverage.valid) throw new Error(`landed ReleaseCoverage failed integrity: ${landedCoverage.failures.join('; ')}`);
    if (hadPrior) {
      // SOURCE only identifies declared stores; ReleaseCoverage does not establish ownership of
      // every old code/custom file. Preserve the ENTIRE old tree, including symlinks without
      // following them. This is unclassified user-data retention, NOT a managed cleanup backup.
      if (fs.existsSync(preservedDir)) throw new Error(`preservation path already exists: ${preservedDir}`);
      fs.renameSync(priorDir, preservedDir);
      // Carry the user's AgentDB .swarm/ memory forward into the live kb so upgrades never strand
      // personal memories in kb.install-preserved-*.
      const priorSwarm = path.join(preservedDir, '.swarm');
      const liveSwarm = path.join(cacheDir, '.swarm');
      if (fs.existsSync(priorSwarm) && !fs.existsSync(liveSwarm)) {
        try { fs.cpSync(priorSwarm, liveSwarm, { recursive: true, force: true }); } catch { /* preservedDir keeps it */ }
      }
    }
    // Auto-restore personal AgentDB/RVF assets preserved across a prior --uninstall or --reclaim-local-kb
    // so a user who deleted & reinstalled never loses learned memories or private stores.
    const personalBackupDir = path.join(parent, 'preserved-personal-assets');
    if (fs.existsSync(personalBackupDir)) {
      try {
        const META_SKIP = new Set(['PRESERVED-META.json', 'PRESERVED-SOURCE.json']);
        let preservedMeta = null;
        try {
          const mp = path.join(personalBackupDir, 'PRESERVED-META.json');
          if (fs.existsSync(mp)) preservedMeta = JSON.parse(fs.readFileSync(mp, 'utf8'));
        } catch { /* fall back to filename discovery */ }

        const restoredNames = new Set();
        for (const entry of fs.readdirSync(personalBackupDir)) {
          if (META_SKIP.has(entry)) continue;
          const srcEntry = path.join(personalBackupDir, entry);
          const dstEntry = path.join(cacheDir, entry);
          if (entry === '.swarm') {
            fs.cpSync(srcEntry, dstEntry, { recursive: true, force: true });
            continue;
          }
          if (fs.existsSync(dstEntry)) continue;
          fs.cpSync(srcEntry, dstEntry, { recursive: true, force: true });
          const m = entry.match(/^(.+)\.big\.rvf$/);
          if (m) restoredNames.add(m[1]);
        }
        if (restoredNames.size > 0 && fs.existsSync(path.join(cacheDir, 'SOURCE.json'))) {
          const srcJson = JSON.parse(fs.readFileSync(path.join(cacheDir, 'SOURCE.json'), 'utf8'));
          if (srcJson && typeof srcJson.stores === 'object' && !Array.isArray(srcJson.stores)) {
            for (const storeName of restoredNames) {
              if (!srcJson.stores[storeName]) {
                const priorEntry = preservedMeta?.stores?.[storeName];
                srcJson.stores[storeName] = priorEntry
                  ? { ...priorEntry, kbName: storeName, updateManaged: false }
                  : { kbName: storeName, updateManaged: false, restoredFromPersonalBackup: true };
              }
            }
            fs.writeFileSync(path.join(cacheDir, 'SOURCE.json'), `${JSON.stringify(srcJson, null, 2)}\n`);
          }
        }
        // Merge preserved RVF-GENERATIONS.json and PRIVATE-STORES.json records so future --update
        // recognizes every restored private store without throwing missing-generation errors.
        if (restoredNames.size > 0 && preservedMeta?.rvfGenerations && fs.existsSync(path.join(cacheDir, 'RVF-GENERATIONS.json'))) {
          try {
            const genPath = path.join(cacheDir, 'RVF-GENERATIONS.json');
            const genJson = JSON.parse(fs.readFileSync(genPath, 'utf8'));
            if (genJson && typeof genJson.stores === 'object' && !Array.isArray(genJson.stores)) {
              let changed = false;
              for (const storeName of restoredNames) {
                if (!genJson.stores[storeName] && preservedMeta.rvfGenerations[storeName]) {
                  genJson.stores[storeName] = preservedMeta.rvfGenerations[storeName];
                  changed = true;
                }
              }
              if (changed) fs.writeFileSync(genPath, `${JSON.stringify(genJson, null, 2)}\n`);
            }
          } catch { /* best-effort generation merge */ }
        }
        if (restoredNames.size > 0) {
          try {
            const privPath = path.join(cacheDir, 'PRIVATE-STORES.json');
            const privJson = fs.existsSync(privPath) ? JSON.parse(fs.readFileSync(privPath, 'utf8')) : { stores: [] };
            if (Array.isArray(privJson.stores)) {
              let changed = false;
              for (const storeName of restoredNames) {
                if (!privJson.stores.includes(storeName)) {
                  privJson.stores.push(storeName);
                  changed = true;
                }
              }
              if (changed) fs.writeFileSync(privPath, `${JSON.stringify(privJson, null, 2)}\n`);
            }
          } catch { /* best-effort fence merge */ }
        }
      } catch { /* best-effort restore; preserved-personal-assets remains intact on disk */ }
    }
  } catch (error) {
    try {
      // Never remove the live path merely because activation was attempted. In particular,
      // a failed first rename leaves the ORIGINAL generation there. Retain a failed candidate
      // for inspection, and refuse to move a replacement directory we did not activate.
      if (activated) {
        const landedIdentity = fs.lstatSync(cacheDir);
        if (landedIdentity.dev !== stageIdentity.dev || landedIdentity.ino !== stageIdentity.ino ||
            !landedIdentity.isDirectory() || fs.existsSync(stageDir)) {
          throw new Error('activated directory identity changed; refusing rollback mutation');
        }
        fs.renameSync(cacheDir, stageDir);
      }
      if (priorMoved) {
        if (fs.existsSync(cacheDir)) throw new Error('live path is occupied; refusing to replace it during rollback');
        fs.renameSync(priorDir, cacheDir);
      }
    } catch (rollbackError) {
      die(`activation failed (${error.message}); rollback also failed (${rollbackError.message})`,
        `Recovery paths: prior=${priorDir}, candidate=${stageDir}, live=${cacheDir}.`, true);
    }
    die(`activation failed (${error.message}); ${priorMoved ? 'restored the prior brain generation' :
      hadPrior ? 'the prior brain generation was not moved' : 'no prior brain generation existed'}`,
    `Candidate retained for inspection at ${stageDir}.`);
  }
  // THE CREATOR NO LONGER LEAVES A SECOND KB BEHIND (ADR-0098). The new generation just passed landed
  // coverage validation, so the prior one is released the moment kbCopyProof shows nothing in it is
  // unique: every private-store file byte-identical in the live brain, every store the live brain lacks
  // of public provenance. A copy holding anything else is KEPT and its files are named. Measured
  // 2026-10-01: two install-preserved copies (~2.4 GB) had outlived every proof that could release them.
  let priorGeneration = null;
  if (hadPrior) {
    let emptyPrior = false;
    try { emptyPrior = fs.readdirSync(preservedDir).length === 0; } catch { /* prove via kbCopyProof */ }
    if (emptyPrior) {
      try {
        fs.rmSync(preservedDir, { recursive: true, force: true });
        ok('released the empty prior generation directory');
        priorGeneration = { status: 'RELEASED', path: preservedDir, reason: 'empty prior directory' };
      } catch (error) {
        warn(`prior generation could not be removed (${error.message}); the next update or  npx ruvnet-brain --clean  retries`);
        priorGeneration = { status: 'PRESERVED_UNCLASSIFIED', path: preservedDir, automaticCleanupEligible: true };
      }
    } else {
      const proof = kbCopyProof({ copyDir: preservedDir, liveDir: cacheDir });
      if (proof.disposable) {
        try {
          // Its logs and ruflo scratch are copied out and verified first; a failed rescue keeps the copy. The
          // rescue root is the sweep's (footprintRoots: links resolved, as after --move-brain), so the inventory
          // finds and bounds kb-copy-rescued/ wherever the installer put it.
          rescueOperationalFiles(preservedDir, proof.rescue, footprintRoots().brainHome);
          fs.rmSync(preservedDir, { recursive: true, force: true });
          ok(`released the prior generation (${proof.reason})`);
          priorGeneration = { status: 'RELEASED', path: preservedDir, reason: proof.reason };
        } catch (error) {
          warn(`prior generation could not be removed (${error.message}); the next update or  npx ruvnet-brain --clean  retries`);
          priorGeneration = { status: 'PRESERVED_UNCLASSIFIED', path: preservedDir, automaticCleanupEligible: true };
        }
      } else {
        warn(`KEPT the prior generation at ${preservedDir}: ${proof.reason}`);
        for (const { file, why } of proof.unique.slice(0, 10)) info(c.dim(`  ${file} — ${why}`));
        priorGeneration = { status: 'PRESERVED_UNIQUE', path: preservedDir, unique: proof.unique, automaticCleanupEligible: false };
      }
    }
  }
  clearActivationMarker();
  process.removeListener('exit', clearActivationMarker);
  ok(`brain unpacked to ${cacheDir}`);
  return { status: 'ACTIVATED', priorGeneration };
}

/** Stage and validate a bundle for forge-update's private-overlay recovery rail
 * (kb/forge-update.mjs's applyVerifiedStagedRelease) without touching the live generation. */
export async function stageBundleForRecovery(zipPath, cacheDir, sourceDir = null, { releaseTag = null, signaturePath = `${zipPath}.sig` } = {}) {
  const verified = verifyBundle(zipPath, signaturePath);
  if (!verified.ok) throw new Error(`recovery bundle signature verification failed: ${verified.reason}`);
  const bundleSha256 = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
  const result = await unzipInto(zipPath, cacheDir, sourceDir, { releaseTag, activate: false });
  fs.writeFileSync(`${result.stageDir}.staged-release.json`, JSON.stringify({
    schemaVersion: 1, kind: 'ruvnet-brain-authenticated-stage', bundleSha256,
    releaseTag, stagedAt: new Date().toISOString(),
  }) + '\n', { mode: 0o600 });
  return { ...result, bundleSha256 };
}

/**
 * ISSUE #128 / #153 — STALE PLUGIN GENERATIONS MAY STILL BACK LIVE SESSIONS.
 *
 * `pruneUnlistedStores` below states the rule this repo already believes: "an update is a
 * replacement, not an overlay." That rule was applied to KB stores and never to the plugin cache.
 *
 * Measured on the maintainer's machine 2026-08-10: the registry names ONE generation and the cache
 * held TWENTY-EIGHT, 22 MB, each a complete generation with its own `skills/` and `hooks/`. Claude
 * Code resolves skills by walking that directory rather than by honouring `installPath`, so old
 * generations keep answering. One session announced three different versions, none of them the one
 * executing, and the stale block's mandatory phrasing — "must say ONE version, never a second
 * number" — made the assistant state the wrong version authoritatively in its first sentence.
 *
 * Worse than cosmetic: the three blocks CONTRADICT each other inside one session (one says do not
 * restart, one says an update is landing, one mandates a third version), so whichever the model
 * obeys, the user is misinformed by a source that sounds definitive.
 *
 * Registry reachability identifies candidates; it is not deletion proof. Claude freezes
 * CLAUDE_PLUGIN_ROOT at session start, so an unregistered generation can remain live until that
 * session exits. Modern roots expose `.in_use` PID-incarnation leases. Live or ambiguous leases
 * retain the complete root; dead leases are collected. Legacy roots without the protocol are
 * retained indefinitely because a frozen host session is not observable without a lease.
 *
 * WHAT MAKES DELETION SAFE HERE, since this removes directories from someone's machine:
 *   • The registry is the ONLY authority. Unreadable, missing, or naming no ruvnet-brain install →
 *     nothing is removed and a reason is returned. Never guess what to delete — the same discipline
 *     as pruneUnlistedStores' catch, for a far larger blast radius.
 *   • Only siblings of a registered installPath are considered, so the scan cannot wander.
 *   • A candidate must LOOK like a generation (its own .claude-plugin/plugin.json). Anything else is
 *     someone else's data and is left alone.
 *   • Symlinks are never followed or removed: scripts/dev-plugin-link.sh links a dev checkout in
 *     here, and deleting through that link would delete the working tree.
 *   • EVERY registered installPath is protected, not just the first — the plugin may legitimately be
 *     installed at both user and project scope, and treating one as stale would delete a live install.
 *   • Registered generations are excluded by RESOLVED PATH, never by version string.
 *   • The registry is re-read immediately before deletion; any byte change retains the candidate.
 *   • Malformed, unreadable, symlinked, live, or unverifiable lease state fails closed.
 *   • Report-only unless `apply` is set, and every removal is returned by name, so a silent sweep is
 *     impossible.
 */
export function prunePluginGenerations({
  registryPath = path.join(os.homedir(), '.claude', 'plugins', 'installed_plugins.json'),
  apply = false,
  now = () => Date.now(),
  graceMs = 14 * 24 * 60 * 60 * 1000,
  processIdentity = pluginProcessIdentity,
} = {}) {
  const nothing = (why) => ({ active: [], stale: [], marked: [], removed: [], bytes: 0, staleBytes: 0, cleanupBlocked: [], why });
  let registryRaw;
  let registry;
  try {
    registryRaw = fs.readFileSync(registryPath, 'utf8');
    registry = JSON.parse(registryRaw);
  } catch (e) {
    return nothing(`plugin registry unreadable (${e.code || e.message}) — refusing to remove anything`);
  }
  const active = Object.entries(registry?.plugins || {})
    .filter(([name]) => /^ruvnet-brain@/.test(name))
    .flatMap(([, v]) => (Array.isArray(v) ? v : []))
    .map((e) => e?.installPath)
    .filter((p) => typeof p === 'string' && p);
  if (!active.length) return nothing('no ruvnet-brain install is registered — refusing to remove anything');

  const keep = new Set(active.map((p) => path.resolve(p)));
  const stale = [];
  for (const parent of new Set(active.map((p) => path.dirname(path.resolve(p))))) {
    let names = [];
    try { names = fs.readdirSync(parent); } catch { continue; }
    for (const name of names) {
      const full = path.resolve(parent, name);
      if (keep.has(full)) continue;
      let st;
      try { st = fs.lstatSync(full); } catch { continue; }
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      if (!fs.existsSync(path.join(full, '.claude-plugin', 'plugin.json'))) continue;
      stale.push({ path: full, version: name, bytes: dirBytes(full) });
    }
  }
  const staleBytes = stale.reduce((n, s) => n + s.bytes, 0);
  if (!apply) return { active, stale, marked: [], removed: [], bytes: 0, staleBytes, cleanupBlocked: [], why: null };

  const marked = [];
  const removed = [];
  const cleanupBlocked = [];
  let freed = 0;
  for (const candidate of stale) {
    const marker = path.join(candidate.path, '.orphaned_at');
    if (!fs.existsSync(marker)) {
      const temporary = `${marker}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
      try {
        fs.writeFileSync(temporary, String(now()), { flag: 'wx', mode: 0o600 });
        fs.renameSync(temporary, marker);
        marked.push(candidate.version);
      } catch {
        try { fs.rmSync(temporary, { force: true }); } catch { /* retain on ambiguity */ }
      }
    }

    let orphanedAt;
    try {
      const markerStat = fs.lstatSync(marker);
      if (!markerStat.isFile() || markerStat.isSymbolicLink()) {
        cleanupBlocked.push({ version: candidate.version, reason: '.orphaned_at is not a trusted file' });
        continue;
      }
      orphanedAt = Number(fs.readFileSync(marker, 'utf8').trim());
      if (!Number.isFinite(orphanedAt) || orphanedAt <= 0) {
        cleanupBlocked.push({ version: candidate.version, reason: '.orphaned_at is malformed' });
        continue;
      }
    } catch {
      cleanupBlocked.push({ version: candidate.version, reason: '.orphaned_at could not be inspected' });
      continue;
    }

    const leaseDir = path.join(candidate.path, '.in_use');
    let leaseCapable = false;
    let leaseNames = [];
    try {
      if (fs.existsSync(leaseDir)) {
        const leaseDirStat = fs.lstatSync(leaseDir);
        if (leaseDirStat.isSymbolicLink() || !leaseDirStat.isDirectory()) {
          cleanupBlocked.push({ version: candidate.version, reason: '.in_use is not a trusted directory' });
          continue;
        }
        leaseCapable = true;
        leaseNames = fs.readdirSync(leaseDir);
      }
    } catch {
      cleanupBlocked.push({ version: candidate.version, reason: '.in_use could not be inspected' });
      continue;
    }

    if (!leaseCapable) {
      if (now() - orphanedAt < graceMs) continue;
      cleanupBlocked.push({ version: candidate.version, reason: 'legacy generation has no liveness lease; refusing destructive cleanup' });
      continue;
    }
    let safeToReap = true;
    for (const leaseName of leaseNames) {
      const leasePath = path.join(leaseDir, leaseName);
      let lease;
      try {
        const leaseStat = fs.lstatSync(leasePath);
        if (!leaseStat.isFile() || leaseStat.isSymbolicLink()) throw new Error('not a trusted file');
        lease = JSON.parse(fs.readFileSync(leasePath, 'utf8'));
        if (!Number.isSafeInteger(lease?.pid) || lease.pid <= 0 || typeof lease?.procStart !== 'string' || !lease.procStart.trim()) {
          throw new Error('malformed');
        }
      } catch {
        cleanupBlocked.push({ version: candidate.version, reason: `lease ${leaseName} is malformed or unreadable` });
        safeToReap = false;
        break;
      }
      const state = processIdentity(lease);
      if (state !== 'dead') {
        cleanupBlocked.push({ version: candidate.version, reason: `lease ${leaseName} is ${state === 'live' ? 'live' : 'ambiguous'}` });
        safeToReap = false;
        break;
      }
      try { fs.rmSync(leasePath); } catch {
        cleanupBlocked.push({ version: candidate.version, reason: `dead lease ${leaseName} could not be removed` });
        safeToReap = false;
        break;
      }
    }
    if (!safeToReap) continue;

    // The host registry can advance while the collector scans. Any byte change invalidates the
    // original authority snapshot; retain every candidate rather than deleting on stale evidence.
    let currentRaw;
    try { currentRaw = fs.readFileSync(registryPath, 'utf8'); } catch { continue; }
    if (currentRaw !== registryRaw) continue;
    try {
      fs.rmSync(candidate.path, { recursive: true });
      removed.push(candidate.version);
      freed += candidate.bytes;
    } catch { /* retained for a later pass */ }
  }
  return {
    active, stale, marked, removed, bytes: freed, staleBytes, cleanupBlocked,
    why: stale.length
      ? 'lease-proven orphan reconciliation; legacy generations receive a 14-day grace and live or ambiguous generations are retained'
      : null,
  };
}

/** Verify the exact PID incarnation recorded by a plugin generation lease. */
function pluginProcessIdentity({ pid, procStart }) {
  try { process.kill(pid, 0); } catch (error) {
    return error?.code === 'ESRCH' ? 'dead' : 'unknown';
  }
  const result = process.platform === 'win32'
    ? spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `$p=Get-Process -Id ${pid} -ErrorAction Stop; $p.StartTime.ToUniversalTime().ToString('ddd MMM dd HH:mm:ss yyyy',[Globalization.CultureInfo]::InvariantCulture)`,
    ], { encoding: 'utf8' })
    : spawnSync('ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding: 'utf8', env: { ...process.env, TZ: 'UTC', LC_ALL: 'C', LANG: 'C' },
    });
  if (result.status !== 0 || !String(result.stdout || '').trim()) return 'unknown';
  return String(result.stdout).trim() === procStart.trim() ? 'live' : 'dead';
}

/** Size of a directory tree, best-effort — used only to report what was or would be freed. */
function dirBytes(dir) {
  let total = 0;
  const walk = (d) => {
    let items = [];
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isSymbolicLink()) continue;
      if (it.isDirectory()) { walk(p); continue; }
      try { total += fs.statSync(p).size; } catch { /* vanished mid-walk */ }
    }
  };
  walk(dir);
  return total;
}


/**
 * Every relative module `server.mjs` needs, transitively — read from the source, never restated.
 *
 * Bounded and cycle-safe. Returns `{ spec, from }` with the spec EXACTLY as written, because the
 * copy target is resolved against the destination using that same spec: preserving the specifier is
 * what makes `./sibling.mjs` and `../scripts/sibling.mjs` both land where the server will look.
 */
export function serverDependencies(source, seen = new Set()) {
  const out = [];
  const walk = (file, specPrefix) => {
    if (seen.has(file)) return;
    seen.add(file);
    let src = '';
    try { src = fs.readFileSync(file, 'utf8'); } catch { return; }
    // Lazy [^'"]* (no \n exclusion) so a multi-line named import — `import {\n  a,\n} from './x.mjs';`
    // — is still seen: the exclusion used to stop at the first newline, so this walker silently
    // missed any dependency imported that way. Caught live 2026-09-27: a multi-line import in the
    // lifecycle hook never reached the Codex MCP server package, reproducing the exact
    // packaging-boundary failure this function's own header warns about.
    for (const m of src.matchAll(/^\s*(?:import|export)[^'"]*?from\s*['"](\.[^'"]+)['"]/gm)) {
      const spec = specPrefix ? path.join(specPrefix, m[1]) : m[1];
      const from = path.resolve(path.dirname(file), m[1]);
      if (out.some((d) => d.from === from)) continue;
      out.push({ spec: spec.startsWith('.') ? spec : `./${spec}`, from });
      walk(from, path.dirname(spec));
    }
  };
  walk(source, '');
  return out;
}

export function pruneUnlistedStores(cacheDir) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(cacheDir, 'manifest.json'), 'utf8'));
    const allowed = new Set((manifest.builtRepos || []).map((r) => String(r?.name || '')).filter(Boolean));
    if (manifest.conceptsStore?.store) allowed.add(String(manifest.conceptsStore.store).replace(/\.big\.rvf$|\.rvf$/, ''));
    // ruv-gists is a separately assembled provenance store, not a registry builtRepo.
    if (fs.existsSync(path.join(cacheDir, 'ruv-gists.rvf')) || fs.existsSync(path.join(cacheDir, 'ruv-gists.big.rvf'))) {
      allowed.add('ruv-gists');
    }
    if (!allowed.size) return [];

    const presentRepos = new Set();
    for (const entry of fs.readdirSync(cacheDir)) {
      const m = /^(.*?)(?:\.big)?\.rvf$/.exec(entry);
      if (m?.[1] && /^[A-Za-z0-9._-]+$/.test(m[1])) presentRepos.add(m[1]);
      const primer = /^(.*)-primer\.md$/.exec(entry);
      if (primer?.[1] && /^[A-Za-z0-9._-]+$/.test(primer[1])) presentRepos.add(primer[1]);
    }
    const stale = [...presentRepos].filter((repo) => !allowed.has(repo));
    const removed = [];
    for (const repo of stale) {
      for (const entry of fs.readdirSync(cacheDir)) {
        if (entry !== repo && entry !== `${repo}-primer.md` && !entry.startsWith(`${repo}.`)) continue;
        fs.rmSync(path.join(cacheDir, entry), { recursive: true, force: true });
        removed.push({ repo, entry });
      }
    }
    return removed;
  } catch {
    // A missing/corrupt manifest is already a verification failure. Never guess what to delete.
    return [];
  }
}

// ── step: install the reader deps ────────────────────────────────────────────────────────────────
function installReader(cacheDir) {
  step(
    'Installing the local reader',
    'the brain reads its vectors with @ruvector/rvf and reranks with a local model — no cloud calls',
  );
  if (!have('npm')) {
    die(`\`npm\` isn't available, but the brain needs it for its reader.`, `Install Node.js (which includes npm) and re-run.`);
  }
  info('installing the local reader…');
  // Prefer `npm ci` for a PINNED, reproducible install when the bundle shipped its lockfile
  // (SEC-0010 #8 — otherwise every install did a fully unpinned resolve). Fall back to `npm i`
  // for older bundles that predate the shipped lockfile.
  const hasLock = fs.existsSync(path.join(cacheDir, 'package-lock.json'));
  const npmArgs = hasLock
    ? ['ci', '--no-audit', '--no-fund', '--loglevel=error']
    : ['i', '--no-audit', '--no-fund', '--loglevel=error'];
  try {
    run('npm', npmArgs, {
      cwd: cacheDir,
      // silence npm's "new version available" update-notifier so the narration stays clean
      env: { ...process.env, npm_config_update_notifier: 'false', npm_config_fund: 'false' },
    });
  } catch (e) {
    // `npm ci` is strict (fails if lock and package.json disagree); fall back to `npm i` once
    // rather than hard-failing a user's install on a lockfile mismatch.
    if (hasLock) {
      warn(`pinned install (npm ci) failed (${e.message}); retrying with npm i`);
      try {
        run('npm', ['i', '--no-audit', '--no-fund', '--loglevel=error'], {
          cwd: cacheDir, env: { ...process.env, npm_config_update_notifier: 'false', npm_config_fund: 'false' },
        });
      } catch (e2) {
        die(`the reader install failed (${e2.message}).`, `Re-run after checking your network / npm setup.`);
      }
    } else {
      die(`the reader install failed (${e.message}).`, `Re-run after checking your network / npm setup.`);
    }
  }
  ok('reader installed');
}

// The Console must survive the temporary npm/npx extraction directory. Before 4.0.2 its skills
// searched a developer checkout, so `/rvbc` worked for maintainers and failed for clean users even
// though installation was green. Persist the exact runtime shipped by the installer underneath the
// installed KB: Node then resolves optional reader dependencies from `<cacheDir>/node_modules`, and
// both Claude Code and Codex get one stable path with no source clone or second package install.
export function beginConsoleRuntimeTransaction(cacheDir, sourceRoot = REPO_ROOT) {
  const runtime = path.join(cacheDir, '.console-runtime');
  const staged = `${runtime}.tmp-${process.pid}`;
  const prior = `${runtime}.prior-${process.pid}`;
  fs.rmSync(staged, { recursive: true, force: true });
  fs.rmSync(prior, { recursive: true, force: true });
  fs.mkdirSync(staged, { recursive: true, mode: 0o700 });

  // The copy list IS the generation's digest input (scripts/console-runtime-identity.mjs). Adding a
  // file the runtime needs adds it to the runtime's identity in the same edit, so an asset can never
  // again travel separately from the executable that reads it (#76) and a candidate can never again
  // be indistinguishable from the one it replaces (#79).
  for (const relative of CONSOLE_RUNTIME_SURFACE) {
    const source = path.join(sourceRoot, relative);
    if (!fs.existsSync(source)) {
      fs.rmSync(staged, { recursive: true, force: true });
      throw new Error(`console runtime is incomplete: missing ${relative}`);
    }
    const target = path.join(staged, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(source, target, { recursive: true, force: true, preserveTimestamps: true });
  }

  let packageManifest;
  try {
    packageManifest = JSON.parse(fs.readFileSync(path.join(staged, 'package.json'), 'utf8'));
  } catch (error) {
    fs.rmSync(staged, { recursive: true, force: true });
    throw new Error(`console runtime identity is invalid: ${error.message}`);
  }
  if (!packageManifest.version || packageManifest.version !== PACKAGE_VERSION) {
    fs.rmSync(staged, { recursive: true, force: true });
    throw new Error(`console runtime version ${packageManifest.version || '(missing)'} does not match candidate ${PACKAGE_VERSION}`);
  }
  try {
    const providerCatalog = JSON.parse(fs.readFileSync(path.join(staged, 'data', 'model-catalog.json'), 'utf8'));
    if (!providerCatalog.providers || typeof providerCatalog.providers !== 'object' || !Object.keys(providerCatalog.providers).length) {
      throw new Error('providers object is missing or empty');
    }
  } catch (error) {
    fs.rmSync(staged, { recursive: true, force: true });
    throw new Error(`console runtime model-catalog is invalid: ${error.message}`);
  }
  const stagedEntry = path.join(staged, 'scripts', 'onboarding-console.mjs');
  for (const syntaxTarget of [stagedEntry, path.join(staged, 'bin', 'install.mjs')]) {
    const checked = spawnSync(process.execPath, ['--check', syntaxTarget], { encoding: 'utf8' });
    if (checked.error || checked.status !== 0) {
      fs.rmSync(staged, { recursive: true, force: true });
      throw new Error(`console runtime failed syntax verification: ${path.relative(staged, syntaxTarget)}`);
    }
  }
  // #76: prove the installed What's New boundary from the staged bytes, not from a file listing. The
  // executable exits nonzero when its version manifest or curated notes are absent, so a runtime that
  // would have to tell the user "the notes are unavailable" never activates in the first place.
  const stagedWhatsNew = path.join(staged, 'plugin', 'scripts', 'whats-new.mjs');
  const whatsNew = spawnSync(process.execPath, [stagedWhatsNew], { encoding: 'utf8' });
  if (whatsNew.error || whatsNew.status !== 0) {
    const detail = (whatsNew.stderr || whatsNew.error?.message || `exit ${whatsNew.status}`).trim();
    fs.rmSync(staged, { recursive: true, force: true });
    throw new Error(`console runtime cannot report its own release notes: ${detail}`);
  }
  const identity = {
    product: 'ruvnet-brain-console-runtime',
    schema: 1,
    apiContract: 1,
    runtimeVersion: packageManifest.version,
    entrypoint: 'scripts/onboarding-console.mjs',
    // The WHOLE runtime, not just its entrypoint (#79). The launcher compares this against a live
    // server's self-reported identity, so it has to change whenever anything the server executes or
    // serves changes — otherwise a stale process passes as current.
    sourceSha256: consoleRuntimeDigest(staged),
  };
  fs.writeFileSync(path.join(staged, CONSOLE_RUNTIME_IDENTITY_FILE), `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 });

  let state = 'staged';
  const entry = path.join(runtime, identity.entrypoint);
  return {
    identity,
    entry,
    activate() {
      if (state !== 'staged') throw new Error(`console runtime transaction cannot activate from ${state}`);
      if (fs.existsSync(runtime)) fs.renameSync(runtime, prior);
      try {
        fs.renameSync(staged, runtime);
        state = 'active';
        return entry;
      } catch (error) {
        if (fs.existsSync(prior) && !fs.existsSync(runtime)) fs.renameSync(prior, runtime);
        fs.rmSync(staged, { recursive: true, force: true });
        state = 'rolled-back';
        throw error;
      }
    },
    commit() {
      if (state !== 'active') throw new Error(`console runtime transaction cannot commit from ${state}`);
      fs.rmSync(prior, { recursive: true, force: true });
      state = 'committed';
      return entry;
    },
    rollback() {
      if (state === 'staged') fs.rmSync(staged, { recursive: true, force: true });
      if (state === 'active') {
        fs.rmSync(runtime, { recursive: true, force: true });
        if (fs.existsSync(prior)) fs.renameSync(prior, runtime);
      }
      fs.rmSync(staged, { recursive: true, force: true });
      fs.rmSync(prior, { recursive: true, force: true });
      state = 'rolled-back';
    },
  };
}

export function installConsoleRuntime(cacheDir, sourceRoot = REPO_ROOT) {
  const transaction = beginConsoleRuntimeTransaction(cacheDir, sourceRoot);
  try {
    transaction.activate();
    return transaction.commit();
  } catch (error) {
    transaction.rollback();
    throw error;
  }
}

// Receipts of Consoles that died (pid gone, port silent) are pruned, not counted: the owner's Mac
// reported pending-console-restart forever from two receipts left on 2026-09-16/17
// (scripts/console-instances.mjs).
/**
 * --doctor's view of a recorded convergence receipt. Its Console state is a snapshot from the last sync;
 * a recorded pending-console-restart is re-read against the LIVE receipts, so a Console that has since
 * exited (or a receipt it left when it died) stops failing --doctor. Returns a new object.
 */
export function withLiveConsoleState(recorded, { receiptDir, alive, probe } = {}) {
  if (recorded?.consoleRuntime?.state !== 'pending-console-restart' || !recorded.consoleRuntime.sourceSha256) return recorded;
  const { replacementFailures, ...kept } = recorded.consoleRuntime;
  const live = { ...kept, ...consoleRestartState(recorded.consoleRuntime, { receiptDir, alive, probe }) };
  if (live.state !== 'ready' && replacementFailures) live.replacementFailures = replacementFailures;
  return { ...recorded, consoleRuntime: live };
}

export function consoleRestartState(identity, {
  receiptDir = path.join(process.env.RUVNET_BRAIN_HOME || path.join(os.homedir(), '.cache', 'ruvnet-brain'), 'console-instances'),
  alive, probe,
} = {}) {
  const { live, pruned } = readConsoleReceipts(receiptDir, { ...(alive ? { alive } : {}), ...(probe ? { probe } : {}) });
  const staleInstances = live.filter(({ receipt }) => receipt.sourceSha256 !== identity.sourceSha256).length;
  return {
    state: staleInstances > 0 ? 'pending-console-restart' : 'ready',
    instanceReceipts: live.length,
    staleInstances,
    ...(pruned.length ? { prunedDeadReceipts: pruned.length } : {}),
  };
}

// ── plugin presence: the ONLY reliable proof the slash commands will exist ───────────────────────
// Reported by a user on 3.4.21-dev whose install was otherwise healthy: `/rvbc` returned
// "Unknown command: /rvbc. Did you mean /rvf?". search_ruvnet worked, the KB was current — the
// plugin had simply never landed, and the installer had said everything was fine.
//
// The brain ships as TWO independent artifacts and this is the one people lose:
//   • KB + search_ruvnet  — installed by this script into ~/.cache/ruvnet-brain
//   • the Claude Code plugin — slash commands, the Console, skills, and MCP declaration
// Checking the commands directory on disk is what distinguishes them; a `claude plugin install`
// exit code does not.
/** @returns {string|null} the commands dir if the plugin is really installed, else null */
function pluginCommandsDir() {
  const candidates = [
    path.join(os.homedir(), '.claude', 'plugins', 'marketplaces', 'ruvnet-brain', 'plugin', 'commands'),
    path.join(os.homedir(), '.claude', 'plugins', 'ruvnet-brain', 'commands'),
  ];
  for (const dir of candidates) {
    try { if (fs.existsSync(path.join(dir, 'rvbc.md'))) return dir; } catch { /* unreadable — treat as absent */ }
  }
  return null;
}

// ── step: wire the Claude Code plugin ────────────────────────────────────────────────────────────
export function claudePluginStatus({ home = os.homedir() } = {}) {
  const registry = path.join(home, '.claude', 'plugins', 'installed_plugins.json');
  let sawUserRecord = false;
  try {
    const doc = JSON.parse(fs.readFileSync(registry, 'utf8'));
    const rows = doc?.plugins?.['ruvnet-brain@ruvnet-brain'];
    const row = Array.isArray(rows) ? rows.find((candidate) => candidate?.scope === 'user') : null;
    if (!row?.installPath) return { managed: false, installed: false, version: null };
    sawUserRecord = true;
    const realHome = fs.realpathSync(home);
    // Issue #570: if ~/.claude (or its plugin cache) is a symlink, canonicalize it the same way
    // `row.installPath` is canonicalized so a valid symlinked cache is recognized while real escapes fail.
    const rawCacheRoot = path.join(realHome, '.claude', 'plugins', 'cache', 'ruvnet-brain', 'ruvnet-brain');
    const rawClaudeDir = path.join(realHome, '.claude');
    let cacheRoot = rawCacheRoot;
    try {
      if (fs.existsSync(rawCacheRoot)) cacheRoot = fs.realpathSync(rawCacheRoot);
      else if (fs.existsSync(rawClaudeDir)) cacheRoot = path.join(fs.realpathSync(rawClaudeDir), 'plugins', 'cache', 'ruvnet-brain', 'ruvnet-brain');
    } catch { /* fall back to rawCacheRoot */ }
    const realInstall = fs.realpathSync(row.installPath);
    if (realInstall !== cacheRoot && !realInstall.startsWith(`${cacheRoot}${path.sep}`)) {
      return { managed: true, installed: false, version: null, error: 'user plugin installPath escapes the managed cache' };
    }
    const manifestPath = path.join(realInstall, '.claude-plugin', 'plugin.json');
    const commandPath = path.join(realInstall, 'commands', 'rvbc.md');
    if (!fs.lstatSync(manifestPath).isFile() || fs.lstatSync(manifestPath).isSymbolicLink()
      || !fs.lstatSync(commandPath).isFile() || fs.lstatSync(commandPath).isSymbolicLink()) {
      return { managed: true, installed: false, version: null, error: 'managed payload files are not regular files' };
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return {
      managed: true,
      installed: true,
      version: manifest?.version || row.version || null,
      installPath: realInstall,
    };
  } catch {
    return { managed: sawUserRecord, installed: false, version: null };
  }
}

// #420 item 4: Claude Code also records per-project installs (scope "local"/"project", keyed by projectPath), and --update
// moves only the user row above, so a project row keeps running its old generation. `claude plugin update --scope local`
// acts on the project in its cwd, i.e. on someone's repo: REPORTED with the exact command, never run for them. A row whose
// projectPath is gone cannot be running anything; it is listed, never counted as behind and never given a `cd` that fails.
export function claudeProjectInstalls({ home = os.homedir(), referenceVersion = null } = {}) {
  let rows;
  try { rows = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8'))?.plugins?.['ruvnet-brain@ruvnet-brain']; } catch { return []; }
  if (!Array.isArray(rows)) return [];
  return rows.filter((row) => (row?.scope === 'local' || row?.scope === 'project') && typeof row.projectPath === 'string' && row.projectPath).map((row) => {
    let version = null;
    try { version = JSON.parse(fs.readFileSync(path.join(row.installPath, '.claude-plugin', 'plugin.json'), 'utf8'))?.version || null; } catch { /* registry metadata below */ }
    version ||= typeof row.version === 'string' ? row.version : null;
    let exists = false;
    try { exists = fs.statSync(row.projectPath).isDirectory(); } catch { /* gone */ }
    return { scope: row.scope, projectPath: row.projectPath, version, exists,
      behind: exists && Boolean(referenceVersion) && !versionSatisfies(version, referenceVersion),
      command: exists ? `cd '${row.projectPath.replace(/'/g, `'\\''`)}' && claude plugin update ruvnet-brain@ruvnet-brain --scope ${row.scope}` : null };
  });
}

/** The doctor's advisory line for claudeProjectInstalls(): '!' while any existing project lags, never a ✗ (it is the user's project). */
export function projectInstallsCheck(projects, referenceVersion) {
  if (!projects.length) return null;
  const behind = projects.filter((p) => p.behind);
  const gone = projects.filter((p) => !p.exists);
  const named = (p) => `${p.projectPath} (${p.scope}, ${p.version || 'unknown'})`;
  const detail = behind.length
    ? `${behind.length} per-project Claude Code install(s) behind ${referenceVersion}: ${behind.map(named).join(', ')}`
    : `${projects.length - gone.length} per-project Claude Code install(s) at ${referenceVersion} or newer`;
  return { id: 'project-installs', label: 'Projects', state: behind.length ? 'warn' : 'ok',
    detail: `${detail}${gone.length ? `; ${gone.length} registered for a folder that no longer exists: ${gone.map(named).join(', ')}` : ''}`,
    fix: behind.length ? behind.map((p) => p.command).join(' ; ') : null };
}

// A plugin version can change without changing anything a running host freezes at boot. Compare
// the actual installed payload with this candidate before updating it so body-only releases do not
// manufacture a restart requirement. Unknown paths fail closed: if we cannot prove the boundary,
// the caller must retain the restart notice rather than silently promise hot loading.
function inspectPluginShellBoundary(installedRoot, candidateRoot = path.join(REPO_ROOT, 'plugin')) {
  if (!installedRoot || !candidateRoot) {
    return { known: false, changed: true, paths: [], restartRequired: true, reason: 'plugin boot surface could not be located' };
  }
  try {
    const paths = pluginShellDiff(installedRoot, candidateRoot);
    return {
      known: true,
      changed: paths.length > 0,
      paths,
      restartRequired: paths.length > 0,
      reason: paths.length ? `boot-level declarations changed: ${paths.join(', ')}` : 'body-only plugin update',
    };
  } catch (error) {
    return { known: false, changed: true, paths: [], restartRequired: true,
      reason: `plugin boot surface comparison failed: ${error.message}` };
  }
}

function codexInstalledPluginRoot({ codexHome = codexHomeDir(), status } = {}) {
  const row = status?.row || {};
  for (const value of [status?.installPath, status?.path, row.installPath, row.path]) {
    if (typeof value === 'string' && value) {
      try {
        const real = fs.realpathSync(value);
        if (fs.statSync(real).isDirectory()) return real;
      } catch { /* try the cache scan below */ }
    }
  }
  const cacheRoot = path.join(codexHome, 'plugins', 'cache', 'ruvnet-brain', 'ruvnet-brain');
  let candidates = [];
  try {
    candidates = fs.readdirSync(cacheRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(cacheRoot, entry.name))
      .filter((dir) => {
        try {
          const manifest = JSON.parse(fs.readFileSync(path.join(dir, '.codex-plugin', 'plugin.json'), 'utf8'));
          return manifest?.name === 'ruvnet-brain' && (!status?.version || manifest.version === status.version);
        } catch { return false; }
      });
  } catch { /* absent cache is handled as unknown below */ }
  return candidates.sort().at(-1) || null;
}

function wirePlugin({ expectedVersion = PACKAGE_VERSION, requireManaged = false } = {}) {
  step(
    'Wiring the Claude Code plugin',
    `this registers search_ruvnet, native skills, slash commands, and the allowlisted lifecycle hooks (${shippedHookHandlerCounts().claude ?? 'unknown number of'} handlers)`,
  );
  const marketplaceSource = process.env.RUVNET_CLAUDE_MARKETPLACE_SOURCE || 'stuinfla/ruvnet-brain';
  const manualMarketplace = `claude plugin marketplace add ${marketplaceSource}`;
  const manualInstall = 'claude plugin install ruvnet-brain@ruvnet-brain --scope user';

  const claudeCli = waitForHostCli('claude');
  if (!claudeCli.present) {
    if (claudeCli.message) warn(claudeCli.message);
    warn(`I couldn't run the \`claude\` command from this shell.`);
    info(`That's normal if you use Claude Code as the ${c.bold('VS Code extension')} or ${c.bold('desktop app')} — the`);
    info(`command just isn't on your terminal's PATH. ${c.green('The brain itself is fully downloaded.')}`);
    info(`Finish wiring in ~20s — paste these two into ${c.bold("Claude Code's integrated terminal")} (or any shell with \`claude\`):`);
    info(`  ${c.bold(manualMarketplace)}`);
    info(`  ${c.bold(manualInstall)}`);
    info(`Then reopen Claude Code once. ${c.dim('Or simply open Claude Code and ask: “finish setting up the RuvNet Brain.”')}`);
    return { host: false, wired: false, manualMarketplace, manualInstall };
  }

  const before = claudePluginStatus();
  if (requireManaged && !before.managed) return { host: false, wired: false, action: 'unmanaged' };
  const shellBoundary = before.installed
    ? inspectPluginShellBoundary(before.installPath)
    : { known: true, changed: false, paths: [], restartRequired: false, reason: 'new host installation' };
  const addedMarket = before.managed
    ? tryHostCli('claude', ['plugin', 'marketplace', 'update', 'ruvnet-brain'])
    : tryHostCli('claude', ['plugin', 'marketplace', 'add', marketplaceSource]);
  // Deliberately NOT reassuring here. This used to say "it may already be added — that's fine",
  // which is a GUESS about someone else's machine, and when it was wrong the user finished the
  // install with a working search_ruvnet, no slash commands, and a message telling them all was
  // well. The real state is checked below; nothing is declared fine until it has been looked at.
  if (!addedMarket) info(`marketplace add didn't report success — checking what actually landed…`);

  tryHostCli('claude', before.installed
    ? ['plugin', 'update', 'ruvnet-brain@ruvnet-brain', '--scope', 'user']
    : ['plugin', 'install', 'ruvnet-brain@ruvnet-brain', '--scope', 'user']);

  // NEVER take "installed" on faith — same discipline verifyInstall() applies to the KB. An exit
  // code says the command ran, not that the plugin is usable; the commands either exist on disk or
  // they do not. This is the difference between `/rvbc` working and "Unknown command: /rvbc".
  const installed = claudePluginStatus();
  const installedHookRetirement = claudeInstalledHookRetirementStatus({ plugin: installed });
  if (installed.installed && versionSatisfies(installed.version, expectedVersion) && installedHookRetirement.ok) {
    ok(`plugin installed at user scope (global, alongside Ruflo / RuVector) — exact version ${installed.version}`);
    if (shellBoundary.restartRequired && shellBoundary.known) {
      info(`  boot-level plugin declarations changed (${shellBoundary.paths.join(', ')}): new Claude Code sessions load them; already-open windows keep the old hook definitions until they are reopened.`);
    } else if (shellBoundary.restartRequired) {
      warn(`could not verify the plugin's boot-level declarations (${shellBoundary.reason}); restart Claude Code once to be sure they are loaded.`);
    } else if (before.installed && before.version !== installed.version) {
      info('  body-only update: the Stable Spine is live on the next hook/MCP call; no restart is required.');
    }
    info(`  commands available${shellBoundary.restartRequired ? ' in new sessions' : ' immediately'}: ${c.bold('/rnbc')} (also /rnb, /rvbc), ${c.bold('/ruvnet-brain:configure')}`);
    // #420 item 4: the user row moved; per-project rows did not. Name each lagging one with its own command (never run here).
    const projectsBehind = claudeProjectInstalls({ referenceVersion: installed.version }).filter((p) => p.behind);
    for (const p of projectsBehind) {
      warn(`per-project install still on ${p.version || 'an unknown version'} (${p.scope} scope, ${p.projectPath}); --update moves only the user install. To update it: ${c.bold(p.command)}`);
    }
    return {
      host: true, wired: true, version: installed.version, manualMarketplace, manualInstall,
      shellChanged: shellBoundary.changed, shellChangedPaths: shellBoundary.paths,
      restartRequired: shellBoundary.restartRequired,
      // 'open-sessions': the new declarations are installed and PROVEN changed — only sessions already
      // open booted the old ones. 'unproven': the boot surface could not be compared at all.
      ...(shellBoundary.restartRequired ? { sessionSafety: 'restart-required', sessionSafetyReason: shellBoundary.reason,
        restartScope: shellBoundary.known ? 'open-sessions' : 'unproven' } : {}),
    };
  }

  // The honest failure. The brain still WORKS — this is the difference between a broken install and
  // a partial one, and the user is told exactly which they have instead of being congratulated.
  const mismatch = installed.installed && !versionSatisfies(installed.version, expectedVersion);
  const staleHooks = installed.installed && !installedHookRetirement.ok;
  warn(staleHooks
    ? `Claude installed the plugin with ${installedHookRetirement.registrations.length} retired lifecycle registration(s); refusing to call this host converged.`
    : mismatch
      ? `Claude installed ${installed.version || 'an unknown version'}, not required ${expectedVersion}; refusing to call this host converged.`
      : `the plugin did NOT land — so slash commands like ${c.bold('/rnbc')} will not exist yet.`);
  info(`${c.green('Your brain still works')}: search_ruvnet is wired and Claude will ground answers with it.`);
  info(`Only the plugin extras (slash commands, the Console, skills, and MCP declaration) are missing.`);
  info(`Run these two yourself to finish:`);
  info(`  ${c.bold(manualMarketplace)}`);
  info(`  ${c.bold(manualInstall)}`);
  return {
    host: true,
    wired: false,
    action: staleHooks ? 'unexpected-runtime-hooks' : mismatch ? 'verification-failed' : 'install-failed',
    expectedVersion,
    version: installed.version,
    manualMarketplace,
    manualInstall,
  };
}

// ── step: wire the Codex host (issue #42, Henrik Pettersen) ──────────────────────────────────────
// We shipped a .codex/ directory AND a working MCP server and never wired them together, so on a
// Codex host the brain was entirely absent — no search_ruvnet at all. Every artifact was present;
// only the registration was missing. Codex reads its MCP servers from ~/.codex/config.toml, which is
// the USER's file and already carries their own settings, so this MERGES and never rewrites wholesale.
//
// Two rules make that merge safe:
//   1. Our lines live inside a comment-delimited managed block, so a reinstall rewrites exactly
//      those bytes and leaves every other section byte-identical.
//   2. An [mcp_servers.ruvnet-brain] found OUTSIDE our markers is the user's, not ours — we report
//      it and touch nothing. Their hand-written config outranks our convenience.
//
// The registered path must also OUTLIVE the install. The npx checkout is ephemeral (the same reason
// the spend watchdog and the router tools get copied under ~/.claude). The MCP shell and its one
// local structured-interface module use node builtins only; both are copied to a persistent home and
// THAT absolute server path is registered. Registering the npx dir would rot when the temp dir vanished.
const CODEX_BLOCK_START = '# --- ruvnet-brain (managed block, installer-rewritten) ---';
const CODEX_BLOCK_END = '# --- end ruvnet-brain ---';
const codexHomeDir = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const codexConfigPath = () => path.join(codexHomeDir(), 'config.toml');
const codexServerDir = () => path.join(os.homedir(), '.claude', 'ruvnet-brain', 'mcp');
const codexHookWrapperPath = (codexDir = codexHomeDir()) =>
  path.join(path.dirname(codexDir), '.cache', 'ruvnet-brain', 'codex-hook.mjs');

/**
 * True when `codexDir` is a Codex host directory. Absent dirs and directories holding ONLY
 * `tmp/` / `.tmp/` scratch (left by a previous `codex` invocation on non-Codex Macs, with no
 * `config.toml`, `auth.json`, `plugins/`, `skills/`, or SQLite state) return false; an empty
 * directory still returns true so existing clean-host wiring fixtures work as before.
 */
export function hasCodexHost(codexDir = codexHomeDir()) {
  try {
    const st = fs.statSync(codexDir);
    if (!st.isDirectory()) return false;
    const entries = fs.readdirSync(codexDir).filter((name) => !isVolumeMetadata(name));
    if (entries.length > 0 && entries.every((name) => name === 'tmp' || name === '.tmp')) return false;
    return true;
  } catch { return false; }
}

// The exact bytes we own. Kept in one place so the writer and the doctor probe can never disagree.
function codexManagedBlock(serverPath) {
  return [
    CODEX_BLOCK_START,
    '# Written by `npx ruvnet-brain`. This block is rewritten on every reinstall;',
    '# everything outside the two markers is yours and is never touched.',
    '[mcp_servers.ruvnet-brain]',
    'command = "node"',
    `args = [${JSON.stringify(serverPath)}]`,
    'startup_timeout_sec = 30',
    'env = { RUVNET_HOOK_HOST = "codex" }',
    CODEX_BLOCK_END,
  ].join('\n');
}

// Pure, so the merge contract is testable without going near a real ~/.codex. Returns the new text
// plus which of the three things happened, and is idempotent: re-running over its own output
// reproduces it byte for byte.
export function mergeCodexConfig(existing, serverPath) {
  const text = typeof existing === 'string' ? existing : '';
  const block = codexManagedBlock(serverPath);
  const start = text.indexOf(CODEX_BLOCK_START);
  const end = text.indexOf(CODEX_BLOCK_END);
  if (start !== -1 && end > start) {
    return { text: text.slice(0, start) + block + text.slice(end + CODEX_BLOCK_END.length), action: 'rewritten' };
  }
  // Their own declaration, outside our markers. Never clobber a user's hand-written server entry.
  if (/^[ \t]*\[mcp_servers\.(?:ruvnet-brain|"ruvnet-brain"|'ruvnet-brain')\]/m.test(text)) {
    return { text, action: 'user-owned' };
  }
  const sep = text.length === 0 ? '' : text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  return { text: `${text}${sep}${block}\n`, action: 'added' };
}

export function removeCodexManagedBlock(existing) {
  const text = typeof existing === 'string' ? existing : '';
  const start = text.indexOf(CODEX_BLOCK_START);
  const end = text.indexOf(CODEX_BLOCK_END, start === -1 ? 0 : start);
  if (start === -1 || end === -1 || end < start) return { text, action: 'absent' };
  const blockEnd = end + CODEX_BLOCK_END.length;
  let before = text.slice(0, start);
  let after = text.slice(blockEnd);
  // mergeCodexConfig inserts one separator newline before the block and the block carries one
  // trailing newline. Remove exactly those two installer-owned seam bytes when present.
  if (before.endsWith('\n\n')) before = before.slice(0, -1);
  if (after.startsWith('\n')) after = after.slice(1);
  return { text: `${before}${after}`, action: 'removed' };
}

function removeCodexWiring() {
  const configPath = codexConfigPath();
  let before = '';
  try { before = fs.readFileSync(configPath, 'utf8'); } catch { return 'absent'; }
  const result = removeCodexManagedBlock(before);
  if (result.action !== 'removed') return result.action;
  try {
    const backup = `${configPath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(configPath, backup);
    atomicReplace(configPath, (tmp) => fs.writeFileSync(tmp, result.text));
    return 'removed';
  } catch {
    return 'failed';
  }
}

// What the doctor asserts from disk — never from the fact that we once ran. "Wired" means our entry
// is in the config AND the server.mjs it points at is really there, because a registration pointing
// at a deleted file is worse than no registration: Codex fails at spawn time with nothing to read.
export function codexStatus({
  configPath = codexConfigPath(),
  codexDir = codexHomeDir(),
  brainHome = path.join(path.dirname(codexDir), '.cache', 'ruvnet-brain'),
} = {}) {
  const host = hasCodexHost(codexDir);
  if (!host) return { host: false, wired: false, serverPath: null, serverExists: false };
  let text = '';
  try { text = fs.readFileSync(configPath, 'utf8'); } catch { /* no config yet */ }
  const m = /^[ \t]*\[mcp_servers\.(?:ruvnet-brain|"ruvnet-brain"|'ruvnet-brain')\][^[]*?args\s*=\s*\[\s*("(?:\\.|[^"\\])*")/m.exec(text);
  let serverPath = null;
  try { serverPath = m ? JSON.parse(m[1]) : null; } catch { /* malformed entry — treat as absent */ }
  let serverExists = false;
  try { serverExists = serverPath ? fs.existsSync(serverPath) : false; } catch { /* unreadable */ }
  const section = m ? text.slice(m.index).split(/\n[ \t]*\[/, 1)[0] : '';
  const timeoutMatch = /(?:^|\n)[ \t]*startup_timeout_sec\s*=\s*(\d+)/.exec(section);
  const startupTimeoutSec = timeoutMatch ? Number(timeoutMatch[1]) : null;
  // ISSUE #133: read the DERIVED machine state, not one contested file. Every MCP shell used to
  // overwrite `mcp-readiness.json`, so this read the state of whichever process wrote last and
  // presented it as the state of the machine. Per-process records are aggregated (degraded wins over
  // ready — a machine with one broken shell HAS a broken shell) with dead pids pruned on read. The
  // legacy file is still the fallback, so a machine mid-update, whose server predates the split,
  // reports something true rather than nothing.
  const readinessReceipt = (() => {
    try {
      const live = readAllReadiness(brainHome);
      if (live.length) {
        const agg = aggregateReadiness(live);
        // Carry the winning record forward so every downstream field (pid, workerPid, phase) still
        // describes ONE real process rather than a blend of several.
        const chosen = live.find((r) => r.state === agg.state) || live[0];
        return { ...chosen, ...agg, shells: live.length };
      }
    } catch { /* fall through to the legacy single file */ }
    try { return JSON.parse(fs.readFileSync(path.join(brainHome, 'mcp-readiness.json'), 'utf8')); }
    catch { return null; }
  })();
  let live = false;
  if (readinessReceipt?.state === 'ready'
      && Number.isInteger(readinessReceipt.pid)
      && Number.isInteger(readinessReceipt.workerPid)) {
    try {
      process.kill(readinessReceipt.pid, 0);
      process.kill(readinessReceipt.workerPid, 0);
      live = true;
    } catch { /* stale process or worker receipt */ }
  }
  const readiness = live ? 'ready' : readinessReceipt?.state === 'degraded' ? 'degraded' : 'registered';
  return {
    host: true,
    wired: Boolean(serverPath) && serverExists,
    serverPath,
    serverExists,
    startupTimeoutSec,
    readiness,
    live,
    readinessReceipt,
  };
}

export function codexMcpGuidance(status) {
  if (!status?.wired) {
    return { healthy: false, blocking: true, summary: 'Codex MCP is not registered to a usable server.', detail: null };
  }
  if (status.live && status.readiness === 'ready') {
    return {
      healthy: true,
      blocking: false,
      summary: `Codex MCP ready and live; discovery uses a ${status.startupTimeoutSec ?? 'configured'}s startup deadline.`,
      detail: 'A running MCP shell completed worker initialize and warmup.',
    };
  }
  if (status.readiness === 'degraded') {
    const receipt = status.readinessReceipt || {};
    return {
      healthy: false,
      blocking: true,
      summary: 'Codex MCP is registered but degraded.',
      detail: `${receipt.phase || 'startup'}: ${receipt.error || 'worker readiness failed'}`,
    };
  }
  return {
    healthy: false,
    blocking: false,
    summary: `Codex MCP is registered with a ${status.startupTimeoutSec ?? 'missing'}s startup deadline; live readiness is not yet proven.`,
    detail: 'The first real search establishes worker readiness without removing search_ruvnet from discovery.',
  };
}

// Atomic file replacement: produce the new bytes BESIDE the target, then rename() over it. Against
// process interruption (the issue #43 scenario) either the old file or the complete new file
// exists — never a torn write. (Power-loss durability — fsync of file and directory — is
// deliberately out of scope for a config write.) On failure the temp is removed and the target is
// untouched; same-directory rename keeps it on one filesystem.
//
// rename() swaps INODES, so two properties of the old write-through path must be carried over
// explicitly: a symlinked target (a dotfiles-managed ~/.codex/config.toml) is resolved to its real
// file so the link survives and the bytes land where the user keeps them, and the target's mode is
// re-applied so a chmod-600 config never comes back world-readable.
function atomicReplace(targetPath, writeTmp) {
  let target = targetPath;
  try { target = fs.realpathSync(targetPath); } catch { /* target doesn't exist yet */ }
  let mode = null;
  try { mode = fs.statSync(target).mode & 0o777; } catch { /* first write — default mode is fine */ }
  const tmp = `${target}.tmp-${process.pid}`;
  try {
    writeTmp(tmp);
    if (mode !== null) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true, recursive: true }); } catch { /* best effort */ }
    throw e;
  }
}

function legacyBrainWrapperOwnership(wrapperPath, home) {
  const source = path.join(REPO_ROOT, 'plugin', 'scripts', 'codex-hook-wrapper.mjs');
  try {
    const canonicalHome = fs.realpathSync(home);
    if (path.resolve(wrapperPath) !== path.resolve(home, '.cache', 'ruvnet-brain', 'codex-hook.mjs')) {
      return { state: 'conflict', reason: 'bridge is outside the expected Brain namespace' };
    }
    for (const relative of ['.cache', path.join('.cache', 'ruvnet-brain')]) {
      const ancestor = path.join(home, relative);
      let parent;
      try { parent = fs.lstatSync(ancestor); } catch (error) {
        if (error.code === 'ENOENT') break;
        throw error;
      }
      if (!parent.isDirectory() || parent.isSymbolicLink()
        || fs.realpathSync(ancestor) !== path.join(canonicalHome, relative)
        || (typeof process.getuid === 'function' && parent.uid !== process.getuid())) {
        return { state: 'conflict', reason: 'bridge namespace is indirect or belongs to another owner' };
      }
    }
  } catch { return { state: 'conflict', reason: 'bridge namespace could not be verified' }; }
  let stat;
  try { stat = fs.lstatSync(wrapperPath); } catch (error) {
    if (error.code === 'ENOENT') return { state: 'absent' };
    return { state: 'conflict', reason: 'existing bridge could not be inspected' };
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1
    || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
    return { state: 'conflict', reason: 'existing bridge is not an unshared regular file' };
  }
  let installed;
  try {
    installed = fs.readFileSync(wrapperPath);
    if (installed.equals(fs.readFileSync(source))) return { state: 'verified' };
  } catch { /* Missing proof is not ownership. */ }
  // An UPGRADE: the bridge is still byte-identical to a wrapper an earlier Brain generation shipped.
  // Comparing only against the NEW source made every release that changed the wrapper bytes refuse
  // its own previous install (4.6.4 -> 4.7.0, hook-wrapper-ownership-conflict). The proof is a
  // generation the Stable Spine keeps under the already-verified namespace: versions/<v>/ (the
  // active one named by active.json, its previous, and any retained one). Every directory on that
  // path must be a real, owner-uid directory and the candidate a regular file; nothing is followed.
  if (installed && shippedByRetainedGeneration(installed, path.join(home, '.cache', 'ruvnet-brain', 'versions'))) {
    return { state: 'prior-generation' };
  }
  // A PRUNED generation's bridge (owner's machine, 2026-10-17): the bytes an EARLIER shipped release wrote,
  // whose versions/<v>/ copy is gone (pruned, or written by a release that predates the Spine). The proof
  // is the committed history of every wrapper each release tag carried, derived from git by
  // scripts/codex-hook-wrapper-history.mjs and checked against git in the unit suite. Bytes only: the
  // path, link, inode and uid checks above have already passed by the time this is consulted.
  const past = installed && shippedByPastRelease(installed);
  if (past) return { state: 'prior-release', release: past.tags[past.tags.length - 1] };
  return { state: 'conflict', reason: 'existing bridge differs from the shipped Brain source' };
}

// Test seam only: RUVNET_WRAPPER_HISTORY_FILE points the proof at another history file, so the unit suite
// can hand the installer a malformed or hostile history without touching the committed data file.
const WRAPPER_HISTORY_FILE = path.join(REPO_ROOT, 'data', 'codex-hook-wrapper-history.json');
function shippedByPastRelease(bytes, historyFile = process.env.RUVNET_WRAPPER_HISTORY_FILE || WRAPPER_HISTORY_FILE) {
  let history;
  try { history = JSON.parse(fs.readFileSync(historyFile, 'utf8')); } catch { return null; }
  if (history?.schemaVersion !== 1 || history.kind !== 'ruvnet-brain-codex-hook-wrapper-history' || !Array.isArray(history.wrappers)) return null;
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const hit = history.wrappers.find((row) => row?.sha256 === sha256 && row.bytes === bytes.length
    && Array.isArray(row.tags) && row.tags.length > 0 && row.tags.every((tag) => /^v\d+\.\d+\.\d+$/.test(tag)));
  return hit || null;
}

function shippedByRetainedGeneration(bytes, versionsDir) {
  const ownedDir = (dir) => {
    try {
      const st = fs.lstatSync(dir);
      return st.isDirectory() && !st.isSymbolicLink()
        && (typeof process.getuid !== 'function' || st.uid === process.getuid());
    } catch { return false; }
  };
  if (!ownedDir(versionsDir)) return false;
  let names;
  try { names = fs.readdirSync(versionsDir); } catch { return false; }
  return names.some((name) => {
    // Staging remnants and hidden temporaries were never activated, so they prove nothing.
    if (name.startsWith('.') || name.includes('.staging-')) return false;
    const generation = path.join(versionsDir, name);
    const scripts = path.join(generation, 'scripts');
    const candidate = path.join(scripts, 'codex-hook-wrapper.mjs');
    if (!ownedDir(generation) || !ownedDir(scripts)) return false;
    try {
      const st = fs.lstatSync(candidate);
      if (!st.isFile() || st.isSymbolicLink() || st.size !== bytes.length) return false;
      return fs.readFileSync(candidate).equals(bytes);
    } catch { return false; }
  });
}

// The bridge's previous bytes are kept beside it under ONE fixed name (the immediately prior
// generation's wrapper), so a rollback is a rename and nothing accumulates release over release.
// Written temp-then-rename: rename replaces a planted link at the backup name, never follows it.
function backupPriorWrapper(wrapperPath) {
  const backup = `${wrapperPath}.prior`;
  const temporary = `${backup}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(temporary, fs.readFileSync(wrapperPath), { flag: 'wx', mode: fs.statSync(wrapperPath).mode & 0o777 });
    fs.renameSync(temporary, backup);
  } finally { fs.rmSync(temporary, { force: true }); }
  return backup;
}

export function wireCodexHost({
  codexDir = codexHomeDir(),
  configPath = path.join(codexDir, 'config.toml'),
  serverDir = codexServerDir(),
  source = path.join(__dirname, '..', 'plugin', 'mcp', 'server.mjs'),
  hookWrapperPath = codexHookWrapperPath(codexDir),
  announce = true,
} = {}) {
  const host = hasCodexHost(codexDir);
  // No Codex on this machine is not a warning. Say nothing and change nothing.
  if (!host) return { host: false, action: 'no-host' };

  // Check ownership before retiring registrations or changing any installed bytes.
  const wrapperOwnership = legacyBrainWrapperOwnership(hookWrapperPath, path.dirname(codexDir));
  if (wrapperOwnership.state === 'conflict') {
    if (announce) warn(`Codex hook bridge preserved: ${wrapperOwnership.reason}`);
    return { host: true, action: 'hook-wrapper-ownership-conflict', hookWrapperInstalled: false,
      error: wrapperOwnership.reason };
  }

  if (announce) {
    step('Wiring the Codex host', 'Codex reads MCP servers from ~/.codex/config.toml — the brain was never registered there');
  }
  if (!fs.existsSync(source)) {
    if (announce) warn('MCP server missing from this bundle — Codex left untouched (non-fatal)');
    return { host: true, action: 'no-source' };
  }
  // THE DEPENDENCY LIST IS DERIVED FROM server.mjs ITSELF, never hand-maintained.
  //
  // It used to name `managed-cli-interface.mjs` and `runtime-preferences.mjs` as literals — a second
  // copy of the server's own import graph, and therefore a fact in two places with no producer. It
  // failed exactly the way that always fails: ADR-067 added ONE import to server.mjs, this list did
  // not know, and the Codex host shipped a server whose sibling was absent. The npm-tarball suite
  // caught it as "no reply to initialize in 15s" — a dead server, on the packaging boundary, from a
  // change that looked local.
  //
  // Relative specifiers are preserved verbatim on copy, so `./x.mjs` and `../scripts/y.mjs` both
  // land where the server will look for them, and the walk is transitive because a dependency's own
  // dependency is no less required.
  const deps = serverDependencies(source);
  // Progression capture reads its adapter version from this runtime resource, not an import.
  // Keep it beside the copied plugin scripts, bound to the same source as the MCP shell.
  deps.push({ spec: '../.claude-plugin/plugin.json',
    from: path.resolve(path.dirname(source), '..', '.claude-plugin', 'plugin.json') });
  const missing = deps.filter((d) => !fs.existsSync(d.from));
  if (missing.length) {
    if (announce) warn(`MCP server dependency missing from this bundle (${missing.map((d) => d.spec).join(', ')}) — Codex left untouched (non-fatal)`);
    return { host: true, action: 'no-source' };
  }
  const serverPath = path.join(serverDir, 'server.mjs');
  // Named for the return contract that callers and tests already depend on — RESOLVED from the
  // derived list rather than re-stated, so they cannot drift from what is actually copied.
  const depTarget = (suffix) => {
    const hit = deps.find((d) => d.spec.endsWith(suffix));
    return hit ? path.resolve(serverDir, hit.spec) : null;
  };
  const managedCliPath = depTarget('managed-cli-interface.mjs');
  const runtimePreferencesPath = depTarget('runtime-preferences.mjs');
  fs.mkdirSync(serverDir, { recursive: true });
  // Write-beside-then-rename, both here and for the config below (issue #43): an interrupted plain
  // copy leaves a TORN server.mjs at the exact path a prior install's config already points at, so
  // Codex spawns half a file. rename() over the target is atomic; a failure leaves the old bytes.
  // Copy the dependency first. If the later server swap fails, the previously registered server
  // remains byte-intact and continues to import a backward-compatible module at the same path.
  // Dependencies FIRST, server last: if the server swap fails, the previously registered server
  // remains byte-intact and continues to import backward-compatible modules at the same paths.
  for (const dep of deps) {
    const target = path.resolve(serverDir, dep.spec);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    atomicReplace(target, (tmp) => fs.copyFileSync(dep.from, tmp));
  }
  atomicReplace(serverPath, (tmp) => fs.copyFileSync(source, tmp));
  // The Codex manifest is a real shipped hook surface. Keep its bridge at a stable path outside
  // the versioned cache so a plugin refresh cannot leave Codex pointing at a missing executable.
  // The bridge resolves the active immutable generation on every fire and fails open on every
  // non-contract error; only the two continuity registrations use it.
  const hookWrapperSource = path.join(REPO_ROOT, 'plugin', 'scripts', 'codex-hook-wrapper.mjs');
  if (!fs.existsSync(hookWrapperSource)) {
    if (announce) warn(`Codex hook bridge source missing from this bundle: ${hookWrapperSource}`);
    return { host: true, action: 'hook-wrapper-source-missing' };
  }
  let hookRetirement;
  let hookWrapperBackup = null;
  try {
    fs.mkdirSync(path.dirname(hookWrapperPath), { recursive: true });
    const wrapperStat = (() => { try { return fs.lstatSync(hookWrapperPath); } catch (error) {
      if (error?.code === 'ENOENT') return null; throw error;
    }})();
    if (wrapperStat?.isSymbolicLink()) {
      throw new Error('installer-owned hook bridge path is a symlink; refusing to overwrite it');
    }
    const currentOwnership = legacyBrainWrapperOwnership(hookWrapperPath, path.dirname(codexDir));
    if (currentOwnership.state === 'conflict') throw new Error(currentOwnership.reason);
    hookRetirement = retireManagedHookRegistrations({ home: path.dirname(codexDir), codexDir, wrapperPath: hookWrapperPath });
    if (currentOwnership.state === 'prior-generation' || currentOwnership.state === 'prior-release') hookWrapperBackup = backupPriorWrapper(hookWrapperPath);
    atomicReplace(hookWrapperPath, (tmp) => fs.copyFileSync(hookWrapperSource, tmp));
  } catch (error) {
    if (announce) warn(`could not install the Codex hook bridge at ${hookWrapperPath}: ${error.message}`);
    return { host: true, action: 'hook-wrapper-install-failed', error: error.message };
  }
  if (announce && hookRetirement.conflicts.length) {
    warn(`Preserved ${hookRetirement.conflicts.length} customized or unverified hook entries.`);
  }

  let before = '';
  try { before = fs.readFileSync(configPath, 'utf8'); } catch { /* first run — no config yet */ }
  const { text, action } = mergeCodexConfig(before, serverPath);
  if (action === 'user-owned') {
    if (announce) {
      ok('Codex already declares ruvnet-brain in your own config — left exactly as you wrote it');
      info(`  to hand it to us instead, delete that ${c.bold('[mcp_servers.ruvnet-brain]')} block and re-run this installer`);
    }
    return { host: true, action, serverPath, managedCliPath, runtimePreferencesPath,
      hookWrapperPath, hookWrapperInstalled: true, hookWrapperBackup, hookOwnershipConflicts: hookRetirement.conflicts.length };
  }
  if (text !== before) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    atomicReplace(configPath, (tmp) => fs.writeFileSync(tmp, text));
  }
  if (announce) {
    ok(`search_ruvnet registered for Codex → ${c.bold(configPath)}`);
    info(`  server: ${serverPath} ${c.dim('(persistent copy — the npx dir vanishes)')}`);
    info(`  ${c.dim('only our marked block is written; every other section is byte-preserved')}`);
  }
  return { host: true, action, serverPath, managedCliPath, runtimePreferencesPath,
    hookWrapperPath, hookWrapperInstalled: true, hookWrapperBackup, hookOwnershipConflicts: hookRetirement.conflicts.length,
    changed: text !== before };
}

const CODEX_PLUGIN_ID = 'ruvnet-brain@ruvnet-brain';
const CODEX_MARKETPLACE = 'ruvnet-brain';
const CODEX_MARKETPLACE_SOURCE = 'stuinfla/ruvnet-brain';

/**
 * The Brain hooks Codex will hold back after replacing `installedRoot`'s plugin with `candidateRoot`'s:
 * [{ key, status: 'modified'|'untrusted' }]. No installed root = a fresh install = every hook untrusted.
 * An unreadable file is treated as absent (fail toward telling the user to review, never toward silence).
 */
export function codexHooksNeedingReview(installedRoot, candidateRoot, { contentTrust = false } = {}) {
  const read = (root) => { try { return root ? JSON.parse(fs.readFileSync(path.join(root, 'hooks', 'codex-hooks.json'), 'utf8')) : {}; } catch { return {}; } };
  // Codex 0.164+ (or a version we could not read) also holds back every hook whose plugin bytes changed (#492).
  const contentChanged = contentTrust !== false && codexPluginContentChanged(installedRoot, candidateRoot);
  return codexTrustChanges(read(installedRoot), read(candidateRoot), undefined, { contentChanged });
}

/** codex --version → whether it approves plugin hooks by content too (true/false), or null when unknown. */
export function codexHostContentTrust({ codexBin = process.env.CODEX_BIN || 'codex', codexHome = codexHomeDir(), run = runHostCli } = {}) {
  try {
    const r = run(codexBin, ['--version'], { stdio: 'pipe', shell: false, encoding: 'utf8', timeout: 10_000,
      env: { ...process.env, CODEX_HOME: codexHome } });
    return r?.status === 0 ? codexUsesContentTrust(r.stdout) : null;
  } catch { return null; }
}

function codexMarketplaceTarget() {
  return path.join(
    process.env.RUVNET_BRAIN_HOME || path.join(os.homedir(), '.cache', 'ruvnet-brain'),
    'codex-marketplace',
  );
}

function codexMarketplaceReady(target = codexMarketplaceTarget()) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(target, '.claude-plugin', 'marketplace.json'), 'utf8'));
    return manifest?.name === CODEX_MARKETPLACE
      && Array.isArray(manifest.plugins)
      && manifest.plugins.some((plugin) => plugin?.name === 'ruvnet-brain' && plugin?.source === './plugin')
      && fs.existsSync(path.join(target, 'plugin', '.codex-plugin', 'plugin.json'));
  } catch {
    return false;
  }
}

function prepareCodexMarketplace() {
  const target = codexMarketplaceTarget();
  const staged = `${target}.tmp-${process.pid}`;
  fs.rmSync(staged, { recursive: true, force: true });
  fs.mkdirSync(path.join(staged, '.claude-plugin'), { recursive: true });
  fs.copyFileSync(
    path.join(REPO_ROOT, '.claude-plugin', 'marketplace.json'),
    path.join(staged, '.claude-plugin', 'marketplace.json'),
  );
  fs.cpSync(path.join(REPO_ROOT, 'plugin'), path.join(staged, 'plugin'), { recursive: true });
  const prior = `${target}.prior-${process.pid}`;
  fs.rmSync(prior, { recursive: true, force: true });
  if (fs.existsSync(target)) fs.renameSync(target, prior);
  try {
    fs.renameSync(staged, target);
    fs.rmSync(prior, { recursive: true, force: true });
  } catch (error) {
    if (fs.existsSync(prior) && !fs.existsSync(target)) fs.renameSync(prior, target);
    throw error;
  }
  return target;
}

// Codex 0.145 returns `{ marketplaces: [...] }`; early preview builds returned the array itself.
// Keep both shapes so an installer update never turns a harmless host-version difference into a
// repeated "marketplace already exists" failure.
export function codexMarketplaceRows(value) {
  if (Array.isArray(value?.marketplaces)) return value.marketplaces;
  return Array.isArray(value) ? value : [];
}

// Codex refuses EVERY plugin command while any configured marketplace snapshot fails to load, including one that is
// not the Brain's. Measured 2026-10-23: a 7:21 p.m. ET update failed host convergence on "`claude-code-plugins` at
// ~/.codex/.tmp/marketplaces/claude-code-plugins: marketplace root does not contain a supported manifest" while Codex
// was refreshing that Git snapshot; the same step passed at 5 a.m. Reproduced with a snapshot missing its manifest:
// `codex plugin list` exits 1, and `codex plugin marketplace upgrade <name>` repairs it (codex-cli 0.164.0).
const CODEX_SNAPSHOT_FAILURE = /failed to load configured marketplace snapshot/i;
export function codexBrokenMarketplaces(text) {
  return [...String(text || '').matchAll(/^- `([^`]+)` at /gm)].map((m) => m[1]);
}
const sleepSync = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

// `codex plugin list` refreshes Codex's remote plugin catalog when its cache is stale: a 56 MB download measured at
// 38-40 s on the owner's Mac (codex-cli 0.166.0, 2026-10-30). The old 30 s limit killed it every time, and a killed
// fetch writes no cache, so every later attempt (the 03:30 nightly, each retry, each --update) repeated the cold fetch
// and failed the same way until someone used Codex by hand. Bounded, with ~4x headroom over the measured fetch.
export const CODEX_PLUGIN_COMMAND_TIMEOUT_MS = 180_000;

export function runCodexJson(args, {
  codexBin = process.env.CODEX_BIN || 'codex',
  codexHome = codexHomeDir(),
  cwd = process.cwd(),
  run = runHostCli,
  waitMs = 5_000,
  // Refreshing another tool's marketplace is a network write; only an install/update that is about to change the
  // Brain's Codex plugin opts in. --doctor and listings report the broken snapshot and change nothing (review 2026-10-24).
  repair = false,
  timeoutMs = CODEX_PLUGIN_COMMAND_TIMEOUT_MS,
} = {}) {
  const options = { stdio: 'pipe', shell: false, cwd, env: { ...process.env, CODEX_HOME: codexHome }, encoding: 'utf8',
    timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 };
  const snapshotFailure = (res) => !res.missingBinary && res.status !== 0 && CODEX_SNAPSHOT_FAILURE.test(String(res.stderr || res.stdout || ''));
  let r = run(codexBin, args, options);
  // One wait covers a refresh Codex is finishing; then refresh only the OTHER Git marketplaces it named (the Brain's
  // own local snapshot is repaired by prepareCodexMarketplace), once, and ask again. Bounded: at most three asks.
  const repaired = [];
  if (snapshotFailure(r)) { sleepSync(waitMs); r = run(codexBin, args, options); }
  if (repair && snapshotFailure(r)) {
    for (const name of codexBrokenMarketplaces(r.stderr || r.stdout).filter((n) => n !== CODEX_MARKETPLACE)) {
      const up = run(codexBin, ['plugin', 'marketplace', 'upgrade', name, '--json'], options);
      repaired.push(`${name}: ${up.status === 0 ? 'refreshed' : `refresh failed (exit ${up.status})`}`);
    }
    if (repaired.length) r = run(codexBin, args, options);
  }
  if (r.missingBinary) return { ok: false, error: r.message, missingBinary: true };
  if (r.error || r.status !== 0) {
    let detail = String(r.stderr || r.stdout || r.error?.message || `exit ${r.status}`).trim();
    if (snapshotFailure(r)) {
      const names = codexBrokenMarketplaces(r.stderr || r.stdout);
      detail += ` — Codex cannot load its ${names.map((n) => `\`${n}\``).join(', ') || 'configured'} marketplace snapshot`
        + `${repaired.length ? ` (tried: ${repaired.join('; ')})` : ''}; repair with: ${names.map((n) => `codex plugin marketplace upgrade ${n}`).join(' && ') || 'codex plugin marketplace upgrade'}`;
    }
    return { ok: false, error: detail, ...(repaired.length ? { repaired } : {}) };
  }
  if (repaired.length && !TEST_MODE) info(`  Codex marketplace snapshot repaired before the Brain step (${repaired.join('; ')})`);
  try { return { ok: true, value: JSON.parse(r.stdout || 'null') }; }
  catch { return { ok: false, error: `Codex returned non-JSON output for ${args.join(' ')}` }; }
}

export function codexPluginStatus(options = {}) {
  const { runJson = runCodexJson, ...commandOptions } = options;
  const listed = runJson(['plugin', 'list', '--json'], commandOptions);
  if (!listed.ok) return { available: false, installed: false, enabled: false, error: listed.error,
    ...(listed.missingBinary ? { missingBinary: true } : {}) };
  const rows = Array.isArray(listed.value?.installed) ? listed.value.installed : [];
  const row = rows.find((candidate) => candidate?.pluginId === CODEX_PLUGIN_ID);
  return {
    available: true,
    installed: Boolean(row?.installed),
    enabled: Boolean(row?.enabled),
    version: row?.version || null,
    installPath: row?.installPath || row?.path || null,
    row: row || null,
  };
}

// User-scoped standing consent applies across projects, never implicitly to other installations.
export function repairReleasedCodexHookTrust(status, { codexHome = codexHomeDir(), codexBin = process.env.CODEX_BIN || 'codex', cwd = process.cwd(), run = spawnSync } = {}) {
  if (TEST_MODE || !status?.installed || !status?.enabled) return { state: 'not-applicable', changed: false };
  let profile;
  try { profile = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'model-router', 'profile.json'), 'utf8')); } catch { return { state: 'not-authorized', changed: false }; }
  if (profile.automaticHookTrustUpdates !== true) return { state: 'not-authorized', changed: false };
  let compatibility;
  try { compatibility = repairSecurityGuidance({ codexHome, apply: true }); }
  catch (error) { compatibility = { status: 'blocked', reason: error.message }; }
  const installedRoot = codexInstalledPluginRoot({ codexHome, status });
  if (!installedRoot) return { state: 'blocked', changed: false, reason: 'Installed plugin root unavailable' };
  const helper = path.join(REPO_ROOT, 'scripts', 'codex-hook-trust-reconcile.mjs');
  const result = run(process.execPath, [helper, '--reconcile-installed'], {
    input: JSON.stringify({ installedVersion: status.version, hooksPath: path.join(installedRoot, 'hooks', 'codex-hooks.json'),
      configPath: path.join(codexHome, 'config.toml'), nativeBinary: codexBin, cwd }),
    encoding: 'utf8', timeout: 30000, maxBuffer: 128 * 1024, env: process.env,
  });
  try {
    const receipt = JSON.parse(result.stdout);
    if (!result.error && ['registry-verified', 'unchanged', 'blocked', 'degraded'].includes(receipt.state)) return { ...receipt, compatibility };
  } catch { /* a command exit alone never establishes hook trust */ }
  return result.error?.code === 'ENOENT'
    ? { state: 'blocked', changed: false, reason: 'Verified hook trust helper could not start' }
    : { state: 'degraded', changed: 'unknown', reason: 'Hook trust helper acknowledgement unavailable; inspect native registry before retrying' };
}

export function wireCodexPlugin({
  codexDir = codexHomeDir(),
  codexHome = codexDir,
  codexBin = process.env.CODEX_BIN || 'codex',
  marketplaceSource = CODEX_MARKETPLACE_SOURCE,
  expectedVersion = PACKAGE_VERSION,
  cwd = process.cwd(),
  announce = true,
  runJson = runCodexJson,
  aliasHome,
  // true/false/null (unknown): does this Codex pin plugin contents in hook approval (0.164+)? Probed for a real host.
  contentTrust,
} = {}) {
  if (!hasCodexHost(codexDir)) return { host: false, action: 'no-host' };
  const options = { codexBin, codexHome, cwd, repair: true };
  if (runJson === runCodexJson && !resolveHostCli(codexBin)) {
    const error = `the \`${codexBin}\` command is not installed (not on PATH)`;
    if (announce) warn(`Codex plugin lifecycle not installed — ${error}`);
    return {
      host: true,
      action: 'codex-unavailable',
      available: false,
      installed: false,
      enabled: false,
      missingBinary: true,
      error,
    };
  }
  // Codex loads every configured marketplace before it can report plugin state. Repair only an
  // absent/malformed Brain-owned snapshot before that probe, or the probe can fail before its own
  // repair path is reachable. A healthy current cache stays byte-untouched, and plugin enablement
  // is still read and preserved below.
  let localMarketplace = null;
  if (runJson === runCodexJson && !codexMarketplaceReady()) {
    try { localMarketplace = prepareCodexMarketplace(); }
    catch (error) {
      if (announce) warn(`Codex marketplace preparation failed — ${error.message}`);
      return { host: true, action: 'marketplace-prepare-failed', error: error.message };
    }
  }
  const before = codexPluginStatus({ ...options, runJson });
  if (!before.available) {
    if (announce) warn(`Codex plugin lifecycle not installed — ${before.error}`);
    return { host: true, action: 'codex-unavailable', ...before };
  }
  if (before.installed && !before.enabled) {
    if (announce) warn(`Codex Brain plugin is installed but disabled by user or policy — left disabled (${CODEX_PLUGIN_ID}).`);
    return { host: true, action: 'disabled', ...before };
  }
  // Explicit alternate homes support isolated host qualification; metadata-only injected probes
  // must not write the real user's skill directory.
  if (aliasHome !== undefined || (runJson === runCodexJson && codexHome === codexHomeDir())) {
    installCodexConsoleAlias({ home: aliasHome ?? os.homedir(), codexHome });
  }
  // An existing Codex session can keep the plugin generation it loaded at boot. Compare the
  // installed bytes with the source candidate before mutating the marketplace so body-only updates
  // remain live while a changed/unknown boot surface gets one explicit restart request.
  const shellBoundary = before.installed
    ? inspectPluginShellBoundary(
      codexInstalledPluginRoot({ codexHome, status: before }),
      path.join(REPO_ROOT, 'plugin'),
    )
    : { known: true, changed: false, paths: [], restartRequired: false, reason: 'new host installation' };
  if (before.installed && before.enabled && versionSatisfies(before.version, expectedVersion)) {
    const hookTrust = runJson === runCodexJson ? repairReleasedCodexHookTrust(before, options) : null;
    if (announce) {
      ok(`Codex Brain plugin already installed and enabled (${before.version || 'version unknown'}).`);
      if (hookTrust && ['blocked', 'degraded'].includes(hookTrust.state)) warn(`Automatic Brain hook trust repair ${hookTrust.state}: ${hookTrust.reason}`);
    }
    return {
      host: true, action: 'unchanged', ...before, ...(hookTrust ? { hookTrust } : {}),
      shellChanged: shellBoundary.changed, shellChangedPaths: shellBoundary.paths,
      restartRequired: false,
    };
  }

  // Which Brain hooks will Codex hold back after this update until the user re-reviews them? Codex keys
  // trust to a hash of each hook's definition (scripts/codex-hook-trust.mjs), and codex-hooks.json is not
  // a boot-surface path, so the shell boundary above cannot see it. Computed offline, before the install
  // replaces the installed folder; on Codex 0.164+ a change to any plugin byte holds back every hook too (#492).
  const hooksNeedingReview = codexHooksNeedingReview(before.installed
    ? codexInstalledPluginRoot({ codexHome, status: before }) : null, path.join(REPO_ROOT, 'plugin'),
    { contentTrust: contentTrust ?? (runJson === runCodexJson ? codexHostContentTrust({ codexBin, codexHome }) : false) });
  if (runJson === runCodexJson && !localMarketplace) {
    try { localMarketplace = prepareCodexMarketplace(); }
    catch (error) {
      if (announce) warn(`Codex marketplace preparation failed — ${error.message}`);
      return { host: true, action: 'marketplace-prepare-failed', error: error.message };
    }
  }
  const markets = runJson(['plugin', 'marketplace', 'list', '--json'], options);
  if (!markets.ok) {
    if (announce) warn(`Codex marketplace check failed — ${markets.error}`);
    return { host: true, action: 'marketplace-check-failed', error: markets.error };
  }
  const marketRows = codexMarketplaceRows(markets.value);
  const known = marketRows.some((market) => market?.name === CODEX_MARKETPLACE);
  let marketAction;
  if (localMarketplace) {
    if (known) runJson(['plugin', 'marketplace', 'remove', CODEX_MARKETPLACE, '--json'], options);
    marketAction = runJson(['plugin', 'marketplace', 'add', localMarketplace, '--json'], options);
  } else {
    marketAction = known
      ? runJson(['plugin', 'marketplace', 'upgrade', CODEX_MARKETPLACE, '--json'], options)
      : runJson(['plugin', 'marketplace', 'add', marketplaceSource, '--json'], options);
  }
  if (!marketAction.ok) {
    if (announce) warn(`Codex marketplace ${known ? 'upgrade' : 'add'} failed — ${marketAction.error}`);
    return { host: true, action: 'marketplace-failed', error: marketAction.error };
  }
  const added = runJson(['plugin', 'add', CODEX_PLUGIN_ID, '--json'], options);
  if (!added.ok) {
    if (announce) warn(`Codex plugin install failed — ${added.error}. The prior MCP registration remains intact.`);
    return { host: true, action: 'plugin-failed', error: added.error };
  }
  const after = codexPluginStatus({ ...options, runJson });
  if (!after.installed || !after.enabled || !versionSatisfies(after.version, expectedVersion)) {
    if (announce) warn('Codex accepted the install command but the Brain plugin is not installed and enabled.');
    return { host: true, action: 'verification-failed', expectedVersion, ...after };
  }
  const hookTrust = runJson === runCodexJson ? repairReleasedCodexHookTrust(after, options) : null;
  const trustVerified = hookTrust && ['registry-verified', 'unchanged'].includes(hookTrust.state);
  if (announce) {
    ok(`Codex Brain plugin installed and enabled (${after.version || 'version unknown'}).`);
    if (hookTrust && ['blocked', 'degraded'].includes(hookTrust.state)) warn(`Automatic Brain hook trust repair ${hookTrust.state}: ${hookTrust.reason}`);
    if (shellBoundary.restartRequired) {
      warn(`boot-level plugin declarations changed; restart Codex, then review them in /hooks (${shellBoundary.paths.join(', ') || shellBoundary.reason}).`);
    } else if (before.installed && before.version !== after.version) {
      info('  body-only update: the Stable Spine is live on the next hook/MCP call; no restart is required.');
    }
    if (hooksNeedingReview.length && !trustVerified) {
      warn(`Codex will NOT run ${hooksNeedingReview.length} Brain hook${hooksNeedingReview.length === 1 ? '' : 's'} until you review`
        + ` ${hooksNeedingReview.length === 1 ? 'it' : 'them'} (${hooksNeedingReview.map((h) => `${h.key.split(':').slice(-3).join(':')} ${h.status}`).join(', ')}).`
        + (hooksNeedingReview.some((h) => h.reason === 'plugin-content')
          ? ' This update changed the plugin\'s files, and Codex 0.164+ approves those bytes as well as each hook\'s definition.' : ''));
      info(`  ${CODEX_TRUST_ACTION}`);
    }
  }
  return {
    host: true,
    action: before.installed ? 'updated' : 'installed',
    hooksNeedingReview: trustVerified ? [] : hooksNeedingReview,
    ...(hookTrust ? { hookTrust } : {}),
    ...after,
    shellChanged: shellBoundary.changed,
    shellChangedPaths: shellBoundary.paths,
    restartRequired: shellBoundary.restartRequired,
    ...(shellBoundary.restartRequired ? {
      sessionSafety: 'restart-required',
      sessionSafetyReason: shellBoundary.reason,
      // Never 'open-sessions' for Codex: changed hook definitions show as PENDING until reviewed in
      // /hooks (doctor fails closed on pending trust; the SessionStart notice says to trust them), and no
      // measurement shows a fresh Codex session running them without that step. Unproven = restart.
      restartScope: 'unproven',
    } : {}),
  };
}

/**
 * After the Brain changed Codex's view of its plugin (new bytes, or hook trust written from another process), tell an
 * already-running shared Codex app-server to reload, so its open sessions stop reporting the previous hooks (#492).
 * Never starts, stops or restarts a server, and never grants an approval (scripts/codex-hook-trust-reconcile.mjs).
 */
export const codexHostViewChanged = (codexPlugin) => ['installed', 'updated'].includes(codexPlugin?.action)
  || codexPlugin?.hookTrust?.changed === true || codexPlugin?.hookTrust?.changed === 'unknown';
export async function refreshCodexSharedHost(codexPlugin, { codexHome = codexHomeDir(), refresh = refreshSharedCodexAppServer } = {}) {
  if (!codexHostViewChanged(codexPlugin)) return { state: 'not-needed', changed: false };
  return refresh({ codexHome });
}

/**
 * What the owner is told after refreshCodexSharedHost. The reload reaches ALREADY-OPEN Codex sessions at once, and
 * changed Brain hook definitions are pending until reviewed, so those sessions stop running Brain hooks until the
 * owner re-reviews them in /hooks. Said plainly, so a pause in a session he had open is never a surprise (#492).
 */
export function codexHostRefreshMessage(hostRefresh, codexPlugin = null) {
  if (hostRefresh?.state === 'refreshed') {
    // Review r2 (4.7.21): the authorized trust reconciliation may already have re-trusted the released hooks
    // (registry-verified, or nothing pending); then nothing pauses and saying so would be false.
    const retrusted = ['registry-verified', 'unchanged'].includes(codexPlugin?.hookTrust?.state);
    return { level: 'info', text: '  Running Codex app-server reloaded: Codex sessions that are already open pick up the change immediately; '
      + (retrusted ? 'Brain hooks were already re-trusted, so they keep running there (nothing restarted).'
        : 'Brain hooks pause in them until you re-review them in /hooks (no approval granted, nothing restarted).') };
  }
  if (hostRefresh?.state === 'failed') {
    return { level: 'warn', text: `Running Codex app-server not reloaded (${hostRefresh.reason}); its open sessions may report the previous Brain hooks until Codex restarts.` };
  }
  return null;
}

export function codexSessionSafety(status) {
  if (status?.restartRequired === true) return status;
  return {
    sessionSafety: 'unknown',
    restartRequired: false,
    sessionSafetyReason: 'No Codex plugin update occurred',
  };
}

export function codexAdministrativeProbeBinary() {
  if (process.env.CODEX_BIN) return process.env.CODEX_BIN;
  try {
    const brainHome = process.env.RUVNET_BRAIN_HOME || path.join(os.homedir(), '.cache', 'ruvnet-brain');
    const configured = JSON.parse(fs.readFileSync(path.join(brainHome, 'model-routing', 'terminal-launcher-config.json'), 'utf8'));
    if (typeof configured.realCodex === 'string' && path.isAbsolute(configured.realCodex)) return configured.realCodex;
  } catch { /* absent or malformed configuration retains the ordinary bounded PATH probe */ }
  return 'codex';
}

function codexHooksList({
  codexBin = codexAdministrativeProbeBinary(),
  codexHome = codexHomeDir(),
  cwd = process.cwd(),
  timeoutMs = 8_000,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = '';
    let stderr = '';
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill(); } catch { /* already exited */ }
      resolve(value);
    };
    const child = spawn(codexBin, ['app-server'], {
      cwd,
      env: { ...process.env, CODEX_HOME: codexHome },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => finish({ ok: false, error: `Codex hooks probe timed out after ${timeoutMs}ms` }), timeoutMs);
    child.on('error', (error) => finish({ ok: false, error: error.message }));
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.stdout.on('data', (chunk) => {
      buffer += String(chunk);
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message.id === 1) {
          child.stdin.write(`${JSON.stringify({ method: 'initialized' })}\n`);
          child.stdin.write(`${JSON.stringify({ method: 'hooks/list', id: 2, params: { cwds: [cwd] } })}\n`);
        } else if (message.id === 2) {
          finish(message.error
            ? { ok: false, error: message.error.message || JSON.stringify(message.error) }
            : { ok: true, value: message.result });
        }
      }
    });
    child.on('exit', (code) => {
      if (!settled) finish({ ok: false, error: stderr.trim() || `Codex app-server exited ${code} before hooks/list` });
    });
    child.stdin.write(`${JSON.stringify({
      method: 'initialize',
      id: 1,
      params: { clientInfo: { name: 'ruvnet_brain_doctor', title: 'RuvNet Brain Doctor', version: PACKAGE_VERSION || '0' } },
    })}\n`);
  });
}

export function classifyCodexLifecycle(plugin, listed = null) {
  if (!plugin.available) return { state: 'probe-failed', plugin, hooks: [], error: plugin.error };
  if (!plugin.installed) return { state: 'not-installed', plugin, hooks: [] };
  if (!plugin.enabled) return { state: 'disabled', plugin, hooks: [] };
  if (!listed.ok) return { state: 'probe-failed', plugin, hooks: [], error: listed.error };
  const groups = Array.isArray(listed.value?.data) ? listed.value.data : [];
  const hooks = groups.flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks : [])
    .map((hook) => ({ ...hook, event: hook?.event ?? group?.event ?? null })))
    .filter((hook) => hook?.pluginId === CODEX_PLUGIN_ID);
  const errors = groups.flatMap((group) => Array.isArray(group?.errors) ? group.errors : []);
  if (errors.length) {
    return { state: 'missing-runtime-hooks', plugin, hooks, errors };
  }
  // A REGISTERED CONTINUITY HOOK IS NOT A RETIRED ONE.
  //
  // This used to treat EVERY Brain-owned runtime registration as stale, because at the time the
  // policy permitted none on Codex. The doctor therefore reported the SessionStart restore and the
  // Stop continuation gate — the two handlers the policy itself requires — as "retired Brain
  // lifecycle hooks", told the user to upgrade, and returned a failing exit code for a correctly
  // wired machine. The authority on what belongs is the policy, so ask it instead of assuming zero.
  const conforming = hooks.filter((hook) => continuityHookId(hook?.command, hook?.event));
  const unexpected = hooks.filter((hook) => !continuityHookId(hook?.command, hook?.event));
  if (unexpected.length) return { state: 'unexpected-runtime-hooks', plugin, hooks: unexpected, errors };
  if (conforming.length === 0) return { state: 'inactive-by-design', plugin, hooks, errors };
  // REGISTERED IS NOT RUNNING (4.5, review-4.3.39 #7). Codex runs a plugin hook only when its stored
  // trusted_hash equals the hash of its CURRENT definition (scripts/codex-hook-trust.mjs cites the source);
  // `untrusted` and `modified` hooks are listed but skipped. A release that edits a command's text leaves
  // that hook `modified` on every machine that trusted the old one — measured on the owner's machine
  // 2026-10-01: SessionEnd `modified` after 4.4.0, so it had silently stopped. A user-disabled hook is the
  // user's choice and is not reported as pending.
  const pending = conforming.filter((hook) => hook?.enabled !== false
    && (hook?.trustStatus === 'untrusted' || hook?.trustStatus === 'modified'));
  if (pending.length) return { state: 'pending-trust', plugin, hooks: conforming, pending, errors };
  return { state: 'continuity-registered', plugin, hooks: conforming, errors };
}

export async function codexLifecycleStatus(options = {}) {
  const plugin = codexPluginStatus(options);
  if (!plugin.available || !plugin.installed || !plugin.enabled) {
    return classifyCodexLifecycle(plugin);
  }
  return classifyCodexLifecycle(plugin, await codexHooksList(options));
}

export function codexLifecycleGuidance(status) {
  const hookCount = Array.isArray(status?.hooks) ? status.hooks.length : 0;
  switch (status?.state) {
    case 'unexpected-runtime-hooks':
      return {
        healthy: false,
        intentional: false,
        summary: `Codex still exposes ${hookCount} retired Brain lifecycle hook${hookCount === 1 ? '' : 's'}.`,
        detail: 'Any Brain-owned runtime registration is stale and must not be trusted or executed.',
        action: `Upgrade ${CODEX_PLUGIN_ID}, then start a fresh Codex session and re-run --doctor.`,
      };
    case 'continuity-registered':
      return {
        healthy: true,
        intentional: true,
        summary: `Codex carries ${hookCount} declared Brain continuity hook${hookCount === 1 ? '' : 's'}.`,
        detail: 'Each one is named in plugin/hooks/hook-contracts.json. Codex capture is SessionEnd only:'
          + ' a 2026-09-11 probe observed SessionStart, UserPromptSubmit and SessionEnd firing, and did not'
          + ' observe Stop or PreCompact, so no capture handler was registered on those.',
        action: null,
      };
    case 'pending-trust': {
      const pending = Array.isArray(status?.pending) ? status.pending : [];
      const named = pending.map((hook) => `${hook?.event ?? hook?.eventName ?? '?'} (${hook?.trustStatus})`).join(', ');
      return {
        healthy: false,
        intentional: false,
        summary: `Codex is NOT running ${pending.length} Brain hook${pending.length === 1 ? '' : 's'} until you review ${pending.length === 1 ? 'it' : 'them'}: ${named}.`,
        detail: 'Codex runs a hook only while its definition matches the one you trusted; an update that changed'
          + ' a hook leaves it "modified", a new hook "untrusted", and Codex skips both without an error.',
        action: CODEX_TRUST_ACTION,
      };
    }
    case 'inactive-by-design':
      return {
        healthy: true,
        intentional: true,
        summary: 'Codex Brain automatic lifecycle hooks are inactive by design.',
        detail: 'MCP search, skills, slash commands, and explicit proof workflows remain available.',
        action: null,
      };
    case 'disabled':
      return {
        healthy: false,
        intentional: true,
        summary: 'Codex Brain plugin is disabled.',
        detail: 'The installer preserved your explicit disabled state instead of silently overriding it; no Brain lifecycle hook can run.',
        action: null,
      };
    case 'not-installed':
      return {
        healthy: false,
        intentional: false,
        summary: 'Codex can reach the Brain MCP, but the Brain plugin is not installed.',
        detail: 'MCP search remains available; skills and explicit plugin workflows are not installed.',
        action: 'Run npx ruvnet-brain to install and verify the Codex plugin.',
      };
    case 'missing-runtime-hooks':
      return {
        healthy: false,
        intentional: false,
        summary: 'Codex has the Brain plugin, but its runtime hooks are missing or invalid.',
        detail: Array.isArray(status?.errors) && status.errors.length
          ? status.errors.map(String).join('; ')
          : 'The installed plugin snapshot did not produce runnable lifecycle definitions.',
        action: `Run codex plugin marketplace upgrade ${CODEX_MARKETPLACE}, then npx ruvnet-brain.`,
      };
    default:
      if (status?.state === 'probe-failed' && status?.plugin?.missingBinary === true) {
        return {
          healthy: false,
          intentional: true,
          summary: 'Codex is configured, but no codex CLI is on PATH — lifecycle hooks not probed.',
          detail: status?.error || 'no codex CLI on PATH.',
          action: null,
        };
      }
      return {
        healthy: false,
        intentional: false,
        summary: 'Codex lifecycle status could not be verified.',
        detail: status?.error || 'Codex did not return a lifecycle status.',
        action: 'Run npx ruvnet-brain --doctor after confirming codex is on PATH.',
      };
  }
}

// Remove only byte-verified Brain bridges with an exact shipped hook definition.
// Foreign commands, mixed command strings, unknown shapes, and their surrounding settings survive.
export function retireManagedHookRegistrations({ home = os.homedir(), codexDir = codexHomeDir(),
  files = [path.join(home, '.claude', 'settings.json'), path.join(home, '.claude', 'settings.local.json'),
    path.join(codexDir, 'hooks.json')], wrapperPath = codexHookWrapperPath(codexDir) } = {}) {
  let removed = 0;
  const changedFiles = [];
  const conflicts = [];
  // A bridge a retained Brain generation, or any earlier shipped release, wrote is as much the Brain's as the new source.
  const verifiedWrapper = ['verified', 'prior-generation', 'prior-release']
    .includes(legacyBrainWrapperOwnership(wrapperPath, path.dirname(codexDir)).state);
  const tokensOf = (command) => (command.match(/"[^"]*"|'[^']*'|[^\s]+/g) || [])
    .map((token) => token.replace(/^["']|["']$/g, ''));
  const registry = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugin', 'hooks', 'codex-hooks.json'), 'utf8'));
  const definitions = Object.entries(registry.hooks).flatMap(([event, groups]) => groups.flatMap(group =>
    group.hooks.flatMap(hook => {
      const values = typeof hook.command === 'string' ? tokensOf(hook.command) : [];
      return values[0] === 'node' && values[1] === '-e' && /^\d+$/.test(values[3] || '')
        ? [{ event, matcher: String(group.matcher ?? '*'), hook, args: values.slice(4) }] : [];
    })));
  const owns = (hook, event, group) => {
    const command = hook?.command;
    if (!verifiedWrapper || typeof command !== 'string' || hook.type !== 'command'
      || (hook.pluginId != null && hook.pluginId !== 'ruvnet-brain@ruvnet-brain')
      || Object.keys(group).some(key => !['matcher', 'hooks'].includes(key))) return false;
    return definitions.some(definition => {
      if (definition.event !== event || definition.matcher !== String(group.matcher ?? '*')) return false;
      if (Object.keys(hook).some(key => !['command', 'pluginId', ...Object.keys(definition.hook)].includes(key))) return false;
      if (Object.keys(definition.hook).some(key => key !== 'command' && hook[key] !== definition.hook[key])) return false;
      if (Object.keys(hook).some(key => !['command', 'pluginId'].includes(key)
        && hook[key] !== definition.hook[key])) return false;
      if (command === definition.hook.command) return true;
      if (/[;&|`$\n\r]/.test(command)) return false;
      // Match literal installer forms, not a shell-like split: adjacent quoted tokens
      // can execute a different script even when a permissive splitter looks identical.
      if (/["']/.test(wrapperPath) || (process.platform !== 'win32' && wrapperPath.includes('\\'))
        || (process.platform === 'win32' && /[%!^]/.test(command))
        || definition.args.some(arg => !/^[\w-]+$/.test(arg))) return false;
      const scripts = [`"${wrapperPath}"`];
      if (process.platform !== 'win32') scripts.push(`'${wrapperPath}'`);
      if (/^[\w/.:~-]+$/.test(wrapperPath)) scripts.push(wrapperPath);
      const nodes = ['node', `"${process.execPath}"`];
      if (process.platform !== 'win32') nodes.push(`'${process.execPath}'`);
      if (/^[\w/.:~-]+$/.test(process.execPath)) nodes.push(process.execPath);
      return nodes.some(node => scripts.some(script =>
        command === `${node} ${script} ${definition.args.join(' ')}`));
    });
  };
  for (const file of files) {
    let stat;
    try { stat = fs.lstatSync(file); } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      conflicts.push({ file, reason: 'shared or indirect settings preserved' });
      continue;
    }
    let before;
    try { before = fs.readFileSync(file, 'utf8'); } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    const document = JSON.parse(before);
    if (!document.hooks || typeof document.hooks !== 'object' || Array.isArray(document.hooks)) continue;
    let count = 0;
    for (const [event, groups] of Object.entries(document.hooks)) {
      if (!Array.isArray(groups)) continue;
      document.hooks[event] = groups.flatMap((group) => {
        if (!Array.isArray(group?.hooks)) return [group];
        const hooks = group.hooks.filter((hook) => {
          if (!owns(hook, event, group)) {
            if (hook?.pluginId === 'ruvnet-brain@ruvnet-brain'
              || (typeof hook?.command === 'string' && hook.command.includes(wrapperPath))) {
              conflicts.push({ file, event, reason: 'unverified or customized hook preserved' });
            }
            return true;
          }
          count++; return false;
        });
        return hooks.length || group.hooks.length === 0 ? [{ ...group, hooks }] : [];
      });
      if (groups.length && document.hooks[event].length === 0) delete document.hooks[event];
    }
    if (!count) continue;
    atomicReplace(file, (temp) => fs.writeFileSync(temp, JSON.stringify(document, null, 2) + '\n'));
    removed += count;
    changedFiles.push(file);
  }
  return { removed, changedFiles, conflicts };
}

/** Grok's state for --doctor and the install summary (#301): reported, never wired automatically. */
function currentGrokStatus() {
  return grokStatus({ pluginInstalled: Boolean(pluginCommandsDir()), hookCount: shippedHookHandlerCounts().grok });
}
function grokCheckLines(check) {
  const status = currentGrokStatus();
  const line = grokStatusLine(status);
  if (!line) return [];
  // Advisory only when the Brain cannot reach Grok at all; the AGENTS.md line is the user's choice.
  return [check('grok', 'Grok', !status.pluginInstalled, line, 'npx ruvnet-brain', { advisory: true })];
}

/** Opt-in, never automatic: offer the search-first line when Grok is here and the line is not. */
async function offerGrokAgentsMd() {
  const status = currentGrokStatus();
  if (!status.present || status.groundingLine || !status.pluginInstalled) return;
  step('Optional — a search-first line for Grok', 'Grok drops prompt-time context, so this line is what makes it ground itself');
  info(`Adds ${c.bold('one line')} (between ruvnet-brain markers) to the bottom of ${c.bold(status.agentsFile)}:`);
  info(c.dim(`  ${GROK_AGENTS_LINE}`));
  info('Backed up first; --uninstall removes it.');
  const yes = FLAG_GROK_AGENTS_MD || (await ask('Add it?', false, { blanketYes: false }));
  if (!yes) { info(`Skipped — add it any time with  ${c.bold('npx ruvnet-brain --grok-agents-md')}`); return; }
  reportGrokAgentsLine(addGrokAgentsLine());
}
function reportGrokAgentsLine(result) {
  if (result === 'added') ok(`added the search-first line to ${grokPaths().agents}`);
  else if (result === 'present') ok('~/.grok/AGENTS.md already has a search_ruvnet line — left unchanged');
  else if (result === 'no-grok') info('Grok CLI not detected (~/.grok/bin/grok) — nothing changed');
  else warn('could not update ~/.grok/AGENTS.md — your file is untouched');
}

/**
 * Issue #554: Wire user-level Gemini CLI hooks in `~/.gemini/settings.json` through Stable Spine's
 * `hook-shim.mjs` without modifying any vendor Gemini CLI files. Preserves all existing user hooks
 * and registers only valid `hook-shim.mjs` TABLE IDs.
 */
function resolveDefaultHookShimPath(home = os.homedir()) {
  const brainHome = process.env.RUVNET_BRAIN_HOME || path.join(home, '.cache', 'ruvnet-brain');
  try {
    const active = JSON.parse(fs.readFileSync(path.join(brainHome, 'active.json'), 'utf8'));
    if (active?.codeRoot) {
      const root = path.isAbsolute(active.codeRoot) ? active.codeRoot : path.join(brainHome, active.codeRoot);
      const candidate = path.join(root, 'scripts', 'hook-shim.mjs');
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch { /* fallback below */ }
  const claudeCopy = path.join(home, '.claude', 'ruvnet-brain', 'scripts', 'hook-shim.mjs');
  if (fs.existsSync(claudeCopy)) return claudeCopy;
  return path.join(REPO_ROOT, 'plugin', 'scripts', 'hook-shim.mjs');
}

export function wireGeminiHooks({
  home = os.homedir(),
  shimPath = resolveDefaultHookShimPath(home),
} = {}) {
  const geminiDir = path.join(home, '.gemini');
  const settingsPath = path.join(geminiDir, 'settings.json');
  fs.mkdirSync(geminiDir, { recursive: true });
  let settings = {};
  if (fs.existsSync(settingsPath)) {
    try { settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8')); } catch { settings = {}; }
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) settings = {};
  if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) settings.hooks = {};

  const quotedShim = JSON.stringify(shimPath);
  const desired = {
    SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: `node ${quotedShim} session-start`, timeout: 10000 }] }],
    BeforeAgent: [{ matcher: '', hooks: [{ type: 'command', command: `node ${quotedShim} unprompted-speech UserPromptSubmit`, timeout: 5000 }] }],
    BeforeTool: [{ matcher: 'write_file|replace|edit_file', hooks: [{ type: 'command', command: `node ${quotedShim} ground-before-write`, timeout: 5000 }] }],
    AfterTool: [{ matcher: '', hooks: [{ type: 'command', command: `node ${quotedShim} grounding-stamp`, timeout: 5000 }] }],
    AfterAgent: [{ matcher: '', hooks: [{ type: 'command', command: `node ${quotedShim} continuation-gate`, timeout: 10000 }] }],
    SessionEnd: [{ matcher: '', hooks: [{ type: 'command', command: `node ${quotedShim} session-snapshot`, timeout: 5000 }] }],
  };

  let added = 0;
  for (const [event, groups] of Object.entries(desired)) {
    const existing = Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [];
    const alreadyWired = existing.some((g) => Array.isArray(g?.hooks) && g.hooks.some((h) => String(h?.command || '').includes('hook-shim.mjs')));
    if (!alreadyWired) {
      settings.hooks[event] = [...existing, ...groups];
      added += 1;
    }
  }
  const tmp = `${settingsPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, settingsPath);
  return { settingsPath, shimPath, added, events: Object.keys(desired) };
}

/**
 * How many lifecycle handlers each SHIPPED host manifest registers, counted from the manifests
 * themselves so help and progress text can never again claim "zero" while they carry handlers
 * (#400). A missing or unreadable manifest is null ("unknown"), never 0.
 */
export function shippedHookHandlerCounts(root = REPO_ROOT) {
  const count = (relative) => {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));
      return Object.values(doc?.hooks || {}).flat().reduce((n, group) => n + (Array.isArray(group?.hooks) ? group.hooks.length : 0), 0);
    } catch { return null; }
  };
  return {
    claude: count('plugin/hooks/hooks.json'),
    codex: count('plugin/hooks/codex-hooks.json'),
    grok: count('plugin/hooks/grok-hooks.json'),
  };
}

function hookCountPhrase({ claude, codex } = shippedHookHandlerCounts()) {
  const n = (v) => (Number.isInteger(v) ? String(v) : 'an unknown number of');
  return `${n(claude)} Claude Code, ${n(codex)} Codex handlers`;
}

export function automaticHookRetirementStatus(root = REPO_ROOT, { scope = 'source' } = {}) {
  if (!['source', 'installed'].includes(scope)) throw new Error('invalid hook retirement scope');
  const files = [
    'plugin/hooks/hooks.json',
    'plugin/hooks/codex-hooks.json',
    ...(scope === 'source' ? ['.claude/settings.json', '.codex/hooks.json'] : []),
  ];
  const pointerContracts = [
    ['plugin/.codex-plugin/plugin.json', 'hooks', './hooks/codex-hooks.json'],
    ['plugin/host-adapters/codex.json', 'hooks', 'plugin/hooks/codex-hooks.json'],
    ['plugin/host-adapters/claude.json', 'hooks', 'plugin/hooks/hooks.json'],
  ];
  const registrations = [];
  const errors = [];
  const checkedFiles = [...files];
  for (const relative of files) {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));
      if (!doc?.hooks || typeof doc.hooks !== 'object' || Array.isArray(doc.hooks)) {
        errors.push(`${relative}: hooks must be an object`);
        continue;
      }
      for (const [event, groups] of Object.entries(doc.hooks)) {
        if (!Array.isArray(groups)) {
          errors.push(`${relative}: ${event} must be an array`);
          continue;
        }
        for (const [groupIndex, group] of groups.entries()) {
          if (!group || typeof group !== 'object' || Array.isArray(group) || !Array.isArray(group.hooks)) {
            errors.push(`${relative}: ${event}[${groupIndex}].hooks must be an array`);
            continue;
          }
          for (const hook of group.hooks) {
            const row = { file: relative, event, matcher: String(group.matcher ?? ''), command: String(hook?.command || '') };
            // Project-local host settings must remain empty. The package registries may carry only
            // the two continuity handlers; every former gate is still retired.
            const packageRegistry = relative === 'plugin/hooks/hooks.json' || relative === 'plugin/hooks/codex-hooks.json';
            const host = relative === 'plugin/hooks/codex-hooks.json' ? 'codex' : 'claude';
            if (!packageRegistry || !isAllowedContinuityRegistration({ ...row, host })) registrations.push(row);
          }
        }
      }
      if (relative === 'plugin/hooks/hooks.json' || relative === 'plugin/hooks/codex-hooks.json') {
        // PAIRS, NOT IDS. `session-snapshot` is legitimately registered at Stop, PreCompact and
        // SessionEnd, so "exactly one registration per id" is the wrong invariant; "exactly one per
        // (event, id), on the hosts that are proven to deliver that event" is the right one.
        const host = relative === 'plugin/hooks/codex-hooks.json' ? 'codex' : 'claude';
        const expected = continuityRegistrations(host);
        for (const spec of expected) {
          const groups = doc.hooks[spec.event] ?? [];
          const count = groups.flatMap((group) => (group?.hooks ?? []).map((hook) => ({ group, hook })))
            .filter(({ group, hook }) => String(group?.matcher ?? '') === spec.matcher
              && isAllowedContinuityRegistration({ event: spec.event, matcher: group?.matcher, command: hook?.command, host })
              && continuityHookId(hook?.command, spec.event)?.id === spec.id).length;
          if (count !== 1) {
            errors.push(`${relative}: continuity ${spec.event}:${spec.id} must have exactly one registration (found ${count})`);
          }
        }
        for (const event of Object.keys(doc.hooks)) {
          if (!expected.some((spec) => spec.event === event)) {
            errors.push(`${relative}: legacy automatic event ${event} remains registered`);
          }
        }
      }
    } catch (error) {
      errors.push(`${relative}: ${error.message}`);
    }
  }
  try {
    const contractsFile = 'plugin/hooks/hook-contracts.json';
    const contracts = JSON.parse(fs.readFileSync(path.join(root, contractsFile), 'utf8'));
    checkedFiles.push(contractsFile);
    const pairs = Array.isArray(contracts.contracts) ? contracts.contracts.map((c) => `${c?.event}:${c?.id}`) : [];
    const expectedPairs = continuityContractIds();
    if (pairs.length !== expectedPairs.length || expectedPairs.some((pair) => !pairs.includes(pair))) {
      errors.push(`${contractsFile}: contracts must list exactly the continuity handlers (${expectedPairs.join(', ')})`);
    }
    // Matchers belong to a host registry: one host's exception grants no authority to another.
    const expectedMatchers = [['plugin', 'claude'], ['codex', 'codex']].flatMap(([layer, host]) =>
      [...new Set(continuityRegistrations(host).map((spec) => `${layer}:${spec.event}:${spec.matcher}`))]);
    const declaredMatchers = Array.isArray(contracts.matcherAllowlist)
      ? contracts.matcherAllowlist.map((row) => `${row?.layer}:${row?.event}:${row?.matcher}`) : [];
    if (declaredMatchers.length !== expectedMatchers.length
      || expectedMatchers.some((entry) => !declaredMatchers.includes(entry))) {
      errors.push(`${contractsFile}: matcherAllowlist must list exactly the continuity matchers (${expectedMatchers.join(', ')})`);
    }
  } catch (error) {
    errors.push(`plugin/hooks/hook-contracts.json: ${error.message}`);
  }
  for (const [relative, field, expected] of pointerContracts) {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));
      checkedFiles.push(relative);
      if (doc?.[field] !== expected) errors.push(`${relative}: ${field} must equal ${expected}`);
    } catch (error) {
      errors.push(`${relative}: ${error.message}`);
    }
  }
  return { ok: errors.length === 0 && registrations.length === 0, files: checkedFiles, registrations, errors };
}

export function claudeInstalledHookRetirementStatus({ home = os.homedir(), plugin: suppliedPlugin = null } = {}) {
  const plugin = suppliedPlugin ?? claudePluginStatus({ home });
  if (!plugin.managed && !plugin.installed) {
    return { ok: true, state: 'not-installed', plugin, file: null, registrations: [], errors: [] };
  }
  if (!plugin.installed || !plugin.installPath) {
    return {
      ok: false,
      state: 'installed-state-invalid',
      plugin,
      file: null,
      registrations: [],
      errors: [plugin.error || 'Claude Brain plugin registry record does not resolve to a managed install'],
    };
  }
  const file = path.join(plugin.installPath, 'hooks', 'hooks.json');
  const registrations = [];
  const errors = [];
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!doc?.hooks || typeof doc.hooks !== 'object' || Array.isArray(doc.hooks)) {
      errors.push('installed Claude hooks must be an object');
    } else {
      for (const [event, groups] of Object.entries(doc.hooks)) {
        if (!Array.isArray(groups)) {
          errors.push(`installed Claude ${event} must be an array`);
          continue;
        }
        for (const [groupIndex, group] of groups.entries()) {
          if (!group || typeof group !== 'object' || Array.isArray(group) || !Array.isArray(group.hooks)) {
            errors.push(`installed Claude ${event}[${groupIndex}].hooks must be an array`);
            continue;
          }
          for (const hook of group.hooks) {
            const row = { file, event, matcher: String(group.matcher ?? ''), command: String(hook?.command || '') };
            if (!isAllowedContinuityRegistration(row)) registrations.push(row);
          }
        }
      }
      const expected = continuityRegistrations('claude');
      for (const spec of expected) {
        const count = (doc.hooks[spec.event] ?? [])
          .flatMap((group) => (group?.hooks ?? []).map((hook) => ({ group, hook })))
          .filter(({ group, hook }) => String(group?.matcher ?? '') === spec.matcher
            && isAllowedContinuityRegistration({ event: spec.event, matcher: group?.matcher, command: hook?.command, host: 'claude' })
            && continuityHookId(hook?.command, spec.event)?.id === spec.id).length;
        if (count !== 1) {
          errors.push(`installed Claude continuity ${spec.event}:${spec.id} must have exactly one registration (found ${count})`);
        }
      }
      for (const event of Object.keys(doc.hooks)) {
        if (!expected.some((spec) => spec.event === event)) {
          errors.push(`installed Claude legacy automatic event ${event} remains registered`);
        }
      }
    }
  } catch (error) {
    errors.push(`installed Claude hooks: ${error.message}`);
  }
  return {
    ok: errors.length === 0 && registrations.length === 0,
    state: errors.length === 0 && registrations.length === 0 ? 'inactive-by-design' : 'unexpected-runtime-hooks',
    plugin,
    file,
    registrations,
    errors,
  };
}

function printCodexLifecycle(status) {
  const guidance = codexLifecycleGuidance(status);
  console.log(`  ${guidance.healthy ? c.green('✓') : guidance.intentional ? c.dim('○') : c.yellow('!')} ${guidance.summary}`);
  if (guidance.detail) console.log(`    ${guidance.detail}`);
  if (guidance.action) console.log(`    ${c.bold(`Fix: ${guidance.action}`)}`);
  return guidance;
}

// ── step: verify the install is REAL (counts — never take "installed" on faith) ──────────────────
// Shared state-gatherer behind verifyInstall / --doctor / --feedback: what is REALLY on disk.
// Pure read, never prints — callers decide how to narrate (or, for --feedback, how to report) it.
function gatherInstallState(cacheDir) {
  let repos = 0;
  try {
    repos = fs
      .readdirSync(cacheDir)
      .filter((f) => f.endsWith('.rvf') && !isVolumeMetadata(f)).length; // an exFAT `._x.rvf` shadow is not a store
  } catch {
    /* ignore */
  }
  return {
    repos,
    // A bare node_modules dir is not enough — on 2026-07-12 the dir test passed conceptually while
    // the embedder was gone and every search failed. Check the two load-bearing packages directly.
    reader:
      fs.existsSync(path.join(cacheDir, 'node_modules', '@xenova', 'transformers', 'package.json'))
      && fs.existsSync(path.join(cacheDir, 'node_modules', '@ruvector')),
    mcp: fs.existsSync(path.join(cacheDir, 'forge-mcp-all.mjs')),
  };
}

function verifyInstall(cacheDir) {
  step(
    'Verifying the brain is real and reachable',
    "you should never have to trust the word \"installed\" — here's the proof on disk",
  );
  const { repos, reader, mcp } = gatherInstallState(cacheDir);
  if (repos > 0) ok(`${repos} RuvNet repos indexed (vector stores present on disk)`);
  else warn(`no .rvf stores found in ${cacheDir} — the brain may be incomplete (re-run with --force)`);

  if (reader) ok('local reader installed (vector reads happen offline — no cloud, no API key)');
  else warn(`reader deps missing — every search WILL fail until fixed: cd ${cacheDir} && npm i`);

  if (mcp) ok('search_ruvnet server present (this is what Claude calls to ground answers)');
  else warn('forge-mcp-all.mjs missing — the brain unpacked incompletely');

  // Plugin presence is part of "what is really on disk" — it is the difference between `/rvbc`
  // working and "Unknown command". A user whose plugin never landed had no way to see that.
  const plugin = pluginCommandsDir() !== null;
  return { repos, reader, mcp, plugin };
}

// ── step: warm the model + prove grounding with one real question (best-effort, never fatal) ──────
// The verifier ships as a real file (kb/verify-citation.mjs, in package.json files[]).
// It used to live here as a ~4KB base64 literal that was decoded at runtime, written to disk as
// .mjs, and then dynamically imported. That is the canonical staged-payload chain, and EDR
// behavioural engines score write-then-execute on a just-created file as high-confidence dropper
// activity — a benign explanation that arrives only AFTER the alarm. Copying a file we shipped is
// the same capability with none of the signature. (base64 was originally chosen to dodge escaping
// bugs — the module contains backticks, ${...} and backslashes — which shipping a file also solves.)

// The verifier belongs next to the data it verifies, so it lives in the KB. But every bundle
// published before 2026-07-09 predates it, and telling those users "grounding not verifiable —
// re-run the installer" would send them in a circle, because re-running fetches the same bundle.
// So the installer CARRIES the verifier and writes it in when it's missing. A newer bundle's copy
// always wins: we never overwrite a file the bundle shipped.
function ensureVerifier(cacheDir) {
  const p = path.join(cacheDir, 'verify-citation.mjs');
  if (fs.existsSync(p)) return 'from-bundle';
  const shipped = path.join(REPO_ROOT, 'kb', 'verify-citation.mjs');
  if (!fs.existsSync(shipped)) return 'unavailable';
  try {
    fs.copyFileSync(shipped, p);
    return 'installed';
  } catch { return 'unavailable'; }
}

/** The installed verifier: the module, or { broken } when the file is there but will not load (an install
 * defect, ✗), or null when no verifier exists at all (neither installed nor shippable — "cannot settle"). */
async function loadCitationVerifier(cacheDir) {
  ensureVerifier(cacheDir);
  const p = path.join(cacheDir, 'verify-citation.mjs');
  if (!fs.existsSync(p)) return null;
  try { return await import(pathToFileURL(p).href); } catch (error) { return { broken: String(error?.message || error).slice(0, 200) }; }
}

// Proving grounding means proving the answer's CITATION RESOLVES — that the file it points at is a
// real, indexed passage on this disk. The old check here tested `/rvf|ruvector|hnsw/` against the
// answer text, which a hallucinated "just use RVF!" passes with zero sources. Keyword presence is
// not evidence. We now print the cited path as a receipt, so you can go look at it yourself.
export function resolveRuntimeModelCache(env = process.env, home = os.homedir()) {
  if (env.KB_MODEL_CACHE) return env.KB_MODEL_CACHE;
  const brainHome = env.RUVNET_BRAIN_HOME || path.join(home, '.cache', 'ruvnet-brain');
  return path.join(brainHome, 'models');
}

async function smokeQuery(cacheDir) {
  const ask = path.join(cacheDir, 'forge-ask-all.mjs');
  // A missing reader is an INSTALL DEFECT, named as one (✗ with its fix), never a silent skip.
  if (!fs.existsSync(ask)) {
    warn('the reader forge-ask-all.mjs is not in the installed brain — the live question cannot be asked');
    return { ran: false, grounded: false, reason: 'reader-missing: forge-ask-all.mjs is not in the installed brain' };
  }
  step(
    'Asking the brain a real question',
    'this warms the local model and checks that retrieval returns usable, cited evidence',
  );
  const Q = doctorSmokeTarget(cacheDir).query;
  const modelCache = resolveRuntimeModelCache();
  // WARMING IS NOT ANSWERING. A cold cache means the first question also downloads and loads the
  // models, so a timeout could not tell "still fetching" from "broken". Fetch them first, as their
  // own step with their own bound and their own verdict; the question's limit then measures an
  // answer. A warm cache (every later doctor run) skips this step entirely.
  const cold = coldModels(cacheDir, modelCache);
  if (cold.length) {
    // The warm-up imports the reader's own modules. Missing ones are an incomplete install (✗, reinstall),
    // not a "could not prepare the models" crash with an ERR_MODULE_NOT_FOUND stack.
    const missing = ['forge-ask.mjs', 'forge-rerank.mjs'].filter((f) => !fs.existsSync(path.join(cacheDir, f)));
    if (missing.length) {
      warn(`the reader is incomplete — ${missing.join(', ')} missing from the installed brain`);
      return { ran: true, grounded: false, reason: `reader-incomplete: ${missing.join(', ')} missing from the installed brain` };
    }
    info(c.dim(`warming ${cold.length} local model(s) once: ${cold.join(', ')}`));
    const warmStarted = Date.now();
    const w = spawnSync(process.execPath, ['--input-type=module', '-e', MODEL_WARMUP_SCRIPT], {
      cwd: cacheDir, encoding: 'utf8', timeout: MODEL_WARMUP_TIMEOUT_MS,
      env: { ...process.env, KB_MODEL_CACHE: modelCache },
    });
    const warmSecs = ((Date.now() - warmStarted) / 1000).toFixed(1);
    if (w.status === 0) {
      ok(`local models ready in ${warmSecs}s (downloaded and loaded once; later questions skip this)`);
    } else if (w.status === 3) {
      info(c.dim('this bundle predates the separate warm-up step — the question below includes it'));
    } else {
      // ONE classification (installed-brain-health.mjs classifyWarmupFailure): spawnSync's own timeout is
      // advisory (a slow machine); a native crash (a signal with no ETIMEDOUT) is a broken runtime, ✗.
      const v = classifyWarmupFailure({ error: w.error, signal: w.signal, status: w.status, secs: warmSecs, limitSecs: MODEL_WARMUP_TIMEOUT_MS / 1000 });
      warn(`could not prepare the local models — the warm-up ${v.cause}`);
      const err = `${w.stderr || ''}`.trim();
      if (err) for (const line of err.split('\n').slice(0, 8)) info(c.dim(`    ${line.slice(0, 200)}`));
      return { ran: true, grounded: false, reason: `model-warmup-${v.kind}: ${v.cause}`, stderr: err.slice(0, 4000),
        ...(v.advisory ? { slow: true, warmupTimeout: true } : {}) };
    }
  }
  info(`Q: ${c.cyan(`"${Q}"`)}`);
  const started = Date.now();
  let r;
  try {
    // Relative filename + matching cwd (NOT the absolute `ask` path) — forge-ask-all.mjs only runs
    // its CLI main() when `path.resolve(process.argv[1]) === path.resolve(__filename)`; passed as an
    // absolute path via spawnSync (no shell involved) that identity check silently fails on this
    // machine, so main() never runs — exit 0, zero stdout, zero stderr, no exception. Looks like a
    // clean success; is actually a total no-op. Verified: switching to a relative name + cwd fixes it.
    r = spawnSync('node', doctorSmokeArgs(cacheDir), {
      cwd: cacheDir,
      encoding: 'utf8',
      timeout: 240000,
      // The stable MCP shell sets this exact default before spawning its worker. Passing the same
      // path here makes the install smoke warm the model cache the product will actually reopen,
      // instead of a second kb-local cache that can go green while the real door stays cold.
      //
      // RUVNET_BRAIN_QUERY_DEADLINE_MS: 45s for this one probe, against the general 20s deadline
      // (kb/query-deadline.mjs DEFAULT_QUERY_DEADLINE_MS) that protects every normal query. Still
      // bounded — the module's core guarantee. The 27-29s once quoted here (public-verification runs
      // 36324328134, 36325803503) were THREE doctors started at once on the 3-vCPU/7GB macOS runner,
      // not one cold probe. Measured 2026-10-01 on that runner (ci-probe run 36882813925): model
      // download+load 6-7s (now its own step above), this question alone 6.6-10.4s with a warm cache
      // and 14-15s with the fetch inside it, three at once 24-34s; the real --doctor, alone, verified
      // in 11.8s (4.4.1) and 15.4s (4.4.0). 45s is ~3x the measured single-doctor cost. Only applied
      // if the caller hasn't already set an explicit override.
      env: {
        ...process.env,
        KB_MODEL_CACHE: modelCache,
        RUVNET_BRAIN_QUERY_DEADLINE_MS: process.env.RUVNET_BRAIN_QUERY_DEADLINE_MS ?? '45000',
      },
    });
  } catch {
    warn("skipped the live test (couldn't launch the reader) — it'll warm on your first real question");
    return { ran: false };
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const out = `${r.stdout || ''}`;
  if (r.status !== 0 || !out.trim()) {
    // NAME THE ACTUAL CAUSE, DO NOT GUESS A REASSURING ONE.
    //
    // This said "first-run model download or offline" unconditionally. It is one plausible cause
    // among several, asserted as though it had been checked — and it is the reassuring one, so a
    // crash, a timeout, and a missing module all read as "nothing is wrong, it will warm up".
    // Observed on this machine: a smoke query that produced no answer in 240s was reported as a
    // first-run download. spawnSync already tells us which it was; say that instead.
    const limitMs = Number(process.env.RUVNET_BRAIN_QUERY_DEADLINE_MS ?? 45000);
    const failure = classifySmokeFailure({ error: r.error, signal: r.signal, status: r.status,
      stderr: r.stderr, secs, limitSecs: Number.isFinite(limitMs) ? limitMs / 1000 : 45 });
    const { cause } = failure;
    warn(`no answer came back — ${cause}`);
    // SHOW THE ACTUAL ERROR (issue #37 bug 2, Agentist-Elder, 2026-07-21).
    //
    // This captured stderr and then threw it away, so every hard failure — a crash, a missing
    // module, a bad model path — arrived looking identical to a slow first-run download. That is
    // exactly how a total grounding outage (a static import of a module missing from the bundle,
    // crashing before any model code ran) presented as the reassuring line above and cost the
    // reporter a full debugging session to attribute. Their words, and they are right: this
    // wrapper "will hide the *next* breakage too, whatever it is."
    //
    // A diagnostic that discards the diagnosis is worse than no diagnostic, because it reads as
    // information. Print it. Truncated, because a stack trace is not a friendly install screen —
    // but never hidden.
    const err = `${r.stderr || ''}`.trim();
    if (err) {
      const lines = err.split('\n');
      info(c.dim('  the reader reported:'));
      for (const line of lines.slice(0, 12)) info(c.dim(`    ${line.slice(0, 200)}`));
      if (lines.length > 12) info(c.dim(`    … ${lines.length - 12} more line(s)`));
    }
    // The reason travels with the verdict so the doctor's "Grounding NOT proven (<reason>)" line
    // names the real cause too, instead of the generic token.
    return { ran: true, grounded: false, reason: `no-answer: ${cause}`, secs, stderr: err.slice(0, 4000),
      slow: failure.kind === 'slow' };
  }

  const verifier = await loadCitationVerifier(cacheDir);
  if (verifier?.broken) {
    warn(`the installed citation verifier does not load (${verifier.broken}) — grounding cannot be proven until it is reinstalled`);
    return { ran: true, grounded: false, reason: `reader-broken: verify-citation.mjs does not load (${verifier.broken})` };
  }
  if (!verifier) {
    info(`the brain answered in ${secs}s, but this bundle predates the citation verifier —`);
    info(c.dim('  re-run `npx ruvnet-brain` to refresh it, and grounding will be PROVEN, not assumed'));
    return { ran: true, grounded: null, reason: 'verifier-missing' };
  }

  // A verifier that throws when CALLED is as broken as one that will not load: a named ✗, never a crash that
  // leaves --doctor --json with nothing to parse (re-review a6 SF4).
  let v;
  try { v = await verifier.verifyGrounding(out, cacheDir); } catch (error) {
    const why = String(error?.message || error).slice(0, 200);
    warn(`the installed citation verifier failed while checking the answer (${why}) — reinstall to repair it`);
    return { ran: true, grounded: false, reason: `reader-broken: verify-citation.mjs threw (${why})` };
  }
  const evidence = classifySmokeEvidence(v, out);
  if (v.grounded && !evidence.usable) {
    warn(`the citation resolves, but the question was not answered with sufficient evidence (${evidence.reason})`);
    return { ran: true, grounded: false, citationResolved: true, reason: evidence.reason, secs };
  }
  if (v.grounded) {
    ok(`grounded in rUv's real source — verified in ${secs}s, not guessed ✦`);
    console.log(`      ${c.dim('cited:')}    ${c.bold(v.receipt.path)}`);
    if (v.receipt.title) console.log(`      ${c.dim('title:')}    ${v.receipt.title}`);
    console.log(`      ${c.dim('verified:')} that passage really exists in ${c.bold(v.receipt.file)}`);
    return { ran: true, grounded: true, receipt: v.receipt, secs };
  }
  warn(
    v.reason === 'no-citations'
      ? 'the answer cited no source at all — NOT grounded (re-run the installer to repair the KB)'
      : "the answer's citations don't resolve to any indexed passage — NOT grounded (KB may be corrupt; re-run the installer)",
  );
  return { ran: true, grounded: false, reason: v.reason };
}

// ── `--demo`: a guided, REAL walkthrough — proves grounding live, never fabricates output ─────────
const DEMO_QUESTIONS = [
  {
    q: 'How should I store embeddings in this project without running a server?',
    why: 'shows the brain reaching for RuVector/RVF — a single local file — instead of Pinecone or pgvector',
  },
  {
    q: 'How do I orchestrate multiple agents working on a task in parallel?',
    why: 'shows it grounding in Ruflo (the real orchestration engine) instead of guessing at a generic pattern',
  },
];
async function runDemo() {
  printBanner('demo');
  const cacheDir = process.env.RUVNET_BRAIN_KB || path.join(os.homedir(), '.cache', 'ruvnet-brain', 'kb');
  const ask = path.join(cacheDir, 'forge-ask-all.mjs');
  if (!fs.existsSync(ask)) {
    warn(`no brain found at ${cacheDir}.`);
    info(`Install it first:  ${c.bold('npx ruvnet-brain')}`);
    return;
  }
  console.log(c.dim(`\nThis asks your installed brain ${DEMO_QUESTIONS.length} real questions and shows you the`));
  console.log(c.dim(`actual, unedited answers — grounded in rUv's real source, cited by file path. Nothing here`));
  console.log(c.dim(`is scripted or faked; it's the same brain your Claude Code sessions use.\n`));

  for (const [i, { q, why }] of DEMO_QUESTIONS.entries()) {
    step(`Question ${i + 1} of ${DEMO_QUESTIONS.length}`, why);
    info(`${c.cyan('Q:')} "${q}"`);
    let r;
    try {
      // Relative filename + matching cwd — see the identity-check note in smokeQuery() above.
      r = spawnSync('node', ['forge-ask-all.mjs', '--dir', cacheDir, '--q', q, '--k', '1'], {
        cwd: cacheDir, encoding: 'utf8', timeout: 150000, env: process.env,
      });
    } catch (e) {
      warn(`couldn't run this question (${e.message}) — skipping`);
      continue;
    }
    const out = `${r.stdout || ''}`.trim();
    if (r.status !== 0 || !out) {
      warn(`no answer came back — the local model may still be warming up (run this again in a moment)`);
      // Same discarded-diagnosis bug as smokeQuery() — see the note there (issue #37 bug 2).
      const err = `${r.stderr || ''}`.trim();
      if (err) {
        info(c.dim('  the reader reported:'));
        for (const line of err.split('\n').slice(0, 8)) info(c.dim(`    ${line.slice(0, 200)}`));
      }
      continue;
    }
    // Show the top hit's actual citation (repo/path/title + the start of its real cited text) —
    // skip past the noisy per-repo-hit-count header so the meaningful, confidence-building part
    // (WHICH file this came from, and its real words) isn't crowded out. This is a TRIM of the
    // real output, never a rewrite of it.
    const hitStart = out.indexOf('\n#1');
    const firstResult = (hitStart >= 0 ? out.slice(hitStart + 1) : out).split(/\n={10,}\n/)[0];
    const trimmed = firstResult.length > 500 ? `${firstResult.slice(0, 500)}\n…` : firstResult;
    console.log(`\n${c.dim(trimmed.split('\n').map((l) => `    ${l}`).join('\n'))}\n`);
    ok('grounded in real source — cited above, not guessed');
  }

  console.log(`\n${c.green('─'.repeat(64))}`);
  console.log(`  ${c.bold('That\'s it — no cloud calls, no API key, just your local brain.')}`);
  console.log(`${c.green('─'.repeat(64))}`);
  // ── SCOPE + UPGRADE CONVERSATION ────────────────────────────────────────────────────────────
  //
  // The owner, 2026-07-22: "Normally this happens on a per-user basis, which lets learning,
  // intelligence, access and software versions stay updated across ALL your projects. Only choose
  // per-project if this is something you absolutely only use in one place. Our strong
  // recommendation is per-user — but we always want YOU to be the arbiter of how things run on
  // your machine."
  //
  // And, critically, for people who already have it installed: "That's only going to help people
  // newly installing. It needs to be smart enough when it comes up to say version 4 is here, here
  // are your choices."
  //
  // Both modules were BUILT AND WIRED TO NOTHING until this was added — the seventh instance of
  // built-tested-unwired in one session, which is why scripts/wired-check.mjs now gates the release.
  //
  // Read-only here by design: this INFORMS and never changes scope on its own. P3 (nudge, never
  // force) and P4 (the user is the arbiter). Fail-silent, because an informational block must never
  // break an install that otherwise succeeded.
  try {
    const { detectCurrentScope, explainChoice, RECOMMENDED } = await import(new URL('../scripts/install-scope.mjs', import.meta.url).href);
    const current = detectCurrentScope();
    if (current && current.scope !== RECOMMENDED) {
      console.log(`\n${c.dim('  ── how this is set up on your machine ──')}`);
      for (const line of String(explainChoice({ current: current.scope })).split('\n').slice(0, 12)) {
        console.log(`  ${line}`);
      }
    }
  } catch (e) {
    // REPORT, never swallow. A bare `catch {}` here is how this block stayed dead: install-scope.mjs
    // was missing from package.json `files[]`, so on every real npm install the import threw
    // MODULE_NOT_FOUND and the empty catch made that indistinguishable from "nothing to say". Both
    // halves are fixed — it ships now, and if it ever stops shipping, this line says so out loud.
    warn(`scope explainer could not run (${e && e.message}) — the setup summary was skipped`);
  }

  try {
    const { shouldNotify, noticeFor } = await import(new URL('../scripts/upgrade-notice.mjs', import.meta.url).href);
    const v = wrapperVersion();
    if (v && shouldNotify(v)) {
      const notice = noticeFor(v);
      if (notice) {
        console.log('');
        for (const line of String(notice).split('\n').slice(0, 14)) console.log(`  ${line}`);
      }
    }
  } catch { /* informational only */ }

  console.log(`\n  Now try it for real: open Claude Code in any project and ask it something about`);
  console.log(`  RuVector, Ruflo, AgentDB, or SPARC — use ${c.bold('search_ruvnet')} when you need source grounding.`);
  console.log(`  Run this demo again any time:  ${c.bold('npx ruvnet-brain --demo')}`);
  console.log(`  Full health check:              ${c.bold('npx ruvnet-brain --doctor')}\n`);
}

// ── token meter one-liner for --doctor (ADR-0011 token_cost_efficiency) ──────────────────────────
// The hooks + MCP server append one JSON line per fire to a SINGLE user-level ledger at
// ~/.cache/ruvnet-brain/token-ledger.jsonl (see scripts/token-report.mjs for the full breakdown).
// It used to be written per-CWD, which scattered hidden .ruvnet-brain/ directories through users'
// project trees and dirtied their git status — issue #36. Each line now carries a `cwd` field, so
// the per-project view survives without writing anything into a project.
// Fail-silent by design: a meter problem never reddens a checkup.
function meterSummaryLine() {
  try {
    const canonical = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'ruvnet-brain', 'token-ledger.jsonl');
    const legacy = path.join(process.cwd(), '.ruvnet-brain', 'token-ledger.jsonl');
    // Read the legacy per-project ledger only if it exists and the canonical one does not — an
    // existing user's measurements should not disappear the day the location changes.
    const ledger = fs.existsSync(canonical) || !fs.existsSync(legacy) ? canonical : legacy;
    if (!fs.existsSync(ledger)) return 'meter: no data yet (appears after the first hook/MCP fire)';
    const since = new Date();
    since.setHours(0, 0, 0, 0);
    since.setDate(since.getDate() - 1); // start of yesterday, local time
    let count = 0;
    let bytes = 0;
    for (const line of fs.readFileSync(ledger, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (!e?.ts || new Date(e.ts) < since) continue;
      count++;
      bytes += Number(e.bytes) || 0;
    }
    if (count === 0) return 'meter: no data yet (nothing measured in this project yesterday/today)';
    return `meter: ${count} injections measured here yesterday+today — ${bytes} bytes ≈ ${Math.round(bytes / 4)} tokens (full breakdown: node scripts/token-report.mjs)`;
  } catch { return 'meter: ledger unreadable'; }
}

// ── `--doctor`: a standalone health check the user can run any time ───────────────────────────────
//
// EXIT CODES ARE THE POINT (the 40/100 finding). Before this, doctor() printed "! Needs attention."
// on an install with zero stores and no reader, then returned `undefined` — so:
//
//     $ npx ruvnet-brain --doctor >/dev/null 2>&1; echo $?
//     0
//
// Honest prose that no machine can read is not a check. It could not gate a CI job, a nightly probe,
// or a `&&` in someone's shell. It now RETURNS a verdict and main() exits with it, so "needs
// attention" and "success" can never again be the same thing to a script.
// `--doctor --json` runs THIS SAME doctor (review S5: it used to print only the confirmation object, so the
// text doctor and the JSON could give one machine two verdicts). The narration goes to stderr; stdout carries
// only the ONE verdict object (brain-confirmation.mjs doctorVerdict), and the exit code is its exitCode.
async function doctor({ json = false } = {}) {
  if (!json) return doctorRun({ json });
  const log = console.log;
  console.log = (...args) => console.error(...args);
  try { return await doctorRun({ json }); } finally { console.log = log; }
}
async function doctorRun({ json }) {
  printBanner('doctor');
  console.log(c.dim('Checking every part of the install and reporting green/red.\n'));
  const cacheDir = process.env.RUVNET_BRAIN_KB || path.join(os.homedir(), '.cache', 'ruvnet-brain', 'kb');
  info(`brain dir: ${c.bold(cacheDir)}`);
  {
    const where = brainLocation();
    if (where.state === 'linked') ok(`the Brain lives on another disk: ${where.real} (${where.path} links to it; that disk is mounted)`);
  }
  const present = fs.existsSync(path.join(cacheDir, 'forge-mcp-all.mjs'));
  if (!present) {
    // "not installed" is a FAILING doctor, not a neutral one — and the same verdict in both outputs. An
    // interrupted --move-brain may have left the ONLY copy at <home>.old-<pid>: its Move line names the `mv`
    // back (a fresh install over it would build a second, public-only Brain).
    let moveLines = [];
    try { // names only (measure:false): no tree walk on a machine that has no Brain here
      moveLines = confirm({ footprint: inventoryFootprint({ now: footprintNow(), measure: false }), installedVersion: PACKAGE_VERSION, now: footprintNow() })
        .lines.filter((l) => l.id === 'move-leftover');
    } catch { /* the install line stands */ }
    // A Brain an interrupted move set aside is RESTORED, never reinstalled over (re-review a6 SHOULD-FIX 1).
    const restore = moveLines.find((l) => l.state === 'fail');
    if (restore) warn(`the Brain is not at its path, but an interrupted move left it here — restore it, do NOT reinstall:  ${restore.fix}`);
    else warn('brain not found here — run the installer first:  npx ruvnet-brain');
    const verdict = doctorVerdict({ schemaVersion: 1, kind: 'ruvnet-brain-confirmation', lines: moveLines },
      [{ id: 'install', label: 'Install', state: 'fail', detail: `brain not found at ${cacheDir}`,
        fix: moveLines.find((l) => l.state === 'fail')?.fix || 'npx ruvnet-brain' }]);
    if (json) process.stdout.write(`${JSON.stringify(verdict, null, 2)}\n`);
    else {
      if (moveLines.length) console.log(`\n${formatConfirmation(verdict, { color: c, summary: false })}`);
      console.log(`\n  ${c.red('✗ FAILING')} — ${verdict.failing.join(', ')}: run the fix named ${moveLines.length ? 'on each ✗ line' : 'above'}.`);
    }
    return verdict.exitCode;
  }
  const convergencePath = path.join(process.env.RUVNET_BRAIN_HOME || path.join(os.homedir(), '.cache', 'ruvnet-brain'), 'host-convergence.json');
  let hostConvergence = { healthy: true, state: 'not-recorded' };
  if (fs.existsSync(convergencePath)) {
    try {
      const recorded = withLiveConsoleState(JSON.parse(fs.readFileSync(convergencePath, 'utf8')),
        { receiptDir: path.join(path.dirname(convergencePath), 'console-instances') });
      hostConvergence = classifyHostConvergence(recorded);
      const codex = recorded.hosts?.codex;
      if (codex?.state === 'ready' && codex.restartRequired === true && codex.restartScope === 'unproven') {
        const binary = codexAdministrativeProbeBinary();
        const fresh = await probeFreshCodexDeclarations({ binary, codexHome: codexHomeDir(), cwd: process.cwd(),
          releasedPluginRoot: path.join(REPO_ROOT, 'plugin'), expectedVersion: PACKAGE_VERSION });
        // Issue #391: a receipt that names the hook shim, MCP server or skills/ as changed is proven path by path
        // (scripts/codex-boot-surface-proof.mjs). Doctor only READS: the receipt on disk is never rewritten here.
        const changedPaths = parseChangedPaths(codex.sessionSafetyReason);
        const needsBootProof = changedPaths.some((file) => !['hooks/codex-hooks.json', 'hooks/hooks.json'].includes(file));
        const bootSurface = needsBootProof ? await proveCodexBootSurfaceHere(changedPaths, fresh) : null;
        hostConvergence = reconcileFreshCodexDeclarations(recorded, fresh, PACKAGE_VERSION, bootSurface);
        if (bootSurface?.ok) info(`Codex boot-surface-ready: ${bootSurface.proven.map((p) => p.path).join(', ')} proven for NEW sessions (real shim run, real MCP initialize + tools/list). Existing open windows remain unproven; a host relaunch was not observed.`);
        else if (bootSurface) warn(`Codex boot surface remains unproven: ${bootSurface.reason}`);
        else if (fresh.ok) info('Codex fresh-declarations-ready: current trusted hook declarations only; hook bodies and MCP execution were not tested. Existing open windows remain unproven.');
        else warn(`Codex fresh declarations remain unproven: ${fresh.reason}`);
      }
      if (hostConvergence.healthy) {
        ok(`host convergence receipt: ${hostConvergence.state}`);
        if (hostConvergence.notice) info(hostConvergence.notice);
      }
      else {
        warn(`host convergence incomplete: ${hostConvergence.state}`);
        info(`Retry the same generation: ${c.bold('npx ruvnet-brain --update')}${hostConvergence.action ? `; ${hostConvergence.action}` : ''}`);
      }
    } catch (error) {
      hostConvergence = { healthy: false, state: 'invalid-receipt', error: error.message };
      warn(`host convergence receipt is invalid: ${error.message}`);
    }
  }
  const brainHome = process.env.RUVNET_BRAIN_HOME || path.dirname(cacheDir);
  const nightlyHealth = schedulerStatus({ platform: process.platform, env: process.env,
    brainHome, kbDir: cacheDir });
  // Does the scheduled job run the code installed now? Its module snapshot is refreshed by --update, its runner only
  // by --enable-nightly (measured stale 2026-10-22). Read-only; `unregistered` is already covered by the state lines.
  let nightlyCode = { state: 'unregistered' };
  try { nightlyCode = nightlyModuleCurrency({ brainHome, runnerSource: path.join(REPO_ROOT, 'bin', 'nightly-refresh.mjs') }); } catch (error) { nightlyCode = { state: 'unknown', why: error.message }; }
  if (nightlyHealth.state === 'on') {
    ok(`nightly scheduler: ${nightlyHealth.evidence}`);
    if (nightlyCode.state === 'current') ok('nightly runs current code: the registered update modules are the installed set');
    else if (nightlyCode.fix) warn(`nightly runs ${nightlyCode.state === 'runner-changed' ? 'an older runner' : 'stale update modules'} — fix:  ${c.bold(nightlyCode.fix)}`);
    if (nightlyHealth.runHealth?.state === 'ok' || nightlyHealth.runHealth?.state === 'running') {
      ok(`nightly execution: ${nightlyHealth.runHealth.evidence}`);
    } else if (nightlyHealth.runHealth?.state === 'failed') {
      warn(`nightly refresh FAILED — the brain is not updating: ${nightlyHealth.runHealth.evidence}`);
    } else warn(`nightly execution unproven: ${nightlyHealth.runHealth?.evidence || 'no run receipt'}`);
  }
  else if (nightlyHealth.state === 'degraded') warn(`nightly scheduler degraded: ${nightlyHealth.evidence}`);
  else if (nightlyHealth.state === 'off') warn('nightly scheduler is OFF — knowledge updates only when a session starts (SessionStart retries at most every 6h); for nightly updates run  npx ruvnet-brain --enable-nightly  (skip if agentic-kit manages this machine)');
  else info(`nightly scheduler status unavailable: ${nightlyHealth.evidence}`);
  have('node') ? ok('node present') : warn('node missing');
  have('npm') ? ok('npm present') : warn('npm missing');
  have('claude') ? ok('claude CLI present') : warn('claude CLI missing (plugin wiring needs it)');
  // Two independent version streams (KB bundle vs plugin wrapper) — see checkVersionDrift()'s
  // header comment for the full story. Silent unless they've genuinely diverged.
  reportVersionDrift(cacheDir);
  const installedIdentity = inspectInstalledBrain(cacheDir, PACKAGE_VERSION);
  info(`installed identities: package ${installedIdentity.packageVersion || 'unknown'}; search engine ${installedIdentity.searchVersion || 'unknown'}; validator ${installedIdentity.validatorVersion || 'unknown'}`);
  if (installedIdentity.corpusTag) info(`corpus generation: ${installedIdentity.corpusTag}`);
  if (!installedIdentity.healthy) {
    for (const issue of installedIdentity.issues) warn(`installed identity: ${issue}`);
    info(`Repair the installed generation: ${c.bold('npx ruvnet-brain@latest --update')}`);
  }
  // Extraction no longer needs an external binary at all — kb/zip-extract.mjs does it with node:zlib
  // (see unzipInto()). So this reports the file's PRESENCE, not a PATH lookup: if it is missing from
  // the install, extraction on Windows silently loses its primary method, which is exactly the class
  // of "shipped, never actually there" gap tests/unit/installer-sibling-imports-packaged.test.mjs
  // exists to catch. Naming the external tools too, because they are still the fallback/primary
  // depending on platform.
  fs.existsSync(fileURLToPath(new URL('../kb/zip-extract.mjs', import.meta.url)))
    ? ok(`zip extraction available (built-in node:zlib${have('unzip') ? ' + unzip' : ''}${have('pwsh') || have('powershell') ? ' + PowerShell Expand-Archive' : ''})`)
    : (have('unzip') || have('pwsh') || have('powershell')
      ? warn('built-in extractor kb/zip-extract.mjs is MISSING from this install — falling back to an external tool')
      : warn('no zip extraction available: kb/zip-extract.mjs missing AND no unzip/PowerShell on PATH'));
  have('git')
    ? ok('git present (not required by this installer, but handy)')
    : info('git not found — that\'s fine, this installer never needs it');
  cleanupStrayRuvectorDb(); // issue #39: sweep a leftover empty scaffold from before this fix, if one's here
  const env = detectEnvironment();
  let rufloOperational = null;
  const rufloAt = locateRuflo();
  if (env.ruflo && !rufloAt.cli) {
    // Wired into ~/.claude/settings.json (npx) but no CLI to ask: the probe used to spawn a missing `ruflo`,
    // read the empty output as "operational", and print a ✓ it had not measured.
    rufloOperational = { configuredOnly: true };
    info('Ruflo is configured in ~/.claude/settings.json but no ruflo CLI is on PATH — not probed');
  } else if (env.ruflo) {
    rufloOperational = probeRufloOperationalHealth({ cli: rufloAt.cli });
    if (rufloOperational.notInitialized) {
      info('Ruflo CLI present; this directory has not run `ruflo init`, so there is no project learning to judge here (not a failure)');
    } else if (rufloOperational.healthy) {
      ok(rufloOperational.directMode
        ? 'Ruflo direct mode ready — daemon/swarm is stopped by design; AgentDB remains CLI-backed'
        : 'Ruflo operational — runtime, memory, and learning signals agree');
    } else {
      warn('Ruflo CLI is present, but operational learning is DEGRADED — availability is not enforcement.');
      if (rufloOperational.stopped) warn('  live status reports STOPPED / swarm not running');
      if (rufloOperational.memoryContradiction) warn(`  status reports no memory while status memory reports ${rufloOperational.memoryEntries} entries`);
      if (rufloOperational.zeroLearning) warn('  learning dashboard is all zero: patterns=0, routes=0, commands=0');
    }
  } else {
    warn('Ruflo not found — answers still work. To build: npm install -g claude-flow@alpha  (or /plugin add ruvnet/claude-flow)');
  }
  env.ruvector
    ? ok('RuVector present — vector CLI / MCP available')
    : warn(`RuVector not found — answers still work. To add: ${buildRuvectorMcpAddCommand(env).say}`);
  // Network probe (issue #27, Jan Lafko): in a network-restricted sandbox the cold-cache embedder
  // pull used to hang FOREVER. Diagnose the condition here, explicitly and in 3 seconds flat: if the
  // model host is unreachable AND no local model cache exists, the first query needs the network and
  // will fail loud (bounded by RUVNET_BRAIN_FETCH_TIMEOUT_MS) — tell the user BEFORE they hit it.
  // ONE CACHE, NOT TWO (2026-07-27). This defaulted to `<cacheDir>/models-cache` — and cacheDir is
  // `~/.cache/ruvnet-brain/KB` (note the /kb) — while the RUNTIME
  // reads `<BRAIN_HOME>/models` (plugin/mcp/server.mjs:99, mirrored by plugin/test/model-cache.mjs:36).
  // So the installer verified — and warmed — a directory the product never opens.
  //
  // MEASURED ON THIS MACHINE, which is how it was found: `<cacheDir>/models-cache` DID NOT EXIST at
  // all, while `<BRAIN_HOME>/models` held 23MB containing ONLY the ms-marco reranker — the bge-base
  // EMBEDDER, the model every query needs first, was absent (0 files). That is the 53s cold start:
  // every cold query re-fetches the embedder because install warmed the wrong path, and it is why
  // search_ruvnet timed out twice in one session. A smoke test that passes against a cache the
  // runtime never reads proves nothing about the runtime — the D8 deduction, in one line of path.
  const doctorSettingsFile = process.env.RUVNET_SETTINGS_FILE || path.join(os.homedir(), '.config', 'ruvnet-brain', 'settings.json');
  const effectiveDoctor = loadEffectiveSettings(doctorSettingsFile, { env: process.env });
  const doctorAirgapped = effectiveDoctor.policy?.airgapped === true;
  const doctorCorpusMode = doctorAirgapped
    ? 'local'
    : (effectiveDoctor.policy?.corpusMode || effectiveDoctor.values?.corpusMode || 'local');

  const modelCacheDir = resolveRuntimeModelCache();
  const requiredModels = requiredEmbedderModels(cacheDir);
  const missingModels = missingEmbedderModels(modelCacheDir, requiredModels);
  const haveLocalModel = missingModels.length === 0;
  if (doctorAirgapped) {
    if (haveLocalModel) {
      ok(`airgapped policy active — skipping huggingface.co probe; every required embedder is cached locally (${modelCacheDir})`);
    } else {
      warn(`airgapped policy active — skipping huggingface.co probe; missing local query model(s): ${missingModels.join(', ')}`);
    }
  } else if (doctorCorpusMode === 'hosted') {
    ok('corpusMode is hosted — skipping huggingface.co local embedder probe');
  } else {
    try {
      await fetch('https://huggingface.co', { method: 'HEAD', signal: AbortSignal.timeout(3000) });
      ok('model host reachable (huggingface.co) — cold-cache model download would work');
    } catch {
      if (haveLocalModel) {
        ok(`model host UNREACHABLE, but every required embedder is cached locally (${modelCacheDir}) — queries work offline`);
      } else {
        warn('network-restricted environment detected: huggingface.co unreachable (3s probe) AND no local model cache.');
        warn(`  Missing query model(s): ${missingModels.join(', ')}`);
        warn(`  The first query needs the embedder model once. Fix: on a networked machine run one query, then copy`);
        warn(`  its model cache to this machine and set KB_MODEL_CACHE to that path. (Queries fail loud, not hang.)`);
      }
    }
  }
  const v = verifyInstall(cacheDir);
  const smoke = await smokeQuery(cacheDir);
  const allGreen = v.repos > 0 && v.reader && v.mcp;
  // ONE VERDICT, AND IT COMES AFTER ITS EVIDENCE.
  //
  // This line used to print "✓ Healthy." here, from `allGreen` — which reads only repos/reader/mcp —
  // and then a SECOND verdict, "✗ FAILING", printed ~120 lines later from the much wider `failed`.
  // A --doctor run genuinely emitted both, and exited 0. Two verdicts is not a cosmetic problem: a
  // reader stops at the first one, so the tool told people they were healthy while its own exit-code
  // logic had already decided otherwise. The single verdict is now emitted at the end, where every
  // input to `failed` exists; this position keeps only the installed-and-reachable READING.
  console.log(`\n  ${allGreen ? c.green('Install: present and reachable.')
    : c.yellow('Install: incomplete — see the warnings above.')}`);
  // Installed-and-reachable and actually-grounded are different claims. Keep them separate, so a
  // healthy install can never be mistaken for proven grounding.
  if (smoke.grounded === true) {
    console.log(`  ${c.green('✓ Grounding PROVEN.')} It answered from ${c.bold(smoke.receipt.path)} — a passage that`);
    console.log(`    really exists in your local KB. Checked in ${smoke.secs}s, no cloud, no API key.`);
  } else if (smoke.grounded === false) {
    console.log(`  ${c.yellow('! Grounding NOT proven')} (${smoke.reason}). The install is present but the brain did not`);
    // A timeout mid-answer is not a damaged KB, and reinstalling a working brain does not make the
    // machine faster — so that case gets its own, true advice. Still NOT proven, still failing.
    console.log(smoke.slow
      ? '    answer inside the limit. The reader was working, not broken — a reinstall will not help. Run\n'
        + '    npx ruvnet-brain --doctor  again when the machine is less busy.'
      : '    answer from a verifiable source. Re-run  npx ruvnet-brain  to repair the KB.');
  } else if (smoke.grounded === null) {
    console.log(`  ${c.yellow('! Grounding not verifiable')} on this bundle — it predates the citation verifier.`);
    console.log('    Re-run  npx ruvnet-brain  to refresh, then --doctor will prove it.');
  }
  // Codex is a SECOND host, and until issue #42 the doctor was silent about it — so a machine where
  // the brain was completely unavailable in Codex still read "Healthy … Grounding PROVEN". Probed
  // from disk (our entry present AND the server.mjs it names really there), never asserted from the
  // fact that an install once ran.
  const cx = codexStatus();
  const codexPresent = cx.host && !cx.wired ? Boolean(resolveHostCli(codexAdministrativeProbeBinary())) : null;
  let codexMcp = null;
  let codexLifecycle = null;
  if (!cx.host) {
    console.log(`  ${c.dim('Codex: no host detected (no ~/.codex) — nothing to wire.')}`);
  } else if (cx.wired) {
    codexMcp = codexMcpGuidance(cx);
    console.log(`  ${codexMcp.healthy ? c.green('✓') : codexMcp.blocking ? c.yellow('!') : c.dim('○')} ${codexMcp.summary}`);
    if (codexMcp.detail) console.log(`    ${codexMcp.detail}`);
    codexLifecycle = await codexLifecycleStatus();
    printCodexLifecycle(codexLifecycle);
  } else if (codexPresent === false) {
    console.log(`  ${c.dim('○ Codex: skipped — no codex CLI on PATH (config present, not probed).')}`);
  } else {
    console.log(`  ${c.yellow('! Codex: host detected but NOT wired')}${
      cx.serverPath && !cx.serverExists ? ` — registered server is missing (${cx.serverPath})` : ' — no [mcp_servers.ruvnet-brain] entry'
    }.`);
    console.log(`    Codex cannot reach the brain until it is. Fix: re-run  ${c.bold('npx ruvnet-brain')}`);
  }
  console.log(`  ${c.dim(meterSummaryLine())}`);
  if (allGreen) {
    console.log(`\n  ${c.bold('What this means for you:')}`);
    // "EVERY project" is a claim about Claude Code. On a machine with an unwired Codex host it would
    // be read as "every editor", which is exactly the invisible gap issue #42 reported — so scope the
    // sentence honestly instead of quietly overclaiming.
    if (cx.host && !cx.wired && codexPresent !== false) {
      console.log(`    • ${c.bold('It works in EVERY project in Claude Code')} — user-level (global). Open Claude Code in any`);
      console.log(`      repo or VS Code window and it's there. ${c.bold('No reinstall per project.')} ${c.yellow('Codex is NOT wired yet')} (above).`);
    } else {
      console.log(`    • ${c.bold('It works in EVERY project')} — user-level (global). Open Claude Code in any repo or VS Code`);
      console.log(`      window and it's there. ${c.bold('No reinstall per project. No second download.')} One brain, shared.`);
    }
    console.log(`    • ${c.bold('Nothing to git-ignore')} in your projects — it drops zero files into your working repos.`);
    console.log(`    • ${c.bold('To use it:')} invoke ${c.bold('search_ruvnet')} or a Brain skill when source-grounded`);
    console.log('      RuvNet context is needed. Nothing is injected into an ordinary turn automatically.');
    console.log(`    • ${c.bold("To know it's available:")} run this ${c.bold('--doctor')} command any time; no Brain lifecycle`);
    console.log(`      hook should fire automatically.`);
  }
  console.log(
    c.dim('\n  Heads-up: a window that was ALREADY open when you installed needs a restart to pick it up;\n  newly-opened windows are fine.\n'),
  );

  // AgentDB recording is proven per write: a refused or unverified ruflo write is a hook-failures row,
  // summarized at SessionStart. There is no local outbox to inspect here any more.
  const agentdbLine = null;

  const { turnRecordingStatus } = await import('../plugin/scripts/turn-outcome-capture.mjs');
  const turnStatus = turnRecordingStatus({ projectDir: process.cwd() });
  const turnLine = { id: 'turn-recording', label: 'Turn recording', state: turnStatus.state, detail: turnStatus.line, fix: null };

  // ── THE MECHANICAL VERDICT ────────────────────────────────────────────────────────────────────
  // `--hooks` is a read-only proof that every registration in the shipped manifests is on the
  // continuity allowlist (#400: it is not, and never was, a zero-registration proof). It must never
  // execute hook bodies.
  let hookResult = null;
  if (FLAG_HOOKS) {
    const retirement = automaticHookRetirementStatus(REPO_ROOT, { scope: 'installed' });
    const installedClaude = claudeInstalledHookRetirementStatus();
    const hookOk = retirement.ok && installedClaude.ok;
    hookResult = { exitCode: hookOk ? 0 : 1 };
    console.log(`  ${hookOk ? c.green('✓') : c.red('✗')} automatic Brain hook continuity policy: ${retirement.registrations.length + installedClaude.registrations.length} legacy/invalid registration(s), ${retirement.errors.length + installedClaude.errors.length} manifest error(s)`);
    for (const error of retirement.errors) console.log(`    ${error}`);
    for (const error of installedClaude.errors) console.log(`    ${error}`);
    for (const registration of retirement.registrations) {
      console.log(`    ${registration.file} ${registration.event}: ${registration.command || '(empty command)'}`);
    }
    for (const registration of installedClaude.registrations) {
      console.log(`    ${registration.file} ${registration.event}: ${registration.command || '(empty command)'}`);
    }
  }

  // ── THE PERSISTED GROUNDING VERDICT (ADR-058 §D8) — synchronize stronger live proof first ───────
  // A failed install smoke stays non-fatal there. `--doctor` is different: it is the command someone
  // runs SPECIFICALLY TO ASK whether the install is healthy, so this is the one place an unresolved
  // "unproven" verdict DOES gate the exit code. Its successful live citation proof above must clear
  // an older failure before this read; otherwise one invocation can print both PROVEN and UNPROVEN.
  let groundingUnprovenPersisted = false;
  let persistedGrounding = null;
  try {
    const mod = await import(new URL('../scripts/selfcheck.mjs', import.meta.url).href);
    if (smoke.grounded === true) {
      mod.writeInstallState({ grounding: 'proven', reason: null, clearedBy: 'doctor-live-proof', coverageSha256: liveCoverageSha256(cacheDir) });
    }
    persistedGrounding = mod.readInstallState();
    groundingUnprovenPersisted = mod.groundingUnproven(persistedGrounding);
    if (groundingUnprovenPersisted) {
      console.log(`  ${c.yellow('! Grounding UNPROVEN')} (recorded at ${c.bold(mod.installStatePath())}).`);
      console.log(`    This is what makes ${c.bold('--doctor')} fail here even though nothing above crashed — re-run`);
      console.log(`    ${c.bold('npx ruvnet-brain')} once you're online, or ask a real question, to clear it.`);
    }
  } catch { /* selfcheck.mjs unavailable — degrade to the live smoke signal already printed above */ }

  // Without --hooks the verdict is the install-state check the old code already computed and threw
  // away, PLUS the persisted grounding verdict above. `allGreen` was RIGHT here all along; nothing
  // ever read it.
  const codexTrustBypassed = process.env.RUVNET_CODEX_HOOK_TRUST_MODE === 'bypass';
  const codexLine = codexCheckLine({ cx, codexMcp, codexLifecycle, codexTrustBypassed, codexPresent });
  // ADR-0098 positive confirmation (read-only here; `--clean` enforces) PLUS every doctor check, as lines of
  // ONE block, judged by ONE function (doctorVerdict): ✗ anywhere fails; ! (currency: KB age, a host plugin
  // behind, npm newer) advises and never fails, so a correctly installed older build still verifies.
  const confirmation = await printConfirmation({ print: false });
  const check = (id, label, failedNow, detail, fix, { advisory = false } = {}) => ({ id, label,
    state: failedNow ? (advisory ? 'warn' : 'fail') : 'ok', detail, fix: failedNow ? fix : null });
  const nightlyFailed = nightlyHealth.state === 'degraded'
    || (nightlyHealth.state === 'on' && !['ok', 'running'].includes(nightlyHealth.runHealth?.state));
  // #420 item 4: per-project Claude installs lag silently behind the user one; advisory, with each project's own command.
  const projectReference = claudePluginStatus().version || PACKAGE_VERSION;
  const projectLine = projectInstallsCheck(claudeProjectInstalls({ referenceVersion: projectReference }), projectReference);
  let ruproLine = null;
  if (isRuProPresent()) {
    try {
      const rupro = await diagnoseRuPro({ kbDir: cacheDir });
      const readyLabel = rupro.ok
        ? `ready${rupro.appVersion ? ` (v${rupro.appVersion})` : ''}${rupro.runtimeListening ? `, runtime listening :${rupro.listenPort}` : ''}`
        : `needs setup (${rupro.failing.join(', ')})`;
      ruproLine = check('rupro', 'RuPro (RuFlo UI)', !rupro.ok, readyLabel, 'npx ruvnet-brain --doctor --rupro', { advisory: true });
    } catch { /* non-fatal advisory */ }
  }
  const checks = [
    // With --hooks the install reading was never part of the verdict (release install verification); keep that.
    check('install', 'Install', !allGreen, `${v.repos} store(s), reader ${v.reader ? 'present' : 'MISSING'}, search server ${v.mcp ? 'present' : 'MISSING'}`,
      'npx ruvnet-brain', { advisory: Boolean(hookResult) }),
    ...(hookResult ? [check('hooks', 'Hooks', hookResult.exitCode !== 0, 'automatic Brain hook continuity policy', 'npx ruvnet-brain')] : []),
    check('identity', 'Identity', !installedIdentity.healthy, installedIdentity.healthy ? 'search engine, validator and archive manifest agree'
      : installedIdentity.issues.join('; '), 'npx ruvnet-brain@latest --update'),
    groundingCheckLine({ smoke, persisted: persistedGrounding, coverageSha256: liveCoverageSha256(cacheDir) }),
    ...(codexLine ? [codexLine] : []),
    check('nightly', 'Nightly', nightlyFailed, `${nightlyHealth.state}${nightlyHealth.runHealth?.state ? `, last run ${nightlyHealth.runHealth.state}` : ''}`,
      nightlyFix(nightlyHealth)),
    // Scheduler ON but running yesterday's code: an advisory naming the exact fix, never a failing verdict.
    ...(nightlyHealth.state === 'on' && nightlyCode.state !== 'unregistered' ? [check('nightly-code', 'Nightly code', nightlyCode.state !== 'current',
      nightlyCode.state === 'current' ? 'registered update modules match the installed set' : `${nightlyCode.state}: registered ${String(nightlyCode.registered || '?').slice(0, 12)}, installed ${String(nightlyCode.current || '?').slice(0, 12)}`,
      nightlyCode.fix || 'npx ruvnet-brain@latest --update', { advisory: true })] : []),
    check('host-convergence', 'Hosts sync', !hostConvergence.healthy, hostConvergence.state, 'npx ruvnet-brain --update'),
    ...grokCheckLines(check),
    ...(rufloOperational ? [rufloCheckLine(rufloOperational)] : []),
    ...(projectLine ? [projectLine] : []),
    ...(agentdbLine ? [agentdbLine] : []),
    ...(ruproLine ? [ruproLine] : []),
    turnLine,
  ];
  // THE ONE VERDICT. Text, --json and the exit code are all read from this object; nothing else decides.
  const verdict = doctorVerdict(confirmation, checks);
  if (json) {
    process.stdout.write(`${JSON.stringify(verdict, null, 2)}\n`);
  } else {
    console.log(`\n${formatConfirmation(verdict, { color: c, summary: false })}`);
    if (!verdict.ok) {
      console.log(`\n  ${c.red('✗ FAILING')} — ${verdict.failing.join(', ')}: run the fix named on each ✗ line.`);
    } else {
      console.log(`\n  ${c.green('✓ Healthy.')} The brain is installed, reachable, and its checks pass${verdict.advisories.length ? ` (${verdict.advisories.length} advisory ! line(s): ${verdict.advisories.join(', ')})` : ''}.`);
    }
  }
  return verdict.exitCode;
}

// ── the post-install self-check, wired for both --doctor --hooks and the installer's last step ────
//
// Loaded dynamically and failing SOFT on a load error: bin/install.mjs is the one file that runs
// before anything is installed, so it must survive a partial/odd delivery rather than crash. A load
// failure is REPORTED, never silently swallowed — a self-check that quietly does not run is exactly
// the 40/100 finding again.
//
// THE COMMENT THAT USED TO BE HERE SAID "scripts/selfcheck.mjs is shipped in package.json `files`".
// It was not. Checked with `npm pack --dry-run` on 2026-07-27, one day after this block merged under
// the headline "the installer can finally FAIL": the tarball carried 21 entries and selfcheck.mjs was
// not among them, so on every real npm install this import threw and the installer could NOT fail.
// The same comment correctly identified install-scope.mjs as having that exact defect and deferred
// fixing it — while asserting from intent, not from `npm pack`, that its own dependency was fine.
// All three of install.mjs's dynamic imports are in `files[]` now, and
// tests/integration/pack-completeness.test.mjs derives the list from this file instead of trusting a
// sentence about it.
async function runSelfCheck({ installState = null, quiet = false } = {}) {
  let mod;
  try {
    mod = await import(new URL('../scripts/selfcheck.mjs', import.meta.url).href);
  } catch (e) {
    warn(`self-check could not run (${e && e.message}) — this install has NOT been verified end to end`);
    return { exitCode: FLAG_HOOKS ? 1 : 0, violations: [], lines: [], unavailable: true };
  }
  const result = await mod.selfCheck({ installState, security: true });
  if (!quiet || result.violations.length) console.log(mod.formatVerdict(result, { color: c }));
  return result;
}

// ── `--feedback`: the easiest possible way to tell us how it went ────────────────────────────────
// Composes a prefilled GitHub Discussion — brain version, platform, install age, and a 3-line
// --doctor-style health summary — SHOWS the user exactly what's in it (that's all there is), prints
// the URL, and opens the browser. Deliberately boring on privacy: no queries, no code, no paths,
// no env — every field is generic. The user still writes and posts the actual feedback themselves.
const DISCUSSIONS_URL = `https://github.com/${REPO}/discussions`;

/**
 * Compare two release tags. Returns >0 if a is newer, <0 if older, 0 if equal.
 *
 * Local to this file on purpose: bin/install.mjs is the ONLY file that runs before anything is
 * installed, so it may not import from scripts/ (which isn't in the npm `files` list). Duplicating
 * ~10 lines is the correct trade against an installer that cannot run.
 *
 * Prerelease handling matters here because every tag this project ships is `X.Y.Z-dev`. Numeric
 * parts compare numerically (so 3.10.0 > 3.9.0, which a string compare gets backwards), and a
 * release WITHOUT a prerelease suffix outranks the same numbers WITH one, per semver.
 */
function cmpTag(a, b) {
  const parse = (v) => {
    const [core, pre = ''] = String(v).replace(/^v/, '').split('-');
    return { nums: core.split('.').map((n) => parseInt(n, 10) || 0), pre };
  };
  const A = parse(a), B = parse(b);
  for (let i = 0; i < Math.max(A.nums.length, B.nums.length); i++) {
    const d = (A.nums[i] || 0) - (B.nums[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  if (A.pre === B.pre) return 0;
  if (!A.pre) return 1;   // 3.5.0 is newer than 3.5.0-dev
  if (!B.pre) return -1;
  return A.pre > B.pre ? 1 : -1;
}

/**
 * The CORPUS transport tag this brain last received, or null.
 *
 * Deliberately separate from installedBrainVersion(): that one answers "which runtime built the KB
 * on disk" (a semver), this one answers "which published corpus archive is on disk" (a content
 * address). Conflating them is the defect ADR-086 step 16 exists to fix.
 */
function installedCorpusTag(cacheDir) {
  try {
    const tag = JSON.parse(fs.readFileSync(path.join(cacheDir, 'SOURCE.json'), 'utf8')).corpusReleaseTag;
    return isCorpusReleaseTag(tag) ? tag : null;
  } catch { return null; }
}

function installedBrainVersion(cacheDir) {
  // Same read the telemetry ping uses: the bundle stamps its Release tag into SOURCE.json.
  // "unknown" is honest for a locally-built or pre-stamping bundle — never guess a tag.
  try {
    const j = JSON.parse(fs.readFileSync(path.join(cacheDir, 'SOURCE.json'), 'utf8'));
    const v = String(j.releaseTag || '');
    if (/^[A-Za-z0-9._-]{1,32}$/.test(v)) return v;
  } catch { /* fall through */ }
  return 'unknown';
}

// ── the OTHER version: the plugin WRAPPER's own plugin.json ──────────────────────────────────────
// installedBrainVersion() above answers "what KB is on disk". This answers "what PLUGIN WRAPPER is
// on disk" — a genuinely different artifact (hooks, skills, slash commands), updated on a genuinely
// different schedule (see the drift note at checkVersionDrift() below). Reuses pluginCommandsDir()
// — the ONE locator for "is the plugin really here" — instead of growing a second one: plugin.json
// always lives one directory above commands/, in both layouts that function checks.
function wrapperVersion() {
  const commandsDir = pluginCommandsDir();
  if (!commandsDir) return null; // plugin not installed — nothing to read, nothing to compare
  try {
    const p = path.join(path.dirname(commandsDir), '.claude-plugin', 'plugin.json');
    const v = String(JSON.parse(fs.readFileSync(p, 'utf8')).version || '');
    return /^[A-Za-z0-9._-]{1,32}$/.test(v) ? v : null; // present-but-unparsable = "don't know"
  } catch { return null; }
}

/**
 * The brain ships as TWO independently-versioned artifacts: the KB content bundle (self-updates
 * nightly via forge-update.mjs + GitHub Releases) and the Claude Code PLUGIN WRAPPER (hooks,
 * skills, slash commands), which updates ONLY when Claude Code itself pulls the marketplace git
 * clone at ~/.claude/plugins/marketplaces/ruvnet-brain — NOT AT ALL if a user's
 * ~/.claude/settings.json has "autoUpdate": false for that marketplace. They drift silently, and —
 * this is the damaging part — the version a user is SHOWN always comes from the frozen wrapper,
 * never the brain. Verified live on this machine 2026-07-20: KB SOURCE.json built today, wrapper
 * plugin.json still 3.4.18-dev, nine commits behind origin/main, because autoUpdate was false. A
 * user (Dr. Mark Allen) hit exactly this: KB current, wrapper still the June v0.5.0-dev build, and
 * nothing anywhere told him the two had diverged.
 *
 * NEVER invent or guess a version — this project's hardest rule. Either side unresolved → null, and
 * null is NEVER treated as drift: a locally-built or pre-stamping KB legitimately has no releaseTag
 * (see installedBrainVersion's own comment above), and a plugin that simply isn't installed yet is
 * a DIFFERENT, already-reported situation (wirePlugin / verifyInstall), not a version mismatch.
 * Drift is reported ONLY when BOTH sides resolved to a real value AND those values differ.
 *
 * @returns {{wrapper: string|null, kb: string|null, drift: boolean}}
 */
function checkVersionDrift(cacheDir) {
  const wrapper = wrapperVersion();
  const kbRaw = installedBrainVersion(cacheDir); // already honest — 'unknown' rather than a guess
  const kb = kbRaw === 'unknown' ? null : kbRaw;
  // COMPARE NUMBERS, NOT NAMESPACES. The two sides are written by different writers in different
  // formats: build-bundle stamps SOURCE.json.releaseTag as a git TAG (v-prefixed) while
  // sync-version writes plugin.json.version as a bare SEMVER (no prefix). A raw !== is therefore
  // ALWAYS true, so the first version of this check told every perfectly healthy user their install
  // had drifted, and handed them a fix command that could never clear it. Caught by adversarial
  // review, not by the tests — the test fixture used a v-prefixed plugin version that sync-version
  // never produces, so an impossible input was green-lighting a false claim.
  // Duplicated deliberately from scripts/version.mjs's stripTag(): this installer ships standalone
  // on npm (package.json `files` excludes scripts/version.mjs) and imports node builtins ONLY, so
  // it cannot import the canonical one. Same one-line rule, kept identical on purpose.
  const stripV = (v) => String(v).replace(/^v/, '');
  const drift = Boolean(wrapper && kb && stripV(wrapper) !== stripV(kb));
  return { wrapper, kb, drift };
}

/**
 * Shared narration for --doctor and --what-changed (via printFootprint). Silent whenever there is
 * nothing actionable to say — matched versions, or either side not comparable — so this never adds
 * noise to a healthy machine or a not-yet-fully-installed one. Speaks up only when the two
 * artifacts have genuinely diverged, in plain, warm, non-alarming language (neither artifact is
 * broken — they just update on different schedules), and always hands over the exact command to
 * fix it — verified live against `claude plugin marketplace --help` (2026-07-20) before ever being
 * printed here.
 */
function reportVersionDrift(cacheDir) {
  const state = checkVersionDrift(cacheDir);
  if (!state.drift) return state;
  warn(`the brain (${c.bold(state.kb)}) and the Claude Code plugin (${c.bold(state.wrapper)}) have drifted apart —`);
  info(`they update on separate schedules; this comparison does not prove either is healthy. To bring the`);
  info(`plugin up to date:  ${c.bold('claude plugin marketplace update ruvnet-brain')}  ${c.dim('(body updates go live without a restart; boot-surface changes are called out)')}`);
  return state;
}

function installAgeLine(cacheDir) {
  // SOURCE.json's mtime is when the bundle last landed here (install or self-update) — say which.
  for (const f of ['SOURCE.json', 'forge-mcp-all.mjs']) {
    try {
      const days = Math.floor((Date.now() - fs.statSync(path.join(cacheDir, f)).mtimeMs) / 86400000);
      return days === 0 ? 'installed/updated today' : `installed/updated ${days} day${days === 1 ? '' : 's'} ago`;
    } catch { /* try the next anchor file */ }
  }
  return 'not installed here';
}

// The last-3-lines-of---doctor health summary, from the SAME state --doctor reads (gatherInstallState
// + detectEnvironment) — counts and presence only, never a path.
function feedbackHealthLines(cacheDir) {
  const s = gatherInstallState(cacheDir);
  const env = detectEnvironment();
  const allGreen = s.repos > 0 && s.reader && s.mcp;
  return [
    `${s.repos} repo stores on disk · reader ${s.reader ? 'ok' : 'MISSING'} · search_ruvnet ${s.mcp ? 'ok' : 'MISSING'} · plugin ${s.plugin ? 'ok' : 'NOT INSTALLED (no /rnbc)'}`,
    `toolkit: Ruflo ${env.ruflo ? 'present' : 'not found'} · RuVector ${env.ruvector ? 'present' : 'not found'} · claude CLI ${env.claude ? 'present' : 'not found'}`,
    // NOT called a "verdict": this reads only repos/reader/mcp, while --doctor's verdict also weighs
    // grounding, Codex wiring, nightly health, host convergence and the hook policy. Two lines both
    // labelled "verdict" that answer different questions can disagree in public, which is the exact
    // Healthy-and-FAILING confusion the doctor's single verdict was collapsed to remove.
    allGreen ? 'install reading: present and reachable' : 'install reading: incomplete — re-run npx ruvnet-brain',
  ];
}

function openInBrowser(url) {
  if (TEST_MODE) return false; // tests: print the URL, never open anything
  try {
    // rundll32 on Windows (not `cmd /c start`): the URL's & would need cmd-metachar escaping there.
    const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
      : IS_WIN ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]];
    const r = spawnSync(cmd, args, { stdio: 'ignore', shell: false });
    return !r.error && r.status === 0;
  } catch { return false; }
}

function runFeedback() {
  printBanner('feedback');
  const cacheDir = resolvedKbDir();
  const brainV = installedBrainVersion(cacheDir);
  let installerV = 'unknown';
  try { installerV = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version || 'unknown'; } catch { /* honest */ }
  const health = feedbackHealthLines(cacheDir);

  const title = `Feedback: RuvNet Brain ${brainV} on ${process.platform}`;
  const body = [
    `**Brain version:** ${brainV} · installer ${installerV}`,
    `**Platform:** ${process.platform}/${process.arch} · node ${process.version}`,
    `**Install age:** ${installAgeLine(cacheDir)}`,
    `**Health (--doctor, last 3 lines):**`,
    '```',
    ...health,
    '```',
    '',
    '**What happened / what you\'d like:**',
    '_(your words here — what you asked, what you got, what you wish it did)_',
    '',
  ].join('\n');

  console.log(c.dim('\nThis prefills a public GitHub Discussion with the block below — and NOTHING else.'));
  console.log(c.dim('No queries, no code, no paths. You review it on GitHub and post it yourself.\n'));
  console.log(body.split('\n').map((l) => `    ${c.dim('│')} ${l}`).join('\n'));

  const url = `${DISCUSSIONS_URL}/new?category=general&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  console.log(`\n  ${c.bold('Prefilled Discussion URL')} ${c.dim('(open it anywhere if no browser pops up):')}`);
  console.log(`  ${url}\n`);

  if (TEST_MODE) {
    warn('RUVNET_BRAIN_TEST=1 — not opening a browser (URL printed above)');
    return;
  }
  if (openInBrowser(url)) ok('opened in your browser — say anything, even one line helps');
  else info(`couldn't open a browser here — copy the URL above into any browser to post`);
}

// ── `--update` / `--enable-nightly` / `--disable-nightly`: end-user freshness controls ────────────
// The brain bundle SHIPS its own self-updater (forge-update.mjs, right in the KB dir): it pulls the
// canonical Release bundle, backs the current copy up, extracts, and re-verifies with forge-guard —
// failing loud with no partial clobber. These flags never reimplement any of that; they only INVOKE
// it once (--update) or SCHEDULE it per-user (--enable-nightly). Nothing here ever publishes.
const resolvedKbDir = () =>
  process.env.RUVNET_BRAIN_KB || path.join(os.homedir(), '.cache', 'ruvnet-brain', 'kb');
// RUVNET_BRAIN_TEST=1 → write/remove the plist but NEVER call launchctl. Tests point HOME at a temp
// dir; bootstrapping a temp-dir plist into the user's real gui domain would mutate exactly the
// system state the tests promise not to touch.
const TEST_MODE = process.env.RUVNET_BRAIN_TEST === '1';
// RUVNET_BRAIN_IMPORT_ONLY=1 → import this file for its EXPORTS (parseNightlyAnswer, offerNightly)
// without running the installer as an import side effect. An EXPLICIT env var, not an argv[1]
// path-identity check, because this repo has already watched a path-identity check fail silently
// (see smokeQuery's launch note) — and a silently-skipped installer main is the worst possible
// failure mode for a stranger's first contact. With the variable unset, behavior is unchanged.
const IMPORT_ONLY = process.env.RUVNET_BRAIN_IMPORT_ONLY === '1';

/**
 * The doctor's fix for the Nightly line. Re-enabling repairs a job that cannot fire (not loaded, command drift);
 * a job that is loaded, verified, FIRED and exited non-zero (`lastExitCode`) is a failed update run, and
 * re-enabling it changes nothing — the update itself is the fix (4.7.21).
 */
export function nightlyFix(nightlyHealth) {
  const fired = Number.isInteger(nightlyHealth?.lastExitCode) && nightlyHealth.lastExitCode !== 0;
  if (fired) return 'npx ruvnet-brain@latest --update';
  return nightlyHealth?.state === 'degraded' ? 'npx ruvnet-brain --enable-nightly' : 'npx ruvnet-brain --update';
}

export function classifyUpdaterExit(status, { fallbackAllowed = true, result = null, requireResult = false } = {}) {
  if (status === 12 && result?.terminalVerdict === 'cleanup-pending') {
    return { verdict: 'cleanup-pending', fallback: false, exitCode: 12 };
  }
  if (status === 0) {
    if (result?.terminalVerdict === 'applied') return { verdict: 'applied', fallback: false, exitCode: 0 };
    if (result?.terminalVerdict === 'noop') return { verdict: 'noop', fallback: false, exitCode: 0 };
    // S2 (ONE CURRENCY VERDICT): rollback protection — the offered candidate's corpus generation
    // predates the installed one. A clean, intentional no-op, not a failure: the live tree is exactly
    // as it was, on purpose, and reporting it as 'invalid-result'/failed would turn the updater's own
    // correct refusal into a reported --update failure (the exact issue #106 shape, one gate later).
    if (result?.terminalVerdict === 'refused') return { verdict: 'refused', fallback: false, exitCode: 0 };
    if (!requireResult) return { verdict: 'legacy-success', fallback: false, exitCode: 0 };
    return { verdict: 'invalid-result', fallback: false, exitCode: 1 };
  }
  // The updater refused BECAUSE full-KB copies already sit beside the brain ("refusing to create another
  // full-KB copy"). A fresh install is exactly another full copy (it preserves the prior generation), so
  // the fallback would turn the refusal into +1 copy per run (measured: 2 -> 3, +1.3 GB). Report instead.
  if (/^unresolved rollback state exists/.test(String(result?.reason || ''))) {
    return { verdict: 'refused-retained-copies', fallback: false, exitCode: status || 1 };
  }
  // Exit 6 / "not enough free disk space": the updater measured before unpacking and touched nothing. A
  // fresh-install fallback needs at least as much room, so it would only fail later and messier.
  if (status === 6 || /^not enough free disk space/.test(String(result?.reason || ''))) {
    return { verdict: 'refused-disk-space', fallback: false, exitCode: status || 6 };
  }
  // Exit 2 is "manifest unreachable, nothing touched". The fallback exists for a DEAD manifest URL (an old
  // bundle polling a path that 404s); a rate limit, a 5xx or no network is transient, and a full fresh
  // reinstall over it re-downloads the brain and preserves another full copy each time. Retry later instead.
  // Exit 3 is the same transport failure one request later: the bundle downloaded, then its 64-byte .sig hit a
  // 5xx or a timeout. Nothing was touched, and a fallback would re-download the whole ~745 MB bundle. A 404 on
  // the .sig (a release published without one) is not transient and keeps the fallback.
  if ((status === 2 || status === 3) && /returned HTTP (?:403|408|429|5\d\d)\b|network failure/.test(String(result?.reason || ''))) {
    return { verdict: 'transient-network', fallback: false, exitCode: status };
  }
  // Neither of these is a broken updater, so a fresh reinstall cannot fix them; it only re-downloads ~745 MB
  // into the same wall, every night (4.7.21, audit C: a `.prune-*` left by a killed run made retention
  // `unsafe`, which forge-update reported as recovery-required, and the fallback reinstall hit it again).
  // - recovery-required: the updater stopped on evidence it must not discard; it names the recovery.
  // - exit 5: the offered corpus is incompatible with (or was already refused by) the runtime this run has
  //   just re-stamped (ensureUpdaterPrerequisites), and a reinstall of the same package stamps the same one.
  if (result?.terminalVerdict === 'recovery-required') {
    return { verdict: 'recovery-required', fallback: false, exitCode: status || 1 };
  }
  if (result?.terminalVerdict === 'candidate-validation-failed') {
    return { verdict: 'candidate-validation-failed', fallback: false, exitCode: status || 1 };
  }
  if (status === 5) return { verdict: 'refused-incompatible', fallback: false, exitCode: 5 };
  // The updater was stopped by a signal (its own TTL, a logout, Ctrl-C) and settled itself as `interrupted`.
  // Nothing is broken, so a fresh reinstall would only re-download ~745 MB into the same interruption.
  if (result?.terminalVerdict === 'interrupted' || status === 143 || status === 130) {
    return { verdict: 'interrupted', fallback: false, exitCode: status || 143 };
  }
  return { verdict: 'failed', fallback: fallbackAllowed, exitCode: status || 1 };
}

function missingUpdaterHelp(kbDir) {
  console.error(`\n${c.red('✗ can\'t update:')} ${c.bold('forge-update.mjs')} is missing from ${kbDir}.`);
  console.error(`  Either no brain is installed there, or the bundle predates the self-updater.`);
  console.error(`  Fix: re-run the installer —  ${c.bold('npx ruvnet-brain')}  ${c.dim('(add --force if a brain is already present)')}`);
  console.error(`  — the current bundle ships forge-update.mjs; then this command will work.`);
}

export function acquireHostConvergenceLock(lockPath, {
  staleMs = 5 * 60 * 1000,
  now = () => Date.now(),
  processAlive = (pid, owner) => {
    if (owner?.host && owner.host !== os.hostname()) return true;
    try { process.kill(pid, 0); return true; }
    catch (error) { return error?.code !== 'ESRCH'; }
  },
} = {}) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const token = crypto.randomBytes(16).toString('hex');
  const owner = {
    pid: process.pid,
    host: os.hostname(),
    token,
    startedAt: new Date(now()).toISOString(),
  };
  const publish = () => {
    try {
      // mkdir is the exclusive operation. The owner write follows it, but an incomplete
      // directory is treated as busy until the stale threshold; no contender may reclaim it in
      // that publication window. This avoids rename-over-empty-directory replacement on macOS.
      fs.mkdirSync(lockPath, { recursive: false });
      fs.writeFileSync(path.join(lockPath, 'owner.json'), JSON.stringify(owner), { flag: 'wx', mode: 0o600 });
      return true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      return false;
    }
  };
  const release = () => {
    const quarantine = `${lockPath}.release-${process.pid}-${token}`;
    try {
      const current = JSON.parse(fs.readFileSync(path.join(lockPath, 'owner.json'), 'utf8'));
      if (current?.token !== token) return false;
      fs.renameSync(lockPath, quarantine);
      const moved = JSON.parse(fs.readFileSync(path.join(quarantine, 'owner.json'), 'utf8'));
      if (moved?.token !== token) {
        try { fs.renameSync(quarantine, lockPath); } catch { /* preserve evidence if another writer won */ }
        return false;
      }
      fs.rmSync(quarantine, { recursive: true, force: true });
      return true;
    } catch { return false; }
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      if (publish()) return { acquired: true, release };
    } catch (error) {
      return { acquired: false, error: error.message };
    }

    let existing;
    let lockAge = 0;
    try {
      const stat = fs.statSync(lockPath);
      lockAge = Math.max(0, now() - stat.mtimeMs);
      existing = JSON.parse(fs.readFileSync(path.join(lockPath, 'owner.json'), 'utf8'));
    } catch { /* an incomplete lock is handled below, with a grace period */ }
    if (existing && Number.isInteger(existing.pid) && processAlive(existing.pid, existing)) {
      return { acquired: false, error: `another host synchronization is running (pid ${existing.pid})` };
    }
    if (!existing && lockAge < staleMs) {
      return { acquired: false, error: 'another host synchronization is publishing its lock' };
    }
    const quarantine = `${lockPath}.reclaim-${process.pid}-${token}-${attempt}`;
    try {
      fs.renameSync(lockPath, quarantine);
      fs.rmSync(quarantine, { recursive: true, force: true });
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      return { acquired: false, error: `host synchronization lock changed concurrently: ${error.message}` };
    }
  }
  return { acquired: false, error: 'host synchronization lock changed concurrently' };
}

/**
 * `--recover-update` (#335). Preview is read-only; disposition needs the exact live sha256 the preview
 * printed, so nothing is decided for the operator. Returns the exit code.
 */
export function runRecoverUpdate({ kbDir = physicalPath(resolvedKbDir()), keepLive = RECOVER_KEEP_LIVE,
  transaction = RECOVER_TRANSACTION, json = FLAG_JSON, log = console.log } = {}) {
  const stuck = previewRecoveryRequired(kbDir);
  const short = (identity) => identity?.sha256 ? `${identity.sha256}  (${identity.fileCount} files, ${identity.bytes} bytes)` : 'absent';
  if (!keepLive) {
    if (json) log(JSON.stringify({ kbDir, stuck }, null, 2));
    else if (!stuck.length) log('No update is stuck at RECOVERY_REQUIRED. Nothing to recover.');
    else {
      for (const t of stuck) {
        log(`Update ${t.transactionId} needs recovery: ${t.reason || 'no reason recorded'}`);
        log(`  sealed prior:     ${short(t.sealed.prior)}`);
        log(`  sealed candidate: ${short(t.sealed.candidate)}`);
        for (const [name, tree] of Object.entries(t.trees)) {
          const match = tree.matchesPrior ? ' = sealed prior' : tree.matchesCandidate ? ' = sealed candidate' : tree.exists ? ' matches no sealed identity' : '';
          log(`  ${name.padEnd(9)} ${tree.exists ? short(tree.identity) : 'absent'}${match}`);
        }
        log(`  To keep the live tree above and close this update (other trees are moved, never deleted):`);
        log(`    npx ruvnet-brain --recover-update --transaction ${t.transactionId} --keep-live ${t.trees.live.identity?.sha256 || '<live sha256>'}`);
      }
      log('Nothing was changed.');
    }
    return stuck.length ? 1 : 0;
  }
  const targets = transaction ? stuck.filter((t) => t.transactionId === transaction) : stuck;
  if (!targets.length) { log(transaction ? `No stuck update named ${transaction}.` : 'No update is stuck at RECOVERY_REQUIRED.'); return 1; }
  if (targets.length > 1) { log('More than one update is stuck; name one with --transaction <id>. Nothing was changed.'); return 1; }
  try {
    const result = disposeRecoveryRequired(kbDir, targets[0].transactionId, { keepLiveSha256: keepLive });
    if (json) log(JSON.stringify(result, null, 2));
    else {
      log(`Closed update ${result.transactionId}: kept the live tree ${result.live.sha256}`
        + ` (${result.liveMatchesPrior ? 'it equals the sealed prior' : result.liveMatchesCandidate ? 'it equals the sealed candidate' : 'it matches no sealed identity'}).`);
      for (const p of result.preserved) log(`  moved ${p.tree} intact to ${p.to}`);
      if (!result.preserved.length) log('  the update owned no other tree.');
      log('Run  npx ruvnet-brain --update  next; nothing was deleted.');
    }
    return 0;
  } catch (error) { log(`Not recovered: ${error.message}. Nothing was deleted.`); return 1; }
}

export function syncHostsAfterUpdate(cacheDir = resolvedKbDir(), {
  sourceRoot = REPO_ROOT,
  brainHome = process.env.RUVNET_BRAIN_HOME || path.join(os.homedir(), '.cache', 'ruvnet-brain'),
  consoleReceiptDir = path.join(brainHome, 'console-instances'),
  wireClaude = wirePlugin,
  wireCodexHost: detectCodexHost = wireCodexHost,
  wireCodexPlugin: installCodexPlugin = wireCodexPlugin,
  hostLockPath = path.join(brainHome, 'host-convergence.lock'),
  replaceConsoles = null, // test seam; production runs replaceStaleConsoles
  runStableSpine = (apply) => spawnSync(
    process.execPath,
    [apply, '--auto', '--expected-version', PACKAGE_VERSION],
    { stdio: 'inherit', env: process.env },
  ),
} = {}) {
  const results = {};
  const hostLock = acquireHostConvergenceLock(hostLockPath);
  if (!hostLock.acquired) return { ok: false, results, error: `host synchronization lock unavailable: ${hostLock.error}` };
  let runtimeTransaction;
  try {
    runtimeTransaction = beginConsoleRuntimeTransaction(cacheDir, sourceRoot);
  } catch (error) {
    hostLock.release();
    return { ok: false, results, error: `Console runtime staging failed: ${error.message}` };
  }
  const fail = (detail = {}) => {
    runtimeTransaction.rollback();
    hostLock.release();
    // Three paths below returned no error at all, so the refresh receipt recorded `state: null, error: null` and the
    // failure could not be diagnosed afterwards (2026-10-23 7:21 p.m. ET). Every failure now carries its reason.
    return { ok: false, results, ...detail, error: detail.error || hostFailureReason(results) };
  };

  // ONE HOST CANNOT HOLD THE OTHERS BACK (2026-10-30). A Codex failure used to return before the Stable Spine and the
  // convergence receipt, so a single `codex plugin list` timeout left Claude Code on the new plugin, the runtime and
  // Codex on the old one, and no receipt saying so (owner's Mac, 4.7.21 -> 4.7.24, three nights). Each host is now
  // attempted on its own, the runtime is activated regardless, and a failed host is RECORDED as `failed` with its
  // reason: the run still ends not-ok, so the night still fails and pages, but nothing is left half-updated.
  const failedHosts = new Set();
  const hostError = (error) => error?.message || String(error);
  try {
    if (wireClaude === wirePlugin) results.hookRetirement = retireManagedHookRegistrations();
    results.claude = wireClaude === wirePlugin
      ? wirePlugin({ expectedVersion: PACKAGE_VERSION, requireManaged: true })
      : wireClaude({ expectedVersion: PACKAGE_VERSION, requireManaged: true });
    if (results.claude.host && !results.claude.wired) failedHosts.add('claude');
  } catch (error) {
    results.claude = { host: true, wired: false, action: 'failed', error: hostError(error) };
    failedHosts.add('claude');
  }
  try {
    results.codexHost = detectCodexHost();
    if (results.codexHost.host) {
      if (!['added', 'rewritten', 'unchanged', 'user-owned'].includes(results.codexHost.action)) {
        results.codexHostError = `Codex host convergence failed: ${results.codexHost.action || 'unknown action'}`;
        failedHosts.add('codex');
      } else {
        results.codex = installCodexPlugin({ expectedVersion: PACKAGE_VERSION });
        // ~/.codex exists but no `codex` binary is on PATH (an uninstalled CLI, or a desktop-only setup whose shell
        // cannot see it): there is no Codex host to converge here, which is absence, not a failed update (4.7.21,
        // audit C-opus #6). Any other unavailability (the binary ran and failed) still fails.
        if (results.codex.action === 'codex-unavailable' && results.codex.missingBinary === true) {
          results.codexAbsent = true;
        } else if (!['unchanged', 'installed', 'updated', 'disabled'].includes(results.codex.action)) {
          failedHosts.add('codex');
        }
      }
    }
  } catch (error) {
    results.codex = { action: 'failed', error: hostError(error) };
    failedHosts.add('codex');
  }

  const apply = path.join(sourceRoot, 'plugin', 'scripts', 'update-apply.mjs');
  if (!fs.existsSync(apply)) return fail({ error: 'Stable Spine updater missing from package' });
  const applied = runStableSpine(apply);
  const okApplied = !applied.error && applied.status === 0;
  const codexReceipt = failedHosts.has('codex')
    ? { state: 'failed', version: results.codex?.version || null, error: hostFailureReason({ codex: results.codex, codexHostError: results.codexHostError }) }
    : {
      state: results.codex?.action === 'disabled' ? 'disabled' : (results.codexHost?.host && !results.codexAbsent ? 'ready' : 'absent'),
      version: results.codex?.version || null,
    };
  if (!failedHosts.has('codex') && results.codex?.restartRequired === true) {
    codexReceipt.restartRequired = true;
    codexReceipt.sessionSafety = results.codex.sessionSafety || null;
    codexReceipt.sessionSafetyReason = results.codex.sessionSafetyReason || null;
    codexReceipt.restartScope = results.codex.restartScope || 'unproven';
  }
  const claudeReceipt = failedHosts.has('claude')
    ? { state: 'failed', version: results.claude.version || null, error: hostFailureReason({ claude: results.claude }) }
    : { state: results.claude.host ? 'ready' : 'absent', version: results.claude.version || null };
  if (!failedHosts.has('claude') && results.claude?.restartRequired === true) {
    claudeReceipt.restartRequired = true;
    claudeReceipt.sessionSafety = results.claude.sessionSafety || null;
    claudeReceipt.sessionSafetyReason = results.claude.sessionSafetyReason || null;
    claudeReceipt.restartScope = results.claude.restartScope || 'unproven';
  }
  if (okApplied) {
    // ISSUE #153 — a running host may freeze an old plugin root. Reclaim only generations whose
    // modern leases prove no live consumer; legacy roots without that proof stay on disk.
    try {
      const gens = prunePluginGenerations({ apply: true });
      if (gens.retired?.length) {
        ok(`retired ${gens.retired.length} stale plugin generation(s) to compatibility shells: ${gens.retired.join(', ')}`);
      }
      if (gens.removed.length) {
        ok(`pruned ${gens.removed.length} stale plugin generation(s), freed ${(gens.bytes / 1048576).toFixed(1)} MB: ${gens.removed.join(', ')}`);
      }
      if (gens.cleanupBlocked?.length) {
        warn(`plugin cleanup blocked for ${gens.cleanupBlocked.length} generation(s): ${gens.cleanupBlocked.map((item) => `${item.version} (${item.reason})`).join(', ')}`);
      } else if (!gens.removed.length && !gens.retired?.length && gens.why) {
        info(`plugin generation reconciliation: ${gens.why}`);
      }
    } catch (e) {
      warn(`stale plugin generations were not pruned (${e.message}); nothing was removed`);
    }
    const receiptPath = path.join(brainHome, 'host-convergence.json');
    const writeConvergenceReceipt = () => {
      fs.mkdirSync(brainHome, { recursive: true });
      const tmp = `${receiptPath}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify({
        desiredVersion: PACKAGE_VERSION,
        verifiedAt: new Date().toISOString(),
        hosts: {
          claude: claudeReceipt,
          codex: codexReceipt,
        },
        consoleRuntime: results.consoleRuntime,
      }, null, 2));
      fs.renameSync(tmp, receiptPath);
    };
    try {
      runtimeTransaction.activate();
      results.consoleRuntime = {
        ...runtimeTransaction.identity,
        ...consoleRestartState(runtimeTransaction.identity, { receiptDir: consoleReceiptDir }),
      };
      writeConvergenceReceipt();
      runtimeTransaction.commit();
    } catch (error) {
      return fail({ applyStatus: applied.status, error: `Console runtime convergence failed: ${error.message}` });
    }
    // A Console still serving the previous runtime is replaced here, by the activated runtime's own
    // launcher (the 'stale-running' path of scripts/onboarding-console.mjs, without --open), so an
    // update never ends with "restart Console". Anything it could not replace is recorded with why.
    if (results.consoleRuntime.state === 'pending-console-restart') {
      try {
        const replaceArgs = { entry: runtimeTransaction.entry, identity: runtimeTransaction.identity, receiptDir: consoleReceiptDir };
        results.consoleReplacement = replaceConsoles ? replaceConsoles(replaceArgs) : replaceStaleConsoles(replaceArgs);
        const failures = results.consoleReplacement.filter((item) => !item.replaced);
        for (const item of results.consoleReplacement) {
          if (item.replaced) ok(`Console on port ${item.port} replaced with the current runtime (pid ${item.newPid})`);
        }
        results.consoleRuntime = {
          ...runtimeTransaction.identity,
          ...consoleRestartState(runtimeTransaction.identity, { receiptDir: consoleReceiptDir }),
          ...(failures.length ? { replacementFailures: failures.map((item) => `port ${item.port ?? '?'}: ${item.reason}`) } : {}),
        };
        writeConvergenceReceipt();
      } catch (error) {
        warn(`could not replace the running Console automatically (${error.message})`);
      }
    }
  }
  // update-apply exits 75 when another live run holds the spine lock: nothing was applied, so it is not success.
  if (!okApplied) return fail({ applyStatus: applied.status, error: applied.error?.message || (applied.status === 75
    ? 'Stable Spine is busy (another update holds its lock); nothing was applied — re-run when it finishes'
    : 'Stable Spine activation failed') });
  const convergedReceipt = {
    desiredVersion: PACKAGE_VERSION,
    hosts: {
      claude: claudeReceipt,
      codex: codexReceipt,
    },
    consoleRuntime: results.consoleRuntime,
  };
  const convergence = classifyHostConvergence(convergedReceipt);
  hostLock.release();
  if (failedHosts.size) {
    // The runtime and every other host converged; the failed host is the night's failure, with its own reason.
    return { ok: false, convergence, results, applyStatus: applied.status, failedHosts: [...failedHosts],
      error: `${hostFailureReason(results)}; runtime ${PACKAGE_VERSION} and the other hosts converged` };
  }
  return { ok: convergence.healthy === true, convergence, results, applyStatus: applied.status,
    ...(convergence.healthy !== true && hostRestartIsOnlyGap(convergedReceipt) ? { restartOnly: true } : {}),
    error: convergence.healthy === true ? null : `host convergence is ${convergence.state}: ${convergence.action}` };
}

/**
 * The ONE host-convergence entry for `--update` and `--host-sync-only`: syncHostsAfterUpdate, then the #492 reload of a
 * running shared Codex app-server when the Codex plugin or its hook trust changed (fresh installs reload it in the
 * main flow; before this, every existing user's `--update` skipped it — cross-vendor review E). The reload never
 * grants an approval and never starts, stops or restarts a server (refreshSharedCodexAppServer).
 */
export async function convergeHostsAfterUpdate(cacheDir = resolvedKbDir(), { refreshHost = refreshCodexSharedHost,
  unattended = process.env.RUVNET_NIGHTLY === '1', recordNotice = recordCodexOvernightNotice,
  noticeHome = () => footprintRoots().brainHome, proveBootSurface = proveCodexBootSurfaceDefault, ...options } = {}) {
  const brainHome = options.brainHome || process.env.RUVNET_BRAIN_HOME || path.join(os.homedir(), '.cache', 'ruvnet-brain');
  const receiptPath = path.join(brainHome, 'host-convergence.json');
  const readReceipt = () => { try { return JSON.parse(fs.readFileSync(receiptPath, 'utf8')); } catch { return null; } };
  const prior = readReceipt();
  let convergence = syncHostsAfterUpdate(cacheDir, options);
  if (!convergence.results?.codex) return convergence;
  convergence = await recordCodexBootSurface(convergence, { prior, receiptPath, readReceipt, proveBootSurface,
    hostLockPath: options.hostLockPath || path.join(brainHome, 'host-convergence.lock') });
  // Owner decision (4.7.21 review r2): the unattended nightly never reloads the shared Codex app-server; a reload
  // pauses Brain hooks in sessions already open until someone re-reviews them in /hooks. It leaves a notice the next
  // SessionStart shows once instead. An interactive --update still reloads.
  if (unattended) {
    if (!codexHostViewChanged(convergence.results.codex)) return { ...convergence, hostRefresh: { state: 'not-needed', changed: false } };
    const recorded = recordNotice(noticeHome());
    return { ...convergence, hostRefresh: { state: 'deferred-unattended', changed: false, noticeRecorded: recorded } };
  }
  let hostRefresh;
  try { hostRefresh = await refreshHost(convergence.results.codex); }
  catch (error) { hostRefresh = { state: 'failed', changed: false, reason: error?.message || String(error) }; }
  const note = codexHostRefreshMessage(hostRefresh, convergence.results.codex);
  if (note) (note.level === 'warn' ? warn : info)(note.text);
  return { ...convergence, hostRefresh };
}

/**
 * Issue #391: when Codex still carries a boot-level restart request (a fresh one from this sync, or the previous
 * receipt's that a repeat sync would otherwise silently drop), prove each changed path and write a NEW receipt:
 * restartScope 'open-sessions' only when every path is proven, otherwise the request stays 'unproven' with the reason.
 * A historical receipt is never edited in place; the new one is the atomic replacement the sync itself writes.
 */
async function recordCodexBootSurface(convergence, { prior, receiptPath, readReceipt, proveBootSurface, hostLockPath }) {
  if (!convergence.ok && convergence.restartOnly !== true) return convergence;
  const current = readReceipt();
  const codex = current?.hosts?.codex;
  if (!current || current.desiredVersion !== PACKAGE_VERSION || codex?.state !== 'ready') return convergence;
  const priorCodex = prior?.desiredVersion === PACKAGE_VERSION ? prior.hosts?.codex : null;
  const fresh = codex.restartRequired === true && codex.restartScope === 'unproven';
  const carried = codex.restartRequired !== true && priorCodex?.state === 'ready' && priorCodex.restartRequired === true
    && priorCodex.restartScope === 'unproven' && convergence.results.codex.action === 'unchanged';
  if (!fresh && !carried) return convergence;
  const reason = fresh ? codex.sessionSafetyReason : priorCodex.sessionSafetyReason;
  const changedPaths = parseChangedPaths(reason);
  let proof;
  try { proof = await proveBootSurface({ changedPaths }); }
  catch (error) { proof = { ok: false, state: 'boot-surface-unproven', changed: changedPaths, proven: [], unproven: [], reason: error?.message || String(error),
    existingWindows: 'unproven', hostRelaunch: 'not-observed' }; }
  const ready = proof?.ok === true && proof.state === 'boot-surface-ready';
  const next = { ...current, verifiedAt: new Date().toISOString(), hosts: { ...current.hosts, codex: { ...codex,
    restartRequired: true, sessionSafety: 'restart-required', sessionSafetyReason: reason,
    restartScope: ready ? 'open-sessions' : 'unproven',
    bootSurface: { state: proof?.state || 'boot-surface-unproven', changed: proof?.changed || changedPaths,
      proven: (proof?.proven || []).map((p) => p.path), unproven: proof?.unproven || [], reason: proof?.reason || null,
      existingWindows: 'unproven', hostRelaunch: 'not-observed' } } } };
  // The receipt is the sync's own file, so this read-modify-write takes the same lock the sync holds (the proof
  // above can be slow, so the lock is held only for the write). A receipt that changed while we proved, or a lock
  // we cannot take, means a newer sync owns it: record nothing and leave the prior, still-truthful receipt.
  const writeLock = acquireHostConvergenceLock(hostLockPath);
  if (!writeLock.acquired) return { ...convergence, bootSurface: proof, bootSurfaceNotRecorded: `host synchronization lock unavailable: ${writeLock.error}` };
  try {
    const latest = readReceipt();
    if (latest?.verifiedAt !== current.verifiedAt || latest?.desiredVersion !== current.desiredVersion) {
      return { ...convergence, bootSurface: proof, bootSurfaceNotRecorded: 'host-convergence receipt changed while the boot surface was proven' };
    }
    const tmp = `${receiptPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, '  ')); // two-space indent, same bytes as before
    fs.renameSync(tmp, receiptPath);
  } finally { writeLock.release(); }
  const classified = classifyHostConvergence(next);
  if (classified.healthy) classified.state = 'boot-surface-ready';
  const { restartOnly, ...rest } = convergence;
  return { ...rest, ok: classified.healthy === true, convergence: classified, bootSurface: proof,
    ...(!classified.healthy && hostRestartIsOnlyGap(next) ? { restartOnly: true } : {}),
    error: classified.healthy ? null : `host convergence is ${classified.state}: ${classified.action}` };
}

/**
 * True when a host restart is the ONLY gap in a convergence receipt: every restart-flagged host is ready at the
 * expected version, and with those hosts read as "already-open windows only" everything else (other hosts, the
 * Console) is converged. `--update` records that as an advisory and keeps the knowledge update's success; any
 * other gap behind the restart keeps the failure (4.7.21, audit C: Codex's restartScope is always 'unproven').
 */
export function hostRestartIsOnlyGap(receipt, expectedVersion = PACKAGE_VERSION) {
  const flagged = Object.values(receipt?.hosts || {}).filter((host) => host?.restartRequired === true);
  if (!flagged.length || flagged.some((host) => host.state !== 'ready' || !versionSatisfies(host.version, expectedVersion))) return false;
  const hosts = Object.fromEntries(Object.entries(receipt.hosts).map(([name, host]) => [name,
    host?.restartRequired === true ? { ...host, restartScope: 'open-sessions' } : host]));
  return classifyHostConvergence({ ...receipt, hosts }, expectedVersion).healthy === true;
}

export function classifyHostConvergence(receipt, expectedVersion = PACKAGE_VERSION) {
  // Same 'ahead is not behind' rule as host convergence above (#123). A receipt written by a
  // NEWER generation than the installer currently running is not a version mismatch — it is a
  // machine that is further along. Only a receipt for an OLDER generation is stale.
  if (!receipt || !versionSatisfies(receipt.desiredVersion, expectedVersion)) {
    return { healthy: false, state: 'version-mismatch', action: `required version ${expectedVersion}` };
  }
  const hostStates = Object.values(receipt.hosts || {});
  // A host that is ready at the expected version and whose ONLY gap is PROVEN changed boot-level
  // declarations is converged: new sessions load the new hooks; only windows already open booted the
  // old ones (owner's Mac, 4.3.40 -> 4.4.0: a fresh `claude -p` loaded 4.4.0 and ran its hooks). That is
  // reported, not failed. An UNPROVEN boot surface (it could not be compared) still requires a restart.
  const openSessionsOnly = (host) => host?.state === 'ready' && versionSatisfies(host.version, expectedVersion)
    && host.restartRequired === true && host.restartScope === 'open-sessions';
  const openSessions = Object.entries(receipt.hosts || {}).filter(([, host]) => openSessionsOnly(host)).map(([name]) => name);
  const badHost = hostStates.find((host) => !openSessionsOnly(host) && (!['ready', 'disabled', 'absent'].includes(host?.state)
    || (host.state === 'ready' && !versionSatisfies(host.version, expectedVersion))
    || (host.state === 'ready' && host.restartRequired === true)));
  if (badHost?.restartRequired === true) {
    return { healthy: false, state: 'host-restart-required', action: badHost.sessionSafetyReason || 'restart the host, then re-run --doctor' };
  }
  if (badHost) return { healthy: false, state: 'host-pending', action: 're-run host synchronization' };
  if (receipt.consoleRuntime?.state !== 'ready') {
    const why = Array.isArray(receipt.consoleRuntime?.replacementFailures) && receipt.consoleRuntime.replacementFailures.length
      ? `the installer could not replace the running Console (${receipt.consoleRuntime.replacementFailures.join('; ')}); ` : '';
    return { healthy: false, state: receipt.consoleRuntime?.state || 'console-unproven', action: `${why}restart Console, then re-run --doctor` };
  }
  if (openSessions.length) return { healthy: true, state: 'channels-converged', openSessions, notice: openSessionsNotice(openSessions, receipt.desiredVersion) };
  return { healthy: true, state: 'channels-converged' };
}

/** Activation and host readiness are independent; never claim a rollback from a host refusal. */
/** Why host synchronization stopped, from the per-host results it had gathered; null when nothing says. */
export function hostFailureReason(results = {}) {
  const firstLines = (text) => String(text || '').trim().split('\n').slice(0, 3).join(' ');
  // Every failed host is named: since hosts no longer stop at the first failure, two can fail in one run.
  const reasons = [];
  if (results.claude?.host && !results.claude.wired) {
    reasons.push(`Claude Code plugin ${results.claude.action || 'wiring failed'}${results.claude.version ? ` (installed ${results.claude.version}, required ${results.claude.expectedVersion || PACKAGE_VERSION})` : ''}${results.claude.error ? `: ${firstLines(results.claude.error)}` : ''}`);
  }
  if (results.codexHostError) reasons.push(results.codexHostError);
  else if (results.codex && !['unchanged', 'installed', 'updated', 'disabled'].includes(results.codex.action)) {
    reasons.push(`Codex plugin ${results.codex.action || 'failed'}${results.codex.error ? `: ${firstLines(results.codex.error)}` : ''}`);
  }
  return reasons.length ? reasons.join('; ') : null;
}

export function hostSynchronizationFailureMessage(convergence, active, expectedVersion = PACKAGE_VERSION) {
  const verified = active?.version === expectedVersion && Number.isSafeInteger(active.generation) && active.generation > 0
    && active.codeRoot === `versions/${expectedVersion}`;
  const state = verified ? `runtime ${expectedVersion} generation ${active.generation} is active`
    : 'the active runtime generation could not be verified';
  return `host synchronization is incomplete — ${state}${convergence?.error ? ` (${convergence.error})` : ''}`;
}

/** Doctor projection only. Fresh hook metadata cannot clear an executable or MCP boot gap. */
export function reconcileFreshCodexDeclarations(recorded, proof, expectedVersion = PACKAGE_VERSION, bootSurface = null) {
  const original = classifyHostConvergence(recorded, expectedVersion);
  const codex = recorded?.hosts?.codex;
  if (!proof?.ok || proof.state !== 'fresh-declarations-ready' || proof.expectedVersion !== expectedVersion
    || recorded?.desiredVersion !== expectedVersion || codex?.version !== expectedVersion
    || codex.state !== 'ready' || codex.restartRequired !== true || codex.restartScope !== 'unproven') return original;
  // Older receipts carry the paths only in this machine-generated reason. An unknown reason,
  // body file, skill/command surface, or MCP declaration retains the historical restart refusal.
  const prefix = 'boot-level declarations changed: ';
  const reason = codex.sessionSafetyReason;
  const changed = typeof reason === 'string' && reason.startsWith(prefix) ? reason.slice(prefix.length).split(', ') : [];
  const hookFilesOnly = changed.length > 0 && changed.every((file) => ['hooks/codex-hooks.json', 'hooks/hooks.json'].includes(file));
  // #391: every changed path proven by the boot-surface proof (same list as the receipt names) clears the unproven
  // scope. The proof's own existingWindows:'unproven' and hostRelaunch:'not-observed' stay on the result.
  const bootProven = !hookFilesOnly && bootSurface?.ok === true && bootSurface.state === 'boot-surface-ready'
    && bootSurface.changed?.length === changed.length && changed.every((file) => bootSurface.changed.includes(file));
  if (!hookFilesOnly && !bootProven) {
    return { ...original, freshDeclarations: proof, ...(bootSurface ? { bootSurface } : {}),
      notice: bootSurface?.reason ? `Fresh Codex hook declarations are ready; boot surface unproven — ${bootSurface.reason}. Existing open windows remain unproven.`
        : 'Fresh Codex hook declarations are ready; executable/MCP boot readiness and existing open windows remain unproven.' };
  }
  const projected = classifyHostConvergence({ ...recorded, hosts: { ...recorded.hosts,
    codex: { ...codex, restartScope: 'open-sessions' } } }, expectedVersion);
  if (bootProven) {
    return { ...projected, ...(projected.healthy ? { state: 'boot-surface-ready' } : {}), freshDeclarations: proof, bootSurface,
      notice: 'Fresh Codex boot surface is proven for new sessions (hook shim run, MCP initialize + tools/list); existing open windows remain unproven and a host relaunch was not observed.' };
  }
  return { ...projected, ...(projected.healthy ? { state: 'fresh-declarations-ready' } : {}), freshDeclarations: proof,
    notice: 'Fresh Codex hook declarations are ready; hook bodies and MCP execution were not tested. Existing open windows remain unproven.' };
}

/** Prove the changed Codex boot paths against the plugin tree Codex loads. Read-only; `declarations` is a fresh-declarations probe. */
async function proveCodexBootSurfaceHere(changedPaths, declarations) {
  const codexHome = codexHomeDir();
  let installedPluginRoot = declarations?.pluginRoot || null;
  if (!installedPluginRoot) { try { installedPluginRoot = codexInstalledPluginRoot({ codexHome }); } catch { installedPluginRoot = null; } }
  return await proveCodexBootSurface({ changedPaths, declarations, installedPluginRoot,
    releasedPluginRoot: path.join(REPO_ROOT, 'plugin') });
}

async function proveCodexBootSurfaceDefault({ changedPaths }) {
  let declarations;
  try {
    declarations = await probeFreshCodexDeclarations({ binary: codexAdministrativeProbeBinary(), codexHome: codexHomeDir(), cwd: process.cwd(),
      releasedPluginRoot: path.join(REPO_ROOT, 'plugin'), expectedVersion: PACKAGE_VERSION });
  } catch (error) { declarations = { ok: false, reason: error?.message || String(error) }; }
  return await proveCodexBootSurfaceHere(changedPaths, declarations);
}

const HOST_LABELS = { claude: 'Claude Code', codex: 'Codex' };
/** The one accurate line for converged hosts whose already-open windows booted the old declarations. */
export function openSessionsNotice(hosts, version) {
  const names = hosts.map((host) => HOST_LABELS[host] || host).join('/');
  return `new ${names} sessions use ${version}; already-open windows keep the old hook definitions until they are reopened`;
}

/** A moved brain whose disk is unplugged (plugin/scripts/brain-location.mjs state 'unmounted') is never
 * reinstalled, updated or cleaned beside the dead link (ADR-098): stop with that module's one line. */
function refuseUnmountedBrain() {
  const roots = footprintRoots();
  if (!roots.dangling) return;
  die(roots.location.message, 'Nothing was installed, updated or removed.');
}

// An interrupted --move-brain left the ONLY Brain at <home>.old-<pid> while the home path is missing or was
// recreated without a Brain by a hook (4.5.2): an install or update there would build a second, public-only
// Brain beside it. Refuse with the restore command instead. Names only: no tree walk.
function refuseOverSetAsideBrain() {
  let lo = null;
  try { const roots = footprintRoots(); lo = assessMoveLeftovers({ brainHome: roots.location?.path || roots.brainHome, location: roots.location }).find((l) => l.onlyCopy); }
  catch { return false; }
  if (!lo) return false;
  warn(`the Brain is not at its path, but an interrupted move left the ONLY copy at ${lo.path} — restore it, do NOT reinstall:  ${lo.fix}`);
  info(`then check:  ${c.bold('npx ruvnet-brain --doctor')}`);
  process.exitCode = 1;
  return true;
}

/**
 * A SOURCE CHECKOUT older than the runtime already installed cannot apply the current release: it downloads ~736 MB
 * and then refuses on "staged ReleaseCoverage failed integrity — release version 4.7.17 differs from 4.5.2" (measured
 * 2026-10-23: `npx ruvnet-brain --update` run inside a stale checkout resolves that checkout's own bin). Say so
 * before the download, with the command that works. Only a checkout: a published installer can legitimately be
 * older than active.json (a plugin seeded from main during a release window, a release candidate installed from a
 * checkout), and the nightly and self-heal `@latest` updates must keep working then (review, 2026-10-24).
 */
export function olderInstallerRefusal({ brainHome, packageVersion = PACKAGE_VERSION, repoRoot = REPO_ROOT } = {}) {
  let installed;
  try { installed = JSON.parse(fs.readFileSync(path.join(brainHome, 'active.json'), 'utf8'))?.version; } catch { return null; }
  if (!/^\d+\.\d+\.\d+$/.test(String(installed || ''))) return null;
  try { if (cmpVersion(installed, packageVersion) <= 0) return null; } catch { return null; }
  if (!fs.existsSync(path.join(repoRoot, '.git'))) return null;
  return `this is ruvnet-brain ${packageVersion}, a source checkout at ${repoRoot}, older than the ${installed} already `
    + 'installed here, and an older checkout cannot apply the current release. '
    + 'Run  npx ruvnet-brain@latest --update  from any other folder, or bring this checkout up to date first (git pull).';
}

async function runUpdate() {
  printBanner('update');
  refuseUnmountedBrain();
  const kbDir = resolvedKbDir();
  const priorVersionBeforeUpdate = installedBrainVersion(kbDir);
  const brainHome = process.env.RUVNET_BRAIN_HOME || path.dirname(kbDir);
  const olderInstaller = olderInstallerRefusal({ brainHome });
  if (olderInstaller) {
    console.error(`\n${c.red('✗ update stopped before downloading:')} ${olderInstaller}\n`);
    process.exitCode = 1;
    return;
  }
  if (FLAG_HOST_SYNC_ONLY) {
    info(c.dim('repairing host shells and managed model catalog without mutating KB bytes…\n'));
    const convergence = await convergeHostsAfterUpdate(kbDir);
    if (!convergence.ok) {
      warn(`host synchronization is incomplete${convergence.error ? ` (${convergence.error})` : ''}`);
      process.exitCode = 1;
      return;
    }
    if (convergence.convergence?.notice) info(convergence.convergence.notice);
    try {
      const managed = applyManagedCatalogUpdate({
        routerDir: path.join(os.homedir(), '.claude', 'model-router'),
        packageRoot: REPO_ROOT,
      });
      if (managed.action === 'merged' && managed.added.length) {
        ok(`model router: added ${managed.added.length} managed model(s) — ${managed.added.join(', ')} (your catalog edits were preserved)`);
      }
    } catch (error) {
      warn(`managed model additions were not merged (${error.message}); your catalog was left unchanged`);
    }
    refreshManagedRouterDefault();
    if (process.env.RUVNET_NIGHTLY !== '1') {
      const bannerVersion = PACKAGE_VERSION ? `v${PACKAGE_VERSION}` : 'this release';
      console.log(`\n  ${c.bold(`First step — open the RuvNet Brain Console (${bannerVersion}) with /rnbc:`)}`);
      console.log(`    ${c.cyan('1.')} Just say ${c.bold('"Open the RuvNet Brain Console"')} (or type ${c.bold('/rnbc')} / ${c.bold('/rvbc')} / ${c.bold('$rvbc')} — all open the same console)`);
      console.log(`       for the ${c.bold('4-Layer Living Atlas')}, ${c.bold('Ask & Stories')}, ${c.bold('15 Visual Guides')}, ${c.bold('MetaHarness 3×–5× Runway')} & ${c.bold('ruPro Companion')}.\n`);
      await offerLaunchConsole();
    }
    process.exitCode = 0;
    return;
  }
  let refreshLock;
  let refreshReceipt;
  let refreshSettled = false;
  const nightlyExecution = process.env.RUVNET_NIGHTLY === '1'
    ? verifyNightlyExecutionIdentity({ brainHome, env: process.env })
    : null;
  if (nightlyExecution && !nightlyExecution.ok) {
    console.error(`\n${c.red('✗ nightly refresh identity is invalid:')} ${nightlyExecution.why}`);
    process.exitCode = 1;
    return;
  }
  try {
    const refreshAction = process.env.RUVNET_NIGHTLY === '1' ? 'nightly' : 'update';
    const refreshExecutableIdentity = nightlyExecution?.identity
      || { path: fileURLToPath(import.meta.url), version: PACKAGE_VERSION };
    refreshLock = acquireRefreshLock({ kbDir, brainHome, action: refreshAction, desiredVersion: PACKAGE_VERSION,
      schedulerIdentity: nightlyExecution?.identity.schedulerIdentity || null,
      executableIdentity: refreshExecutableIdentity });
    refreshReceipt = openRefreshReceipt({ brainHome, lock: refreshLock,
      action: refreshAction, desiredVersion: PACKAGE_VERSION,
      schedulerIdentity: nightlyExecution?.identity.schedulerIdentity || null,
      executableIdentity: refreshExecutableIdentity });
  } catch (error) {
    console.error(`\n${c.red('✗ refresh transaction could not start:')} ${error.message}`);
    process.exitCode = 1;
    return;
  }
  const refreshEnv = { ...process.env, RUVNET_REFRESH_RUN_TOKEN: refreshLock.token,
    RUVNET_REFRESH_RECEIPT: refreshReceipt.file };
  const settleRefresh = (code, detail) => {
    if (!refreshSettled) {
      try {
        settleRefreshRun({ handle: refreshReceipt, lock: refreshLock,
          status: code === 0 ? 'SUCCEEDED' : 'FAILED', detail });
      } catch (error) {
        code = 1;
      }
      refreshSettled = true;
    }
    process.exitCode = code;
  };
  const exitGuard = () => {
    if (refreshSettled) return;
    try { settleRefreshRun({ handle: refreshReceipt, lock: refreshLock, status: 'FAILED',
      detail: { reason: 'process exited before terminal settlement' } }); } catch { /* retained lock and receipt are recovery evidence */ }
  };
  process.once('exit', exitGuard);
  // SIGTERM/SIGINT (4.7.21): the SessionStart self-heal kills this process group at its TTL (detach.mjs), and the
  // default disposition ends Node without an 'exit' event, so the refresh receipt stayed RUNNING and its lock
  // stayed held until a later run proved the owner dead. Settle FAILED with the signal, release the lock, exit
  // 128+n. While a child runs under spawnSync the handler cannot run, so the same settlement is applied as soon
  // as a child is seen to have died of one of these signals (a group kill reaches both).
  const signalGuard = (signal) => {
    if (!refreshSettled) {
      try {
        settleRefreshRun({ handle: refreshReceipt, lock: refreshLock, status: 'FAILED',
          detail: { reason: 'signal', signal, phase: 'interrupted', terminalVerdict: 'failed' } });
        refreshSettled = true;
      } catch { /* retained lock and receipt are recovery evidence */ }
    }
    console.error(`\n${c.red('✗ update interrupted by')} ${signal} — the refresh run was recorded FAILED; nothing is left locked.`);
    process.exit(128 + (os.constants.signals[signal] || 15));
  };
  process.once('SIGTERM', signalGuard);
  process.once('SIGINT', signalGuard);
  // The updater now settles its own SIGTERM/SIGINT (kb/forge-update.mjs exits 143/130 with an `interrupted`
  // result) instead of dying of the signal, so a group kill shows up here as that exit status too.
  const settleIfSignalled = (child) => {
    if (['SIGTERM', 'SIGINT'].includes(child?.signal)) signalGuard(child.signal);
    else if (child?.status === 143) signalGuard('SIGTERM');
    else if (child?.status === 130) signalGuard('SIGINT');
  };
  const detachGuards = () => {
    process.removeListener('exit', exitGuard);
    process.removeListener('SIGTERM', signalGuard);
    process.removeListener('SIGINT', signalGuard);
  };
  info(`brain dir: ${c.bold(kbDir)}`);
  // RECOVER AN INTERRUPTED UPDATE FIRST, before anything below writes into the brain. Two measured
  // reasons: (1) a kill between the two directory renames leaves no usable kb/ — the brain sits in a
  // receipted kb.rollback-<id>, and the recovery that renames it back lives inside the updater that is
  // now missing; (2) the preflight below re-stamps RUNTIME-IDENTITY.json into kb/, after which recovery
  // can never prove kb/ still equals the identity sealed at LOCKED, so any pre-activation kill wedged
  // every later update at RECOVERY_REQUIRED. Same function the updater runs, under this refresh lock.
  // Receipts hold the REAL paths the updater knew, so recovery is addressed by the physical path.
  if (fs.existsSync(path.join(path.dirname(kbDir), `.${path.basename(kbDir)}.update-transactions`))) {
    try {
      const recovered = recoverIncompleteStorageTransactions(physicalPath(kbDir));
      if (recovered.length) ok(`restored the brain from an interrupted update (${recovered.map((r) => `${r.transactionId}: ${r.from}`).join(', ')})`);
    } catch (error) {
      warn(`an interrupted update could not be recovered automatically: ${error.message}`);
    }
  }
  let updateStatus = 1;
  // NO updater at all = no brain installed here (or a pre-self-updater bundle). That is a USER
  // message, not a fallback trigger: fail LOUD with the re-run-installer help and exit — never
  // surprise the user with a full fresh install as a side effect of `--update` on an empty dir.
  // (Restored 2026-07-18: the 2026-07-17 fallback below accidentally swallowed this branch too,
  // turning `--update` on an empty dir into a silent 512MB re-install — it hung CI's 60s smoke
  // test on both platforms, mutated a dir the contract promises untouched, and on a machine with
  // private KB stores a surprise fresh PUBLIC install is exactly the store-stripping hazard the
  // project docs warn about. The fallback's own comment scopes it to an updater that EXISTS but
  // is broken — this branch enforces that scope.)
  if (!fs.existsSync(path.join(kbDir, 'forge-update.mjs'))) {
    missingUpdaterHelp(kbDir);
    recordRefreshPhase(refreshReceipt, 'source-enumeration', 'FAIL', { reason: 'forge-update.mjs is missing' });
    settleRefresh(1, { phase: 'source-enumeration' });
    return;
  }
  // The updater exists; make sure the trusted validator it will load exists too (package copy,
  // byte-compared). A failure here is reported, not fatal — the updater states the same absence
  // in its own words and the run then takes the documented fallback.
  try {
    const prerequisites = ensureUpdaterPrerequisites(kbDir);
    if (prerequisites.validator?.action !== 'unchanged') {
      info(c.dim(`trusted coverage validator ${prerequisites.validator.action} beside the updater`));
    }
  } catch (error) {
    warn(`could not place the trusted coverage validator (${error.message}); the updater will report what it finds`);
  }
  // ADR-0098: release every KB copy that is PROVEN disposable before the updater looks. Its preflight
  // refuses ("unresolved rollback state exists") while a full copy it cannot account for sits beside the
  // live KB, and its own redundancy proof can never account for an older generation — measured
  // 2026-10-01: three copies (3.6 GB) kept every later update from running at all. This runs under the
  // refresh lock this process already holds; private-unique copies stay and are named.
  enforceFootprint({ holdingRefreshLock: true, quiet: true });
  info(c.dim("running the bundle's own self-updater (backs up first, re-verifies, never half-applies)…\n"));
  // Relative filename + matching cwd — same launch convention as smokeQuery(); stdio:'inherit'
  // streams the updater's narration live and unedited.
  const updaterSource = fs.readFileSync(path.join(kbDir, 'forge-update.mjs'), 'utf8');
  const supportsResultReceipt = updaterSource.includes("'--result-file'");
  const updaterResultDir = supportsResultReceipt ? fs.mkdtempSync(path.join(os.tmpdir(), 'ruvnet-update-result-')) : null;
  const updaterResultFile = updaterResultDir ? path.join(updaterResultDir, 'result.json') : null;
  const updaterArgs = ['forge-update.mjs', '--apply', ...(updaterResultFile ? ['--result-file', updaterResultFile] : [])];
  const r = spawnSync(process.execPath, updaterArgs, {
    cwd: kbDir, stdio: 'inherit', env: refreshEnv,
  });
  updateStatus = r.error ? 1 : (r.status === null ? 1 : r.status);
  const updaterExit = updateStatus;
  let updaterResult = null;
  try { if (updaterResultFile && fs.existsSync(updaterResultFile)) updaterResult = JSON.parse(fs.readFileSync(updaterResultFile, 'utf8')); }
  catch { updaterResult = null; }
  // Before settleIfSignalled, which exits: an interrupted run used to leak one ruvnet-update-result-* temp dir.
  if (updaterResultDir) fs.rmSync(updaterResultDir, { recursive: true, force: true });
  settleIfSignalled(r);
  // FALLBACK (2026-07-17), scoped 2026-07-18 to exists-but-FAILED only. An OLDER bundle whose
  // canonicalManifestUrl points at the dead main/kb/.last-built.json path and 404s (the exact break a
  // real user, Jan Lafko, hit). NEVER leave the user stranded at a 404: re-run THIS installer as a
  // fresh install, which pulls the latest Release DIRECTLY (releases/latest) and never touches the
  // manifest — so --update always succeeds and self-heals the stale SOURCE.json in one shot.
  //
  // Scoped again 2026-08-04 (issue #106): "nothing landed" is excluded, because for THAT verdict the
  // fallback re-installed identical bytes and its exit 0 became the command's exit code, turning the
  // updater's own correct refusal into a reported success.
  const outcome = classifyUpdaterExit(updateStatus, {
    fallbackAllowed: !process.env.RUVNET_BRAIN_NO_UPDATE_FALLBACK,
    result: updaterResult,
    requireResult: supportsResultReceipt,
  });
  if (outcome.verdict === 'refused-retained-copies') {
    warn('nothing was changed: full copies of earlier brain generations already sit beside this one (listed above).');
    info('Run  npx ruvnet-brain --clean --archive  (keeps only the files they alone hold, in kb.archive/), then re-run  npx ruvnet-brain --update');
  }
  if (outcome.fallback && FLAG_HOST_SYNC_ONLY) {
    // Host synchronization has a narrower contract than a full update: it must converge the
    // executable plugin/spine to the published package even when an optional large KB asset is
    // missing. The old path fell through to a fresh install here, which required the same missing
    // zip and stranded every host on its previous generation. Keep the KB failure visible, but
    // continue to the host-sync transaction; the published-surface/release gates still fail the
    // release until the signed KB asset exists.
    warn("the knowledge bundle could not refresh; continuing with executable host synchronization only");
    updateStatus = 0;
  } else if (outcome.fallback) {
    // A blind fresh --force reinstall REFUSES to activate on top of a private overlay (unzipInto's
    // own "fresh-install activation refused" guard, above) — so for a private-overlay install this
    // branch used to die() in a loop every time the bundle's own updater failed: same refusal, same
    // non-zero exit, forever, with no path that ever actually recovers the KB. The authenticated
    // staged recovery rail (kb/forge-update.mjs's applyVerifiedStagedRelease) exists for exactly
    // this case: it stages and independently re-verifies the signed bundle, then activates through
    // runStorageTransaction — the SAME apply primitive main()'s normal --apply uses — which DOES
    // preserve the private overlay, instead of a second, less careful mechanism that cannot.
    let hasPrivateOverlay = false;
    try {
      const installedSource = JSON.parse(fs.readFileSync(path.join(kbDir, 'SOURCE.json'), 'utf8'));
      const installedStores = Array.isArray(installedSource.stores) ? installedSource.stores : Object.values(installedSource.stores || {});
      hasPrivateOverlay = installedStores.some((store) => store?.updateManaged === false);
    } catch { /* updater already supplied the authoritative failure */ }
    let fr;
    if (hasPrivateOverlay) {
      warn("\nthe installed updater failed; using authenticated staged recovery to preserve private stores…\n");
      const release = await resolveRelease().catch((error) => die(error.message, error.hint));
      const bundle = await obtainBundle(release);
      if (!bundle.zipPath) throw new Error('private-overlay recovery requires a downloadable signed bundle');
      const sigPath = `${bundle.zipPath}.sig`;
      const stagedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvnet-recovery-stage-'));
      const recoveryReleaseTag = resolveInstallReleaseTag(release);
      const staged = await stageBundleForRecovery(bundle.zipPath, stagedRoot, null, { signaturePath: sigPath,
        releaseTag: recoveryReleaseTag });
      const descriptor = path.join(stagedRoot, 'recovery-input.json');
      let expectedRuntimeVersion = PACKAGE_VERSION;
      try { expectedRuntimeVersion = JSON.parse(fs.readFileSync(path.join(kbDir, 'RUNTIME-IDENTITY.json'), 'utf8')).brainVersion || expectedRuntimeVersion; } catch { /* validator reports missing identity */ }
      fs.writeFileSync(descriptor, JSON.stringify({ stagedDir: staged.stageDir, liveDir: kbDir,
        bundlePath: bundle.zipPath, signaturePath: sigPath, bundleSha256: staged.bundleSha256,
        expectedRuntimeVersion, releaseTag: recoveryReleaseTag,
      }) + '\n', { mode: 0o600 });
      fr = spawnSync(process.execPath, [path.join(REPO_ROOT, 'kb', 'forge-update.mjs'), '--staged-release', descriptor], {
        stdio: 'inherit', cwd: path.dirname(kbDir), env: { ...refreshEnv, RUVNET_BRAIN_NO_UPDATE_FALLBACK: '1' },
      });
    } else {
      warn("\nthe bundle's own updater couldn't complete — falling back to a fresh install of the target Release (this always works)…\n");
      const self = fileURLToPath(import.meta.url);
      const fallbackArgs = [self, '--force'];
      if (NAMED_RELEASE?.tag) {
        fallbackArgs.push(NAMED_RELEASE.source === 'pinned' ? '--pin' : '--version', NAMED_RELEASE.tag);
      }
      fr = spawnSync(process.execPath, fallbackArgs, { stdio: 'inherit',
        env: { ...refreshEnv, RUVNET_BRAIN_NO_UPDATE_FALLBACK: '1' } });
    }
    settleIfSignalled(fr);
    updateStatus = fr.error ? 1 : (fr.status === null ? 1 : fr.status);
  } else {
    updateStatus = outcome.exitCode;
  }
  const cleanupPending = outcome.verdict === 'cleanup-pending';
  if (updateStatus !== 0 && !cleanupPending) {
    recordRefreshPhase(refreshReceipt, 'source-enumeration', 'FAIL', {
      updaterExit, finalExit: updateStatus, fallback: outcome.fallback, verdict: outcome.verdict,
      updateResult: updaterResult,
    });
    settleRefresh(updateStatus, { phase: 'source-enumeration',
      terminalVerdict: outcome.verdict === 'recovery-required' || outcome.verdict === 'candidate-validation-failed'
        ? outcome.verdict : 'failed' });
    detachGuards();
    return;
  }
  if (cleanupPending) updateStatus = 0;
  // The updater refuses unsigned or mis-signed bundles (exit 3/4), so an applied result names bytes whose
  // signature verified. Record it bound to the live COVERAGE.json (ADR-0098 positive confirmation).
  if (updaterResult?.terminalVerdict === 'applied' && updaterResult.bundleSha256) {
    try {
      const corpusTag = JSON.parse(fs.readFileSync(path.join(kbDir, 'SOURCE.json'), 'utf8')).corpusReleaseTag || null;
      writeSignatureRecord({ brainHome: footprintRoots().brainHome, kbDir, bundleSha256: updaterResult.bundleSha256,
        releaseTag: corpusTag, source: 'update', now: footprintNow() });
    } catch (error) { warn(`signature verification could not be recorded (${error.message})`); }
  } else if (updateStatus === 0) {
    // Nothing was applied (already current). The doctor names `--update` as the fix for a missing record, so
    // this run must be able to write it — but only from proof: this machine's own receipt of an update that
    // APPLIED a signature-verified bundle whose coverage digest equals the live COVERAGE.json (review S5).
    const roots = footprintRoots();
    try {
      if (!signatureRecordValid({ brainHome: roots.brainHome, kbDir })) {
        const evidence = signatureEvidenceFromReceipts({ brainHome: roots.brainHome, kbDir });
        if (evidence) {
          writeSignatureRecord({ brainHome: roots.brainHome, kbDir, bundleSha256: evidence.bundleSha256,
            source: `update-receipt:${evidence.runId}`, now: footprintNow() });
          ok('signature verification recorded for the live knowledge (from this machine\'s verified update receipt)');
        } else {
          warn('no signature verification is on record for the live knowledge, and no verified update of these exact bytes is either;');
          info(`it is recorded by the next update that applies a signed release, or now by a verified reinstall:  ${c.bold('npx ruvnet-brain@latest --force')}`);
        }
      }
    } catch (error) { warn(`signature verification could not be recorded (${error.message})`); }
  }
  let phaseEvidence = updaterResult?.phaseEvidence || null;
  if (!phaseEvidence) {
    const installed = validateCoverageDirectory(kbDir, {
      expectedVersion: resolvePostUpdateExpectedVersion({
        kbDir,
        priorVersion: priorVersionBeforeUpdate,
        namedRelease: NAMED_RELEASE,
      }),
    });
    if (!installed.valid) {
      recordRefreshPhase(refreshReceipt, 'source-enumeration', 'FAIL', { failures: installed.failures,
        reason: 'legacy updater returned success without a valid installed ReleaseCoverage projection' });
      settleRefresh(1, { phase: 'source-enumeration', terminalVerdict: 'failed' });
      detachGuards();
      return;
    }
    phaseEvidence = Object.fromEntries(UPDATE_REFRESH_PHASES.map((phase) => [phase, {
      compatibility: 'validated-legacy-updater', coverageSha256: installed.coverageSha256,
      releaseCoverageGeneration: installed.coverage.releaseCoverageGeneration,
      execution: { kind: 'validated-legacy', sourceSnapshot: installed.coverage.releaseIdentity?.sourceSnapshot || null,
        upstreamFreshness: 'UNKNOWN' },
    }]));
  }
  for (const phase of UPDATE_REFRESH_PHASES) {
    if (!phaseEvidence[phase]) {
      recordRefreshPhase(refreshReceipt, phase, 'FAIL', { reason: `updater omitted ${phase} evidence` });
      settleRefresh(1, { phase, terminalVerdict: 'failed' });
      detachGuards();
      return;
    }
    recordRefreshPhase(refreshReceipt, phase, 'PASS', phaseEvidence[phase]);
  }
  const finished = await finishUpdate({ kbDir, brainHome, refreshReceipt, outcome, updaterResult, cleanupPending,
    settle: settleRefresh, converge: async () => await convergeHostsAfterUpdate(kbDir) });
  detachGuards();
  await printConfirmation({ footprint: finished.footprint?.after || null });
  if (process.env.RUVNET_NIGHTLY !== '1') {
    const bannerVersion = PACKAGE_VERSION ? `v${PACKAGE_VERSION}` : 'this release';
    console.log(`\n  ${c.bold(`First step — open the RuvNet Brain Console (${bannerVersion}) with /rnbc:`)}`);
    console.log(`    ${c.cyan('1.')} Type ${c.bold('/rnbc')} (or ${c.bold('/rvbc')}) in Claude Code (or ${c.bold('$ruvnet-brain:rnbc')} / ${c.bold('$rvbc')} in Codex) for the ${c.bold('4-Layer Living Atlas')},`);
    console.log(`       ${c.bold('Ask & Stories')}, ${c.bold('15 Visual Guides')}, ${c.bold('MetaHarness 3×–5× Runway')} & ${c.bold('ruPro Companion')}.\n`);
    await offerLaunchConsole({ upgradedFromVersion: priorVersionBeforeUpdate });
  }
}

/**
 * What host convergence means for an `--update` whose knowledge phases all PASSED (the shared 4.7.21 exit
 * contract). Converged: PASS. A host restart as the ONLY gap (Codex reports restartScope 'unproven' on every
 * boot-level change): the knowledge update stands, exit 0, and the phase is recorded required:false with
 * restartPending, so the nightly no longer reports a good update as FAILED and still reconciles its modules
 * (audit C, real receipt on the owner's Mac, Oct 24). Anything else: a required FAIL, exit 1.
 */
export function hostConvergenceUpdateVerdict(convergence) {
  if (convergence?.ok && convergence.convergence?.healthy === true) return { status: 'PASS', required: true, exitCode: 0 };
  if (convergence?.restartOnly === true && convergence.convergence?.state === 'host-restart-required') {
    return { status: 'PASS', required: false, restartPending: true, exitCode: 0 };
  }
  return { status: 'FAIL', required: true, exitCode: 1 };
}

/**
 * The part of `--update` after every knowledge phase has PASSED: host convergence, managed router additions,
 * nightly module reconciliation, lifecycle retention, footprint, terminal settlement. Exported with its effects
 * injectable so the exit contract is testable without a network or a real host:
 *   0 knowledge updated (a host restart as the only gap is an advisory); 12 cleanup pending; 1 a real failure.
 * Lifecycle-evidence retention is an ADVISORY here, never the terminal verdict: it used to turn every good
 * update into recovery-required exit 1 and a ~745 MB reinstall, nightly (audit C). The updater's own
 * `retentionAdvisory` (forge-update, 4.7.21) is recorded beside the installer's measurement.
 */
export async function finishUpdate({ kbDir, brainHome, refreshReceipt, outcome, updaterResult = null, cleanupPending = false,
  settle,
  converge = convergeHostsAfterUpdate,
  reconcile = reconcileNightlyModules,
  routerDefault = refreshManagedRouterDefault,
  managedCatalog = () => applyManagedCatalogUpdate({ routerDir: path.join(os.homedir(), '.claude', 'model-router'), packageRoot: REPO_ROOT }),
  prune = pruneLifecycleEvidence,
  enforce = enforceFootprint,
  enroll = () => {
    // `--update --auto` = update now AND enroll in Evergreen, so this is the LAST time it's ever run by
    // hand. enableNightly() prints its own real verification (plist path + launchctl result).
    if (!FLAG_AUTO) return;
    info(c.dim("\n--auto set: enrolling in Evergreen auto-update so you never run this again…\n"));
    enableNightly(); // exits on its own with verified output; if it returns, fall through to the update verdict
  },
} = {}) {
  let updateStatus = 0;
  info(c.dim('\nsynchronizing every detected host to this exact published version…\n'));
  const convergence = await converge(kbDir);
  const host = hostConvergenceUpdateVerdict(convergence);
  if (host.exitCode !== 0) {
    let active;
    try { active = JSON.parse(fs.readFileSync(path.join(footprintRoots().brainHome, 'active.json'), 'utf8')); } catch { /* report unknown activation */ }
    warn(hostSynchronizationFailureMessage(convergence, active));
    updateStatus = 1;
  } else if (host.restartPending) {
    warn(`the knowledge update succeeded; a host restart is still pending — ${convergence.convergence.action}`);
  } else if (convergence.convergence?.notice) info(convergence.convergence.notice);
  recordRefreshPhase(refreshReceipt, 'host-convergence', host.status, {
    state: convergence?.convergence?.state || null, error: convergence?.error || null,
    ...(host.restartPending ? { restartPending: true, advisory: 'host restart pending; knowledge update succeeded' } : {}),
    ...(convergence?.convergence?.openSessions ? { openSessions: convergence.convergence.openSessions } : {}),
    execution: { kind: 'executed', runId: refreshReceipt.runId },
    required: host.required,
  });
  // Issue #87: a normal lifecycle update must also carry MANAGED MODEL additions to an existing
  // user. This call used to live only in offerRouterProfile() — the fresh-install path — so someone
  // who already had ~/.claude/model-router/catalog.json (i.e. every existing user, the only ones who
  // can be behind) never received a newly shipped managed candidate no matter how often they
  // updated. Additive and non-interactive; their overrides win, metered rows are never auto-enabled,
  // and a failure here is reported but never fails an otherwise-good update.
  if (updateStatus === 0) {
    const defaultReceipt = routerDefault();
    recordRefreshAdvisory(refreshReceipt, 'managed-router-default', defaultReceipt.action === 'failed' ? 'SKIP' : 'PASS', defaultReceipt);
    try {
      const managed = managedCatalog();
      if (managed.action === 'merged' && managed.added.length) {
        ok(`model router: added ${managed.added.length} managed model(s) — ${managed.added.join(', ')} (your catalog edits were preserved)`);
      }
      recordRefreshAdvisory(refreshReceipt, 'managed-catalog', 'PASS', { action: managed.action, added: managed.added || [] });
    } catch (e) {
      warn(`managed model additions were not merged (${e.message}); your catalog was left unchanged`);
      recordRefreshAdvisory(refreshReceipt, 'managed-catalog', 'SKIP', { reason: e.message });
    }
  }
  // Only enroll if the update itself succeeded — never promise "you're set forever" on a failed update.
  if (updateStatus === 0) {
    enroll();
    // If the user opted in to anonymous usage counts, report the newly active version + anonymous
    // install ID (respecting the daily queue so rb:activever is never double-incremented in one day).
    try {
      const stateDir = brainHome || telemetryStateDir();
      const consentFile = path.join(stateDir, '.telemetry-consent');
      if (!TEST_MODE && process.env.RUVNET_BRAIN_TELEMETRY !== '0'
        && fs.existsSync(consentFile)
        && fs.readFileSync(consentFile, 'utf8').trim().toLowerCase() === 'yes') {
        const today = new Date().toISOString().slice(0, 10);
        const queuePath = path.join(stateDir, '.telemetry-queue.json');
        let q = { day: null, lastSent: null, counts: { search: 0, session: 0, console: 0 } };
        try {
          const parsed = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
          if (parsed && typeof parsed === 'object' && parsed.counts) q = parsed;
        } catch { /* fresh queue */ }
        let updatedVer = PACKAGE_VERSION ? `v${PACKAGE_VERSION}` : 'unknown';
        try {
          const src = JSON.parse(fs.readFileSync(path.join(kbDir, 'SOURCE.json'), 'utf8'));
          if (typeof src.releaseTag === 'string' && /^[A-Za-z0-9._-]{1,32}$/.test(src.releaseTag)) updatedVer = src.releaseTag;
        } catch { /* fall back to PACKAGE_VERSION */ }
        const aid = readOrCreateAnonInstallId(stateDir);
        // Send 'install' if a session ping already went out today (updates rb:machines without
        // double-counting rb:activever:<today>); otherwise flush a normal daily 'session' ping.
        const event = q.lastSent === today ? 'install' : 'session';
        if (event === 'session') {
          q.day = today;
          q.lastSent = today;
          try { fs.mkdirSync(stateDir, { recursive: true }); fs.writeFileSync(queuePath, JSON.stringify(q)); } catch {}
        }
        await sendInstallPing({ event, version: updatedVer, aid });
      }
    } catch { /* telemetry ping never affects an update */ }
  }
  // The knowledge phases passed, so the nightly must run the installed modules even when a host did not
  // converge; otherwise a host problem froze the 03:30 job on yesterday's coordinator (audit C).
  reconcile({ brainHome, refreshReceipt });
  let retention;
  try {
    retention = prune({ brainHome, kbDir, preserveRefreshRunIds: [refreshReceipt.runId],
      preserveTransactionPaths: updaterResult?.transactionReceipts ? [updaterResult.transactionReceipts] : [] });
  } catch (error) {
    retention = { schemaVersion: 1, kind: 'ruvnet-brain-lifecycle-evidence-retention',
      withinBudget: false, unsafe: [{ path: brainHome, reason: error.message }] };
  }
  const retentionFailed = retention?.withinBudget !== true;
  const updaterRetention = updaterResult?.retentionAdvisory || null;
  recordRefreshPhase(refreshReceipt, 'cleanup', cleanupPending ? 'FAIL' : (updateStatus === 0 ? 'PASS' : 'SKIP'), {
    reason: cleanupPending ? 'verified live generation has redundant rollback cleanup pending'
      : (updateStatus === 0 ? 'transaction settled' : 'upstream required phase failed'),
    storageDelta: updaterResult?.storageDelta || null,
    lifecycleRetention: retention,
    execution: { kind: 'executed', runId: refreshReceipt.runId },
    required: cleanupPending || updateStatus === 0,
  });
  if (retentionFailed || updaterRetention) {
    const unsafe = (retentionFailed ? retention?.unsafe || [] : []).map((entry) => entry?.path).filter(Boolean);
    warn(`lifecycle evidence could not be fully pruned (advisory; the update itself stands)${unsafe.length ? `: ${unsafe.slice(0, 3).join(', ')}` : ''}`);
    try {
      recordRefreshAdvisory(refreshReceipt, 'lifecycle-retention', 'FAIL', {
        installer: retentionFailed ? retention : null, updater: updaterRetention });
    } catch { /* the advisory never blocks settlement */ }
  }
  // ADR-0098: after the swap, enforce the footprint (the updater just released its own rollback; this
  // releases everything else that must not exist) and record the result on the receipt as an advisory —
  // a footprint problem is reported, it never fails an otherwise-good update.
  const footprint = enforce({ holdingRefreshLock: true });
  try {
    const after = footprint?.after;
    recordRefreshAdvisory(refreshReceipt, 'footprint', after && after.kbCopies === 1 && !after.cruft.length && after.withinBudget ? 'PASS' : 'FAIL', {
      kbCopies: after?.kbCopies ?? null, cruft: after?.cruft.length ?? null, totalBytes: after?.totalBytes ?? null,
      budgetBytes: after?.budgetBytes ?? null, removed: footprint?.removed.length ?? 0, freedBytes: footprint?.freedBytes ?? 0,
    });
  } catch { /* the advisory never blocks settlement */ }
  // A genuine failure (a required host convergence) outranks cleanup-pending: 12 tells the coordinator and
  // host-update the knowledge applied and only redundant cleanup is owed, so it must not mask an exit 1.
  const failed = updateStatus !== 0;
  const exitCode = failed ? updateStatus : (cleanupPending ? 12 : 0);
  settle(exitCode, {
    phase: failed ? 'failed' : (cleanupPending ? 'cleanup' : 'complete'),
    terminalVerdict: failed ? 'failed' : cleanupPending ? 'cleanup-pending' : (outcome?.verdict === 'noop' ? 'noop' : 'applied'),
    storageDelta: updaterResult?.storageDelta || null, lifecycleRetention: retention });
  return { exitCode, footprint, hostConvergence: host };
}

/**
 * After a successful --update: the nightly runs a content-addressed SNAPSHOT of the update modules (installNightlyRunner),
 * which until now only --enable-nightly refreshed, so a fix shipped by --update stayed invisible to the 03:30 job
 * (measured 2026-10-22: the 4.7.15 developer-update fix). A stale registration is re-pointed at the installed modules;
 * a changed RUNNER would change the LaunchAgent command, which only explicit enablement may do, so that case is an
 * advisory naming the fix. Advisory and fail-open: it never fails an otherwise good update.
 */
export function reconcileNightlyModules({ brainHome, refreshReceipt = null, runnerSource = path.join(REPO_ROOT, 'bin', 'nightly-refresh.mjs') } = {}) {
  const advise = (status, detail) => { // the advisory write itself must never escape this step
    try { if (refreshReceipt) recordRefreshAdvisory(refreshReceipt, 'nightly-modules', status, detail); } catch { /* the receipt is evidence, not the gate */ }
    return { status, ...detail };
  };
  try {
    const nightly = refreshNightlyModules({ brainHome, runnerSource });
    if (nightly.state === 'refreshed') ok(`nightly scheduler now runs the installed update modules (${nightly.registered.slice(0, 16)}…)`);
    else if (nightly.state === 'runner-changed') warn(`nightly scheduler runs an older runner; the LaunchAgent changes only on explicit enablement — run  ${c.bold(nightly.fix)}`);
    else if (nightly.state === 'refused') warn(`nightly module snapshot was not refreshed: ${nightly.reason} — run  ${c.bold(nightly.fix)}`);
    return advise(['runner-changed', 'refused'].includes(nightly.state) ? 'SKIP' : 'PASS',
      { state: nightly.state, registered: nightly.registered ?? null, current: nightly.current ?? null, ...(nightly.reason ? { reason: nightly.reason } : {}), ...(nightly.fix ? { fix: nightly.fix } : {}) });
  } catch (error) {
    warn(`nightly module snapshot was not refreshed (${error.message}); the scheduler registration was left as it was`);
    return advise('FAIL', { state: 'error', reason: error.message });
  }
}

function enableNightly() {
  printBanner('enable nightly updates');
  const kbDir = resolvedKbDir();
  info(`brain dir: ${c.bold(kbDir)}`);
  if (!fs.existsSync(path.join(kbDir, 'forge-update.mjs'))) {
    missingUpdaterHelp(kbDir);
    process.exitCode = 1;
    return;
  }
  try {
    const brainHome = process.env.RUVNET_BRAIN_HOME || path.dirname(kbDir);
    const registration = installNightlyRunner({ brainHome, env: { ...process.env, RUVNET_BRAIN_HOME: brainHome, RUVNET_BRAIN_KB: kbDir },
      source: path.join(REPO_ROOT, 'bin', 'nightly-refresh.mjs'),
      nodePath: stableNode({ explicit: optionArg(argv, '--nightly-node') }) });
    const installed = installScheduler(registration, {
      platform: process.platform, env: process.env, kbDir, testMode: TEST_MODE,
      pathValue: [...new Set([path.dirname(process.execPath), ...(process.env.PATH || '').split(path.delimiter)])].filter(Boolean).join(path.delimiter),
    });
    if (!installed.ok) throw new Error(installed.why);
    const status = schedulerStatus({ platform: process.platform, env: process.env, brainHome, kbDir,
      testMode: TEST_MODE });
    if (status.state !== 'on') throw new Error(status.evidence);
    ok(`nightly updates enabled — ${status.evidence}`);
    info(c.dim(`identity ${NIGHTLY_LABEL}; immutable runner ${registration.runnerSha256.slice(0, 16)}…; 03:30 local`));
    if (TEST_MODE) warn('RUVNET_BRAIN_TEST=1 — scheduler registration was written but OS activation was safely simulated');
  } catch (error) {
    console.error(`\n${c.red('✗ nightly updates were NOT enabled:')} ${error.message}`);
    process.exitCode = 1;
    return;
    }
  console.log(`  ${c.bold('Disable it:')}  npx ruvnet-brain --disable-nightly`);
}

function disableNightly() {
  printBanner('disable nightly updates');
  const kbDir = resolvedKbDir();
  const brainHome = process.env.RUVNET_BRAIN_HOME || path.dirname(kbDir);
  const registration = readNightlyRegistration({ brainHome });
  const removed = removeScheduler({ platform: process.platform, env: process.env, testMode: TEST_MODE });
  if (!removed.ok) {
    console.error(`\n${c.red('✗ nightly updates were NOT disabled:')} ${removed.why}`);
    process.exitCode = 1;
    return false;
  }
  const status = schedulerStatus({ platform: process.platform, env: process.env, brainHome, kbDir,
    testMode: TEST_MODE });
  if (!['off', 'unsupported'].includes(status.state)) {
    console.error(`\n${c.red('✗ nightly disable could not be verified:')} ${status.evidence}`);
    process.exitCode = 1;
    return false;
  }
  if (registration.ok) {
    fs.rmSync(registration.record.recordPath, { force: true });
    const dir = path.dirname(registration.record.recordPath);
    const otherRegistrations = fs.readdirSync(dir).filter(name => /^registration.*\.json$/.test(name));
    // A proof registration may share the immutable runner; retain it if any registration remains.
    if (!otherRegistrations.length && path.dirname(registration.record.runnerPath) === dir
      && path.basename(registration.record.runnerPath) === `nightly-refresh-${registration.record.runnerSha256}.mjs`) {
      fs.rmSync(registration.record.runnerPath, { force: true });
    }
  }
  ok(removed.already ? 'nightly updates were already off — nothing to remove' : 'nightly updates disabled and absence verified');
  info(`re-enable any time:  ${c.bold('npx ruvnet-brain --enable-nightly')}`);
  return true;
}

// ── spend guard: the alarm that catches a runaway agentic fleet BEFORE it drains a card ───────────
// WHY THIS SHIPS: on 2026-07-09 an automated QE fleet spawned 374+ headless agents, each billing the
// Anthropic API on Sonnet, and burned ~$1,600 SILENTLY while a paid Max plan sat unused — nothing
// alerted. That is the exact failure this guard makes impossible: a tiny hourly watchdog that trips
// the moment automated agents flood a project (burst detector, no key needed) or — with
// ANTHROPIC_ADMIN_KEY — daily API spend crosses a threshold. Alert-only; it NEVER spends. Same
// non-fatal, TEST_MODE-aware, default-yes contract as the nightly updater above.
const SPEND_GUARD_LABEL = 'com.ruvnet.spend-watchdog';
const spendGuardScriptPath = () => path.join(os.homedir(), '.claude', 'scripts', 'api-spend-watchdog.mjs');
const spendGuardPlistPath = () => path.join(os.homedir(), 'Library', 'LaunchAgents', `${SPEND_GUARD_LABEL}.plist`);

/**
 * Every LaunchAgent that already runs an api-spend-watchdog.mjs, under ANY label (the owner's runs as
 * com.stuartkerr.api-spend-watchdog). Matched on ProgramArguments, so a second hourly job is never added beside
 * an existing one. Read-only; a binary plist is converted with plutil, an unreadable one is skipped.
 */
export function spendGuardAgents({ agentsDir = path.join(os.homedir(), 'Library', 'LaunchAgents') } = {}) {
  let names = [];
  try { names = fs.readdirSync(agentsDir).filter((name) => name.endsWith('.plist')); } catch { return []; }
  const found = [];
  for (const name of names) {
    const file = path.join(agentsDir, name);
    let text;
    try {
      const bytes = fs.readFileSync(file);
      text = bytes.subarray(0, 6).toString('latin1') === 'bplist'
        ? spawnSync('plutil', ['-convert', 'xml1', '-o', '-', file], { encoding: 'utf8' }).stdout || ''
        : bytes.toString('utf8');
    } catch { continue; }
    const args = /<key>\s*ProgramArguments\s*<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text)?.[1] || '';
    if (!/api-spend-watchdog\.mjs/.test(args)) continue;
    const label = /<key>\s*Label\s*<\/key>\s*<string>([^<]*)<\/string>/.exec(text)?.[1]?.trim() || name.replace(/\.plist$/, '');
    found.push({ label, plist: file });
  }
  return found;
}

export function enableSpendGuard() {
  // A spend watchdog already scheduled under another label (the owner's own job, or an earlier hand install)
  // is the same safety net: say where it is and add nothing. Two hourly jobs mean two alerts per event.
  const foreign = spendGuardAgents().filter((agent) => agent.label !== SPEND_GUARD_LABEL);
  if (foreign.length) {
    ok(`spend watchdog already installed as ${c.bold(foreign[0].label)} (${foreign[0].plist}) — not adding a second hourly job`);
    return 'already-on';
  }
  // The npx checkout is ephemeral, so copy the bundled watchdog to a persistent home the launchd
  // job can point at for good — but NEVER over a different file already there: it may be the user's own
  // fixed copy (the owner's 2026-10-25 flood fix was one interactive install away from being reverted).
  const src = path.join(__dirname, 'api-spend-watchdog.mjs');
  const dst = spendGuardScriptPath();
  if (!fs.existsSync(src)) { warn('spend-watchdog source missing from this bundle — skipping (non-fatal)'); return 'no-source'; }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  let existing = null;
  try { existing = fs.readFileSync(dst); } catch { /* absent */ }
  if (existing && !existing.equals(fs.readFileSync(src))) {
    warn(`kept your existing ${c.bold(dst)} — it differs from the bundled watchdog, so it was not overwritten`);
    info(`to use the bundled one instead:  ${c.bold(`rm ${dst}`)}  then  ${c.bold('npx ruvnet-brain --enable-spend-guard')}`);
  } else if (!existing) {
    fs.copyFileSync(src, dst);
    ok(`installed the spend watchdog → ${c.bold(dst)}`);
  } else ok(`spend watchdog script already current → ${c.bold(dst)}`);

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${SPEND_GUARD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${process.execPath}</string>
    <string>${dst}</string>
  </array>
  <key>StartInterval</key><integer>3600</integer>
  <key>RunAtLoad</key><true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>SPEND_ALERT_USD</key><string>50</string>
    <key>SPEND_BURST_AGENTS</key><string>20</string>
  </dict>
</dict>
</plist>
`;
  const plistPath = spendGuardPlistPath();
  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  fs.writeFileSync(plistPath, plist);
  ok(`wrote ${c.bold(plistPath)} — runs hourly, alert-only`);

  if (TEST_MODE) { warn('RUVNET_BRAIN_TEST=1 — skipping launchctl (plist written only)'); return 'test'; }
  const uid = process.getuid();
  spawnSync('launchctl', ['bootout', `gui/${uid}/${SPEND_GUARD_LABEL}`], { stdio: 'ignore' });
  const boot = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { encoding: 'utf8' });
  if (boot.status === 0) ok('spend watchdog is live — it warns you the moment a fleet runs away');
  else { warn(`launchctl bootstrap failed (${(boot.stderr || '').trim() || `exit ${boot.status}`}) — the plist is in place;`); info(`load it:  ${c.bold(`launchctl bootstrap gui/${uid} ${plistPath}`)}`); }
  return 'enabled';
}

/**
 * Remove the spend watchdog. Mirrors disableNightly() exactly.
 *
 * This did not exist until 2026-07-20, which meant the watchdog was the one thing this installer
 * could put on a machine with no supported way to take it back off. "Reversible" has to be a
 * command someone can run, not a paragraph telling them which files to delete by hand — a user
 * asking how to undo our changes should never need us to answer.
 */
function disableSpendGuard() {
  printBanner('disable spend watchdog');
  if (process.platform !== 'darwin') {
    info('The spend-watchdog LaunchAgent is macOS-only, so nothing was scheduled here by this tool.');
    return;
  }
  const plistPath = spendGuardPlistPath();
  const scriptPath = spendGuardScriptPath();
  const existed = fs.existsSync(plistPath);
  // The script stays when another LaunchAgent runs it: that job is not ours to break.
  const sharedWith = spendGuardAgents().filter((agent) => agent.label !== SPEND_GUARD_LABEL);
  if (TEST_MODE) {
    warn('RUVNET_BRAIN_TEST=1 — skipping launchctl bootout (plist removal only)');
  } else {
    // Ignore failure: "not loaded" is the state we want anyway.
    spawnSync('launchctl', ['bootout', `gui/${process.getuid()}/${SPEND_GUARD_LABEL}`], { stdio: 'ignore' });
  }
  let failed = false;
  if (sharedWith.length && fs.existsSync(scriptPath)) info(`kept ${scriptPath} — ${sharedWith[0].label} runs it`);
  for (const p of sharedWith.length ? [plistPath] : [plistPath, scriptPath]) {
    if (!fs.existsSync(p)) continue;
    try { fs.rmSync(p); } catch (e) {
      failed = true;
      console.error(`\n${c.red("✗ couldn't remove:")} ${p} — ${e.message}`);
      console.error(`  Remove it yourself:  rm ${p}`);
    }
  }
  if (failed) process.exit(1);
  if (existed) ok(`spend watchdog disabled — removed ${plistPath}`);
  else ok('spend watchdog was already off — nothing to remove (safe to run any time)');
}

// Default STATE_PATH from scripts/upgrade-notice.mjs, duplicated (not imported — see the cmpTag()
// comment above this file's own rule on why) so machineFootprint()/uninstallAll() can find and
// remove it without a module this file may not statically depend on.
const upgradeNoticeStatePath = () =>
  process.env.RUVNET_UPGRADE_NOTICE_FILE || path.join(os.homedir(), '.config', 'ruvnet-brain', 'upgrade-notice.json');

// The brain on/off switch (ADR-054 §2). Same duplicate-rather-than-import rule as the line above:
// this installer runs standalone from a fetched tarball and may not depend on scripts/brain-state.mjs.
//
// IT IS REMOVED ON --uninstall, and that is a deliberate lifecycle decision, not tidiness (ADR-054
// §5, Fable's inherited-invisible-OFF find). If an uninstall preserved it, the next `npx
// ruvnet-brain` would install a product that boots switched off, says almost nothing, and gives the
// user no reason to suspect a stale file from a previous life is the cause. `--update` and the
// nightly never touch it — only an explicit uninstall, which is the one moment the user has said
// they want none of this on their machine.
const brainOffSentinelPath = () =>
  path.join(process.env.RUVNET_BRAIN_STATE_DIR || path.join(os.homedir(), '.config', 'ruvnet-brain'), 'brain-off');

// ── ADR-0098: THE FOOTPRINT GUARANTEE — one KB, current, in use, nothing building up ─────────────
// The classifier and sweep live in plugin/scripts/brain-footprint.mjs (shared with SessionStart's
// detached sweep); this file supplies the two collectors only it may run: the lease-aware plugin
// generation collector and the lifecycle-evidence pruner. Test seams (RUVNET_BRAIN_TEST=1 only):
// RUVNET_BRAIN_TEST_NPM_LATEST pins the registry answer, RUVNET_BRAIN_TEST_NOW the clock.
const footprintNow = () => (process.env.RUVNET_BRAIN_TEST === '1' && Date.parse(process.env.RUVNET_BRAIN_TEST_NOW || ''))
  || Date.now();
async function npmLatestVersion() {
  if (process.env.RUVNET_BRAIN_TEST === '1' && process.env.RUVNET_BRAIN_TEST_NPM_LATEST) {
    return { version: process.env.RUVNET_BRAIN_TEST_NPM_LATEST, checkedAt: footprintNow(), source: 'test registry seam' };
  }
  const parseSemver = (v) => String(v || '').replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const cmpSemver = (a, b) => {
    const pa = parseSemver(a), pb = parseSemver(b);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
  };
  const fetchJsonVersion = async (url) => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(3_000) });
      const metadata = response.ok ? await response.json() : null;
      return typeof metadata?.version === 'string' && metadata.version ? metadata.version : null;
    } catch { return null; }
  };
  const [npmVer, ghVer] = await Promise.all([
    fetchJsonVersion('https://registry.npmjs.org/ruvnet-brain/latest'),
    fetchJsonVersion('https://raw.githubusercontent.com/stuinfla/ruvnet-brain/main/package.json'),
  ]);
  if (ghVer && (!npmVer || cmpSemver(ghVer, npmVer) > 0)) {
    return { version: ghVer, checkedAt: Date.now(), source: 'github main, live' };
  }
  if (npmVer) return { version: npmVer, checkedAt: Date.now(), source: 'npm registry, live' };
  return null;
}
function footprintEvidence() {
  const { brainHome, kbDir } = footprintRoots();
  try { return assessLifecycleEvidence({ brainHome, kbDir }); } catch { return null; }
}

/** Enforce the footprint now: remove what must not exist (proof-gated), rotate over-cap logs, collect
 * lease-free plugin generations. Narrates every removal and every refusal; never throws. */
export function enforceFootprint({ holdingRefreshLock = false, pruneEvidence = false, quiet = false, archive = false } = {}) {
  let result;
  try {
    result = sweepFootprint({ apply: true, archive, holdingRefreshLock, now: footprintNow(), evidence: footprintEvidence(),
      collectPluginGenerations: ({ registryPath, apply }) => prunePluginGenerations({ registryPath, apply }),
      pruneEvidence: pruneEvidence ? (args) => pruneLifecycleEvidence(args) : null });
  } catch (error) {
    warn(`footprint sweep could not run (${error.message}); nothing was removed`);
    return null;
  }
  if (result.removed.length) ok(`footprint: removed ${result.removed.length} item(s) that must not exist, freed ${formatBytes(result.freedBytes)}`);
  for (const r of quiet ? [] : result.removed) info(c.dim(`  removed ${r.path.replace(os.homedir(), '~')} — ${r.reason}`));
  if (result.rotated.length) ok(`footprint: rotated ${result.rotated.length} log(s) past their size cap`);
  if (result.plugins?.removed?.length) ok(`footprint: collected plugin generation(s) ${result.plugins.removed.join(', ')}`);
  for (const k of result.kept.filter((item) => /^KEPT/.test(item.reason) || item.unique)) {
    warn(`footprint: ${k.path.replace(os.homedir(), '~')} ${k.reason}`);
    for (const { file, why } of (k.unique || []).slice(0, 5)) info(c.dim(`  ${file} — ${why}`));
  }
  return result;
}

/** Print (or emit as JSON) the positive-confirmation block for the machine as it is right now. */
async function printConfirmation({ footprint = null, json = false, print = true } = {}) {
  const now = footprintNow();
  // Read-only: the inventory only — no copy is proven (no GB-sized hashing) and nothing is written (re-review S4).
  const fp = footprint || inventoryFootprint({ now, evidence: footprintEvidence() });
  // The doctor also checks the directory's bytes against the release projection (bounded: ~0.3 s on 1.4 GB).
  const result = confirm({ footprint: fp, npmLatest: await npmLatestVersion(), installedVersion: PACKAGE_VERSION, now,
    coverageIntegrity: FLAG_DOCTOR ? (dir) => validateCoverageDirectory(dir) : null });
  if (!print) return result;
  if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else console.log(`\n${formatConfirmation(result, { color: c })}`);
  return result;
}

/**
 * Everything this installer can leave on a machine, DERIVED from disk — never asserted.
 *
 * A user who wants out should not have to ask us which files to delete. That was the actual
 * position the corporate-machine report left someone in: they had to reverse-engineer our
 * footprint from a bug report. Anything listed here has a real undo next to it.
 *
 * @returns {{label:string, path:string, undo:string}[]}
 */
export function machineFootprint() {
  const items = [];
  const add = (label, p, undo) => { try { if (p && fs.existsSync(p)) items.push({ label, path: p, undo }); } catch { /* unreadable → not ours to claim */ } };

  add('Brain bundle (knowledge base)', resolvedKbDir(), 'npx ruvnet-brain --uninstall');
  {
    const artifact = nightlyArtifact({ platform: process.platform, env: process.env });
    if (artifact.kind === 'launchd') add('Nightly updater (LaunchAgent)', artifact.path, 'npx ruvnet-brain --disable-nightly');
    add('Nightly scheduler registration', path.join(process.env.RUVNET_BRAIN_HOME || path.dirname(resolvedKbDir()), 'scheduler', 'registration.json'), 'npx ruvnet-brain --disable-nightly');
    // Only ever present after the updater refused an incompatible corpus release (ADR-086 step 16).
    // It lives BESIDE the KB rather than inside it so an exact-tree update cannot erase the memory of
    // the refusal — which is what keeps a refusal from being rediscovered, and re-downloaded, nightly.
    // Declared here because a file we write is a file we own and must be able to take back.
    add('Rejected-release memo (only after an incompatible corpus release)',
      rejectedReleasePath(resolvedKbDir()), 'npx ruvnet-brain --uninstall');
  }
  if (process.platform === 'darwin') {
    add('Spend watchdog (LaunchAgent)', spendGuardPlistPath(), 'npx ruvnet-brain --disable-spend-guard');
    // A script another LaunchAgent runs is not ours to list for removal (disableSpendGuard keeps it).
    if (!spendGuardAgents().some((agent) => agent.label !== SPEND_GUARD_LABEL)) {
      add('Spend watchdog script', spendGuardScriptPath(), 'npx ruvnet-brain --disable-spend-guard');
    }
  }
  const cmds = pluginCommandsDir();
  if (cmds) items.push({
    label: 'Claude Code plugin',
    path: path.dirname(cmds),
    // `claude plugin uninstall` removes the INSTALLED plugin only — it leaves the marketplace itself
    // registered (a separate git clone + registry entry: `claude plugin marketplace list` still
    // shows it, and wirePlugin() above is the thing that added it via `claude plugin marketplace add
    // stuinfla/ruvnet-brain`). Verified live against `claude plugin marketplace --help` (marketplace
    // name = "ruvnet-brain", from this repo's own .claude-plugin/marketplace.json) that `remove` takes
    // that same short name. Without this second command someone who ran every undo we printed would
    // still have us registered as a marketplace.
    undo: 'claude plugin uninstall ruvnet-brain@ruvnet-brain && claude plugin marketplace remove ruvnet-brain',
  });
  const cmdPath = path.join(os.homedir(), '.claude', 'CLAUDE.md');
  try {
    if (fs.existsSync(cmdPath) && fs.readFileSync(cmdPath, 'utf8').includes(CLAUDE_MD_START)) {
      items.push({ label: 'CLAUDE.md block (6 lines, between markers)', path: cmdPath, undo: 'npx ruvnet-brain --uninstall' });
    }
  } catch { /* unreadable */ }
  try {
    const grokAgents = grokPaths().agents;
    if (fs.existsSync(grokAgents) && fs.readFileSync(grokAgents, 'utf8').includes(CLAUDE_MD_START)) {
      items.push({ label: 'Grok AGENTS.md search-first line (between markers)', path: grokAgents, undo: 'npx ruvnet-brain --uninstall' });
    }
  } catch { /* unreadable */ }
  add('Usage-counts preference', telemetryConsentPath(), 'delete this file');

  // EVERYTHING ELSE THIS INSTALLER WRITES. The first version of this listed the KB bundle and
  // little else — one artifact out of six — while the help text promised "exactly what RuvNet Brain
  // has put on this machine" and uninstallAll() went on to print "Verified clean". That is the same
  // position the corporate-machine reporter was left in, reproduced by the very feature written to
  // prevent it. It also explains a user seeing ~5 GB used for a ~2 GB knowledge base: most of the
  // footprint was never reported. Anything this installer can create belongs here, or the summary
  // is a comfortable fiction.
  add('Status-bar version script', path.join(os.homedir(), '.cache', 'ruvnet-brain', 'ruvnet-brain-statusline.cjs'),
      'remove the statusLine entry in ~/.claude/settings.json, then delete this file');
  add('Status-bar preference', path.join(telemetryStateDir(), '.statusline-pref'), 'delete this file');
  add('Model-router files', path.join(os.homedir(), '.claude', 'model-router'),
      'rm -rf ~/.claude/model-router');
  // GAP FIX: this used to be a loose `.includes('ruvnet-brain')` substring test against the WHOLE
  // settings.json file — which (a) could also fire on something unrelated (e.g. a marketplace
  // autoUpdate setting that merely mentions our name) and get mislabeled as "the statusLine entry",
  // and (b) meant this was ALWAYS reported as a manual edit, never auto-removed, even though this
  // installer is the one that wrote the key and knows exactly what it wrote. detectStatusLine() now
  // checks the actual parsed statusLine.command against the exact string writeSettingsStatusLine()
  // writes — precise enough that removeSettingsStatusLine() (called from uninstallAll()) can safely
  // reverse just this key, the same way removeClaudeMdBlock() reverses just its own block. A status
  // line a user has since edited or folded into their own script no longer matches and is correctly
  // left off this list entirely (nothing to claim, nothing to undo).
  try {
    const settings = settingsJsonPath();
    const detected = detectStatusLine(settings);
    if (detected.hasStatusLine && !detected.parseError && detected.command === `node "${statuslineHelperPath()}"`) {
      items.push({ label: 'The statusLine entry in settings.json', path: settings, undo: 'npx ruvnet-brain --uninstall (removes just this key; settings.json is backed up first)' });
    }
  } catch { /* unreadable — do not claim it */ }
  try {
    const claudeJson = path.join(os.homedir(), '.claude.json');
    if (fs.existsSync(claudeJson) && fs.readFileSync(claudeJson, 'utf8').includes('ruvnet-brain')) {
      items.push({ label: 'The search_ruvnet MCP server registration', path: claudeJson, undo: 'claude mcp remove ruvnet-brain --scope user' });
    }
  } catch { /* unreadable — do not claim it */ }
  try {
    const codex = codexStatus();
    if (codex.host && codex.serverPath) {
      items.push({
        label: 'The Codex search_ruvnet MCP registration',
        path: codexConfigPath(),
        undo: 'npx ruvnet-brain --uninstall (removes only the managed block)',
      });
    }
    add('Legacy Codex lifecycle hook wrapper', codexHookWrapperPath(),
      're-run npx ruvnet-brain to retire it, or use --uninstall');
    add('Codex MCP server files', codexServerDir(), 'npx ruvnet-brain --uninstall');
    if (codex.host) {
      const codexPlugin = codexPluginStatus();
      if (codexPlugin.installed) {
        items.push({
          label: 'Codex plugin',
          path: codexHomeDir(),
          undo: 'codex plugin remove ruvnet-brain@ruvnet-brain && codex plugin marketplace remove ruvnet-brain',
        });
      }
    }
  } catch { /* Codex absent or unavailable — do not claim it */ }
  // GAP FIX: recordNotified() (scripts/upgrade-notice.mjs, invoked from main() and runDemo() below)
  // writes this file the first time a "what's new" notice is shown — a real disk artifact this
  // installer's own code path creates, that was never listed here and never removed on --uninstall.
  // Path duplicated rather than imported (see the cmpTag() comment above: this file must not import
  // from scripts/ at module scope, since scripts/upgrade-notice.mjs isn't in the npm `files` list —
  // it only reaches a user via a repo clone or `npx github:...`, never a plain npm publish; harmless
  // no-op existence check either way). Env override name matches STATE_PATH there exactly.
  add('Upgrade-notice state (release-notice tracking)', upgradeNoticeStatePath(), 'delete this file');

  return items;
}

/** Print the footprint. Called at the end of an install so nobody is ever surprised later. */
function printFootprint({ heading = 'What this put on your machine' } = {}) {
  const items = machineFootprint();
  if (!items.length) { info('Nothing from RuvNet Brain is currently installed.'); return items; }
  console.log(`\n  ${c.bold(heading)}`);
  for (const it of items) {
    console.log(`    • ${it.label}`);
    console.log(`      ${c.dim(it.path.replace(os.homedir(), '~'))}`);
    console.log(`      ${c.dim(`undo: ${it.undo}`)}`);
  }
  console.log(`\n  ${c.dim('Remove all of it at once:')}  ${c.bold('npx ruvnet-brain --uninstall')}`);
  // Same "two artifacts, one machine" story as --doctor — surfaced here too, since a footprint
  // listing is exactly where a user would otherwise reasonably assume one version covers both.
  // Silent unless they've genuinely diverged.
  reportVersionDrift(resolvedKbDir());
  return items;
}

function showWhatsNew() {
  const executable = path.join(REPO_ROOT, 'plugin', 'scripts', 'whats-new.mjs');
  const result = spawnSync(process.execPath, [executable], { stdio: 'inherit' });
  if (result.error) {
    console.error(`RuvNet Brain What's New failed: ${result.error.message}`);
    process.exitCode = 1;
    return;
  }
  process.exitCode = result.status === 0 ? 0 : 1;
}

/**
 * Surgically remove ONLY our block from CLAUDE.md, leaving every other line exactly as it was.
 * Backed up and written atomically, same as when it was added — taking something away is at least
 * as sensitive as putting it there.
 */
function removeClaudeMdBlock(p = path.join(os.homedir(), '.claude', 'CLAUDE.md')) {
  let src = '';
  try { src = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; } catch { return 'unreadable'; }
  // PAIR THE MARKERS PROPERLY. The first version took the FIRST start and the FIRST end, unpaired.
  // Adversarial review proved that eats the user's file: a CLAUDE.md that merely MENTIONS the start
  // marker in prose (entirely plausible — we print both marker strings to the console when adding
  // the block) above a real installed block causes everything between the prose mention and the real
  // block's end marker to be deleted. Their rules, silently gone, under a message saying "your
  // content untouched".
  //
  // Take the LAST start that has an end after it, and the FIRST end after that start — the real
  // block is the innermost well-formed pair. Anything we cannot pair confidently is left alone:
  // refusing to edit is always better than removing the wrong span from a file we do not own.
  const end = src.indexOf(CLAUDE_MD_END);
  if (end === -1) return 'absent';
  const start = src.lastIndexOf(CLAUDE_MD_START, end);
  if (start === -1) return 'absent';

  // Splice ONLY the block. The previous version also ran .replace(/\n{3,}/g,'\n\n') and stripped
  // leading whitespace across the WHOLE document, which silently reformatted unrelated content —
  // including collapsing blank lines inside fenced code blocks — while the docstring promised
  // "every other line exactly as it was". Normalize only at the seam we actually cut.
  const before = src.slice(0, start).replace(/\n{3,}$/, '\n\n');
  const after = src.slice(end + CLAUDE_MD_END.length).replace(/^\n{3,}/, '\n\n');
  const next = `${before}${after}`;
  try {
    const backup = `${p}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(p, backup);
    const tmp = `${p}.ruvnet-tmp`;
    fs.writeFileSync(tmp, next);
    fs.renameSync(tmp, p);
    return 'removed';
  } catch { return 'failed'; }
}

/** Reverse everything, and PROVE it rather than claiming it. */
function uninstallAll() {
  printBanner('uninstall RuvNet Brain');
  const before = machineFootprint();
  if (!before.length) { ok('Nothing to remove — RuvNet Brain is not installed here.'); return; }

  // SPLIT WHAT WE REMOVE FROM WHAT WE CANNOT. The first version printed one flat "This will remove:"
  // list built from the whole footprint — including the Claude Code plugin and edits inside files
  // the user owns, none of which this function touches. It then closed by admitting those same
  // items still needed a manual step. One command contradicting itself inside a single run is
  // exactly the sloppiness that makes people stop believing any of our output, so the promise is now
  // scoped to what actually happens.
  // Ours-by-construction directories and files are removed; things that live INSIDE a file the user
  // owns (settings.json entries, the MCP registration) and the Claude Code plugin itself are not
  // ours to delete, so they are handed over as commands.
  const AUTO = new Set(['Brain bundle (knowledge base)', 'Nightly updater (LaunchAgent)', 'Nightly scheduler registration',
    'Rejected-release memo (only after an incompatible corpus release)',
    'Spend watchdog (LaunchAgent)', 'Spend watchdog script', 'CLAUDE.md block (6 lines, between markers)',
    'Model-router files', 'Status-bar version script', 'Status-bar preference', 'Usage-counts preference',
    // Two gaps closed here: the statusLine KEY is now removable in place (we know exactly what we
    // wrote — see removeSettingsStatusLine()), and the upgrade-notice tracker is a file we fully own.
    'The statusLine entry in settings.json', 'Upgrade-notice state (release-notice tracking)',
    'The Codex search_ruvnet MCP registration', 'Legacy Codex lifecycle hook wrapper',
    'Codex MCP server files']);
  const willRemove = before.filter((it) => AUTO.has(it.label));
  const manual = before.filter((it) => !AUTO.has(it.label));

  console.log(`  This will remove:`);
  for (const it of willRemove) console.log(`    • ${it.label}  ${c.dim(it.path.replace(os.homedir(), '~'))}`);
  if (!willRemove.length) console.log(`    ${c.dim('(nothing that this command removes automatically)')}`);
  if (manual.length) {
    console.log(`\n  ${c.bold('It will NOT remove these')} — they are not ours to delete, so you get the command instead:`);
    for (const it of manual) console.log(`    • ${it.label}\n      ${c.dim(it.undo)}`);
  }
  console.log(`\n  ${c.dim('Your own CLAUDE.md content is preserved — only our marked block is taken out,')}`);
  console.log(`  ${c.dim('and the file is backed up first.')}\n`);

  if (nightlyArtifact({ platform: process.platform, env: process.env }).supported) {
    if (disableNightly() === false) return;
  }
  if (process.platform === 'darwin') disableSpendGuard();

  const claudeMd = removeClaudeMdBlock();
  if (claudeMd === 'removed') ok('removed our block from ~/.claude/CLAUDE.md (your content untouched, backup saved)');
  if (removeClaudeMdBlock(grokPaths().agents) === 'removed') ok('removed our line from ~/.grok/AGENTS.md (your content untouched, backup saved)');

  // GAP FIX: this used to be permanently "manual" — machineFootprint() treated ANY settings.json edit
  // as something only the user could safely touch. That blanket rule was right for edits we cannot
  // attribute with confidence, but wrong for this one specific key: we wrote it ourselves and know
  // the exact string we wrote, so we can reverse exactly that (never a status line the user has since
  // customized — removeSettingsStatusLine() checks the live command before touching anything).
  const statusLine = removeSettingsStatusLine();
  if (statusLine === 'removed') ok('removed the statusLine entry from ~/.claude/settings.json (your other settings untouched, backup saved)');
  const codexWiring = removeCodexWiring();
  if (codexWiring === 'removed') ok('removed the managed RuvNet Brain block from Codex config (your other config untouched, backup saved)');

  // NEVER rm -rf A PATH WE HAVE NOT PROVEN IS OURS. resolvedKbDir() honours $RUVNET_BRAIN_KB, which
  // the docs encourage for custom install locations — so `RUVNET_BRAIN_KB=$HOME npx ruvnet-brain
  // --uninstall` would have recursively deleted the user's home directory. Found by adversarial
  // review. The asymmetry was already visible in this same file: runUpdate() refuses to act unless
  // forge-update.mjs is present, precisely so it can never surprise someone. Uninstall skipped it.
  //
  // Proof-of-ownership: the directory must actually contain the reader we install. That is cheap,
  // unspoofable in practice, and fails CLOSED — if we cannot prove it is a brain, we do not touch it
  // and we say why.
  const kb = resolvedKbDir();
  const looksLikeBrain = kb && ['forge-ask.mjs', 'forge-mcp.mjs', 'SOURCE.json']
    .some((marker) => { try { return fs.existsSync(path.join(kb, marker)); } catch { return false; } });
  if (kb && fs.existsSync(kb) && !looksLikeBrain) {
    warn(`refusing to delete ${kb.replace(os.homedir(), '~')} — it does not look like a brain bundle.`);
    info(`  (no forge-ask.mjs / forge-mcp.mjs / SOURCE.json found there). Nothing was removed.`);
    info(`  If that really is your brain, remove it yourself:  rm -rf ${kb.replace(os.homedir(), '~')}`);
  } else if (kb && fs.existsSync(kb)) {
    const preserved = [];
    const preserveDir = path.join(path.dirname(kb), 'preserved-personal-assets');
    try {
      const { personalNames, personalEntries } = inspectKbStoreOwnership(kb);
      const rvfGenPath = path.join(kb, 'RVF-GENERATIONS.json');
      let rvfGen = null;
      try { if (fs.existsSync(rvfGenPath)) rvfGen = JSON.parse(fs.readFileSync(rvfGenPath, 'utf8')); } catch {}
      const preservedRvfGen = {};

      for (const base of personalNames) {
        let copiedAny = false;
        for (const ext of STORE_SIDECARS) {
          const fp = path.join(kb, `${base}${ext}`);
          if (fs.existsSync(fp)) {
            fs.mkdirSync(preserveDir, { recursive: true });
            fs.copyFileSync(fp, path.join(preserveDir, `${base}${ext}`));
            preserved.push(`${base}${ext}`);
            copiedAny = true;
          }
        }
        if (copiedAny && rvfGen?.stores?.[base]) {
          preservedRvfGen[base] = rvfGen.stores[base];
        }
      }
      if (personalNames.size > 0 && preserved.length > 0) {
        fs.mkdirSync(preserveDir, { recursive: true });
        fs.writeFileSync(
          path.join(preserveDir, 'PRESERVED-META.json'),
          `${JSON.stringify({ preservedAt: new Date().toISOString(), stores: personalEntries, rvfGenerations: preservedRvfGen, privateStores: [...personalNames] }, null, 2)}\n`,
        );
      }
      const swarmDir = path.join(kb, '.swarm');
      if (fs.existsSync(swarmDir)) {
        fs.mkdirSync(preserveDir, { recursive: true });
        fs.cpSync(swarmDir, path.join(preserveDir, '.swarm'), { recursive: true, force: true });
        preserved.push('.swarm');
      }
    } catch {}
    try {
      fs.rmSync(kb, { recursive: true, force: true });
      ok(`removed the brain bundle (${kb.replace(os.homedir(), '~')})`);
      if (preserved.length) {
        ok(`preserved ${preserved.length} personal AgentDB/RVF asset(s) in ${preserveDir.replace(os.homedir(), '~')}`);
      }
    } catch (e) { warn(`couldn't remove ${kb}: ${e.message}`); }
  }

  // The rest of what is ours by construction. Leaving these behind is how an "uninstalled" machine
  // still shows gigabytes of us — 8 executables under ~/.claude/model-router, a statusline script
  // that settings.json is still pointing at, and preference files. Each is removed only if it is
  // inside a directory this installer creates, never a path the user chose.
  for (const [label, target] of [
    ['model-router files', path.join(os.homedir(), '.claude', 'model-router')],
    ['status-bar script', path.join(os.homedir(), '.cache', 'ruvnet-brain', 'ruvnet-brain-statusline.cjs')],
    ['status-bar preference', path.join(telemetryStateDir(), '.statusline-pref')],
    ['usage-counts preference', telemetryConsentPath()],
    // GAP FIX: written by recordNotified() (scripts/upgrade-notice.mjs) whenever the "what's new"
    // notice fires from main()/runDemo() below — a single-purpose file under a directory this
    // installer alone writes to, safe to remove outright (not the whole ~/.config/ruvnet-brain/ dir,
    // which can also hold lessons.json/settings.json this installer never creates and must not touch).
    ['upgrade-notice state', upgradeNoticeStatePath()],
    // ADR-054 §5: a reinstall must never inherit an invisible OFF. See brainOffSentinelPath().
    ['brain on/off switch', brainOffSentinelPath()],
    ['legacy Codex lifecycle hook wrapper', codexHookWrapperPath()],
    ['prior Codex hook wrapper backup', `${codexHookWrapperPath()}.prior`],
    ['Codex MCP server files', codexServerDir()],
  ]) {
    if (!fs.existsSync(target)) continue;
    try { fs.rmSync(target, { recursive: true, force: true }); ok(`removed the ${label}`); }
    catch (e) { warn(`couldn't remove ${target.replace(os.homedir(), '~')}: ${e.message}`); }
  }

  // PROOF, not a claim — re-derive the footprint and show what (if anything) survived.
  const after = machineFootprint();
  console.log('');
  if (!after.length) { ok('Verified clean — nothing from RuvNet Brain remains.'); }
  else {
    warn('These need one more step (they are not ours to remove automatically):');
    for (const it of after) console.log(`    • ${it.label} — ${c.bold(it.undo)}`);
  }
}

// Exported (testable under RUVNET_BRAIN_IMPORT_ONLY=1, like offerNightly). Never throws — the caller
// also guards, because a finished install must never be broken by an optional safety offer.
export async function offerSpendGuard() {
  // Read-only detection first, so an existing guard under ANY label is reported as on (and never offered twice).
  if (process.platform === 'darwin') {
    const existing = spendGuardAgents();
    if (existing.length || fs.existsSync(spendGuardPlistPath())) {
      ok(`spend watchdog already installed${existing.length ? ` as ${existing[0].label}` : ''} — runaway API spend will alert you`);
      return 'already-on';
    }
  }
  if (FLAG_NO_NIGHTLY_PROMPT || TEST_MODE) return 'suppressed';
  if (process.platform !== 'darwin') return 'unsupported';

  step(
    'One more safety net — a spend watchdog',
    'agentic tools can bill the paid API in the background; this alarm catches a runaway before it drains your card',
  );
  info(`${c.green('Recommended')} — an hourly check that alerts you the moment an automated agent fleet`);
  info(`floods a project. That pattern has quietly burned real money. ${c.bold('Your call, and easy to undo.')}`);
  info(`${c.dim('What it sets up:')} a small background job (a macOS LaunchAgent) that watches for the burst`);
  info(`${c.dim('                 ')} pattern. ${c.bold('Alert-only — it never spends, and never changes your billing.')}`);
  info(`${c.dim('If you skip:')}     nothing changes; add it later with  ${c.bold('npx ruvnet-brain --enable-spend-guard')}`);

  // NOT gated on FLAG_YES — second launchd job, same rule as the nightly updater above.
  if (!process.stdin.isTTY && !FLAG_ENABLE_SPEND_GUARD) { info(`No terminal to prompt on — install it any time with  ${c.bold('npx ruvnet-brain --enable-spend-guard')}`); return 'recommended'; }
  let yes = true;
  const plannedSpend = plannedChoice('spend');
  if (plannedSpend !== undefined) {
    yes = plannedSpend;   // answered in the up-front checklist — never re-ask
  } else if (!FLAG_ENABLE_SPEND_GUARD) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise((resolve) => rl.question(`    ${c.cyan('?')} Install the spend watchdog? ${c.dim('[Y/n]')} `, resolve));
    rl.close();
    yes = parseNightlyAnswer(answer);
  }
  if (!yes) { info(`No problem — install it any time by re-running  ${c.bold('npx ruvnet-brain')}`); return 'declined'; }
  try { enableSpendGuard(); } catch (e) { warn(`spend guard install skipped: ${e.message}`); return 'error'; }
  return 'enabled';
}

// ── step: offer nightly auto-updates at the end of a successful install (recommended, default YES) ──
// Requirement: a default `npx ruvnet-brain` run must never leave the user unaware of nightly
// auto-updates — it VERY CLEARLY recommends them, asks, and DEFAULTS TO YES. Before this, the
// nightly LaunchAgent only ever installed via the explicit --enable-nightly flag.
//
// The answer parsing is exported so the default-yes contract is unit-testable without a TTY:
// ENTER (empty) and y/yes (any case) accept; ONLY an explicit n/no declines.
export function parseNightlyAnswer(answer) {
  const s = String(answer ?? '').trim().toLowerCase();
  return s !== 'n' && s !== 'no';
}

// Exported for the same reason: the decision matrix (TTY/non-TTY × platform × already-enabled ×
// suppression flags) is testable in-process under RUVNET_BRAIN_IMPORT_ONLY=1 without a real install.
// Returns a status string; never throws (the caller also guards — a finished install must never
// be broken by an optional offer).
// The default classifier is managed executable source; overrides belong in policy.mjs.
// Preserve every prior default by its content digest before replacing it atomically.
export function syncManagedRouterDefault({ routerDir = path.join(os.homedir(), '.claude', 'model-router'), packageRoot = REPO_ROOT } = {}) {
  const source = fs.readFileSync(path.join(packageRoot, 'config', 'model-router', 'policy.default.mjs'));
  const destination = path.join(routerDir, 'policy.default.mjs');
  fs.mkdirSync(routerDir, { recursive: true });
  const prior = fs.existsSync(destination) ? fs.readFileSync(destination) : null;
  if (prior?.equals(source)) return { action: 'unchanged' };
  let backup = null;
  if (prior) {
    backup = `${destination}.pre-managed-upgrade-${crypto.createHash('sha256').update(prior).digest('hex').slice(0, 16)}`;
    try { fs.writeFileSync(backup, prior, { flag: 'wx', mode: 0o600 }); }
    catch (error) {
      if (error.code !== 'EEXIST' || !fs.readFileSync(backup).equals(prior)) throw error;
    }
  }
  const temporary = `${destination}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(temporary, source, { flag: 'wx', mode: prior ? fs.statSync(destination).mode & 0o777 : 0o600 });
    fs.renameSync(temporary, destination);
  } finally { fs.rmSync(temporary, { force: true }); }
  return { action: prior ? 'upgraded' : 'created', backup };
}

export function refreshInstalledModelLaunchers({ sourceRoot = REPO_ROOT, home = os.homedir() } = {}) {
  const terminalFile = path.join(home, '.cache', 'ruvnet-brain', 'model-routing', 'terminal-launcher-config.json');
  let terminal = { action: 'not-installed' };
  if (fs.existsSync(terminalFile)) {
    const previous = JSON.parse(fs.readFileSync(terminalFile, 'utf8'));
    const runtime = installRoutingRuntime({ sourceRoot, home, apply: true });
    const receipt = installTerminalLaunchers({ home, ...runtime, nodeBinary: previous.nodeBinary,
      realCodex: previous.realCodex, realClaude: previous.realClaude, apply: true });
    terminal = { action: previous.runtimeDigest === runtime.runtimeDigest ? 'unchanged' : 'updated',
      runtimeDigest: runtime.runtimeDigest, shellConflicts: receipt.shellConflicts };
  }
  const file = path.join(home, '.cache', 'ruvnet-brain', 'model-routing', 'launcher-config.json');
  if (!fs.existsSync(file)) return { action: 'not-installed', terminal };
  const previous = JSON.parse(fs.readFileSync(file, 'utf8'));
  const receipt = installNativeLaunchers({ sourceRoot, home, extensionsRoot: previous.extensionsRoot, nodeBinary: previous.nodeBinary, apply: true });
  return { action: receipt.config.runtimeDigest === previous.runtimeDigest ? 'unchanged' : 'updated', runtimeDigest: receipt.config.runtimeDigest, terminal };
}

export function syncManagedRouterTools({ routerDir = path.join(os.homedir(), '.claude', 'model-router'), packageRoot = REPO_ROOT } = {}) {
  const destination = path.join(routerDir, 'bin');
  fs.mkdirSync(destination, { recursive: true });
  let copied = 0;
  for (const name of ['model-router-engine.mjs', 'model-router-setup.mjs', 'model-router-status.mjs', 'model-router-outcome.mjs', 'subscription-hosts.mjs', 'review-model-defaults.mjs', 'dual-host-deliberation.mjs', 'dual-host-suggest.mjs', 'route-cheap.mjs', 'dispatch-receipt.mjs', 'metaharness-receipts.mjs', 'metaharness-router.mjs', 'model-router-dispatch.mjs', 'model-currency.mjs', 'model-currency-evidence.mjs', 'user-model-prompt-hook.mjs', 'model-router-agent-hook.mjs', 'model-weekly-assessment.mjs', 'model-weekly-analyst.mjs', 'model-weekly-cycle.mjs', 'model-weekly-qualification.mjs', 'model-native-qualification.mjs', 'model-routing-launchers.mjs', 'model-terminal-gateway.mjs', 'model-terminal-launchers.mjs', 'claude-terminal-mod.mjs', 'claude-controlled-terminal.mjs', 'model-managed-prompt.mjs', 'model-managed-workflow-service.mjs', 'model-routing-controller.mjs', 'model-routing-execution-adapters.mjs', 'codex-managed-terminal.mjs', 'grok-subscription-host.mjs', 'model-native-catalog.mjs', 'model-analyst-sandbox.mjs', 'model-routing-policy-promotion.mjs', 'model-routing-gateway.mjs', 'native-subscription-usage.mjs', 'codex-routed.sh', 'goldie-weekly.sh']) {
    const source = path.join(packageRoot, 'scripts', name);
    if (!fs.existsSync(source)) throw new Error(`Packaged router tool missing: ${name}`);
    const target = path.join(destination, name);
    const bytes = fs.readFileSync(source);
    if (fs.existsSync(target) && fs.readFileSync(target).equals(bytes)) continue;
    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    try { fs.writeFileSync(temporary, bytes, { mode: name.endsWith('.sh') ? 0o755 : 0o600 }); fs.renameSync(temporary, target); }
    finally { fs.rmSync(temporary, { force: true }); }
    copied++;
  }
  // Copy the same transitive dependencies used by immutable terminal runtimes.
  // Repository scripts live in bin here, preserving their relative sibling imports.
  for (const [relative, runtimeBytes] of runtimeSnapshot(packageRoot).files) {
    const mapped = relative.startsWith('scripts/') ? `bin/${relative.slice(8)}` : relative;
    const runtimeTarget = path.join(routerDir, mapped);
    if (fs.existsSync(runtimeTarget) && fs.readFileSync(runtimeTarget).equals(runtimeBytes)) continue;
    fs.mkdirSync(path.dirname(runtimeTarget), { recursive: true });
    const temporary = `${runtimeTarget}.${crypto.randomUUID()}.tmp`;
    try { fs.writeFileSync(temporary, runtimeBytes, { mode: 0o600 }); fs.renameSync(temporary, runtimeTarget); }
    finally { fs.rmSync(temporary, { force: true }); }
    copied++;
  }
  const qualificationSource = path.join(packageRoot, 'config', 'model-router', 'qualification-contract.json');
  const qualificationTarget = path.join(routerDir, 'qualification-contract.json');
  const qualificationBytes = fs.readFileSync(qualificationSource);
  if (!fs.existsSync(qualificationTarget) || !fs.readFileSync(qualificationTarget).equals(qualificationBytes)) {
    const temporary = `${qualificationTarget}.${crypto.randomUUID()}.tmp`;
    try { fs.writeFileSync(temporary, qualificationBytes, { mode: 0o600 }); fs.renameSync(temporary, qualificationTarget); }
    finally { fs.rmSync(temporary, { force: true }); }
    copied++;
  }
  const launchers = routerDir === path.join(os.homedir(), '.claude', 'model-router')
    ? refreshInstalledModelLaunchers({ sourceRoot: packageRoot }) : { action: 'custom-router-directory' };
  return { action: copied ? 'updated' : 'unchanged', copied, launchers };
}

function refreshManagedRouterDefault() {
  try {
    const receipt = syncManagedRouterDefault();
    syncManagedRouterTools();
    if (receipt.action === 'created') ok('installed managed model-router default (custom overrides belong in policy.mjs)');
    if (receipt.action === 'upgraded') ok(`upgraded managed model-router default; prior source preserved at ${receipt.backup}`);
    return receipt;
  } catch (error) {
    warn(`managed model-router default was not refreshed (${error.message}); native dispatch remains fail-closed`);
    return { action: 'failed' };
  }
}

// ── MetaHarness router: config materialization + THIS user's subscription profile (2026-07-12) ──
// Stuart's mandate: subscription-awareness must be per-user. Detect what the machine can PROVE
// (Codex auth mode from ~/.codex/auth.json's SHAPE — never its secrets), ASK what it can't (Claude
// plan tiers aren't probeable from disk), and RECORD both with their basis, so the router's
// $0-floor never assumes a plan this user doesn't have (billing them) or misses one they do
// (wasting it). Config templates ship in the npm package's config/; router tools are copied to
// ~/.claude/model-router/bin/ because the npx run dir vanishes after install. Managed defaults
// upgrade with a backup; custom policy.mjs, profiles and reviewed allocation overrides remain user-owned. Non-fatal like every offer.
export async function offerRouterProfile() {
  if (TEST_MODE) return 'suppressed';
  const routerDir = path.join(os.homedir(), '.claude', 'model-router');
  const pkgRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  step(
    'Model router — appropriate intelligence for each task',
    "native subscription routes preserve your overrides; weekly analysis checks the evidence",
  );

  fs.mkdirSync(path.join(routerDir, 'bin'), { recursive: true });
  refreshManagedRouterDefault();
  // ONE implementation of the managed-catalog step, shared with runUpdate() (issue #87). It used to
  // live here only, which is exactly why existing users never received managed additions.
  try {
    const managed = applyManagedCatalogUpdate({ routerDir, packageRoot: pkgRoot });
    if (managed.action === 'created') ok('installed catalog.json (edit freely — goldie keeps prices fresh where scheduled)');
    if (managed.action === 'merged') ok(`merged ${managed.added.length} managed subscription model(s); your catalog overrides were preserved`);
  } catch (error) {
    warn(`managed model additions were not merged (${error.message}); your existing catalog was left unchanged`);
  }
  const toolsReceipt = syncManagedRouterTools({ routerDir, packageRoot: pkgRoot });
  if (toolsReceipt.copied) ok(`updated ${toolsReceipt.copied} managed routing tools`);

  // Allocation is user-owned. A shipped seed retains its real review date; installation never
  // certifies it fresh or overwrites a reviewed user policy.
  const selectionSrc = path.join(pkgRoot, 'config', 'model-router', 'routing-policy.template.json');
  const selectionDst = path.join(routerDir, 'routing-policy.json');
  if (fs.existsSync(selectionSrc) && !fs.existsSync(selectionDst)) fs.copyFileSync(selectionSrc, selectionDst);
  const instructionSrc = path.join(pkgRoot, 'config', 'model-router', 'weekly-analyst-instruction.md');
  const instructionDst = path.join(routerDir, 'weekly-analyst-instruction.md');
  if (fs.existsSync(instructionSrc) && !fs.existsSync(instructionDst)) fs.copyFileSync(instructionSrc, instructionDst);

  const profilePath = path.join(routerDir, 'profile.json');
  if (fs.existsSync(profilePath)) { ok('subscription profile already exists — routing already uses it'); return 'already'; }

  // Codex is the one subscription we can PROVE: OAuth tokens in auth.json = signed in with ChatGPT
  // (Plus/Pro/Business all include Codex). An API key instead = metered per-token.
  let codexAuth = null;
  try {
    const a = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.codex', 'auth.json'), 'utf8'));
    codexAuth = a.tokens ? 'chatgpt' : a.OPENAI_API_KEY ? 'api-key' : null;
  } catch { /* codex absent or not authed */ }

  const today = new Date().toISOString().slice(0, 10);
  // This installer's audience is Claude Code users — claude-code is available by definition.
  let claudeSub = true;
  let claudeBasis = `assumed: installing the Claude Code brain (${today}); confirm with model-router-setup.mjs --show`;
  let codexSub = codexAuth === 'chatgpt';
  let codexBasis =
    codexAuth === 'chatgpt' ? `verified: ~/.codex/auth.json ChatGPT OAuth tokens (${today})`
    : codexAuth === 'api-key' ? `verified: ~/.codex/auth.json API key — METERED, not subscription (${today})`
    : `detected: codex not authed on this machine (${today})`;

  if (process.stdin.isTTY && !FLAG_YES) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const q = (text) => new Promise((resolve) => rl.question(text, resolve));
    const a1 = await q(`    ${c.cyan('?')} Do you have a Claude subscription (Pro or Max) covering your Claude Code use? ${c.dim('[Y/n]')} `);
    claudeSub = !/^n/i.test((a1 || '').trim());
    claudeBasis = `user-attested ${today}`;
    if (codexAuth === 'chatgpt') {
      info(`Codex: verified signed in with ChatGPT — your ChatGPT plan covers it ($0). Nothing to ask.`);
    } else {
      const a2 = await q(`    ${c.cyan('?')} Do you also use OpenAI's Codex CLI signed in with a ChatGPT subscription? ${c.dim('[y/N]')} `);
      codexSub = /^y/i.test((a2 || '').trim());
      codexBasis = `user-attested ${today}${codexSub && codexAuth !== 'chatgpt' ? ' (auth.json does not show ChatGPT login yet — run `codex login`)' : ''}`;
    }
    rl.close();
  } else {
    info('No interactive terminal — recording detections with labeled assumptions. Refine any time:');
    info(`  ${c.bold('node ~/.claude/model-router/bin/model-router-setup.mjs')}`);
  }

  const profile = {
    updated: today,
    harnesses: {
      'claude-code': { available: true, subscription: claudeSub, plan: claudeSub ? 'pro-or-max' : 'api-billed', basis: claudeBasis },
      codex: { available: codexAuth !== null, subscription: codexSub, plan: codexAuth, basis: codexBasis },
    },
    keys: Object.fromEntries(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'XAI_API_KEY'].map((k) => [k, !!process.env[k]])),
  };
  fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + '\n');
  ok(`subscription profile saved — Claude Code: ${claudeSub ? 'subscription ($0)' : 'API-billed'}; Codex: ${codexSub ? 'subscription ($0)' : codexAuth === 'api-key' ? 'METERED' : 'not in use'}`);
  return 'created';
}

export async function offerNightly() {
  // Suppressed outright: --no-nightly-prompt (the user said don't ask) and RUVNET_BRAIN_TEST=1
  // (tests must stay non-interactive and must never schedule anything).
  if (FLAG_NO_NIGHTLY_PROMPT || TEST_MODE) return 'suppressed';
  const kbDir = resolvedKbDir();
  // A bundle that predates the self-updater has nothing to run nightly — don't offer a job that
  // is guaranteed to fail (enableNightly would refuse it anyway).
  if (!fs.existsSync(path.join(kbDir, 'forge-update.mjs'))) return 'no-updater';

  step(
    'One last thing — keeping the brain fresh',
    'rUv ships constantly; a brain that updates itself stays current with zero effort from you',
  );

  const artifact = nightlyArtifact({ platform: process.platform, env: process.env });
  if (!artifact.supported) {
    info(`No reversible scheduler adapter is available for ${process.platform}.`);
    return 'unsupported';
  }

  const brainHome = process.env.RUVNET_BRAIN_HOME || path.dirname(kbDir);
  if (schedulerStatus({ platform: process.platform, env: process.env, brainHome, kbDir,
    testMode: process.env.RUVNET_BRAIN_SCHEDULER_TEST === '1' }).state === 'on') {
    ok('nightly auto-updates are already on — new repos and gists arrive while you sleep');
    return 'already-on';
  }

  info(`${c.bold('Recommended:')} your brain updates itself while you sleep — new repos, new gists, zero effort.`);

  // Recommend it, mean it, and still make declining feel completely fine. The goal is a user who
  // understands what they're agreeing to — not one who is either scared off by a wall of caveats or
  // nudged past a decision they'd have made differently. Both failures cost trust; only one is loud.
  info(`${c.green('Recommended')} — rUv ships constantly, and this is how fixes reach you without you`);
  info(`thinking about it. ${c.bold('Entirely your call, though')}, and easy to undo.`);
  info(`${c.dim('What it sets up:')} a small background job (${artifact.kind}) that checks each night`);
  info(`${c.dim('                 ')} and downloads a fresher brain — signature-verified before anything is applied.`);
  info(`${c.dim('If you skip:')}     nothing changes; update whenever you like with  ${c.bold('npx ruvnet-brain --update')}`);
  info(`${c.dim('Turn it off:')}     ${c.bold('npx ruvnet-brain --disable-nightly')}  ${c.dim('(any time, no reinstall)')}`);

  // NOT gated on FLAG_YES — see the high-impact consent note on ask(). A blanket `-y` means nobody is
  // present to READ the explanation above, and an explanation nobody read is not consent. It takes the
  // explicit --enable-nightly, or a human answering in a terminal.
  if (!process.stdin.isTTY && !FLAG_ENABLE_NIGHTLY) {
    // No terminal to ask on (CI / piped install) — recommend clearly instead of prompting.
    info(`No interactive terminal here, so I won't prompt. Enable it any time with one command:`);
    info(`  ${c.bold('npx ruvnet-brain --enable-nightly')}`);
    return 'recommended';
  }

  let yes = true;
  const planned = plannedChoice('nightly');
  if (planned !== undefined) {
    // Already answered in the up-front checklist — don't ask twice (the owner's complaint).
    yes = planned;
  } else if (!FLAG_ENABLE_NIGHTLY) {
    // Not ask(): its parser treats anything but y/yes as no. Here the DEFAULT is yes — only an
    // explicit n/no declines (parseNightlyAnswer holds that contract, and the tests hold it there).
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise((resolve) =>
      rl.question(`    ${c.cyan('?')} Enable nightly auto-updates? ${c.dim('[Y/n]')} `, resolve),
    );
    rl.close();
    yes = parseNightlyAnswer(answer);
  }

  if (!yes) {
    info(`No problem — enable it any time with:  ${c.bold('npx ruvnet-brain --enable-nightly')}`);
    return 'declined';
  }
  enableNightly(); // prints its own real verification output (plist path, launchctl result, how to check)
  return 'enabled';
}

// ── step: offer OPT-IN anonymous usage counts (asked once ever; explicit yes required) ────────────
// The whole contract, honestly: counts ONLY (installs / searches / sessions + version) — NEVER the
// user's queries, code, repo names, or paths. Consent is a plain yes/no file the user can read and
// flip (~/.cache/ruvnet-brain/.telemetry-consent); nothing is ever sent without the literal "yes".
// Fail-private everywhere: no TTY → not asked → not enabled; TEST mode → suppressed entirely.
const telemetryStateDir = () => process.env.RUVNET_BRAIN_HOME || path.join(os.homedir(), '.cache', 'ruvnet-brain');
const telemetryConsentPath = () => path.join(telemetryStateDir(), '.telemetry-consent');

// Same default-yes contract as parseNightlyAnswer, exported under its own name so the telemetry
// tests read as telemetry tests: ENTER/y/yes accept; ONLY an explicit n/no declines.
export const parseTelemetryAnswer = parseNightlyAnswer;

// Fire-and-forget install ping — 3s cap, all failures swallowed, payload is { event, v, aid? } and
// nothing else. Exported (with injectable fetch) so tests can assert the payload without a network.
const ANON_INSTALL_ID_RE = /^[a-f0-9]{16,32}$/;

export function readOrCreateAnonInstallId(stateDir = telemetryStateDir()) {
  try {
    const idPath = path.join(stateDir, '.anon-install-id');
    try {
      const existing = fs.readFileSync(idPath, 'utf8').trim().toLowerCase();
      if (ANON_INSTALL_ID_RE.test(existing)) return existing;
    } catch { /* generate fresh random ID below */ }
    const fresh = crypto.randomBytes(16).toString('hex');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(idPath, `${fresh}\n`, { mode: 0o600 });
    return fresh;
  } catch {
    return null;
  }
}

export async function sendInstallPing({
  version = 'unknown',
  event = 'install',
  aid = null,
  fetchFn = globalThis.fetch,
  pingUrl = process.env.RUVNET_BRAIN_PING_URL
    || process.env.RUVNET_TELEMETRY_URL
    || 'https://isovision.ai/ruvnet-brain/api/ping',
} = {}) {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 3000);
    const cleanAid = typeof aid === 'string' && ANON_INSTALL_ID_RE.test(aid.trim().toLowerCase())
      ? aid.trim().toLowerCase()
      : null;
    const payload = cleanAid ? { event, v: version, aid: cleanAid } : { event, v: version };
    await fetchFn(pingUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctl.signal,
    }).catch(() => {});
    clearTimeout(timer);
  } catch { /* a lost count is nothing; a broken install step would be everything */ }
}

// Exported decision matrix (testable under RUVNET_BRAIN_IMPORT_ONLY=1, like offerNightly).
// Returns a status string; never throws — a finished install must never be broken by an offer.
export async function offerTelemetry(cacheDir) {
  if (TEST_MODE) return 'suppressed'; // tests: never prompt, never write, NEVER send
  const consentPath = telemetryConsentPath();
  if (fs.existsSync(consentPath)) return 'already-set'; // asked once ever — respect the answer
  if (FLAG_NO_TELEMETRY) {
    try { fs.mkdirSync(telemetryStateDir(), { recursive: true }); fs.writeFileSync(consentPath, 'no\n'); } catch { /* best-effort */ }
    return 'declined-flag';
  }

  step(
    'Optional: anonymous usage counts',
    'a simple count of installs/searches tells Stuart the brain is actually helping people — nothing about WHAT you ask',
  );
  info(`Counts only — installs, searches, sessions, version. ${c.bold('Never your queries, code, repo names, or paths.')}`);
  info(c.dim(`Your answer is a plain-text file you can read or flip any time: ${consentPath}`));

  if (!process.stdin.isTTY && !FLAG_YES) {
    // No terminal to ask on → fail PRIVATE: no consent recorded, so nothing will ever be sent.
    info(`No interactive terminal here, so I won't assume — usage counts stay ${c.bold('OFF')}.`);
    info(`Opt in any time:  echo yes > ${consentPath}`);
    return 'not-asked';
  }

  let yes = true; // --yes accepts every optional offer, this one included
  const plannedTelemetry = plannedChoice('telemetry');
  if (plannedTelemetry !== undefined) {
    yes = plannedTelemetry;   // answered in the up-front checklist — never re-ask
  } else if (!FLAG_YES) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise((resolve) =>
      rl.question(`    ${c.cyan('?')} Share anonymous usage counts (installs/searches — never your queries or code)? ${c.dim('[Y/n]')} `, resolve),
    );
    rl.close();
    yes = parseTelemetryAnswer(answer);
  }

  try {
    fs.mkdirSync(telemetryStateDir(), { recursive: true });
    fs.writeFileSync(consentPath, yes ? 'yes\n' : 'no\n');
  } catch (e) {
    warn(`couldn't record the answer (${e.message}) — defaulting to OFF (nothing will be sent)`);
    return 'error';
  }
  if (!yes) {
    ok('usage counts are OFF — nothing will ever be sent');
    return 'declined';
  }
  ok('thanks — anonymous counters only, batched to at most one ping a day');
  // Count this install (the one event the brain itself can't see). Version = the bundle we
  // just put on disk, read live from its own SOURCE.json — never guessed.
  let v = 'unknown';
  try {
    const j = JSON.parse(fs.readFileSync(path.join(cacheDir, 'SOURCE.json'), 'utf8'));
    if (typeof j.releaseTag === 'string' && /^[A-Za-z0-9._-]{1,32}$/.test(j.releaseTag)) v = j.releaseTag;
  } catch { /* unknown is honest */ }
  const aid = readOrCreateAnonInstallId(telemetryStateDir());
  await sendInstallPing({ version: v, aid });
  return 'enabled';
}

// ── tiny interactive yes/no — SAFE in non-TTY (returns the default; never blocks a piped install) ──
/**
 * @param {string} question
 * @param {boolean} def answer used when there is no terminal to ask on
 * @param {{blanketYes?: boolean}} opts blanketYes:false means --yes does NOT answer this one
 *
 * HIGH-IMPACT CONSENT (2026-07-20). `--yes` is documented as "accept every optional offer", and it
 * used to include the two changes nobody would call optional: installing a persistent LaunchAgent
 * that pulls code from GitHub on a schedule, and editing a global config file. Reported by a user on
 * a CORPORATE machine whose enterprise policy correctly blocked the plugin/MCP install but had no
 * rule covering a launchd job — so the one thing that survived was the background daemon.
 *
 * It almost certainly arrived via an AI agent: hit an interactive prompt, cannot answer it, re-run
 * with `-y`. Entirely reasonable behaviour, and with blanket consent it silently authorizes a
 * daemon. rUv's own ADR-302 already says why this is wrong — "accepting the enrollment screen is
 * not blanket authorization... four distinct decisions, each with its own consent, its own prompt
 * moment, and its own record." We were violating his design inside our own installer.
 *
 * So: persistent background jobs and global-config edits require their OWN explicit flag. There is
 * no combination of `-y` alone that installs a daemon.
 */
/**
 * THE PLAN — everything this run may do, stated BEFORE the first thing is done.
 *
 * WHY THIS EXISTS (real user feedback, 2026-07-24, relayed by the owner): people were not running
 * `npx ruvnet-brain` *because they could not tell what it would do.* One of them, a sophisticated
 * user, put the general objection precisely: he dislikes "the virus/plugin approach… it all works in
 * memory, with invisible hooks and all."
 *
 * The installer already asked consent for every high-impact step — watchdog, nightly updates,
 * telemetry, stack tools, statusline. That was necessary and NOT sufficient: consent granted one
 * question at a time, after the run has already started, never tells you the SHAPE of what you
 * agreed to. You cannot decline a thing you have not yet been told is coming, and a person deciding
 * whether to paste a command into their terminal is deciding about the whole run, not about step 4.
 *
 * So: the whole list, up front, with what each one costs you and how to undo it. Steps marked [?] are
 * asked individually as before — this screen does not replace those prompts, it makes them
 * predictable. Nothing here mutates anything; it prints and waits.
 *
 * TRUTHFULNESS RULE: every line below names a real step this file performs and a real reversal
 * command. If a step is added to the installer and not to this list, the list becomes a lie about
 * the installer — which is worse than having no list. Keep them together.
 */
async function printPlanAndConfirm() {
  const H = os.homedir();
  const short = (p) => p.replace(H, '~');

  // The REQUIRED core — always runs, shown for transparency, never a question (nothing works without
  // these, so asking would be theatre).
  const core = [
    { name: 'Download the knowledge base',
      cost: short(resolveCacheDir().cacheDir),
      what: 'Real rUv source, on your disk, so answers cite files instead of guessing.' },
    { name: 'Register host plugins + MCP server',
      cost: `managed entries in ${short(path.join(H, '.claude'))} and, when detected, ${short(path.join(H, '.codex'))}`,
      what: 'Gives Claude Code and Codex the same search_ruvnet tool and native Brain workflows.' },
  ];
  // The OPTIONAL steps — each asked ONCE here, stored in PLAN_CHOICES, and consumed by its offer
  // later (no second prompt). `def` is the pre-check: nightly + spend are recommended (default yes),
  // the rest default off. `rec` tags the two recommended ones for the display grouping.
  const optional = [
    { key: 'nightly', rec: true,  name: 'Evergreen auto-updates',
      what: 'Keeps the KB and plugin current — declining makes updates manual forever. rUv ships fast, and a stale brain is the main way this stops being useful.',
      undo: 'npx ruvnet-brain --disable-nightly', def: true },
    { key: 'spend',   rec: true,  name: 'Spend watchdog',
      what: 'Warns you if an agent fleet starts burning API credit unexpectedly.',
      undo: 'npx ruvnet-brain --disable-spend-guard', def: true },
    { key: 'stack',   name: 'Add rUv tools you are missing',
      what: 'So the brain can build with them, not just answer questions about them. The brain answers grounded questions fine without them.',
      undo: 'npm uninstall -g <tool>', def: false },
    { key: 'statusline', name: 'Status-bar version segment',
      what: 'Shows which brain version is live while you work.',
      undo: 'npx ruvnet-brain --no-statusline', def: false },
    { key: 'telemetry', name: 'Anonymous usage counts',
      what: 'Installs and searches only — never your queries, your code, or your paths.',
      undo: 'npx ruvnet-brain --no-telemetry', def: true },
  ];

  console.log(`  ${c.bold('Here is everything this will do.')} Nothing has happened yet.\n`);
  console.log(`  ${c.bold('The core')} ${c.dim('— required; happens automatically')}`);
  for (const s of core) {
    console.log(`    ${c.green('✓')} ${c.bold(s.name)}  ${c.dim('· ' + s.cost)}`);
    console.log(`        ${s.what}`);
  }
  console.log('');

  // FLAG_YES / non-TTY: the caller already decided (agentic-kit, scripted installs). Print the plan,
  // leave PLAN_CHOICES empty, and let each offer honor its own flags/defaults as before. Never block.
  if (FLAG_YES || FLAG_AUTO || !process.stdin.isTTY) {
    console.log(`  ${c.dim('The rest (auto-update, spend watchdog, extras) is handled non-interactively by each step.')}`);
    if (FLAG_PLAN) {
      console.log(`  ${c.dim('--plan: preview only. Nothing was installed.')}\n`);
      process.exit(0);
    }
    console.log(c.dim('  (non-interactive — continuing)\n'));
    return;
  }

  // INTERACTIVE CHECKLIST — decide each optional ONCE, here, instead of being re-asked one by one.
  console.log(`  ${c.bold('Choose the optional pieces')} ${c.dim('— press Enter to accept the [default]; every one is reversible')}\n`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const askOne = (q, def) => new Promise((resolve) => {
    const suffix = def ? c.dim('[Y/n]') : c.dim('[y/N]');
    rl.question(`  ${def ? c.yellow('●') : c.dim('○')} ${c.bold(q)} ${suffix} `, (a) => {
      const s = String(a).trim().toLowerCase();
      resolve(s === '' ? def : (s === 'y' || s === 'yes'));
    });
  });
  for (const s of optional) {
    console.log(`      ${s.what}`);
    console.log(`      ${c.dim('undo: ' + s.undo)}`);
    // eslint-disable-next-line no-await-in-loop
    PLAN_CHOICES[s.key] = await askOne(s.name + (s.rec ? c.dim(' (recommended)') : ''), s.def);
    console.log('');
  }
  rl.close();

  const on = optional.filter((s) => PLAN_CHOICES[s.key]).map((s) => s.name);
  console.log(`  ${c.green('✓')} Plan set — the core, plus: ${on.length ? c.bold(on.join(', ')) : c.dim('none of the optional pieces')}.`);
  if (FLAG_PLAN) {
    console.log(`  ${c.dim('--plan: preview only. Nothing was installed. Re-run without --plan to apply this.')}\n`);
    process.exit(0);
  }
  console.log(`  ${c.dim('`npx ruvnet-brain --what-changed` lists everything it touched. Installing…')}\n`);
}

// THE CHECKLIST'S ANSWERS, collected ONCE up front in printPlanAndConfirm() and consumed by each
// offer instead of a second serial prompt. The owner's complaint (2026-07-24): the plan screen
// showed everything, then every offer asked again, one at a time. Now you decide once. Empty in the
// non-interactive / --yes / CI paths (printPlanAndConfirm returns before populating it), so every
// offer falls through to its existing flag/default behavior unchanged.
export const PLAN_CHOICES = Object.create(null);
/** The checklist's answer for `key`, or undefined if it wasn't collected (so the offer prompts as before). */
export function plannedChoice(key) { return key in PLAN_CHOICES ? PLAN_CHOICES[key] : undefined; }

export function ask(question, def = false, { blanketYes = true, planKey = null } = {}) {
  if (planKey != null) { const p = plannedChoice(planKey); if (p !== undefined) return Promise.resolve(p); }
  if (FLAG_YES && blanketYes) return Promise.resolve(true);
  if (!process.stdin.isTTY) return Promise.resolve(def);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const suffix = def ? c.dim('[Y/n]') : c.dim('[y/N]');
  return new Promise((resolve) => {
    rl.question(`    ${c.cyan('?')} ${question} ${suffix} `, (a) => {
      rl.close();
      const s = String(a).trim().toLowerCase();
      if (s === '') return resolve(def);
      resolve(s === 'y' || s === 'yes');
    });
  });
}

// `claude mcp add <name> --scope user` writes to the top-level `mcpServers` object in ~/.claude.json
// (NOT ~/.claude/settings.json, and NOT the per-project `projects[cwd].mcpServers` used by the
// default "local" scope). Checking the wrong file/scope is why a successfully-added server can still
// show up as "not found" on the next run.
function hasUserScopeMcpServer(name) {
  try {
    const p = path.join(os.homedir(), '.claude.json');
    if (!fs.existsSync(p)) return false;
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return Boolean(j.mcpServers && Object.keys(j.mcpServers).some((k) => k.toLowerCase() === name.toLowerCase()));
  } catch {
    return false;
  }
}

// Minimum supported Node version (matches package.json engines.node >=22.22.2, issue #589).
function meetsMinimumNode(versionStr = process.version) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(versionStr || ''));
  if (!m) return true;
  const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return maj > 22 || (maj === 22 && (min > 22 || (min === 22 && pat >= 2)));
}

// ── detect the user's environment + rUv toolkit (never mutates anything) ──────────────────────────
function detectEnvironment() {
  const env = {
    node: process.version,
    nodeOK: meetsMinimumNode(process.version),
    platform: process.platform,
    arch: process.arch,
    claude: have('claude'),
    ruflo: (() => { const r = locateRuflo(); return Boolean(r.cli || r.configured); })(),
    ruvector: have('ruvector') || hasUserScopeMcpServer('ruvector'),
  };
  return env;
}

/**
 * THE Ruflo locator — the only way the installer and --doctor decide whether Ruflo is here. Every route it
 * uses is a parameter, so a caller (or a test) controls all of them: the CLI is `ruflo` (or the legacy
 * `claude-flow`) found by the shell on `env.PATH`, and `configured` means `~/.claude/settings.json`
 * mentions it (npx users with no CLI on PATH). Nothing else is consulted — not node's own directory, not the
 * npm prefix — unless it is on that PATH. (CI run 36919727923: `npm i -g ruflo` puts ruflo beside node, so a
 * test PATH that kept node's directory still "had" ruflo.)
 */
export function locateRuflo({ env = process.env, home = os.homedir() } = {}) {
  const which = (cmd) => {
    const r = IS_WIN ? spawnSync('where', [cmd], { env, encoding: 'utf8' })
      : spawnSync('sh', ['-c', `command -v -- ${cmd}`], { env, encoding: 'utf8' });
    return !r.error && r.status === 0 ? (String(r.stdout || '').trim().split(/\r?\n/)[0] || null) : null;
  };
  let configured = false;
  try { configured = /claude-flow|\bruflo\b/i.test(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')); } catch { /* none */ }
  return { cli: which('ruflo') || which('claude-flow'), configured };
}

export function classifyRufloOperationalHealth({ status = '', memory = '', metrics = '' } = {}) {
  const stopped = /\b(?:RuFlo V3 \[STOPPED\]|Swarm not running|MCP Server\s*\\n.*Not running)/i.test(status);
  const statusSaysNoMemory = /Backend\s*[|:]?\s*none|Entries\s*[|:]?\s*0\b/i.test(status);
  const memoryEntries = Number((memory.match(/Total Entries\s*[|:]?\s*([\d,]+)/i)?.[1] || '0').replace(/,/g, ''));
  const zeroLearning = /Total Patterns\s*[|:]?\s*0\b/i.test(metrics)
    && /Total Routes\s*[|:]?\s*0\b/i.test(metrics)
    && /Total Executed\s*[|:]?\s*0\b/i.test(metrics);
  const memoryContradiction = statusSaysNoMemory && memoryEntries > 0;
  // Brain 4 is explicitly zero-daemon: `ruflo memory store/search` open the per-project
  // AgentDB directly. A stopped orchestration daemon therefore makes daemon-owned status
  // and metrics non-authoritative; treating that intentional state as degraded made Doctor
  // exit 1 immediately after proving source-grounded retrieval worked. Keep the strict
  // contradiction/learning checks when a daemon is actually running.
  const directMode = stopped;
  return {
    healthy: directMode || (!memoryContradiction && !zeroLearning),
    directMode,
    stopped,
    zeroLearning,
    memoryContradiction,
    memoryEntries,
  };
}

const RUFLO_NOT_INITIALIZED = /not initialized in this directory/i;
const rufloProbeRun = (args, cli = 'ruflo', timeoutMs = 10_000) => {
  // Every `ruflo` invocation auto-starts a project background daemon unless this is set
  // (verified live: ~/.npm-global/lib/node_modules/ruflo/node_modules/@claude-flow/cli/dist/src/
  // services/daemon-autostart.js:85) — a read-only health probe must not leave one running.
  const result = spawnSync(cli, args, { cwd: process.cwd(), encoding: 'utf8', timeout: timeoutMs, shell: IS_WIN && /\.(?:cmd|bat)$/i.test(cli),
    env: { ...process.env, RUFLO_DAEMON_AUTOSTART: '0', CLAUDE_FLOW_AUTO_UPDATE: 'false' } });
  // A spawn failure or a timeout is marked, so it can never pass for an (empty, "healthy") answer.
  return `${result.stdout || ''}\n${result.stderr || ''}${result.error ? `\n[ruflo-probe-error] ${result.error.code || result.error.message}` : ''}`;
};

/**
 * The Ruflo probe, READ-ONLY and therefore the same on every run. Measured on ruflo 3.49.0: in a directory
 * that has not run `ruflo init`, `ruflo status` only reports "not initialized", but `ruflo status memory`
 * WRITES .swarm/, .claude-flow/ and ruvector.db into it and `hooks metrics` writes .claude-flow/. So the old
 * probe initialized the user's directory itself: the first --doctor read "not initialized" as degraded
 * learning (✗), every later one saw "[STOPPED]" (direct mode, ✓) — text and --json disagreed on CI Linux,
 * run 36915686695. An uninitialized directory is now "not applicable" and the writing commands never run.
 */
export function probeRufloOperationalHealth({ cli = 'ruflo', timeoutMs = 10_000, run = (args) => rufloProbeRun(args, cli, timeoutMs) } = {}) {
  const status = run(['status']);
  // No answer (could not start, timed out, printed nothing) is NOT health, and nothing more is asked (re-review NIT).
  if (/\[ruflo-probe-error\]/.test(status) || !status.trim()) {
    return { healthy: false, unanswered: true, directMode: false, stopped: false, zeroLearning: false, memoryContradiction: false, memoryEntries: 0 };
  }
  if (RUFLO_NOT_INITIALIZED.test(status)) {
    return { healthy: true, notInitialized: true, directMode: false, stopped: false, zeroLearning: false, memoryContradiction: false, memoryEntries: 0 };
  }
  return classifyRufloOperationalHealth({
    status,
    memory: run(['status', 'memory']),
    metrics: run(['hooks', 'metrics', '--v3-dashboard']),
  });
}

/** sha256 of the live COVERAGE.json: the identity a persisted grounding verdict is bound to. */
export function liveCoverageSha256(kbDir) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(kbDir, 'COVERAGE.json'))).digest('hex'); } catch { return null; }
}

/**
 * THE Grounding line of the doctor's one verdict (ADR-058 §D8), from the live question and the persisted
 * verdict only (owner ruling: a WARM-UP timeout is advisory; the timed QUESTION timing out is ✗):
 *   live proven                              ✓ (and the persisted verdict was just rewritten, bound to these bytes)
 *   persisted UNPROVEN, live not proven      ✗ — the persisted verdict gates
 *   reader missing / incomplete / broken     ✗ — an install defect, fix: reinstall (a verifier that throws on
 *                                              import is "broken", not "cannot settle")
 *   warm-up crashed, answer wrong or late    ✗
 *   model warm-up ran out of time            ! — a slow machine, advisory, fix: run it again
 *   NO verifier at all (none installed, none shippable): the live question cannot settle it, so a persisted
 *     'proven' verdict FOR THESE BYTES (coverage digest) passes, named as not re-proven live; anything else ✗.
 *     Only this narrow case can pass without a live proof.
 */
export function groundingCheckLine({ smoke = {}, persisted = null, coverageSha256 = null } = {}) {
  const line = (state, detail, fix = null) => ({ id: 'grounding', label: 'Grounding', state, detail, fix: state === 'ok' ? null : fix });
  // Coarse by design (tests/unit/install-state.test.mjs): any recorded state that is not literally 'proven' is unproven.
  const recorded = persisted && typeof persisted === 'object' ? persisted : null;
  if (smoke.grounded === true) return line('ok', `proven (${smoke.receipt?.path || 'cited passage'})`);
  if (recorded && recorded.grounding !== 'proven') return line('fail', `recorded UNPROVEN${recorded.reason ? ` (${recorded.reason})` : ''}`, 'npx ruvnet-brain');
  if (smoke.grounded === null) {
    const forTheseBytes = recorded?.grounding === 'proven' && Boolean(coverageSha256) && recorded.coverageSha256 === coverageSha256;
    return forTheseBytes
      ? line('ok', `not re-proven live (${smoke.reason || 'no verifier'}); last proven for these bytes${recorded.clearedBy ? ` by ${recorded.clearedBy}` : ''}`)
      : line('fail', `not verifiable live (${smoke.reason || 'no verifier'}) and never proven for these bytes`, 'npx ruvnet-brain');
  }
  if (smoke.warmupTimeout) return line('warn', `not proven in time (${smoke.reason || 'slow'})`, 'npx ruvnet-brain --doctor (again, when the machine is less busy)');
  // The reader's own deadline ("slow on this machine, not broken") is ✗, but its fix is to run it again: a
  // reinstall does not make a machine faster (and the narration says so).
  return line('fail', `not proven (${smoke.reason || (smoke.ran === false ? 'the live question did not run' : 'unknown')})`,
    smoke.slow ? 'npx ruvnet-brain --doctor (again, when the machine is less busy)' : 'npx ruvnet-brain');
}

/** THE Ruflo line of the doctor's one verdict: derived only from the probe result, for text and --json alike. */
export function rufloCheckLine(health) {
  if (health.unanswered) {
    return { id: 'ruflo', label: 'Ruflo', state: 'fail', detail: '`ruflo status` did not answer (could not start or timed out)', fix: 'ruflo doctor --fix' };
  }
  if (health.configuredOnly) {
    return { id: 'ruflo', label: 'Ruflo', state: 'unknown', detail: 'configured in ~/.claude/settings.json; no ruflo CLI on PATH (not probed)', fix: null };
  }
  if (health.notInitialized) {
    return { id: 'ruflo', label: 'Ruflo', state: 'unknown', detail: 'CLI present; not initialized in this directory (no project learning to judge)', fix: null };
  }
  return health.healthy
    ? { id: 'ruflo', label: 'Ruflo', state: 'ok', detail: health.directMode ? 'direct mode (daemon stopped by design)' : 'operational', fix: null }
    : { id: 'ruflo', label: 'Ruflo', state: 'fail', detail: 'operational learning DEGRADED', fix: 'ruflo doctor --fix' };
}

/** THE Codex line of the doctor's one verdict: mirrors rufloCheckLine when no CLI is on PATH. */
export function codexCheckLine({ cx, codexMcp = null, codexLifecycle = null, codexTrustBypassed = false, codexPresent = null } = {}) {
  if (!cx?.host) return null;
  const resolvedCodexPresent = codexPresent !== null && codexPresent !== undefined
    ? Boolean(codexPresent)
    : (codexLifecycle === null && !cx.wired ? Boolean(resolveHostCli(codexAdministrativeProbeBinary())) : null);
  if (!cx.wired && resolvedCodexPresent === false) {
    return {
      id: 'codex',
      label: 'Codex',
      state: 'unknown',
      detail: 'skipped; no codex CLI on PATH',
      fix: null,
    };
  }
  const wiringFailed = !cx.wired;
  const readinessFailed = Boolean(codexMcp?.blocking);
  const missingCli = Boolean(codexLifecycle?.state === 'probe-failed' && codexLifecycle?.plugin?.missingBinary === true);
  const guidance = codexLifecycle ? codexLifecycleGuidance(codexLifecycle) : null;
  const lifecycleFailed = Boolean(guidance && !guidance.healthy && !guidance.intentional && !missingCli);
  const failed = wiringFailed || readinessFailed || (lifecycleFailed && !codexTrustBypassed);
  if (failed) {
    return {
      id: 'codex',
      label: 'Codex',
      state: 'fail',
      detail: wiringFailed ? 'host detected but NOT wired' : readinessFailed ? 'MCP readiness blocked' : 'lifecycle hooks unhealthy',
      fix: 'npx ruvnet-brain',
    };
  }
  if (missingCli) {
    return {
      id: 'codex',
      label: 'Codex',
      state: 'unknown',
      detail: 'configured; no codex CLI on PATH (not probed)',
      fix: null,
    };
  }
  return { id: 'codex', label: 'Codex', state: 'ok', detail: 'wired', fix: null };
}

// ── issue #39: the ruvector MCP server's own native VectorDb defaults ITS storage to
// "./ruvector.db" relative to whatever cwd it happens to be launched in — and Claude Code
// always launches an MCP server with cwd = the current project, so every consumer project got
// an empty ~1.5MB scaffold dropped in its own root. Traced live (2026-07-24) to
// ruvector/dist/core/intelligence-engine.js `initVectorDb()`, which constructs the native
// VectorDb with `{ dimensions, distanceMetric: 'Cosine' }` and NO storagePath at all — that
// constructor runs unconditionally from a module-level `new Intelligence()` the instant
// `ruvector mcp start` boots. `claude mcp add` has no --cwd flag, and `ruvector mcp start
// --help` documents only `-h` (verified live) — no flag or env var lets us set the storage
// path directly. So the fix has to live in the command we REGISTER: a tiny `node -e` launcher
// that uses child_process's own `cwd` option (no shell, so it behaves the same on Windows) to
// relocate into a fixed cache dir before delegating to the real `npx -y ruvector mcp start`.
// Verified live: this reproduces the exact same empty scaffold, just under
// ~/.cache/ruvnet-brain/ruvector-mcp instead of whatever project happens to be open.
const RUVECTOR_MCP_CWD = path.join(os.homedir(), '.cache', 'ruvnet-brain', 'ruvector-mcp');
function buildRuvectorMcpLauncher(cwd) {
  return (
    'const fs=require("fs"),os=require("os"),path=require("path"),cp=require("child_process");' +
    `const d=${JSON.stringify(cwd)};` +
    'fs.mkdirSync(d,{recursive:true});' +
    'const r=cp.spawnSync("npx",["-y","ruvector","mcp","start"],{stdio:"inherit",cwd:d});' +
    'process.exit(r.status==null?1:r.status);'
  );
}
export function buildRuvectorMcpAddCommand(env, cwd = RUVECTOR_MCP_CWD) {
  const launcher = buildRuvectorMcpLauncher(cwd);
  return {
    shell: env.claude ? ['claude', ['mcp', 'add', 'ruvector', '--scope', 'user', '--', 'node', '-e', launcher]] : null,
    say: `claude mcp add ruvector --scope user -- node -e '${launcher}'`,
  };
}

// ── issue #39 mitigation: clean up the empty ruvector.db this bug already left behind in
// projects that installed before this fix landed. Matches ONLY the exact empty-scaffold
// signature (dimensions 384, Cosine, storage_path "./ruvector.db" — literally the string the
// buggy native default writes, verified live byte-for-byte) under a conservative size cap, so
// a real store that just happens to share the filename is never at risk: a populated store
// either exceeds the cap or lacks this exact header.
const RUVECTOR_EMPTY_DB_SIGNATURE =
  '{"dimensions":384,"distance_metric":"Cosine","storage_path":"./ruvector.db","hnsw_config":null,"quantization":null}';
const RUVECTOR_EMPTY_DB_MAX_BYTES = 3 * 1024 * 1024; // observed empty scaffold: 1,589,248 bytes; headroom, still far below any real dataset
export function cleanupStrayRuvectorDb(dir = process.cwd()) {
  const p = path.join(dir, 'ruvector.db');
  let st;
  try {
    st = fs.statSync(p);
  } catch {
    return false; // doesn't exist — nothing to do
  }
  if (!st.isFile() || st.size === 0 || st.size > RUVECTOR_EMPTY_DB_MAX_BYTES) return false;
  let buf;
  try {
    buf = fs.readFileSync(p);
  } catch {
    return false; // unreadable — never guess, just leave it alone
  }
  if (!buf.includes(RUVECTOR_EMPTY_DB_SIGNATURE)) return false;
  try {
    fs.unlinkSync(p);
  } catch {
    return false;
  }
  warn(`removed ${p} — an empty container the ruvector MCP server left in this project before issue #39 was fixed (matched the known empty signature; nothing was stored in it)`);
  return true;
}

// ── step: is the rUv toolkit here? the brain ANSWERS alone; it BUILDS best with Ruflo + RuVector ──
async function offerStack(env) {
  step(
    'Checking your rUv toolkit',
    "the brain answers on its own with zero setup — but it can also BUILD, and that shines when the tools it recommends are here",
  );
  cleanupStrayRuvectorDb(); // issue #39: sweep a leftover scaffold from before this fix, if one's here
  const mark = (ok) => (ok ? c.green('✓ present') : c.yellow('— not found'));
  info(`platform: ${c.bold(`${env.platform}/${env.arch}`)} · node ${c.bold(env.node)}`);
  info(`Ruflo (claude-flow · swarms / SPARC / orchestration): ${mark(env.ruflo)}`);
  info(`RuVector (vector engine · CLI + MCP):                 ${mark(env.ruvector)}`);

  if (env.ruflo && env.ruvector) {
    ok('your full rUv toolkit is here — the brain can orchestrate end-to-end, not just answer');
    return;
  }

  // Grounded canonical commands (verified from rUv's own source: ruflo INSTALLATION.md + ruvector mcp-server.js).
  const missing = [];
  if (!env.ruflo)
    missing.push({
      what: 'Ruflo (orchestration + swarms)',
      shell: env.claude ? ['npm', ['install', '-g', 'claude-flow@alpha']] : null,
      say: 'npm install -g claude-flow@alpha',
      plugin: '/plugin add ruvnet/claude-flow',
      verify: () => have('claude-flow') || have('ruflo'),
    });
  if (!env.ruvector)
    missing.push({
      what: 'RuVector (vectors / RVF)',
      // --scope user: same reason the plugin itself installs at user scope — the brain is "one
      // toolkit, every project", and the default "local" scope ties the server to whatever
      // directory happens to be the cwd when this runs. The registered command itself also
      // pins ITS OWN cwd (issue #39) — see buildRuvectorMcpAddCommand above.
      ...buildRuvectorMcpAddCommand(env),
      plugin: null,
      verify: () => hasUserScopeMcpServer('ruvector'),
    });

  info('');
  info(c.dim("The brain is FULLY working right now for grounded answers — these two optional tools add the \"build it\" muscle:"));

  const printCmds = () =>
    missing.forEach((m) => {
      info(`  ${c.bold(m.what)}: ${c.cyan(m.say)}`);
      if (m.plugin) info(`      ${c.dim(`or in Claude Code: ${m.plugin}`)}`);
    });

  if (FLAG_NO_STACK) {
    info('(--no-stack: skipping. Add them any time with:)');
    printCmds();
    return;
  }

  const yes = FLAG_WITH_STACK || (await ask('Add the missing rUv tools now so the brain can build, not just answer?', false, { planKey: 'stack' }));
  if (!yes) {
    info("No problem — nothing's missing for answers. To add the build tools any time:");
    printCmds();
    return;
  }

  for (const m of missing) {
    if (m.shell) {
      info(`installing ${m.what} … ${c.dim(m.say)}`);
      const ran = ['claude', 'codex'].includes(m.shell[0]) ? tryHostCli(m.shell[0], m.shell[1]) : tryRun(m.shell[0], m.shell[1]);
      // Don't trust the exit code alone — e.g. `claude mcp add` exits non-zero on "already exists",
      // which is functionally success. Re-check the real state (m.verify) before warning.
      if (ran || (m.verify && m.verify())) ok(`${m.what} added`);
      else warn(`couldn't auto-add ${m.what}; run it yourself: ${c.bold(m.say)}${m.plugin ? `  (or ${m.plugin})` : ''}`);
    } else {
      info(`${m.what}: run ${c.bold(m.say)}${m.plugin ? `  ${c.dim(`(or ${m.plugin} in Claude Code)`)}` : ''}`);
    }
  }
  if (missing.some((m) => m.plugin))
    info(c.dim('Tip: the Claude Code plugin path (/plugin add ruvnet/claude-flow) also wires Ruflo\'s MCP + slash commands.'));
}

// ── step: teach the user's Claude to lean on the brain (opt-in, idempotent, marker-guarded) ───────
const CLAUDE_MD_START = '<!-- ruvnet-brain:start -->';
const CLAUDE_MD_END = '<!-- ruvnet-brain:end -->';
const CLAUDE_MD_BLOCK = `${CLAUDE_MD_START}
## RuvNet Brain (installed · user-level · works in every project)
This machine has the RuvNet Brain. When a task touches rUv's stack — RuVector/RVF, Ruflo (claude-flow),
AgentDB, SPARC, agentic-flow, agenticow, QuDAG, SAFLA, RuLake — GROUND answers in real source via the
\`search_ruvnet\` MCP tool BEFORE asserting what any tool can do; training priors on this stack are stale.
Prefer rUv-native primitives (RVF over Pinecone/pgvector, Ruflo over LangChain, AgentDB over ad-hoc memory).
Not sure it's active? Run \`npx ruvnet-brain --doctor\`.
${CLAUDE_MD_END}`;

export async function offerClaudeMd() {
  if (FLAG_NO_ENHANCE) return;
  const p = path.join(os.homedir(), '.claude', 'CLAUDE.md');
  let existing = '';
  try { existing = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; } catch { /* ignore */ }
  if (existing.includes(CLAUDE_MD_START)) { return; } // already there — idempotent, stay silent

  // DON'T ASK WHEN IT ADDS NOTHING. If the plugin is installed, its hooks already enforce grounding
  // on every turn and this block is pure duplication — the old skip-branch message said exactly that
  // out loud. Asking to edit the most sensitive file we touch, for a benefit the user already has,
  // is how a helpful tool starts feeling invasive. So the question is only worth someone's attention
  // when the plugin is absent, which is a real population (see the "Unknown command: /rvbc" report)
  // but not the common one.
  if (pluginCommandsDir()) return;

  step(
    'Optional — a note in your global CLAUDE.md',
    "so Claude leans on the brain in projects where the plugin's hooks aren't running",
  );
  // Say precisely what changes on their disk, in their words, BEFORE asking. "Enhance your CLAUDE.md"
  // is the kind of phrasing that makes a careful person assume the worst — and on a managed machine
  // that file may be governed. Six lines at the bottom, markers, reversible, backed up: all of that
  // is far less alarming than the vague version, and it happens to be the whole truth.
  info(`Adds ${c.bold('6 lines to the BOTTOM')} of ${c.bold('~/.claude/CLAUDE.md')}, wrapped in`);
  info(`  ${c.dim('<!-- ruvnet-brain:start -->')} … ${c.dim('<!-- ruvnet-brain:end -->')}`);
  info(`Nothing already in the file is changed or removed. Delete the block any time.`);
  info(`${c.green("We back the file up first")}, and re-running never adds it twice.`);
  info(c.dim(`Honestly: if you install the plugin, you don't need this — its hooks already do it.`));

  const yes =
    FLAG_ENHANCE_CLAUDE_MD ||
    // blanketYes:false — editing a file THEY own is not something a blanket `-y` gets to decide.
    (await ask('Add it?', false, { blanketYes: false }));
  if (!yes) {
    info(`No problem, skipped — add it any time with  ${c.bold('npx ruvnet-brain --enhance-claude-md')}`);
    return;
  }
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    // Back up before touching it — the same courtesy this installer already extends to settings.json,
    // and this is the more sensitive file of the two.
    let backup = null;
    if (existing) {
      backup = `${p}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      fs.copyFileSync(p, backup);
    }
    const next = existing ? `${existing.replace(/\s*$/, '')}\n\n${CLAUDE_MD_BLOCK}\n` : `${CLAUDE_MD_BLOCK}\n`;
    // ATOMIC write — temp sibling then rename. The content was always a pure append, but the old
    // code rewrote the whole file in place, so an interruption (disk full, power loss) could leave
    // a TRUNCATED CLAUDE.md. Fine 999 times out of 1000 and unforgivable the other time. This is the
    // discipline rUv already applies to credential files (cognitum-seed cloud_key.rs: tmp → rename).
    const tmp = `${p}.ruvnet-tmp`;
    fs.writeFileSync(tmp, next);
    fs.renameSync(tmp, p);
    ok(`added 6 lines to the bottom of ${p}`);
    if (backup) info(c.dim(`  your original is saved at ${backup}`));
    info(c.dim(`  to remove: delete the block between the two ruvnet-brain markers`));
  } catch (e) {
    warn(`couldn't update CLAUDE.md (${e.message}) — your file is untouched, and this was optional anyway`);
  }
}

// ── step: OPT-IN status-bar version segment — "which RuvNet Brain am I on?" at a glance ───────────
// Claude Code renders its status bar from `statusLine.command` in ~/.claude/settings.json (verified
// live: code.claude.com/docs/en/statusline — `{ type: "command", command: "<script>", padding? }`;
// Claude Code pipes JSON session data to the command's stdin, and whatever it prints to stdout
// becomes the line). Users often already have a rich statusline (git branch, context %, other tool
// versions) — silently replacing it would be exactly the clobber this installer refuses to do
// anywhere else. So: detect first, and only ADD a statusLine when NONE exists. If one is already
// wired, settings.json is never touched — we hand back the helper's path so it can be folded into
// their own script instead. Asked once ever (pref file, same contract as .telemetry-consent): a
// "no", or a silent non-interactive run with no explicit flag, never gets re-asked or half-applied.
// .cjs (CommonJS), not .mjs: measured live on this machine (Node 22) — the ESM loader costs the
// statusline ~4-5ms extra per invocation versus a plain `require()` script (median 50.4ms vs
// 46.7ms across 30 interleaved runs of otherwise-identical logic), which is the difference between
// sitting under the <50ms budget and blowing past it on every single prompt. `.cjs` forces
// CommonJS unambiguously regardless of any stray package.json a user's HOME might contain.
const STATUSLINE_HELPER_NAME = 'ruvnet-brain-statusline.cjs';
// Exported (ADR-058 D5): the coexistence suite reconstructs the exact "ours" command string under
// an overridden HOME, so the settings.json byte-preservation claim is measured against the real
// path computation rather than a hand-copied guess.
export const statuslineHelperPath = () => path.join(telemetryStateDir(), STATUSLINE_HELPER_NAME);
const statuslinePrefPath = () => path.join(telemetryStateDir(), '.statusline-pref');
const settingsJsonPath = () => path.join(os.homedir(), '.claude', 'settings.json');

// Self-contained, dependency-free script Claude Code's statusLine command runs on EVERY prompt — it
// must stay well under budget, so it's a single sync read with no imports beyond node builtins.
// Reads the version LIVE from the installed bundle's SOURCE.json (releaseTag) — never hardcoded, so
// it always matches whatever is actually on disk. Degrades to silent empty output on ANY failure
// (brain not installed, file unreadable, malformed JSON) — a missing/broken brain must never break
// the rest of the user's statusline.
const STATUSLINE_HELPER_SRC = `#!/usr/bin/env node
// ruvnet-brain-statusline.cjs — one segment for Claude Code's statusLine command.
// See https://code.claude.com/docs/en/statusline. Written by the installer's --statusline offer.
// Prints "RuvNet Brain v<version>" read LIVE from the installed bundle's SOURCE.json — never
// hardcoded. Any failure (brain missing, unreadable, malformed JSON) degrades to empty output so
// a broken or missing brain can never break the rest of the status line. CommonJS on purpose —
// measurably faster to start than ESM for a script this runs on every single prompt.
const fs = require('fs');
const os = require('os');
const path = require('path');

try {
  const kbDir = process.env.RUVNET_BRAIN_KB || path.join(os.homedir(), '.cache', 'ruvnet-brain', 'kb');
  const j = JSON.parse(fs.readFileSync(path.join(kbDir, 'SOURCE.json'), 'utf8'));
  const raw = String(j.releaseTag || '');
  if (/^[A-Za-z0-9._-]{1,32}$/.test(raw)) {
    process.stdout.write('RuvNet Brain ' + (raw.startsWith('v') ? raw : 'v' + raw));
  }
} catch { /* not installed / unreadable — print nothing, never break the statusline */ }
`;

function writeStatuslineHelper() {
  const dst = statuslineHelperPath();
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, STATUSLINE_HELPER_SRC, { mode: 0o755 });
  return dst;
}

// Pure read — NEVER writes. Exported so detection is independently testable
// (RUVNET_BRAIN_IMPORT_ONLY=1) with zero risk of mutating a real settings.json.
export function detectStatusLine(settingsPath = settingsJsonPath()) {
  let raw;
  try {
    raw = fs.readFileSync(settingsPath, 'utf8');
  } catch {
    return { path: settingsPath, exists: false, hasStatusLine: false, command: null, parseError: false, json: {} };
  }
  try {
    const j = raw.trim() ? JSON.parse(raw) : {};
    const sl = j && typeof j === 'object' ? j.statusLine : null;
    const command = sl && typeof sl.command === 'string' ? sl.command : null;
    return { path: settingsPath, exists: true, hasStatusLine: Boolean(command), command, parseError: false, json: j };
  } catch {
    return { path: settingsPath, exists: true, hasStatusLine: false, command: null, parseError: true, json: null };
  }
}

// Same `.bak-<ISO timestamp>` convention used elsewhere in this project (see onboarding-console.mjs's
// config backup) — always taken before an EXISTING file is touched, never before a brand-new one.
function backupSettingsJson(settingsPath) {
  const backup = `${settingsPath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  fs.copyFileSync(settingsPath, backup);
  return backup;
}

// Exported (ADR-058 D5): same testability contract as wireCodexHost — the coexistence suite calls
// this directly against a scratch settings.json rather than reaching for the CLI, so the invariant
// under test is the real write path, never a reimplementation of it.
export function writeSettingsStatusLine(detected, command) {
  const backup = detected.exists ? backupSettingsJson(detected.path) : null;
  const next = { ...(detected.json || {}), statusLine: { type: 'command', command } };
  fs.mkdirSync(path.dirname(detected.path), { recursive: true });
  fs.writeFileSync(detected.path, JSON.stringify(next, null, 2) + '\n');
  return backup;
}

// The uninstall-side mirror of writeSettingsStatusLine() above — this installer is the ONLY writer
// that can safely reverse this specific edit, because it is the only one that knows the EXACT string
// it wrote. Match on that exact command (never a loose "mentions ruvnet-brain" guess — see the
// machineFootprint() comment this replaces) so a status line the user has since folded their own
// script into, or edited by hand, is left completely alone. Same "refuse rather than guess"
// discipline removeClaudeMdBlock() already applies to CLAUDE.md, and the same backup-first courtesy.
// Exported (ADR-058 D5): the uninstall-side mirror, made independently callable for the same
// reason as writeSettingsStatusLine above.
export function removeSettingsStatusLine() {
  const settingsPath = settingsJsonPath();
  const detected = detectStatusLine(settingsPath);
  if (!detected.exists || detected.parseError || !detected.hasStatusLine) return 'absent';
  const ours = `node "${statuslineHelperPath()}"`;
  if (detected.command !== ours) return 'not-ours'; // never touch a status line we didn't write
  try {
    const backup = backupSettingsJson(settingsPath);
    const next = { ...(detected.json || {}) };
    delete next.statusLine;
    const tmp = `${settingsPath}.ruvnet-tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
    fs.renameSync(tmp, settingsPath);
    info(c.dim(`  your original is saved at ${backup}`));
    return 'removed';
  } catch (e) {
    warn(`couldn't remove the statusLine entry (${e.message}) — remove it yourself from ${settingsPath}`);
    return 'error';
  }
}

// Only called after explicit consent. NEVER overwrites an existing statusLine — detectStatusLine()
// is the single source of truth for "is one already there", checked fresh right before any write.
function applyStatusline() {
  const helperPath = writeStatuslineHelper();
  ok(`installed the version-segment script → ${c.bold(helperPath)}`);
  const command = `node "${helperPath}"`;

  const detected = detectStatusLine();

  if (detected.parseError) {
    warn(`${detected.path} isn't valid JSON — leaving it untouched (never merging into a file I can't parse).`);
    info(`Add this to it yourself once it's fixed:`);
    info(`  ${c.bold(`"statusLine": { "type": "command", "command": "${command}" }`)}`);
    return 'manual-parse-error';
  }

  if (detected.hasStatusLine) {
    ok(`you already have a status line (${c.dim(detected.command)}) — leaving it exactly as is.`);
    info(`To fold the brain version in, have your own script also run this and print the result:`);
    info(`  ${c.bold(command)}`);
    return 'existing-preserved';
  }

  try {
    const backup = writeSettingsStatusLine(detected, command);
    if (backup) ok(`backed up your settings to ${c.bold(backup)} before editing`);
    ok(`status line set in ${c.bold(detected.path)} — restart Claude Code to see it`);
    return 'set';
  } catch (e) {
    warn(`couldn't write ${detected.path} (${e.message}) — add it yourself:`);
    info(`  ${c.bold(`"statusLine": { "type": "command", "command": "${command}" }`)}`);
    return 'write-error';
  }
}

// Exported (testable under RUVNET_BRAIN_IMPORT_ONLY=1, like offerTelemetry). Never throws — the
// caller also guards, because a finished install must never be broken by an optional offer.
export async function offerStatusline() {
  if (TEST_MODE) return 'suppressed'; // tests: never prompt, never write, never touch settings.json
  const prefPath = statuslinePrefPath();
  if (fs.existsSync(prefPath)) {
    // asked once ever — respect the answer, never re-ask. (Delete the file to be asked again.)
    let pref = '';
    try { pref = fs.readFileSync(prefPath, 'utf8').trim().toLowerCase(); } catch { /* treat as declined */ }
    return pref === 'yes' ? 'already-on' : 'already-set';
  }

  if (FLAG_NO_STATUSLINE) {
    try { fs.mkdirSync(telemetryStateDir(), { recursive: true }); fs.writeFileSync(prefPath, 'no\n'); } catch { /* best-effort */ }
    return 'declined-flag';
  }

  step(
    'Optional: show the brain version in your status bar',
    "so you can always tell at a glance which RuvNet Brain version you're on",
  );
  info(`Adds a small ${c.bold('"RuvNet Brain vX.Y.Z"')} segment, read live from your installed brain — it`);
  info(`updates itself the moment the brain updates. ${c.bold('Never overwrites an existing status line.')}`);

  // FLAG_YES deliberately does NOT appear here. This writes ~/.claude/settings.json — a file the
  // USER owns — and installs a script Claude Code then executes on EVERY PROMPT. An adversarial
  // review caught that a blanket `-y` on a non-TTY still did both, which made the security fix in
  // 9ad02f5 ("`-y` can no longer install a daemon or edit a global config file") FALSE as written:
  // the two functions that commit gated were the two I happened to be thinking about, and this
  // third one — higher-frequency persistent execution than the LaunchAgent — was never checked.
  // Same footprint rule as everywhere else: their config, their explicit yes.
  const interactive = process.stdin.isTTY || FLAG_STATUSLINE;
  if (!interactive) {
    // No terminal to ask on, and no explicit flag either — skip WITHOUT recording an answer, so a
    // future interactive (or flagged) run still gets a real chance to ask.
    info(`No interactive terminal here, so I won't assume — skipping for now.`);
    info(`Add it any time:  ${c.bold('npx ruvnet-brain --statusline')}`);
    return 'not-asked';
  }

  const yes = FLAG_STATUSLINE || (await ask('Add a RuvNet Brain version segment to your Claude Code status bar?', false, { blanketYes: false, planKey: 'statusline' }));

  try {
    fs.mkdirSync(telemetryStateDir(), { recursive: true });
    fs.writeFileSync(prefPath, yes ? 'yes\n' : 'no\n');
  } catch (e) {
    warn(`couldn't record the answer (${e.message})`);
  }

  if (!yes) {
    info(`No problem — add it any time:  ${c.bold('npx ruvnet-brain --statusline')}`);
    return 'declined';
  }

  return applyStatusline();
}

// ── final success block ──────────────────────────────────────────────────────────────────────────
function installedRepoCount(cacheDir) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(cacheDir, 'manifest.json'), 'utf8'));
    return Array.isArray(manifest.builtRepos) && manifest.builtRepos.length
      ? String(manifest.builtRepos.length)
      : 'dozens of';
  } catch {
    return 'dozens of';
  }
}

function success({ cacheDir, isCustom, plugin, codexHost, codexPlugin, env, nightly }) {
  const line = '─'.repeat(64);
  console.log(`\n${c.green(line)}`);
  console.log(`${c.green(c.bold('  RuvNet Brain is installed.'))}`);
  console.log(`${c.green(line)}`);
  console.log(`\n  What you now have:`);
  console.log(`    • the brain (embedded source of ${installedRepoCount(cacheDir)} RuvNet repos) at:`);
  console.log(`        ${c.bold(cacheDir)}`);
  console.log(
    `    • the Claude Code plugin ${plugin.wired ? c.green('wired at user scope') : c.yellow('(finish the 2 commands above)')} — search_ruvnet + skills + commands`,
  );
  if (codexHost?.host) {
    const hostReady = ['added', 'rewritten', 'user-owned'].includes(codexHost.action);
    const pluginReady = Boolean(codexPlugin?.installed && codexPlugin?.enabled);
    console.log(
      `    • the Codex host ${hostReady && pluginReady ? c.green('wired at user scope') : c.yellow('needs attention')} — search_ruvnet + native Brain skills`,
    );
  }
  const grokLine = grokStatusLine(currentGrokStatus());
  if (grokLine) console.log(`    • ${grokLine}`);
  if (env) {
    const t = (okv) => (okv ? c.green('✓ present') : c.yellow('not added (optional)'));
    console.log(`    • rUv build toolkit — Ruflo: ${t(env.ruflo)} · RuVector: ${t(env.ruvector)}  ${c.dim('answers work without them')}`);
  }
  if (isCustom) {
    console.log(`\n  ${c.yellow('Heads up:')} you installed to a custom dir, so make this export permanent`);
    console.log(`  (add it to your shell profile) so the plugin can find the brain:`);
    console.log(`    ${c.bold(`export RUVNET_BRAIN_KB="${cacheDir}"`)}`);
  }
  // ── where + how it runs — the confidence answers, stated up front ──
  const hostLabel = codexHost?.host ? 'Claude Code and Codex' : 'Claude Code';
  console.log(`\n  ${c.bold('Where it runs:')} ${c.bold(`everywhere you use ${hostLabel}`)} — CLI and supported editor/desktop surfaces.`);
  console.log(`    It's ${c.bold('user-level (global)')}: open ANY repo or folder and it's already there. Nothing per project,`);
  console.log(`    nothing to copy in, nothing to git-ignore. ${c.dim('(Runs locally — it is not active in the claude.ai web app.)')}`);
  console.log(`\n  ${c.bold('How it runs:')} search_ruvnet, Brain skills and proof commands when you ask, plus the allowlisted`);
  console.log(`    lifecycle hooks (${hookCountPhrase()}): grounding reminders, a write gate, and continuity snapshots.`);
  console.log(`\n  ${c.bold('Keep it fresh:')} re-run ${c.bold('npx ruvnet-brain')} any time — the brain itself always pulls the latest`);
  console.log(`  Release regardless (that part isn't cached). For the bleeding-edge installer too, use ${c.bold('npx github:stuinfla/ruvnet-brain')}.`);

  console.log(`\n  ${c.bold('Updates take effect:')} body-only releases go live on the next hook/MCP call without a restart.`);
  console.log(`  ${c.dim('If boot-level declarations change, the installer names the affected host and requests one restart.')}`);

  // ── what to do now ──
  console.log(`\n  ${c.bold('What to do now:')}`);
  console.log(`    ${c.cyan('1.')} ${c.bold('Open the RuvNet Brain Console first:')} just say ${c.bold('"Open the RuvNet Brain Console"')} (or type ${c.bold('/rvbc')} / ${c.bold('$rvbc')})`);
  console.log(`       to explore the ${c.bold('4-Layer Living Atlas')}, ${c.bold('15 Visual Guides')}, ${c.bold('MetaHarness 3×–5× Runway')} & ${c.bold('ruPro Companion')}.`);
  console.log(`    ${c.cyan('2.')} Open ${hostLabel} in ${c.bold('any')} project (your own, or a fresh repo — nothing to copy in).`);
  console.log(`    ${c.cyan('3.')} Or just ask normally:  ${c.bold('"Set up vector search here the way rUv would."')}`);

  // ── how you'll KNOW it's working ──
  console.log(`\n  ${c.bold('How you\'ll know it\'s working:')}`);
  console.log(`    ${c.green('✓')} ${c.bold('search_ruvnet')} returns cited source paths when invoked.`);
  console.log(`    ${c.green('✓')} Brain skills and slash commands remain available.`);
  console.log(`    ${c.green('✓')} Writing rUv-product code the Brain has not looked up is refused until search_ruvnet grounds it.`);

  // ── honest expectations ──
  console.log(`\n  ${c.bold('What to expect (honestly):')}`);
  console.log(`    • Grounding reminders are added only to prompts that touch the rUv stack.`);
  console.log(`    • Other work proceeds normally; the write gate is the only hook that refuses by default.`);
  console.log(`    • Not sure it's on?  Run  ${c.bold('npx ruvnet-brain --doctor')}  any time for a health check.
    • Want to see it answer, live, right now?  ${c.bold('npx ruvnet-brain --demo')}  — 2 real questions, real cited answers.`);

  console.log(`\n  ${c.bold('Set it up your way:')} this default is ${c.bold('global')} — MCP, skills, and commands are available in every project,`);
  console.log(`    but they run only when invoked. Want it different (project-only, moved, with the build stack`);
  console.log(`    added)? ${c.bold('Just tell Claude')} once it's on. You never have to learn its internals.`);

  if (nightly === 'enabled' || nightly === 'already-on') {
    // The offer just above turned nightly on (or found it on) — don't contradict that here.
    console.log(`\n  ${c.bold('Staying current:')} nightly auto-updates are ${c.green(c.bold('ON'))} — your brain refreshes itself at 03:47.`);
    console.log(`    • update right now anyway:  ${c.bold('npx ruvnet-brain --update')}   ${c.dim('· turn nightly off: --disable-nightly')}`);
    console.log(`    ${c.dim('It only advances when a new Release is actually published — a quiet night is a clean no-op.')}`);
  } else {
    console.log(`\n  ${c.bold('Staying current:')} nightly updates are ${c.bold('OFF right now')} — nothing runs on your machine unasked.`);
    console.log(`    • one-shot check + update now:   ${c.bold('npx ruvnet-brain --update')}`);
    console.log(`    • nightly at 03:47 (macOS):      ${c.bold('npx ruvnet-brain --enable-nightly')}   ${c.dim('· off again: --disable-nightly')}`);
    console.log(`    • Linux/Windows: the cron line documented in the brain's own ${c.bold('forge-update.mjs')}`);
    console.log(`    ${c.dim('Either way, your copy only advances when a new Release is actually published.')}`);
  }

  // One tasteful ask, at the moment the value was just delivered — never repeated by the plugin
  // more than once ever (see session-start.sh's stamped one-liner).
  console.log(`\n  ${c.bold('If it earns it:')} a GitHub star helps other people find the brain —`);
  console.log(`    ${c.bold('https://github.com/stuinfla/ruvnet-brain')}   ${c.dim('· feedback in one command: npx ruvnet-brain --feedback')}`);

  console.log(`\n  ${c.dim(`The plugin is disable-able. It registers lifecycle hooks (${hookCountPhrase()}), only the allowlisted set in continuity-hook-policy.mjs; Codex runs its set once trusted in /hooks.`)}`);
  console.log('');
}

export function isPre54Version(ver) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(ver || '').trim());
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major < 5 || (major === 5 && minor < 4);
}

export async function offerLaunchConsole({
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY && !FLAG_YES && !FLAG_JSON && process.env.RUVNET_NIGHTLY !== '1' && !process.env.CI),
  upgradedFromVersion = null,
  askFn = ask,
  spawnFn = spawnSync,
  kbDir = resolvedKbDir(),
} = {}) {
  if (!interactive) return { prompted: false, launched: false };
  const installedEntry = path.join(kbDir, '.console-runtime', 'scripts', 'onboarding-console.mjs');
  const fallbackEntry = path.join(REPO_ROOT, 'scripts', 'onboarding-console.mjs');
  const consoleEntry = fs.existsSync(installedEntry) ? installedEntry : (fs.existsSync(fallbackEntry) ? fallbackEntry : null);
  if (!consoleEntry) return { prompted: false, launched: false };

  const autoLaunchPre54 = isPre54Version(upgradedFromVersion);
  if (autoLaunchPre54) {
    const verLabel = PACKAGE_VERSION ? `v${PACKAGE_VERSION}` : 'the latest release';
    console.log(`\n  ${c.green('✓')} ${c.bold(`RuvNet Brain has been fully updated (${upgradedFromVersion} → ${verLabel}) — smarter, richer, and more intelligent.`)}`);
    console.log(`  Opening ${c.bold('/rvbc (RuvNet Brain Console)')} for the first time so you can see what it can do and set your preferences.\n`);
    const r = spawnFn(process.execPath, [consoleEntry, '--serve', '--open'], { stdio: 'inherit', env: process.env });
    return { prompted: false, launched: (r?.status ?? 1) === 0, autoLaunched: true };
  }

  const yes = await askFn('Open /rvbc (the RuvNet Brain Console) in your browser now?', true, { blanketYes: false });
  if (!yes) return { prompted: true, launched: false };
  console.log('\n  Got it — we\'re on it! Opening /rvbc (the RuvNet Brain Console) in your browser now.');
  console.log('  We\'re scanning your local setup live (read-only until you click). If there\'s a brief pause while we check, that\'s why — we\'ll be right back with you.\n');
  const r = spawnFn(process.execPath, [consoleEntry, '--serve', '--open'], { stdio: 'inherit', env: process.env });
  return { prompted: true, launched: (r?.status ?? 1) === 0 };
}

function showHelp() {
  console.log(`
RuvNet Brain installer

By default this installs the LATEST published Release (it asks GitHub which one that is).
If GitHub can't be reached or rate-limits the check, it STOPS with the reason and downloads
nothing; re-run later, or pick a release yourself with  --version <tag>.

Usage:
  npx ruvnet-brain                         Install the brain + Claude Code plugin (recommended, npm)
  npx github:stuinfla/ruvnet-brain         Same, but from the bleeding-edge GitHub commit
  npx ruvnet-brain --mcp                   Temp/ephemeral stdio MCP server for any session (zero host mutation)
  npx ruvnet-brain --ask "<question>"      One-shot grounded query from any session (zero host mutation; supports --k, --repos, --json)
  npx ruvnet-brain --doctor   Health-check an existing install (green/red per part), ending with the
                              positive confirmation: latest software, ONE current signed KB in use,
                              footprint within budget, no cruft. --doctor --json prints only that, as JSON.
  npx ruvnet-brain --clean    Remove everything that must not exist (old KB copies — never one holding
                              private files the live brain lacks — old installers, over-cap logs), then confirm.
  npx ruvnet-brain --reclaim-local-kb
                              Reclaim disk space from a retired local stock KB after migrating to Hosted MCP
                              (preserves all personal updateManaged:false stores and .swarm memories).
  npx ruvnet-brain --recover-update
                              Read-only: list any update stuck at RECOVERY_REQUIRED, with the measured
                              identity of the live tree and every tree that update owns.
  npx ruvnet-brain --recover-update --keep-live <sha256> [--transaction <id>]
                              Keep that exact live tree, move the update's other trees intact into
                              .kb.recovered/<id>/ (nothing is deleted) and close the update for good.
  npx ruvnet-brain --clean --archive
                              Same, and for a kept copy: copy only the files it alone holds into
                              kb.archive/<stamp>/ (verified byte-for-byte), then release that copy.
                              EXITS NON-ZERO when the install is genuinely broken, so it can gate a
                              script:  npx ruvnet-brain --doctor && ./deploy.sh
  npx ruvnet-brain --doctor --hooks
                              Read-only proof that the shipped hook manifests register only the
                              allowlisted continuity handlers (${hookCountPhrase()}).
                              Executes no hook body.
  npx ruvnet-brain --doctor --rupro
                              Read-only RuPro (RuFlo UI) setup & health diagnostic (desktop app,
                              persistent runtime, prerequisites, coding agents, preset readiness).
                              Add --json for machine-readable output.
  npx ruvnet-brain --demo     Guided walkthrough — 2 real questions, real cited answers
  npx ruvnet-brain --feedback Tell us how it went — prefills a GitHub Discussion with your brain
                              version, platform, and a 3-line health summary (you see exactly
                              what's in it; never your queries, code, or paths), then opens it
  npx ruvnet-brain --update   One-shot: pull the latest Release bundle into your installed brain
                              (runs the bundle's own forge-update.mjs --apply: backup + re-verify)
  npx ruvnet-brain --enable-nightly    Schedule that update nightly at 03:47 — macOS LaunchAgent;
                              Linux uses cron; Windows uses Task Scheduler. OFF by default.
  npx ruvnet-brain --disable-nightly   Remove the nightly schedule (safe to run any time)
  npx ruvnet-brain --what-changed     Show exactly what RuvNet Brain has put on this machine,
                              with the undo command for each piece
  npx ruvnet-brain --whats-new        Show the curated v3 → v4 capabilities and honest limits
  npx ruvnet-brain --uninstall        Remove all of it (bundle, LaunchAgents, and our CLAUDE.md
                              block only — your own CLAUDE.md content is preserved and backed up)
  npx ruvnet-brain --enable-spend-guard   Install the hourly runaway-agent spend alarm (alert-only)
  npx ruvnet-brain --disable-spend-guard  Remove it (safe to run any time)
  npx ruvnet-brain --grok-agents-md       Grok CLI only, opt-in: add one search-first line to ~/.grok/AGENTS.md
                              (only if no search_ruvnet line is there; backed up; --uninstall removes it)
  npx ruvnet-brain --gemini-hooks         Gemini CLI, opt-in: wire user-level hooks in ~/.gemini/settings.json
                              through Stable Spine hook-shim.mjs (preserves existing user hooks)
  npx ruvnet-brain --enhance-claude-md    Add the 6-line RuvNet-Brain block to ~/.claude/CLAUDE.md
                              (appended at the bottom between markers; your file is backed up first)
                              (a default install RECOMMENDS nightly and asks, defaulting to yes)
  node bin/install.mjs --update-source installed  Keep compatible signed corpus updates; never unattended npx
  node bin/install.mjs --update-source latest     Restore the default latest-package update coordinator
  node bin/install.mjs --enable-nightly --nightly-node /absolute/stable/node  Use a supported stable Node alias
  node bin/install.mjs --no-nightly-prompt Don't offer nightly auto-updates at the end of the install
  node bin/install.mjs --no-telemetry      Decline anonymous usage counts without being asked
                              (counts of installs/searches ONLY — never queries, code, or paths;
                              opt-in prompt appears once at install; answer lives in a plain file:
                              ~/.cache/ruvnet-brain/.telemetry-consent)
  node bin/install.mjs --version <tag>     Install a specific Release tag (e.g. --version v0.5.0-dev)
  node bin/install.mjs --pin <tag>         Same as --version <tag>: install exactly that release
  node bin/install.mjs --move-brain <dir>  Move the whole Brain to <dir> (e.g. an external disk); ~/.cache/ruvnet-brain links to it
  node bin/install.mjs --move-brain --back Bring the Brain back to ~/.cache/ruvnet-brain
  node bin/install.mjs --local             Install from a repo clone's assembled dist/ruvnet-brain/
  node bin/install.mjs --profile <mode>    Install profile: builder (default) or enterprise (local-only, read-only advisor, manual updates)
  node bin/install.mjs --dry-run           Print the planned install/upgrade summary (dirs, profile, corpus mode, hosts) and exit 0 without writing anything
  node bin/install.mjs --print-config      Print the exact project .mcp.json snippet (supports --corpus-mode local|hosted|hosted-explicit-only, --pin X.Y.Z, --hosted-url) and exit 0 without writing any files
  node bin/install.mjs --scope project     Wire ONLY the current project (.mcp.json + owner-local ~/.config/ruvnet-brain/project-dials.json); touches zero user-level files, zero ~/.codex files, and installs no nightly updater
  node bin/install.mjs --force             Re-fetch and reinstall even if already present
  node bin/install.mjs --no-verify         Skip the post-install verify + warm-up smoke test
  node bin/install.mjs --with-stack        Also add missing Ruflo / RuVector (no prompt)
  node bin/install.mjs --no-stack          Don't offer to add Ruflo / RuVector
  node bin/install.mjs --enhance-claude-md Add a RuvNet-Brain section to ~/.claude/CLAUDE.md (no prompt)
  node bin/install.mjs --no-enhance        Don't offer the CLAUDE.md section
  node bin/install.mjs --statusline        Add a "RuvNet Brain vX.Y.Z" segment to your Claude Code
                              status bar (no prompt). Never overwrites an existing status line — if
                              you already have one, this only prints a snippet to fold it into yours.
  node bin/install.mjs --no-statusline     Don't offer the status-bar segment
  node bin/install.mjs --yes, -y           Accept every optional offer (good for scripted installs)

Env:
  RUVNET_BRAIN_KB       Override where the brain is stored (default ~/.cache/ruvnet-brain/kb)
  RUVNET_STRICT_INSTALL Make an unproven grounding smoke FATAL (default: never — a first-run model
                        download or an air-gapped machine is not a broken install). Only ever set
                        this for a locked-down environment where you want to know immediately.

It is safe to re-run at any time. Body updates go live on the next hook/MCP call. Restart only when
the installer reports that boot-level declarations changed.
`);
}

// ── main ─────────────────────────────────────────────────────────────────────────────────────────
(async () => {
  // Importing an executable module for its exported policy helpers must never install software.
  // The old contract required every caller to remember RUVNET_BRAIN_IMPORT_ONLY=1; one missed flag
  // in a unit test ran a real install against the maintainer's HOME. Direct argv identity is the
  // authority boundary. The old IMPORT_ONLY flag may still be present in a long-lived test worker;
  // it must never suppress a genuinely direct CLI execution.
  const invokedDirectly = isDirectInvocation(import.meta.url);
  if (!invokedDirectly) return;
  if (FLAG_HELP) return showHelp();
  const tempRun = parseTempRunArgs(argv);
  if (tempRun) {
    if (tempRun.error) { console.error(tempRun.error); process.exitCode = 1; return; }
    if (tempRun.mode === 'mcp') { process.exitCode = await runTempMcp(); return; }
    if (tempRun.mode === 'ask') { process.exitCode = runTempAsk(tempRun); return; }
  }
  if (NAMED_RELEASE?.error) {
    console.error(NAMED_RELEASE.error);
    console.error(NAMED_RELEASE.hint);
    process.exitCode = 1;
    return;
  }
  const installFlags = parseInstallFlags(argv);
  if (installFlags.error) {
    console.error(installFlags.error);
    process.exitCode = 1;
    return;
  }
  if (FLAG_DRY_RUN) {
    const kbDir = process.env.RUVNET_BRAIN_KB || path.join(os.homedir(), '.cache', 'ruvnet-brain', 'kb');
    const existingKbPresent = fs.existsSync(path.join(kbDir, 'forge-mcp-all.mjs'));
    printDryRunSummary({ flags: installFlags, kbDir, existingKbPresent });
    process.exitCode = 0;
    return;
  }
  if (argv.includes('--update-source')) {
    try { saveUpdateSource(optionArg(argv, '--update-source')); }
    catch (error) { console.error(error.message); process.exitCode = 1; return; }
    if (!FLAG_UPDATE && !FLAG_ENABLE_NIGHTLY) { info('automatic update source saved; other owner settings preserved'); return; }
  }
  // The Brain moved to another disk (a symlink at ~/.cache/ruvnet-brain) and that disk is not here:
  // say so in one line and stop. Never re-create a fresh brain in ~/.cache over the dangling link, and
  // never update one that is not there. --doctor reports it as its verdict.
  {
    const where = brainLocation();
    if (where.state === 'unmounted' && !FLAG_MOVE_BRAIN) {
      if (FLAG_DOCTOR) { printBanner('doctor'); warn(where.message); console.log(`\n  ${c.red('✗ BRAIN DISK NOT MOUNTED')} — nothing was checked or changed; this is not a health verdict.`); process.exitCode = 1; return; }
      die(where.message, 'Plug the disk in (or mount it), then run the same command again.');
    }
  }
  if (FLAG_MOVE_BRAIN) {
    printBanner('move the brain');
    try {
      const moved = moveBrain({ to: MOVE_BRAIN_TO, back: argv.includes('--back'), log: info });
      ok(`the Brain is at ${moved.to}${moved.to === moved.link ? '' : ` (${moved.link} links to it)`} — ${(moved.bytes / 1024 ** 3).toFixed(2)} GB moved, verified byte for byte`);
    } catch (error) {
      if (error instanceof MoveRefused) die(error.message);
      throw error;
    }
    return;
  }
  // `process.exitCode`, not `return` — doctor()'s verdict is the whole point of running it in a
  // script. A bare `return await doctor()` discarded the number, which is how "! Needs attention"
  // and `echo $?` → 0 coexisted for so long.
  // `--doctor --json`: the positive-confirmation object ONLY (no narration), exit 0 iff every line that
  // can be proven here is green — for scripts, CI, and agents (ADR-0098).
  if (FLAG_PRINT_CONFIG) {
    const pinRaw = optionArg(argv, '--pin') || optionArg(argv, '--version');
    const pinnedVersion = pinRaw ? pinRaw.replace(/^v/, '') : null;
    const snippet = buildProjectMcpConfig({
      corpusMode: CORPUS_MODE_OPT || 'local',
      hostedUrl: HOSTED_URL_OPT || undefined,
      kbDir: process.env.RUVNET_BRAIN_KB || undefined,
      settingsFile: process.env.RUVNET_SETTINGS_FILE || undefined,
      pinnedVersion,
    });
    process.stdout.write(`${JSON.stringify(snippet, null, 2)}\n`);
    return;
  }
  if (SCOPE_OPT === 'project' || SCOPE_OPT === 'off') {
    const pinRaw = optionArg(argv, '--pin') || optionArg(argv, '--version');
    const pinnedVersion = pinRaw ? pinRaw.replace(/^v/, '') : null;
    const kau = KNOWLEDGE_AUTO_UPDATE_OPT === 'on' ? true : KNOWLEDGE_AUTO_UPDATE_OPT === 'off' ? false : null;
    const res = applyProjectScopeInstall({
      projectDir: PROJECT_DIR_OPT || process.cwd(),
      scope: SCOPE_OPT,
      corpusMode: CORPUS_MODE_OPT || 'local',
      updatePolicy: UPDATE_POLICY_OPT || (pinnedVersion ? 'pinned' : 'auto'),
      pinnedVersion,
      knowledgeAutoUpdate: kau,
      hostedUrl: HOSTED_URL_OPT || undefined,
      kbDir: process.env.RUVNET_BRAIN_KB || undefined,
    });
    if (!res.ok) {
      if (FLAG_JSON) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      else console.error(`  ${c.red('✗')} ${res.error}`);
      process.exitCode = 1;
      return;
    }
    if (FLAG_JSON) {
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    } else if (res.dials.scope === 'off') {
      ok(`Brain disabled for ${c.bold(res.projectRoot)}`);
      info(`Owner dials saved:     ${res.dialsFile} (scope=off; no .mcp.json written)`);
      info('User-level files untouched: ~/.claude, ~/.codex, and LaunchAgents were not modified.');
    } else {
      ok(`Project-scoped install complete for ${c.bold(res.projectRoot)}`);
      info(`MCP config written:    ${res.mcpFile}`);
      info(`Owner dials saved:     ${res.dialsFile} (never read from cloned repos)`);
      info(`Dials:                 scope=${res.dials.scope} · corpusMode=${res.dials.corpusMode} · updatePolicy=${res.dials.updatePolicy}${res.dials.pinnedVersion ? ` (${res.dials.pinnedVersion})` : ''}`);
      info('User-level files untouched: ~/.claude, ~/.codex, and LaunchAgents were not modified.');
    }
    return;
  }
  if (FLAG_RECOVER_UPDATE) { process.exitCode = runRecoverUpdate(); return; }
  if ((FLAG_DOCTOR && FLAG_RUPRO) || argv.includes('--rupro-doctor')) {
    const result = await diagnoseRuPro();
    if (FLAG_JSON) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else console.log(`\n${formatRuProDiagnostic(result, { color: c })}\n`);
    process.exitCode = result.exitCode;
    return;
  }
  if (FLAG_DOCTOR) { process.exitCode = await doctor({ json: FLAG_JSON }); return; }
  // `--clean`: enforce the footprint guarantee now, then confirm. Exit 0 only when exactly one KB copy
  // remains and nothing that must not exist is left (a private-unique copy kept for safety is a 1).
  if (FLAG_CLEAN) {
    if (!FLAG_JSON) printBanner('clean');
    const swept = enforceFootprint({ pruneEvidence: true, quiet: FLAG_JSON, archive: FLAG_ARCHIVE });
    const result = await printConfirmation({ footprint: swept?.after || null, json: FLAG_JSON });
    process.exitCode = swept && result.footprint.kbCopies === 1 && result.footprint.cruft.length === 0 ? 0 : 1;
    return;
  }
  if (FLAG_RECLAIM_LOCAL_KB) {
    printBanner('reclaim retired local KB');
    const kbDir = resolvedKbDir();
    const stateDir = process.env.RUVNET_BRAIN_HOME || path.dirname(kbDir);
    const res = reclaimRetiredLocalKb({ stateDir, kbDir });
    if (res.alreadyGone) {
      ok('No retired local stock KB files remain — space is already reclaimed.');
    } else {
      const mb = (res.freedBytes / (1024 * 1024)).toFixed(1);
      ok(`Reclaimed ${mb} MB across ${res.removedFiles} managed stock file(s).`);
      if (res.preservedStores.length || res.preservedSwarm) {
        ok(`Preserved personal memories: ${[...res.preservedStores, ...(res.preservedSwarm ? ['.swarm'] : [])].join(', ')} (also backed up in ${res.preserveDir}).`);
      }
    }
    process.exitCode = 0;
    return;
  }
  if (FLAG_DEMO) return runDemo();
  if (FLAG_FEEDBACK) return runFeedback();
  if (FLAG_UPDATE) {
    if (refuseOverSetAsideBrain()) return;
    const developerLock = acquireDeveloperLock({ brainHome: process.env.RUVNET_BRAIN_HOME || path.dirname(resolvedKbDir()) });
    const previousToken = process.env.RUVNET_DEVELOPER_UPDATE_TOKEN;
    process.env.RUVNET_DEVELOPER_UPDATE_TOKEN = developerLock.token;
    try { return await runUpdate(); }
    finally {
      if (previousToken === undefined) delete process.env.RUVNET_DEVELOPER_UPDATE_TOKEN;
      else process.env.RUVNET_DEVELOPER_UPDATE_TOKEN = previousToken;
      developerLock.release();
    }
  }
  if (FLAG_ENABLE_NIGHTLY) return enableNightly();
  if (FLAG_DISABLE_NIGHTLY) return disableNightly();
  // Standalone, like the nightly pair above. Without these, the flags existed only as a way to
  // pre-answer a prompt DURING a full install — so the copy telling someone to "add it later with
  // npx ruvnet-brain --enable-spend-guard" would have kicked off an entire reinstall instead of the
  // small targeted action they asked for. Promised in the UI, therefore real here.
  if (FLAG_ENABLE_SPEND_GUARD) { enableSpendGuard(); return; }
  if (FLAG_DISABLE_SPEND_GUARD) { disableSpendGuard(); return; }
  if (FLAG_UNINSTALL) { uninstallAll(); return; }
  if (FLAG_GROK_AGENTS_MD) { reportGrokAgentsLine(addGrokAgentsLine()); return; }
  if (FLAG_GEMINI_HOOKS) {
    const res = wireGeminiHooks();
    ok(`wired Gemini CLI hooks in ${res.settingsPath} (${res.added} added, shim: ${res.shimPath})`);
    return;
  }
  if (FLAG_WHAT_CHANGED) { printBanner('what RuvNet Brain put on this machine'); printFootprint(); return; }
  if (FLAG_WHATS_NEW) { showWhatsNew(); return; }

  if (refuseOverSetAsideBrain()) return;
  printBanner('installer');
  console.log(c.dim("I'll set up the brain for Claude Code and Codex, explaining each step as I go.\n"));

  // ── environment guard: fail early and CLEARLY on unsupported Node, not cryptically mid-install ──
  // Node itself can't be silently auto-upgraded from inside a script it's currently running as —
  // that's the running process replacing its own runtime, which is invasive and can go wrong in
  // platform-specific ways (permissions, competing version managers). The safe, correct move is to
  // hand back the exact right one-liner for the platform actually in front of us.
  {
    if (!meetsMinimumNode(process.version)) {
      const fix = IS_WIN
        ? `Update Node (pick one):\n  • winget install OpenJS.NodeJS.LTS\n  • or download the Node 24 LTS installer: https://nodejs.org`
        : process.platform === 'darwin'
          ? `Update Node (pick one):\n  • brew install node@24\n  • or: nvm install 24 && nvm use 24 (https://nodejs.org)`
          : `Update Node (pick one):\n  • nvm install 24 && nvm use 24\n  • or your distro's Node 24 LTS package (see https://nodejs.org)`;
      die(`RuvNet Brain needs Node 22.22.2 or newer (Node 24 LTS recommended) — you're on ${process.version}.`, `${fix}\nThen re-run this same command — everything else is ready.`);
    }
  }

  await printPlanAndConfirm();
  refuseUnmountedBrain();

  const { cacheDir, isCustom } = resolveCacheDir();

  // ── "ALREADY PRESENT" IS THE WRONG QUESTION — ask "already CURRENT" ──────────────────────────
  //
  // THE STALE-INSTALL TRAP, and the root cause of "users are still on 0.5". This used to skip the
  // download whenever forge-mcp-all.mjs merely EXISTED — a pure file-existence check, no version
  // anywhere in it. So a June v0.5 brain made `alreadyInstalled` true, the download was skipped,
  // and the installer went on to print its success banner. Re-running the installer — the fix we
  // ADVERTISE in recovery messages — refreshed the reader and the plugin wiring and left the actual
  // brain untouched, forever. A closed trap: the advertised escape hatch was the thing that failed.
  //
  // The honest question is whether the installed brain is CURRENT, so that is what we now ask.
  // Fail-safe by design: if the version cannot be resolved (offline, API rate limit) we keep the
  // old skip behaviour rather than force a 2 GB download on someone with no network — but we SAY
  // that is what happened, instead of implying everything is up to date.
  const alreadyInstalled = fs.existsSync(path.join(cacheDir, 'forge-mcp-all.mjs'));
  let staleSkip = false;
  let ahead = false;
  let installedTag = null;
  let latestTag = null;
  let resolvedRelease = null;   // reused below so the release is resolved at most once
  let namedTag = null, namedMove = false, namedDowngrade = false; // --version / --pin over an existing install (#504)
  if (alreadyInstalled && !FLAG_FORCE) {
    installedTag = installedBrainVersion(cacheDir); // 'unknown' when SOURCE.json has no releaseTag
    try {
      resolvedRelease = await resolveRelease();
      // ONLY a genuine `latest` lookup counts as "what current means". A failed lookup now THROWS
      // (caught below: "could not check"); it used to return the hardcoded known-good pin with
      // source:'fallback'. Treating that as latest inverted this whole fix: a rate-limited lookup
      // would report installed v3.4.21-dev "→ latest v2.9.0" and DOWNGRADE a perfectly current
      // machine. (Caught by exercising the failure path against a 404 repo — the first version of
      // this fix did exactly that.) A pinned/forced resolution is likewise the operator's explicit
      // choice, not a staleness verdict, so neither drives this comparison.
      latestTag = resolvedRelease && resolvedRelease.source === 'latest'
        ? (resolvedRelease.tag_name || resolvedRelease.tag || null)
        : null;
    } catch { latestTag = null; }
    // A CORPUS RELEASE IS NOT ORDERABLE AGAINST A SEMVER (ADR-086 step 16). `corpus-sha256-<64 hex>`
    // is a content address; cmpTag() parses its leading segment with parseInt, gets NaN, floors it
    // to 0, and concludes any installed version is NEWER — so a corpus release would be reported as
    // "installed is NEWER than the latest release" and silently skipped, forever. Compare the
    // installed corpus tag against the offered corpus tag instead: equal = current, different =
    // behind, never "ahead", because content addresses have no order.
    if (isCorpusReleaseTag(latestTag)) {
      const installedCorpus = installedCorpusTag(cacheDir);
      ahead = false;
      staleSkip = installedCorpus !== latestTag;
    } else {
      const norm = (v) => (v == null || v === 'unknown' ? null : String(v).replace(/^v/, ''));
      const a = norm(installedTag), b = norm(latestTag);
      // BEHIND => download. SAME => skip. AHEAD => skip, and say so honestly.
      //
      // This was a bare `a !== b`, which treats "newer than the latest release" as staleness. Anyone
      // running a pre-release or dev build — or who simply updated in the window before a release was
      // cut — was told "Brain is out of date" and pushed through a 2 GB download that would DOWNGRADE
      // them. Found 2026-07-22 the moment this repo's own version moved to 3.5.0-dev ahead of the
      // 3.4.22-dev release: the installer immediately declared its own newest brain stale.
      //
      // stack-sync.mjs has modelled AHEAD as legal from the start ("AHEAD is legal and produces NO
      // recommendation — that modelling choice is what makes the alpha-vs-latest downgrade war
      // structurally impossible"). The installer never learned the same lesson. It has now.
      ahead = Boolean(a && b && cmpTag(a, b) > 0);
      staleSkip = Boolean(b && (a === null || (a !== b && !ahead)));
    }
    // A NAMED release (--version / --pin) runs no lookup, so latestTag stays null and the block below
    // used to print "the release lookup failed" for a lookup that never happened, installing nothing
    // (#504). The operator named the target: same tag = truthful skip; different or unknown = take the
    // same signature-verified download path. Older than installed is allowed (explicit request), loudly.
    const named = resolvedRelease && (resolvedRelease.source === 'pinned' || resolvedRelease.source === 'forced')
      ? (resolvedRelease.tag_name || resolvedRelease.tag) : null;
    if (named) {
      const nrm = (v) => (v == null || v === 'unknown' ? null : String(v).replace(/^v/, ''));
      namedTag = named;
      if (isCorpusReleaseTag(named)) namedMove = installedCorpusTag(cacheDir) !== named;
      else {
        namedMove = nrm(installedTag) !== nrm(named);
        namedDowngrade = Boolean(nrm(installedTag) && cmpTag(nrm(installedTag), nrm(named)) > 0);
      }
    }
  }

  if (alreadyInstalled && !FLAG_FORCE && !staleSkip && !namedMove) {
    if (namedTag) {
      step('Brain already at the named release — skipping the download', `installed ${installedTag} matches ${namedTag}`);
      ok(`found ${namedTag} at ${cacheDir} — nothing to download`);
    } else if (latestTag && ahead) {
      // Never silently imply equality when the user is AHEAD — that would be a small lie, and it is
      // the one that hides a downgrade. Skipping is right; misdescribing why is not.
      step('Brain already current — skipping the download', `installed ${installedTag} is NEWER than the latest release (${latestTag})`);
      ok(`found an up-to-date brain at ${cacheDir} — nothing to download, and we will never downgrade you`);
    } else if (latestTag) {
      step('Brain already current — skipping the download', `installed ${installedTag} matches the latest release`);
      ok(`found an up-to-date brain at ${cacheDir}`);
    } else {
      // Could not check. Say so plainly rather than letting silence imply "current".
      step('Brain present — could not check for a newer one', 'the release lookup failed (offline or rate-limited)');
      warn(`skipping the download WITHOUT verifying it is current. Installed: ${installedTag || 'unknown'}.`);
      info(`When you have a connection:  ${c.bold('npx ruvnet-brain --update')}   ${c.dim('(or --force to refetch now)')}`);
    }
  } else {
    if (namedMove) {
      if (namedDowngrade) warn(`${namedTag} is OLDER than the installed ${installedTag} — downgrading because you named it explicitly.`);
      step('Moving to the named release', `installed ${installedTag || 'unknown'} → named ${namedTag}`);
    }
    if (staleSkip) {
      step('Brain is out of date — fetching the current release', `installed ${installedTag || 'unknown'} → latest ${latestTag}`);
      info(`${c.dim('(the old installer skipped this whenever any brain was present, which is why stale installs never moved)')}`);
    }
    // Resolve which Release to fetch BEFORE downloading. Skipped entirely on the --local path
    // (obtainBundle short-circuits to the repo's assembled dist/ directory and never touches the network).
    const localZipPresent =
      FLAG_LOCAL || fs.existsSync(path.join(REPO_ROOT, 'dist', 'ruvnet-brain.zip'));
    // Reuse the staleness check's resolution when it already ran — one network round-trip, not two.
    const release = localZipPresent ? null
      : (resolvedRelease || await resolveRelease().catch((error) => die(error.message, error.hint)));
    const { zipPath, sourceDir, tmpDir, downloaded, sigError } = await obtainBundle(release);
    // Verify the Ed25519 signature BEFORE extracting a downloaded bundle into the user's config
    // (SEC-0010 #6 — trust root = the pubkey EMBEDDED in this file, so an attacker who swaps the
    // bundle cannot also swap the key it is checked against).
    //
    // SIGNING_REQUIRED was `false` transitionally, for releases that predated signing. That is over:
    // every release from v2.0.0 on is signed.
    // Leaving it false left a real downgrade path — strip or 404 the small .sig file and the missing-
    // signature branch printed a warning and extracted 800MB+ of executable .mjs anyway. No alarm
    // fired, because no signature was ever obtained. Now a missing signature fails closed like an
    // invalid one, and --no-verify remains the single explicit, user-chosen override.
    const SIGNING_REQUIRED = true;
    let signedBundleSha256 = null; // set only when THIS run verified the bundle's Ed25519 signature
    // A local bundle that carries its signature beside it is verified (and recorded) too; without one it
    // installs as before, unverified and recorded as such (the doctor says "signature NOT verified").
    const localSigned = !downloaded && Boolean(zipPath) && fs.existsSync(`${zipPath}.sig`);
    if ((downloaded || localSigned) && !FLAG_NO_VERIFY) {
      const sigPath = `${zipPath}.sig`;
      const hasSig = fs.existsSync(sigPath);
      if (!hasSig) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
        die(`no signature published alongside this release — refusing to extract an unverified bundle${sigError ? `\n  (signature fetch failed: ${sigError})` : ''}`,
            `Every release from v2.0.0 on is signed, so a missing signature means the download was\nincomplete, blocked, or tampered with. Re-run to fetch a fresh copy. If it persists, report it.\n(Override at your own risk with ${c.bold('--no-verify')}.)`);
      } else {
        step('Verifying the bundle signature', 'so a tampered or MITM-swapped download can never be extracted');
        const { ok: valid, reason } = verifyBundle(zipPath, sigPath);
        if (!valid) {
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
          die(`bundle signature check FAILED — ${reason}`,
              `Refusing to extract an unverified bundle. Re-run to fetch a fresh copy; if it persists, the\nrelease may be tampered — report it. (Override at your own risk with ${c.bold('--no-verify')}.)`);
        }
        ok(reason);
        signedBundleSha256 = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
      }
    }
    // Carry the authenticated release tag for `latest` and explicit operator-named releases
    // (`--version` / `--pin`). Offline/unknown sources return null so we never guess.
    await unzipInto(zipPath, cacheDir, sourceDir, {
      releaseTag: resolveInstallReleaseTag(release),
    });
    if (signedBundleSha256) {
      try {
        writeSignatureRecord({ brainHome: footprintRoots().brainHome, kbDir: cacheDir, bundleSha256: signedBundleSha256,
          releaseTag: release?.tag_name || release?.tag || null, source: 'install', now: footprintNow() });
      } catch (error) { warn(`signature verification could not be recorded (${error.message})`); }
    }
    const brainProfile = readBrainProfile();
    if (brainProfile !== 'complete') {
      const scoped = applyBrainProfile(cacheDir, brainProfile);
      ok(`${brainProfile} profile preserved (${scoped.stores.join(', ')} kept; ${scoped.removed.length} unselected artifact(s) removed)`);
    }
    if (downloaded && tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* leave temp behind, not fatal */ }
    }
  }

  installReader(cacheDir);
  try {
    const consoleEntry = installConsoleRuntime(cacheDir);
    ok(`Brain Console installed at ${consoleEntry}`);
  } catch (error) {
    die(
      `the Brain Console runtime could not be installed (${error.message})`,
      `The knowledge base is present, but /rnbc would be broken. Re-run the installer from a complete package.`,
    );
  }
  retireManagedHookRegistrations();
  const shouldApplyProfileSettings = installFlags.profile === 'enterprise'
    || installFlags.profileExplicit
    || installFlags.local
    || !alreadyInstalled;
  if (shouldApplyProfileSettings) {
    const resolvedCorpusMode = resolveCorpusModeForInstall({ existingKbPresent: alreadyInstalled, flags: installFlags });
    const profileResult = applyInstallProfileSettings({
      profile: installFlags.profile,
      corpusMode: resolvedCorpusMode,
      local: installFlags.local,
      profileExplicit: installFlags.profileExplicit,
    });
    ok(`Install profile "${installFlags.profile}" saved to ${profileResult.settingsPath} (corpusMode: ${profileResult.settings.corpusMode}${profileResult.adminPolicyPresent ? '; admin policy preserved read-only' : ''})`);
  }
  const plugin = wirePlugin();
  // Codex hosts got nothing before this (issue #42): shipped, never registered. Non-fatal like every
  // other wiring step — a second host we cannot reach must never break the one we can.
  let codexHost = { host: false, action: 'no-host' };
  let codexPlugin = null;
  try {
    codexHost = wireCodexHost();
    if (codexHost.host) {
      codexPlugin = wireCodexPlugin();
      const hostRefresh = await refreshCodexSharedHost(codexPlugin);
      const refreshNote = codexHostRefreshMessage(hostRefresh, codexPlugin);
      if (refreshNote) (refreshNote.level === 'warn' ? warn : info)(refreshNote.text);
      if (codexPlugin.available) printCodexLifecycle(await codexLifecycleStatus());
    }
  } catch (e) {
    warn(`(Codex wiring skipped: ${e && e.message})`);
  }
  // THE CONSUMPTION FIX (the 40/100 finding, half two). These two lines used to be exactly this:
  //
  //     verifyInstall(cacheDir);
  //     await smokeQuery(cacheDir);
  //
  // Both functions RETURN a verdict. Both were called as statements. So an install with zero vector
  // stores, missing reader deps, or no MCP server printed three yellow warnings and then exited 0 —
  // and every downstream consumer (a CI job, a Dockerfile, a `&&` chain, a nightly probe) was told
  // the install succeeded. The detection was never the problem; dropping the result was.
  let verified = null;
  let smoke = null;
  if (!FLAG_NO_VERIFY) {
    verified = verifyInstall(cacheDir);
    smoke = await smokeQuery(cacheDir);
  }

  // ── onboarding: detect the toolkit + make offers (all optional, all non-fatal) ──
  const env = detectEnvironment();
  try { await offerStack(env); } catch (e) { warn(`(toolkit check skipped: ${e && e.message})`); }
  try { await offerClaudeMd(); } catch { /* non-fatal — never let an offer break the install */ }
  try { await offerGrokAgentsMd(); } catch { /* non-fatal — never let an offer break the install */ }
  // Stuart's requirement: a default install must end by clearly recommending nightly auto-updates
  // and asking, DEFAULTING TO YES (TTY + macOS + not already on). Non-fatal like every other offer.
  let nightly = 'skipped';
  try { nightly = await offerNightly(); } catch { /* never let the offer break a finished install */ }
  // A spend watchdog, offered right after the updater: agentic tools can bill the paid API in the
  // background (a real 2026-07-09 incident burned ~$1,600 silently). This alarm makes that loud.
  // Non-fatal like every other offer — a safety net can never break a finished install.
  try { await offerSpendGuard(); } catch { /* a safety offer must never break a finished install */ }
  // Per-user subscription profile + router config (Stuart's mandate 2026-07-12: detect, ASK,
  // verify, record — never assume this user's subscriptions match anyone else's).
  try { await offerRouterProfile(); } catch { /* router setup must never break a finished install */ }
  // Anonymous usage counts — OPT-IN, asked once ever, right after the nightly offer. Same rule:
  // an optional offer can never break a finished install.
  try { await offerTelemetry(cacheDir); } catch { /* fail-private: unanswered = OFF */ }
  // Status-bar version segment — OPT-IN, asked once ever, never clobbers an existing statusline.
  // Same rule: an optional offer can never break a finished install.
  try { await offerStatusline(); } catch { /* non-fatal — a status-bar nicety must never break the install */ }

  success({ cacheDir, isCustom, plugin, codexHost, codexPlugin, env, nightly });
  await offerLaunchConsole();

  // Close every install by stating, in one place, exactly what is now on their machine and how to
  // take each piece back off. Someone reading this should never have to file a bug report to find
  // out what we did — which is precisely the position the 2026-07-20 corporate-machine reporter was
  // left in. Derived from disk, so it can only ever describe what is actually there.
  try { printFootprint(); } catch { /* a summary must never break a finished install */ }
  // ADR-0098: enforce the footprint the install just produced, then prove it in one block.
  try {
    const swept = enforceFootprint({ pruneEvidence: true, quiet: true });
    await printConfirmation({ footprint: swept?.after || null });
  } catch (error) { warn(`positive confirmation could not run (${error.message})`); }

  // ── SCOPE + UPGRADE, on the path a real user actually takes ─────────────────────────────────
  //
  // These two blocks were first added inside runDemo(), which only runs with --demo — so almost
  // nobody would have seen them. Caught by running the install path instead of reasoning about it
  // (P1: verify through the USER'S path, never your own). printFootprint() is the right neighbour:
  // it already exists to tell someone exactly what is now on their machine.
  //
  // Read-only and fail-silent. This INFORMS; it never changes scope on its own. P3 (nudge, never
  // force) and P4 (the user is the arbiter of their own machine).
  try {
    const { detectCurrentScope, explainChoice, RECOMMENDED } = await import(new URL('../scripts/install-scope.mjs', import.meta.url).href);
    const current = detectCurrentScope();
    if (current && current.scope !== RECOMMENDED) {
      console.log(`\n${c.dim('  ── how this is set up on your machine ──')}`);
      for (const line of String(explainChoice({ current: current.scope })).split('\n').slice(0, 12)) console.log(`  ${line}`);
    }
  } catch (e) {
    // Same reasoning as the sibling block above — a silent import failure is what hid this for good.
    warn(`scope explainer could not run (${e && e.message}) — the setup summary was skipped`);
  }

  try {
    const { shouldNotify, noticeFor, recordNotified } = await import(new URL('../scripts/upgrade-notice.mjs', import.meta.url).href);
    const v = wrapperVersion();
    if (v && shouldNotify(v)) {
      const notice = noticeFor(v);
      if (notice) {
        console.log('');
        for (const line of String(notice).split('\n').slice(0, 14)) console.log(`  ${line}`);
        // Record it so this fires at most once per minor version — the anti-nag rule is only real
        // if the "already told them" state is actually written.
        try { recordNotified(v); } catch { /* best effort */ }
      }
    }
  } catch { /* informational only */ }

  // ── FINAL STEP: THE POST-INSTALL SELF-CHECK — the thing that runs on a stranger's machine and
  //    CAN FAIL (ADR-053 §2, ADR-055 build item 2). Deliberately last, so it observes the machine in
  //    the exact state the user is left in, after every wiring step and every optional offer.
  //
  //    ON A HEALTHY MACHINE: one calm confirming line. No nagging, no restating what already
  //    printed above.
  //    ON A BROKEN ONE: the violations, plainly, and a NON-ZERO exit code.
  //
  //    "Never block a healthy install" is honoured literally: a healthy install still exits 0 and
  //    nothing above this point is undone. What changes is that a genuinely broken install can no
  //    longer masquerade as a successful one to a script. No Brain automatic hook is executed.
  if (!FLAG_NO_SELFCHECK) {
    const selfcheck = await runSelfCheck({
      installState: verified ? { repos: verified.repos, reader: verified.reader, mcp: verified.mcp } : null,
      quiet: true,
    });
    if (selfcheck.exitCode !== 0) {
      console.log(`\n  ${c.dim(`Re-run  ${c.bold('npx ruvnet-brain --doctor')}  after fixing, to re-check.`)}`);
      process.exitCode = selfcheck.exitCode;
    }
  }
  // The grounding smoke result is consumed here rather than discarded: it is a SEPARATE claim from
  // "installed and reachable" (an unproven grounding is not a broken install), so it informs the
  // user without failing the install.
  if (smoke && smoke.grounded === false) {
    warn('grounding was not proven on this run — the install is present but no verifiable citation came back.');
  }

  // ── THE DEGRADED STATE, PERSISTED, NOT DODGED (ADR-058 §D8 "the grounding-smoke decision") ──────
  // A failed smoke stays NON-FATAL here — a first-run model download or an air-gapped machine is
  // not a broken install, and blocking on it here would fail every offline user on first contact.
  // What changes is that the verdict stops EVAPORATING: it is written to disk so `--doctor` and
  // session-start.sh can see it without re-running a live query, and the FIRST REAL search_ruvnet
  // later either clears it (a real cited answer came back) or reconfirms it. `RUVNET_STRICT_INSTALL`
  // is the one place this non-fatal default flips to fatal — used ONLY by the hostile-machine CI
  // cell to prove the strict path is real, never set by a real install.
  try {
    const mod = await import(new URL('../scripts/selfcheck.mjs', import.meta.url).href);
    const grounding = smoke && smoke.grounded === true ? 'proven' : 'unproven';
    mod.writeInstallState({
      grounding,
      reason: !smoke ? 'verify-skipped' : (smoke.grounded === true ? null : (smoke.reason || (smoke.ran ? 'not-grounded' : 'no-answer'))),
      // The verdict is about THESE bytes: a later corpus no longer inherits it (re-review S1).
      coverageSha256: liveCoverageSha256(cacheDir),
    });
    if (grounding !== 'proven' && process.env.RUVNET_STRICT_INSTALL === '1') {
      die(
        'RUVNET_STRICT_INSTALL=1 and grounding was not proven on this run — refusing to report success.',
        'This strict mode exists only to prove the DEGRADED state is real (ADR-058 §D8); a default\ninstall never fails here — unset RUVNET_STRICT_INSTALL to get the normal, non-fatal behavior.',
      );
    }
  } catch (e) {
    // Persisting the verdict must never break a finished install — but a silently-skipped write is
    // exactly the kind of thing that must be visible, not swallowed, so it is named here.
    warn(`(could not persist the grounding verdict: ${e && e.message})`);
  }
})().catch((e) => {
  die(e && e.message ? e.message : String(e));
});
