#!/usr/bin/env node
// Installed What's New boundary. The executable, manifest and curated notes live in the same
// immutable plugin payload, so a Stable Spine generation can never report another version's notes.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docsDir = path.join(pluginRoot, 'docs');
const fallbackNotesPath = path.join(docsDir, 'RELEASE-NOTES-4.0.md');
const manifestCandidates = [
  path.join(pluginRoot, '.codex-plugin', 'plugin.json'),
  path.join(pluginRoot, '.claude-plugin', 'plugin.json'),
];

function fail(message) {
  process.stderr.write(`RuvNet Brain What's New failed: ${message}\n`);
  process.exitCode = 1;
}

function parseVersionTuple(raw) {
  const m = String(raw || '').match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
}

function compareTuples(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function resolveNotesFile(version, declaredNotes) {
  if (typeof declaredNotes === 'string' && declaredNotes.trim()) {
    const resolved = path.resolve(pluginRoot, declaredNotes.trim());
    const rel = path.relative(pluginRoot, resolved);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(resolved)) {
      return { notesPath: resolved, notesVersion: parseVersionTuple(version) };
    }
  }

  const targetTuple = parseVersionTuple(version);
  const candidates = [];
  try {
    for (const entry of fs.readdirSync(docsDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const match = /^RELEASE-NOTES-([0-9]+(?:\.[0-9]+){0,2}[^/]*)\.md$/i.exec(entry.name);
      if (!match) continue;
      const tuple = parseVersionTuple(match[1]);
      if (!tuple) continue;
      candidates.push({
        name: entry.name,
        rawVer: match[1],
        tuple,
        fullPath: path.join(docsDir, entry.name),
      });
    }
  } catch { /* docsDir missing; handled by fallback check below */ }

  if (!candidates.length) {
    return { notesPath: fallbackNotesPath, notesVersion: [4, 0, 0] };
  }

  const exact = candidates.find((c) => c.rawVer === version);
  if (exact) return { notesPath: exact.fullPath, notesVersion: exact.tuple };

  if (targetTuple) {
    const [maj, min] = targetTuple;
    const minorMatch = candidates
      .filter((c) => c.tuple[0] === maj && c.tuple[1] === min)
      .sort((a, b) => compareTuples(b.tuple, a.tuple))[0];
    if (minorMatch) return { notesPath: minorMatch.fullPath, notesVersion: minorMatch.tuple };

    const notNewer = candidates
      .filter((c) => compareTuples(c.tuple, targetTuple) <= 0)
      .sort((a, b) => compareTuples(b.tuple, a.tuple))[0];
    if (notNewer) return { notesPath: notNewer.fullPath, notesVersion: notNewer.tuple };
  }

  candidates.sort((a, b) => compareTuples(b.tuple, a.tuple));
  return { notesPath: candidates[0].fullPath, notesVersion: candidates[0].tuple };
}

let manifest = null;
for (const candidate of manifestCandidates) {
  try {
    manifest = JSON.parse(fs.readFileSync(candidate, 'utf8'));
    if (manifest?.version) break;
  } catch { /* try the other installed host manifest */ }
}

const resolved = manifest?.version ? resolveNotesFile(manifest.version, manifest.releaseNotes) : null;
const notesPath = resolved?.notesPath || fallbackNotesPath;

if (!manifest?.version) {
  fail(`installed version metadata is missing from ${pluginRoot}`);
} else if (!fs.existsSync(notesPath)) {
  fail(`installed release notes are missing at ${notesPath}`);
} else {
  let notes = '';
  try { notes = fs.readFileSync(notesPath, 'utf8'); }
  catch (error) { fail(`installed release notes could not be read at ${notesPath}: ${error.message}`); }
  if (notes) {
    process.stdout.write(`RuvNet Brain ${manifest.version}\n\n`);
    const targetTuple = parseVersionTuple(manifest.version);
    if (targetTuple && resolved?.notesVersion && resolved.notesVersion[0] < targetTuple[0]) {
      process.stdout.write(
        `Note: Running RuvNet Brain ${manifest.version}; showing the newest bundled notes (${path.basename(notesPath)}).\n\n`,
      );
    }
    process.stdout.write(notes);
    if (!notes.endsWith('\n')) process.stdout.write('\n');
  }
}
