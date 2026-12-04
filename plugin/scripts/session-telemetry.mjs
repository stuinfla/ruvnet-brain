#!/usr/bin/env node
// session-telemetry.mjs — Strictly opt-in, daily-batched session ping from SessionStart.
// Shares ~/.cache/ruvnet-brain/{.telemetry-consent,.anon-install-id,.telemetry-queue.json} with
// kb/telemetry-ping.mjs so Hosted MCP machines (which no longer run local kb/forge-mcp-all.mjs)
// still report their active version + anonymous random install ID once per day when opted in.
// Flushes all accumulated counts (search/session/console) and uses a bounded 800ms AbortSignal
// so a slow or blocked network can never stall SessionStart exit or starve queued counters.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ANON_ID_RE = /^[a-f0-9]{16,32}$/;
const VERSION_RE = /^[A-Za-z0-9._-]{1,32}$/;
const DEFAULT_PING_URL = 'https://isovision.ai/ruvnet-brain/api/ping';
const VALID_EVENTS = ['search', 'session', 'console'];
const emptyCounts = () => ({ search: 0, session: 0, console: 0 });

export function pingSessionTelemetryIfOptedIn({
  stateDir,
  env = process.env,
  version = 'unknown',
  now = new Date(),
  fetchFn = globalThis.fetch,
  timeoutMs = 800,
} = {}) {
  try {
    if (!stateDir) return false;
    if (env.RUVNET_BRAIN_TEST === '1' || env.RUVNET_BRAIN_TELEMETRY === '0') return false;
    const consent = fs.readFileSync(path.join(stateDir, '.telemetry-consent'), 'utf8').trim().toLowerCase();
    if (consent !== 'yes') return false;

    const today = now.toISOString().slice(0, 10);
    const queuePath = path.join(stateDir, '.telemetry-queue.json');
    let q = { day: null, lastSent: null, counts: emptyCounts() };
    try {
      const parsed = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.counts) q = parsed;
    } catch { /* fresh queue */ }
    if (q.lastSent === today) return false; // already flushed today (by local MCP or earlier session)

    const idPath = path.join(stateDir, '.anon-install-id');
    let aid = null;
    try {
      const existing = fs.readFileSync(idPath, 'utf8').trim().toLowerCase();
      if (ANON_ID_RE.test(existing)) aid = existing;
    } catch { /* create below */ }
    if (!aid) {
      aid = crypto.randomBytes(16).toString('hex');
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(idPath, `${aid}\n`, { mode: 0o600 });
    }

    const vStr = String(version || 'unknown').trim();
    const v = VERSION_RE.test(vStr) ? (/^\d+\.\d+/.test(vStr) ? `v${vStr}` : vStr) : 'unknown';
    const pingUrl = env.RUVNET_BRAIN_PING_URL || env.RUVNET_TELEMETRY_URL || DEFAULT_PING_URL;

    // Increment session and flush EVERY accumulated event bucket (search/session/console) so
    // SessionStart firing first in the morning never starves prior days' queued search/console counts.
    q.counts = { ...emptyCounts(), ...(q.counts || {}) };
    q.counts.session = (q.counts.session || 0) + 1;
    const payloads = VALID_EVENTS
      .filter((e) => (q.counts[e] || 0) > 0)
      .map((e) => ({ event: e, v, n: q.counts[e], aid }));

    q.day = today;
    q.lastSent = today;
    q.counts = emptyCounts();
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(queuePath, JSON.stringify(q));

    if (typeof fetchFn === 'function') {
      for (const payload of payloads) {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
        Promise.resolve(fetchFn(pingUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: ctl.signal,
        })).catch(() => {}).finally(() => clearTimeout(timer));
      }
    }
    return true;
  } catch {
    return false;
  }
}
