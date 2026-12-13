import { describe, it, expect, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { writeSignedCorpusManifest } from '../../scripts/build-corpus-manifest.mjs';
import { verifySignedManifest } from '../../infra/hetzner/corpus-pull.mjs';
import { publicCorpusBuiltMs, knowledgeCurrency } from '../../plugin/scripts/session-start-health.mjs';
import { stableSpine } from '../../plugin/scripts/session-start-update-plane.mjs';
import { releaseHasSignedBundle, resolveBundledRelease, satisfiesWorksWithBrain } from '../../kb/forge-update.mjs';
import { claudePluginStatus, wireGeminiHooks } from '../../bin/install.mjs';
import { loadLessonsWithStatus } from '../../plugin/scripts/lesson-store.mjs';
import { auditDecisionTurn, hasStructuredMcpConsult } from '../../plugin/scripts/decision-record.mjs';
import { nativeTurnLines } from '../../plugin/scripts/native-turn-transcript.mjs';
import { normalizeHostEvent, isGeminiEvent } from '../../plugin/scripts/hook-input.mjs';
import { checkLocalCorpus, runFreshnessCheck } from '../../scripts/corpus-freshness-check.mjs';
import { readInstalledRuntime } from '../../kb/corpus-release-identity.mjs';
import { confirm } from '../../plugin/scripts/brain-confirmation.mjs';
import { getVersion, getVersionTag } from '../../scripts/version.mjs';

const CURRENT_VER = getVersion();
const CURRENT_TAG = getVersionTag();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmpDirs = [];
function makeTmp(prefix = 'v557-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop(), { recursive: true, force: true });
  }
});

describe('v5.5.7 corpus manifest, clock masking & freshness monitor', () => {
  it('builds and Ed25519-signs corpus-manifest.json directly from a zip and rejects private stores', () => {
    const tmp = makeTmp('manifest-zip-');
    const stage = path.join(tmp, 'stage');
    const outDir = path.join(tmp, 'out');
    fs.mkdirSync(stage, { recursive: true });
    fs.writeFileSync(path.join(stage, 'ruflo.big.rvf'), 'dummy-rvf-1');
    fs.writeFileSync(path.join(stage, 'ruvector.big.rvf'), 'dummy-rvf-2');
    const zipPath = path.join(tmp, 'ruvnet-brain.zip');
    execFileSync('zip', ['-jq', zipPath, path.join(stage, 'ruflo.big.rvf'), path.join(stage, 'ruvector.big.rvf')]);

    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    const res = writeSignedCorpusManifest({
      tag: CURRENT_TAG,
      zipPath,
      outDir,
      zipUrl: `https://github.com/stuinfla/ruvnet-brain/releases/download/${CURRENT_TAG}/ruvnet-brain.zip`,
      privateKeyPem: privPem,
    });
    expect(res.manifest.tag).toBe(CURRENT_TAG);
    expect(res.manifest.publicStores).toEqual(['ruflo', 'ruvector']);
    expect(Number.isInteger(res.manifest.gen)).toBe(true);
    expect(res.manifest.gen).toBeGreaterThan(1_000_000_000);
    const verified = verifySignedManifest(res.manifestBytes, res.signatureBytes, pubPem);
    expect(verified.valid).toBe(true);

    // Private store inside zip must fail closed
    fs.writeFileSync(path.join(stage, 'ruv-meetings.big.rvf'), 'secret');
    const badZip = path.join(tmp, 'bad.zip');
    execFileSync('zip', ['-jq', badZip, path.join(stage, 'ruflo.big.rvf'), path.join(stage, 'ruv-meetings.big.rvf')]);
    expect(() => writeSignedCorpusManifest({
      tag: CURRENT_TAG,
      zipPath: badZip,
      outDir,
      privateKeyPem: privPem,
    })).toThrow(/private\/fenced store/i);
  });

  it('publicCorpusBuiltMs refuses to let one fresh local overlay mask a stale public corpus', () => {
    const now = Date.parse('2026-12-09T13:00:00Z');
    const staleDate = '2026-11-29T20:00:00Z';
    const source = {
      builtUtc: '2026-12-09T08:45:00Z', // overwritten by local overlay
      releaseTag: 'v5.5.6',
      stores: {
        ruflo: { builtUtc: staleDate },
        ruvector: { builtUtc: staleDate },
        agentdb: { builtUtc: staleDate },
        'ruvnet-brain': { builtUtc: staleDate },
        'cognitum-ruflo-ui': { builtUtc: '2026-12-09T08:45:00Z', updateManaged: false, origin: 'local-ingest' },
      },
    };
    const ms = publicCorpusBuiltMs(source);
    expect(ms).toBe(Date.parse(staleDate));
    const tmp = makeTmp('local-fresh-');
    fs.writeFileSync(path.join(tmp, 'SOURCE.json'), JSON.stringify(source));
    const check = checkLocalCorpus({ kbDir: tmp, nowMs: now, maxHours: 36 });
    expect(check.ok).toBe(false);
    expect(check.ageHours).toBeGreaterThan(200);
  });

  it('publicCorpusBuiltMs uses newest managed public store on incremental builds (not stale inherited median) while ignoring external bundle overlays', () => {
    const now = Date.parse('2026-12-13T13:00:00Z');
    const source = {
      builtUtc: '2026-12-13T05:30:00Z',
      releaseTag: CURRENT_TAG,
      stores: {
        inherited1: { builtUtc: '2026-08-20T17:00:00Z', contentOrigin: 'inherited', canonicalBundleUrl: null },
        inherited2: { builtUtc: '2026-09-29T05:00:00Z', contentOrigin: 'inherited', canonicalBundleUrl: null },
        inherited3: { builtUtc: '2026-09-29T05:00:00Z', contentOrigin: 'inherited', canonicalBundleUrl: null },
        ruflo: { builtUtc: '2026-12-13T05:25:00Z', contentOrigin: 'built-this-generation', canonicalBundleUrl: null },
        'cognitum-ruflo-ui': {
          builtUtc: '2026-12-13T12:45:00Z',
          canonicalBundleUrl: 'https://raw.githubusercontent.com/stuinfla/ruvnet-brain/main/kb/cognitum-ruflo-ui-kb-bundle.zip',
        },
      },
    };
    const ms = publicCorpusBuiltMs(source);
    expect(ms).toBe(Date.parse('2026-12-13T05:25:00Z'));
    const tmp = makeTmp('local-incremental-');
    fs.writeFileSync(path.join(tmp, 'SOURCE.json'), JSON.stringify(source));
    const check = checkLocalCorpus({ kbDir: tmp, nowMs: now, maxHours: 36 });
    expect(check.ok).toBe(true);
    expect(check.ageHours).toBeLessThan(12);
  });

  it('runFreshnessCheck surfaces open issues and stale surfaces cleanly', async () => {
    const tmp = makeTmp('freshness-all-');
    const kbDir = path.join(tmp, 'kb');
    fs.mkdirSync(kbDir, { recursive: true });
    const now = Date.parse('2026-12-09T13:00:00Z');
    fs.writeFileSync(path.join(kbDir, 'SOURCE.json'), JSON.stringify({
      builtUtc: '2026-12-09T10:00:00Z',
      releaseTag: CURRENT_TAG,
      stores: {
        a: { builtUtc: '2026-12-09T10:00:00Z' },
        b: { builtUtc: '2026-12-09T10:00:00Z' },
        c: { builtUtc: '2026-12-09T10:00:00Z' },
      },
    }));
    const fakeFetch = async (url) => {
      if (url.includes('/freshness')) {
        return { ok: true, status: 200, json: async () => ({ tag: CURRENT_TAG, builtAt: '2026-12-09T10:00:00Z' }) };
      }
      if (url.includes('/releases/latest')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: CURRENT_TAG,
            published_at: '2026-12-09T10:00:00Z',
            assets: [
              { name: 'ruvnet-brain.zip', size: 100 },
              { name: 'ruvnet-brain.zip.sig', size: 64 },
              { name: 'corpus-manifest.json', size: 100 },
              { name: 'corpus-manifest.json.sig', size: 64 },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ([{ number: 999, title: 'open bug' }]) };
    };
    const report = await runFreshnessCheck({ brainHome: tmp, kbDir, nowMs: now, maxHours: 36, fetchImpl: fakeFetch });
    expect(report.ok).toBe(true);
    expect(report.corpusOk).toBe(true);
    expect(report.issuesOk).toBe(false);
    expect(report.corpusProblems).toEqual([]);
    expect(report.issueProblems.length).toBe(1);
    expect(report.surfaces.local.ok).toBe(true);
    expect(report.surfaces.hosted.ok).toBe(true);
    expect(report.surfaces.github.ok).toBe(true);
    expect(report.surfaces.issues.ok).toBe(false);
    expect(report.surfaces.issues.count).toBe(1);
  });
});

describe('v5.5.7 Chris #592 Gaps 1-4 (real behavioral checks)', () => {
  it('Gap 1: resolveBundledRelease skips bundle-less latest and throws when none has a bundle', async () => {
    const bareLatest = { tag_name: 'v5.5.6', assets: [{ name: 'ruvnet-brain-5.5.6.tgz', size: 100, browser_download_url: 'https://x/tgz' }] };
    const bundled = {
      tag_name: 'v5.5.2',
      draft: false,
      prerelease: false,
      assets: [
        { name: 'ruvnet-brain.zip', size: 999, browser_download_url: 'https://x/zip' },
        { name: 'ruvnet-brain.zip.sig', size: 64, browser_download_url: 'https://x/sig' },
      ],
    };
    expect(releaseHasSignedBundle(bareLatest)).toBe(false);
    expect(releaseHasSignedBundle(bundled)).toBe(true);
    const res = await resolveBundledRelease(bareLatest, 'https://api.github.com/repos/a/b/releases/latest', async () => [bareLatest, bundled]);
    expect(res.skippedTag).toBe('v5.5.6');
    expect(res.canon.tag_name).toBe('v5.5.2');
    await expect(
      resolveBundledRelease(bareLatest, 'https://api.github.com/repos/a/b/releases/latest', async () => [bareLatest]),
    ).rejects.toThrow(/has no knowledge bundle/);
  });

  it('Gap 2: hook-shim silences hooks under project scope:off, and host-update/knowledgeCurrency honor pinned', () => {
    const tmp = makeTmp('dials-e2e-');
    const proj = path.join(tmp, 'proj-off');
    fs.mkdirSync(proj, { recursive: true });
    const stateDir = path.join(tmp, 'config');
    fs.mkdirSync(stateDir, { recursive: true });
    const dialsFile = path.join(stateDir, 'project-dials.json');
    fs.writeFileSync(dialsFile, JSON.stringify({
      schemaVersion: 1,
      projects: {
        [proj]: { scope: 'off', updatePolicy: 'pinned', pinnedVersion: CURRENT_VER },
      },
    }));

    // Real subprocess: hook-shim.mjs must exit 0 with zero bytes when scope is off
    const shim = spawnSync(process.execPath, [path.join(ROOT, 'plugin/scripts/hook-shim.mjs'), 'session-start'], {
      cwd: proj,
      encoding: 'utf8',
      env: { ...process.env, HOME: tmp, RUVNET_BRAIN_STATE_DIR: stateDir, RUVNET_PROJECT_DIALS_FILE: dialsFile, CLAUDE_PROJECT_DIR: proj },
    });
    expect(shim.status).toBe(0);
    expect(shim.stdout).toBe('');
    expect(shim.stderr).toBe('');

    // Real subprocess: host-update.mjs --check must exit 0 with empty stdout (no outbound fetch) under pinned
    const hu = spawnSync(process.execPath, [path.join(ROOT, 'plugin/scripts/host-update.mjs'), '--check'], {
      cwd: proj,
      encoding: 'utf8',
      env: { ...process.env, HOME: tmp, RUVNET_PROJECT_DIALS_FILE: dialsFile, CLAUDE_PROJECT_DIR: proj },
    });
    expect(hu.status).toBe(0);
    expect(hu.stdout).toBe('');

    // knowledgeCurrency & confirm must NOT print `@latest` advice when pinned — even WITHOUT CLAUDE_PROJECT_DIR set!
    const brainHome = path.join(tmp, '.cache', 'ruvnet-brain');
    fs.mkdirSync(path.join(brainHome, 'kb'), { recursive: true });
    fs.writeFileSync(path.join(brainHome, 'kb', 'SOURCE.json'), JSON.stringify({ builtUtc: '2026-11-01T00:00:00Z', releaseTag: 'v5.5.0' }));
    const cleanEnv = { ...process.env, RUVNET_BRAIN_HOME: brainHome, RUVNET_PROJECT_DIALS_FILE: dialsFile };
    delete cleanEnv.CLAUDE_PROJECT_DIR;
    const line = knowledgeCurrency({
      env: cleanEnv,
      home: tmp,
      projectDir: proj,
      now: Date.parse('2026-12-09T13:00:00Z'),
    });
    expect(line).not.toContain('@latest');

    const conf = confirm({
      footprint: {
        kbCopies: 0, items: [], breakdown: {}, cruft: [], unowned: [], totalBytes: 0, budgetBytes: 1,
        roots: { brainHome, kbDir: path.join(brainHome, 'kb') },
      },
      env: cleanEnv,
      home: tmp,
      projectDir: proj,
      now: Date.parse('2026-12-09T13:00:00Z'),
    });
    expect(JSON.stringify(conf.lines)).not.toContain('@latest');
  });

  it('Gap 3 & 4: update-apply --from-dir --expected-version --non-interactive syncs spine + RUNTIME-IDENTITY and --doctor enforces 4 clocks', () => {
    const tmp = makeTmp('spine-sync-');
    const brainHome = path.join(tmp, 'brain-home');
    const kbDir = path.join(brainHome, 'kb');
    fs.mkdirSync(kbDir, { recursive: true });
    fs.writeFileSync(path.join(kbDir, 'coverage-integrity.mjs'), '// pinned validator stub\n');
    fs.writeFileSync(path.join(kbDir, 'RUNTIME-IDENTITY.json'), JSON.stringify({ brainVersion: '4.7.28' }));
    const pluginDir = path.join(ROOT, 'plugin');
    const pkgVer = JSON.parse(fs.readFileSync(path.join(pluginDir, '.claude-plugin', 'plugin.json'), 'utf8')).version;

    // Mismatched expected-version must fail closed
    const bad = spawnSync(process.execPath, [
      path.join(ROOT, 'plugin/scripts/update-apply.mjs'),
      '--from-dir', pluginDir, '--expected-version', '9.9.9', '--non-interactive', '--no-gc',
    ], { encoding: 'utf8', env: { ...process.env, HOME: tmp, RUVNET_BRAIN_HOME: brainHome, RUVNET_BRAIN_KB: kbDir } });
    expect(bad.status).toBe(1);

    // Matching expected-version advances active.json AND refreshes RUNTIME-IDENTITY.json with valid executables pin
    const good = spawnSync(process.execPath, [
      path.join(ROOT, 'plugin/scripts/update-apply.mjs'),
      '--from-dir', pluginDir, '--expected-version', pkgVer, '--non-interactive', '--no-gc',
    ], { encoding: 'utf8', env: { ...process.env, HOME: tmp, RUVNET_BRAIN_HOME: brainHome, RUVNET_BRAIN_KB: kbDir } });
    expect(good.status).toBe(0);
    const active = JSON.parse(fs.readFileSync(path.join(brainHome, 'active.json'), 'utf8'));
    expect(active.version).toBe(pkgVer);
    const runtimeId = JSON.parse(fs.readFileSync(path.join(kbDir, 'RUNTIME-IDENTITY.json'), 'utf8'));
    expect(runtimeId.brainVersion).toBe(pkgVer);
    expect(readInstalledRuntime(kbDir)).toEqual({ ok: true, brainVersion: pkgVer, reason: null });

    // --doctor exits 0 when clocks agree, exits 1 when RUNTIME-IDENTITY drifts
    const docOk = spawnSync(process.execPath, [path.join(ROOT, 'plugin/scripts/update-apply.mjs'), '--doctor'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: tmp, RUVNET_BRAIN_HOME: brainHome, RUVNET_BRAIN_KB: kbDir, CLAUDE_PLUGIN_ROOT: pluginDir },
    });
    expect(docOk.status).toBe(0);

    fs.writeFileSync(path.join(kbDir, 'RUNTIME-IDENTITY.json'), JSON.stringify({ brainVersion: '4.7.28' }));
    const docBad = spawnSync(process.execPath, [path.join(ROOT, 'plugin/scripts/update-apply.mjs'), '--doctor'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: tmp, RUVNET_BRAIN_HOME: brainHome, RUVNET_BRAIN_KB: kbDir, CLAUDE_PLUGIN_ROOT: pluginDir },
    });
    expect(docBad.status).toBe(1);
    expect(docBad.stderr).toMatch(/clock disagreement/);

    // stableSpine must NOT tell user to restart when active.version < pluginVersion
    fs.writeFileSync(path.join(brainHome, 'active.json'), JSON.stringify({ version: '4.7.21', shellChanged: true }));
    const emitted = [];
    stableSpine({
      env: { CLAUDE_PLUGIN_ROOT: pluginDir },
      hookDir: path.join(ROOT, 'plugin/scripts'),
      stateDir: brainHome,
      home: tmp,
      pluginVersion: pkgVer,
      emit: (s) => emitted.push(s),
      now: Date.now(),
    });
    expect(emitted.join('\n')).toMatch(/restarting will not move the spine|--from-dir/);
    expect(emitted.join('\n')).not.toMatch(/one restart picks up/);

    // worksWithBrain range checker
    expect(satisfiesWorksWithBrain(CURRENT_VER, '>=5.0.0 <6.0.0')).toBe(true);
    expect(satisfiesWorksWithBrain('6.0.0', '>=5.0.0 <6.0.0')).toBe(false);
  });
});

describe('v5.5.7 Henrik issues (#577, #574, #572, #570, #569, #563, #554)', () => {
  it('#577: lesson-hooks.sh & hook-input.mjs parse >64 KiB JSON stdin intact without truncation or EPIPE', () => {
    const bigPayload = JSON.stringify({
      session_id: 'sid-after-200k',
      tool_name: 'Bash',
      tool_input: { blob: 'x'.repeat(200_000), command: 'echo hello-after-200k' },
    });
    const res = spawnSync('bash', [path.join(ROOT, 'plugin/scripts/lesson-hooks.sh'), 'Stop'], {
      input: bigPayload,
      encoding: 'utf8',
    });
    expect(res.error).toBeUndefined();
    expect(res.status).toBe(0);

    // Also exercise the live hook-shim.mjs unprompted-speech chokepoint with >64 KiB JSON payload
    const shimBig = spawnSync(process.execPath, [
      path.join(ROOT, 'plugin/scripts/hook-shim.mjs'),
      'unprompted-speech', 'UserPromptSubmit',
    ], { input: bigPayload, encoding: 'utf8', env: { ...process.env, RUVNET_BRAIN_OFF: '0' } });
    expect(shimBig.error).toBeUndefined();
    expect(shimBig.status).toBe(0);
    expect(shimBig.stderr).not.toMatch(/unknown hook id|EPIPE/i);

    // Direct field extraction after 200 KiB of preceding bytes must survive intact (proves 1 MiB ceiling, not 64 KiB truncation)
    const parsedSid = spawnSync(process.execPath, [
      path.join(ROOT, 'plugin/scripts/hook-input.mjs'),
      'field', 'session_id',
    ], { input: bigPayload, encoding: 'utf8' });
    expect(parsedSid.status).toBe(0);
    expect(parsedSid.stdout.trim()).toBe('sid-after-200k');

    const parsedCmd = spawnSync(process.execPath, [
      path.join(ROOT, 'plugin/scripts/hook-input.mjs'),
      'command',
    ], { input: bigPayload, encoding: 'utf8' });
    expect(parsedCmd.status).toBe(0);
    expect(parsedCmd.stdout.trim()).toBe('echo hello-after-200k');
  });

  it('#574: ground-before-write.sh does not classify PostgreSQL srvfdw as RVF, still catches real RVF & RvfClient', () => {
    const tmp = makeTmp('ground-rvf-');
    const profileDir = path.join(tmp, '.claude', 'model-router');
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(path.join(profileDir, 'profile.json'), JSON.stringify({ enabled: true }));
    const sqlInput = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: 'inventory.rs', content: 'SELECT c.srvfdw FROM pg_foreign_server c' } });
    const rSql = spawnSync('bash', [path.join(ROOT, 'plugin/scripts/ground-before-write.sh')], {
      input: sqlInput,
      encoding: 'utf8',
      env: { ...process.env, HOME: tmp },
    });
    expect(rSql.status).toBe(0);

    const realRvfInput = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: 'db.mjs', content: 'import { RvfDatabase } from "@ruvector/rvf";' } });
    const rRvf = spawnSync('bash', [path.join(ROOT, 'plugin/scripts/ground-before-write.sh')], {
      input: realRvfInput,
      encoding: 'utf8',
      env: { ...process.env, HOME: tmp },
    });
    expect(rRvf.status).toBe(2);
    expect(rRvf.stderr).toMatch(/rvf/i);

    const rvfClientInput = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: 'client.mjs', content: 'const c = new RvfClient();' } });
    const rClient = spawnSync('bash', [path.join(ROOT, 'plugin/scripts/ground-before-write.sh')], {
      input: rvfClientInput,
      encoding: 'utf8',
      env: { ...process.env, HOME: tmp },
    });
    expect(rClient.status).toBe(2);
  });

  it('#572: loadLessonsWithStatus & lesson-gate --json distinguish valid empty vs missing/corrupt/invalid_shape', () => {
    const tmp = makeTmp('lesson-status-');
    const missing = loadLessonsWithStatus(path.join(tmp, 'nope.json'));
    expect(missing.status).toBe('missing');
    expect(missing.complete).toBe(false);

    const badJson = path.join(tmp, 'bad.json');
    fs.writeFileSync(badJson, '{not-json');
    expect(loadLessonsWithStatus(badJson).status).toBe('parse_error');

    const badShape = path.join(tmp, 'shape.json');
    fs.writeFileSync(badShape, JSON.stringify({ notLessons: [] }));
    expect(loadLessonsWithStatus(badShape).status).toBe('invalid_shape');

    const okEmpty = path.join(tmp, 'ok.json');
    fs.writeFileSync(okEmpty, JSON.stringify({ lessons: [] }));
    const okRes = loadLessonsWithStatus(okEmpty);
    expect(okRes.status).toBe('ok');
    expect(okRes.complete).toBe(true);

    const gate = spawnSync(process.execPath, [path.join(ROOT, 'plugin/scripts/lesson-gate.mjs'), '--trigger', 'write-code', '--json'], {
      encoding: 'utf8',
      env: { ...process.env, RUVNET_LESSON_STORE: badJson },
    });
    expect(gate.status).toBe(0);
    const parsed = JSON.parse(gate.stdout);
    expect(parsed.storeRead.status).toBe('parse_error');
    expect(parsed.storeRead.complete).toBe(false);
  });

  it('#570: claudePluginStatus accepts a valid registered plugin under a symlinked ~/.claude cache', () => {
    const tmp = makeTmp('symlink-claude-');
    const realClaude = path.join(tmp, 'real-claude');
    const home = path.join(tmp, 'home');
    fs.mkdirSync(home, { recursive: true });
    const installDir = path.join(realClaude, 'plugins', 'cache', 'ruvnet-brain', 'ruvnet-brain', CURRENT_VER);
    fs.mkdirSync(path.join(installDir, '.claude-plugin'), { recursive: true });
    fs.mkdirSync(path.join(installDir, 'commands'), { recursive: true });
    fs.writeFileSync(path.join(installDir, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: CURRENT_VER }));
    fs.writeFileSync(path.join(installDir, 'commands', 'rvbc.md'), '# rvbc');
    fs.writeFileSync(path.join(realClaude, 'plugins', 'installed_plugins.json'), JSON.stringify({
      plugins: { 'ruvnet-brain@ruvnet-brain': [{ scope: 'user', installPath: installDir }] },
    }));
    fs.symlinkSync(realClaude, path.join(home, '.claude'));

    const st = claudePluginStatus({ home });
    expect(st.installed).toBe(true);
    expect(st.version).toBe(CURRENT_VER);
  });

  it('#569: recognizes structured MCP consult and MCP memory_store + memory_retrieve decision recording', () => {
    const tmp = makeTmp('mcp-decision-');
    const transcript = path.join(tmp, 'turn.jsonl');
    const records = [
      { type: 'user', message: { role: 'user', content: 'write ADR' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'mcp__ruflo__memory_search', input: { query: 'adr' } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', is_error: false, content: '[]' }] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: 'docs/adr/ADR-999.md' } }] } },
      { type: 'user', toolUseResult: { type: 'create' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w1', is_error: false, content: 'ok' }] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 's1', name: 'mcp__ruflo__memory_store', input: { key: 'decision-adr-999' } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 's1', is_error: false, content: 'stored' }] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'r1', name: 'mcp__ruflo__memory_retrieve', input: { key: 'decision-adr-999' } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'r1', is_error: false, content: 'found' }] } },
    ];
    fs.writeFileSync(transcript, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
    expect(hasStructuredMcpConsult({ transcriptPath: transcript })).toBe(true);
    const audit = auditDecisionTurn(records);
    expect(audit.created).toEqual(['docs/adr/ADR-999.md']);
    expect(audit.recorded).toBe(true);

    // Application-level error JSON inside a tool_result (even with is_error: false) must NOT satisfy consult
    const errTranscript = path.join(tmp, 'turn-err.jsonl');
    const errRecords = [
      { type: 'user', message: { role: 'user', content: 'write ADR' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'mcp__ruflo__memory_search', input: { query: 'adr' } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', is_error: false, content: JSON.stringify({ ok: false, error: 'backend unavailable' }) }] } },
    ];
    fs.writeFileSync(errTranscript, `${errRecords.map((r) => JSON.stringify(r)).join('\n')}\n`);
    expect(hasStructuredMcpConsult({ transcriptPath: errTranscript })).toBe(false);
  });

  it('#563 & #554: Antigravity >2 MiB turn normalization and Gemini CLI hook wiring + transcript normalization', () => {
    const bigTurn = [
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: 'task' }),
      ...Array.from({ length: 240 }, (_, i) => JSON.stringify({ step_index: i + 1, source: 'SYSTEM_SDK', type: 'TOOL_RESULT', content: 'x'.repeat(10000) })),
      JSON.stringify({ step_index: 241, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Final answer delivered' }),
    ];
    const normalizedAgy = nativeTurnLines(bigTurn, 'antigravity').map((l) => JSON.parse(l));
    expect(normalizedAgy.some((r) => r.type === 'assistant' && r.message?.content === 'Final answer delivered')).toBe(true);

    const gemBefore = { session_id: 'gem-1', hook_event_name: 'BeforeTool', tool_name: 'run_shell_command', tool_args: { command: 'ls' } };
    expect(isGeminiEvent(gemBefore)).toBe(true);
    const normGem = normalizeHostEvent(gemBefore);
    expect(normGem.host).toBe('gemini');
    expect(normGem.hook_event_name).toBe('PreToolUse');
    expect(normGem.tool_name).toBe('Bash');
    expect(normGem.tool_input.command).toBe('ls');

    const gemAfter = normalizeHostEvent({ session_id: 'gem-1', hook_event_name: 'AfterAgent', prompt_response: 'done' });
    expect(gemAfter.hook_event_name).toBe('Stop');
    expect(gemAfter.last_assistant_message).toBe('done');

    // Gemini CLI JSON transcript normalization
    const gemTranscript = JSON.stringify({
      messages: [
        { type: 'user', content: 'run tests' },
        {
          type: 'gemini',
          content: 'Tests passed.',
          toolCalls: [{ id: 'tc1', name: 'run_shell_command', args: { command: 'npm test' }, status: 'success', result: 'ok' }],
        },
      ],
    });
    const normGemLines = nativeTurnLines([gemTranscript], 'gemini').map((l) => JSON.parse(l));
    expect(normGemLines.some((r) => r.type === 'assistant' && Array.isArray(r.message?.content) && r.message.content[0]?.name === 'Bash')).toBe(true);
    expect(normGemLines.some((r) => r.type === 'assistant' && r.message?.content === 'Tests passed.')).toBe(true);

    // wireGeminiHooks resolves an existing hook-shim.mjs by default, registers ONLY real hook-shim TABLE IDs, and preserves user hooks
    const tmp = makeTmp('gemini-hooks-');
    fs.mkdirSync(path.join(tmp, '.gemini'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.gemini', 'settings.json'), JSON.stringify({
      hooks: { SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: 'echo user-hook' }] }] },
    }));
    const first = wireGeminiHooks({ home: tmp });
    expect(first.added).toBe(6);
    expect(fs.existsSync(first.shimPath)).toBe(true);
    const second = wireGeminiHooks({ home: tmp });
    expect(second.added).toBe(0);
    const saved = JSON.parse(fs.readFileSync(first.settingsPath, 'utf8'));
    expect(saved.hooks.SessionStart.length).toBe(2);
    expect(saved.hooks.SessionStart[0].hooks[0].command).toBe('echo user-hook');
    const hookShimSrc = fs.readFileSync(path.join(ROOT, 'plugin/scripts/hook-shim.mjs'), 'utf8');
    for (const ev of first.events) {
      const cmd = saved.hooks[ev].flatMap((g) => g.hooks).find((h) => h.command.includes('hook-shim.mjs'))?.command || '';
      const m = cmd.match(/hook-shim\.mjs"?\s+([a-z0-9-]+)/);
      expect(m, `missing hook ID in ${ev}: ${cmd}`).not.toBeNull();
      expect(hookShimSrc).toContain(`'${m[1]}'`);
    }
  });
});
