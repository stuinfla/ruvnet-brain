// scripts/ontology-roles.mjs — what kind of thing is it? (ADR-111)
//
// Every role below is INFERRED by a named rule from what the manifests and the file list say, never curated
// and never read from a model. Each classification carries the rule, the evidence and a confidence, so a reader
// can see why a package was called a library and overrule it. The taxonomy itself (ROLES) is a fixed table:
// the ontology checker refuses a role that is not in it.

/** parent: the role this one is a kind of. scope: where it may be used (unit = crate or npm package, store, any). */
export const ROLES = {
  library: { parent: null, scope: 'any', about: 'Code other code imports. It has no entry point of its own.' },
  application: { parent: null, scope: 'any', about: 'Something you run: an app, a server or a tool with its own entry point.' },
  cli: { parent: 'application', scope: 'unit', about: 'An application driven from a terminal.' },
  binding: { parent: 'library', scope: 'unit', about: 'A library that exposes other code to a different language or runtime.' },
  'binding-wasm': { parent: 'binding', scope: 'unit', about: 'A binding for WebAssembly (browser or edge).' },
  'binding-node': { parent: 'binding', scope: 'unit', about: 'A native binding for Node.js.' },
  'binding-python': { parent: 'binding', scope: 'unit', about: 'A binding for Python.' },
  'binding-ffi': { parent: 'binding', scope: 'unit', about: 'A C-compatible library other languages can load.' },
  'proc-macro': { parent: 'library', scope: 'unit', about: 'A Rust procedural macro: code that writes code at compile time.' },
  benchmark: { parent: null, scope: 'unit', about: 'Measures other code. Not shipped as a product.' },
  example: { parent: null, scope: 'unit', about: 'A demo or sample that shows how something is used.' },
  'test-support': { parent: null, scope: 'unit', about: 'Helpers, fixtures or mocks for tests.' },
  experiment: { parent: null, scope: 'any', about: 'Marked, by its own words or version, as a prototype, proof of concept or research.' },
  monorepo: { parent: null, scope: 'store', about: 'One store that holds ten or more packages.' },
  framework: { parent: 'library', scope: 'store', about: 'A set of libraries meant to be built on, and called a framework, SDK or toolkit by its own manifests.' },
  content: { parent: null, scope: 'store', about: 'Mostly documents, prompts or knowledge. Little or no code.' },
};
export const ROLE_NAMES = Object.keys(ROLES);

const EXPERIMENT = /\b(experiment(?:al)?|prototype|proof[- ]of[- ]concept|poc|toy|spike|sandbox|playground)\b/i;
const BENCH_NAME = /(^|[-_/@])bench(es|marks?)?($|[-_/])/i;
const BENCH_DIR = /(^|\/)(benches|benchmarks?)(\/|$)/i;
const EXAMPLE_NAME = /(^|[-_/@])examples?($|[-_/])|[-_](demo|demos|sample|samples)$/i;
const EXAMPLE_DIR = /(^|\/)(examples?|demos?|samples?)(\/|$)/i;
const TEST_NAME = /(^|[-_/@])(tests?|testing|fixtures?|mocks?|test-utils?)($|[-_/])/i;
const TEST_DIR = /(^|\/)(tests?|fixtures?)(\/|$)/i;
const APP_DEPS = ['next', 'react', 'react-dom', 'vue', 'svelte', '@sveltejs/kit', 'express', 'fastify', 'koa', 'hono', 'vite', 'electron', 'astro', 'nuxt', '@nestjs/core', 'remix'];
const CLI_DEPS = ['clap', 'structopt', 'argh', 'pico-args', 'commander', 'yargs', 'inquirer', 'meow', 'cac'];

const mk = (role, confidence, rule, evidence) => ({ role, confidence, rule, evidence });
/** The mutually exclusive "what is it for" roles, shared by crates and npm packages. */
function purposeRole(name, dir) {
  if (BENCH_NAME.test(name) || BENCH_DIR.test(dir)) return mk('benchmark', 0.8, 'bench-name-or-dir', `name "${name}" or directory "${dir}" says benchmark`);
  if (EXAMPLE_NAME.test(name) || EXAMPLE_DIR.test(dir)) return mk('example', 0.8, 'example-name-or-dir', `name "${name}" or directory "${dir}" says example or demo`);
  if (TEST_NAME.test(name) || TEST_DIR.test(dir)) return mk('test-support', 0.7, 'test-name-or-dir', `name "${name}" or directory "${dir}" says tests or fixtures`);
  return null;
}
const marked = (name, description) => (EXPERIMENT.test(`${name} ${description ?? ''}`) ? EXPERIMENT.exec(`${name} ${description ?? ''}`)[0].toLowerCase() : null);

/** crate: { name, dir, version, publish, description, lib, bins, deps: Set of crate names } -> [{ role, confidence, rule, evidence }] */
export function classifyCrate(c) {
  const out = [];
  const nm = c.name; const has = (...names) => names.find((n) => c.deps.has(n));
  const lib = c.lib; const bins = c.bins ?? [];
  const purpose = purposeRole(nm, c.dir);
  if (lib?.procMacro) out.push(mk('proc-macro', 0.95, 'lib-proc-macro', '[lib] proc-macro = true'));
  else if (purpose) out.push(purpose);
  else {
    const bindings = [];
    const wasm = has('wasm-bindgen', 'wasm-bindgen-futures', 'js-sys', 'web-sys');
    const node = has('napi', 'napi-derive', 'neon');
    const py = has('pyo3');
    const types = lib?.crateTypes ?? [];
    // A wasm-bindgen dependency alone does not make a binding: many plain libraries build for wasm too
    // (a target-gated shim, an optional feature). It takes the dependency AND a signal that the crate is
    // the wasm face: a cdylib, or a -wasm name. A bare dependency leaves the crate a library.
    const wasmFace = types.includes('cdylib') ? 'builds a cdylib' : /-wasm$/i.test(nm) ? 'is named -wasm' : null;
    if (wasm && wasmFace) bindings.push(mk('binding-wasm', 0.85, 'dep-wasm-bindgen', `depends on ${wasm} and ${wasmFace}`));
    else if (/-wasm$/i.test(nm)) bindings.push(mk('binding-wasm', 0.65, 'name-suffix-wasm', `name "${nm}" ends in -wasm`));
    // The same rule for node and python: the binding library alone does not make a binding, because a core
    // crate can offer an optional napi or pyo3 feature. It takes the dependency AND a cdylib or a matching name.
    const face = (re, what) => (types.includes('cdylib') ? 'builds a cdylib' : re.test(nm) ? `is named ${what}` : null);
    const nodeFace = face(/-(node|napi)$/i, '-node or -napi');
    const pyFace = face(/-(py|python)$/i, '-py or -python');
    if (node && nodeFace) bindings.push(mk('binding-node', 0.9, 'dep-napi', `depends on ${node} and ${nodeFace}`));
    else if (/-(node|napi)$/i.test(nm)) bindings.push(mk('binding-node', 0.65, 'name-suffix-node', `name "${nm}" ends in -node or -napi`));
    if (py && pyFace) bindings.push(mk('binding-python', 0.9, 'dep-pyo3', `depends on pyo3 and ${pyFace}`));
    else if (/-(py|python)$/i.test(nm)) bindings.push(mk('binding-python', 0.65, 'name-suffix-python', `name "${nm}" ends in -py or -python`));
    // C ABI only counts when the crate is nothing but the C face: no rlib/lib beside the cdylib/staticlib,
    // or a -ffi / -sys name. A library that also ships a cdylib stays a library.
    const cAbi = types.some((t) => t === 'cdylib' || t === 'staticlib');
    const alsoRust = types.some((t) => t === 'lib' || t === 'rlib');
    if (!bindings.length && cAbi && (!alsoRust || /-(ffi|sys)$/i.test(nm))) bindings.push(mk('binding-ffi', 0.6, 'crate-type-ffi', `[lib] crate-type ${types.join(', ')}${alsoRust ? ' and a -ffi/-sys name' : ''}`));
    out.push(...bindings);
    const both = !!lib && bins.length > 0;
    const cli = has(...CLI_DEPS);
    const where = c.binSource === 'file' ? 'a src/main.rs or src/bin file is indexed' : `${bins.length} [[bin]] section(s)`;
    if (bins.length && (cli || /-cli$/i.test(nm))) out.push(mk('cli', both ? 0.65 : 0.8, 'bin-and-cli', `${where} and ${cli ? `depends on ${cli}` : 'a -cli name'}`));
    else if (bins.length) out.push(mk('application', both ? 0.55 : 0.8, both ? 'bin-beside-lib' : 'bin-only', `${where}${both ? ', beside a library' : ' and no library'}`));
    else if (/-cli$/i.test(nm)) out.push(mk('cli', 0.55, 'name-suffix-cli', `name "${nm}" ends in -cli`));
    if (!bindings.length && (lib || !bins.length)) {
      const how = lib?.source === 'file' ? mk('library', 0.8, 'lib-file', 'a src/lib.rs is indexed') : lib ? mk('library', 0.85, 'lib-section', 'has a [lib] section') : mk('library', 0.5, 'default-library', 'no binary and no other role, so a library by default');
      out.push(how);
    }
  }
  const word = marked(nm, c.description);
  if (word) out.push(mk('experiment', 0.55, 'experiment-marker', `name or description says "${word}"`));
  else if (c.publish === false && /^0\.0\./.test(c.version ?? '')) out.push(mk('experiment', 0.4, 'unpublished-0.0', `version ${c.version} and publish = false`));
  return out;
}

/** npm: { name, dir, bins, scripts, deps: Set, devDeps: Set, description } */
export function classifyNpm(n) {
  const out = [];
  const purpose = purposeRole(n.name, n.dir);
  if (purpose) out.push(purpose);
  else {
    const all = new Set([...n.deps, ...n.devDeps]);
    const cli = CLI_DEPS.find((d) => n.deps.has(d));
    if (n.bins.length) out.push(mk('cli', 0.9, 'bin-field', `package.json bin: ${n.bins.slice(0, 3).join(', ')}`));
    else {
      const fw = APP_DEPS.find((d) => all.has(d));
      const run = ['start', 'dev', 'serve'].find((s) => s in n.scripts);
      if (run && fw) out.push(mk('application', 0.65, 'script-and-framework', `script "${run}" and depends on ${fw}`));
      else if (n.scripts.start) out.push(mk('application', 0.5, 'start-script', 'has a "start" script'));
      else out.push(mk('library', 0.45, 'default-library', cli ? 'no bin field; treated as a library by default' : 'no bin field, no start script: a library by default'));
    }
  }
  const word = marked(n.name, n.description);
  if (word) out.push(mk('experiment', 0.55, 'experiment-marker', `name or description says "${word}"`));
  return out;
}

const PY_CLI_DEPS = ['click', 'typer', 'fire', 'docopt', 'argparse', 'cleo', 'plac', 'rich-click', 'cliff'];
const PY_WEB_DEPS = ['fastapi', 'flask', 'django', 'streamlit', 'gradio', 'starlette', 'sanic', 'quart', 'bottle', 'falcon', 'pyramid', 'litestar', 'dash', 'chainlit', 'nicegui', 'flet', 'uvicorn', 'gunicorn', 'hypercorn', 'daphne'];

/**
 * pypi: { name, dir, scripts: [console entry point names], deps: Set (required), devDeps: Set, description, bare, container }
 * Names in deps are PEP 503 normalised. bare is true for a requirements.txt, which is an install list and not a package,
 * so it gets lower confidence and says so; container is true when a Dockerfile, compose file or Procfile is indexed beside it.
 */
export function classifyPypi(p) {
  const out = [];
  const purpose = purposeRole(p.name, p.dir);
  const bare = p.bare ? 'a requirements.txt is an install list, not a package' : null;
  const cap = (n) => (bare ? Math.min(n, 0.5) : n);
  const note = (e) => (bare ? `${e}; ${bare}, so a lower bound` : e);
  if (purpose) out.push(purpose);
  else {
    const scripts = p.scripts ?? [];
    const cli = PY_CLI_DEPS.find((d) => p.deps.has(d));
    const web = PY_WEB_DEPS.find((d) => p.deps.has(d));
    if (scripts.length) out.push(mk('cli', cap(0.9), 'console-scripts', note(`console entry points: ${scripts.slice(0, 3).join(', ')}`)));
    else if (cli) out.push(mk('cli', cap(0.6), 'dep-cli-library', note(`depends on ${cli}`)));
    if (web) out.push(mk('application', cap(0.65), 'dep-web-framework', note(`depends on ${web}`)));
    else if (p.container && !scripts.length) out.push(mk('application', cap(0.55), 'container-file', note('a Dockerfile, compose file or Procfile is indexed in the same directory')));
    if (!out.length) out.push(bare ? mk('library', 0.35, 'requirements-install-list', `${bare}; no entry point, web framework or container file, so a library by default`) : mk('library', 0.6, 'default-library', 'a package with no console entry point, web framework or container file: a library by default'));
  }
  const word = marked(p.name, p.description);
  if (word) out.push(mk('experiment', 0.55, 'experiment-marker', `name or description says "${word}"`));
  return out;
}

/**
 * store: { name, packages: [{ roles: Set, description, keywords: [] }], files: { language: n, '#docs': n }, internalDeps: number }
 * Two kinds of answer: its shape (monorepo) and its purpose (framework, application, library, experiment, content).
 */
export function classifyStore(s) {
  const out = [];
  const total = s.packages.length;
  const code = Object.entries(s.files ?? {}).filter(([k]) => !k.startsWith('#')).reduce((a, [, n]) => a + n, 0);
  const docs = s.files?.['#docs'] ?? 0;
  const roleCount = (...names) => s.packages.filter((p) => names.some((r) => p.roles.has(r))).length;
  if (total >= 10) out.push(mk('monorepo', 0.9, 'ten-or-more-packages', `${total} packages in one store`));
  if (!total) {
    if (docs + code > 0 && code / (docs + code) < 0.1) out.push(mk('content', 0.7, 'mostly-docs', `${docs} document files against ${code} code files`));
    return out;
  }
  const apps = roleCount('application', 'cli');
  const libs = roleCount('library', 'binding', 'binding-wasm', 'binding-node', 'binding-python', 'binding-ffi', 'proc-macro');
  const frameworkWord = s.packages.map((p) => `${p.description ?? ''} ${(p.keywords ?? []).join(' ')}`).find((t) => /\b(framework|sdk|toolkit)\b/i.test(t));
  const allExperiments = s.packages.every((p) => p.roles.has('experiment'));
  if (total >= 10 && libs >= 5 && s.internalDeps >= 5 && frameworkWord) out.push(mk('framework', 0.6, 'monorepo-and-framework-word', `${libs} libraries, ${s.internalDeps} dependencies between packages, and a manifest says "${/\b(framework|sdk|toolkit)\b/i.exec(frameworkWord)[0].toLowerCase()}"`));
  else if (apps > 0 && apps >= libs) out.push(mk('application', 0.65, 'apps-outnumber-libraries', `${apps} runnable package(s) against ${libs} librar${libs === 1 ? 'y' : 'ies'}`));
  else if (libs > 0) out.push(mk('library', 0.6, 'libraries-dominate', `${libs} librar${libs === 1 ? 'y' : 'ies'} against ${apps} runnable package(s)`));
  if (total <= 3 && allExperiments) out.push(mk('experiment', 0.6, 'all-packages-experiments', `every one of its ${total} package(s) is marked as an experiment`));
  else if (/(^|[-_])(experiment|poc|prototype|playground|sandbox|spike)($|[-_])/i.test(s.name)) out.push(mk('experiment', 0.5, 'store-name', `store name "${s.name}" says experiment`));
  return out;
}
