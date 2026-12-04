import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  answerAskBrain,
  bestPassageForFile,
  buildFeedbackIssueUrl,
  detectLocalClis,
  extractNoviceStarterCommand,
  gatherUpdateInventory,
  gatherWhatsNew,
  goldAnswerBankStats,
  goldBankFollowUps,
  matchNoviceCardForQuestion,
  polishConceptDiagram,
  runUpdateCheckNow,
  stripMarkdownForProse,
} from '../../scripts/console-mission-control.mjs';
import { NIGHTLY_LABEL } from '../../plugin/scripts/nightly-scheduler.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONSOLE_MJS = path.join(REPO, 'scripts', 'onboarding-console.mjs');

const cleanups = [];

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop();
    try { await fn(); } catch { /* best effort cleanup */ }
  }
});

function makeFixture(prefix = 'mc-test-') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const projectDir = path.join(root, 'workspace');
  fs.mkdirSync(projectDir, { recursive: true });
  const settingsFile = path.join(root, '.config', 'ruvnet-brain', 'settings.json');
  const policyFile = path.join(root, 'etc-ruvnet-brain', 'policy.json');
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, projectDir, settingsFile, policyFile };
}

async function bootConsole({ root, projectDir, settingsFile, policyFile }) {
  const runner = `
    const m = await import(${JSON.stringify(pathToFileURL(CONSOLE_MJS).href)});
    m.gatherState(${JSON.stringify(projectDir)}, { fleet: false });
    const server = m.startServer({ port: 0, open: false, cwd: ${JSON.stringify(projectDir)} });
    server.once('listening', () => {
      process.stdout.write('READY:' + JSON.stringify({ port: server.address().port }) + '\\n');
    });
    process.on('SIGTERM', () => server.close(() => process.exit(0)));
  `;

  const child = spawn(process.execPath, ['--input-type=module', '-e', runner], {
    cwd: projectDir,
    env: {
      ...process.env,
      HOME: root,
      USERPROFILE: root,
      RUVNET_BRAIN_TEST: '1',
      RUVNET_CONSOLE_ROOT: root,
      RUVNET_BRAIN_HOME: path.join(root, '.cache', 'ruvnet-brain'),
      RUVNET_BRAIN_KB: path.join(root, '.cache', 'ruvnet-brain', 'kb'),
      RUVNET_SETTINGS_FILE: settingsFile,
      RUVNET_ENTERPRISE_POLICY_FILE: policyFile,
      RUVNET_CONSOLE_DISABLE_BACKGROUND_REFRESH: '1',
      CONSOLE_PORT: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  cleanups.push(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch {}
          resolve();
        }, 3000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
  });

  let stdout = '';
  let stderr = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout booting console\n${stdout}\n${stderr}`)), 30_000);
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
      const m = /READY:(\{[^\n]+\})/.exec(stdout);
      if (m) {
        clearTimeout(timer);
        resolve(JSON.parse(m[1]).port);
      }
    });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Console exited (${code})\n${stdout}\n${stderr}`));
    });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    async getJson(pathname) {
      const res = await fetch(`${baseUrl}${pathname}`);
      return { status: res.status, data: await res.json() };
    },
    async getText(pathname) {
      const res = await fetch(`${baseUrl}${pathname}`);
      return { status: res.status, text: await res.text() };
    },
    async postJson(pathname, body, { token, origin = baseUrl, headers = {} } = {}) {
      const hdrs = { 'Content-Type': 'application/json', ...headers };
      if (origin !== null) hdrs.Origin = origin;
      if (token) hdrs['X-Console-Token'] = token;
      const res = await fetch(`${baseUrl}${pathname}`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    },
  };
}

describe('Console Mission Control upgrades (Ask Brain, Update Cockpit, Whats New Radar, Trust & Feedback)', () => {
  it('serves Mission Control UI with ELI15 ON by default, collapsed drawers, and mission-control.js over HTTP', async () => {
    const fx = makeFixture('mc-http-ui-');
    const srv = await bootConsole(fx);

    const { status, text: html } = await srv.getText('/');
    expect(status).toBe(200);
    expect(html).toContain('id="card-ask-brain"');
    expect(html).toMatch(/<input[^>]*id="mc-eli15-toggle"[^>]*checked/);
    expect(html).toContain('data-ask-starter="What does Ruflo do?"');
    expect(html).toContain('data-ask-starter="Which vector store should I use?"');
    expect(html).toContain('id="mc-feedback-open"');
    expect(html).toContain('id="mc-feedback-open-foot"');
    expect(html).toContain('id="mc-feedback-modal"');
    expect(html).toContain('id="mc-mic-btn"');
    expect(html).toContain('id="mc-autospeak-btn"');
    expect(html).toContain('id="mc-compass"');
    expect(html).toContain('id="mc-journeys-bar"');
    expect(html).toContain('id="mc-browse-all-btn"');
    expect(html).toContain('Browse all 500 guides');
    expect(html).toContain('id="mc-catalog-drawer"');
    expect((html.match(/data-ask-journey=/g) || []).length).toBe(5);
    expect(html).toContain('mission-control.js');

    // Collapsible drawers must start CLOSED on first load for calm progressive disclosure
    for (const id of ['card-update-cockpit', 'card-whats-new-radar', 'card-why-trust', 'card-easy-button', 'card-whats-inside']) {
      const tagMatch = html.match(new RegExp(`<details[^>]*id="${id}"[^>]*>`));
      expect(tagMatch, `Expected <details id="${id}">`).toBeTruthy();
      expect(tagMatch[0]).not.toMatch(/\sopen(\s|>|=)/);
    }

    const jsRes = await srv.getText('/mission-control.js');
    expect(jsRes.status).toBe(200);
    expect(jsRes.text).toContain('/api/ask-brain');
    expect(jsRes.text).toContain('/api/ask-catalog');
    expect(jsRes.text).toContain('/api/ask-suggest');
    expect(jsRes.text).toContain('mc-ans-speak-btn');
    expect(jsRes.text).toContain('/api/update-inventory');
    expect(jsRes.text).toContain('/api/whats-new');
    expect(jsRes.text).toContain('/api/feedback');
  });

  it('enforces localhost CSRF/Origin/token guards on all new Mission Control POST endpoints and answers Tier 1 + feedback + update-check', async () => {
    const fx = makeFixture('mc-http-api-');
    const srv = await bootConsole(fx);
    const stateRes = await srv.getJson('/api/state');
    expect(stateRes.status).toBe(200);
    const token = stateRes.data.token;
    expect(typeof token).toBe('string');

    // Preserve /api/ask-story compatibility
    const storyRes = await srv.getJson('/api/ask-story?q=vector+search');
    expect(storyRes.status).toBe(200);
    expect(storyRes.data.primaryRepo).toBeTruthy();

    // Ask Catalog & Question Compass suggestion endpoints
    const catRes = await srv.getJson('/api/ask-catalog');
    expect(catRes.status).toBe(200);
    expect(catRes.data.ok).toBe(true);
    expect(catRes.data.totalCount).toBe(514);
    expect(catRes.data.conceptCount).toBe(14);
    expect(catRes.data.questionCount).toBe(500);
    expect(catRes.data.items).toHaveLength(514);
    expect(catRes.data.engines.map((e) => e.id)).toEqual(
      expect.arrayContaining(['ruvector', 'ruflo', 'agentdb', 'metaharness', 'cognitum', 'ruvnet-brain', 'ruvnet']),
    );

    const metaCatRes = await srv.getJson('/api/ask-catalog?repo=metaharness');
    expect(metaCatRes.status).toBe(200);
    expect(metaCatRes.data.matchedCount).toBeGreaterThanOrEqual(40);
    expect(metaCatRes.data.items.every((it) => it.engine === 'metaharness' || it.matchedRepo === 'metaharness')).toBe(true);

    const suggestRes = await srv.getJson('/api/ask-suggest?q=claude+code&limit=5');
    expect(suggestRes.status).toBe(200);
    expect(suggestRes.data.ok).toBe(true);
    expect(suggestRes.data.items).toHaveLength(5);
    expect(suggestRes.data.items[0].id).toBe('concept:ruvnet-architecture');
    expect(suggestRes.data.items[0].matchedRepo).toBe('ruvnet');
    for (const item of suggestRes.data.items) {
      expect(item.id).toBeTruthy();
      expect(item.question).toBeTruthy();
      expect(item.matchedRepo).toBeTruthy();
      expect(item.category).toBeTruthy();
      expect(typeof item.eli15Summary).toBe('string');
    }

    // Update inventory & whats-new GETs
    const invRes = await srv.getJson('/api/update-inventory');
    expect(invRes.status).toBe(200);
    expect(invRes.data.ok).toBe(true);
    expect(invRes.data.scheduler.label).toBe(NIGHTLY_LABEL);
    expect(invRes.data.scheduler.scheduleTime).toContain('03:30');
    expect(invRes.data.editors.map((e) => e.id)).toEqual(
      expect.arrayContaining(['claude-code', 'codex', 'antigravity', 'grok', 'vscode', 'cursor', 'windsurf']),
    );
    expect(Array.isArray(invRes.data.clisAndMcps)).toBe(true);

    const wnRes = await srv.getJson('/api/whats-new');
    expect(wnRes.status).toBe(200);
    expect(wnRes.data.ok).toBe(true);
    expect(wnRes.data.newSolutions.length).toBeGreaterThanOrEqual(5);
    expect(wnRes.data.buriedGems.length).toBeGreaterThanOrEqual(5);
    for (const item of [...wnRes.data.newSolutions, ...wnRes.data.buriedGems]) {
      expect(item.eli15).toBeTruthy();
      expect(item.technical).toBeTruthy();
      expect(item.citationPath).toBeTruthy();
    }

    // Security gates: missing token, bad token, cross-site header, evil Origin must all 403
    for (const endpoint of ['/api/ask-brain', '/api/update-check', '/api/feedback']) {
      const noTok = await srv.postJson(endpoint, { question: 'hi', message: 'test message' }, { token: null });
      expect(noTok.status).toBe(403);

      const badTok = await srv.postJson(endpoint, { question: 'hi', message: 'test message' }, { token: 'wrong-token' });
      expect(badTok.status).toBe(403);

      const badOrigin = await srv.postJson(
        endpoint,
        { token, question: 'hi', message: 'test message' },
        { token, origin: 'https://evil.example.com' },
      );
      expect(badOrigin.status).toBe(403);

      const crossSite = await srv.postJson(
        endpoint,
        { token, question: 'hi', message: 'test message' },
        { token, headers: { 'sec-fetch-site': 'cross-site' } },
      );
      expect(crossSite.status).toBe(403);
    }

    // POST /api/ask-brain Tier 1 Ruflo + Vector store + What's new + Honest abstain
    const rufloAsk = await srv.postJson('/api/ask-brain', { question: 'What does Ruflo do?', eli15: true }, { token });
    expect(rufloAsk.status).toBe(200);
    expect(rufloAsk.data.ok).toBe(true);
    expect(rufloAsk.data.tier).toBe(1);
    expect(rufloAsk.data.costUsd).toBe(0);
    expect(rufloAsk.data.matchedRepo).toBe('ruflo');
    expect(rufloAsk.data.eli15Summary.length).toBeGreaterThan(30);
    expect(rufloAsk.data.technicalSummary.length).toBeGreaterThan(20);
    expect(rufloAsk.data.starterCommand).toContain('ruflo');
    expect(rufloAsk.data.diagramSvg).toContain('<svg class="ask-arch-svg"');
    expect(rufloAsk.data.diagramSvg).toContain('data-node-tip=');
    expect(rufloAsk.data.copyPrompt).toContain('What does Ruflo do?');

    const vecAsk = await srv.postJson('/api/ask-brain', { question: 'Which vector store should I use?', eli15: true }, { token });
    expect(vecAsk.status).toBe(200);
    expect(vecAsk.data.matchedRepo).toBe('ruvector');

    const gemAsk = await srv.postJson('/api/ask-brain', { question: 'How do I use @ruvector/typesafe?', eli15: true }, { token });
    expect(gemAsk.status).toBe(200);
    expect(gemAsk.data.matchedRepo).toBe('ruvector');
    expect(gemAsk.data.citations.some((c) => c.path.includes('ruvector-typesafe-core'))).toBe(true);

    // Oversize body (>1 MB) must return HTTP 413 immediately instead of hanging readBody
    const bigRes = await fetch(`${srv.baseUrl}/api/ask-brain`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: srv.baseUrl,
        'X-Console-Token': token,
      },
      body: JSON.stringify({ token, question: 'x'.repeat(1_050_000) }),
    });
    expect(bigRes.status).toBe(413);

    const newsAsk = await srv.postJson('/api/ask-brain', { question: "What's new from rUv?", eli15: true }, { token });
    expect(newsAsk.status).toBe(200);
    expect(newsAsk.data.matchConfidence).toBe('whats-new');
    expect(newsAsk.data.citations.length).toBeGreaterThan(0);

    const abstainAsk = await srv.postJson('/api/ask-brain', { question: 'Best recipe for blueberry sourdough pancakes?' }, { token });
    expect(abstainAsk.status).toBe(200);
    expect(abstainAsk.data.matchConfidence).toBe('honest-abstain');
    expect(abstainAsk.data.citations).toEqual([]);

    const emptyAsk = await srv.postJson('/api/ask-brain', { question: '   ' }, { token });
    expect(emptyAsk.status).toBe(400);

    // POST /api/feedback validates & writes to isolated cache file
    const badFb = await srv.postJson('/api/feedback', { message: 'hi' }, { token });
    expect(badFb.status).toBe(400);

    const okFb = await srv.postJson('/api/feedback', {
      category: 'idea',
      persona: 'novice',
      page: 'console',
      message: 'Please keep ELI15 diagrams front and center!',
    }, { token });
    expect(okFb.status).toBe(200);
    expect(okFb.data.ok).toBe(true);
    expect(okFb.data.githubIssueUrl).toContain('https://github.com/stuinfla/ruvnet-brain/issues/new?');
    const fbFile = path.join(fx.root, '.cache', 'ruvnet-brain', 'feedback-submissions.jsonl');
    expect(fs.existsSync(fbFile)).toBe(true);
    expect(fs.readFileSync(fbFile, 'utf8')).toContain('Please keep ELI15 diagrams front and center!');

    // POST /api/update-check (non-mutating, policy-safe)
    fs.mkdirSync(path.dirname(fx.policyFile), { recursive: true });
    fs.writeFileSync(fx.policyFile, JSON.stringify({ airgapped: true }));
    const chk = await srv.postJson('/api/update-check', {}, { token });
    expect(chk.status).toBe(200);
    expect(chk.data.ok).toBe(true);
    expect(chk.data.blockedReason).toContain('airgapped');
  });

  it('never leaks credentials from local CLI auth files and handles Tier 2 execution + failure fallback cleanly', async () => {
    const fx = makeFixture('mc-tier2-');
    const fakeBin = path.join(fx.root, 'bin');
    fs.mkdirSync(fakeBin, { recursive: true });
    const fakeClaude = path.join(fakeBin, 'claude');
    fs.writeFileSync(fakeClaude, '#!/bin/sh\necho ok\n', { mode: 0o755 });

    fs.mkdirSync(path.join(fx.root, '.claude'), { recursive: true });
    const SECRET = 'sk-ant-placeholder-token-should-never-leak-12345';
    fs.writeFileSync(path.join(fx.root, '.claude', '.credentials.json'), JSON.stringify({ token: SECRET }));

    const clis = detectLocalClis({
      home: fx.root,
      env: {},
      resolveBin: (cmd) => (cmd === 'claude' ? fakeClaude : null),
    });
    expect(JSON.stringify(clis)).not.toContain(SECRET);
    const claudeEntry = clis.find((c) => c.id === 'claude');
    expect(claudeEntry.readyForTier2).toBe(true);

    const tier2Ok = await answerAskBrain({
      question: 'What does Ruflo do?',
      mode: 'local-cli',
      cli: 'claude',
      home: fx.root,
      repoRoot: REPO,
      resolveBin: (cmd) => (cmd === 'claude' ? fakeClaude : null),
      runLocalCli: async ({ cliId }) => ({ ok: true, text: `Tailored via ${cliId}: run ruflo swarm init.` }),
    });
    expect(tier2Ok.tier).toBe(2);
    expect(tier2Ok.tier2Ok).toBe(true);
    expect(tier2Ok.tailoredAnswer).toContain('Tailored via claude');
    expect(tier2Ok.diagramSvg).toContain('TIER 2');

    const tier2Fail = await answerAskBrain({
      question: 'What does Ruflo do?',
      mode: 'local-cli',
      cli: 'claude',
      home: fx.root,
      repoRoot: REPO,
      resolveBin: (cmd) => (cmd === 'claude' ? fakeClaude : null),
      runLocalCli: async () => ({ ok: false, timedOut: true, error: 'Local claude timed out after 20s.' }),
    });
    expect(tier2Fail.tier).toBe(1);
    expect(tier2Fail.tier2Attempted).toBe(true);
    expect(tier2Fail.tier2Ok).toBe(false);
    expect(tier2Fail.fallbackReason).toContain('timed out');
    expect(tier2Fail.eli15Summary).toBeTruthy();

    const inv = gatherUpdateInventory({
      home: fx.root,
      consoleRoot: fx.root,
      repoRoot: REPO,
      env: { RUVNET_SETTINGS_FILE: fx.settingsFile },
      resolveBin: () => null,
    });
    expect(inv.scheduler.label).toBe(NIGHTLY_LABEL);

    const wn = gatherWhatsNew({ repoRoot: REPO });
    expect(wn.totalCount).toBeGreaterThanOrEqual(15);

    const mockCheck = await runUpdateCheckNow({
      home: fx.root,
      consoleRoot: fx.root,
      repoRoot: REPO,
      env: {},
      resolvePublished: async () => ({ version: '9.9.9', source: 'npm' }),
    });
    expect(mockCheck.updateAvailable).toBe(true);
    expect(mockCheck.latestVersion).toBe('9.9.9');

    const issueUrl = buildFeedbackIssueUrl({ category: 'bug', persona: 'engineer', message: 'Test bug', page: 'explainer' });
    expect(issueUrl).toContain('https://github.com/stuinfla/ruvnet-brain/issues/new?');
    expect(issueUrl).toContain('Explainer');
  });

  it('includes interactive Trust pipeline and Feedback modal across the public Explainer surface', () => {
    const expHtml = fs.readFileSync(path.join(REPO, 'explainer', 'index.html'), 'utf8');
    const expJs = fs.readFileSync(path.join(REPO, 'explainer', 'main.js'), 'utf8');
    expect(expHtml).toContain('id="why-trust"');
    expect(expHtml).toContain('id="why-trust-svg"');
    expect(expHtml).toMatch(/code-verified, not README-skimmed/i);
    expect(expHtml).toContain('id="exp-feedback-open"');
    expect(expHtml).toContain('id="exp-feedback-open-closing"');
    expect(expHtml).toContain('id="exp-feedback-open-foot"');
    expect(expHtml).toContain('id="exp-feedback-modal"');
    expect(expJs).toContain('why-trust-svg');
    expect(expJs).toContain('exp-feedback-modal');
  });

  it('routes dynamic mincut & core RuvNet concepts cleanly on /api/ask and /api/ask-brain without musica hijacks or raw markdown', async () => {
    const fx = makeFixture('mc-concept-p0-');
    const kbDir = path.join(fx.root, '.cache', 'ruvnet-brain', 'kb');
    fs.mkdirSync(kbDir, { recursive: true });
    for (const store of ['musica', 'ruvector', 'ruflo', 'agentdb', 'metaharness', 'qudag', 'safla', 'sparc', 'sublinear-time-solver', 'agenticow', 'rulake', 'agentic-qe', 'ruview']) {
      fs.writeFileSync(path.join(kbDir, `${store}.big.rvf`), 'x');
    }
    fs.writeFileSync(path.join(kbDir, 'capability-cards.md'), [
      '## musica',
      '[![badge](https://img.shields.io/badge/x-y-blue)](https://example.com) _The live studio: Structure-first audio separation via **dynamic mincut** stem rig._ (Auto-derived from `musica` repo: README.md)',
      '## ruvector',
      'Single-file binary vector database (RVF) with HNSW, MinCut, SONA, EWC++, RaBitQ, DiskANN, ACORN, and Prime-Radiant.',
      '## ruflo',
      'Multi-agent orchestration framework for Claude Code & Codex with AIDefence/AIMDS.',
      '## agentdb',
      'Persistent episodic cognitive memory across sessions.',
      '## metaharness',
      'Adaptive 2-stage model routing & Darwin flywheel.',
      '## qudag',
      'Post-quantum encrypted DAG messaging.',
      '## safla',
      'Self-Aware Feedback Loop Algorithm.',
      '## sparc',
      'Structured 5-phase AI engineering workflow.',
      '## sublinear-time-solver',
      'O(log n) sparse matrix and PageRank solver.',
      '## agenticow',
      'Copy-on-write vector memory branching.',
      '## rulake',
      'Sub-millisecond read-through vector cache.',
      '## agentic-qe',
      'Risk-based quality engineering fleet.',
      '## ruview',
      'Camera-free WiFi CSI presence & breath sensing.',
    ].join('\n'));
    fs.writeFileSync(path.join(kbDir, 'ruvector.meta.json'), JSON.stringify({
      entries: {
        a: { path: 'crates/ruvector-mincut/README.md', kind: 'doc', title: 'RuVector MinCut', preview: '# RuVector MinCut\nDynamic global minimum cuts with _Stoer-Wagner_ and WitnessTree coherence gating.' },
        b: { path: 'crates/ruvector-mincut/src/lib.rs', kind: 'source', title: 'lib.rs', preview: 'pub struct DynamicMinCut; pub struct MinCutBuilder;' },
        c: { path: 'crates/ruvector-mincut/docs/adr/ADR-001-anytime-valid-coherence-gate.md', kind: 'adr', title: 'ADR-001 Coherence Gate', preview: 'Permit Defer Deny coherence verdict gate.' },
        d: { path: 'crates/sona/src/ewc.rs', kind: 'source', title: 'ewc.rs', preview: 'Fisher EWC++ continual learning protection.' },
      },
    }));

    expect(stripMarkdownForProse('## _The live studio: **dynamic mincut** `[code]`_ [![b](u)](l)')).toBe(
      'The live studio: dynamic mincut [code]',
    );
    expect(stripMarkdownForProse('# RuVector MinCut [![Doc](https://a/b.svg)](https://d')).toBe('RuVector MinCut');

    const srv = await bootConsole(fx);
    const { data: state } = await srv.getJson('/api/state');
    const token = state.token;

    // Exact P0 failing case across both /api/ask and /api/ask-brain
    for (const endpoint of ['/api/ask', '/api/ask-brain']) {
      const res = await srv.postJson(endpoint, {
        question: 'What does dynamic mincut do and why is it important',
        eli15: true,
      }, { token });
      expect(res.status).toBe(200);
      expect(res.data.matchedRepo).toBe('ruvector');
      expect(res.data.matchedRepo).not.toBe('musica');
      expect(['gold-bank', 'concept-guide']).toContain(res.data.matchConfidence);
      expect(`${res.data.eli15Summary} ${res.data.builderSummary}`).toMatch(/DynamicMinCut|Stoer-Wagner|weakest bridge/i);
      expect(`${res.data.eli15Summary} ${res.data.builderSummary}`).toMatch(/Coherence Gate|contradictory|Permit/i);
      expect(res.data.eli15Summary).not.toMatch(/musica helps you|_The live studio|\*\*|\[!\[/i);
      expect(res.data.builderSummary).not.toMatch(/musica helps you|\*\*|\[!\[/i);
      expect(res.data.citations.some((c) => c.path === 'ruvector/crates/ruvector-mincut/src/lib.rs')).toBe(true);
      expect(res.data.citations.some((c) => c.path === 'ruvector/crates/ruvector-mincut/README.md')).toBe(true);
    }

    // Core concept coverage across the RuvNet ecosystem
    const coreConceptExpectations = [
      ['What does SONA do and why is it important', 'ruvector'],
      ['What does EWC++ do and why is it important', 'ruvector'],
      ['What does RaBitQ do and why is it important', 'ruvector'],
      ['What is .rvf format and why is it important', 'ruvector'],
      ['What do RVF cryptographic witness chains do and why is it important', 'ruvector'],
      ['What does AIMDS do and why is it important', 'ruflo'],
      ['What does MetaHarness do and why is it important', 'metaharness'],
      ['What does AgentDB do and why is it important', 'agentdb'],
      ['What does Ruflo do and why is it important', 'ruflo'],
      ['What does QuDAG do and why is it important', 'qudag'],
      ['What does SAFLA do and why is it important', 'safla'],
      ['What does SPARC do and why is it important', 'sparc'],
      ['What do sublinear algorithms do and why is it important', 'sublinear-time-solver'],
      ['How does Agentic QE risk-based quality engineering work?', 'agentic-qe'],
      ['How does WiFi CSI presence sensing in RuView work?', 'ruview'],
    ];

    const RAW_MARKDOWN = /(?:^#\s|\*\*[^*]+\*\*|(?:^|\s)_[^\s_][^_\n]*?[^\s_]_(?=$|[\s.,;:!?)])|\[!\[|```)/;
    for (const [q, expectedRepo] of coreConceptExpectations) {
      const res = await srv.postJson('/api/ask', { question: q, eli15: true }, { token });
      expect(res.status).toBe(200);
      expect(res.data.matchedRepo, `Expected ${expectedRepo} for "${q}"`).toBe(expectedRepo);
      expect(res.data.eli15Summary).not.toMatch(RAW_MARKDOWN);
      expect(res.data.eli15Summary).not.toMatch(/helps you\s+_/i);
    }

    // Explicitly naming musica still reaches musica cleanly with stripped markdown
    const musicaNamed = await srv.postJson('/api/ask', {
      question: 'What does musica do for live stems?',
      eli15: true,
    }, { token });
    expect(musicaNamed.status).toBe(200);
    expect(musicaNamed.data.matchedRepo).toBe('musica');
    expect(musicaNamed.data.eli15Summary).not.toMatch(RAW_MARKDOWN);
    expect(musicaNamed.data.eli15Summary).not.toContain('musica helps you');

    // ADR-110 Wave 1 Gold-Answer Bank: all 8 question shapes return distinct tailored answers + inline SVG
    const shapeProbes = [
      ['Hey, I heard rUv mention EWC++ — what is it in plain English?', 'what_is_it'],
      ['How does EWC++ actually work under the hood?', 'how_it_works'],
      ['Why is EWC++ important and significant?', 'why_important'],
      ['What does a good implementation of EWC++ look like?', 'good_impl'],
      ['What is the difference between a good and a bad implementation of EWC++?', 'good_vs_bad'],
      ['When should I implement EWC++, and when should I skip it?', 'when_to_use'],
      ['Where in my application architecture should I implement EWC++?', 'where_in_app'],
      ['How do I implement EWC++ step-by-step?', 'how_to_implement'],
    ];
    const distinctEli15 = new Set();
    for (const [q, expectedShape] of shapeProbes) {
      const res = await srv.postJson('/api/ask-brain', { question: q, eli15: true }, { token });
      expect(res.status).toBe(200);
      expect(res.data.matchConfidence).toBe('gold-bank');
      expect(res.data.matchedRepo).toBe('ruvector');
      expect(res.data.questionShape).toBe(expectedShape);
      expect(res.data.builderAnswer?.length).toBeGreaterThan(30);
      expect(Array.isArray(res.data.goodVsBad?.good)).toBe(true);
      expect(Array.isArray(res.data.goodVsBad?.bad)).toBe(true);
      expect(Array.isArray(res.data.whenToUse)).toBe(true);
      expect(Array.isArray(res.data.whenToSkip)).toBe(true);
      expect(res.data.whereInApp?.length).toBeGreaterThan(15);
      expect(res.data.starterCode?.length).toBeGreaterThan(20);
      expect(Array.isArray(res.data.verifiedCitations) && res.data.verifiedCitations.length).toBeGreaterThan(0);
      expect(res.data.svgDiagram).toMatch(/^\s*<svg\b[\s\S]*<\/svg>\s*$/);
      distinctEli15.add(res.data.eli15Summary);
    }
    expect(distinctEli15.size).toBe(8);
  });

  it('answers RuvNet Brain vs CLI, Cognitum, anti-hallucination, cross-session memory, abstains honestly, and skips DNS rebinding boilerplate on what-is-it', async () => {
    const fx = makeFixture('mc-qa-p0-p1-');
    const kbDir = path.join(fx.root, '.cache', 'ruvnet-brain', 'kb');
    fs.mkdirSync(kbDir, { recursive: true });
    for (const store of [
      'ruvector', 'ruflo', 'agentdb', 'metaharness', 'ruvnet-brain',
      'cognitum-public-docs', 'cognitum-support', 'cognitum-cogs',
    ]) {
      fs.writeFileSync(path.join(kbDir, `${store}.big.rvf`), 'x');
    }
    fs.writeFileSync(path.join(kbDir, 'capability-cards.md'), fs.readFileSync(path.join(REPO, 'kb', 'capability-cards.md'), 'utf8'));
    fs.writeFileSync(path.join(kbDir, 'ruvector.meta.json'), JSON.stringify({
      entries: {
        a: { path: '.claude/agents/random.md', kind: 'doc', title: 'Random Agent', chunk: '1/1', preview: 'Unrelated agent doc that should not replace exactGem citation hints.' },
        b: { path: 'crates/ruvector-typesafe-core/Cargo.toml', kind: 'doc', title: 'ruvector-typesafe-core', chunk: '1/1', preview: 'Rust crate / manifest: ruvector-typesafe-core typed LLM decision contracts.' },
        c: { path: 'crates/ruvector-typesafe-core/GROUND_TRUTH.md', kind: 'doc', title: 'GROUND TRUTH: ruvector-typesafe-core', chunk: '1/1', preview: 'Verified code-derived ground truth for ruvector-typesafe-core.' },
      },
    }));
    fs.writeFileSync(path.join(kbDir, 'RVF-GENERATIONS.json'), JSON.stringify({
      stores: {
        ruflo: { sourceCommit: 'df1204f53829568e59da0f69f637bd97905f4b24', builtUtc: '2026-11-29T19:24:30.131Z' },
        ruvector: { sourceCommit: '36563ffdc72bccdfcc7560093b5bf740e5bcc9fe', builtUtc: '2026-11-29T21:58:02.756Z' },
        'cognitum-public-docs': { builtUtc: '2026-11-29T20:00:00.000Z' },
      },
    }));
    fs.writeFileSync(path.join(kbDir, 'ruflo.meta.json'), JSON.stringify({
      entries: {
        a: { path: 'v3/@claude-flow/cli/README.md', kind: 'doc', title: 'Ruflo', chunk: '3/9', preview: 'Path A — Claude Code Plugins and full Ruflo multi-agent CLI install guide for coding teams.' },
        b: { path: 'v3/@claude-flow/cli/README.md', kind: 'doc', title: 'Ruflo', chunk: '6/9', preview: 'Without a token, a loopback server is still unauthenticated: any process on the machine, and any web page that can reach it via DNS rebinding, can call tools.' },
      },
    }));
    fs.writeFileSync(path.join(kbDir, 'cognitum-public-docs.meta.json'), JSON.stringify({
      entries: {
        a: { path: 'guide/overview.md', kind: 'doc', title: 'Cognitum Platform Overview', chunk: '1/1', preview: '# Cognitum Platform Overview > **Source:** Cognitum Public MCP Documentation (https://api.cognitum.one/v1/mcp/sse) Cognitum is an edge AI platform centered around the Seed.' },
      },
    }));
    fs.writeFileSync(path.join(kbDir, 'novice-translator.passages.jsonl'), [
      JSON.stringify({
        id: 'nv-auto-ruv-ruvector-hyperbolic-hnsw',
        repo: 'ruvector',
        category: 'capability',
        title: 'ruvector-hyperbolic-hnsw: Plain-English Capability Guide',
        intents: ['hierarchy search'],
        keywords: ['hyperbolic'],
        targetPaths: ['crates/ruvector-hyperbolic-hnsw/README.md'],
        text: '# ruvector-hyperbolic-hnsw\nTaxonomies fit better than in Euclidean space.',
      }),
      JSON.stringify({
        id: 'nv-ruvector-013',
        repo: 'ruvector',
        category: 'novice',
        title: 'AgenticDB & Shared Brain',
        intents: ['remember episodes'],
        keywords: ['AgenticDB'],
        targetPaths: ['crates/ruvector-core/src/agenticdb.rs'],
        text: '# AgenticDB & Shared Brain\n## Where to Look & When to Use It\nUse `ruvector-core::AgenticDB` with `npm i @ruvector/pi-brain`.\n',
      }),
      JSON.stringify({
        id: 'nv-cognitum-001',
        repo: 'cognitum-public-docs',
        category: 'novice',
        title: 'Cognitum Platform Overview',
        intents: ['edge AI Seed appliance'],
        keywords: ['Cognitum', 'Seed'],
        targetPaths: ['guide/overview.md'],
        text: '# Cognitum Platform Overview\n\nCognitum is an edge AI platform centered around the Seed appliance.\n\n## Where to Look & When to Use It\nRun `claude mcp add cognitum https://cognitum.one/mcpSse`.\n',
      }),
    ].join('\n') + '\n');

    // 1. bestPassageForFile skips DNS rebinding security boilerplate on what_is_it
    const whatIsPassage = bestPassageForFile(
      path.join(kbDir, 'ruflo.meta.json'),
      'ruflo',
      'v3/@claude-flow/cli/README.md',
      ['ruflo', 'cli', 'server'],
      { skipSecurityBoilerplate: true },
    );
    expect(whatIsPassage?.excerpt).not.toMatch(/DNS rebinding/i);
    expect(whatIsPassage?.excerpt).toMatch(/Claude Code Plugins/i);

    // 2. matchNoviceCardForQuestion never lets capability boilerplate hijack comparison/skeptical queries,
    //    allows 1-token ecosystem names, and extracts card-specific commands (never blindly @ruvector/rvf)
    expect(matchNoviceCardForQuestion('why is it better than codex', ['ruvector'], { kbDir, repoRoot: REPO })).toBeNull();
    const cogSingle = matchNoviceCardForQuestion('cognitum', ['cognitum-public-docs'], { kbDir, repoRoot: REPO });
    expect(cogSingle?.card?.id).toBe('nv-cognitum-001');
    expect(extractNoviceStarterCommand(cogSingle.card, 'cognitum-public-docs')).toBe('claude mcp add cognitum https://cognitum.one/mcpSse');
    expect(matchNoviceCardForQuestion('rupro', ['cognitum-public-docs', 'ruvector'], { kbDir, repoRoot: REPO })).toBeNull();
    const agenticDbCard = {
      repo: 'ruvector',
      title: 'AgenticDB & Shared Brain',
      text: '# AgenticDB\n\n## Where to Look & When to Use It\nRun `npm install ruvector` or `ruflo memory store` for AgentDB.',
    };
    expect(extractNoviceStarterCommand(agenticDbCard, 'ruvector')).toBe('npm install ruvector');

    // 2b. exactGem (whats-new) uses gem citationPath hints rather than unrelated .claude/agents fallbacks
    const typesafeGem = await answerAskBrain({ question: 'How do I use @ruvector/typesafe?', eli15: true, kbDir, repoRoot: REPO });
    expect(typesafeGem.citations.some((c) => c.path === 'ruvector/crates/ruvector-typesafe-core/Cargo.toml' && c.provenance === 'indexed-file')).toBe(true);
    expect(typesafeGem.citations.some((c) => c.path.includes('random.md'))).toBe(false);

    // 3. End-to-end answerAskBrain assertions: architecture comparisons route to ruvnet-architecture first,
    // while ruvnet-brain matches ONLY when "ruvnet brain" or "brain" is specifically asked about.
    for (const q of ['why is it better than codex', "why can't I just use claude code", 'Why is RuvNet better than Claude Code?', 'RuvNet architecture vs Claude Code']) {
      const r = await answerAskBrain({ question: q, eli15: true, kbDir, repoRoot: REPO });
      expect(r.matchedRepo, q).toBe('ruvnet');
      expect(r.matchConfidence, q).toBe('gold-bank');
      expect(r.eli15Summary, q).toMatch(/KEEP/i);
      expect(r.eli15Summary, q).toMatch(/SONA|AgentDB|RuVector|Ruflo|MetaHarness/);
      expect(r.svgDiagram, q).toMatch(/<svg/);
    }
    for (const q of ['why use ruvnet brain instead of codex', 'Why is RuvNet Brain better than Claude Code?']) {
      const r = await answerAskBrain({ question: q, eli15: true, kbDir, repoRoot: REPO });
      expect(r.matchedRepo, q).toBe('ruvnet-brain');
      expect(r.matchConfidence, q).toBe('gold-bank');
      expect(r.eli15Summary, q).toMatch(/KEEP/i);
      expect(r.eli15Summary, q).toMatch(/214/);
      expect(r.svgDiagram, q).toMatch(/<svg/);
    }

    for (const q of ['what is cognitum', 'cognitum']) {
      const r = await answerAskBrain({ question: q, eli15: true, kbDir, repoRoot: REPO });
      expect(r.matchedRepo, q).toBe('cognitum-public-docs');
      expect(r.matchConfidence, q).toBe('gold-bank');
      expect(r.eli15Summary, q).toMatch(/10 indexed Cognitum/i);
      expect(r.svgDiagram, q).toMatch(/<svg/);
      expect(r.citations.some((c) => c.path === 'cognitum-public-docs/guide/overview.md' && c.excerpt), q).toBe(true);
    }

    const antiHalluc = await answerAskBrain({ question: 'how do I stop my AI from hallucinating', eli15: true, kbDir, repoRoot: REPO });
    expect(antiHalluc.matchedRepo).toBe('ruvector');
    expect(`${antiHalluc.eli15Summary} ${antiHalluc.builderSummary}`).toMatch(/Prime-Radiant/i);
    expect(`${antiHalluc.eli15Summary} ${antiHalluc.builderSummary}`).toMatch(/Cognitum Gate/i);
    expect(`${antiHalluc.eli15Summary} ${antiHalluc.builderSummary}`).toMatch(/RuvNet Brain/i);
    expect(antiHalluc.citations.some((c) => c.path === 'ruvector/crates/prime-radiant/GROUND_TRUTH.md')).toBe(true);
    expect(antiHalluc.citations.some((c) => c.path === 'ruvnet-brain/kb/forge-ask-all.mjs')).toBe(true);

    const remember = await answerAskBrain({ question: 'how do I make my AI remember things across sessions', eli15: true, kbDir, repoRoot: REPO });
    expect(remember.matchedRepo).toBe('agentdb');
    expect(remember.starterCommand).toContain('ruflo memory store');
    expect(remember.starterCommand).not.toContain('@ruvector/rvf');
    expect(JSON.stringify(remember.citations)).not.toMatch(/PLACEHOLDER EMBEDDINGS/i);

    const ruproRes = await answerAskBrain({ question: 'what is rupro', eli15: true, kbDir, repoRoot: REPO });
    expect(ruproRes.matchConfidence).toBe('concept-guide');
    expect(ruproRes.title).toMatch(/ruPro/i);

    const betterThanClaude = await answerAskBrain({ question: 'what makes this site better than claude code?', eli15: true, kbDir, repoRoot: REPO });
    expect(betterThanClaude.matchConfidence).toBe('gold-bank');
    expect(betterThanClaude.title).toMatch(/Complete RuvNet Architecture/i);
    expect(betterThanClaude.diagramSvg || '').toContain('<svg');

    for (const q of ['what is the weather in Miami']) {
      const r = await answerAskBrain({ question: q, eli15: true, kbDir, repoRoot: REPO });
      expect(r.matchConfidence, q).toBe('honest-abstain');
      expect(r.followUps).toBeNull();
    }
  });

  it('answers "RuvNet vs. Claude Code" with ruvnet-architecture and "RuvNet Brain vs. CLI" with ruvnet-brain, each with untouched side-by-side diagrams and three live follow-ups', async () => {
    const fx = makeFixture();
    const kbDir = path.join(fx.root, '.cache', 'ruvnet-brain', 'kb');
    fs.mkdirSync(kbDir, { recursive: true });
    for (const name of ['ruvector', 'ruflo', 'agentdb', 'metaharness', 'ruvnet-brain']) {
      fs.writeFileSync(path.join(kbDir, `${name}.big.rvf`), 'RVF');
    }
    const bank = JSON.parse(fs.readFileSync(path.join(REPO, 'data/gold-answer-bank.json'), 'utf8'));
    const archBanked = bank.entries.filter((e) => e.conceptId === 'ruvnet-architecture');
    expect(archBanked).toHaveLength(8);
    const brainBanked = bank.entries.filter((e) => e.conceptId === 'ruvnet-brain');
    expect(brainBanked).toHaveLength(8);

    // 1. Generic comparison lands on ruvnet-architecture (14th flagship concept)
    const archRes = await answerAskBrain({ question: 'Why is Ruvnet better than just using Claude code?', eli15: true, kbDir, repoRoot: REPO });
    expect(archRes.matchConfidence).toBe('gold-bank');
    expect(archRes.matchedRepo).toBe('ruvnet');
    const archEntry = archBanked.find((e) => e.svgDiagram === archRes.svgDiagram);
    expect(archEntry, 'svgDiagram must be the banked ruvnet-architecture diagram, unmodified').toBeTruthy();
    expect(archRes.svgDiagramSimple).toBe(archRes.svgDiagram);
    expect(polishConceptDiagram(archEntry.svgDiagram, { simple: true, conceptId: 'ruvnet-architecture', conceptName: 'RuvNet Architecture' })).toBe(archEntry.svgDiagram);
    for (const e of archBanked) expect(e.svgDiagram, e.id).toBe(archEntry.svgDiagram);
    expect(archRes.svgDiagram).toContain('viewBox="0 0 760 360"');
    expect(archRes.svgDiagram).toContain('data-rnb-diagram="custom"');
    expect(archRes.svgDiagram).toContain('Keep Claude Code. Remove its five ceilings.');
    expect(archRes.followUps).toHaveLength(3);
    for (const fu of archRes.followUps) {
      const next = await answerAskBrain({ question: fu, eli15: true, kbDir, repoRoot: REPO });
      expect(next.matchConfidence, fu).toBe('gold-bank');
      expect(next.followUps, fu).toHaveLength(3);
    }

    // 2. Explicit Brain query lands on ruvnet-brain with untouched diagram
    const res = await answerAskBrain({ question: 'Why is RuvNet Brain better than just using Claude code?', eli15: true, kbDir, repoRoot: REPO });
    expect(res.matchConfidence).toBe('gold-bank');
    expect(res.matchedRepo).toBe('ruvnet-brain');

    // The hand-built diagram is served byte-for-byte at every depth: polish must not re-lay it out or relabel it.
    const entry = brainBanked.find((e) => e.svgDiagram === res.svgDiagram);
    expect(entry, 'svgDiagram must be the banked diagram, unmodified').toBeTruthy();
    expect(res.svgDiagramSimple).toBe(res.svgDiagram);
    expect(polishConceptDiagram(entry.svgDiagram, { simple: true, conceptId: 'ruvnet-brain', conceptName: 'RuvNet Brain' })).toBe(entry.svgDiagram);
    for (const e of brainBanked) expect(e.svgDiagram, e.id).toBe(entry.svgDiagram);
    const svg = res.svgDiagram;
    expect(svg).toContain('viewBox="0 0 760 320"');
    expect(svg).toContain('data-rnb-diagram="custom"');
    expect(svg).toContain('@keyframes');
    expect(svg).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(svg).not.toMatch(/<script\b/i);
    for (const label of [
      'Frozen at training cutoff', 'Blank slate every new chat', 'Single agent loop', 'Frontier model on everything', 'No write-path grounding guardrails',
      'Live 214-library RVF HNSW grounding', 'Persistent AgentDB memory', 'Hardware-sized Ruflo swarms', 'MetaHarness 3-tier routing', 'Hosted MCP or 100% Local privacy',
    ]) expect(svg, label).toContain(label);

    expect(res.followUps).toHaveLength(3);
    for (const fu of res.followUps) {
      const next = await answerAskBrain({ question: fu, eli15: true, kbDir, repoRoot: REPO });
      expect(next.matchConfidence, fu).toBe('gold-bank');
      expect(next.followUps, fu).toHaveLength(3);
    }

    // A concept entry with no followUps of its own still offers three, each one a different answer on the same concept.
    const hnsw = await answerAskBrain({ question: 'what is hnsw', eli15: true, kbDir, repoRoot: REPO });
    expect(hnsw.matchConfidence).toBe('gold-bank');
    expect(hnsw.followUps).toHaveLength(3);
    expect(new Set(hnsw.followUps).size).toBe(3);
    const seen = new Set([hnsw.eli15Summary]);
    for (const fu of hnsw.followUps) {
      const next = await answerAskBrain({ question: fu, eli15: true, kbDir, repoRoot: REPO });
      expect(next.matchConfidence, fu).toBe('gold-bank');
      expect(next.title, fu).toBe(hnsw.title);
      expect(seen.has(next.eli15Summary), `${fu} must open a different answer`).toBe(false);
      seen.add(next.eli15Summary);
    }
    for (const e of bank.entries) expect(goldBankFollowUps(e), e.id).toHaveLength(3);

    // The card puts the picture straight under the summary and one trust line under the picture.
    const mcJs = fs.readFileSync(path.join(REPO, 'console/mission-control.js'), 'utf8');
    const order = ["{ class: 'mc-ans-summary' }, dp?.lede", 'conceptDiagramBox,\n        trustStrip,', 'deepBox,\n        sources,'].map((needle) => mcJs.indexOf(needle));
    expect(order.every((i) => i > 0), `card order markers ${order}`).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(mcJs).toContain('mc-trust-strip');
  });

  it('serves the 500-question Fable-graded Gold Bank with fast lookups, SVG diagrams, citations, and clickable followUps while reporting 612 total explainers', async () => {
    const stats = goldAnswerBankStats();
    expect(stats).toEqual({
      goldEntries: 112,
      goldConcepts: 14,
      totalEntries: 112,
      questionEntries: 500,
      totalVerifiedExplainers: 612,
    });

    const fx = makeFixture('mc-500q-');
    const exactRes = await answerAskBrain({
      question: "How do I stop my AI from forgetting yesterday's decisions?",
      eli15: true,
      repoRoot: REPO,
      home: fx.root,
    });
    expect(exactRes.matchConfidence).toBe('gold-bank');
    expect(exactRes.goldQuestionId).toBe('gq-101');
    expect(exactRes.matchedRepo).toBe('agentdb');
    expect(exactRes.eli15Summary.length).toBeGreaterThan(40);
    expect(exactRes.builderAnswer.length).toBeGreaterThan(40);
    expect(exactRes.technicalSummary.length).toBeGreaterThan(40);
    expect(exactRes.starterCommand).toContain('ruflo memory store');
    expect(exactRes.svgDiagram).toMatch(/^\s*<svg\b[\s\S]*<\/svg>\s*$/);
    expect(exactRes.citations.length).toBeGreaterThanOrEqual(2);
    expect(Array.isArray(exactRes.followUps)).toBe(true);
    expect(exactRes.followUps).toHaveLength(3);

    // Follow-up chip text routes straight into its own verified 500-Q entry
    const followRes = await answerAskBrain({
      question: exactRes.followUps[0],
      eli15: true,
      repoRoot: REPO,
      home: fx.root,
    });
    expect(followRes.matchConfidence).toBe('gold-bank');
    expect(followRes.goldQuestionId).toBeTruthy();
    expect(followRes.goldQuestionId).not.toBe(exactRes.goldQuestionId);
    expect(followRes.followUps).toHaveLength(3);

    // Paraphrased fuzzy query hits 500-Q inverted index accurately
    const fuzzyRes = await answerAskBrain({
      question: 'How does RuLake share compressed cache across cloud storage?',
      eli15: true,
      repoRoot: REPO,
      home: fx.root,
    });
    expect(fuzzyRes.matchConfidence).toBe('gold-bank');
    expect(fuzzyRes.matchedRepo).toBe('rulake');
    expect(fuzzyRes.followUps).toHaveLength(3);

    // Fast UI behavior meter + Delve further chips rendered in console JS
    const deckJs = fs.readFileSync(path.join(REPO, 'console', 'command-deck.js'), 'utf8');
    const mcJs = fs.readFileSync(path.join(REPO, 'console', 'mission-control.js'), 'utf8');
    expect(deckJs).toContain('mc-coach-meter');
    expect(deckJs).toContain('Only when asked');
    expect(deckJs).toContain('Recalls + promotes');
    expect(mcJs).toContain('Delve further');
    expect(mcJs).toContain('mc-followup-chip');
  });

  it('strips shebangs, Module doc-comment headers, and raw YAML frontmatter from citation quotes', () => {
    const fx = makeFixture('mc-excerpt-clean-');
    const kbDir = path.join(fx.root, '.cache', 'ruvnet-brain', 'kb');
    fs.mkdirSync(kbDir, { recursive: true });
    const metaPath = path.join(kbDir, 'sample.meta.json');
    fs.writeFileSync(metaPath, JSON.stringify({
      entries: {
        a: {
          path: 'bin/cli.mjs',
          kind: 'source',
          title: 'cli.mjs',
          chunk: '1/1',
          preview: '#!/usr/bin/env node Starts the local vector search command line interface with zero external servers.',
        },
        b: {
          path: 'scripts/build.mjs',
          kind: 'source',
          title: 'build.mjs',
          chunk: '1/1',
          preview: 'Module scripts/build.mjs — doc comment: Inlines scripts and styles into the standalone console bundle with zero dependencies.',
        },
        c: {
          path: 'docs/adr/0001-closed.md',
          kind: 'adr',
          title: 'ADR-0001',
          chunk: '1/1',
          preview: '--- id: ADR-0001 status: Accepted date: 2026-06-27 --- # ADR-0001: Ship a verified zip bundle rather than one monolithic file.',
        },
        d: {
          path: 'docs/adr/0002-open.md',
          kind: 'adr',
          title: 'ADR-0002',
          chunk: '1/1',
          preview: '--- id: ADR-0002 title: Example unclosed metadata block status: Proposed date: 2026-05-04 authors: - reviewer',
        },
      },
    }));

    const cliQuote = bestPassageForFile(metaPath, 'sample', 'bin/cli.mjs', ['vector', 'search']);
    expect(cliQuote?.excerpt).toBe('Starts the local vector search command line interface with zero external servers.');
    expect(cliQuote?.excerpt).not.toContain('#!/usr/bin/env');

    const modQuote = bestPassageForFile(metaPath, 'sample', 'scripts/build.mjs', ['console', 'bundle']);
    expect(modQuote?.excerpt).toBe('Inlines scripts and styles into the standalone console bundle with zero dependencies.');
    expect(modQuote?.excerpt).not.toMatch(/Module\s+.*doc comment:/i);

    const closedYaml = bestPassageForFile(metaPath, 'sample', 'docs/adr/0001-closed.md', ['verified', 'bundle']);
    expect(closedYaml?.excerpt).toBe('ADR-0001: Ship a verified zip bundle rather than one monolithic file.');
    expect(closedYaml?.excerpt).not.toMatch(/status:\s*Accepted/i);

    const openYaml = bestPassageForFile(metaPath, 'sample', 'docs/adr/0002-open.md', ['Example']);
    expect(openYaml?.excerpt).toBe('');
  });
});
