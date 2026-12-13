// scripts/ontology-copies.mjs — the same crate or package held by more than one store (ADR-111).
//
// A name can appear in several stores because one project is vendored into another, or because a scaffold
// or a shared file was copied around (a Vite template, a repository gate). Left alone, every copy is its
// own unit: the real fan-in of a library is split across its copies, and a dependency on the name looks
// ambiguous. This finds the groups and says how alike the copies are; it never deletes a unit.
//
// match:  manifest  same version, same description and the same dependency names   -> 0.9
//         version   same version and description, dependencies differ                -> 0.75
//         name      the name alone                                                    -> 0.5 (may be a different project)
// The canonical copy of a group is chosen by rule, and the rule is written on every edge:
//   1. a store whose name is a prefix of the unit name (qudag-crypto -> qudag), the longest prefix first
//   2. otherwise the store holding the most units
//   3. otherwise the first store in alphabetical order
export const COPY_MATCH = { manifest: 0.9, version: 0.75, name: 0.5 };
/** Matches at or above this are alike enough to stand in for each other when a dependency name is ambiguous. */
export const COPY_STAND_IN = COPY_MATCH.version;

const depNames = (u) => [...new Set((u.deps ?? []).map((d) => d.real ?? d.name))].sort().join(',');

function pickCanonical(group, unitCount) {
  const ranked = group.map((u) => {
    const prefix = u.name.toLowerCase().replace(/^@[^/]+\//, '');
    const s = u.store.toLowerCase();
    const isPrefix = prefix === s || prefix.startsWith(`${s}-`) || prefix.startsWith(`${s}_`) || prefix.startsWith(`${s}.`);
    return { u, rule: isPrefix ? 'store-name-prefix' : 'most-units', prefix: isPrefix ? s.length : 0, n: unitCount.get(u.store) ?? 0 };
  }).sort((a, b) => b.prefix - a.prefix || b.n - a.n || (a.u.store < b.u.store ? -1 : a.u.store > b.u.store ? 1 : 0));
  const top = ranked[0];
  const how = top.prefix ? `store ${top.u.store} is named as a prefix of ${top.u.name}`
    : `store ${top.u.store} holds the most units (${top.n}) of the ${group.length} that hold ${top.u.name}`;
  return { canonical: top.u, how };
}

/**
 * units: built units ({ id, eco, store, name, version, description, deps, unnamed? }).
 * Returns { links: [{ from, to, match, confidence, evidence }], canonicalOf: Map(copy unitId -> { to: canonical unit, confidence }) }.
 * Only units with a real name of their own are considered, and only copies in different stores.
 */
export function findCopies(units) {
  const unitCount = new Map();
  for (const u of units) unitCount.set(u.store, (unitCount.get(u.store) ?? 0) + 1);
  const groups = new Map();
  for (const u of units) {
    if (u.unnamed || u.flavor === 'requirements') continue; // no name of its own: an install list is not a package
    const k = `${u.eco}|${u.name.toLowerCase()}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(u);
  }
  const links = []; const canonicalOf = new Map();
  for (const [, all] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    // one unit per store stands for that store; a store holding the name twice is not a cross-store copy
    const perStore = new Map();
    for (const u of all) if (!perStore.has(u.store)) perStore.set(u.store, u);
    const group = [...perStore.values()];
    if (group.length < 2) continue;
    const { canonical, how } = pickCanonical(group, unitCount);
    for (const u of group) {
      if (u === canonical) continue;
      const sameVersion = (u.version ?? null) === (canonical.version ?? null) && (u.description ?? null) === (canonical.description ?? null);
      const match = sameVersion && depNames(u) === depNames(canonical) ? 'manifest' : sameVersion ? 'version' : 'name';
      const alike = { manifest: 'the same version, description and dependency names', version: 'the same version and description, but different dependencies', name: 'only the name in common (version or description differ)' }[match];
      links.push({ from: u.id, to: canonical.id, match, confidence: COPY_MATCH[match], evidence: `${u.name} is held by ${group.length} stores with ${alike}; canonical copy: ${how}` });
      canonicalOf.set(u.id, { to: canonical, confidence: COPY_MATCH[match] });
    }
  }
  return { links, canonicalOf };
}
