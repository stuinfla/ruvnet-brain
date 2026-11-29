import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const REPO = path.resolve(import.meta.dirname, '../..');
const APP_JS = fs.readFileSync(path.join(REPO, 'console/app.js'), 'utf8');
const DECK_JS = fs.readFileSync(path.join(REPO, 'console/command-deck.js'), 'utf8');
const V5_JS = fs.readFileSync(path.join(REPO, 'console/v5-workspace.js'), 'utf8');
const WHATS_NEW = path.join(REPO, 'plugin/scripts/whats-new.mjs');

const temps = [];
function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function createMiniDom() {
  const byId = new Map();
  const listeners = new Map();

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
      this.value = '';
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
    set textContent(val) {
      this._textContent = val == null ? '' : String(val);
      this.children = [];
    }
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
    }
    set innerHTML(val) {
      this._innerHTML = String(val || '');
      this.children = [];
      this._textContent = '';
    }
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
    removeAttribute(k) { delete this.attributes[k]; }
    addEventListener(type, fn) {
      if (!this.events.has(type)) this.events.set(type, []);
      this.events.get(type).push(fn);
    }
    dispatchEvent(ev) {
      const event = typeof ev === 'string' ? { type: ev, currentTarget: this, target: this } : { currentTarget: this, target: this, ...ev };
      for (const fn of this.events.get(event.type) || []) fn(event);
    }
    click() { this.dispatchEvent({ type: 'click', currentTarget: this, target: this }); }
    focus() {}
    scrollIntoView() {}
    closest() { return null; }
    _attach(node) {
      if (node && typeof node === 'object') {
        node.parentNode = this;
        node.parentElement = this;
      }
      return node;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n == null || n === false) continue;
        this.children.push(typeof n === 'string' ? { nodeType: 3, textContent: n } : this._attach(n));
      }
    }
    appendChild(node) {
      this.append(node);
      return node;
    }
    removeChild(node) {
      if (node && typeof node.remove === 'function') node.remove();
      return node;
    }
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
      const items = nodes.filter((n) => n != null && n !== false).map((n) => (typeof n === 'string' ? { nodeType: 3, textContent: n } : this.parentNode._attach(n)));
      this.parentNode.children.splice(idx, 0, ...items);
    }
    replaceChildren(...nodes) {
      this.children = [];
      this._textContent = '';
      this.append(...nodes);
    }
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
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
    }
    _walk(pred, out = []) {
      for (const c of this.children) {
        if (!c || c.nodeType === 3) continue;
        if (pred(c)) out.push(c);
        c._walk(pred, out);
      }
      return out;
    }
    querySelectorAll(sel) {
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        return this._walk((n) => n.classList.contains(cls));
      }
      if (sel.startsWith('#')) {
        const id = sel.slice(1);
        return this._walk((n) => n.id === id);
      }
      if (sel.startsWith('[') && sel.endsWith(']')) {
        const attr = sel.slice(1, -1);
        return this._walk((n) => Object.hasOwn(n.attributes, attr));
      }
      return [];
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const body = new MiniElement('body');
  const root = new MiniElement('html');
  root.append(body);

  const document = {
    readyState: 'complete',
    hidden: false,
    body,
    createElement: (tag) => new MiniElement(tag),
    createElementNS: (_ns, tag) => new MiniElement(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    getElementById: (id) => byId.get(id) || root.querySelector(`#${id}`),
    querySelector: (sel) => {
      if (sel.includes(' ')) {
        const parts = sel.trim().split(/\s+/);
        if (parts.length === 2 && parts[0].startsWith('#')) {
          const parent = byId.get(parts[0].slice(1));
          return parent ? parent.querySelector(parts[1]) : null;
        }
      }
      if (sel.startsWith('#')) return byId.get(sel.slice(1)) || null;
      return root.querySelector(sel);
    },
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
  };

  const ensureId = (id, tag = 'div') => {
    const existing = byId.get(id);
    if (existing) return existing;
    const node = new MiniElement(tag);
    node.id = id;
    body.append(node);
    return node;
  };

  return { MiniElement, document, body, root, ensureId, byId };
}

function loadAppHelpers(extraCtx = {}) {
  const dom = createMiniDom();
  const context = {
    Map, Set, Array, Object, String, Number, Boolean, Math, Date, JSON, URLSearchParams, Error,
    setTimeout, clearTimeout, setInterval, clearInterval,
    location: { search: '', reload: () => {} },
    window: { __CONSOLE_TOKEN__: extraCtx.token ?? 'test-token', RNBReceipts: null },
    document: dom.document,
    fetch: extraCtx.fetch || (async () => ({ ok: true, status: 200, json: async () => ({}) })),
    ...extraCtx,
  };
  context.window.document = dom.document;
  context.globalThis = context;
  vm.createContext(context);

  // Extract the setup + helper + renderHost + applyAllVerified + buildRecCard + loadState slices cleanly.
  const extract = (pattern, label) => {
    const m = APP_JS.match(pattern);
    if (!m) throw new Error(`Failed to extract ${label} from console/app.js`);
    return m[0];
  };

  // Provide lightweight stubs for UI chrome not under test, then load real functions from console/app.js.
  const stubPrefix = `
    let BRAIN_INSTALLED_VERSION = null;
    let LAST_TRUST = null;
    function renderUpdateGong() {}
    function updateFoundStrip() {}
    function announce() {}
    function recheckMachine() {}
    function fmtDate(x) { return String(x || ""); }
    function fmtUsd(v) { return "$" + Number(v || 0).toFixed(2); }
    const BADGE_OK = "<span>ok</span>";
    const ICON_MACHINE = "<span>m</span>";
    function frag(html) { const d = document.createElement("span"); d.textContent = "ok"; return d; }
    function chip(text, tone, title) { return el("span", { class: "chip tone-" + (tone || "grey"), title: title || null }, text); }
  `;
  const code = [
    extract(/const TOKEN =[\s\S]*?const found = \{\};/, 'setup'),
    extract(/const \$ =[\s\S]*?function el\([\s\S]*?\n\}/, 'el'),
    stubPrefix,
    extract(/async function postJSON\([\s\S]*?\n\}/, 'postJSON'),
    'const TOKEN_MSG = "The security token didn’t match — this page belongs to an older console launch. Restart the console and reload.";',
    extract(/function osName\(platform\)[\s\S]*?\n\}\nfunction renderHost\([\s\S]*?\n\}/, 'renderHost'),
    extract(/function fmtElapsed\([\s\S]*?\n\}/, 'fmtElapsed'),
    extract(/function isApplyResultOk\([\s\S]*?\n\}[\s\S]*?function manualInstructionText\([\s\S]*?\n\}/, 'applyHelpers'),
    'const SEV_TONE = { INFO: "grey", SUGGESTED: "cyan", IMPORTANT: "amber" };',
    extract(/async function applyAllVerified\([\s\S]*?\n\}/, 'applyAllVerified'),
    extract(/const REC_SCOPE_LABEL =[\s\S]*?function recScopePill\([\s\S]*?\n\}/, 'recScopePill'),
    extract(/function buildRecCard\([\s\S]*?\n\}/, 'buildRecCard'),
    extract(/async function loadState\([\s\S]*?\n\}/, 'loadState'),
  ].join('\n\n');

  vm.runInContext(code, context);
  return { context, dom };
}

describe('v9.9.1 console UI & security fixes', () => {
  describe('1. console/app.js renderHost crash & ruvector string fix', () => {
    it('does not reference undeclared data and sets RuVector Only for both ruvector and ruvector-only', () => {
      const { context, dom } = loadAppHelpers();
      const hostChip = dom.ensureId('host-chip', 'span');
      const verChip = dom.ensureId('brain-ver', 'span');
      const proChip = dom.ensureId('brain-proactivity', 'span');
      const scopeChip = dom.ensureId('brain-scope', 'span');
      dom.ensureId('host-meta', 'div');
      dom.ensureId('foot-generated', 'p');

      // Calling without state (2-arg form) must not throw ReferenceError: data is not defined
      expect(() => context.renderHost({ user: 'stuart', platform: 'darwin', brainVersion: '9.9.1', advocacy: 5, brainProfile: 'ruvector' }, '2026-11-29T00:00:00Z')).not.toThrow();
      expect(hostChip.textContent).toBe('stuart@macOS');
      expect(verChip.textContent).toBe('v9.9.1');
      expect(proChip.textContent).toBe('Proactivity: High');
      expect(scopeChip.textContent).toBe('RuVector Only');
      expect(scopeChip.hidden).toBe(false);

      // State carrying sections.brainPower.profile.values.brainProfile = 'ruvector'
      context.renderHost(
        { user: 'stuart', platform: 'darwin' },
        '2026-11-29T00:00:00Z',
        {
          sections: {
            userSettings: { values: { advocacy: 3 } },
            brainPower: { profile: { values: { brainProfile: 'ruvector' } } },
          },
        },
      );
      expect(proChip.textContent).toBe('Proactivity: Low');
      expect(scopeChip.textContent).toBe('RuVector Only');

      // Legacy 'ruvector-only' and 'complete'
      context.renderHost({ user: 'stuart', platform: 'darwin' }, null, { brainProfile: { values: { brainProfile: 'ruvector-only' } } });
      expect(scopeChip.textContent).toBe('RuVector Only');

      context.renderHost({ user: 'stuart', platform: 'darwin' }, null, { brainProfile: { values: { brainProfile: 'complete' } } });
      expect(scopeChip.textContent).toBe('All RuvNet');
    });

    it('loadState passes full state into renderHost', async () => {
      const statePayload = {
        preStateHash: 'abc',
        generatedAt: '2026-11-29T00:00:00Z',
        host: { user: 'stuart', platform: 'darwin', brainVersion: '9.9.1' },
        sections: {
          userSettings: { values: { advocacy: 5 } },
          brainPower: { profile: { values: { brainProfile: 'ruvector' } } },
          recommendations: [],
        },
      };
      const { context, dom } = loadAppHelpers({
        getJSON: async () => statePayload,
        renderSuiteUpdate() {},
        pollSuiteUpdate() {},
        renderBrainPower() {},
        renderInventory() {},
        renderWiring() {},
        renderMemory() {},
        renderSavings() {},
        renderSettings() {},
        renderGates() {},
        addRecommendations() {},
        recsSettled() {},
        dismissStandby() {},
        renderFreshness() {},
        startFreshnessPolling() {},
        loadMemoryFleet() {},
      });
      dom.ensureId('global-error', 'div');
      const scopeChip = dom.ensureId('brain-scope', 'span');
      const proChip = dom.ensureId('brain-proactivity', 'span');

      await context.loadState();
      expect(scopeChip.textContent).toBe('RuVector Only');
      expect(proChip.textContent).toBe('Proactivity: High');
    });
  });

  describe('2. console/app.js honest fix receipts, 2-failure disable, and High (5) copy', () => {
    it('never prints "Applied — and reversible." when res.ok is false, r.ok is false, or r.verdict is failed', async () => {
      const responses = [
        { ok: false, status: 500, json: async () => ({ error: 'Daemon refused write' }) },
        { ok: true, status: 200, json: async () => ({ results: [{ id: 'rec-b', ok: false, log: 'Exit 1: permission denied' }] }) },
        { ok: true, status: 200, json: async () => ({ results: [{ id: 'rec-c', ok: true, verdict: 'failed', error: 'Verification probe failed' }] }) },
      ];
      let idx = 0;
      const { context, dom } = loadAppHelpers({
        fetch: async () => responses[idx++],
      });
      dom.ensureId('live-region', 'div');

      for (const [id, expectedReason] of [
        ['rec-a', 'Daemon refused write'],
        ['rec-b', 'Exit 1: permission denied'],
        ['rec-c', 'Verification probe failed'],
      ]) {
        const card = context.buildRecCard({
          id,
          title: `Fix ${id}`,
          touchesMachine: false,
          evidence: ['observed'],
          cost: { time: '1s', risk: 'low' },
          change: { human: 'fix item', cmd: 'ruflo fix' },
          undo: { human: 'revert' },
        });
        dom.body.append(card);
        const applyBtn = card.querySelector('.btn-apply');
        applyBtn.click();
        await new Promise((r) => setTimeout(r, 10));
        const text = card.textContent;
        expect(text).not.toContain('Applied — and reversible.');
        expect(text).toContain(expectedReason);
      }
    });

    it('disables/hides Apply and shows manual instructions after 2 consecutive failures for a recommendation', async () => {
      let fetchCalls = 0;
      const { context } = loadAppHelpers({
        fetch: async () => {
          fetchCalls++;
          return {
            ok: true,
            status: 200,
            json: async () => ({ results: [{ id: 'rec-fail-cap', ok: false, error: 'Write failed on disk' }] }),
          };
        },
      });
      const card = context.buildRecCard({
        id: 'rec-fail-cap',
        title: 'Repair memory index',
        touchesMachine: false,
        evidence: ['observed'],
        cost: { time: '2s', risk: 'low' },
        change: { human: 'repair index', cmd: 'ruflo memory reindex' },
        undo: { human: 'restore backup' },
      });

      // 1st failure: button still present and enabled for 1 retry
      const btn1 = card.querySelector('.btn-apply');
      expect(btn1.disabled).toBe(false);
      btn1.click();
      await new Promise((r) => setTimeout(r, 10));
      expect(fetchCalls).toBe(1);
      const btnAfter1 = card.querySelector('.btn-apply');
      expect(btnAfter1.disabled).toBe(false);

      // 2nd failure: Apply button is disabled/hidden and manual instructions are shown
      btnAfter1.click();
      await new Promise((r) => setTimeout(r, 10));
      expect(fetchCalls).toBe(2);
      const btnAfter2 = card.querySelector('.btn-apply');
      expect(btnAfter2.disabled).toBe(true);
      expect(btnAfter2.hidden).toBe(true);
      expect(btnAfter2.getAttribute('aria-disabled')).toBe('true');
      expect(card.textContent).toContain('Automatic apply disabled after 2 consecutive failures');
      expect(card.textContent).toContain('ruflo memory reindex');

      // 3rd attempt via click handler does not fire another POST
      btnAfter2.click();
      await new Promise((r) => setTimeout(r, 10));
      expect(fetchCalls).toBe(2);
    });

    it('applyAllVerified never renders "Applied — and reversible." when HTTP or result verdict fails', async () => {
      const { context, dom } = loadAppHelpers({
        fetch: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ results: [{ id: 'rec-batch-1', ok: true, verdict: 'failed', error: 'Batch check failed' }] }),
        }),
      });
      const slot = dom.ensureId('recs-batch', 'div');
      const card = context.buildRecCard({
        id: 'rec-batch-1',
        title: 'Batch fix',
        touchesMachine: false,
        evidence: ['observed'],
        cost: { time: '1s', risk: 'low' },
        change: { human: 'apply batch fix' },
        undo: { human: 'revert' },
      });
      dom.body.append(card);
      await context.applyAllVerified([{ id: 'rec-batch-1', title: 'Batch fix' }]);
      expect(card.textContent).not.toContain('Applied — and reversible.');
      expect(card.textContent).toContain('Batch check failed');
      expect(slot.textContent).toContain('0 of 1 applied, 1 skipped or failed');
    });

    it('aligns inline advocacy recommendation copy with High (5) instead of 3 · Balanced', () => {
      expect(APP_JS).toContain('High (5) is recommended');
      expect(APP_JS).not.toContain('3 · Balanced is recommended');
    });
  });

  describe('3. console/command-deck.js deep-links, sanitization, dynamic stats, and /rnbc copy', () => {
    function loadDeck(hash = '', fetchHandlers = {}) {
      const dom = createMiniDom();
      const main = dom.ensureId('main', 'main');
      dom.ensureId('card-brain', 'section');
      dom.ensureId('group-suggested', 'section');
      dom.ensureId('card-galaxy-3d', 'section');
      const galaxyIframe = dom.ensureId('rnb-galaxy-iframe', 'iframe');
      galaxyIframe.setAttribute('data-src', '/universe.html');
      dom.ensureId('brain-scope', 'span');
      dom.ensureId('brain-ver', 'span');
      dom.ensureId('chips-inventory', 'span');
      dom.ensureId('card-inventory', 'section');

      const hashListeners = [];
      const windowObj = {
        __CONSOLE_TOKEN__: 'deck-tok-123',
        location: { hash },
        addEventListener: (type, fn) => { if (type === 'hashchange') hashListeners.push(fn); },
        requestIdleCallback: undefined,
      };
      const postCalls = [];
      const context = {
        Map, Set, Array, Object, String, Number, Boolean, Math, Date, JSON, URLSearchParams, Error, Promise,
        encodeURIComponent,
        setTimeout: () => 0,
        clearTimeout,
        setInterval: () => 0,
        clearInterval,
        localStorage: { getItem: () => null, setItem: () => {} },
        navigator: { hardwareConcurrency: 8 },
        window: windowObj,
        document: dom.document,
        fetch: async (url, init) => {
          if (init?.method === 'POST') postCalls.push({ url, init });
          if (fetchHandlers[url]) return fetchHandlers[url](url, init);
          return { ok: true, status: 200, json: async () => ({}) };
        },
      };
      windowObj.document = dom.document;
      context.globalThis = context;
      vm.createContext(context);
      vm.runInContext(DECK_JS, context);
      return { context, dom, windowObj, hashListeners, postCalls, main, galaxyIframe };
    }

    it('parses #atlas?concept=<slug>, switches to galaxy3d tab, and rejects XSS payloads', async () => {
      const { context, dom, windowObj, hashListeners, galaxyIframe } = loadDeck('#atlas?concept=teamwork');
      const galaxyBtn = dom.document.querySelectorAll('.deck-tab').find((b) => b.dataset.tab === 'galaxy3d');
      expect(galaxyBtn.getAttribute('aria-selected')).toBe('true');
      expect(galaxyIframe.getAttribute('src')).toBe('/universe.html?concept=teamwork');
      expect(dom.document.getElementById('deck-tab-sub').textContent).toContain('teamwork');

      // Sanitization: XSS payloads must be dropped cleanly (concept === null) and never injected
      const xss = '<img src=x onerror=alert(1)>';
      expect(context.window.RNBDeck.parseAtlasHash(`#atlas?concept=${xss}`)).toEqual({ tab: 'galaxy3d', concept: null });
      expect(context.window.RNBDeck.parseAtlasHash('#atlas?concept=javascript:alert(1)')).toEqual({ tab: 'galaxy3d', concept: null });
      expect(context.window.RNBDeck.parseAtlasHash(`#atlas?concept=${'a'.repeat(41)}`)).toEqual({ tab: 'galaxy3d', concept: null });

      windowObj.location.hash = `#atlas?concept=${xss}`;
      hashListeners.forEach((fn) => fn());
      expect(galaxyIframe.getAttribute('src')).toBe('/universe.html');
      expect(dom.document.getElementById('deck-tab-sub').textContent).not.toContain('<img');
      expect(dom.document.getElementById('card-galaxy-3d').dataset.activeConcept).toBe('');
    });

    it('removes stale v5.2 copy and populates version & store counts dynamically from live state', async () => {
      expect(DECK_JS).not.toContain('NEW IN v5.2 · FIRST 60 SECONDS');
      expect(DECK_JS).not.toContain('v5.2.0 · 214 libraries · 74 learning stores');
      // Ensure user-facing copy uses canonical /rnbc (any /rvbc mention explicitly marks it as alias)
      expect(DECK_JS).toContain('/rnbc');
      const nonAliasRvbc = DECK_JS.split('\n').filter((line) => line.includes('/rvbc') && !line.includes('alias'));
      expect(nonAliasRvbc).toEqual([]);

      const statePayload = {
        host: { brainVersion: '9.9.1' },
        sections: {
          userSettings: { values: { advocacy: 5 } },
          brainPower: { profile: { values: { brainProfile: 'ruvector' } } },
          inventory: { count: 198 },
          memory: { fleet: [{ learns: true }, { learns: true }, { learns: false }, { learns: true }] },
        },
      };
      const polPayload = {
        problems: [],
        verified: [
          { area: 'Version Sync', text: 'Code v9.9.1 matches Brain v9.9.1 (198/198 RVF stores live)' },
          { area: 'AgentDB Memory', text: '3 active stores learning' },
        ],
      };
      const { dom } = loadDeck('', {
        '/api/state': async () => ({ ok: true, status: 200, json: async () => statePayload }),
        '/api/advocacy': async () => ({ ok: true, status: 200, json: async () => ({ values: { advocacy: 5 } }) }),
        '/api/proof-of-life': async () => ({ ok: true, status: 200, json: async () => polPayload }),
      });

      await new Promise((r) => setTimeout(r, 25));
      expect(dom.document.getElementById('deck-ver-eyebrow').textContent).toBe('COMMAND DECK · v9.9.1');
      expect(dom.document.getElementById('brain-scope').textContent).toBe('RuVector Only');
      const stamp = dom.document.getElementById('pol-radar').textContent;
      expect(stamp).toContain('v9.9.1');
      expect(stamp).toContain('198 libraries');
      expect(stamp).toContain('3 learning stores');
    });
  });

  describe('4. console/v5-workspace.js confirmation & X-Console-Token headers across all console POSTs', () => {
    function runWorkspace({ confirmResult }) {
      const dom = createMiniDom();
      dom.ensureId('v5-intent-btn', 'button');
      dom.ensureId('v5-checkpoint-btn', 'button');
      const docsBtn = dom.ensureId('v5-docs-btn', 'button');
      dom.ensureId('v5-clean-btn', 'button');
      const statusEl = dom.ensureId('v5-action-status', 'p');

      const confirmMessages = [];
      const fetchCalls = [];
      const context = {
        Map, Set, Array, Object, String, Number, Boolean, Math, Date, JSON, Error, Promise,
        encodeURIComponent,
        setTimeout, clearTimeout,
        window: {
          __CONSOLE_TOKEN__: 'ws-secret-tok',
          confirm: (msg) => { confirmMessages.push(msg); return confirmResult; },
        },
        document: dom.document,
        fetch: async (url, init) => {
          fetchCalls.push({ url, init });
          if (url === '/api/hygiene/docs') {
            const parsed = JSON.parse(init.body);
            if (parsed.apply === false) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  ok: true,
                  cwd: '/repo/demo',
                  projectVersion: '9.9.1',
                  wouldStampCount: 2,
                  wouldStamp: ['README.md', 'docs/GUIDE.md'],
                }),
              };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true, stampedNow: 2, projectVersion: '9.9.1' }) };
          }
          return { ok: true, status: 200, json: async () => ({ ok: false }) };
        },
      };
      context.globalThis = context;
      vm.createContext(context);
      vm.runInContext(V5_JS, context);
      return { docsBtn, statusEl, confirmMessages, fetchCalls };
    }

    it('requires explicit window.confirm showing exact scope before #v5-docs-btn mutates markdown files', async () => {
      // Cancelled path
      const cancelled = runWorkspace({ confirmResult: false });
      await cancelled.docsBtn.events.get('click')[0]();
      expect(cancelled.confirmMessages).toHaveLength(1);
      expect(cancelled.confirmMessages[0]).toContain('2 Markdown file(s)');
      expect(cancelled.confirmMessages[0]).toContain('/repo/demo');
      expect(cancelled.confirmMessages[0]).toContain('README.md');
      expect(cancelled.confirmMessages[0]).toContain('docs/GUIDE.md');
      const docsPostsCancelled = cancelled.fetchCalls
        .filter((c) => c.url === '/api/hygiene/docs')
        .map((c) => JSON.parse(c.init.body));
      expect(docsPostsCancelled).toEqual([{ token: 'ws-secret-tok', apply: false }]);
      expect(cancelled.statusEl.textContent).toBe('Markdown doc sync cancelled.');

      // Confirmed path
      const confirmed = runWorkspace({ confirmResult: true });
      await confirmed.docsBtn.events.get('click')[0]();
      expect(confirmed.confirmMessages).toHaveLength(1);
      const docsPostCalls = confirmed.fetchCalls.filter((c) => c.url === '/api/hygiene/docs');
      expect(docsPostCalls).toHaveLength(2);
      expect(JSON.parse(docsPostCalls[1].init.body)).toEqual({
        token: 'ws-secret-tok',
        apply: true,
        files: ['README.md', 'docs/GUIDE.md'],
      });
      expect(docsPostCalls[1].init.headers['X-Console-Token']).toBe('ws-secret-tok');
      expect(confirmed.statusEl.textContent).toContain('Stamped 2 Markdown file(s)');
    });

    it('sends X-Console-Token header alongside JSON token on mutating POSTs in app.js and command-deck.js', async () => {
      // 1. app.js postJSON
      const appCalls = [];
      const { context: appCtx } = loadAppHelpers({
        token: 'app-tok-99',
        fetch: async (url, init) => {
          appCalls.push({ url, init });
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        },
      });
      await appCtx.postJSON('/api/apply', { ids: ['rec-1'] });
      expect(appCalls[0].init.headers['X-Console-Token']).toBe('app-tok-99');
      expect(JSON.parse(appCalls[0].init.body).token).toBe('app-tok-99');

      // 2. command-deck.js /api/save-advocacy + /api/tts + /api/heal-problem
      const deckDom = createMiniDom();
      deckDom.ensureId('main', 'main');
      deckDom.ensureId('brain-scope', 'span');
      deckDom.ensureId('brain-proactivity', 'span');
      const deckPosts = [];
      const deckCtx = {
        Map, Set, Array, Object, String, Number, Boolean, Math, Date, JSON, URLSearchParams, Error, Promise,
        encodeURIComponent,
        setTimeout: () => 0,
        clearTimeout,
        setInterval: () => 0,
        clearInterval,
        localStorage: { getItem: () => null, setItem: () => {} },
        navigator: { hardwareConcurrency: 8 },
        requestAnimationFrame: (fn) => { fn(); return 0; },
        URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
        Audio: class MockAudio {
          play() { return Promise.resolve(); }
          pause() {}
        },
        window: {
          __CONSOLE_TOKEN__: 'deck-tok-77',
          location: { hash: '' },
          addEventListener: () => {},
        },
        document: deckDom.document,
        fetch: async (url, init) => {
          if (init?.method === 'POST') {
            deckPosts.push({ url, init });
            return { ok: true, status: 200, json: async () => ({ ok: true }), blob: async () => ({}) };
          }
          if (url === '/api/proof-of-life') {
            return {
              ok: true,
              status: 200,
              json: async () => ({ problems: [{ id: 'version-sync', fixable: true, area: 'Version', title: 't', detail: 'd' }], verified: [] }),
            };
          }
          return { ok: true, status: 200, json: async () => ({ values: { advocacy: 5 } }) };
        },
      };
      deckCtx.globalThis = deckCtx;
      vm.createContext(deckCtx);
      vm.runInContext(DECK_JS, deckCtx);
      await new Promise((r) => setTimeout(r, 25));

      const lowBtn = deckDom.document.querySelectorAll('[data-proactivity-tier]').find((b) => b.dataset.proactivityTier === 'low');
      await lowBtn.click();
      await deckCtx.window.RNBDeck.speak('hello', 'k');
      const healBtn = deckDom.document.querySelector('#pol-radar .btn-apply');
      await healBtn.click();

      expect(deckPosts.map((p) => p.url)).toEqual(['/api/save-advocacy', '/api/tts', '/api/heal-problem']);
      for (const p of deckPosts) {
        expect(p.init.headers['X-Console-Token']).toBe('deck-tok-77');
        expect(JSON.parse(p.init.body).token).toBe('deck-tok-77');
      }
    });
  });

  describe('5. plugin/scripts/whats-new.mjs versioned release-notes resolution', () => {
    it('prefers newer RELEASE-NOTES-<version>.md over stale RELEASE-NOTES-4.0.md when present', () => {
      const root = makeTempDir('whats-new-v541-');
      fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
      fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
      fs.mkdirSync(path.join(root, '.codex-plugin'), { recursive: true });
      fs.copyFileSync(WHATS_NEW, path.join(root, 'scripts', 'whats-new.mjs'));
      fs.writeFileSync(path.join(root, '.codex-plugin', 'plugin.json'), JSON.stringify({ version: '9.9.1' }));
      fs.writeFileSync(path.join(root, 'docs', 'RELEASE-NOTES-4.0.md'), '# RuvNet-Brain 4.0 line\nstale 4.0 text\n');
      fs.writeFileSync(path.join(root, 'docs', 'RELEASE-NOTES-9.9.1.md'), '# RuvNet-Brain 9.9.1\nHardened console & security.\n');

      const run = spawnSync(process.execPath, [path.join(root, 'scripts', 'whats-new.mjs')], { encoding: 'utf8' });
      expect(run.status).toBe(0);
      expect(run.stdout).toContain('RuvNet Brain 9.9.1');
      expect(run.stdout).toContain('Hardened console & security.');
      expect(run.stdout).not.toContain('stale 4.0 text');
    });

    it('matches minor-line notes (RELEASE-NOTES-5.4.md) and rejects path traversal in manifest.releaseNotes', () => {
      const root = makeTempDir('whats-new-minor-');
      fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
      fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
      fs.mkdirSync(path.join(root, '.claude-plugin'), { recursive: true });
      fs.copyFileSync(WHATS_NEW, path.join(root, 'scripts', 'whats-new.mjs'));
      fs.writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({
        version: '9.9.1',
        releaseNotes: '../../etc/passwd',
      }));
      fs.writeFileSync(path.join(root, 'docs', 'RELEASE-NOTES-4.0.md'), '# RuvNet-Brain 4.0 line\n');
      fs.writeFileSync(path.join(root, 'docs', 'RELEASE-NOTES-5.4.md'), '# RuvNet-Brain 5.4\n5.4 line notes.\n');

      const run = spawnSync(process.execPath, [path.join(root, 'scripts', 'whats-new.mjs')], { encoding: 'utf8' });
      expect(run.status).toBe(0);
      expect(run.stdout).toContain('5.4 line notes.');
      expect(run.stdout).not.toContain('4.0 line');
    });
  });
});
