// Retrieval clients for the held-out retest:
//   1. RuvNet Brain Hosted MCP (`search_ruvnet`)
//   2. Cognitum One MCP Fair 2-Step (`docs_search` + `resources/read`)
//   3. In-process Naive RAG baseline (raw 200-char chunk TF-IDF, zero bridges/rerank)

import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

export function buildNaiveRagIndex(repoRoot) {
  const chunks = [];
  const tokenize = (s) => String(s || '').toLowerCase().match(/[a-z0-9][a-z0-9._/-]{1,}/g) || [];
  const addChunks = (repo, text) => {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    for (let i = 0; i < clean.length; i += 180) {
      const slice = clean.slice(i, i + 200);
      if (slice.length < 30) continue;
      const tokens = tokenize(slice);
      const tf = new Map();
      for (const tk of tokens) tf.set(tk, (tf.get(tk) || 0) + 1);
      chunks.push({ repo: repo.toLowerCase(), text: slice, tf, len: Math.max(1, tokens.length) });
    }
  };

  try {
    const reg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'data', 'ruvnet-registry.json'), 'utf8'));
    for (const r of Array.isArray(reg) ? reg : []) {
      if (r?.name && r?.desc) addChunks(r.name, `${r.name}: ${r.desc}`);
    }
  } catch { /* optional */ }

  try {
    for (const f of fs.readdirSync(path.join(repoRoot, 'kb'))) {
      if (!f.endsWith('-primer.md')) continue;
      const repo = f.replace(/-primer\.md$/, '');
      addChunks(repo, fs.readFileSync(path.join(repoRoot, 'kb', f), 'utf8').slice(0, 3000));
    }
  } catch { /* optional */ }

  const df = new Map();
  for (const c of chunks) {
    for (const tk of c.tf.keys()) df.set(tk, (df.get(tk) || 0) + 1);
  }
  return { chunks, df, N: Math.max(1, chunks.length), tokenize };
}

export function queryNaiveRag(index, query) {
  const t0 = performance.now();
  const qTokens = [...new Set(index.tokenize(query))];
  const scored = [];
  for (const c of index.chunks) {
    let score = 0;
    for (const tk of qTokens) {
      const count = c.tf.get(tk);
      if (!count) continue;
      const idf = Math.log(1 + index.N / (1 + (index.df.get(tk) || 0)));
      score += (count / Math.sqrt(c.len)) * idf;
    }
    if (score > 0) scored.push({ repo: c.repo, text: c.text, score });
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 3);
  return {
    ok: true,
    latencyMs: Math.round(performance.now() - t0),
    resultCount: top.length,
    matchedRepos: [...new Set(top.map((x) => x.repo))],
    topRepo: top[0]?.repo || null,
    text: top.map((x) => `[${x.repo}] ${x.text}`).join('\n'),
    abstained: top.length === 0,
    thin: false,
    evidenceGrade: 'naive-tfidf',
  };
}

async function postJsonRpc(url, method, params, timeoutMs, extraHeaders = {}) {
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...extraHeaders },
      body: JSON.stringify({ jsonrpc: '2.0', id: Math.floor(Math.random() * 1e9), method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const ms = Math.round(performance.now() - t0);
    const raw = await res.text();
    let json = null;
    try { json = JSON.parse(raw); } catch { /* non-json */ }
    return { ok: res.ok, status: res.status, headers: res.headers, json, raw, ms };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      headers: new Headers(),
      json: null,
      raw: '',
      error: err?.message || String(err),
      ms: Math.round(performance.now() - t0),
    };
  }
}

export async function queryHostedBrain(brainUrl, query, timeoutMs) {
  let res;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    res = await postJsonRpc(
      brainUrl,
      'tools/call',
      { name: 'search_ruvnet', arguments: { query, k: 6 } },
      timeoutMs,
      { 'X-Ruvnet-Client': 'heldout-500-retest' },
    );
    const errText = res?.json?.result?.content?.[0]?.text || '';
    const workerDown = Boolean(
      res?.json?.result?.isError
      && /ECONNREFUSED|ECONNRESET|worker closed connection|timeout|socket|upstream|ENOTFOUND/i.test(errText),
    );
    if (res.ok && res.json && !res.json.error && !workerDown) break;
    if (attempt < 3) await new Promise((r) => setTimeout(r, 2000 * attempt));
  }

  const rpcResult = res?.json?.result;
  const sc = rpcResult?.structuredContent || {};
  const hits = Array.isArray(sc?.retrieval?.results) ? sc.retrieval.results : [];
  const rawText = Array.isArray(rpcResult?.content) ? rpcResult.content.map((c) => c?.text || '').join('\n') : '';
  const combinedText = [sc?.answer || '', rawText, ...hits.map((h) => h?.text || '')].filter(Boolean).join('\n');

  const repoSet = new Set();
  for (const r of sc?.repos || []) if (r) repoSet.add(String(r).toLowerCase());
  for (const h of hits) {
    if (h?.repo) repoSet.add(String(h.repo).toLowerCase());
    const m = String(h?.path || '').match(/^concepts\/([^/]+)\//i);
    if (m) repoSet.add(m[1].toLowerCase());
  }

  const ok = Boolean(res?.ok && !res?.json?.error && !rpcResult?.isError);
  const evidenceGrade = sc?.evidence?.grade || null;
  const abstained = !ok || hits.length === 0 || /^NO SEARCH WAS RUN\b/i.test(rawText);
  return {
    ok,
    latencyMs: res?.ms || 0,
    resultCount: hits.length,
    matchedRepos: [...repoSet],
    topRepo: hits[0]?.repo || (sc?.repos?.[0] || null),
    text: combinedText,
    abstained,
    thin: evidenceGrade === 'thin',
    evidenceGrade: evidenceGrade || (ok ? 'ok' : `http-${res?.status || 0}`),
    topScore: sc?.evidence?.topScore ?? null,
    error: res?.error || res?.json?.error?.message || null,
  };
}

async function queryCognitumWithBackoff(cognitumUrl, method, params, timeoutMs) {
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    const res = await postJsonRpc(cognitumUrl, method, params, timeoutMs);
    if (res.status === 429 && attempt < 6) {
      const ra = Number(res.headers.get('retry-after') || 0);
      const waitMs = ra > 0 ? (ra + 1) * 1000 : Math.min(45_000, 8000 * attempt);
      console.error(`[cognitum] 429 rate-limited (${method}), waiting ${Math.round(waitMs / 1000)}s...`);
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    return res;
  }
  return { ok: false, status: 429, json: null, ms: 0, error: 'rate limit retries exhausted' };
}

export async function queryCognitumTwoStep(cognitumUrl, query, timeoutMs, cogDelayMs, resourceCache, noResourceCache) {
  const step1 = await queryCognitumWithBackoff(
    cognitumUrl,
    'tools/call',
    { name: 'docs_search', arguments: { query, limit: 5 } },
    timeoutMs,
  );
  const rpcRes = step1?.json?.result;
  let results = rpcRes?.structuredContent?.results;
  if (!Array.isArray(results)) {
    try { results = JSON.parse(rpcRes?.content?.[0]?.text || '{}').results || []; } catch { results = []; }
  }
  const ok1 = Boolean(step1?.ok && !step1?.json?.error && !rpcRes?.isError);
  const step1Text = results.map((r) => `[${r.uri}] ${r.name}: ${r.snippet}`).join('\n');
  const uris = [...new Set(results.map((r) => r.uri).filter((u) => typeof u === 'string' && u.startsWith('cognitum://')))];

  let step2FetchMs = 0;
  const fullDocs = [];
  const readUris = [];
  for (const uri of uris.slice(0, 2)) {
    if (!noResourceCache && resourceCache.has(uri)) {
      const cached = resourceCache.get(uri);
      fullDocs.push(`[${uri}]\n${cached.text}`);
      readUris.push(uri);
      continue;
    }
    if (cogDelayMs > 0) await new Promise((r) => setTimeout(r, cogDelayMs));
    const r2 = await queryCognitumWithBackoff(cognitumUrl, 'resources/read', { uri }, timeoutMs);
    step2FetchMs += r2?.ms || 0;
    const text = r2?.json?.result?.contents?.[0]?.text || '';
    if (r2?.ok && text) {
      if (!noResourceCache) resourceCache.set(uri, { text, fetchMs: r2.ms });
      fullDocs.push(`[${uri}]\n${text}`);
      readUris.push(uri);
    }
  }

  return {
    step1: {
      ok: ok1,
      latencyMs: step1?.ms || 0,
      resultCount: results.length,
      matchedRepos: uris,
      topRepo: results[0]?.uri || null,
      text: step1Text,
      abstained: !ok1 || results.length === 0,
      thin: false,
      evidenceGrade: ok1 ? `rel=${results[0]?.relevance ?? 'n/a'}` : `http-${step1?.status || 0}`,
    },
    step2: {
      ok: ok1,
      latencyMs: (step1?.ms || 0) + step2FetchMs,
      resultCount: results.length,
      matchedRepos: [...new Set([...uris, ...readUris])],
      topRepo: results[0]?.uri || null,
      text: [step1Text, ...fullDocs].filter(Boolean).join('\n\n'),
      abstained: !ok1 || results.length === 0,
      thin: false,
      evidenceGrade: readUris.length ? `read:${readUris.length}` : 'snippet-only',
    },
  };
}
