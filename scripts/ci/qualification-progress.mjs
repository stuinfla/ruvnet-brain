// Diagnostic observations only. Final native JSON and qualification receipt decide PASS.
import fs from 'node:fs';
import path from 'node:path';

export const MAX_PROGRESS_BYTES = 64 * 1024 * 1024;

export function assertExternalPath(root, target) {
  const relative = path.relative(fs.realpathSync(root), target);
  if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
    throw new Error('qualification diagnostics must be outside checkout');
  }
}

export function prepareDiagnostics(root, output, verbosity = 'files') {
  if (!['quiet', 'files', 'cases'].includes(verbosity)) throw new Error('invalid diagnostic verbosity');
  const requested = path.resolve(output);
  // Resolve existing ancestors before creating anything; reject symlink aliases into source.
  let ancestor = path.dirname(requested);
  while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
  const resolved = path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, requested));
  assertExternalPath(root, resolved);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const directory = `${resolved}.diagnostics`;
  fs.mkdirSync(directory, { mode: 0o700 });
  const progress = path.join(directory, 'progress.jsonl');
  fs.writeFileSync(progress, '', { flag: 'wx', mode: 0o600 });
  return { authoritative: false, directory, progress, verbosity };
}

export default class QualificationProgressReporter {
  constructor(options = {}) {
    this.progress = options.progress ?? process.env.RUVNET_QUALIFICATION_PROGRESS;
    this.verbosity = options.verbosity ?? process.env.RUVNET_QUALIFICATION_VERBOSITY ?? 'files';
    this.log = options.log ?? (line => console.log(line));
    this.maxProgressBytes = options.maxProgressBytes ?? MAX_PROGRESS_BYTES;
    if (!Number.isSafeInteger(this.maxProgressBytes) || this.maxProgressBytes < 256) {
      throw new Error('qualification progress bound must be an integer of at least 256 bytes');
    }
    this.limitReached = false;
    if (!['quiet', 'files', 'cases'].includes(this.verbosity)) throw new Error('invalid diagnostic verbosity');
    this.sequence = 0;
  }

  onInit(ctx) {
    if (!this.progress || !path.isAbsolute(this.progress)) throw new Error('absolute qualification progress path required');
    assertExternalPath(ctx.config.root, fs.realpathSync(this.progress));
    if (fs.lstatSync(this.progress).isSymbolicLink() || !fs.statSync(this.progress).isFile()) {
      throw new Error('qualification progress must be a regular file');
    }
    this.record('reporter-start');
  }

  record(event, details = {}) {
    if (this.limitReached) return;
    const row = { schemaVersion: 1, kind: 'qualification-progress', authoritative: false,
      sequence: ++this.sequence, observedAt: new Date().toISOString(), event, ...details };
    // No buffered stream: completed callbacks survive watchdog termination without onTestRunEnd.
    const fd = fs.openSync(this.progress, fs.constants.O_WRONLY | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0));
    try {
      const line = JSON.stringify(row) + String.fromCharCode(10);
      // Reserve space for an honest terminal diagnostic. Never rotate away earlier progress.
      if (fs.fstatSync(fd).size + Buffer.byteLength(line) + 256 > this.maxProgressBytes) {
        this.limitReached = true;
        const notice = JSON.stringify({ schemaVersion: 1, kind: 'qualification-progress',
          authoritative: false, sequence: row.sequence, event: 'diagnostic-limit',
          maxBytes: this.maxProgressBytes }) + String.fromCharCode(10);
        if (fs.fstatSync(fd).size + Buffer.byteLength(notice) <= this.maxProgressBytes) fs.writeFileSync(fd, notice);
        this.log('[qualification-progress] diagnostic byte limit reached; final native JSON remains authoritative');
        return;
      }
      fs.writeFileSync(fd, line);
    } finally { fs.closeSync(fd); }
    if (this.verbosity === 'cases' || (this.verbosity === 'files'
      && (event === 'module-end' || (event === 'case-result' && row.state === 'failed')))) {
      this.log(`[qualification-progress] ${JSON.stringify(row)}`);
    }
  }

  onTestRunStart(specifications) { this.record('run-start', { files: specifications.length }); }
  module(event, module) {
    this.record(event, { file: module.moduleId, project: module.project.name, state: module.state(),
      durationMs: module.diagnostic()?.duration });
  }
  onTestModuleQueued(module) { this.module('module-queued', module); }
  onTestModuleStart(module) { this.module('module-start', module); }
  onTestModuleEnd(module) { this.module('module-end', module); }
  test(event, test) {
    this.record(event, { file: test.module.moduleId, project: test.project.name, id: test.id,
      name: test.fullName, state: test.result().state, durationMs: test.diagnostic()?.duration });
  }
  onTestCaseReady(test) { this.test('case-ready', test); }
  onTestCaseResult(test) { this.test('case-result', test); }
  onTestRunEnd(_modules, errors, reason) { this.record('run-end', { reason, unhandledErrors: errors.length }); }
}
