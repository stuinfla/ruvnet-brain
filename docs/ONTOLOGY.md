# The public ontology

## In plain words

Think of the brain as a huge library. Search is the librarian who reads the books and tells you what is in them. The ontology is the **card catalogue**: a short, exact list of which books exist, who wrote each one, what other names people call it, and which shelf it sits on. The word "ontology" just means that kind of map of "what things exist and how they connect".

Why it helps:

- **Agents stop guessing names.** "Is `rvf` a project, or a nickname?" is one lookup, and the answer is the same every time: `ruvector` has the alias `rvf`.
- **"Who owns this package?" has a real answer.** `@claude-flow/neural` belongs to the `ruflo` store. No searching, no hallucinated answer.
- **It goes below the project, down to each crate and package.** `ruvector` is not one thing: it holds 388 Rust crates and 129 npm packages. For each one the catalogue says what kind of thing it is (a library, an app, a command line tool, a WebAssembly binding, a benchmark, an example, an experiment), what it depends on, and what depends on it. "What breaks if I change `ruvector-core`?" is one lookup: 49 crates depend on it.
- **It says what everything is written in, and what is a framework.** Every project has a language mix and a role such as library, application, monorepo or framework, so "show me every project that is mostly Go" or "every WebAssembly binding" is a list, not a hunt.
- **It tells you what the brain does *not* know.** If a name is not in the catalogue, the tool says so (exit code 1) instead of handing back a near miss.
- **It cannot leak.** A check fails the build if any private store, local file path or `file://` link ends up in it, and the same input always gives the same file. A second check, `node scripts/ontology-visibility.mjs`, asks GitHub whether every repository the ontology names is public. A store whose repository is not public is listed in `ontology/excluded-stores.json` and left out of the ontology: it is not read, none of its crates or packages appear, and its name is in none of the output.

What it is not: it does not explain what a project does (search does that), and its "kind of thing" labels are **rule-based guesses with the evidence attached**, not facts someone wrote down. Nothing in retrieval reads it yet, so it changes no existing behaviour.

### See it

The catalogue is a set of **nodes** (things) joined by **edges** (labelled arrows). Each edge is one fact. These four drawings are animated. Reload the page to replay them.

**1. One fact, as a node, an edge and a node.** Four of the edge kinds are listed at the bottom; the table further down has them all.

![A store node joined to a repo node by an arrow labelled built_from, read as a sentence, with four edge kinds listed.](../assets/diagrams/ontology-node-and-edge.svg)

**2. Walking up the tree.** Start at an npm package and climb to its owner in three hops. Every box and label is real data from the snapshot. A dashed line means "more of the same".

![A tree: owner ruvnet at the top, repo ruvnet/ruflo, store ruflo, and two npm packages. A dot climbs from the package to the owner in three steps.](../assets/diagrams/ontology-walk-up-the-tree.svg)

**3. A hit and a miss.** `find rvf` finds the `ruvector` store because `rvf` is a nickname. `find zzznotathing` finds nothing and says so with exit code 1.

![An agent asks two questions. One returns ruvector, the other returns no match.](../assets/diagrams/ontology-hit-and-miss.svg)

**4. Down into the crates.** One store, three of its 388 crates, what kind of thing each is, which one depends on which, and how many depend on the library at the bottom. The bar shows the language mix.

![The ruvector store with three crates under it: a command line tool, a WebAssembly binding and a library. An arrow shows the binding depends on the library, and a note says 49 crates depend on the library.](../assets/diagrams/ontology-down-into-crates.svg)

## The details

A machine-readable map of what the brain contains: its stores, the GitHub repository each one was built from, who owns that repository, which npm packages a store publishes, which short names point at it, and now the crates and npm packages inside each store, what each is, what it is written in and what it depends on. Decision record: [ADR-111](adr/0111-public-ontology.md).

It is built from files already in this repo plus the corpus receipt (`SOURCE.json`) and the `Cargo.toml` and `package.json` passages of the installed corpus. It needs no model, no network and no server. Nothing in retrieval reads it yet.

## What is in it

`ontology/ontology.public.json`, built from corpus `v5.5.2` (schema 1.2): 207 stores, 2,657 entities, 32,549 edges.

| Entity | Count | What it is |
|---|---|---|
| `crate` | 1,338 | A Rust crate, from its `Cargo.toml`, in 69 stores |
| `npm` | 656 | An npm package, from its `package.json`, in 117 stores |
| `pypi` | 146 | A Python package, from its `pyproject.toml` or `requirements.txt`, in 76 stores. A requirements list that names no package becomes a unit named after its directory; nothing can depend on it, and its roles are capped at 0.5 |
| `repo`, `owner`, `package`, `alias` | 210, 4, 3, 5 | As before: where a store came from, who owns it, what it publishes, what it is also called |
| `language` | 9 | rust, typescript, javascript, python, go, c, cpp, html, swift |
| `role` | 14 | The fixed "kind of thing" list (see below) |
| `domain` | 16 | What it applies to: vector search, AI agents, cryptography, quantum, embedded systems and so on |
| `usage` | 9 | What it is used as: a part inside other code, a command, a service, an agent tool, a demo |
| `complexity` | 5 | How big: tiny, small, medium, large, huge |
| `completeness` | 4 | How many signs of finish: stub, early, working, polished |
| `topic` | 173 | A keyword or category that at least 8 crates or packages carry |
| `external` | 65 | A dependency that at least 40 crates or packages use (`serde`, `tokio`, `react`, ...) |

| Edge | Meaning | Read from |
|---|---|---|
| `built_from` | store → the GitHub repo it was built from | `SOURCE.json`, `kb/external-sources.json` |
| `owned_by` | repo → its GitHub user or organisation | the repo's own name |
| `publishes` | store → an npm package or `@scope/*` | `kb/package-owners.json` |
| `alias_of` | a short name → the store it means | `kb/repo-aliases.json` |
| `part_of` | crate, npm or Python package → the store that holds it | the manifest's own path |
| `depends_on` | crate → crate, npm → npm, or Python → Python package (names compared by PEP 503 rules) | the manifest's dependency lists |
| `written_in` | store → language, with `files` and `share` | the indexed file names |
| `classified_as` | store, crate or package → role, with the `rule` that decided it | manifests and file names |
| `is_a` | role → the broader role it is a kind of | the fixed role taxonomy |
| `same_as` | a crate or package → the canonical copy of the same name held by another store, with `match` | the names, versions, descriptions and dependency lists |
| `applies_in` | store, crate or package → domain, with the `rule` and the words or dependency that matched | the name, description, keywords and dependencies |
| `used_as` | crate or package → usage | its roles, dependencies and how many others depend on it |
| `rated` | store, crate or package → a complexity or a completeness level, with what was `measured` | the indexed file list and the manifest |
| `tagged` | crate or package → topic | the manifest's keywords and categories |
| `uses` | crate or package → a shared outside dependency, with `scopes` | the manifest's dependency lists |

Each store record also carries `store_class`, `source_commit`, `built_utc`, the capability questions in `kb/capability.<repo>.json` (`truth: yes` means the project really does this; `no` means it is outside its domain), the topics in `kb/l2-topics.<repo>.json`, and fields **computed from the edges**: its `crates`, `npm_packages`, `languages`, `primary_language`, `roles`, `depends_on_stores` and `depended_on_by_stores`. The edges are the single source; the checker fails if a record field and the edges disagree.

### The same crate in several stores

135 names are held by more than one store: a project vendored into another, or a scaffold or shared file copied around (`qudag-crypto` sits in `qudag`, `daa` and `synaptic-mesh`; one release gate is in 14 stores). Without a link every copy is its own unit and the real fan-in of a library is split across them. A `same_as` edge runs from each copy to one canonical copy, and `match` says how alike they are:

| `match` | What agrees | Confidence |
|---|---|---|
| `manifest` | version, description and dependency names | 0.9 |
| `version` | version and description, but different dependencies | 0.75 |
| `name` | the name only (it may be a different project) | 0.5 |

The canonical copy is chosen by a rule that is written on the edge: a store whose name is a prefix of the unit name (`qudag` for `qudag-crypto`), else the store holding the most units, else the first alphabetically. Nothing is merged or deleted; every copy stays a unit. A dependency on a name held by close copies (`manifest` or `version`) lands on the canonical copy at 0.6, which is how 10 dependencies that were ambiguous now resolve.

A `package.json` with no `name` of its own (the corpus then writes the file name) is named after the directory it lives in, or after the store at the repository root, and carries `unnamed: true`. It is never a copy of anything and nothing depends on it by name.

### How a dependency becomes an edge

| How it was matched | Confidence |
|---|---|
| A Cargo `path = "../core"` that lands on a crate in the same store | 1.0 |
| The dependency's name is held exactly once in the same store | 0.9 |
| The name is held exactly once in the whole corpus | 0.65 |
| The name is held in more than one place, and every holder is a close copy (see below) of one canonical copy | 0.6, to the canonical copy |
| The name is held in more than one place, and they are different projects | no edge; counted as ambiguous (137 times) |
| The name is held nowhere (`serde`, `react`) | no edge; the name is listed on the unit as `external_deps` |

### What kind of thing is it (roles)

A crate or package can have more than one role (a library with a command line tool beside it is both). A store gets a role too. Roles come from rules in `scripts/ontology-roles.mjs`, never from a model and never by hand, and each `classified_as` edge records the `rule` and the `evidence` that triggered it.

| Role | Applies to | Rule of thumb |
|---|---|---|
| `library` | crate, package, store | has a `[lib]` or `src/lib.rs`, or nothing else to be |
| `application` | crate, package, store | has a binary and no library (or an npm `start` or `dev` script with a web or server dependency) |
| `cli` | crate, package | a binary plus a command line parser dependency or a `-cli` name; for npm, a `bin` field |
| `binding` (`-wasm`, `-node`, `-python`, `-ffi`) | crate | depends on `wasm-bindgen`, `napi`, `pyo3`, or builds a `cdylib` |
| `proc-macro` | crate | `[lib] proc-macro = true` |
| `benchmark`, `example`, `test-support` | crate, package | its name or folder says so |
| `experiment` | crate, package, store | its name or description says prototype, proof of concept, experimental, spike, sandbox; or version `0.0.x` and unpublished |
| `monorepo` | store | ten or more crates and packages in one store |
| `framework` | store | a monorepo of libraries with at least five dependencies between its own packages, and a manifest that says framework, SDK or toolkit |
| `content` | store | mostly documents, with little or no code |

`binding` is a kind of `library` and `cli` is a kind of `application`; the `is_a` edges say so, and `query role library` lists the narrower roles under it.

### How it applies, what it is used as, how big, how finished

Like the languages and roles, four more ideas are nodes of their own, so a question such as "which tiny, polished libraries apply to vector search" is a few lookups and not a search through text. Each one is a short fixed list, and each edge says which rule made it and what it measured. None of it comes from a model.

| Idea | Values | How it is decided |
|---|---|---|
| **Domain** (`applies_in`) | `vector-search`, `ai-agents`, `llm-inference`, `machine-learning`, `mcp-tooling`, `cryptography-security`, `distributed-p2p`, `quantum`, `embedded-systems`, `sensing-signal`, `science-simulation`, `graph-algorithms`, `data-storage`, `web-browser`, `developer-tools`, `streaming-realtime` | Whole words in the keywords (0.8), the name (0.75) or the description (0.65), or a well-known dependency (0.6). A second, different hit adds 0.05; the top is 0.9; at most three domains. A store takes the domains that at least two of its units, or a quarter of them, carry; a store with no units is read from its own name at 0.6 |
| **Usage** (`used_as`) | `embedded-in-code`, `command-line`, `standalone-app`, `network-service`, `agent-tool`, `browser-runtime`, `plugin-or-integration`, `learning-material`, `measurement` | From the roles, the dependencies (a server framework, an MCP library) and how many other crates or packages here depend on it. A library that nothing depends on is said so and rated lower |
| **Complexity** (`rated`) | `tiny` (up to 3 source files), `small` (15), `medium` (60), `large` (250), `huge` | Indexed source files under the unit's directory, with tests and examples counted apart. A unit with no source indexed is left unrated, not called tiny. Close to a line, or cut short, 0.6; a package at the store root, which also counts everything that is not in a nested package, 0.5. A store is rated by its total code files |
| **Completeness** (`rated`) | `stub`, `early`, `working`, `polished` | A count of signs: a description, a licence, a README, tests (two points), a changelog, three or more docs, examples, CI, a version of 0.1 or more and a version of 1.0 or more. The edge lists what is missing. A version or licence that a workspace root sets (`version.workspace = true`) counts as present |

Complexity and completeness are **indicators of what the corpus can see**, not a verdict on quality: a crate can be excellent and have no changelog indexed. Confidence never passes 0.8 for size or 0.7 for finish. The same four are put on the search chunks (see below), so a search can be narrowed to, say, `domain = quantum`.

### What it does not say

- **Languages are counts of indexed files by extension, not lines of code**, and they cover what the corpus indexed, which is not always every file. Documents are counted apart (`doc_files`).
- **Roles are inferences**, with the rule and evidence on every edge. Treat a role with confidence under 0.65 as a hint.
- **A manifest longer than one passage is only read from its first passage** (156 of them), so its dependency list is a lower bound and its roles are capped at 0.5. The unit is marked `manifest_truncated`.
- **A dependency can only link to a crate or package the corpus holds.** Everything else stays a name on the unit.
- **Two public crates whose names equal a private store's name were left out** and counted (`private_name_units_dropped`), so the private store list is never repeated here.
- **`ruvector` has no repo and no owner** in the data: it is a store built from a local checkout, and a path on a developer machine is never written. The project is still reachable by store id, its crates and its aliases.
- **Domains are keywords and dependencies, not understanding.** A package that says `sensing` in its description is filed under sensing even if it only draws a display. The `rule` and the matched words are on every edge so a wrong one can be found and the rule changed.
- **Size is the corpus's view.** A crate with no source files indexed (about 100 of them) has no size at all.
- Facts from prose (what a project does, which project is "built on" which) are not here. See [Add facts from prose](#add-facts-from-prose).

## Ask it

```bash
npm run ontology:query -- package @claude-flow/neural     # an exact entry beats the @scope/* wildcard
# { "store": "ruflo", "via": "@claude-flow/neural" }

npm run ontology:query -- find rvf                        # store id, alias, package, repo, crate, role, then text
# ruvector   alias rvf
# topic:rvf  topic
# rvface     store name contains
# agentdb    mentions: Does AgentDB persist agent memory in a single RVF file?

npm run ontology:query -- store ruvector --json           # one record plus its edges
npm run ontology:query -- neighbors owner:proffesor-for-testing
```

Down into the crates and packages:

```bash
npm run ontology:query -- crate ruvector-wasm --json      # what it is, what it needs, what needs it
# roles: ["binding-wasm"]; depends_on: ruvector-core, ruvector-collections, ruvector-filter (all by path, confidence 1.0)

npm run ontology:query -- crate ruvector-core --json      # depended_on_by lists the 49 crates that need it
npm run ontology:query -- npm @metaharness/kernel --json  # npm packages work the same way
npm run ontology:query -- pypi some-package --json        # and Python packages
npm run ontology:query -- domain vector-search             # everything that applies to vector search, grouped by what it is
npm run ontology:query -- usage command-line               # every crate and package that is run from a terminal
npm run ontology:query -- complexity huge                  # the largest units
npm run ontology:query -- completeness polished            # the units with the most signs of finish

npm run ontology:query -- role framework                  # every store with that role
# agentic-flow, agentic-robotics, daa, metaharness, midstream, ruflo, ruv-fann, ruvector, ruview, ...
npm run ontology:query -- role binding-wasm --json        # the crates with that role; `role library` lists the narrower roles under it (binding, framework)
npm run ontology:query -- language go                     # agentic-flow, alienator, code-mesh
npm run ontology:query -- topic hnsw                      # crates and packages tagged with it
npm run ontology:query -- external serde                  # who uses a shared dependency, and under which scopes
```

Exit code 1 means "no match"; say so rather than guessing a nearby answer.

### For agents

- Use it for **where things live, what they are called, what they are made of and how they connect**: which store owns a package, which crates make up a store, what a crate depends on, what would be affected by changing it, what a project is written in. Use search for **what a project does**.
- A `classified_as` role, and the language mix, are inferences and counts. Quote the role with its `rule` or say "classified as a library by the lib-file rule"; do not state it as a fact the maintainers wrote. A low-confidence edge (under 0.65) is a hint.
- A `depends_on` edge with `resolution: cross-store-name` is a name match across projects: say "probably", not "does".
- No edge between two crates does **not** mean no dependency: the corpus may have cut the manifest short (`manifest_truncated`), or the name was held in several places (counted as ambiguous).
- The `capabilities` on a store are the brain's own yes/no questions for that project, not a feature list. Do not present a missing capability as "unsupported".
- Check the `source` block first: `release_tag` is the corpus the file was built from. If the installed brain is newer, rebuild before relying on a recent store.
- Do not edit `ontology.public.json`. Fix the input and rebuild.
- Private stores (`kb/PRIVATE-STORES.json`) are not in it and must not be added to it.

## Rebuild and check

```bash
npm run ontology:build     # reads ~/.cache/ruvnet-brain/kb/SOURCE.json and the passages beside it; --source and --corpus choose others
npm run ontology:check     # exit 1 on any problem
npx vitest run tests/unit/ontology.test.mjs tests/unit/ontology-layer.test.mjs
```

`build` refuses to write a file that fails the check. The check fails if a private store name appears anywhere, if a path from a developer machine appears, if an edge points at nothing, if a record field disagrees with the edges, if a role is not in the taxonomy or is on the wrong kind of thing, or if the counts are wrong. The SHA-256 of the receipt is in the file, so a rebuild can be compared with a commit.

The receipt must list the stores (`SOURCE.json` from an installed corpus does; the copy tracked in `kb/` does not). The Cargo and npm manifests come from `<store>.passages.jsonl` files beside it, so a rebuild needs the installed corpus; `--no-crates` builds the store-level layer without it. The file is about 7 MB because every classification and dependency keeps its evidence.

## Use it as a base for another brain or app

The ontology is meant to be built on. There are two ways in, and neither lets the downstream project see anything it should not.

**Read the file.** `ontology/ontology.public.json` is plain JSON with a `schema_version` and a `source` block that says which corpus it came from. `scripts/ontology.mjs` exports the query functions (`find`, `describe`, `neighbors`, `unitInfo`, `members`, `packageOwner`) so a tool can ask questions without re-implementing the edge rules.

**Link to it by store id.** The store id is the join key. A downstream ontology writes a store id in a field (for example `public_store`) and verifies it against this file:

```js
const pub = new Set(JSON.parse(fs.readFileSync('ontology/ontology.public.json', 'utf8')).records.map((r) => r.id));
for (const rec of downstream.records) if (rec.public_store && !pub.has(rec.public_store)) problems.push(`${rec.repo}: ${rec.public_store} is not a public store`);
```

**Build the same layer over your own checkouts.** `scripts/ontology-layer.mjs` (`buildCodeLayer`, `checkCodeLayer`), `scripts/ontology-manifests.mjs` (`readTrees` for a folder of checkouts, `readCorpus` for this brain's corpus) and `scripts/ontology-roles.mjs` have no dependency on this repo's data. Give `readTrees` a folder of repositories and it returns the same crates, npm packages, languages, roles and edges, in the same shape, checked by the same rules. A downstream brain keeps its own private facts in its own files; nothing here reads from it.

## Put it on the search index

The search index lists every chunk it holds with a path. The ontology knows which crate or package owns each directory, so the two can be joined: each chunk gets the id, roles, domains and usages of the unit that holds its path.

```bash
npm run ontology:tag -- --store ruvector --out ./tagged     # one store
npm run ontology:tag -- --all --out ./tagged                # every store that has crates or packages
```

It writes `<store>.meta.tagged.json` into `--out` and nothing else. It never writes into the corpus (an `--out` inside it is refused), and it does not embed anything again, so the `.rvf` files are untouched. On `ruvector`, 76% of the chunks sit inside a unit; the rest are repository-level documents.

Each tagged file says what it was built from, in its `ontology` block: the tag format, the ontology schema, the SHA-256 of the ontology file and of the `meta.json` that was tagged, and the corpus the ontology was read from (brain version, release tag, receipt SHA-256). A chunk inside a copied unit also carries `canonical`, so a search can fold hits from vendored copies into one. To find out whether a tagged file has gone stale:

```bash
npm run ontology:tag -- --check ./tagged/ruvector.meta.tagged.json    # exit 1 and a list of what no longer agrees
```

What it is for: a search can say which crate a hit belongs to and what that crate is, and it can put examples and benchmarks behind the library when the question is how something works. `roleRank()` in the same file is a small proposal for that ordering. It is not part of search yet. On two real queries it moved the library file from rank 3 to 1 and from 4 to 3, which shows the effect is real but is too small a sample to size.

## Add facts from prose

`ontology/schema.yaml` describes the same types in the format of [ontology-anything](https://github.com/gogoymh/ontology-anything), a Rust tool that turns files into an ontology and keeps a fact only if its quote is found in the source. Table-shaped data needs no model. Prose does.

```bash
# verified on 25 rows with the columns store,repo,owner: 25 Store, 25 Repo, 2 Owner entities;
# BUILT_FROM and OWNED_BY relations; 0 model calls
ontology-anything extract stores.csv --schema ontology/schema.yaml -m strict --offline

# prose (a primer, an ADR): needs a model; set the provider as described in the tool's config.example.toml
ontology-anything extract kb/ruflo-primer.md --schema ontology/schema.yaml -m strict
```

Read `held` in the output: those are facts the tool could not ground, with the reason. In our testing of v0.1.0 on a different dataset the tool merged some short names into longer names that contain them, and passing the names in `--known-entities` did not stop it. Review every `conflict` in `held` before accepting a merged entity.

To add a new edge type, change `EDGE_TYPES` in `scripts/ontology.mjs`, `ontology/schema.yaml`, the builder and the checker together, and add the case to `tests/unit/ontology.test.mjs` (stores) or `tests/unit/ontology-layer.test.mjs` (crates, packages, roles). To add a role, add it to `ROLES` and its rule to `scripts/ontology-roles.mjs`.
