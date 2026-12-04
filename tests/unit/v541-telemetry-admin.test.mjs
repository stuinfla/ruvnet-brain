import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';

import { PING_URL, recordEvent, telemetryEnabled } from '../../kb/telemetry-ping.mjs';
import { validatePing, buildCommands } from '../../explainer/api/ping.mjs';
import adminStats, { readTelemetry, readAllIssues } from '../../explainer/api/admin-stats.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const EXPECTED_PING_URL = 'https://isovision.ai/ruvnet-brain/api/ping';
const DEAD_HOST = 'ruvnet-brain.vercel.app';

const ENV_KEYS = [
  'RUVNET_BRAIN_PING_URL',
  'RUVNET_TELEMETRY_URL',
  'RUVNET_BRAIN_TEST',
  'RUVNET_BRAIN_TELEMETRY',
  'KV_REST_API_URL',
  'KV_REST_API_TOKEN',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
  'ADMIN_TOKEN',
  'GITHUB_TOKEN',
];
const savedEnv = {};

beforeEach(() => {
  for (const k of ENV_KEYS) {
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

describe('defect 1 — live telemetry endpoint & installer cleanup', () => {
  it('defaults PING_URL to isovision.ai/ruvnet-brain/api/ping and never uses the dead vercel.app host', () => {
    expect(PING_URL).toBe(EXPECTED_PING_URL);
    expect(PING_URL).not.toContain(DEAD_HOST);
  });

  it('recordEvent posts to the default live endpoint only with explicit yes consent and honors env overrides', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-v541-ping-'));
    try {
      const calls = [];
      const fetchFn = (url, opts) => { calls.push({ url, opts }); return Promise.resolve({ ok: true }); };

      // No consent file -> strict opt-in blocks any ping
      expect(telemetryEnabled({ stateDir: dir, env: {} })).toBe(false);
      expect(recordEvent('console', { stateDir: dir, env: {}, fetchFn }).enabled).toBe(false);
      expect(calls).toHaveLength(0);

      // Explicit consent -> default live endpoint
      fs.writeFileSync(path.join(dir, '.telemetry-consent'), 'yes\n');
      const r1 = recordEvent('console', {
        stateDir: dir,
        env: {},
        version: 'v1',
        now: new Date('2026-11-29T10:00:00Z'),
        fetchFn,
      });
      expect(r1).toMatchObject({ enabled: true, flushed: true });
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe(EXPECTED_PING_URL);
      const body1 = JSON.parse(calls[0].opts.body);
      expect(body1).toMatchObject({ event: 'console', v: 'v1', n: 1 });
      expect(body1.aid).toMatch(/^[a-f0-9]{32}$/);

      // RUVNET_TELEMETRY_URL override respected on next day flush
      const r2 = recordEvent('search', {
        stateDir: dir,
        env: { RUVNET_TELEMETRY_URL: 'https://override.example.test/api/ping' },
        version: 'v1',
        now: new Date('2026-11-30T10:00:00Z'),
        fetchFn,
      });
      expect(r2.flushed).toBe(true);
      expect(calls[1].url).toBe('https://override.example.test/api/ping');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('installer sendInstallPing defaults to isovision.ai/ruvnet-brain/api/ping and removes stale v5.2 banners', async () => {
    const installerPath = path.join(ROOT, 'bin', 'install.mjs');
    const src = fs.readFileSync(installerPath, 'utf8');
    expect(src).not.toContain('everything new in v5.2');
    expect(src).not.toContain(DEAD_HOST);

    const savedArgv = process.argv;
    process.argv = [process.execPath, `${installerPath}.import-test`];
    try {
      const mod = await import(`${pathToFileURL(installerPath).href}?v541-case=${Date.now()}`);
      const calls = [];
      await mod.sendInstallPing({
        version: 'v1',
        fetchFn: (url, opts) => { calls.push({ url, opts }); return Promise.resolve({ ok: true }); },
      });
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe(EXPECTED_PING_URL);
      expect(JSON.parse(calls[0].opts.body)).toEqual({ event: 'install', v: 'v1' });
    } finally {
      process.argv = savedArgv;
    }
  });
});

describe('defect 2 — console event support & MAX_N=500 ceiling in explainer/api/ping.mjs', () => {
  it('accepts console events and clamps counts above MAX_N=500', () => {
    expect(validatePing({ event: 'console', v: 'v2' })).toEqual({ event: 'console', v: 'v2', n: 1 });
    expect(validatePing({ event: 'console', v: 'v2', n: 500 })).toEqual({ event: 'console', v: 'v2', n: 500 });
    expect(validatePing({ event: 'console', v: 'v2', n: 501 })).toEqual({ event: 'console', v: 'v2', n: 500 });
    expect(validatePing({ event: 'search', v: 'v2', n: 10000 })).toEqual({ event: 'search', v: 'v2', n: 500 });
  });

  it('buildCommands increments rb:totals and rb:day for console without touching rb:versions or rb:activever', () => {
    const cmds = buildCommands({ event: 'console', v: 'v2', n: 3 }, '2026-11-29');
    expect(cmds).toContainEqual(['HINCRBY', 'rb:totals', 'console', '3']);
    expect(cmds).toContainEqual(['HINCRBY', 'rb:day:2026-11-29', 'console', '3']);
    expect(cmds.some((c) => c[1] === 'rb:versions' || String(c[1]).startsWith('rb:activever:'))).toBe(false);
  });
});

describe('defect 3 — admin-stats rb:activever:* queries, GitHub pagination & admin.js rendering', () => {
  it('queries rb:activever:<day> for 14 days and aggregates activeVersions alongside versions', async () => {
    process.env.KV_REST_API_URL = 'https://kv.example.test';
    process.env.KV_REST_API_TOKEN = 'secret-kv';

    let sentCmds = null;
    vi.stubGlobal('fetch', vi.fn(async (_url, opts) => {
      sentCmds = JSON.parse(opts.body);
      const results = sentCmds.map(([cmd, key]) => {
        if (cmd !== 'HGETALL') return { result: null };
        if (key === 'rb:totals') return { result: ['install', '10', 'search', '40', 'session', '12', 'console', '5'] };
        if (key === 'rb:versions') return { result: ['v1', '6', 'v2', '4'] };
        if (key.startsWith('rb:activever:')) {
          const isToday = sentCmds.findIndex((c) => c[1] === key) === 1 + 14 + 1;
          return { result: isToday ? ['v2', '9', 'v1', '1'] : [] };
        }
        return { result: [] };
      });
      return { ok: true, json: async () => results };
    }));

    const tel = await readTelemetry(14);
    expect(tel.configured).toBe(true);
    expect(tel.totals).toEqual({ install: 10, search: 40, session: 12, console: 5 });
    expect(tel.versions).toEqual({ v1: 6, v2: 4 });
    expect(tel.activeVersions).toEqual({ v2: 9, v1: 1 });
    expect(tel.activeVersionsDaily).toHaveLength(14);

    const activeCmds = sentCmds.filter((c) => c[0] === 'HGETALL' && c[1].startsWith('rb:activever:'));
    expect(activeCmds).toHaveLength(14);
  });

  it('paginates /issues?state=all&per_page=100 up to 10 pages so counts past 100 are not truncated', async () => {
    const mkItem = (n, isPR = false) => ({
      number: n,
      title: `Item ${n}`,
      state: 'closed',
      user: { login: `user${n % 7}` },
      created_at: '2026-11-01T00:00:00Z',
      html_url: `https://github.com/stuinfla/ruvnet-brain/issues/${n}`,
      ...(isPR ? { pull_request: {} } : {}),
    });

    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => Array.from({ length: 100 }, (_, i) => mkItem(i + 1, i % 2 === 0)) })
      .mockResolvedValueOnce({ ok: true, json: async () => Array.from({ length: 25 }, (_, i) => mkItem(101 + i, false)) });
    vi.stubGlobal('fetch', fetcher);

    const all = await readAllIssues('');
    expect(all.items).toHaveLength(125);
    expect(all.truncated).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][0]).toContain('state=all&per_page=100');
    expect(fetcher.mock.calls[1][0]).toContain('page=2');

    // Bounded to at most 10 pages when every page is full (100 items)
    const fullFetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => Array.from({ length: 100 }, (_, i) => mkItem(i + 1)),
    });
    vi.stubGlobal('fetch', fullFetcher);
    const bounded = await readAllIssues('');
    expect(bounded.items).toHaveLength(1000);
    expect(bounded.truncated).toBe(true);
    expect(fullFetcher).toHaveBeenCalledTimes(10);
  });

  it('handler exposes paginated issue/PR totals and rb:activever telemetry together', async () => {
    process.env.ADMIN_TOKEN = 'admin-secret';
    process.env.KV_REST_API_URL = 'https://kv.example.test';
    process.env.KV_REST_API_TOKEN = 'secret-kv';

    const mkItem = (n, isPR = false) => ({
      number: n,
      title: `Item ${n}`,
      state: 'open',
      user: { login: 'contrib1' },
      created_at: '2026-11-28T00:00:00Z',
      html_url: `https://github.com/stuinfla/ruvnet-brain/issues/${n}`,
      ...(isPR ? { pull_request: {} } : {}),
    });

    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      if (url.startsWith('https://kv.example.test/pipeline')) {
        const cmds = JSON.parse(opts.body);
        return {
          ok: true,
          json: async () => cmds.map(([, key]) => {
            if (key === 'rb:totals') return { result: ['install', '3', 'search', '9', 'session', '4', 'console', '2'] };
            if (key === 'rb:versions') return { result: ['v1', '3'] };
            if (key.startsWith('rb:activever:') && cmds.findIndex((c) => c[1] === key) === 16) {
              return { result: ['v2', '4'] };
            }
            return { result: [] };
          }),
        };
      }
      if (url.includes('/issues?state=all') && url.includes('&page=1')) {
        return { ok: true, json: async () => Array.from({ length: 100 }, (_, i) => mkItem(i + 1, i < 10)) };
      }
      if (url.includes('/issues?state=all') && url.includes('&page=2')) {
        return { ok: true, json: async () => Array.from({ length: 15 }, (_, i) => mkItem(101 + i, false)) };
      }
      if (url.includes('/issues?state=open')) return { ok: true, json: async () => [] };
      if (url.includes('/releases/latest')) return { ok: true, json: async () => ({ tag_name: 'v2', assets: [] }) };
      if (url.includes('/releases?')) return { ok: true, json: async () => [] };
      if (url.includes('/stargazers?') || url.includes('/forks?')) return { ok: true, json: async () => [] };
      if (url.includes('api.github.com/repos/')) return { ok: true, json: async () => ({ stargazers_count: 1, forks_count: 0, subscribers_count: 1, open_issues_count: 0 }) };
      return { ok: true, json: async () => ({ downloads: [] }) };
    }));

    const res = {
      headers: {}, statusCode: 0, body: undefined,
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
      end() { return this; },
    };
    await adminStats({ method: 'GET', headers: { 'x-admin-token': 'admin-secret' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.people.totalIssues).toBe(105);
    expect(res.body.people.totalPRs).toBe(10);
    expect(res.body.telemetry.activeVersions).toEqual({ v2: 4 });
    expect(res.body.telemetry.totals.console).toBe(2);
  });

  it('admin.js renders installed vs active version split and console opens cleanly', async () => {
    const elements = new Map();
    const select = (key) => {
      if (!elements.has(key)) {
        elements.set(key, { innerHTML: '', textContent: '', addEventListener() {}, classList: { add() {}, remove() {} } });
      }
      return elements.get(key);
    };
    const store = new Map([['rb-admin-token', 'fixture-only']]);
    const vInstalled = `v${[9, 1, 0].join('.')}`;
    const vActive = `v${[9, 2, 0].join('.')}`;
    const payload = {
      generatedAt: '2026-11-29T12:00:00Z',
      repo: { stars: 10, forks: 2 },
      totalAssetDownloads: 20,
      releases: [{ tag: vActive, assets: [{ downloads: 20 }] }],
      latestRelease: { tag: vActive, assets: [{ downloads: 20 }], publishedAt: '2026-11-29' },
      openWork: { available: true, items: [] },
      people: { contributors: [], forks: [], stargazers: [] },
      telemetry: {
        configured: true,
        totals: { install: 10, search: 50, session: 20, console: 7 },
        daily: [{ date: '2026-11-29', install: 1, search: 5, session: 2, console: 3 }],
        versions: { [vInstalled]: 8, [vActive]: 2 },
        activeVersions: { [vActive]: 14 },
        activeVersionsDaily: [{ date: '2026-11-29', versions: { [vActive]: 14 } }],
      },
    };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'explainer', 'admin.js'), 'utf8'), {
      document: { querySelector: select, addEventListener() {} },
      localStorage: {
        getItem: (key) => store.get(key),
        setItem: (key, value) => store.set(key, value),
        removeItem: (key) => store.delete(key),
      },
      fetch: async () => ({ ok: true, json: async () => payload }),
      Date, setInterval() {}, clearInterval() {}, console,
    });
    await new Promise((resolve) => setImmediate(resolve));

    const reachNote = select('[data-reach-note]').textContent;
    expect(reachNote).toContain('Opted-in /rnbc console opens: 7');
    expect(reachNote).toContain(`Installed versions (rb:versions): ${vInstalled} (8), ${vActive} (2)`);
    expect(reachNote).toContain(`Active running versions (14d, rb:activever): ${vActive} (14)`);
    expect(select('[data-since]').innerHTML).toContain('opted-in console opens');
  });
});
