import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { classify } from '../../config/model-router/policy.default.mjs';
import { extractFeatures } from '../../scripts/model-router-engine.mjs';
import { getVersion } from '../../scripts/version.mjs';
import { IMPORT, makeRunner, REPO, scratch } from './helpers/console-child.mjs';

const DECK_JS = fs.readFileSync(path.join(REPO, 'console/command-deck.js'), 'utf8');

let tmp;
let runJSON;
beforeEach(() => {
  tmp = scratch('mh-windows-');
  ({ runJSON } = makeRunner(tmp));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function createMiniDom() {
  const byId = new Map();
  class MiniElement {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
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
      this.classList = {
        _set: new Set(),
        add: (...c) => { c.forEach((x) => this.classList._set.add(x)); this._className = [...this.classList._set].join(' '); },
        remove: (...c) => { c.forEach((x) => this.classList._set.delete(x)); this._className = [...this.classList._set].join(' '); },
        toggle: (c, f) => {
          const on = f === undefined ? !this.classList._set.has(c) : Boolean(f);
          if (on) this.classList._set.add(c); else this.classList._set.delete(c);
          this._className = [...this.classList._set].join(' ');
          return on;
        },
        contains: (c) => this.classList._set.has(c),
      };
    }
    set className(v) { this._className = String(v || ''); this.classList._set = new Set(this._className.split(/\s+/).filter(Boolean)); }
    get className() { return this._className; }
    set id(v) { if (this._id && byId.get(this._id) === this) byId.delete(this._id); this._id = String(v || ''); if (this._id) byId.set(this._id, this); }
    get id() { return this._id; }
    set hidden(v) { this._hidden = Boolean(v); }
    get hidden() { return this._hidden; }
    set disabled(v) { this._disabled = Boolean(v); }
    get disabled() { return this._disabled; }
    set textContent(v) { this._textContent = v == null ? '' : String(v); this.children = []; }
    get textContent() { return this.children.length === 0 ? this._textContent : this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === 'id') this.id = v;
      else if (k === 'class') this.className = v;
      else if (k === 'hidden') this._hidden = true;
      else if (k === 'disabled') this._disabled = true;
      else if (k.startsWith('data-')) {
        const prop = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[prop] = String(v);
      }
    }
    getAttribute(k) { return k === 'id' ? (this._id || null) : k === 'class' ? (this._className || null) : (Object.hasOwn(this.attributes, k) ? this.attributes[k] : null); }
    removeAttribute(k) { delete this.attributes[k]; }
    addEventListener(type, fn) { if (!this.events.has(type)) this.events.set(type, []); this.events.get(type).push(fn); }
    dispatchEvent(ev) { const e = typeof ev === 'string' ? { type: ev, currentTarget: this, target: this } : { currentTarget: this, target: this, ...ev }; (this.events.get(e.type) || []).forEach((fn) => fn(e)); }
    focus() {}
    scrollIntoView() {}
    closest() { return null; }
    _attach(n) { if (n && typeof n === 'object') { n.parentNode = this; n.parentElement = this; } return n; }
    append(...nodes) { for (const n of nodes) if (n != null && n !== false) this.children.push(typeof n === 'string' ? { nodeType: 3, textContent: n } : this._attach(n)); }
    prepend(...nodes) {
      const items = nodes.filter((n) => n != null && n !== false).map((n) => (typeof n === 'string' ? { nodeType: 3, textContent: n } : this._attach(n)));
      this.children.unshift(...items);
    }
    appendChild(n) { this.append(n); return n; }
    removeChild(n) { if (n && typeof n.remove === 'function') n.remove(); return n; }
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
    before(...nodes) {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx === -1) return;
      const items = nodes.filter((n) => n != null && n !== false).map((n) => (typeof n === 'string' ? { nodeType: 3, textContent: n } : this.parentNode._attach(n)));
      this.parentNode.children.splice(idx, 0, ...items);
    }
    replaceChildren(...nodes) { this.children = []; this._textContent = ''; this.append(...nodes); }
    _walk(pred, out = []) { for (const c of this.children) { if (!c || c.nodeType === 3) continue; if (pred(c)) out.push(c); c._walk(pred, out); } return out; }
    querySelectorAll(sel) {
      if (sel.startsWith('.')) return this._walk((n) => n.classList.contains(sel.slice(1)));
      if (sel.startsWith('#')) return this._walk((n) => n.id === sel.slice(1));
      if (sel.startsWith('[') && sel.endsWith(']')) return this._walk((n) => Object.hasOwn(n.attributes, sel.slice(1, -1)));
      return [];
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const body = new MiniElement('body');
  const root = new MiniElement('html');
  root.append(body);
  const ensureId = (id, tag = 'div', parent = body) => {
    const existing = byId.get(id);
    if (existing) return existing;
    const node = new MiniElement(tag);
    node.id = id;
    parent.append(node);
    return node;
  };
  return {
    ensureId,
    document: {
      readyState: 'complete',
      hidden: false,
      body,
      createElement: (t) => new MiniElement(t),
      createElementNS: (_ns, t) => new MiniElement(t),
      createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
      getElementById: (id) => byId.get(id) || root.querySelector(`#${id}`),
      querySelector: (sel) => (sel.startsWith('#') ? (byId.get(sel.slice(1)) || null) : root.querySelector(sel)),
      querySelectorAll: (sel) => root.querySelectorAll(sel),
      addEventListener: () => {},
    },
  };
}

function renderDeckWithWindows(windowsPayload) {
  const dom = createMiniDom();
  dom.ensureId('main', 'main');
  dom.ensureId('card-brain', 'section');
  dom.ensureId('group-suggested', 'section');
  dom.ensureId('card-galaxy-3d', 'section');
  const iframe = dom.ensureId('rnb-galaxy-iframe', 'iframe');
  iframe.setAttribute('data-src', '/universe.html');
  dom.ensureId('brain-scope', 'span');
  dom.ensureId('brain-ver', 'span');
  dom.ensureId('chips-inventory', 'span');
  dom.ensureId('card-inventory', 'section');
  dom.ensureId('ov-mh', 'div');
  dom.ensureId('ov-mh-switch', 'button');
  dom.ensureId('ov-mh-state', 'span');
  dom.ensureId('ov-mh-note', 'p');
  const ovLive = dom.ensureId('ov-mh-live', 'div');
  dom.ensureId('ov-mh-notes', 'div');
  const cardSavings = dom.ensureId('card-savings', 'section');
  dom.ensureId('body-savings', 'div', cardSavings);

  const statePayload = {
    host: { brainVersion: getVersion() },
    sections: {
      savings: { routing: 'auto', routingInstalled: true, totals: null, utilization: null },
      userSettings: { values: { advocacy: 3 } },
      brainPower: { profile: { values: { brainProfile: 'complete' } } },
      inventory: { count: 214 },
      memory: { fleet: [] },
    },
  };
  const context = {
    Map, Set, Array, Object, String, Number, Boolean, Math, Date, JSON, URLSearchParams, Error, Promise,
    encodeURIComponent,
    setTimeout: () => 0,
    clearTimeout,
    setInterval: () => 0,
    clearInterval,
    localStorage: { getItem: () => null, setItem: () => {} },
    navigator: { hardwareConcurrency: 8 },
    window: { __CONSOLE_TOKEN__: 'tok', location: { hash: '' }, addEventListener: () => {} },
    document: dom.document,
    fetch: async (url) => {
      if (url === '/api/routing-windows') return { ok: true, status: 200, json: async () => windowsPayload };
      if (url === '/api/state') return { ok: true, status: 200, json: async () => statePayload };
      return { ok: true, status: 200, json: async () => ({}) };
    },
  };
  context.window.document = dom.document;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(DECK_JS, context);
  return { dom, ovLive, cardSavings };
}

describe('Stage 2 — MetaHarness Fast tier classification & API-equivalent savings', () => {
  it('classifyRoutingTier classifies fast taskClass, low-effort neon/grok, fast models, and xhigh/exceptional frontier', () => {
    const out = runJSON(`${IMPORT}
      const c = m.classifyRoutingTier;
      process.stdout.write(JSON.stringify({
        tcFast: c('claude-sonnet-5-5', 'fast', 'low'),
        tcMech: c('gpt-6.2-sol', 'mechanical', ''),
        tcEasy: c('unknown', 'easy', ''),
        tcSnake: c('claude-sonnet-5-5', 'fast', ''),
        neonLow: c('gemini-4-neon', '', 'low'),
        grokLow: c('grok-4.7', '', 'low'),
        luna: c('gpt-6-luna', '', ''),
        hydrogen: c('gemini-4-hydrogen', '', ''),
        solHealth: c('gpt-6.2-sol-healthcare', '', ''),
        flash: c('gemini-4-flash', '', ''),
        haiku: c('claude-haiku-5-5', '', ''),
        mini: c('gpt-5-mini', '', ''),
        neonXhigh: c('gemini-4-neon', '', 'xhigh'),
        grokEx: c('grok-build', 'exceptional', 'xhigh'),
        neonMed: c('gemini-4-neon', 'medium', 'medium'),
      }));
    `);
    expect(out).toEqual({
      tcFast: 'fast',
      tcMech: 'fast',
      tcEasy: 'fast',
      tcSnake: 'fast',
      neonLow: 'fast',
      grokLow: 'fast',
      luna: 'fast',
      hydrogen: 'fast',
      solHealth: 'fast',
      flash: 'fast',
      haiku: 'fast',
      mini: 'fast',
      neonXhigh: 'frontier',
      grokEx: 'frontier',
      neonMed: 'balanced',
    });
  });

  it('gatherRoutingWindows classifies historical fast rows (including task_class + effort) and computes deduplicated apiEquivalent', () => {
    const now = Date.now();
    const ts1d = new Date(now - 86400_000).toISOString();
    const ts2d = new Date(now - 2 * 86400_000).toISOString();
    const mhDir = path.join(tmp, '.claude', 'metaharness');
    fs.mkdirSync(mhDir, { recursive: true });
    fs.writeFileSync(path.join(mhDir, 'routing-decisions.jsonl'), [
      { ts: ts1d, harness: 'codex', model: 'gpt-6-luna', taskClass: 'fast', effort: 'low', subscriptionCovered: true },
      { ts: ts1d, harness: 'antigravity', model: 'gemini-4-neon', task_class: 'fast', effort: 'low', subscriptionCovered: true },
      { ts: ts1d, harness: 'grok', model: 'grok-4.7', effort: 'low', subscriptionCovered: true },
      { ts: ts2d, harness: 'claude-code', model: 'claude-sonnet-5-5', taskClass: 'fast', effort: 'low', subscriptionCovered: true },
      { ts: ts2d, harness: 'claude-code', model: 'claude-opus-5-5', taskClass: 'hard', effort: 'high', subscriptionCovered: true },
      { ts: ts2d, harness: 'antigravity', model: 'gemini-4-neon', taskClass: 'exceptional', effort: 'xhigh', subscriptionCovered: true },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n');

    // Before seeding token logs: apiEquivalent reports measured: false cleanly.
    const emptyRes = runJSON(`${IMPORT} process.stdout.write(JSON.stringify(m.gatherRoutingWindows({ home: process.env.HOME })));`);
    expect(emptyRes.decisions.tiersRecent).toEqual({ frontier: 2, balanced: 0, fast: 4 });
    expect(emptyRes.decisions.tiers7d.fast).toBe(4);
    expect(emptyRes.apiEquivalent).toMatchObject({
      measured: false,
      periodDays: 14,
      actualApiEquivUsd: 0,
      allFrontierApiEquivUsd: 0,
      savedApiEquivUsd: 0,
      projectedMonthlySavedUsd: 0,
      billedUsd: 0,
      callsMeasured: 0,
    });

    // Seed Claude session JSONL (with 2 duplicate blocks for the same message.id) + Codex session JSONL (with duplicate total_token_usage).
    const cDir = path.join(tmp, '.claude', 'projects', '-proj');
    fs.mkdirSync(cDir, { recursive: true });
    fs.writeFileSync(path.join(cDir, 'sess.jsonl'), [
      // message 1 emitted twice -> must count ONCE: 1M uncached input ($2 on sonnet vs $4 on opus) + 0.5M output ($5 vs $10) = $7 actual vs $14 frontier
      { type: 'assistant', timestamp: ts1d, message: { id: 'msg_dup_1', model: 'claude-sonnet-5-5', usage: { input_tokens: 1_000_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 500_000 } } },
      { type: 'assistant', timestamp: ts1d, message: { id: 'msg_dup_1', model: 'claude-sonnet-5-5', usage: { input_tokens: 1_000_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 500_000 } } },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n');

    const xDir = path.join(tmp, '.codex', 'sessions', '2026', '12', '01');
    fs.mkdirSync(xDir, { recursive: true });
    fs.writeFileSync(path.join(xDir, 'rollout-1.jsonl'), [
      { timestamp: ts1d, type: 'turn_context', payload: { model: 'gpt-6.1-sol' } },
      // 1M uncached ($2 vs $10 on template gpt-6-astra, or $4 on catalog.json gpt-6.2-astra) — seed catalog.json so fixture is deterministic
      { timestamp: ts1d, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 1_000_000, cached_input_tokens: 0, output_tokens: 1_000_000 }, last_token_usage: { input_tokens: 1_000_000, cached_input_tokens: 0, output_tokens: 1_000_000 } } } },
      // Exact duplicate total_token_usage -> must be skipped
      { timestamp: ts1d, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 1_000_000, cached_input_tokens: 0, output_tokens: 1_000_000 }, last_token_usage: { input_tokens: 1_000_000, cached_input_tokens: 0, output_tokens: 1_000_000 } } } },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n');
    const mrDir = path.join(tmp, '.claude', 'model-router');
    fs.mkdirSync(mrDir, { recursive: true });
    fs.writeFileSync(path.join(mrDir, 'catalog.json'), JSON.stringify({
      candidates: [
        { id: 'claude-sonnet-5-5', provider: 'anthropic', tier: 'mid', subscription: ['claude-code'], costPerMTok: { in: 2, out: 10 } },
        { id: 'claude-opus-5-5', provider: 'anthropic', tier: 'frontier', subscription: ['claude-code'], costPerMTok: { in: 4, out: 20 } },
        { id: 'gpt-6.1-sol', provider: 'openai', tier: 'mid', subscription: ['codex'], costPerMTok: { in: 2, out: 10 } },
        { id: 'gpt-6.2-astra', provider: 'openai', tier: 'frontier', subscription: ['codex'], costPerMTok: { in: 4, out: 20 } },
      ],
    }));

    const res = runJSON(`${IMPORT} process.stdout.write(JSON.stringify(m.gatherRoutingWindows({ home: process.env.HOME, forceRefresh: true })));`);
    expect(res.apiEquivalent.measured).toBe(true);
    expect(res.apiEquivalent.callsMeasured).toBe(2);
    expect(res.apiEquivalent.actualApiEquivUsd).toBeCloseTo(19, 2);
    expect(res.apiEquivalent.allFrontierApiEquivUsd).toBeCloseTo(38, 2);
    expect(res.apiEquivalent.savedApiEquivUsd).toBeCloseTo(19, 2);
    expect(res.apiEquivalent.projectedMonthlySavedUsd).toBeCloseTo((19 * 30) / 14, 2);
    expect(res.apiEquivalent.billedUsd).toBe(0);
  });

  it('policy.default.mjs routes read-only discovery/status/grep/count/subagent-scans to fast without misrouting security or doc-card audits', () => {
    expect(classify(extractFeatures('git status', 'codex'), 'codex')).toBe('fast');
    expect(classify(extractFeatures('lookup the port in config.json', 'codex'), 'codex')).toBe('fast');
    expect(classify(extractFeatures('grep for classifyTier in scripts/', 'codex'), 'codex')).toBe('fast');
    expect(classify(extractFeatures('count lines in README.md', 'codex'), 'codex')).toBe('fast');
    expect(classify({ ...extractFeatures('scan scripts/ directory for routes', 'codex'), dispatchKind: 'subagent' }, 'codex')).toBe('fast');
    expect(classify(extractFeatures('audit doc cards for missing Updated timestamps', 'codex'), 'codex')).toBe('fast');
    expect(classify(extractFeatures('evaluate doc-card status across docs/', 'codex'), 'codex')).toBe('fast');
    expect(classify(extractFeatures('audit security of token verification', 'codex'), 'codex')).toBe('hard');
    expect(classify(extractFeatures('evaluate architecture tradeoffs for durable replication', 'codex'), 'codex')).toBe('hard');
  });

  it('command-deck.js renders real API-equivalent dollars on Overview & MetaHarness tab, and falls back to Not measured yet when empty', async () => {
    const baseDecisions = {
      d1: 3, d7: 12, d30: 50, all: 100,
      tiersRecent: { frontier: 4, balanced: 6, fast: 2 },
      tiersBefore: { frontier: 4, balanced: 4, fast: 0 },
      tiers7d: { frontier: 4, balanced: 6, fast: 2 },
      tiers30d: { frontier: 20, balanced: 25, fast: 5 },
      days14: [],
      runway: { allFrontierMult: 1, beforeVsAllFrontier: 1.67, afterVsAllFrontier: 1.88, afterVsBefore: 1.13 },
      windows: { recentDays: 4, beforeFromDay: 5, beforeToDay: 10 },
      subscriptionCovered: { recent: 12, d7: 12, d30: 50, all: 100 },
      topModels30d: [{ model: 'gpt-6-luna', count: 5, tier: 'fast' }],
    };

    const withApi = renderDeckWithWindows({
      decisions: baseDecisions,
      receipts: { count: 0 },
      apiEquivalent: {
        measured: true,
        periodDays: 14,
        actualApiEquivUsd: 320.5,
        allFrontierApiEquivUsd: 629.0,
        savedApiEquivUsd: 308.5,
        projectedMonthlySavedUsd: 661.07,
        billedUsd: 0,
        billingNote: 'Flat-rate $0 subscription — API-equivalent value from real token logs',
        callsMeasured: 412,
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(withApi.ovLive.textContent).toContain('~$661 / mo');
    expect(withApi.ovLive.textContent).toContain('Estimate');
    expect(withApi.ovLive.textContent).toContain('14d Claude/Codex token-log calls (412), annualized to 30d');
    expect(withApi.ovLive.textContent).toContain('Routing counts (100 all-time) come from');
    expect(withApi.ovLive.querySelectorAll('.mh-nowrap').length).toBeGreaterThanOrEqual(2);
    expect(withApi.ovLive.querySelectorAll('.ov-mh-est').length).toBeGreaterThanOrEqual(1);
    expect(withApi.cardSavings.textContent).toContain('~$661 / mo');
    expect(withApi.cardSavings.textContent).toContain('Estimate');
    expect(withApi.cardSavings.textContent).toContain('412 Claude/Codex session token-log calls over 14 days');
    expect(withApi.cardSavings.textContent).toContain('distinct from the 100 routing decisions logged in');
    expect(withApi.cardSavings.querySelectorAll('.mh-nowrap').length).toBeGreaterThanOrEqual(3);

    const withoutApi = renderDeckWithWindows({
      decisions: baseDecisions,
      receipts: { count: 0 },
      apiEquivalent: {
        measured: false,
        periodDays: 14,
        actualApiEquivUsd: 0,
        allFrontierApiEquivUsd: 0,
        savedApiEquivUsd: 0,
        projectedMonthlySavedUsd: 0,
        billedUsd: 0,
        callsMeasured: 0,
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(withoutApi.ovLive.textContent).toContain('Not measured yet');
    expect(withoutApi.cardSavings.textContent).toContain('Not measured yet');
  });
});
