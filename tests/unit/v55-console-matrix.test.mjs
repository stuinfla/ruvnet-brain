// v55-console-matrix.test.mjs — real HTTP end-to-end parameter matrix, enterprise policy lock,
// CSRF/token enforcement, and legacy-to-hosted upgrade migration verification.

import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveCorpusModeForInstall, parseInstallFlags } from '../../bin/install.mjs';
import { loadEffectiveSettings } from '../../plugin/scripts/user-settings.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONSOLE_MJS = path.join(REPO, 'scripts/onboarding-console.mjs');
const APP_JS = path.join(REPO, 'console/app.js');
const DECK_JS = path.join(REPO, 'console/command-deck.js');

const cleanupFns = [];

afterEach(async () => {
  while (cleanupFns.length) {
    const fn = cleanupFns.pop();
    try { await fn(); } catch { /* best-effort cleanup */ }
  }
});

function makeTempFixture(prefix = 'v55-console-matrix-') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const projectDir = path.join(root, 'workspace');
  fs.mkdirSync(projectDir, { recursive: true });
  const settingsFile = path.join(root, '.config', 'ruvnet-brain', 'settings.json');
  const policyFile = path.join(root, 'etc-ruvnet-brain', 'policy.json');
  cleanupFns.push(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, projectDir, settingsFile, policyFile };
}

async function bootIsolatedConsole({ home, cwd, settingsFile, policyFile }) {
  const runner = `
    const m = await import(${JSON.stringify(pathToFileURL(CONSOLE_MJS).href)});
    m.gatherState(${JSON.stringify(cwd)}, { fleet: false });
    const server = m.startServer({ port: 0, open: false, cwd: ${JSON.stringify(cwd)} });
    server.once('listening', () => {
      const addr = server.address();
      process.stdout.write('READY:' + JSON.stringify({ port: addr.port }) + '\\n');
    });
    process.on('SIGTERM', () => {
      server.close(() => process.exit(0));
    });
  `;

  const child = spawn(process.execPath, ['--input-type=module', '-e', runner], {
    cwd,
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      RUVNET_SETTINGS_FILE: settingsFile,
      RUVNET_ENTERPRISE_POLICY_FILE: policyFile,
      CONSOLE_PORT: '0',
      RUVNET_CONSOLE_DISABLE_BACKGROUND_REFRESH: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  cleanupFns.push(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch {}
          resolve();
        }, 3000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
  });

  let stdout = '';
  let stderr = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Console failed to boot within 30s\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    }, 30_000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      const match = /READY:(\{[^\n]+\})/.exec(stdout);
      if (match) {
        clearTimeout(timer);
        resolve(JSON.parse(match[1]).port);
      }
    });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Console exited early (${code})\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    });
  });

  const baseUrl = `http://127.0.0.1:${port}`;

  async function getState() {
    const res = await fetch(`${baseUrl}/api/state`);
    expect(res.status).toBe(200);
    return res.json();
  }

  async function postJson(endpoint, payload, { token, origin = baseUrl, extraHeaders = {} } = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...extraHeaders,
    };
    if (origin !== null) headers.Origin = origin;
    if (token) headers['X-Console-Token'] = token;
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    return { status: res.status, data };
  }

  return { port, baseUrl, getState, postJson };
}

describe('v5.5 Console real HTTP parameter matrix', () => {
  it('round-trips advocacy, corpusMode, advisorMode, and updatePolicy through real HTTP POST + GET /api/state reload', async () => {
    const { root, projectDir, settingsFile, policyFile } = makeTempFixture('v55-matrix-http-');
    const srv = await bootIsolatedConsole({
      home: root,
      cwd: projectDir,
      settingsFile,
      policyFile,
    });

    const initial = await srv.getState();
    const token = initial.token;
    expect(typeof token).toBe('string');
    expect(token.length).toBeGreaterThan(8);
    expect(initial.sections.enterprisePolicy).toMatchObject({
      present: false,
      failClosed: false,
      lockedKeys: [],
      policy: {},
    });

    // 1. advocacy: 1 (Off) -> 3 (Low) -> 5 (High)
    for (const level of [1, 3, 5]) {
      const { status, data } = await srv.postJson('/api/save-advocacy', { values: { advocacy: level } }, { token });
      expect(status).toBe(200);
      expect(data.ok).toBe(true);
      expect(data.values.advocacy).toBe(level);

      const reloaded = await srv.getState();
      expect(reloaded.sections.userSettings.values.advocacy).toBe(level);
      expect(reloaded.sections.userSettings.effectiveValues.advocacy).toBe(level);
      const onDisk = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      expect(onDisk.settings.advocacy).toBe(level);
    }

    // 2. corpusMode: local -> hosted-explicit-only -> hosted -> local
    for (const mode of ['local', 'hosted-explicit-only', 'hosted', 'local']) {
      const { status, data } = await srv.postJson('/api/save-user-settings', { values: { corpusMode: mode } }, { token });
      expect(status).toBe(200);
      expect(data.ok).toBe(true);
      expect(data.values.corpusMode).toBe(mode);

      const reloaded = await srv.getState();
      expect(reloaded.sections.userSettings.v55Values.corpusMode).toBe(mode);
      expect(reloaded.sections.userSettings.effectiveValues.corpusMode).toBe(mode);
      const onDisk = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      expect(onDisk.settings.corpusMode).toBe(mode);
    }

    // 3. advisorMode: full -> read-only -> full
    for (const mode of ['full', 'read-only', 'full']) {
      const { status, data } = await srv.postJson('/api/save-user-settings', { values: { advisorMode: mode } }, { token });
      expect(status).toBe(200);
      expect(data.ok).toBe(true);
      expect(data.values.advisorMode).toBe(mode);

      const reloaded = await srv.getState();
      expect(reloaded.sections.userSettings.v55Values.advisorMode).toBe(mode);
      expect(reloaded.sections.userSettings.effectiveValues.advisorMode).toBe(mode);
      const onDisk = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      expect(onDisk.settings.advisorMode).toBe(mode);
    }

    // 4. updatePolicy: auto-github-signed -> manual -> auto-github-signed
    for (const policy of ['auto-github-signed', 'manual', 'auto-github-signed']) {
      const { status, data } = await srv.postJson('/api/save-user-settings', { values: { updatePolicy: policy } }, { token });
      expect(status).toBe(200);
      expect(data.ok).toBe(true);
      expect(data.values.updatePolicy).toBe(policy);

      const reloaded = await srv.getState();
      expect(reloaded.sections.userSettings.v55Values.updatePolicy).toBe(policy);
      expect(reloaded.sections.userSettings.effectiveValues.updatePolicy).toBe(policy);
      const onDisk = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      expect(onDisk.settings.updatePolicy).toBe(policy);
    }

    // 5. CSRF & token guardrails remain enforced on /api/save-user-settings
    const noToken = await srv.postJson('/api/save-user-settings', { values: { corpusMode: 'hosted' } }, { token: '' });
    expect(noToken.status).toBe(403);
    expect(noToken.data.error).toBe('bad or missing token');

    const badOrigin = await srv.postJson(
      '/api/save-user-settings',
      { values: { corpusMode: 'hosted' } },
      { token, origin: 'https://evil.example' },
    );
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.data.error).toBe('forbidden origin');
  }, 45_000);

  it('rejects mutations to enterprise-locked keys with HTTP 403 lockedByEnterprisePolicy and leaves settings.json unchanged', async () => {
    const { root, projectDir, settingsFile, policyFile } = makeTempFixture('v55-matrix-enterprise-');

    // Seed an existing user settings file
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    const initialBody = JSON.stringify({
      version: 1,
      updated: '2026-11-01T00:00:00.000Z',
      settings: { advocacy: 3, corpusMode: 'local' },
    }, null, 2) + '\n';
    fs.writeFileSync(settingsFile, initialBody, 'utf8');

    // Seed an enterprise policy locking corpusMode to 'local'
    fs.mkdirSync(path.dirname(policyFile), { recursive: true });
    fs.writeFileSync(policyFile, JSON.stringify({
      corpusMode: 'local',
      advisorMode: 'read-only',
    }, null, 2), 'utf8');

    const srv = await bootIsolatedConsole({
      home: root,
      cwd: projectDir,
      settingsFile,
      policyFile,
    });

    const state = await srv.getState();
    const token = state.token;
    expect(state.sections.enterprisePolicy).toMatchObject({
      present: true,
      failClosed: false,
      policy: { corpusMode: 'local', advisorMode: 'read-only' },
    });
    expect(state.sections.enterprisePolicy.lockedKeys).toContain('corpusMode');
    expect(state.sections.enterprisePolicy.lockedKeys).toContain('advisorMode');

    // Attempt to mutate locked corpusMode -> hosted
    const refused = await srv.postJson('/api/save-user-settings', { values: { corpusMode: 'hosted' } }, { token });
    expect(refused.status).toBe(403);
    expect(refused.data.ok).toBe(false);
    expect(refused.data.error).toBe('lockedByEnterprisePolicy');
    expect(refused.data.lockedKeys).toContain('corpusMode');

    // Disk settings.json must remain byte-for-byte unchanged
    expect(fs.readFileSync(settingsFile, 'utf8')).toBe(initialBody);

    // Unlocked key (advocacy) can still be updated cleanly
    const allowed = await srv.postJson('/api/save-user-settings', { values: { advocacy: 5 } }, { token });
    expect(allowed.status).toBe(200);
    expect(allowed.data.ok).toBe(true);
    const updatedDisk = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    expect(updatedDisk.settings.advocacy).toBe(5);
    expect(updatedDisk.settings.corpusMode).toBe('local');
  }, 45_000);

  it('fails closed on a malformed enterprise policy file and blocks locked key mutations with HTTP 403', async () => {
    const { root, projectDir, settingsFile, policyFile } = makeTempFixture('v55-matrix-failclosed-');
    fs.mkdirSync(path.dirname(policyFile), { recursive: true });
    fs.writeFileSync(policyFile, '{ broken json', 'utf8');

    const srv = await bootIsolatedConsole({
      home: root,
      cwd: projectDir,
      settingsFile,
      policyFile,
    });

    const state = await srv.getState();
    expect(state.sections.enterprisePolicy.present).toBe(true);
    expect(state.sections.enterprisePolicy.failClosed).toBe(true);
    expect(state.sections.enterprisePolicy.lockedKeys).toContain('corpusMode');
    expect(state.sections.enterprisePolicy.policy.corpusMode).toBe('local');

    const refused = await srv.postJson(
      '/api/save-user-settings',
      { values: { corpusMode: 'hosted' } },
      { token: state.token },
    );
    expect(refused.status).toBe(403);
    expect(refused.data.ok).toBe(false);
    expect(refused.data.error).toBe('lockedByEnterprisePolicy');
    expect(fs.existsSync(settingsFile)).toBe(false);
  }, 45_000);
});

describe('legacy-to-hosted migration fixture (existing local KB + user opt-out preservation)', () => {
  it('preserves advocacy: 3 and corpusMode: local without clobbering existing local KB or opt-outs', () => {
    const { root, settingsFile, policyFile } = makeTempFixture('v55-migration-');
    const kbDir = path.join(root, '.cache', 'ruvnet-brain', 'kb');
    fs.mkdirSync(kbDir, { recursive: true });
    fs.writeFileSync(
      path.join(kbDir, 'SOURCE.json'),
      JSON.stringify({ generatedAt: '2026-10-01T00:00:00.000Z', stores: 12 }, null, 2),
      'utf8',
    );

    // Seed an existing pre-hosted user settings.json with advocacy: 3 and autoApply: false
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({
        version: 1,
        updated: '2026-10-15T12:00:00.000Z',
        settings: {
          learningScope: 'project',
          advocacy: 3,
          autoApply: false,
          newProjectDefaults: false,
        },
      }, null, 2) + '\n',
      'utf8',
    );

    const existingKbPresent = fs.existsSync(path.join(kbDir, 'SOURCE.json'));
    expect(existingKbPresent).toBe(true);

    // Default upgrade flags (no explicit --hosted) and builder flags both preserve local KB
    expect(resolveCorpusModeForInstall({ existingKbPresent, flags: parseInstallFlags([]) })).toBe('local');
    expect(resolveCorpusModeForInstall({ existingKbPresent, flags: parseInstallFlags(['--builder']) })).toBe('local');

    // loadEffectiveSettings preserves advocacy: 3, autoApply: false, and resolves corpusMode: 'local'
    const effective = loadEffectiveSettings(settingsFile, { policyFile });
    expect(effective.exists).toBe(true);
    expect(effective.healthy).toBe(true);
    expect(effective.values.advocacy).toBe(3);
    expect(effective.values.autoApply).toBe(false);
    expect(effective.values.newProjectDefaults).toBe(false);
    expect(effective.values.corpusMode).toBe('local');
    expect(effective.values.advisorMode).toBe('full');
    expect(effective.values.updatePolicy).toBe('auto-github-signed');
  });
});

describe('Console UI surfaces Knowledge Source and Enterprise Policy lock badge', () => {
  const appSrc = fs.readFileSync(APP_JS, 'utf8');
  const deckSrc = fs.readFileSync(DECK_JS, 'utf8');

  it('app.js renders corpusMode labels, /api/save-user-settings form, and enterprise policy lock state', () => {
    expect(appSrc).toContain('corpusMode:');
    expect(appSrc).toContain('Hosted Explicit');
    expect(appSrc).toContain('/api/save-user-settings');
    expect(appSrc).toContain('lockedByEnterprisePolicy');
    expect(appSrc).toContain('enterprise-policy-lock');
    expect(appSrc).toContain('enterprise-policy-banner');
  });

  it('command-deck.js surfaces the Knowledge Source pill and Policy Locked badge', () => {
    expect(deckSrc).toContain('brain-knowledge-source');
    expect(deckSrc).toContain('Hosted Explicit');
    expect(deckSrc).toContain('Policy Locked');
  });
});
