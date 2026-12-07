import { afterEach, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { installNightlyFixtureLogger, REPO, schedulerEntry, stopRnbcProcess, cleanupRnbc } from '../acceptance/helpers/rnbc-fixture.mjs';
import { isolateDeveloperUpdateOwners } from '../acceptance/helpers/rnbc-updater-fixture.mjs';
import { applyNightlyChoice } from '../../plugin/scripts/nightly-controller.mjs';
import { stableNode } from '../../plugin/scripts/automatic-update.mjs';
const roots = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rnbc-owner's fixture-"));
  roots.push(root);
  const home = path.join(root, 'home'), brainHome = path.join(home, '.cache/ruvnet-brain'), kb = path.join(brainHome, 'kb');
  fs.mkdirSync(kb, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, RUVNET_CONSOLE_ROOT: home,
    RUVNET_BRAIN_TEST: '1', RUVNET_BRAIN_SCHEDULER_TEST: '1', RUVNET_BRAIN_HOME: brainHome, RUVNET_BRAIN_KB: kb };
  return { root, home, brainHome, kb, env, runtime: REPO };
}
function run(f, file, args) {
  const result = spawnSync(file.endsWith('.mjs') ? process.execPath : file, file.endsWith('.mjs') ? [file, ...args] : args, { shell: file.endsWith('.cmd'), env: f.env, cwd: f.root, encoding: 'utf8', timeout: 20_000 });
  expect(result.error).toBeUndefined();
  return result;
}
it('executes private npm and Homebrew shims through quoted paths and keeps mutations refused', () => {
  const f = fixture(), owner = isolateDeveloperUpdateOwners(f);
  const npm = path.join(f.home, 'bin', process.platform === 'win32' ? 'npm.cmd' : 'npm');
  for (const [command, value] of [['prefix', owner.prefix], ['root', owner.root]]) {
    const result = run(f, npm, [command, '-g']);
    expect(result.status).toBe(0); expect(result.stdout.trim()).toBe(value);
  }
  expect(run(f, npm, ['install', '-g', 'not-owned']).status).toBe(1);
  expect(fs.readdirSync(owner.root)).toEqual([]);
  if (owner.brew) {
    const calls = [['info', '--json=v2', '--installed'], ['update'], ['upgrade', '--formula'], ['info', '--json=v2', '--installed']];
    for (const args of calls) expect(run(f, owner.brew, args).status).toBe(0);
    expect(fs.readFileSync(owner.brewLog, 'utf8').trim().split(String.fromCharCode(10)).map(line => JSON.parse(line).args)).toEqual(calls);
    expect(run(f, owner.brew, ['uninstall', 'not-owned']).status).toBe(1);
  }
});
it('enables and disables real scheduler with explicit same-realpath Node and keeps argv log separate', () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.kb, 'forge-update.mjs'), 'process.exitCode = 0;');
  const log = installNightlyFixtureLogger(f);
  const on = applyNightlyChoice(true, { env: f.env });
  expect(on.ok, on.log).toBe(true);
  const registration = JSON.parse(fs.readFileSync(path.join(f.brainHome, 'scheduler/registration.json'), 'utf8'));
  expect(fs.realpathSync(registration.nodePath)).toBe(fs.realpathSync(process.execPath));
  expect(schedulerEntry(f).text).toBeTruthy();
  const off = applyNightlyChoice(false, { env: f.env });
  expect(off.ok, off.log).toBe(true); expect(schedulerEntry(f).text).toBeNull();
  const calls = fs.readFileSync(log, 'utf8').trim().split(String.fromCharCode(10));
  expect(calls).toHaveLength(2); expect(calls[0]).toContain('--nightly-node ' + process.execPath);
  expect(calls[1]).not.toContain('--nightly-node');
  expect(() => stableNode({ executable: '/fixture/.nvm/versions/node/v22.23.5/bin/node', run: () => { throw Error('version probe must not run'); } })).toThrow('stable Node path');
});
it('confines Node argument to exact installer, test flags and isolated HOME, retaining explicit arguments', () => {
  const f = fixture(); f.runtime = path.join(f.root, 'runtime');
  const installer = path.join(f.runtime, 'bin/install.mjs'); fs.mkdirSync(path.dirname(installer), { recursive: true });
  const program = 'process.stdout.write(JSON.stringify(process.argv.slice(2)))';
  fs.writeFileSync(installer, program);
  const other = path.join(f.root, 'other.mjs'); fs.writeFileSync(other, program);
  installNightlyFixtureLogger(f);
  const args = ['--enable-nightly'];
  expect(JSON.parse(run(f, installer, args).stdout)).toEqual([...args, '--nightly-node', process.execPath]);
  expect(JSON.parse(run(f, other, args).stdout)).toEqual(args);
  const explicit = [...args, '--nightly-node', '/explicit/node'];
  expect(JSON.parse(run(f, installer, explicit).stdout)).toEqual(explicit);
  for (const key of ['RUVNET_BRAIN_TEST', 'RUVNET_BRAIN_SCHEDULER_TEST', 'HOME', 'RUVNET_CONSOLE_ROOT']) {
    const value = f.env[key]; f.env[key] = 'different';
    expect(JSON.parse(run(f, installer, args).stdout)).toEqual(args); f.env[key] = value;
  }
});

it('refuses real user HOME before writing fixture instrumentation', () => {
  const f = fixture(); f.home = os.userInfo().homedir;
  expect(() => installNightlyFixtureLogger(f)).toThrow('must not be real user home');
  expect(fs.existsSync(path.join(f.root, 'nightly-call-logger.mjs'))).toBe(false);
});
it('drains native detached writers enrolled before startup and closes future refresh spawns', async () => {
  const f = fixture(); f.runtime = path.join(f.root, 'runtime');
  const entry = path.join(f.runtime, 'scripts/onboarding-console.mjs'); fs.mkdirSync(path.dirname(entry), { recursive: true });
  const marker = path.join(f.root, 'writers-finished');
  const source = [
    "import { spawn } from 'node:child_process'; import fs from 'node:fs';",
    "if (process.argv.includes('--refresh-cache')) { setTimeout(() => fs.appendFileSync(process.env.RNBC_TEST_MARKER, 'done'), 120); }",
    "else { for (let i=0;i<2;i++) { const child = spawn(process.execPath,[process.argv[1],'--refresh-cache'],{detached:true,stdio:'ignore'}); child.once('exit', () => { try { spawn(process.execPath,[process.argv[1],'--refresh-cache'],{detached:true,stdio:'ignore'}); } catch { fs.appendFileSync(process.env.RNBC_TEST_MARKER+'.followup','blocked'); } }); child.unref(); }",
    "process.on('message', message => { if(message.kind==='rnbc-fixture-drain') { try { spawn(process.execPath,[process.argv[1],'--refresh-cache'],{detached:true,stdio:'ignore'}); } catch { fs.writeFileSync(process.env.RNBC_TEST_MARKER+'.closed','yes'); } } }); process.send({kind:'ready'}); }",
  ].join(String.fromCharCode(10));
  fs.writeFileSync(entry, source); installNightlyFixtureLogger(f);
  const token = 'private-test-token';
  const child = spawn(process.execPath, [entry, '--serve'], { env: { ...f.env, RNBC_FIXTURE_DRAIN_TOKEN: token, RNBC_TEST_MARKER: marker }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  await once(child, 'message');
  await stopRnbcProcess(f, child, token);
  expect(fs.readFileSync(marker, 'utf8')).toBe('donedone');
  expect(fs.readFileSync(marker+'.closed', 'utf8')).toBe('yes');
  expect(fs.readFileSync(marker+'.followup', 'utf8')).toBe('blockedblocked');
  expect(child.signalCode).toBe('SIGTERM'); expect(f.retainFixture).toBe(false);
});
it('retains fixture when server exits before drain proof', async () => {
  const f = fixture();
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  await once(child, 'exit');
  await expect(stopRnbcProcess(f, child, 'token')).rejects.toThrow('unavailable before refresh drain proof');
  expect(() => cleanupRnbc(f)).toThrow('ownership unsettled');
  expect(fs.existsSync(f.root)).toBe(true);
});
