// Only the two release specs use this cache. Each call gets independent Git refs,
// objects and working files; only pristine setup is reused, never effects under test.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeRepos as initializeRepos } from './issue-autofix-release-harness.mjs';

const templates = new Map();
const ownedRoots = new Set();

export function cleanupReleaseFixtures() {
  for (const root of ownedRoots) {
    fs.rmSync(root, { recursive: true, force: true });
    ownedRoots.delete(root);
  }
  templates.clear();
}

export function makeRepos(extraFiles = {}) {
  const key = JSON.stringify(Object.entries(extraFiles).sort(([a], [b]) => a.localeCompare(b)));
  if (!templates.has(key)) {
    const template = initializeRepos(extraFiles);
    ownedRoots.add(template.root);
    templates.set(key, template);
  }
  const template = templates.get(key);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autofix-rel-copy-'));
  ownedRoots.add(root);
  try {
    fs.cpSync(template.root, root, { recursive: true });
    // file:// remotes are absolute. Rebind both real clones to THIS private bare
    // origin, so a push/main change cannot affect another test or the template.
    for (const relative of ['seed/.git/config', 'cache/autofix-repo/.git/config']) {
      const config = path.join(root, relative);
      const before = fs.readFileSync(config, 'utf8');
      const oldUrl = 'file://' + template.origin;
      if (!before.includes(oldUrl)) throw new Error('fixture remote missing: ' + relative);
      fs.writeFileSync(config, before.replaceAll(oldUrl, 'file://' + path.join(root, 'origin.git')));
    }
    return Object.fromEntries(Object.entries(template).map(([name, value]) =>
      [name, typeof value === 'string' && value.startsWith(template.root) ? root + value.slice(template.root.length) : value]));
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    ownedRoots.delete(root);
    throw error;
  }
}
