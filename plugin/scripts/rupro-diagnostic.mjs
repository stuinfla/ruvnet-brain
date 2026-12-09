// rupro-diagnostic.mjs — Read-only setup & health diagnostic for RuPro (RuFlo UI by Cognitum).
//
// Checks host compatibility, RuPro.app installation & version, persistent runtime state
// (ai.ruflo.desktop), ~/.rupro/setup/prereqs.lock, coding agent CLIs (claude, codex, gemini,
// ruflo, gh, git, node), and RuvNet Brain RuPro knowledge/alias wiring.
//
// Zero mutations: never writes files, starts daemons, kills terminals, or installs packages.
// Every failing or advisory item names one concrete next step for students.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const RUPRO_PUBLIC_GUIDE_PATH = path.join(PACKAGE_ROOT, 'kb', 'capability-summaries', 'cognitum-rupro', 'CAPABILITIES.md');
export const RUPRO_NODE_PIN = '24.21.0';
export const RUPRO_BUNDLE_ID = 'ai.ruflo.desktop';

const line = (id, label, state, detail, fix = null) => ({
  id,
  label,
  state,
  detail,
  fix: state === 'fail' || state === 'warn' ? fix : null,
});

function defaultReadJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function defaultReadText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function defaultStat(file) {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
}

function defaultCheckCommand(cmd, versionArgs = ['--version']) {
  try {
    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    const resolved = execFileSync(whichCmd, [cmd], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim().split(/\r?\n/)[0];
    if (!resolved) return { present: false, path: null, version: null };
    let version = null;
    try {
      const out = execFileSync(resolved, versionArgs, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 4000,
      }).trim().split(/\r?\n/)[0];
      version = out || null;
    } catch {
      version = null;
    }
    return { present: true, path: resolved, version };
  } catch {
    return { present: false, path: null, version: null };
  }
}

function defaultProbeTcp(port, host = '127.0.0.1', timeoutMs = 400) {
  return new Promise((resolve) => {
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return resolve(false);
    const sock = net.createConnection({ port, host });
    const done = (ok) => {
      try { sock.destroy(); } catch { /* ignore */ }
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

function parsePlistKey(plistText, key) {
  if (!plistText) return null;
  const re = new RegExp(`<key>${key}<\\/key>\\s*<string>([^<]+)<\\/string>`);
  return plistText.match(re)?.[1]?.trim() || null;
}

export function ruproRuntimeDir({ home = os.homedir(), platform = process.platform, env = process.env, readJson = defaultReadJson, stat = defaultStat } = {}) {
  let base;
  if (platform === 'darwin') {
    base = path.join(home, 'Library', 'Application Support', RUPRO_BUNDLE_ID);
  } else if (platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    base = path.join(appData, RUPRO_BUNDLE_ID);
  } else {
    const xdg = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
    base = path.join(xdg, RUPRO_BUNDLE_ID);
  }
  // RuPro 0.2.30+ stores live per-context runtimes under working-contexts-v1/<contextId>/data/runtime
  const wc = readJson(path.join(base, 'working-context-v1.json'));
  if (wc?.contextId && typeof wc.contextId === 'string') {
    const ctxRuntime = path.join(base, 'working-contexts-v1', wc.contextId, 'data', 'runtime');
    if (stat(ctxRuntime)) return ctxRuntime;
  }
  return path.join(base, 'runtime');
}

export function ruproAppCandidates({ home = os.homedir(), platform = process.platform, appsDir = null, env = process.env } = {}) {
  if (platform === 'darwin') {
    const dirs = appsDir ? [appsDir] : ['/Applications', path.join(home, 'Applications')];
    return dirs.map((d) => path.join(d, 'RuPro.app'));
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [
      path.join(localAppData, 'Programs', 'RuPro', 'RuPro.exe'),
      path.join(localAppData, 'Programs', 'RuFlo', 'RuFlo.exe'),
    ];
  }
  return [
    path.join(home, '.local', 'bin', 'RuPro.AppImage'),
    '/usr/bin/ruflo-ui',
    '/opt/RuPro/rupro',
  ];
}

export function isRuProPresent({
  home = os.homedir(),
  platform = process.platform,
  appsDir = null,
  env = process.env,
  stat = defaultStat,
} = {}) {
  const appHit = ruproAppCandidates({ home, platform, appsDir, env }).some((p) => Boolean(stat(p)));
  const runtimeHit = Boolean(stat(ruproRuntimeDir({ home, platform, env })));
  const setupHit = Boolean(stat(path.join(home, '.rupro', 'setup')));
  return appHit || runtimeHit || setupHit;
}

function defaultKbDir({ home = os.homedir(), env = process.env } = {}) {
  if (env.RUVNET_BRAIN_KB) return env.RUVNET_BRAIN_KB;
  if (env.RUVNET_BRAIN_HOME) return path.join(env.RUVNET_BRAIN_HOME, 'kb');
  const cacheBase = env.XDG_CACHE_HOME || path.join(home, '.cache');
  return path.join(cacheBase, 'ruvnet-brain', 'kb');
}

export async function diagnoseRuPro({
  home = os.homedir(),
  platform = process.platform,
  arch = process.arch,
  env = process.env,
  appsDir = null,
  kbDir = defaultKbDir({ home, env }),
  publicGuidePath = RUPRO_PUBLIC_GUIDE_PATH,
  checkCommand = defaultCheckCommand,
  readJson = defaultReadJson,
  readText = defaultReadText,
  stat = defaultStat,
  probeTcp = defaultProbeTcp,
  now = Date.now(),
} = {}) {
  const lines = [];

  // 1. Host & Architecture
  const appleSiliconRequiredFail = platform === 'darwin' && arch !== 'arm64';
  if (appleSiliconRequiredFail) {
    lines.push(line(
      'host',
      'Host platform',
      'fail',
      `macOS ${arch} detected — RuPro.app native desktop currently requires Apple Silicon (arm64)`,
      'Use an Apple Silicon Mac (M1/M2/M3/M4), or connect from a browser/paired client to an Apple Silicon / Linux host',
    ));
  } else {
    const archLabel = platform === 'darwin' && arch === 'arm64' ? 'macOS Apple Silicon (arm64)' : `${platform} (${arch})`;
    lines.push(line('host', 'Host platform', 'ok', `${archLabel} supported`));
  }

  // 2. RuPro Desktop App
  const candidates = ruproAppCandidates({ home, platform, appsDir, env });
  const installedApp = candidates.find((p) => Boolean(stat(p))) || null;
  let appVersion = null;
  if (installedApp) {
    if (platform === 'darwin') {
      const plist = readText(path.join(installedApp, 'Contents', 'Info.plist'));
      appVersion = parsePlistKey(plist, 'RuProReleaseVersion') || parsePlistKey(plist, 'CFBundleShortVersionString');
    }
    lines.push(line(
      'app',
      'RuPro desktop app',
      'ok',
      `${installedApp}${appVersion ? ` (v${appVersion})` : ''}`,
    ));
  } else {
    lines.push(line(
      'app',
      'RuPro desktop app',
      'fail',
      `RuPro app not found (checked ${candidates.join(', ')})`,
      'Install RuPro.app from Cognitum (or run: rupro-setup install --preset use)',
    ));
  }

  // 3. Persistent Runtime State
  const runtimeDir = ruproRuntimeDir({ home, platform, env, readJson, stat });
  const runtimeExists = Boolean(stat(runtimeDir));
  let runtimeListening = false;
  let listenPort = null;
  if (!runtimeExists) {
    lines.push(line(
      'runtime',
      'Persistent runtime',
      installedApp ? 'warn' : 'unknown',
      installedApp
        ? `not initialized yet at ${runtimeDir} — open RuPro once to start the persistent runtime`
        : `runtime directory absent (${runtimeDir})`,
      installedApp ? 'Open RuPro.app and complete "Set up my connection"' : null,
    ));
  } else {
    const stateJson = readJson(path.join(runtimeDir, 'runtime-state.json'));
    const portJson = readJson(path.join(runtimeDir, 'listen-port.json'));
    const volJson = platform === 'darwin' ? readJson(path.join(runtimeDir, 'macos-profile-volume-v1.json')) : true;
    const errLog = stat(path.join(runtimeDir, 'server-errors.log'));
    listenPort = Number(portJson?.port || stateJson?.port || 0) || null;
    if (listenPort) {
      runtimeListening = await probeTcp(listenPort);
    }
    const parts = [];
    if (stateJson) parts.push(`state ok${stateJson.pid ? ` (pid ${stateJson.pid})` : ''}`);
    else parts.push('runtime-state.json missing or unreadable');
    if (listenPort) parts.push(`port ${listenPort} (${runtimeListening ? 'listening' : 'stopped'})`);
    if (platform === 'darwin') parts.push(volJson ? 'volume witness ok' : 'volume witness missing');
    if (errLog && errLog.size > 0) parts.push(`server-errors.log ${errLog.size}B`);
    const badState = !stateJson;
    lines.push(line(
      'runtime',
      'Persistent runtime',
      badState ? 'warn' : 'ok',
      `${runtimeDir} · ${parts.join(' · ')}`,
      badState ? 'Open RuPro.app so it can initialize runtime-state.json cleanly' : null,
    ));
  }

  // 4. Setup Prereqs Lock & CLI
  const setupDir = path.join(home, '.rupro', 'setup');
  const lockPath = path.join(setupDir, 'prereqs.lock');
  const lockData = readJson(lockPath);
  const setupCli = checkCommand('rupro-setup', ['--version']);
  if (lockData && lockData.version === 1 && lockData.items && typeof lockData.items === 'object' && !Array.isArray(lockData.items)) {
    const itemCount = Object.keys(lockData.items).length;
    const archMatch = !lockData.arch || lockData.arch === arch || (arch === 'arm64' && lockData.arch === 'aarch64');
    lines.push(line(
      'setup-lock',
      'RuPro setup cache',
      archMatch ? 'ok' : 'warn',
      `~/.rupro/setup/prereqs.lock (${itemCount} verified prereqs, arch ${lockData.arch || 'unknown'})${setupCli.present ? ' · rupro-setup CLI present' : ''}`,
      archMatch ? null : 'Re-run RuPro Setup or remove ~/.rupro/setup/prereqs.lock to refresh architecture probes',
    ));
  } else if (setupCli.present) {
    lines.push(line(
      'setup-lock',
      'RuPro setup cache',
      'ok',
      `rupro-setup CLI present (${setupCli.path}); prereqs.lock will be written on first scan`,
    ));
  } else {
    lines.push(line(
      'setup-lock',
      'RuPro setup cache',
      'unknown',
      '~/.rupro/setup/prereqs.lock not found yet (written automatically when RuPro scans prerequisites)',
    ));
  }

  // 5. Coding Agent CLIs & Ecosystem Tools
  const tools = {
    claude: checkCommand('claude'),
    codex: checkCommand('codex'),
    gemini: checkCommand('gemini'),
    ruflo: checkCommand('ruflo'),
    gh: checkCommand('gh'),
    git: checkCommand('git'),
    node: checkCommand('node', ['-v']),
    rust: checkCommand('rustc'),
  };

  if (tools.claude.present) {
    lines.push(line('agent-claude', 'Default agent (Claude)', 'ok', `claude present (${tools.claude.version || tools.claude.path})`));
  } else {
    lines.push(line(
      'agent-claude',
      'Default agent (Claude)',
      'fail',
      'claude CLI not found on PATH (required for the default RuPro "use" preset)',
      'Install Claude Code: npm i -g @anthropic-ai/claude-code@latest (or run: rupro-setup install --preset use)',
    ));
  }

  const optionalAgents = [
    tools.codex.present ? `codex (${tools.codex.version || 'present'})` : 'codex missing',
    tools.gemini.present ? `gemini (${tools.gemini.version || 'present'})` : 'gemini missing',
    tools.ruflo.present ? `ruflo (${tools.ruflo.version || 'present'})` : 'ruflo missing',
  ];
  const anyOptionalMissing = !tools.ruflo.present;
  lines.push(line(
    'agents-extra',
    'Additional agents & RuFlo',
    anyOptionalMissing ? 'warn' : 'ok',
    optionalAgents.join(' · '),
    anyOptionalMissing ? 'Install RuFlo CLI: npm i -g ruflo@latest' : null,
  ));

  const devParts = [
    tools.git.present ? `git ok` : 'git missing',
    tools.gh.present ? `gh ok` : 'gh missing (recommended for GitHub repo import)',
    tools.node.present ? `node ${tools.node.version || 'ok'}` : 'node not on PATH (RuPro.app bundles Node 24.21.0 for use/agents)',
  ];
  if (!tools.git.present) {
    lines.push(line(
      'toolchain',
      'Git / GitHub / Node',
      'fail',
      devParts.join(' · '),
      'Install git (and GitHub CLI: brew install gh && gh auth login)',
    ));
  } else if (!tools.gh.present) {
    lines.push(line(
      'toolchain',
      'Git / GitHub / Node',
      'warn',
      devParts.join(' · '),
      'Install GitHub CLI for one-click repo import in RuPro: brew install gh && gh auth login',
    ));
  } else {
    lines.push(line('toolchain', 'Git / GitHub / Node', 'ok', devParts.join(' · ')));
  }

  // 6. RuvNet Brain RuPro Knowledge & Aliases (public-safe guide + optional local private RVF overlay)
  const aliases = readJson(path.join(kbDir, 'repo-aliases.json'))
    || readJson(path.join(PACKAGE_ROOT, 'kb', 'repo-aliases.json'))
    || {};
  const hasAlias = Array.isArray(aliases['cognitum-ruflo-ui']) && aliases['cognitum-ruflo-ui'].some((a) => String(a).toLowerCase() === 'rupro');
  const hasPublicGuide = Boolean(stat(publicGuidePath));
  const hasLocalStore = Boolean(stat(path.join(kbDir, 'cognitum-ruflo-ui.big.rvf')));
  if (hasAlias && hasPublicGuide) {
    lines.push(line(
      'brain-rupro',
      'Brain RuPro knowledge',
      'ok',
      `RuPro/RuFlo UI alias + public setup guide active${hasLocalStore ? ' · local private RVF store loaded' : ''}`,
    ));
  } else {
    lines.push(line(
      'brain-rupro',
      'Brain RuPro knowledge',
      'warn',
      `RuPro Brain routing incomplete (alias=${hasAlias}, publicGuide=${hasPublicGuide}, localRvf=${hasLocalStore})`,
      'Run npx ruvnet-brain@latest --update to refresh Brain aliases and RuPro setup guide',
    ));
  }

  const failing = lines.filter((l) => l.state === 'fail').map((l) => l.id);
  const warnings = lines.filter((l) => l.state === 'warn').map((l) => l.id);
  const ok = failing.length === 0;

  const hasXcode = platform !== 'darwin' || Boolean(stat('/Applications/Xcode.app'));
  const nodeMatchesPin = Boolean(tools.node.version && tools.node.version.includes(RUPRO_NODE_PIN));
  const presetReadiness = {
    use: !appleSiliconRequiredFail && Boolean(installedApp) && tools.claude.present && tools.git.present,
    agents: !appleSiliconRequiredFail && Boolean(installedApp) && tools.claude.present && tools.codex.present && tools.gemini.present,
    develop: !appleSiliconRequiredFail && Boolean(installedApp) && tools.claude.present && tools.git.present && tools.node.present && nodeMatchesPin && tools.rust.present && hasXcode,
  };

  return {
    schemaVersion: 1,
    kind: 'ruvnet-brain-rupro-diagnostic',
    product: 'RuPro (RuFlo UI)',
    checkedAt: new Date(now).toISOString(),
    ok,
    exitCode: ok ? 0 : 1,
    failing,
    warnings,
    appVersion,
    runtimeListening,
    listenPort,
    presetReadiness,
    lines,
  };
}

export function formatRuProDiagnostic(result, { color } = {}) {
  const c = color || {
    bold: (s) => s,
    dim: (s) => s,
    green: (s) => s,
    yellow: (s) => s,
    red: (s) => s,
    cyan: (s) => s,
  };
  const icon = (state) => (
    state === 'ok' ? c.green('✓')
      : state === 'warn' ? c.yellow('!')
        : state === 'fail' ? c.red('✗')
          : c.dim('○')
  );
  const out = [];
  out.push(c.bold('RuPro (RuFlo UI) Setup & Health Diagnostic'));
  out.push(c.dim('Read-only check of RuPro desktop, persistent runtime, prerequisites, and agent CLIs.\n'));
  for (const row of result.lines) {
    out.push(`  ${icon(row.state)} ${c.bold(row.label)}: ${row.detail}`);
    if (row.fix) out.push(`      ${c.cyan('→')} ${row.fix}`);
  }
  const p = result.presetReadiness || {};
  out.push('');
  out.push(`  ${c.bold('Preset readiness:')} use=${p.use ? c.green('ready') : c.yellow('needs setup')} · agents=${p.agents ? c.green('ready') : c.dim('partial')} · develop=${p.develop ? c.green('ready') : c.dim('partial')}`);
  if (result.ok) {
    out.push(`\n  ${c.green('✓ READY')} — RuPro core setup checks passed${result.warnings.length ? ` (${result.warnings.length} advisory note${result.warnings.length === 1 ? '' : 's'})` : ''}.`);
  } else {
    out.push(`\n  ${c.red('✗ NEEDS SETUP')} — ${result.failing.join(', ')}: follow the → steps above, then re-run npx ruvnet-brain --doctor --rupro.`);
  }
  return out.join('\n');
}
