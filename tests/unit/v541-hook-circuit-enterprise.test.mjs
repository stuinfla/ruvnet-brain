import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkHookCircuit,
  claimMutedHookNotices,
  COOLDOWN_MS,
  formatMutedHookNotice,
  HARD_GUARD_HOOKS,
  listHookCircuits,
  projectHashFor,
  reEnableHook,
  recordHookStrike,
  recordHookSuccess,
} from '../../plugin/scripts/hook-circuit.mjs';
import { runSessionStart } from '../../plugin/scripts/session-start-core.mjs';
import {
  CONSOLE_BASE_URL,
  observeConversationTurn,
} from '../../plugin/scripts/conversation-observer.mjs';
import { formatAdvisory } from '../../plugin/scripts/capacity-aware-parallel-work.mjs';
import { loadRuntimePreferences } from '../../plugin/scripts/runtime-preferences.mjs';
import { inspectCodexLauncher } from '../../plugin/scripts/developer-update-maintenance.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const PLUGIN = path.join(ROOT, 'plugin');
const SHIM = path.join(PLUGIN, 'scripts', 'hook-shim.mjs');
const GROK_ADAPTER = path.join(PLUGIN, 'scripts', 'grok-hook-adapter.mjs');

const tempDirs = [];
function makeTmp(prefix = 'v541-hc-') {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

function seedSpine(homeDir, version, scripts) {
  const brainHome = path.join(homeDir, '.cache', 'ruvnet-brain');
  const root = path.join(brainHome, 'versions', version);
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.cpSync(path.join(PLUGIN, 'hooks'), path.join(root, 'hooks'), { recursive: true });
  fs.mkdirSync(path.join(root, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ version }));
  for (const rel of ['hook-circuit.mjs', 'hook-context-budget.mjs', 'hook-shim.mjs', 'hook-shim-bash.mjs', 'hook-failures.mjs', 'hook-input.mjs', 'codex-hook-adapter.mjs', 'codex-hook-events.mjs', 'development-maintenance.mjs', 'session-start-budget.mjs', 'entrypoint.mjs']) {
    const src = path.join(PLUGIN, 'scripts', rel);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(root, 'scripts', rel));
  }
  for (const [name, body] of Object.entries(scripts)) {
    const target = path.join(root, 'scripts', name);
    fs.writeFileSync(target, body);
    fs.chmodSync(target, 0o755);
  }
  fs.writeFileSync(path.join(brainHome, 'active.json'), JSON.stringify({
    generation: 1,
    version,
    codeRoot: path.join('versions', version),
  }));
  fs.writeFileSync(path.join(brainHome, '.spine-seeded'), 'yes');
  return { brainHome, root };
}

describe('v9.9.1 shared atomic hook circuit-breaker', () => {
  it('(a) 3 time-spaced local failures mute an advisory hook; 4th exits 0 without running body; 24h cooldown + version bump open probe; corrupt file recovers cleanly', () => {
    const tmp = makeTmp('hc-spaced-');
    const proj = path.join(tmp, 'proj');
    fs.mkdirSync(proj, { recursive: true });
    const countFile = path.join(tmp, 'invocations.log');
    const { brainHome } = seedSpine(tmp, '9.9.1', {
      'ground-ruvnet.sh': `#!/bin/bash\necho run >> ${JSON.stringify(countFile)}\nexit 97\n`,
    });
    const baseEnv = {
      ...process.env,
      HOME: tmp,
      USERPROFILE: tmp,
      RUVNET_BRAIN_HOME: brainHome,
      RUVNET_BRAIN_STATE_DIR: path.join(tmp, '.config', 'ruvnet-brain'),
      CLAUDE_PLUGIN_ROOT: PLUGIN,
      CLAUDE_PROJECT_DIR: proj,
    };
    const fireAt = (nowMs, extra = {}) => spawnSync(process.execPath, [SHIM, 'ground-ruvnet'], {
      cwd: proj,
      input: JSON.stringify({ cwd: proj, prompt: 'hello' }),
      encoding: 'utf8',
      env: { ...baseEnv, RUVNET_HOOK_CIRCUIT_NOW: String(nowMs), ...extra },
      timeout: 10_000,
    });

    expect(fireAt(1_000).status).toBe(0);
    expect(fireAt(12_000).status).toBe(0);
    expect(fireAt(24_000).status).toBe(0);
    expect(fs.readFileSync(countFile, 'utf8').trim().split('\n')).toHaveLength(3);

    const entries = listHookCircuits({ brainHome });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      host: 'claude',
      hookId: 'ground-ruvnet',
      version: '9.9.1',
      projectHash: projectHashFor(proj),
      status: 'muted',
    });

    // 4th call at t=30_000: muted, exits 0 cleanly and body does NOT run
    const fourth = fireAt(30_000);
    expect(fourth.status).toBe(0);
    expect(fourth.stdout).toBe('');
    expect(fs.readFileSync(countFile, 'utf8').trim().split('\n')).toHaveLength(3);

    // Inside 24h cooldown still muted
    expect(fireAt(24_000 + COOLDOWN_MS - 1_000).status).toBe(0);
    expect(fs.readFileSync(countFile, 'utf8').trim().split('\n')).toHaveLength(3);

    // After 24h cooldown, half-open probe executes; if it succeeds, clears circuit
    seedSpine(tmp, '9.9.1', {
      'ground-ruvnet.sh': `#!/bin/bash\necho ok >> ${JSON.stringify(countFile)}\nexit 0\n`,
    });
    const probeOk = fireAt(24_000 + COOLDOWN_MS + 1_000);
    expect(probeOk.status).toBe(0);
    expect(fs.readFileSync(countFile, 'utf8').trim().split('\n')).toHaveLength(4);
    expect(listHookCircuits({ brainHome })).toEqual([]);

    // Re-mute at 9.9.1, then test version bump opens immediate probe before 24h
    seedSpine(tmp, '9.9.1', {
      'ground-ruvnet.sh': `#!/bin/bash\necho fail >> ${JSON.stringify(countFile)}\nexit 1\n`,
    });
    fireAt(1_000_000);
    fireAt(1_012_000);
    fireAt(1_024_000);
    expect(listHookCircuits({ brainHome })[0].status).toBe('muted');
    expect(checkHookCircuit({
      brainHome,
      host: 'claude',
      hookId: 'ground-ruvnet',
      version: '9.9.2',
      projectDir: proj,
      now: 1_030_000,
    })).toMatchObject({ allowed: true, probe: true });

    // Corrupt circuit file is treated as empty cleanly
    const cFile = path.join(brainHome, 'hook-circuit.json');
    fs.writeFileSync(cFile, '{not valid json');
    expect(listHookCircuits({ brainHome })).toEqual([]);
    expect(checkHookCircuit({ brainHome, hookId: 'ground-ruvnet', version: '9.9.1', projectDir: proj }).allowed).toBe(true);
  });

  it('(b) 3 simultaneous failures in <1s (even across a 10s bucket boundary) do NOT falsely mute', () => {
    const tmp = makeTmp('hc-burst-');
    const proj = path.join(tmp, 'proj');
    fs.mkdirSync(proj, { recursive: true });
    const countFile = path.join(tmp, 'burst.log');
    const { brainHome } = seedSpine(tmp, '9.9.1', {
      'ground-ruvnet.sh': `#!/bin/bash\necho run >> ${JSON.stringify(countFile)}\nexit 1\n`,
    });
    const baseEnv = {
      ...process.env,
      HOME: tmp,
      USERPROFILE: tmp,
      RUVNET_BRAIN_HOME: brainHome,
      CLAUDE_PLUGIN_ROOT: PLUGIN,
      CLAUDE_PROJECT_DIR: proj,
    };
    const fireAt = (nowMs) => spawnSync(process.execPath, [SHIM, 'ground-ruvnet'], {
      cwd: proj,
      input: JSON.stringify({ cwd: proj, prompt: 'hello' }),
      encoding: 'utf8',
      env: { ...baseEnv, RUVNET_HOOK_CIRCUIT_NOW: String(nowMs) },
      timeout: 10_000,
    });

    // Span is 150ms (<1000ms) even though 9_900 and 10_050 sit in buckets 0 and 1
    fireAt(9_900);
    fireAt(9_950);
    fireAt(10_050);

    const state = listHookCircuits({ brainHome });
    expect(state[0].status).toBe('closed');

    // 4th burst call STILL executes hook body
    fireAt(10_100);
    expect(fs.readFileSync(countFile, 'utf8').trim().split('\n')).toHaveLength(4);
  });

  it('(c) decision-gate and hard security/blocking guards NEVER auto-mute', () => {
    const tmp = makeTmp('hc-guards-');
    const proj = path.join(tmp, 'proj');
    fs.mkdirSync(proj, { recursive: true });
    const brainHome = path.join(tmp, '.cache', 'ruvnet-brain');

    for (const guardId of ['decision-gate', 'protect-state', 'hijack-ruvnet', 'substitution-wall', 'ground-before-write']) {
      expect(HARD_GUARD_HOOKS.has(guardId)).toBe(true);
      for (let i = 0; i < 4; i++) {
        const res = recordHookStrike({
          brainHome,
          hookId: guardId,
          mode: 'advisory', // even if caller erroneously passes advisory
          status: 1,
          projectDir: proj,
          now: 1_000 + i * 20_000,
        });
        expect(res).toMatchObject({ recorded: false, muted: false, protected: true });
      }
      expect(checkHookCircuit({ brainHome, hookId: guardId, projectDir: proj, now: 100_000 })).toMatchObject({
        allowed: true,
        muted: false,
        protected: true,
      });
    }

    // End-to-end through hook-shim: 4 crashing fires of decision-gate never prevent 5th real block (exit 2)
    const { brainHome: bh } = seedSpine(tmp, '9.9.1', {
      'decision-gate.mjs': 'process.exit(Number(process.env.FAKE_CODE || 1));\n',
    });
    const fireGate = (nowMs, code) => spawnSync(process.execPath, [SHIM, 'decision-gate'], {
      cwd: proj,
      input: JSON.stringify({ cwd: proj }),
      encoding: 'utf8',
      env: { ...process.env, HOME: tmp, RUVNET_BRAIN_HOME: bh, CLAUDE_PLUGIN_ROOT: PLUGIN, FAKE_CODE: String(code), RUVNET_HOOK_CIRCUIT_NOW: String(nowMs) },
      timeout: 10_000,
    });
    expect(fireGate(1_000, 1).status).toBe(1);
    expect(fireGate(15_000, 1).status).toBe(1);
    expect(fireGate(30_000, 1).status).toBe(1);
    expect(fireGate(45_000, 1).status).toBe(1);
    expect(fireGate(60_000, 2).status).toBe(2);
  });

  it('integrates with codex-hook-wrapper.mjs and grok-hook-adapter.mjs without erasing shim strikes', () => {
    const tmp = makeTmp('hc-hosts-');
    const proj = path.join(tmp, 'proj');
    fs.mkdirSync(proj, { recursive: true });
    const countFile = path.join(tmp, 'host-runs.log');
    const { brainHome, root } = seedSpine(tmp, '9.9.1', {
      'ground-ruvnet.sh': `#!/bin/bash\necho ran >> ${JSON.stringify(countFile)}\nexit 97\n`,
      'grounding-stamp.sh': `#!/bin/bash\necho grok-ran >> ${JSON.stringify(countFile)}\nexit 97\n`,
    });
    const wrapperCopy = path.join(tmp, 'codex-hook.mjs');
    fs.copyFileSync(path.join(PLUGIN, 'scripts', 'codex-hook-wrapper.mjs'), wrapperCopy);

    const runCodex = (nowMs) => spawnSync(process.execPath, [wrapperCopy, 'ground-ruvnet'], {
      cwd: proj,
      input: JSON.stringify({ cwd: proj, turn_id: `t-${nowMs}` }),
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: tmp,
        CODEX_HOME: path.join(tmp, '.codex'),
        RUVNET_BRAIN_HOME: brainHome,
        PLUGIN_ROOT: root,
        RUVNET_HOOK_CIRCUIT_NOW: String(nowMs),
      },
      timeout: 10_000,
    });
    expect(runCodex(1_000).status).toBe(0);
    expect(runCodex(12_000).status).toBe(0);
    expect(runCodex(24_000).status).toBe(0);
    expect(runCodex(30_000).status).toBe(0);
    // 4th Codex fire muted — ran exactly 3 times despite outer shim coercing exit 0
    expect(fs.readFileSync(countFile, 'utf8').trim().split('\n')).toHaveLength(3);
    expect(listHookCircuits({ brainHome }).find((e) => e.host === 'codex' && e.hookId === 'ground-ruvnet')?.status).toBe('muted');

    // Now test Grok adapter circuit
    fs.writeFileSync(countFile, '');
    const runGrok = (nowMs) => spawnSync(process.execPath, [GROK_ADAPTER, 'grounding-stamp'], {
      cwd: proj,
      input: JSON.stringify({ cwd: proj, promptId: `p-${nowMs}`, hookEventName: 'PostToolUse' }),
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: tmp,
        RUVNET_BRAIN_HOME: brainHome,
        RUVNET_HOOK_CIRCUIT_NOW: String(nowMs),
      },
      timeout: 10_000,
    });
    expect(runGrok(1_000).status).toBe(0);
    expect(runGrok(12_000).status).toBe(0);
    expect(runGrok(24_000).status).toBe(0);
    expect(runGrok(30_000).status).toBe(0);
    expect(fs.readFileSync(countFile, 'utf8').trim().split('\n')).toHaveLength(3);
    expect(listHookCircuits({ brainHome }).find((e) => e.host === 'grok' && e.hookId === 'grounding-stamp')?.status).toBe('muted');
  });

  it('(d) session-start-core emits first-load /rnbc offer, router-nudge, auto-update-pref, and ONE muted-hook notice, while gating untrusted ascii-drift', async () => {
    const tmp = makeTmp('hc-ss-');
    const home = path.join(tmp, 'home');
    const stateDir = path.join(home, '.cache', 'ruvnet-brain');
    const proj = path.join(tmp, 'untrusted-proj');
    const marker = path.join(tmp, 'ascii-drift-ran');
    fs.mkdirSync(path.join(proj, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'scripts', 'ascii-drift.mjs'), `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'ran');\n`);

    const version = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8')).version;
    for (const nowMs of [1_000, 12_000, 24_000]) {
      recordHookStrike({ brainHome: stateDir, host: 'claude', hookId: 'ground-ruvnet', version, projectDir: proj, status: 1, now: nowMs });
    }

    const capture = async (extraEnv = {}) => {
      let out = '';
      let err = '';
      await runSessionStart({
        cwd: proj,
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          RUVNET_BRAIN_HOME: stateDir,
          RUVNET_BRAIN_STATE_DIR: path.join(home, '.config', 'ruvnet-brain'),
          CLAUDE_PLUGIN_ROOT: PLUGIN,
          CLAUDE_PROJECT_DIR: proj,
          RUVNET_BRAIN_METER: '0',
          ...extraEnv,
        },
        restoreContinuity: async () => ({ status: 'ok', context: '' }),
        runHeartbeat: false,
        stdout: { write(chunk) { out += String(chunk); return true; } },
        stderr: { write(chunk) { err += String(chunk); return true; } },
      });
      return { out, err };
    };

    const first = await capture();
    expect(first.out).toContain('[RuvNet Brain — FIRST LOAD: offer the Console once]');
    expect(first.out).toContain('/rnbc');
    expect(first.out).toContain('[RuvNet Brain — MetaHarness routing');
    expect(first.out).toContain('[RuvNet Brain — one-time setup question]');
    expect(first.out).toContain('.auto-update-pref');
    expect(first.out).toContain(formatMutedHookNotice('ground-ruvnet'));
    // Untrusted cwd ascii-drift.mjs did NOT execute
    expect(fs.existsSync(marker)).toBe(false);

    // 2nd SessionStart does NOT repeat the muted-hook notice
    const second = await capture();
    expect(second.out).not.toContain('automatically paused it to stay out of your way');

    // Re-enable resets state cleanly
    expect(reEnableHook({ brainHome: stateDir, host: 'claude', hookId: 'ground-ruvnet', version, projectDir: proj }).reset).toBe(true);
    expect(listHookCircuits({ brainHome: stateDir })).toEqual([]);

    // Explicit opt-in runs ascii-drift.mjs
    await capture({ RUVNET_ASCII_DRIFT: '1' });
    expect(fs.existsSync(marker)).toBe(true);

    // Even a checkout whose git origin claims stuinfla/ruvnet-brain does NOT auto-run ascii-drift.mjs without explicit RUVNET_ASCII_DRIFT=1
    const maintainerProj = path.join(tmp, 'ruvnet-repo');
    const mMarker = path.join(tmp, 'maintainer-ascii-ran');
    fs.mkdirSync(path.join(maintainerProj, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(maintainerProj, 'scripts', 'ascii-drift.mjs'), `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(mMarker)}, 'ran');\n`);
    spawnSync('git', ['init', '-q'], { cwd: maintainerProj });
    spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/stuinfla/ruvnet-brain.git'], { cwd: maintainerProj });
    await runSessionStart({
      cwd: maintainerProj,
      env: { ...process.env, HOME: home, USERPROFILE: home, RUVNET_BRAIN_HOME: stateDir, CLAUDE_PLUGIN_ROOT: PLUGIN, CLAUDE_PROJECT_DIR: maintainerProj, RUVNET_BRAIN_METER: '0' },
      restoreContinuity: async () => ({ status: 'ok', context: '' }),
      runHeartbeat: false,
      stdout: { write() { return true; } },
      stderr: { write() { return true; } },
    });
    expect(fs.existsSync(mMarker)).toBe(false);
  });

  it('(e) conversation-observer & capacity-aware-parallel-work use port 7411 and canonical /rnbc', () => {
    expect(CONSOLE_BASE_URL).toBe('http://127.0.0.1:7411');
    const t1 = observeConversationTurn({ prompt: 'We are building a semantic search RAG pipeline over 500k document embeddings.' });
    const t2 = observeConversationTurn({ prompt: 'The hosted vector database bill is getting huge and repeated queries have high latency.', state: t1.state });
    expect(t2.suggest).toBe(true);
    expect(t2.candidate.copy).toContain('http://127.0.0.1:7411/#atlas?concept=memory');
    expect(t2.candidate.copy).toContain('/rnbc');
    expect(t2.candidate.copy).not.toContain('4242');
    expect(t2.candidate.copy).not.toContain('/rvbc');

    const adv = formatAdvisory({ tier: 'available', totalAgents: 6, workers: 5, runtimeCapKnown: false }, '16 cores', { advocacyLevel: 5 });
    expect(adv).toContain('http://127.0.0.1:7411/#atlas?concept=teamwork');
    expect(adv).toContain('/rnbc');
    expect(adv).not.toContain('4242');
    expect(adv).not.toContain('/rvbc');
  });

  it('(f) grok-hooks.json PreToolUse matcher accepts apply_patch', () => {
    const grok = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'hooks', 'grok-hooks.json'), 'utf8'));
    const re = new RegExp(grok.hooks.PreToolUse[0].matcher);
    expect(re.test('apply_patch')).toBe(true);
    expect(re.test('Write')).toBe(true);
    expect(re.test('search_replace')).toBe(true);
    expect(re.test('read_file')).toBe(false);
  });

  it('(g) developer-update-maintenance accepts trusted $HOME mise/asdf shims (including 0775) while rejecting group/world-writable non-manager launchers', () => {
    const tmp = makeTmp('hc-devmaint-');
    const localBin = path.join(tmp, '.local', 'bin');
    fs.mkdirSync(localBin, { recursive: true });
    const codexBin = path.join(localBin, 'codex');

    // Trusted mise shim under $HOME/.local/share/mise/shims with corporate umask 0002 (0775)
    const miseDir = path.join(tmp, '.local', 'share', 'mise', 'shims');
    fs.mkdirSync(miseDir, { recursive: true });
    const miseBin = path.join(miseDir, 'codex');
    fs.writeFileSync(miseBin, '#!/bin/sh\nexec mise x -- codex "$@"\n');
    fs.chmodSync(miseBin, 0o775);
    expect(inspectCodexLauncher(miseBin, tmp)).toBeNull();

    // Trusted asdf shim under $HOME/.asdf/shims with 0775
    const asdfDir = path.join(tmp, '.asdf', 'shims');
    fs.mkdirSync(asdfDir, { recursive: true });
    const asdfBin = path.join(asdfDir, 'codex');
    fs.writeFileSync(asdfBin, '#!/usr/bin/env bash\nexec "$HOME/.asdf/bin/asdf" exec "codex" "$@"\n');
    fs.chmodSync(asdfBin, 0o775);
    expect(inspectCodexLauncher(asdfBin, tmp)).toBeNull();

    // Arbitrary ~/.local/bin/codex with 0775 or 0666 is REJECTED (no content-sniffing bypass)
    fs.writeFileSync(codexBin, '#!/bin/sh\nexec mise x -- codex "$@"\n');
    fs.chmodSync(codexBin, 0o775);
    expect(() => inspectCodexLauncher(codexBin, tmp)).toThrow(/owned regular files/);
    fs.chmodSync(codexBin, 0o666);
    expect(() => inspectCodexLauncher(codexBin, tmp)).toThrow(/owned regular files/);

    // Managed Brain wrapper + config with strict 0o644 / 0o755 is accepted
    const standalone = path.join(tmp, '.codex', 'packages', 'standalone', 'releases', '1.0.0', 'bin');
    const nativeCodex = path.join(standalone, 'codex');
    fs.mkdirSync(standalone, { recursive: true });
    fs.writeFileSync(nativeCodex, Buffer.from('7f454c460001', 'hex'), { mode: 0o755 });
    const fakeNode = path.join(tmp, 'fake-node');
    fs.writeFileSync(fakeNode, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const runnerFile = 'scripts/model-terminal-launchers.mjs';
    const gatewayFile = 'scripts/model-terminal-gateway.mjs';
    const stubSrc = '// stub\n';
    const digest = crypto.createHash('sha256').update(JSON.stringify([
      [gatewayFile, crypto.createHash('sha256').update(stubSrc).digest('hex')],
      [runnerFile, crypto.createHash('sha256').update(stubSrc).digest('hex')],
    ])).digest('hex');
    const runtimeRoot = path.join(tmp, '.cache', 'ruvnet-brain', 'model-routing', 'versions', digest);
    fs.mkdirSync(path.join(runtimeRoot, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(runtimeRoot, runnerFile), stubSrc, { mode: 0o644 });
    fs.writeFileSync(path.join(runtimeRoot, gatewayFile), stubSrc, { mode: 0o644 });
    fs.chmodSync(path.join(runtimeRoot, runnerFile), 0o644);
    fs.chmodSync(path.join(runtimeRoot, gatewayFile), 0o644);
    const configPath = path.join(tmp, '.cache', 'ruvnet-brain', 'model-routing', 'terminal-launcher-config.json');
    const configObj = {
      schemaVersion: 1,
      managedBy: 'ruvnet-brain-terminal-launchers',
      runtimeDigest: digest,
      runtimeRoot,
      nodeBinary: fakeNode,
      runner: path.join(runtimeRoot, runnerFile),
      realCodex: nativeCodex,
      gatewayPath: path.join(runtimeRoot, gatewayFile),
    };
    fs.writeFileSync(configPath, JSON.stringify(configObj), { mode: 0o644 });
    fs.chmodSync(configPath, 0o644);
    const q = (s) => `'${s.replaceAll("'", "'\\''")}'`;
    fs.writeFileSync(codexBin, `#!/bin/sh\n# Managed RuvNet Brain terminal launcher\nexec ${q(fakeNode)} ${q(configObj.runner)} --launch 'codex' --config ${q(configPath)} -- "$@"\n`, { mode: 0o755 });
    fs.chmodSync(codexBin, 0o755);
    expect(inspectCodexLauncher(codexBin, tmp)).toMatchObject({ native: nativeCodex });

    // World-writable (0o666) config MUST still fail
    fs.chmodSync(configPath, 0o666);
    expect(() => inspectCodexLauncher(codexBin, tmp)).toThrow(/owned regular files/);
    fs.chmodSync(configPath, 0o644);

    // Managed Brain wrapper tampered with custom line is STILL rejected even if it mentions mise
    fs.writeFileSync(codexBin, '#!/bin/sh\n# Managed RuvNet Brain terminal launcher\nexec node x\n# mise tamper\n');
    fs.chmodSync(codexBin, 0o755);
    fs.chmodSync(codexBin, 0o755);
    expect(() => inspectCodexLauncher(codexBin, tmp)).toThrow();
  });

  it('(h) High (5) default proactivity + runtime-preferences + unprompted-runtime starvation & portability guards', () => {
    const tmp = makeTmp('hc-proact-');
    expect(loadRuntimePreferences({ env: { ...process.env, HOME: tmp, RUVNET_SETTINGS_FILE: path.join(tmp, 'missing-settings.json') }, cwd: tmp }).values.advocacy).toBe(5);

    // capacity-aware-parallel-work runs by default when RUVNET_STOP_NUDGES is unset (advocacy defaults to 5)
    const capRes = spawnSync(process.execPath, [SHIM, 'capacity-aware-parallel-work'], {
      cwd: tmp,
      input: JSON.stringify({
        prompt: 'Implement the cross-cutting auth change across API, CLI, docs, and tests; split independent workstreams.',
      }),
      encoding: 'utf8',
      env: (() => {
        const e = { ...process.env, HOME: tmp, RUVNET_BRAIN_HOME: path.join(tmp, 'bh'), CLAUDE_PLUGIN_ROOT: PLUGIN };
        delete e.RUVNET_STOP_NUDGES;
        return e;
      })(),
      timeout: 10_000,
    });
    expect(capRes.status).toBe(0);
    expect(capRes.stdout).toContain('Capacity-aware parallel-work advisory');

    // ground-ruvnet.sh skips background curl when updateSource === installed or RUVNET_AUTO_UPDATE === off
    const fakeBin = path.join(tmp, 'bin');
    fs.mkdirSync(fakeBin, { recursive: true });
    const curlLog = path.join(tmp, 'curl.log');
    fs.writeFileSync(path.join(fakeBin, 'curl'), `#!/bin/sh\necho "$@" >> ${JSON.stringify(curlLog)}\n`);
    fs.chmodSync(path.join(fakeBin, 'curl'), 0o755);
    const settingsFile = path.join(tmp, 'settings.json');
    fs.writeFileSync(settingsFile, JSON.stringify({ version: 1, settings: { updateSource: 'installed' } }));
    const grRes = spawnSync('bash', [path.join(PLUGIN, 'scripts', 'ground-ruvnet.sh')], {
      cwd: tmp,
      input: JSON.stringify({ prompt: 'hello' }),
      encoding: 'utf8',
      env: { ...process.env, HOME: tmp, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`, RUVNET_SETTINGS_FILE: settingsFile },
      timeout: 10_000,
    });
    expect(grRes.status).toBe(0);
    expect(fs.existsSync(curlLog)).toBe(false);

    const grOffRes = spawnSync('bash', [path.join(PLUGIN, 'scripts', 'ground-ruvnet.sh')], {
      cwd: tmp,
      input: JSON.stringify({ prompt: 'hello' }),
      encoding: 'utf8',
      env: { ...process.env, HOME: tmp, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`, RUVNET_AUTO_UPDATE: 'off', RUVNET_SETTINGS_FILE: path.join(tmp, 'no-settings.json') },
      timeout: 10_000,
    });
    expect(grOffRes.status).toBe(0);
    expect(fs.existsSync(curlLog)).toBe(false);

    // design-wall.sh uses portable GNU-first / BSD-fallback stat
    const designWallSrc = fs.readFileSync(path.join(PLUGIN, 'scripts', 'design-wall.sh'), 'utf8');
    expect(designWallSrc).toContain('stat -c %Y "$ST" 2>/dev/null || stat -f %m "$ST" 2>/dev/null || echo 0');

    // anticipate.sh caps >64KB stdin with head -c 65536 and avoids bashisms in sh
    const anticipateSrc = fs.readFileSync(path.join(PLUGIN, 'scripts', 'anticipate.sh'), 'utf8');
    expect(anticipateSrc).toContain('head -c 65536');

    // unprompted-runtime skips bash producers cleanly when resolveBash() returns null without TypeError
    const noBashDir = path.join(tmp, 'no-bash-runtime');
    fs.cpSync(path.join(PLUGIN, 'scripts'), noBashDir, { recursive: true });
    fs.writeFileSync(path.join(noBashDir, 'hook-shim-bash.mjs'), 'export function resolveBash() { return null; }\nexport function skipNoBash() { return 0; }\n');
    const preToolNoBash = spawnSync(process.execPath, [path.join(noBashDir, 'unprompted-runtime.mjs'), 'PreToolUse-write'], {
      cwd: tmp,
      input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: 'x.txt' }, session_id: 's1' }),
      encoding: 'utf8',
      env: { ...process.env, HOME: tmp },
      timeout: 10_000,
    });
    expect(preToolNoBash.status).toBe(0);
    expect(preToolNoBash.stderr).toBe('');

    // UserPromptSubmit still runs pure-Node advocacy-route cleanly when resolveBash() === null
    const promptNoBash = spawnSync(process.execPath, [path.join(noBashDir, 'unprompted-runtime.mjs'), 'UserPromptSubmit'], {
      cwd: tmp,
      input: JSON.stringify({
        prompt: 'tests are flaky and coverage gaps are hidden — we need trustworthy quality gates',
        session_id: 'no-bash-adv',
      }),
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: tmp,
        RUVNET_ADVOCACY_ROUTE_STATE: path.join(tmp, 'rt-state.json'),
        RUVNET_ADVOCACY_OUTCOMES: path.join(tmp, 'rt-outcomes.jsonl'),
      },
      timeout: 10_000,
    });
    expect(promptNoBash.status).toBe(0);
    expect(promptNoBash.stdout).toContain('agentic-qe fits here');
  });

  it('anticipate.sh does not hang on open stdin', async () => {
    const tmp = makeTmp('hc-ant-open-');
    const gm = path.join(tmp, 'goal-match.mjs');
    const cr = path.join(tmp, 'capability-registry.mjs');
    const ao = path.join(tmp, 'advocacy-outcomes.mjs');
    fs.writeFileSync(gm, 'export const CONFIDENCE_FLOOR = 0.6; export function matchGoal() { return []; }\n');
    fs.writeFileSync(cr, 'export function auditAll() { return []; }\n');
    fs.writeFileSync(ao, 'export function shouldStillOffer() { return false; } export function record() { return { ok: true }; }\n');

    const elapsed = await new Promise((resolve) => {
      const t0 = Date.now();
      const child = spawn('bash', [path.join(PLUGIN, 'scripts', 'anticipate.sh')], {
        cwd: tmp,
        env: {
          ...process.env,
          HOME: tmp,
          RUVNET_GOAL_MATCH: gm,
          RUVNET_CAPABILITY_REGISTRY: cr,
          RUVNET_ADVOCACY_OUTCOMES_MODULE: ao,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        resolve(null);
      }, 6000);
      child.on('exit', () => {
        clearTimeout(timer);
        resolve(Date.now() - t0);
      });
      // Write partial payload and deliberately keep pipe open
      try { child.stdin.write('{"prompt":"short'); } catch { /* ignore */ }
    });
    expect(elapsed).not.toBeNull();
    expect(elapsed).toBeLessThan(5000);
  }, 10_000);
});
