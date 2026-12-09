#!/usr/bin/env node
/**
 * Deterministic Ed25519-signed corpus manifest producer for Hetzner Cloud hosted MCP (v5.5).
 * Pure Node.js ESM — zero external npm dependencies.
 *
 * Security invariants:
 *   1. Computes exact SHA-256 of the corpus ZIP via chunked streaming read.
 *   2. Fail-closed private-store fence: unions kb/PRIVATE-STORES.json, DEFAULT_PRIVATE_STORES,
 *      caller-supplied privateStores, and corpus-pull private patterns. Throws loudly if ANY
 *      fenced/private store is discovered inside the public bundle staging directory.
 *   3. Produces deterministic JSON (`corpus-manifest.json`) and raw detached Ed25519 signature
 *      (`corpus-manifest.json.sig`) verified by `verifySignedManifest()` in infra/hetzner/corpus-pull.mjs.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDirectInvocation } from '../plugin/scripts/entrypoint.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PRIVATE_STORES_FILE = path.join(REPO_ROOT, 'kb', 'PRIVATE-STORES.json');

const DEFAULT_PRIVATE_STORES = Object.freeze([
  'cognitum-api',
  'cognitum-platform-docs',
  'cognitum-seed',
  'cognitum-spoton',
  'cognitum-trader',
  'cognitum-trader-jackishim',
  'cognitum-v0-appliance',
  'ruv-meetings',
]);

const PRIVATE_STORE_PATTERNS = [
  /^private[-_]/i,
  /[-_]private$/i,
  /^ruv-meetings$/i,
  /^cognitum-(?:api|platform-docs|seed|spoton|trader|v0-appliance)(?:$|[-_])/i,
];

function findPrivateStoreViolations(manifestOrStores, options = {}) {
  const listedStores = Array.isArray(manifestOrStores)
    ? manifestOrStores
    : (Array.isArray(manifestOrStores?.publicStores) ? manifestOrStores.publicStores : []);
  const privateStores = Array.isArray(options)
    ? options
    : (options?.privateStores || DEFAULT_PRIVATE_STORES);
  const fenceSet = new Set(Array.from(privateStores || []).map((s) => String(s).trim().toLowerCase()));
  const violations = [];
  for (const rawName of listedStores) {
    const name = String(rawName).trim();
    if (fenceSet.has(name.toLowerCase())) {
      violations.push(`fenced-private-store:${name}`);
      continue;
    }
    if (PRIVATE_STORE_PATTERNS.some((re) => re.test(name))) {
      violations.push(`private-pattern-match:${name}`);
    }
  }
  return violations;
}

export function verifySignedManifest(manifestBytes, signatureBytes, publicKeyPem) {
  if (!manifestBytes || !signatureBytes || !publicKeyPem) {
    return { valid: false, error: 'missing-verification-input' };
  }
  const rawBuf = Buffer.isBuffer(manifestBytes)
    ? manifestBytes
    : Buffer.from(manifestBytes, typeof manifestBytes === 'string' ? 'utf8' : undefined);
  const sigBuf = Buffer.isBuffer(signatureBytes)
    ? signatureBytes
    : signatureBytes instanceof Uint8Array
      ? Buffer.from(signatureBytes)
      : typeof signatureBytes === 'string'
        ? Buffer.from(signatureBytes.trim(), 'base64')
        : null;
  if (!sigBuf) return { valid: false, error: 'invalid-signature-type' };
  let verified = false;
  try { verified = crypto.verify(null, rawBuf, publicKeyPem, sigBuf); } catch (err) {
    return { valid: false, error: `crypto-verify-error:${err.message}` };
  }
  if (!verified) return { valid: false, error: 'invalid-ed25519-signature' };
  let manifest;
  try { manifest = JSON.parse(rawBuf.toString('utf8')); } catch (err) {
    return { valid: false, error: `invalid-manifest-json:${err.message}` };
  }
  if (!manifest || typeof manifest !== 'object') return { valid: false, error: 'manifest-not-object' };
  if (typeof manifest.tag !== 'string' || !manifest.tag.trim()) return { valid: false, error: 'missing-manifest-tag' };
  if (!Number.isInteger(manifest.gen) || manifest.gen < 1) return { valid: false, error: 'invalid-manifest-gen' };
  if (typeof manifest.zipSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(manifest.zipSha256)) return { valid: false, error: 'invalid-manifest-zipSha256' };
  if (typeof manifest.builtAt !== 'string' || !Number.isFinite(Date.parse(manifest.builtAt))) return { valid: false, error: 'invalid-manifest-builtAt' };
  if (!Array.isArray(manifest.publicStores)) return { valid: false, error: 'invalid-manifest-publicStores' };
  return { valid: true, manifest };
}

/**
 * Load and validate the fail-closed private-store fence set (lowercased store names).
 */
export function loadPrivateStoreFence({
  privateStores = [],
  privateStoresFile = DEFAULT_PRIVATE_STORES_FILE,
} = {}) {
  if (!fs.existsSync(privateStoresFile)) {
    throw new Error(
      `Private-store fence missing (${privateStoresFile}). Refusing to build corpus manifest without a verified fence.`,
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(privateStoresFile, 'utf8'));
  } catch (err) {
    throw new Error(
      `Private-store fence unreadable/corrupt (${privateStoresFile}): ${err.message}. Refusing to build corpus manifest.`,
    );
  }

  if (!parsed || !Array.isArray(parsed.privateStores)) {
    throw new Error(
      `Private-store fence (${privateStoresFile}) missing valid "privateStores" array. Refusing to build corpus manifest.`,
    );
  }

  const fence = new Set();
  for (const name of DEFAULT_PRIVATE_STORES) {
    fence.add(String(name).trim().toLowerCase());
  }
  for (const name of parsed.privateStores) {
    fence.add(String(name).trim().toLowerCase());
  }
  if (Array.isArray(privateStores)) {
    for (const name of privateStores) {
      fence.add(String(name).trim().toLowerCase());
    }
  }
  return fence;
}

/**
 * Compute lowercase hex SHA-256 of a file using chunked synchronous reads (handles multi-GB archives).
 */
export function computeFileSha256(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    throw new Error('zipPath must be a non-empty file path');
  }
  if (!fs.existsSync(filePath)) {
    throw new Error(`Corpus archive not found: ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    throw new Error(`Corpus archive path is not a regular file: ${filePath}`);
  }

  const hash = crypto.createHash('sha256');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(filePath, 'r');
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function extractStoreName(filename) {
  if (filename.endsWith('.big.rvf')) return filename.slice(0, -'.big.rvf'.length);
  if (filename.endsWith('.mini.rvf')) return filename.slice(0, -'.mini.rvf'.length);
  if (filename.endsWith('.rvf')) return filename.slice(0, -'.rvf'.length);
  return null;
}

/**
 * Discover RVF store names in `kbDir` and fail loudly if any private/fenced store is present.
 */
function discoverPublicStores(kbDir, fenceSet) {
  if (!kbDir || typeof kbDir !== 'string') {
    throw new Error('kbDir must be a non-empty directory path');
  }
  if (!fs.existsSync(kbDir) || !fs.statSync(kbDir).isDirectory()) {
    throw new Error(`kbDir does not exist or is not a directory: ${kbDir}`);
  }

  const entries = fs.readdirSync(kbDir, { withFileTypes: true });
  const storeSet = new Set();
  const privateHits = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const storeName = extractStoreName(entry.name);
    if (!storeName) continue;

    const lower = storeName.toLowerCase();
    if (fenceSet.has(lower)) {
      privateHits.push(`${storeName} (${entry.name})`);
      continue;
    }
    storeSet.add(storeName);
  }

  if (privateHits.length > 0) {
    throw new Error(
      `Refusing to build corpus manifest: private/fenced store(s) detected in public staging directory ${kbDir}: ${privateHits.sort().join(', ')}`,
    );
  }

  const publicStores = [...storeSet].sort();
  if (publicStores.length === 0) {
    throw new Error(
      `Refusing to build corpus manifest: no public .rvf stores found in ${kbDir}`,
    );
  }

  // Cross-check against corpus-pull's own pattern/fence validator to guarantee consumer acceptance.
  const violations = findPrivateStoreViolations(
    { publicStores },
    { privateStores: [...fenceSet] },
  );
  if (violations.length > 0) {
    throw new Error(
      `Refusing to build corpus manifest: private-store fence violations in ${kbDir}: ${violations.join(', ')}`,
    );
  }

  return publicStores;
}

/**
 * Discover RVF store names directly inside a corpus ZIP archive (`unzip -Z1`) without extracting.
 * Applies the exact same fail-closed private-store fence as `discoverPublicStores`.
 */
export function discoverPublicStoresFromZip(zipPath, fenceSet) {
  if (!zipPath || typeof zipPath !== 'string' || !fs.existsSync(zipPath)) {
    throw new Error(`Corpus archive not found: ${zipPath}`);
  }
  const listing = execFileSync('unzip', ['-Z1', zipPath], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const storeSet = new Set();
  const privateHits = [];
  for (const rawLine of listing.split(/\r?\n/)) {
    const entry = rawLine.trim();
    if (!entry || entry.endsWith('/')) continue;
    const base = path.posix.basename(entry);
    const storeName = extractStoreName(base);
    if (!storeName) continue;
    const lower = storeName.toLowerCase();
    if (fenceSet.has(lower)) {
      privateHits.push(`${storeName} (${base})`);
      continue;
    }
    storeSet.add(storeName);
  }
  if (privateHits.length > 0) {
    throw new Error(
      `Refusing to build corpus manifest: private/fenced store(s) detected in archive ${zipPath}: ${privateHits.sort().join(', ')}`,
    );
  }
  const publicStores = [...storeSet].sort();
  if (publicStores.length === 0) {
    throw new Error(
      `Refusing to build corpus manifest: no public .rvf stores found in archive ${zipPath}`,
    );
  }
  const violations = findPrivateStoreViolations(
    { publicStores },
    { privateStores: [...fenceSet] },
  );
  if (violations.length > 0) {
    throw new Error(
      `Refusing to build corpus manifest: private-store fence violations in archive ${zipPath}: ${violations.join(', ')}`,
    );
  }
  return publicStores;
}

/**
 * Build a deterministic corpus manifest object for signing.
 */
export function buildCorpusManifest({
  tag,
  gen = undefined,
  zipPath,
  kbDir = '',
  builtAt = new Date().toISOString(),
  privateStores = [],
  privateStoresFile = DEFAULT_PRIVATE_STORES_FILE,
  zipUrl = undefined,
} = {}) {
  if (typeof tag !== 'string' || !tag.trim()) {
    throw new Error('tag must be a non-empty string');
  }
  if (typeof builtAt !== 'string' || !Number.isFinite(Date.parse(builtAt))) {
    throw new Error(`builtAt must be a valid ISO timestamp string (got ${String(builtAt)})`);
  }
  const resolvedGen = (gen === undefined || gen === null || Number.isNaN(gen))
    ? Math.max(1, Math.floor(Date.parse(builtAt) / 1000))
    : gen;
  if (!Number.isInteger(resolvedGen) || resolvedGen < 1) {
    throw new Error(`gen must be a positive integer (got ${String(gen)})`);
  }

  const fenceSet = loadPrivateStoreFence({ privateStores, privateStoresFile });
  const publicStores = kbDir
    ? discoverPublicStores(kbDir, fenceSet)
    : discoverPublicStoresFromZip(zipPath, fenceSet);
  const zipSha256 = computeFileSha256(zipPath);

  const manifest = {
    schemaVersion: 1,
    tag: tag.trim(),
    gen: resolvedGen,
    zipSha256,
    ...(zipUrl ? { zipUrl: String(zipUrl) } : {}),
    builtAt,
    publicStores,
  };

  return manifest;
}

/**
 * Serialize a manifest object into deterministic UTF-8 JSON bytes.
 */
export function serializeCorpusManifest(manifest) {
  return Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

/**
 * Produce a detached raw Ed25519 signature over raw manifest bytes.
 */
export function signCorpusManifest(manifestBytes, privateKeyPem) {
  if (manifestBytes === null || manifestBytes === undefined) {
    throw new Error('manifestBytes is required for signing');
  }
  if (!privateKeyPem) {
    throw new Error('privateKeyPem is required for Ed25519 signing');
  }

  let rawBuf;
  if (Buffer.isBuffer(manifestBytes)) {
    rawBuf = manifestBytes;
  } else if (manifestBytes instanceof Uint8Array) {
    rawBuf = Buffer.from(manifestBytes);
  } else if (typeof manifestBytes === 'string') {
    rawBuf = Buffer.from(manifestBytes, 'utf8');
  } else {
    throw new Error('manifestBytes must be a Buffer, Uint8Array, or UTF-8 string');
  }

  return crypto.sign(null, rawBuf, privateKeyPem);
}

function writeFileAtomic(filePath, contentBuffer) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, contentBuffer);
  fs.renameSync(tmpPath, filePath);
}

function resolvePrivateKeyPem({ privateKeyPem, keyFile, keyEnv } = {}) {
  if (privateKeyPem) return privateKeyPem;
  if (keyFile) {
    if (!fs.existsSync(keyFile)) {
      throw new Error(`Ed25519 private key file not found: ${keyFile}`);
    }
    return fs.readFileSync(keyFile, 'utf8');
  }
  if (keyEnv) {
    const raw = process.env[keyEnv];
    if (!raw || !raw.trim()) {
      throw new Error(`Ed25519 private key env var ${keyEnv} is empty or unset`);
    }
    return raw.includes('\\n') && !raw.includes('\n') ? raw.replace(/\\n/g, '\n') : raw;
  }
  throw new Error('Ed25519 signing key required: supply privateKeyPem, --key-file, or --key-env');
}

/**
 * Build, sign, and atomically write `corpus-manifest.json` and `corpus-manifest.json.sig`.
 */
export function writeSignedCorpusManifest({
  tag,
  gen,
  zipPath,
  kbDir,
  outDir,
  builtAt = new Date().toISOString(),
  privateStores = [],
  privateStoresFile = DEFAULT_PRIVATE_STORES_FILE,
  zipUrl = undefined,
  privateKeyPem = undefined,
  keyFile = undefined,
  keyEnv = undefined,
} = {}) {
  if (!outDir || typeof outDir !== 'string') {
    throw new Error('outDir must be a non-empty directory path');
  }

  const resolvedKey = resolvePrivateKeyPem({ privateKeyPem, keyFile, keyEnv });
  const manifest = buildCorpusManifest({
    tag,
    gen,
    zipPath,
    kbDir,
    builtAt,
    privateStores,
    privateStoresFile,
    zipUrl,
  });
  const manifestBytes = serializeCorpusManifest(manifest);
  const signatureBytes = signCorpusManifest(manifestBytes, resolvedKey);

  fs.mkdirSync(outDir, { recursive: true });
  const manifestPath = path.join(outDir, 'corpus-manifest.json');
  const signaturePath = path.join(outDir, 'corpus-manifest.json.sig');

  writeFileAtomic(manifestPath, manifestBytes);
  writeFileAtomic(signaturePath, signatureBytes);

  return {
    manifest,
    manifestPath,
    signaturePath,
    manifestBytes,
    signatureBytes,
  };
}

function parseCliArgs(argv) {
  const args = {
    tag: '',
    gen: NaN,
    zipPath: '',
    kbDir: '',
    outDir: '',
    keyFile: undefined,
    keyEnv: undefined,
    builtAt: undefined,
    zipUrl: undefined,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--tag' && argv[i + 1]) args.tag = argv[++i];
    else if (flag === '--gen' && argv[i + 1]) args.gen = Number.parseInt(argv[++i], 10);
    else if (flag === '--zip' && argv[i + 1]) args.zipPath = argv[++i];
    else if (flag === '--kb-dir' && argv[i + 1]) args.kbDir = argv[++i];
    else if (flag === '--out-dir' && argv[i + 1]) args.outDir = argv[++i];
    else if (flag === '--key-file' && argv[i + 1]) args.keyFile = argv[++i];
    else if (flag === '--key-env' && argv[i + 1]) args.keyEnv = argv[++i];
    else if (flag === '--built-at' && argv[i + 1]) args.builtAt = argv[++i];
    else if (flag === '--zip-url' && argv[i + 1]) args.zipUrl = argv[++i];
  }

  return args;
}

function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.tag || !opts.zipPath || !opts.outDir) {
    console.error(
      'Usage: node scripts/build-corpus-manifest.mjs --tag <tag> [--gen <n>] --zip <path> [--kb-dir <dir>] --out-dir <dir> [--zip-url <url>] [--built-at <iso>] [--key-file <pem> | --key-env <ENV>]',
    );
    process.exit(2);
  }
  if (!opts.keyFile && !opts.keyEnv) {
    console.error('ERROR: must specify either --key-file <pem> or --key-env <ENV>');
    process.exit(2);
  }

  const result = writeSignedCorpusManifest({
    tag: opts.tag,
    gen: Number.isInteger(opts.gen) ? opts.gen : undefined,
    zipPath: opts.zipPath,
    kbDir: opts.kbDir || undefined,
    outDir: opts.outDir,
    builtAt: opts.builtAt,
    zipUrl: opts.zipUrl,
    keyFile: opts.keyFile,
    keyEnv: opts.keyEnv,
  });

  console.log(
    JSON.stringify(
      {
        manifestPath: result.manifestPath,
        signaturePath: result.signaturePath,
        tag: result.manifest.tag,
        gen: result.manifest.gen,
        zipSha256: result.manifest.zipSha256,
        publicStoreCount: result.manifest.publicStores.length,
      },
      null,
      2,
    ),
  );
}

if (isDirectInvocation(import.meta.url)) {
  try {
    runCli();
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
}
