#!/usr/bin/env node
/**
 * Daily & on-demand multi-surface corpus freshness monitor (`com.ruvnet.corpus-freshness-daily`).
 * Checks ALL three live corpus surfaces so staleness can NEVER go unnoticed again:
 *   1. Local KB (`~/.cache/ruvnet-brain/kb/SOURCE.json` — median of managed public stores, ignoring local overlays)
 *   2. Hosted Hetzner MCP (`https://ruvnet-brain.isovision.ai/freshness` — HTTP 200 + age <= maxHours)
 *   3. GitHub `releases/latest` (verifies ruvnet-brain.zip, .sig, corpus-manifest.json, .sig exist + age <= maxHours)
 *
 * Writes `~/.cache/ruvnet-brain/corpus-freshness-status.json` (read by SessionStart on Antigravity,
 * Claude Code, and Codex) and, when `--notify` is passed and ANY surface is stale or broken:
 *   - Sends a macOS desktop notification (`osascript`)
 *   - Sends a high-priority ntfy alert (when `~/.cache/ruvnet-brain/ntfy-topic` or RUVNET_NTFY_URL is configured)
 *
 * Usage:
 *   node scripts/corpus-freshness-check.mjs [--max-hours 36] [--notify] [--json]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isDirectInvocation } from '../plugin/scripts/entrypoint.mjs';
import { publicCorpusBuiltMs } from '../plugin/scripts/session-start-health.mjs';

const HOME = os.homedir();
const DEFAULT_MAX_HOURS = 36;
const DEFAULT_HOSTED_URL = process.env.RUVNET_HOSTED_FRESHNESS_URL || 'https://ruvnet-brain.isovision.ai/freshness';
const DEFAULT_GH_LATEST_URL = process.env.RUVNET_GH_LATEST_URL || 'https://api.github.com/repos/stuinfla/ruvnet-brain/releases/latest';
const DEFAULT_GH_ISSUES_URL = process.env.RUVNET_GH_ISSUES_URL || 'https://api.github.com/repos/stuinfla/ruvnet-brain/issues?state=open&per_page=30';

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}

export function checkLocalCorpus({ kbDir, nowMs = Date.now(), maxHours = DEFAULT_MAX_HOURS } = {}) {
  const sourcePath = path.join(kbDir, 'SOURCE.json');
  if (!fs.existsSync(sourcePath)) {
    return { ok: false, surface: 'local-kb', ageHours: null, builtAt: null, problem: `Local SOURCE.json missing at ${sourcePath}` };
  }
  let source;
  try {
    source = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
  } catch (err) {
    return { ok: false, surface: 'local-kb', ageHours: null, builtAt: null, problem: `Local SOURCE.json corrupt: ${err.message}` };
  }
  const builtMs = publicCorpusBuiltMs(source);
  if (!Number.isFinite(builtMs)) {
    return { ok: false, surface: 'local-kb', ageHours: null, builtAt: null, problem: 'Local public corpus build timestamp unreadable' };
  }
  const ageHours = Number(((nowMs - builtMs) / 3_600_000).toFixed(1));
  const builtAt = new Date(builtMs).toISOString();
  const stale = ageHours > maxHours;
  return {
    ok: !stale,
    surface: 'local-kb',
    releaseTag: source.releaseTag || null,
    builtAt,
    ageHours,
    problem: stale ? `Local public KB is ${ageHours}h old (built ${builtAt.slice(0, 10)}, limit ${maxHours}h)` : null,
  };
}

export async function checkHostedFreshness({
  url = DEFAULT_HOSTED_URL,
  nowMs = Date.now(),
  maxHours = DEFAULT_MAX_HOURS,
  fetchImpl = globalThis.fetch,
} = {}) {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      return { ok: false, surface: 'hosted-hetzner', ageHours: null, builtAt: null, problem: `Hosted /freshness HTTP ${res.status}` };
    }
    const body = await res.json();
    const builtMs = Date.parse(body?.builtAt || '');
    if (!Number.isFinite(builtMs)) {
      return { ok: false, surface: 'hosted-hetzner', ageHours: null, builtAt: null, problem: 'Hosted /freshness missing valid builtAt' };
    }
    const ageHours = Number(((nowMs - builtMs) / 3_600_000).toFixed(1));
    const stale = ageHours > maxHours;
    return {
      ok: !stale,
      surface: 'hosted-hetzner',
      tag: body.tag || body.gen || null,
      builtAt: body.builtAt,
      ageHours,
      problem: stale ? `Hetzner hosted MCP (${body.tag || 'unknown'}) is ${ageHours}h old (built ${String(body.builtAt).slice(0, 10)}, limit ${maxHours}h)` : null,
    };
  } catch (err) {
    return { ok: false, surface: 'hosted-hetzner', ageHours: null, builtAt: null, problem: `Hosted /freshness unreachable: ${err.message}` };
  }
}

export async function checkGithubLatest({
  url = DEFAULT_GH_LATEST_URL,
  nowMs = Date.now(),
  maxHours = DEFAULT_MAX_HOURS,
  fetchImpl = globalThis.fetch,
} = {}) {
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': 'ruvnet-brain-freshness-check', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { ok: false, surface: 'github-latest', ageHours: null, builtAt: null, problem: `GitHub releases/latest HTTP ${res.status}` };
    }
    const release = await res.json();
    const tag = release?.tag_name || null;
    const assets = new Map((release?.assets || []).map((a) => [a.name, a]));
    const required = ['ruvnet-brain.zip', 'ruvnet-brain.zip.sig', 'corpus-manifest.json', 'corpus-manifest.json.sig'];
    const missing = required.filter((name) => !assets.has(name) || !(assets.get(name)?.size > 0));
    const publishedMs = Date.parse(release?.published_at || release?.created_at || '');
    const ageHours = Number.isFinite(publishedMs) ? Number(((nowMs - publishedMs) / 3_600_000).toFixed(1)) : null;
    const issues = [];
    if (missing.length > 0) issues.push(`GitHub latest (${tag}) missing asset(s): ${missing.join(', ')}`);
    if (ageHours !== null && ageHours > maxHours) issues.push(`GitHub latest (${tag}) is ${ageHours}h old (limit ${maxHours}h)`);
    return {
      ok: issues.length === 0,
      surface: 'github-latest',
      tag,
      publishedAt: release?.published_at || null,
      ageHours,
      missingAssets: missing,
      problem: issues.length ? issues.join('; ') : null,
    };
  } catch (err) {
    return { ok: false, surface: 'github-latest', ageHours: null, builtAt: null, problem: `GitHub releases/latest unreachable: ${err.message}` };
  }
}

function resolveNtfyUrl(brainHome, env = process.env) {
  if (env.RUVNET_NTFY_URL) return env.RUVNET_NTFY_URL;
  const topicFile = path.join(brainHome, 'ntfy-topic');
  try {
    const raw = fs.readFileSync(topicFile, 'utf8').trim();
    if (!raw) return null;
    return /^https?:\/\//i.test(raw) ? raw : `https://ntfy.sh/${raw}`;
  } catch {
    return null;
  }
}

async function notifyOwner({ brainHome, corpusProblems = [], issueProblems = [], fetchImpl = globalThis.fetch }) {
  const ntfyUrl = resolveNtfyUrl(brainHome);
  if (corpusProblems.length > 0) {
    const summary = corpusProblems.join(' | ');
    if (process.platform === 'darwin') {
      const safeMsg = summary.replace(/["\\]/g, "'").slice(0, 220);
      spawnSync('osascript', [
        '-e', `display notification "${safeMsg}" with title "RuvNet Brain — Corpus Stale Alert" sound name "Basso"`,
      ], { stdio: 'ignore', timeout: 5000 });
    }
    if (ntfyUrl) {
      try {
        await fetchImpl(ntfyUrl, {
          method: 'POST',
          headers: {
            Title: 'RuvNet Brain Daily Corpus Freshness Alert',
            Priority: 'high',
            Tags: 'rotating_light,hourglass',
            'Content-Type': 'text/plain; charset=utf-8',
          },
          body: `Stale or incomplete corpus detected:\n- ${corpusProblems.join('\n- ')}\n\nRun: node scripts/corpus-freshness-check.mjs`,
          signal: AbortSignal.timeout(8000),
        });
      } catch { /* best-effort ntfy */ }
    }
  }
  if (issueProblems.length > 0) {
    const summary = issueProblems.join(' | ');
    if (process.platform === 'darwin') {
      const safeMsg = summary.replace(/["\\]/g, "'").slice(0, 220);
      spawnSync('osascript', [
        '-e', `display notification "${safeMsg}" with title "RuvNet Brain — Open Issues Reminder" sound name "Glass"`,
      ], { stdio: 'ignore', timeout: 5000 });
    }
    if (ntfyUrl) {
      try {
        await fetchImpl(ntfyUrl, {
          method: 'POST',
          headers: {
            Title: 'RuvNet Brain Open GitHub Issues Reminder',
            Priority: 'default',
            Tags: 'clipboard',
            'Content-Type': 'text/plain; charset=utf-8',
          },
          body: `${summary}\n\nWork open issues to zero: gh issue list --repo stuinfla/ruvnet-brain`,
          signal: AbortSignal.timeout(8000),
        });
      } catch { /* best-effort ntfy */ }
    }
  }
}

export async function checkOpenGithubIssues({
  url = DEFAULT_GH_ISSUES_URL,
  fetchImpl = globalThis.fetch,
} = {}) {
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': 'ruvnet-brain-freshness-check', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { ok: false, surface: 'github-open-issues', count: null, problem: `GitHub open issues check HTTP ${res.status}` };
    }
    const items = await res.json();
    const openIssues = (Array.isArray(items) ? items : []).filter((item) => item && !item.pull_request);
    return {
      ok: openIssues.length === 0,
      surface: 'github-open-issues',
      count: openIssues.length,
      numbers: openIssues.map((i) => i.number),
      problem: openIssues.length > 0
        ? `${openIssues.length} open GitHub issue(s) need triage/fix: ${openIssues.slice(0, 8).map((i) => `#${i.number}`).join(', ')}`
        : null,
    };
  } catch (err) {
    return { ok: false, surface: 'github-open-issues', count: null, problem: `GitHub open issues unreachable: ${err.message}` };
  }
}

export async function runFreshnessCheck({
  brainHome = process.env.RUVNET_BRAIN_HOME || path.join(HOME, '.cache', 'ruvnet-brain'),
  kbDir = process.env.RUVNET_BRAIN_KB || path.join(HOME, '.cache', 'ruvnet-brain', 'kb'),
  maxHours = DEFAULT_MAX_HOURS,
  notify = false,
  nowMs = Date.now(),
  fetchImpl = globalThis.fetch,
} = {}) {
  const [local, hosted, github, issues] = await Promise.all([
    Promise.resolve(checkLocalCorpus({ kbDir, nowMs, maxHours })),
    checkHostedFreshness({ nowMs, maxHours, fetchImpl }),
    checkGithubLatest({ nowMs, maxHours, fetchImpl }),
    checkOpenGithubIssues({ fetchImpl }),
  ]);
  const surfaces = { local, hosted, github, issues };
  const corpusProblems = [local, hosted, github].map((s) => s.problem).filter(Boolean);
  const issueProblems = issues.problem ? [issues.problem] : [];
  const report = {
    schemaVersion: 2,
    ok: corpusProblems.length === 0,
    corpusOk: corpusProblems.length === 0,
    issuesOk: issueProblems.length === 0,
    checkedAt: new Date(nowMs).toISOString(),
    maxHours,
    problems: corpusProblems,
    corpusProblems,
    issueProblems,
    surfaces,
  };
  writeJsonAtomic(path.join(brainHome, 'corpus-freshness-status.json'), report);
  if (notify && (corpusProblems.length > 0 || issueProblems.length > 0)) {
    await notifyOwner({ brainHome, corpusProblems, issueProblems, fetchImpl });
  }
  return report;
}

if (isDirectInvocation(import.meta.url)) {
  const argv = process.argv.slice(2);
  const maxIdx = argv.indexOf('--max-hours');
  const maxHours = maxIdx >= 0 && Number.isFinite(Number(argv[maxIdx + 1])) ? Number(argv[maxIdx + 1]) : DEFAULT_MAX_HOURS;
  const notify = argv.includes('--notify');
  const asJson = argv.includes('--json');
  const report = await runFreshnessCheck({ maxHours, notify });
  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const icon = report.ok ? '✅ FRESH' : '🔴 STALE / BROKEN';
    console.log(`[corpus-freshness] ${icon} (threshold ${report.maxHours}h, checked ${report.checkedAt})`);
    for (const s of Object.values(report.surfaces)) {
      console.log(`  ${s.ok ? '✓' : '✗'} ${s.surface}: ${s.ok ? `${s.ageHours}h old (${s.tag || s.releaseTag || 'ok'})` : s.problem}`);
    }
  }
  process.exit(report.ok ? 0 : 1);
}
