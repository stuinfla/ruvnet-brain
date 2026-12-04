// v55-easy-button.test.mjs — Milestone 3 & 4 verification: Easy Button presets over real HTTP,
// What's Inside ELI15 guide, one-time GitHub Star Ask (starPromptDismissed), enterprise policy lock respect,
// and one-time existing-user v5.5 migration notice in session-start-core.mjs.

import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SETTINGS_SCHEMA,
  defaults,
  effectiveDefaults,
  loadEffectiveSettings,
  saveSettings,
  validate,
} from '../../plugin/scripts/user-settings.mjs';
import { runSessionStart } from '../../plugin/scripts/session-start-core.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONSOLE_MJS = path.join(REPO, 'scripts/onboarding-console.mjs');
const DECK_JS = fs.readFileSync(path.join(REPO, 'console/command-deck.js'), 'utf8');
const PLUGIN_ROOT = path.join(REPO, 'plugin');
const PLUGIN_VERSION = JSON.parse(
  fs.readFileSync(path.join(PLUGIN_ROOT, '.claude-plugin/plugin.json'), 'utf8'),
).version;
const [MAJ_VER, MIN_VER] = PLUGIN_VERSION.split('.').map((n) => parseInt(n, 10) || 0);
const PREV_MINOR_VERSION = MIN_VER > 0 ? `${MAJ_VER}.${MIN_VER - 1}.1` : `${Math.max(0, MAJ_VER - 1)}.9.1`;

const cleanups = [];

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop();
    try { await fn(); } catch { /* best-effort cleanup */ }
  }
});

function makeTempFixture(prefix = 'v55-easy-') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const projectDir = path.join(root, 'workspace');
  fs.mkdirSync(projectDir, { recursive: true });
  const settingsFile = path.join(root, '.config', 'ruvnet-brain', 'settings.json');
  const policyFile = path.join(root, 'etc-ruvnet-brain', 'policy.json');
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, projectDir, settingsFile, policyFile };
}

async function bootIsolatedConsole({ home, cwd, settingsFile, policyFile }) {
  const runner = `
    const m = await import(${JSON.stringify(pathToFileURL(CONSOLE_MJS).href)});
    m.gatherState(${JSON.stringify(cwd)}, { fleet: false });
    const server = m.startServer({ port: 0, open: false, cwd: ${JSON.stringify(cwd)} });
    server.once('listening', () => {
      const addr = server.address();
      process.stdout.write('READY:' + JSON.stringify({ port: addr.port }) + '\\n');
    });
    process.on('SIGTERM', () => {
      server.close(() => process.exit(0));
    });
  `;

  const child = spawn(process.execPath, ['--input-type=module', '-e', runner], {
    cwd,
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      RUVNET_SETTINGS_FILE: settingsFile,
      RUVNET_ENTERPRISE_POLICY_FILE: policyFile,
      CONSOLE_PORT: '0',
      RUVNET_CONSOLE_DISABLE_BACKGROUND_REFRESH: '1',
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
    const timer = setTimeout(() => {
      reject(new Error(`Console failed to boot within 30s\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    }, 30_000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      const match = /READY:(\{[^\n]+\})/.exec(stdout);
      if (match) {
        clearTimeout(timer);
        resolve(JSON.parse(match[1]).port);
      }
    });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Console exited early (${code})\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  async function getState() {
    const res = await fetch(`${baseUrl}/api/state`);
    expect(res.status).toBe(200);
    return res.json();
  }
  async function getText(pathname) {
    const res = await fetch(`${baseUrl}${pathname}`);
    expect(res.status).toBe(200);
    return res.text();
  }
  async function postJson(endpoint, payload, { token, origin = baseUrl } = {}) {
    const headers = { 'Content-Type': 'application/json', Origin: origin };
    if (token) headers['X-Console-Token'] = token;
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    return { status: res.status, data };
  }

  return { port, baseUrl, getState, getText, postJson };
}

function createMiniDom() {
  const byId = new Map();

  class MiniElement {
    constructor(tagName) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.nodeType = 1;
      this.children = [];
      this.parentNode = null;
      this.parentElement = null;
      this.attributes = {};
      this.dataset = {};
      this.events = new Map();
      this.style = {};
      this._id = '';
      this._className = '';
      this._hidden = false;
      this._disabled = false;
      this._textContent = '';
      this._innerHTML = '';
      this.open = false;
      this.classList = {
        _set: new Set(),
        add: (...cls) => { cls.forEach((c) => this.classList._set.add(c)); this._syncClass(); },
        remove: (...cls) => { cls.forEach((c) => this.classList._set.delete(c)); this._syncClass(); },
        toggle: (c, force) => {
          const on = force === undefined ? !this.classList._set.has(c) : Boolean(force);
          if (on) this.classList._set.add(c); else this.classList._set.delete(c);
          this._syncClass();
          return on;
        },
        contains: (c) => this.classList._set.has(c),
      };
    }
    _syncClass() { this._className = [...this.classList._set].join(' '); }
    set className(val) {
      this._className = String(val || '');
      this.classList._set = new Set(this._className.split(/\s+/).filter(Boolean));
    }
    get className() { return this._className; }
    set id(val) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(val || '');
      if (this._id) byId.set(this._id, this);
    }
    get id() { return this._id; }
    set hidden(val) { this._hidden = Boolean(val); }
    get hidden() { return this._hidden; }
    set disabled(val) { this._disabled = Boolean(val); }
    get disabled() { return this._disabled; }
    set textContent(val) { this._textContent = val == null ? '' : String(val); this.children = []; }
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
    }
    set innerHTML(val) { this._innerHTML = String(val || ''); this.children = []; this._textContent = ''; }
    get innerHTML() { return this._innerHTML; }
    setAttribute(k, v) {
      const key = String(k);
      const str = String(v);
      this.attributes[key] = str;
      if (key === 'id') this.id = str;
      else if (key === 'class') this.className = str;
      else if (key === 'hidden') this._hidden = true;
      else if (key === 'disabled') this._disabled = true;
      else if (key.startsWith('data-')) {
        const prop = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[prop] = str;
      }
    }
    getAttribute(k) {
      if (k === 'id') return this._id || null;
      if (k === 'class') return this._className || null;
      return Object.hasOwn(this.attributes, k) ? this.attributes[k] : null;
    }
    addEventListener(type, fn) {
      if (!this.events.has(type)) this.events.set(type, []);
      this.events.get(type).push(fn);
    }
    async click() {
      for (const fn of this.events.get('click') || []) {
        await fn({ type: 'click', currentTarget: this, target: this });
      }
    }
    focus() {}
    scrollIntoView() {}
    closest() { return null; }
    _attach(node) {
      if (node && typeof node === 'object') { node.parentNode = this; node.parentElement = this; }
      return node;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n == null || n === false) continue;
        this.children.push(typeof n === 'string' ? { nodeType: 3, textContent: n } : this._attach(n));
      }
    }
    appendChild(node) { this.append(node); return node; }
    prepend(...nodes) {
      const items = [];
      for (const n of nodes) {
        if (n == null || n === false) continue;
        items.push(typeof n === 'string' ? { nodeType: 3, textContent: n } : this._attach(n));
      }
      this.children.unshift(...items);
    }
    before(...nodes) {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx === -1) return;
      const items = nodes.filter((n) => n != null && n !== false)
        .map((n) => (typeof n === 'string' ? { nodeType: 3, textContent: n } : this.parentNode._attach(n)));
      this.parentNode.children.splice(idx, 0, ...items);
    }
    replaceChildren(...nodes) { this.children = []; this._textContent = ''; this.append(...nodes); }
    insertAdjacentElement(pos, el) {
      if (pos === 'afterend' && this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        this.parentNode.children.splice(idx + 1, 0, this.parentNode._attach(el));
      }
    }
    insertBefore(newNode, refNode) {
      const idx = refNode ? this.children.indexOf(refNode) : -1;
      if (idx === -1) this.append(newNode);
      else this.children.splice(idx, 0, this._attach(newNode));
    }
    _walk(pred, out = []) {
      for (const c of this.children) {
        if (!c || c.nodeType === 3) continue;
        if (pred(c)) out.push(c);
        c._walk(pred, out);
      }
      return out;
    }
    _matches(sel) {
      if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
      if (sel.startsWith('#')) return this.id === sel.slice(1);
      const attrEq = /^\[([^=\]]+)="([^"]*)"\]$/.exec(sel);
      if (attrEq) return this.attributes[attrEq[1]] === attrEq[2];
      if (sel.startsWith('[') && sel.endsWith(']')) return Object.hasOwn(this.attributes, sel.slice(1, -1));
      return false;
    }
    querySelectorAll(sel) {
      return this._walk((n) => n._matches(sel));
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const root = new MiniElement('html');
  const body = new MiniElement('body');
  root.append(body);
  const ensureId = (id, tag = 'div') => {
    const existing = byId.get(id);
    if (existing) return existing;
    const node = new MiniElement(tag);
    node.id = id;
    body.append(node);
    return node;
  };
  const main = ensureId('main', 'main');
  for (const id of ['card-brain', 'group-suggested', 'card-recs', 'card-capabilities', 'card-galaxy-3d', 'card-advanced']) {
    const el = new MiniElement('section');
    el.id = id;
    main.append(el);
  }
  ensureId('brain-ver', 'span');
  ensureId('brain-scope', 'span');
  ensureId('brain-proactivity', 'span');

  const document = {
    readyState: 'complete',
    hidden: false,
    body,
    createElement: (tag) => new MiniElement(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    getElementById: (id) => byId.get(id) || root.querySelector(`#${id}`),
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    addEventListener: () => {},
  };

  return { document, main };
}

async function mountDeckAgainstServer({ baseUrl, token, interceptFetch = null }) {
  const { document } = createMiniDom();
  const windowObj = {
    __CONSOLE_TOKEN__: token,
    location: { hash: '' },
    addEventListener: () => {},
    requestIdleCallback: undefined,
    document,
  };
  const posted = [];
  const context = {
    Map, Set, Array, Object, String, Number, Boolean, Math, Date, JSON, URLSearchParams, Error, Promise,
    encodeURIComponent,
    setTimeout, clearTimeout,
    setInterval: () => 0,
    clearInterval,
    localStorage: { getItem: () => null, setItem: () => {} },
    navigator: { hardwareConcurrency: 8 },
    window: windowObj,
    document,
    fetch: async (url, init) => {
      if (init?.method === 'POST') posted.push({ url, body: JSON.parse(init.body) });
      if (interceptFetch) {
        const overridden = await interceptFetch(url, init);
        if (overridden) return overridden;
      }
      const res = await fetch(`${baseUrl}${url}`, init);
      return res;
    },
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(DECK_JS, context);
  await new Promise((r) => setTimeout(r, 60));
  return { document, windowObj, posted };
}

describe('user-settings starPromptDismissed schema & persistence', () => {
  it('defaults starPromptDismissed to false in effective settings without polluting core defaults()', () => {
    const entry = SETTINGS_SCHEMA.find((s) => s.key === 'starPromptDismissed');
    expect(entry).toBeDefined();
    expect(entry.type).toBe('bool');
    expect(entry.default).toBe(false);
    expect(entry.optionalInValues).toBe(true);
    expect(entry.escalates).toEqual([]);

    expect(Object.hasOwn(defaults(), 'starPromptDismissed')).toBe(false);
    expect(effectiveDefaults().starPromptDismissed).toBe(false);

    const bad = validate({ starPromptDismissed: 'yes' });
    expect(bad.ok).toBe(false);
    expect(bad.values.starPromptDismissed).toBe(false);

    const { settingsFile, policyFile } = makeTempFixture('v55-star-schema-');
    expect(loadEffectiveSettings(settingsFile, { policyFile }).values.starPromptDismissed).toBe(false);
    expect(saveSettings({ starPromptDismissed: true }, { file: settingsFile }).ok).toBe(true);
    expect(loadEffectiveSettings(settingsFile, { policyFile }).values.starPromptDismissed).toBe(true);
  });
});

describe('Console Easy Button presets, What\'s Inside guide & GitHub Star Ask over real HTTP', () => {
  it('serves ELI15 guide, Easy Button & Star Ask markup and round-trips starPromptDismissed via real HTTP', async () => {
    const { root, projectDir, settingsFile, policyFile } = makeTempFixture('v55-easy-http-');
    const srv = await bootIsolatedConsole({ home: root, cwd: projectDir, settingsFile, policyFile });

    const html = await srv.getText('/index.html');
    expect(html).toContain('<span class="brand-text">RuvNet Brain Console</span>');
    expect(html).toContain('<span class="ov-eb-brand">RuvNet Brain Console </span>');
    expect(html).toContain('id="card-easy-button"');
    expect(html).toContain('How do you work?');
    expect(html).toContain('id="card-whats-inside"');
    expect(html).toContain('213+ Open-Source Repos');
    expect(html).toContain('Gists');
    expect(html).toContain('Agentics Videos');
    expect(html).toContain('27 meetup');
    expect(html).toContain('26 full searchable transcripts');
    expect(html).toContain('x.ruv.io');
    expect(html).toContain('id="card-star-ask"');
    expect(html).toContain('https://github.com/stuinfla/ruvnet-brain');

    const initial = await srv.getState();
    expect(initial.sections.userSettings.starPromptDismissed).toBe(false);
    expect(initial.sections.userSettings.effectiveValues.starPromptDismissed).toBe(false);

    const badStar = await srv.postJson(
      '/api/save-user-settings',
      { values: { starPromptDismissed: 'not-a-bool' } },
      { token: initial.token },
    );
    expect(badStar.status).toBe(200);
    expect(badStar.data.ok).toBe(false);
    expect(fs.existsSync(settingsFile)).toBe(false);

    const dismissed = await srv.postJson(
      '/api/save-user-settings',
      { values: { starPromptDismissed: true } },
      { token: initial.token },
    );
    expect(dismissed.status).toBe(200);
    expect(dismissed.data.ok).toBe(true);
    expect(dismissed.data.values.starPromptDismissed).toBe(true);

    const reloaded = await srv.getState();
    expect(reloaded.sections.userSettings.starPromptDismissed).toBe(true);
    expect(reloaded.sections.userSettings.effectiveValues.starPromptDismissed).toBe(true);
    expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).settings.starPromptDismissed).toBe(true);
  }, 45_000);

  it('applies Easy Button presets & dismisses Star Ask via real command-deck.js clicks over HTTP', async () => {
    const { root, projectDir, settingsFile, policyFile } = makeTempFixture('v55-easy-ui-');
    const srv = await bootIsolatedConsole({ home: root, cwd: projectDir, settingsFile, policyFile });
    const initial = await srv.getState();
    const { document, posted } = await mountDeckAgainstServer({ baseUrl: srv.baseUrl, token: initial.token });

    // All 3 skill presets + 2 environment modes + ELI15 guide + Star Ask render cleanly
    expect(document.querySelectorAll('[data-easy-skill="vibe"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-easy-skill="builder"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-easy-skill="engineer"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-easy-env="home"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-easy-env="corporate"]')).toHaveLength(1);

    const insideText = document.getElementById('card-whats-inside').textContent;
    expect(insideText).toContain('213+ Open-Source Repos');
    expect(insideText).toContain('Gists');
    expect(insideText).toContain('Agentics Videos');
    expect(insideText).toContain('x.ruv.io');

    const starCard = document.getElementById('card-star-ask');
    expect(starCard.hidden).toBe(false);

    // 1. Click Practical Builder (default Home env) -> hosted + full + auto-github-signed + advocacy 3
    await document.querySelector('[data-easy-skill="builder"]').click();
    expect(document.getElementById('easy-why-panel').textContent).toContain('Why we chose these defaults for you');
    expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).settings).toMatchObject({
      advocacy: 3,
      corpusMode: 'hosted',
      advisorMode: 'full',
      updatePolicy: 'auto-github-signed',
    });

    // 2. Switch Environment -> Corporate / Locked-Down -> local + read-only + manual + advocacy 3
    await document.querySelector('[data-easy-env="corporate"]').click();
    expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).settings).toMatchObject({
      advocacy: 3,
      corpusMode: 'local',
      advisorMode: 'read-only',
      updatePolicy: 'manual',
    });

    // 3. Switch Skill -> Skilled Agentic Engineer + Home -> advocacy 1 + hosted-explicit-only + full + auto-github-signed
    await document.querySelector('[data-easy-skill="engineer"]').click();
    await document.querySelector('[data-easy-env="home"]').click();
    expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).settings).toMatchObject({
      advocacy: 1,
      corpusMode: 'hosted-explicit-only',
      advisorMode: 'full',
      updatePolicy: 'auto-github-signed',
    });

    // 4. Switch Skill -> Vibe Coder / New to RuvNet + Home -> advocacy 5 + hosted + full + auto-github-signed
    await document.querySelector('[data-easy-skill="vibe"]').click();
    expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).settings).toMatchObject({
      advocacy: 5,
      corpusMode: 'hosted',
      advisorMode: 'full',
      updatePolicy: 'auto-github-signed',
    });
    expect(document.querySelector('[data-easy-skill="vibe"]').getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-easy-skill="engineer"]').getAttribute('aria-pressed')).toBe('false');
    expect(document.querySelector('[data-easy-setting="corpusMode"]').textContent).toBe('corpusMode: hosted');
    expect(document.querySelector('[data-easy-setting="advocacy"]').textContent).toBe('advocacy: 5');

    // 5. Dismiss Star Ask -> hides permanently across reloads, and stays clickable if re-enabled (Undo-safe)
    const dismissBtn = document.getElementById('rnb-star-dismiss-btn');
    await dismissBtn.click();
    expect(starCard.hidden).toBe(true);
    expect(dismissBtn.disabled).toBe(false);
    expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).settings.starPromptDismissed).toBe(true);
    expect(posted.some((p) => p.url === '/api/save-user-settings' && p.body.values?.starPromptDismissed === true)).toBe(true);

    const reloadedDeck = await mountDeckAgainstServer({ baseUrl: srv.baseUrl, token: initial.token });
    expect(reloadedDeck.document.getElementById('card-star-ask').hidden).toBe(true);

    const restored = await srv.postJson(
      '/api/save-user-settings',
      { values: { starPromptDismissed: false } },
      { token: initial.token },
    );
    expect(restored.data.ok).toBe(true);
    reloadedDeck.windowObj.RNBDeck.syncState(await srv.getState());
    expect(reloadedDeck.document.getElementById('card-star-ask').hidden).toBe(false);
    expect(reloadedDeck.document.getElementById('rnb-star-dismiss-btn').disabled).toBe(false);
  }, 45_000);

  it('respects partial & total enterprise policy locks and avoids false highlights on failed POST or custom mix', async () => {
    const { root, projectDir, settingsFile, policyFile } = makeTempFixture('v55-easy-enterprise-');
    fs.mkdirSync(path.dirname(policyFile), { recursive: true });
    fs.writeFileSync(policyFile, JSON.stringify({
      corpusMode: 'local',
      advisorMode: 'read-only',
    }, null, 2));
    saveSettings({ advocacy: 5, corpusMode: 'local', advisorMode: 'read-only', updatePolicy: 'manual' }, { file: settingsFile });

    const srv = await bootIsolatedConsole({ home: root, cwd: projectDir, settingsFile, policyFile });
    const initial = await srv.getState();
    const { document, windowObj, posted } = await mountDeckAgainstServer({ baseUrl: srv.baseUrl, token: initial.token });

    const lockBadge = document.querySelector('[data-easy-enterprise-lock="1"]');
    expect(lockBadge).not.toBeNull();
    expect(lockBadge.textContent).toContain('Locked by');

    // Click Home / Latest Tools & Practical Builder: client must filter out locked keys (corpusMode, advisorMode)
    await document.querySelector('[data-easy-skill="builder"]').click();
    await document.querySelector('[data-easy-env="home"]').click();

    const saveCalls = posted.filter((p) => p.url === '/api/save-user-settings');
    expect(saveCalls.length).toBeGreaterThanOrEqual(2);
    for (const call of saveCalls) {
      expect(call.body.values).not.toHaveProperty('corpusMode');
      expect(call.body.values).not.toHaveProperty('advisorMode');
    }

    // Unlocked keys updated cleanly, locked keys remain enforced, and UI reflects actual hybrid state
    const disk = JSON.parse(fs.readFileSync(settingsFile, 'utf8')).settings;
    expect(disk.advocacy).toBe(3);
    expect(disk.updatePolicy).toBe('auto-github-signed');
    expect(disk.corpusMode).toBe('local');
    expect(disk.advisorMode).toBe('read-only');

    expect(document.querySelector('[data-easy-setting="corpusMode"]').textContent).toBe('🔒 corpusMode: local');
    expect(document.querySelector('[data-easy-setting="advisorMode"]').textContent).toBe('🔒 advisorMode: read-only');
    expect(document.querySelector('[data-easy-setting="updatePolicy"]').textContent).toBe('updatePolicy: auto-github-signed');
    expect(document.querySelector('[data-easy-setting="advocacy"]').textContent).toBe('advocacy: 3');
    expect(document.querySelector('[data-easy-env="home"]').getAttribute('aria-pressed')).toBe('false');
    expect(document.getElementById('chips-easy-button').textContent).toContain('Custom Mix');
    expect(document.getElementById('chips-easy-button').textContent).toContain('Enterprise Policy Locked');

    // Custom advocacy (4) + pre-5.5 local defaults must not mis-highlight vibe/builder or home
    const customSaved = await srv.postJson(
      '/api/save-user-settings',
      { values: { advocacy: 4, updatePolicy: 'auto-github-signed' } },
      { token: initial.token },
    );
    expect(customSaved.data.ok).toBe(true);
    windowObj.RNBDeck.syncState(await srv.getState());
    expect(document.querySelector('[data-easy-skill="vibe"]').getAttribute('aria-pressed')).toBe('false');
    expect(document.querySelector('[data-easy-skill="builder"]').getAttribute('aria-pressed')).toBe('false');
    expect(document.querySelector('[data-easy-skill="engineer"]').getAttribute('aria-pressed')).toBe('false');
    expect(document.getElementById('chips-easy-button').textContent).toContain('Custom (advocacy 4)');
    expect(document.querySelector('[data-easy-setting="advocacy"]').textContent).toBe('advocacy: 4');
    const customExp = windowObj.RNBDeck.explainEffectiveSettings(
      { advocacy: 4, corpusMode: 'local', advisorMode: 'full', updatePolicy: 'auto-github-signed' },
      null,
      { skillId: null },
    );
    expect(customExp.reasons[0]).toContain('Proactive coaching (advocacy 4)');
    expect(customExp.reasons[1]).toContain('100% local on your machine');

    // Failed HTTP POST rollback: un-saved skill preset must stay disabled=false and aria-pressed=false
    const failingDeck = await mountDeckAgainstServer({
      baseUrl: srv.baseUrl,
      token: initial.token,
      interceptFetch: async (url, init) => {
        if (url === '/api/save-user-settings' && init?.method === 'POST') {
          return {
            ok: false,
            status: 500,
            json: async () => ({ ok: false, error: 'simulated failure' }),
          };
        }
        return null;
      },
    });
    const engBtn = failingDeck.document.querySelector('[data-easy-skill="engineer"]');
    await engBtn.click();
    expect(engBtn.disabled).toBe(false);
    expect(engBtn.getAttribute('aria-pressed')).toBe('false');
    expect(failingDeck.document.getElementById('easy-why-panel').textContent).toContain('Could not apply preset');

    // All 3 enterprise-lockable environment keys locked -> ZERO POSTs sent when clicking env mode; skill (advocacy) still works
    const allLockedFx = makeTempFixture('v55-easy-all-locked-');
    fs.mkdirSync(path.dirname(allLockedFx.policyFile), { recursive: true });
    fs.writeFileSync(allLockedFx.policyFile, JSON.stringify({
      corpusMode: 'local',
      advisorMode: 'read-only',
      updatePolicy: 'manual',
    }, null, 2));
    saveSettings({ advocacy: 4, corpusMode: 'local', advisorMode: 'read-only', updatePolicy: 'manual' }, { file: allLockedFx.settingsFile });
    const allLockedSrv = await bootIsolatedConsole({
      home: allLockedFx.root,
      cwd: allLockedFx.projectDir,
      settingsFile: allLockedFx.settingsFile,
      policyFile: allLockedFx.policyFile,
    });
    const lockedDeck = await mountDeckAgainstServer({
      baseUrl: allLockedSrv.baseUrl,
      token: (await allLockedSrv.getState()).token,
    });
    await lockedDeck.document.querySelector('[data-easy-env="home"]').click();
    expect(lockedDeck.posted.filter((p) => p.url === '/api/save-user-settings')).toHaveLength(0);
    expect(lockedDeck.document.getElementById('easy-why-panel').textContent).toContain('nothing was changed');
    expect(lockedDeck.document.querySelector('[data-easy-env="home"]').getAttribute('aria-pressed')).toBe('false');
    expect(lockedDeck.document.querySelector('[data-easy-env="corporate"]').getAttribute('aria-pressed')).toBe('true');

    // Unlocked skill click still saves advocacy without overriding any locked env key
    await lockedDeck.document.querySelector('[data-easy-skill="engineer"]').click();
    expect(JSON.parse(fs.readFileSync(allLockedFx.settingsFile, 'utf8')).settings).toMatchObject({
      advocacy: 1,
      corpusMode: 'local',
      advisorMode: 'read-only',
      updatePolicy: 'manual',
    });

    // computeEasyPreset omits all keys if every key in desired is locked
    const fullLockedPlan = lockedDeck.windowObj.RNBDeck.computeEasyPreset('engineer', 'home', {
      present: true,
      lockedKeys: ['advocacy', 'corpusMode', 'advisorMode', 'updatePolicy'],
      policy: { advocacy: 5, corpusMode: 'local', advisorMode: 'read-only', updatePolicy: 'manual' },
    });
    expect(fullLockedPlan.unlockedValues).toEqual({});
  }, 60_000);
});

describe('session-start-core one-time v5.5 migration notice', () => {
  async function runOnce({ home, stateDir, cwd, host = 'claude', activeVersion = PLUGIN_VERSION, extraFiles = {} }) {
    const proj = cwd || path.join(home, 'proj');
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });
    for (const [rel, val] of Object.entries(extraFiles)) {
      const target = path.join(stateDir, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, typeof val === 'string' ? val : JSON.stringify(val));
    }
    let out = '';
    await runSessionStart({
      cwd: proj,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        RUVNET_BRAIN_HOME: stateDir,
        RUVNET_BRAIN_STATE_DIR: path.join(home, '.config', 'ruvnet-brain'),
        RUVNET_SETTINGS_FILE: path.join(home, '.config', 'ruvnet-brain', 'settings.json'),
        RUVNET_HOOK_HOST: host,
        RUVNET_BRAIN_ACTIVE_VERSION: activeVersion,
        CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT,
        CLAUDE_PROJECT_DIR: proj,
        RUVNET_BRAIN_METER: '0',
      },
      restoreContinuity: async () => ({ status: 'ok', context: '' }),
      runHeartbeat: false,
      stdout: { write(chunk) { out += String(chunk); return true; } },
      stderr: { write() { return true; } },
    });
    return out;
  }

  it('shows one-time v5.5 migration notice with /rvbc & Hosted MCP to existing users without repeating', async () => {
    const { root } = makeTempFixture('v55-mig-claude-');
    const stateDir = path.join(root, '.cache', 'ruvnet-brain');

    const first = await runOnce({
      home: root,
      stateDir,
      host: 'claude',
      extraFiles: {
        '.console-offered': '',
        '.router-profile-nudged': '',
        '.auto-update-pref': 'yes\n',
        'kb/public.big.rvf': 'rvf',
      },
    });
    expect(first).toContain('[RuvNet Brain — new in v');
    expect(first).toContain('/rvbc');
    expect(first).toContain('https://ruvnet-brain.isovision.ai/mcp');
    expect(first).toContain('Easy Button');
    expect(first).toContain('existing local setup stays intact');
    expect(fs.existsSync(path.join(stateDir, '.v55-migration-noticed'))).toBe(true);

    const second = await runOnce({ home: root, stateDir, host: 'claude' });
    expect(second).not.toContain('Easy Button');
    expect(second).not.toContain('https://ruvnet-brain.isovision.ai/mcp');

    // Upgrade via active.json (generation 2 / previous set) even without .console-offered emits once
    const spineFx = makeTempFixture('v55-mig-spine-');
    const spineState = path.join(spineFx.root, '.cache', 'ruvnet-brain');
    const spineFirst = await runOnce({
      home: spineFx.root,
      stateDir: spineState,
      host: 'claude',
      extraFiles: {
        'active.json': { generation: 2, version: PLUGIN_VERSION, previous: { generation: 1, version: PREV_MINOR_VERSION } },
        'kb/public.big.rvf': 'rvf',
      },
    });
    expect(spineFirst).toContain('[RuvNet Brain — FIRST LOAD');
    expect(spineFirst).toContain('[RuvNet Brain — new in v');
    expect(spineFirst).toContain('Easy Button setup and optional Hosted MCP');
    const spineSecond = await runOnce({ home: spineFx.root, stateDir: spineState, host: 'claude' });
    expect(spineSecond).not.toContain('Easy Button setup and optional Hosted MCP');
  });

  it('uses $rvbc under Codex and stays quiet on brand-new active.json, pre-5.5 version, or disabled brain', async () => {
    const codexFx = makeTempFixture('v55-mig-codex-');
    const codexState = path.join(codexFx.root, '.cache', 'ruvnet-brain');
    const codexOut = await runOnce({
      home: codexFx.root,
      stateDir: codexState,
      host: 'codex',
      extraFiles: { '.console-offered': '', '.auto-update-pref': 'no\n', 'kb/public.big.rvf': 'rvf' },
    });
    expect(codexOut).toContain('$rvbc');
    expect(codexOut).not.toContain('/rvbc');
    expect(codexOut).toContain('https://ruvnet-brain.isovision.ai/mcp');

    // Fresh install WITH generation-1 active.json (as created by installer before first SessionStart) -> FIRST LOAD only
    const freshFx = makeTempFixture('v55-mig-fresh-');
    const freshState = path.join(freshFx.root, '.cache', 'ruvnet-brain');
    const fresh1 = await runOnce({
      home: freshFx.root,
      stateDir: freshState,
      host: 'claude',
      extraFiles: {
        'active.json': { generation: 1, version: PLUGIN_VERSION, previous: null },
        'kb/public.big.rvf': 'rvf',
      },
    });
    expect(fresh1).toContain('[RuvNet Brain — FIRST LOAD');
    expect(fresh1).not.toContain('Easy Button setup and optional Hosted MCP');
    const fresh2 = await runOnce({ home: freshFx.root, stateDir: freshState, host: 'claude' });
    expect(fresh2).not.toContain('Easy Button setup and optional Hosted MCP');

    // Pre-5.5 version does not emit migration notice and does not consume .v55-migration-noticed early
    const preFx = makeTempFixture('v55-mig-pre55-');
    const preState = path.join(preFx.root, '.cache', 'ruvnet-brain');
    const preOut = await runOnce({
      home: preFx.root,
      stateDir: preState,
      host: 'claude',
      activeVersion: PREV_MINOR_VERSION,
      extraFiles: { '.console-offered': '', 'kb/public.big.rvf': 'rvf' },
    });
    expect(preOut).not.toContain('Easy Button setup and optional Hosted MCP');
    expect(fs.existsSync(path.join(preState, '.v55-migration-noticed'))).toBe(false);

    // Disabled brain -> silent and does not consume migration stamp
    const offFx = makeTempFixture('v55-mig-off-');
    const offState = path.join(offFx.root, '.cache', 'ruvnet-brain');
    fs.mkdirSync(path.join(offFx.root, '.config', 'ruvnet-brain'), { recursive: true });
    fs.writeFileSync(path.join(offFx.root, '.config', 'ruvnet-brain', 'brain-off'), JSON.stringify({ since: '2026-11-29' }));
    const offOut = await runOnce({
      home: offFx.root,
      stateDir: offState,
      host: 'claude',
      extraFiles: { '.console-offered': '', 'kb/public.big.rvf': 'rvf' },
    });
    expect(offOut).toContain('brain OFF by your setting');
    expect(offOut).not.toContain('https://ruvnet-brain.isovision.ai/mcp');
    expect(fs.existsSync(path.join(offState, '.v55-migration-noticed'))).toBe(false);
  });
});
