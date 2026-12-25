import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  decideGithubHeal,
  ensureLaunchAgentLoaded,
  semverDesc,
  fingerprintFailureLog,
  appendRsiLedger,
  readRsiLedger,
  dispatchVerificationRecovery,
} from '../../scripts/corpus-nightly-healer.mjs';
import { resolveHostCli, hostCliOnPath } from '../../scripts/host-cli.mjs';

// The recovery rail accepts a release only once all 14 pre-verification receipts are published.
const receipts = (n) => Array.from({ length: n }, (_, i) => ({ name: `release-transaction-${String(i).padStart(4, '0')}.json`, size: 10 }));

describe('corpus-nightly-healer', () => {
  it('semverDesc sorts vX.Y.Z tags descending', () => {
    expect(['v1.0.6', 'v1.0.9', 'v1.0.7'].sort(semverDesc)).toEqual(['v1.0.9', 'v1.0.7', 'v1.0.6']);
  });

  it('dispatches recover-public-verification when newest code release lacks aggregate', () => {
    const d = decideGithubHeal({
      releases: [
        { tag_name: 'v1.0.7', draft: false, prerelease: false, target_commitish: 'a'.repeat(40), assets: [{ name: 'ruvnet-brain.zip', size: 100 }, ...receipts(14)] },
        { tag_name: 'v1.0.6', draft: false, prerelease: false, assets: [{ name: 'public-verification-aggregate.json', size: 100 }] },
      ],
      activeRuns: [],
      latestAgeHours: 90,
      priorState: {},
      nowMs: 1_800_000_000_000,
    });
    expect(d.action).toBe('dispatch-recover-verification');
    expect(d.tag).toBe('v1.0.7');
    expect(d.sha).toBe('a'.repeat(40));
  });

  it('escalates, never dispatches recovery, when the release itself never finished publishing (v5.5.10, run 51121651684)', () => {
    for (const n of [0, 9, 15]) {
      const d = decideGithubHeal({
        releases: [{ tag_name: 'v1.0.7', draft: false, prerelease: false, assets: receipts(n) }],
        latestAgeHours: 212,
      });
      expect(d.action).toBe('escalate');
      expect(d.reason).toContain(`${n} of 14`);
      expect(d.reason).toContain('protected-release');
    }
  });

  it('sends recovery as the repository_dispatch the workflow declares, with exactly the payload it reads', () => {
    const calls = [];
    const runCmd = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return args[1].includes('/actions/artifacts')
        ? { status: 0, stderr: '', stdout: JSON.stringify({ artifacts: [
          { id: 1, expired: true, created_at: '2026-01-03T00:00:00Z', workflow_run: { id: 10 } },
          { id: 2, expired: false, created_at: '2026-01-01T00:00:00Z', workflow_run: { id: 20 } },
          { id: 3, expired: false, created_at: '2026-01-02T00:00:00Z', workflow_run: { id: 30 } },
        ] }) }
        : { status: 0, stdout: '', stderr: '' };
    };
    dispatchVerificationRecovery({ repo: 'o/r', tag: 'v1.0.7', sha: 'a'.repeat(40), runCmd });
    const sent = calls.at(-1);
    expect(sent.args).toEqual(['api', 'repos/o/r/dispatches', '--method', 'POST', '--input', '-']);
    const body = JSON.parse(sent.opts.input);
    expect(body.client_payload).toEqual({ candidate_sha: 'a'.repeat(40), version: '1.0.7', publication_run_id: '30', artifact_id: '3' });

    const workflow = fs.readFileSync(new URL('../../.github/workflows/recover-public-verification.yml', import.meta.url), 'utf8');
    expect(workflow).toMatch(new RegExp(`repository_dispatch:\\s+types: \\[${body.event_type}\\]`));
    const read = [...workflow.matchAll(/client_payload\.(\w+)/g)].map((m) => m[1]);
    expect(Object.keys(body.client_payload).sort()).toEqual([...new Set(read)].sort());
  });

  it('recovery throws the cause when no artifact survives or GitHub refuses the dispatch', () => {
    const args = { repo: 'o/r', tag: 'v1.0.7', sha: 'a'.repeat(40) };
    const list = (artifacts) => ({ status: 0, stderr: '', stdout: JSON.stringify({ artifacts }) });
    const live = [{ id: 3, expired: false, created_at: '2026-01-02T00:00:00Z', workflow_run: { id: 30 } }];
    expect(() => dispatchVerificationRecovery({ ...args, runCmd: () => list([]) })).toThrow(/publication-evidence/);
    expect(() => dispatchVerificationRecovery({ ...args,
      runCmd: (_c, a) => (a[1].includes('/artifacts') ? list(live) : { status: 1, stdout: '', stderr: 'HTTP 422' }) })).toThrow(/HTTP 422/);
  });

  it('escalates instead of looping when recovery already ran within 12h cooldown', () => {
    const now = 1_800_000_000_000;
    const d = decideGithubHeal({
      releases: [{ tag_name: 'v1.0.7', draft: false, prerelease: false, assets: receipts(14) }],
      activeRuns: [],
      latestAgeHours: 90,
      priorState: { lastRecoverByTag: { 'v1.0.7': now - 3_600_000 } },
      nowMs: now,
    });
    expect(d.action).toBe('escalate');
    expect(d.reason).toContain('after auto-recovery attempt');
  });

  it('dispatches corpus-nightly-dispatch when newest code release IS verified but latest is stale (>28h)', () => {
    const d = decideGithubHeal({
      releases: [
        { tag_name: 'v1.0.9', draft: false, prerelease: false, assets: [{ name: 'public-verification-aggregate.json', size: 512 }] },
      ],
      activeRuns: [],
      latestAgeHours: 32,
      priorState: {},
      nowMs: 1_800_000_000_000,
    });
    expect(d.action).toBe('dispatch-corpus-nightly');
    expect(d.tag).toBe('v1.0.9');
  });

  it('waits when a corpus or release workflow is already in progress', () => {
    const d = decideGithubHeal({
      releases: [
        { tag_name: 'v1.0.9', draft: false, prerelease: false, assets: [{ name: 'public-verification-aggregate.json', size: 512 }] },
      ],
      activeRuns: [{ workflowName: 'protected-release', status: 'in_progress' }],
      latestAgeHours: 40,
      priorState: {},
    });
    expect(d.action).toBe('wait');
  });

  it('reports none when newest code release is verified and latest is fresh', () => {
    const d = decideGithubHeal({
      releases: [
        { tag_name: 'v1.0.9', draft: false, prerelease: false, assets: [{ name: 'public-verification-aggregate.json', size: 512 }] },
      ],
      activeRuns: [],
      latestAgeHours: 6.2,
      priorState: {},
    });
    expect(d.action).toBe('none');
  });

  it('ensureLaunchAgentLoaded bootstraps unloaded macOS LaunchAgent', () => {
    const calls = [];
    let loaded = false;
    const fakeRun = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (args[0] === 'print') return { status: loaded ? 0 : 113, stdout: '', stderr: 'not found' };
      if (args[0] === 'bootstrap') { loaded = true; return { status: 0, stdout: '', stderr: '' }; }
      return { status: 0, stdout: '', stderr: '' };
    };
    const res = ensureLaunchAgentLoaded({
      platform: 'darwin',
      uid: 501,
      plistPath: path.join(process.cwd(), 'package.json'), // any existing file for test
      dryRun: false,
      runCmd: fakeRun,
    });
    expect(res.healed).toBe(true);
    expect(res.status).toBe('reloaded');
    expect(calls.some((c) => c[1] === 'bootstrap')).toBe(true);
  });

  it('fingerprintFailureLog normalizes timestamps/SHAs to stable signatures and RSI ledger persists entries', () => {
    const fp1 = fingerprintFailureLog('2026-12-13T15:22:27.138Z ##[error]Process completed with exit code 1\ncommit a1b2c3d4e5f6');
    const fp2 = fingerprintFailureLog('2026-12-14T06:15:01.000Z ##[error]Process completed with exit code 1\ncommit 998877665544');
    expect(fp1.signature).toBe(fp2.signature);
    expect(fp1.signature).toHaveLength(16);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'corpus-rsi-test-'));
    try {
      appendRsiLedger(tmp, { signature: fp1.signature, remedy: 'dispatch-recover-verification', okAfter: true });
      const rows = readRsiLedger(tmp);
      expect(rows).toHaveLength(1);
      expect(rows[0].signature).toBe(fp1.signature);
      expect(rows[0].okAfter).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fingerprints the watchdog cause, not shell noise (signature cc3420ed1fc3e626)', () => {
    const log = (ts, hours, sha, stoodDown) => [
      `##[group]Run set -o pipefail`,
      `\u001b[36;1mset -o pipefail\u001b[0m`,
      `\u001b[36;1m  echo '::error title=corpus-watchdog::not being refreshed'\u001b[0m`,
      `shell: /usr/bin/bash --noprofile --norc -e -o pipefail {0}`,
      `  [RED] freshness: no night ended published or no-change in the last 48h (last: published corpus-sha256-${sha} ${hours}h ago; ${stoodDown} dispatcher stand-down(s) in the window)`,
      `##[error]The customer corpus is not being refreshed (RED) — see the step summary.`,
      `##[error]Process completed with exit code 1.`,
    ].map((line) => `judge-corpus-health\tUNKNOWN STEP\t${ts} ${line}`).join('\n');
    const a = fingerprintFailureLog(log('2026-12-13T17:22:47.055Z', '362.4', '215f5fdf'.repeat(8), 4));
    const b = fingerprintFailureLog(log('2026-12-14T12:30:00.000Z', '381', 'ab12cd34'.repeat(8), 3));
    expect(a.summary).toContain('[RED] freshness');
    expect(a.summary).not.toMatch(/pipefail/);
    expect(a.signature).toBe(b.signature);
    // A different cause must not share the signature (and its 24h repair cooldown).
    const other = fingerprintFailureLog(log('2026-12-13T17:22:47.055Z', '362.4', '215f5fdf'.repeat(8), 4)
      .replace('[RED] freshness: no night ended published or no-change', '[RED] canary: the customer canary rejected the corpus'));
    expect(other.signature).not.toBe(a.signature);
  });

  it('fingerprints run 50112510575 as logged (literal ^[[36;1m text, three [RED] causes)', () => {
    const t = (line) => `judge-corpus-health\tUNKNOWN STEP\t2026-12-17T17:20:5${line.length % 10}.0Z ${line}`;
    const log = (age, sha) => [
      '##[group]Run set -o pipefail',
      '^[[36;1mset -o pipefail^[[0m',
      '^[[36;1m  echo \'::error title=corpus-watchdog::not refreshed\'^[[0m',
      'shell: /usr/bin/bash --noprofile --norc -e -o pipefail {0}',
      `  [RED] freshness: no night ended published or no-change in the last 48h (last: published corpus-sha256-${sha} ${age}h ago; 4 dispatcher stand-down(s) in the window)`,
      `  [RED] code-aggregate: v5.5.10 was published ${age}h ago and still has no public-verification aggregate — the nightly cannot arm`,
      `  [RED] promoted-age: customers receive v5.5.9, ${age}h old (limit 36h; a customer Brain must never pass 48h)`,
      '##[error]The customer corpus is not being refreshed (RED) — see the step summary.',
      '##[error]Process completed with exit code 1.',
    ].map(t).join('\n');
    const a = fingerprintFailureLog(log('98.2', '215f5fdf'.repeat(8)));
    const b = fingerprintFailureLog(log('122.7', 'ab12cd34'.repeat(8)));
    expect(a.summary).not.toMatch(/pipefail|36;1m|shell:/);
    expect(a.summary).toContain('[RED] code-aggregate');
    expect(a.summary).toContain('[RED] promoted-age');
    expect(a.signature).toBe(b.signature);
    expect(a.signature).not.toBe('cc3420ed1fc3e626');
  });

  it('resolveHostCli and hostCliOnPath resolve explicit absolute paths without calling where/sh', () => {
    let spawned = false;
    const fakeSpawn = () => { spawned = true; return { status: 1, stdout: '' }; };
    const resolved = resolveHostCli(process.execPath, { spawn: fakeSpawn });
    expect(spawned).toBe(false);
    expect(resolved).toBe(fs.realpathSync(process.execPath));
    expect(hostCliOnPath(process.execPath)).toBe(true);
    expect(resolveHostCli('/nonexistent/path/to/codex.exe', { spawn: fakeSpawn })).toBeNull();
  });
});
