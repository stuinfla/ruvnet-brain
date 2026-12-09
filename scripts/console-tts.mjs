/* Natural voice synthesis for RuvNet Brain Console (ElevenLabs primary + graceful browser fallback).
 * Reads ELEVENLABS_API_KEY server-side only (process.env or ~/.claude/secrets.env); never exposes keys.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const VOICE_PRESETS = {
  george: { id: 'JBFqnCBsd6RMkjVDRZzb', name: 'George (Warm Narrator)' },
  brian: { id: 'nPczCjzI2devNBz1zQrb', name: 'Brian (Natural American)' },
  rachel: { id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel (Clear Conversational)' },
};

const MAX_CACHE_ENTRIES = 24;
const MAX_CACHE_BYTES = 12 * 1024 * 1024;
const MAX_SPOKEN_CHARS = 1400;

const ttsCache = new Map();
let ttsCacheBytes = 0;

function parseSecretsFile(secretsPath) {
  const out = {};
  try {
    if (!fs.existsSync(secretsPath)) return out;
    const raw = fs.readFileSync(secretsPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const m = trimmed.match(/^(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (!m) continue;
      let val = m[2].trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (val) out[m[1]] = val;
    }
  } catch {
    // Ignore unreadable secrets file; fall back to browser voice.
  }
  return out;
}

export function resolveElevenLabsConfig({ env = process.env, home = os.homedir(), voice = 'george' } = {}) {
  const secrets = (!env.ELEVENLABS_API_KEY || !env.STUART_ELEVENLABS_VOICE_ID)
    ? parseSecretsFile(path.join(home || os.homedir(), '.claude', 'secrets.env'))
    : {};
  const apiKey = String(env.ELEVENLABS_API_KEY || secrets.ELEVENLABS_API_KEY || '').trim();
  const key = String(voice || 'george').trim().toLowerCase();

  let voiceId = VOICE_PRESETS.george.id;
  let voiceName = VOICE_PRESETS.george.name;
  if (key === 'stuart' && (env.STUART_ELEVENLABS_VOICE_ID || secrets.STUART_ELEVENLABS_VOICE_ID)) {
    voiceId = String(env.STUART_ELEVENLABS_VOICE_ID || secrets.STUART_ELEVENLABS_VOICE_ID).trim();
    voiceName = 'Stuart (Cloned)';
  } else if (VOICE_PRESETS[key]) {
    voiceId = VOICE_PRESETS[key].id;
    voiceName = VOICE_PRESETS[key].name;
  } else if (env.CONSOLE_TTS_VOICE_ID) {
    voiceId = String(env.CONSOLE_TTS_VOICE_ID).trim();
    voiceName = 'Custom ElevenLabs';
  }

  const modelId = String(env.CONSOLE_TTS_MODEL_ID || 'eleven_turbo_v2_5').trim();
  return { configured: Boolean(apiKey), apiKey, voiceId, voiceName, modelId };
}

export function getTtsStatus({ env = process.env, home = os.homedir() } = {}) {
  const cfg = resolveElevenLabsConfig({ env, home });
  const secrets = (!env.STUART_ELEVENLABS_VOICE_ID)
    ? parseSecretsFile(path.join(home || os.homedir(), '.claude', 'secrets.env'))
    : {};
  const hasStuart = Boolean(String(env.STUART_ELEVENLABS_VOICE_ID || secrets.STUART_ELEVENLABS_VOICE_ID || '').trim());
  const voices = hasStuart ? [...Object.keys(VOICE_PRESETS), 'stuart'] : Object.keys(VOICE_PRESETS);
  const voiceLabels = Object.fromEntries(Object.entries(VOICE_PRESETS).map(([k, v]) => [k, v.name]));
  if (hasStuart) voiceLabels.stuart = 'Stuart (Cloned)';
  return {
    ok: true,
    provider: cfg.configured ? 'elevenlabs' : 'browser',
    voiceName: cfg.configured ? cfg.voiceName : 'Browser Natural Voice',
    voices,
    voiceLabels,
  };
}

export function cleanTextForSpeech(raw) {
  let s = String(raw || '');
  // Strip fenced code blocks and raw URLs so the voice speaks natural English.
  s = s.replace(/```[\s\S]*?```/g, ' ');
  s = s.replace(/`([^`]+)`/g, '$1');
  s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  s = s.replace(/https?:\/\/\S+/g, '');
  s = s.replace(/[*#_~>|]+/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();

  // Natural pronunciation hints for RuvNet ecosystem terms.
  const replacements = [
    [/\bRuvNet\b/gi, 'Ruv-Net'],
    [/\bRuflo\b/gi, 'Roo-flow'],
    [/\bRuVector\b/gi, 'Roo-Vector'],
    [/\bAgentDB\b/gi, 'Agent D B'],
    [/\bMetaHarness\b/gi, 'Meta-Harness'],
    [/\bEWC\+\+/g, 'E W C plus plus'],
    [/\bRVF\b/g, 'R V F'],
    [/\bHNSW\b/g, 'H N S W'],
    [/\bMCP\b/g, 'M C P'],
    [/\bCLIs\b/g, 'C L Is'],
    [/\bCLI\b/g, 'C L I'],
    [/\bRSI\b/g, 'R S I'],
    [/\bSONA\b/g, 'Sona'],
    [/\bAIMDS\b/g, 'A I M D S'],
    [/\b<0\.05\s*ms\b/gi, 'under zero point zero five milliseconds'],
  ];
  for (const [re, rep] of replacements) s = s.replace(re, rep);

  if (s.length > MAX_SPOKEN_CHARS) {
    const slice = s.slice(0, MAX_SPOKEN_CHARS);
    const lastStop = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
    s = lastStop > 200 ? slice.slice(0, lastStop + 1) : `${slice.trim()}…`;
  }
  return s.trim();
}

function cachePut(cacheKey, buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length > MAX_CACHE_BYTES / 2) return;
  if (ttsCache.has(cacheKey)) {
    ttsCacheBytes -= ttsCache.get(cacheKey).length;
    ttsCache.delete(cacheKey);
  }
  while (ttsCache.size >= MAX_CACHE_ENTRIES || ttsCacheBytes + buf.length > MAX_CACHE_BYTES) {
    const oldest = ttsCache.keys().next().value;
    if (oldest === undefined) break;
    ttsCacheBytes -= ttsCache.get(oldest).length;
    ttsCache.delete(oldest);
  }
  ttsCache.set(cacheKey, buf);
  ttsCacheBytes += buf.length;
}

export async function synthesizeConsoleSpeech({
  text,
  voice = 'george',
  env = process.env,
  home = os.homedir(),
  fetchImpl = globalThis.fetch,
} = {}) {
  const cleaned = cleanTextForSpeech(text);
  if (!cleaned) {
    return { ok: false, fallback: 'browser', provider: 'browser', reason: 'Empty text' };
  }
  const cfg = resolveElevenLabsConfig({ env, home, voice });
  if (!cfg.configured || typeof fetchImpl !== 'function') {
    return { ok: false, fallback: 'browser', provider: 'browser', reason: 'ElevenLabs API key not configured' };
  }

  const cacheKey = `${cfg.voiceId}:${cfg.modelId}:${cleaned}`;
  const cached = ttsCache.get(cacheKey);
  if (cached) {
    return {
      ok: true,
      audio: cached,
      contentType: 'audio/mpeg',
      provider: 'elevenlabs',
      voiceName: cfg.voiceName,
      cached: true,
    };
  }

  try {
    const res = await fetchImpl(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(cfg.voiceId)}`, {
      method: 'POST',
      headers: {
        'xi-api-key': cfg.apiKey,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify({
        text: cleaned,
        model_id: cfg.modelId,
        voice_settings: {
          stability: 0.48,
          similarity_boost: 0.78,
          style: 0.12,
          use_speaker_boost: true,
        },
      }),
      signal: AbortSignal.timeout(12000),
    });

    if (!res.ok) {
      return {
        ok: false,
        fallback: 'browser',
        provider: 'browser',
        reason: `ElevenLabs HTTP ${res.status}`,
      };
    }
    const arr = await res.arrayBuffer();
    const audio = Buffer.from(arr);
    if (audio.length < 128) {
      return { ok: false, fallback: 'browser', provider: 'browser', reason: 'Empty audio response' };
    }
    cachePut(cacheKey, audio);
    return {
      ok: true,
      audio,
      contentType: 'audio/mpeg',
      provider: 'elevenlabs',
      voiceName: cfg.voiceName,
      cached: false,
    };
  } catch (err) {
    return {
      ok: false,
      fallback: 'browser',
      provider: 'browser',
      reason: err?.name === 'TimeoutError' ? 'ElevenLabs request timed out' : (err?.message || 'TTS request failed'),
    };
  }
}
