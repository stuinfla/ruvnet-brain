import { describe, it, expect } from 'vitest';
import {
  diagnoseRuPro,
  formatRuProDiagnostic,
  isRuProPresent,
  ruproRuntimeDir,
  ruproAppCandidates,
} from '../../plugin/scripts/rupro-diagnostic.mjs';
import { loadRepoAliases, repositoryNames } from '../../kb/card-lane.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function makeStubs({
  files = {},
  dirs = [],
  commands = {},
  tcpOpen = false,
} = {}) {
  const dirSet = new Set(dirs);
  const stat = (p) => {
    if (Object.prototype.hasOwnProperty.call(files, p)) {
      const content = typeof files[p] === 'string' ? files[p] : JSON.stringify(files[p]);
      return { isFile: () => true, isDirectory: () => false, size: content.length };
    }
    if (dirSet.has(p)) return { isFile: () => false, isDirectory: () => true, size: 0 };
    return null;
  };
  const readText = (p) => {
    if (!Object.prototype.hasOwnProperty.call(files, p)) return null;
    return typeof files[p] === 'string' ? files[p] : JSON.stringify(files[p]);
  };
  const readJson = (p) => {
    const raw = readText(p);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  };
  const checkCommand = (cmd) => commands[cmd] || { present: false, path: null, version: null };
  const probeTcp = async () => tcpOpen;
  return { stat, readText, readJson, checkCommand, probeTcp };
}

describe('rupro-diagnostic', () => {
  it('reports READY (exitCode 0) on a fully configured Apple Silicon Mac', async () => {
    const home = '/Users/student';
    const kbDir = '/Users/student/.cache/ruvnet-brain/kb';
    const runtime = ruproRuntimeDir({ home, platform: 'darwin' });
    const app = '/Applications/RuPro.app';
    const guide = '/mock/kb/capability-summaries/cognitum-rupro/CAPABILITIES.md';
    const stubs = makeStubs({
      dirs: [app, '/Applications/Xcode.app', runtime, `${home}/.rupro/setup`],
      files: {
        [`${app}/Contents/Info.plist`]: '<key>CFBundleShortVersionString</key><string>0.2.28</string>', // sync-version-ignore: RuPro app fixture version
        [`${runtime}/runtime-state.json`]: { pid: 4242, port: 8789 },
        [`${runtime}/listen-port.json`]: { port: 8789 },
        [`${runtime}/macos-profile-volume-v1.json`]: { ok: true },
        [`${home}/.rupro/setup/prereqs.lock`]: { version: 1, arch: 'arm64', items: { claude: { status: 'ok' } } },
        [`${kbDir}/repo-aliases.json`]: { 'cognitum-ruflo-ui': ['rupro', 'RuPro', 'RuFlo UI'] },
        [guide]: '# RuPro public guide',
      },
      commands: {
        claude: { present: true, path: '/usr/local/bin/claude', version: '2.1.0' }, // sync-version-ignore: external CLI fixture
        codex: { present: true, path: '/usr/local/bin/codex', version: '0.4.0' }, // sync-version-ignore: external CLI fixture
        gemini: { present: true, path: '/usr/local/bin/gemini', version: '0.2.0' }, // sync-version-ignore: external CLI fixture
        ruflo: { present: true, path: '/usr/local/bin/ruflo', version: '3.5.0' }, // sync-version-ignore: external CLI fixture
        gh: { present: true, path: '/opt/homebrew/bin/gh', version: '2.60.0' }, // sync-version-ignore: external CLI fixture
        git: { present: true, path: '/usr/bin/git', version: '2.45.0' }, // sync-version-ignore: external CLI fixture
        node: { present: true, path: '/opt/homebrew/bin/node', version: 'v24.21.0' }, // sync-version-ignore: external CLI fixture
        rustc: { present: true, path: '/Users/student/.cargo/bin/rustc', version: '1.88.0' }, // sync-version-ignore: external CLI fixture
      },
      tcpOpen: true,
    });

    const result = await diagnoseRuPro({
      home,
      platform: 'darwin',
      arch: 'arm64',
      kbDir,
      publicGuidePath: guide,
      ...stubs,
    });

    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.warnings).toEqual([]);
    expect(result.appVersion).toBe('0.2.28'); // sync-version-ignore: RuPro app fixture version
    expect(result.runtimeListening).toBe(true);
    expect(result.listenPort).toBe(8789);
    expect(result.presetReadiness).toEqual({ use: true, agents: true, develop: true });
    expect(result.failing).toEqual([]);
    const rendered = formatRuProDiagnostic(result);
    expect(rendered).toContain('✓ READY');
    expect(rendered).toContain('0.2.28'); // sync-version-ignore: RuPro app fixture version
  });

  it('fails clearly on Intel macOS and missing app / claude CLI', async () => {
    const home = '/Users/student';
    const stubs = makeStubs({
      commands: {
        git: { present: true, path: '/usr/bin/git', version: '2.45.0' }, // sync-version-ignore: external CLI fixture
        node: { present: true, path: '/usr/local/bin/node', version: 'v22.0.0' }, // sync-version-ignore: external CLI fixture
      },
    });

    const result = await diagnoseRuPro({
      home,
      platform: 'darwin',
      arch: 'x64',
      kbDir: '/Users/student/.cache/ruvnet-brain/kb',
      ...stubs,
    });

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.failing).toContain('host');
    expect(result.failing).toContain('app');
    expect(result.failing).toContain('agent-claude');
    expect(result.presetReadiness.use).toBe(false);
    const rendered = formatRuProDiagnostic(result);
    expect(rendered).toContain('✗ NEEDS SETUP');
    expect(rendered).toContain('Apple Silicon');
  });

  it('detects RuPro presence cleanly across platforms', () => {
    const home = '/Users/student';
    expect(isRuProPresent({ home, platform: 'darwin', stat: () => null })).toBe(false);
    const appPath = ruproAppCandidates({ home, platform: 'darwin' })[0];
    expect(isRuProPresent({ home, platform: 'darwin', stat: (p) => (p === appPath ? { isDirectory: () => true } : null) })).toBe(true);
  });

  it('registers RuPro aliases and fences cognitum-ruflo-ui in repo PRIVATE-STORES.json', () => {
    const kbDir = path.join(ROOT, 'kb');
    const aliases = loadRepoAliases(kbDir);
    expect(aliases['cognitum-ruflo-ui']).toBeDefined();
    expect(aliases['cognitum-ruflo-ui']).toContain('RuPro');
    expect(aliases['cognitum-ruflo-ui']).toContain('rupro');
    expect(aliases['cognitum-ruflo-ui']).toContain('RuFlo UI');
    expect(repositoryNames('RuPro', kbDir)).toContain('cognitum-ruflo-ui');

    const fence = JSON.parse(fs.readFileSync(path.join(kbDir, 'PRIVATE-STORES.json'), 'utf8'));
    expect(fence.privateStores).toContain('cognitum-ruflo-ui');
    expect(fence.details['cognitum-ruflo-ui']?.repo).toBe('cognitum-one/ruflo-ui');
    expect(fence.details['cognitum-ruflo-ui']?.visibility).toBe('private');
  });
});
