import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTruthDocs, MAX_CARD_CHARS } from '../../scripts/truth-cards.mjs';
import { buildCorpus } from '../../kb/forge-corpus.mjs';
import { FULL_HINTS } from '../../scripts/full-hints.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const temps = [];

function makeTemp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeFile(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop(), { recursive: true, force: true });
});

describe('scripts/truth-cards.mjs — deterministic code-derived ground truth', () => {
  it('distinguishes workspace members, excluded crates (preserving comments), sub-workspaces, and dangling crates', () => {
    const repo = makeTemp('truth-rust-');
    writeFile(repo, 'Cargo.toml', [
      '[workspace]',
      'members = ["crates/core", "crates/broken-ignored"]',
      'exclude = [',
      '  # excluded: 51 compile errors from API drift',
      '  "crates/broken-cli",',
      '  # separate wasm-bindgen lockfile',
      '  "edge", "edge/*",',
      ']',
      '[workspace.package]',
      'version = "2.3.0"',
      '',
    ].join('\n'));

    writeFile(repo, 'crates/core/Cargo.toml', [
      '[package]',
      'name = "alpha-core"',
      'version.workspace = true',
      'description = "Real core crate"',
      '[dependencies]',
      'serde = "1.0"',
      'pqcrypto = { version = "0.5", optional = true }',
      '[dev-dependencies]',
      'proptest = "1.5"',
      '',
    ].join('\n'));
    writeFile(repo, 'crates/core/src/lib.rs', [
      'pub struct AlphaIndex { pub dim: usize }',
      'pub enum Metric { Cosine }',
      'pub trait VectorBackend { fn dim(&self) -> usize; }',
      'pub fn build_index() -> AlphaIndex { AlphaIndex { dim: 128 } }',
      '#[cfg(test)]',
      'mod tests {',
      '  use super::*;',
      '  #[test]',
      '  fn test_build() { todo!("ignored inside cfg(test)"); }',
      '}',
      '',
    ].join('\n'));
    writeFile(repo, 'crates/core/tests/integration.rs', '#[test]\nfn works() {}\n#[tokio::test]\nasync fn async_works() {}\n');
    writeFile(repo, 'crates/core/fuzz/Cargo.toml', '[package]\nname = "fuzz-core"\nversion = "0.0.0"\n');
    writeFile(repo, 'crates/core/benches/Cargo.toml', '[package]\nname = "bench-core"\nversion = "0.0.0"\n');
    writeFile(repo, 'crates/core/target/debug/Cargo.toml', '[package]\nname = "target-noise"\nversion = "0.0.0"\n');

    writeFile(repo, 'crates/broken-cli/Cargo.toml', '[package]\nname = "broken-cli"\nversion = "0.1.0"\n');
    writeFile(repo, 'crates/broken-cli/src/main.rs', 'fn main() {}\n');

    writeFile(repo, 'edge/Cargo.toml', '[workspace]\nmembers = ["gateway"]\n');
    writeFile(repo, 'edge/gateway/Cargo.toml', '[package]\nname = "edge-gateway"\nversion = "0.1.0"\n');
    writeFile(repo, 'edge/gateway/src/lib.rs', 'pub fn handle() {}\n');

    writeFile(repo, 'crates/unlisted/Cargo.toml', '[package]\nname = "unlisted-crate"\nversion = "0.1.0"\n');
    writeFile(repo, 'crates/unlisted/src/lib.rs', 'pub fn orphan() {}\n');

    const docs = buildTruthDocs(repo);
    const paths = docs.map((d) => d.path);
    expect(paths).not.toContain('crates/core/fuzz/GROUND_TRUTH.md');
    expect(paths).not.toContain('crates/core/benches/GROUND_TRUTH.md');
    expect(paths).not.toContain('crates/core/target/debug/GROUND_TRUTH.md');

    const core = docs.find((d) => d.path === 'crates/core/GROUND_TRUTH.md');
    expect(core).toBeTruthy();
    expect(core.kind).toBe('truth');
    expect(core.title).toBe('GROUND TRUTH: alpha-core (crates/core)');
    expect(core.text).toContain('# GROUND TRUTH: alpha-core (crates/core)');
    expect(core.text).toContain('v2.3.0');
    expect(core.text).toContain('workspace member');
    expect(core.text).toContain('**Dependencies (1):** serde');
    expect(core.text).toContain('**Optional Dependencies (1):** pqcrypto');
    expect(core.text).not.toContain('proptest');
    expect(core.text).toContain('1 test file(s), 3 test function(s)');
    expect(core.text).toContain('0 hits');
    expect(core.text).not.toContain('ignored inside cfg(test)');
    expect(core.text).toContain('struct AlphaIndex, enum Metric, trait VectorBackend, fn build_index');

    const broken = docs.find((d) => d.path === 'crates/broken-cli/GROUND_TRUTH.md');
    expect(broken.text).toContain('EXCLUDED from root workspace');
    expect(broken.text).toContain('excluded: 51 compile errors from API drift');

    const edgeWs = docs.find((d) => d.path === 'edge/GROUND_TRUTH.md');
    expect(edgeWs.text).toContain('sub-workspace (1 members)');
    expect(edgeWs.text).toContain('separate wasm-bindgen lockfile');

    const gateway = docs.find((d) => d.path === 'edge/gateway/GROUND_TRUTH.md');
    expect(gateway.text).toContain('sub-workspace member (edge)');

    const unlisted = docs.find((d) => d.path === 'crates/unlisted/GROUND_TRUTH.md');
    expect(unlisted.text).toContain('dangling / unlisted');
  });

  it('detects all stub/placeholder/fallback signals with exact counts and file:line hits without UI false positives', () => {
    const repo = makeTemp('truth-stubs-');
    writeFile(repo, 'Cargo.toml', '[workspace]\nmembers = ["crates/stubby"]\n');
    writeFile(repo, 'crates/stubby/Cargo.toml', '[package]\nname = "stubby"\nversion = "0.1.0"\n');
    writeFile(repo, 'crates/stubby/src/lib.rs', [
      'pub fn alpha() {',
      '    // Placeholder for future kernel',
      '    unimplemented!("SwiGLUFfn not yet implemented");',
      '}',
      'pub fn beta() { todo!("wire later"); }',
      '',
    ].join('\n'));

    writeFile(repo, 'plugins/bridge/package.json', JSON.stringify({
      name: '@demo/bridge',
      version: '0.2.0',
      dependencies: { zod: '^3.0.0' },
      optionalDependencies: { '@ruvector/core': '^0.1.0' },
    }));
    writeFile(repo, 'plugins/bridge/src/index.ts', [
      'export interface BridgeOpts { placeholder?: string; }',
      'export class WasmBridge {',
      '  init() {',
      '    const input = { placeholder: "enter query" };',
      '    if (!input) return this.createMockModule();',
      '    return "JS fallback";',
      '  }',
      '  private createMockModule() { return {}; }',
      '}',
      'export function runBridge() { return new WasmBridge(); }',
      'export const DEFAULT_MODE = "js";',
      '',
    ].join('\n'));
    writeFile(repo, 'plugins/bridge/tests/bridge.test.ts', 'it("works", () => {});\ntest("also", () => {});\n');
    writeFile(repo, 'plugins/bridge/dist/index.js', 'export const built = true;\n');
    writeFile(repo, 'plugins/bridge/fixtures/package.json', JSON.stringify({ name: 'fixture-ignore' }));
    writeFile(repo, 'plugins/bridge/node_modules/dep/package.json', JSON.stringify({ name: 'nm-ignore' }));

    const docs = buildTruthDocs(repo);
    expect(docs.map((d) => d.path)).toEqual([
      'GROUND_TRUTH.md',
      'crates/stubby/GROUND_TRUTH.md',
      'plugins/bridge/GROUND_TRUTH.md',
    ]);

    const rustStub = docs.find((d) => d.path === 'crates/stubby/GROUND_TRUTH.md');
    expect(rustStub.text).toContain('Stub / Fallback Signals:** 4 hit(s): `unimplemented!(` (1), `todo!(` (1), `Placeholder` (1), `not yet implemented` (1)');
    expect(rustStub.text).toContain('src/lib.rs:2 [Placeholder]');
    expect(rustStub.text).toContain('src/lib.rs:3 [unimplemented!(, not yet implemented]');
    expect(rustStub.text).toContain('src/lib.rs:5 [todo!(]');

    const tsPkg = docs.find((d) => d.path === 'plugins/bridge/GROUND_TRUTH.md');
    expect(tsPkg.text).toContain('# GROUND TRUTH: @demo/bridge (plugins/bridge)');
    expect(tsPkg.text).toContain('**Dependencies (1):** zod');
    expect(tsPkg.text).toContain('**Optional Dependencies (1):** @ruvector/core');
    expect(tsPkg.text).toContain('Stub / Fallback Signals:** 3 hit(s): `createMockModule` (2), `JS fallback` (1)');
    expect(tsPkg.text).not.toContain('placeholder:');
    expect(tsPkg.text).toContain('Source Files:** 1 (.ts: 1), 11 non-blank LOC');
    expect(tsPkg.text).toContain('Tests:** 1 test file(s), 2 test function(s)');
    expect(tsPkg.text).toContain('class WasmBridge, fn runBridge, const DEFAULT_MODE, BridgeOpts');
  });

  it('bounds huge export surfaces strictly <= 3,600 chars', () => {
    const repo = makeTemp('truth-bound-');
    writeFile(repo, 'package.json', JSON.stringify({ name: 'huge-pkg', version: '1.0.0' }));
    const exportsLines = Array.from({ length: 120 }, (_, i) => `export function veryDescriptivePublicApiSymbolName_${i}() { return ${i}; }`);
    writeFile(repo, 'src/index.ts', exportsLines.join('\n') + '\n');

    const [doc] = buildTruthDocs(repo);
    expect(doc.text.length).toBeLessThanOrEqual(MAX_CARD_CHARS);
    expect(doc.text).toContain('veryDescriptivePublicApiSymbolName_0');
    expect(doc.text).toContain('more)');
  });

  it('wires into kb/forge-corpus.mjs buildCorpus and preserves cognitum-ruos boundary', () => {
    const repo = makeTemp('truth-corpus-');
    writeFile(repo, 'README.md', '# Demo Repo\n');
    writeFile(repo, 'crates/demo/Cargo.toml', '[package]\nname = "demo-crate"\nversion = "0.4.0"\n');
    writeFile(repo, 'crates/demo/src/lib.rs', 'pub fn execute() {}\n');

    const corpus = buildCorpus({ repo, name: 'demo-kb', fullPrefixes: [], keepNames: [] });
    const truthChunks = corpus.chunks.filter((c) => c.kind === 'truth');
    expect(truthChunks).toHaveLength(1);
    expect(truthChunks[0].path).toBe('crates/demo/GROUND_TRUTH.md');
    expect(truthChunks[0].text).toContain('# GROUND TRUTH: demo-crate (crates/demo)');
    expect(corpus.counts.truth).toBe(1);

    const ruosCorpus = buildCorpus({ repo, name: 'cognitum-ruos', fullPrefixes: [''], keepNames: ['.git'] });
    expect(ruosCorpus.chunks.some((c) => c.kind === 'truth')).toBe(false);
  });

  it('runs CLI through a symlink with --repo, --limit, and --json', () => {
    const repo = makeTemp('truth-cli-repo-');
    writeFile(repo, 'pkg-a/package.json', JSON.stringify({ name: 'pkg-a', version: '1.0.0' }));
    writeFile(repo, 'pkg-a/index.js', 'export const a = 1;\n');
    writeFile(repo, 'pkg-b/package.json', JSON.stringify({ name: 'pkg-b', version: '1.0.0' }));
    writeFile(repo, 'pkg-b/index.js', 'export const b = 2;\n');

    const linkDir = makeTemp('truth-cli-link-');
    const link = path.join(linkDir, 'truth-cards.mjs');
    fs.symlinkSync(path.join(ROOT, 'scripts', 'truth-cards.mjs'), link);

    const res = spawnSync(process.execPath, [link, '--repo', repo, '--limit', '1', '--json'], { encoding: 'utf8' });
    expect(res.status, res.stderr).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.totalCards).toBe(2);
    expect(parsed.returnedCards).toBe(1);
    expect(parsed.cards).toHaveLength(1);
    expect(parsed.cards[0].kind).toBe('truth');
  });

  it('closes full-hints.mjs blind spots for ruvector and ruflo', () => {
    const rv = FULL_HINTS.ruvector.split(',');
    expect(rv).toEqual(expect.arrayContaining(['crates', 'edge', 'npm/packages']));

    const rf = FULL_HINTS.ruflo.split(',');
    expect(rf).toEqual(expect.arrayContaining(['v3/@claude-flow', 'v3/mcp', 'v3/plugins', 'v3/crates', 'plugins', 'ruflo/src']));
  });
});
