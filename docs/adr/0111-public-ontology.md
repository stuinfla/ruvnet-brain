---
id: ADR-111
title: A derived, fenced public ontology of the brain's stores and the code inside them
status: Proposed
date: 2026-12-12
updated: 2026-12-13
impl: built
authors: [Mathew Beane]
tags: [ontology, knowledge-graph, private-fence, cross-brain, agents]
relates: [ADR-092, ADR-098, ADR-108]
governs:
  - scripts/ontology.mjs
  - scripts/ontology-layer.mjs
  - scripts/ontology-manifests.mjs
  - scripts/ontology-roles.mjs
  - scripts/ontology-tag.mjs
  - scripts/ontology-copies.mjs
  - scripts/ontology-concepts.mjs
  - ontology/schema.yaml
  - ontology/ontology.public.json
  - tests/unit/ontology.test.mjs
  - tests/unit/ontology-layer.test.mjs
  - tests/unit/ontology-tag.test.mjs
  - tests/unit/ontology-pypi.test.mjs
  - tests/unit/ontology-copies.test.mjs
  - tests/unit/ontology-concepts.test.mjs
---

# ADR-111 — A derived, fenced public ontology of the brain's stores and the code inside them

**Status**: Proposed

**Related**: ADR-092, ADR-098, ADR-108

## Context

The brain answers questions from text. It has no machine-readable statement of what it contains: which stores exist, which GitHub repository each was built from, who owns it, which npm packages it publishes, and which short names point at it. That knowledge is spread over `SOURCE.json`, `kb/package-owners.json`, `kb/repo-aliases.json`, `kb/external-sources.json`, `kb/no-corpus-repos.json` and the per-repo capability and topic files. An agent that needs "who publishes `@claude-flow/neural`" or "is this a store or only a repo" has to know which of those files to read and how they combine.

A second brain (for example a private one kept by a team) cannot link its records to this one except by copying names. Without a stated key and a check, those links drift.

A store is also too coarse. `ruvector` is one store but holds hundreds of crates and packages, and the useful questions are about them: what kind of thing is this (a library, an application, a binding, a framework, an experiment), what is it written in, what does it depend on, and what would a change to it affect. The corpus already holds every `Cargo.toml` and `package.json` as indexed passages, so the answers are derivable without a model.

## Decision

1. **One derived file.** `scripts/ontology.mjs build` reads the corpus receipt (`SOURCE.json`, which lists one entry per public store) and the tracked `kb/` metadata and writes `ontology/ontology.public.json`: stores as records; repos, owners, npm packages and aliases as entities; and the code layer of point 7. Every edge names the file it was read from. The file is never edited by hand; a wrong fact is fixed in its input and the file is rebuilt. The same inputs give the same bytes.
2. **The store id is the join key.** A downstream ontology links to this one by writing a store id in a field such as `public_store`. The check for that link belongs to the downstream side and reads the ids from this file.
3. **The private fence is applied before anything is read, and checked after.** Stores in `kb/PRIVATE-STORES.json` are removed first. The checker fails if any private store name appears anywhere in the output, if the fence file is missing (the build refuses to run), or if a path from a developer machine appears. A store whose source was a local checkout is written with `source_origin: local-checkout` and no repository.
4. **The checker is part of the build.** `build` refuses to write a file that does not pass `check`. The tests plant thirteen kinds of damage to the store layer and sixteen to the code layer and require each to be reported.
5. **Agents ask it through one command**, `node scripts/ontology.mjs query ...`, which needs no model, no network and no server.
6. **A schema in ontology-anything's format** (`ontology/schema.yaml`) describes the same types, so facts extracted from new prose with that tool (which needs a model for prose) land in the same shape, each with a quote from its source.

7. **A code layer below the store.** From the `Cargo.toml`, `package.json`, `pyproject.toml` and `requirements.txt` passages and the indexed file names, the builder adds crates, npm packages and Python packages as entities (`part_of` their store), a `depends_on` edge from one crate or package to another (a Cargo `path` that lands in the same store is 1.0, a name held once in the store 0.9, a name held once in the corpus 0.65, a name held in several places no edge and counted), languages (`written_in`, counted in indexed files, not lines of code), roles (`classified_as`, with the named rule and the evidence on each edge; `is_a` between roles), and, only past a minimum count, shared topics (`tagged`) and shared outside dependencies (`uses`). Store fields such as `crates`, `languages`, `roles` and `depends_on_stores` are computed from the edges, and the checker fails if they disagree. Roles are inferences by rules in `scripts/ontology-roles.mjs`, never curated and never from a model; a manifest the corpus cut short caps a role at 0.5.
8. **The layer is reusable.** `scripts/ontology-layer.mjs`, `scripts/ontology-manifests.mjs` and `scripts/ontology-roles.mjs` take manifests, file counts and a set of store ids, and know nothing about this repo's data, so another brain can build the same layer over its own checkouts (`readTrees`) and check it with the same rules (`checkCodeLayer`). The private-store fence applies to the new material too: a crate, dependency, keyword or shared dependency whose name matches a private store is dropped and counted, never written.

9. **The search index can carry the ontology, without being re-embedded.** `scripts/ontology-tag.mjs` copies a store's `<store>.meta.json` and adds `unit` and `roles` to each chunk whose path sits inside a crate or package directory. It writes only to `--out`, and refuses an `--out` inside the corpus, so the installed index is never changed. `roleRank` is a proposal for a search worker (move hits from examples, experiments, benchmarks and test support behind the rest); it is not wired into search. Measured on `ruvector`: 28,516 of 37,495 chunks tagged (76%), and on two real queries the target file moved from rank 3 to 1 and from 4 to 3.

10. **Copies are linked, not merged.** A crate or package name held by several stores gets `same_as` edges from each copy to one canonical copy, chosen by a rule written on the edge, with a `match` level (manifest 0.9, version 0.75, name 0.5). A dependency on a name held by close copies resolves to the canonical copy at 0.6 (`copy-canonical`); different projects with one name stay ambiguous. A package.json with no name takes the name of its directory or store and is flagged `unnamed`. Measured: 184 `same_as` edges over 134 names, 10 dependencies resolved, 4 unnamed packages.
11. **Tags carry their version.** A tagged meta file names the tag format, the ontology schema and file hash, the hash of the meta it came from and the corpus receipt, and `ontology-tag.mjs --check` lists what no longer agrees, so a stale tag is detectable.
12. **Four concepts become nodes: domain, usage, complexity, completeness.** Like languages and roles, each is a small fixed table in `scripts/ontology-concepts.mjs`, and a store, crate or package points at it with `applies_in`, `used_as` and `rated` edges that carry the rule and the evidence (the matched words, the dependency, the file counts, the signs present and missing). Domain comes from whole words in keywords, name and description and from well-known dependencies; usage from roles, dependencies and dependents; complexity from indexed source files; completeness from a count of signs of finish. Complexity and completeness are indicators of what the corpus can see, not quality verdicts, with confidence capped at 0.8 and 0.7. A unit with no indexed source has no size. The reader now returns every indexed path (`paths`) so the counts can be made. Search chunks carry the domains and usages of their unit (tag format 2). Schema 1.2.

## Not decided here

- **Relations between projects that are only stated in prose** (one project wraps, extends or replaces another). Dependencies that a manifest declares are in the code layer. The rest should come from extraction that keeps only facts whose quote is found in the source, and from nowhere else. Until then the ontology says nothing about them rather than guess.
- **Lines of code and a curated "what is it".** Languages are file counts and roles are rule-based. A curated override, if wanted, would be a separate tracked input that the builder reads, not an edit to the output.
- **Shipping the file in the corpus bundle.** It is kept outside `kb/` so `scripts/build-bundle.mjs` is unaffected. Whether to bundle it is a release decision.
- **Regenerating the committed snapshot in CI.** The snapshot is built from an installed corpus, which CI does not have.

## Consequences

- The committed snapshot was built from corpus `v5.5.2`; its `source` block states the release and the SHA-256 of the receipt it read. It will lag the corpus until it is rebuilt; `node scripts/ontology.mjs build` is the whole procedure.
- The code layer is read from the installed corpus, so a rebuild needs it (`--no-crates` builds the store layer alone). The snapshot is about 7 MB because every classification and dependency keeps its evidence; the minimum counts for a topic and a shared dependency keep it from growing further.
- A manifest longer than one passage is read from its first passage only (156 of them in `v5.5.2`), so its dependency list is a lower bound.
- Two public crates named like a private store were left out and counted, not named.
- Aliases whose target is not a store in the corpus are reported under `skipped`, not turned into edges. Aliases for a private store are counted and not named.
- The brain's retrieval is unchanged. Nothing reads the ontology yet except the query command and the tests.

## Verification

- `npx vitest run tests/unit/ontology.test.mjs tests/unit/ontology-layer.test.mjs tests/unit/ontology-tag.test.mjs tests/unit/ontology-copies.test.mjs tests/unit/ontology-pypi.test.mjs tests/unit/ontology-concepts.test.mjs` (180 tests: the fence, the path rule, determinism, the damage cases, the dependency resolution levels, the roles, the scanners).
- `node scripts/ontology.mjs check` against the committed snapshot.
