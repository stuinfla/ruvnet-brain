#!/usr/bin/env node
// scripts/ontology-visibility.mjs — checks that every repository the ontology names is public on GitHub.
//
//   node scripts/ontology-visibility.mjs [FILE]      (needs the gh CLI, signed in; asks GitHub only for repo visibility)
//
// The fence in kb/PRIVATE-STORES.json is a list somebody has to keep current. This is the check that does not rely on
// anyone remembering: it asks GitHub about every repo entity in the ontology and fails when one is not public and not
// already listed in ontology/excluded-stores.json. Exit 0 = every named repo is public (or fenced out).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Pure: `visibilityOf(owner/name)` returns 'public' or anything else; returns the repos that are not public. */
export function auditVisibility(repos, visibilityOf) {
  const notPublic = []; const unknown = [];
  for (const r of [...new Set(repos)].sort()) {
    let v;
    try { v = visibilityOf(r); } catch { unknown.push(r); continue; }
    if (v !== 'public') notPublic.push({ repo: r, visibility: v ?? 'unknown' });
  }
  return { notPublic, unknown };
}

/** The repositories the ontology names: its repo entities plus each store record's source repository. */
export function namedRepos(o) {
  const out = new Set();
  for (const e of o.entities ?? []) if (e.kind === 'repo' && /^[^/]+\/[^/]+$/.test(e.name ?? '')) out.add(e.name);
  for (const r of o.records ?? []) if (/^[^/]+\/[^/]+$/.test(r.source_repo ?? '')) out.add(r.source_repo);
  return [...out];
}

const ghVisibility = (repo) => {
  const out = execFileSync('gh', ['api', `repos/${repo}`, '--jq', '.visibility'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return out.trim();
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2] ?? path.join(ROOT, 'ontology', 'ontology.public.json');
  const o = JSON.parse(fs.readFileSync(file, 'utf8'));
  const { notPublic, unknown } = auditVisibility(namedRepos(o), ghVisibility);
  if (notPublic.length || unknown.length) {
    for (const x of notPublic) console.error(`NOT PUBLIC ${x.repo} (${x.visibility})`);
    for (const x of unknown) console.error(`COULD NOT CHECK ${x}`);
    process.exit(1);
  }
  console.log(`OK: every repository the ontology names is public (${namedRepos(o).length} checked)`);
}
