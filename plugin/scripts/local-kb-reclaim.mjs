#!/usr/bin/env node
// local-kb-reclaim.mjs — 30-day retired local-KB space recovery for Hosted MCP users.
//
// When a user migrates from the ~1 GB local KB bundle to Hosted MCP (corpusMode: "hosted" or
// "hosted-explicit-only"), we stamp ~/.cache/ruvnet-brain/retired-local-kb.json and wait 30 days
// so they can verify Hosted MCP comfortably. After 30 days, SessionStart offers
// `npx ruvnet-brain --reclaim-local-kb` to reclaim managed stock stores while preserving 100% of
// personal memories (`updateManaged: false` stores, PRIVATE-STORES.json stores, `.swarm/memory.db`,
// `.console-runtime/`, lessons.json) and their RVF-GENERATIONS.json / SOURCE.json metadata.
// Once reclaimed — or if the old local bundle is already gone — the stamp records `reclaimedAt`
// so the system knows the old local KB is gone and never nags again.

import fs from 'node:fs';
import path from 'node:path';

export const RECLAIM_AFTER_DAYS = 30;
export const STORE_SIDECARS = Object.freeze([
  '.big.rvf',
  '.big.rvf.idmap.json',
  '.big.rvf.embed.json',
  '.rvf',
  '.rvf.idmap.json',
  '.rvf.embed.json',
  '.passages.jsonl',
  '.meta.json',
  '.ids.json',
  '.recall-report.json',
]);

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

export function isHostedCorpusMode(corpusMode) {
  return corpusMode === 'hosted' || corpusMode === 'hosted-explicit-only';
}

// Parse real SOURCE.json (`stores: { "<key>": { kbName, updateManaged, ... } }`) plus
// PRIVATE-STORES.json so personal/private stores are NEVER misclassified as managed stock.
export function inspectKbStoreOwnership(kbDir) {
  const source = readJson(path.join(kbDir, 'SOURCE.json'));
  const privateFence = readJson(path.join(kbDir, 'PRIVATE-STORES.json'));
  const personalEntries = {};
  const personalNames = new Set();
  const managedNames = new Set();

  // 1. Honor PRIVATE-STORES.json fence (supports array or { stores: [...] } / object map).
  if (Array.isArray(privateFence)) {
    for (const s of privateFence) if (typeof s === 'string' && s) personalNames.add(s);
  } else if (privateFence && typeof privateFence === 'object') {
    const list = Array.isArray(privateFence.stores) ? privateFence.stores : Object.keys(privateFence.stores || {});
    for (const s of list) {
      const n = typeof s === 'string' ? s : (s && (s.kbName || s.name));
      if (n) personalNames.add(String(n));
    }
  }

  // 2. Real SOURCE.json uses `stores` object keyed by store key, with `kbName` on each entry.
  const storesObj = source && typeof source.stores === 'object' && !Array.isArray(source.stores)
    ? source.stores
    : null;
  if (storesObj) {
    for (const [key, entry] of Object.entries(storesObj)) {
      const kbName = String((entry && (entry.kbName || entry.name)) || key);
      if (entry?.updateManaged === false || personalNames.has(kbName) || personalNames.has(key)) {
        personalNames.add(kbName);
        personalEntries[key] = { ...entry, kbName, updateManaged: false };
      } else {
        managedNames.add(kbName);
      }
    }
  } else if (Array.isArray(source?.stores)) {
    for (const entry of source.stores) {
      const kbName = String(entry?.kbName || entry?.name || '');
      if (!kbName) continue;
      if (entry?.updateManaged === false || personalNames.has(kbName)) {
        personalNames.add(kbName);
        personalEntries[kbName] = { ...entry, kbName, updateManaged: false };
      } else {
        managedNames.add(kbName);
      }
    }
  }

  return { source, privateFence, personalNames, personalEntries, managedNames };
}

export function listManagedStockStoreFiles(kbDir) {
  if (!kbDir || !fs.existsSync(kbDir)) return { files: [], bytes: 0, personalNames: new Set(), personalEntries: {}, source: null };
  const { source, personalNames, personalEntries, managedNames } = inspectKbStoreOwnership(kbDir);

  // Only scan disk for orphaned stock `.big.rvf` when SOURCE.json exists or disk has `.big.rvf`
  // files not in personalNames.
  let entries = [];
  try { entries = fs.readdirSync(kbDir); } catch { return { files: [], bytes: 0, personalNames, personalEntries, source }; }
  for (const f of entries) {
    if (f.endsWith('.big.rvf')) {
      const name = f.slice(0, -'.big.rvf'.length);
      if (!personalNames.has(name)) managedNames.add(name);
    }
  }

  const files = [];
  let bytes = 0;
  for (const name of managedNames) {
    if (personalNames.has(name)) continue;
    for (const ext of STORE_SIDECARS) {
      const full = path.join(kbDir, `${name}${ext}`);
      try {
        const st = fs.statSync(full);
        if (st.isFile()) {
          files.push(full);
          bytes += st.size;
        }
      } catch { /* absent sidecar */ }
    }
  }
  return { files, bytes, personalNames, personalEntries, source };
}

export function trackRetiredLocalKb({
  stateDir,
  kbDir,
  corpusMode = 'local',
  now = Date.now(),
  reclaimDays = RECLAIM_AFTER_DAYS,
} = {}) {
  try {
    if (!stateDir || !kbDir) return { status: 'skipped', offerReclaim: false, gone: false };
    const stampPath = path.join(stateDir, 'retired-local-kb.json');
    const existing = readJson(stampPath);

    // Fast path: in local mode, NEVER stat 400+ KB files on SessionStart!
    if (!isHostedCorpusMode(corpusMode)) {
      return { status: 'local-active', offerReclaim: false, gone: Boolean(existing?.gone) };
    }

    // Fast path: already recorded as reclaimed/gone — avoid disk scan on every SessionStart.
    if (existing?.reclaimedAt && existing?.gone === true) {
      return { status: 'gone', offerReclaim: false, gone: true, sizeBytes: 0 };
    }

    const { files, bytes } = listManagedStockStoreFiles(kbDir);

    // If the old managed local KB is already gone, record that truth so we know it is gone.
    if (files.length === 0) {
      writeJsonAtomic(stampPath, {
        ...(existing || {}),
        kbDir,
        reclaimedAt: existing?.reclaimedAt || new Date(now).toISOString(),
        gone: true,
        remainingManagedBytes: 0,
      });
      return { status: 'gone', offerReclaim: false, gone: true, sizeBytes: 0 };
    }

    const retiredAt = existing?.retiredAt || new Date(now).toISOString();
    if (!existing || existing.reclaimedAt || existing.kbDir !== kbDir) {
      writeJsonAtomic(stampPath, {
        retiredAt,
        kbDir,
        sizeBytes: bytes,
        reclaimedAt: null,
        gone: false,
      });
    }

    const retiredMs = Date.parse(retiredAt);
    const daysElapsed = Number.isFinite(retiredMs) ? Math.max(0, Math.floor((now - retiredMs) / 86_400_000)) : 0;
    const sizeMB = Math.max(1, Math.round(bytes / (1024 * 1024)));

    if (daysElapsed >= reclaimDays) {
      return {
        status: 'offer-reclaim',
        offerReclaim: true,
        gone: false,
        daysElapsed,
        sizeBytes: bytes,
        sizeMB,
        notice: `[RuvNet Brain — reclaim ~${sizeMB} MB of retired local KB] Hosted MCP has been active for ${daysElapsed} days; your personal memories & custom stores stay preserved. Run \`npx ruvnet-brain --reclaim-local-kb\` to free the old local bundle space.`,
      };
    }

    return {
      status: 'waiting',
      offerReclaim: false,
      gone: false,
      daysElapsed,
      daysRemaining: Math.max(0, reclaimDays - daysElapsed),
      sizeBytes: bytes,
      sizeMB,
    };
  } catch {
    return { status: 'error', offerReclaim: false, gone: false };
  }
}

export function reclaimRetiredLocalKb({
  stateDir,
  kbDir,
  now = Date.now(),
} = {}) {
  const stampPath = path.join(stateDir, 'retired-local-kb.json');
  // Unified preservation path shared with bin/install.mjs uninstallAll + unzipInto.
  const preserveDir = path.join(path.dirname(kbDir), 'preserved-personal-assets');
  const { files, personalNames, personalEntries, source } = listManagedStockStoreFiles(kbDir);

  if (files.length === 0) {
    const prev = readJson(stampPath) || {};
    writeJsonAtomic(stampPath, {
      ...prev,
      kbDir,
      reclaimedAt: prev.reclaimedAt || new Date(now).toISOString(),
      gone: true,
      freedBytes: prev.freedBytes || 0,
    });
    return { ok: true, alreadyGone: true, freedBytes: 0, removedFiles: 0, preservedStores: [...personalNames], preservedSwarm: false };
  }

  // Step 1: Back up every personal store (all real sidecars) + .swarm/ + metadata BEFORE removing anything.
  const preservedStores = [];
  const rvfGen = readJson(path.join(kbDir, 'RVF-GENERATIONS.json'));
  const preservedRvfGen = {};

  if (personalNames.size > 0) {
    fs.mkdirSync(preserveDir, { recursive: true });
    for (const name of personalNames) {
      let copiedAny = false;
      for (const ext of STORE_SIDECARS) {
        const src = path.join(kbDir, `${name}${ext}`);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(preserveDir, `${name}${ext}`));
          copiedAny = true;
        }
      }
      if (copiedAny) {
        preservedStores.push(name);
        if (rvfGen?.stores && rvfGen.stores[name]) {
          preservedRvfGen[name] = rvfGen.stores[name];
        }
      }
    }
    writeJsonAtomic(path.join(preserveDir, 'PRESERVED-META.json'), {
      preservedAt: new Date(now).toISOString(),
      stores: personalEntries,
      rvfGenerations: preservedRvfGen,
      privateStores: [...personalNames],
    });
  }

  let preservedSwarm = false;
  const swarmDir = path.join(kbDir, '.swarm');
  if (fs.existsSync(swarmDir)) {
    fs.mkdirSync(preserveDir, { recursive: true });
    fs.cpSync(swarmDir, path.join(preserveDir, '.swarm'), { recursive: true, force: true });
    preservedSwarm = true;
  }

  // Step 2: Remove ONLY managed stock KB files (personal stores, .swarm, and .console-runtime stay untouched).
  let removedFiles = 0;
  let freedBytes = 0;
  for (const file of files) {
    try {
      const st = fs.statSync(file);
      fs.unlinkSync(file);
      removedFiles++;
      freedBytes += st.size;
    } catch { /* best effort */ }
  }

  // Step 3: Rewrite SOURCE.json keeping the exact real `stores` object shape for surviving personal stores.
  if (source && typeof source === 'object') {
    writeJsonAtomic(path.join(kbDir, 'SOURCE.json'), {
      ...source,
      localBundleReclaimedAt: new Date(now).toISOString(),
      stores: personalEntries,
    });
  }

  // Step 4: Record terminal reclaimed state so SessionStart & doctor know the old local KB is gone.
  const prev = readJson(stampPath) || {};
  writeJsonAtomic(stampPath, {
    ...prev,
    retiredAt: prev.retiredAt || new Date(now).toISOString(),
    kbDir,
    reclaimedAt: new Date(now).toISOString(),
    gone: true,
    freedBytes,
    removedFiles,
    preservedStores,
    preservedSwarm,
  });

  return {
    ok: true,
    alreadyGone: false,
    freedBytes,
    removedFiles,
    preservedStores,
    preservedSwarm,
    preserveDir: (preservedStores.length || preservedSwarm) ? preserveDir : null,
  };
}
