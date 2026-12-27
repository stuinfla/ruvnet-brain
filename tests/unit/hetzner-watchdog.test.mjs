import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  runWatchdogCheck,
  isCorpusPullActive,
  readActiveSlot,
} from '../../infra/hetzner/health-watchdog.mjs';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const WORKER_UNIT = path.join(ROOT, 'infra', 'hetzner', 'ruvnet-mcp-worker@.service');
const WATCHDOG_UNIT = path.join(ROOT, 'infra', 'hetzner', 'ruvnet-health-watchdog.service');

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

describe('Hetzner safer health watchdog & systemd isolation', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvnet-watchdog-'));
    fs.mkdirSync(path.join(tmpDir, 'run'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'slots', 'blue'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'slots', 'green'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'state.json'),
      JSON.stringify({ currentSlot: 'blue', currentGen: 10, currentTag: 'corpus-test-tag' }),
    );
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('worker and watchdog systemd units never couple restarts via PartOf= or BindsTo=', () => {
    const workerUnit = fs.readFileSync(WORKER_UNIT, 'utf8');
    const watchdogUnit = fs.readFileSync(WATCHDOG_UNIT, 'utf8');
    expect(workerUnit).not.toMatch(/^\s*(PartOf|BindsTo)=/m);
    expect(watchdogUnit).not.toMatch(/^\s*(PartOf|BindsTo)=/m);
    expect(watchdogUnit).toMatch(/TimeoutStartSec=150/);
  });

  it('skips restarts cleanly when corpus-pull holds an active lock', async () => {
    fs.writeFileSync(
      path.join(tmpDir, 'pull.lock'),
      JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }),
    );
    expect(isCorpusPullActive(tmpDir)).toBe(true);

    let restarted = 0;
    const res = await runWatchdogCheck({
      baseUrl: 'http://127.0.0.1:8787',
      dataDir: tmpDir,
      restartServiceFn: () => { restarted += 1; },
      fetchFn: async () => { throw new Error('should not probe during pull lock'); },
    });
    expect(res.ok).toBe(true);
    expect(res.skipped).toBe('corpus-pull-in-progress');
    expect(restarted).toBe(0);
  });

  it('fails over to warm standby slot with SIGHUP reload and repairs old slot without alerting', async () => {
    let reloaded = false;
    const restarted = [];
    const alertsSent = [];

    const fetchFn = async (url) => {
      if (url.endsWith('/livez')) return jsonRes(200, { ok: true });
      if (url.endsWith('/readyz')) return reloaded ? jsonRes(200, { ok: true }) : jsonRes(503, { ok: false });
      if (url.endsWith('/freshness')) return jsonRes(200, { builtAt: new Date().toISOString() });
      return jsonRes(404, {});
    };

    const res = await runWatchdogCheck({
      baseUrl: 'http://127.0.0.1:8787',
      dataDir: tmpDir,
      ntfyTarget: async (p) => { alertsSent.push(p); },
      fetchFn,
      sleepFn: async () => {},
      healWaitMs: 50,
      pollIntervalMs: 10,
      probeSlotFn: async ({ slot }) => ({ ok: slot === 'green' }),
      reloadFrontendFn: async () => { reloaded = true; },
      restartServiceFn: async (unit) => { restarted.push(unit); },
    });

    expect(res.ok).toBe(true);
    expect(res.healed).toBe(true);
    expect(res.actions).toEqual([
      'failover:blue->green',
      'restart-standby:ruvnet-mcp-worker@blue.service',
    ]);
    expect(restarted).toEqual(['ruvnet-mcp-worker@blue.service']);
    expect(readActiveSlot(tmpDir)).toBe('green');
    expect(fs.readlinkSync(path.join(tmpDir, 'run', 'worker-current.sock'))).toBe(
      path.join(tmpDir, 'run', 'worker-green.sock'),
    );
    expect(alertsSent).toEqual([]);
  });

  it('polls /readyz after active-slot restart instead of failing immediately at 0ms', async () => {
    let readyChecks = 0;
    const restarted = [];
    const alertsSent = [];

    const fetchFn = async (url) => {
      if (url.endsWith('/livez')) return jsonRes(200, { ok: true });
      if (url.endsWith('/readyz')) {
        readyChecks += 1;
        // Fails initial probe + first 2 warmup polls, succeeds on 3rd warmup poll
        return readyChecks >= 4 ? jsonRes(200, { ok: true }) : jsonRes(503, { ok: false });
      }
      if (url.endsWith('/freshness')) return jsonRes(200, { builtAt: new Date().toISOString() });
      return jsonRes(404, {});
    };

    const res = await runWatchdogCheck({
      baseUrl: 'http://127.0.0.1:8787',
      dataDir: tmpDir,
      ntfyTarget: async (p) => { alertsSent.push(p); },
      fetchFn,
      sleepFn: async () => {},
      healWaitMs: 200,
      pollIntervalMs: 10,
      probeSlotFn: async () => ({ ok: false, error: 'standby cold' }),
      restartServiceFn: async (unit) => { restarted.push(unit); },
    });

    expect(res.ok).toBe(true);
    expect(res.healed).toBe(true);
    expect(restarted).toEqual(['ruvnet-mcp-worker@blue.service']);
    expect(readyChecks).toBe(4);
    expect(alertsSent).toEqual([]);
  });

  it('deduplicates repeated down alerts within cooldown and sends ONE recovery notice when healed', async () => {
    const alertsSent = [];
    let isDown = true;

    const fetchFn = async (url) => {
      if (url.endsWith('/livez')) return jsonRes(200, { ok: true });
      if (url.endsWith('/readyz')) return isDown ? jsonRes(503, { ok: false }) : jsonRes(200, { ok: true });
      if (url.endsWith('/freshness')) return jsonRes(200, { builtAt: new Date().toISOString() });
      return jsonRes(404, {});
    };

    const t0 = Date.parse('2026-12-27T18:00:00Z');
    const common = {
      baseUrl: 'http://127.0.0.1:8787',
      dataDir: tmpDir,
      ntfyTarget: async (p) => { alertsSent.push(p); },
      fetchFn,
      sleepFn: async () => {},
      healWaitMs: 10,
      pollIntervalMs: 5,
      probeSlotFn: async () => ({ ok: false }),
      restartServiceFn: async () => {},
    };

    // Tick 1: down -> sends 1 alert
    const r1 = await runWatchdogCheck({ ...common, nowMs: t0 });
    expect(r1.ok).toBe(false);
    expect(alertsSent).toHaveLength(1);
    expect(alertsSent[0].title).toContain('Unhealthy');

    // Tick 2 (2 min later): still down -> suppressed by 1h cooldown
    const r2 = await runWatchdogCheck({ ...common, nowMs: t0 + 120_000 });
    expect(r2.ok).toBe(false);
    expect(alertsSent).toHaveLength(1);

    // Tick 3 (4 min later): recovered -> sends 1 recovery notice
    isDown = false;
    const r3 = await runWatchdogCheck({ ...common, nowMs: t0 + 240_000 });
    expect(r3.ok).toBe(true);
    expect(alertsSent).toHaveLength(2);
    expect(alertsSent[1].title).toContain('Recovered');
  });

  it('rolls back symlinks and preserves state.json if failover reload fails', async () => {
    const restarted = [];
    const fetchFn = async (url) => {
      if (url.endsWith('/livez')) return jsonRes(200, { ok: true });
      if (url.endsWith('/readyz')) return jsonRes(503, { ok: false });
      if (url.endsWith('/freshness')) return jsonRes(200, { builtAt: new Date().toISOString() });
      return jsonRes(404, {});
    };

    const res = await runWatchdogCheck({
      baseUrl: 'http://127.0.0.1:8787',
      dataDir: tmpDir,
      fetchFn,
      sleepFn: async () => {},
      healWaitMs: 10,
      pollIntervalMs: 5,
      probeSlotFn: async ({ slot }) => ({ ok: slot === 'green' }),
      reloadFrontendFn: async () => { throw new Error('SIGHUP failed'); },
      restartServiceFn: async (unit) => { restarted.push(unit); },
    });

    expect(res.ok).toBe(false);
    expect(readActiveSlot(tmpDir)).toBe('blue');
    expect(fs.readlinkSync(path.join(tmpDir, 'run', 'worker-current.sock'))).toBe(
      path.join(tmpDir, 'run', 'worker-blue.sock'),
    );
    expect(restarted).toEqual(['ruvnet-mcp-worker@blue.service']);
  });
});
