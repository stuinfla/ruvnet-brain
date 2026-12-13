import { describe, it, expect } from 'vitest';
import { decideGithubHeal, ensureLaunchAgentLoaded, semverDesc } from '../../scripts/corpus-nightly-healer.mjs';

describe('corpus-nightly-healer', () => {
  it('semverDesc sorts vX.Y.Z tags descending', () => {
    expect(['v5.5.6', 'v5.5.9', 'v5.5.7'].sort(semverDesc)).toEqual(['v5.5.9', 'v5.5.7', 'v5.5.6']);
  });

  it('dispatches recover-public-verification when newest code release lacks aggregate', () => {
    const d = decideGithubHeal({
      releases: [
        { tag_name: 'v5.5.7', draft: false, prerelease: false, assets: [{ name: 'ruvnet-brain.zip', size: 100 }] },
        { tag_name: 'v5.5.6', draft: false, prerelease: false, assets: [{ name: 'public-verification-aggregate.json', size: 100 }] },
      ],
      activeRuns: [],
      latestAgeHours: 90,
      priorState: {},
      nowMs: 1_800_000_000_000,
    });
    expect(d.action).toBe('dispatch-recover-verification');
    expect(d.tag).toBe('v5.5.7');
  });

  it('escalates instead of looping when recovery already ran within 12h cooldown', () => {
    const now = 1_800_000_000_000;
    const d = decideGithubHeal({
      releases: [{ tag_name: 'v5.5.7', draft: false, prerelease: false, assets: [] }],
      activeRuns: [],
      latestAgeHours: 90,
      priorState: { lastRecoverByTag: { 'v5.5.7': now - 3_600_000 } },
      nowMs: now,
    });
    expect(d.action).toBe('escalate');
  });

  it('dispatches corpus-nightly-dispatch when newest code release IS verified but latest is stale (>28h)', () => {
    const d = decideGithubHeal({
      releases: [
        { tag_name: 'v5.5.9', draft: false, prerelease: false, assets: [{ name: 'public-verification-aggregate.json', size: 512 }] },
      ],
      activeRuns: [],
      latestAgeHours: 32,
      priorState: {},
      nowMs: 1_800_000_000_000,
    });
    expect(d.action).toBe('dispatch-corpus-nightly');
    expect(d.tag).toBe('v5.5.9');
  });

  it('waits when a corpus or release workflow is already in progress', () => {
    const d = decideGithubHeal({
      releases: [
        { tag_name: 'v5.5.9', draft: false, prerelease: false, assets: [{ name: 'public-verification-aggregate.json', size: 512 }] },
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
        { tag_name: 'v5.5.9', draft: false, prerelease: false, assets: [{ name: 'public-verification-aggregate.json', size: 512 }] },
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
      plistPath: '/Users/stuartkerr/Code/ruvnet-brain/package.json', // any existing file for test
      dryRun: false,
      runCmd: fakeRun,
    });
    expect(res.healed).toBe(true);
    expect(res.status).toBe('reloaded');
    expect(calls.some((c) => c[1] === 'bootstrap')).toBe(true);
  });
});
