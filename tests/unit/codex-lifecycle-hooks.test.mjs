import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { continuityRegistrations } from '../../plugin/scripts/continuity-hook-policy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WRAPPER = path.join(ROOT, 'plugin', 'scripts', 'codex-hook-wrapper.mjs');
const ADAPTER = path.join(ROOT, 'plugin', 'scripts', 'codex-hook-adapter.mjs');
const HOOKS = path.join(ROOT, 'plugin', 'hooks', 'codex-hooks.json');
const CLAUDE_HOOKS = path.join(ROOT, 'plugin', 'hooks', 'hooks.json');
const MANIFEST = path.join(ROOT, 'plugin', '.codex-plugin', 'plugin.json');

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvnet-codex-hooks-'));
  const brain = path.join(home, '.cache', 'ruvnet-brain');
  fs.mkdirSync(path.join(brain, 'versions'), { recursive: true });
  return { home, brain };
}

process.env.RUVNET_BRAIN_IMPORT_ONLY = '1';
const { serverDependencies } = await import(new URL('../../bin/install.mjs', import.meta.url).href);

function installSessionBudget(scripts) {
  fs.copyFileSync(path.join(ROOT, 'plugin/scripts/session-start-budget.mjs'), path.join(scripts, 'session-start-budget.mjs'));
  const hooks = path.join(scripts, '..', 'hooks'); fs.mkdirSync(hooks, { recursive: true });
  fs.copyFileSync(CLAUDE_HOOKS, path.join(hooks, 'hooks.json'));
  fs.copyFileSync(HOOKS, path.join(hooks, 'codex-hooks.json'));
}

function installShimDependencies(scripts) {
  for (const dep of serverDependencies(path.join(ROOT, 'plugin/scripts/hook-shim.mjs'))) {
    const target = path.resolve(scripts, dep.spec);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(dep.from, target);
  }
}

function installGeneration(brain, version, shimSource) {
  const scripts = path.join(brain, 'versions', version, 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  installSessionBudget(scripts);
  // Same rule as every other isolated-copy fixture: carry the adapter's REAL imports, derived.
  fs.copyFileSync(ADAPTER, path.join(scripts, 'codex-hook-adapter.mjs'));
  for (const dep of serverDependencies(ADAPTER)) {
    const target = path.resolve(scripts, dep.spec);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try { fs.copyFileSync(dep.from, target); } catch { /* a generation fixture may stub it instead */ }
  }
  fs.writeFileSync(path.join(scripts, 'hook-shim.mjs'), shimSource);
  fs.writeFileSync(path.join(brain, 'active.json'), JSON.stringify({
    generation: version,
    version,
    codeRoot: `versions/${version}`,
  }));
}

function installGroundingGeneration(brain, version) {
  const scripts = path.join(brain, 'versions', version, 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  installSessionBudget(scripts);
  for (const file of [
    'codex-hook-adapter.mjs',
    'codex-hook-events.mjs',
    'development-maintenance.mjs',
    'hook-shim.mjs',
    'hook-shim-bash.mjs',
    'ground-before-write.sh',
    'grounding-substance.mjs',
    'hook-input.mjs',
  ]) {
    fs.copyFileSync(path.join(ROOT, 'plugin', 'scripts', file), path.join(scripts, file));
  }
  installShimDependencies(scripts);
  fs.writeFileSync(path.join(brain, 'active.json'), JSON.stringify({
    generation: version,
    version,
    codeRoot: `versions/${version}`,
  }));
}

function installInterfaceGeneration(brain, version) {
  const scripts = path.join(brain, 'versions', version, 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  installSessionBudget(scripts);
  for (const file of [
    'codex-hook-adapter.mjs',
    'codex-hook-events.mjs',
    'development-maintenance.mjs',
    'hook-shim.mjs',
    'hook-shim-bash.mjs',
    'verify-interface.sh',
    'hook-input.mjs',
    'gate-receipt.sh',
  ]) {
    fs.copyFileSync(path.join(ROOT, 'plugin', 'scripts', file), path.join(scripts, file));
  }
  installShimDependencies(scripts);
  fs.writeFileSync(path.join(brain, 'active.json'), JSON.stringify({
    generation: version,
    version,
    codeRoot: `versions/${version}`,
  }));
}

function fire(home, id, payload, extraEnv = {}) {
  return spawnSync(process.execPath, [WRAPPER, id], {
    cwd: ROOT,
    // os.homedir() follows USERPROFILE on Windows, so HOME alone does not isolate the wrapper there.
    // The explicit product override is the portable contract and prevents a CI runner's real
    // preinstalled generation from leaking onboarding/health output into these fixture assertions.
    env: { ...process.env, HOME: home, RUVNET_BRAIN_HOME: path.join(home, '.cache', 'ruvnet-brain'), ...extraEnv },
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 4_000,
  });
}

function manifestHandlers() {
  const hooks = JSON.parse(fs.readFileSync(HOOKS, 'utf8')).hooks;
  return Object.entries(hooks).flatMap(([event, groups]) => groups.flatMap((group) =>
    group.hooks.map((hook) => ({ event, ...hook }))));
}

describe('continuity-only Codex lifecycle packaging', () => {
  it('keeps canonical host pointers while both shipped registries carry only continuity', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
    const codex = JSON.parse(fs.readFileSync(HOOKS, 'utf8'));
    const claude = JSON.parse(fs.readFileSync(CLAUDE_HOOKS, 'utf8'));
    const project = JSON.parse(fs.readFileSync(path.join(ROOT, '.codex', 'hooks.json'), 'utf8'));

    expect(manifest.hooks).toBe('./hooks/codex-hooks.json');
    expect(manifest.mcpServers).toBe('./.mcp.json');
    expect(Object.keys(codex.hooks).sort()).toEqual([...new Set(continuityRegistrations('codex').map((s) => s.event))].sort());
    expect(Object.keys(claude.hooks).sort()).toEqual([...new Set(continuityRegistrations('claude').map((s) => s.event))].sort());
    expect(JSON.stringify(codex.hooks)).toContain('session-start');
    expect(JSON.stringify(codex.hooks)).toContain('continuation-gate');
    expect(project.hooks).toEqual({});
  });

  it('retains the adapter implementation and exposes exactly the declared Codex handlers', () => {
    expect(fs.existsSync(WRAPPER)).toBe(true);
    expect(fs.existsSync(ADAPTER)).toBe(true);
    expect(manifestHandlers().map((h) => h.command).join('\n')).toMatch(/session-start/);
    expect(manifestHandlers().map((h) => h.command).join('\n')).toMatch(/continuation-gate/);
    expect(manifestHandlers().map((h) => h.command).join('\n')).toMatch(/session-snapshot.*SessionEnd/);
    expect(manifestHandlers()).toHaveLength(continuityRegistrations('codex').length);
  });
});

describe('Codex lifecycle adapter', () => {
  it('fails open and reports restoration unknown when a SessionStart adapter crashes', () => {
    const { home, brain } = fixture();
    const scripts = path.join(brain, 'versions', 'v1', 'scripts');
    fs.mkdirSync(scripts, { recursive: true });
    installSessionBudget(scripts);
    fs.writeFileSync(path.join(scripts, 'codex-hook-adapter.mjs'), 'process.stderr.write("adapter exploded"); process.exit(1);');
    fs.writeFileSync(path.join(brain, 'active.json'), JSON.stringify({ version: 'v1', codeRoot: 'versions/v1' }));

    const result = fire(home, 'session-start', { hook_event_name: 'SessionStart', cwd: ROOT });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('SessionStart did not complete inside its host deadline');
    expect(result.stderr).toContain('no restoration success is claimed');
  });

  it('times out a hung SessionStart adapter inside the host deadline and reports restoration unknown', () => {
    const { home, brain } = fixture();
    const scripts = path.join(brain, 'versions', 'v1', 'scripts');
    fs.mkdirSync(scripts, { recursive: true });
    installSessionBudget(scripts);
    fs.writeFileSync(path.join(scripts, 'codex-hook-adapter.mjs'), 'setInterval(() => {}, 1000);');
    fs.writeFileSync(path.join(brain, 'active.json'), JSON.stringify({ version: 'v1', codeRoot: 'versions/v1' }));
    const started = Date.now();

    const result = fire(home, 'session-start', { hook_event_name: 'SessionStart', cwd: ROOT }, {
      RUVNET_CODEX_HOOK_TIMEOUT_MS: '75',
    });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('SessionStart did not complete inside its host deadline');
    expect(result.stderr).toContain('no restoration success is claimed');
  });

  it('preserves an intentional blocking exit 2 while failing other wrapper errors open', () => {
    const { home, brain } = fixture();
    installGeneration(brain, 'v1', 'process.stderr.write("policy refusal"); process.exit(2);');

    const blocked = fire(home, 'ground-before-write', { hook_event_name: 'PreToolUse', cwd: ROOT });
    expect(blocked.status).toBe(2);
    expect(blocked.stdout).toBe('');
    expect(blocked.stderr).toBe('policy refusal');

    const advisory = fire(home, 'verify-interface', { hook_event_name: 'PreToolUse', cwd: ROOT });
    expect(advisory.status).toBe(0);
    expect(advisory.stdout).toBe('');
    expect(advisory.stderr).toBe('');
  });

  it('wraps bracket-prefixed SessionStart text in the exact Codex context envelope', () => {
    const { home, brain } = fixture();
    installGeneration(brain, 'v1', 'process.stdin.resume(); process.stdin.on("end",()=>process.stdout.write("[RuvNet Brain start]"));');

    const result = fire(home, 'session-start', {
      session_id: 'codex-a',
      hook_event_name: 'SessionStart',
      source: 'startup',
      cwd: ROOT,
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: '[RuvNet Brain start]',
      },
    });
  });

  it('maps Codex PLUGIN_ROOT to the Claude-compatible variable used by shared hooks', () => {
    const { home, brain } = fixture();
    installGeneration(
      brain,
      'v1',
      'process.stdin.resume(); process.stdin.on("end",()=>process.stdout.write(process.env.CLAUDE_PLUGIN_ROOT || "missing"));',
    );
    const pluginRoot = path.join(home, '.codex', 'plugins', 'ruvnet-brain');

    const result = fire(home, 'session-start', {
      session_id: 'codex-plugin-root',
      hook_event_name: 'SessionStart',
      source: 'startup',
      cwd: ROOT,
    }, { PLUGIN_ROOT: pluginRoot });

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: pluginRoot,
      },
    });
  });

  it('translates the Claude Stop continuation envelope into Codex block plus reason', () => {
    const { home, brain } = fixture();
    installGeneration(
      brain,
      'v1',
      'process.stdin.resume(); process.stdin.on("end",()=>process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"Stop",additionalContext:"Finish the open work."}})));',
    );

    const result = fire(home, 'continuation-gate', {
      session_id: 'codex-stop',
      turn_id: 'turn-1',
      hook_event_name: 'Stop',
      stop_hook_active: false,
      last_assistant_message: 'Done.',
      cwd: ROOT,
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual({
      decision: 'block',
      reason: 'Finish the open work.',
    });
  });

  it('wraps bracket-prefixed UserPromptSubmit text as valid Codex JSON', () => {
    const { home, brain } = fixture();
    installGeneration(brain, 'v1', 'process.stdin.resume(); process.stdin.on("end",()=>process.stdout.write("[RuvNet Brain grounding] use RVF"));');

    const result = fire(home, 'ground-ruvnet', {
      session_id: 'codex-prompt',
      turn_id: 'turn-2',
      hook_event_name: 'UserPromptSubmit',
      prompt: 'How should vectors be stored?',
      cwd: ROOT,
    });

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        additionalContext: '[RuvNet Brain grounding] use RVF',
      },
    });
  });

  it('normalizes apply_patch into the shared Edit contract without losing patch bytes', () => {
    const { home, brain } = fixture();
    installGeneration(
      brain,
      'v1',
      'let raw=""; process.stdin.on("data",c=>raw+=c); process.stdin.on("end",()=>process.stdout.write(raw));',
    );
    const patch = '*** Begin Patch\n*** Update File: /tmp/project/src/rvf.ts\n@@\n-old\n+new\n*** End Patch\n';

    const result = fire(home, 'ground-before-write', {
      session_id: 'codex-patch',
      turn_id: 'turn-patch',
      hook_event_name: 'PreToolUse',
      tool_name: 'apply_patch',
      tool_input: { command: patch },
      cwd: '/tmp/project',
    });
    const normalized = JSON.parse(result.stdout);

    expect(result.status).toBe(0);
    expect(normalized.tool_name).toBe('Edit');
    expect(normalized.tool_input.file_path).toBe('/tmp/project/src/rvf.ts');
    expect(normalized.tool_input.new_string).toBe(patch);
  });

  it.each(['exec_command', 'functions.exec_command', 'functions__exec_command'])(
    'normalizes %s into the shared Bash contract without losing Codex fields',
    (toolName) => {
      const { home, brain } = fixture();
      installGeneration(
        brain,
        'v1',
        'let raw=""; process.stdin.on("data",c=>raw+=c); process.stdin.on("end",()=>process.stdout.write(raw));',
      );
      const command = 'ruflo memory search "the prior decision" --limit 10';

      const result = fire(home, 'verify-interface', {
        session_id: 'codex-exec',
        turn_id: 'turn-exec',
        hook_event_name: 'PreToolUse',
        tool_name: toolName,
        tool_input: {
          cmd: command,
          justification: 'Recall project memory before deciding',
        },
        cwd: ROOT,
      });
      const normalized = JSON.parse(result.stdout);

      expect(result.status).toBe(0);
      expect(normalized.tool_name).toBe('Bash');
      expect(normalized.tool_input.command).toBe(command);
      expect(normalized.tool_input.cmd).toBe(command);
      expect(normalized.tool_input.justification).toBe('Recall project memory before deciding');
    },
  );

  it('advises without blocking an unverified Ruflo command through the real Codex exec_command boundary', () => {
    const { home, brain } = fixture();
    installInterfaceGeneration(brain, 'v1');
    const profile = path.join(home, '.claude', 'model-router', 'profile.json');
    fs.mkdirSync(path.dirname(profile), { recursive: true });
    fs.writeFileSync(profile, '{}');

    const result = fire(home, 'verify-interface', {
      session_id: 'codex-interface-wall',
      turn_id: 'turn-interface-wall',
      hook_event_name: 'PreToolUse',
      tool_name: 'exec_command',
      tool_input: {
        cmd: 'ruflo memory search "the prior decision" --limit 10',
      },
      cwd: ROOT,
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('ruvnet_cli_help');
    expect(result.stdout).toContain('ruvnet_cli_run');
  });

  it('blocks the founding remote-import contradiction through the installed Codex boundary', () => {
    const { home, brain } = fixture();
    installGroundingGeneration(brain, 'v1');
    const project = path.join(home, 'project');
    const profile = path.join(home, '.claude', 'model-router', 'profile.json');
    const evidence = path.join(home, 'evidence.jsonl');
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    fs.mkdirSync(path.dirname(profile), { recursive: true });
    fs.mkdirSync(path.join(brain, 'grounded'), { recursive: true });
    fs.writeFileSync(profile, '{}');
    fs.writeFileSync(path.join(brain, 'grounded', 'rvf'), '');
    fs.writeFileSync(path.join(brain, 'grounded', 'ruvector'), '');
    fs.writeFileSync(evidence, `${JSON.stringify({
      v: 1,
      ts: new Date().toISOString(),
      query: 'rvf browser local',
      sources: [{
        repo: 'ruvector',
        path: 'examples/rvf/scripts/rvf-browser.html',
        packages: [{
          name: '@ruvector/rvf-wasm',
          install: 'npm install @ruvector/rvf-wasm',
          manager: 'npm',
        }],
        posture: ['No backend required.', 'entirely in the browser'],
        enforceable: true,
      }],
    })}\n`);
    const target = path.join(project, 'src', 'rvf.ts');
    const patch = `*** Begin Patch
*** Add File: ${target}
+import { RvfDatabase } from "https://esm.sh/@ruvector/rvf-wasm";
*** End Patch
`;

    const result = fire(home, 'ground-before-write', {
      session_id: 'codex-fourth-wall',
      turn_id: 'turn-fourth-wall',
      hook_event_name: 'PreToolUse',
      tool_name: 'apply_patch',
      tool_input: { command: patch },
      cwd: project,
    }, {
      MODEL_ROUTER_PROFILE: profile,
      RUVNET_EVIDENCE_FILE: evidence,
      RUVNET_BRAIN_STATE_DIR: path.join(home, 'brain-state'),
    });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('GROUNDING-NET (D1)');
    expect(result.stderr).toContain('ruvector/examples/rvf/scripts/rvf-browser.html');
    expect(result.stderr).toContain('npm install @ruvector/rvf-wasm');
    expect(result.stderr).toContain('https://esm.sh/@ruvector/rvf-wasm');
  });

  it('normalizes spawn_agent into the shared Agent routing contract', () => {
    const { home, brain } = fixture();
    installGeneration(
      brain,
      'v1',
      'let raw=""; process.stdin.on("data",c=>raw+=c); process.stdin.on("end",()=>process.stdout.write(raw));',
    );

    const result = fire(home, 'route-dispatch', {
      session_id: 'codex-agent',
      turn_id: 'turn-agent',
      hook_event_name: 'PreToolUse',
      tool_name: 'spawn_agent',
      tool_input: {
        message: 'Review the storage boundary',
        agent_type: 'system-architect',
        task_name: 'storage_review',
      },
      cwd: ROOT,
    });
    const normalized = JSON.parse(result.stdout);

    expect(result.status).toBe(0);
    expect(normalized.tool_name).toBe('Agent');
    expect(normalized.tool_input.description).toBe('Review the storage boundary');
    expect(normalized.tool_input.subagent_type).toBe('system-architect');
  });

  it('resolves the active generation on every invocation after the old one is removed', () => {
    const { home, brain } = fixture();
    installGeneration(brain, 'v1', 'process.stdin.resume(); process.stdin.on("end",()=>process.stdout.write("generation one"));');
    expect(JSON.parse(fire(home, 'session-start', {
      session_id: 'codex-upgrade',
      hook_event_name: 'SessionStart',
      source: 'startup',
      cwd: ROOT,
    }).stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: 'generation one',
      },
    });

    installGeneration(brain, 'v2', 'process.stdin.resume(); process.stdin.on("end",()=>process.stdout.write("generation two"));');
    fs.rmSync(path.join(brain, 'versions', 'v1'), { recursive: true });

    const result = fire(home, 'session-start', {
      session_id: 'codex-upgrade',
      hook_event_name: 'SessionStart',
      source: 'resume',
      cwd: ROOT,
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: 'generation two',
      },
    });
  });
});

describe('Codex hook wrapper stdin framing (#525) and budget routing (#513)', () => {
  function installEchoAdapter(brain, version = 'v1') {
    const scripts = path.join(brain, 'versions', version, 'scripts');
    fs.mkdirSync(scripts, { recursive: true });
    installSessionBudget(scripts);
    fs.writeFileSync(path.join(scripts, 'codex-hook-adapter.mjs'), [
      'import fs from "node:fs";',
      'const raw = fs.readFileSync(0);',
      'const text = raw.toString("utf8");',
      'let valid = false; let parsed = null;',
      'try { parsed = JSON.parse(text); valid = true; } catch {}',
      'process.stdout.write(JSON.stringify({ bytes: raw.length, valid, padLen: parsed?.pad?.length ?? null, budget: process.env.RUVNET_CODEX_BUDGET_MS ?? null }));',
    ].join('\n'));
    fs.writeFileSync(path.join(brain, 'active.json'), JSON.stringify({ generation: version, version, codeRoot: `versions/${version}` }));
  }

  function spawnChunkedWrapper(home, brain, hookArgs, payloadBuf, { chunkSize = 4096, intervalMs = 25, closeEof = true } = {}) {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [WRAPPER, ...hookArgs], {
        cwd: ROOT,
        env: { ...process.env, HOME: home, RUVNET_BRAIN_HOME: brain },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdin.on('error', () => {});
      child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
      child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
      child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
      let offset = 0;
      const sendNext = () => {
        if (child.stdin.destroyed || !child.stdin.writable) return;
        if (offset >= payloadBuf.length) {
          if (closeEof) child.stdin.end();
          return;
        }
        const slice = payloadBuf.subarray(offset, offset + chunkSize);
        offset += slice.length;
        child.stdin.write(slice);
        setTimeout(sendNext, intervalMs);
      };
      sendNext();
    });
  }

  it.each([true, false])('reads a 12,012-byte JSON payload split across 4,096-byte chunks at 25ms intervals without duplicating bytes (closeEof=%s)', async (closeEof) => {
    const { home, brain } = fixture();
    try {
      installEchoAdapter(brain);
      const base = JSON.stringify({ cwd: ROOT, hook_event_name: 'PostToolUse', pad: '' });
      const padLen = 12012 - Buffer.byteLength(base, 'utf8');
      const payload = Buffer.from(JSON.stringify({ cwd: ROOT, hook_event_name: 'PostToolUse', pad: 'x'.repeat(padLen) }), 'utf8');
      expect(payload.length).toBe(12012);
      const res = await spawnChunkedWrapper(home, brain, ['grounding-stamp'], payload, { chunkSize: 4096, intervalMs: 25, closeEof });
      expect(res.status, res.stderr).toBe(0);
      expect(JSON.parse(res.stdout)).toMatchObject({ bytes: 12012, valid: true, padLen });
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  }, 15_000);

  it('reassembles split multibyte UTF-8 (11,412 bytes in 4,097-byte chunks) intact without corruption', async () => {
    const { home, brain } = fixture();
    try {
      installEchoAdapter(brain);
      const prefix = JSON.stringify({ cwd: ROOT, hook_event_name: 'PostToolUse', pad: '' });
      const unit = 'é漢😀'; // 2 + 3 + 4 = 9 bytes
      const remain = 11412 - Buffer.byteLength(prefix, 'utf8');
      const count = Math.floor(remain / Buffer.byteLength(unit, 'utf8'));
      const exactPad = unit.repeat(count) + 'a'.repeat(remain - count * Buffer.byteLength(unit, 'utf8'));
      const payload = Buffer.from(JSON.stringify({ cwd: ROOT, hook_event_name: 'PostToolUse', pad: exactPad }), 'utf8');
      expect(payload.length).toBe(11412);
      const res = await spawnChunkedWrapper(home, brain, ['grounding-stamp'], payload, { chunkSize: 4097, intervalMs: 25, closeEof: true });
      expect(res.status, res.stderr).toBe(0);
      expect(JSON.parse(res.stdout)).toMatchObject({ bytes: 11412, valid: true, padLen: exactPad.length });
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  }, 15_000);

  it('handles empty EOF cleanly', async () => {
    const { home, brain } = fixture();
    try {
      installEchoAdapter(brain);
      const res = await spawnChunkedWrapper(home, brain, ['grounding-stamp'], Buffer.alloc(0), { closeEof: true });
      expect(res.status, res.stderr).toBe(0);
      expect(JSON.parse(res.stdout)).toMatchObject({ bytes: 0, valid: false });
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  }, 10_000);

  it('resolves stalled incomplete JSON at the 250ms hardDeadline without hanging', async () => {
    const { home, brain } = fixture();
    try {
      installEchoAdapter(brain);
      const partial = Buffer.from('{"cwd":' + JSON.stringify(ROOT) + ',"pad":"' + 'z'.repeat(100), 'utf8');
      const t0 = Date.now();
      const res = await new Promise((resolve) => {
        const child = spawn(process.execPath, [WRAPPER, 'grounding-stamp'], {
          cwd: ROOT,
          env: { ...process.env, HOME: home, RUVNET_BRAIN_HOME: brain },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stdout = ''; let stderr = '';
        child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
        child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
        child.on('close', (status) => resolve({ status, stdout, stderr, ms: Date.now() - t0 }));
        child.stdin.write(partial.subarray(0, 40));
        const iv = setInterval(() => {
          if (!child.stdin.writableEnded) child.stdin.write('a');
        }, 60);
        child.once('close', () => clearInterval(iv));
      });
      expect(res.status, res.stderr).toBe(0);
      expect(res.ms).toBeLessThan(1_500);
      expect(JSON.parse(res.stdout).valid).toBe(false);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  }, 10_000);

  it('caps stdin at 1 MiB (1048576 bytes) for oversized payloads', async () => {
    const { home, brain } = fixture();
    try {
      installEchoAdapter(brain);
      const payload = Buffer.from(JSON.stringify({ cwd: ROOT, pad: 'p'.repeat(1_200_000) }), 'utf8');
      const res = await spawnChunkedWrapper(home, brain, ['grounding-stamp'], payload, { chunkSize: 65536, intervalMs: 5, closeEof: true });
      expect(res.status, res.stderr).toBe(0);
      expect(JSON.parse(res.stdout)).toMatchObject({ bytes: 1048576, valid: false });
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  }, 15_000);

  it('end-to-end: chunked >12 KB search_ruvnet payload through codex-hook-wrapper grounding-stamp renews grounding stamp', async () => {
    const { home, brain } = fixture();
    try {
      fs.cpSync(path.join(ROOT, 'plugin'), path.join(brain, 'versions', 'v1'), { recursive: true });
      fs.writeFileSync(path.join(brain, 'active.json'), JSON.stringify({ generation: 'v1', version: 'v1', codeRoot: 'versions/v1' }));

      const answerText = `Searched 3 RuvNet repos (agentdb).\n#1  repo=agentdb\n${'x'.repeat(12_000)}`;
      const payload = Buffer.from(JSON.stringify({
        cwd: ROOT,
        session_id: 'codex-chunk-stamp',
        hook_event_name: 'PostToolUse',
        tool_name: 'mcp__ruvnet_brain__search_ruvnet',
        tool_input: { query: 'agentdb memory store' },
        tool_response: { content: [{ type: 'text', text: answerText }] },
      }), 'utf8');
      expect(payload.length).toBeGreaterThan(12_000);
      const res = await spawnChunkedWrapper(home, brain, ['grounding-stamp'], payload, { chunkSize: 4096, intervalMs: 25, closeEof: true });
      expect(res.status, res.stderr).toBe(0);
      const stamp = path.join(home, '.cache', 'ruvnet-brain', 'grounded', 'agentdb');
      expect(fs.existsSync(stamp), 'chunked >12 KB search_ruvnet must mint agentdb stamp').toBe(true);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  }, 20_000);

  it.each([
    ['Stop', '8500'],
    ['PreCompact', '8500'],
    ['PostToolUse', '8500'],
    ['SessionEnd', '2200'],
  ])('ISSUE #513: timeoutFor gives session-snapshot on %s RUVNET_CODEX_BUDGET_MS=%s', (event, expectedBudget) => {
    const { home, brain } = fixture();
    try {
      installEchoAdapter(brain);
      const r = spawnSync(process.execPath, [WRAPPER, 'session-snapshot', event], {
        cwd: ROOT,
        env: { ...process.env, HOME: home, RUVNET_BRAIN_HOME: brain },
        input: JSON.stringify({ cwd: ROOT, hook_event_name: event }),
        encoding: 'utf8',
        timeout: 4_000,
      });
      expect(r.status, r.stderr).toBe(0);
      expect(JSON.parse(r.stdout).budget).toBe(expectedBudget);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('ISSUE #513: explicit RUVNET_CODEX_HOOK_TIMEOUT_MS override wins over session-snapshot budgets', () => {
    const { home, brain } = fixture();
    try {
      installEchoAdapter(brain);
      for (const event of ['Stop', 'SessionEnd']) {
        const r = spawnSync(process.execPath, [WRAPPER, 'session-snapshot', event], {
          cwd: ROOT,
          env: { ...process.env, HOME: home, RUVNET_BRAIN_HOME: brain, RUVNET_CODEX_HOOK_TIMEOUT_MS: '1234' },
          input: JSON.stringify({ cwd: ROOT, hook_event_name: event }),
          encoding: 'utf8',
          timeout: 4_000,
        });
        expect(r.status, r.stderr).toBe(0);
        expect(JSON.parse(r.stdout).budget).toBe('1234'); // sync-version-ignore: synthetic budget fixture value
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
