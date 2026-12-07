import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import Reporter, { prepareDiagnostics } from '../../scripts/ci/qualification-progress.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const scratch = [];
const temporary = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qualification-progress-test-')); scratch.push(dir); return dir; };
const read = file => fs.readFileSync(file, 'utf8').trim().split(String.fromCharCode(10)).map(line => JSON.parse(line));
afterEach(() => { for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

it('rejects source paths, aliases, existing diagnostics and invalid verbosity before writes', () => {
  const base = temporary();
  const source = path.join(base, 'source'); fs.mkdirSync(source);
  expect(() => prepareDiagnostics(source, path.join(source, 'nested', 'report.json'))).toThrow('outside checkout');
  expect(fs.existsSync(path.join(source, 'nested'))).toBe(false);
  fs.symlinkSync(source, path.join(base, 'alias'), 'dir');
  expect(() => prepareDiagnostics(source, path.join(base, 'alias', 'report.json'))).toThrow('outside checkout');
  expect(() => prepareDiagnostics(source, path.join(base, 'report.json'), 'verbose')).toThrow('verbosity');
  const output = path.join(base, 'report.json');
  prepareDiagnostics(source, output);
  expect(() => prepareDiagnostics(source, output)).toThrow();
});

it('refuses relative, source-local and symbolic-link reporter output', () => {
  const base = temporary();
  const source = path.join(base, 'source'); fs.mkdirSync(source);
  const local = path.join(source, 'local.jsonl'); fs.writeFileSync(local, '');
  const external = path.join(base, 'external.jsonl'); fs.writeFileSync(external, '');
  const alias = path.join(base, 'alias.jsonl'); fs.symlinkSync(external, alias);
  for (const progress of ['relative.jsonl', local, alias]) {
    const reporter = new Reporter({ progress, verbosity: 'quiet' });
    expect(() => reporter.onInit({ config: { root: source } })).toThrow();
  }
  expect(fs.readFileSync(external, 'utf8')).toBe('');
});

it('appends passed/failed identities and leaves partial case visible without final hook', () => {
  const base = temporary();
  const diagnostics = prepareDiagnostics(root, path.join(base, 'report.json'));
  const log = [];
  const reporter = new Reporter({ ...diagnostics, log: line => log.push(line) });
  reporter.onInit({ config: { root } });
  const module = { moduleId: path.join(root, 'tests/example.test.mjs'), project: { name: 'native' }, state: () => 'failed', diagnostic: () => ({ duration: 24 }) };
  const test = (id, state) => ({ module, project: module.project, id, fullName: `suite > ${id}`,
    result: () => ({ state }), diagnostic: () => state === 'pending' ? undefined : { duration: 12 } });
  reporter.onTestRunStart([module]);
  reporter.onTestModuleQueued(module); reporter.onTestModuleStart(module);
  reporter.onTestCaseReady(test('pass', 'pending')); reporter.onTestCaseResult(test('pass', 'passed'));
  const prefix = fs.readFileSync(diagnostics.progress, 'utf8');
  reporter.onTestCaseResult(test('fail', 'failed')); reporter.onTestCaseReady(test('unfinished', 'pending'));
  expect(fs.readFileSync(diagnostics.progress, 'utf8').startsWith(prefix)).toBe(true);
  const rows = read(diagnostics.progress);
  expect(rows.every(row => row.authoritative === false)).toBe(true);
  expect(rows.map(row => row.sequence)).toEqual(rows.map((_, i) => i + 1));
  expect(rows.at(-1)).toMatchObject({ event: 'case-ready', id: 'unfinished', state: 'pending', name: 'suite > unfinished' });
  expect(rows.filter(row => row.event === 'case-result').map(row => row.state)).toEqual(['passed', 'failed']);
  expect(log).toHaveLength(1); expect(log[0]).toContain('fail');
  reporter.onTestModuleEnd(module); reporter.onTestRunEnd([module], [], 'passed');
  expect(read(diagnostics.progress).at(-1)).toMatchObject({ event: 'run-end', reason: 'passed' });
  expect(read(diagnostics.progress).find(row => row.event === 'module-end')).toMatchObject({ durationMs: 24 });
});

it.each(['quiet', 'cases'])('selects %s console verbosity without dropping durable events', verbosity => {
  const diagnostics = prepareDiagnostics(root, path.join(temporary(), 'report.json'), verbosity);
  const log = []; const reporter = new Reporter({ ...diagnostics, log: row => log.push(row) });
  reporter.onInit({ config: { root } }); reporter.onTestRunStart([]);
  expect(read(diagnostics.progress)).toHaveLength(2);
  expect(log).toHaveLength(verbosity === 'quiet' ? 0 : 2);
});

it('bounds diagnostics without rotating retained progress or inventing a final verdict', () => {
  const diagnostics = prepareDiagnostics(root, path.join(temporary(), 'bounded.json'), 'quiet');
  const log = [];
  const reporter = new Reporter({ ...diagnostics, maxProgressBytes: 1024, log: line => log.push(line) });
  reporter.onInit({ config: { root } });
  const prefix = fs.readFileSync(diagnostics.progress, 'utf8');
  reporter.record('case-result', { name: 'oversized'.repeat(200), state: 'passed' });
  reporter.onTestRunEnd([], [], 'passed');
  const bytes = fs.readFileSync(diagnostics.progress);
  expect(bytes.length).toBeLessThanOrEqual(1024);
  expect(bytes.toString().startsWith(prefix)).toBe(true);
  expect(read(diagnostics.progress).at(-1)).toMatchObject({ authoritative: false, event: 'diagnostic-limit', maxBytes: 1024 });
  expect(read(diagnostics.progress).some(row => row.event === 'run-end')).toBe(false);
  expect(log).toHaveLength(1);
});

it('native Vitest emits passed/failed/active case before watchdog and caller cleanup', () => {
  const base = temporary();
  const source = path.join(base, 'source'); fs.mkdirSync(source);
  const transient = path.join(base, 'caller-temp'); fs.mkdirSync(transient);
  const diagnostics = prepareDiagnostics(source, path.join(base, 'report.json'), 'quiet');
  fs.writeFileSync(path.join(source, 'fixture.test.mjs'), `import { it, expect } from ${JSON.stringify(path.join(root, 'node_modules/vitest/dist/index.js'))};
    it('native passed', () => expect(1).toBe(1));
    it('native failed', () => expect(1).toBe(2));
    it('native active', async () => { process.removeAllListeners('SIGTERM'); process.on('SIGTERM', () => {}); await new Promise(resolve => setTimeout(resolve, 60000)); }, 70000);
  `);
  const config = path.join(source, 'vitest.config.mjs');
  fs.writeFileSync(config, `export default { test: { maxWorkers: 1, fileParallelism: false, cache: false } };`);
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/ci/step-watchdog.mjs'),
    '--name', 'partial', '--timeout-ms', '5000', '--receipt-dir', diagnostics.directory, '--',
    process.execPath, path.join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--root', source, '--config', config,
    '--reporter=json', `--reporter=${path.join(root, 'scripts/ci/qualification-progress.mjs')}`,
    '--outputFile', path.join(transient, 'tests.json'), '--maxWorkers=1'],
  { cwd: source, encoding: 'utf8', timeout: 15000, env: { ...process.env,
    RUVNET_QUALIFICATION_PROGRESS: diagnostics.progress, RUVNET_QUALIFICATION_VERBOSITY: 'quiet' } });
  expect(result.error, result.stderr).toBeUndefined();
  expect(result.status).toBe(1);
  expect(JSON.parse(fs.readFileSync(path.join(diagnostics.directory, 'partial.json'), 'utf8')).status).toBe('TIMEOUT');
  fs.rmSync(transient, { recursive: true, force: true });
  const rows = read(diagnostics.progress);
  expect(rows.find(row => row.event === 'case-result' && row.name.includes('native passed'))?.state, result.stderr).toBe('passed');
  expect(rows.find(row => row.event === 'case-result' && row.name.includes('native failed'))?.state).toBe('failed');
  expect(rows.find(row => row.event === 'case-ready' && row.name.includes('native active'))?.state).toBe('pending');
  expect(rows.some(row => row.event === 'run-end')).toBe(false);
  expect(fs.existsSync(path.join(transient, 'tests.json'))).toBe(false);
}, 20000);
