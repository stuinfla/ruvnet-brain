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
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PRIVATE_STORES,
  findPrivateStoreViolations,
} from '../infra/hetzner/corpus-pull.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PRIVATE_STORES_FILE = path.join(REPO_ROOT, 'kb', 'PRIVATE-STORES.json');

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
 * Build a deterministic corpus manifest object for signing.
 */
export function buildCorpusManifest({
  tag,
  gen,
  zipPath,
  kbDir,
  builtAt = new Date().toISOString(),
  privateStores = [],
  privateStoresFile = DEFAULT_PRIVATE_STORES_FILE,
  zipUrl = undefined,
} = {}) {
  if (typeof tag !== 'string' || !tag.trim()) {
    throw new Error('tag must be a non-empty string');
  }
  if (!Number.isInteger(gen) || gen < 1) {
    throw new Error(`gen must be a positive integer (got ${String(gen)})`);
  }
  if (typeof builtAt !== 'string' || !Number.isFinite(Date.parse(builtAt))) {
    throw new Error(`builtAt must be a valid ISO timestamp string (got ${String(builtAt)})`);
  }

  const fenceSet = loadPrivateStoreFence({ privateStores, privateStoresFile });
  const publicStores = discoverPublicStores(kbDir, fenceSet);
  const zipSha256 = computeFileSha256(zipPath);

  const manifest = {
    schemaVersion: 1,
    tag: tag.trim(),
    gen,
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
  if (!opts.tag || !Number.isInteger(opts.gen) || !opts.zipPath || !opts.kbDir || !opts.outDir) {
    console.error(
      'Usage: node scripts/build-corpus-manifest.mjs --tag <tag> --gen <n> --zip <path> --kb-dir <dir> --out-dir <dir> [--key-file <pem> | --key-env <ENV>]',
    );
    process.exit(2);
  }
  if (!opts.keyFile && !opts.keyEnv) {
    console.error('ERROR: must specify either --key-file <pem> or --key-env <ENV>');
    process.exit(2);
  }

  const result = writeSignedCorpusManifest({
    tag: opts.tag,
    gen: opts.gen,
    zipPath: opts.zipPath,
    kbDir: opts.kbDir,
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

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectInvocation()) {
  try {
    runCli();
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
}
