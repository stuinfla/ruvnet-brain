import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FAMILY, PLUGIN_MARKETPLACES } from '../../plugin/scripts/developer-update-policy.mjs';
import { synchronizePlugins } from '../../plugin/scripts/developer-update.mjs';
import { parseTrackedOwners, pendingRepos } from '../../scripts/ingest-new-repos.mjs';
import { getVersion } from '../../scripts/version.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONSOLE_MJS = path.join(REPO, 'scripts/onboarding-console.mjs');
const DECK_JS = path.join(REPO, 'console/command-deck.js');
const MC_JS = path.join(REPO, 'console/mission-control.js');
const APP_JS = path.join(REPO, 'console/app.js');

const cleanupFns = [];
afterEach(async () => {
  while (cleanupFns.length) {
    try { await cleanupFns.pop()(); } catch { /* ignore */ }
  }
});

function mkTmp(prefix = 'weftos-audit-') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanupFns.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function runConsoleSnippet(home, kbDir, code) {
  const runner = `const m = await import(${JSON.stringify(pathToFileURL(CONSOLE_MJS).href)});\n${code}`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', runner], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      RUVNET_CONSOLE_ROOT: home,
      RUVNET_BRAIN_HOME: path.join(home, '.cache', 'ruvnet-brain'),
      RUVNET_BRAIN_KB: kbDir,
      RUVNET_CONSOLE_DISABLE_BACKGROUND_REFRESH: '1',
    },
    encoding: 'utf8',
    timeout: 30_000,
  });
  return JSON.parse(out);
}

describe('Part 1 — console checklist, scheduler, trust advisorMode, and suite-update scope', () => {
  it('(a) setup checklist checks brainPower.off, config/savings routing, and strict aimdsOn', () => {
    const deck = fs.readFileSync(DECK_JS, 'utf8');
    expect(deck).toContain('const brainOn = brainPower.off !== true;');
    expect(deck).not.toContain('const brainOn = brainPower.enabled !== false;');
    expect(deck).toContain("const mhEnabled = (sec.config?.values?.routing ?? sec.savings?.routing ?? 'auto') !== 'off';");
    expect(deck).not.toContain("const mhEnabled = (sec.userSettings?.values?.routing || 'auto') !== 'off';");
    expect(deck).not.toContain('ok: aimdsOn || (gatesArmed !== null && gatesArmed > 0)');
    expect((deck.match(/\bok:\s*aimdsOn,/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(deck).toContain('mountCorpusFreshnessAndWeftos');
    expect(deck).toContain("fetch('/api/freshness')");
    expect(deck).toContain("'Corpus: unknown'");
  });

  it('mission-control treats on, active, and installed scheduler states as active/green', () => {
    const mc = fs.readFileSync(MC_JS, 'utf8');
    expect(mc).toContain("const schedOn = sched.state === 'on' || sched.state === 'active' || sched.state === 'installed';");
    expect(mc).toContain("h('span', { class: `chip ${schedOn ? 'tone-green' : 'tone-amber'}` }, sched.state || 'unknown')");
  });

  it('app.js removes fake static Advisor Mode preview and exposes dirty-gated suite-update scope checkboxes', () => {
    const app = fs.readFileSync(APP_JS, 'utf8');
    expect(app).not.toContain('preview · planned');
    expect(app).not.toContain('Advisor Mode is planned');
    expect(app).not.toContain('Today the switch is a preview');
    expect(app).toContain('t.advisorMode ?? LAST_ADVISOR_MODE');
    expect(app).toContain("id: 'suite-update-scope'");
    for (const key of ['homebrew', 'uv', 'cargo', 'native']) {
      expect(app).toContain(`scopeCheck('${key}'`);
    }
    expect(app).toContain("if (scopeEl?.dataset.dirty === '1') payload.scope = scopeEl.value;");
    expect(app).toContain("if (box?.dataset.dirty === '1') payload[key] = !!box.checked;");
    expect(app).toContain("postJSON('/api/suite-update', payload)");
    expect(app).not.toContain('dataset.initialized');
    expect(app).toContain("dataset.dirty !== '1'");
  });

  it('dead duplicate POST /api/tts is removed and /api/living-sources + /api/ask-story use INSTALLED_KB', () => {
    const serverSrc = fs.readFileSync(CONSOLE_MJS, 'utf8');
    expect((serverSrc.match(/url === '\/api\/tts'/g) || []).length).toBe(1);
    expect(serverSrc).toContain("aliases: ['agentics-videos']");
    expect(serverSrc).not.toContain("const kbDir = path.join(os.homedir(), '.cache', 'ruvnet-brain', 'kb');");
    expect(serverSrc).not.toContain('71.25% plain-English routing');
  });
});

describe('Part 1 — (b) brainVersionOnDisk(), detectProofOfLife(), and (e) gatherFreshness() + HTTP endpoints', () => {
  it('brainVersionOnDisk prefers newer package.json over older installed plugin, and newer plugin over older package', () => {
    const home = mkTmp('rnb-ver-');
    const kbDir = path.join(home, '.cache', 'ruvnet-brain', 'kb');
    fs.mkdirSync(kbDir, { recursive: true });
    const pkgVer = getVersion();
    const parts = pkgVer.split('.').map(Number);
    const olderVer = `${parts[0]}.${parts[1]}.${Math.max(0, parts[2] - 1)}`;
    const newerVer = `${parts[0]}.${parts[1]}.${parts[2] + 2}`;

    const olderPluginDir = path.join(home, '.claude/plugins/cache/ruvnet-brain', olderVer);
    fs.mkdirSync(olderPluginDir, { recursive: true });
    const installedJson = path.join(home, '.claude/plugins/installed_plugins.json');
    writeJson(installedJson, {
      plugins: { 'ruvnet-brain@ruvnet-brain': [{ scope: 'user', installPath: olderPluginDir, version: olderVer }] },
    });
    expect(runConsoleSnippet(home, kbDir, 'process.stdout.write(JSON.stringify({ v: m.brainVersionOnDisk() }));').v).toBe(pkgVer);

    const newerPluginDir = path.join(home, '.claude/plugins/cache/ruvnet-brain', newerVer);
    fs.mkdirSync(newerPluginDir, { recursive: true });
    writeJson(installedJson, {
      plugins: { 'ruvnet-brain@ruvnet-brain': [{ scope: 'user', installPath: newerPluginDir, version: newerVer }] },
    });
    expect(runConsoleSnippet(home, kbDir, 'process.stdout.write(JSON.stringify({ v: m.brainVersionOnDisk() }));').v).toBe(newerVer);
  });

  it('detectProofOfLife does not label a newer KB generation as out of date', () => {
    const home = mkTmp('rnb-pol-');
    const kbDir = path.join(home, '.cache', 'ruvnet-brain', 'kb');
    fs.mkdirSync(kbDir, { recursive: true });
    const pkgVer = getVersion();
    const parts = pkgVer.split('.').map(Number);
    const aheadVer = `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
    fs.writeFileSync(path.join(kbDir, 'alpha.big.rvf'), 'stub');
    writeJson(path.join(kbDir, 'RVF-GENERATIONS.json'), {
      brainVersion: aheadVer,
      releaseTag: `v${aheadVer}`,
      stores: { alpha: { sha256: '0'.repeat(64) } },
    });
    const res = runConsoleSnippet(home, kbDir, 'process.stdout.write(JSON.stringify(m.detectProofOfLife({ uncached: true })));');
    const vs = res.problems.find((p) => p.id === 'version-sync');
    expect(vs).toBeTruthy();
    expect(vs.title).toContain(`ahead of running package (${pkgVer})`);
    expect(vs.title).not.toContain('out of date');
    expect(vs.fixable).toBe(false);
    const acc = res.verified.find((v) => v.area === 'Accuracy Check');
    expect(acc?.text).not.toContain('71.25%');
  });

  it('gatherFreshness reports corpus status, WeftOS stores, and hung developer-update.lock (>2h)', () => {
    const home = mkTmp('rnb-fresh-');
    const brainHome = path.join(home, '.cache', 'ruvnet-brain');
    const kbDir = path.join(brainHome, 'kb');
    fs.mkdirSync(kbDir, { recursive: true });
    fs.writeFileSync(path.join(kbDir, 'weftos.big.rvf'), 'abc');
    fs.writeFileSync(path.join(kbDir, 'agent-skills.big.rvf'), 'defg');
    writeJson(path.join(brainHome, 'corpus-freshness-status.json'), {
      schemaVersion: 2,
      ok: false,
      corpusOk: false,
      issuesOk: true,
      checkedAt: '2026-12-25T23:00:00.000Z',
      maxHours: 36,
      corpusProblems: ['Local public KB is 48.0h old'],
      issueProblems: [],
      surfaces: { local: { ok: false, ageHours: 48 } },
    });
    const lockDir = path.join(brainHome, 'developer-update.lock');
    fs.mkdirSync(lockDir, { recursive: true });
    const threeHoursAgo = new Date(Date.now() - 3 * 3600_000).toISOString();
    writeJson(path.join(lockDir, 'owner.json'), {
      pid: process.pid,
      token: 'tok-1234567890abcdef',
      startedAt: threeHoursAgo,
    });

    const data = runConsoleSnippet(home, kbDir, 'process.stdout.write(JSON.stringify(m.gatherFreshness()));');
    expect(data.ok).toBe(true);
    expect(data.corpus.available).toBe(true);
    expect(data.corpus.corpusOk).toBe(false);
    expect(data.corpus.problems).toEqual(['Local public KB is 48.0h old']);
    expect(data.weftos.presentCount).toBe(2);
    expect(data.weftos.totalChecked).toBe(4);
    expect(data.weftos.stores.find((s) => s.store === 'weftos')?.present).toBe(true);
    expect(data.weftos.stores.find((s) => s.store === 'weftos-cogs')?.present).toBe(false);
    expect(data.lock.possiblyHung).toBe(true);
    expect(data.lock.ageHours).toBeGreaterThanOrEqual(2.9);
  });

  it('serves GET /api/freshness, enriches /api/update-inventory, and maps agentics-videos.big.rvf in /api/living-sources', async () => {
    const home = mkTmp('rnb-http-');
    const brainHome = path.join(home, '.cache', 'ruvnet-brain');
    const kbDir = path.join(brainHome, 'kb');
    fs.mkdirSync(kbDir, { recursive: true });
    fs.writeFileSync(path.join(kbDir, 'weftos-cogs.big.rvf'), 'bytes');
    fs.writeFileSync(path.join(kbDir, 'agentics-videos.big.rvf'), 'video-bytes');
    writeJson(path.join(kbDir, 'agentics-videos.meta.json'), {
      entries: { e1: { title: 'Agentics Live Demo', preview: 'Timestamped walkthrough of swarm routing' } },
    });

    const runner = `
      const m = await import(${JSON.stringify(pathToFileURL(CONSOLE_MJS).href)});
      const srv = m.startServer({ port: 0, open: false, cwd: ${JSON.stringify(home)} });
      srv.once('listening', () => process.stdout.write('READY:' + srv.address().port + '\\n'));
      process.on('SIGTERM', () => srv.close(() => process.exit(0)));
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', runner], {
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        RUVNET_CONSOLE_ROOT: home,
        RUVNET_BRAIN_HOME: brainHome,
        RUVNET_BRAIN_KB: kbDir,
        RUVNET_CONSOLE_DISABLE_BACKGROUND_REFRESH: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    cleanupFns.push(() => new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      child.kill('SIGTERM');
      setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 2000);
    }));

    const port = await new Promise((resolve, reject) => {
      let buf = '';
      let err = '';
      const t = setTimeout(() => reject(new Error(`boot timeout: ${err}`)), 20_000);
      child.stdout.on('data', (d) => {
        buf += d.toString();
        const m = /READY:(\d+)/.exec(buf);
        if (m) { clearTimeout(t); resolve(Number(m[1])); }
      });
      child.stderr.on('data', (d) => { err += d.toString(); });
      child.once('exit', (code) => { clearTimeout(t); reject(new Error(`exited ${code}: ${err}`)); });
    });

    const freshRes = await fetch(`http://127.0.0.1:${port}/api/freshness`);
    expect(freshRes.status).toBe(200);
    const freshJson = await freshRes.json();
    expect(freshJson.weftos.presentCount).toBe(1);
    expect(freshJson.weftos.stores.find((s) => s.store === 'weftos-cogs')?.present).toBe(true);
    expect(freshJson.lock.state).toBe('idle');
    expect(freshJson.lock.possiblyHung).toBe(false);

    const invRes = await fetch(`http://127.0.0.1:${port}/api/update-inventory`);
    expect(invRes.status).toBe(200);
    const invJson = await invRes.json();
    expect(invJson.freshness?.weftos?.presentCount).toBe(1);

    const livingRes = await fetch(`http://127.0.0.1:${port}/api/living-sources`);
    expect(livingRes.status).toBe(200);
    const livingJson = await livingRes.json();
    const talks = livingJson.sources.find((s) => s.id === 'agentics-friday-talks');
    expect(talks?.present).toBe(true);
    expect(talks?.storeId).toBe('agentics-videos');
    expect(talks?.itemCount).toBe(1);
  });
});

describe('Part 2 — (c) WeftOS updater policy & multi-org nightly discovery', () => {
  it('developer-update-policy recognizes weftos, @weftos/*, and weftos marketplace', () => {
    expect(FAMILY.test('weftos')).toBe(true);
    expect(FAMILY.test('weftos-cli')).toBe(true);
    expect(FAMILY.test('@weftos/core')).toBe(true);
    expect(PLUGIN_MARKETPLACES.has('weftos')).toBe(true);
  });

  it('ingest-new-repos defaults to ruvnet + WeftOS, honors overrides, and filters both strings and objects', () => {
    expect(parseTrackedOwners({})).toEqual(['ruvnet', 'WeftOS']);
    expect(parseTrackedOwners({ RUVNET_ORG_OWNER: 'custom-org' })).toEqual(['custom-org']);
    expect(parseTrackedOwners({ RUVNET_ORG_OWNERS: 'ruvnet, WeftOS, extra-org, ruvnet' })).toEqual(['ruvnet', 'WeftOS', 'extra-org']);
    expect(parseTrackedOwners({ RUVNET_ORG_OWNER: 'solo', RUVNET_ORG_OWNERS: 'a,b' })).toEqual(['solo']);

    const kbDir = mkTmp('ingest-pending-');
    fs.writeFileSync(path.join(kbDir, 'existing.big.rvf'), 'ok');
    expect(pendingRepos(['existing', 'brand-new'], kbDir)).toEqual(['brand-new']);
    expect(pendingRepos([
      { owner: 'ruvnet', name: 'existing' },
      { owner: 'WeftOS', name: 'weftos-cogs' },
    ], kbDir)).toEqual([{ owner: 'WeftOS', name: 'weftos-cogs' }]);
  });
});

describe('Part 3 — (d) skill-creator known-marketplace-remote-commit verification', () => {
  function setupOfficialPlugin({ recordedAfter, createInstallDir = true, installAsFile = false, useGit = false, version = null } = {}) {
    const home = mkTmp('skill-creator-');
    const marketDir = path.join(home, '.claude/plugins/marketplaces/claude-plugins-official');
    const pluginSrc = path.join(marketDir, 'plugins/skill-creator');
    fs.mkdirSync(path.join(pluginSrc, '.claude-plugin'), { recursive: true });
    writeJson(path.join(marketDir, '.claude-plugin/marketplace.json'), {
      plugins: [{ name: 'skill-creator', source: './plugins/skill-creator', ...(version ? { version } : {}) }],
    });
    writeJson(path.join(pluginSrc, '.claude-plugin/plugin.json'), {
      name: 'skill-creator',
      ...(version ? { version } : {}),
    });
    const remoteHead = 'a'.repeat(40);
    const oldCommit = 'b'.repeat(40);
    const installPath = path.join(home, '.claude/plugins/cache/claude-plugins-official/skill-creator/local');
    fs.mkdirSync(installPath, { recursive: true });
    const installedFile = path.join(home, '.claude/plugins/installed_plugins.json');
    writeJson(installedFile, {
      plugins: {
        'skill-creator@claude-plugins-official': [{
          scope: 'user',
          installPath,
          version: version || 'unknown',
          gitCommitSha: oldCommit,
        }],
      },
    });
    writeJson(path.join(home, '.claude/plugins/known_marketplaces.json'), {
      'claude-plugins-official': {
        installLocation: marketDir,
        source: { source: 'github', repo: 'anthropics/claude-plugins-official' },
      },
    });
    const run = (_cmd, args) => {
      if (args[0] === '-C') {
        if (useGit) return remoteHead;
        throw new Error('not a git repo');
      }
      if (args[0] === 'ls-remote') return `${remoteHead}\tHEAD\n`;
      if (args[0] === 'plugin' && args[1] === 'update') {
        let nextPath = createInstallDir ? installPath : path.join(home, 'missing-dir');
        if (installAsFile) {
          nextPath = path.join(home, 'not-a-dir');
          fs.writeFileSync(nextPath, 'file');
        }
        writeJson(installedFile, {
          plugins: {
            'skill-creator@claude-plugins-official': [{
              scope: 'user',
              installPath: nextPath,
              version: version || 'unknown',
              gitCommitSha: recordedAfter,
            }],
          },
        });
        return '{}';
      }
      return '{}';
    };
    return { home, remoteHead, oldCommit, run };
  }

  it('reports UPDATED when subdir gitCommitSha changed and CURRENT when it was a no-op, both with providerMetadataDiscrepancy', async () => {
    const subdirSha = 'c'.repeat(40);
    const changed = setupOfficialPlugin({ recordedAfter: subdirSha });
    const resChanged = await synchronizePlugins(changed.run, false, [], {
      home: changed.home,
      scope: 'all',
      locate: (n) => (n === 'claude' ? '/fixture/claude' : null),
    });
    expect(resChanged.steps[0].state).toBe('UPDATED');
    expect(resChanged.steps[0].sourceCommitMatched).toBe(false);
    expect(resChanged.steps[0].actualClaudeSourceMatched).toBe(false);
    expect(resChanged.steps[0].providerMetadataDiscrepancy).toEqual({
      recordedCommit: subdirSha,
      pinnedCommit: changed.remoteHead,
      proof: 'known-marketplace-remote-commit',
      installPathVerified: true,
    });

    const unchanged = setupOfficialPlugin({ recordedAfter: 'b'.repeat(40) });
    const resUnchanged = await synchronizePlugins(unchanged.run, false, [], {
      home: unchanged.home,
      scope: 'all',
      locate: (n) => (n === 'claude' ? '/fixture/claude' : null),
    });
    expect(resUnchanged.steps[0].state).toBe('CURRENT');
    expect(resUnchanged.steps[0].sourceCommitMatched).toBe(false);
    expect(resUnchanged.steps[0].actualClaudeSourceMatched).toBe(false);
    expect(resUnchanged.steps[0].providerMetadataDiscrepancy).toEqual({
      recordedCommit: unchanged.oldCommit,
      pinnedCommit: unchanged.remoteHead,
      proof: 'known-marketplace-remote-commit',
      installPathVerified: true,
    });
  });

  it('still rejects missing installPath, non-directory installPath, or invalid gitCommitSha for known-marketplace-remote-commit', async () => {
    const badPath = setupOfficialPlugin({ recordedAfter: 'c'.repeat(40), createInstallDir: false });
    await expect(synchronizePlugins(badPath.run, false, [], {
      home: badPath.home, scope: 'all', locate: (n) => (n === 'claude' ? '/fixture/claude' : null),
    })).rejects.toThrow(/plugin target not verified/);

    const filePath = setupOfficialPlugin({ recordedAfter: 'c'.repeat(40), installAsFile: true });
    await expect(synchronizePlugins(filePath.run, false, [], {
      home: filePath.home, scope: 'all', locate: (n) => (n === 'claude' ? '/fixture/claude' : null),
    })).rejects.toThrow(/plugin target not verified/);

    const badSha = setupOfficialPlugin({ recordedAfter: 'not-a-sha' });
    await expect(synchronizePlugins(badSha.run, false, [], {
      home: badSha.home, scope: 'all', locate: (n) => (n === 'claude' ? '/fixture/claude' : null),
    })).rejects.toThrow(/plugin target not verified/);
  });

  it('keeps strict verification for refreshed-marketplace-commit', async () => {
    const gitMarket = setupOfficialPlugin({ recordedAfter: 'c'.repeat(40), useGit: true });
    await expect(synchronizePlugins(gitMarket.run, false, [], {
      home: gitMarket.home, scope: 'all', locate: (n) => (n === 'claude' ? '/fixture/claude' : null),
    })).rejects.toThrow(/plugin target not verified/);
  });
});
