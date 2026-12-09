import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  saveProjectDials,
  loadProjectDials,
  resolveProjectDials,
  removeProjectDials,
  loadEffectiveSettings,
  saveSettings,
} from '../../plugin/scripts/user-settings.mjs';
import { resolveCorpusMode, resolveRoutingDecision } from '../../plugin/mcp/hosted-proxy.mjs';
import { buildProjectMcpConfig, applyProjectScopeInstall } from '../../plugin/scripts/project-scope-config.mjs';
import { readCorpusFreshness } from '../../kb/hosted-worker.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

function mkTempDir(prefix = 'rnb-dials-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('per-project 3-dial settings and project-scoped install', () => {
  it('stores and resolves owner-local per-project dials with longest-prefix match and ignores repo files', () => {
    const tmp = mkTempDir();
    const dialsFile = path.join(tmp, 'config', 'project-dials.json');
    const settingsFile = path.join(tmp, 'config', 'settings.json');
    const clientRepo = path.join(tmp, 'workshop', 'client-a');
    const subDir = path.join(clientRepo, 'src', 'nested');
    fs.mkdirSync(subDir, { recursive: true });

    // Even if a cloned repo ships a spoofed file inside the repo, owner-local dials ignore it.
    fs.mkdirSync(path.join(clientRepo, '.ruvnet-brain'), { recursive: true });
    fs.writeFileSync(path.join(clientRepo, '.ruvnet-brain', 'settings.json'), JSON.stringify({ corpusMode: 'hosted' }));

    // User-level default is hosted, while client-a is dialed to local + pinned.
    saveSettings({ corpusMode: 'hosted' }, { file: settingsFile });
    const saved = saveProjectDials(clientRepo, {
      scope: 'project',
      corpusMode: 'local',
      updatePolicy: 'pinned',
      pinnedVersion: PKG_VERSION,
      knowledgeAutoUpdate: true,
    }, { file: dialsFile });
    expect(saved.ok).toBe(true);

    const match = resolveProjectDials(subDir, { file: dialsFile });
    expect(match.matched).toBe(true);
    expect(match.dials.corpusMode).toBe('local');
    expect(match.dials.updatePolicy).toBe('pinned');
    expect(match.dials.pinnedVersion).toBe(PKG_VERSION);
    expect(match.dials.knowledgeAutoUpdate).toBe(true);

    const eff = loadEffectiveSettings(settingsFile, { cwd: subDir, projectDialsFile: dialsFile, env: {} });
    expect(eff.values.corpusMode).toBe('local');
    expect(eff.values.updatePolicy).toBe('pinned');

    // Hosted proxy honors per-project local override even when user default is hosted.
    const routed = resolveCorpusMode({ settingsFile, projectDialsFile: dialsFile, cwd: subDir, env: {} });
    expect(routed.corpusMode).toBe('local');
    expect(routed.reason).toBe('project-dials');

    const decision = resolveRoutingDecision({
      args: { query: 'How does RuVector work?' },
      settingsFile,
      projectDialsFile: dialsFile,
      cwd: subDir,
      env: {},
      home: tmp,
    });
    expect(decision.action).toBe('local');

    // Removing project dials restores user default cleanly.
    const rem = removeProjectDials(clientRepo, { file: dialsFile });
    expect(rem.ok).toBe(true);
    expect(rem.removed).toBe(true);
    expect(loadProjectDials({ file: dialsFile }).projects).toEqual({});
  });

  it('honors project scope=off to keep a private room completely quiet', () => {
    const tmp = mkTempDir();
    const dialsFile = path.join(tmp, 'config', 'project-dials.json');
    const settingsFile = path.join(tmp, 'config', 'settings.json');
    const quietRepo = path.join(tmp, 'quiet-room');
    fs.mkdirSync(quietRepo, { recursive: true });

    saveProjectDials(quietRepo, { scope: 'off' }, { file: dialsFile });
    const decision = resolveRoutingDecision({
      args: { query: 'What is Ruflo?' },
      settingsFile,
      projectDialsFile: dialsFile,
      cwd: quietRepo,
      env: {},
      home: tmp,
    });
    expect(decision.action).toBe('brain-off');
    expect(decision.reason).toBe('project-scope-off');
  });

  it('--print-config writes zero files and outputs valid hosted and local .mcp.json snippets', () => {
    const hosted = buildProjectMcpConfig({ corpusMode: 'hosted' });
    expect(hosted.mcpServers['ruvnet-brain']).toEqual({
      type: 'http',
      url: 'https://ruvnet-brain.isovision.ai/mcp',
    });

    const localPinned = buildProjectMcpConfig({
      corpusMode: 'local',
      pinnedVersion: PKG_VERSION,
      kbDir: '/shared/kb',
    });
    expect(localPinned.mcpServers['ruvnet-brain'].args).toEqual(['-y', `ruvnet-brain@${PKG_VERSION}`, '--mcp']);
    expect(localPinned.mcpServers['ruvnet-brain'].env.RUVNET_CORPUS_MODE).toBe('local');
    expect(localPinned.mcpServers['ruvnet-brain'].env.RUVNET_BRAIN_KB).toBe('/shared/kb');

    // Live CLI test of --print-config in an empty directory — must write ZERO files.
    const tmp = mkTempDir();
    const out = execFileSync(process.execPath, [
      path.join(ROOT, 'bin', 'install.mjs'),
      '--print-config', '--corpus-mode', 'hosted',
    ], { cwd: tmp, encoding: 'utf8' });
    const parsed = JSON.parse(out);
    expect(parsed.mcpServers['ruvnet-brain'].url).toBe('https://ruvnet-brain.isovision.ai/mcp');
    expect(fs.readdirSync(tmp)).toEqual([]);
  });

  it('--scope project writes ONLY .mcp.json (preserving sibling servers) and owner dials, touching zero user files', () => {
    const tmp = mkTempDir();
    const fakeHome = path.join(tmp, 'home');
    const projectDir = path.join(tmp, 'room-1');
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, '.mcp.json'), JSON.stringify({
      mcpServers: { otherTool: { command: 'node', args: ['other.js'] } },
    }, null, 2));

    const res = applyProjectScopeInstall({
      projectDir,
      corpusMode: 'local',
      updatePolicy: 'pinned',
      pinnedVersion: PKG_VERSION,
      home: fakeHome,
      env: {},
    });
    expect(res.ok).toBe(true);
    const mcp = JSON.parse(fs.readFileSync(path.join(projectDir, '.mcp.json'), 'utf8'));
    expect(mcp.mcpServers.otherTool).toEqual({ command: 'node', args: ['other.js'] });
    expect(mcp.mcpServers['ruvnet-brain'].args).toEqual(['-y', `ruvnet-brain@${PKG_VERSION}`, '--mcp']);
    // Zero ~/.claude, ~/.codex, or ~/Library files created!
    expect(fs.existsSync(path.join(fakeHome, '.claude'))).toBe(false);
    expect(fs.existsSync(path.join(fakeHome, '.codex'))).toBe(false);
    expect(fs.existsSync(path.join(fakeHome, 'Library'))).toBe(false);
    expect(fs.existsSync(path.join(fakeHome, '.config', 'ruvnet-brain', 'project-dials.json'))).toBe(true);

    // --scope off writes zero .mcp.json and saves scope=off cleanly
    const offRoom = path.join(tmp, 'room-off');
    fs.mkdirSync(offRoom, { recursive: true });
    const offRes = applyProjectScopeInstall({ projectDir: offRoom, scope: 'off', home: fakeHome, env: {} });
    expect(offRes.ok).toBe(true);
    expect(offRes.mcpFile).toBeNull();
    expect(offRes.dials).toEqual({ scope: 'off' });
    expect(fs.existsSync(path.join(offRoom, '.mcp.json'))).toBe(false);
  });

  it('readCorpusFreshness reads SOURCE.json builtUtc, corpusReleaseTag, brainVersion, and worksWithBrain', () => {
    const kb = mkTempDir('rnb-fresh-');
    fs.writeFileSync(path.join(kb, 'SOURCE.json'), JSON.stringify({
      brainVersion: PKG_VERSION,
      worksWithBrain: '>=5.0.0 <6.0.0', // sync-version-ignore: compatibility range fixture
      releaseTag: `v${PKG_VERSION}`,
      corpusReleaseTag: 'corpus-sha256-abc123',
      corpusGeneration: '2026-12-08T06:00:00Z',
      builtUtc: '2026-12-08T06:00:00.000Z',
    }));
    const freshness = readCorpusFreshness(kb, { discoverFn: () => ['ruflo', 'ruvector'] });
    expect(freshness.tag).toBe('corpus-sha256-abc123');
    expect(freshness.gen).toBe('2026-12-08T06:00:00Z');
    expect(freshness.builtAt).toBe('2026-12-08T06:00:00.000Z');
    expect(freshness.brainVersion).toBe(PKG_VERSION);
    expect(freshness.worksWithBrain).toBe('>=5.0.0 <6.0.0'); // sync-version-ignore: compatibility range fixture
    expect(freshness.ageHours).toBeGreaterThanOrEqual(0);
  });
});
