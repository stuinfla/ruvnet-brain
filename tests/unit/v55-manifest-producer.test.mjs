import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  buildCorpusManifest,
  signCorpusManifest,
  writeSignedCorpusManifest,
} from '../../scripts/build-corpus-manifest.mjs';
import {
  verifySignedManifest,
  findPrivateStoreViolations,
} from '../../infra/hetzner/corpus-pull.mjs';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const PRODUCER_SCRIPT = path.join(ROOT, 'scripts', 'build-corpus-manifest.mjs');

function makeKeypair() {
  return crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

describe('Corpus manifest producer and Ed25519 signer (v5.5)', () => {
  let tmpDir;
  let kbDir;
  let outDir;
  let zipPath;
  let zipBytes;
  let expectedSha256;
  let keys;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruvnet-manifest-producer-'));
    kbDir = path.join(tmpDir, 'staging-kb');
    outDir = path.join(tmpDir, 'out');
    fs.mkdirSync(kbDir, { recursive: true });

    // Seed public RVF stores in unsorted order to prove deterministic sorting
    fs.writeFileSync(path.join(kbDir, 'ruvector.big.rvf'), 'rvf-ruvector');
    fs.writeFileSync(path.join(kbDir, 'ruflo.big.rvf'), 'rvf-ruflo');
    fs.writeFileSync(path.join(kbDir, 'cognitum-cogs.big.rvf'), 'rvf-cogs');
    fs.writeFileSync(path.join(kbDir, 'README.md'), 'non-rvf-file-ignored');

    zipPath = path.join(tmpDir, 'ruvnet-corpus.zip');
    zipBytes = Buffer.from('PK\x03\x04synthetic-corpus-archive-payload', 'utf8');
    fs.writeFileSync(zipPath, zipBytes);
    expectedSha256 = crypto.createHash('sha256').update(zipBytes).digest('hex');

    keys = makeKeypair();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('round-trips writeSignedCorpusManifest() -> verifySignedManifest() with deterministic bytes', () => {
    const builtAt = new Date().toISOString();
    const tag = 'corpus-nightly-alpha';
    const gen = 7;

    const first = writeSignedCorpusManifest({
      tag,
      gen,
      zipPath,
      kbDir,
      outDir,
      builtAt,
      privateKeyPem: keys.privateKey,
    });

    expect(fs.existsSync(first.manifestPath)).toBe(true);
    expect(fs.existsSync(first.signaturePath)).toBe(true);

    const diskManifestBytes = fs.readFileSync(first.manifestPath);
    const diskSigBytes = fs.readFileSync(first.signaturePath);

    const verified = verifySignedManifest(diskManifestBytes, diskSigBytes, keys.publicKey);
    expect(verified.valid).toBe(true);
    expect(verified.manifest).toEqual({
      schemaVersion: 1,
      tag,
      gen,
      zipSha256: expectedSha256,
      builtAt,
      publicStores: ['cognitum-cogs', 'ruflo', 'ruvector'],
    });
    expect(findPrivateStoreViolations(verified.manifest)).toEqual([]);

    // Deterministic output: second run with identical inputs yields identical bytes & signature
    const outDir2 = path.join(tmpDir, 'out-2');
    const second = writeSignedCorpusManifest({
      tag,
      gen,
      zipPath,
      kbDir,
      outDir: outDir2,
      builtAt,
      privateKeyPem: keys.privateKey,
    });
    expect(second.manifestBytes.equals(diskManifestBytes)).toBe(true);
    expect(second.signatureBytes.equals(diskSigBytes)).toBe(true);
  });

  it('throws loudly and refuses to sign or write if kbDir contains a private store (cognitum-trader.big.rvf)', () => {
    fs.writeFileSync(path.join(kbDir, 'cognitum-trader.big.rvf'), 'private-source');

    expect(() => buildCorpusManifest({
      tag: 'corpus-private-leak',
      gen: 2,
      zipPath,
      kbDir,
    })).toThrow(/private\/fenced store\(s\) detected.*cognitum-trader/i);

    expect(() => writeSignedCorpusManifest({
      tag: 'corpus-private-leak',
      gen: 2,
      zipPath,
      kbDir,
      outDir,
      privateKeyPem: keys.privateKey,
    })).toThrow(/cognitum-trader/i);

    // Must not have written any manifest or signature artifacts
    expect(fs.existsSync(path.join(outDir, 'corpus-manifest.json'))).toBe(false);
    expect(fs.existsSync(path.join(outDir, 'corpus-manifest.json.sig'))).toBe(false);
  });

  it('also rejects caller-supplied privateStores and private-* naming patterns', () => {
    fs.writeFileSync(path.join(kbDir, 'internal-secret.big.rvf'), 'secret');
    expect(() => buildCorpusManifest({
      tag: 'corpus-custom-fence',
      gen: 3,
      zipPath,
      kbDir,
      privateStores: ['internal-secret'],
    })).toThrow(/internal-secret/i);

    fs.unlinkSync(path.join(kbDir, 'internal-secret.big.rvf'));
    fs.writeFileSync(path.join(kbDir, 'private-notes.big.rvf'), 'secret');
    expect(() => buildCorpusManifest({
      tag: 'corpus-pattern-fence',
      gen: 4,
      zipPath,
      kbDir,
    })).toThrow(/private-pattern-match:private-notes/i);
  });

  it('rejects manifest in verifySignedManifest() when even 1 byte of corpus-manifest.json is tampered', () => {
    const builtAt = new Date().toISOString();
    const written = writeSignedCorpusManifest({
      tag: 'corpus-tamper-check',
      gen: 5,
      zipPath,
      kbDir,
      outDir,
      builtAt,
      privateKeyPem: keys.privateKey,
    });

    const originalBytes = fs.readFileSync(written.manifestPath);
    const sigBytes = fs.readFileSync(written.signaturePath);

    // Baseline passes
    expect(verifySignedManifest(originalBytes, sigBytes, keys.publicKey).valid).toBe(true);

    // Flip 1 byte in the manifest payload
    const tamperedBytes = Buffer.from(originalBytes);
    const idx = tamperedBytes.indexOf('ruflo');
    expect(idx).toBeGreaterThan(-1);
    tamperedBytes[idx] = tamperedBytes[idx] ^ 0x01;

    const result = verifySignedManifest(tamperedBytes, sigBytes, keys.publicKey);
    expect(result.valid).toBe(false);
    expect(result.error).toBe('invalid-ed25519-signature');
  });

  it('signCorpusManifest() signs raw bytes compatible with verifySignedManifest()', () => {
    const manifest = buildCorpusManifest({
      tag: 'corpus-direct-sign',
      gen: 6,
      zipPath,
      kbDir,
    });
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    const sig = signCorpusManifest(manifestBytes, keys.privateKey);

    expect(Buffer.isBuffer(sig)).toBe(true);
    expect(sig.length).toBe(64);
    expect(verifySignedManifest(manifestBytes, sig, keys.publicKey).valid).toBe(true);
  });

  it('CLI produces verifiable manifest and signature via --key-file and --key-env', () => {
    const keyFile = path.join(tmpDir, 'signing.key.pem');
    fs.writeFileSync(keyFile, keys.privateKey, { mode: 0o600 });

    const cliOut1 = path.join(tmpDir, 'cli-out-file');
    const stdout1 = execFileSync(
      process.execPath,
      [
        PRODUCER_SCRIPT,
        '--tag', 'corpus-cli-file',
        '--gen', '8',
        '--zip', zipPath,
        '--kb-dir', kbDir,
        '--out-dir', cliOut1,
        '--key-file', keyFile,
      ],
      { encoding: 'utf8' },
    );

    const summary1 = JSON.parse(stdout1);
    expect(summary1.tag).toBe('corpus-cli-file');
    expect(summary1.gen).toBe(8);
    expect(summary1.zipSha256).toBe(expectedSha256);
    expect(summary1.publicStoreCount).toBe(3);

    const verified1 = verifySignedManifest(
      fs.readFileSync(path.join(cliOut1, 'corpus-manifest.json')),
      fs.readFileSync(path.join(cliOut1, 'corpus-manifest.json.sig')),
      keys.publicKey,
    );
    expect(verified1.valid).toBe(true);

    const cliOut2 = path.join(tmpDir, 'cli-out-env');
    execFileSync(
      process.execPath,
      [
        PRODUCER_SCRIPT,
        '--tag', 'corpus-cli-env',
        '--gen', '9',
        '--zip', zipPath,
        '--kb-dir', kbDir,
        '--out-dir', cliOut2,
        '--key-env', 'TEST_CORPUS_SIGNING_KEY',
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, TEST_CORPUS_SIGNING_KEY: keys.privateKey },
      },
    );

    const verified2 = verifySignedManifest(
      fs.readFileSync(path.join(cliOut2, 'corpus-manifest.json')),
      fs.readFileSync(path.join(cliOut2, 'corpus-manifest.json.sig')),
      keys.publicKey,
    );
    expect(verified2.valid).toBe(true);
    expect(verified2.manifest.tag).toBe('corpus-cli-env');
    expect(verified2.manifest.gen).toBe(9);
  });
});
