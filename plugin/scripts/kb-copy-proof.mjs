// DISTINCT-FROM: kb/forge-update.mjs reclaimBackups/assertRedundantBackup — that proof requires every byte of a copy to survive in live, which no older generation satisfies; this one requires byte-identity only for private-store files and public provenance for stores the live brain lacks (ADR-0098).
//
// kb-copy-proof.mjs — may a full copy of the knowledge base be deleted? The ONE proof used by the
// footprint sweep (plugin/scripts/brain-footprint.mjs) and by the installer right after it activates a
// new generation (bin/install.mjs unzipInto). Pure read; checks KB-root ancestors and file/link types
// before comparing content; never writes.
//
// A copy is DISPOSABLE only when nothing in it is unique. Every file must be one of:
//   * a PRIVATE-store file (names from the PRIVATE-STORES.json fence of the live brain AND of the copy, plus
//     every updateManaged:false store in either SOURCE.json; membership rule = kb/forge-update.mjs
//     capturePrivateOverlayState) that exists BYTE-IDENTICAL at the same path in the live brain — nothing
//     else excuses a private file;
//   * a file whose regular-file bytes survive exactly at the same path in live, or a public release file
//     listed with these exact bytes in the copy's own ARCHIVE-MANIFEST.json, or a public store family (named by either COVERAGE.json
//     or the live SOURCE.json) that a newer release replaced or retired;
//   * installer-written or reinstallable (node_modules/, the updater/validator files the installer places);
//   * a symbolic link identical in the live brain (links are compared, never followed);
//   * (#335) a regular file byte-identical at the same path in a KEPT sibling: another copy the caller has
//     already decided to retain, or a `kb.archive/<stamp>/<copy>/` tree. The caller passes only copies that
//     stay on disk, so duplicate preserved copies release down to one and no unique byte is lost.
//   * an OPERATIONAL file the Brain's own processes (or a ruflo hook run with the KB as its cwd) wrote into
//     the tree: a top-level update.log / forge-update.log / forge-guard-injection.log, or ruflo's
//     .claude-flow/ scratch, each a regular file of at most RESCUE_CAP_BYTES (RESCUE_TOTAL_CAP_BYTES per
//     copy). No bundle ships these and nothing reads them back, but a log can be the only trace of a failed
//     night, so they are not just dropped: they are returned as `rescue` (with their bytes), and the caller
//     copies them out with footprint-io.mjs rescueOperationalFiles BEFORE it removes the copy; a failed
//     rescue keeps the copy. The rescued files are kept for the newest released copies (brain-footprint.mjs
//     FOOTPRINT_POLICY.rescuedCopiesKept).
// Anything else — a user's own file, an unfenced store, a link the live brain lacks — KEEPS the copy, and
// is named. Paths are checked for symlink ancestors within both KB roots before any exemption; host
// aliases above those roots (such as macOS /tmp) are not traversed as part of this check. Invalid metadata,
// unreadable inventory and special file types keep the copy. The live brain itself must be present.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isVolumeMetadata } from './footprint-io.mjs';

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const lstat = (file) => { try { return fs.lstatSync(file); } catch { return null; } };
const names = (dir) => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };
const sha256Buffer = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sha256File = (file) => sha256Buffer(fs.readFileSync(file));
const canonicalJson = (value) => {
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry ?? null)).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};
const readTailSlice = (file, size, keepBytes) => {
  const len = Math.min(size, keepBytes);
  const buf = Buffer.allocUnsafe(len);
  const fd = fs.openSync(file, 'r');
  try {
    let offset = 0;
    while (offset < len) {
      const n = fs.readSync(fd, buf, offset, len - offset, size - len + offset);
      if (n <= 0) break;
      offset += n;
    }
    return offset === len ? buf : buf.subarray(0, offset);
  } finally { fs.closeSync(fd); }
};
const isRegularMatch = (file, listed) => {
  const st = lstat(file);
  return Boolean(listed && st && st.isFile() && !st.isSymbolicLink() && st.size === listed.bytes && sha256File(file) === listed.sha256);
};
// Installer/updater-owned stamps & merged private-store overlay on SOURCE.json.
function matchesStampedManifestSource({ copyFile, liveDir, listed, privateNames }) {
  if (!listed) return false;
  const parsed = readJson(copyFile);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const stripped = { ...parsed };
  const hasStamp = Object.hasOwn(stripped, 'corpusReleaseTag') || Object.hasOwn(stripped, 'corpusGeneration');
  delete stripped.corpusReleaseTag;
  delete stripped.corpusGeneration;
  const matchesManifest = (candidate) => {
    const canonical = Buffer.from(`${JSON.stringify(candidate, null, 2)}\n`, 'utf8');
    return canonical.length === listed.bytes && sha256Buffer(canonical) === listed.sha256;
  };
  if (hasStamp && matchesManifest(stripped)) return true;
  if (stripped.stores && typeof stripped.stores === 'object' && !Array.isArray(stripped.stores) && privateNames.size) {
    const liveStores = readJson(path.join(liveDir, 'SOURCE.json'))?.stores;
    const liveIsObj = liveStores && typeof liveStores === 'object' && !Array.isArray(liveStores);
    const cleanedStores = {};
    let removedPrivate = false;
    for (const [name, entry] of Object.entries(stripped.stores)) {
      const key = String(name).toLowerCase();
      if ((privateNames.has(key) || entry?.updateManaged === false)
        && liveIsObj && Object.hasOwn(liveStores, name)
        && canonicalJson(entry) === canonicalJson(liveStores[name])) {
        removedPrivate = true;
      } else {
        cleanedStores[name] = entry;
      }
    }
    if (removedPrivate && matchesManifest({ ...stripped, stores: cleanedStores })) return true;
  }
  return false;
}
function matchesOverlayAliases({ copyFile, liveDir, listed, privateNames }) {
  if (!listed || !privateNames.size) return false;
  const parsed = readJson(copyFile);
  const liveAliases = readJson(path.join(liveDir, 'repo-aliases.json'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  if (!liveAliases || typeof liveAliases !== 'object' || Array.isArray(liveAliases)) return false;
  const cleaned = {};
  let removed = false;
  for (const [name, entry] of Object.entries(parsed)) {
    if (privateNames.has(String(name).toLowerCase()) && Object.hasOwn(liveAliases, name)
      && canonicalJson(entry) === canonicalJson(liveAliases[name])) {
      removed = true;
    } else {
      cleaned[name] = entry;
    }
  }
  if (!removed) return false;
  const canonical = Buffer.from(`${JSON.stringify(cleaned, null, 2)}\n`, 'utf8');
  return canonical.length === listed.bytes && sha256Buffer(canonical) === listed.sha256;
}
function matchesOverlayCards({ copyFile, liveDir, listed, privateNames }) {
  if (!listed || !privateNames.size) return false;
  const buf = fs.readFileSync(copyFile);
  if (buf.length <= listed.bytes) return false;
  if (sha256Buffer(buf.subarray(0, listed.bytes)) !== listed.sha256) return false;
  const appended = buf.subarray(listed.bytes).toString('utf8').trim();
  if (!appended) return true;
  let liveCards = '';
  try { liveCards = fs.readFileSync(path.join(liveDir, 'capability-cards.md'), 'utf8'); } catch { return false; }
  const liveSections = new Map();
  const liveMatches = [...liveCards.matchAll(/^## ([^\n]+)\n/gm)];
  for (let i = 0; i < liveMatches.length; i++) {
    const start = liveMatches[i].index;
    const end = liveMatches[i + 1]?.index ?? liveCards.length;
    liveSections.set(liveMatches[i][1].trim(), liveCards.slice(start, end).trimEnd());
  }
  const appendedParts = appended.split(/(?=^## )/m).map((part) => part.trim()).filter(Boolean);
  if (!appendedParts.length) return false;
  return appendedParts.every((part) => {
    const name = part.match(/^## ([^\n]+)\n/m)?.[1]?.trim();
    return Boolean(name && privateNames.has(name.toLowerCase()) && liveSections.get(name)?.trim() === part);
  });
}
function matchesFilteredProfileCards({ copyDir, liveDir, copyFile, shipped, privateNames }) {
  const listedCards = shipped.get('capability-cards.md');
  const complete = path.join(copyDir, 'capability-cards.complete.md');
  const completeMatches = isRegularMatch(complete, listedCards)
    || matchesOverlayCards({ copyFile: complete, liveDir, listed: listedCards, privateNames });
  if (!completeMatches) return false;
  const managed = new Set();
  const optedOut = new Set();
  for (const store of storeList(readJson(path.join(copyDir, 'SOURCE.json')))) {
    const key = String(store?.kbName || '').toLowerCase();
    if (!key) continue;
    if (store.updateManaged === false) optedOut.add(key);
    else if (!privateNames.has(key)) managed.add(store.kbName);
  }
  const pubLedgerFile = path.join(copyDir, 'PUBLIC-RVF-GENERATIONS.json');
  const pubSt = lstat(pubLedgerFile);
  if (pubSt && pubSt.isFile() && !pubSt.isSymbolicLink()) {
    for (const name of Object.keys(readJson(pubLedgerFile)?.stores || {})) {
      const key = String(name).toLowerCase();
      if (!privateNames.has(key) && !optedOut.has(key)) managed.add(name);
    }
  }
  const fullText = fs.readFileSync(complete, 'utf8');
  const filtered = fullText.split(/(?=^## )/m).filter((part) => {
    const name = part.match(/^## ([^\n]+)\s*$/m)?.[1]?.trim();
    return !managed.has(name) || name === 'ruvector';
  }).join('');
  return filtered === fs.readFileSync(copyFile, 'utf8');
}
function matchesOverlayPrivateStores({ copyDir, copyFile, liveDir, listed, privateNames }) {
  if (!listed || !privateNames?.size) return false;
  let raw;
  try { raw = fs.readFileSync(copyFile, 'utf8'); } catch { return false; }
  const cur = readJson(copyFile);
  const key = Array.isArray(cur?.privateStores) ? 'privateStores' : Array.isArray(cur?.stores) ? 'stores' : null;
  if (!cur || !key) return false;
  if (`${JSON.stringify(cur, null, 2)}\n` !== raw) return false;
  const live = readJson(path.join(liveDir, 'PRIVATE-STORES.json'));
  const liveRaw = Array.isArray(live?.privateStores) ? live.privateStores : Array.isArray(live?.stores) ? live.stores : [];
  const liveSet = new Set(liveRaw.map((s) => String(s).toLowerCase()));
  const matchesCandidate = (candidate) => {
    const buf = Buffer.from(`${JSON.stringify({ ...cur, [key]: candidate }, null, 2)}\n`, 'utf8');
    return buf.length === listed.bytes && sha256Buffer(buf) === listed.sha256;
  };
  const list = cur[key];
  for (let i = list.length - 1; i >= 0; i--) {
    const tail = String(list[i]).toLowerCase();
    if (!privateNames.has(tail) || !liveSet.has(tail)) break;
    if (matchesCandidate(list.slice(0, i))) return true;
  }
  const optedOut = new Set(storeList(readJson(path.join(copyDir, 'SOURCE.json')))
    .filter((s) => s?.updateManaged === false && s.kbName).map((s) => String(s.kbName).toLowerCase()));
  return optedOut.size > 0 && matchesCandidate(list.filter((s) => {
    const k = String(s).toLowerCase();
    return !(optedOut.has(k) && liveSet.has(k));
  }));
}
function matchesFilteredProfileGenerations({ copyDir, liveDir, copyFile, shipped }) {
  const listedGen = shipped.get('RVF-GENERATIONS.json');
  const listedPub = shipped.get('PUBLIC-RVF-GENERATIONS.json');
  const pubFile = path.join(copyDir, 'PUBLIC-RVF-GENERATIONS.json');
  if (!listedGen || !isRegularMatch(pubFile, listedPub)) return false;
  let raw;
  try { raw = fs.readFileSync(copyFile, 'utf8'); } catch { return false; }
  const cur = readJson(copyFile);
  const pub = readJson(pubFile);
  if (!cur || !pub || !cur.stores || typeof cur.stores !== 'object' || Array.isArray(cur.stores)) return false;
  if (`${JSON.stringify(cur, null, 2)}\n` !== raw) return false;
  if (cur.kind !== 'ruvnet-brain-runtime-generation-ledger') return false;
  const { kind: _ck, stores: _cs, ...curTop } = cur;
  const { kind: _pk, stores: _ps, ...pubTop } = pub;
  if (canonicalJson(curTop) !== canonicalJson(pubTop)) return false;
  const liveGen = readJson(path.join(liveDir, 'RVF-GENERATIONS.json'));
  for (const [name, entry] of Object.entries(cur.stores)) {
    if (Object.hasOwn(pub.stores || {}, name)) {
      if (canonicalJson(entry) !== canonicalJson(pub.stores[name])) return false;
    } else if (!liveGen?.stores || !Object.hasOwn(liveGen.stores, name)
      || canonicalJson(entry) !== canonicalJson(liveGen.stores[name])) {
      return false;
    }
  }
  return true;
}

/** Every regular file and link under `root`, relative, without following links. macOS volume metadata
 * (AppleDouble `._*` shadows on an exFAT disk, .DS_Store, …) is the volume's, never a copy's unique data. */
function walk(root, prefix = '', out = []) {
  for (const name of fs.readdirSync(path.join(root, prefix)).sort().filter((n) => !isVolumeMetadata(n))) {
    const relative = prefix ? path.join(prefix, name) : name;
    const st = fs.lstatSync(path.join(root, relative));
    if (st.isSymbolicLink()) out.push({ relative, link: true });
    else if (st.isDirectory()) walk(root, relative, out);
    else if (st.isFile()) out.push({ relative, link: false, size: st.size });
    else throw new Error(`unsupported file type: ${relative}`);
  }
  return out;
}

const storeList = (source) => {
  const stores = source?.stores;
  if (Array.isArray(stores)) return stores;
  return stores && typeof stores === 'object' ? Object.entries(stores).map(([kbName, value]) => ({ kbName, ...value })) : [];
};
const stemOf = (file) => path.basename(String(file)).replace(/(?:\.big)?\.rvf$/i, '').toLowerCase();
// The store a sidecar belongs to: <store>.big.rvf[.embed|.idmap].json, <store>[.big].meta.json,
// <store>[.big].passages.jsonl, <store>[.big].symbols.json, <store>-primer.md.
const storeStem = (file) => path.basename(String(file)).toLowerCase()
  .replace(/-primer\.md$/, '').replace(/(?:\.big)?\.rvf(?:\.[a-z]+\.json)?$/, '')
  .replace(/(?:\.big)?(?:\.(?:meta|symbols)\.json|\.passages\.jsonl)$/, '');
// Operational files (see the header). Top-level logs by exact name: plugin/scripts/nightly-scheduler.mjs
// installScheduler (update.log), kb/forge-guard-injection.mjs LOG_PATH, kb/forge-update.mjs's documented
// cron line (forge-update.log). .claude-flow/ is ruflo's working state, the same debris brain-footprint.mjs
// RUFLO_DEBRIS removes from ruflo-cwd. A larger file, a link, or anything else (.swarm/ included) stays unique,
// and so does every operational file past RESCUE_TOTAL_CAP_BYTES per copy (the rescue itself is bounded).
const OPERATIONAL_LOG = /^(?:update|forge-update|forge-guard-injection)\.log$/;
export const RESCUE_CAP_BYTES = 2 * 1024 * 1024;
export const RESCUE_TOTAL_CAP_BYTES = 16 * 1024 * 1024;
const isOperationalLog = (relative) => !relative.includes(path.sep) && OPERATIONAL_LOG.test(relative);
const isOperational = (relative) => isOperationalLog(relative)
  || (relative.split(path.sep)[0] === '.claude-flow' && relative.includes(path.sep));
// Files the installer/updater writes into a KB that no bundle ships (bin/install.mjs placeUpdater,
// placeTrustedCoverageValidator, ensureVerifier; the updater's snapshot receipt). Re-created on every install.
// Every bin/install.mjs UPDATER_FILES name must be here (tests/unit/kb-copy-proof-unknown-content.test.mjs holds the
// two lists together): download-retry.mjs and forge-guard-injection.mjs were placed but missing, so an old copy whose
// placed version differed from both the live file and its own manifest was kept as "unique" (review round 2, Opus #5).
export const INSTALLER_WRITTEN = new Set(['coverage-integrity.mjs', 'RUNTIME-IDENTITY.json', '.refresh-snapshot.json',
  'INSTALLED-PROFILE.json',
  'forge-update.mjs', 'zip-extract.mjs', 'brain-profile.mjs', 'refresh-run.mjs', 'update-storage-transaction.mjs',
  'lifecycle-evidence-retention.mjs', 'corpus-release-identity.mjs', 'download-retry.mjs', 'forge-guard-injection.mjs',
  'verify-citation.mjs', 'package-lock.json', '.DS_Store']);

/** A directory that is a knowledge-base tree (SOURCE.json plus a store or the search entry point). */
export const isKbTree = (dir) => Boolean(lstat(path.join(dir, 'SOURCE.json')))
  && names(dir).some((n) => /\.rvf$/i.test(n) || n === 'forge-mcp-all.mjs');

/** Private store names the given trees declare: PRIVATE-STORES.json fences and updateManaged:false stores. */
export function privateStoreNames(dirs) {
  const out = new Set();
  for (const dir of dirs) {
    const fenceDoc = readJson(path.join(dir, 'PRIVATE-STORES.json'));
    const fence = Array.isArray(fenceDoc?.privateStores) ? fenceDoc.privateStores
      : Array.isArray(fenceDoc?.stores) ? fenceDoc.stores : [];
    for (const name of fence) {
      const trimmed = String(name || '').trim().toLowerCase();
      if (trimmed) out.add(trimmed);
    }
    for (const store of storeList(readJson(path.join(dir, 'SOURCE.json')))) {
      if (store?.updateManaged === false && store.kbName) out.add(String(store.kbName).toLowerCase());
    }
  }
  return out;
}

/** The capturePrivateOverlayState membership rule (kb/forge-update.mjs), applied to one relative path. */
function belongsToPrivate(relative, privateNames, privateArtifacts) {
  const base = path.basename(relative).toLowerCase();
  for (const name of privateNames) if (base === name || base.startsWith(`${name}.`) || base.startsWith(`${name}-`)) return true;
  return privateArtifacts.some(({ directory, basename, stem }) => path.dirname(relative) === directory
    && (base === basename || base.startsWith(`${basename}.`) || base.startsWith(`${stem}.`) || base.startsWith(`${stem}-`)));
}

const sameBytes = (left, right) => {
  const a = lstat(left); const b = lstat(right);
  if (!a || !b || !a.isFile() || !b.isFile() || a.isSymbolicLink() || b.isSymbolicLink() || a.size !== b.size) return false;
  try { return sha256File(left) === sha256File(right); } catch { return false; }
};

function safeAncestors(root, relative) {
  let dir = root;
  for (const part of ['', ...relative.split(path.sep).slice(0, -1)]) {
    if (part) dir = path.join(dir, part);
    let stat;
    try { stat = fs.lstatSync(dir); }
    catch (error) { return error.code === 'ENOENT'; } // a retired public path may be absent in live
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
  }
  return true;
}

function metadataFailure(root) {
  for (const file of ['SOURCE.json', 'PRIVATE-STORES.json', 'RVF-GENERATIONS.json',
    'COVERAGE.json', 'ARCHIVE-MANIFEST.json', 'repo-aliases.json']) {
    const full = path.join(root, file);
    let stat;
    try { stat = fs.lstatSync(full); }
    catch (error) { if (error.code === 'ENOENT' && file !== 'SOURCE.json') continue; return `${file}: ${error.message}`; }
    try {
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('not a regular metadata file');
      const value = JSON.parse(fs.readFileSync(full, 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not a metadata object');
      if (file === 'PRIVATE-STORES.json') {
        for (const field of ['privateStores', 'stores']) {
          if (Object.hasOwn(value, field)
            && (!Array.isArray(value[field]) || value[field].some((name) => typeof name !== 'string' || !name.trim()))) {
            throw new Error('private store fence is malformed');
          }
        }
      }
      if (file === 'SOURCE.json' && Object.hasOwn(value, 'stores')) {
        if (!value.stores || typeof value.stores !== 'object'
          || Object.values(value.stores).some((store) => !store || typeof store !== 'object' || Array.isArray(store))) {
          throw new Error('store metadata is malformed');
        }
        if (storeList(value).some((store) => !store || typeof store !== 'object'
          || (store.updateManaged === false && (typeof store.kbName !== 'string' || !store.kbName.trim())))) {
          throw new Error('private store metadata is malformed');
        }
      }
      if (file === 'RVF-GENERATIONS.json' && Object.hasOwn(value, 'stores')
        && (!value.stores || typeof value.stores !== 'object' || Array.isArray(value.stores)
          || Object.values(value.stores).some((generation) => !generation || typeof generation !== 'object'
            || typeof generation.file !== 'string' || !generation.file.trim()))) throw new Error('generation metadata is malformed');
      if (file === 'COVERAGE.json' && value.rows != null && !Array.isArray(value.rows)) throw new Error('coverage rows are malformed');
      if (file === 'ARCHIVE-MANIFEST.json' && value.files != null && !Array.isArray(value.files)) throw new Error('archive inventory is malformed');
    } catch (error) { return `${file}: ${error.message}`; }
  }
  return null;
}

/**
 * @returns {{disposable: boolean, unique: {file: string, why: string}[], rescue?: {file: string, bytes: number,
 * sha256: string}[], reason: string}} — a kept copy always names the files that keep it; a disposable copy
 * lists the operational files that must be rescued before it is removed.
 */
export function kbCopyProof({ copyDir, liveDir, keptSiblings = [] }) {
  const copy = lstat(copyDir);
  if (!copy || copy.isSymbolicLink() || !copy.isDirectory()) return { disposable: false, unique: [], reason: 'not a real directory (a link is never entered)' };
  const live = lstat(liveDir);
  if (!live || !live.isDirectory()) {
    return { disposable: false, unique: [], reason: 'the live brain is missing or incomplete, so this copy may be the only good one' };
  }
  for (const root of [copyDir, liveDir]) {
    const failure = metadataFailure(root);
    if (failure) return { disposable: false, unique: [], reason: `unreadable or malformed metadata in ${root}: ${failure}` };
  }
  if (!names(liveDir).some((name) => /\.rvf$/i.test(name) && lstat(path.join(liveDir, name))?.isFile())) {
    return { disposable: false, unique: [], reason: 'the live brain is missing or incomplete, so this copy may be the only good one' };
  }
  const privateNames = privateStoreNames([liveDir, copyDir]);
  const generations = [copyDir, liveDir].flatMap((dir) => Object.entries(readJson(path.join(dir, 'RVF-GENERATIONS.json'))?.stores || {}));
  const privateArtifacts = generations.filter(([name]) => privateNames.has(name.toLowerCase()))
    .map(([, g]) => String(g?.file || '')).filter(Boolean).map((file) => ({ directory: path.dirname(path.normalize(file)),
      basename: path.basename(file).toLowerCase(), stem: stemOf(file) }));
  const coverageNames = (dir) => (readJson(path.join(dir, 'COVERAGE.json'))?.rows || [])
    .flatMap((row) => [row?.artifact?.store, row?.name]).filter(Boolean).map((n) => String(n).toLowerCase());
  const publicNames = new Set([...coverageNames(liveDir), ...coverageNames(copyDir),
    ...storeList(readJson(path.join(liveDir, 'SOURCE.json'))).filter((s) => s?.updateManaged !== false)
      .map((s) => String(s.kbName || '').toLowerCase())]);
  for (const name of privateNames) publicNames.delete(name); // a fenced name is never "public provenance"
  // The copy's own signed release manifest (scripts/build-bundle.mjs, every bundle since 2026-08-23): a file
  // it lists with these exact bytes is a public, re-downloadable release file.
  const shipped = new Map((readJson(path.join(copyDir, 'ARCHIVE-MANIFEST.json'))?.files || [])
    .filter((f) => typeof f?.path === 'string').map((f) => [path.normalize(f.path), f]));
  // #335: retained siblings that may account for a file. Only real directories, never the copy or live itself.
  const siblings = (Array.isArray(keptSiblings) ? keptSiblings : []).filter((dir) => {
    const st = lstat(dir);
    return st && st.isDirectory() && !st.isSymbolicLink() && path.resolve(dir) !== path.resolve(copyDir)
      && path.resolve(dir) !== path.resolve(liveDir);
  });
  let bySibling = 0;
  const inKeptSibling = (relative) => {
    const hit = siblings.some((dir) => safeAncestors(dir, relative) && sameBytes(path.join(copyDir, relative), path.join(dir, relative)));
    if (hit) bySibling += 1;
    return hit;
  };
  const unique = []; const rescue = []; let rescueBytes = 0;
  let files;
  try { files = walk(copyDir); } catch (error) { return { disposable: false, unique, reason: `unreadable copy: ${error.message}` }; }
  for (const { relative, link, size } of files) {
    const isPrivate = belongsToPrivate(relative, privateNames, privateArtifacts);
    const inLive = path.join(liveDir, relative);
    if (!safeAncestors(copyDir, relative) || !safeAncestors(liveDir, relative)) {
      unique.push({ file: relative, why: 'unsafe path ancestor inside a KB root (never followed)' });
      continue;
    }
    if (isPrivate) {
      if (!sameBytes(path.join(copyDir, relative), inLive) && !inKeptSibling(relative)) {
        unique.push({ file: relative, why: lstat(inLive) ? 'private file differs from the live brain' : 'private file absent from the live brain' });
      }
      continue;
    }
    // Private membership above takes precedence over reinstallable runtime and release exemptions.
    if (['node_modules', '.console-runtime'].includes(relative.split(path.sep)[0])
      || (!relative.includes(path.sep) && INSTALLER_WRITTEN.has(relative))) continue;
    if (link) {
      const liveLink = lstat(inLive);
      const same = liveLink?.isSymbolicLink() && fs.readlinkSync(inLive) === fs.readlinkSync(path.join(copyDir, relative));
      if (!same) unique.push({ file: relative, why: 'a symbolic link the live brain does not have (never followed)' });
      continue;
    }
    if (relative === 'ARCHIVE-MANIFEST.json' && shipped.size) continue; // the release manifest itself
    const copyFile = path.join(copyDir, relative);
    const listed = shipped.get(relative);
    if (listed && listed.bytes === size && listed.sha256 === sha256File(copyFile)) continue;
    if (relative === 'SOURCE.json' && matchesStampedManifestSource({ copyFile, liveDir, listed, privateNames })) continue;
    if (relative === 'PRIVATE-STORES.json' && matchesOverlayPrivateStores({ copyDir, copyFile, liveDir, listed, privateNames })) continue;
    if (relative === 'repo-aliases.json' && matchesOverlayAliases({ copyFile, liveDir, listed, privateNames })) continue;
    if (relative === 'capability-cards.complete.md' && (isRegularMatch(copyFile, shipped.get('capability-cards.md'))
      || matchesOverlayCards({ copyFile, liveDir, listed: shipped.get('capability-cards.md'), privateNames }))) continue;
    if (relative === 'capability-cards.md' && (matchesFilteredProfileCards({ copyDir, liveDir, copyFile, shipped, privateNames })
      || matchesOverlayCards({ copyFile, liveDir, listed: shipped.get('capability-cards.md'), privateNames }))) continue;
    if (relative === 'RVF-GENERATIONS.json' && matchesFilteredProfileGenerations({ copyDir, liveDir, copyFile, shipped })) continue;
    if (sameBytes(copyFile, inLive)) continue; // existence alone proves no ownership or redundancy
    if (publicNames.has(storeStem(relative))) continue; // a public store family a newer release replaced or retired
    if (inKeptSibling(relative)) continue; // #335: these exact bytes stay in a retained sibling copy or the archive
    if (isOperational(relative) && size <= RESCUE_CAP_BYTES && rescueBytes + size <= RESCUE_TOTAL_CAP_BYTES) {
      rescue.push({ file: relative, bytes: size, sha256: sha256File(copyFile) });
      rescueBytes += size;
      continue;
    }
    if (isOperationalLog(relative) && size > RESCUE_CAP_BYTES && rescueBytes < RESCUE_TOTAL_CAP_BYTES) {
      const keepBytes = Math.min(RESCUE_CAP_BYTES, RESCUE_TOTAL_CAP_BYTES - rescueBytes);
      const tail = readTailSlice(copyFile, size, keepBytes);
      rescue.push({ file: relative, bytes: tail.length, sourceBytes: size, tail: true, sha256: sha256Buffer(tail) });
      rescueBytes += tail.length;
      continue;
    }
    if (isOperational(relative)) { unique.push({ file: relative, why: 'an operational file past the rescue cap (2 MiB each, 16 MiB per copy)' }); continue; }
    unique.push({ file: relative, why: 'not in the live brain, not in this copy\'s release manifest, not a public store' });
  }
  return unique.length
    ? { disposable: false, unique, reason: `holds ${unique.length} file(s) the live brain does not: ${unique.slice(0, 4).map((u) => u.file).join(', ')}${unique.length > 4 ? ', …' : ''}` }
    : { disposable: true, unique, rescue, reason: `${bySibling
      ? `${bySibling} file(s) the live brain lacks are byte-identical in a kept copy or kb.archive; the rest is in the live brain or re-downloadable`
      : 'every private file is byte-identical in the live brain; public bytes are re-downloadable'}${
      rescue.length ? `; ${rescue.length} operational log/scratch file(s) are rescued to the brain home first` : ''}` };
}
