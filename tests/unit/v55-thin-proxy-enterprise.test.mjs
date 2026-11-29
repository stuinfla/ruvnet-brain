import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  loadEnterprisePolicy,
  validateEnterprisePolicy,
  mergeWithEnterprisePolicy,
} from '../../plugin/scripts/enterprise-policy.mjs';
import {
  SETTINGS_SCHEMA,
  effectiveDefaults,
  loadSettings,
  loadEffectiveSettings,
  saveSettings,
  validate,
} from '../../plugin/scripts/user-settings.mjs';
import {
  BACKOFF_LADDER_MS,
  REMOTE_HOOK_DEADLINE_MS,
  checkRemoteCircuit,
  deadlineForSource,
  readRemoteCircuit,
  recordRemoteFailure,
  recordRemoteSuccess,
  remoteCircuitFilePath,
} from '../../plugin/scripts/remote-circuit.mjs';
import {
  brainOffState,
  callHostedSearch,
  isPrivateStoreQuery,
  persistLocalGrounding,
  resolveCallSource,
  resolveRoutingDecision,
} from '../../plugin/mcp/hosted-proxy.mjs';
import {
  brainState,
  health,
  mcpReadiness,
} from '../../plugin/scripts/session-start-health.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SERVER_MJS = path.join(REPO, 'plugin', 'mcp', 'server.mjs');

let tmp;
let home;
let stateDir;
let brainHome;
let kbDir;
let settingsFile;
let policyFile;
let evidenceFile;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v55-thin-proxy-')));
  home = path.join(tmp, 'home');
  stateDir = path.join(home, '.config', 'ruvnet-brain');
  brainHome = path.join(home, '.cache', 'ruvnet-brain');
  kbDir = path.join(brainHome, 'kb');
  settingsFile = path.join(stateDir, 'settings.json');
  policyFile = path.join(tmp, 'etc-policy.json');
  evidenceFile = path.join(brainHome, 'evidence.jsonl');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(brainHome, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function startMockMcpServer(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = JSON.parse(raw); } catch { /* ignore */ }
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
      });
      handler(req, res, body, requests.length);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function sendJsonRpc(proc, messages) {
  return new Promise((resolve, reject) => {
    const replies = new Map();
    const expectedIds = messages.filter((m) => m.id !== undefined).map((m) => m.id);
    let buf = '';
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error(`MCP stdio timeout; got replies for [${[...replies.keys()].join(', ')}]`));
    }, 10_000);

    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        const idx = buf.indexOf('\n');
        if (idx < 0) break;
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id !== undefined) replies.set(msg.id, msg);
        if (expectedIds.every((id) => replies.has(id))) {
          clearTimeout(timer);
          resolve(replies);
        }
      }
    });
    proc.on('error', (err) => { clearTimeout(timer); reject(err); });
    for (const m of messages) proc.stdin.write(`${JSON.stringify(m)}\n`);
  });
}

describe('enterprise-policy.mjs + user-settings.mjs overrides', () => {
  it('never throws on missing policy file, and fails closed on malformed policy files', () => {
    const missing = loadEnterprisePolicy({ file: path.join(tmp, 'absent.json') });
    expect(missing.present).toBe(false);
    expect(missing.failClosed).toBe(false);
    expect(missing.policy).toEqual({});
    expect(missing.lockedKeys).toEqual([]);

    fs.writeFileSync(policyFile, '{ truncated json');
    const malformed = loadEnterprisePolicy({ file: policyFile });
    expect(malformed.present).toBe(true);
    expect(malformed.failClosed).toBe(true);
    expect(malformed.policy).toEqual({
      corpusMode: 'local',
      advisorMode: 'read-only',
      updatePolicy: 'manual',
      airgapped: true,
    });
    expect(malformed.lockedKeys).toEqual(['corpusMode', 'advisorMode', 'updatePolicy', 'airgapped']);
    expect(typeof malformed.error).toBe('string');
    expect(malformed.errors.length).toBeGreaterThan(0);

    // Malformed enterprise policy also overrides user settings to local/read-only/manual
    saveSettings({ corpusMode: 'hosted', advisorMode: 'full', updatePolicy: 'auto-github-signed' }, { file: settingsFile });
    const env = { ...process.env, RUVNET_ENTERPRISE_POLICY_FILE: policyFile };
    const effective = loadEffectiveSettings(settingsFile, { env });
    expect(effective.values.corpusMode).toBe('local');
    expect(effective.values.advisorMode).toBe('read-only');
    expect(effective.values.updatePolicy).toBe('manual');
    expect(effective.policy.airgapped).toBe(true);
  });

  it('locks corpusMode, advisorMode, updatePolicy and overrides user settings', () => {
    saveSettings({
      corpusMode: 'hosted',
      advisorMode: 'full',
      updatePolicy: 'auto-github-signed',
    }, { file: settingsFile });

    fs.writeFileSync(policyFile, JSON.stringify({
      corpusMode: 'local',
      advisorMode: 'read-only',
      updatePolicy: 'manual',
      airgapped: false,
      respectPinnedPackages: true,
      excludedRoots: ['/corp/secrets', '/mnt/private'],
      hostedUrl: 'https://brain.internal.example/mcp',
    }));

    const env = { ...process.env, RUVNET_ENTERPRISE_POLICY_FILE: policyFile };
    const loaded = loadSettings(settingsFile, { env });
    expect(loaded.values.corpusMode).toBe('local');
    expect(loaded.values.advisorMode).toBe('read-only');
    expect(loaded.values.updatePolicy).toBe('manual');
    expect(loaded.lockedKeys).toContain('corpusMode');
    expect(loaded.lockedKeys).toContain('advisorMode');
    expect(loaded.lockedKeys).toContain('updatePolicy');

    const effective = loadEffectiveSettings(settingsFile, { env });
    expect(effective.policyPresent).toBe(true);
    expect(effective.policy.respectPinnedPackages).toBe(true);
    expect(effective.policy.excludedRoots).toEqual(['/corp/secrets', '/mnt/private']);
    expect(effective.policy.hostedUrl).toBe('https://brain.internal.example/mcp');
  });

  it('defaults corpusMode to local and validates new schema entries without silently migrating users', () => {
    const keys = SETTINGS_SCHEMA.map((s) => s.key);
    expect(keys).toContain('corpusMode');
    expect(keys).toContain('advisorMode');
    expect(keys).toContain('updatePolicy');
    expect(effectiveDefaults().corpusMode).toBe('local');
    expect(effectiveDefaults().advisorMode).toBe('full');
    expect(effectiveDefaults().updatePolicy).toBe('auto-github-signed');

    const bad = validate({ corpusMode: 'cloud-magic' });
    expect(bad.ok).toBe(false);
    expect(bad.values.corpusMode).toBe('local');
    expect(mergeWithEnterprisePolicy({ corpusMode: 'hosted' }, { present: true, policy: { corpusMode: 'local' } }).corpusMode)
      .toBe('local');
    expect(validateEnterprisePolicy({ airgapped: true }).policy.corpusMode).toBe('local');
  });
});

describe('remote-circuit.mjs — isolated backoff ladder and half-open recovery', () => {
  it('opens with 5m -> 1h -> 24h backoff, recovers on half-open success, and never touches hook-circuit.json', () => {
    const hookCircuitFile = path.join(brainHome, 'hook-circuit.json');
    fs.writeFileSync(hookCircuitFile, JSON.stringify({ sentinel: 'local-hooks-untouched' }));

    const env = { ...process.env, RUVNET_BRAIN_HOME: brainHome };
    const t0 = 1_700_000_000_000;

    expect(deadlineForSource('hook')).toBe(REMOTE_HOOK_DEADLINE_MS);
    expect(checkRemoteCircuit({ brainHome, env, now: t0 }).allowed).toBe(true);

    // Failure 1 -> 5m (300_000 ms)
    const f1 = recordRemoteFailure({ brainHome, env, now: t0, error: 'ECONNREFUSED' });
    expect(f1.state).toBe('open');
    expect(f1.backoffMs).toBe(BACKOFF_LADDER_MS[0]);
    expect(f1.cooldownUntil).toBe(t0 + 300_000);
    expect(checkRemoteCircuit({ brainHome, env, now: t0 + 100_000 }).allowed).toBe(false);

    // After 5m -> half-open probe allowed
    const probe1 = checkRemoteCircuit({ brainHome, env, now: t0 + 300_000 });
    expect(probe1.allowed).toBe(true);
    expect(probe1.state).toBe('half-open');
    expect(probe1.probe).toBe(true);

    // Failure 2 -> 1h (3_600_000 ms)
    const f2 = recordRemoteFailure({ brainHome, env, now: t0 + 300_001, error: 'ETIMEDOUT' });
    expect(f2.backoffMs).toBe(BACKOFF_LADDER_MS[1]);
    expect(f2.cooldownUntil).toBe(t0 + 300_001 + 3_600_000);

    // Failure 3 -> 24h (86_400_000 ms)
    const f3 = recordRemoteFailure({ brainHome, env, now: t0 + 4_000_000, error: 'HTTP 503' });
    expect(f3.backoffMs).toBe(BACKOFF_LADDER_MS[2]);
    expect(f3.cooldownUntil).toBe(t0 + 4_000_000 + 86_400_000);

    // After 24h -> half-open probe allowed, then success instantly closes circuit
    const probe3 = checkRemoteCircuit({ brainHome, env, now: f3.cooldownUntil });
    expect(probe3.allowed).toBe(true);
    expect(probe3.state).toBe('half-open');

    const recovered = recordRemoteSuccess({ brainHome, env, now: f3.cooldownUntil + 50 });
    expect(recovered.state).toBe('closed');
    expect(recovered.consecutiveFailures).toBe(0);
    expect(readRemoteCircuit(remoteCircuitFilePath({ brainHome, env })).state).toBe('closed');

    // Local hook-circuit.json is byte-for-byte untouched
    expect(JSON.parse(fs.readFileSync(hookCircuitFile, 'utf8'))).toEqual({ sentinel: 'local-hooks-untouched' });
  });
});

describe('hosted-proxy.mjs + server.mjs — routing, Fourth Wall, brain-off, and privacy', () => {
  it('proxies hosted search_ruvnet, forwards clientInfo + source, and writes local evidence.jsonl (ADR-055 Fourth Wall)', async () => {
    const mock = await startMockMcpServer((_req, res, body) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          content: [{ type: 'text', text: 'Grounded answer from hosted corpus: npm install @ruvector/rvf' }],
          structuredContent: {
            answer: 'Grounded answer from hosted corpus: npm install @ruvector/rvf',
            evidence: {
              receiptId: 'hosted-rcpt-01',
              sources: [
                {
                  repo: 'ruvector',
                  path: 'packages/rvf/README.md',
                  sha: 'abc123def456',
                  packages: [{ name: '@ruvector/rvf', install: 'npm install @ruvector/rvf' }],
                  sourceReference: true,
                  enforceable: true,
                },
              ],
            },
          },
        },
      }));
    });

    try {
      saveSettings({ corpusMode: 'hosted' }, { file: settingsFile });
      const env = {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        RUVNET_BRAIN_HOME: brainHome,
        RUVNET_BRAIN_KB: kbDir,
        RUVNET_BRAIN_STATE_DIR: stateDir,
        RUVNET_SETTINGS_FILE: settingsFile,
        RUVNET_EVIDENCE_FILE: evidenceFile,
        RUVNET_HOSTED_MCP_URL: mock.url,
        RUVNET_ENTERPRISE_POLICY_FILE: path.join(tmp, 'no-policy.json'),
      };

      const proc = spawn(process.execPath, [SERVER_MJS], { stdio: ['pipe', 'pipe', 'pipe'], env });
      try {
        const replies = await sendJsonRpc(proc, [
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2024-11-05',
              capabilities: {},
              clientInfo: { name: 'claude-code', version: 'test-client' },
            },
          },
          {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'search_ruvnet',
              arguments: { query: 'how to install rvf', mode: 'operate', _source: 'user' },
            },
          },
          {
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: {
              name: 'ruvnet_cli_help',
              arguments: { tool: 'ruflo' },
            },
          },
        ]);

        // search_ruvnet hit hosted server once, ruvnet_cli_help stayed 100% local
        expect(mock.requests.length).toBe(1);
        expect(mock.requests[0].headers['x-ruvnet-client']).toBe('claude-code/test-client');
        expect(mock.requests[0].headers['x-ruvnet-source']).toBe('user');
        expect(mock.requests[0].body.method).toBe('tools/call');
        expect(mock.requests[0].body.params.name).toBe('search_ruvnet');
        expect(mock.requests[0].body.params.arguments.mode).toBe('operate');

        const searchReply = replies.get(2);
        expect(searchReply.result.isError).not.toBe(true);
        expect(searchReply.result.content[0].text).toContain('@ruvector/rvf');

        // ADR-055 Fourth Wall: local evidence.jsonl + install-state.json persisted
        expect(fs.existsSync(evidenceFile)).toBe(true);
        const lines = fs.readFileSync(evidenceFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
        expect(lines.length).toBe(1);
        expect(lines[0].id).toBe('hosted-rcpt-01');
        expect(lines[0].origin).toBe('hosted-mcp');
        expect(lines[0].sources[0].repo).toBe('ruvector');

        const installState = JSON.parse(fs.readFileSync(path.join(brainHome, 'install-state.json'), 'utf8'));
        expect(installState.grounding).toBe('proven');
      } finally {
        proc.kill('SIGTERM');
      }
    } finally {
      await mock.close();
    }
  });

  it('brain-off active makes ZERO outbound HTTP requests', async () => {
    const mock = await startMockMcpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    try {
      saveSettings({ corpusMode: 'hosted' }, { file: settingsFile });
      fs.writeFileSync(path.join(stateDir, 'brain-off'), JSON.stringify({ off: true }));

      const env = {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        RUVNET_BRAIN_HOME: brainHome,
        RUVNET_BRAIN_KB: kbDir,
        RUVNET_BRAIN_STATE_DIR: stateDir,
        RUVNET_SETTINGS_FILE: settingsFile,
        RUVNET_HOSTED_MCP_URL: mock.url,
        RUVNET_ENTERPRISE_POLICY_FILE: path.join(tmp, 'no-policy.json'),
      };

      expect(brainOffState(env, home).off).toBe(true);
      const decision = resolveRoutingDecision({ args: { query: 'ruvector' }, source: 'user', env, home, kbDir, brainHome });
      expect(decision.action).toBe('brain-off');

      const proc = spawn(process.execPath, [SERVER_MJS], { stdio: ['pipe', 'pipe', 'pipe'], env });
      try {
        const replies = await sendJsonRpc(proc, [
          { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
          { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'search_ruvnet', arguments: { query: 'ruvector' } } },
        ]);
        expect(replies.get(2).result.content[0].text).toContain('RuvNet Brain is disabled');
        expect(mock.requests.length).toBe(0);
      } finally {
        proc.kill('SIGTERM');
      }
    } finally {
      await mock.close();
    }
  });

  it('PRIVATE_STORES sentinel and declared private store names make ZERO outbound HTTP requests', async () => {
    const mock = await startMockMcpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    try {
      fs.mkdirSync(kbDir, { recursive: true });
      fs.writeFileSync(path.join(kbDir, 'PRIVATE-STORES.json'), JSON.stringify({
        privateStores: ['acme-internal-vault'],
      }));
      saveSettings({ corpusMode: 'hosted' }, { file: settingsFile });

      const env = {
        ...process.env,
        HOME: home,
        RUVNET_BRAIN_HOME: brainHome,
        RUVNET_BRAIN_KB: kbDir,
        RUVNET_BRAIN_STATE_DIR: stateDir,
        RUVNET_SETTINGS_FILE: settingsFile,
        RUVNET_HOSTED_MCP_URL: mock.url,
        RUVNET_ENTERPRISE_POLICY_FILE: path.join(tmp, 'no-policy.json'),
      };

      expect(isPrivateStoreQuery({ query: 'search PRIVATE_STORES for keys', kbDir, env })).toBe(true);
      expect(isPrivateStoreQuery({ query: 'query acme-internal-vault docs', kbDir, env })).toBe(true);

      const d1 = resolveRoutingDecision({ args: { query: 'PRIVATE_STORES auth' }, source: 'agent', env, home, kbDir, brainHome });
      const d2 = resolveRoutingDecision({ args: { query: 'acme-internal-vault secrets' }, source: 'user', env, home, kbDir, brainHome });
      expect(d1.action).toBe('local');
      expect(d1.reason).toBe('private-store');
      expect(d2.action).toBe('local');
      expect(d2.reason).toBe('private-store');
      expect(mock.requests.length).toBe(0);

      // Bundled fallback + args.repos array check works even when local kbDir is completely empty
      const emptyKbDir = path.join(tmp, 'empty-kb');
      fs.mkdirSync(emptyKbDir, { recursive: true });
      const d3 = resolveRoutingDecision({
        args: { query: 'show architecture', repos: ['ruvector', 'cognitum-trader'] },
        source: 'user',
        env,
        home,
        kbDir: emptyKbDir,
        brainHome,
      });
      expect(d3.action).toBe('local');
      expect(d3.reason).toBe('private-store');

      // Word-boundary regex prevents short private store names from false-matching unrelated words
      const envShort = { ...env, RUVNET_PRIVATE_STORES: 'api' };
      expect(isPrivateStoreQuery({ query: 'rapid capital growth', kbDir: emptyKbDir, env: envShort })).toBe(false);
      expect(isPrivateStoreQuery({ query: 'search api docs', kbDir: emptyKbDir, env: envShort })).toBe(true);
      expect(mock.requests.length).toBe(0);
    } finally {
      await mock.close();
    }
  });

  it('empty receipt.sources does NOT write evidence.jsonl or mark grounding proven', () => {
    const env = {
      ...process.env,
      HOME: home,
      RUVNET_BRAIN_HOME: brainHome,
      RUVNET_EVIDENCE_FILE: evidenceFile,
    };
    const emptyReceiptResult = {
      content: [{ type: 'text', text: 'No matching documents found.' }],
      structuredContent: {
        evidence: {
          receiptId: 'empty-rcpt-01',
          sources: [],
        },
      },
    };
    const persisted = persistLocalGrounding({
      result: emptyReceiptResult,
      query: 'nonexistent topic',
      brainHome,
      env,
      home,
    });
    expect(persisted).toBeNull();
    expect(fs.existsSync(evidenceFile)).toBe(false);
    expect(fs.existsSync(path.join(brainHome, 'install-state.json'))).toBe(false);
  });

  it('hook provenance from env.RUVNET_HOOK_SOURCE cannot be bypassed by args._source', () => {
    saveSettings({ corpusMode: 'hosted-explicit-only' }, { file: settingsFile });
    const env = {
      ...process.env,
      HOME: home,
      RUVNET_BRAIN_HOME: brainHome,
      RUVNET_BRAIN_STATE_DIR: stateDir,
      RUVNET_SETTINGS_FILE: settingsFile,
      RUVNET_HOOK_SOURCE: 'UserPromptSubmit',
      RUVNET_ENTERPRISE_POLICY_FILE: path.join(tmp, 'no-policy.json'),
    };
    expect(resolveCallSource({ source: 'user', env })).toBe('hook');
    const decision = resolveRoutingDecision({
      args: { query: 'ruflo', _source: 'user' },
      source: 'user',
      env,
      home,
      kbDir,
      brainHome,
    });
    expect(decision.action).toBe('local');
    expect(decision.reason).toBe('hosted-explicit-only-blocks-hook');
  });

  it('hosted-explicit-only blocks source: hook while allowing explicit agent and user calls', async () => {
    const mock = await startMockMcpServer((_req, res, body) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: { content: [{ type: 'text', text: 'ok' }] },
      }));
    });
    try {
      saveSettings({ corpusMode: 'hosted-explicit-only' }, { file: settingsFile });
      const env = {
        ...process.env,
        HOME: home,
        RUVNET_BRAIN_HOME: brainHome,
        RUVNET_BRAIN_KB: kbDir,
        RUVNET_BRAIN_STATE_DIR: stateDir,
        RUVNET_SETTINGS_FILE: settingsFile,
        RUVNET_HOSTED_MCP_URL: mock.url,
        RUVNET_ENTERPRISE_POLICY_FILE: path.join(tmp, 'no-policy.json'),
      };

      const hookDecision = resolveRoutingDecision({ args: { query: 'ruflo' }, source: 'hook', env, home, kbDir, brainHome });
      expect(hookDecision.action).toBe('local');
      expect(hookDecision.reason).toBe('hosted-explicit-only-blocks-hook');

      const agentDecision = resolveRoutingDecision({ args: { query: 'ruflo' }, source: 'agent', env, home, kbDir, brainHome });
      expect(agentDecision.action).toBe('hosted');
      const userDecision = resolveRoutingDecision({ args: { query: 'ruflo' }, source: 'user', env, home, kbDir, brainHome });
      expect(userDecision.action).toBe('hosted');

      const res = await callHostedSearch({
        url: userDecision.url,
        args: { query: 'ruflo' },
        clientInfo: { name: 'codex', version: 'cli' },
        source: userDecision.source,
        brainHome,
        env,
        home,
      });
      expect(res.ok).toBe(true);
      expect(mock.requests.length).toBe(1);
      expect(mock.requests[0].headers['x-ruvnet-source']).toBe('user');
    } finally {
      await mock.close();
    }
  });
});

describe('session-start-health.mjs — hosted mode readiness without false missing-KB alarm', () => {
  it('recognizes hosted and hosted-explicit-only cleanly when no local KB is present', () => {
    saveSettings({ corpusMode: 'hosted' }, { file: settingsFile });
    const env = {
      ...process.env,
      HOME: home,
      RUVNET_BRAIN_HOME: brainHome,
      RUVNET_BRAIN_STATE_DIR: stateDir,
      RUVNET_SETTINGS_FILE: settingsFile,
      RUVNET_ENTERPRISE_POLICY_FILE: path.join(tmp, 'no-policy.json'),
    };

    const state = brainState(env, home);
    expect(state.off).toBe(false);
    expect(state.corpusMode).toBe('hosted');
    expect(state.hosted).toBe(true);

    const h = health(home, false, env);
    expect(h.problem).toBe('');
    expect(h.hosted).toBe(true);

    const ready = mcpReadiness(env, home);
    expect(ready.state).toBe('ready');
    expect(ready.hosted).toBe(true);
    expect(ready.mode).toBe('hosted');

    // Open remote circuit degrades hosted readiness without claiming missing local KB
    recordRemoteFailure({ brainHome, env, now: Date.now(), error: 'ECONNREFUSED' });
    const degraded = mcpReadiness(env, home);
    expect(degraded.state).toBe('degraded');
    expect(degraded.hosted).toBe(true);
  });
});
