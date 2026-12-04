import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const APP_JS = fs.readFileSync(path.join(ROOT, 'console', 'app.js'), 'utf8');
const MC_JS = fs.readFileSync(path.join(ROOT, 'console', 'mission-control.js'), 'utf8');

function extractTokenGuard() {
  const m = APP_JS.match(/\/\* AUTO-REFRESH STALE CONSOLE TOKEN \*\/[\s\S]*?\/\* END AUTO-REFRESH STALE CONSOLE TOKEN \*\//);
  if (!m) throw new Error('Token auto-refresh guard block not found in console/app.js');
  return m[0];
}

function mountGuard(mockFetch, oldToken = 'a'.repeat(48)) {
  const code = extractTokenGuard();
  const win = {
    __CONSOLE_TOKEN__: oldToken,
    location: { origin: 'http://127.0.0.1:7411' },
    fetch: mockFetch,
  };
  const ctx = {
    window: win,
    globalThis: win,
    fetch: mockFetch,
    Headers,
    Request,
    URL,
    Blob,
    ArrayBuffer,
    Uint8Array,
    TextDecoder,
    TextEncoder,
    ReadableStream,
    JSON,
    String,
    RegExp,
    Object,
    Array,
    Boolean,
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return win;
}

describe('console stale-token auto-refresh guard', () => {
  it('silently refreshes rotated __CONSOLE_TOKEN__ from same-origin / and retries POST /api/ask-brain once', async () => {
    const calls = [];
    const oldToken = 'a'.repeat(48);
    const newToken = 'b'.repeat(48);

    const win = mountGuard(async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url;
      const headers = new Headers(init.headers || {});
      calls.push({ url, method: init.method || 'GET', headerTok: headers.get('X-Console-Token'), body: init.body });

      if (url === '/' && (!init.method || init.method === 'GET')) {
        return {
          ok: true,
          status: 200,
          text: async () => `<!doctype html><!-- <script>window.__CONSOLE_TOKEN__="…"</script> --><script>window.__CONSOLE_TOKEN__="${newToken}"</script>`,
        };
      }
      if (url === '/api/ask-brain' && init.method === 'POST') {
        const parsed = JSON.parse(init.body || '{}');
        if (headers.get('X-Console-Token') === newToken && parsed.token === newToken) {
          return { ok: true, status: 200, clone() { return this; }, json: async () => ({ ok: true, answer: 'fresh' }) };
        }
        return { ok: false, status: 403, clone() { return this; }, json: async () => ({ error: 'bad or missing token' }) };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }, oldToken);

    const res = await win.fetch('/api/ask-brain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Console-Token': oldToken },
      body: JSON.stringify({ token: oldToken, question: 'test' }),
    });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(win.__CONSOLE_TOKEN__).toBe(newToken);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST /api/ask-brain',
      'GET /',
      'POST /api/ask-brain',
    ]);
    expect(calls[2].headerTok).toBe(newToken);
    expect(JSON.parse(calls[2].body).token).toBe(newToken);
  });

  it('handles Request object input without TypeError and preserves headers + updates JSON body token', async () => {
    const oldToken = 'a'.repeat(48);
    const newToken = 'c'.repeat(48);
    const seen = [];

    const win = mountGuard(async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === '/') {
        return { ok: true, status: 200, text: async () => `<script>window.__CONSOLE_TOKEN__="${newToken}"</script>` };
      }
      let headers;
      let rawBody;
      if (input instanceof Request) {
        headers = input.headers;
        rawBody = await input.text();
      } else {
        headers = new Headers(init.headers || {});
        rawBody = init.body;
      }
      seen.push({ url, ct: headers.get('content-type'), tok: headers.get('x-console-token'), body: rawBody });
      const parsed = JSON.parse(rawBody || '{}');
      if (headers.get('x-console-token') === newToken && parsed.token === newToken) {
        return { ok: true, status: 200, clone() { return this; }, json: async () => ({ ok: true }) };
      }
      return { ok: false, status: 403, clone() { return this; }, json: async () => ({ error: 'bad or missing token' }) };
    }, oldToken);

    const req = new Request('http://127.0.0.1:7411/api/ask-brain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Console-Token': oldToken },
      body: JSON.stringify({ token: oldToken, question: 'req-obj' }),
    });
    const res = await win.fetch(req);
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(2);
    expect(seen[1].ct).toBe('application/json');
    expect(seen[1].tok).toBe(newToken);
    expect(JSON.parse(seen[1].body).token).toBe(newToken);
  });

  it('handles URL object input and Uint8Array / Headers instance bodies', async () => {
    const oldToken = 'a'.repeat(48);
    const newToken = 'd'.repeat(48);

    const win = mountGuard(async (input, init = {}) => {
      const url = typeof input === 'string' ? input : (input.href || input.url);
      if (url === '/') {
        return { ok: true, status: 200, text: async () => `<script>window.__CONSOLE_TOKEN__="${newToken}"</script>` };
      }
      const headers = new Headers(init.headers || {});
      const decoded = init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init.body || '');
      const parsed = JSON.parse(decoded);
      if (headers.get('x-console-token') === newToken && parsed.token === newToken) {
        return { ok: true, status: 200, clone() { return this; }, json: async () => ({ ok: true }) };
      }
      return { ok: false, status: 403, clone() { return this; }, json: async () => ({ error: 'bad or missing token' }) };
    }, oldToken);

    const hdrs = new Headers({ 'Content-Type': 'application/json', 'X-Console-Token': oldToken });
    const bytes = new TextEncoder().encode(JSON.stringify({ token: oldToken }));
    const res = await win.fetch(new URL('http://127.0.0.1:7411/api/save-aimds-security'), {
      method: 'POST',
      headers: hdrs,
      body: bytes,
    });
    expect(res.status).toBe(200);
  });

  it('coalesces concurrent 403 refreshes into a single GET / and caps retries at 1', async () => {
    const oldToken = 'a'.repeat(48);
    const newToken = 'e'.repeat(48);
    let getRootCount = 0;
    let postCount = 0;

    const win = mountGuard(async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === '/') {
        getRootCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        return { ok: true, status: 200, text: async () => `<script>window.__CONSOLE_TOKEN__="${newToken}"</script>` };
      }
      postCount += 1;
      return { ok: false, status: 403, clone() { return this; }, json: async () => ({ error: 'bad or missing token' }) };
    }, oldToken);

    const [r1, r2] = await Promise.all([
      win.fetch('/api/ask-brain', { method: 'POST', headers: { 'X-Console-Token': oldToken }, body: '{}' }),
      win.fetch('/api/verify-aimds-security', { method: 'POST', headers: { 'X-Console-Token': oldToken }, body: '{}' }),
    ]);
    expect(r1.status).toBe(403);
    expect(r2.status).toBe(403);
    expect(getRootCount).toBe(1);
    expect(postCount).toBe(4); // 2 initial + 2 single retries
  });

  it('never intercepts cross-origin POSTs or non-token 403 errors', async () => {
    let calls = 0;
    const win = mountGuard(async (input) => {
      calls += 1;
      const url = typeof input === 'string' ? input : input.url;
      const err = url.includes('evil') ? 'bad or missing token' : 'forbidden origin';
      return { ok: false, status: 403, clone() { return this; }, json: async () => ({ error: err }) };
    });

    const r1 = await win.fetch('https://evil.example/api/ask-brain', { method: 'POST', body: '{}' });
    const r2 = await win.fetch('/api/ask-brain', { method: 'POST', body: '{}' });
    expect(r1.status).toBe(403);
    expect(r2.status).toBe(403);
    expect(calls).toBe(2);
  });

  it('postJSON prefers refreshed window.__CONSOLE_TOKEN__ over initial TOKEN constant', async () => {
    const setupSlice = APP_JS.match(/const TOKEN =[\s\S]*?const found = \{\};/)?.[0];
    const postSlice = APP_JS.match(/async function postJSON\([\s\S]*?\n\}/)?.[0];
    expect(setupSlice).toBeTruthy();
    expect(postSlice).toBeTruthy();

    let sent = null;
    const win = { __CONSOLE_TOKEN__: 'initial-token' };
    const ctx = {
      window: win,
      location: { search: '' },
      URLSearchParams,
      JSON,
      fetch: async (url, init) => {
        sent = { url, headerTok: init.headers['X-Console-Token'], body: JSON.parse(init.body) };
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      },
    };
    vm.createContext(ctx);
    vm.runInContext(`${setupSlice}\n${postSlice}`, ctx);
    win.__CONSOLE_TOKEN__ = 'rotated-token';
    await ctx.postJSON('/api/ask-brain', { question: 'hi' });
    expect(sent.headerTok).toBe('rotated-token');
    expect(sent.body.token).toBe('rotated-token');
  });

  it('mission-control.js renderAnswer renders plain-English Reload Console UI for persistent stale token errors', () => {
    const fnMatch = MC_JS.match(/function renderAnswer\(data, \{ fresh = false \} = \{\}\) \{[\s\S]*?\n      const clearBtn =/);
    expect(fnMatch).toBeTruthy();
    let reloaded = false;
    const created = [];
    const answerBox = {
      hidden: true,
      attrs: {},
      classList: { remove() {}, add() {} },
      offsetWidth: 0,
      setAttribute(k, v) { this.attrs[k] = v; },
      replaceChildren(...nodes) { this.children = nodes; },
    };
    const h = (tag, attrs = {}, ...kids) => {
      const node = { tag, attrs, kids: kids.flat().filter(Boolean) };
      created.push(node);
      return node;
    };
    const snippet = `${fnMatch[0].replace(/\n      const clearBtn =$/, '\n    }')}`;
    const ctx = {
      lastData: null,
      previewBox: { hidden: false },
      answerBox,
      h,
      String,
      window: { location: { reload() { reloaded = true; } } },
    };
    vm.createContext(ctx);
    vm.runInContext(snippet, ctx);
    ctx.renderAnswer({ ok: false, error: 'bad or missing token' });

    expect(answerBox.attrs['data-kind']).toBe('error');
    const reloadBtn = created.find((n) => n.tag === 'button' && n.kids.includes('Reload Console'));
    expect(reloadBtn).toBeTruthy();
    expect(created.some((n) => n.tag === 'strong' && n.kids.includes('Console session refreshed'))).toBe(true);
    reloadBtn.attrs.onclick();
    expect(reloaded).toBe(true);
  });
});
