// tests/unit/install-bundle-version-integrity.test.mjs — installer release-tag propagation and
// ReleaseCoverage expected-version resolution.
//
// Measured defect (2026-12-11):
//   1. `bin/install.mjs` only forwarded `releaseTag` to `unzipInto` / `stageBundleForRecovery`
//      when `release.source === 'latest'`. Explicit `--version vX.Y.Z` (`source: 'forced'`) and
//      `--pin vX.Y.Z` (`source: 'pinned'`) passed `releaseTag: null`, forcing `expectedBundleVersion`
//      back to `PACKAGE_VERSION`. Whenever the installer's own package version differed from the
//      requested release tag, `validateCoverageDirectory` rejected the signed bundle with:
//        "staged ReleaseCoverage failed integrity — release version X.Y.Z differs from <pkg>"
//   2. `kb/forge-update.mjs` `applyVerifiedStagedRelease` validated staged/candidate/live coverage
//      against `expectedRuntimeVersion` (the prior live runtime) even for semver code releases.
//   3. `runUpdate()`'s non-overlay fallback dropped `--version`/`--pin`, and its post-update legacy
//      check compared strictly against `PACKAGE_VERSION`.
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assembleBundle } from '../../scripts/build-bundle.mjs';
import { SEED_IDENTITY, buildCorpus, buildRuntimeRoot, writeCoverage } from '../helpers/assemble-bundle-fixture.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const INSTALL_SRC = fs.readFileSync(path.join(ROOT, 'bin', 'install.mjs'), 'utf8');
const FORGE_UPDATE_SRC = fs.readFileSync(path.join(ROOT, 'kb', 'forge-update.mjs'), 'utf8');

process.env.RUVNET_BRAIN_IMPORT_ONLY = '1';
const installMod = await import('../../bin/install.mjs');

const dirs = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop(), { recursive: true, force: true });
});

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const V_OLD = '9.8.6';
const V_TARGET = '9.8.7';
const V_NEW = '9.8.8';
const V_NEXT = '9.8.9';
const V_RC = '9.8.7-rc.1';

describe('installer release-tag & expected-bundle-version integrity resolution', () => {
  it('namedReleaseFromArgs accepts --version= / --pin= syntax and normalizes bare semver to v-prefixed GitHub tags', () => {
    const { namedReleaseFromArgs } = installMod;
    expect(namedReleaseFromArgs([`--version=v${V_TARGET}`])).toEqual({ tag: `v${V_TARGET}`, source: 'forced' });
    expect(namedReleaseFromArgs([`--pin=v${V_TARGET}`])).toEqual({ tag: `v${V_TARGET}`, source: 'pinned' });
    expect(namedReleaseFromArgs(['--version', V_TARGET])).toEqual({ tag: `v${V_TARGET}`, source: 'forced' });
    expect(namedReleaseFromArgs(['--pin', V_TARGET])).toEqual({ tag: `v${V_TARGET}`, source: 'pinned' });
    expect(namedReleaseFromArgs([`--version=${V_RC}`])).toEqual({ tag: `v${V_RC}`, source: 'forced' });
    expect(namedReleaseFromArgs(['--version=']).error).toMatch(/--version needs/);
    expect(namedReleaseFromArgs(['--pin=']).error).toMatch(/--pin needs/);
  });

  it('resolveInstallReleaseTag forwards tags for latest, forced (--version), and pinned (--pin) releases only', () => {
    const { resolveInstallReleaseTag } = installMod;
    expect(typeof resolveInstallReleaseTag).toBe('function');

    expect(resolveInstallReleaseTag({ source: 'latest', tag: `v${V_TARGET}` })).toBe(`v${V_TARGET}`);
    expect(resolveInstallReleaseTag({ source: 'latest', tag_name: `v${V_TARGET}` })).toBe(`v${V_TARGET}`);
    expect(resolveInstallReleaseTag({ source: 'forced', tag: `v${V_TARGET}` })).toBe(`v${V_TARGET}`);
    expect(resolveInstallReleaseTag({ source: 'pinned', tag: `v${V_TARGET}` })).toBe(`v${V_TARGET}`);
    expect(resolveInstallReleaseTag({ source: 'forced', tag: `corpus-sha256-${'a'.repeat(64)}` }))
      .toBe(`corpus-sha256-${'a'.repeat(64)}`);

    // Offline / unknown / missing sources must NOT invent a tag.
    expect(resolveInstallReleaseTag(null)).toBeNull();
    expect(resolveInstallReleaseTag(undefined)).toBeNull();
    expect(resolveInstallReleaseTag({ source: 'fallback', tag: 'v2.9.0' })).toBeNull();
    expect(resolveInstallReleaseTag({ source: 'forced' })).toBeNull();
  });

  it('resolveExpectedBundleVersion honours explicit semver tags, prereleases, and corpus tags', () => {
    const { resolveExpectedBundleVersion } = installMod;
    expect(typeof resolveExpectedBundleVersion).toBe('function');

    const stageDir = makeTempDir('rnb-stage-cov-');
    fs.writeFileSync(path.join(stageDir, 'COVERAGE.json'), JSON.stringify({
      releaseIdentity: { version: V_TARGET, tag: `v${V_TARGET}` },
    }));

    // Explicit semver tag (with or without leading v, including prerelease) wins over stale/newer PACKAGE_VERSION.
    expect(resolveExpectedBundleVersion({ releaseTag: `v${V_TARGET}`, stageDir, packageVersion: V_OLD })).toBe(V_TARGET);
    expect(resolveExpectedBundleVersion({ releaseTag: `v${V_TARGET}`, stageDir, packageVersion: V_NEW })).toBe(V_TARGET);
    expect(resolveExpectedBundleVersion({ releaseTag: V_TARGET, stageDir, packageVersion: V_OLD })).toBe(V_TARGET);
    expect(resolveExpectedBundleVersion({ releaseTag: `v${V_RC}`, stageDir, packageVersion: V_OLD })).toBe(V_RC);

    // Corpus transport tag defers to the staged COVERAGE.json's releaseIdentity.version.
    expect(resolveExpectedBundleVersion({
      releaseTag: `corpus-sha256-${'b'.repeat(64)}`,
      stageDir,
      packageVersion: V_OLD,
    })).toBe(V_TARGET);

    // Without a releaseTag (e.g. local dist/ install), fall back to packageVersion.
    expect(resolveExpectedBundleVersion({ releaseTag: null, stageDir, packageVersion: V_OLD })).toBe(V_OLD);
  });

  it('resolvePostUpdateExpectedVersion accepts upgrades above max(packageVersion, priorVersion), honours namedRelease, and rejects downgrades', () => {
    const { resolvePostUpdateExpectedVersion } = installMod;
    expect(typeof resolvePostUpdateExpectedVersion).toBe('function');

    const kbDir = makeTempDir('rnb-post-upd-');
    fs.writeFileSync(path.join(kbDir, 'COVERAGE.json'), JSON.stringify({
      releaseIdentity: { version: V_TARGET, tag: `v${V_TARGET}` },
    }));

    // Newer bundle installed by an older installer binary: accepted.
    expect(resolvePostUpdateExpectedVersion({ kbDir, packageVersion: V_OLD, priorVersion: V_OLD })).toBe(V_TARGET);
    // Same version: accepted.
    expect(resolvePostUpdateExpectedVersion({ kbDir, packageVersion: V_TARGET, priorVersion: V_TARGET })).toBe(V_TARGET);
    // Older bundle than the running installer: returns packageVersion so validator rejects the downgrade.
    expect(resolvePostUpdateExpectedVersion({ kbDir, packageVersion: V_NEW })).toBe(V_NEW);
    // Older bundle than priorVersion (e.g. older installer 9.8.6 running over 9.8.8): returns 9.8.8 so downgrade is rejected.
    expect(resolvePostUpdateExpectedVersion({ kbDir, packageVersion: V_OLD, priorVersion: V_NEW })).toBe(V_NEW);
    // Explicit namedRelease pins expected version directly (non-self-referential).
    expect(resolvePostUpdateExpectedVersion({
      kbDir,
      packageVersion: V_OLD,
      priorVersion: V_OLD,
      namedRelease: { tag: `v${V_NEXT}`, source: 'forced' },
    })).toBe(V_NEXT);
    // Falsy packageVersion never wildcard-accepts an arbitrary on-disk version.
    expect(resolvePostUpdateExpectedVersion({ kbDir, packageVersion: null })).toBeNull();

    // Missing or unreadable COVERAGE.json: returns packageVersion so validator fails closed.
    const emptyDir = makeTempDir('rnb-post-upd-empty-');
    expect(resolvePostUpdateExpectedVersion({ kbDir: emptyDir, packageVersion: V_OLD })).toBe(V_OLD);
  });

  it('install.mjs and kb/forge-update.mjs wire releaseTag and expectedCoverageVersion across all install/recovery/update rails', () => {
    expect(INSTALL_SRC).not.toMatch(/releaseTag:\s*release\s*&&\s*release\.source\s*===\s*'latest'/);
    expect(INSTALL_SRC).not.toMatch(/releaseTag:\s*release\?\.source\s*===\s*'latest'/);
    // Main install path
    expect(INSTALL_SRC).toMatch(/await unzipInto\(zipPath, cacheDir, sourceDir, \{\s*releaseTag:\s*resolveInstallReleaseTag\(release\)/);
    // Private-overlay recovery path
    expect(INSTALL_SRC).toMatch(/const recoveryReleaseTag = resolveInstallReleaseTag\(release\);/);
    expect(INSTALL_SRC).toMatch(/stageBundleForRecovery\(bundle\.zipPath, stagedRoot, null, \{ signaturePath: sigPath,\s*releaseTag: recoveryReleaseTag \}\)/);
    // Non-overlay fallback preserves --version / --pin
    expect(INSTALL_SRC).toMatch(/fallbackArgs\.push\(NAMED_RELEASE\.source === 'pinned' \? '--pin' : '--version', NAMED_RELEASE\.tag\)/);
    // Post-update legacy validation passes priorVersion and namedRelease
    expect(INSTALL_SRC).toMatch(/resolvePostUpdateExpectedVersion\(\{\s*kbDir,\s*priorVersion:\s*priorVersionBeforeUpdate,\s*namedRelease:\s*NAMED_RELEASE/);
    // Private-overlay applyVerifiedStagedRelease uses expectedCoverageVersion for semver code releases
    expect(FORGE_UPDATE_SRC).toMatch(/const expectedCoverageVersion = semverTagMatch \? semverTagMatch\[1\] : expectedRuntimeVersion;/);
  });

  it('end-to-end unzipInto accepts a real assembled bundle matching releaseTag even when it differs from PACKAGE_VERSION, and refuses a mismatched tag', async () => {
    const runtimeRoot = buildRuntimeRoot(dirs);
    fs.copyFileSync(
      path.join(ROOT, 'data', 'retrieval-query-evidence.json'),
      path.join(runtimeRoot, 'data', 'retrieval-query-evidence.json'),
    );
    const corpusDir = await buildCorpus(dirs, { runtimeRoot, stores: ['alpha', 'beta'] });
    writeCoverage(runtimeRoot, corpusDir);

    const bundleVersion = '9.9.9'; // deliberately different from current PACKAGE_VERSION
    const bundleDir = path.join(makeTempDir('rnb-bundle-e2e-'), 'ruvnet-brain');
    await assembleBundle({
      corpusDir,
      runtimeRoot,
      outDir: bundleDir,
      identity: { version: bundleVersion, sourceSnapshot: 'd'.repeat(40) },
      seedIdentity: SEED_IDENTITY,
    });

    // 1. Matching releaseTag ('v9.9.9', as passed by --version v9.9.9 / --pin v9.9.9 / latest): PASSES.
    const cacheDirOk = path.join(makeTempDir('rnb-cache-ok-'), 'kb');
    const staged = await installMod.unzipInto(null, cacheDirOk, bundleDir, {
      releaseTag: `v${bundleVersion}`,
      activate: false,
    });
    expect(staged.status).toBe('STAGED');
    expect(staged.coverage.valid).toBe(true);
    expect(staged.coverage.coverage.releaseIdentity.version).toBe(bundleVersion);

    // 2. Mismatched releaseTag ('v9.8.6'): FAILS CLOSED with actionable error + npx @latest hint.
    const cacheDirBad = path.join(makeTempDir('rnb-cache-bad-'), 'kb');
    const installUrl = pathToFileURL(path.join(ROOT, 'bin', 'install.mjs')).href;
    const probe = spawnSync(process.execPath, [
      '-e',
      `process.env.RUVNET_BRAIN_IMPORT_ONLY='1'; const { unzipInto } = await import(${JSON.stringify(installUrl)}); await unzipInto(null, ${JSON.stringify(cacheDirBad)}, ${JSON.stringify(bundleDir)}, { releaseTag: 'v9.8.6', activate: false });`,
    ], { encoding: 'utf8', timeout: 30_000 });
    expect(probe.status).toBe(1);
    const combined = `${probe.stdout}\n${probe.stderr}`;
    expect(combined).toMatch(/staged ReleaseCoverage failed integrity — release version 9\.9\.9 differs from 9\.8\.6/);
    expect(combined).toMatch(/npx ruvnet-brain@latest/);
  }, 60_000);
});
