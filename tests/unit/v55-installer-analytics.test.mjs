import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  parseInstallFlags,
  resolveCorpusModeForInstall,
  applyInstallProfileSettings,
  printDryRunSummary,
  ENTERPRISE_DEFAULTS,
} from '../../bin/install.mjs';
import { loadSettings } from '../../plugin/scripts/user-settings.mjs';
import { readTelemetry } from '../../explainer/api/admin-stats.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const INSTALL_SH = path.join(ROOT, 'bin', 'install.sh');
const INSTALL_MJS = path.join(ROOT, 'bin', 'install.mjs');
const ADMIN_JS = path.join(ROOT, 'explainer', 'admin.js');

const KV_ENV_KEYS = [
  'KV_REST_API_URL',
  'KV_REST_API_TOKEN',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
];
const savedEnv = {};

beforeEach(() => {
  for (const k of KV_ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('bin/install.sh POSIX bootstrapper', () => {
  it('passes sh -n POSIX syntax check, wraps execution in main(), and contains zero sudo', () => {
    const res = spawnSync('sh', ['-n', INSTALL_SH], { encoding: 'utf8' });
    expect(res.status, res.stderr).toBe(0);

    const src = fs.readFileSync(INSTALL_SH, 'utf8');
    expect(src.startsWith('#!/bin/sh\n')).toBe(true);
    expect(src).toMatch(/^main\(\)\s*\{/m);
    expect(src).toMatch(/^main "\$@"\s*$/m);
    expect(src).not.toMatch(/\bsudo\b/i);
    expect(src).toContain('crypto.verify(null,');
    expect(src).toContain('SHA256SUMS.txt');
    expect(src).toContain('SHA256SUMS.sig');
  });

  it('prints exact plan on --dry-run --profile enterprise and exits 0 without touching disk', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-install-sh-dry-'));
    try {
      const res = spawnSync('sh', [INSTALL_SH, '--dry-run', '--profile', 'enterprise'], {
        encoding: 'utf8',
        env: { ...process.env, HOME: tmpHome, RUVNET_BRAIN_KB: '', RUVNET_SETTINGS_FILE: '' },
      });
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).toContain('Profile:       enterprise');
      expect(res.stdout).toContain('Corpus mode:   local');
      expect(res.stdout).toContain('https://github.com/stuinfla/ruvnet-brain/releases/latest/download/SHA256SUMS.txt');
      expect(res.stdout).toContain('https://github.com/stuinfla/ruvnet-brain/releases/latest/download/SHA256SUMS.sig');
      expect(res.stdout).toContain('https://github.com/stuinfla/ruvnet-brain/releases/latest/download/ruvnet-brain-<version>.tgz');
      expect(res.stdout).toContain('https://github.com/stuinfla/ruvnet-brain/releases/latest/download/ruvnet-brain.zip');
      expect(res.stdout).toContain('https://github.com/stuinfla/ruvnet-brain/releases/latest/download/ruvnet-brain.zip.sig');
      expect(res.stdout).toContain('Ed25519 verify');
      expect(res.stdout).toContain('SHA-256 verify');
      expect(res.stdout).toContain(path.join(tmpHome, '.cache', 'ruvnet-brain', 'kb'));
      expect(res.stdout).toContain(path.join(tmpHome, '.config', 'ruvnet-brain', 'settings.json'));
      // Zero disk writes under HOME
      expect(fs.readdirSync(tmpHome)).toEqual([]);
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});

describe('bin/install.mjs profile flags, corpus mode resolution, and dry-run', () => {
  it('parseInstallFlags parses --profile builder|enterprise, --dry-run, --local, and rejects invalid profiles', () => {
    expect(parseInstallFlags([])).toMatchObject({
      profile: 'builder',
      profileExplicit: false,
      dryRun: false,
      local: false,
      error: null,
    });
    expect(parseInstallFlags(['--profile', 'enterprise', '--dry-run'])).toMatchObject({
      profile: 'enterprise',
      profileExplicit: true,
      dryRun: true,
      plan: true,
      error: null,
    });
    expect(parseInstallFlags(['--profile=builder', '--local'])).toMatchObject({
      profile: 'builder',
      profileExplicit: true,
      local: true,
      error: null,
    });
    expect(parseInstallFlags(['--profile', 'invalid']).error).toContain('invalid --profile');
    expect(parseInstallFlags(['--profile']).error).toContain('--profile requires a value');
  });

  it('resolveCorpusModeForInstall defaults fresh builder to hosted, enterprise to local, and preserves existing local KB upgrades', () => {
    const builderFlags = parseInstallFlags(['--profile', 'builder']);
    const builderLocalFlags = parseInstallFlags(['--profile', 'builder', '--local']);
    const enterpriseFlags = parseInstallFlags(['--profile', 'enterprise']);

    expect(resolveCorpusModeForInstall({ existingKbPresent: false, flags: builderFlags })).toBe('hosted');
    expect(resolveCorpusModeForInstall({ existingKbPresent: false, flags: builderLocalFlags })).toBe('local');
    expect(resolveCorpusModeForInstall({ existingKbPresent: false, flags: enterpriseFlags })).toBe('local');
    // Existing v5.0-v5.4 local KB upgrade MUST preserve local even without --local
    expect(resolveCorpusModeForInstall({ existingKbPresent: true, flags: builderFlags })).toBe('local');
    expect(resolveCorpusModeForInstall({ existingKbPresent: true, flags: parseInstallFlags([]) })).toBe('local');
  });

  it('applyInstallProfileSettings writes valid v1 settings envelope readable by loadSettings() and honors --local', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-profile-settings-'));
    try {
      const settingsPath = path.join(tmpDir, 'config', 'settings.json');
      const policyPath = path.join(tmpDir, 'etc', 'policy.json');
      const noPolicyPath = path.join(tmpDir, 'etc', 'absent-policy.json');
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      fs.mkdirSync(path.dirname(policyPath), { recursive: true });
      fs.writeFileSync(settingsPath, JSON.stringify({
        version: 1,
        settings: { corpusMode: 'hosted', advocacy: 3 },
      }, null, 2));
      const adminPolicyRaw = JSON.stringify({ enforced: true, corpusMode: 'local' });
      fs.writeFileSync(policyPath, adminPolicyRaw);

      // Explicit --local overrides prior hosted setting and writes valid v1 envelope
      const localRes = applyInstallProfileSettings({
        profile: 'builder',
        corpusMode: 'local',
        local: true,
        settingsPath,
        policyPath: noPolicyPath,
      });
      expect(localRes.written.version).toBe(1);
      expect(localRes.written.settings.corpusMode).toBe('local');
      expect(localRes.written.settings.advocacy).toBe(3);

      const loadedLocal = loadSettings(settingsPath, { policyFile: noPolicyPath });
      expect(loadedLocal.healthy).toBe(true);
      expect(loadedLocal.values.corpusMode).toBe('local');
      expect(loadedLocal.values.advocacy).toBe(3);

      // Enterprise profile writes ENTERPRISE_DEFAULTS in v1 envelope without touching admin policy.json
      const res = applyInstallProfileSettings({
        profile: 'enterprise',
        settingsPath,
        policyPath,
      });

      expect(res.adminPolicyPresent).toBe(true);
      const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      expect(saved.version).toBe(1);
      expect(saved.settings).toMatchObject({
        advocacy: 3,
        ...ENTERPRISE_DEFAULTS,
      });

      const loadedEnt = loadSettings(settingsPath, { policyFile: noPolicyPath });
      expect(loadedEnt.healthy).toBe(true);
      expect(loadedEnt.values.corpusMode).toBe('local');
      expect(loadedEnt.values.advisorMode).toBe('read-only');
      expect(loadedEnt.values.updatePolicy).toBe('manual');

      // Admin policy must remain byte-for-byte untouched
      expect(fs.readFileSync(policyPath, 'utf8')).toBe(adminPolicyRaw);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('node bin/install.mjs --dry-run --profile enterprise prints exact summary and writes zero files', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-install-mjs-dry-'));
    try {
      const out = execFileSync(process.execPath, [INSTALL_MJS, '--dry-run', '--profile', 'enterprise'], {
        encoding: 'utf8',
        env: { ...process.env, HOME: tmpHome, RUVNET_BRAIN_KB: '', RUVNET_SETTINGS_FILE: '' },
      });
      expect(out).toContain('Profile:       enterprise');
      expect(out).toContain('Corpus mode:   local');
      expect(out).toContain('advisorMode=read-only');
      expect(out).toContain('updatePolicy=manual');
      expect(out).toContain(path.join(tmpHome, '.cache', 'ruvnet-brain', 'kb'));
      expect(out).toContain(path.join(tmpHome, '.config', 'ruvnet-brain', 'settings.json'));
      // Zero installer disk writes under HOME (ignore npm's own ~/.npm cache dir if an imported module probes npm prefix)
      expect(fs.existsSync(path.join(tmpHome, '.cache'))).toBe(false);
      expect(fs.existsSync(path.join(tmpHome, '.config'))).toBe(false);
      expect(fs.readdirSync(tmpHome).filter((entry) => entry !== '.npm')).toEqual([]);
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it('printDryRunSummary ignores a .codex/tmp-only scratch dir and detects real ~/.codex hosts (#541)', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-dry-codex-'));
    const savedHome = process.env.HOME;
    const savedUserProfile = process.env.USERPROFILE;
    try {
      process.env.HOME = tmpHome;
      process.env.USERPROFILE = tmpHome;
      fs.mkdirSync(path.join(tmpHome, '.codex', 'tmp'), { recursive: true });
      const lines = [];
      const scratch = printDryRunSummary({ log: (line) => lines.push(line) });
      expect(scratch.detectedHosts).not.toContain('codex');

      fs.writeFileSync(path.join(tmpHome, '.codex', 'config.toml'), '');
      const real = printDryRunSummary({ log: () => {} });
      expect(real.detectedHosts).toContain('codex');
    } finally {
      process.env.HOME = savedHome;
      if (savedUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = savedUserProfile;
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});

describe('explainer hosted MCP analytics (admin-stats.mjs + admin.js)', () => {
  it('readTelemetry queries SCARD rb:dau:<day>, HGETALL rb:clients:<day>, and HGETALL rb:sources:<day>', async () => {
    process.env.KV_REST_API_URL = 'https://kv.example.test';
    process.env.KV_REST_API_TOKEN = 'secret-kv';

    let sentCmds = null;
    vi.stubGlobal('fetch', vi.fn(async (_url, opts) => {
      sentCmds = JSON.parse(opts.body);
      const results = sentCmds.map(([cmd, key], idx) => {
        if (cmd === 'HGETALL' && key === 'rb:totals') {
          return { result: ['install', '5', 'search', '20', 'session', '8', 'console', '2'] };
        }
        if (cmd === 'HGETALL' && key === 'rb:versions') {
          return { result: ['vA', '5'] };
        }
        if (cmd === 'SCARD' && key.startsWith('rb:dau:')) {
          const isToday = sentCmds.findIndex((c) => c[0] === 'SCARD' && c[1].startsWith('rb:dau:')) === idx;
          return { result: isToday ? 12 : 4 };
        }
        if (cmd === 'HGETALL' && key.startsWith('rb:clients:')) {
          const isToday = sentCmds.findIndex((c) => c[0] === 'HGETALL' && c[1].startsWith('rb:clients:')) === idx;
          return { result: isToday ? ['claude', '7', 'codex', '3', 'antigravity', '2', 'grok', '1'] : [] };
        }
        if (cmd === 'HGETALL' && key.startsWith('rb:sources:')) {
          const isToday = sentCmds.findIndex((c) => c[0] === 'HGETALL' && c[1].startsWith('rb:sources:')) === idx;
          return { result: isToday ? ['agent', '9', 'user', '3', 'hook', '1'] : [] };
        }
        return { result: [] };
      });
      return { ok: true, json: async () => results };
    }));

    const tel = await readTelemetry(7);
    expect(tel.configured).toBe(true);
    expect(sentCmds.filter((c) => c[0] === 'SCARD' && c[1].startsWith('rb:dau:'))).toHaveLength(7);
    expect(sentCmds.filter((c) => c[0] === 'HGETALL' && c[1].startsWith('rb:clients:'))).toHaveLength(7);
    expect(sentCmds.filter((c) => c[0] === 'HGETALL' && c[1].startsWith('rb:sources:'))).toHaveLength(7);

    expect(tel.hosted.dauToday).toBe(12);
    expect(tel.hosted.dauDaily).toHaveLength(7);
    expect(tel.hosted.dauDaily[0].count).toBe(12);
    expect(tel.hosted.dauDaily[1].count).toBe(4);
    expect(tel.hosted.clients).toEqual({ claude: 7, codex: 3, antigravity: 2, grok: 1 });
    expect(tel.hosted.sources).toEqual({ agent: 9, user: 3, hook: 1 });
  });

  it('admin.js renders hosted DAU, editor split, source split, and Hetzner runbook link cleanly', async () => {
    const elements = new Map();
    const select = (key) => {
      if (!elements.has(key)) {
        elements.set(key, { innerHTML: '', textContent: '', addEventListener() {}, classList: { add() {}, remove() {} } });
      }
      return elements.get(key);
    };
    const store = new Map([['rb-admin-token', 'fixture-only']]);
    const payload = {
      generatedAt: '2026-11-29T12:00:00Z',
      repo: { stars: 10, forks: 2 },
      totalAssetDownloads: 20,
      releases: [{ tag: 'vNext', assets: [{ downloads: 20 }] }],
      latestRelease: { tag: 'vNext', assets: [{ downloads: 20 }], publishedAt: '2026-11-29' },
      openWork: { available: true, items: [] },
      people: { contributors: [], forks: [], stargazers: [] },
      telemetry: {
        configured: true,
        totals: { install: 10, search: 50, session: 20, console: 7 },
        daily: [{ date: '2026-11-29', install: 1, search: 5, session: 2, console: 3 }],
        versions: { vNext: 10 },
        activeVersions: { vNext: 10 },
        activeVersionsDaily: [{ date: '2026-11-29', versions: { vNext: 10 } }],
        hosted: {
          dauToday: 15,
          dauDaily: [{ date: '2026-11-29', count: 15 }],
          clients: { claude: 8, codex: 4, antigravity: 2, grok: 1 },
          sources: { agent: 11, user: 3, hook: 1 },
        },
      },
    };

    vm.runInNewContext(fs.readFileSync(ADMIN_JS, 'utf8'), {
      document: { querySelector: select, addEventListener() {} },
      localStorage: {
        getItem: (key) => store.get(key),
        setItem: (key, value) => store.set(key, value),
        removeItem: (key) => store.delete(key),
      },
      fetch: async () => ({ ok: true, json: async () => payload }),
      Date,
      setInterval() {},
      clearInterval() {},
      console,
    });
    await new Promise((resolve) => setImmediate(resolve));

    const reachHtml = select('[data-reach]').innerHTML;
    expect(reachHtml).toContain('hosted MCP DAU (today)');
    expect(reachHtml).toContain('claude (8), codex (4), antigravity (2), grok (1)');
    expect(reachHtml).toContain('agent (11), user (3), hook (1)');
    expect(reachHtml).toContain('docs/HETZNER-OPERATIONS-RUNBOOK.md');

    const reachNote = select('[data-reach-note]').textContent;
    expect(reachNote).toContain('Hosted MCP DAU today (rb:dau): 15');
    expect(reachNote).toContain('Hosted editors (14d, rb:clients): claude (8), codex (4), antigravity (2), grok (1)');
    expect(reachNote).toContain('Hosted query sources (14d, rb:sources): agent (11), user (3), hook (1)');
  });
});
