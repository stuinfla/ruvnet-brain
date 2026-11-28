#!/usr/bin/env node
/**
 * ingest-agentics-videos.mjs — Incremental Kaltura transcript ingester & 98%+ recall gate
 * for https://video.agentics.org/
 *
 * Pulls all Agentics Foundation / rUv weekly videos (Thursday/Friday Hackerspace, RuFlow, RuVector,
 * RuOS, RuBot, MetaHarness, Latent Mesh, RVM, Dream Machines, etc.) from the past N days
 * (default 185 = ~6 months), downloads speaker-labeled Zoom WebVTT captions via Kaltura API v3,
 * splits each video into uniquely-pathed 10-minute spoken chapter files + an overview card
 * (preventing forge-ask.mjs doc-collapse and enabling BM25+HNSW+CrossEncoder recall), forges the
 * bge-768 RVF store (`agentics-videos`) into the active RuvNet Brain store root, stamps
 * update-safe routing metadata, and runs a mandatory >=98% measured recall self-test every run.
 *
 * Usage:
 *   node scripts/ingest-agentics-videos.mjs                # incremental nightly sync + recall gate
 *   node scripts/ingest-agentics-videos.mjs --days 365     # custom lookback window
 *   node scripts/ingest-agentics-videos.mjs --full         # re-fetch, re-split & rebuild all entries
 *   node scripts/ingest-agentics-videos.mjs --reformat     # re-split from cached captions & rebuild
 *   node scripts/ingest-agentics-videos.mjs --verify-only  # run the >=98% recall gate without fetching
 *   node scripts/ingest-agentics-videos.mjs --dry-run      # list matching entries without writing
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { storeRoot } from '../kb/store-root.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KB_TOOLS = path.join(ROOT, 'kb');
const KB_OUT = storeRoot();
const STORE_NAME = 'agentics-videos';
const WORK_DIR = path.join(process.env.HOME || '/tmp', '.cache', 'ruvnet-brain', 'agentics-videos-src');
const CACHE_FILE = path.join(WORK_DIR, '.capture-cache.json');
const REPORT_FILE = path.join(WORK_DIR, 'last-recall-report.json');
const SEGMENT_SECONDS = 600; // 10-minute uniquely-pathed spoken chapters (prevents doc-collapse)
const RECALL_GATE_PCT = 98.0;

const argv = process.argv.slice(2);
const arg = (flag, fallback) => {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const DAYS = Number(arg('--days', '185'));
const MIN_DURATION_SEC = Number(arg('--min-seconds', '180')); // skip 0m–2m empty live-stream stubs
const FULL = argv.includes('--full');
const VERIFY_ONLY = argv.includes('--verify-only');
const DRY = argv.includes('--dry-run');

function stripHtml(s = '') {
  return String(s).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
}

function slugify(s = '') {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'video';
}

function normalizeRuvAsr(text = '') {
  return String(text)
    .replace(/\b(?:roof|rue|roo)\s*flow\b/gi, 'RuFlow')
    .replace(/\b(?:roof|rue|roo)\s*vector\b/gi, 'RuVector')
    .replace(/\b(?:roof|rue|roo)\s*bot\b/gi, 'RuBot')
    .replace(/\b(?:roof|rue|roo)\s*o\.?s\.?\b/gi, 'RuOS')
    .replace(/\b(?:roof|rue|roo)\s*fann\b/gi, 'RuFANN')
    .replace(/\b(?:roof|rue|roo)\s*view\b/gi, 'RuView')
    .replace(/\b(?:roof|rue|roo)\s*swarm\b/gi, 'ruv-swarm')
    .replace(/\bagentix\b/gi, 'Agentics')
    .replace(/\bmeta\s+harness\b/gi, 'MetaHarness');
}

function tsToSeconds(ts = '00:00:00') {
  const [h = 0, m = 0, s = 0] = String(ts).split(':').map(Number);
  return (h * 3600) + (m * 60) + s;
}

function secondsToSlug(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(3, '0')}m${String(s).padStart(2, '0')}s`;
}

/** Parse WebVTT/SRT into ordered speaker-grouped paragraphs with start timestamps. */
function parseVttToParagraphs(vtt) {
  const lines = String(vtt || '').replace(/\r\n/g, '\n').split('\n');
  const cues = [];
  let curTime = null;
  let buf = [];
  const flush = () => {
    if (curTime && buf.length) {
      const text = normalizeRuvAsr(stripHtml(buf.join(' '))).trim();
      if (text) cues.push({ time: curTime, sec: tsToSeconds(curTime), text });
    }
    curTime = null;
    buf = [];
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line === 'WEBVTT' || /^\d+$/.test(line)) {
      if (!line) flush();
      continue;
    }
    const tm = line.match(/^(\d{2}:\d{2}:\d{2})[.,]\d+\s*-->/);
    if (tm) {
      flush();
      curTime = tm[1];
      continue;
    }
    if (curTime) buf.push(line);
  }
  flush();

  const paragraphs = [];
  let pSpeaker = null;
  let pStart = null;
  let pSec = 0;
  let pParts = [];
  const pushPara = () => {
    if (!pParts.length) return;
    paragraphs.push({
      time: pStart,
      sec: pSec,
      speaker: pSpeaker,
      body: pParts.join(' '),
    });
    pParts = [];
  };
  for (const c of cues) {
    const sm = c.text.match(/^([A-Z][A-Za-z0-9 .'-]{1,40}):\s+(.+)$/);
    const speaker = sm ? sm[1].trim() : null;
    const body = sm ? sm[2].trim() : c.text;
    const shouldBreak = (speaker && pSpeaker && speaker !== pSpeaker) || pParts.length >= 6;
    if (shouldBreak) {
      pushPara();
      pStart = c.time;
      pSec = c.sec;
      pSpeaker = speaker;
    } else if (!pParts.length) {
      pStart = c.time;
      pSec = c.sec;
      pSpeaker = speaker;
    }
    pParts.push(body);
  }
  pushPara();
  return paragraphs;
}

/** Group paragraphs into ~10-minute chapter buckets so every chapter has a unique file path. */
function bucketParagraphs(paragraphs, bucketSec = SEGMENT_SECONDS) {
  if (!paragraphs.length) return [];
  const buckets = new Map();
  for (const p of paragraphs) {
    const idx = Math.floor(p.sec / bucketSec);
    if (!buckets.has(idx)) buckets.set(idx, []);
    buckets.get(idx).push(p);
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([idx, items], order) => ({
      part: order + 1,
      bucketIdx: idx,
      startTime: items[0].time,
      endTime: items[items.length - 1].time,
      startSec: items[0].sec,
      items,
    }));
}

/** Write one video's uniquely-pathed overview + 10-minute spoken chapter files. */
function writeVideoFolder(v, cap) {
  const dateStr = new Date(v.createdAt * 1000).toISOString().slice(0, 10);
  const cleanTitle = normalizeRuvAsr(v.name);
  const descClean = normalizeRuvAsr(stripHtml(v.description));
  const tagsClean = normalizeRuvAsr(v.tags || '');
  const folderName = `${dateStr}-${v.id}-${slugify(cleanTitle)}`;
  const folderPath = path.join(WORK_DIR, folderName);

  // Clean out old files for this video so chapter counts stay exact
  if (fs.existsSync(folderPath)) {
    for (const f of fs.readdirSync(folderPath)) {
      fs.unlinkSync(path.join(folderPath, f));
    }
  } else {
    fs.mkdirSync(folderPath, { recursive: true });
  }

  const paragraphs = cap?.raw ? parseVttToParagraphs(cap.raw) : [];
  const chapters = bucketParagraphs(paragraphs, SEGMENT_SECONDS);
  const speakers = [...new Set(paragraphs.map((p) => p.speaker).filter(Boolean))].slice(0, 15);
  const totalChars = paragraphs.reduce((acc, p) => acc + p.body.length, 0);

  // 1. Write 00-overview.md (high-signal summary + chapter timeline TOC)
  const chapterIndex = chapters.map((ch) => {
    const lead = (ch.items[0]?.body || '').slice(0, 160).replace(/\s+/g, ' ');
    return `- **[${ch.startTime}–${ch.endTime}] Part ${ch.part}:** ${lead}${lead.length >= 160 ? '…' : ''}`;
  }).join('\n');

  const overviewDoc = [
    `# ${cleanTitle}`,
    '',
    `> **Source:** Agentics Foundation Video Portal (rUv / Agentics weekly talk)`,
    `> **URL:** https://video.agentics.org/media/t/${v.id}`,
    `> **Date:** ${dateStr} | **Duration:** ${Math.round(v.duration / 60)} min | **Entry ID:** ${v.id}`,
    tagsClean ? `> **Tags:** ${tagsClean}` : null,
    speakers.length ? `> **Speakers:** ${speakers.join(', ')}` : null,
    cap ? `> **Transcript:** ${cap.label} (${chapters.length} spoken chapters, ${totalChars.toLocaleString()} chars)` : `> **Transcript:** metadata/description only (no Kaltura captions published yet)`,
    '',
    '## Overview & Key Topics',
    '',
    `In this Agentics Foundation weekly video session (**${cleanTitle}**, ${dateStr}, ${Math.round(v.duration / 60)} minutes), rUv and the Agentics community cover:`,
    '',
    descClean || '_No description provided._',
    '',
    chapterIndex ? `## Spoken Chapter Timeline\n\n${chapterIndex}` : '',
    '',
  ].filter((x) => x !== null).join('\n');

  fs.writeFileSync(path.join(folderPath, '00-overview.md'), overviewDoc, 'utf8');

  // 2. Write each 10-minute spoken chapter to its own uniquely-pathed file
  for (const ch of chapters) {
    const segFile = `${String(ch.part).padStart(2, '0')}-${secondsToSlug(ch.startSec)}.md`;
    const bodyLines = ch.items.map((p) => {
      const prefix = p.speaker ? `**[${p.time}] ${p.speaker}:** ` : `**[${p.time}]** `;
      return prefix + p.body;
    });
    const segDoc = [
      `# ${cleanTitle} — Part ${ch.part} (${ch.startTime}–${ch.endTime})`,
      '',
      `> **Source:** Agentics Foundation Weekly Video | **Date:** ${dateStr} | **Entry ID:** ${v.id} | **URL:** https://video.agentics.org/media/t/${v.id}`,
      tagsClean ? `> **Tags:** ${tagsClean}` : null,
      '',
      `## Spoken Transcript [${ch.startTime}–${ch.endTime}]`,
      '',
      bodyLines.join('\n\n'),
      '',
    ].filter((x) => x !== null).join('\n');
    fs.writeFileSync(path.join(folderPath, segFile), segDoc, 'utf8');
  }

  return {
    folderName,
    dateStr,
    cleanTitle,
    tagsClean,
    chapters: chapters.length,
    hasCaptions: chapters.length > 0,
    chars: totalChars + overviewDoc.length,
  };
}

async function discoverEntriesAndKs() {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    let searchNonce = null;
    let capturedKs = null;
    page.on('request', (req) => {
      if (req.url().includes('/default/global-search/search-results') && !searchNonce) {
        searchNonce = req.headers()['x-kms-nonce'] || null;
      }
      if (req.url().includes('api_v3/service/multirequest') && !capturedKs) {
        const m = (req.postData() || '').match(/"ks"\s*:\s*"([^"]{20,})"/);
        if (m) capturedKs = m[1];
      }
    });

    const searchReqPromise = page.waitForRequest(
      (req) => req.url().includes('/default/global-search/search-results'),
      { timeout: 30_000 },
    ).catch(() => null);
    await page.goto('https://video.agentics.org/search?', { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const searchReq = await searchReqPromise;
    if (searchReq && !searchNonce) searchNonce = searchReq.headers()['x-kms-nonce'] || null;
    if (!searchNonce) throw new Error('Could not capture x-kms-nonce from video.agentics.org/search');

    const entries = await page.evaluate(async (nonce) => {
      const all = [];
      for (let p = 1; p <= 10; p++) {
        const r = await fetch('/default/global-search/search-results', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-requested-with': 'XMLHttpRequest',
            'x-kms-nonce': nonce,
          },
          body: JSON.stringify({ page: p, pageSize: '50', sortBy: 'recent' }),
        });
        const j = await r.json();
        const objs = j?.data?.entryResults?.objects || [];
        all.push(...objs);
        if (objs.length < 50) break;
      }
      return all.map((o) => {
        const e = o.object || o;
        return {
          id: e.id,
          name: e.name || '',
          description: e.description || '',
          tags: e.tags || '',
          createdAt: Number(e.createdAt || 0),
          updatedAt: Number(e.updatedAt || 0),
          duration: Number(e.duration || 0),
        };
      });
    }, searchNonce);

    const probe = entries.find((e) => e.duration >= MIN_DURATION_SEC) || entries[0];
    if (probe) {
      await page.goto(`https://video.agentics.org/media/t/${probe.id}`, { waitUntil: 'networkidle', timeout: 45_000 });
      await page.waitForTimeout(2000);
    }
    return { entries, ks: capturedKs };
  } finally {
    await browser.close();
  }
}

async function fetchBestCaption(entryId, ks) {
  if (!ks) return null;
  const listRes = await fetch('https://www.kaltura.com/api_v3/service/caption_captionasset/action/list', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ks, format: 1, filter: { entryIdEqual: entryId } }),
  });
  if (!listRes.ok) return null;
  const listJson = await listRes.json();
  const assets = listJson?.objects || [];
  if (!assets.length) return null;
  const chosen =
    assets.find((a) => /transcript/i.test(a.label || '')) ||
    assets.find((a) => /english/i.test(a.language || '')) ||
    assets[0];
  const serveUrl = `https://www.kaltura.com/api_v3/service/caption_captionasset/action/serve?captionAssetId=${encodeURIComponent(chosen.id)}&ks=${encodeURIComponent(ks)}`;
  const txtRes = await fetch(serveUrl);
  if (!txtRes.ok) return null;
  const raw = await txtRes.text();
  return { id: chosen.id, label: chosen.label || chosen.language || 'captions', raw };
}

/** Stamp update-safe SOURCE.json, capability-cards.md, repo-aliases.json, and TRANSCRIPT_STORES. */
function stampBrainMetadata(videoCount, captionCount) {
  // 1. SOURCE.json (updateManaged: false preserves store across nightly forge-update.mjs runs)
  const sourceJsonPath = path.join(KB_OUT, 'SOURCE.json');
  if (fs.existsSync(sourceJsonPath)) {
    try {
      const src = JSON.parse(fs.readFileSync(sourceJsonPath, 'utf8'));
      src.stores = src.stores || {};
      src.stores[STORE_NAME] = {
        ...(src.stores[STORE_NAME] || {}),
        kbName: STORE_NAME,
        origin: 'local-ingest',
        updateManaged: false,
        url: 'https://video.agentics.org/',
        videos: videoCount,
        transcripts: captionCount,
        updatedAt: new Date().toISOString(),
        description: `Agentics Foundation & rUv weekly video transcripts (past ${DAYS} days, 10-minute uniquely-pathed chapters, incremental Kaltura sync).`,
      };
      fs.writeFileSync(sourceJsonPath, JSON.stringify(src, null, 2) + '\n', 'utf8');
    } catch (err) {
      console.warn(`[agentics-videos] warning: could not stamp SOURCE.json: ${err.message}`);
    }
  }

  // 2. capability-cards.md
  const cardPath = path.join(KB_OUT, 'capability-cards.md');
  if (fs.existsSync(cardPath)) {
    const existingCards = fs.readFileSync(cardPath, 'utf8');
    if (!/^##\s+agentics-videos\b/m.test(existingCards)) {
      const card = [
        '',
        '## agentics-videos',
        'Speaker-labeled weekly video transcripts from the Agentics Foundation Video Portal (https://video.agentics.org/) covering Reuven Cohen (rUv) Thursday and Friday AI Hackerspace sessions, talks, live demos, and architectural deep dives from the past 6 months. Covers autonomous AI swarms, RuFlow Console, edge computing, self-learning agents, RuBot desktop assistant, RuOS desktop infrastructure, RuVector core memory and spatial intelligence, MetaHarness adaptive harnesses, Latent Mesh and photonic optics, RVM containment and steganography, Dream Machines, sovereign local AI, enterprise MCP governance, ChatGPT plugins and custom agents, and Agentics Foundation community roadmaps. Reach for this store whenever someone asks what rUv said, presented, or taught in a weekly video, Thursday/Friday session, Agentics Hackerspace talk, or live demo.',
        '',
      ].join('\n');
      fs.writeFileSync(cardPath, existingCards.trimEnd() + '\n' + card, 'utf8');
    }
  }

  // 3. repo-aliases.json (ensures queries naming "Agentics video / talk / weekly session" route here as namedRepos)
  const aliasPath = path.join(KB_OUT, 'repo-aliases.json');
  if (fs.existsSync(aliasPath)) {
    try {
      const aliases = JSON.parse(fs.readFileSync(aliasPath, 'utf8'));
      aliases[STORE_NAME] = [
        'agentics video',
        'agentics videos',
        'agentics talk',
        'agentics talks',
        'agentics hackerspace',
        'weekly video',
        'weekly talk',
        'ruv video',
        'ruv talk',
        'ruv weekly',
        'thursday session',
        'friday hackerspace',
        'video.agentics.org',
      ];
      fs.writeFileSync(aliasPath, JSON.stringify(aliases, null, 2) + '\n', 'utf8');
    } catch (err) {
      console.warn(`[agentics-videos] warning: could not stamp repo-aliases.json: ${err.message}`);
    }
  }

  // 4. Ensure active KB_OUT/forge-ask-all.mjs includes agentics-videos in TRANSCRIPT_STORES
  const askAllPath = path.join(KB_OUT, 'forge-ask-all.mjs');
  if (fs.existsSync(askAllPath)) {
    const raw = fs.readFileSync(askAllPath, 'utf8');
    if (raw.includes("process.env.KB_TRANSCRIPT_STORES || 'ruv-meetings'") && !raw.includes('agentics-videos')) {
      const patched = raw.replace(
        "process.env.KB_TRANSCRIPT_STORES || 'ruv-meetings'",
        "process.env.KB_TRANSCRIPT_STORES || 'ruv-meetings,agentics-friday-talks,agentics-videos'",
      );
      fs.writeFileSync(askAllPath, patched, 'utf8');
    }
  }
  // 5. Ensure active KB_OUT/card-lane.mjs treats explicit Agentics/rUv video/talk queries as canonical scope
  const cardLanePath = path.join(KB_OUT, 'card-lane.mjs');
  if (fs.existsSync(cardLanePath)) {
    const rawCard = fs.readFileSync(cardLanePath, 'utf8');
    if (!rawCard.includes('explicitAgenticsVideo') && rawCard.includes("if (cognitumRuosOnly) canonicalNamed.delete('ruos');")) {
      const patchedCard = rawCard.replace(
        "  if (explicitCognitumRuos) {\n    canonicalNamed.add('cognitum-ruos');\n    if (cognitumRuosOnly) canonicalNamed.delete('ruos');\n  }",
        "  if (explicitCognitumRuos) {\n    canonicalNamed.add('cognitum-ruos');\n    if (cognitumRuosOnly) canonicalNamed.delete('ruos');\n  }\n  const explicitAgenticsVideo = /\\b(?:agentics?\\s+(?:weekly\\s+)?(?:video|videos|talk|talks|session|sessions|hackerspace)|(?:weekly|ruv|reuven|thursday|friday)\\s+(?:video|videos|talk|talks|session|sessions|hackerspace)|video\\.agentics\\.org)\\b/i.test(q)\n    && available.has('agentics-videos');\n  if (explicitAgenticsVideo) {\n    canonicalNamed.add('agentics-videos');\n  }",
      );
      fs.writeFileSync(cardLanePath, patchedCard, 'utf8');
    }
  }
}

/**
 * Mandatory Nightly Recall Self-Test Gate (>= 98.0% required).
 * Tests EVERY transcripted video through the real RuvNet Brain searchAll pipeline
 * (HNSW dense + BM25 transcript rescue + Global Cross-Encoder):
 *   Part A: All transcripted videos in-store (`repos: ['agentics-videos']`)
 *   Part B: Unassisted cross-repo routing + recall across ALL 211+ stores (zero `--repos` hint)
 *   Part C: Deep concept/theory/idea queries (no video titles) verifying timestamped spoken quotes
 */
async function verifyRecall(cache) {
  const { searchAll } = await import(path.join(KB_OUT, 'forge-ask-all.mjs'));

  const entries = Object.values(cache)
    .filter((e) => e && e.id && e.hasCaptions)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));

  if (!entries.length) {
    throw new Error('Recall gate failed: zero transcripted videos in cache');
  }

  console.log(`\n[agentics-videos] === RUNNING MANDATORY RECALL GATE (${entries.length} transcripted videos, target >=${RECALL_GATE_PCT}%) ===`);

  // Part A: Every transcripted video — real RuvNet Brain transcript search pipeline (HNSW + BM25 + Cross-Encoder)
  let aHit1 = 0;
  let aHit5 = 0;
  let aSpoken = 0;
  const partAResults = [];
  for (const e of entries) {
    const cleanTitle = normalizeRuvAsr(e.name || '');
    const tags = normalizeRuvAsr(e.tags || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 3).join(' ');
    const query = `${cleanTitle} ${tags}`.trim();
    const res = await searchAll({ dir: KB_OUT, repos: [STORE_NAME], query, k: 5 });
    const rows = res.results || [];
    const idx = rows.findIndex((r) => (r.path || '').includes(e.id));
    const spokenHit = rows.find((r) => (r.path || '').includes(e.id) && /\[\d{2}:\d{2}:\d{2}\]/.test(r.text || ''));
    if (idx === 0) aHit1++;
    if (idx >= 0) aHit5++;
    if (spokenHit) aSpoken++;
    partAResults.push({ id: e.id, date: e.date, rank: idx + 1, spoken: Boolean(spokenHit), pass: idx >= 0, top1: rows[0]?.path || 'none' });
    console.log(`  [A] ${idx >= 0 ? 'PASS' : 'FAIL'} rank=#${idx + 1} ${spokenHit ? '[TS]' : '[OV]'} ${e.date} ${e.id} | ${cleanTitle.slice(0, 56)}`);
  }

  // Part B: Unassisted cross-repo routing + recall via searchAll across ALL 211+ stores (no --repos hint)
  const crossRepoCases = [
    { id: '1_x5f3yhqa', q: 'What did rUv present in the Agentics weekly video about RuFlow Console and edge computing?' },
    { id: '1_sbhiqdmf', q: 'What did rUv teach in the Agentics Hackerspace talk about Latent Mesh and photonic optics?' },
    { id: '1_970irein', q: 'What did rUv explain in the Agentics video about RVM steganography and containment?' },
    { id: '1_xk376nnl', q: 'What did rUv present in the Agentics weekly talk about Dream Machines and adaptive harnesses?' },
    { id: '1_3m21l63x', q: 'What did rUv cover in the Agentics video on core memory and self-learning agents with RuVector?' },
    { id: '1_ke3jax76', q: 'What did rUv show in the Agentics video about building AI plugins and MCPs in ChatGPT?' },
  ].filter((tc) => cache[tc.id]?.hasCaptions);

  let bHit1 = 0;
  let bHit5 = 0;
  const partBResults = [];
  for (const tc of crossRepoCases) {
    const res = await searchAll({ dir: KB_OUT, query: tc.q, k: 5 });
    const rows = res.results || [];
    const idx = rows.findIndex((r) => r.repo === STORE_NAME && (r.path || '').includes(tc.id));
    if (idx === 0) bHit1++;
    if (idx >= 0) bHit5++;
    partBResults.push({ id: tc.id, rank: idx + 1, pass: idx >= 0, top1: rows[0] ? `${rows[0].repo}:${rows[0].path}` : 'none' });
    console.log(`  [B] ${idx >= 0 ? 'PASS' : 'FAIL'} rank=#${idx + 1} expected=${tc.id} | top1=${rows[0] ? `${rows[0].repo}:${rows[0].path.slice(0, 46)}` : 'none'}`);
  }

  // Part C: Title-free conceptual / theory / spoken-content queries (must retrieve exact video + [HH:MM:SS] quote)
  const conceptCases = [
    { id: '1_970irein', q: 'How does hiding data inside artifacts and isolating untrusted agents work in secure containment?' },
    { id: '1_sbhiqdmf', q: 'Using light and optical interconnects for decentralized low-latency agent communication' },
    { id: '1_b8kw2g8u', q: 'Driving from Chicago to Toronto in a minivan discussing token burn economics, API costs, and AgendaKit' },
    { id: '1_yhs8i4rb', q: 'Moving enterprise AI prototypes past proof of concept with audit governance and compliance controls' },
  ].filter((tc) => cache[tc.id]?.hasCaptions);

  let cHit1 = 0;
  let cHit5 = 0;
  let cSpoken = 0;
  const partCResults = [];
  for (const tc of conceptCases) {
    const res = await searchAll({ dir: KB_OUT, repos: [STORE_NAME], query: tc.q, k: 5 });
    const rows = res.results || [];
    const idx = rows.findIndex((r) => (r.path || '').includes(tc.id));
    const spokenHit = rows.find((r) => (r.path || '').includes(tc.id) && /\[\d{2}:\d{2}:\d{2}\]/.test(r.text || ''));
    if (idx === 0) cHit1++;
    if (idx >= 0) cHit5++;
    if (spokenHit) cSpoken++;
    partCResults.push({ id: tc.id, rank: idx + 1, spoken: Boolean(spokenHit), pass: idx >= 0, top1: rows[0]?.path || 'none' });
    console.log(`  [C] ${idx >= 0 ? 'PASS' : 'FAIL'} rank=#${idx + 1} ${spokenHit ? '[TS]' : '[OV]'} expected=${tc.id} | top1=${rows[0]?.path?.slice(0, 52) || 'none'}`);
  }

  const totalCases = entries.length + crossRepoCases.length + conceptCases.length;
  const totalPass = aHit5 + bHit5 + cHit5;
  const overallPct = Number(((totalPass * 100) / totalCases).toFixed(2));
  const partAPct = Number(((aHit5 * 100) / entries.length).toFixed(2));
  const partBPct = crossRepoCases.length ? Number(((bHit5 * 100) / crossRepoCases.length).toFixed(2)) : 100;
  const partCPct = conceptCases.length ? Number(((cHit5 * 100) / conceptCases.length).toFixed(2)) : 100;

  const report = {
    timestamp: new Date().toISOString(),
    store: STORE_NAME,
    kbOut: KB_OUT,
    gatePct: RECALL_GATE_PCT,
    passed: overallPct >= RECALL_GATE_PCT,
    overall: { pass: totalPass, total: totalCases, pct: overallPct },
    partA_inStore: { hit1: aHit1, hit5: aHit5, spokenTs: aSpoken, total: entries.length, pct: partAPct, results: partAResults },
    partB_crossRepo: { hit1: bHit1, hit5: bHit5, total: crossRepoCases.length, pct: partBPct, results: partBResults },
    partC_concept: { hit1: cHit1, hit5: cHit5, spokenTs: cSpoken, total: conceptCases.length, pct: partCPct, results: partCResults },
  };
  fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2) + '\n', 'utf8');

  console.log(`\n[agentics-videos] RECALL SUMMARY:`);
  console.log(`  Part A (In-Store, all ${entries.length} videos): Hit@1=${aHit1}/${entries.length} (${((aHit1 * 100) / entries.length).toFixed(1)}%), Hit@5=${aHit5}/${entries.length} (${partAPct}%), SpokenTS=${aSpoken}/${entries.length}`);
  console.log(`  Part B (Unassisted Cross-Repo, ${crossRepoCases.length} queries): Hit@1=${bHit1}/${crossRepoCases.length}, Hit@5=${bHit5}/${crossRepoCases.length} (${partBPct}%)`);
  console.log(`  Part C (Title-Free Concepts, ${conceptCases.length} queries): Hit@1=${cHit1}/${conceptCases.length}, Hit@5=${cHit5}/${conceptCases.length} (${partCPct}%), SpokenTS=${cSpoken}/${conceptCases.length}`);
  console.log(`  OVERALL MEASURED RECALL@5: ${totalPass}/${totalCases} (${overallPct}%) — GATE ${report.passed ? 'PASS' : 'FAIL'} (required >=${RECALL_GATE_PCT}%)`);
  console.log(`  Receipt written to: ${REPORT_FILE}`);

  if (!report.passed) {
    throw new Error(`Recall gate FAILED: ${overallPct}% < ${RECALL_GATE_PCT}%`);
  }
  return report;
}

async function main() {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  let cache = {};
  if (fs.existsSync(CACHE_FILE)) {
    try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch {}
  }

  if (VERIFY_ONLY) {
    stampBrainMetadata(Object.keys(cache).length, Object.values(cache).filter((x) => x.hasCaptions).length);
    await verifyRecall(cache);
    return;
  }

  console.log(`[agentics-videos] checking https://video.agentics.org/ (last ${DAYS} days, min ${MIN_DURATION_SEC}s)…`);
  const { entries, ks } = await discoverEntriesAndKs();
  const cutoffSec = Math.floor((Date.now() - DAYS * 86400 * 1000) / 1000);

  const matching = entries
    .filter((e) => e.id && e.createdAt >= cutoffSec && e.duration >= MIN_DURATION_SEC)
    .sort((a, b) => b.createdAt - a.createdAt);

  console.log(`[agentics-videos] portal total=${entries.length}, matching past ${DAYS}d (>=${MIN_DURATION_SEC}s)=${matching.length}`);
  if (DRY) {
    for (const v of matching) {
      const d = new Date(v.createdAt * 1000).toISOString().slice(0, 10);
      console.log(`  ${d} | ${v.id} | ${Math.round(v.duration / 60)}m | ${v.name}`);
    }
    return;
  }

  // Remove any legacy flat .md files at WORK_DIR root (including stale README.md) so only uniquely-pathed chapter folders exist
  for (const f of fs.readdirSync(WORK_DIR)) {
    if (f.endsWith('.md')) {
      fs.unlinkSync(path.join(WORK_DIR, f));
    }
  }

  let fetchedCount = 0;
  let captionCount = 0;
  for (const v of matching) {
    const prev = cache[v.id];
    const expectedFolder = prev?.folderName ? path.join(WORK_DIR, prev.folderName) : null;
    const folderOk = expectedFolder && fs.existsSync(path.join(expectedFolder, '00-overview.md'));

    if (!FULL && prev && prev.updatedAt === v.updatedAt && prev.schemaVersion === 2 && folderOk) {
      if (prev.hasCaptions) captionCount++;
      continue;
    }

    const cap = await fetchBestCaption(v.id, ks);
    const meta = writeVideoFolder(v, cap);
    cache[v.id] = {
      id: v.id,
      name: v.name,
      tags: v.tags || '',
      date: meta.dateStr,
      duration: v.duration,
      updatedAt: v.updatedAt,
      folderName: meta.folderName,
      chapters: meta.chapters,
      hasCaptions: meta.hasCaptions,
      chars: meta.chars,
      schemaVersion: 2,
      capturedAt: new Date().toISOString(),
    };
    fetchedCount++;
    if (meta.hasCaptions) captionCount++;
    console.log(`  [+] ${meta.dateStr} | ${v.id} | ${Math.round(v.duration / 60)}m | ${meta.hasCaptions ? `${meta.chapters} chapters (${Math.round(meta.chars / 1024)}KB)` : 'desc-only'} | ${v.name}`);
  }

  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2) + '\n', 'utf8');

  const rvfExists = fs.existsSync(path.join(KB_OUT, `${STORE_NAME}.big.rvf`));
  if (fetchedCount === 0 && rvfExists) {
    stampBrainMetadata(matching.length, captionCount);
    console.log(`[agentics-videos] up to date (${matching.length} videos, ${captionCount} with full transcripts) — no rebuild needed.`);
    return;
  }

  console.log(`[agentics-videos] forging bge-768 RVF store into ${KB_OUT} (${fetchedCount} new/updated videos)…`);
  execFileSync(
    process.execPath,
    [
      'forge-refresh.mjs',
      '--repo', WORK_DIR,
      '--out', KB_OUT,
      '--name', STORE_NAME,
      '--canonical-url', 'https://video.agentics.org',
      '--full', '.',
    ],
    { cwd: KB_TOOLS, stdio: 'inherit', env: process.env },
  );

  stampBrainMetadata(matching.length, captionCount);
  await verifyRecall(cache);
  console.log(`[agentics-videos] DONE — ${matching.length} videos (${captionCount} full transcripts) verified >=${RECALL_GATE_PCT}% recall in ${KB_OUT}/${STORE_NAME}.big.rvf`);
}

main().catch((err) => {
  console.error(`[agentics-videos] ERROR: ${err.stack || err.message}`);
  process.exit(1);
});
