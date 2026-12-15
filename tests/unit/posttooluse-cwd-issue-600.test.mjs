import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { captureLearning } from '../../plugin/scripts/learn-capture.mjs';

const tempDirs = [];
function makeTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return fs.realpathSync.native(dir);
}

function makeFakeRuflo(binDir, logFile) {
  const script = path.join(binDir, 'ruflo');
  const storeFile = `${logFile}.store.json`;
  fs.writeFileSync(script, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ args }) + '\\n');
const storeFile = ${JSON.stringify(storeFile)};
if (args[0] === 'memory' && args[1] === 'store') {
  const keyIdx = args.indexOf('--key');
  const valIdx = args.indexOf('--value');
  const db = fs.existsSync(storeFile) ? JSON.parse(fs.readFileSync(storeFile, 'utf8')) : {};
  if (keyIdx >= 0 && valIdx >= 0) db[args[keyIdx + 1]] = args[valIdx + 1];
  fs.writeFileSync(storeFile, JSON.stringify(db));
  process.exit(0);
}
if (args[0] === 'memory' && args[1] === 'retrieve') {
  const keyIdx = args.indexOf('--key');
  const db = fs.existsSync(storeFile) ? JSON.parse(fs.readFileSync(storeFile, 'utf8')) : {};
  const k = keyIdx >= 0 ? args[keyIdx + 1] : '';
  if (db[k]) process.stdout.write(db[k]);
  process.exit(0);
}
`, { mode: 0o755 });
  return script;
}

function setupAdoptedProject(rootDir, brainHome) {
  const swarmDir = path.join(rootDir, '.swarm');
  fs.mkdirSync(swarmDir, { recursive: true });
  fs.writeFileSync(path.join(swarmDir, 'memory.db'), '');
  const prefsDir = path.join(rootDir, '.ruvnet-brain');
  fs.mkdirSync(prefsDir, { recursive: true });
  fs.writeFileSync(path.join(prefsDir, 'preferences.json'), JSON.stringify({
    schemaVersion: 1,
    learning: { enabled: true, scope: 'project' },
  }));
  fs.mkdirSync(brainHome, { recursive: true });
  fs.writeFileSync(path.join(brainHome, 'preferences.json'), JSON.stringify({
    schemaVersion: 1,
    learning: { enabled: true, scope: 'project' },
  }));
}

async function waitForLog(logFile, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(logFile)) {
      const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
      if (lines.length > 0) return lines.map((l) => JSON.parse(l));
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return [];
}

function cleanEnv(brainHome, extra = {}) {
  const env = { ...process.env, RUVNET_BRAIN_HOME: brainHome, HOME: brainHome, USERPROFILE: brainHome, ...extra };
  if (!('RUVNET_BRAIN_PROJECT_DIR' in extra)) delete env.RUVNET_BRAIN_PROJECT_DIR;
  if (!('CLAUDE_PROJECT_DIR' in extra)) delete env.CLAUDE_PROJECT_DIR;
  return env;
}

afterEach(() => {
  while (tempDirs.length) {
    try { fs.rmSync(tempDirs.pop(), { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe('Issue #600: PostToolUse learning respects event input.cwd and detaches in target projectDir', () => {
  it('selects project context from absolute input.cwd and detaches --observe in that project when caller process.cwd() is unrelated', async () => {
    const brainHome = makeTmp('brain-home-600-');
    const eventProject = makeTmp('event-proj-600-');
    const unrelatedDir = makeTmp('unrelated-600-');
    const binDir = makeTmp('bin-600-');
    const logFile = path.join(brainHome, 'ruflo-calls.jsonl');
    const fakeRuflo = makeFakeRuflo(binDir, logFile);
    setupAdoptedProject(eventProject, brainHome);

    const prevCwd = process.cwd();
    process.chdir(unrelatedDir);
    try {
      const ok = captureLearning({
        hook_event_name: 'PostToolUse',
        cwd: eventProject,
        tool_name: 'Bash',
        tool_input: { command: 'git status' },
        tool_response: 'On branch main',
        session_id: 'sess-600-a',
      }, {
        env: cleanEnv(brainHome),
        binary: fakeRuflo,
        brainHome,
        detach: true,
      });
      expect(ok).toBe(true);
      const calls = await waitForLog(logFile);
      expect(calls.length).toBeGreaterThan(0);
      const storeCall = calls.find((c) => c.args[0] === 'memory' && c.args[1] === 'store');
      expect(storeCall).toBeTruthy();
      const pathIdx = storeCall.args.indexOf('--path');
      expect(pathIdx).toBeGreaterThan(-1);
      expect(fs.realpathSync.native(path.dirname(storeCall.args[pathIdx + 1]))).toBe(path.join(eventProject, '.swarm'));
    } finally {
      process.chdir(prevCwd);
    }
  });

  it('prefers explicit RUVNET_BRAIN_PROJECT_DIR over input.cwd', () => {
    const brainHome = makeTmp('brain-home-600b-');
    const envProject = makeTmp('env-proj-600b-');
    const eventProject = makeTmp('event-proj-600b-');
    const binDir = makeTmp('bin-600b-');
    const logFile = path.join(brainHome, 'ruflo-calls.jsonl');
    const fakeRuflo = makeFakeRuflo(binDir, logFile);
    setupAdoptedProject(envProject, brainHome);
    setupAdoptedProject(eventProject, brainHome);

    const ok = captureLearning({
      hook_event_name: 'PostToolUse',
      cwd: eventProject,
      tool_name: 'Bash',
      tool_input: { command: 'git diff' },
      tool_response: '',
      session_id: 'sess-600-b',
    }, {
      env: cleanEnv(brainHome, { RUVNET_BRAIN_PROJECT_DIR: envProject }),
      binary: fakeRuflo,
      brainHome,
      detach: false,
    });
    expect(ok).toBe(true);
    const calls = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const storeCall = calls.find((c) => c.args[0] === 'memory' && c.args[1] === 'store');
    const pathIdx = storeCall.args.indexOf('--path');
    expect(fs.realpathSync.native(path.dirname(storeCall.args[pathIdx + 1]))).toBe(path.join(envProject, '.swarm'));
  });

  it('ignores relative or non-string input.cwd and falls back to process.cwd()', () => {
    const brainHome = makeTmp('brain-home-600c-');
    const callerProject = makeTmp('caller-proj-600c-');
    const binDir = makeTmp('bin-600c-');
    const logFile = path.join(brainHome, 'ruflo-calls.jsonl');
    const fakeRuflo = makeFakeRuflo(binDir, logFile);
    setupAdoptedProject(callerProject, brainHome);

    const prevCwd = process.cwd();
    process.chdir(callerProject);
    try {
      const ok = captureLearning({
        hook_event_name: 'PostToolUse',
        cwd: 'relative/path/not/absolute',
        tool_name: 'Write',
        tool_input: {},
        tool_response: {},
        session_id: 'sess-600-c',
      }, {
        env: cleanEnv(brainHome),
        binary: fakeRuflo,
        brainHome,
        detach: false,
      });
      expect(ok).toBe(true);
      const calls = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      const storeCall = calls.find((c) => c.args[0] === 'memory' && c.args[1] === 'store');
      const pathIdx = storeCall.args.indexOf('--path');
      expect(fs.realpathSync.native(path.dirname(storeCall.args[pathIdx + 1]))).toBe(path.join(callerProject, '.swarm'));
    } finally {
      process.chdir(prevCwd);
    }
  });

  it('falls back to input.cwd when RUVNET_BRAIN_PROJECT_DIR is empty string and never throws ENOENT on nonexistent cwd', () => {
    const brainHome = makeTmp('brain-home-600d-');
    const eventProject = makeTmp('event-proj-600d-');
    const binDir = makeTmp('bin-600d-');
    const logFile = path.join(brainHome, 'ruflo-calls.jsonl');
    const fakeRuflo = makeFakeRuflo(binDir, logFile);
    setupAdoptedProject(eventProject, brainHome);

    const ok = captureLearning({
      hook_event_name: 'PostToolUse',
      cwd: eventProject,
      tool_name: 'Bash',
      tool_input: { command: 'git log' },
      tool_response: '',
      session_id: 'sess-600-d',
    }, {
      env: cleanEnv(brainHome, { RUVNET_BRAIN_PROJECT_DIR: '' }),
      binary: fakeRuflo,
      brainHome,
      detach: false,
    });
    expect(ok).toBe(true);
    const calls = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const storeCall = calls.find((c) => c.args[0] === 'memory' && c.args[1] === 'store');
    const pathIdx = storeCall.args.indexOf('--path');
    expect(fs.realpathSync.native(path.dirname(storeCall.args[pathIdx + 1]))).toBe(path.join(eventProject, '.swarm'));

    // Nonexistent absolute cwd with detach:true must not throw synchronously
    const filePath = path.join(eventProject, 'not-a-dir.txt');
    fs.writeFileSync(filePath, 'x');
    expect(() => captureLearning({
      hook_event_name: 'PostToolUse',
      cwd: filePath,
      tool_name: 'Bash',
      tool_input: { command: 'git status' },
      tool_response: '',
      session_id: 'sess-600-file',
    }, {
      env: cleanEnv(brainHome),
      binary: fakeRuflo,
      brainHome,
      detach: true,
    })).not.toThrow();
  });
});
